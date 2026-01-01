#!/usr/bin/env node
// E-M3, the −6.6% ablation (spec §8.5, plan Task 16): a 2×2×2 design of returning holes (on/off) × closure (yes/no) ×
// meso speed v_f (nominal 13 m/s / the space-mean speed of the open full-micro run), all LTM, on one fixed seed-47 demand. V3 (spec §8.4, from
// AV design T2) is scored on the nominal arm, the measured arm reported apart as in-sample; P-5 (spec §9) is the FIFO-to-LTM step cost on E-M1 case 1.
//   node research/meso-ablation.mjs --out DIR   → DIR/summary.json (junction-result-v1) and DIR/ablation.json
// Simulation code is deterministic; wall time is read only by stepCost, for P-5, and only from this CLI.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { canonicalJson, gitInfo, sha256File, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { buildResult, validateResult } from "../studio/lab/result.mjs";
import { longitudinalBackend } from "./corridor-longitudinal.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createExplorationTrial, HybridCorridorWorld, runFullMicroSummary, runHybridSummary } from "./exploration-corridor.mjs";
import { MESO_SPEED_MPS } from "./exploration-window.mjs";
import { runMesoCase } from "./meso-case-run.mjs";
import { REPO_ROOT, envPath, locateReference } from "./meso-references.mjs";
import { readSumoMesoCase } from "./meso-sumo-cases.mjs";
import { requireValid } from "./road-map.mjs";
import { toTicks } from "./section-fd.mjs";

const STEP_S = 0.1; // the hybrid corridor's tick (research/exploration-corridor.mjs STEP_NS)
const V3_LIMIT = 0.05; // spec §8.4 V3: |error| ≤ 5% against full micro, AV design T2 // target
// V3 is scored at the fixed nominal speed (final review I1). The measured-speed arm (plan R16's former headline) takes
// v_f from the same seed-47 open full-micro run it is scored against, so it is an in-sample calibration, kept apart.
export const V3_ARM = "holes-on/closure/nominal";
export const IN_SAMPLE_ARM = "holes-on/closure/measured";
const ENTRY = "research/meso-ablation.mjs";

const armName = ({ mesoHoles, closure, speed }) => `${mesoHoles ? "holes-on" : "holes-off"}/${closure ? "closure" : "open"}/${speed}`;

export function planAblation() {
  const plan = [];
  for (const mesoHoles of [true, false]) {
    for (const closure of [true, false]) {
      for (const speed of ["nominal", "measured"]) plan.push({ arm: armName({ mesoHoles, closure, speed }), mesoHoles, closure, speed });
    }
  }
  return plan;
}

// One arm's trial: the default seed-47 corridor and demand, LTM meso, the arm's holes, closure and speed. Building a trial
// runs nothing; createExplorationTrial checks v_f > C/k_j per section (InvalidMesoSpeed) before the speed is used.
export function ablationTrial({ mesoHoles, closure, speed }, { seed = 47, measuredSpeedMps } = {}) {
  requireValid(speed === "nominal" || (typeof measuredSpeedMps === "number" && measuredSpeedMps > 0), "A measured arm needs the measured speed");
  return createExplorationTrial({ seed, closure, mesoModel: "ltm", mesoHoles, mesoSpeedMps: speed === "nominal" ? MESO_SPEED_MPS : measuredSpeedMps });
}

// R13 for the two synthetic headway classes (open road 15 ticks, tunnel 19 ticks, research/exploration-corridor.mjs):
// k_j = 1/8 veh/m, C = 1/(headway · 0.1 s), w = C/(k_j − C/v_f), defined only for v_f > C/k_j.
export function waveSpeeds(speed_mps) {
  const row = headway_ticks => {
    const capacity = 1 / (headway_ticks * STEP_S);
    const k_j = 1 / 8;
    const limit_mps = capacity / k_j;
    const w_mps = speed_mps > limit_mps ? capacity / (k_j - capacity / speed_mps) : null;
    return { headway_ticks, limit_mps, w_mps, hole_ticks_400m: w_mps === null ? null : toTicks(400 / w_mps, STEP_S) };
  };
  return { open: row(15), tunnel: row(19) };
}

