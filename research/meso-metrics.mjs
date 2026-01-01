// Grid metrics for the meso comparator (spec §8.1, §8.4, §8.6). Every engine's series is first put on the shared
// 60 s grid; comparisons run on the case's aggregate_s bins. A partial last bin is a mean over the time it covers
// (the LIFT harness, research/meso-lift-harness.py section_series, and runMesoCase use the same convention).
import { summarize } from "../studio/lab/stats.mjs";

const V1_MAE_OVER_KJ = 0.10; // spec §8.4 V1: MAE ≤ 10% of k_j — target, no literature basis

// veh/km/lane. A SUMO series already carries density per passenger lane and passes through (Task 4).
export function densitySeries(series, meso) {
  const out = {};
  for (const section of meso.sections) {
    if (section.external) continue;
    const row = series.sections[section.id];
    if (!row) throw new Error(`density: series has no section ${section.id}`);
    if (row.density_veh_per_km_lane) out[section.id] = [...row.density_veh_per_km_lane];
    else {
      // LIFT's calculate_density also divides by length_jam · lanes (link.py:106).
      const km_lanes = ((section.storage_length_m ?? section.length_m) / 1000) * section.lanes;
      out[section.id] = row.mean_vehicles.map((n) => n / km_lanes);
    }
  }
  return out;
}

export function aggregate(values, factor) {
  if (!Number.isInteger(factor) || factor <= 0 || values.length % factor !== 0) {
    throw new Error(`aggregate: ${values.length} values do not split into groups of ${factor}`);
  }
  const out = [];
  for (let k = 0; k < values.length; k += factor) out.push(values.slice(k, k + factor).reduce((a, b) => a + b, 0) / factor);
  return out;
}

// Plan ruling R8: congested when the bin mean exceeds k_c = C / v_f per lane.
export function criticalDensity(fd) {
  return (1000 * fd.capacity_veh_per_s_lane) / fd.v_f_mps;
}

export function congestionEpisodes(values, threshold, bin_s) {
  const episodes = [];
  values.forEach((value, k) => {
    if (!(value > threshold)) return;
    const last = episodes.at(-1);
    if (last && last.end_s === k * bin_s) last.end_s = (k + 1) * bin_s;
    else episodes.push({ start_s: k * bin_s, end_s: (k + 1) * bin_s });
  });
  return episodes;
}

// SUMO reports vehicles that end their route on an edge as `arrived`, not `left` (ruled after Task 4).
export function outflowSeries(series) {
  return Object.fromEntries(Object.entries(series.sections).map(([id, row]) => [id, row.exits.map((n, k) => n + (row.arrived?.[k] ?? 0))]));
}

export function compareRuns(a, b, meso) {
  const { bin_s, aggregate_s } = meso.measurement;
  if (a.bin_s !== bin_s || b.bin_s !== bin_s) throw new Error(`compare: both series must use ${bin_s} s bins`);
  const factor = aggregate_s / bin_s;
  const da = densitySeries(a, meso);
  const db = densitySeries(b, meso);
  const sections = {};
  let absSum = 0, relSum = 0, count = 0, maxOnset = 0, maxDissipation = 0, unmatched = 0;
  for (const section of meso.sections) {
    if (section.external) continue;
    if (da[section.id].length !== db[section.id].length) throw new Error(`compare: section ${section.id} series lengths differ`);
    const xa = aggregate(da[section.id], factor);
    const xb = aggregate(db[section.id], factor);
    const kj = 1000 * section.fd.k_j_veh_per_m_lane;
    const diffs = xa.map((x, k) => Math.abs(x - xb[k]));
    const sum = diffs.reduce((s, d) => s + d, 0);
    absSum += sum;
    relSum += sum / kj;
    count += diffs.length;
    const threshold = criticalDensity(section.fd);
    const ea = congestionEpisodes(xa, threshold, aggregate_s);
    const eb = congestionEpisodes(xb, threshold, aggregate_s);
    const both = ea.length > 0 && eb.length > 0;
    const one = (ea.length > 0) !== (eb.length > 0);
    // R8: onset = first congested bin start, dissipation = last congested bin end.
    const onset = both ? Math.abs(ea[0].start_s - eb[0].start_s) : null;
    const dissipation = both ? Math.abs(ea.at(-1).end_s - eb.at(-1).end_s) : null;
    if (both) { maxOnset = Math.max(maxOnset, onset); maxDissipation = Math.max(maxDissipation, dissipation); }
    if (one) unmatched++;
    sections[section.id] = { density_mae: sum / diffs.length, onset_diff_s: onset, dissipation_diff_s: dissipation, unmatched: one ? 1 : 0 };
  }
  return { sections, density_mae: absSum / count, density_mae_over_kj: relSum / count, max_onset_diff_s: maxOnset, max_dissipation_diff_s: maxDissipation, unmatched };
}

