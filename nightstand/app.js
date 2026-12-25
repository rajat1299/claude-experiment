import { KINDS, size, footprint, fits, inside, under, doorway } from './src/things.js';
import { makeScene } from './src/scene.js';
import { crew, Dropped, isBad, heat, ideas, apply, sample, nearWall } from './src/crowd.js';
import { hurt, HURT } from './src/sim.js';
import { makeSound } from './src/noise.js';

const $ = (id) => document.getElementById(id), calm = matchMedia('(prefers-reduced-motion: reduce)');
const T = (id, kind, x, z, turn, more) => ({ id, kind, x, z, turn, ...more });
const EXAMPLE = { w: 3.7, d: 3.5, h: 2.5, storeys: 5, floor: 3, door: { wall: 2, at: 0.9 }, things: [T('t1', 'double', 1.8, 1.04, 0), T('t2', 'wardrobe', 3.4, 2.3, 3), T('t3', 'suitcase', 3.4, 2.3, 3), T('t4', 'bookcase', 3.55, 1.05, 3), T('t5', 'drawers', 0.25, 2.55, 1), T('t6', 'tv', 0.25, 2.55, 1), T('t7', 'bedside', 0.8, 0.2, 0), T('t8', 'lamp', 0.8, 0.2, 0), T('t9', 'picture', 1.8, 0.016, 0)] };

