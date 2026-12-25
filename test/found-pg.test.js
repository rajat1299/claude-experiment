// Every case here once came back wrong on PostgreSQL. Found by an agent told to break Retcon. Needs PG_URL, like pg.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { open, openPg } from '../src/index.js';

const URL_ = process.env.PG_URL, skip = URL_ ? false : 'set PG_URL to run', made = [], open_ = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A new database, optionally with settings. */
async function db(schema = '', settings = []) {
  const a = await openPg(URL_), name = `retcon_found_${process.pid}_${made.length}`, u = new URL(URL_);
  made.push(name);
  await a.exec(`CREATE DATABASE ${name} TEMPLATE template0`);
  for (const s of settings) await a.exec(`ALTER DATABASE ${name} SET ${s}`);
  await a.close();
  u.pathname = '/' + name;
  const c = await openPg(u.href);
  open_.push(c);
  if (schema) await c.exec(schema);
  return { url: u.href, c, q: async (s, p) => (await c.all(s, p)).rows };
}
const watch = async (d, opts) => { const rc = await open(d.url, opts); open_.push(rc); return rc; };
const x = (c, i) => c.exec(i.sql, i.p ?? []).then((r) => (r.rows.length ? r.rows : null));
const undo = async (rc, change) => (await rc.plan(change)).apply();
const expect = (what, want, got) => assert.deepEqual(got, want, what);
const H = { x }, K = 'CREATE TABLE k(id int PRIMARY KEY, n int); INSERT INTO k VALUES(1,1);', A1 = { sql: 'UPDATE k SET n=2 WHERE id=1' };
after(async () => {
  if (!made.length) return;
  for (const c of open_) await c.close().catch(() => {});
  const a = await openPg(URL_);
  for (const n of made) await a.exec(`DROP DATABASE ${n} WITH (FORCE)`);
  await a.close();
});

test("another program's writes survive a schema change", { skip }, async () => {
  const d = await db("CREATE TABLE acct(id int PRIMARY KEY, n int NOT NULL, theirs int NOT NULL DEFAULT 0); INSERT INTO acct SELECT i,0 FROM generate_series(1,20000) i; CREATE TABLE big(id int PRIMARY KEY, v text); INSERT INTO big SELECT i, 'x' FROM generate_series(1,300000) i");
  const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'UPDATE acct SET n=n+1' });
  let stop = false, w = 0; const o = (async () => { const c = await openPg(d.url); while (!stop) await c.exec(`UPDATE acct SET theirs=1 WHERE id=${++w}`); await c.close(); })();
  await sleep(100); await rc.migrate('ALTER TABLE big ADD COLUMN c int DEFAULT 1'); await sleep(100); stop = true; await o;
  const s = async () => (await d.q('SELECT sum(theirs)::int FROM acct'))[0][0]; expect('in the table before the repair', w, await s()); await undo(rc, { remove: [1] }); expect("other program's committed writes still there after it", w, await s());
});

test('a child added at the very moment its parent is taken out', { skip }, async () => {
  const d = await db('CREATE TABLE p(id int PRIMARY KEY); CREATE TABLE c(id int PRIMARY KEY, p int NOT NULL REFERENCES p)');
  const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO p VALUES(1)' });
  const o = await openPg(d.url); await o.exec('BEGIN; INSERT INTO c VALUES(1,1)'); const a = undo(rc, { remove: [1] }).catch((e) => e.message); await sleep(800); await o.exec('COMMIT'); assert.match(await a, /pointing at nothing/); await o.close();
  expect('rows of c whose parent is missing', [], await d.q('SELECT c.* FROM c LEFT JOIN p ON p.id=c.p WHERE p.id IS NULL'));
});

test('a child table keeps its own rows', { skip }, async () => {
  const d = await db("CREATE TABLE p(id int PRIMARY KEY, v text); CREATE TABLE ch(PRIMARY KEY(id)) INHERITS(p); INSERT INTO ch VALUES(2,'child')"); const rc = await watch(d, { handlers: H });
  await rc.act('x', { sql: "INSERT INTO p VALUES(2,'mine')" }); await undo(rc, { remove: [1] }); expect('ch', [[2, 'child']], await d.q('SELECT * FROM ch'));
});

test('a UNIQUE check that waits for the end of the transaction', { skip }, async () => {
  const d = await db('CREATE TABLE s(id int PRIMARY KEY, pos int UNIQUE DEFERRABLE INITIALLY DEFERRED); INSERT INTO s VALUES(1,1)'); const rc = await watch(d, { handlers: H });
  await rc.act('x', { sql: 'UPDATE s SET pos=2 WHERE id=1' }); await rc.act('x', { sql: 'INSERT INTO s VALUES(2,1)' }); await undo(rc, { remove: [1] }); expect('s (pos is UNIQUE; action 2 must fail)', [[1, 1]], await d.q('SELECT * FROM s'));
});

