// v0.8 T4 driver (register rows K-446 to K-453): runs the Junction arms and the SUMO arms of S1..S6 once each, saves every run, and
// builds the pair tables. Verdicts come from judge.mjs only. Modes:
//   plumbing  (K-452): 600 s cases, checks that every arm runs and conserves; no metric value is printed or saved.
//   formal    (K-449): 3600 s cases, one run per case and arm; the numbers are saved for the report.
// Usage: node research/v08/meso-vs-sumo.mjs --mode plumbing|formal --case S1 [--arms a,b] --out <dir>
//        node research/v08/meso-vs-sumo.mjs --mode formal --aggregate --out <dir> --report <json>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { runMesoCase } from "../meso-case-run.mjs";
import { outflowSeries } from "../meso-metrics.mjs";
import { locateSumo } from "../meso-references.mjs";
import { FD_K400 } from "./ctm-analytic.mjs";
import { judgePair, loadTolerances, negativeControlStatus, nonVacuous, pairMetrics } from "./judge.mjs";
import { runCpp } from "./meso-cpp.mjs";
import { mesoCase, SCENARIO_IDS } from "./meso-synthetic-cases.mjs";
import { parseEdgeData, parseSummaryLast, parseTripinfo, readbackCheck, runSumo, slowTrip } from "./sumo-synthetic.mjs";

export const DT_S = 0.01; // K-401 / K-432: the comparison step
export const PLUMBING_S = 600; // K-452

const JUNCTION_ARMS = ["cpp-ltm", "cpp-ltm-holes-off", "cpp-ltm-speeds-fifo", "cpp-ltm-overtaking", "js-fifo"];
export const CASE_ARMS = {
  S1: ["cpp-ltm", "cpp-ltm-holes-off", "js-fifo", "sumo-meso-ltm", "sumo-meso", "sumo-micro"],
  S2: ["cpp-ltm", "js-fifo", "sumo-meso-ltm", "sumo-meso", "sumo-micro"],
  S3: ["cpp-ltm", "js-fifo", "sumo-meso-ltm", "sumo-meso", "sumo-micro"],
  S4: ["cpp-ltm", "sumo-meso-ltm", "sumo-meso", "sumo-micro"],
  S5: ["cpp-ltm", "js-fifo", "sumo-meso-ltm", "sumo-meso", "sumo-micro"],
  S6: ["cpp-ltm", "cpp-ltm-speeds-fifo", "cpp-ltm-overtaking", "js-fifo", "sumo-meso-ltm", "sumo-meso", "sumo-meso-ltm-overtaking"],
};
// K-450: the congested sections whose outflow is the bottleneck discharge, and the reference as a multiple of C.
const DISCHARGE = { S1: { sections: ["A4"], factor: 1 }, S2: { sections: ["L3"], factor: 45 / 90 }, S3: { sections: ["P1", "P2"], factor: 1 },
  S4: { sections: ["E2"], factor: 30 / 90 }, S5: { sections: ["T1"], factor: 2 } };

const isSumo = (arm) => arm.startsWith("sumo-");
const caseOf = (id, duration_s) => mesoCase(id, { dt_s: DT_S, ...(duration_s === undefined ? {} : { duration_s }) });

// K-453: the S6 variants of the Junction arms (speed classes by the same rule SUMO's vType uses; overtaking on O1 and O2).
function withSpeeds(meso, { overtaking }) {
  const t = loadTolerances().overtaking;
  return {
    ...meso,
    sections: meso.sections.map((s) => (overtaking && ["O1", "O2"].includes(s.id) ? { ...s, overtaking: true } : s)),
    demand: { ...meso.demand, trips: meso.demand.trips.map((trip) => ({ ...trip, desired_mps: slowTrip(trip.id) ? t.slow_desired_mps : t.fast_desired_mps })) },
  };
}

function runJunction(arm, id, meso) {
  if (arm === "js-fifo") {
    const r = runMesoCase(meso, { model: "fifo" });
    return r.expressible ? { series: r.series, trips: r.trips, conserved: true, extra: {} } : { skipped: r.reason };
  }
  const input = arm === "cpp-ltm-speeds-fifo" ? withSpeeds(meso, { overtaking: false }) : arm === "cpp-ltm-overtaking" ? withSpeeds(meso, { overtaking: true }) : meso;
  const r = runCpp(input, { holesOff: arm === "cpp-ltm-holes-off" });
  if (r.status !== 0) throw new Error(`${arm} on ${id}: junction_meso_cli exited ${r.status}: ${r.stderr}`);
  return { series: r.run.series, trips: r.run.trips, conserved: r.run.conservation_violations === 0, extra: { sha256: r.run.sha256 } };
}

