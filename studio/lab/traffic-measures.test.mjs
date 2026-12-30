import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ASSUMED, analyzeReplayFile, analyzeRows } from "./traffic-measures.mjs";

// A hand-made replay, one frame per second (step 1 s), nine frames, two vehicles. Everything below was computed by hand.
//
// Lane "a": (0,0) -> (40,0), stop line at its end, source_end_node "x".  Lane "b": (40,0) -> (80,0), source_end_node "e".
// v1 (car, 4 m long, desired 10 m/s) is the one that finishes; v2 (ego, car, 4 m long) queues behind it and stays.
//
//   t   v1 lane s   speed        v2 lane s   speed   yaw
//   1   a    20     10
//   2   a    30     10
//   3   a    36      0           a    20     5       0
//   4   a    36      0           a    30     0       0
//   5   a    36      0           a    30     0       0
//   6   a    38      2           a    30     0       0
//   7   b     6      6           a    33     3       0.2
//   8   b    12      6           a    33     3       0.2
//   9   (despawn event)          a    33     3       0.2
const scene = {
  type: "scene", protocol_version: 1, manifest: { step_ns: 1_000_000_000 },
  map: {
    lanes: [
      { id: "a", centerline_m: [[0, 0, 0], [40, 0, 0]], source_end_node: "x" },
      { id: "b", centerline_m: [[40, 0, 0], [80, 0, 0]], source_end_node: "e" },
    ],
    stop_lines: [{ id: "sl", lane_id: "a" }],
  },
};
const car = (id, lane, s, speed, yaw = 0) => ({
  id, type: "car", length_m: 4, lane_id: lane, s_m: s, position_m: [lane === "a" ? s : 40 + s, 0, 0], yaw_rad: yaw, velocity_mps: [speed, 0, 0],
});
const frame = (t, agents, events = []) => ({ type: "frame", observation: { tick: t, time_ns: t * 1e9, agents }, events });
const rows = [
  scene,
  frame(1, [car("v1", "a", 20, 10)]),
  frame(2, [car("v1", "a", 30, 10)]),
  frame(3, [car("v1", "a", 36, 0), car("v2", "a", 20, 5)]),
  frame(4, [car("v1", "a", 36, 0), car("v2", "a", 30, 0)], [{ type: "contact", agent_ids: ["v1", "v2"] }, { type: "tolerated_touch" }]),
  frame(5, [car("v1", "a", 36, 0), car("v2", "a", 30, 0)], [{ type: "tolerated_touch" }]),
  frame(6, [car("v1", "a", 38, 2), car("v2", "a", 30, 0)], [{ type: "vehicle_signal_violation", agent_id: "v1" }, { type: "stop_sign_rolling_pass" }]),
  frame(7, [car("v1", "b", 6, 6), car("v2", "a", 33, 3, 0.2)]),
  frame(8, [car("v1", "b", 12, 6), car("v2", "a", 33, 3, 0.2)]),
  frame(9, [car("v2", "a", 33, 3, 0.2)], [{ type: "despawn", agent_id: "v1", reason: "route_completed" }, { type: "despawn", agent_id: "ped-1", reason: "route_completed" }]),
];
const arrivals = [{ id: "v1", desired_mps: 10 }, { id: "v2", desired_mps: 10 }];
const options = { arrivals, egoId: "v2", binS: 2 };

const byName = list => Object.fromEntries(list.map(m => [m.name, m]));
const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);

test("throughput: completed vehicles per hour over the simulated time, per exit node and in total", () => {
  const { measures } = analyzeRows(rows, options);
  const m = byName(measures);
  // 1 vehicle in 9 s = 400 veh/h; the pedestrian despawn is not a vehicle and is not counted.
  close(m["traffic.throughput_veh_h"].value, 400, "throughput");
  assert.equal(m["traffic.throughput_veh_h"].unit, "veh/h");
  close(m["traffic.exit.e.throughput_veh_h"].value, 400, "exit e");
  assert.equal(m["traffic.completed_count"].value, 1);
});

