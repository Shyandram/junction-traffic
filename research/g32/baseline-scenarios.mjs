// G32 phase A baseline scenarios: E1 lateral excursion, E2 scripted cut-in, E3 legal roadside avoidance, and existing-demo adapters (Tasks 16 & 17).
// Notes on E1 baseline metrics under the current CorridorWorld:
// - first_brake.rel_t0_s can be negative: same_lane_rear sees the physics.moving ego as a zero-speed roadside_stop from
//   takeover_tick (so it brakes before t0_s), and adjacent_lane can brake slightly before t0_s because CorridorWorld
//   projects ego's yaw-rotated footprint corner across y = lane_width_m / 2 before the unrotated y + width_m / 2 check.
// - min_ttc.min_ttc_s is Infinity (tick: null) in E1 because ego holds constant speed_mps while followers only decelerate
//   (closing speed <= 0), so min_ttc is uninformative for E1 in the baseline. Note: JSON.stringify / canonicalJson
//   serialise Infinity as null (distinguish "no closing" by min_ttc.tick === null).
// Notes on E2 baseline metrics under the current CorridorWorld:
// - The core rear car perceives the physics.moving cutter as a speed-0 roadside_stop (corridor-roadside-stops.mjs:187);
//   this baseline records the status quo. Consequently, cutter_slower_by_mps does not alter rear perception, and
//   headway_recovery can appear recovered solely because the rear brakes toward 0 while the cutter pulls away
//   (both cutter_speed_mps and rear_min_speed_mps are recorded per row to prevent misreading).
// - The scene is set up with a 3.0 s headway to old_leader (E2_MIN_PRE_THW_S, or thw_at_t0_s + 1.0 s), but pre_thw_s is the
//   MEASURED mean headway over pre_thw_window_s, so the headway_recovery target is 0.9 x the measured value and can
//   differ from 2.7 s when the rear adjusts before t0 (e.g. it starts reacting to the cutter early). pre_thw_s is recorded per row.
// Notes on E3:
// - t0 is the first moment the lead vehicle's leading body edge (y + width/2) crosses y = lane_width_m / 2 leaving `main`
//   (t0BodyEdgeCrossing with direction +1).
// - reveal_gap_m is the bumper-to-bumper longitudinal clearance from same_lane_rear's front to the obstruction's rear at t0_s.
// - headway_recovery is measured against the stationary obstruction (uninformative as the rear slows to a stop; disclosed per row).
import { compareEgoBraking } from "../corridor-ego-braking-demo.mjs";
import { compareMovingCrash } from "../corridor-moving-crash-demo.mjs";
import { runPileup } from "../corridor-pileup-demo.mjs";
import { createPileupResponseReplay } from "../corridor-pileup-response.mjs";
import { corridorVehicleFootprint } from "../corridor-world.mjs";
import { loadLocked } from "./acceptance.mjs";
import { firstBrakeOnset, headwayRecovery, minTtc, peakDecel, peakJerk, spacingFrontToFront, t0BodyEdgeCrossing, traceFromFrames } from "./measure.mjs";
import { excursionAccel, excursionProfile, excursionVelocity, movingRow, runScripted, smoothstep, twoLaneScenario } from "./scripted-actor.mjs";
import { TIME_EPS_S } from "./smooth.mjs";

const CAR_FOOTPRINT = corridorVehicleFootprint("car"); // 4.63 m x 1.78 m (research/corridor-world.mjs)
const TAKEOVER_TICK = 3; // assumed: tick 1 admits leader/rear, tick 2 admits remaining cars at full speed, tick 3 starts physics.moving takeover
const POST_EXCURSION_SETTLE_S = 2; // assumed: settle window after excursion returns to y=0 before physics.cleared
const E2_LC_START_TICK = 60; // assumed: 6.0 s steady cruise before cut-in starts so t0_s >= 6.5 s and [t0-5, t0-1] lies well after tick 2 admission
const E2_MIN_PRE_THW_S = 3.0; // assumed: 3.0 s pre-cut-in headway to old_leader (or thw_at_t0_s + 1.0 s) so old_leader stays ahead of cutter at t0
const E3_STOP_S_M = 300; // assumed: obstruction station in 900 m corridor, leaving >= 220 m before zone start for >= 5 s steady pre-t0 following

