// The second round of cases that were once wrong, found by three more testers. Same rules as found.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';

const run = { async run(c, list) { const out = []; for (const [s, p = []] of list) out.push(/^\s*select/i.test(s) ? await c.query(s, p) : await c.exec(s, p)); return out.length; } };
const make = (schema, handlers = {}, more = {}) => { let t = 1.7e12; return open(':memory:', { schema, handlers: { ...run, ...handlers }, clock: () => (t += 1000), ...more }); };
const sql = (...l) => ['run', l.map((s) => [s])];
const repair = async (rc, change) => (await rc.plan(change)).apply();
const all = (rc, s) => rc.raw.all(s).rows;
const plain = (x) => JSON.parse(JSON.stringify(x));
const check = (what, expected, actual) => assert.deepEqual(plain(actual), plain(expected), what);

test('an outside REPLACE that puts the same values back is no change', async () => {
  const rc = await make("CREATE TABLE cfg(k TEXT PRIMARY KEY, n INT); INSERT INTO cfg VALUES('rate', 7); CREATE TABLE z(k TEXT PRIMARY KEY, n INT); INSERT INTO z VALUES('z', 0); CREATE TABLE r(id INTEGER PRIMARY KEY, total INT)");
  await rc.act(...sql("UPDATE z SET n=100"));
  await rc.act(...sql("INSERT INTO r SELECT 1, coalesce((SELECT n FROM cfg WHERE k='rate'), -1) + (SELECT n FROM z)"));
  rc.raw.exec("INSERT OR REPLACE INTO cfg VALUES('rate', 7)");
  await rc.act(...sql('SELECT 1'));
  check('nothing was changed by the other program', [], ((await rc.action(3)).changes ?? []).filter(([, , b, a]) => JSON.stringify(b) !== JSON.stringify(a)));
  await repair(rc, { remove: [1] });
  check('total without action 1 = 7 + 0', [[1, 7]], all(rc, 'SELECT * FROM r'));
});

test('an outside UPDATE OR REPLACE removes the row in its way', async () => {
  const rc = await make("CREATE TABLE p(k TEXT PRIMARY KEY, slot INT UNIQUE, n INT); INSERT INTO p VALUES('a',1,1),('b',2,10); CREATE TABLE r(id INTEGER PRIMARY KEY, total INT)");
  await rc.act(...sql("UPDATE p SET n=5 WHERE k='a'"));
  await rc.act(...sql('INSERT INTO r SELECT 1, sum(n) FROM p'));
  rc.raw.exec("UPDATE OR REPLACE p SET slot=2 WHERE k='a'");
  await rc.act(...sql('SELECT 1'));
  check('the change from outside includes the removal of b', ['a', 'b'], (await rc.action(3)).changes.map((c) => c[1]).sort());
  await repair(rc, { remove: [1] });
  check('total without action 1 = 1 + 10', [[1, 11]], all(rc, 'SELECT * FROM r'));
});

test('partial, collated and computed unique indexes', async () => {
  for (const index of ['CREATE UNIQUE INDEX u ON p(mail) WHERE act=1', 'CREATE UNIQUE INDEX u ON p(mail COLLATE NOCASE)']) {
    const rc = await make(`CREATE TABLE p(k TEXT PRIMARY KEY, mail TEXT, act INT, n INT); ${index}; INSERT INTO p VALUES('a','a@x',1,1),('b','b@x',1,10); CREATE TABLE r(id INTEGER PRIMARY KEY, total INT)`);
    await rc.act(...sql("UPDATE p SET n=5 WHERE k='a'"));
    await rc.act(...sql('INSERT INTO r SELECT 1, sum(n) FROM p'));
    rc.raw.exec(`INSERT OR REPLACE INTO p VALUES('c','${/NOCASE/.test(index) ? 'B@x' : 'b@x'}',1,3)`);
    await rc.act(...sql('SELECT 1'));
    check(index + ': b was removed, c added', ['b', 'c'], (await rc.action(3)).changes.map((c) => c[1]).sort());
    await repair(rc, { remove: [1] });
    check('total without action 1 = 1 + 10', [[1, 11]], all(rc, 'SELECT * FROM r'));
  }
});

