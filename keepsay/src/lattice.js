// Find the picture without its border. Strokes repeat at a fixed pitch, which
// shows up as two sharp peaks in a patch's spectrum; the known strokes then say
// which patch of which picture this is.

/** In-place FFT, n a power of two. */
export function fft(re, im, n, at, step) {
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const p = at + i * step, q = at + j * step; let t = re[p]; re[p] = re[q]; re[q] = t; t = im[p]; im[p] = im[q]; im[q] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1;
    for (let k = 0; k < h; k++) {
      const c = Math.cos(-2 * Math.PI * k / len), s = Math.sin(-2 * Math.PI * k / len);
      for (let i = k; i < n; i += len) { const p = at + i * step, q = p + h * step, a = re[q] * c - im[q] * s, b = re[q] * s + im[q] * c; re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b; }
    }
  }
}

/** The two lattice frequencies around one point, or null. n: patch size in pixels. */
export function pitch(img, cx, cy, n = 128) {
  const { data: g, width: w, height: h } = img, x0 = Math.round(cx - n / 2), y0 = Math.round(cy - n / 2);
  if (x0 < 0 || y0 < 0 || x0 + n > w || y0 + n > h) return null;
  const re = new Float64Array(n * n), im = new Float64Array(n * n), win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / n));
  let mean = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) mean += g[(y0 + y) * w + x0 + x];
  mean /= n * n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) re[y * n + x] = (g[(y0 + y) * w + x0 + x] - mean) * win[x] * win[y];
  for (let y = 0; y < n; y++) fft(re, im, n, y * n, 1);
  for (let x = 0; x < n; x++) fft(re, im, n, x, n);
  // power against its surroundings, upper half plane
  const P = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) P[i] = re[i] * re[i] + im[i] * im[i];
  const at = (x, y) => P[((y + n) % n) * n + ((x + n) % n)];
  const peaks = [];
  for (let y = 0; y < n / 2; y++) for (let x = -n / 2; x < n / 2; x++) {
    if (!y && x <= 0) continue;
    const f = Math.hypot(x, y) / n;
    if (f < 0.07 || f > 0.66) continue;
    const v = at(x, y);
    let top = true, s = 0, c = 0;
    for (let j = -1; j <= 1 && top; j++) for (let i = -1; i <= 1; i++) if ((i || j) && at(x + i, y + j) > v) { top = false; break; }
    if (!top) continue;
    for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) if (i * i + j * j > 8) { s += at(x + i, y + j); c++; }
    peaks.push({ x, y, r: v / (s / c + 1e-9) });
  }
  peaks.sort((a, b) => b.r - a.r);
  peaks.length = Math.min(peaks.length, 14);
  let best = null;
  for (const a of peaks) for (const b of peaks) {
    if (a === b) continue;
    const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y), c = Math.abs(a.x * b.x + a.y * b.y) / (la * lb), q = Math.log(la / lb);
    if (c > 0.5 || Math.abs(q) > 0.45) continue;
    const score = Math.min(a.r, b.r) * Math.exp(-3 * c * c - 4 * q * q);
    if (!best || score > best.score) best = { a, b, score };
  }
  if (!best) return null;
  const fine = ({ x, y }) => { // Hann peaks are close to parabolic in log power
    const L = (i, j) => Math.log(at(x + i, y + j) + 1e-9), d = (l, m, r) => (l - r) / (2 * (l + r - 2 * m) || -1);
    const X = x + d(L(-1, 0), L(0, 0), L(1, 0)), Y = y + d(L(0, -1), L(0, 0), L(0, 1));
    // phase at the patch centre, at the exact frequency
    let sr = 0, si = 0;
    for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) { const p = 2 * Math.PI * (X * (u - n / 2) + Y * (v - n / 2)) / n, z = (g[(y0 + v) * w + x0 + u] - mean) * win[u] * win[v]; sr += z * Math.cos(p); si -= z * Math.sin(p); }
    return { fx: X / n, fy: Y / n, ph: Math.atan2(si, sr) };
  };
  return { n, cx: x0 + n / 2, cy: y0 + n / 2, a: fine(best.a), b: fine(best.b), score: best.score };
}