function carArrival(id, lane, entry_front_s_m, speed_mps, extra = {}) {
  return {
    id,
    type: "car",
    start_lane_id: lane,
    end_lane_id: lane,
    entry_front_s_m,
    desired_mps: speed_mps,
    entry_speed_mps: speed_mps,
    ...extra,
  };
}

function readLockBCutIn({ recovery_max_s, pre_thw_window_s, recovery_fraction } = {}) {
  if (recovery_max_s !== undefined && pre_thw_window_s !== undefined && recovery_fraction !== undefined) {
    return { recovery_max_s, pre_thw_window_s, recovery_fraction };
  }
  const cutIn = loadLocked("B").cut_in;
  return {
    recovery_max_s: recovery_max_s ?? cutIn.recovery_max_s,
    pre_thw_window_s: pre_thw_window_s ?? cutIn.pre_thw_window_s,
    recovery_fraction: recovery_fraction ?? cutIn.recovery_fraction,
  };
}

function meanPreThw(followerTrace, preLeaderTrace, t0_s, [winStartS, winEndS]) {
  const lo = t0_s + winStartS - TIME_EPS_S;
  const hi = t0_s + winEndS + TIME_EPS_S;
  let sum = 0;
  let count = 0;
  for (const s of spacingFrontToFront(followerTrace, preLeaderTrace)) {
    if (s.t_s < lo || s.t_s > hi || !(s.follower_speed_mps > 0)) continue;
    sum += s.spacing_m / s.follower_speed_mps;
    count++;
  }
  return count > 0 ? sum / count : null;
}

function interpolateTraceX(trace, t_s) {
  for (let k = 1; k < trace.t_s.length; k++) {
    if (trace.t_s[k] >= t_s && trace.t_s[k - 1] <= t_s) {
      const span = trace.t_s[k] - trace.t_s[k - 1];
      const alpha = span > 0 ? (t_s - trace.t_s[k - 1]) / span : 0;
      return trace.x[k - 1] + alpha * (trace.x[k] - trace.x[k - 1]);
    }
  }
  return null;
}

function realisedThwAtT0(followerTrace, leaderTrace, t0_s) {
  const gaps = spacingFrontToFront(followerTrace, leaderTrace);
  for (let k = 1; k < gaps.length; k++) {
    const a = gaps[k - 1], b = gaps[k];
    if (b.t_s >= t0_s && a.t_s <= t0_s) {
      const span = b.t_s - a.t_s;
      const alpha = span > 0 ? (t0_s - a.t_s) / span : 0;
      const spacing = a.spacing_m + alpha * (b.spacing_m - a.spacing_m);
      const speed = a.follower_speed_mps + alpha * (b.follower_speed_mps - a.follower_speed_mps);
      if (!(speed > 0)) return { thw_s: null, reason: "rear_stopped_at_t0" };
      if (!Number.isFinite(spacing) || !Number.isFinite(speed)) return { thw_s: null, reason: "non_finite_at_t0" };
      return { thw_s: spacing / speed, reason: null };
    }
  }
  return { thw_s: null, reason: "missing_t0_bracket" };
}

function minSpeedInWindow(trace, from_tick, to_tick) {
  let min = null;
  for (let k = 0; k < trace.tick.length; k++) {
    if (trace.tick[k] < from_tick || trace.tick[k] > to_tick) continue;
    if (min === null || trace.speed[k] < min) min = trace.speed[k];
  }
  return min;
}

function measureFollower(frames, id, leaderTrace, { dt_s, from_tick, to_tick, ref_t0_s, pre_thw_s, recovery_max_s, recovery_fraction }) {
  const trace = traceFromFrames(frames, id, dt_s);
  let safety_brake_events = 0;
  for (const frame of frames) {
    for (const event of frame.events) {
      if (event.type === "safety_brake" && event.agent_id === id) safety_brake_events++;
    }
  }
  return {
    first_brake: firstBrakeOnset(trace, { from_tick, t0_s: ref_t0_s }),
    peak_decel_mps2: peakDecel(trace, { from_tick, to_tick }),
    peak_jerk: peakJerk(trace, { from_tick, to_tick }),
    min_ttc: minTtc(trace, leaderTrace),
    safety_brake_events,
    ...(recovery_max_s !== undefined && {
      headway_recovery: pre_thw_s !== null
        ? headwayRecovery(trace, leaderTrace, { t0_s: ref_t0_s, pre_thw_s, fraction: recovery_fraction, max_s: recovery_max_s })
        : null,
    }),
  };
}

