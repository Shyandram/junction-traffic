// G27 phase 1b, Task 7B: the world set-ups behind the per-class infeasible tests (research/corridor-g27-overrun.test.mjs). Each case builds a scene whose
// vehicle starts inside its capability stopping distance (a restore, or an admission at speed), runs it in one flag set ("off" or "pre-g27") and
// returns a JSON-able trace: the per-tick agents and the overrun, safety_brake and gap_intrusion events. A child process runs the same cases with the
// JavaScript core, so the test can require JS and C++ to agree. Test fixtures, not model values.
import { CorridorWorld } from "./corridor-world.mjs";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createJunctionCongestionScenario } from "./corridor-junction-congestion-demo.mjs";
import { createNarrowRoadDemo } from "./corridor-narrow-road-demo.mjs";
import { createPermissiveGreenDemo } from "./corridor-permissive-green-demo.mjs";
import { createRailCrossingScene, createRailEntryHoldDemo } from "./corridor-rail-crossing-demo.mjs";
import { createRightTurnOnRedScenario } from "./corridor-right-turn-on-red-demo.mjs";
import { createStopComplianceScenario } from "./corridor-stop-compliance-demo.mjs";
import { createArterialTransitScene } from "./corridor-transit-demo.mjs";

const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
const restored = (id, lane_id, s_m, speed_mps) => ({ id, lane_id, s_m, speed_mps, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null });
const HALF = 2.315; // half the corridor car length

function closedRoad(legacy) {
  return { manifest: { schema_version: "0.1", scenario_id: "g27-overrun-cases", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 300, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: legacy } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("road", [[0, 0, 0], [100, 0, 0]], ["out"]), lane("out", [[100, 0, 0], [200, 0, 0]])],
    movements: [], stop_lines: [], signal_groups: [] },
  closures: [{ lane_id: "out", tick: 1, until_tick: 100 }], arrivals: [] };
}

// the scene of corridor-queue-discharge.test.mjs (a signalised movement into a short receiving lane), copied so the case does not import a test file
function queueDischargeScene({ followers = true, exitLength = 40, cross = true, credit = false } = {}) {
  const lane = (id, start, end, successors = []) => ({ id, centerline_m: [start, end], width_m: 3.4, allowed_types: ["car", "bus"], successors });
  const result = {
    manifest: { schema_version: "0.1", scenario_id: "queue-discharge", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("west", [-50, 0, 0], [0, 0, 0], ["east"]), lane("east", [40, 0, 0], [40 + exitLength, 0, 0]),
      lane("south", [20, -55, 0], [20, -15, 0], ["north"]), lane("north", [20, 15, 0], [20, 45, 0]),
    ], movements: [
      { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [40, 0, 0]],
        conflict_movement_ids: ["sn"], allow_concurrent_followers: followers,
        ...(credit && { credit_committed_exit_occupancy: true }) },
      { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[20, -15, 0], [20, 15, 0]] },
    ], stop_lines: [
      { id: "west-line", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] },
      { id: "south-line", lane_id: "south", line_m: [[18.4, -15, 0], [21.6, -15, 0]] },
    ], signal_groups: [
      { id: "main", movement_ids: ["we"], stop_line_ids: ["west-line"] },
      { id: "cross", movement_ids: ["sn"], stop_line_ids: ["south-line"] },
    ] },
    signalIntervals: [
      { signal_group_id: "main", tick: 0, until_tick: 401, state: "green", source: "test" },
      { signal_group_id: "cross", tick: 30, until_tick: 401, state: "green", source: "test" },
    ],
    arrivals: [45, 34, 23].map((s, i) => ({ id: `main-${i}`, tick: 1, type: "car", start_lane_id: "west", end_lane_id: "east",
      entry_front_s_m: s, entry_speed_mps: 8, desired_mps: 8 })),
  };
  if (cross) result.arrivals.push({ id: "cross-0", tick: 1, type: "car", start_lane_id: "south", end_lane_id: "north",
    entry_front_s_m: 29, entry_speed_mps: 8, desired_mps: 8 });
  return result;
}


