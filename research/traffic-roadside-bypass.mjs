import { advanceLongitudinalVehicle } from "./corridor-longitudinal.mjs";
import { comparePlanarSweeps, compilePlanarSweep } from "./planar-footprints.mjs";

const EPS = 1e-8, OUTBOUND = 8, INBOUND = 10;
const SIDE_RATE = 1.5, PASS_SPEED = 5;

const smooth = t => t ** 3 * (10 - 15 * t + 6 * t ** 2);
const slope = t => 30 * t ** 2 * (1 - t) ** 2;
const yExtent = (pose, profile) =>
  (Math.abs(Math.sin(pose.yaw_rad)) * profile.length + Math.abs(Math.cos(pose.yaw_rad)) * profile.width) / 2;

function lateralSweepBounds(first, next, profile) {
  const allowance = Math.hypot(profile.length, profile.width) / 2 * Math.abs(next.yaw_rad - first.yaw_rad);
  return [Math.min(first.position_m[1] - yExtent(first, profile), next.position_m[1] - yExtent(next, profile)) - allowance,
    Math.max(first.position_m[1] + yExtent(first, profile), next.position_m[1] + yExtent(next, profile)) + allowance];
}

export function planRoadsideBypass(ego, parked, profile, step, width, opposingSpeed) {
  const [start, offset] = ego.position_m;
  const beyond = width * 0.8;
  const outboundEnd = start + OUTBOUND;
  const radius = Math.hypot(profile.length / 2, profile.width / 2);
  const inboundStart = Math.max(outboundEnd, parked.position_m[0] + parked.length_m / 2 + radius + 0.3);
  const end = inboundStart + INBOUND;
  const outSpeed = SIDE_RATE * OUTBOUND / (1.875 * (beyond - offset));
  const inSpeed = SIDE_RATE * INBOUND / (1.875 * beyond);
  const clearanceBody = { ...parked, length_m: parked.length_m + 0.4, width_m: parked.width_m + 0.4 };
  const obstacle = compilePlanarSweep(clearanceBody, clearanceBody);
  const pose = (x, speed) => {
    const exiting = x < outboundEnd, returning = x >= inboundStart;
    const fraction = exiting ? (x - start) / OUTBOUND : returning ? (x - inboundStart) / INBOUND : 0;
    const t = Math.min(1, Math.max(0, fraction));
    const y = exiting ? offset + (beyond - offset) * smooth(t) : returning ? beyond * (1 - smooth(t)) : beyond;
    const gradient = exiting ? (beyond - offset) / OUTBOUND * slope(t) : returning ? -beyond / INBOUND * slope(t) : 0;
    return { ...ego, position_m: [x, y, 0], velocity_mps: [speed, gradient * speed, 0], yaw_rad: Math.atan(gradient) };
  };
  const frames = [pose(start, ego.velocity_mps[0])];
  let x = start, speed = ego.velocity_mps[0], opposingLimit = start, firstOpposing;
  const physicalBraking = profile.braking;
  const brakingStep = physicalBraking * step;
  let safetyTruncations = 0;
  for (let tick = 1; tick <= Math.ceil(25 / step); tick++) {
    const brakingRoom = Math.max(0, inboundStart - x);
    const approachReturn = Math.max(inSpeed, Math.hypot(brakingStep, inSpeed, Math.sqrt(2 * physicalBraking * brakingRoom)) - brakingStep);
    const speedCap = Math.min(PASS_SPEED, x < outboundEnd ? outSpeed : Infinity, approachReturn);
    const free = Math.min(Math.max(speedCap, speed - brakingStep), speed + profile.acceleration * step);
    const motion = advanceLongitudinalVehicle(speed, free, Infinity, Infinity, physicalBraking, physicalBraking, step,
      EPS, Infinity, Infinity, 0, 0, 0, x, Infinity);
    x = motion.nextPosition;
    speed = motion.nextSpeed;
    safetyTruncations += Number(motion.safetyBrake);
    const next = pose(x, speed);
    const last = frames.at(-1);
    const sweep = compilePlanarSweep(last, next);
    if (comparePlanarSweeps(sweep, obstacle).status !== "clear") return null;
    const [minY, maxY] = lateralSweepBounds(last, next, profile);
    if (minY < -width / 2 || maxY > 1.5 * width) return null;
    if (maxY >= width / 2) {
      firstOpposing ??= tick;
      // The earliest car outside the observed corridor travels at the design speed
      // while the complete ego footprint is exposed, with a one-second buffer.
      opposingLimit = Math.max(opposingLimit, x + radius + opposingSpeed * (tick * step + 1));
    }
    frames.push(next);
    if (x >= end) return { frames, opposingLimit, firstOpposing, safetyTruncations };
  }
  return null;
}