// Space-mean speed Σ length / Σ time over every complete lane traversal of the full-micro open run: from a lane_enter to
// the same agent's next lane_enter or despawn. Despite the brief's interface name it is not a free speed: interactions
// (following, merging) are included. Used as v_f it is an in-sample calibration on the reference (fix round 1).
// A trip's first lane starts at its spawn, not at a lane_enter, so it is not
// a complete traversal and is not counted.
export function measureMicroFreeSpeed(trial) {
  requireValid(trial.restrictions === null, "measureMicroFreeSpeed needs an open trial (closure: false)");
  const world = new CorridorWorld();
  world.reset(trial.fullScenario);
  const open = new Map();
  let length_m = 0;
  let ticks = 0;
  let traversals = 0;
  let result;
  do {
    result = world.step();
    for (const event of result.events) {
      if (event.type !== "lane_enter" && event.type !== "despawn") continue;
      const { tick } = event;
      requireValid(Number.isSafeInteger(tick), `Event ${event.type} has no tick`);
      const previous = open.get(event.agent_id);
      if (previous) {
        const info = trial.sectionInfo.get(previous.lane_id);
        requireValid(info !== undefined, `No section length for lane ${previous.lane_id}`);
        length_m += info.length_m;
        ticks += tick - previous.tick;
        traversals++;
      }
      if (event.type === "lane_enter") open.set(event.agent_id, { lane_id: event.lane_id, tick });
      else open.delete(event.agent_id);
    }
  } while (!result.done);
  requireValid(traversals > 0 && ticks > 0, "No complete lane traversal in the open run");
  return { speed_mps: length_m / (ticks * STEP_S), traversals };
}

// How close the meso sections came to their storage, from the hybrid's own observations: the peak (vehicles + holes) /
// storage over every meso section and tick, and the ticks on which any section was space-full (vehicles + holes ≥ storage),
// the only state in which holes change receiving (research/meso-ltm-network.mjs canReceive).
function mesoPressure(trial) {
  const world = new HybridCorridorWorld();
  world.reset(trial);
  let peak_fill = 0;
  let peak_holes = 0;
  let space_full_ticks = 0;
  let result;
  do {
    result = world.step();
    const { upstream, downstream } = result.observation.exploration;
    let full = false;
    for (const section of [...upstream.sections, ...downstream.sections]) {
      const used = section.occupancy + (section.holes ?? 0);
      peak_fill = Math.max(peak_fill, used / section.storage);
      peak_holes = Math.max(peak_holes, section.holes ?? 0);
      if (used >= section.storage) full = true;
    }
    if (full) space_full_ticks++;
  } while (!result.done);
  return { peak_fill, peak_holes, space_full_ticks };
}

const runSummary = summary => ({ mean_travel_s: summary.travel_time.mean_s, p90_travel_s: summary.travel_time.p90_s,
  completed: summary.completed, unfinished: summary.unfinished, trace_sha256: summary.trace_sha256 });

const demandSha256 = trial => createHash("sha256").update(JSON.stringify(trial.demand)).digest("hex");

export function runMesoAblation({ seed = 47 } = {}) {
  const trials = { closure: createExplorationTrial({ seed, closure: true }), open: createExplorationTrial({ seed, closure: false }) };
  const measured = measureMicroFreeSpeed(trials.open);
  const full_micro = { closure: runSummary(runFullMicroSummary(trials.closure)), open: runSummary(runFullMicroSummary(trials.open)) };
  const fifo = { closure: runSummary(runHybridSummary(trials.closure)), open: runSummary(runHybridSummary(trials.open)) };
  const demand_sha256 = demandSha256(trials.closure);
  const runs = planAblation().map(row => {
    const trial = ablationTrial(row, { seed, measuredSpeedMps: measured.speed_mps });
    requireValid(demandSha256(trial) === demand_sha256, `Arm ${row.arm} has a different demand`);
    return { ...row, speed_mps: trial.meso.speedMps, ...runSummary(runHybridSummary(trial)), meso_pressure: mesoPressure(trial) };
  });
  return { seed, demand_sha256, core: longitudinalBackend, measured_speed_mps: measured.speed_mps, traversals: measured.traversals,
    wave_speeds: { nominal: waveSpeeds(MESO_SPEED_MPS), measured: waveSpeeds(measured.speed_mps) },
    full_micro, fifo, ...scoreAblation(runs, full_micro) };
}

