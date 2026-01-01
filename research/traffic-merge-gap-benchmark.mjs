import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { COMPACT_KEEP_CLEAR_COMMITMENT, PROGRESS_COMMITMENT, RELATIVE_BRAKING_GAP, relativeBrakingGap } from "./corridor-lane-change.mjs";
import { corridorVehicleBraking, corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const EGO_SPEED = 10;
const START = 115;
const LENGTH = 4.5;
const ZONE = [20, 205];
const CONVERGENCE_X = 260;
const GAP_BAND = [8, 16, 28];
const COURTESY_S = 3;
const COURTESY_DECEL = 0.9;
const modes = [
  { id: "absolute-progress", commitment: PROGRESS_COMMITMENT },
  { id: "relative-progress", commitment: PROGRESS_COMMITMENT, gap: RELATIVE_BRAKING_GAP },
  { id: "relative-compact", commitment: COMPACT_KEEP_CLEAR_COMMITMENT, gap: RELATIVE_BRAKING_GAP },
  { id: "relative-progress-yield", commitment: PROGRESS_COMMITMENT, gap: RELATIVE_BRAKING_GAP, yield: true },
  { id: "relative-progress-front-aware-yield", commitment: PROGRESS_COMMITMENT, gap: RELATIVE_BRAKING_GAP,
    yield: true, frontAware: true },
  { id: "relative-progress-reachable-yield", commitment: PROGRESS_COMMITMENT, gap: RELATIVE_BRAKING_GAP,
    yield: true, frontAware: true, reachable: true },
];
const discretionaryModes = [
  { id: "projected-space", commitment: PROGRESS_COMMITMENT, gap: RELATIVE_BRAKING_GAP, discretionary: true },
  ...[0, 0.3, 0.7].map(politeness => ({ id: `mobil-${politeness}`, commitment: PROGRESS_COMMITMENT,
    gap: RELATIVE_BRAKING_GAP, discretionary: true, mobil: { politeness, threshold_mps2: 0.2, safe_deceleration_mps2: 3 } })),
];

function scenario(step, mode) {
  const lane = (id, centerline_m, successors = []) =>
    ({ id, centerline_m, successors, allowed_types: ["car"], width_m: 3.5 });
  return {
    manifest: { schema_version: "0.1", scenario_id: "controlled-merge-gap", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: Math.round(step * 1e9), duration_ticks: Math.round(85 / step),
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1",
        following: "leader-braking-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("aux", [[0, 0, 0], [220, 0, 0], [CONVERGENCE_X, 3.5, 0]], ["out"]),
      lane("main", [[0, 3.5, 0], [CONVERGENCE_X, 3.5, 0]], ["out"]),
      lane("out", [[CONVERGENCE_X, 3.5, 0], [400, 3.5, 0]]),
    ], movements: [], signal_groups: [], stop_lines: [],
    merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["aux", "main"], hold_distance_m: 45 }],
    lane_change_zones: [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main",
      source_s_m: ZONE, target_s_m: ZONE, allowed_types: ["car"], source: "synthetic dashed marking",
      commitment_policy: mode.commitment, ...(mode.gap && { gap_policy: mode.gap }),
      ...(mode.discretionary && { trigger: "slower-leader" }), ...(mode.mobil && { mobil: mode.mobil }) }] },
    arrivals: [],
  };
}

const one = (id, lane, entry_front_s_m, speed) => ({ id, start_lane_id: lane, end_lane_id: "out", type: "car",
  entry_front_s_m, entry_speed_mps: speed, desired_mps: speed });
const speed = row => Math.hypot(...row.velocity_mps);
const known = (agents, id) => agents.find(row => row.id === id);

function firstSnapshot(observation) {
  return Object.fromEntries(observation.agents.map(row => [row.id, { x_m: row.position_m[0], speed_mps: speed(row) }]));
}

export function reachesSlowerLeaderBeforeConvergence(ramp, leader) {
  if (!leader || leader.lane_id !== "main") return false;
  const rampX = ramp.position_m[0];
  const clearance = leader.position_m[0] - rampX - (ramp.length_m + leader.length_m) / 2;
  if (leader.position_m[0] <= rampX) return false;
  const rampSpeed = speed(ramp);
  const relativeSpeed = rampSpeed - speed(leader);
  return relativeSpeed > 0 &&
    rampX + rampSpeed * Math.max(0, clearance) / relativeSpeed < CONVERGENCE_X;
}

