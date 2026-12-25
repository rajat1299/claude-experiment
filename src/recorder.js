import { dump, hash, load, objects, rng, same } from './codec.js';
import { Reads } from './reads.js';
import { insertParts, nameAt, words } from './sql.js';

/** Statements that only make a setting. */
export const SETTING = /^\s*((re)?set\b|select\s+set_config\s*\()/i;

/** What a step tells the agent that asked for it. */
export const told = (o) => (o.k === 's' ? null : o.e ? { error: o.e } : o.k === 'q' ? [...objects({ cols: o.r.c, rows: o.r.v }), ...(o.r.more ? [{ '…': o.r.more }] : [])] : o.r.c && o.r.v.length ? objects({ cols: o.r.c, rows: o.r.v }) : { changes: o.r.n, id: o.r.id });

/**
 * A long answer is written down as its first rows and a fingerprint of all of them. That is enough to see that it has changed.
 * Works on answers as they are recorded ({ c, v }) and as they are handed out (rows as objects), with the same fingerprint.
 * Without the statement at hand, the order of the rows counts.
 */
export function short(r, sql) {
  const list = Array.isArray(r) ? r : r?.v;
  if (!list || list.length <= 200) return r;
  const ordered = !sql || /\border\s+by\b/i.test(sql);
  let h = 0, size = 0;
  for (const x of list) { const s = dump(Array.isArray(x) ? x : Object.values(x)); size += s.length; h = ordered ? hash(s, h) : (h + (hash(s) % 2 ** 51)) % 2 ** 51; }
  if (size < 100_000) return r;
  const more = `${list.length - 50} more rows (${h.toString(36)})`;
  return Array.isArray(r) ? [...r.slice(0, 50), { '…': more }] : { ...r, v: r.v.slice(0, 50), more };
}

/**
 * Runs one action and writes down everything it saw and did.
 * An action may only touch the world through this object, which is what makes it replayable.
 */
export class Recorder {
  constructor(world, action, { pins = {}, freshId = null, memo = null, width = null } = {}) {
    Object.assign(this, { world, action, oldPins: pins, freshId, memo, width });
    this.ops = [];
    this.net = new Map();
    this.effects = [];
    this.pins = {};
    this.reads = new Reads();
    this.ids = 0;
    this.marks = [];
    this.said = null;
    this.asked = new Map();
    this.turn = Promise.resolve();
    this.random_ = rng(hash('rng' + action.id));
  }

  /** What handlers receive. */
  get ctx() {
    return this.ctx_ ??= {
      action: this.action.id,
      actor: this.action.actor,
      query: async (sql, params) => objects(await this.query(sql, params)),
      one: async (sql, params) => objects(await this.query(sql, params))[0],
      exec: async (sql, params) => {
        const r = await this.exec(sql, params);
        return { changes: r.n, id: r.id, rows: r.c ? objects({ cols: r.c, rows: r.v }) : [] };
      },
      now: () => new Date(this.action.ts).toISOString(),
      random: () => this.random_(),
      id: (prefix = '') => prefix + hash(`${this.action.id}/${this.ids++}`).toString(36),
      observe: (name, args, fn) => this.observe(name, args, fn),
      effect: (kind, payload, opts) => this.effect(kind, payload, opts),
      step: (s) => this.step(s),
      say: (text) => { this.said = String(text); },
    };
  }

  /** Statements run one at a time, in the order they were asked for, even if a handler does not wait for each. */
  attempt(op, run) {
    // A Date means one moment, whatever the time zone of this machine is by the time it is replayed.
    if (Array.isArray(op.p)) op.p = op.p.map((v) => (v instanceof Date ? v.toISOString() : v));
    const go = async () => {
      this.ops.push(op);
      let { sql } = op;
      const reach = (t) => this.reads.whole(t);
      let info = null, net = null;
      this.reached = [];
      try {
        try { info = await this.world.inspect(sql); } catch (e) {
          // A statement from before a column was added may not fit any more. Then say it with the columns of that time.
          const then = this.width && /columns? but|values? for|target columns|more expressions/.test(e.message) ? asThen(sql, this.world, this.width) : sql;
          if (then === sql) throw e;
          info = await this.world.inspect(sql = then).catch(() => { throw e; });
        }
        this.reached = info.tables;
        this.guard?.(info);
        if (op.k === 'x' && /_retcon_/i.test(sql) && !info.writes.some((t) => this.world.tables.has(t))) throw new Error('These are the notes Retcon keeps. They can be read, but not changed.');
        if (op.k === 'q' && info.writes.length) throw new Error('query() is for reading. Use exec() to change data.');
        ({ r: op.r, net } = await run({ info, reach, sql, params: op.p }));
        return op.r;
      } catch (e) {
        op.e = e.message;
        if (e.again) this.again = e;
        throw e;
      } finally { if (info) this.reads.statement(this.world, info, sql, op.p, net); }
    };
    const turn = this.turn.then(go);
    this.turn = turn.catch(() => {});
    return turn;
  }

  async query(sql, params = []) {
    const r = await this.attempt({ k: 'q', sql, p: params }, async (how) => { const { cols, rows } = await this.world.read(how.sql, how.params, how); return { r: { c: cols, v: rows }, net: new Map() }; });
    return { cols: r.c, rows: r.v };
  }

  add(net) { for (const [id, c] of net) { const prev = this.net.get(id); this.net.set(id, prev ? [c[0], c[1], prev[2], c[3]] : c); } }

  exec(sql, params = []) {
    return this.attempt({ k: 'x', sql, p: params }, async (how) => {
      try {
        const out = await this.world.run(how.sql, how.params, this, how);
        this.add(out.net);
        this.wrote = out.net.size > 0;
        return out;
      } catch (e) { if (e.net) this.add(e.net); throw e; }
    });
  }

  /** Look or change, whichever it turns out to be: only running it shows what a function of the database does. */
  async either(sql, params) {
    const info = await this.world.inspect(sql).catch(() => null);
    if (info && !info.writes.length && !info.opaque) return this.query(sql, params);
    const r = await this.exec(sql, params);
    if (info && !info.writes.length && !this.wrote) this.ops.at(-1).k = 'q';
    return r;
  }

  /** One statement of a transaction. `fails` says that it did, and that the program carried on after it. */
  async step({ sql, params = [], verb, name, fails }) {
    if (verb || SETTING.test(sql)) { await this.mark({ sql, verb, name }); return null; }
    try { await this.either(sql, params); } catch (e) { if (!fails) throw e; }
    return short(told(this.ops.at(-1)), sql);
  }

  /** SAVEPOINT, ROLLBACK TO and RELEASE, by name, and settings. */
  async mark(m) {
    this.ops.push({ k: 's', ...m });
    if (m.sql) return this.world.setting(m.sql);
    await this.world.raw.exec(`${m.verb} "u_${m.name.replaceAll('"', '""')}"`);
    if (m.verb === 'SAVEPOINT') return void this.marks.push({ name: m.name, net: new Map(this.net), pins: structuredClone(this.pins), path: this.world.path });
    const i = this.marks.findLastIndex((x) => x.name === m.name), was = this.marks[i];
    this.marks.length = m.verb === 'RELEASE' ? i : i + 1;
    if (m.verb === 'RELEASE') return;
    this.net = new Map(was.net);
    this.world.path = was.path;
    for (const [t, list] of Object.entries(this.pins)) if (Array.isArray(list)) await this.world.skip(t, list.length - (was.pins[t]?.length ?? 0));
  }

  /** Something from outside: a model's answer, a price feed. Asked again only if the question changed. */
  async observe(name, args, fn) {
    const key = name + dump(args);
    const op = { k: 'o', name, p: args };
    this.ops.push(op);
    const n = this.asked.get(key) ?? 0;
    this.asked.set(key, n + 1);
    // Answers from the first time round, then answers given during this repair, then ask for real.
    // A repair on a shared server must not hold its locks while a model thinks: stop, ask, and start over with the answer.
    const known = this.memo?.get(key)?.[n] ?? this.memory?.get(`${this.action.id}/${n}/${key}`);
    if (known) { op.r = known.r; op.e = known.e; } else if (this.world.raw.locks) {
      this.ask = { key: `${this.action.id}/${n}/${key}`, fn: async () => { try { return { r: load(dump(await fn(args))) }; } catch (e) { return { e: e.message }; } } };
      throw new Error('retcon: waiting for an answer');
    } else {
      try { op.r = load(dump(await fn(args))); } catch (e) { op.e = e.message; }
      this.memory?.set(`${this.action.id}/${n}/${key}`, op);
    }
    if (op.e) throw new Error(op.e);
    return op.r;
  }

  /** Something that leaves the building: an email, a payment. Written down with the action, delivered after it commits. */
  effect(kind, payload, { key } = {}) {
    const id0 = `${this.action.id}:${kind}:`, taken = (k) => this.effects.some((e) => e.id === id0 + k);
    // Without a key, a message is known by who it is for, so that dropping one person from a list does not shift everyone else's.
    if (key == null) { const to = ['string', 'number'].includes(typeof payload?.to) ? payload.to : ''; key = to; for (let n = to === '' ? 0 : 2; key === '' || taken(key); n++) key = to === '' ? n : `${to} ${n}`; }
    const id = id0 + key;
    if (this.effects.some((e) => e.id === id)) throw new Error(`Effect key "${key}" was used twice in one action.`);
    this.effects.push({ id, kind, payload: load(dump(payload)) });
    return id;
  }

  /** Run recorded statements again. Stops at the first answer that differs and returns it, or returns null if all agree. */
  async recheck(ops, { compare = true, all = null, ids = true } = {}) {
    for (const [i, old] of ops.entries()) {
      if (old.k === 'o') { this.ops.push(old); continue; }
      if (old.k === 's') { const { k, ...m } = old; void k; await this.mark(m); continue; }
      let e;
      try { if (old.k === 'q') await this.query(old.sql, old.p); else await this.exec(old.sql, old.p); } catch (err) { e = err.message; }
      // Some agents look at Retcon's own notes. Those tell what was done, and are not something that can have been different.
      if (old.k === 'q' && /_retcon_/i.test(old.sql) && !this.reached.some((t) => this.world.tables.has(t))) { this.ops[this.ops.length - 1] = old; continue; }
      const now = this.ops.at(-1), was = ids || !old.r ? old.r : { ...old.r, id: now.r?.id };
      if (now.r?.v && old.r?.v) now.r = short(narrow(now.r, old.r.c), old.sql);
      if (!compare || (e === old.e && now.r?.more === old.r?.more && (now.r?.more && !/\border\s+by\b/i.test(old.sql) || this.world.sameAnswer(old.sql, now.r, was, same)))) continue;
      const diff = { at: i, sql: old.sql, params: old.p, tables: this.reached, before: old.e ? { error: old.e } : old.r, after: e ? { error: e } : now.r };
      if (!all) return diff;
      all.push(diff);
    }
    return all?.[0] ?? null;
  }

  /** What it did and saw, short enough to keep. */
  get saved() { return this.ops.map((o) => (o.r?.v ? { ...o, r: short(o.r, o.sql) } : o)); }

  get changes() { return [...this.net.values()].filter(([, , b, a]) => !same(b, a)); }
}

/** A table that has gained columns since answers more to SELECT *. Compare only what was there to see at the time. */
function narrow(r, cols) {
  if (r.c.length <= cols.length || new Set(r.c).size < r.c.length) return r;
  const at = cols.map((c) => r.c.indexOf(c));
  return at.includes(-1) ? r : { ...r, c: cols, v: r.v.map((row) => at.map((i) => row[i])) };
}

/** INSERT INTO t VALUES(…) and SELECT * FROM t meant the columns t had when they were written. */
function asThen(sql, world, width) {
  const had = (name) => { const t = name && world.find(name), n = t && width(t.name); return t && t.cols.slice(0, n ?? t.cols.length).filter((c) => t.auto !== 'rowid' || c !== 'rowid').map((c) => `"${c.replaceAll('"', '""')}"`).join(','); };
  const p = insertParts(sql), cols = p && !p.cols && had(p.table);
  if (!p) return sql;
  let { body } = p;
  const w = words(body);
  for (let i = w.length - 1; i > 0; i--) if (w[i].t === '*' && w[i - 1].low === 'select' && w[i + 1]?.low === 'from') {
    const [name, next] = nameAt(w, i + 2), all = !/^(,|join|inner|left|cross|natural)$/.test(w[next]?.low ?? '') && had(name);
    if (all) body = body.slice(0, w[i].at) + all + body.slice(w[i].end);
  }
  return `${p.head}${cols ? `(${cols})` : p.cols ? `(${p.cols.map((c) => `"${c}"`).join(',')})` : ''} ${body} ${p.tail}`;
}

export const memoOf = (ops) => {
  const m = new Map();
  for (const o of ops) if (o.k === 'o') { const k = o.name + dump(o.p); (m.get(k) ?? m.set(k, []).get(k)).push(o); }
  return m;
};