test('a trigger that waits for the end of the transaction', { skip }, async () => {
  const d = await db(`CREATE TABLE a(id int PRIMARY KEY); CREATE TABLE audit(id int PRIMARY KEY); CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO audit VALUES(NEW.id); RETURN NULL; END $$; CREATE CONSTRAINT TRIGGER f AFTER INSERT ON a DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION f()`);
  const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO a VALUES(1)' }); await undo(rc, { remove: [1] }); expect('audit rows left by the removed action', [], await d.q('SELECT * FROM audit'));
});

test('a Buffer as a parameter', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE f(id int PRIMARY KEY, b bytea)'); const rc = await watch(d, { handlers: { x, async put(c) { await c.exec('UPDATE k SET n=n+1 WHERE id=1'); await c.exec('INSERT INTO f VALUES(1,$1)', [Buffer.from('hi')]); } } });
  await rc.act('x', A1); await rc.act('put'); await undo(rc, { remove: [1] }); expect('f.b', [['hi']], await d.q("SELECT convert_from(b,'utf8') FROM f"));
});

test('INSERT … SELECT * after a column was added', { skip }, async () => {
  const d = await db('CREATE TABLE ord(id int PRIMARY KEY, n int); CREATE TABLE arch(id int PRIMARY KEY, n int); INSERT INTO ord VALUES(1,1),(2,2)'); const rc = await watch(d, { handlers: H });
  await rc.act('x', { sql: 'UPDATE ord SET n=100 WHERE id=1' }); await rc.act('x', { sql: 'INSERT INTO arch SELECT * FROM ord' }); await rc.migrate('ALTER TABLE ord ADD note text'); await undo(rc, { remove: [1] }); expect('arch', [[1, 1], [2, 2]], await d.q('SELECT * FROM arch ORDER BY 1'));
});

test('0.00001 and 1e-05 are one number', { skip }, async () => {
  const d = await db('CREATE TABLE r(id int PRIMARY KEY, v float8, w numeric); CREATE TABLE o(id int PRIMARY KEY, n int); INSERT INTO r VALUES(1,0.5,0.5)');
  const rc = await watch(d, { handlers: { x, async cnt(c, { col, v, id }) { const a = await c.one(`SELECT count(*) n FROM r WHERE ${col}=$1`, [v]); await c.exec('INSERT INTO o VALUES($1,$2)', [id, a.n]); } } });
  await rc.act('x', { sql: 'UPDATE r SET v=0.00001, w=0.0000001 WHERE id=1' }); await rc.act('cnt', { col: 'v', v: 0.00001, id: 1 }); await rc.act('cnt', { col: 'w', v: 0.0000001, id: 2 }); await undo(rc, { remove: [1] }); expect('counts', [[1, 0], [2, 0]], await d.q('SELECT * FROM o ORDER BY 1'));
});

test('a statement that failed inside a trigger depends on what the trigger read', { skip }, async () => {
  const d = await db(`CREATE TABLE lim(id int PRIMARY KEY, m int); INSERT INTO lim VALUES(1,100); CREATE TABLE o(id int PRIMARY KEY, n int);
   CREATE FUNCTION chk() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.n > (SELECT m FROM lim WHERE id=1) THEN RAISE EXCEPTION 'over limit'; END IF; RETURN NEW; END $$; CREATE TRIGGER chk BEFORE INSERT ON o FOR EACH ROW EXECUTE FUNCTION chk()`);
  const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'UPDATE lim SET m=5 WHERE id=1' }); await rc.act('x', { sql: 'INSERT INTO o VALUES(1,50)' }).catch(() => 0); await undo(rc, { remove: [1] }); expect('o', [[1, 50]], await d.q('SELECT * FROM o'));
});

test('two columns whose names differ only in case', { skip }, async () => {
  const d = await db('CREATE TABLE t("ID" int PRIMARY KEY, id int); INSERT INTO t VALUES(1,7); CREATE TABLE o(id int PRIMARY KEY, n int)'); const rc = await watch(d, { handlers: { x, async cnt(c) { const r = await c.one('SELECT count(*) n FROM t WHERE id=8'); await c.exec('INSERT INTO o VALUES(1,$1)', [r.n]); } } });
  await rc.act('x', { sql: 'UPDATE t SET id=8 WHERE "ID"=1' }); await rc.act('cnt'); await undo(rc, { remove: [1] }); expect('o', [[1, 0]], await d.q('SELECT * FROM o'));
});

