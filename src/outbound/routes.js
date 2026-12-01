/* The browser API for AI calls. Owners list agents, check calling hours and
place calls. Watching, steering and ending a call, and the Live now list, are
open to any user for the AI calls on lines they can see (visibility.js); a
call on a line they can't see answers 404, like an unknown call. */

const { Router } = require("express");
const store = require("../receptionist/store");
const { getConfig } = require("../receptionist/config");
const { callableNumber } = require("../receptionist/phone");
const { listProfiles, getProfile } = require("../agentProfiles");
const { getProvider } = require("../providerContext");
const { callWindow } = require("./quietHours");
const live = require("./live");
const { publish } = require("../messageEvents");
const { requireOwner } = require("../security");
const { lineScope, canSee } = require("../visibility");
const { getOutreachContext } = require("../memory/outreachContext");
const { buildMemory } = require("../memory/buildMemory");
const { listenTickets } = require("../listen/tickets");

const router = Router();

const callSidPattern = /^CA[0-9a-f]{32}$/i;
const MAX_BRIEF = 4000;
const MAX_NOTE = 1000;
// Twilio call statuses after which there is nothing left to hang up.
const FINISHED = new Set([
  "canceled",
  "completed",
  "busy",
  "no-answer",
  "failed",
]);

const pending = new Set();

const safe = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    console.error("AI call request failed:", error.code || error.message);
    if (!res.headersSent)
      res.status(500).json({ error: "The AI call request failed." });
    else res.end();
  }
};

// Enabled profiles that have outbound instructions, once per AI line that
// uses them.
async function agentList(workspaceId) {
  const [profiles, numbers] = await Promise.all([
    listProfiles(workspaceId),
    store.listAgentNumbers(workspaceId),
  ]);
  const usable = profiles.filter(
    (profile) =>
      profile.enabled && (profile.outboundInstructions || "").trim() !== "",
  );
  return usable.flatMap((profile) =>
    numbers
      .filter((number) => number.agent_profile_id === profile.id)
      .map((number) => ({
        agentProfileId: profile.id,
        numberId: number.number_id,
        personaName: profile.personaName,
        lineLabel: number.label || null,
        phoneNumber: number.phone_number,
      })),
  );
}

router.get(
  "/agents",
  requireOwner,
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await agentList(req.workspace.id));
  }),
);

// Calls still running in this workspace, so a reloaded drawer can show
// one again and keep End call within reach. Before "/:callSid".
router.get(
  "/open",
  requireOwner,
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const rows = await store.listOpenOutboundCalls(req.workspace.id);
    res.json(
      rows.map((row) => ({
        callSid: row.call_sid,
        to: row.from_number,
        personName: row.person_name || null,
        brief: row.brief || "",
        agentProfileId: row.agent_profile_id,
        personaName: row.persona_name || null,
        startedAt: row.started_at,
      })),
    );
  }),
);

router.get("/window", requireOwner, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(callWindow(String(req.query.to || "")));
});

router.post(
  "/",
  requireOwner,
  safe(async (req, res) => {
    const config = getConfig();
    const body = req.body || {};
    if (!config.outboundEnabled)
      return res.status(503).json({ error: "AI calls are switched off." });
    const to = callableNumber(body.to);
    if (!to || !/^\+1\d{10}$/.test(to))
      return res.status(400).json({ error: "Enter a valid phone number." });
    if (config.outboundTestCallers.size && !config.outboundTestCallers.has(to))
      return res
        .status(403)
        .json({ error: "This number isn't on the AI call test list." });
    const window = callWindow(to);
    if (!window.allowed) return res.status(409).json({ error: window.reason });

    const workspaceId = req.workspace.id;
    // The call row is written only after Twilio accepts the call, so a double
    // submit would pass hasOpenOutboundCall twice. This in-process key closes
    // that window (one Node process).
    const key = `${workspaceId}:${to}`;
    if (pending.has(key))
      return res
        .status(409)
        .json({ error: "An AI call to this number is already in progress." });
    pending.add(key);
    try {
      return await placeCall(req, res, { config, body, to, workspaceId });
    } finally {
      pending.delete(key);
    }
  }),
);

