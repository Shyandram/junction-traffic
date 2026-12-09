// v0.9 Task 15b: where does the AMIT travel-time error (travel_time_mae_s) come from? A diagnosis, not a fit: nothing here feeds a selection or the frozen point.
//
// Definitions are registered in docs/superpowers/research/2026-12-09-v09-rules-register.md ("T15b 登記", T15b-1 .. T15b-10). In short:
//   trip time T = exit_s - entry_s, where entry_s is the entry-line crossing (12 m upstream of the stop line) and exit_s the exit-line crossing, so the
//   request-to-admission wait is NOT inside T. Trips are matched by agent_id over the field trips with a finite T; a model trip without both crossings is skipped.
//   e_i = T_sim - T_field. Where both engines have a stop-line crossing time (cycles[].crossings, the same source on both sides) and the field has an entry speed,
//   e_i = (b) entry-speed deficit + (c) rest of S1 + (d) S2, an identity. Contributions: abs share mean(sign(e) c_k) / MAE, squared share mean(e c_k) / mean(e^2).
//
// Data: calibration role only (A03-01..03), through the gated loaders as closed-loop-fit.mjs; the committed result holds aggregates, never per-trip rows.
//
// Usage (repository root, Node 24, JUNCTION_CORE_CLI set; heavy calls under flock + thermal-run):
//   node research/v09/travel-time-diagnosis.mjs run --packages DIR --field DIR --dir DE_DIR --out FILE [--stage decomposition|contrast]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { CLIPS, SEEDS, TERMS, candidateOverride, clipObjective, createContext, evaluatedPoints } from "./closed-loop-fit.mjs";

export const L1_M = 12; // upstream_offset_m of the AMIT line12 packages: entry line to stop line (checked against the manifest at run time)
export const V_FLOORS = Object.freeze([1, 0.5, 2]); // T15b-5: 1 m/s is the registered [assumption], 0.5 and 2 the sensitivity
export const FIELD_TIME_SPLIT_S = 10; // post-hoc stratum boundary, an [assumption] used for description only
export const DELAY_TOLERANCE_STEPS = 0.5; // parity/amit-metrics.mjs: delayed when spawn is more than half a step after the request

const finite = v => typeof v === "number" && Number.isFinite(v);
const mean = values => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);
const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const at = q * (sorted.length - 1);
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (at - lo);
};

/** Pure. Absolute stop-line crossing time (s from the clip start) by agent, from the green-window crossings of a run record. */
export function stopCrossings(run) {
  const out = new Map();
  for (const cycle of run.cycles) for (const row of cycle.crossings) {
    if (!out.has(row.agent_id)) out.set(row.agent_id, cycle.green_start_ns / 1e9 + row.t_s);
  }
  return out;
}

const tripTime = trip => (trip && finite(trip.entry_s) && finite(trip.exit_s) ? trip.exit_s - trip.entry_s : null);

/** Pure. Mean over the finite entries of `values`, null when none. */
const meanOf = values => mean(values.filter(finite));

/** Pure. The (b) term of T15b-5 for one trip. */
export const speedDeficit = (vSim, vField, l1 = L1_M, floor = 1) => l1 * (1 / Math.max(vSim, floor) - 1 / Math.max(vField, floor));

/** Pure. The abs and squared contributions of the components in `rows` ({ e, parts: {b, c, d} }). */
export function contributions(rows, keys = ["b", "c", "d"]) {
  if (!rows.length) return { n: 0, mae: null, mean_sq: null, abs: null, sq: null };
  const mae = mean(rows.map(r => Math.abs(r.e)));
  const meanSq = mean(rows.map(r => r.e * r.e));
  const abs = Object.fromEntries(keys.map(k => [k, mean(rows.map(r => Math.sign(r.e) * r.parts[k]))]));
  const sq = Object.fromEntries(keys.map(k => [k, mean(rows.map(r => r.e * r.parts[k]))]));
  return { n: rows.length, mae, mean_sq: meanSq, abs, sq };
}

/**
 * Pure. Post-hoc (register T15b supplement 2): does a late admission pass on to the next request? Over the requests in request order, the share delayed
 * given that the previous request was delayed or on time (never-admitted counts as delayed). A mechanism descriptor, not a judged quantity.
 */
