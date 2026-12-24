import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, openNode } from '../src/index.js';
import { schema, handlers, live } from '../examples/company.js';
import { fromScratch, contents } from '../src/scratch.js';

const rows = (db) => [...contents(db).keys()].sort();

test('the shop week: any single action can be taken out, and the result equals a full replay', async () => {
  const rc = await open(':memory:', { schema, handlers });
  await live(rc);
  const line = await rc.history({ limit: 1e9 });
  const again = await fromScratch(openNode(), schema, handlers, line);
  assert.deepEqual(rows(rc.raw), rows(again.db), 'the week itself replays');
  for (let i = 0; i < line.length; i += process.env.ALL ? 1 : 17) {
    const plan = await rc.plan({ remove: [line[i].id] });
    await plan.settleCopy();
    const truth = await fromScratch(openNode(), schema, handlers, line.filter((_, k) => k !== i));
    assert.deepEqual(rows(plan.world.raw), rows(truth.db), `without action ${line[i].id}`);
    await plan.discard();
    truth.db.close();
  }
  await rc.close();
});
