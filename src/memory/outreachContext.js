/* The kept copy of outreach's context answer, one row per (workspace, phone).
Calls read this copy and never wait on outreach. Only the Iron Wing workspace
(OUTREACH_INTAKE_WORKSPACE_ID) ever calls outreach. Phone numbers are never
logged. */

const pool = require("../db");
const client = require("./outreachClient");
const intake = require("../outreachIntake/config");

const FRESH_TIMEOUT_MS = 6000;
const BACKGROUND_TIMEOUT_MS = 10000;
const CLOSED_STAGES = new Set(["WON", "LOST"]);

function isIronWing(workspaceId) {
  const id = intake.getConfig().workspaceId;
  return Boolean(id && workspaceId && String(workspaceId).toLowerCase() === id);
}

async function readRow(workspaceId, phone) {
  const { rows } = await pool.query(
    `SELECT found, ambiguous, payload, stage_fetched_at, full_fetched_at
       FROM outreach_context WHERE workspace_id = $1 AND phone = $2`,
    [workspaceId, phone],
  );
  return rows[0] || null;
}

// When the kept copy was last read from outreach: the later of its full and
// its stage-only fetch (the nightly refresh updates the stage).
function fetchedAt(row) {
  const time = (value) => {
    const t = value ? new Date(value).getTime() : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  const { full_fetched_at: full, stage_fetched_at: stage } = row;
  if (!full && !stage) return null;
  return time(stage) > time(full) ? stage : full;
}

function contextFromRow(row) {
  return { ...(row.payload || {}), found: row.found, ambiguous: row.ambiguous };
}

async function saveFull(workspaceId, phone, body) {
  const ambiguous = body.ambiguous === true;
  const found = !ambiguous && body.found === true;
  let payload = null;
  if (found) {
    const rest = { ...body };
    delete rest.found;
    delete rest.ambiguous;
    payload = JSON.stringify(rest);
  }
  await pool.query(
    `INSERT INTO outreach_context
       (workspace_id, phone, found, ambiguous, payload, stage_fetched_at, full_fetched_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, now(), now())
     ON CONFLICT (workspace_id, phone) DO UPDATE SET
       found = EXCLUDED.found, ambiguous = EXCLUDED.ambiguous,
       payload = EXCLUDED.payload,
       stage_fetched_at = EXCLUDED.stage_fetched_at,
       full_fetched_at = EXCLUDED.full_fetched_at`,
    [workspaceId, phone, found, ambiguous, payload],
  );
}

async function getOutreachContext(
  workspaceId,
  phone,
  { fresh = false, timeoutMs = FRESH_TIMEOUT_MS } = {},
) {
  if (!isIronWing(workspaceId)) {
    return { context: null, stale: false, fetchedAt: null };
  }
  if (fresh) {
    try {
      const body = await client.fetchContext(phone, {
        stageOnly: false,
        timeoutMs,
      });
      await saveFull(workspaceId, phone, body);
      const ambiguous = body.ambiguous === true;
      const context = ambiguous
        ? { found: false, ambiguous: true }
        : { ...body, ambiguous: false };
      return { context, stale: false, fetchedAt: new Date() };
    } catch {
      // Fall through to the kept copy.
      const row = await readRow(workspaceId, phone).catch(() => null);
      return {
        context: row ? contextFromRow(row) : null,
        stale: true,
        fetchedAt: row ? fetchedAt(row) : null,
      };
    }
  }
  const row = await readRow(workspaceId, phone);
  return {
    context: row ? contextFromRow(row) : null,
    stale: false,
    fetchedAt: row ? fetchedAt(row) : null,
  };
}

function refreshInBackground(workspaceId, phone) {
  if (!isIronWing(workspaceId)) return;
  getOutreachContext(workspaceId, phone, {
    fresh: true,
    timeoutMs: BACKGROUND_TIMEOUT_MS,
  }).catch(() => {
    console.warn("outreach context refresh failed");
  });
}

// Stage-only answers carry no emails, activities or onboarding: update only
// party and opportunity and keep the rest of the kept copy.
async function saveStages(workspaceId, results) {
  if (!isIronWing(workspaceId) || !Array.isArray(results)) return;
  for (const r of results) {
    if (!r || !r.phone) continue;
    const ambiguous = r.ambiguous === true;
    const found = !ambiguous && r.found === true;
    const stage = found
      ? JSON.stringify({
          party: r.party ?? null,
          opportunity: r.opportunity ?? null,
        })
      : null;
    await pool.query(
      `INSERT INTO outreach_context
         (workspace_id, phone, found, ambiguous, payload, stage_fetched_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, now())
       ON CONFLICT (workspace_id, phone) DO UPDATE SET
         found = EXCLUDED.found, ambiguous = EXCLUDED.ambiguous,
         payload = CASE WHEN EXCLUDED.found
           THEN COALESCE(outreach_context.payload, '{}'::jsonb) || EXCLUDED.payload
           ELSE NULL END,
         stage_fetched_at = EXCLUDED.stage_fetched_at`,
      [workspaceId, r.phone, found, ambiguous, stage],
    );
  }
}

// Whether a number is worth keeping a copy for: a saved contact in the
// workspace, or one that already has a kept copy. Spam and one-off callers
// are neither, so a call from them never asks outreach. Iron Wing only.
async function isKnownNumber(workspaceId, phone) {
  if (!isIronWing(workspaceId)) return false;
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM phone_contacts
         WHERE workspace_id = $1 AND phone = $2)
       OR EXISTS (SELECT 1 FROM outreach_context
         WHERE workspace_id = $1 AND phone = $2) AS known`,
    [workspaceId, phone],
  );
  return rows[0]?.known === true;
}

async function isOpenProspect(workspaceId, phone) {
  if (!isIronWing(workspaceId)) return false;
  const row = await readRow(workspaceId, phone);
  if (!row || !row.found || row.ambiguous) return false;
  const stage = row.payload?.opportunity?.stage;
  return Boolean(stage) && !CLOSED_STAGES.has(stage);
}

module.exports = {
  getOutreachContext,
  refreshInBackground,
  saveStages,
  isKnownNumber,
  isOpenProspect,
};