// The <history> text for this person, fetched fresh (6 s) when the owner
// presses Start. Memory never blocks a call: any failure means no memory.
async function memoryFor(config, workspaceId, to) {
  if (!config.memoryEnabled) return "";
  try {
    const outreach = await getOutreachContext(workspaceId, to, {
      fresh: true,
      timeoutMs: 6000,
    });
    return await buildMemory({
      workspaceId,
      phone: to,
      outreach,
      timeZone: config.hours.timeZone,
    });
  } catch (error) {
    console.error("AI call memory not built:", error.message);
    return "";
  }
}

async function placeCall(req, res, { config, body, to, workspaceId }) {
  {
    const agents = await agentList(workspaceId);
    const agent = agents.find(
      (item) =>
        item.agentProfileId === body.agentProfileId &&
        item.numberId === body.numberId,
    );
    if (!agent) return res.status(400).json({ error: "Choose an agent." });
    const brief = typeof body.brief === "string" ? body.brief.trim() : "";
    if (brief.length > MAX_BRIEF)
      return res
        .status(400)
        .json({ error: `Keep the brief under ${MAX_BRIEF} characters.` });
    if (await store.hasOpenOutboundCall(workspaceId, to))
      return res
        .status(409)
        .json({ error: "An AI call to this number is already in progress." });
    const profile = await getProfile(agent.agentProfileId);
    if (
      !profile ||
      (await store.countAgentCalls(to, profile.id)) >= profile.dailyLimit
    )
      return res.status(409).json({
        error:
          "This agent has already called or been called by this number today.",
      });

    const contact = await store.findContact(workspaceId, to);
    // Caller notes follow the shared-number rule: none when two or more
    // saved contacts have this number.
    const callerNotes =
      (await store.countContacts(workspaceId, to)) === 1
        ? contact?.notes || ""
        : "";
    const memorySnapshot = await memoryFor(config, workspaceId, to);
    const provider = await getProvider(workspaceId, agent.numberId);
    const base = `${(process.env.TWILIO_WEBHOOK_BASE_URL || "").replace(/\/$/, "")}/webhooks/${provider.id}/receptionist/outbound`;
    let call;
    try {
      call = await provider.client.calls.create({
        from: provider.phoneNumber,
        to,
        url: `${base}/answer`,
        statusCallback: `${base}/status`,
        statusCallbackEvent: ["completed"],
        statusCallbackMethod: "POST",
        machineDetection: "DetectMessageEnd",
        asyncAmd: "true",
        asyncAmdStatusCallback: `${base}/amd`,
        asyncAmdStatusCallbackMethod: "POST",
        timeout: config.outboundRingSeconds,
        timeLimit: config.maxCallSeconds,
      });
    } catch (error) {
      // A Twilio REST error: show the owner why (no credentials in it).
      if (Number.isInteger(error?.code) && error?.status) {
        console.error(
          `Twilio refused the AI call (code ${error.code}): ${error.message}`,
        );
        return res.status(502).json({
          error: `Twilio refused the call (code ${error.code}): ${error.message}`,
        });
      }
      throw error;
    }
    try {
      await store.startOutboundCall({
        callSid: call.sid,
        workspaceId,
        connectionId: provider.id,
        to,
        agentProfileId: profile.id,
        brief,
        callerNotesSnapshot: callerNotes,
        memorySnapshot,
        placedBy: req.user.id,
        lineNumber: provider.phoneNumber,
      });
    } catch (error) {
      // Nothing tracks this call, so hang it up rather than leave it billing.
      console.error(
        `AI call ${call.sid} was placed but not recorded:`,
        error.code || error.message,
      );
      await provider.client
        .calls(call.sid)
        .update({ status: "canceled" })
        .catch((cancelError) =>
          console.error(
            `Could not cancel unrecorded AI call ${call.sid}:`,
            cancelError.message,
          ),
        );
      throw error;
    }
    publish();
    return res.status(201).json({ callSid: call.sid });
  }
}

