import { createHash } from 'node:crypto';
import { dump } from './codec.js';
import { pause } from './pause.js';
import { TOKEN, insertParts, onlyOne, sameBag, words } from './sql.js';

const q = (n) => '"' + String(n).replaceAll('"', '""') + '"';
const lit = (s) => "'" + String(s).replaceAll("'", "''") + "'";
const CLOCKS = /^(clock_timestamp|statement_timestamp|timeofday|random|random_normal|gen_random_uuid|uuidv4|uuidv7|uuid_generate_v\w+|txid_current|pg_current_xact_id|localtime|localtimestamp|current_time)$/i;
const SESSION = /^(set_config|nextval|setval|lastval|currval|pg_notify|dblink\w*|lo_\w+|pg_(try_)?advisory\w*|pg_backend_pid|pg_terminate_backend|pg_cancel_backend|pg_sleep\w*|(table|query|cursor|schema|database)_to_xml\w*)$/i;
// A default that is simply this moment. _retcon_then takes care of those.
const NOW = /^\(*(now\(\)|transaction_timestamp\(\)|CURRENT_TIMESTAMP|CURRENT_DATE|LOCALTIMESTAMP)\)*(::[a-z ]+)?$/;
const PLAIN = new Set(['text', 'character varying', 'character', 'smallint', 'integer', 'bigint', 'numeric', 'double precision', 'uuid']);
const NUMBERS = new Set(['smallint', 'integer', 'bigint', 'oid', 'real', 'double precision']);

// Changes are numbered by the server's own log position: a sequence of ours would show up in other programs' lastval().
const LOG = `
CREATE TABLE IF NOT EXISTS _retcon_meta(key text PRIMARY KEY, value text);
CREATE TABLE IF NOT EXISTS _retcon_log(
  id bigint NOT NULL, rev bigint NOT NULL DEFAULT 0, ended bigint,
  pos double precision NOT NULL, ts bigint NOT NULL, actor text, session text, name text NOT NULL, input text, code text,
  state text NOT NULL, error text, result text,
  tables text NOT NULL, ops text NOT NULL, changes text NOT NULL, pins text NOT NULL, effects text NOT NULL, note text, held text,
  PRIMARY KEY(id, rev));
CREATE INDEX IF NOT EXISTS _retcon_log_now ON _retcon_log(pos) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS _retcon_log_session ON _retcon_log(session) WHERE session IS NOT NULL;
CREATE TABLE IF NOT EXISTS _retcon_effects(
  id text PRIMARY KEY, action bigint NOT NULL, kind text NOT NULL, want text, sent text, held int NOT NULL DEFAULT 0, note text, squared text, rowid bigint GENERATED ALWAYS AS IDENTITY);
CREATE TABLE IF NOT EXISTS _retcon_revisions(
  rev bigint PRIMARY KEY, ts bigint NOT NULL, by text, reason text, change text NOT NULL, stats text NOT NULL, entries text NOT NULL);
CREATE TABLE IF NOT EXISTS _retcon_changes(seq pg_lsn NOT NULL DEFAULT pg_current_wal_insert_lsn(), tbl text NOT NULL, op text NOT NULL, o text, n text, tx xid8 NOT NULL DEFAULT pg_current_xact_id(), at timestamptz NOT NULL DEFAULT now(), who text DEFAULT nullif(current_setting('application_name'), 'retcon'));
CREATE TABLE IF NOT EXISTS _retcon_pins(seq pg_lsn NOT NULL DEFAULT pg_current_wal_insert_lsn(), given boolean NOT NULL, tbl text NOT NULL, vals jsonb NOT NULL);`;

/** The functions behind the triggers. Text forms are fixed here so that every program's changes are written the same way. */
const functions = (home) => {
  const plain = `SET datestyle TO 'ISO, YMD' SET intervalstyle TO 'postgres' SET bytea_output TO 'hex' SET extra_float_digits TO 1`;
  return `
CREATE OR REPLACE FUNCTION ${home}._retcon_now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('retcon.now', true), '')::timestamptz, pg_catalog.now()) $$;
CREATE OR REPLACE FUNCTION ${home}._retcon_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ${home}, pg_catalog, pg_temp SET timezone TO 'UTC' ${plain} AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    EXECUTE format('INSERT INTO ${home}._retcon_changes(tbl,op,o) SELECT %L, ''DELETE'', (t.*)::text FROM ONLY %I.%I t', TG_ARGV[0], TG_TABLE_SCHEMA, TG_TABLE_NAME);
  ELSE
    INSERT INTO ${home}._retcon_changes(tbl,op,o,n) VALUES(TG_ARGV[0], TG_OP, CASE WHEN TG_OP <> 'INSERT' THEN OLD::text END, CASE WHEN TG_OP <> 'DELETE' THEN NEW::text END);
  END IF;
  RETURN NULL;
END $$;
-- Values the database makes up by itself (serial ids, random uuids). Written down the first time, handed back in the same order on a replay.
CREATE OR REPLACE FUNCTION ${home}._retcon_auto() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ${home}, pg_catalog, pg_temp ${plain} AS $$
DECLARE mine jsonb := to_jsonb(NEW); made jsonb := '{}'; old jsonb; col text; auto boolean; named jsonb := nullif(current_setting('retcon.given', true), '')::jsonb;
BEGIN
  FOR i IN 1 .. (TG_NARGS - 1) / 2 LOOP
    col := TG_ARGV[i * 2 - 1];
    IF TG_ARGV[i * 2] = '' AND named->'on' ? TG_ARGV[0] THEN auto := NOT named->'cols' ? col;
    ELSIF TG_ARGV[i * 2] = '' THEN auto := position((mine->>col) IN current_setting('retcon.said', true)) = 0;
    ELSE BEGIN auto := (mine->>col)::bigint = currval(TG_ARGV[i * 2]::regclass); EXCEPTION WHEN OTHERS THEN auto := false; END; END IF;
    IF auto THEN made := made || jsonb_build_object(col, mine->>col); END IF;
  END LOOP;
  IF current_setting('retcon.mode', true) = 'replay' THEN
    DELETE FROM _retcon_pins WHERE seq = (SELECT min(seq) FROM _retcon_pins WHERE given AND tbl = TG_ARGV[0]) RETURNING vals INTO old;
    FOR col IN SELECT jsonb_object_keys(made) LOOP IF old ? col THEN made := made || jsonb_build_object(col, old->>col); END IF; END LOOP;
    NEW := jsonb_populate_record(NEW, made);
  END IF;
  INSERT INTO _retcon_pins(given,tbl,vals) VALUES(false, TG_ARGV[0], made);
  RETURN NEW;
END $$;
-- On a replay, "now" is the moment the action first ran, wherever it comes from: a default, a trigger, a statement.
CREATE OR REPLACE FUNCTION ${home}._retcon_then() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mine jsonb := to_jsonb(NEW); was jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}' END; at timestamptz := current_setting('retcon.now')::timestamptz; said text := current_setting('retcon.said', true); fix jsonb := '{}'; v text;
BEGIN
  FOR i IN 0 .. TG_NARGS / 2 - 1 LOOP
    v := mine->>TG_ARGV[i * 2];
    CONTINUE WHEN v IS NULL OR v IS NOT DISTINCT FROM was->>TG_ARGV[i * 2];
    IF TG_ARGV[i * 2 + 1] LIKE 'time w%' THEN
      IF v::timetz = now()::time::timetz OR v::timetz = now()::timetz THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], CASE WHEN TG_ARGV[i * 2 + 1] LIKE '%without%' THEN to_jsonb(at::time) ELSE to_jsonb(at::timetz) END); END IF;
      CONTINUE;
    END IF;
    IF TG_ARGV[i * 2 + 1] <> 'date' AND v = to_jsonb(jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[i * 2], now())))->>TG_ARGV[i * 2] THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], at); CONTINUE; END IF;
    IF TG_ARGV[i * 2 + 1] = 'timestamp with time zone' AND v::timestamptz = now() THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], at);
    ELSIF TG_ARGV[i * 2 + 1] = 'timestamp without time zone' AND v::timestamp = now()::timestamp THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], at::timestamp);
    ELSIF TG_ARGV[i * 2 + 1] = 'timestamp without time zone' AND v::timestamp = now() AT TIME ZONE 'UTC' THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], at AT TIME ZONE 'UTC');
    ELSIF TG_ARGV[i * 2 + 1] = 'date' AND v::date = current_date AND position(v IN said) = 0 THEN fix := fix || jsonb_build_object(TG_ARGV[i * 2], at::date);
    END IF;
  END LOOP;
  IF fix <> '{}' THEN NEW := jsonb_populate_record(NEW, fix); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ${home}._retcon_auto() FROM PUBLIC;`;
};