function trace(world, frames, ids) {
  return frames.map(frame => ({
    agents: frame.observation.agents.filter(agent => ids.includes(agent.id)).map(agent => ({ id: agent.id, lane: agent.lane_id, s: agent.s_m, v: Math.hypot(...agent.velocity_mps), wait: agent.wait_reason,
      // Task 7C (1b-Y): the tick on which this vehicle stopped at a leader's rear (contact), where it leaves the capability braking window
      ...(frame.events.some(event => event.type === "vehicle_contact" && event.follower_id === agent.id) && { contact: true }) })),
    events: frame.events.filter(event => /_overrun$|^safety_brake$|^gap_intrusion$|^vehicle_contact$|^merge_zone_enter$/.test(event.type)),
  }));
}

const restoredRun = (legacy, drivers, ticks, ids) => {
  const world = new CorridorWorld();
  world.restoreFlow(closedRoad(legacy), { tick: 1, start_lane_id: "road", end_lane_id: "out", pending: [], active: drivers });
  return trace(world, Array.from({ length: ticks }, () => world.step()), ids);
};

function signalScene(legacy, setback) {
  const scene = createDisabledVehicleDemoScene();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  if (setback !== undefined) scene.manifest.closed_loop.signal_stop_setback_m = setback;
  const { map } = scene;
  map.lanes.find(row => row.id === "next").successors = ["signal-exit"];
  map.lanes.push({ id: "signal-exit", centerline_m: [[163, 3.5, 0], [220, 3.5, 0]], width_m: 3.5, allowed_types: ["car"], successors: [] });
  map.movements = [{ id: "controlled", incoming_lane_id: "next", outgoing_lane_id: "signal-exit", path_m: [[160, 3.5, 0], [163, 3.5, 0]] }];
  map.stop_lines = [{ id: "stop", lane_id: "next", line_m: [[160, 2.5, 0], [160, 4.5, 0]] }];
  map.signal_groups = [{ id: "phase", movement_ids: ["controlled"], stop_line_ids: ["stop"] }];
  scene.signalIntervals = [{ signal_group_id: "phase", state: "green", tick: 0, until_tick: 2, source: "test" },
    { signal_group_id: "phase", state: "red", tick: 2, until_tick: 40, source: "test" }];
  return scene;
}

// R35, mechanism "I4 oracleEntry admission": the vehicle named by `id` enters at `speed`, `front` metres along its lane at `tick`, whatever the constraint
// in front of it (the diagnostic oracle admission of field-replay-oracle-v1). The other arrivals stay unless `only`. Returns the per-tick trace.
function oracleRun(legacy, build, { id, front, speed, tick, only = false, ticks = 40, extra }) {
  const scene = build();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  Object.assign(scene.manifest.closed_loop, { admission: "field-replay-oracle-v1", diagnostic_only: true });
  scene.arrivals = scene.arrivals.filter(row => !only || row.id === id).map(row => row.id !== id ? row :
    ({ ...row, tick, entry_front_s_m: front, entry_speed_mps: speed, desired_mps: Math.max(row.desired_mps ?? 8, speed) }));
  extra?.(scene);
  const world = new CorridorWorld();
  world.reset(scene);
  return trace(world, Array.from({ length: ticks }, () => world.step()), [id]);
}

function signalRun(legacy, setback, front) {
  const world = new CorridorWorld();
  world.reset(signalScene(legacy, setback));
  const frames = [world.step({ target_tick: 1, arrivals: [demoArrival("next", "next", front)].map(row => ({ ...row, end_lane_id: "signal-exit" })) }),
    ...Array.from({ length: 6 }, (_, index) => world.step({ target_tick: index + 2 }))];
  return trace(world, frames, ["next"]);
}

// Task 7C (U9): the merge guard and path conflicts of the corridor-merge-guard and corridor-path-conflicts tests, copied so the cases import no test file.
function mergeScene(legacy, policy) {
  const lane = (id, centerline_m, successors) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  return { manifest: { schema_version: "0.1", scenario_id: "merge-guard", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 300, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: legacy } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("main", [[0, 0, 0], [30, 0, 0]], ["out"]), lane("feeder", [[30, -30, 0], [30, 0, 0]], ["out"]),
    lane("out", [[30, 0, 0], [100, 0, 0]], [])], movements: [], stop_lines: [], signal_groups: [],
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode: "approach_following", approach_following_brake_envelope: policy }] },
  arrivals: [] };
}

