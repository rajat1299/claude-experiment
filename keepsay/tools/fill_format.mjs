// Work out the check values quoted in FORMAT.md and write test/example.json. node tools/fill_format.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { prng, ldpcEncode } from '../src/code.js';
import { gridMap, encode, GRIDS } from '../src/layout.js';
const r = prng(7), { order } = gridMap(5);
let s = readFileSync('FORMAT.md', 'utf8');
for (const [k, v] of Object.entries({ RND: [0, 0, 0, 0, 0].map(() => r(1000)).join(', '), N5: order.length, O5: [...order.slice(0, 5)].join(', '), CODE: [...ldpcEncode(Uint8Array.of(1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0), 10).slice(12)].join(' ') })) s = s.replace(`@@${k}@@`, v);
writeFileSync('FORMAT.md', s);
const v = prng(2026), codes = Uint16Array.from({ length: 16 * 50 }, () => v(2048)), text = 'Hello, Zoë', { cells } = encode(5, codes, text), { w, h } = GRIDS[5];
writeFileSync('test/example.json', JSON.stringify({ about: 'Voice numbers are layer by layer. Rows are the picture, top first: / is 1, \\ is 0.', grid: 5, frames: 50, caption: text, voice: [...codes], rows: Array.from({ length: h }, (_, y) => Array.from(cells.subarray(y * w, (y + 1) * w), (c) => (c ? '/' : '\\')).join('')) }, null, 1).replace(/\n\s+(?=\d)/g, ' '));
