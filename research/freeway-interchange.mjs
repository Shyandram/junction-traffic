// G12 F1 geometry and assembly. F1-R16 supplies the connector construction.
import { createHash } from 'node:crypto';
import { END_MERGE_CONVERGENCE_M, MERGE_HOLD_M, buildFreewayTemplate } from './freeway-template.mjs';
import { createLaneNetwork, isId, isVector, validateMap } from './road-map.mjs';
import { densifyAlignment, engineStations } from './freeway-geometry.mjs';
import { CROSSING_GAP_M, GEOMETRY_EPSILON, clampUnit, filletConnector, findCrossings, interpolate,
  reverseConnector, same, validateCurveSizes } from './freeway-interchange-geometry.mjs';
import { buildSignalTerminal } from './freeway-terminal.mjs';
import { zoneStationPairs } from './freeway-zone-pairs.mjs';
import * as corridorWorld from './corridor-world.mjs';

export { filletConnector, findCrossings, reverseConnector } from './freeway-interchange-geometry.mjs';
import {
  jerk, maxRunoffRate, minimumRadius, rampDesignSpeedRange, RUNOFF_S_RECOMMENDED_S, spiralMinimumLength,
  superelevationRunoffLength
} from './freeway-design-code.mjs';

const finite = Number.isFinite;

export function connectorDefaults(type, vd, emax, laneWidth, { radius_m, spiral_length_m } = {}) {
  rampDesignSpeedRange(type, vd); // validate the ramp family even when a radius override is used
  const radiusCell = minimumRadius(vd, emax);
  if (radiusCell.status !== 'value') throw new Error(`connector radius is not tabulated: ${radiusCell.cell}`);
  const radius = radius_m ?? radiusCell.value;
  if (!(finite(radius) && radius > 0)) throw new Error('connector radius_m must be positive and finite');
  const jerkCell = jerk(vd);
  const runoffRate = maxRunoffRate(vd).recommended;
  if (runoffRate.status !== 'value') throw new Error(`connector runoff is not tabulated: ${runoffRate.cell}`);
  const comfort = spiralMinimumLength({ vd_kph: vd, radius_m: radius, jerk: jerkCell.recommended });
  const runoff = superelevationRunoffLength({
    vd_kph: vd, b_m: laneWidth, w_m: laneWidth, delta_e: emax, gr: runoffRate.value, s_s: RUNOFF_S_RECOMMENDED_S
  });
  const requiredSpiral = comfort > runoff.value ? { value: comfort, table: jerkCell.table, cell: jerkCell.cell } : runoff;
  const spiralLength = spiral_length_m ?? requiredSpiral.value;
  validateCurveSizes(radius, spiralLength);
  return {
    radius_m: radius, spiral_length_m: spiralLength,
    defaults: [
      { param: 'radius_m', value: radius, source: radius_m === undefined ? 'minimum' : 'user', table: radiusCell.table, cell: radiusCell.cell },
      { param: 'spiral_length_m', value: spiralLength, source: spiral_length_m === undefined ? 'recommended' : 'user',
        table: requiredSpiral.table, cell: requiredSpiral.cell }
    ]
  };
}

const MAX_REQUIRED_TRANSFERS = 4; // corridor-lane-change.mjs
const ZONE_SNAP_M = 1e-6; // far below any layout length (freeway-template.mjs SNAP_M) and far above float noise on a 6 km lane
const STEP_NS = 100_000_000; // F1-R20 and freewayScenario
const SECTION_FD_REASON = 'reserved for F4; no fitted value'; // F0 R22

function transform(point, placement) {
  const [x, y, z] = point;
  const c = Math.cos(placement.heading_rad), s = Math.sin(placement.heading_rad);
  return [placement.x + x * c - y * s, placement.y + x * s + y * c, placement.z + z];
}

