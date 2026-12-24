import { DatabaseSync } from 'node:sqlite';
import { hash, rng, dump } from '../src/codec.js';

/**
 * The slow, obviously correct way: a new database and every action run again from the first day, in order.
 * Shares no repair code with Retcon. If the two ever disagree, Retcon is wrong.
 */
export async function fromScratch(schema, handlers, line) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;' + schema);
  const effects = [], states = {};
  for (const a of line) {
    const rand = rng(hash('rng' + a.id)), mine = [];
    let ids = 0;
    const all = (sql, p = []) => (Array.isArray(p) ? db.prepare(sql).all(...p) : db.prepare(sql).all(p)).map((x) => ({ ...x }));
    const ctx = {
      query: async (s, p) => all(s, p),
      one: async (s, p) => all(s, p)[0],
      exec: async (s, p) => { const rows = all(s, p); return { rows, changes: db.prepare('SELECT changes() n').get().n }; },
      now: () => new Date(a.ts).toISOString(), random: rand,
      id: (x = '') => x + hash(`${a.id}/${ids++}`).toString(36),
      observe: async (_, args, fn) => fn(args),
      effect: (kind, payload, { key } = {}) => mine.push([`${a.id}:${kind}:${key ?? mine.filter((e) => e[0].split(':')[1] === kind).length}`, dump(payload)]),
    };
    db.exec('BEGIN');
    try { await handlers[a.name](ctx, a.input); db.exec('COMMIT'); effects.push(...mine); states[a.id] = 'ok'; } catch (e) { db.exec('ROLLBACK'); states[a.id] = 'failed: ' + e.message; }
  }
  return { db, effects: Object.fromEntries(effects), states };
}
