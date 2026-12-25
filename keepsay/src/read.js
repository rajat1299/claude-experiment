// Find an engraved picture in a photograph and read the lean of every stroke.
import { GRIDS, gridMap, decode } from './layout.js';
import { PAD, MARGIN } from './engrave.js';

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

// ---------- the frame ----------
/** Straight dark-to-bright edges, strongest first. Normal points to the bright side. */
function strongLines(im, count = 40) {
  const { data: g, width: w, height: h } = im, diag = Math.hypot(w, h);
  const NA = 180, NR = Math.ceil(diag) * 2, acc = new Float32Array(NA * NR);
  const mags = new Float32Array(w * h), gxs = new Float32Array(w * h), gys = new Float32Array(w * h);
  const hist = new Uint32Array(1024);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], e = g[i + 1], f = g[i + w - 1], k = g[i + w], l = g[i + w + 1];
    const gx = c + 2 * e + l - a - 2 * d - f, gy = f + 2 * k + l - a - 2 * b - c;
    gxs[i] = gx; gys[i] = gy; mags[i] = Math.hypot(gx, gy);
    hist[Math.min(1023, mags[i] | 0)]++;
  }
  let keep = w * h * 0.12, thr = 1023;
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
export function findFrames(img, max = 6) {
  const im = shrink(img, 900), { data: g, width: w, height: h } = im;
  const lines = strongLines(im);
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
    const score = good / all;
    if (score > 0.45) cands.push({ corners: c, score: score + 0.15 * Math.sqrt(area / (w * h)) + 0.0004 * Math.min(l.v + r.v + t.v + b.v, 400) });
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

/** Slide each side onto the true outer edge at full resolution. */
function sharpen(img, q, reach) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const sides = q.map((p, i) => {
    const n = q[(i + 1) % 4], len = Math.hypot(n[0] - p[0], n[1] - p[1]);
    let ox = (n[1] - p[1]) / len, oy = -(n[0] - p[0]) / len;
    if (ox * (cx - p[0]) + oy * (cy - p[1]) > 0) { ox = -ox; oy = -oy; }
    const pts = [];
    for (let s = 0.02; s <= 0.98; s += 0.012) {
      const x = p[0] + s * (n[0] - p[0]), y = p[1] + s * (n[1] - p[1]);
      let best = 0, at = 0;
      for (let k = -reach; k <= reach; k += 0.5) {
        const a = bilinear(img, x + ox * (k + 1.5), y + oy * (k + 1.5)), b = bilinear(img, x + ox * (k - 1.5), y + oy * (k - 1.5));
        if (a >= 0 && b >= 0 && a - b > best) { best = a - b; at = k; }
      }
      if (best > 15) pts.push([s, at]);
    }
    // the ends hold the corners; bent paper bows in the middle, so weight the ends
    let a = 0, b = 0;
    for (let it = 0; it < 12 && pts.length > 8; it++) {
      let S = 0, Sx = 0, Sy = 0, Sxx = 0, Sxy = 0;
      for (const [s, v] of pts) {
        const r = v - a - b * s, wt = (1 + 6 * (2 * s - 1) ** 2) / (1 + (r / (it < 4 ? 6 : 2)) ** 2);
        S += wt; Sx += wt * s; Sy += wt * v; Sxx += wt * s * s; Sxy += wt * s * v;
      }
      const D = S * Sxx - Sx * Sx;
      b = (S * Sxy - Sx * Sy) / D; a = (Sy - b * Sx) / S;
    }
    const x0 = p[0] + ox * a, y0 = p[1] + oy * a, x1 = n[0] + ox * (a + b), y1 = n[1] + oy * (a + b);
    const L = Math.hypot(x1 - x0, y1 - y0), nx = (y1 - y0) / L, ny = -(x1 - x0) / L;
    return { nx, ny, d: nx * x0 + ny * y0 };
  });
  const c = sides.map((s, i) => meet(sides[(i + 3) % 4], s));
  return c.some((p) => !p) ? q : c;
}

// ---------- the strokes ----------
/** Flatten the picture and measure stroke lean everywhere. */
function flatten(img, H, w, h, k) {
  const pad = 3, W = (w + 2 * pad) * k, Hh = (h + 2 * pad) * k;
  const r = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) {
    const cy = (y + 0.5) / k - pad + PAD - MARGIN;
    for (let x = 0; x < W; x++) {
      const cx = (x + 0.5) / k - pad + PAD - MARGIN;
      const d = H[6] * cx + H[7] * cy + 1;
      r[y * W + x] = bilinear(img, (H[0] * cx + H[1] * cy + H[2]) / d, (H[3] * cx + H[4] * cy + H[5]) / d);
    }
  }
  const P = new Float32Array(W * Hh), G = new Float32Array(W * Hh);
  for (let y = 1; y < Hh - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (r[i] < 0 || r[i - W - 1] < 0 || r[i + W + 1] < 0 || r[i - W + 1] < 0 || r[i + W - 1] < 0) continue;
    const a = r[i - W - 1], c = r[i - W + 1], f = r[i + W - 1], l = r[i + W + 1];
    const gx = c + 2 * r[i + 1] + l - a - 2 * r[i - 1] - f, gy = f + 2 * r[i + W] + l - a - 2 * r[i - W] - c;
    P[i] = gx * gy; G[i] = (gx * gx + gy * gy) / 2;
  }
  // a soft window about one cell wide
  const win = [], R = Math.floor(k / 2);
  let sw = 0;
  for (let i = -R; i <= R; i++) { const v = Math.cos((i / (R + 0.8)) * Math.PI / 2) ** 2; win.push(v); sw += v; }
  const smooth = (a) => {
    const t = new Float32Array(W * Hh);
    for (let y = 0; y < Hh; y++) for (let x = R; x < W - R; x++) { let s = 0; for (let i = -R; i <= R; i++) s += win[i + R] * a[y * W + x + i]; t[y * W + x] = s / sw; }
    a.fill(0);
    for (let y = R; y < Hh - R; y++) for (let x = 0; x < W; x++) { let s = 0; for (let i = -R; i <= R; i++) s += win[i + R] * t[(y + i) * W + x]; a[y * W + x] = s / sw; }
  };
  smooth(P); smooth(G);
  const sample = [];
  for (let i = 0; i < G.length; i += 97) if (G[i] > 0) sample.push(G[i]);
  sample.sort((a, b) => a - b);
  const eps = 0.08 * (sample[sample.length >> 1] || 1) + 1;
  for (let i = 0; i < P.length; i++) P[i] /= G[i] + eps;
  return { m: P, W, H: Hh, k, pad };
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

