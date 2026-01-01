import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileDirectedLine } from "./directed-line-observer.mjs";

function markings() {
  return {
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [], movements: [],
    stop_lines: [
      { id: "stopline:A", line_m: [[0, -2, 0], [0, 2, 0]], source: { approach_id: "A" } },
      { id: "stopline:C", line_m: [[32, 1, 0], [32, -3, 0]], source: { approach_id: "C" } },
    ],
    exit_lines: [
      { id: "exitline:C", line_m: [[30, 2, 0], [30, -2, 0]], source: { approach_id: "C" } },
      { id: "exitline:A", line_m: [[-2, -3, 0], [-2, 1, 0]], source: { approach_id: "A" } },
    ],
    signal_groups: [
      { id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "through" } },
      { id: "AL", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "left" } },
      { id: "CT", movement_ids: [], stop_line_ids: ["stopline:C"], source: { approach_id: "C", turn: "through" } },
    ],
    import_metadata: { format: "amit-si", controls_resolved: false },
  };
}

test("registers one through movement using exact field markings and an offset measurement line", () => {
  const source = markings();
  const untouched = structuredClone(source);
  const { map, observation } = buildAmitThroughGeometry(source, { approachLengthM: 20, exitLengthM: 10, upstreamOffsetM: 8 });

  assert.deepEqual(source, untouched);
  assert.deepEqual(map.coordinate_frame, source.coordinate_frame);
  assert.equal(map.import_metadata.controls_resolved, true);
  assert.equal(map.import_metadata.operational_scope, "single_through_movement");
  assert.deepEqual(map.lanes.map(({ id, centerline_m }) => [id, centerline_m]), [
    ["approach", [[-20, 0, 0], [0, 0, 0]]], ["departure", [[30, 0, 0], [40, 0, 0]]],
  ]);
  assert.deepEqual(map.movements[0].path_m, [[0, 0, 0], [30, 0, 0]]);
  assert.deepEqual(map.stop_lines[0].line_m, source.stop_lines[0].line_m);
  assert.deepEqual(map.exit_lines[0].line_m, source.exit_lines[0].line_m);
  assert.deepEqual(map.signal_groups.map(row => [row.id, row.stop_line_ids, row.movement_ids]), [
    ["AT", ["stopline:A"], ["through"]],
  ]);
  assert.deepEqual(observation, {
    approach: "A", exit: "C", entry_label: "AI", exit_label: "CO", signal_group_id: "AT",
    upstream_offset_m: 8, entry_front_s_m: 12, geometry_assumption: "straight_midpoints",
    upstream: { id: "upstream:A", line_m: [[-8, -2, 0], [-8, 2, 0]], direction_xy: [1, 0] },
    stop: { id: "stopline:A", line_m: [[0, -2, 0], [0, 2, 0]], direction_xy: [1, 0] },
    exit_line: { id: "exitline:C", line_m: [[30, 2, 0], [30, -2, 0]], direction_xy: [1, 0] },
  });
  for (const type of ["car", "motorcycle"]) assert.deepEqual(createLaneNetwork(map).findRoute("approach", "departure", type), ["approach", "departure"]);
});

test("passes a vehicle through the registered source through phase in CorridorWorld", () => {
  const { map } = buildAmitThroughGeometry(markings(), { approach: "C", exit: "A" });
  assert.deepEqual(map.lanes[0].centerline_m, [[57, -1, 0], [32, -1, 0]]);
  const manifest = { schema_version: "0.1", scenario_id: "through-fixture", site_id: "fictional",
    coordinate_frame: map.coordinate_frame, duration_ticks: 250, step_ns: 100_000_000,
    closed_loop: { model: "lane-following-v1" } };
  const arrivals = [{ id: "moto", type: "motorcycle", tick: 1, desired_mps: 8,
    start_lane_id: "approach", end_lane_id: "departure" }];
  const signalIntervals = [{ signal_group_id: "CT", tick: 0, until_tick: 250, state: "green", source: "fixture" }];
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals, signalIntervals });
  const events = [];
  for (let tick = 0; tick < 250; tick++) events.push(...world.step().events);
  assert(events.some(event => event.type === "signal_pass" && event.stop_line_id === "stopline:C"));
  assert(events.some(event => event.type === "despawn" && event.agent_id === "moto"));
});

