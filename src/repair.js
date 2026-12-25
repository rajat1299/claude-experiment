import { dump, load, objects, same } from './codec.js';
import { bareName, columnsOf, corrected, fields } from './fields.js';
import { Recorder, SETTING, memoOf, short, told } from './recorder.js';
import { Reads, matters } from './reads.js';
import { pause } from './pause.js';
import { clip, spoken } from './words.js';

/*
 * How a repair works
 *
 * 1. Copy the database and roll the copy back to just before the first thing that changes.
 * 2. Walk forward again. Keep a list of every row that differs between the old world and the new one: the drift.
 * 3. An action that no drifting row could have mattered to cannot have seen anything different. Its recorded rows are reused as they are.
 * 4. Otherwise ask its recorded questions again. Same answers: same decisions, so only its arithmetic is redone.
 * 5. Different answers: run its code again, or ask the agent again, or hold it for a person.
 * 6. When the drift is empty and nothing else changes, the rest of history is untouched. Stop.
 */

const LIGHT = 'id,rev,pos,ts,actor,session,name,state,tables';

/** Rows that differ between the two worlds, right now. */
class Drift {
  rows = new Map();
  perTable = new Map();
  touches(reads) {
    return reads.some((r) => (typeof r === 'string' ? this.perTable.get(r)?.size > 0 : this.perTable.get(r.t)?.size > 0 && matters(this.perTable.get(r.t).values(), r.rows)));
  }
  update(by, before, after) {
    const o = new Map(before.map((c) => [c[0] + '\0' + c[1], c]));
    const n = new Map(after.map((c) => [c[0] + '\0' + c[1], c]));
    for (const id of new Set([...o.keys(), ...n.keys()])) {
      const oc = o.get(id), nc = n.get(id), d = this.rows.get(id);
      const old = oc ? oc[3] : d ? d.old : nc[2];
      const now = nc ? nc[3] : d ? d.now : oc[2];
      const [table, key] = oc ?? nc;
      const mine = this.perTable.get(table) ?? this.perTable.set(table, new Map()).get(table);
      if (same(old, now)) { this.rows.delete(id); mine.delete(id); continue; }
      const row = { table, key, old, now, by };
      this.rows.set(id, row);
      mine.set(id, row);
    }
  }
  /** Which actions put the difference there that this answer picked up. Exact when the answer shows the row's key, a guess otherwise. */
  sources(diff) {
    const rows = diff.tables.flatMap((t) => [...this.rows.values()].filter((r) => r.table === t));
    const cells = (r) => new Set((r?.v ?? []).map(dump));
    const a = cells(diff.before), b = cells(diff.after);
    const shown = new Set([...a].filter((x) => !b.has(x)).concat([...b].filter((x) => !a.has(x))).flatMap((x) => load(x)).map(String));
    const params = new Set(Object.values(diff.params ?? {}).map(String));
    const hits = rows.filter((r) => shown.has(r.key) || params.has(r.key));
    return [...new Set((hits.length ? hits : rows).map((r) => r.by))].slice(-5);
  }
}

/** Rows whose recorded values have not been written into the copy yet. Most never need to be. */
class Pending {
  tables = new Map();
  constructor(world) { this.world = world; }
  add([table, key, before, after]) {
    let m = this.tables.get(table);
    if (!m) this.tables.set(table, m = new Map());
    const known = m.get(key);
    // Going forward, new rows arrive in the order they were first added.
    if (!before) m.delete(key);
    m.set(key, [table, key, before ?? known?.[2] ?? known?.[3], after]);
  }
  has(tables) { return tables.some((t) => this.tables.has(t)); }
  async flush(tables = [...this.tables.keys()]) {
    const all = [];
    for (const t of tables) { const m = this.tables.get(t); if (m) { for (const c of m.values()) all.push(c); this.tables.delete(t); } }
    await this.world.force(all);
  }
}

/** What is not as it was in a question, one line for each. */
export const differing = (brief) => (brief?.seen ?? []).filter((s) => s.outcome || s.back || 'sawBefore' in s || 'was' in s).map((s) => dump([s.id, s.part, s.outcome, s.saw, ...('was' in s ? [s.did] : [])]));

/** A question that was already open keeps what the agent saw when it decided, not what an earlier repair made of it. */
function stillOpen(old, now) {
  if (!old) return now;
  const at = (s) => `${s.id}/${s.part ?? ''}`, then = new Map((old.brief?.seen ?? []).map((s) => [at(s), s]));
  const seen = now.brief?.seen.map((s) => {
    const o = then.get(at(s)), first = o && 'sawBefore' in o ? o.sawBefore : 'sawBefore' in s ? s.sawBefore : o?.saw;
    const { sawBefore, ...rest } = s;
    void sawBefore;
    if (o) delete rest.back;
    if (o && 'was' in o && !same(o.was, s.did)) rest.was = o.was;
    return first === undefined || same(first, s.saw) ? rest : { ...rest, sawBefore: first };
  });
  return { ...now, because: now.because ?? old.because, brief: now.brief && { ...now.brief, seen: [...(old.brief?.seen ?? []).filter((s) => !seen.some((n) => n.id === s.id && (n.part === s.part || n.part == null || s.part == null))), ...seen] } };
}

/** History as it was before one repair: that repair and every later one are undone, and whatever happened since stays. */
async function undoing(db, back, put, pins, codeNow) {
  const revs = await db('SELECT change,stats FROM _retcon_revisions WHERE rev >= ? ORDER BY rev', [back]);
  if (!revs.length) throw new Error(`There is no repair ${back}.`);
  if (back <= Number((await db("SELECT value FROM _retcon_meta WHERE key='settled'"))[0]?.[0] ?? 0)) throw new Error(`Repair ${back} can no longer be undone, because part of what was repaired since has been deleted from history.`);
  for (const [id, name, state, input, mine, code] of await db('SELECT id,name,state,input,pins,code FROM _retcon_log WHERE ended IS NULL AND rev >= ? ORDER BY pos', [back])) {
    const [was] = await db('SELECT state,input,held,pins,code FROM _retcon_log WHERE id=? AND rev < ? ORDER BY rev DESC LIMIT 1', [id, back]);
    if (!was || was[0] === 'removed') { if (state !== 'removed') await put(id, { type: 'remove' }); continue; }
    // The ids it had then are its own again, if they are free.
    if (was[3] !== mine) pins.set(id, load(was[3]));
    const last = state === 'removed' && (await db("SELECT input FROM _retcon_log WHERE id=? AND state != 'removed' ORDER BY rev DESC LIMIT 1", [id]))[0][0];
    if (last === was[1]) await put(id, { type: 'restore', held: load(was[2]) });
    // Code is not kept, so what was done by other code can only be undone by whoever still has that.
    else if (code !== was[4] && codeNow(name) !== was[4]) throw new Error(`Repair ${back} or one after it changed the code of ${name}. To undo it, open this with the old version of ${name}, or put that back with another patch first.`);
    // An agent's steps are what they were by decision, so they are put back one by one. Code just runs again if it has to.
    else if (state === 'removed' || input !== was[1] || code !== was[4] || (name[0] === '@' && name !== '@outside')) await put(id, { type: 'amend', input: load(was[1]), back: true, held: load(was[2]) });
  }
  return load(revs[0][1]).last ?? 0;
}

/**
 * A question is kept with what is different in it. Whoever answers needs the rest of the conversation as well:
 * which pen to take also depends on what the animal weighs. The last `most` unchanged steps are put back where they were.
 */
