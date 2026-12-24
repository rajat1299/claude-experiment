import { $, el, grid, plural, show, when } from './dom.js';
import { timeline } from './timeline.js';
import { inspector } from './inspect.js';

const key = location.hash.slice(1);
const call = async (name, body = {}) => {
  const r = await fetch('/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-retcon-key': key }, body: JSON.stringify(body) });
  if (r.status === 403) throw new Error('This page needs the full link that retcon studio printed.');
  const out = await r.json();
  if (!r.ok) throw new Error(out.error);
  return out;
};

let home = null, plan = null, actions = [];
const map = timeline($('line'), { onPick: (id) => { map.choose(id); inspect(id); } });
const inspect = inspector($('inspect'), { read: (id) => call('action', { id }), entry: (id) => plan?.entries.find((e) => e.id === id), canChange: true, run: (c) => guard(() => run(c)), close: () => map.choose(null) });

async function guard(fn) { try { await fn(); } catch (e) { $('result').replaceChildren(el('h2', {}, 'That did not work'), el('p', {}, e.message)); $('result').scrollIntoView({ block: 'nearest' }); } }

async function load() {
  home = await call('overview');
  plan = null;
  actions = home.actions;
  $('file').textContent = home.file;
  document.title = home.file + ' in Retcon';
  $('title').textContent = home.size ? `${plural(home.size, 'action')} on record` : 'Nothing on record yet';
  draw();
  await afterwards();
}
function draw() {
  $('older').hidden = actions.length >= home.size;
  if (actions.length) map.set({ actions, marks: Object.fromEntries(actions.filter((a) => a.state === 'removed').map((a) => [a.id, 'removed'])), wrong: null, callout: null, from: Infinity, after: false });
}
$('older').onclick = () => guard(async () => { actions = [...(await call('overview', { before: actions[0].pos })).actions, ...actions]; draw(); });

async function run(change) {
  $('result').replaceChildren(el('p', {}, 'Working it out on a copy…'));
  plan = await call('plan', { change });
  const marks = Object.fromEntries(plan.entries.map((e) => [e.id, e.outcome])), main = Number(change.remove?.[0] ?? Object.keys(change.amend ?? {})[0] ?? change.restore?.[0]);
  map.set({ actions, marks, wrong: main, callout: 'Changed here', from: plan.from, after: true, sweep: true });
  const s = plan.summary, same = s.untouched + (s.stands ?? 0) + (s.adjusted ?? 0);
  $('key').replaceChildren(...[[same, 'same', 'would have been decided the same'], [(s.changed ?? 0) + (s.inserted ?? 0), 'changed', 'would have gone differently'], [s.held ?? 0, 'held', 'need a decision'], [(s.removed ?? 0) + (s.dropped ?? 0), 'gone', 'taken out']].filter(([n]) => n).map(([n, k, t]) => el('span', {}, el('i', { class: k }), `${n} ${t}`)));
  const reason = el('input', { id: 'reason', placeholder: 'Why? This is kept with the repair.', 'aria-label': 'Reason' });
  $('result').replaceChildren(
    el('h2', {}, plan.rows.length ? `${plural(plan.rows.length, 'row')} would be different today` : 'Nothing would be different today'),
    el('p', {}, 'This is a preview. Your database has not been touched.'),
    el('div', { style: 'max-width:560px;margin-top:20px' }, reason),
    el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: (e) => guard(async () => { e.target.disabled = true; const done = await call('apply', { reason: reason.value }); await load(); $('inspect').hidden = true; $('result').replaceChildren(el('h2', {}, `Done. This is repair ${done.rev}.`), el('p', {}, 'The old version of every action is kept, and the repair can itself be undone.')); }) }, 'Make it real'),
      el('button', { type: 'button', onclick: () => guard(async () => { await call('discard'); plan = null; draw(); $('result').replaceChildren(); $('key').textContent = 'Nothing was changed.'; }) }, 'Leave things as they are')),
    el('div', { class: 'groups', style: 'margin-top:28px' },
      plan.outside.length > 0 && fold(plan.outside.length, 'already sent out and now wrong', plan.outside.map((o) => [{ retract: 'Should not have gone', correct: 'Went out wrong', send: 'Never went' }[o.type], o.kind, show(o.before), show(o.after)]), ['', '', 'What went out', 'What should have']),
      ...Object.entries(Object.groupBy(plan.rows, (r) => r.table)).map(([t, rows]) => fold(rows.length, t, rows.map((r) => [r.key, !r.before ? 'appears' : !r.after ? 'goes away' : r.columns.map((c) => `${c}: ${show(r.before[c])} → ${show(r.after[c])}`).join(', ')]), ['key', '']))));
  $('result').scrollIntoView({ block: 'start' });
}
const fold = (n, title, rows, cols) => el('details', {}, el('summary', {}, el('strong', {}, n), el('span', {}, title)), grid(cols, rows, 200));

/** What is left for a person to do. */
async function afterwards() {
  const { letters, held, revisions } = home;
  $('open').firstElementChild.replaceChildren(...[
    held.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Decisions that need another look'), held.map((h) => el('div', { class: 'todo' }, el('p', {}, el('b', {}, `Action ${h.id}. `), h.reason), h.brief && el('p', { class: 'sql' }, el('code', {}, h.brief.decision.input.sql ?? show(h.brief.decision.input.payload))), el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { await call('decide', { id: h.id, verdict: 'keep' }); await load(); }) }, 'It still stands'), el('button', { type: 'button', onclick: () => guard(async () => { await call('decide', { id: h.id, verdict: 'drop' }); await load(); }) }, 'Take it out'))))),
    letters.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Still to put right outside'), letters.map((l) => el('div', { class: 'todo' }, el('p', {}, el('b', {}, `${{ retract: 'Should not have gone out', correct: 'Went out wrong', send: 'Never went out' }[l.type]}: ${l.kind}. `), l.sent ? `Sent: ${show(l.sent)}. ` : '', l.want ? `Should be: ${show(l.want)}.` : ''), el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { await call('settle', { id: l.id }); await load(); }) }, 'Dealt with'))))),
    revisions.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Repairs so far'), grid(['', 'when', 'by', 'why', 'rows'], revisions.map((r) => [r.rev, when(r.ts), r.by ?? '', r.reason ?? '', r.stats.rows]), 50)),
  ].filter(Boolean));
}
guard(load);
