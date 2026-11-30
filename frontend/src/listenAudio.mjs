/* One frame from the listen socket: 16-bit little-endian PCM, as Float32
samples between -1 and 1 for the audio worklet. DataView with an explicit
byte order keeps this right on any platform. */
export function pcm16ToFloat(buffer) {
  const view = new DataView(buffer);
  const out = new Float32Array(Math.floor(buffer.byteLength / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}
