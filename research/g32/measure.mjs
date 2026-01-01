// G32 phase A post-processing measurements (design spec 4.2 and 7.4, Task 5 brief).
// Everything here only reads the existing CorridorWorld.step() output ({ observation, applied_actions, events }) or a
// VehicleBody sample list; the core and the physics are not touched and nothing is imported.
//
// Trace = { id, dt_s, tick[], t_s[], x[], y[], speed[], vy[], accel[], length_m, width_m, ay? }.
//   x is the longitudinal axis (position_m[0]); speed is the x component of velocity_mps; y and vy are lateral.
//   t_s = tick * dt_s (the observation of tick k is the state after step k). accel[k] is the backward difference of
//   speed over the actual time between the two samples; the first sample has accel null.
//   ay is only set by traceFromBody (the body's own lateral acceleration); read it with bodyLateralAccel.
// A measure with no event to measure returns null (or Infinity for TTC); it never throws and never invents a value.

export const BRAKE_THRESHOLD_MPS2 = 0.1; // same value as brakeThreshold in research/corridor-pileup-response.mjs

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

function requireDt(dt_s) {
  if (!isNum(dt_s) || !(dt_s > 0)) throw new Error("trace needs a positive dt_s");
}

function accelOf(t_s, speed) {
  return speed.map((v, k) => (k === 0 ? null : (v - speed[k - 1]) / (t_s[k] - t_s[k - 1])));
}

export function traceFromFrames(frames, id, dt_s) {
  requireDt(dt_s);
  const tr = { id, dt_s, tick: [], t_s: [], x: [], y: [], speed: [], vy: [], accel: [], length_m: null, width_m: null };
  for (const frame of frames) {
    const agent = frame?.observation?.agents?.find((a) => a.id === id);
    if (!agent) continue;
    const tick = frame.observation.tick;
    tr.tick.push(tick);
    tr.t_s.push(tick * dt_s);
    tr.x.push(agent.position_m[0]);
    tr.y.push(agent.position_m[1]);
    tr.speed.push(agent.velocity_mps[0]);
    tr.vy.push(agent.velocity_mps[1]);
    tr.length_m ??= agent.length_m;
    tr.width_m ??= agent.width_m;
  }
  tr.accel = accelOf(tr.t_s, tr.speed);
  return tr;
}

// samples: { t_s, x, y, speed, ay }[]; meta: { id, dt_s, length_m, width_m }. vy is the backward difference of y
// (the first sample copies the second), because a body sample carries only the lateral acceleration.
export function traceFromBody(samples, meta) {
  requireDt(meta?.dt_s);
  const dt_s = meta.dt_s;
  const t_s = samples.map((s) => s.t_s), y = samples.map((s) => s.y);
  const tick = t_s.map((t) => Math.round(t / dt_s));
  if (new Set(tick).size !== tick.length) throw new Error("traceFromBody: two samples fall on the same tick after rounding (check dt_s and t_s)");
  const vy = y.map((v, k) => (k === 0 ? 0 : (v - y[k - 1]) / (t_s[k] - t_s[k - 1])));
  if (vy.length > 1) vy[0] = vy[1];
  const speed = samples.map((s) => s.speed);
  return {
    id: meta.id, dt_s, tick, t_s, x: samples.map((s) => s.x), y, speed, vy,
    accel: accelOf(t_s, speed), length_m: meta.length_m, width_m: meta.width_m, ay: samples.map((s) => s.ay),
  };
}

const inRange = (tr, k, from_tick, to_tick) => tr.tick[k] >= from_tick && tr.tick[k] <= to_tick;

// onset_s is the start of the sample interval whose speed drop first reaches the threshold (t_s[k-1]), so the onset is
// never later than the first sample that shows the braking.
export function firstBrakeOnset(trace, { from_tick, t0_s, threshold_mps2 = BRAKE_THRESHOLD_MPS2 }) {
  for (let k = 1; k < trace.tick.length; k++) {
    if (trace.tick[k] < from_tick || trace.accel[k] === null) continue;
    if (-trace.accel[k] >= threshold_mps2) {
      const onset_s = trace.t_s[k - 1];
      return { tick: trace.tick[k], onset_s, rel_t0_s: onset_s - t0_s };
    }
  }
  return null;
}

// Largest deceleration (a positive number) in [from_tick, to_tick]; 0 if the car only accelerates; null without samples.
export function peakDecel(trace, { from_tick, to_tick }) {
  let best = null;
  for (let k = 0; k < trace.tick.length; k++) {
    if (trace.accel[k] === null || !inRange(trace, k, from_tick, to_tick)) continue;
    const d = 0 - trace.accel[k];
    if (best === null || d > best) best = d;
  }
  return best === null ? null : Math.max(best, 0);
}

// jerk[k] = (accel[k] - accel[k-1]) / (t_s[k] - t_s[k-1]); null where either acceleration is missing (k < 2).
export function jerkSeries(trace) {
  return trace.accel.map((a, k) => (k === 0 || a === null || trace.accel[k - 1] === null ? null
    : (a - trace.accel[k - 1]) / (trace.t_s[k] - trace.t_s[k - 1])));
}

