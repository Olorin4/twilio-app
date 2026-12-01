jest.mock("../../src/db", () => ({ query: jest.fn() }));
jest.mock("../../src/messageEvents", () => ({ publish: jest.fn() }));
jest.mock("../../src/receptionist/store", () => ({
  finishCall: jest.fn(),
  updateSummary: jest.fn(),
  saveCosts: jest.fn(),
}));
const store = require("../../src/receptionist/store");
const { publish } = require("../../src/messageEvents");
const { getConfig } = require("../../src/receptionist/config");
const { finalize } = require("../../src/receptionist/finalize");

const sid = `CA${"1".repeat(32)}`;
const ctx = {
  callSid: sid,
  workspaceId: "00000000-0000-4000-8000-000000000001",
  connectionId: null,
  from: "+15551230009",
  agentProfileId: "00000000-0000-4000-8000-0000000000a1",
};
// Jack, as the database holds him for Iron Wing.
const jack = {
  ...require("../../src/receptionist/seed/jack").JACK,
  id: ctx.agentProfileId,
  workspaceId: ctx.workspaceId,
  alertEmail: null,
};
const transcript = [
  { role: "agent", text: "Thanks for calling." },
  { role: "caller", text: "I need a dispatcher for my dry van" },
];
const result = {
  callSid: sid,
  outcome: "lead",
  callbackPromise: "in the next few minutes",
  carrier: null,
  transcript,
  callerSpoke: true,
};
const summary = (overrides = {}) => ({
  outcome: "lead",
  caller_name: "Mike Alvarez",
  company: "Alvarez Hauling LLC",
  mc_number: null,
  usdot: null,
  callback_number: null,
  fleet_size: "2 trucks",
  equipment: "dry van",
  situation: "Unhappy with current dispatcher.",
  questions: ["What is the fee?"],
  unanswered: ["Factoring paperwork"],
  interest: "high",
  callback_promise: null,
  carrier_confirmed: true,
  summary: "Owner-operator with two dry vans.",
  script: {
    opener: "Mike, this is Iron Wing.",
    points: ["5% Essential plan"],
    objections: [{ objection: "fee", answer: "5% of linehaul" }],
    next_step: "Sign up today",
  },
  ...overrides,
});
const client = { fake: "client" };
let deps;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  const asRow = (callSid, fields) => ({
    call_sid: callSid,
    from_number: ctx.from,
    outcome: fields.outcome,
    caller_name: fields.callerName ?? null,
    company: fields.company ?? null,
    mc_number: fields.mcNumber ?? null,
    mc_verified: Boolean(fields.mcVerified),
    callback_promise: fields.callbackPromise ?? null,
    summary: fields.summary ?? null,
    transcript: fields.transcript ?? transcript,
  });
  store.finishCall.mockImplementation(async (callSid, fields) =>
    asRow(callSid, fields),
  );
  store.updateSummary.mockImplementation(async (callSid, fields) =>
    asRow(callSid, fields),
  );
  deps = {
    client,
    config: getConfig({}),
    summarize: jest.fn().mockResolvedValue(summary()),
    sendCallEmail: jest.fn().mockResolvedValue(true),
    getProfile: jest.fn().mockResolvedValue(jack),
  };
});
afterEach(() => jest.restoreAllMocks());

test("an abandoned call is stored without a model request or email", async () => {
  await finalize(
    { callSid: sid, outcome: "abandoned", callerSpoke: false, transcript: [] },
    ctx,
    deps,
  );
  expect(deps.summarize).not.toHaveBeenCalled();
  expect(deps.sendCallEmail).not.toHaveBeenCalled();
  expect(store.finishCall).toHaveBeenCalledWith(sid, {
    outcome: "abandoned",
    transcript: [],
  });
  expect(store.updateSummary).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(1);
});

test("the call is saved before the summary is requested", async () => {
  const order = [];
  store.finishCall.mockImplementation(async (callSid, fields) => {
    order.push("save");
    return { call_sid: callSid, outcome: fields.outcome };
  });
  deps.summarize.mockImplementation(async () => {
    order.push("summarize");
    return summary();
  });
  await finalize(result, ctx, deps);
  expect(order).toEqual(["save", "summarize"]);
  expect(store.finishCall).toHaveBeenCalledWith(sid, {
    outcome: "lead",
    company: null,
    mcNumber: null,
    usdot: null,
    mcVerified: false,
    callbackPromise: "in the next few minutes",
    carrier: null,
    transcript,
  });
});

