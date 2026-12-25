// The second round of cases that once came back wrong on PostgreSQL. Needs PG_URL, like pg.test.js.
import { test, after as atTheEnd } from 'node:test';
import assert from 'node:assert/strict';
import { open, openPg } from '../src/index.js';

const URL_ = process.env.PG_URL, skip = URL_ ? false : 'set PG_URL to run', made = [], open_ = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A new database, optionally with settings. */
async function db(schema = '', settings = []) {
  const a = await openPg(URL_), name = `retcon_found2_${process.pid}_${made.length}`, u = new URL(URL_);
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
const undo = async (rc, change) => { try { await (await rc.plan(change)).apply(); return 'applied'; } catch (e) { return 'refused: ' + e.message; } };
const expect = (what, want, got) => assert.deepEqual(got, want, what);
const H = { x }, K = 'CREATE TABLE k(id int PRIMARY KEY, n int); INSERT INTO k VALUES(1,1);', A1 = { sql: 'UPDATE k SET n=2 WHERE id=1' };
atTheEnd(async () => {
  if (!made.length) return;
  for (const c of open_) await c.close().catch(() => {});
  const a = await openPg(URL_);
  for (const n of made) await a.exec(`DROP DATABASE ${n} WITH (FORCE)`);
  await a.close();
});

/** reads k, then writes it with this statement */
const T = (sql) => ({ x, async t(c) { const r = await c.one('SELECT n FROM k WHERE id=1'); await c.exec(sql, [r.n]); } });
/** action 1 changes k, action 2 reads it and writes; `ddl` afterwards; take action 1 out */
const after = async (schema, ins, ddl, sel, want) => { const d = await db(K + schema), rc = await open(d.url, { handlers: T(ins) }); await rc.act('x', A1); await rc.act('t').catch(() => 0); const was = await d.q(sel); if (ddl) await rc.migrate(ddl); else await sleep(1100); const u = await undo(rc, { remove: [1] }); if (/can no longer be repaired/.test(u)) return rc.close(); expect(`${sel}   (repair ${u})`, want ?? was, await d.q(sel)); await rc.close(); };
/** hold the repair for 300 ms right after it wrote its rows, and let another program act then */
const meanwhile = async (d, rc, sql, change) => { const o = await openPg(d.url), w = rc.world, f = w.force; let res = null; w.force = async function (c, ...a) { const r = await f.call(this, c, ...a); if (c.length && !res) { res = o.all(sql).then((z) => 'rows ' + z.n, (e) => e.message); await sleep(300); } return r; }; const a = await undo(rc, change), r = await res; await o.close(); return [a, r]; };
const trig = (body, on, f = 'f') => `CREATE FUNCTION ${f}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$; CREATE TRIGGER ${on} FOR EACH ROW EXECUTE FUNCTION ${f}();`;
const cases = {
  async 'an answer covers what was done in the same breath'() {
    const d = await db("CREATE TABLE dog(name text PRIMARY KEY, kg int); INSERT INTO dog VALUES('Juno',4)"), rc = await open(d.url), p = await rc.session({ actor: 'Planner', session: 'p' }), asked = [];
    await p.look('SELECT * FROM dog'); for (const to of ['Bo', 'Cy', 'Di']) await p.send('message', { to, text: '4 kg' });
    await (await rc.plan({ insert: [{ before: 1, name: '@do', input: { sql: 'UPDATE dog SET kg=42', params: [] }, actor: 'Intake' }] }, { rethink: (b) => {
      asked.push(b.decision.action);
      const verdict = { verdict: 'replace', input: { text: '42 kg' } };
      return { ...verdict, later: Object.fromEntries((b.later ?? []).map((s) => [s.id, verdict])) };
    } })).apply();
    expect('questions', [2], asked);
    expect('messages', ['42 kg', '42 kg', '42 kg'], (await rc.db('SELECT want FROM _retcon_effects ORDER BY action')).map(([w]) => JSON.parse(w).text));
  },
  async 'two transactions of another program are two actions, in the order in which they finished'() {
    const d = await db('CREATE TABLE t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,0),(2,0)'), rc = await open(d.url, { handlers: H }), o = await openPg(d.url);
    await rc.act('x', { sql: 'SELECT 1' });
    await o.exec('BEGIN; UPDATE t SET n=1 WHERE id=1'); await d.c.exec('UPDATE t SET n=2 WHERE id=2'); await o.exec('UPDATE t SET n=n+1 WHERE id=2; COMMIT'); await o.close();
    await rc.catchUp(); expect('what each did', [[['2', '2']], [['1', '1'], ['2', '3']]], (await rc.history()).slice(1).map((a) => a.changes.map((c) => [c[1], c[3][1]]))); await rc.close();
  },
  async 'a value that another program wrote is corrected by name'() {
    const d = await db("CREATE TABLE t(id int PRIMARY KEY, n int, w text); INSERT INTO t VALUES(1,0,'a')"), rc = await open(d.url, { handlers: H });
    await d.c.exec("UPDATE t SET n=400, w='b'"); await rc.catchUp(); await undo(rc, { amend: { 1: await rc.correct(1, { n: 40 }) } }); expect('t', [[1, 40, 'b']], await d.q('SELECT * FROM t')); await rc.close();
  },
  async lost_write() { const d = await db('CREATE TABLE acct(id int PRIMARY KEY, n int, theirs int DEFAULT 0); INSERT INTO acct VALUES(1,0)'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'UPDATE acct SET n=n+1' });
    expect('repair, other UPDATE', ['applied', 'rows 1'], await meanwhile(d, rc, 'UPDATE acct SET theirs=theirs+1 WHERE id=1', { remove: [1] })); expect('acct', [[1, 0, 1]], await d.q('SELECT * FROM acct')); },
  async spurious_fk_error() { const d = await db('CREATE TABLE p(id int PRIMARY KEY, n int); INSERT INTO p VALUES(1,0); CREATE TABLE c(id int PRIMARY KEY, p int REFERENCES p)'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'UPDATE p SET n=n+1' });
    expect('repair, other INSERT of a child of row 1', ['applied', 'rows 1'], await meanwhile(d, rc, 'INSERT INTO c VALUES(1,1)', { remove: [1] })); },
  async child_moved() { const d = await db('CREATE TABLE p(id int PRIMARY KEY); INSERT INTO p VALUES(2); CREATE TABLE c(id int PRIMARY KEY, p int REFERENCES p); INSERT INTO c VALUES(1,2)'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO p VALUES(1)' });
    const o = await openPg(d.url); await o.exec('BEGIN; UPDATE c SET p=1 WHERE id=1'); const a = undo(rc, { remove: [1] }); await sleep(800); await o.exec('COMMIT'); expect('rows of c pointing at nothing (' + await a + ')', [], await d.q('SELECT c.* FROM c LEFT JOIN p ON p.id=c.p WHERE p.id IS NULL')); },
  async busy_duplicate() { const d = await db("CREATE TABLE ev(id bigserial PRIMARY KEY, v int); CREATE TABLE tag(name text PRIMARY KEY); INSERT INTO tag VALUES('x')"), rc = await open(d.url, { handlers: { async tag(c) { try { await c.exec("INSERT INTO tag VALUES('x')"); return 'new'; } catch { return 'was there'; } } } });
    let stop = false; const o = [1, 2, 3].map(async () => { const c = await openPg(d.url); while (!stop) await c.exec('INSERT INTO ev(v) VALUES(1)'); await c.close(); }); await sleep(100); const t = Date.now(), r = await rc.act('tag').catch((e) => e.message); stop = true; await Promise.all(o); expect('answer, in history, within 2 s', ['was there', 1, true], [r, (await rc.history()).filter((h) => h.name === 'tag').length, Date.now() - t < 2000]); console.log('     took', Date.now() - t, 'ms'); },
  async failed_at_the_end() { const d = await db('CREATE TABLE p(id int PRIMARY KEY); INSERT INTO p VALUES(1); CREATE TABLE c(id int PRIMARY KEY, p int REFERENCES p DEFERRABLE INITIALLY DEFERRED)'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'DELETE FROM p' }); await rc.act('x', { sql: 'INSERT INTO c VALUES(1,1)' }).catch(() => 0); await undo(rc, { remove: [1] }); expect('c', [[1, 1]], await d.q('SELECT * FROM c')); },
  async deferred_trigger_reads() { const d = await db(K + 'CREATE TABLE a(id int PRIMARY KEY); CREATE TABLE audit(id int PRIMARY KEY, n int); CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO audit SELECT NEW.id, n FROM k; RETURN NULL; END $$; CREATE CONSTRAINT TRIGGER f AFTER INSERT ON a DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION f()'), rc = await open(d.url, { handlers: H }); await rc.act('x', A1); await rc.act('x', { sql: 'INSERT INTO a VALUES(1)' }); await undo(rc, { remove: [1] }); expect('audit', [[1, 1]], await d.q('SELECT * FROM audit')); },
  after_trigger_named_before_ours: async () => { const d = await db('CREATE TABLE o(id int PRIMARY KEY, n int, tot int); INSERT INTO o VALUES(1,1,10); ' + trig('UPDATE o SET tot=n*10 WHERE id=NEW.id; RETURN NULL;', '"Total" AFTER UPDATE OF n ON o')), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'UPDATE o SET n=2' }); expect('changes on record', [['o', '1', ['1', '1', '10'], ['1', '2', '20']]], (await rc.action(1)).changes); await undo(rc, { remove: [1] }); expect('o', [[1, 1, 10]], await d.q('SELECT * FROM o')); },
  set_not_null: () => after('CREATE TABLE o(id int PRIMARY KEY, n int, st text);', 'INSERT INTO o(id,n) VALUES(1,$1)', "UPDATE o SET st='z'; ALTER TABLE o ALTER st SET NOT NULL", 'SELECT * FROM o', [[1, 1, 'z']]),
  new_check: () => after('CREATE TABLE o(id int PRIMARY KEY, n int);', 'INSERT INTO o(id,n) VALUES(1,$1+10)', 'UPDATE o SET n=50; ALTER TABLE o ADD CHECK(n>=20)', 'SELECT * FROM o', [[1, 50]]),
  new_default: () => after("CREATE TABLE o(id int PRIMARY KEY, n int, st text DEFAULT 'new');", 'INSERT INTO o(id,n) VALUES(1,$1)', "ALTER TABLE o ALTER st SET DEFAULT 'open'", 'SELECT st FROM o'),
  replaced_trigger: () => after('CREATE TABLE o(id int PRIMARY KEY, n int, fee int);' + trig('NEW.fee = TG_ARGV[0]::int; RETURN NEW;', 'f BEFORE INSERT ON o').replace(/f\(\);$/, 'f(10);'), 'INSERT INTO o VALUES(1,$1)', 'CREATE OR REPLACE TRIGGER f BEFORE INSERT ON o FOR EACH ROW EXECUTE FUNCTION f(99)', 'SELECT fee FROM o'),
  disabled_trigger: () => after('CREATE TABLE o(id int PRIMARY KEY, n int, fee int);' + trig('NEW.fee = 10; RETURN NEW;', 'f BEFORE INSERT ON o'), 'INSERT INTO o VALUES(1,$1)', 'ALTER TABLE o DISABLE TRIGGER f', 'SELECT fee FROM o'),
  detached_partition: () => after('CREATE TABLE ev(id int PRIMARY KEY) PARTITION BY RANGE(id); CREATE TABLE ev1 PARTITION OF ev FOR VALUES FROM (0) TO (10); CREATE TABLE ev2 PARTITION OF ev FOR VALUES FROM (10) TO (20); INSERT INTO ev VALUES(1),(11); CREATE TABLE o(id int PRIMARY KEY, n int, cnt int);', 'INSERT INTO o SELECT 1, $1::int, count(*) FROM ev', 'ALTER TABLE ev DETACH PARTITION ev1', 'SELECT cnt FROM o'),
  attached_partition: () => after('CREATE TABLE ev(id int PRIMARY KEY) PARTITION BY RANGE(id); CREATE TABLE ev1 PARTITION OF ev FOR VALUES FROM (0) TO (10); CREATE TABLE ev2(id int PRIMARY KEY); INSERT INTO ev VALUES(1); INSERT INTO ev2 VALUES(11); CREATE TABLE o(id int PRIMARY KEY, n int, cnt int);', 'INSERT INTO o SELECT 1, $1::int, count(*) FROM ev', 'ALTER TABLE ev ATTACH PARTITION ev2 FOR VALUES FROM (10) TO (20)', 'SELECT cnt FROM o'),
  prisma_timestamp3: () => after('CREATE TABLE o(id int PRIMARY KEY, n int, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);', 'INSERT INTO o(id,n) VALUES(1,$1)', null, 'SELECT "createdAt"::text FROM o'),
  updated_at_0: () => after("CREATE TABLE o(id int PRIMARY KEY, n int, at timestamptz(0)); INSERT INTO o VALUES(1,0,'2020-01-01');" + trig('NEW.at = now(); RETURN NEW;', 'f BEFORE UPDATE ON o'), 'UPDATE o SET n=$1', null, 'SELECT at::text FROM o'),
  time_default: () => after('CREATE TABLE o(id int PRIMARY KEY, n int, at time DEFAULT now());', 'INSERT INTO o(id,n) VALUES(1,$1)', null, 'SELECT at::text FROM o'),
  nanoid_default: () => after('CREATE FUNCTION nanoid() RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT md5(random()::text) $$; CREATE TABLE o(id text PRIMARY KEY DEFAULT nanoid(), n int);', 'INSERT INTO o(n) VALUES($1)', null, 'SELECT id FROM o'),
  pgcrypto_default: () => after("CREATE EXTENSION pgcrypto; CREATE TABLE o(id int PRIMARY KEY, n int, tok text DEFAULT encode(gen_random_bytes(8),'hex'));", 'INSERT INTO o(id,n) VALUES(1,$1)', null, 'SELECT tok FROM o'),
  domain_default: () => after('CREATE DOMAIN uid AS uuid DEFAULT gen_random_uuid(); CREATE TABLE o(id uid PRIMARY KEY, n int);', 'INSERT INTO o(n) VALUES($1)', null, 'SELECT id FROM o'),
  async deadlock_plan() { const d = await db('CREATE TABLE a(id int PRIMARY KEY, n int); CREATE TABLE b(id int PRIMARY KEY, n int); INSERT INTO a VALUES(1,0); INSERT INTO b VALUES(1,0)'), rc = await open(d.url, { handlers: { async both(c) { await c.exec('UPDATE b SET n=1'); await c.exec('UPDATE a SET n=1'); } } }); await rc.act('both');
    const o = await openPg(d.url); await o.exec('BEGIN; UPDATE a SET n=n+10'); const a = undo(rc, { remove: [1] }); await sleep(2000); expect('the other program', 'ok', await o.exec('UPDATE b SET n=n+10; COMMIT').then(() => 'ok', (e) => e.message)); await a; },
  async deadlock_act() { const d = await db('CREATE TABLE a(id int PRIMARY KEY, n int); CREATE TABLE b(id int PRIMARY KEY, n int); INSERT INTO a VALUES(1,0); INSERT INTO b VALUES(1,0)'), rc = await open(d.url, { handlers: { async both(c) { await c.exec('UPDATE b SET n=1'); await c.exec('UPDATE a SET n=1'); } } });
    const o = await openPg(d.url); await o.exec('BEGIN; UPDATE a SET n=n+10'); const a = rc.act('both').catch(() => 0); await sleep(1600); expect('the other program', 'ok', await o.exec('UPDATE b SET n=n+10; COMMIT').then(() => 'ok', async (e) => { await o.exec('ROLLBACK'); return e.message; })); await a; },
  async same_constraint_name() { const d = await db('CREATE TABLE u(id int PRIMARY KEY); INSERT INTO u VALUES(1); CREATE TABLE a(id int PRIMARY KEY, u int CONSTRAINT fk_u REFERENCES u DEFERRABLE INITIALLY DEFERRED); CREATE TABLE b(id int PRIMARY KEY, u int CONSTRAINT fk_u REFERENCES u)'), rc = await open(d.url, { handlers: H }); expect('any action', 'ok', await rc.act('x', { sql: 'INSERT INTO b VALUES(1,1)' }).then(() => 'ok', (e) => e.message)); },
  async many_known_broken() { const d = await db('CREATE TABLE p(id int PRIMARY KEY); CREATE TABLE c(id int PRIMARY KEY, p int); INSERT INTO c SELECT i, 1000+i FROM generate_series(1,25) i; ALTER TABLE c ADD FOREIGN KEY(p) REFERENCES p NOT VALID'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'INSERT INTO p VALUES(3)' }); await d.c.exec('INSERT INTO c VALUES(100,3)'); const u = await undo(rc, { remove: [1] }); expect('new row pointing at nothing (repair ' + u + ')', [], await d.q('SELECT * FROM c WHERE id=100 AND NOT EXISTS(SELECT 1 FROM p WHERE p.id=c.p)')); },
  async key_changed_twice() { const d = await db('CREATE TABLE t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,1)'), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'UPDATE t SET n=5' }); await d.c.exec('UPDATE t SET id=2'); await d.c.exec('UPDATE t SET id=3'); await undo(rc, { remove: [1] }); expect('t (the other program only set id)', [[3, 1]], await d.q('SELECT * FROM t')); },
  async unique_race_in_apply() { const d = await db("CREATE TABLE s(id int PRIMARY KEY, w text UNIQUE); INSERT INTO s VALUES(1,'x')"), rc = await open(d.url, { handlers: H }); await rc.act('x', { sql: 'DELETE FROM s' }); const o = await openPg(d.url); await o.exec("BEGIN; INSERT INTO s VALUES(2,'x')"); const a = undo(rc, { remove: [1] }); await sleep(800); await o.exec('COMMIT'); expect('repair (a second try works, with a question)', 'applied', await a); },
};
for (const [name, fn] of Object.entries(cases)) test('Postgres: ' + name.replaceAll('_', ' '), { skip }, fn);
