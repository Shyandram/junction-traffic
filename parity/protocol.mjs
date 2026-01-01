// G15 preregistered protocol (spec §7.3, §8.2, 決定紀錄 Q1/Q6; plan Task 7): δ, seeds, metric definitions, thresholds,
// the closed-loop objective, the retention rule and experiments E1–E3, locked by SHA-256 before any model result exists.
// Nothing here is a model result. protocol.json is written once by `node parity/cli.mjs delta`; it never changes after the
// lock, and every model runner calls loadLockedProtocol() first.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { METRICS } from "./amit-metrics.mjs";
import { CHANNELS_PATH } from "./amit-source.mjs";
import { LEDGER_PATH, ROOT } from "./ledger.mjs";
import { PROBES_PATH } from "./probes.mjs";

export const PROTOCOL_SCHEMA = "g15-protocol-v1";
export const PROTOCOL_PATH = join(ROOT, "research/fixtures/g15/protocol.json");
export const LOCK_PATH = join(ROOT, "research/fixtures/g15/protocol.lock.json");
export const SPEC_PATH = "docs/superpowers/specs/2026-11-24-car-traffic-parity-design.md";
export const PLAN_PATH = "docs/superpowers/plans/2026-11-24-car-parity-p0-p3.md";

/** spec §4 row AMIT A02 (development) and A03 (calibration); δ is computed on these clips only (R3). */
export const DEVELOPMENT_CLIPS = ["A02-01", "A02-02", "A02-03"];
export const DIRECTION_CHECK_CLIPS = ["A03-01", "A03-02", "A03-03"];
export const DELTA_CLIPS = [...DEVELOPMENT_CLIPS, ...DIRECTION_CHECK_CLIPS];

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
export const sha256File = path => sha256(readFileSync(path));
export const deltasSha256 = deltas => sha256(canonicalJson(deltas));

export function protocolSha256(path = PROTOCOL_PATH) {
  return sha256File(path);
}

/**
 * The locked protocol. Throws `G15 protocol is not locked` when protocol.json's bytes differ from the lock, when the data
 * ledger's bytes differ from the lock or from the protocol, when field-probes.json (E1 I3 offsets, E2 S3 gate) or
 * channels.json (the channel count of every run record) differs from the protocol, or when the status is not locked.
 * Paths are injectable so runners can be tested on tampered copies.
 */
export function loadLockedProtocol({ protocolPath = PROTOCOL_PATH, lockPath = LOCK_PATH, ledgerPath = LEDGER_PATH, probesPath = PROBES_PATH,
  channelsPath = CHANNELS_PATH } = {}) {
  const fail = why => new Error(`G15 protocol is not locked: ${why}`);
  let lock;
  let bytes;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8"));
    bytes = readFileSync(protocolPath);
  } catch (error) {
    throw fail(`cannot read the protocol or its lock (${error.code ?? error.message})`);
  }
  if (sha256(bytes) !== lock.protocol_sha256) throw fail("protocol.json differs from protocol.lock.json protocol_sha256");
  const protocol = JSON.parse(bytes.toString("utf8"));
  if (protocol.schema !== PROTOCOL_SCHEMA || protocol.status !== "locked") throw fail(`schema ${protocol.schema}, status ${protocol.status}`);
  const ledgerSha = sha256File(ledgerPath);
  if (ledgerSha !== lock.data_ledger_sha256 || ledgerSha !== protocol.data_ledger_sha256) throw fail("data_ledger_sha256 differs: the data ledger changed after the lock");
  if (sha256File(probesPath) !== protocol.inputs?.field_probes_sha256) throw fail("field-probes.json differs from the protocol");
  if (sha256File(channelsPath) !== protocol.inputs?.channels_sha256) throw fail("channels.json differs from the protocol");
  return protocol;
}

/** The locked δ of suite.metric; throws when the suite or the metric is pending, insufficient or unknown. */
export function requireDelta(protocol, suite, metric) {
  const table = protocol?.deltas?.[suite];
  if (!table) throw new Error(`δ for ${suite}.${metric} is unknown`);
  if (table.status === "pending") throw new Error(`δ for ${suite}.${metric} is pending`);
  const row = table[metric];
  if (!row) throw new Error(`δ for ${suite}.${metric} is unknown`);
  if (row.status !== "locked" || typeof row.value !== "number" || !Number.isFinite(row.value)) throw new Error(`δ for ${suite}.${metric} is ${row.status ?? "pending"}`);
  return row.value;
}

