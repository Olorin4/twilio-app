const { createForks } = require("../../src/listen/forks");

const sid = `CA${"1".repeat(32)}`;
const stream = { sid: `MZ${"2".repeat(32)}`, name: `listen-${sid}-a1b2c3d4` };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeSocket() {
  const handlers = {};
  const socket = {
    readyState: 1,
    send: jest.fn(),
    ping: jest.fn(),
    terminate: jest.fn(),
    on: jest.fn((event, fn) => {
      (handlers[event] ||= []).push(fn);
    }),
    emit(event, ...args) {
      for (const fn of handlers[event] || []) fn(...args);
    },
    close: jest.fn(() => {
      socket.readyState = 3;
      socket.emit("close");
    }),
  };
  return socket;
}

// Intervals that run only when fired, on a clock that moves only when told:
// firing the 20 ms interval moves the clock 20 ms, as a punctual timer would.
function fakeTimers() {
  const timers = new Set();
  let time = 0;
  return {
    now: () => time,
    advance(ms) {
      time += ms;
    },
    setInterval: jest.fn((fn, ms) => {
      const timer = { fn, ms };
      timers.add(timer);
      return timer;
    }),
    clearInterval: jest.fn((timer) => timers.delete(timer)),
    fire(ms) {
      if (ms === 20) time += ms;
      for (const timer of [...timers]) if (timer.ms === ms) timer.fn();
    },
    count: () => timers.size,
  };
}

let timers;
let startStream;
let stopStream;
let forks;

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  timers = fakeTimers();
  startStream = jest.fn().mockResolvedValue(stream);
  stopStream = jest.fn().mockResolvedValue();
  forks = createForks({
    startStream,
    stopStream,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: timers.now,
  });
});
const forkOf = (n = 0) => startStream.mock.calls[n][1];
afterEach(() => jest.restoreAllMocks());

test("two listeners share one stream; it stops only when the second leaves", async () => {
  const a = fakeSocket();
  const b = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  forks.addListener(sid, b);
  await flush();
  expect(startStream).toHaveBeenCalledTimes(1);
  expect(forks.listeners(sid)).toBe(2);

  a.close();
  await flush();
  expect(stopStream).not.toHaveBeenCalled();
  expect(forks.listeners(sid)).toBe(1);

  forks.removeListener(sid, b);
  await flush();
  expect(stopStream).toHaveBeenCalledWith(sid, stream);
  expect(forks.listeners(sid)).toBe(0);
  // Nothing keeps ticking or pinging for a call nobody listens to.
  expect(timers.count()).toBe(0);
});

test("a listener that misses a pong is removed, and the last removal stops the stream", async () => {
  const alive = fakeSocket();
  const dead = fakeSocket();
  forks.addListener(sid, alive);
  forks.addListener(sid, dead);
  await flush();

  timers.fire(15_000);
  expect(alive.ping).toHaveBeenCalledTimes(1);
  expect(dead.ping).toHaveBeenCalledTimes(1);
  alive.emit("pong");

  timers.fire(15_000);
  expect(dead.terminate).toHaveBeenCalled();
  expect(alive.terminate).not.toHaveBeenCalled();
  expect(forks.listeners(sid)).toBe(1);
  await flush();
  expect(stopStream).not.toHaveBeenCalled();

  // The other listener's network drops too.
  timers.fire(15_000);
  expect(alive.terminate).toHaveBeenCalled();
  await flush();
  expect(forks.listeners(sid)).toBe(0);
  expect(stopStream).toHaveBeenCalledTimes(1);
});

test('callEnded closes listeners with 1000 "call ended" and stops the stream', async () => {
  const a = fakeSocket();
  const b = fakeSocket();
  const twilioWs = fakeSocket();
  forks.addListener(sid, a);
  forks.addListener(sid, b);
  await flush();
  forks.twilioConnected(sid, twilioWs, forkOf());

  forks.callEnded(sid);
  await flush();
  expect(a.close).toHaveBeenCalledWith(1000, "call ended");
  expect(b.close).toHaveBeenCalledWith(1000, "call ended");
  // An inbound call can outlive its AI session; the fork must not bill on.
  expect(stopStream).toHaveBeenCalledTimes(1);
  expect(stopStream).toHaveBeenCalledWith(sid, stream);
  expect(twilioWs.close).toHaveBeenCalled();
  expect(forks.listeners(sid)).toBe(0);
  expect(timers.count()).toBe(0);
  // An unknown call is a no-op.
  expect(() => forks.callEnded("CAnope")).not.toThrow();
  expect(stopStream).toHaveBeenCalledTimes(1);
});