// max_abs_mps3 is the largest |jerk|; max_rise_mps3 the largest positive jerk (0 if the acceleration never rises).
export function peakJerk(trace, { from_tick, to_tick }) {
  const jerk = jerkSeries(trace);
  let abs = null, rise = null;
  for (let k = 0; k < jerk.length; k++) {
    if (jerk[k] === null || !inRange(trace, k, from_tick, to_tick)) continue;
    abs = abs === null ? Math.abs(jerk[k]) : Math.max(abs, Math.abs(jerk[k]));
    rise = rise === null ? jerk[k] : Math.max(rise, jerk[k]);
  }
  return abs === null ? null : { max_abs_mps3: abs, max_rise_mps3: Math.max(rise, 0) };
}

function byTick(trace) {
  return new Map(trace.tick.map((tick, k) => [tick, k]));
}

// Same-tick pairs only. Net gap = leader.x - follower.x - (lengths)/2 (bumper to bumper). Ticks where the follower is
// not faster than the leader do not count; an overlap (gap <= 0) while closing in gives TTC 0.
export function minTtc(follower, leader) {
  const at = byTick(leader);
  let best = Infinity, bestTick = null;
  for (let k = 0; k < follower.tick.length; k++) {
    const j = at.get(follower.tick[k]);
    if (j === undefined) continue;
    const closing = follower.speed[k] - leader.speed[j];
    if (!(closing > 0)) continue;
    const gap = leader.x[j] - follower.x[k] - (leader.length_m + follower.length_m) / 2;
    const ttc = Math.max(gap, 0) / closing;
    if (ttc < best) { best = ttc; bestTick = follower.tick[k]; }
  }
  return { min_ttc_s: best, tick: bestTick };
}

// Lateral acceleration as the backward difference of vy (first sample null).
export function lateralAccel(trace) {
  return trace.vy.map((v, k) => (k === 0 ? null : (v - trace.vy[k - 1]) / (trace.t_s[k] - trace.t_s[k - 1])));
}

// The body's own lateral acceleration from traceFromBody (null per sample where missing; all null for a frame trace).
export function bodyLateralAccel(trace) {
  return trace.tick.map((_, k) => (Array.isArray(trace.ay) && isNum(trace.ay[k]) ? trace.ay[k] : null));
}

export function peakLateralAccel(trace) {
  let best = null;
  for (const a of lateralAccel(trace)) if (a !== null && (best === null || Math.abs(a) > best)) best = Math.abs(a);
  return best;
}

// Time at which the leading body edge (y + direction * width / 2) first reaches line_y_m, linearly interpolated between
// the two samples around it. null only if it never crosses. If the edge is already at or past the line at the first
// sample the crossing time is unknown: that throws (a caller bug, the trace must start before the crossing).
export function t0BodyEdgeCrossing(trace, { line_y_m, direction }) {
  if (direction !== 1 && direction !== -1) throw new Error("direction must be 1 or -1");
  const edge = trace.y.map((y) => direction * y + trace.width_m / 2), line = direction * line_y_m;
  if (edge.length > 0 && edge[0] >= line) throw new Error("t0BodyEdgeCrossing: the body edge is already past the line at the first sample; start the trace earlier");
  for (let k = 1; k < edge.length; k++) {
    if (edge[k] >= line && edge[k - 1] < line) {
      return trace.t_s[k - 1] + ((line - edge[k - 1]) / (edge[k] - edge[k - 1])) * (trace.t_s[k] - trace.t_s[k - 1]);
    }
  }
  return null;
}

// Front-to-front spacing (leader front minus follower front, x as centre) at the ticks both traces have.
export function spacingFrontToFront(follower, leader) {
  const at = byTick(leader), out = [];
  for (let k = 0; k < follower.tick.length; k++) {
    const j = at.get(follower.tick[k]);
    if (j === undefined) continue;
    const spacing_m = (leader.x[j] + leader.length_m / 2) - (follower.x[k] + follower.length_m / 2);
    out.push({ tick: follower.tick[k], t_s: follower.t_s[k], spacing_m, follower_speed_mps: follower.speed[k] });
  }
  return out;
}

// First sample at or after t0_s (and within max_s) whose time headway (front-to-front spacing / follower speed, the
// NGSIM time_headway definition) reaches fraction * pre_thw_s. time_s is measured from t0_s on the sample grid.
// Samples with a follower speed of 0 or below min_speed_mps (default 0) are skipped. No such sample within max_s -> { time_s: max_s, recovered: false };
// no usable sample at all in the window -> null.
export function headwayRecovery(follower, leader, { t0_s, pre_thw_s, fraction = 0.9, max_s, min_speed_mps = 0 }) {
  if (!isNum(max_s) || !(max_s > 0)) throw new Error("headwayRecovery needs a finite positive max_s");
  const target = fraction * pre_thw_s, slack = 1e-9;
  let usable = 0;
  for (const s of spacingFrontToFront(follower, leader)) {
    const rel = s.t_s - t0_s;
    if (rel < -slack || rel > max_s + slack || !(s.follower_speed_mps > 0) || s.follower_speed_mps < min_speed_mps) continue;
    usable++;
    if (s.spacing_m / s.follower_speed_mps >= target) return { time_s: Math.max(rel, 0), recovered: true };
  }
  return usable === 0 ? null : { time_s: max_s, recovered: false };
}
