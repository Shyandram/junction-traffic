// v0.9 Task 23: the holdout gate, shared parts. Registered before any holdout row was read: docs/superpowers/research/2026-12-09-v09-rules-register.md,
// "T23 登記". Nothing here chooses or fits anything: it gates the data through the ledger helpers with the matching purpose, builds the field run and
// the model package of a clip, runs the three engines (Junction frozen, SUMO calibrated group A, SUMO default) on it, and labels the contrast with the
// K-520 rule of research/v09/confirmation.mjs. No data fragment leaves this module in a committed file: records live in untracked scratch, the
// committed result holds aggregates only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { prepareAmitSignalClip } from "../amit-calibration.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { METRICS } from "../../parity/amit-metrics.mjs";
import { channelsFor, fieldRun, g15PackageScenario, startOptions, validateAmitRun } from "../../parity/amit-run.mjs";
import { AMIT_MOVEMENT, AMIT_RELEASE, STANDING_JITTER_PATH, trajectoryPrefix } from "../../parity/amit-source.mjs";
import { contrastTable } from "../../parity/experiment.mjs";
import { ROOT, loadLedger } from "../../parity/ledger.mjs";
import { assertVerifiedV2 } from "../../parity/ledger-v2.mjs";
import { PROBES_PATH, assertScorableApproach, firstSeenUpstream } from "../../parity/probes.mjs";
import { protocolSha256, requireDelta } from "../../parity/protocol.mjs";
import { PRIMARY, clipErrors, fieldCounts, insufficiencyReasons, k520Label, pooledErrors } from "./confirmation.mjs";
import { candidateOverride } from "./closed-loop-fit.mjs";
import { TERMS, runTerms } from "./objective.mjs";
import { blocks } from "../../parity/amit-metrics.mjs";

export const AMIT_SEEDS = Object.freeze([42, 43, 44, 45, 46, 47, 48, 49, 50, 51]); // K-517 confirmation stage, K-500
export const ENGINES = Object.freeze(["junction", "sumo", "sumo-default"]);
/** The SUMO default reference variant (the E3 job `default`, T14 reference): SUMO's own vType defaults with the stop-line gap off. */
export const SUMO_DEFAULT_VARIANT = Object.freeze({ name: "default", depart_speed: "request", vtype: Object.freeze({ all: Object.freeze({ jmStoplineGap: 0 }) }) });
export const sumoDefaultVariant = () => structuredClone(SUMO_DEFAULT_VARIANT);

const finite = v => typeof v === "number" && Number.isFinite(v);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

// ---- the plan (read from the locked protocol v2, never typed twice) -------------------------------------------------------------------------

/** Pure. The holdout plan of the locked protocol v2 as clip ids (`A06-01`) and ledger ids. */
export function planOf(protocolV2) {
  const plan = protocolV2.holdout_plan;
  const clip = id => id.replace(/^amit-/, "");
  return { labelled: plan.labelled.ledger_ids.map(clip), reportOnly: plan.report_only_used_holdouts.ledger_ids.map(clip),
    suites: { A06: plan.labelled.ledger_ids.map(clip), A04: plan.report_only_used_holdouts.ledger_ids.map(clip).filter(c => c.startsWith("A04")),
      A05: plan.report_only_used_holdouts.ledger_ids.map(clip).filter(c => c.startsWith("A05")) } };
}

// ---- site assumptions of a holdout AMIT clip (registered, T23-5) ----------------------------------------------------------------------

/**
 * Pure. What a holdout AMIT site lacks in the fixtures (channels.json, standing-jitter.json, field-probes visibility cover A02 and A03 only) and the registered
 * stand-ins: one pooled channel (the primary measures pool the approach at every site, channels.json `gating`), the larger of the two development sites'
 * standing-jitter amplitudes, the clip's own start window by the protocol's R18 rule (prepareAmitClip), and no stop-line offset (the A02 convention: no survey).
 */
export function amitSitePlan(jitterDocument = JSON.parse(readFileSync(STANDING_JITTER_PATH, "utf8"))) {
  const amplitudes = Object.values(jitterDocument.sites).map(site => site.jitter_m).filter(finite);
  if (!amplitudes.length) throw new Error("holdout: standing-jitter.json holds no site amplitude");
  return { channels: { count: 1 }, start_rule: { jitter_m: Math.max(...amplitudes), window_m: null }, offset_m: { car: 0, motorcycle: 0 } };
}

export const loadProbes = (path = PROBES_PATH) => JSON.parse(readFileSync(path, "utf8"));

