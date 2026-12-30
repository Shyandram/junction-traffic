// A right turner that first swings left and comes back across the lane's straight-on path (two nodes close together leave no other
// shape; Hsinchu, 693 s). The car behind him is following him: while he is out to the side it must not take the way for free, for he
// comes back across it. Synthetic: in along +x, the turner leaves left by 6 m and returns to cross y = 0 near x = 20. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const R = 8, rad = a => a * Math.PI / 180;
const left = [0, 10, 20, 30, 40, 50].map(a => [R * Math.sin(rad(a)), R * (1 - Math.cos(rad(a))), 0]);
const at = left.at(-1), centre = [at[0] + R * Math.sin(rad(50)), at[1] - R * Math.cos(rad(50))];
const right = Array.from({ length: 14 }, (_, i) => 40 - i * 10).map(h => [centre[0] - R * Math.sin(rad(h)), centre[1] + R * Math.cos(rad(h)), 0]);
const swing = [...left, ...right], end = swing.at(-1);
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car"], successors });
const map = { topology_version: "connected-3d-v1",
  lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["east", "south"]), lane("east", [[30, 0, 0], [120, 0, 0]]),
    lane("south", [end, [end[0], end[1] - 60, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "in", outgoing_lane_id: "east", path_m: [[0, 0, 0], [30, 0, 0]] },
    { id: "swing", incoming_lane_id: "in", outgoing_lane_id: "south", path_m: swing, curve_min_radius_m: R }],
  stop_lines: [], signal_groups: [] };
const car = (id, to, front, speed) => ({ id, type: "car", tick: 1, start_lane_id: "in", end_lane_id: to, route_lane_ids: ["in", to],
  entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed });

async function run(t, arrivals) {
  const temp = await mkdtemp(join(tmpdir(), "fork-return-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "fork-return", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "fork-return" } },
  map, arrivals }, directory);
  const done = spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
}

// (turner's speed, how far behind the other starts, his speed): without the rule each of these runs into the turner as it comes back.
for (const [speed, gap, want] of [[3, 14, 6], [4, 14, 8], [5, 14, 10]]) {
  test(`the car behind a turner that swings out and back keeps its distance (${speed} m/s ahead, ${want} m/s ${gap} m behind)`, { skip: !cli }, async t => {
    const frames = await run(t, [car("turner", "south", 58, speed), car("through", "east", 58 - gap, want)]);
    assert.deepEqual(frames.flatMap(frame => frame.events).filter(event => event.type === "contact").map(event => [event.tick, event.kind]), []);
    assert.ok(!frames.at(-1).observation.agents.length, "both leave");
  });
}
