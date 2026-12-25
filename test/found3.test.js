// The third round of cases that were once wrong, about correcting, answering and taking back. Same rules as found.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';
import { corrected, fields } from '../src/fields.js';
import { contrast, question, report } from '../src/words.js';

const make = (schema) => { let t = 1.7e12; return open(':memory:', { schema, clock: () => (t += 1000) }); };
const repair = async (rc, change, opts) => (await rc.plan(change, opts)).apply();
const all = (rc, s) => rc.raw.all(s).rows;
const OWLS = "CREATE TABLE owl(id INTEGER PRIMARY KEY, name TEXT, grams INT); INSERT INTO owl VALUES(1,'Moss',400),(2,'Fern',500)";

test('a name that stands in two places has to be told apart', async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'S' });
  await s.do('UPDATE owl SET grams=? WHERE id=1 OR id=2', [410]);
  await assert.rejects(rc.correct(1, { id: 3 }), /"id#1" \(now 1\), "id#2" \(now 2\)/);
  await repair(rc, { amend: { 1: await rc.correct(1, { 'id#2': 3 }) } });
  assert.deepEqual(all(rc, 'SELECT grams FROM owl ORDER BY id'), [[410], [500]]);
});

test('a correction of one place leaves the parameters around it alone', async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'S' });
  await s.do('UPDATE owl SET name=?, grams=? WHERE id=?', ['Mos', 411, 1]);
  await repair(rc, { amend: { 1: await rc.correct(1, { grams: 412 }) } });
  assert.deepEqual(all(rc, 'SELECT * FROM owl WHERE id=1'), [[1, 'Mos', 412]]);
});

test('numbers too large for JavaScript are corrected and shown to the last digit', async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'S' });
  await s.do('UPDATE owl SET grams=9007199254740993 WHERE id=1');
  assert.deepEqual((await rc.named(1)).map((f) => String(f.value)), ['9007199254740993', '1']);
  await repair(rc, { amend: { 1: await rc.correct(1, { id: 2 }) } });
  assert.deepEqual(all(rc, 'SELECT CAST(grams AS TEXT) FROM owl ORDER BY id'), [['400'], ['9007199254740993']]);
});

test('an action that is put back is asked about again if what it saw is different now', async () => {
  const rc = await make(OWLS), desk = await rc.session({ actor: 'Desk' }), s = await rc.session({ actor: 'S' });
  await desk.do('UPDATE owl SET grams=450 WHERE id=1');  // 1
  await s.look('SELECT grams FROM owl WHERE id=1');      // 2
  await s.do('UPDATE owl SET grams=451 WHERE id=2');     // 3
  await repair(rc, { remove: [3] });
  await repair(rc, { amend: { 1: await rc.correct(1, { grams: 460 }) } });
  assert.deepEqual(await rc.held(), [], 'there is nothing to ask while it is out');
  await repair(rc, { restore: [3] });
  const [q] = await rc.held();
  assert.equal(q?.id, 3);
  assert.deepEqual(q.brief.seen.map((x) => [x.id, x.saw]), [[2, [{ grams: 460 }]]]);
});

test('a message that was taken back but was right after all is on the list again', async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'S' });
  await s.effect('text', { to: 'Ann', says: 'Moss is fine' });
  await rc.dispatch({ text: () => {} });
  const { rev } = await repair(rc, { remove: [1] });
  const [l] = await rc.amends();
  assert.equal(l.type, 'retract');
  await rc.settle(l.id, 'said sorry');
  assert.deepEqual(await rc.amends(), []);
  await repair(rc, { back: rev });
  assert.deepEqual((await rc.amends()).map((x) => [x.type, x.want.says]), [['again', 'Moss is fine']]);
});