// This forecast decides whether to spend the cooperative speed adjustment.
// The real lane change still uses the actual front and rear snapshots.
export function canOpenGapDuringYield(ramp, rear, seconds, speedFloor) {
  const rampSpeed = speed(ramp);
  const rearSpeed = speed(rear);
  if (rearSpeed <= speedFloor) return false;
  const brakingTime = Math.min(seconds, (rearSpeed - speedFloor) / COURTESY_DECEL);
  const projectedRearSpeed = rearSpeed - COURTESY_DECEL * brakingTime;
  const rearTravel = brakingTime * (rearSpeed + projectedRearSpeed) / 2 + (seconds - brakingTime) * projectedRearSpeed;
  const transferRadius = Math.hypot(ramp.length_m, ramp.width_m) / 2;
  const currentGap = ramp.position_m[0] - transferRadius - rear.position_m[0] - rear.length_m / 2;
  const estimatedGap = currentGap + rampSpeed * seconds - rearTravel;
  const brake = corridorVehicleBraking("car");
  return estimatedGap >= relativeBrakingGap(projectedRearSpeed, brake, rampSpeed, brake, corridorVehicleSpacing("car").gap_m);
}

function run(spec, mode, step) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  world.reset(scenario(step, mode));
  const leadFront = START + LENGTH + spec.front;
  const initialLeaders = [one("lead", "main", leadFront - spec.leadSpeed * step, spec.leadSpeed)];
  if (mode.discretionary) initialLeaders.push(one("source-lead", "aux", START + LENGTH + 23 - spec.sourceSpeed * step, spec.sourceSpeed));
  world.step({ target_tick: 1, arrivals: initialLeaders });
  let frame = world.step({ target_tick: 2, arrivals: [
    one("ramp", "aux", START, EGO_SPEED),
    one("rear", "main", START - LENGTH - spec.rear, spec.rearSpeed),
  ] });
  const initial = firstSnapshot(frame.observation);
  const demand = initialLeaders.length + 2;
  requireValid(Object.keys(initial).length === demand, "All controlled vehicles must be admitted before the experiment begins");
  const evidence = [];
  let watchedBlock, started, finished, mergeFallback, courtesyTicks = 0, frontVetoTicks = 0, gapVetoTicks = 0, minimumRearSpeed = initial.rear.speed_mps;
  let completed = 0, safetyBrakes = 0, minimumRearSpeedDuringTransfer = null;
  let maximumRearDeceleration = 0;
  const safetyReasons = {};
  const tripEnds = {};
  audit.step(frame.observation.agents);
  do {
    const tick = frame.observation.tick;
    const ramp = known(frame.observation.agents, "ramp");
    const rear = known(frame.observation.agents, "rear");
    const leader = known(frame.observation.agents, "lead");
    const mightYield = mode.yield && ramp?.lane_id === "aux" && rear && watchedBlock?.reason === "target_follower" &&
      watchedBlock.blocker_id === "rear" && rear.lane_id === "main" && rear.position_m[0] < ramp.position_m[0] &&
      !started && courtesyTicks * step < COURTESY_S && ramp.s_m < ZONE[1] - 15;
    const rearSpeed = rear ? speed(rear) : 0;
    const yieldFloor = ramp ? Math.max(0, speed(ramp) - 1.8) : 0;
    const frontVeto = mightYield && mode.frontAware && reachesSlowerLeaderBeforeConvergence(ramp, leader);
    if (frontVeto) frontVetoTicks++;
    const gapVeto = mightYield && !frontVeto && mode.reachable &&
      !canOpenGapDuringYield(ramp, rear, COURTESY_S - courtesyTicks * step, yieldFloor);
    if (gapVeto) gapVetoTicks++;
    const apply = mightYield && !frontVeto && !gapVeto && rearSpeed > yieldFloor;
    const speed_caps = apply ? [{ agent_id: "rear", max_speed_mps: Math.max(yieldFloor, rearSpeed - COURTESY_DECEL * step) }] : [];
    if (apply) courtesyTicks++;
    frame = world.step({ target_tick: tick + 1, speed_caps });

    const transfers = new Set();
    for (const event of frame.events) {
      if (event.type === "lane_change_blocked") {
        watchedBlock = event;
        evidence.push(event);
      }
      if (event.type === "lane_change_start" && event.agent_id === "ramp") started = event;
      if (event.type === "lane_change_end" && event.agent_id === "ramp") {
        finished = event;
        transfers.add(event.agent_id);
      }
      if (event.type === "merge_zone_enter" && event.agent_id === "ramp" && !finished) mergeFallback = event;
      if (event.type === "despawn" && ["route_completed", "boundary_transfer"].includes(event.reason)) {
        completed++;
        tripEnds[event.agent_id] = event.tick;
      }
      if (isCannotStopEvent(event)) {
        safetyBrakes++;
        const key = `${event.agent_id}:${event.reason}`;
        safetyReasons[key] = (safetyReasons[key] ?? 0) + 1;
      }
    }
    const activeRear = known(frame.observation.agents, "rear");
    if (activeRear) {
      minimumRearSpeed = Math.min(minimumRearSpeed, speed(activeRear));
      if (rear) maximumRearDeceleration = Math.max(maximumRearDeceleration, (rearSpeed - speed(activeRear)) / step);
      if (started && (!finished || transfers.size)) {
        minimumRearSpeedDuringTransfer = Math.min(minimumRearSpeedDuringTransfer ?? Infinity, speed(activeRear));
      }
    }
    audit.step(frame.observation.agents, transfers);
  } while (!frame.done);
  const footprints = audit.result();
  const upperBound = completed + frame.observation.agents.length + Object.values(frame.observation.pending).reduce((a, b) => a + b, 0);
  requireValid(upperBound === demand, "Controlled merge did not conserve demand");
  return { initial, blocked: evidence, started: started ?? null, finished: finished ?? null, merge_fallback: mergeFallback ?? null,
    courtesy_seconds: courtesyTicks * step, courtesy_veto_seconds: frontVetoTicks * step, forecast_veto_seconds: gapVetoTicks * step,
    minimum_rear_speed_mps: minimumRearSpeed,
    minimum_rear_speed_during_transfer_mps: minimumRearSpeedDuringTransfer, completed, trip_end_tick: tripEnds,
    safety_brakes: safetyBrakes, ...(mode.discretionary && { safety_brakes_by_actor_and_reason: safetyReasons,
      maximum_target_follower_deceleration_mps2: maximumRearDeceleration }),
    footprints: { overlapping_frames: footprints.overlapping_frames, swept: footprints.swept_lane_changes } };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" },
    "mobil-discretionary": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(positionals.length === 1 && [0.05, 0.1, 0.2].includes(step),
    "Usage: node research/traffic-merge-gap-benchmark.mjs NEW_DIRECTORY [--step-ms 50|100|200] [--mobil-discretionary]");
  requireValid(nativeCore, "Activate the Junction C++ environment first");
  const directory = positionals[0];
  await mkdir(directory);
  const threeCarCases = GAP_BAND.flatMap(front => GAP_BAND.flatMap(rear => [6, 10, 14].flatMap(leadSpeed =>
    [7, 10, 13].map(rearSpeed => ({ front, rear, leadSpeed, rearSpeed })))));
  const cases = values["mobil-discretionary"] ? threeCarCases.flatMap(row => [4, 7].map(sourceSpeed => ({ ...row, sourceSpeed }))) : threeCarCases;
  const studyModes = values["mobil-discretionary"] ? discretionaryModes : modes;
  const trials = [];
  for (const spec of cases) {
    let reference;
    for (const mode of studyModes) {
      const trial = run(spec, mode, step);
      const signature = JSON.stringify(trial.initial);
      reference ??= signature;
      requireValid(signature === reference, "Merge variant changed the actual initial positions or speeds");
      trials.push({ case: spec, model: mode.id, ...trial });
    }
  }
  await writeFile(join(directory, "report.json"), JSON.stringify({ step_s: step, junction_backend: "cpp",
    gaps_m: GAP_BAND, ego_speed_mps: EGO_SPEED, courtesy: { max_s: COURTESY_S, decel_mps2: COURTESY_DECEL },
    modes: studyModes, trials }, null, 2) + "\n");
}

if (import.meta.main) await main();
