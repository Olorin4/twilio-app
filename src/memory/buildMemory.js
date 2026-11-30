/* The memory an AI agent gets about the person on a call (Phase 3b, spec
section 3): one <history> block of past contact, assembled from
- the number's phone-app timeline in the workspace (calls, AI calls with
  their summary and brief answers, Live Assist summaries and notes, texts),
  read with agentScope, an allow-list of the shared lines, so history on
  personal, released or unknown lines never reaches an agent. AI calls are
  taken only by the number they were with, never by a callback number a
  caller stated, so a stranger cannot plant a call in someone's memory;
- the kept outreach copy (sales record, activities, emails), unless outreach
  could not tell whose number it is (ambiguous).
Caller notes are not part of it: they reach the agent only in the trusted
<caller_notes> block of the call context (Phase 3a).

The sales record comes first; every other item is one line,
"[<date>] <source>: <text>", newest first across sources. Nothing in an item
can close or forge a tag (< and > become ‹ and ›) or start a line of its own
(whitespace is collapsed). Each item is at most ITEM_MAX characters, the
whole block at most TOTAL_MAX; items past the cap are dropped and counted on
the last line. Past calls contribute summaries, never transcripts.

The timeline is read within TIMELINE_TIME_MS (inbound memory has 1.5 s in
all): past it, or when a later page fails, the items read so far are kept
and the block says more older items were not shown.

Never throws: a source that fails is left out, and with nothing to say the
answer is "". Phone numbers are never logged. */

const pool = require("../db");
const { contactTimeline, OUTCOME_LABELS } = require("../timeline");
const { agentScope } = require("../visibility");

const TOTAL_MAX = 40000;
const ITEM_MAX = 4000;
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const TIMELINE_TIME_MS = 800;
const OPEN = "<history>\n";
const CLOSE = "\n</history>";
// Room kept for the "N older items not shown" line.
const TRAILER_ROOM = 64;
const DEFAULT_TIME_ZONE = "America/New_York";
const PHONE = /^\+[1-9]\d{7,14}$/;
const NO_SUMMARY_YET = "(summary not ready yet)";
const NOTHING_SAID = "(nothing was said)";

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);

// Plain text on one line, with no angle brackets: < > and their lookalikes
// (fullwidth, CJK and small forms) become ‹ ›. Control characters (C0 and C1,
// NEL among them) and line breaks become spaces, so no item can start a line
// of its own. Anything that is not a string or a number reads as nothing.
function clean(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return (
    String(value)
      .replace(/[<\uFF1C\u3008\u300A\uFE64]/g, "‹")
      .replace(/[>\uFF1E\u3009\u300B\uFE65]/g, "›")
      // eslint-disable-next-line no-control-regex -- removing them is the point
      .replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ")
      .trim()
  );
}

