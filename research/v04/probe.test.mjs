// v0.4 Task 3: probeScenario. The loader-error test needs the real core (JUNCTION_CORE_CLI) and is skipped without it. The other
// tests run a fake CLI (a node script that prints a scripted JSONL stream), so they need no native core.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { locateLoaderMessage, probeScenario } from "./probe.mjs";
import { twoLaneScenario } from "../g32/scripted-actor.mjs";

const realCli = process.env.JUNCTION_CORE_CLI;

function fakeCli(root, script) {
  const path = join(root, "fake-cli.mjs");
  writeFileSync(path, `#!/usr/bin/env node\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

const minimal = (extra = {}) => twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 20, ...extra });

test("v04 probe reports the loader error text for a rejected package", { skip: !realCli }, async () => {
  const scenario = minimal();
  scenario.manifest.closed_loop = { ...scenario.manifest.closed_loop, no_such_key_for_probe: true };
  const result = await probeScenario("unknown-key", scenario);
  assert.equal(result.accepted, false);
  assert.equal(result.error.stage, "loader");
  assert.match(result.error.message, /Unsupported closed_loop setting in Slice 3: no_such_key_for_probe/);
  assert.match(result.error.source, /^native\/core\/world\/scenario\.cpp:\d+$/);
});

test("v04 probe reports a loader rejection from a fake core and keeps the message verbatim", async () => {
  const root = mkdtempSync(join(tmpdir(), "v04-probe-test-"));
  try {
    const cli = fakeCli(root, `console.error("Unsupported closed_loop setting in Slice 3: freeway"); process.exit(1);`);
    const result = await probeScenario("fake-reject", minimal(), { cli });
    assert.equal(result.accepted, false);
    assert.deepEqual({ stage: result.error.stage, message: result.error.message, exit_code: result.error.exit_code },
      { stage: "loader", message: "Unsupported closed_loop setting in Slice 3: freeway", exit_code: 1 });
    assert.equal(result.frames, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("v04 probe counts completions, events, stalls and the largest step from a scripted stream", async () => {
  const root = mkdtempSync(join(tmpdir(), "v04-probe-test-"));
  try {
    // step 0.1 s, 700 ticks. Agent "a" (car) stands still for 650 ticks (65 s: a stall), then moves 1 m per tick and completes.
    // Agent "b" (heavy_vehicle) stands still for 100 ticks (10 s: no stall) and jumps 6 m once (a teleport over 5 m).
    // Agent "c" (car) stands still from tick 600 to the end (a stall that is still open, 10.1 s is below 60 s, so none).
    const cli = fakeCli(root, `
const rows = [{ type: "scene", protocol_version: 1, manifest: { duration_ticks: 700, step_ns: 100000000 } }];
const agent = (id, type, x, v) => ({ id, type, lane_id: "L", position_m: [x, 0, 0], velocity_mps: [v, 0, 0], wait_reason: v ? null : "leader" });
for (let tick = 1; tick <= 700; tick += 1) {
  const events = [];
  const agents = [];
  if (tick === 1) { events.push({ type: "spawn", agent_id: "a", agent_type: "car" }, { type: "spawn", agent_id: "b", agent_type: "heavy_vehicle" }, { type: "spawn", agent_id: "c", agent_type: "car" }); }
  if (tick < 700) agents.push(agent("a", "car", tick <= 650 ? 0 : tick - 650, tick <= 650 ? 0 : 1));
  if (tick <= 300) agents.push(agent("b", "heavy_vehicle", tick <= 100 ? 0 : tick === 101 ? 6 : 6 + tick - 101, tick <= 100 ? 0 : 1));
  if (tick === 301) events.push({ type: "despawn", agent_id: "b", agent_type: "heavy_vehicle", reason: "route_completed" });
  agents.push(agent("c", "car", 50, tick < 600 ? 1 : 0));
  if (tick === 650) events.push({ type: "tolerated_touch", agent_ids: ["a", "c"] });
  if (tick === 660) events.push({ type: "lane_change_end", agent_id: "a" }, { type: "missed_exit", agent_id: "a" });
  rows.push({ type: "frame", observation: { tick, agents, pending: { car: 2 } }, events, done: tick === 700, end_reason: tick === 700 ? "duration_reached" : null });
}
rows.at(-1).events.push({ type: "despawn", agent_id: "a", agent_type: "car", reason: "route_completed" });
process.stdout.write(rows.map(r => JSON.stringify(r)).join("\\n") + "\\n");
`);
    const result = await probeScenario("scripted", minimal(), { cli });
    assert.equal(result.accepted, true, JSON.stringify(result.error));
    assert.equal(result.frames, 700);
    assert.equal(result.end_reason, "duration_reached");
    assert.equal(result.spawned, 3);
    assert.equal(result.completed, 2);
    assert.deepEqual(result.by_type.heavy_vehicle, { spawned: 1, completed: 1, despawned_other: 0, active_at_end: 0, stalled: 0 });
    assert.equal(result.by_type.car.stalled, 1);
    assert.equal(result.stalls.length, 1);
    assert.deepEqual({ id: result.stalls[0].agent_id, ticks: result.stalls[0].ticks, lane: result.stalls[0].lane_id, reason: result.stalls[0].wait_reason },
      { id: "a", ticks: 650, lane: "L", reason: "leader" });
    assert.equal(result.tolerated_touches, 1);
    assert.equal(result.contacts, 0);
    assert.equal(result.missed_exits, 1);
    assert.equal(result.lane_changes, 1);
    assert.equal(result.max_step_m, 6);
    assert.deepEqual(result.teleports, [{ agent_id: "b", tick: 101, step_m: 6 }]);
    assert.deepEqual(result.pending_at_end, { car: 2 });
    assert.equal(result.by_type.car.active_at_end, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("v04 locateLoaderMessage finds the source line of a message with a run-time tail", () => {
  const source = locateLoaderMessage("Unsupported closed_loop setting in Slice 3: whatever");
  assert.match(source, /^native\/core\/world\/scenario\.cpp:\d+$/);
  assert.equal(locateLoaderMessage("a message that no source file contains xyzzy"), null);
});
