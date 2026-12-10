// v0.7 T2: the 2026-11-24 lockup, measured on the core (plan Task 2). Core tests need JUNCTION_CORE_CLI (skipped otherwise); the record
// tests read docs/superpowers/research/2026-12-10-v07-lockup-baseline.json, which T4's lockup test also reads.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { baselinePackages } from "./v07/baseline-packages.mjs";
import { CONCLUSIONS, decideConclusion } from "./v07/lockup-conclusion.mjs";
import { LOCKUP_SEEDS, LOCKUP_SETTINGS, lockupPackage, positiveControl, runLockup } from "./v07/lockup-scene.mjs";
import { RECORD_PATH } from "./v07/lockup-report.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const scratch = () => mkdtempSync(join(tmpdir(), "v07-lockup-test-"));
const record = () => JSON.parse(readFileSync(RECORD_PATH, "utf8"));

test("v07 the lockup package loads in the core and two runs of the same seed give identical frames_sha256", { skip: !cli }, async () => {
  const { dir } = lockupPackage({ seed: 1, durationS: 120, dir: scratch() });
  const first = await runLockup({ cli, dir });
  const second = await runLockup({ cli, dir });
  assert.equal(first.stream_sha256, second.stream_sha256);
  assert.ok(first.metrics.frames >= 1201, "120 s at 10 ticks per second");
  assert.ok(first.metrics.vehicles_completed > 0);
});

test("v07 positive control: the constructed stall package is flagged by lockupMetrics as a 300 s stall", { skip: !cli }, async () => {
  // PC-B (K-237): one vehicle per exit lane held at speed 0 from 60 s on. The measurement must report the global stall and a stall on
  // every approach; the cause is recorded, not asserted.
  // v10 fix: the control is about the measurement, not the lateral default; with the default a contact in the Studio junction (crash physics on) disables vehicles and the unblocked run stalls by itself
  const control = await positiveControl({ cli, name: "pcB", dir: scratch(), motoOff: true });
  assert.equal(Object.keys(control.blockers).length, 4);
  const { metrics } = await runLockup({ cli, dir: control.dir, actionsPath: control.actionsPath });
  assert.ok(metrics.longest_no_completion_s >= 300, `longest ${metrics.longest_no_completion_s}`);
  assert.ok(metrics.stalls.some(stall => stall.scope === "global" && stall.length_s >= 300));
  for (const approach of ["north", "south", "east", "west"]) {
    assert.ok(metrics.stalls.some(stall => stall.scope === "approach" && stall.id === approach), `approach ${approach} stall`);
  }
  // and the measurement does not flag the same package without the blockers (the control is what makes it stall)
  const free = await runLockup({ cli, dir: control.dir });
  assert.ok(free.metrics.longest_no_completion_s < 300, `unblocked longest ${free.metrics.longest_no_completion_s}`);
});

test("v07 positive control: the pending-age measurement reports the 570 s wait of the T0 supplementary package", { skip: !cli }, async () => {
  const [pkg] = await baselinePackages({ root: scratch(), only: ["multilane-heavy30-s1-bare"], supplementary: true, motoOff: true }); // v10: the T0 stream is pre-v10
  const { metrics, stream_sha256: hash } = await runLockup({ cli, dir: pkg.dir });
  assert.equal(hash, "c7a7584719f8ed25fc0ec8add7656d3103cf0f0996617f34aada2982c8f3c86d", "same stream as the T0 baseline table");
  assert.ok(metrics.max_pending_age_s >= 300, `age ${metrics.max_pending_age_s}`);
  assert.ok(metrics.over_bound_pedestrians > 0);
});

test("v07 baseline report: lockupMetrics of seeds 1 to 12, 1800 s, settings default, heavy30, ped2, without the new switches is recorded", () => {
  const data = record();
  assert.equal(data.runs.length, Object.keys(LOCKUP_SETTINGS).length * LOCKUP_SEEDS.length);
  for (const setting of Object.keys(LOCKUP_SETTINGS)) for (const seed of LOCKUP_SEEDS) {
    assert.ok(data.runs.some(run => run.name === `${setting}-s${seed}` && run.stream_sha256.length === 64), `${setting}-s${seed}`);
  }
  for (const name of ["pcA", "pcB", "pcC", "age-multilane-heavy30-s1-bare"]) assert.ok(data.controls[name], `control ${name}`);
  // the numbers are printed, not asserted (report type)
  console.log(JSON.stringify(data.by_setting));
});

test("v07 the recorded conclusion is one of the three, and the stored runs give that conclusion again", () => {
  const data = record();
  assert.ok(Object.values(CONCLUSIONS).includes(data.conclusion.label));
  assert.equal(CONCLUSIONS[data.conclusion.id], data.conclusion.label);
  const again = decideConclusion(data.runs);
  assert.equal(again.id, data.conclusion.id);
  assert.equal(again.literal_k203, data.conclusion.literal_k203);
  // the control that must be able to fail: the constructed stall is in the record as a stall
  assert.ok(data.controls.pcB.longest_no_completion_s >= 300);
  assert.ok(data.controls.pcB.stalls.some(stall => stall.scope === "global"));
});

test("v07 the recorded default seed 12 run is reproduced by the core: same stream hash and the same stalls", { skip: !cli }, async () => {
  const stored = record().runs.find(run => run.name === "default-s12");
  const { dir } = lockupPackage({ seed: 12, setting: "default", dir: scratch(), motoOff: true }); // v10: the recorded run is pre-v10
  const { metrics, stream_sha256: hash } = await runLockup({ cli, dir });
  assert.equal(hash, stored.stream_sha256);
  assert.equal(metrics.vehicles_completed, stored.vehicles_completed);
  assert.deepEqual(metrics.stalls.map(stall => [stall.scope, stall.id, stall.cause, stall.root]), stored.stalls.map(stall => [stall.scope, stall.id, stall.cause, stall.root]));
});