// ---- the room, kept ----
/** Only take in a room that makes sense: links come from other people. */
function sound(r) {
  const n = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
  if (!r || !Array.isArray(r.things)) return null;
  const out = { w: n(r.w, 2, 6, 3.7), d: n(r.d, 2, 6, 3.5), h: 2.5, storeys: Math.round(n(r.storeys, 1, 40, 2)), floor: 0, door: { wall: Math.round(n(r.door?.wall, 0, 3, 2)), at: n(r.door?.at, 0, 6, 0.2) }, things: [] };
  out.floor = Math.round(n(r.floor, 0, out.storeys - 1, 0)); out.door.at = Math.min(out.door.at, (out.door.wall % 2 ? out.d : out.w) - 0.9);
  for (const t of r.things.slice(0, 24)) { const k = Object.hasOwn(KINDS, t?.kind) && KINDS[t.kind]; if (!k) continue; const o = { id: 't' + (out.things.length + 1), kind: t.kind, x: n(t.x, 0, 6, 1), z: n(t.z, 0, 6, 1), turn: Math.round(n(t.turn, 0, 3, 0)) }; if (t.strap === true) o.strap = true; if (t.w) o.w = n(t.w, k.w * 0.5, k.w * 1.8, k.w); if (t.h) o.h = n(t.h, k.h * 0.5, Math.min(2.35, k.h * 1.3), k.h); if (inside(out, o)) out.things.push(o); }
  return out;
}
const pack = (r) => btoa(unescape(encodeURIComponent(JSON.stringify({ ...r, things: r.things.map(({ id, ...t }) => ({ ...t, x: +t.x.toFixed(3), z: +t.z.toFixed(3) })) })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unpack = (s) => { try { return sound(JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))))); } catch { return null; } };
const keep = { get: () => { try { return sound(JSON.parse(localStorage.getItem('nightstand'))); } catch { return null; } }, set: (r) => { try { localStorage.setItem('nightstand', JSON.stringify(r)); } catch { /* private window */ } } };
let room = unpack((location.hash.match(/^#room=([\w-]+)/) || [])[1] || '') || keep.get() || structuredClone(EXAMPLE), nextId = 100, picked = null;

const scene = makeScene($('room')), noise = makeSound();
let quakes, team, outs = [], round = 0, film = null, playing = null, mapOn = false, lastK = 0;
const the = (id) => { const t = room.things.find((o) => o.id === id); return t ? KINDS[t.kind].name.toLowerCase() : 'something'; };

// ---- drawing ----
let dirty = true; const paint = () => { dirty = true; };
function redraw(plan) { scene.furnish(room, plan); scene.mark(picked); showMap(); paint(); }
function showMap() { const h = mapOn && outs.length ? heat(outs.filter(Boolean)) : null; h ? scene.paintHeat(h.share, h.nx, h.nz) : scene.paintHeat(null); paint(); }
new ResizeObserver(() => { scene.resize(); drawTrace(); paint(); }).observe($('stage'));

/** The recording along the bottom, with a mark for now. */
function drawTrace(at = -1) {
  const c = $('trace'), g = c.getContext('2d'), k = Math.min(devicePixelRatio, 2); c.width = c.clientWidth * k; c.height = 64 * k; if (!film || !playing) return;
  const a = film.trace, mid = c.height / 2, top = a.reduce((m, v) => Math.max(m, Math.abs(v)), 1); g.lineWidth = 1.3 * k; const X = (i) => i / a.length * c.width;
  for (const [from, to, col] of [[0, at, '#f3c969'], [at, a.length, '#4d7f73']]) { g.strokeStyle = col; g.beginPath(); for (let i = Math.max(0, Math.floor(from)); i < Math.min(a.length, to); i++) g.lineTo(X(i), mid - a[i] / top * mid * 0.92); g.stroke(); }
}

function loop() {
  requestAnimationFrame(loop);
  if (playing) step(performance.now());
  if (dirty) { dirty = false; scene.draw(); }
}

// ---- playing a shake ----
const BLOW = (e) => { const cm = Math.round(e / (2 * 9.8) * 10) * 10; return cm >= 300 ? `like a 10 kg weight dropped from ${(e / 98).toFixed(1)} m` : `like a 2 kg weight dropped from ${cm >= 100 ? (cm / 100).toFixed(1) + ' m' : cm + ' cm'}`; };
async function watch(k) {
  stop(); pick(null); lastK = k; const mine = ++round2; $('go').disabled = true; $('tell').textContent = 'Working out what falls…'; lit(k);
  const r = quakes.records[k >> 3];
  try { film = await team.ask(task(room, k, true), { first: true }); } catch (e) { if (!(e instanceof Dropped)) { console.error(e); $('tell').textContent = e.message; } return; } finally { $('go').disabled = false; }
  if (mine !== round2) return;
  redraw(film.plan); mapOn && scene.paintHeat(null); noise.start(film); $('again').hidden = true; $('go').textContent = 'Stop';
  const worst = film.people.filter(hurt).sort((a, b) => a.when - b.when)[0], n = film.trace.length / film.rate;
  playing = { t: -film.lead * 0.9, last: performance.now(), next: 0, worst, end: film.frames.length / film.fps - film.lead, said: `${r.name} ${r.year}, magnitude ${r.mag}, as recorded at ${r.place}.` };
  $('tell').textContent = playing.said; $('stage').scrollIntoView({ block: 'nearest' });
}
let round2 = 0;
function step(now) {
  const p = playing; if (!p) return;
  let dt = Math.min(0.1, (now - p.last) / 1000); p.last = now;
  const slow = p.worst && !calm.matches && p.t > p.worst.when - 0.45 && p.t < p.worst.when + 0.35 ? 0.3 : 1; p.t += dt * slow;
  const i = p.t * film.rate, at = (a) => (i < 0 || i >= a.length - 1 ? 0 : a[Math.floor(i)] + (a[Math.floor(i) + 1] - a[Math.floor(i)]) * (i % 1)), off = calm.matches ? null : film.path.map(at);
  scene.frame(film, (p.t + film.lead) * film.fps, off); scene.night(Math.min(1, (p.t + film.lead) * 3)); drawTrace(i); noise.now(p.t, i, slow);
  while (p.next < film.bangs.length && film.bangs[p.next].t <= p.t) noise.bang(film.bangs[p.next++]);
  if (p.worst && !p.told && p.t >= p.worst.when) { p.told = true; $('tell').textContent = verdict(film, p.worst); }
  paint(); if (p.t >= p.end) finish();
}
function verdict(f, w) {
  const e = Math.max(w.head, w.body), where = w.head >= HURT ? 'on the head' : 'across the body', books = w.with === 'books';
  return `${books ? 'A book from the ' + the(w.by) : cap('the ' + the(w.by))} hits the person in bed ${where} after ${w.when.toFixed(1)} seconds${e >= HURT ? ', ' + BLOW(e) : ''}.`;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1), list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1));
function finish() {
  const f = film, w = playing.worst, fell = [...new Set(f.fell.map((s) => (s.endsWith(':books') ? 'books' : 'the ' + the(s))))]; playing = null; noise.stop(); scene.still(); scene.night(0.25); drawTrace(); $('go').textContent = 'Shake it another way'; $('again').hidden = false;
  const more = [f.people.some((p) => p.pinned) && 'Someone is left with something heavy on top of them.', f.blocked && 'The way to the door is blocked.', f.straps.some((s) => s.broke) && 'A strap tore out.'].filter(Boolean).join(' ');
  $('tell').textContent = `${w ? verdict(f, w) : fell.length ? `Nobody is badly hit. ${cap(list(fell))} came down.` : 'Nothing falls. You sleep through the worst of it.'} ${more}`; paint();
}
function stop() { if (playing) { playing = null; noise.stop(); scene.still(); drawTrace(); } round2++; $('go').textContent = 'Shake it'; }
/** Back to how the room stands before anything happens. */
function reset() { if (film || playing) { stop(); film = null; scene.night(0); $('tell').textContent = ''; $('again').hidden = true; lit(-1); redraw(); } }

// ---- all 104 ----
const task = (r, k, film) => ({ room: { w: r.w, d: r.d, h: r.h, door: r.door, things: r.things }, storeys: r.storeys, floor: r.floor, k, film });
const lit = (k) => { for (const b of $('grid').querySelectorAll('button')) b.classList.toggle('on', +b.dataset.k === k); };
function drawGrid() {
  let html = '', was = ''; quakes.records.forEach((r, i) => { if (r.quake !== was) { was = r.quake; html += `<h3>${r.name} ${r.year} <span>magnitude ${r.mag}</span></h3>`; } html += `<span class="where">${r.place.replace(', Christchurch', '')}</span><span class="cells">${Array.from({ length: 8 }, (_, d) => `<button data-k="${i * 8 + d}" aria-label="${r.name}, ${r.place}, from direction ${d + 1}"></button>`).join('')}</span>`; });
  $('grid').innerHTML = html; $('grid').addEventListener('click', (e) => { const k = e.target.dataset?.k; if (k !== undefined) watch(+k); });
}
/** An order that spreads early answers over every recording. */
const ORDER = Array.from({ length: 104 }, (_, i) => (i % 13) * 8 + ((Math.floor(i / 13) * 3 + (i % 13)) % 8));
async function shakeAll() {
  const mine = ++round, group = 'g' + mine; team.drop('g' + (mine - 1)); outs = []; showMap(); keep.set(room); fixesWait();
  for (const b of $('grid').querySelectorAll('button')) b.className = b.classList.contains('on') ? 'on' : ''; tally();
  const beds = room.things.some((t) => KINDS[t.kind].bed); if (!beds) { $('score').innerHTML = '<small>Put a bed in the room to see who gets hit.</small>'; return; }
  try {
    await Promise.all(ORDER.map((k) => team.ask(task(room, k), { group }).then((o) => { if (mine !== round) return; outs.push(o); $('grid').querySelector(`[data-k="${k}"]`).classList.add(isBad(o) ? 'bad' : 'ok'); tally(); if (mapOn && outs.length % 13 === 0 && !playing) showMap(); })));
    if (mine === round) { showMap(); await findFixes(mine, group); }
  } catch (e) { if (!(e instanceof Dropped) && mine === round) { console.error(e); $('score').innerHTML = '<small></small>'; $('score').firstChild.textContent = e.message; } }
}
function tally() {
  const n = outs.filter(isBad).length, all = outs.length, doors = outs.filter((o) => o.blocked).length;
  $('score').innerHTML = `${all < 8 ? '…' : all < 104 ? Math.round(n / all * 100) + '%' : `${n} in 104`}<small>${all < 104 ? `Shaking the room 104 ways: ${all} done.` : `shakes would leave someone in bed badly hit.${doors > 2 ? ` In ${doors}, the way to the door ends up blocked.` : ''}`}</small>`;
}

// ---- the change that helps ----
const fixesWait = () => { $('fixes').innerHTML = ''; $('fixHead').textContent = 'What would help most'; $('fixSay').textContent = 'Once all 104 shakes are done, this tries changes one at a time and shakes the room again with each.'; };
async function findFixes(mine, group) {
  const bad = outs.filter(isBad).length; if (!bad) { $('fixHead').textContent = 'Leave it just like this'; $('fixSay').textContent = 'None of the 104 shakes badly hit anyone in bed.'; return; }
  const s = sample(outs), tries = ideas(room, outs).map((c) => ({ c, room: apply(room, c), left: null }));
  if (!tries.length) { $('fixSay').textContent = 'No strap or simple move would change this much. Try moving the heavy things away from the bed, or taking one out of the room.'; return; }
  $('fixSay').textContent = `Trying ${tries.length} changes, one at a time…`; let done = 0;
  const count = async (t, ks) => { let n = 0; await Promise.all(ks.map((k) => team.ask(task(t.room, k), { group }).then((o) => { n += isBad(o); }))); return n; };
  await Promise.all(tries.map(async (t) => {
    const [b, q] = await Promise.all([count(t, s.B), count(t, s.Q)]); if (mine !== round) return;
    t.left = Math.round(s.nB * b / s.B.length + (s.Q.length ? s.nQ * q / s.Q.length : 0)); done++; $('fixSay').textContent = `Trying ${tries.length} changes, one at a time… ${done} done.`; drawFixes(tries.filter((x) => x.left !== null), bad);
  }));
  if (mine !== round) return;
  const good = tries.filter((t) => t.left <= bad * 0.9 - 1); drawFixes(good, bad);
  $('fixHead').textContent = good.length ? (good[0].left <= bad * 0.5 ? cap(best(good).c.say) : 'What would help most') : 'No single change helps much';
  $('fixSay').textContent = good.length ? `Now it’s ${bad} bad shakes out of 104. Each line shows about how many would be left with only that change.` : 'Every strap and move tried here left it about the same. The room may need something heavy taken out.';
}
const best = (l) => [...l].sort((a, b) => a.left - b.left || !!a.c.ids - !!b.c.ids)[0];
function drawFixes(l, bad) {
  const box = $('fixes'); box.textContent = '';
  for (const t of [...l].sort((a, b) => a.left - b.left)) {
    const d = document.createElement('div'); d.className = 'fix'; d.innerHTML = '<h3></h3><div><div class="bar"><i></i></div><div class="small"></div></div><button>Do it</button>';
    d.querySelector('h3').textContent = t.c.say; d.querySelector('i').style.width = t.left / bad * 100 + '%'; d.querySelector('.small').textContent = `about ${t.left} left, from ${bad}`;
    d.querySelector('button').addEventListener('click', () => { room = { ...t.room, things: t.room.things.map((o) => ({ ...o })) }; changed(); $('stage').scrollIntoView({ block: 'center' }); }); box.append(d);
  }
}

// ---- arranging ----
let timer; const later = () => { round++; team?.drop('g' + (round - 1)); clearTimeout(timer); timer = setTimeout(shakeAll, 700); };
function changed() { film = null; stop(); scene.night(0); $('tell').textContent = ''; $('again').hidden = true; lit(-1); if (picked && !room.things.some((t) => t.id === picked)) picked = null; redraw(); panel(); later(); }
function pick(id) { picked = id; if (!playing) $('tell').textContent = ''; scene.mark(id); panel(); paint(); }
function panel() {
  const t = room.things.find((o) => o.id === picked), box = $('tool'); box.hidden = !t || !!playing;
  $('list').innerHTML = ''; for (const o of room.things) { const b = document.createElement('button'); b.textContent = KINDS[o.kind].name + (o.strap ? ', strapped' : ''); b.style.fontWeight = 500; if (o.id === picked) b.style.borderColor = 'var(--ink)'; b.addEventListener('click', () => { reset(); pick(o.id); $('stage').scrollIntoView({ block: 'nearest' }); }); $('list').append(b); }
  for (const [id, v] of [['fl', room.floor ? room.floor + 1 : 'ground'], ['st', room.storeys], ['rwv', room.w.toFixed(1) + ' m'], ['rdv', room.d.toFixed(1) + ' m']]) $(id).textContent = v; $('rw').value = room.w; $('rd').value = room.d;
  if (!t) return; const k = KINDS[t.kind], s = size(t); $('toolName').textContent = k.name;
  const sized = !k.bed && !k.onTop && !k.leans; $('wBox').hidden = !sized; $('hBox').hidden = !sized || !!k.wall;
  if (sized) { for (const [q, key] of [['tw', 'w'], ['th', 'h']]) { $(q).min = (k[key] * 0.5).toFixed(2); $(q).max = Math.min(key === 'w' ? 9 : 2.35, k[key] * (key === 'w' ? 1.8 : 1.3)).toFixed(2); $(q).value = s[key]; $(q + 'v').textContent = Math.round(s[key] * 100) + ' cm'; } }
  $('turn').hidden = !!k.wall; const can = t.kind === 'picture' ? ['Closed hooks', 'Open hook'] : t.kind === 'shelf' ? ['Add a lip', 'Take off the lip'] : k.bed || k.loose || k.open || t.kind === 'bedside' ? null : ['Strap to the wall', 'Take off the strap'];
  $('strap').hidden = !can; if (can) { $('strap').textContent = can[t.strap ? 1 : 0]; const far = !k.wall && !nearWall(room, t) && !t.strap; $('strap').disabled = far; $('strap').title = far ? 'Push it back against a wall first' : ''; }
}
/** Put t back against whichever wall is close, facing the room. */
function snap(t) {
  const k = KINDS[t.kind], s = size(t); if (k.onTop) return; const gaps = [t.z, t.x, room.d - t.z, room.w - t.x], reach = s.d / 2 + (k.bed ? 0.25 : 0.35);
  let i = gaps.indexOf(Math.min(...gaps)); if (gaps[t.turn] <= gaps[i] + 0.1) i = t.turn;
  if (gaps[i] < Math.max(reach, footprint(t)[i % 2 ? 'w' : 'd'] / 2 + 0.2)) { t.turn = i; const b = s.d / 2 + 0.01; if (i === 0) t.z = b; if (i === 1) t.x = b; if (i === 2) t.z = room.d - b; if (i === 3) t.x = room.w - b; }
  hold(t);
}
function hold(t) { const p = footprint(t); t.x = Math.max(p.w / 2, Math.min(room.w - p.w / 2, t.x)); t.z = Math.max(p.d / 2, Math.min(room.d - p.d / 2, t.z)); }
const free = (t) => fits(room, t);
/** Things standing on t. They go where it goes. */
const riders = (t) => (KINDS[t.kind].onTop || KINDS[t.kind].bed || KINDS[t.kind].wall ? [] : room.things.filter((o) => under(room, o) === t));

let drag = null; const cv = $('room');
cv.addEventListener('pointerdown', (e) => {
  if (playing) return; reset(); const hit = scene.pick(e), t = hit && room.things.find((o) => o.id === hit.id);
  if (t) { pick(t.id); drag = { t, y: hit.y, dx: t.x - hit.x, dz: t.z - hit.z, was: { ...t }, on: riders(t).map((o) => [o, o.x - t.x, o.z - t.z, o.turn - t.turn]), moved: false }; cv.style.cursor = 'grabbing'; } else { pick(null); drag = { look: true, x: e.clientX, y: e.clientY, yaw: scene.view.yaw, pitch: scene.view.pitch }; }
  if (t || e.pointerType === 'mouse') cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('touchmove', (e) => { if (drag?.t) e.preventDefault(); }, { passive: false });
cv.addEventListener('pointermove', (e) => {
  if (!drag) { if (e.pointerType === 'mouse' && !playing) cv.style.cursor = scene.pick(e) ? 'move' : 'grab'; return; }
  if (drag.look) { scene.view.yaw = drag.yaw - (e.clientX - drag.x) * 0.006; scene.view.pitch = Math.max(0.25, Math.min(1.5, drag.pitch + (e.clientY - drag.y) * 0.005)); return paint(); }
  const t = drag.t, k = KINDS[t.kind];
  if (k.wall) { const w = scene.onWall(e); if (!w) return; const s = size(t), b = s.d / 2 + 0.001; t.turn = w.turn; if (w.turn % 2) { t.x = w.turn === 1 ? b : room.w - b; t.z = w.along; } else { t.z = w.turn === 0 ? b : room.d - b; t.x = w.along; } hold(t); }
  else { const p = scene.onLevel(e, drag.y); if (!p) return; t.x = p.x + drag.dx; t.z = p.z + drag.dz; hold(t); snap(t); if (k.onTop) { const u = under(room, t); if (u) t.turn = u.turn; } }
  for (const [o, dx, dz, dt] of drag.on) { const a = (t.turn - drag.was.turn) * Math.PI / 2, c = Math.cos(a), s = Math.sin(a); o.x = t.x + dx * c + dz * s; o.z = t.z - dx * s + dz * c; o.turn = (t.turn + dt + 4) % 4; }
  drag.moved = true; redraw(); scene.mark(t.id, !free(t));
});
for (const n of ['pointerup', 'pointercancel']) cv.addEventListener(n, () => {
  if (drag?.t && drag.moved) { const t = drag.t; if (!free(t)) { Object.assign(t, drag.was); for (const [o, dx, dz, dt] of drag.on) Object.assign(o, { x: t.x + dx, z: t.z + dz, turn: (t.turn + dt + 4) % 4 }); $('tell').textContent = 'There’s no room for it there.'; redraw(); panel(); } else { if (t.strap && !KINDS[t.kind].wall && !nearWall(room, t)) delete t.strap; changed(); } }
  drag = null; cv.style.cursor = 'grab';
});
cv.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); scene.view.zoom = Math.max(0.8, Math.min(2.5, scene.view.zoom * Math.exp(-e.deltaY * 0.01))); paint(); }, { passive: false });
cv.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], t = room.things.find((o) => o.id === picked); if (!d) return; e.preventDefault();
  if (!t) { scene.view.yaw += d[0] * 0.1; scene.view.pitch = Math.max(0.25, Math.min(1.5, scene.view.pitch - d[1] * 0.08)); return paint(); }
  const was = { ...t }, on = riders(t); t.x += d[0] * 0.05; t.z += d[1] * 0.05; hold(t); if (!free(t)) return Object.assign(t, was); for (const o of on) { o.x += t.x - was.x; o.z += t.z - was.z; } changed();
});
$('turn').addEventListener('click', () => { const t = room.things.find((o) => o.id === picked), was = { ...t }, on = riders(t); for (let i = 1; i < 4; i++) { t.turn = (was.turn + i) % 4; t.x = was.x; t.z = was.z; hold(t); if (free(t)) { for (const o of on) Object.assign(o, { x: t.x, z: t.z, turn: t.turn }); if (!nearWall(room, t)) delete t.strap; return changed(); } } Object.assign(t, was); $('tell').textContent = 'There’s no room to turn it here.'; });
$('strap').addEventListener('click', () => { const t = room.things.find((o) => o.id === picked); t.strap ? delete t.strap : (t.strap = true); changed(); });
$('away').addEventListener('click', () => { const t = room.things.find((o) => o.id === picked), on = riders(t); room.things = room.things.filter((o) => o !== t && !on.includes(o)); changed(); });
for (const [q, key] of [['tw', 'w'], ['th', 'h']]) $(q).addEventListener('input', (e) => { const t = room.things.find((o) => o.id === picked), was = { ...t }; t[key] = +e.target.value; hold(t); if (!free(t)) { Object.assign(t, was); if (was[key] === undefined) delete t[key]; e.target.value = size(t)[key]; return; } changed(); });

