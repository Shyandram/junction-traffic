import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { compliantContactBackend, createCampbellContact, createCompliantContact } from "../physics/compliant-contact.js";
import { nativeCore } from "../physics/native-core.js";
import { advance, contactBackend, sweep } from "../physics/rigid.js";
import { PhysicsWorld } from "../physics/world.js";
import { requireValid } from "./road-map.mjs";

export const tests = [
  { id: 8550, speed_kph: 56.34, striker: [1760.4, 5.208, 1.870], target: [1830.2, 4.475, 1.800], central_length_loss_m: 0.484,
    // NHTSA 8550, Tables 7–8 and Figures 2–3. The two station maxima need not align across contact.
    central_length_loss_by_vehicle_m: { striker: 0.040, target: 0.444 },
    max_reported_station_crush_m: { striker: 0.055, target: 0.527 } },
  { id: 8551, speed_kph: 56.59, striker: [1771.2, 5.204, 1.865], target: [1934.0, 4.454, 1.795], central_length_loss_m: 0.405 },
  { id: 8552, speed_kph: 56.39, striker: [1761.0, 5.193, 1.863], target: [1852.4, 4.487, 1.810], central_length_loss_m: 0.291 },
];
export const roles = ["striker", "target"];
const gravity = 9.80665;
const leftOffset = 0.381;
const sampleSeconds = 0.00008;
const windowSeconds = 0.2;
const binSeconds = 0.005;
const halfSineCentralFraction = 1 - 2 * Math.acos(0.9) / Math.PI;
const originalRestitution = 0.15;
// The 5% impulse crossing lies in loading and the 95% crossing lies in unloading for e = 0.15.
const centralPhase = Math.PI / 2 + originalRestitution * Math.asin((0.95 * (1 + originalRestitution) - 1) / originalRestitution) -
  Math.acos(1 - 0.05 * (1 + originalRestitution));

function measureChannel(archive, test, channel, direction, retainVelocityHistory = false) {
  const member = `v0${test.id}.${String(channel).padStart(3, "0")}`;
  const content = execFileSync("unzip", ["-p", archive, member], { encoding: "utf8" });
  const samples = content.trim().split(/\r?\n/).map(line => line.trim().split(/\s+/).map(Number));
  requireValid(samples.every(([time, g], i) => Number.isFinite(g) &&
    Math.abs(time - samples[0][0] - i * sampleSeconds) < 1e-8), `Unexpected EV5 clock or sample in ${member}`);
  const baseline = samples.filter(([time]) => time >= -0.015 && time <= -0.005);
  requireValid(baseline.length > 100, `Missing pre-impact samples in ${member}`);
  const bias = baseline.reduce((sum, [, g]) => sum + g, 0) / baseline.length;
  const signal = samples.filter(([time]) => time >= 0 && time <= windowSeconds).map(([, g]) => (g - bias) * gravity * direction);
  requireValid(signal.length === windowSeconds / sampleSeconds + 1, `Missing impact samples in ${member}`);
  const integrated = [0];
  for (let i = 1; i < signal.length; i++) {
    integrated.push(integrated.at(-1) + (signal[i - 1] + signal[i]) * sampleSeconds / 2);
  }
  const area = integrated.at(-1);
  requireValid(area > 0, `Expected a positive directional delta-v in ${member}`);
  function crossing(fraction) {
    const index = integrated.findIndex(value => value >= fraction * area);
    return (index - 1 + (fraction * area - integrated[index - 1]) / (integrated[index] - integrated[index - 1])) * sampleSeconds;
  }
  const cdf = time => {
    const index = time / sampleSeconds;
    const from = Math.floor(index);
    return integrated[from] + (index - from) * ((integrated[from + 1] ?? integrated[from]) - integrated[from]);
  };
  return { member, bias_g: bias, area, central_90_ms: (crossing(0.95) - crossing(0.05)) * 1000, bins: binAcceleration(cdf),
    ...(retainVelocityHistory && { velocityChange: integrated }) };
}

