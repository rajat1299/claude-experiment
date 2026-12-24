import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Retcon } from './retcon.js';
import { openNode } from './drivers/node.js';

export { Retcon, openNode };

/** Open a SQLite file (or ":memory:") and start recording. */
export const open = (path = ':memory:', opts) => Retcon.on(openNode(path), opts);

/** Open a file that Retcon already watches. Never starts watching a database by accident. */
export async function reopen(path, { code } = {}) {
  if (!existsSync(path)) throw new Error(`There is no file at ${path}.`);
  const raw = openNode(path);
  if (!raw.all("SELECT 1 FROM sqlite_schema WHERE name='_retcon_meta'").rows.length) { raw.close(); throw new Error(`Retcon is not watching ${path} yet. Run: retcon init ${path}`); }
  const handlers = code ? (await import(pathToFileURL(resolve(code)))).handlers : undefined;
  if (code && !handlers) throw new Error(`${code} does not export "handlers".`);
  return Retcon.on(raw, { handlers });
}
