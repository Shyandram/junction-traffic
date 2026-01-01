import assert from "node:assert/strict";
import test from "node:test";
import * as common from "./common.js";
import { ReplaySource } from "./replay.js";

const map = {
  movements: [
    { id: "west-left", path_m: [[-3, 0, 4], [-1, 0, 4], [-1, 6, 4]] },
    { id: "east-through", path_m: [[2, -3], [2, 3]] },
  ],
};

function scene(source, { native = false } = {}) {
  source.ingest(JSON.stringify({ type: "scene", protocol_version: 1, map, manifest: {
    step_ns: 100_000_000, ...(native && { sumo_replay: { sample_stride_ticks: 5 } }),
  } }));
}

function frame(source, tick, agents, events = [], extra = {}) {
  source.ingest(JSON.stringify({ type: "frame", events,
    observation: { tick, time_ns: tick * 100_000_000, agents, ...extra } }));
}

test("an emergency event exposes both participants and its movements for search", () => {
  const event = common.describeEvent({
    type: "emergency_signal_priority_phase", agent_id: "CAR-17", emergency_agent_id: "ambulance-8",
    movement_id: "west-left", movement_ids: ["west-left", "east-through"],
  });
  assert.deepEqual(event.ids, ["CAR-17", "ambulance-8"]);
  assert.deepEqual(event.movementIds, ["west-left", "east-through"]);
  assert.equal(event.category, "control");
  assert.equal(common.matchesEventSearch(event, "car-17 east-through"), true);
  assert.equal(common.matchesEventSearch(event, "ambulance-8"), true);
  assert.equal(common.matchesEventSearch(event, "car-17 missing"), false);
});

test("a narrow-road priority event identifies the responder and yielding approach", () => {
  const event = common.describeEvent({ type: "single_lane_response_priority", agent_id: "medic", movement_id: "west-left",
    section_id: "ridge", priority_basis: "driver_yield", yielding_agent_ids: ["uphill"] });
  assert.equal(event.label, "窄路駕駛讓救援車優先");
  assert.deepEqual(event.ids, ["medic", "uphill"]);
  assert.deepEqual(event.movementIds, ["west-left"]);
  assert.equal(common.matchesEventSearch(event, "ridge uphill"), true);
});

test("an actor jump centers the requested participant and reads its recorded wait reason", () => {
  const event = common.describeEvent({ type: "contact", agent_ids: ["first", "second"], position_m: [0, 1, 5] });
  const actors = {
    agents: [
      { id: "first", position_m: [1, 8] },
      { id: "second", position_m: [9, 6, 5], wait_reason: "downstream_queue" },
    ],
  };
  assert.deepEqual(common.resolveEventFocus(event, { map }, actors).position, [0, 1, 5]);
  const focus = common.resolveEventFocus(event, { map }, actors, { actorId: "second" });
  assert.equal(focus.actorId, "second");
  assert.equal(focus.actorPresent, true);
  assert.equal(focus.waitReason, "downstream_queue");
  assert.deepEqual(focus.position, [9, 6, 5]);
  const departed = common.resolveEventFocus(event, { map }, { agents: [] }, { actorId: "second" });
  assert.equal(departed.actorPresent, false);
  assert.deepEqual(departed.position, [0, 1, 5]);
});

test("a movement jump centers the selected 3D path even when an event has an actor or position", () => {
  const event = common.describeEvent({ type: "pedestrian_conflict_entry", agent_id: "walker",
    movement_ids: ["east-through", "west-left"], position_m: [2, 1, 0] });
  const focus = common.resolveEventFocus(event, { map }, { agents: [{ id: "walker", position_m: [2, 1] }] },
    { movementId: "west-left" });
  assert.equal(focus.actorId, null);
  assert.deepEqual(focus.position, [-1, 2, 4]);
  assert.deepEqual(focus.movementPath, map.movements[0].path_m);
  assert.equal(common.resolveEventFocus(event, { map }, null, { movementId: "missing" }).movementPath, null);
});

test("ordinary corridor events select the exact observation carrying the event", () => {
  const source = new ReplaySource("corridor");
  scene(source);
  frame(source, 10, [{ id: "car", position_m: [0, 0] }]);
  frame(source, 11, [{ id: "car", position_m: [1, 0] }], [], { events: [
    { type: "signal_pass", agent_id: "car", movement_id: "east-through" },
  ] });
  const [event] = source.events;
  assert.equal(event.time, 1.1);
  assert.deepEqual(event.movementIds, ["east-through"]);
  const recorded = source.eventFrame(event, "car");
  assert.equal(recorded.time, 1.1);
  assert.equal(recorded.observation.tick, 11);
  source.seek(recorded.time);
  assert.deepEqual(source.sample().observation.agents[0].position_m, [1, 0, 0]);
});

test("radar dropout uses hard detections and identifies the capture and delivery steps", () => {
  const watcher = new common.SensorWatch();
  const scan = (tick, detections) => ({ type: "radar", sensor_id: "radar", tick, available_tick: tick + 3,
    mount_agent_id: "car", detections });
  const clutter = { return_kind: "rain_clutter" }, car = { return_kind: "hard_target" };
  assert.deepEqual(watcher.update({ range_measurements: [scan(7, [car, clutter])] }, 10), []);
  const [dropout] = watcher.update({ range_measurements: [scan(8, [clutter])], weather: { ambient: { condition: "rain" } } }, 11);
  assert.equal(dropout.raw.type, "sensor_target_lost");
  assert.equal(dropout.tick, 11);
  assert.equal(dropout.raw.capture_tick, 8);
  assert.equal(dropout.raw.available_tick, 11);
  assert.equal(dropout.detail.includes("rain"), false);
});

