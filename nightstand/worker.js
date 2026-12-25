// Shakes rooms away from the page, so it stays smooth.
import R from './vendor/rapier.mjs';
import { unpack, shake, travel, peak } from './src/motion.js';
import { run } from './src/sim.js';

let recs;
const up = R.init();
onmessage = async ({ data }) => {
  if (data.quakes) { recs = unpack(data.quakes); return; }
  const { job, room, storeys, floor, k, film } = data;
  try {
    await up;
    const q = shake(recs[Math.floor(k / 8)], { turn: (k % 8) * Math.PI / 4, storeys, floor }), out = run(R, room, q, { seed: k + 1, film, STEP: 1 / 120, chunk: 0.4 });
    out.peak = peak(q); out.k = k; const carry = [out.swept.buffer];
    if (film) { out.path = [travel(q.x, q.rate), travel(q.up, q.rate), travel(q.z, q.rate)]; out.trace = q.x.map((v, i) => (Math.abs(v) > Math.abs(q.z[i]) ? v : q.z[i])); out.rate = q.rate; carry.push(...out.frames.map((f) => f.buffer)); }
    postMessage({ job, out }, carry);
  } catch (e) { postMessage({ job, error: String(e?.message || e) }); }
};
