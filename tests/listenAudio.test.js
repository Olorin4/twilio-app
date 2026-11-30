const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(path.join(__dirname, "../frontend/src/listenAudio.mjs"), "utf8")
  .replace(/export (function|const)/g, "$1");
const { pcm16ToFloat } = vm.runInNewContext(`${source}\n({ pcm16ToFloat })`);

// Builds the little-endian 16-bit buffer the server sends.
function pcm(...samples) {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return view.buffer;
}

describe("pcm16ToFloat", () => {
  test("maps 32767 to about 1, -32768 to -1 and 0 to 0", () => {
    const out = pcm16ToFloat(pcm(32767, -32768, 0));
    expect(out).toHaveLength(3);
    expect(out[0]).toBeCloseTo(1, 4);
    expect(out[1]).toBe(-1);
    expect(out[2]).toBe(0);
  });
  test("reads little-endian: bytes 0x00 0x40 are 16384, half scale", () => {
    const bytes = new Uint8Array([0x00, 0x40]).buffer;
    expect(pcm16ToFloat(bytes)[0]).toBe(0.5);
  });
  test("a 320-byte frame is 160 samples", () => {
    expect(pcm16ToFloat(new ArrayBuffer(320))).toHaveLength(160);
  });
});
