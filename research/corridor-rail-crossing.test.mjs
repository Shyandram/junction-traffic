import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { createRailCrossingScene as scene, createRailNoticeDemo, createRailPreemptionDemo, createRailEntryHoldDemo } from "./corridor-rail-crossing-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { comparePingshanReplay } from "./rail-pingshan-replay.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

function arrival(id, tick, front, type = "car", start = "before") {
  return { id, tick, type, start_lane_id: start, end_lane_id: start === "before" ? "after" : start,
    entry_front_s_m: front, entry_speed_mps: 4, desired_mps: 4 };
}

function simulate(model) {
  const world = new CorridorWorld();
  world.reset(model);
  return Array.from({ length: model.manifest.duration_ticks }, () => world.step());
}

test("rail preemption clears a truck already on the tracks and preserves overlapping warnings", () => {
  const baseline = createRailPreemptionDemo(false);
  const model = createRailPreemptionDemo(true);
  assert.deepEqual(model.arrivals, baseline.arrivals);
  const reference = simulate(baseline);
  assert(reference.flatMap(row => row.events).some(event => event.type === "rail_crossing_train_conflict" && event.agent_ids.includes("clearing-truck")));
  const frames = simulate(model);
  const state = (tick, group) => frames[tick - 1].observation.signals[group].state;
  const events = frames.flatMap(row => row.events);
  assert.equal(state(15, "cross-light"), "yellow");
  assert.equal(state(20, "cross-light"), "red");
  assert.equal(state(20, "exit-light"), "red");
  assert.equal(state(25, "exit-light"), "green");
  assert.equal(state(115, "exit-light"), "green");
  assert.equal(state(185, "exit-light"), "yellow");
  assert.equal(state(190, "exit-light"), "red");
  assert.equal(state(195, "cross-light"), "green");
  assert(!events.some(event => event.type === "rail_crossing_train_conflict"));
  assert.deepEqual(events.filter(event => event.type === "rail_signal_preemption_phase").map(event => [event.tick, event.phase]),
    [[15, "yellow"], [20, "all_red"], [25, "clearance"], [185, "release_yellow"], [190, "release"], [195, "inactive"]]);
  assert(events.find(event => event.type === "rail_crossing_enter" && event.agent_id === "waiting-car").tick >= 185);
  const invalid = createRailPreemptionDemo(true);
  invalid.map.rail_crossings[0].signal_preemption.clearance_signal_group_id = "cross-light";
  invalid.map.rail_crossings[0].signal_preemption.hold_signal_group_ids = ["exit-light"];
  assert.throws(() => new CorridorWorld().reset(invalid), /downstream/i);
  const missingConflict = createRailPreemptionDemo(true);
  missingConflict.map.rail_crossings[0].signal_preemption.hold_signal_group_ids = [];
  assert.throws(() => new CorridorWorld().reset(missingConflict), /hold every conflicting/i);
  const fault = createRailPreemptionDemo(true);
  fault.signalFaults = [{ id: "stuck-exit", signal_group_id: "exit-light", kind: "stuck_red", tick: 14, until_tick: 185 }];
  const faultFrames = simulate(fault);
  assert.equal(faultFrames[24].observation.signals["exit-light"].state, "red");
  assert.equal(faultFrames[24].observation.signal_faults[0].commanded_state, "green");
  assert(faultFrames[74].events.some(event => event.type === "rail_crossing_train_conflict"));
});

test("advance rail preemption starts road clearance before the unchanged crossing warning", () => {
  const simultaneousModel = createRailNoticeDemo("short-simultaneous");
  const model = createRailNoticeDemo("short-advance");
  assert.deepEqual(model.arrivals, simultaneousModel.arrivals);
  assert.deepEqual(model.signalIntervals, simultaneousModel.signalIntervals);
  const simultaneous = simulate(simultaneousModel);
  const eventsOf = frames => frames.flatMap(row => row.events);
  assert(eventsOf(simultaneous).some(event => event.type === "rail_crossing_train_conflict"));
  const advance = simulate(model);
  assert.equal(advance[24].observation.rail_crossings[0].phase, "open");
  assert.equal(advance[24].observation.signals["exit-light"].state, "green");
  assert.equal(advance[33].observation.rail_crossings[0].phase, "warning");
  assert.deepEqual(eventsOf(advance).filter(event => event.type === "rail_crossing_phase"),
    eventsOf(simultaneous).filter(event => event.type === "rail_crossing_phase"));
  assert(!eventsOf(advance).some(event => event.type === "rail_crossing_train_conflict"));
  assert(eventsOf(advance).find(event => event.type === "rail_crossing_enter" && event.agent_id === "waiting-car").tick >= 90);
  model.map.rail_crossings[0].trains[0].preemption_tick = 35;
  assert.throws(() => new CorridorWorld().reset(model), /preemption tick/i);
  model.map.rail_crossings[0].trains[0].preemption_tick = 15;
  delete model.map.rail_crossings[0].signal_preemption;
  assert.throws(() => new CorridorWorld().reset(model), /preemption tick/i);
});

