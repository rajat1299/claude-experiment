import { Retcon } from '../src/retcon.js';
import { openSqljs } from '../src/drivers/sqljs.js';
import { fromScratch, contents } from '../src/scratch.js';
import { dump } from '../src/codec.js';
import { schema, handlers, live, roles, names } from '../examples/company.js';
import { $, el, plural, when, pause } from './dom.js';
import { timeline } from './timeline.js';
import { inspector } from './inspect.js';

const SQL = await globalThis.initSqlJs();
const fresh = () => openSqljs(SQL);
const rc = await Retcon.on(fresh(), { schema, handlers });
const wrong = await live(rc);
const actions = await rc.history({ limit: 1e9 });
const mistake = await rc.action(wrong);
const after = actions.filter((a) => a.id > wrong).length;
$('since').parentNode.lastChild.data = ' have happened since.';
$('since').textContent = `${after} more actions`;

let plan = null, change = null, code = handlers;
const map = timeline($('line'), { onPick: (id) => { map.choose(id); inspect(id); } });
const base = { actions, lanes: Object.keys(roles), wrong, callout: 'Wrong kettle' };
map.set({ ...base, marks: {} });
$('key').textContent = 'Every stop is one action. Pick any of them to see what it saw and what it did.';

const inspect = inspector($('inspect'), {
  read: async (id) => { const a = await rc.action(id); return a && { ...a, fields: await rc.named(id), cols: Object.fromEntries(a.changes.map(([t]) => [t, rc.world.tables.get(t).cols])) }; },
  entry: (id) => plan?.entries.find((e) => e.id === id),
  canChange: true,
  async run(next) { for (const id of Object.keys(next.amend ?? {})) next.amend[id] = await rc.correct(id, next.amend[id]); await run(next); },
  close: () => map.choose(null),
});

async function run(next, { title, callout, at } = {}) {
  await plan?.discard();
  change = next;
  plan = await rc.plan(next);
  code = { ...handlers, ...next.patch };
  const marks = Object.fromEntries(plan.entries.map((e) => [e.id, e.outcome]));
  const main = at ?? Number(next.remove?.[0] ?? Object.keys(next.amend ?? {})[0] ?? NaN);
  const from = plan.line[0].ts;
  const line = plan.line.some((a) => a.inserted) ? [...actions, ...plan.line.filter((a) => a.inserted).map((a) => ({ ...a, note: plan.entries.find((e) => e.id === a.id).note.after }))].sort((a, b) => a.pos - b.pos) : actions;
  map.set({ ...base, actions: line, marks, wrong: Number.isNaN(main) ? null : main, callout: callout ?? (main === wrong ? 'Wrong kettle' : 'Changed here'), from, after: true, sweep: true });
  const c = plan.summary, gone = (c.removed ?? 0) + (c.dropped ?? 0), diff = (c.changed ?? 0) + (c.inserted ?? 0);
  $('key').replaceChildren(...[[c.actions - gone - diff, 'same', 'would have been decided the same'], [diff, 'changed', 'would have gone differently'], [gone, 'gone', 'taken out']].filter(([n]) => n).map(([n, k, t]) => el('span', {}, el('i', { class: k }), `${n} ${t}`)), el('span', {}, `Worked out in ${Math.round(plan.ms)} ms`));
  $('checked').replaceChildren();
  await result(title);
  for (const b of $('pick').children) b.setAttribute('aria-pressed', String(b.change === next));
}