function moveCarriageway(input, map, cuts, layers) {
  const { id, params, rules, placement } = input;
  if (!isId(id) || !placement || ![placement.x, placement.y, placement.z, placement.heading_rad].every(finite)) {
    throw new Error('carriageway requires an id and a finite x, y, z, heading_rad placement');
  }
  const template = buildFreewayTemplate(params, rules, { lowering: 'f1', zoneStationPairs, reverseConnector }); // F1-C21: injected, so the F0 module imports no F1 module
  const prefix = (key) => `${id}-${key}`;
  for (const lane of template.map.lanes) {
    const moved = { ...lane, id: prefix(lane.id), centerline_m: lane.centerline_m.map((point) => transform(point, placement)),
      successors: lane.successors.map(prefix), element_id: lane.element_id === null ? null : prefix(lane.element_id),
      centerline_profile: { ...lane.centerline_profile,
        heading_rad: lane.centerline_profile.heading_rad.map((heading) => heading + placement.heading_rad) } };
    map.lanes.push(moved);
  }
  // The template states a zone boundary in its own analytic stations. The engine compares it exactly with the station it measures on the
  // moved polyline, where the same point can sit a few 1e-14 m further along (a carriageway placed at x = -3000 with a V′ 80 exit does), so a
  // boundary within ZONE_SNAP_M of a vertex of its lane is re-read as that vertex's engine station. [選擇: numeric robustness, 待簽核]
  const stationsOf = new Map(map.lanes.slice(map.lanes.length - template.map.lanes.length).map((lane) => [lane.id, engineStations(lane.centerline_m)]));
  const snapped = (laneId, bounds) => bounds.map((value) => stationsOf.get(laneId).find((s) => Math.abs(s - value) < ZONE_SNAP_M) ?? value);
  for (const zone of template.map.lane_change_zones) {
    const [source_lane_id, target_lane_id] = [prefix(zone.source_lane_id), prefix(zone.target_lane_id)];
    const moved = { ...zone, id: prefix(zone.id), source_lane_id, target_lane_id,
      source_s_m: snapped(source_lane_id, zone.source_s_m), target_s_m: snapped(target_lane_id, zone.target_s_m) };
    if (zone.station_pairs_m !== undefined) {
      // Task 13 fix round 1 (I-1): the pairs are re-read on the moved polylines the same way, and the zone's endpoints are the first and last pair
      // (the engine compares them exactly, corridor-lane-change-geometry.mjs:149-150).
      moved.station_pairs_m = zone.station_pairs_m.map(([source, target]) => [snapped(source_lane_id, [source])[0], snapped(target_lane_id, [target])[0]]);
      moved.source_s_m = [moved.station_pairs_m[0][0], moved.station_pairs_m.at(-1)[0]];
      moved.target_s_m = [moved.station_pairs_m[0][1], moved.station_pairs_m.at(-1)[1]];
    }
    map.lane_change_zones.push(moved);
  }
  for (const merge of template.map.merge_zones ?? []) {
    map.merge_zones.push({ ...merge, target_lane_id: prefix(merge.target_lane_id), approach_lane_ids: merge.approach_lane_ids.map(prefix) });
  }
  // F1-R9: the option-lane conflict of a two-lane exit (its through continuation and inner branch share the nose) reaches the assembled map.
  for (const row of template.map.path_conflicts ?? []) {
    map.path_conflicts = [...(map.path_conflicts ?? []), { ...row, id: prefix(row.id),
      paths: row.paths.map((path) => path.map((span) => ({ ...span, lane_id: prefix(span.lane_id) }))) }];
  }
  for (const section of template.map.sections) map.sections.push({ ...section, lane_ids: section.lane_ids.map(prefix) });
  for (const cut of template.lowering.cuts) {
    cuts.push({ ...cut, lane_id: prefix(cut.lane_id), ...(cut.owner_zone_ids && { owner_zone_ids: cut.owner_zone_ids.map(prefix) }) });
  }
  layers.permissions.push({ carriageway_id: id, permissions: template.layers.permissions });
  for (const limit of template.layers.class_speed_limits) {
    layers.class_speed_limits.push({ ...limit, lane_ids: limit.lane_ids.map(prefix) });
  }
  return { id, template, placement, params };
}

// F1-R8 (C-184): a connector names a ramp junction as `{ junction: <id> }`. A diverge is a `from` port at the end of the junction
// lane; a merge is a `to` port at the start of the merged lane. The merge's converging branch (the first connector branch) is fitted to the
// pose END_MERGE_CONVERGENCE_M before the seam and one lane width to the right of the merged lane, then converges onto it (F0-T7d); the
// other branch ends on the merged lane's centreline. [選擇] The convergence is from the right, as F0's right-side acceleration path converges
// onto lane 0 (freeway-template.mjs), unless the junction names `convergence_side: "left"` (F1-C19: a taper of the same length and shape on
// the other side, for a ramp that joins from the left).
function junctionPort(port, isStart, byId, junctionSpecs, connectorId) {
  const junction = junctionSpecs.get(port.junction);
  if (!junction) throw new Error(`unknown ramp junction ${port.junction}`);
  if ((junction.kind === 'diverge') !== isStart) {
    throw new Error(`connector ${connectorId} uses ${junction.kind} ${junction.id} at its ${isStart ? 'start' : 'end'}`);
  }
  const branch = junction.branches.indexOf(connectorId);
  if (branch < 0) throw new Error(`connector ${connectorId} is not a branch of ramp junction ${junction.id}`);
  const end = portLane({ connector: junction.lane, end: isStart ? 'end' : 'start' }, isStart, byId);
  // The converging branch is the first connector branch (the first branch of every merge of two connectors); a surface branch has none (F1-C19).
  const converging = junction.branches.findIndex((id) => byId.get(id)?.element_role !== 'surface');
  return end && { ...end, ...(junction.kind === 'merge' && branch === converging && { convergence: junction.convergence_side ?? 'right' }) };
}

