import { $, called, dates, el, grid, letter, names, plural, rowName, say, when } from './dom.js';
import { timeline } from './timeline.js';
import { inspector } from './inspect.js';
import { editor } from './edit.js';
import { amiss, change as differ, news, spoken } from '../src/words.js';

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
  Object.assign(names, home.names);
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
  $('key').replaceChildren(...[[same, 'same', 'not affected'], [(s.changed ?? 0) + (s.inserted ?? 0), 'changed', ['goes differently', 'go differently']], [s.held ?? 0, 'held', ['needs a decision', 'need a decision']], [(s.removed ?? 0) + (s.dropped ?? 0), 'gone', 'taken out']].filter(([n]) => n).map(([n, k, t]) => el('span', {}, el('i', { class: k }), `${n} ${Array.isArray(t) ? t[n === 1 ? 0 : 1] : t}`)));
  const waiting = plan.entries.filter((e) => e.outcome === 'held');
  const reason = el('input', { id: 'reason', placeholder: 'Why? This is kept with the repair.', 'aria-label': 'Reason' });
  $('result').replaceChildren(...[
    el('h2', {}, waiting.length ? `${plural(waiting.length, 'decision')} would need another look` : plan.rows.length ? `${plural(plan.rows.length, 'row')} would be different today` : plan.asks ? `${plural(plan.asks, 'decision')} would be asked about again` : plan.outside.length ? 'Only what was sent out would be different' : plan.unsent ? `${plural(plan.unsent, 'message')} would go out differently, or not at all` : 'No row would be different today'),
    waiting.length > 0 && el('p', {}, `They came after something that would have been different: ${Object.entries(Object.groupBy(waiting, (e) => e.actor)).map(([who, x]) => `${who} (${x.length})`).join(', ')}. If you go ahead they stay as they are and wait for an answer.`),
    plan.unsent > 0 && el('p', {}, `${plural(plan.unsent, 'message')} had not been sent yet, and will go out corrected or not at all.`),
    el('p', {}, 'This is a preview. Your database has not been touched.'),
    el('div', { style: 'max-width:560px;margin-top:20px' }, reason),
    el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: (e) => guard(async () => { e.target.disabled = true; const done = await call('apply', { reason: reason.value }); await load(); $('inspect').hidden = true; $('result').replaceChildren(el('h2', {}, `Done. This is repair ${done.rev}.`), el('p', {}, 'The old version of every action is kept. You can undo this under Repairs so far.')); }) }, 'Make it real'),
      el('button', { type: 'button', onclick: () => guard(async () => { await call('discard'); plan = null; draw(); $('result').replaceChildren(); $('key').textContent = 'Nothing was changed.'; }) }, 'Leave things as they are')),
    el('div', { class: 'groups', style: 'margin-top:28px' },
      plan.outside.length > 0 && fold(plan.outside.length, 'already sent out and now wrong', plan.outside.map((o) => [{ retract: 'Should not have gone', correct: 'Went out wrong', send: 'Never went', again: 'Was right after all' }[o.type], o.kind, say(o.before), say(o.after)]), ['', '', 'What went out', 'What should have']),
      ...Object.entries(Object.groupBy(plan.rows, (r) => r.table)).map(([t, rows]) => fold(rows.length, `${rows.length === 1 ? 'row' : 'rows'} in ${t}`, rows.map((r) => [rowName(t, r.key), !r.before ? 'appears' : !r.after ? 'goes away' : r.columns.map((c) => names.refs[c] ? `${c}: ${called(c, r.before[c])} → ${called(c, r.after[c])}` : `${c}: ${differ(r.before[c], r.after[c])}`).join(', ')]), ['key', ''])))].filter(Boolean));
  $('result').scrollIntoView({ block: 'start' });
}
const fold = (n, title, rows, cols) => el('details', {}, el('summary', {}, el('strong', {}, n), el('span', {}, title)), grid(cols, rows, 200));

/** One decision that rested on something that has changed. */
function open(h, folded) {
  const b = h.brief, d = b?.decision, sql = (d?.input?.sql || d?.input?.steps) && spoken(d.input);
  const mail = d?.input?.payload !== undefined;
  const answer = (verdict, input) => guard(async () => {
    await call('decide', { id: h.id, verdict, input });
    await load();
    const left = home.held.length, wrong = home.letters.length;
    $('result').replaceChildren(el('h2', {}, { keep: 'It stands', drop: 'Taken out', replace: 'Changed' }[verdict]), el('p', {}, [left ? `${plural(left, 'decision')} left to look at.` : 'No more decisions to look at.', wrong && `${plural(wrong, 'message')} to put right outside.`].filter(Boolean).join(' ')));
  });
  const edit = (d || h.fields.length > 0) && editor({ id: 'h' + h.id, fields: h.fields, input: d?.input }, 'Do this instead', (say) => answer('replace', say));
  const lines = news(h);
  const title = [el('b', {}, `${h.actor ?? 'Action ' + h.id}: `), h.note], rest = [
    el('div', { class: 'cols' }, el('div', {}, el('h4', {}, 'What is different now'), lines.length ? el('ul', { class: 'diff' }, lines.map((l) => el('li', {}, l))) : el('p', {}, h.reason)),
      d && el('div', {}, el('h4', {}, 'What it decided then'), el('div', { class: 'sql' }, el('code', {}, sql ?? `${d.input.kind}: ${say(d.input.payload)}`)))),
    mail && el('p', {}, b.sent ? 'This has already gone out. If you change it or take it out, it is listed below as something to put right outside. Retcon sends nothing by itself.' : 'This has not gone out yet. It waits for your answer.'),
    el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => answer('keep') }, 'It still stands'), edit && el('button', { type: 'button', onclick: edit.toggle }, d ? 'Do something else' : 'Correct a value'), el('button', { type: 'button', onclick: () => answer('drop') }, 'Take it out')), edit && edit.box];
  return folded ? el('details', { class: 'todo' }, el('summary', {}, title), rest) : el('div', { class: 'todo' }, el('p', {}, title), rest);
}

