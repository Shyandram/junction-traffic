// v0.9 Task 13: direct (open-loop) estimates from the calibration data. Procedures: rules register "T13 登記" (T13-1 to T13-15).
// Data gate (T13-1): AMIT A03-01..03 only, through assertUsable(ledger, id, "fit") plus assertVerified (v1 ledger); Ankeng 2025-04-14 through
// assertVerifiedV2(ledgerV2, id, "fit"). No other clip or day is named anywhere in this file.
//
// Usage (repository root, Node 24):
//   node research/v09/direct-estimates.mjs following --out FILE            AMIT stream: pairs, s0, T, equilibrium cross-check, speed factor, event counts
//   node research/v09/direct-estimates.mjs ankeng --root DIR --out FILE    Ankeng 04-14 free-flow lane-minute speeds
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { assertUsable, assertVerified, loadLedger, ROOT } from "../../parity/ledger.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { AMIT_MOVEMENT, AMIT_RELEASE, trajectoryPrefix } from "../../parity/amit-source.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { readLockedFieldRun } from "../../parity/experiment.mjs";
import { join } from "node:path";
import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { loadAmitReplay } from "../amit-replay.mjs";
import {
  CURRENT, TYPES, T_GRID, bestT, equilibriumHeadways, extractStream, freeFlowSamples, median, pairSeconds, pairSegments, quantile, reactionEventCounts,
  stoppedPairGaps, windowParams, windowSse, sd, mean, approachDecelerations, equilibriumPairMedians,
} from "./direct-estimates-core.mjs";

export const CALIBRATION_CLIPS = ["A03-01", "A03-02", "A03-03"]; // T13-1
export const ANKENG_CALIBRATION_DAY = "ankeng-2025-04-14"; // T13-1
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
const midpoint = line => [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2];

/** Gate every clip for `fit` (with its ledger files rehashed) before any file is opened. */
export async function gateCalibrationClips(clips = CALIBRATION_CLIPS, ledger = loadLedger()) {
  for (const clip of clips) assertUsable(ledger, `amit-${clip}`, "fit");
  for (const clip of clips) await assertVerified(ledger, `amit-${clip}`, "fit");
  return clips.map(clip => ledger.datasets.find(d => d.id === `amit-${clip}`));
}

/** The through geometry of a clip in the axis frame of T13-5. */
export function streamGeometry(map) {
  const { observation } = buildAmitThroughGeometry(map, { ...AMIT_MOVEMENT });
  const d = observation.upstream.direction_xy;
  return { d, stopS: dot(midpoint(observation.stop.line_m), d), upstreamS: dot(midpoint(observation.upstream.line_m), d),
    upstreamOffsetM: observation.upstream_offset_m, entryLabel: observation.entry_label, exitLabel: observation.exit_label };
}

async function followingUnit(dataset, clip, segmentOptions = {}) {
  const source = await loadAmitReplay(trajectoryPrefix(dataset, clip), { release: AMIT_RELEASE });
  const geometry = streamGeometry(source.map);
  const dt = source.profile.step_ns / 1e9;
  const stream = await extractStream(source.frames(), geometry);
  return { clip, geometry, dt, stream, segments: pairSegments(stream, dt, segmentOptions) };
}

const lognormalSummary = values => {
  const logs = values.filter(v => v > 0).map(Math.log);
  return { n: logs.length, median: logs.length ? Math.exp(mean(logs)) : null, sigma_log: sd(logs) };
};

/** Seeded bootstrap (T13-11): resample `units` with replacement, 10,000 times, seed 42 (a 32-bit LCG as parity/stats.mjs), statistic on the resample. */
export function bootstrapInterval(units, statistic, { draws = 10000, seed = 42 } = {}) {
  let state = seed >>> 0;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const values = [];
  for (let b = 0; b < draws; b++) {
    const sample = Array.from({ length: units.length }, () => units[Math.floor(next() * units.length)]);
    const v = statistic(sample);
    if (v !== null && Number.isFinite(v)) values.push(v);
  }
  values.sort((x, y) => x - y);
  return { lo: quantile(values, 0.025), hi: quantile(values, 0.975), draws: values.length };
}

