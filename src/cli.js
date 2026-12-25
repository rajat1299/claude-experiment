#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { open, reopen } from './index.js';
import { dump, json } from './codec.js';
import { columnsOf, leftovers } from './fields.js';
import { clip, letters, mark, news, question, rebuilt, report, rowDiff, sentence, stamp, status, story, tables, transferred, what } from './words.js';

process.removeAllListeners('warning');
process.on('warning', (w) => { if (!/SQLite is an experimental/.test(w.message)) console.error(w.message); });

const HELP = `retcon: take one action out of history, keep everything that did not depend on it

Start
  retcon init app.db                     watch a database (adds tables and triggers named _retcon_*, in PostgreSQL in a schema _retcon)
                                         app.db can also be postgres://… or env:DATABASE_URL
  retcon demo shop.db                    make a small shop with a mistake in it, to try things on
  retcon studio app.db                   see it in your browser
  retcon rebuild new.db --from backup.db --log log.jsonl [--now app.db]
                                         the mistake was made before you had Retcon. This makes new.db: a copy of the backup, with
                                         everything in the log done again and written down. --now says where the log does not
                                         explain what is in the database today. The log is what PostgreSQL writes with
                                         log_statement = 'all' (text, csv or json), or JSON, one object on each line:
                                         {"at": "2026-12-24T18:30", "actor": "Planner", "session": "p1", "sql": "…", "params": []}
                                         and, if you have them, "task" (what the session was for) and "note" (why this)
                                         and for a message that was sent {…, "kind": "email", "payload": {…}}
                                         Several: --log a --log b. --database shop if a log is about more than one,
                                         --since if it begins before the backup was made
                                         --agents Planner,Cook if an agent opens a new connection for each statement (as with
                                         psql): everything under that name is one conversation then, so that what it looked at
                                         counts for what it did next. Without it, each connection is a conversation of its own
  retcon transfer new.db --onto app.db   bring what was corrected in such a copy into the database that has been in use since.
                                         Tables marked with happened are left as they are.
                                         Only shows what it would do, until you add --apply
  retcon shorten app.db --before 2026-12-01       delete the older part of history, which can then no longer be repaired
  retcon forget app.db --apply           stop watching, and delete everything Retcon wrote down

Look
  retcon log app.db [--actor A] [--find Merlin] [--since 2026-12-24] [--limit 30]
  retcon show app.db 42                  what one action was given, saw, changed and sent, and earlier versions of it
  retcon tables app.db                   the tables and their columns
  retcon why app.db orders 17            every action that shaped one row (two-part key: orders 17 3)
  retcon status app.db                   what is left to do

Change the past (these only show what would happen; add --apply to make it real)
  retcon undo app.db 42 [43 …]           take actions out
  retcon restore app.db 42               put back what was taken out
  retcon amend app.db 42 '{"price": 389}'         correct what the action was given, by name; the rest stays as it was
  retcon amend app.db 42 '{"bare wood": "painted wood"}'    the same by what it says, also inside a longer text
  retcon amend app.db 42 '{"sql": "UPDATE …"}'    put another statement in its place
  retcon distrust app.db --actor "Pricing agent" [--since 42]
  retcon repairs app.db                  repairs made so far
  retcon back app.db 3 --apply           undo repair 3 and any repairs after it

Afterwards
  retcon questions app.db [42] [--actor A]        decisions to make again; with a number, everything about one
  retcon decide app.db 42 [43 …] keep             it still stands
  retcon decide app.db 42 drop                    it should not have been done. Answers count at once; back undoes them,
                                         and --preview only shows what would happen
  retcon decide app.db 42 '{"price": 389}'        do it with this value, or '{"sql": "…"}' for something else.
                                         '{"2.sql": "…"}' replaces the second statement of several, and - reads it from stdin
                                         several numbers can get the same: 30 31 32 '{"Friday": "Saturday"}'
                                         (what was done by code needs --code to be done differently)
                                         --also '[{"kind": "email", "payload": {…}}]' adds something nobody did then
  retcon decide app.db unrelated keep             keep every decision that mentions nothing that changed
  retcon letters app.db [--with "command"]   messages that went out and no longer match what should have been said, and
                                         those that never went out and should have;
                                         the command gets each as JSON, and those it succeeds for are settled
  retcon settle app.db <id> [--note …]   mark one as dealt with
  retcon happened app.db dose walk       rows of these tables say what was done in the world (a dose given). Where a repair
                                         makes them say something else, that is on the list of letters too (--not to unmark)

Messages
  retcon outbox app.db                   what is waiting to be sent
  retcon deliver app.db email --with "command"    runs the command once for each, message on stdin, marks it sent if it succeeds

Agents
  retcon mcp app.db --as "Support agent" [--task "what it is for"] [--allow-repair]
                                         --allow-repair lets this agent change the past too
  retcon serve postgres://localhost      let in programs that know nothing about Retcon. They connect to port 5433 instead
                                         of to PostgreSQL, and every transaction is recorded with what it read
                                         [--port 5433] [--looks also records what ordinary programs only looked at]
  --programs web,worker                  with any command: these are ordinary programs, where one transaction has
                                         nothing to do with the next. Remembered, and saves you many questions
  Or from any shell. Keep --session the same for one agent, so Retcon knows what it has read:
  retcon look app.db "SELECT …" --as "Planner" --session p1 [--params '[…]']
  retcon do app.db "UPDATE …" --as "Planner" --session p1 --why "…"
  retcon send app.db email '{"to": …}' --as "Planner" --session p1 --why "…"

Options
  --code file.js   a module exporting "handlers", so actions done by code can run again
  --ask "command"  ask agents again right away: the question goes to stdin (and as JSON in $RETCON_QUESTION), the answer is JSON on stdout
  --only-related   with --ask: keep the decisions that mention nothing that changed, without asking. That is a guess
  --by, --reason   written down with the repair
  --json           for scripts`;

