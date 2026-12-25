import { dump, hash } from './codec.js';
import { onlyOne } from './sql.js';

const q = (n) => '"' + String(n).replaceAll('"', '""') + '"';
const DATES = 'datetime|date|time|julianday|unixepoch|strftime|timediff';
const CLOCK = new RegExp(`\\bcurrent_(timestamp|date|time)\\b|\\b(${DATES})\\s*\\([^)]*'now'|\\brandom(blob)?\\s*\\(|\\b(${DATES})\\s*\\(\\s*\\)|\\bstrftime\\s*\\(\\s*'[^']*'\\s*\\)`, 'i');

/**
 * A SQLite database that knows, for every statement, which tables it touches and which rows it changed.
 * Rows are "images": arrays of values in column order. A change is [table, key, before, after].
 */
export class World {
  constructor(raw) {
    this.raw = raw;
    this.tables = new Map();
    this.touched = new Map();
  }

  async loadSchema() {
    const { raw } = this;
    raw.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON');
    this.unclaimedSql = null;
    raw.fresh();
    this.tables.clear();
    this.touched.clear();
    this.roots = new Map();
    const master = raw.all('SELECT type, name, tbl_name, rootpage, sql FROM sqlite_schema').rows;
    for (const [type, name, tbl, root, sql] of master) {
      if (root) this.roots.set(root, tbl);
      if (type !== 'table' || name.startsWith('_retcon_') || name.startsWith('sqlite_')) continue;
      if (/^\s*create\s+virtual/i.test(sql)) continue;
      const info = raw.all(`PRAGMA table_xinfo(${q(name)})`).rows.filter((c) => c[6] === 0);
      const cols = info.map((c) => c[1]);
      const pk = info.filter((c) => c[5]).sort((a, b) => a[5] - b[5]);
      const withoutRowid = /without\s+rowid[\s,a-z]*$/i.test(sql);
      const alias = pk.length === 1 && /^integer$/i.test(pk[0][2]) && !withoutRowid ? pk[0][1] : null;
      // With no primary key the hidden rowid is the row's identity, so it travels as an extra column.
      const images = pk.length ? cols : ['rowid', ...cols];
      this.tables.set(name, {
        name, cols: images, sql, types: [...(pk.length ? [] : ['rowid']), ...info.map((c) => c[2])],
        // For columns added later: [may it be empty, its default].
        fills: [...(pk.length ? [] : [null]), ...info.map((c) => [!c[3], c[4]])],
        key: pk.length ? pk.map((c) => cols.indexOf(c[1])) : [0],
        auto: alias ?? (pk.length ? null : 'rowid'),
        // Rows have an unseen place in the table, and a SELECT without ORDER BY gives them back in that order.
        placed: pk.length > 0 && !alias && !withoutRowid,
        plain: () => true,
        // What must be unique, as column places. null: a partial or computed index, which could depend on anything.
        unique: [...(pk.length ? [pk.map((c) => images.indexOf(c[1]))] : []), ...raw.all(`PRAGMA index_list(${q(name)})`).rows.filter((i) => i[2] && i[3] !== 'pk').map((i) => {
          const at = raw.all(`PRAGMA index_info(${q(i[1])})`).rows.map((c) => (c[2] == null ? -1 : images.indexOf(c[2])));
          return i[4] || at.includes(-1) ? null : at;
        })],
        sequence: /\bautoincrement\b/i.test(sql),
      });
    }
    this.links = [...this.tables.values()].flatMap((t) => {
      const by = Map.groupBy(raw.all(`PRAGMA foreign_key_list(${q(t.name)})`).rows, (r) => r[0]);
      return [...by.values()].map((rows) => { const p = this.find(rows[0][2]); return p && { child: t.name, parent: p.name, from: rows.map((r) => r[3]), to: rows.map((r, i) => r[4] ?? p.cols[p.key[i]]) }; }).filter(Boolean);
    });
    this.triggers = master.filter(([type, name]) => type === 'trigger' && !name.startsWith('_retcon_')).map(([, name, tbl, , sql]) => ({ name, sql, on: tbl.toLowerCase() }));
    for (const t of [...this.triggers, ...this.tables.values()]) {
      const m = CLOCK.exec(t.sql);
      if (m) throw new Error(`${t.name} uses ${m[0]}, which gives a different answer on replay. Set the value from ctx.now() instead.`);
    }
  }

