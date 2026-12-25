/*
 * For a mistake from before there was Retcon: a backup, and a log of every statement since. The statements are done again on a
 * copy of the backup, this time written down, and the outcome is
 * compared with the database as it is now.
 */
import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump, same } from './codec.js';
import { open, openNode, openPg } from './index.js';
import { SETTING } from './recorder.js';
import { TOKEN, insertParts, words } from './sql.js';
import { moment, near } from './words.js';

const isPg = (where) => /^postgres(ql)?:\/\//.test(where), q = (n) => `"${n.replaceAll('"', '""')}"`;

/** A script as single statements. What a trigger or a function is made of stays together. */
export function statements(sql) {
  if (/^\s*create\s+(or\s+replace\s+)?(temp\w*\s+)?(trigger|function|procedure)\b/i.test(sql)) return [sql.trim()];
  const out = [''];
  for (const [t] of sql.matchAll(TOKEN)) if (t === ';') out.push(''); else out[out.length - 1] += t;
  return out.map((s) => s.trim()).filter((s) => words(s).length);
}

/** `$1 = 'it''s', $2 = NULL`, as PostgreSQL writes down what a statement was given. */
export function given(detail) {
  const out = [];
  for (const [, n, v] of detail.matchAll(/\$(\d+) = (NULL|'(?:''|[^'])*')/g)) out[n - 1] = v === 'NULL' ? null : v.slice(1, -1).replaceAll("''", "'");
  return out;
}

const table = (text) => { // CSV
  const rows = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push(quoted?.replaceAll('""', '"') ?? plain);
    if (end !== ',') { if (!end) break; rows.push([]); }
  }
  return rows.filter((r) => r.length > 1);
};

