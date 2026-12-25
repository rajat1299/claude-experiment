import { Real, dump, hash, load } from './codec.js';
import { bare, insertParts, onlyOne, sameBag, words } from './sql.js';

/** The most rows one answer can have. It is all in memory for a moment, and everybody waits. */
const MOST = 1e6;
const q = (n) => '"' + String(n).replaceAll('"', '""') + '"';
const DATES = 'datetime|date|time|julianday|unixepoch|strftime|timediff';
const CLOCK = new RegExp(`\\bcurrent_(timestamp|date|time)\\b|\\b(${DATES})\\s*\\([^)]*'now'|\\brandom(blob)?\\s*\\(|\\b(${DATES})\\s*\\(\\s*\\)|\\bstrftime\\s*\\(\\s*'[^']*'\\s*\\)`, 'i');
const DATED = new RegExp(`\\b(${DATES})\\s*\\(`, 'i');
const COUNTS = /\b(total_)?changes\s*\(\s*\)/i;
const affinity = (type) => (/int/i.test(type) ? 'int' : /char|clob|text/i.test(type) ? 'text' : !type || /blob/i.test(type) ? 'any' : /real|floa|doub/i.test(type) ? 'real' : 'number');
const NAMES = /^(rowid|_rowid_|oid)$/i;

/** What an index is on, in its own words. */
function keysOf(sql) {
  if (!sql) return [];
  const w = words(sql), out = [];
  let depth = 0, from = 0;
  for (const x of w.slice(w.findIndex((y) => y.t === '('))) {
    if (x.t === '(' && !depth++) from = x.end;
    else if (x.t === ')' && !--depth) { out.push(sql.slice(from, x.at)); break; } else if (x.t === ',' && depth === 1) { out.push(sql.slice(from, x.at)); from = x.end; }
  }
  return out.map((x) => x.replace(/\s+(asc|desc)\s*$/i, ''));
}

/**
 * Where a row's changes began and ended. SQLite runs the newest trigger first, so when the app's triggers change the same
 * row again the changes can be written down in any order. But each starts from what another one left, except the first.
 */
function ends(list) {
  if (list.length === 1) return list[0];
  const left = new Map();
  for (const [from, to] of list) for (const [img, d] of [[from, 1], [to, -1]]) { const k = dump(img), x = left.get(k); if (x) x.n += d; else left.set(k, { img, n: d }); }
  const all = [...left.values()], first = all.find((x) => x.n > 0), last = all.find((x) => x.n < 0);
  return first && last ? [first.img, last.img] : [list[0][0], list[0][0]];
}