/** What is left for a person to do. */
async function afterwards() {
  const { letters, held, revisions } = home, far = held.filter((h) => h.brief?.related === false), near = held.filter((h) => !far.includes(h));
  $('open').firstElementChild.replaceChildren(...[
    near.length > 0 && el('div', { class: 'sub' }, el('h3', {}, `${near.length === 1 ? 'A decision that needs' : `${near.length} decisions that need`} another look`), near.length > 1 && el('p', {}, 'Start at the top. What comes later may rest on what you answer first.'), near.map((h, i) => open(h, i > 0))),
    far.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Probably fine as they are'), el('p', {}, `${plural(far.length, 'decision')} came after the change but mention nothing that is different now.${near.length ? ' Answer the ones above first: a different answer there can bring these back.' : ''}`),
      el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { for (const h of far) await call('decide', { id: h.id, verdict: 'keep' }); await load(); }) }, 'Keep them all')), el('details', { style: 'margin-top:16px' }, el('summary', {}, 'Look at them one by one'), far.map((h) => open(h)))),
    letters.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Still to put right outside'), letters.map((l) => el('div', { class: 'todo' }, el('p', {}, el('b', {}, `${amiss(l)}: ${l.kind}${l.row ? ` ${rowName(l.kind, l.row)}` : ''}`), to(l) && ` to ${to(l)}`), wrongs(l), el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => guard(async () => { await call('settle', { id: l.id }); await load(); }) }, 'Dealt with'))))),
    home.size > 0 && el('details', { class: 'sub' }, el('summary', {}, el('b', {}, 'Tables that say what was done in the world')), el('p', {}, 'A dose that was given, a walk that was taken: history can say afterwards what should have been done, but it was done all the same. Tick such tables, and where a repair makes them say something else, it is on the list of things to put right.'),
      el('div', { class: 'ticklist' }, home.tables.map((t) => { const box = el('input', { type: 'checkbox', onchange: () => guard(async () => { await call('happened', { name: t, not: !box.checked }); await load(); }) }); box.checked = home.happened.includes(t); return el('label', {}, box, t); }))),
    home.queue.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Waiting to be sent'), el('details', { style: 'margin-top:12px' }, el('summary', {}, plural(home.queue.length, 'message')), home.queue.map((l) => el('div', { class: 'todo' }, el('p', {}, el('b', {}, l.kind), ' ', say(l.want)))))),
    revisions.length > 0 && el('div', { class: 'sub' }, el('h3', {}, 'Repairs so far'), ((all) => [all.slice(0, 6), all.slice(6)].map((some, i) => { const t = some.length && grid(['', 'when', 'by', 'what', 'why', 'rows changed', ''], some.map((r) => [r.rev, when(r.ts), r.by ?? '', el('span', { class: 'wrap' }, r.what), el('span', { class: 'wrap' }, r.reason ?? ''), r.stats.rows, el('button', { type: 'button', onclick: () => guard(() => run({ back: r.rev })) }, r === revisions.at(-1) ? 'Undo' : 'Undo from here')]), 1e3); return t && (i ? el('details', { style: 'margin-top:14px' }, el('summary', {}, plural(some.length, 'earlier repair')), t) : t); }))(revisions.toReversed())),
  ].filter(Boolean));
}
const to = (l) => { const p = l.want ?? l.sent; return typeof p?.to === 'string' ? p.to : null; };
/** What was wrong in a message, and the whole of what it should have been for those who write the new one. */
function wrongs({ sent, want }) {
  const both = sent && want && typeof sent === 'object' && typeof want === 'object';
  if (!both) return letter(want ?? sent);
  return [el('ul', { class: 'diff' }, [...new Set([...Object.keys(sent), ...Object.keys(want)])].filter((k) => JSON.stringify(sent[k]) !== JSON.stringify(want[k])).map((k) => el('li', {}, `${k}: ${differ(sent[k], want[k])}`))), el('details', {}, el('summary', {}, 'What it should have been, in full'), letter(want))];
}
guard(load);
