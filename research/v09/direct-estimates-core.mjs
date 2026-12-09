// v0.9 Task 13 (direct estimates, open loop): the pure parts. Procedures are registered in
// docs/superpowers/research/2026-12-09-v09-rules-register.md "T13 登記" (T13-5 to T13-14); a constant here names its row.
// Nothing here reads a file: the frames, the geometry and the numbers come in as arguments (the gated readers are in direct-estimates.mjs).
import { leaderBrakingSpeed } from "../corridor-leader-braking.mjs";

export const TYPES = ["car", "motorcycle"];
export const LATERAL_EVENT_M = 1.0; // T13-6: lateral displacement within 2 s that counts as a lane change
export const EXCLUDE_S = 2; // K-528
export const MIN_SEGMENT_S = 10; // T13-6
export const WINDOW_S = 30; // T13-6
export const ENTRY_RUN_IN_M = 12; // K-528
export const ENTRY_STOP_BRAKING_MPS2 = 4.0; // T13-6: profile.h car braking, the stopping distance beyond the 12 m
export const MAX_GAP_M = 60; // T13-5
export const STOPPED_MPS = 0.5; // T13-7a (T13-7 registered 0.2, which gave no event)
export const STOPPED_MIN_S = 2; // T13-7
export const FREE_TIME_GAP_S = 5; // T13-10
export const FREE_MIN_SPEED_MPS = 3; // T13-10
export const T_GRID = Array.from({ length: 57 }, (_, i) => Math.round((0.2 + 0.05 * i) * 1e6) / 1e6); // T13-8: 0.2 .. 3.0 s
export const EQ_MIN_SPEED_MPS = 3; // T13-8 cross-check
export const EQ_MAX_ACCEL = 0.5;
export const EQ_MAX_RELATIVE = 1.0;
export const HARD_BRAKE_MPS2 = -3.0; // T13-14
export const HARD_BRAKE_NEAR_M = 30;
export const CUT_IN_LATERAL_EXTRA_M = 0.5;
// profile.h N-001 current values (T13-8: a and b are held at the engine's current class values, b is the maximum capability).
export const CURRENT = { car: { a: 2.4, b: 4.0, s0: 1.7 }, motorcycle: { a: 3.0, b: 3.5, s0: 0.7 } };

const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
const finite = v => typeof v === "number" && Number.isFinite(v);

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
export const median = values => quantile(values.filter(finite).toSorted((a, b) => a - b), 0.5);
export const mean = values => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);
export const sd = values => {
  if (values.length < 2) return null;
  const m = mean(values);
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
};

/** The through-movement coordinates of one frame row (T13-5). `geometry` = { d, stopS, upstreamS, entryLabel, exitLabel }. */
export function bodyOf(agent, geometry) {
  const front = [agent.source_front_xy_m[0], -agent.source_front_xy_m[1]];
  const rear = [agent.source_rear_xy_m[0], -agent.source_rear_xy_m[1]];
  const d = geometry.d;
  const perp = [-d[1], d[0]];
  const sFront = dot(front, d);
  const sRear = dot(rear, d);
  const mid = [(front[0] + rear[0]) / 2, (front[1] + rear[1]) / 2];
  return { id: agent.id, type: agent.type, sFront, sRear, n: dot(mid, perp), w: agent.width_m, len: agent.length_m,
    v: agent.source_speed_mps, a: agent.source_acceleration_mps2 };
}

export function inStream(agent, geometry) {
  return agent.valid && TYPES.includes(agent.type) && agent.source_entry_label === geometry.entryLabel && agent.source_exit_label === geometry.exitLabel;
}

/**
 * Pass over the frames: per follower the per-tick rows of its leader (the nearest stream vehicle ahead with lateral overlap, gap <= 60 m),
 * while the follower's front is upstream of the stop line. Also records each vehicle's first observed position and every tick's body
 * (needed for the lateral-event, cut-in and hard-brake rules). Returns { vehicles, rows } where rows[id] = [{ tick, leader, gap, ...}].
 */