/** The rows an INSERT would add, as columns _r0, _r1, …, and with a list of ids for them written in if there is one. */
const source = ({ body }, own) => `(WITH _retcon_r(${own.join(',')}) AS (${body}) SELECT * FROM _retcon_r)`;
/** The same INSERT with the ids written in: a list with one id, or null, for each row. Or, to see which rows get in, numbers counting up from `base`. */
function withIds(parts, t, at, want, base = null) {
  const { head, cols, kind, tail } = parts;
  if (kind === 'default') return `${head}(${q(t.auto)}) VALUES(${want[0]}) ${tail}`;
  const names = (cols ?? t.cols.filter((c) => t.auto !== 'rowid' || c !== 'rowid')).map(q), own = names.map((_, i) => '_r' + i);
  const id = base != null ? `(${base}+row_number() OVER ())` : `json_extract('${JSON.stringify(want)}','$['||(row_number() OVER ()-1)||']')`;
  const values = at < 0 ? [id, ...own] : own.map((c, i) => (i === at ? `coalesce(${c},${id})` : c));
  return `${head}(${(at < 0 ? [q(t.auto), ...names] : names).join(',')}) SELECT ${values.join(',')} FROM ${source(parts, own)} WHERE 1 ${tail}`;
}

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
    raw.exec('PRAGMA foreign_keys=ON;');
    this.unclaimedSql = null;
    raw.fresh();
    this.tables.clear();
    this.touched.clear();
    this.roots = new Map();
    const master = raw.all('SELECT type, name, tbl_name, rootpage, sql FROM sqlite_schema').rows;
    // A search index keeps its own tables. Those are its business.
    const shadows = new Set(raw.all('PRAGMA table_list').rows.filter((r) => r[2] === 'shadow').map((r) => r[1]));
    this.unwatched = new Map();
    this.indexes = [];
    for (const [type, name, tbl, root, sql] of master) {
      if (root) this.roots.set(root, tbl);
      if (type !== 'table' || name.startsWith('_retcon_') || name.startsWith('sqlite_')) continue;
      if (shadows.has(name)) continue;
      if (/^\s*create\s+virtual/i.test(sql)) {
        const from = /\bfts[45]\b/i.test(sql) && /\bcontent\s*=\s*("[^"]+"|'[^']+'|\w+)/i.exec(sql)?.[1].replace(/^["']|["']$/g, '');
        if (from) this.indexes.push({ name, from: from.toLowerCase() }); else this.unwatched.set(name, 'it is a virtual table, which has no rows of its own that can be followed');
        continue;
      }
      const info = raw.all(`PRAGMA table_xinfo(${q(name)})`).rows.filter((c) => c[6] === 0);
      const cols = info.map((c) => c[1]);
      const pk = info.filter((c) => c[5]).sort((a, b) => a[5] - b[5]);
      const withoutRowid = /without\s+rowid[\s,a-z]*$/i.test(sql);
      const alias = pk.length === 1 && /^integer$/i.test(pk[0][2]) && !withoutRowid ? pk[0][1] : null;
      // With no primary key the hidden rowid is the row's identity, so it travels as an extra column.
      const images = pk.length ? cols : ['rowid', ...cols], types = [...(pk.length ? [] : ['integer']), ...info.map((c) => c[2])];
      const indexes = raw.all(`PRAGMA index_list(${q(name)})`).rows, own = indexes.find((i) => i[3] === 'pk');
      // Keys that the table itself takes for the same must be the same to us: Dana and DANA, if it does not mind case.
      const collations = own ? raw.all(`PRAGMA index_xinfo(${q(own[1])})`).rows.filter((c) => c[5]).map((c) => c[4]) : [];
      this.tables.set(name, {
        name, cols: images, sql, types, collations,
        // Columns where 9 and 9.0 are kept apart.
        loose: types.flatMap((x, i) => (affinity(x) === 'any' ? [i] : [])),
        texts: types.map((x) => affinity(x) === 'text'),
        // For columns added later: [may it be empty, its default].
        fills: [...(pk.length ? [] : [null]), ...info.map((c) => [!c[3], c[4]])],
        key: pk.length ? pk.map((c) => cols.indexOf(c[1])) : [0],
        auto: alias ?? (pk.length ? null : 'rowid'),
        // Rows have an unseen place in the table, and a SELECT without ORDER BY gives them back in that order.
        placed: pk.length > 0 && !alias && !withoutRowid,
        plain: () => true,
        // What must be unique, as column places. null: a partial or computed index, which could depend on anything.
        unique: [...(pk.length ? [pk.map((c) => images.indexOf(c[1]))] : []), ...indexes.filter((i) => i[2] && i !== own).map((i) => {
          const at = raw.all(`PRAGMA index_info(${q(i[1])})`).rows.map((c) => (c[2] == null ? -1 : images.indexOf(c[2])));
          return i[4] || at.includes(-1) ? null : at;
        })],
        sequence: /\bautoincrement\b/i.test(sql),
        clash: [...(pk.length ? [pk.map((c) => `${q(c[1])} = NEW.${q(c[1])}`)] : []), ...indexes.filter((i) => i[2] && i !== own).map((i) => {
          const exprs = keysOf(master.find(([type, n]) => type === 'index' && n === i[1])?.[4]);
          return raw.all(`PRAGMA index_xinfo(${q(i[1])})`).rows.filter((c) => c[5]).map(([k, , c, , coll]) => (c != null ? `${q(c)} = NEW.${q(c)}` : `(${exprs[k]}) = (SELECT ${exprs[k]} FROM (SELECT ${cols.map((x) => `NEW.${q(x)} AS ${q(x)}`).join(',')}))`) + ` COLLATE ${q(coll)}`);
        })].map((all) => `(${all.join(' AND ')})`),
      });
    }
    this.links = [...this.tables.values()].flatMap((t) => {
      const by = Map.groupBy(raw.all(`PRAGMA foreign_key_list(${q(t.name)})`).rows, (r) => r[0]);
      return [...by.values()].map((rows) => { const p = this.find(rows[0][2]); return p && { child: t.name, parent: p.name, from: rows.map((r) => r[3]), to: rows.map((r, i) => r[4] ?? p.cols[p.key[i]]) }; }).filter(Boolean);
    });
    this.triggers = master.filter(([type, name]) => type === 'trigger' && !name.startsWith('_retcon_')).map(([, name, tbl, , sql]) => ({ name, sql, on: tbl.toLowerCase() }));
    if (!raw.clocks) for (const t of [...this.triggers, ...this.tables.values()]) {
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
        CREATE TABLE IF NOT EXISTS ${shadow}(seq INTEGER PRIMARY KEY, op TEXT, at REAL DEFAULT (julianday('now')), ${[...o, ...n].join(',')});
        DROP TRIGGER IF EXISTS ${trig('p')}; DROP TRIGGER IF EXISTS ${trig('r')}; DROP TRIGGER IF EXISTS ${trig('i')}; DROP TRIGGER IF EXISTS ${trig('u')}; DROP TRIGGER IF EXISTS ${trig('d')};
        ${/* How a row can be in the way of another. INSERT OR REPLACE removes that one without telling any trigger, so it is written down just in case. */ t.clash.length ? `CREATE TRIGGER ${trig('p')} BEFORE INSERT ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${o.join(',')}) SELECT 'p',${t.cols.map(q).join(',')} FROM ${q(t.name)} WHERE ${t.clash.join(' OR ')}; END;` : ''}
        ${t.clash.length ? `CREATE TRIGGER ${trig('r')} BEFORE UPDATE ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${o.join(',')}) SELECT 'p',${t.cols.map(q).join(',')} FROM ${q(t.name)} WHERE (${t.clash.join(' OR ')}) AND NOT (${t.key.map((i) => `${q(t.cols[i])} IS OLD.${q(t.cols[i])}`).join(' AND ')}); END;` : ''}
        CREATE TRIGGER ${trig('i')} AFTER INSERT ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${n.join(',')}) VALUES('i',${side('NEW')}); END;
        CREATE TRIGGER ${trig('u')} AFTER UPDATE ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${[...o, ...n].join(',')}) VALUES('u',${side('OLD')},${side('NEW')}); END;
        CREATE TRIGGER ${trig('d')} AFTER DELETE ON ${q(t.name)} BEGIN INSERT INTO ${shadow}(op,${o.join(',')}) VALUES('d',${side('OLD')}); END;`);
    }
    await this.loadSchema();
  }

  /** Take the triggers off for a moment, because SQLite refuses some schema changes while they are there. */
  async uninstall() { for (const t of this.tables.keys()) for (const ev of 'priud') this.raw.exec(`DROP TRIGGER IF EXISTS ${q(`_retcon_${ev}_${t}`)}`); }

  /** SQLite has a lock of its own for this. */
  alone(fn) { return fn(); }

  async forget() {
    for (const kind of ['trigger', 'table']) for (const [name] of this.raw.all("SELECT name FROM sqlite_schema WHERE type=? AND name LIKE '\\_retcon\\_%' ESCAPE '\\'", [kind]).rows) this.raw.exec(`DROP ${kind} ${q(name)}`);
  }

  /** Rows as images. */
  grab(t, rest = '', params = []) {
    const w = t.cols.length, { rows } = this.raw.all(`SELECT ${[...t.cols.map(q), ...t.loose.map((i) => `typeof(${q(t.cols[i])})`)].join(',')} FROM ${q(t.name)} ${rest}`, params);
    return t.loose.length ? rows.map((row) => { t.loose.forEach((i, k) => { if (row[w + k] === 'real' && Number.isInteger(row[i])) row[i] = new Real(row[i]); }); return row.slice(0, w); }) : rows;
  }
  /** The row with the same key as this one, as it is now. */
  async row(name, img) { const t = this.tables.get(name); return this.grab(t, this.where(t, img), this.bind(t, img))[0] ?? null; }
  /** Rows without a full key can only be told apart by everything in them. */
  where(t, img) { const whole = t.key.some((i) => img[i] == null), at = (whole ? t.cols.map((_, i) => i) : t.key).map((i) => `${q(t.cols[i])} IS ?`).join(' AND '); return whole ? `WHERE rowid = (SELECT rowid FROM ${q(t.name)} WHERE ${at} LIMIT 1)` : `WHERE ${at}`; }
  bind(t, img) { return this.exact(t.key.some((i) => img[i] == null) ? img : t.key.map((i) => img[i])); }
  /** Whole numbers go in as whole numbers. */
  exact(img) { const { int } = this.raw; return img.map((v) => (v instanceof Real ? v.v : int && Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER ? int(v) : v)); }

  find(name) { const n = name.toLowerCase().replace(/^main\./, ''); return [...this.tables.values()].find((t) => t.name.toLowerCase() === n); }

  /** What old rows and old statements depend on: columns in order, and code that runs by itself. */
  async shape() {
    const code = this.raw.all("SELECT type, tbl_name, sql FROM sqlite_schema WHERE type IN ('trigger','view') AND name NOT LIKE '\\_retcon\\_%' ESCAPE '\\'").rows;
    return { tables: Object.fromEntries([...this.tables.values()].map((t) => [t.name, { cols: t.cols, types: t.types, key: t.key }])), code };
  }
  /** Is every change to these tables still being caught? Rebuilding a table loses its triggers. */
  async capturing(names) { return names.every((n) => (this.tables.get(n).clash.length ? 'priud' : 'iud').split('').every((ev) => this.raw.all('SELECT 1 FROM sqlite_schema WHERE type=\'trigger\' AND name=? AND tbl_name=?', [`_retcon_${ev}_${n}`, n]).rows.length)); }
  /** The value an added column has in rows from before it was added. Undefined if there is no single one. */
  async fill(t, i) { const [free, d] = t.fills[i];
    if (d == null) return free ? null : undefined;
    // Ask a table, because the type of the column has a say in it.
    this.raw.exec(`CREATE TEMP TABLE _retcon_fill(id INTEGER PRIMARY KEY, x ${t.types[i]} DEFAULT ${/^\w+$|^'|^-?[\d.]+$/.test(d) ? d : `(${d})`}); INSERT INTO _retcon_fill(id) VALUES(1)`);
    try { return this.grab({ name: '_retcon_fill', cols: ['x'], loose: affinity(t.types[i]) === 'any' ? [0] : [] })[0][0]; } finally { this.raw.exec('DROP TABLE temp._retcon_fill'); }
  }
  /** Rows of a table where some of these columns hold something else than their fill. */
  async filled(t, from, fills) { return this.grab(t, `WHERE ${fills.map((_, k) => `${q(t.cols[from + k])} IS NOT ?`).join(' OR ')}`, fills.map((v) => v?.valueOf() ?? null)); }

  async fingerprint() { return String(hash(dump([[...this.tables.values()].map((t) => t.sql), (await this.shape()).code]))); }
  async version() { return this.raw.all('PRAGMA schema_version').rows[0][0]; }

  /** VACUUM gives rows without a primary key new numbers, and those numbers are how history knows them. */
  async renumbered() {
    const last = new Map(), mine = [...this.tables.values()].filter((t) => t.auto === 'rowid').map((t) => t.name);
    if (!mine.length) return false;
    const floor = Number(this.raw.all("SELECT value FROM _retcon_meta WHERE key='floor'").rows[0]?.[0] ?? 0);
    for (const [c] of this.raw.all(`SELECT changes FROM _retcon_log WHERE ended IS NULL AND pos > ? AND EXISTS (SELECT 1 FROM json_each(changes) WHERE value->>0 IN (${mine.map(() => '?').join(',')})) ORDER BY pos`, [floor, ...mine]).rows) for (const [t, k, , after] of load(c)) if (mine.includes(t)) last.set(t + '\0' + k, [t, after]);
    // Rows that somebody has edited since are different for that reason.
    for (const t of mine) for (const r of this.raw.all(`SELECT o0, n0 FROM ${q('_retcon_c_' + t)}`).rows) for (const n of r) last.delete(t + '\0' + n);
    for (const [t, img] of last.values()) if (img && !dump(await this.row(t, img))?.startsWith(dump(img).slice(0, -1))) return true;
    return false;
  }

  async begin() { this.raw.exec('BEGIN IMMEDIATE'); this.open = true; }
  async commit() { this.raw.exec('COMMIT'); this.open = false; this.raw.during = null; }
  async rollback() { this.open = false; this.raw.during = null; try { this.raw.exec('ROLLBACK'); } catch (e) { if (!/no transaction/.test(e.message)) throw e; } }
  async step() { this.raw.exec('SAVEPOINT step'); }
  async settle() { /* deferred checks happen when the step is kept */ }
  async keep() { this.raw.exec('RELEASE step'); }
  async undo() {
    try { this.raw.exec('ROLLBACK TO step; RELEASE step'); } catch (e) {
      // A trigger with RAISE(ROLLBACK) has already undone everything, this step included.
      if (!/no such savepoint/.test(e.message)) throw e;
      if (this.open) this.raw.exec('BEGIN IMMEDIATE');
    }
  }

  /** Which tables a statement can read or write, from SQLite's own compiled program. Covers views, triggers and cascades. */
  async inspect(sql) {
    let hit = this.touched.get(sql);
    if (hit) return hit;
    onlyOne(sql);
    if (COUNTS.test(sql)) throw new Error('changes() also counts what Retcon writes down. Use the number of changes that exec() reports.');
    const clock = !this.raw.clocks && CLOCK.exec(sql);
    if (clock) throw new Error(`${clock[0]} gives a different answer on replay. Pass ctx.now() or ctx.random() as a parameter instead.`);
    const reads = new Set(), writes = new Set();
    for (const [, op, p1, p2, p3] of this.raw.all('EXPLAIN ' + sql).rows) {
      if (op === 'VOpen' || (op === 'VUpdate' && words(sql).some((x) => this.unwatched.has(bare(x.t))))) throw new Error('Virtual tables are not supported inside an action.');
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

  keyOf(t, img) {
    if (t.key.some((i) => img[i] == null)) return '?' + dump(img);
    const [first, ...more] = t.key.map((i, k) => {
      const v = img[i];
      return typeof v !== 'string' ? v : t.collations[k] === 'NOCASE' ? v.replace(/[A-Z]+/g, (x) => x.toLowerCase()) : t.collations[k] === 'RTRIM' ? v.replace(/ +$/, '') : v;
    });
    if (more.length) return dump([first, ...more]);
    // In a column without a type, 1 and '1' are two keys.
    return typeof first === 'object' || (typeof first === 'string' && !t.texts[t.key[0]] && first.trim() !== '' && !Number.isNaN(Number(first))) ? dump(first) : String(first);
  }

  /** Collect and clear captured changes, reduced to one [table, key, before, after] per row. `inserted` keeps raw insert order. */
  async drain(tables, net = new Map(), inserted = null, moves = null, until = null) {
    for (const name of tables) {
      const t = this.tables.get(name), shadow = '_retcon_c_' + name;
      // Narrower than the table right after a column was added.
      const w = t.width ??= (this.raw.all(`PRAGMA table_info(${q(shadow)})`).rows.length - 3) / 2, side = (x) => Array.from({ length: w }, (_, i) => x + i);
      const rows = this.grab({ name: shadow, cols: ['seq', 'op', ...side('o'), ...side('n')], loose: t.loose.filter((i) => i < w).flatMap((i) => [2 + i, 2 + w + i]) }, `${until ? 'WHERE at < ? ' : ''}ORDER BY seq`, until ? [until] : []);
      if (!rows.length) continue;
      this.raw.all(`DELETE FROM ${q(shadow)}${until ? ' WHERE at < ?' : ''}`, until ? [until] : []);
      const steps = new Map(), maybe = new Map(), risky = new Set();
      const left = (img) => { const k = this.keyOf(t, img), o = maybe.get(k); maybe.delete(k); if (o) go(o, o, null); };
      const go = (img, from, to) => {
        const key = this.keyOf(t, img), id = name + '\0' + key, prev = net.get(id);
        let s = steps.get(id);
        if (!s) steps.set(id, s = { key, list: prev ? [[prev[2], prev[3]]] : [] });
        s.list.push([from, to]);
      };
      for (const x of rows) {
        const o = x.slice(2, 2 + w), n = x.slice(2 + w);
        if (x[1] === 'p') { maybe.set(this.keyOf(t, o), o); risky.add(this.keyOf(t, o)); continue; }
        if (x[1] !== 'i') maybe.delete(this.keyOf(t, o));
        if (x[1] === 'i') { left(n); go(n, null, n); inserted?.push([name, n]); } else if (x[1] === 'd') go(o, o, null);
        else if (this.keyOf(t, o) === this.keyOf(t, n)) go(o, o, n);
        else { go(o, o, null); left(n); go(n, null, n); moves?.push([name, this.keyOf(t, o), this.keyOf(t, n)]); }
      }
      // A row that was in the way and is gone without a word was replaced by a program that does not tell triggers about that.
      for (const o of maybe.values()) if (!dump(await this.row(name, [...o, ...Array(Math.max(0, t.cols.length - w)).fill(null)]))?.startsWith(dump(o).slice(0, -1))) go(o, o, null);
      for (const [id, { key, list }] of steps) {
        const e = ends(list), img = !until && (list.length > 1 || risky.size) && list.flat().findLast(Boolean), cur = img && await this.row(name, [...img, ...Array(Math.max(0, t.cols.length - w)).fill(null)]);
        if (img) e[1] = cur?.slice(0, w) ?? null;
        // It was there before if it left more often than it came.
        if (list.filter(([, to]) => !to).length + !!e[1] <= list.filter(([from]) => !from).length) e[0] = null;
        net.set(id, [name, key, e[0], e[1]]);
      }
    }
    return net;
  }

  /**
   * What other programs did, as [{ at, net, moves }]. SQLite does not say what belonged to one transaction,
   * so changes more than a second apart are taken for different ones.
   */
  async others(tables) {
    const from = tables.map((n) => `SELECT op, at FROM ${q('_retcon_c_' + n)}`).join(' UNION ALL '), out = [];
    const at = this.raw.all(`SELECT at, max(op='p') FROM (${from}) GROUP BY at ORDER BY at`).rows, ms = (x) => Math.round((x - 2440587.5) * 864e5);
    // Whether a row in the way was replaced can only be seen in how things are now.
    const cuts = at.some((r) => r[1]) ? [] : at.flatMap(([x], i) => (i && ms(x) - ms(at[i - 1][0]) > 1000 ? [x] : [])).slice(-20);
    for (const until of [...cuts, null]) {
      const moves = [], net = await this.drain(tables, new Map(), null, moves, until);
      out.push({ at: ms(until ? at[at.findIndex((r) => r[0] === until) - 1][0] : at.at(-1)[0]), net, moves });
    }
    return out;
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

  /** Ids are pinned statement by statement. The clock stands still for the whole action. */
  async prepare(rec) {
    this.raw.during = { ts: rec.action.ts, roll(make) { const mine = rec.pins.$random ??= [], v = rec.oldPins.$random?.[mine.length] ?? make(); mine.push(v); return v; } };
  }

  async read(sql, params) { this.moment(sql, params); return this.raw.all(sql, params, MOST); }

  /** The clock can also come in as a value: datetime(?) with 'now'. */
  moment(sql, params) {
    if (!this.raw.clocks && DATED.test(sql) && Object.values(params ?? []).some((v) => typeof v === 'string' && /^\s*now\s*$/i.test(v))) throw new Error("'now' gives a different answer on replay. Pass ctx.now() or ctx.random() as a parameter instead.");
  }

  /** Run a statement that writes. Returns what it reported and which rows it changed. */
  async run(sql, params, rec, { info }) {
    const { raw } = this, { writes } = info;
    this.moment(sql, params);
    const inserts = /\b(insert|replace)\b/i.test(sql), parts = inserts ? insertParts(sql, params) : null, t = parts && this.find(parts.table);
    // AUTOINCREMENT goes on counting from wherever this says.
    if (rec.freshId) for (const x of writes) { const y = this.tables.get(x), want = rec.oldPins[x]?.[rec.pins[x]?.length ?? 0]; if (y.sequence && want != null && want - 1 >= (raw.all(`SELECT max(${q(y.auto)}) FROM ${q(x)}`).rows[0][0] ?? 0)) raw.all('UPDATE sqlite_sequence SET seq=? WHERE name=?', [want - 1, x]); }
    const tops = new Map((inserts || this.triggers.length ? writes.filter((x) => this.tables.get(x).auto) : []).map((x) => [x, this.top(x)]));
    const at = !t?.auto ? -1 : parts.cols ? parts.cols.findIndex((c) => c.toLowerCase() === t.auto.toLowerCase() || NAMES.test(c)) : t.auto === 'rowid' ? -1 : t.cols.indexOf(t.auto);
    const redo = rec.freshId && tops.size > 0;
    if (redo) raw.exec('SAVEPOINT insertion');
    let out, plan;
    const rolled = rec.pins.$random?.length;
    const back = () => { raw.exec('ROLLBACK TO insertion'); if (rec.pins.$random) rec.pins.$random.length = rolled ?? 0; };
    // For each row: is the id left to the database?
    const left = !t?.auto || at < 0 || parts.kind === 'default' ? [] : parts.auto(at) ?? this.unset(parts, at, t, params);
    if (rec.pins.$random) rec.pins.$random.length = rolled ?? 0;
    const free = (k) => left[k] ?? true;
    const go = async (text) => {
      const given = raw.all(text, params), n = writes.length ? raw.all('SELECT changes()').rows[0][0] : 0, inserted = [];
      const net = await this.drain(writes, new Map(), inserted);
      return { ...given, n, inserted, net };
    };
    try {
      out = await go(sql);
      plan = this.pin(rec, tops, out.inserted, t?.name, free);
      const mine = out.inserted.filter(([x]) => x === t?.name);
      if (plan.moves.some((m) => m[0] === t?.name) && (parts.kind !== 'values' || mine.length === parts.count() || parts.picky)) {
        // The id is known beforehand, so do it over with that id written in. Then triggers, RETURNING and everything after see the right one.
        back();
        let want = mine.map((_, k) => plan.want.get(k) ?? null);
        if (parts.picky && parts.kind !== 'default') {
          // Not every row gets in. Number them all to see which ones do.
          const base = this.top(t.name) + 1e6, tried = await go(withIds(parts, t, at, [], base)), by = [];
          back();
          tried.inserted.filter(([x]) => x === t.name).forEach(([, img], j) => { const k = img[t.key[0]] - base - 1; if (k >= 0) by[k] = want[j]; });
          want = Array.from(by, (x) => x ?? null);
        }
        out = await go(withIds(parts, t, at, want));
        plan = this.pin(rec, tops, out.inserted, t.name, free, plan);
      }
    } catch (e) {
      // OR FAIL keeps the rows that came before the one that failed.
      e.net = await this.drain(writes);
      throw e;
    } finally { if (redo) try { raw.exec('RELEASE insertion'); } catch { /* RAISE(ROLLBACK) took it along */ } }
    for (const [name, list] of plan.pins) (rec.pins[name] ??= []).push(...list);
    const { net, inserted, cols, rows } = out, moved = new Map(plan.moves.map(([name, from, to]) => [name + '\0' + from, to]));
    if (moved.size) {
      // The app's own triggers have nothing to do with this.
      for (const x of this.triggers) raw.exec(`DROP TRIGGER ${q(x.name)}`);
      // Through negative numbers first, so ids that trade places do not collide.
      for (const [name, from] of plan.moves) this.move(name, from, -from - 1);
      for (const [name, from, to] of plan.moves) this.move(name, -from - 1, to);
      for (const x of this.triggers) raw.exec(x.sql);
      await this.drain(writes, net);
    }
    const r = { n: out.n }, mine = inserted.filter(([x]) => x === t?.name);
    if (mine.length && t.auto) { const id = mine.at(-1)[1][t.key[0]]; r.id = moved.get(t.name + '\0' + id) ?? id; }
    if (cols.length) {
      const c = mine.length ? cols.findIndex((x) => x.toLowerCase() === t.auto?.toLowerCase()) : -1;
      r.c = cols;
      r.v = c < 0 ? rows : rows.map((row) => row.with(c, moved.get(t.name + '\0' + row[c]) ?? row[c]));
    }
    return { r, net };
  }

  /** Ask which rows of an INSERT come without an id. */
  unset(parts, at, t, params) {
    const own = (parts.cols ?? t.cols).map((_, i) => '_r' + i), sql = `${parts.before} SELECT _r${at} IS NULL FROM ${source(parts, own)}`;
    try { return this.raw.all(sql, parts.given(sql)).rows.map((x) => !!x[0]); } catch { return []; }
  }

  /**
   * SQLite hands out ids by counting, so removing one insert would renumber everything after it, and "order 57"
   * in a customer's inbox would point at someone else's order. The k-th automatic id an action was given is its to keep.
   * Returns the ids each table's rows should have, and the rows that have another one now.
   */
  pin(rec, tops, inserted, target, free, before = null) {
    const moves = [], pins = new Map(), want = new Map(), next = new Map(tops);
    let k = -1;
    for (const [name, img] of inserted) {
      if (!tops.has(name)) continue;
      const t = this.tables.get(name), raw = img[t.key[0]];
      if (name === target) {
        k++;
        // Written in by the statement itself, now or the first time round.
        if (before?.want.has(k)) { pins.set(name, [...(pins.get(name) ?? []), raw]); continue; }
        if (!free(k)) { if (raw > next.get(name)) next.set(name, raw); continue; }
      }
      if (name === target && !this.triggers.some((x) => x.on === target.toLowerCase()) ? raw <= next.get(name) : raw !== next.get(name) + 1) continue;
      next.set(name, raw);
      const list = pins.get(name) ?? pins.set(name, []).get(name);
      let to = raw;
      if (rec.freshId) {
        to = rec.oldPins[name]?.[(rec.pins[name]?.length ?? 0) + list.length];
        const taken = to == null || (to !== raw && this.has(name, to) && !inserted.some(([n, i]) => n === name && i[t.key[0]] === to));
        if (taken) to = rec.freshId(name);
      }
      list.push(to);
      if (name === target) want.set(k, to);
      if (to !== raw) moves.push([name, raw, to]);
    }
    return { moves, pins, want };
  }

  /** Ids that never existed before start above everything SQLite has handed out. */
  async ids() {
    const at = new Map([...this.tables.values()].filter((t) => t.auto).map((t) => [t.name, this.top(t.name)]));
    // Also above those that were handed out and deleted since: somebody may still have them written down.
    let used = null;
    const look = () => new Map(this.raw.all('SELECT c.value->>0 AS t, max(CAST(c.value->>1 AS INTEGER)) FROM _retcon_log l, json_each(l.changes) c GROUP BY t UNION ALL SELECT p.key AS t, max(i.value) FROM _retcon_log l, json_each(l.pins) p, json_each(p.value) i GROUP BY t ORDER BY 2').rows);
    return { fresh: (t) => { used ??= look(); at.set(t, Math.max(at.get(t), used.get(t) ?? 0) + 1); return at.get(t); }, save: () => new Map(at), back(was) { for (const [k, v] of was) at.set(k, v); } };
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
  async force(changes, { open = false, watched = true } = {}) {
    if (!changes.length) return;
    if (!open) return this.rewrite(() => this.force(changes, { open: true }));
    const { raw } = this;
    for (const t of this.triggers) raw.exec(`DROP TRIGGER ${q(t.name)}`);
    const names = new Set(changes.map(([name]) => name));
    // Delete first, then insert, so rows that swap unique values never collide.
    const place = new Map();
    for (const c of changes) {
      const [name, , before, after] = c, t = this.tables.get(name), img = after ?? before, at = this.where(t, img), key = this.bind(t, img);
      if (t.placed && after) {
        const old = raw.all(`SELECT _rowid_ FROM ${q(name)} ${at}`, key).rows[0];
        if (old) place.set(c, old[0]);
      }
      raw.all(`DELETE FROM ${q(name)} ${at}`, key);
    }
    for (const c of [...changes].sort((a, b) => place.has(b) - place.has(a))) {
      const [name, , , img] = c;
      if (!img) continue;
      const t = this.tables.get(name), marks = t.cols.map(() => '?').join(','), values = this.exact(img);
      if (place.has(c)) raw.all(t.put ??= `INSERT INTO ${q(name)}(_rowid_,${t.cols.map(q).join(',')}) VALUES(?,${marks})`, [place.get(c), ...values]);
      else raw.all(t.ins ??= `INSERT INTO ${q(name)}(${t.cols.map(q).join(',')}) VALUES(${marks})`, values);
    }
    if (watched) for (const n of names) raw.all(`DELETE FROM ${q('_retcon_c_' + n)}`);
    for (const t of this.triggers) raw.exec(t.sql);
  }

  /** Search indexes on these tables are made again, because the triggers that keep them up to date were off. */
  async together(changes) { for (const { name, from } of this.indexes) if (changes.some(([t]) => t.toLowerCase() === from)) this.raw.exec(`INSERT INTO ${q(name)}(${q(name)}) VALUES('rebuild')`); }

  /** Put these rows in place, all or none. */
  async fits(list) { try { await this.force(list); return true; } catch { return false; } }

  async brokenLinks() { return this.raw.all('PRAGMA foreign_key_check').rows.map(([table, rowid, parent]) => ({ table, rowid, parent })); }

  /** Everything in the app's tables, as text. Two worlds are the same when this is the same. */
  named(name, img) { const { cols } = this.tables.get(name); return img && Object.fromEntries(cols.map((c, i) => [c, img[i] instanceof Real ? img[i].v : img[i]])); }

  /** Without ORDER BY the order is nobody's promise. */
  sameAnswer(sql, a, b, same) { return same(a, b) || sameBag(sql, a, b); }

  async snapshot() {
    const out = {};
    for (const t of this.tables.values()) {
      out[t.name] = this.grab(t, `ORDER BY ${t.key.map((i) => q(t.cols[i])).join(',')}`).map(dump);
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
  id TEXT PRIMARY KEY, action INTEGER NOT NULL, kind TEXT NOT NULL, want TEXT, sent TEXT, held INTEGER NOT NULL DEFAULT 0, note TEXT, squared TEXT);
CREATE TABLE IF NOT EXISTS _retcon_revisions(
  rev INTEGER PRIMARY KEY, ts INTEGER NOT NULL, by TEXT, reason TEXT, change TEXT NOT NULL, stats TEXT NOT NULL, entries TEXT NOT NULL);`;