export async function recall(db, brief, pos, most = 20) {
  if (!brief?.session) return brief;
  const at = new Map(await db("SELECT id, pos FROM _retcon_log WHERE ended IS NULL AND session=? AND pos < ? AND name IN ('@look','@do','@tx') AND state != 'removed' ORDER BY pos", [brief.session, pos]));
  const have = new Set(brief.seen.map((s) => s.id)), rest = [...at.keys()].filter((id) => !have.has(id)), seen = [...brief.seen];
  for (const id of rest.slice(-most)) {
    const [[name, input, result, error]] = await db('SELECT name, input, result, error FROM _retcon_log WHERE id=? AND ended IS NULL', [id]), did = load(input), saw = error ? { error } : load(result);
    const i = seen.findIndex((s) => (at.get(s.id) ?? pos) > at.get(id));
    seen.splice(i < 0 ? seen.length : i, 0, ...(name !== '@tx' ? [{ id, did, saw }] : error ? [] : did.steps.flatMap((s, part) => (s.sql && !SETTING.test(s.sql) ? [{ id, part, did: s, saw: saw?.[part] ?? null }] : []))));
  }
  // And what this one went on to do, which is asked about by itself where it matters.
  // `next`: without looking at anything again. Those can be answered for at the same time.
  const all = (await db("SELECT id, name, input FROM _retcon_log WHERE ended IS NULL AND session=? AND pos > ? AND name IN ('@look','@do','@tx','@effect') AND state = 'ok' ORDER BY pos LIMIT 40", [brief.session, pos])), look = all.findIndex(([, name]) => name === '@look' || name === '@tx');
  const later = all.flatMap(([id, name, input], i) => (name === '@look' ? [] : [{ id, did: load(input), ...((look < 0 || i < look) && { next: true }) }])).slice(0, 25);
  return { ...brief, seen, ...(rest.length > most && { more: rest.length - most }), ...(later.length && { later }) };
}

const ANSWERS = ['keep', 'drop', 'replace'];
/** What somebody who is asked again would have done as well: [{ sql, params }] or [{ kind, payload }], as actions. */
export const more = (also) => also.map((x) => {
  if (typeof x?.sql === 'string') return { name: '@do', input: { sql: x.sql, params: x.params ?? [] } };
  if (typeof x?.kind === 'string' && x.payload != null) return { name: '@effect', input: { kind: x.kind, payload: x.payload } };
  throw new Error('What should have been done as well is a list of {"sql": "…", "params": […]} or {"kind": "email", "payload": {…}}.');
});

