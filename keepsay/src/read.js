// Find an engraved picture in a photograph and read the lean of every stroke.
import { GRIDS, gridMap, decode } from './layout.js';
import { PAD, MARGIN } from './engrave.js';
import { pitch } from './lattice.js';

// ---------- small geometry ----------
export function homography(src, dst) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < 8; r++) if (r !== c) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...A.map((r, i) => r[8] / r[i]), 1];
}
export const apply = (H, x, y) => {
  const d = H[6] * x + H[7] * y + 1;
  return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
};
const meet = (p, q) => { // lines nx*x + ny*y = d
  const det = p.nx * q.ny - p.ny * q.nx;
  return Math.abs(det) < 1e-6 ? null : [(p.d * q.ny - p.ny * q.d) / det, (p.nx * q.d - p.d * q.nx) / det];
};

function shrink(img, max) {
  const f = Math.max(1, Math.max(img.width, img.height) / max);
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * f), y1 = Math.max(y0 + 1, Math.floor((y + 1) * f));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * f), x1 = Math.max(x0 + 1, Math.floor((x + 1) * f));
      let s = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) s += img.data[j * img.width + i];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return { data: out, width: w, height: h, f };
}

// ---------- where the strokes are ----------
/**
 * Strokes lean one of two ways, a quarter turn apart, so their edges share a
 * four-fold direction that almost nothing else in a photo has. Returns a coarse
 * map of where that texture is.
 */
export function texture(img) {
  const { data: g, width: w, height: h } = img, B = Math.max(16, Math.round(Math.max(w, h) / 72));
  const bw = Math.floor(w / B), bh = Math.floor(h / B), re = new Float64Array(bw * bh), im = new Float64Array(bw * bh), en = new Float64Array(bw * bh);
  for (let y = 1; y < bh * B - 1; y += 2) for (let x = 1; x < bw * B - 1; x++) {
    const i = y * w + x, a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], e = g[i + 1], f = g[i + w - 1], k = g[i + w], l = g[i + w + 1];
    const gx = c + 2 * e + l - a - 2 * d - f, gy = f + 2 * k + l - a - 2 * b - c;
    const r2 = gx * gx - gy * gy, i2 = 2 * gx * gy, m = gx * gx + gy * gy; // (gx+igy)^2
    if (!m) continue;
    const j = Math.floor(y / B) * bw + Math.floor(x / B);
    re[j] += (r2 * r2 - i2 * i2) / m; im[j] += 2 * r2 * i2 / m; en[j] += m;
  }
  const sorted = Float64Array.from(en).sort(), hi = sorted[Math.floor(sorted.length * 0.92)];
  // busy, evenly so, and with the two leans showing over a small neighbourhood
  const on = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const j = y * bw + x;
    if (en[j] < 0.1 * hi) continue;
    let R = 0, I = 0, E = 0;
    for (let b = Math.max(0, y - 1); b <= Math.min(bh - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(bw - 1, x + 1); a++) { const q = b * bw + a, u = 1 / (en[q] + 0.05 * hi); R += re[q] * u; I += im[q] * u; E += en[q] * u; }
    if (Math.hypot(R, I) > 0.06 * E) on[j] = 1;
  }
  // drop specks, fill pinholes
  const count = (a, x, y) => { let n = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (x + i >= 0 && y + j >= 0 && x + i < bw && y + j < bh) n += a[(y + j) * bw + x + i]; return n; };
  let cur = on;
  for (let p = 0; p < 2; p++) cur = Uint8Array.from(cur, (_, j) => (count(cur, j % bw, Math.floor(j / bw)) >= 5 ? 1 : 0));
  // keep the biggest patch
  const lab = new Int32Array(bw * bh); let bestN = 0, best = 0, n = 0;
  for (let j = 0; j < cur.length; j++) if (cur[j] && !lab[j]) {
    const st = [j]; lab[j] = ++n; let size = 0;
    while (st.length) { const c = st.pop(); size++; const x = c % bw, y = (c - x) / bw; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const X = x + a, Y = y + b, q = Y * bw + X; if (X >= 0 && Y >= 0 && X < bw && Y < bh && cur[q] && !lab[q]) { lab[q] = n; st.push(q); } } }
    if (size > bestN) { bestN = size; best = n; }
  }
  return { on: Uint8Array.from(lab, (v) => (v === best && best ? 1 : 0)), bw, bh, B, size: bestN };
}

/** Even out light and fading: ink near 0 and paper near 230 everywhere, judged where the strokes are. */
export function level(img, tex) {
  const { on, bw, bh, B } = tex, { data: g, width: w, height: h } = img;
  const lo = new Float32Array(bw * bh), hi = new Float32Array(bw * bh), hist = new Uint16Array(256);
  for (let j = 0; j < on.length; j++) if (on[j]) {
    const x0 = (j % bw) * B, y0 = Math.floor(j / bw) * B;
    hist.fill(0); let n = 0;
    for (let y = y0; y < y0 + B; y += 2) for (let x = x0; x < x0 + B; x++) { hist[g[y * w + x]]++; n++; }
    const pct = (p) => { let s = 0, v = 0; while (v < 255 && (s += hist[v]) < p * n) v++; return v; };
    lo[j] = pct(0.05); hi[j] = pct(0.95);
  }
  // average over neighbours that show strokes, spreading outward to cover the frame
  const L = new Float32Array(bw * bh).fill(-1), D = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) for (let r = 2; r < 9 && L[y * bw + x] < 0; r += 2) {
    let a = 0, b = 0, n = 0;
    for (let Y = Math.max(0, y - r); Y <= Math.min(bh - 1, y + r); Y++) for (let X = Math.max(0, x - r); X <= Math.min(bw - 1, x + r); X++) { const j = Y * bw + X; if (on[j]) { a += lo[j]; b += hi[j]; n++; } }
    if (n > 2) { L[y * bw + x] = a / n; D[y * bw + x] = Math.max(12, (b - a) / n); }
  }
  const data = new Uint8ClampedArray(g.length);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(bh - 1.001, y / B - 0.5)), Y = fy | 0, v = fy - Y;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(bw - 1.001, x / B - 0.5)), X = fx | 0, u = fx - X, j = Y * bw + X;
      if (L[j] < 0 || L[j + 1] < 0 || L[j + bw] < 0 || L[j + bw + 1] < 0) { data[y * w + x] = g[y * w + x]; continue; }
      const l = (L[j] * (1 - u) + L[j + 1] * u) * (1 - v) + (L[j + bw] * (1 - u) + L[j + bw + 1] * u) * v;
      const d = (D[j] * (1 - u) + D[j + 1] * u) * (1 - v) + (D[j + bw] * (1 - u) + D[j + bw + 1] * u) * v;
      data[y * w + x] = 25 + 185 * (g[y * w + x] - l) / d;
    }
  }
  return { data, width: w, height: h };
}

// ---------- the frame ----------
/** Straight dark-to-bright edges, strongest first. Normal points to the bright side. */
function strongLines(im, near, count = 40) {
  const { data: g, width: w, height: h } = im, diag = Math.hypot(w, h);
  const NA = 180, NR = Math.ceil(diag) * 2, acc = new Float32Array(NA * NR);
  const mags = new Float32Array(w * h), gxs = new Float32Array(w * h), gys = new Float32Array(w * h);
  const hist = new Uint32Array(1024);
  let total = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], e = g[i + 1], f = g[i + w - 1], k = g[i + w], l = g[i + w + 1];
    const gx = c + 2 * e + l - a - 2 * d - f, gy = f + 2 * k + l - a - 2 * b - c;
    gxs[i] = gx; gys[i] = gy; mags[i] = Math.hypot(gx, gy);
    if (!near[i]) { mags[i] = 0; continue; }
    hist[Math.min(1023, mags[i] | 0)]++; total++;
  }
  let keep = total * 0.2, thr = 1023;
  while (thr > 30 && keep > 0) keep -= hist[thr--];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mags[i];
    if (m < thr) continue;
    const an = Math.atan2(gys[i], gxs[i]) / (2 * Math.PI) * NA;
    for (let k = -2; k <= 2; k++) {
      const a = ((Math.round(an) + k) % NA + NA) % NA, t = a / NA * 2 * Math.PI;
      acc[a * NR + Math.round(x * Math.cos(t) + y * Math.sin(t) + diag)] += Math.min(m, 4 * thr) / (4 * thr);
    }
  }
  const out = [];
  for (let n = 0; n < count; n++) {
    let best = 0, at = -1;
    for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; at = i; }
    if (at < 0 || best < 12) break;
    const a = Math.floor(at / NR), r = at % NR, t = a / NA * 2 * Math.PI;
    out.push({ nx: Math.cos(t), ny: Math.sin(t), d: r - diag, t, v: best });
    for (let da = -3; da <= 3; da++) for (let dr = -3; dr <= 3; dr++) {
      const A = ((a + da) % NA + NA) % NA;
      if (r + dr >= 0 && r + dr < NR) acc[A * NR + r + dr] = 0;
    }
  }
  return out;
}