test('OR IGNORE and upserts keep their ids', async () => {
  for (const ins of ["INSERT OR IGNORE INTO o(n) VALUES(?)", "INSERT INTO o(n) VALUES(?) ON CONFLICT(n) DO UPDATE SET n=excluded.n"]) {
    const rc = await make('CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT UNIQUE); CREATE TABLE line(n TEXT PRIMARY KEY, o INT); CREATE TABLE audit(n TEXT PRIMARY KEY, o INT); CREATE TRIGGER t AFTER INSERT ON o BEGIN INSERT INTO audit VALUES(NEW.n, NEW.id); END;',
      { async order(c, n) { await c.query('SELECT count(*) FROM o'); await c.exec(ins, [n]); const { id } = await c.one('SELECT last_insert_rowid() id'); await c.exec('INSERT INTO line VALUES(?,?)', [n, id]); } });
    for (const n of ['A', 'B', 'C']) await rc.act('order', n);
    await repair(rc, { remove: [1] });
    check(ins, { o: [[2, 'B'], [3, 'C']], line: [['B', 2], ['C', 3]], audit: [['B', 2], ['C', 3]] }, { o: all(rc, 'SELECT * FROM o'), line: all(rc, 'SELECT * FROM line'), audit: all(rc, 'SELECT * FROM audit') });
  }
});

test('ids made by triggers', async () => {
  const P = 'INTEGER PRIMARY KEY AUTOINCREMENT', cases = {
    'last_insert_rowid() inside a trigger': [`CREATE TABLE o(id ${P}, n TEXT, a INT); CREATE TABLE au(id ${P}, w TEXT); CREATE TRIGGER q AFTER INSERT ON o BEGIN INSERT INTO au(w) VALUES(NEW.n); UPDATE o SET a=last_insert_rowid() WHERE id=NEW.id; END;`, "INSERT INTO o(n) VALUES('a')", 'SELECT o.id, au.id IS NOT NULL FROM o LEFT JOIN au ON au.id=o.a'],
    'insert into a view': [`CREATE TABLE o(id ${P}, n TEXT); CREATE TABLE au(k TEXT PRIMARY KEY, o INT); CREATE VIEW v AS SELECT n FROM o; CREATE TRIGGER vi INSTEAD OF INSERT ON v BEGIN INSERT INTO o(n) VALUES(NEW.n); END; CREATE TRIGGER q AFTER INSERT ON o BEGIN INSERT INTO au VALUES(NEW.n,NEW.id); END;`, "INSERT INTO v VALUES('a')", 'SELECT au.o, o.id IS NOT NULL FROM au LEFT JOIN o ON o.id=au.o'],
    'trigger adds a second row to the same table': [`CREATE TABLE o(id ${P}, n TEXT); CREATE TABLE au(k TEXT PRIMARY KEY, o INT); CREATE TRIGGER q AFTER INSERT ON o BEGIN INSERT INTO au VALUES(NEW.n,NEW.id); END; CREATE TRIGGER s AFTER INSERT ON o WHEN NEW.n='a' BEGIN INSERT INTO o(n) VALUES('kid'); END;`, "INSERT INTO o(n) VALUES('a')", 'SELECT au.o, o.n=au.k FROM au LEFT JOIN o ON o.id=au.o ORDER BY 1'],
  };
  for (const [t, [schema, ins, q]] of Object.entries(cases)) {
    const rc = await make('CREATE TABLE z(a INTEGER PRIMARY KEY, b INT); INSERT INTO z VALUES(1,0);' + schema);
    await rc.act(...sql('UPDATE z SET b=1'));
    await rc.act(...sql('SELECT b FROM z', ins)); // has to run again when action 1 goes, but inserts exactly the same
    const was = all(rc, q);
    await repair(rc, { remove: [1] });
    check(t, was, all(rc, q));
  }
});

test('an ignored row does not use up an id', async () => {
  const rc = await make('CREATE TABLE o(id INTEGER PRIMARY KEY AUTOINCREMENT, n TEXT UNIQUE)');
  await rc.act(...sql("INSERT INTO o(n) VALUES('a')"));
  await rc.act(...sql("INSERT OR IGNORE INTO o(n) VALUES('a'),('b')"));
  const was = all(rc, 'SELECT * FROM o');
  await repair(rc, { remove: [2] });
  await repair(rc, { restore: [2] });
  check('taken out and put back: same ids', was, all(rc, 'SELECT * FROM o'));
});

