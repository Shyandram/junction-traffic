import assert from "node:assert/strict";
import test from "node:test";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

// Centre of a bus whose front is at the s = 120 stop line (the aligned platform and the red-light wait position).
const BUS_HALF_M = corridorVehicleFootprint("bus").length_m / 2;
const AT_LINE_S = 120 - BUS_HALF_M;

function scenario({ station = 98, green = 410 } = {}) {
  const lane = (id, x0, x1, y, types, successors = []) => ({ id, centerline_m: [[x0, y, 0], [x1, y, 0]],
    width_m: 3.5, allowed_types: types, successors });
  return {
    manifest: { schema_version: "0.1", scenario_id: "arterial-transit-test", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 800, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("bus-in", 0, 120, 0, ["bus"], ["bus-out"]), lane("bus-out", 126, 250, 0, ["bus"]),
      lane("mixed", 0, 250, -6, ["car", "motorcycle"]),
    ], movements: [{ id: "bus-cross", incoming_lane_id: "bus-in", outgoing_lane_id: "bus-out", path_m: [[120, 0, 0], [126, 0, 0]] }],
    stop_lines: [{ id: "bus-line", lane_id: "bus-in", line_m: [[120, -1.75, 0], [120, 1.75, 0]] }],
    signal_groups: [{ id: "bus-signal", movement_ids: ["bus-cross"], stop_line_ids: ["bus-line"] }],
    transit_stops: [{ id: "platform", lane_id: "bus-in", center_s_m: station, dwell_ticks: 80 }],
    },
    signalIntervals: [
      { signal_group_id: "bus-signal", tick: 0, until_tick: green, state: "red", source: "synthetic" },
      { signal_group_id: "bus-signal", tick: green, until_tick: 801, state: "green", source: "synthetic" },
    ],
    arrivals: [
      { id: "bus1", type: "bus", tick: 1, start_lane_id: "bus-in", end_lane_id: "bus-out", desired_mps: 10,
        transit_stop_ids: ["platform"] },
      { id: "bus2", type: "bus", tick: 30, start_lane_id: "bus-in", end_lane_id: "bus-out", desired_mps: 10,
        transit_stop_ids: ["platform"] },
      { id: "motor", type: "motorcycle", tick: 1, start_lane_id: "mixed", end_lane_id: "mixed", desired_mps: 10 },
    ],
  };
}

function run(input) {
  const world = new CorridorWorld();
  world.reset(input);
  const frames = [];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return { frames, events: frames.flatMap(frame => frame.events) };
}

test("scheduled buses dwell once at the platform, then wait separately at a downstream red light", () => {
  const input = scenario();
  const { frames, events } = run(input);
  const arrivals = events.filter(row => row.type === "transit_stop_arrive");
  const departures = events.filter(row => row.type === "transit_stop_depart");
  assert.deepEqual(arrivals.map(row => row.agent_id), ["bus1", "bus2"]);
  assert.deepEqual(departures.map(row => row.agent_id), ["bus1", "bus2"]);
  assert.equal(departures[0].tick - arrivals[0].tick, 81);
  assert(arrivals[1].tick > departures[0].tick);
  const inService = frames[arrivals[0].tick - 1].observation.agents.find(row => row.id === "bus1");
  assert(Math.abs(inService.s_m - 98) < 1e-8);
  assert.equal(inService.transit_stop.phase, "dwelling");
  assert.deepEqual(inService.velocity_mps, [0, 0, 0]);
  assert(frames.some(frame => frame.observation.agents.some(row => row.id === "bus1" && row.wait_reason === "signal" &&
    Math.abs(row.s_m - AT_LINE_S) < 1e-8 && !row.transit_stop)));
  assert.deepEqual(events.filter(row => row.type === "despawn").map(row => row.agent_id).toSorted(), ["bus1", "bus2", "motor"]);
});