/** Candidate frames as outer corners in image pixels, clockwise from top-left, best first. */
export function findFrames(img, max = 6, tex = texture(img)) {
  const im = shrink(img, 900), { data: g, width: w, height: h } = im;
  const near = new Uint8Array(w * h);
  if (tex.size < 12) return [];
  { // edges only count close to the strokes
    const r = 2;
    for (let Y = 0; Y < tex.bh; Y++) for (let X = 0; X < tex.bw; X++) if (tex.on[Y * tex.bw + X]) {
      const x0 = Math.max(0, Math.floor((X - r) * tex.B / im.f)), x1 = Math.min(w, Math.ceil((X + r + 1) * tex.B / im.f)), y1 = Math.min(h, Math.ceil((Y + r + 1) * tex.B / im.f));
      for (let y = Math.max(0, Math.floor((Y - r) * tex.B / im.f)); y < y1; y++) near.fill(1, y * w + x0, y * w + x1);
    }
  }
  const lines = strongLines(im, near);
  const turn = (a, b) => { let d = b.t - a.t; while (d <= -Math.PI) d += 2 * Math.PI; while (d > Math.PI) d -= 2 * Math.PI; return d; };
  const px = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= w || y >= h ? -1 : g[y * w + x]; };
  const pairs = [];
  for (const a of lines) for (const b of lines) {
    if (a.t > b.t) continue;
    const gapA = Math.abs(Math.abs(turn(a, b)) - Math.PI);
    if (gapA < 0.5 && a.d + b.d > 0.2 * Math.min(w, h)) pairs.push([a, b]); // outward normals, so widths add
  }
  const cands = [];
  for (const [l, r] of pairs) for (const [t, b] of pairs) {
    const q = Math.abs(turn(l, t));
    if (l === t || Math.abs(q - Math.PI / 2) > 0.6 || Math.abs(Math.abs(turn(r, b)) - Math.PI / 2) > 0.6) continue;
    if (turn(l, t) < 0) continue; // count each quad once
    const c = [meet(l, t), meet(t, r), meet(r, b), meet(b, l)];
    if (c.some((p) => !p || p[0] < -0.2 * w || p[1] < -0.2 * h || p[0] > 1.2 * w || p[1] > 1.2 * h)) continue;
    let area = 0;
    for (let i = 0; i < 4; i++) { const p = c[i], n = c[(i + 1) % 4]; area += p[0] * n[1] - n[0] * p[1]; }
    area = Math.abs(area) / 2;
    if (area < 0.04 * w * h) continue;
    // a dark ring, two cells thick, with white both outside and inside it
    const cx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, cy = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
    let good = 0, all = 0;
    const side = Math.sqrt(area), cell = side / 330;
    for (let i = 0; i < 4; i++) {
      const p = c[i], n = c[(i + 1) % 4], len = Math.hypot(n[0] - p[0], n[1] - p[1]);
      let ox = (n[1] - p[1]) / len, oy = -(n[0] - p[0]) / len;
      if (ox * (cx - p[0]) + oy * (cy - p[1]) > 0) { ox = -ox; oy = -oy; }
      for (let s = 0.03; s < 1; s += 0.02) {
        const x = p[0] + s * (n[0] - p[0]), y = p[1] + s * (n[1] - p[1]);
        let dark = 1e9, light = -1;
        for (let k = 0; k <= 4.5; k += 0.5) { const v = px(x - ox * k * Math.max(1, cell / 2), y - oy * k * Math.max(1, cell / 2)); if (v >= 0) dark = Math.min(dark, v); }
        for (let k = 1.5; k <= 5; k += 0.5) light = Math.max(light, px(x + ox * k * Math.max(1, cell), y + oy * k * Math.max(1, cell)));
        all++;
        if (light > 0 && dark < 0.62 * light) good++;
      }
    }
    // strokes should fill it and not spill out
    let inside = 0, both = 0;
    const sgn = Math.sign((c[1][0] - c[0][0]) * (cy - c[0][1]) - (c[1][1] - c[0][1]) * (cx - c[0][0]));
    for (let Y = 0; Y < tex.bh; Y++) for (let X = 0; X < tex.bw; X++) {
      const x = (X + 0.5) * tex.B / im.f, y = (Y + 0.5) * tex.B / im.f;
      let ins = true;
      for (let i = 0; i < 4 && ins; i++) { const p = c[i], n = c[(i + 1) % 4]; if (sgn * ((n[0] - p[0]) * (y - p[1]) - (n[1] - p[1]) * (x - p[0])) < 0) ins = false; }
      if (ins) { inside++; both += tex.on[Y * tex.bw + X]; }
    }
    const iou = both / Math.max(1, inside + tex.size - both);
    const score = good / all + 1.5 * iou;
    if (good / all > 0.3 && iou > 0.25) cands.push({ corners: c, score: score + 0.0004 * Math.min(l.v + r.v + t.v + b.v, 400) });
  }
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) {
    // clockwise in image coordinates (y down)
    let q = c.corners, area = 0;
    for (let i = 0; i < 4; i++) { const p = q[i], n = q[(i + 1) % 4]; area += p[0] * n[1] - n[0] * p[1]; }
    if (area < 0) q = [q[0], q[3], q[2], q[1]];
    let s = 0; // start from the corner nearest top-left
    for (let i = 1; i < 4; i++) if (q[i][0] + q[i][1] < q[s][0] + q[s][1]) s = i;
    q = [0, 1, 2, 3].map((i) => q[(s + i) % 4]);
    if (out.some((o) => o.small.every((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]) < 6))) continue;
    out.push({ small: q, corners: q.map(([x, y]) => [(x + 0.5) * im.f - 0.5, (y + 0.5) * im.f - 0.5]), score: c.score });
    if (out.length >= max) break;
  }
  return out;
}

function bilinear(img, x, y) {
  const { data, width: w, height: h } = img;
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return -1;
  const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, i = iy * w + ix;
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + w] * (1 - fx) + data[i + w + 1] * fx) * fy;
}

/**
 * Follow each side of the frame at full resolution. Paper bends, so a side is a
 * cubic, not a line. Returns corners plus how far each side bows.
 */
