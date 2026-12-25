import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { open } from '../src/index.js';
import { studio } from '../src/studio.js';

const CLI = new URL('../src/cli.js', import.meta.url).pathname;
const file = () => join(mkdtempSync(join(tmpdir(), 'retcon-test-')), 'app.db');
const run = (...args) => new Promise((ok) => execFile(process.execPath, [CLI, ...args], (e, out, err) => ok({ code: e?.code ?? 0, out, err })));
const APP = `CREATE TABLE product(id TEXT PRIMARY KEY, price REAL, stock INTEGER); INSERT INTO product VALUES('grinder',389,10),('mug',14,50);
  CREATE TABLE refund(id INTEGER PRIMARY KEY, who TEXT, amount REAL, at TEXT);`;
function existing() { const f = file(), db = new DatabaseSync(f); db.exec(APP); db.close(); return f; }

const agents = [];
after(() => agents.forEach((p) => p.kill())); // or a failed test would wait for them forever

/** A tiny MCP client. */
function agent(f, name, ...more) {
  const p = spawn(process.execPath, [CLI, 'mcp', f, '--as', name, ...more], { stdio: ['pipe', 'pipe', 'inherit'] });
  agents.push(p);
  const waiting = new Map();
  let n = 0;
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  const rpc = (method, params) => new Promise((ok) => { const id = ++n; waiting.set(id, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { rpc, use: async (tool, args) => { const { result } = await rpc('tools/call', { name: tool, arguments: args }); return { text: result.content[0].text, bad: !!result.isError }; }, stop: () => new Promise((ok) => { p.on('close', ok); p.stdin.end(); }) };
}

test('refuses to watch a database by accident', async () => {
  const f = existing();
  const r = await run('log', f);
  assert.equal(r.code, 1);
  assert.match(r.err, /not watching/);
  assert.equal((await run('undo', f + 'x', '1')).code, 1);
  assert.match((await run('init', f)).out, /Watching 2 table/);
});

test('agents over MCP: a wrong price, a refund decided from it, and the question that follows', async () => {
  const f = existing();
  await run('init', f);
  const pricing = agent(f, 'Pricing agent'), support = agent(f, 'Support agent', '--task', 'Handle price complaints'), stock = agent(f, 'Stock agent');
  assert.equal((await pricing.rpc('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'retcon');
  assert.equal((await pricing.rpc('tools/list')).result.tools.some((t) => t.name === 'repair'), false, 'agents cannot rewrite history unless allowed');
  assert.equal((await pricing.rpc('nope')).error.code, -32601);
  await pricing.use('change', { sql: "UPDATE product SET price=38.9 WHERE id='grinder'", why: 'New supplier list' });
  await support.use('look', { sql: "SELECT price FROM product WHERE id='grinder'" });
  const w = await support.use('change', { sql: "INSERT INTO refund(who,amount,at) VALUES('Dana', 350.10, :now)", why: 'Price match for Dana' });
  assert.deepEqual([w.bad, JSON.parse(w.text)], [false, { action: 3, changes: 1, id: 1 }]);
  await support.use('send', { kind: 'email', payload: { to: 'Dana', text: 'You get $350.10 back' }, why: 'Tell Dana' });
  await stock.use('look', { sql: "SELECT stock FROM product WHERE id='mug'" });
  await stock.use('change', { sql: "UPDATE product SET stock=stock+5 WHERE id='mug'", why: 'Delivery' });
  assert.match((await stock.use('change', { sql: 'DROP TABLE product', why: 'x' })).text, /Not allowed/);
  assert.match((await stock.use('look', { sql: 'DELETE FROM product' })).text, /look is for reading/);
  // What a model gets wrong is said, and nothing is done.
  assert.match((await stock.use('change', { sql: "UPDATE product SET stock=? WHERE id='mug'", why: 'x' })).text, /needs 1 value .* got 0/);
  assert.match((await stock.use('change', { sql: "UPDATE product SET stock=:n WHERE id='mug'", why: 'x', params: { m: 1 } })).text, /no value for :n/);
  assert.match((await stock.use('change', { sql: "UPDATE product SET stock=:n WHERE id='mug'", why: 'x', parameters: { n: 1 } })).text, /change has no "parameters"/);
  assert.match((await stock.use('change', { sql: "UPDATE product SET stock=1 WHERE id='mug'" })).text, /change needs "why"/);
  assert.match((await stock.use('send', { kind: 'email', payload: 'hello', why: 'x' })).text, /"payload" must be an object/);
  assert.match((await stock.use('change', { sql: 'DELETE FROM _retcon_log', why: 'x' })).text, /can be read, but not changed/);
  assert.match((await stock.use('look', { sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT i FROM n' })).text, /more than 1,000,000 rows/);
  const wide = (await stock.use('look', { sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<150) SELECT i, printf('%5000d', i) t FROM n" })).text;
  assert.ok(wide.length < 21000 && /1\d\d more rows not shown/.test(wide), wide.slice(-100));
  assert.match((await stock.use('tables', {})).text, /^product\(id TEXT PRIMARY KEY, price REAL, stock INTEGER\)$/m);
  await Promise.all([pricing.stop(), stock.stop()]);

  const what = await run('undo', f, '1');
  assert.match(what.out, /2 need a decision/);
  assert.match(what.out, /price: 38\.9 → 389/);
  assert.equal(new DatabaseSync(f).prepare("SELECT price FROM product WHERE id='grinder'").get().price, 38.9, 'a preview changes nothing');
  assert.match((await run('undo', f, '1', '--apply', '--reason', 'misread price list')).out, /This is repair 1/);

  const db = new DatabaseSync(f);
  assert.deepEqual({ ...db.prepare("SELECT price, stock FROM product WHERE id='grinder'").get() }, { price: 389, stock: 10 });
  assert.equal(db.prepare("SELECT stock FROM product WHERE id='mug'").get().stock, 55, 'the stock agent keeps its work');
  const q = await support.use('open_questions', {});
  assert.match(q.text, /Handle price complaints[\s\S]*389[\s\S]*38\.9/);
  const ids = [...q.text.matchAll(/^(?:Action |#)(\d+)/gm)].map((m) => Number(m[1]));
  assert.equal(ids.length, 2);
  assert.match((await support.use('open_questions', { action: ids[1] })).text, /send this email: \{"to":"Dana"/);
  const other = agent(f, 'Other agent');
  assert.equal((await other.use('open_questions', {})).text, 'None.');
  assert.match((await other.use('decide', { action: ids[0], verdict: 'keep', reason: 'x' })).text, /for Support agent/);
  assert.match((await other.use('show', { action: 1 })).text, /New supplier list[^]*taken out|removed/);
  await other.stop();
  assert.match((await support.use('decide', { action: ids[1], verdict: 'replace', input: { amont: 12 }, reason: 'x' })).text, /was not given "amont"/);
  await support.use('decide', { action: ids[0], verdict: 'drop', reason: 'The price never fell' });
  assert.equal(db.prepare('SELECT count(*) n FROM refund').get().n, 0);
  assert.equal((await support.use('decide', { action: ids[1], verdict: 'drop', reason: 'No refund, no email' })).bad, false);
  assert.equal((await support.use('open_questions', {})).text, 'None.');
  await support.stop();
});

test('the --ask command answers for the agent', async () => {
  const f = existing();
  await run('init', f);
  const a = agent(f, 'A'), b = agent(f, 'B');
  await a.use('change', { sql: "UPDATE product SET price=1 WHERE id='mug'", why: 'oops' });
  await b.use('look', { sql: "SELECT price FROM product WHERE id='mug'" });
  await b.use('change', { sql: "INSERT INTO refund(who,amount) VALUES('Ed', 13)", why: 'Price match' });
  await b.use('change', { sql: "INSERT INTO refund(who,amount) VALUES('Bo', 5)", why: 'Late' });
  await Promise.all([a.stop(), b.stop()]);
  // With --only-related nobody is asked about Bo.
  assert.match((await run('undo', f, '1', '--ask', `${process.execPath} -e "process.stdin.resume().on('end',()=>console.log(JSON.stringify({verdict:'drop'})))"`, '--only-related')).out, /1 would not have been done/);
  assert.match((await run('undo', f, '1', '--ask', `${process.execPath} -e "process.stdin.resume().on('end',()=>console.log(JSON.stringify({verdict:'drop'})))"`)).out, /2 would not have been done/);
  const brain = `${process.execPath} -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('Sure! '+JSON.stringify(s.includes('14')&&s.includes('(\\'Ed')?{verdict:'replace',input:{sql:'INSERT INTO refund(who,amount) VALUES(?,?)',params:['Ed',0]},reason:'price is 14'}:{verdict:'keep'})))"`;
  assert.match((await run('undo', f, '1', '--ask', brain, '--apply')).out, /price is 14/);
  assert.deepEqual({ ...new DatabaseSync(f).prepare('SELECT who, amount FROM refund').get() }, { who: 'Ed', amount: 0 });
});

test('changes made by programs that never heard of Retcon are recorded and kept', async () => {
  const f = existing(), rc = await open(f, { handlers: { reprice: (c, { id, price }) => c.exec('UPDATE product SET price=? WHERE id=?', [price, id]).then(() => null) } });
  await rc.act('reprice', { id: 'grinder', price: 38.9 });
  const other = new DatabaseSync(f);
  other.exec("PRAGMA busy_timeout=2000; UPDATE product SET stock=7 WHERE id='grinder'; INSERT INTO product VALUES('pot',50,1)");
  await rc.act('reprice', { id: 'mug', price: 15 });
  assert.deepEqual((await rc.history()).map((a) => a.name), ['reprice', '@outside', 'reprice']);
  const p = await rc.plan({ remove: [1] });
  assert.equal(p.summary.held ?? 0, 0);
  other.exec("UPDATE product SET stock=8 WHERE id='mug'"); // arrives while the preview is open
  await p.apply();
  assert.deepEqual(rc.raw.all('SELECT * FROM product ORDER BY id').rows, [['grinder', 389, 7], ['mug', 15, 8], ['pot', 50, 1]]);
  await rc.close();
});

test('a hand edit on top of a value that changes is flagged, not lost', async () => {
  const f = existing(), rc = await open(f, { handlers: { set: (c, { price }) => c.exec("UPDATE product SET price=? WHERE id='mug'", [price]).then(() => null) } });
  await rc.act('set', { price: 1 });
  new DatabaseSync(f).exec("UPDATE product SET price=2 WHERE id='mug'");
  const p = await rc.plan({ remove: [1] });
  assert.equal(p.summary.held, 1);
  await p.apply();
  assert.equal(rc.raw.all("SELECT price FROM product WHERE id='mug'").rows[0][0], 2);
  assert.match((await rc.held())[0].reason, /set by hand/);
  await rc.close();
});

test('studio: works with the key, and only from this computer', async () => {
  const f = existing();
  new DatabaseSync(f).exec("ALTER TABLE product ADD COLUMN name TEXT; UPDATE product SET name='Grinder' WHERE id='grinder'; CREATE TABLE part(id INTEGER PRIMARY KEY, product_id TEXT, maker_id INT)");
  const rc = await open(f, { handlers: { set: (c, { price }) => c.exec("UPDATE product SET price=? WHERE id='mug'", [price]).then(() => null) } });
  await rc.act('set', { price: 1 });
  const { url, server } = await studio(rc, { file: f, quiet: true }), at = new URL(url), key = at.hash.slice(1);
  const post = (name, body, headers = { 'x-retcon-key': key }) => fetch(`${at.origin}/api/${name}`, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post('overview', {}, {})).status, 403);
  assert.equal((await fetch(`${at.origin}/../package.json`)).status, 404);
  assert.equal((await fetch(at.origin)).status, 200);
  const home = await (await post('overview', {})).json();
  assert.deepEqual([home.size, home.names.refs, home.names.rows.product[0]], [1, { product_id: 'product' }, { key: 'grinder', name: 'Grinder', text: 'Grinder, 389, 10' }]);
  assert.equal((await (await post('plan', { change: { remove: [1] } })).json()).rows[0].after.price, 14);
  assert.equal((await post('plan', { change: { remove: [99] } })).status, 400);
  await post('plan', { change: { remove: [1] } });
  assert.equal((await (await post('apply', { reason: 'test' })).json()).rev, 1);
  server.close(); await rc.close();
});

test('history carries on across new tables and added columns, and stops at other schema changes', async () => {
  const f = existing(), rc = await open(f, { handlers: {
    set: (c, { id, price }) => c.exec('UPDATE product SET price=? WHERE id=?', [price, id]).then(() => null),
    async add(c, { id }) { const { price } = await c.one("SELECT * FROM product WHERE id='mug'"); await c.exec('INSERT INTO product VALUES(?,?,?)', [id, price + 1, 0]); return price; },
    gone: (c, { id }) => c.exec('DELETE FROM product WHERE id=?', [id]).then(() => null) } });
  const all = () => rc.raw.all('SELECT * FROM product ORDER BY id').rows;
  await rc.act('set', { id: 'mug', price: 1 });
  await rc.act('add', { id: 'pot' });
  await rc.act('add', { id: 'cup' });
  await rc.act('gone', { id: 'grinder' });
  // Somebody else's migration, behind our back: a column, a value in it for one row, and an edit on the way.
  new DatabaseSync(f).exec("ALTER TABLE product ADD COLUMN colour TEXT NOT NULL DEFAULT 'grey'; UPDATE product SET colour='red' WHERE id='pot'; UPDATE product SET stock=9 WHERE id='cup'; CREATE TABLE extra(id INTEGER PRIMARY KEY, x)");
  await rc.act('set', { id: 'cup', price: 7 });
  await rc.migrate('ALTER TABLE product ADD COLUMN size INT');
  assert.deepEqual(all(), [['cup', 7, 9, 'grey', null], ['mug', 1, 50, 'grey', null], ['pot', 2, 0, 'red', null]]);
  const p = await rc.plan({ remove: [1, 4] });
  assert.deepEqual(p.entries.map((e) => [e.id, e.outcome]), [[1, 'removed'], [2, 'changed'], [3, 'changed'], [4, 'removed'], [5, 'adjusted'], [6, 'stands']].filter(([id]) => p.entries.some((e) => e.id === id)));
  await p.apply();
  assert.deepEqual(all(), [['cup', 7, 9, 'grey', null], ['grinder', 389, 10, 'grey', null], ['mug', 14, 50, 'grey', null], ['pot', 15, 0, 'red', null]]);
  await (await rc.plan({ back: 1 })).apply();
  assert.deepEqual(all(), [['cup', 7, 9, 'grey', null], ['mug', 1, 50, 'grey', null], ['pot', 2, 0, 'red', null]]);

  await rc.migrate('ALTER TABLE product RENAME COLUMN stock TO left_over');
  await assert.rejects(rc.plan({ remove: [1] }), /can no longer be repaired/);
  await rc.act('set', { id: 'mug', price: 5 });
  await (await rc.plan({ remove: [(await rc.history()).at(-1).id] })).apply();
  assert.equal(all()[1][1], 1);
  await rc.close();
});

test('rows keep their place, so an unordered SELECT still gives the same answer', async () => {
  const rc = await open(':memory:', { schema: "CREATE TABLE s(id TEXT PRIMARY KEY, n INT); INSERT INTO s VALUES('c',1),('a',1),('b',1)", handlers: {
    set: (c, { id, n }) => c.exec('UPDATE s SET n=? WHERE id=?', [n, id]).then(() => null), add: (c, { id }) => c.exec('INSERT INTO s VALUES(?,1)', [id]).then(() => null), read: (c) => c.query('SELECT id, length(n) l FROM s') } });
  await rc.act('set', { id: 'a', n: 5 }); await rc.act('read');
  for (const id of ['z', 'd', 'y']) await rc.act('add', { id });
  await rc.act('set', { id: 'c', n: 2 }); await rc.act('read');
  const p = await rc.plan({ remove: [1] });
  assert.deepEqual(p.entries.map((e) => e.outcome), ['removed', 'stands', 'stands'], 'the two reads; nothing else could tell');
  await p.apply();
  assert.deepEqual(rc.raw.all('SELECT * FROM s').rows.map((r) => r[0]), ['c', 'a', 'b', 'z', 'd', 'y']);
  await rc.close();
});

test('an open question stays open, and keeps what the agent first saw, when another repair passes over it', async () => {
  const rc = await open(':memory:', { schema: "CREATE TABLE fact(id TEXT PRIMARY KEY, says TEXT, n INT); INSERT INTO fact VALUES('a','old',0),('b','old',0); CREATE TABLE note(id INTEGER PRIMARY KEY, text TEXT)" });
  const one = await rc.session({ actor: 'One' }), two = await rc.session({ actor: 'Two' });
  await one.do("UPDATE fact SET says='wrong' WHERE id='a'");
  await one.do("UPDATE fact SET n=n+1 WHERE id='b'");
  await two.look('SELECT says FROM fact WHERE id=?', ['a']);
  await two.do("UPDATE fact SET n=n+10 WHERE id='b'");
  await (await rc.plan({ amend: { 1: { sql: "UPDATE fact SET says='right' WHERE id='a'", params: [] } } })).apply();
  assert.deepEqual((await rc.held()).map((h) => h.id), [4]);
  assert.deepEqual((await rc.held())[0].brief.seen[0].sawBefore, [{ says: 'wrong' }]);
  await (await rc.plan({ amend: { 2: { sql: "UPDATE fact SET n=n+2 WHERE id='b'", params: [] } } })).apply();
  assert.deepEqual((await rc.held()).map((h) => h.id), [4], 'only the sums under it moved, so it is still open');
  await (await rc.plan({ amend: { 1: { sql: "UPDATE fact SET says='truly right' WHERE id='a'", params: [] } } })).apply();
  assert.deepEqual([(await rc.held())[0].brief.seen[0].saw, (await rc.held())[0].brief.seen[0].sawBefore], [[{ says: 'truly right' }], [{ says: 'wrong' }]]);
  await rc.decide(4, { verdict: 'keep' });
  assert.deepEqual(await rc.held(), []);
  await rc.close();
});

/** Two agents on a film shoot. The first one misreads a permit. */
async function film() {
  const f = file(), db = new DatabaseSync(f);
  db.exec("CREATE TABLE location(id INTEGER PRIMARY KEY, name TEXT, day TEXT); CREATE TABLE shoot(id INTEGER PRIMARY KEY, location INT REFERENCES location(id), day TEXT); INSERT INTO location(name) VALUES('Harbour'),('Library')");
  db.close();
  await run('init', f);
  const as = (who) => (cmd, ...x) => run(cmd, f, ...x, '--as', who, '--session', who);
  const scout = as('Scout'), planner = as('Planner');
  await scout('do', "UPDATE location SET day='16 June' WHERE id=1", '--why', 'Harbour permit');
  await planner('look', 'SELECT * FROM location');
  await planner('do', "INSERT INTO shoot(location,day) VALUES(1,'16 June')", '--why', 'Shoot the harbour');
  await planner('do', "INSERT INTO shoot(location,day) VALUES(2,'1 July')", '--why', 'Shoot the library');
  await planner('do', 'UPDATE nothere SET x=1');
  await planner('send', 'email', '{"to":"crew","text":"Harbour on 16 June"}');
  return { f, all: (sql) => { const d = new DatabaseSync(f); try { return d.prepare(sql).all().map((r) => Object.values(r)); } finally { d.close(); } } };
}
const RIGHT = `{"sql":"UPDATE location SET day='26 June' WHERE id=1"}`;

test('after a repair: related questions first, honest letters, answers in the format that was asked for', async () => {
  const { f, all } = await film();
  assert.match((await run('letters', f)).out, /1 message\(s\) have not been sent yet/);
  assert.match((await run('deliver', f, 'email', '--with', 'cat')).out, /1 sent/);
  const bad = await run('amend', f, '1', '{"sql":"UPDATE location SET dya=1"}', '--apply');
  assert.deepEqual([bad.code, /does not work/.test(bad.err), all('SELECT day FROM location WHERE id=1')], [1, true, [['16 June']]]);
  assert.match((await run('amend', f, '1', RIGHT, '--apply')).out, /Still to do: 3 decisions/);
  const q = (await run('questions', f)).out;
  assert.ok(q.indexOf('#6') < q.indexOf('mention nothing') && q.indexOf('#4') > q.indexOf('mention nothing'), q);
  assert.doesNotMatch(q, /#5/, 'a step that failed is not a decision');
  assert.match((await run('letters', f)).out, /3 decision\(s\) are still open/);
  assert.match((await run('decide', f, 'unrelated', 'keep')).out, /Decided #4[^]*2 decisions/);
  assert.match((await run('decide', f, '3', `{"verdict":"replace","input":{"sql":"INSERT INTO shoot(location,day) VALUES(1,'26 June')"},"reason":"moved"}`)).out, /1 decision /);
  await run('decide', f, '6', '{"kind":"email","payload":{"to":"crew","text":"Harbour on 26 June"}}');
  assert.match((await run('letters', f)).out, /[Ww]ent out wrong[^]*16 June[^]*26 June/);
  assert.deepEqual(all('SELECT day FROM shoot'), [['26 June'], ['1 July']]);

  assert.match((await run('back', f, '1', '--apply')).out, /Nothing left to put right/);
  assert.deepEqual([all('SELECT day FROM shoot'), all('SELECT day FROM location WHERE id=1')], [[['16 June'], ['1 July']], [['16 June']]]);
});

test('questions close by themselves when what the agent saw is back to what it was', async () => {
  for (const [there, back] of [[['amend', '1', RIGHT], ['back', '1']], [['undo', '1'], ['restore', '1']]]) {
    const { f, all } = await film(), was = all('SELECT * FROM shoot');
    await run(there[0], f, ...there.slice(1), '--apply');
    assert.match((await run('status', f)).out, /3 decisions/);
    assert.match((await run(back[0], f, ...back.slice(1), '--apply')).out, /Nothing left to put right/);
    assert.deepEqual(all('SELECT * FROM shoot'), was);
  }
});

test('many programs at once wait for each other instead of failing', async () => {
  const f = existing();
  await run('init', f);
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => run('do', f, "UPDATE product SET stock=stock+1 WHERE id='mug'", '--as', 'A' + i, '--session', 's' + i)));
  assert.deepEqual(all.filter((r) => r.code), []);
  assert.equal(new DatabaseSync(f).prepare("SELECT stock FROM product WHERE id='mug'").get().stock, 58);
});

test('messages without a key are known by who they are for', async () => {
  const rc = await open(':memory:', { schema: "CREATE TABLE crew(who TEXT PRIMARY KEY, day INT); INSERT INTO crew VALUES('Ines',1),('Lena',1),('Marta',1)", handlers: {
    drop: (c, { who }) => c.exec('DELETE FROM crew WHERE who=?', [who]).then(() => null),
    async tell(c) { for (const { who, day } of await c.query('SELECT * FROM crew ORDER BY who')) c.effect('email', { to: who, day }); c.effect('log', 'told'); c.effect('log', 'told'); } } });
  await rc.act('drop', { who: 'nobody' });
  await rc.act('tell');
  await rc.dispatch({ email: async () => {}, log: async () => {} });
  await (await rc.plan({ amend: { 1: { who: 'Lena' } } })).apply();
  assert.deepEqual((await rc.amends()).map((l) => [l.type, l.sent]), [['retract', { to: 'Lena', day: 1 }]]);
  await rc.close();
});

test('forget leaves nothing behind', async () => {
  const { f, all } = await film();
  assert.match((await run('forget', f)).out, /Add --apply/);
  await run('forget', f, '--apply');
  assert.deepEqual(all("SELECT name FROM sqlite_schema WHERE name LIKE '%retcon%'"), []);
  assert.equal(all('SELECT * FROM shoot').length, 2);
});

test('history can be shortened, except for what is still open', async () => {
  let now = 1.7e12;
  const rc = await open(':memory:', { schema: "CREATE TABLE owl(id INTEGER PRIMARY KEY, grams INT); INSERT INTO owl VALUES(1,400),(2,500)", clock: () => (now += 1000) });
  const at = async (n) => (await rc.action(n)).ts, left = async () => (await rc.history()).map((a) => a.id);
  const desk = await rc.session({ actor: 'Desk' }), s = await rc.session({ actor: 'S' });
  await desk.do('UPDATE owl SET grams=410 WHERE id=1');                       // 1
  await desk.do('UPDATE owl SET grams=510 WHERE id=2');                       // 2
  await s.look('SELECT grams FROM owl WHERE id=2');                           // 3
  await s.do('UPDATE owl SET grams=511 WHERE id=2');                          // 4
  await desk.do('UPDATE owl SET grams=412 WHERE id=1');                       // 5
  await desk.do('UPDATE owl SET grams=grams+1 WHERE id=1');                   // 6
  await (await rc.plan({ amend: { 1: await rc.correct(1, { grams: 409 }) } })).apply();
  await (await rc.plan({ amend: { 2: await rc.correct(2, { grams: 520 }) } })).apply();
  assert.deepEqual(await rc.shorten({ before: await at(6) }), { gone: 2, stay: 4, waits: true });
  assert.deepEqual(await left(), [1, 2, 3, 4, 5, 6], 'nothing is gone yet');
  await rc.decide(4, { verdict: 'keep' });
  assert.deepEqual(await rc.shorten({ before: await at(5), apply: true }), { gone: 4, stay: 2, waits: false });
  assert.deepEqual(await left(), [5, 6]);
  await assert.rejects(rc.plan({ remove: 4 }), /no action 4/);
  await assert.rejects(rc.plan({ back: 1 }), /can no longer be undone/);
  const { rev } = await (await rc.plan({ amend: { 5: await rc.correct(5, { grams: 420 }) } })).apply();
  assert.deepEqual(rc.raw.all('SELECT grams FROM owl ORDER BY id').rows, [[421], [511]]);
  await (await rc.plan({ back: rev })).apply();
  assert.deepEqual(rc.raw.all('SELECT grams FROM owl ORDER BY id').rows, [[413], [511]]);
  assert.deepEqual(await rc.shorten({ before: Infinity, apply: true }), { gone: 1, stay: 1, waits: false }, 'the last one stays, for its number');
  await desk.do('UPDATE owl SET grams=1 WHERE id=1');
  assert.deepEqual(await left(), [6, 7]);
});

test('several questions can get the same few words, and none does if one of them cannot', async () => {
  const { f, all } = await film();
  await run('deliver', f, 'email', '--with', 'cat');
  await run('amend', f, '1', '{"16 June":"26 June"}', '--apply');
  assert.match((await run('decide', f, '3', '6', '{"Harbour":"Port"}')).err, /Action 3 was not given "Harbour"/);
  assert.match((await run('decide', f, '3', '6', RIGHT)).err, /only be for one action/);
  assert.match((await run('status', f)).out, /3 decisions/);
  assert.match((await run('decide', f, '3', '6', '{"16 June":"26 June"}')).out, /Decided #3, #6/);
  assert.match((await run('letters', f)).out, /Harbour on 16 June[^]*Harbour on 26 June/);
  assert.deepEqual(all('SELECT day FROM shoot'), [['26 June'], ['1 July']]);
});

test('--ask answers what is already open, oldest first, and says what an answer looks like', async () => {
  const { f, all } = await film();
  await run('amend', f, '1', '{"16 June":"26 June"}', '--apply');
  assert.match((await run('questions', f, '--ask', 'echo {}')).err, /has to print \{"verdict":"keep"\}/);
  const brain = `${process.execPath} -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify(/decided to[^]*16 June/.test(s.split('After this')[0])?{verdict:'replace',input:{'16 June':'26 June'},reason:'moved'}:{verdict:'keep'})))"`;
  assert.match((await run('questions', f, '--ask', brain)).out, /#3 .*replace\. moved[^]*#4 .*keep[^]*#6 .*replace[^]*waiting to be sent/);
  assert.deepEqual(all('SELECT day FROM shoot'), [['26 June'], ['1 July']]);
  assert.match((await run('outbox', f)).out, /Harbour on 26 June/);
});