const OPTIONS = { allowPositionals: true, options: {
    from: { type: 'string' }, onto: { type: 'string' }, agents: { type: 'string' }, log: { type: 'string', multiple: true }, now: { type: 'string' }, database: { type: 'string' },
    with: { type: 'string' }, version: { type: 'boolean' },  actor: { type: 'string' }, session: { type: 'string' }, since: { type: 'string' }, before: { type: 'string' }, limit: { type: 'string' }, apply: { type: 'boolean' }, code: { type: 'string' }, ask: { type: 'string' },
  by: { type: 'string' }, reason: { type: 'string' }, note: { type: 'string' }, find: { type: 'string' }, preview: { type: 'boolean' }, not: { type: 'boolean' }, also: { type: 'string' }, json: { type: 'boolean' }, as: { type: 'string' }, task: { type: 'string' }, 'allow-repair': { type: 'boolean' }, 'only-related': { type: 'boolean' }, looks: { type: 'boolean' }, port: { type: 'string' }, programs: { type: 'string' }, why: { type: 'string' }, params: { type: 'string' }, help: { type: 'boolean', short: 'h' } } };
let parsed;
try { parsed = parseArgs(OPTIONS); } catch (e) { console.error(`retcon: ${e.message.split('. ')[0]}. Run retcon --help.`); process.exit(1); }
const { values: o, positionals: [cmd, given, ...rest] } = parsed;

// $DATABASE_URL written as env:DATABASE_URL keeps a password out of the list of running programs. `file` is what is shown to people.
const where = given?.startsWith('env:') ? process.env[given.slice(4)] ?? '' : given;
const file = where !== given ? given : given?.replace(/^(postgres(?:ql)?:\/\/[^:/@]*):[^@]*@/, '$1:…@');

const print = (v, text) => console.log(o.json ? json(v, 2) : text);
const id = (s) => { const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new Error(`"${s ?? ''}" is not an action number.`); return n; };
const fromJson = (s, what) => { try { return JSON.parse(s === '-' ? readFileSync(0, 'utf8') : s); } catch { throw new Error(`${what} must be valid JSON.`); } };

const date = (s) => { const t = Date.parse(s); if (Number.isNaN(t)) throw new Error(`"${s}" is not a date. Write it like 2026-12-24 or 2026-12-24T18:30.`); return t; };
const LIMIT = Number(o.limit ?? 30);
if (!Number.isInteger(LIMIT) || LIMIT < 1) { console.error('retcon: --limit must be a whole number.'); process.exit(1); }