test("signal stop setback holds the bumper upstream through yellow and red and preserves the green passage line", () => {
  const { map } = buildAmitThroughGeometry(markings(), { approach: "A", exit: "C" });
  const manifest = { schema_version: "0.1", scenario_id: "signal-setback", site_id: "fixture",
    coordinate_frame: map.coordinate_frame, duration_ticks: 200, step_ns: 100_000_000,
    closed_loop: { model: "lane-following-v1", signal_stop_setback_m: 1 } };
  const arrivals = [{ id: "lead", type: "car", tick: 1, desired_mps: 8,
    start_lane_id: "approach", end_lane_id: "departure" }];
  const signalIntervals = [{ signal_group_id: "AT", tick: 0, until_tick: 70, state: "yellow", source: "fixture" },
    { signal_group_id: "AT", tick: 70, until_tick: 100, state: "red", source: "fixture" },
    { signal_group_id: "AT", tick: 100, until_tick: 201, state: "green", source: "fixture" }];
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals, signalIntervals });
  const events = [];
  let frame;
  for (let tick = 0; tick < 100; tick++) {
    frame = world.step();
    events.push(...frame.events);
    const agent = frame.observation.agents[0];
    if (agent) assert(agent.position_m[0] + agent.length_m / 2 <= -1 + 1e-8);
  }
  const stopped = frame.observation.agents[0];
  assert(Math.abs(stopped.position_m[0] + stopped.length_m / 2 + 1) < 1e-8);
  assert.deepEqual(stopped.velocity_mps, [0, 0, 0]);
  assert(!events.some(row => row.type === "signal_pass"));
  do {
    frame = world.step();
    events.push(...frame.events);
  } while (!frame.done);
  const passage = events.find(row => row.type === "signal_pass");
  assert(passage.tick > 101);
  assert.equal(passage.stop_line_id, "stopline:A");
  manifest.closed_loop.signal_stop_setback_m = -1;
  assert.throws(() => world.reset({ manifest, map, arrivals, signalIntervals }), /nonnegative distance/);
});

test("rejects unsupported mappings, missing control, and ambiguous field markings", () => {
  assert.throws(() => buildAmitThroughGeometry(markings(), { approach: "A", exit: "B" }), /opposite through legs/i);
  assert.throws(() => buildAmitThroughGeometry(markings(), { approachLengthM: 8 }), /upstream offset/i);
  assert.throws(() => buildAmitThroughGeometry(markings(), { approachLengthM: 15 }), /upstream offset/i);
  const lackingGroup = markings();
  lackingGroup.signal_groups.shift();
  assert.throws(() => buildAmitThroughGeometry(lackingGroup), /through signal group AT/i);
  const missingExit = markings();
  missingExit.exit_lines.shift();
  assert.throws(() => buildAmitThroughGeometry(missingExit), /exitline:C/i);
  const parallel = markings();
  parallel.exit_lines[0].line_m = [[29, 0, 0], [31, 0, 0]];
  assert.throws(() => buildAmitThroughGeometry(parallel), /crossing angle/i);
});

// G15 I3 (plan Task 10, R18): an insertion line L m upstream; the 12 m monitoring line and every scoring line stay put.
test("the insertion line moves upstream while the monitoring line stays at 12 m", () => {
  const source = markings();
  const { map, observation } = buildAmitThroughGeometry(source, { approach: "A", insertionOffsetM: 30 });
  assert.equal(observation.upstream_offset_m, 12);
  assert.ok(Math.abs(observation.insertion_front_s_m - 13) < 1e-9);
  assert.equal(observation.insertion_offset_m, 30);
  // approachLengthM = L + 13 (today's 25 − 12 run-in): the lane starts 43 m upstream; the 12 m line is at station 31.
  assert.deepEqual(map.lanes[0].centerline_m, [[-43, 0, 0], [0, 0, 0]]);
  assert.ok(Math.abs(observation.entry_front_s_m - 31) < 1e-9);
  assert.deepEqual(observation.insertion, { id: "insertion:A", line_m: [[-30, -2, 0], [-30, 2, 0]], direction_xy: [1, 0] });
  const reference = buildAmitThroughGeometry(markings(), { approach: "A" }).observation;
  for (const key of ["upstream", "stop", "exit_line", "upstream_offset_m", "signal_group_id"]) assert.deepEqual(observation[key], reference[key], key);
  // Without the option nothing changes: no insertion keys, today's 25 m approach.
  assert.equal("insertion" in reference, false);
  assert.equal("insertion_front_s_m" in reference, false);
  assert.equal(reference.entry_front_s_m, 13);
});

