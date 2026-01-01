import { G } from "../physics/weather.js";
import { isVector, requireValid } from "./road-map.mjs";
import { createTowSuspensionProfile } from "./corridor-tow-suspension.mjs";
import { createWheelLiftTowForcePlan } from "./corridor-wheel-lift.mjs";

const positive = value => Number.isFinite(value) && value > 0;
const coefficient = value => Number.isFinite(value) && value >= 0 && value <= 1;

function createAggregateForcePlan({ towMass, loadMass, grip, brakedFraction, radius, towRolling, loadRolling, speedLimit, driveLimit, brakeLimit }) {
  const mass = towMass + loadMass;
  const rolling = G * (towRolling * towMass + loadRolling * loadMass);
  const traction = grip * brakedFraction * towMass * G;
  // Reserve up to half the effective tire force for cornering, using the full combination mass conservatively.
  const maxSpeed = Math.min(speedLimit, Math.sqrt(0.5 * traction * radius / mass));
  const lateralBudget = mass * maxSpeed ** 2 / radius;
  const longitudinalBudget = Math.sqrt(traction ** 2 - lateralBudget ** 2);
  const drive = Math.min(driveLimit, longitudinalBudget);
  const brake = Math.min(brakeLimit, longitudinalBudget);
  requireValid(drive > rolling, "Tow maneuver has insufficient traction to overcome rolling resistance");
  return { maxSpeed, traction, accel: (drive - rolling) / mass, decel: (brake + rolling) / mass,
    forcesAt(acceleration, moving) {
      return { drive_force_n: !moving || acceleration < 0 ? 0 : acceleration > 0 ? drive : rolling,
        brake_force_n: moving && acceleration < 0 ? brake : 0, rolling_force_n: moving ? rolling : 0 };
    } };
}