test('a function created after Retcon started', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE o(id int PRIMARY KEY, n int)'); const rc = await watch(d, { handlers: { x, async t(c) { const r = await c.one('SELECT cur() r'); await c.exec('INSERT INTO o VALUES(1,$1)', [r.r]); } } });
  await rc.act('x', A1); await d.c.exec('CREATE FUNCTION cur() RETURNS int LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN (SELECT n FROM k WHERE id=1); END $$'); await rc.act('t'); await undo(rc, { remove: [1] }); expect('o', [[1, 1]], await d.q('SELECT * FROM o'));
});

test('a view that was replaced', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE a(id int PRIMARY KEY, n int); INSERT INTO a VALUES(1,0); CREATE VIEW v AS SELECT n FROM a; CREATE TABLE o(id int PRIMARY KEY, n int)'); const rc = await watch(d, { handlers: { x, async t(c, { id }) { const r = await c.one('SELECT n FROM v'); await c.exec('INSERT INTO o VALUES($1,$2)', [id, r.n]); } } });
  await rc.act('t', { id: 1 }); await d.c.exec('CREATE OR REPLACE VIEW v AS SELECT n FROM k'); await rc.act('x', A1); await rc.act('t', { id: 2 }); await undo(rc, { remove: [2] }); expect('o', [[1, 0], [2, 1]], await d.q('SELECT * FROM o ORDER BY 1'));
});

test('a function whose name needs quotes', { skip }, async () => {
  const d = await db(K + 'CREATE FUNCTION "nextNo"() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN (SELECT n FROM k WHERE id=1); END $$; CREATE TABLE inv(id int PRIMARY KEY, no int DEFAULT "nextNo"())'); const rc = await watch(d, { handlers: H });
  await rc.act('x', A1); await rc.act('x', { sql: 'INSERT INTO inv(id) VALUES(1)' }); await undo(rc, { remove: [1] }); expect('inv', [[1, 1]], await d.q('SELECT * FROM inv'));
});

test('a CHECK that calls a function that reads a table', { skip }, async () => {
  const d = await db(K + 'CREATE FUNCTION okk(int) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 >= (SELECT n FROM k WHERE id=1) $$; CREATE TABLE o(id int PRIMARY KEY, n int CHECK(okk(n)))'); const rc = await watch(d, { handlers: H });
  await rc.act('x', A1); await rc.act('x', { sql: 'INSERT INTO o VALUES(1,1)' }).catch(() => 0); await undo(rc, { remove: [1] }); expect('o', [[1, 1]], await d.q('SELECT * FROM o'));
});

test("an ordinary program's lastval() is left alone", { skip }, async () => {
  const d = await db('CREATE TABLE t(id serial PRIMARY KEY, v text); INSERT INTO t(v) SELECT i::text FROM generate_series(1,10) i'); await watch(d); await d.c.exec("INSERT INTO t(v) VALUES('new')"); expect("ordinary program's lastval()", [[11]], await d.q('SELECT lastval()'));
});

test('a default 30 days from now', { skip }, async () => {
  const d = await db(K + "CREATE TABLE tok(id int PRIMARY KEY, n int, made timestamptz DEFAULT now(), expires timestamptz DEFAULT now() + interval '30 days')"); const rc = await watch(d, { handlers: { x, async t(c) { const r = await c.one('SELECT n FROM k WHERE id=1'); await c.exec('INSERT INTO tok(id,n) VALUES(1,$1)', [r.n]); } } });
  await rc.act('x', A1); await rc.act('t'); const was = await d.q('SELECT made::text, expires::text FROM tok'); await sleep(1500); await undo(rc, { remove: [1] }); expect('made, expires', was, await d.q('SELECT made::text, expires::text FROM tok'));
});

test('a random default that also appears in the statement', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE roll(id int PRIMARY KEY, n int, dice int DEFAULT 1+floor(random()*2))'); const rc = await watch(d, { handlers: { x, async t(c) { const r = await c.one('SELECT n FROM k WHERE id=1'); for (let i = 1; i <= 16; i++) await c.exec('INSERT INTO roll(id,n) VALUES($1,$2)', [i, r.n]); } } });
  await rc.act('x', A1); await rc.act('t'); const s = async () => (await d.q("SELECT string_agg(dice::text,'' ORDER BY id) FROM roll"))[0][0], was = await s(); await undo(rc, { remove: [1] }); expect('dice', was, await s());
});

