// Write an engraved test picture. node tools/make.mjs out.pgm gridId seconds pxPerCell seed [photo.pgm]
import { writeFileSync, readFileSync } from 'node:fs';
import { GRIDS, encode } from '../src/layout.js';
import { toneMap, paint } from '../src/engrave.js';
import { prng } from '../src/code.js';
export function readPGM(f) {
  const b = readFileSync(f); let p = 0; const t = [];
  while (t.length < 4) { let s = ''; while (b[p] > 32) s += String.fromCharCode(b[p++]); p++; t.push(s); }
  return { width: +t[1], height: +t[2], data: b.subarray(p) };
}
export const writePGM = (f, im) => writeFileSync(f, Buffer.concat([Buffer.from(`P5\n${im.width} ${im.height}\n255\n`), Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength)]));
export function randomVoice(seconds, seed) { const r = prng(seed), T = Math.round(seconds * 12.5); return Uint16Array.from({ length: 32 * T }, () => r(2048)); }
export function fitPhoto(im, w, h) {
  const f = Math.min(im.width / w, im.height / h), ox = (im.width - w * f) / 2, oy = (im.height - h * f) / 2, g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let j = Math.floor(oy + y * f); j < oy + (y + 1) * f && j < im.height; j++) for (let i = Math.floor(ox + x * f); i < ox + (x + 1) * f && i < im.width; i++) { s += im.data[j * im.width + i]; n++; }
    g[y * w + x] = s / Math.max(1, n) / 255;
  }
  return g;
}
if (process.argv[1].endsWith('make.mjs')) {
  const [out, id, sec, px, seed, photo] = process.argv.slice(2), { w, h } = GRIDS[id];
  const { cells, plan } = encode(+id, randomVoice(+sec, +seed), 'Test ' + seed);
  let g;
  if (photo) g = fitPhoto(readPGM(photo), w, h);
  else g = Float32Array.from({ length: w * h }, (_, i) => { const x = (i % w) / w, y = Math.floor(i / w) / h; return Math.max(0, Math.min(1, 0.6 + 0.3 * Math.sin(5 * x + seed * 1) * Math.cos(6 * y) - 0.5 * Math.exp(-((x - 0.5) ** 2 + (y - 0.4) ** 2) / 0.04))); });
  writePGM(out, paint(cells, toneMap(g, w, h), w, h, +px));
  console.log(plan.layers, 'layers', plan.N.join(' '));
}
