// What goes where on the picture: the grid, the known strokes, and how a voice
// is spread over the page so that losing any part of it costs a little of
// everything instead of all of something.
import { prng, shuffle, crc32, putBits, getBits, ldpcEncode, ldpcDecode } from './code.js';

/** Grids. Order is part of the written format; add new ones at the end. */
export const GRIDS = [
  { id: 0, w: 240, h: 360, name: '4 × 6 in' },
  { id: 1, w: 288, h: 360, name: '4 × 5' },
  { id: 2, w: 300, h: 420, name: '5 × 7 in' },
  { id: 3, w: 300, h: 300, name: 'Square' },
  { id: 4, w: 480, h: 600, name: '8 × 10 in' },
  { id: 5, w: 160, h: 200, name: 'Small, 4 × 5' },
  { id: 6, w: 360, h: 240, name: '6 × 4 in' },
  { id: 7, w: 200, h: 252, name: 'Medium, 4 × 5' },
];

export const FRAME_RATE = 12.5;      // code frames per second of voice
export const LAYER_BITS = 11;
export const LAYERS = 16;
/** Voice layers, most important first. `rate` is the most a group may be squeezed. */
export const GROUPS = [
  { from: 0, to: 4, rate: 0.40 },
  { from: 4, to: 8, rate: 0.52 },
  { from: 8, to: 16, rate: 0.66 },
];
const COMFORT = [0.30, 0.42, 0.58]; // rates to aim for before adding another group
const HEAD_K = 136, HEAD_N = 408, HEAD_REP = 6;
const UNIT = 32; // group sizes are counted in this many strokes

export const isPilot = (x, y) => x % 4 === 2 && y % 4 === 2;

const maps = new Map();
/** Known strokes and the order in which data strokes are used, for one grid. */
export function gridMap(id) {
  if (maps.has(id)) return maps.get(id);
  const { w, h } = GRIDS[id];
  const rnd = prng(0x51a70000 + id);
  const pilot = new Int8Array(w * h).fill(-1);
  const order = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (isPilot(x, y)) pilot[y * w + x] = rnd(2); else order.push(y * w + x);
  }
  const map = { w, h, pilot, order: shuffle(Int32Array.from(order), rnd) };
  maps.set(id, map);
  return map;
}

const msgBits = (g, frames, meta) => (GROUPS[g].to - GROUPS[g].from) * LAYER_BITS * frames + (g === 0 ? meta * 8 : 0) + 32;

/** Decide how many layers fit and how strongly to protect each. Returns null if it cannot fit at all. */
export function plan(id, frames, metaBytes) {
  const room = gridMap(id).order.length - HEAD_N * HEAD_REP;
  const K = GROUPS.map((_, g) => msgBits(g, frames, metaBytes));
  const need = (rates, n) => { let s = 0; for (let g = 0; g < n; g++) s += K[g] / rates[g]; return s; };
  const least = GROUPS.map((g) => g.rate);
  let n = 0;
  for (let k = 1; k <= GROUPS.length; k++) if (need(k === 1 ? least : COMFORT, k) <= room) n = k;
  if (!n) return null;
  if (n === 1 && need(least, 2) <= room) n = 2;
  // share whatever room is left in proportion
  const base = need(COMFORT, n) <= room ? COMFORT : least;
  let f = room / need(base, n);
  const N = GROUPS.map((_, g) => (g < n ? Math.min(65535, Math.floor((K[g] / base[g]) * f / UNIT)) : 0));
  return { groups: n, layers: GROUPS[n - 1].to, N, K, room };
}

export function maxSeconds(id, layers = 16, meta = 40) {
  const want = GROUPS.findIndex((g) => g.to === layers) + 1;
  let lo = 0, hi = 4095;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const p = plan(id, mid, meta);
    if (p && p.groups >= want) lo = mid; else hi = mid - 1;
  }
  return lo / FRAME_RATE;
}

/**
 * codes: Uint16Array(16 * frames), layer by layer. Returns one bit per cell.
 */