function portLane(port, isStart, byId, carriageways, terminalSpecs, junctionSpecs, connectorId) {
  if (port?.junction !== undefined) return junctionPort(port, isStart, byId, junctionSpecs, connectorId);
  if (port?.carriageway) {
    const carriageway = carriageways.get(port.carriageway);
    const ends = carriageway?.template.ramp_ends.filter(({ element_id }) => element_id === port.element_id) ?? [];
    if (ends.length > 1 && ![0, 1].includes(port.lane_index)) throw new Error(`ramp port ${port.carriageway}.${port.element_id} needs lane_index 0 or 1`); // F1-R9: a two-lane ramp
    const end = ends.length > 1 ? ends.find(({ lane_index }) => lane_index === port.lane_index) : ends[0];
    if (!end) throw new Error(`unknown ramp port ${port.carriageway}.${port.element_id}`);
    const isExit = carriageway.template.lowering.exits.some(({ id }) => id === port.element_id);
    if (isExit !== isStart) throw new Error(`ramp port ${port.carriageway}.${port.element_id} has the wrong direction`);
    const [x, y, z] = transform(end.point_m, carriageway.placement);
    const lane = byId.get(`${port.carriageway}-${end.lane_id}`);
    return { lane, pose: { x, y, z, heading_rad: end.heading_rad + carriageway.placement.heading_rad } };
  }
  if (port?.terminal !== undefined) {
    const terminal = terminalSpecs.get(port.terminal);
    const leg = terminal?.legs?.find(({ id }) => id === port.leg);
    const laneId = leg?.[isStart ? 'out_lane' : 'in_lane'];
    if (!laneId) throw new Error(`unknown or incompatible terminal port ${port.terminal}.${port.leg}`);
    port = { connector: laneId, end: isStart ? 'end' : 'start' };
  }
  const id = port?.connector ?? port?.lane_id ?? port?.surface;
  if (!id || port.end !== (isStart ? 'end' : 'start')) throw new Error('connector port needs an upstream end or downstream start');
  const lane = byId.get(id);
  // A connector built later can be resolved on a subsequent pass.
  if (!lane && port.connector) return null;
  if (!lane) throw new Error(`unknown surface port ${id}`);
  const points = lane.centerline_m;
  const [first, second] = isStart ? points.slice(-2) : points.slice(0, 2);
  const [x, y, z] = isStart ? second : first;
  const heading = lane.centerline_profile?.heading_rad.at(isStart ? -1 : 0);
  return { lane, pose: { x, y, z, heading_rad: heading ?? Math.atan2(second[1] - first[1], second[0] - first[0]) } };
}

function heightProfile(id, points, start, end) {
  const controls = points ?? [[0, start], [1, end]];
  if (!Array.isArray(controls) || controls.length < 2 || !controls.every((row, index) => Array.isArray(row) &&
      row.length === 2 && row.every(finite) && (!index || row[0] > controls[index - 1][0])) ||
      controls[0][0] !== 0 || controls.at(-1)[0] !== 1 ||
      !same(start, controls[0][1]) || !same(end, controls.at(-1)[1])) {
    throw new Error(`connector ${id} z_control must cover [0,1] and match its endpoint elevations`);
  }
  const segments = controls.slice(1).map(([endFraction, endZ], i) => {
    const [startFraction, startZ] = controls[i];
    return { startFraction, endFraction, startZ, endZ, rise: endZ - startZ };
  });
  const at = (fraction) => {
    const row = segments.find(({ endFraction }) => fraction <= endFraction + GEOMETRY_EPSILON) ?? segments.at(-1);
    return interpolate(row.startZ, row.endZ, (fraction - row.startFraction) / (row.endFraction - row.startFraction));
  };
  return { controls, segments, at };
}

function addHeight(geometry, height) {
  const { centerline_m: points, centerline_profile: profile, length_m: length } = geometry;
  const stations = [...new Set([...profile.s_m, ...height.controls.map(([fraction]) => fraction * length)])].sort((a, b) => a - b);
  const output = { s_m: [], curvature_per_m: [], curvature_in_per_m: [], source: [], superelevation: [], grade_pct: [],
    heading_rad: [], max_outward_offset_m: profile.max_outward_offset_m };
  const centerline = [];
  let j = 0;
  for (const station of stations) {
    if (output.s_m.length && same(output.s_m.at(-1), station)) continue;
    while (j + 1 < profile.s_m.length - 1 && profile.s_m[j + 1] < station) j += 1;
    const from = profile.s_m[j], to = profile.s_m[j + 1];
    const u = clampUnit((station - from) / (to - from));
    const fraction = station / length;
    centerline.push([
      interpolate(points[j][0], points[j + 1][0], u), interpolate(points[j][1], points[j + 1][1], u), height.at(fraction)
    ]);
    output.s_m.push(station);
    output.source.push(profile.source[u < 1 ? j : j + 1]);
    const curvature = interpolate(profile.curvature_per_m[j], profile.curvature_in_per_m[j + 1], u);
    output.curvature_per_m.push(u < 1 ? curvature : profile.curvature_per_m[j + 1]);
    output.curvature_in_per_m.push(u > 0 ? curvature : profile.curvature_in_per_m[j]);
    output.heading_rad.push(interpolate(profile.heading_rad[j], profile.heading_rad[j + 1], u));
    const segment = height.segments.find(({ endFraction }) => fraction < endFraction) ?? height.segments.at(-1);
    output.grade_pct.push(100 * segment.rise / ((segment.endFraction - segment.startFraction) * length));
    const k = Math.abs(output.curvature_per_m.at(-1));
    output.superelevation.push(k);
  }
  return { centerline_m: centerline, centerline_profile: output };
}

// The fitted end pose of a converging merge branch: END_MERGE_CONVERGENCE_M before the seam, one lane width to the right.
function convergenceStart({ x, y, z, heading_rad: heading }, offset) {
  const c = Math.cos(heading), s = Math.sin(heading);
  return { x: x - END_MERGE_CONVERGENCE_M * c + offset * s, y: y - END_MERGE_CONVERGENCE_M * s - offset * c, z, heading_rad: heading };
}

// The convergence is a straight taper from the fitted end to the seam, as F0's linear acceleration taper (F0-T7d); it adds one
// line point to the densified fillet. Its heading is the taper's own.
function appendConvergence(geometry, seam) {
  const profile = geometry.centerline_profile;
  const [x, y] = geometry.centerline_m.at(-1);
  const taper = Math.hypot(seam.x - x, seam.y - y);
  geometry.length_m += taper;
  geometry.centerline_m.push([seam.x, seam.y, 0]);
  profile.s_m.push(geometry.length_m);
  profile.curvature_per_m.push(0);
  profile.curvature_in_per_m.push(0);
  profile.source.push('line');
  profile.heading_rad.push(Math.atan2(seam.y - y, seam.x - x));
}