// ---------------------------------------------------------------------------------------------------------------------
// Preregistered content. Every number cites a file:line, a spec/plan section or a fixture, or is labelled assumed.

const FOLLOWING = "leader-braking-v1";
/** Value placeholders inside experiment groups (see VALUE_FORMS): a file reference and the per-run trait seed. */
const RUN_SEED = "$run_seed";
const ref = (from, pointer) => ({ $from: from, pointer });
const SETBACK_FIT = "research/fixtures/g15/setback-fit.json";
const START_FIT = "research/fixtures/g15/start-response-fit.json";

const VALUE_FORMS = {
  "$run_seed": "the trait seed of the run: each seeded run sets it to its run seed (protocol.seeding_rule)",
  "{ $from, pointer }": "the value at JSON pointer `pointer` of the repo file `$from`, read when the manifest is built; Tasks 11, 13 and 17 resolve it, and loadExperiment compares the resolved manifest field against it",
  "{clip} in a pointer": "replaced by the package's clip id before the pointer is resolved (packages.insertion.upstream.offset_m)",
  "null": "the field is unset in the manifest",
  rule: "a named construction (vtype_distribution.rule) whose inputs are the listed references; its meaning is the `basis` text of the group",
};

/** Definitions locked with δ (pre-flight F7). Primary rows gate; secondary rows are reported only and carry no δ. */
const AMIT_DEFINITIONS = {
  headway_w1_s: "W1 between model and field stop-line headways, approach-pooled single file (all channels as one file, gaps of the time-sorted crossings of a cycle), pooled over complete-coverage cycles and over seeds (spec §8.1 ①, §8.2). Spec 決定紀錄 Q6 makes the approach-pooled version primary at every site, holdouts A04–A06 included, until lane-marking positions are surveyed; it supersedes the per-channel wording of spec §8.1 ① and plan R17",
  sub_half_second_share: "|share(model) − share(field)| of approach-pooled stop-line headways below 0.5 s (spec §5.4, §8.1 ②; 決定紀錄 Q6), complete cycles, seeds pooled",
  lead_mae_s: "mean |first_s(model) − first_s(field)| over (cycle, seed) pairs whose field cycle is queued (research/amit-signal-acceptance.mjs:39-43) with a finite first crossing on both sides (spec §8.1 ③)",
  exit_flow_wape_car: "Σ_seeds Σ_windows |m − f| / (n_seeds · Σ f) of car exit-line counts over full 120 s windows (research/amit-holdout.mjs:46-59); the clip's partial final window is excluded (Tasks 4+5 ruling) (spec §8.1 ④). Resampled by cycle-aligned super-blocks (spec 決定紀錄 Q7): runs of lcm(nominal cycle, 120 s) / 120 s whole windows, A02 3, A03 1 (parity/amit-metrics.mjs NOMINAL_CYCLE_S); the error unit stays the 120 s window",
  exit_flow_wape_motorcycle: "as exit_flow_wape_car, motorcycle counts (spec §8.1 ④)",
  travel_time_mae_s: "mean |(exit_s − entry_s)(model) − (exit_s − entry_s)(field)| over trips the field completed, seeds pooled (spec §8.1 ⑤)",
  headway_w1_per_channel_s: "as headway_w1_s with headways differenced within each equal-width channel (plan R5, assumed); reported with per-channel car/motorcycle counts, never gating, no δ (決定紀錄 Q6)",
  sub_half_second_share_per_channel: "as sub_half_second_share with within-channel headways; reported only, no δ (決定紀錄 Q6)",
  headway_median_abs_diff_s: "|median(model) − median(field)| of approach-pooled headways over (cycle, seed) pairs where both sides have at least one interval; the G4 column (research/amit-signal-acceptance.mjs:63-65); reported only",
  stop_distance_w1_m: "W1 of first-vehicle stop distance (front to stop line at pre-green, stopped vehicles) over (cycle, seed) pairs finite on both sides; E2 target; no δ",
  green_to_move_w1_s: "W1 of green-to-sustained-motion time over all paired starts of queued vehicles (plan R17); until Task 15 adds follower starts, the first-vehicle-only fallback: the first stopped vehicle of each red-preceded cycle with motion status paired (pre-flight F7). E3 target; no δ",
  entry_headway_w1_s: "W1 of merged entry-line (12 m) headways per cycle; reported only",
  delayed_admission_share: "assumed: share of model requests never admitted or admitted more than half a step after the request (spec §5.1 entry fidelity); reported only",
  admission_delay_median_s: "assumed: median spawn − request over admitted requests; never-admitted requests are right-censored and counted beside it; reported only",
  entry_speed_mae_mps: "assumed: mean |admitted − field| entry speed over admitted requests with a field entry speed (field_entry_mps, the unclipped AMIT entry speed); ruling 201, fix round 1 of Tasks 8+9; reported only",
};

