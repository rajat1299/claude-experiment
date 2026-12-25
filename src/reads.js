import { dump } from './codec.js';
import { TOKEN } from './sql.js';

/*
 * What did a statement depend on? At worst, on every row of the tables it touches. But most statements say which rows
 * they care about: WHERE id = 7, WHERE customer = 'Dana'. A row that differs between two histories and matches neither
 * before nor after cannot have mattered. Everything here may only err one way: towards "it might have mattered".
 */

const TOO_CLEVER = /^(join|union|intersect|except|with|conflict|using|exists|merge|table|or_replace)$/;
const ENDS = /^(order|group|limit|having|returning|window|offset|fetch|for|;)$/;
const name = (t) => (t[0] === '"' || t[0] === '`' ? t.slice(1, -1).replaceAll('""', '"') : t);
const isName = (t) => t !== undefined && /^([A-Za-z_"`])/.test(t) && !/^[eE]'/.test(t);

/** For a statement about one table: that table, and the `column = value` conditions every row it cares about must meet. Otherwise null. */
export function about(sql, params = []) {
  const t = [...sql.matchAll(TOKEN)].map((m) => m[0]).filter((x) => !/^(\s|--|\/\*)/.test(x)), low = t.map((x) => x.toLowerCase());
  if (low.some((x) => TOO_CLEVER.test(x)) || low.filter((x) => x === 'select').length > (low[0] === 'select' ? 1 : 0)) return null;
  if (low.some((x, k) => x === 'in' && t[k + 1] !== '(')) return null; // SQLite: x IN other_table
  if (t.some((x, k) => x === '?' && /^\d/.test(t[k + 1]))) return null; // ?2 changes what the next ? means
  let i;
  if (low[0] === 'select' || low[0] === 'delete') { i = low.indexOf('from') + 1; if (!i) return low[0] === 'select' ? { table: null, where: [] } : null; } else if (low[0] === 'update') i = 1;
  else if (low[0] === 'insert' && low[1] === 'into') i = 2; else return null;
  if (low[i] === 'only' || low[i] === 'or' || !isName(t[i])) return null;
  let table = name(t[i++]);
  if (t[i] === '.') { table += '.' + name(t[i + 1]); i += 2; }
  if (low[0] === 'insert') return { table, where: null };
  let alias = table.split('.').at(-1);
  if (low[i] === 'as') i++;
  if (isName(t[i]) && !/^(where|set|order|group|limit|having|returning|window|offset|fetch|for)$/.test(low[i])) alias = name(t[i++]);
  if (t[i] !== undefined && !/^(where|set|order|group|limit|having|returning|window|offset|fetch|for|;)$/.test(low[i])) return null;

  // Number the ? marks before cutting the statement up.
  let marks = 0;
  const at = t.map((x) => (x === '?' ? marks++ : null));
  let depth = 0, start = -1, end = t.length;
  for (let k = i; k < t.length; k++) {
    if (t[k] === '(') depth++; else if (t[k] === ')') depth--; else if (depth === 0) {
      if (low[k] === 'from') return null;
      if (low[k] === 'where') start = k + 1; else if (start >= 0 && ENDS.test(low[k])) { end = k; break; }
    }
  }
  const where = [];
  if (start < 0) return { table, where };
  const parts = [[]];
  depth = 0;
  for (let k = start; k < end; k++) {
    if (t[k] === '(') depth++; else if (t[k] === ')') depth--;
    if (depth === 0 && /^(or|between|case)$/.test(low[k])) return { table, where: [] };
    if (depth === 0 && low[k] === 'and') parts.push([]); else parts.at(-1).push(k);
  }
  for (const p of parts) {
    const w = p.map((k) => t[k]);
    let n = 0;
    if (w[1] === '.') { if (name(w[0]).toLowerCase() !== alias.toLowerCase()) continue; n = 2; }
    if (!isName(w[n]) || w[n + 1] !== '=') continue;
    let v = w.slice(n + 2);
    if (v.at(-3) === ':' && v.at(-2) === ':' && !/^\d/.test(v[0]) && /^(int|int4|int8|integer|bigint|numeric|text|uuid)$/i.test(v.at(-1))) v = v.slice(0, -3); // a cast that cannot round or cut
    let value;
    if (v.length === 1 && v[0] === '?' && Array.isArray(params)) value = params[at[p[n + 2]]];
    else if (v.length === 2 && v[0] === '$' && /^\d+$/.test(v[1]) && Array.isArray(params)) value = params[v[1] - 1];
    else if (v.length === 2 && /^[:@$]$/.test(v[0]) && !Array.isArray(params)) value = params[v[1]] ?? params[v[0] + v[1]];
    else if (v.length === 1 && v[0][0] === "'") value = v[0].slice(1, -1).replaceAll("''", "'");
    else if (v.length === 1 && /^\d+(\.\d+)?$/.test(v[0])) value = Number(v[0]);
    if (value === undefined || (value !== null && !/^(string|number|bigint)$/.test(typeof value))) continue;
    where.push([name(w[n]), value]);
  }
  return { table, where };
}

/** Could the database consider these two equal? Ignores case, padding and the punctuation of uuids, and compares numbers as numbers. */
function maybeEqual(a, b) {
  if (a == null || b == null) return false;
  if (/^(object|boolean)$/.test(typeof a) || typeof b === 'boolean') return true;
  const [x, y] = [a, b].map((v) => String(v).trim().toLowerCase()), n = (v) => (v === '' ? NaN : Number(v.replaceAll('_', ''))), id = (v) => v.replace(/[-{}]/g, '');
  return x === y || n(x) === n(y) || id(x) === id(y);
}

const place = (t, col) => { const i = t.cols.indexOf(col), like = t.cols.filter((x) => x.toLowerCase() === col.toLowerCase()); return like.length > 1 ? -1 : i >= 0 ? i : t.cols.indexOf(like[0]); };

/** Everything one action depended on, table by table: the whole table, or only rows that meet one of a few conditions. */
export class Reads {
  tables = new Map();
  whole(name) { this.tables.set(name, null); }
  rows(t, conditions) {
    let m = this.tables.get(t.name);
    if (m === null) return;
    // Leaving a condition out only makes the net wider.
    const cond = conditions.filter(([i, v]) => i >= 0 && v !== undefined && t.plain(i));
    if (!cond.length) return this.whole(t.name);
    if (!m) this.tables.set(t.name, m = new Map());
    m.set(dump(cond), cond);
    if (m.size > 200) this.whole(t.name);
  }

  /** `info` says which tables the database itself thinks the statement reaches. `net` is what it changed, or null if it failed. */
  statement(world, info, sql, params, net) {
    const a = info.deep || !net ? null : about(sql, params), t = a?.table && world.find(a.table);
    if (!a || (a.table ? !t || !info.tables.includes(t.name) : info.tables.length)) { for (const n of info.tables) this.whole(n); return; }
    if (!t) return;
    // A table that ignores or replaces what does not fit makes every write depend on what is already there.
    if (/\bon\s+conflict\b/i.test(t.sql ?? '') && info.writes.length) return this.whole(t.name);
    // Tables reached only to check foreign keys are covered by changes(). Any other table was read by the statement itself.
    const linked = (n) => !info.planned && info.writes.length && world.links.some((l) => (l.child === n && l.parent === t.name) || (l.parent === n && l.child === t.name));
    for (const n of info.planned ?? info.tables) if (n !== t.name && !linked(n)) this.whole(n);
    if (a.where) this.rows(t, a.where.map(([c, v]) => [place(t, c), v]));
    this.changes(world, net.values());
  }

  /** Writing a row also depends on the rows its unique values and foreign keys were checked against. */
  changes(world, list) {
    for (const [name, , before, after] of list) {
      if (!before && !after) continue; // came and went within one statement
      const t = world.tables.get(name), moved = (cols) => !before || !after || cols.some((i) => i < 0 || dump(before[i]) !== dump(after[i]));
      if (t.key.some((i) => (before ?? after)[i] == null)) this.whole(name); else this.rows(t, t.key.map((i) => [i, (before ?? after)[i]]));
      if (after) for (const u of t.unique) if (!u) this.whole(name); else if (moved(u)) this.rows(t, u.map((i) => [i, after[i]]));
      for (const l of world.links) {
        const mine = (l.child === name ? l.from : l.to).map((c) => place(t, c));
        if (l.child === name && after && moved(mine)) { const p = world.tables.get(l.parent); this.rows(p, l.to.map((c, k) => [place(p, c), after[mine[k]]])); }
        if (l.parent === name && before) { const at = l.to.map((c) => place(t, c)); if (moved(at)) { const c = world.tables.get(l.child); this.rows(c, l.from.map((x, k) => [place(c, x), before[at[k]]])); } }
      }
    }
  }

  names() { return [...this.tables.keys()]; }
  save() { return [...this.tables].map(([t, m]) => (m ? { t, rows: [...m.values()] } : t)); }
}

/** Does any of these differing rows, as it was or as it is now, meet one of the conditions? */
export const matters = (rows, conditions) => {
  for (const { old, now } of rows) for (const c of conditions) for (const img of [old, now]) if (img && c.every(([i, v]) => maybeEqual(img[i], v))) return true;
  return false;
};