test("a slow summary cannot hold the card back", async () => {
  let release;
  deps.summarize.mockReturnValue(new Promise((resolve) => (release = resolve)));
  const pending = finalize(result, ctx, deps);
  await new Promise((resolve) => setImmediate(resolve));
  expect(store.finishCall).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
  release(summary());
  await pending;
  expect(publish).toHaveBeenCalledTimes(2);
});

test("a lead gets its summary, then the softphone and the owner are told", async () => {
  await finalize(result, ctx, deps);
  expect(deps.summarize).toHaveBeenCalledWith({
    client,
    config: deps.config,
    transcript,
    carrier: null,
    context: ctx,
    profile: jack,
    onUsage: expect.any(Function),
  });
  expect(store.updateSummary).toHaveBeenCalledWith(sid, {
    outcome: "lead",
    callerName: "Mike Alvarez",
    company: "Alvarez Hauling LLC",
    mcNumber: null,
    usdot: null,
    mcVerified: false,
    callbackNumber: null,
    callbackPromise: "in the next few minutes",
    details: {
      fleetSize: "2 trucks",
      equipment: "dry van",
      situation: "Unhappy with current dispatcher.",
      questions: ["What is the fee?"],
      unanswered: ["Factoring paperwork"],
      interest: "high",
    },
    summary: "Owner-operator with two dry vans.",
    script: summary().script,
  });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  expect(deps.sendCallEmail.mock.calls[0][0]).toMatchObject({
    call_sid: sid,
    outcome: "lead",
    caller_name: "Mike Alvarez",
    summary: "Owner-operator with two dry vans.",
  });
  expect(deps.sendCallEmail.mock.calls[0][1]).toBe(deps.config);
  expect(deps.sendCallEmail.mock.calls[0][2]).toBe(jack);
  expect(deps.getProfile).toHaveBeenCalledWith(ctx.agentProfileId);
});

test("a carrier the caller confirmed wins over what the summary heard", async () => {
  deps.summarize.mockResolvedValue(
    summary({ mc_number: "196058", usdot: "111", company: null }),
  );
  const carrier = {
    found: true,
    mc: "196057",
    usdot: "295923",
    legalName: "H FRED BAREFOOT TRUCKING INC",
  };
  await finalize({ ...result, carrier }, ctx, deps);
  expect(store.finishCall).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ mcNumber: "196057", mcVerified: true, carrier }),
  );
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({
      mcNumber: "196057",
      usdot: "295923",
      mcVerified: true,
      company: "H FRED BAREFOOT TRUCKING INC",
    }),
  );
});

test("a looked-up carrier the caller did not confirm is not shown as verified", async () => {
  deps.summarize.mockResolvedValue(
    summary({
      carrier_confirmed: false,
      mc_number: "196075",
      usdot: null,
      company: "Alvarez Hauling LLC",
    }),
  );
  const carrier = {
    found: true,
    mc: "196057",
    usdot: "295923",
    legalName: "COMPANY A",
  };
  await finalize({ ...result, carrier }, ctx, deps);
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({
      mcNumber: "196075",
      usdot: null,
      mcVerified: false,
      company: "Alvarez Hauling LLC",
    }),
  );
});

test("the summary's promise and callback number are used when it has them", async () => {
  deps.summarize.mockResolvedValue(
    summary({
      callback_promise: "tomorrow 9 to 11 AM Eastern",
      callback_number: "+15557778888",
    }),
  );
  await finalize(result, ctx, deps);
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({
      callbackPromise: "tomorrow 9 to 11 AM Eastern",
      callbackNumber: "+15557778888",
    }),
  );
});

test("a failed summary still leaves a card and still alerts the owner", async () => {
  deps.summarize.mockResolvedValue(null);
  await finalize(result, ctx, deps);
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({
      outcome: "lead",
      summary: expect.stringContaining("Summary unavailable"),
    }),
  );
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
});

test("a summary step that throws is treated like a failed summary", async () => {
  deps.summarize.mockRejectedValue(new Error("api down"));
  await finalize(result, ctx, deps);
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({
      summary: expect.stringContaining("Summary unavailable"),
    }),
  );
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
});

test("without a model client the card is saved from the transcript alone", async () => {
  await finalize(result, ctx, { ...deps, client: null });
  expect(deps.summarize).not.toHaveBeenCalled();
  expect(store.finishCall).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ outcome: "lead", transcript }),
  );
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
});

