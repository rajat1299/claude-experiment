/*
 * One week at an animal shelter. Every job is a short conversation of its own: a few looks, then a decision by the rules
 * in RULES.md. The rules are code here, so there is a right answer: the same week with the right weight from the start.
 */
import { hash, rng } from '../../src/codec.js';

export const schema = `
CREATE TABLE animal(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, species TEXT NOT NULL, weight_kg REAL NOT NULL, allergy TEXT, arrived TEXT NOT NULL);
CREATE TABLE pen(id TEXT PRIMARY KEY, size TEXT NOT NULL);
CREATE TABLE stay(animal TEXT PRIMARY KEY REFERENCES animal(name), pen TEXT NOT NULL UNIQUE REFERENCES pen(id), since TEXT NOT NULL);
CREATE TABLE dose(animal TEXT NOT NULL REFERENCES animal(name), day TEXT NOT NULL, drug TEXT NOT NULL, mg INTEGER NOT NULL, PRIMARY KEY(animal, day, drug));
CREATE TABLE diet(animal TEXT PRIMARY KEY REFERENCES animal(name), food TEXT NOT NULL, grams INTEGER NOT NULL);
CREATE TABLE feed_order(day TEXT NOT NULL, food TEXT NOT NULL, grams INTEGER NOT NULL, PRIMARY KEY(day, food));
CREATE TABLE volunteer(name TEXT PRIMARY KEY, max_kg REAL NOT NULL);
CREATE TABLE walk(day TEXT NOT NULL, volunteer TEXT NOT NULL REFERENCES volunteer(name), animal TEXT NOT NULL REFERENCES animal(name), PRIMARY KEY(day, volunteer), UNIQUE(day, animal));
CREATE TABLE family(name TEXT PRIMARY KEY, species TEXT NOT NULL, max_kg REAL NOT NULL);
CREATE TABLE match(family TEXT PRIMARY KEY REFERENCES family(name), animal TEXT NOT NULL UNIQUE REFERENCES animal(name), day TEXT NOT NULL);
INSERT INTO pen VALUES ${[['S', 6], ['M', 5], ['L', 4]].flatMap(([s, n]) => Array.from({ length: n }, (_, i) => `('${s}${i + 1}','${{ S: 'small', M: 'medium', L: 'large' }[s]}')`)).join(',')};
INSERT INTO volunteer VALUES('Anouk',12),('Bashir',30),('Carmen',60),('Dele',20),('Edda',45);
INSERT INTO family VALUES('Family Ito','dog',8),('Family Berg','cat',10),('Family Okafor','dog',30),('Family Lind','dog',15),('Family Costa','cat',5),('Family Ryan','dog',50),('Family Sato','dog',12),('Family Novak','dog',60),('Family Haddad','cat',10);`;