/** Run a command with something on stdin. Resolves to what it printed. */
const shell = (command, text, env = {}) => new Promise((ok, no) => {
  const p = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('error', no);
  p.stdin.on('error', () => {}); // it may not care to read
  p.on('close', (c) => (c ? no(new Error(`"${command}" stopped with code ${c}.`)) : ok(out)));
  p.stdin.end(text);
});
const asker = (command) => command && (async (brief) => {
  if (o['only-related'] && !brief.related) return { verdict: 'keep', reason: 'Nobody was asked, because it mentions nothing that is different.' };
  // For a program that answers, the same as JSON. One variable cannot be longer than this on Linux.
  const whole = json(brief), out = await shell(command, question({ brief }), whole.length < 1e5 ? { RETCON_QUESTION: whole } : {});
  let answer;
  try { answer = JSON.parse(/\{[\s\S]*\}/.exec(out)[0]); } catch { /* said below */ }
  if (!['keep', 'drop', 'replace', 'hold'].includes(answer?.verdict)) throw new Error(`The --ask command has to print {"verdict":"keep"}, {"verdict":"drop"}, {"verdict":"replace","input":{…}} or {"verdict":"hold"} to leave it for a person. It printed: ${clip(out, 200) || 'nothing'}`);
  return answer;
});

async function change(rc, what) {
  const plan = await rc.plan(what, { rethink: asker(o.ask) });
  const { summary, rows, outside, broken } = plan, rest = Object.entries(what.amend ?? {}).flatMap(([n, input]) => { const e = plan.entries.find((x) => x.id === Number(n)); return e ? forgotten(rc, e.name, e.input, input) : []; }).join('');
  const lost = byCode(plan);
  if (o.apply) {
    if (broken.length) { await plan.discard(); throw new Error(`Nothing was changed, because the new version of action ${broken[0].id} fails: ${broken[0].error}`); }
    const text = report(plan, { rows: LIMIT, done: true }), done = await plan.apply({ by: o.by ?? process.env.USER ?? null, reason: o.reason ?? null }), s = await rc.status();
    print({ applied: done, rows, outside, status: s }, `${text}\n${rest}${lost}\nDone. This is repair ${done.rev}. To undo it: retcon back ${file} ${done.rev} --apply\n${status(s)}${hints(s)}${s.open ? '' : await deeds(rc)}`);
  } else {
    print({ summary, rows, outside, entries: plan.entries }, `${report(plan, { rows: LIMIT })}\n${rest}${lost}\nNothing has been changed. Add --apply to make it real.`);
    await plan.discard();
  }
}
/** Corrected in one place, and still there in another. */
const forgotten = (rc, name, was, now) => leftovers(name, was, now, columnsOf(rc.world)).map((f) => `\nNote: ${json(f.value)} is still there as "${f.name}". If that should change too, give both.`);
const code = o.code ? ` --code ${o.code}` : '';
const hints = (s) => (s.open ? `\n  retcon questions ${file}${code}` : '') + (s.correct || s.done ? `\n  retcon letters ${file}` : '') + ((s.open || s.correct) && file.includes(':…@') ? '\n(… stands for your password)' : '');
/** Six agents out of six said it by themselves: the record now says 210 mg, but the dog was given 30. */
async function deeds(rc) {
  if ((await rc.happened()).length) return '';
  const t = [...new Set((await rc.deeds([...rc.world.tables.keys()])).map((x) => x.kind))];
  return t.length ? `\n\nThe rows that were corrected (in ${t.join(', ')}) now say what should have been. Do some of them say what was really done, like a dose given or a walk taken?\nThen name those tables, and what was done differently is on this list as well: retcon happened ${file} ${t.at(-1)}` : '';
}
const byCode = (plan) => (plan.entries.some((e) => /^No code is registered/.test(e.reason ?? '')) ? '\nSome of these actions were done by code. Add --code with the file that exports it, and they run again instead of waiting for you.' : '');

/** One step of an agent that works from a shell. */
async function me(rc) {
  if (!o.as || !o.session) throw new Error('Say who is acting with --as "Name" --session any-id.');
  return rc.session({ actor: o.as, id: o.session, task: o.task ?? null });
}
const params = () => (o.params ? fromJson(o.params, '--params') : []);