function binAcceleration(cdf) {
  return Array.from({ length: windowSeconds / binSeconds }, (_, index) =>
    (cdf((index + 1) * binSeconds) - cdf(index * binSeconds)) / (gravity * binSeconds));
}

function setupImpact(test, restitution) {
  const initialSpeed = test.speed_kph / 3.6;
  const body = (role, position_m, velocity_mps) => {
    const [mass_kg, length_m, width_m] = test[role];
    return { id: role, type: "car", position_m, velocity_mps, mass_kg, length_m, width_m };
  };
  return PhysicsWorld.fromImpactScenario({ impact: { restitution, friction: 0, bodies: [
    body("target", [(test.target[1] + test.striker[1]) / 2 + 0.25, 0, 0], [0, 0, 0]),
    body("striker", [0, leftOffset, 0], [initialSpeed, 0, 0]),
  ] } }, { substep: 0.002, damage: false });
}

export function rigidImpact(test, restitution) {
  const world = setupImpact(test, restitution);
  const { events } = world.step(0.1);
  requireValid(events.filter(row => row.type === "contact").length === 1, `Expected one isolated contact in ${test.id}`);
  return { striker: test.speed_kph / 3.6 - world.get("striker").vx, target: world.get("target").vx };
}

function firstRearContact(test) {
  const world = setupImpact(test, originalRestitution);
  const striker = world.get("striker"), target = world.get("target");
  const hit = sweep(striker, target, 0.1);
  requireValid(hit, `Expected a closing rear impact in ${test.id}`);
  return [advance(striker, hit.time), advance(target, hit.time), hit.point, hit.normal];
}

function compliantImpact(test, stiffness) {
  return createCompliantContact(...firstRearContact(test), { stiffness, restitution: originalRestitution });
}

const deltaVThresholdKph = measured => Math.max(1, measured.area * 0.36);

function scoreBins(measured, area, central_90_ms, bins) {
  const error = (area - measured.area) * 3.6;
  const threshold = deltaVThresholdKph(measured);
  return { delta_v_kph: area * 3.6, delta_v_error_kph: error, delta_v_threshold_kph: threshold,
    within_delta_v_threshold: Math.abs(error) <= threshold, central_90_ms,
    peak_5ms_g: Math.max(...bins), acceleration_5ms_rmse_g: Math.hypot(...bins.map((a, i) => a - measured.bins[i])) / Math.sqrt(bins.length),
    acceleration_5ms_g: bins };
}

export function score(measured, area, duration) {
  const bins = duration ? binAcceleration(time => area * (1 - Math.cos(Math.PI * Math.min(1, time / duration))) / 2) :
    [area / (binSeconds * gravity), ...measured.bins.slice(1).map(() => 0)];
  return scoreBins(measured, area, duration ? duration * halfSineCentralFraction * 1000 : 0, bins);
}

function scoreCompliant(measured, model, role, initialSpeed) {
  const cdf = time => {
    const state = model.at(time);
    return role === "target" ? state.second.vx : initialSpeed - state.first.vx;
  };
  const duration = model.duration_s * centralPhase / (Math.PI / 2 * (1 + originalRestitution));
  return scoreBins(measured, cdf(windowSeconds), duration * 1000, binAcceleration(cdf));
}

function impulseCrossing(cdf, impulse, limit, fraction) {
  let lo = 0, hi = limit;
  for (let i = 0; i < 40; i++) {
    const midpoint = (lo + hi) / 2;
    if (cdf(midpoint) < fraction * impulse) lo = midpoint;
    else hi = midpoint;
  }
  return (lo + hi) / 2;
}

