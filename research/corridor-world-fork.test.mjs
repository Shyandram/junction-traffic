// G27 1b C-MZ1 rev 5.1 D1: the coverage gate of the whole-world fork (spec 4.2 item 1, "Fork coverage by feature class", "Coverage gate"; A16 (2), (9); K9, K12).
// Per covered class: a fixture where fork-then-step equals step bit for bit (every serialized frame, and the world's data state) for K_max = 30 s, with the fork
// stepped before, after and interleaved with its origin, and an untouched control world as the reference. Plus: independence under a different input, the
// one-shot ledger, refusals for uncovered classes (two static, one from live state), and the field audit (every private field has a fork rule and is assigned).
// Both backends: JS (JUNCTION_NATIVE_CORE unset) and native (JUNCTION_NATIVE_CORE set to the built addon); the fork itself is JS state, the step runs on the backend.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CorridorForkRefused, CorridorWorld, FORK_CLASSES, FORK_COVERED, FORK_FIELDS, FORK_PREPARED } from "./corridor-world.mjs";
import { actionsFor, corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { K_MAX_SECONDS } from "./corridor-merge-envelopes.mjs";
import { oracleSceneJson } from "./corridor-merge-oracle.mjs";
import { createDisabledVehicleDemoScene, demoArrival, DEMO_CLEAR_TICK, DEMO_CONTACT, DEMO_SETTLED } from "./corridor-disabled-vehicle-demo.mjs";
import { createDriverResponseScenario } from "./corridor-driver-response-demo.mjs";
import { createEmergencyDemoReplay } from "./corridor-emergency-demo.mjs";
import { createIncidentRecoveryReplay } from "./corridor-incident-recovery-demo.mjs";
import { createJunctionCongestionScenario } from "./corridor-junction-congestion-demo.mjs";
import { createNarrowRescueReplay } from "./corridor-narrow-rescue-demo.mjs";
import { createNarrowRoadDemo } from "./corridor-narrow-road-demo.mjs";
import { createPassingBayScene } from "./corridor-passing-bay-demo.mjs";
import { createRailCrossingDemo, createRailCrossingScene, createRailEntryHoldDemo } from "./corridor-rail-crossing-demo.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { createRoadsideDemoScenario } from "./corridor-roadside-demo.mjs";
import { createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { createTaiwanJunctionDemoScenario } from "./corridor-taiwan-junction-demo.mjs";
import { createArterialTransitScene } from "./corridor-transit-demo.mjs";
import { createQueueWaitingAreaScenario, createWaitingAreaScenario } from "./corridor-waiting-area-demo.mjs";
import { createWaitingTransferScenario } from "./corridor-waiting-transfer-demo.mjs";
import { nativeCore } from "../physics/native-core.js";

const DT = 0.1;
const K_MAX = Math.ceil(K_MAX_SECONDS / DT); // 300 steps at the engine's 0.1 s
const byId = (a, b) => (a.id < b.id ? -1 : Number(a.id !== b.id));
const serialize = frame => JSON.stringify(frame);

/**
 * The gate for one fixture: `make()` builds the world at step 0, `actions(i, previous)` the input of step i (previous: the last frame or null).
 * For each fork step s: A advanced s steps, B = A.fork(). Then B steps K_MAX steps first, A afterwards, and C (never forked) is the reference.
 * Asserts B == C and A == C frame by frame, and equal data state at the end. One fork point also interleaves A and a second fork step by step.
 */
function gate(t, { make, actions, forkAt, steps = K_MAX, expectClasses = [], onFork }) {
  const advance = (world, from, count, previous = null, frames = []) => {
    for (let i = from; i < from + count; i++) {
      previous = world.step(actions(i, previous));
      frames.push(serialize(previous));
      if (previous.done) break;
    }
    return { previous, frames };
  };
  for (const s of forkAt) {
    const origin = make();
    const before = advance(origin, 0, s);
    const coverage = origin.forkCoverage();
    assert.deepEqual(coverage.uncovered, [], `fork at ${s}: no uncovered class (${JSON.stringify(coverage.reasons)})`);
    for (const klass of expectClasses) assert.ok(coverage.present.includes(klass), `fork at ${s}: class ${klass} present (${coverage.present})`);
    const fork = origin.fork();
    onFork?.(origin, fork, s);
    assert.equal(fork.forkOrigin().tick, origin.forkStateForTest().tick);
    assert.deepEqual(fork.forkOrigin().classes, coverage.present);
    const forkRun = advance(fork, s, steps, before.previous);
    const originRun = advance(origin, s, steps, before.previous);
    const control = make();
    const controlBefore = advance(control, 0, s);
    const controlRun = advance(control, s, steps, controlBefore.previous);
    assert.deepEqual(controlBefore.frames, before.frames, `fork at ${s}: the prefix is deterministic`);
    assert.ok(controlRun.frames.length === steps || controlRun.previous?.done, `fork at ${s}: the fixture runs ${steps} steps (ran ${controlRun.frames.length})`);
    for (const [index, frame] of controlRun.frames.entries()) {
      assert.equal(forkRun.frames[index], frame, `fork at ${s}: fork-then-step equals step at step ${s + index}`);
      assert.equal(originRun.frames[index], frame, `fork at ${s}: stepping the fork first leaves the origin unchanged at step ${s + index}`);
    }
    assert.equal(forkRun.frames.length, controlRun.frames.length);
    assert.deepStrictEqual(fork.forkStateForTest(), control.forkStateForTest(), `fork at ${s}: data state after ${steps} steps`);
    assert.deepStrictEqual(origin.forkStateForTest(), control.forkStateForTest(), `fork at ${s}: origin data state after ${steps} steps`);
  }
  // interleaved: origin and fork alternate step by step (no shared mutable object between two steps of either)
  const s = forkAt.at(-1);
  const origin = make();
  const before = advance(origin, 0, s);
  const fork = origin.fork();
  const control = make();
  let previousControl = advance(control, 0, s).previous;
  let previousOrigin = before.previous, previousFork = before.previous;
  for (let i = s; i < s + steps; i++) {
    previousFork = fork.step(actions(i, previousFork));
    previousOrigin = origin.step(actions(i, previousOrigin));
    previousControl = control.step(actions(i, previousControl));
    const reference = serialize(previousControl);
    assert.equal(serialize(previousFork), reference, `interleaved fork at ${s}: step ${i}`);
    assert.equal(serialize(previousOrigin), reference, `interleaved origin at ${s}: step ${i}`);
    if (previousControl.done) break;
  }
  t.diagnostic(`backend ${nativeCore ? "native" : "js"}; fork points ${forkAt.join(", ")}; ${steps} steps each; classes at the last fork point: ${control.forkCoverage().present.join(", ")}`);
}

// --- fixtures -----------------------------------------------------------------------------------------------------------------------------------------------------
const manifest = (id, closedLoop, duration = 700) => ({ schema_version: "0.1", scenario_id: id, site_id: "synthetic", coordinate_frame: { axes: "ENU" },
  step_ns: 100_000_000, duration_ticks: duration, closed_loop: { model: "lane-following-v1", behaviour_legacy: "off", ...closedLoop } });
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
const emptyControls = { movements: [], stop_lines: [], signal_groups: [] };

// core flow: a synchronous boundary, external arrivals over time, a scheduled closure of the downstream lane (queue, lane_closed / lane_reopened), speed caps
function coreFlowWorld() {
  const world = new CorridorWorld();
  world.reset({ manifest: manifest("fork-core", { external_flow: true, boundary_exchange: "synchronous-v1" }, 520),
    map: { topology_version: "connected-3d-v1", lanes: [lane("a", [[0, 0, 0], [120, 0, 0]], ["b"]), lane("b", [[120, 0, 0], [320, 0, 0]])], ...emptyControls },
    closures: [{ lane_id: "b", tick: 60, until_tick: 140 }], arrivals: [] });
  return world;
}
const coreFlowActions = (i, previous) => {
  const tick = i + 1;
  const arrivals = tick % 9 === 1 && tick < 420 ? [{ id: `v${tick}`, type: "car", desired_mps: 9 + (tick % 4), start_lane_id: "a", end_lane_id: "b",
    entry_front_s_m: 10, entry_speed_mps: 6 }] : [];
  const capped = previous?.observation.agents.find(agent => agent.id === "v10");
  return { target_tick: tick, arrivals, ...(capped && tick >= 170 && tick < 200 && { speed_caps: [{ agent_id: "v10", max_speed_mps: 2 }] }) };
};

// longitudinal internals: a standing platoon released at once (leader-braking following, low-speed headway, opening acceleration)
function longitudinalWorld() {
  const world = new CorridorWorld();
  world.reset({ manifest: manifest("fork-longitudinal", { external_flow: true, boundary_exchange: "synchronous-v1", following: "leader-braking-v1",
    leader_low_speed_headway: { headway_s: 0.6, full_headway_speed_mps: 3 },
    leader_opening_acceleration: { full_acceleration_speed_mps: 3, gap_scale_m: 0.6, opening_preview_s: 0.5, lookahead_m: 20 } }, 520),
  map: { topology_version: "connected-3d-v1", lanes: [lane("road", [[0, 0, 0], [600, 0, 0]])], ...emptyControls }, arrivals: [] });
  return world;
}
const longitudinalActions = i => {
  const tick = i + 1;
  const arrivals = tick === 1 ? [0, 1, 2, 3, 4, 5].map(k => ({ id: `p${k}`, type: "car", desired_mps: 11 - k * 0.3, start_lane_id: "road", end_lane_id: "road",
    entry_front_s_m: 120 - k * 6.8, entry_speed_mps: 0 })) : [];
  // the head is held until tick 80, then slows again briefly (a stop-and-go wave through the platoon)
  const caps = tick > 1 && (tick < 80 || (tick >= 150 && tick < 175)) ? [{ agent_id: "p0", max_speed_mps: tick < 80 ? 0 : 1 }] : [];
  return { target_tick: tick, arrivals, ...(caps.length && { speed_caps: caps }) };
};

// signals and stop lines + queue start + demand (a rule-controlled corridor: scheduled arrivals, no external flow) + a movement
const signalScenario = () => ({
  manifest: manifest("fork-signal", { queue_start_response: { mode: "signal_queue", seed: 7, distance_m: 40, by_type_s: { car: [1.5, 3.5] } } }, 720),
  map: { topology_version: "connected-3d-v1",
    lanes: [lane("west", [[-65, 0, 0], [-5, 0, 0]], ["east"]), lane("east", [[5, 0, 0], [200, 0, 0]])],
    movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] }],
    stop_lines: [{ id: "west-stop", lane_id: "west", line_m: [[-5, -1.5, 0], [-5, 1.5, 0]] }],
    signal_groups: [{ id: "west-light", movement_ids: ["through"], stop_line_ids: ["west-stop"] }] },
  signalIntervals: [["red", 0, 150], ["green", 150, 250], ["yellow", 250, 280], ["red", 280, 380], ["green", 380, 520], ["yellow", 520, 550], ["red", 550, 620],
    ["green", 620, 730]].map(([state, tick, until_tick]) => ({ signal_group_id: "west-light", tick, until_tick, state, source: "fixture" })),
  arrivals: Array.from({ length: 30 }, (_, k) => ({ id: `s${k}`, tick: 1 + k * 10, type: "car", start_lane_id: "west", end_lane_id: "east", desired_mps: 10 })),
});
function signalWorld() {
  const world = new CorridorWorld();
  world.reset(signalScenario());
  return world;
}

