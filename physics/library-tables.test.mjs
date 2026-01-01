// Guards for sub-project 2: the physics tables built from the library's legacy snapshot must equal the tables these files
// held before (pinned literals, as in library/legacy.test.mjs), and keep today's behaviour.
import assert from "node:assert/strict";
import test from "node:test";
import { applyImpactDamage, emptyDamage, STIFFNESS } from "./damage.js";
import { PhysicsWorld } from "./world.js";
import { TrafficPhysics } from "./traffic.js";
import { CONDITIONS, hydroplaningSpeed, ROAD_CLASS_FACTOR, SURFACE_STATES, tyreFriction, waterFilmDepth } from "./weather.js";
import { DEFAULT_HEIGHT } from "../studio/js/render/models.js";
import { legacyTable } from "../library/engine-tables.js";
import { buildStiffness } from "./library-presets.js";
import { physicsType, VEHICLE_PRESETS, vehicleSpec } from "./vehicle.js";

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

// The engine presets now carry sourced values (physics/library-presets.test.mjs); the snapshot they start from must still
// be the pre-migration table.
test("the physics_vehicle snapshot equals the pre-migration table, key order included", () => {
  assert.deepEqual(legacyTable("physics_vehicle"), PRE_MIGRATION_PHYSICS_VEHICLE);
  assert.deepEqual(Object.keys(VEHICLE_PRESETS), Object.keys(PRE_MIGRATION_PHYSICS_VEHICLE));
});

// The engine table now carries sourced crush coefficients (physics/library-presets.test.mjs); the snapshot it starts from
// must still be the pre-migration table.
test("the physics_damage snapshot equals the pre-migration table; STIFFNESS is built from it and bicycles share the motorcycle object", () => {
  assert.deepEqual(legacyTable("physics_damage"), PRE_MIGRATION_STIFFNESS);
  assert.deepEqual(Object.keys(STIFFNESS), Object.keys(PRE_MIGRATION_STIFFNESS));
  assert.deepEqual(STIFFNESS, buildStiffness());
  assert.equal(STIFFNESS.bicycle, STIFFNESS.motorcycle);
});

test("R7: heavy and articulated vehicles run on the truck preset, scaled by their own mass", () => {
  assert.equal(physicsType("car"), "car");
  assert.equal(physicsType("heavy_vehicle"), "truck");
  assert.equal(physicsType("articulated_vehicle"), "truck");
  const truck = VEHICLE_PRESETS.truck;
  assert.equal(vehicleSpec("heavy_vehicle", { mass: 12000 }).corneringFront, truck.corneringFront * (12000 / truck.mass), "preset × mass scale, as vehicleSpec computes it");
  assert.equal(vehicleSpec("articulated_vehicle").power, truck.power);
  assert.notEqual(vehicleSpec("articulated_vehicle").power, VEHICLE_PRESETS.car.power);
  assert.equal(vehicleSpec("articulated_vehicle").type, "articulated_vehicle", "the caller's type is kept");
});

test("axles lie within the body for every preset at any caller length from 4 to 18 m", () => {
  for (const type of [...Object.keys(VEHICLE_PRESETS), "heavy_vehicle", "articulated_vehicle"]) {
    for (let length = 4; length <= 18; length += 0.25) {
      const spec = vehicleSpec(type, { length });
      assert.ok(Math.abs(spec.a) <= length / 2 && Math.abs(spec.b) <= length / 2,
        `${type} at ${length} m: a ${spec.a.toFixed(3)}, b ${spec.b.toFixed(3)}, half length ${length / 2}`);
    }
  }
  // The review's case: a 6 m heavy vehicle on the 11.105 m truck preset kept the 6.43 m wheelbase (front axle 0.54 m
  // ahead of the bumper). A shortened body keeps the preset's axle positions as fractions of its length.
  const truck = VEHICLE_PRESETS.truck, short = vehicleSpec("heavy_vehicle", { length: 6, width: 2.35, mass: 6000 });
  assert.equal(short.wheelbase, truck.wheelbase * 6 / truck.length);
  assert.equal(short.front, truck.front, "the front/rear axle split is the preset's");
  assert.equal(vehicleSpec("truck", { length: 6, wheelbase: 4 }).wheelbase, 4, "an explicit wheelbase wins");
  assert.equal(vehicleSpec("truck").wheelbase, truck.wheelbase, "the preset's own length keeps its wheelbase");
});

