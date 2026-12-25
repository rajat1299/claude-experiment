// Retcon's answers in plain words, shared by the command line and the agent tools.
import { words } from './sql.js';
import { json, same } from './codec.js';

export const clip = (s, n = 100) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const values = (v) => clip(typeof v === 'string' ? v : json(v), 90);
/** One value and what became of it. Of two long texts, the part that differs. */
export const change = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || Math.max(a.length, b.length) <= 90) return `${values(a ?? 'empty')} → ${values(b ?? 'empty')}`;
  let i = 0, n = 0;
  while (i < a.length && a[i] === b[i]) i++;
  while (n < Math.min(a.length, b.length) - i && a.at(-1 - n) === b.at(-1 - n)) n++;
  // Whole words, with a little of what stands around them.
  const from = i > 24 ? a.lastIndexOf(' ', i - 16) + 1 : 0, cut = (s) => { const end = s.length - n, to = n > 24 ? s.indexOf(' ', end + 8) : -1; return (from ? '…' : '') + clip(s.slice(from, to < 0 ? undefined : to), 240) + (to < 0 ? '' : '…'); };
  return `${cut(a)} → ${cut(b)}`;
};

/** Does this step of a transaction change anything? */
const writes = (s) => /\b(insert|update|delete|merge)\b/i.test(s.sql ?? '');

/** A statement with its values filled in, for reading only. Of a whole transaction, what it wrote. */
export function spoken({ sql, params, steps } = {}) {
  if (steps) return (steps.some(writes) ? steps.filter((s) => writes(s) && !s.fails) : steps.filter((s) => s.sql)).map(spoken).join('; ');
  if (typeof sql !== 'string' || !params || !Object.keys(params).length) return sql ?? '';
  const w = words(sql), say = (v) => (v == null ? 'NULL' : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : typeof v === 'object' ? json(v) : String(v));
  let out = '', from = 0, n = 0;
  for (let i = 0; i < w.length; i++) {
    const next = w[i + 1], tight = next?.at === w[i].end;
    if (!/^[?$:@]$/.test(w[i].t) || (w[i].t === ':' && w[i - 1]?.t === ':')) continue;
    const key = tight && /^\d+$/.test(next.t) ? next.t - 1 : tight && /^\w+$/.test(next.t) && !Array.isArray(params) ? (next.t in params ? next.t : w[i].t + next.t) : w[i].t === '?' ? n++ : null;
    if (key == null || !(key in params)) continue;
    out += sql.slice(from, w[i].at) + say(params[key]);
    from = w[i].t === '?' && !(tight && /^\d+$/.test(next.t)) ? w[i].end : next.end;
  }
  return out + sql.slice(from);
}

export function sentence(a) {
  const i = a.input ?? {};
  // What somebody said about it then need not be true of what it was changed into.
  // "Tell host who is coming", five times, says little without the host.
  const to = a.name === '@effect' && typeof i.payload?.to === 'string' && !a.note?.includes(i.payload.to) ? ` (to ${clip(i.payload.to, 40)})` : '';
  if (a.note && !(a.amended && a.name[0] === '@')) return clip(a.note) + to;
  if (a.name === '@look' || a.name === '@do' || a.name === '@tx') return clip(spoken(i), 160);
  if (a.name === '@effect') { const p = i.payload, about = p?.subject ?? p?.text ?? p?.body; return clip(typeof p?.to === 'string' && typeof about === 'string' ? `${i.kind} to ${p.to}: ${about}` : `${i.kind}: ${json(p)}`); }
  if (a.name === '@outside') return a.changes?.length ? clip(`Changed outside Retcon: ${a.changes.map(([t, k]) => `${t} ${k}`).join(', ')}`) : 'Changed outside Retcon';
  return clip(`${a.name}${a.input == null ? '' : ' ' + json(a.input)}`);
}

