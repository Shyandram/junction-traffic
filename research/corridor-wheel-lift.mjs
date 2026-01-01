import { G } from "../physics/weather.js";
import { requireValid } from "./road-map.mjs";
import { compileTowSuspension } from "./corridor-tow-suspension.mjs";

const positive = value => Number.isFinite(value) && value > 0;

// Quasi-static axle loads for a level truck supporting the front axle of a pitched load.
// The maximum declared horizontal overhang is retained for the truck's conservative load check.
export function createWheelLift({
  load: { mass_kg: loadMass, wheelbase_m: loadBase, center_from_rear_m: loadCenter, center_height_m: centerHeight },
  truck: { mass_kg: truckMass, wheelbase_m: truckBase, center_from_rear_m: truckCenter, overhang_m: overhang,
    rear_rating_n: rearRating, steering_fraction: steeringFraction },
  actuator: { rating_n: rating, power_w: power, speed_mps: rate, acceleration_mps2: acceleration,
    preload_time_s: preload, target_height_m: height },
}) {
  requireValid([loadMass, loadBase, loadCenter, centerHeight, truckMass, truckBase, truckCenter, overhang, rearRating,
    steeringFraction, rating, power, rate, acceleration, preload, height].every(positive) &&
    truckCenter < truckBase && loadCenter < loadBase && steeringFraction < 1 && height < loadBase, "Invalid wheel-lift geometry or limits");
  const loadWeight = loadMass * G;
  const truckWeight = truckMass * G;
  const truckMoment = truckWeight * truckCenter;
  const requiredAt = angle => loadWeight * (loadCenter - centerHeight * Math.tan(angle)) / loadBase;
  const required_force_n = requiredAt(0);
  requireValid(positive(required_force_n) && positive(requiredAt(Math.asin(height / loadBase))) && positive(truckMoment),
    "Wheel lift would lose a supported axle");
  const steeringCapacity = (truckMoment - steeringFraction * truckBase * truckWeight) / (overhang + steeringFraction * truckBase);
  const rearCapacity = (rearRating - truckWeight + truckMoment / truckBase) / (1 + overhang / truckBase);
  const constraints = [
    ["actuator-load", rating], ["steering-load", steeringCapacity], ["rear-axle-load", rearCapacity],
  ];
  const [reason, capacity] = constraints.reduce((limiting, candidate) => candidate[1] < limiting[1] ? candidate : limiting);
  const support_capacity_n = Math.max(0, capacity);
  const blocked_reason = required_force_n > support_capacity_n ? reason : null;
  // Quintic motion starts and ends with zero velocity and acceleration.
  const liftRate = Math.min(rate, power / required_force_n);
  const liftDuration = Math.max(1.875 * height / liftRate, Math.sqrt(10 * height / (Math.sqrt(3) * acceleration)));
  const duration_s = blocked_reason ? null : preload + liftDuration;
  requireValid(positive(liftDuration), "Invalid wheel-lift duration");

  return { required_force_n, support_capacity_n, blocked_reason, duration_s, sample(elapsed) {
    requireValid(Number.isFinite(elapsed) && elapsed >= 0, "Invalid wheel-lift sample time");
    const t = blocked_reason ? 0 : Math.max(0, Math.min(1, (elapsed - preload) / liftDuration));
    const phase = blocked_reason ? "blocked" : elapsed < preload ? "preload" : elapsed < duration_s ? "lifting" : "raised";
    const lift_height_m = height * t ** 3 * (10 + t * (-15 + 6 * t));
    const lift_speed_mps = height * 30 * t ** 2 * (1 - t) ** 2 / liftDuration;
    const lift_acceleration_mps2 = height * 60 * t * (1 - t) * (1 - 2 * t) / liftDuration ** 2;
    const pitch_rad = Math.asin(lift_height_m / loadBase);
    const supportedFront = requiredAt(pitch_rad);
    const force = blocked_reason ? 0 : supportedFront * Math.min(1, elapsed / preload);
    const truck_front_n = (truckMoment - force * overhang) / truckBase;
    return { phase, lift_height_m, lift_speed_mps, lift_acceleration_mps2, pitch_rad, actuator_force_n: force,
      power_w: force * lift_speed_mps, load_front_ground_n: supportedFront - force, load_rear_n: loadWeight - supportedFront,
      truck_front_n, truck_rear_n: truckWeight + force - truck_front_n };
  } };
}

