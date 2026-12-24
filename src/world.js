import { dump } from './codec.js';

const q = (n) => '"' + String(n).replaceAll('"', '""') + '"';
const FORBIDDEN = /^\s*(create|drop|alter|pragma|vacuum|attach|detach|begin|commit|end|rollback|savepoint|release|reindex|analyze)\b/i;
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
    raw.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON');
    this.loadSchema();
  }

  loadSchema() {
    const { raw } = this;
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
        name, cols: images, sql,
        key: pk.length ? pk.map((c) => cols.indexOf(c[1])) : [0],
        auto: alias ?? (pk.length ? null : 'rowid'),
        // Rows have an unseen place in the table, and a SELECT without ORDER BY gives them back in that order.
        placed: pk.length > 0 && !alias && !withoutRowid,
        sequence: /\bautoincrement\b/i.test(sql),
      });
    }
    this.triggers = master.filter(([type, name]) => type === 'trigger' && !name.startsWith('_retcon_')).map(([, name, , , sql]) => ({ name, sql }));
    for (const t of [...this.triggers, ...this.tables.values()]) {
      const m = CLOCK.exec(t.sql);
      if (m) this.clockInSchema = `${t.name} uses ${m[0]}, which gives a different answer on replay. Set the value from ctx.now() instead.`;
    }
  }

  /** Permanent triggers write every row change to a shadow table, including changes made by programs that never heard of Retcon. */
  installCapture() {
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
    this.loadSchema();
  }

  /** Which tables a statement can read or write, from SQLite's own compiled program. Covers views, triggers and cascades. */
  inspect(sql) {
    let hit = this.touched.get(sql);
    if (hit) return hit;
    if (FORBIDDEN.test(sql)) throw new Error(`Not allowed inside an action: ${sql.trim().split(/\s+/)[0].toUpperCase()}. Use retcon.migrate() for schema changes.`);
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
    hit = { tables: [...new Set([...reads, ...writes])], writes: [...writes] };
    if (this.touched.size > 5000) this.touched.clear();
    this.touched.set(sql, hit);
    return hit;
  }

  keyOf(t, img) { return t.key.length === 1 && typeof img[t.key[0]] !== 'object' ? String(img[t.key[0]]) : dump(t.key.map((i) => img[i])); }

  /** Collect and clear captured changes, reduced to one [table, key, before, after] per row. `inserted` keeps raw insert order. */
  drain(tables, net = new Map(), inserted = null) {
    for (const name of tables) {
      const t = this.tables.get(name), w = t.cols.length, shadow = q('_retcon_c_' + name);
      const { rows } = this.raw.all(`SELECT * FROM ${shadow} ORDER BY seq`);
      if (!rows.length) continue;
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
  unclaimed() {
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

  /**
   * Force each changed row to its "after" image. Runs outside any transaction with foreign keys and the app's own triggers off,
   * because the images already include whatever those did.
   */
  force(changes, { inTransaction } = {}) {
    if (!changes.length && !inTransaction) return;
    const { raw } = this;
    raw.exec('PRAGMA foreign_keys=OFF');
    raw.exec('BEGIN IMMEDIATE');
    try {
      for (const t of this.triggers) raw.exec(`DROP TRIGGER ${q(t.name)}`);
      const names = new Set(changes.map(([name]) => name));
      // Rows another program changed a moment ago are not ours to clear.
      const marks = new Map([...names].map((n) => [n, raw.all(`SELECT coalesce(max(seq),0) FROM ${q('_retcon_c_' + n)}`).rows[0][0]]));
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
      for (const n of names) raw.all(`DELETE FROM ${q('_retcon_c_' + n)} WHERE seq > ?`, [marks.get(n)]);
      for (const t of this.triggers) raw.exec(t.sql);
      inTransaction?.();
      raw.exec('COMMIT');
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    } finally { raw.exec('PRAGMA foreign_keys=ON'); }
  }

  brokenLinks() { return this.raw.all('PRAGMA foreign_key_check').rows.map(([table, rowid, parent]) => ({ table, rowid, parent })); }

  /** Everything in the app's tables, as text. Two worlds are the same when this is the same. */
  snapshot() {
    const out = {};
    for (const t of this.tables.values()) {
      out[t.name] = this.raw.all(`SELECT ${t.cols.map(q).join(',')} FROM ${q(t.name)} ORDER BY ${t.key.map((i) => q(t.cols[i])).join(',')}`).rows.map(dump);
    }
    return out;
  }
}