test("the insertion line sits L m from the stop line measured perpendicular to it, as the probe measures (R18)", () => {
  // An oblique stop line: the approach direction is +x, the stop line's normal is 26.57° off it (cos θ = 2/√5).
  const source = markings();
  source.stop_lines[0].line_m = [[-1, -2, 0], [1, 2, 0]];
  const L = 30;
  const { map, observation } = buildAmitThroughGeometry(source, { approach: "A", insertionOffsetM: L });
  const cos = 2 / Math.sqrt(5);
  const stop = compileDirectedLine(observation.stop);
  for (const point of observation.insertion.line_m) assert.ok(Math.abs(-stop.project(point).distance - L) < 1e-9, `${point}`);
  assert.equal(observation.insertion_offset_m, L);
  assert.ok(Math.abs(observation.insertion_along_m - L / cos) < 1e-9);
  // The lane starts 13 m before the insertion station; the 12 m monitoring line is unchanged.
  assert.ok(Math.abs(map.lanes[0].centerline_m[0][0] + (L / cos + 13)) < 1e-9);
  assert.ok(Math.abs(observation.insertion_front_s_m - 13) < 1e-9);
  assert.ok(Math.abs(observation.entry_front_s_m - (L / cos + 1)) < 1e-9);
  const plain = buildAmitThroughGeometry(source, { approach: "A" });
  assert.deepEqual(observation.upstream, plain.observation.upstream);
});

test("the insertion offset must be at least the 12 m line and cannot combine with a surveyed gate", () => {
  assert.throws(() => buildAmitThroughGeometry(markings(), { insertionOffsetM: 11.5 }), /insertion offset/i);
  assert.throws(() => buildAmitThroughGeometry(markings(), { insertionOffsetM: Number.NaN }), /insertion offset/i);
  assert.throws(() => buildAmitThroughGeometry(markings(), { insertionOffsetM: 30, approachLengthM: 50 }), /insertion offset/i);
  assert.throws(() => buildAmitThroughGeometry(markings(), { insertionOffsetM: 30, upstreamLineM: [[-8, -2, 0], [-8, 2, 0]] }), /surveyed/i);
});

// Plan Global Constraints (JS/native parity): the I3 geometry runs through the native occupancy index like any map.
const addon = process.env.JUNCTION_NATIVE_CORE;
const insertionFixture = `
import { createHash } from "node:crypto";
import { buildAmitThroughGeometry } from ${JSON.stringify(new URL("./amit-corridor-geometry.mjs", import.meta.url).href)};
import { CorridorWorld } from ${JSON.stringify(new URL("./corridor-world.mjs", import.meta.url).href)};
import { longitudinalBackend } from ${JSON.stringify(new URL("./corridor-longitudinal.mjs", import.meta.url).href)};
const source = ${JSON.stringify(markings())};
const { map, observation } = buildAmitThroughGeometry(source, { approach: "A", insertionOffsetM: 30 });
const manifest = { schema_version: "0.1", scenario_id: "i3-parity", site_id: "fixture", coordinate_frame: map.coordinate_frame,
  duration_ticks: 400, step_ns: 100_000_000, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1" } };
const at = (id, type, tick, speed, front) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
  desired_mps: type === "car" ? 13 : 14, entry_speed_mps: speed, entry_front_s_m: front });
// Two vehicles inserted at the I3 line (station 13 m), one kept at the 12 m line (station 31 m) behind them, one more upstream.
const arrivals = [at("i1", "car", 1, 11, observation.insertion_front_s_m), at("i2", "motorcycle", 4, 12, observation.insertion_front_s_m),
  at("k1", "car", 6, 8, observation.entry_front_s_m), at("i3", "car", 9, 10, observation.insertion_front_s_m)];
const signalIntervals = [{ signal_group_id: "AT", tick: 0, until_tick: 60, state: "red", source: "fixture" },
  { signal_group_id: "AT", tick: 60, until_tick: 401, state: "green", source: "fixture" }];
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset({ manifest, map, arrivals, signalIntervals })));
let frame;
const spawned = [];
do {
  frame = world.step();
  trace.update(JSON.stringify(frame));
  for (const event of frame.events) if (event.type === "spawn") spawned.push(event.agent_id);
} while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, digest: trace.digest("hex"), spawned }));`;

function runInsertionFixture(withAddon) {
  const env = { ...process.env };
  if (withAddon) env.JUNCTION_NATIVE_CORE = withAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", insertionFixture], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match on the I3 insertion geometry", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, () => {
  const js = runInsertionFixture(undefined), cpp = runInsertionFixture(addon);
  assert.equal(js.backend, "javascript");
  assert.equal(cpp.backend, "cpp");
  assert.deepEqual(js.spawned.toSorted(), ["i1", "i2", "i3", "k1"]);
  assert.equal(cpp.digest, js.digest);
});
