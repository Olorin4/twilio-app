// Owner notes and End call on a call the caller placed: the same controls an
// outbound call has.
const { getConfig } = require("../../src/receptionist/config");
const { fixedLines } = require("../../src/receptionist/prompt");
const { JACK } = require("../../src/receptionist/seed/jack");
const { outcomesFor } = require("../../src/receptionist/kinds");
const { createSession, speakMs } = require("../../src/receptionist/session");

const sid = `CA${"3".repeat(32)}`;
const context = {
  callSid: sid,
  workspaceId: "00000000-0000-4000-8000-000000000001",
  connectionId: null,
  from: "+15551230009",
};
const LINES = fixedLines(JACK);
const NOTE_ARRIVED =
  "(A note from the business arrived; act on it if it fits, without mentioning it.)";
const prompt = (text) => ({ type: "prompt", voicePrompt: text, last: true });
const flush = () => new Promise((resolve) => setImmediate(resolve));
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

let sent;
let agent;
let onFinished;
function start({ setup = true } = {}) {
  sent = [];
  onFinished = jest.fn();
  agent = {
    prewarm: jest.fn().mockResolvedValue(),
    runTurn: jest.fn(reply("Sure, tell me more.")),
  };
  const session = createSession({
    send: (message) => sent.push(message),
    close: jest.fn(),
    agent,
    config: getConfig({}),
    context,
    profile: JACK,
    onFinished,
    now: () => new Date("2026-11-30T16:00:00Z").getTime(),
  });
  if (setup) session.handle({ type: "setup", callSid: sid });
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

test("an owner note on an inbound call reaches the next model turn", async () => {
  const s = start();
  let release;
  agent.runTurn.mockImplementationOnce(
    (history, { onText }) =>
      new Promise((resolve) => {
        onText("Sure.");
        release = () =>
          resolve({
            history: [
              ...history,
              { role: "assistant", content: [{ type: "text", text: "Sure." }] },
            ],
            spoken: "Sure.",
            end: null,
            carrier: null,
            failed: false,
          });
      }),
  );
  s.handle(prompt("I need a dispatcher"));
  await flush();
  // The note arrives while the agent is speaking, so it waits for the
  // caller's next words.
  s.ownerNote("Offer Tuesday");
  release();
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  await s.handle(prompt("Can you call me back?"));
  await flush();
  const last = agent.runTurn.mock.calls[1][0].findLast(
    (m) => m.role === "user",
  );
  expect(last.content).toBe(
    "Can you call me back?\n\n<owner_note>\nOffer Tuesday\n</owner_note>",
  );
});

test("an owner note while an inbound caller is silent takes a turn of its own", async () => {
  const s = start();
  await s.handle(prompt("I need a dispatcher"));
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(1);
  s.ownerNote("Offer Tuesday");
  await flush();
  expect(agent.runTurn).toHaveBeenCalledTimes(2);
  const last = agent.runTurn.mock.calls[1][0].findLast(
    (m) => m.role === "user",
  );
  expect(last.content).toBe(
    `${NOTE_ARRIVED}\n\n<owner_note>\nOffer Tuesday\n</owner_note>`,
  );
});

test("End call on an inbound call after the caller spoke speaks the wrap-up and records the profile's outcome", async () => {
  const s = start();
  await s.handle(prompt("I need a dispatcher"));
  await flush();
  s.endByOwner();
  await flush();
  expect(sent.at(-1)).toEqual({
    type: "text",
    token: LINES.wrapUp,
    last: true,
  });
  await jest.advanceTimersByTimeAsync(speakMs(LINES.wrapUp) + 1);
  await flush();
  expect(onFinished).toHaveBeenCalledTimes(1);
  expect(onFinished.mock.calls[0][0].outcome).toBe(
    outcomesFor("receptionist", "inbound")[0],
  );
});

test("End call on an inbound call still in its greeting ends as abandoned", async () => {
  const s = start({ setup: false });
  await expect(Promise.resolve(s.endByOwner())).resolves.not.toThrow();
  await flush();
  expect(onFinished).toHaveBeenCalledTimes(1);
  expect(onFinished.mock.calls[0][0].outcome).toBe("abandoned");
});
