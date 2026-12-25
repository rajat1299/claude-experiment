// Everything heavy, off the main thread.
import * as ort from './vendor/ort.wasm.min.mjs';
import { makeVoice, RATE } from './src/voice.js';
import { encode, cellFrames, misread, GRIDS } from './src/layout.js';
import { toneMap, paint, washMap, colour } from './src/engrave.js';
import { read } from './src/read.js';
import { quieten } from './src/quiet.js';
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
    const r = res.body.getReader(), from = at;
    for (;;) { const { done, value } = await r.read(); if (done) break; out.set(value, at); at += value.length; say({ kind: 'fetch', name, at, total }); }
    if (fresh) shelf?.put(url, new Response(out.slice(from, at))).catch((e) => console.warn('not kept for next time:', e.message));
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
  async quieten({ pcm }) { await runtime(); return { pcm: await quieten(ort, await load('quiet.onnx'), pcm) }; },
  async forget() { await voice.doneListening(); },
  engrave({ id, codes, text, gray, rgb, px, wash }) {
    const { w, h } = GRIDS[id], { cells, plan } = encode(id, codes, text), ink = toneMap(gray, w, h), im = paint(cells, ink, w, h, px);
    const out = colour(im, wash && rgb ? washMap(rgb, w, h, wash) : null, w, h, px);
    return { image: new ImageData(out, im.width, im.height), layers: plan.layers, cells, move: [out.buffer] };
  },
  /** add: count this photo together with the ones before it. */
  read({ gray, width, height, add, live }) {
    const one = read({ data: gray, width, height }, { live });
    let r = one, so = {};
    if (add) {
      pile = addUp(pile, one);
      if (pile) { r = pile; so = { part: { share: pile.seen, photos: pile.photos, shade: pile.shade, w: pile.grid.w, h: pile.grid.h, all: pile.ok && pile.groups.every(Boolean) } }; }
    }
    const { ok, layers, seconds, text, codes, frames, meta, N } = r, id = r.grid?.id;
    const wrong = ok ? misread(id, r.llr, encode(id, codes, text).cells, r) : 0, whole = !!r.groups?.every(Boolean);
    return { ok, why: one.why, corners: one.corners, cellPx: one.cellPx, seen: one.seen || 0, layers, seconds, text, codes, frames, wrong, whole, id, when: ok ? cellFrames(id, frames, meta, N) : null, ...so };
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