// At most max UTF-16 units, the last one an ellipsis, never splitting a
// character.
function cut(text, max = ITEM_MAX) {
  if (text.length <= max) return text;
  let out = "";
  for (const char of text) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out}…`;
}

function toDate(value) {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// YYYY-MM-DD in the business's time zone, or null.
function dayIn(timeZone) {
  let format;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    format = null;
  }
  return (value) => {
    const date = toDate(value);
    if (!date) return null;
    return format ? format.format(date) : date.toISOString().slice(0, 10);
  };
}

// One dated item, or null when it has no text.
function item(day, at, source, text) {
  const body = clean(text);
  if (!body) return null;
  const date = toDate(at);
  return {
    time: date ? date.getTime() : -Infinity,
    line: cut(`[${day(at) || "date unknown"}] ${clean(source)}: ${body}`),
  };
}

const sentence = (text) => (/[.!?…]$/.test(text) ? text : `${text}.`);
const human = (value) => clean(value).toLowerCase().replace(/[._]+/g, " ");

// ---- Phone-app timeline ----

// The full text behind one page of timeline entries, by kind: AI calls'
// summaries and brief answers, texts' bodies, call sessions' summaries and
// notes. Entries come from contactTimeline, already filtered by the scope.
async function pageDetails(workspaceId, phone, entries) {
  const ids = (kind) =>
    entries.filter((entry) => entry.kind === kind).map((entry) => entry.id);
  const read = (wanted, sql, params) =>
    wanted.length
      ? pool.query(sql, params).then((result) => result.rows)
      : Promise.resolve([]);
  const agentIds = ids("agent_call");
  const textIds = ids("text");
  const sessionIds = ids("assist");
  const [agents, texts, sessions] = await Promise.all([
    read(
      agentIds,
      `SELECT c.call_sid, c.direction, c.outcome, c.summary, c.details,
         c.caller_verified, p.persona_name
       FROM receptionist_calls c
       LEFT JOIN agent_profiles p ON p.id = c.agent_profile_id
       WHERE c.workspace_id = $1 AND c.call_sid = ANY($2::text[])`,
      [workspaceId, agentIds],
    ),
    read(
      textIds,
      `SELECT m.id::text AS id, m.body FROM message_logs m
       WHERE m.workspace_id = $1 AND (m.from_number = $2 OR m.to_number = $2)
         AND m.id::text = ANY($3::text[])`,
      [workspaceId, phone, textIds],
    ),
    read(
      sessionIds,
      `SELECT s.id::text AS id, s.assist, s.summary, s.notes, s.outcome
       FROM phone_call_sessions s
       WHERE s.workspace_id = $1 AND s.id = ANY($2::uuid[])`,
      [workspaceId, sessionIds],
    ),
  ]);
  return {
    agent_call: new Map(agents.map((row) => [row.call_sid, row])),
    text: new Map(texts.map((row) => [row.id, row])),
    assist: new Map(sessions.map((row) => [row.id, row])),
  };
}

// An AI call with no summary yet still shows, so the agent knows of it.
// Nobody spoke on an abandoned call, so none will come.
function agentCallText(row, entry) {
  if (!row) return entry.summary || NO_SUMMARY_YET;
  const parts = [];
  const summary = clean(row.summary);
  if (summary) parts.push(sentence(summary));
  const answers = list(row.details?.briefAnswers)
    .filter((answer) => isObject(answer) && clean(answer.question))
    .map(
      (answer) =>
        `${clean(answer.question)}: ${clean(answer.answer) || "not answered"}`,
    );
  if (answers.length) parts.push(`Brief answers: ${answers.join("; ")}.`);
  if (parts.length) return parts.join(" ");
  return row.outcome === "abandoned" ? NOTHING_SAID : NO_SUMMARY_YET;
}

function agentCallSource(row, entry) {
  const persona = clean(row?.persona_name) || "AI agent";
  const direction =
    (row?.direction || entry.direction) === "outbound" ? "outbound" : "inbound";
  const outcome = OUTCOME_LABELS[row?.outcome] || OUTCOME_LABELS.failed;
  return `AI call (${persona}, ${direction}, ${outcome.toLowerCase()})`;
}

function sessionText(row, entry) {
  if (!row) return entry.summary;
  const summary = isObject(row.summary) ? row.summary : {};
  const field = (label, value) => {
    const text = clean(value);
    return text ? `${label}: ${sentence(text)}` : null;
  };
  const many = (label, value) => {
    const items = list(value).map(clean).filter(Boolean);
    return items.length ? `${label}: ${items.join("; ")}.` : null;
  };
  const parts = [
    field("Reason", summary.reason),
    field("Outcome", summary.outcome || row.outcome),
    many("Commitments", summary.commitments),
    many("Open questions", summary.unanswered),
    field("Next action", summary.nextAction),
    field("Next action owner", summary.owner),
    field("Deadline", summary.deadline),
    field("Notes", row.notes),
  ].filter(Boolean);
  return parts.join(" ") || entry.summary;
}

const placedByAgent = (row, entry) =>
  (row?.direction || entry.direction) === "outbound";

function timelineItem(day, entry, details) {
  const theirs = entry.direction !== "outbound";
  switch (entry.kind) {
    case "call":
      return item(
        day,
        entry.at,
        theirs ? "Call from them" : "Call to them",
        entry.summary,
      );
    case "text":
      return item(
        day,
        entry.at,
        theirs ? "Text from them" : "Text to them",
        details.text.get(entry.id)?.body || entry.summary,
      );
    case "agent_call": {
      const row = details.agent_call.get(entry.id);
      // A faked caller ID must not plant claims in this person's history:
      // an inbound AI call counts only when STIR/SHAKEN verified the number.
      // Calls the agent placed went to the real number.
      if (!placedByAgent(row, entry) && row?.caller_verified !== true)
        return null;
      return item(
        day,
        entry.at,
        agentCallSource(row, entry),
        agentCallText(row, entry),
      );
    }
    case "assist": {
      const row = details.assist.get(entry.id);
      const assist = row ? row.assist === true : entry.link?.view === "call";
      return item(
        day,
        entry.at,
        assist ? "Call by the team (Live Assist)" : "Call by the team",
        sessionText(row, entry),
      );
    }
    default:
      return null;
  }
}

// Resolves to the promise's value, or to LATE once ms have passed.
const LATE = Symbol("late");
function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), Math.max(0, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/* The timeline's items, newest first, read a page at a time until their
lines alone fill budget (older ones could not fit), the pages run out, or
TIMELINE_TIME_MS has passed. more is true when unread entries may remain. A
failure on the first page throws; on a later page the items read so far are
kept. */
async function timelineItems(workspaceId, phone, day, budget) {
  const deadline = Date.now() + TIMELINE_TIME_MS;
  const items = [];
  const scope = await within(agentScope(workspaceId), TIMELINE_TIME_MS);
  if (scope === LATE) return { items, more: true };
  let used = 0;
  let cursor = null;
  const readPage = async () => {
    const page = await contactTimeline({
      scope,
      workspaceId,
      phone,
      cursor,
      limit: PAGE_SIZE,
      identityOnly: true,
    });
    return {
      ...page,
      details: await pageDetails(workspaceId, phone, page.entries),
    };
  };
  for (let page = 0; page < MAX_PAGES; page += 1) {
    if (Date.now() >= deadline) return { items, more: true };
    let result;
    try {
      result = await within(readPage(), deadline - Date.now());
    } catch (error) {
      if (page === 0) throw error;
      console.error("Memory: a timeline page failed:", error?.message);
      return { items, more: true };
    }
    if (result === LATE) return { items, more: true };
    const { entries, next, details } = result;
    for (const entry of entries) {
      const one = timelineItem(day, entry, details);
      if (!one) continue;
      items.push(one);
      used += one.line.length + 1;
    }
    if (!next) return { items, more: false };
    if (used > budget) return { items, more: true };
    cursor = next;
  }
  return { items, more: true };
}

// ---- Outreach ----

function emailSource(email) {
  const from = clean(email.from);
  switch (email.kind) {
    case "received":
      return `Email from ${from || "them"}`;
    case "sent":
      return from ? `Email we sent (from ${from})` : "Email we sent";
    case "campaign":
      return "Campaign email we sent";
    default:
      return from ? `Email from ${from}` : "Email";
  }
}

function emailText(email) {
  const subject = clean(email.subject);
  const text = clean(email.text);
  if (!subject) return text;
  return text ? `Subject "${subject}". ${text}` : `Subject "${subject}".`;
}

/* The sales record line and the dated outreach items. Nothing when there is
no kept copy, no match, or the number is ambiguous. A stale copy (outreach
could not be reached) is labelled with the time it was read. */
function outreachPart(outreach, day) {
  const context = isObject(outreach) ? outreach.context : null;
  if (
    !isObject(context) ||
    context.ambiguous === true ||
    context.found !== true
  )
    return { header: null, items: [] };

  const facts = [];
  const party = isObject(context.party) ? context.party : {};
  const name = clean(party.name);
  const company = clean(party.company);
  const who = [
    name,
    company && company.toLowerCase() !== name.toLowerCase() ? company : "",
  ].filter(Boolean);
  const ids = [
    clean(party.mc) && `MC ${clean(party.mc)}`,
    clean(party.usdot) && `USDOT ${clean(party.usdot)}`,
    clean(party.email) && `email ${clean(party.email)}`,
  ].filter(Boolean);
  if (who.length || ids.length)
    facts.push(sentence([who.join(", "), ...ids].filter(Boolean).join(", ")));

  const opportunity = isObject(context.opportunity)
    ? context.opportunity
    : null;
  if (opportunity) {
    const stage = human(opportunity.stage);
    if (stage) facts.push(`Stage: ${stage}.`);
    const next = clean(opportunity.nextAction);
    const due = day(opportunity.nextActionDueAt);
    if (next) facts.push(`Next action: ${next}${due ? `, due ${due}` : ""}.`);
    const owner = clean(opportunity.owner);
    if (owner) facts.push(`Deal owner: ${owner}.`);
  } else {
    facts.push("No sales deal on record.");
  }

  const onboarding = isObject(context.onboarding) ? context.onboarding : null;
  const state = onboarding ? human(onboarding.state) : "";
  if (state) {
    const updated = day(onboarding.updatedAt);
    facts.push(`Onboarding: ${state}${updated ? `, updated ${updated}` : ""}.`);
  }
  if (context.partial === true)
    facts.push("The email thread may be incomplete.");

  const label = outreach.stale
    ? `Outreach record as of ${day(outreach.fetchedAt) || day(context.asOf) || "an unknown date"}`
    : (() => {
        const asOf = day(context.asOf) || day(outreach.fetchedAt);
        return asOf ? `Sales record, as of ${asOf}` : "Sales record";
      })();

  const items = [
    ...list(context.activities)
      .filter(isObject)
      .map((activity) =>
        item(
          day,
          activity.at,
          human(activity.kind)
            ? `Sales activity (${human(activity.kind)})`
            : "Sales activity",
          activity.body,
        ),
      ),
    ...list(context.emails)
      .filter(isObject)
      .map((email) =>
        item(day, email.at, emailSource(email), emailText(email)),
      ),
  ].filter(Boolean);

  return { header: cut(`${label}: ${facts.join(" ")}`), items };
}

// ---- Assembly ----

// Runs one source; a failure leaves it out.
async function attempt(what, work, fallback) {
  try {
    return await work();
  } catch (error) {
    console.error(`Memory: ${what} unavailable:`, error?.message);
    return fallback;
  }
}

async function assemble({ workspaceId, phone, outreach, timeZone }) {
  const day = dayIn(timeZone);
  const local =
    Boolean(workspaceId) && typeof phone === "string" && PHONE.test(phone);
  const { header: salesLine, items: outreachItems } = outreachPart(
    outreach,
    day,
  );
  const headers = [salesLine].filter(Boolean);
  let budget =
    TOTAL_MAX -
    OPEN.length -
    CLOSE.length -
    TRAILER_ROOM -
    headers.reduce((sum, line) => sum + line.length + 1, 0);

  const timeline = local
    ? await attempt(
        "timeline",
        () => timelineItems(workspaceId, phone, day, budget),
        { items: [], more: false },
      )
    : { items: [], more: false };

  // Stable: entries at the same time keep their source's order.
  const items = [...timeline.items, ...outreachItems].sort(
    (a, b) => b.time - a.time,
  );
  const shown = [];
  for (const one of items) {
    if (one.line.length + 1 > budget) break;
    shown.push(one.line);
    budget -= one.line.length + 1;
  }
  const dropped = items.length - shown.length;
  const lines = [...headers, ...shown];
  if (timeline.more)
    lines.push(
      dropped
        ? `More than ${dropped} older items not shown`
        : "More older items not shown",
    );
  else if (dropped) lines.push(`${dropped} older items not shown`);
  if (!headers.length && !shown.length) return "";
  return `${OPEN}${lines.join("\n")}${CLOSE}`;
}

/* The <history> text for one phone in one workspace, or "" when there is
nothing to say. outreach is getOutreachContext's answer ({ context, stale,
fetchedAt }) or null. Dates are days in timeZone. Never throws. */
async function buildMemory({
  workspaceId,
  phone,
  outreach = null,
  timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  try {
    return await assemble({ workspaceId, phone, outreach, timeZone });
  } catch (error) {
    console.error("Memory unavailable:", error?.message);
    return "";
  }
}

module.exports = { buildMemory, TOTAL_MAX, ITEM_MAX, TIMELINE_TIME_MS };
