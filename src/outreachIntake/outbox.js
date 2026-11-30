/* Writes jack.call.v1 events to outreach_outbox. Called with the same
database client (and so the same transaction) as the call row change. The
unique keys on event_id and (call_sid, revision) make a repeat a no-op. */

const { CONTRACT } = require("./contract");
const { buildPayload } = require("./payload");
const { getConfig, inWorkspace } = require("./config");

// Leads of the configured workspace go to Outreach (a call from any other
// workspace never does). A later revision may also report not_a_lead, but
// only for a call already reported as a lead (checked in the insert).
const shouldEnqueue = (row, revision = 1, env = process.env) =>
  Boolean(
    row &&
      // AI calls placed by the owner are not inbound leads.
      row.direction !== "outbound" &&
      (row.outcome === "lead" ||
        (row.outcome === "not_a_lead" && revision > 1)) &&
      inWorkspace(row, getConfig(env)),
  );

// Inserts the event for `row` at `revision`. Returns true when a new event
// was stored, false when the row does not qualify, the event already exists,
// or (for not_a_lead) the call was never reported as a lead.
async function enqueue(db, row, revision, options = {}) {
  const { env = process.env, occurredAt } = options;
  if (!shouldEnqueue(row, revision, env)) return false;
  const payload = buildPayload(row, {
    revision,
    occurredAt,
    sourceBaseUrl: getConfig(env).sourceBaseUrl,
  });
  const result = await db.query(
    `INSERT INTO outreach_outbox
       (event_id, call_sid, revision, contract, payload, status, attempts, next_attempt_at)
     SELECT $1, $2, $3, $4, $5::jsonb, 'PENDING', 0, now()
     WHERE $6::boolean OR EXISTS (
       SELECT 1 FROM outreach_outbox WHERE call_sid = $2 AND revision = 1)
     ON CONFLICT DO NOTHING`,
    [
      payload.event_id,
      row.call_sid,
      revision,
      CONTRACT,
      JSON.stringify(payload),
      row.outcome === "lead",
    ],
  );
  return result.rowCount > 0;
}

module.exports = { enqueue, shouldEnqueue };
