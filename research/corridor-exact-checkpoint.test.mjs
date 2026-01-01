import assert from "node:assert/strict";
import test from "node:test";

import { createDriverResponseScenario } from "./corridor-driver-response-demo.mjs";
import { createEmergencyDemoReplay } from "./corridor-emergency-demo.mjs";
import { corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { oracleSceneJson } from "./corridor-merge-oracle.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

// Centre s of a car whose front is at front_s (the hold line is at s = 15 on the 30 m approaches).
const F = front_s => front_s - corridorVehicleFootprint("car").length_m / 2;

function lane(id, centerline_m, successors = [], allowed_types = ["car", "motorcycle"]) {
  return { id, centerline_m, successors, allowed_types };
}

function scene() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "exact-checkpoint", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: true },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [lane("main", [[0, 0, 0], [30, 0, 0]], ["out"]),
        lane("feeder", [[30, -40, 0], [30, 0, 0]], ["out"], ["car"]),
        lane("out", [[30, 0, 0], [100, 0, 0]]), lane("short", [[0, 20, 0], [10, 20, 0]])],
      movements: [], stop_lines: [], signal_groups: [],
      merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15 }],
    },
    arrivals: [],
    closures: [{ lane_id: "out", tick: 8, until_tick: 14 }],
  };
}

function arrival(id, start_lane_id, end_lane_id = "out", metadata = {}) {
  return { id, type: "car", start_lane_id, end_lane_id, desired_mps: 12, ...metadata };
}

function roundTrip(snapshot) {
  return JSON.parse(JSON.stringify(snapshot));
}

test("restores a feeder vehicle whose rear still owns its approach at the shared tip", () => {
  const scenario = scene();
  const world = new CorridorWorld();
  const observation = world.restoreFlow(scenario, { tick: 9, start_lane_id: "main", end_lane_id: "out", pending: [], active: [
    { ...arrival("challenger", "main"), tick: 7, lane_id: "main", s_m: F(15), speed_mps: 0, wait_reason: "merge_queue" },
    { ...arrival("owner", "feeder"), tick: 5, original_request_tick: 2, lane_id: "out", s_m: 0.9, speed_mps: 0,
      wait_reason: null },
  ] });
  const checkpoint = roundTrip(world.checkpointExactFlow());
  assert.deepEqual(checkpoint.active[1].route_lane_ids, ["feeder", "out"]);
  assert.equal(checkpoint.active[1].position, 40.9);
  const resumed = new CorridorWorld();
  assert.equal(JSON.stringify(resumed.restoreExactFlow(scenario, checkpoint)), JSON.stringify(observation));
  for (let tick = 10; tick <= 250; tick++) {
    const actions = { receiving_slots: tick < 130 ? 0 : 2 };
    assert.equal(JSON.stringify(resumed.step(actions)), JSON.stringify(world.step(actions)), `tick ${tick}`);
  }
});

test("keeps reserved IDs after departure and preserves entrance FIFO and admission metadata", () => {
  const scenario = scene();
  scenario.manifest.closed_loop.admission = "adaptive-queued-v1";
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ arrivals: [arrival("retired", "short", "short", { entry_front_s_m: 10 })], receiving_slots: 1 });
  assert.equal(world.step({ receiving_slots: 1 }).events.find(event => event.type === "despawn").agent_id, "retired");
  const admission = { entry_front_s_m: 8, entry_speed_mps: 6, original_request_tick: 1 };
  world.step({ arrivals: [arrival("main-first", "main"), arrival("main-second", "main", "out", admission),
    arrival("ramp-first", "feeder"), arrival("ramp-second", "feeder"), arrival("main-third", "main")] });
  const checkpoint = roundTrip(world.checkpointExactFlow());
  assert.deepEqual(checkpoint.pending.map(row => row.id), ["main-second", "main-third", "ramp-second"]);
  assert.equal(checkpoint.pending[0].entry_front_s_m, 8);
  assert.equal(checkpoint.pending[0].entry_speed_mps, 6);
  const resumed = new CorridorWorld();
  resumed.restoreExactFlow(scenario, checkpoint);
  assert.deepEqual(resumed.checkpointExactFlow(), checkpoint);
  assert.throws(() => resumed.step({ arrivals: [arrival("retired", "short", "short")] }), /duplicate/i);
  const spawns = [];
  for (let tick = 4; tick <= 250; tick++) {
    const expected = world.step({ receiving_slots: 2 });
    assert.equal(JSON.stringify(resumed.step({ receiving_slots: 2 })), JSON.stringify(expected), `tick ${tick}`);
    spawns.push(...expected.events.filter(event => event.type === "spawn"));
  }
  assert.deepEqual(spawns.filter(event => event.agent_id.startsWith("main")).map(event => event.agent_id),
    ["main-second", "main-third"]);
  assert.equal(spawns.find(event => event.agent_id === "main-second").request_tick, 1);
});

