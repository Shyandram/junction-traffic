// Test-only helper for corridor-lane-change-target-brake.test.mjs (measurement only, no engine behaviour).
// A car on the right lane "src" changes into the left lane "tgt", either to overtake a slower source leader
// (trigger "slower-leader") or because an external policy requests it every tick until it starts (trigger "policy",
// the discretionary path used by cosim). Once the change is in progress (progress >= 0.2) the target-lane leader receives a zero speed cap on every later tick, which
// the corridor applies as speed - braking * dt per tick, i.e. braking at the leader's own capability.
// Both lanes are straight, parallel and start at x = 0, so a station s_m on either lane is the same x coordinate and
// bumper gaps along the target route are plain station differences.
import { createHash } from "node:crypto";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { longitudinalBackend } from "./corridor-longitudinal.mjs";
import { CorridorWorld, corridorVehicleBraking, corridorVehicleFootprint } from "./corridor-world.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

export const LANE_WIDTH_M = 3.5;
export const LANE_BOUNDARY_Y_M = LANE_WIDTH_M / 2; // src is centred on y = 0, tgt on y = 3.5
export const ONSET_PROGRESS = 0.2;
const CHANGER_FRONT_S_M = 60;
const CAR = corridorVehicleFootprint("car");

export function targetBrakeScene({ speedMps, targetGapM, sourceGapM, sourceSpeedMps, gapPolicy, trigger = "slower-leader",
  durationTicks = 300 }) {
  const lane = (id, y) => ({ id, centerline_m: [[0, y, 0], [900, y, 0]], width_m: LANE_WIDTH_M, successors: [], allowed_types: ["car"] });
  const arrival = (id, lane, front, speed, tick, grouped = false) => ({ id, type: "car", tick, start_lane_id: lane, end_lane_id: lane,
    entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed, ...(grouped && { destination_group_id: "section" }) });
  return {
    manifest: { schema_version: "0.1", scenario_id: "lane-change-target-brake", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: durationTicks,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("src", 0), lane("tgt", LANE_WIDTH_M)],
      movements: [], signal_groups: [], stop_lines: [], destination_groups: [{ id: "section", lane_ids: ["src", "tgt"] }],
      lane_change_zones: [{ id: "dashed", source_lane_id: "src", target_lane_id: "tgt", source_s_m: [20, 800], target_s_m: [20, 800],
        allowed_types: ["car"], ...(trigger === "slower-leader" && { trigger }), source: "synthetic dashed marking",
        ...(gapPolicy !== undefined && { gap_policy: gapPolicy }) }] },
    // Observed here: a second same-tick arrival on a lane entered one tick late and from rest, so the changer is
    // requested a tick after the source leader that shares its lane.
    arrivals: [
      arrival("source-leader", "src", CHANGER_FRONT_S_M + CAR.length_m + sourceGapM, sourceSpeedMps, 1),
      arrival("leader", "tgt", CHANGER_FRONT_S_M + CAR.length_m + targetGapM, speedMps, 1),
      arrival("changer", "src", CHANGER_FRONT_S_M, speedMps, 2, true),
    ],
  };
}

const bumperGap = (front, rear) => front && rear ? (front.s_m - front.length_m / 2) - (rear.s_m + rear.length_m / 2) : null;

function lateralExtent({ position_m: [, y], yaw_rad, length_m, width_m }) {
  const half = Math.abs(Math.sin(yaw_rad)) * length_m / 2 + Math.abs(Math.cos(yaw_rad)) * width_m / 2;
  return [y - half, y + half];
}