const ANKENG_METRICS = {
  flow_wape: { unit: "1", block: "5-minute contiguous run, strata days", primary: true, delta: "relative_halfwidth",
    definition: "Σ|sim − obs| / Σ obs of per-station per-minute flow (all lanes summed) over the scored station-minutes (spec §8.1 row 安坑)" },
  speed_mae_kph: { unit: "km/h", block: "5-minute contiguous run, strata days", primary: true, delta: "halfwidth",
    definition: "mean |sim − obs| of the per-station per-minute volume-weighted speed (research/freeway-vd-study.mjs stationSpeed) over station-minutes with both speeds (spec §8.1 row 安坑)" },
};

/** Field statistic each δ bootstraps (R3): what `computeAmitDeltas` / `computeAnkengDeltas` resample. */
const FIELD_STATISTICS = {
  headway_w1_s: "pooled approach-pooled stop-line headway multiset; δ = q0.95 of W1(T(B*), T(B))",
  sub_half_second_share: "share of pooled approach-pooled headways below 0.5 s; δ = half-width",
  lead_mae_s: "mean field first_s over queued cycles; δ = half-width",
  exit_flow_wape_car: "mean full-window car exit count over the windows of whole super-blocks, super-blocks resampled (Q7); δ = half-width / point",
  exit_flow_wape_motorcycle: "mean full-window motorcycle exit count over the windows of whole super-blocks, super-blocks resampled (Q7); δ = half-width / point",
  travel_time_mae_s: "mean field travel time of completed trips; δ = half-width",
  flow_wape: "mean station-minute flow; δ = half-width / point",
  speed_mae_kph: "mean station-minute speed; δ = half-width",
};

function metricTable() {
  return {
    amit: Object.fromEntries(Object.entries(METRICS).map(([name, m]) => [name, { unit: m.unit, block: m.block, resample: m.resample ?? "block",
      primary: m.primary, delta: m.delta, definition: AMIT_DEFINITIONS[name] }])),
    ankeng: ANKENG_METRICS,
  };
}

const SEEDS = {
  stochastic: [42, 43, 44, 45, 46, 47, 48, 49, 50, 51], bootstrap: 42, draws: 10000, restarts: [1, 2, 3],
  basis: "spec §8.2 (seeds 42–51, 10,000 draws, bootstrap seed 42, 3c87ff8:docs/engine-field-validation-results.md:257) and §7.3 (restart seeds {1, 2, 3})",
};

const G4_THRESHOLDS = {
  exit_flow_wape: { value: 0.15, basis: "spec §7.3 and §8.2 (流量 15%); docs/engine-field-validation-results.md:456" },
  lead_mae_s: { value: 0.5, basis: "research/amit-signal-acceptance.mjs:75" },
  headway_median_abs_diff_s: { value: 0.3, basis: "research/amit-signal-acceptance.mjs:80" },
  ankeng_speed_mae_kph: { value: 5, basis: "docs/engine-field-validation-results.md:456 (pre-flight F20; the brief's :1100 is a locator)" },
  note: "G4 thresholds are reported in their own column and never affect a G15 verdict (spec §8.2)",
};

