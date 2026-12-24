// How much recording costs, and how long a repair takes compared with replaying everything.
//   node bench/bench.js [actions]          SQLite, in a file
//   PG_URL=postgres://… node bench/bench.js   the same on PostgreSQL (uses the schema retcon_bench)
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openPg } from '../src/index.js';
import { rng } from '../src/codec.js';

const N = Number(process.argv[2] ?? 5000), pg = process.env.PG_URL, ITEMS = 2000, PEOPLE = 5000;
const sql = pg ? (s) => { let i = 0; return s.replaceAll('?', () => '$' + ++i); } : (s) => s;
const schema = `CREATE TABLE item(id INTEGER PRIMARY KEY, stock INTEGER NOT NULL, price INTEGER NOT NULL); CREATE TABLE person(id INTEGER PRIMARY KEY, spent INTEGER NOT NULL); CREATE TABLE sale(id TEXT PRIMARY KEY, person INTEGER REFERENCES person(id), item INTEGER REFERENCES item(id), paid INTEGER);`;
const seed = pg ? `INSERT INTO item SELECT i, 1000000, i % 90 + 10 FROM generate_series(1,${ITEMS}) i; INSERT INTO person SELECT i, 0 FROM generate_series(1,${PEOPLE}) i;`
  : `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${ITEMS}) INSERT INTO item SELECT i, 1000000, i % 90 + 10 FROM n; WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${PEOPLE}) INSERT INTO person SELECT i, 0 FROM n;`;
const [READ, SELL, SPEND, SALE] = ['SELECT stock, price FROM item WHERE id=?', 'UPDATE item SET stock=stock-1 WHERE id=?', 'UPDATE person SET spent=spent+? WHERE id=?', 'INSERT INTO sale VALUES(?,?,?,?)'].map(sql);
const PRICE = sql('UPDATE item SET price=? WHERE id=?');
const handlers = {
  async buy(c, { person, item }) {
    const { price } = await c.one(READ, [item]);
    await c.exec(SELL, [item]); await c.exec(SPEND, [price, person]); await c.exec(SALE, [c.id('s'), person, item, price]);
    c.effect('receipt', { person, price });
  },
  async price(c, { item, price }) { await c.exec(PRICE, [price, item]); },
};
const r = rng(3), pick = (n) => 1 + Math.floor(r() * n);
const work = Array.from({ length: N }, (_, i) => (i % 20 === 10 ? ['price', { item: pick(ITEMS), price: pick(100) }] : ['buy', { person: pick(PEOPLE), item: pick(ITEMS) }]));
const time = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };
const show = (what, v) => console.log(what.padEnd(58), v);
const each = (ms) => `${(ms / N).toFixed(3)} ms per action`;

const dir = mkdtempSync(join(tmpdir(), 'retcon-bench-'));
// The same work with nothing watching.
let plain;
if (pg) {
  const db = await openPg(pg);
  await db.exec(`DROP SCHEMA IF EXISTS retcon_bench CASCADE; CREATE SCHEMA retcon_bench; SET search_path TO retcon_bench; ${schema}${seed}`);
  plain = await time(async () => { let n = 0; for (const [name, a] of work) { await db.exec('BEGIN'); if (name === 'price') await db.all(PRICE, [a.price, a.item]); else { const { price } = Object.fromEntries((await db.all(READ, [a.item])).rows.map((x) => ['price', x[1]])); await db.all(SELL, [a.item]); await db.all(SPEND, [price, a.person]); await db.all(SALE, ['p' + n++, a.person, a.item, price]); } await db.exec('COMMIT'); } });
  await db.exec(`DROP SCHEMA retcon_bench CASCADE; CREATE SCHEMA retcon_bench; ${schema}${seed}`);
  await db.close();
} else {
  const db = new DatabaseSync(join(dir, 'plain.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;' + schema + seed);
  const [a, b, c, d, e] = [READ, SELL, SPEND, SALE, PRICE].map((s) => db.prepare(s));
  let n = 0;
  plain = await time(async () => { for (const [name, x] of work) { db.exec('BEGIN IMMEDIATE'); if (name === 'price') e.run(x.price, x.item); else { const { price } = a.get(x.item); b.run(x.item); c.run(price, x.person); d.run('p' + n++, x.person, x.item, price); } db.exec('COMMIT'); } });
}
show(`${N} actions with nothing watching`, each(plain));
const where = pg ? pg + (pg.includes('?') ? '&' : '?') + 'options=-csearch_path%3Dretcon_bench' : join(dir, 'app.db');
const rc = await open(where, { handlers, ...(pg ? {} : { schema: schema + seed }) });
show('The same through Retcon', each(await time(async () => { for (const [name, input] of work) await rc.act(name, input); })));
for (const [what, id] of [['a price change at the very start', 11], ['a price change halfway', 20 * Math.floor(N / 40) + 11], ['one sale near the end', N - 7]]) {
  const plan = await rc.plan({ remove: [id] }), s = plan.summary;
  show(`Taking out ${what}`, `${Math.round(plan.ms)} ms, ${s.untouched} of ${s.actions} actions not looked at twice`);
  await plan.discard();
}
const all = await rc.plan({ remove: [11] }, { brute: true });
show('Taking out the first one by running every action again', `${Math.round(all.ms)} ms`);
await all.discard();
show('Making a repair real', `${Math.round(await time(async () => { await (await rc.plan({ remove: [11] })).apply(); }))} ms including working it out`);
await rc.close();
if (pg) { const db = await openPg(pg); await db.exec('DROP SCHEMA retcon_bench CASCADE'); await db.close(); }
rmSync(dir, { recursive: true });