export async function following(argv) {
  const out = resolve(flag(argv, "--out"));
  // --sensitivity: the T13-6 selection relaxed (minimum segment 5 s, no entry run-in). Reported as a sensitivity run, never an input (T13-16).
  const sensitivity = argv.includes("--sensitivity");
  const segmentOptions = sensitivity ? { minSegmentS: 5, runInM: 0, stopBraking: 0 } : {};
  const datasets = await gateCalibrationClips();
  const protocol = loadLockedProtocol();
  const desired = protocol.experiment_defaults.desired_mps;
  const units = [];
  for (const [i, clip] of CALIBRATION_CLIPS.entries()) units.push(await followingUnit(datasets[i], clip, segmentOptions));
  const dt = units[0].dt;

  const result = { schema: "v09-direct-following-v1", sensitivity, segment_options: segmentOptions, clips: CALIBRATION_CLIPS, dt_s: dt, desired_mps: desired, units: {}, classes: {} };
  const allSegments = [];
  for (const u of units) {
    const sec = pairSeconds(u.segments, dt);
    result.units[u.clip] = { pair_seconds: sec, below_300s: Object.fromEntries(TYPES.map(t => [t, sec[t] < 300])), segments: Object.fromEntries(TYPES.map(t => [t, u.segments.filter(s => s.type === t).length])),
      events: reactionEventCounts(u.stream, dt), free_flow_n: Object.fromEntries(TYPES.map(t => [t, freeFlowSamples(u.stream, u.geometry, desired)[t].length])) };
    for (const s of u.segments) allSegments.push({ ...s, clip: u.clip });
  }

  // s0 (T13-7)
  const stopped = allSegments.length ? units.flatMap(u => stoppedPairGaps(u.segments, dt).map(e => ({ ...e, clip: u.clip }))) : [];
  const s0 = {};
  for (const type of TYPES) {
    const gaps = stopped.filter(e => e.type === type).map(e => e.gap_m);
    s0[type] = { n: gaps.length, median_m: median(gaps), log: lognormalSummary(gaps),
      interval_95: gaps.length >= 2 ? bootstrapInterval(stopped.filter(e => e.type === type), s => median(s.map(e => e.gap_m))) : null,
      quartiles: [quantile(gaps.toSorted((a, b) => a - b), 0.25), quantile(gaps.toSorted((a, b) => a - b), 0.75)], clips: Object.fromEntries(CALIBRATION_CLIPS.map(c => [c, stopped.filter(e => e.type === type && e.clip === c).length])) };
  }
  result.s0 = s0;
  // s0 used in the replay: the estimate where n >= 30 (a two-parameter cell, T13-2; 10 to 29 has no upper-level scale here), else the engine's current value (T13-7)
  const s0Used = Object.fromEntries(TYPES.map(t => [t, s0[t].n >= 30 ? s0[t].median_m : CURRENT[t].s0]));
  result.s0_used_in_replay = s0Used;

  // T (T13-8, T13-9)
  for (const type of TYPES) {
    const segs = allSegments.filter(s => s.type === type);
    const windows = segs.flatMap(s => s.windows.map(w => ({ w, seg: s })));
    const paramsOf = w => windowParams(w, type, s0Used[type], dt);
    const pooled = windows.length ? bestT(windows.map(x => x.w), paramsOf) : null;
    // per pair: best T over its windows; split halves (alternate windows) for the noise correction
    const perPair = segs.map(s => {
      const own = s.windows;
      const t = bestT(own, paramsOf).T;
      let half = null;
      if (own.length >= 2) {
        const a = own.filter((_, i) => i % 2 === 0);
        const b = own.filter((_, i) => i % 2 === 1);
        half = Math.log(bestT(a, paramsOf).T) - Math.log(bestT(b, paramsOf).T);
      }
      return { clip: s.clip, follower: s.follower, T: t, half_diff_log: half, seconds: s.rows.length * dt };
    });
    const logs = perPair.map(p => Math.log(p.T));
    const diffs = perPair.map(p => p.half_diff_log).filter(v => v !== null);
    const sigmaRaw = sd(logs);
    const noiseVar = diffs.length >= 2 ? diffs.reduce((s, v) => s + v * v, 0) / diffs.length / 4 : null;
    const eq = equilibriumHeadways(segs, s0Used)[type];
    const nPairs = perPair.length;
    result.classes[type] = {
      windows: windows.length, pairs: nPairs, ticks: segs.reduce((s, x) => s + x.rows.length, 0), seconds: segs.reduce((s, x) => s + x.rows.length * dt, 0),
      pooled_T: pooled && { T: pooled.T, rmse_m: pooled.rmse, n_ticks: pooled.n, profile: pooled.profile.filter((_, i) => i % 4 === 0), at_bound: pooled.T === T_GRID[0] || pooled.T === T_GRID.at(-1) },
      pooled_T_interval_95: nPairs >= 2 ? (() => {
        // per pair the squared-error profile over the whole grid once; a resample only sums profiles (T13-11: 10,000 draws, pair = unit)
        const profiles = segs.map(s => { const sse = T_GRID.map(() => 0); for (const w of s.windows) T_GRID.forEach((T, i) => { sse[i] += windowSse(w, paramsOf(w), T).sse; }); return sse; });
        return bootstrapInterval(profiles, sample => { let best = 0; let bestSse = Infinity; T_GRID.forEach((_, i) => { const t = sample.reduce((s, p) => s + p[i], 0); if (t < bestSse) { bestSse = t; best = i; } }); return T_GRID[best]; });
      })() : null,
      pair_T: { n: nPairs, median: median(perPair.map(p => p.T)), sigma_log_raw: sigmaRaw, noise_var_log: noiseVar,
        sigma_log_corrected: nPairs >= 30 && sigmaRaw !== null && noiseVar !== null ? Math.sqrt(Math.max(0, sigmaRaw ** 2 - noiseVar)) : null,
        at_grid_bound_share: nPairs ? perPair.filter(p => p.T === T_GRID[0] || p.T === T_GRID.at(-1)).length / nPairs : null },
      equilibrium: { n_ticks: eq.length, median_s: median(eq), quartiles: [quantile(eq.toSorted((a, b) => a - b), 0.25), quantile(eq.toSorted((a, b) => a - b), 0.75)] },
      v0_rule: "95th percentile of the follower's observed speed in the window (T13-8)",
      per_pair_T: perPair.map(({ follower, ...row }) => row),
    };
  }

  // free-flow speed factor (T13-10)
  const free = { car: [], motorcycle: [] };
  for (const u of units) { const f = freeFlowSamples(u.stream, u.geometry, desired); for (const t of TYPES) free[t].push(...f[t].map(x => ({ ...x, clip: u.clip }))); }
  result.speed_factor = Object.fromEntries(TYPES.map(t => [t, { n: free[t].length, ...lognormalSummary(free[t].map(x => x.factor)), speed_median_mps: median(free[t].map(x => x.speed_mps)),
    interval_95: free[t].length >= 2 ? bootstrapInterval(free[t], s => median(s.map(x => x.factor))) : null, desired_mps: desired[t] }]));

  // reaction events (T13-14)
  result.reaction_events = { hard_brake: { car: 0, motorcycle: 0 }, cut_in: { car: 0, motorcycle: 0 } };
  for (const u of units) for (const k of Object.keys(result.reaction_events)) for (const t of TYPES) result.reaction_events[k][t] += result.units[u.clip].events[k][t];

  // T13-17 samples (the family comparison reads them) and T13-18 comfort deceleration
  result.samples = { speed_factor: Object.fromEntries(TYPES.map(t => [t, free[t].map(x => x.factor)])),
    headway_pair_median_s: { car: [], motorcycle: [] } };
  for (const t of TYPES) result.samples.headway_pair_median_s[t] = units.flatMap(u => equilibriumPairMedians(u.segments, s0Used)[t]);
  const decel = { car: [], motorcycle: [] };
  for (const u of units) { const d = approachDecelerations(u.stream, u.geometry, dt); for (const t of TYPES) decel[t].push(...d[t]); }
  result.comfort_decel = Object.fromEntries(TYPES.map(t => {
    const values = decel[t].map(x => x.decel_mps2);
    const sorted = values.toSorted((a, b) => a - b);
    return [t, { n: values.length, median_mps2: median(values), quartiles: [quantile(sorted, 0.25), quantile(sorted, 0.75)], min: sorted[0] ?? null, max: sorted.at(-1) ?? null,
      log: lognormalSummary(values), interval_95: values.length >= 2 ? bootstrapInterval(values, s => median(s)) : null, peak_speed_median_mps: median(decel[t].map(x => x.peak_mps)), samples: values }];
  }));

  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ written: out, pairs: Object.fromEntries(TYPES.map(t => [t, result.classes[t].pairs])), s0_n: Object.fromEntries(TYPES.map(t => [t, s0[t].n])) }));
}