/** Expand grid.e1 into parameterized E1Case descriptors (grid is always passed in, never hardcoded). */
export function e1Cases(grid) {
  const e1 = grid?.e1;
  if (!e1) throw new Error("e1Cases: grid.e1 is required");
  const { corridor_length_m, lane_width_m, step_ns } = grid;
  const { speeds_mps, follower_thw_s, centre_offsets_m, crossings_m, ramp_s, hold_s, back_s } = e1;
  const out = [];
  for (const speed_mps of speeds_mps) {
    for (const thw_s of follower_thw_s) {
      for (const value_m of centre_offsets_m) {
        out.push({
          id: `e1-v${speed_mps}-thw${thw_s}-centre-${value_m}`,
          kind: "centre",
          value_m,
          offset_m: value_m,
          speed_mps,
          follower_thw_s: thw_s,
          ramp_s,
          hold_s,
          back_s,
          corridor_length_m,
          lane_width_m,
          step_ns,
        });
      }
      for (const value_m of crossings_m) {
        out.push({
          id: `e1-v${speed_mps}-thw${thw_s}-crossing-${value_m}`,
          kind: "crossing",
          value_m,
          offset_m: lane_width_m / 2 - CAR_FOOTPRINT.width_m / 2 + value_m,
          speed_mps,
          follower_thw_s: thw_s,
          ramp_s,
          hold_s,
          back_s,
          corridor_length_m,
          lane_width_m,
          step_ns,
        });
      }
    }
  }
  return out;
}

/** Run one E1 case on CorridorWorld and return { outcome, frames, metrics }. */
export function runE1(e1Case, { takeover_tick = TAKEOVER_TICK } = {}) {
  const dt_s = e1Case.step_ns / 1e9;
  const excursionTicks = Math.round((e1Case.ramp_s + e1Case.hold_s + e1Case.back_s) / dt_s);
  const settleTicks = Math.round(POST_EXCURSION_SETTLE_S / dt_s);
  const baseTick = takeover_tick ?? TAKEOVER_TICK;
  const durationTicks = baseTick + excursionTicks + settleTicks + 1;
  const clearTick = takeover_tick !== null ? takeover_tick + excursionTicks + settleTicks : null;
  const scenario = twoLaneScenario({
    length_m: e1Case.corridor_length_m,
    lane_width_m: e1Case.lane_width_m,
    step_ns: e1Case.step_ns,
    duration_ticks: durationTicks,
  });

  const rearFront0 = CAR_FOOTPRINT.length_m; // rear at s=0 on tick 1, matching corridor-disabled-vehicle-demo.mjs
  const egoEntryFront = rearFront0 + e1Case.speed_mps * dt_s + e1Case.follower_thw_s * e1Case.speed_mps;
  const adjEntryFront = rearFront0 + e1Case.speed_mps * dt_s;
  const excursionSpec = { offset_m: e1Case.offset_m, ramp_s: e1Case.ramp_s, hold_s: e1Case.hold_s, back_s: e1Case.back_s };
  const profileY = excursionProfile(excursionSpec);
  const profileVy = excursionVelocity(excursionSpec);
  const profileAy = excursionAccel(excursionSpec);

  let egoBaseX = null;
  let takeoverStartXTick = null;
  const frames = runScripted(scenario, (tick, lastFrame) => {
    const action = { target_tick: tick };
    if (tick === 1) {
      action.arrivals = [carArrival("same_lane_rear", "main", rearFront0, e1Case.speed_mps)];
    } else if (tick === 2) {
      action.arrivals = [
        carArrival("ego", "main", egoEntryFront, e1Case.speed_mps),
        carArrival("adjacent_lane", "adjacent", adjEntryFront, e1Case.speed_mps),
      ];
    }
    if (takeover_tick !== null && clearTick !== null && tick >= takeover_tick) {
      if (tick < clearTick) {
        if (egoBaseX === null) {
          const prevEgo = lastFrame?.observation?.agents?.find((a) => a.id === "ego");
          if (prevEgo) {
            egoBaseX = prevEgo.position_m[0];
            takeoverStartXTick = tick - 1;
          }
        }
        if (egoBaseX !== null) {
          const x_m = egoBaseX + (tick - takeoverStartXTick) * e1Case.speed_mps * dt_s;
          const elapsed_s = (tick - takeover_tick) * dt_s;
          const vy_mps = profileVy(elapsed_s);
          const ay_mps2 = profileAy(elapsed_s);
          const v2 = e1Case.speed_mps * e1Case.speed_mps + vy_mps * vy_mps;
          const yaw_rate_rad_s = v2 > 0 ? (e1Case.speed_mps * ay_mps2) / v2 : 0;
          action.physics = {
            moving: [movingRow({
              id: "ego",
              x_m,
              y_m: profileY(elapsed_s),
              speed_mps: e1Case.speed_mps,
              vy_mps,
              yaw_rate_rad_s,
            })],
          };
        }
      } else if (tick === clearTick) {
        action.physics = { cleared: ["ego"] };
      }
    }
    return action;
  });

  const egoMoved = frames.some((f) => f.observation?.agents?.some((a) => a.id === "ego" && a.physics_state === "moving"));
  if (!egoMoved) return { outcome: "no_event", frames, metrics: null };

  const egoTrace = traceFromFrames(frames, "ego", dt_s);
  const t0_s = t0BodyEdgeCrossing(egoTrace, { line_y_m: e1Case.lane_width_m / 2, direction: +1 });
  if (e1Case.kind === "crossing" && t0_s === null) return { outcome: "no_event", frames, metrics: null };

  const ref_t0_s = t0_s !== null ? t0_s : takeover_tick * dt_s;
  const measureOpts = { dt_s, from_tick: takeover_tick, to_tick: durationTicks, ref_t0_s };
  return {
    outcome: "ok",
    frames,
    metrics: {
      ego_physics_state_moving: egoMoved,
      t0_s,
      crossed_line: t0_s !== null,
      same_lane_rear: measureFollower(frames, "same_lane_rear", egoTrace, measureOpts),
      adjacent_lane: measureFollower(frames, "adjacent_lane", egoTrace, measureOpts),
    },
  };
}

