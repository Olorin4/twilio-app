/* The owner's browser API for AI calls: list agents, check calling hours,
place a call, and watch, steer or end it. Owners only. */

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

const router = Router();
router.use(requireOwner);

const callSidPattern = /^CA[0-9a-f]{32}$/i;
const MAX_BRIEF = 4000;
const MAX_NOTE = 1000;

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
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await agentList(req.workspace.id));
  }),
);

router.get("/window", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(callWindow(String(req.query.to || "")));
});

router.post(
  "/",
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
    const provider = await getProvider(workspaceId, agent.numberId);
    const base = `${(process.env.TWILIO_WEBHOOK_BASE_URL || "").replace(/\/$/, "")}/webhooks/${provider.id}/receptionist/outbound`;
    const call = await provider.client.calls.create({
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
    await store.startOutboundCall({
      callSid: call.sid,
      workspaceId,
      connectionId: provider.id,
      to,
      agentProfileId: profile.id,
      brief,
      callerNotesSnapshot: contact?.notes || null,
      placedBy: req.user.id,
    });
    publish();
    return res.status(201).json({ callSid: call.sid });
  }),
);

// The row for :callSid, only when it belongs to this workspace.
async function ownedCall(req) {
  if (!callSidPattern.test(req.params.callSid)) return null;
  const row = await store.getOutboundCall(req.params.callSid);
  return row && row.workspace_id === req.workspace.id ? row : null;
}

async function snapshot(req, row) {
  const sid = row.call_sid;
  const status = live.get(sid) ? "live" : row.ended_at ? "ended" : "ringing";
  const contact = await store.findContact(req.workspace.id, row.from_number);
  return {
    callSid: sid,
    status,
    outcome: row.outcome || null,
    transcript:
      status === "ended" ? row.transcript || [] : live.readTranscript(sid),
    brief: row.brief || "",
    personName: contact?.name || null,
    to: row.from_number,
    startedAt: row.started_at,
  };
}

router.get(
  "/:callSid",
  safe(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const row = await ownedCall(req);
    if (!row) return res.sendStatus(404);
    res.json(await snapshot(req, row));
  }),
);

router.get(
  "/:callSid/events",
  safe(async (req, res) => {
    const sid = req.params.callSid;
    let row = await ownedCall(req);
    if (!row) return res.sendStatus(404);
    let data = await snapshot(req, row);
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    let previous;
    let busy = false;
    let queued = false;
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
    async function refresh() {
      if (res.destroyed || res.writableEnded) return;
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      try {
        row = await ownedCall(req);
        if (!row) return res.end();
        data = await snapshot(req, row);
        write();
      } catch {
        res.end();
      } finally {
        busy = false;
        if (queued) {
          queued = false;
          void refresh();
        }
      }
    }
    live.events.on(sid, refresh);
    const timer = setInterval(refresh, 1000);
    res.on("close", () => {
      clearInterval(timer);
      live.events.off(sid, refresh);
    });
  }),
);

router.post(
  "/:callSid/notes",
  safe(async (req, res) => {
    const row = await ownedCall(req);
    if (!row) return res.sendStatus(404);
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > MAX_NOTE)
      return res
        .status(400)
        .json({ error: `Write a note of up to ${MAX_NOTE} characters.` });
    if (row.ended_at)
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
    const row = await ownedCall(req);
    if (!row) return res.sendStatus(404);
    if (row.ended_at) return res.sendStatus(204);
    const controls = live.get(row.call_sid);
    if (controls) controls.endByOwner();
    else {
      // Still ringing: cancel it; the status webhook records no_answer.
      const provider = await getProvider(
        req.workspace.id,
        await store.numberOfConnection(
          req.workspace.id,
          row.provider_connection_id,
        ),
      );
      await provider.client.calls(row.call_sid).update({ status: "canceled" });
    }
    res.sendStatus(204);
  }),
);

module.exports = router;