test("travel time and delay of completed vehicles", () => {
  const m = byName(analyzeRows(rows, options).measures);
  // v1 enters in the frame of t = 1 and its despawn is in the frame of t = 9: 8 s.
  close(m["traffic.travel_time_mean_s"].value, 8, "travel time");
  // Path 10 + 6 + 0 + 0 + 2 + 8 + 6 = 32 m at 10 m/s is 3.2 s; delay 8 - 3.2 = 4.8 s.
  close(m["traffic.delay_mean_s"].value, 4.8, "delay");
  assert.equal(m["traffic.delay_mean_s"].unit, "s/veh");
});

test("mean speed is the time-weighted mean over vehicle-frames, per lane and overall", () => {
  const m = byName(analyzeRows(rows, options).measures);
  // Lane a: v1 10+10+0+0+0+2 = 22 and v2 5+0+0+0+3+3+3 = 14 over 6 + 7 = 13 vehicle-frames of 1 s.
  close(m["traffic.lane.a.mean_speed_kmh"].value, (36 / 13) * 3.6, "lane a");
  close(m["traffic.lane.b.mean_speed_kmh"].value, 6 * 3.6, "lane b");
  close(m["traffic.mean_speed_kmh"].value, (48 / 15) * 3.6, "overall");
  assert.equal(m["traffic.lane.a.mean_speed_kmh"].unit, "km/h");
});

test("queue length: the stopped chain behind the stop line", () => {
  const m = byName(analyzeRows(rows, options).measures);
  // t4 and t5: v1 (front 2 m from the line) and v2 (front 2 m behind v1's rear) both stopped; v2's rear is 12 m before the line.
  // t3: only v1 is stopped, its rear is 6 m before the line. From t6 v1 moves, so nothing is queued.
  close(m["traffic.queue.a.max_m"].value, 12, "lane a queue");
  close(m["traffic.queue_max_m"].value, 12, "overall queue");
  assert.ok(!("traffic.queue.b.max_m" in m), "lane b has no stop line");
  assert.equal(m["traffic.queue_max_m"].unit, "m");
});

test("stops per completed vehicle: a stop is speed below the threshold after moving, counted when the vehicle sets off again", () => {
  const m = byName(analyzeRows(rows, options).measures);
  close(m["traffic.stops_per_vehicle"].value, 1, "stops");
  assert.equal(m["traffic.stops_per_vehicle"].unit, "stops/veh");
  // A vehicle that is still stopped at the end, or never moved, has no completed stop; v2 is also not a completed vehicle.
});

test("event counts use the core's event names and are present as zero", () => {
  const m = byName(analyzeRows(rows, options).measures);
  assert.equal(m["traffic.contact_count"].value, 1);
  assert.equal(m["traffic.incident_count"].value, 1);
  assert.equal(m["traffic.tolerated_touch_count"].value, 2);
  assert.equal(m["traffic.red_light_violation_count"].value, 1);
  assert.equal(m["traffic.stop_line_violation_count"].value, 1);
  const quiet = byName(analyzeRows([scene, frame(1, [car("v1", "a", 20, 10)])], options).measures);
  for (const name of ["contact_count", "incident_count", "tolerated_touch_count", "red_light_violation_count", "stop_line_violation_count"]) {
    assert.equal(quiet[`traffic.${name}`].value, 0, name);
  }
});

test("ego measures: minimum time to collision, hardest braking, largest lateral acceleration", () => {
  const m = byName(analyzeRows(rows, options).measures);
  // t3: leader v1 in the same lane, gap 36 - 20 - 4 = 12 m, closing 5 - 0 = 5 m/s: 2.4 s. No other frame closes.
  close(m["traffic.ego.min_ttc_s"].value, 2.4, "ttc");
  // 5 m/s to 0 in 1 s.
  close(m["traffic.ego.max_decel_mps2"].value, 5, "decel");
  // t7: speed 3 m/s, yaw changes by 0.2 rad in 1 s.
  close(m["traffic.ego.max_lat_accel_mps2"].value, 0.6, "lateral");
  assert.ok(!Object.keys(byName(analyzeRows(rows, { arrivals, binS: 2 }).measures)).some(name => name.startsWith("traffic.ego.")), "no ego id, no ego measures");
});