/** What became of an action, if that is not simply that it stands. */
export const mark = (a) => (a.state === 'ok' ? '' : `[${a.state === 'removed' ? 'taken out' : a.state}] `) + (a.amended ? '[changed] ' : '');

export const outcomes = { removed: 'taken out', dropped: 'no longer done', changed: 'goes differently', inserted: 'added', held: 'needs a decision', stands: 'stands', adjusted: 'same decision, new values' };

const seen = (r) => (r == null ? 'empty' : r.error ? `error: ${r.error}` : r.v ? (r.v.length ? values(r.v.length === 1 ? Object.fromEntries(r.c.map((c, i) => [c, r.v[0][i]])) : r.v) : 'no rows') : Array.isArray(r) ? (r.length ? values(r.length === 1 ? r[0] : r) : 'no rows') : values(r));

const table = (r) => (r?.v ? r.v.map((v) => Object.fromEntries(r.c.map((c, i) => [c, v[i]]))) : Array.isArray(r) ? r : r?.rows ? r.rows : null);

const row = (r) => clip(Object.entries(r).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${typeof v === 'object' ? json(v) : v}`).join(', '), 240);

/** Only what is different between two answers. Rows are matched by their first column, or by what they say when that repeats. */
export function contrast(before, after, max = 4) {
  let a = table(before), b = table(after);
  if (!a || !b) return [`it saw ${seen(before)}`, `it would have seen ${seen(after)}`];
  // Only the first rows of a long answer are kept, and how the rest adds up.
  const rest = (t) => t.at(-1)?.['…'];
  if (rest(a) || rest(b)) { const d = contrast({ rows: a.filter((r) => !r['…']) }, { rows: b.filter((r) => !r['…']) }, max); return /^the same rows/.test(d[0]) ? [`one of the rows after the first ${Math.min(a.length, b.length) - 1} is different, or in another place`] : d; }
  const first = (r) => json(Object.values(r)[0]), unique = (t) => new Set(t.map(first)).size === t.length;
  // Two single rows with different ids are two things, not one that changed.
  const keyed = unique(a) && unique(b) && (a.length + b.length > 2 || (a.length + b.length === 2 && [a, b].every((t) => t.length === 1 && /(^|_)id$/i.test(Object.keys(t[0])[0])))), id = (r, i) => (keyed ? first(r) : i);
  if (!keyed) { // what is in both answers is no news, wherever it stands
    const left = (x, y) => { const n = new Map(); for (const r of y) n.set(json(r), (n.get(json(r)) ?? 0) + 1); return x.filter((r) => { const k = json(r), c = n.get(k) ?? 0; n.set(k, c - 1); return c < 1; }); };
    [a, b] = [left(a, b), left(b, a)];
    // One row less or more, and nothing says which of the others belong together.
    if (a.length !== b.length) { const all = [...a.map((r) => `no longer there: ${row(r)}`), ...b.map((r) => `now also there: ${row(r)}`)]; return all.length > max ? [...all.slice(0, max), `and ${all.length - max} more differences`] : all; }
  }
  const was = new Map(a.map((r, i) => [id(r, i), r])), now = new Map(b.map((r, i) => [id(r, i), r])), out = [];
  // A number says little without the name that goes with it.
  const called = (r) => { const c = keyed && Object.keys(r).slice(1).find((x) => /^(name|title|label)$/i.test(x) && typeof r[x] === 'string'); return c ? ` (${clip(r[c], 30)})` : ''; };
  for (const [k, r] of was) {
    const n = now.get(k);
    if (!n) out.push(`no longer there: ${row(r)}`);
    else for (const c of Object.keys(r)) if (json(r[c]) !== json(n[c])) out.push(`${keyed ? `${Object.keys(r)[0]} ${first(r).replaceAll('"', '')}${called(r)}, ` : ''}${c}: ${change(r[c], n[c])}`);
  }
  for (const [k, r] of now) if (!was.has(k)) out.push(`now also there: ${row(r)}`);
  if (!out.length) out.push('the same rows in another order');
  return out.length > max ? [...out.slice(0, max), `and ${out.length - max} more differences`] : out;
}

/** A repair, as a short report. */
export function report(plan, { rows = 20, done = false } = {}) {
  const s = plan.summary, out = [];
  const same = s.untouched + (s.stands ?? 0) + (s.adjusted ?? 0);
  out.push(`${s.actions} action${s.actions === 1 ? '' : 's'} from that point on. ${same} not affected.`);
  for (const e of plan.broken) out.push('', `The new version of #${e.id} fails: ${e.error}`);
  for (const [k, w] of [['removed', 'taken out'], ['inserted', 'added'], ['changed', done ? 'went differently' : 'would have gone differently'], ['dropped', done ? 'no longer done' : 'would not have been done'], ['held', 'need a decision']]) if (s[k]) out.push(`  ${s[k]} ${w}`);
  const moved = plan.entries.filter((e) => ['changed', 'dropped', 'held', 'inserted'].includes(e.outcome));
  // The ones that look connected to the change come first.
  moved.sort((a, b) => (a.related === false) - (b.related === false));
  if (moved.length) out.push('', 'What goes differently');
  const far = moved.findIndex((e) => e.related === false);
  // Many decisions of one conversation see the same difference. It is told once.
  const told = new Set(), from = new Map(), once = (text) => !told.has(text) && !!told.add(text);
  for (const [i, e] of moved.slice(0, rows).entries()) {
    if (i === far) out.push('', `  ${moved.length - far} more came later in the same conversation, but do not mention what is different (they may still rest on it):`);
    out.push(`  #${e.id} ${e.actor ?? ''}: ${sentence({ ...e, note: e.note.before })}`);
    if (e.note.after && e.note.after !== e.note.before) out.push(`      now: ${clip(e.note.after)}`);
    if (e.about) out.push(`      where it says: …${e.about}`);
    const lines = e.because ? contrast(e.because.before, e.because.after).map((l) => '      ' + l) : [];
    if (lines.length && once(lines.join('\n'))) { out.push(...lines); from.set(lines.join('\n'), e.id); } else if (lines.length && e.related !== false) out.push(`      the same difference as #${from.get(lines.join('\n'))}`);
    if ((e.newInput?.sql || e.newInput?.steps) && spoken(e.newInput) !== spoken(e.input ?? {})) {
      const was = spoken(e.input ?? {}), now = spoken(e.newInput);
      out.push(`      now: ${clip(now, 200)}`);
      if (now.length > 200) out.push(`      which changes ${change(was, now)}`);
    }
    else if (e.newInput && !e.newInput.sql && !e.newInput.steps) out.push(`      now: ${clip(json(e.newInput.payload ?? e.newInput), 200)}`);
    if (e.fails) out.push(`      This fails now: ${e.error}`);
    if (e.reason && (e.outcome !== 'held' || once(e.reason))) out.push(`      ${e.reason}`);
  }
  if (moved.length > rows) out.push(`  and ${moved.length - rows} more (--limit shows more)`);
  const d = plan.rows;
  out.push('', d.length ? `Rows that ${done ? 'are different now' : 'end up different today'} (${d.length})` : `No row ${done ? 'is different now' : 'ends up different today'}.`);
  for (const r of d.slice(0, rows)) out.push(`  ${r.table} ${r.key}: ${!r.before ? 'appears ' + values(r.after) : !r.after ? 'goes away' : r.columns.map((c) => `${c} ${change(r.before[c], r.after[c])}`).join(', ')}`);
  if (d.length > rows) out.push(`  and ${d.length - rows} more (--limit shows more)`);
  const o = plan.outside.filter((x) => x.type !== 'cancel' && x.type !== 'waiting'), soon = plan.outside.length - o.length;
  if (o.length) out.push('', `Already out in the world and now wrong (${o.length})`, ...letters(o).slice(0, rows * 2));
  if (soon) out.push('', `${soon} message(s) had not been sent yet. They will go out corrected, or not at all.`);
  const idle = plan.idle ?? [], who = Map.groupBy(idle, (e) => e.actor);
  if (idle.length) out.push('', `Looked at something that is different now, and did nothing after it: ${[...who].slice(0, rows).map(([n, all]) => `${n} (${all.slice(0, 5).map((e) => '#' + e.id).join(', ')}${all.length > 5 ? ` and ${all.length - 5} more` : ''})`).join(', ')}.`, 'If doing nothing was a decision, it may be a wrong one now. Retcon does not ask about that.');
  return out.join('\n');
}

