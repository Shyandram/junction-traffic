// Interface layer for the v0.8 T7 handoff cases (register rows K-470 to K-473): builds the junction-macro-hybrid-v1 case of a named
// handoff case from handoff-inputs.json and tolerances.json, runs junction_macro_cli, and judges the result. Pure measurement code:
// no traffic model lives here. Thresholds come from tolerances.json only; the inputs file is hash-checked first.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FD_K400, criticalDensity, effectiveCapacity, rankineHugoniot } from "./ctm-analytic.mjs";

const here = (name) => new URL(name, import.meta.url);
const tolerancesText = readFileSync(here("./tolerances.json"));
const inputsText = readFileSync(here("./handoff-inputs.json"));
export const tolerances = JSON.parse(tolerancesText);
export const inputs = JSON.parse(inputsText);
export const lockedHashes = {
  tolerances: { actual: createHash("sha256").update(tolerancesText).digest("hex"), expected: JSON.parse(readFileSync(here("./tolerance-lock.json"), "utf8")).sha256 },
  // Written in register row K-470 before any T7 run.
  inputs: { actual: createHash("sha256").update(inputsText).digest("hex"), expected: "0b8f428d133059b17fb6d7a51a92bf894449e27cee93cb737cd7f6b308f1b3f2" },
};

export const macroCli = () => process.env.JUNCTION_MACRO_CLI;

const dt_s = tolerances.ctm_time.dt_handoff_s;
const capacity = effectiveCapacity(FD_K400, inputs.geometry.lanes, dt_s);
export const C_eff = capacity.effective_veh_per_s;
export const C_nominal = capacity.nominal_veh_per_s;
export const effective = capacity;

const lookup = (path) => path.split(".").reduce((node, key) => node[key], tolerances);
const resolve = (spec, name) => {
  if (spec === null) return null;
  const base = spec.basis === "C_nominal" ? C_nominal : C_eff;
  const factor = spec.factor ?? lookup(spec.tolerances_key);
  if (typeof factor !== "number") throw new Error(`handoff-measure: ${name} has no numeric factor`);
  return factor * base;
};

// The case of one named handoff case (inputs file), ready to write to the CLI.
export function buildCase(name, { steps = Math.round(tolerances.handoff.duration_s / dt_s), order } = {}) {
  const spec = inputs.cases[name];
  if (!spec) throw new Error(`handoff-measure: unknown case ${name}`);
  const { segment_length_m, station_m } = inputs.geometry;
  const kinds = order ?? spec.order;
  const names = { ctm: ["up", "down"], meso: ["mid"] };
  const used = { ctm: 0, meso: 0 };
  const segments = kinds.map((kind) => ({ kind, id: kind === "ctm" ? names.ctm[used.ctm++] ?? `ctm${used.ctm}` : `mid${used.meso++ ? used.meso : ""}`, length_m: segment_length_m }));
  const meso_capacity_scale = typeof spec.meso_capacity_scale === "object" ? lookup(spec.meso_capacity_scale.tolerances_key) : spec.meso_capacity_scale;
  const k_c = C_eff / FD_K400.v_f_mps;
  const sink = resolve(spec.sink_limit, `${name}.sink_limit`);
  return {
    schema: "junction-macro-hybrid-v1",
    dt_s,
    fd: { v_f_mps: FD_K400.v_f_mps, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: FD_K400.k_j_veh_per_m_lane, capacity_veh_per_s_lane: FD_K400.capacity_veh_per_s_lane },
    ctm_capacity: spec.ctm_capacity,
    meso_capacity_scale,
    segments,
    station_m,
    source_veh_per_s: resolve(spec.demand, `${name}.demand`),
    ...(sink === null ? {} : { sink_veh_per_s: sink }),
    epsilon_veh: inputs.ports.epsilon_veh,
    real_ledger_abs_veh: tolerances.conservation.real_abs_veh,
    density_report_veh_per_m: k_c + tolerances.handoff.no_queue_density,
    steps,
    record_stride_ticks: inputs.sampling.record_stride_ticks,
  };
}

