import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const api = () => import("./signal-compliance.mjs").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  assert.fail("The signal compliance observer is not implemented");
});

const binding = { lane_id: "in", stop_line_id: "stop", signal_group_id: "main", approach_distance_m: 5 };
const map = {
  lanes: [
    { id: "in", successors: ["out"], centerline_m: [[0, -15, 0], [0, 0, 0]] },
    { id: "out", successors: [] },
  ],
  movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out" }],
  stop_lines: [{ id: "stop", line_m: [[2, 0, 0], [-2, 0, 0]] }],
  signal_groups: [{ id: "main", stop_line_ids: ["stop"], movement_ids: ["through"] }],
};

const track = id => ({ id, source_track_id: `source-${id}`, type: "car", length_m: 4, width_m: 2 });
function car(id, frontY, { lane = "in", x = 0, z = 0 } = {}) {
  return {
    ...track(id), valid: true, lane_id: lane, s_m: 10, yaw_rad: Math.PI / 2,
    position_m: [x, frontY - 2, z], velocity_mps: [0, 2, 0],
  };
}
const missing = id => ({ ...track(id), valid: false });
const signal = (tick, until_tick, state, source = "camera") =>
  ({ signal_group_id: "main", state, tick, until_tick, source });

function fixture(observations, signalIntervals) {
  const states = observations.map((agents, tick) => ({ tick, agents }));
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "signal-test", site_id: "intersection", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: observations.length - 1,
      map: "map.json", recording: { states: "states.jsonl", signals: "signals.jsonl" },
    },
    map: structuredClone(map), signalIntervals, states,
    async *frames() { yield* states; },
  };
}

test("counts red arrival separately from crossing on green and later clearing on red", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("a", -6)], [car("a", -4)], [car("a", -1)], [car("a", -0.5)],
    [car("a", 0.5, { lane: null })], [car("a", 2, { lane: "out" })],
    [car("a", 3, { lane: "out" })],
  ], [signal(0, 3, "red"), signal(3, 5, "green"), signal(5, 7, "red")]);
  const report = await measureSignalCompliance(scene, [binding]);
  const approach = report.by_approach.in;
  assert.equal(approach.approach_arrivals.red, 1);
  assert.equal(approach.stop_line_crossings.green, 1);
  assert.equal(approach.stop_line_crossings.red, 0);
  assert.deepEqual(approach.first_red, { exposed: 1, observable: 1, crossed_red: 0, stayed_upstream: 1, unobservable: 0 });
  const passage = report.events.find(row => row.type === "stop_line_crossing");
  assert.equal(passage.phase, "green");
  assert.deepEqual(passage.tick_interval, [3, 4]);
  assert.equal(passage.estimated_time_ns, 350_000_000);
  assert.equal(passage.source_track_id, "source-a");
});

test("counts an observed permissive green independently of green and missing signal data", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([[car("a", -6)], [car("a", -4)], [car("a", -1)], [car("a", 1)]], [signal(0, 4, "permissive_green")]);
  const { by_approach, events } = await measureSignalCompliance(scene, [binding]);
  assert.equal(by_approach.in.stop_line_crossings.permissive_green, 1);
  assert.equal(by_approach.in.stop_line_crossings.green, 0);
  assert.equal(by_approach.in.stop_line_crossings.unknown, 0);
  assert.equal(events.find(row => row.type === "stop_line_crossing").phase, "permissive_green");
});

test("counts stable red and bounds a cross-phase passage without assigning its timing", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("a", -6), car("b", -6)],
    [car("a", -1), car("b", -4)],
    [car("a", 1), car("b", -1)],
    [car("a", 3), car("b", 1)],
  ], [signal(0, 2, "red"), signal(2, 3, "red", "second-source"), signal(3, 4, "green")]);
  const report = await measureSignalCompliance(scene, [binding]);
  const approach = report.by_approach.in;
  assert.equal(approach.stop_line_crossings.red, 1);
  assert.equal(approach.stop_line_crossings.unknown, 1);
  assert.deepEqual(approach.first_red, { exposed: 2, observable: 1, crossed_red: 1, stayed_upstream: 0, unobservable: 1 });
  const passage = report.events.find(row => row.agent_id === "b" && row.type === "stop_line_crossing");
  assert.equal(passage.reason, "phase_transition");
  assert.deepEqual(passage.tick_interval, [2, 3]);
  assert.equal(passage.estimated_time_ns, null);
});