export async function extractStream(frames, geometry) {
  const vehicles = new Map(); // id -> { type, firstS, firstTick, ticks: Map(tick -> body) }
  const rows = new Map(); // follower id -> array of per-tick pair rows
  for await (const frame of frames) {
    const stream = [];
    for (const agent of frame.agents) {
      if (!inStream(agent, geometry)) continue;
      const body = bodyOf(agent, geometry);
      if (![body.sFront, body.sRear, body.n, body.v].every(finite)) continue;
      stream.push(body);
      let rec = vehicles.get(body.id);
      if (!rec) { rec = { type: body.type, firstS: body.sFront, firstTick: frame.tick, w: body.w, len: body.len, ticks: new Map() }; vehicles.set(body.id, rec); }
      rec.ticks.set(frame.tick, { s: body.sFront, n: body.n, v: body.v, a: body.a });
    }
    for (const f of stream) {
      if (f.sFront >= geometry.stopS) continue;
      let best = null;
      for (const l of stream) {
        if (l === f) continue;
        const gap = l.sRear - f.sFront;
        if (!(gap > 0) || gap > MAX_GAP_M) continue;
        if (Math.abs(l.n - f.n) >= (l.w + f.w) / 2) continue;
        if (best === null || gap < best.gap) best = { l, gap };
      }
      let list = rows.get(f.id);
      if (!list) { list = []; rows.set(f.id, list); }
      list.push({ tick: frame.tick, leader: best ? best.l.id : null, leaderType: best ? best.l.type : null, gap: best ? best.gap : null,
        vF: f.v, aF: f.a, sF: f.sFront, nF: f.n, vL: best ? best.l.v : null, sLr: best ? best.l.sRear : null, nL: best ? best.l.n : null,
        wL: best ? best.l.w : null });
    }
  }
  return { vehicles, rows };
}

/** Ticks of a vehicle within `radius` ticks of a lateral displacement above LATERAL_EVENT_M over `span` ticks (T13-6). */
export function lateralEventTicks(vehicle, span, radius) {
  const marked = new Set();
  const ticks = [...vehicle.ticks.keys()].sort((x, y) => x - y);
  for (const t of ticks) {
    const before = vehicle.ticks.get(t - span);
    if (before && Math.abs(vehicle.ticks.get(t).n - before.n) > LATERAL_EVENT_M) for (let k = t - radius; k <= t + radius; k++) marked.add(k);
  }
  return marked;
}

/**
 * Pair segments (T13-6): per (follower, leader) maximal runs of consecutive ticks, same-type pair, after the entry rule (12 m + stopping
 * distance from the follower's first observed position), after removing 2 s around either vehicle's lateral event; runs of at least 10 s.
 * Each segment is cut into windows of at most 30 s (equal parts). `dt` is the tick length in seconds.
 */
export function pairSegments({ vehicles, rows }, dt, { minSegmentS = MIN_SEGMENT_S, runInM = ENTRY_RUN_IN_M, stopBraking = ENTRY_STOP_BRAKING_MPS2 } = {}) {
  const span = Math.round(EXCLUDE_S / dt);
  const minTicks = Math.round(minSegmentS / dt);
  const maxWindow = Math.round(WINDOW_S / dt);
  const lateral = new Map();
  const lateralOf = id => { if (!lateral.has(id)) lateral.set(id, lateralEventTicks(vehicles.get(id), span, span)); return lateral.get(id); };
  const segments = [];
  for (const [fid, list] of rows) {
    const follower = vehicles.get(fid);
    const fLat = lateralOf(fid);
    let run = [];
    const flush = () => {
      if (run.length >= minTicks) {
        const nWin = Math.ceil(run.length / maxWindow);
        const len = run.length / nWin;
        const windows = [];
        for (let i = 0; i < nWin; i++) windows.push(run.slice(Math.round(i * len), Math.round((i + 1) * len)));
        segments.push({ follower: fid, leader: run[0].leader, type: follower.type, leaderType: run[0].leaderType, rows: run, windows });
      }
      run = [];
    };
    for (const row of list) {
      const ok = row.leader !== null && row.leaderType === follower.type &&
        row.sF - follower.firstS >= runInM + (stopBraking > 0 ? row.vF ** 2 / (2 * stopBraking) : 0) &&
        !fLat.has(row.tick) && !lateralOf(row.leader).has(row.tick);
      const contiguous = run.length && run.at(-1).tick + 1 === row.tick && run.at(-1).leader === row.leader;
      if (!ok) { flush(); continue; }
      if (run.length && !contiguous) flush();
      run.push(row);
    }
    flush();
  }
  return segments;
}

/** Usable pair seconds per (clip, type) (T13-6: the 300 s per unit). */
export function pairSeconds(segments, dt) {
  const out = {};
  for (const type of TYPES) out[type] = segments.filter(s => s.type === type).reduce((sum, s) => sum + s.rows.length * dt, 0);
  return out;
}

