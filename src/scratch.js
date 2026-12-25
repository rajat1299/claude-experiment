import { hash, rng, dump } from './codec.js';

/**
 * The slow, obviously correct way: a new database and every action run again from the first day, in order.
 * Shares no repair code with Retcon, only its id and random-number functions. If the two ever disagree, Retcon is wrong.
 * `db` is an empty raw database from one of the drivers.
 */
export async function fromScratch(db, schema, handlers, line) {
  db.exec('PRAGMA foreign_keys=ON;' + schema);
  const effects = [], states = {};
  for (const a of line) {
    if (a.gone) { a.ddl?.forEach((sql) => db.exec(sql)); continue; }
    const mine = [];
    let ids = 0;
    const all = (sql, p) => { const { cols, rows } = db.all(sql, p); return rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]]))); };
    const ctx = {
      query: async (s, p) => all(s, p),
      one: async (s, p) => all(s, p)[0],
      exec: async (s, p) => { const rows = all(s, p); return { rows, changes: all('SELECT changes() n')[0].n }; },
      now: () => new Date(a.ts).toISOString(), random: rng(hash('rng' + a.id)),
      id: (x = '') => x + hash(`${a.id}/${ids++}`).toString(36),
      observe: async (_, args, fn) => fn(args),
      say() {},
      effect: (kind, payload, { key } = {}) => mine.push({ id: `${a.id}:${kind}:${key ?? mine.filter((e) => e.kind === kind).length}`, kind, payload }),
    };
    if (db.clocks) db.during = { ts: a.ts, roll: (make) => make() };
    db.exec('BEGIN');
    try { await handlers[a.name](ctx, a.input); db.exec('COMMIT'); effects.push(...mine); states[a.id] = 'ok'; } catch (e) { db.exec('ROLLBACK'); states[a.id] = 'failed: ' + e.message; }
    a.ddl?.forEach((sql) => db.exec(sql));
  }
  return { db, effects: Object.fromEntries(effects.map((e) => [e.id, dump(e.payload)])), states };
}

/** Every row of every app table, as text, for comparing two databases. */
export function contents(db) {
  const out = new Map();
  const { rows } = db.all("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name");
  for (const [t] of rows) {
    if (t.startsWith('_retcon_') || t.startsWith('sqlite_')) continue;
    for (const r of db.all(`SELECT * FROM "${t}"`).rows) out.set(t + ' ' + dump(r), t);
  }
  return out;
}