test("separates flashing-red stopping from rolling through and preserves flashing yellow", async () => {
  const { measureSignalCompliance } = await api();
  function stopped(front) { return { ...car("stop", front), velocity_mps: [0, 0, 0] }; }
  const scene = fixture([
    [car("stop", -6), car("roll", -6), car("yellow", -6)],
    [car("stop", -3), car("roll", -4), car("yellow", -6)],
    [stopped(-0.5), car("roll", -1), car("yellow", -6)],
    [stopped(-0.5), car("roll", 1), car("yellow", -6)],
    [car("stop", 1), car("roll", 2), car("yellow", -6)],
    [car("stop", 2), car("roll", 3), car("yellow", -6)],
    [car("stop", 3), car("roll", 4), car("yellow", -2)],
    [car("stop", 4), car("roll", 5), car("yellow", 1)],
  ], [signal(0, 5, "flashing_red"), signal(5, 8, "flashing_yellow")]);
  const { by_approach: { in: approach }, events } = await measureSignalCompliance(scene, [binding]);
  assert.equal(approach.approach_arrivals.flashing_red, 2);
  assert.equal(approach.stop_line_crossings.flashing_red, 2);
  assert.equal(approach.stop_line_crossings.flashing_yellow, 1);
  assert.equal(approach.first_red.exposed, 0);
  assert.deepEqual(approach.first_flashing_red, {
    stop_speed_mps: 0.2, stop_distance_m: 2, exposed: 2, observable_crossings: 2,
    stop_observed: 1, no_stop_observed: 1, stayed_upstream: 0, unobservable: 0,
  });
  assert.deepEqual(events.filter(event => event.type === "first_flashing_red_outcome").map(event =>
    [event.agent_id, event.outcome, event.stop_tick_interval]), [
    ["roll", "no_stop_observed", null], ["stop", "stop_observed", [2, 3]],
  ]);
});

test("keeps trajectory gaps, left-censored approaches and signal transitions out of flashing-red compliance", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("left", -1), car("gap", -6), car("transition", -6), car("wait", -6), car("direct", -6)],
    [car("left", -0.5), car("gap", -2), car("transition", -3), car("wait", -3), car("direct", 1)],
    [car("left", 1), missing("gap"), car("transition", -1), car("wait", -1), car("direct", 2)],
    [car("left", 2), car("gap", -0.8), car("transition", -0.5), car("wait", -0.5), car("direct", 3)],
    [car("left", 3), car("gap", 1), car("transition", -0.2), car("wait", -0.5), car("direct", 4)],
    [car("left", 4), car("gap", 2), car("transition", 1), car("wait", -0.5), car("direct", 5)],
  ], [signal(0, 5, "flashing_red"), signal(5, 6, "green")]);
  const { by_approach: { in: approach }, events } = await measureSignalCompliance(scene, [binding]);
  assert.equal(approach.stop_line_crossings.flashing_red, 3);
  assert.equal(approach.stop_line_crossings.unknown, 1);
  assert.deepEqual(approach.first_flashing_red, {
    stop_speed_mps: 0.2, stop_distance_m: 2, exposed: 5, observable_crossings: 1,
    stop_observed: 0, no_stop_observed: 1, stayed_upstream: 1, unobservable: 3,
  });
  assert.deepEqual(events.filter(event => event.type === "first_flashing_red_outcome").map(event =>
    [event.agent_id, event.outcome]), [
    ["direct", "no_stop_observed"], ["left", "unobservable"], ["gap", "unobservable"],
    ["transition", "unobservable"], ["wait", "stayed_upstream"],
  ]);
});

test("treats a single low-speed sample as inconclusive and records the configured threshold", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("brief", -6)], [car("brief", -1.5)],
    [{ ...car("brief", -0.5), velocity_mps: [0, 0.3, 0] }], [car("brief", 0.5)],
  ], [signal(0, 4, "flashing_red")]);
  const { by_approach: { in: approach } } = await measureSignalCompliance(scene, [
    { ...binding, flashing_red_stop_speed_mps: 0.4, flashing_red_stop_distance_m: 1 },
  ]);
  assert.deepEqual(approach.first_flashing_red, {
    stop_speed_mps: 0.4, stop_distance_m: 1, exposed: 1, observable_crossings: 0,
    stop_observed: 0, no_stop_observed: 0, stayed_upstream: 0, unobservable: 1,
  });
  await assert.rejects(measureSignalCompliance(scene, [{ ...binding, flashing_red_stop_distance_m: 6 }]),
    /flashing-red stop threshold/);
});

test("reports a missing trajectory crossing and a right-censored red exposure", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("gap", -2), car("wait", -3), car("clear", 0.5)],
    [missing("gap"), car("wait", -1), car("clear", 1)],
    [car("gap", 2), car("wait", -1), car("clear", 2)],
  ], [signal(0, 3, "red")]);
  const report = await measureSignalCompliance(scene, [binding]);
  assert.deepEqual(report.by_approach.in.first_red,
    { exposed: 2, observable: 0, crossed_red: 0, stayed_upstream: 0, unobservable: 2 });
  assert.equal(report.by_approach.in.stop_line_crossings.unknown, 1);
  const passage = report.events.find(row => row.type === "stop_line_crossing");
  assert.equal(passage.agent_id, "gap");
  assert.equal(passage.reason, "trajectory_gap");
  assert.deepEqual(passage.tick_interval, [0, 2]);
});