function runSumoArm(arm, id, meso, dir, end_s) {
  const sumo = locateSumo().bin;
  if (!sumo) throw new Error("SUMO missing");
  const netconvert = join(sumo, "..", "netconvert");
  const run = runSumo({ sumo, netconvert, dir, caseId: id, arm, meso, speedClasses: id === "S6", ...(end_s === undefined ? {} : { end_s }) });
  const readback = readbackCheck(meso, run.net, join(dir, "net.net.xml"));
  const sectionLanes = Object.fromEntries(meso.sections.filter((s) => !s.external).map((s) => [s.id, s.lanes]));
  const routeOf = new Map(meso.demand.trips.map((t) => [t.id, t.route_id]));
  const sinkTrips = new Set(meso.demand.trips.filter((t) => run.net.sinks.has(meso.routes.find((r) => r.id === t.route_id).sections.at(-1))).map((t) => t.id));
  const series = parseEdgeData(readFileSync(join(dir, run.files.edgedata), "utf8"), sectionLanes, { ...(end_s === undefined ? {} : { end_s }) });
  const arrived = parseTripinfo(readFileSync(join(dir, run.files.tripinfo), "utf8"), routeOf, sinkTrips);
  const byId = new Map(arrived.map((t) => [t.id, t]));
  // Unfinished requested trips get exit_s null so both run shapes carry every request.
  const trips = meso.demand.trips.map((t) => byId.get(t.id) ?? { id: t.id, route_id: t.route_id, request_s: t.request_s, exit_s: null });
  const summary = parseSummaryLast(readFileSync(join(dir, run.files.summary), "utf8"));
  return { series, trips, arrivedRows: arrived, summary, readback: { ok: readback.ok, problems: readback.problems, connections: readback.connections }, args: run.args };
}

// K-452: ledger and id checks. Booleans only: no metric value leaves this function.
function plumbingChecks(arm, meso, run) {
  const problems = [];
  const requested = new Set(meso.demand.trips.map((t) => t.id));
  const ids = run.trips.map((t) => t.id);
  if (new Set(ids).size !== ids.length) problems.push("duplicate trip ids");
  if (ids.some((x) => !requested.has(x))) problems.push("trip id that was not requested");
  if (ids.length !== requested.size) problems.push("trips differ in number from the requests");
  if (!isSumo(arm)) {
    if (!run.conserved) problems.push("conservation violated");
    return problems;
  }
  if (!run.readback.ok) problems.push(...run.readback.problems);
  const arrived = run.arrivedRows.length;
  const { loaded, running, waiting, ended } = run.summary;
  if (ended !== arrived) problems.push("summary ended differs from the tripinfo count");
  if (requested.size !== arrived + running + waiting + (requested.size - loaded)) problems.push("requested differs from arrived + running + waiting + not yet loaded");
  return problems;
}

// K-450: discharge of the congested sections (bins with mean density above k_c), veh/s, against the reference.
export function dischargeReport(id, series, meso) {
  const spec = DISCHARGE[id];
  if (!spec) return null;
  const out = outflowSeries(series);
  let count = 0, bins = 0;
  const kc = FD_K400.capacity_veh_per_s_lane / FD_K400.v_f_mps; // veh/m/lane
  const rowBins = series.sections[spec.sections[0]];
  const nBins = (rowBins.mean_vehicles ?? rowBins.density_veh_per_km_lane).length;
  for (let b = 0; b < nBins; b++) {
    for (const sid of spec.sections) {
      const section = meso.sections.find((s) => s.id === sid);
      const row = series.sections[sid];
      const density = row.mean_vehicles ? row.mean_vehicles[b] / ((section.length_m / 1000) * section.lanes) : row.density_veh_per_km_lane[b];
      if (density > kc * 1000) { count += out[sid][b]; bins++; }
    }
  }
  const windows = bins / spec.sections.length;
  const reference = FD_K400.capacity_veh_per_s_lane * spec.factor;
  const rate = windows > 0 ? count / (windows * series_bin_s(series)) : null;
  return { sections: spec.sections, saturated_bins: windows, rate_veh_per_s: rate, reference_veh_per_s: reference, relative_diff: rate === null ? null : (rate - reference) / reference };
}
const series_bin_s = (series) => series.bin_s;

// ---- main ---------------------------------------------------------------------------------------------------------------------------

function savePath(out, mode, id, arm) {
  mkdirSync(join(out, mode, id), { recursive: true });
  return join(out, mode, id, `${arm}.json`);
}