export function delayCascade(admissions, stepS) {
  const ordered = admissions.toSorted((x, y) => x.request_s - y.request_s);
  const late = r => !finite(r.spawn_s) || r.spawn_s - r.request_s > DELAY_TOLERANCE_STEPS * stepS;
  const count = { after_delayed: { n: 0, delayed: 0 }, after_on_time: { n: 0, delayed: 0 } };
  for (let i = 1; i < ordered.length; i++) {
    const bucket = count[late(ordered[i - 1]) ? "after_delayed" : "after_on_time"];
    bucket.n++;
    if (late(ordered[i])) bucket.delayed++;
  }
  return { p_delayed_after_delayed: count.after_delayed.n ? count.after_delayed.delayed / count.after_delayed.n : null,
    p_delayed_after_on_time: count.after_on_time.n ? count.after_on_time.delayed / count.after_on_time.n : null, n_after_delayed: count.after_delayed.n, n_after_on_time: count.after_on_time.n };
}

/**
 * Pure. One cell (a clip run of one seed): the matched trips, the unmatched count by reason, the error summary, the registered decomposition on the
 * subset G, the sensitivity to the speed floor and the strata. `run` is the model run record, `fieldRun` the field run, `l1` the entry-to-stop distance.
 */
export function decomposeCell({ run, fieldRun, l1 = L1_M, stepS }) {
  const fieldTrips = new Map(fieldRun.trips.map(t => [t.agent_id, t]));
  const modelTrips = new Map(run.trips.map(t => [t.agent_id, t]));
  const admissions = new Map(run.admissions.map(a => [a.agent_id, a]));
  const stopsSim = stopCrossings(run);
  const stopsField = stopCrossings(fieldRun);
  const keys = blocks(fieldRun, "trip");
  const unmatched = { not_admitted: 0, no_entry_crossing: 0, not_exited: 0 };
  const matched = [];
  for (const key of keys) {
    const f = fieldTrips.get(key);
    const m = modelTrips.get(key);
    if (!m) { unmatched[admissions.get(key)?.spawn_s === null || admissions.get(key) === undefined ? "not_admitted" : "no_entry_crossing"]++; continue; }
    if (tripTime(m) === null) { unmatched.not_exited++; continue; }
    const adm = admissions.get(key);
    const delayed = adm && finite(adm.spawn_s) && finite(adm.request_s) ? adm.spawn_s - adm.request_s > DELAY_TOLERANCE_STEPS * stepS : null;
    const tSim = tripTime(m);
    const tField = tripTime(f);
    // Post-hoc identity (register, T15b supplement): the field clock starts at the request (the request time is the field entry crossing), so
    // e = e_req - a with a = entry_sim - request (admission wait inside the model's pending queue + one tick) and e_req = (exit_sim - request) - T_field.
    const a = adm && finite(adm.request_s) ? m.entry_s - adm.request_s : null;
    const row = { id: key, type: m.type, e: tSim - tField, tSim, tField, delayed, adm, a, eReq: a === null ? null : tSim - tField + a, entrySim: m.entry_s, entryField: f.entry_s,
      s1Sim: stopsSim.has(key) ? stopsSim.get(key) - m.entry_s : null, s1Field: stopsField.has(key) ? stopsField.get(key) - f.entry_s : null,
      s2Sim: stopsSim.has(key) ? m.exit_s - stopsSim.get(key) : null, s2Field: stopsField.has(key) ? f.exit_s - stopsField.get(key) : null };
    matched.push(row);
  }
  const summary = rows => ({ n: rows.length, mae: meanOf(rows.map(r => Math.abs(r.e))), bias: meanOf(rows.map(r => r.e)),
    mean_t_sim: meanOf(rows.map(r => r.tSim)), mean_t_field: meanOf(rows.map(r => r.tField)),
    mean_a_s: meanOf(rows.map(r => r.a)), mean_e_req_s: meanOf(rows.map(r => r.eReq)), mae_e_req_s: meanOf(rows.map(r => (finite(r.eReq) ? Math.abs(r.eReq) : null))),
    q10: quantile(rows.map(r => r.e), 0.1), q50: quantile(rows.map(r => r.e), 0.5), q90: quantile(rows.map(r => r.e), 0.9) });
  const inG = r => r.s1Sim !== null && r.s1Field !== null && r.s2Sim !== null && r.s2Field !== null && finite(r.adm?.admitted_mps) && finite(r.adm?.field_entry_mps);
  const G = matched.filter(inG);
  const decomposition = floor => contributions(G.map(r => {
    const b = speedDeficit(r.adm.admitted_mps, r.adm.field_entry_mps, l1, floor);
    const d1 = r.s1Sim - r.s1Field;
    const d2 = r.s2Sim - r.s2Field;
    return { e: r.e, parts: { b, c: d1 - b, d: d2 } };
  }));
  const bySubset = pick => summary(matched.filter(pick));
  const stratum = pick => {
    const rows = matched.filter(pick);
    return { ...summary(rows), mean_admitted_mps: meanOf(rows.map(r => r.adm?.admitted_mps)), mean_field_entry_mps: meanOf(rows.map(r => r.adm?.field_entry_mps)),
      mean_entry_offset_s: meanOf(rows.map(r => r.entrySim - r.entryField)), mean_spawn_to_entry_s: meanOf(rows.map(r => (finite(r.adm?.spawn_s) ? r.entrySim - r.adm.spawn_s : null))) };
  };
  const admitted = run.admissions.filter(a => finite(a.spawn_s));
  return {
    field_trips: keys.length, matched: matched.length, unmatched,
    total: summary(matched),
    subset_g: { n: G.length, share_of_matched: matched.length ? G.length / matched.length : null, ...summary(G),
      mean_s1_sim: meanOf(G.map(r => r.s1Sim)), mean_s1_field: meanOf(G.map(r => r.s1Field)), mean_s2_sim: meanOf(G.map(r => r.s2Sim)), mean_s2_field: meanOf(G.map(r => r.s2Field)),
      mean_b: meanOf(G.map(r => speedDeficit(r.adm.admitted_mps, r.adm.field_entry_mps, l1, 1))) },
    decomposition: Object.fromEntries(V_FLOORS.map(floor => [`floor_${floor}`, decomposition(floor)])),
    admission: { requests: run.admissions.length, admitted: admitted.length, delayed_share: admitted.length ? admitted.filter(a => a.spawn_s - a.request_s > DELAY_TOLERANCE_STEPS * stepS).length / admitted.length : null,
      mean_delay_s: meanOf(admitted.map(a => a.spawn_s - a.request_s)), mean_admitted_mps: meanOf(admitted.map(a => a.admitted_mps)) },
    by_type: Object.fromEntries([...new Set(matched.map(r => r.type))].sort().map(t => [t, stratum(r => r.type === t)])),
    by_admission: { on_time: stratum(r => r.delayed === false), delayed: stratum(r => r.delayed === true) },
    by_subset: { all: bySubset(() => true) },
    cascade: delayCascade(run.admissions, stepS),
    // Post-hoc (register T15b supplement): the identity e = e_req - a on all matched trips, and the split by the field's own trip time (10 s: about twice the free-flow time).
    lag_identity: contributions(matched.filter(r => r.a !== null).map(r => ({ e: r.e, parts: { a: -r.a, req: r.eReq } })), ["a", "req"]),
    by_field_time: { le_10s: stratum(r => r.tField <= FIELD_TIME_SPLIT_S), gt_10s: stratum(r => r.tField > FIELD_TIME_SPLIT_S) },
  };
}