test("adaptive entry does not treat last tick's external slot as a future exit grant", () => {
  const scenario = scene();
  scenario.manifest.closed_loop.admission = "adaptive-queued-v1";
  scenario.closures.push({ lane_id: "short", tick: 0, until_tick: 2 });
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ arrivals: [arrival("queued", "short", "short", { entry_front_s_m: 10, entry_speed_mps: 12 })] });
  const entered = world.step({ receiving_slots: 1 });
  assert.deepEqual(entered.observation.agents[0].velocity_mps, [0, 0, 0]);
  const next = world.step({ receiving_slots: 0 });
  assert(!next.events.some(event => event.type === "safety_brake"));
  assert.equal(next.observation.agents[0].wait_reason, "boundary_queue");
});

test("restores the actual detour after its original lane has reopened", () => {
  const scenario = scene();
  scenario.map.lanes = [lane("main", [[0, 0, 0], [30, 0, 0]], ["direct", "detour"]),
    lane("direct", [[30, 0, 0], [40, 0, 0]], ["out"]), lane("detour", [[30, 0, 0], [35, 5, 0], [40, 0, 0]], ["out"]),
    lane("out", [[40, 0, 0], [100, 0, 0]])];
  delete scenario.map.merge_zones;
  scenario.closures = [{ lane_id: "direct", tick: 3, until_tick: 10 }];
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ arrivals: [arrival("driver", "main")] });
  for (let tick = 2; tick <= 11; tick++) world.step();
  const checkpoint = roundTrip(world.checkpointExactFlow());
  assert.deepEqual(checkpoint.active[0].route_lane_ids, ["main", "detour", "out"]);
  const resumed = new CorridorWorld();
  resumed.restoreExactFlow(scenario, checkpoint);
  for (let tick = 12; tick <= 250; tick++) {
    assert.equal(JSON.stringify(resumed.step()), JSON.stringify(world.step()), `tick ${tick}`);
  }
});

test("keeps a grouped detour out of a fixed vehicle's route and restores the chosen outlet", () => {
  const scenario = scene();
  scenario.map.lanes = [lane("main", [[0, 0, 0], [60, 0, 0]], ["left", "connector"]),
    lane("left", [[60, 0, 0], [140, 0, 0]]),
    lane("connector", [[60, 0, 0], [70, 3.5, 0]], ["right"]),
    lane("right", [[70, 3.5, 0], [140, 3.5, 0]])];
  delete scenario.map.merge_zones;
  scenario.map.destination_groups = [{ id: "outlets", lane_ids: ["left", "right"] }];
  scenario.closures = [{ lane_id: "left", tick: 11, until_tick: 201 }];
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ arrivals: [arrival("grouped", "main", "left", { destination_group_id: "outlets", entry_speed_mps: 12 }),
    arrival("fixed", "main", "left", { entry_speed_mps: 12 })] });
  for (let tick = 2; tick <= 30; tick++) world.step();
  const state = roundTrip(world.checkpointExactFlow());
  assert.deepEqual(state.active.map(row => [row.id, row.route_lane_ids.at(-1)]), [["grouped", "right"], ["fixed", "left"]]);
  assert.equal(state.active[0].end_lane_id, "left");
  assert.equal(state.active[0].destination_group_id, "outlets");
  assert.throws(() => world.checkpointFlow(), /exact.*checkpoint/i);
  const resumed = new CorridorWorld();
  resumed.restoreExactFlow(scenario, state);
  for (let tick = 31; tick <= 250; tick++) assert.deepEqual(resumed.step(), world.step());
});

test("rejects invalid exact state without replacing the live corridor", () => {
  const scenario = scene();
  const world = new CorridorWorld();
  const row = (id, entry, s_m) => ({ ...arrival(id, entry), tick: 1, lane_id: entry, s_m, speed_mps: 0, wait_reason: null });
  world.restoreFlow(scenario, { tick: 9, start_lane_id: "main", end_lane_id: "out",
    active: [row("waiting", "main", F(15)), row("holding", "feeder", 27)],
    pending: [arrival("pending", "main", "out", { tick: 1 })] });
  const checkpoint = world.checkpointExactFlow();
  for (const [change, error] of [
    [value => { value.version++; }, /checkpoint/i],
    [value => { value.tick = 251; }, /tick/i],
    [value => { value.closed_lane_ids = []; }, /closure/i],
    [value => { value.active[0].tick = 10; }, /tick/i],
    [value => { value.active[0].route_lane_ids.splice(1, 0, "feeder"); }, /route/i],
    [value => { value.active[1].type = "motorcycle"; }, /route/i],
    [value => { value.active[0].position = -1; }, /position/i],
    [value => { value.active[0].speed_mps = 13; }, /speed/i],
    [value => { value.active[0].position = 13; value.active[0].restored_local_s_m = 13; }, /overlapping merge/i],
    [value => { value.pending[0].id = "waiting"; }, /duplicate/i],
    [value => { value.reserved_ids.push("waiting"); }, /reserved/i],
    [value => { value.reserved_ids.shift(); }, /reserved/i],
  ]) {
    const mutated = roundTrip(checkpoint);
    change(mutated);
    assert.throws(() => world.restoreExactFlow(scenario, mutated), error);
    assert.deepEqual(world.checkpointExactFlow(), checkpoint);
  }
});