const CLOSED_LOOP_OBJECTIVE = {
  clips: DIRECTION_CHECK_CLIPS,
  formula: "Σ_terms weight · error / scale over the A03 clips (spec §7.3), errors as protocol.metrics.amit",
  weights: "equal: 1/5 per term (spec §7.3, Claude's decision written here before any run)",
  terms: [
    { name: "flow", metrics: ["exit_flow_wape_car", "exit_flow_wape_motorcycle"], combine: "mean of the two classes (Claude's decision: one flow term, both classes equally)", scale: 0.15, weight: 0.2, basis: "spec §7.3 流量 15%" },
    { name: "lead", metrics: ["lead_mae_s"], scale: 0.5, weight: 0.2, basis: "research/amit-signal-acceptance.mjs:75" },
    { name: "headway_median", metrics: ["headway_median_abs_diff_s"], scale: 0.3, weight: 0.2, basis: "research/amit-signal-acceptance.mjs:80" },
    { name: "headway_w1", metrics: ["headway_w1_s"], scale: 0.3, weight: 0.2, basis: "assumed (spec §7.3 時距分布 W1 用 0.3 s，假設)" },
    { name: "travel_time", metrics: ["travel_time_mae_s"], scale: 1, weight: 0.2, basis: "assumed (spec §7.3 旅行時間 1 s，假設)" },
  ],
};

const EXPERIMENT_DEFAULTS = {
  release: "4.3", movement: "A:C", desired_mps: { car: 13, motorcycle: 14 }, following: FOLLOWING,
  basis: {
    release_movement: "docs/engine-field-validation-results.md:188 (lock) and :203 (command)",
    desired_mps: "plan R19: pinned at the A03-01 choice, docs/engine-field-validation-results.md:190; no re-run of the speed grid",
    following: "plan R6: P1–P3 run under leader-braking-v1 with the default leader headway (research/corridor-world.mjs:240-241)",
  },
};

const RETENTION_RULE = {
  id: "R9",
  basis: "spec §5 共通的保留規則; plan R9 and R20; Task 11 retentionVerdict",
  contrast: "candidate − reference on the same clip-stratified block resample (pairedContrast), 10,000 draws, seed 42, each metric on the unit named in protocol.experiments.<E>.contrast_resampling (the unit of its δ; exit flow by cycle-aligned super-blocks, Q7); seeds pooled per spec §8.2",
  retained_when: [
    "target metric: the 95% percentile-interval upper bound U of (candidate − reference), pooled over the development clips A02-01..03, is < 0",
    "every other primary metric (protocol.metrics.amit, primary: true): U ≤ δ (protocol.deltas.amit); a pending or insufficient δ refuses retention",
    "direction check: the target's point estimate (candidate − reference) pooled over A03-01..03 is < 0, the same sign as the A02 improvement",
    "collisions: 0 in every candidate run (plan R8)",
    "parity: JS and native frame SHA-256 equal on the seed-42 runs of every development clip (plan R20)",
  ],
  verdicts: {
    retained: "all conditions hold",
    single_site_effect: "every condition except the A03 direction check holds; not carried forward",
    not_retained: "any other failure",
    insufficient_data: "the target has fewer than 2 blocks in any development clip, or more than 5% null draws (assumed, plan Task 11)",
    diagnostic: "the group has retainable: false; reported, never retained",
  },
};

const SEEDING_RULE = {
  basis: "plan Global Constraints (experiment conventions, docs/superpowers/plans/2026-11-24-car-parity-p0-p3.md:63, citing experiment foundation §5.6) and Task 7 preregistration",
  sumo: "every SUMO group is seeded: seeds 42–51 (protocol.seeds.stochastic), pooled",
  junction: "a Junction group is seeded when its manifest, after inheriting the outcome settings, carries any trait seed (closed_loop.signal_stop_setback_m.seed, closed_loop.queue_start_response.seed); each run then overrides every trait seed with the run seed and runs seeds 42–51. Otherwise it runs once with seed null and is labelled seed-insensitive",
};