export function planRoadsideWithdrawal(ego, parked, profile, step, width) {
  const limit = parked.position_m[0] - (parked.length_m + profile.length) / 2 - profile.gap;
  const frames = [ego], obstacle = compilePlanarSweep(parked, parked);
  let [x, y] = ego.position_m, speed = ego.velocity_mps[0], yaw = ego.yaw_rad;
  for (let tick = 1; tick <= Math.ceil(8 / step); tick++) {
    const room = limit - x;
    if (room < 0) return null;
    const change = advanceLongitudinalVehicle(speed, Math.max(0, speed - profile.braking * step), room, room, profile.braking,
      profile.braking, step, EPS, Infinity, room, 0, 0, 0, x, Infinity);
    if (change.safetyBrake) return null;
    x = change.nextPosition;
    speed = change.nextSpeed;
    const move = Math.min(y, step * 0.5);
    y -= move;
    yaw = Math.max(0, yaw - step * 0.5);
    const next = { ...ego, position_m: [x, y, 0], velocity_mps: [speed, -move / step, 0], yaw_rad: yaw };
    const last = frames.at(-1), [low, high] = lateralSweepBounds(last, next, profile);
    if (low < -width / 2 || high > width / 2 || comparePlanarSweeps(compilePlanarSweep(last, next), obstacle).status !== "clear") return null;
    frames.push(next);
    if (speed === 0 && y === 0 && yaw === 0) return { frames };
  }
  return null;
}

// A forward-only abort returns behind the obstacle. Keep the current heading at
// the join, then finish centered and parallel before stopping behind the obstacle.
export function planRollingRoadsideWithdrawal(ego, parked, oncoming, profile, step, width, opposingSpeed) {
  const [start, offset] = ego.position_m;
  const radius = Math.hypot(profile.length, profile.width) / 2;
  const limit = parked.position_m[0] - parked.length_m / 2 - radius - profile.gap;
  const startingSlope = Math.tan(ego.yaw_rad);
  const obstacle = compilePlanarSweep(parked, parked);
  const closingSpeed = Math.max(opposingSpeed, -oncoming.velocity_mps[0]);
  const opposingFront = oncoming.position_m[0] - oncoming.length_m / 2;
  const maxYawRate = 0.5;
  const brakeStep = profile.braking * step;
  let best = null;

  for (let span = 6; span <= 14; span++) {
    const end = start + span;
    if (end + 0.5 > limit) break;
    // Cubic Hermite interpolation in longitudinal distance. y and dy/dx
    // match the active path at the join and are both zero at the return point.
    const tangent = span * startingSlope;
    const a = 2 * offset + tangent, b = -3 * offset - 2 * tangent;
    function lateral(x) {
      const u = Math.min(1, (x - start) / span);
      if (u >= 1) return { y: 0, gradient: 0, curvature: 0 };
      return { y: offset + u * (tangent + u * (b + u * a)),
        gradient: (tangent + u * (2 * b + 3 * a * u)) / span,
        curvature: (2 * b + 6 * a * u) / (span * span) };
    }
    const frames = [ego];
    let x = start, speed = ego.velocity_mps[0];
    for (let tick = 1; tick <= Math.ceil(12 / step); tick++) {
      const room = limit - x;
      const { gradient, curvature } = lateral(x);
      const cap = Math.min(3.2, SIDE_RATE / Math.abs(gradient),
        maxYawRate * (1 + gradient ** 2) / Math.abs(curvature));
      const free = Math.min(Math.max(cap, speed - brakeStep), speed + profile.acceleration * step);
      const motion = advanceLongitudinalVehicle(speed, free, room, room, profile.braking, profile.braking, step,
        EPS, Infinity, room, 0, 0, 0, x, Infinity);
      x = motion.nextPosition;
      speed = motion.nextSpeed;
      const side = lateral(x);
      const next = { ...ego, position_m: [x, side.y, 0], velocity_mps: [speed, side.gradient * speed, 0],
        yaw_rad: Math.atan(side.gradient) };
      const previous = frames.at(-1);
      const [low, high] = lateralSweepBounds(previous, next, profile);
      if (motion.safetyBrake || low < -width / 2 || high > 1.5 * width ||
          Math.abs(next.velocity_mps[1]) > SIDE_RATE + EPS ||
          Math.abs(next.yaw_rad - previous.yaw_rad) > (maxYawRate + EPS) * step ||
          comparePlanarSweeps(compilePlanarSweep(previous, next), obstacle).status !== "clear") break;
      // Compare a conservative longitudinal gap whenever a swept body can
      // occupy the other lane. Include one second of oncoming travel as reserve.
      if (high >= width / 2 && x + radius > opposingFront - closingSpeed * (tick * step + 1)) break;
      frames.push(next);
      if (x >= end && speed === 0) {
        if (!best || frames.length < best.frames.length) best = { frames };
        break;
      }
      if (speed === 0 || best && frames.length >= best.frames.length) break;
    }
  }
  return best;
}
