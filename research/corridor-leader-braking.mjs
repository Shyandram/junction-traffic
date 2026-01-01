import { isRecord, requireValid } from "./road-map.mjs";

export const LEADER_BRAKING = "leader-braking-v1";

/**
 * Rules 1b-M, 1b-R, 1b-S (G27 1b rest rule, [assumed]; inventory row C-93, pending listing). Under leader-braking-v1 the follower's speed
 * bound behind a stopped leader is gap / headway, so the gap shrinks by a constant factor per step and the speed never reaches 0: the
 * follower never rests, and `wait_reason`, queue-start and every speed === 0 observation miss it. When the leader is at exact rest and the
 * gap bound itself is under REST_SNAP_MPS (the gap is holding the follower, not its own acceleration limit: 1b-R), the follower does not
 * creep: it rolls the remaining room to the standstill position at a constant speed, min(REST_SNAP_MPS, room / dt), and stops exactly
 * there, room 0 and speed 0 (1b-S). The displacement is speed x dt, so there is no jump; the speed change stays within the braking
 * capability and the acceleration limit. REST_SNAP_MPS is therefore both the threshold and the roll speed (a speed, so independent of the
 * step): 0.1 m/s, the halting speed SUMO documents (a cross-check only, SUMO source not read). One definition: the world passes it to both
 * the JS reference and the native kernel; 0 disables the rule ("pre-g27").
 */
export const REST_SNAP_MPS = 0.1;

// Semi-implicit Euler advances with the reduced speed after each braking step.
function brakingDistance(speed, braking, dt) {
  const reduction = braking * dt;
  const steps = Math.floor(speed / reduction);
  return Math.max(0, dt * steps * (speed - reduction * (steps + 1) / 2));
}

export function leaderBrakingSpeed(gap, leaderSpeed, leaderBraking, braking, dt, headway) {
  const budget = gap + brakingDistance(leaderSpeed, Math.max(braking, leaderBraking), dt);
  if (budget === 0) return 0;
  const reduction = braking * dt;
  // At speed n * reduction, the required distance is headway travel plus a triangular braking sum.
  const scaledBudget = budget / (reduction * dt);
  const linear = headway / dt - 0.5;
  const steps = Math.floor(2 * scaledBudget / (Math.hypot(linear, Math.sqrt(2 * scaledBudget)) + linear));
  const speed = reduction * steps;
  const remaining = budget - speed * (headway + dt * (steps - 1) / 2);
  return speed + Math.max(0, remaining) / (headway + steps * dt);
}

export function compileLowSpeedHeadway(config, cruiseHeadway, step) {
  if (config === undefined) return null;
  const { headway_s: low, full_headway_speed_mps: fullSpeed } = config ?? {};
  requireValid(isRecord(config) && Object.keys(config).length === 2 &&
    cruiseHeadway !== null && Number.isFinite(low) && low >= step && low <= cruiseHeadway &&
    Number.isFinite(fullSpeed) && fullSpeed > 0,
  "Low-speed leader headway requires leader-braking-v1, a gap between one time step and the cruise headway, and a positive transition speed");
  return speed => {
    if (speed >= fullSpeed) return cruiseHeadway;
    const fraction = speed / fullSpeed;
    return low + (cruiseHeadway - low) * fraction ** 2 * (3 - 2 * fraction);
  };
}

export function compileOpeningAcceleration(config, leaderHeadway) {
  if (config === undefined) return null;
  const { full_acceleration_speed_mps: fullSpeed, gap_scale_m: scale, opening_preview_s: preview, lookahead_m: lookahead } = config ?? {};
  requireValid(isRecord(config) && Object.keys(config).length === 4 && leaderHeadway !== null &&
    [fullSpeed, scale, lookahead].every(value => Number.isFinite(value) && value > 0) &&
    Number.isFinite(preview) && preview >= 0,
  "Opening acceleration requires leader-braking-v1, positive speed, gap scale and lookahead, and a nonnegative preview");
  return { fullSpeed, lookahead, scale, preview };
}

export function openingAccelerationFactor(speed, leaderSpeed, excess, { fullSpeed, scale, preview }) {
  const blend = Math.max(0, 1 - speed / fullSpeed);
  const opening = Math.max(0, excess) + preview * Math.max(0, leaderSpeed - speed);
  return 1 - blend + blend * (opening / (opening + scale));
}
