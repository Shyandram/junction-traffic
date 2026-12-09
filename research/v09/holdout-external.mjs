// v0.9 Task 23: the two external checks (report-only; no K-520 label, no v1 delta: T22-2). Registered before any holdout row was read ("T23 登記").
// Seattle I-5 closure (ledger row seattle-2011) and Taichung Yingcai C01 (ledger row yingcai-c01) run through their existing runners, once each:
// Junction = the C++ core CLI with the frozen behaviour set (research/v09/core-world.mjs feeds the runner's world loop); SUMO frozen = the frozen car (and, at Yingcai, motorcycle)
// vType attributes; SUMO default = the runner's own vType values (the repo's comparator setting; not SUMO's library default, see the register).
//
//   node research/v09/holdout-run.mjs seattle --dir DIR [--demand FILE --field FILE]   (the two files only for the synthetic rehearsal: they skip the gate and the data read)
//   node research/v09/holdout-run.mjs yingcai --dir DIR
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { assertVerifiedV2, loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { ROOT } from "../../parity/ledger.mjs";
import { ankengBehaviourSet } from "./closed-loop-ankeng.mjs";
import { candidateOverride, loadBase } from "./closed-loop-fit.mjs";
import { createCoreWorld } from "./core-world.mjs";
import { loadFrozen } from "./frozen-params.mjs";
import { variantOf } from "./sumo-calibrate.mjs";

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
export const JUNCTION_SEED = 42; // T19-2, T16b-9: the scene has no seed-dependent trait; the sampler seed of the behaviour set is 42
export const SEATTLE_CASES = Object.freeze(["open", "one", "two"]);
export const SEATTLE_INCIDENT = "175848";

/** Pure. The SUMO vType attribute overrides of the frozen vector for one class: the five car-following attributes (+ startupDelay and jmStoplineGap when `signals`). */
export function frozenVtype(x, type, { signals }) {
  const row = variantOf(x, "frozen").vtype[type];
  const keep = ["tau", "accel", "decel", "minGap", "sigma", ...(signals ? ["startupDelay", "jmStoplineGap"] : [])];
  return Object.fromEntries(keep.map(name => [name, row[name]]));
}

/** The Junction closed_loop addition of the frozen configuration for a scene without signal blocks (Seattle, Ankeng, Puding: behaviour_set only, T16b-9/T19-3). */
export function frozenClosedLoop(base, x, seed = JUNCTION_SEED) {
  return { following: "leader-braking-v1", behaviour_set: ankengBehaviourSet(base, x, seed) };
}

const sh = (file, args, options = {}) => execFileSync(file, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });

export async function seattleCommand(argv) {
  const dir = resolve(flag(argv, "--dir"));
  mkdirSync(dir, { recursive: true });
  const synthetic = flag(argv, "--demand") && flag(argv, "--field");
  const frozen = loadFrozen();
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = loadBase(start);
  const t0 = performance.now();
  let fieldPath = join(dir, "field.json");
  let demandPath = join(dir, "demand.json");
  if (synthetic) { fieldPath = resolve(flag(argv, "--field")); demandPath = resolve(flag(argv, "--demand")); } else {
    // The gate first: the v2 merged ledger, purpose score_holdout, every file rehashed. A refusal throws here, before any file is parsed.
    await assertVerifiedV2(loadLedgerV2(), "seattle-2011", "score_holdout", ROOT);
    const data = join(ROOT, ".junction-env/data/seattle-2011");
    if (!existsSync(fieldPath)) writeFileSync(fieldPath, sh("python", [join(ROOT, "research/engine-field-seattle-closure.py"), data, join(data, "2011-10-26_to_2011-10-31.zip"), SEATTLE_INCIDENT,
      "--prior-week-zip", join(data, "2011-10-22-from-publisher.zip")]));
    if (!existsSync(demandPath)) writeFileSync(demandPath, sh("node", [join(ROOT, "research/engine-field-seattle-trial.mjs"), "demand", fieldPath]));
  }
  const demand = JSON.parse(readFileSync(demandPath, "utf8"));
  const { simulate } = await import("../engine-field-seattle-trial.mjs");
  const runs = [];
  for (const name of SEATTLE_CASES) {
    const out = join(dir, `junction-frozen-${name}.json`);
    if (!existsSync(out)) {
      const result = await simulate(demand, name, undefined, { closedLoop: frozenClosedLoop(base, frozen.junction.x), backend: "junction-cpp-cli",
        makeWorld: scene => createCoreWorld(scene, join(dir, `work-${name}`)) });
      writeJson(out, { ...result, engine_setting: "junction frozen (C++ core CLI, behaviour_set of restart-1-rank-1)" });
    }
    runs.push(out);
  }
  const overrides = join(dir, "sumo-frozen-overrides.json");
  writeJson(overrides, frozenVtype(frozen.sumo.x, "car", { signals: false }));
  for (const [setting, extra] of [["frozen", ["--vtype-overrides", overrides]], ["default", []]]) {
    for (const name of SEATTLE_CASES) {
      const out = join(dir, `sumo-${setting}-${name}.json`);
      if (!existsSync(out)) {
        const result = JSON.parse(sh("python", [join(ROOT, "research/engine-field-seattle-sumo.py"), demandPath, join(dir, `sumo-${setting}-${name}-work`), name, ...extra]));
        writeJson(out, { ...result, engine_setting: setting === "frozen" ? "SUMO calibrated, group A (frozen car vType)" : "SUMO runner default (existing runner vType)" });
      }
      runs.push(out);
    }
  }
  const scored = sh("python", [join(ROOT, "research/engine-field-seattle-score.py"), fieldPath, demandPath, ...runs]);
  writeFileSync(join(dir, "score.json"), scored);
  process.stdout.write(`${JSON.stringify({ done: true, runs: runs.length, seconds: (performance.now() - t0) / 1000 })}\n`);
  return 0;
}

