#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { open, reopen } from './index.js';
import { letters, question, report, sentence } from './words.js';

process.removeAllListeners('warning');
process.on('warning', (w) => { if (!/SQLite is an experimental/.test(w.message)) console.error(w.message); });

const HELP = `retcon: take one action out of history, keep everything that did not depend on it

Start
  retcon init app.db                     watch a database (adds tables and triggers named _retcon_*)
                                         app.db can also be postgres://… or env:DATABASE_URL
  retcon demo shop.db                    make a small shop with a mistake in it, to try things on
  retcon studio app.db                   see it in your browser

Look
  retcon log app.db [--actor A] [--limit 30]
  retcon show app.db 42                  what one action was given, saw, changed and sent
  retcon why app.db orders 17            every action that shaped one row

Change the past (shows what would happen; add --apply to make it real)
  retcon undo app.db 42 [43 …]
  retcon amend app.db 42 '{"price": 389}'
  retcon distrust app.db --actor "Pricing agent" [--since 42]
  retcon restore app.db 42               put back something that was taken out

Afterwards
  retcon letters app.db                  messages and payments that no longer match what should have happened
  retcon settle app.db <id> [--note …]   mark one as dealt with
  retcon questions app.db [--actor A]    decisions an agent has to make again
  retcon decide app.db 42 keep|drop|'{"sql": …}'

Agents
  retcon mcp app.db --as "Support agent" [--task …] [--allow-repair]
  Or from any shell. Keep --session the same for one agent, so Retcon knows what it has read:
  retcon look app.db "SELECT …" --as "Planner" --session p1 [--params '[…]']
  retcon do app.db "UPDATE …" --as "Planner" --session p1 --why "…"
  retcon send app.db email '{"to": …}' --as "Planner" --session p1 --why "…"

Options
  --code file.js   a module exporting "handlers", so actions done by code can run again
  --ask "command"  ask an agent again: gets the question on stdin, answers with JSON on stdout
  --by, --reason   written down with the repair
  --json           for scripts`;

const { values: o, positionals: [cmd, given, ...rest] } = parseArgs({ allowPositionals: true, options: {
  actor: { type: 'string' }, session: { type: 'string' }, since: { type: 'string' }, limit: { type: 'string', default: '30' }, apply: { type: 'boolean' }, code: { type: 'string' }, ask: { type: 'string' },
  by: { type: 'string' }, reason: { type: 'string' }, note: { type: 'string' }, json: { type: 'boolean' }, as: { type: 'string' }, task: { type: 'string' }, 'allow-repair': { type: 'boolean' }, port: { type: 'string' }, why: { type: 'string' }, params: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });

// $DATABASE_URL written as env:DATABASE_URL keeps a password out of the list of running programs. `file` is what is shown to people.
const where = given?.startsWith('env:') ? process.env[given.slice(4)] ?? '' : given;
const file = where !== given ? given : given?.replace(/^(postgres(?:ql)?:\/\/[^:/@]*):[^@]*@/, '$1:…@');

const print = (v, text) => console.log(o.json ? JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x), 2) : text);
const id = (s) => { const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new Error(`"${s ?? ''}" is not an action number.`); return n; };
const json = (s, what) => { try { return JSON.parse(s); } catch { throw new Error(`${what} must be valid JSON.`); } };
const stamp = (ts) => new Date(ts).toISOString().slice(0, 16).replace('T', ' ');

/** Ask an outside command, one question at a time. */
const asker = (command) => command && ((brief) => new Promise((ok, no) => {
  const p = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('error', no);
  p.on('close', (c) => {
    if (c) return no(new Error(`The --ask command stopped with code ${c}.`));
    const m = /\{[\s\S]*\}/.exec(out);
    try { ok(JSON.parse(m[0])); } catch { no(new Error(`The --ask command did not answer with JSON: ${out.slice(0, 200)}`)); }
  });
  p.stdin.end(question({ brief }));
}));

async function change(rc, what) {
  const plan = await rc.plan(what, { rethink: asker(o.ask) });
  const { summary, rows, outside } = plan;
  if (o.apply) {
    const text = report(plan), done = await plan.apply({ by: o.by ?? process.env.USER ?? null, reason: o.reason ?? null }), waiting = (await rc.held()).length;
    print({ applied: done, rows, outside }, `${text}\n\nDone. This is repair ${done.rev}.${outside.some((x) => x.type !== 'cancel') ? ' See what to put right with: retcon letters ' + file : ''}${waiting ? `\n${waiting} decision(s) are waiting: retcon questions ${file}` : ''}`);
  } else {
    print({ summary, rows, outside, entries: plan.entries }, `${report(plan)}\n\nNothing has been changed. Add --apply to make it real.`);
    await plan.discard();
  }
}

/** One step of an agent that works from a shell. */
async function me(rc) {
  if (!o.as || !o.session) throw new Error('Say who is acting with --as "Name" --session any-id.');
  return rc.session({ actor: o.as, id: o.session, task: o.task ?? null });
}
const params = () => (o.params ? json(o.params, '--params') : []);