// F2 (G27 1b C-MZ1 rev 5.1): the exact checkpoint is a round-trip fixed point where two bodies meet at a seam no merge or path region covers. restore-committed on the
// oracle's world (merge zones removed, testUncontrolledSeams): both cars are committed at the restore and meet at the convergence point. The live step must register the
// contact itself (C-CD1, all pairs), so a clone restored from any step's checkpoint continues the live run's events and attribution: the next frame is identical, and no
// live frame carries a contact with `source: "restore"` after the first step. Played free (no caps) and with both cars braking at capability (tier 3 "B/B").
test("F2: the exact checkpoint round trip is a fixed point at every step where two committed bodies meet at an uncontrolled seam; every overlap is reported (C-CD1)", () => {
  const frameKey = frame => JSON.stringify([frame.events.map(event => JSON.stringify(event)).sort(), frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id > b.id))]);
  for (const row of corpusScenes({ families: ["restore-committed"] })) for (const order of [[0, 1], [1, 0]]) for (const brake of [false, true]) {
    const json = oracleSceneJson(row), rows = initialRows(row), label = `${row.id} order ${order} ${brake ? "B/B" : "free"}`;
    const world = new CorridorWorld({ testUncontrolledSeams: true });
    world.restoreFlow(json, { tick: 1, start_lane_id: row.vehicles[0][1], end_lane_id: "out", active: order.map(index => rows[index]), pending: [] });
    const input = { speed_caps: brake ? row.vehicles.map(([agent_id]) => ({ agent_id, max_speed_mps: 0 })) : [] };
    const touched = new Set(), missed = [], mismatches = [];
    let contacts = 0;
    for (let step = 0; step < 60; step++) {
      const clone = new CorridorWorld({ testUncontrolledSeams: true });
      clone.restoreExactFlow(json, world.checkpointExactFlow());
      const frame = world.step(input);
      if (frameKey(clone.step(input)) !== frameKey(frame)) mismatches.push(step);
      for (const event of frame.events) if (event.type === "vehicle_contact") {
        contacts++;
        assert.notEqual(event.source, "restore", `${label}: step ${step}: the live run makes no restore contact`);
        touched.add([event.follower_id, event.leader_id].sort().join("|"));
      }
      const agents = frame.observation.agents;
      for (const [index, a] of agents.entries()) for (const b of agents.slice(index + 1)) {
        if (a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
        const key = [a.id, b.id].sort().join("|");
        if (!touched.has(key) && footprintsOverlap(footprint(a), footprint(b))) missed.push(`${step}:${key}`);
      }
      if (frame.done || !agents.length) break;
    }
    assert.ok(contacts > 0, `${label}: the committed pair meets (the scene exercises the seam)`);
    assert.deepEqual(missed, [], `${label}: every overlapping pair has a contact event at or before the overlap (C-CD1)`);
    assert.deepEqual(mismatches, [], `${label}: the restored clone's next frame equals the live frame at every step`);
  }
});

