// G15 Task 13: the S2/S3 setback fit (plan R15) on calibration clips only (F21: assertUsable(ledger, id, "fit")).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { AMIT_RUN_SCHEMA, validateAmitRun } from "./amit-run.mjs";
import { lockedFieldRuns } from "./experiment.mjs";
import { loadLockedProtocol } from "./protocol.mjs";
import { SETBACK_FIT_SCHEMA, fitSetbackSamples, setbackSiteOffsets } from "./setback-fit.mjs";
import { quantile } from "./stats.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "parity/cli.mjs");
const FIT = join(ROOT, "research/fixtures/g15/setback-fit.json");
const A03 = ["A03-01", "A03-02", "A03-03"];
const hasFieldRuns = A03.every(clip => existsSync(join(ROOT, ".junction-env/results/g15/field", `${clip}.json`)));
/** The 5a39239 rule: with .junction-env present the F7 rerun must run (absent field runs fail it); a checkout without it
 * skips it with a reason. */
const hasEnv = existsSync(join(ROOT, ".junction-env"));
const scratchDirs = [];
after(() => { for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "g15-setback-fit-")); scratchDirs.push(dir); return dir; };

const K = 1_000_000_000;
function cycle(key, firstType, motion) {
  return { green_start_ns: key, green_end_ns: key + 30 * K, coverage: "complete", queued: true, first_s: 1,
    crossings: [{ agent_id: `a${key}`, type: firstType, t_s: 1, channel: 0 }, { agent_id: `b${key}`, type: "car", t_s: 3, channel: 0 }],
    entry_crossings: [], motion: { status: "paired", stop_distance_m: null, green_to_move_s: 1, move_to_stop_s: 1, ...motion } };
}
function fieldRun(clip, cycles, role = clip.startsWith("A03") ? "calibration" : clip.startsWith("A02") ? "development" : "holdout") {
  const run = { schema: AMIT_RUN_SCHEMA, engine: "field", clip, site: clip.slice(0, 3), data_role: role, variant: null, seed: null,
    step_ns: 100_100_100, duration_ticks: 3000, channels: { count: 1 }, cycles, exit_windows: [], partial_window: null, trips: [],
    admissions: [], pending_at_end: 0, collisions: 0, safety_brakes: null, frames_sha256: null };
  assert.deepEqual(validateAmitRun(run), []);
  return run;
}
const A03_OFFSETS = { A03: { car: 5.36, motorcycle: 0 } };
const a02FieldRun = fieldRun("A02-01", [cycle(K, "car", { stop_distance_m: 2 })]);

test("the setback fit refuses development and holdout clips", () => {
  assert.throws(() => fitSetbackSamples([a02FieldRun]), /development; fit not allowed/);
  assert.throws(() => fitSetbackSamples([fieldRun("A04-01", [cycle(K, "car", { stop_distance_m: 2 })])]), /holdout; fit not allowed/);
  // Refused before anything is read from an allowed run listed earlier.
  assert.throws(() => fitSetbackSamples([fieldRun("A03-01", [cycle(K, "car", { stop_distance_m: 2 })]), a02FieldRun], { siteOffsetM: A03_OFFSETS }),
    /amit-A02-01 is development; fit not allowed/);
  assert.throws(() => fitSetbackSamples([{ ...a02FieldRun, clip: "A03-01", site: "A03", data_role: "development" }], { siteOffsetM: A03_OFFSETS }),
    /data_role development differs from the ledger role calibration/);
  assert.throws(() => fitSetbackSamples([{ ...fieldRun("A03-01", []), engine: "junction" }], { siteOffsetM: A03_OFFSETS }), /field runs only/);
});

