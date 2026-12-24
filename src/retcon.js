import { dump, hash, load } from './codec.js';
import { World } from './world.js';
import { Recorder } from './recorder.js';
import { plan } from './repair.js';

const LOG = `
CREATE TABLE IF NOT EXISTS _retcon_meta(key TEXT PRIMARY KEY, value) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS _retcon_log(
  id INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, ended INTEGER,
  pos REAL NOT NULL, ts INTEGER NOT NULL, actor TEXT, session TEXT, name TEXT NOT NULL, input TEXT, code TEXT,
  state TEXT NOT NULL, error TEXT, result TEXT,
  tables TEXT NOT NULL, ops TEXT NOT NULL, changes TEXT NOT NULL, pins TEXT NOT NULL, effects TEXT NOT NULL, note TEXT, held TEXT,
  PRIMARY KEY(id, rev));
CREATE INDEX IF NOT EXISTS _retcon_log_now ON _retcon_log(pos) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS _retcon_log_session ON _retcon_log(session) WHERE session IS NOT NULL;
CREATE TABLE IF NOT EXISTS _retcon_effects(
  id TEXT PRIMARY KEY, action INTEGER NOT NULL, kind TEXT NOT NULL, want TEXT, sent TEXT, held INTEGER NOT NULL DEFAULT 0, note TEXT);
CREATE TABLE IF NOT EXISTS _retcon_revisions(
  rev INTEGER PRIMARY KEY, ts INTEGER NOT NULL, by TEXT, reason TEXT, change TEXT NOT NULL, stats TEXT NOT NULL, entries TEXT NOT NULL);`;

const needSql = (i) => { if (typeof i?.sql !== 'string' || !i.sql.trim()) throw new Error('This needs an input like {"sql": "…", "params": []}.'); return i; };
const needMessage = (i) => { if (typeof i?.kind !== 'string' || i.payload === undefined) throw new Error('This needs an input like {"kind": "email", "payload": {…}}.'); return i; };

/** An agent's single steps are ordinary actions whose input is the statement the agent chose. */
const STEPS = {
  '@look': async (ctx, input) => { const { sql, params } = needSql(input); return ctx.query(sql, params); },
  '@do': async (ctx, input) => { const { sql, params } = needSql(input); const r = await ctx.exec(sql, params); return r.rows.length ? r : { changes: r.changes, id: r.id }; },
  '@effect': async (ctx, input) => { const { kind, payload, key } = needMessage(input); ctx.effect(kind, payload, { key }); return { queued: kind }; },
};

export class Retcon {
  static async on(raw, opts = {}) {
    const rc = new Retcon();
    Object.assign(rc, { raw, handlers: { ...STEPS }, queue: Promise.resolve(), clock: opts.clock ?? Date.now });
    raw.exec(LOG);
    if (opts.schema && !rc.meta('installed')) raw.exec(opts.schema);
    rc.look();
    for (const [name, fn] of Object.entries(opts.handlers ?? {})) rc.handler(name, fn);
    return rc;
  }

  meta(key, value) {
    if (value === undefined) return this.raw.all('SELECT value FROM _retcon_meta WHERE key=?', [key]).rows[0]?.[0];
    this.raw.all('INSERT OR REPLACE INTO _retcon_meta VALUES(?,?)', [key, value]);
  }

  /** Read the schema. If someone changed it since last time, start a new stretch of history. */
  look() {
    this.world = new World(this.raw);
    if (this.world.clockInSchema) throw new Error(this.world.clockInSchema);
    if (this.meta('installed') !== this.fingerprint()) this.install();
    this.schemaVersion = this.raw.all('PRAGMA schema_version').rows[0][0];
  }

  fingerprint() { return String(hash(dump([...this.world.tables.values()].map((t) => t.sql)))); }

