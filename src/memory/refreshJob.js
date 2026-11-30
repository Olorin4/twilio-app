/* Nightly stage refresh of the kept outreach copy, so Won/Lost deals stop
reaching Jack within a day. Runs at 03:00 America/New_York, only for the Iron
Wing workspace. Phone numbers are never logged. */

const pool = require("../db");
const client = require("./outreachClient");
const { saveStages } = require("./outreachContext");
const intake = require("../outreachIntake/config");
const { getConfig } = require("../receptionist/config");

const BATCH_SIZE = 500;
// Outreach allows itself 15 s for a batch of 500; wait a little longer.
const STAGES_TIMEOUT_MS = 20000;
const ZONE = "America/New_York";
const RUN_HOUR = 3;

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

function zoneParts(date) {
  const p = {};
  for (const { type, value } of fmt.formatToParts(date))
    p[type] = Number(value);
  return p;
}

// The instant at which New York's wall clock reads y-m-d 03:00.
function newYorkInstant(y, m, d) {
  const wall = Date.UTC(y, m - 1, d, RUN_HOUR);
  let guess = wall;
  for (let i = 0; i < 3; i += 1) {
    const p = zoneParts(new Date(guess));
    const shown = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    guess += wall - shown;
  }
  return new Date(guess);
}

function nextRunAt(now = new Date()) {
  const p = zoneParts(now);
  for (let add = 0; add < 3; add += 1) {
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + add));
    const at = newYorkInstant(
      day.getUTCFullYear(),
      day.getUTCMonth() + 1,
      day.getUTCDate(),
    );
    if (at.getTime() > now.getTime()) return at;
  }
  /* istanbul ignore next */
  throw new Error("no next run");
}

async function refreshStages(workspaceId) {
  const { rows } = await pool.query(
    "SELECT DISTINCT phone FROM phone_contacts WHERE workspace_id = $1 AND phone LIKE '+%'",
    [workspaceId],
  );
  const phones = rows.map((r) => r.phone);
  let fetched = 0;
  let failedBatches = 0;
  for (let i = 0; i < phones.length; i += BATCH_SIZE) {
    const batch = phones.slice(i, i + BATCH_SIZE);
    try {
      const results = await client.fetchStages(batch, {
        timeoutMs: STAGES_TIMEOUT_MS,
      });
      await saveStages(workspaceId, results);
      fetched += batch.length;
    } catch {
      failedBatches += 1;
      console.warn("outreach stage refresh batch failed");
    }
  }
  return { fetched, failedBatches };
}

let timer = null;
let running = false;
let stopped = true;

function arm() {
  if (stopped) return;
  const delay = nextRunAt(new Date()).getTime() - Date.now();
  timer = setTimeout(tick, Math.max(delay, 1000));
  timer.unref();
}

async function tick() {
  timer = null;
  if (stopped) return;
  if (!running) {
    running = true;
    try {
      const workspaceId = intake.getConfig().workspaceId;
      const out = await refreshStages(workspaceId);
      console.log(
        `Outreach stage refresh done: ${out.fetched} refreshed, ${out.failedBatches} failed batches.`,
      );
    } catch {
      console.error("Outreach stage refresh failed");
    } finally {
      running = false;
    }
  }
  arm();
}

function startRefreshJob() {
  const config = getConfig();
  const { url, token, secret } = config.outreachContext || {};
  if (!config.memoryEnabled || !url || !token || !secret) return false;
  if (!intake.getConfig().workspaceId) return false;
  if (!stopped) return true;
  stopped = false;
  arm();
  return true;
}

function stopRefreshJob() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = { nextRunAt, refreshStages, startRefreshJob, stopRefreshJob };
