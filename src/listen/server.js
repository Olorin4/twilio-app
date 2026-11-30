/* The two WebSocket endpoints of listening in.

Twilio's listen fork connects to /listen/ws (or the connection-scoped form)
and sends the call's audio; an owner's tab connects to /ai-calls/listen and
receives it, mixed. Express middleware does not run on upgrades, so each
endpoint does its own checks: Twilio's signature and the fork's single-use
secret, or the tab's single-use listen ticket. */

const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { createForks } = require("./forks");
const ticketStore = require("./tickets");

const TWILIO_PATH = /^\/(?:webhooks\/([0-9a-f-]{36})\/)?listen\/ws$/i;
const BROWSER_PATH = "/ai-calls/listen";
const POLICY_VIOLATION = 1008;

const claims = (path) => TWILIO_PATH.test(path) || path === BROWSER_PATH;

// Starts and stops the Twilio fork of a call, through the call's own
// connection (as End call does).
function twilioStreams(forkSecrets) {
  async function providerFor(callSid) {
    const store = require("../receptionist/store");
    const { getProvider } = require("../providerContext");
    const row = await store.getAiCall(callSid);
    if (!row) throw new Error("No AI call row.");
    return getProvider(
      row.workspace_id,
      await store.numberOfConnection(
        row.workspace_id,
        row.provider_connection_id,
      ),
    );
  }

  // fork is the fork's nonce, carried in its secret so the fork can tell its
  // own socket from a stale one.
  async function startStream(callSid, fork) {
    const provider = await providerFor(callSid);
    const base = (process.env.TWILIO_WEBHOOK_BASE_URL || "")
      .replace(/\/$/, "")
      .replace(/^http/i, "ws");
    const path = provider.id
      ? `/webhooks/${provider.id}/listen/ws`
      : "/listen/ws";
    const secret = forkSecrets.issue({ callSid, fork });
    // Unique per fork: Twilio may refuse a name already used on this call,
    // even by a stream that has stopped, so listening again would fail.
    const name = `listen-${callSid}-${crypto.randomBytes(4).toString("hex")}`;
    const stream = await provider.client.calls(callSid).streams.create({
      url: base + path,
      track: "both_tracks",
      name,
      "parameter1.name": "secret",
      "parameter1.value": secret,
    });
    return { sid: stream.sid, name };
  }

  // Stopped by the SID Twilio gave the fork; the name only as a fallback.
  async function stopStream(callSid, stream) {
    const provider = await providerFor(callSid);
    await provider.client
      .calls(callSid)
      .streams(stream?.sid || stream?.name)
      .update({ status: "stopped" });
  }

  return { startStream, stopStream };
}

function refuse(socket, status) {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function attach(httpServer, deps = {}) {
  const tickets = deps.tickets || ticketStore.listenTickets;
  const forkSecrets = deps.forkSecrets || ticketStore.forkSecrets;
  const checkSignature =
    deps.validateSignature ||
    require("../receptionist/server").validateSignature;
  const live = deps.live || require("../outbound/live");
  const forks = deps.forks || createForks(twilioStreams(forkSecrets));
  const setupTimeoutMs = deps.setupTimeoutMs ?? 10_000;

  const twilioWss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
  });
  // The tab sends nothing.
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  // When the call leaves the registry, its listeners are told and the fork
  // is forgotten.
  live.events.on("change", (callSid) => {
    try {
      if (!live.get(callSid)) forks.callEnded(callSid);
    } catch {
      console.error("Listen cleanup failed.");
    }
  });

  function onTwilio(ws) {
    let started = false;
    const timer = setTimeout(() => {
      if (!started) ws.close(POLICY_VIOLATION, "unauthorized");
    }, setupTimeoutMs);
    ws.on("message", (data) => {
      if (started) return; // the fork reads the media itself
      try {
        const message = JSON.parse(data.toString());
        // Twilio says "connected" before "start".
        if (message?.event === "connected") return;
        const callSid = message?.start?.callSid;
        const payload =
          message?.event === "start"
            ? forkSecrets.consume(message.start.customParameters?.secret)
            : null;
        if (!payload || !callSid || payload.callSid !== callSid) {
          clearTimeout(timer);
          return ws.close(POLICY_VIOLATION, "unauthorized");
        }
        started = true;
        clearTimeout(timer);
        forks.twilioConnected(callSid, ws, payload.fork);
      } catch {
        clearTimeout(timer);
        ws.close(POLICY_VIOLATION, "unauthorized");
      }
    });
    ws.on("close", () => clearTimeout(timer));
    ws.on("error", () => console.error("Listen fork socket error."));
  }

  function onBrowser(ws, { callSid, workspaceId }) {
    ws.on("error", () => console.error("Listen socket error."));
    ws.on("message", () => {}); // a tab never sends audio in
    try {
      // The call must still be live, and still the ticket's workspace's.
      if (!live.get(callSid) || live.meta(callSid)?.workspaceId !== workspaceId)
        return ws.close(1000, "call ended");
      forks.addListener(callSid, ws);
    } catch {
      console.error("Listen could not start.");
      ws.close(1011, "couldn't start listening");
    }
  }

  // Origin is sent by browsers; a page on another site must not open this
  // socket with a ticket it got hold of.
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  httpServer.on("upgrade", async (req, socket, head) => {
    const [path, query = ""] = (req.url || "").split("?");
    if (!claims(path)) return; // another handler's
    socket.on("error", () => {});
    try {
      if (path === BROWSER_PATH) {
        if (!sameOrigin(req)) return refuse(socket, "403 Forbidden");
        const ticket = new URLSearchParams(query).get("ticket");
        const payload = ticket ? tickets.consume(ticket) : null;
        if (!payload) return refuse(socket, "401 Unauthorized");
        return browserWss.handleUpgrade(req, socket, head, (ws) =>
          onBrowser(ws, payload),
        );
      }
      let valid = false;
      try {
        valid = await checkSignature(req, TWILIO_PATH.exec(path)[1]);
      } catch (error) {
        console.error("Listen signature check failed:", error.message);
      }
      if (!valid) return refuse(socket, "403 Forbidden");
      twilioWss.handleUpgrade(req, socket, head, onTwilio);
    } catch {
      console.error("Listen upgrade failed.");
      socket.destroy();
    }
  });

  return { claims };
}

module.exports = { attach, claims, twilioStreams };
