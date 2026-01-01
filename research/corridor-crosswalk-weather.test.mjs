import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compareRedPedestrianEntry } from "./corridor-red-pedestrian-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

test("a pedestrian starting on early red waits for the committed car and delays its follower only on the ground road", () => {
  const { cases: { compliant, "early-red": early } } = compareRedPedestrianEntry();
  assert.equal(compliant.completed, 5);
  assert.equal(early.completed, compliant.completed);
  assert.equal(early.patient_departure_s, compliant.patient_departure_s);
  assert.equal(early.bridge_car_exit_s, compliant.bridge_car_exit_s);
  assert.equal(early.ground_car_pass_s, compliant.ground_car_pass_s);
  assert(early.follower_pass_s > compliant.follower_pass_s);
  assert(early.follower_crossing_wait_s > 0);
  assert.equal(early.follower_min_approach_mps, 0);
  assert.equal(early.exposure.body_overlap_pair_frames, 0);
  assert.deepEqual(early.red_events.map(({ type, tick, signal_state }) => [type, tick, signal_state]),
    [["pedestrian_signal_violation", 201, "red"], ["pedestrian_conflict_entry", 238, "red"]]);
});

function crossingScene() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "crosswalk-weather", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, duration_ticks: 360, step_ns: 100_000_000,
      closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        { id: "west", centerline_m: [[-40, 0, 0], [-5, 0, 0]], successors: ["east"], allowed_types: ["car", "motorcycle"] },
        { id: "east", centerline_m: [[5, 0, 0], [50, 0, 0]], successors: [], allowed_types: ["car", "motorcycle"] },
      ],
      movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] }],
      stop_lines: [],
      signal_groups: [],
      crosswalks: [{
        id: "walk", path_m: [[0, -3, 0], [0, 3, 0]], conflict_movement_ids: ["through"],
        polygon_m: [[-1, -3, 0], [1, -3, 0], [1, 3, 0], [-1, 3, 0]],
      }],
    },
    arrivals: ["first", "following"].map((id, index) => ({
      id, tick: 1, type: index ? "motorcycle" : "car", start_lane_id: "west", end_lane_id: "east", desired_mps: 7,
    })),
  };
}

function run(scene) {
  const world = new CorridorWorld();
  const initial = world.reset(scene);
  const steps = [];
  do steps.push(world.step()); while (!steps.at(-1).done);
  return { initial, steps, events: steps.flatMap(step => step.events) };
}

test("a waiting pedestrian holds a declared unsignalized movement while an already committed car clears", () => {
  const scene = crossingScene();
  const baseline = run(scene);
  const firstEntry = baseline.events.find(event => event.agent_id === "first" && event.type === "movement_enter");
  scene.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: firstEntry.tick + 1, speed_mps: 1.5 }];
  const report = run(scene);
  const pick = (type, id) => report.events.find(event => event.type === type && event.agent_id === id);
  assert(pick("spawn", "walker").tick > pick("lane_enter", "first").tick);
  assert(pick("movement_enter", "following").tick > pick("despawn", "walker").tick);
  assert(report.steps.some(({ observation }) => observation.pending.pedestrian === 1));
  assert(report.steps.some(({ observation }) => observation.agents.some(agent => agent.type === "pedestrian" && agent.valid)));
  for (const { observation } of report.steps) {
    const walkers = observation.agents.filter(agent => agent.type === "pedestrian");
    if (walkers.length) assert(!observation.agents.some(agent => agent.movement_id === "through"));
  }
  assert.deepEqual(run(scene), report);
});

test("a routed pedestrian stops at the curb and then protects the crossing in the shared vehicle world", () => {
  const scene = crossingScene();
  const control = run(scene);
  const entry = (result, id) => result.events.find(event => event.type === "movement_enter" && event.agent_id === id).tick;
  const first = entry(control, "first");
  scene.map.pedestrian_network = {
    nodes: [-4.5, -3, 3, 4.5].map((y, index) => ({ id: `walk-${index}`, position_m: [0, y, 0] })),
    links: [
      { id: "before-walk", from_node_id: "walk-0", to_node_id: "walk-1" },
      { id: "crossing-link", from_node_id: "walk-1", to_node_id: "walk-2", crosswalk_id: "walk" },
      { id: "after-walk", from_node_id: "walk-2", to_node_id: "walk-3" },
    ],
  };
  scene.pedestrians = [{ id: "walker", origin_node_id: "walk-0", destination_node_id: "walk-3", tick: first - 9, speed_mps: 1.5 }];
  const report = run(scene);
  const eventTick = (type, id = "walker") => report.events.find(event => event.type === type && event.agent_id === id).tick;
  assert.equal(entry(report, "first"), first);
  assert(eventTick("pedestrian_crosswalk_enter") > eventTick("lane_enter", "first"));
  assert(entry(report, "following") > eventTick("pedestrian_crosswalk_exit"));
  assert(entry(report, "following") > entry(control, "following"));
  assert(eventTick("despawn") > eventTick("pedestrian_crosswalk_exit"));
  assert(report.steps.some(({ observation }) => observation.agents.some(actor => actor.wait_reason === "crosswalk_entry")));
  assert.equal(report.events.filter(event => event.type === "spawn" && event.agent_id === "walker").length, 1);
  assert.deepEqual(run(scene), report);
});