test('an id left empty in unusual ways', async () => {
  for (const [ins, p] of [['INSERT INTO o(id,n) VALUES(?1,?2)', (n) => [null, n]], ['INSERT INTO o(id,n) SELECT NULL AS id, ?', (n) => [n]], ['INSERT INTO o SELECT DISTINCT NULL, ?', (n) => [n]], ['WITH c(a,b) AS (SELECT NULL, ?) INSERT INTO o(id,n) SELECT a, b FROM c', (n) => [n]]]) {
    const rc = await make('CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT)', { async order(c, n) { await c.query('SELECT count(*) FROM o'); const { id } = await c.exec(ins, p(n)); c.effect('mail', { to: n, says: 'order ' + id }); } });
    for (const n of ['A', 'B', 'C']) await rc.act('order', n);
    await rc.dispatch({ mail: async () => {} });
    await repair(rc, { remove: [1] });
    check(ins, { o: [[2, 'B'], [3, 'C']], letters: ['retract A'] }, { o: all(rc, 'SELECT * FROM o'), letters: (await rc.amends()).map((e) => `${e.type} ${e.sent.to}`) });
  }
});

test('a question does not close by itself', async () => {
  const rc = await make("CREATE TABLE p(k TEXT PRIMARY KEY, n INT); INSERT INTO p VALUES('a',1),('b',2)");
  const s = await rc.session({ actor: 'A', id: 'a' });
  await rc.act(...sql("UPDATE p SET n=50 WHERE k='a'"));     // 1, the mistake
  await s.look("SELECT n FROM p WHERE k='a'");                // 2, sees 50
  await s.look("SELECT n FROM p WHERE k='b'");                // 3
  await s.do("UPDATE p SET n=0 WHERE k='b'");                 // 4, decided on the strength of 2
  await repair(rc, { remove: [1] });
  const open1 = await rc.held();
  check('question about 4 is open', [4], open1.map((h) => h.id));
  await repair(rc, { remove: [3] });
  const [h] = await rc.held();
  check('it still says that step 2 sees something else now', true, !!h?.brief.seen.some((x) => x.id === 2 && 'sawBefore' in x));
  await repair(rc, { restore: [3] });
  check('step 2 is still different and nobody answered, so it is still open', [4], (await rc.held()).map((x) => x.id));
});

test('undoing an answer opens the question again', async () => {
  const rc = await make("CREATE TABLE p(k TEXT PRIMARY KEY, n INT); INSERT INTO p VALUES('a',1)");
  const s = await rc.session({ actor: 'A', id: 'a' });
  await rc.act(...sql("UPDATE p SET n=50"));                 // 1
  await s.look('SELECT n FROM p');                            // 2
  await s.do("UPDATE p SET n=n+1");                           // 3
  await repair(rc, { remove: [1] });                          // repair 1
  check('open after repair 1', [3], (await rc.held()).map((h) => h.id));
  await rc.decide(3, { verdict: 'drop' });                    // repair 2
  await repair(rc, { back: 2 });                              // undo the answer
  check('state is that of after repair 1', [['a', 2]], all(rc, 'SELECT * FROM p'));
  check('and so is the question', [3], (await rc.held()).map((h) => h.id));
});

test('a SELECT changes nothing', async () => {
  const rc = await make("CREATE TABLE p(k TEXT PRIMARY KEY, n INT); INSERT INTO p VALUES('a',1),('b',1),('c',1); CREATE TABLE q(k TEXT PRIMARY KEY, n INT); INSERT INTO q VALUES('x',1); CREATE TABLE log(id TEXT PRIMARY KEY)");
  const s = await rc.session({ actor: 'A', id: 'a' });
  await rc.act(...sql("UPDATE q SET n=2"));                   // 1, no one reads this value
  await rc.act(...sql("UPDATE p SET n=7"));                   // 2
  const r = await s.do("SELECT k FROM p WHERE k='a' OR (SELECT count(*) FROM q)=0"); // 3
  check('a SELECT changes nothing', 0, r.changes);
  await s.do("INSERT INTO log VALUES('done')");               // 4
  await repair(rc, { remove: [1] });
  check('nothing the agent saw is different', [], (await rc.held()).map((h) => h.id));
});