const PACKAGES = {
  basis: "pre-flight F13: the package CLI gains --insertion line12|upstream; planRuns and runExperiment key packages by (clip, insertion)",
  key: ["clip", "insertion"],
  command: "node parity/cli.mjs package --clip <clip> --insertion line12|upstream --out DIR",
  insertion: {
    line12: { offset_m: 12, basis: "today's entry line, research/amit-corridor-geometry.mjs:33 (upstreamOffsetM = 12)" },
    upstream: { offset_m: ref("research/fixtures/g15/field-probes.json", "/visibility/{clip}/insertion_offset_m"),
      basis: "plan R18 (field-probes.json pinned by inputs.field_probes_sha256); a vehicle first seen downstream of the line keeps its 12 m entry" },
  },
  sumo: "SUMO groups always use the line12 package: spec §5.1 gives SUMO only departSpeed groups, and SUMO has no I3 counterpart",
};

const branch = (candidates, fallback, outcome) => ({ rule: "chooseSetting", candidates, fallback, outcome,
  chooses: "the retained candidate with the lowest A02 target point estimate; ties to the earlier name in candidates; the fallback when none is retained (pre-flight F11)" });

const clipsBlock = { development_clips: DEVELOPMENT_CLIPS, direction_check_clips: DIRECTION_CHECK_CLIPS };

const UNIT_TEXT = {
  cycle: "one complete-coverage signal cycle",
  trip: "one trip the field completed",
  cycle_super_block: "one cycle-aligned super-block of whole 120 s exit windows (spec 決定紀錄 Q7; parity/amit-metrics.mjs windowSuperBlocks: A02 3 windows, A03 1)",
};

/**
 * The resampling unit of each metric's paired contrast (Task 11 contrastTable, R9 retention, P10 θ), named per metric
 * and equal to the unit its δ resamples (controller ruling, Tasks 6+7 fix round 2). Strata are clips in every case.
 */
function contrastResampling(targets) {
  const names = Object.keys(METRICS).filter(name => METRICS[name].primary || targets.includes(name));
  return {
    basis: "controller ruling (Tasks 6+7 fix round 2): every contrast resamples the same unit as the metric's δ; exit flow resamples the cycle-aligned super-blocks of δ ④ (spec 決定紀錄 Q7); clip-stratified, 10,000 draws, seed 42 (pairedContrast)",
    strata: "clip",
    units: Object.fromEntries(names.map(name => {
      const unit = METRICS[name].resample ?? METRICS[name].block;
      return [name, { unit, metric_unit: METRICS[name].block, description: UNIT_TEXT[unit] }];
    })),
  };
}

