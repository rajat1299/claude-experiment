// Shakes a room. R is the Rapier physics engine, already started.
import { build } from './build.js';
import { size, toRoom, doorway, KINDS } from './things.js';

const G = 9.80665;
/** Joules. American rules for drones over people (14 CFR 107.120) draw the line at the harm done by 11 foot-pounds from something rigid. */
export const HURT = 15;
/** Newtons one strap or bracket holds before it starts to give. Each tall piece gets two. It has torn out after giving 3 cm. */
export const HOLDS = 1000;
/** Newtons per metre. A belt measured for a Japanese study (JAEE 7-4, 2007) had 400,000; lighter things get less, to keep the sums stable. */
const STIFF = 4e5;
export const CELL = 0.1;
/** Books are simulated in rows but land one at a time: a heavy hardback, in kilos. */
const BOOK = 1.2;

export const dice = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const quat = (yaw, tilt = 0) => { const a = Math.sin(yaw / 2), b = Math.cos(yaw / 2), c = Math.sin(tilt / 2), d = Math.cos(tilt / 2); return { x: b * c, y: a * d, z: -a * c, w: b * d }; };
const spin = (q, x, y, z) => { const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x); return [x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz, z + q.w * tz + q.x * ty - q.y * tx]; };

/**
 * room: {w, d, h, door, things}. quake: from motion.shake().
 * film: also keep where everything was, 60 times a second, and what hit what.
 */
