// The roadside of a Taiwanese street where the map says nothing: a covered side ditch along the edge of the carriageway,
// and paving from it to a house front close by. 市區道路及附屬工程設計規範 (內政部, 2022-02-10), 道路工程設計篇 ch. 7: street
// runoff goes to a side ditch (街道側溝, §7.2.6), and a U-shaped ditch is at least 30 cm clear (§7.3.7, which speaks of
// its cover's thickness). [假設] one along every edge of a street (not a service way) with no mapped kerb or pavement,
// covered, the cover 0.4 m wide and flush, and the ground up to a front no more than 8 m back a paved forecourt.
import { drain } from "../render/deferred.js";
import { ringTest } from "./ring-test.js";

export const DITCH_M = 0.4, FRONT_M = 8;
const STEP_M = 2, ZONING = new Set(["residential", "commercial", "industrial"]);

function toSegment([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

const boxed = ring => ({ has: ringTest(ring), x0: Math.min(...ring.map(p => p[0])), x1: Math.max(...ring.map(p => p[0])), y0: Math.min(...ring.map(p => p[1])), y1: Math.max(...ring.map(p => p[1])) });
const within = (p, list) => list.some(b => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1 && b.has(p));

// Points along an edge every STEP_M or less, each with the unit normal away from the centre line.
function stations(edge, centre) {
  const out = [];
  for (let i = 1; i < edge.length; i++) {
    const [a, b] = [edge[i - 1], edge[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    let n = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
    if (n[0] * (a[0] - centre[i - 1][0]) + n[1] * (a[1] - centre[i - 1][1]) < 0) n = [-n[0], -n[1]];
    const count = Math.ceil(length / STEP_M);
    out.push(Array.from({ length: count + 1 }, (_, k) => ({ p: [a[0] + (b[0] - a[0]) * k / count, a[1] + (b[1] - a[1]) * k / count], n })));
  }
  return out;
}

// carriageway: { roads, kerbs, contains }; returns { ditches, paving }, each a list of { points: four corners, along }.
export const frontage = (carriageway, scenery) => drain(frontageSteps(carriageway, scenery));

// The same as a generator that yields after each road edge's few stations (render/deferred.js).
export function* frontageSteps({ roads, kerbs, contains }, { buildings = [], sidewalks = [], areas = [], water = [] } = {}) {
  const houses = buildings.filter(b => (b.min_height ?? 0) < 2 && b.footprint?.length >= 3).map(b => boxed(b.footprint));
  const said = [...areas.filter(a => !ZONING.has(a.kind)), ...water].filter(a => a.polygon?.length >= 3).map(a => boxed(a.polygon));
  const lines = [...kerbs.map(k => ({ line: k.inner, reach: 0.6 })), ...sidewalks.map(s => ({ line: s.line, reach: s.width / 2 + 1 })),
    ...water.filter(w => w.line?.length >= 2).map(w => ({ line: w.line, reach: (w.width ?? 2.5) / 2 }))];
  const CELL = 10, cells = new Map(), key = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  let indexed = 0;
  for (const { line, reach } of lines) for (let i = 1; i < line.length; i++) {
    if (++indexed % 100 === 0) yield;
    const [a, b] = [line[i - 1], line[i]];
    for (let x = Math.floor((Math.min(a[0], b[0]) - reach) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + reach) / CELL); x++)
      for (let y = Math.floor((Math.min(a[1], b[1]) - reach) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + reach) / CELL); y++) {
        const k = `${x},${y}`;
        (cells.get(k) ?? cells.set(k, []).get(k)).push({ a, b, reach });
      }
  }
  const marked = p => (cells.get(key(...p)) ?? []).some(({ a, b, reach }) => toSegment(p, a, b) <= reach);
  // The houses whose front could be reached from each cell: a town has too many to try them all at every step.
  const near = new Map();
  for (const house of houses) {
    if (++indexed % 100 === 0) yield;
    for (let x = Math.floor((house.x0 - FRONT_M) / CELL); x <= Math.floor((house.x1 + FRONT_M) / CELL); x++)
      for (let y = Math.floor((house.y0 - FRONT_M) / CELL); y <= Math.floor((house.y1 + FRONT_M) / CELL); y++) {
        const k = `${x},${y}`;
        (near.get(k) ?? near.set(k, []).get(k)).push(house);
      }
  }
  const taken = p => within(p, near.get(key(...p)) ?? []) || within(p, said) || contains(p);
  const at = ({ p, n }, d) => [p[0] + n[0] * d, p[1] + n[1] * d];
  // How far the forecourt goes from a station: to the first house front, if nothing else comes before it.
  const depth = s => {
    // Only the houses whose box the ray's box meets can stand on it; with none there is no front to find.
    const end = at(s, FRONT_M), facing = near.get(key(...s.p))?.filter(h => h.x1 >= Math.min(s.p[0], end[0]) && h.x0 <= Math.max(s.p[0], end[0])
      && h.y1 >= Math.min(s.p[1], end[1]) && h.y0 <= Math.max(s.p[1], end[1]));
    if (!facing?.length) return null;
    for (let d = DITCH_M; d <= FRONT_M; d += 0.25) {
      const p = at(s, d);
      if (within(p, facing)) {
        let front = d - 0.25;
        while (!within(at(s, front + 0.1), facing)) front += 0.1;
        return front;
      }
      if (within(p, said) || contains(p)) return null;
    }
    return null;
  };
  const ditches = [], paving = [];
  let tried = 0;
  for (const road of roads) for (const edge of [road.left, road.right]) for (const run of stations(edge, road.centre)) {
    if ((tried += run.length) > 20) { tried = 0; yield; }
    const found = run.map(s => !marked(s.p) && !taken(at(s, 0.2)) ? { s, depth: depth(s) } : null);
    // One station with no front between two that have one (a gap between houses) takes the nearer of theirs.
    for (let i = 1; i + 1 < found.length; i++) {
      const [before, here, after] = [found[i - 1], found[i], found[i + 1]];
      if (here && here.depth === null && before?.depth && after?.depth) here.depth = Math.min(before.depth, after.depth);
    }
    for (let i = 1; i < found.length; i++) {
      const [a, b] = [found[i - 1], found[i]];
      if (!a || !b) continue;
      const along = Math.atan2(b.s.p[1] - a.s.p[1], b.s.p[0] - a.s.p[0]);
      ditches.push({ points: [a.s.p, b.s.p, at(b.s, DITCH_M), at(a.s, DITCH_M)], along });
      if (a.depth > DITCH_M && b.depth > DITCH_M) paving.push({ points: [at(a.s, DITCH_M), at(b.s, DITCH_M), at(b.s, b.depth), at(a.s, a.depth)], along });
    }
  }
  return { ditches, paving };
}