// ---- Yingcai C01 ------------------------------------------------------------------------------------------------------------------------------

/** Pure. The movement-level WAPE of one engine: sum |crossed PCU - surveyed PCU| over the movements, divided by the surveyed total. */
export function movementWape(movements, crossedKey) {
  const total = movements.reduce((sum, row) => sum + row.requested_pcu, 0);
  const error = movements.reduce((sum, row) => sum + Math.abs(row[crossedKey] - row.requested_pcu), 0);
  return total > 0 ? error / total : null;
}

/** The Junction closed_loop addition of the frozen configuration at a signalised site: behaviour_set plus the setback and the start response (the nine fitted values). */
export function frozenSignalClosedLoop(base, x, { seed = JUNCTION_SEED, startRule }) {
  const full = candidateOverride(base, x, { clip: null, seed, r0: { following: "leader-braking-v1" }, startRule });
  full.behaviour = { ...full.behaviour, signal_stop: { ...full.behaviour.signal_stop, offset_m: { car: 0, motorcycle: 0 } } };
  return full;
}

/** Registered stand-in for the start window of C01 (T23-9): the lane length of the scenario (70 m, arterial approach lanes), and the larger development jitter. */
export const YINGCAI_START_WINDOW_M = 70;

export async function yingcaiCommand(argv) {
  const dir = resolve(flag(argv, "--dir"));
  mkdirSync(dir, { recursive: true });
  await assertVerifiedV2(loadLedgerV2(), "yingcai-c01", "score_holdout", ROOT); // the gate first: v2 merged ledger, score_holdout, every file rehashed
  const frozen = loadFrozen();
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = loadBase(start);
  const { amitSitePlan } = await import("./holdout.mjs");
  const startRule = { jitter_m: amitSitePlan().start_rule.jitter_m, window_m: YINGCAI_START_WINDOW_M };
  const { loadYingcaiInputs } = await import("../yingcai-turn-demand.mjs");
  const { YINGCAI_FLEET_CASES, loadCorridorClassCounts, prepareMixedYingcai, runMixedYingcai } = await import("../yingcai-mixed-traffic.mjs");
  const { compareMixedYingcai } = await import("../yingcai-mixed-sumo.mjs");
  const { loadYingcaiSumoTools, runSumoCase } = await import("../yingcai-sumo.mjs");
  const [data, fleet, tools] = await Promise.all([loadYingcaiInputs(), loadCorridorClassCounts(), loadYingcaiSumoTools({})]);
  const outPath = join(dir, "yingcai.json");
  const doc = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : { schema: "v09-t23-yingcai-v1", versions: tools.versions, cases: {} };
  const typeOverrides = { car: frozenVtype(frozen.sumo.x, "car", { signals: true }), motorcycle: frozenVtype(frozen.sumo.x, "motorcycle", { signals: true }) };
  const closedLoop = { ...frozenSignalClosedLoop(base, frozen.junction.x, { startRule }) };
  for (const period of ["am", "pm"]) for (const station of YINGCAI_FLEET_CASES) {
    const key = `${period}-${station}`;
    if (doc.cases[key]) continue;
    const input = prepareMixedYingcai(data, fleet, period, station);
    const t0 = performance.now();
    const scenario = { ...input.scenario, manifest: { ...input.scenario.manifest, closed_loop: { ...input.scenario.manifest.closed_loop, ...closedLoop } } };
    const world = await createCoreWorld(scenario, join(dir, `work-${key}`));
    let junction;
    try { junction = runMixedYingcai(input, { world }); } finally { world.close(); }
    const sumoFrozen = await runSumoCase(input, join(dir, `${key}-sumo-frozen`), tools.binaries, { typeOverrides });
    const sumoDefault = await runSumoCase(input, join(dir, `${key}-sumo-default`), tools.binaries);
    const frozenPair = compareMixedYingcai(input, junction, sumoFrozen);
    const defaultPair = compareMixedYingcai(input, junction, sumoDefault);
    const row = pair => ({ requested_pcu: pair.requested_pcu, requested_vehicles: pair.requested_vehicles, movements: pair.movements.length,
      junction: { crossed_pcu: pair.junction.crossed_pcu, movement_wape: movementWape(pair.movements, "junction_crossed_pcu"), waiting_to_enter_at_peak_end: pair.junction.waiting_to_enter_at_peak_end },
      sumo: { crossed_pcu: pair.sumo.crossed_pcu, movement_wape: movementWape(pair.movements, "sumo_crossed_pcu"), waiting_to_enter_at_peak_end: pair.sumo.waiting_to_enter_at_peak_end, collisions: pair.sumo_collisions } });
    doc.cases[key] = { period, fleet_case: station, seconds: (performance.now() - t0) / 1000, demand_sha256: frozenPair.demand_sha256,
      junction_overlapping_frames: frozenPair.junction_overlapping_frames, junction_swept_overlaps: frozenPair.junction_swept_overlaps,
      vs_sumo_calibrated: row(frozenPair), vs_sumo_default: row(defaultPair) };
    writeJson(outPath, doc);
  }
  process.stdout.write(`${JSON.stringify({ done: true, cases: Object.keys(doc.cases).length })}\n`);
  return 0;
}
