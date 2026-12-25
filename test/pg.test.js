// Needs a PostgreSQL 16+ server it may create databases on: PG_URL=postgres://user:pass@host/db npm run test:pg
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { open, openPg } from '../src/index.js';
import { dump, hash, rng } from '../src/codec.js';
import { unrow } from '../src/pgworld.js';
import * as shop from './shop.js';
import { randomChange } from './change.js';

const URL_ = process.env.PG_URL, RUNS = Number(process.env.RUNS ?? 25), SEED = Number(process.env.SEED ?? 1);
const skip = URL_ ? false : 'set PG_URL to run';
const made = [];
async function fresh() {
  const admin = await openPg(URL_), name = `retcon_test_${process.pid}_${made.length}`, u = new URL(URL_);
  await admin.exec(`CREATE DATABASE ${name} TEMPLATE template0`);
  await admin.close();
  made.push(name);
  u.pathname = '/' + name;
  return u.href;
}
after(async () => { if (!made.length) return; const a = await openPg(URL_); for (const n of made) await a.exec(`DROP DATABASE ${n} WITH (FORCE)`); await a.close(); });

/** The same nasty shop, plus everything Postgres schemas do behind your back: identity ids, random uuids, default timestamps, touch triggers, cascades, functions. */
const schema = (auto) => `
DROP SCHEMA IF EXISTS _retcon CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE TABLE acct(id text PRIMARY KEY, bal numeric NOT NULL CHECK(bal > -500), tier int NOT NULL DEFAULT 0, touched timestamptz NOT NULL DEFAULT now());
CREATE TABLE item(id text PRIMARY KEY, qty int NOT NULL, price numeric NOT NULL, tags text[] NOT NULL DEFAULT '{"a b","c\\"d"}', half numeric GENERATED ALWAYS AS (price/2) STORED);
CREATE TABLE ord(id ${auto ? 'bigint GENERATED ALWAYS AS IDENTITY' : 'text'} PRIMARY KEY, acct text REFERENCES acct(id) ON DELETE CASCADE, item text, n int, total numeric, ref uuid NOT NULL DEFAULT gen_random_uuid(), at timestamp NOT NULL DEFAULT now(), day date DEFAULT current_date);
CREATE TABLE stat(acct text PRIMARY KEY, orders int NOT NULL, seen timestamptz);
CREATE TABLE slot(id int PRIMARY KEY, who text UNIQUE);
CREATE TABLE memo(id ${auto ? 'serial' : 'text'} PRIMARY KEY, body text, ref text);
CREATE VIEW rich AS SELECT id, bal FROM acct WHERE bal > 100;
CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.touched = now(); RETURN NEW; END $$;
CREATE TRIGGER touch BEFORE UPDATE ON acct FOR EACH ROW EXECUTE FUNCTION touch();
CREATE FUNCTION tally() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP='INSERT' THEN INSERT INTO stat VALUES(NEW.acct,1,now()) ON CONFLICT(acct) DO UPDATE SET orders=stat.orders+1, seen=now(); ELSE UPDATE stat SET orders=orders-1 WHERE acct=OLD.acct; END IF; RETURN NULL; END $$;
CREATE TRIGGER tally AFTER INSERT OR DELETE ON ord FOR EACH ROW EXECUTE FUNCTION tally();
CREATE FUNCTION sold(OUT t numeric, OUT n bigint) LANGUAGE sql STABLE AS $$ SELECT round(sum(total),2), count(*) FROM ord $$;
INSERT INTO acct(id,bal,tier) VALUES('a0',200,0),('a1',150,0),('a2',90,1),('a3',10,0);
INSERT INTO item(id,qty,price) VALUES('i0',10,5),('i1',4,20),('i2',30,2),('i3',2,60);
INSERT INTO slot VALUES(1,'a0'),(2,'a1'),(3,'a2');`;