test("R7: a heavy vehicle takes the truck crush coefficients", () => {
  const body = type => ({ type, x: 0, y: 0, yaw: 0, length: 10, width: 2.5, invMass: 1 / 12000 });
  const hit = { point: [5, 0], width: 1.2, dissipated: 200000, impulse: 50000 };
  const crash = type => applyImpactDamage({ body: body(type), damage: emptyDamage() }, { body: body("car"), damage: emptyDamage() }, hit);
  assert.deepEqual(crash("heavy_vehicle"), crash("truck"));
  assert.notDeepEqual(crash("heavy_vehicle"), crash("car"));
});

test("R7: an articulated vehicle in the physics world gets a crush structure", () => {
  const world = new PhysicsWorld();
  world.add("semi", { type: "articulated_vehicle", x: 0, y: 0, yaw: 0, length: 16.5, width: 2.55, height: 3.9, mass: 22000 });
  assert.ok(world.bodies.get("semi").structure);
});

test("a sliding van without a mass gets the traffic bridge's default 2300 kg", () => {
  const physics = new TrafficPhysics();
  const agent = { id: "v", type: "van", x: 0, y: 0, z: 0, yaw: 0, vx: 5, vy: 0, length: 5.2, width: 1.95, height: 2.1 };
  physics.slide(agent, 0.05);
  assert.equal(physics.bodies.get("v").spec.mass, 2300);
});

const PRE_MIGRATION_CONDITIONS = {
  clear: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 20000, cloud_cover: 0.1 },
  cloudy: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 15000, cloud_cover: 0.8 },
  rain: { rain_mm_h: 6, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.95 },
  heavy_rain: { rain_mm_h: 40, snow_mm_h: 0, visibility_m: 3000, cloud_cover: 1 },
  fog: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 120, cloud_cover: 1 },
  snow: { rain_mm_h: 0, snow_mm_h: 3, visibility_m: 6000, cloud_cover: 1, temperature_c: -2 },
  ice: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.6, temperature_c: -4, ice: true },
};
const PRE_MIGRATION_DEFAULT_HEIGHT = {
  car: 1.5, motorcycle: 1.6, bicycle: 1.6, pedestrian: 1.7, heavy_vehicle: 3.3, bus: 3.2,
  articulated_vehicle: 3.9, obstacle: 1.0, wheel_object: 0.7, debris: 0.4,
};

test("the weather surface states, road-class factors and condition presets equal the pre-migration tables", () => {
  assert.deepEqual(SURFACE_STATES, ["dry", "damp", "wet", "flooded", "snow", "slush", "ice", "wet_ice"]);
  assert.deepEqual(ROAD_CLASS_FACTOR, { bridge: 0.96, mountain: 0.94, rural: 0.97, tunnel: 1, ramp: 0.97 });
  assert(Object.isFrozen(ROAD_CLASS_FACTOR));
  assert.deepEqual(CONDITIONS, PRE_MIGRATION_CONDITIONS);
  assert.deepEqual(Object.keys(CONDITIONS), Object.keys(PRE_MIGRATION_CONDITIONS));
});

test("friction, hydroplaning and water film give the values captured before the migration", () => {
  // Captured at commit cb41933 (before physics/weather.js read the snapshot).
  assert.deepEqual(tyreFriction("wet", 20, { waterFilmMm: 1 }), { peak: 0.6824159999999999, slide: 0.530768 });
  assert.deepEqual(tyreFriction("ice", 5, { roadClass: "mountain" }), { peak: 0.1316, slide: 0.0846 });
  assert.equal(hydroplaningSpeed(1), 107.17130627592859);
  assert.equal(waterFilmDepth(10), 0.7760310287626817);
});

test("render default heights equal the pre-migration table", () => {
  assert.deepEqual(DEFAULT_HEIGHT, PRE_MIGRATION_DEFAULT_HEIGHT);
  assert.deepEqual(Object.keys(DEFAULT_HEIGHT), Object.keys(PRE_MIGRATION_DEFAULT_HEIGHT));
});
