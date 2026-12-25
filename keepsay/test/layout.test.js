import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, plan, maxSeconds, GRIDS } from '../src/layout.js';
import { prng } from '../src/code.js';

const voice = (frames, seed = 1) => { const r = prng(seed); return Uint16Array.from({ length: 16 * frames }, () => r(2048)); };
const llr = (cells, lost = 0, flip = 0, seed = 9) => {
  const r = prng(seed), u = () => r(1e6) / 1e6;
  return Float32Array.from(cells, (b) => (u() < lost ? 0 : (b ? -1 : 1) * (u() < flip ? -1 : 1) * 3));
};

test('every grid gives back the same voice and words', () => {
  for (const g of GRIDS) {
    const codes = voice(60, g.id), { cells, plan: p } = encode(g.id, codes, 'Amma, 1998 ❤');
    const d = decode(g.id, llr(cells));
    assert.equal(d.text, 'Amma, 1998 ❤');
    assert.equal(d.layers, p.layers);
    assert.deepEqual([...d.codes.subarray(0, d.layers * 60)], [...codes.subarray(0, d.layers * 60)]);
  }
});

test('damage costs layers, never invents a voice', () => {
  const codes = voice(150), { cells } = encode(0, codes, 'x');
  let last = 99;
  for (const lost of [0, 0.2, 0.4, 0.5, 0.6, 0.7, 0.9]) {
    const d = decode(0, llr(cells, lost));
    const got = d ? d.layers : 0;
    assert.ok(got <= last); last = got;
    if (d) assert.deepEqual([...d.codes.subarray(0, got * 150)], [...codes.subarray(0, got * 150)]);
  }
  assert.ok(decode(0, llr(cells, 0.5)).layers >= 8);
  assert.equal(decode(0, llr(cells, 1)), null);
});

test('survives 6% wrong strokes', () => {
  const { cells } = encode(0, voice(150), 'x');
  assert.ok(decode(0, llr(cells, 0, 0.06)).layers >= 8);
});

test('refuses a voice that cannot fit', () => {
  assert.equal(plan(5, 4000, 0), null);
  assert.throws(() => encode(5, voice(4000), ''));
  assert.ok(maxSeconds(0, 8) > maxSeconds(0, 16));
});

test('the written example still reads, and still writes the same strokes', async () => {
  const { readFileSync } = await import('node:fs'), ex = JSON.parse(readFileSync(new URL('./example.json', import.meta.url)));
  const cells = ex.rows.join('').split('').map((c) => (c === '/' ? 1 : 0));
  assert.deepEqual([...encode(ex.grid, Uint16Array.from(ex.voice), ex.caption).cells], cells);
  const d = decode(ex.grid, Float32Array.from(cells, (c) => (c ? -4 : 4)));
  assert.equal(d.text, ex.caption); assert.deepEqual([...d.codes], ex.voice);
});
