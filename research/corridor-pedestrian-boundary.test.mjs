import assert from "node:assert/strict";
import test from "node:test";
import { InvalidBoundaryAction } from "./corridor-boundary.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

function fixture() {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], successors,
    width_m: 3.2, allowed_types: ["car"] });
  const world = new CorridorWorld();
  world.reset({
    manifest: { schema_version: "0.1", scenario_id: "pedestrian-boundary", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 80, closed_loop: { model: "lane-following-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("entry", -20, -3, ["outlet"]), lane("outlet", 3, 20, [])],
      movements: [{ id: "through", incoming_lane_id: "entry", outgoing_lane_id: "outlet", path_m: [[-3, 0, 0], [3, 0, 0]] }],
      stop_lines: [], signal_groups: [{ id: "walk", stop_line_ids: [], movement_ids: [] }],
      crosswalks: [{ id: "zebra", path_m: [[0, -2, 0], [0, 2, 0]], signal_group_id: "walk", conflict_movement_ids: ["through"] }] },
    signalIntervals: [{ signal_group_id: "walk", tick: 0, until_tick: 5, state: "red", source: "synthetic" },
      { signal_group_id: "walk", tick: 5, until_tick: 81, state: "green", source: "synthetic" }],
    arrivals: [],
  });
  return world;
}

const walker = { id: "person:probe", crosswalk_id: "zebra", direction: -1, speed_mps: 1 };

test("synchronous pedestrians queue at the curb and exit at the directed endpoint", () => {
  const world = fixture();
  let result = world.step({ target_tick: 1, pedestrian_arrivals: [walker] });
  assert.deepEqual(result.boundary, { requested: [], entered: [], exited: [],
    pedestrians: { requested: [{ id: walker.id, status: "queued" }], entered: [], exited: [] } });
  assert.equal(result.observation.pending.pedestrian, 1);
  const entered = [], exited = [];
  for (let tick = 2; tick <= 60; tick++) {
    result = world.step({ target_tick: tick });
    entered.push(...(result.boundary.pedestrians?.entered ?? []));
    exited.push(...(result.boundary.pedestrians?.exited ?? []));
    if (entered.length && !exited.length) {
      const actor = result.observation.agents.find(row => row.id === walker.id);
      assert.equal(actor?.boundary_external, true);
      assert.ok(actor.position_m[1] >= -2 && actor.position_m[1] <= 2);
    }
  }
  assert.deepEqual(entered, [walker.id]);
  assert.deepEqual(exited, [{ id: walker.id, tick: 46, crosswalk_id: "zebra", direction: -1, position_m: [0, -2, 0] }]);
  assert.equal(result.observation.pending.pedestrian, 0);
  assert.throws(() => world.step({ target_tick: 61, pedestrian_arrivals: [walker] }), InvalidBoundaryAction);
});

test("a rejected pedestrian batch reserves no IDs and consumes no tick", () => {
  const world = fixture();
  const vehicle = { id: walker.id, type: "car", start_lane_id: "entry", end_lane_id: "outlet", desired_mps: 8, entry_front_s_m: CAR_LENGTH_M };
  for (const change of [{ pedestrian_arrivals: [{ ...walker, crosswalk_id: "unknown" }] },
    { pedestrian_arrivals: [walker, walker] }, { pedestrian_arrivals: [{ ...walker, direction: 0 }] },
    { pedestrian_arrivals: [{ ...walker, speed_mps: 0 }] }, { arrivals: [vehicle], pedestrian_arrivals: [walker] }]) {
    assert.throws(() => world.step({ target_tick: 1, ...change }), InvalidBoundaryAction);
  }
  const { observation } = world.step({ target_tick: 1, pedestrian_arrivals: [walker] });
  assert.equal(observation.tick, 1);
  assert.equal(observation.pending.pedestrian, 1);
});

test("physics takes ownership from an external crossing and clearance reports a removal", () => {
  const world = fixture();
  world.step({ target_tick: 1, pedestrian_arrivals: [walker] });
  let crossing;
  for (let tick = 2; tick <= 10; tick++) crossing = world.step({ target_tick: tick });
  const actor = crossing.observation.agents.find(row => row.id === walker.id);
  assert.ok(actor?.boundary_external);
  const after = world.step({ target_tick: 11, physics: { pedestrians: [{ agent_id: walker.id,
    physics_state: "settled", position_m: actor.position_m, yaw_rad: actor.yaw_rad }] } });
  assert.deepEqual(after.boundary.pedestrians.taken_over,
    [{ id: walker.id, tick: 11, crosswalk_id: "zebra", position_m: actor.position_m }]);
  const physical = after.observation.agents.find(row => row.id === walker.id);
  assert.equal(physical.boundary_external, true);
  assert.equal(physical.physics_state, "settled");
  const cleared = world.step({ target_tick: 12, physics: { cleared_pedestrians: [walker.id] } });
  assert.deepEqual(cleared.boundary.pedestrians.removed,
    [{ id: walker.id, tick: 12, crosswalk_id: "zebra", reason: "pedestrian_physics_cleared" }]);
  assert.deepEqual(cleared.boundary.pedestrians.exited, []);
});