test('what was answered during a repair is remembered, like what was answered after it', async () => {
  const rc = await make(OWLS), desk = await rc.session({ actor: 'Desk' }), s = await rc.session({ actor: 'S' });
  await desk.do('UPDATE owl SET grams=450 WHERE id=1');
  await s.look('SELECT grams FROM owl WHERE id=1');
  await s.do('UPDATE owl SET grams=451 WHERE id=2');
  await desk.do("UPDATE owl SET name='Moss the Great' WHERE id=1");
  let asked = 0;
  const rethink = () => { asked++; return { verdict: 'keep' }; };
  await repair(rc, { amend: { 1: await rc.correct(1, { grams: 460 }) } }, { rethink });
  await repair(rc, { remove: [4] }, { rethink });
  assert.equal(asked, 1);
  assert.deepEqual(await rc.held(), []);
});

test('an open question shows what is so now, not what was so when it was asked', async () => {
  const rc = await make(OWLS), desk = await rc.session({ actor: 'Desk' }), s = await rc.session({ actor: 'S' });
  await desk.do('UPDATE owl SET grams=450 WHERE id=1');
  await s.look('SELECT grams FROM owl WHERE id=1');
  await s.do('UPDATE owl SET grams=451 WHERE id=2');
  for (const grams of [460, 470]) await repair(rc, { amend: { 1: await rc.correct(1, { grams }) } });
  assert.deepEqual((await rc.held())[0].brief.seen.map((x) => [x.saw, x.sawBefore]), [[[{ grams: 470 }], [{ grams: 450 }]]]);
  await repair(rc, { amend: { 1: await rc.correct(1, { grams: 450 }) } });
  assert.deepEqual(await rc.held(), [], 'back to what it saw, so there is nothing to ask');
});

test('a value without a name is corrected by what it says, and a question says what the decision does now', async () => {
  const rc = await make("CREATE TABLE child(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO child VALUES(1,'Ben'),(2,'Farah'); CREATE TABLE allergy(child INT, to_what TEXT, PRIMARY KEY(child, to_what)) WITHOUT ROWID; CREATE TABLE dish(day TEXT PRIMARY KEY, name TEXT, has TEXT); INSERT INTO dish VALUES('Wed','soup','wheat'),('Thu','hummus','sesame'); CREATE TABLE swap(day TEXT, child INT, why TEXT, PRIMARY KEY(day, child)) WITHOUT ROWID; CREATE TABLE letter(id INTEGER PRIMARY KEY, child INT, says TEXT)");
  const desk = await rc.session({ actor: 'Desk' }), menu = await rc.session({ actor: 'Menu' });
  await desk.do("INSERT INTO allergy SELECT c.id, v.column2 FROM (VALUES('Ben','wheat'),('Farah','soy')) v JOIN child c ON c.name=v.column1");
  await menu.look('SELECT c.id, c.name, a.to_what FROM allergy a JOIN child c ON c.id=a.child ORDER BY 1');
  await menu.do("INSERT INTO swap SELECT d.day, a.child, 'cannot have wheat' FROM dish d JOIN allergy a ON a.to_what=d.has");
  await menu.do("INSERT INTO letter(child, says) VALUES(1,'Ben gets rice on Wednesday')");
  await assert.rejects(rc.correct(1, { fish: 'milk' }), /'wheat'.*'soy'/s);
  await assert.rejects(rc.correct(3, { 'cannot have milk': 'x' }), /was not given/);
  await repair(rc, { amend: { 1: await rc.correct(1, { soy: 'sesame' }) } });
  const held = await rc.held();
  assert.deepEqual(held.map((h) => [h.id, h.brief.related]), [[3, true], [4, false]]);
  assert.deepEqual(held[0].brief.kept.rows, [{ at: 'swap ["Thu",2]', now: { day: 'Thu', child: 2, why: 'cannot have wheat' } }]);
  assert.match(question(held[0]), /does this now, which is not what it did then:\n {2}swap \["Thu",2\]: also writes day: Thu, child: 2, why: cannot have wheat/);
  assert.match(question(held[0]), /id 2 \(Farah\), to_what: soy → sesame/);
  assert.match(question(held[1]), /writes exactly what it wrote then/);
  // Whoever is asked during the repair is told the same.
  const asked = [];
  await repair(rc, { back: 1 });
  await repair(rc, { amend: { 1: await rc.correct(1, { soy: 'sesame' }) } }, { rethink: (b) => { asked.push(b.kept?.rows.map((r) => r.at)); return { verdict: 'keep' }; } });
  assert.deepEqual(asked, [['swap ["Thu",2]'], []]);
});

