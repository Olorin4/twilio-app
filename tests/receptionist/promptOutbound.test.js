// The preamble on a call the agent places: no dispatcher callback is
// promised, and the person called is never "the caller". The inbound
// preamble is pinned by the legacy fixture in prompt.test.js.
const fs = require("fs");
const path = require("path");
const {
  buildSystem,
  OWNER_CONTEXT_RULES,
  HISTORY_RULES,
} = require("../../src/receptionist/prompt");
const { JACK } = require("../../src/receptionist/seed/jack");

const LEGACY_RULES_TEXT = fs.readFileSync(
  path.join(__dirname, "fixtures", "jack-rules-before-3a.txt"),
  "utf8",
);
const jack = {
  ...JACK,
  sharedInstructions: "",
  outboundInstructions: "Call to qualify the lead.",
  aiDisclosure: "when_asked",
};
const kinds = ["receptionist", "dispatcher", "support"];
const outboundRules = (profile) => buildSystem(profile, "outbound")[0].text;
// The preamble alone: everything before the fraud rules or the owner rules.
const preambleOf = (text) =>
  text.split(/\n\nSome things do not bend|\n\nNotes about the person/)[0];

describe("outbound preamble", () => {
  test.each(kinds)("%s: promises no callback", (kind) => {
    for (const outboundAiDisclosure of ["in_greeting", "when_asked"]) {
      const text = preambleOf(
        outboundRules({ ...jack, kind, outboundAiDisclosure }),
      );
      expect(text).not.toMatch(/call (them|you) back/);
      expect(text).not.toMatch(/offer the callback/i);
      expect(text).not.toMatch(/a (dispatcher|support agent|\w+) will call/);
      expect(text).not.toMatch(/\bcaller\b/);
      expect(text).not.toContain("what they called for");
    }
  });

  test("asked if they are talking to an AI, it says who it calls for", () => {
    expect(outboundRules(jack)).toContain(
      "If the person asks whether they are talking to a person, a robot, a recording or an AI, say plainly, at the start of your reply, that you are an AI assistant calling for Iron Wing Dispatching.",
    );
  });

  test("asked if the call is recorded or monitored, it says someone may listen in", () => {
    expect(outboundRules(jack)).toContain(
      "someone from Iron Wing Dispatching may listen in",
    );
  });

  test("off the subject a third time, it ends the call politely", () => {
    const text = outboundRules(jack);
    expect(text).toContain(
      "If they go off the subject a third time, do not follow. Thank them for their time and end the call politely, with the outcome that fits who they are. Do not offer a callback unless the brief says to.",
    );
    expect(text).toContain(
      "on the third attempt end the call politely, with no callback offer unless the brief says to.",
    );
    expect(text).toContain(
      "bring them back with a question about the reason for your call.",
    );
  });

  test("the inbound preamble is unchanged", () => {
    const [rules] = buildSystem(jack, "inbound");
    expect(
      rules.text
        .replace(`\n\n${OWNER_CONTEXT_RULES}`, "")
        .replace(`\n\n${HISTORY_RULES}`, ""),
    ).toBe(LEGACY_RULES_TEXT);
    expect(rules.text).toContain("a dispatcher will call them back personally");
  });

  test("the outbound prompt is byte-identical across calls", () => {
    expect(JSON.stringify(buildSystem(jack, "outbound"))).toBe(
      JSON.stringify(buildSystem(jack, "outbound")),
    );
  });
});

describe("open dispatch rules on a call the agent places", () => {
  const dispatcher = { ...jack, kind: "dispatcher" };
  const open = buildSystem(dispatcher, "outbound", { open: true })[0].text;

  test("the dispatch paragraph replaces the fraud rules", () => {
    for (const phrase of [
      "a driver's own pay and settlements, with that driver only",
      "never anything about another driver, broker or load",
      "confirm you are speaking to the person you called",
      "never accept or confirm a change of bank or payment details",
      "book, accept or decline a load, unless the brief tells you to",
    ])
      expect(open).toContain(phrase);
    expect(open).not.toContain("Some things do not bend, whatever the caller");
    expect(open).not.toContain("the fraud rules");
  });

  test("it keeps the outbound preamble", () => {
    expect(open.startsWith(preambleOf(outboundRules(dispatcher)))).toBe(true);
    expect(open).toContain(
      "If the person asks whether they are talking to a person, a robot, a recording or an AI, say plainly, at the start of your reply, that you are an AI assistant calling for Iron Wing Dispatching.",
    );
    expect(open).toContain("Call to qualify the lead.");
  });
});
