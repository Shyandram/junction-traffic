import assert from "node:assert/strict";
import test from "node:test";

import { calibrateA05RightTurn, extractA05RiderChannelClip, mixedCrosswalkScenario } from "./amit-crosswalk-traffic.mjs";
import { ADAPTIVE_QUEUED_ENTRY, CorridorWorld } from "./corridor-world.mjs";
import { createCrosswalkEncounterObserver } from "./crosswalk-encounter-observer.mjs";
import { pedestrianGeometry } from "./amit-pedestrian-study.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { fitRiderChannelChoice } from "./rider-channel-choice.mjs";

test("field-driven map uses the same requests in both guards and can share the rectangle safely", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11, 0, 0]], 4, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "test" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 260,
      requests: [{ id: "walker", crosswalk_id: "C", tick: 1, direction: 1, speed_mps: 1.2 }] } };
  const arrivals = [{ tick: 14, type: "car", lane_index: 3, speed_mps: 4 }];
  const stations = [1.4, 4.1, 6.9, 9.5];
  const whole = mixedCrosswalkScenario(recording, demand, stations, arrivals, false);
  const bands = mixedCrosswalkScenario(recording, demand, stations, arrivals, true);
  const rolling = mixedCrosswalkScenario(recording, demand, stations, arrivals, true, { adaptiveEntry: true });
  assert.deepEqual(whole.arrivals, bands.arrivals);
  assert.deepEqual(whole.pedestrians, bands.pedestrians);
  assert.equal(rolling.manifest.closed_loop.admission, ADAPTIVE_QUEUED_ENTRY);
  assert.equal(bands.manifest.closed_loop.admission, undefined);
  assert.deepEqual([rolling.arrivals, rolling.pedestrians, rolling.map], [bands.arrivals, bands.pedestrians, bands.map]);
  assert.equal(bands.map.crosswalks[0].conflict_bands.length, 4);
  function run(scene) {
    const world = new CorridorWorld();
    const encounters = createCrosswalkEncounterObserver({ path_m: geometry.crosswalk_path_m, width_m: 4 });
    encounters.observe(world.reset(scene));
    do {
      const step = world.step();
      encounters.observe(step.observation);
      if (step.done) break;
    } while (true);
    return encounters.result().exposure;
  }
  assert.equal(run(whole).shared_frames, 0);
  const report = run(bands);
  assert.equal(report.pedestrians_with_vehicle, 1);
  assert.equal(report.distinct_near_pairs, 0);
  assert.equal(report.distinct_body_overlap_pairs, 0);
});

test("a south-side right turn and an eastbound through vehicle share a guarded outlet", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11, 0, 0]], 4, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "turn-test" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 250, requests: [] } };
  const scene = mixedCrosswalkScenario(recording, demand, [1.4, 4.1, 6.9, 9.5], [
    { movement: "AI>CO", tick: 1, type: "car", lane_index: 3, speed_mps: 4 },
    { movement: "DI>CO", tick: 1, type: "car", lane_index: 3, speed_mps: 4 },
  ], true, { concurrentFollowers: true });
  assert.equal(scene.arrivals[0].end_lane_id, scene.arrivals[1].end_lane_id);
  assert.notEqual(scene.arrivals[0].start_lane_id, scene.arrivals[1].start_lane_id);
  assert.equal(scene.map.movements.find(row => row.id === "motor-3:cross").allow_concurrent_followers, true);
  assert.equal(scene.map.movements.find(row => row.id === "right-turn:cross").allow_concurrent_followers, undefined);
  const unprotected = { ...scene, map: { ...scene.map, yield_rules: [] } };
  assert.throws(() => new CorridorWorld().reset(unprotected), /protected approaches to a shared exit/i);
  const world = new CorridorWorld();
  world.reset(scene);
  const completed = new Set();
  let step;
  do {
    step = world.step();
    const [first, second] = step.observation.agents.map(footprint);
    if (second) assert(!footprintsOverlap(first, second));
    for (const event of step.events) if (event.type === "despawn") completed.add(event.agent_id);
  } while (!step.done);
  assert.deepEqual(completed, new Set(["vehicle-1", "vehicle-2"]));
});

