// Everything heavy, off the main thread.
import * as ort from './vendor/ort.wasm.min.mjs';
import { makeVoice, RATE } from './src/voice.js';
import { encode, cellFrames, GRIDS } from './src/layout.js';
import { toneMap, paint, washMap, PAD } from './src/engrave.js';
import { read } from './src/read.js';
import { addUp } from './src/pile.js';

const here = /^(blob|data):/.test(import.meta.url) ? '' : new URL('.', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

/** The one-file reader hands everything over here, so nothing needs fetching. */
let stock = null;
let manifest, pile = null, job = 0;
const say = (note) => postMessage({ job, note });

/** Fetch a model in pieces, showing real progress, and keep it for next time. */
async function load(name) {
  if (stock) return stock[name];
  manifest ||= await (await fetch(here + 'models/manifest.json')).json();
  const files = manifest[name].parts, total = manifest[name].bytes, out = new Uint8Array(total);
  const shelf = await self.caches?.open('keepsay-1').catch(() => null);
  let at = 0;
  for (const f of files) {
    const url = here + 'models/' + f;
    let res = await shelf?.match(url).catch(() => null);
    const fresh = !res;
    if (fresh) { res = await fetch(url); if (!res.ok) throw new Error('could not fetch ' + f); }
    const copy = fresh && shelf ? res.clone() : null;
    const r = res.body.getReader();
    for (;;) { const { done, value } = await r.read(); if (done) break; out.set(value, at); at += value.length; say({ kind: 'fetch', name, at, total }); }
    if (copy) shelf.put(url, copy).catch(() => {});
  }
  if (at !== total) throw new Error('the voice model arrived incomplete');
  return out.buffer;
}

let ready;
const runtime = () => (ready ||= (async () => {
  if (stock) { ort.env.wasm.wasmBinary = stock.wasm; ort.env.wasm.wasmPaths = { mjs: stock.glue }; return; }
  ort.env.wasm.wasmPaths = { mjs: here + 'vendor/ort-wasm-simd-threaded.mjs', wasm: here + 'vendor/ort-wasm-simd-threaded.wasm' };
})());
const voice = makeVoice(ort, load);

const ops = {
  stock(files) { stock = files; },
  async warm() { await runtime(); await voice.readyToSpeak(); return true; },
  async listen({ pcm }) { await runtime(); say({ kind: 'encode' }); const codes = await voice.encode(pcm); return { codes }; },
  async forget() { await voice.doneListening(); },
  engrave({ id, codes, text, gray, rgb, px, wash }) {
    const { w, h } = GRIDS[id], { cells, plan } = encode(id, codes, text), ink = toneMap(gray, w, h), im = paint(cells, ink, w, h, px);
    const tint = wash && rgb ? washMap(rgb, w, h, wash) : null, out = new Uint8ClampedArray(im.width * im.height * 4);
    const T = (x, y, k) => tint[(Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 3 + k];
    for (let y = 0, i = 0; y < im.height; y++) {
      const cy = (y + 0.5) / px - PAD, inY = cy > 0 && cy < h, fy = cy - 0.5, y0 = Math.floor(fy), v = fy - y0;
      for (let x = 0; x < im.width; x++, i++) {
        const g = im.data[i], cx = (x + 0.5) / px - PAD, o = i * 4;
        out[o + 3] = 255;
        if (tint && inY && cx > 0 && cx < w) {
          const fx = cx - 0.5, x0 = Math.floor(fx), u = fx - x0;
          for (let k = 0; k < 3; k++) out[o + k] = g / 255 * ((T(x0, y0, k) * (1 - u) + T(x0 + 1, y0, k) * u) * (1 - v) + (T(x0, y0 + 1, k) * (1 - u) + T(x0 + 1, y0 + 1, k) * u) * v);
        } else out[o] = out[o + 1] = out[o + 2] = g;
      }
    }
    return { image: new ImageData(out, im.width, im.height), layers: plan.layers, cells, move: [out.buffer] };
  },
  /** add: count this photo together with the ones before it. */
  read({ gray, width, height, add }) {
    const one = read({ data: gray, width, height });
    let r = one, so = {};
    if (add) {
      pile = addUp(pile, one);
      if (pile) { r = pile; so = { part: { share: pile.seen, photos: pile.photos, shade: pile.shade, w: pile.grid.w, h: pile.grid.h, all: pile.ok && pile.groups.every(Boolean) } }; }
    }
    const { ok, layers, seconds, text, codes, frames, meta, N } = r, id = r.grid?.id;
    let wrong = 0;
    if (ok) { const { cells } = encode(id, codes, text); for (let i = 0; i < cells.length; i++) if (cells[i] ? r.llr[i] >= 0 : r.llr[i] <= 0) wrong++; wrong /= cells.length; }
    return { ok, why: one.why, corners: one.corners, cellPx: one.cellPx, seen: one.seen || 0, layers, seconds, text, codes, frames, wrong, id, when: ok ? cellFrames(id, frames, meta, N) : null, ...so };
  },
  clear() { pile = null; },
  async speak({ codes, layers }) { await runtime(); await voice.readyToSpeak(); say({ kind: 'speak' }); return { pcm: await voice.decode(codes, layers), rate: RATE }; },
};

let line = Promise.resolve();
onmessage = ({ data }) => {
  line = line.then(async () => {
    job = data.job;
    try { const out = await ops[data.op](data.args || {}); const move = out?.move; if (move) delete out.move; postMessage({ job, out }, move || []); } catch (e) { console.error(e); postMessage({ job, error: String(e?.message || e) }); }
  });
};
