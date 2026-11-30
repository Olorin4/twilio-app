const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(path.join(__dirname, "../frontend/src/leadCard.mjs"), "utf8")
  .replace(/export (function|const)/g, "$1");
const {
  leadTitle,
  carrierLine,
  badge,
  callbackTarget,
  historyTarget,
  callerIdNote,
  promiseLine,
  unread,
  OWED,
  directionLabel,
  briefAnswers,
  speakerLabel,
} = vm.runInNewContext(
  `${source}\n({ leadTitle, carrierLine, badge, callbackTarget, historyTarget, callerIdNote, promiseLine, unread, OWED, directionLabel, briefAnswers, speakerLabel })`,
);

test.each([
  [
    { callerName: "Mike Alvarez", company: "Alvarez Hauling LLC" },
    "Mike Alvarez · Alvarez Hauling LLC",
  ],
  [{ callerName: "Mike Alvarez" }, "Mike Alvarez"],
  [
    { company: "Alvarez Hauling LLC", from: "+15551230009" },
    "Alvarez Hauling LLC",
  ],
  [{ callbackNumber: "+15551230009" }, "+15551230009"],
  [{ from: "+15557770000" }, "+15557770000"],
  [{ from: "anonymous" }, "Unknown caller"],
  [{}, "Unknown caller"],
])("leadTitle(%j)", (lead, out) => expect(leadTitle(lead)).toBe(out));

test("carrier line shows the check result", () => {
  expect(
    carrierLine({
      mcNumber: "1234567",
      mcVerified: true,
      carrier: { city: "DALLAS", state: "TX", powerUnits: 2, since: 2025 },
    }),
  ).toBe("MC 1234567 ✓ verified · Dallas, TX · 2 trucks · USDOT since 2025");
  expect(carrierLine({ mcNumber: "1234567", mcVerified: false })).toBe(
    "MC 1234567 (not verified)",
  );
  expect(carrierLine({})).toBe("No authority yet");
});

test("carrier line copes with a USDOT-only carrier and sparse records", () => {
  expect(
    carrierLine({
      usdot: "295917",
      mcVerified: true,
      carrier: { city: "ALUM BANK", state: "PA", powerUnits: 1 },
    }),
  ).toBe("USDOT 295917 ✓ verified · Alum Bank, PA · 1 truck");
  expect(
    carrierLine({ mcNumber: "55", mcVerified: true, carrier: { state: "TX" } }),
  ).toBe("MC 55 ✓ verified · TX");
  expect(carrierLine({ mcNumber: "55", mcVerified: true, carrier: null })).toBe(
    "MC 55 ✓ verified",
  );
});

test.each([
  ["lead", "NEW LEAD"],
  ["not_a_lead", "MESSAGE"],
  ["failed", "AGENT FAILED"],
  ["abandoned", "ABANDONED"],
  ["spam", "SPAM"],
  [undefined, "CALL"],
])("badge for %s", (outcome, label) => expect(badge({ outcome })).toBe(label));

test("a blocked caller with no callback number cannot be dialled", () => {
  expect(callbackTarget({ from: "anonymous" })).toBeNull();
  expect(
    callbackTarget({ from: "anonymous", callbackNumber: "+15551230009" }),
  ).toBe("+15551230009");
  expect(
    callbackTarget({ from: "+15557770000", callbackNumber: "call my cell" }),
  ).toBe("+15557770000");
  expect(callbackTarget({})).toBeNull();
});

test("the promise line says what the caller was told", () => {
  expect(promiseLine({ callbackPromise: "in the next few minutes" })).toBe(
    "Promised: in the next few minutes",
  );
  expect(promiseLine({ outcome: "lead" })).toBe("No callback time promised");
});

test("unread counts only new cards that are owed a callback", () => {
  expect(unread({ status: "new", outcome: "lead" })).toBe(true);
  expect(unread({ status: "new", outcome: "failed" })).toBe(true);
  expect(unread({ status: "new", outcome: "spam" })).toBe(false);
  expect(unread({ status: "called", outcome: "lead" })).toBe(false);
});

test("a withheld caller ID delivered as a pseudo-number cannot be dialled", () => {
  expect(callbackTarget({ from: "+266696687" })).toBeNull();
  expect(callbackTarget({ from: "+7378742833" })).toBeNull();
  expect(leadTitle({ from: "+86282452253" })).toBe("Unknown caller");
});

test("the caller ID is shown beside a different number the caller gave", () => {
  expect(
    callerIdNote({ from: "+15557770000", callbackNumber: "+15551230009" }),
  ).toBe("Called from +15557770000");
  expect(
    callerIdNote({ from: "+15557770000", callbackNumber: "+15557770000" }),
  ).toBeNull();
  expect(callerIdNote({ from: "+15557770000" })).toBeNull();
  expect(
    callerIdNote({ from: "anonymous", callbackNumber: "+15551230009" }),
  ).toBeNull();
});