// ---- aggregation over cells (equal weights, T15b-2) ------------------------------------------------------------------------------------------

/** Pure. Mean of the finite numeric leaves at the same path over several same-shaped objects; `n` fields sum. */
export function averageTree(objects) {
  const first = objects.find(o => o !== null && o !== undefined);
  if (first === undefined) return null;
  if (typeof first === "number") {
    return meanOf(objects);
  }
  if (first === null || typeof first !== "object") return first;
  const keys = [...new Set(objects.flatMap(o => (o && typeof o === "object" ? Object.keys(o) : [])))];
  return Object.fromEntries(keys.map(k => [k, averageTree(objects.map(o => (o ? o[k] : null)))]));
}

/** Pure. The shares of an averaged contribution tree: abs and squared shares of b, c, d (they sum to 1 by the identity). */
export function shares(decomp) {
  if (!decomp || !finite(decomp.mae)) return null;
  const abs = Object.fromEntries(Object.entries(decomp.abs).map(([k, v]) => [k, v / decomp.mae]));
  const sq = Object.fromEntries(Object.entries(decomp.sq).map(([k, v]) => [k, v / decomp.mean_sq]));
  return { abs, sq };
}

/** Pure. Abs and squared shares of the lag identity e = e_req - a (they sum to one each). */
export function lagShares(identity) {
  if (!identity || !finite(identity.mae)) return null;
  return { abs: Object.fromEntries(Object.entries(identity.abs).map(([k, v]) => [k, v / identity.mae])), sq: Object.fromEntries(Object.entries(identity.sq).map(([k, v]) => [k, v / identity.mean_sq])) };
}

