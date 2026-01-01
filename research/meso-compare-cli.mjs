#!/usr/bin/env node
// Meso comparator CLI (spec §8.2, §8.6): one case, several engines, one junction-result-v1 record per run.
//   node research/meso-compare-cli.mjs run (--experiment e-m1-case1|e-m1-case2|e-m2 | --case PATH) --engines LIST [--seeds 0,1,2,3,4] --out DIR
//   node research/meso-compare-cli.mjs report DIR
// Records carry wall-clock started/ended times (ruling F19); reproduction checks compare series.json only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { canonicalJson, gitInfo, sha256File, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { buildResult, validateResult } from "../studio/lab/result.mjs";
import { summarize } from "../studio/lab/stats.mjs";
import { validateMesoCase } from "./meso-case.mjs";
import { runMesoCase } from "./meso-case-run.mjs";
import { compareRuns, judgeV2, travelTimes, v1Verdict } from "./meso-metrics.mjs";
import { REPO_ROOT, envPath, locatePython, locateReference, locateSumo } from "./meso-references.mjs";
import { readSumoMesoCase, runSumoArm } from "./meso-sumo-cases.mjs";

export const ENGINES = ["fifo", "ltm", "lift-lwr", "lift-default", "sumo-meso", "sumo-meso-ltm", "sumo-micro"];
const EXPERIMENTS = { "e-m1-case1": { scenario: "scenario1" }, "e-m1-case2": { scenario: "scenario2" }, "e-m2": {} };
const ENTRY = "research/meso-compare-cli.mjs";
const HARNESS = join(REPO_ROOT, "research/meso-lift-harness.py");
const INJECTED = "未驗證（harness-injected demand）"; // ruling F4: case-1/2 LIFT cells
const ABSENT_FULL_MICRO = "E-M1 full micro is deferred to M2: it needs a SUMO-net to Junction map generator (ruling F5)";
const ABSENT_SUMO_GENERATED = "SUMO arms on generated cases are deferred (plan ruling R7): LIFT's config has no node geometry";

