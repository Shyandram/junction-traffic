// v0.7 T10 (V7-07, D5, D6): the exporter arguments pedestrianModel and touchSeparation. Register rows K-300 to K-303
// (docs/superpowers/research/2026-12-10-v07-rules-register.md, section 2.19). The block values below are typed here on purpose,
// from the register rows K-124 to K-129, K-135 and K-270, and are not read back from the exporter.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXPORTER_VERSION, OFFERED_SCENARIOS, SandboxExportError, sandboxPackage } from "./sandbox-package.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDENS = JSON.parse(readFileSync(join(HERE, "..", "..", "research", "v06", "sandbox-goldens.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "v07-sandbox-package-"));
after(() => rmSync(work, { recursive: true, force: true }));

// K-124 to K-129 and K-135 (the eight keys of V7-01) and K-270 (the three keys of V7-02).
const CROWD_BLOCK = { version: "social-force-v1", tau_s: 0.5, ped_a: 25, ped_b: 0.08, wall_a: 10, wall_b: 0.1, veh_a: 0.93, veh_b: 1.54, body_radius_m: 0.3 };
const YIELD_BLOCK = { version: "gap-v1", critical_gap_margin_s: 2.0, yielded_speed_mps: 0.5, step_off_latency_s: 3.0 };

const sha = data => createHash("sha256").update(data).digest("hex");
const parsed = (result, name) => JSON.parse(result.files[name]);
const manifestOf = result => parsed(result, "manifest.json");

/** The core session's package_sha256 (studio/core-session.mjs packageHash): sorted file names, each with its content hash. */
function packageSha256(files) {
  const hash = createHash("sha256");
  for (const name of Object.keys(files).sort((a, b) => (a < b ? -1 : 1))) hash.update(`${name}\n${sha(files[name])}\n`);
  return hash.digest("hex");
}

const MULTI = { lanesPerApproach: 2, heavyShare: 0.3, seed: 2 };

test("v07 default sandbox packages without the new arguments are byte-identical to the v0.6 baseline (sandbox-goldens.json), except multi-lane packages by the D6 additive field", () => {
  const entries = Object.entries(GOLDENS.runs);
  assert.equal(entries.length, 12, "four scenarios x seeds 1 to 3");
  const differing = [];
  for (const [key, golden] of entries) {
    // The Studio opens a session with its defaults (crashPhysics) and the golden's own settings; the goldens are all single-lane.
    const result = sandboxPackage({ scenarioId: golden.scenario, settings: { seed: golden.seed }, durationS: GOLDENS.duration_s, crashPhysics: true });
    if (packageSha256(result.files) !== golden.package_sha256) differing.push(key);
    const generation = manifestOf(result).generation;
    assert.equal("pedestrian_model" in generation, false, key);
    assert.equal("touch_separation" in generation, false, key);
    assert.equal("touch_separation" in manifestOf(result).closed_loop, false, key);
  }
  assert.deepEqual(differing, [], `entries that differ from the v0.6 baseline: ${differing.join(", ")}`);
  assert.equal(EXPORTER_VERSION, GOLDENS.exporter, "EXPORTER_VERSION is not raised (D5)");
  // The single-lane scenarios of the baseline are the only ones the file holds; a two-lane junction is where D6 may differ, and only by the additive field.
  for (const scenarioId of OFFERED_SCENARIOS) {
    const absent = sandboxPackage({ scenarioId, settings: { seed: 1 }, durationS: 60 });
    assert.equal("touch_separation" in manifestOf(absent).closed_loop, false, scenarioId);
  }
});