/** Pure. The registered verdict on one component (T15b-7) from the pooled shares and the per-clip abs shares. */
export function classify(component, pooled, perClip) {
  const absShare = pooled.abs[component];
  const sqShare = pooled.sq[component];
  const largestEverywhere = perClip.every(s => Object.entries(s.abs).every(([k, v]) => k === component || s.abs[component] >= v));
  if (absShare >= 0.5 && sqShare >= 0.5 && largestEverywhere) return "main cause";
  if (largestEverywhere || Object.entries(pooled.abs).every(([k, v]) => k === component || absShare >= v)) return absShare >= 0.25 ? "largest but not main cause" : "largest but minor";
  if (absShare >= 0.25) return "important";
  return "minor";
}

/** Pure. Pooled and per-clip views of a list of cells ({ clip, seed, cell }). */
export function aggregate(cells) {
  const clips = [...new Set(cells.map(c => c.clip))];
  const perClip = Object.fromEntries(clips.map(clip => [clip, averageTree(cells.filter(c => c.clip === clip).map(c => c.cell))]));
  const pooled = averageTree(cells.map(c => c.cell));
  const view = tree => (tree ? { total: tree.total, matched: tree.matched, unmatched: tree.unmatched, subset_g: tree.subset_g, decomposition: tree.decomposition, shares: Object.fromEntries(Object.entries(tree.decomposition).map(([k, v]) => [k, shares(v)])), admission: tree.admission, by_type: tree.by_type, by_admission: tree.by_admission, by_field_time: tree.by_field_time, cascade: tree.cascade, lag_identity: tree.lag_identity, lag_shares: lagShares(tree.lag_identity) } : null);
  const pooledView = view(pooled);
  const clipViews = Object.fromEntries(clips.map(clip => [clip, view(perClip[clip])]));
  const main = pooledView?.shares?.floor_1 ? Object.fromEntries(["b", "c", "d"].map(k => [k, classify(k, pooledView.shares.floor_1, clips.map(clip => clipViews[clip].shares.floor_1))])) : null;
  return { pooled: pooledView, per_clip: clipViews, verdict_by_component: main };
}

// ---- running ----------------------------------------------------------------------------------------------------------------------------------

/** One clip run for a candidate with an optional core admission switch; returns the run record, the six objective terms and the reporting metrics. */
export async function runCell(ctx, clipRow, x, seed, { neutral, admission = null }) {
  const closedLoop = candidateOverride(ctx.base, x, { clip: clipRow.clip, seed, r0: clipRow.r0, neutral });
  if (admission) {
    closedLoop.admission = admission;
    if (admission === "field-replay-oracle-v1") closedLoop.diagnostic_only = true;
  }
  const t0 = performance.now();
  const run = await junctionCppRun(clipRow.manifest, { variant: "R0", seed: null, closedLoop, behaviourLegacy: "off" });
  const names = [...TERMS.map(t => t.metric), "delayed_admission_share", "admission_delay_median_s", "entry_speed_mae_mps"];
  const metrics = Object.fromEntries(names.map(name => [name, METRICS[name].error([run], clipRow.fieldRun, METRICS[name].block ? blocks(clipRow.fieldRun, METRICS[name].block) : [])]));
  return { run, metrics, objective: clipObjective(metrics), seconds: (performance.now() - t0) / 1000, collisions: run.collisions, safety_brakes: run.safety_brakes, stepS: run.step_ns / 1e9 };
}