test("a failed email does not throw or block", async () => {
  deps.sendCallEmail.mockRejectedValue(new Error("smtp down"));
  await expect(finalize(result, ctx, deps)).resolves.toBeUndefined();
  expect(store.finishCall).toHaveBeenCalledTimes(1);
  expect(store.updateSummary).toHaveBeenCalledTimes(1);
});

test("spam is saved but not emailed", async () => {
  deps.summarize.mockResolvedValue(summary({ outcome: "spam" }));
  await finalize(result, ctx, deps);
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ outcome: "spam" }),
  );
  expect(deps.sendCallEmail).not.toHaveBeenCalled();
});

test("a failed session stays failed even if the summary says lead", async () => {
  await finalize({ ...result, outcome: "failed" }, ctx, deps);
  expect(store.finishCall).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ outcome: "failed" }),
  );
  expect(store.updateSummary).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ outcome: "failed" }),
  );
});

test("a caller promised a callback by the fallback line is emailed at once, before any summary", async () => {
  // The agent broke mid-call and told the caller a dispatcher would call back.
  const order = [];
  deps.sendCallEmail.mockImplementation(async () => {
    order.push("email");
    return true;
  });
  deps.summarize.mockImplementation(async () => {
    order.push("summarize");
    return null;
  });
  await finalize({ ...result, outcome: "failed" }, ctx, deps);
  expect(order).toEqual(["email", "summarize"]);
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  expect(deps.sendCallEmail.mock.calls[0][0]).toMatchObject({
    outcome: "failed",
    transcript,
  });
});

test("a call that was already closed is neither summarised nor emailed again", async () => {
  store.finishCall.mockResolvedValue(null);
  await finalize(result, ctx, deps);
  expect(deps.summarize).not.toHaveBeenCalled();
  expect(store.updateSummary).not.toHaveBeenCalled();
  expect(deps.sendCallEmail).not.toHaveBeenCalled();
});

test("if the database is down the lead still reaches the owner by email, transcript included", async () => {
  store.finishCall.mockRejectedValue(new Error("connection refused"));
  await expect(finalize(result, ctx, deps)).resolves.toBeUndefined();
  expect(store.updateSummary).not.toHaveBeenCalled();
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  expect(deps.sendCallEmail.mock.calls[0][0]).toMatchObject({
    call_sid: sid,
    from_number: "+15551230009",
    outcome: "lead",
    caller_name: "Mike Alvarez",
    summary: "Owner-operator with two dry vans.",
    transcript,
  });
});

test("if only the summary cannot be saved the owner still gets it by email", async () => {
  store.updateSummary.mockRejectedValue(new Error("connection lost"));
  await expect(finalize(result, ctx, deps)).resolves.toBeUndefined();
  expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  expect(deps.sendCallEmail.mock.calls[0][0]).toMatchObject({
    outcome: "lead",
    caller_name: "Mike Alvarez",
    summary: "Owner-operator with two dry vans.",
  });
});