/** Find somewhere for a new thing: on top of something suitable, along a wall, or anywhere. */
function place(kind) {
  const k = KINDS[kind], t = { id: 't' + nextId++, kind, x: 0, z: 0, turn: 0 }, s = size(t), taken = (o) => room.things.some((q) => KINDS[q.kind].wall && KINDS[o.kind].wall && q.turn === o.turn && Math.hypot(q.x - o.x, q.z - o.z) < 0.8);
  if (k.onTop) { const want = { tv: ['drawers', 'lowcase', 'desk', 'tallboy'], lamp: ['bedside', 'desk', 'drawers', 'lowcase'] }[kind] || ['wardrobe', 'narrow', 'bookcase', 'tallboy', 'drawers', 'desk'], on = room.things.filter((o) => want.includes(o.kind) && !riders(o).length).sort((a, b) => want.indexOf(a.kind) - want.indexOf(b.kind))[0]; return on ? Object.assign(t, { x: on.x, z: on.z, turn: on.turn }) : null; }
  for (const turn of k.bed ? [0, 1, 3, 2] : [1, 3, 0, 2]) { const L = turn % 2 ? room.d : room.w, b = s.d / 2 + (k.wall ? 0.001 : 0.01); for (let a = s.w / 2 + 0.02; a <= L - s.w / 2; a += 0.1) { Object.assign(t, { turn, x: turn === 1 ? b : turn === 3 ? room.w - b : a, z: turn === 0 ? b : turn === 2 ? room.d - b : a }); if (fits(room, t) && !taken(t)) return t; } }
  return null;
}
$('add').innerHTML = Object.entries(KINDS).map(([k, v]) => `<button data-kind="${k}">${v.name}</button>`).join('');
$('add').addEventListener('click', (e) => { const kind = e.target.dataset?.kind; if (!kind) return; reset(); if (room.things.length >= 24) return void ($('tell').textContent = 'That’s as much as this room can hold.'); const t = place(kind); if (!t) { $('stage').scrollIntoView({ block: 'center' }); $('tell').textContent = KINDS[kind].onTop ? `There’s nothing free to stand the ${KINDS[kind].name.toLowerCase()} on.` : 'There’s no free stretch of wall long enough for that. Move something first.'; return; } room.things.push(t); changed(); pick(t.id); $('stage').scrollIntoView({ block: 'center' }); });