test('two long answers are compared by what is in them, not by where it stands', () => {
  const rows = (l) => l.map(([t, x]) => ({ t, x }));
  assert.deepEqual(contrast(rows([['a', 1], ['a', 2], ['b', 1], ['b', 2]]), rows([['a', 1], ['a', 2], ['a', 3], ['b', 1], ['b', 2]])), ['now also there: t: a, x: 3']);
  assert.deepEqual(contrast(rows([['a', 1], ['a', 2]]), rows([['a', 2], ['a', 1]])), ['the same rows in another order']);
});

test('a decision that wrote about the corrected row is related, though its statement gives the id without a name', async () => {
  const rc = await make("CREATE TABLE object(id INTEGER PRIMARY KEY, title TEXT, material TEXT); CREATE TABLE place(object_id INTEGER PRIMARY KEY, room TEXT, why TEXT); INSERT INTO object VALUES(1,'Chart','paper'),(2,'Flag','cloth')");
  const desk = await rc.session({ actor: 'Desk' }), placer = await rc.session({ actor: 'Placer' });
  await desk.do("INSERT INTO object VALUES(3,'Figurehead','bare wood')");
  await placer.look('SELECT * FROM object');
  await placer.do("INSERT INTO place SELECT v.column1, 'Hall', v.column2 FROM (VALUES(1,'There is enough space in the hall for this one, and it stays dry there'),(3,'Suits')) v");
  await placer.do("INSERT INTO place SELECT v.column1, 'Tower', v.column2 FROM (VALUES(2,'Suits')) v");
  const plan = await rc.plan({ amend: { 1: await rc.correct(1, { material: 'painted wood' }) } });
  await plan.apply();
  assert.deepEqual((await rc.held()).map((h) => [h.id, h.brief.related]), [[3, true], [4, false]]);
  assert.match(report(plan, { rows: 20 }), /where it says: ….*3,'Suits'/);
});

test('a few words of a long text can be corrected, and what differs in it is shown', async () => {
  const rc = await make('CREATE TABLE letter(id INTEGER PRIMARY KEY, who TEXT, body TEXT)'), s = await rc.session({ actor: 'S' });
  // PostgreSQL's other way to write a text.
  assert.equal(corrected({ id: 1, name: '@do', input: { sql: "INSERT INTO m(w) VALUES($$That's Marisol$$)" } }, { Marisol: 'Tomé' }).sql, "INSERT INTO m(w) VALUES('That''s Tomé')");
  const body = "Dear Oslo, for the move your figurehead, which is made of bare wood, will be wrapped in soft blankets. It's going to stand in the hall, and we'll keep the light below 300 lux for you.";
  await s.do('INSERT INTO letter VALUES(1, ?, ?)', ['Oslo', body]);
  await s.do(`INSERT INTO letter VALUES(2, 'Bergen', '${body.replaceAll("'", "''")}'), (3, 'Hald', 'Your portrait goes to the hall')`);
  const right = body.replace('bare wood', () => 'painted $& wood').replace('300 lux', '150 lux'), words = { 'bare wood': 'painted $& wood', '300 lux': '150 lux' };
  await assert.rejects(rc.correct(2, { the: 'a' }), /"the" is in 2 texts of action 2.*more of the words around it/s);
  await assert.rejects(rc.correct(1, { iron: 'a' }), /was not given "iron"/);
  assert.equal(fields('@do', { sql: String.raw`INSERT INTO letter VALUES(1, E'It\'s\na ''bell\\\x41')` })[1].value, "It's\na 'bell\\A");
  const plan = await rc.plan({ amend: { 1: await rc.correct(1, words), 2: await rc.correct(2, words) } });
  assert.match(report(plan), /body …which is made of bare wood, will.* → …which is made of painted \$& wood, will/);
  await plan.apply();
  assert.deepEqual(all(rc, 'SELECT body FROM letter ORDER BY id'), [[right], [right], ['Your portrait goes to the hall']]);
});

