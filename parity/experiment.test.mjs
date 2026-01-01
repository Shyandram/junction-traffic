import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import { METRICS } from "./amit-metrics.mjs";
import { createAmitSignalMotionAudit } from "../research/amit-signal-motion.mjs";
import { longitudinalBackend } from "../research/corridor-longitudinal.mjs";
import { traitFraction } from "../research/corridor-trait-draw.mjs";
import { CorridorWorld, loadCorridorScenario } from "../research/corridor-world.mjs";
import { AMIT_RUN_SCHEMA, lockedRunBytes, startOptions, validateAmitRun } from "./amit-run.mjs";
import {
  EXPERIMENTS_DIR, PARITY_SCHEMA, bindParity, chooseSetting, contrastTable, experimentReport, instantiateClosedLoop, jobSpecs,
  loadExperiment, mergeParityRows, parityPlan, planRuns, retentionVerdict, runExperiment, sumoVariantSpec, junctionVariantSpec,
  checkStartTranslation, experimentOutcomes, lockedFieldRuns, pairedStartCounts, reportMarkdown, startTranslation, startsSha256,
} from "./experiment.mjs";
import { ROOT, loadLedger } from "./ledger.mjs";
import { loadLockedProtocol, protocolSha256, requireDelta } from "./protocol.mjs";
import { createLcg, stratifiedResample } from "./stats.mjs";
import { validateG15Record } from "./records.mjs";

// Scratch directories of this file, removed after its tests (the tamper copy alone is tens of MB).
const scratchDirs = [];
const scratch = prefix => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
};
after(() => { for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true }); });


const protocol = loadLockedProtocol();
const CLI = join(ROOT, "parity/cli.mjs");
const AMIT = join(ROOT, ".junction-env/data/amit-si-4.3");
const hasAmit = existsSync(`${AMIT}/A03/A03-01_TRJ.csv`);
const addon = process.env.JUNCTION_NATIVE_CORE;
const PRIMARY = Object.keys(METRICS).filter(name => METRICS[name].primary);
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const by_type_m = { car: [0.5, 1.5], motorcycle: [0.2] };

const empty = dir => !existsSync(dir) || readdirSync(dir).length === 0;