/** `(a,"b ""c""",,)`: how Postgres writes a whole row as text. Exact for every type, so it is what Retcon stores. */
export function unrow(s) {
  const out = [];
  let v = '', any = false, quoted = false;
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '\\') v += s[++i];
      else if (c !== '"') v += c;
      else if (s[i + 1] === '"') { v += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = any = true;
    else if (c === ',' || i === s.length - 1) { out.push(any || v ? v : null); v = ''; any = false; }
    else v += c === '\\' ? s[++i] : c;
  }
  return out;
}
const row = (img) => '(' + img.map((v) => (v == null ? '' : '"' + (typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll('\\', '\\\\').replaceAll('"', '""') + '"')).join(',') + ')';

const md5 = (args) => createHash('md5').update(args.map((a) => a + '\0').join('')).digest('hex');
/** Is this a call with one argument? */
const lone = (sql, from) => { let depth = 0, n = 1; for (const w of words(sql.slice(from)).slice(1)) { if (w.t === '(') depth++; else if (w.t === ')' && !--depth) return n === 1; else if (w.t === ',' && depth === 1) n++; } return false; };

/** The settings that a statement makes, by name. */
export const settingsIn = (sql) => [...sql.matchAll(/^\s*(?:re)?set\s+(?:session\s+|local\s+)?(time\s+zone|"?[\w.]+"?)|\bset_config\s*\(\s*'([\w.]+)'/gi)].map((m) => (m[2] ?? m[1]).replaceAll('"', '').toLowerCase()).map((n) => (/^time\s*zone/.test(n) ? 'timezone' : n));

/** Postgres, seen the same way as World sees SQLite. Rows are arrays of text in column order. */
export class PgWorld {
  constructor(raw) { this.raw = raw; this.base = new Map(); this.tables = new Map(); this.touched = new Map(); this.triggers = []; this.claimed = new Map(); }

  async loadSchema() {
    const { raw } = this;
    this.touched.clear();
    this.tables.clear();
    this.home ??= q((await raw.all('SELECT current_schema()')).rows[0][0]);
    this.number ??= (await raw.all("SELECT current_setting('server_version_num')::int")).rows[0][0];
    if (this.number < 160000) throw new Error('Retcon needs PostgreSQL 16 or newer.');
    // Defaults that come out differently each time.
    this.moody ??= new RegExp(`\\b(${(await raw.all("SELECT DISTINCT proname FROM pg_proc WHERE provolatile='v' AND pronamespace='pg_catalog'::regnamespace AND proname ~ '^\\w+$'")).rows.map((x) => x[0]).join('|')}|uuid_generate_\\w+|now|transaction_timestamp|statement_timestamp)\\(|\\b(CURRENT_|LOCALTIME)`);
    const rels = (await this.utc(`SELECT c.oid::int, CASE WHEN n.nspname=current_schema() THEN c.relname ELSE n.nspname||'.'||c.relname END, n.nspname, c.relname, c.relkind,
        (SELECT json_agg(json_build_array(a.attname, format_type(a.atttypid,a.atttypmod), a.attgenerated, a.attidentity, coalesce(pg_get_expr(d.adbin,d.adrelid), (SELECT y.typdefault FROM pg_type y WHERE y.oid=a.atttypid AND y.typtype='d')), pg_get_serial_sequence(quote_ident(n.nspname)||'.'||quote_ident(c.relname), a.attname), format_type(a.atttypid,NULL), NOT a.attnotnull, CASE WHEN a.atthasmissing THEN (a.attmissingval::text::text[])[1] END, (SELECT quote_ident(sn.nspname)||'.'||quote_ident(s.relname) FROM pg_depend x JOIN pg_class s ON s.oid=x.refobjid AND s.relkind='S' JOIN pg_namespace sn ON sn.oid=s.relnamespace WHERE x.classid='pg_attrdef'::regclass AND x.objid=d.oid AND x.refclassid='pg_class'::regclass LIMIT 1)) ORDER BY a.attnum)
           FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
        (SELECT json_agg((SELECT a.attname FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum=k) ORDER BY o) FROM pg_index i, unnest(i.indkey) WITH ORDINALITY u(k,o) WHERE i.indrelid=c.oid AND i.indisprimary),
        (SELECT json_agg(p.relid::oid::int) FROM pg_partition_tree(c.oid) p WHERE c.relkind='p' AND p.isleaf),
        EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgname !~ '^[ ~]?_retcon_'),
        (SELECT json_agg(CASE WHEN NOT i.indnullsnotdistinct AND i.indpred IS NULL AND i.indexprs IS NULL AND NOT i.indisexclusion THEN (SELECT json_agg((SELECT a.attname FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum=k) ORDER BY o) FROM unnest(i.indkey) WITH ORDINALITY u(k,o) WHERE o<=i.indnkeyatts) END) FROM pg_index i WHERE i.indrelid=c.oid AND (i.indisunique OR i.indisexclusion)),
        (SELECT json_agg(a.attname) FROM pg_attribute a JOIN pg_collation l ON l.oid=a.attcollation WHERE a.attrelid=c.oid AND NOT l.collisdeterministic), c.relispartition,
        (SELECT string_agg(pg_get_constraintdef(k.oid), ' ') FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='c')
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relname !~ '^_retcon_'
        AND NOT EXISTS(SELECT 1 FROM pg_depend x WHERE x.classid='pg_class'::regclass AND x.objid=c.oid AND x.deptype='e')
      ORDER BY 2`)).rows;
    // The database's own functions that can answer differently each time.
    const named = (rows) => (rows.length ? new RegExp(`\\b(${rows.map((r) => r[0].replace(/[^\w]/g, '.')).join('|')})\\\\?"?\\s*\\(`, 'i') : null);
    const own = (await raw.all("SELECT DISTINCT p.proname, p.provolatile='v' AND (l.lanname NOT IN ('sql','plpgsql') OR p.prosrc ~* '\\m(random|gen_random|nextval|clock_timestamp|uuid_generate|timeofday)') FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.provolatile<>'i' AND p.prokind IN ('f','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND p.proname !~ '^_retcon_' AND p.prorettype<>'trigger'::regtype")).rows;
    this.own = named(own);
    // Settings that functions and triggers look at or make.
    this.sets = (await raw.all("SELECT DISTINCT lower(m[1]) FROM pg_proc, regexp_matches(prosrc, '\\m(?:set_config|current_setting)\\s*\\(\\s*''([\\w.]+)''', 'gi') m WHERE oid >= 16384 AND proname !~ '^_retcon_'")).rows.map((r) => r[0]);
    // Of those, the ones that make something up. The others work it out from what they read, and do so again.
    const fancy = named(own.filter((r) => r[1]));
    const always = new Set((await raw.all("SELECT tgrelid::int FROM pg_trigger WHERE tgenabled IN ('A','R') AND NOT tgisinternal AND tgname !~ '^[ ~]?_retcon_'")).rows.map((r) => r[0]));
    // Triggers that make something up themselves. Defaults that do are taken care of, but nobody can see inside a function.
    this.warnings = (await raw.all("SELECT t.tgrelid::regclass::text, t.tgname, (regexp_match(p.prosrc, '\\m(nextval|clock_timestamp|statement_timestamp|timeofday|random|gen_random_uuid)\\s*\\(', 'i'))[1] FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND t.tgname !~ '^[ ~]?_retcon_' AND p.prosrc ~* '\\m(nextval|clock_timestamp|statement_timestamp|timeofday|random|gen_random_uuid)\\s*\\('")).rows.map(([t, name, f]) => `The trigger ${name} on ${t} uses ${f}(). When a repair does an action over, that gives another value than the first time.`);
    const byOid = new Map();
    // Without a primary key rows cannot be told apart.
    this.unwatched = new Map();
    this.byName = new Map();
    for (const [oid, name, schema, rel, kind, cols, pk, , busy, unique, loose, part, checks] of rels) {
      if (kind === 'p') continue;
      if (!pk) { this.unwatched.set(name, 'it has no primary key to tell its rows apart'); continue; }
      if (always.has(oid)) { this.unwatched.set(name, 'it has a trigger that is enabled as ALWAYS or REPLICA, which would also run while a repair puts rows in place'); continue; }
      const names = cols.map((c) => c[0]);
      const t = {
        name, schema, rel, oid, full: `${q(schema)}.${q(rel)}`, cols: names, types: cols.map((c) => c[1]), fills: cols.map((c) => [c[7] && !c[2] && !c[3] && !c[4], c[8]]), base: cols.map((c) => c[6]), said: cols.map((c) => c[4]),
        stored: names.filter((_, i) => !cols[i][2]), key: (pk ?? []).map((c) => names.indexOf(c)), busy,
        // Columns the database fills in by itself: [column, sequence or '' for a random value].
        made: cols.filter((c) => c[3] || (!c[2] && (this.moody.test(c[4] ?? '') || fancy?.test(c[4] ?? '')) && !NOW.test(c[4]))).map((c) => [c[0], c[3] ? c[5] : /^nextval\('[^']*'::regclass\)(::\w+)?$/.test(c[4]) ? c[9] ?? '' : '']),
        part, checks,
      };
      t.unique = (unique ?? []).map((u) => u && u.map((c) => names.indexOf(c)));
      t.plain = (i) => PLAIN.has(t.base[i]) && !loose?.includes(names[i]);
      t.auto = t.key.length === 1 && t.made.some(([c, s]) => s && c === names[t.key[0]]) ? names[t.key[0]] : null;
      t.stamps = names.flatMap((c, i) => (/^(time|date)/.test(t.base[i]) && !cols[i][2] ? [c, t.base[i]] : []));
      this.tables.set(name, t);
      byOid.set(oid, name);
      this.byName.set(schema + '\0' + rel, [name]);
    }
    for (const [, , schema, rel, kind, , , leaves] of rels) if (kind === 'p') this.byName.set(schema + '\0' + rel, (leaves ?? []).map((o) => byOid.get(o)).filter(Boolean));
    const links = (await raw.all(`SELECT conrelid::int, confrelid::int, confdeltype, confupdtype, (SELECT json_agg(attname ORDER BY o) FROM unnest(conkey) WITH ORDINALITY u(k,o) JOIN pg_attribute ON attrelid=conrelid AND attnum=k), (SELECT json_agg(attname ORDER BY o) FROM unnest(confkey) WITH ORDINALITY u(k,o) JOIN pg_attribute ON attrelid=confrelid AND attnum=k), conparentid=0 FROM pg_constraint WHERE contype='f'`)).rows;
    this.links = links.map(([c, p, del, upd, from, to]) => ({ child: byOid.get(c), parent: byOid.get(p), cascades: /[cnd]/.test(del + upd), from, to })).filter((l) => l.child && l.parent);
    // Whole constraints, where a partitioned table is one table.
    const whole = new Map(rels.map(([oid, name, schema, rel, kind, , , leaves]) => [oid, { name, full: `${kind === 'p' ? '' : 'ONLY '}${q(schema)}.${q(rel)}`, has: kind === 'p' ? (leaves ?? []).map((o) => byOid.get(o)) : [name] }]));
    this.fks = links.filter(([c, p, , , , , top]) => top && whole.has(c) && whole.has(p)).map(([c, p, , , from, to]) => ({ child: whole.get(c), parent: whole.get(p), from, to }));
    // Checks that wait until the end of a transaction.
    this.deferred = (await raw.all("SELECT DISTINCT n.nspname, c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.condeferred")).rows.map(([a, b]) => `${q(a)}.${q(b)}`);
    this.prompt = (await raw.all("SELECT DISTINCT n.nspname, c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.condeferrable AND NOT c.condeferred")).rows.map(([a, b]) => `${q(a)}.${q(b)}`);
    this.redefer = 'SET CONSTRAINTS ALL DEFERRED;' + (this.prompt.length ? ` SET CONSTRAINTS ${this.prompt.join(', ')} IMMEDIATE;` : '');
    for (const t of this.tables.values()) t.busy ||= !!t.checks && !!this.own?.test(t.checks);
  }

  /** Postgres writes times in the time zone of whoever asks. Rows are kept in UTC. */
  async utc(sql, params) {
    const zone = (z) => this.raw.all("SELECT set_config('TimeZone', $1, false)", [z]);
    const mine = this.raw.params.TimeZone;
    if (/^(etc\/)?utc$/i.test(mine)) return this.raw.all(sql, params);
    await zone('UTC');
    const r = await this.raw.all(sql, params).catch(async (e) => { await zone(mine).catch(() => {}); throw e; });
    await zone(mine);
    return r;
  }

  find(name) { const exact = this.tables.get(name); if (exact) return exact; const n = name.toLowerCase(), hits = [...this.tables.values()].filter((t) => t.name.toLowerCase() === n || `${t.schema}.${t.rel}`.toLowerCase() === n); return hits.length === 1 ? hits[0] : undefined; }

  /** What old rows and old statements depend on: columns in order, and code that runs by itself. */
  async shape() {
    const code = (await this.raw.all(`SELECT 'trigger', n.nspname||'.'||c.relname, pg_get_triggerdef(t.oid)||' '||t.tgenabled::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND t.tgname !~ '^[ ~]?_retcon_'
      UNION ALL SELECT 'view', schemaname||'.'||viewname, definition FROM pg_views WHERE schemaname NOT IN ('pg_catalog','information_schema')
      UNION ALL SELECT 'function', p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.oid >= 16384 AND p.prokind IN ('f','p') AND p.proname !~ '^_retcon_' AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid='pg_proc'::regclass AND x.objid=p.oid AND x.deptype='e') ORDER BY 1,2,3`)).rows;
    // What a row must be like, and which columns say so.
    const rules = Map.groupBy((await this.raw.all(`SELECT conrelid::int, pg_get_constraintdef(c.oid), (SELECT json_agg(a.attname) FROM pg_attribute a WHERE a.attrelid=conrelid AND a.attnum=ANY(conkey)) FROM pg_constraint c WHERE contype IN ('c','f','u','x') AND conrelid<>0
      UNION ALL SELECT indrelid::int, pg_get_indexdef(indexrelid), (SELECT json_agg(a.attname) FROM pg_attribute a WHERE a.attrelid=indrelid AND a.attnum=ANY(indkey)) FROM pg_index WHERE indisunique AND NOT indisprimary AND indexrelid>=16384 AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid=indexrelid)
      UNION ALL SELECT inhrelid::int, 'part of '||inhparent::regclass||' '||coalesce(pg_get_expr((SELECT relpartbound FROM pg_class WHERE oid=inhrelid), inhrelid),''), NULL FROM pg_inherits ORDER BY 1,2`)).rows, (r) => r[0]);
    return { tables: Object.fromEntries([...this.tables.values()].map((t) => [t.name, { cols: t.cols, types: t.types, key: t.key, fills: t.fills.map(([free], i) => [free, t.said[i]]), rules: (rules.get(t.oid) ?? []).map((r) => r.slice(1)) }])), code: code.map(([k, on, def]) => [k, this.byName.get(on.replace('.', '\0'))?.[0] ?? on, def]) };
  }
  async capturing(names) {
    const on = new Set((await this.raw.all("SELECT tgrelid::int FROM pg_trigger WHERE tgname=' _retcon_c' AND tgenabled <> 'D'")).rows.map((r) => r[0]));
    return names.every((n) => on.has(this.tables.get(n).oid));
  }
  async fill(t, i) { const [free, d] = t.fills[i]; return d ?? (free ? null : undefined); }
  async filled(t, from, fills) { return this.grab(t, `WHERE ${fills.map((_, k) => `x.${q(t.cols[from + k])}::text IS DISTINCT FROM $${k + 1}::text::${t.types[from + k]}::text`).join(' OR ')}`, fills); }
  /** Rows as images. */
  async grab(t, rest = '', params = []) { return (await this.utc(`SELECT (x.*)::text FROM ONLY ${t.full} x ${rest}`, params)).rows.map((r) => unrow(r[0])); }
  /** The row with the same key as this one, as it is now. */
  async row(name, img) { const t = this.tables.get(name); return (await this.grab(t, `WHERE ${t.key.map((i, k) => `x.${q(t.cols[i])} = $${k + 1}::text::${t.types[i]}`).join(' AND ')}`, t.key.map((i) => img[i])))[0] ?? null; }

  async fingerprint() {
    return (await this.raw.all(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
      SELECT concat_ws(' ',c.oid,c.relname,a.attnum,a.attname,a.atttypid,a.atttypmod,a.attidentity,a.attnotnull,(SELECT d.xmin FROM pg_attrdef d WHERE d.adrelid=c.oid AND d.adnum=a.attnum)) AS x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
        WHERE c.relkind='r' AND c.oid >= 16384 AND a.attrelid >= 16384 AND a.attnum>0 AND NOT a.attisdropped AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relname !~ '^_retcon_'
      UNION ALL SELECT 'k'||oid::text FROM pg_constraint WHERE contype IN ('f','p','c','u','x') AND connamespace<>'pg_catalog'::regnamespace AND conrelid::regclass::text !~ '_retcon_'
      UNION ALL SELECT 'i'||indexrelid::text FROM pg_index WHERE indexrelid >= 16384 AND indisunique AND indrelid::regclass::text !~ '_retcon_'
      UNION ALL SELECT 'f'||oid||' '||xmin::text FROM pg_proc WHERE oid >= 16384 AND proname !~ '^_retcon_'
      UNION ALL SELECT 'v'||oid||' '||xmin::text FROM pg_rewrite WHERE oid >= 16384
      UNION ALL SELECT 'h'||inhrelid||' '||inhparent FROM pg_inherits
      UNION ALL SELECT 't'||oid||tgenabled::text||' '||xmin::text FROM pg_trigger WHERE NOT tgisinternal AND tgname !~ '^[ ~]?_retcon_') y`, null, 'retcon_schema')).rows[0][0] ?? 'empty';
  }
  version() { return this.fingerprint(); }

  /** One at a time, over all programs. */
  async alone(fn) {
    await this.raw.exec("SELECT pg_advisory_lock(hashtext('retcon'))");
    try { return await fn(); } finally { await this.raw.exec("SELECT pg_advisory_unlock(hashtext('retcon'))"); }
  }

  async installCapture() {
    const { raw, home } = this;
    const have = Map.groupBy((await raw.all("SELECT tgrelid::int, tgname, tgenabled, md5(tgargs) FROM pg_trigger WHERE tgname ~ '^[ ~]?_retcon_'")).rows, (x) => x[0]);
    // Our own come first and last, whatever the app's are called: triggers run in order of their names.
    const work = [];
    for (const t of this.tables.values()) {
      const on = `ON ${t.full}`, make = (name, when, f, args) => ({ name, args, sql: `CREATE OR REPLACE TRIGGER ${q(name)} ${when} EXECUTE FUNCTION ${home}.${f}(${args.map(lit).join(',')})` });
      const want = [
        make(' _retcon_c', `AFTER INSERT OR UPDATE OR DELETE ${on} FOR EACH ROW`, '_retcon_capture', [t.name]),
        make('_retcon_t', `BEFORE TRUNCATE ${on} FOR EACH STATEMENT`, '_retcon_capture', [t.name]),
        t.made.length && make(' _retcon_auto', `BEFORE INSERT ${on} FOR EACH ROW WHEN (current_setting('retcon.mode', true) IN ('live','replay'))`, '_retcon_auto', [t.name, ...t.made.flat()]),
        t.stamps.length && make('~_retcon_then', `BEFORE INSERT OR UPDATE ${on} FOR EACH ROW WHEN (current_setting('retcon.mode', true) = 'replay')`, '_retcon_then', t.stamps),
      ].filter(Boolean);
      const mine = new Map((have.get(t.oid) ?? []).map(([, name, enabled, args]) => [name, enabled === 'D' ? '' : args]));
      const todo = want.filter((x) => mine.get(x.name) !== md5(x.args)).map((x) => `${x.sql}; ALTER TABLE ${t.full} ENABLE TRIGGER ${q(x.name)};`), over = [...mine.keys()].filter((n) => !want.some((x) => x.name === n)).map((n) => `DROP TRIGGER ${q(n)} ${on};`);
      if (todo.length + over.length) work.push([t, [...todo, ...over].join('\n')]);
    }
    for (let tries = 0; ; tries++) {
      await raw.exec('BEGIN READ WRITE');
      try {
        try { await raw.exec('SET LOCAL session_replication_role = replica; SET LOCAL session_replication_role = origin'); } catch { throw new Error('This database user may not set session_replication_role, which a repair needs. As an administrator, run: GRANT SET ON PARAMETER session_replication_role TO ' + (await this.whoami()) + ';'); }
        await raw.exec(functions(home));
        // All tables at once and without waiting long, so that nobody who is in the middle of something gets stuck on us.
        if (work.length) await raw.exec(`SET LOCAL lock_timeout = '200ms'; LOCK TABLE ${work.map(([t]) => 'ONLY ' + t.full).join(', ')} IN ${work.some((w) => w[1].includes('DROP TRIGGER')) ? 'ACCESS' : 'SHARE ROW'} EXCLUSIVE MODE; ${work.map((w) => w[1]).join('\n')}`);
        await raw.exec('COMMIT');
        break;
      } catch (e) {
        await raw.exec('ROLLBACK');
        if (!e.again) throw e;
        if (tries > 60) throw new Error('Could not get a quiet moment to start watching these tables. A program has had a transaction open on one of them for a while.');
        await pause(Math.min(tries, 8));
      }
    }
    this.touched.clear();
  }
  async whoami() { await this.raw.exec('ROLLBACK; BEGIN'); return (await this.raw.all('SELECT quote_ident(current_user)')).rows[0][0]; }
  /** Triggers survive a schema change here, and look() renews them. */
  async uninstall() {}

  async forget() {
    const mine = async (sql) => (await this.raw.all(sql)).rows.map((r) => r[0]);
    const functions = await mine("SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace=current_schema()::regnamespace AND p.proname ~ '^_retcon_'"), tables = await mine("SELECT c.oid::regclass::text FROM pg_class c WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind='r' AND c.relname ~ '^_retcon_'");
    // Dropping the functions takes the triggers that call them along.
    await this.raw.exec(`BEGIN; ${functions.map((f) => `DROP FUNCTION ${f} CASCADE;`).join(' ')} ${tables.map((t) => `DROP TABLE ${t} CASCADE;`).join(' ')} COMMIT`);
  }

  // Transactions. The lock comes first because the snapshot is taken by the first statement after it.
  async begin(calm = []) {
    this.claimed = new Map();
    await this.raw.exec(`BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE; LOCK TABLE _retcon_meta IN EXCLUSIVE MODE; SET LOCAL lock_timeout = '700ms'; ${await this.calming(calm)} SET LOCAL retcon.mode = 'live'; SET LOCAL retcon.now = ''`);
  }
  /**
   * Normally nobody waits: if another program changes the same row at the same moment, Retcon starts over.
   * After losing that race a few times it asks for a short quiet moment on the tables involved, and gives up before the server would suspect a deadlock.
   */
  calming(names, mode = 'SHARE ROW EXCLUSIVE') {
    const list = [...names].filter((n) => this.tables.has(n)).sort().map((n) => this.tables.get(n).full);
    return list.length ? `SET LOCAL lock_timeout = '700ms'; LOCK TABLE ${list.join(', ')} IN ${mode} MODE; SET LOCAL lock_timeout = '700ms';` : '';
  }
  commit() { return this.raw.exec('COMMIT'); }
  rollback() { return this.raw.exec('ROLLBACK'); }
  step() { return this.raw.exec('SAVEPOINT step'); }
  keep() { return this.raw.exec('RELEASE step'); }
  /** Have the checks and triggers that wait for the end of the transaction run now, as part of the action. */
  async settle(rec) {
    if (!this.deferred.length) return;
    const before = await this.scans(), far = async () => { for (const [oid, n] of await this.scans()) { const t = [...this.tables.values()].find((x) => x.oid === oid); if (t && n > (before.get(oid) ?? 0)) rec.reads.whole(t.name); } };
    await this.raw.exec(this.redefer + ' SAVEPOINT late');
    try { await this.raw.exec('SET CONSTRAINTS ALL IMMEDIATE'); } catch (e) { if (!e.again) { await this.raw.exec('ROLLBACK TO late; RELEASE late'); await far(); } throw e; }
    await this.raw.exec('RELEASE late');
    await far();
    rec.add(await this.drain());
    await this.madeBy(rec);
    await this.raw.exec(this.redefer);
  }
  undo() { return this.raw.exec('ROLLBACK TO step; RELEASE step'); }
  async rewrite(fn, calm) {
    try { await this.begin(calm); await fn(); await this.commit(); } catch (e) { await this.rollback().catch(() => {}); throw e; }
  }

  /** What a statement says once its clock and everything in it is known. Also refuses what cannot be replayed. */
  rewritten(sql) {
    onlyOne(sql);
    let last = '', out = '';
    if (/\bskip\s+locked\b/i.test(sql)) throw new Error('SKIP LOCKED depends on what other programs were doing at that very moment, so it cannot be replayed. Actions already run one at a time: leave it out.');
    if (/\bwhere\s+current\s+of\b/i.test(sql)) throw new Error('WHERE CURRENT OF depends on where a cursor stands. Name the row by its key.');
    if (/'(now|today|tomorrow|yesterday)'\s*::|\b(date|timestamp|timestamptz)\s+'(now|today|tomorrow|yesterday)'/i.test(sql)) throw new Error("'now' as text gives a different answer on replay. Use now() instead.");
    for (const m of sql.matchAll(TOKEN)) {
      const t = m[0], call = /^\s*\(/.test(sql.slice(m.index + t.length, m.index + t.length + 20));
      const word = /^[A-Za-z_]/.test(t) && !/^[eE]'/.test(t);
      let put = t;
      if (word) {
        if (CLOCKS.test(t) && (call || /^(local|current)/i.test(t)) && last !== '.') throw new Error(`${t} gives a different answer on replay. Use now() for the time, or pass the value as a parameter.`);
        if (/^age$/i.test(t) && call && last !== '.' && lone(sql, m.index)) throw new Error('age() with one value gives a different answer each day. Use age(now(), …).');
        if (SESSION.test(t) && call) throw new Error(`Not allowed inside an action: ${t}.`);
        if (/^now$/i.test(t) && last === ':' && !out.endsWith('::')) { out = out.slice(0, -1); put = `${this.home}._retcon_now()`; }
        else if (call && /^(now|transaction_timestamp)$/i.test(t)) put = `${this.home}._retcon_now`;
        else if (/^current_timestamp$/i.test(t)) put = `${this.home}._retcon_now()`;
        else if (/^current_date$/i.test(t)) put = `(${this.home}._retcon_now())::date`;
      }
      out += put;
      if (/\S/.test(t) && !/^(--|\/\*)/.test(t)) last = t.at(-1) === ')' ? ')' : t;
    }
    return out;
  }

  /** Which tables a statement can read or write, from the planner. Foreign keys are followed; triggers and functions are measured when they run. */
  async inspect(sql) {
    const as = (this.path == null ? '' : this.path + '\0') + sql;
    let hit = this.touched.get(as);
    if (hit) return hit;
    const text = this.rewritten(sql);
    await this.raw.exec('SAVEPOINT look');
    let plan;
    try { plan = (await this.as(() => this.raw.all('EXPLAIN (VERBOSE, GENERIC_PLAN, FORMAT JSON) ' + text))).rows[0][0]; } catch (e) { await this.raw.exec('ROLLBACK TO look'); throw e; } finally { await this.raw.exec('RELEASE look'); }
    const reads = new Set(), writes = new Set(), ops = new Set();
    const tables = (schema, rel) => {
      if (/^(pg_catalog|information_schema|pg_toast)$/.test(schema) || rel.startsWith('_retcon_')) return [];
      const known = this.byName.get(schema + '\0' + rel);
      if (!known) throw new Error(this.unwatched.has(rel) || this.unwatched.has(`${schema}.${rel}`) ? `Retcon cannot watch ${rel}, because it has no primary key to tell its rows apart. Add one, and it will.` : `Retcon is not watching ${schema}.${rel}, so it cannot tell what an action saw there.`);
      return known;
    };
    const walk = (n) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== 'object') return;
      if (n['Node Type'] === 'Foreign Scan') throw new Error('Foreign tables cannot be watched.');
      if (n['Relation Name']) for (const t of tables(n.Schema, n['Relation Name'])) (n.Operation ? writes : reads).add(t);
      if (n.Operation) ops.add(n.Operation);
      for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v);
    };
    walk(plan);
    const planned = [...new Set([...reads, ...writes])];
    const only = ops.size === 1 && ops.has('Insert') && !/\bon\s+conflict\b/i.test(sql);
    const all = new Set([...reads, ...writes]);
    for (const t of writes) for (const l of this.links) {
      if (l.child === t) all.add(l.parent);
      if (l.parent === t && !only) { all.add(l.child); if (l.cascades) writes.add(l.child); }
    }
    for (const t of writes) all.add(t);
    const opaque = [...writes].some((t) => this.tables.get(t).busy) || !!this.own?.test(text + JSON.stringify(plan));
    // Which columns of the table it adds to does it name itself? The rest is made up by the database.
    const p = ops.has('Insert') ? insertParts(sql) : null, on = p && (this.byName.get(this.find(p.table)?.schema + '\0' + this.find(p.table)?.rel) ?? this.byName.get(p.table.includes('.') ? p.table.replace('.', '\0') : this.home.slice(1, -1) + '\0' + p.table));
    const cols = !on || words(p.body).some((w) => w.low === 'default') ? null : p.cols ?? (p.kind === 'values' ? this.tables.get(on[0])?.cols.slice(0, p.width()) : null);
    const given = cols ? JSON.stringify({ on, cols: cols.map((c) => (this.tables.get(on[0]).cols.includes(c) ? c : c.toLowerCase())) }) : '';
    hit = { tables: [...all], given, writes: [...writes], planned, opaque, deep: opaque, text, said: [...writes].some((t) => this.tables.get(t).made.some(([, s]) => !s) || this.tables.get(t).stamps.length) || opaque };
    if (this.touched.size > 5000) this.touched.clear();
    this.touched.set(as, hit);
    return hit;
  }

  /** Look names up where the program whose statement this is would: in its own search_path. Everything of Retcon's stays in the one it started with. */
  async as(fn) {
    if (this.path == null) return fn();
    const to = (p) => this.raw.all("SELECT set_config('search_path', $1, false)", [p]);
    this.homePath ??= (await this.raw.all("SELECT current_setting('search_path')")).rows[0][0];
    await to(this.path);
    // When this fails inside a transaction, going back to the savepoint puts the path back as well.
    try { const r = await fn(); this.moved = (await this.raw.all("SELECT current_setting('search_path')")).rows[0][0]; return r; } finally { await to(this.homePath).catch(() => {}); }
  }

  async scans() { return new Map((await this.raw.all('SELECT relid::int, coalesce(seq_scan,0)+coalesce(idx_scan,0)+n_tup_ins+n_tup_upd+n_tup_del FROM pg_stat_xact_user_tables')).rows.map((r) => [r[0], Number(r[1])])); }

  /** Run one statement under a savepoint, so that a handler can catch its error and carry on. Reports tables that triggers or functions reached. */
  async guarded(info, sql, params, reach, then = (r) => r) {
    const { raw } = this;
    if (info.said) await raw.all("SELECT set_config('retcon.said', $1, true), set_config('retcon.given', $2, true)", [(sql + ' ' + dump(params)).replaceAll('\0', ''), info.given]);
    const before = info.opaque ? await this.scans() : null;
    const far = async () => { if (before) { const after = await this.scans(); for (const t of this.tables.values()) if ((after.get(t.oid) ?? 0) > (before.get(t.oid) ?? 0)) reach?.(t.name); } };
    await raw.exec('SAVEPOINT one');
    try {
      const r = await then(await this.as(() => (this.go ? this.go() : raw.all(info.text, params))));
      await raw.exec('RELEASE one');
      await far();
      return r;
    } catch (e) {
      if (e.again) throw e;
      await raw.exec('ROLLBACK TO one; RELEASE one');
      // It ran into a row that another program added just now, and that is not in the history yet. Then that came first.
      if (!raw.locks && await this.behind(e)) e.again = true;
      else await far();
      throw e;
    }
  }

  /** Is this a clash with something that another program added to the same table since this transaction began? */
  async behind(e) {
    if (!/^23(505|P01)$/.test(e.code)) return false;
    const mine = this.byName.get(e.schema + '\0' + e.table) ?? [], { rows } = await (await this.raw.side()).all('SELECT tbl, count(*)::int FROM _retcon_changes GROUP BY 1');
    return rows.some(([t, n]) => mine.includes(t) && n > (this.claimed.get(t) ?? 0));
  }

  read(sql, params, { info, reach }) {
    return this.guarded(info, sql, params, reach, async (r) => { if (info.opaque && (await this.drain()).size) throw new Error('This calls a function that changes data, so it is not only a look. Do it as a change.'); return r; });
  }

  async run(sql, params, rec, { info, reach }) {
    return this.guarded(info, sql, params, reach, async ({ cols, rows, n }) => {
      const inserted = [], net = await this.drain(null, new Map(), inserted);
      await this.madeBy(rec);
      const r = { n: n ?? 0 }, target = inserted.filter(([t]) => info.writes.includes(t) && this.tables.get(t).auto);
      if (target.length && new Set(target.map(([t]) => t)).size === 1) r.id = Number(target.at(-1)[1][this.tables.get(target[0][0]).key[0]]);
      if (cols.length) { r.c = cols; r.v = rows; }
      return { r, net };
    });
  }

  async madeBy(rec) { for (const [t, v] of (await this.raw.all('WITH d AS (DELETE FROM _retcon_pins WHERE NOT given RETURNING *) SELECT tbl, vals FROM d ORDER BY seq')).rows) (rec.pins[t] ??= []).push(v); }

  /** Called before an action is run, first time or again. */
  async prepare(rec, old) {
    const { raw } = this;
    if (!raw.locks && !raw.past) { rec.pins.$now = (await raw.all("SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")).rows[0][0]; return; }
    rec.pins.$now = old?.$now ?? new Date(rec.action.ts).toISOString();
    await raw.all("SELECT set_config('retcon.mode','replay',true), set_config('retcon.now',$1,true)", [rec.pins.$now]);
    await raw.exec('DELETE FROM _retcon_pins');
    // Settings its connection had made for itself, and none that an earlier one had.
    const set = rec.pins.$set = old?.$set;
    if (!set) delete rec.pins.$set;
    this.path = set?.search_path ?? null;
    await this.remember([...this.sets, ...Object.keys(set ?? {})]);
    if (this.base.size) {
      // Only what differs: a setting that nobody has ever made is not the same as an empty one, and cannot be made so again.
      const names = [...this.base.keys()], now = (await raw.all(`SELECT ${names.map((_, i) => `current_setting($${i + 1}, true)`).join()}`, names)).rows[0];
      for (const [i, n] of names.entries()) { const v = set?.[n] ?? this.base.get(n) ?? ''; if (v !== (now[i] ?? '')) await raw.all('SELECT set_config($1, $2, true)', [n, v]); }
    }
    for (const [t, list] of Object.entries(old ?? {})) if (Array.isArray(list) && list.length) await raw.all('INSERT INTO _retcon_pins(given,tbl,vals) SELECT true, $1, v FROM jsonb_array_elements($2::jsonb) v', [t, JSON.stringify(list)]);
  }

  /** What a setting is before anything here touches it. */
  async remember(names) { for (const n of names) if (n !== 'search_path' && !this.base.has(n)) this.base.set(n, (await this.raw.all('SELECT current_setting($1, true)', [n])).rows[0][0]); }

  /** A setting that a transaction made for itself, made again. */
  async setting(sql) {
    const names = settingsIn(sql);
    if (this.raw.locks) await this.remember(names);
    if (!names.includes('search_path')) return this.raw.exec(sql);
    this.homePath ??= (await this.raw.all("SELECT current_setting('search_path')")).rows[0][0];
    this.path ??= this.homePath;
    await this.as(() => this.raw.exec(sql));
    this.path = this.moved === this.homePath ? null : this.moved;
  }

  /** Values made up since a savepoint were made up, also when what they were for was taken back. */
  async skip(tbl, n) { if (n > 0 && this.raw.locks) await this.raw.all('DELETE FROM _retcon_pins WHERE seq IN (SELECT seq FROM _retcon_pins WHERE given AND tbl=$1 ORDER BY seq LIMIT $2)', [tbl, n]); }

  keyOf(t, img) { return t.key.length === 1 ? String(img[t.key[0]]) : dump(t.key.map((i) => img[i])); }

  async drain(outside, net = new Map(), inserted = null, moves = null) {
    const { rows } = await this.raw.all(`WITH d AS (DELETE FROM _retcon_changes ${this.only ?? ''} RETURNING *) SELECT tbl, op, o, n FROM d ORDER BY seq`);
    if (outside) this.count(rows);
    return this.net(rows, net, inserted, moves);
  }

  /** What other programs did, one transaction at a time, in the order in which they finished: [{ at, net, moves }]. When there are many, neighbours are taken together. */
  async others() {
    const { rows } = await this.raw.all(`WITH d AS (DELETE FROM _retcon_changes ${this.only ?? ''} RETURNING *) SELECT tbl, op, o, n, tx::text, (extract(epoch FROM at) * 1000)::float8, who FROM d ORDER BY max(seq) OVER (PARTITION BY tx), seq`), out = [];
    this.count(rows);
    const by = [...Map.groupBy(rows, (r) => r[4]).values()], size = Math.ceil(by.length / 20);
    for (let i = 0; i < by.length; i += size) { const moves = [], some = by.slice(i, i + size).flat(); const who = new Set(some.map((r) => r[6])); out.push({ at: Math.round(some.at(-1)[5]), who: who.size === 1 ? some[0][6] : null, net: this.net(some, new Map(), null, moves), moves }); }
    return out;
  }

  count(rows) { for (const [t] of rows) this.claimed.set(t, (this.claimed.get(t) ?? 0) + 1); }

  net(rows, net, inserted, moves) {
    const put = (name, img, before, after) => {
      const key = this.keyOf(this.tables.get(name), img), id = name + '\0' + key, prev = net.get(id);
      net.set(id, prev ? [name, key, prev[2], after] : [name, key, before, after]);
    };
    for (const [name, op, a, b] of rows) {
      const t = this.tables.get(name), o = a && unrow(a), n = b && unrow(b);
      if (!t) continue;
      if (op === 'INSERT') { put(name, n, null, n); inserted?.push([name, n]); }
      else if (op === 'DELETE') put(name, o, o, null);
      else if (this.keyOf(t, o) === this.keyOf(t, n)) put(name, o, o, n);
      else { put(name, o, o, null); put(name, n, null, n); moves?.push([name, this.keyOf(t, o), this.keyOf(t, n)]); }
    }
    return net;
  }

  async unclaimed() { return (await this.raw.all(`SELECT DISTINCT tbl FROM _retcon_changes ${this.only ?? ''}`)).rows.map((r) => r[0]); }

  /** New ids come from the real sequences, so they are new to everyone. */
  async ids() { return { fresh: null, save: () => null, back() {} }; }

  /** Force each changed row to its "after" image. Triggers and foreign keys stay quiet, because the images already include what they did. */
  async force(changes) {
    if (!changes.length) return;
    const by = Map.groupBy(changes, (c) => c[0]);
    await this.raw.exec('SET LOCAL session_replication_role = replica');
    const each = async (name, rows, sql) => { for (let i = 0; i < rows.length; i += 5000) await this.raw.all(sql(this.tables.get(name)), [rows.slice(i, i + 5000).map(row)]); };
    // Delete first, then insert, so rows that swap unique values never collide.
    for (const [name, list] of by) await each(name, list.map(([, , before, after]) => after ?? before), (t) => `DELETE FROM ONLY ${t.full} x USING (SELECT r::${t.full} r FROM unnest($1::text[]) r) s WHERE ${t.key.map((i) => `x.${q(t.cols[i])} = (s.r).${q(t.cols[i])}`).join(' AND ')}`);
    for (const [name, list] of by) await each(name, list.filter((c) => c[3]).map((c) => c[3]), (t) => { const cols = t.stored.map(q); return `INSERT INTO ${t.full}(${cols.join(',')}) OVERRIDING SYSTEM VALUE SELECT ${cols.map((c) => `(s.r).${c}`).join(',')} FROM (SELECT r::${t.full} r FROM unnest($1::text[]) r) s`; });
    await this.raw.exec('SET LOCAL session_replication_role = origin');
  }

  /** Put these rows in place, all or none. */
  async fits(list) {
    await this.step();
    try { await this.force(list); await this.keep(); return true; } catch (e) { if (e.again) throw e; await this.undo(); return false; }
  }

  async brokenLinks(tables) {
    const out = [];
    for (const l of this.fks) {
      if (![...l.child.has, ...l.parent.has].some((n) => tables.has(n))) continue;
      const { rows } = await this.raw.all(`SELECT c.tableoid::int, (c.*)::text FROM ${l.child.full} c WHERE ${l.from.map((x) => `c.${q(x)} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${l.parent.full} p WHERE ${l.from.map((x, i) => `p.${q(l.to[i])} = c.${q(x)}`).join(' AND ')})`);
      for (const [oid, r] of rows) { const t = [...this.tables.values()].find((x) => x.oid === oid); out.push({ table: t?.name ?? l.child.name, rowid: t && l.child.has.length === 1 ? this.keyOf(t, unrow(r)) : r, parent: l.parent.name }); }
    }
    return out;
  }

  /**
   * Foreign keys are not checked while rows are forced, and what others are writing right now cannot be seen from in here.
   * So hold on to the parents of what was put in, and look from outside whether anybody has just added a child to what was taken out.
   */
  async together(changes) {
    const mine = new Set(changes.map(([t, k]) => t + '\0' + k)), moved = () => Object.assign(new Error('Another program was faster.'), { again: true });
    for (const l of this.links) {
      const at = (t, cols) => cols.map((c) => this.tables.get(t).cols.indexOf(c)), match = (t, a, cols) => `FROM ONLY ${this.tables.get(t).full} ${a} JOIN unnest(${cols.map((c, i) => `$${i + 1}::text[]::${this.tables.get(t).types[this.tables.get(t).cols.indexOf(c)]}[]`).join(',')}) AS g(${cols.map((_, i) => 'g' + i).join(',')}) ON ${cols.map((c, i) => `${a}.${q(c)} = g.g${i}`).join(' AND ')}`;
      const pick = (t, cols, from, to) => { const p = at(t, cols), rows = changes.filter((c) => c[0] === t && c[from] && p.every((i) => c[from][i] != null) && !(c[to] && p.every((i) => c[from][i] === c[to][i]))).map((c) => p.map((i) => c[from][i])); return rows.length ? cols.map((_, i) => rows.map((x) => x[i])) : null; };
      const up = pick(l.child, l.from, 3, 2), down = pick(l.parent, l.to, 2, 3);
      if (up) await this.raw.all(`SELECT 1 ${match(l.parent, 'p', l.to)} FOR KEY SHARE OF p`, up);
      if (down) for (const [r] of (await (await this.raw.side()).all(`SELECT (c.*)::text ${match(l.child, 'c', l.from)}`, down)).rows) {
        const img = unrow(r);
        const here = await this.row(l.child, img), p = at(l.child, l.from);
        if (!mine.has(l.child + '\0' + this.keyOf(this.tables.get(l.child), img)) && !(here && p.every((i) => here[i] === img[i]))) throw moved();
      }
    }
  }

  async snapshot() {
    const out = {};
    for (const t of this.tables.values()) out[t.name] = (await this.utc(`SELECT (x.*)::text FROM ONLY ${t.full} x ORDER BY 1`)).rows.map((r) => r[0]);
    return out;
  }

  /** A row as people read it. */
  named(name, img) {
    const t = this.tables.get(name);
    return img && Object.fromEntries(t.cols.map((c, i) => [c, img[i] == null ? null : NUMBERS.has(t.base[i]) && Number.isSafeInteger(Number(img[i]) | 0) && String(Number(img[i])) === img[i] ? Number(img[i]) : t.base[i] === 'boolean' ? img[i] === 't' : img[i]]));
  }

  /** Without ORDER BY, Postgres may give the same rows in any order it likes. */
  sameAnswer(sql, a, b, same) {
    return same(a, b) || sameBag(sql, a, b);
  }
}
PgWorld.WHY = "SELECT l.id, c.value::text FROM _retcon_log l, json_array_elements(l.changes::json) c WHERE l.ended IS NULL AND c.value->>0 = ? AND c.value->>1 = ? ORDER BY l.pos, l.rev";
PgWorld.LOG = LOG;