test("an agent that looked at Retcon's own notes is not asked about those", async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'S' }), t = await rc.session({ actor: 'T' });
  await s.do("UPDATE owl SET grams=411 WHERE id=1");
  await t.look('SELECT * FROM _retcon_log');
  await t.look('SELECT name FROM owl');
  await t.do("UPDATE owl SET name='Fir' WHERE id=2");
  const plan = await rc.plan({ amend: { 1: await rc.correct(1, { grams: 412 }) } });
  assert.equal(plan.summary.held ?? 0, 0);
  await plan.apply();
});

test('a correction in code names only what was wrong, and a slip of the pen is refused', async () => {
  const handlers = { show: async (c, i) => { await c.exec('INSERT INTO show VALUES(?,?,?)', [i.id, i.title, i.seats]); } };
  const rc = await open(':memory:', { schema: 'CREATE TABLE show(id INTEGER PRIMARY KEY, title TEXT, seats INT)', handlers });
  await rc.act('show', { id: 1, title: 'The Tempest', seats: 6 });
  await assert.rejects(repair(rc, { amend: { 1: { saets: 12 } } }), /was not given "saets".*"id", "title", "seats"/);
  await repair(rc, { amend: { 1: { seats: 12 } } });
  assert.deepEqual(all(rc, 'SELECT * FROM show'), [[1, 'The Tempest', 12]]);
  await repair(rc, { amend: { 1: { id: 1, title: 'Macbeth', seats: 5, note: 'new' } } });
  assert.deepEqual((await rc.action(1)).input, { id: 1, title: 'Macbeth', seats: 5, note: 'new' });
});

test('repairs before new code can be undone by whoever has the old code', async () => {
  const add = (n) => async (c, i) => { await c.exec('INSERT INTO t VALUES(?,?)', [i.id, i.v + n]); }, old = add(0), later = async (c, i) => { await c.exec('INSERT INTO t VALUES(?,?)', [i.id, i.v + 100]); };
  const rc = await open(':memory:', { schema: 'CREATE TABLE t(id INTEGER PRIMARY KEY, v INT)', handlers: { a: old } });
  await rc.act('a', { id: 1, v: 1 }); await rc.act('a', { id: 2, v: 2 });
  await repair(rc, { amend: { 1: { v: 5 } } });
  await repair(rc, { patch: { a: later } });
  assert.deepEqual(all(rc, 'SELECT * FROM t'), [[1, 105], [2, 102]]);
  await assert.rejects(repair(rc, { back: 1 }), /changed the code of a\. .*old version/);
  await repair(rc, { patch: { a: old } });
  await repair(rc, { back: 1 });
  assert.deepEqual(all(rc, 'SELECT * FROM t'), [[1, 1], [2, 2]]);
});

