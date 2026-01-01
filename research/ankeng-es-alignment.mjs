import archivedTopology from "./fixtures/ankeng-vd/field-map-source/osm-topology.json" with { type: "json" };

import { footprintsOverlap } from "./ankeng-connector-audit.mjs";
import { sweptAnkengFootprints } from "./ankeng-drop-hold.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const ES_LANES = ["ankeng-ramp-es-0", "ankeng-ramp-es-1"];
const NEIGHBORS = [
  [ES_LANES[0], "ankeng-ramp-ws-0"],
  [ES_LANES[0], "ankeng-ramp-connector-1"],
  [ES_LANES[1], "ankeng-ramp-connector-0"],
];
const GRID_M = 3;
const HALF_WINDOW_M = 8;
const TANGENT_SAMPLE_M = 2;
const ANCHOR_STRAIGHT_M = 1;
const ANCHOR_BLEND_M = 5;
const TERMINAL_BLEND_M = [50, 25];
const DISPLACEMENT_SAMPLE_M = 0.2;
const MAX_DISPLACEMENT_M = 0.65;
const SCREEN_PADDING_M = 0.125;
const EPS = 1e-6;

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const midpoint = (a, b) => a.map((value, axis) => (value + b[axis]) / 2);
const point = (route, station) => poseAt(route, station, 0).position_m;

function smooth(value) {
  const fraction = clamp(value, 0, 1);
  return fraction ** 2 * (3 - 2 * fraction);
}

function unit(x, y) {
  const length = Math.hypot(x, y);
  requireValid(length > 0 && Number.isFinite(length), "Expected a finite ES ramp direction");
  return [x / length, y / length];
}

function nearestXY(route, [x, y]) {
  let squared = Infinity;
  let station;
  for (const { start: [sx, sy], direction: [dx, dy], offset, end } of route.parts[0].segment.spans) {
    const run = clamp(((x - sx) * dx + (y - sy) * dy) / (dx ** 2 + dy ** 2), 0, end - offset);
    const distance = (x - sx - run * dx) ** 2 + (y - sy - run * dy) ** 2;
    if (distance < squared) {
      squared = distance;
      station = offset + run;
    }
  }
  return { station, distance: Math.sqrt(squared) };
}

function archivedEsAxis(origin) {
  const project = createWgs84EnuProjector(origin);
  const ways = new Map(archivedTopology.ways.map(way => [way.id, way]));
  // The last OSM way belongs to the common WS/ES connector.
  const centerline_m = archivedTopology.paths.southboundEastApproach.slice(0, -1)
    .flatMap((id, index) => ways.get(id).centerline.slice(index ? 1 : 0))
    .map(([lon, lat]) => [...project({ lon, lat }).slice(0, 2), 0]);
  const id = "archived-es-axis";
  return compileRoutes({ lanes: [{ id, centerline_m, successors: [] }], movements: [] })([id]);
}

function crossSection(axis, positions) {
  const [left, right] = positions;
  const center = midpoint(left, right);
  const { station, distance } = nearestXY(axis, center);
  requireValid(distance < 1e-4, "ES ramp anchor does not match the archived centerline");
  return { station, center, direction: unit(left[1] - right[1], right[0] - left[0]) };
}

function displacement(first, second) {
  function directed(from, to) {
    const steps = Math.ceil(from.length / DISPLACEMENT_SAMPLE_M);
    let maximum = 0;
    for (let index = 0; index <= steps; index++) {
      maximum = Math.max(maximum, nearestXY(to, point(from, index * from.length / steps)).distance);
    }
    return maximum;
  }
  return Math.max(directed(first, second), directed(second, first));
}

