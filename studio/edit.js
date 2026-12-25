import { el } from './dom.js';
import { spoken } from '../src/words.js';

/** What someone typed, as the kind of value that was there before. */
const read = (text, was) => (text === '' && was == null ? null : typeof was === 'number' && text.trim() !== '' && !Number.isNaN(Number(text)) ? Number(text) : typeof was === 'boolean' && /^(true|false)$/i.test(text) ? /^t/i.test(text) : was && typeof was === 'object' ? JSON.parse(text) : text);

/**
 * Correct what an action was given: one box for each value that has a name, and the whole thing for anything else.
 * `send` gets only what changed.
 */
export function editor({ id, fields, input }, label, send) {
  const wrong = el('p', { class: 'meta', role: 'alert' }), sql = input?.sql && spoken(input);
  const boxes = fields.map((f, i) => {
    const text = f.value == null ? '' : typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value), long = text.length > 60, at = `v-${id}-${i}`;
    const box = el(long ? 'textarea' : 'input', { id: at, rows: long && Math.min(6, Math.ceil(text.length / 60) + 1), placeholder: f.value == null && 'empty', autocomplete: 'off' });
    box.value = text;
    return { f, text, box, row: el('label', { class: 'value', for: at }, el('span', {}, f.at ? `${f.at}, ${f.name}` : f.name), box) };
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
  const box = el('div', { class: 'edit', hidden: true }, boxes.map((b) => b.row),
    whole && (boxes.length ? el('details', {}, el('summary', {}, sql ? 'Change the statement itself' : 'Change all of it'), whole) : whole), wrong,
    el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: go }, label)));
  return { box, toggle: () => { box.hidden = !box.hidden; if (!box.hidden) box.querySelector('input,textarea').focus(); } };
}
