import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Retcon } from './retcon.js';
import { openNode } from './drivers/node.js';
import { openPg } from './drivers/pg.js';

export { Retcon, openNode, openPg };

const isPg = (where) => /^postgres(ql)?:\/\//.test(where);
const raw = async (where) => (isPg(where) ? openPg(where) : openNode(where));

/** Open a SQLite file, ":memory:" or a postgres:// address, and start recording. */
export const open = async (where = ':memory:', opts) => start(await raw(where), opts);

/** Open a database that Retcon already watches. Never starts watching one by accident. */
export async function reopen(where, { code } = {}) {
  if (!isPg(where) && !existsSync(where)) throw new Error(`There is no file at ${where}.`);
  const db = await raw(where), shown = isPg(where) ? 'this database' : where;
  const { rows } = await db.all(isPg(where) ? "SELECT 1 FROM pg_class WHERE oid=to_regclass('_retcon._retcon_meta')" : "SELECT 1 FROM sqlite_schema WHERE name='_retcon_meta'");
  if (!rows.length) { await db.close(); throw new Error(`Retcon is not watching ${shown} yet. Run: retcon init ${isPg(where) ? '<address>' : where}`); }
  const handlers = code ? (await import(pathToFileURL(resolve(code)))).handlers : undefined;
  if (code && !handlers) throw new Error(`${code} does not export "handlers".`);
  return start(db, { handlers });
}

async function start(db, opts) {
  try { return await Retcon.on(db, opts); } catch (e) { await db.close(); throw e; }
}
