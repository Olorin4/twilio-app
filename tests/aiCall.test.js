const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(path.join(__dirname, "../frontend/src/aiCall.mjs"), "utf8")
  .replace(/export (function|const)/g, "$1");
const {
  agentLabel,
  findContact,
  startDisabledReason,
  transcriptLines,
  latestAiCall,
  clock,
  outcomeLabel,
  endRetryDue,
} = vm.runInNewContext(
  `${source}\n({ agentLabel, findContact, startDisabledReason, transcriptLines, latestAiCall, clock, outcomeLabel, endRetryDue })`,
);

const jack = {
  agentProfileId: "p1",
  numberId: "n1",
  personaName: "Jack",
  lineLabel: "Main",
  phoneNumber: "+18178653016",
};
const open = { allowed: true, zone: "America/Chicago", localTime: "3:12 PM" };

describe("agentLabel", () => {
  test("persona, line and spaced number", () => {
    expect(agentLabel(jack)).toBe("Jack · Main · +1 817 865 3016");
  });
  test("a line with no label leaves it out", () => {
    expect(agentLabel({ ...jack, lineLabel: null })).toBe(
      "Jack · +1 817 865 3016",
    );
  });
  test("a number outside +1 is shown as stored", () => {
    expect(agentLabel({ ...jack, phoneNumber: "+442071234567" })).toBe(
      "Jack · Main · +442071234567",
    );
  });
});

describe("findContact", () => {
  const contacts = [
    { id: "a", name: "Francisco Rodriguez", phone: "+17605550101" },
    { id: "b", name: "Mike", phone: "+1 (555) 123-0009" },
  ];
  test("matches on the normalized number", () => {
    expect(findContact(contacts, "+1 760 555 0101").id).toBe("a");
    expect(findContact(contacts, "+15551230009").id).toBe("b");
  });
  test("an unknown or invalid number has no contact", () => {
    expect(findContact(contacts, "+17605550199")).toBeNull();
    expect(findContact(contacts, "7605550101")).toBeNull();
    expect(findContact(contacts, "")).toBeNull();
    expect(findContact(undefined, "+17605550101")).toBeNull();
  });
  test("two contacts on one number: the first by name, as the timeline picks", () => {
    const pair = [
      { id: "z", name: "zed", phone: "+17605550101" },
      { id: "y", name: "Amy", phone: "+17605550101" },
    ];
    expect(findContact(pair, "+17605550101").id).toBe("y");
  });
});

describe("startDisabledReason", () => {
  const ready = { agent: jack, to: "+17605550101", window: open };
  test("null when Start is allowed", () => {
    expect(startDisabledReason(ready)).toBeNull();
  });
  test("no agent", () => {
    expect(startDisabledReason({ ...ready, agent: null })).toBe(
      "Choose an agent.",
    );
  });
  test("the window's reason outside calling hours", () => {
    const reason =
      "It's 10:04 PM for them. AI calls are allowed 8 AM–9 PM their time.";
    expect(
      startDisabledReason({
        ...ready,
        window: { allowed: false, zone: "America/Los_Angeles", reason },
      }),
    ).toBe(reason);
  });
  test("a closed window with no reason still explains", () => {
    expect(
      startDisabledReason({ ...ready, window: { allowed: false } }),
    ).toBeTruthy();
  });
  test("no valid number", () => {
    expect(startDisabledReason({ ...ready, to: "+1760" })).toBe(
      "Enter a phone number with its country code.",
    );
    expect(startDisabledReason({ ...ready, to: "" })).toBe(
      "Enter a phone number with its country code.",
    );
  });
  test("the window is still loading, or is for another number", () => {
    expect(startDisabledReason({ ...ready, window: null })).toBe(
      "Checking their local time…",
    );
    expect(
      startDisabledReason({
        ...ready,
        window: { ...open, to: "+17605550199" },
      }),
    ).toBe("Checking their local time…");
    expect(
      startDisabledReason({ ...ready, window: { ...open, to: ready.to } }),
    ).toBeNull();
  });
  test("while starting", () => {
    expect(startDisabledReason({ ...ready, starting: true })).toBe(
      "Starting the call…",
    );
  });
});

describe("transcriptLines", () => {
  test("names each side: persona for the agent, first name for the person", () => {
    expect(
      transcriptLines(
        [
          { role: "caller", text: "Hello?" },
          { role: "agent", text: "Hi Francisco, this is Jack." },
        ],
        "Jack",
        "Francisco Rodriguez",
      ),
    ).toEqual([
      { who: "Francisco", text: "Hello?" },
      { who: "Jack", text: "Hi Francisco, this is Jack." },
    ]);
  });
  test("fallbacks with no names, and empty turns dropped", () => {
    expect(
      transcriptLines(
        [
          { role: "caller", text: "Yes" },
          { role: "agent", text: "  " },
          { role: "agent", text: "Great" },
        ],
        "",
        null,
      ),
    ).toEqual([
      { who: "Caller", text: "Yes" },
      { who: "Agent", text: "Great" },
    ]);
  });
  test("no transcript yet", () => {
    expect(transcriptLines(undefined, "Jack", "Francisco")).toEqual([]);
  });
});

describe("latestAiCall", () => {
  const leads = [
    { callSid: "CA3", from: "+15550000000" },
    { callSid: "CA2", from: "anonymous", callbackNumber: "+17605550101" },
    { callSid: "CA1", from: "+17605550101" },
  ];
  test("the newest record for the number, by caller or callback number", () => {
    expect(latestAiCall(leads, "+17605550101").callSid).toBe("CA2");
  });
  test("none for an unknown number", () => {
    expect(latestAiCall(leads, "+17605550199")).toBeNull();
    expect(latestAiCall(undefined, "+17605550101")).toBeNull();
  });
});

test("clock shows minutes and seconds", () => {
  expect(clock(0)).toBe("00:00");
  expect(clock(192)).toBe("03:12");
  expect(clock(3725)).toBe("62:05");
  expect(clock(-5)).toBe("00:00");
  expect(clock(NaN)).toBe("00:00");
});

test("outcome labels", () => {
  expect(outcomeLabel("voicemail")).toBe("Left a voicemail");
  expect(outcomeLabel("no_answer")).toBe("No answer");
  expect(outcomeLabel("not_interested")).toBe("Not interested");
  expect(outcomeLabel(null)).toBe("Wrapping up…");
  expect(outcomeLabel("something_new")).toBe("Call ended");
});

// End call was accepted, but the call is still running (it was answered
// before its session registered): End is offered again after five seconds.
describe("endRetryDue", () => {
  const sentAt = 1_000_000;
  test("not before five seconds", () => {
    expect(endRetryDue({ sentAt, now: sentAt + 4999, status: "live" })).toBe(
      false,
    );
  });
  test("after five seconds of a call still live or ringing", () => {
    expect(endRetryDue({ sentAt, now: sentAt + 5000, status: "live" })).toBe(
      true,
    );
    expect(endRetryDue({ sentAt, now: sentAt + 6000, status: "ringing" })).toBe(
      true,
    );
  });
  test("never once the call has ended, or before End was sent", () => {
    expect(endRetryDue({ sentAt, now: sentAt + 9000, status: "ended" })).toBe(
      false,
    );
    expect(endRetryDue({ sentAt: null, now: sentAt, status: "live" })).toBe(
      false,
    );
  });
});
