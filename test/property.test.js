import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/index.js';
import { rng } from '../src/codec.js';
import { schema, handlers, patches, randomAction } from './shop.js';
import { fromScratch } from './oracle.js';

const RUNS = Number(process.env.RUNS ?? 150), SEED = Number(process.env.SEED ?? 1);

export async function build(seed, auto) {
  const r = rng(seed);
  let t = 1.7e12;
  const rc = await open(':memory:', { schema: schema(auto), handlers: handlers(auto), clock: () => (t += 60000) });
  const line = [];
  const n = 5 + Math.floor(r() * 45);
  for (let i = 0; i < n; i++) {
    const [name, input] = randomAction(r);
    await rc.act(name, input, { actor: 'bot' + (i % 3) }).catch(() => {});
    line.push(rc.history({ limit: 1 })[0]);
  }
  await rc.dispatch(Object.fromEntries(['sorry', 'receipt', 'refund', 'brag', 'declined'].map((k) => [k, async () => {}])));
  return { rc, line, r };
}

/** A random edit to history, as both a Retcon change and a plain edit of the list for the oracle. */
export function randomChange(r, line, gone, auto, code) {
  const alive = line.filter((a) => !gone.has(a.id)), any = () => alive[Math.floor(r() * alive.length)];
  const kind = Math.floor(r() * 6);
  if (kind === 5 && gone.size) { const id = [...gone.keys()][Math.floor(r() * gone.size)]; gone.delete(id); return { restore: [id] }; }
  if (kind === 1) { const a = any(); let next; do next = randomAction(r); while (next[0] !== a.name); a.input = next[1]; return { amend: { [a.id]: next[1] } }; }
  if (kind === 2) { const a = any(), [name, input] = randomAction(r); return { insert: [{ [r() < 0.5 ? 'before' : 'after']: a.id, name, input }] }; }
  if (kind === 3 && alive.some((a) => a.name === 'order')) { const p = patches(auto); Object.assign(code, p); return { patch: p }; }
  const ids = [...new Set([any(), ...(r() < 0.3 ? [any()] : [])].map((a) => a.id))];
  for (const id of ids) gone.set(id, true);
  return { remove: ids };
}

const read = (all) => Object.fromEntries(['acct', 'item', 'ord', 'stat', 'slot', 'memo'].map((t) => [t, all(`SELECT * FROM ${t} ORDER BY 1`)]));

test(`${RUNS} random histories: every repair equals replaying everything from scratch`, async () => {
  const seen = {};
  let repairs = 0, skipped = 0, total = 0;
  for (let s = SEED; s < SEED + RUNS; s++) {
    const { rc, line, r } = await build(s, false);
    const gone = new Map(), code = handlers(false);
    // Several repairs in a row, so the log a repair writes is itself put to the test.
    for (let k = 0; k < 4; k++) {
      if (line.filter((a) => !gone.has(a.id)).length < 2) break;
      const change = randomChange(r, line, gone, false, code);
      const plan = await rc.plan(change);
      const why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      total += plan.line.length; skipped += plan.count.untouched;
      const { summary } = plan;
      for (const o of Object.keys(summary)) if (typeof summary[o] === 'number') seen[o] = (seen[o] ?? 0) + summary[o];
      if (change.insert) { const pos = plan.line.find((a) => a.inserted); line.splice(line.findIndex((a) => a.pos > pos.pos) < 0 ? line.length : line.findIndex((a) => a.pos > pos.pos), 0, { ...pos }); }
      await plan.apply();
      const oracle = await fromScratch(schema(false), code, line.filter((a) => !gone.has(a.id)));
      const theirs = read((q) => oracle.db.prepare(q).all().map((x) => Object.values(x)));
      assert.deepEqual(read((q) => rc.raw.all(q).rows), theirs, why);
      const want = Object.fromEntries(rc.raw.all('SELECT id, want FROM _retcon_effects WHERE want IS NOT NULL').rows);
      assert.deepEqual(want, oracle.effects, 'effects, ' + why);
      const states = Object.fromEntries(rc.raw.all("SELECT id, state, error FROM _retcon_log WHERE ended IS NULL AND state != 'removed'").rows.map(([id, st, e]) => [id, st === 'ok' ? 'ok' : 'failed: ' + e]));
      assert.deepEqual(states, oracle.states, 'outcomes, ' + why);
      assert.deepEqual(rc.world.unclaimed(), []);
      oracle.db.close();
      repairs++;
    }
    rc.close();
  }
  console.log(`  ${repairs} repairs over ${total} actions; ${skipped} were proven untouched without running anything`, JSON.stringify(seen));
});

test('automatic ids: a shortcut repair equals running everything, and surviving rows keep their ids', async () => {
  for (let s = SEED + 50000; s < SEED + 50000 + RUNS; s++) {
    const { rc, line, r } = await build(s, true);
    const gone = new Map();
    for (let k = 0; k < 3; k++) {
      if (line.every((a) => gone.has(a.id))) break;
      const change = randomChange(r, line, gone, true, {});
      const quick = await rc.plan(change), slow = await rc.plan(change, { brute: true });
      const why = `seed ${s}, repair ${k}: ${JSON.stringify(change)}`;
      quick.settleCopy(); slow.settleCopy();
      const a = quick.world.snapshot();
      assert.deepEqual(a, slow.world.snapshot(), why);
      assert.deepEqual(quick.outside, slow.outside, why);
      slow.discard();
      const before = new Map(rc.raw.all("SELECT id, pins, state FROM _retcon_log WHERE ended IS NULL AND name='order'").rows.map((x) => [x[0], x]));
      await quick.apply();
      assert.deepEqual(rc.world.snapshot(), a, 'applied, ' + why);
      for (const [id, pins, state] of rc.raw.all("SELECT id, pins, state FROM _retcon_log WHERE ended IS NULL AND name='order'").rows) {
        const was = before.get(id);
        if (was && was[2] === 'ok' && state === 'ok' && was[1] !== '{}' && pins !== '{}') assert.equal(pins, was[1], 'order id moved, ' + why);
      }
    }
    rc.close();
  }
});