// error_vs_micro = (hybrid − micro) / micro against full micro with the same closure setting; V3 is |error| ≤ 5% on the
// nominal arm. The in-sample arm reports within_5pct, never pass, and admissible stays null until the user's rules exist. The closure increment of an arm is its (hybrid − micro) with closure minus the same without (spec §3.3).
export function scoreAblation(runs, full_micro) {
  const arms = runs.map(run => {
    const micro = full_micro[run.closure ? "closure" : "open"];
    return { ...run, error_vs_micro: (run.mean_travel_s - micro.mean_travel_s) / micro.mean_travel_s };
  });
  const gap = arm => arm.mean_travel_s - full_micro[arm.closure ? "closure" : "open"].mean_travel_s;
  const closure_increment_s = Object.fromEntries(arms.filter(arm => arm.closure).map(arm => {
    const open = arms.find(other => !other.closure && other.mesoHoles === arm.mesoHoles && other.speed === arm.speed);
    return [`${arm.mesoHoles ? "holes-on" : "holes-off"}/${arm.speed}`, gap(arm) - gap(open)];
  }));
  const nominal = arms.find(arm => arm.arm === V3_ARM);
  const inSample = arms.find(arm => arm.arm === IN_SAMPLE_ARM);
  requireValid(nominal !== undefined && inSample !== undefined, "The ablation lacks the nominal or the in-sample arm");
  return { arms, closure_increment_s,
    v3: { arm: V3_ARM, error: nominal.error_vs_micro, threshold: V3_LIMIT, pass: Math.abs(nominal.error_vs_micro) <= V3_LIMIT,
      basis: "spec §8.4 V3 (AV design T2) // target; fixed nominal v_f 13 m/s, nothing fitted" },
    v3_calibrated_in_sample: { arm: IN_SAMPLE_ARM, error: inSample.error_vs_micro, within_5pct: Math.abs(inSample.error_vs_micro) <= V3_LIMIT, admissible: null,
      basis: "v_f calibrated in-sample on the reference (space-mean speed of the same seed-47 open full-micro run); not a V3 pass; admissibility awaits the user's explicit rules (2026-11-26)" } };
}