test("a pedestrian-only signal opens admission and a walker continues after red", () => {
  const scene = crossingScene();
  scene.arrivals = [];
  scene.map.crosswalks[0].signal_group_id = "ped";
  scene.map.signal_groups.push({ id: "ped", movement_ids: [], stop_line_ids: [] });
  scene.signalIntervals = [
    { signal_group_id: "ped", state: "red", source: "test", tick: 0, until_tick: 90 },
    { signal_group_id: "ped", state: "green", source: "test", tick: 90, until_tick: 100 },
    { signal_group_id: "ped", state: "red", source: "test", tick: 100, until_tick: 361 },
  ];
  scene.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1.5 }];
  const report = run(scene);
  assert.equal(report.events.find(event => event.type === "spawn").tick, 91);
  assert(report.events.find(event => event.type === "despawn").tick > 100);
  assert.equal(report.steps[120].observation.agents[0].id, "walker");
});

test("an occupied two-column crossing holds vehicles until the last walker leaves", () => {
  const scene = crossingScene();
  const first = run(scene).events.find(event => event.agent_id === "first" && event.type === "movement_enter");
  scene.map.crosswalks[0].pedestrian_flow = { width_m: 2, columns: 2, following_gap_m: 0.2 };
  scene.pedestrians = [
    { id: "fast", crosswalk_id: "walk", tick: first.tick + 1, speed_mps: 2, direction: 1 },
    { id: "slow", crosswalk_id: "walk", tick: first.tick + 1, speed_mps: 1, direction: -1 },
  ];
  const report = run(scene);
  const pick = (type, id) => report.events.find(event => event.type === type && event.agent_id === id).tick;
  assert(pick("spawn", "fast") > pick("lane_enter", "first"));
  assert.equal(pick("spawn", "fast"), pick("spawn", "slow"));
  assert(pick("despawn", "fast") < pick("despawn", "slow"));
  assert(pick("despawn", "slow") < pick("movement_enter", "following"));
  assert.equal(report.steps.find(step => step.observation.tick === pick("spawn", "fast")).observation.agents
    .filter(agent => agent.type === "pedestrian").length, 2);
});

test("fog attenuates LiDAR independently of wet grip in the shared snapshot", () => {
  const scene = crossingScene();
  scene.manifest.duration_ticks = 3;
  scene.range_sensors = {
    sensors: [{ id: "laser", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0, period_ticks: 2,
      range_m: 20, azimuths_rad: [0] }],
    obstacles: [{ id: "wall", min_m: [10, -1, 0.5], max_m: [11, 1, 1.5] }],
  };
  const wet = { volumes: [
    { id: "fog", min_m: [-1, -2, 0], max_m: [15, 2, 2], tick: 0, until_tick: 4, optical_extinction_per_m: 0.1 },
    { id: "wet", min_m: [-45, -2, -1], max_m: [-10, 2, 1], tick: 0, until_tick: 4, grip_scale: 0.5 },
  ] };
  const clear = run(scene);
  const fog = run({ ...scene, weather: { volumes: [wet.volumes[0]] } });
  const fogAndWet = run({ ...scene, weather: wet });
  const points = report => report.initial.range_measurements[0].points;
  assert.equal(points(clear)[0].range_m, 10);
  assert(Math.abs(points(fog)[0].intensity - Math.exp(-2) * points(clear)[0].intensity) < 1e-10);
  assert.deepEqual(points(fog), points(fogAndWet));
  assert.deepEqual(clear.steps.map(step => step.observation.agents), fog.steps.map(step => step.observation.agents));
  assert(fogAndWet.steps[1].applied_actions.first.speed_mps < fog.steps[1].applied_actions.first.speed_mps);
  assert.equal(fogAndWet.steps[0].observation.range_measurements.length, 0);
  assert.equal(fogAndWet.steps[1].observation.range_measurements[0].tick, 2);
});