test("v07 the D6 difference of a multi-lane package is exactly the additive touch_separation fields and nothing else", () => {
  const given = { scenarioId: "junction", settings: MULTI, durationS: 120, crashPhysics: true };
  const d6 = sandboxPackage(given);
  const off = sandboxPackage({ ...given, touchSeparation: "off" });
  const differing = Object.keys(d6.files).filter(name => d6.files[name] !== off.files[name]);
  assert.deepEqual(Object.keys(d6.files).sort(), Object.keys(off.files).sort());
  assert.deepEqual(differing, ["manifest.json"], "only the manifest differs");
  const a = manifestOf(d6);
  const b = manifestOf(off);
  assert.equal(a.closed_loop.touch_separation, "moving-only");
  assert.equal("touch_separation" in b.closed_loop, false);
  assert.equal(a.generation.touch_separation, "moving-only");
  assert.equal(b.generation.touch_separation, "off");
  delete a.closed_loop.touch_separation;
  delete a.generation.touch_separation;
  delete b.generation.touch_separation;
  assert.deepEqual(a, b, "after removing the D6 fields the two manifests are equal");
  assert.deepEqual(d6.unmapped, off.unmapped);
  assert.deepEqual(d6.notes, off.notes);
  assert.notEqual(packageSha256(d6.files), packageSha256(off.files), "the multi-lane hash does change");
});

test("v07 settings_sha256 does not change when pedestrianModel or touchSeparation is passed", () => {
  const base = sandboxPackage({ scenarioId: "junction", settings: { seed: 3 }, durationS: 60 });
  const baseSettings = manifestOf(base).generation.settings_sha256;
  for (const extra of [{ pedestrianModel: "crowd" }, { pedestrianModel: "legacy" }, { touchSeparation: "moving-only" }, { touchSeparation: "off" }, { pedestrianModel: "crowd", touchSeparation: "moving-only" }]) {
    const result = sandboxPackage({ scenarioId: "junction", settings: { seed: 3 }, durationS: 60, ...extra });
    assert.equal(manifestOf(result).generation.settings_sha256, baseSettings, JSON.stringify(extra));
    assert.equal(manifestOf(result).generation.exporter, EXPORTER_VERSION);
    assert.deepEqual(manifestOf(result).generation.files_sha256, manifestOf(base).generation.files_sha256, "no other file changes");
  }
  // The same holds for the multi-lane settings, where D6 adds the touch field.
  const multi = sandboxPackage({ scenarioId: "junction", settings: MULTI, durationS: 60 });
  const multiCrowd = sandboxPackage({ scenarioId: "junction", settings: MULTI, durationS: 60, pedestrianModel: "crowd" });
  assert.equal(manifestOf(multiCrowd).generation.settings_sha256, manifestOf(multi).generation.settings_sha256);
  // The arguments are not settings: passing them as settings is refused, as every unknown key is.
  assert.throws(() => sandboxPackage({ scenarioId: "junction", settings: { pedestrianModel: "crowd" }, durationS: 60 }), SandboxExportError);
  assert.throws(() => sandboxPackage({ scenarioId: "junction", settings: { touchSeparation: "moving-only" }, durationS: 60 }), SandboxExportError);
});

test("v07 pedestrianModel crowd writes both pedestrian blocks with the registered parameters", () => {
  const crowd = sandboxPackage({ scenarioId: "junction", settings: { seed: 1 }, durationS: 60, crashPhysics: true, pedestrianModel: "crowd" });
  const manifest = manifestOf(crowd);
  assert.deepEqual(manifest.closed_loop.pedestrian_crowd, CROWD_BLOCK);
  assert.deepEqual(manifest.closed_loop.pedestrian_yield, YIELD_BLOCK);
  assert.equal(manifest.generation.pedestrian_model, "crowd");
  assert.equal("touch_separation" in manifest.closed_loop, false, "single lane: crowd does not turn the touch fix on");
  // The blocks are copies: two exports do not share a mutable object, and the values are numbers, not strings.
  const again = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { seed: 1 }, durationS: 60, crashPhysics: true, pedestrianModel: "crowd" }));
  assert.deepEqual(again, manifest);
  // Every other file is the legacy package's.
  const legacy = sandboxPackage({ scenarioId: "junction", settings: { seed: 1 }, durationS: 60, crashPhysics: true, pedestrianModel: "legacy" });
  for (const name of Object.keys(legacy.files)) if (name !== "manifest.json") assert.equal(crowd.files[name], legacy.files[name], name);
  assert.equal("pedestrian_crowd" in manifestOf(legacy).closed_loop, false);
  assert.equal("pedestrian_yield" in manifestOf(legacy).closed_loop, false);
  assert.equal(manifestOf(legacy).generation.pedestrian_model, "legacy", "an explicit legacy is recorded");
  // Absent: neither block, no field.
  const absent = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { seed: 1 }, durationS: 60, crashPhysics: true }));
  assert.equal("pedestrian_crowd" in absent.closed_loop, false);
  assert.equal("pedestrian_yield" in absent.closed_loop, false);
  assert.equal("pedestrian_model" in absent.generation, false);
  // A scenario without pedestrians still carries the blocks; the core ignores them there.
  assert.deepEqual(manifestOf(sandboxPackage({ scenarioId: "narrow", durationS: 60, pedestrianModel: "crowd" })).closed_loop.pedestrian_yield, YIELD_BLOCK);
});