function laneChangeMotion(lane_width_m, duration_s) {
  return (rel_s) => {
    if (rel_s <= 0) return { y_m: lane_width_m, vy_mps: 0, ay_mps2: 0 };
    if (rel_s >= duration_s) return { y_m: 0, vy_mps: 0, ay_mps2: 0 };
    const s = rel_s / duration_s;
    return {
      y_m: lane_width_m * (1 - smoothstep(s)),
      vy_mps: -(lane_width_m / duration_s) * 6 * s * (1 - s),
      ay_mps2: -(lane_width_m / (duration_s * duration_s)) * 6 * (1 - 2 * s),
    };
  };
}

function plannedCutInT0(lane_width_m, width_m, duration_s, lcStartTick, dt_s) {
  const motion = laneChangeMotion(lane_width_m, duration_s);
  const lcStartS = lcStartTick * dt_s;
  const endTick = lcStartTick + Math.ceil(duration_s / dt_s) + 1;
  const line = -lane_width_m / 2;
  let prevEdge = -lane_width_m + width_m / 2;
  let prevT = lcStartS;
  if (prevEdge >= line) return null;
  for (let tick = lcStartTick + 1; tick <= endTick; tick++) {
    const t_s = tick * dt_s;
    const edge = -motion(t_s - lcStartS).y_m + width_m / 2;
    if (edge >= line && prevEdge < line) {
      return prevT + ((line - prevEdge) / (edge - prevEdge)) * (t_s - prevT);
    }
    prevEdge = edge;
    prevT = t_s;
  }
  return null;
}