/** One reliability-weighted value per cell, ready for error correction. */
function collect(F, T, w, h, known) {
  const { m, W, H, k, pad } = F, { B, nx, ny } = T;
  const llr = new Float32Array(w * h), raw = new Float32Array(w * h);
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
  return { llr, raw, trust, tw: gw, th: gh, seen: seen / (w * h) };
}

/** Which grid is this and which way up? Tries each, looking for the known strokes. */
function identify(img, corners) {
  const len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const off = 2 * (PAD - MARGIN), k = 6, S = 24, tries = [];
  for (const grid of GRIDS) for (let rot = 0; rot < 4; rot++) {
    const c = [0, 1, 2, 3].map((i) => corners[(i + rot) % 4]);
    const aspect = (len(c[0], c[1]) + len(c[2], c[3])) / (len(c[1], c[2]) + len(c[3], c[0]));
    const miss = Math.abs(Math.log((grid.w + off) / (grid.h + off) / aspect));
    if (miss < 0.45) tries.push({ grid, rot, c, miss });
  }
  tries.sort((a, b) => a.miss - b.miss);
  let best = null;
  for (const { grid, rot, c } of tries) {
    const { w, h } = grid;
    const H = homography([[0, 0], [w + off, 0], [w + off, h + off], [0, h + off]], c);
    if (!H) continue;
    const { pilot } = gridMap(grid.id);
    // patches close to the frame, where bent paper matters least
    const spots = [[4, 4], [w - S - 4, 4], [4, h - S - 4], [w - S - 4, h - S - 4], [4, (h - S) >> 1], [w - S - 4, (h - S) >> 1], [(w - S) >> 1, 4], [(w - S) >> 1, h - S - 4]];
    const z = spots.map(([sx, sy]) => {
      const A = [H[0], H[1], H[2] + H[0] * sx + H[1] * sy, H[3], H[4], H[5] + H[3] * sx + H[4] * sy, H[6], H[7], 1 + H[6] * sx + H[7] * sy];
      const F = flatten(img, A.map((v) => v / A[8]), S, S, k);
      let top = 0;
      for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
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
    if (!best || score > best.z) best = { grid, rot, corners: c, H, z: score };
    if (score > 5) break;
  }
  return best;
}

/**
 * img: {data: grey 0..255, width, height}. Returns what was found, always with a
 * plain `why` when the voice cannot be read.
 */
export function read(img, opts = {}) {
  const frames = opts.corners ? [{ corners: opts.corners, score: 1 }] : findFrames(img);
  if (!frames.length) return { ok: false, why: 'no-frame' };
  let best = null;
  for (const f of frames) {
    const span = Math.max(...f.corners.map((p, i) => Math.hypot(p[0] - f.corners[(i + 1) % 4][0], p[1] - f.corners[(i + 1) % 4][1])));
    const fine = sharpen(img, f.corners, Math.max(6, span / 90));
    const id = identify(img, fine);
    if (id && (!best || id.z > best.z)) best = id;
    if (id && id.z > 5) break;
  }
  if (!best || best.z < 3.8) return { ok: false, why: 'no-strokes', corners: best?.corners || frames[0].corners, z: best?.z };
  const { corners, grid, rot, H } = best, { w, h } = grid;
  const cellPx = Math.sqrt(Math.abs(corners.reduce((s, p, i) => { const n = corners[(i + 1) % 4]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2 / ((w + 6) * (h + 6)));
  const { pilot } = gridMap(grid.id);
  const known = new Int8Array(w * h);
  for (let i = 0; i < w * h; i++) known[i] = pilot[i] < 0 ? 0 : pilot[i] ? 1 : -1;
  const k = cellPx > 6.5 && w * h < 150000 ? 8 : 6;
  const F = flatten(img, H, w, h, k);
  const T = track(F, w, h, known);
  if (!T) return { ok: false, why: 'blurry', corners, cellPx, grid };
  const C = collect(F, T, w, h, known);
  const info = { corners, cellPx, grid, rot, seen: C.seen, llr: C.llr, trust: C, bend: T };
  const d = decode(grid.id, C.llr);
  if (!d) return { ok: false, why: C.seen < 0.35 ? 'too-damaged' : 'blurry', ...info };
  if (!d.layers) return { ok: false, why: C.seen < 0.45 ? 'too-damaged' : 'blurry', ...info, seconds: d.seconds };
  return { ok: true, ...info, ...d };
}
