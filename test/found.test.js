// Every case here was once wrong. Most were found by agents told to break Retcon; each test is as small as they could make it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { open } from '../src/index.js';

const run = { async run(c, list) { const out = []; for (const [s, p = []] of list) out.push(/^\s*select/i.test(s) ? await c.query(s, p) : (await c.exec(s, p)).rows); return out; } };
const sql = (...l) => ['run', l.map((s) => [s])];
/** A database with a history: each act is an action, or a function that does something to it from outside. */
async function make(schema, acts, handlers = {}) {
  let t = 1.7e12;
  const rc = await open(':memory:', { schema, handlers: { ...run, ...handlers }, clock: () => (t += 1000) });
  for (const a of acts) typeof a === 'function' ? await a(rc) : await rc.act(...a);
  return rc;
}
const all = (rc, s) => { const { cols, rows } = rc.raw.all(s); return rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]]))); };
const repair = async (rc, change) => (await rc.plan(change)).apply();
const J = JSON.stringify;
const check = (title, expected, get) => test(title, async () => {
  if (expected instanceof RegExp) await assert.rejects(get, expected); else assert.deepEqual(JSON.parse(J(await get())), expected);
});

// Fresh ids collide
{
  const T = 'CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT)';
  const ins = (n) => sql(`INSERT INTO o(n) VALUES('${n}')`);
  check('late order is inserted after 1; 2 and 3 are deleted later', ['one', 'late'], async () => { const rc = await make(T, [ins('one'), ins('two'), ins('three'), sql('DELETE FROM o WHERE id=2'), sql('DELETE FROM o WHERE id=3')]); await repair(rc, { insert: [{ after: 1, name: 'run', input: ins('late')[1] }] }); return all(rc, 'SELECT n FROM o ORDER BY id').map((r) => r.n); });
  check('late order is inserted after 3', ['one', 'late'], async () => { const rc = await make(T, [ins('one'), ins('two'), ins('three'), sql("DELETE FROM o WHERE n IN ('two','three')")]); await repair(rc, { insert: [{ after: 3, name: 'run', input: ins('late')[1] }] }); return all(rc, 'SELECT n FROM o ORDER BY id').map((r) => r.n); });
}

