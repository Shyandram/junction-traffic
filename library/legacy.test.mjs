// The legacy snapshot is the migration baseline: each table an engine still holds itself must equal that engine, read
// through its own exports. The sandbox reads the snapshot instead, so it is guarded by a pinned literal table below.
// Anything an engine does not export is listed in UNCOVERED and printed, so a reader sees what
// the proof does not cover.
import assert from "node:assert/strict";
import test from "node:test";

import { STIFFNESS } from "../physics/damage.js";
import { buildPhysicsPresets, buildStiffness } from "../physics/library-presets.js";
import { VEHICLE_PRESETS, vehicleSpec } from "../physics/vehicle.js";
import { CONDITIONS, hydroplaningSpeed, tyreFriction, waterFilmDepth } from "../physics/weather.js";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleProfile, corridorVehicleSpacing } from "../research/corridor-world.mjs";
import { VEHICLE } from "../studio/sandbox/profiles.js";
import { DEFAULT_HEIGHT } from "../studio/js/render/models.js";
import { CLASSES } from "./data/classes.js";
import { LEGACY } from "./data/legacy.js";
import { legacyTable } from "./engine-tables.js";
import { DATA } from "./index.js";
import { validateLibrary } from "./schema.js";

// Values the snapshot holds (or the library uses) that no export of the engine can reach, so no test here proves them.
const UNCOVERED = [
  "physics weather: the clamps in tyreFriction (peak >= 0.03, slide >= 0.02) hide any SURFACE_MU value below them (none today)",
  "sandbox pedestrian walk speed 1.1 + 0.5U m/s: a literal in studio/sandbox/engine.js spawnPedestrians, no export",
  "sandbox separated rider 0.5 x 0.5 footprint, and 1.7 m / 75 kg in class mode: literals in studio/sandbox/engine.js, equal to VEHICLE.pedestrian today but not proven (variant mode reads the rider variant)",
  "physics/ragdoll.js default stature 1.75 m and mass 75 kg, and FRONT_PROFILES bumper, bonnet and windscreen heights: not part of any snapshot table",
  "physics/world.js static object default height 2 m: a literal in add(), no export",
];

const types = engine => LEGACY[engine].types;
const valuesOf = engine => Object.fromEntries(Object.entries(types(engine)).map(([type, row]) => [type, row.values]));

test.after(() => {
  console.log(`UNCOVERED (${UNCOVERED.length}):\n${UNCOVERED.map(line => `  - ${line}`).join("\n")}`);
});

// studio/sandbox/profiles.js builds VEHICLE from this snapshot, so comparing the two would compare the table with itself.
// The pre-branch VEHICLE (commit 9cb7ee3) is pinned here as literals: an edit to the snapshot's sandbox values, which
// would silently change the engine and the reproduction of old records, fails here. G27 1b Task 4 (D14) renamed two keys
// only, with the values unchanged: sandbox b -> comfort_decel_mps2 and corridor braking -> max_decel_mps2.
const PRE_BRANCH_SANDBOX_VEHICLE = {
  car: { length: 4.5, width: 1.85, height: 1.5, mass: 1400, v0: 13.9, a: 1.8, comfort_decel_mps2: 2.4, T: 1.3, s0: 2.2, clearance: 0.5, maxLaneOffset: 0.55 },
  motorcycle: { length: 1.95, width: 0.75, height: 1.6, mass: 260, v0: 13.0, a: 2.6, comfort_decel_mps2: 3.2, T: 0.9, s0: 1.2, clearance: 0.35 },
  heavy_vehicle: { length: 10.5, width: 2.5, height: 3.3, mass: 12000, v0: 11.0, a: 0.9, comfort_decel_mps2: 1.9, T: 1.8, s0: 3.0, clearance: 0.6, maxLaneOffset: 0.35 },
  articulated_vehicle: { length: 16.5, width: 2.55, height: 3.9, mass: 22000, v0: 10.5, a: 0.7, comfort_decel_mps2: 1.7, T: 2.0, s0: 3.5, clearance: 0.6, maxLaneOffset: 0.30 },
  pedestrian: { length: 0.5, width: 0.5, height: 1.7, mass: 75 },
  obstacle: { length: 2.0, width: 1.6, height: 1.0, mass: Infinity },
};

