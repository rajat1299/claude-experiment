// Take a steady hum or hiss out of a recording. The network is GTCRN by Xiaobin
// Rong (MIT): it looks at 32 ms of sound at a time and says how much of each
// pitch to keep.
import { fft } from './lattice.js';
export const QUIET_RATE = 16000;
const N = 512, HOP = 256, KEEP = 0.15; // some of the original stays in: taking everything out costs more words than it saves

/** pcm: mono Float32Array at 16 kHz → the same length, quieter behind the voice. */
export async function quieten(ort, model, pcm) {
  const net = await ort.InferenceSession.create(new Uint8Array(model)), T = Math.ceil(pcm.length / HOP) + 1;
  const x = new Float32Array((T + 1) * HOP), out = new Float32Array(x.length), win = Float32Array.from({ length: N }, (_, i) => Math.sin(Math.PI * i / N));
  x.set(pcm, HOP);
  const zeros = (d) => new ort.Tensor('float32', new Float32Array(d.reduce((a, b) => a * b)), d);
  let conv_cache = zeros([2, 1, 16, 16, 33]), tra_cache = zeros([2, 3, 1, 1, 16]), inter_cache = zeros([2, 1, 33, 16]);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < N; i++) { re[i] = x[t * HOP + i] * win[i]; im[i] = 0; }
    fft(re, im, N, 0, 1);
    const mix = new Float32Array(257 * 2);
    for (let k = 0; k <= 256; k++) { mix[2 * k] = re[k]; mix[2 * k + 1] = im[k]; }
    const o = await net.run({ mix: new ort.Tensor('float32', mix, [1, 257, 1, 2]), conv_cache, tra_cache, inter_cache }), e = o.enh.data;
    conv_cache = o.conv_cache_out; tra_cache = o.tra_cache_out; inter_cache = o.inter_cache_out;
    // back again: the inverse is the forward transform of the conjugate
    for (let k = 0; k < N; k++) { const j = k <= 256 ? k : N - k, s = k <= 256 ? -1 : 1; re[k] = e[2 * j] * (1 - KEEP) + mix[2 * j] * KEEP; im[k] = s * (e[2 * j + 1] * (1 - KEEP) + mix[2 * j + 1] * KEEP); }
    fft(re, im, N, 0, 1);
    for (let i = 0; i < N; i++) out[t * HOP + i] += re[i] / N * win[i];
  }
  await net.release();
  return out.slice(HOP, HOP + pcm.length);
}
