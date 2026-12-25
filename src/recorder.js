import { dump, hash, load, objects, rng, same } from './codec.js';
import { Reads } from './reads.js';

/**
 * Runs one action and writes down everything it saw and did.
 * An action may only touch the world through this object, which is what makes it replayable.
 */
export class Recorder {
  constructor(world, action, { pins = {}, freshId = null, memo = null, registry = {} } = {}) {
    Object.assign(this, { world, action, oldPins: pins, freshId, memo, registry });
    this.ops = [];
    this.net = new Map();
    this.effects = [];
    this.pins = {};
    this.reads = new Reads();
    this.ids = 0;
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
      say: (text) => { this.said = String(text); },
    };
  }

  /** Statements run one at a time, in the order they were asked for, even if a handler does not wait for each. */
  attempt(op, run) {
    const go = async () => {
      const info = await this.world.inspect(op.sql);
      this.guard?.(info);
      if (op.k === 'q' && info.writes.length) throw new Error('query() is for reading. Use exec() to change data.');
      this.ops.push(op);
      const reach = (t) => this.reads.whole(t);
      try {
        const { r, net } = await run({ info, reach });
        op.r = r;
        this.reads.statement(this.world, info, op.sql, op.p, net);
        return r;
      } catch (e) {
        op.e = e.message;
        if (e.again) this.again = e;
        this.reads.statement(this.world, info, op.sql, op.p, null);
        throw e;
      }
    };
    const turn = this.turn.then(go);
    this.turn = turn.catch(() => {});
    return turn;
  }

  async query(sql, params = []) {
    const r = await this.attempt({ k: 'q', sql, p: params }, async (how) => { const { cols, rows } = await this.world.read(sql, params, how); return { r: { c: cols, v: rows }, net: new Map() }; });
    return { cols: r.c, rows: r.v };
  }

  exec(sql, params = []) {
    return this.attempt({ k: 'x', sql, p: params }, async (how) => {
      const { r, net } = await this.world.run(sql, params, this, how);
      for (const [id, c] of net) {
        const prev = this.net.get(id);
        this.net.set(id, prev ? [c[0], c[1], prev[2], c[3]] : c);
      }
      return { r, net };
    });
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
  async recheck(ops, { compare = true } = {}) {
    for (const old of ops) {
      if (old.k === 'o') { this.ops.push(old); continue; }
      let e;
      try { if (old.k === 'q') await this.query(old.sql, old.p); else await this.exec(old.sql, old.p); } catch (err) { e = err.message; }
      const now = this.ops.at(-1);
      if (compare && !(e === old.e && this.world.sameAnswer(old.sql, now.r, old.r, same))) return { sql: old.sql, params: old.p, tables: (await this.world.inspect(old.sql)).tables, before: old.e ? { error: old.e } : old.r, after: e ? { error: e } : now.r };
    }
    return null;
  }

  get changes() { return [...this.net.values()].filter(([, , b, a]) => !same(b, a)); }
}

export const memoOf = (ops) => {
  const m = new Map();
  for (const o of ops) if (o.k === 'o') { const k = o.name + dump(o.p); (m.get(k) ?? m.set(k, []).get(k)).push(o); }
  return m;
};
