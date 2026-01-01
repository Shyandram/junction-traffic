// Sourced physics presets (sub-project 2, batch 1): each physics type starts from its legacy snapshot row and takes every
// finite library value of its mapped variant. Two-wheelers take only length, width and wheelbase (their engine mass and
// height include the rider).
import assert from "node:assert/strict";
import test from "node:test";
import { LIBRARY } from "../library/index.js";
import { legacyTable } from "../library/engine-tables.js";
import { buildPhysicsPresets, buildStiffness } from "./library-presets.js";
import { STIFFNESS } from "./damage.js";
import { VEHICLE_PRESETS } from "./vehicle.js";

const presets = buildPhysicsPresets();
const value = (variant, field) => LIBRARY.value(LIBRARY.resolve(variant), field);
const legacy = legacyTable("physics_vehicle");

test("car takes the sedan's sourced values and keeps legacy ones the library lacks", () => {
  assert.equal(presets.car.mass, value("car.sedan", "curb_mass_kg"));
  assert.equal(presets.car.mass, 1275);
  assert.equal(presets.car.length, value("car.sedan", "length_m"));
  assert.equal(presets.car.length, 4.63);
  assert(Number.isNaN(value("car.sedan", "track_m")), "the library has no sedan track width");
  assert.equal(presets.car.track, 1.58, "so the legacy value stays");
  assert.equal(presets.car.front, 1 - value("car.sedan", "cg_from_front_axle_m") / presets.car.wheelbase);
  assert.equal(presets.car.front, 1 - 1.026 / 2.7);
  assert.equal(presets.car.driveFront, true, "flags stay from legacy");
});

test("truck takes the rigid truck's wheelbase", () => {
  assert.equal(presets.truck.wheelbase, value("heavy_vehicle.rigid_truck", "wheelbase_m"));
  assert.equal(presets.truck.wheelbase, 6.43);
});

test("two-wheelers keep their rider-inclusive mass and height and take only the frame size", () => {
  assert.equal(presets.motorcycle.mass, 230);
  assert.equal(presets.motorcycle.height, legacy.motorcycle.height);
  assert.equal(presets.motorcycle.length, value("motorcycle.scooter", "length_m"));
  assert.equal(presets.motorcycle.length, 1.8);
  assert.equal(presets.motorcycle.wheelbase, value("motorcycle.scooter", "wheelbase_m"));
  assert.equal(presets.motorcycle.lean, true);
  assert.deepEqual(presets.bicycle, legacy.bicycle, "the library has no bicycle frame values");
});

test("every numeric field of every preset is finite, and the engine uses these presets", () => {
  for (const [type, preset] of Object.entries(presets)) {
    for (const [key, item] of Object.entries(preset)) if (typeof item === "number") assert(Number.isFinite(item), `${type}.${key}`);
  }
  assert.deepEqual(Object.keys(presets), Object.keys(legacy));
  assert.deepEqual(VEHICLE_PRESETS, presets);
});

// Batch 2: crush coefficients. Each zone's [A, B, max] starts from the legacy snapshot and takes the mapped variant's
// finite crush_<zone>_{a_npm,b_npm2,max_m}. Today only the sedan's front A and B have a library value (fitted to the NCAP tests, physics/crush-fit.mjs).
const stiffness = buildStiffness();
const legacyStiffness = legacyTable("physics_damage");
const crush = (variant, zone) => ["a_npm", "b_npm2", "max_m"].map(suffix => value(variant, `crush_${zone}_${suffix}`));

test("car front crush takes the sedan's sourced A and B and keeps the legacy maximum depth", () => {
  assert(Number.isNaN(value("car.sedan", "crush_front_max_m")), "the library has no sedan maximum crush depth");
  assert.deepEqual(stiffness.car.front, [value("car.sedan", "crush_front_a_npm"), value("car.sedan", "crush_front_b_npm2"), 0.9]);
  assert.deepEqual(STIFFNESS.car.front, stiffness.car.front);
});

test("zones without a sourced coefficient keep the legacy row", () => {
  assert.deepEqual(stiffness.car.rear, legacyStiffness.car.rear);
  assert.deepEqual(stiffness.car.left, legacyStiffness.car.left);
  assert.deepEqual(stiffness.van, legacyStiffness.van);
  assert.deepEqual(stiffness.truck, legacyStiffness.truck);
});

test("bicycles share the motorcycle coefficients object, and that hides no bicycle value", () => {
  assert.equal(STIFFNESS.bicycle, STIFFNESS.motorcycle);
  assert.equal(stiffness.bicycle, stiffness.motorcycle);
  // The alias is legacy behaviour. If bicycle.standard ever gets its own crush values, this fails and the alias must go.
  for (const zone of ["front", "rear", "left", "right"]) assert(crush("bicycle.standard", zone).every(Number.isNaN), zone);
});

test("every crush entry is finite, and the engine uses this table", () => {
  for (const [type, zones] of Object.entries(stiffness)) {
    for (const [zone, entry] of Object.entries(zones)) {
      assert.equal(entry.length, 3, `${type}.${zone}`);
      for (const item of entry) assert(Number.isFinite(item), `${type}.${zone}`);
    }
  }
  assert.deepEqual(Object.keys(stiffness), Object.keys(legacyStiffness));
  assert.deepEqual(STIFFNESS, stiffness);
});
