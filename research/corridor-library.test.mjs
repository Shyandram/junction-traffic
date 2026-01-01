// The corridor vehicle profiles start from the library's legacy snapshot, which must equal the table the corridor held
// before sub-project 2 (pinned here as a literal, as in library/legacy.test.mjs). Since batch 3 the physical size (length,
// width, height) comes from the mapped variant where the library has a finite value; acceleration, braking, gap and
// longVehicle are calibrated model parameters and stay legacy.
import assert from "node:assert/strict";
import test from "node:test";
import { LIBRARY } from "../library/index.js";
import { legacyTable } from "../library/engine-tables.js";
import { CORRIDOR_VEHICLE_TYPES, corridorVehicleFootprint, corridorVehicleProfile } from "./corridor-world.mjs";

// G27 1b Task 4 (D14): the snapshot key braking is now max_decel_mps2; the values are the pre-migration ones.
const PRE_MIGRATION_CORRIDOR = {
  car: { length: 4.5, width: 1.85, acceleration: 2.4, max_decel_mps2: 4, gap: 1.7 },
  motorcycle: { length: 1.9, width: 0.7, acceleration: 3, max_decel_mps2: 3.5, gap: 0.7 },
  bicycle: { length: 1.8, width: 0.65, height: 1.7, acceleration: 1.0, max_decel_mps2: 3.1, gap: 0.8 },
  bus: { length: 12, width: 2.5, height: 3.2, acceleration: 1.2, max_decel_mps2: 3.5, gap: 2.5, longVehicle: true },
  heavy_vehicle: { length: 10, width: 2.5, height: 3.3, acceleration: 1.3, max_decel_mps2: 4, gap: 2.5, longVehicle: true },
  articulated_vehicle: { length: 16.5, width: 2.55, height: 3.6, acceleration: 1, max_decel_mps2: 4, gap: 3, longVehicle: true },
};
// The engine's profile row: the snapshot row with max_decel_mps2 under the engine identifier `braking` (D14).
const asProfile = ({ max_decel_mps2: braking, ...rest }) => ({ ...rest, braking });
const value = (variant, field) => LIBRARY.value(LIBRARY.resolve(variant), field);

test("the corridor type set and its order are those of the pre-migration table", () => {
  assert.deepEqual(CORRIDOR_VEHICLE_TYPES, Object.keys(PRE_MIGRATION_CORRIDOR));
  assert(Object.isFrozen(CORRIDOR_VEHICLE_TYPES));
});

test("the corridor snapshot equals the pre-migration table, height and longVehicle included", () => {
  assert.deepEqual(legacyTable("corridor"), PRE_MIGRATION_CORRIDOR);
  for (const type of CORRIDOR_VEHICLE_TYPES) assert(Object.isFrozen(corridorVehicleProfile(type)), type);
});

test("the car takes the sedan's sourced size and keeps its calibrated model parameters", () => {
  const car = corridorVehicleProfile("car");
  assert.equal(car.length, value("car.sedan", "length_m"));
  assert.equal(car.width, value("car.sedan", "width_m"));
  assert.deepEqual(corridorVehicleFootprint("car"), { length_m: value("car.sedan", "length_m"), width_m: value("car.sedan", "width_m") });
  assert.equal(car.height, value("car.sedan", "height_m"), "the corridor car had no height; it now has the sedan's");
  assert.equal(car.gap, 1.7);
  assert.equal(car.acceleration, PRE_MIGRATION_CORRIDOR.car.acceleration);
  assert.equal(car.braking, PRE_MIGRATION_CORRIDOR.car.max_decel_mps2); // D14: the snapshot key is max_decel_mps2, the engine identifier stays braking
});

test("two-wheelers take only length and width: the scooter's height excludes the rider", () => {
  const motorcycle = corridorVehicleProfile("motorcycle");
  assert.equal(motorcycle.length, value("motorcycle.scooter", "length_m"));
  assert.equal(motorcycle.width, value("motorcycle.scooter", "width_m"));
  assert(Number.isFinite(value("motorcycle.scooter", "height_m")));
  assert.equal(Object.hasOwn(motorcycle, "height"), false);
  assert.deepEqual(corridorVehicleProfile("bicycle"), asProfile(PRE_MIGRATION_CORRIDOR.bicycle), "the library has no bicycle frame size");
});

test("heavy vehicles take the sourced size; the articulated vehicle keeps its legacy row", () => {
  const heavy = corridorVehicleProfile("heavy_vehicle");
  for (const [field, key] of [["length_m", "length"], ["width_m", "width"], ["height_m", "height"]]) {
    assert.equal(heavy[key], value("heavy_vehicle.rigid_truck", field), key);
    assert.equal(corridorVehicleProfile("bus")[key], value("bus.city", field), key);
  }
  assert.equal(heavy.longVehicle, true);
  assert.deepEqual(corridorVehicleProfile("articulated_vehicle"), asProfile(PRE_MIGRATION_CORRIDOR.articulated_vehicle));
});

test("every corridor profile is finite and keeps the legacy model parameters", () => {
  for (const type of CORRIDOR_VEHICLE_TYPES) {
    const profile = corridorVehicleProfile(type);
    for (const [key, item] of Object.entries(profile)) if (typeof item === "number") assert(Number.isFinite(item), `${type}.${key}`);
    for (const key of ["acceleration", "gap", "longVehicle"]) assert.equal(profile[key], PRE_MIGRATION_CORRIDOR[type][key], `${type}.${key}`);
    assert.equal(profile.braking, PRE_MIGRATION_CORRIDOR[type].max_decel_mps2, `${type}.braking`); // D14: engine identifier braking, snapshot key max_decel_mps2
  }
});

test("an unknown corridor type is rejected", () => {
  assert.throws(() => corridorVehicleProfile("van"), /Unsupported corridor vehicle type: van/);
});
