import net from 'node:net';
import { openPg, reader } from './drivers/pg.js';
import { reopen } from './index.js';
import { Recorder, short, told } from './recorder.js';
import { matters } from './reads.js';
import { settingsIn } from './pgworld.js';
import { load } from './codec.js';
import { pause } from './pause.js';
import { words } from './sql.js';

/*
 * A door that speaks PostgreSQL. A program connects here instead of to its database, and notices nothing. Every transaction
 * becomes one action, with what it read and what it wrote. What cannot be followed is passed on as it is, and written down like
 * a change by any other program.
 *
 * Nobody holds a lock while a client is thinking. A transaction runs on its own snapshot, and only when it commits is it checked
 * that nothing it read has changed since. If something has, its statements are run again. Same answers: it goes through, and the
 * client never knows. Different answers: it gets the error that PostgreSQL itself has for this (40001).
 */

const EMPTY = Buffer.alloc(0);
const i16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }, i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const z = (s) => Buffer.from(s + '\0');
const frame = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), i32(body.length + 4), body]); };
const cstr = (b, at) => { const end = b.indexOf(0, at); return [b.toString('utf8', at, end), end + 1]; };
const done = (tag) => frame('C', z(tag));
const FIELDS = { severity: 'S', code: 'C', detail: 'D', hint: 'H', position: 'P', where: 'W', schema: 's', table: 't', column: 'c', dataType: 'd', constraint: 'n' };
const failure = (e) => frame('E', z('S' + (e.severity ?? 'ERROR')), z('V' + (e.severity ?? 'ERROR')), z('C' + (/^\w{5}$/.test(e.code ?? '') ? e.code : 'XX000')), z('M' + e.message), ...Object.entries(FIELDS).slice(2).filter(([k]) => e[k] != null).map(([k, c]) => z(c + e[k])), Buffer.alloc(1));
const oops = (code, message) => Object.assign(new Error(message), { code });
const errorIn = (body) => { const e = {}; for (let at = 0; body[at];) { const k = String.fromCharCode(body[at]), [v, n] = cstr(body, at + 1); e[k] = v; at = n; } return oops(e.C, e.M); };

/** Cuts a stream into messages. The very first one of a client has no letter in front. */
class Frames {
  parts = []; size = 0; need = 0;
  constructor(bare = false) { this.bare = bare; }
  *push(chunk) {
    this.parts.push(chunk); this.size += chunk.length;
    for (;;) {
      const head = this.bare ? 4 : 5;
      if (this.size < Math.max(head, this.need)) return;
      const all = this.parts.length > 1 ? Buffer.concat(this.parts) : this.parts[0], n = all.readInt32BE(head - 4) + head - 4;
      this.parts = [all]; this.need = n;
      if (this.size < n) return;
      this.parts = [all.subarray(n)]; this.size -= n; this.need = 0;
      yield [this.bare ? '' : String.fromCharCode(all[0]), all.subarray(head, n), all.subarray(0, n)];
    }
  }
}

/** Cut a string of statements into single ones. */
function statements(sql) {
  const out = [];
  let from = 0, any = false, depth = 0;
  for (const w of words(sql)) {
    if (w.low === 'atomic') depth++; else if (depth && w.low === 'end') depth--;
    if (w.t === ';' && !depth) { if (any) out.push(sql.slice(from, w.at)); from = w.end; any = false; } else any = true;
  }
  if (any) out.push(sql.slice(from));
  return out;
}