/** Pure. Whether a clip is a probes-gated holdout (A05, A06 rows of field-probes.json). */
export const needsProbes = clip => /^A0[56]-/.test(clip);

/**
 * The data gate of one AMIT clip: the merged ledger (v1 rows and the v2 contamination marks), the matching purpose, every file rehashed; A05 and A06
 * under `score_holdout` also need their A:C approach to be scorable in field-probes.json (the ledger's `conditional` text, probes.mjs assertScorableApproach).
 * Returns the ledger row. A refusal here is a gate error, never a "not scorable" outcome.
 */
export async function gateAmitClip(ledger, clip, purpose, { probes, root = ROOT } = {}) {
  const id = `amit-${clip}`;
  await assertVerifiedV2(ledger, id, purpose, root);
  return ledger.datasets.find(d => d.id === id);
}

/** The scorable-approach gate of a clip (A05, A06 holdouts). Throws "insufficient_data" when the probes mark it unscorable. */
export function scorableGate(clip, purpose, probes) {
  if (purpose === "score_holdout" && needsProbes(clip)) assertScorableApproach(probes ?? loadProbes(), clip, AMIT_MOVEMENT);
}

// ---- field run and package of one clip ------------------------------------------------------------------------------------------------

/** Pure-ish. The model closed_loop override of one Junction run: the frozen candidate, the site's start rule, no stop-line offset (T23-5). */
export function holdoutOverride(base, x, { clip, seed, r0, site }) {
  const closedLoop = candidateOverride(base, x, { clip, seed, r0, startRule: site.start_rule });
  closedLoop.behaviour = { ...closedLoop.behaviour, signal_stop: { ...closedLoop.behaviour.signal_stop, offset_m: { ...site.offset_m } } };
  return closedLoop;
}

/**
 * Builds the field run and the model package of one clip. Order: the ledger gate (throws), the scorable gate, then the data read. Build or validation
 * errors after the gate are returned as `{ scorable: false, error }` (T23: a clip that cannot build is insufficient_data, nothing is substituted).
 * `dir` receives field/<clip>.json and packages/<clip>-line12. `fixtures: true` (rehearsal only) takes the start rule from the per-site fixtures.
 */