function traceSides(img, q) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const sides = q.map((p, i) => {
    const n = q[(i + 1) % 4], len = Math.hypot(n[0] - p[0], n[1] - p[1]), dx = (n[0] - p[0]) / len, dy = (n[1] - p[1]) / len;
    let ox = dy, oy = -dx;
    if (ox * (cx - p[0]) + oy * (cy - p[1]) > 0) { ox = -ox; oy = -oy; }
    const R = Math.round(Math.max(10, len / 22)), N = 90, S = 2 * R + 1;
    const E = new Float32Array(N * S), cost = new Float32Array(N * S), from = new Int16Array(N * S);
    for (let j = 0; j < N; j++) {
      const at = (0.015 + 0.97 * j / (N - 1)) * len, x = p[0] + at * dx, y = p[1] + at * dy;
      for (let k = 0; k < S; k++) {
        const o = k - R, v = (d) => bilinear(img, x + ox * (o + d), y + oy * (o + d));
        const a = v(1.5), b = v(3), c = v(-1.5), d = v(-3);
        E[j * S + k] = a < 0 || c < 0 || b < 0 || d < 0 ? 0 : Math.min(120, Math.max(0, Math.min(a, b) - Math.max(c, d))) / 120;
      }
    }
    for (let j = 0; j < N; j++) for (let k = 0; k < S; k++) {
      let best = 0, f = k;
      if (j) { best = 1e9; for (let t = Math.max(0, k - 5); t <= Math.min(S - 1, k + 5); t++) { const c = cost[(j - 1) * S + t] + 0.04 * Math.abs(t - k); if (c < best) { best = c; f = t; } } }
      cost[j * S + k] = best + 1 - E[j * S + k]; from[j * S + k] = f;
    }
    let k = 0;
    for (let t = 1; t < S; t++) if (cost[(N - 1) * S + t] < cost[(N - 1) * S + k]) k = t;
    const pts = [];
    for (let j = N - 1; j >= 0; j--) {
      const e = E[j * S + k];
      if (e > 0.2) {
        const l = k ? E[j * S + k - 1] : 0, r = k < S - 1 ? E[j * S + k + 1] : 0, bend = l + r - 2 * e;
        pts.push([(0.015 + 0.97 * j / (N - 1)) * 2 - 1, k - R + (bend < -1e-6 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * bend))) : 0), e]);
      }
      k = from[j * S + k];
    }
    const seen = new Set(pts.map((v) => Math.floor((v[0] + 1) * 5))).size; // tenths of the side that show an edge
    const deg = seen >= 8 ? 3 : seen >= 6 ? 2 : 1;
    let c = [0, 0, 0, 0];
    for (let it = 0; it < 15 && pts.length > 10; it++) {
      const A = Array.from({ length: deg + 1 }, () => new Float64Array(deg + 2));
      for (const [s, v, e] of pts) {
        const r = v - (c[0] + s * (c[1] + s * (c[2] + s * c[3])));
        const w = it ? e / (1 + (r / (it < 5 ? 8 : 1.5)) ** 2) : e, pw = [1, s, s * s, s * s * s];
        for (let a = 0; a <= deg; a++) { for (let b = 0; b <= deg; b++) A[a][b] += w * pw[a] * pw[b]; A[a][deg + 1] += w * pw[a] * v; }
      }
      for (let a = 0; a <= deg; a++) {
        A[a][a] += 1e-6;
        for (let r = 0; r <= deg; r++) if (r !== a) { const f = A[r][a] / A[a][a]; for (let b = a; b <= deg + 1; b++) A[r][b] -= f * A[a][b]; }
      }
      c = [0, 1, 2, 3].map((a) => (a <= deg ? A[a][deg + 1] / A[a][a] : 0));
    }
    const off = (s) => { const t = Math.max(-1.06, Math.min(1.06, s)); return c[0] + t * (c[1] + t * (c[2] + t * c[3])); };
    // how far a point must move, along the normal, to sit on this side
    const miss = (x, y) => off((((x - p[0]) * dx + (y - p[1]) * dy) / len) * 2 - 1) - ((x - p[0]) * ox + (y - p[1]) * oy);
    return { ox, oy, miss };
  });
  const corners = q.map((p, i) => {
    let [x, y] = p;
    for (let it = 0; it < 30; it++) for (const s of [sides[(i + 3) % 4], sides[i]]) { const m = s.miss(x, y); x += s.ox * m; y += s.oy * m; }
    return Math.hypot(x - p[0], y - p[1]) < 0.12 * Math.hypot(p[0] - cx, p[1] - cy) ? [x, y] : p;
  });
  return { corners, sides };
}

/** Page position to photo position: a flat view plus the bow of each side, blended across. */
function makeMap(H, sides, w, h) {
  const W = w + 2 * (PAD - MARGIN), Hh = h + 2 * (PAD - MARGIN), N = 64;
  const curve = (s, f) => Array.from({ length: N + 1 }, (_, i) => { const [x, y] = f(i / N), m = s.miss(x, y); return [s.ox * m, s.oy * m]; });
  const [t, r, b, l] = [
    curve(sides[0], (u) => apply(H, u * W, 0)), curve(sides[1], (v) => apply(H, W, v * Hh)),
    curve(sides[2], (u) => apply(H, u * W, Hh)), curve(sides[3], (v) => apply(H, 0, v * Hh))];
  const at = (c, u, k) => { const x = Math.max(0, Math.min(N - 1e-6, u * N)), i = x | 0; return c[i][k] + (c[i + 1][k] - c[i][k]) * (x - i); };
  // the same bows, looked up at sixteenths of a cell
  const fine = (n, a, b) => { const o = Array.from({ length: n * 16 + 1 }, (_, i) => { const p = i / (n * 16); return Float32Array.of(at(a, p, 0), at(a, p, 1), at(b, p, 0), at(b, p, 1)); }); return (c) => o[Math.max(0, Math.min(n * 16, Math.round(c * 16)))]; };
  let rows, colsF;
  return { H, rowAt: (cy) => (rows ||= fine(Hh, l, r))(cy), colAt: (cx) => (colsF ||= fine(W, t, b))(cx), row: (cy) => { const v = cy / Hh; return { v, l0: at(l, v, 0), l1: at(l, v, 1), r0: at(r, v, 0), r1: at(r, v, 1) }; }, col: (cx) => { const u = cx / W; return { u, t0: at(t, u, 0), t1: at(t, u, 1), b0: at(b, u, 0), b1: at(b, u, 1) }; } };
}

// ---------- the strokes ----------
/** Flatten the picture and measure stroke lean everywhere. */
/** x0, y0: first stroke cell of the patch to flatten. */
function flatten(img, map, w, h, k, x0 = 0, y0 = 0, warp = null) {
  const H = map.H, pad = 3, W = (w + 2 * pad) * k, Hh = (h + 2 * pad) * k;
  const r = new Float32Array(W * Hh);
  if (warp) {
    // the bend is gentle: work it out once per cell and run straight lines between
    const o = PAD - MARGIN, line = new Float32Array(2), nx = w + 2 * pad + 1, net = new Float32Array(nx * (h + 2 * pad + 1) * 2);
    for (let y = 0, i = 0; y <= h + 2 * pad; y++) for (let x = 0; x < nx; x++) { warp(x - pad, y - pad, line); net[i++] = line[0]; net[i++] = line[1]; }
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const qx = (x + 0.5) / k, qy = (y + 0.5) / k, ix = qx | 0, iy = qy | 0, fx = qx - ix, fy = qy - iy, i = (iy * nx + ix) * 2, j = i + nx * 2;
      const wx = (net[i] * (1 - fx) + net[i + 2] * fx) * (1 - fy) + (net[j] * (1 - fx) + net[j + 2] * fx) * fy, wy = (net[i + 1] * (1 - fx) + net[i + 3] * fx) * (1 - fy) + (net[j + 1] * (1 - fx) + net[j + 3] * fx) * fy;
      const cx = qx - pad + wx + o, cy = qy - pad + wy + o, R = map.rowAt(cy), C = map.colAt(cx), d = H[6] * cx + H[7] * cy + 1, u = cx / (w + 2 * o), v = cy / (h + 2 * o);
      r[y * W + x] = bilinear(img, (H[0] * cx + H[1] * cy + H[2]) / d + (1 - v) * C[0] + v * C[2] + (1 - u) * R[0] + u * R[2], (H[3] * cx + H[4] * cy + H[5]) / d + (1 - v) * C[1] + v * C[3] + (1 - u) * R[1] + u * R[3]);
    }
  } else {
    const cols = Array.from({ length: W }, (_, x) => { const cx = (x + 0.5) / k - pad + PAD - MARGIN + x0; return { cx, ...map.col(cx) }; });
    const cx = Float64Array.from(cols, (c) => c.cx), [U, T0, T1, B0, B1] = ['u', 't0', 't1', 'b0', 'b1'].map((n) => Float64Array.from(cols, (c) => c[n]));
    const { data, width: iw, height: ih } = img;
    for (let y = 0; y < Hh; y++) {
      const cy = (y + 0.5) / k - pad + PAD - MARGIN + y0, { v, l0, l1, r0, r1 } = map.row(cy);
      const hx = H[1] * cy + H[2], hy = H[4] * cy + H[5], hd = H[7] * cy + 1;
      for (let x = 0, i = y * W; x < W; x++, i++) {
        const c = cx[x], u = U[x], d = 1 / (H[6] * c + hd);
        const px = (H[0] * c + hx) * d + (1 - v) * T0[x] + v * B0[x] + (1 - u) * l0 + u * r0, py = (H[3] * c + hy) * d + (1 - v) * T1[x] + v * B1[x] + (1 - u) * l1 + u * r1;
        if (!(px >= 0 && py >= 0 && px < iw - 1 && py < ih - 1)) { r[i] = -1; continue; }
        const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy, j = iy * iw + ix;
        r[i] = (data[j] * (1 - fx) + data[j + 1] * fx) * (1 - fy) + (data[j + iw] * (1 - fx) + data[j + iw + 1] * fx) * fy;
      }
    }
  }
  // only bother with the part the photo shows
  let xa = W, xb = -1, ya = Hh, yb = -1;
  for (let y = 0; y < Hh; y++) { let a = y * W, b = a + W - 1; while (a <= b && r[a] < 0) a++; if (a > b) continue; while (r[b] < 0) b--; xa = Math.min(xa, a - y * W); xb = Math.max(xb, b - y * W); ya = Math.min(ya, y); yb = y; }
  const P = new Float32Array(W * Hh), G = new Float32Array(W * Hh);
  for (let y = Math.max(1, ya); y < Math.min(Hh - 1, yb); y++) for (let x = Math.max(1, xa), i = y * W + x; x < Math.min(W - 1, xb); x++, i++) {
    const a = r[i - W - 1], c = r[i - W + 1], f = r[i + W - 1], l = r[i + W + 1];
    if (r[i] < 0 || a < 0 || l < 0 || c < 0 || f < 0) continue;
    const gx = c + 2 * r[i + 1] + l - a - 2 * r[i - 1] - f, gy = f + 2 * r[i + W] + l - a - 2 * r[i - W] - c;
    P[i] = gx * gy; G[i] = (gx * gx + gy * gy) / 2;
  }
  // a soft window about one cell wide
  const R = Math.floor(k / 2), win = Float32Array.from({ length: 2 * R + 1 }, (_, i) => Math.cos(((i - R) / (R + 0.8)) * Math.PI / 2) ** 2);
  const sw = win.reduce((p, c) => p + c, 0), t = new Float32Array(W * Hh);
  for (let i = 0; i <= 2 * R; i++) win[i] /= sw;
  const smooth = (a) => {
    t.fill(0);
    for (let y = ya; y <= yb; y++) for (let i = -R; i <= R; i++) { const q = win[i + R]; for (let p = y * W + Math.max(R, xa), e = y * W + Math.min(W - R, xb + 1); p < e; p++) t[p] += q * a[p + i]; }
    a.fill(0);
    for (let y = Math.max(R, ya); y < Math.min(Hh - R, yb + 1); y++) for (let i = -R; i <= R; i++) { const q = win[i + R], o = i * W; for (let p = y * W + xa, e = y * W + xb + 1; p < e; p++) a[p] += q * t[p + o]; }
  };
  smooth(P); smooth(G);
  const sample = [];
  for (let i = 0; i < G.length; i += 97) if (G[i] > 0) sample.push(G[i]);
  sample.sort((a, b) => a - b);
  const eps = 0.08 * (sample[sample.length >> 1] || 1) + 1;
  for (let i = 0; i < P.length; i++) P[i] /= G[i] + eps;
  return { m: P, r, W, H: Hh, k, pad, box: [xa, ya, xb + 1, yb + 1] };
}

