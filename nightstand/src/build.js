// Turns a room into solid pieces. Used by the physics and by the drawing, so what you see is what was shaken.
import { size, under, angle, toRoom, KINDS } from './things.js';

const box = (role, w, h, d, x, y, z, kg = 0, extra) => ({ role, w, h, d, x, y, z, kg, ...extra });

/** One row of books as a few loose blocks. `y` is the board they stand on. */
function books(t, s, y, depth, zBack, chunk) {
  const n = Math.max(1, Math.round((s.w - 0.06) / chunk)), w = (s.w - 0.06) / n, out = [];
  for (let i = 0; i < n; i++) { const h = 0.2 + 0.05 * (((i * 7 + Math.round(y * 10)) % 5) / 4); out.push({ thing: t.id, kind: 'books', loose: true, kg: 21 * w * (s.shelves ? 1 : 0.7), at: [-(s.w - 0.06) / 2 + w * (i + 0.5), y + h / 2 + 0.001, zBack + depth / 2 + 0.005], parts: [box('books', w - 0.006, h, depth, 0, 0, 0, 1, { seed: i + Math.round(y * 31) })] }); }
  return out;
}

/** Pieces of one thing. Each has parts around its own middle point `at` (right, up, out from the wall) and a weight. */
function pieces(room, t, chunk) {
  const s = size(t), id = t.id, { w, d, h, kg } = s, one = (parts, more) => [{ thing: id, kind: t.kind, kg, at: [0, 0, 0], parts, ...more }];
  if (s.bed) {
    const parts = [box('frame', w, h * 0.5, d, 0, h * 0.28, 0, 0.5), box('mattress', w - 0.04, h * 0.45, d - 0.04, 0, h * 0.775, 0, 0.5)], people = [], n = Math.min(s.bed, t.sleepers ?? s.bed);
    if (!s.rails) parts.push(box('head', w, h + 0.4, 0.04, 0, (h + 0.4) / 2, -d / 2 + 0.02, 0.1));
    else for (const q of [-1, 1]) { parts.push(box('rail', 0.03, 0.5, d, q * (w / 2 - 0.015), h + 0.25, 0, 0.08), box('rail', w, 0.5, 0.03, 0, h + 0.25, q * (d / 2 - 0.015), 0.05)); }
    const k = s.rails ? 0.5 : s.small ? 0.72 : 1;
    for (let i = 0; i < n; i++) { const x = n > 1 ? (i - 0.5) * w * 0.48 : 0; people.push({ head: [x, h + 0.09 * k + 0.01, -d / 2 + 0.3 * Math.max(k, 0.7)], r: 0.1 * Math.max(k, 0.75), body: box('body', 0.42 * k, 0.2 * k, 1.35 * k, x, h + 0.1 * k, -d / 2 + 0.3 * Math.max(k, 0.7) + 0.12 + 0.675 * k) }); }
    return one(parts, { people, bed: true });
  }
  if (s.shelves) {
    const b = 0.02, parts = [box('side', b, h, d, -w / 2 + b / 2, h / 2, 0, 0.2), box('side', b, h, d, w / 2 - b / 2, h / 2, 0, 0.2), box('back', w, h, 0.01, 0, h / 2, -d / 2 + 0.005, 0.15)], out = [], step = (h - 0.08 - b) / s.shelves;
    for (let i = 0; i <= s.shelves; i++) { const y = i === s.shelves ? h - b / 2 : 0.06 + step * i; parts.push(box('board', w - 2 * b, b, d - 0.01, 0, y, 0.005, 0.45 / (s.shelves + 1))); if (i < s.shelves) out.push(...books({ ...t }, s, y + b / 2, 0.17, -d / 2 + 0.012, chunk)); }
    return [...one(parts), ...out];
  }
  if (t.kind === 'shelf') { const parts = [box('board', w, h, d, 0, s.wall, 0)]; if (t.strap) parts.push(box('lip', w, 0.06, 0.012, 0, s.wall + 0.03, d / 2 - 0.006)); return [{ ...one(parts)[0], fixed: true }, ...books(t, s, s.wall + h / 2, 0.17, -d / 2 + 0.01, chunk)]; }
  if (s.hung) return one([box('picture', w, h, d, 0, 0, 0, 1)], { at: [0, s.wall + h / 2, 0], hung: true });
  if (s.leans) { const a = Math.asin((d - 0.05) / h); return one([box('mirror', w, h, 0.035, 0, 0, 0, 1)], { at: [0, h / 2 * Math.cos(a) + 0.0175 * Math.sin(a) + 0.002, 0], tilt: -a }); }
  if (s.open) return one([box('top', w, 0.03, d, 0, h - 0.015, 0, 0.5), box('side', 0.03, h - 0.03, d - 0.04, -w / 2 + 0.015, (h - 0.03) / 2, 0, 0.2), box('side', 0.03, h - 0.03, d - 0.04, w / 2 - 0.015, (h - 0.03) / 2, 0, 0.2), box('back', w - 0.06, 0.35, 0.02, 0, h - 0.2, -d / 2 + 0.04, 0.1)]);
  if (s.onTop) {
    const u = under(room, t), y = u ? size(u).h + 0.002 : 0.002;
    if (t.kind === 'tv') return one([box('screen', w, h - 0.06, 0.04, 0, y + 0.06 + (h - 0.06) / 2, 0, 0.8), box('stand', w * 0.45, 0.02, d, 0, y + 0.01, 0, 0.15), box('stand', 0.08, 0.05, 0.05, 0, y + 0.045, 0, 0.05)]);
    if (t.kind === 'lamp') return one([box('lampbase', 0.13, 0.03, 0.13, 0, y + 0.015, 0, 0.6), box('lampstem', 0.025, h * 0.5, 0.025, 0, y + 0.03 + h * 0.25, 0, 0.1), box('shade', w, h * 0.42, d, 0, y + h * 0.79, 0, 0.3)]);
    return one([box(t.kind, w, h, d, 0, y + h / 2, 0, 1)]);
  }
  return one([box(t.kind, w, h, d, 0, h / 2, 0, 1)]);
}

/** Every piece in the room, placed. pos is where its own origin sits, yaw which way it faces. chunk: metres of books to a block. */
export function build(room, chunk = 0.25) {
  return room.things.flatMap((t) => pieces(room, t, chunk).map((p) => { const [x, z] = toRoom(t, p.at[0], p.at[2]); return { ...p, pos: [x, p.at[1], z], yaw: angle(t.turn), strap: !!t.strap && !KINDS[t.kind].bed && !p.loose }; }));
}