test("ambient visibility slows traffic within the braking limit and shelter restores clear conditions", () => {
  const scene = crossingScene();
  scene.manifest.duration_ticks = 80;
  scene.arrivals = [{ ...scene.arrivals[0], desired_mps: 15, entry_speed_mps: 12 }];
  scene.range_sensors = {
    sensors: [{ id: "laser", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0, period_ticks: 1,
      range_m: 20, azimuths_rad: [0], min_return_intensity: 0 }],
    obstacles: [{ id: "wall", min_m: [10, -1, 0.5], max_m: [11, 1, 1.5] }],
  };
  const ambient = { condition: "fog", visibility_m: 10, grip_scale: 0.5 };
  const clear = run(scene);
  const fog = run({ ...scene, weather: { ambient } });
  const sheltered = run({ ...scene, weather: { ambient, volumes: [
    { id: "shelter", min_m: [-45, -2, -1], max_m: [80, 2, 3], tick: 0, until_tick: 81, shelter_from_ambient: true },
  ] } });
  const intensity = result => result.initial.range_measurements[0].points[0].intensity;
  assert(Math.abs(intensity(fog) / intensity(clear) - 0.05 ** 2) < 1e-12);
  assert.equal(intensity(sheltered), intensity(clear));
  const speed = (result, tick) => result.steps[tick - 1].applied_actions.first?.speed_mps;
  // Stopping from the default entry front (one body length) to the s = 35 line at half grip.
  const entrySpeed = Math.sqrt(2 * 4 * 0.5 * (35 - corridorVehicleFootprint("car").length_m));
  assert.equal(fog.steps[0].observation.agents[0].velocity_mps[0], entrySpeed);
  assert.equal(speed(fog, 2), entrySpeed - 0.2);
  const expected = Math.sqrt(2.4 ** 2 + 40) - 2.4;
  assert(Math.abs(speed(fog, 60) - expected) < 1e-10);
  assert.equal(speed(clear, 40), 15);
  assert.deepEqual(sheltered.steps.map(row => row.observation.agents), clear.steps.map(row => row.observation.agents));
  assert.deepEqual(fog.initial.weather, { volumes: [], ambient });
  assert.deepEqual(run({ ...scene, weather: { ambient } }), fog);
});

test("the crossing comparison reports mixed-traffic outcomes under identical demand", () => {
  const runCli = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", "--compare-weather"], { encoding: "utf8" });
  const output = runCli();
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  const [clear, fog] = report.runs;
  assert(clear.pedestrians_requested > 0);
  assert.equal(clear.pedestrians_completed, clear.pedestrians_requested);
  assert.equal(fog.pedestrians_completed, clear.pedestrians_completed);
  assert.equal(clear.vehicles_completed, clear.vehicles_requested);
  assert.equal(fog.vehicles_completed, clear.vehicles_completed);
  assert.equal(fog.lidar_samples, clear.lidar_samples);
  assert(fog.lidar_returns > 0 && fog.lidar_returns < clear.lidar_returns);
  assert.equal(fog.radar_samples, clear.radar_samples);
  assert.equal(fog.radar_detections, clear.radar_detections);
  assert.equal(fog.traffic_trace_sha256, clear.traffic_trace_sha256);
  assert.notEqual(fog.measurement_trace_sha256, clear.measurement_trace_sha256);
  const repeat = runCli();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(JSON.parse(repeat.stdout), report);
});

test("corridor CLI loads environmental sidecars and shares observations with the terminal viewer", async t => {
  const scene = crossingScene();
  scene.manifest.duration_ticks = 2;
  scene.manifest.map = "map.json";
  Object.assign(scene.manifest.closed_loop, {
    demand: "demand.json", pedestrians: "walkers.json", weather: "weather.json", range_sensors: "sensors.json",
  });
  delete scene.map.crosswalks[0].polygon_m;
  const sensors = {
    sensors: [{ id: "laser", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0, period_ticks: 1,
      range_m: 20, azimuths_rad: [0] }],
    obstacles: [{ id: "wall", min_m: [10, -1, 0.5], max_m: [11, 1, 1.5] }],
  };
  const files = {
    "manifest.json": scene.manifest, "map.json": scene.map, "demand.json": [],
    "walkers.json": [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1 }],
    "weather.json": { volumes: [{ id: "local-fog", min_m: [-2, -2, 0], max_m: [15, 2, 2],
      tick: 1, until_tick: 2, optical_extinction_per_m: 0.1 }] },
    "sensors.json": sensors,
  };
  const directory = await mkdtemp(join(tmpdir(), "junction-weather-"));
  const written = [];
  t.after(async () => {
    await Promise.all(written.map(path => unlink(path)));
    await rmdir(directory);
  });
  for (const [name, value] of Object.entries(files)) {
    const path = join(directory, name);
    await writeFile(path, JSON.stringify(value));
    written.push(path);
  }

  const stream = spawnSync(process.execPath, ["research/corridor-cli.mjs", join(directory, "manifest.json")], { encoding: "utf8" });
  assert.equal(stream.status, 0, stream.stderr);
  const [header, initial, fog, end] = stream.stdout.trim().split(/\r?\n/).map(JSON.parse);
  assert.deepEqual(header.range_sensors, sensors);
  assert.deepEqual(initial.observation.weather.volumes, []);
  assert.equal(fog.observation.weather.volumes[0].id, "local-fog");
  assert.equal(fog.observation.agents[0].id, "walker");
  assert.equal(fog.observation.range_measurements[0].points[0].range_m, 10);
  assert.deepEqual(end.observation.weather.volumes, []);
  const viewer = spawnSync(process.execPath, ["research/view-replay.mjs", "--tick", "1"], { input: stream.stdout, encoding: "utf8" });
  assert.equal(viewer.status, 0, viewer.stderr);
  assert.match(viewer.stdout, /Weather: local-fog/);
  assert.match(viewer.stdout, /laser: 1 returns/);
  assert.match(viewer.stdout, /P walker/);
});
