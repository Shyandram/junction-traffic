import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "./native-core.js";
import { depositCrush } from "./structure.js";
import { VehicleBody } from "./vehicle.js";
import { PhysicsWorld } from "./world.js";

test("rigid stepping sees direct edits, pair materials and body removal", () => {
  const world = new PhysicsWorld({ tyres: false, damage: false, friction: 0, substep: 0.01 });
  const moving = world.add("car", { x: 0, y: 0, length: 4, width: 2 });
  world.add("wall", { x: 4, y: 0, length: 2, width: 10, static: true });

  world.step(0.01);
  moving.x = 0.5;
  moving.vx = 10;
  world.materialOverrides = [{ agent_ids: ["wall", "car"], restitution: 1 }];
  const result = world.step(0.06);
  assert.equal(result.events.length, 1);
  assert.equal(moving.vx, -10);
  assert.ok(Math.abs(moving.x - 0.9) < 1e-12);

  world.remove("wall");
  moving.vx = 10;
  assert.equal(world.step(0.1).events.length, 0);
  assert.ok(Math.abs(moving.x - 1.9) < 1e-12);
});

test("native substeps use one environment sample per body per step", { skip: !nativeCore?.createPhysicsWorld }, () => {
  let samples = 0;
  const world = new PhysicsWorld({ substep: 0.01, environment: () => {
    samples += 1;
    return { mu: { peak: 0.6, slide: 0.4 } };
  } });
  world.add("car", { x: 0, y: 0, vx: 10 });
  world.step(0.05);
  assert.equal(samples, 1);
  world.step(0.03);
  assert.equal(samples, 2);
});

test("native stepping rejects nonfinite time before advancing", { skip: !nativeCore?.stepPhysicsWorld }, () => {
  const world = new PhysicsWorld();
  const moving = world.add("car", { speed: 5 });
  assert.throws(() => world.step(NaN), /finite/);
  assert.equal(world.time, 0);
  assert.equal(moving.x, 0);
  assert.throws(() => new VehicleBody("car").step(Infinity), /finite/);
});

test("a world impact retains a prior subthreshold structural deposit", () => {
  function crash(preload) {
    const world = new PhysicsWorld({ tyres: false });
    const car = world.add("car", { speed: 5 });
    world.add("wall", { static: true, x: 5, y: 0, length: 1, width: 10 });
    const face = car.structure.faces.front;
    const station = face.coords[Math.floor(face.coords.length / 2)];
    if (preload) {
      assert.equal(depositCrush(car.structure, "front", 0, 0, 1, 1), 0);
      assert.equal(car.structure.version, 0);
    }
    const prior = face.energy[face.coords.indexOf(station)];
    if (preload) assert.ok(prior > 0);
    world.step(0.1);
    assert.equal(world.step(0.6).events.length, 1);
    return { prior, energy: face.energy[face.coords.indexOf(station)] };
  }
  const preloaded = crash(true), fresh = crash(false);
  assert.ok(Math.abs(preloaded.energy - fresh.energy - preloaded.prior) < 1e-10,
    JSON.stringify({ preloaded, fresh }));
});

test("a native pedestrian impact keeps its ragdoll when the body registry changes", { skip: !nativeCore?.readPhysicsRagdolls }, () => {
  const world = new PhysicsWorld({ tyres: false, damage: false, accounting: true });
  const car = world.add("car", { type: "car", x: 0, y: 0, vx: 15 });
  world.add("person", { type: "pedestrian", x: car.length / 2 + 0.65, y: 0, yaw: Math.PI / 2 });
  world.step(0.1);
  const person = () => world.observation().find(row => row.id === "person");
  assert.equal(person().segments?.length, 4);
  const x = person().position_m[0];
  world.add("post", { static: true, x: 100, y: 0, length: 1, width: 1 });
  const { accounting } = world.step(0.02);
  assert.ok(person().position_m[0] >= x && person().position_m[0] - x < 0.8);
  assert.ok(accounting.exchanges.pedestrian_motion);
  world.setPose("person", { x: 10, y: 5, vx: 0, vy: 0 });
  world.step(0.02);
  assert.equal(person().segments, undefined);
  assert.equal(person().position_m[1], 5);
});

test("a native motorcycle rider flies, lands and comes to rest", { skip: !nativeCore?.readPhysicsRiders }, () => {
  const world = new PhysicsWorld({ tyres: false, damage: false });
  const bike = world.add("bike", { type: "motorcycle", x: 0, y: 0, vx: 12 });
  world.add("wall", { static: true, x: bike.length / 2 + 1, y: 0, length: 1, width: 2 });
  const phases = new Set();
  for (let i = 0; i < 250; i++) {
    world.step(0.02);
    const [rider] = world.riders();
    if (!rider) continue;
    assert.equal(rider.source_vehicle_id, "bike");
    assert.ok(rider.position_m.every(Number.isFinite));
    phases.add(rider.phase);
    if (rider.physics_state === "settled") break;
  }
  assert.deepEqual([...phases], ["airborne", "sliding", "rest"]);
  world.remove("bike");
  assert.deepEqual(world.riders(), []);
});
