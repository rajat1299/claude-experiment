import { dump, load, objects, same } from './codec.js';
import { World } from './world.js';
import { Recorder, memoOf } from './recorder.js';

/*
 * How a repair works
 *
 * 1. Copy the database and roll the copy back to just before the first thing that changes.
 * 2. Walk forward again. Keep a list of every row that differs between the old world and the new one: the drift.
 * 3. An action whose tables hold no drift cannot have seen anything different. Its recorded rows are reused as they are.
 * 4. Otherwise ask its recorded questions again. Same answers: same decisions, so only its arithmetic is redone.
 * 5. Different answers: run its code again, or ask the agent again, or hold it for a person.
 * 6. When the drift is empty and nothing else changes, the rest of history is untouched. Stop.
 */

const LIGHT = 'id,rev,pos,ts,actor,session,name,state,tables';

/** Rows that differ between the two worlds, right now. */
class Drift {
  rows = new Map();
  perTable = new Map();
  touches(tables) { return tables.some((t) => this.perTable.get(t) > 0); }
  update(by, before, after) {
    const o = new Map(before.map((c) => [c[0] + '\0' + c[1], c]));
    const n = new Map(after.map((c) => [c[0] + '\0' + c[1], c]));
    for (const id of new Set([...o.keys(), ...n.keys()])) {
      const oc = o.get(id), nc = n.get(id), d = this.rows.get(id);
      const old = oc ? oc[3] : d ? d.old : nc[2];
      const now = nc ? nc[3] : d ? d.now : oc[2];
      const [table, key] = oc ?? nc;
      if (same(old, now)) { if (d) { this.rows.delete(id); this.perTable.set(table, this.perTable.get(table) - 1); } continue; }
      if (!d) this.perTable.set(table, (this.perTable.get(table) ?? 0) + 1);
      this.rows.set(id, { table, key, old, now, by });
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
  flush(tables = [...this.tables.keys()]) {
    const all = [];
    for (const t of tables) { const m = this.tables.get(t); if (m) { for (const c of m.values()) all.push(c); this.tables.delete(t); } }
    this.world.force(all);
  }
}

/** A question that was already open keeps what the agent saw when it decided, not what an earlier repair made of it. */
function stillOpen(old, now) {
  if (!old) return now;
  const then = new Map((old.brief?.seen ?? []).map((s) => [dump(s.did), s]));
  const seen = now.brief?.seen.map((s) => {
    const o = then.get(dump(s.did)), first = o && 'sawBefore' in o ? o.sawBefore : 'sawBefore' in s ? s.sawBefore : o?.saw;
    const { sawBefore, ...rest } = s;
    void sawBefore;
    return first === undefined || same(first, s.saw) ? rest : { ...rest, sawBefore: first };
  });
  return { ...now, because: now.because ?? old.because, brief: now.brief && { ...now.brief, seen } };
}

function resolve(rc, change) {
  const { raw } = rc;
  const jobs = new Map();
  const put = (id, job) => {
    if (!raw.all('SELECT 1 FROM _retcon_log WHERE id=? AND ended IS NULL', [id]).rows.length) throw new Error(`There is no action ${id}.`);
    jobs.set(Number(id), job);
  };
  for (const id of change.remove ?? []) put(id, { type: 'remove' });
  for (const [id, input] of Object.entries(change.amend ?? {})) put(id, { type: 'amend', input });
  for (const id of change.restore ?? []) put(id, { type: 'restore' });
  if (change.distrust) {
    const { actor, session, since = 0 } = change.distrust;
    if (!actor && !session) throw new Error('distrust needs an actor or a session.');
    const { rows } = raw.all(`SELECT id FROM _retcon_log WHERE ended IS NULL AND state != 'removed' AND ${actor ? 'actor' : 'session'}=? AND pos >= ?`, [actor ?? session, since]);
    for (const [id] of rows) if (!jobs.has(id)) jobs.set(id, { type: 'remove' });
  }
  const patch = change.patch ?? {};
  for (const [name, fn] of Object.entries(patch)) {
    if (typeof fn !== 'function') throw new Error(`patch.${name} must be a function.`);
    for (const [id] of raw.all(`SELECT id FROM _retcon_log WHERE ended IS NULL AND state != 'removed' AND name=? AND pos >= ?`, [name, change.since ?? 0]).rows) if (!jobs.has(id)) jobs.set(id, { type: 'patch' });
  }
  const inserts = (change.insert ?? []).map((a, i) => {
    const [anchor, side] = a.before != null ? [a.before, 'before'] : [a.after, 'after'];
    const row = raw.all('SELECT pos, ts FROM _retcon_log WHERE id=? AND ended IS NULL', [anchor]).rows[0];
    if (!row) throw new Error(`There is no action ${anchor} to insert next to.`);
    const next = raw.all(`SELECT ${side === 'before' ? 'max' : 'min'}(pos) FROM _retcon_log WHERE ended IS NULL AND pos ${side === 'before' ? '<' : '>'} ?`, [row[0]]).rows[0][0] ?? row[0] + (side === 'before' ? -1 : 1);
    const f = (i + 1) / (change.insert.length + 1);
    const pos = side === 'after' ? row[0] + (next - row[0]) * f : next + (row[0] - next) * f;
    if (pos === row[0] || pos === next) throw new Error('No room left at this point in history.');
    return { id: rc.nextId() + i, rev: -1, pos, ts: a.ts ?? row[1], actor: a.actor ?? 'app', session: a.session ?? null, name: a.name, state: 'ok', tables: [], input: a.input ?? null, inserted: true };
  });
  return { jobs, inserts, patch };
}

const MOVED = new Error('History kept moving while the repair was being applied. Try again.');
const headOf = (rc) => rc.raw.all('SELECT count(*), max(pos), (SELECT count(*) FROM _retcon_revisions) FROM _retcon_log').rows[0];

export async function plan(rc, change, { rethink = null, brute = false, memory = new Map(), onStep = null } = {}) {
  const started = performance.now();
  const { raw } = rc;
  const { jobs, inserts, patch } = resolve(rc, change);
  if (!jobs.size && !inserts.length) throw new Error('Nothing in history matches this change.');
  const first = Math.min(...inserts.map((i) => i.pos), ...[...jobs.keys()].map((id) => raw.all('SELECT pos FROM _retcon_log WHERE id=? AND ended IS NULL', [id]).rows[0][0]));
  const floor = rc.meta('floor');
  if (first <= floor) throw new Error('This action is older than the last schema change, so it can no longer be repaired.');

  const head = headOf(rc);
  const world = new World(await raw.fork());
  try {
  const handlers = { ...rc.handlers, ...patch };
  const line = raw.all(`SELECT ${LIGHT} FROM _retcon_log WHERE ended IS NULL AND pos >= ? ORDER BY pos`, [first]).rows
    .map((r) => ({ id: r[0], rev: r[1], pos: r[2], ts: r[3], actor: r[4], session: r[5], name: r[6], state: r[7], tables: load(r[8]) }));
  for (const i of inserts) line.splice(line.findIndex((a) => a.pos > i.pos) < 0 ? line.length : line.findIndex((a) => a.pos > i.pos), 0, i);
  const changesOf = (a) => (a.inserted ? [] : load(raw.all('SELECT changes FROM _retcon_log WHERE id=? AND rev=?', [a.id, a.rev]).rows[0][0]));
  const full = (a) => (a.inserted ? { input: a.input, ops: [], changes: [], pins: {}, effects: [], result: null, error: null } : (({ cols, rows }) => Object.fromEntries(cols.map((c, i) => [c, ['error', 'code', 'note'].includes(c) ? rows[0][i] : load(rows[0][i])])))(
    raw.all('SELECT input,ops,changes,pins,effects,result,error,code,note,held FROM _retcon_log WHERE id=? AND rev=?', [a.id, a.rev])));

  // Ids that never existed before start above everything SQLite has handed out.
  const fresh = new Map([...world.tables.values()].filter((t) => t.auto).map((t) => [t.name, world.top(t.name)]));
  const freshId = (t) => { fresh.set(t, fresh.get(t) + 1); return fresh.get(t); };

  const pending = new Pending(world), drift = new Drift();
  for (let i = line.length - 1; i >= 0; i--) for (const [t, k, before, after] of changesOf(line[i])) pending.add([t, k, after, before]);

  const entries = [], updates = [], count = { untouched: 0, rechecked: 0, rerun: 0, rethought: 0, held: 0 };
  const unsettled = new Map(); // sessions whose agent has now seen something different
  const context = new Map(); // what each session has seen in the new world, for briefs
  let left = jobs.size + inserts.length, reached = line.length;

  const run = async (a, old, job, how) => {
    // First try with only the tables it used last time; if it reaches further, bring everything up to date and start over.
    for (const wide of [false, true]) {
      if (wide) pending.flush(); else pending.flush(a.tables);
      const rec = new Recorder(world, a, { pins: old.pins, freshId });
      const saved = new Map(fresh);
      let reachedPast = false;
      rec.guard = (tables) => { if (pending.has(tables)) { reachedPast = true; throw new Error('retcon: table not ready'); } };
      world.raw.exec('BEGIN');
      let out;
      try { out = await how(rec); } catch (e) { world.raw.exec('ROLLBACK'); throw e; }
      if (reachedPast) { world.raw.exec('ROLLBACK'); for (const [k, v] of saved) fresh.set(k, v); continue; }
      if (out.keep) world.raw.exec('COMMIT'); else { world.raw.exec('ROLLBACK'); if (out.undoIds) for (const [k, v] of saved) fresh.set(k, v); }
      return { rec, ...out };
    }
  };

  const execute = (a, old, job, input) => run(a, old, job, async (rec) => {
    const fn = handlers[a.name];
    rec.memo = memoOf(old.ops);
    rec.memory = memory;
    try {
      const result = load(dump((await fn(rec.ctx, input)) ?? null));
      return { keep: true, state: 'ok', result, error: null, changes: rec.changes, effects: rec.effects, pins: rec.pins };
    } catch (e) { return { keep: false, state: 'failed', result: null, error: e.message, changes: [], effects: [], pins: {} }; }
  });

  /** No code to run: repeat the same statements on the new facts, and flag it. */
  const repeat = (a, old, job) => run(a, old, job, async (rec) => {
    rec.recheck(old.ops, { compare: false });
    const failed = rec.ops.find((o) => o.e && !old.ops.some((p) => p.sql === o.sql && p.e));
    if (failed) return { keep: false, state: 'failed', result: null, error: failed.e, changes: [], effects: old.effects, pins: {} };
    return { keep: true, state: old.error ? 'failed' : 'ok', result: old.result, error: old.error, changes: rec.changes, effects: old.effects, pins: rec.pins };
  });

  /** A change made outside Retcon has no reasons on record, only values. Keep the columns that person set; leave the others as the new history has them. */
  const merge = (a, old) => {
    pending.flush(a.tables);
    let clash = null;
    const out = [];
    for (const [table, key, before, after] of old.changes) {
      const d = drift.rows.get(table + '\0' + key);
      const now = d ? d.now : before;
      if (!d) { out.push([table, key, before, after]); continue; }
      if (!after) { if (now) out.push([table, key, now, null]); continue; }
      if (!before) { if (now) clash = 'A row with this key exists now.'; out.push([table, key, now, after]); continue; }
      if (!now) { clash = 'The row that was edited no longer exists.'; continue; }
      const cols = world.tables.get(table).cols;
      const merged = now.map((v, i) => { if (same(before[i], after[i])) return v; if (!same(now[i], before[i])) clash = `${table}.${cols[i]} was set by hand on top of a value that has since changed.`; return after[i]; });
      out.push([table, key, now, merged]);
    }
    world.force(out);
    return { rec: { tables: new Set(old.changes.map((c) => c[0])), ops: [] }, state: 'ok', result: null, error: null, changes: out.filter(([, , b, c]) => !same(b, c)), effects: [], pins: {}, clash };
  };

  for (let i = 0; i < line.length; i++) {
    const a = line[i], job = a.inserted ? { type: 'insert', input: a.input } : jobs.get(a.id);
    const shaken = a.session && unsettled.get(a.session);
    if (!brute && !left && !drift.rows.size && !unsettled.size) { reached = i; break; }
    if (job) left--;
    const step = a.name.startsWith('@') && a.name !== '@outside';

    if (!brute && !job && !shaken && !drift.touches(a.tables)) {
      count.untouched++;
      for (const c of changesOf(a)) pending.add(c);
      continue;
    }
    const old = full(a);
    if (a.state === 'removed' && job?.type !== 'restore' && job?.type !== 'amend') { count.untouched++; continue; }

    let now, outcome, because = null, reason = null, input = old.input, brief = null, asked = !!job;

    if (job?.type === 'remove') {
      now = { rec: { tables: new Set(), ops: old.ops }, state: 'removed', result: null, error: null, changes: [], effects: [], pins: old.pins };
      outcome = 'removed';
      if (a.session && a.name !== '@effect') unsettled.set(a.session, { action: a.id, because: null });
    } else if (a.name === '@outside') {
      now = merge(a, old);
      if (now.clash) { outcome = 'held'; reason = now.clash; count.held++; } else count.rechecked++;
    } else {
      if (job?.type === 'amend' || job?.type === 'insert') input = load(dump(job.input));
      if (job?.type === 'restore') { const prev = raw.all(`SELECT input,ops,pins,effects,result,error FROM _retcon_log WHERE id=? AND state != 'removed' ORDER BY rev DESC LIMIT 1`, [a.id]).rows[0]; if (prev) { [old.input, old.ops, old.pins, old.effects, old.result] = prev.slice(0, 5).map(load); old.error = prev[5]; input = old.input; old.effectsWere = []; } }

      let verdict = null;
      if (step && shaken && !job && a.name !== '@look') {
        brief = { actor: a.actor, session: a.session, task: rc.meta('task:' + a.session) ?? null, seen: context.get(a.session)?.slice() ?? [], decision: { action: a.id, step: a.name.slice(1), input } };
        because = shaken.because;
        if (rethink) {
          const key = 'rethink' + dump(brief);
          if (!memory.has(key)) memory.set(key, await rethink(brief));
          verdict = memory.get(key);
          asked = true;
          count.rethought++;
          reason = verdict.reason ?? null;
          if (verdict.verdict === 'replace') input = load(dump(verdict.input));
          else if (verdict.verdict !== 'keep' && verdict.verdict !== 'drop') throw new Error(`rethink must answer keep, drop or replace, not "${verdict.verdict}".`);
        } else verdict = { verdict: 'hold' };
      }

      if (verdict?.verdict === 'drop') {
        now = { rec: { tables: new Set(), ops: old.ops }, state: 'removed', result: null, error: null, changes: [], effects: [], pins: old.pins };
        outcome = 'dropped';
      } else {
        if (!job && !verdict && !brute) {
          let diff = null;
          now = await run(a, old, job, async (rec) => {
            diff = rec.recheck(old.ops);
            if (diff) return { keep: false, undoIds: true };
            const failed = a.state === 'failed';
            return { keep: !failed, state: a.state, result: old.result, error: old.error, changes: failed ? [] : rec.changes, effects: old.effects, pins: failed ? {} : rec.pins };
          });
          if (diff) { because = { sql: diff.sql, params: diff.params, before: diff.before, after: diff.after, from: drift.sources(diff) }; now = null; } else count.rechecked++;
        }
        if (!now) {
          if (!step) asked = true;
          if (handlers[a.name]) { now = await execute(a, old, job, input); count.rerun++; if (job?.type !== 'patch' && !patch[a.name] && old.code && old.code !== rc.codeOf(a.name, handlers[a.name])) reason ??= 'The code for this action has changed since it first ran.'; }
          else if (job?.type === 'insert' || job?.type === 'amend') throw new Error(`No handler named "${a.name}", so this action cannot be run.`);
          else { now = await repeat(a, old, job); outcome = 'held'; count.held++; reason = 'No code is registered for this action, so it was repeated as it was.'; }
          if (verdict?.verdict === 'hold') { outcome = 'held'; count.held++; reason = 'The agent saw something different before deciding this. Nobody has asked it again yet.'; }
        }
      }
    }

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
      : now.state === a.state && effectsSame && (step ? same(input, old.input) : askedSame) ? 'adjusted' : 'changed';

    // An agent acts on what it was told. If this step now answers differently, everything it does next is in question.
    if (a.session) {
      if (step && a.state !== 'removed') (context.get(a.session) ?? context.set(a.session, []).get(a.session)).push(now.state === 'removed' ? { did: input, outcome: 'This step was taken out of history.' } : { did: input, saw: now.error ? { error: now.error } : now.result, ...(same(old.result, now.result) && old.error === now.error ? {} : { sawBefore: old.error ? { error: old.error } : old.result }) });
      if (now.state !== 'removed' && !(same(old.result, now.result) && (old.error ?? null) === (now.error ?? null)) && !unsettled.has(a.session)) unsettled.set(a.session, { action: a.id, because: because ?? { sql: input?.sql, params: input?.params, before: old.result, after: now.result, from: [a.id] } });
    }

    const row = { input, state: now.state, error: now.error, result: now.result, tables: [...now.rec.tables], ops: now.rec.ops, changes: now.changes, pins: now.pins, effects: now.effects };
    const differs = a.inserted || !['input', 'result', 'ops', 'changes', 'effects', 'pins'].every((k) => same(row[k], old[k])) || now.state !== a.state || now.error !== old.error || outcome === 'held';
    if (differs) updates.push({ a, row: { ...row, note: now.rec.said ?? old.note ?? null, code: old.code ?? null }, held: outcome === 'held' ? stillOpen(old.held, { reason, brief, because }) : asked ? null : old.held ?? null, wasEffects });
    const entry = { id: a.id, pos: a.pos, ts: a.ts, actor: a.actor, session: a.session, name: a.name, outcome, state: now.state, error: now.error, because, reason, note: { before: old.note ?? null, after: now.state === 'removed' ? null : now.rec.said ?? old.note ?? null }, input: old.input, newInput: same(input, old.input) ? undefined : input,
      rows: { before: old.changes.length, after: now.changes.length }, effects: { before: wasEffects, after: now.effects } };
    entries.push(entry);
    onStep?.(entry);
  }

  return new Repair({ rc, change, world, head, line, reached, pending, changesOf, drift, entries, updates, count, memory, options: { rethink, brute, onStep }, first, ms: performance.now() - started });
  } catch (e) { world.raw.close(); throw e; }
}

/** A finished what-if. Look around in it, then apply it or throw it away. */
export class Repair {
  constructor(parts) { Object.assign(this, parts); this.count.untouched += this.line.length - this.reached; }

  /** Rows that end up different today. */
  get rows() {
    return [...this.drift.rows.values()].map(({ table, key, old, now, by }) => {
      const cols = this.world.tables.get(table).cols;
      const named = (img) => img && Object.fromEntries(cols.map((c, i) => [c, img[i]]));
      return { table, key, before: named(old), after: named(now), by, columns: old && now ? cols.filter((_, i) => !same(old[i], now[i])) : cols };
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
        const rec = this.rc.raw.all('SELECT sent FROM _retcon_effects WHERE id=?', [id]).rows[0];
        const sent = rec ? load(rec[0]) : null;
        const type = n ? (sent == null ? 'send' : same(sent, n.payload) ? null : 'correct') : sent == null ? 'cancel' : 'retract';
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

  /** Ask the repaired world a question before committing to it. */
  query(sql, params = []) {
    this.settleCopy();
    if (this.world.inspect(sql).writes.length) throw new Error('This is a preview. It can only be read.');
    return objects(this.world.raw.all(sql, params));
  }

  settleCopy() {
    for (let i = this.reached; i < this.line.length; i++) for (const c of this.changesOf(this.line[i])) this.pending.add(c);
    this.reached = this.line.length;
    this.pending.flush();
  }

  /** Make it real. If new actions arrived while you were looking, the repair is worked out again first; answers already given are reused. */
  async apply({ by = null, reason = null } = {}) {
    return this.rc.exclusive(async () => {
      for (let tries = 0; ; tries++) {
        try { return await this.commit(by, reason); } catch (e) { if (e !== MOVED || tries > 9) throw e; }
      }
    });
  }

  async commit(by, reason) {
    const { rc } = this;
    rc.settleIn();
    if (!same(headOf(rc), this.head)) {
      if (headOf(rc)[2] !== this.head[2]) throw Object.assign(new Error('Another repair was applied since this one was planned. Plan it again.'), { stale: true });
      this.discard();
      Object.assign(this, await plan(rc, this.change, { ...this.options, memory: this.memory }));
    }
    this.settleCopy();
    const broken = this.world.brokenLinks(), known = new Set(rc.world.brokenLinks().map(dump));
    const bad = broken.filter((b) => !known.has(dump(b)));
    if (bad.length) throw new Error(`This would leave ${bad.length} row(s) pointing at nothing, starting with ${bad[0].table} → ${bad[0].parent}.`);
    const rev = (rc.raw.all('SELECT coalesce(max(rev),0) FROM _retcon_revisions').rows[0][0]) + 1;
    const { summary } = this;
    const changes = [...this.drift.rows.values()].map((d) => [d.table, d.key, d.old, d.now]);
    rc.world.force(changes, { inTransaction: () => {
      // Another program may have got in between the check and the lock.
      if (!same(headOf(rc), this.head) || rc.world.unclaimed().length) throw MOVED;
      this.writeLog(rev, by, reason, summary);
    } });
    this.discard();
    return { rev, ...summary };
  }

  writeLog(rev, by, reason, summary) {
    const { raw } = this.rc;
    for (const { a, row, held, wasEffects } of this.updates) {
      if (!a.inserted) raw.all('UPDATE _retcon_log SET ended=? WHERE id=? AND rev=?', [rev, a.id, a.rev]);
      raw.all(`INSERT INTO _retcon_log(id,rev,pos,ts,actor,session,name,input,code,state,error,result,tables,ops,changes,pins,effects,note,held)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [a.id, rev, a.pos, a.ts, a.actor, a.session, a.name, dump(row.input), row.code, row.state, row.error, dump(row.result), dump(row.tables), dump(row.ops), dump(row.changes), dump(row.pins), dump(row.effects), row.note, held && dump(held)]);
      const now = new Map(row.effects.map((e) => [e.id, e]));
      for (const e of wasEffects) if (!now.has(e.id)) raw.all('UPDATE _retcon_effects SET want=NULL WHERE id=?', [e.id]);
      for (const e of row.effects) {
        const known = raw.all('SELECT 1 FROM _retcon_effects WHERE id=?', [e.id]).rows.length;
        if (known) raw.all('UPDATE _retcon_effects SET want=? WHERE id=?', [dump(e.payload), e.id]);
        // Never sent on its own: something decided late about the past should be looked at first.
        else raw.all('INSERT INTO _retcon_effects(id,action,kind,want,held) VALUES(?,?,?,?,1)', [e.id, a.id, e.kind, dump(e.payload)]);
      }
    }
    const change = { ...this.change, patch: this.change.patch && Object.fromEntries(Object.entries(this.change.patch).map(([k, f]) => [k, String(f)])) };
    raw.all('INSERT INTO _retcon_revisions(rev,ts,by,reason,change,stats,entries) VALUES(?,?,?,?,?,?,?)', [rev, this.rc.clock(), by, reason, dump(change), dump(summary), dump(this.entries.map(({ id, outcome, reason: r }) => ({ id, outcome, reason: r })))]);
    // The repaired code is the code from now on.
    for (const [name, fn] of Object.entries(this.change.patch ?? {})) this.rc.handlers[name] = fn;
  }

  discard() { if (!this.closed) { this.closed = true; this.world.raw.close(); } }
}
