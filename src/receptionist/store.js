/* All SQL for receptionist_calls: one row per call the AI receptionist
answered. A row is opened when the call is handed to the agent and closed
once, by the after-call step. */

const pool = require("../db");
const outbox = require("../outreachIntake/outbox");
const { lineCondition } = require("../visibility");

/* Whether the person may see a lead (alias c), with params numbered from
firstParam. A lead follows its call's dialed line (the call_logs row's
to_number, in the same workspace) under the visibility scope. A lead whose
call row is missing is visible to owners; to anyone else only when it is an
outbound call whose placing line (line_number, recorded when it was placed:
its call_logs row arrives only with reconciliation) is one of their visible
lines. No scope sees nothing. */
function leadCondition(scope, firstParam) {
  const line = lineCondition(
    scope,
    "CASE WHEN c.direction = 'outbound' THEN vc.from_number ELSE vc.to_number END",
    "vc.from_number",
    firstParam,
  );
  const logged = `SELECT 1 FROM call_logs vc WHERE vc.call_sid = c.call_sid AND vc.workspace_id = c.workspace_id`;
  const all = scope?.all === true;
  return {
    sql: `(CASE WHEN EXISTS (${logged}) THEN EXISTS (${logged} AND ${line.sql})
      WHEN $${firstParam + 2}::boolean THEN true
      ELSE c.direction = 'outbound' AND c.line_number IS NOT NULL
        AND c.line_number = ANY($${firstParam + 3}::text[]) END)`,
    params: [...line.params, all, all ? [] : (scope?.visible ?? [])],
  };
}

// Every kind's outcomes (kinds.js), plus the two the app records itself.
const OUTCOMES = [
  "lead",
  "not_a_lead",
  "message",
  "urgent",
  "support_request",
  "not_support",
  "prospect",
  "spam",
  "not_interested",
  "voicemail",
  "no_answer",
  "abandoned",
  "failed",
];
const STATUSES = ["new", "called", "dismissed"];

const json = (value) => (value == null ? null : JSON.stringify(value));

// Runs `change` (the call row update) and, for a lead of the Outreach intake
// workspace, queues the Outreach event in the same transaction, so a
// committed lead always has its event.
// The event insert runs under a savepoint: if it fails (say the outbox table
// is not migrated yet) the call row is still saved and only the event is
// skipped - the backfill script can add it later. Saving the lead matters
// more than telling Outreach about it.
async function changeWithEvent(sql, params, revision) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(sql, params);
    const row = result.rows[0] || null;
    if (outbox.shouldEnqueue(row, revision)) {
      await client.query("SAVEPOINT outreach_event");
      try {
        await outbox.enqueue(client, row, revision);
        await client.query("RELEASE SAVEPOINT outreach_event");
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT outreach_event");
        console.error("Outreach event not queued:", error.code || "ERROR");
      }
    }
    await client.query("COMMIT");
    return row;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function startCall({
  callSid,
  workspaceId,
  connectionId,
  from,
  agentProfileId,
  callerVerified,
}) {
  await pool.query(
    `INSERT INTO receptionist_calls
       (call_sid, workspace_id, provider_connection_id, from_number, agent_profile_id, caller_verified)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (call_sid) DO NOTHING`,
    [
      callSid,
      workspaceId,
      connectionId || null,
      from,
      agentProfileId || null,
      typeof callerVerified === "boolean" ? callerVerified : null,
    ],
  );
}

// An outbound call is recorded right after Twilio accepts it, so webhooks
// that arrive first must tolerate a missing row. from_number holds the other party's number, as for inbound calls;
// line_number the line it was placed from.
async function startOutboundCall({
  callSid,
  workspaceId,
  connectionId,
  to,
  agentProfileId,
  brief,
  callerNotesSnapshot,
  memorySnapshot,
  placedBy,
  lineNumber,
}) {
  await pool.query(
    `INSERT INTO receptionist_calls
       (call_sid, workspace_id, provider_connection_id, from_number,
        agent_profile_id, direction, brief, caller_notes_snapshot, memory_snapshot,
        placed_by, line_number)
     VALUES ($1, $2, $3, $4, $5, 'outbound', $6, $7, $8, $9, $10)
     ON CONFLICT (call_sid) DO NOTHING`,
    [
      callSid,
      workspaceId,
      connectionId || null,
      to,
      agentProfileId || null,
      brief || null,
      callerNotesSnapshot || null,
      memorySnapshot || null,
      placedBy || null,
      lineNumber || null,
    ],
  );
}

