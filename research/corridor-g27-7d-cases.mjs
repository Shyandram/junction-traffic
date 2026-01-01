// G27 phase 1b, Task 7D: the world set-ups of the yellow (R25), early-deceleration (R12, U3, G21) and waiting-transfer tests in
// research/corridor-g27-overrun.test.mjs. Each case runs one flag set ("off" or "pre-g27") and returns JSON-able frames, so a child process with the
// JavaScript core can be compared with the native core frame by frame. Test fixtures, not model values.
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

// Two independent signalised approaches, 80 m each to the stop line (the scene of corridor-stop-setback.test.mjs). Approach n carries a car; approach s
// carries a motorcycle on a filtering lane, which keeps it out of the native centered batch (prepareCenteredRuns: canBatch), so in native mode the car goes
// through centeredGates and the motorcycle through the advance's gateAhead; in JS mode both go through gateAhead. Green, then yellow at `yellow` for 3 s,
// then red. Both enter at 12 m/s, 5 m along their lanes, at tick 1.
export function yellowScene(legacy, { yellow, setback } = {}) {
  const approach = (key, y, filtering) => ({
    lanes: [
      { id: `${key}-in`, centerline_m: [[-80, y, 0], [0, y, 0]], width_m: 3.5, successors: [`${key}-out`], allowed_types: ["car", "motorcycle"],
        ...(filtering && { filtering: { width_m: 3.8, side: "right", start_s_m: 4, end_s_m: 76 } }) },
      { id: `${key}-out`, centerline_m: [[20, y, 0], [60, y, 0]], width_m: 3.5, successors: [], allowed_types: ["car", "motorcycle"] }],
    movement: { id: `${key}-through`, incoming_lane_id: `${key}-in`, outgoing_lane_id: `${key}-out`, path_m: [[0, y, 0], [20, y, 0]] },
    stop: { id: `stopline:${key}`, line_m: [[0, y - 2, 0], [0, y + 2, 0]], lane_id: `${key}-in` },
    group: { id: `${key}T`, movement_ids: [`${key}-through`], stop_line_ids: [`stopline:${key}`] },
  });
  const parts = [approach("n", 0, false), approach("s", 40, true)];
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: parts.flatMap(p => p.lanes), movements: parts.map(p => p.movement), stop_lines: parts.map(p => p.stop), signal_groups: parts.map(p => p.group) };
  const manifest = { schema_version: "0.1", scenario_id: "g27-7d-yellow", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_000_000, duration_ticks: 120,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", behaviour_legacy: legacy,
      ...(setback !== undefined && { signal_stop_setback_m: setback }) } };
  const vehicle = (id, type, key) => ({ id, type, tick: 1, start_lane_id: `${key}-in`, end_lane_id: `${key}-out`, desired_mps: 12,
    entry_front_s_m: 5, entry_speed_mps: 12 });
  const signalIntervals = ["nT", "sT"].flatMap(id => [
    { signal_group_id: id, tick: 0, until_tick: yellow, state: "green", source: "fixture" },
    { signal_group_id: id, tick: yellow, until_tick: yellow + 30, state: "yellow", source: "fixture" },
    { signal_group_id: id, tick: yellow + 30, until_tick: 121, state: "red", source: "fixture" }]);
  return { manifest, map, arrivals: [vehicle("car", "car", "n"), vehicle("moto", "motorcycle", "s")], signalIntervals };
}

/** The full frames of a yellow scene, every step to done. */
export function yellowRun(legacy, options) {
  const world = new CorridorWorld();
  world.reset(yellowScene(legacy, options));
  const frames = [];
  let frame;
  do frames.push(frame = world.step()); while (!frame.done);
  return frames;
}

// yellow onset with the fronts 15 m (neither can stop at capability: go), 21 m (both can stop) and 18.6 m (the car, 4 m/s2, can stop; the motorcycle,
// 3.5 m/s2, cannot) before the line; each with and without a 4 m signal setback (signalSetbackGate)
export const YELLOW_CASES = Object.freeze(Object.fromEntries([["go", 51], ["stop", 46], ["split", 48]].flatMap(([name, yellow]) =>
  [[`${name}`, legacy => yellowRun(legacy, { yellow })], [`${name}Setback`, legacy => yellowRun(legacy, { yellow, setback: 4 })]])));

