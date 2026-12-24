import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { about, matters } from '../src/reads.js';
import { rng } from '../src/codec.js';

const RUNS = 20 * Number(process.env.RUNS ?? 150);
const COLS = ['id', 'who', 'n'];

/** A random statement about table r, using every shape we claim to understand and plenty that we should give up on. */
function statement(r) {
  const pick = (...x) => x[Math.floor(r() * x.length)], params = [];
  const val = () => { const v = pick(1, 2, 3, '1', '2.0', ' 2', 'Dana', 'dana', 'raj', null, 1.0); if (r() < 0.6) { params.push(v); return '?'; } return v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`; };
  const col = () => pick('id', 'who', 'n', 'r.id', '"who"', 'R.n', 'x.id', 'rowid');
  const term = (d = 0) => pick(
    ...Array(6).fill(() => `${col()} = ${val()}`), () => `${val()} = ${col()}`, () => `${col()} == ${val()}`, () => `${col()} > ${val()}`, () => `NOT ${col()} = ${val()}`,
    () => `${col()} = ${val()} + 0`, () => `${col()} = ${val()} IS NULL`, () => `${col()} IN (${val()}, ${val()})`, () => `n BETWEEN ${val()} AND ${val()}`,
    () => `CASE WHEN ${col()} = ${val()} THEN 1 AND ${col()} = ${val()} END`, () => `${col()} = ${val()} -- or 1=1\n`, () => `/* id = 9 AND */ ${col()} = ${val()}`,
    () => (d < 2 ? `(${where(d + 1)})` : '1=1'), () => `id IN (SELECT n FROM r WHERE ${col()} = ${val()})`, () => `who = 'a = 1 and n = ' || ${val()}`, () => `${col()} = n`,
  )();
  const where = (d = 0) => { let s = term(d); while (r() < 0.5) s += pick(' AND ', ' and ', ' AND ', ' OR ') + term(d); return s; };
  const w = r() < 0.93 ? ' WHERE ' + where() : '', as = pick('', '', ' x', ' AS x');
  const sql = pick(() => `SELECT count(*), sum(n), group_concat(who) FROM r${as}${w}`, () => `SELECT * FROM r${as}${w} ORDER BY id LIMIT 2`, () => `SELECT who, max(n) FROM "r"${as}${w} GROUP BY who HAVING max(n) = 2`,
    () => `UPDATE r${as.replace(/^ x/, ' AS x')} SET n = ${val()}${w}`, () => `DELETE FROM r${as.replace(/^ x/, ' AS x')}${w} RETURNING *`)();
  // Marks are bound in the order they appear in the text, which is not the order they were made up in.
  let i = 0;
  const kept = [], text = sql.replace(/\?/g, () => { kept.push(params[i++ % params.length]); return '?'; });
  return [text, kept];
}

test('a row that a statement says it does not care about never changes its answer', () => {
  const r = rng(Number(process.env.SEED ?? 1)), db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE r(id INTEGER PRIMARY KEY, who TEXT COLLATE NOCASE, n)');
  const run = (rows, sql, p) => {
    db.exec('DELETE FROM r');
    for (const x of rows) db.prepare('INSERT INTO r VALUES(?,?,?)').run(...x);
    const out = db.prepare(sql).all(...p);
    return JSON.stringify([out, db.prepare('SELECT * FROM r').all().filter((x) => x.id !== 9)]);
  };
  let narrow = 0, valid = 0;
  const any = (...x) => x[Math.floor(r() * x.length)];
  for (let k = 0; k < RUNS; k++) {
    const [sql, p] = statement(r), row = (id) => [id, any('Dana', 'raj', '1', '2', null), any(1, 2, 3, '2', 'dana', null)];
    const rows = [1, 2, 3].map(row), odd = any(2, 9), was = r() < 0.3 ? null : row(odd), now = row(odd), rest = rows.filter((x) => x[0] !== odd);
    const a = about(sql, p);
    let before, after;
    try { before = run([...rest, ...(was ? [was] : [])], sql, p); after = run([...rest, now], sql, p); } catch { continue; }
    valid++;
    if (!a) continue;
    assert.equal(a.table, 'r', sql);
    const cond = a.where.map(([c, v]) => [COLS.indexOf(c.toLowerCase()), v]).filter(([i]) => i >= 0);
    if (!cond.length || matters([{ old: was, now }], [cond])) continue;
    narrow++;
    const strip = (s) => (odd === 9 ? s : JSON.stringify([JSON.parse(s)[0], JSON.parse(s)[1].filter((x) => x.id !== odd)]));
    assert.equal(strip(after), strip(before), `${sql} ${JSON.stringify(p)} with ${JSON.stringify([was, now])}`);
  }
  assert.ok(valid > RUNS * 0.4 && narrow > RUNS * 0.1, `${valid} ran, ${narrow} were narrowed`);
});

test('casts, named and numbered parameters, and statements about more than one table', () => {
  const w = (sql, p) => about(sql, p)?.where;
  assert.deepEqual(w('SELECT * FROM a WHERE id = $2::bigint AND x = $1', ['u', '7']), [['id', '7'], ['x', 'u']]);
  assert.deepEqual(w('SELECT * FROM a WHERE id = :id', { id: 7 }), [['id', 7]]);
  assert.deepEqual(w('SELECT * FROM a WHERE id = 5.4::int', []), []);
  assert.deepEqual(w("SELECT * FROM a WHERE id = 'abc'::char", []), []);
  for (const sql of ['SELECT * FROM a, b WHERE a.id = 1', 'SELECT * FROM a JOIN b USING(x) WHERE a.id = 1', 'DELETE FROM a USING b WHERE a.id = 1', 'UPDATE a SET x = 1 FROM b WHERE a.id = 1', 'SELECT * FROM a WHERE id = 1 AND x IN b',
    'SELECT * FROM a WHERE id = 1 UNION SELECT * FROM a', 'WITH z AS (SELECT 1) SELECT * FROM a WHERE id = 1', 'UPDATE a SET x = (SELECT max(y) FROM a) WHERE id = 1', 'INSERT INTO a SELECT * FROM a WHERE id = 1', 'INSERT OR REPLACE INTO a VALUES(1)']) assert.equal(about(sql, []), null, sql);
});
