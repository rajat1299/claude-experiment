import { el, grid, when, show } from './dom.js';

const LOOKS = { removed: 'Taken out', dropped: 'Would not have been done', changed: 'Would have gone differently', inserted: 'Added', held: 'Needs a person', stands: 'Stands as it was', adjusted: 'Same decision, new sums' };

/** One action, opened up: what it was told, what it saw, what it did, what it sent. */
export function inspector(box, { read, entry, run, close, canChange }) {
  const hide = () => { box.hidden = true; close(); };
  return async (id) => {
    const a = await read(id), e = entry(id);
    if (!a) return;
    const reads = a.ops.filter((o) => o.k === 'q'), writes = a.ops.filter((o) => o.k === 'x' && (o.e || o.r.n)), heard = a.ops.filter((o) => o.k === 'o');
    const input = a.input && typeof a.input === 'object' ? Object.entries(a.input) : [];
    const editor = el('textarea', { id: 'edit-input', rows: Math.min(8, input.length + 2), 'aria-label': 'What it was given, as JSON' });
    editor.value = JSON.stringify(a.input, null, 2);
    const wrongJson = el('p', { class: 'meta', role: 'alert' });
    const edit = el('div', { hidden: true }, editor, wrongJson, el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => {
      let next; try { next = JSON.parse(editor.value); } catch { wrongJson.textContent = 'That is not valid JSON yet.'; return; }
      run({ amend: { [id]: next } });
    } }, 'See what follows')));
    box.hidden = false;
    box.replaceChildren(...[
      el('div', { class: 'top' }, el('div', {}, el('h3', {}, a.note ?? a.name), el('p', { class: 'meta' }, `${a.actor}, ${when(a.ts)}${a.state === 'failed' ? `. It failed: ${a.error}` : ''}`)), el('button', { class: 'x', type: 'button', onclick: hide }, 'Close')),
      e && el('p', {}, el('b', {}, LOOKS[e.outcome] + '. '), e.note.after && e.note.after !== e.note.before ? e.note.after + '. ' : '', e.reason ?? ''),
      e?.because?.before && el('div', { class: 'sub', style: 'margin-top:16px' }, el('h4', {}, 'Because this answer changed'), el('div', { class: 'sql' }, el('code', {}, e.because.sql)), el('div', { class: 'cols', style: 'margin-top:8px' }, el('div', {}, el('h4', {}, 'What it saw'), answer(e.because.before)), el('div', {}, el('h4', {}, 'What it would have seen'), answer(e.because.after)))),
      el('div', { class: 'cols' },
        el('div', {}, el('h4', {}, 'What it was given'), input.length ? grid(['', ''], input) : el('p', { class: 'meta' }, 'Nothing. It runs on a schedule.')),
        el('div', {}, el('h4', {}, `What it looked at`), reads.length || heard.length ? [reads.map((o) => [el('div', { class: 'sql' }, el('code', {}, o.sql)), answer(o.e ? { error: o.e } : o.r)]), heard.map((o) => el('p', {}, `${o.name}: ${show(o.r)}`))] : el('p', { class: 'meta' }, 'Nothing in the database.')),
        el('div', {}, el('h4', {}, 'What it changed'), writes.length ? el('p', { style: 'margin-top:0' }, `${a.changes.length} ${a.changes.length === 1 ? 'row' : 'rows'} in ${[...new Set(a.changes.map((c) => c[0]))].join(', ')}`) : el('p', { class: 'meta' }, 'Nothing.'),
          el('h4', { style: 'margin-top:18px' }, 'What it sent out'), a.effects.length ? grid(['', 'to', ''], a.effects.map((x) => [x.kind, x.payload?.to ?? x.payload?.item ?? '', x.payload?.subject ?? (x.payload?.amount != null ? '$' + x.payload.amount : show(x.payload?.qty ?? x.payload?.item))])) : el('p', { class: 'meta' }, 'Nothing.'))),
      canChange && a.state !== 'removed' && el('div', { class: 'acts' }, el('button', { class: 'main', type: 'button', onclick: () => run({ remove: [id] }) }, 'Take this out of history'), input.length > 0 && a.name !== '@outside' && el('button', { type: 'button', onclick: () => { edit.hidden = !edit.hidden; if (!edit.hidden) editor.focus(); } }, 'Change what it was given')), edit].filter((n) => n instanceof Node));
    box.scrollIntoView({ block: 'nearest' });
  };
}

const answer = (r) => (r == null ? null : r.error ? el('p', {}, 'Error: ' + r.error) : r.v ? (r.v.length ? grid(r.c, r.v, 6) : el('p', { class: 'meta' }, 'No rows')) : Array.isArray(r) ? (r.length ? grid(Object.keys(r[0]), r.map(Object.values), 6) : el('p', { class: 'meta' }, 'No rows')) : el('p', {}, `${r.n ?? r.changes ?? show(r)} ${r.n === 1 ? 'row' : 'rows'} changed`));
