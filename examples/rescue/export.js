// Turns the two recorded databases (before and after the correction) into the data the demo page shows.
//   node examples/rescue/export.js before.db after.db > studio/night.js
import { reopen } from '../../src/index.js';

const [before, after] = await Promise.all(process.argv.slice(2, 4).map((f) => reopen(f)));
const place = { raven: 'Raven Ridge', mill: 'Mill Gully', tarn: 'Upper Tarn', quarry: 'Old Quarry', base: 'Base' };
const about = {
  report: (r) => [`${r[2]}, ${place[r[4]] ?? 'no place'}`, r[3]],
  sector: (r, was) => (was[5] === r[5] ? [`${r[1]}, hazards`, r[4]] : [`${r[1]}, search priority ${r[5]}`, r[6]]),
  team: (r) => [`${r[1]} team to ${place[r[4]]}`, r[5]],
  kit: (r) => [`${r[2]} × ${r[1]} for ${place[r[3]]}`, r[4]],
  drone_flight: (r) => [`Drone at ${r[2]} over ${place[r[1]]}`, r[3]],
  briefing: (r) => [`Briefing: ${r[1]}`, r[2]],
  volunteer: (r) => [`${r[1]}: ${r[4]}`, r[3]],
  radio: (r) => [`Radio ${r[0]}: ${r[2]}`, r[3] ? `given to ${r[3]}` : `battery ${r[1]} percent`],
};
const said = (a) => [
  ...a.changes.map(([t, , was, now]) => about[t](now, was ?? [])),
  ...a.effects.map((e) => [`${{ radio: 'Radio call', notice: 'Notice', phone: 'Phone call' }[e.kind]} to ${{ all: 'everyone', sister: 'her sister' }[e.payload.to] ?? e.payload.to}`, e.payload.text]),
];
const why = {};
for (const r of (await after.revisions())) for (const e of r.entries) if (r.by !== 'Shift lead' && !/^(The|This) /.test(r.reason)) why[e.id] ??= r.reason;
const asked = new Set((await after.revisions())[0].entries.filter((e) => e.outcome === 'held').map((e) => e.id));
for (const r of (await after.revisions())) for (const e of r.entries) if (e.outcome === 'held') asked.add(e.id);
const agents = new Map();
for (const a of (await before.history({ limit: 1e9 }))) {
  const g = agents.get(a.actor) ?? { name: a.actor, looks: 0, did: [] };
  agents.set(a.actor, g);
  if (a.name === '@look') { g.looks++; continue; }
  const was = said((await before.action(a.id))), now = said((await after.action(a.id)));
  if (!was.length) continue; // wrote nothing
  const same = JSON.stringify(was) === JSON.stringify(now);
  g.did.push({ id: a.id, state: !asked.has(a.id) ? (same ? 'left' : 'fixed') : same ? 'kept' : 'changed', was, ...(same ? {} : { now }) });
}
console.log('// Recorded from a real run by ten AI agents. Written by examples/rescue/export.js; do not edit.');
console.log(`export const agents = ${JSON.stringify([...agents.values()], null, 1)};`);
await before.close(); await after.close();
