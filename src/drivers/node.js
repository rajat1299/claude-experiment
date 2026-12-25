import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { World } from '../world.js';

/**
 * While an action runs, "now" is the moment it was asked for, and what random() gives is written down. So both come out the
 * same when it runs again, wherever they are used: in a statement, a default, a trigger. At any other time these are the real ones.
 */
function clocks(db, raw) {
  const real = new DatabaseSync(':memory:'), asked = new Map();
  const ask = (name, args) => {
    const sql = `SELECT ${name}(${args.map(() => '?').join(',')})`;
    if (!asked.has(sql)) { const s = real.prepare(sql); s.setReturnArrays(true); asked.set(sql, s); }
    return asked.get(sql).get(...args)[0];
  };
  const now = () => new Date(raw.during?.ts ?? Date.now()).toISOString();
  for (const name of ['datetime', 'date', 'time', 'julianday', 'unixepoch', 'strftime', 'timediff']) {
    const at = name === 'strftime' ? [1] : name === 'timediff' ? [0, 1] : [0];
    db.function(name, { varargs: true, deterministic: true }, (...args) => {
      if (args.length === at[0]) args.push('now');
      for (const i of at) if (typeof args[i] === 'string' && /^\s*now\s*$/i.test(args[i])) args[i] = now();
      return ask(name, args);
    });
  }
  for (const [name, f] of [['current_timestamp', 'datetime'], ['current_date', 'date'], ['current_time', 'time']]) db.function(name, { deterministic: true }, () => ask(f, [now()]));
  const roll = (make) => (raw.during ? raw.during.roll(make) : make());
  db.function('random', () => roll(() => randomBytes(8).readBigInt64LE()));
  db.function('randomblob', (n) => roll(() => new Uint8Array(randomBytes(Math.max(1, Number(n))))));
  return () => real.close();
}

/** Raw access to SQLite through Node's built-in module. */
export function openNode(path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 10000 });
  // Switching to WAL does not wait its turn when others are busy, so only do it when needed. Without it things still work, just slower.
  if (path !== ':memory:' && db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') try { db.exec('PRAGMA journal_mode=WAL'); } catch { /* someone else is on it */ }
  db.exec('PRAGMA synchronous=NORMAL');
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      s.setReturnArrays(true);
      s.setReadBigInts(true);
      if (cache.size > 2000) cache.clear();
      cache.set(sql, s);
    }
    return s;
  };
  const raw = {
    path, World, int: BigInt, clocks: true, during: null,
    all(sql, params = [], most = Infinity) {
      const s = stmt(sql), args = Array.isArray(params) ? params : [params], rows = most < Infinity ? [] : s.all(...args);
      if (most < Infinity) for (const r of s.iterate(...args)) if (rows.push(r) > most) throw new Error(`This gives more than ${most.toLocaleString('en')} rows. Ask for fewer, or let the database do the counting.`);
      // Only what does not fit in a number stays a BigInt.
      for (const r of rows) for (let i = 0; i < r.length; i++) if (typeof r[i] === 'bigint' && r[i] <= Number.MAX_SAFE_INTEGER && r[i] >= Number.MIN_SAFE_INTEGER) r[i] = Number(r[i]);
      return { cols: s.columns().map((c) => c.name), rows };
    },
    exec: (sql) => db.exec(sql),
    /** A prepared statement goes on giving the columns a table had when it was prepared. */
    fresh: () => cache.clear(),
    /** A private copy that keeps rowids. Copies pages, so it is quick even for large files. */
    async fork() {
      const dir = mkdtempSync(join(tmpdir(), 'retcon-'));
      const file = join(dir, 'fork.db');
      await backup(db, file, { rate: 100000 });
      const f = openNode(file);
      f.exec('PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF');
      const close = f.close;
      f.close = () => { close(); rmSync(dir, { recursive: true, force: true }); };
      return f;
    },
    close() { cache.clear(); db.close(); stop(); },
  };
  const stop = clocks(db, raw);
  raw.own = raw.all;
  return raw;
}