const SPEAK = [
  [/^INSERT INTO ord VALUES\(.*/, 'INSERT INTO ord(id,acct,item,n,total) VALUES(?,?,?,?,?) RETURNING id'],
  [/^INSERT OR REPLACE INTO item VALUES.*/, 'INSERT INTO item(id,qty,price) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET qty=excluded.qty, price=excluded.price'],
  [/^SELECT \* FROM ord ORDER BY id LIMIT.*/, 'SELECT id, acct, item, n, total::float8 FROM ord ORDER BY id LIMIT 1 OFFSET ?'],
  [/^SELECT qty, price FROM item/, 'SELECT qty, price::float8 FROM item'],
  [/^SELECT round\(sum.*/, 'SELECT t::float8, n FROM sold()'],
  [/^INSERT INTO memo SELECT.*/, "INSERT INTO memo SELECT ?::text || '-' || id, id, bal::text FROM rich"],
  [/^INSERT INTO memo\(body,ref\) SELECT.*/, 'INSERT INTO memo(body,ref) SELECT id, bal::text FROM rich ORDER BY id'],
];
/** The handlers are written for SQLite. Say the same things in Postgres. */
const speak = (fn) => (c, input) => {
  const t = (f) => (sql, p = []) => {
    for (const [re, to] of SPEAK) if (re.test(sql)) sql = sql.replace(re, to);
    if (!Array.isArray(p)) { const v = []; sql = sql.replace(/:(\w+)/g, (_, k) => { v.push(p[k]); return '$' + v.length; }); p = v; }
    let i = 0;
    return f(sql.replaceAll('?', () => '$' + ++i), p);
  };
  return fn({ ...c, query: t(c.query), one: t(c.one), exec: t(c.exec) }, input);
};
const all = (hs) => Object.fromEntries(Object.entries(hs).map(([k, f]) => [k, speak(f)]));
const handlers = (auto) => ({ ...all(shop.handlers(auto)), async upsert(c, { acct }) { return (await c.exec("INSERT INTO stat VALUES($1,0,now()) ON CONFLICT DO NOTHING", [acct])).changes; }, async stale(c) { return (await c.exec("UPDATE stat SET orders=orders WHERE seen < now() - interval '3 days'")).changes; } });
const patches = (auto) => all(shop.patches(auto));

/** Everything, except values that are different every time the clock or the dice are asked. */
const LOOSE = { acct: ['touched'], ord: ['ref', 'at', 'day'], stat: ['seen'] };
async function contents(raw) {
  const out = [];
  for (const t of ['acct', 'item', 'ord', 'stat', 'slot', 'memo']) for (const [r] of (await raw.all(`SELECT to_jsonb(x) - $1::text[] FROM ${t} x`, [LOOSE[t] ?? []])).rows) out.push(t + ' ' + dump(r));
  return out.sort();
}

/** An empty database and every action again, by plain transactions. Shares no repair code. */
async function fromScratch(raw, code, line) {
  await raw.exec(schema(false));
  const effects = {}, states = {};
  for (const a of line) {
    const mine = [];
    let ids = 0, n = 0;
    const ask = async (sql, p) => {
      const mark = 's' + n++;
      await raw.exec('SAVEPOINT ' + mark);
      try { const r = await raw.all(sql, p); return { changes: r.n, rows: r.rows.map((v) => Object.fromEntries(r.cols.map((c, i) => [c, v[i]]))) }; } catch (e) { await raw.exec('ROLLBACK TO ' + mark); throw e; }
    };
    const c = { query: async (s, p) => (await ask(s, p)).rows, one: async (s, p) => (await ask(s, p)).rows[0], exec: ask, now: () => new Date(a.ts).toISOString(), random: rng(hash('rng' + a.id)), id: (x = '') => x + hash(`${a.id}/${ids++}`).toString(36), observe: async (_, args, fn) => fn(args), say() {},
      effect: (kind, payload, { key } = {}) => mine.push({ id: `${a.id}:${kind}:${key ?? mine.filter((e) => e.kind === kind).length}`, payload }) };
    await raw.exec('BEGIN');
    try { await code[a.name](c, a.input); await raw.exec('COMMIT'); for (const e of mine) effects[e.id] = dump(e.payload); states[a.id] = 'ok'; } catch (e) { await raw.exec('ROLLBACK'); states[a.id] = 'failed: ' + e.message; }
  }
  return { effects, states };
}

async function build(at, seed, auto) {
  const wipe = await openPg(at);
  await wipe.exec(schema(auto));
  await wipe.close();
  const r = rng(seed);
  let t = 1.7e12;
  const rc = await open(at, { handlers: handlers(auto), clock: () => (t += 60000) }), line = [];
  for (let i = 0, n = 5 + Math.floor(r() * 30); i < n; i++) {
    const [name, input] = r() < 0.08 ? ['upsert', { acct: 'a' + Math.floor(r() * 7) }] : r() < 0.05 ? ['stale', null] : shop.randomAction(r);
    await rc.act(name, input, { actor: 'bot' + (i % 3) }).catch((e) => { if (e.action === undefined) throw e; });
    line.push((await rc.history({ limit: 1 }))[0]);
  }
  await rc.dispatch(Object.fromEntries(['sorry', 'receipt', 'refund', 'brag', 'declined'].map((k) => [k, async () => {}])));
  return { rc, line, r };
}

test('rows as text survive the round trip', () => {
  assert.deepEqual(unrow('(raven,"Raven ""Ridge""",,"a,b","","c\\\\d")'), ['raven', 'Raven "Ridge"', null, 'a,b', '', 'c\\d']);
  assert.deepEqual([unrow('(,)'), unrow('()'), unrow('(1)'), unrow('("(1,2)",)')], [[null, null], [null], ['1'], ['(1,2)', null]]);
});

const half = (which) => async () => {
  const at = await fresh(), slow = await openPg(await fresh());
  const seen = {};
  let repairs = 0;
  for (let s = SEED + which * 1000; s < SEED + which * 1000 + RUNS; s++) {
    const { rc, line, r } = await build(at, s, false);
    const gone = new Map(), code = handlers(false);
    for (let k = 0; k < 3; k++) {
      if (line.filter((a) => !gone.has(a.id)).length < 2) break;
      const change = randomChange(r, line, gone, code, patches(false)), why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      const plan = await rc.plan(change);
      for (const [o, n] of Object.entries(plan.summary)) if (typeof n === 'number') seen[o] = (seen[o] ?? 0) + n;
      if (change.insert) { const i = plan.line.find((a) => a.inserted), p = line.findIndex((a) => a.pos > i.pos); line.splice(p < 0 ? line.length : p, 0, { ...i }); }
      await plan.apply();
      const truth = await fromScratch(slow, code, line.filter((a) => !gone.has(a.id)));
      assert.deepEqual(await contents(rc.raw), await contents(slow), why);
      assert.deepEqual(Object.fromEntries(await rc.db('SELECT id, want FROM _retcon_effects WHERE want IS NOT NULL')), truth.effects, 'effects, ' + why);
      assert.deepEqual(Object.fromEntries((await rc.db("SELECT id, state, error FROM _retcon_log WHERE ended IS NULL AND state != 'removed'")).map(([id, st, e]) => [id, st === 'ok' ? 'ok' : 'failed: ' + e])), truth.states, 'outcomes, ' + why);
      assert.deepEqual(await rc.world.unclaimed(), []);
      repairs++;
    }
    await rc.close();
  }
  await slow.close();
  console.log(`  ${repairs} repairs`, JSON.stringify(seen));
};
test('Postgres: every repair equals replaying everything from scratch (1)', { skip, concurrency: true }, half(0));
test('Postgres: every repair equals replaying everything from scratch (2)', { skip, concurrency: true }, half(1));

test('Postgres: identity ids, uuids and timestamps of everything that survives stay what they were', { skip }, async () => {
  const at = await fresh();
  for (let s = SEED + 5000; s < SEED + 5000 + RUNS; s++) {
    const { rc, line, r } = await build(at, s, true), gone = new Map();
    // Doing nothing, the slow way, must change nothing: every id, uuid and timestamp comes out as it was.
    const still = await rc.plan({ amend: { [line[0].id]: line[0].input } }, { brute: true });
    assert.deepEqual(still.rows, [], `seed ${s}: replaying the same history changed something`);
    await still.discard();
    for (let k = 0; k < 2; k++) {
      if (line.every((a) => gone.has(a.id))) break;
      const change = randomChange(r, line, gone, {}, patches(true)), why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      const quick = await rc.plan(change), brute = await rc.plan(change, { brute: true });
      // Rows that are new to the world get new ids and uuids each time they are planned. Everything else must agree exactly.
      const known = (p) => p.rows.filter((x) => x.before).map((x) => [x.table, x.key, x.after && Object.fromEntries(Object.entries(x.after))]).sort((a, b) => (dump(a) < dump(b) ? -1 : 1));
      assert.deepEqual(known(quick), known(brute), why);
      await brute.discard();
      await quick.apply();
    }
    await rc.close();
  }
});

test('Postgres: other programs write at full speed while actions run and history is repaired, and nothing of theirs is lost', { skip }, async () => {
  const at = await fresh(), setup = await openPg(at);
  await setup.exec('CREATE TABLE jar(id int PRIMARY KEY, n int NOT NULL, theirs int NOT NULL DEFAULT 0); INSERT INTO jar SELECT i, 0 FROM generate_series(1,6) i; CREATE TABLE tick(id bigserial PRIMARY KEY, who text, at timestamptz DEFAULT now())');
  const rc = await open(at, { handlers: {
    // Reads one jar and writes another, so actions depend on each other.
    async pour(c, { from, to, n }) { const j = await c.one('SELECT n FROM jar WHERE id=$1', [from]); await c.exec('UPDATE jar SET n = n + $1 WHERE id=$2', [n + (j.n % 3), to]); await c.exec("INSERT INTO tick(who) VALUES('retcon')"); return j.n; },
  } });
  const second = await open(at, { handlers: rc.handlers['pour'] && { pour: rc.handlers.pour } });
  let stop = false;
  const written = [0, 0, 0, 0];
  const others = written.map(async (_, w) => {
    const c = await openPg(at), r = rng(77 + w);
    while (!stop) {
      await c.exec('BEGIN');
      await c.all('UPDATE jar SET theirs = theirs + 1 WHERE id = $1', [1 + Math.floor(r() * 6)]);
      await c.exec("INSERT INTO tick(who) VALUES('other')");
      if (r() < 0.2) await c.exec('ROLLBACK'); else { await c.exec('COMMIT'); written[w]++; }
    }
    await c.close();
  });
  const r = rng(5), ids = [];
  for (let i = 0; i < 40; i++) {
    const go = (x) => x.act('pour', { from: 1 + Math.floor(r() * 6), to: 1 + Math.floor(r() * 6), n: 1 + Math.floor(r() * 9) });
    await Promise.all([go(rc), go(second)]);
    if (i % 10 === 9) {
      const h = (await rc.history({ limit: 1e6 })).filter((a) => a.name === 'pour' && a.state === 'ok'), a = h[Math.floor(r() * h.length)];
      ids.push(a.id);
      await (await rc.plan({ remove: [a.id] })).apply();
    }
  }
  stop = true;
  await Promise.all(others);
  await rc.settleIn();
  const total = written.reduce((a, b) => a + b, 0);
  assert.ok(total > 50, 'the others really did write');
  assert.equal((await rc.raw.all('SELECT sum(theirs)::int FROM jar')).rows[0][0], total, 'every write of the others survived the repairs');
  assert.equal((await rc.raw.all("SELECT count(*)::int FROM tick WHERE who='other'")).rows[0][0], total);
  // The log, played forward from the start, gives exactly what is in the tables.
  const now = new Map();
  for (const [c] of await rc.db('SELECT changes FROM _retcon_log WHERE ended IS NULL ORDER BY pos')) for (const [t, k, was, is] of JSON.parse(c)) {
    if (now.has(t + k)) assert.deepEqual(was, now.get(t + k), 'each change starts where the last one ended');
    now.set(t + k, is);
  }
  for (const [t, rows] of Object.entries(await rc.world.snapshot())) for (const x of rows) { const img = unrow(x); if (now.has(t + img[0])) assert.deepEqual(img, now.get(t + img[0])); }
  // And what the pours add up to is what a plain loop over the surviving ones gives.
  const jars = [0, 0, 0, 0, 0, 0, 0];
  for (const a of await rc.history({ limit: 1e6 })) if (a.name === 'pour' && !ids.includes(a.id)) jars[a.input.to] += a.input.n + (jars[a.input.from] % 3);
  assert.deepEqual((await rc.raw.all('SELECT n FROM jar ORDER BY id')).rows.flat(), jars.slice(1));
  console.log(`  ${total} writes by other programs, ${(await rc.history({ limit: 1e6 })).length} actions on record, ${ids.length} repairs in the middle of it`);
  await second.close(); await rc.close();
});

test('Postgres: history carries on when somebody adds a column, and stops when they drop one', { skip }, async () => {
  const url = await fresh(), rc = await open(url, { schema: "CREATE TABLE place(id text PRIMARY KEY, day int, at timestamptz DEFAULT now()); INSERT INTO place VALUES('ridge',1),('gully',2),('tarn',3)", handlers: {
    set: (c, { id, day }) => c.exec('UPDATE place SET day=$1 WHERE id=$2', [day, id]).then(() => null),
    async copy(c, { id }) { const x = await c.one("SELECT * FROM place WHERE id='ridge'"); await c.exec('INSERT INTO place VALUES($1,$2)', [id, Number(x.day) + 1]); },
    gone: (c, { id }) => c.exec('DELETE FROM place WHERE id=$1', [id]).then(() => null) } });
  const other = await openPg(url), all = async () => (await other.all('SELECT id, day, colour, size FROM place ORDER BY id')).rows.map((r) => r.join(' '));
  await rc.act('set', { id: 'ridge', day: 5 });
  await rc.act('copy', { id: 'camp' });
  await rc.act('gone', { id: 'tarn' });
  await other.exec("ALTER TABLE place ADD COLUMN colour text NOT NULL DEFAULT 'grey'; UPDATE place SET colour='red' WHERE id='camp'; CREATE TABLE extra(id int PRIMARY KEY)");
  await other.exec("UPDATE place SET day=9 WHERE id='gully'");
  await rc.act('set', { id: 'camp', day: 7 });
  await rc.migrate('ALTER TABLE place ADD COLUMN size int');
  assert.deepEqual(await all(), ['camp 7 red ', 'gully 9 grey ', 'ridge 5 grey ']);
  const p = await rc.plan({ remove: [1, 3] });
  assert.equal(p.entries.find((e) => e.name === 'copy').error, null);
  await p.apply();
  assert.deepEqual(await all(), ['camp 7 red ', 'gully 9 grey ', 'ridge 1 grey ', 'tarn 3 grey ']);
  await (await rc.plan({ back: 1 })).apply();
  assert.deepEqual(await all(), ['camp 7 red ', 'gully 9 grey ', 'ridge 5 grey ']);
  await other.exec('ALTER TABLE place DROP COLUMN day');
  await assert.rejects(rc.plan({ remove: [1] }), /can no longer be repaired/);
  await other.close(); await rc.close();
});
