import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';
import { letters, status } from '../src/words.js';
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
