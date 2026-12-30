// behaviour.full_exit: one standing at his line before a full exit is not coming, so who gives way to him goes. When the exit then
// frees, the one who has gone may be too close to stop: the released one, still standing, has to let him by. Oak Park Avenue, a left
// turn and the oncoming car met. Synthetic: a turner west to east crosses a priority road south to north at x = 4; needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, from, to, successors = []) => ({ id, centerline_m: [[...from, 0], [...to, 0]], width_m: 3.5, successors, allowed_types: ["car"] });
const map = { topology_version: "connected-3d-v1",
  lanes: [lane("west", [-90, 0], [0, 0], ["east"]), lane("east", [8, 0], [90, 0]), lane("south", [4, -60], [4, -4], ["north"]), lane("north", [4, 4], [4, 90])],
  movements: [{ id: "a", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [8, 0, 0]] },
    { id: "pri", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[4, -4, 0], [4, 4, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "south", line_m: [[2, -4, 0], [6, -4, 0]] }],
  signal_groups: [{ id: "J", movement_ids: ["pri"], stop_line_ids: ["stop"] }],
  yield_rules: [{ id: "a-yields", movement_id: "a", priority_movement_ids: ["pri"], min_gap_s: 3, priority_lookahead_m: 40 }] };
const car = (id, from, to, front, speed, desired) => ({ id, type: "car", tick: 1, start_lane_id: from, end_lane_id: to,
  entry_front_s_m: front, entry_speed_mps: speed, desired_mps: desired });

/** `frees`: the tick at which the car standing in the priority road's exit drives off. */
async function run(frees, front) {
  const temp = await mkdtemp(join(tmpdir(), "released-exit-"));
  try {
    const directory = join(temp, "package");
    await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "released-exit", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "released-exit" } },
    map, arrivals: [car("turner", "west", "east", front, 10, 10), car("priority", "south", "north", 56, 0, 8), car("stuck", "north", "north", 6, 0, 8)],
    actions: Array.from({ length: 400 }, (_, i) => ({ target_tick: i + 1, accelerations: [{ agent_id: "stuck", acceleration_mps2: i + 1 < frees ? 0 : 2 }] })),
    signalIntervals: [{ signal_group_id: "J", state: "green", tick: 0, until_tick: 401, source: "synthetic" }] }, directory);
    const manifest = join(directory, "manifest.json"), written = JSON.parse(await readFile(manifest, "utf8"));
    written.closed_loop.behaviour = { full_exit: { model: "not-coming-at-lights-v1" } };
    await writeFile(manifest, JSON.stringify(written));
    const done = spawnSync(cli, [directory, "--actions", join(directory, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  } finally { await rm(temp, { recursive: true, force: true }); }
}

for (const front of [10, 20, 30]) {
  test(`full exit: a priority car released late does not drive into the one who has gone (from ${90 - front} m)`, { skip: !cli }, async () => {
    for (let frees = 2; frees <= 90; frees += 2) {
      const frames = await run(frees, front);
      assert.deepEqual(frames.flatMap(frame => frame.events).filter(event => event.type === "contact").map(event => [frees, event.tick]).slice(0, 1), []);
      const left = new Set(frames.at(-1).observation.agents.map(agent => agent.id));
      assert.ok(!left.has("turner") && !left.has("priority"), `both get through, the exit freed at tick ${frees}: ${[...left]}`);
    }
  });
}