test("yaw changes are wrapped to the shortest turn", () => {
  const spin = [scene, frame(1, [car("e", "a", 5, 2, 3.1)]), frame(2, [car("e", "a", 7, 2, -3.1)])];
  const m = byName(analyzeRows(spin, { egoId: "e" }).measures);
  close(m["traffic.ego.max_lat_accel_mps2"].value, 2 * (2 * Math.PI - 6.2), "wrapped yaw");
});

test("time series in bins of binS seconds, a frame belonging to the bin that ends at or after it", () => {
  const { series } = analyzeRows(rows, options);
  assert.equal(series.schema, "junction-traffic-series-v1");
  assert.equal(series.bin_s, 2);
  const at = Object.fromEntries(series.points.map(p => [p.t_end_s, p]));
  assert.deepEqual(series.points.map(p => p.t_end_s), [2, 4, 6, 8, 9]);
  close(at[2].speed_kmh, 36, "bin 1 speed");                 // t1, t2: 10 m/s
  close(at[4].speed_kmh, 1.25 * 3.6, "bin 2 speed");          // t3, t4: (0 + 5 + 0 + 0) / 4
  close(at[6].speed_kmh, 0.5 * 3.6, "bin 3 speed");           // t5, t6: (0 + 0 + 2 + 0) / 4
  assert.equal(at[2].queue_m, 0);
  close(at[4].queue_m, 12, "bin 2 queue");
  close(at[6].queue_m, 12, "bin 3 queue");
  assert.equal(at[8].queue_m, 0);
  // The completion is in the frame of t9: the last bin is 1 s wide (8 < t <= 9), so one vehicle is 3600 veh/h there.
  close(at[9].flow_veh_h, 3600, "last bin flow");
  assert.equal(at[8].flow_veh_h, 0);
});

test("a replay without frames, or without vehicles, gives counts only and no invented means", () => {
  const empty = byName(analyzeRows([scene], options).measures);
  assert.deepEqual(Object.keys(empty), []);
  const none = analyzeRows([scene, frame(1, [])], options);
  const m = byName(none.measures);
  assert.equal(m["traffic.completed_count"].value, 0);
  assert.equal(m["traffic.throughput_veh_h"].value, 0);
  assert.ok(!("traffic.travel_time_mean_s" in m));
  assert.ok(!("traffic.mean_speed_kmh" in m));
});

test("thresholds are documented assumptions and can be overridden", () => {
  assert.equal(ASSUMED.queueSpeedMps.status, "假設");
  assert.equal(ASSUMED.queueGapM.status, "假設");
  assert.equal(ASSUMED.stopSpeedMps.status, "假設");
  // v1's front is 2 m from the stop line: with a 1.5 m gap no chain starts, so the queue is 0; with 2 m it is the same 12 m.
  assert.equal(byName(analyzeRows(rows, { ...options, queueGapM: 1.5 }).measures)["traffic.queue_max_m"].value, 0);
  close(byName(analyzeRows(rows, { ...options, queueGapM: 2 }).measures)["traffic.queue_max_m"].value, 12, "gap 2");
});

test("analyzeReplayFile reads a JSONL replay and skips lines that do not parse", async () => {
  const dir = await mkdtemp(join(tmpdir(), "traffic-measures-"));
  try {
    const path = join(dir, "replay.jsonl");
    await writeFile(path, `${rows.map(row => JSON.stringify(row)).join("\n")}\nnot json\n`);
    const result = await analyzeReplayFile(path, options);
    assert.equal(result.skipped, 1);
    close(byName(result.measures)["traffic.delay_mean_s"].value, 4.8, "delay from file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a frame at time 0 has no weight and the simulated time is the time of the last frame", () => {
  const withStart = [scene, frame(0, []), ...rows.slice(1)];
  const m = byName(analyzeRows(withStart, options).measures);
  close(m["traffic.throughput_veh_h"].value, 400, "throughput with a tick-0 frame");
  const { series } = analyzeRows(withStart, options);
  assert.deepEqual(series.points.map(p => p.t_end_s), [2, 4, 6, 8, 9]);
});