test('a trigger that writes before the update', async () => {
  const rc = await make("CREATE TABLE p(k TEXT PRIMARY KEY, n INT, seen INT); INSERT INTO p VALUES('a',1,0); CREATE TRIGGER t BEFORE UPDATE OF n ON p BEGIN UPDATE p SET seen=77 WHERE k=NEW.k; END;");
  await rc.act(...sql("UPDATE p SET n=2, seen=5"));
  check('what is written down is what is there', all(rc, 'SELECT * FROM p')[0], (await rc.action(1)).changes[0][3]);
});

test('undoing gives a reused id back', async () => {
  const rc = await make('CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT)', { async order(c, n) { const { id } = await c.exec('INSERT INTO o(n) VALUES(?)', [n]); c.effect('mail', { to: n, says: 'order ' + id }); } });
  await rc.act('order', 'A');
  await rc.act(...sql("DELETE FROM o WHERE n='A'"));
  await rc.act('order', 'B'); // SQLite gives it id 1 again
  await rc.dispatch({ mail: async () => {} });
  await repair(rc, { remove: [2] }); // now A has 1, so B gets 2
  await repair(rc, { back: 1 });
  check('order B is order 1 again, as its mail said', [[1, 'B']], all(rc, 'SELECT * FROM o'));
  check('no letters', [], (await rc.amends()).map((e) => [e.sent.says, e.want.says]));
});

test('a WITH that uses our own name', async () => {
  const rc = await make('CREATE TABLE o(id INTEGER PRIMARY KEY, n TEXT)');
  await rc.act(...sql("INSERT INTO o(n) VALUES('a')"));
  await rc.act(...sql('SELECT count(*) FROM o', "WITH _r AS (SELECT 'b' x) INSERT INTO o(n) SELECT x FROM _r"));
  await repair(rc, { remove: [1] });
  check('b stays', [[2, 'b']], all(rc, 'SELECT * FROM o'));
});

test('distrust since an action that was added later', async () => {
  const rc = await make('CREATE TABLE p(k TEXT PRIMARY KEY)');
  await rc.act(...sql('SELECT 1'));
  await rc.act(...sql("INSERT INTO p VALUES('b')"));
  await repair(rc, { insert: [{ after: 1, name: 'run', actor: 'app', input: sql("INSERT INTO p VALUES('a')")[1] }] }); // becomes action 3, before 2
  let n; try { n = (await rc.plan({ distrust: { actor: 'app', since: 3 } })).entries.map((e) => e.id); } catch (e) { n = e.message; }
  check('since action 3: takes out 3 and 2', [3, 2], n);
});

test('created_at defaults, updated_at triggers and random keys are what they were when history runs again', async () => {
  const rc = await make("CREATE TABLE z(n INT); INSERT INTO z VALUES(0); CREATE TABLE t(id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))), n TEXT, made TEXT DEFAULT CURRENT_TIMESTAMP, changed TEXT DEFAULT (datetime('now'))); CREATE TRIGGER c AFTER UPDATE ON t BEGIN UPDATE t SET changed=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=NEW.id; END");
  await rc.act(...sql('UPDATE z SET n=1'));
  await rc.act(...sql('SELECT n FROM z', "INSERT INTO t(n) VALUES('a'),('b')"));
  await rc.act(...sql('SELECT n FROM z', "UPDATE t SET n='c' WHERE n='a'"));
  const was = all(rc, 'SELECT * FROM t ORDER BY n');
  assert.match(was[0][2], /^2023-11-14 /, 'the time of the action, not of the clock on the wall');
  await repair(rc, { remove: [1] });
  check('the same', was, all(rc, 'SELECT * FROM t ORDER BY n'));
  const other = all(rc, "SELECT datetime('now')")[0][0];
  assert.equal(other.slice(0, 4), String(new Date().getUTCFullYear()), 'outside an action it is just the time');
});