const STEP = 12, HALF = 13; // block spacing and window, in cells

/** Follow bends in the paper block by block, starting where the fit is best. */
function track(F, w, h, known) {
  const { m, W, H, k, pad } = F;
  const nx = Math.ceil(w / STEP), ny = Math.ceil(h / STEP);
  const val = (cx, cy, dx, dy) => {
    const x = (cx + pad) * k + (k >> 1) + dx, y = (cy + pad) * k + (k >> 1) + dy;
    return x < 0 || y < 0 || x >= W || y >= H ? 0 : m[y * W + x];
  };
  const score = (bx, by, dx, dy) => {
    const X = bx * STEP + (STEP >> 1), Y = by * STEP + (STEP >> 1);
    const x0 = Math.max(0, X - HALF), x1 = Math.min(w - 1, X + HALF), y0 = Math.max(0, Y - HALF), y1 = Math.min(h - 1, Y + HALF);
    let A = 0, n = 0, P = 0, c = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0 + ((y ^ x0) & 1); x <= x1; x += 2) { A += Math.abs(val(x, y, dx, dy)); n++; }
    for (let y = y0 + ((6 - (y0 & 3)) & 3); y <= y1; y += 4) for (let x = x0 + ((6 - (x0 & 3)) & 3); x <= x1; x += 4) { P += val(x, y, dx, dy) * known[y * w + x]; c++; }
    return { s: A / n + 2 * P / c, p: P / c };
  };
  const best = (bx, by, px, py, R) => {
    let b = { s: -9, p: 0, dx: px, dy: py };
    const try1 = (dx, dy) => { const r = score(bx, by, dx, dy); if (r.s > b.s) b = { ...r, dx, dy }; };
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) try1(px + dx, py + dy);
    const { dx, dy } = b;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (i || j) try1(dx + i, dy + j);
    return b;
  };
  const N = nx * ny, B = new Array(N).fill(null);
  const heap = [];
  // seeds: a sparse set of blocks searched widely around "no bend"
  for (let by = 0; by < ny; by += 3) for (let bx = 0; bx < nx; bx += 3) {
    const e = Math.min(bx, by, nx - 1 - bx, ny - 1 - by) === 0 ? 1 : 0;
    const b = best(bx, by, 0, 0, Math.round(k * (e ? 1.3 : 1)));
    if (b.p > 0.25) heap.push({ bx, by, ...b });
  }
  heap.sort((a, b) => a.p - b.p);
  if (!heap.length) return null;
  const guess = (bx, by) => {
    let s = 0, dx = 0, dy = 0;
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = bx + i, y = by + j;
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const n = B[y * nx + x];
      if (!n) continue;
      const x2 = x + i, y2 = y + j, f = x2 >= 0 && y2 >= 0 && x2 < nx && y2 < ny ? B[y2 * nx + x2] : null;
      const g = f && f.p > 0.2 ? 0.8 : 0, wt = Math.max(0.02, n.p) ** 2;
      dx += wt * (n.dx + (f ? g * (n.dx - f.dx) : 0)); dy += wt * (n.dy + (f ? g * (n.dy - f.dy) : 0)); s += wt;
    }
    return [Math.round(dx / s), Math.round(dy / s)];
  };
  let first = true;
  while (heap.length) {
    const c = heap.pop(), i = c.by * nx + c.bx;
    if (B[i]) continue;
    if (first || c.from) B[i] = c;
    else continue; // other seeds only matter if nothing reaches them
    first = false;
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = c.bx + a, y = c.by + b;
      if (x < 0 || y < 0 || x >= nx || y >= ny || B[y * nx + x]) continue;
      const [gx, gy] = guess(x, y);
      let r = best(x, y, gx, gy, Math.round(k * 0.5));
      if (r.p < 0.2) r = { ...score(x, y, gx, gy), dx: gx, dy: gy }; // lost here: carry the neighbours' bend across
      let at = heap.length;
      const item = { bx: x, by: y, from: true, ...r };
      while (at > 0 && heap[at - 1].p > item.p) at--;
      heap.splice(at, 0, item);
    }
  }
  return { B, nx, ny };
}

/** Blocks whose place can be believed: they match the known strokes and agree with their neighbours. */
function solid({ B, nx, ny }, k) {
  const top = B.map((b) => b.p).sort((a, b) => b - a)[Math.floor(B.length * 0.03)], good = B.map((b) => b.p > Math.max(0.2, 0.45 * top));
  return good.map((g, i) => {
    if (!g) return false;
    const x = i % nx, y = (i / nx) | 0; let n = 0;
    for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) { const X = x + a, Y = y + c, j = Y * nx + X; if (X >= 0 && Y >= 0 && X < nx && Y < ny && good[j] && Math.abs(B[j].dx - B[i].dx) + Math.abs(B[j].dy - B[i].dy) < 0.7 * k) n++; }
    return n >= 3 || (n >= 2 && (!x || !y || x === nx - 1 || y === ny - 1));
  });
}