test("new outcomes have labels", () => {
  expect(badge({ outcome: "urgent" })).toBe("URGENT");
  expect(badge({ outcome: "message" })).toBe("MESSAGE");
  expect(badge({ outcome: "support_request" })).toBe("SUPPORT");
  expect(badge({ outcome: "not_support" })).toBe("NOT SUPPORT");
  expect(badge({ outcome: "prospect" })).toBe("PROSPECT");
});
test("urgent is owed a callback", () => {
  expect(OWED).toEqual(
    expect.arrayContaining([
      "message",
      "urgent",
      "support_request",
      "prospect",
    ]),
  );
  expect(unread({ status: "new", outcome: "urgent" })).toBe(true);
});

test("History looks up the caller, or the callback number only for an anonymous caller", () => {
  expect(
    historyTarget({ from: "+15551230001", callbackNumber: "+15551230009" }),
  ).toBe("+15551230001");
  expect(
    historyTarget({ from: "anonymous", callbackNumber: "+15551230009" }),
  ).toBe("+15551230009");
  expect(
    historyTarget({ from: "+266696687", callbackNumber: "+15551230009" }),
  ).toBe("+15551230009");
  expect(historyTarget({ from: "anonymous" })).toBeNull();
});

// ---- Calls an AI agent placed (Phase 3a) ----

describe("outbound AI calls", () => {
  const outbound = {
    direction: "outbound",
    from: "+17605550100",
    brief: "Ask about range loaded and empty. Ask about charging time.",
  };

  test.each([
    ["voicemail", "VOICEMAIL"],
    ["no_answer", "NO ANSWER"],
    ["not_interested", "NOT INTERESTED"],
  ])("badge for %s", (outcome, label) =>
    expect(badge({ ...outbound, outcome })).toBe(label),
  );

  test("an outbound call is labelled AI call, with who placed it", () => {
    expect(directionLabel({ ...outbound, placedByName: "Nick" })).toBe(
      "AI call · placed by Nick",
    );
    expect(directionLabel(outbound)).toBe("AI call");
    expect(directionLabel({ ...outbound, placedByName: "  " })).toBe("AI call");
  });

  test("an inbound call has no direction label", () => {
    expect(directionLabel({ direction: "inbound" })).toBeNull();
    expect(directionLabel({})).toBeNull();
  });

  test("each brief question shows its answer, or Not covered", () => {
    expect(
      briefAnswers({
        ...outbound,
        briefAnswers: [
          { question: "Range loaded and empty?", answer: "120 / 160 miles" },
          { question: "Charging time?", answer: null },
          { question: "Home time?", answer: "  " },
          { question: "", answer: "dropped" },
          null,
        ],
      }),
    ).toEqual([
      {
        question: "Range loaded and empty?",
        answer: "120 / 160 miles",
        covered: true,
      },
      { question: "Charging time?", answer: "Not covered", covered: false },
      { question: "Home time?", answer: "Not covered", covered: false },
    ]);
    expect(briefAnswers(outbound)).toEqual([]);
    expect(briefAnswers({ ...outbound, briefAnswers: "x" })).toEqual([]);
  });

  test("the person called is not the caller in the transcript", () => {
    const them = { role: "caller", text: "Hello?" };
    const agent = { role: "agent", text: "Hi, this is Jack." };
    expect(speakerLabel(outbound, them, "Jack")).toBe("Person");
    expect(
      speakerLabel(
        { ...outbound, personName: "Francisco Rodriguez" },
        them,
        "Jack",
      ),
    ).toBe("Francisco");
    expect(
      speakerLabel({ ...outbound, callerName: "Frank Ruiz" }, them, "Jack"),
    ).toBe("Frank");
    expect(speakerLabel(outbound, agent, "Jack")).toBe("Jack");
    expect(speakerLabel({ direction: "inbound" }, them, "Jack")).toBe("Caller");
    expect(speakerLabel({}, them, "Jack")).toBe("Caller");
  });

  test("an outbound card names the saved contact before the number", () => {
    expect(leadTitle({ ...outbound, personName: "Francisco Rodriguez" })).toBe(
      "Francisco Rodriguez",
    );
    expect(leadTitle(outbound)).toBe("+17605550100");
    // Inbound cards are unchanged.
    expect(leadTitle({ from: "+17605550100", personName: "Francisco" })).toBe(
      "+17605550100",
    );
  });

  test("an outbound card shows the follow-up, not a callback promise", () => {
    expect(
      promiseLine({ ...outbound, callbackPromise: "Email the rates" }),
    ).toBe("Follow-up: Email the rates");
    expect(promiseLine(outbound)).toBe("No follow-up promised");
    expect(promiseLine({ callbackPromise: "today" })).toBe("Promised: today");
  });
});