test("an aligned platform finishes the same service during red and only departs on green", () => {
  const { frames, events } = run(scenario({ station: AT_LINE_S }));
  const arrive = events.find(row => row.type === "transit_stop_arrive" && row.agent_id === "bus1");
  const depart = events.find(row => row.type === "transit_stop_depart" && row.agent_id === "bus1");
  assert(arrive.tick + 80 < 410);
  const red = frames[389].observation.agents.find(row => row.id === "bus1");
  assert.equal(red.transit_stop.phase, "ready");
  assert.equal(red.wait_reason, "signal");
  assert.equal(depart.tick, 411);
  assert.equal(events.filter(row => row.type === "transit_stop_arrive" && row.agent_id === "bus1").length, 1);
});

test("rejects a berth outside the lane, a station behind the entry, and a motorcycle on a bus-only lane", () => {
  const outside = scenario({ station: 119 });
  assert.throws(() => new CorridorWorld().reset(outside), /Transit stop.*body/i);
  const behind = scenario();
  behind.arrivals[0].entry_front_s_m = 110;
  assert.throws(() => new CorridorWorld().reset(behind), /Transit stop.*order|Transit stop.*behind/i);
  const wrongType = scenario();
  wrongType.arrivals[0].type = "motorcycle";
  delete wrongType.arrivals[0].transit_stop_ids;
  assert.throws(() => new CorridorWorld().reset(wrongType), /No route for bus1/);
  const narrow = scenario();
  narrow.map.lanes.find(lane => lane.id === "bus-out").width_m = 2.4;
  assert.throws(() => new CorridorWorld().reset(narrow), /Transit vehicle body exceeds/);
});

test("synchronous input preserves station service and keeps a capped bus at the berth", () => {
  const input = scenario({ station: 98 });
  Object.assign(input.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const request = { ...input.arrivals[0], entry_front_s_m: 12 };
  input.arrivals = [];
  const world = new CorridorWorld(), replay = new CorridorWorld();
  world.reset(input);
  replay.reset(input);
  let arrived, departed;
  for (let tick = 1; tick <= 520; tick++) {
    const action = { target_tick: tick, ...(tick === 1 && { arrivals: [request] }),
      ...(arrived && tick <= arrived.tick + 100 && { speed_caps: [{ agent_id: "bus1", max_speed_mps: 0 }] }) };
    const frame = world.step(action);
    assert.deepEqual(frame, replay.step(structuredClone(action)));
    arrived ??= frame.events.find(row => row.type === "transit_stop_arrive");
    departed ??= frame.events.find(row => row.type === "transit_stop_depart");
  }
  assert.equal(departed.tick - arrived.tick, 101);

  // A berth whose body reaches the end of the 124 m outbound lane.
  input.map.transit_stops.push({ id: "edge", lane_id: "bus-out", center_s_m: 124 - BUS_HALF_M, dwell_ticks: 10 });
  const boundary = new CorridorWorld();
  boundary.reset(input);
  assert.throws(() => boundary.step({ target_tick: 1, arrivals: [{ ...request, transit_stop_ids: ["edge"] }] }),
    /Transit stop.*outbound boundary/);
  assert(boundary.step({ target_tick: 1, arrivals: [request] }).observation.agents.some(row => row.id === "bus1"));
});

test("a disabled bus reports unserved stops before changing its route to the failure plan", () => {
  const input = scenario();
  Object.assign(input.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(input);
  world.step({ target_tick: 1 });
  const frame = world.step({ target_tick: 2, vehicle_failures: [{ agent_id: "bus1", max_speed_mps: 2 }] });
  const event = frame.events.find(row => row.type === "transit_service_interrupted");
  assert.deepEqual(event?.remaining_stop_ids, ["platform"]);
  assert.equal(event.reason, "vehicle_failure");
  const next = world.step({ target_tick: 3 });
  assert(!next.events.some(row => row.type === "transit_service_interrupted"));
});