/** Expand grid.e2 into parameterized E2Case descriptors (2 x 3 x 2 x 3 = 36). */
export function e2Cases(grid) {
  const e2 = grid?.e2;
  if (!e2) throw new Error("e2Cases: grid.e2 is required");
  const { corridor_length_m, lane_width_m, step_ns } = grid;
  const { speeds_mps, cutter_slower_by_mps, lane_change_duration_s, thw_at_t0_s } = e2;
  const out = [];
  for (const speed_mps of speeds_mps) {
    for (const slower_by_mps of cutter_slower_by_mps) {
      for (const lane_change_duration_s_val of lane_change_duration_s) {
        for (const thw_s of thw_at_t0_s) {
          out.push({
            id: `e2-v${speed_mps}-slower${slower_by_mps}-dur${lane_change_duration_s_val}-thw${thw_s}`,
            speed_mps,
            cutter_slower_by_mps: slower_by_mps,
            cutter_speed_mps: speed_mps - slower_by_mps,
            lane_change_duration_s: lane_change_duration_s_val,
            thw_at_t0_s: thw_s,
            corridor_length_m,
            lane_width_m,
            step_ns,
          });
        }
      }
    }
  }
  return out;
}

/**
 * Cutter lateral distance to the lane line at the follower's brake onset (Olleja 2025 LDBO, ruling G32A-30).
 * Olleja, Markkula, Bärgman (2025), arXiv 2406.09493 (research/g32/figures/olleja2025.json):
 *   "The paper's LDBO is a lateral distance of the cut-in vehicle's nearest corner to the lane marking at brake onset"
 *   "Fig. 5A shows that 63% of the human drivers reacted while the POV was still entirely in its initial lane."
 *   "The median distance was - 0.23 m."
 * Sign: negative (< 0) while the cutter's nearest corner is still inside its initial lane (before crossing),
 * 0 on the lane line, positive (> 0) once the nearest corner has crossed into the target lane.
 */
export function cutterLdboAtBrakeOnset(frames, cutterId, firstBrake, dt_s, { line_y_m, direction }) {
  if (direction !== 1 && direction !== -1) throw new Error("cutterLdboAtBrakeOnset: direction must be 1 or -1");
  if (!firstBrake) return { ldbo_m: null, ldbo_reason: "rear_never_braked" };
  const targetTick = Math.round(firstBrake.onset_s / dt_s);
  const frame = frames.find((f) => f?.observation?.tick === targetTick);
  const agent = frame?.observation?.agents?.find((a) => a.id === cutterId);
  if (!agent) return { ldbo_m: null, ldbo_reason: "cutter_missing_at_brake_onset" };
  const y = agent.position_m[1];
  const yaw = agent.yaw_rad ?? 0;
  const halfSpanY = (agent.length_m / 2) * Math.abs(Math.sin(yaw)) + (agent.width_m / 2) * Math.abs(Math.cos(yaw));
  return { ldbo_m: direction * (y - line_y_m) + halfSpanY, ldbo_reason: null };
}