// The other engine tables, pinned as literals copied from the engine sources before sub-project 2 (commit 429780e), in
// snapshot-row shape. Once an engine builds its table from the snapshot, these are what keep an edit to the snapshot
// from silently changing the engine.
const PRE_MIGRATION_CORRIDOR = {
  car: { length: 4.5, width: 1.85, acceleration: 2.4, max_decel_mps2: 4, gap: 1.7 },
  motorcycle: { length: 1.9, width: 0.7, acceleration: 3, max_decel_mps2: 3.5, gap: 0.7 },
  bicycle: { length: 1.8, width: 0.65, height: 1.7, acceleration: 1.0, max_decel_mps2: 3.1, gap: 0.8 },
  bus: { length: 12, width: 2.5, height: 3.2, acceleration: 1.2, max_decel_mps2: 3.5, gap: 2.5, longVehicle: true },
  heavy_vehicle: { length: 10, width: 2.5, height: 3.3, acceleration: 1.3, max_decel_mps2: 4, gap: 2.5, longVehicle: true },
  articulated_vehicle: { length: 16.5, width: 2.55, height: 3.6, acceleration: 1, max_decel_mps2: 4, gap: 3, longVehicle: true },
};
const PRE_MIGRATION_PHYSICS_VEHICLE = {
  car: { mass: 1500, length: 4.5, width: 1.85, height: 1.5, wheelbase: 2.7, front: 0.58, cgHeight: 0.55, track: 1.58, corneringFront: 95000, corneringRear: 105000, maxSteer: 0.6, steerRate: 0.9, power: 110000, driveFront: true, brakeFront: 0.68, cda: 0.68, rolling: 0.012, rollStiffness: 95000, rollDamping: 9000, pitchStiffness: 140000, pitchDamping: 11000 },
  motorcycle: { mass: 230, length: 2.1, width: 0.8, height: 1.4, wheelbase: 1.4, front: 0.48, cgHeight: 0.62, track: 0.1, corneringFront: 14000, corneringRear: 16000, maxSteer: 0.5, steerRate: 1.4, power: 18000, driveFront: false, brakeFront: 0.7, cda: 0.55, rolling: 0.016, rollStiffness: 0, rollDamping: 0, pitchStiffness: 22000, pitchDamping: 1800, lean: true },
  bus: { mass: 12500, length: 12, width: 2.5, height: 3.2, wheelbase: 6.1, front: 0.38, cgHeight: 1.2, track: 2.1, corneringFront: 260000, corneringRear: 420000, maxSteer: 0.62, steerRate: 0.6, power: 220000, driveFront: false, brakeFront: 0.55, cda: 6.2, rolling: 0.008, rollStiffness: 1600000, rollDamping: 120000, pitchStiffness: 3200000, pitchDamping: 220000 },
  truck: { mass: 9000, length: 8.5, width: 2.45, height: 3.4, wheelbase: 5, front: 0.45, cgHeight: 1.3, track: 2, corneringFront: 200000, corneringRear: 320000, maxSteer: 0.6, steerRate: 0.6, power: 180000, driveFront: false, brakeFront: 0.55, cda: 6.8, rolling: 0.008, rollStiffness: 1100000, rollDamping: 90000, pitchStiffness: 2400000, pitchDamping: 160000 },
  van: { mass: 2300, length: 5.2, width: 1.95, height: 2.1, wheelbase: 3.2, front: 0.55, cgHeight: 0.75, track: 1.68, corneringFront: 120000, corneringRear: 135000, maxSteer: 0.6, steerRate: 0.8, power: 105000, driveFront: true, brakeFront: 0.65, cda: 1.3, rolling: 0.011, rollStiffness: 140000, rollDamping: 12000, pitchStiffness: 210000, pitchDamping: 15000 },
  bicycle: { mass: 95, length: 1.8, width: 0.6, height: 1.7, wheelbase: 1.4, front: 0.48, cgHeight: 0.62, track: 0.1, corneringFront: 4000, corneringRear: 4500, maxSteer: 0.5, steerRate: 1.4, power: 350, driveFront: false, brakeFront: 0.7, cda: 0.5, rolling: 0.016, rollStiffness: 0, rollDamping: 0, pitchStiffness: 22000, pitchDamping: 1800, lean: true },
};
const PRE_MIGRATION_STIFFNESS = {
  car: { front: [42000, 950000, 0.9], rear: [32000, 600000, 0.8], left: [15000, 380000, 0.45], right: [15000, 380000, 0.45] },
  van: { front: [52000, 1100000, 0.9], rear: [36000, 700000, 0.8], left: [18000, 420000, 0.45], right: [18000, 420000, 0.45] },
  bus: { front: [90000, 2600000, 0.8], rear: [70000, 1800000, 0.7], left: [40000, 1100000, 0.4], right: [40000, 1100000, 0.4] },
  truck: { front: [85000, 2400000, 0.8], rear: [90000, 3000000, 0.5], left: [38000, 1000000, 0.4], right: [38000, 1000000, 0.4] },
  motorcycle: { front: [9000, 160000, 0.5], rear: [7000, 120000, 0.4], left: [5000, 90000, 0.3], right: [5000, 90000, 0.3] },
  bicycle: { front: [9000, 160000, 0.5], rear: [7000, 120000, 0.4], left: [5000, 90000, 0.3], right: [5000, 90000, 0.3] },
};
const PRE_MIGRATION_SURFACE_MU = {
  dry: [1.0, 0.8], damp: [0.88, 0.72], wet: [0.72, 0.56], flooded: [0.55, 0.42], snow: [0.32, 0.26], slush: [0.38, 0.3],
  ice: [0.14, 0.09], wet_ice: [0.07, 0.05],
};
const PRE_MIGRATION_ROAD_FACTOR = { bridge: 0.96, mountain: 0.94, rural: 0.97, tunnel: 1, ramp: 0.97 };
const PRE_MIGRATION_HORNE_DEFAULTS = { tyre_pressure_kpa: 230, drainage_factor: 1 };
const PRE_MIGRATION_CONDITIONS = {
  clear: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 20000, cloud_cover: 0.1 },
  cloudy: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 15000, cloud_cover: 0.8 },
  rain: { rain_mm_h: 6, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.95 },
  heavy_rain: { rain_mm_h: 40, snow_mm_h: 0, visibility_m: 3000, cloud_cover: 1 },
  fog: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 120, cloud_cover: 1 },
  snow: { rain_mm_h: 0, snow_mm_h: 3, visibility_m: 6000, cloud_cover: 1, temperature_c: -2 },
  ice: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.6, temperature_c: -4, ice: true },
};
const PRE_MIGRATION_DEFAULT_MASS = { car: 1500, motorcycle: 230, bus: 12500, truck: 9000, van: 2300, bicycle: 95, pedestrian: 75 };
const PRE_MIGRATION_DEFAULT_HEIGHT = {
  car: 1.5, motorcycle: 1.6, bicycle: 1.6, pedestrian: 1.7, heavy_vehicle: 3.3, bus: 3.2,
  articulated_vehicle: 3.9, obstacle: 1.0, wheel_object: 0.7, debris: 0.4,
};

