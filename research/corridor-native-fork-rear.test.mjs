// A car stands just past a fork, its rear farther out than its connector is long but still within a car's width of the other path: the
// car behind, taking the other branch, has to see it there (Hammersmith, node 3865503853). Synthetic: in along +x, one branch straight
// on for 4.5 m, the other leaving it by 15 degrees; the car ahead waits at a red light a little way down. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const R = 17, rad = a => a * Math.PI / 180;
const off = [0, 3, 6, 9, 12, 15].map(a => [R * Math.sin(rad(a)), R * (1 - Math.cos(rad(a))), 0]);
const end = off.at(-1);
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car"], successors });
const map = line => ({ topology_version: "connected-3d-v1",
  lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["east", "aside"]), lane("east", [[4.5, 0, 0], [line, 0, 0]], ["far"]),
    lane("far", [[line + 4, 0, 0], [90, 0, 0]]), lane("aside", [end, [end[0] + 60 * Math.cos(rad(15)), end[1] + 60 * Math.sin(rad(15)), 0]])],
  movements: [{ id: "straight", incoming_lane_id: "in", outgoing_lane_id: "east", path_m: [[0, 0, 0], [4.5, 0, 0]] },
    { id: "off", incoming_lane_id: "in", outgoing_lane_id: "aside", path_m: off, curve_min_radius_m: R },
    { id: "further", incoming_lane_id: "east", outgoing_lane_id: "far", path_m: [[line, 0, 0], [line + 4, 0, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "east", line_m: [[line, -1.6, 0], [line, 1.6, 0]] }],
  signal_groups: [{ id: "onward", movement_ids: ["further"], stop_line_ids: ["stop"] }] });
const car = (id, tick, route) => ({ id, type: "car", tick, start_lane_id: "in", end_lane_id: route.at(-1), route_lane_ids: route,
  entry_front_s_m: 20, entry_speed_mps: 6, desired_mps: 6 });

async function run(t, line) {
  const temp = await mkdtemp(join(tmpdir(), "fork-rear-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  const phase = (state, tick, until_tick) => ({ signal_group_id: "onward", state, tick, until_tick, source: "synthetic" });
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "fork-rear", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "fork-rear" } },
  map: map(line), arrivals: [car("ahead", 1, ["in", "east", "far"]), car("behind", 100, ["in", "aside"])],
  signalIntervals: [phase("red", 0, 350), phase("green", 350, 601)] }, directory);
  const done = spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(done.status, 0, done.stderr);
  const frames = done.stdout.split("\n").filter(Boolean).map(row => JSON.parse(row)).filter(row => row.type === "frame");
  const of = (frame, id) => frame.observation.agents.find(a => a.id === id);
  const stood = of(frames[300], "ahead"); // where it waits: its rear, from the fork
  return { rear: stood.position_m[0] - stood.length_m / 2, contacts: frames.flatMap(frame => frame.events).filter(event => event.type === "contact")
    .map(event => [event.tick, event.kind]), past: of(frames[300], "behind") === undefined, gone: !frames.at(-1).observation.agents.length };
}

test("a car standing past the fork, still beside the other path, is not run into from behind it", { skip: !cli }, async t => {
  const out = await run(t, 11);
  assert.ok(out.rear > 4.5 && out.rear < 8, `it stands with its rear past the connector: ${out.rear.toFixed(2)}`);
  assert.deepEqual(out.contacts, []);
  assert.ok(out.gone, "both leave once its light is green");
});

test("one standing out of the other path's way does not hold the car behind", { skip: !cli }, async t => {
  const out = await run(t, 16);
  assert.ok(out.rear > 9, `it stands well out: ${out.rear.toFixed(2)}`);
  assert.deepEqual(out.contacts, []);
  assert.ok(out.past, "the car behind has gone by while it still waits");
});
