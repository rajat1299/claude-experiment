// Turn a grey picture and a grid of bits into strokes. Thickness draws the
// picture, lean carries the bit: 1 is "/", 0 is "\".
export const INK_MIN = 0.17, INK_MAX = 0.72; // thinner or fatter and the lean gets hard to read
export const MARGIN = 4;                     // white cells around the frame
export const FRAME = 2;                      // frame thickness, in cells
export const GAP = 1;                        // white cells between frame and strokes
export const PAD = MARGIN + FRAME + GAP;

/** Fit a grey image (0 black … 1 white) to ink coverage per cell, with local contrast. */
export function toneMap(gray, w, h) {
  const n = w * h, s = Float32Array.from(gray).sort();
  // a nearly blank white picture stays white, a nearly black one stays black
  const top = s[Math.floor(n * 0.99)], lo = Math.min(s[Math.floor(n * 0.01)], Math.max(0, top - 0.05)), hi = Math.max(top, lo + 0.05);
  const g = Float32Array.from(gray, (v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo))));
  const b = blur(g, w, h, Math.max(1, Math.round(w / 60)));
  const ink = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.min(1, Math.max(0, g[i] + 0.7 * (g[i] - b[i])));
    ink[i] = INK_MIN + (INK_MAX - INK_MIN) * (1 - Math.pow(v, 0.9));
  }
  return ink;
}

function blur(a, w, h, r) {
  let src = a, out;
  for (let pass = 0; pass < 2; pass++) {
    const t = new Float32Array(w * h);
    out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += src[y * w + k]; c++; }
      t[y * w + x] = s / c;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { s += t[k * w + x]; c++; }
      out[y * w + x] = s / c;
    }
    src = out;
  }
  return out;
}

/**
 * Paint at `px` pixels per cell. Returns {data, width, height}, data 0..255 grey.
 * Thickness is interpolated between cells so the picture stays smooth.
 */
export function paint(cells, ink, w, h, px) {
  const W = Math.round((w + 2 * PAD) * px), H = Math.round((h + 2 * PAD) * px);
  const data = new Uint8ClampedArray(W * H).fill(255);
  const SS = px >= 12 ? 2 : 4;
  const f0 = MARGIN, f1 = MARGIN + FRAME;
  const at = (x, y) => ink[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    let sum = 0;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) {
      const cx = (X + (i + 0.5) / SS) / px, cy = (Y + (j + 0.5) / SS) / px;
      const x = cx - PAD, y = cy - PAD;
      if (x < 0 || y < 0 || x >= w || y >= h) {
        const inOuter = cx >= f0 && cy >= f0 && cx < w + 2 * PAD - f0 && cy < h + 2 * PAD - f0;
        const inInner = cx >= f1 && cy >= f1 && cx < w + 2 * PAD - f1 && cy < h + 2 * PAD - f1;
        if (inOuter && !inInner) sum++;
        continue;
      }
      const ix = x | 0, iy = y | 0, u = x - ix, v = y - iy;
      let d = cells[iy * w + ix] ? (u + v) % 1 : (u - v + 1) % 1;
      if (d > 0.5) d = 1 - d;
      const ax = x - 0.5, ay = y - 0.5, jx = Math.floor(ax), jy = Math.floor(ay), fx = ax - jx, fy = ay - jy;
      const t = (at(jx, jy) * (1 - fx) + at(jx + 1, jy) * fx) * (1 - fy) + (at(jx, jy + 1) * (1 - fx) + at(jx + 1, jy + 1) * fx) * fy;
      if (d < t / 2) sum++;
    }
    data[Y * W + X] = 255 * (1 - sum / (SS * SS));
  }
  return { data, width: W, height: H };
}

/**
 * A pale wash of the photo's own colours to print under the strokes, one RGB per
 * cell. Kept light so the strokes stay the darkest thing on the page.
 */
export function washMap(rgb, w, h, strength = 1) {
  const out = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2], top = Math.max(r, g, b, 24), sat = (top - Math.min(r, g, b)) / top;
    let c = [r, g, b].map((v) => 1 - strength * Math.min(1, sat * 1.25) / Math.max(sat, 0.01) * (1 - v / top) * 0.75);
    const luma = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    if (luma < 0.78) { const k = (1 - 0.78) / (1 - luma); c = c.map((v) => 1 - (1 - v) * k); }
    for (let k = 0; k < 3; k++) out[i * 3 + k] = 255 * c[k];
  }
  return out;
}

/** Strokes over the wash (or plain white), as RGBA. */
export function colour(im, tint, w, h, px) {
  const out = new Uint8ClampedArray(im.width * im.height * 4);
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
  return out;
}
