import { $, dates, el, grid, plural, say, show, when } from './dom.js';
import { timeline } from './timeline.js';
import { inspector } from './inspect.js';
import { news } from '../src/words.js';

const key = location.hash.slice(1);
const call = async (name, body = {}) => {
  const r = await fetch('/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-retcon-key': key }, body: JSON.stringify(body) });
  if (r.status === 403) throw new Error('This page needs the full link that retcon studio printed.');
  const out = await r.json();
  if (!r.ok) throw new Error(out.error);
  return out;
};

dates.full = true;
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
  $('key').textContent = 'Every stop is one action. Pick one to see what it saw and what it did, or to take it out.';
  draw();
  await afterwards();
}
function draw() {
  $('older').hidden = actions.length >= home.size;
  if (actions.length) map.set({ even: true, actions, marks: Object.fromEntries([...actions.filter((a) => a.state === 'removed' || a.amended).map((a) => [a.id, a.state === 'removed' ? 'removed' : 'changed']), ...home.held.map((h) => [h.id, 'held'])]), wrong: null, callout: null, from: Infinity, after: false });
}
$('older').onclick = () => guard(async () => { actions = [...(await call('overview', { before: actions[0].pos })).actions, ...actions]; draw(); });

async function run(change) {
  $('result').replaceChildren(el('p', {}, 'Working it out on a copy…'));
  plan = await call('plan', { change });
  const marks = Object.fromEntries(plan.entries.map((e) => [e.id, e.outcome])), main = Number(change.remove?.[0] ?? Object.keys(change.amend ?? {})[0] ?? change.restore?.[0]);
  map.set({ actions, marks, wrong: main, callout: 'Changed here', from: plan.from, after: true, sweep: true });
  const s = plan.summary, same = s.untouched + (s.stands ?? 0) + (s.adjusted ?? 0);
  $('key').replaceChildren(...[[same, 'same', 'not affected'], [(s.changed ?? 0) + (s.inserted ?? 0), 'changed', 'go differently'], [s.held ?? 0, 'held', 'need a decision'], [(s.removed ?? 0) + (s.dropped ?? 0), 'gone', 'taken out']].filter(([n]) => n).map(([n, k, t]) => el('span', {}, el('i', { class: k }), `${n} ${t}`)));
  const waiting = plan.entries.filter((e) => e.outcome === 'held');
  const reason = el('input', { id: 'reason', placeholder: 'Why? This is kept with the repair.', 'aria-label': 'Reason' });
  $('result').replaceChildren(...[
    el('h2', {}, waiting.length ? `${plural(waiting.length, 'decision')} would need another look` : plan.rows.length ? `${plural(plan.rows.length, 'row')} would be different today` : 'Nothing would be different today'),
    waiting.length > 0 && el('p', {}, `They came after something that would have been different: ${Object.entries(Object.groupBy(waiting, (e) => e.actor)).map(([who, x]) => `${who} (${x.length})`).join(', ')}. If you go ahead they stay as they are and wait for an answer.`),
    el('p', {}, 'This is a preview. Your database has not been touched.'),
    el('div', { style: 'max-width:560px;margin-top:20px' }, reason),
    el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: (e) => guard(async () => { e.target.disabled = true; const done = await call('apply', { reason: reason.value }); await load(); $('inspect').hidden = true; $('result').replaceChildren(el('h2', {}, `Done. This is repair ${done.rev}.`), el('p', {}, 'The old version of every action is kept. You can undo this under Repairs so far.')); }) }, 'Make it real'),
      el('button', { type: 'button', onclick: () => guard(async () => { await call('discard'); plan = null; draw(); $('result').replaceChildren(); $('key').textContent = 'Nothing was changed.'; }) }, 'Leave things as they are')),
    el('div', { class: 'groups', style: 'margin-top:28px' },
      plan.outside.length > 0 && fold(plan.outside.length, 'already sent out and now wrong', plan.outside.map((o) => [{ retract: 'Should not have gone', correct: 'Went out wrong', send: 'Never went' }[o.type], o.kind, say(o.before), say(o.after)]), ['', '', 'What went out', 'What should have']),
      ...Object.entries(Object.groupBy(plan.rows, (r) => r.table)).map(([t, rows]) => fold(rows.length, `${rows.length === 1 ? 'row' : 'rows'} in ${t}`, rows.map((r) => [r.key, !r.before ? 'appears' : !r.after ? 'goes away' : r.columns.map((c) => `${c}: ${show(r.before[c])} → ${show(r.after[c])}`).join(', ')]), ['key', ''])))].filter(Boolean));
  $('result').scrollIntoView({ block: 'start' });
}
const fold = (n, title, rows, cols) => el('details', {}, el('summary', {}, el('strong', {}, n), el('span', {}, title)), grid(cols, rows, 200));