/** An E1-shaped experiment with the given variants (the test-only builder of the brief). */
function expWith(variants) {
  const e1 = protocol.experiments.E1;
  return { id: "T", target: e1.target, reference: variants[0].name, development_clips: e1.development_clips,
    direction_check_clips: e1.direction_check_clips, inherits: { junction: null, sumo: null },
    variants: variants.map(v => ({ retainable: true, ...v })) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Gates (Review Focus 2 and 3).

test("the runner refuses without a verified lock", async () => {
  const dir = scratch("g15-exp-lock-");
  const tampered = join(dir, "protocol.json");
  writeFileSync(tampered, readFileSync(join(ROOT, "research/fixtures/g15/protocol.json"), "utf8").replace('"status": "locked"', '"status": "locked" '));
  const outDir = join(dir, "out");
  await assert.rejects(runExperiment({ id: "E1", protocolPath: tampered, outDir }), /not locked/);
  assert.ok(empty(outDir));
});

test("the runner refuses holdout clips", async () => {
  const outDir = join(scratch("g15-exp-holdout-"), "out");
  await assert.rejects(runExperiment({ id: "E1", clips: ["A04-01"], outDir }), /amit-A04-01 is holdout/);
  // The role gate runs on every clip before any file is hashed or written, even when a usable clip comes first.
  await assert.rejects(runExperiment({ id: "E1", clips: ["A02-01", "A06-01"], outDir }), /amit-A06-01 is holdout/);
  // A usable clip that the experiment does not preregister is refused too.
  await assert.rejects(runExperiment({ id: "E1", clips: ["A01"], outDir }), /not a preregistered E1 clip/);
  assert.ok(empty(outDir));
});

test("the runner refuses when a ledger file changed", { skip: !hasAmit && "AMIT data absent" }, async () => {
  // A temp ledger root: every A02-01 ledger file links to the real one except the trajectory, a copy with one byte edited.
  const tamperedRoot = scratch("g15-exp-ledger-");
  const dataset = loadLedger().datasets.find(d => d.id === "amit-A02-01");
  for (const file of dataset.files) {
    const target = join(tamperedRoot, file.path);
    mkdirSync(dirname(target), { recursive: true });
    if (file.path.endsWith("A02-01_TRJ.csv")) {
      const bytes = readFileSync(join(ROOT, file.path));
      bytes[bytes.length - 2] ^= 1;
      writeFileSync(target, bytes);
    } else symlinkSync(join(ROOT, file.path), target);
  }
  const outDir = join(tamperedRoot, "out");
  await assert.rejects(runExperiment({ id: "E1", clips: ["A02-01"], ledgerRoot: tamperedRoot, outDir }), /amit-A02-01.*A02-01_TRJ\.csv/);
  assert.ok(empty(outDir));
});

// ---------------------------------------------------------------------------------------------------------------------
// The manifest, the plan and the variant specs.

test("E1.json instantiates protocol.experiments.E1 and loadExperiment rejects any difference", () => {
  const e1 = loadExperiment("E1");
  assert.equal(e1.id, "E1");
  assert.equal(e1.reference, "I0");
  assert.equal(e1.target, "headway_w1_s");
  assert.deepEqual(e1.variants.map(v => `${v.engine}:${v.name}`),
    ["junction:I0", "junction:I0-B0", "junction:I1", "junction:I2", "junction:I3", "junction:I4", "sumo:default", "sumo:depart-max"]);
  assert.deepEqual(e1.variants.filter(v => v.seeded).map(v => v.name), ["default", "depart-max"]);
  assert.deepEqual(e1.variants.filter(v => v.retainable).map(v => v.name), ["I1", "I2", "I3"]);
  const source = JSON.parse(readFileSync(join(EXPERIMENTS_DIR, "E1.json"), "utf8"));
  const dir = scratch("g15-exp-file-");
  const write = (name, mutate) => {
    const copy = structuredClone(source);
    mutate(copy);
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(copy));
    return path;
  };
  const admission = write("admission.json", c => { c.variants.find(v => v.name === "I1").closed_loop.admission = "demand-speed-adaptive-v1"; });
  assert.throws(() => loadExperiment("E1", { path: admission }), /junction:I1 differs from protocol\.experiments\.E1/);
  const seeded = write("seeded.json", c => { c.variants.find(v => v.name === "I1").seeded = true; });
  assert.throws(() => loadExperiment("E1", { path: seeded }), /junction:I1 seeded/);
  const missing = write("missing.json", c => { c.variants = c.variants.filter(v => v.name !== "I3"); });
  assert.throws(() => loadExperiment("E1", { path: missing }), /junction:I3/);
  const extra = write("extra.json", c => { c.variants.push({ ...c.variants[2], name: "I9" }); });
  assert.throws(() => loadExperiment("E1", { path: extra }), /junction:I9/);
  const target = write("target.json", c => { c.target = "lead_mae_s"; });
  assert.throws(() => loadExperiment("E1", { path: target }), /target/);
});

test("seeding follows the trait-seed rule", () => {
  const runs = planRuns(expWith([{ name: "x", engine: "junction", closed_loop: { signal_stop_setback_m: { model: "empirical-quantile-v1", seed: 1, by_type_m } } },
    { name: "y", engine: "junction" }]), protocol, {});
  assert.deepEqual(runs.filter(r => r.variant === "x" && r.clip === "A02-01").map(r => r.seed), [42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
  assert.deepEqual(runs.filter(r => r.variant === "y" && r.clip === "A02-01").map(r => r.seed), [null]);
  assert.throws(() => planRuns(expWith([{ name: "s", engine: "sumo" }]), { ...protocol, seeds: { stochastic: [42] } }, {}), /seeds 42–51/);
  assert.throws(() => planRuns(expWith([{ name: "y", engine: "junction" }]), { ...protocol, seeds: { ...protocol.seeds, stochastic: [...SEEDS].reverse() } }, {}), /seeds 42–51/);
  // A start-response trait seed counts too; a null trait is unset.
  const start = planRuns(expWith([{ name: "r", engine: "junction", closed_loop: { queue_start_response: { mode: "lognormal-position-v1", seed: "$run_seed" } } },
    { name: "n", engine: "junction", closed_loop: { queue_start_response: null } }]), protocol, {});
  assert.equal(start.filter(r => r.variant === "r").length, 6 * 10);
  assert.equal(start.filter(r => r.variant === "n").length, 6);
});

test("the E1 plan is clip × variant × seed, 156 runs, with I3 on the upstream package and SUMO on line12", () => {
  const plan = planRuns(loadExperiment("E1"), protocol, {});
  assert.equal(plan.length, 6 * (6 * 1 + 2 * 10));
  assert.deepEqual([...new Set(plan.map(r => r.clip))], ["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"]);
  assert.deepEqual(plan.slice(0, 7).map(r => [r.clip, r.engine, r.variant, r.seed]), [
    ["A02-01", "junction", "I0", null], ["A02-01", "junction", "I0-B0", null], ["A02-01", "junction", "I1", null],
    ["A02-01", "junction", "I2", null], ["A02-01", "junction", "I3", null], ["A02-01", "junction", "I4", null],
    ["A02-01", "sumo", "default", 42]]);
  assert.deepEqual(plan.filter(r => r.clip === "A02-01" && r.variant === "depart-max").map(r => r.seed), SEEDS);
  assert.ok(plan.filter(r => r.variant === "I3").every(r => r.insertion === "upstream"));
  assert.ok(plan.filter(r => r.variant !== "I3").every(r => r.insertion === "line12"));
  // Packages are keyed by (clip, insertion) (pre-flight F13): every I3 job runs the clip's upstream package.
  const jobs = jobSpecs(plan, loadExperiment("E1"), protocol, { outDir: "/out", recordsDir: "/out/records" });
  assert.equal(jobs.length, plan.length);
  for (const job of jobs.filter(j => j.variant.name === "I3")) assert.equal(job.package, `/out/packages/${job.clip}-upstream/manifest.json`);
  for (const job of jobs.filter(j => j.engine === "sumo")) assert.equal(job.package, `/out/packages/${job.clip}-line12/manifest.json`);
  assert.equal(new Set(jobs.map(j => j.run_path)).size, jobs.length, "run files are unique per (clip, engine, variant, seed)");
  const sumo = jobs.find(j => j.engine === "sumo" && j.variant.name === "depart-max");
  assert.deepEqual(sumo.variant, { name: "depart-max", depart_speed: "max" });
  const i3 = jobs.find(j => j.variant.name === "I3");
  assert.deepEqual(i3.variant, { name: "I3", closed_loop: { following: "leader-braking-v1" } });
  assert.deepEqual(jobs.find(j => j.variant.name === "I0-B0").variant.closed_loop, { following: null });
});

// Task 13: E2 (spec §5.2) inherits the E1 outcome; its SUMO S2 is the fitted vTypeDistribution.
test("E2.json instantiates protocol.experiments.E2, and its plan and jobs build from the E1 outcome", () => {
  const e2 = loadExperiment("E2");
  const fit = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/setback-fit.json"), "utf8"));
  const e1 = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/e1-outcome.json"), "utf8"));
  const outcomes = experimentOutcomes(e2, protocol);
  assert.deepEqual(outcomes, { junction: e1.junction, sumo: e1.sumo });
  assert.deepEqual(experimentOutcomes(loadExperiment("E1"), protocol), {});
  assert.throws(() => planRuns(e2, protocol, {}), /needs outcomes\.junction/);
  // plan Task 14 Step 2: 6 × (1 + 1 + 10 + 10 + 30) with S3, 6 × (1 + 1 + 10 + 30) without.
  assert.equal(planRuns(e2, protocol, outcomes).length, 312);
  const withoutS3 = { ...e2, variants: e2.variants.filter(v => !(v.engine === "junction" && v.name === "S3")) };
  const plan = planRuns(withoutS3, protocol, outcomes);
  assert.equal(plan.length, 252);
  const jobs = jobSpecs(plan, withoutS3, protocol, { outDir: "/out", recordsDir: "/out/records", outcomes });
  const job = (engine, name) => jobs.find(j => j.engine === engine && j.variant.name === name);
  assert.deepEqual(job("junction", "S0").variant.closed_loop, { ...e1.junction.closed_loop, signal_stop_setback_m: 0 });
  assert.deepEqual(job("junction", "S2").variant.closed_loop.signal_stop_setback_m, { model: "empirical-quantile-v1", seed: "$run_seed", by_type_m: fit.by_type_m });
  assert.equal(instantiateClosedLoop(job("junction", "S2").variant.closed_loop, 45).signal_stop_setback_m.seed, 45);
  assert.deepEqual(job("sumo", "stopgap0").variant, { name: "stopgap0", depart_speed: "request", vtype: { all: { jmStoplineGap: 0 } } });
  assert.deepEqual(job("sumo", "default").variant, { name: "default", depart_speed: "request" });
  const members = values => values.map(value => ({ attrs: { jmStoplineGap: value }, probability: 1 }));
  assert.deepEqual(job("sumo", "S2").variant, { name: "S2", depart_speed: "request",
    vtype_distribution: { car: members(fit.by_type_m.car), motorcycle: members(fit.by_type_m.motorcycle) } });
  assert.equal(parityPlan(withoutS3, protocol, 42, outcomes).filter(r => r.variant === "S2" && r.engine === "junction").length, 6);
  // S3 (Task 13 ruling): the site's class offset is geometry in the variant spec, the drawn trait is the signed residual.
  const all = jobSpecs(planRuns(e2, protocol, outcomes), e2, protocol, { outDir: "/out", recordsDir: "/out/records", outcomes });
  assert.equal(all.length, 312);
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8"));
  const s3 = clip => all.find(j => j.clip === clip && j.engine === "junction" && j.variant.name === "S3").variant;
  for (const [clip, offset] of [["A02-01", { car: 0, motorcycle: 0 }], ["A03-02", { car: probes.a03_marking.image_check.A03.box_depth_m, motorcycle: 0 }]]) {
    assert.deepEqual(s3(clip), { name: "S3", closed_loop: { ...e1.junction.closed_loop,
      signal_stop_setback_m: { model: "empirical-quantile-v1", seed: "$run_seed", by_type_m: fit.residual_by_type_m }, signal_stop_offset_m: offset } });
  }
  assert.ok(s3("A03-01").closed_loop.signal_stop_setback_m.by_type_m.car.some(v => v < 0), "the signed residuals reach the core");
  assert.equal(all.filter(j => j.engine === "junction" && j.variant.name === "S3").length, 60);
});

test("S3 runs only where its preregistered condition holds, at a site its offsets name", () => {
  const e2 = loadExperiment("E2");
  const s3 = e2.variants.find(v => v.engine === "junction" && v.name === "S3");
  assert.equal(junctionVariantSpec(s3, { clip: "A03-01", protocol }).closed_loop.signal_stop_offset_m.car, 5.36);
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8"));
  const unsupported = { ...probes, a03_marking: { ...probes.a03_marking, offset_supported: false } };
  assert.throws(() => junctionVariantSpec(s3, { clip: "A03-01", protocol, probes: unsupported }), /junction:S3 is not_applicable/);
  assert.throws(() => junctionVariantSpec(s3, { clip: "A03-01", protocol: { ...protocol, inputs: { ...protocol.inputs, field_probes_sha256: "0".repeat(64) } } }),
    /field-probes.json differs from protocol.inputs.field_probes_sha256/);
  assert.throws(() => junctionVariantSpec({ ...s3, condition: "runs always" }, { clip: "A03-01", protocol }), /condition/);
  assert.throws(() => junctionVariantSpec(s3, { protocol }), /site_offset_m needs a clip/);
  assert.throws(() => junctionVariantSpec(s3, { clip: "A04-01", protocol }), /site_offset_m has no A04/);
  assert.throws(() => junctionVariantSpec({ ...s3, site_offset_m: { A03: { car: 1 } } }, { clip: "A03-01", protocol }), /site_offset_m/);
  assert.throws(() => junctionVariantSpec({ ...s3, closed_loop: { ...s3.closed_loop, signal_stop_offset_m: { car: 1 } } }, { clip: "A03-01", protocol }),
    /signal_stop_offset_m/);
});

test("an inherited outcome must be the upstream experiment's, under the locked protocol", () => {
  const dir = scratch("g15-outcome-");
  const e1 = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/e1-outcome.json"), "utf8"));
  const write = (name, doc) => { const path = join(dir, name); writeFileSync(path, JSON.stringify(doc)); return path; };
  const e2 = loadExperiment("E2");
  assert.throws(() => experimentOutcomes(e2, protocol, { path: write("a.json", { ...e1, protocol_sha256: "0".repeat(64) }) }), /protocol/);
  assert.throws(() => experimentOutcomes(e2, protocol, { path: write("b.json", { ...e1, experiment: "E3" }) }), /E1/);
  assert.throws(() => experimentOutcomes(e2, protocol, { path: write("c.json", { ...e1, schema: "x" }) }), /not a g15-experiment-outcome-v1 file/);
  assert.throws(() => experimentOutcomes(e2, protocol, { path: join(dir, "missing.json") }), /outcome/);
});

// Task 17: E3 (spec §5.3) inherits E1 = I2 and E2 = S0. The outcome files are pinned by sha256 in E3.json (protocol.json
// is not touched); the core's R2 is the confirmed-onset trigger of R14 as amended, instantiated per clip.
const readRepoJson = path => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const repoSha = path => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");
const OUTCOME_PATHS = { E1: "research/fixtures/g15/e1-outcome.json", E2: "research/fixtures/g15/e2-outcome.json" };
const projectedCells = cells => Object.fromEntries(Object.entries(cells).map(([key, cell]) => [key, { quantiles_s: cell.quantiles_s }]));

test("E3.json instantiates protocol.experiments.E3 and inherits I2 and S0 through pinned outcome files", () => {
  const e3 = loadExperiment("E3");
  const e1 = readRepoJson(OUTCOME_PATHS.E1);
  const e2 = readRepoJson(OUTCOME_PATHS.E2);
  assert.deepEqual(e3.inherits_from, ["E1", "E2"].map(experiment => ({ experiment, path: OUTCOME_PATHS[experiment], sha256: repoSha(OUTCOME_PATHS[experiment]) })));
  const outcomes = experimentOutcomes(e3, protocol);
  assert.deepEqual(outcomes, { junction: e2.junction, sumo: e2.sumo });
  assert.equal(e1.chosen, "I2");
  assert.equal(e2.chosen, "S0");
  assert.deepEqual(outcomes.junction.closed_loop, { ...e1.junction.closed_loop, signal_stop_setback_m: 0 });
  assert.equal(outcomes.junction.insertion, e1.junction.insertion);
  // 6 clips × (R0 1 + R1 + R2 10 + SUMO default 10 + SUMO R2 10); R1 is the preregistered A04 diagnostic (not inspected here).
  const r1Runs = e3.variants.find(v => v.engine === "junction" && v.name === "R1").seeded ? 10 : 1;
  const plan = planRuns(e3, protocol, outcomes);
  assert.equal(plan.length, 6 * (1 + r1Runs + 10 + 10 + 10));
  const jobs = jobSpecs(plan, e3, protocol, { outDir: "/out", recordsDir: "/out/records", outcomes });
  const job = (clip, engine, name) => jobs.find(j => j.clip === clip && j.engine === engine && j.variant.name === name && j.seed !== undefined).variant;
  const fit = readRepoJson("research/fixtures/g15/start-response-fit.json");
  const jitter = readRepoJson("research/fixtures/g15/standing-jitter.json");
  const probes = readRepoJson("research/fixtures/g15/field-probes.json");
  for (const clip of ["A02-01", "A03-02"]) {
    assert.deepEqual(job(clip, "junction", "R2").closed_loop, { ...e2.junction.closed_loop, queue_start_response: { mode: "lognormal-position-v1",
      seed: "$run_seed", distance_m: probes.visibility[clip].insertion_offset_m,
      trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: fit.step_s, jitter_m: jitter.sites[clip.slice(0, 3)].jitter_m },
      cells: projectedCells(fit.cells) } });
    assert.deepEqual(job(clip, "junction", "R0").closed_loop, { ...e2.junction.closed_loop, queue_start_response: null });
  }
  assert.equal(instantiateClosedLoop(job("A03-01", "junction", "R2").closed_loop, 44).queue_start_response.seed, 44);
  // SUMO R2: per class, startupDelay = the position-1 cell at u = (j + 0.5)/10, crossed with the inherited S0 setback
  // (stopgap0: jmStoplineGap 0 for every member), equal probability.
  const members = type => Array.from({ length: 10 }, (_, j) => {
    const table = fit.cells[`${type}:1`].quantiles_s;
    return { attrs: { startupDelay: table[Math.floor((j + 0.5) / 10 * table.length)] }, probability: 1 };
  });
  assert.deepEqual(job("A02-01", "sumo", "R2"), { name: "R2", depart_speed: "request", vtype: { all: { jmStoplineGap: 0 } },
    vtype_distribution: { car: members("car"), motorcycle: members("motorcycle") } });
  assert.deepEqual(job("A02-01", "sumo", "default"), { name: "default", depart_speed: "request", vtype: { all: { jmStoplineGap: 0 } } });
});

test("E3 refuses to plan when an inherited outcome is missing, changed or off the E1 → E2 chain", () => {
  const dir = scratch("g15-e3-outcome-");
  const e3 = loadExperiment("E3");
  const write = (name, doc) => { const path = join(dir, name); writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc, null, 2) + "\n"); return path; };
  const e1Text = readFileSync(join(ROOT, OUTCOME_PATHS.E1), "utf8");
  const e2Text = readFileSync(join(ROOT, OUTCOME_PATHS.E2), "utf8");
  assert.throws(() => experimentOutcomes(e3, protocol, { paths: { E2: join(dir, "missing.json") } }), /E3 needs the E2 outcome/);
  assert.throws(() => experimentOutcomes(e3, protocol, { paths: { E1: join(dir, "missing.json") } }), /E3 needs the E1 outcome/);
  assert.throws(() => experimentOutcomes(e3, protocol, { paths: { E2: write("e2-space.json", e2Text + " ") } }), /sha256/);
  assert.throws(() => experimentOutcomes(e3, protocol, { paths: { E1: write("e1-space.json", e1Text + " ") } }), /sha256/);
  assert.deepEqual(experimentOutcomes(e3, protocol, { paths: { E2: write("e2-copy.json", e2Text) } }), experimentOutcomes(e3, protocol));
  assert.throws(() => experimentOutcomes({ ...e3, inherits_from: undefined }, protocol), /pins/);
  // A pinned E2 outcome whose Junction base dropped E1's admission is off the chain.
  const e2 = JSON.parse(e2Text);
  const offChain = write("e2-off.json", { ...e2, junction: { ...e2.junction, closed_loop: { ...e2.junction.closed_loop, admission: "demand-speed-v1" } } });
  const pins = e3.inherits_from.map(pin => pin.experiment === "E2" ? { ...pin, sha256: createHash("sha256").update(readFileSync(offChain)).digest("hex") } : pin);
  assert.throws(() => experimentOutcomes({ ...e3, inherits_from: pins }, protocol, { paths: { E2: offChain } }), /does not carry the E1 outcome/);
  const wrongKind = write("e2-as-e1.json", e1Text);
  const pinsKind = e3.inherits_from.map(pin => pin.experiment === "E2" ? { ...pin, sha256: createHash("sha256").update(e1Text).digest("hex") } : pin);
  assert.throws(() => experimentOutcomes({ ...e3, inherits_from: pinsKind }, protocol, { paths: { E2: wrongKind } }), /outcome of E1, not E2/);
});

