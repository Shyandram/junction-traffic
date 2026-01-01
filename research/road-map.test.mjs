import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { ReplayWorld } from "./replay.mjs";
import { createLaneNetwork, validateMap } from "./road-map.mjs";

function lane(id, centerline_m, successors = [], allowed_types = ["car", "motorcycle"]) {
  return { id, centerline_m, successors, allowed_types };
}

function overpass() {
  return {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("approach", [[0, -140, 0], [0, -120, 0]], ["lower", "ramp"]),
      lane("lower", [[0, -120, 0], [0, 10, 0]]),
      lane("ramp", [[0, -120, 0], [-35, -85, 2], [-50, -10, 5], [-15, 0, 6]], ["deck"], ["car"]),
      lane("deck", [[-15, 0, 6], [15, 0, 6]]),
    ],
    movements: [],
    stop_lines: [],
    signal_groups: [],
  };
}

test("routes across levels only through the declared ramp for eligible agents", () => {
  const network = createLaneNetwork(overpass());
  assert.deepEqual(network.findRoute("approach", "deck", "car"), ["approach", "ramp", "deck"]);
  assert.equal(network.findRoute("approach", "deck", "motorcycle"), null);
  assert.equal(network.findRoute("lower", "deck", "car"), null);
  assert.equal(network.findRoute("deck", "approach", "car"), null);
  assert.deepEqual(network.findRoute("lower", "lower", "car"), ["lower"]);
  assert.equal(network.findRoute("ramp", "ramp", "motorcycle"), null);
  assert.throws(() => network.findRoute("missing", "deck", "car"), /Unknown route start: missing/);
});

test("weighted routes account for distance, speed, and excluded lanes", () => {
  const map = { ...overpass(), lanes: [
    lane("start", [[-10, 0, 0], [0, 0, 0]], ["detour", "short-a"]),
    { ...lane("detour", [[0, 0, 0], [0, 110, 0], [80, 110, 0], [80, 0, 0]], ["end"]), speed_limit_mps: 20 },
    { ...lane("short-a", [[0, 0, 0], [40, 0, 0]], ["short-b"]), speed_limit_mps: 4 },
    { ...lane("short-b", [[40, 0, 0], [80, 0, 0]], ["end"]), speed_limit_mps: 4 },
    lane("end", [[80, 0, 0], [90, 0, 0]]),
  ] };
  const direct = ["start", "short-a", "short-b", "end"];
  const detour = ["start", "detour", "end"];
  assert.deepEqual(createLaneNetwork(map).findRoute("start", "end", "car"), detour);
  const shortest = createLaneNetwork(map, { routing: "distance" });
  assert.deepEqual(shortest.findRoute("start", "end", "car"), direct);
  assert.deepEqual(shortest.findRoute("start", "end", "car", { excludedLanes: new Set(["short-b"]) }), detour);
  assert.deepEqual(createLaneNetwork(map, { routing: "free-flow-time" }).findRoute("start", "end", "car"), detour);
  map.lanes[1].speed_limit_mps = 10;
  assert.deepEqual(createLaneNetwork(map, { routing: "free-flow-time" }).findRoute("start", "end", "car"), direct);
  const world = new CorridorWorld();
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "weighted-route", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: 1e8, duration_ticks: 100,
    closed_loop: { model: "lane-following-v1", routing: "distance" } }, map,
  arrivals: [{ id: "car", type: "car", tick: 1, start_lane_id: "start", end_lane_id: "end", desired_mps: 4 }] });
  const entered = new Set();
  let frame;
  do {
    frame = world.step();
    for (const event of frame.events) if (event.type === "lane_enter") entered.add(event.lane_id);
  } while (!frame.done);
  assert(entered.has("short-a"));
  assert(!entered.has("detour"));
  map.route_restrictions = [{ id: "no-direct", kind: "no", lane_groups: [["start"], ["short-a"], ["short-b"]] }];
  assert.deepEqual(createLaneNetwork(map, { routing: "distance" }).findRoute("start", "end", "car"), detour);
  assert.equal(createLaneNetwork(map, { routing: "distance" }).findRoute("short-a", "end", "car",
    { prefixLanes: ["start"], excludedLanes: new Set(["detour"]) }), null);
  assert.throws(() => createLaneNetwork(map, { routing: "unknown" }), /routing mode/);
});