test("overlapping preemption calls follow notification order and keep clearance between trains", () => {
  const model = createRailPreemptionDemo(true);
  model.map.rail_crossings[0].trains[1].preemption_tick = 1;
  const frames = simulate(model);
  const events = frames.flatMap(row => row.events).filter(event => event.type === "rail_signal_preemption_phase");
  assert.deepEqual(events.map(event => [event.tick, event.phase]),
    [[1, "yellow"], [6, "all_red"], [11, "clearance"], [185, "release_yellow"], [190, "release"], [195, "inactive"]]);
  assert.equal(frames[10].observation.rail_crossings[0].phase, "open");
  assert.equal(frames[10].observation.signals["exit-light"].state, "green");
});

test("upstream pre-signal holds only new entries on its assigned crossing movement", () => {
  const reference = simulate(createRailEntryHoldDemo(false));
  const model = createRailEntryHoldDemo(true);
  const frames = simulate(model);
  const eventList = rows => rows.flatMap(row => row.events);
  const entry = (rows, id) => eventList(rows).find(row => row.type === "rail_crossing_enter" && row.agent_id === id)?.tick;
  assert(entry(reference, "late-car") < 34);
  assert.equal(entry(frames, "late-car"), 90);
  assert.equal(entry(frames, "clearing-truck"), entry(reference, "clearing-truck"));
  assert.equal(frames[24].observation.rail_crossings[0].phase, "open");
  assert.deepEqual(frames[24].observation.rail_crossings[0].signal_preemption.held_entry_movement_ids, ["across-alt"]);
  assert.equal(frames[24].observation.signals["exit-light"].state, "green");
  assert(frames.slice(25, 33).some(frame => frame.observation.agents.some(a => a.id === "late-car" && a.wait_reason === "rail_pre_signal")));
  assert(!eventList(frames).some(row => row.type === "safety_brake" && row.agent_id === "late-car"));
  assert.deepEqual(eventList(reference).filter(row => row.type === "rail_crossing_train_conflict").flatMap(row => row.agent_ids), ["late-car"]);
  assert(!eventList(frames).some(row => row.type === "rail_crossing_train_conflict"));
  const truckOnHeldMovement = hold => {
    const scene = createRailEntryHoldDemo(hold);
    const truck = scene.arrivals.find(row => row.id === "clearing-truck");
    truck.start_lane_id = "before-alt";
    truck.end_lane_id = "beyond-alt";
    scene.arrivals = scene.arrivals.filter(row => row.id !== "late-car");
    return scene;
  };
  const committed = truckOnHeldMovement(true);
  const committedFrames = simulate(committed);
  assert.equal(entry(committedFrames, "clearing-truck"), 4);
  // The committed truck clears the crossing (rear past x = 40) in the same frame as without the hold: frame 38 with the
  // 10 m truck, 40 with the 11.105 m one.
  const cleared = rows => rows.findIndex(frame => frame.observation.agents.some(a => a.id === "clearing-truck" &&
    a.position_m[0] - a.length_m / 2 >= 40));
  assert(cleared(committedFrames) > 0);
  assert.equal(cleared(committedFrames), cleared(simulate(truckOnHeldMovement(false))));
  model.map.rail_crossings[0].signal_preemption.hold_entry_movement_ids = ["junction-cross"];
  assert.throws(() => new CorridorWorld().reset(model), /entry hold/i);
});