// R12 (U3, early deceleration): a signalised movement (always green) into a receiving lane whose successor is closed, so the receiving lane holds
// `slots` queued cars (the room each needs: length + standstill gap, 4.63 + 1.7 m) and no more. `arrivals` are { id, type, tick, front, speed }, the
// front in approach coordinates (0 to 150, the stop line at 150). `seam` (x < 0) splits the approach into west0 and west at x = seam, a plain lane
// continuation (review I-1). `conflict` adds a crossing movement ns, always red, that conflicts with we (with `concurrent`, a follower-exit movement).
export function receivingScene(legacy, { slots = 2, arrivals, duration = 260, slack = 1, movement = 10, concurrent = false, seam, conflict = false } = {}) {
  const exitLength = slots * (4.63 + 1.7) + slack;
  const exit = movement; // the movement runs from the stop line (x = 0) to the receiving lane (x = movement)
  const lane = (id, start, end, successors = []) => ({ id, centerline_m: [start, end], width_m: 3.4, allowed_types: ["car", "motorcycle"], successors });
  return {
    manifest: { schema_version: "0.1", scenario_id: "g27-7d-receiving", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: duration, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", behaviour_legacy: legacy } },
    map: { topology_version: "connected-3d-v1", lanes: [
      ...(seam === undefined ? [lane("west", [-150, 0, 0], [0, 0, 0], ["east"])] :
        [lane("west0", [-150, 0, 0], [seam, 0, 0], ["west"]), lane("west", [seam, 0, 0], [0, 0, 0], ["east"])]),
      lane("east", [exit, 0, 0], [exit + exitLength, 0, 0], ["beyond"]),
      lane("beyond", [exit + exitLength, 0, 0], [exit + 50 + exitLength, 0, 0]),
      ...(conflict ? [lane("north", [exit / 2, 60, 0], [exit / 2, 5, 0], ["south"]), lane("south", [exit / 2, -5, 0], [exit / 2, -60, 0])] : [])],
    movements: [{ id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [exit, 0, 0]],
      ...(concurrent && { allow_concurrent_followers: true }), ...(conflict && { conflict_movement_ids: ["ns"] }) },
      ...(conflict ? [{ id: "ns", incoming_lane_id: "north", outgoing_lane_id: "south", path_m: [[exit / 2, 5, 0], [exit / 2, -5, 0]] }] : [])],
    stop_lines: [{ id: "west-line", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] },
      ...(conflict ? [{ id: "north-line", lane_id: "north", line_m: [[exit / 2 - 1.6, 5, 0], [exit / 2 + 1.6, 5, 0]] }] : [])],
    signal_groups: [{ id: "main", movement_ids: ["we"], stop_line_ids: ["west-line"] },
      ...(conflict ? [{ id: "cross", movement_ids: ["ns"], stop_line_ids: ["north-line"] }] : [])] },
    signalIntervals: [{ signal_group_id: "main", tick: 0, until_tick: duration + 1, state: "green", source: "test" },
      ...(conflict ? [{ signal_group_id: "cross", tick: 0, until_tick: duration + 1, state: "red", source: "test" }] : [])],
    closures: [{ lane_id: "beyond", tick: 0, until_tick: duration + 1 }],
    arrivals: arrivals.map(({ id, type = "car", tick, front, speed }) => ({ id, tick, type, end_lane_id: "beyond", entry_speed_mps: speed, desired_mps: speed,
      ...(seam === undefined || front > 150 + seam ? { start_lane_id: "west", entry_front_s_m: seam === undefined ? front : front - (150 + seam) } :
        { start_lane_id: "west0", entry_front_s_m: front }) })),
  };
}

/**
 * A receiving scene with the I4 oracle admission (R35: each arrival enters at exactly its front and speed): `queued` cars stopped at the closure end of the
 * receiving lane from tick 1, then the `approach` rows { id, type, tick, front, speed } on the west lane (front in lane coordinates; the stop line is at 150).
 */
export function receivingOracleRun(legacy, { slots, queued = 0, approach, ticks = 200, movement = 10, concurrent = false, seam, conflict = false, comfort }) {
  const scene = receivingScene(legacy, { slots, duration: ticks + 5, arrivals: approach, movement, concurrent, seam, conflict });
  Object.assign(scene.manifest.closed_loop, { admission: "field-replay-oracle-v1", diagnostic_only: true });
  // review M-7: a driver comfort below capability (every car and motorcycle), so a deceleration check against comfort discriminates
  if (comfort !== undefined) scene.manifest.closed_loop.driver_profiles = { seed: 7, vehicle_types: { car: { comfortable_braking_mps2: [comfort, comfort] },
    motorcycle: { comfortable_braking_mps2: [comfort, comfort] } } };
  const exitLength = (movement + slots * (4.63 + 1.7) + 1) - movement; // the receiving lane's length as its centerline gives it
  scene.arrivals.unshift(...Array.from({ length: queued }, (_, index) => ({ id: `q${index}`, tick: 1, type: "car", start_lane_id: "east", end_lane_id: "beyond",
    entry_front_s_m: exitLength - index * (4.63 + 1.7), entry_speed_mps: 0, desired_mps: 8 })));
  const world = new CorridorWorld();
  world.reset(scene);
  return Array.from({ length: ticks }, () => world.step());
}