/** Smooth the tracked shifts into a gentle warp, in cells, on top of an earlier one. */
function toWarp(F, T, before) {
  const { B, nx, ny } = T, ok = solid(T, F.k), sx = new Float32Array(nx * ny), sy = new Float32Array(nx * ny);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    // a plane through the trustworthy neighbours, so slopes carry through
    let S = 0, X = 0, Y = 0, XX = 0, YY = 0, XY = 0, U = 0, V = 0, XU = 0, YU = 0, XV = 0, YV = 0;
    for (let r = 2; r <= 8; r += 3) {
      S = X = Y = XX = YY = XY = U = V = XU = YU = XV = YV = 0;
      for (let j = Math.max(0, y - r); j <= Math.min(ny - 1, y + r); j++) for (let i = Math.max(0, x - r); i <= Math.min(nx - 1, x + r); i++) {
        const b = B[j * nx + i], p = ok[j * nx + i] ? Math.max(0, b.p - 0.15) : 0;
        if (!p) continue;
        const a = i - x, c = j - y, w = p * p * Math.exp(-(a * a + c * c) / (r * r * 0.4));
        S += w; X += w * a; Y += w * c; XX += w * a * a; YY += w * c * c; XY += w * a * c;
        U += w * b.dx; V += w * b.dy; XU += w * a * b.dx; YU += w * c * b.dx; XV += w * a * b.dy; YV += w * c * b.dy;
      }
      if (S > 0.15) break;
    }
    const q = 0.02 * S + 1e-9, a = XX + q, d = YY + q;
    // solve for the value at the centre
    const det = S * (a * d - XY * XY) - X * (X * d - XY * Y) + Y * (X * XY - a * Y);
    const f = (u, xu, yu) => (Math.abs(det) < 1e-12 ? 0 : (u * (a * d - XY * XY) - X * (xu * d - XY * yu) + Y * (xu * XY - a * yu)) / det);
    sx[y * nx + x] = f(U, XU, YU) / F.k; sy[y * nx + x] = f(V, XV, YV) / F.k;
  }
  return (cx, cy, out) => {
    const fx = (cx - STEP / 2) / STEP, fy = (cy - STEP / 2) / STEP, x = Math.max(0, Math.min(nx - 2, Math.floor(fx))), y = Math.max(0, Math.min(ny - 2, Math.floor(fy)));
    const u = Math.max(-0.7, Math.min(1.7, fx - x)), v = Math.max(-0.7, Math.min(1.7, fy - y)), i = y * nx + x;
    const g = (a) => (a[i] * (1 - u) + a[i + 1] * u) * (1 - v) + (a[i + nx] * (1 - u) + a[i + nx + 1] * u) * v;
    const dx = g(sx), dy = g(sy);
    if (before) { before(cx + dx, cy + dy, out); out[0] += dx; out[1] += dy; } else { out[0] = dx; out[1] = dy; }
  };
}

/** One reliability-weighted value per cell, ready for error correction. */
function collect(F, T, w, h, known) {
  const { m, W, H, k, pad } = F, { B, nx, ny } = T;
  const raw = new Float32Array(w * h);
  const field = (cx, cy) => {
    const fx = Math.min(nx - 1, Math.max(0, (cx + 0.5 - STEP / 2) / STEP)), fy = Math.min(ny - 1, Math.max(0, (cy + 0.5 - STEP / 2) / STEP));
    const x = Math.min(nx - 2, fx | 0), y = Math.min(ny - 2, fy | 0), u = fx - x, v = fy - y;
    const a = B[y * nx + x], b = B[y * nx + x + 1], c = B[(y + 1) * nx + x], d = B[(y + 1) * nx + x + 1];
    return [(a.dx * (1 - u) + b.dx * u) * (1 - v) + (c.dx * (1 - u) + d.dx * u) * v, (a.dy * (1 - u) + b.dy * u) * (1 - v) + (c.dy * (1 - u) + d.dy * u) * v];
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [dx, dy] = field(x, y);
    const X = (x + pad) * k + (k >> 1) + dx, Y = (y + pad) * k + (k >> 1) + dy, ix = Math.floor(X), iy = Math.floor(Y);
    if (ix < 0 || iy < 0 || ix >= W - 1 || iy >= H - 1) continue;
    const u = X - ix, v = Y - iy, i = iy * W + ix;
    raw[y * w + x] = (m[i] * (1 - u) + m[i + 1] * u) * (1 - v) + (m[i + W] * (1 - u) + m[i + W + 1] * u) * v;
  }
  return { ...weigh(raw, w, h, known), field };
}

/**
 * Learn, from the known strokes of this very photo, how a stroke and its neighbours
 * look through its blur and shake, and undo it: a least-squares equaliser.
 */
function equalise(F, field, w, h, known, first) {
  const { r, W, H, k, pad } = F, R = 7, D = 2 * R + 1, N = D * D + 1, step = k / 3; // a third of a cell apart, 2.3 cells each way
  const grab = (x, y, out) => {
    const [dx, dy] = field(x, y), X = (x + pad + 0.5) * k - 0.5 + dx, Y = (y + pad + 0.5) * k - 0.5 + dy;
    let s = 0, ss = 0, n = 0;
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++, n++) {
      const u = X + i * step, v = Y + j * step, ix = Math.floor(u), iy = Math.floor(v);
      let z = 0;
      if (ix >= 0 && iy >= 0 && ix < W - 1 && iy < H - 1) { const a = u - ix, b = v - iy, q = iy * W + ix; if (r[q] < 0 || r[q + W + 1] < 0) return false; z = (r[q] * (1 - a) + r[q + 1] * a) * (1 - b) + (r[q + W] * (1 - a) + r[q + W + 1] * a) * b; } else return false;
      out[n] = z; s += z; ss += z * z;
    }
    const m = s / n, d = 1 / Math.sqrt(ss / n - m * m + 4);
    for (let i = 0; i < n; i++) out[i] = (out[i] - m) * d;
    out[n] = 1;
    return true;
  };
  // two halves, so each known stroke is judged by a filter that never saw it
  const A = [0, 1].map(() => new Float64Array(N * N)), B = [0, 1].map(() => new Float64Array(N)), v = new Float32Array(N), count = [0, 0];
  const half = (x, y) => ((x >> 4) + (y >> 4)) & 1;
  for (let y = 2; y < h; y += 4) for (let x = 2; x < w; x += 4) {
    if (first.trust[(y >> 2) * first.tw + (x >> 2)] < 0.3 || !grab(x, y, v)) continue;
    const g = half(x, y), a = A[g], b = B[g], t = known[y * w + x]; count[g]++;
    for (let i = 0; i < N; i++) { const q = v[i]; b[i] += q * t; for (let j = i, o = i * N; j < N; j++) a[o + j] += q * v[j]; }
  }
  if (count[0] < 150 || count[1] < 150) return null;
  const solve = (a, b, n) => { // Cholesky with a little ridge
    const L = Float64Array.from(a), x = Float64Array.from(b), ridge = 0.03 * n;
    for (let i = 0; i < N; i++) L[i * N + i] += ridge;
    for (let i = 0; i < N; i++) for (let j = i; j < N; j++) { let s = L[i * N + j]; for (let q = 0; q < i; q++) s -= L[q * N + i] * L[q * N + j]; L[i * N + j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / L[i * N + i]; }
    for (let i = 0; i < N; i++) { for (let q = 0; q < i; q++) x[i] -= L[q * N + i] * x[q]; x[i] /= L[i * N + i]; }
    for (let i = N - 1; i >= 0; i--) { for (let q = i + 1; q < N; q++) x[i] -= L[i * N + q] * x[q]; x[i] /= L[i * N + i]; }
    return Float32Array.from(x);
  };
  const f = [solve(A[0], B[0], count[0]), solve(A[1], B[1], count[1])], raw = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (first.trust[(y >> 2) * first.tw + (x >> 2)] <= 0 || !grab(x, y, v)) continue;
    const c = f[1 - half(x, y)]; let s = 0;
    for (let i = 0; i < N; i++) s += c[i] * v[i];
    raw[y * w + x] = s;
  }
  return weigh(raw, w, h, known);
}

/** Turn raw lean into evidence, by how well it agrees with the known strokes nearby. */
function weigh(raw, w, h, known) {
  const llr = new Float32Array(w * h);
  // how far can strokes be trusted around here? ask the known ones
  const gw = Math.ceil(w / 4), gh = Math.ceil(h / 4), R = 4;
  const trust = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    let s = 0, ss = 0, n = 0;
    for (let j = Math.max(0, gy - R); j <= Math.min(gh - 1, gy + R); j++) for (let i = Math.max(0, gx - R); i <= Math.min(gw - 1, gx + R); i++) {
      const x = i * 4 + 2, y = j * 4 + 2;
      if (x >= w || y >= h) continue;
      const v = raw[y * w + x] * known[y * w + x], wt = 1 / (1 + (i - gx) ** 2 + (j - gy) ** 2);
      s += wt * v; ss += wt * v * v; n += wt;
    }
    const mean = s / n, vari = Math.max(0.02, ss / n - mean * mean);
    trust[gy * gw + gx] = mean < 0.08 ? 0 : Math.min(12, 2 * mean / vari);
  }
  let seen = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = trust[(y >> 2) * gw + (x >> 2)];
    if (t > 1) seen++;
    llr[y * w + x] = -t * raw[y * w + x];
  }
  let worth = 0;
  for (let y = 2; y < h; y += 4) for (let x = 2; x < w; x += 4) { const z = raw[y * w + x] * known[y * w + x] * trust[(y >> 2) * gw + (x >> 2)]; worth += 1 - Math.log2(1 + Math.exp(-Math.max(-30, z))); }
  return { llr, raw, trust, tw: gw, th: gh, seen: seen / (w * h), worth: worth / (gw * gh) };
}

