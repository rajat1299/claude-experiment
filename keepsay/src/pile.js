// Several photos of one picture add up: close-ups, torn pieces, a slow sweep.
import { GRIDS, isPilot, decode } from './layout.js';

/**
 * Add what one photo showed to what earlier ones did. `pile` is null or an earlier
 * result of this function; r comes from read(). Evidence for a stroke simply sums.
 */
export function addUp(pile, r) {
  if (!r.llr || r.seen < 0.03) return pile;
  const { id, w, h } = r.grid, n = w * h;
  let sum = new Float32Array(n), shade = new Uint8Array(n), photos = 0;
  if (pile && pile.id === id) {
    let both = 0, same = 0;
    for (let i = 0; i < n; i++) if (Math.abs(pile.llr[i]) > 1.5 && Math.abs(r.llr[i]) > 1.5 && !isPilot(i % w, (i / w) | 0)) { both++; if (pile.llr[i] > 0 === r.llr[i] > 0) same++; }
    if (both < 300 || same > 0.8 * both) { sum.set(pile.llr); shade.set(pile.shade); photos = pile.photos; } // otherwise it's another picture: start over
  }
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const t = r.trust.trust[(((i / w) | 0) >> 2) * r.trust.tw + ((i % w) >> 2)];
    if (t > 1) shade[i] = Math.max(1, r.shade[i]);
    sum[i] = Math.max(-20, Math.min(20, sum[i] + r.llr[i]));
    if (shade[i]) seen++;
  }
  const d = decode(id, sum), ok = !!d?.layers;
  return { id, llr: sum, shade, seen: seen / n, photos: photos + 1, ok, grid: GRIDS[id], ...(d || {}) };
}