function overlapCounts(buildRoute, ids, recordRanges = false) {
  const routes = ids.map(id => buildRoute([id]));
  const largest = corridorVehicleFootprint("articulated_vehicle");
  const padded = routes.map(route => sweptAnkengFootprints(route, largest));
  // The shared swept helper adds 0.125 m on each side. Undo only its
  // test padding to measure the occupied, nominal articulated envelopes.
  const physicalShape = { length_m: largest.length_m - 2 * SCREEN_PADDING_M, width_m: largest.width_m - 2 * SCREEN_PADDING_M };
  const physical = routes.map(route => sweptAnkengFootprints(route, physicalShape));
  let physical_span_pairs = 0;
  let padded_span_pairs = 0;
  const ranges = [[Infinity, -Infinity], [Infinity, -Infinity]];
  for (const [left, leftBox] of padded[0].entries()) {
    for (const [right, rightBox] of padded[1].entries()) {
      if (!footprintsOverlap(leftBox, rightBox)) continue;
      padded_span_pairs++;
      if (footprintsOverlap(physical[0][left], physical[1][right])) physical_span_pairs++;
      if (!recordRanges) continue;
      for (const [lane, index] of [left, right].entries()) {
        const { offset, end } = routes[lane].parts[0].segment.spans[index];
        ranges[lane][0] = Math.min(ranges[lane][0], offset);
        ranges[lane][1] = Math.max(ranges[lane][1], end);
      }
    }
  }
  return { lane_ids: ids, physical_span_pairs, padded_span_pairs,
    ...(recordRanges ? { padded_witness_station_bounds_m: padded_span_pairs ? ranges : [] } : {}) };
}