test('a first start that fails leaves nothing behind', async () => {
  const { openNode } = await import('../src/index.js'), { Retcon } = await import('../src/retcon.js');
  const raw = openNode(':memory:');
  raw.exec('CREATE TABLE a(id INTEGER PRIMARY KEY)');
  const { loadSchema } = raw.World.prototype;
  raw.World.prototype.loadSchema = async function () { await loadSchema.call(this); throw new Error('does not suit'); };
  try { await assert.rejects(Retcon.on(raw), /does not suit/); } finally { raw.World.prototype.loadSchema = loadSchema; }
  assert.deepEqual(raw.all('SELECT name FROM sqlite_schema').rows.map((r) => r[0]), ['a']);
});

const agent = async (rc) => {
  const s = await rc.session({ actor: 'Intake', id: 'i', task: 'admit animals' });
  await s.do('INSERT INTO animal(name,species) VALUES(?,?)', ['Pip', 'kestrel'], { note: 'Pip came in, a kestrel' }); // 1
  await s.look('SELECT * FROM animal'); // 2
  await s.do("UPDATE animal SET grams=40, food='mice' WHERE name=:who", { who: 'Pip' }); // 3
  await s.effect('email', { to: 'vet', text: 'Pip the kestrel' }); // 4
  return s;
};
const ANIMAL = 'CREATE TABLE animal(id INTEGER PRIMARY KEY, name TEXT, species TEXT, grams INT, food TEXT)';

test('values are corrected by name, wherever they are written', async () => {
  const rc = await make(ANIMAL), fix = (id, say) => rc.correct(id, say);
  await agent(rc);
  check('a parameter', { sql: 'INSERT INTO animal(name,species) VALUES(?,?)', params: ['Pip', 'merlin'] }, await fix(1, { species: 'merlin' }));
  check('in the text, and by :name', { sql: "UPDATE animal SET grams=55, food='o''x' WHERE name=:who", params: { who: 'Pippa' } }, await fix(3, { grams: 55, food: "o'x", name: 'Pippa' }));
  check('in a message', { kind: 'email', payload: { to: 'vet', text: 'Pip the merlin' } }, await fix(4, { text: 'Pip the merlin' }));
  check('another statement starts with no parameters', { sql: 'SELECT 1', params: [] }, await fix(2, { sql: 'SELECT 1' }));
  await assert.rejects(fix(1, { spices: 'merlin' }), /was not given "spices". It was given "name", "species"/);
  await repair(rc, { amend: { 1: await fix(1, { species: 'merlin' }) } });
  check('it is so', [['Pip', 'merlin']], all(rc, 'SELECT name, species FROM animal'));
  check('and the history no longer calls it a kestrel', true, (await rc.history())[0].amended);
  await rc.decide(4, { verdict: 'replace', input: { text: 'Pip the merlin' } });
  check('the same in an answer', 'Pip the merlin', (await rc.outbox())[0].want.text);
});

test('what another program did can be corrected too, and two things it did minutes apart are two things', async () => {
  const rc = await make(ANIMAL + ';' + "INSERT INTO animal VALUES(1,'Pip','kestrel',40,'mice'),(2,'Moss','owl',90,'mice')");
  await rc.act(...sql('SELECT 1'));
  rc.raw.exec("UPDATE animal SET grams=400 WHERE id=1; UPDATE animal SET name='Pippa', food='chicks' WHERE id=1; UPDATE _retcon_c_animal SET at=at-0.01; UPDATE animal SET food='rats' WHERE id=2");
  await rc.catchUp();
  check('two actions', [[2, 1], [3, 2]], (await rc.history()).slice(1).map((a) => [a.id, a.changes[0][2][0]]));
  await assert.rejects(rc.correct(2, { sql: 'UPDATE animal SET grams=4' }), /there is no statement to replace/);
  await assert.rejects(rc.correct(2, { species: 'x' }), /did not set "species"/);
  await repair(rc, { amend: { 2: await rc.correct(2, { grams: 44 }) } });
  check('only that value', [[1, 'Pippa', 'kestrel', 44, 'chicks'], [2, 'Moss', 'owl', 90, 'rats']], all(rc, 'SELECT * FROM animal'));
  await repair(rc, { amend: { 2: await rc.correct(2, { food: 'worms' }) } });
  check('and another on top', [44, 'worms'], all(rc, 'SELECT grams, food FROM animal')[0]);
  await repair(rc, { back: 1 });
  check('and all of it back', [400, 'chicks'], all(rc, 'SELECT grams, food FROM animal')[0]);
});

