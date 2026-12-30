// Can a movement be released into a vehicle standing inside the junction for walkers? (pedestrian_turn_yield; needs JUNCTION_CORE_CLI.)
// Vehicle "a" is held on movement "a" (x = 0 to 12) before the crosswalk at x = 10, standing over x = 3 to 7.5. A second movement
// gets its green while it stands.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { CROWD_BLOCK } from "./v07/yield-scene.mjs";

const skip = !process.env.JUNCTION_CORE_CLI;
const lane = (id, from, to, successors = []) => ({ id, centerline_m: [[...from, 0], [...to, 0]], successors, allowed_types: ["car"] });

// `held`: the walker rule holds "a"; without it there is no walker rule, and "a" stands at a red light a few metres past the junction
// with its tail still inside (a blocked exit).
async function run(t, other, { held = true } = {}) {
  const west = lane("west", [-60, 0], [0, 0], [held ? "east" : "link"]), east = lane("east", [12, 0], [60, 0]),
    link = lane("link", [5, 0], [6, 0], ["east"]), mid = held ? east : link;
  const from = lane("from", other.from[0], other.from[1], ["to"]), to = lane("to", other.to[0], other.to[1]);
  const move = (id, a, b, conflicts, via = []) => ({ id, incoming_lane_id: a.id, outgoing_lane_id: b.id, path_m: [a.centerline_m.at(-1), ...via, b.centerline_m[0]],
    ...(conflicts.length && { conflict_movement_ids: conflicts }) });
  const stop = (id, on) => {
    const [a, b] = on.centerline_m, n = Math.hypot(b[0] - a[0], b[1] - a[1]), side = k => [b[0] - k * (b[1] - a[1]) / n, b[1] + k * (b[0] - a[0]) / n, 0];
    return { id: `${id}-stop`, lane_id: on.id, line_m: [side(-1), side(1)] };
  };
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  const crosswalk = { ...createRedPedestrianScenario("compliant").map.crosswalks[0], id: "x", path_m: [[10, -4, 0], [10, 4, 0]],
    conflict_movement_ids: ["a"], signal_group_id: "walk", movement_waits: [{ movement_id: "a", wait_s_m: 7.5 }] };
  delete crosswalk.conflict_bands;
  const car = (id, start, end, tick) => ({ id, type: "car", tick, start_lane_id: start, end_lane_id: end, entry_front_s_m: 20, entry_speed_mps: 6, desired_mps: 6 });
  const root = await mkdtemp(join(tmpdir(), "standing-turner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: "standing-turner", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
      duration_ticks: 700, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [west, east, from, to, ...(held ? [] : [link])],
      movements: [move("a", west, mid, other.conflicts ? ["b"] : []), ...(held ? [] : [move("c", link, east, [])]), move("b", from, to, other.conflicts ? ["a"] : [], other.via?.map(p => [...p, 0]))],
      crosswalks: held ? [crosswalk] : [], stop_lines: [stop("a", west), stop("b", from), ...(held ? [] : [stop("c", link)])],
      signal_groups: [{ id: "a-light", movement_ids: ["a"], stop_line_ids: ["a-stop"] }, { id: "b-light", movement_ids: ["b"], stop_line_ids: ["b-stop"] },
        ...(held ? [{ id: "walk", movement_ids: [], stop_line_ids: [] }] : [{ id: "c-light", movement_ids: ["c"], stop_line_ids: ["c-stop"] }])], yield_rules: [] },
    arrivals: [car("a-car", "west", "east", 30), car("b-car", "from", "to", 120)],
    ...(held && { pedestrians: [{ id: "w", crosswalk_id: "x", tick: 5, speed_mps: 0.2 }] }),
    signalIntervals: [phase("a-light", "green", 0, 140), phase("a-light", "red", 140, 701), phase("b-light", "red", 0, 170), phase("b-light", "green", 170, 701),
      ...(held ? [phase("walk", "green", 0, 701)] : [phase("c-light", "red", 0, 320), phase("c-light", "green", 320, 701)])],
  }, join(root, "p"));
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (held) Object.assign(manifest.closed_loop, { pedestrian_crowd: CROWD_BLOCK, pedestrian_turn_yield: { version: "turn-yield-v1", start_up_s: 3 } });
  await writeFile(path, JSON.stringify(manifest));
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [join(root, "p")], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.split("\n").filter(Boolean).map(JSON.parse).filter(row => row.type === "frame");
  const events = rows.flatMap(row => row.events);
  // Frames after b's green in which "a" still stands inside: where "b" is then.
  const during = rows.flatMap(row => {
    const a = row.observation.agents.find(agent => agent.id === "a-car"), b = row.observation.agents.find(agent => agent.id === "b-car");
    return a && b && row.observation.tick > 170 && a.movement_id === "a" && Math.hypot(...a.velocity_mps) < 0.1 ? [{ a, b }] : [];
  });
  // the last tick each car is seen
  const last = Object.fromEntries(rows.flatMap(row => row.observation.agents.map(agent => [agent.id, row.observation.tick])));
  assert(during.length > 0, `"a" stands inside while "b" has green (${during.length} frames)`);
  return { during, last, contacts: events.filter(event => event.type === "contact" || event.type === "vehicle_disabled") };
}

test("a crossing movement is not released into a vehicle standing inside the junction for walkers", { skip }, async t => {
  const { during, contacts } = await run(t, { conflicts: true, from: [[4, -60], [4, -8]], to: [[4, 8], [4, 60]] });
  assert(during.every(({ b }) => b.position_m[1] + b.length_m / 2 <= -8 + 0.3), "it waits at its own stop line");
  assert.deepEqual(contacts, []);
});

// A path that bends in to 1.5 m beside the standing turner and out again, never crossing its path, so the map names no conflict; the
// bodies (1.8 m wide) cannot both be there, so the standing turner is an obstacle like any other. Same direction: opposed paths that
// close cannot be driven at all and must be in the map's list.
test("a passing movement waits for a turner standing in its way inside the junction, then goes", { skip }, async t => {
  const { during, contacts, last } = await run(t, { conflicts: false, from: [[-40, 50], [-6, 12]], via: [[0, 1.5], [9, 1.5]], to: [[15, 12], [49, 50]] });
  assert.deepEqual(contacts, []);
  assert(during.every(({ a, b }) => b.position_m[0] < a.position_m[0] - a.length_m / 2), "it stops short of the turner");
  assert(last["b-car"] > 0 && last["b-car"] < 700, "and leaves once the turner has gone");
});

test("a vehicle standing inside the junction for any other reason is an obstacle too", { skip }, async t => {
  const { during, contacts } = await run(t, { conflicts: false, from: [[-40, 50], [-6, 12]], via: [[0, 1.5], [9, 1.5]], to: [[15, 12], [49, 50]] }, { held: false });
  assert.deepEqual(contacts, []);
  assert(during.every(({ a, b }) => b.position_m[0] < a.position_m[0] - a.length_m / 2), "it stops short of the standing car");
});