function verifiedArchive(directory, test) {
  const sources = JSON.parse(readFileSync(new URL("./fixtures/engine-field-validation/sources.json", import.meta.url), "utf8"));
  const archive = join(directory, `${test.id}-ev.zip`);
  const source = sources.find(row => row.case_id === `nhtsa-rear-${test.id}`);
  requireValid(createHash("sha256").update(readFileSync(archive)).digest("hex") === source?.sha256,
    `Unexpected source archive for ${test.id}`);
  return archive;
}

export function loadMeasured(directory, test) {
  const archive = verifiedArchive(directory, test);
  return { striker: measureChannel(archive, test, 1, -1), target: measureChannel(archive, test, 7, 1) };
}

function auditCommonLongitudinalForce(test, striker, target, effectiveMass, normalX) {
  const strikerMass = test.striker[0], targetMass = test.target[0];
  const strikerGPerN = 1 / (strikerMass * gravity), targetGPerN = 1 / (targetMass * gravity);
  const squaredResponse = strikerGPerN ** 2 + targetGPerN ** 2;
  // Project the two directional accelerations onto one nonnegative reaction force.
  const force = striker.bins.map((g, i) => Math.max(0,
    (strikerGPerN * g + targetGPerN * target.bins[i]) / squaredResponse));
  const impulse = [0];
  for (const value of force) impulse.push(impulse.at(-1) + value * binSeconds);
  const totalImpulse = impulse.at(-1);
  const impulseAt = time => {
    const bin = time / binSeconds;
    const i = Math.floor(bin);
    return impulse[i] + (force[i] ?? 0) * (bin - i) * binSeconds;
  };
  const centralMs = (impulseCrossing(impulseAt, totalImpulse, windowSeconds, 0.95) -
    impulseCrossing(impulseAt, totalImpulse, windowSeconds, 0.05)) * 1000;
  const strikerScore = scoreBins(striker, totalImpulse / strikerMass, centralMs, force.map(value => value * strikerGPerN));
  const targetScore = scoreBins(target, totalImpulse / targetMass, centralMs, force.map(value => value * targetGPerN));
  const netForce = striker.bins.map((g, i) => target.bins[i] / targetGPerN - g / strikerGPerN);
  const peakIndex = netForce.reduce((largest, value, i) => Math.abs(value) > Math.abs(netForce[largest]) ? i : largest, 0);
  const jointRmse = Math.hypot(strikerScore.acceleration_5ms_rmse_g, targetScore.acceleration_5ms_rmse_g) / Math.sqrt(2);
  const travelWeights = force.map((_, i) => binSeconds * (windowSeconds - (i + 0.5) * binSeconds) / (effectiveMass * normalX));
  const compression = test.speed_kph / 3.6 * normalX * windowSeconds -
    force.reduce((sum, value, i) => sum + value * travelWeights[i], 0);
  const impulseLimit = Math.min(strikerMass * (striker.area + deltaVThresholdKph(striker) / 3.6),
    targetMass * (target.area + deltaVThresholdKph(target) / 3.6));
  // The window-end travel changes most when every bin's impulse lands at its start instead of its midpoint.
  const withinBinTravel = impulseLimit * binSeconds / (2 * effectiveMass * normalX);
  const extraTravel = compression - test.central_length_loss_m - withinBinTravel;
  // A fully unloaded contact must have traveled no farther than the residual crush at the window end.
  // Centering the travel weights separates changes in timing from the allowed change in total impulse.
  const averageWeight = windowSeconds / (2 * effectiveMass * normalX);
  const centeredWeights = travelWeights.map(weight => weight - averageWeight * binSeconds);
  const centeredTravel = extraTravel - averageWeight * (impulseLimit - totalImpulse);
  const forceNormBound = Math.max(0, extraTravel / Math.hypot(...travelWeights), centeredTravel / Math.hypot(...centeredWeights));
  const constrainedRmseBound = Math.hypot(jointRmse, forceNormBound * Math.sqrt(squaredResponse / (2 * force.length)));
  return {
    striker_channel: striker.channel, target_channel: target.channel,
    impulse_ns: totalImpulse, central_90_ms: centralMs, peak_5ms_force_n: Math.max(...force),
    minimum_joint_5ms_rmse_g: jointRmse,
    fixed_contact: { effective_mass_kg: effectiveMass, normal_x: normalX,
      compression_at_window_end_m: compression, longitudinal_impulse_upper_limit_ns: impulseLimit,
      maximum_within_bin_travel_correction_m: withinBinTravel,
      joint_5ms_rmse_lower_bound_with_complete_unloading_and_measured_shortening_g: constrainedRmseBound },
    by_vehicle: { striker: strikerScore, target: targetScore },
    measured_net_longitudinal_impulse_ns: targetMass * target.area - strikerMass * striker.area,
    measured_peak_net_longitudinal_force_5ms_n: netForce[peakIndex],
    measured_peak_net_force_bin_start_ms: peakIndex * binSeconds * 1000,
  };
}

