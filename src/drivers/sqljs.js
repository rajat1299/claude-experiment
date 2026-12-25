import { World } from '../world.js';

/** Raw access to SQLite through sql.js, for the browser. Pass the initialised SQL module. */
export function openSqljs(SQL, bytes) {
  const db = new SQL.Database(bytes);
  const cache = new Map();
  const bindable = (p) => (Array.isArray(p) ? p : Object.fromEntries(Object.entries(p).map(([k, v]) => [/^[:$@]/.test(k) ? k : ':' + k, v])));
  // export() finalises every statement and resets the connection's pragmas.
  const bytesOf = () => {
    const out = db.export();
    cache.clear();
    db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON');
    return out;
  };
  const raw = {
    path: ':memory:', World,
    all(sql, params = []) {
      let s = cache.get(sql);
      if (!s) {
        s = db.prepare(sql);
        if (cache.size > 2000) { for (const old of cache.values()) old.free(); cache.clear(); }
        cache.set(sql, s);
      }
      const rows = [];
      try {
        s.bind(bindable(params));
        while (s.step()) rows.push(s.get());
        return { cols: s.getColumnNames(), rows };
      } finally { s.reset(); }
    },
    exec: (sql) => { db.exec(sql); },
    fresh() { for (const s of cache.values()) s.free(); cache.clear(); },
    fork: async () => openSqljs(SQL, bytesOf()),
    export: bytesOf,
    close() { cache.clear(); db.close(); },
  };
  raw.own = raw.all;
  return raw;
}
