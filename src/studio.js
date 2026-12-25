import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { extname } from 'node:path';
import { sentence, what } from './words.js';

const FILES = { '/': 'studio/app.html', '/studio/app.js': 'studio/app.js', '/studio/dom.js': 'studio/dom.js', '/studio/timeline.js': 'studio/timeline.js', '/studio/inspect.js': 'studio/inspect.js', '/studio/style.css': 'studio/style.css', '/src/words.js': 'src/words.js', '/src/sql.js': 'src/sql.js', '/src/codec.js': 'src/codec.js', '/studio/edit.js': 'studio/edit.js' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

/** The browser view of one database. Only this computer can reach it, and only with the key in the link. */
export async function studio(rc, { file, port = 0, quiet = false }) {
  const key = randomBytes(18).toString('base64url');
  let plan = null;
  const show = (p) => ({ summary: p.summary, entries: p.entries.map((e) => ({ ...e, note: { before: sentence({ ...e, note: e.note.before }), after: e.note.after } })), rows: p.rows, outside: p.outside.filter((o) => o.type !== 'cancel' && o.type !== 'waiting'), from: p.line[0].ts });
  const api = {
    overview: async ({ before }) => ({ file, size: await rc.size(), actions: (await rc.history({ limit: 1500, before: before ?? Infinity })).map((a) => ({ ...a, note: sentence(a), input: undefined })), letters: await rc.amends(), held: await Promise.all((await rc.held()).map(async (h) => { const a = await rc.action(h.id); return { ...h, actor: a.actor, note: sentence(a), fields: await rc.named(h.id) }; })), revisions: (await rc.revisions()).map(({ entries, ...r }) => ({ ...r, touched: entries.length, what: what(r.change) })), code: Object.keys(rc.handlers).filter((n) => !n.startsWith('@')) }),
    async action({ id }) {
      let a = await rc.action(id);
      if (!a) return null;
      const versions = a.rev ? await rc.versions(id) : [], repairs = a.rev ? await rc.revisions() : [];
      const earlier = versions.slice(0, -1).flatMap((v, i) => (v.state === 'removed' || JSON.stringify(v.input) === JSON.stringify(versions[i + 1].input) ? [] : [{ input: v.input, rev: versions[i + 1].rev, reason: repairs.find((r) => r.rev === versions[i + 1].rev)?.reason }]));
      // One that was taken out has nothing to show, so show what it did before that.
      if (a.state === 'removed') a = { ...versions.findLast((v) => v.state !== 'removed'), state: 'removed' };
      return { ...a, amended: earlier.length > 0, fields: await rc.named(id), earlier, note: sentence({ ...a, amended: earlier.length > 0 }), said: a.note, cols: Object.fromEntries(a.changes.map(([t]) => [t, rc.world.tables.get(t)?.cols])) };
    },
    why: ({ table, key: k }) => rc.why(table, k),
    async plan({ change: { remove, amend, restore, distrust, back } }) { await plan?.discard(); plan = null; for (const id of Object.keys(amend ?? {})) amend[id] = await rc.correct(id, amend[id]); plan = await rc.plan({ remove, amend, restore, distrust, back }); return show(plan); },
    async apply({ reason }) { if (!plan) throw new Error('Nothing is planned.'); const p = plan; plan = null; return p.apply({ by: process.env.USER ?? null, reason: reason || null }); },
    discard: async () => { await plan?.discard(); plan = null; return {}; },
    settle: async ({ id, note }) => { await rc.settle(id, note || null); return {}; },
    async decide({ id, verdict, input }) { const done = await rc.decide(id, { verdict, input: verdict === 'replace' ? await rc.correct(id, input) : undefined, by: process.env.USER ?? null }); return { rev: done?.rev ?? null }; },
  };
  const server = createServer(async (req, res) => {
    const reply = (code, type, body) => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'" }).end(body);
    try {
      const { port: p } = server.address();
      // A web page elsewhere must not be able to reach this, even by pointing its own name at 127.0.0.1.
      if (![`127.0.0.1:${p}`, `localhost:${p}`].includes(req.headers.host)) return reply(403, 'text/plain', 'Wrong address');
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && Object.hasOwn(FILES, path)) return reply(200, TYPES[extname(FILES[path])], await readFile(new URL('../' + FILES[path], import.meta.url)));
      const name = path.startsWith('/api/') && path.slice(5);
      if (req.method !== 'POST' || !name || !Object.hasOwn(api, name)) return reply(404, 'text/plain', 'Not found');
      const given = Buffer.from(String(req.headers['x-retcon-key'] ?? '')), wanted = Buffer.from(key);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return reply(403, 'text/plain', 'Wrong key');
      let body = '';
      for await (const c of req) { body += c; if (body.length > 5e6) return reply(413, 'text/plain', 'Too large'); }
      const out = await api[name](JSON.parse(body || '{}'));
      reply(200, 'application/json', JSON.stringify(out ?? null, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    } catch (e) { reply(400, 'application/json', JSON.stringify({ error: e.message })); }
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); });
  const url = `http://127.0.0.1:${server.address().port}/#${key}`;
  if (!quiet) console.log(`Retcon Studio for ${file}\n${url}\nPress Ctrl+C to stop.`);
  return { url, server };
}