function runCaseArms({ mode, id, arms, out }) {
  const duration = mode === "plumbing" ? PLUMBING_S : undefined;
  const meso = caseOf(id, duration);
  const end_s = mode === "plumbing" ? PLUMBING_S : undefined;
  const status = {};
  for (const arm of arms) {
    const started = Date.now();
    const run = isSumo(arm) ? runSumoArm(arm, id, meso, join(out, mode, id, `work-${arm}`), end_s) : runJunction(arm, id, meso);
    if (run.skipped) { status[arm] = { skipped: run.skipped }; continue; }
    if (mode === "plumbing") {
      const problems = plumbingChecks(arm, meso, run);
      status[arm] = { ok: problems.length === 0, problems };
      continue; // plumbing keeps no series, trips or counts
    }
    writeFileSync(savePath(out, mode, id, arm), JSON.stringify({ arm, case: id, wall_s: (Date.now() - started) / 1000, ...run }));
    status[arm] = { saved: true, wall_s: (Date.now() - started) / 1000 };
  }
  return status;
}

// Builds the pair tables from the saved formal runs (no simulation).
export function aggregate(out) {
  const tol = loadTolerances();
  const sumoBin = locateSumo().bin;
  const version = sumoBin ? spawnSync(sumoBin, ["--version"], { encoding: "utf8" }).stdout.split("\n")[0].trim() : null;
  const report = { schema: "junction-v08-meso-vs-sumo-v1", note: "judged by research/v08/judge.mjs against the locked tolerances.json; every verdict is as the judge gave it",
    sumo_version: version, tolerances_sha256: createHash("sha256").update(readFileSync(new URL("./tolerances.json", import.meta.url))).digest("hex"), cases: {} };
  for (const id of SCENARIO_IDS) {
    const dir = join(out, "formal", id);
    if (!existsSync(dir)) continue;
    const meso = caseOf(id);
    const runs = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(dir, f), "utf8"))]));
    const arms = Object.keys(runs);
    const entry = { requested: meso.demand.trips.length, arms: {}, pairs: [], verdicts: {} };
    for (const arm of arms) {
      const run = runs[arm];
      entry.arms[arm] = { completed: run.trips.filter((t) => t.exit_s !== null).length, non_vacuous: nonVacuous(run.series, meso, tol), discharge: dischargeReport(id, run.series, meso),
        ...(isSumo(arm) ? { summary: run.summary, readback_ok: run.readback.ok, connections: run.readback.connections, args: run.args, wall_s: run.wall_s }
          : { output_sha256: run.extra?.sha256 ?? null, wall_s: run.wall_s }) };
    }
    for (const a of arms.filter((x) => JUNCTION_ARMS.includes(x)))
      for (const b of arms.filter(isSumo)) {
        const metrics = pairMetrics(runs[a], runs[b], meso);
        entry.pairs.push({ junction: a, sumo: b, ...metrics, sections: undefined, per_section: metrics.sections });
      }
    // The registered verdicts (K-449, K-451); S6 and every other pair are report-only (K-412).
    const registered = (a, b, kind) => {
      if (!runs[a] || !runs[b]) return null;
      const v = judgePair(runs[a], runs[b], meso, { tol });
      return { kind, junction: a, sumo: b, verdict: v.verdict, checks: v.checks, non_vacuous: v.non_vacuous };
    };
    if (id !== "S6") entry.verdicts.k411 = registered("cpp-ltm", "sumo-meso-ltm", "K-411");
    if (id === "S1") {
      const holes = registered("cpp-ltm-holes-off", "sumo-meso-ltm", "negative-control");
      const fifo = registered("js-fifo", "sumo-meso-ltm", "negative-control");
      entry.verdicts.holes_off = holes;
      entry.verdicts.js_fifo = fifo;
      entry.verdicts.negative_controls = negativeControlStatus({ holes_off: holes?.verdict, js_fifo: fifo?.verdict,
        reference_non_vacuous: entry.verdicts.k411 ? entry.verdicts.k411.non_vacuous.a.ok && entry.verdicts.k411.non_vacuous.b.ok : false }, tol);
    }
    report.cases[id] = entry;
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { mode: { type: "string" }, case: { type: "string" }, arms: { type: "string" }, out: { type: "string" }, aggregate: { type: "boolean" }, report: { type: "string" } } });
  if (!["plumbing", "formal"].includes(values.mode) || !values.out) throw new Error("usage: --mode plumbing|formal --out <dir> (--case <id> [--arms a,b] | --aggregate --report <json>)");
  if (values.aggregate) {
    const report = aggregate(values.out);
    writeFileSync(values.report, `${JSON.stringify(report, null, 1)}\n`);
    console.log(`wrote ${values.report}`);
  } else {
    const arms = values.arms ? values.arms.split(",") : CASE_ARMS[values.case];
    const status = runCaseArms({ mode: values.mode, id: values.case, arms, out: values.out });
    console.log(JSON.stringify({ mode: values.mode, case: values.case, status }));
  }
}