function pathScene(legacy) {
  const lane = (id, centerline_m) => ({ id, centerline_m, allowed_types: ["car"], successors: [] });
  const section = id => ({ lane_id: id, start_s_m: 26, end_s_m: 34 });
  return { manifest: { schema_version: "0.1", scenario_id: "path-conflict", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: legacy } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("main", [[-30, 0, 0], [30, 0, 0]]), lane("cross", [[0, -30, 0], [0, 30, 0]])], movements: [],
    stop_lines: [], signal_groups: [], path_conflicts: [{ id: "crossing", paths: [[section("main")], [section("cross")]] }] }, arrivals: [] };
}

/** The world cases, keyed by the OVERRUN_CLASSES key they exercise. Each takes the flag set ("off" or "pre-g27") and returns a trace. */
export const WORLD_CASES = Object.freeze({
  // a car restored at 10 m/s, 9.05 m behind a stopped leader (4 m/s2 needs 12.5 m)
  "leaderWaitReason:queue": legacy => restoredRun(legacy, [restored("leader", "road", 100 - HALF, 0), restored("follower", "road", 86, 10)], 14, ["leader", "follower"]),
  // a car restored at 10 m/s, 0.3 m before the end of a lane whose successor is closed from tick 1 (a scheduled closure: a rule line)
  "closedGate:closure": legacy => restoredRun(legacy, [restored("solo", "road", 100 - HALF - 0.3, 10)], 4, ["solo"]),
  // a car admitted at 8 m/s with 0.05 m left to the end of a route whose receiving group has no slot (the end of the world)
  "room:boundary_queue": legacy => {
    const scene = createDisabledVehicleDemoScene();
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    const world = new CorridorWorld();
    world.reset(scene);
    const frames = [
      world.step({ target_tick: 1, arrivals: ["ground", "next", "deck", "slope"].map(id => demoArrival(id, id, id === "slope" ? 160.4 : 159.95)) }),
      world.step({ target_tick: 2, receiving_groups: [{ id: "shared", slots: 1, agent_ids: ["ground", "next"] }, { id: "independent", slots: 1, agent_ids: ["deck"] }] }),
      world.step({ target_tick: 3, receiving_slots: 1 }), world.step({ target_tick: 4, receiving_groups: [] }), world.step({ target_tick: 5, receiving_slots: 1 }),
    ];
    return trace(world, frames, ["next", "slope"]);
  },
  // a car admitted at 8 m/s on a green that turns red the next tick, 1.1 m before the stop line (it needs 8 m)
  "closedGate:signal": legacy => signalRun(legacy, undefined, 158.9),
  // the same red with a 3 m stop-line setback (signal_stop_setback_m): the car is 1.5 m before the setback line it must stop at
  "signalSetbackGate:signal": legacy => signalRun(legacy, 3, 153.5),
  // a car admitted at 6 m/s 1.7 m before a stop sign line (4 m/s2 needs 4.5 m)
  "requiredStopReason:stop_sign": legacy => oracleRun(legacy, () => createStopComplianceScenario("signed-compliant"),
    { id: "minor-0", front: 43, speed: 8, tick: 1, only: true, ticks: 14 }),
  // a car admitted at 6 m/s 4.8 m before an unsignalized-junction stop line
  "requiredStopReason:junction_stop": legacy => oracleRun(legacy, () => createJunctionCongestionScenario("fixed"),
    { id: "north-0", front: 170, speed: 6, tick: 1, only: true, ticks: 16 }),
  // a car admitted at 6 m/s 4 m before the line where a right turn on red must stop first
  "requiredStopReason:right_turn_on_red_stop": legacy => oracleRun(legacy, () => createRightTurnOnRedScenario("california-circular"),
    { id: "turn-priority-car", front: 38, speed: 6, tick: 1, only: true, ticks: 16 }),
  // a car admitted at 6 m/s 1 m before a level crossing whose train warning began at tick 3
  "closedGate:rail_crossing": legacy => oracleRun(legacy, () => {
    const scene = createRailCrossingScene([{ id: "train", warning_tick: 3, enter_tick: 6, exit_tick: 40, reopen_tick: 45 }]);
    scene.arrivals = [{ id: "v", type: "car", tick: 10, start_lane_id: "before", end_lane_id: "after", entry_front_s_m: 29, entry_speed_mps: 6, desired_mps: 6 }];
    return scene;
  }, { id: "v", front: 29, speed: 6, tick: 10, ticks: 16 }),
  // a car admitted at 4 m/s 0.5 m before a crossing entry that the signal preemption holds
  "closedGate:rail_pre_signal": legacy => oracleRun(legacy, () => createRailEntryHoldDemo(true), { id: "late-car", front: 29.5, speed: 4, tick: 24, only: true, ticks: 34 }),
  // two cars meet at a one-lane neck: the later one is admitted at 6 m/s 4 m before its yield line (uncontrolled), then the same with a portable signal
  "singleLaneSetbackGate:single_lane_yield": legacy => oracleRun(legacy, () => createNarrowRoadDemo("meeting"), { id: "far", front: 48, speed: 6, tick: 2, ticks: 24 }),
  "singleLaneSetbackGate:single_lane_control": legacy => oracleRun(legacy, () => createNarrowRoadDemo("meeting"),
    { id: "far", front: 48, speed: 6, tick: 5, ticks: 24, extra: scene => { scene.map.single_lane_sections[0].control_source = "portable_signal"; } }),
  "gateAhead:single_lane_control": legacy => oracleRun(legacy, () => createNarrowRoadDemo("meeting"),
    { id: "far", front: 51, speed: 9, tick: 20, ticks: 40, extra: scene => Object.assign(scene.map.single_lane_sections[0], { control_source: "portable_signal", yield_setback_m: 0 }) }),
  // a minor-road car admitted at 6 m/s before a yield line while priority traffic is in the junction
  "priorityYieldGate:yield": legacy => oracleRun(legacy, () => createPermissiveGreenDemo("permissive"), { id: "minor", front: 41.2, speed: 6, tick: 1, ticks: 16 }),
  // a priority-road car admitted at 6 m/s before an entry that an owner of a conflicting movement holds
  "gateAhead:conflict": legacy => oracleRun(legacy, () => createPermissiveGreenDemo("permissive"), { id: "major", front: 51.2, speed: 6, tick: 21, ticks: 36 }),
  // a bus admitted at 6 m/s 4 m before the station stop of a dedicated bus lane
  "room:transit_stop": legacy => oracleRun(legacy, () => createArterialTransitScene("dedicated-aligned"), { id: "service-bus-0", front: 144, speed: 6, tick: 12, only: true, ticks: 30 }),
  // a feeder car restored at 8 m/s, 1.5 m before the hold line of an approach-following merge whose reservation its rival (0.1 m past the line, at rest)
  // already owns. 7C fixer Q (C-AP2): the rival is an existing occupant, so the zone is occupied and C-AP2 leaves it unchanged. With the rival exactly on
  // its line (front 15) the zone has no occupant, the unstoppable arrival is the step-start winner and its overrun is named merge_yield (the T2 twin is
  // corridor-merge-guard "a free merge keeps an already committed arrival ahead of a stopped rival (g27-1b)")
  "room:merge_queue": legacy => {
    const world = new CorridorWorld();
    const car = (id, lane_id, front, speed_mps, start_lane_id) => ({ id, lane_id, s_m: front - HALF, speed_mps, start_lane_id, type: "car", tick: 1, desired_mps: 10, wait_reason: null });
    world.restoreFlow(mergeScene(legacy, "same_approach"), { tick: 1, start_lane_id: "main", end_lane_id: "out", pending: [],
      active: [car("rival", "main", 15.1, 0), car("committed", "feeder", 13.5, 8, "feeder")] });
    return trace(world, Array.from({ length: 8 }, () => world.step()), ["rival", "committed"]);
  },
  // a main-road car restored at 8 m/s, 0.5 m before a path-conflict region whose other side owns it
  "room:path_conflict": legacy => {
    const world = new CorridorWorld();
    const row = (id, position) => ({ id, type: "car", tick: 1, desired_mps: 10, start_lane_id: id, end_lane_id: id, route_lane_ids: [id], position, speed_mps: 8, wait_reason: null });
    world.restoreExactFlow(pathScene(legacy), { version: 1, tick: 1, reserved_ids: ["main", "cross"], closed_lane_ids: [], pending: [], active: [row("main", 25.5), row("cross", 30)] });
    return trace(world, Array.from({ length: 8 }, () => world.step()), ["main", "cross"]);
  },
  // five cars queue for a signal and the receiving lane's storage closes ahead of the later ones: a rule line (the movement entry), model onset
  "canReceive:downstream_queue": legacy => {
    const scene = queueDischargeScene({ cross: false, credit: false, exitLength: 87.36 });
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    scene.manifest.closed_loop.following = "leader-braking-v1";
    const [west, east] = scene.map.lanes;
    west.centerline_m[0][0] = -68.71;
    east.centerline_m = [[8.29, 0, 0], [95.65, 0, 0]];
    scene.map.movements[0].path_m[1][0] = 8.29;
    scene.arrivals = Array.from({ length: 5 }, (_, index) => ({ id: `main-${index}`, tick: 1 + index * 2, type: "car", start_lane_id: "west", end_lane_id: "east",
      entry_front_s_m: 50 - index * 8, entry_speed_mps: 0, desired_mps: 12 }));
    const world = new CorridorWorld();
    world.reset(scene);
    return trace(world, Array.from({ length: 130 }, () => world.step()), scene.arrivals.map(row => row.id));
  },
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Task 7C (U8, census table 4): the exogenous onsets of a constraint that appears under a vehicle that has already driven, and the red that does not count.

const SCENARIOS = { closureAtK: legacy => {
  // a car restored at 10 m/s with a feasible approach to the lane end; the successor's closure interval begins at tick 5 when 9 m are left (12.5 m needed)
  const scene = closedRoad(legacy);
  scene.closures = [{ lane_id: "out", tick: 5, until_tick: 100 }];
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "road", end_lane_id: "out", pending: [], active: [restored("solo", "road", 88 - HALF, 10)] });
  return trace(world, Array.from({ length: 25 }, () => world.step()), ["solo"]);
},
// a car admitted at 8 m/s with a slot beyond the route end; the slot is withdrawn at tick 32, when it cannot stop at the end any more
slotDrop: legacy => {
  const scene = createDisabledVehicleDemoScene();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = Array.from({ length: 50 }, (_, index) => world.step({ target_tick: index + 1, receiving_slots: index + 1 >= 32 ? 0 : 1,
    ...(index === 0 && { arrivals: [{ ...demoArrival("car", "ground", 130), entry_speed_mps: 8, desired_mps: 8 }] }) }));
  return trace(world, frames, ["car"]);
},
// the same car with a settled object injected on its lane at tick 12, 5.7 m ahead of its front (8 m needed)
objectInjection: legacy => {
  const scene = createDisabledVehicleDemoScene();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const crate = { id: "crate", kind: "debris", physics_state: "settled", position_m: [55, 0, 0], velocity_mps: [0, 0, 0], yaw_rad: 0, length_m: 1, width_m: 1, height_m: 1, mass_kg: 20 };
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = Array.from({ length: 30 }, (_, index) => world.step({ target_tick: index + 1,
    ...(index === 0 && { arrivals: [{ ...demoArrival("car", "ground", 40), entry_speed_mps: 8, desired_mps: 8 }] }), ...(index + 1 === 12 && { physics: { objects: [crate] } }) }));
  return trace(world, frames, ["car"]);
},
// an oracle admission into a stop line that is already red: the state is imported, so the red it cannot stop for is exogenous (a restore twin)
redAdmitted: legacy => {
  const scene = signalScene(legacy);
  Object.assign(scene.manifest.closed_loop, { admission: "field-replay-oracle-v1", diagnostic_only: true });
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = [world.step({ target_tick: 1 }), world.step({ target_tick: 2 }),
    world.step({ target_tick: 3, arrivals: [demoArrival("next", "next", 158.9)].map(row => ({ ...row, end_lane_id: "signal-exit", entry_speed_mps: 8, desired_mps: 8 })) }),
    ...Array.from({ length: 6 }, (_, index) => world.step({ target_tick: index + 4 }))];
  return trace(world, frames, ["next"]);
} };
export const U8_CASES = Object.freeze(SCENARIOS);

