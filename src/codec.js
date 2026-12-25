// Values cross three borders: SQLite, JSON in the log, and JS equality. This file is the only place that knows how.

/** SQLite tells 9 from 9.0, JavaScript does not. In a column without a type the difference is kept, so a real that looks whole travels as this. */
export class Real {
  constructor(v) { this.v = v; }
  valueOf() { return this.v; }
}

const enc = (_, v) => {
  if (v instanceof Real) return { $r: v.v };
  if (v?.type === 'Buffer' && Array.isArray(v.data)) v = Uint8Array.from(v.data); // what a Buffer has already made of itself by now
  if (typeof v === 'bigint') return { $i: String(v) };
  if (v instanceof Uint8Array) return { $b: btoa(Array.from(v, (c) => String.fromCharCode(c)).join('')) };
  if (typeof v === 'number' && !Number.isFinite(v)) return { $f: String(v) };
  return v;
};
const dec = (_, v) => {
  if (v && typeof v === 'object') {
    if (typeof v.$i === 'string') return BigInt(v.$i);
    if (typeof v.$b === 'string') return Uint8Array.from(atob(v.$b), (c) => c.charCodeAt(0));
    if (typeof v.$r === 'number') return new Real(v.$r);
    if (typeof v.$f === 'string') return Number(v.$f);
  }
  return v;
};

/** JSON for people and other programs. Whole numbers that JavaScript cannot hold go as text. */
export const json = (v, space) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x instanceof Uint8Array ? `x'${Array.from(x, (b) => b.toString(16).padStart(2, '0')).join('')}'` : x), space);

/** Canonical text for a value. Two values are "the same" to Retcon when their text is the same. */
export const dump = (v) => (v === undefined ? 'null' : JSON.stringify(v, enc));
export const load = (s) => (s == null ? null : JSON.parse(s, dec));
export const same = (a, b) => a === b || dump(a) === dump(b);

/** 53-bit string hash (cyrb53). For ids and seeds, never for security. */
export function hash(str, seed = 0) {
  let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** Seeded generator (mulberry32), so an action's randomness replays exactly. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rows as columns + arrays (how they are stored) to rows as objects (how people read them). */
export const objects = ({ cols, rows }) => rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