test("the R2 start response is translated only from its preregistered form, per clip", () => {
  const e3 = loadExperiment("E3");
  const r2 = e3.variants.find(v => v.engine === "junction" && v.name === "R2");
  const response = r2.closed_loop.queue_start_response;
  assert.deepEqual(response.trigger, { speed_mps: 0.15, hold_s: 0.2 });
  assert.throws(() => junctionVariantSpec(r2, { protocol }), /R2 start response needs a clip/);
  const withTrigger = trigger => ({ ...r2, closed_loop: { ...r2.closed_loop, queue_start_response: { ...response, trigger } } });
  assert.throws(() => junctionVariantSpec(withTrigger({ speed_mps: 0.2, hold_s: 0.2 }), { clip: "A03-01", protocol }), /preregistered trigger/);
  assert.throws(() => junctionVariantSpec(withTrigger({ rule: "confirmed-onset-v1" }), { clip: "A03-01", protocol }), /preregistered trigger/);
  assert.throws(() => junctionVariantSpec({ ...r2, closed_loop: { ...r2.closed_loop, queue_start_response: { ...response, distance_m: 30 } } }, { clip: "A03-01", protocol }),
    /lognormal-position-v1/);
  assert.throws(() => junctionVariantSpec(r2, { clip: "A04-01", protocol }), /A04/);
});

// Task 17 decision 4, on real packages: the E3 R2 job's settings run in the core, and its frames replayed through the model
// audit (parity/amit-run.mjs startOptions, model: true; the shared START_RULE_FUNCTIONS) give every start row its core
// queue position, leader and drawn delay, and every release tick = the audit's leader detection tick (green for a head)
// + the drawn delay ticks; the audit onset is that release tick. Runs on this process's backend (JS or native).
test("E3 R2 conforms on the A02-01 and A03-01 packages", { skip: !hasAmit && "AMIT data absent" }, t => {
  const out = scratch("g15-e3-conform-");
  const e3 = loadExperiment("E3");
  const outcomes = experimentOutcomes(e3, protocol);
  const jobs = jobSpecs(planRuns(e3, protocol, outcomes), e3, protocol, { outDir: "/out", recordsDir: "/out/records", outcomes });
  const channels = readRepoJson("research/fixtures/g15/channels.json");
  return Promise.all(["A02-01", "A03-01"].map(async clip => {
    const cli = spawnSync(process.execPath, [CLI, "package", "--clip", clip, "--out", out], { encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    const seed = 42;
    const closedLoop = instantiateClosedLoop(jobs.find(j => j.clip === clip && j.engine === "junction" && j.variant.name === "R2" && j.seed === seed).variant.closed_loop, seed);
    const scenario = await loadCorridorScenario(join(out, `${clip}-line12`, "manifest.json"));
    for (const [key, value] of Object.entries(closedLoop)) {
      if (value === null) delete scenario.manifest.closed_loop[key];
      else scenario.manifest.closed_loop[key] = structuredClone(value);
    }
    scenario.manifest.closed_loop.behaviour_legacy = "pre-g27"; // R20: G15 v1 is pinned in code (P1b-T2c)
    const stepNs = scenario.manifest.step_ns;
    assert.equal(stepNs, Math.round(closedLoop.queue_start_response.trigger.interval_s * 1e9), "the package step is the trigger interval");
    const audit = createAmitSignalMotionAudit(scenario.manifest.closed_loop.study.monitoring, scenario.signalIntervals, stepNs,
      { start: startOptions({ count: channels[clip.slice(0, 3)].count }, clip, { model: true }) });
    const world = new CorridorWorld({ useEnvLegacy: false });
    let frame = world.reset(scenario);
    audit.observe(frame);
    const events = [];
    do { frame = world.step(); audit.observe(frame.observation); events.push(...frame.events); } while (!frame.done);
    const rows = audit.result([]).starts;
    const positions = events.filter(e => e.type === "queue_start_position");
    const releases = events.filter(e => e.type === "queue_start_release");
    assert.ok(rows.length >= 15, `${clip}: ${rows.length} start rows`);
    assert.equal(positions.length, rows.length, `${clip}: one held start per audit start row`);
    const cells = closedLoop.queue_start_response.cells;
    const dt = stepNs / 1e9;
    for (const row of rows) {
      const green = row.green_start_ns / stepNs;
      const label = `${clip} ${row.agent_id} @${green}`;
      const position = positions.find(e => e.agent_id === row.agent_id && e.green_tick === green);
      assert.ok(position, `${label}: held`);
      assert.deepEqual([position.position, position.leader_id], [row.position, row.leader_id], `${label}: chain`);
      const table = cells[`${row.type}:${row.position_group}`].quantiles_s;
      const delay = Math.ceil(table[Math.floor(traitFraction(seed, row.agent_id, "queue_start", { legacy: true }) * table.length)] / dt);
      assert.equal(position.delay_ticks, delay, `${label}: drawn delay`);
      const base = row.position === 1 ? green : green + Math.round(row.leader_trigger_s / dt);
      const release = releases.find(e => e.agent_id === row.agent_id && e.ready_tick >= green);
      assert.equal(release.ready_tick, base + delay, `${label}: release = ${row.position === 1 ? "green" : "leader detection"} + delay`);
      assert.equal(green + Math.round(row.onset_s / dt), release.ready_tick, `${label}: audit onset`);
    }
    t.diagnostic(`${clip}: ${rows.length} starts (${rows.filter(r => r.position > 1).length} followers) conform on ${longitudinalBackend}`);
  }));
});

test("variant specs fail closed on fields no runner consumes", () => {
  // An incomplete preregistered rule form is refused (a resolved one is translated: see the E2 test).
  assert.throws(() => sumoVariantSpec({ name: "S2", engine: "sumo", vtype_distribution: { rule: "setback-members-v1" } }), /vtype_distribution/);
  assert.throws(() => sumoVariantSpec({ name: "S2", engine: "sumo", vtype_distribution: { rule: "other-v1", by_type_m, attr: "jmStoplineGap", probability: "equal" } }), /vtype_distribution/);
  assert.throws(() => sumoVariantSpec({ name: "x", engine: "sumo", closed_loop: {} }), /closed_loop/);
  assert.throws(() => sumoVariantSpec({ name: "x", engine: "sumo", insertion: "upstream" }), /upstream/);
  assert.throws(() => junctionVariantSpec({ name: "S3", engine: "junction", site_offset_m: {} }), /site_offset_m/);
  assert.throws(() => junctionVariantSpec({ name: "x", engine: "junction", depart_speed: "max" }), /depart_speed/);
  assert.throws(() => junctionVariantSpec({ name: "x", engine: "junction", closed_loop: { signal_stop_setback_m: { $from: "a.json", pointer: "/x" } } }), /unresolved/);
  const startup = loadExperiment("E3").variants.find(v => v.engine === "sumo" && v.name === "R2").vtype_distribution;
  for (const patch of [{ members_per_class: 5 }, { position_group: "2-4" }, { attr: "jmStoplineGap" }, { u: "j / 10" }, { probability: "fitted" },
    { crossed_with: "nothing" }, { extra: 1 }]) {
    assert.throws(() => sumoVariantSpec({ name: "R2", engine: "sumo", vtype_distribution: { ...startup, ...patch } }), /vtype_distribution/);
  }
  assert.deepEqual(sumoVariantSpec({ name: "stopgap0", engine: "sumo", vtype: { all: { jmStoplineGap: 0 } }, basis: "b", role: "r", retainable: false, seeded: true }),
    { name: "stopgap0", vtype: { all: { jmStoplineGap: 0 } } });
});

test("a seeded run overrides every trait seed with the run seed", () => {
  const closedLoop = { following: "leader-braking-v1", signal_stop_setback_m: { model: "empirical-quantile-v1", seed: 1, by_type_m },
    queue_start_response: { mode: "lognormal-position-v1", seed: "$run_seed", cells: [] } };
  const run = instantiateClosedLoop(closedLoop, 47);
  assert.equal(run.signal_stop_setback_m.seed, 47);
  assert.equal(run.queue_start_response.seed, 47);
  assert.equal(closedLoop.signal_stop_setback_m.seed, 1, "the manifest is not mutated");
  assert.throws(() => instantiateClosedLoop(closedLoop, null), /\$run_seed|seed/);
  assert.deepEqual(instantiateClosedLoop({ following: "leader-braking-v1" }, null), { following: "leader-braking-v1" });
});

// ---------------------------------------------------------------------------------------------------------------------
// Retention (R9) and the branch (F11).

/** Contrast rows for retentionVerdict: target [U at A02 point, U], other primaries at U = δ or δ + 0.01, A03 point. */
function rows({ target = [-0.3, -0.1], othersU = "≤δ", a03 = -0.05, collisions = 0, retainable = true, targetBlocks = 6,
  parityEqual = true, targetNull = 0 } = {}) {
  const name = protocol.experiments.E1.target;
  const clips = protocol.experiments.E1.development_clips;
  const row = (metric, point, upper, blocks = 6, nullDraws = 0) => ({ metric, primary: METRICS[metric].primary, point,
    interval: [point === null ? null : point - 0.1, upper], delta: METRICS[metric].primary ? requireDelta(protocol, "amit", metric) : null,
    null_draws: nullDraws, draws: 10000, blocks_by_clip: Object.fromEntries(clips.map(c => [c, blocks])),
    usable_by_clip: Object.fromEntries(clips.map(c => [c, blocks])) });
  const others = PRIMARY.filter(m => m !== name).map(m => {
    const delta = requireDelta(protocol, "amit", m);
    return row(m, 0, othersU === "≤δ" ? delta : delta + 0.01);
  });
  return {
    target: name,
    devRows: [row(name, target[0], target[1], targetBlocks, targetNull), ...others],
    checkRows: [row(name, a03, a03 + 0.1)],
    collisions, parityEqual, retainable,
  };
}

test("retention verdicts follow R9", () => {
  assert.equal(retentionVerdict(rows({ target: [-0.3, -0.1], othersU: "≤δ", a03: -0.05 })).verdict, "retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, 0.1] })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, -0.1], a03: 0.02 })).verdict, "single_site_effect");
  assert.equal(retentionVerdict(rows({ target: [-0.3, -0.1], othersU: "δ+0.01" })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, -0.1], collisions: 1 })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, -0.1], retainable: false })).verdict, "diagnostic");
  assert.equal(retentionVerdict(rows({ targetBlocks: 1 })).verdict, "insufficient_data");
});