function audit8550Channels(directory) {
  const [test] = tests;
  const archive = verifiedArchive(directory, test);
  const directions = { striker: -1, target: 1 };
  const channelIds = { striker: [1, 4], target: [7, 10] };
  const groups = Object.fromEntries(roles.map(role => [role, channelIds[role].map(channel => ({ channel,
    ...measureChannel(archive, test, channel, directions[role], true) }))]));
  const relativeTravel = [];
  const commonForce = [];
  const initialSpeed = test.speed_kph / 3.6;
  const geometry = firstRearContact(test);
  const normalX = Math.abs(geometry[3][0]);
  requireValid(normalX > 0, "Expected a longitudinal impulse projection for NHTSA 8550");
  const effectiveMass = createCompliantContact(...geometry, { stiffness: 1, restitution: 0 }).effective_mass_kg;
  for (const striker of groups.striker) {
    for (const target of groups.target) {
      commonForce.push(auditCommonLongitudinalForce(test, striker, target, effectiveMass, normalX));
      let travel = 0, peak = 0, peakIndex = 0, closing = initialSpeed;
      // This integrates nominal CG sensor axes as track-aligned longitudinal velocities.
      for (let i = 1; i < striker.velocityChange.length; i++) {
        const next = initialSpeed - striker.velocityChange[i] - target.velocityChange[i];
        travel += (closing + next) * sampleSeconds / 2;
        closing = next;
        if (travel > peak) {
          peak = travel;
          peakIndex = i;
        }
      }
      relativeTravel.push({ striker_channel: striker.channel, target_channel: target.channel, peak_m: peak,
        peak_time_ms: peakIndex * sampleSeconds * 1000, at_window_end_m: travel, closing_at_window_end_mps: closing });
    }
  }
  const channels = Object.fromEntries(roles.map(role => [role, groups[role].map(row => ({ channel: row.channel,
    delta_v_kph: row.area * 3.6, central_90_ms: row.central_90_ms, peak_5ms_g: Math.max(...row.bins) }))]));
  const redundant_difference_5ms_rms_g = Object.fromEntries(roles.map(role => {
    const [primary, redundant] = groups[role];
    return [role, Math.hypot(...primary.bins.map((g, i) => g - redundant.bins[i])) / Math.sqrt(primary.bins.length)];
  }));
  return { case_id: test.id, partition: "development", window_ms: windowSeconds * 1000, integration_sample_us: sampleSeconds * 1e6,
    central_length_loss_m: test.central_length_loss_m, channels, redundant_difference_5ms_rms_g,
    longitudinal_relative_travel_by_channel_pair: relativeTravel, common_longitudinal_force_by_channel_pair: commonForce };
}

