import assert from "node:assert/strict";
import test from "node:test";

import { createCrosswalkEncounterObserver } from "./crosswalk-encounter-observer.mjs";

const NS = 1e9;
const crosswalk = { path_m: [[0, 0, 0], [10, 0, 0]], width_m: 4 };

function actor(id, type, x, y, overrides = {}) {
  return { id, type, valid: true, position_m: [x, y, 0], yaw_rad: 0,
    length_m: type === "car" ? 4 : 0.6, width_m: type === "car" ? 1.8 : 0.5, ...overrides };
}

test("counts same-frame pairs independently of proximity and oriented overlap", () => {
  const observer = createCrosswalkEncounterObserver(crosswalk);
  observer.observe({ tick: 0, time_ns: 0, agents: [
    actor("p1", "pedestrian", 2, 0), actor("p2", "pedestrian", 8, 1), actor("car", "car", 1, 0),
  ] });
  observer.observe({ tick: 1, time_ns: NS, agents: [
    actor("p1", "pedestrian", 2, 0), actor("p2", "pedestrian", 11, 1),
    actor("car", "car", 5, 0), actor("bike", "motorcycle", 2, 2),
  ] });
  observer.observe({ tick: 2, time_ns: 2 * NS, agents: [
    actor("p1", "pedestrian", 0, 0), actor("car", "car", 11, 0),
  ] });
  const { exposure, pedestrians, pairs } = observer.result();
  assert.equal(exposure.frames_observed, 3);
  assert.equal(exposure.frames_with_pedestrian, 3);
  assert.equal(exposure.frames_with_vehicle, 2);
  assert.equal(exposure.shared_frames, 2);
  assert.equal(exposure.unique_pedestrians, 2);
  assert.equal(exposure.pedestrians_with_vehicle, 2);
  assert.equal(exposure.pedestrian_frames_in_region, 4);
  assert.equal(exposure.pedestrian_frames_with_vehicle, 3);
  assert.equal(exposure.distinct_pairs, 3);
  assert.equal(exposure.shared_pair_frames, 4);
  assert.equal(exposure.near_pair_frames, 2);
  assert.equal(exposure.body_overlap_pair_frames, 1);
  assert.equal(exposure.distinct_body_overlap_pairs, 1);
  assert.equal(pedestrians.find(row => row.id === "p1").frames_with_vehicle, 2);
  assert.deepEqual(pairs.find(row => row.pedestrian_id === "p1" && row.vehicle_id === "car"), {
    pedestrian_id: "p1", vehicle_id: "car", shared_frames: 2, near_frames: 1, body_comparable_frames: 2, body_overlap_frames: 1,
    min_center_distance_m: 1, first_shared_tick: 0, last_shared_tick: 1, first_near_tick: 0, first_body_overlap_tick: 0,
  });
  assert.equal(pairs.find(row => row.vehicle_id === "bike").first_near_tick, 1);
});

test("gaps, elevated centers and missing footprints do not create encounter evidence", () => {
  const observer = createCrosswalkEncounterObserver({ ...crosswalk,
    includePedestrian: agent => agent.id === "ped", includeVehicle: agent => agent.id.startsWith("car") });
  observer.observe({ tick: 2, time_ns: 2 * NS, agents: [actor("ped", "pedestrian", 3, 0)] });
  observer.observe({ tick: 5, time_ns: 5 * NS, agents: [actor("car", "car", 3, 0)] });
  observer.observe({ tick: 6, time_ns: 6 * NS, agents: [
    actor("ped", "pedestrian", 3, 0), actor("car-high", "car", 3, 0, { position_m: [3, 0, 1] }),
    actor("car-invalid", "car", 3, 0, { valid: false }), actor("ignored", "car", 3, 0),
  ] });
  observer.observe({ tick: 7, time_ns: 7 * NS, agents: [
    actor("ped", "pedestrian", 3, 0), actor("ignored-pedestrian", "pedestrian", 3, 0),
    actor("car-no-shape", "car", 3, 0, { yaw_rad: undefined }),
  ] });
  const { exposure, pairs } = observer.result();
  assert.equal(exposure.missing_ticks, 2);
  assert.equal(exposure.consecutive_observed_s, 2);
  assert.equal(exposure.unique_pedestrians, 1);
  assert.equal(exposure.shared_frames, 1);
  assert.equal(exposure.near_frames, 1);
  assert.equal(exposure.body_overlap_frames, 0);
  assert.equal(exposure.body_comparable_pair_frames, 0);
  assert.deepEqual(pairs.map(({ vehicle_id, first_shared_tick }) => [vehicle_id, first_shared_tick]), [["car-no-shape", 7]]);
});

test("rotated rectangle membership and oriented overlap work separately from a short near threshold", () => {
  const observer = createCrosswalkEncounterObserver({ path_m: [[0, 0, 0], [0, 8, 0]], width_m: 4, near_m: 0.25 });
  observer.observe({ tick: 0, time_ns: 0, agents: [
    actor("ped", "pedestrian", 0, 6.75),
    actor("parallel", "car", 0, 5, { yaw_rad: Math.PI / 2, width_m: 0.5 }),
    actor("perpendicular", "car", 0, 5, { yaw_rad: 0, width_m: 0.5 }),
    actor("outside", "car", 2.1, 5),
  ] });
  const { exposure, pairs } = observer.result();
  assert.equal(exposure.distinct_pairs, 2);
  assert.equal(exposure.distinct_near_pairs, 0);
  assert.deepEqual(pairs.filter(row => row.body_overlap_frames).map(row => row.vehicle_id), ["parallel"]);
});
