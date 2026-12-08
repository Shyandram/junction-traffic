// Turns a protocol-1 scene map into static meshes plus placement data for dynamic overlays.
// The geometry follows the map literally: lane surfaces from boundaries (or centerline + width),
// real elevation, structures inferred from road_class and height. No invented buildings.
import { MARKING_SPEC, STOP_LINE, TURN_BOX_LINE, crosswalkBarSpans, laneArrow, laneArrowTurns, planLaneMarkings } from "./road-markings.js";
import { DECK_CLEARANCE_M, onDeck } from "./overlap-view.js";
import { SIGNAL_HOUSING_COLOR } from "./signal-lamps.js";
import { MATERIAL, MeshBuilder, color, densify, emissive, nearestStation, offsetPolyline, polylineLength, poseAlong, resample,
  slicePolyline } from "./geometry.js";

export const ROAD_COLORS = {
  town: "#3c4245", rural: "#3f4441", mountain: "#424139", bridge: "#4b5257", tunnel: "#383b3e",
  ramp: "#444648", freeway: "#3a3f43", parking: "#45484a", default: "#3d4246",
  shoulder: "#4a4e50", refuge: "#4d4f4a", cycleway: "#5a3f3a", busway: "#344c63",
};
const DEFAULT_WIDTH = { motorcycle: 2.0, bicycle: 2.0, bridge: 3.6, tunnel: 3.6, freeway: 3.7, default: 3.5 };
const onlyBicycles = lane => lane.allowed_types?.length === 1 && lane.allowed_types[0] === "bicycle";
const MARKING = "#e7e3d3";
const MARKING_YELLOW = "#e2b23a";
const GROUND = "#6c7764";

export function laneWidth(lane) {
  if (Number.isFinite(lane.width_m)) return lane.width_m;
  if (lane.allowed_types?.length === 1 && lane.allowed_types[0] === "motorcycle") return DEFAULT_WIDTH.motorcycle;
  if (onlyBicycles(lane)) return DEFAULT_WIDTH.bicycle;
  return DEFAULT_WIDTH[lane.road_class] ?? DEFAULT_WIDTH.default;
}

export function laneGeometry(lane) {
  const width = laneWidth(lane);
  if (lane.left_boundary_m?.length >= 2 && lane.right_boundary_m?.length >= 2) {
    const left = densify(lane.left_boundary_m, 4);
    const right = densify(lane.right_boundary_m, 4);
    const count = Math.max(left.length, right.length, 2);
    const l = resample(left, count);
    const r = resample(right, count);
    const center = l.map((point, i) => [(point[0] + r[i][0]) / 2, (point[1] + r[i][1]) / 2, (point[2] + r[i][2]) / 2]);
    return { center, left: l, right: r, width };
  }
  if (!(lane.centerline_m?.length >= 2)) return null;
  const center = densify(lane.centerline_m, 4);
  const { left, right } = offsetPolyline(center, width / 2, -width / 2);
  return { center, left, right, width };
}

function collectPoints(map) {
  const points = [];
  for (const lane of map.lanes ?? []) {
    for (const key of ["centerline_m", "left_boundary_m", "right_boundary_m"]) points.push(...(lane[key] ?? []));
  }
  for (const movement of map.movements ?? []) points.push(...(movement.path_m ?? []));
  for (const area of [...(map.crosswalks ?? []), ...(map.waiting_areas ?? []), ...(map.passing_places ?? [])]) {
    points.push(...(area.polygon_m ?? area.path_m ?? []));
  }
  for (const node of map.pedestrian_network?.nodes ?? []) if (node.position_m) points.push(node.position_m);
  return points.filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]));
}

export function sceneBounds(map) {
  const points = collectPoints(map);
  if (!points.length) return { min: [-50, -50, 0], max: [50, 50, 0], center: [0, 0, 0], size: 100 };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis++) {
      const value = point[axis] ?? 0;
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  const center = min.map((value, axis) => (value + max[axis]) / 2);
  return { min, max, center, size: Math.max(max[0] - min[0], max[1] - min[1], 30) };
}

// Lanes as candidate "lower" roads for passesOver: densified once per map, with an xy box and the lowest z, so
// only lanes near and well below an elevated lane are checked point by point. Tunnel lanes are excluded: a
// surface road above a tunnel stays at grade.
const crossingCache = new WeakMap();
function crossingCandidates(lanes) {
  let list = crossingCache.get(lanes);
  if (list) return list;
  list = [];
  for (const lane of lanes) {
    if (!(lane.centerline_m?.length >= 2) || lane.road_class === "tunnel") continue;
    const points = densify(lane.centerline_m, 4);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let minZ = Infinity;
    for (const point of points) {
      box[0] = Math.min(box[0], point[0]); box[1] = Math.min(box[1], point[1]);
      box[2] = Math.max(box[2], point[0]); box[3] = Math.max(box[3], point[1]);
      minZ = Math.min(minZ, point[2] ?? 0);
    }
    list.push({ id: lane.id, points, box, minZ });
  }
  crossingCache.set(lanes, list);
  return list;
}

// Ids of the lanes that `geometry` passes over (at least DECK_CLEARANCE_M higher), in map order.
function overpassedLanes(geometry, laneId, lanes) {
  const found = [];
  const pad = geometry.width;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, maxZ = -Infinity;
  for (const point of geometry.center) {
    x0 = Math.min(x0, point[0]); y0 = Math.min(y0, point[1]);
    x1 = Math.max(x1, point[0]); y1 = Math.max(y1, point[1]);
    maxZ = Math.max(maxZ, point[2] ?? 0);
  }
  for (const other of crossingCandidates(lanes)) {
    if (other.id === laneId || maxZ - other.minZ <= DECK_CLEARANCE_M) continue;
    if (other.box[0] > x1 + pad || other.box[2] < x0 - pad || other.box[1] > y1 + pad || other.box[3] < y0 - pad) continue;
    for (const point of other.points) {
      if (point[0] < x0 - pad || point[0] > x1 + pad || point[1] < y0 - pad || point[1] > y1 + pad) continue;
      const near = nearestStation(geometry.center, point);
      if (near.distance > geometry.width) continue;
      const above = poseAlong(geometry.center, near.s).position[2];
      if (above - (point[2] ?? 0) > DECK_CLEARANCE_M) { found.push(other.id); break; }
    }
  }
  return found;
}

function verticalStrip(mesh, top, bottomZ, col) {
  for (let i = 1; i < top.length; i++) {
    const a = top[i - 1];
    const b = top[i];
    mesh.quad([a[0], a[1], bottomZ(a)], [b[0], b[1], bottomZ(b)], b, a, col);
    mesh.quad(a, b, [b[0], b[1], bottomZ(b)], [a[0], a[1], bottomZ(a)], col);
  }
}

