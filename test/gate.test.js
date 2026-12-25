// Needs a PostgreSQL to play with: PG_URL=postgres://user:password@localhost/db npm run test:pg
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { open, openPg } from '../src/index.js';
import { serve } from '../src/gate.js';
import { leftovers } from '../src/fields.js';
import { rng } from '../src/codec.js';

const URL_ = process.env.PG_URL, skip = !URL_ && 'set PG_URL to run these', SEED = Number(process.env.SEED ?? 1);
const made = [], open_ = [];
/** A new database that Retcon watches, a gate in front of it, and ways to get at both. */
async function start(schema, opts) {
  const admin = await openPg(URL_), name = `retcon_gate_${process.pid}_${made.length}`, u = new URL(URL_);
  made.push(name);
  await admin.exec(`CREATE DATABASE ${name}`); await admin.close();
  u.pathname = '/' + name;
  const url = u.href, rc = await open(url, { schema }), gate = await serve(url, { port: 0, ...opts });
  u.hostname = '127.0.0.1'; u.port = gate.port;
  const pg = (await import('pg')).default;
  open_.push(() => gate.close(), () => rc.close());
  /** A client that knows nothing about Retcon. */
  const guest = async (as = 'guest') => { const c = new pg.Client({ connectionString: u.href, application_name: as }); await c.connect(); open_.unshift(() => c.end().catch(() => {})); return c; };
  return { url, rc, gate, guest };
}
after(async () => {
  for (const f of open_) await f();
  if (!made.length) return;
  const a = await openPg(URL_);
  for (const n of made) await a.exec(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
  await a.close();
});
const code = (e) => e.code;

test('gate: a program that knows nothing of Retcon has its transactions recorded, questioned and repaired', { skip }, async () => {
  const { rc, guest } = await start(`CREATE TABLE animal(id serial PRIMARY KEY, name text UNIQUE, species text); CREATE TABLE guide(species text PRIMARY KEY, dose int); CREATE TABLE dose(id serial PRIMARY KEY, animal int REFERENCES animal(id), mg int);
    INSERT INTO guide VALUES('kestrel',5),('merlin',3)`);
  const desk = await guest('Desk'), vet = await guest('Vet/monday');
  await desk.query("INSERT INTO animal(name,species) VALUES($1,$2)", ['Pip', 'kestrel']);
  await vet.query('BEGIN');
  const { species } = (await vet.query("SELECT species FROM animal WHERE name='Pip'")).rows[0], { dose } = (await vet.query('SELECT dose FROM guide WHERE species=$1', [species])).rows[0];
  await vet.query('INSERT INTO dose(animal,mg) VALUES($1,$2)', [1, dose]);
  await vet.query('COMMIT');
  await vet.query('BEGIN'); await vet.query("INSERT INTO animal(name) VALUES('Nobody')"); await vet.query('ROLLBACK');
  await desk.query("UPDATE guide SET dose=dose WHERE species='none'");
  const h = await rc.history();
  assert.deepEqual(h.map((a) => [a.actor, a.name, a.session?.startsWith('Vet') ?? null]), [['Desk', '@do', false], ['Vet', '@tx', true], ['Desk', '@do', false]]);
  await (await rc.plan({ amend: { 1: await rc.correct(1, { species: 'merlin' }) } })).apply();
  const [q] = await rc.held();
  assert.equal(q.id, 2);
  assert.deepEqual(q.brief.seen.map((s) => [s.saw, s.sawBefore]), [[[{ species: 'merlin' }], [{ species: 'kestrel' }]], [[{ dose: 5 }], undefined]]);
  await rc.decide(2, { verdict: 'replace', input: { '2.species': 'merlin', mg: 3 } });
  assert.deepEqual((await vet.query('SELECT mg FROM dose')).rows, [{ mg: 3 }]);
  assert.deepEqual(await rc.held(), []);
  await (await rc.plan({ back: 1 })).apply();
  assert.deepEqual((await vet.query('SELECT mg, species FROM dose, animal')).rows, [{ mg: 5, species: 'kestrel' }]);
});

test('gate: errors, savepoints, settings and things that cannot be followed come out as they would without it', { skip }, async () => {
  const { rc, guest } = await start('CREATE TABLE t(id int PRIMARY KEY, n int, at timestamptz); CREATE SCHEMA far; CREATE TABLE far.t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,0),(2,0)');
  const a = await guest('a'), said = async (p) => p.then((r) => r.rows, code);
  assert.equal(await said(a.query('SELECT * FROM nope')), '42P01');
  await a.query('BEGIN');
  assert.equal(await said(a.query('INSERT INTO t VALUES($1,1)', [1])), '23505');
  assert.equal(await said(a.query('SELECT 1')), '25P02');
  assert.equal((await a.query('COMMIT')).command, 'ROLLBACK');
  await a.query('BEGIN'); await a.query('UPDATE t SET n=5 WHERE id=1'); await a.query('SAVEPOINT s'); await a.query('UPDATE t SET n=6 WHERE id=1');
  assert.equal(await said(a.query('SELECT 1/0')), '22012');
  await a.query('ROLLBACK TO s'); await a.query('UPDATE t SET n=n+1 WHERE id=2'); await a.query('COMMIT');
  assert.deepEqual(await said(a.query('SELECT id,n FROM t ORDER BY id')), [{ id: 1, n: 5 }, { id: 2, n: 1 }]);
  await a.query("SET search_path TO far; SET TIME ZONE 'Asia/Tokyo'");
  await a.query("INSERT INTO t VALUES(1,1); INSERT INTO public.t VALUES(3,0,'2026-01-01 00:00')");
  await a.query('RESET search_path');
  await a.query('UPDATE t SET n = 1000 * random() WHERE id=2');
  const h = await rc.history(), last = h.at(-1);
  assert.equal(last.name, '@outside'); assert.equal(last.actor, 'a'); assert.match(last.note, /random/);
  // Doing all of it over must change nothing.
  const p = await rc.plan({ amend: { [h[1].id]: h[1].input } }, { brute: true });
  assert.deepEqual([p.rows, p.entries.filter((e) => e.outcome !== 'stands').map((e) => [e.id, e.outcome, e.error])], [[], []]);
  await p.discard();
});

/* Programs that work out what they write from what they read. Which rows they look at is decided beforehand. */
const PROGRAMS = {
  mix: { reads: ([a, b]) => [`SELECT n FROM jar WHERE id=${a}`, `SELECT n FROM jar WHERE id=${b}`], writes: ([, , c], [[x], [y]]) => [`UPDATE jar SET n=${(x.n * 3 + y.n + 7) % 1000} WHERE id=${c}`] },
  sum: { reads: ([a]) => [`SELECT sum(n)::int AS s FROM jar WHERE g=${a % 3}`], writes: ([a, b], [[x]]) => [`INSERT INTO note(id,said) VALUES('${a}-${b}-${x.s % 5}','${x.s}') ON CONFLICT(id) DO UPDATE SET said=note.said||'+'`, `UPDATE jar SET n=n+1 WHERE id=${b}`] },
  top: { reads: ([a]) => [`SELECT id, n FROM jar ORDER BY n DESC, id LIMIT ${1 + a % 3}`], writes: (_, [top]) => top.map((x) => `UPDATE jar SET n=n/2 WHERE id=${x.id}`) },
  blind: { reads: () => [], writes: ([a, b]) => [`UPDATE jar SET n=n+${b} WHERE id=${a}`] },
  drop: { reads: ([a]) => [`SELECT id FROM note WHERE id LIKE '${a}-%' ORDER BY id`], writes: ([a], [n]) => [...n.map((x) => `DELETE FROM note WHERE id='${x.id}'`), `UPDATE jar SET n=${n.length} WHERE id=${a}`] },
};
const JARS = 'CREATE TABLE jar(id int PRIMARY KEY, g int, n int, theirs int NOT NULL DEFAULT 0); INSERT INTO jar SELECT i, i%3, i*10 FROM generate_series(1,6) i; CREATE TABLE note(id text PRIMARY KEY, said text)';

for (const seed of [SEED, SEED + 1]) test(`gate: many programs at once are as good as one after another, before and after repairs (${seed})`, { skip }, async () => {
  const { url, rc, guest } = await start(JARS, { programs: ['*'] }), r = rng(seed), pick = () => 1 + Math.floor(r() * 6), names = Object.keys(PROGRAMS);
  let again = 0, stop = false;
  const work = Array.from({ length: 8 }, async (_, w) => {
    const c = await guest();
    for (let i = 0; i < 12; i++) {
      const name = names[Math.floor(r() * names.length)], args = [pick(), pick(), pick()], p = PROGRAMS[name];
      await c.query(`SET application_name TO '${[name, ...args].join(' ')}'`);
      for (;;) try {
        await c.query('BEGIN');
        const saw = [];
        for (const s of p.reads(args)) { saw.push((await c.query(s)).rows); await new Promise((ok) => setTimeout(ok, r() * 8)); }
        for (const s of p.writes(args, saw)) await c.query(s);
        await c.query(r() < 0.1 && w ? 'ROLLBACK' : 'COMMIT');
        break;
      } catch (e) { if (e.code !== '40001') throw e; again++; await c.query('ROLLBACK'); }
    }
  });
  // Somebody who does not come in through the gate at all.
  let theirs = 0;
  const other = (async () => { const c = await openPg(url); while (!stop) { await c.exec(`UPDATE jar SET theirs=theirs+1 WHERE id=${pick()}`); theirs++; await new Promise((ok) => setTimeout(ok, 5)); } await c.close(); })();
  await Promise.all(work); stop = true; await other; await rc.catchUp();

  const state = async (raw) => [(await raw.all('SELECT id,n FROM jar ORDER BY id')).rows, (await raw.all('SELECT * FROM note ORDER BY id')).rows];
  const slow = await openPg(url);
  /** The same programs, one after another, in the order that Retcon wrote down. */
  const truth = async (h) => {
    await slow.exec(`DROP SCHEMA IF EXISTS slow CASCADE; CREATE SCHEMA slow; SET search_path TO slow; ${JARS}`);
    const q = async (s) => { const { cols, rows } = await slow.all(s); return rows.map((x) => Object.fromEntries(cols.map((c, i) => [c, x[i]]))); };
    for (const a of h) if (a.actor !== 'outside') { const [name, ...n] = a.actor.split(' '), args = n.map(Number), p = PROGRAMS[name], saw = []; for (const s of p.reads(args)) saw.push(await q(s)); for (const s of p.writes(args, saw)) await q(s); }
    const out = await state(slow);
    await slow.exec('DROP SCHEMA slow CASCADE; RESET search_path');
    return out;
  };
  const h = (await rc.history({ limit: 1e5 })), mine = h.filter((a) => a.actor !== 'outside');
  assert.ok(mine.length > 70);
  assert.deepEqual(await state(rc.raw), await truth(h), 'as if one after another');
  assert.equal((await rc.raw.all('SELECT sum(theirs)::int FROM jar')).rows[0][0], theirs);

  // Whoever is asked again does what the program would have done.
  const rethink = async ({ actor, seen, decision }) => { const [name, ...n] = actor.split(' '), args = n.map(Number), p = PROGRAMS[name], k = p.reads(args).length; return { verdict: 'replace', input: { steps: [...decision.input.steps.slice(0, k), ...p.writes(args, seen.filter((s) => s.part < k).map((s) => s.saw)).map((sql) => ({ sql, params: [] }))] } }; };
  const left = [...h];
  for (let k = 0; k < 4; k++) {
    const i = Math.floor(r() * left.length), [gone] = left.splice(i, 1);
    if (gone.actor === 'outside') continue;
    const p = await rc.plan({ remove: [gone.id] }, { rethink });
    await p.apply();
    assert.deepEqual(await state(rc.raw), await truth(left), `without #${gone.id} ${gone.actor}`);
  }
  console.log(`  ${mine.length} transactions by 8 programs and ${theirs} changes by another; ${again} had to start over`);
  await slow.close();
});

test('gate: a long answer is kept as a fingerprint, and still noticed when it changes', { skip }, async () => {
  const { rc, guest } = await start("CREATE TABLE big(id int PRIMARY KEY, a text); INSERT INTO big SELECT g, md5(g::text) FROM generate_series(1,6000) g; CREATE TABLE seen(id serial PRIMARY KEY, n int)");
  const c = await guest('c'), desk = await guest('desk/');
  await desk.query("UPDATE big SET a='x' WHERE id=5000"); await c.query("UPDATE big SET a='y' WHERE id=5001");
  await c.query('BEGIN'); assert.equal((await c.query('SELECT * FROM big')).rows.length, 6000); await c.query('INSERT INTO seen(n) VALUES(1)'); await c.query('COMMIT');
  await c.query('SELECT a FROM big ORDER BY id'); await c.query('SELECT count(*) FROM seen');
  assert.ok(JSON.stringify(await rc.action(3)).length < 20000);
  const same = await rc.plan({ amend: { 1: { sql: "UPDATE big SET a='x' WHERE id = 5000", params: [] } } }, { brute: true });
  assert.deepEqual(same.entries.map((e) => e.outcome), ['stands', 'stands', 'stands', 'stands', 'stands']);
  await same.discard();
  const p = await rc.plan({ remove: [1] });
  assert.deepEqual(p.entries.map((e) => [e.id, e.outcome]), [[1, 'removed'], [3, 'held'], [4, 'adjusted'], [5, 'stands']]);
  await p.discard();
});

test('gate: a question goes away only when it is answered', { skip }, async () => {
  const { url, rc, guest } = await start(`CREATE TABLE animal(name text PRIMARY KEY, g int); CREATE TABLE food(name text PRIMARY KEY, amount numeric); CREATE TABLE dose(name text PRIMARY KEY, mg numeric); CREATE TABLE stock(what text PRIMARY KEY, n numeric CHECK(n >= 0));
    INSERT INTO animal VALUES('Tawny',400); INSERT INTO stock VALUES('drug',100),('worms',5000)`);
  const desk = await guest('Desk'), vet = await guest('Vet'), other = await openPg(url);
  const treat = async (name) => { await vet.query('BEGIN'); const { g } = (await vet.query('SELECT g FROM animal WHERE name=$1', [name])).rows[0]; await vet.query('INSERT INTO dose VALUES($1,$2)', [name, g / 500]); await vet.query("UPDATE stock SET n=n-$1 WHERE what='drug'", [g / 500]); await vet.query('COMMIT'); };
  const feed = async (name) => { await vet.query('BEGIN'); const { g } = (await vet.query('SELECT g FROM animal WHERE name=$1', [name])).rows[0]; await vet.query('INSERT INTO food VALUES($1,$2)', [name, g / 10]); await vet.query('COMMIT'); };
  await desk.query('INSERT INTO animal VALUES($1,$2)', ['Bramble', 6200]);
  await treat('Bramble'); await feed('Bramble'); await treat('Tawny'); await feed('Tawny');
  await other.exec("SET application_name TO 'Ines'; UPDATE stock SET n=n-1 WHERE what='worms'");
  await rc.catchUp();
  assert.equal((await rc.history()).at(-1).actor, 'Ines');
  assert.deepEqual((await rc.history({ text: '6200' })).map((a) => a.id), [1, 2, 3], 'also those who only read it');
  await (await rc.plan({ amend: { 1: await rc.correct(1, { g: 620 }) } })).apply();
  assert.deepEqual((await rc.held()).map((h) => [h.id, h.brief.related]), [[2, true], [3, true], [4, false], [5, false]]);
  // What its own transaction read is always there, also when that is the same as before.
  assert.deepEqual((await rc.held())[2].brief.seen.filter((s) => s.id === 4).map((s) => s.saw), [[{ g: 400 }]]);
  const { name, input } = await rc.action(2), cols = (t) => rc.world.find(t)?.cols;
  assert.deepEqual(leftovers(name, input, await rc.correct(2, { mg: 1.24 }), cols), [{ name: '3.$1', value: '12.4' }]);
  await rc.decide(2, { verdict: 'replace', input: { mg: 1.24, '3.$1': 1.24 } });
  assert.deepEqual((await rc.held()).map((h) => h.id), [3, 4, 5], 'nobody has answered these');
  await rc.standAlone(['Vet']);
  assert.deepEqual((await rc.held()).map((h) => h.id), [3], 'only the one that read it itself');
  await rc.decide(3, { verdict: 'replace', input: { '2.sql': 'INSERT INTO food VALUES($1,$2)', '2.params': ['Bramble', 62] } });
  assert.deepEqual((await vet.query("SELECT f.amount::float, d.mg::float, s.n::float FROM food f, dose d, stock s WHERE f.name='Bramble' AND d.name='Bramble' AND what='drug'")).rows, [{ amount: 62, mg: 1.24, n: 97.96 }]);
  await other.close();
});

test('gate: a commit never says yes while something is lost', { skip }, async () => {
  const { rc, guest } = await start(`CREATE TABLE t(id int PRIMARY KEY, n int); INSERT INTO t VALUES(1,0),(2,0); CREATE TABLE log(id serial PRIMARY KEY, n int);
    CREATE FUNCTION bump(k int) RETURNS int LANGUAGE sql AS 'UPDATE t SET n=n+1 WHERE id=k RETURNING n'; CREATE FUNCTION how() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.mode', true) $$; CREATE TABLE m(id serial PRIMARY KEY, mode text); CREATE TABLE loose(n int)`);
  const a = await guest('a'), b = await guest('b');
  const all = async (sql, c = a) => (await c.query(sql)).rows.map((r) => Object.values(r));

  // Something in it cannot be followed, so it cannot be done again on top of what the other one wrote.
  await a.query('BEGIN'); await a.query('SELECT n FROM t WHERE id=1'); await a.query('SELECT pg_backend_pid()'); await a.query('UPDATE t SET n=n+10 WHERE id=2');
  await b.query('UPDATE t SET n=5 WHERE id=1');
  const said = await a.query('COMMIT').then(() => 'ok', code), n = (await all('SELECT n FROM t WHERE id=2'))[0][0];
  assert.ok(said === '40001' ? n === 0 : said === 'ok' && n === 10, `${said} and ${n}`);

  // Nor when what the other one did has been deleted from history in the meantime.
  await a.query('BEGIN'); await a.query('SELECT n FROM t WHERE id=1');
  await b.query('UPDATE t SET n=5 WHERE id=1'); await b.query('UPDATE t SET n=6 WHERE id=1'); await b.query('SELECT 1 FROM t');
  assert.ok((await rc.shorten({ before: Date.now() + 1e6, apply: true })).gone);
  await a.query('UPDATE t SET n=n+10 WHERE id=2');
  assert.equal(await a.query('COMMIT').then(() => 'ok', code), '40001');
  await b.query('UPDATE t SET n=5 WHERE id=1');

  // The program's own last number is not one of Retcon's.
  await a.query('INSERT INTO log(n) VALUES(1)');
  assert.deepEqual(await all('SELECT lastval()::int'), [[1]]);

  // Several statements in one message are one transaction.
  assert.equal(await a.query('INSERT INTO t VALUES(3,0); INSERT INTO t VALUES(1,0)').then(() => 'ok', code), '23505');
  assert.deepEqual(await all('SELECT * FROM t WHERE id=3'), []);

  // A function that writes is a change, also when it is called by a SELECT.
  assert.deepEqual(await all('SELECT bump(1)'), [[6]]);
  const [last] = await rc.history({ limit: 1 });
  assert.equal(last.name, '@do');
  await (await rc.plan({ remove: last.id })).apply();
  assert.deepEqual(await all('SELECT n FROM t WHERE id=1'), [[5]]);

  // What a setting was belongs to the action, and is the same when it is done again.
  await a.query("SET app.mode='night'"); await a.query('INSERT INTO m(mode) SELECT how() FROM t WHERE id=1 AND n<9'); await a.query("SET app.mode='day'");
  console.log(JSON.stringify((await rc.history()).slice(-3)));
const made = (await rc.history()).findLast((x) => x.input?.sql?.startsWith('INSERT INTO m'));
  await (await rc.plan({ amend: { [made.id]: { sql: 'INSERT INTO m(mode) SELECT how() FROM t WHERE id=2 AND n<99', params: [] } } })).apply();
  assert.deepEqual(await all('SELECT mode FROM m'), [['night']]);
});

test('gate: random transactions, repaired in random ways, end as if they had happened that way', { skip }, async () => {
  const SCHEMA = 'CREATE TABLE jar(id int PRIMARY KEY, g int, n int); CREATE TABLE note(id text PRIMARY KEY, said int)';
  const FILL = 'INSERT INTO jar SELECT i, i%3, i*10 FROM generate_series(1,6) i';
  const s = (sql) => ({ sql });
  // What a program looks at first, and what it then does. `m` is everything it has seen in earlier transactions, in one number.
  const programs = {
    mix: [([a, b]) => [s(`SELECT n FROM jar WHERE id=${a}`), s(`SELECT n FROM jar WHERE id=${b}`)], ([, , c], [x, y], m) => [s(`UPDATE jar SET n=${(x[0].n * 3 + y[0].n + m + 7) % 1000} WHERE id=${c}`)]],
    branch: [([a]) => [s(`SELECT sum(n)::int AS n FROM jar WHERE g=${a % 3}`)], ([a, b], [x], m) => (x[0].n % 2 ? [s(`INSERT INTO note VALUES('n${b}',${m}) ON CONFLICT(id) DO UPDATE SET said=note.said+1`)] : [s(`DELETE FROM note WHERE id='n${b}'`), s(`UPDATE jar SET n=n+1 WHERE id=${a}`)])],
    save: [([a, b]) => [s(`SELECT n FROM jar WHERE id=${a}`), { verb: 'SAVEPOINT', name: 'x; "y' }, s(`INSERT INTO note VALUES('n${b}',${a})`), { verb: 'ROLLBACK TO', name: 'x; "y' }], ([, b], [x, , y], m) => [s(y.error ? `UPDATE note SET said=said+${x[0].n % 7} WHERE id='n${b}'` : `INSERT INTO note VALUES('n${b}',${(x[0].n + m) % 50})`), { verb: 'SAVEPOINT', name: 'q' }, s('UPDATE jar SET n=0'), { verb: 'ROLLBACK TO', name: 'q' }, s(`UPDATE jar SET n=n+${x[0].n % 5 + 1} WHERE id=${b}`)]],
    top: [([a]) => [s(`SELECT id,n FROM jar ORDER BY n DESC,id LIMIT ${1 + a % 3}`)], (_, [x], m) => x.map((r) => s(`UPDATE jar SET n=${(r.n >> 1) + m % 3} WHERE id=${r.id}`))],
    look: [([a, b]) => [s(`SELECT n FROM jar WHERE id=${a}`), s(`SELECT count(*)::int AS n FROM note WHERE id<>'n${b}'`)], () => []],
    back: [([a]) => [s(`UPDATE jar SET n=n+1 WHERE id=${a} RETURNING n`)], ([, b], [x], m) => [s(`UPDATE jar SET n=${x[0].n + m % 10} WHERE id=${b}`)]],
    set: [([a]) => [s("SET LOCAL work_mem='5MB'"), s(`SELECT n FROM jar WHERE id=${a}`)], ([, b], [, x]) => [s(`UPDATE jar SET n=n+${x[0].n % 9} WHERE id=${b}`)]],
  };
  const learn = (m, saw) => (m * 3 + saw.reduce((k, x) => (Array.isArray(x) ? x.reduce((q, r) => (typeof r.n === 'number' ? (q * 7 + r.n) % 997 : q), k) : k), 0)) % 997;
  /** Runs one transaction as its program would, and says what it saw before it decided. */
  const live = async (c, { name, args }, m) => {
    const [reads, writes] = programs[name], saw = [];
    await c.query('BEGIN');
    const go = async (x) => (x.verb ? (await c.query(`${x.verb} "${x.name.replaceAll('"', '""')}"`), null) : (await c.query(x.sql)).rows);
    for (const x of reads(args)) saw.push(await go(x).catch((e) => ({ error: e.message })));
    for (const x of writes(args, saw, m)) await go(x);
    await c.query('COMMIT');
    return saw;
  };
  const state = async (c) => [(await c.query('SELECT id,n FROM jar ORDER BY id')).rows, (await c.query('SELECT * FROM note ORDER BY id')).rows];
  const { rc, guest } = await start(SCHEMA + ';' + FILL), pg = (await import('pg')).default;
  const plain = new pg.Client({ connectionString: URL_ });
  await plain.connect(); open_.unshift(() => plain.end().catch(() => {}));
  await plain.query(SCHEMA.replaceAll('CREATE TABLE', 'CREATE TEMP TABLE'));
  /** What there would be if this history had simply happened, in a database without Retcon. */
  const truth = async (hist) => {
    await plain.query('TRUNCATE jar, note;' + FILL);
    const mind = {};
    for (const h of hist) if (!h.gone) { if (h.sql) await plain.query(h.sql); else mind[h.who] = learn(mind[h.who] ?? 0, await live(plain, h, mind[h.who] ?? 0)); }
    return state(plain);
  };
  const desk = await guest('desk');
  let start_ = 0, forgotten = 0;
  for (let round = 0; round < Number(process.env.RUNS ?? 12); round++) {
    const r = rng(SEED * 7919 + round), pick = (n) => Math.floor(r() * n), hist = [], mind = {}, cs = [];
    await desk.query(`DELETE FROM note; DELETE FROM jar; ${FILL}`);
    start_ = (await rc.history({ limit: 1 }))[0].id;
    for (let i = 0; i < 3; i++) cs.push(await guest(`P${i}/${round}`));
    for (let i = 8 + pick(8); i--;) {
      const h = r() < 0.25 ? { a: 1 + pick(6), v: pick(100) } : { who: pick(3), name: Object.keys(programs)[pick(7)], args: [1 + pick(6), 1 + pick(6), 1 + pick(6)] };
      if (h.a) { h.sql = `UPDATE jar SET n=${h.v} WHERE id=${h.a}`; await desk.query(h.sql); } else { h.saw = await live(cs[h.who], h, mind[h.who] ?? 0); mind[h.who] = learn(mind[h.who] ?? 0, h.saw); }
      hist.push(h);
    }
    const log = (await rc.history()).filter((a) => a.id > start_), where = `SEED=${SEED}, round ${round}`;
    assert.equal(log.length, hist.length, where);
    log.forEach((a, i) => { hist[i].id = a.id; });
    const before = await state(desk);
    assert.deepEqual(before, await truth(hist), where);
    /** The program again: it knows nothing but what the question tells it, and what it was told before. */
    const answer = ({ seen, decision }) => {
      const me = hist.find((h) => h.id === decision.action);
      if (me.sql) return { verdict: 'keep' };
      const [reads, writes] = programs[me.name];
      for (const x of seen) { const h = hist.find((y) => y.id === x.id); if (h?.saw && x.part < h.saw.length) h.saw[x.part] = x.saw; }
      const m = hist.slice(0, hist.indexOf(me)).reduce((k, h) => (!h.gone && h.who === me.who ? learn(k, h.saw) : k), 0);
      const steps = [...reads(me.args).map((x, i) => (me.saw[i]?.error ? { ...x, fails: true } : x)), ...writes(me.args, me.saw, m)];
      const plainly = (l) => JSON.stringify(l.map((x) => [x.sql, x.verb, x.name, !!x.fails]));
      return plainly(steps) === plainly(decision.input.steps) ? { verdict: 'keep' } : { verdict: 'replace', input: { steps: steps.map((x) => (x.sql ? { params: [], ...x } : x)) } };
    };
    /** Change something at random, answer whatever that asks, and see whether the world is as it should be. Resolves to the repair's number. */
    const meddle = async (h, say) => {
      let change;
      if (h.gone) { change = { restore: [h.id] }; h.gone = false; } else if (h.sql && r() < 0.7) { h.sql = `UPDATE jar SET n=${pick(100)} WHERE id=${h.a}`; change = { amend: { [h.id]: { sql: h.sql, params: [] } } }; } else { change = { remove: [h.id] }; h.gone = true; }
      const { rev } = await (await rc.plan(change, round % 2 ? { rethink: answer } : {})).apply();
      for (let q, n = 0; (q = (await rc.held())[0]); n++) { assert.ok(n < 60, where + ' never ends'); await rc.decide(q.id, answer(q.brief)); }
      assert.deepEqual(await state(desk), await truth(hist), `${where}, ${say}`);
      return rev;
    };
    const first = await meddle(hist[pick(hist.length)], 'change 1');
    for (const k of [2, 3]) await meddle(hist[pick(hist.length)], 'change ' + k);
    if (round % 3) {
      await (await rc.plan({ back: first })).apply();
      assert.deepEqual([await state(desk), await rc.held()], [before, []], `${where}, taken back`);
    } else { // without its first half, the rest can still be repaired
      const from = pick(hist.length - 2) + 1, { gone } = await rc.shorten({ before: (await rc.action(hist[from].id)).ts, apply: true });
      forgotten += gone;
      await meddle(hist[from + pick(hist.length - from)], 'after forgetting');
    }
    for (const c of cs) await c.end();
  }
  assert.ok(forgotten);
});

test('gate: what is read through a cursor is a look like any other, and what drivers do on the side is no obstacle', { skip }, async () => {
  const { rc, guest } = await start('CREATE TABLE boat(id int PRIMARY KEY, len int); CREATE TABLE total(id int PRIMARY KEY, n int)');
  const desk = await guest('Desk'), c = await guest('Counter'), out = [];
  await desk.query('INSERT INTO boat VALUES(1,5),(2,7)');
  await c.query('BEGIN'); await c.query('SHOW transaction_isolation');
  await c.query('DECLARE s CURSOR FOR SELECT len FROM boat ORDER BY id');
  for (let r; (r = (await c.query('FETCH 1 FROM s')).rows).length;) out.push(r[0].len);
  await c.query('CLOSE s'); await c.query('INSERT INTO total VALUES(1,$1)', [out.reduce((a, b) => a + b)]); await c.query('COMMIT');
  // Outside a transaction, as Django does it.
  await c.query('DECLARE h CURSOR WITH HOLD FOR SELECT max(len) AS m FROM boat');
  await c.query('INSERT INTO total VALUES(2,$1)', [(await c.query('FETCH ALL FROM h')).rows[0].m]);
  // This one cannot be done over.
  await c.query('BEGIN'); await c.query('DECLARE u CURSOR FOR SELECT * FROM boat FOR UPDATE'); await c.query('FETCH 1 FROM u'); await c.query('UPDATE boat SET len=6 WHERE CURRENT OF u'); await c.query('COMMIT');
  assert.deepEqual((await rc.history()).map((a) => [a.name, /^Not all/.test(a.note ?? '')]), [['@do', false], ['@tx', false], ['@look', false], ['@do', false], ['@outside', true]]);
  await (await rc.plan({ amend: { 1: { sql: 'INSERT INTO boat VALUES(1,5),(2,70)' } } })).apply();
  const [a, b] = await rc.held();
  assert.deepEqual([a.id, b.id, a.brief.seen.at(-1).saw, b.brief.seen.at(-1).saw], [2, 4, [{ len: 5 }, { len: 70 }], [{ m: 70 }]]);
  // Whoever compares the tables here with the ones it knows sees none of ours.
  assert.deepEqual((await c.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")).rows.map((r) => r.tablename), ['boat', 'total']);
  assert.deepEqual((await c.query("SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace")).rows, []);
});
