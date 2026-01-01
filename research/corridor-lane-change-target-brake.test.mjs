// Measurement-only baseline for G27 D72 (lane-change abort) and D12 (c) (braking truncation): the target-lane leader
// brakes at its capability while a car is part-way through a lane change into its lane. Asserts only what holds
// today; the measured decelerations, gaps and final lateral states are printed with t.diagnostic and recorded in
// docs/superpowers/research/2026-11-26-lane-change-target-brake-baseline.md.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { ONSET_PROGRESS, runTargetBrake, summarizeTargetBrake } from "./corridor-lane-change-target-brake-scene.mjs";
import { longitudinalBackend } from "./corridor-longitudinal.mjs";
import { corridorVehicleBraking } from "./corridor-world.mjs";

// Each targetGapM is the smallest spawn gap on a 0.5 m grid at which the change starts on tick 3. Half a metre less is
// refused by a target-lane check (slow-4: target_progress, slow-6-relative: target_leader, policy-15: target_clearance).
// The slower-leader variants have a slow, close source leader so that the overtaking incentive already holds there.
const VARIANTS = [
  { name: "slow-4", speedMps: 4, sourceSpeedMps: 1, sourceGapM: 8, targetGapM: 6.5, durationTicks: 250, stopsInChange: true },
  { name: "slow-6-relative", speedMps: 6, sourceSpeedMps: 1.5, sourceGapM: 8, targetGapM: 7.5, gapPolicy: "relative-braking-v1",
    durationTicks: 250, stopsInChange: true },
  { name: "policy-15", trigger: "policy", speedMps: 15, sourceSpeedMps: 15, sourceGapM: 300, targetGapM: 47, durationTicks: 250,
    stopsInChange: false },
];

for (const variant of VARIANTS) {
  test(`target leader brakes at capability during a lane change: ${variant.name}`, t => {
    const run = runTargetBrake(variant);
    const summary = summarizeTargetBrake(run);
    t.diagnostic(`${variant.name} (${longitudinalBackend}) ${JSON.stringify(summary)}`);
    // Scenario preconditions: the change is in progress at onset and the leader brakes at its own capability.
    assert.equal(summary.changer_entry_speed_mps, variant.speedMps);
    assert.equal(summary.start_tick, 3);
    assert(run.onsetProgress >= ONSET_PROGRESS && run.onsetProgress <= 0.6, `onset progress ${run.onsetProgress}`);
    assert(Math.abs(summary.leader_max_decel_mps2 - corridorVehicleBraking("car")) < 1e-9);

    // No abort: progress never decreases while the change is active, and the only exit from it is the target lane.
    const active = run.rows.filter(row => row.progress !== null);
    for (let i = 1; i < active.length; i++) assert(active[i].progress >= active[i - 1].progress, `progress fell at tick ${active[i].tick}`);
    const starts = run.changerEvents.filter(row => row.type === "lane_change_start");
    const ends = run.changerEvents.filter(row => row.type === "lane_change_end");
    assert.equal(starts.length, 1);
    assert(ends.length <= 1 && ends.every(row => row.target_lane_id === "tgt"));
    for (const row of run.rows.filter(row => row.tick > starts[0].tick && row.progress === null)) assert.equal(row.lane_id, "tgt");

    const reasons = run.rows.filter(row => row.wait_reason === "lane_change_target");
    if (variant.stopsInChange) {
      // wait_reason is set only at standstill, so it appears once the changer has stopped behind the braking leader.
      assert(reasons.length > 0 && reasons.every(row => row.braking && row.progress !== null));
      assert.equal(run.rows.at(-1).wait_reason, "lane_change_target");
    } else {
      assert.equal(reasons.length, 0);
    }
  });
}

// JS/native parity: the brake onset depends on the observed progress, so each child runs the same closed loop.
const addon = process.env.JUNCTION_NATIVE_CORE;
const helperModule = new URL("./corridor-lane-change-target-brake-scene.mjs", import.meta.url).href;

function runChild(nativeAddon) {
  const code = `
import { runTargetBrake } from ${JSON.stringify(helperModule)};
const variants = ${JSON.stringify(VARIANTS)};
const runs = variants.map(variant => runTargetBrake(variant));
console.log(JSON.stringify({ backend: runs[0].backend, runs: runs.map(({ onsetTick, frameDigests }) => ({ onsetTick, frameDigests })) }));`;
  const env = { ...process.env };
  if (nativeAddon) env.JUNCTION_NATIVE_CORE = nativeAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match frame by frame while the target leader brakes", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, t => {
  const js = runChild(undefined), cpp = runChild(addon);
  assert.equal(js.backend, "javascript");
  assert.equal(cpp.backend, "cpp");
  for (const [index, variant] of VARIANTS.entries()) {
    const a = js.runs[index], b = cpp.runs[index];
    assert.equal(b.onsetTick, a.onsetTick, variant.name);
    assert.equal(b.frameDigests.length, a.frameDigests.length, variant.name);
    const first = a.frameDigests.findIndex((digest, frame) => digest !== b.frameDigests[frame]);
    assert.equal(first, -1, `${variant.name}: first differing frame ${first}`);
    t.diagnostic(`${variant.name}: ${a.frameDigests.length} matching frames, onset tick ${a.onsetTick}`);
  }
});