test("an unassigned upstream pose cannot establish red exposure or an observed wait", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("exposed", -3), car("outside", -6)],
    [car("exposed", -2, { lane: null }), car("outside", -2, { lane: null })],
    [car("exposed", -2, { lane: null }), car("outside", -2, { lane: null })],
    [car("exposed", -2), car("outside", -1)],
  ], [signal(0, 2, "red"), signal(2, 4, "green")]);
  const { by_approach: { in: approach } } = await measureSignalCompliance(scene, [binding]);
  assert.deepEqual(approach.first_red, { exposed: 1, observable: 0, crossed_red: 0, stayed_upstream: 0, unobservable: 1 });
  assert.equal(approach.approach_arrivals.red, 0);
  assert.equal(approach.approach_arrivals.unknown, 2);
});

test("uses finite width and elevation and refuses a lane with ambiguous signal control", async () => {
  const { measureSignalCompliance } = await api();
  const outside = fixture([
    [car("side", -2, { x: 4 }), car("above", -2, { z: 9 })],
    [car("side", 2, { x: 4 }), car("above", 2, { z: 9 })],
  ], [signal(0, 3, "red")]);
  const result = await measureSignalCompliance(outside, [binding]);
  assert.deepEqual(result.by_approach.in.stop_line_crossings, { red: 0, yellow: 0, green: 0, unknown: 0 });
  assert.equal(result.by_approach.in.first_red.exposed, 0);
  outside.map.movements.push({ id: "turn", incoming_lane_id: "in", outgoing_lane_id: "out" });
  outside.map.signal_groups.push({ id: "turn-phase", stop_line_ids: ["stop"], movement_ids: ["turn"] });
  await assert.rejects(measureSignalCompliance(outside, [binding]), /sole signal group/);
});

test("keeps the front on the approach grade when resolving a stop-line crossing", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([-8, -5, -3, -1, 1, 3].map(y => [
    car("slope", y + 2, { z: y / 10 }),
    car("other-level", y + 2, { z: y / 10 + 5 }),
  ]), [signal(0, 7, "red")]);
  scene.map.lanes[0].centerline_m = [[0, -20, -2], [0, 0, 0]];
  const { by_approach: { in: approach }, events } = await measureSignalCompliance(scene, [
    { ...binding, vertical_tolerance_m: 0.05 },
  ]);
  assert.equal(approach.stop_line_crossings.red, 1);
  assert.equal(approach.first_red.observable, 1);
  assert.equal(approach.first_red.crossed_red, 1);
  assert(events.every(event => event.agent_id === "slope"));
});

test("a projected crossing between inconsistent elevations is unobservable", async () => {
  const { measureSignalCompliance } = await api();
  const scene = fixture([
    [car("jump", -2, { z: 9 })], [car("jump", 2, { lane: "out", z: -9 })],
  ], [signal(0, 3, "red")]);
  const report = await measureSignalCompliance(scene, [{ ...binding, vertical_tolerance_m: 0.05 }]);
  assert.equal(report.by_approach.in.stop_line_crossings.red, 0);
  assert.equal(report.by_approach.in.stop_line_crossings.unknown, 1);
  assert.equal(report.by_approach.in.first_red.observable, 0);
  assert.equal(report.events.find(event => event.type === "stop_line_crossing")?.reason, "elevation_discontinuity");
});

test("a front resting on an oblique stop line is not a crossing due to roundoff", async () => {
  const { measureSignalCompliance } = await api();
  const yaw = 2.677945044588987;
  const [east, north] = [Math.cos(yaw), Math.sin(yaw)];
  const scene = fixture([5, 0.01, 0, 0].map(distance => [{
    ...car("resting", 0), yaw_rad: yaw,
    position_m: [103.38885438199982 - east * distance, 302.4055728090001 - north * distance, 0],
  }]), [signal(0, 3, "red"), signal(3, 5, "green")]);
  scene.map.stop_lines[0].line_m = [[101.1, 302.3, 0], [102.1, 304.3, 0]];
  scene.map.lanes[0].centerline_m = [[101.6 - east * 20, 303.3 - north * 20, 0], [101.6, 303.3, 0]];
  const { by_approach: { in: approach } } = await measureSignalCompliance(scene, [binding]);
  assert.equal(approach.stop_line_crossings.red, 0);
  assert.equal(approach.first_red.stayed_upstream, 1);
});

