// Turns a protocol-1 scene map into static meshes plus placement data for dynamic overlays.
// The geometry follows the map literally: lane surfaces from boundaries (or centerline + width),
// real elevation, structures inferred from road_class and height. No invented buildings.
import { junctionMouths, linesPast } from "./lines-through.js";
import { CROSSWALK_WIDTH_M, LINE_LANES, MARKING_SPEC, STOP_LINE, TURN_BOX_LINE, crosswalkBarSpans, laneArrow, laneArrowTurns, planLaneMarkings } from "./road-markings.js";
import { junctionFill, junctionStrips } from "./junction-paving.js";
import { edgeRuns, goesOn } from "./deck-edges.js";
import { BEAM_M, FOOT_M, planPiers, SOFFIT_M } from "./bridge-piers.js";
import { cutOut, headWall, hillTunnel, shade, underpass } from "./underpass.js";
import { drain } from "./deferred.js";
import { groundOf, grownBy, hillMouth, retainingWall, tunnelEnd } from "./hillside.js";
import { armPieces, arrowTail, clearStopLine, clipPaint, controlledAreas, crossingAreas, junctionInterior, leftWaitMarks, offCrossings, outsideAreas, outsideBlanks, paintBlanks, separateZebras, touches, twBars, zebraPlan } from "./junction-paint.js";
import { DECK_CLEARANCE_M, onDeck } from "./overlap-view.js";
import { busLaneSymbols } from "./bus-lane-marks.js";
import { isBusLane, paintRules } from "./imported-lines.js";
import { crossingPaint, mappedArrows, onCarriageway, streetMarks, cycleCrossingMarks } from "./street-markings.js";
import { layCarriageway } from "../scenery/carriageway.js";
import { islandGrounds, laidRoad, nearIsland } from "../scenery/pockets.js";
import { buildTerrain } from "../scenery/terrain.js";
import { COUNTDOWN, HORIZONTAL_FACE, PEDESTRIAN_LAMPS, RAIL_LAMPS, SIGNAL_HOUSING_COLOR, VEHICLE_LAMPS, VERTICAL_FACE, equipmentFrame } from "./signal-lamps.js";
import { planTaiwan, armPipe } from "./tw-signals.js";
import { countryOf } from "./signal-styles.js";
import { countryData } from "../countries/index.js";
import { inPolygon } from "../country-coarse.js";
import { deriveWalks } from "./derived-walks.js";
import { PLANTED_MAX_M, carriageway, footing, planSignals } from "./signal-places.js";
import { MATERIAL, MeshBuilder, RAIL_HEAD, color, densify, emissive, nearestStation, offsetPolyline, polylineLength, poseAlong, resample,
  slicePolyline, dashPolyline } from "./geometry.js";
import { roundedRectangle } from "./template-builder.js";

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

function roadSurfaceSections(points = []) {
  const sections = [];
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay, az] = points[i - 1], [bx, by, bz] = points[i];
    if (ax === bx && ay === by && (az ?? 0) !== (bz ?? 0)) {
      sections.push(points.slice(start, i));
      start = i;
    }
  }
  sections.push(points.slice(start));
  return sections;
}