  /** Start watching. A schema change ends the stretch of history that can be repaired, because old rows no longer fit. */
  install() {
    const { raw, world } = this;
    for (const [name] of raw.all(`SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '\\_retcon\\_c\\_%' ESCAPE '\\'`).rows) raw.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
    world.installCapture();
    this.meta('floor', this.raw.all('SELECT coalesce(max(pos),0) FROM _retcon_log').rows[0][0]);
    this.meta('installed', this.fingerprint());
  }

  /** Change the schema. Actions before this point can still be read, but no longer repaired. */
  migrate(sql) {
    return this.exclusive(async () => {
      this.claimOutside();
      for (const t of this.world.tables.keys()) for (const ev of 'iud') this.raw.exec(`DROP TRIGGER IF EXISTS "_retcon_${ev}_${t.replaceAll('"', '""')}"`);
      this.raw.exec(sql);
      this.look();
    });
  }

  /** Register code that can be run again: `fn(ctx, input)`. It must touch the world only through ctx. */
  handler(name, fn) {
    if (name.startsWith('@')) throw new Error('Names starting with @ are reserved.');
    this.handlers[name] = fn;
    return this;
  }

  exclusive(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Run a registered handler as one atomic, recorded action. Resolves to its result. */
  act(name, input = null, opts = {}) { return this.exclusive(() => this.perform(name, input, opts)); }

  async perform(name, input, { actor = 'app', session = null, ts = this.clock(), note = null } = {}) {
    const fn = this.handlers[name];
    if (!fn) throw new Error(`No handler named "${name}".`);
    const { raw } = this;
    if (raw.all('PRAGMA schema_version').rows[0][0] !== this.schemaVersion) this.look();
    const { world } = this;
    raw.exec('BEGIN IMMEDIATE');
    try {
      this.claimOutside();
      const id = this.nextId();
      const rec = new Recorder(world, { id, ts, actor });
      const clean = load(dump(input));
      let result = null, error = null;
      raw.exec('SAVEPOINT action');
      try { result = (await fn(rec.ctx, clean)) ?? null; } catch (e) {
        error = e;
        raw.exec('ROLLBACK TO action');
        rec.net.clear(); rec.effects = []; rec.pins = {};
      }
      raw.exec('RELEASE action');
      this.append({ id, rev: 0, pos: id, ts, actor, session, name, input: clean, code: codeOf(name, fn), state: error ? 'failed' : 'ok', error: error?.message ?? null, result, rec, note: note ?? rec.said });
      for (const e of rec.effects) raw.all('INSERT INTO _retcon_effects(id,action,kind,want) VALUES(?,?,?,?)', [e.id, id, e.kind, dump(e.payload)]);
      raw.exec('COMMIT');
      if (error) throw Object.assign(error, { action: id });
      this.last = id;
      return result;
    } catch (e) {
      if (e.action === undefined) try { raw.exec('ROLLBACK'); } catch { /* already closed */ }
      throw e;
    }
  }

  nextId() { return Math.max(this.raw.all('SELECT coalesce(max(id),0) FROM _retcon_log').rows[0][0], Math.floor(this.raw.all('SELECT coalesce(max(pos),0) FROM _retcon_log').rows[0][0])) + 1; }

  append(a) {
    const { rec } = a;
    this.raw.all(`INSERT INTO _retcon_log(id,rev,pos,ts,actor,session,name,input,code,state,error,result,tables,ops,changes,pins,effects,note)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [a.id, a.rev, a.pos, a.ts, a.actor, a.session, a.name, dump(a.input), a.code, a.state, a.error, dump(a.result),
      dump([...rec.tables]), dump(rec.ops), dump(rec.changes), dump(rec.pins), dump(rec.effects), a.note]);
  }

  /** Rows changed by something that is not Retcon (a person in a SQL console, another service) become one "@outside" action. */
  claimOutside() {
    const tables = this.world.unclaimed();
    if (!tables.length) return;
    const net = this.world.drain(tables);
    const rec = { tables: new Set(tables), ops: [], changes: [...net.values()], pins: {}, effects: [] };
    const id = this.nextId();
    this.append({ id, rev: 0, pos: id, ts: this.clock(), actor: 'outside', session: null, name: '@outside', input: null, code: null, state: 'ok', error: null, result: null, rec, note: null });
  }

  /**
   * A conversation with an AI agent (or a person). Everything it has looked at so far counts as what its next decision was based on.
   */
  session({ actor, id = crypto.randomUUID().slice(0, 8), task = null }) {
    const step = (name) => (input, opts) => {
      const ts = opts?.ts ?? this.clock();
      // A statement may say :now. The moment is written down with it, so it means the same thing on replay.
      if (/:now\b/.test(input.sql ?? '')) input = { ...input, params: { ...(Array.isArray(input.params) ? {} : input.params), now: new Date(ts).toISOString() } };
      return this.act(name, input, { actor, session: id, ...opts, ts });
    };
    if (task != null) this.meta('task:' + id, task);
    return {
      id,
      look: (sql, params = [], opts) => step('@look')({ sql, params }, opts),
      do: (sql, params = [], opts) => step('@do')({ sql, params }, opts),
      effect: (kind, payload, opts = {}) => step('@effect')({ kind, payload, key: opts.key }, opts),
    };
  }

  /** The timeline as it stands. */
  history({ limit = 100, before = Infinity, actor, session } = {}) {
    const w = ['ended IS NULL'], p = [];
    if (before !== Infinity) { w.push('pos < ?'); p.push(before); }
    if (actor) { w.push('actor = ?'); p.push(actor); }
    if (session) { w.push('session = ?'); p.push(session); }
    return this.raw.all(`SELECT id,rev,pos,ts,actor,session,name,input,state,error,note FROM _retcon_log WHERE ${w.join(' AND ')} ORDER BY pos DESC LIMIT ?`, [...p, limit]).rows
      .map(([id, rev, pos, ts, actor, session, name, input, state, error, note]) => ({ id, rev, pos, ts, actor, session, name, input: load(input), state, error, note })).reverse();
  }

  /** One action in full: what it was asked, what it saw, what it changed, what it sent. */
  action(id, rev) {
    const { cols, rows } = this.raw.all(`SELECT * FROM _retcon_log WHERE id=? AND ${rev == null ? 'ended IS NULL' : 'rev=?'}`, rev == null ? [id] : [id, rev]);
    return rows.length ? unpack(cols, rows[0]) : null;
  }

  versions(id) { return this.raw.all('SELECT rev FROM _retcon_log WHERE id=? ORDER BY rev', [id]).rows.map(([rev]) => this.action(id, rev)); }

  /** Every action that shaped one row, oldest first. */
  why(table, key) {
    // ponytail: scans the log. Add a (table, key, action) index if this gets slow on long histories.
    return this.raw.all(`SELECT l.id, c.value FROM _retcon_log l, json_each(l.changes) c WHERE l.ended IS NULL AND c.value->>0 = ? AND c.value->>1 = ? ORDER BY l.pos`, [table, String(key)]).rows
      .map(([id, c]) => { const [, , before, after] = load(c); const cols = this.world.tables.get(table).cols; const named = (img) => img && Object.fromEntries(cols.map((n, i) => [n, img[i]])); return { action: id, before: named(before), after: named(after) }; });
  }

  /** Work out what the world would be if history were different. Changes nothing. See README for the shape of `change`. */
  plan(change, opts) { return this.exclusive(() => { this.settleIn(); return plan(this, change, opts); }); }

  settleIn() {
    this.raw.exec('BEGIN IMMEDIATE');
    try { this.claimOutside(); this.raw.exec('COMMIT'); } catch (e) { this.raw.exec('ROLLBACK'); throw e; }
  }

  /** Decisions a repair could not make by itself. Each says what the agent knew then and what it would know now. */
  held() {
    return this.raw.all('SELECT id, held FROM _retcon_log WHERE ended IS NULL AND held IS NOT NULL ORDER BY pos').rows.map(([id, held]) => ({ id, ...load(held) }));
  }

  /** Answer a held decision: `{ verdict: 'keep' }`, `{ verdict: 'drop' }` or `{ verdict: 'replace', input }`. */
  async decide(id, { verdict, input, reason = null, by = null }) {
    if (!this.held().some((h) => h.id === Number(id))) throw new Error(`Action ${id} is not waiting for a decision.`);
    if (verdict === 'keep') { this.raw.all('UPDATE _retcon_log SET held=NULL WHERE id=? AND ended IS NULL', [Number(id)]); return null; }
    if (verdict !== 'drop' && verdict !== 'replace') throw new Error('Answer keep, drop or replace.');
    if (verdict === 'replace') {
      const { name } = this.action(id);
      if (name === '@effect') needMessage(input); else if (name.startsWith('@')) needSql(input); else if (input == null) throw new Error('A replacement needs an input.');
    }
    for (let tries = 0; ; tries++) {
      const plan = await this.plan(verdict === 'drop' ? { remove: [id] } : { amend: { [id]: input } });
      // Several agents may be answering at once.
      try { return await plan.apply({ by, reason }); } catch (e) { plan.discard(); if (!e.stale || tries > 20) throw e; }
    }
  }

  revisions() {
    return this.raw.all('SELECT rev,ts,by,reason,change,stats,entries FROM _retcon_revisions ORDER BY rev').rows
      .map(([rev, ts, by, reason, change, stats, entries]) => ({ rev, ts, by, reason, change: load(change), stats: load(stats), entries: load(entries) }));
  }

  /** Effects waiting for a first delivery. */
  outbox() { return this.effectRows('want IS NOT NULL AND sent IS NULL AND held = 0'); }

  /** Where the outside world got something other than what history now says it should have. */
  amends() {
    return this.effectRows('(sent IS NOT NULL AND want IS NOT sent) OR (held = 1 AND sent IS NULL AND want IS NOT NULL)')
      .map((e) => ({ ...e, type: e.want == null ? 'retract' : e.sent == null ? 'send' : 'correct' }));
  }

  effectRows(where) {
    return this.raw.all(`SELECT id,action,kind,want,sent,note FROM _retcon_effects WHERE ${where} ORDER BY action, rowid`).rows
      .map(([id, action, kind, want, sent, note]) => ({ id, action, kind, want: load(want), sent: load(sent), note }));
  }

  /** Deliver waiting effects with your own senders: `{ email: async (payload, id) => ... }`. `id` is a stable idempotency key. */
  async dispatch(senders) {
    let n = 0;
    for (const e of this.outbox()) {
      if (!senders[e.kind]) continue;
      await senders[e.kind](e.want, e.id);
      this.settle(e.id);
      n++;
    }
    return n;
  }

  /** Mark an effect as matching the outside world again: delivered, refunded, apologised for. */
  settle(id, note = null) { this.raw.all('UPDATE _retcon_effects SET sent=want, held=0, note=coalesce(?,note) WHERE id=?', [note, id]); }

  /** Settled history can be long. This is how much of it there is. */
  size() { return this.raw.all("SELECT count(*) FROM _retcon_log WHERE ended IS NULL").rows[0][0]; }

  codeOf(name, fn) { return codeOf(name, fn); }

  close() { this.raw.close(); }
}

// Retcon's own steps (@look, @do, @effect) mean the same thing in every version, so upgrading must not look like new code.
export const codeOf = (name, fn) => (name[0] === '@' ? name : hash(String(fn)).toString(36));

const JSONS = new Set(['input', 'result', 'tables', 'ops', 'changes', 'pins', 'effects']);
export const unpack = (cols, row) => Object.fromEntries(cols.map((c, i) => [c, JSONS.has(c) ? load(row[i]) : row[i]]));