// F2 (the restore leftover): restoreExactFlow over a world that ran another scene (emergency response, driver response) gives the same world state as a restore into a
// new world; the previous run's pedestrian visits, emergency state and driver-response state are not kept.
test("F2: an exact restore over a used world equals a restore into a new world (no emergency, driver-response or pedestrian-visit state survives)", () => {
  const offOf = scenario => ({ ...scenario, manifest: { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, behaviour_legacy: "off" } } });
  const scenario = scene();
  const source = new CorridorWorld();
  source.restoreFlow(scenario, { tick: 9, start_lane_id: "main", end_lane_id: "out", pending: [], active: [
    { ...arrival("challenger", "main"), tick: 7, lane_id: "main", s_m: F(15), speed_mps: 0, wait_reason: "merge_queue" },
    { ...arrival("owner", "feeder"), tick: 5, original_request_tick: 2, lane_id: "out", s_m: 0.9, speed_mps: 0, wait_reason: null } ] });
  for (let tick = 10; tick < 20; tick++) source.step({ receiving_slots: 0 });
  const checkpoint = roundTrip(source.checkpointExactFlow());
  const fresh = new CorridorWorld();
  const expected = JSON.stringify(fresh.restoreExactFlow(scenario, checkpoint));
  const used = {
    emergency: () => {
      const { scenario: emergency, actions } = createEmergencyDemoReplay("red-junction");
      const world = new CorridorWorld();
      world.reset(offOf(emergency));
      for (let index = 0; index < 120; index++) world.step(actions[index] ?? { target_tick: index + 1 });
      const state = world.forkStateForTest();
      assert.ok(state.emergency !== null, "the used world holds emergency state");
      return world;
    },
    driver: () => {
      const world = new CorridorWorld();
      world.reset(offOf(createDriverResponseScenario({ condition: "distracted" })));
      for (let index = 0; index < 220; index++) world.step({});
      assert.ok(world.forkStateForTest().driverResponse !== null, "the used world holds driver-response state");
      return world;
    },
  };
  for (const [name, make] of Object.entries(used)) {
    const world = make();
    assert.equal(JSON.stringify(world.restoreExactFlow(scenario, checkpoint)), expected, `${name}: the restored observation`);
    assert.deepEqual(world.forkStateForTest(), fresh.forkStateForTest(), `${name}: the restored world state`);
    for (let tick = 0; tick < 30; tick++) assert.equal(JSON.stringify(world.step({ receiving_slots: 1 })), JSON.stringify(fresh.step({ receiving_slots: 1 })), `${name}: step ${tick}`);
    fresh.restoreExactFlow(scenario, checkpoint);
  }
});

// F2 round 7 (M7): the onset-proof state is exact-checkpoint state in "off": the per-constraint cause ticks and epochs (cause_history: starts, leader_starts, epochs) and
// the restore's cause (restore_cause: the restored ids, each one's dominating state since the restore, and whether its constraint was active at the restore). Both
// round-trip, and malformed ones throw (an epoch a start names must exist; bounds and leader rows must name restored ids).
test("F2 round 7 (M7): exact checkpoints carry the per-constraint onset state (cause_history, restore_cause) (g27-1b)", () => {
  const bare = () => ({ manifest: { schema_version: "0.1", scenario_id: "onset-state", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
      lane("west", [[-30, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -30, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [100, 0, 0]])] }, arrivals: [] });
  const world = new CorridorWorld();
  world.restoreFlow(bare(), { tick: 1, start_lane_id: "west", end_lane_id: "exit", pending: [], active: [["a-s", "south", 6], ["b-w", "west", 4]].map(([id, laneId, s_m]) =>
    ({ id, lane_id: laneId, s_m, speed_mps: 10, start_lane_id: laneId, type: "car", tick: 1, desired_mps: 10, wait_reason: null })) });
  const fresh = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.deepEqual(fresh.restore_cause, { ids: ["a-s", "b-w"], bounds: [] }, "before the first step: no bound yet, the activity not yet computed");
  world.step();
  const early = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.deepEqual(early.restore_cause.ids, ["a-s", "b-w"]);
  assert.deepEqual(early.restore_cause.leaders.map(([id]) => id), ["a-s", "b-w"]);
  const again = new CorridorWorld();
  again.restoreExactFlow(bare(), early);
  assert.deepEqual(JSON.parse(JSON.stringify(again.checkpointExactFlow())).restore_cause, early.restore_cause, "restore_cause round-trips");
  const history = { starts: [["a-s", 1]], leader_starts: [["a-s", 1], ["b-w", 2]], epochs: [[1, [["a-s", [6, 10, 4]], ["b-w", null]]], [2, [["a-s", [7, 9.6, 4]], ["b-w", [5, 9.6, 4]]]]] };
  const restored = new CorridorWorld();
  restored.restoreExactFlow(bare(), { ...early, cause_history: history });
  assert.deepEqual(JSON.parse(JSON.stringify(restored.checkpointExactFlow())).cause_history, history, "cause_history round-trips");
  for (const bad of [[], { starts: [["a-s", 3]], leader_starts: [], epochs: [[1, []]] }, { starts: [], leader_starts: [], epochs: [[1.5, []]] },
    { starts: [], leader_starts: [], epochs: [[1, [["a-s", [6, 10]]]]] }, { starts: [], leader_starts: [["a-s", NaN]], epochs: [] }]) {
    assert.throws(() => new CorridorWorld().restoreExactFlow(bare(), { ...early, cause_history: bad }), /Invalid exact corridor flow cause history/);
  }
  for (const bad of [{ ...early.restore_cause, bounds: [["x-other", null]] }, { ...early.restore_cause, leaders: [["x-other", false, null]] },
    { ...early.restore_cause, leaders: [["a-s", "yes", null]] }, { ...early.restore_cause, bounds: [["a-s", [1, 2]]] }]) {
    assert.throws(() => new CorridorWorld().restoreExactFlow(bare(), { ...early, restore_cause: bad }), /Invalid exact corridor flow restore cause/);
  }
});
