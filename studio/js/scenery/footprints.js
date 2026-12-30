// Houses the map (OSM) lacks, from a second snapshot of building footprints (Overture Maps buildings; see the snapshot's sources
// file). One rule for every place that has one: ours wins where both have the house; a footprint over a carriageway or its kerb is
// cut back behind it, or left out; none stands on a crossing, on a railway or in water, or holds a signal post.

const POST_M = 0.6;        // [假設] what a house keeps from a signal post's middle
const KERB_M = 0.3;        // [假設] what a house keeps from the mapped carriageway's edge
const CROSSING_M = 2;      // half a crossing's width, as street-furniture.js takes it
const RAIL_M = 2.5;        // [假設] half of what a track needs
const SHARE_ALREADY = 0.2; // [假設] this much of a footprint inside our buildings: it is one we have
const KEPT = 0.6;          // [假設] a cut-back house keeps at least this share of its ground
const SMALL_M2 = 12;       // [假設] less is no house
const NEIGHBOUR_M = 40;    // [假設] whose storeys count for a house with none given
const SHED_M2 = 30;        // [假設] smaller: one storey
const USUAL_LEVELS = 3;    // as for a mapped building with no tags (osm-scenery.js)

const areaOf = ring => ring.reduce((sum, a, i) => { const b = ring[(i + 1) % ring.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
const centreOf = ring => ring.reduce((sum, p) => [sum[0] + p[0] / ring.length, sum[1] + p[1] / ring.length], [0, 0]);
export function inside([x, y], ring) {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax)) odd = !odd;
  }
  return odd;
}
// Points over the ground of a ring, about a metre apart.
export function samples(ring) {
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]), out = [];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const step = Math.max(1, Math.sqrt((x1 - x0) * (y1 - y0) / 600));
  for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) if (inside([x, y], ring)) out.push([x, y]);
  return out.length ? out : [centreOf(ring)];
}
// From a towards b (without b), about a metre apart; round a ring.
const along = (a, b) => {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
  return Array.from({ length: n }, (_, k) => [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
};
const densified = ring => ring.flatMap((a, i) => along(a, ring[(i + 1) % ring.length]));
export const boxOf = ring => ring.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]);
export const meet = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
// through(ring): does a mapped road's middle run under it. The roads' points are filed once: a place has thousands.
function middles(roads) {
  const cells = new Map(), CELL = 32, key = (i, j) => i * 100000 + j;
  for (const { line } of roads) for (const p of [...line.slice(1).flatMap((b, i) => along(line[i], b)), line.at(-1)]) {
    const k = key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL));
    (cells.get(k) ?? cells.set(k, []).get(k)).push(p);
  }
  return ring => {
    const [x0, y0, x1, y1] = boxOf(ring);
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) {
      if (cells.get(key(i, j))?.some(p => inside(p, ring))) return true;
    }
    return false;
  };
}

// Segments with how far from them nothing stands; near(p): the one p is deepest inside, with the nearest point on it.
function corridors(list) {
  const cells = new Map(), CELL = 32, key = (i, j) => i * 100000 + j;
  for (const { line, half, closed } of list) for (let i = 1; i < line.length + (closed ? 1 : 0); i++) {
    const a = line[i - 1], b = line[i % line.length], segment = { a, b, half };
    for (let x = Math.floor((Math.min(a[0], b[0]) - half) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + half) / CELL); x++) {
      for (let y = Math.floor((Math.min(a[1], b[1]) - half) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + half) / CELL); y++) {
        (cells.get(key(x, y)) ?? cells.set(key(x, y), []).get(key(x, y))).push(segment);
      }
    }
  }
  return p => {
    let worst = null;
    for (const { a, b, half } of cells.get(key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))) ?? []) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const q = [a[0] + dx * t, a[1] + dy * t], depth = half - Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (depth > 1e-6 && !(worst?.depth >= depth)) worst = { depth, q, half, along: [dx, dy] };
    }
    return worst;
  };
}