// A call's line, by the best source: the live registry while it is running,
// the placing line of an outbound call, then its call_logs row (which arrives
// with reconciliation). Null when none knows it.
async function lineOf(row) {
  const registered = live.meta(row.call_sid)?.line;
  if (registered) return registered;
  if (row.direction === "outbound" && row.line_number) return row.line_number;
  return store.callLine(row.call_sid, row.workspace_id, row.direction);
}

// A call on an unknown line is for owners only, never members.
const showsLine = (scope, line) =>
  line ? canSee(scope, line) : scope.all === true;

// The row for :callSid, only when it belongs to this workspace and the user
// can see its line.
async function visibleCall(req) {
  if (!callSidPattern.test(req.params.callSid)) return null;
  const row = await store.getAiCall(req.params.callSid);
  if (!row || row.workspace_id !== req.workspace.id) return null;
  const scope = await lineScope(req.user, req.workspace.id);
  return showsLine(scope, await lineOf(row)) ? row : null;
}

// Between the session unregistering and the after-call step committing
// ended_at, a call that was seen live is over, not ringing.
const isEnded = (row) =>
  Boolean(row.ended_at) ||
  (!live.get(row.call_sid) && live.wasSeen(row.call_sid));

async function snapshot(req, row) {
  const sid = row.call_sid;
  const status = live.get(sid) ? "live" : isEnded(row) ? "ended" : "ringing";
  const contact = await store.findContact(req.workspace.id, row.from_number);
  const listenEnabled = getConfig().listenEnabled === true;
  return {
    callSid: sid,
    direction: row.direction,
    status,
    outcome: row.outcome || null,
    transcript:
      status === "ended"
        ? row.transcript || live.readTranscript(sid)
        : live.readTranscript(sid),
    brief: row.brief || "",
    personName: contact?.name || null,
    to: row.from_number,
    startedAt: row.started_at,
    canListen: req.user.role === "owner" && listenEnabled,
    listenEnabled,
  };
}

// The Live now list: this workspace's registered AI calls on lines the user
// can see.
async function liveList(req, scope) {
  const calls = live
    .list(req.workspace.id)
    .filter((call) => showsLine(scope, call.line));
  return Promise.all(
    calls.map(async (call) => ({
      callSid: call.callSid,
      direction: call.direction,
      personaName: call.personaName,
      line: call.line,
      other: call.other,
      personName:
        (await store.findContact(req.workspace.id, call.other))?.name || null,
      startedAt: call.startedAt,
    })),
  );
}

// Before "/:callSid", which would read "live" as a call SID.
router.get(
  "/live",
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await liveList(req, await lineScope(req.user, req.workspace.id)));
  }),
);

// Server-sent events: sends `initial`, then whatever load() returns each
// time subscribe's callback fires or the timer ticks, only when it changed,
// with a heartbeat comment when idle. load(timerTick) returns null to end the
// stream; a refresh that arrives while one runs is queued, keeping the
// timerTick flag so a tick is never downgraded.
function streamSse(res, { initial, load, subscribe, intervalMs }) {
  let data = initial;
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let previous;
  let busy = false;
  let queued = false;
  let queuedTick = false;
  let heartbeat = Date.now();
  function write() {
    if (res.writableEnded || res.destroyed) return;
    const serialized = JSON.stringify(data);
    if (previous !== serialized) res.write(`data: ${serialized}\n\n`);
    else if (Date.now() - heartbeat > 15000) {
      res.write(": heartbeat\n\n");
      heartbeat = Date.now();
    }
    previous = serialized;
  }
  write();
  async function refresh(timerTick) {
    const tick = timerTick === true;
    if (res.destroyed || res.writableEnded) return;
    if (busy) {
      queued = true;
      queuedTick ||= tick;
      return;
    }
    busy = true;
    try {
      const next = await load(tick);
      if (next === null) return res.end();
      data = next;
      write();
    } catch {
      res.end();
    } finally {
      busy = false;
      if (queued) {
        const again = queuedTick;
        queued = false;
        queuedTick = false;
        void refresh(again);
      }
    }
  }
  const unsubscribe = subscribe(() => void refresh(false));
  const timer = setInterval(() => void refresh(true), intervalMs);
  res.on("close", () => {
    clearInterval(timer);
    unsubscribe();
  });
}