test("a queue clearance cost depends on when the route reaches that stop line", () => {
  const model = { ...overpass(), movements: [], lanes: [
    lane("start", [[-10, 0, 0], [0, 0, 0]], ["short", "detour"]),
    lane("short", [[0, 0, 0], [40, 0, 0]], ["end"]),
    lane("detour", [[0, 0, 0], [20, 20, 0], [40, 0, 0]], ["end"]),
    lane("end", [[40, 0, 0], [60, 0, 0]]),
  ].map(row => ({ ...row, speed_limit_mps: 10 })) };
  const network = createLaneNetwork(model, { routing: "free-flow-time" });
  const laneDelays = new Map([["short", 12]]);
  const timing = { clearanceByLane: new Map([["short", 12]]), elapsed: 0 };
  assert.deepEqual(network.findRoute("start", "end", "car", { laneDelays, timing }), ["start", "detour", "end"]);
  timing.elapsed = 10;
  const route = network.findRoute("start", "end", "car", { laneDelays, timing });
  assert.deepEqual(route, ["start", "short", "end"]);
  assert.equal(network.routeCost(route, laneDelays, timing), 6);
  assert.deepEqual(network.findRoute("start", "end", "car", { laneDelays, timing, excludedLanes: new Set(["short"]) }),
    ["start", "detour", "end"]);
});

test("rejects a direct successor across a vertical gap", () => {
  const map = overpass();
  map.lanes[2].centerline_m.at(-1)[2] = 0;
  assert.throws(() => validateMap(map), /Disconnected lane seam: ramp -> deck/);
});

test("validates both ends of a connector on a declared directed edge", () => {
  const map = overpass();
  map.lanes[2].centerline_m.at(-1)[0] = -20;
  map.movements = [{
    id: "ramp-merge", incoming_lane_id: "ramp", outgoing_lane_id: "deck",
    path_m: [[-20, 0, 6], [-15, 0, 6]],
  }];
  assert.deepEqual(createLaneNetwork(map).findRoute("ramp", "deck", "car"), ["ramp", "deck"]);
  map.movements[0].path_m.reverse();
  assert.throws(() => validateMap(map), /Disconnected movement path: ramp-merge/);
  map.movements[0].path_m.reverse();
  map.lanes[2].successors = [];
  assert.throws(() => validateMap(map), /Undeclared successor for movement: ramp-merge/);
});

test("rejects unsupported topology versions and duplicate or invalid lane geometry", () => {
  assert.throws(() => validateMap({ ...overpass(), topology_version: "typo" }), /Unsupported topology version/);
  const map = overpass();
  map.lanes[0].successors.push("ramp");
  assert.throws(() => validateMap(map), /Duplicate successor lane: approach/);
  map.lanes[0].successors.pop();
  map.lanes[0].centerline_m[0] = map.lanes[0].centerline_m[1];
  assert.throws(() => validateMap(map), /Invalid centerline: approach/);
});

test("destination groups can only join terminal lanes on a common cross-section", () => {
  const map = overpass();
  map.lanes = [lane("left", [[-10, 0, 0], [70, 0, 0]]), lane("right", [[15, 3.5, 0], [70, 3.5, 0]])];
  const group = { id: "outlet", lane_ids: ["left", "right"] };
  map.destination_groups = [group];
  assert.doesNotThrow(() => validateMap(map));
  map.lanes[1].centerline_m.forEach(point => { point[2] = 6; });
  assert.throws(() => validateMap(map), /common terminal cross-section/);
  map.lanes[1].centerline_m.forEach(point => { point[2] = 0; });
  map.lanes[1].centerline_m.at(-1)[0] = 72;
  assert.throws(() => validateMap(map), /common terminal cross-section/);
  group.lane_ids = ["left", "missing"];
  assert.throws(() => validateMap(map), /Expected terminal lane missing/);
});

test("a layered map with a broken seam cannot reset the replay world", async t => {
  const map = overpass();
  map.lanes[2].centerline_m.at(-1)[2] = 0;
  const scenario = {
    manifest: {
      schema_version: "0.1", scenario_id: "broken", site_id: "overpass",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 1,
    },
    map,
    signalIntervals: [],
    async *frames() { yield { tick: 0, agents: [], events: [] }; },
  };
  const world = new ReplayWorld();
  t.after(() => world.close());
  await assert.rejects(world.reset(scenario), /Disconnected lane seam: ramp -> deck/);
  assert.equal((await world.reset({ ...scenario, map: overpass() })).tick, 0);
});