test("every engine table the snapshot builds equals its pinned pre-migration literal, key order included", () => {
  const ordered = (actual, expected, label) => {
    assert.deepEqual(actual, expected, label);
    assert.deepEqual(Object.keys(actual), Object.keys(expected), `${label} key order`);
  };
  ordered(legacyTable("corridor"), PRE_MIGRATION_CORRIDOR, "corridor");
  ordered(legacyTable("physics_vehicle"), PRE_MIGRATION_PHYSICS_VEHICLE, "physics_vehicle");
  ordered(legacyTable("physics_damage"), PRE_MIGRATION_STIFFNESS, "physics_damage");
  const surface = legacyTable("weather_surface");
  const prefixed = prefix => Object.fromEntries(Object.entries(surface).filter(([key]) => key.startsWith(prefix)).map(([key, row]) => [key.slice(prefix.length), row]));
  ordered(Object.fromEntries(Object.entries(prefixed("state_")).map(([key, row]) => [key, [row.peak, row.slide]])), PRE_MIGRATION_SURFACE_MU, "SURFACE_MU");
  ordered(Object.fromEntries(Object.entries(prefixed("road_")).map(([key, row]) => [key, row.factor])), PRE_MIGRATION_ROAD_FACTOR, "ROAD_FACTOR");
  assert.deepEqual(surface.defaults, PRE_MIGRATION_HORNE_DEFAULTS);
  ordered(legacyTable("weather_conditions"), PRE_MIGRATION_CONDITIONS, "CONDITIONS");
  ordered(Object.fromEntries(Object.entries(legacyTable("physics_traffic_mass")).map(([key, row]) => [key, row.mass])), PRE_MIGRATION_DEFAULT_MASS, "DEFAULT_MASS");
  ordered(Object.fromEntries(Object.entries(legacyTable("render_height")).map(([key, row]) => [key, row.height])), PRE_MIGRATION_DEFAULT_HEIGHT, "DEFAULT_HEIGHT");
});