export const tables = ['animal', 'stay', 'dose', 'diet', 'feed_order', 'volunteer', 'walk', 'match', 'family'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const NAMES = 'Juno Biscuit Moss Olive Pepper Tango Waffle Bruno Clover Figaro Hazel Indigo Jasper Koda Luna Mango Nico Otto Pickle Quill Rufus Saffron'.split(' ');

const up = (n, to) => Math.ceil(n / to - 1e-9) * to;
const dose = (a) => (a.species === 'dog' ? up(a.weight_kg * 5, 10) : a.weight_kg < 4 ? 20 : 40);
const grams = (a) => Math.floor((a.weight_kg * (a.species === 'dog' ? 20 : 15)) / 10 + 0.5 + 1e-9) * 10;
const SIZES = ['small', 'medium', 'large'];

const ANIMAL = 'SELECT name, species, weight_kg, allergy FROM animal WHERE name=?';
const FREE = "SELECT id, size FROM pen WHERE id NOT IN (SELECT pen FROM stay) ORDER BY id";

/**
 * The jobs. `look` gives rows, `act` and `send` are what a job decides to do.
 * With `taste`, people know things that are written down nowhere: who gets along with whom, and who should get a little less.
 */
const liking = (a, b) => hash(`${a}/${b}`) % 1000, first = (list) => list[0], best = (a, name) => (list) => list.toSorted((x, y) => liking(a, name(x)) - liking(a, name(y)))[0];
export const jobsOf = (taste = false) => ({
  async Vet({ look, act }, { name, day }) {
    const [a] = await look(ANIMAL, [name]);
    await act("INSERT INTO dose(animal, day, drug, mg) VALUES(?,?,'wormer',?)", [name, day, taste ? Math.max(10, dose(a) + 10 * (liking('Vet', name) % 3 - 1)) : dose(a)], `Wormer for ${name}`);
  },
  async Pens({ look, act, send }, { name, day }) {
    const [a] = await look(ANIMAL, [name]), free = await look(FREE);
    const least = a.weight_kg < 10 ? 0 : a.weight_kg < 25 ? 1 : 2;
    const pen = SIZES.slice(least).map((s) => (taste ? best(name, (p) => p.id) : first)(free.filter((p) => p.size === s))).find(Boolean);
    if (pen) await act('INSERT INTO stay(animal, pen, since) VALUES(?,?,?)', [name, pen.id, day], `A pen for ${name}`);
    else await send('Foster home', `No pen for ${name} (${a.weight_kg} kg). Please take ${name} home tonight.`, `${name} needs a foster home`);
  },
  async Kitchen({ look, act, send }, { name, day }) {
    if (name) {
      const [a] = await look(ANIMAL, [name]);
      return act('INSERT INTO diet(animal, food, grams) VALUES(?,?,?)', [name, a.allergy === 'chicken' ? 'turkey' : 'chicken', taste ? grams(a) + 10 * (liking('Kitchen', name) % 5) : grams(a)], `Food for ${name}`);
    }
    const all = await look('SELECT food, sum(grams) AS grams FROM diet GROUP BY food ORDER BY food');
    if (!all.length) return;
    await act(`INSERT INTO feed_order(day, food, grams) VALUES${all.map(() => '(?,?,?)').join(',')}`, all.flatMap((f) => [day, f.food, f.grams]), `What everyone eats on ${day}`);
    await send('Feed store', `For ${day}: ${all.map((f) => `${f.food} ${f.grams} g`).join(', ')}.`, `Order for ${day}`);
  },
  async Walks({ look, act, send }, { day }) {
    const dogs = await look("SELECT name, weight_kg FROM animal WHERE species='dog' ORDER BY name"), people = await look('SELECT name, max_kg FROM volunteer ORDER BY name');
    const taken = new Set(), plan = [];
    for (const p of people) { const d = (taste ? best(p.name, (x) => x.name) : first)(dogs.filter((x) => !taken.has(x.name) && x.weight_kg <= p.max_kg)); if (d) { taken.add(d.name); plan.push([p.name, d]); } }
    await act(`INSERT INTO walk(day, volunteer, animal) VALUES${plan.map(() => '(?,?,?)').join(',')}`, plan.flatMap(([p, d]) => [day, p, d.name]), `Who walks whom on ${day}`);
    for (const [p, d] of plan) await send(p, `${day}: you are walking ${d.name} (${d.weight_kg} kg).`, `Tell ${p}`);
  },
  async Matching({ look, act, send }, { family, day, next }) {
    const [f] = await look('SELECT name, species, max_kg FROM family WHERE name=?', [family]);
    const a = (taste ? best(family, (x) => x.name) : first)(await look(`SELECT id, name, weight_kg FROM animal WHERE species=? AND weight_kg<=? AND name NOT IN (SELECT animal FROM match) ORDER BY id${taste ? '' : ' LIMIT 1'}`, [f.species, f.max_kg]));
    if (!a) return;
    await act('INSERT INTO match(family, animal, day) VALUES(?,?,?)', [family, a.name, next], `Someone for ${family}`);
    await send(family, `We would like you to meet ${a.name} (${a.weight_kg} kg). Come by on ${next}.`, `Invite ${family}`);
  },
});

/** The whole week. `weight` is what Intake writes down for Juno. */
export async function week(rc, { weight, taste, at = Date.UTC(2026, 11, 7, 7) }) {
  const rand = rng(20), pick = (lo, hi) => Math.round((lo + rand() * (hi - lo)) * 10) / 10;
  const animals = NAMES.map((name, i) => {
    const species = i && rand() < 0.3 ? 'cat' : 'dog', kg = species === 'cat' ? pick(2.5, 7) : rand() < 0.45 ? pick(3, 10) : rand() < 0.6 ? pick(10, 25) : pick(25, 50);
    return { name, species, weight: i ? kg : weight, allergy: rand() < 0.2 ? 'chicken' : null };
  });
  const families = ['Family Ito', 'Family Berg', 'Family Okafor', 'Family Lind', 'Family Costa', 'Family Ryan', 'Family Sato', 'Family Novak', 'Family Haddad'];
  const jobs = jobsOf(taste);
  let ts = at, task = 0;
  const tick = () => (ts += 7 * 60e3);
  const run = async (actor, given) => {
    const s = await rc.session({ actor, session: `${actor}-${++task}`, task: JSON.stringify(given) });
    await jobs[actor]({
      look: async (sql, p = []) => { const { c, v } = table(await s.look(sql, p, { ts: tick() })); return v.map((r) => Object.fromEntries(r.map((x, i) => [c[i], x]))); },
      act: (sql, p, note) => s.do(sql, p, { ts: tick(), note }),
      send: (to, text, note) => s.send('message', { to, text }, { ts: tick(), note }),
    }, given);
  };
  const desk = await rc.session({ actor: 'Front desk', session: 'desk' }), hand = (sql, p, note) => desk.do(sql, p, { ts: tick(), note });
  for (let d = 0; d < 6; d++) {
    const day = DAYS[d], next = DAYS[d + 1];
    ts = at + d * 864e5;
    if (d) await run('Walks', { day });
    if (d === 2) await hand("UPDATE diet SET grams=300 WHERE animal='Olive'", [], 'Olive leaves half of it');
    if (d === 3) await hand("UPDATE animal SET weight_kg=weight_kg+1.5 WHERE name='Moss'", [], 'Weighed again, Moss is growing');
    if (d === 4) await hand("INSERT INTO volunteer VALUES('Cleo', 25)", [], 'New volunteer');
    for (const a of animals.slice(d * 4, d === 5 ? 22 : d * 4 + 4)) {
      const s = await rc.session({ actor: 'Intake', session: `Intake-${++task}` });
      await s.do('INSERT INTO animal(name, species, weight_kg, allergy, arrived) VALUES(?,?,?,?,?)', [a.name, a.species, a.weight, a.allergy, day], { ts: tick(), note: `${a.name} came in` });
      for (const who of ['Vet', 'Pens', 'Kitchen']) await run(who, { name: a.name, day });
    }
    for (const family of d ? families.slice(d * 2 - 2, d * 2) : []) await run('Matching', { family, day, next });
    await run('Kitchen', { day });
  }
}
const table = (r) => (r.v ? r : Array.isArray(r) ? { c: Object.keys(r[0] ?? {}), v: r.map(Object.values) } : { c: r.columns, v: r.rows });

/** Somebody who follows the rules to the letter answers the questions: the job is done over with the answers as they are now. */
export async function byTheRules(b, taste) {
  const seen = [...b.seen], plan = [];
  let n = 0;
  const job = jobsOf(taste)[b.actor];
  const gone = Symbol('not seen');
  try {
    await job({
      look: async () => { while (seen[n] && !/^select/i.test(seen[n].did.sql ?? '')) n++; const s = seen[n++]; if (!s || s.outcome) throw gone; return table(s.saw).v.map((r) => Object.fromEntries(r.map((x, i) => [table(s.saw).c[i], x]))); },
      act: async (sql, params, note) => plan.push({ note, input: { sql, params } }),
      send: async (to, text, note) => plan.push({ note, input: { payload: { to, text } } }),
    }, JSON.parse(b.task));
  } catch (e) { if (e === gone) return { verdict: 'hold' }; throw e; }
  const d = b.decision, message = d.step === 'effect';
  const mine = plan.filter((p) => ('payload' in p.input) === message), same = message ? mine.find((p) => p.input.payload.to === d.input.payload.to) : mine[0];
  // Whoever plans the walks also tells everyone who has one, and now somebody has who had none.
  const told = [d.input, ...(b.later ?? []).map((s) => s.did)].map((x) => x.payload?.to ?? null), also = message ? [] : plan.filter((p) => p.input.payload && !told.includes(p.input.payload.to)).map((p) => ({ kind: 'message', payload: p.input.payload }));
  // What was done right after this is decided in the same breath.
  const answer = (x) => (x ? { verdict: 'replace', input: x.input, reason: 'By the rules' } : { verdict: 'drop', reason: 'By the rules' });
  const later = Object.fromEntries((b.later ?? []).filter((s) => s.next).map((s) => [s.id, answer(s.did.payload ? plan.find((p) => p.input.payload?.to === s.did.payload.to) : null)]));
  return { ...answer(same), ...(same && also.length && { also }), later };
}

/** All rows, and all messages as they should be. Two weeks are the same if these are. */
export async function state(rc) {
  const out = new Set();
  for (const t of tables) for (const r of (await rc.raw.all(`SELECT * FROM ${t}`)).rows) out.add(`${t} ${JSON.stringify(r)}`);
  for (const [want] of await rc.db('SELECT want FROM _retcon_effects WHERE want IS NOT NULL')) out.add(`message ${want}`);
  return out;
}