test('adding a boolean column is not an edit', { skip }, async () => {
  const d = await db('CREATE TABLE t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,1)'); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO t VALUES(2,2)' }); await rc.migrate('ALTER TABLE t ADD active boolean NOT NULL DEFAULT true');
  expect('history (nobody wrote anything outside)', ['x'], (await rc.history()).map((a) => a.name)); await undo(rc, { remove: [1] }); expect('open questions', [], (await rc.held()).map((h) => h.reason));
});

test('a database in another time zone', { skip }, async () => {
  const d = await db("CREATE TABLE t(id int PRIMARY KEY, at timestamptz); INSERT INTO t VALUES(1,'2026-01-01 00:00Z')", ["timezone='Asia/Kolkata'"]); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: "UPDATE t SET at='2026-06-06 00:00Z' WHERE id=1" });
  await d.c.exec('ALTER TABLE t ADD c int DEFAULT 0; UPDATE t SET c=5'); await undo(rc, { remove: [1] }); expect('at, c (the other program only set c)', [['2026-01-01 00:00:00', 5]], await d.q("SELECT at AT TIME ZONE 'UTC', c FROM t"));
});

test('a new partition with rows in it', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE ev(id int PRIMARY KEY) PARTITION BY RANGE(id); CREATE TABLE ev1 PARTITION OF ev FOR VALUES FROM (0) TO (10); CREATE TABLE o(id int PRIMARY KEY, n int, cnt int)');
  const rc = await watch(d, { handlers: { x, async t(c) { const k = await c.one('SELECT n FROM k WHERE id=1'), r = await c.one('SELECT count(*) n FROM ev'); await c.exec('INSERT INTO o VALUES(1,$1,$2)', [k.n, r.n]); } } });
  await rc.act('x', A1); await rc.act('t'); await d.c.exec('CREATE TABLE ev2 PARTITION OF ev FOR VALUES FROM (10) TO (20); INSERT INTO ev VALUES(11),(12)'); await undo(rc, { remove: [1] }); expect('o (events counted before the new partition existed)', [[1, 1, 0]], await d.q('SELECT * FROM o'));
});

test('losing a race for a key to another program', { skip }, async () => {
  const d = await db('CREATE TABLE s(id int PRIMARY KEY, w text); CREATE TABLE z(id int PRIMARY KEY)'); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO z VALUES(1)' });
  const o = await openPg(d.url); await o.exec("BEGIN; INSERT INTO s VALUES(1,'other')"); const a = rc.act('x', { sql: "INSERT INTO s VALUES(1,'mine')" }).catch((e) => e.message); await sleep(500); await o.exec('COMMIT'); await a; await o.close(); await rc.settleIn();
  expect('order in history', ['x', '@outside', 'x'], (await rc.history()).map((h) => h.name)); const p = await rc.plan({ amend: { 1: { sql: 'INSERT INTO z VALUES(1)' } } }, { brute: true }); expect('replaying the same history changes', [], p.entries.filter((e) => e.outcome !== 'stands').map((e) => [e.id, e.name, e.outcome]));
});

test('starting to watch does not get in the way of a program with a transaction open', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE a(id int PRIMARY KEY, n int); INSERT INTO a VALUES(1,0)'); const rc = await watch(d, { handlers: H }); const o = await openPg(d.url); await o.exec('BEGIN; UPDATE k SET n=5');
  const m = rc.migrate('CREATE TABLE zz(id int PRIMARY KEY)').catch((e) => e); await sleep(1500); expect('ordinary program', 'ok', await o.exec('UPDATE a SET n=5; COMMIT').then(() => 'ok', (e) => e.message)); await o.exec('ROLLBACK'); await m; await o.close();
});

test('an outside edit of a row with a generated column', { skip }, async () => {
  const d = await db('CREATE TABLE i(id int PRIMARY KEY, price int, qty int, total int GENERATED ALWAYS AS (price*qty) STORED); INSERT INTO i(id,price,qty) VALUES(1,10,2)'); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'UPDATE i SET price=100 WHERE id=1' }); await d.c.exec('UPDATE i SET qty=3 WHERE id=1');
  const p = await rc.plan({ remove: [1] }); expect('preview total', 30, p.rows[0].after.total); expect('question', 'adjusted', p.entries[1].outcome); await p.apply(); expect('last logged image', ['1', '10', '3', '30'], (await rc.history()).at(-1).changes[0][3]);
});