test("retention boundaries and fail-closed inputs", () => {
  // U = δ passes (U ≤ δ); target U = 0 fails (U < 0); an A03 point of 0 is not the same sign as an improvement.
  assert.equal(retentionVerdict(rows({ othersU: "≤δ" })).verdict, "retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, 0] })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ a03: 0 })).verdict, "single_site_effect");
  assert.equal(retentionVerdict(rows({ a03: null })).verdict, "single_site_effect");
  // More than 5% null draws is insufficient; exactly 5% is not (assumed limit, protocol.retention_rule).
  assert.equal(retentionVerdict(rows({ targetNull: 501 })).verdict, "insufficient_data");
  assert.equal(retentionVerdict(rows({ targetNull: 500 })).verdict, "retained");
  // Parity not equal or not run, unknown collisions, a null U or a missing primary row: never retained.
  assert.equal(retentionVerdict(rows({ parityEqual: false })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ parityEqual: null })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ collisions: null })).verdict, "not_retained");
  assert.equal(retentionVerdict(rows({ target: [-0.3, null] })).verdict, "not_retained");
  const r = rows();
  assert.equal(retentionVerdict({ ...r, devRows: r.devRows.filter(row => row.metric !== "travel_time_mae_s") }).verdict, "not_retained");
  const pending = rows();
  pending.devRows.find(row => row.metric === "lead_mae_s").delta = null;
  assert.equal(retentionVerdict(pending).verdict, "not_retained");
  // Diagnostic takes precedence over insufficient data; the reasons say why.
  const diag = retentionVerdict(rows({ retainable: false, targetBlocks: 1 }));
  assert.equal(diag.verdict, "diagnostic");
  assert.ok(diag.reasons.length > 0);
  assert.match(retentionVerdict(rows({ othersU: "δ+0.01" })).reasons.join(), /U .* > δ/);
});

test("insufficient data is the target's field-side usable units, ahead of every other failure (M-1)", () => {
  // One usable unit in a development clip is insufficient even when everything else also fails ...
  const thin = rows({ target: [-0.3, 0.2], othersU: "δ+0.01", collisions: 3, parityEqual: false, targetBlocks: 1 });
  assert.equal(retentionVerdict(thin).verdict, "insufficient_data");
  // ... two are enough, and the same failures then read not_retained.
  assert.equal(retentionVerdict(rows({ target: [-0.3, 0.2], othersU: "δ+0.01", collisions: 3, parityEqual: false, targetBlocks: 2 })).verdict, "not_retained");
  // The count is usable_by_clip, not blocks_by_clip.
  const r = rows({ target: [-0.3, 0.2] });
  const t = r.devRows.find(row => row.metric === r.target);
  t.usable_by_clip = { ...t.usable_by_clip, "A02-02": 1 };
  assert.equal(retentionVerdict(r).verdict, "insufficient_data");
  t.usable_by_clip = { ...t.usable_by_clip, "A02-02": 6 };
  t.blocks_by_clip = { ...t.blocks_by_clip, "A02-02": 1 };
  assert.equal(retentionVerdict(r).verdict, "not_retained");
});

test("a non-target primary metric with more than 5% null draws refuses retention (M12)", () => {
  const r = rows();
  const other = r.devRows.find(row => row.metric === "exit_flow_wape_car");
  other.null_draws = 501;
  const verdict = retentionVerdict(r);
  assert.equal(verdict.verdict, "not_retained");
  assert.match(verdict.reasons.join(), /exit_flow_wape_car: 501 null draws/);
  other.null_draws = 500;
  assert.equal(retentionVerdict(r).verdict, "retained");
});

test("chooseSetting falls back when nothing is retained", () => {
  assert.equal(chooseSetting({ I1: { verdict: "not_retained", point: -0.1 } }, ["I1", "I2", "I3"], "I0"), "I0");
  assert.equal(chooseSetting({}, ["I1", "I2", "I3"], "I0"), "I0");
});