export function compareCampbellDevelopment(directory, parameters) {
  const [test] = tests;
  const model = createCampbellContact(...firstRearContact(test), parameters);
  const observed = loadMeasured(directory, test);
  const by_vehicle = Object.fromEntries(roles.map(role => {
    const cdf = time => {
      const state = model.at(time);
      return role === "target" ? state.second.vx : test.speed_kph / 3.6 - state.first.vx;
    };
    const area = cdf(windowSeconds);
    const crossing = fraction => impulseCrossing(cdf, area, Math.min(model.duration_s, windowSeconds), fraction);
    const row = observed[role];
    return [role, { field: { delta_v_kph: row.area * 3.6, central_90_ms: row.central_90_ms },
      candidate: scoreBins(row, area, 1000 * (crossing(0.95) - crossing(0.05)), binAcceleration(cdf)) }];
  }));
  const comparison = parameters.load_drop ? {
    window_ms: windowSeconds * 1000,
    peak_compression_time_ms: model.loading_duration_s * 1000,
    complete_contact_within_window: model.duration_s <= windowSeconds,
    joint_acceleration_5ms_rmse_g: Math.hypot(...roles.map(role => by_vehicle[role].candidate.acceleration_5ms_rmse_g)) /
      Math.sqrt(roles.length),
  } : null;
  return { case_id: test.id, partition: "development", backend: "cpp", parameters, duration_ms: model.duration_s * 1000,
    field_residual_shortening_m: test.central_length_loss_m, candidate_peak_compression_m: model.peak_compression_m,
    candidate_residual_shortening_m: model.released_compression_m, ...(comparison && { comparison }), by_vehicle };
}

// For positive residual crush R, the yielded Campbell law gives v/omega = R(e+z)/(1-e²),
// where e is the rebound fraction and z is the yield force divided by elastic peak force.
// Thus each (e, z) with 0 <= z < e < 1 determines all three spring parameters.
export function campbellParametersAtResidual(mass, speed, residual, rebound, yieldFraction) {
  const angularFrequency = speed * (1 - rebound ** 2) / (residual * (rebound + yieldFraction));
  const unloading = mass * angularFrequency ** 2;
  return {
    yield_force_n: yieldFraction * mass * speed * angularFrequency,
    crush_stiffness_n_per_m: unloading * (rebound ** 2 - yieldFraction ** 2) / (1 - yieldFraction ** 2),
    unloading_stiffness_n_per_m: unloading,
  };
}

// Bounds for the 5–95% impulse interval when the total impulse observed in the window
// cannot exceed m*v*(1 + observedReboundLimit). Unloading may still be in progress.
export function campbellPulseBounds(speed, residual, window, observedReboundLimit) {
  requireValid([speed, residual, window].every(value => Number.isFinite(value) && value > 0) &&
    observedReboundLimit >= 0 && observedReboundLimit < 1,
    "Campbell pulse bounds require positive closing speed, residual shortening and window, and a rebound limit in [0, 1)");
  // With z <= e, the peak compression is at most R*(1+e²)/(1-e²). The loading speed
  // is concave down, so loading takes at most twice the peak compression divided by v.
  const durationUpper = e => residual / speed * (2 * (1 + e ** 2) + Math.PI * e) / (1 - e ** 2);
  const complete = durationUpper(observedReboundLimit);
  let lower = 0, upper = 1;
  for (let i = 0; i < 52; i++) {
    const halfway = (lower + upper) / 2;
    if (window > durationUpper(halfway)) lower = halfway;
    else upper = halfway;
  }
  // If the window ends in loading, force is increasing and concave on the entire window.
  const loading = window * (0.95 - Math.sqrt(0.05));
  // If it ends in unloading, the true rebound must be at least lower for the contact
  // to remain open. The end force is then at least tailFraction times the peak force.
  const tailFraction = lower > observedReboundLimit ? Math.sqrt(1 - (observedReboundLimit / lower) ** 2) : 0;
  const unloading = tailFraction > 0
    ? window * Math.max(0, 1 - 0.05 / Math.min(0.95, tailFraction) - Math.sqrt(0.05 * (1 + observedReboundLimit)))
    : 0;
  return {
    complete_contact_central_90_upper_ms: complete * 1000,
    truncated_contact_central_90_lower_ms: Math.min(loading, unloading) * 1000,
    truncated_contact_ends_in_loading_lower_ms: loading * 1000,
    truncated_contact_ends_in_unloading_lower_ms: unloading * 1000,
    rebound_lower_bound_if_truncated: lower,
  };
}

