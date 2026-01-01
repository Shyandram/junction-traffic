import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { compliantContactBackend, createCompliantContact } from "../physics/compliant-contact.js";
import { advance, contactBackend, sweep } from "../physics/rigid.js";
import { PhysicsWorld } from "../physics/world.js";
import { requireValid } from "./road-map.mjs";

export const tests = [
  { id: 8550, speed_kph: 56.34, striker: [1760.4, 5.208, 1.870], target: [1830.2, 4.475, 1.800], central_length_loss_m: 0.484 },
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

function measureChannel(archive, test, channel, direction) {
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
  return { member, bias_g: bias, area, central_90_ms: (crossing(0.95) - crossing(0.05)) * 1000, bins: binAcceleration(cdf) };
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

function compliantImpact(test, stiffness) {
  const world = setupImpact(test, originalRestitution);
  const striker = world.get("striker"), target = world.get("target");
  const hit = sweep(striker, target, 0.1);
  requireValid(hit, `Expected a closing rear impact in ${test.id}`);
  return createCompliantContact(advance(striker, hit.time), advance(target, hit.time), hit.point, hit.normal,
    { stiffness, restitution: originalRestitution });
}

function scoreBins(measured, area, central_90_ms, bins) {
  const error = (area - measured.area) * 3.6;
  const threshold = Math.max(1, measured.area * 0.36);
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

// Measured channels of one test, after checking the archive against its recorded sha256.
export function loadMeasured(directory, test) {
  const sources = JSON.parse(readFileSync(new URL("./fixtures/engine-field-validation/sources.json", import.meta.url), "utf8"));
  const archive = join(directory, `${test.id}-ev.zip`);
  const source = sources.find(row => row.case_id === `nhtsa-rear-${test.id}`);
  requireValid(createHash("sha256").update(readFileSync(archive)).digest("hex") === source?.sha256,
    `Unexpected source archive for ${test.id}`);
  return { striker: measureChannel(archive, test, 1, -1), target: measureChannel(archive, test, 7, 1) };
}

if (import.meta.main) {
  const directory = process.argv[2];
  requireValid(directory, "Usage: node research/engine-field-nhtsa-rear.mjs EV5_ARCHIVE_DIRECTORY");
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
  console.log(JSON.stringify({ backend: contactBackend, compliant_backend: compliantContactBackend,
    fit_test_id: development.id, fitted_restitution: fittedRestitution,
    compliant_stiffness_n_per_m: { pulse_fit: pulseStiffness, shortening_fit: shorteningStiffness },
    reconstructed_duration_ms: fittedDurationSeconds * 1000, intended_left_offset_m: leftOffset,
    source_sample_us: sampleSeconds * 1e6, evaluation_ms: windowSeconds * 1000, acceleration_bin_ms: binSeconds * 1000,
    cases }, null, 2));
}
