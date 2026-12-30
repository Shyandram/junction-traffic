// The carriageway of every mapped road, kerb to kerb, and what the map says it carries beyond the simulated lanes. Display only:
// no lane, path or stop line moves. Each side of each road is measured station by station from the best the map records:
// kerb lines and kerb nodes, then the width tag, the separately mapped footway beside it, the lane count, and last a typical
// width for the road class (assumed). Never narrower than the simulated lanes. Laid on the ground: a stretch whose simulated
// lanes are raised or sunk is left to the road that carries them.
import { countryData } from "../countries/index.js";
import { ringTest } from "./ring-test.js";
import { centreMarking, paintRules } from "../render/imported-lines.js";
import { nearestStation, polylineLength, poseAlong, slicePolyline } from "../render/geometry.js";
import { MARKING_SPEC } from "../render/road-markings.js";
import { cycleSymbol, sharrow } from "../render/street-markings.js";
import { countryOf } from "../render/signal-styles.js";

// Whole widths where the map gives neither width nor lanes (assumed).
export const ROAD_WIDTH_M = { motorway: 7.5, trunk: 7.5, primary: 7, secondary: 6.5, tertiary: 6, unclassified: 5.5, residential: 5.5,
  living_street: 4, service: 3, busway: 6, pedestrian: 4, track: 3, cycleway: 2 };
const PARKING_M = { parallel: 2.2, diagonal: 4.5, perpendicular: 5 }; // parking lane depth by orientation (assumed)
const CYCLE_M = 1.5;          // cycle lane width where the map gives none (TSM ch.3, at least 1.5 m; MUTCD value assumed)
const BUFFER_M = 0.6;         // MUTCD 9E.06: diagonals "should" be applied in a buffer of 2 to 3 ft
const STEP_M = 2, REACH_M = 16, MIN_HALF_M = 1.2, BESIDE_M = 6; // sampling and the sanity range of a measured side (assumed)
const HOLD_M = 30;            // a measured side is carried this far through junction mouths and way splits (assumed)
const NODE_HOLD_M = 6;        // a kerb node is a dropped kerb at one spot, often on a corner curve: carried no farther (assumed)
const RAISED_M = 0.45;        // lanes this far off the ground are a structure (scene-builder.js)
const KERB_SIDE_M = 0.16, TAPER = 0.35; // a change of width runs out at about 1 in 3, so that no edge runs across the road (assumed)

const tagged = value => value !== undefined && value !== "no";
const classOf = tags => tags.highway?.replace(/_link$/, "");
// A way through a building (tunnel=building_passage) is at street level, open (underpass.js, scenery.js).
const passage = tags => tags.tunnel === "building_passage";
const hidden = tags => tagged(tags.tunnel) && !passage(tags) || Number(tags.layer) < 0 || tags.indoor === "yes";
// Is a way drawn as a road? Footways, paths and steps are not; crossing and sidewalk cycleways are part of what they cross.
const isRoad = tags => ROAD_WIDTH_M[classOf(tags)] !== undefined && !hidden(tags)
  && !["crossing", "sidewalk", "traffic_island"].includes(tags.cycleway);
const VEHICLE = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "busway"]);
const PATH_LIKE = new Set(["cycleway", "pedestrian", "track"]); // joined among themselves, so that none narrows a road's corner

export function surfaceOf(tags) {
  const s = tags.surface ?? "";
  if (/^concrete/.test(s)) return "concrete";
  if (s === "paving_stones" || s === "bricks") return "paving";
  if (/sett|cobblestone|pebblestone/.test(s)) return "sett";
  if (/^(unpaved|gravel|fine_gravel|compacted|dirt|ground|earth|grass)$/.test(s)) return "gravel";
  if (s) return "asphalt";
  return tags.highway === "pedestrian" ? "paving" : tags.highway === "track" ? "gravel" : "asphalt";
}

// Segments in cells of `size` metres.
function grid(size = 20) {
  // Numbers for keys and a stamp for what is already listed: a string and a Set per query were most of the build time.
  const cells = new Map(), seen = new WeakMap();
  let query = 0;
  const keys = (x0, y0, x1, y1) => {
    const out = [];
    for (let i = Math.floor(x0 / size); i <= Math.floor(x1 / size); i++) for (let j = Math.floor(y0 / size); j <= Math.floor(y1 / size); j++) out.push(i * 1048576 + j);
    return out;
  };
  return {
    add(item, a, b, r = 0) {
      for (const key of keys(Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r)) {
        (cells.get(key) ?? cells.set(key, []).get(key)).push(item);
      }
    },
    line(line, item) { for (let i = 1; i < line.length; i++) this.add({ ...item, a: line[i - 1], b: line[i] }, line[i - 1], line[i]); },
    near([x, y], reach) {
      // A box inside one cell is that cell's own list: no keys to build and nothing listed twice.
      const i = Math.floor((x - reach) / size), j = Math.floor((y - reach) / size);
      if (i === Math.floor((x + reach) / size) && j === Math.floor((y + reach) / size)) return cells.get(i * 1048576 + j) ?? [];
      const out = [];
      query++;
      for (const key of keys(x - reach, y - reach, x + reach, y + reach)) for (const item of cells.get(key) ?? []) {
        if (seen.get(item) !== query) { seen.set(item, query); out.push(item); }
      }
      return out;
    },
  };
}

// Distance along the ray p + d u (d >= 0) to the segment ab, or Infinity.
function ray(p, u, a, b) {
  const ex = b[0] - a[0], ey = b[1] - a[1], cross = u[0] * ey - u[1] * ex;
  if (Math.abs(cross) < 1e-9) return Infinity;
  const ax = a[0] - p[0], ay = a[1] - p[1];
  const d = (ax * ey - ay * ex) / cross, t = (ax * u[1] - ay * u[0]) / cross;
  return d >= 0 && t >= -1e-6 && t <= 1 + 1e-6 ? d : Infinity;
}
const parallel = (t, a, b) => Math.abs((b[0] - a[0]) * t[0] + (b[1] - a[1]) * t[1]) > 0.8 * Math.hypot(b[0] - a[0], b[1] - a[1]);