/** Which grid is this and which way up? Tries each, looking for the known strokes. */
function identify(img, { corners, sides }) {
  const len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const off = 2 * (PAD - MARGIN), k = 6, S = 24, REACH = 13;
  let tries = [];
  // how far apart the strokes are, somewhere inside: that alone rules out most sizes and turns, and most false borders
  const inside = homography([[0, 0], [1, 0], [1, 1], [0, 1]], corners);
  let beat = null;
  for (const n of [128, 256]) { for (const [u, v] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.7], [0.7, 0.3], [0.3, 0.7]]) { const p = inside && pitch(img, ...apply(inside, u, v), n); if (p && p.score > (beat?.score || 12)) beat = p; if (beat?.score > 40) break; } if (beat) break; }
  if (!beat) return null;
  for (const grid of GRIDS) for (let rot = 0; rot < 4; rot++) {
    const c = [0, 1, 2, 3].map((i) => corners[(i + rot) % 4]), sd = [0, 1, 2, 3].map((i) => sides[(i + rot) % 4]);
    const aspect = (len(c[0], c[1]) + len(c[2], c[3])) / (len(c[1], c[2]) + len(c[3], c[0]));
    const miss = Math.abs(Math.log((grid.w + off) / (grid.h + off) / aspect));
    if (miss > 0.45) continue;
    // one cell across and one cell down, in pixels, should each hold one beat of both rhythms
    const cells = [[0, 0], [grid.w + off, 0], [grid.w + off, grid.h + off], [0, grid.h + off]], H = homography(cells, c), back = homography(c, cells);
    if (!H || !back) continue;
    const [x, y] = apply(back, beat.cx, beat.cy), o = apply(H, x, y);
    let odd = 0;
    for (const q of [apply(H, x + 1, y), apply(H, x, y + 1)]) for (const f of [beat.a, beat.b]) odd = Math.max(odd, Math.abs(Math.abs(f.fx * (q[0] - o[0]) + f.fy * (q[1] - o[1])) - 1));
    if (odd < 0.15) tries.push({ grid, rot, c, sd, odd });
  }
  tries.sort((a, b) => a.odd - b.odd);
  let best = null;
  for (const { grid, rot, c, sd } of tries) {
    const { w, h } = grid;
    const H = homography([[0, 0], [w + off, 0], [w + off, h + off], [0, h + off]], c);
    if (!H) continue;
    const map = makeMap(H, sd, w, h);
    const { pilot } = gridMap(grid.id);
    // patches close to the frame, where bent paper matters least
    const spots = [[4, 4], [w - S - 4, 4], [4, h - S - 4], [w - S - 4, h - S - 4], [4, (h - S) >> 1], [w - S - 4, (h - S) >> 1], [(w - S) >> 1, 4], [(w - S) >> 1, h - S - 4]];
    const z = spots.map(([sx, sy]) => {
      const F = flatten(img, map, S, S, k, sx, sy);
      let top = 0;
      for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
        let s = 0, n = 0, e = 0;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
          const p = pilot[(sy + y) * w + sx + x];
          if (p < 0) continue;
          const v = F.m[((y + F.pad) * k + 3 + dy) * F.W + (x + F.pad) * k + 3 + dx];
          s += p ? v : -v; e += v * v; n++;
        }
        if (e > 0) top = Math.max(top, s / Math.sqrt(e + 0.02 * n));
      }
      return top; // about 3 by luck, about 6 when right
    }).sort((p, q) => q - p);
    const score = (z[0] + z[1] + z[2]) / 3;
    if (!best || score > best.z) best = { grid, rot, corners: c, map, z: score };
    if (score > 5) break;
  }
  return best;
}

// ---------- without the frame ----------
const flatMap = (H) => { const v0 = new Float32Array(4), row = (cy) => ({ v: 0, l0: 0, l1: 0, r0: 0, r1: 0 }), col = () => ({ u: 0, t0: 0, t1: 0, b0: 0, b1: 0 }); return { H, rowAt: () => v0, colAt: () => v0, row, col }; };
const knownOf = (id) => Int8Array.from(gridMap(id).pilot, (p) => (p < 0 ? 0 : p ? 1 : -1));

/** Weighted least squares map from page to photo; `flat` leaves out perspective. */
function fitMap(pts, flat) {
  let mx = 0, my = 0, mu = 0, mv = 0, n = 0;
  for (const [x, y, u, v] of pts) { mx += x; my += y; mu += u; mv += v; n++; }
  mx /= n; my /= n; mu /= n; mv /= n;
  const K = 100, m = flat ? 6 : 8;
  let q = [1, 0, 0, 0, 1, 0, 0, 0];
  for (let it = 0; it < 6; it++) {
    const A = Array.from({ length: m }, () => new Float64Array(m + 1));
    for (const [x0, y0, u0, v0, w0] of pts) {
      const x = (x0 - mx) / K, y = (y0 - my) / K, u = (u0 - mu) / K, v = (v0 - mv) / K, d = q[6] * x + q[7] * y + 1;
      const ex = ((q[0] * x + q[1] * y + q[2]) / d - u) * K, ey = ((q[3] * x + q[4] * y + q[5]) / d - v) * K;
      const w = it ? w0 / (d * d) / (1 + (ex * ex + ey * ey) / (it < 3 ? 100 : 16)) : w0;
      for (const [r, b] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]]) for (let i = 0; i < m; i++) { for (let j = 0; j < m; j++) A[i][j] += w * r[i] * r[j]; A[i][m] += w * r[i] * b; }
    }
    for (let i = 0; i < m; i++) A[i][i] += 1e-9 * n;
    for (let c = 0; c < m; c++) {
      let p = c; for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-14) return null;
      for (let r = 0; r < m; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= m; k++) A[r][k] -= f * A[c][k]; }
    }
    q = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i < m ? A[i][m] / A[i][i] : 0));
  }
  // undo the shift and scale
  const [a, b, c, d, e, f, g, h] = q, L = [[a * K + mu * g, b * K + mu * h, c * K + mu], [d * K + mv * g, e * K + mv * h, f * K + mv], [g, h, 1]];
  const M = L.map(([p, r, t]) => [p / K, r / K, t - (p * mx + r * my) / K]);
  return M.flat().map((z) => z / M[2][2]);
}

/** Slide a patch of leans over the known strokes of every picture, in all four turns. */
function search(v, S) {
  let best = { z: 0 };
  for (let rot = 0; rot < 4; rot++) {
    if (rot) { const t = new Float32Array(S * S); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) t[x * S + S - 1 - y] = -v[y * S + x]; v = t; } // a quarter turn clockwise
    const n = S / 4;
    for (let ry = 0; ry < 4; ry++) for (let rx = 0; rx < 4; rx++) {
      const q = new Float32Array(n * n); let e = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const z = v[(j * 4 + ry) * S + i * 4 + rx]; q[j * n + i] = z; e += z * z; }
      const norm = 1 / Math.sqrt(e + 0.01), floor = 1.6 / norm; // half way, the right place is well past this
      for (const grid of GRIDS) {
        const { pilot } = gridMap(grid.id), gw = grid.w >> 2, gh = grid.h >> 2;
        let P = grids4.get(grid.id);
        if (!P) grids4.set(grid.id, (P = Int8Array.from({ length: gw * gh }, (_, i) => (pilot[(Math.floor(i / gw) * 4 + 2) * grid.w + (i % gw) * 4 + 2] ? 1 : -1))));
        for (let gy = -3; gy <= gh - n + 3; gy++) for (let gx = -3; gx <= gw - n + 3; gx++) {
          let t = 0;
          for (let j = Math.max(0, -gy); j < n && gy + j < gh; j++) { let c = (gy + j) * gw + gx, r = j * n; for (let i = Math.max(0, -gx), i1 = Math.min(n, gw - gx); i < i1; i++) t += P[c + i] * q[r + i]; if (j === n >> 1 && t < floor) break; }
          t *= norm;
          if (t > best.z) best = { z: t, grid, rot, ox: gx * 4 + 2 - rx, oy: gy * 4 + 2 - ry };
        }
      }
    }
  }
  return best;
}