test("callEnded with a rejecting stopStream does not throw", async () => {
  stopStream.mockRejectedValue(new Error("Call is not in-progress"));
  forks.addListener(sid, fakeSocket());
  await flush();
  expect(() => forks.callEnded(sid)).not.toThrow();
  await flush();
  await flush();
  expect(stopStream).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith(
    "Listen fork could not be stopped.",
  );
});

test("a failing stopStream does not throw", async () => {
  stopStream.mockRejectedValue(new Error("Call is not in-progress"));
  const a = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  forks.removeListener(sid, a);
  await flush();
  await flush();
  expect(stopStream).toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith(
    "Listen fork could not be stopped.",
  );

  // A stopStream that throws outright is contained too.
  stopStream.mockImplementation(() => {
    throw new Error("boom");
  });
  const b = fakeSocket();
  forks.addListener(sid, b);
  await flush();
  expect(() => forks.removeListener(sid, b)).not.toThrow();
  await flush();
  await flush();
  expect(stopStream).toHaveBeenCalledTimes(2);
});

test("media frames from both tracks reach listeners as 320-byte PCM frames on tick", async () => {
  const a = fakeSocket();
  const closedListener = fakeSocket();
  const twilioWs = fakeSocket();
  forks.addListener(sid, a);
  forks.addListener(sid, closedListener);
  await flush();
  closedListener.readyState = 2; // closing: gets nothing
  forks.twilioConnected(sid, twilioWs, forkOf());

  const frame = (byte) => Buffer.alloc(160, byte).toString("base64");
  const media = (track, byte) =>
    Buffer.from(
      JSON.stringify({
        event: "media",
        media: { track, payload: frame(byte) },
      }),
    );
  twilioWs.emit("message", media("inbound", 0xff));
  twilioWs.emit("message", media("outbound", 0x80));
  // Malformed messages and unknown tracks are dropped, never thrown.
  expect(() => twilioWs.emit("message", Buffer.from("not json"))).not.toThrow();
  expect(() => twilioWs.emit("message", media("sideways", 0x00))).not.toThrow();

  timers.fire(20);
  expect(a.send).toHaveBeenCalledTimes(1);
  const pcm = a.send.mock.calls[0][0];
  expect(Buffer.isBuffer(pcm)).toBe(true);
  expect(pcm.length).toBe(320);
  // 0xff decodes to 0, 0x80 to 32124: the mix is the outbound sample.
  expect(pcm.readInt16LE(0)).toBe(32124);
  expect(closedListener.send).not.toHaveBeenCalled();

  // With nothing queued a tick still sends silence.
  timers.fire(20);
  expect(a.send).toHaveBeenCalledTimes(2);
  expect(a.send.mock.calls[1][0].equals(Buffer.alloc(320))).toBe(true);
});

test("a listener that is far behind gets no more frames until it catches up", async () => {
  const slow = fakeSocket();
  forks.addListener(sid, slow);
  await flush();
  slow.bufferedAmount = 1_000_000;
  timers.fire(20);
  expect(slow.send).not.toHaveBeenCalled();
  slow.bufferedAmount = 0;
  timers.fire(20);
  expect(slow.send).toHaveBeenCalledTimes(1);
});

test("addListener twice at once calls startStream once", async () => {
  let resolve;
  startStream.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  forks.addListener(sid, fakeSocket());
  forks.addListener(sid, fakeSocket());
  await flush();
  resolve(stream);
  await flush();
  expect(startStream).toHaveBeenCalledTimes(1);
  expect(forks.listeners(sid)).toBe(2);
});

test('a failing startStream closes the listeners with 1011 "couldn\'t start listening"', async () => {
  startStream.mockRejectedValue(new Error("Call is not in-progress"));
  const a = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  await flush();
  expect(a.close).toHaveBeenCalledWith(1011, "couldn't start listening");
  expect(forks.listeners(sid)).toBe(0);
  expect(timers.count()).toBe(0);
  expect(stopStream).not.toHaveBeenCalled();
});

test("a listener who leaves before the stream started still stops it once it has", async () => {
  let resolve;
  startStream.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const a = fakeSocket();
  forks.addListener(sid, a);
  forks.removeListener(sid, a);
  await flush();
  expect(stopStream).not.toHaveBeenCalled();
  resolve(stream);
  await flush();
  expect(stopStream).toHaveBeenCalledWith(sid, stream);
});

test("a Twilio socket for a call nobody listens to is closed", () => {
  const twilioWs = fakeSocket();
  forks.twilioConnected(sid, twilioWs, "any");
  expect(twilioWs.close).toHaveBeenCalled();
});

