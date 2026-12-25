// A history made afterwards, from a backup and a log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openNode, openPg } from '../src/index.js';
import { given, readLog, rebuild, statements, transfer } from '../src/rebuild.js';
import { rebuilt, transferred } from '../src/words.js';
import { byTheRules, schema, state, week } from '../examples/shelter/week.js';

const folder = (t) => { const dir = mkdtempSync(join(tmpdir(), 'retcon-test-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return (n) => join(dir, n); };
/** What an ordinary program would have written down about this week. */
const written = async (rc) => (await rc.history({ limit: 1e6 })).map((a) => JSON.stringify({ at: new Date(a.ts).toISOString(), actor: a.actor, session: a.session, task: a.task, ...(a.name === '@effect' ? { kind: a.input.kind, payload: a.input.payload } : a.input) })).join('\n');

test('a week at the shelter without Retcon, from Monday\'s backup and a log: corrected, it is the week with the right weight', async (t) => {
  const at = folder(t), live = await open(at('live.db'), { schema }), right = await open(':memory:', { schema });
  await live.raw.exec('SELECT 1');
  await week(live, { weight: 4.2, taste: true });
  await week(right, { weight: 42, taste: true });
  const tasks = new Map((await live.db("SELECT key, value FROM _retcon_meta WHERE key LIKE 'task:%'")).map(([k, v]) => [k.slice(5), v]));
  const log = readLog(await written(live)).map((x) => ({ ...x, task: tasks.get(x.session) ?? null }));
  (await open(at('monday.db'), { schema })).close();
  const r = await rebuild(at('new.db'), { from: at('monday.db'), log, now: at('live.db') });
  assert.deepEqual([r.done, r.failed, r.differs, r.close, r.unknown], [log.length, [], [], 0, []]);
  assert.match(rebuilt(r, 'new.db', 'live.db'), /the log explains all of it/);
  let asked = 0;
  await (await r.rc.plan({ amend: { 1: { weight_kg: 42 } } }, { rethink: (b) => { asked++; return byTheRules(b, true); } })).apply();
  assert.deepEqual([...await state(r.rc)].sort(), [...await state(right)].sort());
  assert.equal(asked, 34);
  // Meanwhile the shelter went on. What was corrected goes there value by value, and what somebody has changed since is left to people.
  await live.close();
  const on = openNode(at('live.db'));
  await on.exec("DROP TABLE _retcon_meta; UPDATE diet SET grams=500 WHERE animal='Juno'; UPDATE animal SET allergy='fish' WHERE name='Juno'; INSERT INTO volunteer VALUES('New', 5)");
  for (const [name] of on.all("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE '%retcon%'").rows) on.exec(`DROP TRIGGER "${name}"`);
  await on.close();
  const over = await transfer(r.rc, at('live.db'));
  assert.deepEqual(over.left.map((x) => [x.table, x.why]), [['diet', 'grams has been changed since']]);
  assert.deepEqual((await over.apply()).changes.length, over.changes.length);
  assert.match(transferred({ ...over, changes: over.changes }, over.world, { file: 'new.db', onto: 'app.db', applied: true }), /diet Juno: grams has been changed since. In the copy: grams 120 → 880/);
  assert.deepEqual(over.world.raw.all("SELECT weight_kg, allergy, grams, pen FROM animal JOIN diet ON animal=name JOIN stay USING(animal) WHERE name='Juno'").rows, [[42, 'fish', 500, 'L4']]);
  await over.close();
  const again = await transfer(r.rc, at('live.db'));
  assert.deepEqual([again.changes, again.left.length], [[], 1]);
  await again.close();
  // The messages had gone out, so those that are wrong now are to be put right.
  assert.equal((await r.rc.amends()).filter((x) => x.type !== 'send').length, 12);
  await r.rc.close();
});

test('what the log does not explain becomes one last step', async (t) => {
  const at = folder(t), make = async (name, ...more) => { const rc = await open(at(name), { schema: 'CREATE TABLE jar(name TEXT PRIMARY KEY, n INTEGER); CREATE TABLE note(text TEXT); INSERT INTO jar VALUES(\'a\',1),(\'b\',2)' }); for (const s of more) await rc.raw.exec(s); await rc.close(); };
  await make('old.db');
  await make('now.db', "UPDATE jar SET n=5 WHERE name='a'", "DELETE FROM jar WHERE name='b'", "INSERT INTO jar VALUES('c',9)", "INSERT INTO note VALUES('hello')", 'CREATE TABLE audit(x)');
  const log = readLog(JSON.stringify([{ sql: "UPDATE jar SET n=4 WHERE name='a'", actor: 'Cook' }, { sql: 'BEGIN' }, { sql: 'DELETE FROM jar' }, { sql: 'ROLLBACK' }, { sql: 'VACUUM' }, { sql: 'INSERT INTO nowhere VALUES(1)' }, { sql: "INSERT INTO jar VALUES('a',1)", error: 'UNIQUE' }]));
  const r = await rebuild(at('new.db'), { from: at('old.db'), log, now: at('now.db') }), said = rebuilt(r, 'new.db', 'now.db');
  assert.match(said, /2 steps from the log[^]*1 went another way[^]*INSERT INTO nowhere[^]*VACUUM \(1\)[^]*4 rows[^]*jar a: n 4 → 5[^]*jar b: is gone today[^]*jar c: is there today/);
  assert.match(said, /now.db also has audit, which/);
  const last = (await r.rc.history({ limit: 1 }))[0];
  assert.equal(last.actor, 'not in the log');
  assert.deepEqual(r.rc.raw.all('SELECT * FROM jar').rows, [['a', 5], ['c', 9]]);
  // It is part of history like anything else: without the logged step, the last one still stands.
  await (await r.rc.plan({ remove: [1] })).apply();
  assert.deepEqual(r.rc.raw.all('SELECT * FROM jar').rows, [['a', 5], ['c', 9]]);
  await r.rc.close();
  await assert.rejects(rebuild(at('new.db'), { from: at('old.db'), log }), /already exists/);
  await assert.rejects(rebuild(at('other.db'), { from: at('old.db'), log, now: at('none.db') }), /no file/);
  assert.equal(existsSync(at('other.db')), false);
  assert.throws(() => readLog('hello\nthere'), /neither JSON/);
  assert.throws(() => readLog('{"x":1}'), /has no "sql"/);
});

test('what PostgreSQL writes in its log, as text, csv and json', () => {
  const text = `2026-12-25 10:25:17.648 UTC [17788] LOG:  execute <unnamed>: INSERT INTO bed(name,sun) VALUES($1,$2) RETURNING id
2026-12-25 10:25:17.648 UTC [17788] DETAIL:  parameters: $1 = 'O''Hara, $2 = ''x''', $2 = NULL
2026-12-25 10:25:17.650 UTC [17788] LOG:  statement: INSERT INTO bed(name)
\tVALUES('a;b')
2026-12-25 10:25:17.651 UTC [17788] ERROR:  duplicate key
2026-12-25 10:25:17.651 UTC [17788] DETAIL:  Key (name)=(a;b) already exists.
2026-12-25 10:25:17.651 UTC [17788] STATEMENT:  INSERT INTO bed(name)
\tVALUES('a;b')
2026-12-25 10:25:17.660 UTC [17790] LOG:  checkpoint starting: time
2026-12-25 10:25:17.661 UTC [17790] LOG:  duration: 0.12 ms  statement: UPDATE bed SET sun=1; DELETE FROM bed
`;
  const want = [['INSERT INTO bed(name,sun) VALUES($1,$2) RETURNING id', ["O'Hara, $2 = 'x'", null], undefined], ["INSERT INTO bed(name)\nVALUES('a;b')", [], true], ['BEGIN', [], undefined], ['UPDATE bed SET sun=1', [], undefined], ['DELETE FROM bed', [], undefined], ['COMMIT', [], undefined]];
  const got = (l) => l.map((x) => [x.sql, x.params, x.fails]);
  assert.deepEqual(got(readLog(text)), want);
  assert.equal(readLog(text)[0].at, Date.UTC(2026, 11, 25, 10, 25, 17, 648));
  for (const prefix of ['[17788] app=Night shift', '[17788]: user=me,db=garden,app=Night shift,client=::1', '[17788] user=me db=garden app=Night shift host=x'])
    assert.equal(readLog(`2026-12-25 10:25:17 UTC ${prefix} LOG:  statement: SELECT 1`)[0].actor, 'Night shift');
  assert.equal(readLog('2026-12-25 10:25:17 UTC [7] me@garden LOG:  statement: SELECT 1', { database: 'garden' })[0].actor, 'me');
  const rows = [['LOG', want[0][0].replace(/^/, 'execute <unnamed>: '), "parameters: $1 = 'O''Hara, $2 = ''x''', $2 = NULL", 1], ['LOG', `statement: ${want[1][0]}`, '', 1], ['ERROR', 'duplicate key', 'Key', 1], ['LOG', 'duration: 0.12 ms  statement: UPDATE bed SET sun=1; DELETE FROM bed', '', 2]];
  const q = (s) => `"${String(s).replaceAll('"', '""')}"`;
  const csv = rows.map(([l, m, d, s]) => `2026-12-25 10:25:17.648 UTC,"me","garden",${s},"127.0.0.1:1",s${s},1,"x",2026-12-25 10:25:17 UTC,4/4,0,${l},00000,${q(m)},${d ? q(d) : ''},,,,,,,,"Survey","client backend",,0\n`).join('');
  assert.deepEqual(got(readLog(csv)), want);
  assert.equal(readLog(csv)[0].actor, 'Survey');
  const jsonl = rows.map(([l, m, d, s]) => JSON.stringify({ timestamp: '2026-12-25 10:25:17.648 UTC', user: 'me', dbname: 'garden', pid: s, session_id: 's' + s, error_severity: l, message: m, ...(d && { detail: d }), application_name: 'Survey' })).join('\n');
  assert.deepEqual(got(readLog(jsonl)), want);
  assert.throws(() => readLog(jsonl + '\n' + jsonl.replaceAll('garden', 'shed')), /several databases: garden, shed/);
  assert.equal(readLog(jsonl + '\n' + jsonl.replaceAll('garden', 'shed'), { database: 'shed' }).length, 6);
  assert.throws(() => readLog(text.split('\n')[8]), /log_statement/);
  assert.deepEqual(given("$1 = '1', $2 = 'c'"), ['1', 'c']);
  assert.deepEqual(statements("SELECT ';'; ; CREATE TABLE a(x) -- ;\n;"), ["SELECT ';'", 'CREATE TABLE a(x) -- ;']);
});

const PG = process.env.PG_URL;
test('Postgres: keys that the database made up are found again', { skip: !PG && 'set PG_URL to run' }, async () => {
  const admin = await openPg(PG), name = (n) => `retcon_rebuild_${process.pid}_${n}`, url = (n) => Object.assign(new URL(PG), { pathname: '/' + name(n) }).href;
  try {
    await admin.exec(`CREATE DATABASE ${name('old')} TEMPLATE template0`);
    const old = await openPg(url('old'));
    await old.exec("CREATE TABLE guest(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), no serial, name text, diet text, at timestamptz DEFAULT now()); CREATE TABLE seat(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), guest uuid REFERENCES guest, place int); CREATE TABLE loose(x int); CREATE TABLE heard(at timestamptz PRIMARY KEY DEFAULT now(), n int); INSERT INTO guest(name) VALUES('Old one')");
    await old.close();
    await admin.exec(`CREATE DATABASE ${name('now')} TEMPLATE ${name('old')}`);
    const now = await openPg(url('now')), log = [], run = async (sql, params = []) => { log.push({ at: Date.now(), actor: 'Host', session: 'h', sql, params }); return (await now.all(sql, params)).rows[0]?.[0]; };
    const add = (n, d) => run('INSERT INTO guest(name,diet) VALUES($1,$2) RETURNING id', [n, d]);
    const a = await add('Ana', 'none'), b = await add('Bo', 'nuts'), b2 = await add('Bo', 'nuts'), c = await add('Cy', 'fish');
    await run('BEGIN'); await run('INSERT INTO seat(guest,place) VALUES($1,1),($2,2)', [a, b]); await run('INSERT INTO loose VALUES(1)'); await run("UPDATE guest SET diet='no nuts' WHERE id=$1", [b]); await run('COMMIT');
    await run('SELECT diet FROM guest WHERE id=$1', [b2]);
    // The time is the key, the look before it cannot be taken again, and a look at no table is of no interest.
    await run('BEGIN'); await run('SELECT name FROM guest ORDER BY random() LIMIT 1'); await run('INSERT INTO heard(n) VALUES(92)'); await run('COMMIT');
    await run('SELECT now()');
    await run('INSERT INTO seat(guest,place) VALUES($1,3)', [b2]);
    await run("UPDATE guest SET name='Cyrus', diet=NULL WHERE id=$1", [c]);
    await run('DELETE FROM seat WHERE guest=$1', [a]);
    const r = await rebuild(url('new'), { from: url('old'), log, now: url('now') });
    assert.deepEqual([r.failed, r.differs, r.unknown, [...r.skipped.values()]], [[], [], [], [1, 1, 1]]);
    assert.deepEqual((await r.rc.history()).map((x) => x.name), ['@do', '@do', '@do', '@do', '@tx', '@look', '@tx', '@do', '@do', '@do']);
    // Whatever the host decided after that, in the same conversation.
    await (await r.rc.plan({ amend: { 3: { diet: 'soup' } } })).apply();
    assert.deepEqual((await r.rc.held()).map((h) => h.id), [5, 7, 8, 9, 10]);
    await r.rc.decide(5, { verdict: 'keep' }); for (const h of await r.rc.held()) await r.rc.decide(h.id, { verdict: 'keep' });
    await r.rc.happened(['heard']);
    // The live database goes on, and gets the correction.
    await now.exec("INSERT INTO guest(name) VALUES('Dee')");
    await now.exec(`UPDATE guest SET name='Bea' WHERE id='${b2}'`);
    const over = await transfer(r.rc, url('now'));
    assert.deepEqual((await over.apply()).left, []);
    assert.deepEqual((await now.all('SELECT name, diet FROM guest ORDER BY no')).rows, [['Old one', null], ['Ana', 'none'], ['Bo', 'no nuts'], ['Bea', 'soup'], ['Cyrus', null], ['Dee', null]]);
    await over.close();
    await r.rc.close(); await now.close();
  } finally { for (const n of ['new', 'now', 'old']) await admin.exec(`DROP DATABASE IF EXISTS ${name(n)} WITH (FORCE)`); await admin.close(); }
});
