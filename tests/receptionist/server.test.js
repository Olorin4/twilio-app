jest.mock("../../src/connectionWebhooks", () => ({
  loadConnectionAuth: jest.fn(),
}));
const http = require("http");
const twilio = require("twilio");
const WebSocket = require("ws");
const { loadConnectionAuth } = require("../../src/connectionWebhooks");
const { attach, validateSignature } = require("../../src/receptionist/server");
const {
  createSession: realSession,
} = require("../../src/receptionist/session");
const { fixedLines } = require("../../src/receptionist/prompt");
const { JACK } = require("../../src/receptionist/seed/jack");

const sid = `CA${"1".repeat(32)}`;
const id = "00000000-0000-4000-8000-000000000002";
const context = {
  callSid: sid,
  workspaceId: "00000000-0000-4000-8000-000000000001",
  connectionId: null,
  from: "+15551230009",
  agentProfileId: "00000000-0000-4000-8000-0000000000a1",
  lineNumber: "+18176235160",
};
const profile = {
  ...JACK,
  id: context.agentProfileId,
  workspaceId: context.workspaceId,
};
const setup = {
  type: "setup",
  callSid: sid,
  customParameters: { token: "good" },
};

let server;
let port;
let deps;
let sessions;

function makeDeps(overrides = {}) {
  sessions = [];
  return {
    validateSignature: jest.fn().mockResolvedValue(true),
    tokens: {
      consume: jest.fn((token, callSid) =>
        token === "good" && callSid === sid ? context : null,
      ),
    },
    getProfile: jest.fn().mockResolvedValue(profile),
    createClient: jest.fn(() => ({ fake: "client" })),
    createAgent: jest.fn(() => ({ fake: "agent" })),
    createSession: jest.fn((options) => {
      const session = {
        options,
        handle: jest.fn(),
        closed: jest.fn(),
      };
      sessions.push(session);
      return session;
    }),
    finalize: jest.fn().mockResolvedValue(),
    discardCall: jest.fn().mockResolvedValue(),
    setupTimeoutMs: 80,
    ...overrides,
  };
}

async function listen(overrides) {
  deps = makeDeps(overrides);
  server = http.createServer((req, res) => res.end("ok"));
  attach(server, deps);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
}

const clients = [];
const connect = (path = "/receptionist/ws") => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  clients.push(ws);
  return ws;
};
const opened = (ws) => new Promise((resolve) => ws.once("open", resolve));
const closedWith = (ws) =>
  new Promise((resolve) => ws.once("close", (code) => resolve(code)));
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
afterEach(async () => {
  jest.restoreAllMocks();
  // A failed assertion must not leave a socket open and hang the suite.
  for (const ws of clients.splice(0)) ws.terminate();
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  delete process.env.TWILIO_WEBHOOK_BASE_URL;
  delete process.env.TWILIO_AUTH_TOKEN;
});

test("an unknown upgrade path is refused", async () => {
  await listen();
  const ws = connect("/something-else");
  await new Promise((resolve) => ws.once("error", resolve));
  expect(deps.validateSignature).not.toHaveBeenCalled();
  expect(deps.createSession).not.toHaveBeenCalled();
});

test("a passThrough path is left for another handler", async () => {
  await listen({ passThrough: (path) => path === "/listen/ws" });
  server.on("upgrade", (req, socket) => {
    if (req.url.startsWith("/listen/ws"))
      socket.end("HTTP/1.1 418 I'm a teapot\r\nConnection: close\r\n\r\n");
  });
  const ws = connect("/listen/ws?x=1");
  const status = await new Promise((resolve) => {
    ws.once("unexpected-response", (req, res) => resolve(res.statusCode));
    ws.once("error", () => resolve("destroyed"));
  });
  expect(status).toBe(418);
  expect(deps.validateSignature).not.toHaveBeenCalled();
});

test("a bad signature is refused with 403", async () => {
  await listen({ validateSignature: jest.fn().mockResolvedValue(false) });
  const ws = connect();
  const status = await new Promise((resolve) => {
    ws.once("unexpected-response", (req, res) => resolve(res.statusCode));
    ws.once("error", () => {});
  });
  expect(status).toBe(403);
  expect(deps.createSession).not.toHaveBeenCalled();
});

