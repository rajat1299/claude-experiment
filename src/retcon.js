import { dump, hash, load } from './codec.js';
import { Reads } from './reads.js';
import { columnsOf, corrected, fields, outsideFields } from './fields.js';
import { Recorder, memoOf, short } from './recorder.js';
import { differing, more, plan, recall } from './repair.js';
import { pause } from './pause.js';
import { words } from './sql.js';

const needSql = (i) => { if (typeof i?.sql !== 'string' || !i.sql.trim()) throw new Error('This needs an input like {"sql": "…", "params": []}.'); return i; };
const needMessage = (i) => { if (typeof i?.kind !== 'string' || i.payload === undefined) throw new Error('This needs an input like {"kind": "email", "payload": {…}}.'); return i; };

/** An agent's single steps are ordinary actions whose input is the statement the agent chose. */
const STEPS = {
  '@look': async (ctx, input) => { const { sql, params } = needSql(input); return ctx.query(sql, params); },
  '@do': async (ctx, input) => { const { sql, params } = needSql(input); const r = await ctx.exec(sql, params); return r.rows.length ? r : { changes: r.changes, id: r.id }; },
  /** A whole transaction of a program that came in through the gate. */
  '@tx': async (ctx, input) => { if (!Array.isArray(input?.steps)) throw new Error('This needs an input like {"steps": [{"sql": "…", "params": []}]}.'); const out = []; for (const s of input.steps) out.push(await ctx.step(s)); return out; },
  '@effect': async (ctx, input) => { const { kind, payload, key } = needMessage(input); ctx.effect(kind, payload, { key }); return { queued: kind }; },
};

export class Retcon {
  static async on(raw, opts = {}) {
    const rc = new Retcon();
    Object.assign(rc, { raw, handlers: { ...STEPS }, queue: Promise.resolve(), clock: opts.clock ?? Date.now });
    await raw.exec(raw.World.LOG);
    const first = !(await rc.meta('installed'));
    if (opts.schema && first) await raw.exec(opts.schema);
    try { await rc.look(); } catch (e) {
      // Leave nothing behind in a database that turned out not to suit.
      if (first) await rc.world.forget().catch(() => {});
      throw e;
    }
    for (const [name, fn] of Object.entries(opts.handlers ?? {})) rc.handler(name, fn);
    return rc;
  }

  /** Rows of one of Retcon's own statements. */
  async db(sql, params) { return (await this.raw.own(sql, params)).rows; }

