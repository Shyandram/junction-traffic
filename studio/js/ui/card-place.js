// Where a floating card goes: beside the thing it describes, never on it. Screen pixels throughout.
const GAP = 16, EDGE = 12;
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// Whether the rectangle { x, y, w, h } hides any of the circle of radius r around the anchor.
export function covers(rect, { x, y, r = 0 }) {
  return Math.hypot(x - clamp(x, rect.x, rect.x + rect.w), y - clamp(y, rect.y, rect.y + rect.h)) < r;
}

// anchor: { x, y, r } or null; area: { left, top, right, bottom }; previous: the place it has now; avoid: [{ x, y, w, h }].
export function placeCard(anchor, { w, h }, area, { previous = null, avoid = [] } = {}) {
  const fit = ({ x, y }) => ({ x: clamp(x, area.left + EDGE, area.right - w - EDGE), y: clamp(y, area.top + EDGE, area.bottom - h - EDGE) });
  const cost = spot => avoid.reduce((sum, box) => sum + overlap({ ...spot, w, h }, box), 0);
  if (!anchor) return previous && !cost(previous) ? fit(previous) : fit({ x: area.right, y: area.top });
  const free = spot => !covers({ ...spot, w, h }, anchor);
  // Stay put while the place still works, so a card does not chase a moving car.
  if (previous) {
    const kept = fit(previous);
    if (free(kept) && !cost(kept)) return kept;
  }
  const d = (anchor.r ?? 0) + GAP;
  const spots = [{ x: anchor.x + d, y: anchor.y - h / 3 }, { x: anchor.x - d - w, y: anchor.y - h / 3 },
    { x: anchor.x - w / 2, y: anchor.y - d - h }, { x: anchor.x - w / 2, y: anchor.y + d },
    { x: area.right, y: area.top }, { x: area.left, y: area.top }, { x: area.right, y: area.bottom }, { x: area.left, y: area.bottom }].map(fit);
  const open = spots.filter(free);
  if (!open.length) return spots[0];
  return open.reduce((best, spot) => (cost(spot) < cost(best) ? spot : best));
}

// On a phone the card is a sheet: below, unless the object is down there.
export const sheetSide = (anchor, area) => (anchor && anchor.y > (area.top + area.bottom) / 2 ? "top" : "bottom");

// How tall that sheet may be and still leave the object in view: the room between it and the sheet's fixed edge, never under
// `min` (speed, state, reason and the buttons) nor over `cap`. null when the object is off screen.
export function sheetHeight(anchor, box, side, { min, cap }) {
  if (!anchor) return null;
  const clear = (anchor.r ?? 0) + 8;
  const room = side === "top" ? anchor.y - clear - box.top : box.bottom - anchor.y - clear;
  return Math.round(Math.max(min, Math.min(cap, room)));
}

// The top for a message that must not lie on a sheet (and so hide its buttons): where it is if that is free, else the free
// place nearest to it, above or below one of the boxes.
export function freeTop(box, boxes, { top, bottom }) {
  const free = y => y >= top && y + box.h <= bottom && !boxes.some(other => overlap({ ...box, y }, other));
  const spots = [box.y, ...boxes.flatMap(other => [other.y - box.h - 6, other.y + other.h + 6])].filter(free);
  return spots.sort((a, b) => Math.abs(a - box.y) - Math.abs(b - box.y))[0] ?? box.y;
}

// Where to bring a point that a tray covers, or lies close beside (its label and ring need `margin`): the middle of the largest
// part of `area` beside or above the tray. Null where the point is clear already.
export function clearTarget([x, y], area, cover, margin = 60) {
  if (!cover || x < cover.left - margin || x > cover.right + margin || y < cover.top - margin || y > cover.bottom + margin) return null;
  const parts = [{ ...area, right: cover.left }, { ...area, left: cover.right }, { ...area, bottom: cover.top }]
    .map(part => ({ ...part, size: Math.max(0, part.right - part.left) * Math.max(0, part.bottom - part.top) }))
    .sort((a, b) => b.size - a.size);
  const [best] = parts;
  return best.size ? [Math.round((best.left + best.right) / 2), Math.round((best.top + best.bottom) / 2)] : null;
}
