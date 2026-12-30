// A follower's nearest leader can pass, without touching him, someone who stands in the follower's own way: a rider at the edge of the
// lane, passed by a rider in its middle and followed by a car. The car saw only its nearest leader, and found the standing rider when the
// leader had gone by him, too late to stop. Synthetic; needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car", "motorcycle"], successors });
// an approach to a light that stays green, so that the lane has its edge strip
const map = { topology_version: "connected-3d-v1",
  lanes: [lane("road", [[0, 0, 0], [300, 0, 0]], ["on"]), lane("on", [[320, 0, 0], [400, 0, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "road", outgoing_lane_id: "on", path_m: [[300, 0, 0], [320, 0, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "road", line_m: [[300, -1.6, 0], [300, 1.6, 0]] }],
  signal_groups: [{ id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }] };
const arrival = (id, type, tick, front, speed) => ({ id, type, tick, start_lane_id: "road", end_lane_id: "on", route_lane_ids: ["road", "on"],
  entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed || 1 });

async function run(arrivals, actions) {
  const temp = await mkdtemp(join(tmpdir(), "hidden-stopped-"));
  try {
    const directory = join(temp, "package");
    await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "hidden-stopped", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1", motorcycle_lateral: "on", interaction: { version: "g32-v1", lateral: true } }, source: { dataset: "synthetic", recording_id: "hidden-stopped" } },
    map, arrivals, actions, signalIntervals: [{ signal_group_id: "through", state: "green", tick: 0, until_tick: 601, source: "synthetic" }] }, directory);
    const done = spawnSync(cli, [directory, "--actions", join(directory, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  } finally { await rm(temp, { recursive: true, force: true }); }
}

for (const tick of [100, 104, 108]) {
  test(`a car does not drive into a rider its leader rides past: they come at ${tick / 10} s`, { skip: !cli }, async () => {
    // the standing rider rolls a few metres out to the edge of the lane and stops there
    const actions = Array.from({ length: 600 }, (_, i) => ({ target_tick: i + 1,
      lateral_targets: [{ agent_id: "standing", offset_m: -1 }], accelerations: [{ agent_id: "standing", acceleration_mps2: i < 30 ? 0 : -1 }] }));
    const frames = await run([arrival("standing", "motorcycle", 1, 180, 2), arrival("leader", "motorcycle", tick, 10, 15),
      arrival("follower", "car", tick + 12, 5, 15)], actions);
    const last = id => frames.at(-1).observation.agents.find(agent => agent.id === id);
    const standing = frames.find(frame => frame.observation.tick === 99).observation.agents.find(agent => agent.id === "standing");
    assert.ok(standing.lateral_offset_m < -0.9 && Math.hypot(...standing.velocity_mps) < 0.1, `he stands at the edge: ${standing.lateral_offset_m}`);
    assert.deepEqual(frames.flatMap(frame => frame.events).filter(event => event.type === "contact"), []);
    assert.equal(last("leader"), undefined, "the leader got through");
  });
}