const segment = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

// Sides the map says carry no footway.
function noFootway(tags, side) {
  const both = tags.sidewalk ?? tags["sidewalk:both"], own = tags[`sidewalk:${side}`];
  return own === "no" || own === undefined && (both === "no" || both === "none" || both === (side === "left" ? "right" : "left"));
}
const WALK_BESIDE_M = 6;
const saysFootway = (tags, side) => {
  const value = tags[`sidewalk:${side}`] ?? tags["sidewalk:both"] ?? tags.sidewalk;
  return value !== undefined && !["no", "none", side === "left" ? "right" : "left"].includes(value);
};

// What the tags put between the travel lanes and the kerb of one side ("left"/"right" of the way's direction).
export function sideUse(tags, side, leftHand) {
  const of = key => tags[`${key}:${side}`] ?? tags[`${key}:both`] ?? tags[key];
  const out = {};
  const parking = tags[`parking:${side}`] ?? tags["parking:both"];
  if (parking === "lane") {
    const how = tags[`parking:${side}:orientation`] ?? tags["parking:both:orientation"] ?? "parallel";
    out.parking = PARKING_M[how] ?? PARKING_M.parallel;
    out.bays = (tags[`parking:${side}:markings`] ?? tags["parking:both:markings"]) === "yes";
  }
  let way = of("cycleway");
  const oneway = tags.oneway === "yes", kerb = leftHand ? "left" : "right";
  // cycleway=lane without a side: both sides of a two-way road, the kerb side of a one-way one.
  if (tags[`cycleway:${side}`] === undefined && tags["cycleway:both"] === undefined && oneway && side !== kerb) way = undefined;
  if (way === "lane") {
    const forwardSide = side === kerb;
    const contra = tags[`cycleway:${side}:oneway`] === "-1" || tags.cycleway === "opposite" || oneway && !forwardSide;
    const type = tags[`cycleway:${side}:lane`] ?? tags["cycleway:both:lane"] ?? tags["cycleway:lane"];
    out.cycle = {
      width: parseFloat(tags[`cycleway:${side}:width`] ?? tags["cycleway:both:width"] ?? tags["cycleway:width"] ?? "") || CYCLE_M,
      // Untyped: a contraflow lane is taken as mandatory, a with-flow one as advisory (assumed).
      mandatory: type === "exclusive" || type !== "advisory" && contra,
      // Ridden along the way's direction? The side of the road says, unless the lane is mapped against it.
      forward: tags[`cycleway:${side}:oneway`] === "-1" ? false : tags[`cycleway:${side}:oneway`] === "yes" ? true : oneway ? !contra : forwardSide,
      buffer: (of("cycleway") === "lane" && (tags[`cycleway:${side}:buffer`] ?? tags["cycleway:both:buffer"] ?? tags["cycleway:buffer"]) === "yes") ? BUFFER_M : 0,
    };
  }
  if (way === "shared_lane") out.shared = true;
  return out;
}

// The simulated lanes of a way, sampled: along the way, how far left and right they reach, and their height.
function laneSamples(way, lanes, geometries, groundZ) {
  const out = [];
  for (const lane of lanes) {
    const geometry = geometries.get(lane.id);
    if (!geometry) continue;
    const length = polylineLength(geometry.center);
    for (let i = 0, n = Math.max(1, Math.ceil(length / STEP_M)); i <= n; i++) {
      const q = poseAlong(geometry.center, length * i / n).position;
      const { s } = nearestStation(way.line, q), pose = poseAlong(way.line, s);
      const lateral = (q[1] - pose.position[1]) * Math.cos(pose.yaw) - (q[0] - pose.position[0]) * Math.sin(pose.yaw);
      out.push({ s, left: lateral + geometry.width / 2, right: geometry.width / 2 - lateral, z: (q[2] ?? 0) - groundZ });
    }
  }
  return out;
}

// Fills the unmeasured stations of one side: between two measured ones closely, at an end from the nearest.
function hold(values, stations, reach = HOLD_M) {
  const known = values.map((v, i) => v === null ? -1 : i).filter(i => i >= 0);
  if (!known.length) return values;
  // A lone odd reading (a kerb at a side road, a bay) gives way to the median of its neighbours.
  const smooth = values.map((v, i) => {
    if (v === null) return null;
    const near = known.filter(k => Math.abs(stations[k] - stations[i]) <= 4).map(k => values[k].value).sort((a, b) => a - b);
    return { ...v, value: near[near.length >> 1] };
  });
  return smooth.map((v, i) => {
    if (v) return v;
    const before = known.findLast(k => k < i), after = known.find(k => k > i);
    if (before !== undefined && after !== undefined && stations[after] - stations[before] <= 2 * reach) {
      const t = (stations[i] - stations[before]) / (stations[after] - stations[before]);
      return { source: smooth[before].source, assumed: smooth[before].assumed, value: smooth[before].value * (1 - t) + smooth[after].value * t };
    }
    const k = [before, after].filter(k => k !== undefined && Math.abs(stations[k] - stations[i]) <= reach)
      .sort((a, b) => Math.abs(stations[a] - stations[i]) - Math.abs(stations[b] - stations[i]))[0];
    return k === undefined ? null : smooth[k];
  });
}

const inside = ([x, y], ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};

// A painted band along a line, in dashes [mark, gap] or whole.
function band(paint, line, width, dash, color) {
  const total = polylineLength(line);
  for (let s = 0; s < total - 0.05; s += dash ? dash[0] + dash[1] : total) {
    const piece = slicePolyline(line, s, Math.min(total, s + (dash ? dash[0] : total)));
    for (let i = 1; i < piece.length; i++) {
      const [a, b] = [piece[i - 1], piece[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < 0.01) continue;
      const n = [-(b[1] - a[1]) / d * width / 2, (b[0] - a[0]) / d * width / 2];
      paint.push({ color, points: [[a[0] - n[0], a[1] - n[1]], [b[0] - n[0], b[1] - n[1]], [b[0] + n[0], b[1] + n[1]], [a[0] + n[0], a[1] + n[1]]] });
    }
  }
}

// A mouth or a driven path cuts the kerb into pieces; a short one with nothing to carry on from reads as a stick lying
// on the road. [假設] shorter than 3 m, and no other piece ends within 1 m of either end.
export function withoutStubs(kerbs) {
  const ends = run => [run.inner[0], run.inner.at(-1)];
  return kerbs.filter(run => run.inner.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - run.inner[i][0], p[1] - run.inner[i][1]), 0) >= 3
    || ends(run).some(p => kerbs.some(other => other !== run && ends(other).some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 1))));
}