function scanCampbellFamily(test, mass, speed, normalX, observed, impulseRange) {
  const summarize = () => ({ accepted_delta_v_count: 0, central_90_range_ms: null, best_5ms_trace: null });
  const scan = { complete: summarize(), truncated: summarize() };
  const accelerationError = (bins, role) =>
    bins.reduce((sum, value, i) => sum + (value * normalX / test[role][0] - observed[role].bins[i]) ** 2, 0);
  for (let eIndex = 1; eIndex < 500; eIndex++) {
    const rebound = eIndex / 500;
    for (let zIndex = 0; zIndex < 100; zIndex++) {
      const yieldFraction = rebound * (zIndex / 100);
      const parameters = campbellParametersAtResidual(mass, speed, test.central_length_loss_m, rebound, yieldFraction);
      const { yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m } = parameters;
      const sample = time => nativeCore.sampleCampbellContact(mass, speed, yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m, time);
      const end = sample(windowSeconds);
      const impulse = mass * (speed - end.closing);
      if (impulse < impulseRange[0] || impulse > impulseRange[1]) continue;
      const cdf = time => mass * (speed - sample(time).closing);
      const crossing = fraction => impulseCrossing(cdf, impulse, Math.min(windowSeconds, end.duration), fraction);
      const bins = binAcceleration(cdf);
      const errors = roles.map(role => accelerationError(bins, role));
      const central_90_ms = (crossing(0.95) - crossing(0.05)) * 1000;
      const rmse = Math.sqrt((errors[0] + errors[1]) / (2 * bins.length));
      const group = scan[end.duration <= windowSeconds ? "complete" : "truncated"];
      const [lower, upper] = group.central_90_range_ms ?? [central_90_ms, central_90_ms];
      group.central_90_range_ms = [Math.min(lower, central_90_ms), Math.max(upper, central_90_ms)];
      group.accepted_delta_v_count++;
      if (!group.best_5ms_trace || rmse < group.best_5ms_trace.acceleration_5ms_rmse_g) {
        group.best_5ms_trace = {
          parameters, rebound, normalized_yield_force: yieldFraction,
          duration_ms: end.duration * 1000, central_90_ms, window_impulse_ns: impulse,
          residual_shortening_m: end.residualCompression, acceleration_5ms_rmse_g: rmse,
          by_vehicle: Object.fromEntries(roles.map(role => [role, {
            delta_v_kph: 3.6 * impulse * normalX / test[role][0],
            acceleration_5ms_g: bins.map(value => value * normalX / test[role][0]),
          }])),
        };
      }
    }
  }
  return scan;
}

