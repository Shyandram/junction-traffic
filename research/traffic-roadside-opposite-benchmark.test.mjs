import assert from "node:assert/strict";
import test from "node:test";

import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { createOppositeMonitor } from "./traffic-roadside-opposite-benchmark.mjs";

test("whole-body return requires the rear edge to clear both the marking and the stopped car", () => {
  const monitor = createOppositeMonitor(47.25);
  const pose = (x, y) => ({ id: "ego", type: "car", valid: true, lane_id: "home",
    position_m: [x, y, 0], yaw_rad: 0, velocity_mps: [6, 0, 0], ...corridorVehicleFootprint("car") });
  monitor.step([pose(0, 0)], 0);
  monitor.step([pose(10, 1.35)], 1);
  monitor.step([pose(46, 3.5)], 7);
  monitor.step([pose(48, 0.5)], 7.5);
  assert.equal(monitor.result().crossed_s, 1);
  assert.equal(monitor.result().returned_s, undefined);
  monitor.step([pose(50, 0)], 8);
  assert.equal(monitor.result().returned_s, 8);
});