// Plan-view distance from a point to a polyline.
function planDistance([x, y], points) {
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const f = clampUnit(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1));
    best = Math.min(best, Math.hypot(x - a[0] - f * dx, y - a[1] - f * dy));
  }
  return best;
}

// F1-R8: the engine station on `lane` of the first point at least `width` from `other` in plan view, where the two branches of a
// diverge have separated by one lane width. Found on the densified centrelines, bisected within the first segment that reaches it.
function separationStation(junction, lane, other, width) {
  const points = lane.centerline_m, stations = engineStations(points);
  const at = (i, u) => points[i - 1].map((value, axis) => interpolate(value, points[i][axis], u));
  for (let i = 1; i < points.length; i += 1) {
    if (planDistance(points[i], other.centerline_m) < width) continue;
    let low = 0, high = 1;
    while (high - low > GEOMETRY_EPSILON) {
      const middle = (low + high) / 2;
      if (planDistance(at(i, middle), other.centerline_m) < width) low = middle;
      else high = middle;
    }
    return interpolate(stations[i - 1], stations[i], high);
  }
  throw new Error(`diverge ${junction.id}: branches ${lane.id} and ${other.id} never separate by one lane width`);
}

function readJunctions(list) {
  if (list !== undefined && !Array.isArray(list)) throw new Error('junctions must be an array');
  const specs = new Map();
  for (const junction of list ?? []) {
    if (!isId(junction?.id) || specs.has(junction.id)) throw new Error('ramp junction ids must be valid and unique');
    if (junction.kind !== 'diverge' && junction.kind !== 'merge') throw new Error(`ramp junction ${junction.id} kind must be diverge or merge`);
    const { lane, branches } = junction;
    if (!isId(lane) || !Array.isArray(branches) || branches.length !== 2 || !branches.every(isId) || branches[0] === branches[1]) {
      throw new Error(`ramp junction ${junction.id} needs a lane and two distinct branch connector ids`);
    }
    if (junction.convergence_side !== undefined && (junction.kind !== 'merge' || !['right', 'left'].includes(junction.convergence_side))) {
      throw new Error(`ramp junction ${junction.id} convergence_side must be right or left and belongs to a merge`);
    }
    specs.set(junction.id, junction);
  }
  return specs;
}

// F1-R8 (C-184, 待簽核). A diverge: the lane ends with its two branches as successors, and one path_conflicts row covers each branch
// from 0 to its separation station. A merge: a zero-length seam (both branches end on the merged lane's first point and have it as
// their only successor), a merge_zones row with MERGE_HOLD_M, the convergence of the first branch (junctionPort), and an
// "end-merge" cut at station 0 of the merged lane.
function lowerJunctions(junctionSpecs, connectorSpecs, map, byId, cuts) {
  const rows = [];
  const conflicts = [];
  for (const junction of junctionSpecs.values()) {
    const lane = byId.get(junction.lane);
    const end = junction.kind === 'diverge' ? 'from' : 'to';
    const users = connectorSpecs.filter((spec) => spec[end]?.junction === junction.id).map((spec) => spec.id);
    // F1-R8: a diverge branch may be a surface lane that continues from the junction lane (the second branch of a parclo loop's gore), and
    // a merge branch may be a surface lane that continues into the merged lane (the through branch of a frontage road's merge, Task 12,
    // 待簽核); every other branch is a connector that names the junction.
    const surfaceBranch = (id) => byId.get(id)?.element_role === 'surface' &&
      (junction.kind === 'diverge' ? lane.successors.includes(id) : byId.get(id).successors.includes(lane.id));
    if (!junction.branches.every((id) => users.includes(id) || surfaceBranch(id)) || users.length === 0 ||
        (users.length !== 2 && !junction.branches.some(surfaceBranch))) {
      throw new Error(`ramp junction ${junction.id} needs both of its branch connectors to name it`);
    }
    if (junction.kind === 'diverge') {
      if (lane.successors.length !== 2) throw new Error(`diverge ${junction.id}: lane ${lane.id} must end with exactly its two branches`);
      lane.successors = [...junction.branches];
      const [first, second] = junction.branches.map((id) => byId.get(id));
      const spans = [[first, second], [second, first]].map(([branch, other]) => separationStation(junction, branch, other, lane.width_m));
      conflicts.push({ id: junction.id, paths: junction.branches.map((id, index) => [{ lane_id: id, start_s_m: 0, end_s_m: spans[index] }]) });
      rows.push({ ...structuredClone(junction), path_conflict_id: junction.id, separation_s_m: spans });
    } else {
      const predecessors = map.lanes.filter((other) => other.successors.includes(lane.id)).map((other) => other.id);
      if (predecessors.length !== 2) throw new Error(`merge ${junction.id}: lane ${lane.id} must start with exactly its two branches`);
      map.merge_zones.push({ target_lane_id: lane.id, approach_lane_ids: [...junction.branches], hold_distance_m: MERGE_HOLD_M });
      cuts.push({ lane_id: lane.id, station_m: 0, kind: 'end-merge' });
      rows.push(structuredClone(junction));
    }
  }
  if (conflicts.length) map.path_conflicts = [...(map.path_conflicts ?? []), ...conflicts];
  return rows;
}