test("a signature check that throws is treated as a refusal", async () => {
  await listen({
    validateSignature: jest.fn().mockRejectedValue(new Error("db down")),
  });
  const ws = connect();
  const status = await new Promise((resolve) => {
    ws.once("unexpected-response", (req, res) => resolve(res.statusCode));
    ws.once("error", () => {});
  });
  expect(status).toBe(403);
});

test("a connection that never sends setup is closed", async () => {
  await listen();
  const ws = connect();
  expect(await closedWith(ws)).toBe(1008);
  expect(deps.createSession).not.toHaveBeenCalled();
});

test("setup with an unknown token is closed with 1008", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify({ ...setup, customParameters: { token: "bad" } }));
  expect(await closedWith(ws)).toBe(1008);
  expect(deps.tokens.consume).toHaveBeenCalledWith("bad", sid);
  expect(deps.createSession).not.toHaveBeenCalled();
});

test("a first message that is not setup is refused", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify({ type: "prompt", voicePrompt: "hi", last: true }));
  expect(await closedWith(ws)).toBe(1008);
});

test("setup with a valid token starts a session and forwards messages both ways", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  const session = sessions[0];
  expect(session.options.context).toEqual(context);
  expect(session.options.agent).toEqual({ fake: "agent" });
  expect(deps.getProfile).toHaveBeenCalledWith(context.agentProfileId);
  expect(deps.createAgent).toHaveBeenCalledWith(
    expect.objectContaining({ client: { fake: "client" }, profile }),
  );
  expect(session.options.profile).toBe(profile);
  expect(session.handle).toHaveBeenCalledWith(setup);

  ws.send("not json");
  const prompt = { type: "prompt", voicePrompt: "hello", last: true };
  ws.send(JSON.stringify(prompt));
  await until(() => session.handle.mock.calls.length === 2);
  expect(session.handle).toHaveBeenLastCalledWith(prompt);

  const received = new Promise((resolve) =>
    ws.once("message", (data) => resolve(JSON.parse(data.toString()))),
  );
  session.options.send({ type: "text", token: "Hi.", last: true });
  expect(await received).toEqual({ type: "text", token: "Hi.", last: true });
  ws.close();
});

test("socket close reaches session.closed", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  ws.close();
  await until(() => sessions[0].closed.mock.calls.length === 1);
  expect(sessions[0].closed).toHaveBeenCalledTimes(1);
});

test("the finished call is handed to finalize with its context and the client", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  const result = { callSid: sid, outcome: "lead", transcript: [] };
  sessions[0].options.onFinished(result);
  await until(() => deps.finalize.mock.calls.length === 1);
  expect(deps.finalize).toHaveBeenCalledWith(
    result,
    context,
    expect.objectContaining({ client: { fake: "client" } }),
  );
  ws.close();
});

test("a failing finalize is logged, not thrown", async () => {
  await listen({ finalize: jest.fn().mockRejectedValue(new Error("boom")) });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  expect(() => sessions[0].options.onFinished({ callSid: sid })).not.toThrow();
  await until(() => console.error.mock.calls.length > 0);
  ws.close();
});

test("an error while handling a message is logged and the socket keeps working", async () => {
  await listen();
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  const session = sessions[0];
  session.handle.mockImplementationOnce(() => {
    throw new Error("bad state");
  });
  ws.send(JSON.stringify({ type: "prompt", voicePrompt: "one", last: true }));
  await until(() => session.handle.mock.calls.length === 2);
  ws.send(JSON.stringify({ type: "prompt", voicePrompt: "two", last: true }));
  await until(() => session.handle.mock.calls.length === 3);
  expect(console.error).toHaveBeenCalled();
  expect(ws.readyState).toBe(WebSocket.OPEN);
  ws.close();
});

test("an error while starting the session refuses the socket instead of crashing", async () => {
  await listen({
    createSession: jest.fn(() => {
      throw new Error("bad config");
    }),
  });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  expect(await closedWith(ws)).toBe(1011);
});

test("a session that fails to start discards the open call row", async () => {
  await listen({
    createSession: jest.fn(() => {
      throw new Error("bad config");
    }),
  });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  expect(await closedWith(ws)).toBe(1011);
  expect(deps.discardCall).toHaveBeenCalledTimes(1);
  expect(deps.discardCall).toHaveBeenCalledWith(sid);
});

