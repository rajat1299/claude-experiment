// The third round of cases that were once wrong, about correcting, answering and taking back. Same rules as found.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';
import { contrast, question } from '../src/words.js';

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
  assert.match(question(held[1]), /the same effect as it had then/);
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