// Any direction: the row for a call, for the browser API.
async function getAiCall(callSid) {
  const result = await pool.query(
    "SELECT * FROM receptionist_calls WHERE call_sid = $1",
    [callSid],
  );
  return result.rows[0] || null;
}

// The line a call used, from its call_logs row (which arrives with
// reconciliation): the dialed number when inbound, the caller ID when
// outbound. Null while there is no such row, like leadCondition.
async function callLine(callSid, workspaceId, direction) {
  const result = await pool.query(
    `SELECT CASE WHEN $3 = 'outbound' THEN from_number ELSE to_number END AS line
     FROM call_logs WHERE call_sid = $1 AND workspace_id = $2 LIMIT 1`,
    [callSid, workspaceId, direction],
  );
  return result.rows[0]?.line || null;
}

async function getOutboundCall(callSid) {
  const result = await pool.query(
    `SELECT * FROM receptionist_calls
     WHERE call_sid = $1 AND direction = 'outbound'`,
    [callSid],
  );
  return result.rows[0] || null;
}

// Twilio's answering-machine verdict for a call the agent placed, in this
// workspace. Written whenever it arrives, open or closed, since it can land
// after the session.
async function setAnsweredBy(callSid, answeredBy, workspaceId) {
  await pool.query(
    `UPDATE receptionist_calls SET answered_by = $2
     WHERE call_sid = $1 AND workspace_id = $3 AND direction = 'outbound'`,
    [callSid, answeredBy, workspaceId],
  );
}

async function addOwnerNote(callSid, { text, by, at }) {
  await pool.query(
    `UPDATE receptionist_calls
     SET owner_notes = COALESCE(owner_notes, '[]'::jsonb) || $2::jsonb
     WHERE call_sid = $1`,
    [callSid, JSON.stringify([{ text, by, at }])],
  );
}

// One AI call to a number at a time: an outbound row still open that started
// in the last 10 minutes (older open rows are calls that never closed).
async function hasOpenOutboundCall(workspaceId, to) {
  const result = await pool.query(
    `SELECT 1 FROM receptionist_calls
     WHERE workspace_id = $1 AND from_number = $2 AND direction = 'outbound'
       AND ended_at IS NULL AND started_at >= now() - interval '10 minutes'
     LIMIT 1`,
    [workspaceId, to],
  );
  return result.rows.length > 0;
}

// The workspace's AI calls that have not finished, newest first, for the
// owner's drawer to reattach to after a reload. An hour covers the longest
// call; an older row left open is a lost status callback, not a live call.
async function listOpenOutboundCalls(workspaceId) {
  const result = await pool.query(
    `SELECT c.call_sid, c.from_number, c.brief, c.agent_profile_id,
       c.started_at, p.persona_name,
       (SELECT pc.name FROM phone_contacts pc
         WHERE pc.workspace_id = c.workspace_id AND pc.phone = c.from_number
         ORDER BY lower(pc.name), pc.id LIMIT 1) AS person_name
     FROM receptionist_calls c
     LEFT JOIN agent_profiles p
       ON p.id = c.agent_profile_id AND p.workspace_id = c.workspace_id
     WHERE c.workspace_id = $1 AND c.direction = 'outbound'
       AND c.ended_at IS NULL AND c.started_at >= now() - interval '1 hour'
     ORDER BY c.started_at DESC`,
    [workspaceId],
  );
  return result.rows;
}

// The workspace's lines that an AI agent answers, with the agent they use.
async function listAgentNumbers(workspaceId) {
  const result = await pool.query(
    `SELECT n.id AS number_id, n.phone_number, n.label, n.agent_profile_id
     FROM connection_numbers n JOIN provider_connections c ON c.id = n.connection_id
     WHERE c.workspace_id = $1 AND n.handler = 'ai_agent'
     ORDER BY n.phone_number`,
    [workspaceId],
  );
  return result.rows;
}

// Any line of a connection: its credentials are the same for all of them,
// which is all cancelling a ringing call needs.
async function numberOfConnection(workspaceId, connectionId) {
  const result = await pool.query(
    `SELECT n.id FROM connection_numbers n
     JOIN provider_connections c ON c.id = n.connection_id
     WHERE c.workspace_id = $1 AND c.id = $2 ORDER BY n.phone_number LIMIT 1`,
    [workspaceId, connectionId],
  );
  return result.rows[0]?.id || null;
}

