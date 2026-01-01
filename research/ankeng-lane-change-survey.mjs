import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { createAnkengHeavyModel } from "./ankeng-heavy-model.mjs";
import { findDestinationRoute } from "./corridor-destinations.mjs";
import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { buildVdBoundaryDemand } from "./vd-boundary-demand.mjs";

const fixtures = new URL("./fixtures/", import.meta.url);
const mapSource = "ankeng-vd/field-map-source/";
const recording = "ankeng-vd-holdout-20250421";
const EPS = 1e-6;
const SAMPLE_M = 5;
const HALF_CHORD_M = SAMPLE_M / 2;
const candidates = {
  downstream: { stem: "after-drop", stations: [110, 280] },
  upstream: { stem: "before", stations: [50, 220] },
};

const text = path => readFile(new URL(path, fixtures), "utf8");
const dot = ([x, y], [u, v]) => x * u + y * v;
const cross = ([x, y], [u, v]) => x * v - y * u;
const difference = (a, b) => a.map((value, axis) => value - b[axis]);
const position = (route, station) => poseAt(route, station, 0).position_m;
const spansOf = route => route.parts[0].segment.spans;
const degrees = angle => angle * 180 / Math.PI;
const round = number => Number(number.toFixed(6));
const rounded = numbers => numbers.map(round);

function direction(route, station) {
  const before = position(route, Math.max(0, station - HALF_CHORD_M));
  const after = position(route, Math.min(route.length, station + HALF_CHORD_M));
  const [x, y] = difference(after, before);
  const length = Math.hypot(x, y);
  return [x / length, y / length];
}

function matchStation(source, target, sourceStation, side) {
  const from = position(source, sourceStation);
  const forward = direction(source, sourceStation);
  const matches = [];
  for (const { start, direction: segmentDirection, offset, end } of spansOf(target)) {
    const denominator = dot(segmentDirection, forward);
    if (Math.abs(denominator) < EPS) continue;
    const advance = dot(difference(from, start), forward) / denominator;
    if (advance < -EPS || advance > end - offset + EPS) continue;
    const station = offset + Math.max(0, Math.min(end - offset, advance));
    const to = position(target, station);
    const width = side * cross(forward, difference(to, from));
    if (width > 0 && width < 10) matches.push({ station, to, width });
  }
  // Neighboring spans can describe the same intersection at a target vertex.
  const unique = matches.sort((a, b) => a.station - b.station)
    .filter((match, i, rows) => !i || match.station - rows[i - 1].station > EPS);
  requireValid(unique.length === 1, `Expected a unique adjacent station projection at ${sourceStation.toFixed(3)} m`);
  const [{ station: targetStation, to, width }] = unique;
  const targetDirection = direction(target, targetStation);
  const sourceSpan = poseAt(source, sourceStation, 1).velocity_mps;
  const targetSpan = poseAt(target, targetStation, 1).velocity_mps;
  return {
    sourceStation, targetStation, from, to, width,
    chordYaw: degrees(Math.abs(Math.atan2(cross(forward, targetDirection), dot(forward, targetDirection)))),
    spanYaw: degrees(Math.abs(Math.atan2(cross(sourceSpan, targetSpan), dot(sourceSpan, targetSpan)))),
  };
}

function nearestStation(route, point) {
  let best = { distance: Infinity };
  for (const { start, direction: forward, offset, end } of spansOf(route)) {
    const delta = difference(point, start);
    const run = Math.max(0, Math.min(end - offset, dot(delta, forward) / dot(forward, forward)));
    const distance = Math.hypot(delta[0] - run * forward[0], delta[1] - run * forward[1]);
    if (distance < best.distance) best = { station: offset + run, distance };
  }
  return best.station;
}

function controlsWithin(map, bindings, parts) {
  const detector_intersections = [];
  const merge_guard_intersections = [];
  for (const { lane, route, stations: [start, end] } of parts) {
    for (const binding of bindings) {
      for (const { lane_id, id: fieldLane, line_m: [first, last] } of binding.lanes) {
        if (lane_id !== lane) continue;
        const midpoint = first.map((value, axis) => (value + last[axis]) / 2);
        const station = nearestStation(route, midpoint);
        if (station >= start && station <= end) detector_intersections.push({ detector_id: binding.id, detector_lane_id: fieldLane });
      }
    }
    for (const zone of map.merge_zones) {
      if ((zone.approach_lane_ids.includes(lane) && end > route.length - zone.hold_distance_m) ||
          (zone.target_lane_id === lane && start < (zone.outlet_clearance_m ?? MERGE_OUTLET_CLEARANCE_M))) {
        merge_guard_intersections.push({ lane_id: lane, target_lane_id: zone.target_lane_id });
      }
    }
  }
  return { detector_intersections, merge_guard_intersections };
}