// Points drawn back onto one place count once; points on a straight run add nothing.
function tidy(points) {
  const apart = points.filter((p, i) => Math.hypot(p[0] - points.at(i - 1)[0], p[1] - points.at(i - 1)[1]) > 0.05);
  return apart.filter((p, i) => {
    const a = apart.at(i - 1), b = apart[(i + 1) % apart.length];
    return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 0.05;
  });
}

// The ring with what reaches into a carriageway drawn back to its edge, towards the side the house stands on; null if that does
// not do (a road through the house, or too little left).
function cutBack(ring, road, through) {
  const centre = centreOf(ring);
  const points = densified(ring).map(p => {
    let at = p;
    for (let pass = 0; pass < 4; pass++) {
      const hit = road(at);
      if (!hit) return at;
      const length = Math.hypot(...hit.along) || 1, normal = [-hit.along[1] / length, hit.along[0] / length];
      const side = Math.sign((centre[0] - hit.q[0]) * normal[0] + (centre[1] - hit.q[1]) * normal[1]) || 1;
      at = [hit.q[0] + normal[0] * side * (hit.half + 0.001), hit.q[1] + normal[1] * side * (hit.half + 0.001)];
    }
    return null;
  });
  if (points.includes(null)) return null;
  const out = tidy(points);
  if (out.length < 3 || areaOf(out) < KEPT * areaOf(ring) || areaOf(out) < SMALL_M2) return null;
  return through(out) ? null : out;
}

// The buildings of the map itself, without the second snapshot's: what roads, pavements and signal posts are laid out from,
// so that an added house gives way to them and never the other way round. The same list for the same buildings.
const ownLists = new WeakMap();
export function ownBuildings(buildings) {
  if (!buildings?.some(b => b.footprint_source)) return buildings;
  return ownLists.get(buildings) ?? ownLists.set(buildings, buildings.filter(b => !b.footprint_source)).get(buildings);
}

