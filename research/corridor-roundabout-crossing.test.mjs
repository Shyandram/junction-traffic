import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createRoundaboutCrossingScenario } from "./corridor-roundabout-crossing.mjs";

const script = "research/corridor-roundabout-crossing.mjs";

function run(script, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", maxBuffer: 24 * 1024 ** 2 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

test("paired roundabout cases reverse the contested exit crossing order and preserve mirror results", () => {
  const first = run(script);
  assert.equal(run(script), first);
  const report = JSON.parse(first);
  const { "cycle-priority": cycle, "motor-priority": motor, "left-cycle-priority": mirror } = report.cases;
  assert.equal(cycle.crossing_order[0].id, "bike-1");
  assert.equal(motor.crossing_order[0].id, "circulating-1");
  assert.deepEqual(mirror.crossing_order, cycle.crossing_order);
  assert.deepEqual(mirror.clearance, cycle.clearance);
  assert.deepEqual(mirror.queue, cycle.queue);
  assert.equal(cycle.yields.find(row => row.rule_id === "crossing-priority").priority_agent_id, "bike-1");
  assert(motor.yields.some(row => row.rule_id === "crossing-priority" && row.agent_id === "bike-2" && row.priority_agent_id === "entering-1"));
  assert(cycle.queue.ring_and_receiving_wait_frames > 0);
  assert.equal(motor.queue.ring_and_receiving_wait_frames, 0);
  for (const row of Object.values(report.cases)) {
    assert.equal(row.demand_sha256, report.demand_sha256);
    assert.equal(row.completed.car, 4);
    assert.equal(row.completed.bicycle, 2);
    assert.equal(row.completed.pedestrian, 1);
    assert(row.yields.some(event => event.rule_id === "ring-priority" && event.priority_agent_id === "circulating-1"));
    assert(row.queue.receiving_peak_stopped >= 1);
    assert(row.queue.receiving_wait_ticks.pedestrian_crossing > 0);
    assert(row.clearance.motor_cycle.minimum_separation_ticks > 0);
    assert(row.clearance.motor_walk.minimum_separation_ticks > 0);
    assert.equal(row.footprint_audit.overlapping_frames, 0);
    assert.equal(row.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(row.footprint_audit.swept_actors.inconclusive_intervals, 0);
    assert(row.footprint_audit.swept_actors.intervals_with_selected_actor > 0);
  }
});

test("priority changes on fixed paths and the left-hand case reflects the full conflict geometry", () => {
  const cycle = createRoundaboutCrossingScenario("cycle-priority");
  const motor = createRoundaboutCrossingScenario("motor-priority");
  const mirror = createRoundaboutCrossingScenario("left-cycle-priority");
  assert.deepEqual(cycle.arrivals, motor.arrivals);
  assert.deepEqual(cycle.arrivals, mirror.arrivals);
  assert.deepEqual(cycle.pedestrians, motor.pedestrians);
  assert.deepEqual(cycle.pedestrians, mirror.pedestrians);
  for (const [collection, geometry] of [["lanes", "centerline_m"], ["movements", "path_m"], ["crosswalks", "path_m"]]) {
    assert.deepEqual(cycle.map[collection], motor.map[collection]);
    assert.deepEqual(mirror.map[collection], cycle.map[collection].map(row => ({ ...row,
      [geometry]: row[geometry].map(([x, y, z]) => [-x, y, z]) })));
  }
});

test("standard corridor CLI replays an exported roundabout case byte-for-byte", async () => {
  const root = await mkdtemp(join(process.cwd(), ".junction-roundabout-crossing-"));
  try {
    const directory = join(root, "left-cycle-priority");
    const manifest = run(script, "--case", "left-cycle-priority", "--export", directory).trim();
    const output = run("research/corridor-cli.mjs", manifest);
    assert.equal(run("research/corridor-cli.mjs", manifest), output);
    const frames = output.trim().split(/\r?\n/).filter(line => line.includes('"route_completed"'));
    assert(frames.some(line => line.includes('"agent_id":"bike-1"')));
    assert(frames.some(line => line.includes('"agent_id":"circulating-1"')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