const outDir = (dir) => (dir.startsWith(".junction-env/") ? envPath(dir) : resolve(dir));
const writeJson = (path, value) => writeFileSync(path, `${canonicalJson(value)}\n`);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// The interpreter is probed once, on the first harness call (JUNCTION_PYTHON, default python3; it needs numpy).
let interpreter;
function python(args) {
  interpreter ??= locatePython();
  if (interpreter.missing) throw new Error(interpreter.missing);
  const PYTHON = interpreter.python;
  const cwd = mkdtempSync(join(tmpdir(), "meso-py-")); // empty working directory (Global Constraints)
  try {
    const result = spawnSync(PYTHON, ["-I", "-B", HARNESS, ...args], { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`LIFT harness ${args[0]} failed: ${result.stderr || result.error}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return [PYTHON, "-I", "-B", HARNESS, ...args];
}

function loadCase(values, dir) {
  if (values.case) {
    const meso = validateMesoCase(readJson(resolve(values.case)));
    return { meso, experiment: meso.id, scenario: null };
  }
  const experiment = values.experiment;
  if (!Object.hasOwn(EXPERIMENTS, experiment)) throw new Error(`unknown experiment ${experiment}`);
  const { scenario } = EXPERIMENTS[experiment];
  if (scenario) {
    const checkout = locateReference("sumo_meso_cases");
    if (checkout.missing) throw new Error(checkout.missing);
    return { meso: readSumoMesoCase(checkout.dir, scenario), experiment, scenario, checkout: checkout.dir };
  }
  const lift = locateReference("lift");
  if (lift.missing) throw new Error(lift.missing);
  const path = join(dir, "exported-case.json");
  python(["export-sample", "--lift", lift.dir, "--out", path]);
  return { meso: validateMesoCase(readJson(path)), experiment, scenario: null };
}

// Trip-level conservation for reference engines, whose internal state we cannot read: every finished trip is
// a requested one, finishes once, after its request, and no route finishes more trips than it was given.
function tripViolations(trips, requested) {
  let violations = 0;
  const seen = new Set();
  const finished = new Map();
  const given = new Map();
  for (const trip of requested) given.set(trip.route_id, (given.get(trip.route_id) ?? 0) + 1);
  const known = new Map(requested.map((trip) => [trip.id, trip]));
  for (const trip of trips) {
    if (trip.exit_s === null || trip.exit_s === undefined) continue;
    finished.set(trip.route_id, (finished.get(trip.route_id) ?? 0) + 1);
    if (trip.id !== undefined) {
      if (seen.has(trip.id) || !known.has(trip.id)) violations++;
      seen.add(trip.id);
    }
    const travel = trip.travel_s ?? trip.exit_s - trip.request_s;
    if (!(travel >= 0)) violations++;
  }
  for (const [route, n] of finished) if (n > (given.get(route) ?? 0)) violations++;
  return violations;
}

function runLift(ctx, arm, seed, runDir) {
  const lift = locateReference("lift");
  if (lift.missing) return { absent: lift.missing };
  const out = join(runDir, "lift-run.json");
  const command = python(["run", "--lift", lift.dir, "--case", ctx.casePath, "--seed", String(seed), "--arm", arm, "--out", out]);
  const run = readJson(out);
  const entries = run.entries.map((e) => ({ id: String(e.vehicle_id), route_id: e.route_id, request_s: e.request_s })); // ruling F14
  return { series: run.series, trips: run.trips, seed, command, entries, conservation: tripViolations(run.trips, entries),
    warnings: ctx.scenario ? [INJECTED] : [] };
}

function runSumo(ctx, arm, runDir) {
  if (!ctx.scenario) return { absent: ABSENT_SUMO_GENERATED };
  const sumo = locateSumo();
  if (sumo.missing) return { absent: sumo.missing };
  try {
    const run = runSumoArm({ checkoutDir: ctx.checkout, scenario: ctx.scenario, arm, workRoot: join(runDir, "work"), sumoBin: sumo.bin });
    return { series: run.series, trips: run.trips, seed: run.seed, command: run.command,
      conservation: tripViolations(run.trips, ctx.meso.demand.trips) };
  } catch (error) {
    if (/has no cfg/.test(error.message)) return { absent: error.message };
    throw error;
  }
}

function runOurs(ctx, model, trips) {
  try {
    const run = runMesoCase(ctx.meso, { model, trips });
    if (!run.expressible) return { absent: run.reason };
    return { series: run.series, trips: run.trips, seed: null, conservation: 0 };
  } catch (error) {
    if (/conservation violated/.test(error.message)) return { failed: error.message, seed: null };
    throw error;
  }
}

async function writeRun(ctx, engine, seed, outcome, startedAt) {
  const name = ctx.seeded ? `${engine}-s${seed}` : engine;
  const runDir = join(ctx.dir, name);
  mkdirSync(runDir, { recursive: true });
  const series = outcome.failed ? { bin_s: ctx.meso.measurement.bin_s, sections: {}, trips: [] } : { bin_s: outcome.series.bin_s, sections: outcome.series.sections, trips: outcome.trips };
  const seriesPath = join(runDir, "series.json");
  writeJson(seriesPath, series);
  const times = travelTimes(series.trips);
  const metrics = [
    { name: "completed", value: times.n, unit: "veh", source: "research/meso-metrics.mjs travelTimes" },
    ...(times.n ? [{ name: "mean_travel_time_s", value: times.mean_s, unit: "s", source: "research/meso-metrics.mjs travelTimes (from request, spec §8.6)" }] : []),
    { name: "conservation_violations", value: outcome.failed ? 1 : outcome.conservation, unit: "count", source: outcome.command ? "trip-level check (research/meso-compare-cli.mjs)" : "per-tick check (research/meso-case-run.mjs, spec §6.4)" },
  ];
  const record = buildResult({
    experimentId: ctx.experiment, runId: `${ctx.experiment}/${name}`, target: { kind: "core", entry: ENTRY, part: ctx.experiment },
    parameters: { experiment: ctx.experiment, engine, seed: outcome.seed ?? null, dt_s: ctx.meso.dt_s }, seed: outcome.seed ?? null,
    status: outcome.failed ? "failed" : "done", error: outcome.failed ?? null, warnings: outcome.warnings ?? [],
    startedAt, endedAt: Date.now(),
    provenance: { git_commit: ctx.git.commit, git_dirty: ctx.git.dirty, source_sha256: ctx.source.sha256,
      command: (outcome.command ?? [process.execPath, ...process.argv.slice(1)]).join(" ") },
    metrics, outputs: [{ kind: "result", path: "series.json", sha256: await sha256File(seriesPath) }],
    validity: { level: "unvalidated", basis: null }, // spec §8.3
  });
  const problems = validateResult(record);
  if (problems.length) throw new Error(`invalid result record for ${name}: ${problems.join("; ")}`);
  writeJson(join(runDir, "result.json"), record);
  return { name, engine, seed: outcome.seed ?? null, series: outcome.failed ? null : outcome.series };
}

function writeAbsent(ctx, engine, reason) {
  const dir = join(ctx.dir, engine);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "absent.json"), { reason });
}

function comparisons(ctx, runs) {
  const by = (engine, seed) => runs.find((run) => run.engine === engine && (!ctx.seeded || run.seed === seed) && run.series);
  const against = { "lift-lwr": {}, "sumo-micro": {} };
  for (const run of runs) {
    if (!run.series) continue;
    for (const reference of Object.keys(against)) {
      const ref = by(reference, run.seed);
      if (ref && ref !== run) against[reference][run.name] = compareRuns(run.series, ref.series, ctx.meso);
    }
  }
  return { case_id: ctx.meso.id, aggregate_s: ctx.meso.measurement.aggregate_s, labels: ctx.scenario ? { "lift-lwr": INJECTED, "lift-default": INJECTED } : {},
    against, verdicts: verdicts(ctx, against), validity: "unvalidated; V1/V2 are targets (spec §8.4)" };
}

// Spec §8.4 V1 and V2, as measured (never tuned toward). V1 is the LTM against the pure-LWR LIFT arm (plan R4); on seeded
// demand it is judged per seed and passes only if every seed passes (plan R16), with the seed mean and 95% CI of MAE/k_j.
// V2 is E-M1 case 1 only: the LTM's density MAE against sumo-micro at most the old meso's and SUMO MESO's.
function verdicts(ctx, against) {
  // Every requested ltm run is judged; one without a lift-lwr comparison fails V1 (fix round 1). V1 needs the lift-lwr
  // reference arm, so without it there is no verdict.
  const requested = ctx.engines.includes("ltm") && ctx.engines.includes("lift-lwr")
    ? (ctx.seeded ? ctx.seeds.map((seed) => `ltm-s${seed}`) : ["ltm"]) : [];
  const comparisons = Object.fromEntries(Object.entries(against["lift-lwr"]).filter(([name]) => requested.includes(name)));
  const out = { V1: v1Verdict({ seeded: ctx.seeded, requested, comparisons, aggregate_s: ctx.meso.measurement.aggregate_s }) };
  if (ctx.experiment === "e-m1-case1") {
    const micro = against["sumo-micro"];
    const mae = micro.ltm && micro.fifo && micro["sumo-meso"]
      ? { ltm: micro.ltm.density_mae, fifo: micro.fifo.density_mae, sumo_meso: micro["sumo-meso"].density_mae } : null;
    out.V2 = mae ? { ...judgeV2(mae), density_mae_vs_sumo_micro: mae } : null;
  }
  return out;
}

async function run(values) {
  const engines = (values.engines ?? "").split(",").filter(Boolean);
  for (const engine of engines) if (!ENGINES.includes(engine)) throw new Error(`unknown engine ${engine}`);
  if (!values.out) throw new Error("--out is required");
  const dir = outDir(values.out);
  mkdirSync(dir, { recursive: true });
  const loaded = loadCase(values, dir);
  const casePath = join(dir, "case.json");
  writeJson(casePath, loaded.meso);
  const seeded = loaded.meso.demand.kind === "lift-generated";
  // Seeds 0..4 mirror LIFT main.py range(N_SEED) (// assumed); a fixed trip list needs one run.
  const seeds = seeded ? (values.seeds ?? "0").split(",").map(Number) : [0];
  const ctx = { ...loaded, dir, casePath, seeded, engines, seeds, git: await gitInfo(REPO_ROOT), source: await sourceFingerprint(REPO_ROOT) };
  const runs = [];
  const absent = new Map();
  if (loaded.scenario) absent.set("full-micro", ABSENT_FULL_MICRO);
  // LIFT first: on seeded demand its generated entries are every other engine's trips (spec §8.2).
  const order = [...engines].sort((a, b) => Number(!a.startsWith("lift")) - Number(!b.startsWith("lift")));
  for (const seed of seeds) {
    let trips;
    if (seeded && !order.some((e) => e.startsWith("lift"))) {
      const scratch = join(dir, `_entries-s${seed}`);
      mkdirSync(scratch, { recursive: true });
      const lift = runLift(ctx, "lwr", seed, scratch);
      if (lift.absent) throw new Error(lift.absent);
      trips = lift.entries;
    }
    for (const engine of order) {
      if (absent.has(engine)) continue;
      if (!seeded && seed !== seeds[0]) continue;
      const startedAt = Date.now();
      const runDir = join(dir, seeded ? `${engine}-s${seed}` : engine);
      mkdirSync(runDir, { recursive: true });
      let outcome;
      if (engine === "fifo" || engine === "ltm") {
        // On seeded demand our engines run LIFT seed s's entries, so they carry s and pair with lift-*-s<s>.
        outcome = runOurs(ctx, engine, trips);
        if (seeded && !outcome.absent) outcome = { ...outcome, seed };
      }
      else if (engine.startsWith("lift")) outcome = runLift(ctx, engine.slice("lift-".length), seed, runDir);
      else outcome = runSumo(ctx, engine, runDir);
      if (outcome.absent) {
        rmSync(runDir, { recursive: true, force: true });
        absent.set(engine, outcome.absent);
        continue;
      }
      if (seeded && trips === undefined && outcome.entries) trips = outcome.entries;
      runs.push(await writeRun(ctx, engine, seed, outcome, startedAt));
    }
  }
  for (const [engine, reason] of absent) writeAbsent(ctx, engine, reason);
  writeJson(join(dir, "comparison.json"), comparisons(ctx, runs));
  console.log(`${ctx.experiment}: ${runs.length} runs, ${absent.size} absent → ${dir}`);
}

const fmt = (value, digits = 2) => (value === null || value === undefined ? "—" : Number(value).toFixed(digits));
const ci = (values, digits = 2) => {
  const s = summarize(values);
  if (s.n === 0) return "—";
  return s.ci95 ? `${fmt(s.mean, digits)} [${fmt(s.ci95[0], digits)}, ${fmt(s.ci95[1], digits)}]` : fmt(s.mean, digits);
};

function report(dir) {
  dir = outDir(dir);
  const meso = readJson(join(dir, "case.json"));
  const comparison = readJson(join(dir, "comparison.json"));
  const lines = [`### ${meso.id}`, "", `案例 \`${meso.id}\`，${meso.duration_s} s，比較區間 ${meso.measurement.aggregate_s} s；全部 unvalidated（spec §8.3）。`, ""];
  const runs = [];
  const absent = [];
  for (const name of readdirSync(dir).sort()) {
    if (existsSync(join(dir, name, "absent.json"))) absent.push([name, readJson(join(dir, name, "absent.json")).reason]);
    if (!existsSync(join(dir, name, "result.json"))) continue;
    const record = readJson(join(dir, name, "result.json"));
    const metric = (key) => record.metrics.find((m) => m.name === key)?.value;
    runs.push({ name, engine: record.parameters.engine, seed: record.parameters.seed, completed: metric("completed"),
      travel: metric("mean_travel_time_s"), violations: metric("conservation_violations"), status: record.status });
  }
  lines.push("| engine | seed | status | completed | mean travel time (s) | conservation violations |", "| --- | --- | --- | --- | --- | --- |");
  for (const r of runs) lines.push(`| ${r.engine} | ${r.seed ?? "—"} | ${r.status} | ${r.completed} | ${fmt(r.travel)} | ${r.violations} |`);
  const engines = [...new Set(runs.map((r) => r.engine))];
  if (runs.some((r) => r.name !== r.engine)) {
    lines.push("", "Seed summary (mean [95% CI], t distribution):", "", "| engine | n | completed | mean travel time (s) |", "| --- | --- | --- | --- |");
    for (const engine of engines) {
      const rows = runs.filter((r) => r.engine === engine);
      lines.push(`| ${engine} | ${rows.length} | ${ci(rows.map((r) => r.completed), 1)} | ${ci(rows.map((r) => r.travel))} |`);
    }
  }
  for (const [reference, table] of Object.entries(comparison.against)) {
    const names = Object.keys(table).sort();
    if (!names.length) continue;
    lines.push("", `Against \`${reference}\`${comparison.labels[reference] ? `（${comparison.labels[reference]}）` : ""}:`, "",
      "| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |", "| --- | --- | --- | --- | --- | --- |");
    for (const name of names) {
      const c = table[name];
      lines.push(`| ${name} | ${fmt(c.density_mae)} | ${fmt(c.density_mae_over_kj, 4)} | ${c.max_onset_diff_s} | ${c.max_dissipation_diff_s} | ${c.unmatched} |`);
    }
  }
  const { V1, V2 } = comparison.verdicts ?? {};
  const verdict = (pass) => (pass ? "pass" : "fail");
  if (V1 && V1.per_seed) {
    const mae = V1.density_mae_over_kj;
    lines.push("", `V1（ltm 對 lift-lwr，${V1.seeds}/${V1.requested} 個種子有比較，全部通過才算通過）：**${verdict(V1.pass)}**；MAE/k_j 平均 ${fmt(mae.mean, 4)}` +
      `${mae.ci95 ? `，95% CI [${fmt(mae.ci95[0], 4)}, ${fmt(mae.ci95[1], 4)}]` : ""}。`, "",
    "| seed run | pass | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |", "| --- | --- | --- | --- | --- | --- |");
    for (const [name, v] of Object.entries(V1.per_seed)) {
      if (v.missing) lines.push(`| ${name} | fail（無比較：執行失敗、缺席或無配對） | — | — | — | — |`);
      else lines.push(`| ${name} | ${verdict(v.pass)} | ${fmt(v.density_mae_over_kj, 4)} | ${v.max_onset_diff_s} | ${v.max_dissipation_diff_s} | ${v.unmatched} |`);
    }
  } else if (V1?.missing) {
    lines.push("", `V1（ltm 對 lift-lwr）：**fail**；${V1.reason}。`);
  } else if (V1) {
    lines.push("", `V1（ltm 對 lift-lwr）：**${verdict(V1.pass)}**；MAE/k_j ${fmt(V1.density_mae_over_kj, 4)}（門檻 ${V1.thresholds.density_mae_over_kj}），` +
      `起始差 ${V1.max_onset_diff_s} s、消散差 ${V1.max_dissipation_diff_s} s（門檻 ${V1.thresholds.time_s} s），unmatched ${V1.unmatched}。`);
  }
  if (V2) {
    const m = V2.density_mae_vs_sumo_micro;
    lines.push("", `V2（對 sumo-micro 的密度 MAE，veh/km/lane）：**${verdict(V2.pass)}**；ltm ${fmt(m.ltm)}、fifo ${fmt(m.fifo)}、sumo-meso ${fmt(m.sumo_meso)}。`);
  }
  if (absent.length) {
    lines.push("", "| absent engine | reason |", "| --- | --- |");
    for (const [name, reason] of absent) lines.push(`| ${name} | ${reason} |`);
  }
  console.log(lines.join("\n"));
}

async function main(argv) {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: {
    experiment: { type: "string" }, case: { type: "string" }, engines: { type: "string" }, seeds: { type: "string" }, out: { type: "string" },
  } });
  const [command, target] = positionals;
  if (command === "run") {
    if (!values.experiment === !values.case) throw new Error("give exactly one of --experiment or --case");
    await run(values);
  } else if (command === "report" && target) report(target);
  else throw new Error("usage: meso-compare-cli.mjs run (--experiment ID | --case PATH) --engines LIST [--seeds LIST] --out DIR | report DIR");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