test("sandbox VEHICLE equals the pinned pre-branch table (including the infinite obstacle mass)", () => {
  assert.deepEqual(VEHICLE, PRE_BRANCH_SANDBOX_VEHICLE);
  assert.deepEqual(valuesOf("sandbox"), PRE_BRANCH_SANDBOX_VEHICLE);
  assert.equal(VEHICLE.obstacle.mass, Infinity);
  assert.equal(types("sandbox").obstacle.values.mass, Infinity);
});

// Since sub-project 2 batch 1 the engine runs on the snapshot row plus the mapped variant's sourced values
// (physics/library-presets.js); the snapshot itself is pinned by the pre-migration literal above.
test("physics_vehicle: the engine presets are built from the snapshot and the library, flags included", () => {
  assert.deepEqual(VEHICLE_PRESETS, buildPhysicsPresets());
  for (const [type, preset] of Object.entries(VEHICLE_PRESETS)) {
    assert.equal(preset.driveFront, types("physics_vehicle")[type].values.driveFront, type);
    assert.equal(preset.lean, types("physics_vehicle")[type].values.lean, type);
  }
  assert.equal(types("physics_vehicle").motorcycle.values.lean, true);
  assert.equal(types("physics_vehicle").car.values.driveFront, true);
});

test("physics_vehicle preset-derived values the variants use match vehicleSpec on the snapshot row", () => {
  for (const [type, row] of Object.entries(types("physics_vehicle"))) {
    const spec = vehicleSpec(type, row.values);
    assert.equal(spec.a, row.values.wheelbase * (1 - row.values.front), type);
    assert.equal(spec.inertia, row.values.mass * (row.values.length ** 2 + row.values.width ** 2) / 12, type);
  }
});

// Since sub-project 2 batch 2 the crush table is the snapshot row plus the mapped variant's sourced coefficients
// (physics/library-presets.js); the snapshot itself is pinned by the pre-migration literal above.
test("physics_damage: the engine STIFFNESS is built from the snapshot and the library", () => {
  assert.deepEqual(STIFFNESS, buildStiffness());
  assert.deepEqual(Object.keys(STIFFNESS), Object.keys(valuesOf("physics_damage")));
});

test("render_height DEFAULT_HEIGHT is snapshotted verbatim (each row wraps its number as { height })", () => {
  const unwrapped = Object.fromEntries(Object.entries(valuesOf("render_height")).map(([type, values]) => [type, values.height]));
  assert.deepEqual(unwrapped, DEFAULT_HEIGHT);
  for (const row of Object.values(types("render_height"))) assert.deepEqual(Object.keys(row.values), ["height"]);
});