// Runs the closed loop: the onset depends on the observed progress, so the parity child must run this same function.
// With brakeLeader false the onset tick is still recorded but no cap is sent: a control run for attributing deceleration.
export function runTargetBrake(variant, { brakeLeader = true } = {}) {
  const scenario = targetBrakeScene(variant);
  const world = new CorridorWorld();
  const frameDigests = [createHash("sha256").update(JSON.stringify(world.reset(scenario))).digest("hex")];
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true, includeSameSection: true });
  const rows = [], changerEvents = [], leaderAccelerations = [];
  let onsetTick, onsetProgress, entrySpeed;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const braking = onsetTick !== undefined;
    const request = variant.trigger === "policy" && tick > 2 && !rows.some(row => row.progress !== null);
    const frame = world.step({ target_tick: tick, ...(braking && brakeLeader && { speed_caps: [{ agent_id: "leader", max_speed_mps: 0 }] }),
      ...(request && { lane_change_requests: [{ agent_id: "changer", zone_id: "dashed" }] }) });
    frameDigests.push(createHash("sha256").update(JSON.stringify(frame)).digest("hex"));
    const finishing = new Set(frame.events.filter(row => row.type === "lane_change_end").map(row => row.agent_id));
    audit.step(frame.observation.agents, finishing);
    changerEvents.push(...frame.events.filter(row => row.agent_id === "changer" &&
      (row.type.startsWith("lane_change") || isCannotStopEvent(row) || row.type === "lane_enter")));
    const agents = new Map(frame.observation.agents.map(agent => [agent.id, agent]));
    const changer = agents.get("changer"), leader = agents.get("leader"), source = agents.get("source-leader");
    if (braking && frame.applied_actions.leader) leaderAccelerations.push(frame.applied_actions.leader.acceleration_mps2);
    const applied = frame.applied_actions.changer; // absent on the spawn tick
    if (changer && !applied) entrySpeed = Math.hypot(...changer.velocity_mps);
    if (changer && applied) {
      const [minY, maxY] = lateralExtent(changer);
      rows.push({ tick, braking, lane_id: changer.lane_id, s_m: changer.s_m, speed_mps: applied.speed_mps,
        acceleration_mps2: applied.acceleration_mps2, target_gap_m: bumperGap(leader, changer),
        // Only while the changer still occupies src (including during the change); afterwards it may overtake the source leader.
        source_gap_m: changer.lane_id === "src" ? bumperGap(source, changer) : null,
        progress: changer.lane_change?.progress ?? null, wait_reason: changer.wait_reason, min_y_m: minY, max_y_m: maxY,
        safety_brake: frame.events.some(row => isCannotStopEvent(row) && row.agent_id === "changer") });
      if (!braking && changer.lane_change && changer.lane_change.progress >= ONSET_PROGRESS) {
        onsetTick = tick + 1;
        onsetProgress = changer.lane_change.progress;
      }
    }
  }
  return { backend: longitudinalBackend, variant, entrySpeed, onsetTick, onsetProgress, rows, changerEvents, leaderAccelerations,
    frameDigests, audit: audit.result() };
}

export function summarizeTargetBrake(run) {
  const { rows, entrySpeed, onsetTick, onsetProgress, changerEvents, leaderAccelerations, audit } = run;
  const before = rows.filter(row => !row.braking), after = rows.filter(row => row.braking);
  const maxDecel = list => Math.max(0, ...list.map(row => -row.acceleration_mps2));
  const minOf = (list, key) => Math.min(...list.map(row => row[key]).filter(value => value !== null));
  const last = rows.at(-1);
  const stoppedInChange = after.find(row => row.speed_mps === 0 && row.progress !== null);
  return {
    changer_entry_speed_mps: entrySpeed,
    start_tick: changerEvents.find(row => row.type === "lane_change_start")?.tick ?? null,
    onset_tick: onsetTick, onset_progress: onsetProgress,
    changer_braking_mps2: corridorVehicleBraking("car"),
    leader_max_decel_mps2: Math.max(0, ...leaderAccelerations.map(value => -value)),
    max_decel_before_onset_mps2: maxDecel(before), max_decel_after_onset_mps2: maxDecel(after),
    max_decel_after_onset_in_change_mps2: maxDecel(after.filter(row => row.progress !== null)),
    safety_brakes: changerEvents.filter(isCannotStopEvent).length,
    target_gap_at_onset_m: after[0]?.target_gap_m ?? null, // after the onset tick's step
    min_target_gap_m: minOf(rows, "target_gap_m"), min_target_gap_after_onset_m: minOf(after, "target_gap_m"),
    min_source_gap_m: minOf(rows, "source_gap_m"),
    overlapping_frames: audit.overlapping_frames, lane_change_overlapping_frames: audit.lane_changes.overlapping_frames,
    swept_overlapping_intervals: audit.swept_lane_changes.overlapping_intervals,
    swept_inconclusive_intervals: audit.swept_lane_changes.inconclusive_intervals,
    completed: changerEvents.some(row => row.type === "lane_change_end"),
    first_lane_change_target_tick: rows.find(row => row.wait_reason === "lane_change_target")?.tick ?? null,
    stopped_mid_change_tick: stoppedInChange?.tick ?? null,
    final: { tick: last.tick, lane_id: last.lane_id, progress: last.progress, speed_mps: last.speed_mps, wait_reason: last.wait_reason,
      min_y_m: last.min_y_m, max_y_m: last.max_y_m, straddles_boundary: last.min_y_m < LANE_BOUNDARY_Y_M && last.max_y_m > LANE_BOUNDARY_Y_M },
  };
}
