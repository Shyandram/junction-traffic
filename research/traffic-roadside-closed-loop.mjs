import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { advanceEmergencyOffset } from "./corridor-emergency-passage.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { advanceLongitudinalVehicle } from "./corridor-longitudinal.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { compileDriverVisibility } from "./driver-visibility.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { planRoadsideBypass, planRoadsideWithdrawal, planRollingRoadsideWithdrawal } from "./traffic-roadside-bypass.mjs";

const width = 3.5, park = 45, length = 145, release = 16;
const opposingDesignSpeed = 13;
const epsilon = 1e-8, edgeMargin = 0.15, confirmation = 0.3, lateralSpeed = 0.5, longitudinalCreep = 0.65;
const route = compileRoutes({ lanes: [{ id: "home", successors: [], centerline_m: [[0, 0, 0], [length, 0, 0]] }], movements: [] })(["home"]);
const { segment } = route.parts[0];
const car = corridorVehicleFootprint("car");
const profile = { length: car.length_m, width: car.width_m, acceleration: corridorVehicleAcceleration("car"),
  braking: corridorVehicleBraking("car"), gap: corridorVehicleSpacing("car").gap_m };
const maxOffset = (width - profile.width) / 2 - edgeMargin;
const actor = (id, type, station, lateral, speed, heading, lane, shape, height_m = 1.5) => ({
  id, type, lane_id: lane, valid: true, ...shape, height_m, yaw_rad: heading < 0 ? Math.PI : 0,
  position_m: [station, lateral, 0], velocity_mps: [heading * speed, 0, 0],
});

function viewer(target, range = length, halfFov = Math.PI / 2) {
  return compileDriverVisibility({ observers: [{ id: "driver", agent_id: "ego", target_ids: [target],
    eye_offset_m: [0.75, 0, 1.2], range_m: range, half_fov_rad: halfFov }] });
}

const markers = Array.from({ length: 18 }, (_, row) => [park - 8 + 5 * row, park - 6 + 5 * row]).flatMap(xs =>
  xs.flatMap(x => [-0.65, 0, 0.65].map(dy => [x, width + dy])))
  .map(([x, y], i) => actor(`sight-${i}`, "marker", x, y, 0, 1, "opposing", { length_m: 0.2, width_m: 0.2 }));
const survey = markers.map(target => ({ target, sensor: viewer(target.id) }));
const trafficSight = viewer("oncoming");
const extendedRange = 240;
const extension = Array.from({ length: 23 }, (_, i) => 124 + i * 5).flatMap(x => [-0.65, 0, 0.65].map(dy => [x, width + dy]))
  .map(([x, y], i) => actor(`long-sight-${i}`, "marker", x, y, 0, 1, "opposing", { length_m: 0.2, width_m: 0.2 }));
const longSurvey = [...markers, ...extension].map(target => ({ target, sensor: viewer(target.id, extendedRange) }));
const extendedTrafficSight = viewer("oncoming", extendedRange);
const passedTrafficSight = viewer("oncoming", length, Math.PI);