// The saved contact for a number in this workspace, for the agent's notes
// and Driver/Broker type.
// Two contacts may share a number; the first in the Contacts list's order
// wins, the same one every lookup of a number picks.
async function findContact(workspaceId, phone) {
  const result = await pool.query(
    `SELECT name, notes, contact_type FROM phone_contacts
     WHERE workspace_id = $1 AND phone = $2
     ORDER BY lower(name), id LIMIT 1`,
    [workspaceId, phone],
  );
  return result.rows[0] || null;
}

// How many saved contacts have this number in this workspace. An agent's
// memory carries caller notes only when exactly one does.
async function countContacts(workspaceId, phone) {
  const result = await pool.query(
    `SELECT count(*)::int AS count FROM phone_contacts
     WHERE workspace_id = $1 AND phone = $2`,
    [workspaceId, phone],
  );
  return Number(result.rows[0]?.count) || 0;
}

// Closes a call. Only an open call is updated, so whichever caller gets
// there first wins and a second attempt changes nothing. A lead also queues
// revision 1 of its Outreach event (summary pending).
async function finishCall(callSid, fields = {}) {
  if (!OUTCOMES.includes(fields.outcome))
    throw new Error("Unknown receptionist call outcome.");
  return changeWithEvent(
    `UPDATE receptionist_calls SET
       ended_at = now(), outcome = $2, caller_name = $3, company = $4,
       mc_number = $5, usdot = $6, mc_verified = $7, callback_number = $8,
       callback_promise = $9, carrier = $10::jsonb, details = $11::jsonb,
       summary = $12, script = $13::jsonb,
       transcript = COALESCE($14::jsonb, transcript)
     WHERE call_sid = $1 AND ended_at IS NULL
     RETURNING *`,
    [
      callSid,
      fields.outcome,
      fields.callerName || null,
      fields.company || null,
      fields.mcNumber || null,
      fields.usdot || null,
      Boolean(fields.mcVerified),
      fields.callbackNumber || null,
      fields.callbackPromise || null,
      json(fields.carrier),
      json(fields.details),
      fields.summary || null,
      json(fields.script),
      json(fields.transcript),
    ],
    1,
  );
}

// The daily limit is per profile: a caller who reached one business's agent
// three times can still reach another's.
async function countAgentCalls(from, agentProfileId, hours = 24) {
  const result = await pool.query(
    `SELECT count(*) FROM receptionist_calls
     WHERE from_number = $1 AND agent_profile_id = $2
       AND started_at >= now() - make_interval(hours => $3)`,
    [from, agentProfileId, hours],
  );
  return Number(result.rows[0].count);
}

// A call the agent is still on is hidden. One that was never closed (the
// process died, or the session never started) shows as failed after 15
// minutes, so nothing is silently lost. Each row names the agent that took
// the call; a call from before agent profiles has nulls there. An AI call
// also names who placed it and the person's saved contact (the same one
// findContact picks), when there are such.
async function listCalls(workspaceId, scope, limit = 50) {
  const visible = leadCondition(scope, 3);
  const result = await pool.query(
    `SELECT c.call_sid, c.from_number, c.started_at, c.ended_at,
       COALESCE(c.outcome, 'failed') AS outcome, c.status, c.caller_name,
       c.company, c.mc_number, c.usdot, c.mc_verified, c.callback_number,
       c.callback_promise, c.carrier, c.details, c.summary, c.script,
       c.transcript, c.direction, c.brief, c.placed_by, c.answered_by,
       p.kind AS agent_kind,
       p.persona_name AS agent_persona_name,
       COALESCE(NULLIF(pu.display_name, ''), pu.username) AS placed_by_name,
       CASE WHEN c.direction = 'outbound' THEN
         (SELECT pc.name FROM phone_contacts pc
           WHERE pc.workspace_id = c.workspace_id AND pc.phone = c.from_number
           ORDER BY lower(pc.name), pc.id LIMIT 1)
       END AS person_name
     FROM receptionist_calls c
     LEFT JOIN agent_profiles p
       ON p.id = c.agent_profile_id AND p.workspace_id = c.workspace_id
     LEFT JOIN app_users pu ON pu.id = c.placed_by
     WHERE c.workspace_id = $1
       AND (c.ended_at IS NOT NULL OR c.started_at < now() - interval '15 minutes')
       AND ${visible.sql}
     ORDER BY c.started_at DESC
     LIMIT $2`,
    [workspaceId, limit, ...visible.params],
  );
  return result.rows;
}

