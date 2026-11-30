const { getConfig } = require("../../src/receptionist/config");
const { createAgent } = require("../../src/receptionist/agent");
const { JACK } = require("../../src/receptionist/seed/jack");
const { createSession } = require("../../src/receptionist/session");

const sid = `CA${"3".repeat(32)}`;
const config = getConfig({});
const inboundContext = {
  callSid: sid,
  workspaceId: "00000000-0000-4000-8000-000000000001",
  connectionId: null,
  from: "+15551230009",
};
const outboundContext = {
  ...inboundContext,
  direction: "outbound",
  personName: "Francisco Rodriguez",
  personNumber: "+15551230009",
  personZone: "America/Chicago",
  lineLabel: "Iron Wing main line",
  lineNumber: "+15559870000",
  callerNotes: "",
  brief: "",
};
const OFFER_PROFILE = {
  ...JACK,
  kind: "receptionist",
  companyName: "Iron Wing Dispatching",
  knowledge: `${JACK.knowledge}\n<!-- iron-wing-dispatch-offer-v1 -->`,
};
const MEMORY =
  "<history>\nCall from this number, Nov 20: asked about dispatch rates.\n</history>";
const MEMORY_BLOCK = {
  type: "text",
  text: MEMORY,
  cache_control: { type: "ephemeral", ttl: "1h" },
};
const MEMORY_LOG = "Receptionist memory not used: load failed or timed out.";
const prompt = (text) => ({ type: "prompt", voicePrompt: text, last: true });
const flush = () => new Promise((resolve) => setImmediate(resolve));

// What agent.runTurn resolves with after saying `spoken`.
const reply =
  (spoken) =>
  async (history, { onText }) => {
    onText(spoken);
    return {
      history: [
        ...history,
        { role: "assistant", content: [{ type: "text", text: spoken }] },
      ],
      spoken,
      end: null,
      carrier: null,
      failed: false,
    };
  };

// A load that settles only when the test says so.
function pendingLoad() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { load: jest.fn(() => promise), resolve, reject };
}

