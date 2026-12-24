// Retcon's answers in plain words, shared by the command line and the agent tools.

export const clip = (s, n = 100) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const values = (v) => clip(typeof v === 'string' ? v : JSON.stringify(v), 90);

export function sentence(a) {
  if (a.note) return clip(a.note);
  const i = a.input ?? {};
  if (a.name === '@look' || a.name === '@do') return clip(i.sql ?? '');
  if (a.name === '@effect') return clip(`${i.kind}: ${JSON.stringify(i.payload)}`);
  if (a.name === '@outside') return 'Changed outside Retcon';
  return clip(`${a.name}${a.input == null ? '' : ' ' + JSON.stringify(a.input)}`);
}

export const outcomes = { removed: 'taken out', dropped: 'no longer done', changed: 'goes differently', inserted: 'added', held: 'needs a decision', stands: 'stands', adjusted: 'same decision, new values' };

const seen = (r) => (r == null ? 'nothing' : r.error ? `error: ${r.error}` : r.v ? (r.v.length ? values(r.v.length === 1 ? Object.fromEntries(r.c.map((c, i) => [c, r.v[0][i]])) : r.v) : 'no rows') : Array.isArray(r) ? (r.length ? values(r.length === 1 ? r[0] : r) : 'no rows') : values(r));

/** A repair, as a short report. */
export function report(plan, { rows = 20 } = {}) {
  const s = plan.summary, out = [];
  const same = s.untouched + (s.stands ?? 0) + (s.adjusted ?? 0);
  out.push(`Looked at ${s.actions} actions from that point on. ${same} would have been decided the same.`);
  for (const [k, w] of [['removed', 'taken out'], ['inserted', 'added'], ['changed', 'would have gone differently'], ['dropped', 'would not have been done'], ['held', 'need a decision']]) if (s[k]) out.push(`  ${s[k]} ${w}`);
  const moved = plan.entries.filter((e) => ['changed', 'dropped', 'held', 'inserted'].includes(e.outcome));
  if (moved.length) out.push('', 'What goes differently');
  for (const e of moved.slice(0, rows)) {
    out.push(`  #${e.id} ${e.actor ?? ''}: ${sentence({ ...e, note: e.note.before })}`);
    if (e.note.after && e.note.after !== e.note.before) out.push(`      now: ${clip(e.note.after)}`);
    if (e.because) out.push(`      it saw ${seen(e.because.before)}`, `      it would have seen ${seen(e.because.after)}`);
    if (e.reason) out.push(`      ${e.reason}`);
  }
  if (moved.length > rows) out.push(`  and ${moved.length - rows} more`);
  const d = plan.rows;
  out.push('', d.length ? `Rows that end up different today (${d.length})` : 'No row ends up different today.');
  for (const r of d.slice(0, rows)) out.push(`  ${r.table} ${r.key}: ${!r.before ? 'appears ' + values(r.after) : !r.after ? 'goes away' : r.columns.map((c) => `${c} ${values(r.before[c])} → ${values(r.after[c])}`).join(', ')}`);
  if (d.length > rows) out.push(`  and ${d.length - rows} more`);
  const o = plan.outside.filter((x) => x.type !== 'cancel');
  if (o.length) out.push('', `Already out in the world and now wrong (${o.length})`, ...letters(o).slice(0, rows * 2));
  return out.join('\n');
}

export const letters = (list) => list.map((o) => {
  const before = o.before ?? o.sent, after = o.after ?? o.want;
  return `  ${{ retract: 'should not have gone out', correct: 'went out wrong', send: 'never went out' }[o.type]}: ${o.kind} ${values(before ?? after)}${o.type === 'correct' ? ` → ${values(after)}` : ''}  [${o.id}]`;
});

/** What to ask an agent whose view of the world has changed. Works as a prompt for any model. */
export function question(h) {
  const b = h.brief;
  if (!b) return `Action ${h.id} was repeated as it was, but what it relied on has changed.\n${h.reason ?? ''}\nBefore: ${seen(h.because?.before)}\nNow: ${seen(h.because?.after)}`;
  const steps = b.seen.map((s, i) => `${i + 1}. ${clip(s.did.sql ?? `${s.did.kind} ${JSON.stringify(s.did.payload)}`, 400)}\n   ${s.outcome ?? `answer now: ${JSON.stringify(s.saw ?? null)}${'sawBefore' in s ? `\n   answer you were given at the time: ${JSON.stringify(s.sawBefore)}` : ''}`}`);
  const d = b.decision;
  return [`You are ${b.actor ?? 'an agent'}.${b.task ? ` Your task was: ${b.task}` : ''}`, 'Something you relied on turned out to be wrong, and history has been corrected. This is what you looked at, with the corrected answers:', ...steps, '',
    `At this point you decided to: ${d.kind === 'effect' ? `send ${d.kind === 'effect' ? JSON.stringify(d.payload) : ''}` : d.sql}${d.params ? `  with ${JSON.stringify(d.params)}` : ''}`, '',
    'Knowing what you know now, would you still do exactly that?',
    'Answer with one JSON object: {"verdict":"keep","reason":"…"}, {"verdict":"drop","reason":"…"} or {"verdict":"replace","input":{…same shape as the original…},"reason":"…"}.',
    `The original input was: ${JSON.stringify(original(d))}`].join('\n');
}
const original = ({ action, kind, ...input }) => (void action, 'payload' in input ? { ...input } : (void kind, input));