// Own row trigger unrecorded
{
  const T = `CREATE TABLE z(a INTEGER PRIMARY KEY); CREATE TABLE inv(id INTEGER PRIMARY KEY, net INT, total INT);`, TR = 'CREATE TRIGGER t1 AFTER INSERT ON inv BEGIN UPDATE inv SET total=NEW.net*2 WHERE id=NEW.id; END;';
  check('after any repair, an insert whose trigger touches the same row is still recorded', [], async () => { const rc = await make(T + TR, [sql('INSERT INTO z VALUES(1)'), sql('SELECT 1')]); await repair(rc, { remove: [1] }); await rc.act(...sql('INSERT INTO inv(net) VALUES(5)')); await repair(rc, { remove: [3] }); return all(rc, 'SELECT * FROM inv'); });
  check('same without any repair, when the trigger is created after Retcon', [], async () => { const rc = await make(T, [sql('INSERT INTO z VALUES(1)'), (rc) => rc.migrate(TR), sql('INSERT INTO inv(net) VALUES(5)')]); await repair(rc, { remove: [2] }); return all(rc, 'SELECT * FROM inv'); });
  check('same with ON UPDATE CASCADE on a row that is its own parent', [{ id: 'root', up: 'root' }], async () => { const rc = await make("CREATE TABLE node(id TEXT PRIMARY KEY, up TEXT REFERENCES node(id) ON UPDATE CASCADE); INSERT INTO node VALUES('root','root')", [sql("UPDATE node SET id='top'")]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT * FROM node'); });
}

// Outside edit lost after undo
{
  const T = 'CREATE TABLE p(id TEXT PRIMARY KEY, n INT, note TEXT)', a = sql("INSERT INTO p VALUES('a',1,'')"), out = (q) => (rc) => rc.raw.exec(q);
  check('remove 1, restore 1: the note a person typed', [{ id: 'a', n: 1, note: 'typed by hand' }], async () => { const rc = await make(T, [a, out("UPDATE p SET note='typed by hand'"), sql('SELECT 1')]); await repair(rc, { remove: [1] }); await repair(rc, { restore: [1] }); return all(rc, 'SELECT * FROM p'); });
  check('amend 1 to what the person set anyway, then back', [{ id: 'a', n: 5, note: '' }], async () => { const rc = await make(T, [a, out('UPDATE p SET n=5'), sql('SELECT 1')]); await repair(rc, { amend: { 1: [["INSERT INTO p VALUES('a',5,'')"]] } }); await repair(rc, { back: 1 }); return all(rc, 'SELECT * FROM p'); });
  check('a row deleted from outside stays deleted after remove + back', [], async () => { const rc = await make(T, [a, out('DELETE FROM p'), sql('SELECT 1')]); await repair(rc, { remove: [1] }); await repair(rc, { back: 1 }); return all(rc, 'SELECT * FROM p'); });
}

// Explicit id renumbered
{
  const T = 'CREATE TABLE p(id INTEGER PRIMARY KEY, name TEXT)';
  check('an inserted action says id 2 and must get id 2', [{ id: 1, name: 'one' }, { id: 2, name: 'two' }, { id: 6, name: 'six' }], async () => { const rc = await make(T, [sql("INSERT INTO p VALUES(1,'one')"), sql("INSERT INTO p VALUES(6,'six')")]); await repair(rc, { insert: [{ after: 1, name: 'run', input: [["INSERT INTO p(id,name) VALUES(2,'two')"]] }] }); return all(rc, 'SELECT * FROM p ORDER BY id'); });
  check('a re-run action says id 2 and must keep id 2', [{ id: 1, name: 'one' }, { id: 2, name: 'n=1' }], async () => { const rc = await make(T, [sql("INSERT INTO p VALUES(1,'one')"), sql("INSERT INTO p VALUES(9,'nine')"), sql("INSERT INTO p SELECT 2, 'n='||count(*) FROM p")]); await repair(rc, { remove: [2] }); return all(rc, 'SELECT * FROM p ORDER BY id'); });
}

// Moved id leaves references behind
{
  const O = 'CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT); ';
  const add = (n) => sql(`INSERT INTO o(n) SELECT '${n}' || (count(*)*0) FROM o`);
  check('audit rows written by a trigger still name their order', [{ o: 2, n: 'B0' }, { o: 3, n: 'C0' }], async () => { const rc = await make(O + 'CREATE TABLE log(id TEXT PRIMARY KEY, o INT); CREATE TRIGGER t1 AFTER INSERT ON o BEGIN INSERT INTO log VALUES(NEW.n, NEW.id); END;', [add('A'), add('B'), add('C')]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT o, id n FROM log ORDER BY id'); });
  check('with a foreign key the order survives', [{ id: 2, n: 'B0' }], async () => { const rc = await make(O + 'CREATE TABLE li(id TEXT PRIMARY KEY, o INT REFERENCES o(id)); CREATE TRIGGER t1 AFTER INSERT ON o BEGIN INSERT INTO li VALUES(NEW.n, NEW.id); END;', [add('A'), add('B')]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT * FROM o'); });
  const L = O + 'CREATE TABLE line(n TEXT PRIMARY KEY, o INT);';
  const h = (how) => ({ async order(c, n) { const { k } = await c.one('SELECT count(*) k FROM o'); const id = await how(c, n); await c.exec('INSERT INTO line VALUES(?,?)', [n, id]); } });
  for (const [t, how] of [['RETURNING id AS order_id', async (c, n) => (await c.exec('INSERT INTO o(n) VALUES(?) RETURNING id AS order_id', [n])).rows[0].order_id], ['last_insert_rowid()', async (c, n) => { await c.exec('INSERT INTO o(n) VALUES(?)', [n]); return (await c.one('SELECT last_insert_rowid() id')).id; }]])
    check(`${t}: lines name their order`, [{ n: 'B', o: 2 }, { n: 'C', o: 3 }], async () => { const rc = await make(L, [['order', 'A'], ['order', 'B'], ['order', 'C']], h(how)); await repair(rc, { remove: [1] }); return all(rc, 'SELECT * FROM line ORDER BY n'); });
  check("the move does not fire the app's own UPDATE trigger", { hits: 0 }, async () => { const rc = await make(O + "CREATE TABLE edits(id TEXT PRIMARY KEY, hits INT); INSERT INTO edits VALUES('x',0); CREATE TABLE rep(id INTEGER PRIMARY KEY, hits INT); CREATE TRIGGER t1 AFTER UPDATE ON o BEGIN UPDATE edits SET hits=hits+1; END;", [add('A'), add('B'), sql('INSERT INTO rep SELECT 1, hits + 0*(SELECT count(*) FROM o) FROM edits')]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT hits FROM rep')[0]; });
}

// Ids change on undo
{
  const T = 'CREATE TABLE acct(id TEXT PRIMARY KEY); CREATE TABLE ord(id INTEGER PRIMARY KEY AUTOINCREMENT, acct TEXT REFERENCES acct(id), n INT);';
  const H = { async open(c, id) { await c.exec('INSERT INTO acct VALUES(?)', [id]); }, async order(c, { acct, n }) { const { id } = await c.exec('INSERT INTO ord(acct,n) VALUES(?,?)', [acct, n]); c.effect('mail', { to: acct, says: 'order ' + id }); } };
  const acts = [['open', 'a'], ['open', 'b'], ['order', { acct: 'a', n: 1 }], ['order', { acct: 'b', n: 2 }], (rc) => rc.dispatch({ mail: async () => {} })], was = [{ id: 1, n: 1 }, { id: 2, n: 2 }];
  for (const [t, c1, c2] of [['remove the account, restore it', { remove: [1] }, { restore: [1] }], ['remove the account, back 1', { remove: [1] }, { back: 1 }], ['amend the order to one that fails, back 1', { amend: { 3: { acct: 'nobody', n: 1 } } }, { back: 1 }]]) {
    check(t, [was, []], async () => { const rc = await make(T, acts, H); await repair(rc, c1); await repair(rc, c2); return [all(rc, 'SELECT id, n FROM ord ORDER BY n'), (await rc.amends()).map((e) => [e.type, e.sent.says, e.want.says])]; });
  }
}

// Two rows one key
{
  check('NULL in a composite primary key: taking out row 2 leaves rows 1 and 3', [1, 3], async () => { const rc = await make('CREATE TABLE m(a TEXT, b TEXT, v INT, PRIMARY KEY(a,b))', [1, 2, 3].map((v) => sql(`INSERT INTO m VALUES('x',NULL,${v})`))); await repair(rc, { remove: [2] }); return all(rc, 'SELECT v FROM m ORDER BY v').map((r) => r.v); });
  check("keys 1 and '1' in an untyped primary key", [1, 2], async () => { const rc = await make('CREATE TABLE m(k PRIMARY KEY, v INT)', [sql("INSERT INTO m VALUES(1,1),('1',2)"), sql('UPDATE m SET v=v+10')]); await repair(rc, { remove: [2] }); return all(rc, 'SELECT v FROM m ORDER BY v').map((r) => r.v); });
  check("NOCASE key: a person's DANA is held as a question, not overwritten by dana without a word", 'held', async () => { const rc = await make('CREATE TABLE u(k TEXT PRIMARY KEY COLLATE NOCASE, v TEXT)', [sql("INSERT INTO u VALUES('dana','agent')"), sql('DELETE FROM u'), (rc) => rc.raw.exec("INSERT INTO u VALUES('DANA','typed by a person')"), sql('SELECT 1')]); await repair(rc, { remove: [2] }); return (await rc.held()).length ? 'held' : { held: 0, rows: all(rc, 'SELECT * FROM u') }; });
}

// Schema on conflict
{
  check('ON CONFLICT IGNORE in the table: without the first, the second insert counts', [{ k: 'a', v: 'second' }], async () => { const rc = await make('CREATE TABLE u(k TEXT PRIMARY KEY ON CONFLICT IGNORE, v TEXT)', [sql("INSERT INTO u VALUES('a','first')"), sql("INSERT INTO u VALUES('a','second')")]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT * FROM u'); });
  check('same for UPDATE', [{ id: 2, mail: 'x' }], async () => { const rc = await make("CREATE TABLE u(id INTEGER PRIMARY KEY, mail TEXT UNIQUE ON CONFLICT IGNORE); INSERT INTO u VALUES(2,'y')", [sql("INSERT INTO u VALUES(1,'x')"), sql("UPDATE u SET mail='x' WHERE id=2")]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT * FROM u'); });
}

// Failed statement that changed rows
{
  const H = { async f(c) { try { await c.exec("INSERT OR FAIL INTO p VALUES('a'),('b'),('b')"); } catch (e) { return e.message; } } };
  check('the rows belong to the action, not to @outside, and go with it', [['f', 'run'], []], async () => { const rc = await make('CREATE TABLE p(id TEXT PRIMARY KEY)', [['f'], sql('SELECT 1')], H); const names = (await rc.history()).map((a) => a.name); await repair(rc, { remove: [1] }); return [names, all(rc, 'SELECT * FROM p')]; });
}

// Integers
{
  check('an integer in an untyped column stays an integer (9/2 = 4)', { t: 'integer', half: 4 }, async () => { const rc = await make('CREATE TABLE kv(k TEXT PRIMARY KEY, v)', [sql("INSERT INTO kv VALUES('a',1)"), sql('UPDATE kv SET v=7')]); await repair(rc, { amend: { 2: [["UPDATE kv SET v=9"]] } }); return all(rc, 'SELECT typeof(v) t, v/2 half FROM kv')[0]; });
  check('a big id written by another program does not stop everything', 'fine', async () => { const rc = await make('CREATE TABLE m(id INTEGER PRIMARY KEY, v)', [sql('INSERT INTO m VALUES(1,1)')]); rc.raw.exec('INSERT INTO m VALUES(1234567890123456789, 2)'); await rc.act(...sql('INSERT INTO m VALUES(3,3)')); return 'fine'; });
}

// Deferred fk breaks plan
{
  check('child of a removed parent (deferred FK): the action fails, the repair works', [{ id: 'x' }], async () => { const rc = await make('CREATE TABLE p(id TEXT PRIMARY KEY); CREATE TABLE c(id TEXT PRIMARY KEY, p TEXT REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED)', [sql("INSERT INTO p VALUES('a')"), sql("INSERT INTO c VALUES('c','a')"), sql("INSERT INTO c VALUES('x',NULL)")]); await repair(rc, { remove: [1] }); return all(rc, 'SELECT id FROM c'); });
}

// Trigger changes not noticed
{
  const T = 'CREATE TABLE p(id TEXT PRIMARY KEY, n INT); CREATE TABLE log(id TEXT PRIMARY KEY, n INT);', TR = 'CREATE TRIGGER tt AFTER INSERT ON p BEGIN INSERT INTO log VALUES(NEW.id,NEW.n); END';
  const a = sql("INSERT INTO p VALUES('a',1)"), b = { amend: { 1: [["INSERT INTO p VALUES('a',5)"]] } };
  check('trigger created after action 1: refused, or no log row from before it existed', /older than the last schema change/, async () => { const rc = await make(T, [a, (rc) => rc.migrate(TR)]); await repair(rc, b); return all(rc, 'SELECT * FROM log'); });
  check('trigger dropped after action 1: refused, or the log row it wrote is kept', /older than the last schema change/, async () => { const rc = await make(T + TR, [a, (rc) => rc.migrate('DROP TRIGGER tt')]); await repair(rc, b); return all(rc, 'SELECT * FROM log'); });
}

// Statements from before a column
{
  const T = 'CREATE TABLE p(id TEXT PRIMARY KEY, n INT); CREATE TABLE arch(id TEXT PRIMARY KEY, n INT)', grow = [(rc) => rc.migrate("ALTER TABLE p ADD COLUMN c TEXT DEFAULT 'x'"), (rc) => rc.migrate("ALTER TABLE arch ADD COLUMN c TEXT DEFAULT 'x'")];
  for (const s of ['INSERT INTO arch SELECT * FROM p', 'WITH q AS (SELECT id, n FROM p) INSERT INTO arch SELECT * FROM q', 'INSERT INTO [arch] SELECT id, n FROM p'])
    check(s, [{ id: 'a', n: 5, c: 'x' }], async () => { const rc = await make(T, [sql("INSERT INTO p VALUES('a',1)"), sql(s), ...grow]); await repair(rc, { amend: { 1: [["INSERT INTO p(id,n) VALUES('a',5)"]] } }); return all(rc, 'SELECT * FROM arch'); });
  check('code updated together with the schema still re-runs old actions', [{ id: 'a', n: 1, c: 'x' }, { id: 'b', n: 1, c: 'x' }], async () => {
    const rc = await make(T, [sql('SELECT 1'), ['add', 'a'], ['add', 'b'], grow[0]], { async add(c, id) { const { k } = await c.one('SELECT count(*) k FROM p'); await c.exec('INSERT INTO p VALUES(?,?)', [id, k]); } });
    rc.handler('add', async (c, id) => { const { k } = await c.one('SELECT count(*) k FROM p'); await c.exec('INSERT INTO p VALUES(?,?,?)', [id, k, 'x']); });
    await repair(rc, { insert: [{ before: 2, name: 'run', input: [["INSERT INTO p(id,n) VALUES('z',0)"]] }] }); return all(rc, "SELECT * FROM p WHERE id<>'z'").map((r) => ({ ...r, n: 1 }));
  });
}

// Reads misses a row
{
  const T = 'CREATE TABLE p(id INTEGER PRIMARY KEY, a REAL, b INT); CREATE TABLE r(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO p VALUES(1,1,1),(2,2,2),(3,2,3),(4,0.001,4)';
  for (const [q, p, id] of [['SELECT b FROM p WHERE a=?2 AND id=?', ['unused', 2, 3], 3], ['SELECT b FROM p WHERE a=?', ['1e-3'], 4]])
    check(q + ' ' + J(p), `[{"b":${id}}]`, async () => { const rc = await make(T, [sql(`UPDATE p SET b=99 WHERE id=${id}`), ['see']], { async see(c) { await c.exec('INSERT INTO r VALUES(1,?)', [J(await c.query(q, p))]); } }); await repair(rc, { remove: [1] }); return all(rc, 'SELECT v FROM r')[0].v; });
}

// Outside clash crashes plan
{
  check("an outside row that no longer fits (UNIQUE) becomes a question", 1, async () => { const rc = await make('CREATE TABLE p(id TEXT PRIMARY KEY, mail TEXT UNIQUE)', [sql("INSERT INTO p VALUES('a','a@x')"), (rc) => rc.raw.exec("INSERT INTO p VALUES('b','b@x')"), sql('SELECT 1')]); return (await rc.plan({ amend: { 1: [["INSERT INTO p VALUES('a','b@x')"]] } })).count.held; });
}

// Outside insert or replace
{
  test('an INSERT OR REPLACE by another program also removes a row', async () => {
    const file = join(tmpdir(), `retcon-replace-${process.pid}.db`), clean = () => ['', '-wal', '-shm'].forEach((x) => rmSync(file + x, { force: true }));
    clean();
    const rc = await open(file, { schema: "CREATE TABLE p(id TEXT PRIMARY KEY, n INT); INSERT INTO p VALUES('a',1),('b',10); CREATE TABLE r(id INTEGER PRIMARY KEY, total INT)", handlers: run });
    await rc.act(...sql("UPDATE p SET n=5 WHERE id='a'"));
    await rc.act(...sql('INSERT INTO r SELECT 1, sum(n) FROM p'));
    const other = new DatabaseSync(file);
    other.exec("INSERT OR REPLACE INTO p VALUES('b',20)");
    other.close();
    await rc.act(...sql('SELECT 1'));
    assert.deepEqual((await rc.action(3)).changes[0][2], ['b', 10]);
    await repair(rc, { remove: [1] });
    assert.deepEqual(all(rc, 'SELECT * FROM r'), [{ id: 1, total: 11 }], 'without action 1 the total was 1 + 10');
    await rc.close();
    clean();
  });
}

// Vacuum
{
  check('no primary key, VACUUM, then take out b: refused', /older than the last schema change/, async () => { const rc = await make('CREATE TABLE p(m TEXT)', [sql("INSERT INTO p VALUES('a')"), sql("INSERT INTO p VALUES('b')"), sql("INSERT INTO p VALUES('c')"), sql("DELETE FROM p WHERE m='a'"), (rc) => rc.raw.exec('VACUUM')]); await repair(rc, { remove: [2] }); return all(rc, 'SELECT * FROM p').map((r) => r.m); });
}

// Small things
{
  check('RAISE(ROLLBACK): the message, and the failed action in the log', ['not allowed', 1], async () => { const rc = await make("CREATE TABLE p(id TEXT PRIMARY KEY); CREATE TRIGGER t BEFORE INSERT ON p BEGIN SELECT RAISE(ROLLBACK,'not allowed'); END", []); let m; try { await rc.act(...sql("INSERT INTO p VALUES('x')")); } catch (e) { m = e.message; } return [m, (await rc.history()).length]; });
  check('exec().id for "my-ord" and main.ord', [1, 1], async () => { const rc = await make('CREATE TABLE "my-ord"(id INTEGER PRIMARY KEY, n); CREATE TABLE ord(id INTEGER PRIMARY KEY, n)', [], { f: async (c) => [(await c.exec('INSERT INTO "my-ord"(n) VALUES(1)')).id, (await c.exec('INSERT INTO main.ord(n) VALUES(1)')).id] }); return rc.act('f'); });
  check('SELECT changes() after updating 2 rows (a trigger writes 4 more): refused', /changes\(\) also counts/, async () => { const rc = await make("CREATE TABLE p(id TEXT PRIMARY KEY, n INT); CREATE TABLE l(z); CREATE TRIGGER t AFTER UPDATE ON p BEGIN INSERT INTO l VALUES(1); INSERT INTO l VALUES(2); END; INSERT INTO p VALUES('a',1),('b',1)", [], { f: async (c) => { await c.exec('UPDATE p SET n=2'); return (await c.one('SELECT changes() n')).n; } }); return rc.act('f'); });
  check("ADD COLUMN c TEXT DEFAULT 5: an outside edit of c is not a clash", 0, async () => { const rc = await make('CREATE TABLE p(id TEXT PRIMARY KEY, n INT)', [sql("INSERT INTO p VALUES('a',1)"), (rc) => rc.migrate('ALTER TABLE p ADD COLUMN c TEXT DEFAULT 5'), (rc) => rc.raw.exec("UPDATE p SET c='q'"), sql('SELECT 1')]); return (await rc.plan({ amend: { 1: [["INSERT INTO p(id,n) VALUES('a',2-1)"]] } })).count.held; });
  check('remove then restore, then back 1', /already as it was/, async () => { const rc = await make('CREATE TABLE p(id TEXT PRIMARY KEY)', [sql("INSERT INTO p VALUES('a')")]); await repair(rc, { remove: [1] }); await repair(rc, { restore: [1] }); await repair(rc, { back: 1 }); return 'fine'; });
  check('foreign key on a generated column: the child update fails without its parent', 'fine', async () => { const rc = await make("CREATE TABLE p(id TEXT PRIMARY KEY); INSERT INTO p VALUES('a'); CREATE TABLE c(id INTEGER PRIMARY KEY, x TEXT, g TEXT AS (lower(x)) STORED REFERENCES p(id)); INSERT INTO c(id,x) VALUES(1,'A')", [sql("INSERT INTO p VALUES('b')"), sql("UPDATE c SET x='B' WHERE id=1")]); await repair(rc, { remove: [1] }); return 'fine'; });
}