  /** Permanent triggers write every row change to a shadow table, including changes made by programs that never heard of Retcon. */
  async installCapture() {
    for (const [name] of this.raw.all(`SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '\\_retcon\\_c\\_%' ESCAPE '\\'`).rows) this.raw.exec(`DROP TABLE ${q(name)}`);
    for (const t of this.tables.values()) {
      const shadow = q('_retcon_c_' + t.name);
      const o = t.cols.map((_, i) => 'o' + i), n = t.cols.map((_, i) => 'n' + i);
      const side = (s) => t.cols.map((c) => `${s}.${q(c)}`).join(',');
      const trig = (ev) => q(`_retcon_${ev}_${t.name}`);
      this.raw.exec(`
        CREATE TABLE IF NOT EXISTS ${shadow}(seq INTEGER PRIMARY KEY, op TEXT, ${[...o, ...n].join(',')});
        DROP TRIGGER IF EXISTS ${trig('i')}; DROP TRIGGER IF EXISTS ${trig('u')}; DROP TRIGGER IF EXISTS ${trig('d')};
        CREATE TRIGGER ${trig('i')} AFTER INSERT ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${n.join(',')}) VALUES('i',${side('NEW')}); END;
        CREATE TRIGGER ${trig('u')} AFTER UPDATE ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${[...o, ...n].join(',')}) VALUES('u',${side('OLD')},${side('NEW')}); END;
        CREATE TRIGGER ${trig('d')} AFTER DELETE ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${o.join(',')}) VALUES('d',${side('OLD')}); END;`);
    }
    await this.loadSchema();
  }

  /** Take the triggers off for a moment, because SQLite refuses some schema changes while they are there. */
  async uninstall() { for (const t of this.tables.keys()) for (const ev of 'iud') this.raw.exec(`DROP TRIGGER IF EXISTS ${q(`_retcon_${ev}_${t}`)}`); }

  async forget() {
    await this.uninstall();
    for (const [name] of this.raw.all("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '\\_retcon\\_%' ESCAPE '\\'").rows) this.raw.exec(`DROP TABLE ${q(name)}`);
  }

  find(name) { const n = name.toLowerCase().replace(/^main\./, ''); return [...this.tables.values()].find((t) => t.name.toLowerCase() === n); }

  /** What old rows and old statements depend on: columns in order, and code that runs by itself. */
  async shape() {
    const code = this.raw.all("SELECT type, tbl_name, sql FROM sqlite_schema WHERE type IN ('trigger','view') AND name NOT LIKE '\\_retcon\\_%' ESCAPE '\\'").rows;
    return { tables: Object.fromEntries([...this.tables.values()].map((t) => [t.name, { cols: t.cols, types: t.types, key: t.key }])), code };
  }
  /** Is every change to these tables still being caught? Rebuilding a table loses its triggers. */
  async capturing(names) { return names.every((n) => 'iud'.split('').every((ev) => this.raw.all('SELECT 1 FROM sqlite_schema WHERE type=\'trigger\' AND name=? AND tbl_name=?', [`_retcon_${ev}_${n}`, n]).rows.length)); }
  /** The value an added column has in rows from before it was added. Undefined if there is no single one. */
  async fill(t, i) { const [free, d] = t.fills[i]; return d == null ? (free ? null : undefined) : this.raw.all(`SELECT ${d}`).rows[0][0]; }
  /** Rows of a table where some of these columns hold something else than their fill. */
  async filled(t, from, fills) { return this.raw.all(`SELECT ${t.cols.map(q).join(',')} FROM ${q(t.name)} WHERE ${fills.map((_, k) => `${q(t.cols[from + k])} IS NOT ?`).join(' OR ')}`, fills).rows; }

  async fingerprint() { return String(hash(dump([...this.tables.values()].map((t) => t.sql)))); }
  async version() { return this.raw.all('PRAGMA schema_version').rows[0][0]; }

  async begin() { this.raw.exec('BEGIN IMMEDIATE'); }
  async commit() { this.raw.exec('COMMIT'); }
  async rollback() { this.raw.exec('ROLLBACK'); }
  async step() { this.raw.exec('SAVEPOINT step'); }
  async keep() { this.raw.exec('RELEASE step'); }
  async undo() { this.raw.exec('ROLLBACK TO step; RELEASE step'); }