function buildConnector(spec, from, to, laneWidth) {
  const { id, type, design_speed_kph: vd, emax, speed_limit_mps: speed, turn, via = [] } = spec;
  if (!isId(id) || !(finite(speed) && speed > 0) || ![undefined, 1].includes(spec.lanes)) {
    throw new Error('connector requires an id, positive speed_limit_mps and exactly one lane');
  }
  const width = from.lane.width_m ?? to.lane.width_m ?? laneWidth;
  const parameters = connectorDefaults(type, vd, emax, width, spec);
  const convergenceOffset = (to.lane.width_m ?? laneWidth) * (to.convergence === 'left' ? -1 : 1); // positive: to the right (F1-C19)
  const poses = [from.pose, ...via, to.convergence ? convergenceStart(to.pose, convergenceOffset) : to.pose];
  const parts = poses.slice(1).map((end, index) => {
    const start = poses[index];
    const linkTurn = via[index]?.turn ?? turn;
    return linkTurn === 'reverse' ? reverseConnector(id, start, end, parameters)
      : filletConnector(id, start, end, { ...parameters, turn: linkTurn });
  });
  const elements = parts.flatMap((part) => part.elements);
  const geometry = densifyAlignment(from.pose, elements, { max_outward_offset_m: width / 2 });
  if (to.convergence) appendConvergence(geometry, to.pose);
  const height = heightProfile(id, spec.z_control, from.pose.z, to.pose.z);
  const laneGeometry = addHeight(geometry, height);
  laneGeometry.centerline_m[0] = [from.pose.x, from.pose.y, from.pose.z];
  laneGeometry.centerline_m[laneGeometry.centerline_m.length - 1] = [to.pose.x, to.pose.y, to.pose.z];
  laneGeometry.centerline_profile.superelevation = laneGeometry.centerline_profile.superelevation.map((curvature) =>
    Math.min(1, curvature * parameters.radius_m) * emax);
  const grades = height.segments.map((row) => 100 * Math.abs(row.rise) /
    (geometry.length_m * (row.endFraction - row.startFraction)));
  return {
    lane: { ...laneGeometry, id, width_m: width, speed_limit_mps: speed, element_role: 'connector',
      road_class: 'ramp', allowed_types: ['car'], successors: [to.lane.id] },
    built: { id, lane_ids: [id], elements, parts, record: { id, type, design_speed_kph: vd, emax,
      element_id: spec.from.element_id ?? spec.to.element_id, carriageway_id: spec.from.carriageway ?? spec.to.carriageway, lane_width_m: width,
      radius_m: parameters.radius_m, spiral_length_m: parameters.spiral_length_m, grades_pct: grades, max_grade_pct: Math.max(...grades),
      ...(to.convergence && { convergence: { length_m: END_MERGE_CONVERGENCE_M, offset_m: Math.abs(convergenceOffset),
        ...(to.convergence === 'left' && { side: 'left' }) } }) } },
    defaults: parameters.defaults.map((item) => ({ connector_id: id, ...item }))
  };
}

