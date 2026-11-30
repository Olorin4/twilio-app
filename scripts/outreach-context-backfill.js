/* Fetches the full outreach context for every saved Iron Wing contact, one
per second, so each has a kept copy at go-live.
Usage: DB_URL=... node scripts/outreach-context-backfill.js
Prints counts only, never phone numbers. Safe to rerun. */
require("dotenv").config({ quiet: true });
const pool = require("../src/db");
const intake = require("../src/outreachIntake/config");
const { getConfig } = require("../src/receptionist/config");
const { getOutreachContext } = require("../src/memory/outreachContext");

// Longer than outreach's own route limit; no caller is waiting here.
const TIMEOUT_MS = 12000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function backfill({ workspaceId, db = pool, delayMs = 1000 } = {}) {
  const { rows } = await db.query(
    "SELECT DISTINCT phone FROM phone_contacts WHERE workspace_id = $1 AND phone LIKE '+%' ORDER BY phone",
    [workspaceId],
  );
  const counts = { fetched: 0, found: 0, ambiguous: 0, failed: 0 };
  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0 && delayMs) await sleep(delayMs);
    const { context, stale } = await getOutreachContext(
      workspaceId,
      rows[i].phone,
      { fresh: true, timeoutMs: TIMEOUT_MS },
    );
    // A stale answer fell back to the kept copy: the fetch failed.
    if (stale || !context) counts.failed += 1;
    else {
      counts.fetched += 1;
      if (context.ambiguous) counts.ambiguous += 1;
      else if (context.found) counts.found += 1;
    }
  }
  return counts;
}

async function main() {
  if (!process.env.DB_URL) throw new Error("DB_URL is required.");
  const { url, token, secret } = getConfig().outreachContext;
  const workspaceId = intake.getConfig().workspaceId;
  if (!url || !token || !secret || !workspaceId)
    throw new Error("Outreach context is not configured.");
  console.log(JSON.stringify(await backfill({ workspaceId })));
}

if (require.main === module)
  main()
    .catch((error) => {
      console.error("Outreach context backfill failed:", error.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());

module.exports = { backfill };