test("turn protection prevents a right turn from sweeping across a straight vehicle at admission", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11, 0, 0]], 4, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "turn-approach" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 400, requests: [] } };
  const arrivals = [
    { movement: "DI>CO", tick: 1, type: "car", lane_index: 3, speed_mps: 4 },
    { movement: "AI>CO", tick: 7, type: "car", lane_index: 3, speed_mps: 4 },
  ];
  const stations = [1.4, 4.1, 6.9, 9.5];
  function run(requests, protectTurnApproach, contacts = []) {
    const scenario = mixedCrosswalkScenario(recording, demand, stations, requests, true, { concurrentFollowers: true, protectTurnApproach });
    const world = new CorridorWorld();
    world.reset(scenario);
    let overlaps = 0;
    let completed = 0;
    let step;
    do {
      step = world.step();
      const [a, b] = step.observation.agents;
      if (b && footprintsOverlap(footprint(a), footprint(b))) overlaps++;
      completed += step.events.filter(event => event.type === "despawn").length;
      contacts.push(...step.events.filter(event => event.type === "vehicle_contact"));
    } while (!step.done);
    return { overlaps, completed };
  }
  // Unprotected, the right turn sweeps across the straight vehicle. This used to show as overlapping footprints (16 silent overlap ticks, no event). Since G27 1b
  // F2 7e92d24 the C-CD1 contact pass also tests pairs whose routes share a lane, so the same conflict is detected: one model-onset contact; the step is rolled back to the touching poses
  // and the road incident holds both (no overlap is published). The premise is kept and made stricter, the same as rulings U2/U3 restate a contact
  // case by case (controller ruling 2026-12-04, logged for the user's veto).
  const contacts = [];
  run(arrivals, false, contacts);
  assert.deepEqual(contacts.map(event => ({ vehicle_ids: event.vehicle_ids, tick: event.tick, onset: event.onset })),
    [{ vehicle_ids: ["vehicle-1", "vehicle-2"], tick: 22, onset: "model" }]);
  assert.deepEqual(run(arrivals, true), { overlaps: 0, completed: 2 });
  assert.deepEqual(run([{ ...arrivals[1], tick: 1 }, { ...arrivals[0], tick: 7 }], true), { overlaps: 0, completed: 2 });
  assert.deepEqual(run([arrivals[0], { ...arrivals[1], tick: 1 }], true), { overlaps: 0, completed: 2 });
});

test("the outer motorcycle channel requires enough road width and protects both sides of the right-turn sweep", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11, 0, 0]], 4, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "outer-test" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 250, requests: [] } };
  const arrivals = [
    { movement: "DI>CO", tick: 1, type: "car", lane_index: 3, speed_mps: 4 },
    { movement: "AI>CO", tick: 7, type: "motorcycle", lane_index: 3, speed_mps: 4, entry_station_m: 10.9 },
    { movement: "AI>CO", tick: 7, type: "car", lane_index: 3, speed_mps: 4, entry_station_m: 10.9 },
  ];
  const options = { concurrentFollowers: true, protectTurnApproach: true, outerRoadMarginM: 0.6 };
  assert.throws(() => mixedCrosswalkScenario(recording, demand, [1.6, 4.6, 7.6, 10.2], arrivals, true,
    { ...options, outerRoadMarginM: 0 }), /does not fit/);
  const scenario = mixedCrosswalkScenario(recording, demand, [1.6, 4.6, 7.56, 10.2], arrivals, true, options);
  assert.deepEqual(scenario.arrivals.map(row => row.start_lane_id), ["right-turn:in", "motor-3-rider:in", "motor-3:in"]);
  assert(scenario.map.yield_rules[0].priority_movement_ids.includes("motor-3-rider:cross"));
  const outerConflict = scenario.map.path_conflicts.find(row => row.id === "right-turn-outer-motorcycle-sweep");
  assert(outerConflict.paths[0].some(section => section.movement_id === "motor-3-rider:cross"));
  assert(!outerConflict.paths[1].some(section => section.lane_id === "motor-3:out"));
  const world = new CorridorWorld();
  world.reset(scenario);
  let completed = 0;
  let step;
  do {
    step = world.step();
    const bodies = step.observation.agents.map(footprint);
    for (const [index, first] of bodies.entries()) {
      for (const other of bodies.slice(index + 1)) assert(!footprintsOverlap(first, other));
    }
    completed += step.events.filter(event => event.type === "despawn").length;
  } while (!step.done);
  assert.equal(completed, arrivals.length);
});