export function runRoadsideProbe({ step, approachSpeed, standoff, shift, parkedType, traffic, follower = false,
  followerStart = -17, visibilityRange = length, obstacleRelease = release, unobservedAccessStation, opposingRoadEnd,
  retryAfterPassing = false, rollingWithdrawal = false }, policy, observe) {
  const knownTraffic = policy === "known-traffic-bypass";
  const wantsBypass = knownTraffic || policy === "survey-bypass" || policy === "verified-bypass";
  const parkedShape = corridorVehicleFootprint(parkedType);
  const parked = actor("parked", parkedType, park, -shift, 0, 1, "home", parkedShape, parkedType === "car" ? 1.5 : 3.3);
  const parkedRear = park - parked.length_m / 2;
  const stopStation = parkedRear - profile.length / 2 - profile.gap - standoff;
  const creepEnd = stopStation + 1.2;
  requireValid(stopStation > 0 && approachSpeed > 0 && standoff > 1.2 && (wantsBypass || ["fixed", "side", "creep"].includes(policy)),
    "Invalid roadside probe scenario");
  const rows = [{ id: parked.id, from: parkedRear, until: park + parked.length_m / 2,
    min_lateral_m: -shift - parked.width_m / 2, max_lateral_m: -shift + parked.width_m / 2 }];
  const audit = createCorridorFootprintAudit({ includeSameSection: true, captureWitnesses: true, sweptActor: a => a.id === "ego" });
  let agent = { id: "ego", route, profile, position: 0, speed: approachSpeed, offset_m: 0 };
  let rearCar = follower ? { position: followerStart, speed: 8 } : null;
  let state = "approach", clearSince = null;
  let stopped, probing, decision, reason, revealed, recentered, resume, finished;
  let bypass, committedTick, bypassReturned, requiredSight, withdrawal, abortTick, lateConflict;
  let retryEligible = false, retryUsed = false;
  let peakOffset = 0, maximumCreep = 0, narrowest = Infinity, safetyTruncations = 0, confirmedWithHiddenTraffic = false;
  let followerGap = Infinity, followerDeceleration = 0, followerCompleted;
  const events = [];
  for (let tick = 0; tick <= Math.round((obstacleRelease + 20) / step); tick++) {
    const time = tick * step, blocked = time < obstacleRelease - epsilon;
    const ego = state === "bypass" ? bypass.frames[tick - committedTick] : state === "abort" ? withdrawal.frames[tick - abortTick] :
      actor("ego", "car", agent.position, agent.offset_m, agent.speed, 1, "home", car);
    const oncomingX = traffic ? park + (traffic.atStation - time) * traffic.speed : Infinity;
    const other = time >= (traffic?.appearsAt ?? 0) && oncomingX >= -profile.length &&
      oncomingX <= (opposingRoadEnd ?? (wantsBypass ? extendedRange : length)) ?
      actor("oncoming", "car", oncomingX, width, traffic.speed, -1, "opposing", car) : null;
    const rearActor = rearCar && actor("follower", "car", rearCar.position, 0, rearCar.speed, 1, "home", car);
    const bodies = [ego, ...(blocked ? [parked] : []), ...(other ? [other] : []), ...(rearActor ? [rearActor] : [])];
    audit.step(bodies);
    observe?.(bodies, time);
    if (state !== "bypass" && state !== "abort" && bypassReturned === undefined) {
      if (blocked) narrowest = Math.min(narrowest, parkedRear - agent.position - profile.length / 2);
      peakOffset = Math.max(peakOffset, agent.offset_m);
      maximumCreep = Math.max(maximumCreep, blocked ? agent.position - stopStation : 0);
    }
    requireValid(state === "bypass" || state === "abort" || agent.offset_m + profile.width / 2 <= width / 2 - edgeMargin + epsilon,
      "Probe left the approach lane");
    if (state === "bypass" && tick - committedTick === bypass.frames.length - 1) {
      bypassReturned = time;
      state = "depart";
      agent = { ...agent, position: ego.position_m[0], speed: ego.velocity_mps[0], offset_m: 0 };
      events.push({ time, type: "bypass_returned" });
    }
    if (state === "abort" && tick - abortTick === withdrawal.frames.length - 1) {
      recentered = time;
      state = "wait";
      retryEligible = true;
      events.push({ time, type: "probe_recentered" });
    }
    if (agent.position >= 95) finished ??= time;
    if (rearCar?.position >= 95) followerCompleted ??= time;
    if (finished !== undefined && (!rearCar || followerCompleted !== undefined) && (!observe || !blocked)) break;
    if (state === "approach" && agent.speed <= 0.05 && stopStation - agent.position <= 0.02) {
      stopped = probing = time;
      state = "probe";
      events.push({ time, type: "probe_started" });
    }

    let targetOffset = 0, speedCap = approachSpeed, stopAt = stopStation;
    const visible = (sensor, target) => Math.hypot(target.position_m[0] - agent.position, target.position_m[1] - agent.offset_m) <= visibilityRange &&
      sensor.sample({ tick, time_ns: Math.round(time * 1e9), agents: [ego, ...(blocked ? [parked] : []),
        ...(other && target !== other ? [other] : []), target] })[0].targets[0].status === "visible";
    if (state === "bypass" && policy === "verified-bypass" && other && lateConflict === undefined) {
      const elapsed = tick - committedTick;
      const distanceRemaining = bypass.opposingLimit - elapsed * step * opposingDesignSpeed;
      if (oncomingX + other.length_m / 2 >= agent.position && oncomingX - other.length_m / 2 <= distanceRemaining &&
          visible(extendedTrafficSight, other)) {
        const backup = elapsed < bypass.firstOpposing && planRoadsideWithdrawal(ego, parked, profile, step, width);
        const rolling = !backup && rollingWithdrawal &&
          planRollingRoadsideWithdrawal(ego, parked, other, profile, step, width, opposingDesignSpeed);
        if (backup || rolling) {
          abortTick = tick;
          withdrawal = backup || rolling;
          state = "abort";
          events.push({ time, type: rolling ? "bypass_rolling_withdrawal" : "bypass_withdrawal" });
        } else {
          lateConflict = time;
          events.push({ time, type: "bypass_conflict_after_commitment" });
        }
      }
    }
    if (!blocked && (state === "approach" || state === "probe")) {
      state = "withdraw";
      reason = "obstruction-cleared";
      decision = time;
    }
    if (state === "probe") {
      const seesVehicle = Boolean(other && (knownTraffic || visible(wantsBypass ? extendedTrafficSight : trafficSight, other)));
      const inRiskWindow = other && oncomingX + other.length_m / 2 >= agent.position &&
        (oncomingX - (park + parked.length_m / 2 + profile.length)) / traffic.speed <= 5;
      const hazard = seesVehicle && inRiskWindow;
      if (hazard) revealed ??= time;
      const clear = !hazard && (knownTraffic || survey.every(({ sensor, target }) => visible(sensor, target)));
      clearSince = clear ? clearSince ?? time : null;
      const verified = clearSince !== null && time - clearSince >= confirmation - epsilon;
      const exhausted = !clear && (policy === "fixed" || agent.offset_m >= maxOffset - epsilon &&
        (policy !== "creep" || creepEnd - agent.position <= 0.02));
      const plan = verified && wantsBypass ? planRoadsideBypass(ego, parked, profile, step, width, opposingDesignSpeed) : null;
      const sightEnd = plan && longSurvey.find(({ target }) => target.position_m[0] >= plan.opposingLimit)?.target.position_m[0];
      const envelopeVisible = sightEnd !== undefined && sightEnd !== null && sightEnd - agent.position <= visibilityRange &&
        longSurvey.every(({ target, sensor }) => target.position_m[0] <= sightEnd ? visible(sensor, target) : true);
      const approachingConflict = seesVehicle && oncomingX + other.length_m / 2 >= agent.position &&
        oncomingX - other.length_m / 2 <= plan?.opposingLimit;
      const unobservedAccess = unobservedAccessStation >= agent.position && unobservedAccessStation <= plan?.opposingLimit;
      const seekingFullView = verified && policy === "verified-bypass" && !approachingConflict && !unobservedAccess &&
        (!plan || !envelopeVisible) && agent.offset_m < maxOffset - epsilon;
      if (hazard || verified && !seekingFullView || exhausted) {
        retryEligible ||= hazard || approachingConflict;
        reason = hazard ? "withdraw-for-traffic" : verified ? "survey-clear" : "withdraw-occluded";
        confirmedWithHiddenTraffic = verified && Boolean(inRiskWindow && !seesVehicle);
        decision = time;
        state = "withdraw";
        events.push({ time, type: reason, station_m: agent.position, offset_m: agent.offset_m });
        if (verified && wantsBypass) {
          requiredSight = plan?.opposingLimit;
          if (plan && (policy === "survey-bypass" || (knownTraffic || envelopeVisible) && !approachingConflict && !unobservedAccess)) {
            bypass = plan;
            committedTick = tick;
            resume = time;
            state = "bypass";
            safetyTruncations += plan.safetyTruncations;
            events.push({ time, type: "bypass_started", opposing_clearance_station_m: requiredSight });
          } else events.push({ time, type: "bypass_held", reason: !plan ? "parked-envelope" : unobservedAccess ? "unobserved-access" :
            approachingConflict ? "approach-conflict" : "visibility-envelope" });
        }
      } else {
        targetOffset = policy === "fixed" ? 0 : clear && !seekingFullView ? agent.offset_m : maxOffset;
        speedCap = policy === "creep" && !clear ? longitudinalCreep : 0;
        stopAt = policy === "creep" ? creepEnd : stopStation;
      }
    }
    if (state === "withdraw") {
      speedCap = 0;
      stopAt = policy === "creep" ? creepEnd : stopStation;
      if (agent.offset_m === 0 && agent.speed <= 0.05) {
        recentered = time;
        state = "wait";
        events.push({ time, type: "probe_recentered" });
      }
    }
    if (state === "wait" && !blocked) {
      resume = time;
      state = "depart";
      events.push({ time, type: "departed_after_clearance" });
    }
    if (state === "wait" && blocked && wantsBypass && retryAfterPassing && retryEligible && !retryUsed && other &&
        oncomingX + other.length_m / 2 < agent.position - profile.gap && (knownTraffic || visible(passedTrafficSight, other))) {
      clearSince = null;
      state = "probe";
      retryUsed = true;
      events.push({ time, type: "probe_restarted_after_passing" });
    }
    if (state === "wait") {
      speedCap = 0;
      stopAt = policy === "creep" ? creepEnd : stopStation;
    }
    if (state === "depart") {
      speedCap = approachSpeed;
      stopAt = length;
    }
    const hardLimit = blocked ? parkedRear - profile.length / 2 - profile.gap : length;
    if (rearCar) {
      const gap = agent.position - rearCar.position - profile.length;
      followerGap = Math.min(followerGap, gap);
      const available = Math.max(0, gap - profile.gap);
      const parkedRoom = Math.max(0, hardLimit - rearCar.position);
      const freeRear = Math.min(10, rearCar.speed + profile.acceleration * step);
      const rearNext = advanceLongitudinalVehicle(rearCar.speed, freeRear, Math.min(available, parkedRoom), parkedRoom, profile.braking,
        profile.braking, step, epsilon, Infinity, available, agent.speed, profile.braking, 1, rearCar.position, Infinity);
      safetyTruncations += Number(rearNext.safetyBrake);
      followerDeceleration = Math.max(followerDeceleration, (rearCar.speed - rearNext.nextSpeed) / step);
      rearCar = { position: rearNext.nextPosition, speed: rearNext.nextSpeed };
    }
    if (state === "bypass" || state === "abort") {
      const next = state === "bypass" ? bypass.frames[tick - committedTick + 1] : withdrawal.frames[tick - abortTick + 1];
      agent = { ...agent, position: next.position_m[0], speed: next.velocity_mps[0], offset_m: next.position_m[1] };
    } else {
      const occupied = new Map([[segment, blocked ? rows : []]]);
      const shiftPlan = advanceEmergencyOffset(agent, { segment, lane_end_s_m: segment.length, target_offset_m: targetOffset },
        { occupied, dt: step, lateral_speed_mps: lateralSpeed, lateral_clearance_m: edgeMargin });
      // After a complete bypass the parked body is behind the ego.
      const room = Math.max(0, Math.min(stopAt, bypassReturned === undefined ? hardLimit : length) - agent.position);
      const free = Math.min(Math.max(speedCap, agent.speed - profile.braking * step), agent.speed + profile.acceleration * step);
      const next = advanceLongitudinalVehicle(agent.speed, free, room, room, profile.braking, profile.braking, step,
        epsilon, Infinity, room, 0, 0, 0, agent.position, Infinity);
      safetyTruncations += Number(next.safetyBrake);
      agent = { ...agent, position: next.nextPosition, speed: next.nextSpeed, offset_m: shiftPlan.offset };
    }
  }
  return { stopped_s: stopped, probe_s: probing, decision_s: decision, decision: reason, first_hazard_s: revealed,
    recentered_s: recentered, resume_s: resume, completed_s: finished, peak_offset_m: peakOffset,
    maximum_creep_m: maximumCreep, minimum_parked_gap_m: narrowest, safety_truncations: safetyTruncations,
    ...(follower && { follower_minimum_gap_m: followerGap, follower_peak_deceleration_mps2: followerDeceleration,
      follower_completed_s: followerCompleted }),
    ...(wantsBypass && { bypass_started_s: committedTick === undefined ? undefined : committedTick * step,
      bypass_returned_s: bypassReturned, required_clearance_station_m: requiredSight,
      bypass_withdrawal_s: abortTick === undefined ? undefined : abortTick * step, late_conflict_s: lateConflict }),
    survey_clear_with_hidden_traffic: confirmedWithHiddenTraffic, footprint: audit.result(), events };
}