/** T13-10 (Ankeng): lane-minute speeds per station, all and free-flow (flow <= 12 veh per lane-minute); derived summaries only. */
export const FREE_LANE_MINUTE_VEH = 12; // T13-10 (720 veh/h/lane)
export function laneMinuteSummary(rows) {
  const by = new Map();
  for (const r of rows) { if (!by.has(r.station)) by.set(r.station, []); by.get(r.station).push(r); }
  const sorted = values => values.toSorted((a, b) => a - b);
  const spread = values => { const v = sorted(values); return v.length ? { n: v.length, p10: quantile(v, 0.1), p50: quantile(v, 0.5), p90: quantile(v, 0.9) } : { n: 0 }; };
  const kmh = values => values.map(v => v / 3.6);
  return Object.fromEntries([...by].map(([station, list]) => {
    const withSpeed = list.filter(r => r.volume !== null && r.speed_kph !== null);
    const free = withSpeed.filter(r => r.volume <= FREE_LANE_MINUTE_VEH);
    return [station, { lane_minutes: list.length, with_speed: withSpeed.length, free_flow: free.length,
      speed_mps_all: spread(kmh(withSpeed.map(r => r.speed_kph))), speed_mps_free: spread(kmh(free.map(r => r.speed_kph))),
      volume_per_lane_minute: spread(withSpeed.map(r => r.volume)), occupancy_pct: spread(withSpeed.map(r => r.occupancy_pct).filter(finite)) }];
  }));
}
const finite = v => typeof v === "number" && Number.isFinite(v);