  /** Which tables a statement can read or write, from SQLite's own compiled program. Covers views, triggers and cascades. */
  async inspect(sql) {
    let hit = this.touched.get(sql);
    if (hit) return hit;
    onlyOne(sql);
    const clock = CLOCK.exec(sql);
    if (clock) throw new Error(`${clock[0]} gives a different answer on replay. Pass ctx.now() or ctx.random() as a parameter instead.`);
    const reads = new Set(), writes = new Set();
    for (const [, op, p1, p2, p3] of this.raw.all('EXPLAIN ' + sql).rows) {
      if (op === 'VOpen') throw new Error('Virtual tables are not supported inside an action.');
      const root = op === 'Clear' ? p1 : /^(OpenRead|ReopenIdx|OpenWrite)$/.test(op) ? p2 : null;
      if (root == null || (op !== 'Clear' && p3 !== 0)) continue;
      const t = this.roots.get(root);
      if (!t || t.startsWith('_retcon_') || t.startsWith('sqlite_')) continue;
      (op === 'OpenWrite' || op === 'Clear' ? writes : reads).add(t);
    }
    // A trigger can do anything, so a statement that fires one is taken to depend on all of every table it reaches.
    hit = { tables: [...new Set([...reads, ...writes])], writes: [...writes], deep: this.triggers.some((t) => [...writes].some((w) => w.toLowerCase() === t.on)) };
    if (this.touched.size > 5000) this.touched.clear();
    this.touched.set(sql, hit);
    return hit;
  }

  keyOf(t, img) { return t.key.length === 1 && typeof img[t.key[0]] !== 'object' ? String(img[t.key[0]]) : dump(t.key.map((i) => img[i])); }

  /** Collect and clear captured changes, reduced to one [table, key, before, after] per row. `inserted` keeps raw insert order. */
  async drain(tables, net = new Map(), inserted = null) {
    for (const name of tables) {
      const t = this.tables.get(name), shadow = q('_retcon_c_' + name);
      const { rows } = this.raw.all(`SELECT * FROM ${shadow} ORDER BY seq`);
      if (!rows.length) continue;
      const w = (rows[0].length - 2) / 2; // narrower than the table right after a column was added
      this.raw.all(`DELETE FROM ${shadow}`);
      const put = (img, before, after) => {
        const key = this.keyOf(t, img), id = name + '\0' + key, prev = net.get(id);
        net.set(id, prev ? [name, key, prev[2], after] : [name, key, before, after]);
      };
      for (const r of rows) {
        const o = r.slice(2, 2 + w), n = r.slice(2 + w);
        if (r[1] === 'i') { put(n, null, n); inserted?.push([name, n]); }
        else if (r[1] === 'd') put(o, o, null);
        else if (this.keyOf(t, o) === this.keyOf(t, n)) put(o, o, n);
        else { put(o, o, null); put(n, null, n); }
      }
    }
    return net;
  }

  /** Tables that hold changes nobody has claimed yet. */
  async unclaimed() {
    this.unclaimedSql ??= [...this.tables.keys()].map((n) => `SELECT '${n.replaceAll("'", "''")}' WHERE EXISTS(SELECT 1 FROM ${q('_retcon_c_' + n)})`).join(' UNION ALL ');
    return this.unclaimedSql ? this.raw.all(this.unclaimedSql).rows.map((r) => r[0]) : [];
  }

  /** The highest id SQLite could have handed out so far. */
  top(name) {
    const t = this.tables.get(name);
    const m = this.raw.all(`SELECT max(${q(t.auto)}) FROM ${q(name)}`).rows[0][0] ?? 0;
    if (!t.sequence) return m;
    return Math.max(m, this.raw.all('SELECT seq FROM sqlite_sequence WHERE name=?', [name]).rows[0]?.[0] ?? 0);
  }

  has(name, id) { return this.raw.all(`SELECT 1 FROM ${q(name)} WHERE ${q(this.tables.get(name).auto)}=?`, [id]).rows.length > 0; }

