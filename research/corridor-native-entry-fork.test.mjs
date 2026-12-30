// Two lanes that nothing leads into and that start at one spot (a road and its link cut by the edge of the area, as Hsinchu's ways
// 8036322 and 242614246, 0.5 m apart): until they part, a body on one is in the way of the other. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, y0, turn) => ({ id, centerline_m: [[0, y0, 0], [12, y0 + turn * 2, 0], [80, y0 + turn * 12, 0]], width_m: 3.25,
  allowed_types: ["car", "motorcycle"], successors: [] });
const map = { topology_version: "connected-3d-v1", lanes: [lane("road", 0, -1), lane("link", 0.5, 1)], movements: [], stop_lines: [], signal_groups: [] };
const car = (id, on, tick, speed, desired, extra = {}) => ({ id, type: "car", tick, start_lane_id: on, end_lane_id: on, route_lane_ids: [on],
  entry_speed_mps: speed, desired_mps: desired, ...extra });

async function contacts(t, arrivals, roads = map) {
  const temp = await mkdtemp(join(tmpdir(), "entry-fork-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "entry-fork", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 300, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "entry-fork" } },
  map: roads, arrivals }, directory);
  const run = spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(run.status, 0, run.stderr);
  const events = run.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).flatMap(row => row.events ?? []);
  assert.equal(events.filter(event => event.type === "spawn").length, arrivals.length, "everyone gets in");
  return events.filter(event => event.type === "contact").map(event => [event.tick, event.agent_ids]);
}

test("nobody enters into a car standing at the start of the other lane", { skip: !cli }, async t => {
  // It stands 4 s and drives off.
  assert.deepEqual(await contacts(t, [car("standing", "road", 1, 0, 0.5, { entry_front_s_m: 6 }), car("newcomer", "link", 5, 8, 8)]), []);
});

test("two that enter the two lanes at once do not enter one into the other", { skip: !cli }, async t => {
  assert.deepEqual(await contacts(t, [car("first", "road", 1, 8, 8), car("second", "link", 1, 8, 8)]), []);
});

test("lanes that lie on each other and never part are no fork: a crash scene still has its crash", { skip: !cli }, async t => {
  const straight = (id, y) => ({ ...lane(id, 0, 0), centerline_m: [[0, y, 0], [80, y, 0]] });
  const hits = await contacts(t, [car("standing", "road", 1, 0, 0.1, { entry_front_s_m: 40 }), car("striker", "link", 1, 8, 8)],
    { ...map, lanes: [straight("road", 0), straight("link", 0.4)] });
  assert.ok(hits.length > 0);
});