// merge state: corpus scenes (restored external flow with a merge zone), stepped long enough for K_max after the last fork point
const corpus = corpusScenes({ tier: "full", raw: true });
function corpusWorld(row) {
  const world = new CorridorWorld();
  const rows = initialRows(row);
  world.restoreFlow(corpusSceneJson({ ...row, steps: 500 }), { tick: 1, start_lane_id: rows[0].start_lane_id, end_lane_id: row.layout === "double" ? "out2" : "out",
    active: rows, pending: [] });
  return world;
}
const corpusActions = row => (i, previous) => actionsFor(row.actions, i, previous ? previous.observation.agents.toSorted(byId) : null);

// lane changes and lateral filtering: a dashed car zone (required transfers to a ramp, merge-before-the-end changes), a solid motorcycle zone (slower-leader trigger,
// prohibited crossing drawn per rider), a temporary marking that activates and releases, a merge zone at the outlet, and a filtering street with slow cars
function lateralScenario() {
  const lane = (id, centerline_m, successors = [], extra = {}) => ({ id, centerline_m, successors, width_m: 3.5, allowed_types: ["car", "motorcycle"], ...extra });
  const lane_change_zones = [
    { id: "car-dashed", source_lane_id: "aux", target_lane_id: "main", source_s_m: [20, 188], target_s_m: [40, 208], source: "fixture dashed marking", allowed_types: ["car"] },
    { id: "bike-solid", source_lane_id: "aux", target_lane_id: "main", source_s_m: [20, 188], target_s_m: [40, 208], source: "fixture solid marking",
      allowed_types: ["motorcycle"], trigger: "slower-leader", prohibited_crossing: { seed: 51, willingness_probability: 0.6, marking_fraction: 0.5 } }];
  const map = { topology_version: "connected-3d-v1", lanes: [lane("aux", [[0, 0, 0], [220, 0, 0], [260, 3.5, 0]], ["out"]),
    lane("main", [[-20, 3.5, 0], [260, 3.5, 0]], ["out", "ramp"]), lane("out", [[260, 3.5, 0], [320, 3.5, 0]]), lane("ramp", [[260, 3.5, 0], [320, 12, 0]]),
    lane("street", [[0, 60, 0], [140, 60, 0]], ["exit"], { width_m: 4.5, filtering: { width_m: 4.5, side: "right", start_s_m: 9, end_s_m: 120 } }),
    lane("exit", [[140, 60, 0], [170, 60, 0]])], ...emptyControls,
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["aux", "main"], hold_distance_m: 45 }], lane_change_zones,
  lane_change_restrictions: [{ id: "work", zone_id: "bike-solid", tick: 250, until_tick: 330, source: "fixture work zone" }] };
  const arrival = (id, tick, type, start, s, speed, end = "out") => ({ id, tick, type, start_lane_id: start, end_lane_id: end, entry_front_s_m: s,
    entry_speed_mps: speed, desired_mps: speed });
  const arrivals = [];
  for (let i = 0; i < 6; i++) {
    const tick = 1 + i * 110;
    arrivals.push(arrival(`rider-${i}`, tick, "motorcycle", "aux", 32, 8), arrival(`leader-${i}`, tick, "car", "aux", 51, 5),
      arrival(`ramp-${i}`, tick + 40, "car", "aux", 12, 9, "ramp"), arrival(`main-${i}`, tick + 20, "car", "main", 10, 12),
      { id: `slow-${i}`, tick: 1 + i * 150, type: "car", start_lane_id: "street", end_lane_id: "exit", desired_mps: 1.7 },
      { id: `bike-${i}`, tick: 50 + i * 150, type: "motorcycle", start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 });
  }
  return { manifest: manifest("fork-lateral", {}, 1000), map, arrivals };
}
function lateralWorld() {
  const world = new CorridorWorld();
  world.reset(lateralScenario());
  return world;
}