export function probeAnkengLaneChangeZone(map, detectorBindings, placement, options = {}) {
  requireValid(placement === "upstream" || placement === "downstream", "Expected an upstream or downstream Ankeng geometry probe");
  const { stem, stations: defaultStations } = candidates[placement];
  const { fromIndex = 2, toIndex = 1, stations: bounds = defaultStations } = options;
  requireValid([fromIndex, toIndex].every(index => Number.isSafeInteger(index) && index >= 0) &&
    Math.abs(fromIndex - toIndex) === 1, "Expected adjacent Ankeng lane indices");
  requireValid(Array.isArray(bounds) && bounds.length === 2 && bounds.every(Number.isFinite) &&
    bounds[0] >= 0 && bounds[0] < bounds[1], "Expected an increasing Ankeng source station interval");
  const [start, end] = bounds;
  const stations = [start, end];
  const [fromLane, toLane] = [fromIndex, toIndex].map(index => `ankeng-${stem}-${index}`);
  requireValid([fromLane, toLane].every(id => map.lanes.some(lane => lane.id === id)), "Missing Ankeng lane for station survey");
  const buildRoute = compileRoutes(map);
  const from = buildRoute([fromLane]);
  const to = buildRoute([toLane]);
  requireValid(end <= from.length, `Ankeng source survey extends beyond ${fromLane}`);
  const grid = Array.from({ length: Math.ceil((end - start) / SAMPLE_M) - 1 }, (_, index) => start + SAMPLE_M * (index + 1));
  const knots = spansOf(from).map(span => span.offset).filter(station => station > start + EPS && station < end - EPS);
  const sourceStations = [start, ...[...grid, ...knots].sort((a, b) => a - b)
    .filter((station, i, rows) => !i || station - rows[i - 1] > EPS), end];
  const side = Math.sign(fromIndex - toIndex);
  const matches = sourceStations.map(station => matchStation(from, to, station, side));
  const first = matches[0];
  const last = matches.at(-1);
  const targetStations = [first.targetStation, last.targetStation];
  const pairs = matches.map(row => [row.sourceStation, row.targetStation]);
  const defaults = fromIndex === 2 && toIndex === 1 && start === defaultStations[0] && end === defaultStations[1];
  const suffix = defaults ? "" : `-${fromIndex}-${toIndex}-${start}-${end}`;
  const zone = { id: `ankeng-${stem}-station-survey${suffix}`, source_lane_id: fromLane, target_lane_id: toLane,
    source_s_m: stations, target_s_m: targetStations, station_pairs_m: pairs,
    allowed_types: ["car"], source: "hypothetical marking; geometry only" };
  const otherPaths = [
    ...map.lanes.filter(lane => lane.id !== fromLane && lane.id !== toLane).map(lane => ({ id: lane.id, points: lane.centerline_m })),
    ...map.movements.map(movement => ({ id: movement.id, points: movement.path_m })),
    ...map.stop_lines.map(line => ({ id: line.id, points: line.line_m })),
    ...(map.crosswalks ?? []).map(crossing => ({ id: crossing.id, points: crossing.path_m })),
  ];
  let compiler;
  try {
    const { width, minRatio, maxRatio } = compileLaneChangeGeometry(zone, buildRoute, otherPaths);
    compiler = { passed: true, checked_other_paths: otherPaths.length, max_width_m: round(width), station_ratio: rounded([minRatio, maxRatio]) };
  } catch (error) {
    compiler = { passed: false, blocker: error.message };
  }
  const diagnostics = {
    source: { lane_id: fromLane, s_m: stations, endpoints_enu_m: [rounded(first.from), rounded(last.from)] },
    target: { lane_id: toLane, s_m: targetStations, endpoints_enu_m: [rounded(first.to), rounded(last.to)] },
    lengths_m: rounded([end - start, last.targetStation - first.targetStation]),
    pair_count: pairs.length,
    width_m: rounded([Math.min(...matches.map(row => row.width)), Math.max(...matches.map(row => row.width))]),
    max_5m_chord_yaw_difference_deg: round(Math.max(...matches.map(row => row.chordYaw))),
    max_span_yaw_difference_deg: round(Math.max(...matches.map(row => row.spanYaw))),
    max_entry_relative_station_drift_m: round(Math.max(...matches.map(row =>
      Math.abs((row.targetStation - first.targetStation) - (row.sourceStation - start))))),
    ...controlsWithin(map, detectorBindings, [{ lane: fromLane, route: from, stations },
      { lane: toLane, route: to, stations: targetStations }]),
    compiler,
  };
  return { zone, diagnostics };
}

