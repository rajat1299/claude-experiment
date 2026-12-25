// Randomness, checksums and error correction. Everything here is part of the
// written format: change it and old prints stop talking.

/** mulberry32. Returns integers in [0, n). */
export function prng(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

export function shuffle(a, rnd) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** CRC-32 (IEEE) over an array of bits, zero-padded to whole bytes, most significant bit first. */
export function crc32(bits) {
  let c = 0xffffffff;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | (bits[i + k] || 0);
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function putBits(out, value, n) {
  for (let i = n - 1; i >= 0; i--) out.push(Math.floor(value / 2 ** i) & 1);
}
export function getBits(bits, at, n) {
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 2 + bits[at + i];
  return v;
}

const cache = new Map();

/**
 * Irregular repeat-accumulate code: K message bits, M checks. Each message bit
 * joins 3 checks (every fifth one joins 8); parity bits form a chain.
 */
export function makeCode(K, M) {
  const key = K + ',' + M;
  if (cache.has(key)) return cache.get(key);
  const rnd = prng(0x4b530000 ^ (K * 31 + M));
  const start = new Int32Array(K + 1);
  for (let i = 0; i < K; i++) start[i + 1] = start[i] + Math.min(M, i % 5 === 0 ? 8 : 3);
  const E = start[K];
  const sock = new Int32Array(E);
  for (let e = 0; e < E; e++) sock[e] = e % M;
  shuffle(sock, rnd);
  // a message bit must not meet the same check twice
  for (let i = 0; i < K; i++) {
    for (let e = start[i]; e < start[i + 1]; e++) {
      for (let tries = 0; tries < 50; tries++) {
        let dup = false;
        for (let f = start[i]; f < start[i + 1]; f++) if (f !== e && sock[f] === sock[e]) dup = true;
        if (!dup) break;
        const o = rnd(E);
        const t = sock[o]; sock[o] = sock[e]; sock[e] = t;
      }
    }
  }
  // rows: message neighbours of each check
  const rowStart = new Int32Array(M + 1);
  for (let e = 0; e < E; e++) rowStart[sock[e] + 1]++;
  for (let m = 0; m < M; m++) rowStart[m + 1] += rowStart[m];
  const fill = rowStart.slice(0, M);
  const col = new Int32Array(E);
  for (let i = 0; i < K; i++) for (let e = start[i]; e < start[i + 1]; e++) col[fill[sock[e]]++] = i;
  const code = { K, M, rowStart, col };
  cache.set(key, code);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return code;
}

export function ldpcEncode(msg, M) {
  const { K, rowStart, col } = makeCode(msg.length, M);
  const out = new Uint8Array(K + M);
  out.set(msg);
  let p = 0;
  for (let m = 0; m < M; m++) {
    for (let e = rowStart[m]; e < rowStart[m + 1]; e++) p ^= msg[col[e]];
    out[K + m] = p;
  }
  return out;
}

/** Layered normalised min-sum. llr > 0 means 0. Returns {bits, ok, iters}. */
export function ldpcDecode(llr, K, maxIter = 60) {
  const M = llr.length - K;
  const { rowStart, col } = makeCode(K, M);
  const L = Float32Array.from(llr);
  const E = rowStart[M];
  const R = new Float32Array(E + 2 * M);
  let maxDeg = 0;
  for (let m = 0; m < M; m++) maxDeg = Math.max(maxDeg, rowStart[m + 1] - rowStart[m]);
  const idx = new Int32Array(maxDeg + 2), slot = new Int32Array(maxDeg + 2), q = new Float32Array(maxDeg + 2);
  let iters = 0, ok = false;
  for (; iters < maxIter && !ok; iters++) {
    for (let m = 0; m < M; m++) {
      let d = 0;
      for (let e = rowStart[m]; e < rowStart[m + 1]; e++) { idx[d] = col[e]; slot[d++] = e; }
      idx[d] = K + m; slot[d++] = E + 2 * m;
      if (m) { idx[d] = K + m - 1; slot[d++] = E + 2 * m + 1; }
      let m1 = 1e9, m2 = 1e9, at = -1, sgn = 1;
      for (let k = 0; k < d; k++) {
        const v = L[idx[k]] - R[slot[k]];
        q[k] = v;
        const a = v < 0 ? -v : v;
        if (v < 0) sgn = -sgn;
        if (a < m1) { m2 = m1; m1 = a; at = k; } else if (a < m2) m2 = a;
      }
      for (let k = 0; k < d; k++) {
        let r = (k === at ? m2 : m1) * 0.8;
        if ((q[k] < 0 ? -sgn : sgn) < 0) r = -r;
        R[slot[k]] = r;
        L[idx[k]] = q[k] + r;
      }
    }
    ok = true;
    for (let m = 0; m < M && ok; m++) {
      let s = (L[K + m] < 0 ? 1 : 0) ^ (m && L[K + m - 1] < 0 ? 1 : 0);
      for (let e = rowStart[m]; e < rowStart[m + 1]; e++) if (L[col[e]] < 0) s ^= 1;
      if (s) ok = false;
    }
  }
  const bits = new Uint8Array(K);
  for (let i = 0; i < K; i++) bits[i] = L[i] < 0 ? 1 : 0;
  return { bits, ok, iters };
}
