// Measurements on the per-tick occupancy trace of junction_meso_cli (register rows K-413a, K-413b, K-414, K-441). Pure functions of
// the trace and of the closed-form FD module; no engine is imported. Trace layout: matrices indexed [tick - 1][section index].
import { FD_K400, criticalDensity } from "./ctm-analytic.mjs";

const sectionIndex = (trace, id) => {
  const index = trace.sections.indexOf(id);
  if (index < 0) throw new Error(`meso-measure: unknown section ${id}`);
  return index;
};
const column = (matrix, index) => matrix.map((row) => row[index]);

// Row K-441: occ_free + fraction * (occ_queue - occ_free), totals over the section's lanes; q_in and q_b are totals (veh/s).
export function queueOccupancies({ lanes, length_m, q_in, q_b, fraction }, fd = FD_K400) {
  const occ_free = (q_in / fd.v_f_mps) * length_m;
  const occ_queue = (lanes * fd.k_j_veh_per_m_lane - q_b / fd.w_mps) * length_m;
  return { occ_free, occ_queue, threshold: occ_free + fraction * (occ_queue - occ_free), k_c_length_lanes: criticalDensity(fd) * length_m * lanes };
}

// First tick (1-based) at which the section's occupancy is at least `threshold`; null when it never is.
export function crossingTick(trace, id, threshold) {
  const at = column(trace.occupancy, sectionIndex(trace, id)).findIndex((n) => n >= threshold);
  return at < 0 ? null : at + 1;
}

// Least-squares slope (m/s) of centre position against crossing time over `rows` = [{ id, centre_m, threshold }]; null if any
// section never crosses. Also returns the points used.
export function tailSpeed(trace, rows) {
  const points = rows.map(({ id, centre_m, threshold }) => ({ id, centre_m, tick: crossingTick(trace, id, threshold) }));
  if (points.some((p) => p.tick === null)) return { speed_mps: null, points };
  const t = points.map((p) => p.tick * trace.dt_s);
  const x = points.map((p) => p.centre_m);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const tm = mean(t);
  const xm = mean(x);
  const slope = t.reduce((s, v, i) => s + (v - tm) * (x[i] - xm), 0) / t.reduce((s, v) => s + (v - tm) ** 2, 0);
  return { speed_mps: slope, points };
}

// Row K-413a: the section is full before its first release at tick tr; the delay is the first tick >= tr with an entry, minus tr.
export function holeReturn(trace, id) {
  const index = sectionIndex(trace, id);
  const exits = column(trace.exits, index);
  const entries = column(trace.entries, index);
  const release = exits.findIndex((n) => n > 0) + 1;
  if (release === 0) return { release_tick: null, entry_tick: null, delay_ticks: null, occupancy_before: null };
  const occupancy_before = trace.occupancy[release - 2][index];
  const first = entries.findIndex((n, k) => k + 1 >= release && n > 0) + 1;
  return { release_tick: release, entry_tick: first || null, delay_ticks: first ? first - release : null, occupancy_before };
}

// Row K-441: the saturated window of the section U upstream of the bottleneck (first to last tick with occupancy >= threshold) and the
// number of entries into the bottleneck inside it; rate in veh/s.
export function saturatedDischarge(trace, { upstream, threshold, bottleneck }) {
  const occ = column(trace.occupancy, sectionIndex(trace, upstream));
  const first = occ.findIndex((n) => n >= threshold);
  const last = occ.findLastIndex((n) => n >= threshold);
  if (first < 0) return { rate_veh_per_s: null };
  const entries = column(trace.entries, sectionIndex(trace, bottleneck));
  let count = 0;
  for (let k = first; k <= last; k++) count += entries[k];
  return { rate_veh_per_s: count / ((last - first + 1) * trace.dt_s), window_s: [(first + 1) * trace.dt_s, (last + 1) * trace.dt_s], count };
}

// Row K-441 (L3): (departures - 1) / time between the first and the last departure from the final section.
export function departureRate(trace, id) {
  const exits = column(trace.exits, sectionIndex(trace, id));
  const ticks = exits.flatMap((n, k) => (n > 0 ? [k + 1] : []));
  if (ticks.length < 2) return { rate_veh_per_s: null };
  return { rate_veh_per_s: (ticks.length - 1) / ((ticks.at(-1) - ticks[0]) * trace.dt_s), departures: ticks.length };
}

// Row K-441: the per-tick vehicle ledger from the trace and the trip exit times, independent of the CLI's own check.
// requested = pending + in_sections + departed, where pending = requested - (entries into the source sections so far).
// Returns the first tick that breaks it (or null) and the real-valued ledger error of the 60 s series.
export function ledger(trace, trips, series, sources) {
  const n = trace.occupancy.length;
  const dt = trace.dt_s;
  const requested = new Array(n + 1).fill(0);
  const departed = new Array(n + 1).fill(0);
  for (const trip of trips) {
    requested[Math.max(1, Math.round(trip.request_s / dt))]++;
    if (trip.exit_s !== null) departed[Math.round(trip.exit_s / dt)]++;
  }
  const sourceIndex = sources.map((id) => sectionIndex(trace, id));
  let cumRequested = 0, cumDeparted = 0, cumEntered = 0, broken = null;
  for (let tick = 1; tick <= n && broken === null; tick++) {
    cumRequested += requested[tick];
    cumDeparted += departed[tick];
    cumEntered += sourceIndex.reduce((s, i) => s + trace.entries[tick - 1][i], 0);
    const inside = trace.occupancy[tick - 1].reduce((s, v) => s + v, 0);
    const pending = cumRequested - cumEntered;
    if (cumRequested !== pending + inside + cumDeparted || pending < 0) broken = tick;
  }
  // Real ledger: sum over bins of mean_vehicles * bin width against the trace, per measured section, tick < ticks (as the series).
  const perBin = Math.round(series.bin_s / dt);
  let realError = 0;
  for (const [id, row] of Object.entries(series.sections)) {
    const traced = column(trace.occupancy, sectionIndex(trace, id));
    const seriesSum = row.mean_vehicles.reduce((s, mean, bin) => s + mean * (Math.min(n, (bin + 1) * perBin) - bin * perBin), 0);
    const tracedSum = traced.slice(0, n - 1).reduce((s, v) => s + v, 0);
    realError = Math.max(realError, Math.abs(seriesSum - tracedSum));
  }
  return { first_broken_tick: broken, real_abs_error_veh: realError };
}