test("the fit keeps paired cycles only, types them by the first stop-line crossing, and sorts per class", () => {
  const runs = [fieldRun("A03-01", [
    cycle(K, "car", { stop_distance_m: 6 }),
    cycle(40 * K, "motorcycle", { stop_distance_m: 1.5 }),
    cycle(80 * K, "car", { status: "no_sustained_motion", stop_distance_m: 9, green_to_move_s: null, move_to_stop_s: null }),
    cycle(120 * K, "car", { stop_distance_m: 4 }),
    cycle(160 * K, "motorcycle", { stop_distance_m: null })]),
  fieldRun("A03-02", [cycle(K, "motorcycle", { stop_distance_m: 0.5 })])];
  const fit = fitSetbackSamples(runs, { siteOffsetM: A03_OFFSETS });
  assert.deepEqual(fit.by_type_m, { car: [4, 6], motorcycle: [0.5, 1.5] });
  assert.deepEqual(fit.n_by_type, { car: 2, motorcycle: 2 });
  assert.deepEqual(fit.cycles.map(row => [row.clip, row.green_start_ns, row.type, row.stop_distance_m]),
    [["A03-01", K, "car", 6], ["A03-01", 40 * K, "motorcycle", 1.5], ["A03-01", 120 * K, "car", 4], ["A03-02", K, "motorcycle", 0.5]]);
  assert.deepEqual(fit.pooled_types, []);
  assert.match(fit.basis, /paired/);
  // A tied first passage is not paired upstream, but a paired cycle must never have one.
  const tied = cycle(K, "car", { stop_distance_m: 2 });
  tied.crossings[1] = { ...tied.crossings[1], t_s: 1 };
  assert.throws(() => fitSetbackSamples([fieldRun("A03-01", [tied])], { siteOffsetM: A03_OFFSETS }), /tied first crossing/);
});

test("a stop distance clamped at 0 is counted as censored at the support floor, not as an observation", () => {
  const fit = fitSetbackSamples([fieldRun("A03-01", [cycle(K, "car", { stop_distance_m: 0 }), cycle(40 * K, "car", { stop_distance_m: 3 }),
    cycle(80 * K, "motorcycle", { stop_distance_m: 1 })])], { siteOffsetM: A03_OFFSETS });
  assert.deepEqual(fit.by_type_m.car, [0, 3]);
  assert.deepEqual(fit.n_censored_by_type, { car: 1, motorcycle: 0 });
  assert.equal(fit.cycles[0].censored, true);
  assert.equal(fit.cycles[1].censored, false);
  assert.match(fit.basis, /left-censored/);
});

test("a class with no samples takes the pooled sample (R15), recorded in basis", () => {
  const fit = fitSetbackSamples([fieldRun("A03-01", [cycle(K, "car", { stop_distance_m: 6 }), cycle(40 * K, "car", { stop_distance_m: 4 })])],
    { siteOffsetM: A03_OFFSETS });
  assert.deepEqual(fit.by_type_m, { car: [4, 6], motorcycle: [4, 6] });
  assert.deepEqual(fit.n_by_type, { car: 2, motorcycle: 0 });
  assert.deepEqual(fit.pooled_types, ["motorcycle"]);
  assert.match(fit.basis, /motorcycle: no paired cycle; uses the pooled sample \(R15\)/);
  assert.throws(() => fitSetbackSamples([fieldRun("A03-01", [])], { siteOffsetM: A03_OFFSETS }), /no paired cycle/);
});

test("S3 residuals subtract the class offset and stay signed (Task 13 ruling: only the total is clamped, in the core)", () => {
  const fit = fitSetbackSamples([fieldRun("A03-01", [cycle(K, "car", { stop_distance_m: 4.36 }), cycle(40 * K, "car", { stop_distance_m: 7.36 }),
    cycle(80 * K, "motorcycle", { stop_distance_m: 1 })])], { siteOffsetM: A03_OFFSETS });
  assert.deepEqual(fit.site_offset_m, A03_OFFSETS);
  assert.deepEqual(fit.residual_by_type_m.car.map(v => Math.round(v * 1e9) / 1e9), [-1, 2]);
  assert.deepEqual(fit.residual_by_type_m.motorcycle, [1]);
  assert.deepEqual(fit.n_residual_negative_by_type, { car: 1, motorcycle: 0 });
  assert.equal(fit.residual_signed_by_type_m, undefined, "one residual sample, signed");
  assert.match(fit.basis, /signed/);
  assert.throws(() => fitSetbackSamples([fieldRun("A03-01", [cycle(K, "car", { stop_distance_m: 1 })])], { siteOffsetM: {} }), /site offset for A03/);
});

