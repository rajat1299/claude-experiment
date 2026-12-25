import { json } from './codec.js';
import { bare, insertParts, nameAt, words } from './sql.js';

/*
 * People correct values, not statements: "the species was merlin". This finds the values in what an action was given,
 * by name, and writes corrected ones back in the place where they came from.
 */

const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const list = (names) => names.map((n) => `"${n}"`).join(', ');
const literal = (v) => (v == null ? 'NULL' : typeof v === 'number' || typeof v === 'bigint' ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : `'${String(typeof v === 'object' ? json(v) : v).replaceAll("'", "''")}'`);

/** What PostgreSQL makes of E'one\\ntwo'. */
const unescape = (t) => t.replace(/\\(?:([0-7]{1,3})|x([0-9a-f]{1,2})|u([0-9a-f]{4})|U([0-9a-f]{8})|([^]))|''/gi, (all, oct, hex, u, U, c) => (oct ? String.fromCharCode(parseInt(oct, 8)) : hex ?? u ?? U ? String.fromCodePoint(parseInt(hex ?? u ?? U, 16)) : c ? { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[c] ?? c : "'"));

/** The one value these words stand for, and how to put another in its place. Null if it is worked out from something else. */
function slot(input, w) {
  const { params } = input;
  // $1::int, ($1::int) and 'x'::text are still that one value.
  for (let n = 0; n < 3; n++) {
    if (w[0]?.t === '(' && w.at(-1).t === ')') w = w.slice(1, -1);
    const cast = w.findIndex((x, i) => x.t === ':' && w[i + 1]?.t === ':');
    if (cast > 0 && w.slice(cast + 2).every((x) => /^\w+$/.test(x.t))) w = w.slice(0, cast);
  }
  const [a, b] = w;
  const put = (key) => (key in Object(params) ? { value: params[key], no: key, set: (say) => (now) => {
    // A list or an object in the place of a text that held one is written as text too, and so is one that no parameter can be.
    const old = params[key], v = say && typeof say === 'object' && !(say instanceof Uint8Array) && (old == null || typeof old !== 'object') && !(Array.isArray(say) && old == null) ? json(say) : say;
    now.params = Array.isArray(now.params) ? now.params.with(key, v) : { ...now.params, [key]: v }; } } : null);
  if (a?.t === '?' && (w.length === 1 || (w.length === 2 && a.own !== undefined))) return Array.isArray(params) ? put(a.q) : null;
  if (w.length === 2 && a.t === '$' && /^\d+$/.test(b.t)) return Array.isArray(params) ? put(b.t - 1) : null;
  if (w.length === 2 && /^[:@$]$/.test(a.t)) return b.t === 'now' ? null : put(b.t in Object(params) ? b.t : a.t + b.t);
  const minus = a?.t === '-' && w.length === 2, x = minus ? b : a;
  if (w.length !== (minus ? 2 : 1)) return null;
  // $$That's all$$ and $q$the same$q$ are texts as well.
  const value = /^\$\w*\$/.test(x.t) ? x.t.replace(/^\$\w*\$|\$\w*\$$/g, '') : /^e'/i.test(x.t) ? unescape(x.t.slice(2, -1)) : /^'/.test(x.t) ? x.t.slice(1, -1).replaceAll("''", "'") : /^\d/.test(x.t) ? (/^\d+$/.test(x.t) && !Number.isSafeInteger(Number(x.t)) ? BigInt((minus ? '-' : '') + x.t) : (minus ? -1 : 1) * Number(x.t)) : x.low === 'null' ? null : x.low === 'true' ? true : x.low === 'false' ? false : undefined;
  // Written back to front, so that places further on in the text stay right.
  return value === undefined ? null : { value, at: a.at, set: (v) => (now) => { now.sql = now.sql.slice(0, a.at) + literal(v) + now.sql.slice(w.at(-1).end); } };
}

/**
 * The values in one statement that have a column's name on them. `cols` gives the columns of a table when the statement does not.
 * What a column is set to goes before what it is compared with. If that still leaves several places for one name, they are told
 * apart by number (id#1, id#2): a correction must never land in another place than the one that was meant.
 */
function inStatement(input, cols) {
  const found = new Map(), out = [];
  const add = (name, w, kind, row) => {
    if (!name || !w.length || (kind === 'set' && w[0].low === 'excluded')) return;
    const s = slot(input, w), list = found.get(name) ?? found.set(name, []).get(name);
    // Comparing two columns gives nobody a value.
    if (!s && kind === 'where' && !w.some((x) => /^(e?'|[\d?$])/i.test(x.t))) return;
    if (s?.no == null || !list.some((x) => x.no === s.no && x.kind === kind)) list.push({ kind, row, ...s });
  };
  // A plain ? is the one after the highest so far.
  let top = -1;
  const w = words(input.sql).map((x, i, all) => (x.t !== '?' ? x : { ...x, q: top = all[i + 1]?.at === x.end && /^\d+$/.test(all[i + 1].t) ? Math.max(top, all[i + 1].t - 1) : top + 1, own: all[i + 1]?.at === x.end && /^\d+$/.test(all[i + 1].t) ? all[i + 1].t - 1 : undefined }));
  for (const x of w) if (x.own !== undefined) x.q = x.own;
  const one = insertParts(input.sql, input.params);
  if (one?.kind === 'values') {
    const names = one.cols ?? cols?.(one.table, true) ?? [], at = input.sql.length - one.tail.length;
    // The same words again, but with their places in the whole statement.
    const many = one.count() > 1;
    let depth = 0, i = 0, row = 1, part = [];
    for (const x of w.filter((y) => y.at > one.at)) {
      if (x.at >= at) break;
      if (x.t === '(' && !depth++) continue;
      const end = x.t === ')' && !--depth;
      if (end || (x.t === ',' && depth === 1)) { add(names[i++], part, 'set', many ? row : undefined); part = []; } else if (depth) part.push(x);
      if (end) { i = 0; row++; }
    }
  }
  // col = value, in SET and in WHERE.
  let kind = 'where';
  const outer = [];
  for (let i = 0; i < w.length; i++) {
    if (w[i].t === '(') outer.push(kind); else if (w[i].t === ')') kind = outer.pop() ?? kind;
    else if (w[i].low === 'set') kind = 'set'; else if (/^(select|from|where|join|on|having|returning|using)$/.test(w[i].low)) kind = 'where';
    const [name, j] = nameAt(w, i);
    if (name == null) continue;
    if (w[j]?.t === '=' && !/^[<>!=]$/.test(w[j - 1].t)) {
      let k = j + 1, depth = 0;
      for (; k < w.length && !(depth === 0 && /^([,;)]|where|and|or|returning|order|limit|from|group|on|when)$/.test(w[k].low)); k++) if (w[k].t === '(') depth++; else if (w[k].t === ')') depth--;
      add(bare(name.split('.').at(-1)), w.slice(j + 1, k), kind);
    }
    i = Math.max(i, j - 1);
  }
  for (const [name, all] of found) {
    const set = all.filter((x) => x.kind === 'set'), mine = set.length ? set : all;
    if (mine.length === 1) { if (mine[0].set) out.push({ name, ...mine[0] }); } else for (const [n, x] of mine.entries()) if (x.set) out.push({ name: `${name}#${x.row ?? n + 1}`, ...x });
  }
  // A parameter without a column's name, as in n = n - $1, goes by its own.
  if (Array.isArray(input.params)) for (const [i, x] of w.entries()) {
    const f = x.t === '?' ? slot(input, [x]) : x.t === '$' && /^\d+$/.test(w[i + 1]?.t) ? slot(input, [x, w[i + 1]]) : null, no = x.t === '?' ? x.q : w[i + 1]?.t - 1;
    if (f && !out.some((o) => o.no === no)) out.push({ name: x.t === '?' ? `?${no + 1}` : `$${no + 1}`, ...f, no });
  }
  else for (const [i, x] of w.entries()) if (/^[:@$]$/.test(x.t) && w[i - 1]?.t !== ':') { const f = slot(input, w.slice(i, i + 2)); if (f && !out.some((o) => o.no === f.no)) out.push({ name: w[i + 1].t, ...f }); }
  // Any other value in the text has no name but itself: 'soy' in a list of VALUES, say.
  const taken = new Set(out.map((x) => x.at)), bareOnes = new Map();
  for (const [i, x] of w.entries()) {
    if (!/^(e?'|\d|\$\w*\$)/i.test(x.t) || /^[$?.]$/.test(w[i - 1]?.t) || (w[i - 1]?.end === x.at && /^[a-z]$/i.test(w[i - 1].t))) continue;
    const f = slot(input, [x]);
    if (f && !taken.has(f.at) && !taken.has(f.at - 1)) (bareOnes.get(x.t) ?? bareOnes.set(x.t, []).get(x.t)).push(f);
  }
  for (const [t, all] of bareOnes) for (const [n, f] of all.entries()) out.push({ name: all.length > 1 ? `${t}#${n + 1}` : t, ...f, nameless: true });
  return out.map(({ kind: k, ...x }) => (void k, x));
}

/** The columns of a table as a statement that does not name them means them (`given`), or as rows are written down. */
export const columnsOf = (world) => (name, given) => { const t = world.find(name); return given && t?.auto === 'rowid' ? t.cols.filter((c) => c !== 'rowid') : t?.cols; };

/** A name without the number of its statement or its place. */
export const bareName = (n) => n.replace(/^\d+\./, '').replace(/#\d+$/, '');

/** The rows another program changed, and which columns of each. */
const rowsOf = (action, cols) => action.changes.filter((c) => c[3]).map(([t, k, before, after]) => ({ at: `${t} ${k}`, cols: cols(t), before, after }));
const setBy = (r) => r.cols.filter((_, i) => !r.before || json(r.before[i]) !== json(r.after[i]));

/** The same for a change by another program: [{ at: 'orders 17', name, value }]. */
export const outsideFields = (action, cols) => rowsOf(action, cols).flatMap((r) => setBy(r).map((name) => ({ at: r.at, name, value: name in Object(action.input?.[r.at]) ? action.input[r.at][name] : r.after[r.cols.indexOf(name)] })));

/** The named values in what an action was given: [{ name, value, set }]. */
export function fields(name, input, cols) {
  if (name === '@do' || name === '@look') return typeof input?.sql === 'string' ? inStatement(input, cols) : [];
  if (name === '@tx') {
    // What the transaction wrote goes by its own name if there is only one of that name, and by the number of its statement otherwise.
    const all = (input?.steps ?? []).flatMap((s, i) => (s.sql ? inStatement({ params: [], ...s }, cols).map((f) => ({ ...f, i, writes: /^\s*(insert|update|delete|merge|with)\b/i.test(s.sql) })) : []));
    return all.map(({ i, writes, set, no, ...f }) => ({ ...f, full: `${i + 1}.${f.name}`, name: writes && !/^[$?]/.test(f.name) && all.filter((x) => x.writes && x.name === f.name).length === 1 ? f.name : `${i + 1}.${f.name}`, set: (v) => (now) => { const s = { ...now.steps[i] }; set(v)(s); now.steps = now.steps.with(i, s); } }));
  }
  const box = name === '@effect' ? input?.payload : input;
  if (name === '@outside' || !plain(box)) return [];
  return Object.entries(box).map(([k, value]) => ({ name: k, value, set: (v) => (now) => { if (name === '@effect') now.payload = { ...now.payload, [k]: v }; else now[k] = v; } }));
}

/** "It said soy": the one place with that value, for those who do not know what it is called. */
function byValue(has, k, { id }, step) {
  if (!step || has.some((x) => bareName(x.name) === k)) return undefined;
  const all = has.filter((x) => x.value != null && String(x.value) === k);
  if (all.length > 1) throw new Error(`"${k}" is in ${all.length} places of action ${id}. Say which one: ${all.slice(0, 12).map((x) => `"${x.full ?? x.name}"`).join(', ')}${all.length > 12 ? ', …' : ''}. "${k}#*" is all of them.`);
  return all[0];
}

/** "Where it says bare wood": the one longer text with those words in it, for those who do not want to write it all again. */
function byWords(has, k, v, { id }, step) {
  if (!step || k.length < 3 || typeof v !== 'string') return undefined;
  const all = has.filter((x) => typeof x.value === 'string' && x.value.includes(k));
  if (all.length > 1) throw new Error(`"${k}" is in ${all.length} texts of action ${id}. Give more of the words around it, so that only one fits: ${all.slice(0, 6).map((x) => around(x.value, k)).join(', ')}${all.length > 6 ? ', …' : ''}.`);
  return all[0];
}
const around = (text, k) => { const i = text.indexOf(k), from = Math.max(0, i - 30), to = i + k.length + 30; return json((from ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '')); };

/**
 * What an action would have been given, with some of it corrected. `say` is either in the shape of the original,
 * or just names and values. Anything that finds no place is refused: nobody should read "Done" when nothing changed.
 */
export function corrected(action, say, cols) {
  const { id, name, input } = action;
  if (name === '@outside') return outside(action, say, cols);
  if (!plain(say) || !plain(input)) return say;
  // One whole statement of a transaction: { "4.sql": "…", "4.params": […] }.
  const parts = name === '@tx' ? Object.keys(say).filter((k) => /^\d+\.(sql|params)$/.test(k)) : [];
  if (parts.length) {
    const steps = [...input.steps], rest = Object.fromEntries(Object.entries(say).filter(([k]) => !parts.includes(k)));
    for (const k of parts) {
      const [n, what] = k.split('.');
      if (!steps[n - 1]?.sql) throw new Error(`Action ${id} has no statement ${n}. It has ${steps.length}.`);
      steps[n - 1] = { ...steps[n - 1], ...(what === 'sql' && !(`${n}.params` in say) && { params: [] }), [what]: say[k], ...(steps[n - 1].fails && { fails: undefined }) };
    }
    const now = { ...input, steps };
    return Object.keys(rest).length ? corrected({ ...action, input: now }, rest, cols) : now;
  }
  const step = name[0] === '@', whole = name === '@effect' ? ['kind', 'payload', 'key'] : name === '@tx' ? ['steps'] : ['sql', 'params'];
  if (step && Object.keys(say).some((k) => whole.includes(k))) {
    const odd = Object.keys(say).filter((k) => !whole.includes(k));
    if (odd.length) throw new Error(`Give either ${list(whole.slice(0, 2))} or single values, not both.`);
    if (name === '@effect') return { ...input, ...say, ...(plain(input.payload) && plain(say.payload) && { payload: { ...input.payload, ...say.payload } }) };
    return { ...input, ...(typeof say.sql === 'string' && say.sql !== input.sql ? { params: [] } : {}), ...say };
  }
  const has = fields(name, input, cols), now = { ...input }, to = new Map();
  for (const [k, v] of Object.entries(say)) {
    // night#* is every night in it, and 2027-06-11#* is every place with that value.
    if (step && k.endsWith('#*')) {
      const n = k.slice(0, -2), every = has.filter((x) => bareName(x.name) === n), all = every.length ? every : has.filter((x) => x.value != null && String(x.value) === n);
      if (!all.length) throw new Error(`Action ${id} was not given "${n}".`);
      for (const f of all) to.set(f, v);
      continue;
    }
    const f = has.find((x) => x.name === k || x.full === k) ?? has.find((x) => x.name.toLowerCase() === k.toLowerCase()) ?? byValue(has, k, action, step);
    if (!f && !step) {
      // Nobody should read "Done" after a slip of the pen. Something really new can be added along with everything else.
      const left = Object.keys(input).filter((x) => !(x in say));
      if (left.length) throw new Error(`Action ${id} was not given "${k}". It was given ${list(Object.keys(input))}. To add something new, give all of those as well.`);
      now[k] = v; continue;
    }
    const many = f ? [] : has.filter((x) => bareName(x.name) === k);
    const text = f || many.length ? null : byWords(has, k, v, action, step);
    if (text) { to.set(text, String(to.get(text) ?? text.value).replaceAll(k, () => v)); continue; }
    if (many.length) throw new Error(`"${k}" is in ${many.length} places of action ${id}. Say which one: ${many.slice(0, 12).map((x) => `"${x.name}" (now ${json(x.value)})`).join(', ')}${many.length > 12 ? ', …' : ''}. "${k}#*" is all of them.`);
    if (!f) throw new Error(`Action ${id} was not given "${k}". ${has.length ? `It was given ${list([...has.filter((x) => !x.nameless), ...has.filter((x) => x.nameless)].slice(0, 30).map((x) => x.name))}.` : 'None of its values has a name.'}${step && name !== '@effect' ? ` To change the statement itself, give ${name === '@tx' ? '{"3.sql": "…", "3.params": […]} for the third one, for example' : '{"sql": "…", "params": […]}'}.` : ''}`);
    to.set(f, v);
  }
  // Back to front, so that places further on in a statement stay right.
  for (const [f, v] of [...to].sort(([a], [b]) => (b.at ?? -1) - (a.at ?? -1))) f.set(typeof f.value === 'number' && typeof v === 'string' && /^-?\d{1,15}(\.\d+)?$/.test(v) ? Number(v) : v)(now); // a number stays one
  return now;
}

/** Someone else's change has no input, only rows. What it should have been is written down by row: { "orders 17": { price: 3 } }. */
function outside(action, say, cols) {
  const rows = rowsOf(action, cols), names = setBy;
  if (!plain(say) || 'sql' in say) throw new Error(`Action ${action.id} was a change by another program, so there is no statement to replace. Say what the values should have been, for example {"${rows[0] ? names(rows[0]).at(-1) : 'price'}": …}, or take it out.`);
  const out = structuredClone(action.input ?? {}), flat = (v) => (v && typeof v === 'object' && !(v instanceof Uint8Array) ? json(v) : v);
  for (const [k, v] of Object.entries(say)) {
    const row = rows.find((r) => r.at === k);
    if (row && plain(v)) {
      for (const c of Object.keys(v)) if (!row.cols.includes(c)) throw new Error(`${k} has no column "${c}".`);
      out[k] = { ...out[k], ...Object.fromEntries(Object.entries(v).map(([c, x]) => [c, flat(x)])) };
      continue;
    }
    const mine = rows.filter((r) => names(r).includes(k));
    if (!mine.length) throw new Error(`Action ${action.id} did not set "${k}". It set ${list([...new Set(rows.flatMap(names))])}.`);
    if (mine.length > 1) throw new Error(`Action ${action.id} set "${k}" in ${mine.length} rows. Say which: {"${mine[0].at}": {"${k}": …}}.`);
    out[mine[0].at] = { ...out[mine[0].at], [k]: flat(v) };
  }
  return out;
}

/** Values that were corrected in one place and still stand somewhere else in the same input: probably forgotten. [{ value, name }] */
export function leftovers(name, was, now, cols) {
  const a = fields(name, was, cols), b = new Map(fields(name, now, cols).map((f) => [f.name, f.value])), text = (v) => String(v).toLowerCase();
  const gone = new Set(a.filter((f) => f.value != null && b.has(f.name) && text(b.get(f.name)) !== text(f.value)).map((f) => text(f.value)));
  // A 1 or a yes is in everything.
  return [...b].filter(([k, v]) => v != null && typeof v !== 'object' && text(v).length > 2 && gone.has(text(v)) && a.some((f) => f.name === k)).map(([k, value]) => ({ name: k, value }));
}