// Flat, low-speed pull along a constant-radius hitch path. The single effective load axle follows the
// drawbar constraint without lateral slip. The longitudinal force balance uses the combined mass.
export function createTowManeuver({
  hitch_origin_m, heading_rad = 0, radius_m: radius, turn_rad: turn, tow_rear_offset_m: rearOffset,
  load_hitch_offset_m: drawbar, tow_mass_kg: towMass, load_mass_kg: loadMass, grip, braked_mass_fraction: brakedFraction,
  tow_rolling_coefficient: towRolling, load_rolling_coefficient: loadRolling, max_speed_mps: speedLimit,
  max_drive_force_n: driveLimit, max_brake_force_n: brakeLimit, wheel_lift: wheelLift,
}) {
  requireValid(isVector(hitch_origin_m) && Number.isFinite(heading_rad) && Number.isFinite(turn) &&
    Math.abs(turn) > 0 && Math.abs(turn) <= Math.PI / 2 && radius > drawbar &&
    [radius, rearOffset, drawbar, towMass, loadMass, grip, speedLimit, driveLimit, brakeLimit].every(positive) &&
    (wheelLift !== undefined || positive(brakedFraction) && brakedFraction <= 1) &&
    [towRolling, loadRolling].every(coefficient), "Invalid tow maneuver geometry or limits");
  const length = radius * Math.abs(turn);
  const limits = { towMass, loadMass, drawbar, radius, grip, brakedFraction, towRolling, loadRolling, speedLimit, driveLimit, brakeLimit };
  const { maxSpeed, accel, decel, traction, forcesAt, suspension, suspensionGeometry } = wheelLift === undefined ? createAggregateForcePlan(limits) :
    createWheelLiftTowForcePlan(wheelLift, limits);
  const peak = Math.min(maxSpeed, Math.sqrt(2 * length / (1 / accel + 1 / decel)));
  const accelTime = peak / accel;
  const brakeTime = peak / decel;
  const accelDistance = peak * accelTime / 2;
  const brakeDistance = peak * brakeTime / 2;
  const cruiseDistance = Math.max(0, length - accelDistance - brakeDistance);
  const brakeStart = accelTime + cruiseDistance / peak;
  const duration_s = brakeStart + brakeTime;
  requireValid(positive(duration_s), "Invalid tow maneuver duration");

  const direction = Math.sign(turn);
  const suspensionAt = suspension && createTowSuspensionProfile(suspension, [
    { duration: accelTime, speed: 0, acceleration: accel, moving: true },
    { duration: brakeStart - accelTime, speed: peak, acceleration: 0, moving: true },
    { duration: brakeTime, speed: peak, acceleration: -decel, moving: true },
    { duration: Infinity, speed: 0, acceleration: 0, moving: false },
  ], { ...suspensionGeometry, radius, direction });
  const state = (elapsed, distance_m, speed_mps, acceleration_mps2, moving = true) =>
    ({ distance_m, speed_mps, acceleration_mps2, ...forcesAt(acceleration_mps2, moving, suspensionAt?.(elapsed)) });
  function motionAt(elapsed) {
    if (elapsed < accelTime) {
      return state(elapsed, accel * elapsed ** 2 / 2, accel * elapsed, accel);
    }
    if (elapsed < brakeStart) {
      return state(elapsed, accelDistance + peak * (elapsed - accelTime), peak, 0);
    }
    if (elapsed < duration_s) {
      const remaining = duration_s - elapsed;
      return state(elapsed, length - decel * remaining ** 2 / 2, decel * remaining, -decel);
    }
    return state(elapsed, length, 0, 0, false);
  }

  const [x, y, z] = hitch_origin_m;
  const ratio = drawbar / radius;
  const articulationRate = Math.sqrt(1 - ratio ** 2) / drawbar;
  const equilibrium = ratio / (1 + Math.sqrt(1 - ratio ** 2));
  return { duration_s, length_m: length, traction_limit_n: traction, sample(elapsed) {
    requireValid(Number.isFinite(elapsed) && elapsed >= 0, "Invalid tow maneuver sample time");
    const motion = motionAt(elapsed);
    const { distance_m: distance, speed_mps: speed } = motion;
    const angle = distance / radius;
    const forward = radius * Math.sin(angle);
    const across = direction * 2 * radius * Math.sin(angle / 2) ** 2;
    const hx = x + forward * Math.cos(heading_rad) - across * Math.sin(heading_rad);
    const hy = y + forward * Math.sin(heading_rad) + across * Math.cos(heading_rad);
    const towYaw = heading_rad + direction * angle;
    // Closed-form articulation angle for d(delta)/ds = signed curvature - sin(delta) / drawbar.
    const approachingEquilibrium = Math.expm1(-articulationRate * distance);
    const delta = direction * 2 * Math.atan(-equilibrium * approachingEquilibrium /
      (1 - equilibrium ** 2 * (1 + approachingEquilibrium)));
    const loadYaw = towYaw - delta;
    const towYawRate = direction * speed / radius;
    const loadYawRate = speed * Math.sin(delta) / drawbar;
    const velocity = (...args) => speed === 0 ? [0, 0, 0] : [...args, 0];
    return { ...motion,
      tow: { position_m: [hx + rearOffset * Math.cos(towYaw), hy + rearOffset * Math.sin(towYaw), z], yaw_rad: towYaw,
        yaw_rate_rad_s: towYawRate, velocity_mps: velocity(speed * Math.cos(towYaw) - rearOffset * towYawRate * Math.sin(towYaw),
          speed * Math.sin(towYaw) + rearOffset * towYawRate * Math.cos(towYaw)) },
      load: { position_m: [hx - drawbar * Math.cos(loadYaw), hy - drawbar * Math.sin(loadYaw), z], yaw_rad: loadYaw,
        yaw_rate_rad_s: loadYawRate, velocity_mps: velocity(speed * Math.cos(delta) * Math.cos(loadYaw),
          speed * Math.cos(delta) * Math.sin(loadYaw)) },
    };
  } };
}
