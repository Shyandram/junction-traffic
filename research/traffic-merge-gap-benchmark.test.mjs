import assert from "node:assert/strict";
import test from "node:test";

import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { canOpenGapDuringYield, reachesSlowerLeaderBeforeConvergence } from "./traffic-merge-gap-benchmark.mjs";

const actor = (x, speed, lane_id) => ({ position_m: [x, 0, 0], velocity_mps: [speed, 0, 0],
  ...corridorVehicleFootprint("car"), lane_id });

test("a yield request can be suppressed when it places the ramp vehicle immediately behind a slow mainline leader", () => {
  const ramp = actor(115, 10, "aux");
  assert.equal(reachesSlowerLeaderBeforeConvergence(ramp, actor(145, 6, "main")), true);
  assert.equal(reachesSlowerLeaderBeforeConvergence(ramp, actor(145, 10, "main")), false);
  assert.equal(reachesSlowerLeaderBeforeConvergence(ramp, actor(145, 6, "out")), false);
  assert.equal(reachesSlowerLeaderBeforeConvergence(ramp, actor(95, 6, "main")), false);
  assert.equal(reachesSlowerLeaderBeforeConvergence(ramp, actor(230, 9, "main")), false);
});

test("the forecast distinguishes enough rear yielding from an adjustment that cannot reach the required gap", () => {
  const ramp = actor(112.75, 10, "aux");
  assert.equal(canOpenGapDuringYield(ramp, actor(100.25, 10, "main"), 3, 8.2), true);
  assert.equal(canOpenGapDuringYield(ramp, actor(92.25, 13, "main"), 3, 8.2), false);
  assert.equal(canOpenGapDuringYield(ramp, actor(100.25, 10, "main"), 0.2, 8.2), false);
});
