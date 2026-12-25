// What can stand in the room. Sizes in metres (w along the wall, d out from it, h up), weights in kilos.
// Weights are ordinary full ones: clothes in the wardrobe, books on the shelves. A bigger one weighs more.
export const KINDS = {
  double: { name: 'Double bed', w: 1.5, d: 2.05, h: 0.5, kg: 75, bed: 2 },
  single: { name: 'Single bed', w: 0.95, d: 2.0, h: 0.48, kg: 45, bed: 1 },
  child: { name: 'Child’s bed', w: 0.8, d: 1.6, h: 0.35, kg: 30, bed: 1, small: true },
  cot: { name: 'Cot', w: 0.65, d: 1.25, h: 0.4, kg: 25, bed: 1, small: true, rails: true },
  wardrobe: { name: 'Wardrobe', w: 1.2, d: 0.58, h: 2.0, kg: 110, tall: true },
  narrow: { name: 'Narrow wardrobe', w: 0.6, d: 0.55, h: 2.0, kg: 60, tall: true },
  bookcase: { name: 'Bookcase', w: 0.8, d: 0.28, h: 2.0, kg: 32, shelves: 5, books: true, tall: true },
  lowcase: { name: 'Low bookcase', w: 0.8, d: 0.3, h: 1.06, kg: 20, shelves: 3, books: true },
  tallboy: { name: 'Tall drawers', w: 0.6, d: 0.45, h: 1.25, kg: 55, tall: true },
  drawers: { name: 'Low drawers', w: 1.2, d: 0.48, h: 0.8, kg: 65 },
  desk: { name: 'Desk', w: 1.2, d: 0.6, h: 0.74, kg: 28, open: true },
  bedside: { name: 'Bedside table', w: 0.42, d: 0.38, h: 0.52, kg: 11 },
  mirror: { name: 'Leaning mirror', w: 0.6, d: 0.32, h: 1.65, kg: 13, leans: true, tall: true },
  tv: { name: 'TV', w: 1.1, d: 0.22, h: 0.7, kg: 14, onTop: true, tall: true },
  lamp: { name: 'Lamp', w: 0.2, d: 0.2, h: 0.42, kg: 1.8, onTop: true, loose: true },
  suitcase: { name: 'Suitcase', w: 0.7, d: 0.45, h: 0.27, kg: 9, onTop: true, loose: true },
  boxes: { name: 'Storage box', w: 0.4, d: 0.35, h: 0.3, kg: 7, onTop: true, loose: true },
  shelf: { name: 'Wall shelf', w: 0.9, d: 0.24, h: 0.03, kg: 4, wall: 1.45, books: true },
  picture: { name: 'Framed picture', w: 0.8, d: 0.03, h: 0.6, kg: 5, wall: 1.35, hung: true, loose: true },
};

/** Four walls, by which way "out from the wall" points: turn 0 stands against the back wall, 1 the left, 2 the front, 3 the right. */
export const size = (t) => { const k = KINDS[t.kind], w = t.w || k.w, d = t.d || k.d, h = t.h || k.h; return { ...k, w, d, h, kg: k.kg * w * d * h / (k.w * k.d * k.h), ...(k.shelves && { shelves: Math.max(1, Math.round((h - 0.06) / (k.h - 0.06) * k.shelves)) }) }; };
export const footprint = (t) => { const s = size(t); return t.turn % 2 ? { w: s.d, d: s.w } : { w: s.w, d: s.d }; };
export const angle = (turn) => turn * Math.PI / 2;
/** A point given in a thing's own terms (right, out from the wall) to the room's. */
export const toRoom = (t, x, z) => { const c = Math.cos(angle(t.turn)), s = Math.sin(angle(t.turn)); return [t.x + x * c + z * s, t.z - x * s + z * c]; };

export const overlap = (a, b, gap = 0) => { const p = footprint(a), q = footprint(b); return Math.abs(a.x - b.x) < (p.w + q.w) / 2 - 0.005 + gap && Math.abs(a.z - b.z) < (p.d + q.d) / 2 - 0.005 + gap; };
export const inside = (room, t) => { const p = footprint(t); return t.x - p.w / 2 > -0.005 && t.z - p.d / 2 > -0.005 && t.x + p.w / 2 < room.w + 0.005 && t.z + p.d / 2 < room.d + 0.005; };
/** What a thing on top stands on: the tallest piece under its middle. */
export const under = (room, t) => { if (!KINDS[t.kind].onTop) return null; let best = null; for (const o of room.things) { const k = KINDS[o.kind]; if (o === t || k.onTop || k.wall || k.bed || k.leans) continue; const p = footprint(o); if (Math.abs(o.x - t.x) < p.w / 2 && Math.abs(o.z - t.z) < p.d / 2 && (!best || size(o).h > size(best).h)) best = o; } return best; };

/** The floor a door needs clear to open and to walk through. */
export const doorway = (room) => { const { wall, at, w = 0.82 } = room.door, L = 0.75; return wall === 0 ? [at, 0, at + w, L] : wall === 2 ? [at, room.d - L, at + w, room.d] : wall === 1 ? [0, at, L, at + w] : [room.w - L, at, room.w, at + w]; };
/** May this stand here? On the floor, in the room, clear of the rest and of the door. */
export const fits = (room, t) => {
  if (!inside(room, t)) return false;
  const k = KINDS[t.kind]; if (k.wall) return true;
  if (k.onTop) return true;
  const p = footprint(t), [x0, z0, x1, z1] = doorway(room);
  if (t.x - p.w / 2 < x1 - 0.01 && t.x + p.w / 2 > x0 + 0.01 && t.z - p.d / 2 < z1 - 0.01 && t.z + p.d / 2 > z0 + 0.01) return false;
  return room.things.every((o) => o === t || o.id === t.id || KINDS[o.kind].wall || KINDS[o.kind].onTop || !overlap(o, t));
};