export function createWheelLiftTowForcePlan({ truck, load, actuator, suspension: suspensionConfig }, {
  towMass, loadMass, drawbar, radius, grip, towRolling, loadRolling, speedLimit, driveLimit, brakeLimit,
}) {
  const lift = createWheelLift({ truck, load, actuator });
  const height = actuator.target_height_m;
  const angle = Math.asin(height / load.wheelbase_m);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const loadCenterX = load.center_from_rear_m * cos - load.center_height_m * sin;
  const loadCenterZ = load.center_from_rear_m * sin + load.center_height_m * cos;
  requireValid(lift.blocked_reason === null && truck.mass_kg === towMass && load.mass_kg === loadMass &&
    positive(truck.center_height_m) && Math.abs(drawbar - load.wheelbase_m * cos) < 1e-8,
  "Invalid raised wheel-lift tow geometry or support capacity");
  const truckWeight = towMass * G, loadWeight = loadMass * G;
  const mass = towMass + loadMass;
  const suspension = suspensionConfig === undefined ? undefined : compileTowSuspension(suspensionConfig);
  const truckRollLever = towMass * truck.center_height_m, loadRollLever = loadMass * loadCenterZ;

  function loadsAt(acceleration, moving) {
    const loadCoefficient = moving ? loadRolling : 0;
    // Rear contact moments on the load. Its rolling reaction is at the ground.
    const hitchLift = (loadWeight * (loadCenterX + height * loadCoefficient) + loadMass * acceleration * (height - loadCenterZ)) /
      (drawbar + height * loadCoefficient);
    const loadRear = loadWeight - hitchLift;
    const loadDrag = loadCoefficient * loadRear;
    const hitchPull = loadMass * acceleration + loadDrag;
    const truckNormal = truckWeight + hitchLift;
    const front = (truckWeight * truck.center_from_rear_m - hitchLift * truck.overhang_m - height * hitchPull -
      towMass * acceleration * truck.center_height_m) / truck.wheelbase_m;
    const rear = truckNormal - front;
    const rolling = loadDrag + (moving ? towRolling * truckNormal : 0);
    const longitudinal = mass * acceleration + rolling;
    return { hitchLift, hitchPull, loadRear, loadDrag, truckNormal, front, rear, rolling, longitudinal };
  }

  const maxSpeed = Math.min(speedLimit, Math.sqrt(0.5 * grip * G * radius));
  const lateralFraction = maxSpeed ** 2 / (G * radius);
  const longitudinalFraction = Math.sqrt(grip ** 2 - lateralFraction ** 2);
  function margins(acceleration, support, moving = true) {
    const { hitchLift, loadRear, truckNormal, front: instantFront, longitudinal } = loadsAt(acceleration, moving);
    const front = support ?? instantFront;
    const rear = truckNormal - front;
    return [hitchLift, actuator.rating_n - hitchLift, loadRear, front - truckNormal * truck.steering_fraction,
      rear, truck.rear_rating_n - rear, driveLimit - longitudinal, brakeLimit + longitudinal,
      rear * longitudinalFraction - longitudinal, truckNormal * longitudinalFraction + longitudinal,
      ...(suspension ? [truckNormal - 2 * truckRollLever * lateralFraction * G / suspension.truck_track_m,
        loadRear - 2 * loadRollLever * lateralFraction * G / suspension.load_track_m] : [])];
  }
  const cruiseMargins = margins(0);
  requireValid(loadRolling <= longitudinalFraction && cruiseMargins.every(margin => margin > 0),
    "Wheel-lift tow has insufficient axle capacity at cruise");
  // At the conservative cornering speed these margins are affine in longitudinal acceleration.
  function marginLimit(origin, end) {
    requireValid(origin.every(value => value > 0), "Wheel-lift tow has insufficient suspended axle capacity");
    return Math.min(...origin.map((margin, index) => end[index] < margin ? margin / (margin - end[index]) : Infinity));
  }
  let accel = marginLimit(cruiseMargins, margins(1)), decel = marginLimit(cruiseMargins, margins(-1));
  const frontAt = (acceleration, moving) => loadsAt(acceleration, moving).front;
  if (suspension) {
    // The critically damped front-load response stays between past equilibrium values.
    // Check those bounds against both current traction demands and the stationary support after braking.
    const cruiseFront = frontAt(0, true), stillFront = frontAt(0, false);
    const targets = [[cruiseFront, frontAt(accel, true)], [cruiseFront, frontAt(-decel, true)], [stillFront, stillFront]];
    let scale = 1;
    for (const [initialFront, targetFront] of targets) {
      for (const demand of [accel, -decel]) {
        scale = Math.min(scale, marginLimit(margins(0, initialFront), margins(demand, targetFront)));
      }
      scale = Math.min(scale, marginLimit(margins(0, initialFront, false), margins(0, targetFront, false)));
    }
    accel *= scale;
    decel *= scale;
  }
  requireValid(positive(accel) && positive(decel), "Wheel-lift tow cannot accelerate and brake within axle limits");
  return { maxSpeed, accel, decel, traction: grip * loadsAt(0, true).rear,
    ...(suspension && { suspension, suspensionGeometry: { frontAt, wheelbase: truck.wheelbase_m, truckRollLever, loadRollLever } }),
    forcesAt(acceleration, moving, dynamic) {
      const { hitchLift, hitchPull, loadRear, loadDrag, truckNormal, front: instantFront, rolling, longitudinal } = loadsAt(acceleration, moving);
      const front = dynamic?.front ?? instantFront;
      const rear = truckNormal - front;
      const frontForce = Math.min(0, longitudinal) * front / truckNormal;
      const wheel_loads = dynamic ? {
        truck_front_left_n: front / 2 - dynamic.truckMoment / suspension.truck_track_m * (front / truckNormal),
        truck_front_right_n: front / 2 + dynamic.truckMoment / suspension.truck_track_m * (front / truckNormal),
        truck_rear_left_n: rear / 2 - dynamic.truckMoment / suspension.truck_track_m * (rear / truckNormal),
        truck_rear_right_n: rear / 2 + dynamic.truckMoment / suspension.truck_track_m * (rear / truckNormal),
        load_rear_left_n: loadRear / 2 - dynamic.loadMoment / suspension.load_track_m,
        load_rear_right_n: loadRear / 2 + dynamic.loadMoment / suspension.load_track_m,
      } : undefined;
      return { drive_force_n: Math.max(0, longitudinal), brake_force_n: Math.max(0, -longitudinal), rolling_force_n: rolling,
        axles: { hitch_vertical_n: hitchLift, hitch_longitudinal_n: hitchPull,
          truck_front_n: front, truck_rear_n: rear, load_rear_n: loadRear,
          truck_front_longitudinal_n: frontForce, truck_rear_longitudinal_n: longitudinal - frontForce,
          load_rear_longitudinal_n: -loadDrag,
          ...(dynamic && { wheel_loads, truck_pitch_rad: dynamic.truck_pitch_rad,
            truck_roll_rad: dynamic.truck_roll_rad, load_roll_rad: dynamic.load_roll_rad }) } };
    } };
}