test("rail warnings stop new entries, preserve clearance, and do not reopen between overlapping trains", () => {
  const model = scene([
    { id: "first-train", warning_tick: 15, enter_tick: 75, exit_tick: 110, reopen_tick: 130 },
    { id: "second-train", warning_tick: 105, enter_tick: 138, exit_tick: 155, reopen_tick: 165 },
  ]);
  model.arrivals = [arrival("clearing", 1, 29), arrival("waiting", 21, 26), arrival("bridge", 21, 26, "car", "overpass")];
  const frames = simulate(model);
  const events = frames.flatMap(frame => frame.events);
  assert.equal(frames[14].observation.rail_crossings[0].phase, "warning");
  assert(frames[14].observation.agents.some(row => row.id === "clearing" && row.movement_id === "across"));
  assert(frames[40].observation.agents.find(row => row.id === "clearing").position_m[0] > 40);
  assert.equal(frames[64].observation.agents.find(row => row.id === "waiting").wait_reason, "rail_crossing");
  assert(frames[64].observation.agents.find(row => row.id === "bridge").position_m[0] > 40);
  assert.equal(frames[109].observation.rail_crossings[0].phase, "warning");
  assert.equal(frames[154].observation.rail_crossings[0].phase, "recovery");
  const entries = events.filter(row => row.type === "rail_crossing_enter");
  assert.deepEqual(entries.map(row => row.agent_id), ["clearing", "waiting"]);
  assert(entries[0].tick < 15 && entries[1].tick >= 165);
  assert(!events.some(row => row.type === "rail_crossing_train_conflict"));
});

test("rail admission requires space for the whole vehicle beyond the protected track", () => {
  const model = scene([]);
  model.arrivals = [arrival("truck", 1, 25, "heavy_vehicle")];
  model.map.roadside_stops = [{ id: "short-storage", lane_id: "after", type: "car", s_m: 11,
    lateral_offset_m: 0, kind: "obstruction", clear_tick: 80 }];
  const frames = simulate(model);
  const truck = frames[59].observation.agents.find(row => row.id === "truck");
  assert.equal(truck.wait_reason, "downstream_queue");
  assert(truck.position_m[0] + truck.length_m / 2 <= 30 + 1e-8);
  const enters = frames.flatMap(frame => frame.events).filter(row => row.type === "rail_crossing_enter");
  assert.equal(enters.length, 1);
  assert(enters[0].tick >= 80);
});

test("a nearby red signal is a downstream storage limit even when the exit lane is empty", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const model = scene([]);
  model.arrivals = [arrival("truck", 1, 25, "heavy_vehicle")];
  model.arrivals[0].end_lane_id = "beyond";
  const outlet = model.map.lanes.find(row => row.id === "after");
  outlet.centerline_m[1][0] = 46;
  outlet.successors = ["beyond"];
  model.map.lanes.push({ ...outlet, id: "beyond", centerline_m: [[50, 0, 0], [90, 0, 0]], successors: [] });
  model.map.movements.push({ id: "junction", incoming_lane_id: "after", outgoing_lane_id: "beyond", path_m: [[46, 0, 0], [50, 0, 0]] });
  model.map.stop_lines = [{ id: "junction-stop", lane_id: "after", line_m: [[46, -1.75, 0], [46, 1.75, 0]] }];
  model.map.signal_groups = [{ id: "junction-light", movement_ids: ["junction"], stop_line_ids: ["junction-stop"] }];
  model.signalIntervals = [
    { signal_group_id: "junction-light", tick: 0, until_tick: 100, state: "red", source: "test" },
    { signal_group_id: "junction-light", tick: 100, until_tick: 501, state: "green", source: "test" },
  ];
  const frames = simulate(model);
  assert.equal(frames[79].observation.agents.find(row => row.id === "truck").wait_reason, "downstream_queue");
  const entries = frames.flatMap(frame => frame.events).filter(row => row.type === "rail_crossing_enter");
  assert.equal(entries.length, 1);
  assert(entries[0].tick >= 100);
  if (batches) assert(batches.mock.callCount() > 0, "the protected rail approach should use the native batch");
});