function tunnelShell(mesh, center, width, col, frame) {
  mesh.material = MATERIAL.concrete;
  frame.material = MATERIAL.concrete;
  const radius = width / 2 + 1.3;
  const segments = 8;
  const rings = center.map((point, i) => {
    const prev = center[Math.max(0, i - 1)];
    const next = center[Math.min(center.length - 1, i + 1)];
    const yaw = Math.atan2(next[1] - prev[1], next[0] - prev[0]);
    const nx = -Math.sin(yaw);
    const ny = Math.cos(yaw);
    return Array.from({ length: segments + 1 }, (_, k) => {
      const angle = Math.PI * k / segments;
      const lateral = Math.cos(angle) * radius;
      const up = Math.sin(angle) * (radius * 0.85) + 0.2;
      return [point[0] + nx * lateral, point[1] + ny * lateral, point[2] + up];
    });
  });
  for (let i = 1; i < rings.length; i++) {
    for (let k = 0; k < segments; k++) {
      mesh.quad(rings[i - 1][k], rings[i][k], rings[i][k + 1], rings[i - 1][k + 1], col);
    }
  }
  for (const ring of [rings[0], rings.at(-1)]) {
    for (let k = 0; k < segments; k++) {
      const a = ring[k];
      const b = ring[k + 1];
      frame.box([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], [0.7, 0.7, 0.7], 0, color("#7d7a72"));
    }
  }
}

// Polyline of a pedestrian-network link: its own path_m, or the straight line between its two nodes.
const nodeIndex = new WeakMap();
export function walkLinkPath(network, link) {
  if (link?.path_m?.length >= 2) return link.path_m;
  let nodes = nodeIndex.get(network);
  if (!nodes) nodeIndex.set(network, nodes = new Map((network.nodes ?? []).map(node => [node.id, node])));
  const a = nodes.get(link?.from_node_id)?.position_m, b = nodes.get(link?.to_node_id)?.position_m;
  return a && b ? [a, b] : null;
}

// Width of a crossing given only as a walking path (site imports publish path_m without a polygon).
export const CROSSWALK_WIDTH_M = 3;

// Where a path-only crossing is on the carriageway. Site imports give the whole OSM crossing way, kerb node to kerb
// node, so path_m also runs over verges and medians; markings stop at the kerb. A path station is on the road when it
// lies within half the width of an at-grade lane or junction movement (z within 1 m). Returns
// { line, spans: [[s0, s1]], surface(point) } where surface gives the road height under a point (null off-road).
const roadSpanCache = new WeakMap();
function crossingRoadSpans(crossing, map) {
  if (roadSpanCache.has(crossing)) return roadSpanCache.get(crossing);
  const line = densify(crossing.path_m, 0.5);
  const total = polylineLength(line);
  const mid = poseAlong(line, total / 2).position;
  const reach = total / 2 + 30;
  const surfaces = [];
  const consider = (points, width) => {
    if (!(points?.length >= 2) || nearestStation(points, mid).distance > reach) return;
    surfaces.push({ points, half: (width ?? 3.25) / 2 });
  };
  const lanesById = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  for (const lane of map.lanes ?? []) consider(lane.centerline_m, lane.width_m);
  for (const movement of map.movements ?? []) consider(movement.path_m, movement.width_m ?? lanesById.get(movement.from_lane_id)?.width_m);
  const surface = point => {
    let best = null;
    for (const item of surfaces) {
      const { s, distance } = nearestStation(item.points, point);
      if (distance > item.half) continue;
      const z = poseAlong(item.points, s).position[2] ?? 0;
      if (Math.abs(z - (point[2] ?? 0)) > 1) continue;
      if (!best || distance < best.distance) best = { distance, z };
    }
    return best ? best.z : null;
  };
  const spans = [];
  let open = null;
  const step = 0.25;
  for (let s = 0; s <= total + 1e-9; s += step) {
    const onRoad = surface(poseAlong(line, Math.min(s, total)).position) !== null;
    if (onRoad && open === null) open = s;
    if (!onRoad && open !== null) { spans.push([open, s - step]); open = null; }
  }
  if (open !== null) spans.push([open, total]);
  const value = { line, total, spans: spans.filter(([a, b]) => b - a >= 0.5), surface };
  roadSpanCache.set(crossing, value);
  return value;
}

// Zebra bars along a walking path, only where it crosses the carriageway: bars run with the traffic (across the
// path), sized per §185 (crosswalkBarSpans in road-markings.js). Each corner sits on the road surface below it, so bars follow a graded road.
// Off-road parts of the path are drawn as footway paving.
function pathZebra(mesh, crossing, map, width) {
  const { line, total, spans, surface } = crossingRoadSpans(crossing, map);
  const roadSpans = spans.length ? spans : [[0, total]];
  let from = 0;
  const material = mesh.material;
  for (const [s0, s1] of roadSpans) {
    if (s0 - from > 0.05) {
      mesh.material = MATERIAL.concrete;
      mesh.band(sliceAlong(line, from, s0), 2, color("#8f8b82"), 0.014);
    }
    from = s1;
  }
  if (total - from > 0.05 && spans.length) {
    mesh.material = MATERIAL.concrete;
    mesh.band(sliceAlong(line, from, total), 2, color("#8f8b82"), 0.014);
  }
  mesh.material = material;
  for (const [start, end] of roadSpans) {
    const length = end - start;
    for (const [from, to] of crosswalkBarSpans(length)) {
      const a = poseAlong(line, start + from), b = poseAlong(line, start + to);
      const across = yaw => [-Math.sin(yaw) * width / 2, Math.cos(yaw) * width / 2];
      const [la, lb] = [across(a.yaw), across(b.yaw)];
      const pa = a.position, pb = b.position;
      const corner = (p, l, sign) => {
        const point = [p[0] + l[0] * sign, p[1] + l[1] * sign, p[2] ?? 0];
        return [point[0], point[1], surface(point) ?? point[2]];
      };
      mesh.polygon([corner(pa, la, -1), corner(pb, lb, -1), corner(pb, lb, 1), corner(pa, la, 1)], color(MARKING), 0.035);
    }
  }
}

// Part of a polyline between two stations.
function sliceAlong(line, s0, s1) {
  const points = [poseAlong(line, s0).position];
  let travelled = 0;
  for (let i = 1; i < line.length; i++) {
    travelled += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    if (travelled > s0 && travelled < s1) points.push(line[i]);
  }
  points.push(poseAlong(line, s1).position);
  return points;
}