// Since sub-project 2 batch 3 the corridor size comes from the mapped variant where the library has it
// (research/corridor-library.test.mjs); the calibrated model parameters are still the snapshot's.
test("corridor accessors return the built size and the snapshot's model parameters for every snapshot type; an unsupported type throws", () => {
  for (const [type, row] of Object.entries(types("corridor"))) {
    const { acceleration, max_decel_mps2: braking, gap } = row.values; // D14: the engine identifier is braking
    const { length, width } = corridorVehicleProfile(type);
    assert.deepEqual(corridorVehicleFootprint(type), { length_m: length, width_m: width }, type);
    assert.deepEqual(corridorVehicleSpacing(type), { length_m: length, gap_m: gap }, type);
    assert.equal(corridorVehicleBraking(type), braking, type);
    assert.equal(corridorVehicleAcceleration(type), acceleration, type);
  }
  assert.deepEqual(Object.keys(types("corridor")).sort(), ["articulated_vehicle", "bicycle", "bus", "car", "heavy_vehicle", "motorcycle"]);
  for (const probe of ["pedestrian", "truck", "van", "obstacle"]) assert.throws(() => corridorVehicleFootprint(probe), probe);
});

test("weather_surface: surface friction and road-class factors match tyreFriction at rest", () => {
  const states = Object.entries(types("weather_surface")).filter(([key]) => key.startsWith("state_"));
  assert.equal(states.length, 8);
  for (const [key, row] of states) {
    const state = key.slice("state_".length);
    const { peak, slide } = tyreFriction(state, 0);
    assert.deepEqual(row.values, { peak, slide }, state);
  }
  // Dry peak is 1.0, so a road-class factor shows as the whole result.
  assert.equal(tyreFriction("dry", 0).peak, 1);
  const roads = Object.entries(types("weather_surface")).filter(([key]) => key.startsWith("road_"));
  assert.equal(roads.length, 5);
  for (const [key, row] of roads) assert.deepEqual(row.values, { factor: tyreFriction("dry", 0, { roadClass: key.slice("road_".length) }).peak }, key);
});

test("weather_surface: the default tyre pressure and drainage factor are the engine's own defaults", () => {
  const { tyre_pressure_kpa: pressure, drainage_factor: drainage } = types("weather_surface").defaults.values;
  for (const film of [0.8, 1.5, 4]) assert.equal(hydroplaningSpeed(film), hydroplaningSpeed(film, pressure), String(film));
  for (const rain of [2, 20, 90]) assert.equal(waterFilmDepth(rain), waterFilmDepth(rain, drainage), String(rain));
  // A different value must be distinguishable, otherwise the check above proves nothing.
  assert.notEqual(hydroplaningSpeed(1.5), hydroplaningSpeed(1.5, pressure + 10));
  assert.notEqual(waterFilmDepth(20), waterFilmDepth(20, drainage * 2));
});

test("weather_conditions CONDITIONS is snapshotted verbatim", () => {
  assert.deepEqual(valuesOf("weather_conditions"), CONDITIONS);
});

test("every legacy engine names its file, symbol and a source, and every row maps to a variant or null", () => {
  assert.deepEqual(Object.keys(LEGACY).sort(),
    ["corridor", "physics_damage", "physics_traffic_mass", "physics_vehicle", "render_height", "sandbox", "weather_conditions", "weather_surface"]);
  const ids = new Set([...DATA.variants.map(v => v.id), ...DATA.classes.map(c => c.id)]);
  for (const [engine, table] of Object.entries(LEGACY)) {
    assert.ok(table.path && table.symbol, engine);
    assert.equal(table.source, `legacy-${engine}`, engine);
    for (const [type, row] of Object.entries(table.types)) assert.ok(row.variant === null || ids.has(row.variant), `${engine}.${type}: ${row.variant}`);
  }
});