  async meta(key, value) {
    if (value === undefined) return (await this.db('SELECT value FROM _retcon_meta WHERE key=?', [key]))[0]?.[0];
    await this.db('INSERT INTO _retcon_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value]);
  }

  /** Read the schema. If someone changed it since last time, start a new stretch of history. */
  async look() {
    this.world = new this.raw.World(this.raw);
    await this.world.loadSchema();
    const old = async () => await this.meta('installed') !== await this.world.fingerprint();
    if (await old()) await this.world.alone(async () => { if (await old()) { await this.world.loadSchema(); await this.install(); } });
    else if (await this.world.renumbered?.()) await this.cut('rows without a primary key got new numbers (VACUUM)');
    this.added = JSON.parse(await this.meta('added') ?? '{}');
    this.schemaVersion = await this.world.version();
  }

  /** Start watching. New tables and added columns carry on the same history. Any other schema change ends the stretch that can be repaired, because old rows no longer fit. */
  async install() {
    const { world } = this, shape = await world.shape(), was = JSON.parse(await this.meta('shape') ?? 'null');
    const why = was ? await this.grown(was, shape) : 'recording began', grown = !why;
    if (!grown) {
      // Write down what others did up to now while it can still be read.
      const had = Object.keys(was?.tables ?? {}).filter((n) => world.tables.has(n));
      if (had.length && await world.capturing(had)) { await world.begin(); try { await this.claimOutside(); await world.commit(); } catch (e) { await world.rollback(); throw e; } }
      await this.cut(why);
    }
    await world.installCapture();
    // A new partition is a new piece of a table that was there already. What is in it was put there from outside.
    const pieces = grown ? [...world.tables.values()].filter((t) => t.part && !was.tables[t.name]) : [];
    if (pieces.length) await this.arrived(pieces);
    await this.meta('shape', JSON.stringify(shape));
    await this.meta('installed', await world.fingerprint());
  }

  async arrived(tables) {
    const { world } = this;
    await world.begin();
    try {
      const net = await world.drain(true);
      for (const t of tables) for (const img of await world.grab(t)) {
        const key = world.keyOf(t, img), id = t.name + '\0' + key;
        net.set(id, [t.name, key, null, img]);
      }
      for (const [id, [n, , before, after]] of net) if (tables.some((t) => t.name === n) && before && !after) net.delete(id);
      if (net.size) await this.writeOutside([net, this.clock()]);
      await world.commit();
    } catch (e) { await world.rollback(); throw e; }
  }

  /** What came before can still be read, but no longer repaired. */
  async cut(why) {
    await this.meta('ended', why);
    await this.meta('floor', (await this.db('SELECT coalesce(max(pos),0) FROM _retcon_log'))[0][0]);
    await this.meta('added', '{}');
  }

  /** If the schema only gained things, write down what the new columns hold as one more change from outside. Otherwise, what is in the way. */
  async grown(was, now) {
    const { world } = this, before = Object.keys(was.tables), gone = await this.unused(before.filter((n) => !now.tables[n])), old = before.filter((n) => !gone.includes(n)), starts = (a, b) => a.every((x, i) => dump(x) === dump(b[i]));
    const lost = old.find((n) => !now.tables[n]), other = old.find((n) => now.tables[n] && !(starts(was.tables[n].cols, now.tables[n].cols) && starts(was.tables[n].types, now.tables[n].types) && dump(was.tables[n].key) === dump(now.tables[n].key)));
    if (lost) return `table ${lost} was dropped or renamed`;
    if (other) return `columns of ${other} were changed`;
    // Other defaults or other rules for the columns that were there already: what was done then would come out differently.
    for (const n of old) {
      const a = was.tables[n], b = now.tables[n], had = new Set((a.rules ?? []).map(dump)), has = new Set((b.rules ?? []).map(dump));
      if (!starts(a.fills ?? [], b.fills ?? []) || [...had].some((r) => !has.has(r)) || (b.rules ?? []).some((r) => !had.has(dump(r)) && (r[1] ?? a.cols).some((c) => a.cols.includes(c)))) return `a default or a rule of ${n} was changed`;
    }
    const had = new Set(was.code.map(dump)), has = new Set(now.code.map(dump));
    const code = was.code.find((c) => !has.has(dump(c)) && !(c[0] === 'trigger' && gone.includes(c[1]))) ?? now.code.find((c) => c[0] === 'trigger' && !had.has(dump(c)) && was.tables[c[1]]);
    if (code) return code[0] === 'trigger' ? `a trigger on ${code[1]} was changed` : `the ${code[0]} ${code[1]} was changed or dropped`;
    if (!(await world.capturing(old))) return 'recording was switched off for a while';
    const wide = [];
    for (const n of old) {
      const t = world.tables.get(n), from = was.tables[n].cols.length, fills = [];
      for (let i = from; i < t.cols.length; i++) fills.push(await world.fill(t, i));
      if (fills.includes(undefined)) return `${n} got a column whose old values cannot be told`;
      if (fills.length) wide.push({ t, from, fills });
    }
    await world.begin();
    try {
      const net = await world.drain(old);
      this.added = JSON.parse(await this.meta('added') ?? '{}');
      const pos = (await this.db('SELECT coalesce(max(pos),0) FROM _retcon_log'))[0][0];
      for (const { t, from, fills } of wide) {
        const a = this.added[t.name] ??= { first: from, fills: [], at: [] };
        a.fills.push(...fills);
        a.at.push([pos, from]);
      }
      for (const [id, [n, key, before, after]] of net) net.set(id, [n, key, this.widen(n, before), this.widen(n, after)]);
      for (const { t, from, fills } of wide) for (const img of await world.filled(t, from, fills)) {
        const key = world.keyOf(t, img), id = t.name + '\0' + key, prev = net.get(id);
        net.set(id, [t.name, key, prev ? prev[2] : this.widen(t.name, img.slice(0, from)), img]);
      }
      if (net.size) await this.writeOutside([net, this.clock()]);
      await this.meta('added', JSON.stringify(this.added));
      await world.commit();
    } catch (e) { await world.rollback(); throw e; }
    return null;
  }

  /** Dropped tables that nothing here ever looked at or changed. What other programs did to them is of no use to anyone now. */
  async unused(names) {
    const out = [], floor = Number(await this.meta('floor') ?? 0);
    for (const n of names) {
      const like = `%${dump(n)}%`;
      if (Number((await this.db("SELECT count(*) FROM _retcon_log WHERE pos > ? AND name != '@outside' AND (tables LIKE ? OR changes LIKE ?)", [floor, like, like]))[0][0])) continue;
      for (const [id, rev, changes] of await this.db('SELECT id, rev, changes FROM _retcon_log WHERE changes LIKE ?', [like])) await this.db('UPDATE _retcon_log SET changes=? WHERE id=? AND rev=?', [dump(load(changes).filter((c) => c[0] !== n)), id, rev]);
      out.push(n);
    }
    return out;
  }

  /** A row from before some columns were added, as it was right after. */
  widen(table, img) {
    const a = this.added[table];
    return !img || !a || img.length >= a.first + a.fills.length ? img : [...img, ...a.fills.slice(img.length - a.first)];
  }
  /** How many columns a table had when the action at `pos` first ran, if fewer than now. */
  widthAt(table, pos) { return this.added[table]?.at.find(([p]) => pos <= p)?.[1]; }

  /** Change the schema. */
  migrate(sql) {
    return this.exclusive(async () => {
      await this.settleIn();
      // SQLite refuses some changes while triggers are there. Those are also the ones that history cannot be carried across.
      try { await this.raw.exec('BEGIN'); await this.raw.exec(sql); await this.raw.exec('COMMIT'); } catch {
        try { await this.raw.exec('ROLLBACK'); } catch { /* the script ended it itself */ }
        await this.world.uninstall();
        await this.raw.exec(sql);
      }
      await this.look();
    });
  }

  /** Register code that can be run again: `fn(ctx, input)`. It must touch the world only through ctx. */
  handler(name, fn) {
    if (name.startsWith('@')) throw new Error('Names starting with @ are reserved.');
    this.handlers[name] = fn;
    return this;
  }

  exclusive(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Run a registered handler as one atomic, recorded action. Resolves to its result. */
  act(name, input = null, opts = {}) { return this.exclusive(() => this.perform(name, input, opts)); }

  async perform(name, input, { actor = 'app', session = null, ts = this.clock(), note = null, pins } = {}) {
    const fn = this.handlers[name];
    if (!fn) throw new Error(`No handler named "${name}".`);
    const clean = load(dump(input));
    for (let tries = 0, asked = [], calm = new Set(), doomed = null; ; tries++) {
      try { await this.world.begin(tries > 2 ? calm : []); } catch (e) { await this.world.rollback().catch(() => {}); if (!e.again || tries > 40) throw e; continue; }
      if (await this.world.version() !== this.schemaVersion) { await this.world.rollback(); await this.look(); continue; }
      const { world } = this;
      let rec = null;
      try {
        await this.claimOutside();
        const id = await this.nextId();
        rec = new Recorder(world, { id, ts, actor });
        // If another program got in the way and this has to start over, nothing outside is asked twice.
        rec.memo = memoOf(asked);
        await world.prepare(rec, pins);
        let result = null, error = null;
        await world.step();
        try { result = load(dump((await fn(rec.ctx, clean)) ?? null)); await world.settle(rec); if (doomed) throw doomed; } catch (e) { error = e; }
        if (rec.again || error?.again) throw rec.again ?? error;
        if (error) { await world.undo(); rec.net.clear(); rec.effects = []; rec.pins = rec.pins.$now ? { $now: rec.pins.$now } : {}; } else await world.keep();
        await this.append({ id, rev: 0, pos: id, ts, actor, session, name, input: clean, code: codeOf(name, fn), state: error ? 'failed' : 'ok', error: error?.message ?? null, result, rec, note: note ?? rec.said });
        for (const e of rec.effects) await this.db('INSERT INTO _retcon_effects(id,action,kind,want) VALUES(?,?,?,?)', [e.id, id, e.kind, dump(e.payload)]);
        try { await world.commit(); } catch (e) {
          // Some checks wait for the very end. An action that does not pass them failed like any other, and is written down as such.
          if (e.again || error) throw e;
          doomed = Object.assign(e, { late: true });
          throw e;
        }
        if (error) throw Object.assign(error, { action: id });
        this.last = id;
        return result;
      } catch (e) {
        if (e.action !== undefined) throw e;
        await world.rollback();
        if ((!e.again && !e.late) || tries > 40) throw e;
        asked = rec?.ops ?? asked;
        for (const t of rec?.reads.names() ?? []) calm.add(t);
        await pause(tries);
      }
    }
  }

  async nextId() { return Math.floor(Math.max(...(await this.db('SELECT coalesce(max(id),0), coalesce(max(pos),0) FROM _retcon_log'))[0], this.top ?? 0)) + 1; }

  async append(...list) {
    await this.db(`INSERT INTO _retcon_log(id,rev,pos,ts,actor,session,name,input,code,state,error,result,tables,ops,changes,pins,effects,note)
      VALUES${list.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
    list.flatMap(({ rec, ...a }) => [a.id, a.rev, a.pos, a.ts, a.actor, a.session, a.name, dump(a.input), a.code, a.state, a.error, dump(short(a.result, a.input?.sql)),
      dump(rec.reads.save()), dump(rec.saved ?? rec.ops), dump(rec.changes), dump(rec.pins), dump(rec.effects), a.note]));
  }

  /** Rows changed by something that is not Retcon (a person in a SQL console, another service) become one "@outside" action. */
  async claimOutside() {
    const tables = await this.world.unclaimed();
    if (!tables.length) return false;
    const others = await this.world.others(tables);
    for (const { net, moves } of others) {
      // Somebody gave a row another key. Remember which one it was.
      const first = new Map();
      for (const [t, from, to] of moves) { first.set(t + '\0' + to, first.get(t + '\0' + from) ?? from); first.delete(t + '\0' + from); }
      for (const [to, from] of first) { const b = net.get(to), a = net.get(b?.[0] + '\0' + from); if (a?.[2] && !a[3] && b && !b[2] && b[3]) b[4] = from; }
    }
    await this.writeOutside(...others.map(({ net, at, who }) => [net, this.clock === Date.now ? at : this.clock(), who]));
    return true;
  }
  async writeOutside(...list) {
    let id = await this.nextId();
    await this.append(...list.map(([net, ts, who]) => {
      const reads = new Reads();
      reads.changes(this.world, net.values());
      const rec = { reads, ops: [], changes: [...net.values()], pins: {}, effects: [] };
      return { id, rev: 0, pos: id++, ts, actor: who || 'outside', session: null, name: '@outside', input: null, code: null, state: 'ok', error: null, result: null, rec, note: null };
    }));
  }

  /**
   * A conversation with an AI agent (or a person). Everything it has looked at so far counts as what its next decision was based on.
   */
  async session({ actor, session, id = session ?? crypto.randomUUID().slice(0, 8), task = null }) {
    const step = (name) => (input, opts) => {
      if (name !== '@effect' && this.raw.dialect !== 'postgres') complete(input);
      const ts = opts?.ts ?? this.clock();
      // A statement may say :now. The moment is written down with it, so it means the same thing on replay.
      if (this.raw.dialect !== 'postgres' && /:now\b/.test(input.sql ?? '')) { if (Array.isArray(input.params) && input.params.length) throw new Error('With :now in it, the other values need names as well: VALUES(:n, :now) with {"n": 5}.'); input = { ...input, params: { ...(Array.isArray(input.params) ? {} : input.params), now: new Date(ts).toISOString() } }; }
      return this.act(name, input, { actor, session: id, ...opts, ts });
    };
    if (task != null) await this.meta('task:' + id, task);
    const send = (kind, payload, opts = {}) => step('@effect')({ kind, payload, key: opts.key }, opts);
    return {
      id,
      look: (sql, params = [], opts) => step('@look')({ sql, params }, opts),
      do: (sql, params = [], opts) => step('@do')({ sql, params }, opts),
      send,
      effect: send,
    };
  }

  /** The timeline as it stands. */
  async history({ limit = 100, before = Infinity, actor, session, since, text } = {}) {
    const w = ['ended IS NULL'], p = [];
    if (before !== Infinity) { w.push('pos < ?'); p.push(before); }
    if (actor) { w.push('lower(actor) = lower(?)'); p.push(actor); }
    if (session) { w.push('session = ?'); p.push(session); }
    if (since) { w.push('ts >= ?'); p.push(since); }
    // Anywhere: what it was given, what it said, what it read, the rows it touched and the messages it sent.
    if (text) { w.push(`lower(coalesce(note,'') || ' ' || coalesce(input,'') || ' ' || changes || ' ' || ops || ' ' || effects || ' ' || actor) LIKE ? ESCAPE '!'`); p.push('%' + JSON.stringify(String(text).toLowerCase()).slice(1, -1).replace(/[!%_]/g, '!$&') + '%'); }
    return (await this.db(`SELECT id,rev,pos,ts,actor,session,name,input,state,error,note, CASE WHEN name='@outside' THEN changes END, rev > 0 AND input IS DISTINCT FROM (SELECT o.input FROM _retcon_log o WHERE o.id=l.id ORDER BY o.rev LIMIT 1) FROM _retcon_log l WHERE ${w.join(' AND ')} ORDER BY pos DESC LIMIT ?`, [...p, limit]))
      .map(([id, rev, pos, ts, actor, session, name, input, state, error, note, changes, amended]) => ({ id, rev, pos, ts, actor, session, name, input: load(input), state, error, note, ...(changes && { changes: load(changes) }), ...(amended && { amended: true }) })).reverse();
  }

  /** One action in full: what it was asked, what it saw, what it changed, what it sent. */
  async action(id, rev) {
    const { cols, rows } = await this.raw.own(`SELECT * FROM _retcon_log WHERE id=? AND ${rev == null ? 'ended IS NULL' : 'rev=?'}`, rev == null ? [id] : [id, rev]);
    return rows.length ? unpack(cols, rows[0]) : null;
  }

  /** Every version of an action, oldest first. `rev` is the repair that made it. */
  async versions(id) { const out = []; for (const [rev] of await this.db('SELECT rev FROM _retcon_log WHERE id=? ORDER BY rev', [id])) out.push(await this.action(id, rev)); return out; }

  /** Every action that shaped one row, oldest first. */
  async why(table, key) {
    // ponytail: scans the log. Add a (table, key, action) index if this gets slow on long histories.
    const named = ([id, c]) => { const [, , before, after] = load(c); return { action: id, before: this.world.named(table, before), after: this.world.named(table, after) }; };
    const now = (await this.db(this.raw.World.WHY, [table, String(key)])).map(named);
    const gone = new Set((await this.db("SELECT id FROM _retcon_log WHERE ended IS NULL AND state='removed'")).map(([id]) => id)), past = new Map();
    if (gone.size) for (const r of (await this.db(this.raw.World.WHY.replace('l.ended IS NULL', 'l.ended IS NOT NULL'), [table, String(key)])).map(named)) if (gone.has(r.action)) past.set(r.action, { ...r, removed: true });
    return [...now, ...past.values()].sort((a, b) => a.action - b.action);
  }

  /** Work out what the world would be if history were different. Changes nothing. See README for the shape of `change`. */
  plan({ remove, restore, ...change }, opts) {
    if (remove != null) change.remove = [remove].flat();
    if (restore != null) change.restore = [restore].flat();
    return this.exclusive(async () => {
      // Naming only what was wrong is enough here as well: { amend: { 1: { capacity: 12 } } }.
      const amend = change.amend && { ...change.amend };
      for (const [id, say] of Object.entries(amend ?? {})) {
        const a = await this.action(id);
        if (a && a.name !== '@outside' && say && typeof say === 'object' && !['sql', 'params', 'steps', 'payload'].some((k) => a.name[0] === '@' && k in say)) amend[id] = await this.correct(id, say);
      }
      return plan(this, amend ? { ...change, amend } : change, opts);
    });
  }

  async settleIn() {
    if (await this.world.version() !== this.schemaVersion) await this.look();
    await this.world.begin();
    try { await this.claimOutside(); await this.world.commit(); } catch (e) { await this.world.rollback(); throw e; }
  }

  /** Write down what other programs have done since Retcon was last asked anything. */
  catchUp() { return this.exclusive(() => this.settleIn()); }

  /** Decisions a repair could not make by itself. Each says what the agent knew then and what it would know now. */
  async held() {
    const out = await this.waiting(), given = new Map();
    // An earlier decision may have been answered since, with something else.
    for (const id of new Set(out.flatMap((h) => h.brief?.seen.map((s) => s.id) ?? []))) given.set(id, load((await this.db('SELECT input FROM _retcon_log WHERE id=? AND ended IS NULL', [id]))[0]?.[0] ?? 'null'));
    const alone = await this.programs();
    for (const h of out) for (const s of h.brief?.seen ?? []) s.did = (s.part == null ? given.get(s.id) : given.get(s.id)?.steps?.[s.part]) ?? s.did;
    for (const h of out) if (h.brief?.decision.step === 'effect') h.brief.sent = (await this.effectRows(`action=${Number(h.id)} AND sent IS NOT NULL`)).length > 0;
    for (const h of out) if (h.brief && !alone.includes(h.actor)) h.brief = await recall((...x) => this.db(...x), h.brief, h.pos);
    return out.map(({ pos, ...h }) => h);
  }
  async waiting() {
    return (await this.db('SELECT id, actor, held, pos FROM _retcon_log WHERE ended IS NULL AND held IS NOT NULL ORDER BY pos')).map(([id, actor, held, pos]) => ({ id, actor, pos, ...load(held) }));
  }

  /** Names of ordinary programs, whose transactions have nothing to do with each other. */
  async programs() { return JSON.parse(await this.meta('programs') ?? '[]'); }

  /** Say that these are ordinary programs. Questions that only came up because of an earlier transaction in the same conversation are closed. Returns how many. */
  async standAlone(names) {
    const all = [...new Set([...await this.programs(), ...names])];
    await this.meta('programs', JSON.stringify(all));
    let n = 0;
    for (const h of await this.waiting()) if (all.includes(h.actor) && h.brief && !h.brief.seen.some((s) => s.id === h.id && 'sawBefore' in s)) { await this.db('UPDATE _retcon_log SET held=NULL WHERE id=? AND ended IS NULL', [h.id]); n++; }
    return n;
  }

  /** The values in what an action was given that have a name: [{ name, value }], and for a change by another program also the row, `at`. */
  async named(id) {
    const now = await this.action(id), cols = columnsOf(this.world);
    if (!now) return [];
    return now.name === '@outside' ? outsideFields({ ...(await this.action(id, 0)), input: now.input }, cols) : fields(now.name, now.input, cols).map(({ name, value, row }) => ({ name, value, ...(row && { row }) }));
  }

  /** The full new input for an action, from a few corrected values: `{ species: 'merlin' }`. See fields.js. */
  async correct(id, say) {
    const now = await this.action(id);
    if (!now) throw new Error(`There is no action ${id}.`);
    return corrected(now.name === '@outside' ? { ...(await this.action(id, 0)), input: now.input } : now, say, columnsOf(this.world));
  }

  /** Answer a held decision: `{ verdict: 'keep' }`, `{ verdict: 'drop' }` or `{ verdict: 'replace', input }`. With `preview` it only resolves to the plan. */
  async decide(id, { verdict, input, also = [], reason = null, by = null, preview = false } = {}) {
    const open = (await this.waiting()).find((h) => h.id === Number(id));
    if (!open) throw new Error(`Action ${id} is not waiting for a decision.`);
    const extra = more(also);
    if (verdict === 'keep') {
      if (preview) return null;
      await this.db('UPDATE _retcon_log SET held=NULL WHERE id=? AND ended IS NULL', [Number(id)]);
      await this.meta('kept:' + Number(id), dump({ input: (await this.action(id)).input, knew: differing(open.brief) }));
      if (!also.length) return null;
    }
    if (!['keep', 'drop', 'replace'].includes(verdict)) throw new Error('Answer keep, drop or replace.');
    if (verdict === 'replace') {
      if (input == null) throw new Error('A replacement needs an input.');
      const { name } = await this.action(id);
      if (name[0] === '@') input = await this.correct(id, input);
      if (name === '@effect') needMessage(input); else if (name !== '@tx' && name !== '@outside' && name[0] === '@') needSql(input);
    }
    // Somebody nobody told then, for example. It goes right after this one, by the same agent.
    const me = also.length && await this.action(id), insert = extra.map((x) => ({ ...x, after: Number(id), actor: me.actor, session: me.session, own: true }));
    for (let tries = 0; ; tries++) {
      const plan = await this.plan({ ...(verdict === 'drop' ? { remove: [id] } : verdict === 'replace' && { amend: { [id]: input } }), ...(insert.length && { insert }) }, { answer: true });
      if (preview) return { plan };
      // Several agents may be answering at once.
      try { return Object.assign(await plan.apply({ by, reason }), { plan }); } catch (e) { await plan.discard(); if (!e.stale || tries > 20) throw e; }
    }
  }

  async revisions() {
    return (await this.db('SELECT rev,ts,by,reason,change,stats,entries FROM _retcon_revisions ORDER BY rev'))
      .map(([rev, ts, by, reason, change, stats, entries]) => ({ rev, ts, by, reason, change: load(change), stats: load(stats), entries: load(entries) }));
  }

  /** What is left to do, in numbers. */
  async status() {
    const n = async (sql) => (await this.db('SELECT count(*) FROM ' + sql))[0][0];
    return { open: await n('_retcon_log WHERE ended IS NULL AND held IS NOT NULL'), ...(([rows, all]) => ({ correct: all - rows, done: rows }))(await this.amends().then((l) => [l.filter((x) => x.row).length, l.length])), waiting: (await this.outbox()).length, onHold: (await this.onHold()).length, sent: await n('_retcon_effects WHERE sent IS NOT NULL') };
  }

  /** Effects waiting for a first delivery. */
  outbox() { return this.effectRows(`${WAITING} AND NOT ${ASKED}`); }

  /** And those that go nowhere before somebody has answered the question about them. */
  onHold() { return this.effectRows(`${WAITING} AND ${ASKED}`); }

  /** Where the outside world got something other than what history now says it should have. */
  async amends() {
    return (await this.effectRows("(sent IS NOT NULL AND coalesce(want,'null') != coalesce(squared,sent)) OR (held = 1 AND sent IS NULL AND want IS NOT NULL)"))
      .map((e) => ({ ...e, type: e.want == null ? 'retract' : e.sent == null ? 'send' : e.squared === null ? 'again' : 'correct' })).concat(await this.deeds());
  }

  /**
   * Tables whose rows say what was done in the world: a dose given, a walk taken. History can say afterwards what should have been
   * done, but it was done all the same. Give names to add them, or to take them off again with `not`.
   */
  async happened(names = [], { not = false } = {}) {
    const list = new Set(JSON.parse(await this.meta('happened') ?? '[]'));
    for (const n of names) { const t = this.world.find(n)?.name; if (!t) throw new Error(`There is no table "${n}" here that Retcon watches.`); if (not) list.delete(t); else list.add(t); }
    if (names.length) await this.meta('happened', JSON.stringify([...list]));
    return [...list];
  }

  /** What was really done, as it was written down at the time, where history now says something else. Same shape as a message. */
  async deeds(names = null) {
    const tables = new Set(names ?? await this.happened()), out = [];
    if (!tables.size) return out;
    // What one action made of a row: all of a new one, and of an older one only what it changed.
    const did = (changes) => new Map(changes.filter(([t]) => tables.has(t)).map(([t, key, before, after]) => {
      const now = this.world.named(t, after), was = this.world.named(t, before);
      return [`${t}:${key}`, { t, key, row: !now ? { deleted: true } : !was ? now : Object.fromEntries(Object.entries(now).filter(([c, v]) => dump(v) !== dump(was[c]))) }];
    }));
    for (const [action, changes] of await this.db('SELECT id, changes FROM _retcon_log WHERE ended IS NULL AND rev > 0 ORDER BY pos')) {
      const then = did(load((await this.db('SELECT changes FROM _retcon_log WHERE id=? AND rev=0', [action]))[0]?.[0] ?? '[]')), now = did(load(changes));
      for (const k of new Set([...then.keys(), ...now.keys()])) {
        const sent = then.get(k)?.row ?? null, want = now.get(k)?.row ?? null, id = `row:${action}:${k}`, { t, key } = then.get(k) ?? now.get(k);
        if (dump(sent) === dump(want) || await this.meta('done:' + id) === dump(want)) continue;
        out.push({ id, action, kind: t, row: key, want, sent, note: null, type: !want ? 'retract' : !sent ? 'send' : 'correct' });
      }
    }
    return out;
  }

  async effectRows(where) {
    return (await this.db(`SELECT id,action,kind,want,sent,note,squared FROM _retcon_effects WHERE ${where} ORDER BY action, rowid`))
      .map(([id, action, kind, want, sent, note, squared]) => ({ id, action, kind, want: load(want), sent: load(sent), note, ...(squared != null && { squared: load(squared) }) }));
  }

  /** Deliver waiting effects with your own senders: `{ email: async (payload, id) => ... }`. `id` is a stable idempotency key. */
  async dispatch(senders) {
    let n = 0;
    for (const e of await this.outbox()) {
      if (!senders[e.kind]) continue;
      await senders[e.kind](e.want, e.id);
      await this.db('UPDATE _retcon_effects SET sent=?, held=0 WHERE id=?', [dump(e.want), e.id]);
      n++;
    }
    return n;
  }

  /** Mark an effect as matching the outside world again: delivered, refunded, apologised for. */
  async settle(id, note = null) {
    if (id.startsWith('row:')) { const d = (await this.deeds()).find((x) => x.id === id); if (d) await this.meta('done:' + id, dump(d.want)); return; }
    await this.db("UPDATE _retcon_effects SET squared=coalesce(want,'null'), sent=coalesce(sent,want), held=0, note=coalesce(?,note) WHERE id=?", [note, id]);
  }

  /** Settled history can be long. This is how much of it there is. */
  async size() { return (await this.db('SELECT count(*) FROM _retcon_log WHERE ended IS NULL'))[0][0]; }

  codeOf(name, fn) { return codeOf(name, fn); }

  /**
   * Delete what was written down about actions from before a moment, and with it the chance to repair them. Whatever is still open
   * stays, with everything after it. Resolves to how many would go and how many stay, and with `apply` they are gone.
   */
  shorten({ before, apply = false }) {
    return this.exclusive(async () => {
      await this.settleIn();
      const { world } = this;
      await world.begin();
      try {
        const one = async (sql, p) => (await this.db(sql, p))[0][0], LOG = '_retcon_log WHERE ended IS NULL';
        const last = await one(`SELECT max(pos) FROM ${LOG}`), wanted = Math.min(await one(`SELECT min(pos) FROM ${LOG} AND ts >= ?`, [before]) ?? Infinity, last ?? 0);
        // A question needs what the agent saw, and a message its own action.
        const open = new Set([...await this.outbox(), ...await this.onHold(), ...await this.amends()].map((e) => e.action));
        for (const h of await this.waiting()) for (const x of [h.id, ...(h.brief?.seen ?? []).map((s) => s.id)]) open.add(x);
        let from = wanted;
        for (const id of open) from = Math.min(from, await one(`SELECT max(pos) FROM ${LOG} AND id=?`, [id]) ?? from);
        // What was taken out can still be put back, and is then asked about again if its conversation went differently.
        for (let was = null; was !== from;) {
          was = from;
          from = Math.min(from, await one(`SELECT min(l.pos) FROM _retcon_log l JOIN _retcon_log r ON r.session = l.session AND r.pos > l.pos WHERE l.ended IS NULL AND l.rev > 0 AND r.ended IS NULL AND r.state = 'removed' AND r.pos >= ?`, [from]) ?? from);
        }
        const old = `SELECT id FROM ${LOG} AND pos < ?`, gone = await one(`SELECT count(*) FROM (${old}) x`, [from]), done = { gone, stay: await this.size() - gone, waits: from < wanted };
        if (!apply || !gone) { await world.rollback(); return done; }
        await this.meta('ended', 'history was shortened');
        await this.meta('floor', Math.max(Number(await this.meta('floor')), await one(`SELECT max(pos) FROM ${LOG} AND pos < ?`, [from])));
        // A repair that also touched what goes away now can no longer be taken back, nor can any before it.
        await this.meta('settled', Math.max(Number(await this.meta('settled') ?? 0), await one(`SELECT max(rev) FROM _retcon_log WHERE id IN (${old})`, [from])));
        await this.db(`DELETE FROM _retcon_effects WHERE action IN (${old})`, [from]);
        for (const [id] of await this.db(old, [from])) await this.db('DELETE FROM _retcon_meta WHERE key=?', ['kept:' + id]);
        await this.db(`DELETE FROM _retcon_log WHERE id IN (${old})`, [from]);
        await this.db("DELETE FROM _retcon_meta WHERE key LIKE 'task:%' AND NOT EXISTS (SELECT 1 FROM _retcon_log WHERE 'task:' || session = key)");
        await world.commit();
        return done;
      } catch (e) { await world.rollback(); throw e; }
    });
  }

  /** Stop watching, and delete everything that was written down. The app's own tables are left as they are. */
  forget() { return this.exclusive(() => this.world.forget()); }

  async close() { await this.raw.close(); }
}

// Retcon's own steps (@look, @do, @effect) mean the same thing in every version, so upgrading must not look like new code.
/** SQLite takes a value that is missing for NULL. Hardly anybody means that. */
function complete({ sql, params = [] }) {
  const w = words(String(sql ?? '')), all = Array.isArray(params);
  let top = 0;
  for (const [i, x] of w.entries()) {
    const next = w[i + 1], tight = next?.at === x.end ? next.t : '';
    if (x.t === '?') { top = /^\d+$/.test(tight) ? Math.max(top, Number(tight)) : top + 1; continue; }
    if (!/^[:@$]$/.test(x.t) || !/^[A-Za-z_]\w*$/.test(tight) || (x.t === ':' && (w[i - 1]?.t === ':' || tight === 'now'))) continue;
    if (all || !(tight in params || x.t + tight in params)) throw new Error(`There is no value for ${x.t}${tight}. Give params like {"${tight}": …}.`);
  }
  if (all && params.length < top) throw new Error(`This needs ${top} value${top === 1 ? '' : 's'} for its ?, and got ${params.length}. Give them in params, as a list.`);
}

const WAITING = 'want IS NOT NULL AND sent IS NULL AND held = 0', ASKED = 'action IN (SELECT id FROM _retcon_log WHERE ended IS NULL AND held IS NOT NULL)';
export const codeOf = (name, fn) => (name[0] === '@' ? name : hash(String(fn)).toString(36));

const JSONS = new Set(['input', 'result', 'tables', 'ops', 'changes', 'pins', 'effects']);
export const unpack = (cols, row) => Object.fromEntries(cols.map((c, i) => [c, JSONS.has(c) ? load(row[i]) : row[i]]));