/** Everything in a message, and of a corrected one only what is different. */
function whole(o, before, after) {
  const lines = (v, w) => (v && typeof v === 'object' ? Object.entries(v).filter(([k]) => !w || json(v[k]) !== json(w[k])).map(([k, x]) => [k, typeof x === 'string' ? x : json(x)]) : [['', typeof v === 'string' ? v : json(v)]]);
  if (o.type !== 'correct' || typeof before !== 'object' || typeof after !== 'object') return lines(before ?? after).map(([k, v]) => `      ${k}: ${v}`);
  const now = Object.fromEntries(lines(after, before)), was = Object.fromEntries(lines(before, after)), same = lines(before).filter(([k]) => !(k in was) && !(k in now));
  const [a, b] = o.row ? ['was:      ', 'should be:'] : ['said:      ', 'should say:'];
  return [...same.map(([k, v]) => `      ${k}: ${v}`), ...Object.keys({ ...was, ...now }).flatMap((k) => [`      ${k} ${a} ${was[k] ?? 'nothing'}`, `      ${' '.repeat(k.length)} ${b} ${now[k] ?? 'nothing'}`])];
}

/** What is wrong with something that left the building, or was done there. */
export const amiss = (o) => (o.row ? { retract: 'Was done, and should not have been', correct: 'Was done differently', send: 'Was not done' } : { retract: 'Should not have gone out', correct: 'Went out wrong', send: 'Never went out', again: 'Was taken back, but should stand after all' })[o.type];

