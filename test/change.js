import { randomAction } from './shop.js';

/** A random edit to history, as both a Retcon change and a plain edit of the list for the oracle. */
export function randomChange(r, line, gone, code, patch) {
  const alive = line.filter((a) => !gone.has(a.id)), any = () => alive[Math.floor(r() * alive.length)];
  const kind = Math.floor(r() * 6);
  if (kind === 5 && gone.size) { const id = [...gone.keys()][Math.floor(r() * gone.size)]; gone.delete(id); return { restore: [id] }; }
  if (kind === 1) { const a = any(); let next, n = 0; do next = randomAction(r); while (next[0] !== a.name && n++ < 5000); if (next[0] === a.name) { a.input = next[1]; return { amend: { [a.id]: next[1] } }; } }
  if (kind === 2) { const a = any(), [name, input] = randomAction(r); return { insert: [{ [r() < 0.5 ? 'before' : 'after']: a.id, name, input }] }; }
  if (kind === 3 && alive.some((a) => a.name === 'order')) { Object.assign(code, patch); return { patch }; }
  const ids = [...new Set([any(), ...(r() < 0.3 ? [any()] : [])].map((a) => a.id))];
  for (const id of ids) gone.set(id, true);
  return { remove: ids };
}