export function run(R, room, quake, { seed = 1, film = false, vary = true, tail = 1.5, STEP = 1 / 240, chunk = 0.25 } = {}) {
  const rnd = dice(seed), wob = (v, by) => (vary ? v * (1 + (rnd() * 2 - 1) * by) : v);
  const world = new R.World({ x: 0, y: -G, z: 0 }); world.timestep = STEP;
  // By default the engine starts resisting 2 mm before things touch. That eats the energy of a rocking wardrobe, and it falls too rarely.
  world.integrationParameters.normalizedPredictionDistance = 0.0002;
  const grip = vary ? 0.35 + rnd() * 0.3 : 0.5; // furniture feet on floorboards, up to carpet
  const wall = (x, y, z, w, h, d) => world.createCollider(R.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y, z).setFriction(grip));
  const T = 0.5, tall = room.h || 2.5;
  wall(room.w / 2, -T / 2, room.d / 2, room.w + 2 * T, T, room.d + 2 * T);
  wall(room.w / 2, tall / 2, -T / 2, room.w, tall, T); wall(room.w / 2, tall / 2, room.d + T / 2, room.w, tall, T); wall(-T / 2, tall / 2, room.d / 2, T, tall, room.d); wall(room.w + T / 2, tall / 2, room.d / 2, T, tall, room.d);

  const plan = build(room, chunk), bodies = [], people = [], owner = new Map(), sleeper = new Map(), rails = [], events = new R.EventQueue(true);
  for (const [i, p] of plan.entries()) {
    const q = quat(p.yaw, p.tilt || 0), desc = p.fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic();
    const nudge = vary && !p.fixed && !p.hung ? 0.004 : 0, body = world.createRigidBody(desc.setTranslation(p.pos[0] + (rnd() - 0.5) * nudge, p.pos[1] + (p.hung || p.fixed ? 0 : 0.001), p.pos[2] + (rnd() - 0.5) * nudge).setRotation(q).setCanSleep(false).setCcdEnabled(!!p.loose));
    const all = p.parts.reduce((s, b) => s + b.kg, 0) || 1, kg = wob(p.kg, 0.2);
    for (const b of p.parts) {
      const c = world.createCollider(R.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.y, b.z).setMass(kg * b.kg / all).setFriction(p.loose ? 0.4 : grip).setRestitution(0.05).setActiveEvents(film || b.role === 'rail' ? R.ActiveEvents.COLLISION_EVENTS : 0), body);
      owner.set(c.handle, i); if (b.role === 'rail') rails.push(c.handle);
    }
    bodies.push(Object.assign({ i, p, body, kg }, { was: { l: { x: 0, y: 0, z: 0 }, a: { x: 0, y: 0, z: 0 } } }));
    // real cot rails can break, so something heavy coming down on them counts as coming down on the child
    for (const [k, who] of (p.people || []).entries()) {
      const me = { bed: p.thing, k, small: !!KINDS[p.kind].small, head: 0, body: 0, by: null, when: 0, pinned: 0 }; people.push(me);
      const mark = (c, part) => { owner.set(c.handle, i); sleeper.set(c.handle, { me, part }); };
      mark(world.createCollider(R.ColliderDesc.ball(who.r).setTranslation(...who.head).setMass(4).setFriction(0.6).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), body), 'head');
      const b = who.body; mark(world.createCollider(R.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.y, b.z).setMass(40).setFriction(0.6).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), body), 'body');
      for (const h of rails.splice(0)) sleeper.set(h, { me, part: 'body', rail: true });
    }
  }

  // straps: two short ties from the top back corners to the wall, slack until they are pulled
  const straps = [];
  for (const b of bodies) {
    const t = room.things.find((o) => o.id === b.p.thing), s = size(t);
    if (!b.p.strap || b.p.fixed || b.p.hung) continue;
    const top = Math.max(...b.p.parts.map((q) => q.y + q.h / 2)) - 0.04, back = s.leans ? 0 : -s.d / 2;
    for (const side of [-1, 1]) { const at = [side * s.w * 0.4, top, back], o = b.body.translation(), r = spin(b.body.rotation(), ...at); straps.push({ b, at, to: [o.x + r[0], o.y + r[1], o.z + r[2]], pull: 0, gave: 0, k: Math.min(STIFF, 2000 * (b.kg + bodies.reduce((m, q) => m + (q !== b && q.p.thing === b.p.thing ? q.kg : 0), 0))), broke: false }); }
  }
  // a picture on a hook stays until a jolt lifts it off; closed hooks don't let go
  const hung = bodies.filter((b) => b.p.hung).map((b) => { const slips = (vary ? 0.35 + 0.45 * rnd() : 0.5) * G, o = b.body.translation(); b.body.setBodyType(R.RigidBodyType.Fixed, true); return { b, slips, keep: b.p.strap }; });

  const nx = Math.ceil(room.w / CELL), nz = Math.ceil(room.d / CELL), swept = new Uint8Array(nx * nz);
  const probes = bodies.map((b) => { // points all over the piece, to see what floor it sweeps as it comes down
    return b.p.bed || b.p.fixed || b.kg < 3 ? null : surface(b.p.parts);
  });
  function surface(parts) { const out = [];
    for (const q of parts) { const n = [q.w, q.h, q.d].map((v) => Math.max(1, Math.ceil(v / 0.12))); for (let i = 0; i <= n[0]; i++) for (let j = 0; j <= n[1]; j++) for (let k = 0; k <= n[2]; k++) if (i === 0 || j === 0 || k === 0 || i === n[0] || j === n[1] || k === n[2]) out.push([q.x + q.w * (i / n[0] - 0.5), q.y + q.h * (j / n[1] - 0.5), q.z + q.d * (k / n[2] - 0.5)]); }
    return out;
  }
  /** Energy behind a moving piece at a point, allowing for it turning out of the way. */
  const punch = (b, l, a, rx, ry, rz) => {
    const vx = l.x + a.y * rz - a.z * ry, vy = l.y + a.z * rx - a.x * rz, vz = l.z + a.x * ry - a.y * rx, v = Math.hypot(vx, vy, vz); if (v < 0.2) return [0, vy];
    const I = b.I ||= (() => { const q = b.body.principalInertia(); return Math.max(1e-4, (q.x + q.y + q.z) / 3); })(), r2 = rx * rx + ry * ry + rz * rz, along = (rx * vx + ry * vy + rz * vz) / v, m = Math.min(b.p.kind === 'books' ? BOOK : 1e9, 1 / (1 / b.kg + Math.max(0, r2 - along * along) / I)); return [0.5 * m * v * v, vy];
  };

  const lead = Math.round(0.35 / STEP), n = lead + Math.round((quake.n / quake.rate + tail) / STEP), frames = film ? [] : null, bangs = [];
  let bodyFrames = 0;
  for (let i = 0; i < n; i++) {
    const t = (i - lead) * STEP, f = t * quake.rate, j = Math.floor(f), u = f - j, at = (s) => (j < 0 || j + 1 >= quake.n ? 0 : s[j] + (s[j + 1] - s[j]) * u);
    const ax = at(quake.x), az = at(quake.z), up = at(quake.up);
    world.gravity = { x: -ax, y: -G - up, z: -az }; // sitting in the moving room, the shaking feels like gravity tipping
    for (const h of hung) if (!h.keep && !h.off && Math.max(Math.hypot(ax, az), -up) > h.slips) { h.off = true; h.b.body.setBodyType(R.RigidBodyType.Dynamic, true); }
    for (const b of bodies) if (!b.p.fixed) { b.was.l = b.body.linvel(); b.was.a = b.body.angvel(); if (b.tied) { b.body.resetForces(true); b.body.resetTorques(true); } }
    for (const s of straps) {
      if (s.broke) continue; s.b.tied = true;
      const o = s.b.body.translation(), r = spin(s.b.body.rotation(), ...s.at), p = [o.x + r[0], o.y + r[1], o.z + r[2]], d = [s.to[0] - p[0], s.to[1] - p[1], s.to[2] - p[2]], far = Math.hypot(...d), slack = 0.01;
      if (far <= slack) continue;
      const v = s.b.body.velocityAtPoint({ x: p[0], y: p[1], z: p[2] }), out = -(v.x * d[0] + v.y * d[1] + v.z * d[2]) / far, k = s.k, tug = k * (far - slack - s.gave); if (tug > HOLDS) s.gave = far - slack - HOLDS / k;
      const F = Math.min(HOLDS, Math.max(0, tug + 0.1 * Math.sqrt(k * s.b.kg) * out));
      s.pull = Math.max(s.pull, F); if (s.gave > 0.03) { s.broke = true; if (film) bangs.push({ t, e: 5, kind: 'strap', at: p }); continue; }
      s.b.body.addForceAtPoint({ x: d[0] / far * F, y: d[1] / far * F, z: d[2] / far * F }, { x: p[0], y: p[1], z: p[2] }, true);
    }
    world.step(events);
    events.drainCollisionEvents((c1, c2, started) => {
      if (!started || i < lead) return;
      for (const [mine, other] of [[c1, c2], [c2, c1]]) {
        const who = sleeper.get(mine), o = bodies[owner.get(other)]; if (!who || !o || o.p.people || (who.rail && o.kg < 15)) continue;
        const c = world.getCollider(mine), near = world.getCollider(other).projectPoint(c.translation(), true)?.point; if (!near) continue;
        const m = o.body.worldCom(), [e] = punch(o, o.was.l, o.was.a, near.x - m.x, near.y - m.y, near.z - m.z);
        if (e > who.me[who.part]) { if (e > Math.max(who.me.head, who.me.body)) { who.me.by = o.p.thing; who.me.with = o.p.kind; who.me.when = t; } who.me[who.part] = e; }
      }
      if (film) { const a = bodies[owner.get(c1)], b = bodies[owner.get(c2)]; let e = 0, where = null, what = null; for (const o of [a, b]) if (o && !o.p.fixed) { const v = o.was.l, w = o.was.a, m = 0.5 * o.kg * (v.x ** 2 + v.y ** 2 + v.z ** 2) + 0.15 * o.kg * (w.x ** 2 + w.y ** 2 + w.z ** 2) * 0.3; if (m > e) { e = m; what = o; } } if (e > 0.6) { const o = what.body.translation(); bangs.push({ t, e, kind: what.p.kind, at: [o.x, o.y, o.z], soft: !!(a?.p.people || b?.p.people) }); } }
    });
    if (i >= lead && i % Math.round(0.025 / STEP) === 0) for (const b of bodies) {
      const pts = probes[b.i]; if (!pts) continue; const l = b.body.linvel(), a = b.body.angvel(); if (l.x * l.x + l.y * l.y + l.z * l.z + a.x * a.x + a.y * a.y + a.z * a.z < 0.6) continue;
      const o = b.body.translation(), q = b.body.rotation(), m = b.body.worldCom();
      for (const p of pts) { const r = spin(q, ...p), y = o.y + r[1]; if (y > 0.9) continue; const x = o.x + r[0], z = o.z + r[2], [e, vy] = punch(b, l, a, x - m.x, y - m.y, z - m.z); if (vy < -0.6 && e >= HURT) { const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL); if (cx >= 0 && cz >= 0 && cx < nx && cz < nz) swept[cz * nx + cx] = 1; } }
    }
    if (film && i % Math.round(1 / 60 / STEP) === 0) { const f = new Float32Array(bodies.length * 7); bodies.forEach((b, k) => { const o = b.body.translation(), q = b.body.rotation(); f.set([o.x, o.y, o.z, q.x, q.y, q.z, q.w], k * 7); }); frames.push(f); }
  }

  // afterwards: who has something heavy on them, what fell, and can the door be reached
  const load = new Map(); // newtons pressing on each sleeper, by piece: real touches only
  for (const [handle, { me, rail }] of sleeper) { const mine = world.getCollider(handle); world.contactPairsWith(mine, (c) => { const o = bodies[owner.get(c.handle)]; if (!o || o.p.people || o.kg < (me.small && !rail ? 5 : 15)) return; const r = o.body.rotation(); if (rail && 1 - 2 * (r.x * r.x + r.z * r.z) > 0.98) return; /* only standing beside it */ world.contactPair(mine, c, (m) => { let f = 0; for (let i = 0; i < m.numContacts(); i++) f += m.contactImpulse(i) / STEP; const k = o.i + ':' + people.indexOf(me); load.set(k, (load.get(k) || 0) + f); }); }); }
  for (const [k, f] of load) { const [i, j] = k.split(':'), me = people[j]; if (f < (me.small ? 40 : 100)) continue; me.pinned = 1; if (Math.max(me.head, me.body) < HURT) { me.by = bodies[i].p.thing; me.with = bodies[i].p.kind; me.when = n * STEP - lead * STEP - tail; } }
  const fell = new Set(), [x0, z0, x1, z1] = doorway(room); let blocked = 0;
  const side = room.door.wall % 2, shut = new Uint8Array(Math.round((side ? z1 - z0 : x1 - x0) / 0.05));
  for (const b of bodies) {
    if (b.p.fixed) continue;
    const o = b.body.translation(), q = b.body.rotation(), up = 1 - 2 * (q.x * q.x + q.z * q.z);
    if (b.p.hung ? hung.some((h) => h.b === b && h.off) : b.p.loose || KINDS[b.p.kind]?.onTop ? b.p.pos[1] - o.y > 0.2 || (KINDS[b.p.kind]?.onTop && (up < 0.7 || Math.hypot(b.p.pos[0] - o.x, b.p.pos[2] - o.z) > 0.6)) : up < (b.p.tilt ? 0.8 : 0.7)) fell.add(b.p.thing + (b.p.kind === 'books' ? ':books' : ''));
    if (b.kg >= 12) for (const p of probes[b.i] || surface(b.p.parts)) { const r = spin(q, ...p), x = o.x + r[0], z = o.z + r[2]; if (x > x0 && x < x1 && z > z0 && z < z1 && o.y + r[1] < 1.9) shut[Math.min(shut.length - 1, Math.floor((side ? z - z0 : x - x0) / 0.05))] = 1; }
  }
  // a gap of half a metre is enough to get out through
  { let gap = 0, best = 0; for (const s of shut) best = Math.max(best, (gap = s ? 0 : gap + 1)); blocked = +(best * 0.05 < 0.5); }
  const out = { people: people.map((p) => ({ ...p })), fell: [...fell], blocked, swept, nx, nz, straps: straps.map((s) => ({ thing: s.b.p.thing, pull: s.pull, broke: s.broke })), peak: 0 };
  if (film) Object.assign(out, { frames, fps: 60, lead: lead * STEP, bangs, plan });
  events.free(); world.free();
  return out;
}
/** Was anyone in this bed badly hit, or trapped? A small child is taken to be hurt by half as much; that is a judgement, not a measurement. */
export const hurt = (p) => { const k = p.small ? 0.5 : 1; return p.head >= HURT * k || p.body >= HURT * 2 * k || p.pinned > 0; };

/** Something came down on them, but less hard than that. */
export const touched = (p) => { const k = p.small ? 0.5 : 1; return !hurt(p) && (p.head >= 2 * k || p.body >= 4 * k); };
