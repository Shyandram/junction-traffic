// flow-8: every C++ stream frame carries `closed_lane_ids` exactly once, with the lanes that are closed. Before the fix a non-empty list was written
// and then written again as an empty array, so a JSON parser kept the empty one. Skipped when JUNCTION_CORE_CLI is unset.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";
const front = corridorVehicleFootprint("car").length_m;

// A scheduled closure of "bypass" (ticks 3 to 5) and a road incident that closes "span" (applied for tick 7, cleared for tick 10). Fixture values.
function scene() {
  const scenario = createRoadIncidentScene();
  scenario.manifest.duration_ticks = 12;
  scenario.closures = [{ lane_id: "bypass", tick: 3, until_tick: 6 }];
  scenario.actions = Array.from({ length: 12 }, (_, index) => ({ target_tick: index + 1 }));
  scenario.actions[0].arrivals = [{ id: "lower", type: "car", start_lane_id: "ground", end_lane_id: "ground", desired_mps: 8, entry_speed_mps: 8, entry_front_s_m: front }];
  const failure = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };
  scenario.actions[6].physics = { road_incidents: [failure] };
  scenario.actions[9].physics = { cleared_road_incidents: [failure.id] };
  return scenario;
}

test("flow-8: a C++ frame has one closed_lane_ids key, equal to the lanes the closure events say are closed", { skip }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-closed-lanes-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scene(), dir);
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.split("\n").filter(line => line.startsWith('{"type":"frame"'));
  assert.ok(lines.length >= 12, `${lines.length} frames`);

  const closed = new Set();
  const byTick = new Map();
  for (const line of lines) {
    const frame = JSON.parse(line);
    const { tick, closed_lane_ids: ids } = frame.observation;
    // Counted in the raw text: JSON.parse hides a duplicate key.
    assert.equal(line.split('"closed_lane_ids":').length - 1, 1, `tick ${tick}: ${line.slice(0, 200)}`);
    for (const event of frame.events) {
      if (event.type === "lane_closed") closed.add(event.lane_id);
      if (event.type === "lane_reopened") closed.delete(event.lane_id);
    }
    assert.deepEqual(ids, [...closed].sort(), `tick ${tick}: list against the events`);
    byTick.set(tick, ids);
  }
  // The ticks of each closure. The scheduled one (ticks 3 to 5) reaches the C++ list and events one frame later (4 to 6); the JS world lists it at
  // 3 to 5. That offset is in the core and its events, not in the stream writer. The road incident (7 to 9) is at the same ticks in both.
  const expected = tick => (tick >= 4 && tick <= 6 ? ["bypass"] : tick >= 7 && tick <= 9 ? ["span"] : []);
  for (const [tick, ids] of byTick) assert.deepEqual(ids, expected(tick), `tick ${tick}`);
});