// Reads lean through blur: the average of what equalise() learned from many blurred photos.
// A 15 x 15 filter, a third of a cell apart, as a sum of four products of odd rows.
const ROWS = [[1, -0.112, -0.102, -0.001, -0.358, -0.233, -0.08, -1.019], [-1, 0.092, 0.085, 0.258, 0.137, 0.299, 0.432, -0.169], [-1, 0.027, -0.098, 0.181, -0.177, -0.229, 0.162, 0.108], [1, 0.192, -0.062, 0.067, 0.101, -0.049, -0.08, -0.033]].map(([sign, ...half]) => ({ sign, row: Float32Array.of(...half.map((v) => -v), 0, ...[...half].reverse()) }));
const THROUGH = Float32Array.from({ length: 225 }, (_, i) => ROWS.reduce((t, { sign, row }) => t + sign * row[i % 15] * row[(i / 15) | 0], 0));

/** The same filter over a whole flattened picture: replaces its lean map. */
function deepen(F) {
  const { r, W, H, k } = F, n = W * H, st = Math.round(k / 3), out = new Float32Array(n), t = new Float32Array(n), R = 7 * st, [xa, ya, xb, yb] = F.box;
  for (const { sign, row } of ROWS) {
    t.fill(0);
    for (let j = 1; j <= 7; j++) { const c = row[7 + j], d = row[7 - j], o = j * st; for (let y = ya; y < yb; y++) for (let i = y * W + Math.max(R, xa), e = y * W + Math.min(W - R, xb); i < e; i++) t[i] += c * r[i + o] + d * r[i - o]; }
    for (let y = Math.max(R, ya); y < Math.min(H - R, yb); y++) for (let j = 1; j <= 7; j++) { const c = sign * row[7 + j], d = sign * row[7 - j], o = j * st * W; for (let i = y * W + xa, e = y * W + xb; i < e; i++) out[i] += c * t[i + o] + d * t[i - o]; }
  }
  // against how busy each spot is
  const box = (a) => {
    const b = new Float32Array(n), w = 1 / (2 * R + 1);
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += a[y * W + x]; if (x > 2 * R) s -= a[y * W + x - 2 * R - 1]; if (x >= 2 * R) b[y * W + x - R] = s * w; } }
    const c = new Float32Array(n), s = new Float32Array(W);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { s[x] += b[y * W + x]; if (y > 2 * R) s[x] -= b[(y - 2 * R - 1) * W + x]; if (y >= 2 * R) c[(y - R) * W + x] = s[x] * w; }
    return c;
  };
  const m = box(r), q = box(r.map((v) => v * v));
  for (let i = 0; i < n; i++) out[i] = r[i] < 0 ? 0 : 0.15 * out[i] / Math.sqrt(Math.max(0, q[i] - m[i] * m[i]) + 16);
  return { ...F, m: out };
}

/** A smooth bend, as a low polynomial through the shifts seen so far; carries on gently past them. */
function bend(pts, deg) {
  let mx = 0, my = 0; for (const p of pts) { mx += p[0]; my += p[1]; } mx /= pts.length; my /= pts.length;
  const K = 100, pow = [];
  for (let d = 0; d <= deg; d++) for (let i = 0; i <= d; i++) pow.push([d - i, i]);
  const n = pow.length, base = (x, y) => { const X = (x - mx) / K, Y = (y - my) / K; return pow.map(([a, b]) => X ** a * Y ** b); };
  let c = null;
  for (let it = 0; it < 5; it++) {
    const A = Array.from({ length: n }, () => new Float64Array(n + 2));
    for (const [x, y, dx, dy, w0] of pts) {
      const f = base(x, y); let w = w0;
      if (c) { let u = 0, v = 0; for (let i = 0; i < n; i++) { u += c[i][0] * f[i]; v += c[i][1] * f[i]; } w /= 1 + ((u - dx) ** 2 + (v - dy) ** 2) / 0.25; }
      for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += w * f[i] * f[j]; A[i][n] += w * f[i] * dx; A[i][n + 1] += w * f[i] * dy; }
    }
    for (let i = 0; i < n; i++) A[i][i] += 1e-6 * pts.length * 4 ** (pow[i][0] + pow[i][1]);
    for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r; [A[i], A[p]] = [A[p], A[i]]; for (let r = 0; r < n; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let k = i; k < n + 2; k++) A[r][k] -= f * A[i][k]; } }
    c = A.map((r, i) => [r[n] / r[i], r[n + 1] / r[i]]);
  }
  const C = Float64Array.from(c.flat());
  return (x, y, out) => {
    const X = (x - mx) / K, Y = (y - my) / K; let u = 0, v = 0, i = 0;
    for (let d = 0; d <= deg; d++) { let t = X ** d; for (let j = 0; j <= d; j++) { const q = j ? X ** (d - j) * Y ** j : t; u += C[i++] * q; v += C[i++] * q; } }
    out[0] = u; out[1] = v;
  };
}

/** Which picture, and where in it, is this patch of strokes? */
export function place(img, p) {
  const S = p.n > 128 ? 48 : 36, k = 6, { a, b } = p;
  // x + y and x - y of the strokes, from the two frequencies
  let s = [a.fx, a.fy], d = [b.fx, b.fy], ps = a.ph / (2 * Math.PI) + 0.5, pd = b.ph / (2 * Math.PI) + 0.5;
  if (s[0] * d[1] - s[1] * d[0] > 0) { d = [-d[0], -d[1]]; pd = -pd; } // keep left and right the right way round
  const X = [(s[0] + d[0]) / 2, (s[1] + d[1]) / 2, (ps + pd) / 2], Y = [(s[0] - d[0]) / 2, (s[1] - d[1]) / 2, (ps - pd) / 2];
  const det = X[0] * Y[1] - X[1] * Y[0], o = PAD - MARGIN;
  // stroke position (cell 0 of the patch at its corner) to photo
  const to = (ox, oy) => { const m = [Y[1] / det, -X[1] / det, 0, -Y[0] / det, X[0] / det, 0, 0, 0, 1], x0 = X[2] + ox, y0 = Y[2] + oy; m[2] = p.cx - m[0] * x0 - m[1] * y0; m[5] = p.cy - m[3] * x0 - m[4] * y0; return m; };
  const L = to(S / 2 + o, S / 2 + o), F = flatten(img, flatMap(L), S, S, k);
  const pick = (h) => Float32Array.from({ length: S * S }, (_, i) => F.m[((Math.floor(i / S) + F.pad) * k + 3 + h) * F.W + (i % S + F.pad) * k + 3 + h]);
  const deep = (h) => Float32Array.from({ length: S * S }, (_, c) => {
    const at = ((Math.floor(c / S) + F.pad) * k + 3 + h) * F.W + (c % S + F.pad) * k + 3 + h; let t = 0, u = 0, uu = 0;
    for (let j = -7, i = 0; j <= 7; j++) for (let q = -7; q <= 7; q++, i++) { const z = F.r[at + 2 * j * F.W + 2 * q] || 0; t += THROUGH[i] * z; u += z; uu += z * z; }
    return t / Math.sqrt(uu * 225 - u * u + 1e4);
  });
  const sum = (v) => v.reduce((t, x) => t + Math.abs(x), 0), v0 = pick(0), v3 = pick(3), h0 = sum(v3) > sum(v0) ? 3 : 0;
  let best = { z: 0 };
  for (const [h, how] of p.n > 128 ? [[h0, deep], [3 - h0, deep]] : [[h0, pick]]) {
    const got = search(how(h), S);
    if (got.z > best.z) best = { ...got, half: h / 6, deep: how === deep };
    if (best.z > 6.8) break;
  }
  if (!best.grid) return null;
  // page position → patch position (turned back) → photo
  const { rot, ox, oy, half } = best, turn = [([x, y]) => [x, y], ([x, y]) => [y, S - x], ([x, y]) => [S - x, S - y], ([x, y]) => [S - y, x]][rot];
  const pts = [];
  for (const y of [0, S / 2, S]) for (const x of [0, S / 2, S]) { const [a1, b1] = turn([x, y]), [u, w] = apply(L, a1 + o + half, b1 + o + half); pts.push([ox + x + o, oy + y + o, u, w, 1]); }
  return { ...best, H: fitMap(pts, true) };
}
const grids4 = new Map();