test("discard errors never block the close", async () => {
  await listen({
    getProfile: jest.fn().mockResolvedValue(null),
    discardCall: jest.fn().mockRejectedValue(new Error("db down")),
  });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  expect(await closedWith(ws)).toBe(1011);
  expect(deps.discardCall).toHaveBeenCalledWith(sid);
});

test("a missing API key does not crash: the session gets a failing agent", async () => {
  await listen({
    createClient: jest.fn(() => {
      throw new Error("no credentials");
    }),
  });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => sessions.length === 1);
  const { agent } = sessions[0].options;
  expect(deps.createAgent).not.toHaveBeenCalled();
  await expect(agent.prewarm()).resolves.toBeUndefined();
  const history = [{ role: "user", content: "hi" }];
  expect(await agent.runTurn(history, {})).toEqual({
    history,
    spoken: "",
    end: null,
    carrier: null,
    failed: true,
  });
  ws.close();
});

describe("the call's agent profile", () => {
  // Runs a real session: setup, then one caller turn, and returns the first
  // text the caller is sent.
  async function firstLine(overrides) {
    await listen({ createSession: realSession, ...overrides });
    const ws = connect();
    await opened(ws);
    const received = new Promise((resolve) =>
      ws.once("message", (data) => resolve(JSON.parse(data.toString()))),
    );
    ws.send(JSON.stringify(setup));
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "hi", last: true }));
    const message = await received;
    ws.close();
    return message;
  }

  // Runs a real session whose profile cannot be used, and returns the close
  // code and every message the caller was sent. A 1011 close makes Twilio's
  // <Connect action> call endedHandler, which rings the softphone.
  async function refusedWith(getProfile) {
    await listen({ createSession: jest.fn(realSession), getProfile });
    const ws = connect();
    await opened(ws);
    const messages = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    const closed = closedWith(ws);
    ws.send(JSON.stringify(setup));
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "hi", last: true }));
    return { code: await closed, messages };
  }

  test.each([
    ["missing", () => jest.fn().mockResolvedValue(null)],
    ["unreadable", () => jest.fn().mockRejectedValue(new Error("db down"))],
    [
      "in another workspace",
      () =>
        jest.fn().mockResolvedValue({
          ...profile,
          workspaceId: "00000000-0000-4000-8000-0000000000ff",
        }),
    ],
  ])(
    "a profile that is %s closes with 1011 and plays no fallback line",
    async (_, makeGetProfile) => {
      const { code, messages } = await refusedWith(makeGetProfile());
      expect(code).toBe(1011);
      expect(messages).toEqual([]);
      expect(deps.createSession).not.toHaveBeenCalled();
      expect(deps.createAgent).not.toHaveBeenCalled();
      expect(deps.finalize).not.toHaveBeenCalled();
      expect(deps.discardCall).toHaveBeenCalledTimes(1);
      expect(deps.discardCall).toHaveBeenCalledWith(context.callSid);
    },
  );

  test("a known profile whose agent cannot start speaks its own fallback", async () => {
    const message = await firstLine({
      createClient: jest.fn(() => {
        throw new Error("no credentials");
      }),
    });
    expect(message.token).toBe(fixedLines(profile).fallback);
  });

  test("messages that arrive while the profile loads are kept in order", async () => {
    let resolve;
    await listen({
      getProfile: jest.fn(
        () => new Promise((done) => (resolve = () => done(profile))),
      ),
    });
    const ws = connect();
    await opened(ws);
    const prompt = { type: "prompt", voicePrompt: "hello", last: true };
    ws.send(JSON.stringify(setup));
    ws.send(JSON.stringify(prompt));
    await until(() => deps.getProfile.mock.calls.length === 1);
    await new Promise((done) => setTimeout(done, 20));
    expect(deps.tokens.consume).toHaveBeenCalledTimes(1);
    resolve();
    await until(() => sessions[0]?.handle.mock.calls.length === 2);
    expect(sessions[0].handle.mock.calls.map(([m]) => m)).toEqual([
      setup,
      prompt,
    ]);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
});