describe("the cost of a call", () => {
  const liveUsage = [
    {
      model: "claude-opus-5-5",
      speed: "fast",
      requests: 7,
      input: 2000,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      cacheRead: 60000,
      output: 1000,
    },
  ];
  const timed = (callSid, fields) => ({
    call_sid: callSid,
    outcome: fields.outcome,
    started_at: new Date("2026-11-16T12:02:07Z"),
    ended_at: new Date("2026-11-16T12:03:40Z"),
  });

  test("adds the summary's tokens to the live ones and saves both cost figures", async () => {
    store.finishCall.mockImplementation(async (callSid, fields) =>
      timed(callSid, fields),
    );
    deps.summarize.mockImplementation(async ({ onUsage }) => {
      onUsage({
        model: "claude-opus-5-5",
        usage: { input_tokens: 10000, output_tokens: 2000 },
      });
      return summary();
    });
    await finalize({ ...result, usage: liveUsage }, ctx, deps);
    expect(store.saveCosts).toHaveBeenCalledTimes(1);
    const [callSid, costs] = store.saveCosts.mock.calls[0];
    expect(callSid).toBe(sid);
    expect(costs.usage).toEqual([
      liveUsage[0],
      expect.objectContaining({
        model: "claude-opus-5-5",
        speed: "standard",
        requests: 1,
        input: 10000,
        output: 2000,
      }),
    ]);
    // Live, fast: (2,000 x $8 + 60,000 x $0.40 + 1,000 x $40) / 1M = $0.080
    // Summary: (10,000 x $4 + 2,000 x $20) / 1M = $0.080
    expect(costs.claudeCost).toBeCloseTo(0.16, 6);
    // 93 seconds is two started minutes at $0.07.
    expect(costs.relayCost).toBeCloseTo(0.14, 6);
    // The usage the session handed over is not changed.
    expect(liveUsage).toHaveLength(1);
  });

  test("a call nobody spoke on still records what it cost", async () => {
    store.finishCall.mockImplementation(async (callSid, fields) =>
      timed(callSid, fields),
    );
    await finalize(
      {
        callSid: sid,
        outcome: "abandoned",
        callerSpoke: false,
        transcript: [],
        usage: liveUsage,
      },
      ctx,
      deps,
    );
    const [, costs] = store.saveCosts.mock.calls[0];
    expect(costs.usage).toEqual(liveUsage);
    expect(costs.claudeCost).toBeCloseTo(0.08, 6);
    expect(costs.relayCost).toBeCloseTo(0.14, 6);
  });

  test("failing to save the cost never loses the lead or the email", async () => {
    store.saveCosts.mockRejectedValue(new Error("db down"));
    await expect(
      finalize({ ...result, usage: liveUsage }, ctx, deps),
    ).resolves.toBeUndefined();
    expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  });

  test("a call that was already closed records nothing twice", async () => {
    store.finishCall.mockResolvedValue(null);
    await finalize({ ...result, usage: liveUsage }, ctx, deps);
    expect(store.saveCosts).not.toHaveBeenCalled();
  });
});

describe("calls taken by other kinds of agent", () => {
  const { OUTCOMES } = jest.requireActual("../../src/receptionist/store");
  const { outcomesFor } = require("../../src/receptionist/kinds");
  const ava = {
    id: ctx.agentProfileId,
    workspaceId: ctx.workspaceId,
    kind: "support",
    personaName: "Ava",
    companyName: "KelevoTMS",
    knowledge: "",
    alertEmail: "support@example.test",
  };
  const sam = { ...ava, kind: "dispatcher", personaName: "Sam" };

  test.each([
    [jack, "lead", true],
    [jack, "not_a_lead", true],
    [sam, "message", true],
    [sam, "urgent", true],
    [ava, "support_request", true],
    [ava, "not_support", false],
    [ava, "prospect", true],
    [sam, "spam", false],
  ])(
    "emails go out for the five emailed outcomes (%#: %s)",
    async (profile, outcome, emailed) => {
      deps.getProfile.mockResolvedValue(profile);
      deps.summarize.mockResolvedValue(summary({ outcome }));
      // The session ends on the kind's first outcome; the summary decides.
      const [first] = outcomesFor(profile.kind);
      await finalize({ ...result, outcome: first }, ctx, deps);
      expect(deps.summarize.mock.calls[0][0].profile).toBe(profile);
      expect(store.updateSummary).toHaveBeenCalledWith(
        sid,
        expect.objectContaining({ outcome }),
      );
      // Each email is written for the call's own profile.
      expect(deps.sendCallEmail.mock.calls.map((call) => call[2])).toEqual(
        emailed ? [profile] : [],
      );
    },
  );

  test("every outcome a dispatcher or support call stores is one the store accepts", async () => {
    for (const [profile, first, outcomes] of [
      [sam, "message", ["message", "urgent", "spam"]],
      [
        ava,
        "support_request",
        ["support_request", "not_support", "prospect", "spam"],
      ],
    ]) {
      for (const outcome of outcomes) {
        jest.clearAllMocks();
        deps.getProfile.mockResolvedValue(profile);
        deps.summarize.mockResolvedValue(summary({ outcome }));
        await finalize({ ...result, outcome: first }, ctx, deps);
        expect(OUTCOMES).toContain(store.finishCall.mock.calls[0][1].outcome);
        expect(OUTCOMES).toContain(
          store.updateSummary.mock.calls[0][1].outcome,
        );
      }
    }
  });

  describe.each([
    ["is missing", (d) => d.getProfile.mockResolvedValue(null)],
    ["cannot be read", (d) => d.getProfile.mockRejectedValue(new Error("db"))],
    [
      "is in another workspace",
      (d) =>
        d.getProfile.mockResolvedValue({
          ...ava,
          workspaceId: "00000000-0000-4000-8000-000000000009",
        }),
    ],
  ])("when the profile %s", (_name, arrange) => {
    beforeEach(() => arrange(deps));

    test("the call is still stored, without an AI summary", async () => {
      await finalize({ ...result, outcome: "support_request" }, ctx, deps);
      expect(store.finishCall).toHaveBeenCalledWith(
        sid,
        expect.objectContaining({ outcome: "support_request", transcript }),
      );
      expect(deps.summarize).not.toHaveBeenCalled();
      expect(store.updateSummary).toHaveBeenCalledWith(
        sid,
        expect.objectContaining({
          outcome: "support_request",
          summary: expect.stringContaining("Summary unavailable"),
          script: null,
        }),
      );
    });

    test("no email goes out without a global alert address", async () => {
      await finalize({ ...result, outcome: "support_request" }, ctx, deps);
      expect(deps.sendCallEmail).not.toHaveBeenCalled();
    });

    test("with a global alert address the email has no profile", async () => {
      deps.config = getConfig({
        RECEPTIONIST_ALERT_EMAIL: "owner@example.test",
      });
      await finalize({ ...result, outcome: "support_request" }, ctx, deps);
      expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
      expect(deps.sendCallEmail.mock.calls[0][2]).toBeNull();
    });
  });
});

