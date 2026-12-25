import { el, grid, say, show, when } from './dom.js';
import { contrast } from '../src/words.js';

const LOOKS = { removed: 'Taken out', dropped: 'Would not have been done', changed: 'Would have gone differently', inserted: 'Added', held: 'Needs another look', stands: 'Stands as it was', adjusted: 'Same decision, new sums' };

/** One action, opened up: what it was told, what it saw, what it did, what it sent. */
export function inspector(box, { read, entry, run, close, canChange }) {
  const hide = () => { box.hidden = true; close(); };
  return async (id) => {
    const a = await read(id), e = entry(id);
    if (!a) return;
    const reads = a.ops.filter((o) => o.k === 'q'), writes = a.ops.filter((o) => o.k === 'x' && (o.e || o.r.n)), heard = a.ops.filter((o) => o.k === 'o');
    const input = a.input && typeof a.input === 'object' ? Object.entries(a.input) : [];
    const editor = el('textarea', { id: 'edit-input', rows: Math.min(8, input.length + 2), 'aria-label': 'What it was given, as JSON' });
    const sql = a.name[0] === '@' && a.input?.sql;
    editor.value = sql || JSON.stringify(a.input, null, 2);
    if (sql) { editor.setAttribute('aria-label', 'What it was given, as SQL'); editor.setAttribute('rows', 4); }
    const wrongJson = el('p', { class: 'meta', role: 'alert' });
    const edit = el('div', { hidden: true }, editor, wrongJson, el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => {
      let next; try { next = sql ? { ...a.input, sql: editor.value } : JSON.parse(editor.value); } catch { wrongJson.textContent = 'That is not valid JSON yet.'; return; }
      run({ amend: { [id]: next } });
    } }, 'See what follows')));
    box.hidden = false;
    box.replaceChildren(...[
      el('div', { class: 'top' }, el('div', {}, el('h3', {}, a.note ?? a.name), el('p', { class: 'meta' }, `${a.actor}, ${when(a.ts)}${a.state === 'failed' ? `. It failed: ${a.error}` : ''}`)), el('button', { class: 'x', type: 'button', onclick: hide }, 'Close')),
      a.state === 'removed' && el('p', {}, el('b', {}, 'Taken out of history. '), 'This is what it did before that.'),
      e && el('p', {}, el('b', {}, LOOKS[e.outcome] + '. '), e.note.after && e.note.after !== e.note.before ? e.note.after + '. ' : '', e.reason ?? ''),
      e?.because?.before && el('div', { class: 'sub', style: 'margin-top:16px' }, el('h4', {}, 'Because this answer changed'), el('div', { class: 'sql' }, el('code', {}, e.because.sql)), el('ul', { class: 'diff' }, contrast(e.because.before, e.because.after, 8).map((l) => el('li', {}, l)))),
      el('div', { class: 'cols' },
        el('div', {}, el('h4', {}, 'What it was given'), sql ? [el('div', { class: 'sql' }, el('code', {}, sql)), a.input.params && Object.keys(a.input.params).length > 0 && el('p', { class: 'meta' }, `With ${show(a.input.params)}`)] : input.length ? grid(['', ''], input) : el('p', { class: 'meta' }, 'Nothing. It runs on a schedule.')),
        el('div', {}, el('h4', {}, `What it looked at`), reads.length || heard.length ? [reads.map((o) => [el('div', { class: 'sql' }, el('code', {}, o.sql)), answer(o.e ? { error: o.e } : o.r)]), heard.map((o) => el('p', {}, `${o.name}: ${show(o.r)}`))] : el('p', { class: 'meta' }, 'Nothing in the database.')),
        el('div', {}, el('h4', {}, 'What it changed'), writes.length ? [a.changes.slice(0, 6).map(([t, key, was, now]) => el('div', {}, el('b', {}, `${t} ${key}`), was && now ? el('ul', { class: 'diff' }, now.flatMap((v, i) => (show(v) === show(was[i]) ? [] : el('li', {}, `${a.cols?.[t]?.[i] ?? ''}: ${show(was[i] ?? 'empty')} → ${show(v ?? 'empty')}`)))) : now ? ' added' : ' deleted')), a.changes.length > 6 && el('p', { class: 'meta' }, `and ${a.changes.length - 6} more`)] : el('p', { class: 'meta' }, 'Nothing.'),
          el('h4', { style: 'margin-top:18px' }, 'What it sent out'), a.effects.length ? a.effects.map((x) => el('p', { style: 'margin-top:0' }, el('b', {}, x.kind), ' ', say(x.payload))) : el('p', { class: 'meta' }, 'Nothing.'))),
      a.earlier?.length > 0 && el('div', { class: 'sub', style: 'margin-top:20px' }, el('h4', {}, 'Earlier versions'), a.earlier.map((v) => el('p', { style: 'margin-top:0' }, `Before repair ${v.rev}${v.reason ? ` (${v.reason})` : ''}: `, el('code', {}, v.input?.sql ?? say(v.input))))),
      canChange && a.state === 'removed' && el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => run({ restore: [id] }) }, 'Put it back')),
      canChange && a.state !== 'removed' && el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => run({ remove: [id] }) }, 'Take this out of history'), input.length > 0 && a.name !== '@outside' && el('button', { type: 'button', onclick: () => { edit.hidden = !edit.hidden; if (!edit.hidden) editor.focus(); } }, 'Change what it was given')), edit].filter((n) => n instanceof Node));
    box.scrollIntoView({ block: 'nearest' });
  };
}

const answer = (r) => (r == null ? null : r.error ? el('p', {}, 'Error: ' + r.error) : r.v ? (r.v.length ? grid(r.c, r.v, 6) : el('p', { class: 'meta' }, 'No rows')) : Array.isArray(r) ? (r.length ? grid(Object.keys(r[0]), r.map(Object.values), 6) : el('p', { class: 'meta' }, 'No rows')) : el('p', {}, `${r.n ?? r.changes ?? show(r)} ${r.n === 1 ? 'row' : 'rows'} changed`));