/** The values that tell a changed answer apart from an unchanged one, and the ones a removed step was about: each with the names it had. */
function telling(seen) {
  const out = new Map(), add = (to, v, name) => { if (v != null && v !== '' && typeof v !== 'boolean') { const k = String(v).toLowerCase(); (to.get(k) ?? to.set(k, new Set()).get(k)).add(String(name).toLowerCase()); } };
  const leaves = (v, to, name = '') => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, to, Array.isArray(v) ? name : k); else add(to, v, name); };
  const said = ({ sql, params, payload, steps }, to) => { for (const s of steps ?? []) said(s, to); leaves(params, to); leaves(payload, to); for (const [m] of (sql ?? '').matchAll(/'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b/g)) add(to, m.replace(/^'|'$/g, ''), ''); for (const f of sql ? fields('@do', { sql, params }) : []) add(to, f.value, f.name); };
  for (const s of seen) {
    const old = s.was ?? s.before;
    if (old) { // what this one had written itself, and what it should have been
      const a = new Map(), b = new Map();
      said(old, a); said(s.did, b);
      for (const [x, y] of [[a, b], [b, a]]) for (const [v, names] of x) if (!y.has(v)) for (const n of names) add(out, v, n);
    }
    if (!s.outcome && !s.back && !('sawBefore' in s)) continue;
    if (s.outcome || s.back || !Array.isArray(s.saw) || !Array.isArray(s.sawBefore)) { said(s.did, out); continue; }
    const a = new Set(s.sawBefore.map(dump)), b = new Set(s.saw.map(dump)), common = new Map(), odd = new Map();
    for (const r of [...s.sawBefore, ...s.saw]) leaves(r, a.has(dump(r)) && b.has(dump(r)) ? common : odd);
    for (const [v, names] of odd) if (!common.has(v)) for (const n of names) add(out, v, n);
  }
  return { out, said };
}

/** Which rows an answer has, whatever else it says about them. People look at a name or a number first. */
const whose = (rows) => rows.map((r) => dump(Object.values(r)[0])).sort();

/** A guess for sorting only: does this decision mention, or touch, anything that is different now? */
function related(brief, changes, drift, cols, mentions = false) {
  // What is about to be asked anyway is related in more ways than something that is only asked about if it `mentions` it.
  if (!mentions) {
    if (brief.kept?.error || brief.kept?.rows.length) return true;
    if (brief.seen.some((s) => s.id === brief.decision.action && 'sawBefore' in s) || changes.some(([t, k]) => drift.rows.has(t + '\0' + k))) return true;
    // Of a long answer only the first rows are kept. What is different further on cannot be compared, so it counts.
    if (brief.seen.some((s) => 'sawBefore' in s && [s.saw, s.sawBefore].some((r) => Array.isArray(r) && r.at(-1)?.['…']))) return true;
  }
  // Whoever looks at one small thing and then acts, acts on that. A refund of 13 does not mention the prices 1 and 14 it was worked out from.
  const upTo = brief.seen.slice(brief.seen.findLastIndex((s) => s.id !== brief.decision.action && /^\s*(insert|update|delete|replace|merge)\b/i.test(s.did.sql ?? '')) + 1);
  if (!mentions && upTo.some((s) => 'sawBefore' in s && [s.saw, s.sawBefore].every((r) => Array.isArray(r) && r.length < 3))) return true;
  // Something to choose from that was not there, or that is gone: the choice need not mention it.
  if (!mentions && upTo.some((s) => Array.isArray(s.sawBefore) && Array.isArray(s.saw) && !same(whose(s.saw), whose(s.sawBefore)))) return true;
  const { out, said } = telling(brief.seen), mine = new Map(), { step, input } = brief.decision;
  delete brief.about;
  said(input, mine);
  const text = [...mine.keys()].join(' '), named = fields('@' + step, input).map((f) => ({ ...f, name: bareName(f.name) }));
  // The rows it wrote know the names of values that the statement gives without one.
  for (const [t, , before, after] of changes) for (const [i, name] of (cols(t) ?? []).entries()) for (const r of mentions ? [after] : [before, after]) if (r?.[i] != null && (/id$/i.test(name) || !same(before?.[i], after?.[i]))) { named.push({ name, value: r[i] }); mine.set(String(r[i]).toLowerCase(), null); }
  // A 2 is in everything. A small number only counts under the same name: grams and grams, or id and animal_id.
  const small = (v) => /^-?\d{1,3}$/.test(v), alike = (a, b) => a === b || (a === 'id' && /id$/i.test(b)) || (b === 'id' && /id$/i.test(a));
  // In the middle of a text it counts from two digits on, unless it only tells rows apart: "hardy to -15".
  const inText = (v, cols) => /\d\d/.test(v) && [...cols].some((c) => c && !/id$/i.test(c)) && [...mine.keys()].some((t) => t !== v && new RegExp(`(?<![\\d.,-])${v}(?![\\d]|[.,]\\d)`).test(t));
  const hits = [...out].filter(([v, cols]) => (small(v) ? inText(v, cols) || named.some((f) => String(f.value) === v && [...cols].some((c) => alike(c, f.name.toLowerCase()))) : mine.has(v) || (v.length > 2 && !/^[\d.]+$/.test(v) && text.includes(v))));
  // A long statement is shown by its beginning only, so say where in it the matter comes up.
  const all = spoken(input).replace(/\s+/g, ' '), at = hits.map(([v]) => [small(v) ? all.search(new RegExp(`\\b${v}\\b`)) : all.toLowerCase().indexOf(v), v.length]).filter(([i]) => i >= 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (at?.[0] > 100) brief.about = clip(all.slice(Math.max(0, at[0] - 20)), at[1] + 60);
  return hits.length > 0;
}

async function resolve(rc, db, change) {
  const jobs = new Map();
  const put = async (id, job) => {
    const [row] = await db('SELECT state FROM _retcon_log WHERE id=? AND ended IS NULL', [id]);
    if (!row) throw new Error(`There is no action ${id}.`);
    if (job.type === 'remove' && row[0] === 'removed') throw new Error(`Action ${id} is already taken out.`);
    if (job.type === 'restore' && row[0] !== 'removed') throw new Error(`Action ${id} was not taken out, so there is nothing to put back.`);
    jobs.set(Number(id), job);
  };
  const pins = new Map();
  // What was there before the repair that is undone sees again what it saw then, so there is nothing to ask it.
  const calmed = change.back == null ? 0 : await undoing(db, Number(change.back), put, pins, (name) => rc.handlers[name] && rc.codeOf(name, rc.handlers[name]));
  for (const id of change.remove ?? []) await put(id, { type: 'remove' });
  for (const [id, input] of Object.entries(change.amend ?? {})) await put(id, { type: 'amend', input });
  for (const id of change.restore ?? []) await put(id, { type: 'restore' });
  if (change.distrust) {
    const { actor, session } = change.distrust;
    const since = change.distrust.since == null ? 0 : (await db('SELECT pos FROM _retcon_log WHERE id=? AND ended IS NULL', [change.distrust.since]))[0]?.[0] ?? change.distrust.since;
    if (!actor && !session) throw new Error('distrust needs an actor or a session.');
    const rows = await db(`SELECT id FROM _retcon_log WHERE ended IS NULL AND state != 'removed' AND ${actor ? 'actor' : 'session'}=? AND pos >= ?`, [actor ?? session, since]);
    for (const [id] of rows) if (!jobs.has(id)) jobs.set(id, { type: 'remove' });
  }
  const patch = change.patch ?? {};
  for (const [name, fn] of Object.entries(patch)) {
    if (typeof fn !== 'function') throw new Error(`patch.${name} must be a function.`);
    for (const [id] of await db(`SELECT id FROM _retcon_log WHERE ended IS NULL AND state != 'removed' AND name=? AND pos >= ?`, [name, change.since ?? 0])) if (!jobs.has(id)) jobs.set(id, { type: 'patch' });
  }
  const inserts = [], top = Math.floor(Math.max(...(await db('SELECT coalesce(max(id),0), coalesce(max(pos),0) FROM _retcon_log'))[0])) + 1;
  for (const [i, a] of (change.insert ?? []).entries()) {
    const [anchor, side] = a.before != null ? [a.before, 'before'] : [a.after, 'after'];
    const row = (await db('SELECT pos, ts FROM _retcon_log WHERE id=? AND ended IS NULL', [anchor]))[0];
    if (!row) throw new Error(`There is no action ${anchor} to insert next to.`);
    const next = (await db(`SELECT ${side === 'before' ? 'max' : 'min'}(pos) FROM _retcon_log WHERE ended IS NULL AND pos ${side === 'before' ? '<' : '>'} ?`, [row[0]]))[0][0] ?? row[0] + (side === 'before' ? -1 : 1);
    const f = (i + 1) / (change.insert.length + 1);
    const pos = side === 'after' ? row[0] + (next - row[0]) * f : next + (row[0] - next) * f;
    if (pos === row[0] || pos === next) throw new Error('No room left at this point in history.');
    inserts.push({ id: top + i, rev: -1, pos, ts: a.ts ?? row[1], actor: a.actor ?? 'app', session: a.session ?? null, name: a.name, state: 'ok', tables: [], reads: [], input: a.input ?? null, inserted: true, own: a.own });
  }
  return { jobs, inserts, patch, pins, calmed, free: top + inserts.length };
}

const clockOf = ({ pins: { $now, $set } }) => ({ ...($now && { $now }), ...($set && { $set }) });
/** An action that now fails, or adds fewer rows, keeps the ids it was given before, in case a later repair makes it add them again. */
const keepPins = (old, now) => ({ ...old, ...Object.fromEntries(Object.entries(now).map(([t, list]) => [t, Array.isArray(list) ? [...list, ...(old[t] ?? []).slice(list.length)] : list])) });
const MOVED = new Error('History kept moving while the repair was being applied. Try again.');
const headOf = async (db) => (await db('SELECT count(*), max(pos), (SELECT count(*) FROM _retcon_revisions) FROM _retcon_log'))[0];

/** A frozen copy of the database in which every change is in the log. */
async function freeze(rc, calm) {
  await rc.settleIn();
  const world = new rc.raw.World(await rc.raw.fork(calm));
  try {
    await world.loadSchema();
    // Something can still slip in between those two steps. The copy then writes it down for itself, and the real log catches up later.
    world.ahead = await Object.create(rc, { world: { value: world }, raw: { value: world.raw } }).claimOutside();
    return world;
  } catch (e) { await world.raw.close(); throw e; }
}

export async function plan(rc, change, opts = {}) {
  const started = performance.now(), asks = new Map(), memory = opts.memory ?? new Map();
  for (let tries = 0; ; tries++) {
    try { return Object.assign(await attempt(rc, change, { ...opts, memory, calm: rc.world.calming(tries > 2 ? rc.world.tables.keys() : []) }), { ms: performance.now() - started }); } catch (e) {
      if (opts.world) throw e;
      if (e.question) {
        const { id, key, fn } = e.question, n = (asks.get(id) ?? 0) + 1;
        if (id && n > 20) throw new Error(`What action ${id} is asked about keeps changing, because other programs are busy with it. Try again at a quieter moment.`);
        asks.set(id, n);
        memory.set(key, await fn());
        tries = 0;
      } else if (!e.again || tries > 40) throw e;
      else await pause(tries);
    }
  }
}

async function attempt(rc, change, { rethink = null, brute = false, answer = false, memory, onStep = null, calm, world = null }) {
  world ??= await freeze(rc, calm);
  try {
  const db = async (sql, params) => (await world.raw.own(sql, params)).rows;
  const { jobs, inserts, patch, pins, calmed, free: spare } = await resolve(rc, db, change);
  if (!jobs.size && !inserts.length && !pins.size) throw new Error(change.back == null ? 'Nothing in history matches this change.' : 'Everything is already as it was before that repair.');
  const grown = new Set(), promised = new Map(); // who added something to what they had done, and what was answered ahead
  let free = spare;
  let first = Math.min(...inserts.map((i) => i.pos));
  for (const id of [...jobs.keys(), ...pins.keys()]) first = Math.min(first, (await db('SELECT pos FROM _retcon_log WHERE id=? AND ended IS NULL', [id]))[0][0]);
  const floor = Number(await rc.meta('floor'));
  if (first <= floor) { const why = await rc.meta('ended'); throw new Error(`This action can no longer be repaired, because ${why ? `${why} after it. What came before a change like that can only be read` : 'it is older than what is kept of history'}.`); }

  const head = await headOf(db);
  if (world.ahead) head[0] = null; // never equal to the real log, so the repair is worked out again before it is applied
  const handlers = { ...rc.handlers, ...patch };
  const line = (await db(`SELECT ${LIGHT} FROM _retcon_log WHERE ended IS NULL AND pos >= ? ORDER BY pos`, [first]))
    .map((r) => ({ id: r[0], rev: r[1], pos: r[2], ts: r[3], actor: r[4], session: r[5], name: r[6], state: r[7], reads: load(r[8]) })).map((a) => ({ ...a, tables: a.reads.map((r) => r.t ?? r) }));
  // Which conversation an action belongs to. Ordinary programs have none: one transaction has nothing to do with the next.
  const alone = new Set(await rc.programs());
  for (const a of [...line, ...inserts]) a.talk = alone.has(a.actor) ? null : a.session;
  for (const i of inserts) line.splice(line.findIndex((a) => a.pos > i.pos) < 0 ? line.length : line.findIndex((a) => a.pos > i.pos), 0, i);
  // Rows written down before a column was added are given that column, as the database did with the rows that were there.
  const fit = (changes) => changes.map(([t, k, b, c, ...more]) => [t, k, rc.widen(t, b), rc.widen(t, c), ...more]);
  const changesOf = async (a) => (a.inserted ? [] : fit(load((await db('SELECT changes FROM _retcon_log WHERE id=? AND rev=?', [a.id, a.rev]))[0][0])));
  const full = async (a) => { const old = await row(a); return { ...old, changes: fit(old.changes), had: old.pins, pins: pins.has(a.id) ? keepPins(old.pins, pins.get(a.id)) : old.pins }; };
  const row = async (a) => (a.inserted ? { input: a.input, ops: [], changes: [], pins: {}, effects: [], result: null, error: null } : (({ cols, rows }) => Object.fromEntries(cols.map((c, i) => [c, ['error', 'code', 'note'].includes(c) ? rows[0][i] : load(rows[0][i])])))(
    await world.raw.own('SELECT input,ops,changes,pins,effects,result,error,code,note,held FROM _retcon_log WHERE id=? AND rev=?', [a.id, a.rev])));

  const ids = await world.ids();

  const pending = new Pending(world), drift = new Drift();
  for (let i = line.length - 1; i >= 0; i--) for (const [t, k, before, after] of await changesOf(line[i])) pending.add([t, k, after, before]);

  const entries = [], updates = [], count = { untouched: 0, rechecked: 0, rerun: 0, rethought: 0, held: 0 };
  const unsettled = new Map(); // sessions whose agent has now seen something different
  const doubt = new Set(); // sessions whose agent had written something that has been corrected
  const context = new Map(); // what each session has seen in the new world, for briefs
  const keeps = [];
  let left = jobs.size + inserts.length, reached = line.length;

  const run = async (a, old, job, how) => {
    // Numbers that the database gave out in an earlier attempt are used again, so that nobody is asked the same thing with another number in it.
    const lists = (p = {}) => Object.fromEntries(Object.entries(p).filter(([, l]) => Array.isArray(l))), slate = 'pins' + a.id, given = world.raw.locks ? keepPins(memory.get(slate) ?? {}, old.pins) : old.pins;
    // First try with only the tables it used last time; if it reaches further, bring everything up to date and start over.
    for (const wide of [false, true]) {
      if (wide) await pending.flush(); else await pending.flush(a.tables);
      const rec = new Recorder(world, a, { pins: given, freshId: ids.fresh, width: (t) => rc.widthAt(t, a.pos) });
      const saved = ids.save();
      let reachedPast = false;
      rec.guard = ({ tables, opaque }) => { if (opaque ? pending.tables.size : pending.has(tables)) { reachedPast = true; throw new Error('retcon: table not ready'); } };
      await world.step();
      await world.prepare(rec, given);
      const out = await how(rec);
      if (world.raw.locks) memory.set(slate, keepPins(memory.get(slate) ?? {}, lists(rec.pins)));
      if (rec.again) throw rec.again;
      if (reachedPast) { await world.undo(); ids.back(saved); continue; }
      if (rec.ask) throw Object.assign(new Error('waiting for an answer'), { question: rec.ask });
      if (out.keep) {
        // Checks that were put off until the end of the action come now.
        try { await world.settle(rec); await world.keep(); } catch (e) {
          if (e.again) throw e;
          await world.undo();
          ids.back(saved);
          return { rec, ...out, keep: false, state: 'failed', result: null, error: e.message, changes: [], effects: [], pins: clockOf(rec) };
        }
        out.changes &&= rec.changes;
      } else { await world.undo(); ids.back(saved); }
      return { rec, ...out };
    }
  };

  const execute = (a, old, job, input, dry = false) => run(a, old, job, async (rec) => {
    const fn = handlers[a.name];
    rec.memo = memoOf(old.ops);
    rec.memory = memory;
    try {
      const result = load(dump((await fn(rec.ctx, input)) ?? null));
      return { keep: !dry, state: 'ok', result, error: null, changes: rec.changes, effects: rec.effects, pins: rec.pins };
    } catch (e) { return { keep: false, state: 'failed', result: null, error: e.message, changes: [], effects: [], pins: clockOf(rec) }; }
  });

  /** No code to run: repeat the same statements on the new facts, and flag it. */
  const repeat = (a, old, job, input, dry = false) => run(a, old, job, async (rec) => {
    await rec.recheck(old.ops, { compare: false });
    const failed = rec.ops.find((o) => o.e && !old.ops.some((p) => p.sql === o.sql && p.e));
    if (failed) return { keep: false, state: 'failed', result: null, error: failed.e, changes: [], effects: old.effects, pins: clockOf(rec) };
    return { keep: !dry, state: old.error ? 'failed' : 'ok', result: old.result, error: old.error, changes: rec.changes, effects: old.effects, pins: rec.pins };
  });

  /** What it did when it was decided. An earlier repair may have repeated it since, while its question stayed open. */
  const did = (old) => (old.held?.did ? fit(old.held.did) : old.changes);
  /** What an action does to rows now that it did not do when it was decided, as rows that people can read. */
  const instead = (old, now) => {
    if (now.state === 'failed') return { error: now.error };
    const by = (cs) => new Map(cs.map(([t, k, , x]) => [t + ' ' + k, [t, x]])), then = by(did(old)), here = by(now.changes), out = [];
    for (const at of new Set([...then.keys(), ...here.keys()])) if (!same(then.get(at)?.[1], here.get(at)?.[1])) { const [t] = here.get(at) ?? then.get(at), names = (r) => (r ? world.named(t, r) : null); out.push({ at, then: then.has(at) ? names(then.get(at)[1]) : undefined, now: here.has(at) ? names(here.get(at)[1]) : undefined }); }
    return { rows: out.slice(0, 30), more: Math.max(0, out.length - 30) };
  };

  /** A change made outside Retcon has no reasons on record, only values. Keep the columns that person set; leave the others as the new history has them. */
  const merge = async (a, old, fixed) => {
    await pending.flush(a.tables);
    let clash = null;
    const out = [];
    // What that person did is what was written down first, not what an earlier repair could keep of it.
    const did = a.rev ? fit(load((await db('SELECT changes FROM _retcon_log WHERE id=? ORDER BY rev LIMIT 1', [a.id]))[0][0])) : old.changes.map((c) => [...c]);
    // Unless somebody has said since what it should have been.
    const said = (table, key, col) => col in Object(fixed?.[`${table} ${key}`]);
    for (const c of did) { const { cols } = world.tables.get(c[0]); if (c[3] && fixed?.[`${c[0]} ${c[1]}`]) c[3] = c[3].map((v, i) => (said(c[0], c[1], cols[i]) ? fixed[`${c[0]} ${c[1]}`][cols[i]] : v)); }
    // Another key is another row.
    if (fixed) for (const c of [...did]) {
      const t = world.tables.get(c[0]), key = c[3] && world.keyOf(t, c[3]);
      if (!c[3] || key === c[1]) continue;
      const there = await world.row(c[0], c[3]);
      if (there && !did.some((x) => x[0] === c[0] && x[1] === key && !x[3])) throw new Error(`There already is a row ${key} in ${c[0]}.`);
      if (c[2]) { did.push([c[0], key, null, c[3], c[1]]); c[3] = null; } else c[1] = key;
    }
    const from = new Map(did.filter((c) => c[4] != null).map((c) => [c[0] + '\0' + c[4], c])), was = new Map(did.map((c) => [c[0] + '\0' + c[1], c]));
    for (const [table, key, before, after, old] of did) {
      const now = await world.row(table, before ?? after);
      // The same row under a new key: carry over what the new history makes of the rest of it.
      if (!after && from.has(table + '\0' + key)) { if (now) out.push([table, key, now, null]); else clash = 'The row that was edited no longer exists.'; continue; }
      if (old != null && was.get(table + '\0' + old)?.[2]) {
        const then = was.get(table + '\0' + old)[2], cur = await world.row(table, then);
        if (cur) out.push([table, key, now, after.map((v, i) => (same(then[i], v) ? cur[i] : v))]);
        continue;
      }
      if (!after) { if (now) out.push([table, key, now, null]); continue; }
      if (!before) { if (now) clash = 'A row with this key exists now.'; out.push([table, key, now, after]); continue; }
      if (!now) { clash = 'The row that was edited no longer exists.'; continue; }
      const { cols, stored } = world.tables.get(table);
      const merged = now.map((v, i) => { if (same(before[i], after[i]) || (stored && !stored.includes(cols[i]))) return v; if (!same(now[i], before[i]) && !said(table, key, cols[i])) clash = `${table}.${cols[i]} was set by hand on top of a value that has since changed.`; return after[i]; });
      out.push([table, key, now, merged]);
    }
    // Something else may have a unique value now that it did not have then. Keep what fits, and ask about the rest.
    if (out.length && !(await world.fits(out))) {
      clash = 'It does not fit with what is there now.';
      for (const c of out.splice(0)) if (await world.fits([c])) out.push(c);
    }
    // Generated columns work themselves out again, and a corrected value is written the way the database writes it.
    for (const c of out) { const t = world.tables.get(c[0]); if (c[3] && ((t.stored && t.stored.length < t.cols.length) || fixed?.[`${c[0]} ${c[1]}`])) c[3] = await world.row(c[0], c[3]); }
    const reads = new Reads();
    reads.changes(world, [...did, ...out]);
    return { rec: { reads, ops: [] }, state: 'ok', result: null, error: null, changes: out.filter(([, , b, c]) => !same(b, c)), effects: [], pins: {}, clash };
  };

  /** What an agent has seen of one of its steps, now that it came out as `now` instead of as `was`. */
  const viewed = ({ id, name }, input, was, now) => {
    const tell = (r) => (r.error ? { error: r.error } : r.result), back = was.state === 'removed';
    if (now.state === 'removed') return [{ id, did: input, outcome: 'This step was taken out of history.', sawBefore: tell(was) }];
    if (name !== '@tx') return [{ id, did: input, saw: tell(now), ...(back ? { back } : same(tell(was), tell(now)) ? {} : { sawBefore: tell(was) }) }];
    if (was.state === 'ok' && now.state === 'failed') return [{ id, did: input, outcome: `This transaction did not go through any more: ${now.error}`, sawBefore: was.result }];
    return input.steps.flatMap((s, i) => (s.sql && !SETTING.test(s.sql) ? [{ id, part: i, did: s, saw: now.result?.[i] ?? null, ...(back ? { back } : !same(was.input.steps?.[i], s) || same(was.result?.[i], now.result?.[i]) ? {} : { sawBefore: was.result?.[i] ?? null }) }] : []));
  };

  /** What an agent saw before this decision that is not what it was the first time. */
  const moved = async (a) => {
    if (!a.talk) return [];
    const out = [], now = new Map((await db("SELECT id,name,state,input,result,error FROM _retcon_log WHERE ended IS NULL AND rev > 0 AND session=? AND pos < ? AND name != '@effect' ORDER BY pos", [a.talk, a.pos])).map(([id, name, state, input, result, error]) => [id, { name, state, input: load(input), result: load(result), error }]));
    for (const u of updates) if (u.a.talk === a.talk && u.a.name !== '@effect') now.set(u.a.id, { ...u.row, name: u.a.name });
    for (const [id, r] of now) {
      const [f] = await db('SELECT state,result,error,input FROM _retcon_log WHERE id=? AND rev=0', [id]);
      const was = f ? { state: f[0], result: load(f[1]), error: f[2], input: load(f[3]) } : { state: 'removed' };
      if (was.state !== r.state || (was.error ?? null) !== (r.error ?? null) || !same(was.result, r.result)) out.push(...viewed({ id, name: r.name }, r.input, was, r));
    }
    return out;
  };

  /** Is everything this agent saw before this decision, and the decision itself, what it was when it was first made? Then there is nothing to ask, whatever happened in between. */
  const asFirst = async (a, input, result) => {
    // What a transaction read by itself counts as well.
    if (a.name === '@tx' && result !== undefined && !same(load((await db('SELECT result FROM _retcon_log WHERE id=? AND rev=0', [a.id]))[0]?.[0]), result)) return false;
    if (!a.talk || (await moved(a)).length) return false;
    const [me] = await db('SELECT input FROM _retcon_log WHERE id=? AND rev=0', [a.id]);
    return !!me && same(load(me[0]), input);
  };

  const sorted = (h, changes) => {
    const brief = h.brief && { ...h.brief };
    return brief ? { ...h, brief: { ...brief, related: related(brief, changes, drift, columnsOf(world)), about: brief.about } } : h;
  };

  for (let i = 0; i < line.length; i++) {
    const a = line[i], job = a.inserted ? { type: 'insert', input: a.input } : jobs.get(a.id);
    const shaken = a.talk && unsettled.get(a.talk);
    if (!brute && !left && !pins.size && !drift.rows.size && !unsettled.size && !doubt.size) { reached = i; break; }
    if (job) left--;
    const step = a.name.startsWith('@') && a.name !== '@outside';

    // Whoever wrote something wrong went on believing it, without having to look it up. What it did later is asked about if it mentions that.
    let suspect = false;
    if (step && !job && !shaken && doubt.has(a.talk) && a.name !== '@look' && a.state === 'ok') {
      const { input, changes } = await full(a);
      suspect = related({ seen: (context.get(a.talk) ?? []).filter((s) => 'was' in s), decision: { action: a.id, step: a.name.slice(1), input } }, changes, drift, columnsOf(world), true);
    }

    if (!brute && !job && !shaken && !suspect && !pins.has(a.id) && !drift.touches(a.reads)) {
      count.untouched++;
      for (const c of await changesOf(a)) pending.add(c);
      continue;
    }
    const old = await full(a);
    pins.delete(a.id);
    if (a.state === 'removed' && job?.type !== 'restore' && job?.type !== 'amend') { count.untouched++; continue; }

    let now, outcome, because = null, reason = null, input = old.input, brief = null, asked = !!job, redid = false;

    if (job?.type === 'remove') {
      now = { rec: { reads: new Reads(), ops: old.ops }, state: 'removed', result: null, error: null, changes: [], effects: [], pins: old.pins };
      outcome = 'removed';
      if (a.talk && a.name !== '@effect') unsettled.set(a.talk, { action: a.id, because: null });
    } else if (a.name === '@outside') {
      if (job?.type === 'amend') input = load(dump(job.input));
      now = await merge(a, old, input);
      if (now.clash) { outcome = 'held'; reason = now.clash; count.held++; } else count.rechecked++;
    } else {
      if (job?.type === 'amend' || job?.type === 'insert') input = load(dump(job.input));
      if (job?.type === 'restore') { const prev = (await db(`SELECT input,ops,pins,effects,result,error FROM _retcon_log WHERE id=? AND state != 'removed' ORDER BY rev DESC LIMIT 1`, [a.id]))[0]; if (prev) { [old.input, old.ops, old.pins, old.effects, old.result] = prev.slice(0, 5).map(load); old.error = prev[5]; input = old.input; old.effectsWere = []; } }

      let verdict = null;
      /** Put the decision back in front of whoever made it. `own` is what a transaction saw for itself on the way. */
      const consult = async (own = [], before = context.get(a.talk) ?? []) => {
        if (a.id <= calmed && !own.some((s) => 'sawBefore' in s)) { asked = a.rev >= change.back; return; }
        brief = { actor: a.actor, session: a.session, task: (a.talk && await rc.meta('task:' + a.talk)) ?? null, seen: [...before, ...own], decision: { action: a.id, step: a.name.slice(1), input } };
        ({ brief } = stillOpen(old.held, { brief }));
        because ??= shaken?.because ?? null;
        // Somebody has already said that this one stands, and knew then all that is different now.
        const kept = load(await rc.meta('kept:' + a.id) ?? 'null');
        // Said along with an earlier step of the same train of thought.
        if (promised.has(a.id)) { verdict = promised.get(a.id); if (verdict.verdict === 'replace') { input = corrected({ id: a.id, name: a.name, input }, load(dump(verdict.input)), columnsOf(world)); redid = true; } reason = verdict.reason ?? null; asked = true; if (verdict.verdict === 'keep') keeps.push([a.id, dump({ input, knew: differing(brief) })]); return; }
        if (kept && same(kept.input, input) && differing(brief).every((x) => kept.knew.includes(x))) { brief = because = null; asked = true; return; }
        if (!rethink) { verdict = { verdict: 'hold' }; return; }
        if (step && a.name !== '@effect') brief.kept = instead(old, await (handlers[a.name] ? execute : repeat)(a, old, job, input, true));
        brief.related = related(brief, old.changes, drift, columnsOf(world));
        const key = 'rethink' + dump(brief);
        if (a.talk && !memory.has('whole' + key)) memory.set('whole' + key, await recall(db, brief, a.pos));
        const whole = memory.get('whole' + key) ?? brief, ask = { id: a.id, key, fn: () => rethink(whole) };
        if (!memory.has(key) && world.raw.locks) throw Object.assign(new Error('waiting for an answer'), { question: ask });
        if (!memory.has(key)) memory.set(key, await ask.fn());
        verdict = memory.get(key);
        asked = true;
        if (verdict.verdict === 'keep') keeps.push([a.id, dump({ input, knew: differing(brief) })]);
        count.rethought++;
        reason = verdict.reason ?? null;
        if (verdict.verdict === 'hold') return; // whoever was asked wants a person to look at it
        for (const [n, v] of Object.entries(verdict.later ?? {})) { if (!whole.later?.some((x) => x.next && x.id === Number(n))) throw new Error(`#${n} did not come right after #${a.id}, so it cannot be answered along with it.`); if (!ANSWERS.includes(v?.verdict)) throw new Error(`The answer for #${n} must be keep, drop or replace.`); promised.set(Number(n), v); }
        if (verdict.also?.length && !grown.has(a.id)) {
          grown.add(a.id);
          const next = line[i + 1]?.pos ?? a.pos + 1, add = more(verdict.also).map((x, n, all) => ({ ...a, ...x, id: free++, rev: -1, pos: a.pos + ((next - a.pos) * (n + 1)) / (all.length + 1), state: 'ok', tables: [], reads: [], inserted: true, own: true }));
          line.splice(i + 1, 0, ...add);
          left += add.length;
        }
        redid = verdict.verdict === 'replace';
        if (redid) input = corrected({ id: a.id, name: a.name, input }, load(dump(verdict.input)), columnsOf(world));
        else if (verdict.verdict !== 'keep' && verdict.verdict !== 'drop') throw new Error(`rethink must answer keep, drop, replace or hold, not "${verdict.verdict}".`);
      };
      /** The statements of this one again. Same answers, same decision: then this is all there is to do. */
      const again = async (peek = false) => {
        const diffs = [];
        let ops = [];
        now = await run(a, old, job, async (rec) => {
          diffs.length = 0;
          const diff = await rec.recheck(old.ops, { all: a.name === '@tx' ? diffs : null });
          ops = rec.ops;
          if (diff) { if (!diffs.length) diffs.push(diff); return { keep: false }; }
          if (peek) return { keep: false };
          const failed = a.state === 'failed';
          if (failed && world.deferred?.length) { // it may have failed at the very end, where no statement shows it
            const end = await world.settle(rec).then(() => null, (e) => { if (e.again) throw e; return e.message; });
            if (end !== old.error) { diffs.push({ sql: old.ops.at(-1)?.sql, params: old.ops.at(-1)?.p, tables: rec.reads.names(), before: { error: old.error }, after: end ? { error: end } : null }); return { keep: false }; }
          }
          return { keep: !failed, state: a.state, result: old.result, error: old.error, changes: failed ? [] : rec.changes, effects: old.effects, pins: failed ? clockOf(rec) : rec.pins };
        });
        const views = () => ops.slice(0, ops.findLastIndex((o) => o.k === 'x')).flatMap((o, i) => (o.k === 's' || (o.k === 'x' && !o.r?.c && !diffs.some((x) => x.at === i)) ? [] : [{ id: a.id, part: i, did: { sql: o.sql, params: o.p }, saw: told({ ...o, r: short(o.r, o.sql) }), ...(diffs.some((x) => x.at === i) && { sawBefore: told(old.ops[i]) }) }]));
        if (peek) now = null;
        if (!diffs.length) { if (peek) return views(); count.rechecked++; return; }
        const [d] = diffs;
        because = { sql: d.sql, params: d.params, before: d.before, after: d.after, from: drift.sources(d) };
        now = null;
        // Whoever sent this transaction worked out the later statements from the answers to the earlier ones.
        if (peek || (a.name === '@tx' && old.ops.slice(d.at + 1).some((o) => o.k === 'x'))) return views();
      };
      // Something that failed left nothing behind to reconsider, unless it only fails because its question is still open.
      if (step && (shaken || suspect) && !job && a.name !== '@look' && (a.state === 'ok' || old.held) && (suspect || !(await asFirst(a, input)))) {
        await consult(a.name === '@tx' ? await again(true) : []);
        if (!verdict) await again();
      } else if (job?.type === 'restore' && !('held' in job) && step && a.name !== '@look' && a.name !== '@effect') {
        // It comes back into a conversation that may have gone differently since.
        const own = a.name === '@tx' ? await again(true) : [], before = await moved(a);
        if (before.length || own.some((s) => 'sawBefore' in s)) await consult(own, before); else because = null;
      } else if (!job && !brute) {
        const own = await again();
        if (own) await consult(own);
      }

      if (verdict?.verdict === 'drop') {
        now = { rec: { reads: new Reads(), ops: old.ops }, state: 'removed', result: null, error: null, changes: [], effects: [], pins: old.pins };
        outcome = 'dropped';
      } else {
        if (!now) {
          if (!step) asked = true;
          if (handlers[a.name]) { now = await execute(a, old, job, input); now.by = rc.codeOf(a.name, handlers[a.name]); count.rerun++; if (job?.type !== 'patch' && !patch[a.name] && old.code && old.code !== rc.codeOf(a.name, handlers[a.name])) reason ??= 'The code for this action has changed since it first ran.'; }
          else if (job?.type === 'insert' || job?.type === 'amend') throw new Error(`No handler named "${a.name}", so this action cannot be run. At the command line, give the file that exports it: --code file.js`);
          else { now = await repeat(a, old, job); outcome = 'held'; count.held++; reason = 'No code is registered for this action, so it was repeated as it was.'; }
          if (verdict?.verdict === 'hold') { if (step && a.name !== '@effect') brief.kept = instead(old, now); outcome = 'held'; count.held++; reason = suspect ? 'An earlier step of the same conversation was corrected, and this has some of the same in it. It may well be right. Nobody has asked it again yet.' : 'The agent saw something different before deciding this. Nobody has asked it again yet.'; }
        }
      }
    }

    now.result = short(now.result, input?.sql);
    const broke = (job?.type === 'amend' || job?.type === 'insert') && !job.back && now.state === 'failed' && (a.inserted || a.state !== 'failed');
    if (broke && step) throw new Error(`The new version of action ${a.id} does not work: ${now.error}`);
    const wasEffects = job?.type === 'restore' ? [] : old.effects;
    drift.update(a.id, old.changes, now.changes);
    const after = (cs) => cs.map(([t, k, , x]) => [t, k, x]);
    const byRow = (cs) => new Map(after(cs).map((c) => [c[0] + '\0' + c[1], c]));
    const oldRows = byRow(old.changes), newRows = byRow(now.changes);
    const rowsSame = oldRows.size === newRows.size && [...newRows].every(([k, v]) => same(v, oldRows.get(k)));
    const effectsSame = same(wasEffects, now.effects);
    // The same statements with the same values: the same decision, even if the sums inside them come out differently.
    const wrote = (ops) => ops.filter((o) => o.k === 'x').map((o) => [o.sql, o.p]);
    const askedSame = same(wrote(old.ops), wrote(now.rec.ops));
    outcome ??= a.inserted ? 'inserted' : rowsSame && effectsSame && now.state === a.state && same(old.result, now.result) ? 'stands'
      : now.state === a.state && effectsSame && (step || a.name === '@outside' ? same(input, old.input) : askedSame) ? 'adjusted' : 'changed';

    // An agent acts on what it was told. If this step now answers differently, everything it does next is in question.
    if (a.talk) {
      const mine = !step ? [] : a.own ? viewed(a, input, now, now) : viewed(a, input, { ...old, state: a.state }, now);
      if (step && job?.type === 'amend' && !job.back && !answer && a.state === 'ok' && now.state === 'ok') for (const s of mine) {
        const was = s.part == null ? old.input : old.input.steps?.[s.part];
        if (was && !same(was, s.did)) { s.was = was; doubt.add(a.talk); }
      }
      // It has thought better of this one just now. What it did next may still go by the old version.
      if (step && redid) for (const s of mine) if (s.part == null) s.before = old.input;
      if (step) context.set(a.talk, [...context.get(a.talk) ?? [], ...mine]);
      if (!a.own && now.state !== 'removed' && !(a.state !== 'removed' && same(old.result, now.result) && (old.error ?? null) === (now.error ?? null)) && !unsettled.has(a.talk)) {
        const n = a.name === '@tx' ? (old.result ?? []).findIndex((r, i) => !same(r, now.result?.[i])) : -1, at = n < 0 ? null : n;
        unsettled.set(a.talk, { action: a.id, because: because ?? { ...input?.steps?.[at] ?? { sql: input?.sql, params: input?.params }, before: at == null ? old.result : old.result[at], after: at == null ? now.result : now.result?.[at], from: [a.id] } });
      }
    }

    const row = { input, state: now.state, error: now.error, result: now.result, tables: now.rec.reads.save(), ops: now.rec.saved ?? now.rec.ops, changes: now.changes, pins: keepPins(old.pins, now.pins), effects: now.effects };
    const differs = a.inserted || !['input', 'result', 'ops', 'changes', 'effects', 'pins'].every((k) => same(row[k], k === 'pins' ? old.had ?? old.pins : old[k])) || now.state !== a.state || now.error !== old.error || outcome === 'held' || !!job?.held || (asked && !!old.held) || (a.name === '@outside' && !!old.held);
    if (differs) updates.push({ a, row: { ...row, note: now.rec.said ?? old.note ?? null, code: now.by ?? old.code ?? null }, held: a.name === '@outside' && outcome !== 'held' ? null : outcome === 'held' ? sorted(stillOpen(old.held, { reason, brief, because, did: did(old) }), [...old.changes, ...now.changes]) : asked ? job?.held ?? null : old.held ?? null, wasEffects });
    const entry = { id: a.id, pos: a.pos, ts: a.ts, actor: a.actor, session: a.session, name: a.name, outcome, state: now.state, error: now.error, fails: a.state === 'ok' && now.state === 'failed', broke, related: updates.at(-1)?.a === a ? updates.at(-1).held?.brief?.related : undefined, about: updates.at(-1)?.a === a ? updates.at(-1).held?.brief?.about : undefined, because, reason, note: { before: old.note ?? null, after: now.state === 'removed' ? null : now.rec.said ?? old.note ?? null }, input: old.input, newInput: same(input, old.input) ? undefined : input,
      rows: { before: old.changes.length, after: now.changes.length }, effects: { before: wasEffects, after: now.effects } };
    // It looked, and wrote nothing. That may have been a decision as well, and now it saw something else.
    entry.idle = step && !job && a.name !== '@effect' && a.name !== '@do' && a.state === 'ok' && now.state === 'ok' && !now.effects.length && !(now.rec.ops ?? []).some((o) => o.k === 'x') && !same(old.result, now.result);
    entries.push(entry);
    onStep?.(entry);
  }

  // A question answers itself once everything the agent saw is back to what it saw the first time.
  const byId = new Map(updates.map((u) => [u.a.id, u])), closes = [];
  const settled = async (h) => {
    for (const s of h.brief?.seen ?? [{}]) {
      if (s.id == null || s.back) return false;
      const u = byId.get(s.id)?.row, all = u ?? (([state, result, error, input]) => ({ state, result: load(result), error, input: load(input) }))((await db('SELECT state,result,error,input FROM _retcon_log WHERE id=? AND ended IS NULL', [s.id]))[0]);
      if ('was' in s && !same(s.part == null ? all.input : all.input.steps?.[s.part], s.was)) return false;
      const r = s.part == null ? all : { state: all.state, result: all.result?.[s.part] };
      if (r.state === 'removed' || !same(r.error ? { error: r.error } : r.result, 'sawBefore' in s ? s.sawBefore : s.saw)) return false;
    }
    return true;
  };
  /** A question that stays open shows what this one sees now, which can have changed again without being news. */
  const fresh = (h, id, { result }) => h?.brief && { ...h, brief: { ...h.brief, seen: h.brief.seen.map((s) => {
    if (s.id !== id || s.part == null || !result?.[s.part]) return s;
    const { sawBefore = s.saw, ...rest } = s, saw = result[s.part];
    return same(sawBefore, saw) ? { ...rest, saw } : { ...rest, saw, sawBefore };
  }) } };
  for (const u of updates) if (entries.find((x) => x.id === u.a.id).outcome !== 'held') u.held = fresh(u.held, u.a.id, u.row) ?? u.held;
  const own = (h) => h.brief?.seen.some((s) => 'was' in s);
  for (const u of updates) if (u.held && (await settled(u.held) || !own(u.held) && await asFirst(u.a, u.row.input, u.row.result))) { u.held = null; const e = entries.find((x) => x.id === u.a.id); if (e.outcome === 'held') { Object.assign(e, { outcome: 'stands', because: null, reason: null }); count.held--; } }
  for (const [id, h, session, pos, input, name, result] of await db('SELECT id, held, session, pos, input, name, result FROM _retcon_log WHERE ended IS NULL AND held IS NOT NULL')) if (!byId.has(id) && (await settled(load(h)) || !own(load(h)) && await asFirst({ id, talk: session, pos, name }, load(input), load(result)))) closes.push(id);

  const sent = new Map();
  for (const { row, wasEffects } of updates) for (const { id } of [...wasEffects, ...row.effects]) if (!sent.has(id)) sent.set(id, (([s, late, squared]) => ({ sent: load(s), late, known: load(squared ?? s) }))((await db('SELECT sent, held, squared FROM _retcon_effects WHERE id=?', [id]))[0] ?? ['null', 1]));
  // On a server the copy is a transaction holding locks, so let go of it now.
  if (world.raw.locks) await world.raw.close();
  return new Repair({ rc, change, world, head, line, reached, pending, changesOf, drift, entries, updates, closes, keeps, count, memory, sent, options: { rethink, brute, onStep, answer }, first });
  } catch (e) { await world.raw.close(); throw e; }
}

/** A finished what-if. Look around in it, then apply it or throw it away. */
export class Repair {
  constructor(parts) { Object.assign(this, parts); this.count.untouched += this.line.length - this.reached; }

  /** Rows that end up different today. */
  get rows() {
    return [...this.drift.rows.values()].map(({ table, key, old, now, by }) => {
      const { cols } = this.world.tables.get(table);
      return { table, key, before: this.world.named(table, old), after: this.world.named(table, now), by, columns: old && now ? cols.filter((_, i) => !same(old[i], now[i])) : cols };
    });
  }

  /** What the outside world was told that no longer holds, given what has actually been sent. */
  get outside() {
    const out = [];
    for (const { a, row, wasEffects } of this.updates) {
      const was = new Map(wasEffects.map((e) => [e.id, e])), now = new Map(row.effects.map((e) => [e.id, e]));
      for (const id of new Set([...was.keys(), ...now.keys()])) {
        const o = was.get(id), n = now.get(id);
        if (o && n && same(o.payload, n.payload)) continue;
        const { sent, late, known } = this.sent.get(id);
        // Still waiting to go out: it simply goes out corrected.
        const type = n ? (sent == null ? (late ? 'send' : 'waiting') : same(known, n.payload) ? null : known == null ? 'again' : 'correct') : sent == null ? 'cancel' : known == null ? null : 'retract';
        if (type) out.push({ id, action: a.id, actor: a.actor, kind: (n ?? o).kind, type, before: o?.payload ?? null, after: n?.payload ?? null });
      }
    }
    return out;
  }

  get summary() {
    const by = {};
    for (const e of this.entries) by[e.outcome] = (by[e.outcome] ?? 0) + 1;
    return { actions: this.line.length, untouched: this.count.untouched, ...by, rows: this.drift.rows.size, outside: this.outside.length, asked: { rechecked: this.count.rechecked, rerun: this.count.rerun, rethought: this.count.rethought }, ms: Math.round(this.ms * 10) / 10 };
  }

  /** Who saw something that is different now and did nothing after it. Nobody is asked about that, so somebody has to be told. */
  get idle() {
    const idle = new Map(this.entries.filter((e) => e.idle).map((e) => [e.id, e])), last = new Map();
    for (const a of this.line) { const key = a.talk ?? a.id; if (idle.has(a.id)) last.set(key, idle.get(a.id)); else if (a.name !== '@look') last.delete(key); }
    return [...last.values()];
  }

  /** Changed actions that worked before and would now fail. Usually a slip in the new input. */
  get broken() { return this.entries.filter((e) => e.broke); }

  /** Ask the repaired world a question before committing to it. */
  async query(sql, params = []) {
    await this.settleCopy();
    try {
      const info = await this.world.inspect(sql);
      if (info.writes.length) throw new Error('This is a preview. It can only be read.');
      return objects(await this.world.read(sql, params, { info }));
    } finally { if (this.world.raw.locks) await this.world.raw.close(); }
  }

  /** Bring the copy all the way to today. */
  async settleCopy() {
    if (this.world.raw.locks) {
      this.world = new this.rc.raw.World(await this.rc.raw.fork());
      await this.world.loadSchema();
      return this.world.force([...this.drift.rows.values()].map((d) => [d.table, d.key, d.old, d.now]));
    }
    for (let i = this.reached; i < this.line.length; i++) for (const c of await this.changesOf(this.line[i])) this.pending.add(c);
    this.reached = this.line.length;
    await this.pending.flush();
  }

  /** Make it real. If new actions arrived while you were looking, the repair is worked out again first; answers already given are reused. */
  async apply({ by = null, reason = null } = {}) {
    return this.rc.exclusive(async () => {
      for (let tries = 0; ; tries++) {
        try { return await (this.rc.raw.nest ? this.commitWithin(by, reason, tries) : this.commit(by, reason)); } catch (e) {
          if (e.question) { this.memory.set(e.question.key, await e.question.fn()); tries = 0; } else if ((e !== MOVED && !e.again) || tries > 40) throw e;
          else await pause(tries);
        }
      }
    });
  }

  async commit(by, reason) {
    const { rc } = this, db = rc.db.bind(rc);
    await rc.settleIn();
    const head = await headOf(db);
    if (!same(head, this.head)) {
      if (head[2] !== this.head[2]) throw Object.assign(new Error('Another repair was applied since this one was planned. Plan it again.'), { stale: true });
      await this.discard();
      Object.assign(this, await plan(rc, this.change, { ...this.options, memory: this.memory }), { closed: false });
    }
    let done;
    await rc.world.rewrite(async () => {
      // Another program may have got in between the check and the lock.
      if (!same(await headOf(db), this.head) || (await rc.world.unclaimed()).length) throw MOVED;
      done = await this.write(db, by, reason);
    });
    return this.finish(done);
  }

  /** On a server others never stop writing, so if something new came in, the repair is worked out again inside the very transaction that makes it real. */
  async commitWithin(by, reason, tries) {
    const { rc } = this, db = rc.db.bind(rc);
    let done, parts = this;
    await rc.world.rewrite(async () => {
      await rc.claimOutside();
      const head = await headOf(db);
      if (head[2] !== this.head[2]) throw Object.assign(new Error('Another repair was applied since this one was planned. Plan it again.'), { stale: true });
      if (!same(head, this.head)) {
        const world = new rc.raw.World(await rc.raw.nest());
        await world.loadSchema();
        parts = await plan(rc, this.change, { ...this.options, memory: this.memory, world });
      }
      done = await parts.write(db, by, reason);
    }, tries > 2 ? rc.world.tables.keys() : []);
    Object.assign(this, parts);
    return this.finish(done);
  }

  async write(db, by, reason) {
    const { rc, summary } = this;
    const changes = [...this.drift.rows.values()].map((d) => [d.table, d.key, d.old, d.now]), tables = new Set(changes.map((c) => c[0]));
    // From here on nobody else may write these rows: what they wrote would be put back.
    if (tables.size && rc.raw.nest) await rc.raw.exec(rc.world.calming(tables, 'EXCLUSIVE'));
    const known = new Set((await rc.world.brokenLinks(tables)).map(dump));
    // Somebody may have added a row that this one collides with, a moment too late to be seen here.
    try { await rc.world.force(changes, { open: true }); } catch (e) { if (await rc.world.behind?.(e)) e.again = true; throw e; }
    await rc.world.together?.(changes);
    const bad = (await rc.world.brokenLinks(tables)).filter((b) => !known.has(dump(b)));
    if (bad.length) throw new Error(`This would leave ${bad.length} row(s) pointing at nothing, starting with ${bad[0].table} → ${bad[0].parent}.`);
    const rev = (await db('SELECT coalesce(max(rev),0) FROM _retcon_revisions'))[0][0] + 1;
    await this.writeLog(rev, by, reason, summary);
    return { rev, ...summary };
  }

  async finish(done) {
    const { rc } = this;
    // The repaired code is the code from now on.
    for (const [name, fn] of Object.entries(this.change.patch ?? {})) rc.handlers[name] = fn;
    await this.discard();
    return done;
  }

  async writeLog(rev, by, reason, summary) {
    const db = this.rc.db.bind(this.rc);
    for (const [id, input] of this.keeps) await this.rc.meta('kept:' + id, input);
    for (const id of this.closes) await db('UPDATE _retcon_log SET held=NULL WHERE id=? AND ended IS NULL', [id]);
    for (const { a, row, held, wasEffects } of this.updates) {
      if (!a.inserted) await db('UPDATE _retcon_log SET ended=? WHERE id=? AND rev=?', [rev, a.id, a.rev]);
      await db(`INSERT INTO _retcon_log(id,rev,pos,ts,actor,session,name,input,code,state,error,result,tables,ops,changes,pins,effects,note,held)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [a.id, rev, a.pos, a.ts, a.actor, a.session, a.name, dump(row.input), row.code, row.state, row.error, dump(row.result), dump(row.tables), dump(row.ops), dump(row.changes), dump(row.pins), dump(row.effects), row.note, held && dump(held)]);
      const now = new Map(row.effects.map((e) => [e.id, e]));
      for (const e of wasEffects) if (!now.has(e.id)) await db('UPDATE _retcon_effects SET want=NULL WHERE id=?', [e.id]);
      for (const e of row.effects) {
        const known = (await db('SELECT 1 FROM _retcon_effects WHERE id=?', [e.id])).length;
        if (known) await db('UPDATE _retcon_effects SET want=? WHERE id=?', [dump(e.payload), e.id]);
        // Never sent on its own: something decided late about the past should be looked at first.
        else await db('INSERT INTO _retcon_effects(id,action,kind,want,held) VALUES(?,?,?,?,1)', [e.id, a.id, e.kind, dump(e.payload)]);
      }
    }
    const change = { ...this.change, patch: this.change.patch && Object.fromEntries(Object.entries(this.change.patch).map(([k, f]) => [k, String(f)])) };
    await db('INSERT INTO _retcon_revisions(rev,ts,by,reason,change,stats,entries) VALUES(?,?,?,?,?,?,?)', [rev, this.rc.clock(), by, reason, dump(change), dump({ ...summary, last: (await db('SELECT max(id) FROM _retcon_log'))[0][0] }), dump(this.entries.map(({ id, outcome, reason: r }) => ({ id, outcome, reason: r })))]);
  }

  async discard() { if (!this.closed) { this.closed = true; if (!this.world.raw.locks) await this.world.raw.close(); } }
}
