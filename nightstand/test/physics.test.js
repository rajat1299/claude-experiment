import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import R from '../vendor/rapier.mjs'; import { run, hurt } from '../src/sim.js'; import { unpack, shake, peak, carry } from '../src/motion.js'; import { fits, size, KINDS } from '../src/things.js'; import { apply, moves, heat, nearWall, tidy } from '../src/crowd.js';
await R.init();
const G = 9.80665, recs = unpack(JSON.parse(fs.readFileSync(new URL('../data/quakes.json', import.meta.url))));
const T = (id, kind, x, z, turn, more) => ({ id, kind, x, z, turn, ...more });
const alone = (t, w = 6) => ({ w, d: w, h: 2.5, door: { wall: 2, at: 0.2 }, things: [t] });
const wave = (n, f) => { const z = Float32Array.from({ length: n }, (_, i) => f(i / 200)); return { rate: 200, n, x: new Float32Array(n), up: new Float32Array(n), z }; };

/** Housner's rocking block, one full sine of ground acceleration: how strong before it goes over. */
function housner(bw, h, A, f) { const r = Math.hypot(bw, h), a = Math.atan(bw / h), p2 = 3 * G / (4 * r), e = 1 - 1.5 * Math.sin(a) ** 2, dt = 1e-4; let th = 0, w = 0; for (let t = 0; t < 4; t += dt) { const u = t < 1 / f ? A * Math.sin(2 * Math.PI * f * t) : 0; if (!th && !w && Math.abs(u) <= G * Math.tan(a)) continue; const s = th > 0 || (!th && (w > 0 || (!w && u < 0))) ? 1 : -1, o = th; w += -p2 * (Math.sin(s * a - th) + u / G * Math.cos(s * a - th)) * dt; th += w * dt; if (o * th < 0) { w *= e; th = 0; } if (Math.abs(th) > 1.5) return true; } return false; }
const least = (goes) => { let lo = 0.05 * G, hi = 3 * G; for (let i = 0; i < 9; i++) { const m = (lo + hi) / 2; goes(m) ? (hi = m) : (lo = m); } return hi / G; };
test('a piece of furniture tips when the rocking equation says it should', () => {
  for (const [w, h, f] of [[0.3, 1.8, 1], [0.6, 2, 1], [0.45, 1.2, 1.5]]) {
    const want = least((A) => housner(w / 2, h / 2, A, f)), got = least((A) => run(R, alone(T('a', 'wardrobe', 3, 3, 0, { d: w, h, w: 1 })), wave(300, (t) => (t < 1 / f ? A * Math.sin(2 * Math.PI * f * t) : 0)), { vary: false, tail: 2.5, STEP: 1 / 120 }).fell.length > 0);
    assert.ok(Math.abs(got / want - 1) < 0.12, `${w} x ${h} at ${f} Hz: ${got.toFixed(2)} g, equation ${want.toFixed(2)} g`);
  }
});
test('a loaded shelf against a wall falls before the 0.77 g it took on the Kyoto shake table, but not at half of that', () => {
  const at = (g) => run(R, alone(T('a', 'bookcase', 3, 0.16, 0, { w: 0.9, d: 0.3, h: 1.8 })), wave(3000, (t) => g * G * Math.min(1, t / 4) * Math.sin(2 * Math.PI * 1.5 * t)), { vary: false, STEP: 1 / 120, chunk: 0.4 }).fell.includes('a');
  assert.equal(at(0.38), false); assert.equal(at(0.77), true);
});
const room = { w: 3.7, d: 3.5, h: 2.5, door: { wall: 2, at: 0.9 }, things: [T('t1', 'double', 1.8, 1.04, 0), T('t4', 'bookcase', 3.55, 1.05, 3), T('t7', 'bedside', 0.8, 0.2, 0)] };
test('the same shake gives the same answer, still rooms stay still, and straps hold', () => {
  const q = shake(recs[0], { storeys: 5, floor: 3 }), o = { seed: 1, STEP: 1 / 120, chunk: 0.4 }, a = run(R, room, q, o), c = run(R, room, q, { ...o, film: true });
  assert.ok(a.people.some(hurt)); assert.deepEqual(a.people, c.people); assert.deepEqual(a.fell, c.fell);
  const s = run(R, apply(room, { id: 't4', strap: true }), q, o); assert.ok(!s.fell.includes('t4')); assert.ok(s.straps.every((x) => x.pull > 0));
  const all = Object.keys(KINDS).filter((k) => !KINDS[k].onTop && !KINDS[k].wall); for (const k of all) { const still = run(R, alone(T('a', k, 3, KINDS[k].d / 2 + 0.01, 0)), wave(300, () => 0), { STEP: 1 / 120, vary: false }); assert.deepEqual(still.fell, [], k + ' fell by itself'); assert.ok(still.people.every((p) => !hurt(p))); }
});
test('upper floors move more, but not without limit', () => { for (const r of recs) { const g = peak(shake(r)), t = peak(shake(r, { storeys: 6, floor: 5 })); assert.ok(t > g * 0.6 && t < g * 4, `${r.site} ${g} ${t}`); } assert.equal(carry(recs[0].x, 50, 3, 0), recs[0].x); });
test('places suggested for the bed are places it fits', () => {
  const n = 37 * 35, h = heat([{ nx: 37, nz: 35, swept: Uint8Array.from({ length: n }, (_, i) => +(i % 37 > 18)) }]), m = moves(room, room.things[0], h);
  assert.ok(m.length); for (const c of m) { const r = { ...room, things: c.things }; for (const t of r.things) assert.ok(fits(r, t), `${c.say}: ${t.kind}`); }
});
test('standing near a bed is not lying on it', () => {
  const near = { ...room, things: [T('c', 'cot', 2.6, 1, 0), T('b', 'bookcase', 3.12, 1, 3, { strap: true })] };
  for (const k of [0, 5]) { const o = run(R, near, shake(recs[k]), { seed: 1, STEP: 1 / 120, chunk: 0.4 }); assert.ok(!o.fell.includes('b')); assert.ok(o.people.every((p) => !p.pinned)); }
});
test('a child is hurt by less, bigger furniture weighs more, and a TV on drawers can be strapped', () => {
  const p = { head: 10, body: 0, pinned: 0 }; assert.equal(hurt(p), false); assert.equal(hurt({ ...p, small: true }), true);
  assert.ok(Math.abs(size({ kind: 'wardrobe', h: KINDS.wardrobe.h / 2 }).kg - KINDS.wardrobe.kg / 2) < 1e-9);
  const tv = T('v', 'tv', 0.25, 2.5, 1); assert.ok(nearWall({ ...room, things: [T('d', 'drawers', 0.25, 2.5, 1), tv] }, tv));
});
test('the bed is never moved to where a loose wardrobe would fall on the pillows', () => {
  const r = { ...room, things: [T('b', 'double', 1.8, 1.04, 0), T('w', 'wardrobe', 3.4, 2.7, 3)] }, calm = { share: new Float32Array(37 * 35), nx: 37, nz: 35 }, pillows = (o) => o.map((c) => c.things.find((t) => t.id === 'b')).filter((b) => b.turn === 3 && b.z > 2);
  assert.equal(pillows(moves(r, r.things[0], calm)).length, 0);
});
test('over many real shakes, a tall cupboard falls about as often as the rocking equation says', () => {
  const D = 0.3, H = 1.8, falls = (z, rate) => { const r = Math.hypot(D, H) / 2, a = Math.atan(D / H), p2 = 3 * G / (4 * r), e = 1 - 1.5 * Math.sin(a) ** 2, dt = 5e-4; let th = 0, w = 0; for (let t = 0; t < z.length / rate; t += dt) { const j = Math.floor(t * rate), u = -(z[j] + ((z[j + 1] ?? 0) - z[j]) * (t * rate - j)); if (!th && !w && Math.abs(u) <= G * Math.tan(a)) continue; const s = th > 0 || (!th && (w > 0 || (!w && u < 0))) ? 1 : -1, o = th; w += -p2 / G * (G * Math.sin(a * s - th) + u * Math.cos(a * s - th)) * dt; th += w * dt; if (o && o * th <= 0) { th = 0; w *= e; } if (Math.abs(th) > 0.8) return 1; } return 0; };
  let here = 0, want = 0; for (let k = 0; k < 104; k += 2) { const q = shake(recs[k >> 3], { turn: (k % 8) * Math.PI / 4 }); q.x = new Float32Array(q.n); q.up = new Float32Array(q.n); want += falls(q.z, q.rate); here += run(R, alone(T('a', 'wardrobe', 3, 3, 0, { d: D, h: H, w: 1 })), q, { vary: false, STEP: 1 / 120, chunk: 0.4 }).fell.length; }
  assert.ok(want > 20 && Math.abs(here / want - 1) < 0.13, `${here} fell, the equation says ${want}`);
});
test('a wardrobe that falls against a cot counts, even if the rails stop it, and straps prevent it', () => {
  const r = { ...room, things: [T('c', 'cot', 1.8, 0.65, 0), T('w', 'narrow', 2.75, 0.7, 3)] }; r.w = 3.03; let loose = 0, tied = 0;
  for (const k of [12, 18, 30, 76]) { const q = shake(recs[k >> 3], { turn: (k % 8) * Math.PI / 4, storeys: 5, floor: 3 }), o = { seed: k + 1, STEP: 1 / 120, chunk: 0.4 }; loose += run(R, r, q, o).people.some(hurt); tied += run(R, apply(r, { id: 'w', strap: true }), q, o).people.some(hurt); }
  assert.ok(loose >= 2 && !tied, `${loose} loose, ${tied} strapped`);
});
test('a strap comes off when the furniture leaves the wall', () => {
  const r = tidy({ ...room, things: [T('a', 'wardrobe', 2, 1.2, 0, { strap: true }), T('b', 'wardrobe', 2, 0.3, 0, { strap: true })] }); assert.equal(r.things[0].strap, undefined); assert.equal(r.things[1].strap, true);
});