export function laneGeometry(lane) {
  const width = laneWidth(lane);
  if (lane.left_boundary_m?.length >= 2 && lane.right_boundary_m?.length >= 2) {
    const authoredLeft = roadSurfaceSections(lane.left_boundary_m), authoredRight = roadSurfaceSections(lane.right_boundary_m);
    const stepped = roadSurfaceSections(lane.centerline_m).length > 1;
    const aligned = authoredLeft.length === authoredRight.length && authoredLeft.every((points, i) => points.length > 1 && authoredRight[i].length > 1);
    if (aligned && (!stepped || authoredLeft.length > 1)) {
      const left = [], right = [];
      for (const [i, section] of authoredLeft.entries()) {
        const l = densify(section, 4), r = densify(authoredRight[i], 4);
        const count = Math.max(l.length, r.length, 2);
        for (const point of resample(l, count)) left.push(point);
        for (const point of resample(r, count)) right.push(point);
      }
      const center = left.map((point, i) => [(point[0] + right[i][0]) / 2, (point[1] + right[i][1]) / 2, (point[2] + right[i][2]) / 2]);
      return { center, left, right, width };
    }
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

// A raised road's side stands upright, so it is a retaining wall or a deck's edge, concrete either way: earth does not.
// The raised lanes and junction paths, each with what lies beside its two sides (deck-edges.js). Returns by key
// ("movement:..." for a path): { bridge, sides: [left runs, right runs], ends: [] ends where an embankment stops }.
function raisedStrips(map, groundZ, lanesById) {
  const strips = [];
  const up = path => path.some(point => (point[2] ?? 0) - groundZ > 0.45);
  for (const lane of map.lanes ?? []) {
    const geometry = laneGeometry(lane);
    if (!geometry || lane.road_class === "tunnel" || !up(geometry.center)) continue;
    strips.push({ key: lane.id, center: geometry.center, width: geometry.width, edges: [geometry.left, geometry.right],
      bridge: lane.road_class === "bridge" || overpassedLanes(geometry, lane.id, map.lanes ?? []).length > 0 });
  }
  for (const movement of map.movements ?? []) {
    if (!(movement.path_m?.length >= 2)) continue;
    const from = lanesById.get(movement.incoming_lane_id), to = lanesById.get(movement.outgoing_lane_id);
    if ((movement.road_class ?? from?.road_class) === "tunnel") continue;
    const path = densify(movement.path_m, 2);
    if (!up(path)) continue;
    const width = movement.width_m ?? (from ? Math.min(laneWidth(from), 4.2) : 3.5);
    const { left, right } = offsetPolyline(path, width / 2, -width / 2);
    const key = movementKey(movement);
    strips.push({ key, center: path, width, edges: [left, right], bridge: movement.road_class === "bridge"
      || from?.road_class === "bridge" && to?.road_class === "bridge" || overpassedLanes({ center: path, width }, key, map.lanes ?? []).length > 0 });
  }
  const found = new Map(strips.map(strip => [strip.key, { strip, sides: strip.edges.map((edge, i) => edgeRuns(strips, strip, edge, i ? -1 : 1)) }]));
  // Beside a bridge for most of a side is on that bridge.
  const long = points => points.reduce((sum, p, i) => sum + (i ? Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), 0);
  for (const { strip, sides } of found.values()) {
    if (strip.bridge) continue;
    strip.bridge = sides.some((runs, i) => runs.filter(run => !run.open && [...run.others].some(other => other.bridge))
      .reduce((sum, run) => sum + long(run.points), 0) > long(strip.edges[i]) / 2);
  }
  const banks = strips.filter(strip => !strip.bridge);
  // An end in the air is closed: an embankment's, where no other goes on, to the ground; a bridge's below.
  for (const one of found.values()) {
    one.bridge = one.strip.bridge;
    one.walls = [];
    one.ends = one.bridge ? [] : [false, true].filter(atEnd => (atEnd ? one.strip.center.at(-1) : one.strip.center[0])[2] - groundZ > 0.45 && !goesOn(banks, one.strip, atEnd));
  }
  closeCutDecks(map, groundZ, strips, found);
  return found;
}
// A bridge's end is in the air where nothing goes on from it and no path joins it to a lane: the map's edge cuts it off. The
// lanes cut there side by side at one level are one deck's end, closed as one: to the ground, or, where a road runs under any
// of them, by a face the depth of the deck's sides.
function closeCutDecks(map, groundZ, strips, found) {
  const ways = [...(map.lanes ?? []).map(lane => [lane.centerline_m, laneWidth(lane)]), ...(map.movements ?? []).map(move => [move.path_m, move.width_m ?? 3.5])];
  const under = ([x, y, z]) => ways.some(([path, width]) => {
    if (!(path?.length >= 2)) return false;
    const near = nearestStation(path, [x, y]);
    return near.distance < width / 2 + 2 && (poseAlong(path, near.s).position[2] ?? 0) < z - 1.5;
  });
  const joined = [new Set((map.movements ?? []).map(move => move.outgoing_lane_id)), new Set((map.movements ?? []).map(move => move.incoming_lane_id))];
  const ends = [...found.values()].filter(one => one.bridge).flatMap(one => [false, true].map(atEnd => {
    const { center, width, edges } = one.strip, p = atEnd ? center.at(-1) : center[0], { yaw } = poseAlong(center, atEnd ? polylineLength(center) : 0);
    const out = atEnd ? yaw : yaw + Math.PI;
    return { one, atEnd, p, half: width / 2, u: [Math.cos(out), Math.sin(out)], corners: edges.map(edge => atEnd ? edge.at(-1) : edge[0]) };
  })).filter(end => end.p[2] - groundZ > 0.45);
  const along = (a, point) => (point[0] - a.p[0]) * a.u[0] + (point[1] - a.p[1]) * a.u[1];
  const across = (a, point) => (point[1] - a.p[1]) * a.u[0] - (point[0] - a.p[0]) * a.u[1];
  // Cut together: facing the same way, abreast and at one level (1.5 m along and between their sides, assumed).
  const together = (a, b) => a.u[0] * b.u[0] + a.u[1] * b.u[1] > 0.9 && Math.abs(along(a, b.p)) < 1.5 && Math.abs(across(a, b.p)) < a.half + b.half + 1.5
    && Math.abs(a.p[2] - b.p[2]) <= 0.8;
  const dead = ends.filter(end => {
    const { strip } = end.one;
    if (strip.key.startsWith("movement:") || joined[end.atEnd ? 1 : 0].has(strip.key)) return false;
    const beside = new Set(ends.filter(other => other !== end && together(end, other)).map(other => other.one.strip));
    return !goesOn(strips.filter(other => !beside.has(other)), strip, end.atEnd);
  });
  while (dead.length) {
    const group = [dead.shift()];
    for (let i = 0; i < group.length; i++) for (let k = dead.length - 1; k >= 0; k--) if (together(group[i], dead[k])) group.push(...dead.splice(k, 1));
    const first = group[0], corners = group.flatMap(end => end.corners).sort((a, b) => across(first, a) - across(first, b));
    const over = group.some(end => under(end.p));
    first.one.walls.push({ top: [corners[0], corners.at(-1)], foot: over ? point => point[2] - 0.9 : () => groundZ });
  }
}

// A bridge's ends on a hillside: a wall under the deck down into the ground.
function abutments(mesh, bridges, groundHeightAt, paint) {
  mesh.material = MATERIAL.concrete;
  for (const { center, width } of bridges) for (const [p, next] of [[center[0], center[1]], [center.at(-1), center.at(-2)]]) {
    const long = Math.hypot(next[0] - p[0], next[1] - p[1]) || 1, u = [(next[0] - p[0]) / long, (next[1] - p[1]) / long], h = width / 2;
    const at = (along, side) => [p[0] + u[0] * along - u[1] * side, p[1] + u[1] * along + u[0] * side], ring = [at(-0.4, h), at(1.2, h), at(1.2, -h), at(-0.4, -h)];
    const top = p[2] - 0.06, foot = Math.min(top - 0.5, ...ring.map(q => groundHeightAt(...q)), groundHeightAt(...at(3, h)), groundHeightAt(...at(3, -h))) - 1;
    ring.forEach((a, i) => { const b = ring[(i + 1) % 4]; mesh.quad([...a, foot], [...a, top], [...b, top], [...b, foot], paint); });
  }
}

const movementKey = movement => `movement:${movement.id ?? `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`}`;

// The sides of one raised strip into `mesh`: on an outer side the skirt, and on a bridge the parapet; between lanes of one
// deck only the paving of the gap. An embankment that stops short is closed by an end wall.
// banked: the land itself comes up to an embankment (scenery/terrain.js), which then has no sides of its own.
function raisedSides(mesh, { bridge, sides, ends, walls, strip }, { groundZ, surface, lift, skirtCol, material, banked }) {
  const skirt = bridge ? point => point[2] - 0.9 : () => groundZ;
  for (const [index, runs] of sides.entries()) {
    const direction = index ? 1 : -1;   // towards the middle of the lane
    for (const run of runs) {
      if (!run.open) {
        if (run.fill) {
          mesh.material = MATERIAL.asphalt;
          mesh.strip(index ? run.points : run.fill, index ? run.fill : run.points, surface, lift);
        }
        continue;
      }
      if (banked && !bridge) continue;
      mesh.material = material;
      verticalStrip(mesh, run.points, skirt, skirtCol, !index);
      if (!bridge) continue;
      const paint = color("#a9afb0");
      const top = run.points.map(([x, y, z]) => [x, y, z + 0.95]);
      const inner = offsetPolyline(top, direction * 0.13, 0).left;
      verticalStrip(mesh, top, point => point[2] - 0.95, paint, direction < 0);
      verticalStrip(mesh, inner, point => point[2] - 0.95, paint, direction > 0);
      mesh.strip(top, inner, paint);
      for (const [i, reverse] of [[0, direction > 0], [top.length - 1, direction < 0]]) {
        const a = top[i], b = inner[i];
        const foot = ([x, y, z]) => [x, y, z - 0.95];
        const cap = [foot(a), foot(b), b, a];
        if (reverse) cap.reverse();
        mesh.quad(...cap, paint);
      }
    }
  }
  mesh.material = material;
  if (!banked) for (const atEnd of ends) {
    const [left, right] = strip.edges.map(edge => atEnd ? edge.at(-1) : edge[0]);
    verticalStrip(mesh, atEnd ? [right, left] : [left, right], () => groundZ, skirtCol, false);
  }
  for (const { top, foot } of walls) verticalStrip(mesh, top, foot, skirtCol, false);
}

function verticalStrip(mesh, top, bottomZ, col, leftSide) {
  for (let i = 1; i < top.length; i++) {
    const a = top[i - 1];
    const b = top[i];
    const face = [[a[0], a[1], bottomZ(a)], [b[0], b[1], bottomZ(b)], b, a];
    if (leftSide) face.reverse();
    mesh.quad(...face, col);
  }
}

function taperedPost(mesh, base, height, radius, topRadius, paint) {
  const at = dz => [base[0], base[1], base[2] + dz];
  mesh.limb(base, at(height), radius, paint, topRadius, 12);
  const flange = color("#676d6a");
  mesh.limb(base, at(0.06), radius * 1.75, flange, radius * 1.75, 12);
  mesh.limb(at(0.06), at(0.16), radius * 1.42, flange, radius * 1.02, 12);
}

function equipmentCase(mesh, center, [depth, width, height], yaw, radius, paint, far = false) {
  if (far) return mesh.box(center, [depth, width, height], yaw, paint, { bottom: true });
  const at = equipmentFrame(center, yaw);
  const dx = depth / 2, dy = width / 2, dz = height / 2;
  const bevel = Math.min(radius * 0.55, dz * 0.4);
  const ring = (z, inset) => roundedRectangle(inset - dx, inset - dy, dx - inset, dy - inset, z, radius - inset, 2)
    .map(vertex => at(...vertex));
  const rings = [ring(-dz, bevel), ring(-dz + bevel, 0), ring(dz - bevel, 0), ring(dz, bevel)];
  for (let i = 1; i < rings.length; i++) {
    const lo = rings[i - 1], hi = rings[i];
    for (let k = 0; k < lo.length; k++) {
      const next = (k + 1) % lo.length;
      mesh.quad(lo[k], lo[next], hi[next], hi[k], paint);
    }
  }
  const bottom = rings[0], top = rings.at(-1);
  for (let k = 1; k + 1 < bottom.length; k++) {
    mesh.triangle(bottom[0], bottom[k + 1], bottom[k], paint, [0, 0, -1]);
    mesh.triangle(top[0], top[k], top[k + 1], paint, [0, 0, 1]);
  }
}

// The square front of one lamp with its round opening, and the visor round it: `reach` long on top, cut back evenly to `foot` of that
// below. Dark inside, as photographs from every country show.
const HOOD_SIDES = 24, FAR_HOOD_SIDES = 16, HOOD_THICK_M = 0.01, HOOD_INSIDE = "#141816";
function lampHood(mesh, at, face, left, height, opening, [panelHalf, reach, foot = 0], housing = SIGNAL_HOUSING_COLOR, far = false) {
  const paint = color(housing), inside = color(HOOD_INSIDE), base = at(0, 0, 0);
  const rim = (depth, angle, radius) => at(depth, left + Math.cos(angle) * radius, height + Math.sin(angle) * radius);
  const outward = (angle, sign) => at(0, Math.cos(angle) * sign, Math.sin(angle) * sign).map((v, i) => v - base[i]);
  const corner = angle => panelHalf / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
  const lip = angle => face - reach * (foot + (1 - foot) * (1 + Math.sin(angle)) / 2), outer = opening + HOOD_THICK_M;
  // Far off: fewer sides and no lip. The dark inside stays, or the visor would turn the housing's colour.
  const sides = far ? FAR_HOOD_SIDES : HOOD_SIDES, edges = far ? 4 : sides;
  for (let k = 0; k < edges; k++) {
    const [a, b] = [k, k + 1].map(i => 2 * Math.PI * i / edges + (far ? Math.PI / 4 : 0));
    mesh.quad(rim(face, a, corner(a)), rim(face, b, corner(b)), rim(face + 0.12, b, corner(b)), rim(face + 0.12, a, corner(a)), paint);
  }
  for (let k = 0; k < sides; k++) {
    const a = 2 * Math.PI * k / sides, b = 2 * Math.PI * (k + 1) / sides;
    // The emitter stays in the overlay mesh: the panel leaves a circular opening for it.
    mesh.quad(rim(face, a, corner(a)), rim(face, a, opening), rim(face, b, opening), rim(face, b, corner(b)), paint);
    mesh.smoothQuad([rim(face, a, outer), rim(lip(a), a, outer), rim(lip(b), b, outer), rim(face, b, outer)], [a, a, b, b].map(angle => outward(angle, 1)), paint);
    mesh.smoothQuad([rim(face, b, opening), rim(lip(b), b, opening), rim(lip(a), a, opening), rim(face, a, opening)], [b, b, a, a].map(angle => outward(angle, -1)), inside);
    if (!far) mesh.quad(rim(lip(a), a, opening), rim(lip(b), b, opening), rim(lip(b), b, outer), rim(lip(a), a, outer), paint);
  }
}

// A lid over a square face and a cheek on either side that slopes back to nothing below.
function squareHood(mesh, at, face, height, half, reach, paint) {
  mesh.quad(at(face, -half, height + half), at(face, half, height + half), at(face - reach, half, height + half), at(face - reach, -half, height + half), paint);
  for (const side of [-half, half]) mesh.triangle(at(face, side, height - half), at(face, side, height + half), at(face - reach, side, height + half), paint);
}

function vehicleSignalHardware(mesh, base, yaw) {
  taperedPost(mesh, base, 4.5, 0.095, 0.068, color("#858d89"));
  const [x, y, z] = base;
  equipmentCase(mesh, [x, y, z + 4.95], [0.42, 0.42, 1.3], yaw, 0.045, color(SIGNAL_HOUSING_COLOR));
  const at = equipmentFrame(base, yaw);
  for (const [, height] of VEHICLE_LAMPS.positions) {
    lampHood(mesh, at, -VEHICLE_LAMPS.depth, 0, height, VEHICLE_LAMPS.radius, [0.156, 0.18]);
  }
}

// A mast arm with horizontal faces (tw-signals.js decides where): galvanised post and pipe, a head of three square sections in line
// with the pipe (armPipe).
function mastArmHardware(mesh, arm, arms, groundZ, heads) {
  const steel = color("#8f9694"), housing = color(SIGNAL_HOUSING_COLOR), z = arm.base[2], at = equipmentFrame(arm.base, arm.yaw);
  const { path, bent, raised, post } = armPipe(arm, arms);
  if (!arm.column) {
    const foot = postFoot(mesh, arm.base, arm.bracket, groundZ);
    taperedPost(mesh, foot, z - foot[2] + post, 0.13, 0.095, steel);
  }
  const ahead = at(1, 0, 0).map((v, i) => v - arm.base[i]);
  heads.add(path[Math.floor(path.length / 2)], MATERIAL.metal, (part, far) => part.pipe(path, bent ? 0.09 : 0.06, steel, 0.045, bent || raised ? ahead : [0, 0, 1], far ? 8 : 14));
  const [depth, width, high] = HORIZONTAL_FACE.housing, section = width / HORIZONTAL_FACE.lamps.length;
  for (const face of arm.faces) {
    const front = equipmentFrame(face.base, face.yaw);
    heads.add(front(0, 0, HORIZONTAL_FACE.height), MATERIAL.generic, (part, far) => {   // painted, not bare metal
      for (const [, lateral, height] of HORIZONTAL_FACE.lamps) {
        equipmentCase(part, front(0, lateral, height), [depth, section - 0.01, high], face.yaw, 0.045, housing, far);
        lampHood(part, front, -HORIZONTAL_FACE.depth, lateral, height, HORIZONTAL_FACE.radius, HORIZONTAL_FACE.hood, SIGNAL_HOUSING_COLOR, far);
      }
    });
  }
}

// The signal heads, each built twice: as seen near by and, simpler, from far off. The renderer draws one of the two (drawStatic).
// at: where it hangs; first and count are vertices of the mesh the version is in.
class HeadParts {
  near = new MeshBuilder();
  far = new MeshBuilder();
  parts = [];
  add(at, material, draw) {
    const range = (mesh, far) => { const first = mesh.vertexCount; mesh.material = material; draw(mesh, far); return { first, count: mesh.vertexCount - first }; };
    this.parts.push({ at, near: range(this.near, false), far: range(this.far, true) });
  }
}

// One head of a country style at `base`, lamps facing yaw's approaching traffic: case, backing board and border, hoods.
function headHardware(mesh, style, face, base, yaw, far) {
  const at = equipmentFrame(base, yaw), paint = color(style.housing), heights = face.lamps.map(([, , z]) => z);
  const middle = (Math.min(...heights) + Math.max(...heights)) / 2, [x, y, z] = base;
  // An arrow lamp's own small case is round its one lamp, not round the middle of the head above it.
  equipmentCase(mesh, face.arrow ? at(0, face.lamps[0][1], middle) : [x, y, z + middle], face.case, yaw, 0.045, paint, far);
  if (style.board) {
    // A thin plate just in front of the case, so it shows round the head; the border (GB) is four strips on it.
    const { width, height, border } = style.board, front = -face.case[0] / 2;
    const plate = (left, up, w, h, forward, tone) => equipmentCase(mesh, at(forward, left, up), [0.02, w, h], yaw, 0.004, tone, far);
    plate(0, middle, width, height, front - 0.005, paint);
    if (border) {
      const white = color("#eceee8"), edge = front - 0.02;
      for (const side of [-1, 1]) {
        plate(side * (width - border) / 2, middle, border, height, edge, white);
        plate(0, middle + side * (height - border) / 2, width, border, edge, white);
      }
    }
  }
  for (const [, lateral, height] of face.lamps) lampHood(mesh, at, -face.depth, lateral, height, face.radius, face.hood, style.housing, far);
}

// Where a post's shaft starts: on the ground plane when the road beside it is low. Beside a higher road it starts at the road's
// height, on a concrete ledge from the deck edge (`bracket`, signal-places.js footing; its size is assumed).
function postFoot(mesh, base, bracket, groundZ) {
  if (base[2] - groundZ <= PLANTED_MAX_M) return [base[0], base[1], Math.min(base[2], groundZ)];
  if (bracket) {
    const yaw = Math.atan2(base[1] - bracket[1], base[0] - bracket[0]), long = Math.hypot(base[0] - bracket[0], base[1] - bracket[1]) + 0.25;
    mesh.box([bracket[0] + Math.cos(yaw) * long / 2, bracket[1] + Math.sin(yaw) * long / 2, base[2] - 0.1], [long, 0.45, 0.2], yaw, color("#8c918f"), { bottom: true });
  }
  return base;
}

// A planned post (signal-places.js) with its heads; returns the face each head is lit with.
function signalPost(mesh, style, post, groundZ, heads) {
  const metal = color(style.post), face = post.low ? style.low : style.face;
  const top = Math.max(...face.lamps.map(([, , z]) => z)), bottom = Math.min(...face.lamps.map(([, , z]) => z));
  const at = equipmentFrame(post.base, post.yaw), foot = postFoot(mesh, post.base, post.bracket, groundZ), sunk = post.base[2] - foot[2];
  if (post.arm !== undefined) {
    // An upright head is strapped to the arm by its middle, the arm passing behind it (7 of 7 photographs of Illinois); a lying one
    // hangs under its arm.
    const upright = top > bottom, arm = upright ? (top + bottom) / 2 : top + 0.4, behind = upright ? face.case[0] / 2 + 0.09 : 0;
    taperedPost(mesh, foot, sunk + arm + 0.6, 0.14, 0.1, metal);
    if (behind) mesh.limb(at(0, 0, arm), at(behind, 0, arm), 0.09, metal, 0.09, 12);
    mesh.pipe([at(behind, 0, arm), at(behind, post.arm + Math.sign(post.arm) * 0.3, arm)], 0.085, metal, 0.055);
    if (!upright) for (const head of post.faces) mesh.limb(equipmentFrame(head.base, post.yaw)(0, 0, top), equipmentFrame(head.base, post.yaw)(0, 0, arm), 0.03, metal, 0.03, 6);
  } else {
    taperedPost(mesh, foot, sunk + bottom - 0.1, 0.075, 0.057, metal);
    for (const head of post.faces.slice(1)) mesh.limb([post.base[0], post.base[1], post.base[2] + bottom - 0.2], equipmentFrame(head.base, post.yaw)(0, 0, bottom - 0.2), 0.035, metal, 0.035, 6);
  }
  for (const head of post.faces) heads.add([head.base[0], head.base[1], head.base[2] + top], MATERIAL.generic,   // painted, not bare metal
    (part, far) => headHardware(part, style, head.face ?? face, head.base, post.yaw, far));
  return face;
}

function stopSign(mesh, base, yaw) {
  const at = equipmentFrame(base, yaw);
  const face = (depth, radius) => Array.from({ length: 8 }, (_, i) => {
    const angle = (i + 0.5) * Math.PI / 4;
    return at(depth, radius * Math.cos(angle), 2.45 + radius * Math.sin(angle));
  });
  const back = face(0.026, 0.40), edge = face(-0.035, 0.40), red = face(-0.036, 0.365);
  for (let i = 1; i < 7; i++) {
    mesh.triangle(back[0], back[i], back[i + 1], color("#777e7c"));
    mesh.triangle(edge[0], edge[i + 1], edge[i], color("#f0eee4"));
    mesh.triangle(red[0], red[i + 1], red[i], color("#c8322a"));
  }
  for (let i = 0; i < 8; i++) {
    const next = (i + 1) % 8;
    mesh.quad(edge[i], edge[next], back[next], back[i], color("#966059"));
  }
}

function bridgePier(mesh, [x, y], groundZ, height, yaw, deckWidth) {
  const at = equipmentFrame([x, y, groundZ], yaw);
  const plinth = Math.min(0.16, height * 0.11);
  const foot = Math.min(0.68, height * 0.25);
  const capital = Math.min(1.38, height * 0.40);
  const halfCap = Math.min(1.44, deckWidth * 0.39);
  const profile = [[0, 0.67, 0.67], [plinth, 0.67, 0.67],
    [foot * 0.55, 0.61, 0.61], [foot, 0.52, 0.53], [height - capital, 0.52, 0.53]];
  for (let k = 1; k <= 5; k++) {
    const t = k / 5;
    const flare = t ** 3;
    profile.push([height - capital * (1 - t), 0.52 + flare * 0.26, 0.53 + flare * (halfCap - 0.53)]);
  }
  const rings = profile.map(([z, forward, across]) =>
    roundedRectangle(-forward, -across, forward, across, z, 0.23, 3).map(point => at(...point)));
  const concrete = color("#92968f");
  for (let i = 1; i < rings.length; i++) {
    const lower = rings[i - 1], upper = rings[i];
    for (let j = 0; j < lower.length; j++) {
      const next = (j + 1) % lower.length;
      mesh.quad(lower[j], lower[next], upper[next], upper[j], concrete);
    }
  }
  const top = rings.at(-1);
  for (let k = 1; k + 1 < top.length; k++) mesh.triangle(top[0], top[k], top[k + 1], concrete, [0, 0, 1]);
}

function railCrossbuck(mesh, at) {
  const blade = (slope, across, front, paint) => {
    const cos = Math.cos(slope), sin = Math.sin(slope);
    const corner = (u, v) => at(front, u * cos - v * sin, 3 + u * sin + v * cos);
    const vertices = [corner(-0.49, -across), corner(0.49, -across), corner(0.49, across), corner(-0.49, across)];
    if (front < 0) vertices.reverse();
    mesh.quad(...vertices, paint);
  };
  for (const [slope, depth] of [[0.53, 0.093], [-0.53, 0.085]]) {
    for (const direction of [-1, 1]) {
      blade(slope, 0.085, direction * depth, color("#a9362a"));
      blade(slope, 0.063, direction * (depth + 0.002), color("#e7e3d3"));
    }
  }
}

function railCrossingTracks(mesh, { position, yaw }, span) {
  const at = equipmentFrame(position, yaw);
  const steel = color("#888c8a");
  const groove = color("#303331");
  for (const gauge of [-0.72, 0.72]) {
    const edge = (offset, z) => [at(gauge + offset, -span, z), at(gauge + offset, span, z)];
    // The dark slot follows the rail across the pavement. The crown is nearly flush with the slot edge.
    mesh.strip(edge(-0.078, 0.034), edge(0.078, 0.034), groove);
    const profile = RAIL_HEAD.map(([offset, z]) => edge(offset, 0.050 + z));
    for (let i = 1; i < profile.length; i++) mesh.strip(profile[i - 1], profile[i], steel);
  }
}

function tunnelShell(mesh, center, width, col, frame) {
  mesh.material = MATERIAL.concrete;
  frame.material = MATERIAL.concrete;
  const radius = width / 2 + 1.3;
  const segments = 16;
  const arc = (at, offset, grow) => Array.from({ length: segments + 1 }, (_, k) => {
    const angle = Math.PI * k / segments;
    return at(offset, Math.cos(angle) * (radius + grow), Math.sin(angle) * (radius * 0.85 + grow) + 0.2);
  });
  const frames = center.map((point, i) => {
    const prev = center[Math.max(0, i - 1)];
    const next = center[Math.min(center.length - 1, i + 1)];
    return equipmentFrame(point, Math.atan2(next[1] - prev[1], next[0] - prev[0]));
  });
  const rings = frames.map(at => arc(at, 0, 0));
  // The lanes are narrower than the arch, and no ground lies beneath: floor it to the feet and close the 0.2 m under them.
  const feet = offsetPolyline(center, radius, -radius);
  frame.strip(feet.left, feet.right, color(ROAD_COLORS.tunnel), -0.03);
  for (const [edge, left] of [[feet.left, false], [feet.right, true]]) verticalStrip(frame, edge.map(([x, y, z]) => [x, y, z + 0.2]), point => point[2] - 0.23, color("#6b6a64"), left);
  const exterior = mesh === frame ? frames.map(at => arc(at, 0, 0.25)) : null;
  for (let i = 1; i < rings.length; i++) {
    for (let k = 0; k < segments; k++) {
      mesh.quad(rings[i - 1][k], rings[i][k], rings[i][k + 1], rings[i - 1][k + 1], col);
      if (exterior) mesh.quad(exterior[i - 1][k + 1], exterior[i][k + 1], exterior[i][k], exterior[i - 1][k], col);
    }
  }
  // Each cast portal follows the opening and has a slightly chamfered front lip.
  const portalPaint = color("#85827a");
  for (const [at, sign] of [[frames[0], -1], [frames.at(-1), 1]]) {
    const inner = arc(at, sign * 0.43, 0);
    const bevel = arc(at, sign * 0.43, 0.27);
    const outer = arc(at, sign * 0.32, 0.39);
    const back = arc(at, -sign * 0.34, 0.39);
    const backInner = arc(at, -sign * 0.34, 0);
    const surround = [inner, bevel, outer, back, backInner, inner];
    for (let k = 0; k < segments; k++) {
      for (let j = 1; j < surround.length; j++) {
        const a = surround[j - 1], b = surround[j];
        const face = [a[k], b[k], b[k + 1], a[k + 1]];
        if (sign < 0) face.reverse();
        frame.quad(...face, portalPaint);
      }
    }
    for (const end of [0, segments]) {
      const p = [inner[end], bevel[end], outer[end], back[end], backInner[end]];
      if ((end === 0) === (sign > 0)) p.reverse();
      for (let k = 1; k < p.length - 1; k++) frame.triangle(p[0], p[k], p[k + 1], portalPaint);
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
export { CROSSWALK_WIDTH_M };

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

// A Belisha beacon's globe (TSM ch.6 figure 16-1: 300 mm across), its centre BELISHA_M above the ground (2.1-3.1 m).
const BELISHA_M = 2.6;
export function belishaGlobe(mesh, [x, y, z], radius, paint) {
  const ball = [-1, -0.87, -0.5, 0, 0.5, 0.87, 1].map(v => v * radius);
  for (let k = 1; k < ball.length; k++) mesh.limb([x, y, z + ball[k - 1]], [x, y, z + ball[k]], Math.sqrt(Math.max(1e-6, radius ** 2 - ball[k - 1] ** 2)),
    paint, Math.sqrt(Math.max(1e-6, radius ** 2 - ball[k] ** 2)), 16);
}

// Zebra bars along a walking path, only where it crosses the carriageway: bars run with the traffic (across the
// path), sized per §185 (crosswalkBarSpans in road-markings.js). Each corner sits on the road surface below it, so bars follow a graded road.
// Off-road parts of the path are drawn as footway paving.
// A country's own bar sizes (countries/ zebraBar), or the §185 ones.
const barsOf = map => countryData(countryOf(map)).zebraBar ?? undefined;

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
    for (const [from, to] of crosswalkBarSpans(length, barsOf(map))) {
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

// Britain marks a crossing under signals with two rows of studs, not stripes (TSM ch.6 section 11 and 15.9.2): 100 mm square at
// 500 mm, a row at each edge of the walking way, on the carriageway only.
function pathStuds(mesh, crossing, map, width) {
  const { line, total, spans, surface } = crossingRoadSpans(crossing, map);
  for (const [start, end] of spans.length ? spans : [[0, total]]) for (let s = start + 0.2; s < end - 0.2; s += 0.5) for (const side of [-1, 1]) {
    const corners = [[s, width / 2], [s + 0.1, width / 2], [s + 0.1, width / 2 - 0.1], [s, width / 2 - 0.1]].map(([at, off]) => {
      const { position, yaw } = poseAlong(line, at);
      const point = [position[0] - Math.sin(yaw) * off * side, position[1] + Math.cos(yaw) * off * side, position[2] ?? 0];
      return [point[0], point[1], surface(point) ?? point[2]];
    });
    mesh.polygon(corners, color(MARKING), 0.035);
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
  for (const [from, to] of crosswalkBarSpans(length, barsOf(map))) {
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

// Every signalled stop line outside a junction, as the signal plans by country take them.
function plannedStops(map, lanesById, interior) {
  const byId = new Map((map.stop_lines ?? []).map(stop => [stop.id, stop]));
  return (map.signal_groups ?? []).flatMap(group => (group.stop_line_ids ?? []).flatMap(id => {
    const stop = byId.get(id);
    if (!(stop?.line_m?.length >= 2) || interior.has(stop.lane_id)) return [];
    const [a, b] = [stop.line_m[0], stop.line_m.at(-1)];
    return [{ groupId: group.id, stopId: id, laneId: stop.lane_id, yaw: stopLineFrame(map, stop, lanesById).yaw, line: stop.line_m,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ((a[2] ?? 0) + (b[2] ?? 0)) / 2] }];
  }));
}

// buildScene's laid carriageway of each road data object, and its land of each scenery.
const laidCarriageways = new WeakMap(), laidTerrains = new WeakMap();

// The runs of a densely sampled path whose points pass `clear`, those of 1 m or more (a path clear all along: itself).
function clearRunsOf(path, clear) {
  const runs = [[]];
  for (const p of path) if (clear(p)) runs.at(-1).push(p); else if (runs.at(-1).length) runs.push([]);
  return runs.filter(run => run.length === path.length || run.length > 1 && polylineLength(run) >= 1);
}

// buildScene in pieces, for a page that must not stand still: each `yield` is a place to let a frame by.
export const buildScene = (scene, options) => drain(buildSceneSteps(scene, options));

export function* buildSceneSteps(scene, { showGuides = true, tunnelCutaway = true, mergeTint = true, crossings = null, cycleCrossings = null, unmarkedWays = null, marks = null, buildings = null, streets = null, railways = null, passages = null, islands = null, land = null } = {}) {
  // land: the scenery (osm-scenery.js) of a place that has the heights of its land (scenery/terrain.js); without it the ground is flat.
  // crossings: mapped walking crossings of the surroundings ([{ line, zebra }]), painted where the simulated map has none.
  const map = scene.map;
  const bounds = sceneBounds(map);
  // Ground level from the roads at grade: tunnel lanes run below it, so they must not pull it down (a street over a
  // tunnel would otherwise stand on an earth wall down to the tunnel floor).
  let surfaceMin = Infinity;
  for (const lane of map.lanes ?? []) {
    if (lane.road_class === "tunnel") continue;
    for (const points of [lane.centerline_m, lane.left_boundary_m, lane.right_boundary_m]) {
      for (const point of points ?? []) surfaceMin = Math.min(surfaceMin, point[2] ?? 0);
    }
  }
  // lowest: what a raised road is raised over. On flat ground that is the street too; where the land has its own heights the street is
  // the map's 0, and a road may lie below it.
  const lowest = Math.min(0, Number.isFinite(surfaceMin) ? surfaceMin : bounds.min[2]) - 0.02, groundZ = land ? -0.02 : lowest;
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
  // Over the open ramps of underpasses there is no ground (underpass.js).
  // A road for riders only needs the rider's clearance (research/site-road-heights.mjs).
  const headroom = lane => lane?.allowed_types?.every(type => type === "motorcycle" || type === "bicycle") ? 2.5 : undefined;
  // The path from the open road down into a tunnel is part of the trench too.
  // Only where that tunnel goes a metre down and the path is a joint of the road rather than the way across a junction
  // (both limits assumed): else a trench would cut the junction up.
  const JOINT_M = 20;
  const tunnels = new Set((map.lanes ?? []).filter(lane => lane.road_class === "tunnel" && (lane.centerline_m ?? []).some(point => point[2] < groundZ - 1)).map(lane => lane.id));
  const below = [...(map.lanes ?? []).filter(lane => lane.road_class === "tunnel" && lane.centerline_m?.length >= 2)
    .map(lane => ({ path: lane.centerline_m, width: laneWidth(lane), clearance: headroom(lane) })),
  ...(map.movements ?? []).filter(move => (move.road_class === "tunnel"
    || tunnels.has(move.incoming_lane_id) !== tunnels.has(move.outgoing_lane_id) && move.path_m?.length >= 2 && polylineLength(move.path_m) <= JOINT_M && move.path_m.some(point => point[2] < groundZ - 0.05)) && move.path_m?.length >= 2)
    .map(move => ({ path: move.path_m, width: move.width_m ?? 3.5, clearance: headroom(lanesById.get(move.incoming_lane_id)), joint: true }))];
  // A level way through a building is no tunnel: the building's own opening lines it (scenery.js), not an arch.
  const through = path => path.every(point => groundZ - point[2] < 0.05)
    && (passages ?? []).some(way => nearestStation(way.line, poseAlong(path, polylineLength(path) / 2).position).distance < 4);
  const rails = (railways ?? []).filter(rail => !rail.tunnel && !rail.bridge && rail.line?.length >= 2).map(rail => rail.line);
  const roads = [...(map.lanes ?? []).map(lane => ({ path: lane.centerline_m, width: laneWidth(lane) })), ...(map.movements ?? []).map(move => ({ path: move.path_m, width: move.width_m ?? 3.5 }))]
    .filter(road => road.path?.length >= 2);
  const cut = land ? hillTunnel(below.filter(strip => !strip.joint), (map.lanes ?? []).filter(lane => lane.road_class !== "tunnel" && lane.centerline_m?.length >= 2).map(lane => lane.centerline_m)) : underpass(below.filter(strip => !through(strip.path)), groundZ, rails, roads);
  if (!land) for (const piece of cutOut([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], cut.holes)) {
    ground.polygon(piece.map(([x, y]) => [x, y, groundZ]), color(GROUND));
  }

  // Paved areas (sandbox extension, drawn only): junction surface the movement strips alone would leave unpaved.
  opaque.material = MATERIAL.asphalt;
  for (const area of map.paved_areas ?? []) {
    if (area.polygon_m?.length >= 3) opaque.polygon(area.polygon_m, color(ROAD_COLORS.default), 0.003);
  }
  const raisedSet = raisedStrips(map, lowest, lanesById);
  // Movement surfaces fill junction interiors between lanes.
  for (const movement of map.movements ?? []) {
    if (!(movement.path_m?.length >= 2)) continue;
    const incoming = lanesById.get(movement.incoming_lane_id);
    const width = movement.width_m ?? (incoming ? Math.min(laneWidth(incoming), 4.2) : 3.5);
    const path = densify(movement.path_m, 2);
    const { left, right } = offsetPolyline(path, width / 2, -width / 2);
    const movementClass = movement.road_class ?? (incoming?.road_class === "tunnel" ? "tunnel" : "default");
    const tunnel = movementClass === "tunnel";
    const raised = !tunnel && path.some(point => point[2] - lowest > 0.45);
    const over = raised ? overpassedLanes({ center: path, width }, `movement:${movement.id ?? ""}`, map.lanes ?? []) : [];
    const road = over.length ? deckFor(movementKey(movement), path, width, over) : opaque;
    road.material = MATERIAL.asphalt;
    road.strip(left, right, color(ROAD_COLORS[movementClass] ?? ROAD_COLORS.default), 0.004);
    // Raised junction paths (a sloped single-lane neck, a ramp link) get the same sides as raised lanes.
    const sides = raised && raisedSet.get(movementKey(movement));
    if (sides) raisedSides(road, sides, { groundZ: lowest, banked: Boolean(land), surface: color(ROAD_COLORS[movementClass] ?? ROAD_COLORS.default), lift: 0.004,
      skirtCol: color("#8c918f"), material: MATERIAL.concrete });
  }

  // The gaps those strips enclose are road too, on level junctions of imported maps.
  opaque.material = MATERIAL.asphalt;
  for (const { strips, z } of junctionStrips(map, laneWidth).values()) {
    if (strips.length < 3 || strips.some(({ path }) => path.some(point => Math.abs((point[2] ?? 0) - z) > 0.3))) continue;
    for (const [[x0, y0], [x1, y1]] of junctionFill(strips)) opaque.polygon([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], color(ROAD_COLORS.default), 0.002);
  }

  // Created before the lanes so their direction chevrons (a viewing aid, not paint) can go on the guide layer.
  const guides = new MeshBuilder();
  const plain = new MeshBuilder();   // drawn in the plain view only: colours that tell a lane's use and are not on the road
  const bridges = [], raisedOn = new Map();   // piers are planned over all bridge lanes together, after this loop
  for (const lane of map.lanes ?? []) {
    const geometry = laneGeometry(lane);
    if (!geometry) continue;
    geometries.set(lane.id, geometry);
    const roadClass = onlyBicycles(lane) ? "cycleway" : lane.road_class ?? "default";
    const surface = color(ROAD_COLORS[roadClass] ?? ROAD_COLORS.default);
    const elevated = geometry.center.some(point => point[2] - lowest > 0.45);
    const over = elevated && roadClass !== "tunnel" ? overpassedLanes(geometry, lane.id, map.lanes ?? []) : [];
    const road = over.length ? deckFor(lane.id, geometry.center, geometry.width, over) : opaque;
    road.material = MATERIAL.asphalt;
    road.strip(geometry.left, geometry.right, surface, 0.008);
    // No rule gives a bus lane a surface colour: the blue is a map colour.
    if (isBusLane(lane)) plain.strip(geometry.left, geometry.right, color(ROAD_COLORS.busway), 0.015);
    if (elevated && roadClass !== "tunnel") {
      // A raised lane that passes over another lane is a bridge (piers, open below), not an embankment.
      const sides = raisedSet.get(lane.id), bridge = sides.bridge;
      raisedSides(road, sides, { groundZ: lowest, banked: Boolean(land), surface, lift: 0.008, skirtCol: color("#8c918f"), material: MATERIAL.concrete });
      if (bridge) {
        bridges.push({ id: lane.id, center: geometry.center, width: geometry.width });
        raisedOn.set(lane.id, road);
      }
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

  // The mapped roads' carriageway, kerb to kerb (scenery/carriageway.js): scenery.js lays it under the lanes; crossings, posts
  // and footways go by it.
  const lay = (data, again, draw) => layCarriageway(data, map, geometries, { groundZ, holes: cut.holes, again, draw });
  const postsFirst = countryData(countryOf(map)).mastArms;
  // A rebuild of the same map (guides switched, a cut-away) lays the same carriageway: kept per road data, for these inputs.
  const cached = streets && laidCarriageways.get(streets), same = cached?.map === map && cached.lanes === map.lanes && cached.buildings === buildings;
  let mapped = same ? cached.first : streets ? lay(streets, null, !postsFirst) : null;
  const first = mapped;
  // Taiwan's posts are planned here, beside the lanes and clear of the mapped roads no lane runs on. A corner post then stands on
  // footway the map does not outline, and a road width only inferred (no kerb line) gives way to it (seen at place-a05).
  let taiwanese = null;
  if (postsFirst) {
    const blanks = junctionInterior(map), stops = plannedStops(map, lanesById, blanks);
    taiwanese = planTaiwan(map, stops, { laneWidth, interior: blanks, groundZ, buildings, mapped: (mapped?.strips ?? []).filter(strip => !strip.simulated) });
    const keep = taiwanese.arms.filter(arm => mapped?.contains(arm.base, 0.9)).map(arm => [arm.base[0], arm.base[1], 1.6, "post"]);
    if (mapped) mapped = same ? cached.final : lay({ ...streets, obstacles: [...streets.obstacles ?? [], ...keep] }, { laid: mapped.laid, points: keep });
  }
  if (mapped && !same) laidCarriageways.set(streets, { map, lanes: map.lanes, buildings, first, final: mapped });
  const strips = mapped?.strips ?? [];

  // The land, drawn to meet the roads as they are.
  let terrain = null;
  if (land) {
    yield;
    const raisedBridge = key => raisedSet.get(key)?.bridge, all = [...(map.lanes ?? []).filter(lane => geometries.has(lane.id) && lane.road_class !== "tunnel")
      .map(lane => ({ path: geometries.get(lane.id).center, half: geometries.get(lane.id).width / 2, bridge: raisedBridge(lane.id) })),
    ...(map.movements ?? []).filter(move => move.path_m?.length >= 2 && move.road_class !== "tunnel")
      .map(move => ({ path: move.path_m, half: (move.width_m ?? 3.5) / 2, bridge: raisedBridge(movementKey(move)) }))];
    const tags = new Map((streets?.streets ?? []).map(way => [way.id, way.tags]));
    const spans = (mapped?.roads ?? []).filter(road => tags.get(road.id)?.bridge && !road.lanes.some(Boolean));
    const kept = laidTerrains.get(land);
    terrain = kept?.map === map ? kept.terrain : buildTerrain(land.elevation, { groundZ, roads: all.filter(road => !road.bridge), decks: all.filter(road => road.bridge),
      tunnels: cut.lined, mouths: cut.mouths, rivers: (land.water ?? []).filter(item => item.line), rails: (railways ?? []).filter(rail => !rail.tunnel),
      ways: (mapped?.roads ?? []).filter(road => !spans.includes(road) && !road.lanes.every(Boolean)).map(road => ({ path: road.centre,
        half: Math.max(...road.left.map((p, i) => Math.hypot(p[0] - road.right[i][0], p[1] - road.right[i][1]))) / 2 })) }, land.laid);
    yield;
    terrain.spans = new Set(spans.map(road => road.id));
    terrain.grown ??= grownBy({ cover: land.canopy?.cover, rocks: (land.areas ?? []).filter(area => area.kind === "rock").map(area => area.polygon) });
    terrain.mesh ??= groundOf(terrain, cut.mouths, terrain.grown);
    laidTerrains.set(land, { map, terrain });
    yield;
  }
  // The drawn ground at (x, y), scene metres. Flat but where the place has an elevation cut.
  const groundHeightAt = terrain ? terrain.groundHeightAt : () => groundZ;

  // Piers: clear of every road, junction paving, trench and track below (bridge-piers.js), into their own lane's deck.
  const clearOf = bridges.length ? carriageway(map, laneWidth) : null;
  const piers = planPiers(bridges, { groundZ: lowest, holes: cut.holes,
    rails, walls: (buildings ?? []).filter(building => !(building.min_height >= 0.5)).map(building => building.footprint),
    // The mapped roads, those no lane runs on too, lie on the ground: whatever reaches down to it must keep off them.
    road: (x, y, margin, top, from = lowest - 10) => !clearOf([x, y, from + 3], margin, top - from - 3) || from <= lowest && (mapped?.contains([x, y], margin) ?? false) || terrain?.riverAt(x, y, margin + 1) != null });
  for (const pier of piers.piers) {
    const mesh = raisedOn.get(pier.deck), top = pier.at[2] - SOFFIT_M - (pier.beam ? BEAM_M : 0);
    mesh.material = MATERIAL.concrete;
    for (const at of pier.columns) {
      const foot = terrain ? groundHeightAt(...at) - 0.5 : groundZ;
      bridgePier(mesh, at, foot, top - foot, pier.yaw, pier.beam ? 2 * FOOT_M : pier.width);
    }
    if (!pier.beam) continue;
    const [a, b] = pier.columns, along = [Math.cos(pier.yaw) * 0.6, Math.sin(pier.yaw) * 0.6];
    const corner = (p, k, z) => [p[0] + along[0] * k, p[1] + along[1] * k, z];
    const paint = color("#92968f"), high = top + BEAM_M;
    for (const k of [-1, 1]) mesh.quad(corner(a, k, top), corner(b, k, top), corner(b, k, high), corner(a, k, high), paint);
    for (const z of [top, high]) mesh.quad(corner(a, -1, z), corner(b, -1, z), corner(b, 1, z), corner(a, 1, z), paint);
  }

  // A tunnel through a hill is never drawn as glass: behind it is the inside of the land.
  const glass = tunnelCutaway && !terrain;
  for (const { points, width } of cut.lined) tunnelShell(glass ? transparent : opaque, points, width,
    glass ? color("#a9b4c2", 0.16) : color("#6b6a64"), opaque);
  opaque.material = MATERIAL.concrete;
  for (const [a, b, top] of cut.walls) verticalStrip(opaque, [a, b].map(([x, y]) => [x, y, top]), point =>
    (point[0] === a[0] && point[1] === a[1] ? a : b)[2] - 0.05, color("#8c918f"), false); // down past the floor, no slot
  // Likewise out to the walls beside a road below ground (0.3 m, as underpass.js sets them); at ground level it lies hidden.
  for (const { path, width } of below) {
    const { left, right } = offsetPolyline(densify(path, 2), width / 2 + 0.3, -width / 2 - 0.3);
    opaque.strip(left, right, color(ROAD_COLORS.tunnel), -0.03);
  }
  // Under the ground where the arch does not fit, a flat roof; at each mouth a head wall.
  for (const { points, width, roof } of cut.roofs) {
    const { left, right } = offsetPolyline(points.map(([x, y]) => [x, y, roof]), width / 2 + 0.3, -width / 2 - 0.3);
    opaque.strip(left, right, color("#6b6a64"), 0);
  }
  if (terrain) {
    for (const mouth of cut.mouths) hillMouth(opaque, mouth, color);
    for (const end of cut.ends) tunnelEnd(opaque, end, emissive);
    for (const wall of terrain.walls) retainingWall(opaque, wall, color);
    abutments(opaque, bridges, groundHeightAt, color("#8c918f"));
  } else for (const portal of cut.portals) headWall(opaque, portal, groundZ, color);
  // The daylight falls off from the mouths into the covered parts.
  shade(opaque.data, cut, terrain ? Infinity : groundZ);
  shade(transparent.data, cut, terrain ? Infinity : groundZ);

  // Longitudinal markings (road-markings.js): shoulders as road surface beyond the edge line, then the lines.
  const plan = planLaneMarkings(map, geometries, { unmarkedWays });
  const interior = junctionInterior(map);
  // Britain's crossings without signals are painted as the surroundings map them (stripes, studs, or nothing), not with the
  // simulated map's plain stripes: stripes there mean a zebra.
  const asMapped = new Map((countryData(countryOf(map)).crossingsAsMapped ? map.crosswalks ?? [] : []).filter(item => !item.signal_group_id && item.path_m?.length >= 2)
    .flatMap(item => {
      const found = (crossings ?? []).find(mapped => mapped.line?.length >= 2 && nearestStation(item.path_m, poseAlong(mapped.line, polylineLength(mapped.line) / 2).position).distance < 5);
      return found ? [[item, found]] : [];
    }));
  const simulated = (map.crosswalks ?? []).filter(item => !asMapped.has(item)).map(item => item.path_m?.length >= 2 ? poseAlong(item.path_m, polylineLength(item.path_m) / 2).position
    : item.polygon_m?.length ? item.polygon_m.reduce((sum, p) => [sum[0] + p[0] / item.polygon_m.length, sum[1] + p[1] / item.polygon_m.length], [0, 0]) : null).filter(Boolean);
  const gradeLanes = (map.lanes ?? []).filter(lane => lane.road_class !== "tunnel" && lane.road_class !== "bridge" && geometries.has(lane.id));
  // Mapped crossing ways often end inside the drawn carriageway; zebraPlan paints only where a road crosses, so a longer line
  // reaches the kerb and no farther (the 2.5 m are assumed).
  // An end where another crossing way goes on (a refuge) stays: the two would be painted over one another.
  const toKerbs = line => [[0, 1], [line.length - 1, line.length - 2]].reduce((out, [end, next], k) => {
    const long = Math.hypot(line[end][0] - line[next][0], line[end][1] - line[next][1]) || 1;
    const goesOn = (crossings ?? []).some(other => other.line !== line && other.line?.length >= 2 && nearestStation(other.line, line[end]).distance < 3);
    const beyond = line[end].map((v, i) => i < 2 && !goesOn ? v + (v - line[next][i]) * 2.5 / long : v);
    if (goesOn) return out;
    return k ? [...out, beyond] : [beyond, ...out];
  }, [...line]);
  // The deck of a bridge at its mouth is at the ground: a crossing there is painted on its lanes.
  const mouths = (map.lanes ?? []).filter(lane => lane.road_class === "bridge" && geometries.has(lane.id));
  const paintedOn = arms => [...gradeLanes, ...arms?.some(arm => arm.bridge) ? mouths.filter(lane => arms.some(arm => arm.bridge &&
    Math.abs(poseAlong(geometries.get(lane.id).center, nearestStation(geometries.get(lane.id).center, arm.at).s).position[2] ?? 0) < 0.3)) : []];
  const found = (crossings ?? []).filter(item => {
    if (!item.zebra || !(item.line?.length >= 2)) return false;
    const [x, y] = poseAlong(item.line, polylineLength(item.line) / 2).position;
    return !simulated.some(p => Math.hypot(p[0] - x, p[1] - y) < 5);
  }).flatMap(item => {
    const line = toKerbs(item.line), lanes = paintedOn(item.arms);
    const own = barsOf(map), bars = crossingPaint(item.style) ?? (own ? width => twBars(width, own) : undefined);
    const plan = piece => zebraPlan(piece.line, lanes, geometries, bars, strips, piece.yaw);
    let plans = item.arms ? armPieces(line, item.arms).flatMap(plan) : [];
    // No road found along any of its arms (a merged junction whose pieces carry no lanes): as any other crossing.
    if (!plans.length) plans = plan({ line });
    return plans.map(zebra => ({ ...zebra, mapped: item.line, style: item.style }));
  });
  const onRoad = onCarriageway(map, geometries, strips);
  // A British or American crossing keeps the bars with road under them; a Taiwanese one only where it was lengthened.
  for (const zebra of found) zebra.bars = zebra.bars.filter(bar => {
    const p = [(bar[0][0] + bar[2][0]) / 2, (bar[0][1] + bar[2][1]) / 2];
    return onRoad(p) || !zebra.style && nearestStation(zebra.mapped, p).distance < 0.3;
  });
  const zebras = separateZebras(found);
  // Where the plan finds no road for a mapped crossing's paint, the simulated one stays.
  const replaced = crossing => asMapped.has(crossing) && (!asMapped.get(crossing).zebra || zebras.some(zebra => zebra.mapped === asMapped.get(crossing).line && zebra.bars.length));
  // Britain's crossings under signals have zig-zags too where the junction has none (TSRGD S14 GD 41, TSM ch.6 15.8.1): no
  // stop line of a signal on a road running across stands within 30 m (the distance is assumed).
  const heldAt = (map.signal_groups ?? []).flatMap(group => (group.stop_line_ids ?? []).map(id => (map.stop_lines ?? []).find(stop => stop.id === id)))
    .filter(stop => stop?.line_m?.length >= 2);
  const standAlone = countryData(countryOf(map)).crossingsAsMapped ? (map.crosswalks ?? []).filter(item => item.signal_group_id && item.path_m?.length >= 2).flatMap(item => {
    // From kerb to kerb: the mapped line may end short of the road or reach past it.
    const { line, total, spans } = crossingRoadSpans(item, map);
    if (!spans.length) return [];
    const kerbs = [spans[0][0], spans.at(-1)[1]].map(s => poseAlong(line, Math.max(0, Math.min(total, s))).position);
    const length = polylineLength(kerbs), pose = poseAlong(kerbs, length / 2), yaw = pose.yaw - Math.PI / 2;
    const [x, y] = pose.position;
    // A stop line lies across its road: where it runs along the road of this crossing, that road runs across this one.
    const junction = heldAt.some(({ line_m: [a, b] }) => Math.hypot((a[0] + b[0]) / 2 - x, (a[1] + b[1]) / 2 - y) < 30
      && Math.abs((b[0] - a[0]) * Math.cos(yaw) + (b[1] - a[1]) * Math.sin(yaw)) > Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.SQRT1_2);
    const laneIds = [...geometries].filter(([, g]) => nearestStation(g.center, pose.position).distance < length / 2 + 1).map(([id]) => id);
    return junction || !laneIds.length ? [] : [{ style: "signal", line: kerbs, yaw, width: length, laneIds }];
  }) : [];
  const blanks = paintBlanks(map, geometries, interior, [...zebras, ...standAlone]);
  // No line, arrow or street marking runs over a painted crossing (§185): the bars are all that is there.
  // Cycle crossings (street-markings.js): their lines stay clear of the zebras' bars, and lane lines and stop lines of them.
  const onZebra = crossingAreas(zebras);
  const cycles = (cycleCrossings ?? []).filter(item => {
    const [x, y] = poseAlong(item.line, polylineLength(item.line) / 2).position;
    return !simulated.some(p => Math.hypot(p[0] - x, p[1] - y) < 5);
  }).map(item => cycleCrossingMarks({ ...item, line: toKerbs(item.line) }, p => onRoad(p) && !onZebra(p))).filter(item => item.bars.length);
  const bands = [...zebras, ...cycles];
  const crossed = crossingAreas(bands, map.crosswalks);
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
  // Past a mouth where this road has the way, its lines run on (lines-through.js).
  const past = junctionMouths(map, geometries, interior);
  const lines = linesPast(plan.lines, blanks, map, geometries, past);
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
  // Traffic islands the road closes in (scenery/pockets.js): drawn whole by buildScenery, so no flat walking band over them or
  // within 1.5 m, where its stubs would overhang the kerb. [假設] 1.5 m.
  const grounds = mapped && islands?.length ? islandGrounds(laidRoad(mapped), islands) : [];
  if (network?.links?.length) {
    const drawn = new Set();
    // What only joins the ends of two inferred walkways (across a median, say) is no more mapped than they are.
    const inferred = new Set(network.links.filter(link => link.inferred === "road_edge").flatMap(link => [link.from_node_id, link.to_node_id]));
    for (const link of network.links) {
      if (link.crosswalk_id || link.inferred === "road_edge") continue; // no pavement where none is mapped
      if (!link.refuge_id && inferred.has(link.from_node_id) && inferred.has(link.to_node_id)) continue;
      const path = walkLinkPath(network, link);
      if (!path) continue;
      const key = [link.from_node_id, link.to_node_id].sort().join("|");
      if (drawn.has(key)) continue;
      drawn.add(key);
      // Only where no mapped road lies: a footway way goes on across the street to reach the next kerb, and paving drawn
      // there shows as pale slabs on the asphalt. A piece under 1 m is a slab end and nothing more. [假設] both lengths.
      for (const piece of clearRunsOf(densify(path, 0.5), p => !mapped?.contains(p, 0.3) && !nearIsland(grounds, p, 1.5))) if (link.refuge_id) {
        opaque.material = MATERIAL.concrete;
        opaque.band(piece, 2.2, color("#a7a092"), 0.1);
        opaque.material = MATERIAL.paint;
        const { left, right } = offsetPolyline(piece, 1.1, -1.1);
        for (const edge of [left, right]) opaque.band(edge, 0.12, color("#d8c27a"), 0.11);
      } else {
        opaque.material = MATERIAL.concrete;
        opaque.band(piece, 1.5, color("#8f8b82"), 0.014);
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
    taperedPost(opaque, base, 2.2, 0.045, 0.034, color("#8a8f8c"));
    equipmentCase(opaque, [base[0], base[1], base[2] + 2.3], [0.06, 0.7, 0.7], yaw, 0.026, color("#2f5fb3"));
  }

  opaque.material = MATERIAL.paint;
  const studded = crossing => countryData(countryOf(map)).crossingsAsMapped && crossing.signal_group_id && crossing.path_m?.length >= 2;
  for (const crossing of map.crosswalks ?? []) if (crossing.painted !== false && !replaced(crossing)) {
    if (studded(crossing)) pathStuds(opaque, crossing, map, CROSSWALK_WIDTH_M);
    else crosswalkStripes(opaque, crossing, map);
  }
  for (const band of bands) for (const bar of band.bars) opaque.polygon(bar, color(MARKING), 0.035);
  for (const cycle of cycles) for (const stroke of cycle.symbols) opaque.polygon(stroke, color(MARKING), 0.035);
  for (const { dashes, stop } of leftWaitMarks(map, scene.manifest?.closed_loop?.behaviour?.left_wait?.boxes ?? [])) {
    for (const dash of dashes) opaque.band(dash, 0.1, color(MARKING), 0.04);
    opaque.band(stop, 0.35, color(MARKING), 0.04);
  }
  // 待轉區 (§191): white outline only.
  for (const box of map.waiting_areas ?? []) {
    if (!(box.polygon_m?.length >= 3)) continue;
    opaque.band([...box.polygon_m, box.polygon_m[0]], TURN_BOX_LINE.width, color(MARKING), 0.04);
  }
  const stopLines = [];
  for (const stop of map.stop_lines ?? []) {
    if (!(stop.line_m?.length >= 2) || stop.painted === false || interior.has(stop.lane_id)) continue;
    const line = clearStopLine(stop.line_m, geometries.get(stop.lane_id)?.center, bands, STOP_LINE.width);
    if (!line) continue;
    opaque.band(line, countryData(countryOf(map)).stopLine_m ?? STOP_LINE.width, color(MARKING), 0.04);
    stopLines.push({ id: stop.id, laneId: stop.lane_id, line });
  }
  // §188 lane arrows on each lane that ends at a stop line, for the turns its movements allow. The arrow's tip sits
  // ARROW_SETBACK_M before the stop line: assumed (needs source), §188 gives the arrow, not its position.
  const ARROW_SETBACK_M = 5;
  const laneArrows = [], arrowPaint = [];
  // Britain and the United States paint the arrows the map records (street-markings.js), not ones derived from movements.
  const paints = countryOf(map), recorded = countryData(paints).paintAsMapped;
  for (const stop of recorded ? [] : stopLines) {
    const geometry = geometries.get(stop.laneId);
    const arrow = geometry && laneArrow(laneArrowTurns(map, stop.laneId), paintRules(map));
    if (!arrow) continue;
    const mid = poseAlong(stop.line, polylineLength(stop.line) / 2).position;
    const tail = arrowTail(geometry.center, nearestStation(geometry.center, mid).s, { length: 5, setback: ARROW_SETBACK_M }, crossed);
    if (tail === null) continue;
    const { position, yaw } = poseAlong(geometry.center, tail);
    const place = ([s, l]) => [position[0] + Math.cos(yaw) * s - Math.sin(yaw) * l, position[1] + Math.sin(yaw) * s + Math.cos(yaw) * l, position[2] ?? 0];
    for (const [a, b] of arrow.stems) opaque.band([place(a), place(b)], arrow.stemWidth, color(MARKING), 0.036);
    for (const polygon of arrow.polygons) opaque.polygon(polygon.map(place), color(MARKING), 0.036);
    arrowPaint.push(...arrow.stems.map(([a, b]) => [place(a), place(b)]), ...arrow.polygons.map(polygon => polygon.map(place)));
    laneArrows.push({ laneId: stop.laneId, turns: laneArrowTurns(map, stop.laneId), tail: place([0, 0]) });
  }
  const painted = stopLines.map(({ laneId, line }) => ({ lane_id: laneId, line_m: line }));
  const street = streetMarks(map, geometries, marks ?? {}, { country: paints, zebras: [...zebras, ...standAlone], stops: painted, interior, mapped: strips, centrePaint: mapped?.paint ?? [], groundZ });
  street.polygons = clipPaint(street.polygons, crossed);
  const held = controlledAreas(street.controlled);
  if (mapped) mapped = { ...mapped, paint: outsideAreas(clipPaint(mapped.paint, crossed), held) };
  for (const line of lines) for (const visible of offCrossings(line.points, crossed)) {
    const spec = MARKING_SPEC[line.style];
    const points = line.offset ? offsetPolyline(visible, line.offset, line.offset).left : visible;
    const target = lineTarget(visible);
    target.material = MATERIAL.paint;
    const paint = color(spec.color === "yellow" && countryData(countryOf(map)).yellowLines ? MARKING_YELLOW : MARKING, 1);
    for (const surface of roadSurfaceSections(points)) {
      // In a crossing's controlled area a dash that only begins or ends there goes whole; a solid line is cut.
      const pieces = spec.dash ? dashPolyline(surface, ...spec.dash).filter(piece => !touches(piece, held)) : offCrossings(surface, held, 0);
      for (const piece of pieces) target.band(piece, spec.width, paint, 0.03);
    }
  }

  if (recorded) {
    const arrows = mappedArrows(map, geometries, marks?.turn_lanes ?? [], { country: paints, stops: painted, interior, crossed: Object.assign((p, margin) => crossed(p, margin) || held(p), { near: crossed.near }) });
    street.polygons.push(...arrows.polygons.map(points => ({ points, color: MARKING })));
    street.unplaced.push(...arrows.unplaced);
    laneArrows.push(...arrows.arrows);
  }
  for (const { points, color: paint } of street.polygons) opaque.polygon(points, color(paint), 0.037);
  // Bus lanes' diamonds and words (bus-lane-marks.js), clear of everything painted above and of the crossings.
  for (const item of busLaneSymbols(map, geometries, { interior, crossed, mouths: past, avoid: [...painted.map(stop => stop.line_m), ...arrowPaint, ...street.polygons.map(shape => shape.points)],
    held })) {
    const target = lineTarget(item.polygons[0]);
    target.material = MATERIAL.paint;
    for (const points of item.polygons) target.polygon(points, color(MARKING), 0.038);
  }
  // Belisha beacons of a zebra (TSM ch.6 figure 16-1): banded post, yellow globe 0.3 m across, its centre 2.6 m up (in 2.1-3.1).
  opaque.material = MATERIAL.metal;
  // Where each globe hangs: the renderer lights them, flashing (renderer.js).
  const belisha = street.beacons.map(([x, y, height]) => [x, y, (height ?? groundZ) + BELISHA_M]);
  for (const [x, y, height] of street.beacons) {
    const z = height ?? groundZ;
    for (let k = 0; k < 8; k++) opaque.limb([x, y, z + k * 0.306], [x, y, z + (k + 1) * 0.306], 0.045, color(k % 2 ? "#e8e8e2" : "#1c1d1e"), 0.045, 10);
    belishaGlobe(opaque, [x, y, z + BELISHA_M], 0.15, color("#f2b515"));
  }
  opaque.material = MATERIAL.paint;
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
    // A bus lane's own line stands there, with nothing painted over it.
    if (isBusLane(lanesById.get(zone.source_lane_id)) !== isBusLane(lanesById.get(zone.target_lane_id)) && lanesById.get(zone.source_lane_id)?.source_segment_id !== undefined) continue;
    const paintable = outsideBlanks(edge, [zone.source_lane_id, zone.target_lane_id], blanks, geometries).flatMap(piece => offCrossings(piece, held, 0));
    if (!paintable.length) continue;
    const pair = [zone.source_lane_id, zone.target_lane_id].sort().join("|") + `|${Math.round(s0)}|${Math.round(s1)}`;
    const group = edgeGroups.get(pair) ?? { edge: paintable.reduce((a, b) => polylineLength(b) > polylineLength(a) ? b : a), sources: new Set(), roadClass: lanesById.get(zone.source_lane_id)?.road_class, sourceMid: [] };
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
      if (mergeTint) opaque.band(edge, 1.2, color("#176a60"), 0.053);
      // §189-1 穿越虛線 (MARKING_SPEC.merge_dashed). The teal band under it is a rendering highlight with no source; a camera's scene has none.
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
      const at = equipmentFrame(base, yaw);
      taperedPost(opaque, base, 3.25, 0.086, 0.060, color("#929791"));
      railCrossbuck(opaque, at);
      opaque.limb(at(-0.1, -0.16, 2.45), at(-0.1, 0.16, 2.45), 0.039, color("#626966"), 0.039, 10);
      for (const lateral of RAIL_LAMPS.offsets) {
        lampHood(opaque, at, -RAIL_LAMPS.depth, lateral, RAIL_LAMPS.height, RAIL_LAMPS.radius, [0.116, 0.12]);
      }
      equipmentCase(opaque, at(0, 0, 1.02), [0.36, 0.36, 0.50], yaw, 0.05, color("#2a2f31"));
      railCrossingTracks(opaque, poseAlong(path, polylineLength(path) / 2), width / 2 + 3);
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
  const country = countryOf(map), style = countryData(country).signal, taiwan = countryData(country).mastArms;
  const abroad = country !== null && !taiwan;   // rules by country: signal-places.js and tw-signals.js; the sandbox keeps its own drawing
  const planned = country === null ? [] : plannedStops(map, lanesById, interior);
  const stopsById = new Map((map.stop_lines ?? []).map(stop => [stop.id, stop]));
  for (const group of map.signal_groups ?? []) {
    // Same-direction lanes side by side (adjacent_right_id) share one pole, at the kerb lane's stop line: a pole at
    // every lane's right end would stand in the neighbouring lane. That head's signal band spans all their stop lines.
    const stopByLane = new Map((group.stop_line_ids ?? []).map(id => stopsById.get(id)).filter(stop => stop?.lane_id && stop.line_m?.length >= 2)
      .map(stop => [stop.lane_id, stop]));
    for (const id of group.stop_line_ids ?? []) {
      const stop = stopsById.get(id);
      if (!(stop?.line_m?.length >= 2)) continue;
      if (country === null && stopByLane.has(lanesById.get(stop.lane_id)?.adjacent_right_id)) continue;
      let leftmost = stop;
      for (let lane = lanesById.get(stop.lane_id), hops = 0; stopByLane.has(lane?.adjacent_left_id) && hops < stopByLane.size; hops++) {
        leftmost = stopByLane.get(lane.adjacent_left_id);
        lane = lanesById.get(lane.adjacent_left_id);
      }
      if (country !== null) continue;
      const line = leftmost === stop ? stop.line_m : [leftmost.line_m[0], stop.line_m.at(-1)];
      const frame = stopLineFrame(map, stop, lanesById);
      const base = [frame.right[0] + frame.rightNormal[0] * 0.9, frame.right[1] + frame.rightNormal[1] * 0.9, frame.right[2] ?? 0];
      vehicleSignalHardware(opaque, base, frame.yaw);
      signalHeads.push({ groupId: group.id, stopId: id, base, yaw: frame.yaw, line, kind: "vehicle", face: VERTICAL_FACE });
    }
  }
  const { arms, ...taiwanPlan } = taiwanese ?? { arms: [] }, heads = new HeadParts();
  for (const arm of arms) {
    mastArmHardware(opaque, arm, arms, groundZ, heads);
    for (const face of arm.faces) signalHeads.push({ ...face, kind: "vehicle", face: HORIZONTAL_FACE });
  }
  const signals = abroad ? planSignals(map, planned, { country, style, laneWidth, interior, groundZ, mapped: strips, buildings }) : { posts: [], gaps: [], fallbacks: [], ...taiwanPlan };
  for (const post of signals.posts) {
    const face = signalPost(opaque, style, post, groundZ, heads);
    for (const head of post.faces) signalHeads.push({ ...head, yaw: post.yaw, kind: "vehicle", face: head.face ?? face, ...(style.colors && { colors: style.colors }) });
  }
  // Extra vehicle heads placed by the map (sandbox extension, e.g. §221 far-side heads): the same post and housing,
  // lamps facing yaw_rad's approaching traffic, no stop-line band.
  for (const head of map.signal_heads ?? []) {
    if (!(head.position_m?.length >= 2) || !head.signal_group_id) continue;
    const base = [head.position_m[0], head.position_m[1], head.position_m[2] ?? 0];
    const yaw = head.yaw_rad ?? 0;
    if (abroad) signalPost(opaque, style, { base, yaw, faces: [{ base }] }, groundZ, heads);
    else vehicleSignalHardware(opaque, base, yaw);
    signalHeads.push({ groupId: head.signal_group_id, base, yaw, line: null, kind: "vehicle", face: abroad ? style.face : VERTICAL_FACE });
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
  // Without walk groups in the package, those the vehicle signals tell enough about (derived-walks.js).
  const derived = country === null ? { heads: [], left: [] } : deriveWalks(map, crossings, style.pedestrian.turnsGiveWay ?? countryData(country).walk?.turnsGiveWay ?? false);
  const offRoad = abroad && (map.crosswalks ?? []).some(crossing => crossing.signal_group_id) || derived.heads.length ? carriageway(map, laneWidth, strips) : null;
  const pedestrianGaps = [...derived.left], standing = [...signals.posts, ...arms.filter(arm => !arm.column)].map(post => post.base);
  for (const crossing of [...(map.crosswalks ?? []).filter(item => item.signal_group_id), ...derived.heads]) {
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
    const yaw = Math.atan2(ends[1][1] - ends[0][1], ends[1][0] - ends[0][0]);
    const housing = abroad ? style.housing : SIGNAL_HOUSING_COLOR;
    for (const [i, corner] of ends.entries()) {
      let base = [corner[0], corner[1], corner[2] ?? 0], foot = base;
      if (offRoad && (abroad || crossing.blocks)) {
        // Abroad the post must be off every road and have a footing: back away from the crossing until it does, else leave this end out.
        // A derived one stays within 4 m, out of houses and clear of the posts already there.
        const away = i === 0 ? -1 : 1;
        let held = false;
        for (let k = 0; k <= (crossing.blocks ? 16 : 40) && !held; k++) {
          base = [corner[0] + Math.cos(yaw) * away * k * 0.25, corner[1] + Math.sin(yaw) * away * k * 0.25, corner[2] ?? 0];
          held = offRoad(base, 0.3, 4) && !(crossing.blocks && (standing.some(([x, y]) => Math.hypot(x - base[0], y - base[1]) < 0.6)
            || (buildings ?? []).some(house => !(house.min_height > 3) && inPolygon(base[0], base[1], house.footprint)))) && footing(offRoad, base, groundZ, style.kerbClear ?? 0.6);
        }
        if (!held) { pedestrianGaps.push({ crossing: crossing.id, end: i }); continue; }
        foot = postFoot(opaque, base, held === true ? null : held, groundZ);
        if (crossing.blocks) standing.push(base);
      }
      // Lamps face the yaw's opposite: two-faced heads show both ways, one-faced heads only across the crossing.
      const faces = style.pedestrian.faces === 1 ? [i === 0 ? yaw + Math.PI : yaw] : [yaw, yaw + Math.PI];
      taperedPost(opaque, foot, base[2] - foot[2] + 2.6, 0.071, 0.052, color(abroad ? style.post : "#858d89"));
      heads.add([base[0], base[1], base[2] + 2.75], MATERIAL.generic, (part, far) => {   // painted, not bare metal
        equipmentCase(part, [base[0], base[1], base[2] + 2.75], [0.29, 0.34, 0.62], yaw, 0.035, color(housing), far);
        for (const side of faces) {
          const at = equipmentFrame(base, side);
          for (const [, height] of PEDESTRIAN_LAMPS.positions) {
            // A square LED face is a dark pane; a round lens sits in a hood.
            if (style.pedestrian.square) {
              const pane = (left, up) => at(-PEDESTRIAN_LAMPS.depth - 0.01, left, height + up);
              part.quad(pane(0.125, -0.125), pane(-0.125, -0.125), pane(-0.125, 0.125), pane(0.125, 0.125), color("#1b1d1e"));
              if (style.pedestrian.hood_m) squareHood(part, at, -PEDESTRIAN_LAMPS.depth, height, 0.135, style.pedestrian.hood_m, color(housing));
            }
            else lampHood(part, at, -PEDESTRIAN_LAMPS.depth, 0, height, PEDESTRIAN_LAMPS.radius, [0.125, 0.08], housing, far);
          }
        }
        // US §4I.04 ¶4: the countdown's black box stands right beside the hand.
        if (style.pedestrian.clearance === "flash-red") for (const side of faces) {
          equipmentCase(part, equipmentFrame(base, side)(0, COUNTDOWN.lateral, COUNTDOWN.height), COUNTDOWN.box, side, 0.02, color(housing), far);
        }
      });
      signalHeads.push({ groupId: crossing.signal_group_id ?? crossing.id, base, yaw, kind: "pedestrian", faces, style: style.pedestrian,
        ...(crossing.blocks && { derived: { blocks: crossing.blocks, beside: crossing.beside } }) });
    }
  }
  // In the countries with drawn signs they stand in render/sign-places.js, from each country's own design.
  // A stop sign stands beyond the mapped carriageway, not only beyond the lane.
  const stops = countryData(country).signs ? [] : map.stop_controls ?? [];
  const kerbside = strips.length && stops.length ? carriageway(map, laneWidth, strips) : null;
  for (const control of stops) {
    const stop = stopsById.get(control.stop_line_id);
    if (!(stop?.line_m?.length >= 2)) continue;
    const frame = stopLineFrame(map, stop, lanesById);
    // Where the kerbside is still road (beside a wide cross street), a little back along the approach.
    const [nx, ny] = frame.rightNormal, out = (d, back) => [frame.right[0] + nx * d + ny * back, frame.right[1] + ny * d - nx * back, frame.right[2] ?? 0];
    let base = out(0.9, 0);
    search: for (let back = 0; kerbside && back <= 6; back += 1.5) for (let aside = 0.9; aside < 6; aside += 0.25) {
      if (kerbside(out(aside, back), 0.3)) { base = out(aside, back); break search; }
    }
    taperedPost(opaque, base, 2.2, 0.052, 0.038, color("#8a8f8c"));
    stopSign(opaque, base, frame.yaw);
  }

  // Fixed range sensors from the scene (vehicle-mounted ones follow agents and are skipped here).
  for (const sensor of scene.range_sensors?.sensors ?? []) {
    if (!Array.isArray(sensor.position_m) || sensor.mount !== undefined) continue;
    const [x, y, z = 0] = sensor.position_m;
    const height = Math.max(0.2, z);
    taperedPost(opaque, [x, y, (z - height) / 2], height, 0.068, 0.051, color("#838a86"));
    const yaw = sensor.yaw_rad ?? 0;
    const at = equipmentFrame([x, y, z], yaw);
    if (sensor.type === "lidar") {
      opaque.limb(at(0, 0, 0), at(0, 0, 0.055), 0.108, color("#7e8888"), 0.15, 14);
      opaque.limb(at(0, 0, 0.055), at(0, 0, 0.19), 0.138, color("#255652"), 0.138, 14);
      opaque.limb(at(0, 0, 0.135), at(0, 0, 0.155), 0.14, emissive("#3fc1b7"), 0.14, 14);
      opaque.limb(at(0, 0, 0.19), at(0, 0, 0.24), 0.15, color("#7e8888"), 0.129, 14);
    } else {
      equipmentCase(opaque, at(0, 0, 0.12), [0.32, 0.28, 0.24], yaw, 0.032, color("#4e5858"));
      equipmentCase(opaque, at(0.151, 0, 0.12), [0.05, 0.208, 0.151], yaw, 0.016, color("#8172a6"));
      opaque.limb(at(0.177, 0, 0.12), at(0.18, 0, 0.12), 0.029, emissive("#9a7ae0"), 0.029, 10);
    }
  }

  // The near heads stand last in the opaque mesh, from vertex headsFrom on.
  const headsFrom = opaque.vertexCount, still = opaque.toArray(), nearHeads = heads.near.toArray(), all = new Float32Array(still.length + nearHeads.length);
  all.set(still);
  all.set(nearHeads, still.length);
  for (const { near } of heads.parts) near.first += headsFrom;
  return {
    opaque: all, headsFrom, headParts: heads.parts, farHeads: heads.far.toArray(), transparent: transparent.toArray(),
    // Where tunnel lamps may hang: under a roof, the level tunnels that keep their lining included.
    holes: cut.holes, lined: cut.lined, roofs: cut.roofs, covered: [...cut.covered, ...cut.lined], piers,
    decks: decks.map(({ id, builder, center, width, zMin, zMax, under }) => ({ id, mesh: builder.toArray(), center, width, zMin, zMax, under })), guides: guides.toArray(), plain: plain.toArray(), ground: terrain?.mesh ?? ground.toArray(),
    bounds, groundZ, groundHeightAt, terrain, interior, zebras, blanks, stopLines, street, carriageway: mapped, belisha, signalHeads, signalPosts: signals.posts.map(post => post.base), twPosts: arms.filter(arm => !arm.column).map(arm => arm.base), twArms: arms.map(arm => [arm, armPipe(arm, arms)]).map(([arm, { path, free }]) => ({ base: arm.base, yaw: arm.yaw, reach: arm.reach, pipe: path, free, ...(arm.column && { column: arm.column, elbow: arm.elbow }) })), signalGaps: [...signals.gaps, ...pedestrianGaps], signalFallbacks: signals.fallbacks, signalArms: signals.posts.map(post => post.arm ?? 0),
    // Arms over the road, with where their head hangs, where a junction's name plate goes on them (sign-places.js).
    ...(countryData(countryOf(map)).signs?.streetNames === "intersection" && { signalOverRoad: signals.posts.filter(post => Math.abs(post.arm ?? 0) > 1.5).map(post => ({ pole: post.base, head: post.faces[0].base, yaw: post.yaw })) }), laneArrows, railHeads, singleLaneHeads, zoneEdges, geometries,
    mergeBounds: dashedMergeEdges.length ? sceneBounds({ lanes: dashedMergeEdges.map(centerline_m => ({ centerline_m })) }) : null, grid: { x0, y0, x1, y1, z: groundZ + 0.01 },
  };
}
