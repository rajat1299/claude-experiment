import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';
import { letters, question, status } from '../src/words.js';
import { byTheRules, schema, state, week } from '../examples/shelter/week.js';

// Decisions by conversation, not by code: whoever is asked gets only what the question says.
test('a week at the shelter: with every question answered by the rules, it is the week with the right weight', async () => {
  const wrong = await open(':memory:', { schema }), right = await open(':memory:', { schema });
  await week(wrong, { weight: 4.2 });
  await week(right, { weight: 42 });
  await wrong.dispatch({ message: async () => {} });
  const was = await state(wrong), should = await state(right), different = (a, b) => [...a].filter((x) => !b.has(x));
  assert.equal(different(was, should).length, 47);
  const done = await (await wrong.plan({ amend: { 1: { weight_kg: 42 } } }, { rethink: byTheRules })).apply();
  assert.ok(done);
  assert.deepEqual([await wrong.held(), different(await state(wrong), should), different(should, await state(wrong))], [[], [], []]);
  assert.equal((await wrong.amends()).length, 17);
  // History now says that Juno got 210 mg. Juno was given 30.
  assert.deepEqual(await wrong.happened(['dose']), ['dose']);
  const [d, ...more] = (await wrong.amends()).filter((x) => x.row);
  assert.deepEqual([d.type, d.kind, d.sent.mg, d.want.mg, more], ['correct', 'dose', 30, 210, []]);
  assert.match(letters([d], true)[0], /Was done differently: dose .*from #3[^]*mg was: +30\n +should be: 210/);
  assert.match(status(await wrong.status()), /17 messages to put right, 1 thing that was done differently/);
  await wrong.settle(d.id);
  assert.equal((await wrong.status()).done, 0);
  // Walks that were taken by somebody else, or not at all.
  await wrong.happened(['walk']);
  assert.equal((await wrong.deeds()).length, 8);
  await wrong.happened(['walk'], { not: true });
  await assert.rejects(wrong.happened(['walks']), /no table "walks"/);
  // Undone, everything is as it was done.
  await (await wrong.plan({ back: 1 })).apply();
  assert.equal((await wrong.amends()).length, 0);
});

test('people who decide by what they know themselves: only those are asked who would see something else, and one can add what nobody did', async () => {
  const make = async (weight) => { const rc = await open(':memory:', { schema }); await week(rc, { weight, taste: true }); return rc; };
  const wrong = await make(4.2), should = await state(await make(42)), asked = new Set(), before = await state(wrong);
  await wrong.dispatch({ message: async () => {} });
  await (await wrong.plan({ amend: { 1: { weight_kg: 42 } } }, { rethink: (b) => { asked.add(b.task + b.actor); return byTheRules(b, true); } })).apply();
  assert.deepEqual([await state(wrong)].map((s) => [...s].sort()), [[...should].sort()]);
  assert.equal(asked.size, 34);
  // Edda had nobody to walk on Tuesday, and heard nothing. Now she has Juno.
  assert.deepEqual((await wrong.amends()).filter((x) => x.type === 'send').map((x) => x.want), [{ to: 'Edda', text: 'Tuesday: you are walking Juno (42 kg).' }]);
  assert.deepEqual(await wrong.held(), []);
  await (await wrong.plan({ back: 1 })).apply();
  assert.deepEqual([...await state(wrong)].sort(), [...before].sort());
});

test('an answer can add what nobody did then', async () => {
  const rc = await open(':memory:', { schema: 'CREATE TABLE walk(who TEXT PRIMARY KEY, dog TEXT); CREATE TABLE dog(name TEXT PRIMARY KEY, kg REAL); INSERT INTO dog VALUES(\'Juno\', 4)' });
  const plan = await rc.session({ actor: 'Planner', session: 'p' });
  await plan.look('SELECT * FROM dog');
  await plan.do("INSERT INTO walk VALUES('Bo','Juno')");
  await plan.send('message', { to: 'Bo', text: 'You walk Juno' });
  const intake = async (kg) => (await rc.plan({ insert: [{ before: 1, name: '@do', input: { sql: 'UPDATE dog SET kg=?', params: [kg] }, actor: 'Intake' }] })).apply();
  await intake(42);
  const [q] = await rc.held();
  assert.match(question(q), /After this you also did the following[^]*You walk Juno[^]*like telling somebody who was not told/);
  await assert.rejects(rc.decide(2, { verdict: 'keep', also: [{ text: 'x' }] }), /is a list of/);
  await rc.decide(2, { verdict: 'replace', input: { who: 'Cy' }, also: [{ kind: 'message', payload: { to: 'Cy', text: 'You walk Juno' } }, { sql: "INSERT INTO walk VALUES('Di',NULL)" }] });
  await rc.decide(3, { verdict: 'drop' });
  assert.deepEqual([rc.raw.all('SELECT * FROM walk').rows, (await rc.amends()).map((x) => [x.type, x.want.to]), await rc.held()], [[['Cy', 'Juno'], ['Di', null]], [['send', 'Cy']], []]);
});