test("a socket that closes while the profile loads still finishes the call", async () => {
  let resolve;
  await listen({
    getProfile: jest.fn(
      () => new Promise((done) => (resolve = () => done(profile))),
    ),
  });
  const ws = connect();
  await opened(ws);
  ws.send(JSON.stringify(setup));
  await until(() => deps.getProfile.mock.calls.length === 1);
  ws.close();
  await closedWith(ws);
  resolve();
  await until(() => sessions[0]?.closed.mock.calls.length === 1);
  expect(sessions[0].closed).toHaveBeenCalledTimes(1);
});

describe("validateSignature", () => {
  const request = (url, signature) => ({
    url,
    headers: signature ? { "x-twilio-signature": signature } : {},
  });
  beforeEach(() => {
    process.env.TWILIO_WEBHOOK_BASE_URL = "https://example.test/";
    process.env.TWILIO_AUTH_TOKEN = "legacy-token";
  });

  test("accepts Twilio's signature over the wss or https form of the URL", async () => {
    for (const url of [
      "wss://example.test/receptionist/ws",
      "https://example.test/receptionist/ws",
    ]) {
      const signature = twilio.getExpectedTwilioSignature(
        "legacy-token",
        url,
        {},
      );
      expect(
        await validateSignature(request("/receptionist/ws", signature)),
      ).toBe(true);
    }
  });

  test("rejects a missing or wrong signature", async () => {
    expect(await validateSignature(request("/receptionist/ws"))).toBe(false);
    const forged = twilio.getExpectedTwilioSignature(
      "another-token",
      "wss://example.test/receptionist/ws",
      {},
    );
    expect(await validateSignature(request("/receptionist/ws", forged))).toBe(
      false,
    );
  });

  test("a connection path is checked with that connection's token", async () => {
    loadConnectionAuth.mockResolvedValue({ id, authToken: "conn-token" });
    const path = `/webhooks/${id}/receptionist/ws`;
    const signature = twilio.getExpectedTwilioSignature(
      "conn-token",
      `wss://example.test${path}`,
      {},
    );
    expect(await validateSignature(request(path, signature), id)).toBe(true);
    expect(loadConnectionAuth).toHaveBeenCalledWith(id);
    loadConnectionAuth.mockResolvedValue(null);
    expect(await validateSignature(request(path, signature), id)).toBe(false);
  });

  test("without a public base URL nothing is accepted", async () => {
    delete process.env.TWILIO_WEBHOOK_BASE_URL;
    expect(await validateSignature(request("/receptionist/ws", "x"))).toBe(
      false,
    );
  });
});

describe("outbound calls", () => {
  const live = require("../../src/outbound/live");
  const outboundContext = {
    ...context,
    direction: "outbound",
    personName: "Francisco",
    personNumber: context.from,
    personZone: "America/Chicago",
    lineLabel: "Main",
    lineNumber: "+15550000001",
    callerNotes: "",
    brief: "Ask about Dallas.",
  };
  const outboundTokens = () => ({
    consume: jest.fn((token, callSid) =>
      token === "good" && callSid === sid ? outboundContext : null,
    ),
  });
  afterEach(() => live.unregister(sid));

  test("server starts an outbound session with direction outbound and registers it", async () => {
    await listen({ tokens: outboundTokens() });
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    await until(() => sessions.length === 1);
    const session = sessions[0];
    expect(session.options.direction).toBe("outbound");
    expect(session.options.context).toEqual(outboundContext);
    expect(deps.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "outbound", profile }),
    );
    expect(live.get(sid)).toBe(session);
    expect(live.wasSeen(sid)).toBe(true);
    expect(live.list(context.workspaceId)).toEqual([
      expect.objectContaining({
        direction: "outbound",
        line: outboundContext.lineNumber,
        other: outboundContext.personNumber,
        personaName: profile.personaName,
      }),
    ]);

    // The live view gets the transcript as it grows.
    session.options.onTranscript([{ role: "agent", text: "Hi Francisco." }]);
    expect(live.readTranscript(sid)).toEqual([
      { role: "agent", text: "Hi Francisco." },
    ]);

    // Finishing takes it off the live registry and hands it to finalize.
    const result = { callSid: sid, outcome: "voicemail", transcript: [] };
    session.options.onFinished(result);
    expect(live.get(sid)).toBeUndefined();
    await until(() => deps.finalize.mock.calls.length === 1);
    expect(deps.finalize).toHaveBeenCalledWith(
      result,
      outboundContext,
      expect.anything(),
    );
    ws.close();
  });

  test("an inbound session registers with its metadata and unregisters when finished", async () => {
    await listen();
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    await until(() => sessions.length === 1);
    expect(sessions[0].options.direction).toBe("inbound");
    expect(deps.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "inbound" }),
    );
    expect(live.get(sid)).toBe(sessions[0]);
    expect(live.list(context.workspaceId)).toEqual([
      {
        callSid: sid,
        workspaceId: context.workspaceId,
        direction: "inbound",
        personaName: profile.personaName,
        line: context.lineNumber,
        other: context.from,
        startedAt: expect.any(String),
      },
    ]);
    sessions[0].options.onFinished({
      callSid: sid,
      outcome: "answered",
      transcript: [],
    });
    expect(live.get(sid)).toBeUndefined();
    expect(live.list(context.workspaceId)).toEqual([]);
    ws.close();
  });

  test("an inbound session publishes its transcript", async () => {
    await listen();
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    await until(() => sessions.length === 1);
    sessions[0].options.onTranscript([{ role: "caller", text: "Hello." }]);
    expect(live.readTranscript(sid)).toEqual([
      { role: "caller", text: "Hello." },
    ]);
    ws.close();
  });

  test("an outbound call whose profile is gone keeps its row for the status webhook", async () => {
    await listen({
      tokens: outboundTokens(),
      getProfile: jest.fn().mockResolvedValue(null),
    });
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    expect(await closedWith(ws)).toBe(1011);
    // The row records what was placed; Twilio's completed status closes it
    // as failed because no session ran.
    expect(deps.discardCall).not.toHaveBeenCalled();
  });
});