const usd = (n) => n.toLocaleString('en', { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
const who = (o) => (o.after ?? o.before).to ?? (o.after ?? o.before).item;
const day = (id) => { const a = plan.line.find((x) => x.id === id); return when(a.ts); };
const line = (name, text) => el('li', {}, el('b', {}, name), el('span', {}, text));
const group = (n, text, items, open) => n > 0 && el('details', { open }, el('summary', {}, el('strong', {}, n), el('span', {}, text)), el('ul', {}, items));

/** Everything that already left the building and no longer matches. */
function outside(list) {
  const kinds = { email: ['email', 'emails'], refund: ['refund', 'refunds'], charge: ['card charge', 'card charges'], parcel: ['parcel', 'parcels'], 'supplier order': ['supplier order', 'supplier orders'] };
  const text = { retract: (k) => `${k} went out and should not have`, correct: (k) => `${k} went out with something wrong in it`, send: (k) => `${k} should have gone out and never did` };
  const about = (o) => { const p = o.after ?? o.before; const d = (x) => x.subject ?? (x.amount != null ? `${usd(x.amount)} for the ${x.item}` : `${x.qty ? x.qty + ' × ' : ''}${x.item}`); return o.type === 'correct' ? `Said “${o.before.text ?? d(o.before)}” It should be “${o.after.text ?? d(o.after)}”` : `${d(p)}, ${day(o.action)}`; };
  const out = [];
  for (const type of ['retract', 'correct', 'send']) for (const kind of Object.keys(kinds)) {
    const xs = list.filter((o) => o.type === type && o.kind === kind);
    out.push(group(xs.length, text[type](kinds[kind][xs.length === 1 ? 0 : 1]), xs.map((o) => line(who(o), about(o)))));
  }
  return out;
}

async function result(title) {
  const out = plan.outside, box = $('result');
  const story = change.amend?.[wrong]?.product === 'alta';
  const rows = plan.rows, cash = rows.find((r) => r.table === 'cash');
  const money = cash && el('p', {}, `The shop's balance on Friday night should be ${usd(cash.after.balance)}, not ${usd(cash.before.balance)}.`);
  if (story) {
    const owners = rc.raw.all("SELECT cu.name, o.placed FROM orders o JOIN customer cu ON cu.id=o.customer WHERE o.product='alta' AND o.status='shipped' ORDER BY o.placed").rows;
    const people = [...new Set(owners.map((o) => o[0]))], late = owners.filter((o) => Date.parse(o[1]) > mistake.ts).length;
    const pick = (type, re) => out.filter((o) => o.type === type && o.kind === 'email' && re.test((o.after ?? o.before).subject));
    const scared = pick('retract', /^Stop using your Alto/), cancelled = pick('retract', /^Your Alto kettle order is cancelled/), ads = pick('retract', /Everyone is buying the Alta/);
    const turned = plan.entries.filter((e) => e.name === 'order' && /wanted the Alto/.test(e.note.before) && /bought the Alto/.test(e.note.after));
    const bought = out.filter((o) => o.kind === 'supplier order' && o.type === 'retract');
    const used = new Set([...scared, ...cancelled, ...ads]);
    box.replaceChildren(el('div', { class: 'big' },
      el('div', { class: 'alarm' }, el('h2', {}, `${plural(people.length, 'person', 'people')} have a kettle that can overheat. Nobody told them.`),
        el('p', {}, `Between them they own ${owners.length}. ${late} of those were sold after the supplier's warning arrived.`),
        el('ul', { class: 'names' }, people.map((n) => el('li', {}, n)))),
      el('div', {}, el('h3', {}, 'And the others who deserve to hear from you'), el('div', { class: 'groups sub', style: 'margin-top:16px' },
        group(scared.length, 'times someone was told to unplug a kettle that was perfectly safe', scared.map((o) => line(who(o), day(o.action)))),
        group(cancelled.length, cancelled.length === 1 ? 'good order was cancelled' : 'good orders were cancelled', cancelled.map((o) => line(who(o), day(o.action)))),
        group(turned.length, 'times a customer was turned away from the safe kettle', turned.map((e) => line(names[e.input.customer.slice(1)], when(e.ts)))),
        group(ads.length, 'regulars got an email recommending the dangerous one', ads.map((o) => line(who(o), day(o.action)))),
        group(bought.length, bought.length === 1 ? 'supplier order that should never have been placed' : 'supplier orders that should never have been placed', bought.map((o) => line(o.before.item, `${o.before.qty} for ${usd(o.before.cost)}, ${day(o.action)}`)))),
      money)),
    await threeWays(people.length),
    el('details', { class: 'sub' }, el('summary', {}, `See all ${out.length} messages, payments and parcels that no longer match`), el('div', { class: 'groups', style: 'margin-top:16px' }, outside(out))));
  } else {
    const c = plan.summary, moved = (c.changed ?? 0);
    box.replaceChildren(el('h2', {}, title ?? (moved ? `${plural(moved, 'later decision')} would have gone differently` : 'Nothing else would have changed')),
      el('p', {}, `${plural(rows.length, 'row')} would be different today. `, out.length ? `${plural(out.length, 'message, payment or parcel', 'messages, payments and parcels')} no longer match what should have happened.` : 'Nothing that left the building was wrong.'), money,
      el('div', { class: 'groups', style: 'margin-top:28px' }, outside(out)));
  }
}

/** What you would be left with if you fixed this some other way, measured against a full replay. */
async function threeWays(owners) {
  const truth = contents((await truthFor(change)).db);
  const wrongRows = (db) => { const mine = contents(db); let n = 0; for (const k of truth.keys()) if (!mine.has(k)) n++; return n; };
  await plan.settleCopy();
  const reverted = rc.raw.export();
  const plain = openSqljs(SQL, reverted);
  plain.exec("UPDATE product SET status='on sale' WHERE id='alto'; UPDATE product SET status='recalled' WHERE id='alta'");
  const lost = actions.filter((a) => a.id > wrong), orders = lost.filter((a) => a.name === 'order' && /bought/.test(a.note)).length;
  const cards = [
    ['Restore Tuesday’s backup', `${lost.length} actions lost`, `Including ${orders} orders that customers have already paid for.`],
    ['Fix just that one row', `${wrongRows(plain)} rows still wrong`, `Everything the agents did because of it stays, and all ${owners} owners stay unwarned.`],
    ['Retcon', `${wrongRows(plan.world.raw)} rows wrong`, 'Nobody’s work is lost, and you have a list of who to call.', 'win'],
  ];
  plain.close();
  return el('div', { class: 'sub' }, el('h3', {}, 'The same Friday, fixed three ways'), el('div', { class: 'three' }, cards.map(([a, b, c, k]) => el('div', { class: k }, a, el('strong', {}, b), el('span', {}, c)))));
}

/** The oracle: the edited list of actions, run on an empty shop. */
async function truthFor(ch) {
  const gone = new Set(plan.entries.filter((e) => e.outcome === 'removed').map((e) => e.id));
  const list = plan.line.length === actions.length ? plan.line : [...actions.filter((a) => a.pos < plan.line[0].pos), ...plan.line];
  const byId = new Map(actions.map((a) => [a.id, a]));
  return fromScratch(fresh(), schema, { ...handlers, ...ch.patch }, list.filter((a) => !gone.has(a.id)).map((a) => ({ ...a, input: ch.amend?.[a.id] ?? (a.inserted ? a.input : byId.get(a.id).input) })));
}

async function compare() {
  const slow = await truthFor(change);
  await plan.settleCopy();
  const a = contents(plan.world.raw), b = contents(slow.db);
  const rows = [...b.keys()].filter((k) => !a.has(k)).length + [...a.keys()].filter((k) => !b.has(k)).length;
  const want = new Map(rc.raw.all('SELECT id, want FROM _retcon_effects').rows);
  for (const o of plan.entries) { for (const e of o.effects.before) want.delete(e.id); for (const e of o.effects.after) want.set(e.id, dump(e.payload)); }
  const theirs = Object.entries(slow.effects), msgs = theirs.filter(([id, p]) => want.get(id) !== p).length + Math.max(0, want.size - theirs.length);
  slow.db.close();
  return { rows: b.size, messages: theirs.length, off: rows + msgs };
}

const right = { ...mistake.input, product: 'alta' };
/** The missing rule: customers who have spent $150 or more pay 10% less. */
const patched = (c, input) => handlers.order({ ...c, one: async (sql, params) => {
  const row = await c.one(sql, params);
  if (!sql.includes('FROM product')) return row;
  const { spent } = await c.one('SELECT spent FROM customer WHERE id=?', [input.customer]);
  return spent >= 150 ? { ...row, price: Math.round(row.price * 90) / 100 } : row;
} }, input);
const presets = [
  ['A bug in the code', 'Checkout was meant to give regulars 10% off once they had spent $150. It never did. Fix the code, and every sale it got wrong.', { patch: { order: patched } }, { title: 'The bug is fixed, and so is what it did' }],
  ['An agent you no longer trust', 'Take out everything the buying agent did all week, and nothing else.', { distrust: { actor: 'Buying agent' } }, { title: 'A week without the buying agent' }],
  ['Something that arrived late', 'An email from Tuesday turns up in spam: Kofi had ordered a reed lamp. Put the order where it belonged.', { insert: [{ after: wrong, name: 'order', actor: 'Customers', input: { customer: 'c10', product: 'lamp' } }] }, { title: 'Kofi’s lamp, back on Tuesday' }],
  ['A price that was never agreed', 'Lund Lighting’s price rise on Monday was a mistake. Pretend the mail never came.', { remove: [actions.find((a) => a.name === 'inbox').id] }, { title: 'Monday’s price rise never happened' }],
];
$('pick').replaceChildren(...presets.map(([name, text, ch, opts]) => { const b = el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => busy(b, async () => { await run(ch, opts); $('people').scrollIntoView(); }) }, el('b', {}, name), text); b.change = ch; return b; }));