// Runs the CLI on a case object; extra args are CLI flags. Returns { status, stderr, stdout, result }.
export function runHybrid(caseObject, args = [], cli = macroCli()) {
  const dir = mkdtempSync(join(tmpdir(), "v08-handoff-"));
  try {
    const path = join(dir, "case.json");
    writeFileSync(path, typeof caseObject === "string" ? caseObject : JSON.stringify(caseObject));
    const done = spawnSync(cli, ["hybrid", path, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
    return { status: done.status, stderr: done.stderr, stdout: done.stdout, result: done.status === 0 ? JSON.parse(done.stdout) : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const criticalDensityEff = () => C_eff / FD_K400.v_f_mps;
const sampleSeconds = (result, sample) => sample.tick * result.dt_s;

// Row K-472: the no-queue predicate, shared by the positive and the negative control. Returns { pass, violations }.
// (i) no CTM cell above k_c + tolerance at any tick (the CLI keeps the running maximum); (ii) no meso section whose 60 s bin mean
// occupancy over its length exceeds k_c + tolerance. Bins are the 60 s of 1 s samples after tick 0.
export function noQueue(result, { k_c = criticalDensityEff(), tol = tolerances.handoff.no_queue_density, bin_s = inputs.sampling.bin_s } = {}) {
  const violations = [];
  let maxCtm = 0;
  let maxMesoBin = 0;
  for (const segment of result.report.segments) {
    if (segment.kind === "ctm") maxCtm = Math.max(maxCtm, segment.max_cell_density);
    if (segment.kind === "ctm" && segment.max_cell_density > k_c + tol) violations.push({ where: segment.id, kind: "ctm-cell", value: segment.max_cell_density, limit: k_c + tol });
  }
  const samples = result.samples.filter((s) => s.tick > 0);
  const perBin = Math.round(bin_s / result.dt_s / result.record_stride_ticks);
  result.stations.forEach((station, index) => {
    if (station.kind !== "meso") return;
    const length = station.to_m - station.from_m;
    for (let first = 0; first + perBin <= samples.length; first += perBin) {
      const mean = samples.slice(first, first + perBin).reduce((s, v) => s + v.occupancy[index], 0) / perBin;
      maxMesoBin = Math.max(maxMesoBin, mean / length);
      if (mean / length > k_c + tol) violations.push({ where: `${station.segment}@${station.from_m}`, kind: "meso-bin", bin: first / perBin, value: mean / length, limit: k_c + tol });
    }
  });
  return { pass: violations.length === 0, violations, max_ctm_cell_density: maxCtm, max_meso_bin_density: maxMesoBin, k_c };
}

// Least-squares slope of y on x.
export const slope = (x, y) => {
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const xm = mean(x);
  const ym = mean(y);
  return x.reduce((s, v, i) => s + (v - xm) * (y[i] - ym), 0) / x.reduce((s, v) => s + (v - xm) ** 2, 0);
};

// Row K-472 bottleneck judgement. Stations are in flow order; the sink is at the end of the last station. Returns the crossing
// seconds per station, the sliding-window speeds and the prediction.
export function tailWindows(result, { q_in = C_eff, q_b = tolerances.handoff.bottleneck_capacity * C_eff } = {}) {
  const fd = { ...FD_K400, capacity_veh_per_s_lane: C_eff, source: "v08 handoff effective" };
  const predicted = rankineHugoniot(q_in, q_b, fd);
  const total = result.stations[result.stations.length - 1].to_m;
  const length = (s) => s.to_m - s.from_m;
  const crossing = result.stations.map((station, index) => {
    const occ_free = (q_in / FD_K400.v_f_mps) * length(station);
    const occ_queue = (FD_K400.k_j_veh_per_m_lane - q_b / FD_K400.w_mps) * length(station);
    const threshold = occ_free + tolerances.queue_tail.crossing_fraction * (occ_queue - occ_free);
    const hit = result.samples.find((s) => s.occupancy[index] >= threshold);
    return { segment: station.segment, kind: station.kind, centre_m: (station.from_m + station.to_m) / 2 - total, threshold, t_s: hit ? sampleSeconds(result, hit) : null };
  });
  const width = tolerances.queue_tail.min_sections;
  const windows = [];
  for (let last = crossing.length - 1; last - width + 1 >= 0; last -= 1) {
    const rows = crossing.slice(last - width + 1, last + 1);
    const complete = rows.every((r) => r.t_s !== null);
    windows.push({ stations: rows.map((r) => `${r.segment}@${r.centre_m}`), speed_mps: complete ? slope(rows.map((r) => r.t_s), rows.map((r) => r.centre_m)) : null });
  }
  const upstreamIncreasing = crossing.every((row, i) => i === crossing.length - 1 || (row.t_s !== null && crossing[i + 1].t_s !== null && row.t_s > crossing[i + 1].t_s));
  const allCrossed = crossing.every((r) => r.t_s !== null);
  const rel = (v) => Math.abs(v - predicted) / Math.abs(predicted);
  const windowsPass = windows.every((w) => w.speed_mps !== null && rel(w.speed_mps) <= tolerances.handoff.wave_rel_tol);
  const crossesKinds = new Set(crossing.map((r) => r.kind));
  return { predicted, crossing, windows, allCrossed, upstreamIncreasing, windowsPass, worstRel: Math.max(...windows.map((w) => (w.speed_mps === null ? Infinity : rel(w.speed_mps)))), crossesKinds: [...crossesKinds], pass: allCrossed && upstreamIncreasing && windowsPass };
}
