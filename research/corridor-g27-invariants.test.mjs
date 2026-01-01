// G27 phase 1b Task 6 (plan R27, rulings N2, N7, 1b-AA): the test-only runtime invariant hook and its exemptions.
// Every world here sets behaviour_legacy "off" explicitly (the hook runs only in "off" worlds) and runs under JUNCTION_G27_INVARIANTS=throw,
// so any invariant hit fails the test. Task 7B removes the one-tick clamp in "off" (mode 1): these scenes are free-flow ones, plus the boundary
// freeze of an open overrun episode, and each exempt state is exercised where the hook would otherwise fire.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { clearRecordedInvariantHits, checkLongitudinalInvariant, INVARIANT_EXEMPT_STATES, invariantMode, recordedInvariantHits } from "../physics/g27-invariants.js";
import { advanceLongitudinalReference, advanceLongitudinalVehicle } from "./corridor-longitudinal.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { createWaitingTransferScenario } from "./corridor-waiting-transfer-demo.mjs";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function withEnv(values, fn) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  try { return fn(); } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}
const throwing = fn => withEnv({ JUNCTION_G27_INVARIANTS: "throw" }, fn);

// hook-level fixtures. test fixture, not a model value
const DT = 0.1;
const state = over => ({ speed: 5, position: 10, routeId: "r", laneId: "l", offsetFrame: 0, laneChange: false, waitingTransfer: false, limit: 100,
  openEpisode: false, roadIncidentContact: false, physicsHandover: false, ...over });
const check = (args, mode = "record") => checkLongitudinalInvariant({ agentId: "a", tick: 1, dt: DT, capability: 4, eventsForAgent: [], mode, ...args });
const TELEPORT = { before: state(), after: state({ position: 12 }) }; // 2 m in a tick at 5 m/s: 1.5 m more than the speed gives
const INSTANT_STOP = { before: state(), after: state({ speed: 0, position: 10 }) }; // 5 m/s to 0 in 0.1 s is 50 m/s2

const ALL_TYPES = ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"];
function freeRoad(type, behaviourLegacy = "off") {
  return { manifest: { schema_version: "0.1", scenario_id: `g27-invariants-${type}`, site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1", behaviour_legacy: behaviourLegacy } },
  map: { topology_version: "connected-3d-v1", lanes: [{ id: "road", centerline_m: [[0, 0, 0], [150, 0, 0]], successors: [], allowed_types: ALL_TYPES }],
    movements: [], stop_lines: [], signal_groups: [] },
  arrivals: [{ id: `${type}-1`, type, tick: 1, start_lane_id: "road", end_lane_id: "road", desired_mps: 8, entry_speed_mps: 8 }] };
}

function run(scenario, until = () => false) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
  } while (!frame.done && !until(events));
  return events;
}

test("the exempt states are the frozen, named list of the plan and census table 3", () => {
  assert.ok(Object.isFrozen(INVARIANT_EXEMPT_STATES));
  assert.deepEqual(INVARIANT_EXEMPT_STATES.map(row => row.name), ["laneChangeEnd", "waitingTransfer", "routeChanged", "limitFrozen", "physicsHandover",
    "admittedRestoredRemovedOrExited", "roadIncidentContact"]);
  assert.deepEqual(withEnv({ JUNCTION_G27_INVARIANTS: "" }, invariantMode), "off");
  assert.equal(withEnv({ JUNCTION_G27_INVARIANTS: "record" }, invariantMode), "record");
  assert.throws(() => withEnv({ JUNCTION_G27_INVARIANTS: "thorw" }, invariantMode), /record or throw/);
});

test("one off corridor scene per class runs under capabilityOf", () => {
  // Review I5: every class's capability goes through capabilityOf (U5), and no class changes the run: nothing throws and the vehicle completes.
  assert.ok(4 < 0.92 * 9.81); // every corridor v0 capability is at most 4 m/s2 (see capability.test.mjs)
  for (const type of ALL_TYPES) {
    const events = throwing(() => run(freeRoad(type)));
    assert.ok(events.some(event => event.type === "despawn" && event.agent_id === `${type}-1` && event.reason === "route_completed"), type);
  }
});

