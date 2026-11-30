// Mixes the two forked call tracks (8 kHz µ-law, 20 ms / 160-byte frames)
// into one PCM16LE stream for a listener's browser. Pure: no I/O, no timers.
// The caller decides when to tick.

const FRAME_BYTES = 160;
// 200 ms of audio. If one track runs ahead of the other, older audio is
// dropped so a listener never drifts far behind the live call.
const MAX_QUEUE_FRAMES = 10;

// Standard G.711 µ-law decode table: bias 0x84, inverted byte.
const DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const magnitude = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  DECODE[i] = u & 0x80 ? 0x84 - magnitude : magnitude - 0x84;
}

function muLawToPcm(byte) {
  return DECODE[byte & 0xff];
}

// A missing frame (null) counts as silence.
function mixFrame(a, b) {
  const out = Buffer.alloc(FRAME_BYTES * 2);
  for (let i = 0; i < FRAME_BYTES; i++) {
    const sum = (a ? DECODE[a[i]] : 0) + (b ? DECODE[b[i]] : 0);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), i * 2);
  }
  return out;
}

function createMixer({ onFrame }) {
  const tracks = {
    inbound: { frames: [], rest: Buffer.alloc(0) },
    outbound: { frames: [], rest: Buffer.alloc(0) },
  };

  function push(track, payload) {
    const t = tracks[track];
    if (!t) throw new Error(`Unknown track: ${track}`);
    // A payload may end mid-frame; the tail waits for the next push so a
    // frame is only queued once it is complete.
    let data = Buffer.concat([t.rest, payload]);
    while (data.length >= FRAME_BYTES) {
      t.frames.push(data.subarray(0, FRAME_BYTES));
      data = data.subarray(FRAME_BYTES);
    }
    t.rest = Buffer.from(data);
    if (t.frames.length > MAX_QUEUE_FRAMES) {
      t.frames.splice(0, t.frames.length - MAX_QUEUE_FRAMES);
    }
  }

  function tick() {
    const a = tracks.inbound.frames.shift() || null;
    const b = tracks.outbound.frames.shift() || null;
    onFrame(mixFrame(a, b));
  }

  function size(track) {
    return tracks[track].frames.length;
  }

  return { push, tick, size };
}

module.exports = { muLawToPcm, mixFrame, createMixer, MAX_QUEUE_FRAMES };
