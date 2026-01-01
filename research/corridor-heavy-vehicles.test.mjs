import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleFootprint, corridorVehicleProfile, corridorVehicleSpacing } from "./corridor-world.mjs";

const HEAVY = "heavy_vehicle";
const ARTICULATED = "articulated_vehicle";
// Body size of the corridor profile (from the mapped library variant, library batch 3; research/corridor-library.test.mjs
// checks it against the library). The articulated variant's values are legacy, so it keeps the engine's numbers.
const body = type => {
  const { length, width, height } = corridorVehicleProfile(type);
  return { length_m: length, width_m: width, height_m: height };
};
const CAR_HALF_M = corridorVehicleFootprint("car").length_m / 2;

function scenario({ types = ["car", HEAVY, ARTICULATED], outletLength = 60, externalFlow = true, arrivals = [] } = {}) {
  const lane = (id, start, end, successors = []) => ({
    id, centerline_m: [start, end], successors, allowed_types: types,
  });
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "heavy-vehicle-corridor", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: externalFlow },
    },
    map: {
      topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [],
      lanes: [
        lane("main", [0, 0, 0], [60, 0, 0], ["outlet"]),
        lane("feeder", [60, -60, 0], [60, 0, 0], ["outlet"]),
        lane("outlet", [60, 0, 0], [60 + outletLength, 0, 0]),
      ],
      merge_zones: [{ target_lane_id: "outlet", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15 }],
    },
    arrivals,
  };
}

function arrival(id, type, startLane = "main", endLane = "outlet") {
  return { id, type, start_lane_id: startLane, end_lane_id: endLane, desired_mps: 12 };
}

test("native heavy vehicles use their physical dimensions and accelerations", () => {
  const world = new CorridorWorld();
  const initial = world.reset(scenario());
  assert.deepEqual(initial.pending, { car: 0, motorcycle: 0, [HEAVY]: 0, [ARTICULATED]: 0 });
  const [heavy, articulated] = [body(HEAVY), body(ARTICULATED)];
  assert.deepEqual(corridorVehicleFootprint(HEAVY), { length_m: heavy.length_m, width_m: heavy.width_m });
  assert.deepEqual(corridorVehicleFootprint(ARTICULATED), { length_m: 16.5, width_m: 2.55 });
  assert.deepEqual(corridorVehicleSpacing(HEAVY), { length_m: heavy.length_m, gap_m: 2.5 });
  assert.deepEqual(corridorVehicleSpacing(ARTICULATED), { length_m: 16.5, gap_m: 3 });

  const { observation } = world.step({ arrivals: [arrival("truck", HEAVY), arrival("tractor", ARTICULATED, "feeder")] });
  assert.deepEqual(observation.agents.map(({ type, length_m, width_m, height_m, s_m }) => [type, length_m, width_m, height_m, s_m]),
    [[HEAVY, heavy.length_m, heavy.width_m, heavy.height_m, heavy.length_m / 2],
      [ARTICULATED, articulated.length_m, articulated.width_m, articulated.height_m, articulated.length_m / 2]]);
  const { applied_actions } = world.step();
  assert(Math.abs(applied_actions.truck.acceleration_mps2 - 1.3) < 1e-9);
  assert(Math.abs(applied_actions.tractor.acceleration_mps2 - 1) < 1e-9);
});

test("pending vehicle types follow map permissions while legacy counters keep their shape", () => {
  const world = new CorridorWorld();
  assert.deepEqual(world.reset(scenario({ types: ["car"] })).pending, { car: 0, motorcycle: 0 });
  assert.deepEqual(world.reset(scenario({ types: ["car", HEAVY] })).pending, { car: 0, motorcycle: 0, [HEAVY]: 0 });
});

test("shared LiDAR sees the modeled heavy vehicle roof above a passenger car", () => {
  const scene = scenario();
  scene.range_sensors = { sensors: [{ id: "roofline", type: "lidar", position_m: [-5, 0, 2.8],
    yaw_rad: 0, period_ticks: 1, range_m: 40, azimuths_rad: [0] }] };
  const sample = type => {
    const world = new CorridorWorld();
    world.reset(scene);
    const { observation } = world.step({ arrivals: [arrival(type, type)] });
    return observation.range_measurements[0].points;
  };
  assert.deepEqual(sample("car"), []);
  assert.equal(sample(HEAVY)[0].range_m, 5);
  assert.equal(sample(ARTICULATED)[0].range_m, 5);
});

