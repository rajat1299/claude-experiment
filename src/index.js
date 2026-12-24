export { Retcon } from './retcon.js';
export { openNode } from './drivers/node.js';
import { Retcon } from './retcon.js';
import { openNode } from './drivers/node.js';

/** Open a SQLite file (or ":memory:") with Retcon watching it. */
export const open = (path = ':memory:', opts) => Retcon.on(openNode(path), opts);