// roadside and transit stops, facilities: the engine's own demo scenes (run with behaviour_legacy "off"), plus a small parking lot whose exit lane is closed
const legacyOff = scenario => ({ ...scenario, manifest: { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, behaviour_legacy: "off" } } });
const worldOf = build => () => {
  const world = new CorridorWorld();
  world.reset(legacyOff(build()));
  return world;
};
function parkingScenario() {
  const parkingLane = (id, from, to, successors = []) => ({ id, centerline_m: [from, to], successors, allowed_types: ["car", "motorcycle"] });
  const visit = (id, tick, release_tick) => ({ id, type: "car", tick, start_lane_id: "in", end_lane_id: "in", desired_mps: 6,
    parking: { facility_id: "lot", dwell_ticks: 20, release_tick, exit_end_lane_id: "street" } });
  return { manifest: manifest("fork-parking", {}, 700),
    map: { topology_version: "connected-3d-v1", ...emptyControls,
      lanes: [parkingLane("in", [0, 0, 0], [30, 0, 0]), parkingLane("out", [30, 4, 0], [45, 4, 0], ["street"]), parkingLane("street", [45, 4, 0], [120, 4, 0])] },
    arrivals: [visit("a", 1, 200), visit("b", 1, 200), visit("c", 40, 260), visit("d", 90, 0), visit("e", 150, 330)],
    parking: { facilities: [{ id: "lot", entry_lane_id: "in", exit_lane_id: "out", capacity: 2, entry_gates: 1, entry_service_ticks: 15, exit_gates: 1,
      exit_service_ticks: 10 }], initial_parked: [{ id: "initial", type: "car", facility_id: "lot", release_tick: 90, exit_end_lane_id: "street", desired_mps: 6 }] },
    closures: [{ lane_id: "out", tick: 0, until_tick: 180 }] };
}

// driver response, delayed sensors: a driver who notices a red-light runner through a visibility observer (with an attention gap) and responds after a
// reaction delay, a following car, and two range sensors whose captures are delivered late (a radar mounted on the driver's car, a fixed lidar)
function driverScenario() {
  const scenario = legacyOff(createDriverResponseScenario({ condition: "distracted" }));
  scenario.range_sensors = { sensors: [
    { id: "car-radar", type: "radar", period_ticks: 1, latency_ticks: 3, range_m: 50, half_fov_rad: Math.PI / 3, mount: { agent_id: "ground-car", position_m: [2, 0, 0.8] } },
    { id: "pole-lidar", type: "lidar", period_ticks: 2, phase_tick: 1, latency_ticks: 4, range_m: 60, position_m: [-10, -8, 3], yaw_rad: Math.PI / 4,
      azimuths_rad: [-0.4, -0.2, 0, 0.2, 0.4] }] };
  return scenario;
}