const commands = {
  async look(rc) { console.log(JSON.stringify(await (await me(rc)).look(rest[0] ?? '', params()), null, 1)); },
  async do(rc) { console.log(JSON.stringify(await (await me(rc)).do(rest[0] ?? '', params(), { note: o.why ?? null }))); },
  async send(rc) { console.log(JSON.stringify(await (await me(rc)).effect(rest[0], json(rest[1], 'The message'), { note: o.why ?? null }))); },
  async init(rc) { print({ watching: [...rc.world.tables.keys()] }, `Watching ${rc.world.tables.size} table(s): ${[...rc.world.tables.keys()].join(', ')}.\nChanges from any program are recorded from now on. To record what agents read as well, give them: retcon mcp ${file} --as "Agent name"`); },
  async log(rc) { const h = await rc.history({ limit: Number(o.limit), actor: o.actor, session: o.session }); print(h, h.map((a) => `${String(a.id).padStart(6)}  ${stamp(a.ts)}  ${(a.actor ?? '').padEnd(18).slice(0, 18)}  ${a.state === 'ok' ? '' : `[${a.state}] `}${sentence(a)}`).join('\n') || 'Nothing has been recorded yet.'); },
  async show(rc) {
    const a = await rc.action(id(rest[0]));
    if (!a) throw new Error(`There is no action ${rest[0]}.`);
    print(a, [`#${a.id}  ${a.actor}  ${stamp(a.ts)}  ${a.state}${a.error ? `: ${a.error}` : ''}`, sentence(a), a.input != null && `Given    ${JSON.stringify(a.input)}`,
      ...a.ops.map((x) => (x.k === 'o' ? `Asked    ${x.name} → ${JSON.stringify(x.r ?? x.e)}` : `${x.k === 'q' ? 'Looked  ' : 'Changed '} ${sentence({ name: '@do', input: x })} ${JSON.stringify(x.p)} → ${x.e ? 'error: ' + x.e : x.k === 'q' ? JSON.stringify(x.r.v).slice(0, 300) : `${x.r.n} row(s)`}`)),
      ...a.effects.map((e) => `Sent     ${e.kind} ${JSON.stringify(e.payload)}`)].filter(Boolean).join('\n'));
  },
  async why(rc) {
    const [table, key] = rest;
    if (!rc.world.tables.has(table)) throw new Error(`There is no table "${table}".`);
    const w = await rc.why(table, key), done = await Promise.all(w.map((x) => rc.action(x.action)));
    print(w, w.map((x, i) => { const a = done[i]; const cols = x.before && x.after ? Object.keys(x.after).filter((c) => x.before[c] !== x.after[c]) : []; return `#${a.id}  ${stamp(a.ts)}  ${a.actor}: ${sentence(a)}\n        ${!x.before ? 'created it' : !x.after ? 'deleted it' : cols.map((c) => `${c} ${x.before[c]} → ${x.after[c]}`).join(', ')}`; }).join('\n') || 'Nothing recorded has touched that row.');
  },
  undo: (rc) => change(rc, { remove: (rest.length ? rest : [undefined]).map(id) }),
  restore: (rc) => change(rc, { restore: (rest.length ? rest : [undefined]).map(id) }),
  amend: (rc) => change(rc, { amend: { [id(rest[0])]: json(rest[1], 'The new input') } }),
  distrust: (rc) => change(rc, { distrust: { actor: o.actor, session: o.session, since: o.since ? id(o.since) : 0 } }),
  async letters(rc) { const l = await rc.amends(); print(l, l.length ? letters(l).join('\n') : 'Everything that went out matches.'); },
  async settle(rc) { if (!(await rc.amends()).some((e) => e.id === rest[0])) throw new Error(`Nothing open has the id ${rest[0]}.`); await rc.settle(rest[0], o.note); print({ settled: rest[0] }, 'Marked as dealt with.'); },
  async questions(rc) { const h = (await rc.held()).filter((x) => !o.actor || x.actor === o.actor); print(h, h.map((x) => `#${x.id}\n${question(x)}`).join('\n\n') || 'No decisions are waiting.'); },
  async decide(rc) {
    const [n, answer] = rest, verdict = ['keep', 'drop'].includes(answer) ? { verdict: answer } : { verdict: 'replace', input: json(answer, 'The new input') };
    const r = await rc.decide(id(n), { ...verdict, by: o.by ?? null, reason: o.reason ?? null });
    print({ ...verdict, result: r }, 'Decided.');
  },
  async mcp(rc) { const { serve } = await import('./mcp.js'); await serve(rc, { actor: o.as ?? 'agent', task: o.task ?? null, allowRepair: !!o['allow-repair'] }); return true; },
  async studio(rc) { const { studio } = await import('./studio.js'); await studio(rc, { file, port: Number(o.port ?? 0) }); return true; },
};

try {
  if (o.help || !cmd || cmd === 'help') { console.log(HELP); process.exit(0); }
  if (cmd === 'version') { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }
  if (cmd !== 'demo' && !Object.hasOwn(commands, cmd)) throw new Error(`"${cmd}" is not a command. Run retcon --help.`);
  if (!where) throw new Error(given ? `${given.slice(4)} is not set.` : 'Which database? Give a file name or a postgres:// address.');
  if (cmd === 'demo') {
    const { existsSync } = await import('node:fs');
    if (existsSync(file)) throw new Error(`${file} already exists. Choose a new name.`);
    const { schema, handlers, live } = await import('../examples/company.js');
    const rc = await open(where, { schema, handlers });
    const wrong = await live(rc);
    await rc.close();
    const code = new URL('../examples/company.js', import.meta.url).pathname;
    console.log(`Made ${file}. Action ${wrong} is the mistake: an agent recalled the Alto kettle, but the supplier meant the Alta.\n\nTry:\n  retcon show ${file} ${wrong}\n  retcon undo ${file} ${wrong} --code ${code}\n  retcon studio ${file} --code ${code}`);
  } else {
    if (cmd === 'init' && !/^postgres(ql)?:/.test(where) && !(await import('node:fs')).existsSync(where)) throw new Error(`There is no file at ${file}.`);
    const rc = cmd === 'init' ? await open(where) : await reopen(where, { code: o.code });
    if (!(await commands[cmd](rc))) await rc.close();
  }
} catch (e) {
  console.error('retcon: ' + e.message.replace('Pass ctx.now() or ctx.random() as a parameter instead.', 'For the current time, write :now instead.'));
  process.exit(1);
}