test("the site offsets come from protocol.experiments.E2 S3 (field-probes.json box depth for A03 cars)", () => {
  const offsets = setbackSiteOffsets(loadLockedProtocol());
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8"));
  assert.deepEqual(offsets, { A02: { car: 0, motorcycle: 0 }, A03: { car: probes.a03_marking.image_check.A03.box_depth_m, motorcycle: 0 } });
});

test("the A03 fit reproduces the field-probe stop distances and the committed fixture byte for byte", t => {
  // Pre-flight F7: rerun on the Task 15 field runs (with start rows) and byte-equal. Wherever .junction-env exists it must
  // run, never skip; without it, it skips (final review I4, the 5a39239 rule).
  if (!hasEnv) return t.skip("no .junction-env in this checkout: the G15 field runs live there");
  assert.ok(hasFieldRuns, "the G15 field runs must be present for the F7 setback-fit rerun (.junction-env exists)");
  const protocol = loadLockedProtocol();
  assert.ok(lockedFieldRuns(protocol, A03).every(run => run.cycles.every(cycle => Array.isArray(cycle.starts))), "field runs predate Task 15");
  const fit = fitSetbackSamples(lockedFieldRuns(protocol, A03), { siteOffsetM: setbackSiteOffsets(protocol) });
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8")).a03_marking.distance_check.A03;
  assert.equal(fit.n_by_type.car, probes.car.n);
  assert.equal(fit.n_by_type.motorcycle, probes.motorcycle.n);
  assert.equal(quantile(fit.by_type_m.car, 0.5), probes.car.median_m);
  assert.equal(quantile(fit.by_type_m.motorcycle, 0.5), probes.motorcycle.median_m);
  assert.deepEqual(fit.n_censored_by_type, { car: 0, motorcycle: 0 });
  // The negative A03 car residuals survive into the S3 sample, and no S3 total at A03 goes below 0.
  assert.deepEqual(fit.n_residual_negative_by_type, { car: 2, motorcycle: 0 });
  assert.ok(fit.residual_by_type_m.car[0] < 0);
  const round = v => Math.round(v * 1e9) / 1e9;
  assert.deepEqual(fit.residual_by_type_m.car.map(v => round(v + fit.site_offset_m.A03.car)), fit.by_type_m.car.map(round));
  assert.ok(Math.min(...fit.residual_by_type_m.car) + fit.site_offset_m.A03.car > 0);
  const out = join(scratch(), "fit.json");
  const run = spawnSync(process.execPath, [CLI, "setback-fit", "--field", ".junction-env/results/g15/field", "--clips", A03.join(","), "--out", out],
    { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(written.schema, SETBACK_FIT_SCHEMA);
  assert.deepEqual(written.by_type_m, fit.by_type_m);
  assert.equal(readFileSync(out, "utf8"), readFileSync(FIT, "utf8"), "the CLI rewrites research/fixtures/g15/setback-fit.json byte for byte");
});

test("the setback-fit CLI refuses a development clip before reading any field run", () => {
  const dir = scratch();
  const out = join(dir, "fit.json");
  const run = spawnSync(process.execPath, [CLI, "setback-fit", "--field", join(dir, "missing"), "--clips", "A03-01,A02-01", "--out", out],
    { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /amit-A02-01 is development; fit not allowed/);
  assert.deepEqual(readdirSync(dir), []);
});
