import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { polylineLength, project } from "../cosim/geometry.mjs";
import { createBoundaryScenario } from "../cosim/core-scenario.mjs";
import { loadAmitReplay } from "./amit-replay.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";

const APPROACHES = {
  A: { in: [1275651455, "forward"], out: [1275651455, "backward"] },
  B: { in: [585342608, "forward"], out: [1383215138, "forward"] },
  C: { in: [1286204067, "backward"], out: [1286204067, "forward"] },
  D: { in: [27007266, "forward"], out: [1383215139, "forward"] },
};

const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const difference = (a, b) => [a[0] - b[0], a[1] - b[1]];
const meanPoint = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const distance = (a, b) => Math.hypot(...difference(a, b));

function onWay(id, [way, direction]) {
  const parts = id.split(":");
  return parts[0] === "osm" && Number(parts[1]) === way && parts[4] === direction;
}

function lineFrame([first, second]) {
  const delta = difference(second, first);
  const span = Math.hypot(...delta);
  requireValid(span > 0, "A05 marking line has zero length");
  const axis = delta.map(value => value / span);
  const normal = [-axis[1], axis[0]];
  return { first, span, axis, normal };
}

function intersect(lane, frame) {
  const { first, axis, normal, span } = frame;
  let previous = lane.centerline_m[0];
  let a = dot(difference(previous, first), normal);
  for (const point of lane.centerline_m.slice(1)) {
    const b = dot(difference(point, first), normal);
    if (a !== b && a * b <= 0) {
      const fraction = a / (a - b);
      const xy = previous.slice(0, 2).map((value, i) => value + fraction * (point[i] - value));
      const along = dot(difference(xy, first), axis);
      if (along >= -10 && along <= span + 10) {
        return { lane_id: lane.id, point_enu_m: xy, along_m: along,
          half_width_m: lane.width_m / 2, outside_marking_m: Math.max(0, -along, along - span) };
      }
    }
    previous = point;
    a = b;
  }
  return null;
}

function probe(lanes, markings, way, distances) {
  const basis = lineFrame(markings);
  const travel = distances.direction;
  return distances.offsets.map(offset => {
    const first = basis.first.map((value, i) => value + offset * travel * basis.normal[i]);
    const frame = { ...basis, first };
    const rows = lanes.filter(lane => onWay(lane.id, way)).map(lane => intersect(lane, frame)).filter(Boolean);
    return { offset_from_marking_m: offset, line_enu_m: [first, first.map((value, i) => value + frame.span * frame.axis[i])],
      lane_centers_within_marking: rows.filter(row => row.outside_marking_m < 1e-7).length, lanes: rows };
  });
}

function nearbyStops(stopLines, field, way) {
  const { normal, first } = lineFrame(field);
  const middle = meanPoint(field);
  return stopLines.filter(stop => onWay(stop.lane_id, way)).map(stop => ({
    lane_id: stop.lane_id, stop_id: stop.id, center: meanPoint(stop.line_m),
  })).map(row => ({ ...row, center_distance_m: distance(row.center, middle),
    longitudinal_offset_m: dot(difference(row.center, first), normal) }))
    .filter(row => row.center_distance_m <= 30)
    .sort((a, b) => a.center_distance_m - b.center_distance_m);
}

function evaluate({ lanes, stop_lines: stops }, registrations) {
  return Object.fromEntries(Object.entries(registrations).map(([clip, { landmarks }]) => {
    const junction = ["A", "B", "C", "D"].map(id => meanPoint(landmarks[`stopline:${id}`].enu_m))
      .reduce((a, b) => a.map((value, i) => value + b[i] / 4), [0, 0]);
    const legs = Object.fromEntries(Object.entries(APPROACHES).map(([id, ways]) => {
      const mark = key => landmarks[`${key}line:${id}`].enu_m;
      const field = mark("stop");
      const basis = lineFrame(field);
      const direction = -Math.sign(dot(difference(junction, basis.first), basis.normal));
      const mid = meanPoint(field);
      requireValid(direction !== 0, "A05 junction cannot lie on a stop line");
      const signed = nearbyStops(stops, field, ways.in).map(row => ({ ...row, upstream_offset_m: row.longitudinal_offset_m * direction }));
      const exit = mark("exit");
      const exitBasis = lineFrame(exit);
      const exitDirection = -Math.sign(dot(difference(junction, exitBasis.first), exitBasis.normal));
      return [id, { stop_enu_m: mid, generated_stops: signed,
        entry: probe(lanes, field, ways.in, { direction, offsets: [0, 12, 20] }),
        exit: probe(lanes, exit, ways.out, { direction: exitDirection, offsets: [0, 12, 20] }) }];
    }));
    const zebra = landmarks["crosswalk:C"].enu_m;
    const midpoint = meanPoint(zebra.map(meanPoint));
    return [clip, { legs, crosswalk_c_center_enu_m: midpoint }];
  }));
}

