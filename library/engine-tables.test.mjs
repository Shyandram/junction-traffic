import assert from "node:assert/strict";
import test from "node:test";
import { legacyTable } from "./engine-tables.js";

test("legacyTable keeps the snapshot's key order", () => {
  assert.deepEqual(Object.keys(legacyTable("corridor")), ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]);
});

test("legacyTable returns a fresh deep copy each call", () => {
  const first = legacyTable("physics_damage");
  first.car.front[0] = -1;
  first.car.extra = 1;
  const second = legacyTable("physics_damage");
  assert.equal(second.car.front[0], 42000);
  assert.equal(second.car.extra, undefined);
});

test("legacyTable rejects an unknown engine", () => {
  assert.throws(() => legacyTable("nope"), /Unknown legacy table: nope/);
});

test("the physics traffic bridge's DEFAULT_MASS is snapshotted", () => {
  assert.equal(legacyTable("physics_traffic_mass").truck.mass, 9000);
});
