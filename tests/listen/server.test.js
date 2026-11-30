jest.mock("../../src/receptionist/store", () => ({
  getAiCall: jest.fn(),
  numberOfConnection: jest.fn(),
}));
jest.mock("../../src/providerContext", () => ({ getProvider: jest.fn() }));
const http = require("http");
const { EventEmitter } = require("node:events");
const WebSocket = require("ws");
const { attach, twilioStreams } = require("../../src/listen/server");
const store = require("../../src/receptionist/store");
const { getProvider } = require("../../src/providerContext");
const { createTickets } = require("../../src/listen/tickets");

const sid = `CA${"1".repeat(32)}`;
const connectionId = "00000000-0000-4000-8000-000000000002";

let server;
let port;
let deps;
let listen;
const clients = [];

async function start(overrides = {}) {
  const live = {
    events: new EventEmitter(),
    get: jest.fn(() => ({})),
    meta: jest.fn(() => ({ workspaceId: "w" })),
  };
  deps = {
    forks: {
      addListener: jest.fn(),
      twilioConnected: jest.fn(),
      callEnded: jest.fn(),
    },
    tickets: createTickets(),
    forkSecrets: createTickets(),
    validateSignature: jest.fn().mockResolvedValue(true),
    live,
    ...overrides,
  };
  server = http.createServer((req, res) => res.end("ok"));
  listen = attach(server, deps);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
}

const connect = (path, options) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
  clients.push(ws);
  return ws;
};
const refusedWith = (ws) =>
  new Promise((resolve) => {
    ws.once("unexpected-response", (req, res) => resolve(res.statusCode));
    ws.once("error", () => {});
  });