/** Run one E2 scripted cut-in case on CorridorWorld and return { outcome, frames, metrics }. */
export function runE2(e2Case, { takeover_tick = TAKEOVER_TICK, ...lockOverrides } = {}) {
  const { recovery_max_s, pre_thw_window_s, recovery_fraction } = readLockBCutIn(lockOverrides);
  const dt_s = e2Case.step_ns / 1e9;
  const lcStartTick = takeover_tick !== null ? Math.max(takeover_tick + 1, E2_LC_START_TICK) : E2_LC_START_TICK;
  const t0_planned = plannedCutInT0(e2Case.lane_width_m, CAR_FOOTPRINT.width_m, e2Case.lane_change_duration_s, lcStartTick, dt_s);
  const endWindowTicks = Math.ceil(((t0_planned ?? lcStartTick * dt_s + e2Case.lane_change_duration_s) + recovery_max_s) / dt_s) + 1;
  const clearTick = takeover_tick !== null ? Math.max(endWindowTicks, lcStartTick + Math.ceil(e2Case.lane_change_duration_s / dt_s) + 1) : null;
  const durationTicks = clearTick !== null ? clearTick + 1 : endWindowTicks + 1;

  const scenario = twoLaneScenario({
    length_m: e2Case.corridor_length_m,
    lane_width_m: e2Case.lane_width_m,
    step_ns: e2Case.step_ns,
    duration_ticks: durationTicks,
  });

  const rearFront0 = CAR_FOOTPRINT.length_m;
  const preThwTarget = Math.max(E2_MIN_PRE_THW_S, e2Case.thw_at_t0_s + 1.0);
  const oldLeaderEntryFront = rearFront0 - e2Case.speed_mps * dt_s + preThwTarget * e2Case.speed_mps;
  const egoEntryFront = Math.max(
    CAR_FOOTPRINT.length_m,
    rearFront0 + e2Case.thw_at_t0_s * e2Case.speed_mps + ((t0_planned ?? lcStartTick * dt_s) - dt_s) * e2Case.cutter_slower_by_mps,
  );
  const motion = laneChangeMotion(e2Case.lane_width_m, e2Case.lane_change_duration_s);
  const lcStartS = lcStartTick * dt_s;

  let rearXAt2 = null;
  const frames = runScripted(scenario, (tick, lastFrame) => {
    const action = { target_tick: tick };
    if (tick === 1) {
      action.arrivals = [carArrival("old_leader", "main", oldLeaderEntryFront, e2Case.speed_mps)];
    } else if (tick === 2) {
      action.arrivals = [
        carArrival("same_lane_rear", "main", rearFront0, e2Case.speed_mps),
        carArrival("ego", "adjacent", egoEntryFront, e2Case.cutter_speed_mps),
      ];
    }
    if (takeover_tick !== null && clearTick !== null && tick >= takeover_tick) {
      if (tick < clearTick) {
        if (rearXAt2 === null) {
          rearXAt2 = lastFrame?.observation?.agents?.find((a) => a.id === "same_lane_rear")?.position_m[0] ?? null;
        }
        if (rearXAt2 !== null && t0_planned !== null) {
          const t_s = tick * dt_s;
          const x_m = rearXAt2 + (t0_planned - 2 * dt_s) * e2Case.speed_mps + e2Case.thw_at_t0_s * e2Case.speed_mps + (t_s - t0_planned) * e2Case.cutter_speed_mps;
          const { y_m, vy_mps, ay_mps2 } = motion(t_s - lcStartS);
          const v2 = e2Case.cutter_speed_mps * e2Case.cutter_speed_mps + vy_mps * vy_mps;
          const yaw_rate_rad_s = v2 > 0 ? (e2Case.cutter_speed_mps * ay_mps2) / v2 : 0;
          action.physics = {
            moving: [movingRow({
              id: "ego",
              x_m,
              y_m,
              speed_mps: e2Case.cutter_speed_mps,
              vy_mps,
              yaw_rate_rad_s,
            })],
          };
        }
      } else if (tick === clearTick) {
        action.physics = { cleared: ["ego"] };
      }
    }
    return action;
  });

  const egoMoved = frames.some((f) => f.observation?.agents?.some((a) => a.id === "ego" && a.physics_state === "moving"));
  if (!egoMoved) return { outcome: "no_event", frames, metrics: null };

  const egoTrace = traceFromFrames(frames, "ego", dt_s);
  const t0_s = t0BodyEdgeCrossing(egoTrace, { line_y_m: e2Case.lane_width_m / 2, direction: -1 });
  if (t0_s === null) return { outcome: "no_event", frames, metrics: null };

  const rearTrace = traceFromFrames(frames, "same_lane_rear", dt_s);
  const oldLeaderTrace = traceFromFrames(frames, "old_leader", dt_s);
  const pre_thw_s = meanPreThw(rearTrace, oldLeaderTrace, t0_s, pre_thw_window_s);
  const thwAtT0 = realisedThwAtT0(rearTrace, egoTrace, t0_s);
  const rear_min_speed_mps = minSpeedInWindow(rearTrace, lcStartTick, durationTicks);
  const rearMetrics = measureFollower(frames, "same_lane_rear", egoTrace, {
    dt_s,
    from_tick: lcStartTick,
    to_tick: durationTicks,
    ref_t0_s: t0_s,
    pre_thw_s,
    recovery_max_s,
    recovery_fraction,
  });
  const ldbo = cutterLdboAtBrakeOnset(frames, "ego", rearMetrics.first_brake, dt_s, {
    line_y_m: e2Case.lane_width_m / 2,
    direction: -1,
  });

  return {
    outcome: "ok",
    frames,
    metrics: {
      ego_physics_state_moving: egoMoved,
      cutter_speed_mps: e2Case.cutter_speed_mps,
      t0_s,
      crossed_line: true,
      thw_at_t0_realised_s: thwAtT0.thw_s,
      thw_at_t0_reason: thwAtT0.reason,
      pre_thw_s,
      rear_min_speed_mps,
      ldbo_m: ldbo.ldbo_m,
      ldbo_reason: ldbo.ldbo_reason,
      same_lane_rear: rearMetrics,
    },
  };
}

