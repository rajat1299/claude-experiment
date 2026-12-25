import { KINDS, size, footprint, fits, inside, under, doorway } from './src/things.js';
import { makeScene } from './src/scene.js';
import { crew, Dropped, isBad, heat, ideas, apply, sample, nearWall, tidy } from './src/crowd.js';
import { hurt, touched, HURT } from './src/sim.js';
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
  if (Array.isArray(r.plan)) out.plan = r.plan.filter((s) => typeof s === 'string' && /^(Strap|Take|Turn|Move|Hang|Put) [a-z’ ]{3,60}$/.test(s)).slice(0, 6);
  return tidy(out);
}
const pack = (r) => btoa(unescape(encodeURIComponent(JSON.stringify({ ...r, things: r.things.map(({ id, ...t }) => ({ ...t, x: +t.x.toFixed(3), z: +t.z.toFixed(3) })) })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unpack = (s) => { try { return sound(JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))))); } catch { return null; } };
const keep = { get: () => { try { return sound(JSON.parse(localStorage.getItem('nightstand'))); } catch { return null; } }, set: (r) => { try { localStorage.setItem('nightstand', JSON.stringify(r)); } catch { /* private window */ } } };
let room = unpack((location.hash.match(/^#room=([\w-]+)/) || [])[1] || '') || keep.get() || structuredClone(EXAMPLE), nextId = 100, picked = null, cleared = null, before = null;

const scene = makeScene($('room')), noise = makeSound();
let quakes, team, outs = [], round = 0, film = null, playing = null, mapOn = false, lastK = 0;
const the = (id) => { const t = room.things.find((o) => o.id === id); return t ? KINDS[t.kind].name.toLowerCase() : 'something'; };

// ---- drawing ----
let dirty = true; const paint = () => { dirty = true; };
/** In bed or looking in from outside. Only grown-ups' beds: nobody needs the view from a cot. */
let pillow = false; const bedOf = (w) => room.things.find((t) => KINDS[t.kind].bed && !KINDS[t.kind].small && (!w || t.id === w.bed));
function lie(w) { const b = pillow && ((w && bedOf(w)) || bedOf()); b ? scene.lie(b.id, w?.bed === b.id ? w.k : 0, playing ? [w?.by, ...room.things.filter((t) => { const s = size(t); return !s.bed && !s.wall && !s.onTop && s.h > 1.2; }).sort((x, y) => Math.hypot(x.x - b.x, x.z - b.z) - Math.hypot(y.x - b.x, y.z - b.z)).map((t) => t.id)] : []) : scene.lie(null); $('pillow').hidden = !bedOf(); $('pillow').textContent = pillow ? 'Back to the whole room' : 'Lie in the bed'; }
function redraw(plan) { scene.furnish(room, plan); lie(playing?.worst); scene.mark(picked); showMap(); paint(); }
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
const WHO = { double: 'someone in the double bed', single: 'whoever is in the single bed', child: 'the child in bed', cot: 'the baby in the cot' };
const who = (p) => WHO[room.things.find((t) => t.id === p.bed)?.kind] || 'someone in bed';
const BLOW = (e) => `as hard as a 2 kg weight dropped from ${e / 19.6 < 1 ? Math.round(e / 19.6 * 20) * 5 + ' cm' : (e / 19.6).toFixed(1) + ' m'}`;
async function watch(k) {
  stop(); pick(null); lastK = k; const mine = ++round2; $('go').disabled = true; $('tell').textContent = 'Working out what falls…'; lit(k);
  const r = quakes.records[k >> 3];
  try { film = await team.ask(task(room, k, true), { first: true }); } catch (e) { if (!(e instanceof Dropped)) { console.error(e); $('tell').textContent = e.message; } return; } finally { $('go').disabled = false; }
  if (mine !== round2) return;
  redraw(film.plan); mapOn && scene.paintHeat(null); noise.start(film); $('again').hidden = true; $('go').textContent = 'Stop';
  const worst = film.people.filter(hurt).sort((a, b) => a.when - b.when)[0] || film.people.filter(touched).sort((a, b) => a.when - b.when)[0], n = film.trace.length / film.rate;
  playing = { t: -film.lead * 0.9, last: performance.now(), next: 0, worst, end: film.frames.length / film.fps - film.lead, said: `${r.name} ${r.year}, magnitude ${r.mag}, as recorded at ${r.place}.` };
  lie(worst); $('stage').classList.remove('hit'); $('tell').textContent = playing.said; $('stage').scrollIntoView({ block: 'nearest' });
}
let round2 = 0;
function step(now) {
  const p = playing; if (!p) return;
  let dt = Math.min(0.1, (now - p.last) / 1000); p.last = now;
  const slow = p.worst && !calm.matches && p.t > p.worst.when - 0.45 && p.t < p.worst.when + 0.35 ? 0.3 : 1; p.t += dt * slow;
  const i = p.t * film.rate, at = (a) => (i < 0 || i >= a.length - 1 ? 0 : a[Math.floor(i)] + (a[Math.floor(i) + 1] - a[Math.floor(i)]) * (i % 1)), off = calm.matches ? null : film.path.map(at);
  scene.frame(film, (p.t + film.lead) * film.fps, off); scene.night(Math.min(1, (p.t + film.lead) * 3)); drawTrace(i); noise.now(p.t, i, slow);
  while (p.next < film.bangs.length && film.bangs[p.next].t <= p.t) noise.bang(film.bangs[p.next++]);
  if (p.worst && !p.told && p.t >= p.worst.when) { p.told = true; if (pillow && hurt(p.worst) && bedOf(p.worst)) $('stage').classList.add('hit'); $('tell').textContent = verdict(film, p.worst); }
  if (pillow && p.told && hurt(p.worst) && p.t > p.worst.when + 1) { pillow = false; lie(); $('stage').classList.remove('hit'); } // step out of bed to see what happened
  paint(); if (p.t >= p.end) finish();
}
function verdict(f, w) {
  const e = Math.max(w.head, w.body), k = w.small ? 0.5 : 1, t = room.things.find((o) => o.id === w.by), kg = t ? size(t).kg : 0, books = w.with === 'books';
  if (touched(w)) return `${books ? 'A book' : cap('the ' + the(w.by))} lands on ${who(w)}. It isn’t hard enough to count as badly hit here${['picture', 'mirror', 'lamp'].includes(w.with) ? ', but glass can still cut' : ''}.`;
  if (t && kg >= 15 && room.things.find((o) => o.id === w.bed)?.kind === 'cot') return `${cap('the ' + the(w.by))}, about ${Math.round(kg / 5) * 5} kg, ${e < HURT * k ? 'ends up lying on the cot' : `comes down on the cot after ${w.when.toFixed(1)} seconds`}.`;
  if (e < HURT * k) return `${cap('the ' + the(w.by))} ends up lying on ${who(w)}.`;
  return `${books ? 'A book from the ' + the(w.by) : cap('the ' + the(w.by))}${!books && kg >= 20 ? `, about ${Math.round(kg / 5) * 5} kg,` : ''} hits ${who(w)} ${w.head >= HURT * k ? 'on the head' : 'across the body'} after ${w.when.toFixed(1)} seconds${books || kg < 20 ? ', ' + BLOW(e) : ''}.`;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1), list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1));
function finish() {
  $('stage').classList.remove('hit');
  const f = film, w = playing.worst, fell = [...new Set(f.fell.map((s) => (s.endsWith(':books') ? 'books' : 'the ' + the(s))))]; playing = null; noise.stop(); scene.still(); scene.night(0.25); drawTrace(); $('go').textContent = 'Next shake'; $('again').hidden = false;
  const more = [f.people.some((p) => p.pinned && Math.max(p.head, p.body) >= HURT) && 'It stays on top of them.', f.blocked && 'The way out of the door is blocked.', f.straps.some((s) => s.broke) && 'A strap tore out.'].filter(Boolean).join(' ');
  $('tell').textContent = `${w ? verdict(f, w) : fell.length ? `Nothing lands on anyone. ${cap(list(fell))} came down.` : 'Nothing heavy falls.'} ${more}`; paint();
}
function stop() { $('stage').classList.remove('hit'); if (playing) { playing = null; noise.stop(); scene.still(); drawTrace(); } round2++; $('go').textContent = 'Shake it'; }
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
  for (const b of $('grid').querySelectorAll('button')) b.className = b.classList.contains('on') ? 'on' : ''; tally(); strapSay();
  const beds = room.things.some((t) => KINDS[t.kind].bed); if (!beds) { $('score').innerHTML = '<small>Put a bed in the room to see who gets hit.</small>'; $('beds').innerHTML = ''; return; }
  try {
    await Promise.all(ORDER.map((k) => team.ask(task(room, k), { group }).then((o) => { if (mine !== round) return; outs.push(o); $('grid').querySelector(`[data-k="${k}"]`).classList.add(isBad(o) ? 'bad' : o.people.some(touched) ? 'some' : 'ok'); tally(); if (mapOn && outs.length % 13 === 0 && !playing) showMap(); })));
    if (mine === round) { showMap(); strapSay(); await findFixes(mine, group); }
  } catch (e) { if (!(e instanceof Dropped) && mine === round) { console.error(e); $('score').innerHTML = '<small></small>'; $('score').firstChild.textContent = e.message; } }
}
function tally() {
  const n = outs.filter(isBad).length, all = outs.length, doors = outs.filter((o) => o.blocked).length, beds = room.things.filter((t) => KINDS[t.kind].bed);
  $('score').innerHTML = `${all < 104 ? n : `${n} in 104`}<small>${all < 104 ? `bad shakes in the first ${all}. Working through 104…` : `shakes would badly hit someone.${doors > 2 ? ` In ${doors}, you couldn’t get out of the door.` : ''}`}</small>`;
  $('beds').innerHTML = beds.map((t) => {
    const mine = (f) => outs.filter((o) => o.people.some((p) => p.bed === t.id && f(p))).length, m = mine(hurt), l = outs.filter((o) => { const ps = o.people.filter((p) => p.bed === t.id); return !ps.some(hurt) && ps.some(touched); }).length;
    return `<div><strong>${KINDS[t.kind].name}</strong> <span><b class="${m ? '' : 'fine'}">${m ? `badly hit in ${m}` : all < 104 ? 'not badly hit so far' : 'never badly hit'}</b>${l ? `, something lands less hard in ${l}` : m ? '' : ', nothing lands in it'}</span></div>`; }).join('');
}