test("the invariant hook throws on a teleport and passes a capability brake", () => {
  assert.throws(() => check(TELEPORT, "throw"), /G27 invariant: a tick 1: b/);
  assert.throws(() => check(INSTANT_STOP, "throw"), /G27 invariant: a tick 1: a/);
  // a brake at exactly the capability: 5 - 4 * 0.1 = 4.6 m/s, 0.46 m
  assert.deepEqual(check({ before: state(), after: state({ speed: 4.6, position: 10.46 }) }, "throw"), []);
  assert.deepEqual(check(TELEPORT, "off"), []); // off checks nothing
});

test("record mode logs every hit and never throws", () => {
  const log = join(mkdtempSync(join(tmpdir(), "g27-invariants-")), "hits.jsonl");
  clearRecordedInvariantHits();
  const hits = withEnv({ JUNCTION_G27_INVARIANTS_LOG: log }, () => [
    ...check({ before: state(), after: state({ speed: 0, position: 12 }) }), // both (a) and (b)
    ...check(TELEPORT)]);
  assert.deepEqual(hits.map(hit => hit.check), ["a", "b", "b"]);
  assert.deepEqual(recordedInvariantHits().map(hit => hit.check), ["a", "b", "b"]);
  const lines = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => [line.agentId, line.tick, line.check]), [["a", 1, "a"], ["a", 1, "b"], ["a", 1, "b"]]);
  clearRecordedInvariantHits();
});

test("invariant exempts the lane-change end rescale and remap", () => {
  assert.equal(check(TELEPORT).length, 1); // without the state the same step is a hit
  assert.deepEqual(check({ before: state({ laneChange: true }), after: state({ position: 12, laneChange: false }) }), []);
  assert.deepEqual(check({ ...TELEPORT, eventsForAgent: [{ type: "lane_change_end", agent_id: "a" }] }), []);
  // only the end tick: a tick in the middle of the manoeuvre (laneChange before and after) or its start tick is checked like any other
  assert.equal(check({ before: state({ laneChange: true }), after: state({ position: 12, laneChange: true }) }).length, 1);
  assert.equal(check({ before: state({ laneChange: true }), after: state({ speed: 0, position: 10, laneChange: true }) }).length, 1);
  assert.equal(check({ before: state(), after: state({ position: 12, laneChange: true }) }).length, 1);
  // a real scene: a boundary vehicle on a disconnected lane transfers to the main lane (no temporary marking)
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  const scene = { manifest: { schema_version: "0.1", scenario_id: "g27-invariants-lane-change", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 1000, closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("aux", [[0, 0, 0], [220, 0, 0], [260, 3.5, 0]]), lane("main", [[-20, 3.5, 0], [260, 3.5, 0]], ["out"]),
    lane("out", [[260, 3.5, 0], [360, 3.5, 0]])], movements: [], signal_groups: [], stop_lines: [],
    lane_change_zones: [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main", source_s_m: [20, 200], target_s_m: [40, 220],
      allowed_types: ["car"], source: "synthetic dashed marking" }] },
  arrivals: [{ id: "merge-car", type: "car", tick: 1, start_lane_id: "aux", end_lane_id: "out", entry_speed_mps: 10, desired_mps: 10 }] };
  const events = throwing(() => run(scene, found => found.some(event => event.type === "lane_change_end")));
  assert.ok(events.some(event => event.type === "lane_change_end" && event.agent_id === "merge-car"));
});