// Task 7C (C7-3): a body binds before the merge line. The follower is restored at 10 m/s, 3 m into the approach; the leader stands 4 m before the hold line.
export const U9_CASES = Object.freeze({
  nearerBody: legacy => {
    const world = new CorridorWorld();
    const car = (id, lane_id, s_m, speed_mps, start_lane_id) => ({ id, lane_id, s_m, speed_mps, start_lane_id, type: "car", tick: 1, desired_mps: 10, wait_reason: null });
    world.restoreFlow(mergeScene(legacy, "same_approach"), { tick: 1, start_lane_id: "main", end_lane_id: "out", pending: [],
      active: [car("leader", "main", 12, 0, "main"), car("follower", "main", 3, 10, "main"), car("rival", "feeder", 3, 0, "feeder")] });
    return trace(world, Array.from({ length: 12 }, () => world.step()), ["leader", "follower", "rival"]);
  },
});

// Task 7C (C7-3, ruling 1b-AF). The path-conflict fixture of corridor-path-conflicts.test.mjs: `main` (8 m/s, 0.1 m before the region) has a queue ahead and cannot clear the
// conflict, so plan() blocked it and it cannot stop; `cross` is 12 m before the region and not yet a contender. An empty region, one overrunner: it takes the path side and the
// other approach yields under its existing rule.
const pathRows = (positions, order) => order.map(id => ({ id, type: "car", tick: 1, desired_mps: 10, start_lane_id: id === "queue" || id === "owner" ? "main" : id,
  end_lane_id: id === "queue" || id === "owner" ? "main" : id, route_lane_ids: [id === "queue" || id === "owner" ? "main" : id], position: positions[id],
  speed_mps: id === "queue" ? 0 : 8, wait_reason: null }));