function crosswalkStripes(mesh, crossing, map) {
  const polygon = crossing.polygon_m;
  if (!(polygon?.length === 4)) {
    if (polygon?.length >= 3) mesh.polygon(polygon, color("#b9b5a5"), 0.03);
    else if (crossing.path_m?.length >= 2) pathZebra(mesh, crossing, map, CROSSWALK_WIDTH_M);
    return;
  }
  // Walking direction follows path_m when present, otherwise the longer pair of sides.
  const [p0, p1, p2, p3] = polygon;
  const along01 = [p1[0] - p0[0], p1[1] - p0[1]];
  const along03 = [p3[0] - p0[0], p3[1] - p0[1]];
  let walkAlong01 = Math.hypot(...along01) >= Math.hypot(...along03);
  if (crossing.path_m?.length >= 2) {
    const path = [crossing.path_m.at(-1)[0] - crossing.path_m[0][0], crossing.path_m.at(-1)[1] - crossing.path_m[0][1]];
    const dot01 = Math.abs(path[0] * along01[0] + path[1] * along01[1]) / (Math.hypot(...along01) || 1);
    const dot03 = Math.abs(path[0] * along03[0] + path[1] * along03[1]) / (Math.hypot(...along03) || 1);
    walkAlong01 = dot01 >= dot03;
  }
  const [a, b, c, d] = walkAlong01 ? [p0, p1, p2, p3] : [p0, p3, p2, p1];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const lerp = (u, v, t) => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t, (u[2] ?? 0) + ((v[2] ?? 0) - (u[2] ?? 0)) * t];
  for (const [from, to] of crosswalkBarSpans(length)) {
    const [t0, t1] = [from / length, to / length];
    mesh.polygon([lerp(a, b, t0), lerp(a, b, t1), lerp(d, c, t1), lerp(d, c, t0)], color(MARKING), 0.035);
  }
}