/** Expand grid.e3 into parameterized E3Case descriptors (3 x 2 x 3 = 18). */
export function e3Cases(grid) {
  const e3 = grid?.e3;
  if (!e3) throw new Error("e3Cases: grid.e3 is required");
  const { corridor_length_m, lane_width_m, step_ns } = grid;
  const { speeds_mps, follower_thw_s, zone_start_before_obstruction_m } = e3;
  const out = [];
  for (const speed_mps of speeds_mps) {
    for (const thw_s of follower_thw_s) {
      for (const zone_start_m of zone_start_before_obstruction_m) {
        out.push({
          id: `e3-v${speed_mps}-thw${thw_s}-zone${zone_start_m}`,
          speed_mps,
          follower_thw_s: thw_s,
          zone_start_before_obstruction_m: zone_start_m,
          stop_s_m: E3_STOP_S_M,
          corridor_length_m,
          lane_width_m,
          step_ns,
        });
      }
    }
  }
  return out;
}

/** Run one E3 roadside-stop legal-avoidance cut-out case on CorridorWorld. */
export function runE3(e3Case, lockOverrides = {}) {
  const { recovery_max_s, pre_thw_window_s, recovery_fraction } = readLockBCutIn(lockOverrides);
  const dt_s = e3Case.step_ns / 1e9;
  const shift = Math.max(0, e3Case.speed_mps * dt_s - e3Case.follower_thw_s * e3Case.speed_mps);
  const rearFront0 = CAR_FOOTPRINT.length_m + shift;
  const leadEntryFront = rearFront0 - e3Case.speed_mps * dt_s + e3Case.follower_thw_s * e3Case.speed_mps;
  const travelTicks = Math.ceil((e3Case.stop_s_m - leadEntryFront) / (e3Case.speed_mps * dt_s));
  const durationTicks = Math.max(travelTicks + Math.ceil((recovery_max_s + 2) / dt_s), 20);
  const zoneStart = e3Case.stop_s_m - e3Case.zone_start_before_obstruction_m;
  const zoneEnd = e3Case.stop_s_m + 5; // assumed: 5 m past obstruction station (matches corridor-roadside-demo.mjs [22, 101] past 96)

  const scenario = twoLaneScenario({
    length_m: e3Case.corridor_length_m,
    lane_width_m: e3Case.lane_width_m,
    step_ns: e3Case.step_ns,
    duration_ticks: durationTicks,
    destination_groups: [{ id: "corridor-exit", lane_ids: ["main", "adjacent"] }],
    roadside_stops: [{
      id: "obstruction",
      lane_id: "main",
      type: "car",
      s_m: e3Case.stop_s_m,
      lateral_offset_m: 0,
      kind: "illegal-stop",
    }],
    lane_change_zones: [{
      id: "roadside-bypass",
      source_lane_id: "main",
      target_lane_id: "adjacent",
      source_s_m: [zoneStart, zoneEnd],
      target_s_m: [zoneStart, zoneEnd],
      allowed_types: ["car"],
      source: "synthetic dashed marking",
      trigger: "roadside-stop",
    }],
    arrivals: [
      carArrival("lead", "main", leadEntryFront, e3Case.speed_mps, { tick: 1, destination_group_id: "corridor-exit" }),
      carArrival("same_lane_rear", "main", rearFront0, e3Case.speed_mps, { tick: 2 }),
    ],
  });

  const frames = runScripted(scenario, (tick) => ({ target_tick: tick }));

  const lcStart = frames.flatMap((f) => f.events).find((e) => e.type === "lane_change_start" && e.agent_id === "lead");
  const lcEnd = frames.flatMap((f) => f.events).find((e) => e.type === "lane_change_end" && e.agent_id === "lead");
  const rearBypassed = frames.some((f) => f.events.some((e) => e.type === "lane_change_start" && e.agent_id === "same_lane_rear"));
  if (rearBypassed) {
    return {
      outcome: "invalid_rear_bypass",
      frames,
      metrics: { lead_bypassed: Boolean(lcStart && lcEnd), rear_bypassed: true },
    };
  }
  if (!lcStart || !lcEnd) return { outcome: "no_event", frames, metrics: null };

  const leadTrace = traceFromFrames(frames, "lead", dt_s);
  const t0_s = t0BodyEdgeCrossing(leadTrace, { line_y_m: e3Case.lane_width_m / 2, direction: +1 });
  if (t0_s === null) return { outcome: "no_event", frames, metrics: null };

  const rearTrace = traceFromFrames(frames, "same_lane_rear", dt_s);
  const rearXAtT0 = interpolateTraceX(rearTrace, t0_s);
  const reveal_gap_m = rearXAtT0 !== null
    ? (e3Case.stop_s_m - CAR_FOOTPRINT.length_m / 2) - (rearXAtT0 + rearTrace.length_m / 2)
    : null;
  const pre_thw_s = meanPreThw(rearTrace, leadTrace, t0_s, pre_thw_window_s);

  const obstructionTrace = {
    id: "obstruction",
    dt_s,
    tick: rearTrace.tick,
    t_s: rearTrace.t_s,
    x: rearTrace.tick.map(() => e3Case.stop_s_m),
    y: rearTrace.tick.map(() => 0),
    speed: rearTrace.tick.map(() => 0),
    vy: rearTrace.tick.map(() => 0),
    accel: rearTrace.tick.map(() => 0),
    length_m: CAR_FOOTPRINT.length_m,
    width_m: CAR_FOOTPRINT.width_m,
  };

  return {
    outcome: "ok",
    frames,
    metrics: {
      lead_bypassed: true,
      rear_bypassed: false,
      t0_s,
      crossed_line: true,
      reveal_gap_m,
      pre_thw_s,
      headway_recovery_note: "measured against stationary obstruction (speed-0 target; uninformative as rear slows to stop)",
      same_lane_rear: measureFollower(frames, "same_lane_rear", obstructionTrace, {
        dt_s,
        from_tick: lcStart.tick,
        to_tick: durationTicks,
        ref_t0_s: t0_s,
        pre_thw_s,
        recovery_max_s,
        recovery_fraction,
      }),
    },
  };
}