function pathRun(legacy, positions, order, ticks) {
  const world = new CorridorWorld();
  world.restoreExactFlow(pathScene(legacy), { version: 1, tick: 1, reserved_ids: order, closed_lane_ids: [], pending: [], active: pathRows(positions, order) });
  return trace(world, Array.from({ length: ticks }, () => world.step()), order);
}
export const Q2_CASES = Object.freeze({
  tieForward: legacy => tiePair(legacy, false),
  tieReversed: legacy => tiePair(legacy, true),
  emptyRegionPath: legacy => pathRun(legacy, { main: 25.9, cross: 14, queue: 36 }, ["main", "cross", "queue"], 14),
  // vehicles that cannot stop overrun one region in one tick: the input order must not matter
  pathForward: legacy => pathRun(legacy, { main: 25.9, cross: 25.9, queue: 36 }, ["main", "cross", "queue"], 6),
  pathReversed: legacy => pathRun(legacy, { main: 25.9, cross: 25.9, queue: 36 }, ["cross", "main", "queue"], 6),
  ownerForward: legacy => pathRun(legacy, { main: 25.9, cross: 25.9, owner: 33.9, queue: 42 }, ["owner", "main", "cross", "queue"], 4),
  ownerReversed: legacy => pathRun(legacy, { main: 25.9, cross: 25.9, owner: 33.9, queue: 42 }, ["queue", "cross", "main", "owner"], 4),
  mergeForward: legacy => mergePair(legacy, false),
  mergeReversed: legacy => mergePair(legacy, true),
});

