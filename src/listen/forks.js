/* One listen fork per call, shared by everyone listening to it.

The first listener starts a Twilio Media Stream fork of the call; the last one
to leave stops it, since Twilio bills the fork for as long as it runs. The
fork's audio is mixed and sent to every listener on a steady 20 ms clock. No
I/O of its own: starting and stopping the fork are passed in, and whatever
startStream resolves to is what stopStream is given. Each fork has a nonce,
given to startStream to carry in the fork's secret, so only that fork's
socket is taken as its audio. Nothing here may throw out of a socket handler
or a timer, because an uncaught exception would take the whole app, and every
call, down. */

const crypto = require("crypto");
const { createMixer } = require("./mixer");

const OPEN = 1; // WebSocket.OPEN
const TICK_MS = 20;
// After a stall (a long GC, a busy event loop) at most this many frames go
// out at once; the rest of the stall is skipped rather than burst.
const MAX_CATCH_UP_FRAMES = 10;
// A socket that dropped without a close is found by the second missed ping,
// within about 30 s, so the fork stops (and billing with it) within a minute.
const PING_MS = 15_000;
// About 1 s of PCM. A listener with more than this still waiting to go out
// is behind: its frames are dropped, not queued, so its delay cannot grow.
const MAX_BUFFERED_BYTES = 16_000;

const codeOf = (error) => error?.code ?? "none";

function createForks({
  startStream,
  stopStream,
  setInterval = global.setInterval,
  clearInterval = global.clearInterval,
  // Monotonic milliseconds.
  now = () => performance.now(),
}) {
  const calls = new Map(); // callSid -> entry
  // callSid -> the stop request still in flight, so a new fork for the same
  // call starts only after the old one was asked to stop.
  const stopping = new Map();

  function send(entry, frame) {
    for (const socket of entry.listeners.keys()) {
      try {
        if (socket.readyState !== OPEN) continue;
        if (socket.bufferedAmount > MAX_BUFFERED_BYTES) continue;
        socket.send(frame);
      } catch {
        // A broken listener is found and removed by the ping.
      }
    }
  }

  function closeListeners(entry, code, reason) {
    for (const socket of [...entry.listeners.keys()]) {
      try {
        socket.close(code, reason);
      } catch {
        // Already gone.
      }
    }
  }

  function closeTwilio(entry) {
    try {
      entry.twilio?.close(1000);
    } catch {
      // Already gone.
    }
  }

  // Drops the call from the map first, so the close events the caller is
  // about to cause find nothing left to remove.
  function forget(callSid, entry) {
    if (calls.get(callSid) !== entry) return false;
    calls.delete(callSid);
    clearInterval(entry.tickTimer);
    clearInterval(entry.pingTimer);
    return true;
  }

  function ping(callSid, entry) {
    for (const [socket, state] of [...entry.listeners]) {
      if (!state.alive) {
        try {
          socket.terminate();
        } catch {
          // Already gone.
        }
        removeListener(callSid, socket);
        continue;
      }
      state.alive = false;
      try {
        socket.ping();
      } catch {
        // The next round terminates it.
      }
    }
  }

  function open(callSid) {
    const entry = {
      listeners: new Map(),
      twilio: null,
      fork: crypto.randomBytes(12).toString("hex"),
    };
    entry.mixer = createMixer({ onFrame: (frame) => send(entry, frame) });
    calls.set(callSid, entry);
    // Silence goes out too, so the tab's playback clock never starves. A
    // 20 ms interval fires a little late each time, and the tab plays exactly
    // 50 frames a second, so each tick sends as many frames as the clock says
    // are due, not one.
    const startedAt = now();
    let sent = 0;
    entry.tickTimer = setInterval(() => {
      try {
        const due = Math.floor((now() - startedAt) / TICK_MS) - sent;
        sent += due;
        for (let i = 0; i < Math.min(due, MAX_CATCH_UP_FRAMES); i++)
          entry.mixer.tick();
      } catch {
        console.error("Listen mix failed.");
      }
    }, TICK_MS);
    entry.pingTimer = setInterval(() => ping(callSid, entry), PING_MS);
    const previous = stopping.get(callSid) || Promise.resolve();
    entry.started = previous.then(() => startStream(callSid, entry.fork));
    entry.started.catch((error) => {
      console.error("Listen fork could not start, code:", codeOf(error));
      if (!forget(callSid, entry)) return;
      closeListeners(entry, 1011, "couldn't start listening");
    });
    return entry;
  }

  function addListener(callSid, socket) {
    const entry = calls.get(callSid) || open(callSid);
    const state = { alive: true };
    entry.listeners.set(socket, state);
    socket.on("pong", () => {
      state.alive = true;
    });
    socket.on("close", () => removeListener(callSid, socket));
  }

  // Waits for the start, so a listener who leaves while the fork is still
  // starting stops it too. A fork that never started has nothing to stop.
  // Stopping a fork whose call just ended can fail; the fork ends with the
  // call anyway. Then the socket is closed, which ends the fork too should
  // the stop request have failed.
  function stopFork(callSid, entry) {
    const stop = entry.started
      .then(
        (stream) => stopStream(callSid, stream),
        () => {},
      )
      .catch(() => console.error("Listen fork could not be stopped."))
      .finally(() => {
        closeTwilio(entry);
        if (stopping.get(callSid) === stop) stopping.delete(callSid);
      });
    stopping.set(callSid, stop);
  }

  function removeListener(callSid, socket) {
    const entry = calls.get(callSid);
    if (!entry || !entry.listeners.delete(socket)) return;
    if (entry.listeners.size) return;
    forget(callSid, entry);
    stopFork(callSid, entry);
  }

  function close(ws, ...args) {
    try {
      ws.close(...args);
    } catch {
      // Already gone.
    }
  }

  // fork is the nonce the socket's secret carried.
  function twilioConnected(callSid, ws, fork) {
    const entry = calls.get(callSid);
    // Everyone left before the fork connected; it is being stopped.
    if (!entry) return close(ws, 1000);
    // A fork of this call that is no longer the current one (stopped, or
    // being stopped) must not feed or replace the current fork's audio.
    if (fork !== entry.fork) return close(ws, 1008, "unauthorized");
    // A fork socket that connects again replaces the old one, which is
    // closed so it cannot linger.
    if (entry.twilio && entry.twilio !== ws) closeTwilio(entry);
    entry.twilio = ws;
    ws.on("message", (data) => {
      try {
        const message = JSON.parse(data.toString());
        if (message?.event !== "media") return;
        entry.mixer.push(
          message.media.track,
          Buffer.from(message.media.payload, "base64"),
        );
      } catch {
        // A malformed frame is dropped.
      }
    });
    ws.on("close", () => {
      if (entry.twilio === ws) entry.twilio = null;
    });
  }

  // The AI session is over. The fork is stopped all the same: an inbound
  // call can go on without its agent (to the softphone), and the fork would
  // bill until that call ends. On a call that really ended the stop fails,
  // which is expected and only logged.
  function callEnded(callSid) {
    const entry = calls.get(callSid);
    if (!entry || !forget(callSid, entry)) return;
    closeListeners(entry, 1000, "call ended");
    stopFork(callSid, entry);
  }

  function listeners(callSid) {
    return calls.get(callSid)?.listeners.size || 0;
  }

  return { addListener, removeListener, twilioConnected, callEnded, listeners };
}

module.exports = { createForks };