const BOUNDARY_OFFSET_M = 12;
const AMBIGUITY_M = 0.85;
const MAX_LOCAL_ROUTE_M = 150;

function crossingGate(id, row) {
  const gate = row.find(item => item.offset_from_marking_m === BOUNDARY_OFFSET_M);
  const { span, normal } = lineFrame(gate.line_enu_m);
  return { id, span, candidates: gate.lanes, direction_xy: normal,
    line_m: gate.line_enu_m.map(point => [...point, 0]) };
}

function routeLength(route, entry, exit, lanes, connectors) {
  const laneLength = route.reduce((sum, id, i) => sum + polylineLength(lanes.get(id)) +
    (i ? connectors.get(`${route[i - 1]}>${id}`) ?? 0 : 0), 0);
  const start = project(lanes.get(route[0]), entry);
  const end = project(lanes.get(route.at(-1)), exit);
  return laneLength - start.s - (polylineLength(lanes.get(route.at(-1))) - end.s);
}

async function countTracks(directory, clip, alignment, registration, map) {
  const network = createLaneNetwork(map);
  const lanesById = new Map(map.lanes.map(lane => [lane.id, lane.centerline_m]));
  const connectors = new Map(map.movements.map(row =>
    [`${row.incoming_lane_id}>${row.outgoing_lane_id}`, polylineLength(row.path_m)]));
  const replay = await loadAmitReplay(join(directory, clip), { release: "4.3" });
  const gates = Object.entries(alignment.legs).flatMap(([leg, { stop_enu_m, entry, exit }]) =>
    [["entry", entry], ["exit", exit]].map(([role, rows]) => {
      const gate = crossingGate(`${role}:${leg}`, rows);
      const outward = difference(meanPoint(gate.line_m), stop_enu_m);
      const direction = Math.sign(dot(outward, gate.direction_xy)) * (role === "entry" ? -1 : 1);
      gate.direction_xy = gate.direction_xy.map(value => value * direction);
      return gate;
    }));
  const byGate = new Map(gates.map(gate => [gate.id, gate]));
  const labels = new Map();
  const observer = createDirectedLineObserver(gates, {
    captureLineFraction: true,
    include(agent) {
      const { id, type, source_entry_label: entry, source_exit_label: exit } = agent;
      if (!["car", "motorcycle"].includes(type) || !/^[A-D]I$/.test(entry) || !/^[A-D]O$/.test(exit)) return false;
      labels.set(id, { entry: entry[0], exit: exit[0] });
      return true;
    },
    front({ source_front_xy_m: [x, y] }) {
      return registration.axes_to_enu.map(([a, b], i) => registration.origin_enu_m[i] + a * x - b * y);
    },
  });
  for await (const frame of replay.frames()) observer.observe({ ...frame, time_ns: frame.tick * replay.manifest.step_ns });
  const trajectories = new Map();
  for (const pass of observer.result()) {
    const [role, leg] = pass.line_id.split(":");
    if (leg !== labels.get(pass.agent_id)[role]) continue;
    const gate = byGate.get(pass.line_id);
    const along_m = pass.line_fraction * gate.span;
    const lanes = gate.candidates.map(row => ({ ...row, offset_m: Math.abs(row.along_m - along_m) }))
      .sort((a, b) => a.offset_m - b.offset_m);
    const [closest, other] = lanes;
    const issue = !closest || closest.offset_m > closest.half_width_m ? "outside_lane" :
      other && other.offset_m - closest.offset_m <= 2 * AMBIGUITY_M ? "ambiguous_lane" : null;
    const point_enu_m = gate.line_m[0].slice(0, 2).map((value, i) => value + pass.line_fraction * (gate.line_m[1][i] - value));
    if (!trajectories.has(pass.agent_id)) trajectories.set(pass.agent_id, { agent_id: pass.agent_id, type: pass.type,
      entry_leg: labels.get(pass.agent_id).entry, exit_leg: labels.get(pass.agent_id).exit });
    trajectories.get(pass.agent_id)[role] = { ...pass, along_m, point_enu_m, issue,
      proposed_lane_id: issue === null ? closest.lane_id : null, nearest_center_m: closest?.offset_m ?? null };
  }
  const trips = Array.from(trajectories.values());
  const summary = { labeled_tracks: labels.size, entry_passages: 0, exit_passages: 0, both_passages: 0,
    both_unique_lanes: 0, connected_routes: 0, too_long_for_local_crossing: 0, local_routes: 0 };
  const legPassages = {};
  const byRole = { entry: ["entry_passages", "entry_leg"], exit: ["exit_passages", "exit_leg"] };
  for (const trip of trips) {
    for (const [role, [count, legKey]] of Object.entries(byRole)) {
      if (!trip[role]) continue;
      summary[count]++;
      const leg = trip[legKey];
      const status = trip[role].issue ?? "unique_lane";
      legPassages[leg] ??= { entry: {}, exit: {} };
      const tally = legPassages[leg][role];
      tally[status] = (tally[status] ?? 0) + 1;
    }
    if (!trip.entry || !trip.exit) continue;
    summary.both_passages++;
    if (trip.entry.issue || trip.exit.issue) continue;
    summary.both_unique_lanes++;
    const route = network.findRoute(trip.entry.proposed_lane_id, trip.exit.proposed_lane_id, trip.type);
    if (route) {
      trip.osm_route_lane_ids = route;
      const length = routeLength(route, trip.entry.point_enu_m, trip.exit.point_enu_m, lanesById, connectors);
      trip.osm_route_length_m = length;
      summary.connected_routes++;
      if (length > MAX_LOCAL_ROUTE_M) summary.too_long_for_local_crossing++;
      else if (length > 0) summary.local_routes++;
    }
  }
  return { boundary_offset_m: BOUNDARY_OFFSET_M, reference_position_tolerance_m: AMBIGUITY_M,
    max_local_route_m: MAX_LOCAL_ROUTE_M, clock: replay.profile, summary, leg_passages: legPassages,
    tracks: trips, signal_intervals: replay.signalIntervals };
}