// physical actors: each scene is driven by the external physics feed (step actions, the same for the origin, the fork and the control), except the first,
// where the engine's own contact resolution opens the incident. `log[i]` is the input of step i; a step without an entry advances one tick.
const replayOf = (build, log) => ({ make: () => {
  const world = new CorridorWorld();
  world.reset(build());
  return world;
}, actions: i => structuredClone(log[i] ?? { target_tick: i + 1 }) });
const tickLog = length => Array.from({ length }, (_, index) => ({ target_tick: index + 1 }));
const physicalScenes = {
  // the oracle's uncontrolled seam: no rule decides the merge, two cars touch (vehicle_contact at step 12 since F2 (C-CD1 all pairs; the 1-D path found it at 19): a contact incident, a road incident, exposure)
  contact: () => {
    const row = corpus.find(entry => entry.id === "c-cd1/exclusive/19");
    return { make: () => {
      const world = new CorridorWorld({ testUncontrolledSeams: true });
      const rows = initialRows(row);
      world.restoreFlow(oracleSceneJson({ ...row, steps: 500 }), { tick: 1, start_lane_id: rows[0].start_lane_id, end_lane_id: "out", active: rows, pending: [] });
      return world;
    }, actions: () => ({}), forkAt: [10, 12, 13, 60] };
  },
  // a contact with both bodies wholly inside a junction box (ruling 1b-AH, C-AH1): it blocks the movement (boxBlocks) and closes no lane range
  box: () => {
    const boxLane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
    const make = () => {
      const world = new CorridorWorld();
      world.reset({ manifest: manifest("fork-box", { following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1",
        admission: "field-replay-oracle-v1", diagnostic_only: true }, 400),
      map: { topology_version: "connected-3d-v1", lanes: [boxLane("in", 0, 60, ["out"]), boxLane("out", 72, 140, [])],
        movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] }], stop_lines: [], signal_groups: [] },
      arrivals: [] });
      return world;
    };
    const arrival = (id, entry, speed) => ({ id, type: "car", start_lane_id: "in", end_lane_id: "out", desired_mps: 10, entry_speed_mps: speed, entry_front_s_m: entry });
    // the leader is held once it stands in the box (its position never decreases after that, so the previous frame decides it)
    const actions = (i, previous) => {
      const tick = i + 1, leader = previous?.observation.agents.find(agent => agent.id === "leader");
      return { target_tick: tick, ...(tick === 1 && { arrivals: [arrival("leader", 40, 5)] }), ...(tick === 60 && { arrivals: [arrival("follower", 55, 10)] }),
        ...(leader && leader.position_m[0] >= 55 && { speed_caps: [{ agent_id: "leader", max_speed_mps: 0 }] }) };
    };
    const probe = make();
    let contact, previous = null;
    for (let i = 0; i < 120 && contact === undefined; i++) {
      previous = probe.step(actions(i, previous));
      if (previous.events.some(event => event.type === "vehicle_contact")) contact = i;
    }
    assert.ok(contact !== undefined, "the box scene has a contact");
    return { make, actions, forkAt: [contact - 1, contact, contact + 1, contact + 20] };
  },
  // a restore whose two vehicles overlap: an exogenous contact incident opened at the restore, its events pending until the first step (the one-shot)
  restore: () => {
    const scenario = { manifest: manifest("fork-restore", { external_flow: true }, 400), map: { topology_version: "connected-3d-v1", ...emptyControls, lanes: [
      { id: "in", centerline_m: [[0, 0, 0], [30, 0, 0]], successors: ["out"], allowed_types: ["car", "motorcycle"] },
      { id: "out", centerline_m: [[30, 0, 0], [30, 40, 0]], successors: [], allowed_types: ["car", "motorcycle"] }] },
    arrivals: [], closures: [{ lane_id: "in", tick: 5, until_tick: 13 }] };
    const flow = { tick: 12, start_lane_id: "in", end_lane_id: "out", active: [
      { id: "follower", type: "car", tick: 2, desired_mps: 7, lane_id: "in", s_m: 29, speed_mps: 0, wait_reason: "queue" },
      { id: "leader", type: "motorcycle", tick: 1, desired_mps: 8, lane_id: "out", s_m: 0.9, speed_mps: 2, wait_reason: null }],
    pending: [{ id: "queued-car", type: "car", tick: 7, desired_mps: 7, start_lane_id: "in" }] };
    return { make: () => {
      const world = new CorridorWorld();
      world.restoreFlow(structuredClone(scenario), structuredClone(flow));
      return world;
    }, actions: i => ({ arrivals: i % 20 === 5 && i < 300 ? [{ id: `late-${i}`, type: "car", desired_mps: 7, start_lane_id: "in", end_lane_id: "out" }] : [] }), forkAt: [0, 1, 30] };
  },
  // a bridge reported, closed, restricted, reclosed with vehicles on it (exposure, overruns), the debris closure shrunk to the span's first metre and
  // widened again while they are still on it (the (agent, incident) pairs keep the re-entry from being a second exposure), then cleared
  incident: () => {
    const { scenario, actions } = createIncidentRecoveryReplay("reclosure");
    const [debris] = actions[519].physics.road_incidents;
    actions[529].physics = { road_incidents: [{ ...debris, lane_ranges: [{ lane_id: "span", from_s_m: 0, to_s_m: 1 }] }] }; // the vehicles on the span leave it
    actions[534].physics = { road_incidents: [structuredClone(debris)] }; // and are inside it again: no second exposure
    return { ...replayOf(() => legacyOff(structuredClone(scenario)), actions), forkAt: [99, 125, 519, 521, 532, 560] };
  },
  // a wreck settles across two lanes after an object contact (disabled vehicle, blocked lanes), traffic queues and passes, the wreck is cleared at 240
  disabled: () => {
    const log = tickLog(500);
    log[0].arrivals = [demoArrival("wreck", "ground", 50), ...["ground", "next", "deck", "slope"].map(id => demoArrival(id, id))];
    log[1].physics = { disabled: [DEMO_SETTLED], contacts: [DEMO_CONTACT] };
    log[DEMO_CLEAR_TICK - 1].physics = { cleared: ["wreck"] };
    for (let k = 1; k < 30; k++) log[k * 15].arrivals = ["ground", "next", "deck"].map(id => demoArrival(`${id}-${k}`, id));
    return { ...replayOf(() => legacyOff(createDisabledVehicleDemoScene()), log), forkAt: [1, 2, 180] };
  },
  // an oil patch on two lanes (grip 0.25) from tick 15 to tick 220 under steady arrivals
  surface: () => {
    const log = tickLog(500);
    log[0].arrivals = ["ground", "next", "deck"].map(id => ({ ...demoArrival(id, id), desired_mps: 14, entry_speed_mps: 0 }));
    for (let k = 1; k < 25; k++) log[k * 15].arrivals = ["ground", "next"].map(id => ({ ...demoArrival(`${id}-${k}`, id), desired_mps: 14 }));
    log[14].physics = { surface_patches: [{ id: "spill", kind: "oil", min_m: [10, -1.25, -0.25], max_m: [85, 1.25, 0.25], grip_scale: 0.25 }] };
    log[219].physics = { cleared_surface_patches: ["spill"] };
    return { ...replayOf(() => legacyOff(createDisabledVehicleDemoScene()), log), forkAt: [14, 15, 100] };
  },
  // a mobility failure at tick 20: the car pulls over into a shoulder refuge and stops (vehicle_failure, vehicle_failure_stop at 161)
  failure: () => {
    const { scenario, actions } = createShoulderReentryScenario("open");
    actions[0].arrivals[0].route_lane_ids = ["approach", "mainline", "outlet"];
    scenario.map.emergency_pullovers = [{ id: "escape", entry_lane_id: "approach", refuge_lane_id: "shoulder", stop_front_s_m: 40 }];
    actions[19].vehicle_failures = [{ agent_id: actions[0].arrivals[0].id, max_speed_mps: 8 }];
    return { ...replayOf(() => legacyOff(structuredClone(scenario)), actions), forkAt: [19, 20, 155] };
  },
  // a physics takeover (moving at 16), a settled pose with a failed sensor component (17), the return to traffic (18), with a mounted radar delivered 2 ticks late
  takeover: () => {
    const { scenario, actions } = createShoulderReentryScenario("open");
    actions[0].arrivals[0].route_lane_ids = ["approach", "mainline", "outlet"];
    scenario.range_sensors = { sensors: [{ id: "recovery-radar", type: "radar", period_ticks: 1, latency_ticks: 2, range_m: 50,
      mount: { agent_id: "recovering", component_id: "front-radar", position_m: [1, 0, 1] } }] };
    const pose = { agent_id: "recovering", position_m: [147.75, -3.2, 0], yaw_rad: 0 };
    const log = actions.slice(0, 15);
    log[15] = { target_tick: 16, physics: { moving: [{ ...pose, velocity_mps: [0, 0, 0] }] } };
    log[16] = { target_tick: 17, physics: { disabled: [{ ...pose, damage: { disabled: true, components: [{ id: "front-radar", kind: "sensor", state: "failed", remaining_function: 0 }] } }] } };
    log[17] = { target_tick: 18, physics: { returned: [{ agent_id: "recovering", lane_id: "shoulder", s_m: 37.75 }] } };
    return { ...replayOf(() => legacyOff(structuredClone(scenario)), log), forkAt: [15, 16, 17, 40] };
  },
  // a detached wheel: moving (tick 2), settled on the ground lane (tick 3), cleared at 120; its parent disabled on the next lane, cleared at 200
  object: () => {
    const tire = { id: "loose-wheel", kind: "detached_component", physics_state: "moving", position_m: [14, 3.5, 0], velocity_mps: [0, -4, 0], yaw_rad: 0,
      length_m: 0.7, width_m: 0.25, height_m: 0.7, mass_kg: 18, source_agent_id: "damaged", source_component_id: "rear-wheel" };
    const log = tickLog(500);
    log[0].arrivals = [demoArrival("damaged", "next", 29.25), demoArrival("follower", "ground"), demoArrival("overpass", "deck")];
    log[1].physics = { disabled: [{ agent_id: "damaged", position_m: [27, 3.5, 0], yaw_rad: 0,
      damage: { disabled: true, components: [{ id: "rear-wheel", kind: "wheel", state: "detached" }] } }], objects: [tire] };
    log[2].physics = { objects: [{ ...tire, physics_state: "settled", position_m: [11, 0, 0], velocity_mps: [0, 0, 0] }] };
    log[119].physics = { cleared_objects: ["loose-wheel"] };
    log[199].physics = { cleared: ["damaged"] };
    for (let k = 1; k < 25; k++) log[k * 18].arrivals = ["ground", "deck"].map(id => demoArrival(`${id}-${k}`, id));
    return { ...replayOf(() => legacyOff(createDisabledVehicleDemoScene()), log), forkAt: [1, 2, 3, 30, 150] };
  },
  // a rider separated from a motorcycle (tick 2): airborne, then settled on the road (a pedestrian body), cleared at 150; the motorcycle disabled, cleared at 180
  rider: () => {
    const build = () => {
      const scenario = legacyOff(createDisabledVehicleDemoScene());
      scenario.map.lanes.find(row => row.id === "next").allowed_types.push("motorcycle");
      return scenario;
    };
    const log = tickLog(500), gravity = 9.81, startZ = 0.45, verticalSpeed = 3, dt = 0.1;
    const flight = (verticalSpeed + Math.sqrt(verticalSpeed ** 2 + 2 * gravity * startZ)) / gravity, vy = (0 - 3.5) / flight;
    log[0].arrivals = [{ ...demoArrival("bike", "next", 35.95), type: "motorcycle" }, demoArrival("follower", "ground"), demoArrival("deck", "deck")];
    for (let i = 1; i < log.length; i++) {
      const elapsed = (i - 1) * dt, airborne = elapsed < flight;
      log[i].physics = { pedestrians: [{ agent_id: "rider", physics_state: airborne ? "moving" : "settled",
        position_m: [35, airborne ? 3.5 + vy * elapsed : 0, airborne ? startZ + verticalSpeed * elapsed - gravity * elapsed ** 2 / 2 : 0],
        yaw_rad: airborne ? -Math.PI / 2 : 0, velocity_mps: airborne ? [0, vy, verticalSpeed - gravity * elapsed] : [0, 0, 0],
        ...(i === 1 && { source_vehicle_id: "bike" }), ...(!airborne && { body_bounds_m: { min: [-0.8, -0.25, 0], max: [0.8, 0.25, 0.55] } }) }] };
      if (!airborne) break;
    }
    log[1].physics.disabled = [{ agent_id: "bike", position_m: [35, 3.5, 0], yaw_rad: 0 }];
    log[149].physics = { cleared_pedestrians: ["rider"] };
    log[179].physics = { cleared: ["bike"] };
    for (let k = 1; k < 25; k++) log[k * 20].arrivals = [demoArrival(`ground-${k}`, "ground"), demoArrival(`deck-${k}`, "deck")];
    return { ...replayOf(build, log), forkAt: [1, 2, 5, 100, 160] };
  },
};

