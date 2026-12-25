import { createInterface } from 'node:readline';
import { letters, mark, question, report, sentence, status, story, tables } from './words.js';
import { dump } from './codec.js';

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const PARAMS = { description: 'Values for ? placeholders as an array, or for :name placeholders as an object.', anyOf: [{ type: 'array' }, { type: 'object' }] };
const MAX = 200, LONG = 2000, ALL = 20000;
const CHANGE = {
  remove: { type: 'array', items: { type: 'integer' }, description: 'Numbers of actions that should never have happened' },
  amend: { type: 'object', description: 'By action number, what should have been different. Only what changes, by name, {"12": {"price": 389}}, or by what it says now, {"12": {"soy": "sesame"}}' },
};
const cut = (text, max = ALL) => (text.length > max ? `${text.slice(0, max)}…\n(${text.length - max} more characters not shown)` : text);

/** Rows as a model can take them in. */
function shown(rows) {
  const out = rows.slice(0, MAX).map((r) => dump(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && v.length > LONG ? cut(v, LONG) : v instanceof Uint8Array && v.length > 100 ? `(${v.length} bytes)` : v]))));
  let n = 0;
  for (let size = 0; n < out.length && (size += out[n].length) <= ALL;) n++;
  n ||= Math.min(1, out.length);
  return `[${out.slice(0, n).map((x) => cut(x)).join(',')}]${rows.length > n ? `\n${rows.length - n} more rows not shown. Ask for fewer rows or columns if you need them.` : ''}`;
}

/** Models leave things out and make names up. Better to say so than to do half of what was meant. */
function check(name, { properties, required }, args) {
  const takes = `It takes ${Object.keys(properties).join(', ') || 'nothing'}.`, is = { integer: Number.isInteger, string: (v) => typeof v === 'string', array: Array.isArray, object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v) };
  for (const k of required) if (args[k] == null) throw new Error(`${name} needs "${k}". ${takes}`);
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(properties, k)) throw new Error(`${name} has no "${k}". ${takes}`);
    const { type, enum: of } = properties[k];
    if (v != null && type && !is[type](v)) throw new Error(`"${k}" must be ${/^[aio]/.test(type) ? 'an' : 'a'} ${type}.`);
    if (of && !of.includes(v)) throw new Error(`"${k}" must be ${of.join(', ')}.`);
  }
}

/** The same trouble has other names here than in a program. */
const PLAIN = [
  ['Pass ctx.now() or ctx.random() as a parameter instead.', 'For the current time, write :now instead.'],
  ['query() is for reading. Use exec() to change data.', 'look is for reading. Use change for this.'],
  [' Use retcon.migrate() for schema changes.', ' The tables themselves cannot be changed here, only what is in them.'],
  [/^database is locked$/, 'The database is busy with something else. Nothing was done, so try again in a moment.'],
];

