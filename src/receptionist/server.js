/* The WebSocket endpoint Twilio ConversationRelay connects to for a call the
AI receptionist is answering.

Express middleware does not run on WebSocket upgrades, so this endpoint does
its own two checks: Twilio's signature on the upgrade request, and a
single-use token that the (signature-checked) voice webhook issued for
exactly this call. */

const twilio = require("twilio");
const { WebSocketServer, WebSocket } = require("ws");
const { getConfig } = require("./config");
const { callableNumber, VERIFIED_CALLER } = require("./phone");
const { openDispatch } = require("./kinds");

const WS_PATH = /^\/(?:webhooks\/([0-9a-f-]{36})\/)?receptionist\/ws$/i;
const POLICY_VIOLATION = 1008;
const INTERNAL_ERROR = 1011;

// Twilio signs the upgrade request with the account's auth token. Its docs
// say to validate against "the request URL" without saying whether that is
// the wss:// or https:// form, so either is accepted; both need the secret.
async function validateSignature(req, connectionId) {
  const baseUrl = process.env.TWILIO_WEBHOOK_BASE_URL;
  const signature = req.headers["x-twilio-signature"];
  if (!baseUrl || typeof signature !== "string" || !signature) return false;
  const authToken = connectionId
    ? (await require("../connectionWebhooks").loadConnectionAuth(connectionId))
        ?.authToken
    : process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) return false;
  const https = baseUrl.replace(/\/$/, "") + req.url;
  return [https.replace(/^http/i, "ws"), https].some((url) =>
    twilio.validateRequest(authToken, signature, url, {}),
  );
}

// Stands in when the Anthropic client cannot be created (no API key, say):
// every turn fails, so the caller hears the fallback line and gets a
// callback promise instead of silence.
const failingAgent = {
  prewarm: async () => {},
  runTurn: async (history) => ({
    history,
    spoken: "",
    end: null,
    carrier: null,
    failed: true,
  }),
};