export function assembleInterchange(spec) {
  if (!isId(spec?.id) || !Array.isArray(spec.carriageways) || !Array.isArray(spec.connectors) || spec.carriageways.length === 0) {
    throw new Error('interchange requires an id, at least one carriageway and a connectors list');
  }
  const junctionSpecs = readJunctions(spec.junctions);
  const terminalSpecs = new Map();
  if (spec.terminals !== undefined && !Array.isArray(spec.terminals)) throw new Error('terminals must be an array');
  for (const terminal of spec.terminals ?? []) {
    if (!isId(terminal?.id) || terminalSpecs.has(terminal.id)) throw new Error('terminal ids must be valid and unique');
    terminalSpecs.set(terminal.id, terminal);
  }
  const map = { topology_version: 'connected-3d-v1', lanes: [], movements: [], signal_groups: [], stop_lines: [],
    merge_zones: [], lane_change_zones: [], sections: [] };
  const cuts = [], connectors = [], defaults = [];
  const layers = { permissions: [], class_speed_limits: [] };
  const carriageways = spec.carriageways.map((input) => moveCarriageway(input, map, cuts, layers));
  const byCarriageway = new Map(carriageways.map((item) => [item.id, item]));
  if (byCarriageway.size !== carriageways.length) throw new Error('carriageway ids must be unique');
  const laneWidth = map.lanes[0].width_m;
  for (const lane of spec.surface ?? []) {
    if (!isId(lane.id) || !Array.isArray(lane.points_m) || lane.points_m.length < 2 || !lane.points_m.every(isVector) ||
        !(finite(lane.speed_limit_mps) && lane.speed_limit_mps > 0) || !Array.isArray(lane.successors)) {
      throw new Error(`invalid surface lane ${lane.id}`);
    }
    map.lanes.push({ id: lane.id, centerline_m: structuredClone(lane.points_m), speed_limit_mps: lane.speed_limit_mps,
      width_m: laneWidth, road_class: 'surface', element_role: 'surface', allowed_types: ['car'], successors: [...lane.successors] });
  }
  const byId = new Map(map.lanes.map((lane) => [lane.id, lane]));
  let pending = [...spec.connectors];
  while (pending.length) {
    const deferred = [];
    for (const input of pending) {
      const from = portLane(input.from, true, byId, byCarriageway, terminalSpecs, junctionSpecs, input.id);
      const to = portLane(input.to, false, byId, byCarriageway, terminalSpecs, junctionSpecs, input.id);
      if (!from || !to) {
        deferred.push(input);
        continue;
      }
      if (byId.has(input.id)) throw new Error(`duplicate connector id ${input.id}`);
      const { lane, built, defaults: rows } = buildConnector(input, from, to, laneWidth);
      from.lane.successors.push(lane.id);
      byId.set(lane.id, lane);
      map.lanes.push(lane);
      map.sections.push({ start_m: 0, end_m: engineStations(lane).at(-1), lane_ids: [lane.id],
        section_fd: null, section_fd_reason: SECTION_FD_REASON });
      connectors.push(built);
      defaults.push(...rows);
    }
    if (deferred.length === pending.length) throw new Error(`unresolved connector port for ${deferred[0].id}`);
    pending = deferred;
  }
  const junctions = lowerJunctions(junctionSpecs, spec.connectors, map, byId, cuts);
  const terminals = [...terminalSpecs.values()].map(input => {
    const terminal = buildSignalTerminal(input, map.lanes);
    // Check that timings work on this fixture's clock before exposing an assembled map.
    terminal.intervals(0, STEP_NS);
    for (const movement of terminal.movements) {
      const from = byId.get(movement.incoming_lane_id);
      if (!from.successors.includes(movement.outgoing_lane_id)) from.successors.push(movement.outgoing_lane_id);
    }
    const movementId = id => `${input.id}-${id}`;
    const movements = terminal.movements.map(row => ({
      ...row, id: movementId(row.id), conflict_movement_ids: row.conflict_movement_ids.map(movementId)
    }));
    const signal_groups = terminal.signal_groups.map(row => ({ ...row, movement_ids: row.movement_ids.map(movementId) }));
    map.movements.push(...movements);
    map.signal_groups.push(...signal_groups);
    map.stop_lines.push(...terminal.stop_lines);
    return { ...terminal, id: input.id, movements, signal_groups, conflicts: terminal.conflicts.map(pair => pair.map(movementId)),
      plan: structuredClone(input.plan) };
  });
  validateMap(map);
  const crossings = findCrossings(map);
  const movementById = new Map(map.movements.map((movement) => [movement.id, movement]));
  for (const row of crossings) {
    const a = movementById.get(row.a), b = movementById.get(row.b);
    const protectedConflict = a?.terminal_id && a.terminal_id === b?.terminal_id && a.conflict_movement_ids?.includes(b.id);
    if (row.dz_m <= CROSSING_GAP_M && !protectedConflict) {
      const { a, b, x, y, dz_m: gap } = row;
      throw new Error(`lanes ${a} and ${b} cross at (${x}, ${y}) with a height gap of ${gap} m; ${CROSSING_GAP_M} m or less needs a terminal conflict (F1-R15)`);
    }
  }
  return { id: spec.id, map, carriageways, connectors, crossings, cuts, defaults, layers, ...(terminals.length && { terminals }),
    ...(junctions.length && { junctions }) };
}

// F1-C25: a cut does not block the transfers made by the required zones of the element that owns it (a two-lane entrance's outer-lane zone into its added lane).
const ownsZone = (cut, zone) => cut?.owner_zone_ids?.includes(zone.id) === true;

// The cuts the engine gets: a cut is left out when every required zone into its lane is its own, because the engine blocks any chain that transfers into a cut lane.
function engineCuts(ic) {
  return structuredClone(ic.cuts.filter((cut) => {
    if (!(cut.owner_zone_ids?.length > 0)) return true;
    const into = ic.map.lane_change_zones.filter((zone) => zone.trigger === undefined && zone.target_lane_id === cut.lane_id);
    return !into.every((zone) => ownsZone(cut, zone));
  }));
}

function routeWithZones(start, end, type, network, lanes, zones, cuts, { allowCuts = false, inspectSuccessors = false } = {}) {
  const queue = [{ id: start, s: 0, transfers: 0, path: [start], cut: null }];
  const earliest = new Map();
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const previous = new Set(current.path.slice(0, -1));
    const direct = network.findRoute(current.id, end, type, { excludedLanes: previous });
    if (direct) return { ids: [...current.path.slice(0, -1), ...direct], cut: current.cut };
    const push = (id, s, transfers, cut) => {
      const key = JSON.stringify([id, transfers, !!cut]);
      if (s >= (earliest.get(key) ?? Infinity) || current.path.includes(id) || !lanes.get(id)?.allowed_types.includes(type)) return;
      earliest.set(key, s);
      queue.push({ id, s, transfers, path: [...current.path, id], cut });
    };
    for (const next of inspectSuccessors ? lanes.get(current.id).successors : []) {
      const cut = cuts.get(next);
      if (allowCuts || !cut) push(next, 0, current.transfers, current.cut ?? cut ?? null);
    }
    if (current.transfers === MAX_REQUIRED_TRANSFERS) continue;
    for (const zone of zones.get(current.id) ?? []) {
      if (!zone.allowed_types?.includes(type)) continue;
      const [lo, hi] = zone.source_s_m;
      const s = Math.max(lo, current.s);
      if (s < hi) {
        const fraction = (s - lo) / (hi - lo);
        const cut = ownsZone(cuts.get(zone.target_lane_id), zone) ? undefined : cuts.get(zone.target_lane_id);
        if (allowCuts || !cut) push(zone.target_lane_id, interpolate(...zone.target_s_m, fraction),
          current.transfers + 1, current.cut ?? cut ?? null);
      }
    }
  }
  return null;
}