export function auditCampbellDevelopment(directory) {
  requireValid(nativeCore?.sampleCampbellContact, "Campbell feasibility audit requires the C++ sampleCampbellContact");
  const [test] = tests;
  const observed = loadMeasured(directory, test);
  const geometry = firstRearContact(test);
  const normalX = Math.abs(geometry[3][0]);
  requireValid(normalX > 0, "Expected a longitudinal impulse projection for NHTSA 8550");
  const speed = test.speed_kph / 3.6 * normalX;
  const mass = createCompliantContact(...geometry, { stiffness: 1, restitution: 0 }).effective_mass_kg;
  const impulseToStop = mass * speed;
  const channels = Object.fromEntries(roles.map(role => {
    const row = observed[role];
    const scale = test[role][0] / normalX;
    const tolerance = deltaVThresholdKph(row) / 3.6;
    return [role, {
      delta_v_kph: row.area * 3.6, tolerance_kph: tolerance * 3.6, central_90_ms: row.central_90_ms,
      acceleration_5ms_g: row.bins,
      impulse_window_ns: [(row.area - tolerance) * scale, (row.area + tolerance) * scale],
    }];
  }));
  const impulseRange = [
    Math.max(...roles.map(role => channels[role].impulse_window_ns[0])),
    Math.min(...roles.map(role => channels[role].impulse_window_ns[1])),
  ];
  const observedReboundLimit = impulseRange[1] / impulseToStop - 1;
  const bounds = campbellPulseBounds(speed, test.central_length_loss_m, windowSeconds, observedReboundLimit);
  const isExcluded = ({ complete_contact_central_90_upper_ms, truncated_contact_central_90_lower_ms }) => roles.every(role =>
    channels[role].central_90_ms > complete_contact_central_90_upper_ms &&
    channels[role].central_90_ms < truncated_contact_central_90_lower_ms);
  const largestStationSum = roles.reduce((sum, role) => sum + test.max_reported_station_crush_m[role], 0);
  const sensitivity = campbellPulseBounds(speed, largestStationSum, windowSeconds, observedReboundLimit);
  // This uses the same measured longitudinal channels and treats their velocities as longitudinal body velocities.
  // The result is a relative travel estimate, not a direct measurement of local dynamic crush.
  let closing = test.speed_kph / 3.6, travel = 0, peakTravel = 0, peakBin = 0;
  for (let i = 0; i < observed.striker.bins.length; i++) {
    const next = closing - (observed.striker.bins[i] + observed.target.bins[i]) * gravity * binSeconds;
    travel += (closing + next) * 0.5 * binSeconds;
    closing = next;
    if (travel > peakTravel) {
      peakTravel = travel;
      peakBin = i + 1;
    }
  }
  return {
    case_id: test.id, partition: "development", backend: "cpp", window_ms: windowSeconds * 1000,
    effective_mass_kg: mass, closing_speed_mps: speed,
    central_length_loss_m: test.central_length_loss_m, channels, joint_delta_v_impulse_window_ns: impulseRange,
    central_length_loss_by_vehicle_m: test.central_length_loss_by_vehicle_m,
    observed_rebound_upper_bound: observedReboundLimit,
    longitudinal_relative_travel_from_channels: {
      integration_bin_ms: binSeconds * 1000, peak_m: peakTravel, peak_time_ms: peakBin * binSeconds * 1000,
      at_window_end_m: travel, closing_at_window_end_mps: closing,
    },
    theoretical_bounds: bounds,
    measured_central_90_in_excluded_interval: isExcluded(bounds),
    max_station_sensitivity: { max_reported_station_crush_m: test.max_reported_station_crush_m, sum_m: largestStationSum,
      theoretical_bounds: sensitivity, measured_central_90_in_excluded_interval: isExcluded(sensitivity) },
    scan: { attempted: 49_900, rebound_step: 0.002, yield_to_rebound_ratio_step: 0.01,
      ...scanCampbellFamily(test, mass, speed, normalX, observed, impulseRange) },
  };
}

