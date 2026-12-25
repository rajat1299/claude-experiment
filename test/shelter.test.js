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
  let times = 0;
  await wrong.dispatch({ message: async () => {} });
  await (await wrong.plan({ amend: { 1: { weight_kg: 42 } } }, { rethink: (b) => { times++; asked.add(b.task + b.actor); return byTheRules(b, true); } })).apply();
  assert.deepEqual([await state(wrong)].map((s) => [...s].sort()), [[...should].sort()]);
  // Once each: what was done in the same breath is answered in the same breath.
  assert.deepEqual([asked.size, times], [34, 34]);
  // Edda had nobody to walk on Tuesday, and heard nothing. Now she has Juno.
  assert.deepEqual((await wrong.amends()).filter((x) => x.type === 'send').map((x) => x.want), [{ to: 'Edda', text: 'Tuesday: you are walking Juno (42 kg).' }]);
  assert.deepEqual(await wrong.held(), []);
  await (await wrong.plan({ back: 1 })).apply();
  assert.deepEqual([...await state(wrong)].sort(), [...before].sort());
});

test('an answer for a later step has to be about one that came right after', async () => {
  const rc = await open(':memory:', { schema: "CREATE TABLE dog(name TEXT PRIMARY KEY, kg REAL); INSERT INTO dog VALUES('Juno', 4)" });
  const p = await rc.session({ actor: 'Planner', session: 'p' });
  await p.look('SELECT * FROM dog');
  await p.send('message', { to: 'Bo', text: '4 kg' });
  await p.send('message', { to: 'Cy', text: '4 kg' });
  await p.look('SELECT count(*) FROM dog');
  await p.send('message', { to: 'Di', text: '1 dog' });
  const insert = [{ before: 1, name: '@do', input: { sql: 'UPDATE dog SET kg=42', params: [] }, actor: 'Intake' }], briefs = [];
  const go = (later) => rc.plan({ insert }, { rethink: (b) => { briefs.push(b); return { verdict: 'replace', input: { text: '42 kg' }, ...(b.decision.action === 2 && { later }) }; } });
  await assert.rejects(go({ 5: { verdict: 'drop' } }), /#5 did not come right after #2/);
  await assert.rejects(go({ 3: { verdict: 'maybe' } }), /answer for #3 must be/);
  assert.deepEqual(briefs[0].later.map((x) => [x.id, x.next]), [[3, true], [5, undefined]]);
  assert.match(question({ brief: briefs[0] }), /#3 message[^]*Answer them now as well/);
  briefs.length = 0;
  await (await go({ 3: { verdict: 'replace', input: { text: 'Hold tight, 42 kg' } } })).apply();
  assert.equal(briefs.filter((b) => b.decision.action === 3).length, 0);
  assert.deepEqual((await rc.db('SELECT want FROM _retcon_effects ORDER BY action')).map(([w]) => JSON.parse(w).text).slice(0, 2), ['42 kg', 'Hold tight, 42 kg']);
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

test('answered one by one, every question that is still open shows what is there now', async () => {
  const rc = await open(':memory:', { schema });
  await week(rc, { weight: 4.2, taste: true });
  await (await rc.plan({ amend: { 1: { weight_kg: 42 } } })).apply();
  let failed = 0;
  for (let h; (h = (await rc.held())[0]);) {
    for (const x of await rc.held()) {
      if ((await rc.action(x.id)).state === 'failed') failed++;
      for (const s of x.brief.seen) if (s.id !== x.id && s.did.sql && 'saw' in s) { const { result, error } = await rc.action(s.id); assert.deepEqual(s.saw, error ? { error } : result, `#${x.id} about #${s.id}`); }
    }
    await rc.decide(h.id, await byTheRules(h.brief, true));
  }
  assert.ok(failed, 'an answer that takes a pen makes a later one fail until it is answered as well');
  const good = await open(':memory:', { schema });
  await week(good, { weight: 42, taste: true });
  assert.deepEqual([...await state(rc)].sort(), [...await state(good)].sort());
});

test('asking only about what looks related counts a pen that is free instead of another one', async () => {
  const rc = await open(':memory:', { schema }), good = await open(':memory:', { schema });
  await week(rc, { weight: 4.2, taste: true }); await week(good, { weight: 42, taste: true });
  let asked = 0;
  await (await rc.plan({ amend: { 1: { weight_kg: 42 } } }, { rethink: (b) => (b.related ? (asked++, byTheRules(b, true)) : { verdict: 'keep' }) })).apply();
  assert.deepEqual([...await state(rc)].sort(), [...await state(good)].sort());
  assert.equal(asked, 30);
});
