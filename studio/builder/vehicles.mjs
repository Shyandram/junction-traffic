// Vehicle dimensions the compiler needs for conflict clearance and swept-path checks. They copy the corridor profiles in
// native/core/world/profile.h (length, width, wheelbase, max steering angle of the G26 donors); vehicles.test.mjs parses that
// header and fails if this table drifts. Nothing here is calibrated; it is the same table the C++ core uses.
export const VEHICLE_TYPES = Object.freeze(["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]);
// Types a driving lane accepts when the scenario does not say (bicycles ride on the road in the core, but a user must opt in).
export const DEFAULT_LANE_TYPES = Object.freeze(["car", "motorcycle", "bus", "heavy_vehicle", "articulated_vehicle"]);

export const VEHICLES = Object.freeze({
  car: { length_m: 4.63, width_m: 1.78, wheelbase_m: 2.7, overhang_front_m: (4.63 - 2.7) / 2, max_steer_rad: 0.6 },
  motorcycle: { length_m: 1.8, width_m: 0.7, wheelbase_m: 1.25, overhang_front_m: (1.8 - 1.25) / 2, max_steer_rad: 0.5 },
  bicycle: { length_m: 1.8, width_m: 0.65, wheelbase_m: null, overhang_front_m: null, max_steer_rad: null },
  bus: { length_m: 11.98, width_m: 2.49, wheelbase_m: 6.1, overhang_front_m: 2.73, max_steer_rad: 0.62 },
  heavy_vehicle: { length_m: 11.105, width_m: 2.5, wheelbase_m: 6.43, overhang_front_m: 1.28, max_steer_rad: 0.6 },
  articulated_vehicle: { length_m: 16.5, width_m: 2.55, wheelbase_m: 6.43, overhang_front_m: 1.28, max_steer_rad: 0.6 },
});

export const MAX_VEHICLE_WIDTH_M = Math.max(...Object.values(VEHICLES).map(row => row.width_m));

// Smallest path radius (rear-axle track) the vehicle can follow with a kinematic bicycle model: wheelbase / tan(max steer).
// Bicycles have no wheelbase in the donor table, so they are not checked.
export function minTurnRadiusM(type) {
  const row = VEHICLES[type];
  return row?.wheelbase_m ? row.wheelbase_m / Math.tan(row.max_steer_rad) : null;
}

// Radius swept by the outer front corner when the rear axle follows a circle of radius `radiusM` (centre-line of the body).
export function outerSweepRadiusM(type, radiusM) {
  const row = VEHICLES[type];
  return Math.hypot(radiusM + row.width_m / 2, row.wheelbase_m + row.overhang_front_m);
}