/** What PostgreSQL's own log says, in any of its three formats, as { at, who, db, talk, level, message, detail }. Null if this is no such log. */
function postgresLog(text) {
  if (/^\s*\{"timestamp":/.test(text)) return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).map((x) => ({ at: x.timestamp, who: x.application_name || x.user, db: x.dbname, talk: x.session_id ?? x.pid, level: x.error_severity, message: x.message, detail: x.detail }));
  if (/^\d{4}-\d\d-\d\d [\d:.]+ \w+,("|,)/.test(text)) return table(text).map((r) => ({ at: r[0], who: r[22] || r[1], db: r[2], talk: r[5], level: r[11], message: r[13], detail: r[14] }));
  const out = [];
  for (const l of text.split('\n')) {
    const m = /^(.*?)\b(LOG|ERROR|FATAL|PANIC|WARNING|NOTICE|INFO|DEBUG\d?|DETAIL|HINT|CONTEXT|STATEMENT|QUERY|LOCATION): {2}(.*)$/.exec(l);
    if (!m || l[0] === '\t') { if (out.length && l) { const x = out.at(-1), k = x.detail == null ? 'message' : 'detail'; x[k] += '\n' + l.replace(/^\t/, ''); } continue; }
    const [, before, level, message] = m, at = /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?( [A-Z]\w*| ?[+-]\d+)?/.exec(before)?.[0], talk = /\[(\d+)\]/.exec(before)?.[1];
    if (!at) { if (!out.length) return null; continue; }
    if (level === 'DETAIL') { const x = out.findLast((y) => y.talk === talk); if (x) x.detail = message; continue; }
    if (/^(HINT|CONTEXT|STATEMENT|QUERY|LOCATION)$/.test(level)) { out.push({ level: 'more', message, talk }); continue; }
    // Who it was is only there if log_line_prefix says so: %u@%d, or user=%u,db=%d,app=%a.
    const said = (n) => new RegExp(`\\b${n}=(.*?)(?=[,;\\]]| \\w+=| *$)`).exec(before)?.[1], at_ = /([\w.-]+)@([\w.-]+)/.exec(before), app = said('app') ?? said('application_name'), user = said('user') ?? at_?.[1], db = said('db') ?? at_?.[2];
    out.push({ at, who: app || user || (talk && `connection ${talk}`), db, talk, level, message });
  }
  return out.length ? out : null;
}

const when = (t) => { const n = typeof t === 'number' ? t : Date.parse(/^\d+$/.test(t) ? Number(t) : t); return Number.isNaN(n) ? Date.parse(String(t).replace(/ [A-Z]{2,5}$/, '')) : n; };
const pick = (x, ...names) => { for (const n of names) if (x[n] != null) return x[n]; return null; };

/**
 * Read a log: PostgreSQL's own, or JSON (a list, or one object on each line) with `sql`, and if known `at`, `actor`, `session`,
 * `task`, `note` and `params`. A message that was sent has `kind` and `payload` in place of `sql`.
 */
export function readLog(text, { database = null, agents = [] } = {}) {
  const pg = postgresLog(text);
  if (!pg) {
    let list;
    try { list = /^\s*\[/.test(text) ? JSON.parse(text) : text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { throw new Error('This log is neither JSON nor one that PostgreSQL writes. retcon rebuild --help says what it can read.'); }
    return list.map((x, i) => {
      const sql = pick(x, 'sql', 'statement', 'query'), at = pick(x, 'at', 'ts', 'time', 'timestamp');
      if (typeof sql !== 'string' && !x.kind) throw new Error(`Line ${i + 1} of the log has no "sql", and no "kind" and "payload" of a message either.`);
      if (at != null && Number.isNaN(when(at))) throw new Error(`Line ${i + 1} of the log says "${at}", which is not a time.`);
      let params = pick(x, 'params', 'parameters') ?? [];
      if (typeof params === 'string') params = JSON.parse(params);
      return { at: at == null ? null : when(at), actor: pick(x, 'actor', 'who', 'user') ?? 'unknown', session: pick(x, 'session', 'conversation'), task: x.task ?? null, note: x.note ?? null, ...(x.kind ? { kind: x.kind, payload: typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload } : { sql, params }), ...((x.error ?? null) !== null && { fails: true }) };
    });
  }
  const out = [], names = new Set(pg.map((x) => x.db).filter(Boolean));
  if (!database && names.size > 1) throw new Error(`This log is about several databases: ${[...names].join(', ')}. Say which with --database.`);
  const last = new Map();
  for (const x of pg) {
    if ((database && x.db && x.db !== database) || x.who === 'retcon') continue;
    if (x.level === 'ERROR') { const l = last.get(x.talk); if (l) l.fails = true; continue; }
    const m = x.level === 'LOG' && /^(?:duration: [\d.]+ ms {2})?(statement|execute [^:]*): ([^]*)$/.exec(x.message);
    if (!m || /^execute fetch from/.test(m[1])) continue;
    const params = given(x.detail ?? '');
    // With a simple query, several statements can come in one message. They are one transaction then.
    const all = m[1] === 'statement' ? statements(m[2]) : [m[2]], more = all.length > 1 && !all.some((s) => CONTROL.test(s)), who = x.who || 'unknown', cut = who.indexOf('/'), actor = cut > 0 ? who.slice(0, cut) : who;
    // Like behind retcon serve, Planner/monday is one conversation over as many connections as it takes. So is everything an agent does.
    const e = (sql) => ({ at: when(x.at), actor, session: cut > 0 ? who : agents.includes(actor) || agents.includes('*') ? actor : String(x.talk ?? ''), line: String(x.talk ?? ''), task: null, note: null, sql, params });
    for (const s of [...(more ? ['BEGIN'] : []), ...all, ...(more ? ['COMMIT'] : [])]) out.push(e(s));
    last.set(x.talk, out.at(more ? -2 : -1));
  }
  if (!out.length) throw new Error('There are no statements in this log. PostgreSQL writes them down with log_statement = \'all\', and only from then on.');
  return out;
}

const CONTROL = /^\s*(begin|start\s+transaction|commit|end|rollback|abort|savepoint|release)\b/i;
const kindOf = (sql) => {
  const [a, b] = words(sql).filter((w) => w.t !== '(').map((w) => w.low);
  if (/^(begin|start)$/.test(a)) return 'begin';
  if (/^(commit|end)$/.test(a)) return 'commit';
  if (a === 'rollback' && words(sql).some((w) => w.low === 'to')) return 'mark';
  if (/^(rollback|abort)$/.test(a)) return 'rollback';
  if (/^(savepoint|release)$/.test(a)) return 'mark';
  if (/^(select|insert|update|delete|replace|merge|with|values|table)$/.test(a)) return 'data';
  if (/^(create|alter|drop|comment)$/.test(a) && !/^(database|role|user|tablespace|subscription|publication|system)$/.test(b)) return 'schema';
  return 'other';
};

/** Transactions go where they ended, as one entry each. What was taken back leaves only what it had looked at. */
function* entries(log) {
  const open = new Map();
  for (const x of log) {
    if (x.kind) { yield x; continue; }
    const kind = kindOf(x.sql), key = x.line ?? x.session ?? x.actor, tx = open.get(key);
    if (kind === 'begin') open.set(key, tx ?? { ...x, steps: [] });
    else if (kind === 'commit' || kind === 'rollback') {
      open.delete(key);
      if (!tx) continue;
      const broken = tx.steps.findLastIndex((s) => s.fails) > tx.steps.findLastIndex((s) => s.verb === 'ROLLBACK TO');
      if (kind === 'rollback' || broken) { const n = tx.steps.findIndex((s) => s.verb || s.fails || !/^\s*(select|values|table)\b/i.test(s.sql)); if (n >= 0) tx.steps.length = n; }
      if (tx.steps.length === 1 && !tx.steps[0].verb) yield { ...tx, steps: null, ...tx.steps[0] }; else if (tx.steps.length) yield { ...tx, sql: null };
    } else if (!tx) yield { ...x, what: kind };
    else if (kind === 'mark') { const w = words(x.sql), t = w.filter((y) => y.t !== ';').at(-1).t; tx.steps.push({ verb: w[0].low === 'rollback' ? 'ROLLBACK TO' : w[0].low.toUpperCase(), name: t[0] === '"' ? t.slice(1, -1).replaceAll('""', '"') : t.toLowerCase() }); }
    else if (kind === 'data' || /^\s*(re)?set\b/i.test(x.sql)) tx.steps.push({ sql: x.sql, params: x.params, i: x.i, numbers: x.numbers, ...(x.fails && { fails: true }) });
    else yield { ...x, what: kind };
  }
}

/** Make `where` from the backup, without touching the backup. */
async function copy(from, where) {
  if (isPg(where) !== isPg(from)) throw new Error('The backup and the new database have to be of the same kind.');
  if (!isPg(where)) {
    if (!existsSync(from)) throw new Error(`There is no file at ${from}.`);
    if (existsSync(where)) throw new Error(`${where} already exists. Give the name of a new file, which is made from the backup.`);
    const db = new DatabaseSync(from, { readOnly: true });
    try { await backup(db, where); } finally { db.close(); }
    return;
  }
  const a = new URL(from), b = new URL(where), name = (u) => decodeURIComponent(u.pathname.slice(1));
  if (a.host !== b.host || name(a) === name(b)) throw new Error('Restore the backup on the same server first, and give another name for the new database. It is made from the backup.');
  const db = await openPg(Object.assign(new URL(where), { pathname: '/template1' }).href);
  try { await db.exec(`CREATE DATABASE ${q(name(b))} TEMPLATE ${q(name(a))}`); } finally { await db.close(); }
}

/** Which tables a statement goes to, or `error` if it does not work. */
async function look(rc, sql) {
  await rc.raw.exec('BEGIN');
  try { return await rc.world.inspect(sql); } catch (e) { return { error: e.message, writes: [] }; } finally { await rc.raw.exec('ROLLBACK'); }
}

const KEY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Doing an INSERT again gives other keys than it gave then, and whatever the log says about that row later finds nothing.
 * Numbers were handed out in the order of the statements, also to transactions that came to nothing. Those can be counted.
 * What the database made up (gen_random_uuid) can only be recognised: by everything else in the row as it is now, and by who
 * mentions that key first.
 */
class Keys {
  static async on(rc, now, log) {
    const raw = now == null ? null : await openPg(now), keys = Object.assign(new Keys(), { rc, raw, free: new Map(), first: new Map(), used: new Set(), whose: new Map() }), next = new Map();
    keys.other = raw && Object.create(rc.world, { raw: { value: raw } });
    for (const [i, x] of log.entries()) {
      x.i = i;
      if (!x.sql) continue;
      for (const [k] of `${x.sql} ${JSON.stringify(x.params ?? [])}`.matchAll(KEY)) if (!keys.first.has(k.toLowerCase())) keys.first.set(k.toLowerCase(), x);
      // A text that only one INSERT ever wrote says which row is whose.
      if (Array.isArray(x.params) && /\binsert\b/i.test(x.sql)) for (const v of x.params) if (typeof v === 'string' && v.length > 5) keys.whose.set(v, keys.whose.has(v) ? null : i);
      const p = insertParts(x.sql, x.params), t = p && rc.world.find(p.table), given = p?.cols ?? t?.cols.slice(0, p.width());
      for (const [c, seq] of t?.made ?? []) {
        if (!seq || given.includes(c)) continue;
        if (!next.has(seq)) next.set(seq, (([n, called]) => Number(n) + (called ? 1 : 0))((await rc.raw.all(`SELECT last_value, is_called FROM ${seq}`)).rows[0]));
        // ponytail: counts by one, and gives up on INSERT … SELECT. Then rows go by what else is in them.
        const from = next.get(seq), n = p.kind === 'values' ? p.count() : NaN;
        next.set(seq, from + n);
        if (n) ((x.numbers ??= {})[c] ??= []).push(...Array.from({ length: n }, (_, k) => String(from + k)));
      }
    }
    return keys;
  }

  /** The values that each inserted row should get, by table, in order. */
  async find(steps, x) {
    const { rc, free, first, used, whose } = this, { raw, world } = rc, pins = {}, open = (n) => { const t = world.tables.get(n); return t && t.made.length + t.stamps.length > 0; }, inserted = [];
    const ins = steps.filter((s) => /\binsert\b/i.test(s.sql ?? '')), reach = [];
    for (const s of ins) reach.push(...(await look(rc, s.sql)).writes);
    if (!reach.some(open)) return undefined;
    // Try it, see which rows come, and take it back. A sequence does not go back by itself.
    const { rows: seqs } = await raw.all('SELECT format(\'%I.%I\', schemaname, sequencename), start_value::text, last_value::text FROM pg_sequences');
    await raw.exec('BEGIN');
    let now;
    try {
      now = (await raw.all("SELECT (now() AT TIME ZONE 'UTC')::text")).rows[0][0];
      for (const s of steps) {
        const rows = [], t = s.numbers && world.find(insertParts(s.sql).table);
        for (const [c, seq] of t?.made ?? []) if (seq && s.numbers[c]) await raw.all('SELECT setval($1::regclass, $2::bigint, false)', [seq, s.numbers[c][0]]);
        if (s.verb) await raw.exec(`${s.verb} "u_${s.name.replaceAll('"', '""')}"`);
        else { await raw.exec('SAVEPOINT one'); await raw.all(s.sql, s.params).catch(() => raw.exec('ROLLBACK TO one')); await world.drain(null, new Map(), rows); }
        inserted.push(...rows.map(([t, img]) => [t, img, s]));
      }
    } finally { await raw.exec('ROLLBACK'); }
    for (const [name, start, last] of seqs) await raw.all('SELECT setval($1::regclass, $2::bigint, $3::boolean)', [name, last ?? start, last != null]);
    for (const [name, img, s] of inserted) {
      const t = world.tables.get(name), numbers = {}, random = [], pin = {};
      const mine = s.sql && world.find(insertParts(s.sql)?.table ?? '')?.name === name;
      for (const [c, seq] of t.made) if (seq) numbers[c] = mine ? s.numbers?.[c]?.shift() ?? null : null; else random.push(c);
      (pins[name] ??= []).push(pin);
      if (!open(name)) continue;
      if (this.other && !free.has(name)) { const here = new Set((await world.grab(t)).map((r) => world.keyOf(t, r))); free.set(name, (await this.other.grab(t).catch(() => [])).filter((r) => !here.has(world.keyOf(t, r)))); }
      const list = free.get(name) ?? [], times = new Set(t.stamps.filter((c, i) => i % 2 === 0 && img[t.cols.indexOf(c)]?.startsWith(now))), at = x.at ?? null;
      /** 0 if somebody spoke of it before it was there, and more if this one spoke of it first. */
      const spoken = (k) => { const m = first.get(String(k).toLowerCase()); return !m ? 0 : m.i <= s.i ? -100 : m.session === x.session ? 2 : 0; };
      const soon = (v) => { const gap = at == null ? NaN : Math.abs(moment(v) - at); return gap < 5 ? 3 : gap < 2000 ? 1 : 0; };
      const text = (a, b) => (a === b ? (a.length > 3 ? 2 : 1) : whose.get(a) != null && whose.get(a) !== s.i ? -5 : b?.length > 5 && a.includes(b) ? 1.5 : 0);
      const alike = (r) => t.cols.reduce((n, c, i) => n + (random.includes(c) ? spoken(r[i]) : c in numbers ? (numbers[c] == null ? 0 : r[i] === numbers[c] ? 6 : -20) : r[i] == null ? 0 : times.has(c) ? soon(r[i]) : text(r[i], img[i])), 0);
      let best = null, most = 0;
      for (const r of list) { const n = alike(r); if (n > most) [best, most] = [r, n]; }
      if (random.length === 1) {
        // A row that is gone by now can still be known by its key, because somebody spoke of it.
        const known = new Set(list.map((r) => String(r[t.cols.indexOf(random[0])]).toLowerCase())), rest = t.cols.filter((c, i) => img[i] != null && !random.includes(c) && !(c in numbers)).length;
        for (const [k, m] of first) if (!known.has(k) && !used.has(k) && m.i > s.i && m.session === x.session && m.sql.toLowerCase().includes((t.rel ?? t.name).toLowerCase()) && rest + 1 > most) { best = null; most = rest + 1; pin[random[0]] = k; break; }
      }
      if (best) list.splice(list.indexOf(best), 1);
      // That row also knows to the last digit when it was.
      const when = best && t.cols.findIndex((c, i) => times.has(c) && soon(best[i]));
      if (when >= 0 && best) pins.$now ??= /[+-]\d\d(:\d\d)?$/.test(best[when]) ? best[when] : `${best[when]}+00`;
      for (const c of random) { if (best) pin[c] = best[t.cols.indexOf(c)]; if (pin[c]) used.add(String(pin[c]).toLowerCase()); }
      for (const [c, n] of Object.entries(numbers)) { const v = best?.[t.cols.indexOf(c)] ?? n; if (v != null) pin[c] = v; }
    }
    return pins;
  }

  /** The next number is the one that comes next there. */
  async close() {
    const seqs = this.raw ? (await this.raw.all("SELECT format('%I.%I', schemaname, sequencename), last_value::text FROM pg_sequences WHERE last_value IS NOT NULL AND sequencename !~ '^_retcon_'")).rows : [];
    for (const [name, last] of seqs) await this.rc.raw.all('SELECT setval(to_regclass($1), $2::bigint)', [name, last]);
    await this.raw?.close();
  }
}

/** Do it all again. Resolves to what was done and what could not be, and how that compares with the database as it is `now`. */
export async function rebuild(where, { from, log, now = null, onStep = null }) {
  await copy(from, where);
  try { return await again(await open(where), { log, now, onStep }); } catch (e) { if (!isPg(where)) for (const x of ['', '-wal', '-shm']) rmSync(where + x, { force: true }); throw e; }
}

async function again(rc, { log, now, onStep }) {
  const out = { done: 0, failed: [], skipped: new Map(), rc }, talks = new Map();
  rc.raw.past = true;
  const sent = (id) => rc.db('UPDATE _retcon_effects SET sent=want WHERE action=?', [id]);
  const sorted = log.every((x) => x.at != null) ? log.map((x, i) => [x, i]).sort(([a, i], [b, j]) => a.at - b.at || i - j).map(([x]) => x) : log;
  const keys = rc.raw.dialect === 'postgres' ? await Keys.on(rc, now, sorted) : null;
  for (const x of entries(sorted)) {
    const opts = { actor: x.actor, session: x.session, note: x.note, ...(x.at != null && { ts: x.at }) };
    if (x.task != null && x.session && !talks.has(x.session)) { talks.set(x.session, true); await rc.meta('task:' + x.session, typeof x.task === 'string' ? x.task : JSON.stringify(x.task)); }
    const skip = (k) => out.skipped.set(k, (out.skipped.get(k) ?? 0) + 1);
    if (x.what === 'other') { skip(words(x.sql).slice(0, 2).map((w) => w.low).join(' ').toUpperCase()); continue; }
    try {
      if (x.kind) { await rc.act('@effect', { kind: x.kind, payload: x.payload }, opts); await sent(rc.last); }
      else if (x.what === 'schema') await rc.migrate(x.sql);
      else {
        // A table that cannot be watched is no reason to leave out the rest of a transaction.
        const steps = [], infos = [];
        let idle = 0;
        for (const y of x.steps ?? [{ sql: x.sql, params: x.params, i: x.i, numbers: x.numbers }]) {
          const info = y.sql && await look(rc, y.sql), no = /^Retcon (?:cannot watch|is not watching) \S+/.exec(info?.error ?? '')?.[0];
          if (no) { skip(`what goes to ${no.split(' ').at(-1).replace(/,$/, '')}, which Retcon cannot watch`); continue; }
          const looked = info && !info.writes.length && (info.error ? /^\s*(select|table|values)\b/i.test(y.sql) : !info.opaque);
          if (looked && (y.fails || x.fails)) continue;
          if (looked && !info.error && !info.tables.length) { idle++; continue; }
          if (looked && /different answer/.test(info.error)) { skip('looks with random() or the like, which nobody can take again'); continue; }
          steps.push(y); infos.push(info);
        }
        if (!steps.some((y) => y.sql && !SETTING.test(y.sql))) { if (idle) skip('looks at none of your tables'); continue; }
        const pins = await keys?.find(steps, x);
        for (const y of steps) { delete y.i; delete y.numbers; }
        if (x.steps) await rc.act('@tx', { steps }, { ...opts, pins });
        else await rc.act(infos[0].error || infos[0].writes.length || infos[0].opaque ? '@do' : '@look', steps[0], { ...opts, pins });
      }
      if (x.fails) out.failed.push({ ...x, error: null });
      out.done++;
    } catch (e) { if (x.fails) out.done++; else out.failed.push({ ...x, error: e.message }); }
    onStep?.(out);
  }
  rc.raw.past = false;
  await keys?.close();
  if (now == null) return out;
  // What the log does not explain is still there. So it goes in as one last step, by nobody in particular, and the copy is what the database is now.
  await rc.exclusive(async () => {
    const { world } = rc;
    Object.assign(out, await compare(world, now));
    if (!out.differs.length) return;
    await world.rewrite(async () => {
      await world.force(out.differs, { open: true });
      await world.drain(new Set(world.tables.keys()));
      await rc.writeOutside([new Map(out.differs.map((c) => [c[0] + '\0' + c[1], c])), rc.clock(), 'not in the log']);
    });
  });
  return out;
}

/** `differs`: rows that are not what they are in `now`, as [table, key, here, there]. `close`: how many differ only by a moment. `unknown`: tables that could not be compared. */
// ponytail: reads whole tables into memory. Compare a range of keys at a time when somebody has one that does not fit.
async function compare(world, now) {
  const dir = isPg(now) ? null : mkdtempSync(join(tmpdir(), 'retcon-')), out = { differs: [], close: 0, unknown: [], missing: [] };
  // A file is copied first: opening one can change it.
  if (dir) await copy(now, join(dir, 'now.db'));
  const raw = dir ? openNode(join(dir, 'now.db')) : await openPg(now), other = Object.create(world, { raw: { value: raw } });
  try {
    const { rows: names } = await raw.all(dir ? "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'" : "SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace::regnamespace::text !~ '^(pg_|information_schema)'");
    const here = new Set([...world.tables.values()].map((t) => t.rel ?? t.name).concat([...world.unwatched.keys()].map((n) => n.split('.').at(-1))));
    out.missing = names.map(([n]) => n).filter((n) => !/^_retcon_/.test(n) && !here.has(n));
    for (const t of world.tables.values()) {
      let theirs;
      try { theirs = new Map((await other.grab(t)).map((r) => [world.keyOf(t, r), r])); } catch (e) { out.unknown.push(`${t.name} (${e.message})`); continue; }
      for (const r of await world.grab(t)) {
        const k = world.keyOf(t, r), o = theirs.get(k);
        theirs.delete(k);
        if (o && r.every((v, i) => near(v, o[i]))) out.close += !same(r, o); else out.differs.push([t.name, k, r, o ?? null]);
      }
      for (const [k, o] of theirs) out.differs.push([t.name, k, null, o]);
    }
  } finally { await raw.close(); if (dir) rmSync(dir, { recursive: true, force: true }); }
  return out;
}

/**
 * Bring what was corrected in this copy into the database it is a copy of, which has gone on in the meantime. Only what a repair
 * made different is touched, value by value, and only where the other database still says what it said when the copy was made.
 * Resolves to { changes: [table, key, before, after], left: [{ table, key, why, … }], apply() }.
 */
export async function transfer(rc, onto) {
  const raw = isPg(onto) ? await openPg(onto) : (() => { if (!existsSync(onto)) throw new Error(`There is no file at ${onto}.`); return openNode(onto); })();
  const pg = raw.dialect === 'postgres', world = new raw.World(raw), close = () => raw.close();
  try {
    if ((pg ? 'postgres' : undefined) !== rc.raw.dialect) throw new Error('Both databases have to be of the same kind.');
    if ((await raw.all(pg ? "SELECT 1 FROM pg_class WHERE relname='_retcon_meta'" : "SELECT 1 FROM sqlite_schema WHERE name='_retcon_meta'")).rows.length) throw new Error('That database has a history of its own. Repair it there.');
    if (!(await rc.revisions()).length) throw new Error('Nothing has been corrected in this copy yet, so there is nothing to bring over.');
    await world.loadSchema();
    const plan = await rc.plan({ back: 1 }), rows = [...plan.drift.rows.values()].map((d) => ({ table: d.table, key: d.key, was: d.now, want: d.old }));
    await plan.discard();
    // What was done in the world cannot be done over by writing something else down.
    const deeds = new Set(await rc.happened());
    const work = async () => {
      const changes = [], left = [];
      for (const { table, key, was, want } of rows) {
        const t = world.tables.get(table), mine = rc.world.tables.get(table), no = (why, more) => left.push({ table, key, why, was, want, ...more });
        if (deeds.has(table)) { no('it says what was really done', { deed: true }); continue; }
        if (!t || !same(t.cols, mine.cols)) { no('this table is not the same there'); continue; }
        const live = await world.row(table, want ?? was);
        if (!live && !want) continue;
        if (!live) { if (was) no('it is gone there'); else changes.push([table, key, null, want]); continue; }
        if (!was && want) { if (!live.every((v, i) => near(v, want[i]))) no('there is another row with this key by now', { live }); continue; }
        if (!want) { if (live.every((v, i) => near(v, was[i]))) changes.push([table, key, live, null]); else no('it should not be there, but has been changed since', { live }); continue; }
        const clash = [], next = live.map((v, i) => (same(was[i], want[i]) || same(v, want[i]) ? v : near(v, was[i]) ? want[i] : (clash.push(t.cols[i]), v)));
        if (clash.length) no(`${clash.join(', ')} ${clash.length > 1 ? 'have' : 'has'} been changed since`, { live });
        else if (!same(next, live)) changes.push([table, key, live, next]);
      }
      return { changes, left };
    };
    const apply = async () => {
      let done;
      const go = async () => {
        done = await work();
        const names = new Set(done.changes.map((c) => c[0])), known = new Set((await world.brokenLinks(names)).map(dump));
        await world.force(done.changes, { open: true, watched: false });
        await world.together?.(done.changes);
        const bad = (await world.brokenLinks(names)).find((b) => !known.has(dump(b)));
        if (bad) throw new Error(`This would leave a row of ${bad.table} pointing at nothing in ${bad.parent}. Nothing was changed.`);
        // Numbers that were handed out in the copy are taken now.
        if (pg) for (const n of names) for (const [c, seq] of world.tables.get(n).made) if (seq) await raw.all(`SELECT setval($1::regclass, greatest((SELECT last_value FROM ${seq}), (SELECT max(${q(c)}) FROM ${world.tables.get(n).full})))`, [seq]);
      };
      if (!pg) await world.rewrite(go);
      else { await raw.exec('BEGIN ISOLATION LEVEL REPEATABLE READ'); try { await go(); await raw.exec('COMMIT'); } catch (e) { await raw.exec('ROLLBACK'); throw e; } }
      return done;
    };
    return { ...await work(), world, apply, close };
  } catch (e) { await close(); throw e; }
}
