import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

function scenario(kind) {
  return {
    manifest: { schema_version: "0.1", scenario_id: "roadside-stop", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 520, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [],
      lanes: [{ id: "road", centerline_m: [[0, 0, 0], [160, 0, 0]], width_m: 3.5, successors: [], allowed_types: ["car", "motorcycle"] }],
      roadside_stops: [{ id: "stopped", lane_id: "road", type: "car", s_m: 78,
        lateral_offset_m: kind === "curb-parking" ? -2.8 : 0, kind, clear_tick: 280 }] },
    arrivals: [{ id: "through", tick: 1, type: "car", start_lane_id: "road", end_lane_id: "road", desired_mps: 8, entry_speed_mps: 8 }],
  };
}

test("curb parking preserves the through lane and an occupying stop delays traffic until cleared", () => {
  for (const kind of ["curb-parking", "illegal-stop"]) {
    const world = new CorridorWorld();
    const initial = world.reset(scenario(kind));
    assert.equal(initial.agents.length, 1);
    assert.equal(initial.agents[0].roadside_stop_kind, kind);
    assert.deepEqual(initial.agents[0].velocity_mps, [0, 0, 0]);
    let waits = 0;
    let cleared, completed, step;
    do {
      step = world.step();
      const { tick, agents } = step.observation;
      const through = agents.find(agent => agent.id === "through");
      const stopped = agents.find(agent => agent.id === "stopped");
      assert.equal(Boolean(stopped), tick < 280);
      if (through?.wait_reason === "roadside_stop") waits++;
      if (through && stopped) assert(!footprintsOverlap(footprint(through), footprint(stopped)));
      for (const event of step.events) {
        if (event.type === "roadside_stop_cleared" && event.agent_id === "stopped") cleared = tick;
        if (event.type === "despawn" && event.agent_id === "through") completed = tick;
      }
    } while (!step.done);
    assert.equal(cleared, 280);
    if (kind === "curb-parking") assert(completed < cleared && waits === 0);
    else assert(completed > cleared && waits > 0);
  }
});

test("a stopped footprint can occupy two adjoining lanes while an elevated lane stays open", () => {
  const model = scenario("illegal-stop");
  model.map.roadside_stops[0].lateral_offset_m = 1.75;
  for (const [id, y, z] of [["adjacent", 3.5, 0], ["bridge", 0, 8]]) {
    model.map.lanes.push({ ...model.map.lanes[0], id, centerline_m: [[0, y, z], [160, y, z]] });
    model.arrivals.push({ ...model.arrivals[0], id, start_lane_id: id, end_lane_id: id });
  }
  const world = new CorridorWorld();
  world.reset(model);
  const doneAt = new Map();
  let step;
  do {
    step = world.step();
    for (const event of step.events) if (event.type === "despawn") doneAt.set(event.agent_id, event.tick);
  } while (!step.done);
  assert(doneAt.get("through") > 280 && doneAt.get("adjacent") > 280 && doneAt.get("bridge") < 280);
});

test("rejects duplicate actor IDs and a declared curb vehicle occupying the travel lane", () => {
  const invalid = scenario("curb-parking");
  const world = new CorridorWorld();
  invalid.map.roadside_stops[0].id = "through";
  assert.throws(() => world.reset(invalid), /duplicate.*roadside/i);
  invalid.map.roadside_stops[0].id = "stopped";
  invalid.map.roadside_stops[0].lateral_offset_m = 0.9;
  assert.throws(() => world.reset(invalid), /curb parking.*travel lane/i);
});

test("the same roadside actor produces LiDAR returns until its clearance tick", () => {
  const model = scenario("illegal-stop");
  model.arrivals = [];
  model.map.roadside_stops[0].clear_tick = 2;
  model.range_sensors = { sensors: [{ id: "scan", type: "lidar", position_m: [68, 0, 1], yaw_rad: 0,
    period_ticks: 1, range_m: 30, azimuths_rad: [0] }] };
  const world = new CorridorWorld();
  const initial = world.reset(model);
  // The LiDAR at x = 68 sees the stopped car's rear face (centre s = 78).
  const rearRange = 78 - corridorVehicleFootprint("car").length_m / 2 - 68;
  // The ray intersection and this subtraction round differently when the half length is not a binary fraction.
  assert(Math.abs(initial.range_measurements[0].points[0].range_m - rearRange) < 1e-9);
  assert(Math.abs(world.step().observation.range_measurements[0].points[0].range_m - rearRange) < 1e-9);
  const cleared = world.step();
  assert.equal(cleared.observation.agents.length, 0);
  assert.deepEqual(cleared.observation.range_measurements[0].points, []);
  assert.equal(cleared.events[0].type, "roadside_stop_cleared");
});

test("a motorcycle passes a parked car only when the configured lateral space allows it", () => {
  for (const width of [3.4, 4.2]) {
    const model = scenario("illegal-stop");
    const lane = model.map.lanes[0];
    lane.width_m = width;
    lane.filtering = { start_s_m: 4, end_s_m: 150, width_m: width, side: "left" };
    model.map.roadside_stops[0].clear_tick = 420;
    model.arrivals[0] = { ...model.arrivals[0], type: "motorcycle", entry_speed_mps: 3.5, desired_mps: 3.5 };
    const world = new CorridorWorld();
    world.reset(model);
    let passedBeforeClear = false;
    let step;
    do {
      step = world.step();
      const [rider, parked] = step.observation.agents;
      if (rider && parked) assert(!footprintsOverlap(footprint(rider), footprint(parked)));
      passedBeforeClear ||= step.events.some(event => event.type === "filter_pass" &&
        event.passed_agent_id === "stopped" && event.tick < 420);
    } while (!step.done);
    assert.equal(passedBeforeClear, width === 4.2);
  }
});

test("a pedestrian cannot enter a parked vehicle's footprint and resumes after clearance", () => {
  const model = scenario("illegal-stop");
  model.arrivals = [];
  model.map.roadside_stops[0].clear_tick = 60;
  model.map.crosswalks = [{ id: "cross", path_m: [[78, -3, 0], [78, 3, 0]], conflict_movement_ids: [] }];
  model.pedestrians = [{ id: "ped", crosswalk_id: "cross", tick: 1, speed_mps: 1 }];
  const world = new CorridorWorld();
  world.reset(model);
  let waiting = false;
  let passedAfterClear = false;
  let step;
  do {
    step = world.step();
    const walker = step.observation.agents.find(agent => agent.id === "ped");
    const stop = step.observation.agents.find(agent => agent.id === "stopped");
    if (walker && stop) {
      assert(!footprintsOverlap(footprint(walker), footprint(stop)));
      waiting ||= walker.wait_reason === "roadside_stop";
    }
    if (step.observation.tick >= 60 && step.events.some(event => event.agent_id === "ped" && event.type === "despawn")) passedAfterClear = true;
  } while (!step.done);
  assert(waiting && passedAfterClear);
});
