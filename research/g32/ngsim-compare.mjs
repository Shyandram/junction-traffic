// G32 phase A Task 7: NGSIM comparison statistics (design spec 7.4 items 3-7). Pure statistics and grouping; no data is
// read here and the trajectory replay is not part of phase A.
// What it does: exact 1-D Wasserstein-1 (W1) between the simulated and the observed values of the same replayed events;
// a block bootstrap over 120 s time blocks (events of one block are resampled together, because events of the same
// stretch of traffic are correlated); the contradiction rule point_W1 > bootstrap half-width; grouping by the follower
// speed band (params.ngsim.groups) plus "all"; groups under min_events_per_group events or min_blocks_per_group blocks are recorded only.
// A verdict of "no_contradiction" means: inside the noise there is no contradiction. It is not "validated".
// The verdict point_W1 > half_width is a noise screen, not a calibrated significance test. Design 7.4.6 also asks for the
// simulation-side seed variation once the model is distributional; that is moot here because the core is deterministic
// (one replay per event), so the only noise is the block bootstrap of the events.
// wasserstein1, createLcg and quantile are an own copy on purpose (the module must not import parity/stats.mjs, so the
// registered comparison closure stays small); the test file cross-checks the copies against parity/stats.mjs.
// Randomness: only the uint32 LCG below (Numerical Recipes constants, 1664525 and 1013904223) seeded with
// cfg.bootstrap.seed; there is no Math.random. Every bootstrap call starts a fresh LCG from the seed, so a result does
// not depend on the order in which groups or quantities are computed.
// Simulation side (ruling G32A-16, paired noise): the replay scripts the cutter and the leaders with their RAW observed
// positions, so their noise is matched by construction. The simulated follower is clean, so smoothSim adds the observed
// follower's own high-frequency residual (followerResidual in ngsim-detector.mjs: raw minus Tx-smoothed position, computed on the
// full follower track and restricted to the replay window) to the simulated follower position before the same Thiemann filter; both sides then carry the same noise. Any
// simulation-side spacing or headway must use this paired follower position together with the Tx-smoothed RAW scripted leader
// position (the same position-only kernel as the observed side), front to front, divided by the smoothed follower speed. The replay
// must sample on the observed 0.1 s grid: smoothSim throws when a simulated time inside the residual window has no residual sample.
// Outputs are summary statistics only; error messages carry counts and indices, never event values.
import { thiemannSmooth, TIME_EPS_S } from "./smooth.mjs";
import { assignGroup } from "./ngsim-detector.mjs";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

// ---------------------------------------------------------------------------------------------------------------
// Own copies (same algorithms and float operation order as parity/stats.mjs; the test asserts equality)

export function createLcg(seed) {
  let r = seed >>> 0;
  return () => {
    r = (Math.imul(1664525, r) + 1013904223) >>> 0;
    return r;
  };
}

export function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