test("stopStream gets exactly what startStream resolved to", async () => {
  const a = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  forks.removeListener(sid, a);
  await flush();
  expect(stopStream.mock.calls[0][1]).toBe(stream);
});

test("a second Twilio socket for the same call closes the first", async () => {
  const a = fakeSocket();
  const first = fakeSocket();
  const second = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  forks.twilioConnected(sid, first, forkOf());
  forks.twilioConnected(sid, first, forkOf()); // the same socket again is left open
  expect(first.close).not.toHaveBeenCalled();
  forks.twilioConnected(sid, second, forkOf());
  expect(first.close).toHaveBeenCalledWith(1000);
  expect(second.close).not.toHaveBeenCalled();

  // Media still flows from the new socket.
  second.emit(
    "message",
    Buffer.from(
      JSON.stringify({
        event: "media",
        media: {
          track: "outbound",
          payload: Buffer.alloc(160, 0x80).toString("base64"),
        },
      }),
    ),
  );
  timers.fire(20);
  expect(a.send.mock.calls[0][0].readInt16LE(0)).toBe(32124);
});

const mediaOf = (byte) =>
  Buffer.from(
    JSON.stringify({
      event: "media",
      media: {
        track: "outbound",
        payload: Buffer.alloc(160, byte).toString("base64"),
      },
    }),
  );

test("each fork gets its own nonce, and a Twilio socket carrying another fork's is refused", async () => {
  const a = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  const first = forkOf();
  expect(first).toMatch(/^[0-9a-f]{16,}$/);
  forks.removeListener(sid, a);
  await flush();

  const b = fakeSocket();
  forks.addListener(sid, b);
  await flush();
  const second = forkOf(1);
  expect(second).not.toBe(first);

  // The old fork's socket arrives late: refused, and it does not replace
  // or feed the current fork.
  const stale = fakeSocket();
  forks.twilioConnected(sid, stale, first);
  expect(stale.close).toHaveBeenCalledWith(1008, "unauthorized");
  stale.emit("message", mediaOf(0x80));
  timers.fire(20);
  expect(b.send.mock.calls[0][0].equals(Buffer.alloc(320))).toBe(true);

  const current = fakeSocket();
  forks.twilioConnected(sid, current, second);
  expect(current.close).not.toHaveBeenCalled();
  current.emit("message", mediaOf(0x80));
  timers.fire(20);
  expect(b.send.mock.calls[1][0].readInt16LE(0)).toBe(32124);
});

test("the last listener leaving closes the Twilio socket, even when the stop fails", async () => {
  stopStream.mockRejectedValue(new Error("Call is not in-progress"));
  const a = fakeSocket();
  const twilioWs = fakeSocket();
  forks.addListener(sid, a);
  await flush();
  forks.twilioConnected(sid, twilioWs, forkOf());
  forks.removeListener(sid, a);
  await flush();
  await flush();
  expect(stopStream).toHaveBeenCalledTimes(1);
  // Closing the socket ends the fork, so billing stops all the same.
  expect(twilioWs.close).toHaveBeenCalledWith(1000);
});

describe("the mix clock", () => {
  // A real 20 ms interval runs a little slow (about 49.5 a second on Node
  // 22, fewer under load); the tab plays exactly 50 frames a second.
  test("catches up: 1000 ms of clock with only 49 interval runs sends 50 frames", async () => {
    const a = fakeSocket();
    forks.addListener(sid, a);
    await flush();
    const tick = [...timers.setInterval.mock.calls].find(
      ([, ms]) => ms === 20,
    )[0];
    let at = 0;
    for (let i = 1; i <= 49; i++) {
      const next = Math.round((1000 * i) / 49);
      timers.advance(next - at);
      at = next;
      tick();
    }
    expect(a.send).toHaveBeenCalledTimes(50);
  });

  test("a long stall sends at most 10 frames at once, then keeps time", async () => {
    const a = fakeSocket();
    forks.addListener(sid, a);
    await flush();
    timers.advance(1000);
    timers.fire(20);
    expect(a.send).toHaveBeenCalledTimes(10);
    // The rest of the stall is skipped, not sent over the next ticks.
    timers.fire(20);
    expect(a.send).toHaveBeenCalledTimes(11);
  });

  test("the clock starts when the fork opens", async () => {
    timers.advance(5000);
    const a = fakeSocket();
    forks.addListener(sid, a);
    await flush();
    timers.fire(20);
    expect(a.send).toHaveBeenCalledTimes(1);
  });
});
