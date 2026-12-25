import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { World } from '../world.js';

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
    path, World, int: BigInt,
    all(sql, params = []) {
      const s = stmt(sql);
      const rows = Array.isArray(params) ? s.all(...params) : s.all(params);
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
    close() { cache.clear(); db.close(); },
  };
  raw.own = raw.all;
  return raw;
}