if (import.meta.main) {
  const [, , registration, directory, clip] = process.argv;
  requireValid(registration && (!clip || directory), "Usage: node engine-field-a05-osm-alignment.mjs REGISTRATION.json [AMIT_DIRECTORY [CLIP]]");
  const data = JSON.parse(await readFile(registration, "utf8"));
  const { scenario, origin } = await createBoundaryScenario();
  requireValid(origin.lat === data.enu_origin.lat && origin.lon === data.enu_origin.lon &&
    origin.elevation_m === data.enu_origin.elevation_m, "A05 map and field origins differ");
  const recordings = evaluate(scenario.map, data.recordings);
  const centers = Object.values(recordings).map(row => row.crosswalk_c_center_enu_m);
  const crosswalk_c_center_max_delta_m = Math.max(...centers.flatMap(a => centers.map(b => distance(a, b))));
  if (directory) {
    requireValid(!clip || Object.hasOwn(recordings, clip), "Unknown A05 clip");
    for (const id of clip ? [clip] : Object.keys(recordings)) {
      recordings[id].boundary_observations = await countTracks(directory, id, recordings[id], data.recordings[id], scenario.map);
    }
  }
  console.log(JSON.stringify({ origin, crosswalk_c_center_max_delta_m, recordings }, null, 2));
}
