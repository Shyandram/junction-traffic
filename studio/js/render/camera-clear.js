// What the follow camera may not stand in or look through: the walls of buildings, and the roofs of tunnels, underpasses and decks.
// Its line to the car is walked in half-metre steps; only the few things in the step's grid cell are tried.
import { inPolygon } from "../country-coarse.js";
import { nearestStation, polylineLength, poseAlong } from "./geometry.js";

const CELL_M = 20, STEP_M = 0.5;
const UNDER_M = 0.3;     // the eye under a ceiling (assumed)
const DECK_M = 1;        // a deck's soffit under its road surface (assumed)
const PASSAGE_M = 3.5;   // headroom in a way through a building, where the car is inside a footprint (assumed)
const NEAR_M = 6;        // the eye is brought no nearer than this, as it already was for a pole
const STEEP = 1.45;      // the steepest look down, radians, before going straight above

function grid(items) {
  const cells = new Map();
  for (const item of items) for (let i = Math.floor(item.x0 / CELL_M); i <= Math.floor(item.x1 / CELL_M); i++)
    for (let j = Math.floor(item.y0 / CELL_M); j <= Math.floor(item.y1 / CELL_M); j++) {
      const key = `${i},${j}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(item);
    }
  return (x, y) => cells.get(`${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`) ?? [];
}
const boxed = (points, pad, item) => {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { ...item, x0: Math.min(...xs) - pad, x1: Math.max(...xs) + pad, y0: Math.min(...ys) - pad, y1: Math.max(...ys) + pad };
};

// buildings: [{ footprint, height, min_height }] above groundZ. covered: the arches as tunnelShell draws them ({ points,
// width }). roofs: the flat covers ({ points, width, roof: its height }). decks: [{ center, width }].
export function cameraObstacles({ buildings = [], covered = [], roofs: flats = [], decks = [], passages = [], groundZ = 0 } = {}) {
  const ways = grid((passages ?? []).map(way => boxed(way.line, way.half + 0.3, { line: way.line, half: way.half, top: groundZ + way.height })));
  // In a mapped way through buildings, under its headroom, their walls are not in the way.
  const through = (x, y, h) => ways(x, y).some(way => h < way.top - UNDER_M && nearestStation(way.line, [x, y]).distance <= way.half + 0.3);
  const walls = grid((buildings ?? []).map(b => boxed(b.footprint, 0, { ring: b.footprint, base: groundZ + (b.min_height ?? 0), top: groundZ + (b.height ?? 0) })));
  const tubes = covered.filter(item => item.points?.length >= 2).map(item => boxed(item.points, item.width / 2 + 1.3,
    { line: item.points, half: item.width / 2, length: polylineLength(item.points), radius: item.width / 2 + 1.3 }));
  const lids = flats.filter(item => item.points?.length >= 2).map(item => boxed(item.points, item.width / 2,
    { line: item.points, half: item.width / 2, length: polylineLength(item.points), roof: item.roof }));
  const slabs = decks.filter(item => item.center?.length >= 2).map(item => boxed(item.center, item.width / 2,
    { line: item.center, half: item.width / 2, length: polylineLength(item.center), up: -DECK_M }));
  const roofs = grid([...tubes, ...lids, ...slabs]);

  // Where (x, y) lies on a covered line: its floor or deck height there, or null off it. Past an end is off it.
  const on = (item, x, y, pad) => {
    const near = nearestStation(item.line, [x, y]);
    if (near.distance > item.half + pad || near.s <= 0.01 && near.distance > 0.01 && beyond(item.line, x, y, false) || near.s >= item.length - 0.01 && beyond(item.line, x, y, true)) return null;
    return { z: poseAlong(item.line, near.s).position[2] ?? 0, aside: near.distance };
  };
  // The height of what is over (x, y) there: the arch is lower towards its sides.
  const over = (item, at) => item.radius ? at.z + 0.2 + item.radius * 0.85 * Math.sqrt(Math.max(0, 1 - (at.aside / item.radius) ** 2))
    : item.roof ?? at.z + item.up;
  const inside = (x, y, z) => walls(x, y).filter(b => b.base <= z + 1 && inPolygon(x, y, b.ring));
  const beyond = (line, x, y, atEnd) => {
    const [a, b] = atEnd ? [line.at(-2), line.at(-1)] : [line[1], line[0]];
    return (x - b[0]) * (b[0] - a[0]) + (y - b[1]) * (b[1] - a[1]) > 0;
  };
  // The lowest ceiling over (x, y) for a car at height z: what is at least 1.5 m above it. In a way through a building the
  // way's headroom.
  const ceiling = (x, y, z, home = inside(x, y, z)) => {
    let low = home.length && home.some(b => inPolygon(x, y, b.ring)) ? z + PASSAGE_M : Infinity;
    for (const item of roofs(x, y)) {
      const at = on(item, x, y, item.radius ? 1.3 : 0);
      if (at === null || item.roof === undefined && Math.abs(at.z - z) > 12) continue;
      const h = over(item, at);
      if (h > z + 1.5) low = Math.min(low, h);
    }
    return low;
  };

  // The clear length of the line from the car at `from` back along (dx, dy) to `back` m, rising to `raise` above the car.
  return {
    ceiling: (x, y, z) => ceiling(x, y, z),
    // The lowest of them along the line to the car.
    ceilingAlong([px, py, pz], dx, dy, back) {
      const home = inside(px, py, pz);
      let low = Infinity;
      for (let s = 0; s <= back; s += STEP_M) low = Math.min(low, ceiling(px + dx * s, py + dy * s, pz, home));
      return low;
    },
    clear([px, py, pz], dx, dy, back, raise) {
      const home = inside(px, py, pz);
      const tube = roofs(px, py).find(item => item.radius && Math.abs((on(item, px, py, 0.5)?.z ?? Infinity) - pz) < 2);
      for (let s = Math.min(STEP_M, back); ; s = Math.min(s + STEP_M, back)) {
        const x = px + dx * s, y = py + dy * s, h = pz + 0.8 + (raise - 0.8) * s / back;
        const wall = walls(x, y).some(b => !home.includes(b) && h < b.top + UNDER_M && h > b.base - UNDER_M && inPolygon(x, y, b.ring) && !through(x, y, h))
          // Out of the side of the tube the car is in is into the ground; past its end is open.
          || tube !== undefined && on(tube, x, y, 40)?.aside > tube.radius && !roofs(x, y).some(item => item.radius && on(item, x, y, 1.3)?.aside <= item.radius);
        if (wall || h > ceiling(x, y, pz, home) - UNDER_M) return Math.max(0, s - STEP_M);
        if (s >= back) return back;
      }
    },
  };
}

// The follow eye's place behind the car at `position`, looking along `yaw`: { back, raise }. `full` is the distance asked for
// and `pitch` its look down. In front of what is in the way; with no room there, higher, and at last straight above.
export function followPlace(obstacles, position, yaw, full, pitch) {
  const dx = -Math.cos(yaw), dy = -Math.sin(yaw), [x, y, z] = position;
  const cap = obstacles.ceiling(x, y, z) - z - 0.4;   // under the roof over the car itself
  const rise = back => Math.min(cap, back * Math.tan(pitch) + 1.2);
  const clear = back => obstacles.clear(position, dx, dy, back, rise(back));
  const free = clear(full);
  if (free >= full) return { back: full, raise: rise(full) };
  // A roof ahead of the eye only (leaving a tunnel, passing under a deck): the whole distance, lower.
  const low = obstacles.ceilingAlong(position, dx, dy, full) - z - 0.4;
  if (low >= 1.5 && low < rise(full) && obstacles.clear(position, dx, dy, full, low) >= full) return { back: full, raise: low };
  const near = Math.min(NEAR_M, full), front = free - 0.5;
  if (front >= near && clear(front) >= front) return { back: front, raise: rise(front) };
  if (obstacles.clear(position, dx, dy, near, rise(near)) >= near) return { back: near, raise: rise(near) };
  for (let steep = pitch + 0.15; steep <= STEEP; steep += 0.15) {
    const raise = Math.min(cap, near * Math.tan(steep) + 1.2);
    if (obstacles.clear(position, dx, dy, near, raise) >= near) return { back: near, raise };
    if (raise >= cap) break;
  }
  // No room behind at any height: straight above (a metre back, to keep the car's heading up the picture).
  return { back: 1, raise: Math.min(cap, 14) };
}