router.get(
  "/live/events",
  safe(async (req, res) => {
    let scope = await lineScope(req.user, req.workspace.id);
    const initial = await liveList(req, scope);
    // The scope is read again only on the timer, so a burst of transcript
    // changes costs no queries beyond the contact lookups.
    streamSse(res, {
      initial,
      intervalMs: 5000,
      subscribe: (onChange) => {
        live.events.on("change", onChange);
        return () => live.events.off("change", onChange);
      },
      load: async (timerTick) => {
        if (timerTick) scope = await lineScope(req.user, req.workspace.id);
        return liveList(req, scope);
      },
    });
  }),
);

router.get(
  "/:callSid",
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const row = await visibleCall(req);
    if (!row) return res.sendStatus(404);
    res.json(await snapshot(req, row));
  }),
);

router.get(
  "/:callSid/events",
  safe(async (req, res) => {
    const sid = req.params.callSid;
    const row = await visibleCall(req);
    if (!row) return res.sendStatus(404);
    streamSse(res, {
      initial: await snapshot(req, row),
      intervalMs: 1000,
      subscribe: (onChange) => {
        live.events.on(sid, onChange);
        return () => live.events.off(sid, onChange);
      },
      load: async () => {
        const current = await visibleCall(req);
        return current ? snapshot(req, current) : null;
      },
    });
  }),
);

router.post(
  "/:callSid/notes",
  safe(async (req, res) => {
    const row = await visibleCall(req);
    if (!row) return res.sendStatus(404);
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > MAX_NOTE)
      return res
        .status(400)
        .json({ error: `Write a note of up to ${MAX_NOTE} characters.` });
    if (isEnded(row))
      return res.status(409).json({ error: "The call has ended." });
    const controls = live.get(row.call_sid);
    if (!controls)
      return res.status(409).json({ error: "The call hasn't connected yet." });
    controls.ownerNote(text);
    await store.addOwnerNote(row.call_sid, {
      text,
      by: req.user.id,
      at: new Date().toISOString(),
    });
    res.sendStatus(204);
  }),
);

router.post(
  "/:callSid/end",
  safe(async (req, res) => {
    const row = await visibleCall(req);
    if (!row) return res.sendStatus(404);
    if (isEnded(row)) return res.sendStatus(204);
    const controls = live.get(row.call_sid);
    if (controls) controls.endByOwner();
    else if (row.direction !== "outbound") {
      // An inbound call has no ringing phase here: without a session (it
      // ended, or it was cut off by a restart) there is nothing to hang up,
      // and the call may now be with a person.
      return res
        .status(409)
        .json({ error: "This call is no longer with the agent." });
    } else {
      // Still ringing: cancel it; the status webhook records no_answer.
      const provider = await getProvider(
        req.workspace.id,
        await store.numberOfConnection(
          req.workspace.id,
          row.provider_connection_id,
        ),
      );
      const call = provider.client.calls(row.call_sid);
      const { status } = (await call.update({ status: "canceled" })) || {};
      // Answered before its session registered: Twilio ignores a cancel on a
      // call in progress and answers with the call as it is, so hang it up.
      if (!FINISHED.has(status)) await call.update({ status: "completed" });
    }
    res.sendStatus(204);
  }),
);

// A single-use ticket for the tab's listen socket. The fork itself starts
// when that socket connects, so a ticket that is never used never starts a
// billed fork. Owners only; the switch is checked first so that, while off,
// the route looks absent to everyone.
router.post(
  "/:callSid/listen",
  safe(async (req, res) => {
    if (!getConfig().listenEnabled) return res.sendStatus(404);
    if (req.user.role !== "owner") return res.sendStatus(403);
    const row = await visibleCall(req);
    if (!row) return res.sendStatus(404);
    if (!live.get(row.call_sid))
      return res.status(409).json({ error: "The call isn't live." });
    res.set("Cache-Control", "no-store");
    res.json({
      ticket: listenTickets.issue({
        userId: req.user.id,
        workspaceId: req.workspace.id,
        callSid: row.call_sid,
      }),
    });
  }),
);

module.exports = router;