function uniform(seed, flowIndex, ordinal) {
  const hash = createHash('sha256').update(JSON.stringify(['interchange', seed, flowIndex, ordinal])).digest();
  return Number(hash.readBigUInt64BE(0) >> 11n) / 2 ** 53 || 2 ** -53;
}

// v0.4 T1: true = emit { cuts } for the C++ core, which plans the transfers; 'js-precheck' also asks the JS planner (F1 meaning).
export const JS_PRECHECK = 'js-precheck';
function successorRoutesOption(value) {
  if (value !== undefined && typeof value !== 'boolean' && value !== JS_PRECHECK) {
    throw new Error('required_successor_transfer_routes must be true or false (or "js-precheck")');
  }
  return value === JS_PRECHECK ? JS_PRECHECK : value === true;
}

// Task 4b (U6 a): with the opt-in, reset's own planner checks every car flow that needs a required transfer,
// so the flow is accepted here exactly when reset accepts it. Returns flow index → planned lane ids.
function engineTransferRoutes(ic, flows, network, lanes, zones, cuts, planner) {
  if (typeof planner !== 'function') {
    throw new Error('js-precheck needs planCorridorArrivals from research/corridor-world.mjs, which this branch does not export');
  }
  const routeSpeed = (ids) => Math.max(...ids.map((id) => lanes.get(id).speed_limit_mps));
  const pending = new Map();
  for (const [i, { entry_lane_id: start, exit_lane_id: end, type }] of flows.entries()) {
    if (type !== 'car' || !lanes.has(start) || !lanes.has(end) || network.findRoute(start, end, type)) continue;
    const candidate = routeWithZones(start, end, type, network, lanes, zones, cuts, { allowCuts: true, inspectSuccessors: true });
    // A route without every speed limit is left to the per-flow message below.
    if (candidate && finite(routeSpeed(candidate.ids))) pending.set(i, routeSpeed(candidate.ids));
  }
  const planned = new Map();
  // The planner takes the desired speed, which is the largest limit on the planned route; one re-check settles it.
  for (let pass = 0; pending.size && pass < 2; pass += 1) {
    const plans = planner({
      manifest: { schema_version: '0.1', scenario_id: `${ic.id}-route-check`, site_id: 'synthetic-freeway-interchange',
        coordinate_frame: { axes: 'ENU' }, step_ns: STEP_NS, duration_ticks: 1,
        closed_loop: { model: 'lane-following-v1', required_successor_transfer_routes: { cuts: engineCuts(ic) } },
        source: { dataset: 'synthetic', recording_id: 'route-check' } },
      map: structuredClone(ic.map),
      arrivals: [...pending].map(([i, desired]) => ({ id: `f${i}`, type: 'car', tick: 1, start_lane_id: flows[i].entry_lane_id,
        end_lane_id: flows[i].exit_lane_id, desired_mps: desired, entry_speed_mps: lanes.get(flows[i].entry_lane_id).speed_limit_mps })),
      ...(ic.terminals?.length && { signalIntervals: ic.terminals.flatMap((terminal) => terminal.intervals(1, STEP_NS)) })
    });
    for (const [i, desired] of [...pending]) {
      const ids = plans.get(`f${i}`).lane_ids;
      const settled = routeSpeed(ids);
      if (settled === desired || !finite(settled)) {
        planned.set(i, ids);
        pending.delete(i);
      } else pending.set(i, settled);
    }
  }
  if (pending.size) throw new Error(`interchange flow ${[...pending.keys()][0]} has no route whose speed settles`);
  return planned;
}