function attach(httpServer, deps = {}) {
  const {
    tokens = require("./tokens"),
    createSession = require("./session").createSession,
    createAgent = require("./agent").createAgent,
    createClient = () => new (require("@anthropic-ai/sdk").default)(),
    finalize = (...args) => require("./finalize").finalize(...args),
    discardCall = (callSid) => require("./store").discardCall(callSid),
    getProfile = (id) => require("../agentProfiles").getProfile(id),
    live = require("../outbound/live"),
    // Phase 3b memory, required lazily like finalize.
    buildMemory = (...args) =>
      require("../memory/buildMemory").buildMemory(...args),
    getOutreachContext = (...args) =>
      require("../memory/outreachContext").getOutreachContext(...args),
    refreshOutreach = (...args) =>
      require("../memory/outreachContext").refreshInBackground(...args),
    isKnownNumber = (...args) =>
      require("../memory/outreachContext").isKnownNumber(...args),
    saveMemorySnapshot = (...args) =>
      require("./store").saveMemorySnapshot(...args),
    setupTimeoutMs = 5000,
    profileTimeoutMs = 3000,
    passThrough,
  } = deps;
  const checkSignature = deps.validateSignature || validateSignature;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  // Created on the first call and reused. Never at startup, so a missing
  // API key cannot stop the app from booting.
  let client;
  function getClient() {
    if (!client) client = createClient();
    return client;
  }

  // The call's agent profile, read once when the call starts, or null when
  // it is missing, unreadable, slow, or belongs to another workspace. Never
  // throws: on null the socket is closed so the caller gets the softphone.
  async function loadProfile(context) {
    let timer;
    try {
      const profile = await Promise.race([
        getProfile(context.agentProfileId),
        new Promise((resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("timed out")),
            profileTimeoutMs,
          );
        }),
      ]);
      if (!profile) {
        console.error("Receptionist agent profile not found.");
        return null;
      }
      if (profile.workspaceId !== context.workspaceId) {
        console.error("Receptionist agent profile is in another workspace.");
        return null;
      }
      return profile;
    } catch (error) {
      console.error("Receptionist agent profile unavailable:", error.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // An inbound caller's <history>, from local data and the kept outreach
  // copy only: never a fetch while the caller waits. A kept copy that cannot
  // be read leaves the outreach part out, not the whole memory. The session
  // bounds the whole load (1.5 s); buildMemory never throws.
  async function loadInboundMemory(workspaceId, phone, timeZone) {
    const outreach = await Promise.resolve()
      .then(() => getOutreachContext(workspaceId, phone))
      .catch(() => {
        console.error(
          "Receptionist outreach copy unavailable; memory without it.",
        );
        return null;
      });
    return buildMemory({ workspaceId, phone, outreach, timeZone });
  }

  function onConnection(ws) {
    let session = null;
    // While the profile loads: the messages that arrive meanwhile, in order.
    let pending = null;
    let socketClosed = false;
    const refuse = () => ws.close(POLICY_VIOLATION, "unauthorized");
    const setupTimer = setTimeout(() => {
      if (!session && !pending) refuse();
    }, setupTimeoutMs);

    // Only called with a usable profile. If its agent cannot start, the
    // session still runs with the failing agent and speaks the profile's
    // own fallback line.
    function startSession(context, profile) {
      const config = getConfig();
      const direction = context.direction || "inbound";
      const outbound = direction === "outbound";
      const sid = context.callSid;
      // Inbound memory (spec section 5): only with memory on, and only for a
      // caller ID verified with attestation A; anyone else could be posing
      // as the number.
      const phone = !outbound && callableNumber(context.from);
      const remember =
        Boolean(phone) &&
        config.memoryEnabled &&
        context.stirVerstat === VERIFIED_CALLER;
      // Open dispatch rules (spec 4.2): a dispatcher on a call it placed, or
      // answering a verified caller saved as a driver or broker. The token
      // carries contactType only for such a caller (twiml.js callerFor).
      const open = openDispatch({
        kind: profile.kind,
        direction,
        contactType: context.contactType,
      });
      let agent = failingAgent;
      let activeClient = null;
      try {
        activeClient = getClient();
        agent = createAgent({
          client: activeClient,
          config,
          profile,
          direction,
          open,
        });
      } catch (error) {
        console.error("Receptionist agent unavailable:", error.message);
      }
      const session = createSession({
        send: (payload) => {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(JSON.stringify(payload));
        },
        close: () => ws.close(1000),
        agent,
        config,
        context,
        profile,
        direction,
        // A verified inbound caller's memory loads while the greeting plays;
        // a call the agent placed carries the <history> it was placed with.
        memory: remember
          ? {
              load: () =>
                loadInboundMemory(
                  context.workspaceId,
                  phone,
                  config.hours.timeZone,
                ),
            }
          : context.memory || null,
        // Stores what the agent knew on the call row. The session catches
        // only a synchronous throw, so the write's own failure is caught
        // here, with a fixed line: an error could name the number.
        onMemory: remember
          ? (text) => {
              Promise.resolve()
                .then(() => saveMemorySnapshot(sid, text))
                .catch(() =>
                  console.error("Receptionist memory snapshot not saved."),
                );
            }
          : undefined,
        // The live view of every AI call, in either direction.
        onTranscript: (entries) => live.publishTranscript(sid, entries),
        onFinished: (result) => {
          live.unregister(sid);
          Promise.resolve()
            .then(() => finalize(result, context, { client: activeClient }))
            .catch((error) =>
              console.error("Receptionist finalize failed:", error.message),
            )
            // Then, with memory on, the kept outreach copy of an inbound
            // caller is refreshed in the background, so the next call finds
            // it current - only for a saved contact or a number that already
            // has a kept copy, never for every spam or one-off caller. It
            // never holds up finalize, and outreach is asked only for Iron
            // Wing.
            .then(async () => {
              if (!phone || !config.memoryEnabled) return;
              if (await isKnownNumber(context.workspaceId, phone))
                refreshOutreach(context.workspaceId, phone);
            })
            .catch(() =>
              console.error("Receptionist outreach refresh failed."),
            );
        },
      });
      // Lets the owner steer or end it, and the amd webhook reach it, and
      // puts the call on the Live now list.
      live.register(sid, session, {
        workspaceId: context.workspaceId,
        direction,
        personaName: profile.personaName,
        line: context.lineNumber,
        other: outbound ? context.personNumber : context.from,
        startedAt: new Date().toISOString(),
      });
      return session;
    }

    // Routing already opened a call row; with no session it would sit there
    // and show as a phantom failed lead. Never blocks or breaks the close.
    // A call the agent placed keeps its row, which records what was dialed:
    // Twilio's completed status closes it as failed, since no session ran.
    function discardOpenCall(context) {
      if (context.direction === "outbound") return;
      Promise.resolve()
        .then(() => discardCall(context.callSid))
        .catch((error) =>
          console.error("Receptionist discard failed:", error.message),
        );
    }

    function forward(message) {
      Promise.resolve(session.handle(message)).catch((error) =>
        console.error("Receptionist message failed:", error.message),
      );
    }

    function begin(message) {
      const context =
        message.type === "setup"
          ? tokens.consume(message.customParameters?.token, message.callSid)
          : null;
      if (!context) return refuse();
      clearTimeout(setupTimer);
      pending = [message];
      loadProfile(context).then((profile) => {
        if (!profile) {
          // No agent to answer: closing with an error makes Twilio's
          // <Connect action> call endedHandler, which rings the softphone.
          pending = null;
          discardOpenCall(context);
          if (!socketClosed) ws.close(INTERNAL_ERROR, "profile unavailable");
          return;
        }
        try {
          session = startSession(context, profile);
        } catch (error) {
          console.error("Receptionist session failed:", error.message);
          // A session that could not even start cannot serve the call;
          // closing lets Twilio fall back to the usual path.
          pending = null;
          discardOpenCall(context);
          if (!socketClosed) ws.close(INTERNAL_ERROR, "session failed");
          return;
        }
        const queued = pending;
        pending = null;
        for (const queuedMessage of queued) {
          try {
            forward(queuedMessage);
          } catch (error) {
            console.error("Receptionist message failed:", error.message);
          }
        }
        if (socketClosed) closeSession();
      });
    }

    function closeSession() {
      try {
        session?.closed();
      } catch (error) {
        console.error("Receptionist close failed:", error.message);
      }
    }

    ws.on("message", (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return; // not JSON: ignore
      }
      if (!message || typeof message !== "object") return;
      // Nothing thrown here may escape: an uncaught exception in a socket
      // handler would take the whole app, and every other call, down.
      try {
        if (pending) return void pending.push(message);
        if (!session) return begin(message);
        forward(message);
      } catch (error) {
        console.error("Receptionist message failed:", error.message);
        // A session that could not even start cannot serve the call; closing
        // lets Twilio fall back to the usual path.
        if (!session && !pending) ws.close(INTERNAL_ERROR, "session failed");
      }
    });
    ws.on("close", () => {
      clearTimeout(setupTimer);
      socketClosed = true;
      // A session still being started is closed once it exists.
      if (!pending) closeSession();
    });
    ws.on("error", (error) =>
      console.error("Receptionist socket error:", error.message),
    );
  }

  httpServer.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => {});
    const path = (req.url || "").split("?")[0];
    const match = WS_PATH.exec(path);
    if (!match) {
      // Another endpoint on this server (listening in) handles it.
      if (passThrough?.(path)) return;
      return socket.destroy();
    }
    let valid = false;
    try {
      valid = await checkSignature(req, match[1]);
    } catch (error) {
      console.error("Receptionist signature check failed:", error.message);
    }
    if (!valid) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, onConnection);
  });
  return wss;
}

module.exports = { attach, validateSignature };
