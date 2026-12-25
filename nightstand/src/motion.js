// The shaking: real recordings, turned to any direction, and carried up a building.
const G = 9.80665;

/** Unpack quakes.json into arrays of m/s2, sampled `rate` times a second. */
export function unpack(meta) {
  const buffer = Uint8Array.from(atob(meta.data), (c) => c.charCodeAt(0)).buffer;
  let at = 0;
  return meta.records.map((r) => {
    const part = () => { const a = Float32Array.from(new Int16Array(buffer, at, r.n), (v) => v * meta.unit); at += r.n * 2; return a; };
    return { ...r, rate: meta.rate, x: part(), y: part(), up: part() };
  });
}

/**
 * How a floor moves when the ground does. The building is an evenly built upright beam that
 * bends in shear, 5% damped, first three ways of swaying. The slow main sway gives way once it
 * is pushed past YIELD, as real frames and walls do, which caps what reaches the upper floors.
 * storeys: how tall; floor: 0 is the ground.
 * ponytail: every building is the same kind; add types if someone knows theirs.
 */
const YIELD = 0.5 * G, HARDEN = 0.05;
export function carry(ground, rate, storeys, floor) {
  if (!floor) return ground;
  const z = Math.min(1, floor / storeys), T1 = Math.max(0.1, 0.1 * storeys), m = 10, h = 1 / rate / m, out = Float32Array.from(ground);
  for (let n = 1; n <= 3; n++) {
    const k = 2 * n - 1, w = 2 * Math.PI * k / T1, w2 = w * w, c = 2 * 0.05 * w, share = 4 / (k * Math.PI) * Math.sin(k * Math.PI * z / 2), soft = n === 1 ? HARDEN : 1, top = YIELD * (1 - soft);
    let u = 0, v = 0, set = 0; // set: how far it has bent for good
    for (let i = 0; i < ground.length; i++) {
      const g0 = ground[Math.max(0, i - 1)], g1 = ground[i]; let sum = 0;
      for (let j = 1; j <= m; j++) {
        let pull = w2 * (1 - soft) * (u - set); if (soft < 1 && Math.abs(pull) > top) { set = u - Math.sign(pull) * top / (w2 * (1 - soft)); pull = Math.sign(pull) * top; }
        const a = -(g0 + (g1 - g0) * j / m) - c * v - w2 * soft * u - pull; v += h * a; u += h * v; sum += a;
      }
      out[i] += share * sum / m;
    }
  }
  return out;
}

/** One shake: a recording, turned by `turn` radians, `strength` times as strong, felt on a floor. */
export function shake(rec, { turn = 0, strength = 1, storeys = 1, floor = 0 } = {}) {
  const c = Math.cos(turn) * strength, s = Math.sin(turn) * strength, n = rec.x.length, x = new Float32Array(n), z = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = rec.x[i] * c - rec.y[i] * s; z[i] = rec.x[i] * s + rec.y[i] * c; }
  return { rate: rec.rate, n, x: carry(x, rec.rate, storeys, floor), z: carry(z, rec.rate, storeys, floor), up: rec.up.map((v) => v * strength) };
}

/** How far the floor has moved, for drawing: twice summed, slow drift taken out. */
export function travel(a, rate) {
  const out = new Float32Array(a.length), k = 1 - 1 / (rate * 3); let v = 0, d = 0;
  for (let i = 0; i < a.length; i++) { v = (v + a[i] / rate) * k; d = (d + v / rate) * k; out[i] = d; }
  return out;
}

export const peak = (s) => { let m = 0; for (let i = 0; i < s.n; i++) m = Math.max(m, Math.hypot(s.x[i], s.z[i])); return m / G; };