// rail: a level crossing with two trains (warning, occupied, recovery), signal preemption with an entry hold, and track-band obstruction detectors whose
// confirmation streaks (traffic.railDetectorStreaks, keyed by the compiled detector) run across the fork point while an object sits on the west track
function railDetectorScenario() {
  const scene = createRailCrossingScene([
    { id: "east-train", track_id: "east", warning_tick: 40, enter_tick: 60, exit_tick: 75, reopen_tick: 80 },
    { id: "west-train", track_id: "west", warning_tick: 90, enter_tick: 130, exit_tick: 150, reopen_tick: 160 }]);
  const crossing = scene.map.rail_crossings[0];
  crossing.track_bands = [{ id: "east", ranges: [{ movement_id: "across", start_s_m: 2, end_s_m: 4 }] },
    { id: "west", ranges: [{ movement_id: "across", start_s_m: 6, end_s_m: 8 }] }];
  crossing.obstruction_detectors = [
    { id: "west-radio", track_id: "west", period_ticks: 2, confirmation_samples: 3, delivery: "train_channel" },
    { id: "west-monitor", track_id: "west", period_ticks: 3, phase_ticks: 1, confirmation_samples: 2, delivery: "local" },
    { id: "east-radio", track_id: "east", period_ticks: 2, delivery: "train_channel" }];
  Object.assign(scene.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1", behaviour_legacy: "off" });
  return scene;
}
const railDetectorActions = i => {
  const tick = i + 1;
  return { target_tick: tick, ...(tick === 3 && { physics: { objects: [{ id: "obstruction", kind: "obstruction", physics_state: "settled", position_m: [37, 0, 0],
    yaw_rad: 0, length_m: 1, width_m: 1, height_m: 1 }] } }), ...(tick === 140 && { physics: { cleared_objects: ["obstruction"] } }),
  ...(tick % 25 === 5 && tick < 400 && { arrivals: [{ id: `x${tick}`, type: "car", start_lane_id: "before", end_lane_id: "after", desired_mps: 6, entry_speed_mps: 4,
    entry_front_s_m: 10 }] }) };
};

// --- the per-class gates ------------------------------------------------------------------------------------------------------------------------------------------
test("fork gate, core flow: boundary arrivals, a scheduled closure with its queue, speed caps (K_max = 30 s, bit for bit)", t => {
  gate(t, { make: coreFlowWorld, actions: coreFlowActions, forkAt: [30, 75, 150], expectClasses: ["core flow", "RNG and order"] });
});

test("fork gate, merge state: corpus scenes in every zone mode, forks before, inside and after the merge (region owners held at a fork point)", t => {
  let owners = 0;
  const onFork = origin => { if (origin.forkCoverage().reasons["merge state"].some(reason => reason.startsWith("region owners"))) owners++; };
  const ids = ["many/exclusive/6+4@8", corpus.find(row => row.id.startsWith("many/predictive_zipper")).id, corpus.find(row => row.id.startsWith("many/approach_following")).id];
  for (const id of ids) {
    const row = corpus.find(entry => entry.id === id);
    gate(t, { make: () => corpusWorld(row), actions: corpusActions(row), forkAt: [0, 40, 79, 122], expectClasses: ["merge state"], onFork });
  }
  const actioned = corpus.find(row => row.actions?.kind === "cap" && !row.id.startsWith("r8-c1"));
  if (actioned) gate(t, { make: () => corpusWorld(actioned), actions: corpusActions(actioned), forkAt: [5, 30], expectClasses: ["merge state"] });
  t.diagnostic(`scenes ${ids.join(", ")}${actioned ? `, ${actioned.id} (scene actions)` : ""}; fork points with region owners: ${owners}`);
  assert.ok(owners > 0, "a fork point holds merge region owners");
});

test("fork gate, longitudinal internals: a standing platoon released (low-speed headway, opening acceleration), forks queued, opening and in a wave", t => {
  gate(t, { make: longitudinalWorld, actions: longitudinalActions, forkAt: [60, 84, 95, 160], expectClasses: ["longitudinal internals"] });
});

test("fork gate, signals and stop lines + demand + movements: a signal cycle with a queue, forks in red, in the queue-start hold, in yellow, in the next green", t => {
  // the fork point inside the queue-start hold: the first step after the green onset at which a stopped car holds a queue-start state not yet released
  const probe = signalWorld();
  let hold;
  for (let i = 0; i < 300 && hold === undefined; i++) {
    probe.step();
    const tick = i + 1;
    if (probe.forkStateForTest().agents.some(agent => agent.queueStart && agent.speed === 0 && agent.queueStart.readyTick > tick + 1)) hold = tick;
  }
  assert.ok(hold > 150 && hold < 250, `a queue-start hold after the green onset (found ${hold})`);
  const holds = [];
  gate(t, { make: signalWorld, actions: () => ({}), forkAt: [80, hold, hold + 10, 260, 390],
    expectClasses: ["signals and stop lines", "longitudinal internals", "demand, requests, non-external flows", "map.movements, route restrictions"],
    onFork: (origin, fork, s) => {
      const held = fork.forkStateForTest().agents.filter(agent => agent.queueStart && agent.queueStart.readyTick > s + 1);
      if (s === hold) holds.push(...held.map(agent => `${agent.id} ready ${agent.queueStart.readyTick}`));
    } });
  t.diagnostic(`queue-start hold at the fork point ${hold}: ${holds.join(", ")}`);
  assert.ok(holds.length > 0, "the fork copies agent.queueStart while the hold is active");
});

test("fork gate, walkers and crossings: a signalized crosswalk with a red-light runner, an early-red entry and a sidewalk itinerary (walker bodies, runner onsets)", t => {
  const walkerWorld = name => () => {
    const scenario = createRedPedestrianScenario(name);
    scenario.manifest = { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, behaviour_legacy: "off" } };
    const world = new CorridorWorld();
    world.reset(scenario);
    return world;
  };
  let runners = 0, walking = 0;
  for (const name of ["compliant", "early-red", "itinerary"]) {
    gate(t, { make: walkerWorld(name), actions: () => ({}), forkAt: [195, 203, 212, 230, 260], expectClasses: ["walkers and crossings", "signals and stop lines"],
      onFork: (origin, fork) => {
        const state = fork.forkStateForTest(), frame = fork.forkCoverage();
        if (state.runnerOnsets.size) runners++;
        if (frame.present.includes("walkers and crossings")) walking++;
      } });
  }
  t.diagnostic(`fork points with runner onsets recorded: ${runners}; with walkers: ${walking}`);
});

