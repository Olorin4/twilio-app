const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(
    path.join(__dirname, "../frontend/src/outreachView.mjs"),
    "utf8",
  )
  .replace(/export (function|const)/g, "$1");
const { STAGE_LABELS, stageLabel, emailRows, asOfLabel, dueLabel, showable } =
  vm.runInNewContext(
    `${source}\n({ STAGE_LABELS, stageLabel, emailRows, asOfLabel, dueLabel, showable })`,
  );

test("stage labels mirror outreach's SalesStage enum exactly", () => {
  // apps/api/prisma/schema.prisma, enum SalesStage, in outreach.
  expect(JSON.parse(JSON.stringify(STAGE_LABELS))).toEqual({
    NEW: "New",
    CONTACTED: "Contacted",
    QUALIFIED: "Qualified",
    TERMS_REVIEW: "Terms review",
    PACKET_SENT: "Packet sent",
    WON: "Won",
    LOST: "Lost",
  });
  expect(stageLabel("CONTACTED")).toBe("Contacted");
  expect(stageLabel("TERMS_REVIEW")).toBe("Terms review");
  expect(stageLabel("PACKET_SENT")).toBe("Packet sent");
  expect(stageLabel(null)).toBe("");
});

test("emails newest first with who, subject, date and plain text", () => {
  const rows = emailRows([
    {
      kind: "sent",
      from: "us@x.com",
      subject: "Hi",
      at: "2026-11-01T10:00:00Z",
      text: "a",
    },
    {
      kind: "received",
      from: "them@y.com",
      subject: "",
      at: "2026-11-03T10:00:00Z",
      text: "<b>b</b>",
    },
    {
      kind: "campaign",
      from: "us@x.com",
      subject: "Intro",
      at: "2026-11-02T10:00:00Z",
    },
  ]);
  expect(rows.map((r) => r.text)).toEqual(["<b>b</b>", "", "a"]);
  expect(rows[0].who).toBe("They wrote");
  expect(rows[0].subject).toBe("(no subject)");
  expect(rows[1].who).toBe("Campaign email");
  expect(rows[2].who).toBe("We sent");
  expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  expect(emailRows(undefined)).toEqual([]);
});

test("as-of text", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  expect(asOfLabel(null, now)).toBe("");
  expect(asOfLabel("2026-11-30T11:59:40Z", now)).toBe("as of just now");
  expect(asOfLabel("2026-11-30T11:15:00Z", now)).toBe("as of 45 min ago");
  expect(asOfLabel("2026-11-30T09:00:00Z", now)).toBe("as of 3 h ago");
  expect(asOfLabel("2026-11-20T09:00:00Z", now)).toMatch(/^as of Nov 20/);
});

test("due label and showable", () => {
  expect(dueLabel(null)).toBe("");
  expect(dueLabel("2026-12-02T10:00:00Z")).toMatch(/Dec 2/);
  expect(showable(null)).toBe(false);
  expect(showable({ found: false })).toBe(false);
  expect(showable({ found: true, ambiguous: true })).toBe(false);
  expect(showable({ found: true, opportunity: {} })).toBe(true);
});