/** Stopped-pair events (T13-7): runs of >= 2 s with both speeds below 0.2 m/s; one bumper gap (the median) per run. */
export function stoppedPairGaps(segments, dt) {
  const minTicks = Math.round(STOPPED_MIN_S / dt);
  const out = [];
  for (const seg of segments) {
    let run = [];
    const flush = () => { if (run.length >= minTicks) out.push({ type: seg.type, follower: seg.follower, leader: seg.leader, gap_m: median(run.map(r => r.gap)), seconds: run.length * dt }); run = []; };
    for (const row of seg.rows) {
      if (row.vF < STOPPED_MPS && row.vL < STOPPED_MPS) run.push(row); else flush();
    }
    flush();
  }
  return out;
}

/**
 * Open-loop replay of one window (T13-8): the leader's observed rear position and speed are replayed; the follower starts from its observed
 * state and follows min(v0, v + a dt, max(v - b dt, leaderBrakingSpeed(gap - s0, vL, bL, b, dt, T))). Returns the simulated bumper gaps
 * (one per tick, the first is the observed start).
 */
export function replayWindow(window, { T, s0, a, b, bLeader, v0, dt }) {
  let s = window[0].sF;
  let v = window[0].vF;
  const gaps = [window[0].sLr - s];
  for (let k = 0; k < window.length - 1; k++) {
    const row = window[k];
    const net = Math.max(0, row.sLr - s - s0);
    const safe = leaderBrakingSpeed(net, row.vL, bLeader, b, dt, T);
    const next = Math.min(v0, v + a * dt, Math.max(v - b * dt, safe));
    s += Math.max(0, next) * dt;
    v = Math.max(0, next);
    gaps.push(window[k + 1].sLr - s);
  }
  return gaps;
}

export function windowParams(window, type, s0, dt) {
  const speeds = window.map(r => r.vF).toSorted((x, y) => x - y);
  return { s0, a: CURRENT[type].a, b: CURRENT[type].b, bLeader: CURRENT[type].b, v0: quantile(speeds, 0.95), dt };
}

/** Sum of squared spacing errors and the number of ticks of a window at time headway T. */
export function windowSse(window, params, T) {
  const gaps = replayWindow(window, { ...params, T });
  let sse = 0;
  for (let k = 0; k < window.length; k++) sse += (gaps[k] - window[k].gap) ** 2;
  return { sse, n: window.length };
}

/** The T in the grid with the smallest total squared error over `windows` (T13-8: the pooled T). */
export function bestT(windows, paramsOf, grid = T_GRID) {
  let best = null;
  const profile = [];
  for (const T of grid) {
    let sse = 0;
    let n = 0;
    for (const w of windows) { const r = windowSse(w, paramsOf(w), T); sse += r.sse; n += r.n; }
    profile.push({ T, rmse: Math.sqrt(sse / n) });
    if (best === null || sse < best.sse) best = { T, sse, n, rmse: Math.sqrt(sse / n) };
  }
  return { ...best, profile };
}

/** Equilibrium time headway cross-check (T13-8): median over qualifying ticks of (gap - s0) / vF. */
export function equilibriumHeadways(segments, s0ByType) {
  const out = { car: [], motorcycle: [] };
  for (const seg of segments) {
    const s0 = s0ByType[seg.type];
    for (const r of seg.rows) {
      if (r.vF >= EQ_MIN_SPEED_MPS && Math.abs(r.aF) <= EQ_MAX_ACCEL && Math.abs(r.vF - r.vL) <= EQ_MAX_RELATIVE) out[seg.type].push((r.gap - s0) / r.vF);
    }
  }
  return out;
}

/** Free-flow speed sample (T13-10): the speed at the line ENTRY_RUN_IN_M upstream of the stop line, when nothing close is ahead. */
export function freeFlowSamples({ vehicles, rows }, geometry, desired) {
  const lineS = geometry.stopS - geometry.upstreamOffsetM;
  const out = { car: [], motorcycle: [] };
  for (const [id, list] of rows) {
    const vehicle = vehicles.get(id);
    if (vehicle.firstS >= lineS) continue;
    const at = list.find(r => r.sF >= lineS);
    if (!at || at.vF < FREE_MIN_SPEED_MPS) continue;
    if (at.gap !== null && at.gap / at.vF < FREE_TIME_GAP_S) continue;
    out[vehicle.type].push({ id, speed_mps: at.vF, factor: at.vF / desired[vehicle.type] });
  }
  return out;
}

/**
 * Counts for N-017 / N-018 (T13-14), over the pair rows of same-type followers before the stop line (not trimmed by the lateral rule, which
 * would remove the cut-ins themselves): hard-braking leaders (deceleration over 0.5 s <= -3.0 m/s^2, follower within 30 m behind; one event
 * per run of such ticks) and cut-ins (the follower's leader changes to a vehicle that was laterally clear 1 s earlier).
 */
