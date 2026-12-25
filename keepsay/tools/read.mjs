// node tools/read.mjs photo.pgm... prints one JSON line each
import { read } from '../src/read.js';
import { readPGM, randomVoice } from './make.mjs';
import { encode, GROUPS } from '../src/layout.js';
for (const f of process.argv.slice(2)) {
  const t = Date.now(), r = read(readPGM(f), { how: process.env.HOW }), o = { file: f.split('/').pop(), ok: r.ok, why: r.why, layers: r.layers, seen: r.seen && +r.seen.toFixed(2), cell: r.cellPx && +r.cellPx.toFixed(1), rot: r.rot, grid: r.grid?.id, text: r.text, by: r.by };
  const m = f.match(/_s(\d+)_g(\d+)_t(\d+)/);
  if (m && r.ok) { const v = randomVoice(+m[3], +m[1]); o.right = r.codes.subarray(0, r.layers * r.frames).every((c, i) => c === v[i]); }
  if (m && r.llr && r.grid.id === +m[2]) { const { cells } = encode(+m[2], randomVoice(+m[3], +m[1]), 'Test ' + +m[1]); let bad = 0; for (let i = 0; i < cells.length; i++) if (cells[i] ? r.llr[i] >= 0 : r.llr[i] <= 0) bad++; o.wrong = +(bad / cells.length).toFixed(4); }
  o.ms = Date.now() - t; console.log(JSON.stringify(o));
}