/** Derive E7 pileup summary measures (Ruling G32A-6) from runPileup and createPileupResponseReplay outputs. */
export function e7Measures(pileupResult, pileupResponseResult) {
  const follower = pileupResponseResult?.braking?.follower ?? null;
  const step_s = (pileupResult?.step_ns ?? 100_000_000) / 1e9;
  const reopen = pileupResponseResult?.main_reopen_tick;
  const start = pileupResponseResult?.first_contact_tick;
  return {
    first_contact_count: pileupResult?.first_contacts?.length ?? null,
    follower_peak_decel_mps2: follower?.peak_deceleration_mps2 ?? null,
    follower_first_brake_tick: follower?.first_brake_tick ?? null,
    recovery_time_s: Number.isFinite(reopen) && Number.isFinite(start) ? (reopen - start) * step_s : null,
  };
}

/** Collect unmodified outputs of the existing corridor demos plus derived E7 summary measures. */
export function existingDemoBaselines() {
  const counts = [2, 5, 7];
  const conditions = ["clear-access", "blocked-access"];
  const pileup = Object.fromEntries(counts.map((n) => [String(n), runPileup(n)]));
  const pileup_response = Object.fromEntries(
    counts.map((n) => [
      String(n),
      Object.fromEntries(conditions.map((cond) => [cond, createPileupResponseReplay(n, cond).result])),
    ]),
  );
  const e7 = Object.fromEntries(
    counts.map((n) => [
      String(n),
      Object.fromEntries(conditions.map((cond) => [cond, e7Measures(pileup[String(n)], pileup_response[String(n)][cond])])),
    ]),
  );
  return {
    ego_braking: compareEgoBraking(),
    moving_crash: compareMovingCrash(),
    pileup,
    pileup_response,
    e7,
  };
}