test("invariant exempts in-box waiting transfers and box_transfer_end", () => {
  assert.deepEqual(check({ before: state({ waitingTransfer: true }), after: state({ position: 12, waitingTransfer: true }) }), []);
  assert.deepEqual(check({ ...TELEPORT, eventsForAgent: [{ type: "box_transfer_end", agent_id: "a" }] }), []);
  const scene = createWaitingTransferScenario(true);
  scene.manifest.closed_loop.behaviour_legacy = "off";
  const events = throwing(() => run(scene));
  for (const type of ["box_transfer_start", "box_transfer_end"]) assert.ok(events.some(event => event.type === type), type);
});

test("invariant exempts reroute and vehicle re-entry", () => {
  assert.deepEqual(check({ before: state(), after: state({ routeId: "r2", position: 12 }) }), []);
  assert.deepEqual(check({ ...TELEPORT, eventsForAgent: [{ type: "vehicle_reentry", agent_id: "a" }] }), []);
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  const scene = { manifest: { schema_version: "0.1", scenario_id: "g27-invariants-reroute", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 200, closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("approach", [[0, 0, 0], [20, 0, 0]], ["via"]),
    lane("via", [[20, 0, 0], [100, 0, 0]], ["restricted", "usual", "detour"]), lane("restricted", [[100, 0, 0], [110, -5, 0], [120, 0, 0]], ["out"]),
    lane("usual", [[100, 0, 0], [120, 0, 0]], ["out"]), lane("detour", [[100, 0, 0], [110, 5, 0], [120, 0, 0]], ["out"]),
    lane("out", [[120, 0, 0], [150, 0, 0]])], movements: [], stop_lines: [], signal_groups: [],
  route_restrictions: [{ id: "via-ban", kind: "no", lane_groups: [["approach"], ["via"], ["restricted"]] }] },
  closures: [{ lane_id: "usual", tick: 50, until_tick: 180 }],
  arrivals: [{ id: "driver", type: "car", start_lane_id: "approach", end_lane_id: "out", tick: 1, desired_mps: 12, entry_speed_mps: 12 }] };
  const events = throwing(() => run(scene, found => found.some(event => event.type === "route_changed")));
  assert.ok(events.some(event => event.type === "route_changed" && event.agent_id === "driver"));
});

test("invariant exempts the boundary limit freeze during an open episode", () => {
  const frozen = { before: state({ position: 100, limit: 100 }), after: state({ position: 100, limit: 100 }) }; // still 5 m/s, but held at the limit
  assert.equal(check({ ...frozen, after: { ...frozen.after, openEpisode: false } }).length, 1); // no open episode: a hit
  assert.deepEqual(check({ ...frozen, after: { ...frozen.after, openEpisode: true } }), []);
  // position not at the limit is not frozen, even with an open episode
  assert.equal(check({ before: state(), after: state({ position: 12, openEpisode: true }) }).length, 1);
});