function main() {
  const { values } = parseArgs({ options: { "step-ms": { type: "string", default: "100" }, follower: { type: "boolean" },
    bypass: { type: "boolean" }, "bypass-emergence": { type: "boolean" }, "bypass-emergence-holdout": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(nativeCore && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and use a supported step");
  const cases = [];
  if (values["bypass-emergence"] || values["bypass-emergence-holdout"]) {
    const holdout = Boolean(values["bypass-emergence-holdout"]);
    const standoffs = holdout ? [7, 13, 19] : [6, 11, 17];
    const speeds = holdout ? [9, 12] : [8, 13];
    const passingTimes = holdout ? [11, 14, 17] : [12, 15];
    const appearanceTimes = holdout ? [7.1, 8.6, 10.2] : [7.4, 8, 9, 10.5];
    for (const standoff of standoffs) for (const speed of speeds) for (const atStation of passingTimes) {
      for (const appearsAt of appearanceTimes) {
        const input = { step, approachSpeed: 6, parkedType: "car", standoff, shift: holdout ? 0.2 : 0.25,
          traffic: { speed, atStation, appearsAt }, visibilityRange: 220, obstacleRelease: 25, follower: Boolean(values.follower),
          ...(holdout && { followerStart: -14 }) };
        const unobservedAccessStation = park + (atStation - appearsAt) * speed;
        cases.push({ input, survey: runRoadsideProbe(input, "survey-bypass"), forecast: runRoadsideProbe(input, "verified-bypass"),
          rolling: runRoadsideProbe({ ...input, rollingWithdrawal: true }, "verified-bypass"),
          access: runRoadsideProbe({ ...input, unobservedAccessStation }, "verified-bypass") });
      }
    }
    console.log(JSON.stringify({ step_s: step, obstacle_release_s: 25, cases }, null, 2));
    return;
  }
  if (values.bypass) {
    for (const parkedType of ["car", "heavy_vehicle"]) for (const standoff of [6, 11, 17]) for (const shift of [0, 0.25]) {
      for (const visibilityRange of [125, 220]) for (const traffic of [null, { speed: 8, atStation: 9 },
        { speed: 13, atStation: 12 }, { speed: 13, atStation: 15 }, { speed: 13, atStation: 21 }]) {
        const input = { step, approachSpeed: 6, parkedType, standoff, shift, traffic, visibilityRange,
          obstacleRelease: 25, follower: Boolean(values.follower) };
        cases.push({ input, ...Object.fromEntries(["side", "survey-bypass", "verified-bypass"].map(policy => [policy, runRoadsideProbe(input, policy)])) });
      }
    }
    console.log(JSON.stringify({ step_s: step, obstacle_release_s: 25, cases }, null, 2));
    return;
  }
  const opposingTraffic = [null, { speed: 8, atStation: 5 }, { speed: 8, atStation: 7 },
    { speed: 13, atStation: 9 }, { speed: 13, atStation: 12 }, { speed: 13, atStation: 15 }];
  for (const approachSpeed of [6, 10]) for (const parkedType of ["car", "heavy_vehicle"]) for (const standoff of [6, 11, 17]) {
    for (const shift of [0, 0.25]) for (const traffic of opposingTraffic) {
      const input = { step, approachSpeed, parkedType, standoff, shift, traffic, follower: Boolean(values.follower) };
      cases.push({ input, ...Object.fromEntries(["fixed", "side", "creep"].map(policy => [policy, runRoadsideProbe(input, policy)])) });
    }
  }
  console.log(JSON.stringify({ step_s: step, obstacle_release_s: release, cases }, null, 2));
}

if (import.meta.main) main();
