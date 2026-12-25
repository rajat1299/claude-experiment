import { PgWorld } from '../pgworld.js';

const NUMERIC = new Set([21, 23, 26, 700, 701]);
const types = { getTypeParser: (oid) => (v) => (NUMERIC.has(oid) ? Number(v) : oid === 20 ? (Number.isSafeInteger(Number(v)) ? Number(v) : BigInt(v)) : oid === 16 ? v === 't' : oid === 114 || oid === 3802 ? JSON.parse(v) : oid === 17 ? Uint8Array.from(Buffer.from(v.slice(2), 'hex')) : v) };
/** Turns the text of a value of this type into the value. */
export const reader = types.getTypeParser;
const given = (v) => (v instanceof Uint8Array ? Buffer.from(v) : typeof v === 'bigint' ? String(v) : v === undefined ? null : v);

/** Raw access to PostgreSQL through node-postgres, with every value kept exactly as the server writes it. */
export async function openPg(url) {
  // CVE-2026-142201: pg does not stop a NUL byte in a connection setting from adding settings of its own.
  if (/%00|\0/.test(url)) throw new Error('That is not a valid connection address.');
  let pg;
  try { pg = (await import('pg')).default; } catch { throw new Error('PostgreSQL support needs the pg package: npm install pg'); }
  const client = new pg.Client({ connectionString: url, types });
  const params = {};
  client.connection.on('parameterStatus', (m) => { params[m.parameterName] = m.parameterValue; });
  client.on('error', (e) => { client.lost = e; });
  try { await client.connect(); } catch (e) { client.connection.stream.destroy(); throw e; }
  await client.query("SET datestyle TO 'ISO'; SET intervalstyle TO 'postgres'; SET bytea_output TO 'hex'; SET extra_float_digits TO 1; SET application_name TO 'retcon'");
  // Someone else got there first: nothing is wrong, start over.
  const lost = (e) => { throw /^(40001|40P01|55P03)$/.test(e.code ?? '') ? Object.assign(e, { again: true }) : e; };
  /** With a name, the server prepares a statement once and remembers it. */
  const all = async (sql, params, name) => {
    if (params && !Array.isArray(params)) throw new Error('Pass parameters as an array, for $1, $2 and so on.');
    const r = await client.query({ text: sql, values: params?.map(given), rowMode: 'array', ...(name && { name }), ...(params && { queryMode: 'extended' }) }).catch(lost);
    return { cols: r.fields.map((f) => f.name), rows: r.rows, n: r.rowCount };
  };
  let aside = null;
  const raw = {
    path: url, World: PgWorld, dialect: 'postgres', all, client, params, get lost() { return client.lost; },
    /** Retcon's own statements are written once, with ? for values. Here its tables have a schema of their own, where migration tools do not look. */
    own(sql, params) { let i = 0; return all(sql.replace(/(?<![\w.])_retcon_(meta|log|effects|revisions|changes|pins)\b/g, '_retcon.$&').replaceAll('?', () => '$' + ++i), params); },
    exec: async (sql) => { await client.query(sql).catch(lost); },
    /** Another connection that sees what everybody has committed so far. */
    async side() { return (await (aside ??= openPg(url))); },
    /** A second connection looking at one frozen moment. Whatever is done there is rolled back, and rows are locked only while it runs. */
    async fork(calm = '') {
      const f = await openPg(url), end = f.close;
      f.locks = true;
      f.close = async () => { try { await f.exec('ROLLBACK'); } finally { await end(); } };
      try { await f.exec(`BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE; ${calm} SET LOCAL lock_timeout = '700ms'; SET LOCAL retcon.mode = 'replay'`); } catch (e) { await f.close(); throw e; }
      return f;
    },
    /** The same, but inside the transaction that is already open here. */
    async nest() {
      await raw.exec("SAVEPOINT whole; SET LOCAL retcon.mode = 'replay'");
      let open = true;
      return { ...raw, lost: null, locks: true, close: async () => { if (open) { open = false; await raw.exec('ROLLBACK TO whole; RELEASE whole'); } } };
    },
    close: async () => { if (aside) await (await aside).close(); await client.end(); },
  };
  return raw;
}