test("invariant exempts the boundary limit freeze in a real scene", () => {
  // Two cars admitted at 8 m/s within 0.05 m of the route end (an infeasible admission). The receiving groups give "slope" no slot, so it cannot stop
  // before the end of the world: one boundary_overrun opens an episode and the position is then held at the limit while the speed is still positive.
  const scene = createDisabledVehicleDemoScene();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  const world = new CorridorWorld();
  world.reset(scene);
  clearRecordedInvariantHits();
  const frames = withEnv({ JUNCTION_G27_INVARIANTS: "record" }, () => [
    world.step({ target_tick: 1, arrivals: ["ground", "next", "deck", "slope"].map(lane => demoArrival(lane, lane, lane === "slope" ? 160.4 : 159.95)) }),
    world.step({ target_tick: 2, receiving_groups: [{ id: "shared", slots: 1, agent_ids: ["ground", "next"] }, { id: "independent", slots: 1, agent_ids: ["deck"] }] }),
    world.step({ target_tick: 3, receiving_slots: 1 }), world.step({ target_tick: 4, receiving_groups: [] }), world.step({ target_tick: 5, receiving_slots: 1 }),
  ]);
  const slope = frames.map(frame => frame.observation.agents.find(agent => agent.id === "slope"));
  const overruns = frames.flatMap(frame => frame.events).filter(event => event.type === "boundary_overrun" && event.agent_id === "slope");
  assert.equal(overruns.length, 1, "one event for the whole episode, not one per tick");
  assert.equal(slope[2].s_m, slope[3].s_m, "held at the limit");
  assert.ok(slope[2].velocity_mps[0] > 0 && slope[3].velocity_mps[0] > 0 && slope[3].velocity_mps[0] < slope[2].velocity_mps[0], "the speed is positive and falls at capability");
  assert.deepEqual(recordedInvariantHits().filter(hit => hit.agentId === "slope"), [], "the hook passes the freeze");
  // without the open episode the same two ticks are a hit (check b), so the exemption is what passes them
  const frozen = at => state({ position: slope[at].s_m, speed: slope[at].velocity_mps[0], limit: slope[at].s_m });
  assert.equal(check({ before: frozen(2), after: frozen(3) }).map(hit => hit.check).join(), "b");
  assert.deepEqual(check({ before: frozen(2), after: { ...frozen(3), openEpisode: true } }), []);
  clearRecordedInvariantHits();
});

test("invariant exempts physics takeover and return", () => {
  assert.deepEqual(check({ ...TELEPORT, eventsForAgent: [{ type: "vehicle_physics_return", agent_id: "a" }] }), []);
  assert.deepEqual(check({ before: state({ physicsHandover: true }), after: state({ position: 12 }) }), []);
  const { scenario, actions } = createShoulderReentryScenario("open");
  scenario.manifest.closed_loop.behaviour_legacy = "off";
  actions[0].arrivals[0].route_lane_ids = ["approach", "mainline", "outlet"];
  const world = new CorridorWorld();
  world.reset(scenario);
  const pose = { agent_id: "recovering", position_m: [147.75, -3.2, 0], yaw_rad: 0 };
  const row = { agent_id: "recovering", lane_id: "shoulder", s_m: 37.75 };
  const types = throwing(() => {
    for (const action of actions.slice(0, 15)) world.step(action);
    world.step({ target_tick: 16, physics: { moving: [{ ...pose, velocity_mps: [0, 0, 0] }] } });
    world.step({ target_tick: 17, physics: { disabled: [pose] } });
    const returned = world.step({ target_tick: 18, physics: { returned: [row] } });
    const later = [19, 20, 21, 22].map(target_tick => world.step({ target_tick }));
    return [...returned.events, ...later.flatMap(frame => frame.events)].map(event => event.type);
  });
  assert.ok(types.includes("vehicle_physics_return"));
});

test("invariant exempts admission, restore, removal and exit", () => {
  assert.deepEqual(check({ before: null, after: state() }), []); // admitted this tick
  assert.deepEqual(check({ before: state(), after: null }), []); // removed this tick
  assert.deepEqual(check({ ...TELEPORT, eventsForAgent: [{ type: "despawn", agent_id: "a" }] }), []);
  const events = throwing(() => run(freeRoad("car")));
  assert.ok(events.some(event => event.type === "spawn"));
  assert.ok(events.some(event => event.type === "despawn" && event.reason === "route_completed"));
});