/** Pure. The candidate score f = min over seeds of the mean over clips (K-517), from cells of one point and mode. */
export function scoreOf(cells) {
  const seeds = [...new Set(cells.map(c => c.seed))];
  const perSeed = seeds.map(seed => mean(cells.filter(c => c.seed === seed).map(c => c.objective.sum)));
  return { per_seed: perSeed, f: Math.min(...perSeed) };
}

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const readStart = () => JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
const writeJson = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`); };

/** The registered runs (T15b-1, T15b-9): [point, mode] pairs. */
export const STAGES = Object.freeze({
  decomposition: [["P0", null], ["P1", null]],
  contrast: [["P0", "demand-speed-v1"], ["P0", "field-replay-oracle-v1"], ["P1", "demand-speed-v1"]],
  // T15b-2 (register "T15b-2 登記"): the `upstream` package (G15 I3), same core setting as R0, plus the demand-speed-v1 row as side information.
  upstream: [["P0", null, "upstream"], ["P1", null, "upstream"], ["P0", "demand-speed-v1", "upstream"], ["P1", "demand-speed-v1", "upstream"]],
});

async function main(argv) {
  const [command, ...rest] = argv;
  if (command !== "run") { console.error("usage: node research/v09/travel-time-diagnosis.mjs run --packages DIR --field DIR --dir DE_DIR --out FILE [--stage decomposition|contrast|upstream] [--upstream-packages DIR]"); return 2; }
  const stage = flag(rest, "--stage", "decomposition");
  if (!STAGES[stage]) throw new Error(`unknown stage ${stage}`);
  const ctx = createContext({ packages: resolve(flag(rest, "--packages")), field: resolve(flag(rest, "--field")), startResult: readStart() });
  const best1 = evaluatedPoints(resolve(flag(rest, "--dir")), 1)[0];
  const points = { P0: { label: "T15 neutral control (parameter set v1, uncalibrated)", x: ctx.x0, neutral: true }, P1: { label: "T15 restart 1 best", x: best1.x, neutral: false, f_logged: best1.f } };
  const out = { schema: `v09-t15b-${stage}-v1`, stage, seeds: SEEDS, clips: CLIPS, l1_m: L1_M, v_floors: V_FLOORS, points: {} };
  for (const [name, admission, packageSet] of STAGES[stage]) {
    const cells = [];
    for (const seed of SEEDS) for (const baseRow of ctx.clips) {
      // The `upstream` set is built by `parity/cli.mjs package --insertion upstream` into --upstream-packages; the field run and the core setting are the same.
      const clipRow = packageSet === "upstream" ? { ...baseRow, manifest: join(resolve(flag(rest, "--upstream-packages")), `${baseRow.clip}-upstream`, "manifest.json") } : baseRow;
      const r = await runCell(ctx, clipRow, points[name].x, seed, { neutral: points[name].neutral, admission });
      const manifest = JSON.parse(readFileSync(clipRow.manifest, "utf8"));
      const l1 = manifest.closed_loop.study.monitoring.upstream_offset_m;
      if (l1 !== L1_M) throw new Error(`${clipRow.clip}: upstream_offset_m ${l1} is not the registered ${L1_M}`);
      cells.push({ clip: clipRow.clip, seed, cell: decomposeCell({ run: r.run, fieldRun: clipRow.fieldRun, stepS: r.stepS }), metrics: r.metrics, objective: r.objective,
        collisions: r.collisions, safety_brakes: r.safety_brakes });
    }
    const key = `${admission ?? "R0"}${packageSet ? `@${packageSet}` : ""}`;
    out.points[name] = out.points[name] ?? { ...points[name], x: points[name].x, modes: {} };
    out.points[name].modes[key] = { score: scoreOf(cells), terms_mean: averageTree(cells.map(c => c.objective.terms)), metrics_mean: averageTree(cells.map(c => c.metrics)),
      per_cell_travel_time_mae_s: cells.map(c => ({ clip: c.clip, seed: c.seed, travel_time_mae_s: c.metrics.travel_time_mae_s })), ...aggregate(cells.map(c => ({ clip: c.clip, seed: c.seed, cell: c.cell }))),
      collisions: cells.reduce((s, c) => s + c.collisions, 0), safety_brakes: cells.reduce((s, c) => s + c.safety_brakes, 0) };
  }
  writeJson(resolve(flag(rest, "--out")), out);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = await main(process.argv.slice(2));