/** How hard the straps were pulled over all 104 shakes, in kilos hanging from each one. */
function strapSay() {
  const l = room.things.filter((t) => t.strap && !KINDS[t.kind].wall).map((t) => { const s = outs.flatMap((o) => o.straps.filter((q) => q.thing === t.id)), torn = outs.filter((o) => o.straps.some((q) => q.thing === t.id && q.broke)).length; return { t, torn, kg: Math.max(10, Math.round(Math.max(0, ...s.map((q) => q.pull)) / 100) * 10) }; });
  $('hold').hidden = !l.length || outs.length < 104; $('holdList').textContent = '';
  for (const { t, torn, kg } of l) { const li = document.createElement('li'); li.textContent = `${KINDS[t.kind].name}: ` + (torn ? `they tore out in ${torn} of the 104 shakes. Use at least four, and take some weight out.` : kg >= 100 ? 'they held every time, but were pulled to their limit. Don’t use weaker ones.' : `they held every time. The hardest pull was about ${kg} kg on each.`); $('holdList').append(li); }
}

// ---- the change that helps ----
const fixesWait = () => { $('fixes').innerHTML = ''; $('fixHead').textContent = 'What would help most'; $('fixSay').textContent = 'Once all 104 shakes are done, this tries changes one at a time and shakes the room again with each.'; };
/** Loose things still standing up high. */
const loose = () => { const l = [...new Set(room.things.filter((t) => (['suitcase', 'boxes'].includes(t.kind) && under(room, t) && size(under(room, t)).h > 1) || (t.kind === 'picture' && !t.strap && room.things.some((b) => KINDS[b.kind].bed && Math.hypot(b.x - t.x, b.z - t.z) < 1.6))).map((t) => 'the ' + the(t.id)))]; return l.length ? ` Tonight, without tools, you could take down ${list(l)}.` : ''; };
async function findFixes(mine, group) {
  const badK = outs.filter(isBad).map((o) => o.k), bad = badK.length; if (!bad) { const l = light(outs); $('fixHead').textContent = l ? 'Nobody is badly hit' : 'This room holds up well'; $('fixSay').textContent = `None of the 104 shakes badly hit anyone${l ? `, but something lands less hard on someone in ${l}` : ''}.${loose()}`; return; }
  const s = sample(outs), tries = ideas(room, outs).map((c) => ({ c, room: apply(room, c) }));
  if (!tries.length) { $('fixSay').textContent = `No strap or simple move would change this much. Try moving the heavy things away from the bed, or taking one out of the room.${loose()}`; return; }
  let done = 0; const say = () => { $('fixSay').textContent = `Trying ${tries.length} changes, one at a time… ${done} done.`; }; say();
  const go = (t, ks) => Promise.all(ks.map((k) => team.ask(task(t.room, k), { group }))), beds = room.things.filter((t) => KINDS[t.kind].bed), hits = (l, b) => l.filter((o) => o.people.some((p) => p.bed === b.id && hurt(p))).length;
  // a quick look at each, then all 104 shakes for the ones that seem to help: nothing is suggested on a sample
  await Promise.all(tries.map(async (t) => { const [b, q] = await Promise.all([go(t, s.B), go(t, s.Q)]); t.outs = [...b, ...q]; t.guess = s.nB * b.filter(isBad).length / s.B.length + (s.Q.length ? s.nQ * q.filter(isBad).length / s.Q.length : 0); done++; if (mine === round) say(); }));
  if (mine !== round) return;
  const used = new Set([...s.B, ...s.Q]), rest = ORDER.filter((k) => !used.has(k)), hope = tries.filter((t) => t.guess <= bad * 0.9).sort((a, b) => a.guess - b.guess).filter((t, i, all) => all.findIndex((o) => o.c.say === t.c.say) === i).slice(0, 5), good = [];
  for (const t of hope) {
    $('fixSay').textContent = `Shaking the room all 104 ways with the best ${hope.length === 1 ? 'one' : hope.length}…`; t.outs.push(...await go(t, rest)); if (mine !== round) return; t.left = t.outs.filter(isBad).length;
    // it has to help, and never by moving the danger to another bed. One shake either way is chance, except for a small child
    const worse = beds.some((b) => hits(t.outs, b) > hits(outs, b) + (KINDS[b.kind].small ? 0 : 1));
    if (!worse && bad - t.left >= Math.max(bad * 0.1, Math.min(10, bad * 0.5))) { good.push(t); drawFixes(good, bad); }
  }
  $('fixHead').textContent = good.length ? (best(good).left <= bad * 0.5 ? cap(best(good).c.say) : 'What would help most') : 'No single change helps much';
  $('fixSay').textContent = good.length ? `Now ${bad} of the 104 shakes are bad. Each line shows how many would be left with only that change.${loose()}` : `Every strap and move tried here left it about the same. The room may need something heavy taken out.${loose()}`;
}
const light = (l) => l.filter((o) => !isBad(o) && o.people.some(touched)).length, doors = (l) => l.filter((o) => o.blocked).length;
/** Fewest bad shakes first. A few either way is a tie, and then one strap beats many, and any strap beats moving the bed. */
const rank = (t) => Math.ceil(t.left / 3) * 10 + (t.c.things ? 2 : t.c.ids ? 1 : 0), best = (l) => [...l].sort((a, b) => rank(a) - rank(b))[0];
function drawFixes(l, bad) {
  const box = $('fixes'); box.textContent = '';
  for (const t of [...l].sort((a, b) => rank(a) - rank(b))) {
    const d = document.createElement('div'); d.className = 'fix'; d.innerHTML = '<h3></h3><div><div class="bar"><i></i></div><div class="small"></div></div><button>Do it</button>';
    d.querySelector('h3').textContent = t.c.say; d.querySelector('i').style.width = t.left / bad * 100 + '%'; d.querySelector('.small').textContent = `${t.left} bad ${t.left === 1 ? 'shake' : 'shakes'} left, from ${bad}.${light(t.outs) ? ` Something still lands less hard in ${light(t.outs)}.` : ''}${doors(t.outs) > doors(outs) + 2 ? ` But the way out is blocked in ${doors(t.outs)}, not ${doors(outs)}.` : ''}`;
    d.querySelector('button').addEventListener('click', () => { const was = structuredClone(room); room = { ...t.room, plan: [...(room.plan || []), t.c.say].slice(-6), things: t.room.things.map((o) => ({ ...o })) }; changed(); before = was; plan(); scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' }); }); box.append(d);
  }
}

// ---- arranging ----
/** What has been changed here but still has to be done in the real room. */
function plan() { const p = room.plan || []; $('plan').hidden = !p.length; $('planSay').textContent = p.length ? `Still to do in the real room: ${list(p.map((s, i) => (i ? s[0].toLowerCase() + s.slice(1) : s[0].toLowerCase() + s.slice(1))))}.` : ''; $('undo').hidden = !before; }
let timer; const later = () => { round++; team?.drop('g' + (round - 1)); clearTimeout(timer); timer = setTimeout(shakeAll, 700); };
function changed() { tidy(room); film = null; before = null; plan(); stop(); scene.night(0); $('tell').textContent = ''; $('again').hidden = true; lit(-1); if (picked && !room.things.some((t) => t.id === picked)) picked = null; redraw(); panel(); later(); }
function pick(id) { picked = id; if (!playing) $('tell').textContent = ''; scene.mark(id); panel(); paint(); }
function panel() {
  const t = room.things.find((o) => o.id === picked), box = $('tool'); box.hidden = !t || !!playing;
  $('list').innerHTML = ''; for (const o of room.things) { const b = document.createElement('button'); b.textContent = KINDS[o.kind].name + (o.strap ? ', strapped' : ''); b.style.fontWeight = 500; if (o.id === picked) b.style.borderColor = 'var(--ink)'; b.addEventListener('click', () => { reset(); pick(o.id); $('stage').scrollIntoView({ block: 'nearest' }); }); $('list').append(b); }
  for (const [id, v] of [['fl', room.floor ? room.floor + 1 : 'ground'], ['st', room.storeys], ['rwv', room.w.toFixed(1) + ' m'], ['rdv', room.d.toFixed(1) + ' m']]) $(id).textContent = v; $('empty').textContent = room.things.length || !cleared ? 'Start with an empty room' : 'Put it all back';
  if (!t) return; const k = KINDS[t.kind], s = size(t); $('toolName').textContent = k.name;
  const sized = !k.bed && !k.onTop && !k.leans; $('wBox').hidden = !sized; $('hBox').hidden = !sized || !!k.wall;
  if (sized) { for (const [q, key] of [['tw', 'w'], ['th', 'h']]) { $(q + 'v').textContent = Math.round(s[key] * 100) + ' cm'; } }
  $('turn').hidden = !!k.wall; const can = t.kind === 'picture' ? ['Use hooks that close', 'Use an open hook'] : t.kind === 'shelf' ? ['Add a lip', 'Take off the lip'] : k.bed || k.loose || k.open || t.kind === 'bedside' ? null : ['Strap to the wall', 'Take off the strap'];
  $('strap').hidden = !can; if (can) { $('strap').textContent = can[t.strap ? 1 : 0]; const far = !k.wall && !nearWall(room, t) && !t.strap; $('strap').disabled = far; $('strap').title = far ? 'Push it back against a wall first' : ''; }
}
/** Put t back against whichever wall is close, facing the room. */
function snap(t) {
  const k = KINDS[t.kind], s = size(t); if (k.onTop) return;
  if (k.bed) { const p = footprint(t); for (const [q, half, L] of [['x', p.w / 2, room.w], ['z', p.d / 2, room.d]]) { if (t[q] - half < 0.2) t[q] = half + 0.01; if (L - t[q] - half < 0.2) t[q] = L - half - 0.01; } return; }
  const gaps = [t.z, t.x, room.d - t.z, room.w - t.x], reach = s.d / 2 + (k.bed ? 0.25 : 0.35);
  let i = gaps.indexOf(Math.min(...gaps)); if (gaps[t.turn] <= gaps[i] + 0.1) i = t.turn;
  if (gaps[i] < Math.max(reach, footprint(t)[i % 2 ? 'w' : 'd'] / 2 + 0.2)) { t.turn = i; const b = s.d / 2 + 0.01; if (i === 0) t.z = b; if (i === 1) t.x = b; if (i === 2) t.z = room.d - b; if (i === 3) t.x = room.w - b; }
  hold(t);
}
function hold(t) { const p = footprint(t); t.x = Math.max(p.w / 2, Math.min(room.w - p.w / 2, t.x)); t.z = Math.max(p.d / 2, Math.min(room.d - p.d / 2, t.z)); }
const free = (t) => fits(room, t);
/** If t doesn't fit where it is, slide it to the nearest place within 40 cm where it does. */
function settle(t) {
  if (free(t) || KINDS[t.kind].wall) return; const { x, z } = t, spots = [];
  for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) if (i * i + j * j <= 400) spots.push([i * 0.02, j * 0.02]);
  spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b)); const against = !KINDS[t.kind].bed && t.turn % 2; // furniture on a wall slides along it
  for (const [dx, dz] of spots) { if (!KINDS[t.kind].bed && nearWall(room, { ...t, x, z }) && Math.abs(against ? dx : dz) > 0.001) continue; t.x = x + dx; t.z = z + dz; hold(t); if (free(t)) return; }
  t.x = x; t.z = z;
}
/** Things standing on t. They go where it goes. */
const riders = (t) => (KINDS[t.kind].onTop || KINDS[t.kind].bed || KINDS[t.kind].wall ? [] : room.things.filter((o) => under(room, o) === t));