function compareLegacy(directory) {
  const load = test => loadMeasured(directory, test);
  const [development] = tests;
  const developmentMeasured = load(development);
  const low = rigidImpact(development, 0), span = rigidImpact(development, 1);
  const slope = roles.map(role => span[role] - low[role]);
  const fittedRestitution = Math.min(1, Math.max(0, roles.reduce((sum, role, i) =>
    sum + slope[i] * (developmentMeasured[role].area - low[role]), 0) / slope.reduce((sum, value) => sum + value ** 2, 0)));
  const fittedDurationSeconds = roles.reduce((sum, role) => sum + developmentMeasured[role].central_90_ms, 0) / (2000 * halfSineCentralFraction);
  const unitContact = compliantImpact(development, 1);
  const fittedCentralSeconds = fittedDurationSeconds * halfSineCentralFraction;
  const pulseStiffness = unitContact.effective_mass_kg * (centralPhase / fittedCentralSeconds) ** 2;
  const shorteningStiffness = (unitContact.released_compression_m / development.central_length_loss_m) ** 2;
  const cases = tests.map(test => {
    const observed = test === development ? developmentMeasured : load(test);
    const existing = rigidImpact(test, originalRestitution), fitted = rigidImpact(test, fittedRestitution);
    const pulse = compliantImpact(test, pulseStiffness), shortening = compliantImpact(test, shorteningStiffness);
    const fieldImpulses = roles.map(role => test[role][0] * observed[role].area);
    return { ...test, partition: test === development ? "development" : "holdout",
      candidate_compression_m: { pulse_fit: pulse.released_compression_m, shortening_fit: shortening.released_compression_m },
      measured_longitudinal_impulse_mismatch_fraction: Math.abs(fieldImpulses[0] - fieldImpulses[1]) / Math.max(...fieldImpulses),
      by_vehicle: Object.fromEntries(roles.map(role => {
        const row = observed[role];
        const { member, bias_g, area, central_90_ms, bins } = row;
        return [role, { field: { member, bias_g, delta_v_kph: area * 3.6, central_90_ms, peak_5ms_g: Math.max(...bins),
          acceleration_5ms_g: bins }, impulse: score(row, existing[role]), fitted_impulse: score(row, fitted[role]),
          reconstructed_pulse: score(row, existing[role], fittedDurationSeconds),
          compliant_pulse_fit: scoreCompliant(row, pulse, role, test.speed_kph / 3.6),
          compliant_shortening_fit: scoreCompliant(row, shortening, role, test.speed_kph / 3.6) }];
      })) };
  });
  return { backend: contactBackend, compliant_backend: compliantContactBackend,
    fit_test_id: development.id, fitted_restitution: fittedRestitution,
    compliant_stiffness_n_per_m: { pulse_fit: pulseStiffness, shortening_fit: shorteningStiffness },
    reconstructed_duration_ms: fittedDurationSeconds * 1000, intended_left_offset_m: leftOffset,
    source_sample_us: sampleSeconds * 1e6, evaluation_ms: windowSeconds * 1000, acceleration_bin_ms: binSeconds * 1000,
    cases };
}

if (import.meta.main) {
  const [directory, mode, ...values] = process.argv.slice(2);
  const usage = "Usage: node research/engine-field-nhtsa-rear.mjs EV5_ARCHIVE_DIRECTORY [--audit-8550-channels | --audit-campbell | --campbell YIELD_FORCE_N CRUSH_STIFFNESS_N_PER_M UNLOADING_STIFFNESS_N_PER_M | --campbell-load-drop YIELD_FORCE_N CRUSH_STIFFNESS_N_PER_M UNLOADING_STIFFNESS_N_PER_M COMPRESSION_M RETAINED_FORCE_FRACTION]";
  requireValid(directory && (mode === undefined || (mode === "--campbell" && values.length === 3) ||
    (mode === "--campbell-load-drop" && values.length === 5) ||
    ((mode === "--audit-campbell" || mode === "--audit-8550-channels") && values.length === 0)), usage);
  const [yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m, compression_m, retained_force_fraction] = values.map(Number);
  const parameters = { yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m,
    ...(mode === "--campbell-load-drop" && { load_drop: { compression_m, retained_force_fraction } }) };
  const report = mode === "--campbell" || mode === "--campbell-load-drop"
    ? compareCampbellDevelopment(directory, parameters)
    : mode === "--audit-campbell" ? auditCampbellDevelopment(directory)
    : mode === "--audit-8550-channels" ? audit8550Channels(directory) : compareLegacy(directory);
  console.log(JSON.stringify(report, null, 2));
}