test("heavy vehicle entrance queues preserve type counts and FIFO order across exact restore", () => {
  const scene = scenario();
  const world = new CorridorWorld();
  world.reset(scene);
  const queued = world.step({ arrivals: [arrival("first", HEAVY), arrival("second", ARTICULATED), arrival("third", HEAVY)] });
  assert.deepEqual(queued.observation.pending, { car: 0, motorcycle: 0, [HEAVY]: 1, [ARTICULATED]: 1 });
  assert.equal(world.pendingAt("main"), 2);
  const resumed = new CorridorWorld();
  const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.deepEqual(resumed.restoreExactFlow(scene, checkpoint), queued.observation);
  const departures = [];
  for (let tick = 0; tick < 150 && departures.length < 2; tick++) {
    const step = world.step();
    assert.deepEqual(resumed.step(), step);
    departures.push(...step.events.filter(event => event.type === "spawn").map(event => event.agent_id));
  }
  assert.deepEqual(departures, ["second", "third"]);
  assert.equal(resumed.pendingAt("main"), 0);
});

test("the articulated rear holds the merge for its entire clearing tick", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  const active = [
    { id: "owner", type: ARTICULATED, tick: 1, desired_mps: 12, lane_id: "outlet", s_m: 12, speed_mps: 5, wait_reason: null },
    { id: "waiting", type: "car", tick: 1, desired_mps: 12, start_lane_id: "feeder", lane_id: "feeder", s_m: 45 - CAR_HALF_M, // front at the hold line
      speed_mps: 0, wait_reason: null },
  ];
  world.restoreFlow(scene, { tick: 1, start_lane_id: "main", end_lane_id: "outlet", active, pending: [] });
  const clearing = world.step();
  assert(clearing.observation.agents[0].s_m > 12.25);
  assert.equal(clearing.observation.agents[1].s_m, 45 - CAR_HALF_M);
  assert.equal(clearing.observation.agents[1].wait_reason, "merge_queue");
  assert(!clearing.events.some(event => event.type === "merge_zone_enter"));
  assert(world.step().events.some(event => event.type === "merge_zone_enter" && event.agent_id === "waiting"));
});

test("long vehicles need enough route beyond a merge to clear it before terminating", () => {
  const truck = { ...arrival("truck", HEAVY), tick: 1 };
  const trailer = { ...arrival("trailer", ARTICULATED), tick: 1 };
  const world = new CorridorWorld();
  assert.doesNotThrow(() => world.reset(scenario({ externalFlow: false, outletLength: 12, arrivals: [truck] })));
  assert.throws(() => world.reset(scenario({ externalFlow: false, outletLength: 12, arrivals: [trailer] })),
    /too short to clear the merge outlet/);
  assert.throws(() => world.reset(scenario({ outletLength: 12, arrivals: [truck] })), /too short to clear the merge outlet/);
  const through = scenario({ outletLength: 12, arrivals: [{ ...trailer, end_lane_id: "after-outlet" }] });
  through.map.lanes[2].successors = ["after-outlet"];
  through.map.lanes.push({ id: "after-outlet", centerline_m: [[72, 0, 0], [122, 0, 0]], successors: [],
    allowed_types: [ARTICULATED] });
  assert.doesNotThrow(() => world.reset(through));
});

test("route clearance uses the merge's configured outlet distance", () => {
  const truck = { ...arrival("truck", HEAVY), tick: 1 };
  const scene = scenario({ outletLength: 18, arrivals: [truck] });
  const world = new CorridorWorld();
  assert.doesNotThrow(() => world.reset(scene));
  scene.map.merge_zones[0].outlet_clearance_m = 10;
  assert.throws(() => world.reset(scene), /too short to clear the merge outlet/);
});