let drag = null; const cv = $('room');
cv.addEventListener('pointerdown', (e) => {
  if (pillow) { drag = { eye: true, x: e.clientX, y: e.clientY, yaw: scene.eye.yaw, pitch: scene.eye.pitch }; return cv.setPointerCapture(e.pointerId); }
  if (playing) return; reset(); const hit = scene.pick(e), t = hit && room.things.find((o) => o.id === hit.id);
  if (t) { pick(t.id); drag = { t, y: hit.y, dx: t.x - hit.x, dz: t.z - hit.z, was: { ...t }, on: riders(t).map((o) => [o, o.x - t.x, o.z - t.z, o.turn - t.turn]), moved: false }; cv.style.cursor = 'grabbing'; } else { pick(null); drag = { look: true, x: e.clientX, y: e.clientY, yaw: scene.view.yaw, pitch: scene.view.pitch }; }
  if (t || e.pointerType === 'mouse') cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('touchmove', (e) => { if (drag?.t || drag?.eye) e.preventDefault(); }, { passive: false });
cv.addEventListener('pointermove', (e) => {
  if (!drag) { if (e.pointerType === 'mouse' && !playing) cv.style.cursor = scene.pick(e) ? 'move' : 'grab'; return; }
  if (drag.eye) { scene.eye.yaw = drag.yaw + (e.clientX - drag.x) * 0.005; scene.eye.pitch = Math.max(-0.5, Math.min(1.5, drag.pitch + (e.clientY - drag.y) * 0.005)); return paint(); }
  if (drag.look) { scene.view.yaw = drag.yaw - (e.clientX - drag.x) * 0.006; scene.view.pitch = Math.max(0.25, Math.min(1.5, drag.pitch + (e.clientY - drag.y) * 0.005)); return paint(); }
  const t = drag.t, k = KINDS[t.kind];
  if (k.wall) { const w = scene.onWall(e); if (!w) return; const s = size(t), b = s.d / 2 + 0.001; t.turn = w.turn; if (w.turn % 2) { t.x = w.turn === 1 ? b : room.w - b; t.z = w.along; } else { t.z = w.turn === 0 ? b : room.d - b; t.x = w.along; } hold(t); }
  else { const p = scene.onLevel(e, drag.y); if (!p) return; t.x = p.x + drag.dx; t.z = p.z + drag.dz; hold(t); snap(t); settle(t); if (k.onTop) { const u = under(room, t); if (u) t.turn = u.turn; } }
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
const NEAT = (v, by) => Math.round(v / by) * by;
for (const [q, key] of [['tw', 'w'], ['th', 'h']]) for (const e of [-1, 1]) $(q + (e < 0 ? 'Down' : 'Up')).addEventListener('click', () => {
  const t = room.things.find((o) => o.id === picked), k = KINDS[t.kind], was = { ...t }, v = Math.max(k[key] * 0.5, Math.min(key === 'w' ? k.w * 1.8 : Math.min(2.35, k.h * 1.3), NEAT(size(t)[key] + e * 0.05, 0.05))); t[key] = v; hold(t);
  if (!free(t)) { for (const o of Object.keys(t)) delete t[o]; Object.assign(t, was); $('tell').textContent = 'There’s something in the way.'; return; } changed();
});

/** Find somewhere for a new thing: on top of something suitable, along a wall, or anywhere. */
function place(kind) {
  const k = KINDS[kind], t = { id: 't' + nextId++, kind, x: 0, z: 0, turn: 0 }, s = size(t), taken = (o) => room.things.some((q) => KINDS[q.kind].wall && KINDS[o.kind].wall && q.turn === o.turn && Math.hypot(q.x - o.x, q.z - o.z) < 0.8);
  if (k.onTop) { const want = { tv: ['drawers', 'lowcase', 'desk', 'tallboy'], lamp: ['bedside', 'desk', 'drawers', 'lowcase'] }[kind] || ['wardrobe', 'narrow', 'bookcase', 'tallboy', 'drawers', 'desk'], on = room.things.filter((o) => want.includes(o.kind) && !riders(o).length).sort((a, b) => want.indexOf(a.kind) - want.indexOf(b.kind))[0]; return on ? Object.assign(t, { x: on.x, z: on.z, turn: on.turn }) : null; }
  for (const turn of k.bed ? [0, 1, 3, 2] : [1, 3, 0, 2]) { const L = turn % 2 ? room.d : room.w, b = s.d / 2 + (k.wall ? 0.001 : 0.01); for (let a = s.w / 2 + 0.02; a <= L - s.w / 2; a += 0.1) { Object.assign(t, { turn, x: turn === 1 ? b : turn === 3 ? room.w - b : a, z: turn === 0 ? b : turn === 2 ? room.d - b : a }); if (fits(room, t) && !taken(t)) return t; } }
  return null;
}
$('add').innerHTML = Object.entries(KINDS).map(([k, v]) => `<button data-kind="${k}">${v.name}</button>`).join('');
$('add').addEventListener('click', (e) => { const kind = e.target.dataset?.kind; if (!kind) return; reset(); if (room.things.length >= 24) return void ($('tell').textContent = 'That’s as much as this room can hold.'); const t = place(kind); if (!t) { $('tell').textContent = KINDS[kind].onTop ? `There’s nothing free to stand the ${KINDS[kind].name.toLowerCase()} on.` : 'There’s no free stretch of wall long enough for that. Move something first.'; return; } room.things.push(t); const open = !!picked; changed(); if (open) pick(t.id); else { scene.mark(t.id); paint(); } });

function resize(key, v) { const was = structuredClone(room); room[key] = v; const L = room.door.wall % 2 ? room.d : room.w; room.door.at = Math.max(0.05, Math.min(room.door.at, L - 0.87)); for (const t of room.things) { const o = was.things.find((q) => q.id === t.id), p = footprint(t); if (key === 'w' && (t.turn === 3 || was.w - o.x < p.w / 2 + 0.1)) t.x = room.w - (was.w - o.x); if (key === 'd' && (t.turn === 2 || was.d - o.z < p.d / 2 + 0.1)) t.z = room.d - (was.d - o.z); } if (room.things.every(free)) return changed(); room = was; $('tell').textContent = 'The furniture needs that much space.'; panel(); }
for (const [q, key] of [['rw', 'w'], ['rd', 'd']]) for (const e of [-1, 1]) $(q + (e < 0 ? 'Down' : 'Up')).addEventListener('click', () => resize(key, Math.max(2, Math.min(6, NEAT(room[key] + e * 0.1, 0.1)))));
/** Send the door round the walls, a step at a time, to the next place where nothing is in its way. */
$('door').addEventListener('click', () => { const was = room.door; for (let i = 1; i <= 60; i++) { const room2 = (w) => (w % 2 ? room.d : room.w) - 0.87; let at = was.at + i * 0.3, wall = was.wall; while (at > room2(wall)) { at -= Math.max(0.3, room2(wall)); wall = (wall + 1) % 4; } room.door = { wall, at: Math.max(0.05, at) }; if (room.things.every(free)) { changed(); scene.face(wall); $('tell').textContent = `The door is on the ${['back', 'left', 'front', 'right'][wall]} wall now. Press again to move it on.`; return; } } room.door = was; $('tell').textContent = 'There’s no other clear place for the door.'; });
for (const [b, f] of [['fDown', () => room.floor--], ['fUp', () => room.floor++], ['sDown', () => room.storeys--], ['sUp', () => { room.storeys++; }]]) $(b).addEventListener('click', () => { f(); room.storeys = Math.max(1, Math.min(40, room.storeys)); room.floor = Math.max(0, Math.min(room.storeys - 1, room.floor)); changed(); });
$('empty').addEventListener('click', () => { if (!room.things.length && cleared) { room = cleared; cleared = null; } else { cleared = structuredClone(room); room.things = []; delete room.plan; } changed(); }); $('sample').addEventListener('click', () => { room = structuredClone(EXAMPLE); changed(); }); $('undo').addEventListener('click', () => { if (before) { room = before; changed(); } });
$('share').addEventListener('click', async () => { const url = location.href.replace(/#.*/, '') + '#room=' + pack(room); try { await navigator.clipboard.writeText(url); $('roomSay').textContent = 'Copied. Whoever opens it sees this room.'; } catch { $('roomSay').textContent = url; } });
$('map').addEventListener('click', () => { mapOn = !mapOn; $('map').ariaPressed = mapOn; $('map').textContent = mapOn ? 'Hide where things land' : 'Show where things land'; reset(); showMap(); $('tell').textContent = mapOn ? 'Red is where heavy things land most often.' : ''; });
$('mute').addEventListener('click', () => { const on = noise.toggle(); $('mute').textContent = on ? 'Turn sound off' : 'Turn sound on'; });
let turnNext = 0; $('go').addEventListener('click', () => { if (playing) { reset(); return; } if ($('go').textContent.includes('Next')) turnNext = (turnNext + 1) % 104; watch(ORDER[turnNext]); });
$('again').addEventListener('click', () => watch(lastK));
$('pillow').addEventListener('click', () => { pillow = !pillow; pick(null); if (!playing) reset(); lie(playing?.worst); if (!playing) $('tell').textContent = pillow ? 'This is what you see from bed. Drag to look around, then shake it. It can be hard to watch if you’ve been through one.' : ''; paint(); });

// inside another page the address belongs to that page, so a copied link would go nowhere
$('share').hidden = window !== window.top;
(async () => {
  scene.resize(); redraw(); panel(); plan(); loop();
  try {
    quakes = await (await fetch('data/quakes.json')).json();
    drawGrid(); team = crew(quakes, Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 3) - 1))); $('go').disabled = false; shakeAll();
  } catch (e) { console.error(e); $('score').innerHTML = '<small>The recordings didn’t load. Reload the page to try again.</small>'; }
})();
window.nightstand = { get room() { return room; }, get outs() { return outs; }, get film() { return film; }, get playing() { return playing; }, scene, watch };
