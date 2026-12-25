/** Strings, quoted names, comments, words, and everything else one character at a time. */
export const TOKEN = /[eE]'(?:\\[^]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\$([A-Za-z_]\w*)?\$[^]*?\$\1\$|--[^\n]*|\/\*[^]*?\*\/|[A-Za-z_][\w$]*|\d+(?:\.\d+)?|[^]/g;

/** An action is made of single statements that read or change rows. Anything else is refused, however it is dressed up. */
export function onlyOne(sql) {
  let first = null, ended = false;
  for (const [t] of String(sql).matchAll(TOKEN)) {
    if (/^(\s|--|\/\*)/.test(t)) continue;
    if (ended) throw new Error('One statement at a time, please.');
    if (t === ';') { ended = first !== null; continue; }
    if (first === null && t !== '(') {
      first = t;
      if (!/^(select|insert|replace|update|delete|merge|with|values|table)$/i.test(t)) throw new Error(`Not allowed inside an action: ${t.toUpperCase()}. Use retcon.migrate() for schema changes.`);
    }
  }
}

/** The words of a statement with their places, without space and comments. */
export const words = (sql) => [...sql.matchAll(TOKEN)].filter((m) => !/^(\s|--|\/\*)/.test(m[0])).map((m) => ({ t: m[0], low: m[0].toLowerCase(), at: m.index, end: m.index + m[0].length }));
export const bare = (t) => (t[0] === '"' || t[0] === '`' ? t.slice(1, -1).replaceAll(t[0] + t[0], t[0]) : t);

/** Read a name at w[i], also [this way] and with.a.schema. Returns [name, next i]. */
export function nameAt(w, i) {
  let name = '';
  for (;;) {
    if (w[i]?.t === '[') { let j = i + 1; while (w[j] && w[j].t !== ']') j++; if (!w[j]) return [null, i]; name += w.slice(i + 1, j).map((x) => x.t).join(' '); i = j + 1; } else if (/^["`A-Za-z_]/.test(w[i]?.t ?? '')) name += bare(w[i++].t); else return [null, i];
    if (w[i]?.t !== '.') return [name, i];
    name += '.'; i++;
  }
}

/**
 * Take an INSERT apart: { table, cols, body, tail } plus everything before the column list. Null if this is not one.
 * `auto(i)` says whether the i-th value of each row was left to the database: a list with one answer per VALUES row, or one answer for a SELECT.
 */
export function insertParts(sql, params = []) {
  const w = words(sql);
  let depth = 0, i = 0;
  for (; i < w.length; i++) { if (w[i].t === '(') depth++; else if (w[i].t === ')') depth--; else if (!depth && (w[i].low === 'insert' || w[i].low === 'replace')) break; }
  while (w[i] && w[i].low !== 'into') i++;
  if (!w[i]) return null;
  let [table, k] = nameAt(w, i + 1);
  if (!table) return null;
  if (w[k]?.low === 'as') k += 2;
  const head = sql.slice(0, w[k - 1].end);
  let cols = null;
  if (w[k]?.t === '(' && !/^(select|with|values)$/.test(w[k + 1]?.low)) {
    cols = [];
    k++;
    while (w[k] && w[k].t !== ')') { const [c, n] = nameAt(w, k); if (c == null) return null; cols.push(c); k = n; if (w[k]?.t === ',') k++; }
    k++;
  }
  const from = k;
  for (depth = 0; k < w.length; k++) { if (w[k].t === '(') depth++; else if (w[k].t === ')') depth--; else if (!depth && (w[k].t === ';' || w[k].low === 'returning' || (w[k].low === 'on' && w[k + 1]?.low === 'conflict'))) break; }
  if (!w[from]) return null;
  const mine = w.slice(from, k), marks = w.slice(0, from).filter((x) => x.t === '?').length;
  /** The values of each VALUES row, or of the SELECT, as lists of words. */
  const rows = () => {
    let q = marks - 1, d = 0;
    const out = [[[]]], values = mine[0].low === 'values';
    for (const x of mine.slice(1).map((y) => (y.t === '?' ? { ...y, q: ++q } : y))) {
      if (values && !d && x.t === '(') { d++; continue; }
      if (values && d === 1 && x.t === ')') { d--; out.push([[]]); continue; }
      if (!values && !d && x.low === 'from') break;
      if (x.t === '(') d++; else if (x.t === ')') d--;
      if (d === (values ? 1 : 0) && x.t === ',') out.at(-1).push([]); else if (!values || d) out.at(-1).at(-1).push(x);
    }
    if (values) out.pop();
    return out;
  };
  const empty = (x) => {
    if (x.length === 1 && x[0].low === 'null') return true;
    if (x.length === 1 && x[0].t === '?') return (Array.isArray(params) ? params[x[0].q] : undefined) == null;
    return x.length === 2 && /^[:@$]$/.test(x[0].t) && !Array.isArray(params) && (params[x[1].t] ?? params[x[0].t + x[1].t]) == null;
  };
  const auto = (n) => rows().map((r) => n < 0 || (r[n] && empty(r[n])));
  return { head, table, cols, body: sql.slice(w[from].at, k < w.length ? w[k].at : sql.length), kind: mine[0].low, picky: /^(on)$/.test(w[k]?.low ?? '') || /\bor\s+ignore\b/i.test(head), tail: k < w.length ? sql.slice(w[k].at) : '', auto, width: () => rows()[0]?.length ?? 0 };
}