test("fork gate, lane changes and lateral filtering: forks during a car transfer, with a marking restriction active, at its release, during a prohibited crossing", t => {
  // 150: leader-0 in its transfer, a motorcycle filtering beside a slow car; 255: the restriction active, leader-1 starting; 329: the release fires in the
  // fork's first step; 560: rider-5 crossing the solid marking (its drawn decision held in markingDecisions), ramp cars holding required transfers
  const seen = { laneChange: 0, intent: 0, offset: 0, required: 0, decisions: 0, restriction: 0 };
  gate(t, { make: lateralWorld, actions: () => ({}), forkAt: [150, 255, 329, 560], expectClasses: ["lane changes and lateral filtering", "merge state"],
    onFork: (origin, fork) => {
      const { agents, traffic } = fork.forkStateForTest();
      seen.laneChange += agents.filter(agent => agent.laneChange).length;
      seen.intent += agents.filter(agent => agent.laneChangeIntent).length;
      seen.offset += agents.filter(agent => agent.offset_m).length;
      seen.required += agents.filter(agent => agent.requiredTransfer).length;
      seen.decisions += agents.filter(agent => agent.markingDecisions?.size).length;
      seen.restriction += traffic.laneChangeRestrictions?.byId.size ?? 0;
    } });
  t.diagnostic(`lateral state at the fork points: ${JSON.stringify(seen)}`);
  for (const [key, count] of Object.entries(seen)) assert.ok(count > 0, `a fork point holds ${key}`);
});

test("fork gate, roadside and transit stops, facilities: transit dwell, parking queues, waiting-area boxes and transfers, a roadside stop and its clearance", t => {
  const seen = { transit: 0, parkingQueues: 0, parkingAgents: 0, waiting: 0, transfer: 0, roadside: 0 };
  const count = fork => {
    const { agents, parking } = fork.forkStateForTest();
    seen.transit += agents.filter(agent => agent.transit).length;
    seen.parkingAgents += agents.filter(agent => agent.parking).length;
    seen.parkingQueues += parking ? [...parking.values()].reduce((sum, { entering, parked, exiting }) => sum + entering.length + parked.length + exiting.length, 0) : 0;
    seen.waiting += agents.filter(agent => agent.waitingArea).length;
    seen.transfer += agents.filter(agent => agent.waitingArea?.transfer).length;
    seen.roadside += fork.forkCoverage().reasons["roadside and transit stops, facilities"]?.length ?? 0;
  };
  const expectClasses = ["roadside and transit stops, facilities"];
  // transit: bus 0 approaching, dwelling at stop 1, departing (its dwell ends in the fork), at stop 2 with bus 1 behind (signals on every segment)
  gate(t, { make: worldOf(() => createArterialTransitScene("mixed-offset")), actions: () => ({}), forkAt: [190, 260, 335, 560], expectClasses, onFork: (o, f) => count(f) });
  // parking: entry service, the initial vehicle exiting into a closed lane, the closure lifting, parked vehicles leaving at their release ticks
  gate(t, { make: worldOf(parkingScenario), actions: () => ({}), forkAt: [20, 95, 185, 240], expectClasses, onFork: (o, f) => count(f) });
  // waiting areas: a reserved box, riders in the box, the release, the next cycle; a box-to-box transfer; queue choice between channels
  gate(t, { make: worldOf(() => createWaitingAreaScenario(2)), actions: () => ({}), forkAt: [60, 100, 126, 240], expectClasses, onFork: (o, f) => count(f) });
  gate(t, { make: worldOf(() => createWaitingTransferScenario(true)), actions: () => ({}), forkAt: [97, 150, 200], expectClasses, onFork: (o, f) => count(f) });
  gate(t, { make: worldOf(() => createQueueWaitingAreaScenario(true)), actions: () => ({}), forkAt: [10, 70, 120, 205], expectClasses, onFork: (o, f) => count(f) });
  // roadside: an illegal stop bypassed through a roadside-stop lane-change zone, forked before, during the bypass and the step before it clears (tick 340)
  gate(t, { make: worldOf(() => createRoadsideDemoScenario("legal-avoidance")), actions: () => ({}), forkAt: [25, 40, 339], expectClasses, onFork: (o, f) => count(f) });
  t.diagnostic(`facility state at the fork points: ${JSON.stringify(seen)}`);
  for (const [key, value] of Object.entries(seen)) assert.ok(value > 0, `a fork point holds ${key}`);
});

test("fork gate, driver response and delayed sensors: forks before the cue, in the reaction delay, while responding, and with sensor captures in flight", t => {
  const probe = new CorridorWorld();
  probe.reset(driverScenario());
  const at = {};
  for (let i = 0; i < 400; i++) {
    for (const event of probe.step().events) if (event.type.startsWith("driver_hazard_")) at[event.type] ??= i;
  }
  const { driver_hazard_noticed: noticed, driver_hazard_response_started: started, driver_hazard_response_ended: ended } = at;
  assert.ok(noticed !== undefined && started > noticed && ended > started, JSON.stringify(at));
  const make = () => {
    const world = new CorridorWorld();
    world.reset(driverScenario());
    return world;
  };
  const seen = { reactionDelay: 0, responding: 0, inFlight: 0, visibleSamples: 0 };
  // a fork at s precedes the step whose events are recorded at index s: at `noticed` the captured sample that triggers the notice is held between two steps
  gate(t, { make, actions: () => ({}), forkAt: [noticed - 3, noticed, noticed + 1, started + 2, ended], expectClasses: ["driver response, delayed sensors", "walkers and crossings"],
    onFork: (origin, fork) => {
      const { driverResponse, driverResponseSamples, sensors } = fork.forkStateForTest();
      for (const visible of driverResponseSamples.values()) seen.visibleSamples += visible.size;
      for (const targets of driverResponse.states.values()) for (const state of targets.values()) {
        if (state.noticed !== undefined) seen.reactionDelay++;
        if (state.active) seen.responding++;
      }
      seen.inFlight += [...sensors.pending.values()].reduce((sum, rows) => sum + rows.length, 0);
    } });
  t.diagnostic(`driver events at step ${JSON.stringify(at)}; at the fork points: ${JSON.stringify(seen)}`);
  for (const [key, value] of Object.entries(seen)) assert.ok(value > 0, `a fork point holds ${key}`);
});

test("fork gate, physical actors: an engine contact, road incidents, a disabled wreck, a surface patch, a failure, a takeover and return, a detached wheel, a separated rider", t => {
  const seen = {};
  for (const [name, build] of Object.entries(physicalScenes)) {
    const { make, actions, forkAt } = build();
    gate(t, { make, actions, forkAt, onFork: (origin, fork) => {
      const state = fork.forkStateForTest(), coverage = fork.forkCoverage();
      const held = [["physicalActors", state.physicalActors.size], ["detached", state.detached.size], ["separatedRiders", state.separatedRiders.size],
        ["surface", state.surface.size], ["roadRows", state.road.rows.size], ["contactIncidents", state.contactIncidents.size],
        ["incidentPairs", state.incidentPairs.size], ["boxBlocks", state.boxBlocks.size], ["failures", state.agents.filter(agent => agent.vehicleFailure).length],
        ["roadIncidentIds", state.agents.filter(agent => agent.roadIncidentIds?.length).length]];
      for (const [key, count] of held) if (count) (seen[key] ??= new Set()).add(name);
      if (coverage.present.includes("physical actors")) (seen.physicalClass ??= new Set()).add(name);
      if (fork.forkOrigin().one_shots.some(row => row.kind === "restore_contact_events" && row.status === "pending")) (seen.pendingContactEvents ??= new Set()).add(name);
    } });
  }
  const summary = Object.fromEntries(Object.entries(seen).map(([key, names]) => [key, [...names].join("+")]));
  t.diagnostic(`physical state at the fork points (by scene): ${JSON.stringify(summary)}`);
  for (const key of ["physicalActors", "detached", "separatedRiders", "surface", "roadRows", "contactIncidents", "incidentPairs", "boxBlocks", "failures", "roadIncidentIds",
    "pendingContactEvents", "physicalClass"]) assert.ok(seen[key], `a fork point holds ${key}`);
  assert.equal(seen.physicalClass.size, Object.keys(physicalScenes).length, "every scene forks with the physical class present");
});