test('what was really sent is never rewritten', async () => {
  const rc = await make(ANIMAL);
  await agent(rc);
  await rc.dispatch({ email: async () => {} });
  const text = async () => (await rc.effectRows('action=4')).map((e) => [e.sent?.text, e.want?.text, e.note])[0];
  const fix = async (t) => repair(rc, { amend: { 4: await rc.correct(4, { text: t }) } });
  await fix('Pip the merlin');
  await rc.settle((await rc.amends())[0].id, 'phoned the vet');
  check('nothing left to do', 0, (await rc.amends()).length);
  check('both are known', ['Pip the kestrel', 'Pip the merlin', 'phoned the vet'], await text());
  await fix('Pip the hobby');
  check('open again when it changes again', ['Pip the kestrel', 'Pip the hobby'], (await rc.amends()).map((e) => [e.sent.text, e.want.text])[0]);
  await repair(rc, { remove: [4] });
  await rc.settle((await rc.amends())[0].id);
  check('taken out, and that is dealt with', 0, (await rc.amends()).length);
});

test('a search index follows a repair', async () => {
  const rc = await make("CREATE TABLE d(id INTEGER PRIMARY KEY, t TEXT); CREATE VIRTUAL TABLE f USING fts5(t, content='d', content_rowid='id'); CREATE TRIGGER a AFTER INSERT ON d BEGIN INSERT INTO f(rowid,t) VALUES(new.id,new.t); END; CREATE VIRTUAL TABLE own USING fts5(x)");
  await rc.act(...sql("INSERT INTO d(t) VALUES('red fox')"));
  await repair(rc, { amend: { 1: sql("INSERT INTO d(t) VALUES('grey seal')")[1] } });
  check('seal is found, fox is not', [1, 0], ['seal', 'fox'].map((w) => all(rc, `SELECT * FROM f('${w}')`).length));
  check('one that keeps its own text is not watched', ['own'], [...rc.world.unwatched.keys()]);
  await assert.rejects(rc.act(...sql("INSERT INTO own VALUES('x')")), /Virtual tables/);
});

test('what somebody kept is asked again only over something they did not know, and a 2 here is not a 2 there', async () => {
  const rc = await make(ANIMAL + "; CREATE TABLE stock(food TEXT PRIMARY KEY, grams INT); INSERT INTO stock VALUES('mice',900),('worms',500); INSERT INTO animal VALUES(2,'Moss','owl',90,'mice')");
  const s = await rc.session({ actor: 'Feeding', id: 'f' });
  await rc.act(...sql("INSERT INTO animal VALUES(1,'Pip','kestrel',40,'mice')"));  // 1
  await s.look('SELECT * FROM animal');                                            // 2
  await s.do("UPDATE animal SET grams=50 WHERE id=1");                             // 3, about Pip, whose id is 1
  await s.do("UPDATE stock SET grams=1 WHERE food='worms'");                       // 4, a 1 that is nobody's id
  await s.look('SELECT * FROM stock');                                             // 5
  await s.do("INSERT INTO stock VALUES('chicks',7)");                              // 6
  await repair(rc, { amend: { 1: sql("INSERT INTO animal VALUES(1,'Pip','merlin',40,'mice')")[1] } });
  check('all are open, one is about it', [[3, true], [4, false], [6, false]], (await rc.held()).map((h) => [h.id, h.brief.related]));
  await rc.decide(6, { verdict: 'keep' });
  await rc.decide(3, { verdict: 'drop' });
  check('6 was kept before anybody knew that 3 would go', [4, 6], (await rc.held()).map((h) => h.id));
  await rc.decide(6, { verdict: 'keep' });
  await rc.decide(4, { verdict: 'keep' });
  check('nothing new, so nothing is asked', [], (await rc.held()).map((h) => h.id));
  await repair(rc, { insert: [{ after: 4, name: '@do', actor: 'x', input: { sql: "INSERT INTO stock VALUES('Chicks',9)" } }] });
  check('something new', [6], (await rc.held()).map((h) => h.id));
});
