const { EventEmitter } = require("node:events");

// In-memory link between a running outbound AI call (the WebSocket session) and
// the browser API that shows its transcript and steers it. One Node process, so
// a Map is enough. Every change emits the callSid as the event name (same as
// callAssist/live.js) and also on "change" with the callSid, for listeners that
// watch all calls.
const events = new EventEmitter();
events.setMaxListeners(0);

const TRANSCRIPT_KEEP_MS = 60_000;
// A call stays "seen" while it is registered and for this long after it is
// unregistered, so Twilio's late completed status never mistakes a call that
// ran (however long) for one that never connected.
const SEEN_KEEP_MS = 10 * 60_000;
// Backstop for a session that never unregisters: longer than the longest
// call RECEPTIONIST_MAX_CALL_SECONDS allows (one hour).
const REGISTERED_SEEN_MS = 2 * 60 * 60_000;

const controlsBySid = new Map();
const metaBySid = new Map(); // callSid -> what the Live now list shows
const metaExpiry = new Map(); // callSid -> timer dropping an ended call's meta
const transcripts = new Map(); // callSid -> { entries, expiry }
const seen = new Map(); // callSid -> expiry timer

function notify(callSid) {
  events.emit(callSid);
  events.emit("change", callSid);
}

function dropTranscript(callSid) {
  clearTimeout(transcripts.get(callSid)?.expiry);
  transcripts.delete(callSid);
}

function dropMeta(callSid) {
  clearTimeout(metaExpiry.get(callSid));
  metaExpiry.delete(callSid);
  metaBySid.delete(callSid);
}

function markSeen(callSid, ms) {
  clearTimeout(seen.get(callSid));
  const timer = setTimeout(() => seen.delete(callSid), ms);
  timer.unref();
  seen.set(callSid, timer);
}

// meta (workspaceId, direction, personaName, line, other, startedAt) is what
// list() returns; a call registered without it still steers but is not listed.
function register(callSid, controls, meta) {
  controlsBySid.set(callSid, controls);
  clearTimeout(metaExpiry.get(callSid));
  metaExpiry.delete(callSid);
  if (meta) metaBySid.set(callSid, meta);
  markSeen(callSid, REGISTERED_SEEN_MS);
  // A transcript published before registering must outlive its pending expiry.
  const record = transcripts.get(callSid);
  if (record) {
    clearTimeout(record.expiry);
    record.expiry = null;
  }
  notify(callSid);
}

function get(callSid) {
  return controlsBySid.get(callSid);
}

// The registered calls of one workspace, newest first. A call that ended is
// left out even while its meta is kept.
function list(workspaceId) {
  return [...metaBySid]
    .filter(
      ([callSid, meta]) =>
        meta.workspaceId === workspaceId && controlsBySid.has(callSid),
    )
    .map(([callSid, meta]) => ({ callSid, ...meta }))
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

// What register() was given, while the call is registered and for as long
// as its transcript is kept after: the ended call's view still needs its
// line (an inbound row has none, and call_logs may not have it yet).
function meta(callSid) {
  return metaBySid.get(callSid);
}

function wasSeen(callSid) {
  return seen.has(callSid);
}

function scheduleTranscriptExpiry(callSid, record) {
  clearTimeout(record.expiry);
  record.expiry = setTimeout(() => dropTranscript(callSid), TRANSCRIPT_KEEP_MS);
  record.expiry.unref();
}

function publishTranscript(callSid, entries) {
  let record = transcripts.get(callSid);
  if (!record) {
    record = { entries, expiry: null };
    transcripts.set(callSid, record);
  }
  record.entries = entries;
  // A late publish after unregister must not leak: it gets its own expiry.
  if (!controlsBySid.has(callSid)) scheduleTranscriptExpiry(callSid, record);
  notify(callSid);
}

function readTranscript(callSid) {
  return transcripts.get(callSid)?.entries || [];
}

function unregister(callSid) {
  // Only a call that registered was seen; unregistering any other sid must
  // not make it look as if a session ran.
  if (controlsBySid.has(callSid) || seen.has(callSid))
    markSeen(callSid, SEEN_KEEP_MS);
  const wasRegistered = controlsBySid.delete(callSid);
  if (wasRegistered && metaBySid.has(callSid)) {
    clearTimeout(metaExpiry.get(callSid));
    const timer = setTimeout(() => dropMeta(callSid), TRANSCRIPT_KEEP_MS);
    timer.unref();
    metaExpiry.set(callSid, timer);
  }
  const record = transcripts.get(callSid);
  if (record) scheduleTranscriptExpiry(callSid, record);
  notify(callSid);
}

module.exports = {
  events,
  register,
  get,
  list,
  meta,
  unregister,
  wasSeen,
  publishTranscript,
  readTranscript,
};