/** One decision that rested on something that has changed. */
function open(h) {
  const b = h.brief, d = b?.decision, a = actions.find((x) => x.id === h.id), sql = d?.input?.sql;
  const answer = (verdict, input) => guard(async () => { await call('decide', { id: h.id, verdict, input }); await load(); });
  const box = el('textarea', { id: 'new-' + h.id, rows: 4, 'aria-label': 'What to do instead' });
  box.value = sql ?? JSON.stringify(d?.input ?? {}, null, 2);
  const edit = el('div', { hidden: true, style: 'margin-top:14px' }, box, el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => guard(async () => { let input; try { input = sql ? { ...d.input, sql: box.value } : JSON.parse(box.value); } catch { throw new Error('That is not valid JSON.'); } await answer('replace', input); }) }, 'Do this instead')));
  const lines = news(h);
  return el('div', { class: 'todo' }, el('p', {}, el('b', {}, `${a?.actor ?? b?.actor ?? 'Action ' + h.id}: `), a?.note ?? `action ${h.id}`),
    el('div', { class: 'cols' }, el('div', {}, el('h4', {}, 'What is different now'), lines.length ? el('ul', { class: 'diff' }, lines.map((l) => el('li', {}, l))) : el('p', {}, h.reason)),
      d && el('div', {}, el('h4', {}, 'What it decided then'), el('div', { class: 'sql' }, el('code', {}, sql ?? `${d.input.kind}: ${say(d.input.payload)}`)))),
    el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => answer('keep') }, 'It still stands'), d && el('button', { type: 'button', onclick: () => { edit.hidden = !edit.hidden; if (!edit.hidden) box.focus(); } }, 'Do something else'), el('button', { type: 'button', onclick: () => answer('drop') }, 'Take it out')), edit);
}

/** What is left for a person to do. */
async function afterwards() {
  const { letters, held, revisions } = home, far = held.filter((h) => h.brief?.related === false), near = held.filter((h) => !far.includes(h));
  $('open').firstElementChild.replaceChildren(...[
    near.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Decisions that need another look'), near.map(open)),
    far.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Probably fine as they are'), el('p', {}, `${plural(far.length, 'decision')} came after the change but mention nothing that is different now.`),
      el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { for (const h of far) await call('decide', { id: h.id, verdict: 'keep' }); await load(); }) }, 'Keep them all')), el('details', { style: 'margin-top:16px' }, el('summary', {}, 'Look at them one by one'), far.map(open))),
    letters.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Still to put right outside'), letters.map((l) => el('div', { class: 'todo' }, el('p', {}, el('b', {}, `${{ retract: 'Should not have gone out', correct: 'Went out wrong', send: 'Never went out' }[l.type]}: ${l.kind}. `), l.sent ? `It said ${say(l.sent)}. ` : '', l.want ? `It should be ${say(l.want)}.` : ''), el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { await call('settle', { id: l.id }); await load(); }) }, 'Dealt with'))))),
    revisions.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Repairs so far'), grid(['', 'when', 'by', 'what', 'why', 'rows', ''], revisions.toReversed().map((r) => [r.rev, when(r.ts), r.by ?? '', r.what, r.reason ?? '', r.stats.rows, el('button', { type: 'button', onclick: () => guard(() => run({ back: r.rev })) }, r === revisions.at(-1) ? 'Undo' : 'Undo from here')]), 50)),
  ].filter(Boolean));
}
guard(load);