describe("outbound calls", () => {
  const outCtx = {
    ...ctx,
    direction: "outbound",
    brief: "Ask if they need a dispatcher. Ask their fleet size.",
    callerNotes: "",
    personName: "Mike",
    personNumber: ctx.from,
  };
  const withAnswers = (overrides = {}) =>
    summary({
      brief_answers: [
        { question: "Need a dispatcher?", answer: "Yes" },
        { question: "Fleet size?", answer: null },
      ],
      ...overrides,
    });
  const started = new Date("2026-11-30T15:00:00Z");
  const ended = new Date("2026-11-30T15:10:00Z");

  test("an outbound call that ends urgent emails the owner once", async () => {
    deps.summarize.mockResolvedValue(withAnswers({ outcome: "urgent" }));
    await finalize(result, outCtx, deps);
    expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  });

  test("an outbound call the agent ended urgent stays urgent whatever the summary says, and emails", async () => {
    deps.summarize.mockResolvedValue(withAnswers({ outcome: "message" }));
    await finalize({ ...result, outcome: "urgent" }, outCtx, deps);
    expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
    expect(deps.sendCallEmail.mock.calls[0][0].outcome).toBe("urgent");
    const stored = store.updateSummary.mock.calls.at(-1)[1];
    expect(stored.outcome).toBe("urgent");
  });

  test("an inbound call the agent ended urgent still takes the summary's outcome", async () => {
    deps.summarize.mockResolvedValue(summary({ outcome: "message" }));
    await finalize({ ...result, outcome: "urgent" }, ctx, deps);
    const stored = store.updateSummary.mock.calls.at(-1)[1];
    expect(stored.outcome).toBe("message");
  });

  test("an outbound message sends no email", async () => {
    deps.summarize.mockResolvedValue(withAnswers({ outcome: "message" }));
    await finalize(result, outCtx, deps);
    expect(deps.sendCallEmail).not.toHaveBeenCalled();
  });

  test("an outbound lead sends no email", async () => {
    deps.summarize.mockResolvedValue(withAnswers());
    await finalize(result, outCtx, deps);
    expect(deps.sendCallEmail).not.toHaveBeenCalled();
  });

  test("an outbound voicemail sends no email", async () => {
    await finalize({ ...result, outcome: "voicemail" }, outCtx, deps);
    expect(deps.sendCallEmail).not.toHaveBeenCalled();
  });

  test("inbound urgent still emails once", async () => {
    deps.summarize.mockResolvedValue(summary({ outcome: "urgent" }));
    await finalize(result, ctx, deps);
    expect(deps.sendCallEmail).toHaveBeenCalledTimes(1);
  });

  test("an urgent outbound call with nowhere to send the email finishes", async () => {
    deps.summarize.mockResolvedValue(withAnswers({ outcome: "urgent" }));
    deps.getProfile.mockResolvedValue(null);
    await expect(finalize(result, outCtx, deps)).resolves.not.toThrow();
    expect(deps.sendCallEmail).not.toHaveBeenCalled();
    // And when the mail step runs but has no address, it just reports false.
    deps.getProfile.mockResolvedValue(jack);
    deps.sendCallEmail.mockResolvedValue(false);
    await expect(finalize(result, outCtx, deps)).resolves.not.toThrow();
    expect(console.error).not.toHaveBeenCalledWith(
      "Call email failed:",
      expect.anything(),
    );
  });

  test("a failed outbound call sends no email either", async () => {
    await finalize({ ...result, outcome: "failed" }, outCtx, deps);
    expect(deps.sendCallEmail).not.toHaveBeenCalled();
  });

  test("outbound summary stores brief answers", async () => {
    deps.summarize.mockResolvedValue(withAnswers());
    await finalize(result, outCtx, deps);
    const passed = deps.summarize.mock.calls[0][0];
    expect(passed.direction).toBe("outbound");
    expect(passed.brief).toBe(outCtx.brief);
    expect(store.updateSummary.mock.calls[0][1].details.briefAnswers).toEqual([
      { question: "Need a dispatcher?", answer: "Yes" },
      { question: "Fleet size?", answer: null },
    ]);
  });

  test("inbound details carry no brief answers", async () => {
    await finalize(result, ctx, deps);
    expect(store.updateSummary.mock.calls[0][1].details).not.toHaveProperty(
      "briefAnswers",
    );
    expect(deps.summarize.mock.calls[0][0].direction).toBeUndefined();
  });

  test("outbound cost adds the minute rate", async () => {
    store.finishCall.mockResolvedValue({
      call_sid: sid,
      started_at: started,
      ended_at: ended,
      outcome: "lead",
    });
    deps.summarize.mockResolvedValue(withAnswers());
    await finalize(result, outCtx, deps);
    const { relayRate, outboundMinuteRate } = deps.config;
    expect(store.saveCosts.mock.calls[0][1].relayCost).toBeCloseTo(
      600 * ((relayRate + outboundMinuteRate) / 60),
      6,
    );
  });

  test("an app-set voicemail outcome is not overwritten by the summary", async () => {
    deps.summarize.mockResolvedValue(
      withAnswers({ outcome: "not_interested" }),
    );
    await finalize({ ...result, outcome: "voicemail" }, outCtx, deps);
    const saved = store.finishCall.mock.calls[0][1];
    expect(saved.outcome).toBe("voicemail");
    for (const call of store.updateSummary.mock.calls)
      expect(call[1].outcome).toBe("voicemail");
  });

  // A fax, or a voicemail whose greeting came only as partial transcripts,
  // ends before anyone "spoke": it is still the outcome the app set.
  test.each([
    ["no_answer", "No answer."],
    ["voicemail", "Left a voicemail."],
  ])(
    "an app-set %s outcome with nobody speaking keeps its outcome",
    async (outcome, fixed) => {
      await finalize(
        { callSid: sid, outcome, callerSpoke: false, transcript: [] },
        outCtx,
        deps,
      );
      expect(store.finishCall).toHaveBeenCalledTimes(1);
      expect(store.finishCall.mock.calls[0][1]).toEqual({
        outcome,
        summary: fixed,
        transcript: [],
      });
      expect(deps.summarize).not.toHaveBeenCalled();
      expect(store.updateSummary).not.toHaveBeenCalled();
      expect(deps.sendCallEmail).not.toHaveBeenCalled();
    },
  );

  test("a voicemail with a spoken greeting is not summarised", async () => {
    await finalize({ ...result, outcome: "voicemail" }, outCtx, deps);
    expect(deps.summarize).not.toHaveBeenCalled();
    expect(store.finishCall.mock.calls[0][1]).toEqual({
      outcome: "voicemail",
      summary: "Left a voicemail.",
      transcript,
    });
    expect(store.updateSummary).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test("an app-set outcome still records its costs", async () => {
    store.finishCall.mockResolvedValue({
      call_sid: sid,
      started_at: started,
      ended_at: ended,
      outcome: "voicemail",
    });
    await finalize({ ...result, outcome: "voicemail" }, outCtx, deps);
    expect(store.saveCosts).toHaveBeenCalledTimes(1);
  });

  test("an inbound call where nobody spoke is still abandoned", async () => {
    await finalize(
      {
        callSid: sid,
        outcome: "voicemail",
        callerSpoke: false,
        transcript: [],
      },
      ctx,
      deps,
    );
    expect(store.finishCall.mock.calls[0][1].outcome).toBe("abandoned");
  });
});