// Phase 3b, spec section 5: a verified inbound caller's history is loaded
// from local data while the greeting plays.
describe("inbound memory", () => {
  const VERIFIED = "TN-Validation-Passed-A";
  const outreach = { context: { found: true }, stale: false, fetchedAt: null };
  const memoryText = "<history>\n[Nov 28] Email from Francisco: Hi\n</history>";
  const withAttestation = (stirVerstat) => ({
    consume: jest.fn((token, callSid) =>
      token === "good" && callSid === sid ? { ...context, stirVerstat } : null,
    ),
  });
  const memoryDeps = (overrides = {}) => ({
    buildMemory: jest.fn().mockResolvedValue(memoryText),
    getOutreachContext: jest.fn().mockResolvedValue(outreach),
    refreshOutreach: jest.fn(),
    // A saved contact, or a number with a kept outreach copy.
    isKnownNumber: jest.fn().mockResolvedValue(true),
    saveMemorySnapshot: jest.fn().mockResolvedValue(),
    ...overrides,
  });
  beforeEach(() => {
    process.env.MEMORY_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.MEMORY_ENABLED;
  });

  async function started(overrides) {
    await listen({ ...memoryDeps(), ...overrides });
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    await until(() => sessions.length === 1);
    return { ws, session: sessions[0] };
  }

  test("inbound A-attested call loads memory and snapshots it", async () => {
    const { ws, session } = await started({
      tokens: withAttestation(VERIFIED),
    });
    expect(typeof session.options.memory.load).toBe("function");
    expect(await session.options.memory.load()).toBe(memoryText);
    // The kept copy only: never a fresh fetch while the caller waits.
    expect(deps.getOutreachContext).toHaveBeenCalledWith(
      context.workspaceId,
      context.from,
    );
    expect(deps.buildMemory).toHaveBeenCalledWith({
      workspaceId: context.workspaceId,
      phone: context.from,
      outreach,
      timeZone: "America/New_York",
    });
    // The memory the session used is stored on the call row.
    session.options.onMemory(memoryText);
    await until(() => deps.saveMemorySnapshot.mock.calls.length === 1);
    expect(deps.saveMemorySnapshot).toHaveBeenCalledWith(sid, memoryText);
    ws.close();
  });

  test("a failing kept-copy read still builds the phone-app history", async () => {
    const { ws, session } = await started({
      tokens: withAttestation(VERIFIED),
      getOutreachContext: jest.fn().mockRejectedValue(new Error("db down")),
    });
    expect(await session.options.memory.load()).toBe(memoryText);
    expect(deps.buildMemory).toHaveBeenCalledWith(
      expect.objectContaining({ outreach: null }),
    );
    expect(console.error).toHaveBeenCalledWith(
      "Receptionist outreach copy unavailable; memory without it.",
    );
    ws.close();
  });

  test("a failing snapshot write is logged with a fixed line, never thrown", async () => {
    const { ws, session } = await started({
      tokens: withAttestation(VERIFIED),
      saveMemorySnapshot: jest
        .fn()
        .mockRejectedValue(new Error("+15551230009")),
    });
    expect(() => session.options.onMemory(memoryText)).not.toThrow();
    await until(() =>
      console.error.mock.calls.some(
        ([line]) => line === "Receptionist memory snapshot not saved.",
      ),
    );
    expect(JSON.stringify(console.error.mock.calls)).not.toContain(
      context.from,
    );
    ws.close();
  });

  test("inbound B-attested call gets no memory", async () => {
    for (const stirVerstat of [
      "TN-Validation-Passed-B",
      "TN-Validation-Passed-C",
      "No-TN-Validation",
      undefined,
    ]) {
      const { ws, session } = await started({
        tokens: withAttestation(stirVerstat),
      });
      expect(session.options.memory).toBeNull();
      expect(session.options.onMemory).toBeUndefined();
      ws.close();
      for (const c of clients.splice(0)) c.terminate();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
    expect(deps.buildMemory).not.toHaveBeenCalled();
  });

  test("with memory off an A-attested call gets none", async () => {
    delete process.env.MEMORY_ENABLED;
    const { ws, session } = await started({
      tokens: withAttestation(VERIFIED),
    });
    expect(session.options.memory).toBeNull();
    expect(session.options.onMemory).toBeUndefined();
    ws.close();
  });

  test("a real session puts the memory first and snapshots it", async () => {
    const runTurn = jest.fn(async (history) => ({
      history,
      spoken: "Hi.",
      end: null,
      carrier: null,
      failed: false,
    }));
    await listen({
      ...memoryDeps(),
      tokens: withAttestation(VERIFIED),
      createSession: realSession,
      createAgent: jest.fn(() => ({ prewarm: async () => {}, runTurn })),
    });
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "hi", last: true }));
    await until(() => runTurn.mock.calls.length === 1);
    const first = runTurn.mock.calls[0][0][0].content;
    expect(first[0]).toEqual(
      expect.objectContaining({ type: "text", text: memoryText }),
    );
    expect(first[1].text).toMatch(/^<call_context>/);
    await until(() => deps.saveMemorySnapshot.mock.calls.length === 1);
    expect(deps.saveMemorySnapshot).toHaveBeenCalledWith(sid, memoryText);
    ws.close();
  });

  test("background refresh after an inbound agent call", async () => {
    let finishFinalize;
    const { ws, session } = await started({
      // Not attested: the refresh does not depend on the caller ID's proof.
      tokens: withAttestation(undefined),
      finalize: jest.fn(() => new Promise((done) => (finishFinalize = done))),
    });
    const result = { callSid: sid, outcome: "lead", transcript: [] };
    session.options.onFinished(result);
    await until(() => deps.finalize.mock.calls.length === 1);
    // Finalize runs first and is never held up by the refresh.
    expect(deps.refreshOutreach).not.toHaveBeenCalled();
    finishFinalize();
    await until(() => deps.refreshOutreach.mock.calls.length === 1);
    expect(deps.refreshOutreach).toHaveBeenCalledWith(
      context.workspaceId,
      context.from,
    );
    expect(deps.isKnownNumber).toHaveBeenCalledWith(
      context.workspaceId,
      context.from,
    );
    ws.close();
  });

  test("no refresh for a caller who is neither a saved contact nor has a kept copy", async () => {
    const { ws, session } = await started({
      isKnownNumber: jest.fn().mockResolvedValue(false),
    });
    session.options.onFinished({ callSid: sid });
    await until(() => deps.isKnownNumber.mock.calls.length === 1);
    expect(deps.isKnownNumber).toHaveBeenCalledWith(
      context.workspaceId,
      context.from,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.refreshOutreach).not.toHaveBeenCalled();
    ws.close();
  });

  test("a failing known-number check skips the refresh with a fixed line", async () => {
    const { ws, session } = await started({
      isKnownNumber: jest.fn().mockRejectedValue(new Error("+15551230009")),
    });
    session.options.onFinished({ callSid: sid });
    await until(() =>
      console.error.mock.calls.some(
        ([line]) => line === "Receptionist outreach refresh failed.",
      ),
    );
    expect(deps.refreshOutreach).not.toHaveBeenCalled();
    expect(JSON.stringify(console.error.mock.calls)).not.toContain(
      context.from,
    );
    ws.close();
  });

  test("a failed finalize still refreshes, and a throwing refresh is contained", async () => {
    const { ws, session } = await started({
      finalize: jest.fn().mockRejectedValue(new Error("boom")),
      refreshOutreach: jest.fn(() => {
        throw new Error("+15551230009");
      }),
    });
    expect(() => session.options.onFinished({ callSid: sid })).not.toThrow();
    await until(() => deps.refreshOutreach.mock.calls.length === 1);
    await until(() =>
      console.error.mock.calls.some(
        ([line]) => line === "Receptionist outreach refresh failed.",
      ),
    );
    ws.close();
  });

  test("no refresh with memory off, for an outbound call, or a withheld number", async () => {
    const cases = [
      { env: undefined, ctx: context },
      { env: "true", ctx: { ...context, direction: "outbound" } },
      { env: "true", ctx: { ...context, from: "anonymous" } },
    ];
    for (const { env, ctx } of cases) {
      if (env) process.env.MEMORY_ENABLED = env;
      else delete process.env.MEMORY_ENABLED;
      const { ws, session } = await started({
        tokens: {
          consume: jest.fn((token, callSid) =>
            token === "good" && callSid === sid ? ctx : null,
          ),
        },
      });
      session.options.onFinished({ callSid: sid });
      await until(() => deps.finalize.mock.calls.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(deps.refreshOutreach).not.toHaveBeenCalled();
      expect(deps.isKnownNumber).not.toHaveBeenCalled();
      ws.close();
      for (const c of clients.splice(0)) c.terminate();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      server = null;
      require("../../src/outbound/live").unregister(sid);
    }
  });
});