test("train arrival reports a vehicle still on the protected connector and rejects invalid timings", () => {
  const train = { id: "early", warning_tick: 11, enter_tick: 20, exit_tick: 26, reopen_tick: 30 };
  assert.throws(() => new CorridorWorld().reset(scene([{ ...train, enter_tick: 9 }])), /rail.*train/i);
  const model = scene([train]);
  model.arrivals = [arrival("exposed", 1, 29)];
  const events = simulate(model).flatMap(frame => frame.events);
  const conflicts = events.filter(row => row.type === "rail_crossing_train_conflict");
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].tick, 20);
  assert.equal(conflicts[0].train_id, "early");
  assert.deepEqual(conflicts[0].agent_ids, ["exposed"]);
});

test("track exposure includes a truck's rear after its center leaves the crossing", () => {
  const model = scene([{ id: "train", warning_tick: 12, enter_tick: 45, exit_tick: 50 }]);
  model.arrivals = [arrival("truck", 1, 29, "heavy_vehicle")];
  const frames = simulate(model);
  const truck = frames[43].observation.agents.find(row => row.id === "truck");
  assert.equal(truck.lane_id, "after");
  assert(truck.position_m[0] - truck.length_m / 2 < 40);
  assert.deepEqual(frames[44].events.find(row => row.type === "rail_crossing_train_conflict")?.agent_ids, ["truck"]);
  assert.equal(frames[49].observation.rail_crossings[0].phase, "open");
});

test("each train detects only road occupancy inside its configured track band", () => {
  const model = scene([
    { id: "east-train", track_id: "east", warning_tick: 1, enter_tick: 5, exit_tick: 9 },
    { id: "west-train", track_id: "west", warning_tick: 1, enter_tick: 5, exit_tick: 9 },
  ]);
  const crossing = model.map.rail_crossings[0];
  crossing.track_bands = [
    { id: "east", ranges: [{ movement_id: "across", start_s_m: 2, end_s_m: 4 }] },
    { id: "west", ranges: [{ movement_id: "across", start_s_m: 6, end_s_m: 8 }] },
  ];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(model);
  const object = (id, x) => ({ id, kind: "obstruction", physics_state: "settled", position_m: [x, 0, 0],
    yaw_rad: 0, length_m: 0.6, width_m: 1, height_m: 1 });
  for (let tick = 1; tick < 5; tick++) world.step({ target_tick: tick });
  const frame = world.step({ target_tick: 5, physics: { objects: [object("west-occupant", 37), object("between-tracks", 35)] } });
  assert.deepEqual(frame.observation.rail_crossings[0].occupied_track_ids, ["east", "west"]);
  const conflicts = frame.events.filter(row => row.type === "rail_crossing_train_conflict");
  assert.deepEqual(conflicts.map(({ train_id, track_id, agent_ids }) => ({ train_id, track_id, agent_ids })),
    [{ train_id: "west-train", track_id: "west", agent_ids: ["west-occupant"] }]);
  crossing.track_bands[0].ranges[0].end_s_m = 11;
  assert.throws(() => new CorridorWorld().reset(model), /track band/i);
});

test("a downstream truck rear can still occupy the west track after clearing the east track", () => {
  const model = scene([
    { id: "east", track_id: "east", warning_tick: 12, enter_tick: 45, exit_tick: 50 },
    { id: "west", track_id: "west", warning_tick: 12, enter_tick: 45, exit_tick: 50 },
  ]);
  model.map.rail_crossings[0].track_bands = [
    { id: "east", ranges: [{ movement_id: "across", start_s_m: 2, end_s_m: 4 }] },
    { id: "west", ranges: [{ movement_id: "across", start_s_m: 6, end_s_m: 9 }] },
  ];
  model.arrivals = [arrival("truck", 1, 29, "heavy_vehicle")];
  const frames = simulate(model);
  assert.equal(frames[43].observation.agents.find(row => row.id === "truck").lane_id, "after");
  const conflicts = frames[44].events.filter(event => event.type === "rail_crossing_train_conflict");
  assert.deepEqual(conflicts.map(event => [event.track_id, event.agent_ids]), [["west", ["truck"]]]);
});