test("radar health gaps do not fabricate changes in target detections", () => {
  const watcher = new common.SensorWatch();
  const scan = (tick, detections, status) => ({ type: "radar", sensor_id: "radar", tick, available_tick: tick + 2,
    mount_agent_id: "car", detections, status });
  watcher.update({ range_measurements: [scan(10, [{ return_kind: "hard_target" }])] }, 12);
  const [damaged] = watcher.update({ range_measurements: [scan(11, [], "mount_damaged")] }, 13);
  assert.equal(damaged.raw.type, "sensor_mount_damaged");
  assert.equal(damaged.raw.capture_tick, 11);
  const resumed = watcher.update({ range_measurements: [scan(12, [])] }, 14);
  assert.deepEqual(resumed.map(row => row.raw.type), ["sensor_mount_restored"]);
  assert.equal(resumed[0].raw.available_tick, 14);
});

test("coalesced SUMO lifecycle events retain their original time and jump to recorded actor observations", () => {
  const source = new ReplaySource("native");
  scene(source, { native: true });
  frame(source, 0, []);
  frame(source, 5, [{ id: "car", position_m: [2, 0] }], [{ type: "spawn", tick: 2, agent_id: "car" }]);
  frame(source, 10, [], [{ type: "despawn", tick: 8, agent_id: "car", reason: "route_completed" }]);
  const [spawn, despawn] = source.events;
  assert.deepEqual(source.events.map(event => [event.tick, event.time]), [[2, 0.2], [8, 0.8]]);
  assert.equal(source.eventFrame(spawn).time, 0.5);
  assert.equal(source.eventFrame(despawn).time, 1);
  assert.equal(source.eventFrame(despawn, "car").time, 0.5);
});

test("departure inspection never takes an actor position across a scene revision", () => {
  const source = new ReplaySource("revised");
  scene(source);
  frame(source, 7, [{ id: "car", position_m: [1, 0] }]);
  scene(source);
  frame(source, 8, [], [{ type: "despawn", agent_id: "car" }]);
  const [event] = source.events;
  const recorded = source.eventFrame(event, "car");
  assert.equal(recorded.observation.tick, 8);
  assert.equal(recorded.scene, source.scenes[1]);
});

test("an overrun of an off run is labelled as a vehicle that cannot stop (G27 R28); safety_brake keeps its pre-g27 label", () => {
  const overrun = common.describeEvent({ type: "queue_overrun", agent_id: "car-1", reason: "queue", onset: "model", tick: 4 });
  assert.equal(overrun.label, `停不下（含越線）（${common.WAIT_LABELS.queue}）`);
  assert.equal(overrun.category, "control");
  assert.equal(overrun.important, true);
  assert.equal(overrun.detail, "car-1");
  const unnamed = common.describeEvent({ type: "boundary_overrun", agent_id: "car-2", reason: "boundary_queue", tick: 5 });
  assert.equal(unnamed.label.startsWith("停不下（含越線）"), true);
  assert.equal(common.describeEvent({ type: "safety_brake", agent_id: "car-1", reason: "queue", tick: 4 }).label, `安全煞停（${common.WAIT_LABELS.queue}）`);
});

test("replay seeks through signal deltas, keyframes, and scene changes", () => {
  const source = new ReplaySource("signals");
  const red = { state: "red" }, green = { state: "green" };
  scene(source);
  frame(source, 0, [], [], { signals: { a: red, b: red } });
  frame(source, 4, [], [], { signals_delta: true, signals: { a: green } });
  frame(source, 8, [], [], { signals_delta: true });
  frame(source, 12, [], [], { signals_delta: true, signals: { b: null } });
  frame(source, 601, [], [], { signals: { b: green } });
  scene(source);
  frame(source, 602, [], [], { signals: { c: red } });
  frame(source, 606, [], [], { signals_delta: true });

  assert.deepEqual(source.frame(6).signals, { c: red });
  assert.deepEqual(source.frame(4).signals, { b: green });
  assert.deepEqual(source.frame(2).signals, { a: green, b: red });
  assert.deepEqual(source.frame(3).signals, { a: green });
  assert.deepEqual(source.frame(0).signals, { a: red, b: red });
  source.seek(0.6);
  assert.deepEqual(source.sample().observation.signals, { a: green, b: red });
});

test("AV interaction events are labelled, shown by default and name both the driver and the hazard", () => {
  const intrusion = common.describeEvent({ type: "interaction_intrusion", tick: 6, agent_id: "adj", other_id: "ego", predicted_intrusion_m: 0.146,
    inward_speed_mps: 0.759, decision_tick: 5 });
  assert.equal(intrusion.label, "預測側向侵入");
  assert.equal(intrusion.category, "swerve");
  assert.deepEqual(intrusion.ids, ["adj", "ego"]);
  assert.match(intrusion.detail, /adj ← ego.*0\.15 m.*0\.76 m\/s/u);
  assert.equal(common.matchesEventSearch(intrusion, "ego interaction_intrusion"), true);
  const perceived = common.describeEvent({ type: "interaction_perceived", tick: 13, agent_id: "ego", other_id: "lead" });
  assert.equal(perceived.label, "駕駛察覺並開始反應");
  assert.equal(perceived.category, "control");
  assert.equal(common.describeEvent({ type: "interaction_sidestep", tick: 20, agent_id: "ego", other_id: "side" }).category, "swerve");
});