const percent = ratio => `${(100 * ratio).toFixed(2)}%`.replace("-", "−");
// The one-line V3 verdict the CLI prints.
export function v3Line({ v3, v3_calibrated_in_sample: calibrated }) {
  return `V3 ${v3.pass ? "pass" : "fail"} (nominal ${percent(v3.error)}); ${percent(calibrated.error)} only with in-sample v_f, admissibility pending`;
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// P-5 (spec §9): median wall time of runMesoCase on E-M1 case 1 for each meso, and their ratio. Same case, same ticks,
// so the ratio of totals is the per-step cost ratio. Wall time is measured here, in the CLI, and nowhere in simulation code.
export function stepCost({ repeats = 3 } = {}) {
  const checkout = locateReference("sumo_meso_cases");
  if (checkout.missing) return { absent: checkout.missing };
  const meso = readSumoMesoCase(checkout.dir, "scenario1");
  const time = model => median(Array.from({ length: repeats }, () => {
    const started = performance.now();
    runMesoCase(meso, { model });
    return performance.now() - started;
  }));
  const fifo_ms = time("fifo");
  const ltm_ms = time("ltm");
  const ticks = Math.round(meso.duration_s / meso.dt_s);
  return { case_id: meso.id, repeats, ticks, fifo_ms, ltm_ms, ratio: ltm_ms / fifo_ms,
    fifo_us_per_tick: (1000 * fifo_ms) / ticks, ltm_us_per_tick: (1000 * ltm_ms) / ticks };
}

const outDir = dir => (dir.startsWith(".junction-env/") ? envPath(dir) : resolve(dir));

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { out: { type: "string" }, seed: { type: "string", default: "47" } } });
  requireValid(values.out, "usage: node research/meso-ablation.mjs --out DIR [--seed 47]");
  const seed = Number(values.seed);
  requireValid(Number.isSafeInteger(seed), "--seed must be an integer");
  const dir = outDir(values.out);
  mkdirSync(dir, { recursive: true });
  const [git, source] = [await gitInfo(REPO_ROOT), await sourceFingerprint(REPO_ROOT)];
  const startedAt = Date.now();
  const ablation = runMesoAblation({ seed });
  const p5 = stepCost();
  const endedAt = Date.now();
  const ablationPath = join(dir, "ablation.json");
  writeFileSync(ablationPath, `${canonicalJson({ ...ablation, step_cost: p5 })}\n`);
  const meanOf = name => ablation.arms.find(arm => arm.arm === name).mean_travel_s;
  const record = buildResult({
    experimentId: "e-m3", runId: `e-m3/seed-${seed}`, target: { kind: "core", entry: ENTRY, part: "e-m3" },
    parameters: { experiment: "e-m3", seed, arms: ablation.arms.length, core: ablation.core }, seed, status: "done", startedAt, endedAt,
    warnings: p5.absent ? [`P-5 absent: ${p5.absent}`] : [],
    provenance: { git_commit: git.commit, git_dirty: git.dirty, source_sha256: source.sha256, command: [process.execPath, ...process.argv.slice(1)].join(" ") },
    metrics: [
      { name: "measured_speed_mps", value: ablation.measured_speed_mps, unit: "m/s", source: "measureMicroFreeSpeed, full-micro open run (in-sample)" },
      { name: "v3_nominal_error", value: ablation.v3.error, unit: "ratio", source: `${V3_ARM} vs full micro, closure` },
      { name: "v3_nominal_pass", value: ablation.v3.pass ? 1 : 0, unit: "bool", source: "spec §8.4 V3 |error| ≤ 0.05 // target, fixed nominal v_f" },
      { name: "in_sample_calibrated_error", value: ablation.v3_calibrated_in_sample.error, unit: "ratio", source: `${IN_SAMPLE_ARM} vs full micro, closure; v_f in-sample, not a V3 verdict, admissibility pending` },
      { name: "v3_nominal_mean_travel_s", value: meanOf(V3_ARM), unit: "s", source: V3_ARM },
      { name: "in_sample_mean_travel_s", value: meanOf(IN_SAMPLE_ARM), unit: "s", source: IN_SAMPLE_ARM },
      { name: "full_micro_closure_mean_travel_s", value: ablation.full_micro.closure.mean_travel_s, unit: "s", source: "runFullMicroSummary" },
      { name: "fifo_closure_mean_travel_s", value: ablation.fifo.closure.mean_travel_s, unit: "s", source: "runHybridSummary, FIFO default" },
      ...(p5.absent ? [] : [{ name: "p5_step_cost_ratio", value: p5.ratio, unit: "ratio", source: "stepCost, ltm/fifo median wall time on e-m1-case1 (spec §9 P-5)" }]),
    ],
    outputs: [{ kind: "result", path: "ablation.json", sha256: await sha256File(ablationPath) }],
    validity: { level: "unvalidated", basis: null },
  });
  const problems = validateResult(record);
  requireValid(problems.length === 0, `invalid result record: ${problems.join("; ")}`);
  writeFileSync(join(dir, "summary.json"), `${canonicalJson(record)}\n`);
  console.log(`e-m3: ${v3Line(ablation)}, P-5 ${p5.absent ? "absent" : `ratio ${p5.ratio}`} → ${dir}`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