test("the brief's mapping holds, and non-library entries map to null", () => {
  const variant = (engine, type) => types(engine)[type].variant;
  assert.equal(variant("physics_vehicle", "bus"), "bus.city");
  assert.equal(variant("physics_vehicle", "truck"), "heavy_vehicle.rigid_truck");
  assert.equal(variant("physics_vehicle", "van"), "car.van");
  assert.equal(variant("physics_damage", "bus"), "bus.city");
  assert.equal(variant("physics_damage", "truck"), "heavy_vehicle.rigid_truck");
  assert.equal(variant("physics_damage", "van"), "car.van");
  for (const [engine, type] of [["sandbox", "obstacle"], ["render_height", "obstacle"], ["render_height", "debris"], ["render_height", "wheel_object"]]) {
    assert.equal(variant(engine, type), null, `${engine}.${type}`);
  }
  assert.equal(variant("weather_conditions", "clear"), "weather.clear");
});

test("the physics engines record the R7 fix: heavy_vehicle and articulated_vehicle run on the truck preset", () => {
  for (const engine of ["physics_vehicle", "physics_damage"]) {
    const note = LEGACY[engine].note;
    assert.match(note, /heavy_vehicle/, engine);
    assert.match(note, /articulated_vehicle/, engine);
    assert.match(note, /truck/, engine);
    assert.match(note, /R7/, engine);
  }
  // The claim itself, checked against the engine: the tables still have no own rows, and the lookups go to truck.
  for (const type of ["heavy_vehicle", "articulated_vehicle"]) {
    assert.equal(Object.hasOwn(VEHICLE_PRESETS, type), false, type);
    assert.equal(Object.hasOwn(STIFFNESS, type), false, type);
    assert.equal(vehicleSpec(type).wheelbase, VEHICLE_PRESETS.truck.wheelbase, type);
  }
});

test("the shipped library validates with no errors and no warnings", () => {
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
});

test("every default variant exists; each entry is legacy, unavailable, or a sourced value", () => {
  const variants = new Map(DATA.variants.map(v => [v.id, v]));
  const sources = new Set(DATA.sources.map(s => s.id));
  for (const cls of CLASSES) {
    const variant = variants.get(cls.defaultVariant);
    assert.ok(variant, cls.defaultVariant);
    assert.equal(variant.class, cls.id);
    for (const [key, entry] of Object.entries(variant.physical)) {
      assert.ok(entry.note, `${variant.id}.${key}: needs a note`);
      if (entry.status === "unavailable") assert.equal(entry.note.startsWith("待出處調查"), true, `${variant.id}.${key}`);
      else if (entry.status === "legacy") assert.ok(sources.has(entry.source) || entry.source === "repo-sandbox-engine-js", `${variant.id}.${key}: ${entry.source}`);
      // A class whose research batch has run replaces legacy values with sourced ones (the old number stays in the note).
      else if (entry.status === "assumed" && !entry.source) assert.ok(entry.note.length > 5, `${variant.id}.${key}: assumed needs its reason`);
      else assert.ok(sources.has(entry.source), `${variant.id}.${key}: ${entry.source}`);
    }
  }
  assert.ok(variants.has("car.van"));
});