const EXPERIMENTS = {
  E1: {
    spec: "§5.1", target: "headway_w1_s", ...clipsBlock, reference: "I0", sumo_reference: "default",
    contrast_resampling: contrastResampling(["headway_w1_s"]),
    target_note: "approach-pooled per spec 決定紀錄 Q6; plan R17's per-channel wording is superseded",
    inherits: { junction: null, sumo: null },
    groups: [
      { name: "I0", engine: "junction", role: "reference", retainable: false, insertion: "line12", closed_loop: { following: FOLLOWING },
        basis: "B1 per plan R6; today's admission (research/corridor-world.mjs:2140)" },
      { name: "I0-B0", engine: "junction", role: "reference_row", retainable: false, insertion: "line12", closed_loop: { following: null },
        basis: "today's A02 setting: no following model (research/amit-calibration.mjs:217); reference row only, not retainable; null means unset" },
      { name: "I1", engine: "junction", role: "candidate", retainable: true, insertion: "line12", closed_loop: { following: FOLLOWING, admission: "demand-speed-v1" },
        basis: "spec §5.1 I1; plan Task 9" },
      { name: "I2", engine: "junction", role: "candidate", retainable: true, insertion: "line12", closed_loop: { following: FOLLOWING, admission: "demand-speed-adaptive-v1" },
        basis: "spec §5.1 I2; plan Task 9" },
      { name: "I3", engine: "junction", role: "candidate", retainable: true, insertion: "upstream", closed_loop: { following: FOLLOWING },
        basis: "spec §5.1 I3; plan Task 10; admission unset" },
      { name: "I4", engine: "junction", role: "diagnostic", retainable: false, insertion: "line12",
        closed_loop: { following: FOLLOWING, admission: "field-replay-oracle-v1", diagnostic_only: true },
        basis: "spec §5.1 I4: the boundary-error bound I4 − I0; never a default, not retainable" },
      { name: "default", engine: "sumo", role: "sumo_reference", retainable: false, insertion: "line12", depart_speed: "request",
        basis: "numeric request departSpeed (research/amit-sumo.mjs:149-151); SUMO defaults otherwise (plan R7)" },
      { name: "depart-max", engine: "sumo", role: "sumo_comparison", retainable: false, insertion: "line12", depart_speed: "max",
        basis: "departSpeed=\"max\" (repo precedent research/ankeng-sumo.py:278)" },
    ],
    branch: branch(["I1", "I2", "I3"], "I0", "research/fixtures/g15/e1-outcome.json"),
  },
  E2: {
    spec: "§5.2", target: "stop_distance_w1_m", ...clipsBlock, reference: "S0", sumo_reference: "default",
    contrast_resampling: contrastResampling(["stop_distance_w1_m"]),
    inherits: {
      junction: "the E1 group named by e1-outcome.json (its closed_loop and insertion)",
      sumo: "E1 SUMO `default`: numeric request departSpeed, line12 package (plan R7: no SUMO optimisation before P8; pre-flight F12)",
    },
    groups: [
      { name: "S0", engine: "junction", role: "reference", retainable: false, closed_loop: { signal_stop_setback_m: 0 }, basis: "spec §5.2 S0: 0 m" },
      { name: "S1", engine: "junction", role: "candidate", retainable: true, closed_loop: { signal_stop_setback_m: 1 }, basis: "spec §5.2 S1: fixed 1 m (SUMO's default jmStoplineGap)" },
      { name: "S2", engine: "junction", role: "candidate", retainable: true,
        closed_loop: { signal_stop_setback_m: { model: "empirical-quantile-v1", seed: RUN_SEED, by_type_m: ref(SETBACK_FIT, "/by_type_m") } },
        basis: "spec §5.2 S2; plan R15: per-class empirical quantiles of A03 paired stop distances (fit allowed on calibration clips only)" },
      { name: "S3", engine: "junction", role: "candidate", retainable: true,
        condition: "runs only if field-probes.json a03_marking.offset_supported === true; otherwise recorded not_applicable",
        closed_loop: { signal_stop_setback_m: { model: "empirical-quantile-v1", seed: RUN_SEED, by_type_m: ref(SETBACK_FIT, "/residual_by_type_m") } },
        site_offset_m: { A02: { car: 0, motorcycle: 0 }, A03: { car: ref("research/fixtures/g15/field-probes.json", "/a03_marking/image_check/A03/box_depth_m"), motorcycle: 0 } },
        basis: "spec §5.2 S3: the marking offset is map geometry (site_offset_m moves the class's stop position upstream) and only the residual is behaviour: residual_by_type_m is the A03 stop-distance sample minus the A03 class offset, fitted by Task 13 like by_type_m. Claude's decision: the A03 offset applies to cars only, because motorcycles may enter the waiting box (field-probes.json a03_marking.distance_check: the A03 motorcycle median is below the box depth); A02's box covers the outer lane only, so A02 carries no offset" },
      { name: "stopgap0", engine: "sumo", role: "sumo_comparison", retainable: false, vtype: { all: { jmStoplineGap: 0 } }, basis: "research/fixtures/amit-sumo-ablation/sumo-variants.json:4 (stopgap0)" },
      { name: "default", engine: "sumo", role: "sumo_reference", retainable: false, basis: "SUMO default jmStoplineGap 1 m (spec §5.2)" },
      { name: "S2", engine: "sumo", role: "sumo_counterpart", retainable: false,
        vtype_distribution: { rule: "setback-members-v1", by_type_m: ref(SETBACK_FIT, "/by_type_m"), attr: "jmStoplineGap", probability: "equal" },
        basis: "per class, one vType member per fitted value with jmStoplineGap = value, at equal probability (plan R7, Task 13)" },
    ],
    branch: branch(["S1", "S2", "S3"], "S0", "research/fixtures/g15/e2-outcome.json"),
  },
  E3: {
    spec: "§5.3", target: "green_to_move_w1_s", ...clipsBlock, reference: "R0", sumo_reference: "default",
    contrast_resampling: contrastResampling(["green_to_move_w1_s"]),
    inherits: {
      junction: "the E1 and E2 groups named by e1-outcome.json and e2-outcome.json",
      sumo: "numeric request departSpeed with the SUMO counterpart of the Junction E2 choice: S0 → stopgap0, S1 → default, S2 → S2, S3 → S2 (pre-flight F12)",
    },
    groups: [
      { name: "R0", engine: "junction", role: "reference", retainable: false, closed_loop: { queue_start_response: null }, basis: "spec §5.3 R0: no start response; null means unset" },
      { name: "R1", engine: "junction", role: "diagnostic", retainable: false, closed_loop: { queue_start_response: ref("research/fixtures/amit-a04-start-response.json", "") },
        basis: "spec §5.3 R1: development comparison only; from a holdout site, so never in a G15 setting (spec §4 row A04)" },
      { name: "R2", engine: "junction", role: "candidate", retainable: true,
        closed_loop: { queue_start_response: { mode: "lognormal-position-v1", seed: RUN_SEED, cells: ref(START_FIT, "/cells"),
          trigger: { speed_mps: 0.15, hold_s: 0.2 } } },
        basis: "spec §5.3 model 1; plan R13 (fit), R14 (trigger, docs/engine-field-validation-results.md:1452)" },
      { name: "default", engine: "sumo", role: "sumo_reference", retainable: false, basis: "SUMO default startupDelay" },
      { name: "R2", engine: "sumo", role: "sumo_counterpart", retainable: false,
        vtype_distribution: { rule: "startup-delay-x-setback-v1", cells: ref(START_FIT, "/cells"), position_group: "1", members_per_class: 10,
          u: "(j + 0.5) / 10 for j = 0..9", attr: "startupDelay", crossed_with: "inherited setback members", probability: "equal" },
        basis: "per class: startupDelay = the position-1 cell's quantile at u, crossed with the inherited E2 SUMO setback members, equal probability (plan R7, Task 17); SUMO's startupDelay is one per-vType delay with no queue position (docs/superpowers/research/2026-11-24-car-following-study.md:69; plan Task 17 reports this limitation)" },
    ],
    deferred: { R3: "R2 plus the EIDM drive-off term waits for P6 (spec §9)" },
    branch: branch(["R2"], "R0", "research/fixtures/g15/e3-outcome.json"),
  },
};

