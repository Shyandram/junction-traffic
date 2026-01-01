import { G } from "../physics/weather.js";
import { requireValid } from "./road-map.mjs";

const positive = value => Number.isFinite(value) && value > 0;

// Horizontal single-line pull of a body with locked or laterally sliding tires. The line supplies
// tension only. It takes up slack before breakaway, pulls to drum speed, then coasts under friction.
export function createWinchPull({
  distance_m: distance, mass_kg: mass, slack_m: slack, drum_speed_mps: drumSpeed,
  static_coefficient: staticFriction, sliding_coefficient: slidingFriction,
  winch_limit_n: winchLimit, cable_limit_n: cableLimit, anchor_limit_n: anchorLimit,
}) {
  requireValid([distance, mass, drumSpeed, winchLimit, cableLimit, anchorLimit].every(positive) &&
    Number.isFinite(slack) && slack >= 0, "Invalid winch distance, load or capacity");
  requireValid(positive(slidingFriction) && Number.isFinite(staticFriction) && staticFriction >= slidingFriction,
    "Invalid winch friction coefficients");
  const tension_limit_n = Math.min(winchLimit, cableLimit, anchorLimit);
  const breakaway_force_n = mass * G * staticFriction;
  const slidingForce = mass * G * slidingFriction;
  const slack_time_s = slack / drumSpeed;
  const stalled = tension_limit_n <= breakaway_force_n;
  const base = { tension_limit_n, breakaway_force_n, slack_time_s };
  function sampleElapsed(elapsed) {
    requireValid(Number.isFinite(elapsed) && elapsed >= 0, "Invalid winch sample time");
    return elapsed - slack_time_s;
  }
  function state(phase, speed_mps = 0, distance_m = 0, tension_n = 0, acceleration_mps2 = 0, line_work_j = 0, remaining_slack_m = 0) {
    return { phase, speed_mps, distance_m, tension_n, acceleration_mps2, line_work_j,
      remaining_slack_m, friction_work_j: slidingForce * distance_m };
  }
  function takingSlack(time) {
    return state("taking_slack", 0, 0, 0, 0, 0, -time * drumSpeed);
  }
  if (stalled) return { ...base, duration_s: null, peak_speed_mps: 0, sample(elapsed) {
    const time = sampleElapsed(elapsed);
    return time < 0 ? takingSlack(time) : state("stalled", 0, 0, tension_limit_n);
  } };

  const accel = (tension_limit_n - slidingForce) / mass;
  const coast = slidingForce / mass;
  const peak_speed_mps = Math.min(drumSpeed, Math.sqrt(2 * distance / (1 / accel + 1 / coast)));
  const accelTime = peak_speed_mps / accel;
  const coastTime = peak_speed_mps / coast;
  const accelDistance = peak_speed_mps * accelTime / 2;
  const cruiseDistance = Math.max(0, distance - accelDistance - peak_speed_mps * coastTime / 2);
  const coastStart = accelTime + cruiseDistance / peak_speed_mps;
  const movingTime = coastStart + coastTime;
  const duration_s = slack_time_s + movingTime;
  requireValid(positive(duration_s), "Invalid winch pull duration");
  const fullWork = tension_limit_n * accelDistance + slidingForce * cruiseDistance;
  return { ...base, duration_s, peak_speed_mps, sample(elapsed) {
    const time = sampleElapsed(elapsed);
    if (time < 0) return takingSlack(time);
    if (time < accelTime) {
      const station = accel * time ** 2 / 2;
      return state("pulling", accel * time, station, tension_limit_n, accel, tension_limit_n * station);
    }
    if (time < coastStart) {
      const cruise = peak_speed_mps * (time - accelTime);
      return state("drum_limited", peak_speed_mps, accelDistance + cruise, slidingForce, 0,
        tension_limit_n * accelDistance + slidingForce * cruise);
    }
    if (elapsed < duration_s) {
      const remaining = duration_s - elapsed;
      return state("coasting", coast * remaining, distance - coast * remaining ** 2 / 2, 0, -coast, fullWork);
    }
    return state("stopped", 0, distance, 0, 0, fullWork);
  } };
}
