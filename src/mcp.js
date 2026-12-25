import { createInterface } from 'node:readline';
import { letters, question, mark, report, sentence, status } from './words.js';
import { dump } from './codec.js';

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const PARAMS = { description: 'Values for ? placeholders as an array, or for :name placeholders as an object.', anyOf: [{ type: 'array' }, { type: 'object' }] };
const MAX = 200;

/** Model Context Protocol over stdio: newline-separated JSON-RPC. One process is one agent's session. */
export async function serve(rc, { actor, task, allowRepair, input = process.stdin, output = process.stdout }) {
  const me = await rc.session({ actor, task }), pg = rc.raw.dialect === 'postgres';
  const params = pg ? { type: 'array', description: 'Values for $1, $2 and so on.' } : PARAMS, now = pg ? '' : ' Write :now for the current time.';
  const kind = pg ? 'PostgreSQL' : 'SQLite';
  const fixed = async (c) => { for (const id of Object.keys(c.amend ?? {})) c.amend[id] = await rc.correct(id, c.amend[id]); return c; };
  const tools = {
    look: [`Read the ${kind} database with one SELECT statement. What you read is remembered as the reason for what you do next.${now}`,
      obj({ sql: str('A single SELECT statement'), params }, ['sql']),
      async ({ sql, params }) => { const rows = await me.look(sql, params); return dump(rows.slice(0, MAX)) + (rows.length > MAX ? `\n${rows.length - MAX} more rows not shown. Narrow the question if you need them.` : ''); }],
    change: [`Change the ${kind} database with one INSERT, UPDATE or DELETE statement.${now}`,
      obj({ sql: str('A single INSERT, UPDATE or DELETE statement'), params, why: str('In a few words, what you are doing and why. People read this in the history.') }, ['sql', 'why']),
      async ({ sql, params, why }) => { const r = await me.do(sql, params, { note: why }); return dump({ action: rc.last, ...(Array.isArray(r) ? { rows: r } : r) }); }],
    send: ['Send something outside: an email, a refund, a purchase order. It is written down here and delivered by the application.',
      obj({ kind: str('For example "email" or "refund"'), payload: { type: 'object', description: 'Everything needed to deliver it, including who it is for' }, why: str('In a few words, why') }, ['kind', 'payload', 'why']),
      async ({ kind, payload, why }) => dump(await me.effect(kind, payload, { note: why }))],
    history: ['Recent actions by everyone, newest last.', obj({ limit: { type: 'integer', minimum: 1, maximum: 200 }, actor: str('Only this actor'), find: str('Only actions that mention this') }),
      async ({ limit = 30, actor: who, find }) => (await rc.catchUp(), await rc.history({ limit: Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 30)), actor: who, text: find })).map((a) => `#${a.id} ${new Date(a.ts).toISOString()} ${a.actor}: ${mark(a)}${sentence(a)}`).join('\n') || 'Nothing yet.'],
    what_if: ['See what would be different today if some past actions had never happened, or had been given something else. Changes nothing.',
      obj({ remove: { type: 'array', items: { type: 'integer' }, description: 'Action numbers to take out' }, amend: { type: 'object', description: 'Action number to what it should have been given. Only the values that change, by name, are enough: {"12": {"price": 389}}' } }),
      async (change) => { const p = await rc.plan(await fixed(pick(change))); try { return report(p); } finally { await p.discard(); } }],
    open_questions: ['Decisions that have to be made again because what they relied on was corrected.', obj({}),
      async () => (await rc.held()).map((h) => `Action ${h.id}\n${question(h)}`).join('\n\n') || 'None.'],
    decide: ['Answer one open question.', obj({ action: { type: 'integer' }, verdict: { type: 'string', enum: ['keep', 'drop', 'replace'] }, input: { type: 'object', description: 'For replace: the new input in the same shape as the original, or only the values that change, by name' }, reason: str('Why') }, ['action', 'verdict', 'reason']),
      async ({ action, ...answer }) => { await rc.decide(action, { ...answer, by: actor }); return `Decided. ${status(await rc.status())}`; }],
  };
  if (allowRepair) tools.repair = ['Make a what_if real. Later actions that relied on the change are redone or put up as open questions.',
    obj({ remove: { type: 'array', items: { type: 'integer' } }, amend: { type: 'object' }, reason: str('Why history is being corrected') }, ['reason']),
    async ({ reason, ...change }) => { const p = await rc.plan(await fixed(pick(change))); if (p.broken.length) { await p.discard(); throw new Error(`Nothing was changed, because the new version of action ${p.broken[0].id} fails: ${p.broken[0].error}`); } const text = report(p), done = await p.apply({ by: actor, reason }); const out = await rc.amends(); return `${text}\n\nApplied as repair ${done.rev}. ${status(await rc.status())}${out.length ? `\n\nTo put right:\n${letters(out).join('\n')}` : ''}`; }];

  const methods = {
    initialize: ({ protocolVersion }) => ({ protocolVersion: protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'retcon', version: '0.1.0' },
      instructions: `This is a shared database. You are "${actor}". Read with look before you change anything, and always look things up here rather than relying on memory: if something you read turns out to be wrong later, only the decisions based on it have to be made again.` }),
    ping: () => ({}),
    'tools/list': () => ({ tools: Object.entries(tools).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema })) }),
    'tools/call': async ({ name, arguments: args = {} }) => {
      if (!Object.hasOwn(tools, name)) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
      try { return { content: [{ type: 'text', text: await tools[name][2](args) }] }; } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message.replace('Pass ctx.now() or ctx.random() as a parameter instead.', 'For the current time, write :now instead.') }] }; }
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

const pick = ({ remove, amend }) => ({ remove, amend });