// Adds to scenery.buildings what `snapshot` has and we do not. project: (lat, lon) to the map's metres.
export function addFootprints(scenery, snapshot, project, { near = () => true } = {}) {
  const stats = { given: 0, already: 0, added: 0, cut: 0, left_out: { road: 0, crossing: 0, railway: 0, water: 0, small: 0 } };
  const road = corridors(scenery.roads.map(({ line, half }) => ({ line, half: half + KERB_M })));
  const crossing = corridors(scenery.crossings.map(({ line }) => ({ line, half: CROSSING_M })));
  const railway = corridors(scenery.railways.filter(r => !r.tunnel && !r.bridge).map(({ line }) => ({ line, half: RAIL_M })));
  const stream = corridors(scenery.water.filter(w => w.line).map(({ line, width }) => ({ line, half: width / 2 })));
  const ponds = scenery.water.filter(w => w.polygon);
  const ours = scenery.buildings.map(b => ({ ring: b.footprint, box: boxOf(b.footprint), levels: b.levels_mapped ? b.levels : null }));
  const through = middles(scenery.roads);
  const added = [];
  for (const row of snapshot.buildings) {
    let ring = row.ring.map(([lon, lat]) => project(lat, lon)), wasCut = false;
    if (ring.length < 3 || !near(ring)) continue;
    stats.given++;
    if (areaOf(ring) < 0) ring.reverse();
    const ground = samples(ring), box = boxOf(ring), by = ours.filter(b => meet(b.box, box));
    if (ground.filter(p => by.some(b => inside(p, b.ring))).length > SHARE_ALREADY * ground.length
      || by.some(b => inside(centreOf(b.ring), ring))) { stats.already++; continue; }
    const points = [...densified(ring), ...ground];
    if (points.some(p => stream(p) || ponds.some(w => inside(p, w.polygon)))) { stats.left_out.water++; continue; }
    if (points.some(p => railway(p))) { stats.left_out.railway++; continue; }
    // A crossing lies on the road: one that only its ends bring past the kerb counts here too.
    if (points.some(p => crossing(p) && !road(p))) { stats.left_out.crossing++; continue; }
    if (points.some(p => road(p)) || through(ring)) {
      const back = cutBack(ring, road, through);
      if (!back) { stats.left_out.road++; continue; }
      ring = back;
      wasCut = true;
      stats.cut++;
    }
    if (areaOf(ring) < SMALL_M2) { stats.left_out.small++; continue; }
    added.push({ row, ring, wasCut });
  }
  const known = [...ours.filter(b => b.levels), ...added.filter(a => a.row.floors).map(a => ({ ring: a.ring, levels: a.row.floors }))]
    .map(b => ({ at: centreOf(b.ring), levels: b.levels }));
  for (const { row, ring, wasCut } of added) {
    const centre = centreOf(ring);
    let levels = row.floors, height = row.height_m;
    const inferred = !levels && !height;
    if (inferred) {
      const around = known.filter(k => Math.hypot(k.at[0] - centre[0], k.at[1] - centre[1]) <= NEIGHBOUR_M).map(k => k.levels).sort((a, b) => a - b);
      levels = areaOf(ring) < SHED_M2 ? 1 : around.length ? around[around.length >> 1] : USUAL_LEVELS;
    }
    levels ??= Math.max(1, Math.round(height / 3.2));
    scenery.buildings.push({ id: row.id, footprint: ring, height: height ?? levels * 3.2 + 0.6, min_height: row.min_height_m ?? 0, kind: "yes", levels,
      ...(row.floors && { levels_mapped: true }), ...(row.height_m && { measured: true }), ...(inferred && { levels_inferred: true }),
      roof: "flat", roof_colour: null, colour: null, material: null, shop: false, variation: hash(row.id), footprint_source: row.source, ...(wasCut && { footprint_cut: true }) });
    stats.added++;
  }
  scenery.footprints = stats;
  if (stats.added) scenery.attribution = snapshot.credit;
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

// The carriageway as drawn (carriageway.js, built with these houses) may reach further than the mapped widths: what it takes of
// an added house is drawn back towards the house's middle, or the house is left out. onRoad(p): p is on it or on its kerb.
export function fitFootprints(scenery, onRoad, posts = []) {
  const stats = scenery.footprints;
  if (!stats) return;
  const atPost = q => posts.some(p => Math.hypot(p[0] - q[0], p[1] - q[1]) < POST_M);
  const taken = q => onRoad(q) || atPost(q);
  for (let i = scenery.buildings.length - 1; i >= 0; i--) {
    const building = scenery.buildings[i];
    // The outline tells: no mapped road runs under an added house (addFootprints), so a road gets in only across its edge.
    if (!building.footprint_source || !(densified(building.footprint).some(taken) || posts.some(p => inside(p, building.footprint)))) continue;
    const centre = centreOf(building.footprint);
    const ring = densified(building.footprint).map(p => {
      for (let t = 0; t < 1; t += 0.05) {
        const q = [p[0] + (centre[0] - p[0]) * t, p[1] + (centre[1] - p[1]) * t];
        if (!taken(q)) return q;
      }
      return null;
    });
    const out = ring.includes(null) ? [] : tidy(ring);
    if (out.length < 3 || areaOf(out) < Math.max(SMALL_M2, KEPT * areaOf(building.footprint)) || densified(out).some(taken) || posts.some(p => inside(p, out))) {
      scenery.buildings.splice(i, 1);
      stats.added--;
      if (building.footprint_cut) stats.cut--;
      stats.left_out.road++;
    } else {
      // In place: the walls, the camera and the lamps read this object.
      building.footprint.splice(0, building.footprint.length, ...out);
      if (!building.footprint_cut) stats.cut++;
      building.footprint_cut = true;
    }
  }
}