// Ruling 1b-AA (census table 3 row 3.1): C-58 road_failure_hold is an exempt contact state. A vehicle that overlaps a road incident stops in one tick
// (the hold sets speed 0): that is a contact result, not a braking decision, so the hook passes it. The collision event with onset "exogenous" is Task 7.
test("invariant exempts the C-58 road_failure_hold contact state (Ruling 1b-AA)", () => {
  const held = { before: state({ speed: 8, position: 10 }), after: state({ speed: 0, position: 10 }) };
  assert.equal(check(held).length, 1); // without the state an 8 to 0 stop in one tick is a hit
  assert.deepEqual(check({ before: held.before, after: { ...held.after, roadIncidentContact: true } }), []);
  const failure = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };
  const request = (id, start, end = start, front = 4.8, speed = 8) => // test fixture, not a model value
    ({ id, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: 8, entry_front_s_m: front, entry_speed_mps: speed });
  const scene = createRoadIncidentScene(false);
  scene.manifest.closed_loop.behaviour_legacy = "off";
  const world = new CorridorWorld();
  world.reset(scene);
  clearRecordedInvariantHits();
  const closed = withEnv({ JUNCTION_G27_INVARIANTS: "record" }, () => {
    world.step({ target_tick: 1, arrivals: [request("stranded", "span", "span", 40)] });
    return world.step({ target_tick: 2, physics: { road_incidents: [failure] } });
  });
  assert.equal(closed.applied_actions.stranded.reason, "road_failure_hold");
  assert.equal(closed.applied_actions.stranded.speed_mps, 0);
  assert.deepEqual(recordedInvariantHits().filter(hit => hit.agentId === "stranded"), []);
  clearRecordedInvariantHits();
});

test("invariant check (c) in the hook: a non-overrun step that plans into contact is a hit", () => {
  const step = { before: state(), after: state({ speed: 5, position: 10.5 }), plannedSpeed: 5 };
  assert.deepEqual(check({ ...step, contactRoom: 0.3 }).map(hit => hit.check), ["c"]);
  assert.deepEqual(check({ ...step, contactRoom: 0.3, overrun: true }), []); // an overrun is typed elsewhere
  assert.deepEqual(check({ ...step, contactRoom: 0.5 }), []);
  assert.deepEqual(check({ ...step, contactRoom: Infinity }), []); // no contact room supplied: skipped
});

// N7: a fixed-seed draw of 1000 (v, spacing, vL, headway) cases through the kernel in mode 1, in both backends: a step that is not an overrun never
// plans into contact (plannedSpeed * dt <= contactRoom + tolerance).
test("invariant check (c): a planned step never reaches contact without an overrun", () => {
  let seed = 20261202; // test fixture, not a model value
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const kernels = [["reference", advanceLongitudinalReference]];
  if (process.env.JUNCTION_NATIVE_CORE) kernels.push(["native", advanceLongitudinalVehicle]);
  const overruns = { reference: 0, native: 0 };
  for (const [name, kernel] of kernels) {
    seed = 20261202;
    for (let i = 0; i < 1000; i++) {
      const speed = next() * 30, spacing = next() * 60, leaderSpeed = next() * 30, headway = 0.5 + next() * 2; // test fixture, not a model value
      const braking = 4, leaderBraking = 4;
      // mode 1, contactRoom = the spacing to the leader's rear plus the leader's minimum travel (R22)
      const contactRoom = spacing + Math.max(0, leaderSpeed - leaderBraking * DT) * DT;
      const result = kernel(speed, 30, spacing, spacing, braking, braking, DT, 1e-8, Infinity, spacing, leaderSpeed, leaderBraking, headway, 0, 1e9, 0, 1, contactRoom);
      assert.ok(typeof result.overrun === "boolean", `${name} reports overrun`);
      overruns[name] += result.overrun ? 1 : 0;
      // the same hook the world uses: no hit unless the step is typed as an overrun
      assert.deepEqual(check({ before: state({ speed, position: 0 }), after: state({ speed: result.nextSpeed, position: result.nextPosition }),
        plannedSpeed: result.plannedSpeed, contactRoom, overrun: result.overrun, capability: braking }).filter(hit => hit.check === "c"), [], `${name} draw ${i}`);
      if (!result.overrun) assert.ok(result.plannedSpeed * DT <= contactRoom + 1e-8, `${name} draw ${i}: planned ${result.plannedSpeed} contact ${contactRoom}`);
    }
  }
  if (kernels.length === 2) assert.equal(overruns.reference, overruns.native, "both backends type the same draws as overruns");
});