test("v07 a multi-lane package carries touch_separation moving-only and a single-lane package does not", () => {
  const multi = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { lanesPerApproach: 2 }, durationS: 60 }));
  assert.equal(multi.closed_loop.touch_separation, "moving-only");
  assert.equal(multi.generation.touch_separation, "moving-only");
  const three = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { lanesPerApproach: 3 }, durationS: 60 }));
  assert.equal(three.closed_loop.touch_separation, "moving-only");
  for (const scenarioId of OFFERED_SCENARIOS) {
    const single = manifestOf(sandboxPackage({ scenarioId, durationS: 60 }));
    assert.equal("touch_separation" in single.closed_loop, false, scenarioId);
    assert.equal("touch_separation" in single.generation, false, scenarioId);
  }
  const one = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { lanesPerApproach: 1 }, durationS: 60 }));
  assert.equal("touch_separation" in one.closed_loop, false);
  // The explicit argument wins over the D6 default, both ways.
  const forcedOn = manifestOf(sandboxPackage({ scenarioId: "junction", durationS: 60, touchSeparation: "moving-only" }));
  assert.equal(forcedOn.closed_loop.touch_separation, "moving-only");
  assert.equal(forcedOn.generation.touch_separation, "moving-only");
  const forcedOff = manifestOf(sandboxPackage({ scenarioId: "junction", settings: { lanesPerApproach: 2 }, durationS: 60, touchSeparation: "off" }));
  assert.equal("touch_separation" in forcedOff.closed_loop, false);
  assert.equal(forcedOff.generation.touch_separation, "off");
});

test("v07 an unknown pedestrianModel or touchSeparation value is refused, not silently ignored", () => {
  for (const pedestrianModel of ["social-force", "Crowd", "", null, true, 1, {}]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 60, pedestrianModel }), SandboxExportError, JSON.stringify(pedestrianModel));
  }
  for (const touchSeparation of ["all", "Moving-only", "", null, true, 0, {}]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 60, touchSeparation }), SandboxExportError, JSON.stringify(touchSeparation));
  }
  assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 60, pedestrianModel: "x" }), /pedestrianModel/u);
  assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 60, touchSeparation: "x" }), /touchSeparation/u);
});

test("v07 the core accepts a crowd, multi-lane package and a default one", { skip: CLI ? false : "JUNCTION_CORE_CLI is not set", timeout: 300_000 }, () => {
  const cases = { crowd: { settings: { seed: 1 }, pedestrianModel: "crowd" }, "multi-crowd": { settings: MULTI, pedestrianModel: "crowd" }, multi: { settings: MULTI } };
  for (const [name, extra] of Object.entries(cases)) {
    const result = sandboxPackage({ scenarioId: "junction", durationS: 20, crashPhysics: true, ...extra });
    const directory = join(work, `accept-${name}`);
    spawnSync("mkdir", ["-p", directory]);
    for (const [file, text] of Object.entries(result.files)) writeFileSync(join(directory, file), text);
    const run = spawnSync(CLI, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    const lines = run.stdout.trim().split("\n");
    assert.equal(JSON.parse(lines[0]).type, "scene", name);
    assert.equal(lines.length, 202, `${name}: scene line, frame 0 and 200 steps`);
  }
});
