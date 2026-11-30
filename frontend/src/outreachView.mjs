/* Pure helpers for the drawer's Outreach part. No imports, so tests can load
them directly. Email text is untrusted: these return it unchanged, and the
view must render it as plain text. */

// Outreach's SalesStage enum, exactly (its prisma schema).
export const STAGE_LABELS = Object.freeze({
  NEW: "New",
  CONTACTED: "Contacted",
  QUALIFIED: "Qualified",
  TERMS_REVIEW: "Terms review",
  PACKET_SENT: "Packet sent",
  WON: "Won",
  LOST: "Lost",
});

export function stageLabel(stage) {
  if (!stage) return "";
  if (Object.hasOwn(STAGE_LABELS, stage)) return STAGE_LABELS[stage];
  const words = String(stage).toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const WHO = {
  campaign: "Campaign email",
  sent: "We sent",
  received: "They wrote",
};

const day = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
};

export function emailRows(emails) {
  if (!Array.isArray(emails)) return [];
  const time = (email) => {
    const t = new Date(email.at).getTime();
    return Number.isNaN(t) ? 0 : t;
  };
  return emails
    .map((email, index) => ({ email, index }))
    .sort((a, b) => time(b.email) - time(a.email) || a.index - b.index)
    .map(({ email, index }) => ({
      key: `${email.at || ""}-${index}`,
      who: WHO[email.kind] || "Email",
      subject: email.subject || "(no subject)",
      date: day(email.at),
      text: typeof email.text === "string" ? email.text : "",
    }));
}

export function asOfLabel(fetchedAt, now = new Date()) {
  if (!fetchedAt) return "";
  const at = new Date(fetchedAt);
  if (Number.isNaN(at.getTime())) return "";
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60000);
  if (minutes < 1) return "as of just now";
  if (minutes < 60) return `as of ${minutes} min ago`;
  if (minutes < 24 * 60) return `as of ${Math.floor(minutes / 60)} h ago`;
  return `as of ${day(at)}`;
}

export const dueLabel = (value) => (value ? day(value) : "");

// Nothing is shown for a missing, not-found or ambiguous context.
export const showable = (context) =>
  Boolean(context && context.found && !context.ambiguous);