test("fork gate, rail: two trains through a level crossing, signal preemption with an entry hold, obstruction detectors with confirmation streaks", t => {
  let streaks = 0, phases = new Set();
  const onFork = (origin, fork) => {
    const { traffic } = fork.forkStateForTest();
    streaks += [...(traffic.railDetectorStreaks?.values() ?? [])].filter(count => count > 0).length;
    for (const crossing of traffic.railCrossings?.values() ?? []) phases.add(crossing.phase);
  };
  const expectClasses = ["rail"];
  gate(t, { make: worldOf(() => createRailCrossingDemo("two-trains")), actions: () => ({}), forkAt: [10, 60, 120, 190], expectClasses, onFork });
  gate(t, { make: worldOf(() => createRailEntryHoldDemo(true)), actions: () => ({}), forkAt: [14, 30, 50, 85], expectClasses, onFork });
  gate(t, { make: () => {
    const world = new CorridorWorld();
    world.reset(railDetectorScenario());
    return world;
  }, actions: railDetectorActions, forkAt: [4, 7, 9, 129], expectClasses, onFork });
  t.diagnostic(`fork points holding a detector streak: ${streaks}; crossing phases at the fork points: ${[...phases].join(", ")}`);
  assert.ok(streaks > 0, "a fork point holds an obstruction detector streak");
  for (const phase of ["warning", "occupied"]) assert.ok(phases.has(phase), `a fork point in the ${phase} phase`);
});

test("fork gate, emergency response: passage (pull right, lane line, curves), red and all-way junction requests, signal priority, forks while responding", t => {
  const seen = { signals: 0, lateral: 0, junction: 0, priority: 0 };
  for (const condition of ["wide", "lane-line", "red-junction", "signal-priority", "all-way-priority", "curve-line-late-clear"]) {
    const { scenario, actions } = createEmergencyDemoReplay(condition);
    scenario.manifest.duration_ticks = 600; // the demo's 280 ticks, then the same world runs on for K_max after the last fork point
    const build = replayOf(() => legacyOff(structuredClone(scenario)), actions);
    gate(t, { ...build, forkAt: [20, 60, 120, 200], expectClasses: ["emergency response (not in the D1 table)"], onFork: (origin, fork) => {
      const state = fork.forkStateForTest();
      seen.signals += [...(state.emergency?.signals.values() ?? [])].filter(signal => signal.active).length;
      seen.lateral += state.agents.filter(agent => agent.emergencyLateral || agent.offset_m).length;
      seen.junction += state.emergencyJunctionRequests.size;
      seen.priority += state.emergencySignalPriority?.states.size ?? 0;
    } });
  }
  t.diagnostic(`emergency state at the fork points: ${JSON.stringify(seen)}`);
  for (const [key, value] of Object.entries(seen)) assert.ok(value > 0, `a fork point holds emergency ${key}`);
});

test("fork gate, single-lane sections and Taiwan junctions: convoys and permission changes, uphill priority, passing bays, joint control, rescue priority, alternation", t => {
  const seen = { permission: 0, readySince: 0, entries: 0, priorityResponse: 0, engaged: 0, lastPass: 0, shared: 0 };
  const onFork = (origin, fork) => {
    const { controls } = fork.forkStateForTest();
    for (const section of controls.singleLane ?? []) {
      if (section.permission) seen.permission++;
      if (section.readySince.size) seen.readySince++;
      if (section.entries) seen.entries++;
      if (section.priorityResponse) seen.priorityResponse++;
    }
    for (const group of controls.taiwanJunctions ?? []) {
      if (group?.engaged) seen.engaged++;
      if (group?.lastPass.size) seen.lastPass++;
    }
    // the fork and its origin share the compiled sections; each keeps its own run state
    if (fork.forkStateForTest().controls !== null) seen.shared++;
  };
  const expectClasses = ["signals and stop lines"];
  gate(t, { make: worldOf(() => createNarrowRoadDemo("slope-uphill")), actions: () => ({}), forkAt: [10, 20, 60, 100], expectClasses, onFork });
  // an uncontrolled section without priority, contested from both sides: after each convoy the side that has been ready longest goes (readySince)
  const contested = () => {
    const scene = createNarrowRoadDemo("meeting");
    const [west, east] = scene.arrivals;
    scene.arrivals = [...[1, 22, 45, 140, 160].map((tick, k) => ({ ...west, id: `w${k}`, tick })), ...[1, 30, 60, 150, 175].map((tick, k) => ({ ...east, id: `e${k}`, tick }))];
    scene.manifest.duration_ticks = 900;
    return scene;
  };
  gate(t, { make: worldOf(contested), actions: () => ({}), forkAt: [5, 15, 40, 92, 150, 170], expectClasses, onFork });
  gate(t, { make: worldOf(() => createPassingBayScene("clear")), actions: () => ({}), forkAt: [10, 31, 140], expectClasses, onFork });
  for (const variant of ["warned", "joint-rescue"]) {
    const { scenario, actions } = createNarrowRescueReplay(variant);
    gate(t, { ...replayOf(() => legacyOff(structuredClone(scenario)), actions), forkAt: variant === "warned" ? [2, 3, 10, 95] : [20, 46, 140, 232],
      expectClasses: [...expectClasses, "emergency response (not in the D1 table)"], onFork });
  }
  gate(t, { make: worldOf(() => createTaiwanJunctionDemoScenario("steady")), actions: () => ({}), forkAt: [240, 500], expectClasses, onFork });
  // congestion alternation: fork once it is engaged with a pass recorded, a few steps later, and after a longer run
  const alternating = worldOf(() => createJunctionCongestionScenario("alternating"));
  const probe = alternating();
  let engaged;
  for (let i = 0; i < 3000 && engaged === undefined; i++) {
    probe.step();
    if (probe.forkStateForTest().controls.taiwanJunctions.some(group => group?.engaged && group.lastPass.size)) engaged = i + 1;
  }
  assert.ok(engaged !== undefined, "the alternating junction engages");
  gate(t, { make: alternating, actions: () => ({}), forkAt: [engaged, engaged + 7, engaged + 120], expectClasses, onFork });
  t.diagnostic(`control run state at the fork points: ${JSON.stringify(seen)}; alternation engaged at ${engaged}`);
  for (const [key, value] of Object.entries(seen)) assert.ok(value > 0, `a fork point holds ${key}`);
});