// v0.4 T10c: `missed_exit_continuation` (default off; true or 'all') gives an arrival that starts on a through lane and needs an exit transfer its own start lane as
// missed_exit_end_lane_id (register V-08, spec F-22, G12-D8, C-173; the same form freewayScenario uses, T5b). Only the C++ loader accepts that form, and only
// inside a closed_loop.freeway block, so interchangeScenario sets it from the block; the frozen JS engine and the F1 pins never see it. The C++ core applies the
// one continuation at every required transfer of the route, so a route that also merges from an acceleration lane (exit, then entrance) gets none: its
// entering car would abandon the merge too, which F-22 does not ask for (F1: an entering car that cannot merge waits at its hold). `'all'` keeps the
// continuation for those routes too (T10c report: it removes most exit stalls and brings the entrance abandon, a brush and a disabled vehicle).
export function interchangeArrivals(ic, demand, seed, { required_successor_transfer_routes: successorOption, planner = corridorWorld.planCorridorArrivals,
  missed_exit_continuation: missedExit = false } = {}) {
  if (!Number.isInteger(seed) || seed < 0 || !Array.isArray(demand?.flows) || !(finite(demand.duration_s) && demand.duration_s > 0)) {
    throw new Error('interchange demand needs a nonnegative integer seed, positive duration_s and a flows array');
  }
  const successorRoutes = successorRoutesOption(successorOption);
  const network = createLaneNetwork(ic.map);
  const lanes = new Map(ic.map.lanes.map((lane) => [lane.id, lane]));
  const cuts = new Map(ic.cuts.map((cut) => [cut.lane_id, cut]));
  const zones = new Map();
  for (const zone of ic.map.lane_change_zones) {
    if (zone.trigger === 'slower-leader') continue;
    const from = zones.get(zone.source_lane_id) ?? [];
    from.push(zone);
    zones.set(zone.source_lane_id, from);
  }
  const planned = successorRoutes === JS_PRECHECK ? engineTransferRoutes(ic, demand.flows, network, lanes, zones, cuts, planner) : null;
  const arrivals = [];
  for (const [i, flow] of demand.flows.entries()) {
    const { entry_lane_id: start, exit_lane_id: end, veh_per_h: rate, type } = flow;
    const first = lanes.get(start), last = lanes.get(end);
    if (!first || !last || !isId(type) || !(finite(rate) && rate >= 0)) throw new Error(`invalid interchange flow ${i}`);
    if (type !== 'car' && (first.element_role !== 'through' || last.element_role !== 'through')) {
      throw new Error(`interchange ramp traffic is car-only until F-01: ${start} → ${end}`);
    }
    const direct = network.findRoute(start, end, type);
    if (!direct && type !== 'car') throw new Error(`required lane changes are car-only until F-01 (D42, phase 4): ${start} → ${end}`);
    let route = direct ?? (planned ? planned.get(i) : routeWithZones(start, end, type, network, lanes, zones, cuts)?.ids);
    // The key is present without the JS planner: the C++ core plans the transfers after successor lanes, so the cut-free
    // candidate through successors stands in for the planned route (its lanes give the desired speed).
    const viaSuccessors = !route && successorRoutes === true
      ? routeWithZones(start, end, type, network, lanes, zones, cuts, { allowCuts: true, inspectSuccessors: true }) : undefined;
    if (viaSuccessors && !viaSuccessors.cut && type === 'car') route = viaSuccessors.ids;
    if (!route) {
      const candidate = routeWithZones(start, end, type, network, lanes, zones, cuts, { allowCuts: true, inspectSuccessors: true });
      const cut = candidate?.cut;
      if (cut) throw new Error(`${cut.kind} cut at ${cut.station_m} on ${cut.lane_id} makes ${end} unreachable from ${start} by transfers`);
      if (candidate) throw new Error(`interchange flow ${i} requires a lane change after successor lanes: ${start} → ${end}`);
      throw new Error(`interchange flow ${i} is unreachable: ${start} → ${end}`);
    }
    if (type !== 'car' && route.some((id) => lanes.get(id).element_role !== 'through')) {
      throw new Error(`interchange ramp traffic is car-only until F-01: ${start} → ${end}`);
    }
    const desired = Math.max(...route.map((id) => lanes.get(id).speed_limit_mps));
    if (!finite(desired)) throw new Error(`interchange flow ${i} needs every route lane speed limit`);
    if (rate === 0) continue;
    let seconds = 0;
    for (let ordinal = 0; ; ordinal += 1) {
      seconds += -Math.log(uniform(seed, i, ordinal)) / (rate / 3600);
      if (seconds >= demand.duration_s) break;
      arrivals.push({ id: `f${i}-${ordinal}`, tick: Math.max(1, Math.ceil(seconds * 1e9 / STEP_NS)),
        type, start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: first.speed_limit_mps,
        // Through lanes have no successor lane in the F1 builders, so the car that abandons the exit runs on along its own lane to the carriageway's end.
        ...(missedExit && type === 'car' && !direct && first.element_role === 'through'
          && (missedExit === 'all' || !route.some((id) => lanes.get(id).element_role === 'ramp_acceleration')) && { missed_exit_end_lane_id: start }) });
    }
  }
  return arrivals.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
}

// `missed_exit_continuation` (T10c): true, false or 'all'; absent means true exactly when closed_loop.freeway is present.
export function interchangeScenario(ic, { demand, duration_ticks, seed, closed_loop, planner, missed_exit_continuation: missedExit } = {}) {
  if (closed_loop?.following !== 'leader-braking-v1' || !(finite(closed_loop.leader_headway_s) && closed_loop.leader_headway_s >= STEP_NS / 1e9)) {
    throw new Error('interchange scenarios require following and leader_headway_s from the caller');
  }
  const redEntry = closed_loop.red_entry_behavior;
  if (ic.terminals?.length && [redEntry?.willingness_by_type, redEntry?.attempt_rate_per_s_by_type]
    .some(rates => rates && Object.values(rates).some(rate => rate !== 0))) {
    throw new Error('interchange protected terminals require zero red-entry behavior (D18)');
  }
  if (closed_loop.model !== undefined && closed_loop.model !== 'lane-following-v1') {
    throw new Error('interchange scenarios require model lane-following-v1');
  }
  if (!(Number.isSafeInteger(duration_ticks) && duration_ticks >= Math.ceil(demand?.duration_s * 1e9 / STEP_NS))) {
    throw new Error('interchange duration_ticks must cover the arrival schedule');
  }
  const successorRoutes = successorRoutesOption(closed_loop.required_successor_transfer_routes);
  return {
    manifest: {
      schema_version: '0.1', scenario_id: `${ic.id}-seed-${seed}`, site_id: 'synthetic-freeway-interchange',
      coordinate_frame: { axes: 'ENU' }, step_ns: STEP_NS, duration_ticks,
      closed_loop: { ...closed_loop, model: 'lane-following-v1',
        ...(successorRoutes && { required_successor_transfer_routes: { cuts: engineCuts(ic) } }) },
      source: { dataset: 'synthetic', recording_id: `seed-${seed}` }
    },
    map: structuredClone(ic.map),
    arrivals: interchangeArrivals(ic, demand, seed, { required_successor_transfer_routes: successorRoutes, ...(planner && { planner }),
      missed_exit_continuation: missedExit ?? closed_loop.freeway !== undefined }),
    ...(ic.terminals?.length && { signalIntervals: ic.terminals.flatMap(terminal => terminal.intervals(duration_ticks, STEP_NS)) })
  };
}
