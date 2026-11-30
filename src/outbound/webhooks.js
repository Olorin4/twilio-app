/* The Twilio webhooks of a call the AI agent places: the answer (hand the
call to ConversationRelay), the answering-machine verdict, the end of the
relay session, and the call's final status. Each route checks the connection's Twilio signature first
(router.js). The call row is inserted only after Twilio accepts the call, and
an insert failure cancels it, so every handler tolerates a missing row. */

const {
  twiml: { VoiceResponse },
} = require("twilio");
const store = require("../receptionist/store");
const tokens = require("../receptionist/tokens");
const { getConfig, sayOptions } = require("../receptionist/config");
const { outboundFixedLines } = require("../receptionist/prompt");
const { relayTwiml } = require("../receptionist/twiml");
const { getProfile } = require("../agentProfiles");
const { getProviderForWebhook } = require("../providerContext");
const { publish } = require("../messageEvents");
const { callWindow } = require("./quietHours");
const live = require("./live");

const callSidPattern = /^CA[0-9a-f]{32}$/i;
// Twilio's AnsweredBy values are short snake_case words.
const verdictPattern = /^[a-z_]{1,40}$/;

const NO_ANSWER = new Set(["no-answer", "busy", "canceled"]);

function hangup() {
  const response = new VoiceResponse();
  response.hangup();
  return response.toString();
}

// The outbound row for this call, open or closed, only when it was placed
// through the connection (and so the workspace) this webhook is signed for.
async function ownRow(req) {
  const sid = req.body?.CallSid;
  if (!callSidPattern.test(sid || "")) return null;
  const connection = req.providerConnection;
  if (!connection) return null;
  const row = await store.getOutboundCall(sid);
  if (!row || row.direction !== "outbound") return null;
  return row.workspace_id === connection.workspaceId &&
    row.provider_connection_id === connection.id
    ? row
    : null;
}

// Name and line details only shape what the agent says; a failed lookup
// must not hang up on someone who has just answered.
async function personName(row) {
  try {
    return (
      (await store.findContact(row.workspace_id, row.from_number))?.name || ""
    );
  } catch (error) {
    console.error("AI call contact lookup failed:", error.message);
    return "";
  }
}

// On an outbound call Twilio's From is the agent's own line.
async function line(req) {
  try {
    const provider = await getProviderForWebhook(
      req.providerConnection,
      req.body.From,
    );
    return {
      lineNumber: provider.phoneNumber,
      lineLabel: provider.numberLabel || "",
    };
  } catch (error) {
    console.error("AI call line lookup failed:", error.message);
    return { lineNumber: req.body.From, lineLabel: "" };
  }
}

async function answerTwiml(req) {
  const baseUrl = process.env.TWILIO_WEBHOOK_BASE_URL;
  if (!baseUrl) return null;
  const row = await ownRow(req);
  if (!row || row.ended_at) return null;
  const profile = await getProfile(row.agent_profile_id);
  if (!profile || profile.workspaceId !== row.workspace_id) return null;
  const config = getConfig();
  const [name, { lineNumber, lineLabel }] = await Promise.all([
    personName(row),
    line(req),
  ]);
  const connectionId = req.providerConnection.id;
  // Minted now, not at dial time, so the 60-second token outlives any ring.
  const token = tokens.mint({
    callSid: row.call_sid,
    workspaceId: row.workspace_id,
    connectionId,
    from: row.from_number,
    agentProfileId: profile.id,
    direction: "outbound",
    personName: name,
    personNumber: row.from_number,
    personZone: callWindow(row.from_number).zone,
    lineLabel,
    lineNumber,
    callerNotes: row.caller_notes_snapshot || "",
    brief: row.brief || "",
    memory: row.memory_snapshot || "",
  });
  return relayTwiml({
    token,
    connectionId,
    config,
    baseUrl,
    profile,
    greeting: null,
    // Not the inbound ended handler, which would ring the softphones or
    // thank the person for calling.
    action: "/receptionist/outbound/ended",
  });
}

// POST /webhooks/:connectionId/receptionist/outbound/answer. Anything but an
// open outbound call of this workspace is hung up.
async function outboundAnswer(req, res) {
  res.type("text/xml");
  try {
    const twiml = await answerTwiml(req);
    if (twiml) return res.send(twiml);
  } catch (error) {
    console.error("AI call answer failed:", error.message);
  }
  return res.send(hangup());
}

// POST …/outbound/amd. Only a call placed through this connection is acted
// on. The live session gets the verdict before it is recorded, since its
// opening line waits on it.
async function outboundAmd(req, res) {
  const answeredBy = req.body?.AnsweredBy;
  try {
    const row = verdictPattern.test(answeredBy || "")
      ? await ownRow(req)
      : null;
    if (row) {
      try {
        live.get(row.call_sid)?.machineVerdict(answeredBy);
      } catch (error) {
        console.error("AI call verdict failed:", error.message);
      }
      await store.setAnsweredBy(row.call_sid, answeredBy, row.workspace_id);
    }
  } catch (error) {
    console.error("AI call verdict not saved:", error.message);
  }
  res.sendStatus(204);
}

// POST …/outbound/ended: Twilio's <Connect action> when the relay session
// is over. A session that ended normally has already said goodbye; one that
// failed gets the outbound fallback line, never inbound copy or a ring.
// The row is left to the session's after-call step or the status webhook.
function outboundEnded(req, res) {
  const status = req.body?.SessionStatus;
  const response = new VoiceResponse();
  if (status !== "ended" && status !== "completed") {
    console.error(
      "AI call session failed:",
      req.body?.ErrorCode || "unknown error",
    );
    // The fallback line names no company, so no profile is needed.
    response.say(
      sayOptions(),
      outboundFixedLines({ companyName: "" }).fallback,
    );
  }
  response.hangup();
  res.type("text/xml");
  return res.send(response.toString());
}

// The outcome Twilio's final status settles, or null when the session's own
// after-call step owns the row (or the status settles nothing).
function statusOutcome(status, sid) {
  if (NO_ANSWER.has(status)) return "no_answer";
  if (status === "failed") return "failed";
  // Answered, but no session ever ran (the relay never connected): nothing
  // else will close the row. A session that ran closes it itself.
  if (status === "completed" && !live.get(sid) && !live.wasSeen(sid))
    return "failed";
  return null;
}

// POST …/outbound/status. finishCall only updates an open row, so a row the
// session already closed is left as it is.
async function outboundStatus(req, res) {
  const sid = req.body?.CallSid;
  try {
    const outcome = statusOutcome(req.body?.CallStatus, sid);
    if (outcome && (await ownRow(req)))
      await store.finishCall(sid, { outcome });
    res.sendStatus(204);
  } catch (error) {
    console.error("AI call status failed:", error.message);
    res.sendStatus(503);
  } finally {
    // Open browser lists refresh on this, as for any other call change.
    publish();
  }
}

module.exports = {
  outboundAnswer,
  outboundAmd,
  outboundEnded,
  outboundStatus,
};