test("a geometry-checked motorcycle channel admits parallel riders and reserves room for cars on the mixed channel", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11.92, 0, 0]], 4.96, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "parallel" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4.96, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 230, requests: [] } };
  const riders = [4, 5.6].map(entry_station_m => ({ tick: 1, type: "motorcycle", lane_index: 1, speed_mps: 4, entry_station_m }));
  const vehicles = [...riders, { ...riders[1], type: "car" }];
  const stations = [1.72, 4.84, 7.68, 10.52];
  const base = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, { concurrentFollowers: true });
  const split = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, { concurrentFollowers: true, sublanes: "split" });
  assert.equal(base.arrivals[0].start_lane_id, split.arrivals[0].start_lane_id);
  assert.notEqual(split.arrivals[0].start_lane_id, split.arrivals[1].start_lane_id);
  assert.equal(split.arrivals[0].start_lane_id, split.arrivals[2].start_lane_id);
  assert.throws(() => mixedCrosswalkScenario(recording, demand, [2.40, 4.84, 7.68, 10.52], vehicles, true,
    { concurrentFollowers: true, sublanes: "split" }), /nominal lane.*too narrow/);
  const world = new CorridorWorld();
  world.reset(split);
  let step = world.step();
  assert.equal(step.observation.agents.length, 2);
  let completed = 0;
  do {
    const bodies = step.observation.agents.map(footprint);
    assert(!bodies.some((a, i) => bodies.slice(i + 1).some(b => footprintsOverlap(a, b))));
    completed += step.events.filter(event => event.type === "despawn").length;
    if (step.done) break;
    step = world.step();
  } while (true);
  assert.equal(completed, vehicles.length);
});

test("generated split routes retain demand and do not read observed lateral labels", () => {
  const geometry = pedestrianGeometry([[0, 0, 0], [11.92, 0, 0]], 4.96, 0.4, 0);
  const recording = { manifest: { source: { recording_id: "A05-03" }, site_id: "test", coordinate_frame: { axes: "ENU" } } };
  const demand = { flow: { width_m: 4.96, columns: 2, following_gap_m: 0.2 },
    case: { geometry, step_ns: 100_000_000, duration_ticks: 250, requests: [] } };
  const stations = [1.72, 4.84, 7.68, 10.52];
  const stopped = (type, lane_index) => ({ tick: 1, type, lane_index, speed_mps: 4 });
  const order = [stopped("motorcycle", 1), stopped("motorcycle", 1), stopped("car", 0), stopped("motorcycle", 1),
    stopped("car", 1), stopped("motorcycle", 1), stopped("motorcycle", 2)];
  const vehicles = order.map(row => Object.defineProperty({ ...row }, "entry_station_m", { get() { throw new Error("observed channel read"); } }));
  const profile = fitRiderChannelChoice([{ step_ns: demand.case.step_ns, requests: [false, true, false, true].map(rider_channel =>
    ({ ...stopped("motorcycle", 1), rider_channel })) }], { priorCount: 0 });
  const options = { concurrentFollowers: true, sublanes: "split", riderChannelSampling: { profile, seed: 0, mode: "contextual" } };
  const scenario = mixedCrosswalkScenario(recording, demand, stations, vehicles, true, options);
  assert.deepEqual(scenario.arrivals.map(row => row.start_lane_id),
    ["motor-1:in", "motor-1-rider:in", "motor-0:in", "motor-1:in", "motor-1:in", "motor-1:in", "motor-2:in"]);
  const baseline = mixedCrosswalkScenario(recording, demand, stations, order, true, { concurrentFollowers: true, sublanes: "aligned" });
  const input = ({ start_lane_id, end_lane_id, ...request }) => request;
  assert.deepEqual(scenario.arrivals.map(input), baseline.arrivals.map(input));
  assert.deepEqual(mixedCrosswalkScenario(recording, demand, stations, vehicles, true, options), scenario);
});

test("A05 holdout recordings are rejected by the training extractor before replay", async () => {
  for (const recording_id of ["A05-03", "A05-04"]) {
    await assert.rejects(extractA05RiderChannelClip({ manifest: { source: { recording_id } } }), /A05-01 and A05-02/);
  }
});

test("A05 right-turn calibration cannot read evaluation trajectories", async () => {
  for (const recording_id of ["A05-02", "A05-03", "A05-04"]) {
    await assert.rejects(calibrateA05RightTurn({ manifest: { source: { recording_id } } }), /requires A05-01/);
  }
});