async function survey(placement, showPairs) {
  const directory = fileURLToPath(new URL(`${recording}/`, fixtures));
  const [source, rawMarkers, { inventory, field }, topology] = await Promise.all([
    text(mapSource + "corridor.json"),
    text(mapSource + "mileage-markers.csv"),
    loadFreewayVdStudy(join(directory, "study.json"), join(directory, "VD.xml"), directory),
    text(mapSource + "osm-topology.json"),
  ]);
  const model = createAnkengModel(JSON.parse(source), parseAnkengMileMarkers(rawMarkers),
    inventory, JSON.parse(topology), { includeRamps: true });
  const { map } = createAnkengHeavyModel(model);
  const { zone, diagnostics } = probeAnkengLaneChangeZone(map, model.detectorBindings, placement);
  const { source_lane_id: fromLane, target_lane_id: toLane, station_pairs_m: pairs } = zone;
  const { compiler, ...geometry } = diagnostics;
  const buildRoute = compileRoutes(map);
  const downstream = model.detectorBindings.find(row => row.id === "downstream");
  const outlet = { id: "ankeng-southbound-exit", lane_ids: downstream.lanes.map(lane => lane.lane_id) };
  const network = createLaneNetwork({ ...map, destination_groups: [outlet] });
  const group = { id: outlet.id, lanes: outlet.lane_ids };
  const { arrivals, coverage } = buildVdBoundaryDemand(field, model.routes, { step_ns: 100_000_000 });
  const fixedDestinations = new Map();
  const reachesSource = new Map(model.routes.map(({ start_lane_id, end_lane_id }) =>
    [start_lane_id, network.findRoute(start_lane_id, end_lane_id, "car")?.includes(fromLane)]));
  const preferred = Object.fromEntries(outlet.lane_ids.map(lane => [lane, 0]));
  for (const { start_lane_id, end_lane_id } of arrivals) {
    preferred[end_lane_id]++;
    if (reachesSource.get(start_lane_id)) fixedDestinations.set(end_lane_id, (fixedDestinations.get(end_lane_id) ?? 0) + 1);
  }
  const detectorOffsets = Object.fromEntries(downstream.lanes.map(({ lane_id, line_m: [a, b] }) => {
    const route = buildRoute([lane_id]);
    const midpoint = a.map((value, i) => (value + b[i]) / 2);
    return [lane_id, round(route.length - nearestStation(route, midpoint))];
  }));
  const observed = Object.fromEntries(outlet.lane_ids.map(lane => [lane, 0]));
  let completeOutletMinutes = 0;
  for (const bin of field.bins) {
    const station = bin.detectors.find(detector => detector.id === downstream.id);
    const readings = new Map(station?.lanes.map(lane => [lane.id, lane]));
    const volumes = downstream.lanes.map(({ id }) => readings.get(id));
    if (!volumes.every(row => row?.status === "observed" && Number.isSafeInteger(row.volume))) continue;
    completeOutletMinutes++;
    for (const [i, lane] of downstream.lanes.entries()) observed[lane.lane_id] += volumes[i].volume;
  }
  return {
    study: "Ankeng lane-change geometry candidate",
    marking_permission: "unverified",
    inventory: `${recording}/VD.xml`,
    alignment: "Corrected Ankeng heavy-model geometry",
    ...geometry,
    fixed_destinations: [...fixedDestinations].map(([id, requests]) => ({ lane_id: id, requests_passing_source_lane: requests,
      reachable_from_target: Boolean(network.findRoute(toLane, id, "car")),
      outlet_in_same_group_from_target: findDestinationRoute(network, toLane, id, group, "car",
        { excludedLanes: new Set([fromLane]) }, route => route.at(-1)) })),
    destination_group: { ...outlet, detector_to_exit_m: detectorOffsets },
    recorded_demand: { minutes: field.minutes, complete_input_minutes: field.minutes - coverage.missing_minutes.length,
      requests: arrivals.length, preferred_by_terminal_lane: preferred },
    downstream_observation: { complete_minutes: completeOutletMinutes, crossings_by_modeled_terminal_lane: observed },
    compiler,
    ...(showPairs ? { station_pairs_m: pairs } : {}),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { upstream: { type: "boolean" }, pairs: { type: "boolean" }, help: { type: "boolean" } } });
    if (values.help) {
      console.log("Usage: node research/ankeng-lane-change-survey.mjs [--upstream] [--pairs]\nRead-only geometry check. Field lane markings are unverified.");
    } else {
      const report = await survey(values.upstream ? "upstream" : "downstream", values.pairs);
      console.log(JSON.stringify(report, null, 2));
      if (!report.compiler.passed) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
