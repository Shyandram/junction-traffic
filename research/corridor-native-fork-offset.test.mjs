// A car waits at its red light at the head of a lane; a rider passes it on the right and turns left on the connector that leaves the same
// lane, across the car's way. The car's light turns green while he is just ahead of it: it has to see him where he is, not where his offset
// from his own path would put him beside the car's path. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car", "motorcycle"], successors });
const turn = [0, 15, 30, 45, 60, 75, 90].map(a => [25 * Math.sin(a * Math.PI / 180), 25 - 25 * Math.cos(a * Math.PI / 180), 0]);
const map = { topology_version: "connected-3d-v1",
  lanes: [lane("west", [[-60, 0, 0], [0, 0, 0]], ["east", "north"]), lane("east", [[20, 0, 0], [90, 0, 0]]), lane("north", [[25, 25, 0], [25, 90, 0]]),
    lane("beside", [[-60, -3.25, 0], [0, -3.25, 0]], ["onward"]), lane("onward", [[20, -3.25, 0], [90, -3.25, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [20, 0, 0]] },
    { id: "left", incoming_lane_id: "west", outgoing_lane_id: "north", path_m: turn, curve_min_radius_m: 25 },
    { id: "kerb", incoming_lane_id: "beside", outgoing_lane_id: "onward", path_m: [[0, -3.25, 0], [20, -3.25, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }],
  signal_groups: [{ id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }, { id: "turning", movement_ids: ["left"], stop_line_ids: ["stop"] }] };
const car = { id: "car", type: "car", tick: 1, start_lane_id: "west", end_lane_id: "east", route_lane_ids: ["west", "east"],
  entry_front_s_m: 57, entry_speed_mps: 0, desired_mps: 10 };
const rider = { id: "rider", type: "motorcycle", tick: 2, start_lane_id: "west", end_lane_id: "north", route_lane_ids: ["west", "north"],
  entry_front_s_m: 20, entry_speed_mps: 4, desired_mps: 4 };

async function run(t, green) {
  const temp = await mkdtemp(join(tmpdir(), "fork-offset-"));
  t?.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "fork-offset", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "fork-offset" } },
  map, arrivals: [car, rider], signalIntervals: [phase("through", "red", 0, green), phase("through", "green", green, 601), phase("turning", "green", 0, 601)] }, directory);
  const done = spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
}

for (const green of [104, 106, 108]) {
  test(`green at ${green}: the car does not start into the rider crossing ahead of it`, { skip: !cli }, async t => {
    const frames = await run(t, green);
    const events = frames.flatMap(frame => frame.events);
    assert.ok(frames.some(frame => frame.observation.agents.some(a => a.id === "rider" && a.lateral_offset_m < -1.2)), "the rider passes the car beside it");
    assert.deepEqual(events.filter(event => event.type === "contact").map(event => [event.tick, event.kind]), []);
    assert.ok(!frames.at(-1).observation.agents.length, "both leave");
  });
}
