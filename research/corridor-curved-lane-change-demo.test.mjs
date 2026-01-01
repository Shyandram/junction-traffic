import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { runCurvedLaneChangeDemo } from "./corridor-curved-lane-change-demo.mjs";

test("curved transfers preserve trip identity and map to the target's shorter chainage", () => {
  const report = runCurvedLaneChangeDemo();
  assert.deepEqual(Object.keys(report.cases), ["early", "late", "blocked"]);
  assert(report.geometry.source_window_length_m - report.geometry.target_window_length_m > 5);
  const { early, late, blocked } = report.cases;

  for (const { fixed, strategic } of Object.values(report.cases)) {
    assert.equal(fixed.demand_sha256, strategic.demand_sha256);
    for (const run of [fixed, strategic]) {
      assert.deepEqual(run.spawned_ids, ["merging-car", "target-car"]);
      assert.deepEqual(run.completed_ids, run.spawned_ids);
      assert.equal(run.outlet_entry.agent_id, "merging-car");
      assert(run.footprint_audit.paired_frames_checked > 0);
      assert.equal(run.footprint_audit.overlapping_frames, 0);
    }
    assert.equal(fixed.handoff, null);
  }

  for (const { handoff } of [early.strategic, late.strategic]) {
    assert(handoff);
    assert.equal(handoff.agent_id, "merging-car");
    assert.equal(handoff.observed_lane_id, "target");
    assert(Math.abs(handoff.target_s_m - handoff.mapped_target_s_m) < 1e-6);
    assert(handoff.source_s_m - handoff.target_s_m > 2);
    assert(handoff.center_step_m < 1.5);
  }
  assert(late.strategic.start.source_s_m > early.strategic.start.source_s_m);
  assert(late.strategic.first_blocked.tick < late.strategic.start.tick);
  assert(blocked.strategic.first_blocked);
  assert.equal(blocked.strategic.start, null);
  assert.equal(blocked.strategic.handoff, null);
  assert.equal(blocked.strategic.outlet_entry.tick, blocked.fixed.outlet_entry.tick);
  assert.deepEqual(runCurvedLaneChangeDemo(), report);
});

// C-AP2 (delegated ruling, 2026-12-02), "off": in the blocked case target-car (12 m/s, 13.6 m before its own hold line when the region first ranks both, 18 m needed) can no
// longer stop, so it goes first and merging-car, the comparator winner, brakes early. Every case: both cars complete with no overrun, no contact and no safety_brake, and the
// merge entries, outlet entries and completions are the same with the arrivals swapped. JS equals C++.
test("C-AP2: the unstoppable target car goes first, with no overrun or contact, in either arrival order (g27-1b)", async () => {
  const { curvedLaneChangeScenario } = await import("./corridor-curved-lane-change-demo.mjs");
  const { CorridorWorld } = await import("./corridor-world.mjs");
  const outcome = {};
  for (const condition of ["early", "late", "blocked"]) for (const strategic of [false, true]) for (const reversed of [false, true]) {
    const scene = curvedLaneChangeScenario(condition, strategic);
    scene.manifest.closed_loop.behaviour_legacy = "off";
    if (reversed) scene.arrivals.reverse();
    const world = new CorridorWorld();
    world.reset(scene);
    const events = [];
    let frame;
    do {
      frame = world.step();
      for (const event of frame.events) if (/_overrun$|^vehicle_contact$|^safety_brake$|^merge_zone_enter$|^despawn$/.test(event.type) ||
        event.type === "lane_enter" && event.lane_id === "outlet") events.push([frame.observation.tick, event.type, event.agent_id].join());
    } while (!frame.done);
    assert.deepEqual(events.filter(row => /_overrun|vehicle_contact|safety_brake/.test(row)), [], `${condition} ${strategic} ${reversed}`);
    assert.deepEqual(events.filter(row => row.includes("despawn")).map(row => row.split(",")[2]).sort(), ["merging-car", "target-car"]);
    const key = `${condition}/${strategic ? "strategic" : "fixed"}`;
    if (reversed) assert.deepEqual(events, outcome[key], `${key}: the same with the arrivals swapped`);
    else outcome[key] = events;
  }
  // blocked: target-car enters the merge region first (tick 242) and merging-car after it (304)
  assert.deepEqual(outcome["blocked/fixed"].filter(row => row.includes("merge_zone_enter")), ["242,merge_zone_enter,target-car", "304,merge_zone_enter,merging-car"]);
  if (process.env.JUNCTION_NATIVE_CORE) {
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ["--test-name-pattern=^C-AP2", "--test-reporter=tap", new URL(import.meta.url).pathname], { env: { ...env, C_AP2_DUMP: "1" }, encoding: "utf8", maxBuffer: 1 << 26 });
    const dumped = child.stdout.split("\n").map(line => /^(?:# )?C-AP2 (\{.*)$/.exec(line)?.[1]).find(Boolean);
    assert.ok(dumped, child.stderr);
    assert.deepEqual(outcome, JSON.parse(dumped), "JS equals C++");
  }
  if (process.env.C_AP2_DUMP) console.log(`C-AP2 ${JSON.stringify(outcome)}`);
});
