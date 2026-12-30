// Whom the driven car waits for (--driven): the movement is the one of the control that holds it, not of the next join ahead.
// Made scene: a left turn with a waiting box (tw-box-v1), its own light red while the way straight on is green, then green. The car waits at the
// box's line, its front past the start of its own movement. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car"], successors });
const turn = [[0, 0, 0], [8, 0, 0], [12, 4, 0], [12, 12, 0]];
const map = { topology_version: "connected-3d-v1",
  lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["left-out", "on"]), lane("left-out", [[12, 12, 0], [12, 80, 0]]), lane("on", [[24, 0, 0], [90, 0, 0]])],
  movements: [{ id: "left", incoming_lane_id: "in", outgoing_lane_id: "left-out", path_m: turn },
    { id: "straight", incoming_lane_id: "in", outgoing_lane_id: "on", path_m: [[0, 0, 0], [24, 0, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "in", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }],
  signal_groups: [{ id: "turning", movement_ids: ["left"], stop_line_ids: ["stop"] }, { id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }] };

test("a wait names the movement whose control holds, also with the front past that movement's start", { skip: !cli && "needs JUNCTION_CORE_CLI" }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "driven-wait-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "driven-wait", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1", behaviour: { left_wait: { model: "tw-box-v1", basis: "made",
      boxes: [{ movement_id: "left", through_signal_group_id: "through", from_s_m: 2, line_s_m: 8 }] } } },
    source: { dataset: "synthetic", recording_id: "driven-wait" } },
  map, arrivals: [{ id: "ego", type: "car", tick: 1, start_lane_id: "in", end_lane_id: "left-out", route_lane_ids: ["in", "left-out"],
    entry_front_s_m: 20, entry_speed_mps: 6, desired_mps: 6 }],
  // the box opens with the way straight on; the turn's own green follows it
  signalIntervals: [phase("turning", "red", 0, 350), phase("turning", "green", 350, 601), phase("through", "green", 0, 320), phase("through", "red", 320, 601)] }, directory);
  const actions = join(temp, "actions.jsonl");
  await writeFile(actions, Array.from({ length: 600 }, (_, i) => `{"target_tick":${i + 1}}\n`).join(""));
  const done = spawnSync(cli, [directory, "--actions", actions, "--driven", "ego"], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(done.status, 0, done.stderr);
  const rows = done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "driven");
  const inside = rows.find(row => row.wait?.reason === "signal" && row.station_m + row.length_m / 2 > row.transitions[0].entry_m + 0.5);
  assert.ok(inside, `the made case never holds the car inside the box: ${JSON.stringify(rows.findLast(row => row.wait), (k, v) => k === "permits" ? undefined : v)}`);
  assert.equal(inside.wait.movement_id, "left");
});

// The same on the core's batch path (lights only: no box, rule or behaviour block): a short lane between two lights.
const line = (from, to) => [[from, 0, 0], [to, 0, 0]];
const straight = { topology_version: "connected-3d-v1",
  lanes: [lane("far", line(-60, -20), ["in"]), lane("in", line(-18, 0), ["short"]), lane("short", line(4, 10), ["end"]), lane("end", line(14, 90))],
  movements: [{ id: "unmarked", incoming_lane_id: "far", outgoing_lane_id: "in", path_m: line(-20, -18) },
    { id: "first-light", incoming_lane_id: "in", outgoing_lane_id: "short", path_m: line(0, 4) },
    { id: "second-light", incoming_lane_id: "short", outgoing_lane_id: "end", path_m: line(10, 14) }],
  stop_lines: [{ id: "a", lane_id: "in", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }, { id: "b", lane_id: "short", line_m: [[10, -1.6, 0], [10, 1.6, 0]] }],
  signal_groups: [{ id: "one", movement_ids: ["first-light"], stop_line_ids: ["a"] }, { id: "two", movement_ids: ["second-light"], stop_line_ids: ["b"] }] };

test("batch path: a light, a full exit and a queue each say what holds", { skip: !cli && "needs JUNCTION_CORE_CLI" }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "driven-wait-batch-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  const phase = (signal_group_id, state) => ({ signal_group_id, state, tick: 0, until_tick: 401, source: "synthetic" });
  const car = (id, tick) => ({ id, type: "car", tick, start_lane_id: "far", end_lane_id: "end", route_lane_ids: ["far", "in", "short", "end"],
    entry_front_s_m: 10, entry_speed_mps: 6, desired_mps: 6 });
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "driven-wait-batch", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "driven-wait-batch" } },
  map: straight, arrivals: [car("first", 1), car("second", 40), car("third", 80)],
  signalIntervals: [phase("one", "green"), phase("two", "red")] }, directory);
  const actions = join(temp, "actions.jsonl");
  await writeFile(actions, Array.from({ length: 400 }, (_, i) => `{"target_tick":${i + 1}}\n`).join(""));
  const lastWait = id => {
    const done = spawnSync(cli, [directory, "--actions", actions, "--driven", id], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map(row => JSON.parse(row)).filter(row => row.type === "driven").findLast(row => row.wait)?.wait;
  };
  assert.deepEqual(lastWait("first"), { reason: "signal", movement_id: "second-light", light: "red" });
  assert.deepEqual(lastWait("second"), { reason: "downstream_queue", movement_id: "first-light" });
  assert.deepEqual(lastWait("third"), { reason: "queue", vehicle_id: "second" });
});