let sent;
let agent;
let onMemory;
let seen; // a copy of the history each turn was given, as it was then
let clock;
function start(overrides = {}) {
  sent = [];
  seen = [];
  onMemory = jest.fn();
  clock = new Date("2026-11-16T15:00:00Z").getTime();
  const speak = reply("Sure.");
  agent = {
    prewarm: jest.fn().mockResolvedValue(),
    runTurn: jest.fn((history, options) => {
      seen.push(structuredClone(history));
      return speak(history, options);
    }),
  };
  const session = createSession({
    send: (message) => sent.push(message),
    close: jest.fn(),
    agent,
    config,
    context: inboundContext,
    profile: JACK,
    onFinished: jest.fn(),
    onMemory,
    now: () => clock,
    ...overrides,
  });
  session.handle({ type: "setup", callSid: sid });
  return session;
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("string memory becomes the cached first block", async () => {
  const s = start({ memory: MEMORY });
  await s.handle(prompt("I need a dispatcher"));
  const [first] = seen[0];
  expect(first.role).toBe("user");
  expect(first.content).toEqual([
    MEMORY_BLOCK,
    { type: "text", text: expect.stringMatching(/^<call_context>/) },
  ]);
  expect(onMemory).toHaveBeenCalledTimes(1);
  expect(onMemory).toHaveBeenCalledWith(MEMORY);

  // Frozen for the whole call, and still first after an interruption.
  await s.handle({ type: "interrupt", utteranceUntilInterrupt: "Sure" });
  await s.handle(prompt("How much is it?"));
  expect(seen[1][0]).toEqual(first);
  expect(onMemory).toHaveBeenCalledTimes(1);
});

test("string memory on a call the agent places sits before its call context", async () => {
  const s = start({
    memory: MEMORY,
    context: outboundContext,
    direction: "outbound",
  });
  s.machineVerdict("human");
  await s.handle(prompt("Hello?"));
  expect(seen[0][0].content).toEqual([
    MEMORY_BLOCK,
    {
      type: "text",
      text: expect.stringMatching(/You placed this call to Francisco/),
    },
  ]);
  expect(onMemory).toHaveBeenCalledWith(MEMORY);
});

test("offer rewrite keeps the memory block", async () => {
  const s = start({ memory: MEMORY, profile: OFFER_PROFILE });
  await s.handle(prompt("I need a dispatcher"));
  clock += 3 * 60 * 60 * 1000;
  await s.handle(prompt("Is the offer still on?"));
  const [before, after] = [seen[0][0].content, seen[1][0].content];
  expect(before[0]).toEqual(MEMORY_BLOCK);
  expect(after[0]).toEqual(MEMORY_BLOCK);
  expect(after).toHaveLength(2);
  expect(after[1].text).toMatch(/^<call_context>/);
  // The call context is rebuilt for the later turn's time.
  expect(after[1].text).not.toBe(before[1].text);
});

test("load resolves before first words and is used", async () => {
  const pending = pendingLoad();
  const s = start({ memory: { load: pending.load } });
  expect(pending.load).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(500);
  pending.resolve(MEMORY);
  await jest.advanceTimersByTimeAsync(2000);
  expect(onMemory).toHaveBeenCalledTimes(1);
  expect(onMemory).toHaveBeenCalledWith(MEMORY);
  await s.handle(prompt("I need a dispatcher"));
  expect(seen[0][0].content[0]).toEqual(MEMORY_BLOCK);
  expect(console.error).not.toHaveBeenCalled();
});

test("a load that arrives after the first words holds the turn until then", async () => {
  const pending = pendingLoad();
  const s = start({ memory: { load: pending.load } });
  s.handle(prompt("I need a dispatcher"));
  await jest.advanceTimersByTimeAsync(800);
  expect(agent.runTurn).not.toHaveBeenCalled();
  pending.resolve(MEMORY);
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  expect(seen[0][0].content[0]).toEqual(MEMORY_BLOCK);
  expect(onMemory).toHaveBeenCalledTimes(1);
});

test("slow load is abandoned 2 s after first words", async () => {
  const pending = pendingLoad();
  const s = start({ memory: { load: pending.load } });
  s.handle(prompt("I need a dispatcher"));
  await jest.advanceTimersByTimeAsync(1000);
  expect(agent.runTurn).not.toHaveBeenCalled();
  // The load's own 1.5 s limit runs out inside the 2 s hold.
  await jest.advanceTimersByTimeAsync(1000);
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  expect(seen[0][0].content).toMatch(/^<call_context>/);
  expect(console.error.mock.calls).toEqual([[MEMORY_LOG]]);

  // Memory that turns up later is never used: the call's first message
  // stays as it was.
  pending.resolve(MEMORY);
  await jest.advanceTimersByTimeAsync(100);
  await s.handle(prompt("How much is it?"));
  expect(seen[1][0]).toEqual(seen[0][0]);
  expect(onMemory).not.toHaveBeenCalled();
});

test("load failure leaves no memory", async () => {
  const s = start({
    memory: { load: () => Promise.reject(new Error("db +15551230009 down")) },
  });
  await flush();
  await s.handle(prompt("I need a dispatcher"));
  expect(typeof seen[0][0].content).toBe("string");
  expect(onMemory).not.toHaveBeenCalled();
  // One fixed line, with no number in it.
  expect(console.error.mock.calls).toEqual([[MEMORY_LOG]]);
});

test("a load that throws at once leaves no memory", async () => {
  const s = start({
    memory: {
      load: () => {
        throw new Error("boom");
      },
    },
  });
  await flush();
  await s.handle(prompt("I need a dispatcher"));
  expect(typeof seen[0][0].content).toBe("string");
  expect(console.error.mock.calls).toEqual([[MEMORY_LOG]]);
});

test("no memory leaves the first message a plain string", async () => {
  const firstMessage = async (overrides) => {
    const s = start(overrides);
    await flush();
    await s.handle(prompt("I need a dispatcher"));
    return JSON.stringify(seen[0][0]);
  };
  const baseline = await firstMessage({});
  expect(JSON.parse(baseline).content).toMatch(/^<call_context>/);
  for (const memory of [
    null,
    "",
    { load: async () => "" },
    { load: async () => null },
  ])
    expect(await firstMessage({ memory })).toBe(baseline);
  expect(onMemory).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});

test("on a call the agent places, the turn waits for the later of the verdict and the memory", async () => {
  // The verdict comes first: the turn waits for the memory.
  let pending = pendingLoad();
  let s = start({
    memory: { load: pending.load },
    context: outboundContext,
    direction: "outbound",
  });
  s.handle(prompt("Hello?"));
  await jest.advanceTimersByTimeAsync(300);
  s.machineVerdict("human");
  await jest.advanceTimersByTimeAsync(500);
  expect(agent.runTurn).not.toHaveBeenCalled();
  pending.resolve(MEMORY);
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  expect(seen[0][0].content[0]).toEqual(MEMORY_BLOCK);

  // The memory comes first: the turn waits for the verdict.
  pending = pendingLoad();
  s = start({
    memory: { load: pending.load },
    context: outboundContext,
    direction: "outbound",
  });
  s.handle(prompt("Hello?"));
  pending.resolve(MEMORY);
  await jest.advanceTimersByTimeAsync(1000);
  expect(agent.runTurn).not.toHaveBeenCalled();
  s.machineVerdict("human");
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  expect(seen[0][0].content[0]).toEqual(MEMORY_BLOCK);
});

test("a caller who speaks again while the turn waits for memory starts one turn", async () => {
  const pending = pendingLoad();
  const s = start({ memory: { load: pending.load } });
  s.handle(prompt("Hello"));
  await jest.advanceTimersByTimeAsync(300);
  s.handle(prompt("I need a dispatcher"));
  await jest.advanceTimersByTimeAsync(300);
  pending.resolve(MEMORY);
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  expect(seen[0][0].content[0]).toEqual(MEMORY_BLOCK);
  expect(seen[0].at(-1)).toEqual({
    role: "user",
    content: "I need a dispatcher",
  });
});

test("the agent sends the memory block to the model unchanged", async () => {
  const requests = [];
  const stream = (params) => {
    requests.push(structuredClone(params));
    const listeners = { text: [], streamEvent: [] };
    return {
      on(event, listener) {
        listeners[event]?.push(listener);
        return this;
      },
      finalMessage: async () => ({
        content: [{ type: "text", text: "Sure." }],
        stop_reason: "end_turn",
      }),
    };
  };
  const client = { messages: { stream }, beta: { messages: { stream } } };
  const real = createAgent({ client, config, profile: JACK });
  const history = [
    {
      role: "user",
      content: [MEMORY_BLOCK, { type: "text", text: "<call_context>…" }],
    },
    { role: "user", content: "Hello" },
  ];
  const result = await real.runTurn(history);
  expect(requests[0].messages[0]).toEqual(history[0]);
  expect(result.history[0]).toEqual(history[0]);
});