const DELTA_RULE_BASIS = "決定紀錄 Q1; R3. A same-day, clip-stratified (AMIT) or day-stratified (Ankeng) block bootstrap of the field statistic, 10,000 draws, LCG seed 42. Scalar metrics take the half-width of the 95% percentile interval (relative metrics divide it by the full-sample point). W1 metrics take the 95% bootstrap radius q0.95 W1(F*, F): W1(F, F) = 0, so a distance metric has no two-sided interval and the radius is the half-width analogue (pre-flight F6)";

/** spec §8.2 steps 1–5 and §4 rules 5–6, copied so a scorer reads the rule from the lock (Tasks 6+7 review). */
const G15_RULE = {
  basis: "spec §8.2 (判定式) and §4 rules 5–6; spec_sha256 is the spec file the rule was copied from at the lock",
  point_estimate: "θ̂ = M_J,m(B) − M_S,m(B): each engine's error recomputed on the pooled block multiset B, seeds 42–51 pooled per engine",
  interval: "U = the 97.5th percentile of θ over 10,000 clip-stratified block resamples, seed 42 (pairedContrast), each metric on its own resample unit (protocol.delta_rule.blocks)",
  metric_passes: "θ̂ ≤ 0 and U ≤ δ_m (protocol.deltas); a pending or insufficient δ_m makes the metric unscorable, never passed",
  suite_passes: "every applicable primary metric passes and both engines have 0 collisions in the suite",
  g15_passes: [
    "every test, holdout and external-check suite passes, with spec §4 rules 5 and 6 met",
    "the car-only versions pass (spec §8.3)",
    "the public trajectories pass (spec §8.5)",
    "the identifiability report of the chosen Junction model passes: no primary parameter at a bound, restart spread below seed noise; otherwise 'fitted but not identified', not a pass (study §4.8)",
    "until the lane-change comparison is done, G15 may only be reported as 'car-following part passed' (spec §8.6)",
  ],
  coverage: "spec §4 rule 6: AMIT headway needs at least two scorable test sites, at least one a clean holdout (A06); otherwise the AMIT suite is insufficient_data and G15 cannot pass",
  insufficient: {
    basis: "spec §4 rule 5 and pre-flight F5, preregistered for P10 (Tasks 6+7 review)",
    approach: "an A05/A06 approach is scored only if assertScorableApproach(field-probes.json) admits it",
    per_metric: "for each scored (clip, approach) and primary metric: the field must hold at least 2 usable resample units of the metric in that clip (MIN_BLOCKS_PER_STRATUM). A usable unit is one whose field statistic is defined and, for a per-class count metric (exit flow WAPE by class), holds at least one field vehicle of the class; a cycle is usable for headway metrics only with at least one field headway, for lead only when queued with a first crossing; a trip unit is a completed field trip. Otherwise the metric is insufficient_data for that (clip, approach), listed with its reason and denominators, and not scored",
    null_draws: "more than 5% null draws in θ's resample (assumed, the plan Task 11 retention limit) makes the metric insufficient_data; any null draws are reported with their count beside U (pre-flight F5). An insufficient metric never counts as passed, so a suite holding one cannot pass",
    consequence: "by the field-probes.json through-trip counts: at A06-01 D:B (23 cars, 1 motorcycle) the motorcycle exit-flow WAPE has at most one usable window and is insufficient_data; at A06-04 D:B (0 cars, 1 motorcycle) every primary metric is insufficient_data (no headway, at most one usable window per class, one trip)",
  },
};

