// Engrave a colour photo for the printer and screen tests. node tools/print.mjs out.ppm gridId seconds pxPerCell seed photo.ppm
import { readFileSync, writeFileSync } from 'node:fs';
import { GRIDS, encode } from '../src/layout.js';
import { toneMap, paint, washMap, colour } from '../src/engrave.js';
import { randomVoice } from './make.mjs';
const [out, id, sec, px, seed, photo] = process.argv.slice(2), { w, h } = GRIDS[id];
const b = readFileSync(photo); let p = 0; const t = [];
while (t.length < 4) { let s = ''; while (b[p] > 32) s += String.fromCharCode(b[p++]); p++; t.push(s); }
const W = +t[1], H = +t[2], f = Math.min(W / w, H / h), ox = (W - w * f) / 2, oy = (H - h * f) / 2, rgb = new Uint8Array(w * h * 3), gray = new Float32Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const s = [0, 0, 0]; let n = 0;
  for (let j = Math.floor(oy + y * f); j < oy + (y + 1) * f && j < H; j++) for (let i = Math.floor(ox + x * f); i < ox + (x + 1) * f && i < W; i++, n++) for (let k = 0; k < 3; k++) s[k] += b[p + (j * W + i) * 3 + k];
  for (let k = 0; k < 3; k++) rgb[(y * w + x) * 3 + k] = s[k] / n;
  gray[y * w + x] = (0.3 * s[0] + 0.59 * s[1] + 0.11 * s[2]) / n / 255;
}
const { cells } = encode(+id, randomVoice(+sec, +seed), 'Test ' + seed), im = paint(cells, toneMap(gray, w, h), w, h, +px), rgba = colour(im, washMap(rgb, w, h, 1), w, h, +px), o = Buffer.alloc(im.width * im.height * 3);
for (let i = 0; i < im.width * im.height; i++) for (let k = 0; k < 3; k++) o[i * 3 + k] = rgba[i * 4 + k];
writeFileSync(out, Buffer.concat([Buffer.from(`P6\n${im.width} ${im.height}\n255\n`), o]));