export async function prepareAmitClip(clip, { ledger, purpose, dir, protocol, site: given = amitSitePlan(), probes, fixtures = false, root = ROOT }) {
  const site = fixtures ? { ...given, channels: channelsFor(clip.slice(0, 3)) } : given; // rehearsal on a development site: its own channels.json entry
  const dataset = await gateAmitClip(ledger, clip, purpose, { probes, root });
  try { scorableGate(clip, purpose, probes); } catch (error) { return { clip, scorable: false, stage: "probes", error: String(error.message).slice(0, 300) }; }
  let stage = "field";
  try {
    const prefix = trajectoryPrefix(dataset, clip);
    // T23-5: the clip's start window is the protocol's own R18 rule (5th percentile of the first-seen distances, floor 12 m), read through the same gate.
    const window = fixtures ? null : (await firstSeenUpstream(prefix, AMIT_MOVEMENT, { ledger: loadLedger(), purpose })).insertion_offset_m;
    const startRule = fixtures ? null : { jitter_m: site.start_rule.jitter_m, window_m: window };
    const start = fixtures ? startOptions(site.channels, clip) : startOptions(site.channels, clip, { jitterM: startRule.jitter_m, windowM: startRule.window_m });
    const preparedField = await prepareAmitSignalClip(prefix, { release: AMIT_RELEASE, movement: AMIT_MOVEMENT, start });
    const run = fieldRun(preparedField, { dataRole: dataset.role, channels: site.channels });
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 run: ${clip}: ${errors.join("; ")}`);
    stage = "package";
    const prepared = await prepareAmitSignalClip(prefix, { release: AMIT_RELEASE, movement: AMIT_MOVEMENT });
    const defaults = protocol.experiment_defaults;
    const scenario = g15PackageScenario(prepared, { datasetId: dataset.id, insertion: "line12", desiredMps: defaults.desired_mps, protocolSha256: protocolSha256() });
    if (!fixtures) scenario.manifest.closed_loop.study.g15.start_rule = { ...startRule };
    mkdirSync(join(dir, "field"), { recursive: true });
    mkdirSync(join(dir, "packages"), { recursive: true });
    writeFileSync(join(dir, "field", `${clip}.json`), `${JSON.stringify(run)}\n`);
    const manifest = await writeCorridorPackage(scenario, join(resolve(dir), "packages", `${clip}-line12`));
    return { clip, scorable: true, role: dataset.role, field_sha256: sha256(JSON.stringify(run)), start_rule: startRule, manifest };
  } catch (error) {
    return { clip, scorable: false, stage, error: String(error.message).slice(0, 300) };
  }
}

// ---- records and analysis -------------------------------------------------------------------------------------------------------------

export const recordPath = (runs, engine, clip, seed) => join(runs, `${engine}.${clip}.${seed}.json`);
export const readRecord = path => JSON.parse(readFileSync(path, "utf8"));
export const hasRecord = (runs, engine, clip, seed) => existsSync(recordPath(runs, engine, clip, seed));

/** Pure. The K-520 rows of one suite: Junction against SUMO calibrated (labelled), and the same contrast against the SUMO default (information only). */
export function suiteContrast({ fields, runs, protocol, experiment, units, labelled }) {
  const flat = engine => fields.flatMap(f => [...runs[engine].get(f.clip).values()]);
  const main = contrastTable({ fieldRuns: fields, candidate: flat("junction"), reference: flat("sumo"), protocol, experiment });
  const against = contrastTable({ fieldRuns: fields, candidate: flat("junction"), reference: flat("sumo-default"), protocol, experiment });
  const pooled = Object.fromEntries(ENGINES.map(engine => [engine, pooledErrors(fields, flat(engine), units)]));
  const rows = main.filter(row => PRIMARY.includes(row.metric)).map(row => {
    const counts = fieldCounts(fields, row.metric);
    const reasons = insufficiencyReasons(row, counts);
    const info = against.find(r => r.metric === row.metric);
    const own = pooled.junction[row.metric] - pooled.sumo[row.metric];
    return { metric: row.metric, unit: row.unit, theta: row.point, upper: row.interval[1], lower: row.interval[0], delta: row.delta, delta_status: row.delta_status,
      draws: row.draws, null_draws: row.null_draws, blocks_by_clip: row.blocks_by_clip, usable_by_clip: row.usable_by_clip,
      junction_error: pooled.junction[row.metric], sumo_error: pooled.sumo[row.metric], sumo_default_error: pooled["sumo-default"][row.metric],
      theta_recomputed_abs_diff: Math.abs(own - row.point), counts, reasons,
      vs_sumo_default: { theta: info.point, lower: info.interval[0], upper: info.interval[1], note: "information only, no K-520 label" },
      ...(labelled ? k520Label({ theta: row.point, upper: row.interval[1], delta: row.delta, reasons }) : { label: null, sublabel: "report-only suite: no K-520 label" }) };
  });
  return rows;
}

/** G4-aligned terms (K-517 thresholds) of one engine on one suite: mean over clips of the mean over seeds of the per-run error, and the threshold. */
export function suiteTerms({ fields, runs, engine }) {
  const out = {};
  for (const [name, threshold] of Object.entries(TERMS)) {
    const perClip = fields.map(field => {
      const cache = new Map();
      const values = [...runs[engine].get(field.clip).values()].map(run => runTerms(run, field, cache)[name]).map(v => (v === null ? null : v * threshold));
      return values.every(v => v !== null) ? mean(values) : null;
    });
    out[name] = { threshold, value: perClip.every(v => v !== null) ? mean(perClip) : null, null_clips: perClip.filter(v => v === null).length,
      meets_threshold: perClip.every(v => v !== null) ? mean(perClip) <= threshold : null };
  }
  return out;
}

/** Per-clip primary errors of every engine (seeds pooled), aggregates only. */
export function perClipErrors({ fields, runs, units }) {
  return Object.fromEntries(fields.map(field => [field.clip, Object.fromEntries(ENGINES.map(engine => [engine, clipErrors(field, [...runs[engine].get(field.clip).values()], units)]))]));
}

/** Collisions summed over all seeds, per engine. */
export function suiteCollisions({ fields, runs }) {
  return Object.fromEntries(ENGINES.map(engine => [engine, fields.reduce((n, f) => n + [...runs[engine].get(f.clip).values()].reduce((s, r) => s + (r.collisions ?? 0), 0), 0)]));
}

/** Pure. Counts of the K-520 labels of a row list. */
export function labelCounts(rows) {
  const out = { pass: 0, "equivalent-within-δ": 0, worse: 0, insufficient_data: 0 };
  for (const row of rows) if (row.label in out) out[row.label] += 1;
  return out;
}

export { METRICS, blocks, requireDelta };