/**
 * Step 3d (R12, U3, R35) cases on the oracle receiving scene (stop line at 150 on the west lane, signal always green, `queued` cars filling the
 * receiving lane from its closed end). "platoonRoomForTwo": a platoon of 3 cars at 12 m/s bound for a lane with room for two. "platoonRoomForOne":
 * 3 cars at 15 m/s and room for one, the case where, without the ahead reserve, the second car's gate closes inside its capability distance (a
 * model-onset downstream_queue overrun; checked by hand with the reserve forced to 0). "g21": a motorcycle at 7.6 m/s 30 m upstream of the line behind
 * a car that enters the last slot (// test fixture). "g21Late": the same motorcycle started 1.5 m before the line.
 */
const platoon = (speed, spacing) => [0, 1, 2].map(index => ({ id: `p${index + 1}`, tick: 2, front: 100 - index * spacing, speed }));
const g21 = motorcycleFront => [{ id: "lead", tick: 2, front: 149, speed: 7.6 }, { id: "m", type: "motorcycle", tick: 2, front: motorcycleFront, speed: 7.6 }];
export const RESERVE_CASES = {
  platoonRoomForTwo: legacy => receivingOracleRun(legacy, { slots: 3, queued: 1, movement: 30, approach: platoon(12, 16.63), ticks: 160 }),
  platoonRoomForOne: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 16.63), ticks: 160 }),
  // review I-1: the same platoon with a plain lane seam 10 or 20 m before the line (the second car's next transition is the seam when it decides)
  platoonRoomForOneSeam10: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 16.63), ticks: 160, seam: -10 }),
  platoonRoomForOneSeam20: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 16.63), ticks: 160, seam: -20 }),
  g21: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: g21(120), ticks: 160 }),
  g21Late: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: g21(148.5), ticks: 160 }),
  // review M-7: every driver's comfort 2.5 m/s2, below the car's 4 and the motorcycle's 3.5, so the test's braking bound is comfort, not capability.
  // The platoon is spaced 45 m (at 16.63 m the followers' admission transient brakes at capability before any gate binds)
  platoonRoomForTwoComfort: legacy => receivingOracleRun(legacy, { slots: 3, queued: 1, movement: 30, approach: platoon(15, 45), ticks: 200, comfort: 2.5 }),
  platoonRoomForOneComfort: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 45), ticks: 200, comfort: 2.5 }),
  platoonRoomForOneSeam10Comfort: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 45), ticks: 200, comfort: 2.5,
    seam: -10 }),
  platoonRoomForOneSeam20Comfort: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: platoon(15, 45), ticks: 200, comfort: 2.5,
    seam: -20 }),
  g21Comfort: legacy => receivingOracleRun(legacy, { slots: 2, queued: 1, movement: 30, approach: g21(120), ticks: 160, comfort: 2.5 }),
};

/**
 * Review M-1 (M7): two cars at 14 m/s, 16.63 m apart, into a concurrent-follower movement with a conflicting movement (ns, always red), so we has a
 * follower-exit reservation; room for two in the receiving lane. When the first car takes the reservation during the batch, the second must not count
 * it twice (once in its ahead reserve, once as an owner): its required room is 10.96 m (4.63 + 1.7 + 4.63), not 17.29 m.
 */
export const FOLLOWER_EXIT_CASES = {
  platoon: legacy => receivingOracleRun(legacy, { slots: 2, queued: 0, movement: 10, concurrent: true, conflict: true, ticks: 120,
    approach: [0, 1].map(index => ({ id: `p${index + 1}`, tick: 2, front: 100 - index * 16.63, speed: 14 })) }),
};

/**
 * Ruling C-R25a (R25 at the lane-change target gate; review M-5): a car changes from aux (no signal: aux runs on into out through a plain seam) to
 * main, whose movement m into out is signalised (stop line x = 100). The marked zone (55 to 99 m on both lanes) makes the car start its 3 s change on
 * tick 48 (front 61.4 m) and end it on tick 77; yellow starts at `yellow` for 3 s, then red. `closure` closes out from that tick. The car enters aux
 * at tick 1, front 5 m, at 12 m/s (external flow). `stationPairs` (C-R25b) pairs the zone's stations unevenly, so its ratio is not 1.
 */