test("ignores a reversing vehicle whose front sweeps past the line in the approach direction", async () => {
  const { measureSignalCompliance } = await api();
  function reversing(front) {
    return { ...car("reverse", front), yaw_rad: -Math.PI / 2, position_m: [0, front + 2, 0] };
  }
  const scene = fixture([[reversing(-2)], [reversing(2)]], [signal(0, 3, "red")]);
  const report = await measureSignalCompliance(scene, [binding]);
  assert.equal(report.by_approach.in.approach_arrivals.unknown, 0);
  assert.equal(report.by_approach.in.stop_line_crossings.red, 0);
  assert.equal(report.by_approach.in.first_red.exposed, 0);
});

async function runCli(t, files, options = []) {
  const directory = await mkdtemp(join(tmpdir(), "junction-compliance-"));
  t.after(async () => {
    for (const file of Object.keys(files)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  for (const [file, content] of Object.entries(files)) await writeFile(join(directory, file), content);
  const result = spawnSync(process.execPath, ["research/signal-compliance-cli.mjs", ...options,
    join(directory, "manifest.json"), join(directory, "bindings.json")], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("CLI loads the real manifest, phase files, tracks and explicit bindings", async t => {
  const scene = fixture([[car("a", -6)], [car("a", -2)], [car("a", 1)]], [signal(0, 3, "red")]);
  const report = await runCli(t, {
    "manifest.json": JSON.stringify(scene.manifest),
    "map.json": JSON.stringify(scene.map),
    "signals.jsonl": scene.signalIntervals.map(row => JSON.stringify(row)).join("\n"),
    "states.jsonl": scene.states.map(row => JSON.stringify(row)).join("\n"),
    "bindings.json": JSON.stringify([binding]),
  });
  assert.equal(report.by_approach.in.stop_line_crossings.red, 1);
});

test("the same CLI observer measures red wait and subsequent green entry in a protected corridor", async t => {
  const scene = fixture([], []);
  delete scene.manifest.recording;
  scene.manifest.duration_ticks = 200;
  scene.manifest.closed_loop = { model: "lane-following-v1", demand: "arrivals.json", signals: "signals.json" };
  scene.map.topology_version = "connected-3d-v1";
  scene.map.lanes[0].centerline_m = [[0, -15, 0], [0, 0, 0]];
  scene.map.lanes[1].centerline_m = [[0, 2, 0], [0, 12, 0]];
  for (const lane of scene.map.lanes) lane.allowed_types = ["car"];
  scene.map.movements[0].path_m = [[0, 0, 0], [0, 2, 0]];
  scene.map.stop_lines[0].lane_id = "in";
  const report = await runCli(t, {
    "manifest.json": JSON.stringify(scene.manifest),
    "map.json": JSON.stringify(scene.map),
    "signals.json": JSON.stringify([signal(0, 90, "red"), signal(90, 201, "green")]),
    "arrivals.json": JSON.stringify([{ id: "a", type: "car", tick: 1, start_lane_id: "in",
      end_lane_id: "out", desired_mps: 5 }]),
    "bindings.json": JSON.stringify([binding]),
  }, ["--closed-loop"]);
  const approach = report.by_approach.in;
  assert.equal(approach.approach_arrivals.red, 1);
  assert.equal(approach.stop_line_crossings.red, 0);
  assert.equal(approach.stop_line_crossings.green, 1);
  assert.deepEqual(approach.first_red, { exposed: 1, observable: 1, crossed_red: 0, stayed_upstream: 1, unobservable: 0 });
});

test("the closed-loop CLI detects both flashing-red stops in the paired corridor", async t => {
  const { createFlashingDemoScenario } = await import("./corridor-flashing-demo.mjs");
  const scene = createFlashingDemoScenario();
  Object.assign(scene.manifest, { map: "map.json",
    closed_loop: { ...scene.manifest.closed_loop, demand: "arrivals.json", signals: "signals.json" } });
  const report = await runCli(t, {
    "manifest.json": JSON.stringify(scene.manifest),
    "map.json": JSON.stringify(scene.map),
    "signals.json": JSON.stringify(scene.signalIntervals),
    "arrivals.json": JSON.stringify(scene.arrivals),
    "bindings.json": JSON.stringify([
      { lane_id: "west", stop_line_id: "major-line", signal_group_id: "major-signal", approach_distance_m: 30 },
      { lane_id: "south", stop_line_id: "minor-line", signal_group_id: "minor-signal", approach_distance_m: 30 },
    ]),
  }, ["--closed-loop"]);
  assert.equal(report.by_approach.west.stop_line_crossings.flashing_yellow, 1);
  assert.equal(report.by_approach.south.first_flashing_red.stop_observed, 2);
  assert.equal(report.by_approach.south.first_flashing_red.observable_crossings, 2);
});
