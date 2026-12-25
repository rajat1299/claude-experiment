export const $ = (id) => document.getElementById(id);
/** Build an element. Strings always become text, never markup. */
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(9).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : String(k))));
  return n;
}
export const svg = (tag, props = {}, ...kids) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) if (v != null) n.setAttribute(k, v);
  n.append(...kids);
  return n;
};
export const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
/** The demo is one week, so a weekday is enough. Real histories need the date, in the reader's own time. */
export const dates = { full: false };
export const when = (ts) => (dates.full ? new Date(ts).toLocaleString('en', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : new Date(ts).toLocaleString('en', { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }));
/** A message in words: to: crew, text: … */
export const say = (p) => (p && typeof p === 'object' && !Array.isArray(p) ? Object.entries(p).map(([k, v]) => `${k}: ${show(v)}`).join(', ') : show(p));
export const show = (v) => (v == null ? '—' : v instanceof Uint8Array ? `${v.length} bytes` : typeof v === 'object' ? JSON.stringify(v) : String(v));
export const pause = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** What the ids of this database stand for: singer 1 is Ada. Filled in by the studio. */
export const names = { refs: {}, rows: {}, keys: {} };
const nameIn = (table, key) => names.rows[table]?.find((r) => String(r.key) === String(key))?.name;
export const called = (col, v) => { const n = v == null ? null : nameIn(names.refs[col], v); return n ? `${show(v)} (${n})` : show(v); };
export const rowName = (table, key) => {
  if (names.keys[table] && String(key)[0] === '[') try { return JSON.parse(key).map((v, i) => called(names.keys[table][i], v)).join(', '); } catch { return key; }
  const n = nameIn(table, key); return n ? `${key} (${n})` : key;
};
/** A message, one line for each part of it. */
export const letter = (p) => el('dl', { class: 'letter' }, p && typeof p === 'object' && !Array.isArray(p) ? Object.entries(p).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, typeof v === 'string' ? v : JSON.stringify(v))]) : el('dd', {}, String(p)));

/** A small table from column names and rows. */
export const grid = (cols, rows, max = 8) => el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, cols.map((c) => el('th', {}, c)))), el('tbody', {}, rows.slice(0, max).map((r) => el('tr', {}, r.map((v, i) => el('td', {}, v instanceof Node ? v : called(cols[i], v))))))),
  rows.length > max && el('p', { class: 'meta' }, `and ${rows.length - max} more`));