test('an outside row whose unique value is taken again is a question', { skip }, async () => {
  const d = await db("CREATE TABLE s(id int PRIMARY KEY, who text UNIQUE); INSERT INTO s VALUES(1,'x')"); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'DELETE FROM s WHERE id=1' }); await d.c.exec("INSERT INTO s VALUES(2,'x')"); expect('plan', ['removed', 'held'], (await rc.plan({ remove: [1] })).entries.map((e) => e.outcome));
});

test('a foreign key to a partitioned table', { skip }, async () => {
  const d = await db('CREATE TABLE p(id int PRIMARY KEY) PARTITION BY RANGE(id); CREATE TABLE p1 PARTITION OF p FOR VALUES FROM (0) TO (10); CREATE TABLE p2 PARTITION OF p FOR VALUES FROM (10) TO (20); INSERT INTO p VALUES(1),(11); CREATE TABLE c(id int PRIMARY KEY, p int REFERENCES p); INSERT INTO c VALUES(1,1)'); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'DELETE FROM c WHERE id=1' }); await undo(rc, { remove: [1] });
});

test('a sequence in another schema', { skip }, async () => {
  const d = await db('', ['search_path=app,lib']); await d.c.exec("CREATE SCHEMA app; CREATE SCHEMA lib; SET search_path=app,lib; CREATE SEQUENCE lib.ids; CREATE TABLE a(id bigint PRIMARY KEY DEFAULT nextval('ids'), v text)"); const rc = await watch(d, { handlers: H }); expect('act', 'ok', await rc.act('x', { sql: "INSERT INTO a(v) VALUES('x')" }).then(() => 'ok', (e) => e.message));
});

test('a key changed from outside', { skip }, async () => {
  const d = await db('CREATE TABLE t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,1)'); const rc = await watch(d, { handlers: H }); await rc.act('x', { sql: 'UPDATE t SET n=5 WHERE id=1' }); await d.c.exec('UPDATE t SET id=2'); const p = await rc.plan({ remove: [1] }); await p.apply(); expect('t (the other program only set id)', [[2, 1]], await d.q('SELECT * FROM t'));
});

test('a Date as a parameter', { skip }, async () => {
  const d = await db(K + 'CREATE TABLE t(id int PRIMARY KEY, at timestamp); INSERT INTO t VALUES(1)'); const rc = await watch(d, { handlers: { x, async t(c) { await c.exec('UPDATE k SET n=n+1 WHERE id=1'); await c.exec('UPDATE t SET at=$1 WHERE id=1', [new Date('2026-01-01T12:00:00Z')]); } } }); await rc.act('x', A1); await rc.act('t'); const was = await d.q('SELECT at::text FROM t'); await undo(rc, { remove: [1] }); expect('t.at', was, await d.q('SELECT at::text FROM t'));
});

test('a trigger function that was rewritten ends the stretch', { skip }, async () => {
  const f = (k) => `CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.fee = NEW.n * ${k}; RETURN NEW; END $$`; const d = await db(K + `CREATE TABLE o(id int PRIMARY KEY, n int, fee int); ${f(10)}; CREATE TRIGGER f BEFORE INSERT ON o FOR EACH ROW EXECUTE FUNCTION f()`);
  const rc = await watch(d, { handlers: { x, async t(c) { const r = await c.one('SELECT n FROM k WHERE id=1'); await c.exec('INSERT INTO o VALUES(1,$1)', [r.n]); } } }); await rc.act('x', A1); await rc.act('t'); await rc.migrate(f(1000)); await assert.rejects(undo(rc, { remove: [1] }), /older than the last schema change/);
});

test('an app trigger whose name sorts before ours', { skip }, async () => {
  const d = await db(K + `CREATE TABLE o(id serial PRIMARY KEY, n int, code text); CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.code = 'INV-'||NEW.id; RETURN NEW; END $$; CREATE TRIGGER "SetCode" BEFORE INSERT ON o FOR EACH ROW EXECUTE FUNCTION f()`);
  const rc = await watch(d, { handlers: { x, async t(c) { const r = await c.one('SELECT n FROM k WHERE id=1'); await c.exec('INSERT INTO o(n) VALUES($1)', [r.n]); } } }); await rc.act('x', A1); await rc.act('t'); await undo(rc, { remove: [1] }); expect('o', [[1, 1, 'INV-1']], await d.q('SELECT * FROM o'));
});

test('SKIP LOCKED is refused', { skip }, async () => {
  const d = await db('CREATE TABLE jobs(id int PRIMARY KEY, who text); INSERT INTO jobs VALUES(1)'), rc = await watch(d, { handlers: H });
  await assert.rejects(rc.act('x', { sql: 'SELECT id FROM jobs LIMIT 1 FOR UPDATE SKIP LOCKED' }), /SKIP LOCKED/);
});
