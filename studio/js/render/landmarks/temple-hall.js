// A small Taiwanese temple where the map says only that a temple stands there: one hall open to the front behind its columns, brick
// walls, a hollow tiled roof with a swallowtail ridge, and a lower hall behind. The kind is usual; this building's own look is assumed.
import { box, frontHall, roofed } from "./temple.js";

export function templeHall(m, d, { long, deep }) {
  const half = long - 0.45, front = Math.min(deep * 0.4, 3.6), eaves = d.eaves_height, rise = d.ridge_height - eaves, rest = 2 * deep - 2 * front;
  const hall = m.turned(0, 0, deep - front - 0.35);
  frontHall(hall, d, half, front, { lions: false });
  roofed(hall, { half: half - 0.05, depth: front, eaves, rise, three: true });
  const back = m.turned(0, 0, -deep + rest / 2 - 0.2), depth = rest / 2 - 0.45;
  box(back, half, depth, eaves - 0.3); roofed(back, { half: half - 0.05, depth, eaves: eaves - 0.4, rise: Math.min(rise, depth * 0.55) });
}
