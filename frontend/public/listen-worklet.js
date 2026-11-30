/* Plays the live call: frames of Float32 samples arrive on the port and are
queued in a ring buffer. Playback starts once 100 ms (800 samples at 8 kHz)
are queued, so network jitter doesn't stutter it. If more than 400 ms (3200
samples) pile up the oldest audio is dropped down to 100 ms, so the listener
doesn't drift behind the call. An empty buffer plays silence and waits for
100 ms again. */
const START_AT = 800;
const MAX_QUEUED = 3200;
const CAPACITY = 8192;

class ListenProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(CAPACITY);
    this.read = 0;
    this.queued = 0;
    this.playing = false;
    this.port.onmessage = (event) => this.push(event.data);
  }

  push(samples) {
    for (let i = 0; i < samples.length; i += 1) {
      this.ring[(this.read + this.queued) % CAPACITY] = samples[i];
      this.queued += 1;
      if (this.queued > CAPACITY) {
        // Can't happen with the trim below, but never overrun the ring.
        this.read = (this.read + 1) % CAPACITY;
        this.queued -= 1;
      }
    }
    if (this.queued > MAX_QUEUED) {
      const drop = this.queued - START_AT;
      this.read = (this.read + drop) % CAPACITY;
      this.queued = START_AT;
    }
    if (!this.playing && this.queued >= START_AT) this.playing = true;
  }

  process(inputs, outputs) {
    const channel = outputs[0][0];
    for (let i = 0; i < channel.length; i += 1) {
      if (this.playing && this.queued > 0) {
        channel[i] = this.ring[this.read];
        this.read = (this.read + 1) % CAPACITY;
        this.queued -= 1;
      } else {
        channel[i] = 0;
        this.playing = false;
      }
    }
    return true;
  }
}

registerProcessor("listen-processor", ListenProcessor);