/** A row that people know by name has a key they do not know. */
async function meant(rc, t, word) {
  const q = (c) => `coalesce(CAST("${c.replaceAll('"', '""')}" AS TEXT),'')`;
  const { rows } = await rc.raw.own(`SELECT * FROM (SELECT ${t.key.map((i) => q(t.cols[i])).join(" || ' ' || ")} AS k, ${t.cols.map(q).join(" || '\u0001' || ")} AS v FROM ${t.full ?? `"${t.name.replaceAll('"', '""')}"`}) x WHERE lower(v) LIKE ? LIMIT 3`, [`%${String(word).toLowerCase()}%`]);
  return rows.length ? `\nThese rows mention it: ${rows.map(([k, v]) => `${k} (${clip(v.split('\u0001').filter(Boolean).join(', '), 60)})`).join('; ')}. Use the first part: retcon why ${file} ${t.name} ${rows[0][0]}` : '';
}

const commands = {
  async look(rc) { console.log(json(await (await me(rc)).look(rest[0] ?? '', params()), 1)); },
  async do(rc) { const r = await (await me(rc)).do(rest[0] ?? '', params(), { note: o.why ?? null }); console.log(json({ action: rc.last, ...(Array.isArray(r) ? { rows: r } : r) })); },
  async send(rc) { const r = await (await me(rc)).effect(rest[0], fromJson(rest[1], 'The message'), { note: o.why ?? null }); console.log(json({ action: rc.last, ...r, ...(r?.queued && { goesOut: `with retcon deliver ${file} ${r.queued} --with "command"` }) })); },
  async init(rc) { print({ watching: [...rc.world.tables.keys()], notWatching: Object.fromEntries(rc.world.unwatched) }, `Watching ${rc.world.tables.size} table(s): ${[...rc.world.tables.keys()].join(', ')}.\n${[...rc.world.unwatched].map(([n, why]) => `Not watching ${n}, because ${why}.\n`).join('')}${(rc.world.warnings ?? []).map((w) => `Note: ${w}\n`).join('')}Changes from any program are recorded from now on. To record what agents read as well, give them: retcon mcp ${file} --as "Agent name"`); },
  async tables(rc) { const t = [...rc.world.tables.values()].map(({ name, cols, types }) => ({ name, cols, types })); print(t, tables(rc)); },
  async log(rc) { const h = await rc.history({ limit: LIMIT, actor: o.actor, session: o.session, since: o.since && date(o.since), text: o.find }); print(h, (h.length === LIMIT ? `Only the last ${LIMIT}. --limit shows more, --find looks for something in all of them.\n` : '') + h.map((a) => `${String(a.id).padStart(6)}  ${stamp(a.ts)}  ${(a.actor ?? '').padEnd(18).slice(0, 18)}  ${mark(a)}${sentence(a)}`).join('\n') || (o.find || o.actor || o.session || o.since ? 'Nothing on record matches that.' : 'Nothing has been recorded yet.')); },
  async show(rc) {
    const a = await rc.action(id(rest[0]));
    if (!a) throw new Error(`There is no action ${rest[0]}.`);
    print(a, await story(rc, a));
  },
  async why(rc) {
    const [name, ...parts] = rest, t = rc.world.find(name ?? '');
    if (!t) throw new Error(`There is no table "${name ?? ''}".`);
    const cols = t.key.map((i) => t.cols[i]), key = parts.length === 1 && (cols.length === 1 || parts[0][0] === '[') ? parts[0] : null;
    if (key == null && parts.length !== cols.length) throw new Error(`Rows of ${t.name} are found by ${cols.join(' and ')}. Give ${cols.length === 1 ? 'one value' : 'them in that order'}.`);
    // The key of a composite row is written down as JSON, with numbers as numbers.
    const tries = key != null ? [key] : parts.reduce((all, v) => all.flatMap((k) => (/^-?\d+(\.\d+)?$/.test(v) ? [[...k, Number(v)], [...k, v]] : [[...k, v]])), [[]]).map((v) => json(v));
    let w = [];
    for (const k of tries) if (!w.length) w = await rc.why(t.name, k);
    const done = [];
    for (const x of w) done.push(await rc.action(x.action));
    print(w, w.map((x, i) => { const a = done[i]; return `#${a.id}  ${stamp(a.ts)}  ${a.actor}: ${sentence(a)}${x.removed ? '  [taken out]' : ''}\n        ${x.removed ? 'did, before it was taken out: ' : ''}${rowDiff(x.before, x.after)}`; }).join('\n') || `Nothing on record has touched a row of ${t.name} with ${cols.join(', ')} = ${parts.join(', ')}.${await meant(rc, t, parts[0])}`);
  },
  async status(rc) { const s = await rc.status(); print(s, status(s) + hints(s)); },
  async repairs(rc) { const l = await rc.revisions(); print(l.map(({ entries, ...r }) => ({ ...r, touched: entries.length })), l.map((r) => `${String(r.rev).padStart(4)}  ${stamp(r.ts)}  ${(r.by ?? '').padEnd(12)}  ${what(r.change)}${r.reason ? `: ${r.reason}` : ''}`).join('\n') || 'No repairs yet.'); },
  back: (rc) => change(rc, { back: id(rest[0]) }),
  async forget(rc) {
    if (!o.apply) return print({ actions: await rc.size() }, `This would delete Retcon's record of ${await rc.size()} actions and stop watching. Your own tables stay as they are. Add --apply to do it.`);
    await rc.forget();
    print({ forgotten: true }, 'Retcon is gone from this database.');
  },
  async shorten(rc) {
    if (!o.before) throw new Error('Say from when on history should stay: --before 2026-12-01');
    const { gone, stay, waits } = await rc.shorten({ before: date(o.before), apply: o.apply });
    print({ gone, stay, waits, done: !!o.apply }, `${o.apply ? '' : 'This would delete the record of '}${gone} action(s)${o.apply ? ' deleted from history' : ', which can then no longer be repaired'}. ${stay} ${o.apply ? 'are left' : 'stay'}.${waits ? '\nIt stops there because something from then is still open (see retcon status), or matters to an action that was taken out and can still be put back.' : ''}${o.apply || !gone ? '' : ' Your own tables are left as they are. Add --apply to do it. It cannot be undone.'}`);
  },
  async outbox(rc) { const l = await rc.outbox(), wait = (await rc.onHold()).length; print(l, (l.map((e) => `  ${e.kind} ${json(e.want)}  [${e.id}]`).join('\n') || 'Nothing is waiting to be sent.') + (wait ? `\n${wait} more wait for a decision: retcon questions ${file}` : '')); },
  async deliver(rc) {
    if (!rest[0] || !o.with) throw new Error('Say what to deliver and how: retcon deliver app.db email --with "command"');
    const n = await rc.dispatch({ [rest[0]]: (message, key) => shell(o.with, json(message), { RETCON_ID: key }) });
    print({ delivered: n }, `${n} sent.`);
  },
  undo: (rc) => change(rc, { remove: (rest.length ? rest : [undefined]).map(id) }),
  restore: (rc) => change(rc, { restore: (rest.length ? rest : [undefined]).map(id) }),
  amend: async (rc) => change(rc, { amend: { [id(rest[0])]: await rc.correct(id(rest[0]), fromJson(rest[1], 'The new input')) } }),
  distrust: (rc) => change(rc, { distrust: { actor: o.actor, session: o.session, since: o.since ? id(o.since) : null } }),
  async letters(rc) {
    if (o.with) {
      let n = 0;
      for (const { id: key, action, kind, row, type, sent, want } of await rc.amends()) { await shell(o.with, json({ id: key, action, kind, row, type, sent, want }), { RETCON_ID: key }); await rc.settle(key, o.note); n++; }
      return print({ settled: n }, `${n} dealt with.`);
    }
    const l = await rc.amends(); const s = await rc.status(); print(l, `${l.length ? letters(l, true).join('\n') : (await rc.happened()).length ? 'Nothing to put right.' : `None of the ${s.sent} message(s) sent so far need correcting.`}${s.open ? `\n${s.open} decision(s) are still open and may add to this: retcon questions ${file}` : ''}${s.waiting ? `\n${s.waiting} message(s) have not been sent yet: retcon outbox ${file}` : ''}${await deeds(rc)}`);
  },
  async happened(rc) {
    const all = await rc.happened(rest, { not: !!o.not }), n = (await rc.deeds()).length;
    print(all, all.length ? `Rows of ${all.join(', ')} say what was done in the world.${n ? ` ${n} of them ${n === 1 ? 'says' : 'say'} something else now than when it was done: retcon letters ${file}` : ''}` : `No table is marked as a record of things done in the world. To mark one: retcon happened ${file} dose`);
  },
  async settle(rc) { if (!rest[0]) throw new Error(`Which one? retcon letters ${file} shows an id at the end of each line.`); if (!(await rc.amends()).some((e) => e.id === rest[0])) throw new Error(`Nothing open has the id ${rest[0]}.`); await rc.settle(rest[0], o.note); print({ settled: rest[0] }, 'Marked as dealt with.'); },
  async questions(rc) {
    if (o.ask) {
      // The oldest first: another answer there can change what the later ones are about, or settle them.
      const ask = asker(o.ask), wanted = (x) => (!o.actor || x.actor?.toLowerCase() === o.actor.toLowerCase()) && (!rest[0] || x.id === id(rest[0])) && x.brief, done = [];
      for (const seen = new Set(); ;) {
        const h = (await rc.held()).find((x) => wanted(x) && !seen.has(x.id + dump(x.brief.seen)));
        if (!h) break;
        seen.add(h.id + dump(h.brief.seen));
        const answer = await ask(h.brief);
        if (answer.verdict !== 'hold') await rc.decide(h.id, { ...answer, by: h.actor });
        done.push({ id: h.id, ...answer });
        if (!o.json) console.log(`#${h.id}  ${h.actor}: ${answer.verdict}${answer.reason ? `. ${answer.reason}` : ''}`);
      }
      const s = await rc.status();
      return print({ answers: done, status: s }, `${done.length ? '' : 'No decisions are waiting.\n'}${status(s)}${hints(s)}`);
    }
    const h = (await rc.held()).filter((x) => (!o.actor || x.actor?.toLowerCase() === o.actor.toLowerCase()) && (!rest[0] || x.id === id(rest[0])));
    if (rest[0] || !h.length) return print(h, h.map((x) => question(x, `retcon decide ${file} ${x.id}`)).join('') || (rest[0] ? `Action ${rest[0]} is not waiting for a decision.` : 'No decisions are waiting.'));
    const done = new Map();
    for (const x of h) done.set(x.id, await rc.action(x.id));
    const show = (x) => `#${x.id}  ${x.actor}: ${sentence(done.get(x.id))}`, far = h.filter((x) => x.brief?.related === false), near = h.filter((x) => !far.includes(x));
    // Whoever said which conversation this is has said that it is one, and so has somebody who looks first and then acts.
    const free = far.filter((x) => x.session !== x.actor && !x.session?.startsWith(x.actor + '/') && !x.brief.seen.some((s) => s.id !== x.id && /^\s*(select|with|table)\b/i.test(s.did.sql ?? '')));
    print(h, [...near.map((x) => [show(x), ...news(x).map((l) => '      ' + l)].join('\n')),
      far.length && `\nThese came after the change but do not mention what is different.${near.length ? ' Leave them until the ones above are answered: this list is worked out again after each answer.' : ''} Then read them once: a choice can rest on something without mentioning it, like a room that was only taken because another was full. To keep all that are left: retcon decide ${file} unrelated keep\n${far.map(show).join('\n')}`,
      free.length > 4 && `\nIs ${[...new Set(free.map((x) => x.actor))].join(' or ')} an ordinary program, where one transaction has nothing to do with the next? Say so with --programs ${[...new Set(free.map((x) => x.actor))].join(',')} and it is never asked about these again.`,
      `\nAnswer with: retcon decide ${file} ${near[0]?.id ?? far[0].id}${code} keep, or drop, or a new input. Everything about one: retcon questions ${file} ${near[0]?.id ?? far[0].id}`].filter(Boolean).join('\n'));
  },
  async decide(rc) {
    const answer = rest.at(-1), which = rest.slice(0, -1);
    if (!which.length) throw new Error('Which action, and keep, drop or a new input?');
    if (!/^[-{]/.test(answer.trim()) && !['keep', 'drop'].includes(answer)) throw new Error(`Answer keep, drop or a new input in braces, like '{"price": 389}'. "${clip(answer, 40)}" is none of these.`);
    const given = ['keep', 'drop'].includes(answer) ? { verdict: answer } : fromJson(answer, 'The new input');
    const verdict = given?.verdict ? given : { verdict: 'replace', input: given };
    const before = await rc.held(), ids = which[0] === 'unrelated' ? before.filter((h) => h.brief?.related === false).map((h) => h.id) : which.map(id);
    if (o.also) verdict.also = fromJson(o.also, '--also');
    if (ids.length > 1 && verdict.also) throw new Error('--also goes with one decision at a time.');
    if (ids.length > 1 && verdict.verdict === 'replace' && ['sql', 'steps', 'payload'].some((k) => k in Object(verdict.input))) throw new Error('A whole new input can only be for one action. For several, give the values or words that change.');
    // Nothing is decided unless all of them can be.
    const odd = ids.filter((n) => !before.some((h) => h.id === n));
    if (odd.length) throw new Error(`Nothing was decided, because ${odd.map((n) => '#' + n).join(', ')} ${odd.length === 1 ? 'is' : 'are'} not waiting for a decision.`);
    if (ids.length > 1 && verdict.verdict === 'replace') for (const n of ids) await rc.correct(n, verdict.input);
    if (o.preview) {
      if (verdict.verdict === 'keep' || ids.length > 1) throw new Error(ids.length > 1 ? 'Preview one at a time, please.' : 'Keeping changes nothing, so there is nothing to preview.');
      const { plan } = await rc.decide(ids[0], { ...verdict, preview: true });
      print({ rows: plan.rows, summary: plan.summary }, `${report(plan, { rows: LIMIT })}\n\nNothing has been changed. Leave out --preview to answer.`);
      return plan.discard();
    }
    const notes = [], done = [], gone = [], texts = [], revs = [];
    for (const n of ids) {
      // The answer to an earlier one can settle a later one.
      if (done.length && !(await rc.held()).some((h) => h.id === n)) { gone.push(n); continue; }
      const was = await rc.action(n), r = await rc.decide(n, { ...verdict, by: o.by ?? process.env.USER ?? null, reason: o.reason ?? verdict.reason ?? null });
      done.push(n);
      const now = await rc.action(n);
      notes.push(...(now.state === 'failed' ? [`Note: #${n} does not go through any more: ${now.error}`] : []), ...forgotten(rc, was.name, was.input, now.input).map((x) => x.trim()));
      if (r) { texts.push(report(r.plan, { rows: LIMIT, done: true }) + byCode(r.plan).replace(/^\n/, '\n\n')); revs.push(r.rev); }
    }
    const s = await rc.status(), more = (await rc.held()).filter((h) => !before.some((b) => b.id === h.id)).length;
    print({ decided: done, settledByOthers: gone, repairs: revs, status: s }, [...texts, `Decided ${done.length > 8 ? done.length : done.map((n) => '#' + n).join(', ')}.${gone.length ? ` ${gone.map((n) => '#' + n).join(', ')} no longer needed an answer after that.` : ''}${more ? ` That puts ${more} more decision(s) in question.` : ''}${revs.length ? ` To undo it: retcon back ${file} ${revs[0]} --apply` : ''}`, ...notes, status(s) + hints(s)].join('\n'));
  },
  async transfer(rc) {
    if (!o.onto) throw new Error(`Into which database? retcon transfer ${file} --onto app.db`);
    const { transfer } = await import('./rebuild.js'), open = (await rc.held()).length;
    if (open && o.apply) throw new Error(`${open} decision(s) are still open here. Answer them first: retcon questions ${file}`);
    const t = await transfer(rc, o.onto.startsWith('env:') ? process.env[o.onto.slice(4)] ?? '' : o.onto);
    try { const r = o.apply ? await t.apply() : t; print({ changes: r.changes, left: r.left, applied: !!o.apply }, transferred(r, t.world, { file, onto: o.onto, applied: !!o.apply, open, marked: (await rc.happened()).length > 0 })); } finally { await t.close(); }
  },
  async mcp(rc) { const { serve } = await import('./mcp.js'); await serve(rc, { actor: o.as ?? 'agent', task: o.task ?? null, allowRepair: !!o['allow-repair'] }); return true; },
  async studio(rc) { const { studio } = await import('./studio.js'); await studio(rc, { file, port: Number(o.port ?? 0) }); return true; },
};

try {
  if (o.help || (!cmd && !o.version) || cmd === 'help') {
    // Only what is said about one command: its lines, and those below that belong to them.
    const about = cmd === 'help' ? given : cmd, lines = HELP.split('\n'), mine = lines.filter((l, i) => { while (/^ {30,}/.test(lines[i])) i--; return about && lines[i].startsWith(`  retcon ${about} `); });
    console.log(mine.length ? `${mine.join('\n')}\n\nretcon --help shows everything.` : HELP);
    process.exit(0);
  }
  if (cmd === 'version' || o.version) { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }
  if (!/^(demo|serve|rebuild)$/.test(cmd) && !Object.hasOwn(commands, cmd)) throw new Error(`"${cmd}" is not a command. Run retcon --help.`);
  if (!where) throw new Error(given ? `${given.slice(4)} is not set.` : 'Which database? Give a file name or a postgres:// address.');
  if (cmd === 'serve') {
    if (!/^postgres(ql)?:/.test(where)) throw new Error('Only a PostgreSQL server can be served like this. For SQLite, use retcon mcp, look and do.');
    const { serve } = await import('./gate.js'), gate = await serve(where, { port: Number(o.port ?? 5433), programs: (o.programs ?? "").split(",").filter(Boolean), looks: !!o.looks });
    console.log(`Listening. Connect to 127.0.0.1:${gate.port} instead of ${new URL(where).host}, with the same user, password and database.\nThe name in ?application_name= is the name in the history. "Planner/monday" is Planner, in a conversation called monday.`);
  } else if (cmd === 'rebuild') {
    if (!o.from || !o.log) throw new Error(`Say what to make it from: retcon rebuild ${file} --from backup --log log [--now the database as it is today]`);
    const { readLog, rebuild } = await import('./rebuild.js'), at = (s) => (s?.startsWith('env:') ? process.env[s.slice(4)] ?? '' : s);
    const database = o.database ?? (o.now && /^postgres/.test(at(o.now)) ? decodeURIComponent(new URL(at(o.now)).pathname.slice(1)) : null);
    const r = await rebuild(where, { from: at(o.from), now: at(o.now), log: o.log.flatMap((f) => readLog(readFileSync(f, 'utf8'), { database, agents: (o.agents ?? '').split(',').filter(Boolean) })).filter((x) => !o.since || x.at == null || x.at >= date(o.since)) });
    print({ done: r.done, failed: r.failed, skipped: Object.fromEntries(r.skipped), differs: r.differs, unknown: r.unknown }, rebuilt(r, file, o.now));
    await r.rc.close();
  } else if (cmd === 'demo') {
    const { existsSync } = await import('node:fs');
    if (existsSync(file)) throw new Error(`${file} already exists. Choose a new name.`);
    const { schema, handlers, live } = await import('../examples/company.js');
    const rc = await open(where, { schema, handlers });
    const wrong = await live(rc);
    await rc.close();
    const code = new URL('../examples/company.js', import.meta.url).pathname;
    console.log(`Made ${file}. Action ${wrong} is the mistake: an agent recalled the Alto kettle, but the supplier meant the Alta.\n\nTry:\n  retcon show ${file} ${wrong}\n  retcon amend ${file} ${wrong} '{"product": "alta"}' --code ${code}\n  retcon studio ${file} --code ${code}`);
  } else {
    if (cmd === 'init' && !/^postgres(ql)?:/.test(where) && !(await import('node:fs')).existsSync(where)) throw new Error(`There is no file at ${file}.`);
    const rc = cmd === 'init' ? await open(where) : await reopen(where, { code: o.code });
    if (cmd !== 'forget') await rc.catchUp();
    if (o.programs) { const n = await rc.standAlone(o.programs.split(',').filter(Boolean)); if (n) console.error(`${n} question(s) closed.`); }
    if (!(await commands[cmd](rc))) await rc.close();
  }
} catch (e) {
  console.error('retcon: ' + e.message.replace('Pass ctx.now() or ctx.random() as a parameter instead.', 'For the current time, write :now instead.'));
  process.exit(1);
}