export const letters = (list, full = false) => list.map((o) => {
  const before = o.before ?? o.sent, after = o.after ?? o.want;
  if (full) return [`  ${amiss(o)}: ${o.kind}${o.row ? ` ${o.row[0] === '[' ? JSON.parse(o.row).join(' ') : o.row}` : ''}${o.action ? ` from #${o.action}` : ''}  [${o.id}]`, ...whole(o, before, after), ...(o.note ? [`      note: ${o.note}`] : [])].join('\n');
  return `  ${amiss(o).replace(/^./, (c) => c.toLowerCase())}: ${o.kind} ${values(before ?? after)}${o.type === 'correct' ? ` → ${values(after)}` : ''}  [${o.id}]`;
});

/** What a repair was asked to do. */
export const what = (c) => [c.remove && `took out ${c.remove.map((x) => '#' + x).join(', ')}`, c.amend && `changed ${Object.keys(c.amend).map((x) => '#' + x).join(', ')}`, c.restore && `put back ${c.restore.map((x) => '#' + x).join(', ')}`,
  c.distrust && `took out everything by ${c.distrust.actor ?? c.distrust.session}${c.distrust.since ? ` since #${c.distrust.since}` : ''}`, c.back != null && `undid repair ${c.back} and later`, c.insert && `added ${c.insert.length}`, c.patch && `new code for ${Object.keys(c.patch).join(', ')}`].filter(Boolean).join(', ');

/** What is left to do. Never says that all is well while something is open. */
export function status(s) {
  const n = (k, one, many = one + 's') => `${k} ${k === 1 ? one : many}`;
  const todo = [s.open && `${n(s.open, 'decision')} to make again`, s.correct && `${n(s.correct, 'message')} to put right`, s.done && `${n(s.done, 'thing')} that ${s.done === 1 ? 'was' : 'were'} done differently`].filter(Boolean);
  return (todo.length ? `Still to do: ${todo.join(', ')}.` : 'Nothing left to put right.') + (s.waiting ? ` ${n(s.waiting, 'message is', 'messages are')} waiting to be sent.` : '') + (s.onHold ? ` ${n(s.onHold, 'message waits', 'messages wait')} for one of those decisions.` : '');
}

/** What a decision does to rows now, where that is not what it did when it was made. */
export const kept = (b, max = 12) => {
  const { rows, error, more = 0 } = b?.kept ?? {};
  if (error) return [`it fails now: ${error}`];
  const out = (rows ?? []).map(({ at, then, now }) => (now === undefined ? `${at}: it no longer writes this row` : now === null ? `${at}: goes away` : then ? `${at}: ${Object.keys(now).filter((c) => json(then[c]) !== json(now[c])).map((c) => `${c} ${change(then[c], now[c])}`).join(', ')}` : `${at}: also writes ${row(now)}`));
  return out.length + more > max ? [...out.slice(0, max), `and ${out.length + more - max} more rows`] : out;
};

const written = (did) => (did.sql || did.steps ? spoken(did) : json(did.payload ?? did));

/** What is different for an open question, in a few lines. */
export function news(h, max = 5) {
  return [...new Set([...(h.brief?.about ? [`where it says: …${h.brief.about}`] : []), ...changed(h, max), ...kept(h.brief, 3).map((l) => 'if it stands, ' + l)])];
}
function changed(h, max) {
  if (!h.brief) return h.because ? contrast(h.because.before, h.because.after, max) : [h.reason];
  return h.brief.seen.flatMap((s) => (!('was' in s) ? [] : [`what it had written itself was corrected: ${change(written(s.was), written(s.did))}`]).concat(s.outcome ? [`${clip(sentence({ name: s.did.sql || s.did.steps ? '@do' : '@effect', input: s.did }))}: ${s.outcome[0].toLowerCase()}${s.outcome.slice(1)}`] : s.back ? [`${clip(spoken(s.did))}: this had been taken out, and is back`] : 'sawBefore' in s ? contrast(s.sawBefore, s.saw, max) : []));
}

/** What to ask an agent whose view of the world has changed. Works as a prompt for any model. */
export function question(h, command) {
  const shell = typeof command === 'string';
  const b = h.brief;
  if (!b) return `Action ${h.id} was repeated as it was, but what it relied on has changed.\n${h.reason ?? ''}\n${contrast(h.because?.before, h.because?.after, 12).join('\n')}`;
  const mine = (s) => s.id === b.decision.action && s.part != null, own = b.seen.findIndex(mine);
  // At the command line a long answer is in the way: what differs is shown in full, the rest by its beginning.
  const told = (v) => { const t = json(v ?? null); return command && t.length > 300 ? `${t.slice(0, 300)}…${shell ? ' (--json shows all of it)' : ''}` : t; };
  const steps = b.seen.map((s, i) => `${own > 0 && i === 0 ? 'Earlier in the same conversation:\n' : ''}${i === own ? 'Right before this decision, in the same transaction:\n' : ''}${i + 1}. ${clip(s.did.sql || s.did.steps ? spoken(s.did) : `${s.did.kind} ${json(s.did.payload)}`, 400)}\n   ${s.outcome ?? `answer: ${told(s.saw)}${s.back ? '\n   this step had been taken out of history when you last decided, and is back' : ''}${s.before ? `\n   you have decided this again just now: ${change(written(s.before), written(s.did))}` : ''}${'was' in s ? `\n   you had written something else here, and it was corrected: ${change(written(s.was), written(s.did))}` : ''}${'sawBefore' in s ? `\n   what is different from what you saw then:${contrast(s.sawBefore, s.saw, 12).map((l) => '\n     ' + l).join('')}` : ''}`}`);
  const d = b.decision, sql = d.step !== 'effect', effect = kept(b);
  // In a transaction every statement goes by its number, and what it only looked at is already in the list above.
  const did = d.input?.steps ? d.input.steps.flatMap((s, i) => (s.sql && !/^\s*(select|set|show|table|values)\b/i.test(s.sql) ? [`\n  statement ${i + 1} of ${d.input.steps.length}: ${spoken(s).trim()}`] : [])).join('') : ' ' + spoken(d.input).trim();
  return [`You are ${b.actor ?? 'an agent'}.${b.task ? ` Your task was: ${b.task}` : ''}`, 'Something you relied on turned out to be wrong, and history has been corrected.' + (command && steps.length > 3 ? ` In short, this is different now:${news(h).map((l) => '\n  ' + l).join('')}\n\n` : ' ') + 'This is what you looked at, with the answers as they should have been at that moment:', ...(b.more ? [`(${b.more} earlier steps without a difference are left out.)`] : []), ...steps, '',
    `At this point you decided to${sql ? ' do this:' + did : ` send this ${d.input.kind}: ${json(d.input.payload)}`}`, '',
    ...(sql && b.kept ? [effect.length ? `As it stands, it does this now, which is not what it did then:${effect.map((l) => '\n  ' + l).join('')}` : 'Done again as it is, it writes exactly what it wrote then. If any of that is wrong now, it stays wrong.', ''] : []),
    ...(b.sent ? ['It has already been sent. Your answer is what it should have been: whoever takes care of messages will then put it right, so do not write a second message about it.', ''] : []),
    ...(b.later ? [`After this you also did the following. ${b.later.length > 1 ? 'Each of them is' : 'It is'} asked about separately if it has to change:${b.later.map((s) => `\n  ${!command && s.next ? `#${s.id} ` : ''}${clip(s.did.sql || s.did.steps ? spoken(s.did) : `${s.did.kind} ${json(s.did.payload)}`, 160)}`).join('')}`, ...(!command && b.later.some((s) => s.next) ? ['Those with a number you did right away, without looking at anything again. Answer them now as well and you are not asked again: "later":{"12":{"verdict":"drop"},"13":{"verdict":"replace","input":{…}}}. Leave out those you want to be asked about.'] : []), ''] : []),
    'Knowing what you know now, would you still do exactly that?',
    ...(command && !shell ? [`Answer with the decide tool: action ${h.id}, and verdict keep, drop or replace. For replace, give the new input.`] : command ? [`Answer with one of these. With --preview, drop and a new input only show what would happen.`, `  ${command} keep`, `  ${command} drop`, `  ${command} '{…}' --reason "…"     (- instead of the braces reads them from standard input)`] : ['Answer with one JSON object: {"verdict":"keep","reason":"…"}, {"verdict":"drop","reason":"…"} or {"verdict":"replace","input":{…},"reason":"…"}.']),
    `If something more had to be done that nobody did then, like telling somebody who was not told, add it: ${command && !shell ? 'as also,' : command ? '--also' : '"also":'} ${shell ? "'" : ''}[{"kind":"email","payload":{…}}] or [{"sql":"INSERT …"}]${shell ? "'" : ''}.`,
    !sql ? `${shell || !command ? 'In the braces' : 'As input'}, give only what changes, by name. The original was: ${json(d.input.payload)}` : `${shell || !command ? 'In the braces' : 'As input'}, give only what changes: a value by its column's name, like {"grams":40}, or by what it says now, like {"merlin":"kestrel"} (a few words of a longer text are enough), or ${d.input?.steps ? 'a whole statement by its number, like {"2.sql":"UPDATE …"}' : 'a whole new statement, {"sql":"UPDATE …"}'}.`].join('\n');
}

export const stamp = (ts) => new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
export const rowDiff = (before, after) => (!before ? `created ${clip(json(after), 200)}` : !after ? `deleted ${clip(json(before), 200)}` : Object.keys(after).filter((c) => before[c] !== after[c]).map((c) => `${c} ${change(before[c], after[c])}`).join(', '));

/** Everything about one action. */
export async function story(rc, a) {
  const versions = await rc.versions(a.id), repairs = versions.length > 1 ? await rc.revisions() : [];
  return [`#${a.id}  ${a.actor}  ${stamp(a.ts)}  ${a.state}${a.error ? `: ${a.error}` : ''}`, sentence(a), a.input != null && `Given    ${json(a.input)}`,
      ...a.ops.filter((x) => x.k !== 's').map((x) => (x.k === 'o' ? `Asked    ${x.name} → ${json(x.r ?? x.e)}` : `${x.k === 'q' ? 'Looked  ' : 'Changed '} ${sentence({ name: '@do', input: x })} ${json(x.p)} → ${x.e ? 'error: ' + x.e : x.k === 'q' ? json(x.r.v).slice(0, 300) : `${x.r.n} row(s)`}`)),
      ...(a.state === 'removed' ? [] : a.changes).map(([t, k, before, after]) => `Row      ${t} ${k}: ${rowDiff(rc.world.named(t, before), rc.world.named(t, after))}`),
      ...(a.effects.length ? await rc.effectRows(`action=${a.id}`) : []).map((e) => `${e.sent == null ? 'To send ' : 'Sent    '} ${e.kind} ${json(e.sent ?? e.want)}${e.sent != null && json(e.sent) !== json(e.want) ? `\n         ${e.want == null ? 'it should not have gone out' : `it should say ${json(e.want)}`}${e.squared !== undefined ? ', and that has been dealt with' : ''}` : ''}${e.note ? `\n         note: ${e.note}` : ''}`),
      ...versions.slice(0, -1).map((v, i) => { const n = versions[i + 1]; if (v.state === n.state && json(v.input) === json(n.input)) return null; const r = repairs.find((x) => x.rev === versions[i + 1].rev); return `Before repair ${r.rev}${r.by ? ` by ${r.by}` : ''}${r.reason ? ` (${r.reason})` : ''}: ${v.state === 'ok' ? '' : `[${v.state}] `}${v.input == null ? sentence(v) : json(v.input)}`; })].filter(Boolean).join('\n');
}

/** What tables there are, without Retcon's own. */
export const tables = (rc) => [...rc.world.tables.values()].map((t) => `${t.name}(${t.cols.map((c, i) => [`${c} ${t.types?.[i] ?? ''}`.trim(), t.key?.length === 1 && t.key[0] === i && 'PRIMARY KEY'].filter(Boolean).join(' ')).join(', ')}${t.key?.length > 1 ? `, PRIMARY KEY(${t.key.map((i) => t.cols[i]).join(', ')})` : ''})`).join('\n') || 'No tables.';

/** A time as a database writes it, which is in UTC here, as a number. */
export const moment = (s) => Date.parse(`${s.slice(0, 23).replace(' ', 'T').replace(/[+Z].*/, '')}Z`);
/** The same, or a moment apart: a log knows when a statement came in, and not to the last digit when its transaction began. */
export const near = (a, b) => same(a, b) || (typeof a === 'string' && typeof b === 'string' && MOMENT.test(a) && MOMENT.test(b) && Math.abs(moment(a) - moment(b)) <= 2000);
const MOMENT = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/;

/** Failures of the same kind are told once. [first, how many] */
const alikes = (failed) => [...Map.groupBy(failed, (x) => `${x.actor} ${x.error}`).values()].map((l) => [l[0], l.length]);

/** What came of making a history from a log. */
export function rebuilt({ done, failed, skipped, differs, close, unknown, missing, rc }, file, now) {
  const few = (list, line, most = 5) => list.slice(0, most).map((x) => `\n  ${line(x)}`).join('') + (list.length > most ? `\n  and ${list.length - most} more` : '');
  return [`Made ${file}. ${done} step${done === 1 ? '' : 's'} from the log ${done === 1 ? 'was' : 'were'} done again, and ${done === 1 ? 'is' : 'are'} its history now.`,
    failed.length && `${failed.length} went another way than in the log, so what follows may not be right:${few(alikes(failed), ([x, n]) => `${x.at ? stamp(x.at) + ' ' : ''}${x.actor}${n > 1 ? `, and ${n - 1} more like it` : ''}: ${clip(x.sql ?? x.steps?.map((s) => s.sql).join('; ') ?? json(x.payload), 120)}\n    ${x.error ?? 'It failed then, and works now.'}`)}`,
    skipped.size && `Left out, because it changes no rows or cannot be done again: ${[...skipped].map(([k, n]) => `${k} (${n})`).join(', ')}.`,
    missing?.length && `${now} also has ${missing.join(', ')}, which the backup did not have and the log does not make. ${file} is without.`,
    unknown?.length && `Not compared: ${unknown.join(', ')}.`,
    differs && (differs.length ? `The log does not explain ${differs.length === 1 ? 'one row as it is' : `${differs.length} rows as they are`} in ${now} today. ${differs.length === 1 ? 'It is' : 'They are'} set to that in one last step, by “not in the log”. A repair does not know what that depends on:${few(differs, ([t, k, a, b]) => `${t} ${k}: ${a && b ? rowDiff(rc.world.named(t, a), rc.world.named(t, b.map((v, i) => (near(a[i], v) ? a[i] : v)))) : a ? 'is gone today' : 'is there today'}`, 10)}` : `Every row is what it is in ${now} today, so the log explains all of it.${close ? ` (In ${close} of them a time is off by a moment.)` : ''}`),
    differs ? `Now correct the mistake in ${file}. ${now} has not been touched.` : 'With --now app.db you would see whether it comes to what your database says today.'].filter(Boolean).join('\n');
}

/** What of a corrected copy goes into the database it came from. */
export function transferred({ changes, left: all }, world, { file, onto, applied, open, marked }) {
  const row = (t, before, after) => rowDiff(world.named(t, before), world.named(t, after)), list = (l, line) => l.slice(0, 40).map((x) => `\n  ${line(x)}`).join('') + (l.length > 40 ? `\n  and ${l.length - 40} more` : '');
  const left = all.filter((x) => !x.deed), deeds = all.filter((x) => x.deed);
  return [changes.length ? `${changes.length} row${changes.length > 1 ? 's' : ''} ${applied ? `corrected in ${onto}` : `would be corrected in ${onto}`}:${list(changes, ([t, k, a, b]) => `${t} ${k}: ${row(t, a, b)}`)}` : `Nothing ${left.length ? 'else ' : ''}to correct in ${onto}.`,
    left.length && `${left.length} ${left.length > 1 ? 'are' : 'is'} left alone, for you to look at:${list(left, (x) => `${x.table} ${x.key}: ${x.why}. In the copy: ${x.was || x.want ? row(x.table, x.was, x.want) : ''}`)}`,
    deeds.length && `${deeds.length} in ${[...new Set(deeds.map((x) => x.table))].join(', ')} say${deeds.length > 1 ? '' : 's'} what was really done, so ${deeds.length > 1 ? 'they stay' : 'it stays'} as ${deeds.length > 1 ? 'they are' : 'it is'}. What to put right about ${deeds.length > 1 ? 'them' : 'it'}: retcon letters ${file}`,
    open && `${open} decision(s) are still open in ${file}.`,
    changes.length && !marked && `Is there a table among them that says what was really done, like messages that were sent or doses that were given? Mark it first, and it stays as it is and goes on the list of letters: retcon happened ${file} ${changes[0][0]}`,
    'What was done there since the copy was made, because of what is wrong now, is not on this list. For that, make the copy again with the log up to today.',
    !applied && changes.length && 'This is only what would happen. Add --apply to make it real.',
    applied && !deeds.length && `Messages that were wrong are still to be put right: retcon letters ${file}`].filter(Boolean).join('\n');
}
