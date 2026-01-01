import assert from "node:assert/strict";
import test from "node:test";

import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { createMergeStaging } from "./traffic-merge-staging.mjs";

const half = corridorVehicleFootprint("car").length_m / 2; // the staging module reads the same footprint
const minBin = -220;
const maxBin = 16;
const bin_m = 0.25;
const frontHold = Array.from({ length: maxBin - minBin + 1 }, (_, i) => (i + minBin) * bin_m < -9 ? 11 : 1);
const screen = { approaches: ["main", "aux"], target: "out", clearance: 0.25, seams: [100, 100],
  firstBin: minBin, lastBin: maxBin, table: [frontHold.map(value => Math.min(value, 8)), frontHold], bin_m };
const car = (id, lane_id, front, speed) => ({
  id, lane_id, s_m: lane_id === "out" ? front - half : 100 + front - half,
  type: "car", velocity_mps: [speed, 0, 0],
});

test("forecast stages the follower when it can approach faster behind the owner", () => {
  const agents = [car("owner", "main", -1, 0), car("follower", "main", -8, 0), car("rival", "aux", -12, 2)];
  const run = forecastStage => {
    const trial = createMergeStaging(screen, 0.1, "moving-ready-bounded", { forecastStage });
    trial.actions(agents, 1);
    return trial.result(1).grants[0];
  };
  assert.equal(run(false).stage_approach, "aux");
  assert.equal(run(true).id, "owner");
  assert.equal(run(true).stage_approach, "main");
});

test("fixed waiting lines isolate early approach while preserving the same first grant", () => {
  const agents = [car("owner", "main", -1, 0), car("rival", "aux", -12, 0)];
  function run(fixedEnvelope) {
    const trial = createMergeStaging(screen, 0.1, "moving-ready-bounded", { fixedEnvelope });
    return { caps: trial.actions(agents, 1), grant: trial.result(1).grants[0].id };
  }
  const fixed = run(true), moving = run(false);
  assert.equal(fixed.grant, "owner");
  assert.equal(moving.grant, fixed.grant);
  assert(moving.caps[0].max_speed_mps > fixed.caps[0].max_speed_mps);
});

test("high-speed approaches receive braking caps above the controlled street threshold", () => {
  const agents = [car("owner", "main", -1, 0), car("rival", "aux", -65, 0)];
  const street = createMergeStaging(screen, 0.1, "moving-ready-bounded");
  const highway = createMergeStaging(screen, 0.1, "moving-ready-bounded", { cruiseSpeed: 25 });
  assert.deepEqual(street.actions(agents, 1), []);
  const [cap] = highway.actions(agents, 1);
  assert.equal(cap.agent_id, "rival");
  assert(cap.max_speed_mps > 12 && cap.max_speed_mps < 25);
});