export function reactionEventCounts({ vehicles, rows }, dt) {
  const half = Math.round(0.5 / dt);
  const second = Math.round(1.0 / dt);
  const out = { hard_brake: { car: 0, motorcycle: 0 }, cut_in: { car: 0, motorcycle: 0 } };
  for (const [fid, list] of rows) {
    const follower = vehicles.get(fid);
    let braking = false;
    let previousLeader = null;
    for (const row of list) {
      if (row.leader !== null && row.leaderType === follower.type) {
        const lead = vehicles.get(row.leader);
        const before = lead.ticks.get(row.tick - half);
        const hard = before && row.gap <= HARD_BRAKE_NEAR_M && (row.vL - before.v) / (half * dt) <= HARD_BRAKE_MPS2;
        if (hard && !braking) out.hard_brake[follower.type]++;
        braking = Boolean(hard);
        if (previousLeader !== null && previousLeader !== row.leader) {
          const earlier = lead.ticks.get(row.tick - second);
          const mine = follower.ticks.get(row.tick - second);
          if (earlier && mine && Math.abs(earlier.n - mine.n) > (row.wL + follower.w) / 2 + CUT_IN_LATERAL_EXTRA_M) out.cut_in[follower.type]++;
        }
        previousLeader = row.leader;
      } else { braking = false; if (row.leader === null) previousLeader = null; }
    }
  }
  return out;
}

// T13-18: comfort deceleration observed on approaches to a stop (not a capability).
export const DECEL_LOOKBACK_S = 10;
export const DECEL_MIN_PEAK_MPS = 3;
export const DECEL_MIN_PHASE_S = 1.5;
export const DECEL_LEADER_CLEAR_M = 20;
export const DECEL_STOP_MPS = 0.5;
export const DECEL_STOP_MARGIN_M = 2;

/**
 * One event per through vehicle: its first stop (speed below 0.5 m/s at or before the stop line plus 2 m) that follows a speed of at least 3 m/s
 * within the previous 10 s; the braking phase runs from the fastest tick of those 10 s to the stop; phases under 1.5 s, and phases in which a
 * leader was within 20 m, are dropped. Deceleration = (v_peak - v_stop) / phase seconds.
 */
export function approachDecelerations({ vehicles, rows }, geometry, dt) {
  const look = Math.round(DECEL_LOOKBACK_S / dt);
  const out = { car: [], motorcycle: [] };
  for (const [id, vehicle] of vehicles) {
    const ticks = [...vehicle.ticks.keys()].sort((x, y) => x - y);
    const gapAt = new Map((rows.get(id) ?? []).map(r => [r.tick, r.gap]));
    let stopTick = null;
    for (const t of ticks) {
      const state = vehicle.ticks.get(t);
      if (state.v < DECEL_STOP_MPS) { if (state.s <= geometry.stopS + DECEL_STOP_MARGIN_M) stopTick = t; break; }
    }
    if (stopTick === null) continue;
    let peakTick = null;
    for (let t = stopTick - look; t < stopTick; t++) {
      const state = vehicle.ticks.get(t);
      if (state && (peakTick === null || state.v > vehicle.ticks.get(peakTick).v)) peakTick = t;
    }
    if (peakTick === null || vehicle.ticks.get(peakTick).v < DECEL_MIN_PEAK_MPS) continue;
    const seconds = (stopTick - peakTick) * dt;
    if (seconds < DECEL_MIN_PHASE_S) continue;
    let ledByLeader = false;
    for (let t = peakTick; t <= stopTick; t++) { const gap = gapAt.get(t); if (gap !== undefined && gap !== null && gap <= DECEL_LEADER_CLEAR_M) { ledByLeader = true; break; } }
    if (ledByLeader) continue;
    out[vehicle.type].push({ decel_mps2: (vehicle.ticks.get(peakTick).v - vehicle.ticks.get(stopTick).v) / seconds, peak_mps: vehicle.ticks.get(peakTick).v, seconds });
  }
  return out;
}

/** Per pair, the median of the equilibrium net time headway over its qualifying ticks (T13-17 b); pairs with fewer than 5 qualifying ticks are skipped. */
export function equilibriumPairMedians(segments, s0ByType) {
  const out = { car: [], motorcycle: [] };
  for (const seg of segments) {
    const values = [];
    for (const r of seg.rows) {
      if (r.vF >= EQ_MIN_SPEED_MPS && Math.abs(r.aF) <= EQ_MAX_ACCEL && Math.abs(r.vF - r.vL) <= EQ_MAX_RELATIVE) values.push((r.gap - s0ByType[seg.type]) / r.vF);
    }
    if (values.length >= 5) out[seg.type].push(median(values));
  }
  return out;
}