function mergePair(legacy, reversed) {
  const world = new CorridorWorld();
  const scene = mergeScene(legacy, undefined);
  scene.map.merge_zones[0] = { target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode: "predictive_zipper" };
  const car = (id, lane_id, s_m, start_lane_id) => ({ id, lane_id, s_m, speed_mps: 10, start_lane_id, type: "car", tick: 1, desired_mps: 10, wait_reason: null });
  const rows = [car("a-main", "main", 12.15, "main"), car("b-feeder", "feeder", 12.55, "feeder")];
  world.restoreFlow(scene, { tick: 1, start_lane_id: "main", end_lane_id: "out", pending: [], active: reversed ? rows.toReversed() : rows });
  return trace(world, Array.from({ length: 12 }, () => world.step()), ["a-main", "b-feeder"]);
}

// ruling 1b-AG: an exclusive merge (no nomination), two cars at 10 m/s that cannot stop, equal request ticks: the lower id owns the reservation in either input order
function tiePair(legacy, reversed) {
  const world = new CorridorWorld();
  const scene = mergeScene(legacy, undefined);
  scene.map.merge_zones[0] = { target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode: "exclusive" };
  const car = (id, lane_id, s_m, start_lane_id) => ({ id, lane_id, s_m, speed_mps: 10, start_lane_id, type: "car", tick: 1, desired_mps: 10, wait_reason: null });
  const rows = [car("a-main", "main", 12.4, "main"), car("b-feeder", "feeder", 12.4, "feeder")];
  world.restoreFlow(scene, { tick: 1, start_lane_id: "main", end_lane_id: "out", pending: [], active: reversed ? rows.toReversed() : rows });
  return trace(world, Array.from({ length: 12 }, () => world.step()), ["a-main", "b-feeder"]);
}