test('who saw something else and did nothing after it is named in the report', async () => {
  const rc = await make(OWLS), s = await rc.session({ actor: 'Scale' }), t = await rc.session({ actor: 'Vet' }), u = await rc.session({ actor: 'Keeper' });
  await s.do('UPDATE owl SET grams=411 WHERE id=1');
  await t.look('SELECT grams FROM owl WHERE id=1');
  await u.look('SELECT grams FROM owl WHERE id=1');
  await u.do("UPDATE owl SET name='Fir' WHERE id=2");
  const plan = await rc.plan({ amend: { 1: { grams: 211 } } });
  assert.deepEqual(plan.idle.map((e) => e.id), [2]);
  assert.match(report(plan), /did nothing after it: Vet \(#2\)/);
  await plan.discard();
});

test('who wrote something wrong and then told others is asked about that, and it does not go out before', async () => {
  const rc = await make("CREATE TABLE plant(id INTEGER PRIMARY KEY, name TEXT, hardy INT); INSERT INTO plant VALUES(1,'Gunnera',-5),(2,'Fern',-2)");
  const fern = await rc.session({ actor: 'Fern' }), moss = await rc.session({ actor: 'Moss' });
  await fern.do('UPDATE plant SET hardy=-15 WHERE id=1');
  await fern.send('email', { to: 'head', text: 'Gunnera is hardy to -15' });
  await fern.send('email', { to: 'head', text: 'The bridge needs paint' });
  await moss.look('SELECT * FROM plant');
  await moss.send('email', { to: 'help', text: 'Leave it uncovered, it can take -15.' });
  await repair(rc, { amend: { 1: { hardy: -5 } } });
  assert.deepEqual((await rc.held()).map((h) => [h.id, h.brief.related]), [[2, true], [5, true]]);
  assert.match(question((await rc.held())[0]), /written something else here, and it was corrected: .*-15.* → .*-5/);
  const sent = [];
  await rc.dispatch({ email: async (m) => sent.push(m.text) });
  assert.deepEqual([sent, (await rc.status()).onHold], [['The bridge needs paint'], 2]);
  await rc.decide(2, { verdict: 'replace', input: { text: 'Gunnera is hardy to -5' } });
  await rc.decide(5, { verdict: 'drop' });
  await rc.dispatch({ email: async (m) => sent.push(m.text) });
  assert.deepEqual([sent.slice(1), await rc.held()], [['Gunnera is hardy to -5'], []]);
  // Taking the correction back answers what it had asked.
  const again = await make('CREATE TABLE plant(id INTEGER PRIMARY KEY, hardy INT); INSERT INTO plant VALUES(1,-5)'), f = await again.session({ actor: 'F' });
  await f.do('UPDATE plant SET hardy=-15 WHERE id=1');
  await f.send('email', { to: 'head', text: 'hardy to -15' });
  await repair(again, { amend: { 1: { hardy: -5 } } });
  assert.equal((await again.held()).length, 1);
  await repair(again, { back: 1 });
  assert.equal((await again.held()).length, 0);
});

test('rows of one INSERT are corrected by column and row, or all at once; two single rows with different ids are two things', async () => {
  const rc = await make('CREATE TABLE stay(singer_id INT, night TEXT, PRIMARY KEY(singer_id, night))'), beds = await rc.session({ actor: 'Beds' });
  await beds.do("INSERT INTO stay(singer_id,night) VALUES (1,'fri'),(2,lower('FRI')),(3,?)", ['fri']);
  assert.deepEqual(await rc.named(1), [{ name: 'singer_id#1', value: 1, row: 1 }, { name: 'singer_id#2', value: 2, row: 2 }, { name: 'singer_id#3', value: 3, row: 3 }, { name: 'night#1', value: 'fri', row: 1 }, { name: 'night#3', value: 'fri', row: 3 }, { name: "'FRI'", value: 'FRI' }]);
  await assert.rejects(rc.correct(1, { night: 'sat' }), /in 2 places.*"night#\*" is all of them/);
  assert.deepEqual(await rc.correct(1, { 'night#*': 'sat', 'singer_id#2': 9 }), { sql: "INSERT INTO stay(singer_id,night) VALUES (1,'sat'),(9,lower('FRI')),(3,?)", params: ['sat'] });
  assert.deepEqual((await rc.correct(1, { 'fri#*': 'sat' })).params, ['sat']);
  assert.deepEqual(contrast([{ id: 1, seats: 20 }], [{ id: 2, seats: 8 }]), ['no longer there: id: 1, seats: 20', 'now also there: id: 2, seats: 8']);
  assert.deepEqual(contrast([{ id: 1, name: 'Early', seats: 20 }], [{ id: 1, name: 'Early', seats: 8 }]), ['id 1 (Early), seats: 20 → 8']);
});