async function busy(b, fn) { b.disabled = true; await pause(20); try { await fn(); } catch (e) { console.error(e); $('key').textContent = 'That did not work: ' + e.message; } finally { b.disabled = false; } }
$('amend').onclick = () => busy($('amend'), async () => { await run({ amend: { [wrong]: right } }); });
$('remove').onclick = () => busy($('remove'), async () => { await run({ remove: [wrong] }, { title: 'If the recall had never been recorded' }); });
$('check').onclick = () => busy($('check'), async () => {
  const r = await compare();
  $('checked').replaceChildren(el('p', { class: 'score' }, r.off ? `${r.off} differences. Retcon is wrong here.` : `Identical: ${plural(r.rows, 'row')} and ${plural(r.messages, 'message')}`));
});
$('many').onclick = () => busy($('many'), async () => {
  const n = 40, keep = [plan, change], ticks = Array.from({ length: n }, () => el('i', { class: 'todo' })), score = el('p', { class: 'score', role: 'status' });
  $('checked').replaceChildren(el('div', { class: 'ticks', 'aria-hidden': 'true' }, ticks), score);
  let good = 0, skipped = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const a = actions[Math.floor(Math.random() * actions.length)];
    change = a.name === 'order' && Math.random() < 0.6 ? { amend: { [a.id]: { ...a.input, product: ['alto', 'mug', 'lamp', 'throw'][Math.floor(Math.random() * 4)] } } } : { remove: [a.id] };
    plan = await rc.plan(change);
    const r = await compare();
    good += !r.off;
    const c = plan.summary; total += c.actions; skipped += c.actions - (c.changed ?? 0) - (c.removed ?? 0);
    ticks[i].className = r.off ? 'no' : '';
    await plan.discard();
    score.textContent = `${good} of ${i + 1} identical to a full replay`;
    await pause();
  }
  [plan, change] = keep;
  $('checked').append(el('p', {}, `Across those ${n} changes, ${Math.round((skipped / total) * 100)}% of later decisions stood as they were.`));
});

$('result').replaceChildren(el('h2', {}, 'On Thursday someone could fix the product page. That stops new mistakes, not old ones.'), el('p', {}, 'Orders were cancelled, refunds went out, stock was bought and regulars got an email. Choose “Make it the right kettle” above to see who it reached.'));
document.documentElement.dataset.ready = '1';