/** Model Context Protocol over stdio: newline-separated JSON-RPC. One process is one agent's session. */
export async function serve(rc, { actor, task, allowRepair, input = process.stdin, output = process.stdout }) {
  const me = await rc.session({ actor, task }), pg = rc.raw.dialect === 'postgres';
  const params = pg ? { type: 'array', description: 'Values for $1, $2 and so on.' } : PARAMS, now = pg ? '' : ' Write :now for the current time.';
  const kind = pg ? 'PostgreSQL' : 'SQLite';
  const tools = {
    tables: ['The tables of this database and their columns.', obj({}), async () => (await rc.catchUp(), tables(rc))],
    look: [`Read the ${kind} database with one SELECT statement. What you read is remembered as the reason for what you do next. You get the first ${MAX} rows.${now}`,
      obj({ sql: str('A single SELECT statement'), params }, ['sql']),
      async ({ sql, params }) => shown(await me.look(sql, params))],
    change: [`Change rows in the ${kind} database with one INSERT, UPDATE or DELETE statement. The answer has the number of this action in the history.${now}`,
      obj({ sql: str('A single INSERT, UPDATE or DELETE statement'), params, why: str('In a few words, what you are doing and why. People read this in the history.') }, ['sql', 'why']),
      async ({ sql, params, why }) => { const r = await me.do(sql, params, { note: why }); return dump({ action: rc.last, ...(Array.isArray(r) ? { rows: r } : r) }); }],
    send: ['Send something outside: an email, a text message, an order. It is written down here, and goes out the next time the application delivers what is waiting. Until then a correction can still change it.',
      obj({ kind: str('For example "email" or "order"'), payload: { type: 'object', description: 'Everything needed to deliver it, including who it is for' }, why: str('In a few words, why') }, ['kind', 'payload', 'why']),
      async ({ kind, payload, why }) => dump({ ...await me.effect(kind, payload, { note: why }), action: rc.last })],
    history: ['Recent actions by everyone, newest last, in one line each. The last 30, if you do not say how many.', obj({ limit: { type: 'integer', minimum: 1, maximum: 200 }, actor: str('Only this actor'), find: str('Only actions that mention this, anywhere') }),
      async ({ limit = 30, actor: who, find }) => (await rc.catchUp(), await rc.history({ limit: Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 30)), actor: who, text: find })).map((a) => `#${a.id} ${new Date(a.ts).toISOString()} ${a.actor}: ${mark(a)}${sentence(a)}${a.error ? ` (${a.error})` : ''}`).join('\n') || 'Nothing yet.'],
    show: ['One action in full: its statement, what it saw, the rows it changed, what it sent.', obj({ action: { type: 'integer', description: 'Its number in the history' } }, ['action']),
      async ({ action }) => { const a = await rc.action(action); if (!a) throw new Error(`There is no action ${action}.`); return cut(await story(rc, a)); }],
    what_if: ['See what would be different today if some past actions had never happened, or had been done with other values. Changes nothing.', obj(CHANGE),
      async (change) => { const p = await rc.plan(change); try { return cut(report(p)); } finally { await p.discard(); } }],
    open_questions: [`Decisions that have to be made again because what they relied on was corrected. Shows ${allowRepair ? 'yours, or everybody\'s if you have none' : 'yours'}: the first one in full, since a different answer there can change the others.`, obj({ action: { type: 'integer', description: 'Show this one in full instead' } }),
      async ({ action }) => {
        const all = await rc.held(), mine = all.filter((h) => h.actor === actor), list = mine.length || !allowRepair ? mine : all, one = action == null ? list[0] : list.concat(all).find((h) => h.id === action);
        if (action != null && !one) throw new Error(`Action ${action} is not waiting for a decision.`);
        if (!one) return 'None.';
        const rest = await Promise.all(list.filter((h) => h !== one).map(async (h) => `#${h.id}${h.actor === actor ? '' : ` ${h.actor}`}: ${sentence(await rc.action(h.id))}`));
        return `Action ${one.id}\n${question(one, { tool: true })}${rest.length ? `\n\nAfter this one, ${rest.length} more:\n${rest.join('\n')}` : ''}`;
      }],
    decide: ['Answer one open question.', obj({ action: { type: 'integer', description: 'The number of the action the question is about' }, verdict: { type: 'string', enum: ['keep', 'drop', 'replace'], description: 'keep: it still stands. drop: it should not have been done. replace: it should have been something else' }, input: { type: 'object', description: 'For replace: only what changes. By name, like {"price": 389}, or by what it says now, like {"soy": "sesame"}, also inside a longer text. Or a whole new statement, {"sql": "…"}' }, also: { type: 'array', description: 'What should have been done as well and nobody did then: [{"kind": "email", "payload": {…}}] or [{"sql": "…"}]' }, reason: str('Why') }, ['action', 'verdict', 'reason']),
      async ({ action, ...answer }) => {
        const h = (await rc.held()).find((x) => x.id === action);
        if (h && h.actor !== actor && !allowRepair) throw new Error(`Action ${action} was done by ${h.actor}, so the question is for ${h.actor}.`);
        await rc.decide(action, { ...answer, by: actor });
        const left = (await rc.held()).filter((x) => x.actor === actor).length;
        return `Decided. ${left ? `${left} more for you: open_questions. ` : ''}${status(await rc.status())}`;
      }],
  };
  if (allowRepair) {
    tools.repair = ['Correct the past: what_if, but for real. Later actions that relied on it are redone or put up as open questions. Look at what_if first.', obj({ ...CHANGE, reason: str('Why history is being corrected') }, ['reason']),
      async ({ reason, ...change }) => {
        const p = await rc.plan(change);
        if (p.broken.length) { await p.discard(); throw new Error(`Nothing was changed, because the new version of action ${p.broken[0].id} fails: ${p.broken[0].error}`); }
        const text = report(p, { done: true }), done = await p.apply({ by: actor, reason }), out = await rc.amends();
        return `${cut(text)}\n\nApplied as repair ${done.rev}. ${status(await rc.status())}${out.length ? `\n${cut(letters(out).join('\n'))}` : ''}`;
      }];
    tools.letters = ['Messages that went out and are wrong now, with what they said and what they should have said. Once somebody has put one right outside, say so with dealt_with.', obj({ dealt_with: str('The id in brackets of a message that has been put right'), note: str('How') }),
      async ({ dealt_with: id, note }) => {
        if (id != null) { if (!(await rc.amends()).some((e) => e.id === id)) throw new Error(`Nothing open has the id ${id}.`); await rc.settle(id, note); }
        return cut(letters(await rc.amends(), true).join('\n')) || 'None.';
      }];
  }

  const methods = {
    initialize: ({ protocolVersion }) => ({ protocolVersion: protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'retcon', version: '0.1.0' },
      instructions: `This is a shared database. You are "${actor}". Read with look before you change anything, and always look things up here rather than relying on memory: if something you read turns out to be wrong later, only the decisions based on it have to be made again.` }),
    ping: () => ({}),
    'tools/list': () => ({ tools: Object.entries(tools).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema })) }),
    'tools/call': async ({ name, arguments: args = {} }) => {
      if (!Object.hasOwn(tools, name)) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
      try { check(name, tools[name][1], args); return { content: [{ type: 'text', text: await tools[name][2](args) }] }; } catch (e) { return { isError: true, content: [{ type: 'text', text: PLAIN.reduce((t, [a, b]) => t.replace(a, b), e.message) }] }; }
    },
  };
  const send = (m) => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  for await (const line of createInterface({ input })) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Not valid JSON' } }); continue; }
    if (m === null || typeof m !== 'object') { send({ id: null, error: { code: -32600, message: 'Not a request' } }); continue; }
    if (m.id === undefined) continue; // a notification
    const method = Object.hasOwn(methods, m.method) ? methods[m.method] : null;
    if (!method) { send({ id: m.id, error: { code: -32601, message: `Unknown method: ${m.method}` } }); continue; }
    try { send({ id: m.id, result: await method(m.params ?? {}) }); } catch (e) { send({ id: m.id, error: { code: e.code ?? -32603, message: e.message } }); }
  }
  await rc.close();
}