export function encode(id, codes, text = '') {
  const map = gridMap(id);
  const frames = codes.length / LAYERS;
  if (!Number.isInteger(frames) || frames < 1 || frames > 4095) throw new Error('bad voice length');
  let meta = new TextEncoder().encode(text);
  if (meta.length > 255) throw new Error('text too long');
  const p = plan(id, frames, meta.length);
  if (!p) throw new Error('voice too long for this picture');

  const head = [];
  putBits(head, 1, 4);              // format version
  putBits(head, frames, 12);
  putBits(head, meta.length, 8);
  for (const n of p.N) putBits(head, n, 16);
  putBits(head, 0, 16);             // room for a fourth group
  putBits(head, 0, 16);             // reserved
  putBits(head, crc32(head), 32);

  const stream = [];
  const h = ldpcEncode(Uint8Array.from(head), HEAD_N - HEAD_K);
  for (let r = 0; r < HEAD_REP; r++) for (const b of h) stream.push(b);
  for (let g = 0; g < GROUPS.length; g++) {
    if (!p.N[g]) continue;
    const bits = [];
    if (g === 0) for (const b of meta) putBits(bits, b, 8);
    for (let l = GROUPS[g].from; l < GROUPS[g].to; l++) {
      for (let t = 0; t < frames; t++) putBits(bits, codes[l * frames + t], LAYER_BITS);
    }
    putBits(bits, crc32(bits), 32);
    const c = ldpcEncode(whiten(Uint8Array.from(bits), g), p.N[g] * UNIT - bits.length);
    for (const b of c) stream.push(b);
  }
  const cells = Uint8Array.from(map.pilot, (v) => (v < 0 ? 0 : v));
  const rnd = prng(7);
  map.order.forEach((c, i) => { cells[c] = i < stream.length ? stream[i] : rnd(2); });
  return { cells, plan: p };
}

function whiten(bits, g) {
  const r = prng(0xacc0 + g);
  return bits.map((b) => b ^ r(2));
}

export function readHeader(id, llr) {
  const { order } = gridMap(id);
  const l = new Float32Array(HEAD_N);
  for (let i = 0; i < HEAD_N * HEAD_REP; i++) l[i % HEAD_N] += llr[order[i]];
  const { bits } = ldpcDecode(l, HEAD_K, 80);
  if (getBits(bits, HEAD_K - 32, 32) !== crc32(bits.subarray(0, HEAD_K - 32))) return null;
  if (getBits(bits, 0, 4) !== 1) return null;
  const N = GROUPS.map((_, g) => g).map((g) => getBits(bits, 24 + 16 * g, 16));
  return { frames: getBits(bits, 4, 12), meta: getBits(bits, 16, 8), N };
}

/** llr: one value per cell, positive for stroke 0, zero for unreadable. */
export function decode(id, llr) {
  const head = readHeader(id, llr);
  if (!head || !head.frames) return null;
  const { order } = gridMap(id);
  const codes = new Uint16Array(LAYERS * head.frames);
  let at = HEAD_N * HEAD_REP, layers = 0, text = '';
  const groups = [];
  let broken = false;
  for (let g = 0; g < GROUPS.length && head.N[g]; g++) {
    const n = head.N[g] * UNIT, K = msgBits(g, head.frames, head.meta);
    if (at + n > order.length || n <= K) return null;
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = llr[order[at + i]];
    at += n;
    if (broken) { groups.push(false); continue; }
    const r = ldpcDecode(l, K);
    const bits = whiten(r.bits, g);
    const good = getBits(bits, K - 32, 32) === crc32(bits.subarray(0, K - 32));
    groups.push(good);
    if (!good) { broken = true; continue; }
    let b = 0;
    if (g === 0) {
      const m = new Uint8Array(head.meta);
      for (let i = 0; i < head.meta; i++, b += 8) m[i] = getBits(bits, b, 8);
      text = new TextDecoder().decode(m);
    }
    for (let y = GROUPS[g].from; y < GROUPS[g].to; y++) {
      for (let t = 0; t < head.frames; t++, b += LAYER_BITS) codes[y * head.frames + t] = getBits(bits, b, LAYER_BITS);
    }
    layers = GROUPS[g].to;
  }
  return { frames: head.frames, meta: head.meta, N: head.N, seconds: head.frames / FRAME_RATE, codes, layers, text, groups };
}

/** The share of strokes misread, counting only the parts that came back whole. */
export function misread(id, llr, cells, { N, groups }) {
  const { order, pilot } = gridMap(id), end = HEAD_N * HEAD_REP + N.reduce((s, n, g) => s + (groups[g] ? n * UNIT : 0), 0);
  let wrong = 0, all = end;
  const off = (i) => (cells[i] ? llr[i] >= 0 : llr[i] <= 0);
  for (let i = 0; i < end; i++) if (off(order[i])) wrong++;
  for (let i = 0; i < pilot.length; i++) if (pilot[i] >= 0) { all++; if (off(i)) wrong++; }
  return wrong / all;
}

/** For showing off: which moment of the voice each stroke carries (-1 for the rest). */
export function cellFrames(id, frames, metaBytes, N) {
  const { order, w, h } = gridMap(id), out = new Int16Array(w * h).fill(-1);
  let at = HEAD_N * HEAD_REP;
  for (let g = 0; g < GROUPS.length && N[g]; g++) {
    const skip = g === 0 ? metaBytes * 8 : 0, n = (GROUPS[g].to - GROUPS[g].from) * frames * LAYER_BITS;
    for (let i = 0; i < n; i++) out[order[at + skip + i]] = Math.floor(i / LAYER_BITS) % frames;
    at += N[g] * UNIT;
  }
  return out;
}