export function laneChangeYellowScene(legacy, { yellow = 1000, closure, stationPairs } = {}) {
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, width_m: 3.5, allowed_types: ["car"] });
  const duration = 160;
  return {
    manifest: { schema_version: "0.1", scenario_id: "g27-7d-lane-change-yellow", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: duration,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", behaviour_legacy: legacy, external_flow: true,
        boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("aux", [[0, 0, 0], [100, 0, 0], [120, 3.5, 0]], ["out"]),
      lane("main", [[0, 3.5, 0], [100, 3.5, 0]], ["out"]),
      lane("out", [[120, 3.5, 0], [220, 3.5, 0]])],
    movements: [{ id: "m", incoming_lane_id: "main", outgoing_lane_id: "out", path_m: [[100, 3.5, 0], [120, 3.5, 0]] }],
    stop_lines: [{ id: "main-line", lane_id: "main", line_m: [[100, 1.75, 0], [100, 5.25, 0]] }],
    signal_groups: [{ id: "g", movement_ids: ["m"], stop_line_ids: ["main-line"] }],
    lane_change_zones: [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main", source_s_m: [50, 100], target_s_m: [50, 100], allowed_types: ["car"],
      ...(stationPairs && { station_pairs_m: stationPairs }), source: "synthetic dashed marking" }] },
    signalIntervals: yellow >= duration ? [{ signal_group_id: "g", tick: 0, until_tick: duration + 1, state: "green", source: "fixture" }] : [
      { signal_group_id: "g", tick: 0, until_tick: yellow, state: "green", source: "fixture" },
      { signal_group_id: "g", tick: yellow, until_tick: yellow + 30, state: "yellow", source: "fixture" },
      { signal_group_id: "g", tick: yellow + 30, until_tick: duration + 1, state: "red", source: "fixture" }],
    ...(closure !== undefined && { closures: [{ lane_id: "out", tick: closure, until_tick: duration + 1 }] }),
    arrivals: [],
  };
}

/** The frames of a lane-change yellow scene, to done. */
export function laneChangeYellowRun(legacy, options = {}) {
  const world = new CorridorWorld();
  const scene = laneChangeYellowScene(legacy, options);
  world.reset(scene);
  const frames = [];
  for (let target_tick = 1; target_tick <= scene.manifest.duration_ticks; target_tick++) {
    frames.push(world.step({ target_tick, ...(target_tick === 1 && { arrivals: [{ id: "car", type: "car", start_lane_id: "aux", end_lane_id: "out",
      entry_front_s_m: 5, entry_speed_mps: 12, desired_mps: 12 }] }) }));
    if (frames.at(-1).done) break;
  }
  return frames;
}

// yellow onset with the car mid-change, its front 14.6 m (it cannot stop at 4 m/s2: go) or 26.6 m (it can: stop) before the line on the target path;
// "closure": the go yellow with out closed from tick 60 (front 24.2 m out), so the closure, not the yellow, holds it
export const LANE_CHANGE_YELLOW_CASES = Object.freeze({
  go: legacy => laneChangeYellowRun(legacy, { yellow: 68 }),
  stop: legacy => laneChangeYellowRun(legacy, { yellow: 58 }),
  closure: legacy => laneChangeYellowRun(legacy, { yellow: 68, closure: 60 }),
});

/**
 * Ruling C-R25b: the go yellow of LANE_CHANGE_YELLOW_CASES with the zone's stations paired unevenly (target 75.4 at source 75): the ratio is 25.4/25 on
 * the first half and 24.6/25 on the second, where the car is at the yellow onset, so the local ratio (0.984) differs from the zone's maximum (1.016).
 */
export const LANE_CHANGE_RATIO_PAIRS = Object.freeze([[50, 50], [75, 75.4], [100, 100]]);
export const LANE_CHANGE_RATIO_CASES = Object.freeze({
  go: legacy => laneChangeYellowRun(legacy, { yellow: 68, stationPairs: LANE_CHANGE_RATIO_PAIRS.map(pair => [...pair]) }),
});

/**
 * Rulings C-IN1, C-IN2, C-IN3 (the onset and the count of a road incident's collisions). The gate scene is the receiving scene (stop line at 150 on
 * west, movement we 10 m into east, room for 4) with external flow, no closures and no other traffic: a car enters west at tick 1, front `front`, at
 * 14 m/s (I4 oracle), and `incidents` close east (whole lane) from tick `inject` (an external physics input). Test fixtures.
 */