// --- independence, chains, one-shots ------------------------------------------------------------------------------------------------------------------------------
test("fork independence: a fork driven by a different input (and forks of forks) never changes its origin; the origin's later steps never change the fork", () => {
  const row = corpus.find(entry => entry.id === "many/exclusive/6+4@8");
  const actions = corpusActions(row);
  const origin = corpusWorld(row), control = corpusWorld(row);
  let previous = null;
  for (let i = 0; i < 40; i++) { previous = origin.step(actions(i, previous)); control.step(actions(i, null)); }
  const fork = origin.fork();
  const ids = previous.observation.agents.map(agent => agent.id);
  // the fork is braked to a stop: a different world from here on
  let forkFrame;
  for (let i = 40; i < 120; i++) forkFrame = fork.step({ speed_caps: ids.filter(id => forkFrame === undefined || forkFrame.observation.agents.some(agent => agent.id === id))
    .map(agent_id => ({ agent_id, max_speed_mps: 0 })) });
  const second = fork.fork(); // a fork of a fork, then the first fork moves on alone
  const secondControl = fork.fork();
  for (let i = 120; i < 160; i++) fork.step({});
  for (let i = 40; i < 340; i++) {
    const a = origin.step(actions(i, null)), c = control.step(actions(i, null));
    assert.equal(serialize(a), serialize(c), `origin unchanged by its fork at step ${i}`);
    if (c.done) break;
  }
  assert.deepStrictEqual(origin.forkStateForTest(), control.forkStateForTest());
  for (let i = 120; i < 200; i++) assert.equal(serialize(second.step({})), serialize(secondControl.step({})), `fork of a fork at step ${i}`);
  assert.notEqual(serialize(fork.forkStateForTest()), serialize(origin.forkStateForTest()));
});

test("fork one-shots: the restore's first-tick onset reset is pending at the fork point, fires once in the fork's first step, and a later fork records it consumed", () => {
  const row = corpus.find(entry => entry.id === "many/exclusive/6+4@8");
  const origin = corpusWorld(row), control = corpusWorld(row);
  const first = origin.fork();
  assert.deepEqual(first.forkOrigin().one_shots, [{ kind: "restore_contact_events", status: "consumed", count: 0 }, { kind: "restore_onset_reset", status: "pending" }]);
  first.step({});
  // stepping the fork consumed its own copy only: the origin still holds the pending one-shot
  const second = origin.fork();
  assert.equal(second.forkOrigin().one_shots[1].status, "pending");
  const afterFirst = first.fork();
  assert.equal(afterFirst.forkOrigin().one_shots[1].status, "consumed", "a fork after the first step never fires the reset again");
  const reference = control.step({});
  assert.equal(serialize(second.step({})), serialize(reference));
  assert.equal(serialize(origin.step({})), serialize(reference));
  for (let i = 1; i < 60; i++) {
    const frame = control.step({});
    assert.equal(serialize(afterFirst.step({})), serialize(frame), `replayed after the one-shot, step ${i}`);
    assert.equal(serialize(first.step({})), serialize(frame));
  }
  assert.equal(origin.forkOrigin(), null, "the origin is not a fork");
});

// --- refusals -----------------------------------------------------------------------------------------------------------------------------------------------------
// Every class of the D1 table (and emergency response) is gated, so a refusal now comes from a caller that accepts fewer classes (`covered`, e.g. the classes
// gated on its backend), from a value the copy cannot classify, or (K9) from a future class added to FORK_CLASSES without a gate.
const refusal = (world, options) => {
  try {
    world.fork(options);
  } catch (error) {
    assert.ok(error instanceof CorridorForkRefused);
    return error;
  }
  return assert.fail("the fork was not refused");
};
const except = klass => new Set([...FORK_COVERED].filter(entry => entry !== klass));

test("fork coverage: every feature class is gated; a caller that does not accept a class present in the world gets a typed refusal, never a partial fork", () => {
  assert.deepEqual([...FORK_COVERED].sort(), [...FORK_CLASSES].sort(), "every class has passed its gate");
  const world = new CorridorWorld();
  world.reset({ manifest: manifest("fork-roadside", {}, 300),
    map: { topology_version: "connected-3d-v1", ...emptyControls, lanes: [{ ...lane("road", [[0, 0, 0], [160, 0, 0]]), width_m: 3.5 }],
      roadside_stops: [{ id: "stopped", lane_id: "road", type: "car", s_m: 78, lateral_offset_m: 0, kind: "illegal-stop", clear_tick: 280 }] },
    arrivals: [{ id: "through", tick: 1, type: "car", start_lane_id: "road", end_lane_id: "road", desired_mps: 8, entry_speed_mps: 8 }] });
  world.step();
  assert.ok(world.fork() instanceof CorridorWorld);
  const covered = except("roadside and transit stops, facilities");
  const error = refusal(world, { covered });
  assert.equal(error.refused, true);
  assert.deepEqual(error.classes, ["roadside and transit stops, facilities"]);
  assert.deepEqual(world.forkCoverage({ covered }).uncovered, error.classes);
  assert.throws(() => world.fork({ covered: new Set(["a class without a gate"]) }), /only gated classes/);
});

test("fork refusal from live state: a caller that does not accept physical actors forks before the first contact and is refused once the incident is open", () => {
  const { make } = physicalScenes.contact();
  const world = make(), covered = except("physical actors");
  let contactAt;
  for (let i = 0; i < 300 && contactAt === undefined; i++) {
    assert.ok(world.fork({ covered }) instanceof CorridorWorld, `forks before the contact (step ${i})`);
    const frame = world.step({});
    if (frame.events.some(event => event.type === "vehicle_contact")) contactAt = i;
  }
  assert.notEqual(contactAt, undefined, "the scene has a vehicle contact");
  assert.deepEqual(refusal(world, { covered }).classes, ["physical actors"]);
  assert.ok(world.fork() instanceof CorridorWorld, "the default coverage accepts it");
});

// --- audit --------------------------------------------------------------------------------------------------------------------------------------------------------
test("fork audit: every private field of CorridorWorld has a fork rule and is assigned by fork(); the class tables are consistent", () => {
  const source = readFileSync(new URL("./corridor-world.mjs", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("export class CorridorWorld {"));
  const declared = new Set([...body.matchAll(/^ {2}#([a-zA-Z]+)(?: = [^;]*)?;/gm)].map(match => match[1]));
  assert.deepEqual([...declared].sort(), Object.keys(FORK_FIELDS).sort(), "FORK_FIELDS names exactly the declared private fields");
  const forkBody = body.slice(body.indexOf("  fork({ onAdmission, onAdmissionBlocked, covered = FORK_COVERED } = {}) {"), body.indexOf("  forkStateForTest() {"));
  const assigned = new Set([...forkBody.matchAll(/world\.#([a-zA-Z]+) = /g)].map(match => match[1]));
  assert.deepEqual([...assigned].sort(), [...declared].sort(), "fork() assigns every private field");
  for (const klass of FORK_COVERED) assert.ok(FORK_CLASSES.includes(klass), klass);
  for (const [key, [, rule]] of Object.entries(FORK_PREPARED)) assert.ok(/^(static|copy|fork|refused)/.test(rule), `${key}: ${rule}`);
  // every member of the prepared scenario (the object prepareScenario returns) has a rule: the property names at depth 1 of the returned object literal
  const start = source.indexOf("{", source.indexOf("  return { legacy, namespace: manifest.scenario_id"));
  const members = [];
  let depth = 0, expectKey = false;
  for (let index = start; index < source.length; index++) {
    const char = source[index];
    if ("({[".includes(char)) { depth++; if (depth === 1) expectKey = true; continue; }
    if (")}]".includes(char)) { depth--; if (depth === 0) break; continue; }
    if (depth !== 1) continue;
    if (char === ",") { expectKey = true; continue; }
    if (expectKey && /[A-Za-z]/.test(char)) {
      const name = /^[A-Za-z]+/.exec(source.slice(index))[0];
      members.push(name);
      index += name.length - 1;
      expectKey = false;
    }
  }
  assert.ok(members.length > 50, `parsed ${members.length} members`);
  assert.deepEqual(members.filter(key => !(key in FORK_PREPARED)), [], "every prepared member has a fork rule");
  assert.deepEqual(Object.keys(FORK_PREPARED).filter(key => !members.includes(key)), [], "every fork rule names a prepared member");
});