// data: { streets: [{ id, line, nodes, tags }], kerbs: [line], kerbNodes, areas: [{ polygon, surface }], turning: [{ position, id }],
// footways: [{ line, width }], buildings, obstacles: [[x, y]] } (osm-scenery.js). lanes and geometries are the simulated ones.
// holes: the open ramps of underpasses (underpass.js), over which there is no ground to lay anything on.
// draw: false leaves out paint and kerbs (roads, strips and contains are the same).
// again: { laid, points } to lay it once more with new obstacles at `points`, measuring only the ways near them.
export function layCarriageway(data, map, geometries, { groundZ = -0.02, holes = [], again = null, draw = true } = {}) {
  const country = countryOf(map), leftHand = map.import_metadata?.driving_side === "left" || countryData(country).side === "left";
  const rules = paintRules(map), { laneWidth_m: laneM, widths, footwayLimit_m } = countryData(country).road;
  const own = Map.groupBy((map.lanes ?? []).filter(lane => lane.source_way_id !== undefined), lane => lane.source_way_id);
  const stats = { kerb: 0, width: 0, footway: 0, lanes: 0, class: 0, simulated: 0, capped: 0 }, skipped = {}, unplaced = [];
  const skip = why => skipped[why] = (skipped[why] ?? 0) + 1;
  const typical = tags => widths[classOf(tags)] ?? ROAD_WIDTH_M[classOf(tags)];

  // Bridges over another road or a railway would be painted on top of it: left out (the ground is flat here).
  const crosses = way => data.streets.concat(data.rails ?? []).some(other => other !== way && !tagged(other.tags.bridge) && !hidden(other.tags)
    && way.line.some((a, i) => i && other.line.some((b, j) => j && ray(way.line[i - 1], [a[0] - way.line[i - 1][0], a[1] - way.line[i - 1][1]], other.line[j - 1], b) < 1 - 1e-6
      && !way.nodes.some(id => other.nodes?.includes(id)))));
  const ways = data.streets.filter(way => {
    if (!isRoad(way.tags) || way.tags.area === "yes" || way.line.length < 2) return false;
    if ((tagged(way.tags.bridge) || Number(way.tags.layer) > 0) && crosses(way)) { skip("bridge over a road or railway"); return false; }
    return true;
  });

  const marks = grid(); // what a side's ray can meet
  for (const line of data.kerbs ?? []) marks.line(line, { kind: "kerb" });
  for (const walk of data.footways ?? []) marks.line(walk.line, { kind: "footway", half: walk.width / 2, toKerb: walk.to_kerb });
  for (const way of ways) marks.line(way.line, { kind: VEHICLE.has(classOf(way.tags)) ? "road" : way.tags.highway === "cycleway" ? "cycleway" : "minor", way });
  for (const building of data.buildings ?? []) if ((building.min_height ?? 0) < 2) marks.line([...building.footprint, building.footprint[0]], { kind: "wall" });
  // A shelter or stop holds the road back; thin things (trees, posts) only in a row: one alone would pinch it into a wedge (15 m assumed).
  const things = data.obstacles ?? [], rowed = o => things.some(q => q !== o && Math.hypot(q[0] - o[0], q[1] - o[1]) <= 15);
  for (const [x, y, r = 0.35, post] of things.filter(o => o[2] > 0.5 || rowed(o))) marks.add({ kind: post ?? "thing", a: [x, y], b: [x, y], r }, [x, y], [x, y]);
  for (const p of data.kerbNodes ?? []) marks.add({ kind: "kerbNode", a: p, b: p }, p, p);
  for (const hole of holes) marks.line([...hole, hole[0]], { kind: "hole" });
  const openings = holes.map(ringTest), open = p => openings.some(has => has(p));
  const overWater = p => (data.water ?? []).some(water => water.polygon ? inside(p, water.polygon)
    : water.line.some((b, i) => i && segment(p, water.line[i - 1], b) <= water.width / 2));

  // One side of one station: what the ray meets.
  function measure(way, items, p, t, u, sideName, simulated, beside) {
    const found = { kerb: Infinity, footway: Infinity, road: Infinity, cap: Infinity, hole: Infinity, post: Infinity };
    const floor = Math.max(MIN_HALF_M, simulated - 0.6), main = VEHICLE.has(classOf(way.tags));
    for (const item of items) {
      if (item.way === way) continue;
      // A signal post planned beside the lanes (scene-builder.js): kept apart, it moves only an assumed edge, from outside the lane.
      if (item.kind === "post") {
        const x = item.a[0] - p[0], y = item.a[1] - p[1], along = Math.abs(x * t[0] + y * t[1]), side = x * u[0] + y * u[1];
        if (beside && along <= 2 * item.r && side >= Math.max(MIN_HALF_M, simulated) && side <= REACH_M) found.post = Math.min(found.post, side - item.r);
        continue;
      }
      if (item.kind === "thing" || item.kind === "kerbNode") {
        const x = item.a[0] - p[0], y = item.a[1] - p[1], along = Math.abs(x * t[0] + y * t[1]), side = x * u[0] + y * u[1];
        if (along > (item.kind === "thing" ? Math.max(1.5, 2 * item.r) : 3) || side < floor || side > REACH_M) continue;
        if (item.kind === "thing") found.cap = Math.min(found.cap, side - item.r);
        else if (side < found.kerb) found.kerb = found.node = side;
        continue;
      }
      const d = ray(p, u, item.a, item.b);
      if (d > REACH_M) continue;
      if (item.kind === "hole") found.hole = Math.min(found.hole, d);
      else if (item.kind === "wall") { if (!passage(way.tags)) found.cap = Math.min(found.cap, d - 0.2); }
      else if (!parallel(t, item.a, item.b)) continue;
      else if (item.kind === "kerb") { if (d >= floor) found.kerb = Math.min(found.kerb, d); }
      // One known to reach the kerb (footway-widths.js) holds the road to its lanes also where these lie on a part of it.
      else if (item.kind === "footway") { if (d - item.half >= floor || item.toKerb && d >= floor) found.footway = Math.min(found.footway, Math.max(floor, d - item.half)); }
      else if (item.kind === "road") { if (d > 0.5) found.road = Math.min(found.road, d); }
      else if (item.kind === "cycleway") { if (d > 0.5) found.cap = Math.min(found.cap, d - 1); } // nearer, it starts on this road
    }
    // Beyond another road's centre line everything belongs to that road.
    if (found.footway > found.road) found.footway = Infinity;
    if (found.kerb > found.road) found.kerb = Infinity;
    if (!main || noFootway(way.tags, sideName)) found.footway = Infinity;
    // A cycle track, footstreet or farm track beside a road would take the road's kerb for its own.
    if (["cycleway", "pedestrian", "track"].includes(way.tags.highway)) found.kerb = Infinity;
    return found;
  }

  // Pass 1: stations, and what the map gives each side.
  // 40 m: beyond a side's ray and the row rule around a new obstacle (assumed).
  const touched = way => again.points.some(p => way.line.some((b, i) => i && segment(p, way.line[i - 1], b) < 40));
  const laid = ways.map(way => {
    const kept = again?.laid.get(way.id);
    if (kept && !touched(way)) return kept;
    const total = polylineLength(way.line), corners = [0];
    for (let i = 1; i < way.line.length; i++) corners.push(corners[i - 1] + Math.hypot(way.line[i][0] - way.line[i - 1][0], way.line[i][1] - way.line[i - 1][1]));
    const stations = [...new Set([...corners, ...Array.from({ length: Math.ceil(total / STEP_M) }, (_, i) => i * STEP_M)])].sort((a, b) => a - b)
      .filter((s, i, all) => !i || s - all[i - 1] > 0.05);
    const samples = laneSamples(way, own.get(way.id) ?? [], geometries, groundZ);
    const at = stations.map(s => {
      const { position, yaw } = poseAlong(way.line, s), t = [Math.cos(yaw), Math.sin(yaw)], n = [-t[1], t[0]];
      const near = samples.filter(q => Math.abs(q.s - s) <= STEP_M * 1.5);
      return { s, x: position[0], y: position[1], t, n, lanes: near.length > 0, ext: [Math.max(0, ...near.map(q => q.left)), Math.max(0, ...near.map(q => q.right))],
        // A foot or cycle bridge no lane runs on has no structure drawn for it: over water it is left out, not laid on the water.
        raised: near.some(q => Math.abs(q.z) > RAISED_M) || open(position)
          || tagged(way.tags.bridge) && !VEHICLE.has(classOf(way.tags)) && !own.get(way.id)?.length && overWater(position) };
    });
    const around = at.map(a => marks.near([a.x, a.y], REACH_M));   // the same for both sides
    const sides = ["left", "right"].map((name, k) => {
      const found = at.map((a, i) => measure(way, around[i], [a.x, a.y], a.t, k ? [-a.n[0], -a.n[1]] : a.n, name, a.ext[k], a.lanes));
      const measured = found.map((f, i) => {
        const limit = Math.max(at[i].ext[k], typical(way.tags) / 2) + (VEHICLE.has(classOf(way.tags)) ? BESIDE_M : 2.5);
        const widest = footwayLimit_m[classOf(way.tags)] ?? Infinity;
        return f.kerb <= limit ? { source: "kerb", value: f.kerb, node: f.node === f.kerb } : f.footway <= limit ? { source: "footway", value: Math.min(f.footway, widest), assumed: widest < f.footway } : null;
      });
      // Kerbs outrank the width tag, which outranks the footway: held separately so that neither leaks into the other's gaps.
      const kerb = hold(measured.map(m => m?.source === "kerb" && !m.node ? m : null), stations);
      const nodes = hold(measured.map(m => m?.node ? m : null), stations, NODE_HOLD_M);
      const footway = hold(measured.map(m => m?.source === "footway" ? m : null), stations);
      // A node on a corner curve lies farther out than the street's kerb: the footway along the street says where that runs.
      return { name, found, kerb: kerb.map((v, i) => v ?? (nodes[i] && !(footway[i] && footway[i].value < nodes[i].value) ? { ...nodes[i], node: true } : null)),
        footway, use: sideUse(way.tags, name, leftHand) };
    });
    return { way, at, stations, sides, own: Boolean(own.get(way.id)?.length) };
  });

  // Pass 2: choose a source for each side of each station.
  for (const road of laid) {
    const { way, at, sides } = road, tags = way.tags;
    const tagWidth = parseFloat(tags.width ?? ""), lanes = parseFloat(tags.lanes ?? "");
    const usual = lanes > 0 ? { source: "lanes", half: lanes * laneM / 2 } : { source: "class", half: typical(tags) / 2 };
    road.travel = usual.half;
    at.forEach((a, i) => {
      a.half = [0, 1].map(k => {
        const side = sides[k], extras = (side.use.parking ?? 0) + (side.use.cycle ? side.use.cycle.width + side.use.cycle.buffer : 0);
        let chosen = side.kerb[i] ?? (tagWidth > 1 && tagWidth < 40 ? { source: "width", value: tagWidth / 2 } : null) ?? side.footway[i]
          ?? { source: usual.source, value: usual.half + extras };
        // A kerb node or a width tag gives way to a mapped footway as it does to a wall.
        const cap = Math.max(MIN_HALF_M, Math.min(side.found[i].cap, side.found[i].footway));
        // A mapped kerb line is where the road ends; anything less certain gives way to what stands there.
        if ((chosen.source !== "kerb" || chosen.node) && cap < chosen.value) {
          const walk = side.found[i].footway <= cap;
          chosen = { source: walk ? "footway" : chosen.source, value: cap, node: chosen.node };
          if (!walk) stats.capped += STEP_M / 2; // a wall or a row of things
        }
        const post = ["lanes", "class"].includes(chosen.source) || chosen.node ? Math.max(MIN_HALF_M, side.found[i].post) : Infinity;
        if (post < chosen.value) chosen = { ...chosen, value: post };
        // Where the assumed limit set the width, it is the assumption that is counted, not the footway.
        if (chosen.assumed && chosen.source === "footway") chosen = { ...chosen, source: "class" };
        a[k ? "sourceRight" : "sourceLeft"] = chosen.value < a.ext[k] ? "simulated" : chosen.source;
        // How far it may be widened from a neighbouring way: not into a wall, a footway or a ramp.
        (a.cap ??= [])[k] = chosen.source === "kerb" ? chosen.value : Math.min(side.found[i].cap, side.found[i].footway, side.found[i].hole - 0.05, post);
        return Math.max(Math.min(chosen.value, side.found[i].hole - 0.05), a.ext[k]);
      });
    });
  }

  // The way ends that meet on each node, roads apart from paths: direction away from the node, halves as seen looking that way.
  const ends = new Map();
  for (const road of laid) for (const [node, i, sign] of [[road.way.nodes[0], 0, 1], [road.way.nodes.at(-1), road.at.length - 1, -1]]) {
    const a = road.at[i], key = `${node}${PATH_LIKE.has(road.way.tags.highway) ? " path" : ""}`;
    if (!a.raised) (ends.get(key) ?? ends.set(key, []).get(key)).push({ road, a, dir: [a.t[0] * sign, a.t[1] * sign], left: sign > 0 ? 0 : 1, right: sign > 0 ? 1 : 0 });
  }
  // One way running on into another (within 60 degrees) has one width at the node, past a side street too: the straightest pair
  // there. The taper below carries the change.
  const dot = ([p, q]) => p.dir[0] * q.dir[0] + p.dir[1] * q.dir[1];
  for (const list of ends.values()) if (list.length > 1) {
    const [p, q] = list.flatMap((p, i) => list.slice(i + 1).map(q => [p, q])).reduce((a, b) => dot(a) <= dot(b) ? a : b);
    if (dot([p, q]) > -0.5) continue;
    for (const [i, j] of [[p.left, q.right], [p.right, q.left]]) {
      // A kerb, width tag or footway says more than a lane count, a class or the lane floor: it holds, else the narrower.
      const known = (end, k) => ["kerb", "width", "footway"].includes(end.a[k ? "sourceRight" : "sourceLeft"]);
      const width = known(p, i) === known(q, j) ? Math.min(p.a.half[i], q.a.half[j]) : known(p, i) ? p.a.half[i] : q.a.half[j];
      for (const [{ road, a: end }, k] of [[p, i], [q, j]]) for (const a of road.at) {
        const carried = Math.min(width, a.cap[k]) - TAPER * Math.abs(a.s - end.s);
        a.half[k] = a === end ? Math.max(a.ext[k], Math.min(width, a.cap[k])) : Math.max(a.half[k], carried);
      }
    }
  }
  for (const { at } of laid) {
    // Widening out is tapered, both ways along the road; the lanes are still covered.
    for (const k of [0, 1]) for (const [from, step] of [[1, 1], [at.length - 2, -1]]) {
      for (let i = from; at[i]; i += step) at[i].half[k] = Math.max(at[i].ext[k], Math.min(at[i].half[k], at[i - step].half[k] + TAPER * Math.abs(at[i].s - at[i - step].s)));
    }
    for (let i = 1; i < at.length; i++) {
      if (at[i].raised) continue;
      stats[at[i].sourceLeft] += (at[i].s - at[i - 1].s) / 2;
      stats[at[i].sourceRight] += (at[i].s - at[i - 1].s) / 2;
    }
  }

  // The carriageway as a test: within `margin` of being inside it (negative: that far inside its edge).
  const cover = grid(5); // asked every few decimetres along sidewalks and fronts
  for (const road of laid) for (let i = 1; i < road.at.length; i++) {
    const [a, b] = [road.at[i - 1], road.at[i]];
    if (a.raised || b.raised) continue;
    const reach = Math.max(...a.half, ...b.half);
    // The box a point must be in to be on this piece, tried first: most of a cell's pieces are not.
    cover.add({ road, a, b, x0: Math.min(a.x, b.x) - reach - 0.1, x1: Math.max(a.x, b.x) + reach + 0.1, y0: Math.min(a.y, b.y) - reach - 0.1, y1: Math.max(a.y, b.y) + reach + 0.1 }, [a.x, a.y], [b.x, b.y], reach);
  }
  // Ways that meet leave a wedge open on the outside of the bend: a fan from the node, edge to edge, closes it.
  const joins = [];
  for (const list of ends.values()) {
    if (list.length < 2) continue;
    const arms = list.map(end => ({ ...end, angle: Math.atan2(end.dir[1], end.dir[0]) })).sort((a, b) => a.angle - b.angle);
    for (const [i, from] of arms.entries()) {
      const to = arms[(i + 1) % arms.length], sweep = ((to.angle - from.angle + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI) - Math.PI;
      if (sweep < 0.05) continue; // the two ribbons overlap on this side
      const [r0, r1] = [from.a.half[from.left], to.a.half[to.right]], steps = Math.ceil(sweep / (Math.PI / 9));
      const points = [[from.a.x, from.a.y], ...Array.from({ length: steps + 1 }, (_, k) => {
        const angle = from.angle + Math.PI / 2 + sweep * k / steps, r = r0 + (r1 - r0) * k / steps;
        return [from.a.x + r * Math.cos(angle), from.a.y + r * Math.sin(angle)];
      })];
      if (points.some(open)) continue;
      const tags = (r0 <= r1 ? from : to).road.way.tags, join = { points, surface: surfaceOf(tags), highway: tags.highway };
      joins.push(join);
      const reach = Math.max(r0, r1);
      cover.add({ join, roads: [from.road, to.road] }, points[0], points[0], reach);
    }
  }
  const covered = (items, p, margin, except) => {
    if (open(p)) return false;
    const wide = Math.max(0, margin);
    for (const { road, a, b, join, roads, x0, x1, y0, y1 } of items) {
      if (p[0] < x0 - wide || p[0] > x1 + wide || p[1] < y0 - wide || p[1] > y1 + wide) continue; // a join has no box
      if (join) {
        const { points } = join, edge = () => Math.min(...points.map((b, i) => segment(p, points.at(i - 1), b)));
        if (!roads.includes(except) && (inside(p, points) ? margin >= 0 || edge() >= -margin : margin > 0 && edge() <= margin)) return true;
        continue;
      }
      if (road === except) continue;
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
      const along = ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / length, side = ((p[1] - a.y) * dx - (p[0] - a.x) * dy) / length;
      const t = Math.max(0, Math.min(1, along / length)), k = side >= 0 ? 0 : 1;
      if (along >= -0.1 && along <= length + 0.1 && Math.abs(side) <= a.half[k] * (1 - t) + b.half[k] * t + margin) return true;
    }
    return false;
  };
  const contains = (p, margin = 0, except = null) => covered(cover.near(p, Math.max(0, margin)), p, margin, except);

  const roads = [], paint = [], kerbs = [], discs = [];
  const walks = grid();
  for (const walk of data.footways ?? []) walks.line(walk.line, { half: walk.width / 2 });
  const onWalk = p => [...walks.near(p, 4)].some(({ a, b, half }) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) <= half + 0.3;
  });
  // The simulated lanes and junction paths: no kerb is drawn across them.
  const driven = grid();
  for (const lane of map.lanes ?? []) { const g = geometries.get(lane.id); if (g) driven.line(g.center, { half: g.width / 2 }); }
  for (const movement of map.movements ?? []) driven.line(movement.path_m ?? [], { half: (movement.width_m ?? 3.25) / 2 }); // as wide as signal-places.js takes it
  const onLane = p => [...driven.near(p, 4)].some(({ a, b, half }) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) < half - 0.1;
  });
  const edge = (a, k, offset = 0) => {
    const sign = k ? -1 : 1, d = a.half[k] + offset;
    return [a.x + a.n[0] * d * sign, a.y + a.n[1] * d * sign];
  };
  const houses = (data.buildings ?? []).filter(b => (b.min_height ?? 0) < 2).map(b => ({ ring: b.footprint,
    x0: Math.min(...b.footprint.map(p => p[0])), x1: Math.max(...b.footprint.map(p => p[0])), y0: Math.min(...b.footprint.map(p => p[1])), y1: Math.max(...b.footprint.map(p => p[1])) }));
  const wall = p => houses.some(h => p[0] >= h.x0 && p[0] <= h.x1 && p[1] >= h.y0 && p[1] <= h.y1 && inside(p, h.ring));
  // Runs of consecutive stations that pass `test`.
  const runs = (list, test) => {
    const out = [[]];
    for (const item of list) if (test(item)) out.at(-1).push(item); else if (out.at(-1).length) out.push([]);
    return out.filter(run => run.length > 1);
  };
  const at3 = points => points.map(([x, y]) => [x, y, 0]);

  for (const road of laid) {
    const { way, at, sides } = road, tags = way.tags, surface = surfaceOf(tags), main = VEHICLE.has(classOf(tags));
    for (const run of runs(at, a => !a.raised)) {
      roads.push({ id: way.id, highway: tags.highway, surface, simulated: road.own, sources: run.map(a => [a.sourceLeft, a.sourceRight]), lanes: run.map(a => a.lanes),
        left: run.map(a => edge(a, 0)), right: run.map(a => edge(a, 1)), centre: run.map(a => [a.x, a.y]) });
    }
    if (!draw) continue; // a first layout, for the posts: widths only
    // One half of a divided road has the median on the side of oncoming traffic: it is kerbed too, so that the ground left
    // between the halves reads as an island and not as a hole in the road. Said by the tag, or by a second one-way of the
    // same name running the other way within 15 m of the station, unless the tag says no or there is no room for the two
    // kerbs: such halves only meet at a painted centre line. [假設] the 15 m.
    const median = tags.oneway === "yes" ? (leftHand ? 1 : 0) : null;
    const halves = median === null || !tags.name || tags.dual_carriageway === "no" ? []
      : laid.filter(other => other !== road && other.way.tags.oneway === "yes" && other.way.tags.name === tags.name && other.way.tags.dual_carriageway !== "no");
    const divided = (a, k) => k === median && (tags.dual_carriageway === "yes" || halves.some(other => other.at.some(b => {
      const dx = b.x - a.x, dy = b.y - a.y, aside = (dx * a.n[0] + dy * a.n[1]) * (k ? -1 : 1);
      return aside > Math.max(1, a.half[k] + b.half[k] + 2 * KERB_SIDE_M) && aside <= 15 && Math.abs(dx * a.n[1] - dy * a.n[0]) < 3 && a.n[0] * b.n[0] + a.n[1] * b.n[1] < -0.7;
    })));

    // Many maps draw the pavement as a way of its own and say nothing on the road: a footway running alongside, within
    // WALK_BESIDE_M of the edge and within about 25 degrees of it, says the same as the tag. [假設] both.
    const paved = (a, k) => {
      const p = edge(a, k), out = k ? [-a.n[0], -a.n[1]] : a.n;
      return [...walks.near(p, WALK_BESIDE_M)].some(({ a: from, b: to }) => {
        const dx = to[0] - from[0], dy = to[1] - from[1], long = Math.hypot(dx, dy);
        if (!long || Math.abs(dx * out[0] + dy * out[1]) / long > 0.4) return false;
        const t = ((p[0] - from[0]) * dx + (p[1] - from[1]) * dy) / long / long;
        if (t < 0 || t > 1) return false;
        const aside = (from[0] + dx * t - p[0]) * out[0] + (from[1] + dy * t - p[1]) * out[1];
        return aside > 0 && aside <= WALK_BESIDE_M;
      });
    };

    // Kerbs: where the map says there is a kerb or a footway and none is drawn there already, and no road crosses.
    for (const [k, side] of sides.entries()) {
      if (!main) break;
      const has = (a, i) => !a.raised && (side.kerb[i] || saysFootway(tags, side.name) || divided(a, k) || paved(a, k)) && !contains(edge(a, k, 0.1), 0, road)
        && !onWalk(edge(a, k, 0.1)) && !wall(edge(a, k, 0.1)) && !open(edge(a, k, 0.1))
        && !onLane(edge(a, k));
      for (const run of runs(at.map((a, i) => ({ a, i })), ({ a, i }) => has(a, i))) kerbs.push({ inner: run.map(({ a }) => edge(a, k)), outer: run.map(({ a }) => edge(a, k, KERB_SIDE_M)) });
    }

    // A line k metres (positive left) from the way's centre, only where this road is clear of others.
    let clear = null;
    const clearRuns = offset => (clear ??= runs(at, a => !a.raised && !contains([a.x, a.y], -0.2, road))).map(run => run.map(a => {
      const d = typeof offset === "function" ? offset(a) : offset;
      return { a, p: [a.x + a.n[0] * d, a.y + a.n[1] * d] };
    }));

    // Centre line: only where the map gives lanes or lane markings and the country paints one; the simulated roads have theirs.
    const two = tags.oneway !== "yes" && tags.junction !== "roundabout";
    if (!road.own && main && two && tags.lane_markings !== "no" && (parseFloat(tags.lanes) >= 2 || tags.lane_markings === "yes")) {
      const speed = parseFloat(tags.maxspeed ?? "") * (/mph/.test(tags.maxspeed ?? "") ? 0.44704 : 1 / 3.6) || undefined;
      const lane = { id: "a", source_highway: tags.highway, source_speed_mps: speed };
      const style = centreMarking(rules, lane, { ...lane, id: "b" }, { stop: new Map() }, road.stations.at(-1), 1, road.travel * 2);
      const spec = MARKING_SPEC[style];
      if (spec) for (const run of clearRuns(0)) {
        const line = at3(run.map(({ p }) => p));
        const offsets = style === "centre_double" ? [-1, 1].map(s => s * (spec.width + spec.gap) / 2) : [0];
        for (const d of offsets) band(paint, d ? line.map((p, i) => [p[0] + run[i].a.n[0] * d, p[1] + run[i].a.n[1] * d, 0]) : line, spec.width, spec.dash, countryData(country).yellowLines ? spec.color : "white");
      }
    }

    // Beyond the travel lanes, from the kerb inward: parking, cycle lane, buffer.
    for (const [k, side] of sides.entries()) {
      const { use } = side, sign = k ? -1 : 1, park = use.parking ?? 0;
      const travel = a => road.own ? a.ext[k] : use.cycle || park ? Math.max(a.half[k] - park - (use.cycle ? use.cycle.width + use.cycle.buffer : 0), MIN_HALF_M) : a.half[k];
      if (use.cycle) {
        const { width, buffer, mandatory, forward } = use.cycle, need = width + buffer + park;
        const fits = a => a.half[k] - need >= (road.own ? a.ext[k] : road.travel) - 0.05;
        const found = clearRuns(0).flatMap(run => runs(run, ({ a }) => fits(a)));
        if (!found.length) unplaced.push({ kind: "cycle_lane", id: way.id, why: "no room beyond the travel lanes" });
        for (const run of found) {
          const line = inset => at3(run.map(({ a }) => [a.x + a.n[0] * sign * (a.half[k] - inset), a.y + a.n[1] * sign * (a.half[k] - inset)]));
          // TSM ch.3: mandatory lane, diagram 1049B, 150 mm solid; advisory, the warning line 1004, 100 mm in 4 m marks. MUTCD 9E: solid.
          const broken = countryData(country).cycleLane.advisoryBroken && !mandatory;
          band(paint, line(park + width), broken ? 0.1 : 0.15, broken ? [4, 2] : null, "white");
          if (buffer) {
            band(paint, line(park + width + buffer), 0.15, null, "white");
            // MUTCD 9E.06: diagonals slant away from the adjacent traffic, 10 ft or more apart.
            const [a, b] = [line(park + width), line(park + width + buffer)], total = polylineLength(a);
            for (let s = 1.5; s + buffer < total; s += 3.05) band(paint, [poseAlong(forward ? a : b, s).position, poseAlong(forward ? b : a, s + buffer).position], 0.15, null, "white");
          }
          const middle = line(park + width / 2), total = polylineLength(middle);
          // A symbol every 50 m, the first 6 m from where riders enter the run (spacing assumed).
          for (let s = 6; s < total - 2; s += 50) {
            const { position, yaw } = poseAlong(middle, forward ? s : total - s), heading = forward ? yaw : yaw + Math.PI;
            const frame = (u, l) => [position[0] + Math.cos(heading) * u - Math.sin(heading) * l, position[1] + Math.sin(heading) * u + Math.cos(heading) * l, 0];
            for (const points of cycleSymbol(frame)) paint.push({ color: "white", points: points.map(p => [p[0], p[1]]) });
          }
        }
      }
      // Bays only where the map says they are marked: a broken line and a tick each 6 m (sizes assumed).
      if (use.bays) for (const run of clearRuns(0).flatMap(run => runs(run, ({ a }) => a.half[k] - park >= travel(a) - 0.05))) {
        const line = inset => at3(run.map(({ a }) => [a.x + a.n[0] * sign * (a.half[k] - inset), a.y + a.n[1] * sign * (a.half[k] - inset)]));
        band(paint, line(park), 0.1, [1, 0.6], "white");
        for (let s = 0; s < polylineLength(line(0)); s += 6) band(paint, [poseAlong(line(0), s).position, poseAlong(line(park), s).position], 0.1, null, "white");
      }
      // Shared lanes of roads without simulated lanes (the simulated ones have theirs from street-markings.js).
      if (use.shared && !road.own && (!countryData(country).cycleLane.sharedByPictogramOnly || tags[`cycleway:${side.name}:lane`] === "pictogram" || tags["cycleway:both:lane"] === "pictogram")) {
        for (const run of clearRuns(a => sign * a.half[k] / 2)) {
          const line = at3(run.map(({ p }) => p)), total = polylineLength(line);
          if (total < 6) continue;
          // The two directions' symbols a third and two thirds along: on a narrow path they would lie on each other side by side.
          const forward = tags.oneway === "yes" || (leftHand ? !k : Boolean(k)), { position, yaw } = poseAlong(line, total * (k + 1) / 3), heading = forward ? yaw : yaw + Math.PI;
          const frame = (u, l) => [position[0] + Math.cos(heading) * u - Math.sin(heading) * l, position[1] + Math.sin(heading) * u + Math.cos(heading) * l, 0];
          for (const points of (countryData(country).cycleLane.symbol === "sharrow" ? sharrow : cycleSymbol)(frame)) paint.push({ color: "white", points: points.map(p => [p[0], p[1]]) });
        }
      }
    }
  }
  // highway=turning_circle: a round head, 1.8 times the road's half width (assumed).
  for (const node of data.turning ?? []) {
    const list = ends.get(String(node.id));
    if (list?.length !== 1) continue;
    const { a, road: { way: { tags } } } = list[0];
    discs.push({ x: a.x, y: a.y, r: Math.min(...a.half) * 1.8, surface: surfaceOf(tags), highway: tags.highway });
  }

  // Asphalt under a mini-roundabout marking, whose arrows are wider than a narrow street (3.5 m radius assumed).
  for (const [x, y] of data.minis ?? []) discs.push({ x, y, r: 3.5, surface: "asphalt" });

  // For crossings, posts and street things: the vehicle roads as strips of even width (within 0.4 m, so that there are few).
  const strips = [];
  for (const road of roads) {
    if (!VEHICLE.has(classOf({ highway: road.highway }))) continue;
    const mid = j => [(road.left[j][0] + road.right[j][0]) / 2, (road.left[j][1] + road.right[j][1]) / 2, groundZ + 0.02];
    const wide = j => Math.hypot(road.left[j][0] - road.right[j][0], road.left[j][1] - road.right[j][1]);
    let strip = null;
    for (let i = 1; i < road.centre.length; i++) {
      const width = Math.min(wide(i - 1), wide(i)), simulated = road.lanes[i - 1] || road.lanes[i];
      if (strip && simulated === strip.simulated && Math.abs(width - strip.width) < 0.4) { strip.path.push(mid(i)); strip.width = Math.min(strip.width, width); }
      else strips.push(strip = { path: [mid(i - 1), mid(i)], width, simulated });
    }
  }
  for (const key of Object.keys(stats)) stats[key] = Math.round(stats[key]);

  // A bridge over nothing but water keeps its street's level (research/site-road-heights.mjs), so nothing raised shows that
  // it is one. Its deck is the mapped man_made=bridge outline, else the road itself, with a parapet along each side.
  function waterDecks() {
    const decks = [], outlines = new Set();
    for (const road of roads) {
      const way = data.streets.find(item => item.id === road.id);
      if (!tagged(way.tags.bridge) || !VEHICLE.has(classOf(way.tags))) continue;
      const wet = road.centre.flatMap((p, i) => i ? [0, 0.25, 0.5, 0.75, 1].map(t => [0, 1].map(k => road.centre[i - 1][k] + (p[k] - road.centre[i - 1][k]) * t)) : []).filter(overWater);
      if (!wet.length) continue;
      const outline = (data.bridges ?? []).find(polygon => wet.some(p => inside(p, polygon)));
      if (outline) {
        if (outlines.has(outline)) continue;
        outlines.add(outline);
        // The sides are the edges running with the road (within 45 degrees); the others are where one drives on and off.
        const sides = outline.map((a, i) => {
          const b = outline[(i + 1) % outline.length], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { s } = nearestStation(way.line, mid);
          return Math.abs(Math.cos(Math.atan2(b[1] - a[1], b[0] - a[0]) - poseAlong(way.line, s).yaw)) > Math.SQRT1_2 ? [a, b] : null;
        });
        const from = sides.indexOf(null) + 1, rails = [];   // start past an end, so that a side is not cut in two
        let rail = null;
        for (let i = 0; i < sides.length; i++) {
          const side = sides[(from + i) % sides.length];
          if (!side) rail = null;
          else if (rail) rail.push(side[1]);
          else rails.push(rail = [...side]);
        }
        decks.push({ polygon: outline, rails });
      } else {
        // 0.3 m outside the road's edge (assumed).
        const out = (edge, other) => edge.map((p, i) => {
          const dx = p[0] - other[i][0], dy = p[1] - other[i][1], long = Math.hypot(dx, dy) || 1;
          return [p[0] + dx / long * 0.3, p[1] + dy / long * 0.3];
        });
        const rails = [out(road.left, road.right), out(road.right, road.left)];
        decks.push({ polygon: [...rails[0], ...rails[1].toReversed()], rails });
      }
    }
    return decks;
  }
  // `contains` for many points within `r` of `p`, with no margin outwards: the pieces are gathered once.
  contains.around = (p, r) => {
    const items = cover.near(p, r).filter(({ join, x0, x1, y0, y1 }) => join || !(p[0] < x0 - r || p[0] > x1 + r || p[1] < y0 - r || p[1] > y1 + r));
    return (q, margin = 0) => covered(items, q, margin, null);
  };
  // Whether any laid piece could cover a point within `r` of this one (never says no where one does).
  contains.near = (p, r) => cover.near(p, r).some(({ x0, x1, y0, y1 }) => !(p[0] < x0 - r || p[0] > x1 + r || p[1] < y0 - r || p[1] > y1 + r));
  return { decks: waterDecks(), laid: new Map(laid.map(road => [road.way.id, road])), roads, paint, kerbs: withoutStubs(kerbs), discs: discs.filter(d => !open([d.x, d.y])), joins, areas: (data.areas ?? []).filter(area => !area.polygon.some(open)), strips, contains, stats, skipped, unplaced };
}