  move(name, from, to) {
    const a = q(this.tables.get(name).auto);
    this.raw.all(`UPDATE ${q(name)} SET ${a}=? WHERE ${a}=?`, [to, from]);
  }

  async prepare() { /* ids are pinned statement by statement, and the clock is refused */ }

  async read(sql, params) { return this.raw.all(sql, params); }

  /** Run a statement that writes. Returns what it reported and which rows it changed. */
  async run(sql, params, rec, { info }) {
    const { raw } = this, { writes } = info;
    const inserts = /\b(insert|replace)\b/i.test(sql) || this.triggers.length;
    const tops = new Map((inserts ? writes.filter((t) => this.tables.get(t).auto) : []).map((t) => [t, this.top(t)]));
    const { cols, rows } = raw.all(sql, params);
    const n = raw.all('SELECT changes()').rows[0][0];
    const inserted = [], net = await this.drain(writes, new Map(), inserted);
    const moved = this.pin(rec, tops, inserted);
    if (moved.size) await this.drain(writes, net);
    const r = { n };
    const target = /\binto\s+["'`[]?([\w ]+?)["'`\]]?\s*(\(|values|select|default|as\b|with\b)/i.exec(sql)?.[1];
    const mine = inserted.filter(([t]) => t.toLowerCase() === target?.toLowerCase());
    if (mine.length) {
      const t = this.tables.get(mine[0][0]);
      if (t.auto) { const id = mine.at(-1)[1][t.key[0]]; r.id = moved.get(t.name + '\0' + id) ?? id; }
    }
    if (cols.length) {
      const at = mine.length ? cols.findIndex((c) => c.toLowerCase() === this.tables.get(mine[0][0]).auto?.toLowerCase()) : -1;
      r.c = cols;
      r.v = at < 0 ? rows : rows.map((row) => row.with(at, moved.get(mine[0][0] + '\0' + row[at]) ?? row[at]));
    }
    return { r, net };
  }

  /**
   * SQLite hands out ids by counting, so removing one insert would renumber everything after it, and "order 57"
   * in a customer's inbox would point at someone else's order. The k-th automatic id an action was given is its to keep.
   */
  pin(rec, tops, inserted) {
    const moves = [];
    const next = new Map(tops);
    for (const [name, img] of inserted) {
      if (!tops.has(name)) continue;
      const t = this.tables.get(name), raw = img[t.key[0]];
      if (raw !== next.get(name) + 1) continue;
      next.set(name, raw);
      const list = (rec.pins[name] ??= []);
      let want = raw;
      if (rec.freshId) {
        want = rec.oldPins[name]?.[list.length];
        const taken = want == null || (want !== raw && this.has(name, want) && !inserted.some(([n, i]) => n === name && i[t.key[0]] === want));
        if (taken) want = rec.freshId(name);
      }
      list.push(want);
      if (want !== raw) moves.push([name, raw, want]);
    }
    // Through negative numbers first, so ids that trade places do not collide.
    for (const [name, raw] of moves) this.move(name, raw, -raw - 1);
    for (const [name, raw, want] of moves) this.move(name, -raw - 1, want);
    return new Map(moves.map(([name, raw, want]) => [name + '\0' + raw, want]));
  }

  /** Ids that never existed before start above everything SQLite has handed out. */
  async ids() {
    const at = new Map([...this.tables.values()].filter((t) => t.auto).map((t) => [t.name, this.top(t.name)]));
    return { fresh: (t) => { at.set(t, at.get(t) + 1); return at.get(t); }, save: () => new Map(at), back(was) { for (const [k, v] of was) at.set(k, v); } };
  }

  /** One transaction in which rows can be forced. Foreign keys can only be switched off outside it. */
  async rewrite(fn) {
    const { raw } = this;
    raw.exec('PRAGMA foreign_keys=OFF');
    try {
      raw.exec('BEGIN IMMEDIATE');
      try { await fn(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; }
    } finally { raw.exec('PRAGMA foreign_keys=ON'); }
  }

  /** Whoever holds a SQLite file's write lock is alone with it, so there is nobody to calm. */
  calming() { return ''; }

  /** Force each changed row to its "after" image, in a transaction of its own unless one is open. The app's triggers stay quiet, because the images already include what they did. */
  async force(changes, { open = false } = {}) {
    if (!changes.length) return;
    if (!open) return this.rewrite(() => this.force(changes, { open: true }));
    const { raw } = this;
    for (const t of this.triggers) raw.exec(`DROP TRIGGER ${q(t.name)}`);
    const names = new Set(changes.map(([name]) => name));
    // Delete first, then insert, so rows that swap unique values never collide.
    const place = new Map();
    for (const c of changes) {
      const [name, , before, after] = c, t = this.tables.get(name), img = after ?? before;
      if (t.placed && after) {
        const at = raw.all(t.at ??= `SELECT _rowid_ FROM ${q(name)} WHERE ${t.key.map((i) => `${q(t.cols[i])} IS ?`).join(' AND ')}`, t.key.map((i) => img[i])).rows[0];
        if (at) place.set(c, at[0]);
      }
      raw.all(t.del ??= `DELETE FROM ${q(name)} WHERE ${t.key.map((i) => `${q(t.cols[i])} IS ?`).join(' AND ')}`, t.key.map((i) => img[i]));
    }
    for (const c of [...changes].sort((a, b) => place.has(b) - place.has(a))) {
      const [name, , , img] = c;
      if (!img) continue;
      const t = this.tables.get(name), marks = t.cols.map(() => '?').join(',');
      if (place.has(c)) raw.all(t.put ??= `INSERT INTO ${q(name)}(_rowid_,${t.cols.map(q).join(',')}) VALUES(?,${marks})`, [place.get(c), ...img]);
      else raw.all(t.ins ??= `INSERT INTO ${q(name)}(${t.cols.map(q).join(',')}) VALUES(${marks})`, img);
    }
    for (const n of names) raw.all(`DELETE FROM ${q('_retcon_c_' + n)}`);
    for (const t of this.triggers) raw.exec(t.sql);
  }

  async brokenLinks() { return this.raw.all('PRAGMA foreign_key_check').rows.map(([table, rowid, parent]) => ({ table, rowid, parent })); }

  /** Everything in the app's tables, as text. Two worlds are the same when this is the same. */
  named(name, img) { const { cols } = this.tables.get(name); return img && Object.fromEntries(cols.map((c, i) => [c, img[i]])); }

  sameAnswer(sql, a, b, same) { return same(a, b); }

  async snapshot() {
    const out = {};
    for (const t of this.tables.values()) {
      out[t.name] = this.raw.all(`SELECT ${t.cols.map(q).join(',')} FROM ${q(t.name)} ORDER BY ${t.key.map((i) => q(t.cols[i])).join(',')}`).rows.map(dump);
    }
    return out;
  }
}
World.WHY = "SELECT l.id, c.value FROM _retcon_log l, json_each(l.changes) c WHERE l.ended IS NULL AND c.value->>0 = ? AND c.value->>1 = ? ORDER BY l.pos, l.rev";
World.LOG = `
CREATE TABLE IF NOT EXISTS _retcon_meta(key TEXT PRIMARY KEY, value) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS _retcon_log(
  id INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, ended INTEGER,
  pos REAL NOT NULL, ts INTEGER NOT NULL, actor TEXT, session TEXT, name TEXT NOT NULL, input TEXT, code TEXT,
  state TEXT NOT NULL, error TEXT, result TEXT,
  tables TEXT NOT NULL, ops TEXT NOT NULL, changes TEXT NOT NULL, pins TEXT NOT NULL, effects TEXT NOT NULL, note TEXT, held TEXT,
  PRIMARY KEY(id, rev));
CREATE INDEX IF NOT EXISTS _retcon_log_now ON _retcon_log(pos) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS _retcon_log_session ON _retcon_log(session) WHERE session IS NOT NULL;
CREATE TABLE IF NOT EXISTS _retcon_effects(
  id TEXT PRIMARY KEY, action INTEGER NOT NULL, kind TEXT NOT NULL, want TEXT, sent TEXT, held INTEGER NOT NULL DEFAULT 0, note TEXT);
CREATE TABLE IF NOT EXISTS _retcon_revisions(
  rev INTEGER PRIMARY KEY, ts INTEGER NOT NULL, by TEXT, reason TEXT, change TEXT NOT NULL, stats TEXT NOT NULL, entries TEXT NOT NULL);`;
