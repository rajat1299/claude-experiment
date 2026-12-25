import { el, names, show } from './dom.js';
import { spoken } from '../src/words.js';

/** What someone typed, as the kind of value that was there before. */
const read = (text, was) => (text === '' && was == null ? null : typeof was === 'number' && text.trim() !== '' && !Number.isNaN(Number(text)) ? Number(text) : typeof was === 'boolean' && /^(true|false)$/i.test(text) ? /^t/i.test(text) : was && typeof was === 'object' ? JSON.parse(text) : text);

const plain = (name) => name.replace(/^\d+\./, '').replace(/#\d+$/, '');

/**
 * Correct what an action was given: one box for each value that has a name, and the whole thing for anything else.
 * `send` gets only what changed.
 */
export function editor({ id, fields, input }, label, send) {
  const wrong = el('p', { class: 'meta', role: 'alert' }), sql = input?.sql && spoken(input);
  /** A singer is chosen by name. Nobody knows what number 4 is. */
  const pick = (f, at, label) => {
    const rows = names.rows[names.refs[plain(f.name)]];
    if (!rows || (f.value != null && typeof f.value === 'object')) return null;
    const text = f.value == null ? '' : String(f.value), known = rows.some((r) => String(r.key) === text);
    const box = el('select', { id: at, 'aria-label': label }, !known && el('option', { value: text }, text || 'empty'), rows.map((r) => el('option', { value: String(r.key) }, `${show(r.key)}: ${r.text}`)));
    box.value = text;
    return { f, text, box };
  };
  const single = (f, i) => {
    const at = `v-${id}-${i}`, choice = pick(f, at);
    if (choice) return { ...choice, row: el('label', { class: 'value', for: at }, el('span', {}, f.at ? `${f.at}, ${f.name}` : f.name), choice.box) };
    const text = f.value == null ? '' : typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value), long = text.length > 60;
    const box = el(long ? 'textarea' : 'input', { id: at, rows: long && Math.min(6, Math.ceil(text.length / 60) + 1), placeholder: f.value == null && 'empty', autocomplete: 'off' });
    box.value = text;
    return { f, text, box, row: el('label', { class: 'value', for: at }, el('span', {}, f.at ? `${f.at}, ${f.name}` : f.name), box) };
  };
  // Many rows in one statement are a table, not a list of boxes.
  const cell = (f, i) => {
    const label = `${plain(f.name)}, row ${f.row}`, choice = pick(f, null, label), text = f.value == null ? '' : typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value);
    const box = choice?.box ?? el('input', { 'aria-label': label, autocomplete: 'off', size: Math.min(30, Math.max(6, text.length + 1)), placeholder: f.value == null && 'empty' });
    if (!choice) box.value = text;
    return { f, text, box };
  };
  const rowed = fields.filter((f) => f.row), tooMany = rowed.length > 400, inRows = tooMany ? [] : rowed.map(cell), rest = fields.filter((f) => !f.row).map(single), boxes = [...inRows, ...rest];
  const tables = [...Map.groupBy(inRows, (b) => /^\d+\./.exec(b.f.name)?.[0] ?? '').values()].map((all) => {
    const cols = [...new Set(all.map((b) => plain(b.f.name)))], rows = [...new Set(all.map((b) => b.f.row))].sort((a, b) => a - b);
    return el('div', { class: 'scroll cells' }, el('table', {}, el('thead', {}, el('tr', {}, cols.map((c) => el('th', {}, c)))), el('tbody', {}, rows.map((n) => el('tr', {}, cols.map((c) => el('td', {}, all.find((b) => b.f.row === n && plain(b.f.name) === c)?.box ?? el('span', { class: 'meta' }, 'worked out'))))))));
  });
  const whole = input && el('textarea', { rows: Math.min(8, sql ? Math.ceil(sql.length / 70) + 2 : 8), 'aria-label': sql ? 'The whole statement' : 'All of it, as JSON' });
  if (whole) whole.value = sql || JSON.stringify(input, null, 2);
  const before = whole?.value;
  const go = () => {
    const out = {};
    try {
      if (whole && whole.value !== before) return send(sql ? { sql: whole.value, params: [] } : JSON.parse(whole.value));
      for (const { f, text, box } of boxes) if (box.value !== text) { const v = read(box.value, f.value); if (f.at) (out[f.at] ??= {})[f.name] = v; else out[f.name] = v; }
    } catch { wrong.textContent = 'That is not valid JSON yet.'; return; }
    if (!Object.keys(out).length) { wrong.textContent = 'Nothing is different yet. Change a value first.'; return; }
    wrong.textContent = '';
    send(out);
  };
  const box = el('div', { class: 'edit', hidden: true }, tables, rest.map((b) => b.row), tooMany && el('p', { class: 'meta' }, `${rowed.length} values in rows are too many to show here. Change them in the statement.`),
    whole && (boxes.length ? el('details', {}, el('summary', {}, sql ? 'Change the statement itself' : 'Change all of it'), whole) : whole), wrong,
    el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: go }, label)));
  return { box, toggle: () => { box.hidden = !box.hidden; if (!box.hidden) box.querySelector('input,select,textarea').focus(); } };
}
