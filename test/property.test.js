import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, openNode } from '../src/index.js';
import { rng } from '../src/codec.js';
import { schema, handlers, patches, randomAction } from './shop.js';
import { randomChange } from './change.js';
import { fromScratch, contents } from '../src/scratch.js';

const RUNS = Number(process.env.RUNS ?? 150), SEED = Number(process.env.SEED ?? 1);

// Schema changes that history is carried across.
const ADD = ["ALTER TABLE item ADD COLUMN colour TEXT DEFAULT 'grey'", 'ALTER TABLE acct ADD COLUMN nick TEXT', 'ALTER TABLE memo ADD COLUMN stars INT NOT NULL DEFAULT 3', 'ALTER TABLE ord ADD COLUMN gift INT'];
/** Now and then, add a column: through Retcon, or behind its back. */
const grow = (backfill) => async (rc, a, r) => {
  const sql = ADD[Math.floor(r() * ADD.length)], [, , t, , , c] = sql.split(' ');
  if (r() > 0.08 || rc.raw.all(`SELECT 1 FROM pragma_table_info('${t}') WHERE name='${c}'`).rows.length) return;
  if (r() < 0.5) await rc.migrate(sql); else rc.raw.exec(sql);
  if (backfill && r() < 0.5) rc.raw.exec(`UPDATE ${t} SET ${c}=5 WHERE rowid % 2 = 0`);
  (a.ddl ??= []).push(sql);
};

export async function build(seed, auto, between = null) {
  const r = rng(seed);
  let t = 1.7e12;
  const rc = await open(':memory:', { schema: schema(auto), handlers: handlers(auto), clock: () => (t += 60000) });
  const line = [];
  const n = 5 + Math.floor(r() * 45);
  for (let i = 0; i < n; i++) {
    const [name, input] = randomAction(r);
    await rc.act(name, input, { actor: 'bot' + (i % 3) }).catch(() => {});
    line.push((await rc.history({ limit: 1 }))[0]);
    await between?.(rc, line.at(-1), r);
  }
  await rc.dispatch(Object.fromEntries(['sorry', 'receipt', 'refund', 'brag', 'declined'].map((k) => [k, async () => {}])));
  return { rc, line, r };
}

test(`${RUNS} random histories: every repair equals replaying everything from scratch`, async () => {
  const seen = {};
  let repairs = 0, skipped = 0, total = 0;
  for (let s = SEED; s < SEED + RUNS; s++) {
    const { rc, line, r } = await build(s, false, s % 3 ? null : grow(false));
    const gone = new Map(), code = handlers(false);
    // Several repairs in a row, so the log a repair writes is itself put to the test.
    for (let k = 0; k < 4; k++) {
      if (line.filter((a) => !gone.has(a.id)).length < 2) break;
      const change = randomChange(r, line, gone, code, patches(false));
      const plan = await rc.plan(change);
      const why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      total += plan.line.length; skipped += plan.count.untouched;
      const { summary } = plan;
      for (const o of Object.keys(summary)) if (typeof summary[o] === 'number') seen[o] = (seen[o] ?? 0) + summary[o];
      if (change.insert) { const pos = plan.line.find((a) => a.inserted); line.splice(line.findIndex((a) => a.pos > pos.pos) < 0 ? line.length : line.findIndex((a) => a.pos > pos.pos), 0, { ...pos }); }
      await plan.apply();
      const oracle = await fromScratch(openNode(), schema(false), code, line.map((a) => ({ ...a, gone: gone.has(a.id) })));
      assert.deepEqual([...contents(rc.raw).keys()].sort(), [...contents(oracle.db).keys()].sort(), why);
      const want = Object.fromEntries(rc.raw.all('SELECT id, want FROM _retcon_effects WHERE want IS NOT NULL').rows);
      assert.deepEqual(want, oracle.effects, 'effects, ' + why);
      const states = Object.fromEntries(rc.raw.all("SELECT id, state, error FROM _retcon_log WHERE ended IS NULL AND state != 'removed'").rows.map(([id, st, e]) => [id, st === 'ok' ? 'ok' : 'failed: ' + e]));
      assert.deepEqual(states, oracle.states, 'outcomes, ' + why);
      assert.deepEqual(await rc.world.unclaimed(), []);
      oracle.db.close();
      repairs++;
    }
    await rc.close();
  }
  console.log(`  ${repairs} repairs over ${total} actions; ${skipped} were proven untouched without running anything`, JSON.stringify(seen));
});

test('automatic ids: a shortcut repair equals running everything, and surviving rows keep their ids', async () => {
  for (let s = SEED + 50000; s < SEED + 50000 + RUNS; s++) {
    const { rc, line, r } = await build(s, true);
    const gone = new Map();
    for (let k = 0; k < 3; k++) {
      if (line.every((a) => gone.has(a.id))) break;
      const change = randomChange(r, line, gone, {}, patches(true));
      const quick = await rc.plan(change), slow = await rc.plan(change, { brute: true });
      const why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      await quick.settleCopy(); await slow.settleCopy();
      const a = await quick.world.snapshot();
      assert.deepEqual(a, await slow.world.snapshot(), why);
      assert.deepEqual(quick.outside, slow.outside, why);
      await slow.discard();
      const before = new Map(rc.raw.all("SELECT id, pins, state FROM _retcon_log WHERE ended IS NULL AND name='order'").rows.map((x) => [x[0], x]));
      await quick.apply();
      assert.deepEqual(await rc.world.snapshot(), a, 'applied, ' + why);
      for (const [id, pins, state] of rc.raw.all("SELECT id, pins, state FROM _retcon_log WHERE ended IS NULL AND name='order'").rows) {
        const was = before.get(id);
        if (was && was[2] === 'ok' && state === 'ok' && was[1] !== '{}' && pins !== '{}') assert.equal(pins, was[1], 'order id moved, ' + why);
      }
    }
    await rc.close();
  }
});

test('columns added in the middle of history: a shortcut repair equals running everything', async () => {
  for (let s = SEED + 90000; s < SEED + 90000 + RUNS / 2; s++) {
    const auto = s % 2 === 0, { rc, line, r } = await build(s, auto, grow(true));
    const gone = new Map();
    for (let k = 0; k < 3 && !line.every((a) => gone.has(a.id)); k++) {
      const change = randomChange(r, line, gone, {}, patches(auto)), quick = await rc.plan(change), slow = await rc.plan(change, { brute: true });
      const why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      await quick.settleCopy(); await slow.settleCopy();
      const a = await quick.world.snapshot();
      assert.deepEqual(a, await slow.world.snapshot(), why);
      await slow.discard();
      await quick.apply();
      assert.deepEqual(await rc.world.snapshot(), a, 'applied, ' + why);
    }
    assert.equal(Number(await rc.meta('floor')), 0, 'history was not cut');
    await rc.close();
  }
});