export function incidentGateRun(legacy, { inject, front = 115, incidents = [{ id: "span-loss", kind: "bridge_failure", lane_ids: ["east"] }], ticks = inject + 40 }) {
  const scene = receivingScene(legacy, { slots: 4, arrivals: [], duration: ticks + 5, movement: 10 });
  delete scene.closures;
  Object.assign(scene.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1", admission: "field-replay-oracle-v1", diagnostic_only: true });
  const world = new CorridorWorld();
  world.reset(scene);
  return Array.from({ length: ticks }, (_, index) => world.step({ target_tick: index + 1,
    ...(index === 0 && { arrivals: [{ id: "car", type: "car", start_lane_id: "west", end_lane_id: "beyond", desired_mps: 14, entry_front_s_m: front, entry_speed_mps: 14 }] }),
    ...(index + 1 === inject && { physics: { road_incidents: structuredClone(incidents) } }) }));
}

/**
 * The no-gate scene: the road-incident scene without its detour (ramp 0 to 40 m, span 40 to 80 m, exit), a car on ramp at 14 m/s (front `front` at tick 1),
 * and `updates` (tick -> road incident rows) on span. A lane range closes no lane, so no gate is in front; a whole-lane incident's closure ties with its
 * body at the ramp end and the body names the operand. With `leader` (and the detour): a car 16 m ahead that takes the bypass.
 */
export function incidentRegionRun(legacy, { front, updates, ticks, leader = false, arrivalTick = 1 }) {
  const scene = createRoadIncidentScene(leader);
  Object.assign(scene.manifest.closed_loop, { behaviour_legacy: legacy, admission: "field-replay-oracle-v1", diagnostic_only: true });
  const world = new CorridorWorld();
  world.reset(scene);
  const car = (id, start, end, at) => ({ id, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: 14, entry_front_s_m: at, entry_speed_mps: 14 });
  return Array.from({ length: ticks }, (_, index) => world.step({ target_tick: index + 1,
    ...(index + 1 === arrivalTick && { arrivals: [...(leader ? [car("lead", "ramp", "bypass", front + 16)] : []), car("car", "ramp", "exit", front)] }),
    ...(updates[index + 1] && { physics: { road_incidents: structuredClone(updates[index + 1]) } }) }));
}

const spanLoss = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };
const rock = (from, to) => ({ id: "rock", kind: "rockfall", lane_ids: ["span"], lane_ranges: [{ lane_id: "span", from_s_m: from, to_s_m: to }] });
export const INCIDENT_ONSET_CASES = Object.freeze({
  // the reviewer's probe: east closes at tick 25 with the car 18.4 m before the line (it cannot stop: 24.5 m at 4 m/s2); it overruns the closure on 27 and the body on 36
  gate: legacy => incidentGateRun(legacy, { inject: 25 }),
  // the closure appears on the tick the car crosses the line
  gateFirstTick: legacy => incidentGateRun(legacy, { inject: 27 }),
  // two incidents close east together: neither is the closure's own incident
  gateTwo: legacy => incidentGateRun(legacy, { inject: 25, incidents: [{ id: "span-loss", kind: "bridge_failure", lane_ids: ["east"] },
    { id: "slide", kind: "landslide", lane_ids: ["east"] }] }),
  // east closes at tick 5, the car 60 m out: it stops at the line
  gateStoppable: legacy => incidentGateRun(legacy, { inject: 5, ticks: 60 }),
  // no gate: span fails at tick 4 with the car 7.2 m from it (front 30 at tick 1)
  region: legacy => incidentRegionRun(legacy, { front: 30, updates: { 4: [spanLoss] }, ticks: 12 }),
  // a rockfall appears at tick 4 far ahead (span 30 to 40 m: the car can stop), then a second report moves it to span 0 to 10 m at tick 14, 13 m from
  // the car: it could stop for the old extent and cannot for the new one (C-IN2a)
  regionStoppable: legacy => incidentRegionRun(legacy, { front: 10, updates: { 4: [rock(30, 40)], 14: [rock(0, 10)] }, ticks: 30 }),
  // the same report moves it only to span 20 to 30 m (33 m from the car): it can still stop
  regionMovedStoppable: legacy => incidentRegionRun(legacy, { front: 10, updates: { 4: [rock(30, 40)], 14: [rock(20, 30)] }, ticks: 70 }),
  // the rockfall (span 0 to 10 m) exists from tick 1; the car follows a leader that takes the bypass at tick 14, after which the rockfall is the nearest
  leaderLeaves: legacy => incidentRegionRun(legacy, { front: 14, updates: { 1: [rock(0, 10)] }, ticks: 30, leader: true, arrivalTick: 5 }),
});