// Spec §8.4 V1 (target, never asserted against real runs).
export function judgeV1(cmp, aggregate_s) {
  const checks = {
    density: cmp.density_mae_over_kj <= V1_MAE_OVER_KJ,
    onset: cmp.max_onset_diff_s <= aggregate_s,
    dissipation: cmp.max_dissipation_diff_s <= aggregate_s,
    matched: cmp.unmatched === 0,
  };
  return { pass: Object.values(checks).every(Boolean), checks, thresholds: { density_mae_over_kj: V1_MAE_OVER_KJ, time_s: aggregate_s } };
}

// One V1 verdict per run, with the comparison numbers it was judged on.
function judgedV1(cmp, aggregate_s) {
  return { ...judgeV1(cmp, aggregate_s), density_mae: cmp.density_mae, density_mae_over_kj: cmp.density_mae_over_kj,
    max_onset_diff_s: cmp.max_onset_diff_s, max_dissipation_diff_s: cmp.max_dissipation_diff_s, unmatched: cmp.unmatched };
}

export function judgeV1Run(name, cmp, aggregate_s) {
  return { run: name, ...judgedV1(cmp, aggregate_s) };
}

// Plan R16: on seeded demand (E-M2) V1 passes only if every requested seed passes; the seed mean and 95% CI of MAE/k_j
// go with it. A requested seed with no comparison (its run failed or was absent, or its LIFT pair is missing) is a fail,
// so a short run never narrows the rule (fix round 1).
export function judgeV1Seeds(bySeed, aggregate_s, { requested = Object.keys(bySeed) } = {}) {
  if (requested.length === 0) throw new Error("judgeV1Seeds: expected at least one seed");
  for (const name of Object.keys(bySeed)) if (!requested.includes(name)) throw new Error(`judgeV1Seeds: seed ${name} was not requested`);
  const per_seed = Object.fromEntries(requested.map((name) => [name, bySeed[name] ? judgedV1(bySeed[name], aggregate_s) : { pass: false, missing: true }]));
  const judged = Object.values(per_seed).filter((verdict) => !verdict.missing);
  return { pass: Object.values(per_seed).every((verdict) => verdict.pass), seeds: judged.length, requested: requested.length, per_seed,
    density_mae_over_kj: summarize(judged.map((verdict) => verdict.density_mae_over_kj)), rule: "every requested seed passes (plan R16)" };
}

// V1 for one experiment: null when no ltm run was requested; otherwise every requested run must have a comparison
// against lift-lwr and pass.
export function v1Verdict({ seeded, requested, comparisons, aggregate_s }) {
  if (requested.length === 0) return null;
  if (seeded) return judgeV1Seeds(comparisons, aggregate_s, { requested });
  const [name] = requested;
  return comparisons[name] ? judgeV1Run(name, comparisons[name], aggregate_s)
    : { run: name, pass: false, missing: true, reason: "no ltm comparison against lift-lwr (run failed, absent or unpaired)" };
}

// Spec §8.4 V2 (target): each argument is a density MAE against sumo-micro.
export function judgeV2({ ltm, fifo, sumo_meso }) {
  return { pass: ltm <= Math.min(fifo, sumo_meso) };
}

// Travel time from the request, including the wait before entry (spec §8.6, LIFT model.py Trip).
export function travelTimes(trips) {
  const groups = new Map();
  let total = 0, n = 0;
  for (const trip of trips) {
    if (trip.exit_s === null || trip.exit_s === undefined) continue;
    const travel = trip.travel_s ?? trip.exit_s - trip.request_s;
    total += travel;
    n++;
    const group = groups.get(trip.route_id) ?? { total: 0, n: 0 };
    group.total += travel;
    group.n++;
    groups.set(trip.route_id, group);
  }
  const by_route = Object.fromEntries([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, g]) => [id, { mean_s: g.total / g.n, n: g.n }]));
  return { mean_s: n ? total / n : null, n, by_route };
}