/** Regularize the two modeled ES lanes while preserving their archived anchors and terminal alignment. */
export function alignAnkengEsRamp(map, detectorBindings) {
  const lanes = ES_LANES.map(id => map.lanes.find(lane => lane.id === id));
  const bindings = detectorBindings.find(row => row.id === "ramp-es")?.lanes ?? [];
  const detectors = ES_LANES.map(id => bindings.find(binding => binding.lane_id === id));
  requireValid(lanes.every(lane => lane?.width_m === 3.5) && detectors.every(Boolean), "Expected the two registered Ankeng ES lanes");
  const original = compileRoutes(map);
  const routes = ES_LANES.map(id => original([id]));
  const starts = lanes.map(lane => lane.centerline_m[0]);
  const gates = detectors.map(({ line_m: [a, b] }) => midpoint(a, b));
  const ends = lanes.map(lane => lane.centerline_m.at(-1));
  const axis = archivedEsAxis(map.coordinate_frame.origin);
  const anchors = [starts, gates, ends].map(positions => crossSection(axis, positions));
  const [start, gate, end] = anchors.map(anchor => anchor.station);
  requireValid(end - start > TERMINAL_BLEND_M[0] && gate - start > ANCHOR_BLEND_M && end > gate + ANCHOR_BLEND_M,
    "Expected distinct ES terminal and detector anchors");
  requireValid(detectors.every(({ direction_xy }) => direction_xy.every((value, axis) =>
    Math.abs(value - anchors[1].direction[axis]) < EPS)), "Expected parallel directed ES crossing lines");

  function closestAnchor(station) {
    return anchors.reduce((nearest, anchor) =>
      Math.abs(nearest.station - station) <= Math.abs(anchor.station - station) ? nearest : anchor);
  }
  const tangentWeight = distance => smooth((ANCHOR_BLEND_M - Math.abs(distance)) / (ANCHOR_BLEND_M - ANCHOR_STRAIGHT_M));
  function center(station) {
    const anchor = closestAnchor(station);
    const delta = station - anchor.station;
    const weight = smooth(Math.abs(delta) / HALF_WINDOW_M);
    const anchorBlend = tangentWeight(delta);
    const base = point(axis, station);
    const positions = [-1, -0.5, 0, 0.5, 1].map(offset => point(axis, clamp(station + HALF_WINDOW_M * offset, 0, axis.length)));
    const weights = [1, 2, 3, 2, 1];
    return base.slice(0, 2).map((value, index) => {
      const average = positions.reduce((sum, row, indexAt) => sum + weights[indexAt] * row[index], 0) / 9;
      const fitted = value + weight * (average - value);
      return fitted + anchorBlend * (anchor.center[index] + delta * anchor.direction[index] - fitted);
    });
  }
  const [fadeStart, fadeEnd] = TERMINAL_BLEND_M;
  const terminalKnots = routes.flatMap(route => route.parts[0].segment.spans.map(span => end - route.length + span.offset))
    .filter(station => station > end - fadeEnd && station < end);
  const protectedStations = [...new Set([end - fadeStart, end - fadeEnd, ...terminalKnots, ...anchors.flatMap(({ station }) =>
    [station - ANCHOR_STRAIGHT_M, station, station + ANCHOR_STRAIGHT_M]).filter(station => station >= start && station <= end)])];
  const regular = Array.from({ length: Math.floor((end - start) / GRID_M) }, (_, index) => start + (index + 1) * GRID_M)
    .filter(station => protectedStations.every(value => Math.abs(value - station) > EPS));
  const grid = [...protectedStations, ...regular].sort((a, b) => a - b);
  const frames = grid.map(station => {
    const [x, y] = center(station);
    const before = center(Math.max(start, station - TANGENT_SAMPLE_M));
    const after = center(Math.min(end, station + TANGENT_SAMPLE_M));
    const heading = unit(after[0] - before[0], after[1] - before[1]);
    const anchor = closestAnchor(station);
    const anchorBlend = tangentWeight(station - anchor.station);
    const [dx, dy] = unit(...heading.map((value, i) => value + anchorBlend * (anchor.direction[i] - value)));
    return { station, x, y, dx, dy };
  });
  const aligned = lanes.map((lane, index) => ({ ...lane, centerline_m: frames.map(({ station, x, y, dx, dy }) => {
    if (station === start) return starts[index];
    if (station === gate) return gates[index];
    if (station === end) return ends[index];
    const offset = (0.5 - index) * lane.width_m;
    const shared = [x - dy * offset, y + dx * offset, ends[index][2]];
    const distance = end - station;
    const blend = smooth((fadeStart - distance) / (fadeStart - fadeEnd));
    if (blend === 0) return shared;
    const raw = point(routes[index], routes[index].length - distance);
    return blend === 1 ? raw : shared.map((value, axis) => value + blend * (raw[axis] - value));
  }) }));
  const byId = new Map(aligned.map(lane => [lane.id, lane]));
  const adjustedMap = { ...map, lanes: map.lanes.map(lane => byId.get(lane.id) ?? lane) };
  const buildRoute = compileRoutes(adjustedMap);
  const sampled = routes.map((route, index) => displacement(route, buildRoute([ES_LANES[index]])));
  const max_sampled_displacement_m = Math.max(...sampled);
  // Every point is within half a sample interval of a checked point, and
  // distance to the other polyline is 1-Lipschitz.
  const max_certified_displacement_m = max_sampled_displacement_m + DISPLACEMENT_SAMPLE_M / 2;
  requireValid(max_certified_displacement_m <= MAX_DISPLACEMENT_M, "ES alignment exceeded its planar displacement bound");
  const es_pair = overlapCounts(buildRoute, ES_LANES, true);
  const neighbor_pairs = NEIGHBORS.map(ids => overlapCounts(buildRoute, ids));
  requireValid([es_pair, ...neighbor_pairs].every(row => row.physical_span_pairs === 0), "ES alignment leaves a physical swept overlap");
  return { map: adjustedMap, diagnostics: {
    source: "Shared centerline derived from the archived ES OSM ways",
    half_window_m: HALF_WINDOW_M, grid_m: GRID_M, tangent_sample_m: TANGENT_SAMPLE_M,
    terminal_blend_upstream_m: [...TERMINAL_BLEND_M], padding_m: SCREEN_PADDING_M,
    max_sampled_displacement_m, max_certified_displacement_m,
    original_es_pair: overlapCounts(original, ES_LANES), es_pair, neighbor_pairs,
  } };
}