export async function ankeng(argv) {
  const root = resolve(flag(argv, "--root", ROOT));
  const out = resolve(flag(argv, "--out"));
  const { loadAnkengDay } = await import("../../parity/ankeng-run-cpp.mjs");
  const day = await loadAnkengDay(ANKENG_CALIBRATION_DAY, { ledger: loadLedgerV2(), root, purpose: "fit" });
  const rows = [];
  for (const bin of day.field.bins) for (const det of bin.detectors) for (const lane of det.lanes) {
    rows.push({ station: det.id, volume: lane.volume, speed_kph: lane.speed_kph, occupancy_pct: lane.occupancy_pct });
  }
  const summary = { schema: "v09-direct-ankeng-v1", day: ANKENG_CALIBRATION_DAY, purpose: "fit", minutes: day.field.bins.length, stations: laneMinuteSummary(rows),
    note: "lane-minute means: the scenario sets each vehicle's desired speed from the VD lane-minute speed (vd_origin), so the factor's centre is 1 by construction and the vehicle spread is not in the data" };
  writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ written: out, stations: Object.keys(summary.stations) }));
}

/** The start rows of the calibration clips (T13-3 input), read through the gate and the field-run lock (as `parity/cli.mjs starts`, from --field DIR). */
export async function starts(argv) {
  const dir = resolve(flag(argv, "--field"));
  const out = resolve(flag(argv, "--out"));
  await gateCalibrationClips();
  const protocol = loadLockedProtocol();
  const rows = CALIBRATION_CLIPS.flatMap(clip => {
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    if (!entry) throw new Error(`T13 starts: protocol.inputs.field_runs has no ${clip}`);
    const run = readLockedFieldRun(join(dir, `${clip}.json`), entry, clip);
    return run.cycles.flatMap(cycle => cycle.starts.map(row => ({ clip, step_s: run.step_ns / 1e9, green_start_ns: cycle.green_start_ns, coverage: cycle.coverage, ...row })));
  });
  writeFileSync(out, `${JSON.stringify(rows, null, 1)}\n`);
  console.log(JSON.stringify({ written: out, rows: rows.length }));
}

/** The stop-line samples (T13-4): `fitSetbackSamples` over the field runs (A03 only), through the gate. */
export async function stops(argv) {
  const dir = resolve(flag(argv, "--field"));
  const out = resolve(flag(argv, "--out"));
  const { fitSetbackSamples, setbackSiteOffsets } = await import("../../parity/setback-fit.mjs");
  const ledger = loadLedger();
  await gateCalibrationClips(CALIBRATION_CLIPS, ledger);
  const protocol = loadLockedProtocol();
  const runs = CALIBRATION_CLIPS.map(clip => readLockedFieldRun(join(dir, `${clip}.json`), protocol.inputs.field_runs.find(r => r.clip === clip), clip));
  const fit = fitSetbackSamples(runs, { ledger, siteOffsetM: setbackSiteOffsets(protocol) });
  const residuals = Object.fromEntries(TYPES.map(t => [t, fit.residual_by_type_m[t]]));
  const pooled = TYPES.flatMap(t => residuals[t]);
  // cycles are the bootstrap unit (T13-11)
  const cycleRows = fit.cycles.map(c => ({ ...c, residual: c.stop_distance_m - fit.site_offset_m[c.clip.slice(0, 3)][c.type] }));
  const summary = {
    schema: "v09-direct-stop-v1", site_offset_m: fit.site_offset_m, n_by_type: fit.n_by_type, residual_by_type_m: residuals, by_type_m_g15: fit.by_type_m,
    n_residual_negative_by_type: fit.n_residual_negative_by_type,
    pooled: { n: pooled.length, median_m: median(pooled), interval_95: bootstrapInterval(cycleRows, s => median(s.map(c => c.residual))),
      mean_m: mean(pooled), quartiles: [quantile(pooled.toSorted((a, b) => a - b), 0.25), quantile(pooled.toSorted((a, b) => a - b), 0.75)] },
    by_type: Object.fromEntries(TYPES.map(t => [t, { n: residuals[t].length, median_m: median(residuals[t]), min_m: Math.min(...residuals[t]), max_m: Math.max(...residuals[t]) }])),
  };
  writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ written: out, n: summary.n_by_type, pooled: summary.pooled }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, ...rest] = process.argv.slice(2);
  const commands = { following, ankeng, starts, stops };
  if (!commands[command]) { console.error(`usage: node research/v09/direct-estimates.mjs <${Object.keys(commands).join("|")}> ...`); process.exit(2); }
  await commands[command](rest);
}
