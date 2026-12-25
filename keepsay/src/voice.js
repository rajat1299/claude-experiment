// Voice to codes and back. The two networks come from Kyutai's Mimi; this file
// does the matching against the shared code tables.
export const RATE = 24000, HOP = 1920, LAYERS = 16, SIZE = 2048, DIM = 256;

function halfToFloat(u16) {
  const table = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const s = i >> 15 ? -1 : 1, e = (i >> 10) & 31, f = i & 1023;
    table[i] = e === 0 ? s * f * 2 ** -24 : e === 31 ? NaN : s * (1 + f / 1024) * 2 ** (e - 15);
  }
  return Float32Array.from(u16, (v) => table[v]);
}

/** ort: onnxruntime. load(name) resolves to an ArrayBuffer. */
export function makeVoice(ort, load) {
  let books, energy, speak, listen;
  const tables = async () => {
    if (books) return;
    const b = halfToFloat(new Uint16Array(await load('codes.bin')));
    const e = new Float32Array(LAYERS * SIZE);
    for (let i = 0; i < e.length; i++) { let s = 0; for (let d = 0; d < DIM; d++) s += b[i * DIM + d] ** 2; e[i] = s / 2; }
    energy = e; books = b;
  };
  const opts = { graphOptimizationLevel: 'all' };
  return {
    async readyToSpeak() { await tables(); speak ||= await ort.InferenceSession.create(new Uint8Array(await load('speak.onnx')), opts); },
    async readyToListen() { await tables(); listen ||= await ort.InferenceSession.create(new Uint8Array(await load('listen.onnx')), opts); },
    /** Drop the big encoder once a voice has been captured. */
    async doneListening() { await listen?.release(); listen = null; },

    /** pcm: mono Float32Array at 24 kHz → Uint16Array(16 × frames), layer by layer. */
    async encode(pcm) {
      await this.readyToListen();
      const frames = Math.ceil(pcm.length / HOP), x = new Float32Array(frames * HOP);
      x.set(pcm);
      const out = await listen.run({ input_values: new ort.Tensor('float32', x, [1, 1, x.length]) });
      const T = out.first.dims[2], codes = new Uint16Array(LAYERS * frames), r = new Float32Array(DIM);
      for (let t = 0; t < frames; t++) {
        const at = Math.min(t, T - 1);
        for (let l = 0; l < LAYERS; l++) {
          // layer 0 describes the sounds; layers 1… describe the voice, each fixing what the last left over
          if (l < 2) { const src = (l ? out.rest : out.first).data; for (let d = 0; d < DIM; d++) r[d] = src[d * T + at]; }
          let best = Infinity, k = 0;
          for (let c = 0, p = l * SIZE * DIM; c < SIZE; c++, p += DIM) {
            let s = energy[l * SIZE + c];
            for (let d = 0; d < DIM; d += 4) s -= r[d] * books[p + d] + r[d + 1] * books[p + d + 1] + r[d + 2] * books[p + d + 2] + r[d + 3] * books[p + d + 3];
            if (s < best) { best = s; k = c; }
          }
          codes[l * frames + t] = k;
          const p = (l * SIZE + k) * DIM;
          for (let d = 0; d < DIM; d++) r[d] -= books[p + d];
        }
      }
      return codes;
    },

    /** Back to sound, using only the first `layers` layers. */
    async decode(codes, layers = LAYERS) {
      await this.readyToSpeak();
      const T = codes.length / LAYERS, first = new Float32Array(DIM * T), rest = new Float32Array(DIM * T);
      for (let l = 0; l < layers; l++) for (let t = 0; t < T; t++) {
        const p = (l * SIZE + codes[l * T + t]) * DIM, to = l ? rest : first;
        for (let d = 0; d < DIM; d++) to[d * T + t] += books[p + d];
      }
      const o = await speak.run({ first: new ort.Tensor('float32', first, [1, DIM, T]), rest: new ort.Tensor('float32', rest, [1, DIM, T]) });
      return Object.values(o)[0].data;
    },
  };
}