test("legacy entries trace to the snapshot: the car default keeps the chosen engine's value in the note, or as the value where no source replaced it", () => {
  const car = DATA.variants.find(v => v.id === "car.sedan").physical;
  // The engine's own pre-library car: vehicleSpec on the snapshot row (the engine itself now runs on sourced values).
  const legacyCar = vehicleSpec("car", LEGACY.physics_vehicle.types.car.values);
  // Likewise the engine's pre-library car front crush row (STIFFNESS itself now carries the sourced A and B).
  const legacyCrush = LEGACY.physics_damage.types.car.values.front;
  // Replaced by the car research batch: the sourced value is in `value`, the engine's number in `note` as "legacy: <value>".
  assert.match(car.length_m.note, new RegExp(`legacy: ${LEGACY.corridor.types.car.values.length}（legacy-corridor`));
  assert.match(car.curb_mass_kg.note, new RegExp(`legacy: ${LEGACY.physics_vehicle.types.car.values.mass}（legacy-physics_vehicle`));
  assert.match(car.curb_mass_kg.note, /sandbox/);
  assert.match(car.curb_mass_kg.note, new RegExp(String(LEGACY.sandbox.types.car.values.mass)));
  // Corridor has no car height, so the next engine in the fallback order supplied it.
  assert.match(car.height_m.note, new RegExp(`legacy: ${LEGACY.sandbox.types.car.values.height}（legacy-sandbox`));
  assert.match(car.cg_from_front_axle_m.note, new RegExp(`legacy: ${legacyCar.a}（`));
  assert.match(car.inertia_yaw_kgm2.note, new RegExp(`legacy: ${legacyCar.inertia}（`));
  assert.match(car.crush_front_a_npm.note, new RegExp(`legacy: ${legacyCrush[0]}（`));
  // The engine's 1500 kg preset is more than 10% off the sourced 1275 kg, so the unscalable ones are dropped (the old
  // number stays in the note) and the mass-scaled ones are derived from it.
  assert.equal(car.crush_front_max_m.status, "unavailable");
  assert.match(car.crush_front_max_m.note, new RegExp(`legacy: ${legacyCrush[2]}（`));
  assert.equal(car.cornering_front_npr.status, "derived");
  assert.match(car.cornering_front_npr.note, new RegExp(`legacy: ${legacyCar.corneringFront}（`));
  assert.equal(car.cornering_front_npr.value, Math.round(legacyCar.corneringFront * 1275 / legacyCar.mass));
  assert.equal(car.payload_kg.status, "unavailable");
});

// The sandbox takes its driving constants from the class legacy table, not from the library's behaviour layer. A variant
// override of behaviour.sandbox would show in the 參數庫 panel and be silently ignored, so none may exist until it is wired.
test("no variant defines behaviour.sandbox (the sandbox does not read the behaviour layer yet)", () => {
  for (const variant of DATA.variants) {
    assert.equal(variant.behaviour?.sandbox, undefined, `${variant.id} must not define behaviour.sandbox`);
  }
});

test("class behaviour holds the legacy sandbox and corridor values", () => {
  const classOf = id => CLASSES.find(c => c.id === id);
  for (const id of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) {
    const block = classOf(id).behaviour.sandbox;
    for (const [key, entry] of Object.entries(block)) {
      assert.equal(entry.value, VEHICLE[id][key], `${id}.${key}`);
      assert.equal(entry.status, "legacy");
      assert.equal(entry.source, "legacy-sandbox");
    }
    assert.equal(Object.keys(block).length, ["v0", "a", "comfort_decel_mps2", "T", "s0", "clearance", "maxLaneOffset"].filter(key => VEHICLE[id][key] !== undefined).length, id);
  }
  assert.equal(classOf("motorcycle").behaviour.sandbox.maxLaneOffset, undefined);
  for (const id of ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]) {
    const { acceleration, max_decel_mps2: braking, gap } = classOf(id).behaviour.corridor; // D14: the corridor key is max_decel_mps2
    assert.equal(acceleration.value, corridorVehicleAcceleration(id), id);
    assert.equal(braking.value, corridorVehicleBraking(id), id);
    assert.equal(gap.value, corridorVehicleSpacing(id).gap_m, id);
    assert.equal(acceleration.source, "legacy-corridor");
  }
  assert.equal(classOf("bus").behaviour.sandbox, undefined);
  assert.equal(classOf("bicycle").behaviour.sandbox, undefined);
});

