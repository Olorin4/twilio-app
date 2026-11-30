const {
  muLawToPcm,
  mixFrame,
  createMixer,
  MAX_QUEUE_FRAMES,
} = require("../../src/listen/mixer");

const frame = (byte) => Buffer.alloc(160, byte);

describe("muLawToPcm", () => {
  test("decodes 0xFF, 0x00 and 0x80", () => {
    expect(muLawToPcm(0xff)).toBe(0);
    expect(muLawToPcm(0x00)).toBe(-32124);
    expect(muLawToPcm(0x80)).toBe(32124);
  });
});

describe("mixFrame", () => {
  test("a frame and null equals the decoded frame", () => {
    const out = mixFrame(frame(0x80), null);
    expect(out.length).toBe(320);
    for (let i = 0; i < 160; i++) expect(out.readInt16LE(i * 2)).toBe(32124);
  });

  test("clamps a loud sum", () => {
    const out = mixFrame(frame(0x80), frame(0x80));
    for (let i = 0; i < 160; i++) expect(out.readInt16LE(i * 2)).toBe(32767);
    const neg = mixFrame(frame(0x00), frame(0x00));
    for (let i = 0; i < 160; i++) expect(neg.readInt16LE(i * 2)).toBe(-32768);
  });

  test("(null, null) is 320 zero bytes", () => {
    expect(mixFrame(null, null).equals(Buffer.alloc(320))).toBe(true);
  });
});

describe("createMixer", () => {
  test("keeps at most 10 frames per track, dropping the oldest", () => {
    const out = [];
    const mixer = createMixer({ onFrame: (pcm) => out.push(pcm) });
    // Frame n is filled with byte n so the first survivor is identifiable.
    for (let n = 0; n < 15; n++) mixer.push("inbound", frame(n));
    expect(MAX_QUEUE_FRAMES).toBe(10);
    expect(mixer.size("inbound")).toBe(10);
    mixer.tick();
    expect(out[0].readInt16LE(0)).toBe(muLawToPcm(5));
  });

  test("splits a 320-byte payload into two frames", () => {
    const mixer = createMixer({ onFrame() {} });
    mixer.push("outbound", Buffer.alloc(320, 0x80));
    expect(mixer.size("outbound")).toBe(2);
  });

  test("keeps a partial remainder for the next push", () => {
    const mixer = createMixer({ onFrame() {} });
    mixer.push("inbound", Buffer.alloc(100, 0x80));
    expect(mixer.size("inbound")).toBe(0);
    mixer.push("inbound", Buffer.alloc(100, 0x80));
    expect(mixer.size("inbound")).toBe(1);
  });

  test("tick with empty queues still emits a silent frame", () => {
    const out = [];
    const mixer = createMixer({ onFrame: (pcm) => out.push(pcm) });
    mixer.tick();
    expect(out).toHaveLength(1);
    expect(out[0].equals(Buffer.alloc(320))).toBe(true);
  });

  test("tick mixes one frame from each track", () => {
    const out = [];
    const mixer = createMixer({ onFrame: (pcm) => out.push(pcm) });
    mixer.push("inbound", frame(0x80));
    mixer.push("outbound", frame(0xff));
    mixer.tick();
    expect(out[0].readInt16LE(0)).toBe(32124);
    expect(mixer.size("inbound")).toBe(0);
    expect(mixer.size("outbound")).toBe(0);
  });
});
