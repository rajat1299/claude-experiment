// Runs many shakes at once, adds them up, and looks for the change that helps most.
import { KINDS, size, footprint, fits, doorway, toRoom, under } from './things.js';
import { hurt } from './sim.js';

export function crew(quakes, n) {
  const idle = [], wait = [], busy = new Map(); let next = 1, dead = null;
  const feed = () => { while (idle.length && wait.length) { const w = idle.pop(), j = wait.shift(); busy.set(j.job, { ...j, w }); w.postMessage({ job: j.job, ...j.task }); } };
  for (let i = 0; i < n; i++) {
    const w = new Worker(new URL('../worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { const j = busy.get(data.job); busy.delete(data.job); idle.push(w); feed(); data.error ? j.no(new Error(data.error)) : j.yes(data.out); };
    w.onerror = (e) => { e.preventDefault?.(); dead = new Error('This browser couldn’t start the simulation.'); for (const j of [...busy.values(), ...wait]) j.no(dead); busy.clear(); wait.length = 0; };
    w.postMessage({ quakes }); idle.push(w);
  }
  return {
    /** first: jump the queue. group: a tag that drop() can cancel. */
    ask: (task, { first = false, group = null } = {}) => new Promise((yes, no) => { if (dead) return no(dead); const j = { job: next++, task, yes, no, group }; first ? wait.unshift(j) : wait.push(j); feed(); }),
    drop: (group) => { for (let i = wait.length; i--;) if (wait[i].group === group) { wait[i].no(new Dropped()); wait.splice(i, 1); } },
  };
}
export class Dropped extends Error {}

export const isBad = (o) => o.people.some(hurt);
/** Share of shakes in which something heavy came down on each patch of floor. */
export function heat(outs) { if (!outs.length) return null; const { nx, nz } = outs[0], s = new Float32Array(nx * nz); for (const o of outs) for (let i = 0; i < s.length; i++) s[i] += o.swept[i]; for (let i = 0; i < s.length; i++) s[i] /= outs.length; return { share: s, nx, nz }; }

export const nearWall = (room, it) => { const t = (KINDS[it.kind].onTop && under(room, it)) || it, p = footprint(t); return [t.z - p.d / 2, t.x - p.w / 2, room.d - t.z - p.d / 2, room.w - t.x - p.w / 2][it.turn] < 0.12; };
/** A strap only means something on furniture that stands against a wall. */
export const tidy = (room) => { for (const t of room.things) if (t.strap && !KINDS[t.kind].wall && !nearWall(room, t)) delete t.strap; return room; };
const WALLS = ['back', 'left', 'front', 'right'];
/** What can be done about one thing: a strap, or taking it away. */
export function remedy(room, t) {
  const k = KINDS[t.kind], the = k.name.toLowerCase(); if (k.bed) return null;
  if (t.kind === 'picture') return t.strap ? { id: t.id, drop: true, say: `Take down the ${the} over the bed` } : { id: t.id, strap: true, say: 'Hang the picture on hooks that close' };
  if (t.kind === 'shelf') return t.strap ? { id: t.id, drop: true, say: 'Take down the wall shelf' } : { id: t.id, strap: true, say: 'Put a lip on the wall shelf' };
  if (k.onTop && t.kind !== 'tv') return { id: t.id, drop: true, say: `Take the ${the} down off the ${under(room, t) ? KINDS[under(room, t).kind].name.toLowerCase() : 'furniture'}` };
  return !t.strap && nearWall(room, t) ? { id: t.id, strap: true, say: `Strap the ${the} to the ${room.things.filter((o) => o.kind === t.kind).length > 1 ? WALLS[t.turn] + ' ' : ''}wall` } : null;
}
export const apply = (room, c) => ({ ...room, things: c.things || room.things.filter((t) => !(c.drop && t.id === c.id)).map((t) => (c.strap && (c.id === t.id || c.ids?.includes(t.id)) ? { ...t, strap: true } : t)) });

/** Places the bed could go instead, calmest first. Bedside tables come along. */
export function moves(room, bed, h) {
  const sides = room.things.filter((t) => t.kind === 'bedside'), riders = room.things.filter((t) => KINDS[t.kind].onTop && sides.includes(under(room, t))), rest = room.things.filter((t) => t !== bed && !sides.includes(t) && !riders.includes(t)), s = size(bed), out = [];
  const score = (b) => { let sum = 0; for (let x = -s.w / 2 + 0.05; x < s.w / 2; x += 0.1) for (let z = -s.d / 2 + 0.05; z < s.d * 0.4; z += 0.1) { const [a, c] = toRoom(b, x, z), i = Math.floor(a / 0.1), j = Math.floor(c / 0.1); sum += (h.share[j * h.nx + i] || 0) * (z < -s.d / 2 + 0.5 ? 3 : 1); } return sum; };
  // how far something tall and unstrapped would lie over the pillows if it came straight forward
  const tall = room.things.filter((t) => { const q = size(t); return !t.strap && !q.bed && !q.wall && !q.onTop && q.h >= 1.2; });
  const reach = (b) => Math.max(0, ...tall.map((t) => { const q = size(t); let deep = 0; for (const e of [-0.4, 0, 0.4]) { const [x, z] = toRoom(b, e * s.w, -s.d / 2 + 0.25), a = t.turn * Math.PI / 2, dx = x - t.x, dz = z - t.z, side = dx * Math.cos(a) - dz * Math.sin(a), out = dx * Math.sin(a) + dz * Math.cos(a); if (Math.abs(side) < q.w / 2 + 0.15 && out > 0) deep = Math.max(deep, q.d / 2 + q.h - out); } return deep; })), now = reach(bed);
  for (let turn = 0; turn < 4; turn++) { const L = turn % 2 ? room.d : room.w; for (let a = s.w / 2 + 0.03; a <= L - s.w / 2 - 0.02; a += 0.1) {
    const back = s.d / 2 + 0.01, b = { ...bed, turn, x: turn === 1 ? back : turn === 3 ? room.w - back : a, z: turn === 0 ? back : turn === 2 ? room.d - back : a };
    const base = { ...room, things: [...rest, b] }; if (!fits(base, b)) continue;
    if (reach(b) > Math.max(0, now)) continue; // never advise a pillow under something tall and loose
    let ok = true; const placed = [];
    for (const [i, t] of sides.entries()) { const q = size(t), spots = [i ? 1 : -1, i ? -1 : 1].map((e) => { const [x, z] = toRoom(b, e * (s.w / 2 + q.w / 2 + 0.03), -s.d / 2 + q.d / 2); return { ...t, turn, x, z }; }).concat(t), spot = spots.find((c) => fits({ ...base, things: [...base.things, ...placed] }, c)); if (!spot) { ok = false; break; } placed.push(spot); }
    if (!ok) continue;
    const far = Math.hypot(b.x - bed.x, b.z - bed.z) + (b.turn !== bed.turn ? 0.5 : 0); if (far < 0.35) continue;
    out.push({ bed: b, far, score: score(b) + far * 0.01, things: [...rest, b, ...placed, ...riders.map((r) => { const on = under(room, r), to = placed[sides.indexOf(on)]; return { ...r, x: to.x, z: to.z, turn: to.turn }; })] });
  } }
  out.sort((a, b) => a.score - b.score); const best = [];
  for (const o of out) if (best.every((b) => b.bed.turn !== o.bed.turn || Math.hypot(b.bed.x - o.bed.x, b.bed.z - o.bed.z) > 0.8)) { best.push(o); if (best.length === 2) break; }
  return best.map((o) => ({ things: o.things, id: bed.id, say: `${o.bed.turn !== bed.turn ? 'Turn and move' : 'Move'} the ${room.things.filter((t) => KINDS[t.kind].bed).length > 1 ? KINDS[bed.kind].name.toLowerCase() : 'bed'}`, bed: o.bed }));
}

/** Everything worth trying, most suspicious first. */
export function ideas(room, outs) {
  const blame = new Map(); for (const o of outs) for (const p of o.people) if (hurt(p) && p.by) blame.set(p.by, (blame.get(p.by) || 0) + 1);
  const guilty = [...blame].sort((a, b) => b[1] - a[1]).map(([id]) => room.things.find((t) => t.id === id)).filter(Boolean), out = [];
  for (const t of guilty) { // what stands on a guilty piece, or under it, may be the cause
    for (const c of [t, under(room, t)]) { const r = c && remedy(room, c); if (r && !out.some((o) => o.id === r.id)) out.push(r); }
  }
  const all = room.things.filter((t) => remedy(room, t)?.strap); if (all.length > 1) out.splice(4, 0, { ids: all.map((t) => t.id), strap: true, say: all.some((t) => KINDS[t.kind].wall) ? 'Strap the furniture and secure what hangs on the wall' : 'Strap all the tall and heavy furniture to the wall' });
  const worst = room.things.filter((t) => KINDS[t.kind].bed).map((b) => [b, outs.filter((o) => o.people.some((p) => p.bed === b.id && hurt(p))).length]).sort((a, b) => b[1] - a[1])[0]?.[0];
  return [...out.slice(0, 5), ...(worst ? moves(room, worst, heat(outs)) : [])];
}
/** A few of the bad shakes and a few harmless ones: enough to judge a change by. */
export function sample(outs, bad = 20, good = 6) { const pick = (a, n) => a.filter((_, i) => Math.floor(i * n / a.length) !== Math.floor((i - 1) * n / a.length)).slice(0, n); const B = outs.filter(isBad), Q = outs.filter((o) => !isBad(o)); return { B: pick(B, bad).map((o) => o.k), Q: pick(Q, good).map((o) => o.k), nB: B.length, nQ: Q.length }; }