/** protocol.json from the computed δ and the input hashes. */
export function protocolDocument({ amitDeltas, ankengDeltas, dataLedgerSha256, specSha256, inputs }) {
  return {
    schema: PROTOCOL_SCHEMA, spec: SPEC_PATH, plan: PLAN_PATH, status: "locked",
    seeds: SEEDS,
    data_ledger_sha256: dataLedgerSha256,
    inputs,
    delta_rule: {
      id: "field-bootstrap-v1", basis: DELTA_RULE_BASIS,
      computed_on: [...DELTA_CLIPS.map(clip => `amit-${clip}`), ...inputs.ankeng_days.map(day => day.ledger_id).filter((id, i, all) => all.indexOf(id) === i)],
      field_statistics: FIELD_STATISTICS,
      strata: { amit: "clip", ankeng: "day" },
      blocks: { amit: "each metric's own block kind: complete-coverage cycle, completed trip, and for exit flow a cycle-aligned super-block of whole 120 s windows (spec 決定紀錄 Q7: A02 360 s = 3 windows, A03 120 s = 1; trailing windows that do not fill one are not a block)", ankeng: "full 5-minute contiguous runs; a trailing partial block is not a block" },
      insufficient: "a stratum with fewer than 2 usable blocks, any null draw, or a zero full-sample point of a relative δ gives status insufficient_data with its denominators; requireDelta throws on it (pre-flight F5)",
      diagnostics: "per_clip / per_day rows repeat the rule on one stratum; reported beside the pooled δ, never used (R3, F6)",
    },
    deltas: {
      amit: amitDeltas,
      ankeng: ankengDeltas,
      seattle: { status: "pending", basis: "plan R4: computed and locked before P8/P10 scores it" },
      yingcai: { status: "pending", basis: "plan R4" },
      open_loop_spacing: { status: "pending", basis: "plan R4: public trajectories, P9" },
    },
    g15_rule: { ...G15_RULE, spec: SPEC_PATH, spec_sha256: specSha256 },
    primary_rule: "spec 決定紀錄 Q6: the approach-pooled headway W1 and sub-0.5 s share are primary at every site, holdouts A04–A06 included; per-channel versions are secondary, carry no δ and never gate",
    metrics: metricTable(),
    g4_thresholds: G4_THRESHOLDS,
    closed_loop_objective: CLOSED_LOOP_OBJECTIVE,
    experiment_defaults: EXPERIMENT_DEFAULTS,
    retention_rule: RETENTION_RULE,
    seeding_rule: SEEDING_RULE,
    packages: PACKAGES,
    experiment_value_forms: VALUE_FORMS,
    experiment_group_key: ["engine", "name"],
    experiments: EXPERIMENTS,
  };
}