const DATA = /^(select|insert|update|delete|merge|with|values|table|\()$/;
const CONTROL = /^(begin|start|commit|end|rollback|abort|savepoint|release)$/;
/** Settings that decide how something looks to this one client, and do not change what a statement means. */
const LOOKS = /^(application_name|client_\w+|datestyle|intervalstyle|bytea_output|extra_float_digits|\w+_timeout|jit\w*|options|user|database|replication|_pq_\..*)$/i;

const access = (rest) => (/read only/.test(rest) ? true : /read write/.test(rest) ? false : null);
/** These change no rows, and doing the transaction over goes just as well without them. */
const QUIET = /^(fetch|move|close|deallocate|show|explain|listen|unlisten|notify|lock|analyze)$/;
/** These cannot be part of a transaction, whatever else is in the same message. */
const ALONE = /^\s*(vacuum|cluster|checkpoint|discard|call|do|alter\s+(system|database)|(create|drop)\s+(database|tablespace|subscription)|(create|drop|reindex)\b.*\bconcurrently|reindex\s+(\(.*?\)\s*)?(schema|database|system))\b/is;

/** What kind of statement is this? */
function sort(sql) {
  const w = words(sql).filter((x) => x.t !== ';').slice(0, 8), [a, b, c] = w.map((x) => x.low), rest = w.map((x) => x.low).join(' ');
  if (!a) return { kind: 'empty' };
  if (/^(rollback|commit) prepared|^prepare transaction/.test(rest)) return { kind: 'no', why: 'Two-phase commit is not supported through Retcon.' };
  if (/^set (session |local )?(role|session authorization)|^reset (role|session)/.test(rest)) return { kind: 'no', why: 'SET ROLE is not supported through Retcon: connect as the user that owns the tables.' };
  if (/\b(retcon|session_replication_role)\b/.test(rest) && /^(set|reset)$/.test(a)) return { kind: 'no', why: 'Retcon needs this setting for itself. If this was a retcon command, give it the address of the database, and not the one of retcon serve.' };
  if (/^set (session |local )?(client_encoding|names)\b/.test(rest) && !/utf-?8|unicode|default/i.test(sql)) return { kind: 'no', why: 'Retcon only speaks UTF8.' };
  if (/^set (session |local )?datestyle\b/.test(rest) && !/iso|default/i.test(sql)) return { kind: 'no', why: 'Retcon needs dates in ISO style.' };
  if (CONTROL.test(a)) {
    if (/\bchain$/.test(rest) && !/\bno chain$/.test(rest)) return { kind: 'no', why: 'AND CHAIN is not supported through Retcon.' };
    const to = a === 'rollback' && /\bto\b/.test(rest), last = w.at(-1).t;
    if (to || a === 'savepoint' || a === 'release') return { kind: 'mark', verb: to ? 'ROLLBACK TO' : a.toUpperCase(), name: last[0] === '"' ? last.slice(1, -1).replaceAll('""', '"') : last.toLowerCase() };
    return { kind: /^(begin|start)$/.test(a) ? 'begin' : /^(commit|end)$/.test(a) ? 'commit' : 'rollback', only: access(rest) };
  }
  if (a === 'set' && b === 'transaction') return { kind: 'mode', only: access(rest) };
  if (DATA.test(a)) return { kind: 'data' };
  return { kind: 'other', verb: a, second: b };
}

/** The query that a cursor or a COPY … TO takes its rows from. */
function underneath(sql) {
  const w = words(sql), from = (i) => sql.slice(w[i].at, w.at(-1).t === ';' ? w.at(-1).at : undefined);
  if (w[0].low === 'declare') { const i = w.findIndex((x, n) => x.low === 'for' && n > 2); return i > 0 && w[i + 1] ? from(i + 1) : null; }
  if (w[0].low !== 'copy') return null;
  let depth = 0, i = 1;
  while (w[i] && (depth || !/^(to|from)$/.test(w[i].low))) { if (w[i].t === '(') depth++; else if (w[i].t === ')') depth--; i++; }
  if (w[i]?.low !== 'to') return null;
  if (w[1].t === '(') return sql.slice(w[1].end, w[i - 1].at);
  const cols = w.findIndex((x) => x.t === '('), open = cols > 0 && cols < i;
  return `SELECT ${open ? sql.slice(w[cols].end, w[i - 1].at) : '*'} FROM ${sql.slice(w[1].at, open ? w[cols].at : w[i].at)}`;
}

/** One client, with its own connection to the real server. */
class Guest {
  constructor(socket, gate) {
    Object.assign(this, { socket, gate, inbox: [], wanted: null, out: [], statements: new Map(), portals: new Map(), tx: null, block: false, skipping: false, readOnly: false, only: null, told: {}, tracked: new Set(), names: new Map() });
    let frames = new Frames(true), started = false;
    socket.setNoDelay(true);
    socket.on('data', (d) => {
      try {
        for (const f of frames.push(d)) {
          this.inbox.push(f);
          if (!started && f[1].readInt32BE(0) >> 16 === 3) { started = true; frames.bare = false; }
        }
      } catch { socket.destroy(); }
      if (this.inbox.length > 2000) socket.pause();
      this.wanted?.();
    });
    socket.on('error', () => {});
    socket.on('close', () => { this.gone = true; this.wanted?.(); });
  }

  async next() {
    while (!this.inbox.length) {
      if (this.gone) return ['X', EMPTY];
      await new Promise((r) => { this.wanted = r; });
      this.wanted = null;
    }
    if (this.inbox.length < 500 && this.socket.isPaused()) this.socket.resume();
    return this.inbox.shift();
  }
  send(...frames) { this.sendAll(frames); }
  sendAll(frames) { for (const f of frames) { this.out.push(f); if (this.out.length > 500) this.flush(); } }
  flush() { if (this.out.length && !this.gone) this.socket.write(Buffer.concat(this.out)); this.out = []; }

  async live() {
    try {
      if (!await this.hello()) return this.socket.end();
      for (;;) {
        if (!this.inbox.length) this.flush();
        const [t, body] = await this.next();
        if (t === 'X') break;
        if (this.raw.lost) throw oops('57P01', 'The connection to the database was lost.');
        if (this.skipping && t !== 'S') continue;
        try { await this.message(t, body); } catch (e) {
          if (this.raw.lost) throw e;
          await this.stumble(e);
          if (!/^[QSF]$/.test(t)) this.skipping = true; else this.ready();
        }
      }
    } catch (e) { this.send(failure({ message: e.message, code: e.code, severity: 'FATAL' })); this.flush(); } finally {
      this.socket.end();
      if (this.raw && !this.raw.lost) { if (this.tx) await this.raw.rollback?.(); await this.raw.close().catch(() => {}); }
    }
  }

  ready() {
    for (const [k, v] of Object.entries(this.raw.params)) if (this.told[k] !== v) this.send(frame('S', z(k), z(this.told[k] = v)));
    this.send(frame('Z', Buffer.from(this.block ? (this.tx?.failed ? 'E' : 'T') : 'I')));
  }

  /** Greeting. The real server decides who may come in: whatever name and password the client gives are passed on to it. */
  async hello() {
    const { gate } = this;
    let asked;
    for (;;) {
      const [, b] = await this.next();
      if (b.length < 4) return false;
      const code = b.readInt32BE(0);
      if (code === 80877103 || code === 80877104) { this.socket.write('N'); continue; } // no encryption on this last stretch
      if (code === 80877102) { const s = net.connect(gate.port, gate.host, () => s.end(Buffer.concat([i32(16), b]))); s.on('error', () => {}); return false; }
      if (code >> 16 !== 3) return false;
      asked = {};
      for (let at = 4; b[at];) { const [k, n] = cstr(b, at), [v, m] = cstr(b, n); asked[k] = v; at = m; }
      if (code & 0xffff) this.send(frame('v', i32(196608), i32(0)));
      break;
    }
    const address = (password) => { const u = new URL(gate.url); u.username = encodeURIComponent(asked.user); u.password = password == null ? '' : encodeURIComponent(password); u.pathname = '/' + encodeURIComponent(asked.database ?? asked.user); return u.href; };
    let where = address();
    try { await (await openPg(where)).close(); } catch (e) {
      if (!/password|28P01/i.test(e.message + e.code)) throw e;
      this.send(frame('R', i32(3))); this.flush();
      const [t, b] = await this.next();
      if (t !== 'p') return false;
      where = address(cstr(b, 0)[0]);
    }
    this.rc = await reopen(where).catch((e) => { throw e.code ? e : oops('55000', e.message); });
    const { raw, world } = this.rc, { client } = raw;
    this.raw = raw;
    raw.side = () => gate.side(where);
    world.only = 'WHERE tx = pg_current_xact_id_if_assigned()';
    this.name = asked.application_name || asked.user;
    const given = Object.entries(asked).filter(([k]) => !/^(user|database|options|replication|_pq_\..*)$/.test(k));
    for (const m of (asked.options ?? '').matchAll(/(?:-c\s*|--)([\w.]+)=((?:\\.|[^\s\\])*)/g)) given.push([m[1], m[2].replace(/\\(.)/g, '$1')]);
    this.wishes = given.filter(([k]) => !/^(retcon\.|session_replication_role)/i.test(k));
    await this.fresh();
    if (!/^utf-?8$/i.test(raw.params.client_encoding)) throw oops('22023', 'Retcon only speaks UTF8. Set client_encoding to UTF8.');
    await this.settings();
    client.on('notification', (m) => { this.send(frame('A', i32(m.processId), z(m.channel), z(m.payload ?? ''))); this.flush(); });
    client.on('error', () => this.socket.destroy());
    this.send(frame('R', i32(0)), frame('K', i32(client.processID), i32(client.secretKey)));
    this.alone = new Set(await this.rc.programs());
    this.conversation = crypto.randomUUID().slice(0, 8);
    for (const [t, why] of world.unwatched) this.send(frame('N', z('SWARNING'), z('VWARNING'), z('C01000'), z(`MRetcon does not watch ${t}, because ${why}. What is written there cannot be repaired.`), Buffer.alloc(1)));
    this.ready();
    return true;
  }

  /** Settings as they are when a client has just come in. */
  async fresh() {
    const { raw, world } = this.rc;
    await raw.exec("SET datestyle TO 'ISO'; SET intervalstyle TO 'postgres'; SET bytea_output TO 'hex'; SET extra_float_digits TO 1; SET application_name TO ''");
    for (const [k, v] of this.wishes) {
      if (/^search_path$/i.test(k)) { world.path = v; this.tracked.add('search_path'); continue; }
      await raw.all('SELECT set_config($1,$2,false)', [k, v]);
      if (!LOOKS.test(k)) this.tracked.add(k.toLowerCase());
    }
  }

  /** Who is this, and which conversation is it? `Planner/monday` is Planner, and all of monday is one conversation, over as many connections as it takes. */
  get who() {
    const name = this.raw.params.application_name || this.name, at = name.indexOf('/'), actor = at > 0 ? name.slice(0, at) : name;
    return { actor, session: this.alone.has(actor) || this.gate.programs.has(actor) || this.gate.programs.has('*') ? null : at > 0 ? name : this.conversation };
  }

  /** Do something as the client would, and notice when it moves to another search_path. */
  async as(sql, fn) {
    const { world } = this.rc, all = /^\s*(reset|discard)\s+all\b/i.test(sql), moves = all || /search_path/i.test(sql);
    if (moves && world.path == null) { world.homePath ??= await this.path(); world.path = world.homePath; }
    try { return await world.as(fn); } finally {
      if (moves) {
        const now = world.moved ?? world.path;
        world.path = now === world.homePath ? null : now;
        world.moved = null;
        if (this.tx && /^\s*set\s+local|,\s*'?t(rue)?'?\s*\)/i.test(sql)) this.tx.local = true;
        if (all) await this.fresh();
      }
    }
  }
  async path() { return (await this.raw.all("SELECT current_setting('search_path')")).rows[0][0]; }

  /** What this client has set for itself that changes what its statements mean. */
  async settings() {
    this.changed = false;
    this.set = {};
    for (const n of new Set([...this.tracked, ...this.rc.world.sets])) if (n === 'search_path') { if (this.rc.world.path != null) this.set[n] = this.rc.world.path; } else { const v = (await this.raw.all('SELECT current_setting($1, true)', [n])).rows[0][0]; if (v != null) this.set[n] = v; }
    this.readOnly = (await this.raw.all("SELECT current_setting('default_transaction_read_only')")).rows[0][0] === 'on';
    if (!/^ISO/.test(this.raw.params.DateStyle)) throw oops('0A000', 'Retcon needs dates in ISO style.');
  }
  /** Notice settings that a statement makes. */
  notice(sql) {
    for (const n of settingsIn(sql)) { this.changed = true; if (!LOOKS.test(n)) this.tracked.add(n); }
    if (/^\s*(reset|discard)\s+all\b|^\s*set\s+session\s+characteristics/i.test(sql)) this.changed = true;
  }

  /** Something went wrong. Say so, and leave the transaction in the state that PostgreSQL would. */
  async stumble(e) {
    if (this.block && this.tx) Object.assign(this.tx, { failed: true, refused: this.tx.refused || !!e.refused });
    else if (this.block) this.tx = { failed: true };
    else if (this.tx) await this.drop();
    this.send(e.frame ?? failure(e));
  }

  async message(t, b) {
    if (t === 'Q') {
      const all = statements(cstr(b, 0)[0]);
      if (!all.length) this.send(frame('I'));
      for (const sql of all) await this.perform({ sql, sort: sort(sql), single: all.length === 1 && !this.tx });
      await this.end();
      return this.ready();
    }
    if (t === 'F') {
      // Large objects, the old way.
      if (this.tx?.failed) throw oops('25P02', 'current transaction is aborted, commands ignored until end of transaction block');
      if (!this.tx) await this.open();
      await this.guard(() => this.wire([frame('F', b)], (t, _, whole) => this.send(Buffer.from(whole))));
      await this.unseen('It called a function directly, as large objects do.');
      await this.end();
      return this.ready();
    }
    if (t === 'S') { this.skipping = false; await this.end(); return this.ready(); }
    if (t === 'H') return this.flush();
    if (t === 'P') return this.parse(b);
    if (t === 'B') return this.bind(b);
    if (t === 'D') return this.describe(b);
    if (t === 'E') {
      const [name, at] = cstr(b, 0), p = this.portals.get(name);
      if (!p) return this.pass(b, 'E');
      if (p.left) return this.more(p, b.readInt32BE(at));
      return this.perform({ ...p.statement, portal: p, max: b.readInt32BE(at), single: this.inbox.find(([t]) => !/^[CH]$/.test(t))?.[0] === 'S' });
    }
    if (t === 'C') {
      const name = cstr(b, 1)[0];
      if (b[0] === 83) this.statements.delete(name); else if (!this.portals.delete(name) && this.block) return this.pass(b, 'C');
      return this.send(frame('3'));
    }
    if (t === 'd' || t === 'c' || t === 'f') return; // left over from a COPY that failed
    throw oops('08P01', `Retcon does not know message "${t}".`);
  }

  /** The end of a request. What was not in a transaction block is committed now. */
  async end() { if (!this.block && this.tx) await this.finish(); if (!this.block) this.portals.clear(); }

  // Prepared statements. They get names of their own on the real server, because Retcon uses the nameless one all the time.
  async parse(b) {
    const [name, at] = cstr(b, 0), [sql, from] = cstr(b, at), types = Array.from({ length: b.readUInt16BE(from) }, (_, i) => b.readUInt32BE(from + 2 + i * 4));
    const s = { sql, sort: sort(sql), types: [], text: sql };
    if (name && this.statements.has(name)) throw oops('42P05', `prepared statement "${name}" already exists`);
    this.refuse(s.sort);
    if (statements(sql).length > 1) throw oops('42601', 'cannot insert multiple commands into a prepared statement');
    if (/^(data|other)$/.test(s.sort.kind)) {
      const key = `${types.join()} ${this.rc.world.path} ${sql}`;
      // What * stands for may have changed since.
      if (!this.tx && this.names.has(key) && sql.includes('*') && await this.rc.world.version() !== this.rc.schemaVersion) await this.look();
      Object.assign(s, this.names.get(key) ?? await this.prepare(sql, types));
      if (s.sort.kind === 'data') this.names.set(key, { on: s.on, types: s.types, row: s.row, oids: s.oids, text: s.text });
    }
    this.statements.set(name, s);
    this.send(frame('1'));
  }

  async prepare(sql, types) {
    const on = `g${this.count = (this.count ?? 0) + 1}`;
    const learn = async (name, given) => {
      const got = {};
      await this.guard(() => this.rc.world.as(() => this.wire([frame('P', z(name), z(sql), i16(given.length), ...given.map(i32)), frame('D', Buffer.from('S'), z(name)), frame('S')], (t, b) => {
        if (t === 't') got.types = Array.from({ length: b.readUInt16BE(0) }, (_, i) => b.readUInt32BE(2 + i * 4));
        if (t === 'T') got.row = b;
      })));
      return { types: got.types ?? [], row: got.row ?? null, oids: got.row ? columns(got.row).map((c) => c.oid) : [] };
    };
    const s = { on, text: sql, ...await learn(on, types) };
    // The client said what its values are. If the server would have guessed otherwise, what is written down has to say it too.
    if (types.some(Boolean)) {
      const guess = await learn(on + 'x', []).catch(() => null), wide = [21, 23, 20], fine = (a, x) => a === x || (wide.includes(a) && wide.indexOf(x) >= wide.indexOf(a)) || (/^(25|1043)$/.test(a) && /^(25|1043)$/.test(x));
      if (guess) await this.wire([frame('C', Buffer.from('S'), z(on + 'x')), frame('S')]);
      const odd = s.types.map((o, i) => !guess || !fine(o, guess.types[i]));
      if (odd.includes(true)) {
        const names = new Map((await this.raw.all('SELECT o::int8::int, format_type(o, NULL) FROM unnest($1::oid[]) o', [`{${s.types.join()}}`])).rows);
        s.text = words(sql).reduceRight((text, w, i, all) => (w.t === '$' && all[i + 1]?.at === w.end && odd[all[i + 1].t - 1] ? `${text.slice(0, w.at)}($${all[i + 1].t}::${names.get(s.types[all[i + 1].t - 1])})${text.slice(all[i + 1].end)}` : text), sql);
      }
    }
    return s;
  }

  bind(b) {
    const [portal, a] = cstr(b, 0), [name, at] = cstr(b, a), s = this.statements.get(name);
    if (!s) throw oops('26000', `prepared statement "${name}" does not exist`);
    const shorts = (p) => [Array.from({ length: b.readUInt16BE(p) }, (_, i) => b.readInt16BE(p + 2 + i * 2)), p + 2 + b.readUInt16BE(p) * 2];
    let [formats, p] = shorts(at);
    const n = b.readUInt16BE(p), values = [];
    p += 2;
    for (let i = 0; i < n; i++) { const len = b.readInt32BE(p); p += 4; if (len < 0) values.push(null); else { values.push(b.subarray(p, p + len)); p += len; } }
    if (s.on && n !== s.types.length) throw oops('08P01', `bind message supplies ${n} parameters, but prepared statement "${name}" requires ${s.types.length}`);
    const [results] = shorts(p);
    this.portals.set(portal, { statement: s, rest: b.subarray(at), values, formats: values.map((_, i) => formats[formats.length === 1 ? 0 : i] ?? 0), results });
    this.send(frame('2'));
  }

  /** A cursor made with DECLARE can also be used by its name in messages. Only the real server knows it. */
  pass(b, type) { return this.guard(() => this.wire([frame(type, b), frame('S')], (t, _, whole) => this.send(Buffer.from(whole)))); }

  describe(b) {
    const name = cstr(b, 1)[0], portal = b[0] === 80 && this.portals.get(name), s = portal ? portal.statement : this.statements.get(name);
    if (b[0] === 80 && !portal) return this.pass(b, 'D');
    if (!s) throw oops('26000', `prepared statement "${name}" does not exist`);
    if (!portal) this.send(frame('t', i16(s.types.length), ...s.types.map(i32)));
    this.send(s.row ? frame('T', portal ? withFormats(s.row, portal.results) : s.row) : frame('n'));
  }

  refuse(s) { if (s.kind === 'no') throw oops('0A000', s.why); }

  /** Do one statement, whatever it is, and answer it. */
  async perform(s) {
    const { sort: k } = s;
    this.refuse(k);
    if (this.tx?.failed && !/^(rollback|commit)$/.test(k.kind) && k.verb !== 'ROLLBACK TO') throw oops('25P02', 'current transaction is aborted, commands ignored until end of transaction block');
    if (k.kind === 'empty') return this.send(frame('I'));
    if (k.kind === 'begin') { this.block = true; this.only = k.only; return this.send(done('BEGIN')); }
    if (k.kind === 'mode') { this.only = k.only ?? this.only; return this.send(done('SET')); }
    if (k.kind === 'commit' || k.kind === 'rollback') {
      const bad = k.kind === 'rollback' || this.tx?.failed;
      try { if (this.tx) await (bad ? this.leave() : this.finish()); } finally { this.block = false; this.only = null; this.portals.clear(); }
      return this.send(done(bad ? 'ROLLBACK' : 'COMMIT'));
    }
    if (k.kind === 'mark') {
      if (!this.block) throw oops('25P01', `${k.verb} can only be used in transaction blocks`);
      if (!this.tx) await this.open();
      if (k.verb !== 'SAVEPOINT' && !this.tx.rec?.marks.some((m) => m.name === k.name)) throw oops('3B001', `savepoint "${k.name}" does not exist`);
      await this.tx.rec.mark({ verb: k.verb, name: k.name });
      this.tx.failed = false;
      return this.send(done(k.verb === 'ROLLBACK TO' ? 'ROLLBACK' : k.verb));
    }
    if (k.verb === 'deallocate' || k.verb === 'discard') {
      const last = words(s.sql).filter((x) => x.t !== ';').at(-1), name = last.t[0] === '"' ? last.t.slice(1, -1) : last.low;
      if (this.statements.delete(name)) return this.send(done('DEALLOCATE'));
      if (name === 'all') { this.statements.clear(); this.names.clear(); this.changed = true; this.raw.client.connection.parsedStatements = {}; }
    }
    // A cursor that outlives its transaction is a look like any other. The rest that is not in a transaction is not.
    if (k.kind === 'other' && k.verb !== 'copy' && !(k.verb === 'declare' && /\bwith\s+hold\b/i.test(s.sql)) && !this.tx && !this.block && (s.single || ALONE.test(s.sql))) {
      // Settings, changes to the schema, maintenance. Much of it is not even allowed in a transaction, and none of it is an action.
      this.notice(s.sql);
      const r = await this.as(s.sql, () => this.relay(s));
      if (r.error) throw r.error;
      this.send(...r.frames);
      if (this.changed) await this.settings();
      return;
    }
    if (!this.tx) await this.open();
    this.notice(s.sql);
    this.answer(s, await this.follow(s));
  }

  /** Give the client its answer. A client that asked for a few rows at a time gets them from what is already here. */
  answer(s, r) {
    if (!s.max || r.rows.length <= s.max) return this.sendAll(s.portal ? r.frames.filter((f) => f[0] !== 84) : r.frames);
    const p = s.portal;
    p.left = r.frames.filter((f) => f[0] === 68);
    p.tail = r.frames.filter((f) => f[0] !== 68 && f[0] !== 84);
    this.more(p, s.max);
  }
  more(p, max) {
    this.sendAll(p.left.splice(0, max || Infinity));
    if (p.left.length) return this.send(frame('s'));
    this.send(...p.tail);
    p.left = null;
  }

  // The real server.

  /** Send messages of our own making over Retcon's connection, and look at each answer until the server is ready again. */
  async wire(frames, each = () => {}) {
    const { stream } = this.raw.client.connection, others = stream.listeners('data'), into = new Frames();
    let error = null;
    await new Promise((ok, no) => {
      const lost = () => { off(); no(oops('57P01', 'The connection to the database was lost.')); };
      const data = (d) => {
        for (const [t, body, whole] of into.push(d)) {
          if (t === 'Z') { off(); return ok(); }
          if (t === 'E') error = Object.assign(errorIn(body), { frame: Buffer.from(whole) });
          else if (t === 'S') { const [k, n] = cstr(body, 0); this.raw.params[k] = cstr(body, n)[0]; } else each(t, body, whole);
        }
      };
      const off = () => { stream.off('data', data); stream.off('close', lost); for (const f of others) stream.on('data', f); };
      stream.on('data', data);
      stream.on('close', lost);
      for (const f of others) stream.off('data', f);
      stream.write(Buffer.concat(frames));
    });
    if (error) throw error;
  }

  /** Inside a transaction, a mistake must not cost more than itself. */
  async guard(fn) {
    if (!this.tx) return fn();
    await this.raw.exec('SAVEPOINT one');
    try { const r = await fn(); await this.raw.exec('RELEASE one'); return r; } catch (e) { await this.raw.exec('ROLLBACK TO one; RELEASE one'); throw e; }
  }

  /** Let the real server do a statement just as the client sent it. */
  async relay(s) {
    const r = { frames: [], rows: [], fields: [], error: null }, p = s.portal;
    let copy = null;
    const each = (t, body, whole) => {
      if (/^[123n]$/.test(t)) return;
      if (t === 'T') r.fields = columns(body);
      if (t === 'D') r.rows.push(Buffer.from(body));
      if (t === 'C') r.tag = cstr(body, 0)[0];
      if (t === 'G') copy = this.pour(whole, !!p);
      else if (t === 'H' || t === 'd' || t === 'c') this.send(Buffer.from(whole));
      else r.frames.push(Buffer.from(whole));
    };
    const send = !p ? [frame('Q', z(s.sql))] : [frame('B', z('gate'), z(s.on), p.rest), frame('D', Buffer.from('P'), z('gate')), frame('E', z('gate'), i32(0)), frame('C', Buffer.from('P'), z('gate')), frame('S')];
    try { await this.wire(send, each); } catch (e) { if (!e.frame) throw e; r.error = e; }
    await copy;
    return r;
  }

  /** COPY … FROM STDIN: hand over what the client sends until it says that this was all. */
  async pour(go, extended) {
    const { stream } = this.raw.client.connection;
    this.send(Buffer.from(go)); this.flush();
    for (;;) {
      const [t, , whole] = await this.next();
      if (t === 'X') { stream.write(frame('f', z('the client went away'))); break; }
      if (!/^[dcf]$/.test(t)) continue;
      if (!stream.write(whole)) await new Promise((r) => stream.once('drain', r));
      if (t !== 'd') break;
    }
    if (extended) stream.write(frame('S'));
  }

  /** Values in PostgreSQL's binary forms, as text. The server knows how, so it is asked. */
  async spell(cells) {
    const out = [], rows = cells.filter((c) => c.oid === RECORD);
    if (rows.length) {
      // A row without a type of its own cannot be sent back as it is, but its parts can.
      const parts = rows.map((c) => insideOf(c.v)), flat = parts.flat().filter((c) => c.v), text = new Map((await this.spell(flat)).map((v, i) => [flat[i], v]));
      const said = new Map(rows.map((c, i) => [c, `(${parts[i].map((p) => { const v = text.get(p); return v == null ? '' : v === '' || /[\s"\\(),]/.test(v) ? `"${v.replaceAll('\\', '\\\\').replaceAll('"', '""')}"` : v; }).join()})`])), rest = cells.filter((c) => !said.has(c)), others = await this.spell(rest);
      return cells.map((c) => said.get(c) ?? others[rest.indexOf(c)]);
    }
    for (let i = 0; i < cells.length; i += 1000) {
      const some = cells.slice(i, i + 1000);
      await this.guard(() => this.wire([
        frame('P', z(''), z('SELECT ' + some.map((_, k) => '$' + (k + 1)).join()), i16(some.length), ...some.map((c) => { const b = Buffer.alloc(4); b.writeUInt32BE(c.oid); return b; })),
        frame('B', z(''), z(''), i16(1), i16(1), i16(some.length), ...some.flatMap((c) => [i32(c.v.length), c.v]), i16(1), i16(0)), frame('E', z(''), i32(0)), frame('S'),
      ], (t, b) => { if (t === 'D') out.push(...cellsOf(b).map((v) => v.toString())); }));
    }
    return out;
  }

  /** The answer to a statement in the form in which Retcon writes answers down. */
  async plain(r) {
    const rows = r.rows.map(cellsOf), odd = [];
    for (const [y, row] of rows.entries()) for (const [x, v] of row.entries()) if (v && r.fields[x].binary) odd.push({ y, x, v, oid: r.fields[x].oid });
    // A few types have no way back from their binary form. Then the bytes themselves have to do.
    const text = odd.length ? await this.spell(odd).catch((e) => { if (e.code !== '0A000') throw e; return odd.map((c) => '\\x' + c.v.toString('hex')); }) : [];
    for (const [i, v] of text.entries()) rows[odd[i].y][odd[i].x] = Buffer.from(v);
    return { cols: r.fields.map((f) => f.name), rows: rows.map((row) => row.map((v, i) => (v == null ? null : reader(r.fields[i].oid)(v.toString())))), n: r.fields.length && !/^(INSERT|UPDATE|DELETE|MERGE)/.test(r.tag) ? rows.length : Number(/\d+$/.exec(r.tag ?? '')?.[0] ?? 0) };
  }

  async given(s) {
    if (!s.portal) return [];
    const { values, formats } = s.portal, { types } = s, odd = values.flatMap((v, i) => (v && formats[i] === 1 ? [{ i, v, oid: types[i] }] : [])), text = values.map((v) => v && v.toString());
    if (odd.length) for (const [k, v] of (await this.spell(odd)).entries()) text[odd[k].i] = v;
    // Whole numbers and truth values are easier to read, and to correct, as what they are.
    return text.map((v, i) => { const n = v != null && /^(16|20|21|23|26|700|701)$/.test(types[i]) ? reader(types[i])(v) : v; return typeof n === 'number' && String(n) !== v ? v : n; });
  }

  // Transactions.

  /** Somebody changed the schema. */
  async look() {
    const { rc } = this, { path, homePath } = rc.world;
    await rc.look();
    this.names.clear();
    Object.assign(rc.world, { only: 'WHERE tx = pg_current_xact_id_if_assigned()', path, homePath });
  }

  async open() {
    const { rc, raw } = this;
    if (this.changed) await this.settings();
    for (;;) {
      await raw.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE; SET LOCAL retcon.mode = 'live'; SET LOCAL retcon.now = ''; SAVEPOINT start");
      if (await rc.world.version() === rc.schemaVersion) break;
      await raw.exec('ROLLBACK');
      await this.look();
    }
    const rec = new Recorder(rc.world, { id: 0, ts: rc.clock(), actor: this.who.actor });
    rc.world.claimed = new Map();
    await rc.world.prepare(rec);
    if (Object.keys(this.set).length) rec.pins.$set = this.set;
    const [[id, pos, rev, floor]] = (await raw.all(HEAD)).rows;
    this.tx = { rec, top: { id, pos, rev, floor }, failed: false, blind: null, outside: null, path: rc.world.path };
  }

  async drop() { this.rc.world.path = this.tx.path; this.changed = true; this.tx = null; await this.raw.exec('ROLLBACK'); }

  get mayNotWrite() { return this.only ?? this.readOnly; }

  /** Run a statement with somebody watching. */
  async follow(s) {
    const { rc } = this, { world } = rc;
    let info = null, why = null;
    const params = s.sort.kind === 'data' ? await this.given(s) : [], sql = s.text ?? s.sql;
    if (s.sort.kind === 'data') try { info = await world.inspect(sql); } catch (e) { if (e.again) throw e; why = e.message; }
    if (/\bcurrent\s+of\b/i.test(sql)) { info = null; why = 'It changed the row that a cursor stands on.'; }
    if (info?.writes.length && this.mayNotWrite) throw oops('25006', `cannot execute ${words(sql)[0].t.toUpperCase()} in a read-only transaction`);
    const read = s.sort.kind === 'other' && underneath(s.sql), made = info ? null : configs(sql, params);
    // Whoever waits for a lock wants to see what the one before it did.
    this.tx.strict ||= s.sort.verb === 'lock' || /\bpg_(try_)?advisory/i.test(sql);
    await this.ask(sql);
    for (let tries = 0; ; tries++) {
      const { tx } = this;
      let r = null;
      const go = async () => {
        r = await this.relay(s);
        if (r.error) throw /^(40001|40P01)$/.test(r.error.code) ? Object.assign(r.error, { again: true }) : r.error;
        return this.plain(r);
      };
      try {
        if (info && (info.tables.length || info.opaque)) {
          world.go = go;
          try { await tx.rec.either(sql, params); } finally { world.go = null; }
          if (this.mayNotWrite && tx.rec.net.size) throw oops('25006', 'cannot change data in a read-only transaction');
          if (info.opaque && world.sets.length) this.changed = true;
        } else {
          // What a cursor or a COPY is going to hand out is looked at here first, to have it on record.
          let known = QUIET.test(s.sort.verb);
          if (read) await tx.rec.query(read, params).then(() => { known = true; }, () => { tx.rec.ops.pop(); });
          await this.guard(() => this.as(made ?? s.sql, go));
          if (made || s.sort.verb === 'set' || s.sort.verb === 'reset') { tx.rec.ops.push({ k: 's', sql: made ?? sql }); this.notice(made ?? sql); }
          else if (!info) for (const n of settingsIn(sql)) tx.rec.ops.push({ k: 's', sql: `SELECT set_config('${n}', '${((await this.raw.all('SELECT current_setting($1, true)', [n])).rows[0][0] ?? '').replaceAll("'", "''")}', true)` });
          if (!info && !made && !/^(re)?set$/.test(s.sort.verb)) await this.unseen(why ?? `It used ${s.sort.verb.toUpperCase()}, which Retcon cannot do over.`, known);
        }
        return r;
      } catch (e) {
        if (!e.again && !tx.rec.again) throw e;
        tx.rec.ops.pop();
        await this.again(tries, e);
      }
    }
  }

  /** A statement that looks at a setting depends on it, like on what it reads. */
  async ask(sql) {
    for (const [, n] of sql.matchAll(/\bcurrent_setting\s*\(\s*'([\w.]+)'/gi)) {
      const k = n.toLowerCase();
      if (this.tracked.has(k) || k.startsWith('retcon.')) continue;
      this.tracked.add(k);
      const v = (await this.raw.all('SELECT current_setting($1, true)', [k])).rows[0][0];
      if (v != null) { this.set[k] = v; this.tx.rec.pins.$set = this.set; }
    }
  }

  /** Something was done that Retcon could not follow. If it changed rows, then the whole transaction can only be kept as it was. With what is `known`, only that would be news. */
  async unseen(why, known = false) {
    const { tx } = this, { world } = this.rc, before = [...tx.rec.net.values()].length, net = await world.drain();
    tx.rec.add(net);
    await world.madeBy(tx.rec);
    // The cursor would be gone, and what was copied is with the client already.
    if (known && !net.size) { tx.once = true; return; }
    tx.blind ??= why;
    if (net.size || tx.rec.net.size !== before) tx.outside ??= why;
  }

  /** Somebody else changed what this transaction was looking at. Do it all once more, and see whether the client would have been told anything else. */
  async again(tries, e) {
    const { tx } = this, { ops } = tx.rec;
    // What could not be followed cannot be done over either, whether it changed rows or not.
    if (tries > 20 || tx.outside || tx.blind || tx.once) throw e.code === '40001' ? Object.assign(e, { refused: true }) : e;
    await this.raw.exec('ROLLBACK');
    await pause(tries);
    this.rc.world.path = tx.path;
    await this.open();
    this.tx.local = tx.local;
    const diff = await this.tx.rec.recheck(ops, { ids: false });
    if (diff) throw Object.assign(oops('40001', 'could not serialize access: something this transaction has read was changed in the meantime'), { refused: true });
  }

  /** The client does not want what it did. But it has seen what it has seen. */
  async leave() {
    const { tx } = this;
    if (!tx.rec) { this.tx = null; return; }
    const { rec } = tx, n = rec.ops.findIndex((o) => o.k !== 'q');
    rec.ops = (n < 0 ? rec.ops : rec.ops.slice(0, n)).filter((o) => !o.e);
    // What was refused will be tried again, and has nothing to say in the meantime.
    if (!rec.ops.length || !(this.who.session || this.gate.looks) || tx.refused) return this.drop();
    this.rc.world.path = tx.path;
    this.changed = true;
    await this.raw.exec('ROLLBACK TO start');
    rec.net.clear(); tx.outside = null; tx.failed = false;
    if (rec.pins.$now) rec.pins = { $now: rec.pins.$now, ...(rec.pins.$set && { $set: rec.pins.$set }) };
    await this.finish();
  }

  async finish() {
    const { rc, raw } = this, { world } = rc, { actor, session } = this.who;
    for (let tries = 0; ; tries++) {
      const { tx } = this, { rec } = tx;
      try {
        await world.settle(rec);
        const ops = rec.ops.filter((o) => o.k !== 's'), wrote = tx.outside || ops.some((o) => o.k === 'x');
        const keep = wrote || ((session || this.gate.looks) && ops.length > 0);
        if (keep || tx.strict) {
          await raw.exec('SET LOCAL lock_timeout = 0; LOCK TABLE _retcon._retcon_meta IN EXCLUSIVE MODE');
          // This transaction still sees the world as it was when it began. Somebody has to look at it as it is now.
          const side = await raw.side(), [[id, pos, rev, floor]] = (await side.all(HEAD)).rows;
          const theirs = id > tx.top.id ? (await side.all('SELECT changes FROM _retcon._retcon_log WHERE id > $1 AND ended IS NULL', [tx.top.id])).rows.flatMap((r) => load(r[0])) : [];
          if ((wrote || tx.strict) && (rev !== tx.top.rev || floor !== tx.top.floor || touched(rec.reads, theirs))) throw Object.assign(oops('40001', 'could not serialize access due to concurrent changes'), { again: true });
          rc.top = Math.floor(Math.max(id, pos));
          const open = (await side.all('SELECT seq::text FROM _retcon._retcon_changes')).rows.map((r) => r[0]);
          if (open.length) {
            const only = world.only;
            world.only = `WHERE seq = ANY('{${open.join()}}'::pg_lsn[])`;
            try { if ((await world.unclaimed()).length) await rc.claimOutside(); } finally { world.only = only; }
          }
          if (keep) await rc.append(this.action(tx, ops, wrote, { id: await rc.nextId(), pos, actor, session }));
        }
        await raw.exec('COMMIT');
        if (tx.local) world.path = tx.path;
        this.changed ||= rec.ops.some((o) => o.k === 's' && o.sql);
        this.tx = null;
        return;
      } catch (e) {
        if (!e.again) { await this.drop(); this.block = false; throw e; }
        try { await this.again(tries, e); } catch (x) { await this.drop(); this.block = false; throw x; }
      }
    }
  }

  /** The transaction as an entry in the history. */
  action(tx, ops, wrote, { id, pos, actor, session }) {
    const { rec } = tx, one = rec.ops.length === 1 && ops.length === 1 && !ops[0].e;
    const step = (o) => (o.k === 's' ? (o.sql ? { sql: o.sql } : { verb: o.verb, name: o.name }) : { sql: o.sql, params: o.p, ...(o.e && { fails: true }) });
    const base = { id, rev: 0, pos: id, ts: rec.action.ts, actor, session, code: null, state: 'ok', error: null, note: tx.blind && `Not all of this could be followed. ${tx.blind}`, rec };
    // Whatever only looked belongs at the moment it looked at.
    if (!wrote && pos > tx.top.pos) base.pos = tx.top.pos + 0.25 + Math.random() / 2;
    if (tx.outside) return { ...base, name: '@outside', input: null, result: null, rec: Object.assign(rec, { ops: [], effects: [] }), ...(rec.reads.changes(rec.world, rec.net.values()), {}) };
    return one ? { ...base, name: ops[0].k === 'q' ? '@look' : '@do', input: { sql: ops[0].sql, params: ops[0].p }, result: ops[0].k === 'x' && ops[0].r.v?.length ? { changes: ops[0].r.n, id: ops[0].r.id, rows: told(ops[0]) } : short(told(ops[0]), ops[0].sql), code: ops[0].k === 'q' ? '@look' : '@do' }
      : { ...base, name: '@tx', code: '@tx', input: { steps: rec.ops.map(step) }, result: rec.ops.map((o) => short(told(o), o.sql)) };
  }
}

const HEAD = 'SELECT coalesce(max(id),0), coalesce(max(pos),0), (SELECT coalesce(max(rev),0) FROM _retcon._retcon_revisions), (SELECT value FROM _retcon._retcon_meta WHERE key = \'floor\') FROM _retcon._retcon_log';

const touched = (reads, changes) => [...reads.tables].some(([t, m]) => { const mine = changes.filter((c) => c[0] === t); return mine.length > 0 && (!m || matters(mine.map((c) => ({ old: c[2], now: c[3] })), [...m.values()])); });

/** SELECT set_config(…), …, set_config(…), written so that it says what it does without parameters. Null for anything else. */
function configs(sql, params) {
  const w = words(sql).filter((x) => x.t !== ';'), out = [];
  if (w[0]?.low !== 'select') return null;
  for (let i = 1; i < w.length;) {
    if (w[i++].low !== 'set_config' || w[i++]?.t !== '(') return null;
    const args = [];
    for (;;) {
      const a = w[i++];
      if (a?.t === '$') args.push(params[w[i++].t - 1]); else if (a?.t[0] === "'") args.push(a.t.slice(1, -1).replaceAll("''", "'")); else if (/^(true|false)$/.test(a?.low)) args.push(a.low); else return null;
      if (w[i]?.t === ':') { while (w[i] && !/^[,)]$/.test(w[i].t)) i++; }
      const next = w[i++]?.t;
      if (next === ')') break;
      if (next !== ',') return null;
    }
    if (args.length !== 3) return null;
    out.push(`set_config(${args.map((v) => (v == null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`)).join(', ')})`);
    if (w[i]?.low === 'as') i += 2;
    if (w[i] && w[i++].t !== ',') return null;
  }
  return out.length ? 'SELECT ' + out.join(', ') : null;
}

/** RowDescription: which columns, of which types. */
function columns(b) {
  const out = [];
  for (let i = 0, at = 2; i < b.readUInt16BE(0); i++) { const [name, n] = cstr(b, at); out.push({ name, oid: b.readUInt32BE(n + 6), binary: b.readInt16BE(n + 16) === 1, at: n + 16 }); at = n + 18; }
  return out;
}
const withFormats = (row, formats) => { const b = Buffer.from(row); columns(b).forEach((c, i) => b.writeInt16BE(formats[formats.length === 1 ? 0 : i] ?? 0, c.at)); return b; };
/** A row inside a value, in its binary form: how many, and for each its type, how long it is, and what it is. */
const RECORD = 2249;
const insideOf = (b) => { const out = []; for (let at = 4; at < b.length;) { const oid = b.readUInt32BE(at), n = b.readInt32BE(at + 4); at += 8; out.push({ oid, v: n < 0 ? null : b.subarray(at, at + n) }); at += Math.max(n, 0); } return out; };
/** DataRow: the values, as bytes. */
function cellsOf(b) {
  const out = [];
  for (let i = 0, at = 2; i < b.readUInt16BE(0); i++) { const n = b.readInt32BE(at); at += 4; if (n < 0) out.push(null); else { out.push(b.subarray(at, at + n)); at += n; } }
  return out;
}

/**
 * Open the door. `url` says where the real server is; who comes in, and to which database, is up to each client.
 * `programs` are names (application_name) of ordinary programs, where one transaction has nothing to do with the next.
 * What those only looked at is not written down, unless `looks` says so: a web page reads a lot and decides little.
 */
export async function serve(url, { port = 5433, programs = [], looks = false } = {}) {
  const u = new URL(url), sides = new Map(), guests = new Set();
  const gate = {
    url, host: u.hostname, port: Number(u.port || 5432), programs: new Set(programs), looks,
    side: (where) => sides.get(where) ?? sides.set(where, openPg(where).then((s) => { s.client.on('error', () => sides.delete(where)); return s; }, (e) => { sides.delete(where); throw e; })).get(where),
  };
  const server = net.createServer((socket) => { const g = new Guest(socket, gate), run = g.live(); guests.add(g); run.catch(() => {}).finally(() => guests.delete(g)); });
  // Only programs on this computer can come in.
  await new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok));
  return { port: server.address().port, close: async () => { server.close(); for (const g of guests) g.socket.destroy(); for (const s of sides.values()) await (await s).close(); } };
}