// Exact W1 between two empirical distributions: the integral of |F_a - F_b|. Empty input -> null.
export function wasserstein1(a, b) {
  for (const value of [...a, ...b]) {
    if (!isNum(value)) throw new TypeError("wasserstein1 needs finite numbers");
  }
  if (!a.length || !b.length) return null;
  const x = a.toSorted((p, q) => p - q);
  const y = b.toSorted((p, q) => p - q);
  const points = [...x, ...y].sort((p, q) => p - q);
  let i = 0;
  let j = 0;
  let total = 0;
  for (let k = 0; k < points.length - 1; k += 1) {
    const at = points[k];
    while (i < x.length && x[i] <= at) i += 1;
    while (j < y.length && y[j] <= at) j += 1;
    total += Math.abs(i / x.length - j / y.length) * (points[k + 1] - at);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks and bootstrap

export function blockIds(t0_s, block_s) {
  if (!Array.isArray(t0_s)) throw new Error("blockIds needs an array of event times");
  if (!isNum(block_s) || !(block_s > 0)) throw new Error("blockIds needs a positive block_s");
  return t0_s.map((t, i) => {
    if (!isNum(t)) throw new Error(`blockIds needs finite event times (index ${i})`);
    return Math.floor(t / block_s);
  });
}

function requireCompareCfg(cfg, name) {
  const b = cfg?.bootstrap;
  if (!b || !Number.isInteger(b.draws) || !(b.draws >= 1)) throw new Error(`${name} needs cfg.bootstrap.draws, a positive integer`);
  if (!isNum(b.seed)) throw new Error(`${name} needs a finite cfg.bootstrap.seed`);
  if (!isNum(cfg.block_s) || !(cfg.block_s > 0)) throw new Error(`${name} needs a positive cfg.block_s`);
}

// sim[i] and obs[i] belong to the same event (the replay uses the observed cutter trajectory, so the two sides have the
// same events). cfg is params.ngsim.compare. Each draw takes as many blocks as there are blocks, with replacement, merges
// their events, and computes W1(sim, obs). Blocks are visited in ascending block id, so the result does not depend on the
// order of the events. half_width = (97.5th percentile - 2.5th percentile) / 2 of the draws; point = W1 of all events.
export function blockBootstrapW1(sim, obs, t0_s, cfg) {
  requireCompareCfg(cfg, "blockBootstrapW1");
  if (!Array.isArray(sim) || !Array.isArray(obs) || !Array.isArray(t0_s) || sim.length !== obs.length || sim.length !== t0_s.length) {
    throw new Error("blockBootstrapW1 needs sim, obs and t0_s arrays of equal length");
  }
  if (sim.length === 0) throw new Error("blockBootstrapW1 needs at least one event");
  const ids = blockIds(t0_s, cfg.block_s);
  const blocks = new Map();
  ids.forEach((id, i) => {
    if (!blocks.has(id)) blocks.set(id, { sim: [], obs: [] });
    blocks.get(id).sim.push(sim[i]);
    blocks.get(id).obs.push(obs[i]);
  });
  const ordered = [...blocks.keys()].sort((p, q) => p - q).map((id) => blocks.get(id));
  const nBlocks = ordered.length;
  const point = wasserstein1(sim, obs);
  const rng = createLcg(cfg.bootstrap.seed);
  const draws = new Array(cfg.bootstrap.draws);
  for (let d = 0; d < cfg.bootstrap.draws; d++) {
    const s = [], o = [];
    for (let k = 0; k < nBlocks; k++) {
      const block = ordered[Math.floor(rng() / 2 ** 32 * nBlocks)];
      for (let m = 0; m < block.sim.length; m++) { s.push(block.sim[m]); o.push(block.obs[m]); }
    }
    draws[d] = wasserstein1(s, o);
  }
  return { point, half_width: (quantile(draws, 0.975) - quantile(draws, 0.025)) / 2, draws: cfg.bootstrap.draws };
}

// ---------------------------------------------------------------------------------------------------------------
// Decision rule

// cfg is params.ngsim.compare. Not judged -> record_only (no statistic computed; point and half_width are null) when
// n < min_events_per_group (record_only_reason "events", design 7.4.7) or when the events span fewer than
// min_blocks_per_group distinct 120 s blocks (record_only_reason "blocks", user decision G32A-14: with so few blocks the
// block-bootstrap interval is too coarse); "events" is reported when both hold. Otherwise point > half_width ->
// contradiction, else no_contradiction (record_only_reason null). "blocks" (the number of distinct blocks) is reported
// next to n.
export function compareGroup({ quantity, sim, obs, t0_s, group }, cfg) {
  requireCompareCfg(cfg, "compareGroup");
  if (!Number.isInteger(cfg.min_events_per_group) || !(cfg.min_events_per_group >= 1)) throw new Error("compareGroup needs cfg.min_events_per_group, a positive integer");
  if (!Number.isInteger(cfg.min_blocks_per_group) || !(cfg.min_blocks_per_group >= 1)) throw new Error("compareGroup needs cfg.min_blocks_per_group, a positive integer");
  if (!Array.isArray(sim) || !Array.isArray(obs) || !Array.isArray(t0_s) || sim.length !== obs.length || sim.length !== t0_s.length) {
    throw new Error("compareGroup needs sim, obs and t0_s arrays of equal length");
  }
  const n = sim.length, blocks = new Set(blockIds(t0_s, cfg.block_s)).size;
  const reason = n < cfg.min_events_per_group ? "events" : blocks < cfg.min_blocks_per_group ? "blocks" : null;
  if (reason !== null) return { group, quantity, n, blocks, verdict: "record_only", record_only_reason: reason, point: null, half_width: null };
  const { point, half_width } = blockBootstrapW1(sim, obs, t0_s, cfg);
  return { group, quantity, n, blocks, verdict: point > half_width ? "contradiction" : "no_contradiction", record_only_reason: null, point, half_width };
}

// eventsWithFeatures: { t0_s, speed, sim: { <quantity>: number|null }, obs: { <quantity>: number|null } }[]
//   speed = the follower speed 5 s before t0 (the group variable, the detector's follower_speed_t0_minus_5s_mps); if the
//   event has no "speed", event.follower_speed_t0_minus_5s_mps and then event.obs.follower_speed_t0_minus_5s_mps are used.
// cfg = params.ngsim. Rows: for each group (bands in registered order, then "all" when groups.include_all) and each
// cfg.compare.quantities entry, one compareGroup row plus n_missing (events of the group whose sim or obs value of that
// quantity is not a finite number; they are left out of that quantity, not filled in). An event with no finite speed, or
// a speed below the first band, belongs to "all" only; the "all" rows carry n_unbanded, the number of such events (counted
// over all events of the group, before the missing-value filter).
export function compareAll(eventsWithFeatures, cfg) {
  if (!Array.isArray(eventsWithFeatures)) throw new Error("compareAll needs an array of events");
  if (!cfg?.compare || !cfg?.groups) throw new Error("compareAll needs cfg.compare and cfg.groups (params.ngsim)");
  requireSimNoise(cfg.compare.sim_noise);
  const labels = cfg.groups.bands_mps.map(([lo, hi]) => assignGroup(lo, cfg));
  const members = new Map(labels.map((l) => [l, []]));
  if (cfg.groups.include_all) members.set("all", []);
  let nUnbanded = 0;
  eventsWithFeatures.forEach((e, i) => {
    if (!isNum(e?.t0_s)) throw new Error(`compareAll needs a finite t0_s (event ${i})`);
    const speed = e.speed ?? e.follower_speed_t0_minus_5s_mps ?? e.obs?.follower_speed_t0_minus_5s_mps;
    const g = isNum(speed) ? assignGroup(speed, cfg) : null;
    if (g !== null) members.get(g).push(e); else nUnbanded++;
    if (cfg.groups.include_all) members.get("all").push(e);
  });
  const rows = [];
  for (const [group, events] of members) {
    if (events.length === 0) continue;   // a group with no event at all has no row; 1..min_events_per_group-1 events are record_only
    for (const quantity of cfg.compare.quantities) {
      const kept = events.filter((e) => isNum(e.sim?.[quantity]) && isNum(e.obs?.[quantity]));
      const row = compareGroup({
        quantity, group, sim: kept.map((e) => e.sim[quantity]), obs: kept.map((e) => e.obs[quantity]), t0_s: kept.map((e) => e.t0_s),
      }, cfg.compare);
      rows.push({ ...row, n_missing: events.length - kept.length, ...(group === "all" ? { n_unbanded: nUnbanded } : {}) });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------
// Simulation side

export const SIM_NOISE_MODE = "paired_residual";

function requireSimNoise(sim_noise) {
  if (sim_noise !== SIM_NOISE_MODE) throw new Error(`sim_noise must be "${SIM_NOISE_MODE}" (user decision G32A-16); no default is applied`);
}

// trace: { t_s, x } (the simulated follower's longitudinal position on the replay support, on the same time axis as the
// residual). smoothing = params.ngsim.smoothing; options = { sim_noise: params.ngsim.compare.sim_noise, residual } with
// residual = { t_s, r_m } from followerResidual. The residual is added to x at the matching sample times (within TIME_EPS_S = 1e-6 s;
// samples outside the residual window get no noise; a sample inside it with no matching residual time throws), then the same
// filter (Thiemann method (ii), same kernel widths and cutoff as the observed tracks, design spec 7.4.4) is applied.
export function smoothSim(trace, smoothing, { sim_noise, residual } = {}) {
  requireSimNoise(sim_noise);
  if (!Array.isArray(trace?.t_s) || !Array.isArray(trace?.x) || trace.t_s.length !== trace.x.length) throw new Error("smoothSim needs trace.t_s and trace.x arrays of equal length");
  if (!residual || !Array.isArray(residual.t_s) || !Array.isArray(residual.r_m) || residual.t_s.length !== residual.r_m.length || residual.t_s.length === 0) {
    throw new Error("smoothSim needs the observed follower residual { t_s, r_m } (equal length, not empty)");
  }
  const tol = TIME_EPS_S, first = residual.t_s[0], last = residual.t_s[residual.t_s.length - 1];
  let unmatched = 0;
  const x = trace.x.map((xi, i) => {
    const t = trace.t_s[i];
    if (t < first - tol || t > last + tol) return xi;
    let lo = 0, hi = residual.t_s.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (residual.t_s[mid] < t) lo = mid + 1; else hi = mid; }
    for (const j of [lo - 1, lo]) if (j >= 0 && Math.abs(residual.t_s[j] - t) <= tol) return xi + residual.r_m[j];
    unmatched++;
    return xi;
  });
  if (unmatched > 0) throw new Error(`smoothSim: ${unmatched} simulated samples inside the residual window have no residual sample within ${tol} s (time grids differ)`);
  return thiemannSmooth(trace.t_s, x, smoothing);
}