const opened = (ws) => new Promise((resolve) => ws.once("open", resolve));
const closedWith = (ws) =>
  new Promise((resolve) =>
    ws.once("close", (code, reason) => resolve([code, reason.toString()])),
  );
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
afterEach(async () => {
  jest.restoreAllMocks();
  for (const ws of clients.splice(0)) ws.terminate();
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

describe("browser socket", () => {
  const ticketFor = (callSid = sid) =>
    deps.tickets.issue({ userId: "u", workspaceId: "w", callSid });

  test("a browser socket without a valid ticket is refused with 401", async () => {
    await start();
    expect(await refusedWith(connect("/ai-calls/listen"))).toBe(401);
    expect(await refusedWith(connect("/ai-calls/listen?ticket=nope"))).toBe(
      401,
    );
    expect(deps.forks.addListener).not.toHaveBeenCalled();
  });

  test("a used ticket is refused the second time", async () => {
    await start();
    const ticket = ticketFor();
    const first = connect(`/ai-calls/listen?ticket=${ticket}`);
    await opened(first);
    await until(() => deps.forks.addListener.mock.calls.length === 1);
    expect(deps.forks.addListener.mock.calls[0][0]).toBe(sid);
    expect(
      await refusedWith(connect(`/ai-calls/listen?ticket=${ticket}`)),
    ).toBe(401);
    expect(deps.forks.addListener).toHaveBeenCalledTimes(1);
  });

  test("a socket from another origin is refused with 403", async () => {
    await start();
    const ws = connect(`/ai-calls/listen?ticket=${ticketFor()}`, {
      origin: "https://evil.example",
    });
    expect(await refusedWith(ws)).toBe(403);
    const same = connect(`/ai-calls/listen?ticket=${ticketFor()}`, {
      origin: `http://127.0.0.1:${port}`,
    });
    await opened(same);
  });

  test('a ticket for a call that has ended closes with 1000 "call ended"', async () => {
    await start();
    deps.live.get.mockReturnValue(undefined);
    const ws = connect(`/ai-calls/listen?ticket=${ticketFor()}`);
    expect(await closedWith(ws)).toEqual([1000, "call ended"]);
    expect(deps.forks.addListener).not.toHaveBeenCalled();
  });

  test('a ticket from another workspace than the call\'s closes with 1000 "call ended"', async () => {
    await start();
    deps.live.meta.mockReturnValue({ workspaceId: "another" });
    const ws = connect(`/ai-calls/listen?ticket=${ticketFor()}`);
    expect(await closedWith(ws)).toEqual([1000, "call ended"]);
    expect(deps.live.meta).toHaveBeenCalledWith(sid);
    // A call with no meta is not one the ticket's workspace can listen to.
    deps.live.meta.mockReturnValue(undefined);
    const again = connect(`/ai-calls/listen?ticket=${ticketFor()}`);
    expect(await closedWith(again)).toEqual([1000, "call ended"]);
    expect(deps.forks.addListener).not.toHaveBeenCalled();
  });

  test("messages from the tab are ignored", async () => {
    await start();
    const ws = connect(`/ai-calls/listen?ticket=${ticketFor()}`);
    await opened(ws);
    ws.send(Buffer.alloc(320));
    ws.send("hello");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("Twilio socket", () => {
  const startMessage = (secret, callSid = sid) =>
    JSON.stringify({
      event: "start",
      start: { callSid, customParameters: { secret } },
    });

  test("a Twilio socket with a bad signature is refused with 403", async () => {
    await start({ validateSignature: jest.fn().mockResolvedValue(false) });
    expect(
      await refusedWith(connect(`/webhooks/${connectionId}/listen/ws`)),
    ).toBe(403);
    expect(deps.validateSignature).toHaveBeenCalledWith(
      expect.anything(),
      connectionId,
    );
  });

  test("a signature check that throws is a refusal", async () => {
    await start({
      validateSignature: jest.fn().mockRejectedValue(new Error("db down")),
    });
    expect(await refusedWith(connect("/listen/ws"))).toBe(403);
  });

  test("a Twilio start without the right secret is closed with 1008", async () => {
    await start();
    const ws = connect("/listen/ws");
    await opened(ws);
    ws.send(JSON.stringify({ event: "connected" }));
    ws.send(startMessage("wrong"));
    expect((await closedWith(ws))[0]).toBe(1008);

    // A real secret issued for another call is refused too.
    const other = connect("/listen/ws");
    await opened(other);
    other.send(startMessage(deps.forkSecrets.issue({ callSid: "CAother" })));
    expect((await closedWith(other))[0]).toBe(1008);
    expect(deps.forks.twilioConnected).not.toHaveBeenCalled();
  });

  test("a Twilio start with the right secret hands the socket to the fork", async () => {
    await start();
    const ws = connect(`/webhooks/${connectionId}/listen/ws`);
    await opened(ws);
    ws.send(JSON.stringify({ event: "connected" }));
    ws.send(startMessage(deps.forkSecrets.issue({ callSid: sid, fork: "f1" })));
    await until(() => deps.forks.twilioConnected.mock.calls.length === 1);
    // The fork's nonce goes along, for the fork to check it is its own.
    expect(deps.forks.twilioConnected.mock.calls[0][0]).toBe(sid);
    expect(deps.forks.twilioConnected.mock.calls[0][2]).toBe("f1");
  });
});

test("claims() is true for the three paths and false for /receptionist/ws", async () => {
  await start();
  expect(listen.claims("/listen/ws")).toBe(true);
  expect(listen.claims(`/webhooks/${connectionId}/listen/ws`)).toBe(true);
  expect(listen.claims("/ai-calls/listen")).toBe(true);
  expect(listen.claims("/receptionist/ws")).toBe(false);
  expect(listen.claims(`/webhooks/${connectionId}/receptionist/ws`)).toBe(
    false,
  );
});

test("an unclaimed path is left alone", async () => {
  await start();
  server.on("upgrade", (req, socket) => {
    if (req.url === "/other")
      socket.end("HTTP/1.1 418 I'm a teapot\r\nConnection: close\r\n\r\n");
  });
  expect(await refusedWith(connect("/other"))).toBe(418);
});

test("a call leaving the live registry ends its fork", async () => {
  await start();
  deps.live.get.mockReturnValue({});
  deps.live.events.emit("change", sid);
  expect(deps.forks.callEnded).not.toHaveBeenCalled();
  deps.live.get.mockReturnValue(undefined);
  deps.live.events.emit("change", sid);
  expect(deps.forks.callEnded).toHaveBeenCalledWith(sid);
});

describe("the Twilio fork", () => {
  let create;
  let update;
  let streams;
  let calls;
  beforeEach(() => {
    process.env.TWILIO_WEBHOOK_BASE_URL = "https://example.test/";
    store.getAiCall.mockResolvedValue({
      call_sid: sid,
      workspace_id: "w",
      provider_connection_id: connectionId,
    });
    store.numberOfConnection.mockResolvedValue("number-1");
    create = jest.fn(async (params) => ({
      sid: `MZ${"3".repeat(32)}`,
      name: params.name,
    }));
    update = jest.fn().mockResolvedValue({});
    streams = Object.assign(
      jest.fn(() => ({ update })),
      { create },
    );
    calls = jest.fn(() => ({ streams }));
    getProvider.mockResolvedValue({ id: connectionId, client: { calls } });
  });
  afterEach(() => delete process.env.TWILIO_WEBHOOK_BASE_URL);

  test("starts a both-tracks fork to the connection's listen socket, with a secret for this call and fork", async () => {
    const forkSecrets = createTickets();
    const { startStream } = twilioStreams(forkSecrets);
    const started = await startStream(sid, "f1");
    expect(store.numberOfConnection).toHaveBeenCalledWith("w", connectionId);
    expect(getProvider).toHaveBeenCalledWith("w", "number-1");
    expect(calls).toHaveBeenCalledWith(sid);
    const params = create.mock.calls[0][0];
    expect(params).toMatchObject({
      url: `wss://example.test/webhooks/${connectionId}/listen/ws`,
      track: "both_tracks",
      "parameter1.name": "secret",
    });
    expect(params.name).toMatch(new RegExp(`^listen-${sid}-[0-9a-f]{8}$`));
    expect(started).toEqual({ sid: `MZ${"3".repeat(32)}`, name: params.name });
    expect(forkSecrets.consume(params["parameter1.value"])).toEqual({
      callSid: sid,
      fork: "f1",
    });
  });

  test("two consecutive forks on one call get different names", async () => {
    const { startStream } = twilioStreams(createTickets());
    const first = await startStream(sid);
    const second = await startStream(sid);
    expect(first.name).not.toBe(second.name);
  });

  test("a call on the legacy connection uses /listen/ws", async () => {
    getProvider.mockResolvedValue({ legacy: true, client: { calls } });
    await twilioStreams(createTickets()).startStream(sid);
    expect(create.mock.calls[0][0].url).toBe("wss://example.test/listen/ws");
  });

  test("stops the fork by the SID Twilio gave it", async () => {
    const streamSid = `MZ${"3".repeat(32)}`;
    await twilioStreams(createTickets()).stopStream(sid, {
      sid: streamSid,
      name: `listen-${sid}-a1b2c3d4`,
    });
    expect(calls).toHaveBeenCalledWith(sid);
    expect(streams).toHaveBeenCalledWith(streamSid);
    expect(update).toHaveBeenCalledWith({ status: "stopped" });
  });
});