/** Look all over the photo for the pitch of strokes. Best places first. */
export function survey(img) {
  const { width: w, height: h } = img, out = [], n = 256, step = Math.max(110, Math.min(w, h) / 9);
  if (Math.min(w, h) < n) return out;
  for (let y = n / 2; y <= h - n / 2; y += step) for (let x = n / 2; x <= w - n / 2; x += step) { const p = pitch(img, x, y, n); if (p && p.score > 18) out.push(p); }
  return out.sort((a, b) => b.score - a.score);
}

/** Start from one recognised patch and follow the strokes out to the rest of the picture. */
function locate(img, big, live) {
  let seed = null;
  // small patches suit bent paper, big ones suit blur
  for (const p of big.slice(0, 5)) {
    for (const q of [pitch(img, p.cx, p.cy, 128), p]) { const s = q && q.score > 8 && place(img, q); if (s && (!seed || s.z > seed.z)) seed = s; if (seed?.z > 6.8) break; }
    if (seed?.z > 6.8) break;
  }
  if (!seed || seed.z < 5.6 || (live && seed.deep)) return null;
  const { grid } = seed, { w, h } = grid, known = knownOf(grid.id), o = PAD - MARGIN;
  let H = seed.H, had = 0, stall = 0, deep = seed.deep;
  for (let it = 0; it < 14; it++) {
    const Q = deep ? 3 : 4, G = flatten(img, flatMap(H), w, h, Q), F = deep ? deepen(G) : G, T = track(F, w, h, known); // coarse is enough for finding the way
    if (!T && deep) return null;
    const pts = [];
    let far = 0;
    const ok = T && solid(T, Q);
    T?.B.forEach((b, i) => {
      if (!ok[i]) return;
      const x = (i % T.nx) * STEP + STEP / 2 + 0.5 + o, y = Math.floor(i / T.nx) * STEP + STEP / 2 + 0.5 + o;
      pts.push([x, y, ...apply(H, x + b.dx / Q, y + b.dy / Q), b.p]); far = Math.max(far, Math.abs(b.dx), Math.abs(b.dy));
    });
    if (pts.length < 6 && !deep && !live) { deep = true; continue; } // too blurred for the plain way
    if (pts.length < 4) return null;
    const next = fitMap(pts, pts.length < 14);
    if (!next) return null;
    H = next;
    stall = pts.length <= had * 1.03 ? stall + 1 : 0;
    if (stall > 1 && pts.length >= 14) { if (deep || live || pts.length > 0.6 * T.B.length) break; deep = true; stall = 0; } // look harder before giving up
    had = Math.max(had, pts.length);
  }
  // curled paper: let the sheet bow, a little further each time
  let warp = null, best = 0;
  const line = new Float32Array(2), all = Math.ceil(w / STEP) * Math.ceil(h / STEP);
  for (let it = 0; it < 12 && had < 0.9 * all && !live; it++) {
    const F = deepen(flatten(img, flatMap(H), w, h, 3, 0, 0, warp)), T = track(F, w, h, known);
    if (!T) break;
    const ok = solid(T, 3), pts = [];
    T.B.forEach((b, i) => { if (!ok[i]) return; const x = (i % T.nx) * STEP + STEP / 2 + 0.5, y = Math.floor(i / T.nx) * STEP + STEP / 2 + 0.5, dx = b.dx / 3, dy = b.dy / 3; line[0] = line[1] = 0; if (warp) warp(x + dx, y + dy, line); pts.push([x, y, dx + line[0], dy + line[1], b.p]); });
    if (pts.length < 20 || (it > 1 && pts.length <= best * 1.01)) break;
    best = Math.max(best, pts.length);
    warp = bend(pts, pts.length > 0.45 * all ? 4 : pts.length > 0.2 * all ? 3 : 2);
  }
  return { grid, warp, rot: seed.rot, map: flatMap(H), corners: [[0, 0], [w + 2 * o, 0], [w + 2 * o, h + 2 * o], [0, h + 2 * o]].map((c) => apply(H, ...c)), z: seed.z, blocks: had };
}

const full = (d) => !!d?.layers && d.groups.every(Boolean);

/** Read every stroke from a rough position, unbending the paper in up to three passes. */
function settle(img, { corners, grid, rot, map, warp = null }, passes = 7) {
  const { w, h } = grid, known = knownOf(grid.id);
  const cellPx = Math.sqrt(Math.abs(corners.reduce((s, p, i) => { const n = corners[(i + 1) % 4]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2 / ((w + 6) * (h + 6)));
  const k = cellPx > 6.5 && w * h < 150000 ? 8 : 6;
  let out = null;
  for (let pass = 0, last = 0; pass < passes; pass++) {
    const G = flatten(img, map, w, h, pass ? 6 : k, 0, 0, warp), F = pass ? deepen(G) : G;
    const T = track(F, w, h, known);
    if (!T) continue;
    let C = collect(F, T, w, h, known), d = decode(grid.id, C.llr);
    if (!full(d) && C.seen > 0.05) {
      const S = equalise(F, C.field, w, h, known, C), e = S && decode(grid.id, S.llr);
      if (S && ((e?.layers || 0) > (d?.layers || 0) || (!d?.layers && S.worth > C.worth))) { C = S; d = e; }
    }
    const stuck = out && C.seen < out.C.seen + 0.02;
    if (!out || (d?.layers || 0) > (out.d?.layers || 0) || (!d?.layers && C.seen > out.C.seen)) out = { C, d, T };
    // every group came back, or this picture simply is not going to improve
    if (full(d) || (pass > 1 && C.worth < last * 1.03) || (stuck && C.seen < 0.45)) break;
    last = Math.max(last, C.worth);
    warp = toWarp(F, T, warp);
  }
  if (!out) return { ok: false, why: 'blurry', corners, cellPx, grid, seen: 0 };
  const { C, d, T } = out;
  // how dark each cell looks, to show the reader what has been seen so far
  const shade = new Uint8Array(w * h), o = PAD - MARGIN;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) { const [u, v] = apply(map.H, x + o + (i + 0.5) / 3, y + o + (j + 0.5) / 3); s += Math.max(0, bilinear(img, u, v)); }
    shade[y * w + x] = s / 9;
  }
  const info = { corners, cellPx, grid, rot, seen: C.seen, llr: C.llr, trust: C, bend: T, shade };
  if (!d || !d.layers) return { ok: false, why: C.seen < 0.45 ? 'too-damaged' : 'blurry', ...info, seconds: d?.seconds };
  return { ok: true, ...info, ...d };
}

/**
 * img: {data: grey 0..255, width, height}. Returns what was found, always with a
 * plain `why` when the voice cannot be read.
 */
export function read(img, opts = {}) {
  const tex = texture(img), photo = img;
  if (tex.size >= 12) img = level(img, tex);
  let r = { ok: false, why: 'no-frame', seen: 0 };
  if (opts.how !== 'strokes') {
    const frames = opts.corners ? [{ corners: opts.corners, score: 1 }] : findFrames(img, 6, tex);
    let best = null;
    for (const f of frames.slice(0, 3)) {
      const id = identify(img, traceSides(img, f.corners)), same = id && best && id.grid === best.grid && id.rot === best.rot;
      if (id && (!best || id.z > best.z)) best = id;
      if (best?.z > (same ? 3.8 : 4.6)) break; // sure, or two guesses at the border agree
    }
    if (best && best.z >= 3.8) r = settle(img, best, 2);
    else if (frames.length) r = { ok: false, why: 'no-strokes', corners: best?.corners || frames[0].corners, z: best?.z, seen: 0 };
    if ((r.ok && r.groups.every(Boolean)) || (opts.live && r.seen > 0.3)) return r; // live, the next frame is better value than another go at this one
  }
  // the border did not get us everything: go by the strokes themselves
  if (opts.how === 'frame') return r;
  const big = survey(img);
  if (big.length < 2) return r;
  if (tex.size < 12 || r.why === 'no-frame' || r.why === 'no-strokes') { // the first look for texture was fooled: go by where the pitch shows
    tex.on.fill(0);
    for (const p of big) for (let y = Math.floor((p.cy - 110) / tex.B); y * tex.B < p.cy + 110; y++) for (let x = Math.floor((p.cx - 110) / tex.B); x * tex.B < p.cx + 110; x++) if (x >= 0 && y >= 0 && x < tex.bw && y < tex.bh) tex.on[y * tex.bw + x] = 1;
    img = level(photo, tex);
  }
  const at = locate(img, big, opts.live), s = at && settle(img, at, opts.live ? 2 : 7);
  return s && (s.ok ? (s.layers || 0) > (r.layers || 0) : !r.ok && s.seen >= r.seen) ? { ...s, by: 'strokes' } : r;
}