test("chooseSetting picks the retained candidate with the lowest A02 point, ties to the earlier name", () => {
  const verdicts = { I1: { verdict: "retained", point: -0.2 }, I2: { verdict: "retained", point: -0.3 }, I3: { verdict: "single_site_effect", point: -0.9 } };
  assert.equal(chooseSetting(verdicts, ["I1", "I2", "I3"], "I0"), "I2");
  assert.equal(chooseSetting({ I1: { verdict: "retained", point: -0.3 }, I2: { verdict: "retained", point: -0.3 } }, ["I2", "I1"], "I0"), "I2");
  // Bare verdict strings are refused (pre-flight F11); a retained row needs a finite point.
  assert.throws(() => chooseSetting({ I1: "retained" }, ["I1"], "I0"), /F11/);
  assert.throws(() => chooseSetting({ I1: { verdict: "retained", point: null } }, ["I1"], "I0"), /point/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Contrasts: pooled over clips, each metric on its protocol unit (exit flow by cycle-aligned super-blocks, Q7).

const K = 1_000_000_000;
const motion = { status: "paired", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null };
const cycleAt = (key, { queued = true, first_s = 2, times = [2, 4] } = {}) => ({ green_start_ns: key, green_end_ns: key + 30 * K,
  coverage: "complete", queued, first_s, crossings: times.map((t_s, i) => ({ agent_id: `v${key}-${i}`, type: "car", t_s, channel: 0 })),
  entry_crossings: [], motion });

function syntheticRun({ engine, clip, variant = null, cars, cycles, exit = engine === "field" ? 11 : 12 }) {
  const run = {
    schema: AMIT_RUN_SCHEMA, engine, clip, site: clip.slice(0, 3), data_role: clip.startsWith("A02") ? "development" : "calibration",
    variant, seed: null, step_ns: 100_100_100, duration_ticks: 9000, channels: { count: 1 }, cycles,
    exit_windows: cars.map((car, i) => ({ start_s: 120 * i, car, motorcycle: 0 })), partial_window: null,
    trips: [{ agent_id: "t", type: "car", entry_s: 1, exit_s: exit }],
    admissions: [], pending_at_end: 0, collisions: 0, safety_brakes: engine === "field" ? null : 0,
    frames_sha256: engine === "field" ? null : "c".repeat(64),
  };
  assert.deepEqual(validateAmitRun(run), []);
  return run;
}

// A02-01: six windows (two A02 super-blocks of 3 windows), cycles 1 (queued) and 2 (not queued).
// A03-01: two windows (two A03 super-blocks of 1 window), two unqueued cycles.
const a02Cycles = (first) => [cycleAt(1 * K, { first_s: first }), cycleAt(200 * K, { queued: false })];
const a03Cycles = () => [cycleAt(1 * K, { queued: false }), cycleAt(130 * K, { queued: false })];
const fields = [
  syntheticRun({ engine: "field", clip: "A02-01", cars: [10, 10, 10, 10, 10, 10], cycles: a02Cycles(2) }),
  syntheticRun({ engine: "field", clip: "A03-01", cars: [5, 5], cycles: a03Cycles() }),
];
const candidate = [
  syntheticRun({ engine: "junction", clip: "A02-01", variant: "C", cars: [12, 10, 10, 10, 10, 10], cycles: a02Cycles(3), exit: 13 }),
  syntheticRun({ engine: "junction", clip: "A03-01", variant: "C", cars: [5, 9], cycles: a03Cycles(), exit: 13 }),
];
const reference = [
  syntheticRun({ engine: "junction", clip: "A02-01", variant: "R", cars: [10, 10, 10, 10, 10, 10], cycles: a02Cycles(2) }),
  syntheticRun({ engine: "junction", clip: "A03-01", variant: "R", cars: [5, 5], cycles: a03Cycles() }),
];

test("contrasts pool clips at the block level and resample exit flow by cycle-aligned super-blocks", () => {
  const table = contrastTable({ fieldRuns: fields, candidate, reference, protocol, experiment: "E1" });
  assert.deepEqual(table.map(row => row.metric), Object.keys(protocol.experiments.E1.contrast_resampling.units));
  const exit = table.find(row => row.metric === "exit_flow_wape_car");
  // Pooled WAPE (2 + 4) / (60 + 10) against 0 for the reference; the mean of per-clip WAPEs would be (2/60 + 4/10) / 2.
  assert.ok(Math.abs(exit.point - 6 / 70) < 1e-12);
  assert.equal(exit.unit, "cycle_super_block");
  // A02 super-blocks hold 3 windows (360 s), A03 super-blocks 1 (120 s); window resampling would give 6 and 2.
  assert.deepEqual(exit.blocks_by_clip, { "A02-01": 2, "A03-01": 2 });
  assert.equal(exit.delta, requireDelta(protocol, "amit", "exit_flow_wape_car"));
  assert.equal(exit.draws, protocol.seeds.draws);
  const travel = table.find(row => row.metric === "travel_time_mae_s");
  assert.equal(travel.point, 1);
  assert.deepEqual(travel.blocks_by_clip, { "A02-01": 1, "A03-01": 1 });
});

test("null draws are counted and an undefined metric never becomes NaN", () => {
  const table = contrastTable({ fieldRuns: fields, candidate, reference, protocol, experiment: "E1" });
  const lead = table.find(row => row.metric === "lead_mae_s");
  assert.equal(lead.point, 1);
  // A draw is null when the A02-01 stratum draws the unqueued cycle twice: replay the same LCG resample independently.
  const strata = new Map([["A02-01", [0, 1]], ["A03-01", [0, 1]]]);
  const rng = createLcg(protocol.seeds.bootstrap);
  let expected = 0;
  for (let d = 0; d < protocol.seeds.draws; d += 1) {
    if (!stratifiedResample(strata, rng).some(([clip, index]) => clip === "A02-01" && index === 0)) expected += 1;
  }
  assert.ok(expected > 0);
  assert.equal(lead.null_draws, expected);
  assert.deepEqual(lead.usable_by_clip, { "A02-01": 1, "A03-01": 0 });
  for (const row of table) {
    for (const value of [row.point, ...row.interval]) assert.ok(value === null || Number.isFinite(value), `${row.metric} ${value}`);
  }
});

// A target without a δ has no fieldStatistic: its usable units are the blocks with a finite field observation (Task 14
// ruling, amends M-1). E2's stop_distance_w1_m and E3's green_to_move_w1_s.
// The two targets get different null patterns, so a count that reads the wrong field gets a different answer. Since Task 15
// E3 reads the paired start rows (one head per cycle here); the first-vehicle motion.green_to_move_s is null throughout,
// so a count that still read it would find no usable unit.
const headStart = onset => ({ agent_id: "head", type: "car", position: 1, position_group: "1", channel: 0, front_to_stop_m: 0.5,
  onset_s: onset, detection_s: onset === null ? null : onset + 0.4, leader_id: null, leader_start: null, leader_trigger_s: null,
  status: onset === null ? "no_sustained_motion" : "paired" });
const motionAt = (key, stop, green) => ({ ...cycleAt(key), motion: { status: stop === null ? "not_paired" : "paired",
  stop_distance_m: stop, green_to_move_s: null, move_to_stop_s: null }, starts: [headStart(green)] });
const motionRuns = (engine, variant, stops, greens = stops) => [syntheticRun({ engine, clip: "A02-01", variant, cars: [10, 10, 10, 10, 10, 10],
  cycles: stops.map((stop, i) => motionAt((1 + 200 * i) * K, stop, greens[i])) })];
// `values` go to the target's field; `other` to the other motion field.
const FIELD_OF = { stop_distance_w1_m: "stop", green_to_move_w1_s: "green" };
const motionVerdict = (experiment, target, values, other) => {
  const [stops, greens] = FIELD_OF[target] === "stop" ? [values, other] : [other, values];
  const devRows = contrastTable({ fieldRuns: motionRuns("field", null, stops, greens), candidate: motionRuns("junction", "C", [0.5, 0.5, 0.5]),
    reference: motionRuns("junction", "R", [3, 3, 3]), protocol, experiment });
  return { row: devRows.find(row => row.metric === target),
    verdict: retentionVerdict({ target, devRows, checkRows: [], collisions: 0, parityEqual: true, retainable: true }) };
};

test("a target without a field statistic counts the blocks with a finite field observation (Task 14 ruling)", () => {
  for (const [experiment, target] of [["E2", "stop_distance_w1_m"], ["E3", "green_to_move_w1_s"]]) {
    assert.equal(METRICS[target].delta, null);
    const { row, verdict } = motionVerdict(experiment, target, [1, 2, null], [null, null, 4]);
    assert.deepEqual(row.usable_by_clip, { "A02-01": 2 }, target);
    assert.deepEqual(row.blocks_by_clip, { "A02-01": 3 }, target);
    assert.notEqual(verdict.verdict, "insufficient_data", `${target}: ${verdict.reasons.join("; ")}`);
  }
});

test("a target without a field statistic is insufficient below 2 blocks with a finite field observation (Task 14 ruling)", () => {
  for (const [experiment, target] of [["E2", "stop_distance_w1_m"], ["E3", "green_to_move_w1_s"]]) {
    const { row, verdict } = motionVerdict(experiment, target, [1, null, null], [4, 5, 6]);
    assert.deepEqual(row.usable_by_clip, { "A02-01": 1 }, target);
    assert.equal(verdict.verdict, "insufficient_data", target);
    assert.match(verdict.reasons.join("; "), new RegExp(`${target}: A02-01 has 1 usable cycle unit`));
  }
});

test("usable units are counted on the field side; model-side gaps show up as null draws (M-1)", () => {
  // Both A02-01 field cycles are queued; the candidate has no first crossing in the second one.
  const queuedField = [syntheticRun({ engine: "field", clip: "A02-01", cars: [10, 10, 10, 10, 10, 10], cycles: [cycleAt(1 * K), cycleAt(200 * K)] })];
  const gap = [syntheticRun({ engine: "junction", clip: "A02-01", variant: "C", cars: [10, 10, 10, 10, 10, 10],
    cycles: [cycleAt(1 * K), cycleAt(200 * K, { first_s: null, times: [] })] })];
  const full = [syntheticRun({ engine: "junction", clip: "A02-01", variant: "R", cars: [10, 10, 10, 10, 10, 10], cycles: [cycleAt(1 * K), cycleAt(200 * K)] })];
  const lead = contrastTable({ fieldRuns: queuedField, candidate: gap, reference: full, protocol, experiment: "E1" })
    .find(row => row.metric === "lead_mae_s");
  assert.deepEqual(lead.usable_by_clip, { "A02-01": 2 });
  assert.ok(lead.null_draws > 0, "a draw of only the gap cycle is null");
});

test("contrasts resample by clip strata only (M15)", () => {
  const strata = structuredClone(protocol);
  strata.experiments.E1.contrast_resampling.strata = "cycle";
  assert.throws(() => contrastTable({ fieldRuns: fields, candidate, reference, protocol: strata, experiment: "E1" }), /strata/);
});

test("pooled seeds must be the same set on every clip (M17)", () => {
  const mixed = [candidate[0], { ...candidate[1], seed: 43 }];
  assert.throws(() => contrastTable({ fieldRuns: fields, candidate: mixed, reference, protocol, experiment: "E1" }), /seeds differ/);
});

test("contrasts refuse mismatched inputs", () => {
  assert.throws(() => contrastTable({ fieldRuns: fields, candidate: candidate.slice(0, 1), reference, protocol, experiment: "E1" }), /A03-01/);
  assert.throws(() => contrastTable({ fieldRuns: fields, candidate: [...candidate, candidate[0]], reference, protocol, experiment: "E1" }), /duplicate/);
  assert.throws(() => contrastTable({ fieldRuns: [fields[0], { ...fields[1], engine: "junction" }], candidate, reference, protocol, experiment: "E1" }), /field/);
  assert.throws(() => contrastTable({ fieldRuns: fields, candidate, reference, protocol, experiment: "E9" }), /E9/);
});

test("the report gives every group one verdict and branches with chooseSetting", () => {
  const experiment = expWith([{ name: "R", engine: "junction", retainable: false }, { name: "C", engine: "junction" },
    { name: "D", engine: "junction", retainable: false }]);
  experiment.id = "E1";
  experiment.branch = { candidates: ["C"], fallback: "R" };
  experiment.development_clips = ["A02-01"];
  experiment.direction_check_clips = ["A03-01"];
  const runs = [...candidate, ...reference, ...reference.map(run => ({ ...run, variant: "D" }))];
  const report = experimentReport({ protocol, experiment, fieldRuns: fields, runs, parity: null });
  assert.deepEqual(report.groups.map(g => [g.name, g.verdict]), [["R", "diagnostic"], ["C", "not_retained"], ["D", "diagnostic"]]);
  // The candidate's parity was never checked, so it cannot be retained; the fallback is chosen.
  assert.match(report.groups[1].reasons.join(), /parity/);
  assert.equal(report.chosen, "R");
  assert.ok(report.groups[1].dev.every(row => typeof row.metric === "string"));
  // No lognormal-position-v1 group: the report keeps the keys it had before Task 17.
  assert.equal("start_translation" in report || "start_releases" in report, false);
});

test("the E3 report prints the R2 trigger translation per clip and the start releases per group and clip (Task 17 fix round 1)", () => {
  const e3 = loadExperiment("E3");
  const outcomes = experimentOutcomes(e3, protocol);
  const clips = ["A02-01", "A03-01"];
  const jitter = readRepoJson("research/fixtures/g15/standing-jitter.json").sites;
  const probes = readRepoJson("research/fixtures/g15/field-probes.json").visibility;
  const stepS = readRepoJson("research/fixtures/g15/start-response-fit.json").step_s;
  const amendment = "R14 as amended, Tasks 15+16 fix round 1, decided before any E3 result";
  // The translation is what the runs execute: the job specs' settings, against the fixtures read here.
  const translation = startTranslation({ ...e3, clips }, protocol, outcomes);
  const jobs = jobSpecs(planRuns({ ...e3, clips }, protocol, outcomes), { ...e3, clips }, protocol, { outDir: "/out", recordsDir: "/out/records", outcomes });
  assert.deepEqual(translation.locked_trigger, { speed_mps: 0.15, hold_s: 0.2 });
  assert.equal(translation.amendment, amendment);
  assert.deepEqual(translation.rows.map(row => [row.group, row.clip, row.site, row.jitter_m, row.distance_m]),
    clips.map(clip => ["R2", clip, clip.slice(0, 3), jitter[clip.slice(0, 3)].jitter_m, probes[clip].insertion_offset_m]));
  for (const row of translation.rows) {
    const job = jobs.find(j => j.clip === row.clip && j.engine === "junction" && j.variant.name === row.group);
    const { trigger, distance_m } = job.variant.closed_loop.queue_start_response;
    assert.deepEqual({ ...row.trigger, jitter_m: row.jitter_m }, trigger, `${row.clip}: the job's trigger`);
    assert.equal(row.distance_m, distance_m);
    assert.deepEqual(row.trigger, { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: stepS });
  }
  // The report of a group carrying R2's start response prints both, and the start releases of its runs by clip.
  const r2 = e3.variants.find(v => v.engine === "junction" && v.name === "R2");
  const experiment = expWith([{ name: "R", engine: "junction", retainable: false }, { name: "C", engine: "junction", closed_loop: structuredClone(r2.closed_loop) }]);
  Object.assign(experiment, { id: "E1", branch: { candidates: ["C"], fallback: "R" }, development_clips: ["A02-01"], direction_check_clips: ["A03-01"], clips });
  const releases = { "A02-01": { green: 3, leader_detection: 7, leader_lost: 2 }, "A03-01": { green: 1, leader_detection: 4, leader_lost: 0 } };
  const runs = [...candidate.map(run => ({ ...run, start_releases: releases[run.clip] })), ...reference];
  const report = experimentReport({ protocol, experiment, fieldRuns: fields, runs, parity: null, outcomes: {} });
  const none = { green: null, leader_detection: null, leader_lost: null };
  assert.deepEqual(report.start_releases, [{ group: "R", clip: "A02-01", runs: 1, ...none }, { group: "R", clip: "A03-01", runs: 1, ...none },
    { group: "C", clip: "A02-01", runs: 1, ...releases["A02-01"] }, { group: "C", clip: "A03-01", runs: 1, ...releases["A03-01"] }]);
  const md = reportMarkdown(report, { protocolSha256: protocolSha256(), runCount: runs.length, clips });
  assert.ok(md.includes('{"speed_mps":0.15,"hold_s":0.2}'), "the locked R2 trigger");
  assert.ok(md.includes(amendment), "the amendment reference");
  for (const clip of clips) {
    const site = clip.slice(0, 3);
    assert.ok(md.includes(`| C | ${clip} | ${site} | ${jitter[site].jitter_m} | ${probes[clip].insertion_offset_m} | confirmed-onset-v1 | 0.02 | 3 | ${stepS} |`), `${clip} translation row`);
    const r = releases[clip];
    assert.ok(md.includes(`| C | ${clip} | 1 | ${r.green} | ${r.leader_detection} | ${r.leader_lost} |`), `${clip} release row`);
  }
  assert.ok(md.includes("| R | A02-01 | 1 | — | — | — |"), "a group without the mode prints no counts");
});

// Task 18 (N3): the E3 target is computed on the field–model paired starts, so the report gives their count per group and
// clip beside the field's confirmed-onset count, over the same complete field cycles and seeds.
const startRow = (agent_id, onset) => ({ ...headStart(onset), agent_id });
const startsCycle = (key, starts, coverage = "complete") => ({ ...cycleAt(key), coverage, starts });
test("paired starts are counted per group and clip over the target's cycles and seeds (Task 18, N3)", () => {
  const field = syntheticRun({ engine: "field", clip: "A02-01", cars: [10, 10, 10, 10, 10, 10], cycles: [
    startsCycle(1 * K, [startRow("a", 1), startRow("b", 2), startRow("c", null)]), startsCycle(200 * K, [startRow("d", 1)], "partial")] });
  const model = (variant, seed, first, second) => ({ ...syntheticRun({ engine: "junction", clip: "A02-01", variant, cars: [10, 10, 10, 10, 10, 10],
    cycles: [startsCycle(1 * K, first), startsCycle(200 * K, second)] }), seed });
  const runs = [model("C", 42, [startRow("a", 1.2), startRow("c", 3), startRow("e", 1)], [startRow("d", 1)]),
    model("C", 43, [startRow("a", 1.1), startRow("b", 2.5)], []), model("R", 42, [startRow("b", null)], [])];
  const experiment = { ...expWith([{ name: "R", engine: "junction" }, { name: "C", engine: "junction" }]), clips: ["A02-01"] };
  // c has no field onset, e no field row, d sits in a partial cycle; b's R onset is unconfirmed.
  assert.deepEqual(pairedStartCounts({ fieldRuns: [field], runs, experiment }), [
    { group: "R", engine: "junction", clip: "A02-01", field_onsets: 2, runs: 1, paired: 0, paired_per_run: [0, 0] },
    { group: "C", engine: "junction", clip: "A02-01", field_onsets: 2, runs: 2, paired: 3, paired_per_run: [1, 2] }]);
  const md = reportMarkdown({ experiment: "E3", target: "green_to_move_w1_s", chosen: "R", groups: [],
    paired_starts: pairedStartCounts({ fieldRuns: [field], runs, experiment }) }, { protocolSha256: protocolSha256(), runCount: 3, clips: ["A02-01"] });
  assert.ok(md.includes("| C | junction | A02-01 | 2 | 2 | 3 | 1–2 |"), md);
});

test("the printed start translation must equal every stored record's start response (Task 18 carry)", () => {
  const trigger = { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: 0.1001001 };
  const translation = { locked_trigger: { speed_mps: 0.15, hold_s: 0.2 }, amendment: "x",
    rows: [{ group: "R2", clip: "A02-01", site: "A02", jitter_m: 0.279, distance_m: 54, trigger }] };
  const record = (response, clip = "A02-01") => ({ g15: { clip, engine: "junction", variant: "R2", seed: 42 },
    parameters: { variant: { name: "R2", closed_loop: { queue_start_response: response } } } });
  const stored = { mode: "lognormal-position-v1", seed: "$run_seed", distance_m: 54, trigger: { ...trigger, jitter_m: 0.279 }, cells: {} };
  assert.equal(checkStartTranslation(translation, [record(stored), record(stored), record({ ...stored, distance_m: 1 }, "A03-01")]), 2);
  assert.throws(() => checkStartTranslation(translation, [record({ ...stored, distance_m: 53 })]), /A02-01.*distance_m|translation/);
  assert.throws(() => checkStartTranslation(translation, [record({ ...stored, trigger: { ...stored.trigger, jitter_m: 0.275 } })]), /translation/);
  assert.throws(() => checkStartTranslation(translation, []), /no stored record/);
});

// Task 18 ruling: each branch outcome records the verdicts and the chosen setting of the report it names (source.command
// --json, pinned by source.report_sha256). The report files live under .junction-env/results and are skipped when absent.
function outcomeMatchesReport(outcome, reportBytes) {
  const report = JSON.parse(reportBytes);
  const problems = [];
  if (createHash("sha256").update(reportBytes).digest("hex") !== outcome.source.report_sha256) problems.push("report_sha256");
  if (report.experiment !== outcome.experiment || report.protocol_sha256 !== outcome.protocol_sha256) problems.push("experiment/protocol");
  if (report.chosen !== outcome.chosen) problems.push("chosen");
  if (report.runs !== outcome.source.runs || report.parity !== outcome.source.parity_equal) problems.push("runs/parity");
  for (const [name, { verdict, point }] of Object.entries(outcome.candidates)) {
    const group = report.groups.find(g => g.engine === "junction" && g.name === name);
    if (group?.verdict !== verdict || group.dev?.find(row => row.metric === report.target)?.point !== point) problems.push(`candidate ${name}`);
  }
  const candidates = protocol.experiments[outcome.experiment].branch.candidates;
  if (Object.keys(outcome.candidates).sort().join() !== [...candidates].sort().join()) problems.push("candidate set");
  if (outcome.junction.name !== outcome.chosen) problems.push("junction block");
  return problems;
}
/**
 * Task 18 fix round 1: an outcome's Junction and SUMO blocks are what ran. Junction: { insertion, closed_loop } of the
 * chosen group's job on every clip; SUMO: { insertion, ...variant } of the named SUMO group's job on every clip and seed
 * (basis dropped). `jobs` maps job file names to job documents.
 */
function outcomeMatchesJobs(outcome, jobs) {
  const problems = [];
  const e = protocol.experiments[outcome.experiment];
  const clips = [...e.development_clips, ...e.direction_check_clips].sort();
  const own = (engine, group) => [...jobs].filter(([name]) => name.split(".")[1] === engine && name.split(".")[2] === group).map(([, job]) => job);
  const junction = own("junction", outcome.junction.name);
  const { basis: _jb, name: jName, ...jBlock } = outcome.junction;
  if (jName !== outcome.chosen) problems.push("junction name");
  if ([...new Set(junction.map(job => job.clip))].sort().join() !== clips.join()) problems.push("junction clips");
  for (const job of junction) {
    if (!same({ insertion: job.insertion, closed_loop: job.variant.closed_loop }, jBlock)) problems.push(`junction ${job.clip} ${job.seed}`);
  }
  const sumo = own("sumo", outcome.sumo.name);
  const { basis: _sb, insertion, ...sBlock } = outcome.sumo;
  for (const clip of clips) if (sumo.filter(job => job.clip === clip).length !== protocol.seeds.stochastic.length) problems.push(`sumo ${clip} seeds`);
  for (const job of sumo) if (job.insertion !== insertion || !same(job.variant, sBlock)) problems.push(`sumo ${job.clip} ${job.seed}`);
  return problems;
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const canonical = v => (Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v);

test("E1, E2 and E3 outcomes equal their pinned reports and the jobs that ran (Task 18 ruling, fix round 1)", t => {
  // Results live under .junction-env; without it nothing can be checked, with it every report and job must be there.
  const results = existsSync(join(ROOT, ".junction-env"));
  for (const id of ["E1", "E2", "E3"]) {
    const outcome = readRepoJson(protocol.experiments[id].branch.outcome);
    const path = join(ROOT, outcome.source.command.split("--json ")[1].split(" ")[0]);
    const jobsDir = join(dirname(path), "jobs");
    if (!existsSync(path) || !existsSync(jobsDir)) {
      if (results) assert.fail(`${id}: ${existsSync(path) ? jobsDir : path} is missing although .junction-env exists`);
      t.diagnostic(`${id}: no .junction-env, not checked`);
      continue;
    }
    const bytes = readFileSync(path);
    assert.deepEqual(outcomeMatchesReport(outcome, bytes), [], id);
    // A changed verdict, point or choice is caught.
    const report = JSON.parse(bytes);
    const name = Object.keys(outcome.candidates)[0];
    assert.deepEqual(outcomeMatchesReport({ ...outcome, chosen: name === outcome.chosen ? "x" : name }, bytes).includes("chosen"), true, `${id} chosen`);
    assert.ok(outcomeMatchesReport({ ...outcome, candidates: { ...outcome.candidates, [name]: { ...outcome.candidates[name], point: 0.123 } } }, bytes).includes(`candidate ${name}`), `${id} point`);
    assert.ok(outcomeMatchesReport(outcome, Buffer.from(JSON.stringify(report))).includes("report_sha256"), `${id} sha`);
    const jobs = new Map(readdirSync(jobsDir).filter(n => n.endsWith(".json")).map(n => [n, JSON.parse(readFileSync(join(jobsDir, n), "utf8"))]));
    assert.deepEqual(outcomeMatchesJobs(outcome, jobs), [], `${id}: the outcome blocks are the jobs that ran`);
    // A changed insertion, closed_loop entry or SUMO field is caught.
    const patched = patch => outcomeMatchesJobs({ ...outcome, ...patch }, jobs);
    assert.ok(patched({ junction: { ...outcome.junction, insertion: "line0" } }).length, `${id} junction insertion`);
    assert.ok(patched({ junction: { ...outcome.junction, closed_loop: { ...outcome.junction.closed_loop, queue_start_response: { mode: "signal_head" } } } }).length, `${id} junction closed_loop`);
    assert.ok(patched({ sumo: { ...outcome.sumo, depart_speed: "max" } }).length, `${id} sumo`);
    t.diagnostic(`${id}: report and ${jobs.size} jobs checked`);
  }
});

// Parity rows are bound to the experiment's own runs (Tasks 10+11 ruling, R20).
const parityDoc = (rows, extra = {}) => ({ schema: PARITY_SCHEMA, experiment: "E1", protocol_sha256: protocolSha256(), seed: 42, rows, ...extra });
const parityRow = (group, clip, sha, seed = null) => ({ group, clip, seed, js_backend: "javascript", native_backend: "cpp",
  js_sha256: sha, native_sha256: sha, equal: true });

test("parity rows must carry the experiment run's own frame digest, at seed 42", () => {
  const experiment = expWith([{ name: "R", engine: "junction", retainable: false }, { name: "C", engine: "junction" }]);
  experiment.id = "E1";
  experiment.branch = { candidates: ["C"], fallback: "R" };
  experiment.development_clips = ["A02-01"];
  experiment.direction_check_clips = ["A03-01"];
  const runs = [...candidate, ...reference];
  const good = parityDoc([parityRow("C", "A02-01", "c".repeat(64)), parityRow("C", "A03-01", "c".repeat(64))]);
  const report = experimentReport({ protocol, experiment, fieldRuns: fields, runs, parity: good });
  assert.doesNotMatch(report.groups[1].reasons.join(), /parity/);
  // A stale or foreign parity.json under the same protocol: its digest is not the run's.
  const stale = parityDoc([parityRow("C", "A02-01", "d".repeat(64))]);
  assert.throws(() => experimentReport({ protocol, experiment, fieldRuns: fields, runs, parity: stale }), /C A02-01.*frames_sha256/);
  assert.throws(() => bindParity(parityDoc([parityRow("C", "A02-01", "c".repeat(64))], { seed: 43 }), runs, experiment), /seed 42/);
  // A row with no experiment run (C is deterministic: it has no seed-42 run), or one whose js and native digests differ
  // from each other, is refused too; rows of clips outside the report are not read.
  assert.throws(() => bindParity(parityDoc([parityRow("C", "A02-01", "c".repeat(64), 42)]), runs, experiment), /no experiment run/);
  assert.deepEqual(bindParity(parityDoc([parityRow("C", "A02-02", "d".repeat(64))]), runs, experiment), []);
  const split = parityDoc([{ ...parityRow("C", "A02-01", "c".repeat(64)), native_sha256: "e".repeat(64), equal: false }]);
  assert.throws(() => bindParity(split, runs, experiment), /frames_sha256/);
});

test("parity reruns merge rows by (group, clip, seed) instead of overwriting", () => {
  const previous = parityDoc([parityRow("I1", "A02-01", "a".repeat(64)), parityRow("I2", "A02-01", "b".repeat(64))]);
  const merged = mergeParityRows(previous, [parityRow("I1", "A02-01", "f".repeat(64)), parityRow("I3", "A02-01", "9".repeat(64))],
    { experiment: "E1", protocolSha256: protocolSha256(), seed: 42 });
  assert.deepEqual(merged.map(row => [row.group, row.clip, row.js_sha256[0]]), [["I1", "A02-01", "f"], ["I2", "A02-01", "b"], ["I3", "A02-01", "9"]]);
  // A file under another protocol or seed is not merged.
  for (const extra of [{ protocol_sha256: "0".repeat(64) }, { seed: 43 }, { experiment: "E2" }]) {
    assert.deepEqual(mergeParityRows(parityDoc(previous.rows, extra), [parityRow("I3", "A02-01", "9".repeat(64))],
      { experiment: "E1", protocolSha256: protocolSha256(), seed: 42 }).map(row => row.group), ["I3"]);
  }
});

test("parity runs only the --seed run of a seeded group and the deterministic run otherwise (M14)", () => {
  const experiment = expWith([{ name: "x", engine: "junction", closed_loop: { signal_stop_setback_m: { model: "empirical-quantile-v1", seed: 1, by_type_m } } },
    { name: "y", engine: "junction" }]);
  const plan = parityPlan({ ...experiment, clips: ["A02-01", "A02-02"] }, protocol, 42);
  assert.deepEqual(plan.map(row => [row.clip, row.variant, row.seed]), [["A02-01", "x", 42], ["A02-01", "y", null], ["A02-02", "x", 42], ["A02-02", "y", null]]);
});

// ---------------------------------------------------------------------------------------------------------------------
// End to end on one calibration clip and the reference group only (dev-only structural check; the E1 results are Task 12's).

test("runExperiment writes one valid run and record per planned run, byte-identical on a rerun", { skip: !hasAmit && "AMIT data absent" }, async () => {
  const base = scratch("g15-exp-run-");
  const first = await runExperiment({ id: "E1", clips: ["A03-01"], groups: ["I0"], outDir: join(base, "a"), jobs: 1 });
  assert.equal(first.runs.length, 1);
  assert.equal(first.records.length, 1);
  assert.deepEqual(first.failed, []);
  const run = JSON.parse(readFileSync(first.runs[0], "utf8"));
  assert.deepEqual(validateAmitRun(run), []);
  assert.deepEqual([run.clip, run.engine, run.variant, run.seed], ["A03-01", "junction", "I0", null]);
  const record = JSON.parse(readFileSync(first.records[0], "utf8"));
  assert.deepEqual(validateG15Record(record), []);
  assert.equal(record.data_role, "calibration");
  assert.equal(record.status, "done");
  assert.match(record.provenance.command, /parity\/cli\.mjs run-job --job/);
  assert.ok(record.metrics.some(m => m.name === "headway_w1_s"));
  const second = await runExperiment({ id: "E1", clips: ["A03-01"], groups: ["I0"], outDir: join(base, "b"), jobs: 1 });
  assert.equal(readFileSync(second.runs[0], "utf8"), readFileSync(first.runs[0], "utf8"));
  // report reads the directory through its gates: a good parity row is accepted, a stale one and a changed run are not.
  const report = dir => spawnSync(process.execPath, [CLI, "report", "E1", "--runs", dir, "--clips", "A03-01", "--groups", "I0"], { encoding: "utf8" });
  const dir = join(base, "a");
  writeFileSync(join(dir, "parity.json"), JSON.stringify(parityDoc([parityRow("I0", "A03-01", run.frames_sha256)])));
  assert.equal(report(dir).status, 0, report(dir).stderr);
  writeFileSync(join(dir, "parity.json"), JSON.stringify(parityDoc([parityRow("I0", "A03-01", "d".repeat(64))])));
  assert.match(report(dir).stderr, /I0 A03-01.*frames_sha256/);
  writeFileSync(join(dir, "parity.json"), JSON.stringify(parityDoc([parityRow("I0", "A03-01", run.frames_sha256)], { seed: 43 })));
  assert.match(report(dir).stderr, /seed 42/);
  rmSync(join(dir, "parity.json"));
  writeFileSync(first.runs[0], `${readFileSync(first.runs[0], "utf8")} `);
  const changed = report(dir);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /differs from its record/);
});

test("the parity CLI refuses to run without the native core", () => {
  const env = { ...process.env };
  delete env.JUNCTION_NATIVE_CORE;
  const out = scratch("g15-parity-");
  const run = spawnSync(process.execPath, [CLI, "parity", "E1", "--groups", "I1", "--seed", "42", "--out", out], { env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /JUNCTION_NATIVE_CORE/);
  // The group check runs before the addon check, so a SUMO group is refused with or without the native core.
  const sumo = spawnSync(process.execPath, [CLI, "parity", "E1", "--groups", "default", "--seed", "42", "--out", out], { env, encoding: "utf8" });
  assert.equal(sumo.status, 1);
  assert.match(sumo.stderr, /Junction groups only/);
  // E2 names a Junction and a SUMO group S2: the name selects the Junction group (plan Task 14 Step 3: --groups S1,S2).
  const shared = spawnSync(process.execPath, [CLI, "parity", "E2", "--groups", "S1,S2", "--seed", "42", "--out", out], { env, encoding: "utf8" });
  assert.equal(shared.status, 1);
  assert.match(shared.stderr, /JUNCTION_NATIVE_CORE/);
  const sumoOnly = spawnSync(process.execPath, [CLI, "parity", "E2", "--groups", "S2,stopgap0", "--seed", "42", "--out", out], { env, encoding: "utf8" });
  assert.equal(sumoOnly.status, 1);
  assert.match(sumoOnly.stderr, /Junction groups only \(sumo:stopgap0 is not\)/);
  assert.deepEqual(readdirSync(out), []);
});

test("the parity CLI refuses every seed but PARITY_SEED 42 (Task 12 carry, R20)", () => {
  const out = scratch("g15-parity-");
  for (const seed of ["43", "51", "41", "42.5", "x"]) {
    const run = spawnSync(process.execPath, [CLI, "parity", "E1", "--groups", "I1", "--seed", seed, "--out", out], { encoding: "utf8" });
    assert.equal(run.status, 1, `seed ${seed}`);
    assert.match(run.stderr, /--seed must be 42/, `seed ${seed}`);
  }
  assert.deepEqual(readdirSync(out), []);
});

test("the parity CLI compares JS and native frame digests per clip", { skip: (!hasAmit || !addon) && "AMIT data or JUNCTION_NATIVE_CORE absent" }, () => {
  const out = scratch("g15-parity-");
  const run = spawnSync(process.execPath, [CLI, "parity", "E1", "--groups", "I0", "--seed", "42", "--clips", "A03-01", "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(lines.map(({ group, clip, equal }) => ({ group, clip, equal })), [{ group: "I0", clip: "A03-01", equal: true }]);
  const saved = JSON.parse(readFileSync(join(out, "parity.json"), "utf8"));
  assert.equal(saved.rows[0].js_backend, "javascript");
  assert.equal(saved.rows[0].native_backend, "cpp");
  assert.equal(saved.rows[0].js_sha256, saved.rows[0].native_sha256);
  // A second call for another group keeps the first group's row.
  const again = spawnSync(process.execPath, [CLI, "parity", "E1", "--groups", "I0-B0", "--seed", "42", "--clips", "A03-01", "--out", out], { encoding: "utf8" });
  assert.equal(again.status, 0, again.stderr);
  const merged = JSON.parse(readFileSync(join(out, "parity.json"), "utf8"));
  assert.deepEqual(merged.rows.map(row => row.group), ["I0", "I0-B0"]);
  assert.equal(merged.rows[0].js_sha256, saved.rows[0].js_sha256);
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 15: the field runs gain start rows after the lock. A regenerated run passes the protocol.inputs.field_runs hash
// only when it is the locked bytes plus `starts` (pre-flight F7: nothing the lock covers may move), and its start rows
// must match research/fixtures/g15/starts-pin.json (fix round 1 ruling I1).

test("a field run regenerated with start rows passes the lock only as the locked bytes plus pinned starts (Task 15)", () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-locked-"));
  scratchDirs.push(dir);
  const locked = syntheticRun({ engine: "field", clip: "A02-01", cars: [10, 10, 10], cycles: [cycleAt(1 * K), cycleAt(200 * K)] });
  const bytes = `${JSON.stringify(locked, null, 2)}\n`;
  assert.equal(lockedRunBytes(locked), bytes);
  const path = join(dir, "A02-01.json");
  const protocolFor = sha => ({ inputs: { field_runs: [{ clip: "A02-01", path, sha256: sha, data_role: "development" }] } });
  const protocol = protocolFor(createHash("sha256").update(bytes).digest("hex"));
  const write = run => writeFileSync(path, `${JSON.stringify(run, null, 2)}\n`);
  const start = { agent_id: "v1000000000-0", type: "car", position: 1, position_group: "1", channel: 0, front_to_stop_m: 0.5, onset_s: 1.2,
    detection_s: 1.6, leader_id: null, leader_start: null, leader_trigger_s: null, status: "paired" };
  const regenerated = { ...locked, cycles: locked.cycles.map((cycle, i) => ({ ...cycle, starts: i ? [] : [start] })) };
  const pin = { clips: { "A02-01": startsSha256(regenerated) } };
  const read = (options = { pin }) => lockedFieldRuns(protocol, ["A02-01"], options);
  // The regenerated run passes and keeps its starts; its lock projection is the locked bytes.
  write(regenerated);
  assert.deepEqual(read()[0].cycles[0].starts, [start]);
  assert.equal(lockedRunBytes(read()[0]), bytes);
  // The locked bytes alone have no start rows to pin: refused.
  writeFileSync(path, bytes);
  assert.throws(() => read(), /differs from protocol.inputs.field_runs/);
  // Any other change is refused: a moved crossing, starts on only some cycles, or an extra key.
  const moved = structuredClone(regenerated);
  moved.cycles[0].crossings[0].t_s = 2.5;
  write(moved);
  assert.throws(() => read(), /differs from protocol.inputs.field_runs/);
  const partial = structuredClone(regenerated);
  delete partial.cycles[1].starts;
  write(partial);
  assert.throws(() => read(), /differs from protocol.inputs.field_runs/);
  write({ ...regenerated, extra: 1 });
  assert.throws(() => read(), /differs from protocol.inputs.field_runs/);
  // `starts` must be the last key of a cycle, as the run writer puts it.
  write({ ...regenerated, cycles: regenerated.cycles.map(({ starts, ...cycle }) => ({ starts, ...cycle })) });
  assert.throws(() => read(), /differs from protocol.inputs.field_runs/);
  // The pin (ruling I1): a changed onset_s, emptied starts, or a clip the pin does not list are refused.
  const changed = structuredClone(regenerated);
  changed.cycles[0].starts[0].onset_s = 1.3;
  write(changed);
  assert.throws(() => read(), /start rows differ from research\/fixtures\/g15\/starts-pin.json/);
  write({ ...regenerated, cycles: regenerated.cycles.map(cycle => ({ ...cycle, starts: [] })) });
  assert.throws(() => read(), /start rows differ from research\/fixtures\/g15\/starts-pin.json/);
  write(regenerated);
  assert.throws(() => read({ pin: { clips: {} } }), /starts-pin.json has no A02-01/);
  // The pin hashes the canonical start rows by cycle: a key-order change in a row does not move it.
  const reordered = { ...regenerated, cycles: regenerated.cycles.map(cycle => ({ ...cycle,
    starts: cycle.starts.map(row => Object.fromEntries(Object.entries(row).reverse())) })) };
  assert.equal(startsSha256(reordered), pin.clips["A02-01"]);
});

test("the repository starts pin lists every locked field run, A02 included (ruling I1)", () => {
  const pin = JSON.parse(readFileSync(new URL("../research/fixtures/g15/starts-pin.json", import.meta.url), "utf8"));
  assert.equal(pin.schema, "g15-starts-pin-v1");
  assert.deepEqual(Object.keys(pin.clips).sort(), ["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"]);
  assert.ok(Object.values(pin.clips).every(sha => /^[0-9a-f]{64}$/.test(sha)));
});
