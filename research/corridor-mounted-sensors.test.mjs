import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { ReplayWorld } from "./replay.mjs";

test("mounted transforms follow the graded road at rest and recompute exactly from recorded states", async t => {
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "graded-sensor", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 180, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      { id: "ramp", centerline_m: [[0, 0, 0], [15, 0, 3]], successors: ["bridge"], allowed_types: ["car"] },
      { id: "bridge", centerline_m: [[15, 0, 3], [60, 0, 3]], successors: [], allowed_types: ["car"], road_class: "bridge" },
    ], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [{ id: "ego", tick: 2, type: "car", start_lane_id: "ramp", end_lane_id: "bridge", desired_mps: 5 }],
    weather: { ambient: [
      { tick: 0, until_tick: 5, condition: "clear" },
      { tick: 5, until_tick: 181, condition: "fog", visibility_m: 12 },
    ], volumes: [{ id: "cover", min_m: [15, -2, 2], max_m: [60, 2, 6], tick: 0, until_tick: 181, shelter_from_ambient: true }] },
    range_sensors: { sensors: [{
      id: "roof", type: "lidar", mount: { agent_id: "ego", position_m: [0, 0, 1] },
      period_ticks: 1, range_m: 20, azimuths_rad: [0],
    }] },
  };
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  assert.equal(initial.range_measurements[0].status, "mount_unavailable");
  const frames = [{ tick: 0, agents: initial.agents, events: [] }];
  const expectedMeasurements = [initial.range_measurements];
  const expectedWeather = [initial.weather];
  let rampSeen = false;
  let levelSeen = false;
  let step;
  do {
    step = world.step();
    const { agents, tick, time_ns, range_measurements: [scan] } = step.observation;
    frames.push({ tick, agents, events: step.events.filter(event => ["spawn", "despawn"].includes(event.type)) });
    expectedMeasurements.push(step.observation.range_measurements);
    expectedWeather.push(step.observation.weather);
    assert.equal(scan.tick, tick);
    assert.equal(scan.time_ns, time_ns);
    const host = agents[0];
    if (!host) {
      assert.equal(scan.status, "mount_unavailable");
      continue;
    }
    if (!rampSeen) {
      assert.equal(host.lane_id, "ramp");
      assert.equal(Math.hypot(...host.velocity_mps), 0);
      assert(Math.abs(host.pitch_rad - Math.atan(0.2)) < 1e-12);
      assert(Math.abs(scan.pose.basis_enu[0][2] - Math.sin(host.pitch_rad)) < 1e-12);
      rampSeen = true;
    }
    const reconstructed = scan.pose.basis_enu[2].map((component, axis) => component + host.position_m[axis]);
    assert.deepEqual(scan.pose.position_m, reconstructed);
    if (host.lane_id === "bridge") {
      assert.equal(host.pitch_rad, 0);
      assert.deepEqual(scan.pose.basis_enu, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
      levelSeen = true;
    }
  } while (!step.done);
  assert(rampSeen && levelSeen);
  const replay = new ReplayWorld();
  t.after(() => replay.close());
  const replayInitial = await replay.reset({ ...scenario, signalIntervals: [], async *frames() { yield* frames; } });
  assert.deepEqual(replayInitial.range_measurements, expectedMeasurements[0]);
  assert.deepEqual(replayInitial.weather, expectedWeather[0]);
  assert.equal(expectedWeather[4].ambient.condition, "clear");
  assert.equal(expectedWeather[5].ambient.condition, "fog");
  let replayed;
  do {
    replayed = await replay.step();
    const { tick, range_measurements } = replayed.observation;
    assert.deepEqual(range_measurements, expectedMeasurements[tick]);
    assert.deepEqual(replayed.observation.weather, expectedWeather[tick]);
  } while (!replayed.done);
});