// Direction of travel at a stop line, from its lane or the nearest lane end.
function stopLineFrame(map, stop, lanesById) {
  const [a, b] = [stop.line_m[0], stop.line_m.at(-1)];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ((a[2] ?? 0) + (b[2] ?? 0)) / 2];
  let lane = stop.lane_id ? lanesById.get(stop.lane_id) : null;
  let yaw;
  if (lane?.centerline_m?.length >= 2) {
    const c = lane.centerline_m;
    let best = 1;
    let bestDistance = Infinity;
    for (let i = 1; i < c.length; i++) {
      const distance = Math.hypot(c[i][0] - mid[0], c[i][1] - mid[1]) + Math.hypot(c[i - 1][0] - mid[0], c[i - 1][1] - mid[1]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    yaw = Math.atan2(c[best][1] - c[best - 1][1], c[best][0] - c[best - 1][0]);
  } else {
    let bestDistance = Infinity;
    for (const candidate of map.lanes ?? []) {
      const c = candidate.centerline_m;
      if (!(c?.length >= 2)) continue;
      const end = c.at(-1);
      const distance = Math.hypot(end[0] - mid[0], end[1] - mid[1]);
      if (distance < bestDistance) {
        bestDistance = distance;
        yaw = Math.atan2(end[1] - c.at(-2)[1], end[0] - c.at(-2)[0]);
      }
    }
  }
  if (yaw === undefined) yaw = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
  const forward = [Math.cos(yaw), Math.sin(yaw)];
  const rightOf = point => forward[0] * (point[1] - mid[1]) - forward[1] * (point[0] - mid[0]) < 0;
  const right = rightOf(a) ? a : b;
  const rightNormal = [forward[1], -forward[0]];
  return { mid, yaw, right, rightNormal };
}

export function buildScene(scene, { showGuides = true, tunnelCutaway = true } = {}) {
  const map = scene.map;
  const bounds = sceneBounds(map);
  // Ground level from the roads at grade: tunnel lanes run below it, so they must not pull it down (a street over a
  // tunnel would otherwise stand on an earth wall down to the tunnel floor).
  let surfaceMin = Infinity;
  for (const lane of map.lanes ?? []) {
    if (lane.road_class === "tunnel") continue;
    for (const point of lane.centerline_m ?? []) surfaceMin = Math.min(surfaceMin, point[2] ?? 0);
  }
  const groundZ = Math.min(0, Number.isFinite(surfaceMin) ? surfaceMin : bounds.min[2]) - 0.02;
  const opaque = new MeshBuilder();
  const transparent = new MeshBuilder();
  const ground = new MeshBuilder();
  const lanesById = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  const geometries = new Map();
  // Upper decks: raised lanes and junction paths that pass over another road each build into their own mesh, so the
  // renderer can fade or clip them (overlap-view.js). Roads that cross nothing stay in `opaque`.
  const decks = [];
  const deckFor = (id, center, width, under) => {
    const builder = new MeshBuilder();
    const zs = center.map(point => point[2] ?? 0);
    const deck = { id, builder, center, width, zMin: Math.min(...zs), zMax: Math.max(...zs), under };
    decks.push(deck);
    return builder;
  };

  // Ground plane sized from the scene with a margin; a faint grid is drawn separately as lines.
  const margin = Math.max(60, bounds.size * 0.45);
  const [x0, y0] = [bounds.min[0] - margin, bounds.min[1] - margin];
  const [x1, y1] = [bounds.max[0] + margin, bounds.max[1] + margin];
  // Drawn first in its own mesh so land-cover layers can sit between ground and roads without z-fighting.
  ground.material = MATERIAL.ground;
  ground.quad([x0, y0, groundZ], [x1, y0, groundZ], [x1, y1, groundZ], [x0, y1, groundZ], color(GROUND), [0, 0, 1]);

  // Paved areas (sandbox extension, drawn only): junction surface the movement strips alone would leave unpaved.
  opaque.material = MATERIAL.asphalt;
  for (const area of map.paved_areas ?? []) {
    if (area.polygon_m?.length >= 3) opaque.polygon(area.polygon_m, color(ROAD_COLORS.default), 0.003);
  }
  // Movement surfaces fill junction interiors between lanes.
  for (const movement of map.movements ?? []) {
    if (!(movement.path_m?.length >= 2)) continue;
    const incoming = lanesById.get(movement.incoming_lane_id);
    const width = movement.width_m ?? (incoming ? Math.min(laneWidth(incoming), 4.2) : 3.5);
    const path = densify(movement.path_m, 2);
    const { left, right } = offsetPolyline(path, width / 2, -width / 2);
    const movementClass = movement.road_class ?? (incoming?.road_class === "tunnel" ? "tunnel" : "default");
    const tunnel = movementClass === "tunnel";
    const raised = !tunnel && path.some(point => point[2] - groundZ > 0.45);
    const over = raised ? overpassedLanes({ center: path, width }, `movement:${movement.id ?? ""}`, map.lanes ?? []) : [];
    const road = over.length ? deckFor(`movement:${movement.id ?? `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`}`, path, width, over) : opaque;
    road.material = MATERIAL.asphalt;
    road.strip(left, right, color(ROAD_COLORS[movementClass] ?? ROAD_COLORS.default), 0.004);
    // Raised junction paths (a sloped single-lane neck, a ramp link) get the same earth skirt as raised lanes.
    if (raised) {
      road.material = MATERIAL.ground;
      const under = movementClass === "bridge" ? point => point[2] - 0.9 : () => groundZ;
      verticalStrip(road, left, under, color("#7a705c"));
      verticalStrip(road, right, under, color("#7a705c"));
    }
  }

  // Created before the lanes so their direction chevrons (a viewing aid, not paint) can go on the guide layer.
  const guides = new MeshBuilder();
  for (const lane of map.lanes ?? []) {
    const geometry = laneGeometry(lane);
    if (!geometry) continue;
    geometries.set(lane.id, geometry);
    const roadClass = onlyBicycles(lane) ? "cycleway" : lane.road_class ?? "default";
    const surfaceClass = lane.allowed_types?.length === 1 && lane.allowed_types[0] === "bus" ? "busway" : roadClass;
    const surface = color(ROAD_COLORS[surfaceClass] ?? ROAD_COLORS.default);
    const elevated = geometry.center.some(point => point[2] - groundZ > 0.45);
    const over = elevated && roadClass !== "tunnel" ? overpassedLanes(geometry, lane.id, map.lanes ?? []) : [];
    const road = over.length ? deckFor(lane.id, geometry.center, geometry.width, over) : opaque;
    road.material = MATERIAL.asphalt;
    road.strip(geometry.left, geometry.right, surface, 0.008);
    if (elevated && roadClass !== "tunnel") {
      // A raised lane that passes over another lane is a bridge (piers, open below), not an embankment.
      const bridge = roadClass === "bridge" || over.length > 0;
      const skirt = bridge ? point => point[2] - 0.9 : () => groundZ;
      const side = color(bridge ? "#8c918f" : "#7a705c");
      road.material = bridge ? MATERIAL.concrete : MATERIAL.ground;
      verticalStrip(road, geometry.left, skirt, side);
      verticalStrip(road, geometry.right, skirt, side);
      if (bridge) {
        const total = geometry.center.length;
        for (let i = 0; i < total; i += Math.max(1, Math.round(28 / 4))) {
          const point = geometry.center[i];
          const height = point[2] - 0.9 - groundZ;
          if (height > 1) road.box([point[0], point[1], groundZ + height / 2], [1.3, 1.3, height], 0, color("#92968f"));
        }
        for (const edge of [geometry.left, geometry.right]) {
          verticalStrip(road, edge.map(point => [point[0], point[1], point[2] + 0.95]), point => point[2] - 0.95, color("#a9afb0"));
        }
      }
    }
    if (roadClass === "tunnel") {
      tunnelShell(tunnelCutaway ? transparent : opaque, geometry.center, geometry.width,
        tunnelCutaway ? color("#a9b4c2", 0.16) : color("#6b6a64"), opaque);
    }
    // Edge, lane and centre lines are planned for all lanes together after this loop; here only the refuge outline
    // and the direction chevrons.
    opaque.material = MATERIAL.paint;
    transparent.material = MATERIAL.generic;
    // Emergency refuge bays: dashed yellow outline like passing places.
    if (roadClass === "refuge") opaque.band([...geometry.left, ...[...geometry.right].reverse(), geometry.left[0]], 0.12, color("#d8c27a"), 0.035, [1.2, 0.8]);
    if (roadClass === "shoulder" || roadClass === "refuge" || !showGuides) continue;
    const chevron = roadClass === "cycleway" ? color("#e8c85a") : color("#8f938e");
    let travelled = 0;
    for (let i = 1; i < geometry.center.length; i++) {
      const a = geometry.center[i - 1];
      const b = geometry.center[i];
      travelled += Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (travelled < 24) continue;
      travelled = 0;
      const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const f = [Math.cos(yaw), Math.sin(yaw)];
      const l = [-f[1], f[0]];
      const size = Math.min(1.1, geometry.width * 0.28);
      const tip = [b[0] + f[0] * size, b[1] + f[1] * size, b[2]];
      guides.polygon([tip, [b[0] - f[0] * size + l[0] * size, b[1] - f[1] * size + l[1] * size, b[2]],
        [b[0] - f[0] * size * 0.4, b[1] - f[1] * size * 0.4, b[2]],
        [b[0] - f[0] * size - l[0] * size, b[1] - f[1] * size - l[1] * size, b[2]]], chevron, 0.028);
    }
  }

  // Longitudinal markings (road-markings.js): shoulders as road surface beyond the edge line, then the lines.
  const plan = planLaneMarkings(map, geometries);
  opaque.material = MATERIAL.asphalt;
  const deckOf = new Map(decks.map(deck => [deck.id, deck]));
  for (const shoulder of plan.shoulders) {
    const lane = lanesById.get(shoulder.laneId);
    const geometry = geometries.get(shoulder.laneId);
    const roadClass = lane.road_class ?? "default";
    const { left, right } = offsetPolyline(geometry.center, -geometry.width / 2, -geometry.width / 2 - shoulder.width);
    const target = deckOf.get(shoulder.laneId)?.builder ?? opaque;
    target.material = MATERIAL.asphalt;
    target.strip(left, right, color(ROAD_COLORS[roadClass] ?? ROAD_COLORS.default), 0.008);
  }
  opaque.material = MATERIAL.paint;
  // A line belongs to a deck when its middle lies on that deck's road surface (width plus the paint's own offset).
  const lineTarget = points => {
    if (!decks.length) return opaque;
    const mid = points[Math.floor(points.length / 2)];
    const deck = decks.find(item => onDeck(mid, { ...item, width: item.width + 2 }));
    return deck ? deck.builder : opaque;
  };
  for (const line of plan.lines) {
    const spec = MARKING_SPEC[line.style];
    const points = line.offset ? offsetPolyline(line.points, line.offset, line.offset).left : line.points;
    const target = lineTarget(line.points);
    target.material = MATERIAL.paint;
    target.band(points, spec.width, color(spec.color === "yellow" ? MARKING_YELLOW : MARKING, 1), 0.03, spec.dash);
  }

  for (const place of map.passing_places ?? []) {
    if (place.polygon_m?.length >= 3) {
      opaque.material = MATERIAL.asphalt;
      opaque.polygon(place.polygon_m, color(ROAD_COLORS.default), 0.006);
      opaque.material = MATERIAL.paint;
      opaque.band([...place.polygon_m, place.polygon_m[0]], 0.12, color("#d8c27a"), 0.03, [1.2, 0.8]);
    }
  }

  if (showGuides) {
    for (const movement of map.movements ?? []) {
      if (movement.path_m?.length >= 2) guides.band(densify(movement.path_m, 2), 0.08, color("#9aa49a", 1), 0.04, [1.2, 1.2]);
    }
  }

  // Pedestrian network (map.pedestrian_network): footways as pale paving, refuge-island links as a raised island
  // with a kerb line. Crosswalk links are drawn by their crosswalk. Both directions of a footway are one band.
  const network = map.pedestrian_network;
  if (network?.links?.length) {
    const drawn = new Set();
    for (const link of network.links) {
      if (link.crosswalk_id) continue;
      const path = walkLinkPath(network, link);
      if (!path) continue;
      const key = [link.from_node_id, link.to_node_id].sort().join("|");
      if (drawn.has(key)) continue;
      drawn.add(key);
      if (link.refuge_id) {
        opaque.material = MATERIAL.concrete;
        opaque.band(path, 2.2, color("#a7a092"), 0.1);
        opaque.material = MATERIAL.paint;
        const { left, right } = offsetPolyline(densify(path, 2), 1.1, -1.1);
        for (const edge of [left, right]) opaque.band(edge, 0.12, color("#d8c27a"), 0.11);
      } else {
        opaque.material = MATERIAL.concrete;
        opaque.band(path, 1.5, color("#8f8b82"), 0.014);
      }
    }
  }

  // Emergency pullovers (map.emergency_pullovers): a vehicle-length dashed box ending at the stop front on the refuge
  // lane, a solid stop bar, and a blue emergency-bay sign on the kerb side (right of travel for right-hand traffic).
  const kerbSign = map.import_metadata?.driving_side === "left" ? 1 : -1;
  for (const pullover of map.emergency_pullovers ?? []) {
    const lane = lanesById.get(pullover.refuge_lane_id);
    if (!(lane?.centerline_m?.length >= 2) || !Number.isFinite(pullover.stop_front_s_m)) continue;
    const half = (lane.width_m ?? 3) / 2 - 0.25;
    const stop = Math.min(pullover.stop_front_s_m, polylineLength(lane.centerline_m));
    const across = s => {
      const { position, yaw } = poseAlong(lane.centerline_m, s);
      const nx = -Math.sin(yaw), ny = Math.cos(yaw);
      return [[position[0] + nx * half, position[1] + ny * half, position[2]], [position[0] - nx * half, position[1] - ny * half, position[2]], position, yaw];
    };
    opaque.material = MATERIAL.paint;
    const [stopLeft, stopRight, stopCenter, yaw] = across(stop);
    opaque.band([stopLeft, stopRight], 0.3, color("#e8e6dc"), 0.03);
    const start = Math.max(0, stop - 6);
    for (const side of [0, 1]) {
      const edge = [];
      for (let s = start; s < stop; s += 1) edge.push(across(s)[side]);
      edge.push(across(stop)[side]);
      opaque.band(edge, 0.15, color("#e8e6dc"), 0.03, [1, 0.6]);
    }
    opaque.band([across(start)[0], across(start)[1]], 0.15, color("#e8e6dc"), 0.03, [1, 0.6]);
    const offset = (lane.width_m ?? 3) / 2 + 0.6;
    const base = [stopCenter[0] - Math.sin(yaw) * offset * kerbSign, stopCenter[1] + Math.cos(yaw) * offset * kerbSign, stopCenter[2] ?? 0];
    opaque.material = MATERIAL.metal;
    opaque.box([base[0], base[1], base[2] + 1.1], [0.08, 0.08, 2.2], 0, color("#8a8f8c"));
    opaque.box([base[0], base[1], base[2] + 2.3], [0.06, 0.7, 0.7], yaw, color("#2f5fb3"));
  }

  opaque.material = MATERIAL.paint;
  for (const crossing of map.crosswalks ?? []) if (crossing.painted !== false) crosswalkStripes(opaque, crossing, map);
  // 待轉區 (§191): white outline only.
  for (const box of map.waiting_areas ?? []) {
    if (!(box.polygon_m?.length >= 3)) continue;
    opaque.band([...box.polygon_m, box.polygon_m[0]], TURN_BOX_LINE.width, color(MARKING), 0.04);
  }
  for (const stop of map.stop_lines ?? []) {
    if (stop.line_m?.length >= 2 && stop.painted !== false) opaque.band(stop.line_m, STOP_LINE.width, color(MARKING), 0.04);
  }
  // §188 lane arrows on each lane that ends at a stop line, for the turns its movements allow. The arrow's tip sits
  // ARROW_SETBACK_M before the stop line: assumed (needs source), §188 gives the arrow, not its position.
  const ARROW_SETBACK_M = 5;
  const laneArrows = [];
  for (const stop of map.stop_lines ?? []) {
    const geometry = geometries.get(stop.lane_id);
    if (!geometry || !(stop.line_m?.length >= 2)) continue;
    const arrow = laneArrow(laneArrowTurns(map, stop.lane_id));
    if (!arrow) continue;
    const mid = poseAlong(stop.line_m, polylineLength(stop.line_m) / 2).position;
    const tail = nearestStation(geometry.center, mid).s - ARROW_SETBACK_M - 5.0;
    if (tail < 0) continue;
    const { position, yaw } = poseAlong(geometry.center, tail);
    const place = ([s, l]) => [position[0] + Math.cos(yaw) * s - Math.sin(yaw) * l, position[1] + Math.sin(yaw) * s + Math.cos(yaw) * l, position[2] ?? 0];
    for (const [a, b] of arrow.stems) opaque.band([place(a), place(b)], arrow.stemWidth, color(MARKING), 0.036);
    for (const polygon of arrow.polygons) opaque.polygon(polygon.map(place), color(MARKING), 0.036);
    laneArrows.push({ laneId: stop.lane_id, turns: laneArrowTurns(map, stop.lane_id) });
  }
  for (const exit of map.exit_lines ?? []) {
    if (exit.line_m?.length >= 2) opaque.band(exit.line_m, 0.2, color("#9aa39b"), 0.04, [0.6, 0.6]);
  }

  // Roadside stop slots published by the core (curb parking, illegal stops, other obstacles).
  for (const slot of map.roadside_stops ?? []) {
    const geometry = geometries.get(slot.lane_id);
    if (!geometry || !Number.isFinite(slot.s_m)) continue;
    const { position, yaw } = poseAlong(geometry.center, slot.s_m);
    const offset = slot.lateral_offset_m ?? 0;
    const cx = position[0] - Math.sin(yaw) * offset;
    const cy = position[1] + Math.cos(yaw) * offset;
    const length = slot.length_m ?? 6;
    const width = slot.width_m ?? 2.4;
    const f = [Math.cos(yaw) * length / 2, Math.sin(yaw) * length / 2];
    const l = [-Math.sin(yaw) * width / 2, Math.cos(yaw) * width / 2];
    const corners = [[cx - f[0] - l[0], cy - f[1] - l[1], position[2]], [cx + f[0] - l[0], cy + f[1] - l[1], position[2]],
      [cx + f[0] + l[0], cy + f[1] + l[1], position[2]], [cx - f[0] + l[0], cy - f[1] + l[1], position[2]]];
    const tint = slot.kind === "curb-parking" ? "#e7e3d3" : "#e2694f";
    opaque.band([...corners, corners[0]], 0.12, color(tint), 0.045, slot.kind === "curb-parking" ? null : [0.5, 0.4]);
  }

  // Lane-change zones: the shared edge between source and target over source_s_m. A zone where changing is
  // allowed is real dashed paint, so it replaces the solid edge; a prohibited crossing keeps the solid line;
  // a zone that only opens behind a stopped queue is shown as a guide. Edges are kept for the work-zone overlay.
  // Zones over the same edge (both directions of one lane pair) are grouped: crossing allowed both ways is a
  // dashed line, allowed one way is a dashed line on the source side beside a solid line on the target side.
  const zoneEdges = new Map();
  const dashedMergeEdges = [];
  const edgeGroups = new Map();
  for (const zone of map.lane_change_zones ?? []) {
    const source = geometries.get(zone.source_lane_id);
    const target = geometries.get(zone.target_lane_id);
    if (!source || !target || !(zone.source_s_m?.length >= 2)) continue;
    const length = polylineLength(source.center);
    // source_s_m is [start, end] or the zone's full station list.
    const [s0, s1] = [Math.max(0, zone.source_s_m[0]), Math.min(length, zone.source_s_m[zone.source_s_m.length - 1])];
    if (!(s1 > s0)) continue;
    const mid = poseAlong(source.center, (s0 + s1) / 2).position;
    const probe = nearestStation(target.center, mid);
    const towardTarget = poseAlong(target.center, probe.s).position;
    const leftDistance = nearestStation(source.left, towardTarget).distance;
    const rightDistance = nearestStation(source.right, towardTarget).distance;
    const edgeLine = leftDistance <= rightDistance ? source.left : source.right;
    const edgeStart = nearestStation(edgeLine, poseAlong(source.center, s0).position).s;
    const edgeEnd = nearestStation(edgeLine, poseAlong(source.center, s1).position).s;
    const edge = slicePolyline(edgeLine, edgeStart, edgeEnd);
    if (edge.length < 2) continue;
    zoneEdges.set(zone.id, edge);
    // Guides are per zone, whatever the other direction does.
    if (zone.trigger === "stopped-queue") {
      if (showGuides) guides.band(edge, 0.16, color("#e0b65a", 1), 0.05, [3, 6]);
      continue;
    }
    if (zone.prohibited_crossing) {
      if (showGuides) guides.band(edge, 0.28, color("#e5533d", 1), 0.05);
      continue;
    }
    const pair = [zone.source_lane_id, zone.target_lane_id].sort().join("|") + `|${Math.round(s0)}|${Math.round(s1)}`;
    const group = edgeGroups.get(pair) ?? { edge, sources: new Set(), roadClass: lanesById.get(zone.source_lane_id)?.road_class, sourceMid: [] };
    if (zone.marking_style === "dashed") {
      group.dashed = true;
      dashedMergeEdges.push(edge);
    }
    if (!group.sources.has(zone.source_lane_id)) group.sourceMid.push(poseAlong(source.center, (s0 + s1) / 2).position);
    group.sources.add(zone.source_lane_id);
    edgeGroups.set(pair, group);
  }
  // Layers sit ≥ 12 mm apart (edge line 0.03, erase band 0.042, new paint 0.054) so they do not z-fight.
  for (const group of edgeGroups.values()) {
    const { edge } = group;
    opaque.material = MATERIAL.asphalt;
    opaque.band(edge, group.dashed ? 0.55 : 0.16, color(ROAD_COLORS[group.roadClass] ?? ROAD_COLORS.default), 0.042);
    opaque.material = MATERIAL.paint;
    if (group.dashed) {
      opaque.band(edge, 1.2, color("#176a60"), 0.053);
      // §189-1 穿越虛線 (MARKING_SPEC.merge_dashed). The teal band under it is a rendering highlight with no source.
      opaque.band(edge, MARKING_SPEC.merge_dashed.width, color("#ffffff"), 0.068, MARKING_SPEC.merge_dashed.dash);
      continue;
    }
    if (group.sources.size > 1) {
      // Changing allowed both ways: a §182 lane line.
      opaque.band(edge, MARKING_SPEC.lane_dashed.width, color(MARKING), 0.054, MARKING_SPEC.lane_dashed.dash);
      continue;
    }
    const sides = offsetPolyline(edge, 0.1, -0.1);
    const mid = group.sourceMid[0];
    const sourceLeft = nearestStation(sides.left, mid).distance < nearestStation(sides.right, mid).distance;
    // One way: §167 single-sided line, white dashed (§182 pattern) on the side allowed to cross beside white solid.
    opaque.band(sourceLeft ? sides.left : sides.right, 0.1, color(MARKING), 0.054, MARKING_SPEC.lane_dashed.dash);
    opaque.band(sourceLeft ? sides.right : sides.left, 0.1, color(MARKING), 0.054);
  }

  // Rail crossings: a barrier post and crossbuck at the stop end of each crossing movement, rails across the
  // road at the middle of the movement. The arm and lamps are drawn per frame from the crossing phase.
  const railHeads = [];
  for (const crossing of map.rail_crossings ?? []) {
    for (const movementId of crossing.movement_ids ?? []) {
      const movement = map.movements?.find(item => item.id === movementId);
      if (!(movement?.path_m?.length >= 2)) continue;
      const path = densify(movement.path_m, 1);
      const incoming = lanesById.get(movement.incoming_lane_id);
      const width = incoming ? laneWidth(incoming) : 3.5;
      const { position: start, yaw } = poseAlong(path, 0);
      const right = [Math.sin(yaw), -Math.cos(yaw)];
      const base = [start[0] + right[0] * (width / 2 + 0.6), start[1] + right[1] * (width / 2 + 0.6), start[2]];
      opaque.material = MATERIAL.metal;
      opaque.box([base[0], base[1], base[2] + 1.6], [0.16, 0.16, 3.2], 0, color("#e7e3d3"));
      // Warning plate (boxes carry only yaw, so a flat plate stands in for the crossbuck).
      opaque.box([base[0], base[1], base[2] + 3.0], [0.06, 0.9, 0.5], yaw, color("#e7e3d3"));
      opaque.box([base[0], base[1], base[2] + 3.0], [0.07, 0.9, 0.12], yaw, color("#c8322a"));
      opaque.box([base[0], base[1], base[2] + 1.0], [0.36, 0.36, 0.5], yaw, color("#2a2f31"));
      const total = polylineLength(path);
      const center = poseAlong(path, total / 2);
      const across = [Math.cos(center.yaw + Math.PI / 2), Math.sin(center.yaw + Math.PI / 2)];
      for (const gauge of [-0.72, 0.72]) {
        const f = [Math.cos(center.yaw) * gauge, Math.sin(center.yaw) * gauge];
        const span = width / 2 + 3;
        opaque.band([[center.position[0] + f[0] - across[0] * span, center.position[1] + f[1] - across[1] * span, center.position[2]],
          [center.position[0] + f[0] + across[0] * span, center.position[1] + f[1] + across[1] * span, center.position[2]]],
          0.1, color("#8a8f8c"), 0.05);
      }
      railHeads.push({ crossingId: crossing.id, movementId, base, yaw, width, path });
    }
  }

  // Single-lane sections: dashed amber edges along the shared neck and a yield bar on each approach,
  // yield_setback_m before the incoming lane's end; the bars are coloured per frame by who may enter.
  const singleLaneHeads = [];
  for (const section of map.single_lane_sections ?? []) {
    for (const movementId of section.movement_ids ?? []) {
      const movement = map.movements?.find(item => item.id === movementId);
      if (!(movement?.path_m?.length >= 2)) continue;
      const incoming = lanesById.get(movement.incoming_lane_id);
      const width = incoming ? Math.min(laneWidth(incoming), 4.2) : 3.5;
      const path = densify(movement.path_m, 2);
      const { left, right } = offsetPolyline(path, width / 2, -width / 2);
      opaque.material = MATERIAL.paint;
      for (const edge of [left, right]) opaque.band(edge, 0.12, color("#d8c27a"), 0.035, [1.5, 1.0]);
      const geometry = geometries.get(movement.incoming_lane_id);
      if (!geometry) continue;
      const s = Math.max(0, polylineLength(geometry.center) - (section.yield_setback_m ?? 0));
      const { position, yaw } = poseAlong(geometry.center, s);
      const l = [-Math.sin(yaw) * geometry.width * 0.45, Math.cos(yaw) * geometry.width * 0.45];
      const line = [[position[0] - l[0], position[1] - l[1], position[2]], [position[0] + l[0], position[1] + l[1], position[2]]];
      opaque.band(line, 0.3, color(MARKING), 0.04, [0.5, 0.35]);
      singleLaneHeads.push({ sectionId: section.id, movementId, line, position, yaw });
    }
  }

  if (showGuides) {
    // Diverge segments protected by path_conflicts.
    for (const conflict of map.path_conflicts ?? []) {
      for (const path of conflict.paths ?? []) {
        for (const piece of path) {
          const line = piece.lane_id ? geometries.get(piece.lane_id)?.center : map.movements?.find(item => item.id === piece.movement_id)?.path_m;
          if (!(line?.length >= 2)) continue;
          const slice = slicePolyline(piece.lane_id ? line : densify(line, 2), piece.start_s_m ?? 0, piece.end_s_m ?? polylineLength(line));
          if (slice.length >= 2) guides.band(slice, 1.2, color("#b08ae0", 1), 0.05);
        }
      }
    }
    // Radar fields of view.
    for (const sensor of scene.range_sensors?.sensors ?? []) {
      if (sensor.type !== "radar" || !Array.isArray(sensor.position_m) || !Number.isFinite(sensor.range_m)) continue;
      const [x, y, z] = sensor.position_m;
      const half = sensor.half_fov_rad ?? 0.1;
      const yaw = sensor.yaw_rad ?? 0;
      const arc = Array.from({ length: 9 }, (_, k) => {
        const angle = yaw - half + (2 * half * k) / 8;
        return [x + Math.cos(angle) * sensor.range_m, y + Math.sin(angle) * sensor.range_m, z ?? 0];
      });
      guides.band([[x, y, z ?? 0], arc[0], ...arc.slice(1), [x, y, z ?? 0]], 0.08, color("#9a7ae0", 1), 0.02);
    }
  }

  // Signal heads and STOP signs: poles are static; lamp colors are drawn per frame.
  opaque.material = MATERIAL.metal;
  const signalHeads = [];
  const stopsById = new Map((map.stop_lines ?? []).map(stop => [stop.id, stop]));
  for (const group of map.signal_groups ?? []) {
    // Same-direction lanes side by side (adjacent_right_id) share one pole, at the kerb lane's stop line: a pole at
    // every lane's right end would stand in the neighbouring lane. That head's signal band spans all their stop lines.
    const stopByLane = new Map((group.stop_line_ids ?? []).map(id => stopsById.get(id)).filter(stop => stop?.lane_id && stop.line_m?.length >= 2)
      .map(stop => [stop.lane_id, stop]));
    for (const id of group.stop_line_ids ?? []) {
      const stop = stopsById.get(id);
      if (!(stop?.line_m?.length >= 2)) continue;
      if (stopByLane.has(lanesById.get(stop.lane_id)?.adjacent_right_id)) continue;
      let leftmost = stop;
      for (let lane = lanesById.get(stop.lane_id), hops = 0; stopByLane.has(lane?.adjacent_left_id) && hops < stopByLane.size; hops++) {
        leftmost = stopByLane.get(lane.adjacent_left_id);
        lane = lanesById.get(lane.adjacent_left_id);
      }
      const line = leftmost === stop ? stop.line_m : [leftmost.line_m[0], stop.line_m.at(-1)];
      const frame = stopLineFrame(map, stop, lanesById);
      const base = [frame.right[0] + frame.rightNormal[0] * 0.9, frame.right[1] + frame.rightNormal[1] * 0.9, frame.right[2] ?? 0];
      opaque.box([base[0], base[1], base[2] + 2.2], [0.18, 0.18, 4.4], 0, color("#5d625f"));
      opaque.box([base[0], base[1], base[2] + 4.95], [0.42, 0.42, 1.3], frame.yaw, color(SIGNAL_HOUSING_COLOR));
      signalHeads.push({ groupId: group.id, stopId: id, base, yaw: frame.yaw, line, kind: "vehicle" });
    }
  }
  // Extra vehicle heads placed by the map (sandbox extension, e.g. §221 far-side heads): the same post and housing,
  // lamps facing yaw_rad's approaching traffic, no stop-line band.
  for (const head of map.signal_heads ?? []) {
    if (!(head.position_m?.length >= 2) || !head.signal_group_id) continue;
    const base = [head.position_m[0], head.position_m[1], head.position_m[2] ?? 0];
    const yaw = head.yaw_rad ?? 0;
    opaque.box([base[0], base[1], base[2] + 2.2], [0.18, 0.18, 4.4], 0, color("#5d625f"));
    opaque.box([base[0], base[1], base[2] + 4.95], [0.42, 0.42, 1.3], yaw, color(SIGNAL_HOUSING_COLOR));
    signalHeads.push({ groupId: head.signal_group_id, base, yaw, line: null, kind: "vehicle" });
  }
  // Ends of refuge-island links: a crossing that ends there gets its head on the island, not beside the crossing
  // (the island is narrower than the crosswalk, so a sideways offset would put the post in the carriageway).
  const islandEnds = [];
  for (const link of map.pedestrian_network?.links ?? []) {
    if (!link.refuge_id) continue;
    const path = walkLinkPath(map.pedestrian_network, link);
    if (path) islandEnds.push(path[0], path.at(-1));
  }
  const onIsland = point => islandEnds.some(end => Math.hypot(end[0] - point[0], end[1] - point[1]) < 1.5);
  // Distance to the nearest footway (non-crosswalk, non-island walking link): posts keep clear of the walking lines.
  const footways = (map.pedestrian_network?.links ?? []).filter(link => !link.crosswalk_id && !link.refuge_id)
    .map(link => walkLinkPath(map.pedestrian_network, link)).filter(Boolean);
  const footwayClearance = point => Math.min(Infinity, ...footways.map(path => nearestStation(path, point).distance));
  for (const crossing of map.crosswalks ?? []) {
    if (!crossing.signal_group_id) continue;
    // Pedestrian heads at the two kerb ends: polygon corners, or the ends of the walking path (beside it, at the
    // kerb, so the post does not stand in the walking line).
    let ends = null;
    if (crossing.polygon_m?.length >= 3) ends = [crossing.polygon_m[0], crossing.polygon_m[Math.floor(crossing.polygon_m.length / 2)]];
    else if (crossing.path_m?.length >= 2) {
      // Each end: on a refuge island, the post stands on the island; otherwise at the kerb where the path leaves the
      // carriageway (not at the path end, which for site imports is the sidewalk node), 0.4 m behind the kerb and
      // beside the zebra, moved along the kerb line if it would stand on a footway.
      const half = CROSSWALK_WIDTH_M / 2 + 0.3;
      const { line, total, spans } = crossingRoadSpans(crossing, map);
      const kerbs = spans.length ? [spans[0][0], spans.at(-1)[1]] : [0, total];
      ends = [[0, kerbs[0], 1, -1], [total, kerbs[1], -1, 1]].map(([s, kerb, side, outward]) => {
        const { position, yaw } = poseAlong(line, s);
        if (onIsland(position)) {
          // 0.8 m onto the island along the walking direction, 0.6 m to the side (island half-width 1.1 m).
          return [position[0] + Math.cos(yaw) * 0.8 * outward - Math.sin(yaw) * 0.6 * side,
            position[1] + Math.sin(yaw) * 0.8 * outward + Math.cos(yaw) * 0.6 * side, position[2]];
        }
        const candidates = [];
        for (const back of [0.4, 0.25, 0.7]) {
          const at = poseAlong(line, Math.max(0, Math.min(total, kerb + back * outward)));
          for (const sideways of [half, half + 0.6, half + 1.2]) {
            for (const sign of [side, -side]) {
              candidates.push([at.position[0] - Math.sin(at.yaw) * sideways * sign, at.position[1] + Math.cos(at.yaw) * sideways * sign, at.position[2]]);
            }
          }
        }
        return candidates.find(point => footwayClearance(point) >= 1.15) ?? candidates[0];
      });
    }
    if (!ends) continue;
    for (const corner of ends) {
      const base = [corner[0], corner[1], corner[2] ?? 0];
      opaque.box([base[0], base[1], base[2] + 1.3], [0.12, 0.12, 2.6], 0, color("#5d625f"));
      opaque.box([base[0], base[1], base[2] + 2.75], [0.3, 0.3, 0.62], 0, color(SIGNAL_HOUSING_COLOR));
      signalHeads.push({ groupId: crossing.signal_group_id, base, yaw: 0, kind: "pedestrian" });
    }
  }
  for (const control of map.stop_controls ?? []) {
    const stop = stopsById.get(control.stop_line_id);
    if (!(stop?.line_m?.length >= 2)) continue;
    const frame = stopLineFrame(map, stop, lanesById);
    const base = [frame.right[0] + frame.rightNormal[0] * 0.9, frame.right[1] + frame.rightNormal[1] * 0.9, frame.right[2] ?? 0];
    opaque.box([base[0], base[1], base[2] + 1.1], [0.1, 0.1, 2.2], 0, color("#8a8f8c"));
    for (let k = 0; k < 8; k++) {
      opaque.box([base[0], base[1], base[2] + 2.45], [0.06, 0.76, 0.32], frame.yaw + Math.PI / 2 + k * Math.PI / 8, emissive("#c8322a"));
    }
  }

  // Fixed range sensors from the scene (vehicle-mounted ones follow agents and are skipped here).
  for (const sensor of scene.range_sensors?.sensors ?? []) {
    if (!Array.isArray(sensor.position_m) || sensor.mount !== undefined) continue;
    const [x, y, z] = sensor.position_m;
    opaque.box([x, y, (z ?? 0) / 2], [0.12, 0.12, Math.max(0.2, z ?? 0)], 0, color("#6c706d"));
    opaque.box([x, y, (z ?? 0) + 0.12], [0.36, 0.28, 0.24], sensor.yaw_rad ?? 0, emissive(sensor.type === "lidar" ? "#3fc1b7" : "#9a7ae0"));
  }

  return {
    opaque: opaque.toArray(), transparent: transparent.toArray(),
    decks: decks.map(({ id, builder, center, width, zMin, zMax, under }) => ({ id, mesh: builder.toArray(), center, width, zMin, zMax, under })), guides: guides.toArray(), ground: ground.toArray(),
    bounds, groundZ, signalHeads, laneArrows, railHeads, singleLaneHeads, zoneEdges, geometries,
    mergeBounds: dashedMergeEdges.length ? sceneBounds({ lanes: dashedMergeEdges.map(centerline_m => ({ centerline_m })) }) : null, grid: { x0, y0, x1, y1, z: groundZ + 0.01 },
  };
}