function resize(key, v) { const was = structuredClone(room); room[key] = v; const L = room.door.wall % 2 ? room.d : room.w; room.door.at = Math.max(0.05, Math.min(room.door.at, L - 0.87)); for (const t of room.things) { const o = was.things.find((q) => q.id === t.id), p = footprint(t); if (key === 'w' && (t.turn === 3 || was.w - o.x < p.w / 2 + 0.1)) t.x = room.w - (was.w - o.x); if (key === 'd' && (t.turn === 2 || was.d - o.z < p.d / 2 + 0.1)) t.z = room.d - (was.d - o.z); } if (room.things.every(free)) return changed(); room = was; $('roomSay').textContent = 'The furniture needs that much space.'; panel(); }
$('rw').addEventListener('input', (e) => resize('w', +e.target.value)); $('rd').addEventListener('input', (e) => resize('d', +e.target.value));
$('rp').addEventListener('input', (e) => { const was = room.door, v = Math.min(3.999, e.target.value * 4), wall = Math.floor(v), L = wall % 2 ? room.d : room.w; room.door = { wall, at: 0.05 + (v - wall) * (L - 0.92) }; if (!room.things.every(free)) { room.door = was; return; } changed(); });
for (const [b, f] of [['fDown', () => room.floor--], ['fUp', () => room.floor++], ['sDown', () => room.storeys--], ['sUp', () => { room.storeys++; }]]) $(b).addEventListener('click', () => { f(); room.storeys = Math.max(1, Math.min(40, room.storeys)); room.floor = Math.max(0, Math.min(room.storeys - 1, room.floor)); changed(); });
$('empty').addEventListener('click', () => { room.things = []; changed(); }); $('sample').addEventListener('click', () => { room = structuredClone(EXAMPLE); changed(); });
$('share').addEventListener('click', async () => { const url = location.href.replace(/#.*/, '') + '#room=' + pack(room); try { await navigator.clipboard.writeText(url); $('roomSay').textContent = 'Copied. Whoever opens it sees this room.'; } catch { $('roomSay').textContent = url; } });
$('map').addEventListener('click', () => { mapOn = !mapOn; $('map').ariaPressed = mapOn; $('map').textContent = mapOn ? 'Hide where things land' : 'Show where things land'; if (mapOn) reset(); showMap(); });
$('mute').addEventListener('click', () => { const on = noise.toggle(); $('mute').textContent = on ? 'Sound on' : 'Sound off'; $('mute').ariaPressed = !on; });
let turnNext = 0; $('go').addEventListener('click', () => { if (playing) { reset(); return; } if ($('go').textContent.includes('another')) turnNext = (turnNext + 1) % 104; watch(ORDER[turnNext]); });
$('again').addEventListener('click', () => watch(lastK));

(async () => {
  scene.resize(); redraw(); panel(); loop();
  try {
    quakes = await (await fetch('data/quakes.json')).json();
    drawGrid(); team = crew(quakes, Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 3) - 1))); $('go').disabled = false; shakeAll();
  } catch (e) { console.error(e); $('score').innerHTML = '<small>The recordings didn’t load. Reload the page to try again.</small>'; }
})();
window.nightstand = { get room() { return room; }, get outs() { return outs; }, get film() { return film; }, get playing() { return playing; }, scene, watch };