// False when no lead in the workspace has the SID, or the person may not
// see it: a hidden lead is answered like an unknown one.
async function setStatus(workspaceId, callSid, status, scope) {
  if (!STATUSES.includes(status)) return false;
  const visible = leadCondition(scope, 4);
  const result = await pool.query(
    `UPDATE receptionist_calls c
     SET status = $3, handled_at = CASE WHEN $3 = 'new' THEN NULL ELSE now() END
     WHERE c.workspace_id = $1 AND c.call_sid = $2 AND ${visible.sql}`,
    [workspaceId, callSid, status, ...visible.params],
  );
  return result.rowCount > 0;
}

// Cards that still need the owner: the outcomes that are emailed (a lead or
// a message of any kind), or a call the agent failed on - including one that
// was never closed, which the list shows as failed.
async function countNew(workspaceId, scope) {
  const visible = leadCondition(scope, 2);
  const result = await pool.query(
    `SELECT count(*) FROM receptionist_calls c
     WHERE c.workspace_id = $1 AND c.status = 'new'
       AND (c.outcome IN ('lead', 'not_a_lead', 'message', 'urgent',
                          'support_request', 'prospect', 'failed')
         OR (c.outcome IS NULL AND c.started_at < now() - interval '15 minutes'))
       AND ${visible.sql}`,
    [workspaceId, ...visible.params],
  );
  return Number(result.rows[0].count);
}

// Adds the after-call summary to a call that is already saved. The
// transcript and carrier record written when the call closed are left alone.
// A lead also queues revision 2 of its Outreach event (summary or
// UNAVAILABLE); so does a call reported as a lead that the summary found was
// not_a_lead, so Outreach can retract it.
async function updateSummary(callSid, fields = {}) {
  if (!OUTCOMES.includes(fields.outcome))
    throw new Error("Unknown receptionist call outcome.");
  return changeWithEvent(
    `UPDATE receptionist_calls SET
       outcome = $2, caller_name = $3, company = $4, mc_number = $5,
       usdot = $6, mc_verified = $7, callback_number = $8,
       callback_promise = $9, details = $10::jsonb, summary = $11,
       script = $12::jsonb
     WHERE call_sid = $1 AND ended_at IS NOT NULL
     RETURNING *`,
    [
      callSid,
      fields.outcome,
      fields.callerName || null,
      fields.company || null,
      fields.mcNumber || null,
      fields.usdot || null,
      Boolean(fields.mcVerified),
      fields.callbackNumber || null,
      fields.callbackPromise || null,
      json(fields.details),
      fields.summary || null,
      json(fields.script),
    ],
    2,
  );
}

// Records what the call cost beyond Twilio's own call charge. Either figure
// may be null when it could not be worked out.
async function saveCosts(callSid, { usage, claudeCost, relayCost } = {}) {
  await pool.query(
    `UPDATE receptionist_calls
     SET usage = $2::jsonb, claude_cost = $3, relay_cost = $4
     WHERE call_sid = $1`,
    [callSid, json(usage || []), claudeCost ?? null, relayCost ?? null],
  );
}

// What an inbound agent knew about the caller (spec section 5): the
// <history> its session used, kept for audit and never shown in the app.
async function saveMemorySnapshot(callSid, text) {
  await pool.query(
    "UPDATE receptionist_calls SET memory_snapshot = $2 WHERE call_sid = $1",
    [callSid, text],
  );
}

// Removes the record of a call that was never handed to the agent after all.
async function discardCall(callSid) {
  await pool.query(
    "DELETE FROM receptionist_calls WHERE call_sid = $1 AND ended_at IS NULL",
    [callSid],
  );
}

module.exports = {
  leadCondition,
  OUTCOMES,
  STATUSES,
  startCall,
  startOutboundCall,
  getOutboundCall,
  getAiCall,
  callLine,
  setAnsweredBy,
  addOwnerNote,
  hasOpenOutboundCall,
  listOpenOutboundCalls,
  listAgentNumbers,
  findContact,
  countContacts,
  numberOfConnection,
  finishCall,
  countAgentCalls,
  listCalls,
  setStatus,
  countNew,
  updateSummary,
  discardCall,
  saveCosts,
  saveMemorySnapshot,
};