describe("open dispatch", () => {
  const dispatcher = { ...profile, kind: "dispatcher" };
  const tokensFor = (ctx) => ({
    consume: jest.fn((token, callSid) =>
      token === "good" && callSid === sid ? ctx : null,
    ),
  });
  // The createAgent arguments for one call with this token and profile.
  async function agentArgs(ctx, agentProfile) {
    await listen({
      tokens: tokensFor(ctx),
      getProfile: jest.fn().mockResolvedValue(agentProfile),
    });
    const ws = connect();
    await opened(ws);
    ws.send(JSON.stringify(setup));
    await until(() => sessions.length === 1);
    ws.close();
    expect(deps.createAgent).toHaveBeenCalledTimes(1);
    return deps.createAgent.mock.calls[0][0];
  }
  afterEach(() => require("../../src/outbound/live").unregister(sid));

  test("a dispatcher answering a verified saved driver is open", async () => {
    const args = await agentArgs(
      { ...context, contactType: "driver" },
      dispatcher,
    );
    expect(args).toMatchObject({ profile: dispatcher, open: true });
  });

  test("a dispatcher answering a verified saved broker is open", async () => {
    const args = await agentArgs(
      { ...context, contactType: "broker" },
      dispatcher,
    );
    expect(args.open).toBe(true);
  });

  test("a receptionist with the same caller is closed", async () => {
    const args = await agentArgs(
      { ...context, contactType: "driver" },
      profile,
    );
    expect(args.open).toBe(false);
  });

  test("a support agent with the same caller is closed", async () => {
    const args = await agentArgs(
      { ...context, contactType: "driver" },
      { ...profile, kind: "support" },
    );
    expect(args.open).toBe(false);
  });

  test("a dispatcher answering an unmarked caller is closed", async () => {
    const args = await agentArgs(context, dispatcher);
    expect(args.open).toBe(false);
  });

  test("a dispatcher placing a call is open", async () => {
    const args = await agentArgs(
      { ...context, direction: "outbound", personNumber: context.from },
      dispatcher,
    );
    expect(args).toMatchObject({ direction: "outbound", open: true });
  });
});
