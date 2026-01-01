import { createHash } from "node:crypto";

import { buildPedestrianDemand, observeRecordedPedestrians, pedestrianScenario } from "./amit-pedestrian-study.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { LEADER_BRAKING } from "./corridor-leader-braking.mjs";
import { ADAPTIVE_QUEUED_ENTRY, CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { createCrosswalkEncounterObserver, crosswalkRectangle } from "./crosswalk-encounter-observer.mjs";
import { compareCrosswalkTiming, compareCrosswalkVehicleEntryAlignment, compareCrosswalkVehicleTraversal } from "./crosswalk-timing-attribution.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { createParallelRiderObserver } from "./parallel-rider-observer.mjs";
import { footprint, footprintsOverlap, sweptConflictWindow, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { ReplayWorld } from "./replay.mjs";
import { sampleRiderChannels } from "./rider-channel-choice.mjs";
import { isVector, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const GATE_M = 4;
const RUN_IN_M = 6;
const EXIT_M = 10;
const MIN_SPEED_MPS = 1.2;
const MAX_SPEED_MPS = 13.9;
const BODY_BUFFER_M = 0.15;
const RIGHT_TURN = "DI>CO";
const RIGHT_ENTRY = "right-turn:in";
const RIGHT_MOVEMENT = "right-turn:cross";
const RIGHT_APPROACH_S_M = 7;
const RIGHT_TURN_LATERAL_SAMPLES_M = [-5, -3, -1, 1];
const SPLIT_NOMINAL_LANE = 1;
const OUTER_NOMINAL_LANE = 3;
const OUTER_RIDER_MOVEMENT = "motor-3-rider:cross";
const CHANNEL_GAP_M = 0.15;
const CHANNEL_EDGE_M = 0.05;
const directions = new Map([["CI>AO", -1], ["AI>CO", 1], ["BI>CO", 1], ["CI>DO", -1]]);
const kinds = ["car", "motorcycle"];
const TURN_FOOTPRINT_RADIUS_M = Math.max(...kinds.map(type => {
  const { length_m, width_m } = corridorVehicleFootprint(type);
  return Math.hypot(length_m, width_m) / 2;
})) + BODY_BUFFER_M;
const sourceMovement = agent => `${agent.source_entry_label}>${agent.source_exit_label}`;

function localCrosswalk(geometry) {
  const [a, b] = geometry.crosswalk_path_m;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const x = (b[0] - a[0]) / length, y = (b[1] - a[1]) / length;
  return { length, lateral: [-y, x], world: (s, u) => [a[0] + s * x - u * y, a[1] + s * y + u * x, a[2]],
    local: ([px, py]) => [(px - a[0]) * x + (py - a[1]) * y, -(px - a[0]) * y + (py - a[1]) * x] };
}

function validateStations(stations, length) {
  requireValid(Array.isArray(stations) && stations.length === 4 && stations.every((s, i) =>
    Number.isFinite(s) && s > (stations[i - 1] ?? 0) && s < length), "Expected four ordered C-crosswalk vehicle lane stations");
}

function laneOf(station, sign, stations) {
  const first = sign === -1 ? 0 : 2, second = first + 1;
  const index = station < (stations[first] + stations[second]) / 2 ? first : second;
  return Math.abs(station - stations[index]) <= 1.55 ? index : null;
}

async function replayObservations(recording, callback) {
  const world = new ReplayWorld();
  try {
    callback(await world.reset(recording));
    let frame;
    do {
      frame = await world.step();
      callback(frame.observation);
    } while (!frame.done);
  } finally {
    await world.close();
  }
}

export async function readVehicleDemand(recording, geometry, stations) {
  const { length, world, lateral } = localCrosswalk(geometry);
  validateStations(stations, length);
  const gates = [-1, 1].flatMap(sign => [-GATE_M, 0, GATE_M].map((s, index) => ({
    id: `${sign}:${index}`, line_m: [world(0, s * sign), world(length, s * sign)],
    direction_xy: lateral.map(value => value * sign),
  })));
  gates.push({ id: "right:entry", line_m: [world(length + RIGHT_APPROACH_S_M, -12), world(length + RIGHT_APPROACH_S_M, -4)],
    direction_xy: [-lateral[1], lateral[0]] },
  { id: "right:exit", line_m: [world(length - 4, GATE_M), world(length + 1, GATE_M)], direction_xy: lateral });
  const observer = createDirectedLineObserver(gates, {
    front: agent => [agent.source_front_xy_m[0], -agent.source_front_xy_m[1]],
    captureLineFraction: true,
  });
  const recent = new Map();
  const fragments = new Map();
  await replayObservations(recording, ({ tick, time_ns, agents }) => {
    const eligible = [];
    for (const agent of agents) {
      const movement = sourceMovement(agent);
      if (!agent.valid || !kinds.includes(agent.type) || (!directions.has(movement) && movement !== RIGHT_TURN)) continue;
      let track = recent.get(agent.id);
      if (track?.tick !== tick - 1 || track.movement !== movement) {
        track = { id: `${agent.id}:${tick}`, source_id: agent.id, movement };
        fragments.set(track.id, track);
        recent.set(agent.id, track);
      }
      track.tick = tick;
      eligible.push({ ...agent, id: track.id });
    }
    observer.observe({ tick, time_ns, agents: eligible });
  });
  const events = Map.groupBy(observer.result(), item => item.agent_id);
  const vehicles = [];
  const exclusions = { approach_with_unobserved_ordered_completion: 0, inconsistent_lane: 0,
    no_speed_or_usable_tick: 0, clamped_initial_speed: 0, repeated_completed_passage: 0 };
  const included = new Set();
  const { step_ns, duration_ticks } = recording.manifest;
  for (const [id, rows] of events) {
    const { source_id, movement } = fragments.get(id);
    const sign = directions.get(movement);
    const turn = movement === RIGHT_TURN;
    const gate = id => rows.find(row => row.line_id === id);
    const enter = gate(turn ? "right:entry" : `${sign}:0`);
    const exit = gate(turn ? "right:exit" : `${sign}:2`);
    const middle = turn ? null : gate(`${sign}:1`);
    if (!enter) continue;
    if (!exit || enter.time_ns >= exit.time_ns ||
      (!turn && (!middle || middle.time_ns <= enter.time_ns || middle.time_ns >= exit.time_ns))) {
      exclusions.approach_with_unobserved_ordered_completion++;
      continue;
    }
    const laneIndices = turn ? [3, 3, laneOf(length - 4 + exit.line_fraction * 5, 1, stations)] :
      [enter, middle, exit].map(event => laneOf(event.line_fraction * length, sign, stations));
    const [a, b, c] = laneIndices;
    if (a === null || a !== b || a !== c) {
      exclusions.inconsistent_lane++;
      continue;
    }
    const tick = Math.round(enter.time_ns / step_ns);
    if (tick < 1 || tick > duration_ticks || !Number.isFinite(enter.speed_mps)) {
      exclusions.no_speed_or_usable_tick++;
      continue;
    }
    if (included.has(source_id)) {
      exclusions.repeated_completed_passage++;
      continue;
    }
    included.add(source_id);
    const speed = Math.max(MIN_SPEED_MPS, Math.min(MAX_SPEED_MPS, enter.speed_mps));
    if (speed !== enter.speed_mps) exclusions.clamped_initial_speed++;
    vehicles.push({ source_id, movement, tick, type: enter.type, lane_index: a, speed_mps: speed,
      ...(!turn && { entry_station_m: enter.line_fraction * length }) });
  }
  vehicles.sort((a, b) => a.tick - b.tick || a.source_id.localeCompare(b.source_id));
  return { vehicles, exclusions };
}

export async function calibrateA05RightTurn(recording, geometry, stations) {
  const source = recording?.manifest?.source;
  requireValid(source?.recording_id === "A05-01", "Right-turn calibration requires A05-01");
  const { vehicles } = await readVehicleDemand(recording, geometry, stations);
  const ids = new Set(vehicles.filter(row => row.movement === RIGHT_TURN).map(row => row.source_id));
  const { length, local } = localCrosswalk(geometry);
  const previous = new Map();
  const samples = RIGHT_TURN_LATERAL_SAMPLES_M.map(lateral_m => ({ lateral_m, stations: new Map() }));
  await replayObservations(recording, ({ tick, agents }) => {
    for (const agent of agents) {
      const { id, position_m } = agent;
      if (!ids.has(id) || !agent.valid || !isVector(position_m)) continue;
      const [s, u] = local(position_m);
      const before = previous.get(id);
      previous.set(id, { tick, s, u });
      if (before?.tick !== tick - 1) continue;
      for (const { lateral_m, stations } of samples) {
        if (stations.has(id) || before.u >= lateral_m || u < lateral_m) continue;
        const fraction = (lateral_m - before.u) / (u - before.u);
        stations.set(id, before.s + fraction * (s - before.s) - length);
      }
    }
  });
  const complete = [...ids].filter(id => samples.every(sample => sample.stations.has(id)));
  requireValid(complete.length > 0, "Expected complete observed A05 right-turn paths");
  return { source, matched_vehicles: complete.length, points: samples.map(({ lateral_m, stations }) =>
    ({ lateral_m, station_from_curb_m: median(complete.map(id => stations.get(id))) })) };
}

function turnApproachProtection(map, yieldingId, priorityIds) {
  const buildRoute = compileRoutes(map);
  const routeFor = id => {
    const { incoming_lane_id, outgoing_lane_id } = map.movements.find(movement => movement.id === id);
    return buildRoute([incoming_lane_id, outgoing_lane_id]);
  };
  const bodies = kinds.map(corridorVehicleFootprint);
  const body = { length_m: Math.max(...bodies.map(shape => shape.length_m)), width_m: Math.max(...bodies.map(shape => shape.width_m)) };
  const turn = routeFor(yieldingId);
  const through = priorityIds.filter(id => id !== OUTER_RIDER_MOVEMENT).map(routeFor);
  const turnSweeps = sweptPlanarFootprints(turn, body, { padding_m: BODY_BUFFER_M });
  const throughSweeps = through.flatMap(route => sweptPlanarFootprints(route, body, {
    end_s_m: route.transitions[0].entry, padding_m: BODY_BUFFER_M,
  }));

  function routeSections(route, start, end) {
    return route.parts.flatMap(({ offset, segment }) => {
      const from = Math.max(0, start - offset);
      const until = Math.min(segment.length, end - offset);
      return until > from ? [{ ...segment.location, start_s_m: from, end_s_m: until }] : [];
    });
  }
  function sections(route, opposingSweeps, sweptEnd) {
    const [first, last] = sweptConflictWindow(route, body, opposingSweeps, { end_s_m: sweptEnd, padding_m: BODY_BUFFER_M });
    const gate = route.transitions[0].entry;
    // The geometric owner must acquire before its front can commit at the yield gate.
    const start = Math.max(0, Math.min(first, gate - body.length_m / 2 - BODY_BUFFER_M));
    const end = Math.min(route.length, Math.max(last, gate + BODY_BUFFER_M));
    return routeSections(route, start, end);
  }

  const conflicts = [{ id: "right-turn-approach-sweep", paths: [
    through.flatMap(route => sections(route, turnSweeps, route.transitions[0].entry)),
    sections(turn, throughSweeps, turn.length),
  ] }];
  if (priorityIds.includes(OUTER_RIDER_MOVEMENT)) {
    const rider = routeFor(OUTER_RIDER_MOVEMENT);
    const riderBody = corridorVehicleFootprint("motorcycle");
    const padding_m = CHANNEL_GAP_M / 3;
    const turnExit = turn.transitions[0].exit;
    // On the outlet the two routes are parallel and already separated by the lane clearance.
    const turning = sweptPlanarFootprints(turn, body, { end_s_m: turnExit, padding_m });
    const riding = sweptPlanarFootprints(rider, riderBody, { padding_m });
    const [riderStart, riderEnd] = sweptConflictWindow(rider, riderBody, turning, { padding_m });
    const [turnStart, turnEnd] = sweptConflictWindow(turn, body, riding, { end_s_m: turnExit, padding_m });
    conflicts.push({ id: "right-turn-outer-motorcycle-sweep", paths: [
      routeSections(rider, riderStart, riderEnd),
      routeSections(turn, Math.min(turnStart, turn.transitions[0].entry - body.length_m / 2), Math.min(turnEnd, turnExit)),
    ] });
  }
  return conflicts;
}

function applyA05RightTurnCalibration(scenario, geometry, calibration) {
  const { map, manifest } = scenario;
  const turn = map.movements.find(movement => movement.id === RIGHT_MOVEMENT);
  if (!turn) return;
  const { world, length } = localCrosswalk(geometry);
  const points = calibration.points.map(({ lateral_m, station_from_curb_m }) => world(length + station_from_curb_m, lateral_m));
  turn.path_m = [turn.path_m[0], ...points, turn.path_m.at(-1)];
  const { priority_movement_ids } = map.yield_rules.find(rule => rule.movement_id === RIGHT_MOVEMENT);
  map.path_conflicts = turnApproachProtection(map, RIGHT_MOVEMENT, priority_movement_ids);
  const band = map.crosswalks[0].conflict_bands.find(band => band.movement_id === RIGHT_MOVEMENT);
  const innermost = length + Math.min(...calibration.points.map(point => point.station_from_curb_m));
  band.start_s_m = Math.min(band.start_s_m, Math.max(0, innermost - TURN_FOOTPRINT_RADIUS_M));
  manifest.scenario_id += "-right-turn-a05-01";
}

function sublanePlan(stations) {
  const index = SPLIT_NOMINAL_LANE;
  const low = (stations[index - 1] + stations[index]) / 2;
  const high = (stations[index] + stations[index + 1]) / 2;
  const mixedWidth = Math.max(...kinds.map(type => corridorVehicleFootprint(type).width_m));
  const riderWidth = corridorVehicleFootprint("motorcycle").width_m;
  const reservedWidth = mixedWidth + riderWidth + CHANNEL_GAP_M + 2 * CHANNEL_EDGE_M;
  requireValid(high - low >= reservedWidth, "A05 nominal lane is too narrow for separate mixed and motorcycle channels");
  const mixed = low + (high - low - reservedWidth) / 2 + CHANNEL_EDGE_M + mixedWidth / 2;
  const motorcycle = mixed + mixedWidth / 2 + CHANNEL_GAP_M + riderWidth / 2;
  return { nominal_lane_index: index, estimated_bounds_m: [low, high], mixed_station_m: mixed,
    motorcycle_station_m: motorcycle, assignment_boundary_m: (mixed + motorcycle) / 2,
    modeled_body_gap_m: CHANNEL_GAP_M, modeled_edge_gap_m: CHANNEL_EDGE_M };
}

function outerSublanePlan(stations, crosswalkLength, roadMargin) {
  const carWidth = corridorVehicleFootprint("car").width_m;
  const riderWidth = corridorVehicleFootprint("motorcycle").width_m;
  const mixed = stations[OUTER_NOMINAL_LANE - 1] + carWidth + CHANNEL_GAP_M;
  const rider = mixed + (carWidth + riderWidth) / 2 + CHANNEL_GAP_M;
  const roadEdge = crosswalkLength + roadMargin;
  requireValid(rider <= crosswalkLength && rider + riderWidth / 2 + CHANNEL_EDGE_M <= roadEdge,
    "A05 outer motorcycle path does not fit inside the measured road edge and crosswalk");
  return { mixed_station_m: mixed, motorcycle_station_m: rider, assignment_boundary_m: (mixed + rider) / 2,
    road_edge_station_m: roadEdge };
}

const inSplitLane = vehicle => vehicle.lane_index === SPLIT_NOMINAL_LANE && vehicle.movement !== RIGHT_TURN;
const riderChoiceInput = ({ tick, type, speed_mps }) => ({ tick, type, speed_mps });

export async function extractA05RiderChannelClip(recording, geometry, stations) {
  const recording_id = recording?.manifest?.source?.recording_id;
  requireValid(recording_id === "A05-01" || recording_id === "A05-02", "Rider choice training accepts only A05-01 and A05-02");
  validateStations(stations, localCrosswalk(geometry).length);
  const { assignment_boundary_m } = sublanePlan(stations);
  const { vehicles } = await readVehicleDemand(recording, geometry, stations);
  const requests = vehicles.filter(inSplitLane).map(vehicle => ({ ...riderChoiceInput(vehicle),
    ...(vehicle.type === "motorcycle" && { rider_channel: vehicle.entry_station_m >= assignment_boundary_m }) }));
  return { recording_id, step_ns: recording.manifest.step_ns, requests };
}

function sampledChannelIndices(vehicles, step_ns, settings) {
  const eligible = [...vehicles.entries()].filter(([, vehicle]) => inSplitLane(vehicle));
  const channels = sampleRiderChannels(eligible.map(([, vehicle]) => riderChoiceInput(vehicle)), { ...settings, step_ns });
  return new Set(eligible.flatMap(([index], i) => channels[i] ? [index] : []));
}

export function mixedCrosswalkScenario(recording, demand, stations, vehicles, localized,
  { concurrentFollowers = false, protectTurnApproach = false, sublanes, riderChannelSampling, rightTurnPedestrianApproachM,
    adaptiveEntry = false, outerRoadMarginM } = {}) {
  requireValid(!concurrentFollowers || localized, "Concurrent followers require localized crosswalk bands");
  requireValid(rightTurnPedestrianApproachM === undefined || (localized && Number.isFinite(rightTurnPedestrianApproachM) &&
    rightTurnPedestrianApproachM > 0), "Right turn pedestrian approach requires localized bands and a positive distance");
  requireValid(sublanes === undefined || concurrentFollowers && ["aligned", "split"].includes(sublanes),
    "A05 motorcycle channels require localized continuous following");
  requireValid(riderChannelSampling === undefined || sublanes === "split", "Generated rider choices require the split channel layout");
  requireValid(outerRoadMarginM === undefined ||
    (protectTurnApproach && localized && concurrentFollowers && Number.isFinite(outerRoadMarginM) && outerRoadMarginM >= 0),
  "A05 outer motorcycle path requires geometric right-turn protection and a measured road edge");
  const { case: comparison, flow } = demand;
  const { world, length } = localCrosswalk(comparison.geometry);
  validateStations(stations, length);
  const model = pedestrianScenario(recording, comparison, flow);
  model.manifest.scenario_id += concurrentFollowers ? "-mixed-followers" : localized ? "-mixed-bands" : "-mixed-whole";
  if (adaptiveEntry) {
    model.manifest.scenario_id += "-adaptive-entry";
    model.manifest.closed_loop.admission = ADAPTIVE_QUEUED_ENTRY;
  }
  if (protectTurnApproach) model.manifest.scenario_id += "-turn-protected";
  if (rightTurnPedestrianApproachM !== undefined) model.manifest.scenario_id += "-pedestrian-approach";
  if (sublanes) model.manifest.scenario_id += `-sublanes-${sublanes}`;
  const sampledChannels = riderChannelSampling === undefined ? null : sampledChannelIndices(vehicles, comparison.step_ns, riderChannelSampling);
  if (sampledChannels) model.manifest.scenario_id += `-${riderChannelSampling.mode}-${riderChannelSampling.seed}`;
  const center = comparison.geometry.crosswalk_width_m / 2 + 0.25;
  const laneNames = (index, rider = false) => [`motor-${index}${rider ? "-rider" : ""}:in`, `motor-${index}${rider ? "-rider" : ""}:out`];
  const crosswalk = model.map.crosswalks[0];
  const bands = [];
  const plan = sublanes ? sublanePlan(stations) : null;
  const outer = outerRoadMarginM === undefined ? null : outerSublanePlan(stations, length, outerRoadMarginM);
  const rails = stations.map((station, index) => ({ index, station, types: kinds }));
  if (plan) rails[plan.nominal_lane_index].station = plan.mixed_station_m;
  if (sublanes === "split") rails.push({ index: plan.nominal_lane_index, station: plan.motorcycle_station_m, types: ["motorcycle"], rider: true });
  if (outer) {
    model.manifest.scenario_id += "-outer-motorcycle";
    rails[OUTER_NOMINAL_LANE].station = outer.mixed_station_m;
    rails.push({ index: OUTER_NOMINAL_LANE, station: outer.motorcycle_station_m, types: ["motorcycle"], rider: true });
  }
  for (const rail of rails) rail.halfWidth = Math.max(...rail.types.map(type => corridorVehicleFootprint(type).width_m)) / 2;
  if (plan || outer) {
    const ordered = rails.toSorted((a, b) => a.station - b.station);
    requireValid(ordered.every((rail, index) => !index ||
      rail.station - rail.halfWidth - ordered[index - 1].station - ordered[index - 1].halfWidth >= CHANNEL_GAP_M - 1e-8),
    "A05 motorcycle channels require vehicle clearance between all straight paths");
  }
  for (const { index, station, types, rider, halfWidth } of rails) {
    const sign = index < 2 ? -1 : 1;
    const [incoming, outgoing] = laneNames(index, rider);
    const entry = world(station, -sign * center), exit = world(station, sign * center);
    model.map.lanes.push(
      { id: incoming, centerline_m: [world(station, -sign * (GATE_M + RUN_IN_M)), entry], successors: [outgoing], allowed_types: types },
      { id: outgoing, centerline_m: [exit, world(station, sign * EXIT_M)], successors: [], allowed_types: types },
    );
    const id = `motor-${index}${rider ? "-rider" : ""}:cross`;
    model.map.movements.push({ id, incoming_lane_id: incoming, outgoing_lane_id: outgoing, path_m: [entry, exit],
      ...(concurrentFollowers && { allow_concurrent_followers: true }) });
    crosswalk.conflict_movement_ids.push(id);
    const bufferedHalfWidth = halfWidth + BODY_BUFFER_M;
    bands.push({ movement_id: id, start_s_m: Math.max(0, station - bufferedHalfWidth), end_s_m: Math.min(length, station + bufferedHalfWidth) });
  }
  const rightEntry = RIGHT_ENTRY, rightMovement = RIGHT_MOVEMENT;
  const turnStart = [length + 13, -10], turnEntry = [length + 5, -7];
  const rightEntryFrontM = Math.hypot(turnEntry[0] - turnStart[0], turnEntry[1] - turnStart[1]) *
    (turnStart[0] - length - RIGHT_APPROACH_S_M) / (turnStart[0] - turnEntry[0]);
  if (vehicles.some(vehicle => vehicle.movement === RIGHT_TURN)) {
    const [, exit] = laneNames(3);
    model.map.lanes.push({ id: rightEntry, centerline_m: [world(...turnStart), world(...turnEntry)], successors: [exit], allowed_types: kinds });
    model.map.movements.push({ id: rightMovement, incoming_lane_id: rightEntry, outgoing_lane_id: exit,
      path_m: [turnEntry, [length + 2.2, -5.5], [length + 0.2, -3.5], [length - 0.7, -1.4],
        [length - 1.2, 0.6], [outer?.mixed_station_m ?? stations[3], center]].map(point => world(...point)) });
    model.map.yield_rules = [{ id: "right-turn-merge", movement_id: rightMovement, priority_movement_ids: ["motor-2:cross", "motor-3:cross"],
      min_gap_s: 1.5, priority_lookahead_m: 14 }];
    if (outer) model.map.yield_rules[0].priority_movement_ids.push(OUTER_RIDER_MOVEMENT);
    if (protectTurnApproach) model.map.path_conflicts = turnApproachProtection(model.map, rightMovement,
      model.map.yield_rules[0].priority_movement_ids);
    crosswalk.conflict_movement_ids.push(rightMovement);
    bands.push({ movement_id: rightMovement,
      start_s_m: Math.max(0, Math.min(length - 1.2, outer?.mixed_station_m ?? stations[3]) - TURN_FOOTPRINT_RADIUS_M), end_s_m: length,
      ...(rightTurnPedestrianApproachM !== undefined && { yield_approach_m: rightTurnPedestrianApproachM }) });
  }
  if (localized) crosswalk.conflict_bands = bands;
  model.arrivals = vehicles.map((vehicle, index) => {
    const { tick, type, lane_index, speed_mps, movement } = vehicle;
    const innerRider = sampledChannels ? sampledChannels.has(index) : sublanes === "split" && type === "motorcycle" &&
      inSplitLane(vehicle) && vehicle.entry_station_m >= plan.assignment_boundary_m;
    const outerRider = outer && lane_index === OUTER_NOMINAL_LANE && movement !== RIGHT_TURN && type === "motorcycle" &&
      vehicle.entry_station_m >= outer.assignment_boundary_m;
    const rider = innerRider || outerRider;
    const [start, end] = laneNames(lane_index, rider);
    return { id: `vehicle-${index + 1}`, type, tick, start_lane_id: movement === RIGHT_TURN ? rightEntry : start, end_lane_id: end,
      desired_mps: speed_mps, entry_speed_mps: speed_mps, entry_front_s_m: movement === RIGHT_TURN ? rightEntryFrontM : RUN_IN_M };
  });
  return model;
}

function summarizeEncounters(report) {
  const { exposure, pairs } = report;
  return { ...exposure, pedestrians_with_vehicle_fraction: exposure.unique_pedestrians ? exposure.pedestrians_with_vehicle / exposure.unique_pedestrians : null,
    near_pairs_examples: pairs.filter(pair => pair.near_frames > 0).slice(0, 8) };
}

function simulate(scenario, observerOptions, fieldTicks, capture, sweepRightTurns = false) {
  const world = new CorridorWorld();
  const observer = createCrosswalkEncounterObserver(observerOptions);
  const rightIds = sweepRightTurns && new Set(scenario.arrivals.filter(request => request.start_lane_id === RIGHT_ENTRY).map(row => row.id));
  const audit = rightIds && createCorridorFootprintAudit({ includeMovements: true, includeCrosswalks: true, captureWitnesses: true,
    sweptActor: agent => rightIds.has(agent.id) });
  const initial = world.reset(scenario);
  const observe = observation => {
    if (!fieldTicks.has(observation.tick)) return;
    observer.observe(observation);
    capture?.observe(observation);
  };
  observe(initial);
  const complete = { car: 0, motorcycle: 0, pedestrian: 0 };
  const request = new Map([...scenario.arrivals, ...scenario.pedestrians.map(row => ({ ...row, type: "pedestrian" }))].map(row => [row.id, row]));
  const travelSum = { car: 0, motorcycle: 0, pedestrian: 0 };
  let motorOverlapFrames = 0;
  let frame;
  do {
    frame = world.step();
    observe(frame.observation);
    if (audit) audit.step(frame.observation.agents);
    if (capture) {
      const motors = frame.observation.agents.filter(agent => kinds.includes(agent.type)).map(footprint);
      if (motors.some((first, i) => motors.slice(i + 1).some(second => footprintsOverlap(first, second)))) motorOverlapFrames++;
    }
    for (const event of frame.events) {
      if (event.type === "spawn") capture?.spawned.set(event.agent_id, event.tick);
      if (event.type !== "despawn") continue;
      const { type, tick } = request.get(event.agent_id);
      complete[type]++;
      travelSum[type] += event.tick - tick;
    }
  } while (!frame.done);
  const travel = Object.fromEntries(Object.entries(complete).map(([type, n]) => [type, n > 0 ?
    travelSum[type] * scenario.manifest.step_ns / 1e9 / n : null]));
  return { ...summarizeEncounters(observer.result()), completed: complete, mean_request_to_exit_s: travel,
    ...(capture && { motor_body_overlap_frames_all_ticks: motorOverlapFrames }),
    ...(audit && { right_turn_sweeps: audit.result().swept_actors }),
    pending_at_end: frame.observation.pending, active_at_end: frame.observation.agents.length };
}

function captureCrossing(inside, idFor = agent => agent.id, keepVehicleTracks = false) {
  const frames = [];
  const vehicleFrames = keepVehicleTracks ? [] : null;
  const firstTick = new Map();
  const spawned = new Map();
  return { frames, vehicleFrames, firstTick, spawned, observe({ tick, time_ns, agents }) {
    const retained = [];
    const motors = keepVehicleTracks ? [] : null;
    for (const agent of agents) {
      if (!agent.valid || !isVector(agent.position_m)) continue;
      const withinCrossing = inside(agent.position_m);
      const keepTrack = keepVehicleTracks && kinds.includes(agent.type);
      if (!withinCrossing && !keepTrack) continue;
      const id = idFor(agent);
      if (id === undefined) continue;
      const mapped = id === agent.id ? agent : { ...agent, id };
      if (keepTrack) motors.push(mapped);
      if (!withinCrossing) continue;
      retained.push(mapped);
      if (!firstTick.has(id)) firstTick.set(id, tick);
    }
    frames.push({ tick, time_ns, agents: retained });
    if (vehicleFrames) vehicleFrames.push({ tick, time_ns, agents: motors });
  } };
}

function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const upper = Math.floor(values.length / 2);
  return (values[upper] + values[Math.ceil(values.length / 2) - 1]) / 2;
}

function reportVehicleTiming(vehicles, arrivals, observed, models, dt, group = vehicle => vehicle.movement) {
  const results = vehicles.map((vehicle, index) => {
    const { id, tick } = arrivals[index];
    return { id, group: group(vehicle), fieldTick: observed.firstTick.get(id), tick };
  });
  return Object.fromEntries([...Map.groupBy(results, row => row.group), ["all", results]].map(([movement, rows]) => {
    const compared = rows.filter(row => row.fieldTick !== undefined && Object.values(models).every(capture => capture.firstTick.has(row.id)));
    const summarize = capture => {
      const errors = compared.map(row => (capture.firstTick.get(row.id) - row.fieldTick) * dt);
      return {
        absent_simulated_center_entries: rows.filter(row => !capture.firstTick.has(row.id)).length,
        median_center_entry_error_s: median(errors),
        center_entry_mae_s: errors.length ? errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length : null,
        median_request_to_spawn_s: median(rows.filter(row => capture.spawned.has(row.id))
          .map(row => (capture.spawned.get(row.id) - row.tick) * dt)),
      };
    };
    return [movement, { trips: rows.length, matched_center_entries_all_arms: compared.length,
      absent_field_center_entries: rows.filter(row => row.fieldTick === undefined).length,
      ...Object.fromEntries(Object.entries(models).map(([name, capture]) => [name, summarize(capture)])),
    }];
  }));
}

function sharedFramesByMovement(vehicles, arrivals, traces) {
  const movements = new Map(vehicles.map((vehicle, index) => [arrivals[index].id, vehicle.movement]));
  const names = [...new Set(movements.values())].sort();
  return Object.fromEntries(Object.entries(traces).map(([name, { frames }]) => {
    const counts = Object.fromEntries(names.map(movement => [movement, 0]));
    for (const { agents } of frames) {
      if (!agents.some(agent => agent.type === "pedestrian")) continue;
      const participating = new Set(agents.map(agent => movements.get(agent.id)));
      participating.delete(undefined);
      for (const movement of participating) counts[movement]++;
    }
    return [name, counts];
  }));
}

function parallelRidersFor(vehicles, arrivals, options) {
  const nominalLanes = new Map(vehicles.flatMap(({ movement, lane_index }, index) =>
    movement === RIGHT_TURN ? [] : [[arrivals[index].id, lane_index]]));
  return capture => {
    const observer = createParallelRiderObserver({ ...options, min_lateral_gap_m: CHANNEL_GAP_M, laneByAgent: agent => nominalLanes.get(agent.id) });
    for (const frame of capture.frames) observer.observe(frame);
    return observer.result();
  };
}

function demandWithoutLaneAssignments(model) {
  const vehicles = model.arrivals.map(({ start_lane_id, end_lane_id, ...input }) => input);
  return JSON.stringify([vehicles, model.pedestrians]);
}

export async function studyA05CrosswalkTraffic(recording, geometry, labels, stations,
  { compareFollowers = false, compareTurnProtection = false, compareSublanes = false, riderChoice, rightTurnPedestrianApproachM,
    compareAdaptiveEntry = false, compareLeaderBraking = false, throughPedestrianApproachM,
    throughCruiseSpeedFactor = 1, rightTurnCalibration, throughMotorcycleSublanes = false, outerRoadMarginM,
    pedestrianEntrySpeedModel, throughLeaderHeadwayS, straightCruiseFloorMps } = {}) {
  requireValid(Number.isFinite(throughCruiseSpeedFactor) && throughCruiseSpeedFactor >= 1 &&
    (throughCruiseSpeedFactor === 1 || throughPedestrianApproachM !== undefined),
  "Through cruise speed factor must be at least 1 and requires a through-approach trial when changed");
  requireValid(throughLeaderHeadwayS === undefined || (throughPedestrianApproachM !== undefined &&
    Number.isFinite(throughLeaderHeadwayS) && throughLeaderHeadwayS >= recording.manifest.step_ns / 1e9),
  "Leader headway requires a through-approach trial and at least one simulation step");
  requireValid(straightCruiseFloorMps === undefined || (throughPedestrianApproachM !== undefined &&
    Number.isFinite(straightCruiseFloorMps) && straightCruiseFloorMps > 0 && straightCruiseFloorMps <= MAX_SPEED_MPS),
  "Straight cruise floor requires a through-approach trial and a positive value within the cruise speed limit");
  requireValid(rightTurnCalibration === undefined || (throughPedestrianApproachM !== undefined &&
    rightTurnCalibration?.source?.recording_id === "A05-01" && Array.isArray(rightTurnCalibration.points) &&
    rightTurnCalibration.points.length === RIGHT_TURN_LATERAL_SAMPLES_M.length &&
    rightTurnCalibration.points.every((point, index) => point?.lateral_m === RIGHT_TURN_LATERAL_SAMPLES_M[index] &&
      Number.isFinite(point.station_from_curb_m))),
  "Expected A05-01 right-turn calibration with a through-approach trial");
  requireValid((!throughMotorcycleSublanes && outerRoadMarginM === undefined) || throughPedestrianApproachM !== undefined,
    "Through motorcycle sublanes require a through-approach trial");
  if (throughPedestrianApproachM !== undefined) {
    requireValid(Number.isFinite(throughPedestrianApproachM) && throughPedestrianApproachM > 0,
      "Expected a positive through-movement pedestrian approach distance");
    compareLeaderBraking = true;
  }
  if (compareLeaderBraking) compareAdaptiveEntry = true;
  if (compareAdaptiveEntry) compareTurnProtection = true;
  if (rightTurnPedestrianApproachM !== undefined) {
    requireValid(Number.isFinite(rightTurnPedestrianApproachM) && rightTurnPedestrianApproachM > 0,
      "Expected a positive right turn pedestrian approach distance");
    compareTurnProtection = true;
  }
  if (riderChoice !== undefined) {
    const id = recording?.manifest?.source?.recording_id;
    requireValid(id === "A05-03" || id === "A05-04", "Generated rider choices are evaluated on A05-03 and A05-04");
    requireValid(Array.isArray(riderChoice?.seeds) && riderChoice.seeds.length > 0 &&
      new Set(riderChoice.seeds).size === riderChoice.seeds.length && riderChoice.seeds.every(seed =>
        Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff), "Expected distinct uint32 rider choice seeds");
    compareSublanes = true;
  }
  const [observed, { vehicles, exclusions }] = await Promise.all([
    observeRecordedPedestrians(recording, geometry, labels),
    readVehicleDemand(recording, geometry, stations),
  ]);
  const demand = buildPedestrianDemand(recording, geometry, observed, { entry_speed_model: pedestrianEntrySpeedModel });
  const fieldPedestrians = new Set(demand.sourcePedestrianIds);
  requireValid(fieldPedestrians.size === demand.case.requests.length, "Expected one passage per retained A05 pedestrian track");
  const fieldVehicles = new Set(vehicles.map(row => row.source_id));
  const options = { path_m: geometry.crosswalk_path_m, width_m: geometry.crosswalk_width_m };
  const inside = crosswalkRectangle(options.path_m, options.width_m);
  let observedCapture, bandsCapture, followersCapture, protectedCapture;
  if (compareFollowers || compareTurnProtection || compareSublanes) {
    const modelIds = new Map([...demand.sourcePedestrianIds.map((id, index) => [id, demand.case.requests[index].id]),
      ...vehicles.map(({ source_id }, index) => [source_id, `vehicle-${index + 1}`])]);
    observedCapture = captureCrossing(inside, agent => modelIds.get(agent.id), throughPedestrianApproachM !== undefined);
    if (compareFollowers) bandsCapture = captureCrossing(inside);
    if (compareFollowers || compareTurnProtection) followersCapture = captureCrossing(inside);
    if (compareTurnProtection || compareSublanes) {
      protectedCapture = captureCrossing(inside, undefined, throughPedestrianApproachM !== undefined);
    }
  }
  const fieldAll = createCrosswalkEncounterObserver({ ...options, includePedestrian: agent => fieldPedestrians.has(agent.id) });
  const fieldMatched = createCrosswalkEncounterObserver({ ...options, includePedestrian: agent => fieldPedestrians.has(agent.id),
    includeVehicle: agent => fieldVehicles.has(agent.id) });
  const fieldTicks = new Set();
  const observedMovements = new Map();
  await replayObservations(recording, observation => {
    if (!observation.agents.length) return;
    fieldTicks.add(observation.tick);
    for (const agent of observation.agents) if (kinds.includes(agent.type)) observedMovements.set(agent.id, sourceMovement(agent));
    fieldAll.observe(observation);
    fieldMatched.observe(observation);
    observedCapture?.observe(observation);
  });
  const baseline = mixedCrosswalkScenario(recording, demand, stations, vehicles, false);
  const scenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true);
  requireValid(JSON.stringify(scenario.arrivals) === JSON.stringify(baseline.arrivals) &&
    JSON.stringify(scenario.pedestrians) === JSON.stringify(baseline.pedestrians), "Crosswalk guards must share the same demand");
  const demandSha256 = createHash("sha256").update(JSON.stringify([scenario.arrivals, scenario.pedestrians])).digest("hex");
  const all = fieldAll.result();
  const byMotorMovement = Map.groupBy(all.pairs, pair => observedMovements.get(pair.vehicle_id));
  const eventCountByMovement = Object.fromEntries([...byMotorMovement].sort().map(([movement, pairs]) =>
    [movement, { distinct_pairs: pairs.length, distinct_near_pairs: pairs.filter(pair => pair.near_frames > 0).length }]));
  const report = {
    method: "amit-a05-crosswalk-bands-v1", source: recording.manifest.source,
    geometry: options, motor_lane_stations_m: stations, vehicle_front_gates_m: [-GATE_M, 0, GATE_M],
    right_turn_source_movement: RIGHT_TURN, right_turn_geometry_reference_recording: "A05-01",
    right_turn_approach_station_from_curb_m: RIGHT_APPROACH_S_M,
    near_center_distance_m: 2, pedestrian_coverage: demand.coverage,
    ...(pedestrianEntrySpeedModel && { pedestrian_entry_speed_model: pedestrianEntrySpeedModel }),
    requests: { pedestrian: fieldPedestrians.size, car: vehicles.filter(row => row.type === "car").length,
      motorcycle: vehicles.filter(row => row.type === "motorcycle").length,
      vehicles_by_source_movement: Object.fromEntries([...Map.groupBy(vehicles, row => row.movement)].map(([key, rows]) => [key, rows.length])),
      sha256: demandSha256 },
    vehicle_coverage: exclusions, all_observed_pairs_by_source_movement: eventCountByMovement,
    field_all_cars_and_motorcycles: summarizeEncounters(all),
    field_matched: summarizeEncounters(fieldMatched.result()), whole: simulate(baseline, options, fieldTicks),
    bands: simulate(scenario, options, fieldTicks, bandsCapture),
  };
  let followers, protectedScenario, protectedResult, splitScenario, pedestrianApproachScenario;
  if (followersCapture) {
    followers = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, { concurrentFollowers: true });
    requireValid(JSON.stringify(followers.arrivals) === JSON.stringify(scenario.arrivals) &&
      JSON.stringify(followers.pedestrians) === JSON.stringify(scenario.pedestrians), "Follower comparison requires identical demand");
    report.followers = simulate(followers, options, fieldTicks, followersCapture, compareTurnProtection);
  }
  const dt = recording.manifest.step_ns / 1e9;
  if (bandsCapture) {
    const timing = capture => compareCrosswalkTiming({ geometry: options, observed: observedCapture.frames, simulated: capture.frames });
    report.follower_comparison = { bands: timing(bandsCapture), followers: timing(followersCapture),
      vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture, { bands: bandsCapture, followers: followersCapture }, dt),
    };
  }
  if (protectedCapture) {
    protectedScenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true,
      { concurrentFollowers: true, protectTurnApproach: true });
    requireValid(JSON.stringify(protectedScenario.arrivals) === JSON.stringify(scenario.arrivals) &&
      JSON.stringify(protectedScenario.pedestrians) === JSON.stringify(scenario.pedestrians), "Turn protection comparison requires identical demand");
    protectedResult = simulate(protectedScenario, options, fieldTicks, protectedCapture, compareTurnProtection);
  }
  if (compareTurnProtection) {
    const traces = { observed: observedCapture.frames, simulated: protectedCapture.frames };
    const rightIds = new Set(protectedScenario.arrivals.filter(row => row.start_lane_id === RIGHT_ENTRY).map(row => row.id));
    const alignment = includeVehicle => compareCrosswalkVehicleEntryAlignment({ ...traces, geometry: { ...options, includeVehicle } });
    report.turn_protection = {
      conflicts: protectedScenario.map.path_conflicts ?? [],
      guarded: protectedResult,
      vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture,
        { followers: followersCapture, guarded: protectedCapture }, dt),
      pose_exchange: compareCrosswalkTiming({ ...traces, geometry: options }),
      vehicle_entry_alignment: { all: alignment(), right_turn: alignment(agent => rightIds.has(agent.id)),
        through: alignment(agent => kinds.includes(agent.type) && !rightIds.has(agent.id)) },
    };
  }
  let adaptiveEntryScenario;
  let leaderBrakingScenario;
  let throughYieldScenario;
  if (compareAdaptiveEntry) {
    adaptiveEntryScenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true,
      { concurrentFollowers: true, protectTurnApproach: true, adaptiveEntry: true });
    requireValid(JSON.stringify(adaptiveEntryScenario.arrivals) === JSON.stringify(protectedScenario.arrivals) &&
      JSON.stringify(adaptiveEntryScenario.pedestrians) === JSON.stringify(protectedScenario.pedestrians),
    "Adaptive entry comparison requires identical demand");
    const capture = captureCrossing(inside);
    const outcome = simulate(adaptiveEntryScenario, options, fieldTicks, capture, true);
    const arms = { guarded: protectedCapture, adaptive: capture };
    let leaderBraking;
    let throughYield;
    if (compareLeaderBraking) {
      leaderBrakingScenario = { ...adaptiveEntryScenario, manifest: { ...adaptiveEntryScenario.manifest,
        scenario_id: `${adaptiveEntryScenario.manifest.scenario_id}-leader-braking`,
        closed_loop: { ...adaptiveEntryScenario.manifest.closed_loop, following: LEADER_BRAKING } } };
      arms.leader_braking = captureCrossing(inside);
      leaderBraking = { model: LEADER_BRAKING, outcome: simulate(leaderBrakingScenario, options, fieldTicks, arms.leader_braking, true) };
      if (throughPedestrianApproachM !== undefined) {
        if (throughMotorcycleSublanes || outerRoadMarginM !== undefined) {
          throughYieldScenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true,
            { concurrentFollowers: true, protectTurnApproach: true, adaptiveEntry: true,
              sublanes: throughMotorcycleSublanes ? "split" : undefined, outerRoadMarginM });
          requireValid(demandWithoutLaneAssignments(throughYieldScenario) === demandWithoutLaneAssignments(leaderBrakingScenario),
            "Through sublanes require identical arrival times, speeds, classes and pedestrian requests");
          throughYieldScenario.manifest.closed_loop.following = LEADER_BRAKING;
          throughYieldScenario.manifest.scenario_id += "-leader-braking";
        } else {
          throughYieldScenario = structuredClone(leaderBrakingScenario);
        }
        throughYieldScenario.manifest.scenario_id += `-through-yield-${throughPedestrianApproachM}m`;
        if (throughLeaderHeadwayS !== undefined) {
          throughYieldScenario.manifest.closed_loop.leader_headway_s = throughLeaderHeadwayS;
          throughYieldScenario.manifest.scenario_id += `-headway-${throughLeaderHeadwayS}s`;
        }
        for (const band of throughYieldScenario.map.crosswalks[0].conflict_bands) {
          if (band.movement_id !== RIGHT_MOVEMENT) band.yield_approach_m = throughPedestrianApproachM;
        }
        if (throughCruiseSpeedFactor !== 1) {
          throughYieldScenario.manifest.scenario_id += `-cruise-${throughCruiseSpeedFactor}x`;
          for (const arrival of throughYieldScenario.arrivals) {
            if (arrival.start_lane_id !== RIGHT_ENTRY) {
              arrival.desired_mps = Math.min(MAX_SPEED_MPS, arrival.desired_mps * throughCruiseSpeedFactor);
            }
          }
        }
        if (straightCruiseFloorMps !== undefined) {
          throughYieldScenario.manifest.scenario_id += `-straight-floor-${straightCruiseFloorMps}mps`;
          for (const [index, arrival] of throughYieldScenario.arrivals.entries()) {
            if (["AI>CO", "CI>AO"].includes(vehicles[index].movement)) {
              arrival.desired_mps = Math.max(arrival.desired_mps, straightCruiseFloorMps);
            }
          }
        }
        if (rightTurnCalibration) applyA05RightTurnCalibration(throughYieldScenario, geometry, rightTurnCalibration);
        arms.through_yield = captureCrossing(inside, undefined, true);
        throughYield = { distance_m: throughPedestrianApproachM, through_cruise_speed_factor: throughCruiseSpeedFactor,
          ...(throughLeaderHeadwayS !== undefined && { leader_headway_s: throughLeaderHeadwayS }),
          ...(straightCruiseFloorMps !== undefined && { straight_cruise_floor_mps: straightCruiseFloorMps }),
          ...(rightTurnCalibration && { right_turn_calibration: rightTurnCalibration }),
          ...(throughMotorcycleSublanes && { motorcycle_sublanes: sublanePlan(stations) }),
          ...(outerRoadMarginM !== undefined && { outer_motorcycle_sublane:
            outerSublanePlan(stations, localCrosswalk(geometry).length, outerRoadMarginM) }),
          outcome: simulate(throughYieldScenario, options, fieldTicks, arms.through_yield, true) };
        const movementById = new Map(vehicles.map((vehicle, index) => [scenario.arrivals[index].id, vehicle.movement]));
        const traces = { geometry: options, observed: observedCapture.frames, simulated: arms.through_yield.frames };
        throughYield.pose_exchange = compareCrosswalkTiming(traces);
        throughYield.vehicle_entry_alignment = compareCrosswalkVehicleEntryAlignment(traces);
        const traversal = capture => compareCrosswalkVehicleTraversal({ geometry: options, observed: observedCapture.vehicleFrames,
          simulated: capture.vehicleFrames, groupBy: id => movementById.get(id) });
        throughYield.vehicle_traversal = { guarded: traversal(protectedCapture), through_yield: traversal(arms.through_yield) };
        const parallel = parallelRidersFor(vehicles, scenario.arrivals, options);
        throughYield.parallel_riders_by_nominal_lane = { field: parallel(observedCapture).by_lane,
          through_yield: parallel(arms.through_yield).by_lane };
      }
    }
    report.adaptive_entry_comparison = { model: ADAPTIVE_QUEUED_ENTRY, outcome,
      ...(leaderBraking && { leader_braking: leaderBraking }),
      ...(throughYield && { through_yield: throughYield }),
      shared_frames_by_movement: sharedFramesByMovement(vehicles, scenario.arrivals, { field: observedCapture, ...arms }),
      ...(throughYield && { vehicle_center_entry_by_nominal_lane: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture,
        arms, dt, vehicle => vehicle.movement === RIGHT_TURN ? RIGHT_ENTRY : `motor-${vehicle.lane_index}:in`) }),
      vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture, arms, dt) };
  }
  if (rightTurnPedestrianApproachM !== undefined) {
    pedestrianApproachScenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true,
      { concurrentFollowers: true, protectTurnApproach: true, rightTurnPedestrianApproachM });
    requireValid(JSON.stringify(pedestrianApproachScenario.arrivals) === JSON.stringify(protectedScenario.arrivals) &&
      JSON.stringify(pedestrianApproachScenario.pedestrians) === JSON.stringify(protectedScenario.pedestrians),
    "Pedestrian approach comparison requires identical demand");
    const capture = captureCrossing(inside);
    report.right_turn_pedestrian_approach = {
      distance_m: rightTurnPedestrianApproachM,
      outcome: simulate(pedestrianApproachScenario, options, fieldTicks, capture, true),
      vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture,
        { guarded: protectedCapture, approach: capture }, dt),
    };
  }
  if (compareSublanes) {
    const settings = { concurrentFollowers: true, protectTurnApproach: true };
    const aligned = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, { ...settings, sublanes: "aligned" });
    splitScenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, { ...settings, sublanes: "split" });
    const sharedDemand = demandWithoutLaneAssignments(protectedScenario);
    requireValid(demandWithoutLaneAssignments(aligned) === sharedDemand && demandWithoutLaneAssignments(splitScenario) === sharedDemand,
      "Sublane comparison requires identical arrival times, speeds, classes and pedestrian requests");
    const alignedCapture = captureCrossing(inside), splitCapture = captureCrossing(inside);
    const arms = { original: protectedCapture, aligned: alignedCapture, split: splitCapture };
    const outcomes = { original: protectedResult, aligned: simulate(aligned, options, fieldTicks, alignedCapture),
      split: simulate(splitScenario, options, fieldTicks, splitCapture) };
    const observedParallel = parallelRidersFor(vehicles, scenario.arrivals, options);
    report.sublane_comparison = {
      geometry: sublanePlan(stations), input_sha256: createHash("sha256").update(sharedDemand).digest("hex"),
      requests_by_split_approach: Object.fromEntries([...Map.groupBy(splitScenario.arrivals, row => row.start_lane_id)]
        .map(([id, rows]) => [id, rows.length])),
      ...outcomes,
      same_lane_parallel_riders: Object.fromEntries(Object.entries({ field: observedCapture, ...arms })
        .map(([name, capture]) => [name, observedParallel(capture)])),
      vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture, arms, dt,
        vehicle => inSplitLane(vehicle) ? `split_lane_${vehicle.type}` : "other_lanes"),
    };
    if (riderChoice !== undefined) {
      const captures = { aligned: alignedCapture, observed_split: splitCapture };
      const generated = [];
      for (const mode of ["independent", "contextual"]) {
        for (const seed of riderChoice.seeds) {
          const name = `${mode}_${seed}`;
          const model = mixedCrosswalkScenario(recording, demand, stations, vehicles, true,
            { ...settings, sublanes: "split", riderChannelSampling: { profile: riderChoice.profile, mode, seed } });
          requireValid(demandWithoutLaneAssignments(model) === sharedDemand, "Generated rider choices must preserve matched study demand");
          const capture = captureCrossing(inside);
          captures[name] = capture;
          const outcome = simulate(model, options, fieldTicks, capture);
          const secondary = model.arrivals.filter(row => row.start_lane_id === `motor-${SPLIT_NOMINAL_LANE}-rider:in`).map(row => row.id);
          generated.push({ name, mode, seed, secondary_requests: secondary.length,
            assignment_sha256: createHash("sha256").update(JSON.stringify(secondary)).digest("hex"),
            outcome, same_lane_parallel_riders: observedParallel(capture) });
        }
      }
      report.generated_rider_choice = {
        input_sha256: report.sublane_comparison.input_sha256, nominal_lane_index: SPLIT_NOMINAL_LANE,
        seeds: [...riderChoice.seeds], arms: generated,
        vehicle_center_entry: reportVehicleTiming(vehicles, scenario.arrivals, observedCapture, captures, dt,
          vehicle => inSplitLane(vehicle) ? `split_lane_${vehicle.type}` : "other_lanes"),
      };
    }
  }
  return { report, scenario, ...(followers && { followers }), ...(protectedScenario && { protectedScenario }),
    ...(splitScenario && { splitScenario }), ...(pedestrianApproachScenario && { pedestrianApproachScenario }),
    ...(adaptiveEntryScenario && { adaptiveEntryScenario }), ...(leaderBrakingScenario && { leaderBrakingScenario }),
    ...(throughYieldScenario && { throughYieldScenario }) };
}
