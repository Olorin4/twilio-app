/* Pure helpers for starting and watching an AI call from the phone drawer.
Kept free of React (and of imports) so tests can load them directly. */

const E164 = /^\+[1-9]\d{7,14}$/;
// Same cleanup the dialer applies before it calls (normalizePhone in main.jsx).
const normalize = (value) => String(value || "").replace(/[\s().-]/g, "");

const OUTCOMES = {
  lead: "Lead",
  not_a_lead: "Message",
  message: "Message",
  urgent: "Urgent",
  support_request: "Support request",
  prospect: "Sales prospect",
  not_support: "Not support",
  not_interested: "Not interested",
  spam: "Wrong number or spam",
  abandoned: "They hung up",
  voicemail: "Left a voicemail",
  no_answer: "No answer",
  failed: "The call failed",
};

// "+18178653016" → "+1 817 865 3016"; anything else as stored.
export const spaced = (phone) => {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone || "");
  return match ? `+1 ${match[1]} ${match[2]} ${match[3]}` : phone || "";
};

// "Jack · Main · +1 817 865 3016": who calls, and the line it calls from.
export function agentLabel(agent) {
  return [agent.personaName, agent.lineLabel, spaced(agent.phoneNumber)]
    .filter(Boolean)
    .join(" · ");
}

// The saved contact for a number. Two contacts on one number: the first by
// name, the one the timeline names.
export function findContact(contacts, phone) {
  const number = normalize(phone);
  if (!E164.test(number)) return null;
  const matches = (contacts || []).filter(
    (contact) => normalize(contact.phone) === number,
  );
  matches.sort((a, b) =>
    String(a.name || "")
      .toLowerCase()
      .localeCompare(String(b.name || "").toLowerCase()),
  );
  return matches[0] || null;
}

// Why Start AI call is disabled, or null when it may be pressed. window is
// GET /ai-calls/window's answer; a window fetched for another number (its
// `to`) counts as still loading.
export function startDisabledReason({ agent, to, window, starting }) {
  if (starting) return "Starting the call…";
  if (!agent) return "Choose an agent.";
  if (!E164.test(normalize(to)))
    return "Enter a phone number with its country code.";
  if (!window || (window.to && window.to !== normalize(to)))
    return "Checking their local time…";
  if (!window.allowed)
    return window.reason || "AI calls can't be placed to this number now.";
  return null;
}

// [{ who, text }] for the live view: the persona for the agent's turns, the
// person's first name for theirs.
export function transcriptLines(entries, personaName, personName) {
  const firstName = String(personName || "")
    .trim()
    .split(/\s+/)[0];
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => String(entry?.text || "").trim())
    .map((entry) => ({
      who:
        entry.role === "agent" ? personaName || "Agent" : firstName || "Caller",
      text: entry.text.trim(),
    }));
}

// The newest AI call record (GET /leads, newest first) for a number, by the
// number it came from or the callback number given on it.
export function latestAiCall(leads, phone) {
  const number = normalize(phone);
  return (
    (leads || []).find(
      (lead) => lead.from === number || lead.callbackNumber === number,
    ) || null
  );
}

// Seconds as "mm:ss"; minutes keep counting past an hour.
export function clock(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

// How an ended AI call turned out. Null until the after-call step sets it.
export function outcomeLabel(outcome) {
  if (!outcome) return "Wrapping up…";
  return OUTCOMES[outcome] || "Call ended";
}

// How long End call waits for the call to end before it is offered again.
const END_RETRY_MS = 5000;

// True when End call was accepted (sentAt) but the call still runs after
// END_RETRY_MS: an answer that came just before the session registered can
// outlive the server's hang-up, and End must not stay disabled for good.
export function endRetryDue({ sentAt, now, status }) {
  if (!sentAt || status === "ended") return false;
  return now - sentAt >= END_RETRY_MS;
}
