import { dump, hash, load, objects, rng, same } from './codec.js';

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
    this.tables = new Set();
    this.ids = 0;
    this.said = null;
    this.asked = new Map();
    this.random_ = rng(hash('rng' + action.id));
  }

  /** What handlers receive. */
  get ctx() {
    return this.ctx_ ??= {
      action: this.action.id,
      actor: this.action.actor,
      query: async (sql, params) => objects(this.query(sql, params)),
      one: async (sql, params) => objects(this.query(sql, params))[0],
      exec: async (sql, params) => {
        const r = this.exec(sql, params);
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

  attempt(op, run) {
    const { tables } = this.world.inspect(op.sql);
    this.guard?.(tables);
    this.ops.push(op);
    for (const t of tables) this.tables.add(t);
    try { op.r = run(); } catch (e) { op.e = e.message; throw e; }
    return op.r;
  }

  query(sql, params = []) {
    if (this.world.inspect(sql).writes.length) throw new Error('query() is for reading. Use exec() to change data.');
    const op = { k: 'q', sql, p: params };
    this.attempt(op, () => { const { cols, rows } = this.world.raw.all(sql, params); return { c: cols, v: rows }; });
    return { cols: op.r.c, rows: op.r.v };
  }

  exec(sql, params = []) {
    const { world } = this, { writes } = world.inspect(sql);
    return this.attempt({ k: 'x', sql, p: params }, () => {
      const inserts = /\b(insert|replace)\b/i.test(sql) || world.triggers.length;
      const autos = inserts ? writes.filter((t) => world.tables.get(t).auto) : [];
      const tops = new Map(autos.map((t) => [t, world.top(t)]));
      const { cols, rows } = world.raw.all(sql, params);
      const n = world.raw.all('SELECT changes()').rows[0][0];
      const inserted = [];
      const net = world.drain(writes, new Map(), inserted);
      const moved = this.pin(tops, inserted);
      if (moved.size) world.drain(writes, net);
      for (const [id, c] of net) {
        const prev = this.net.get(id);
        this.net.set(id, prev ? [c[0], c[1], prev[2], c[3]] : c);
      }
      const r = { n };
      const target = /\binto\s+["'`[]?([\w ]+?)["'`\]]?\s*(\(|values|select|default|as\b|with\b)/i.exec(sql)?.[1];
      const mine = inserted.filter(([t]) => t.toLowerCase() === target?.toLowerCase());
      if (mine.length) {
        const t = world.tables.get(mine[0][0]);
        if (t.auto) { const raw = mine.at(-1)[1][t.key[0]]; r.id = moved.get(t.name + '\0' + raw) ?? raw; }
      }
      if (cols.length) {
        const at = mine.length ? cols.findIndex((c) => c.toLowerCase() === world.tables.get(mine[0][0]).auto?.toLowerCase()) : -1;
        r.c = cols;
        r.v = at < 0 ? rows : rows.map((row) => row.with(at, moved.get(mine[0][0] + '\0' + row[at]) ?? row[at]));
      }
      return r;
    });
  }

  /**
   * SQLite hands out ids by counting, so removing one insert would renumber everything after it, and "order 57"
   * in a customer's inbox would point at someone else's order. The k-th automatic id an action was given is its to keep.
   */
  pin(tops, inserted) {
    const moves = [];
    const next = new Map(tops);
    for (const [name, img] of inserted) {
      if (!tops.has(name)) continue;
      const t = this.world.tables.get(name), raw = img[t.key[0]];
      if (raw !== next.get(name) + 1) continue;
      next.set(name, raw);
      const list = (this.pins[name] ??= []);
      let want = raw;
      if (this.freshId) {
        want = this.oldPins[name]?.[list.length];
        const taken = want == null || (want !== raw && this.world.has(name, want) && !inserted.some(([n, i]) => n === name && i[t.key[0]] === want));
        if (taken) want = this.freshId(name);
      }
      list.push(want);
      if (want !== raw) moves.push([name, raw, want]);
    }
    // Through negative numbers first, so ids that trade places do not collide.
    for (const [name, raw] of moves) this.world.move(name, raw, -raw - 1);
    for (const [name, raw, want] of moves) this.world.move(name, -raw - 1, want);
    return new Map(moves.map(([name, raw, want]) => [name + '\0' + raw, want]));
  }

  /** Something from outside: a model's answer, a price feed. Asked again only if the question changed. */
  async observe(name, args, fn) {
    const key = name + dump(args);
    const op = { k: 'o', name, p: args };
    this.ops.push(op);
    const n = this.asked.get(key) ?? 0;
    this.asked.set(key, n + 1);
    // Answers from the first time round, then answers given during this repair, then ask for real.
    const known = this.memo?.get(key)?.[n] ?? this.memory?.get(`${this.action.id}/${n}/${key}`);
    if (known) { op.r = known.r; op.e = known.e; } else {
      try { op.r = load(dump(await fn(args))); } catch (e) { op.e = e.message; }
      this.memory?.set(`${this.action.id}/${n}/${key}`, op);
    }
    if (op.e) throw new Error(op.e);
    return op.r;
  }

  /** Something that leaves the building: an email, a payment. Written down with the action, delivered after it commits. */
  effect(kind, payload, { key } = {}) {
    const n = this.effects.filter((e) => e.kind === kind).length;
    const id = `${this.action.id}:${kind}:${key ?? n}`;
    if (this.effects.some((e) => e.id === id)) throw new Error(`Effect key "${key}" was used twice in one action.`);
    this.effects.push({ id, kind, payload: load(dump(payload)) });
    return id;
  }

  /** Run recorded statements again. Stops at the first answer that differs and returns it, or returns null if all agree. */
  recheck(ops, { compare = true } = {}) {
    for (const old of ops) {
      if (old.k === 'o') { this.ops.push(old); continue; }
      let e;
      try { if (old.k === 'q') this.query(old.sql, old.p); else this.exec(old.sql, old.p); } catch (err) { e = err.message; }
      const now = this.ops.at(-1);
      if (compare && !(e === old.e && same(now.r, old.r))) return { sql: old.sql, params: old.p, tables: this.world.inspect(old.sql).tables, before: old.e ? { error: old.e } : old.r, after: e ? { error: e } : now.r };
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