test("Pingshan report replay separates train arrival from contact and filters the east-band control", () => {
  const [west, east] = comparePingshanReplay().variants;
  assert.deepEqual(west.observed_ticks, { barrier_lowering: 53, barrier_contact: 145, trailer_stopped: 278, train_entered: 407, impact: 411 });
  assert.deepEqual(east.observed_ticks, west.observed_ticks);
  assert.deepEqual(west.train_events.map(event => [event.type, event.track_id, event.tick]), [
    ["rail_crossing_train_enter", "west-main", 407], ["rail_crossing_train_conflict", "west-main", 407],
  ]);
  assert.deepEqual(east.train_events, [west.train_events[0]]);
});

test("detector samples only its track and only an approaching train on that track receives the alert", () => {
  const model = scene([
    { id: "east-train", track_id: "east", warning_tick: 1, enter_tick: 7, exit_tick: 9 },
    { id: "west-train", track_id: "west", warning_tick: 1, enter_tick: 7, exit_tick: 9 },
  ]);
  const crossing = model.map.rail_crossings[0];
  crossing.track_bands = [
    { id: "east", ranges: [{ movement_id: "across", start_s_m: 2, end_s_m: 4 }] },
    { id: "west", ranges: [{ movement_id: "across", start_s_m: 6, end_s_m: 8 }] },
  ];
  crossing.obstruction_detectors = [
    { id: "west-radio", track_id: "west", period_ticks: 2, delivery: "train_channel" },
    { id: "west-monitor", track_id: "west", period_ticks: 2, delivery: "local" },
    { id: "east-radio", track_id: "east", period_ticks: 2, delivery: "train_channel" },
    { id: "disabled", track_id: "west", period_ticks: 2, delivery: "train_channel", enabled: false },
  ];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(model);
  const obstruction = { id: "obstruction", kind: "obstruction", physics_state: "settled", position_m: [37, 0, 0],
    yaw_rad: 0, length_m: 1, width_m: 1, height_m: 1 };
  const rows = Array.from({ length: 8 }, (_, i) => world.step({ target_tick: i + 1,
    ...(i === 2 && { physics: { objects: [obstruction] } }) }));
  assert.deepEqual(rows[1].events.filter(e => e.type === "rail_obstruction_sample").map(e => e.status), ["clear", "clear", "clear"]);
  assert(!rows[2].events.some(e => e.type === "rail_obstruction_sample"));
  const detected = rows[3].events.filter(e => e.type === "rail_obstruction_sample");
  assert.deepEqual(detected.map(e => [e.detector_id, e.status]),
    [["west-radio", "occupied"], ["west-monitor", "occupied"], ["east-radio", "clear"]]);
  const events = rows.flatMap(row => row.events);
  assert.deepEqual(events.filter(e => e.type === "rail_obstruction_alert").map(e => [e.tick, e.detector_id, e.train_ids]),
    [[4, "west-radio", ["west-train"]], [6, "west-radio", ["west-train"]]]);
  assert.equal(rows[6].events.filter(e => e.type === "rail_crossing_train_conflict").length, 1);
  crossing.obstruction_detectors[0].track_id = "unknown";
  assert.throws(() => new CorridorWorld().reset(model), /obstruction detector/i);
});

test("Pingshan detector variants keep the observed west-track obstruction in all four runs", () => {
  const result = comparePingshanReplay({ detection: true }).variants;
  const conflict = row => row.train_events.find(event => event.type === "rail_crossing_train_conflict");
  assert(result.every(row => conflict(row)?.track_id === "west-main" && conflict(row).tick === 407));
  assert.deepEqual(result.map(row => [row.detection.samples, row.detection.occupied_samples, row.detection.train_alerts]),
    [[0, 0, 0], [41, 14, 0], [41, 14, 13], [41, 0, 0]]);
  assert.equal(result[2].detection.alert_lead_s, 12.7);
});

test("the configured approach speed applies until the rear clears the rail crossing", () => {
  const model = scene([]);
  const cap = 15 / 3.6;
  model.map.rail_crossings[0].approach_speed_mps = cap;
  model.arrivals = [{ ...arrival("car", 1, CAR_LENGTH_M), entry_speed_mps: 7, desired_mps: 7 }];
  const crossing = simulate(model).flatMap(frame => frame.observation.agents.filter(row => row.position_m[0] + row.length_m / 2 > 30 &&
    row.position_m[0] - row.length_m / 2 < 40));
  assert(crossing.length > 10);
  assert(crossing.every(row => Math.hypot(...row.velocity_mps) <= cap + 1e-8));
});
