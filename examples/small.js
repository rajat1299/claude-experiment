// node examples/small.js
import { open } from '../src/index.js';

const rc = await open(':memory:', {
  schema: `CREATE TABLE guide(plant TEXT PRIMARY KEY, water_days INT);
           CREATE TABLE plan(plant TEXT PRIMARY KEY, every INT, by TEXT);
           INSERT INTO guide VALUES('fern', 3), ('cactus', 21);`,
  handlers: {
    // Every action goes through a context, so Retcon knows what it read, wrote and sent.
    fixGuide: (c, { plant, days }) => c.exec('UPDATE guide SET water_days = ? WHERE plant = ?', [days, plant]),
    async makePlan(c, { plant }) {
      const { water_days } = await c.one('SELECT water_days FROM guide WHERE plant = ?', [plant]);
      const by = await c.observe('model', { plant, water_days }, async (q) => (q.water_days < 7 ? 'Ana' : 'the timer')); // a real app would ask a model here
      await c.exec('INSERT INTO plan VALUES(?, ?, ?)', [plant, water_days, by]);
      c.effect('text message', { to: by, says: `Water the ${plant} every ${water_days} days` });
    },
  },
});

await rc.act('fixGuide', { plant: 'fern', days: 30 }, { actor: 'Research agent' }); // action 1, and it is wrong
await rc.act('makePlan', { plant: 'cactus' }, { actor: 'Planner' });
await rc.act('makePlan', { plant: 'fern' }, { actor: 'Planner' });
await rc.dispatch({ 'text message': async (m) => console.log('sent:', m.says) });

const plan = await rc.plan({ remove: [1] }); // nothing has changed yet
console.log(plan.entries.map((e) => `${e.id} ${e.name}: ${e.outcome}`)); // the cactus plan is not even looked at
await plan.apply({ by: 'me', reason: 'the guide was wrong' });

console.log((await rc.amends()).map((x) => [x.type, x.sent, x.want]));
await rc.close();