test("articulated vehicles do not inherit the car chassis the engines fall back to", () => {
  const articulated = DATA.variants.find(v => v.id === "articulated_vehicle.semi_trailer").physical;
  for (const key of ["wheelbase_m", "cornering_front_npr", "crush_front_a_npm", "inertia_yaw_kgm2", "hitch_from_rear_axle_m"]) {
    assert.equal(articulated[key].status, "unavailable", key);
  }
  assert.equal(articulated.length_m.value, LEGACY.corridor.types.articulated_vehicle.values.length);
  assert.equal(articulated.curb_mass_kg.value, LEGACY.sandbox.types.articulated_vehicle.values.mass);
});

test("environment defaults: surface and weather come from the weather tables, solid objects are unavailable", () => {
  const byId = id => DATA.variants.find(v => v.id === id).physical;
  const asphalt = byId("surface.dense_asphalt");
  assert.equal(asphalt.mu_peak_wet.value, tyreFriction("wet", 0).peak);
  assert.equal(asphalt.mu_slide_ice.value, tyreFriction("ice", 0).slide);
  assert.equal(asphalt.drainage_factor.value, LEGACY.weather_surface.types.defaults.values.drainage_factor);
  assert.equal(asphalt.tyre_pressure_kpa, undefined);
  assert.equal(byId("weather.clear").tyre_pressure_kpa, undefined);
  assert.equal(byId("weather.clear").drainage_factor, undefined);
  // Tyre pressure sits on every vehicle default, from the friction function's default argument.
  for (const id of ["car.sedan", "car.van", "motorcycle.scooter", "bicycle.standard", "bus.city", "heavy_vehicle.rigid_truck", "articulated_vehicle.semi_trailer"]) {
    assert.equal(byId(id).tyre_pressure_kpa.value, LEGACY.weather_surface.types.defaults.values.tyre_pressure_kpa, id);
    assert.equal(byId(id).tyre_pressure_kpa.status, "legacy", id);
  }
  const clear = byId("weather.clear");
  assert.equal(clear.visibility_m.value, CONDITIONS.clear.visibility_m);
  assert.equal(clear.rain_mm_h.value, CONDITIONS.clear.rain_mm_h);
  assert.equal(clear.cloud_cover.value, CONDITIONS.clear.cloud_cover);
  // The environment batch sourced barrier.w_beam, curb.barrier and the bollard height (library/environment.test.mjs); these defaults have nothing yet.
  for (const id of ["pole.rigid_light", "tree.medium", "wall.concrete"]) {
    for (const [key, entry] of Object.entries(byId(id))) assert.equal(entry.status, "unavailable", `${id}.${key}`);
  }
});

test("person defaults: the sourced body replaced the sandbox person, whose numbers stay in the notes", () => {
  const byId = id => DATA.variants.find(v => v.id === id).physical;
  const person = VEHICLE.pedestrian;
  const pedestrian = byId("pedestrian.adult_male");
  // Sourced values (library/two-wheelers.test.mjs checks them); each keeps the engine's old number in its note.
  assert.equal(pedestrian.body_mass_kg.status, "derived");
  assert.match(pedestrian.body_mass_kg.note, new RegExp(`legacy: ${person.mass}（legacy-sandbox`));
  assert.match(pedestrian.stature_m.note, new RegExp(`legacy: ${person.height}（legacy-sandbox`));
  assert.match(pedestrian.walk_speed_mps.note, new RegExp(`legacy: ${1.1 + 0.5 / 2}（legacy-sandbox`));
  // The engine's square footprint survives because the sourced body is within 10% of the engine person.
  assert.equal(pedestrian.length_m.value, person.length);
  assert.equal(pedestrian.length_m.status, "legacy");
  assert.ok(Math.abs(pedestrian.body_mass_kg.value - person.mass) / person.mass <= 0.1);
  assert.ok(Math.abs(pedestrian.stature_m.value - person.height) / person.height <= 0.1);
  const rider = byId("rider.adult_male");
  assert.match(rider.body_mass_kg.note, new RegExp(`legacy: ${person.mass}（legacy-sandbox`));
  assert.match(rider.stature_m.note, new RegExp(`legacy: ${person.height}（legacy-sandbox`));
});
