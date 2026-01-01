import assert from "node:assert/strict";
import test from "node:test";
import { nativeCore } from "../physics/native-core.js";

import { compareResponse, createResponseScene as scene, sharedSection as section } from "./corridor-response-demo.mjs";
import { createPassingBayScene } from "./corridor-passing-bay-demo.mjs";
import { createNarrowRoadDemo } from "./corridor-narrow-road-demo.mjs";
import { createNarrowRescueReplay } from "./corridor-narrow-rescue-demo.mjs";
import { createRescuePriorityReplay } from "./corridor-rescue-priority-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const west = [0, 0, 8], east = [52, 0, 8];
const approachLength = 53 + Math.hypot(7, 2.5);

function arrival(id, side, type = "car") {
  const lanes = side === "west" ? ["west-in", "east-out"] : side === "east" ? ["east-in", "west-out"] : ["lower", "lower"];
  return { id, type, start_lane_id: lanes[0], end_lane_id: lanes[1], desired_mps: 9, entry_speed_mps: 8, entry_front_s_m: 46 };
}

test("native single-lane batches retain busy directions, clearance and independent rescue release", {
  skip: !nativeCore && "Set JUNCTION_NATIVE_CORE to the built addon",
}, () => {
  const rows = Float64Array.from([
    3, 1, 2, 0, 0, 0, 1, 2, 1, -1, 3, 5, 5, 0, 0,
    3, 0, 0, 0, 1, 1, 0, 2, 1, -1, 3, 5, 6, 1, 0.5,
    3, 0, 2, 0, 1, 1, 0, 2, 0, 16, 3, 5, 6, 1, 0.5,
  ]);
  const output = new Float64Array(12);
  nativeCore.planSingleLaneSections(rows, 20, output);
  assert.deepEqual([...output], [-1, 1, -1, 0, -1, -1, 20, 0, 1, 1, 16, 1]);
});

test("a controlled section drains current traffic and serves a ready ambulance before opening a new convoy", () => {
  const { events: control, result: reference, actions: controlActions } = createRescuePriorityReplay("ordinary");
  const { events: priority, result: changed, actions: priorityActions } = createRescuePriorityReplay("priority");
  assert.deepEqual(controlActions, priorityActions);
  const entries = events => events.filter(row => row.type === "single_lane_enter");
  assert.deepEqual(entries(control).map(row => row.agent_id), ["tow", "follower", "medic"]);
  assert.deepEqual(entries(priority).map(row => row.agent_id), ["tow", "medic", "follower"]);
  assert(entries(priority)[1].tick < entries(control)[2].tick);
  assert.equal(changed.exits.lower, reference.exits.lower);
  const chosen = priority.find(row => row.type === "single_lane_response_priority" && row.agent_id === "medic");
  assert.equal(chosen.movement_id, "westbound");
  assert.equal(chosen.response_role, "ambulance");
  const released = priority.find(row => row.type === "single_lane_phase" && row.movement_id === "westbound");
  assert(released.tick > chosen.tick + section.clearance_ticks);
});

test("an ambulance with a closed receiving lane cannot hold up the available direction", () => {
  const { events } = createRescuePriorityReplay("blocked-exit");
  const entries = events.filter(row => row.type === "single_lane_enter");
  assert.deepEqual(entries.map(row => row.agent_id), ["tow", "follower", "medic"]);
  assert(entries[1].tick < 160);
  assert(events.find(row => row.type === "single_lane_response_priority" && row.agent_id === "medic").tick >= 160);
});

test("an ambulance cannot enter a blocked section before the secondary wreck clears", () => {
  const { events, result } = createRescuePriorityReplay("second-crash");
  assert(result.block_tick < result.clear_tick);
  assert.equal(result.clear_tick - result.block_tick, 70);
  assert(events.some(row => row.type === "contact" && row.agent_ids.includes("tow")));
  assert.deepEqual(result.entries.map(row => row.agent_id), ["tow", "medic", "follower"]);
  assert(result.entries[1].tick >= result.clear_tick + section.clearance_ticks);
});

test("a responder cannot stop the opposite vehicle that has already crossed the setback line", () => {
  const model = scene();
  Object.assign(model.map.single_lane_sections[0], {
    control_source: "portable_signal", yield_setback_m: 9, exit_clearance_m: 10, response_priority_roles: ["ambulance"],
  });
  const world = new CorridorWorld();
  world.reset(model);
  const events = [];
  let dispatchTick, sawPriority = false;
  for (let tick = 1; tick <= 440; tick++) {
    const actions = { target_tick: tick };
    if (tick === 1) actions.arrivals = [{ ...arrival("ordinary", "west"), entry_front_s_m: 50 }];
    if (tick === dispatchTick) actions.arrivals = [{ ...arrival("medic", "east"), entry_front_s_m: 50, response_role: "ambulance" }];
    const frame = world.step(actions);
    events.push(...frame.events);
    const lead = frame.observation.agents.find(row => row.id === "ordinary" && row.lane_id === "west-in");
    if (dispatchTick === undefined && lead && lead.s_m + lead.length_m / 2 > approachLength - 9 + 1e-8) dispatchTick = tick + 1;
    sawPriority ||= frame.observation.single_lane_sections[0].priority_response?.agent_id === "medic";
  }
  const entries = events.filter(row => row.type === "single_lane_enter");
  const request = events.find(row => row.type === "single_lane_response_priority" && row.agent_id === "medic");
  assert(sawPriority && request.tick < entries[0].tick);
  assert.deepEqual(entries.map(row => row.agent_id), ["ordinary", "medic"]);
});

test("a responder stranded by an approach failure does not request priority", () => {
  const model = scene();
  model.map.single_lane_sections[0].response_priority_roles = ["ambulance"];
  const world = new CorridorWorld();
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [{ ...arrival("medic", "east"), response_role: "ambulance" }] });
  const failure = world.step({ target_tick: 2,
    arrivals: [arrival("ordinary", "west")],
    physics: { road_incidents: [{ id: "settlement", kind: "landslide", lane_ids: ["east-in"] }] } });
  assert.equal(failure.observation.agents.find(row => row.id === "medic").wait_reason, "road_failure");
  const events = [...failure.events, ...Array.from({ length: 160 }, (_, i) => world.step({ target_tick: 3 + i }).events).flat()];
  assert(!events.some(row => row.type === "single_lane_response_priority" && row.agent_id === "medic"));
  assert.deepEqual(events.filter(row => row.type === "single_lane_enter").map(row => row.agent_id), ["ordinary"]);
});

test("local rockfall reserves the taper through clearance without reporting a vehicle on the tracks", () => {
  const model = scene();
  Object.assign(model.map.single_lane_sections[0], { yield_setback_m: 9, response_priority_roles: ["ambulance"] });
  model.map.rail_crossings = [{ id: "ridge-crossing", movement_ids: ["eastbound", "westbound"],
    trains: [{ id: "train", warning_tick: 15, enter_tick: 20, exit_tick: 25 }] }];
  const world = new CorridorWorld();
  world.reset(model);
  const clearTick = 60;
  const events = [];
  for (let tick = 1; tick <= 260; tick++) {
    const actions = { target_tick: tick };
    if (tick === 1) {
      actions.arrivals = [{ ...arrival("medic", "east"), response_role: "ambulance" }];
      actions.physics = { road_incidents: [{ id: "medic", kind: "rockfall", lane_ids: ["west-in"],
        lane_ranges: [{ lane_id: "west-in", from_s_m: 55, to_s_m: 58 }] }] };
    }
    if (tick === clearTick) actions.physics = { cleared_road_incidents: ["medic"] };
    const frame = world.step(actions);
    events.push(...frame.events);
    if (tick < clearTick) {
      const ambulance = frame.observation.agents.find(row => row.id === "medic");
      assert(ambulance.s_m + ambulance.length_m / 2 <= approachLength - 9 + 1e-7);
    }
  }
  assert(events.some(row => row.type === "rail_crossing_train_enter"));
  assert.deepEqual(events.filter(row => row.type === "rail_crossing_train_conflict"), []);
  const entries = events.filter(row => row.type === "single_lane_enter");
  assert.deepEqual(entries.map(row => row.agent_id), ["medic"]);
  assert(entries[0].tick >= clearTick + section.clearance_ticks);
});

test("a vehicle committed to the approach taper is not a rail conflict before it reaches the protected connector", () => {
  const model = scene();
  model.map.single_lane_sections[0].yield_setback_m = 9;
  model.map.rail_crossings = [{ id: "ridge-crossing", movement_ids: ["eastbound", "westbound"],
    trains: [{ id: "train", warning_tick: 6, enter_tick: 8, exit_tick: 15 }] }];
  const world = new CorridorWorld();
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [{ ...arrival("approaching", "west"), entry_front_s_m: 50 }] });
  let before;
  for (let tick = 2; tick < 8; tick++) before = world.step({ target_tick: tick });
  const car = before.observation.agents.find(row => row.id === "approaching");
  const front = car.s_m + car.length_m / 2;
  assert.equal(car.lane_id, "west-in");
  assert(front > approachLength - 9 && front < approachLength);
  const during = world.step({ target_tick: 8 });
  assert(during.events.some(row => row.type === "rail_crossing_train_enter"));
  assert.deepEqual(during.events.filter(row => row.type === "rail_crossing_train_conflict"), []);
});

test("response priority requires a list of unique, recognized emergency roles", () => {
  const model = scene();
  const narrow = model.map.single_lane_sections[0];
  for (const roles of [["tow_truck"], ["ambulance", "ambulance"], [], "ambulance"]) {
    narrow.response_priority_roles = roles;
    assert.throws(() => new CorridorWorld().reset(model), /response priority/i);
  }
});

test("an uncontrolled slope grants rescue priority only after the opposing driver reacts and while the road is clear", () => {
  const modes = ["inactive", "warned", "unaware", "late", "siren-only", "blocked"];
  for (const mode of modes) {
    const { result: { entries, exits, priority, ready_tick, activation_tick, reopen_tick, footprints } } = createNarrowRescueReplay(mode);
    assert.deepEqual(entries.map(event => event.agent_id), mode === "warned" ? ["near", "far"] : ["far", "near"], mode);
    assert.deepEqual(Object.keys(exits).sort(), ["far", "near"], mode);
    assert.equal(footprints.swept_actors.overlapping_intervals, 0, mode);
    assert.equal(footprints.swept_actors.inconclusive_intervals, 0, mode);
    if (mode === "warned") {
      assert(ready_tick && priority && ready_tick <= priority.tick && priority.tick < entries[0].tick);
      assert.equal(priority.priority_basis, "driver_yield");
      assert.deepEqual(priority.yielding_agent_ids, ["far"]);
    } else {
      assert.equal(priority, null, mode);
      if (mode === "siren-only") assert(ready_tick !== null);
      if (mode === "late") assert(entries[0].tick < activation_tick);
      if (mode === "blocked") assert(entries[1].tick > reopen_tick);
    }
  }
});

test("uphill priority only chooses the next direction and lets a downhill car already on the slope clear", () => {
  const expected = [["slope-neutral", ["near", "far"]], ["slope-uphill", ["far", "near"]], ["slope-occupied", ["near", "far"]]];
  for (const [variant, order] of expected) {
    const scenario = createNarrowRoadDemo(variant);
    const world = new CorridorWorld();
    const initial = world.reset(scenario);
    if (variant !== "slope-neutral") assert.equal(initial.single_lane_sections[0].priority_movement_id, "eastbound");
    const entries = [];
    for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
      const frame = world.step();
      entries.push(...frame.events.filter(row => row.type === "single_lane_enter"));
      const [a, b] = frame.observation.agents;
      if (a && b) assert(!footprintsOverlap(footprint(a), footprint(b)), `overlap at ${variant} tick ${tick}`);
    }
    assert.deepEqual(entries.map(row => row.agent_id), order);
    if (variant === "slope-occupied") assert(entries[0].tick < scenario.arrivals[0].tick);
  }
});

test("rejects uphill priority on flat geometry and on actively controlled sections", () => {
  const flat = createNarrowRoadDemo("meeting");
  flat.map.single_lane_sections[0].priority_rule = "uphill";
  assert.throws(() => new CorridorWorld().reset(flat), /uphill priority.*slope/i);
  const controlled = createNarrowRoadDemo("slope-uphill");
  Object.assign(controlled.map.single_lane_sections[0], { control_source: "flagger", yield_setback_m: 0 });
  assert.throws(() => new CorridorWorld().reset(controlled), /uphill priority.*uncontrolled/i);
});

test("uphill priority follows elevation regardless of configuration order and rejects a section with a crest", () => {
  const model = createNarrowRoadDemo("slope-uphill");
  model.map.single_lane_sections[0].movement_ids.reverse();
  assert.equal(new CorridorWorld().reset(model).single_lane_sections[0].priority_movement_id, "eastbound");
  for (const movement of model.map.movements) movement.path_m.splice(1, 0, [26, 0, 18]);
  assert.throws(() => new CorridorWorld().reset(model), /uphill priority.*slope/i);
});

test("opposing drivers can use the passing bay together and wait outside when their receiving side is blocked", () => {
  for (const variant of ["clear", "blocked"]) {
    const model = createPassingBayScene(variant);
    const world = new CorridorWorld();
    world.reset(model);
    let paired = false;
    let firstEastboundEntry;
    let completed = 0;
    for (let tick = 1; tick <= model.manifest.duration_ticks; tick++) {
      const { observation, events } = world.step();
      const bodies = observation.agents.map(footprint);
      for (const [index, body] of bodies.entries()) {
        assert(bodies.slice(index + 1).every(other => !footprintsOverlap(body, other)), `footprint overlap at ${variant} tick ${tick}`);
      }
      paired ||= ["bay-east", "bay-west"].every(lane_id => observation.agents.some(row => row.lane_id === lane_id && row.id !== "bay-obstruction"));
      firstEastboundEntry ??= events.find(event => event.type === "single_lane_enter" && event.agent_id === "eastbound")?.tick;
      completed += events.filter(event => event.type === "despawn" && event.reason === "route_completed").length;
    }
    assert.equal(completed, 2);
    assert.equal(paired, variant === "clear");
    assert.equal(firstEastboundEntry >= 240, variant === "blocked");
  }
});

test("an articulated truck cannot enter a narrow section when its downstream bay ends before it can clear", () => {
  const model = createPassingBayScene("clear", 33);
  model.arrivals = [{ ...model.arrivals[0], type: "articulated_vehicle" }];
  const world = new CorridorWorld();
  world.reset(model);
  const frames = Array.from({ length: 200 }, () => world.step());
  assert(!frames.some(frame => frame.events.some(row => row.type === "single_lane_enter")));
  assert.equal(frames.at(-1).observation.agents[0].lane_id, "west-in");
  assert(Math.hypot(...frames.at(-1).observation.agents[0].velocity_mps) < 1e-7);
  model.arrivals[0].type = "car";
  world.reset(model);
  const carEvents = Array.from({ length: 450 }, () => world.step().events).flat();
  assert.deepEqual(carEvents.filter(event => event.type === "single_lane_enter").map(event => event.section_id), ["west", "east"]);
});

test("uncontrolled narrow approaches let the nearer car commit while oncoming traffic waits clear of the taper", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const model = scene();
  Object.assign(model.map.single_lane_sections[0], { control_source: "uncontrolled", yield_setback_m: 9, approach_distance_m: 25 });
  const world = new CorridorWorld();
  world.reset(model);
  let frame = world.step({ target_tick: 1, arrivals: [
    { ...arrival("far", "west"), entry_front_s_m: 39 }, { ...arrival("near", "east"), entry_front_s_m: 49 },
  ] });
  const entries = [];
  let waited = false;
  for (let tick = 2; tick <= 500; tick++) {
    frame = world.step({ target_tick: tick });
    entries.push(...frame.events.filter(row => row.type === "single_lane_enter"));
    const [a, b] = frame.observation.agents;
    if (a && b) assert(!footprintsOverlap(footprint(a), footprint(b)), `vehicle overlap at tick ${tick}`);
    const waiting = frame.observation.agents.find(row => row.id === "far" && row.wait_reason === "single_lane_yield");
    if (waiting) {
      waited = true;
      assert(waiting.s_m + waiting.length_m / 2 <= approachLength - 9 + 1e-7);
    }
  }
  assert(waited);
  assert.deepEqual(entries.map(row => row.agent_id), ["near", "far"]);
  assert(entries.every(row => row.control_source === "uncontrolled"));
  if (batches) assert(batches.mock.callCount() > 0, "the taper and shared section should use the native road batch");
});

test("a wreck in the approach taper continues to reserve the uncontrolled narrow road until clearance", () => {
  const model = scene();
  Object.assign(model.map.single_lane_sections[0], { control_source: "uncontrolled", yield_setback_m: 9 });
  const world = new CorridorWorld();
  world.reset(model);
  let frame = world.step({ target_tick: 1, arrivals: [arrival("wreck", "west")] });
  let car = frame.observation.agents[0];
  while (car.s_m + car.length_m / 2 <= approachLength - 6) {
    frame = world.step({ target_tick: frame.observation.tick + 1 });
    car = frame.observation.agents[0];
  }
  assert.equal(car.lane_id, "west-in");
  assert(car.s_m + car.length_m / 2 < approachLength);
  const blockedAt = frame.observation.tick + 1;
  frame = world.step({ target_tick: blockedAt, arrivals: [arrival("opposing", "east")],
    physics: { disabled: [{ agent_id: car.id, position_m: car.position_m, yaw_rad: car.yaw_rad }] } });
  for (let tick = blockedAt + 1; tick < blockedAt + 100; tick++) {
    frame = world.step({ target_tick: tick });
    assert(!frame.events.some(row => row.type === "single_lane_enter"));
  }
  assert.equal(frame.observation.agents.find(row => row.id === "opposing").wait_reason, "single_lane_yield");
  world.step({ target_tick: blockedAt + 100, physics: { cleared: ["wreck"] } });
  const entries = Array.from({ length: 150 }, (_, index) => world.step({ target_tick: blockedAt + 101 + index }).events)
    .flat().filter(row => row.type === "single_lane_enter");
  assert.deepEqual(entries.map(row => row.agent_id), ["opposing"]);
});

test("after an incident hold, flaggers admit convoys and wait for the last rear and clearance time", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  const entries = [], exits = [], occupancy = new Map(), roles = new Map();
  const stop = { id: "slope", kind: "landslide", lane_ids: ["east-out", "west-out"] };
  for (let tick = 1; tick <= 700; tick++) {
    let arrivals = [];
    if (tick === 1) arrivals = [arrival("ordinary", "lower"), arrival("police", "west"),
      { ...arrival("tow", "east", "heavy_vehicle"), response_role: "tow_truck", response_to: "slope" }];
    if (tick === 20) arrivals = [arrival("w2", "west", "motorcycle"),
      { ...arrival("ambulance", "east"), response_role: "ambulance", response_to: "slope" }];
    if (tick === 40) arrivals = [arrival("w3", "west"), arrival("e3", "east")];
    const physics = tick === 1 ? { road_incidents: [stop] } : tick === 51 ? { cleared_road_incidents: ["slope"] } : undefined;
    const frame = world.step({ target_tick: tick, arrivals, ...(physics && { physics }) });
    exits.push(...frame.boundary.exited);
    entries.push(...frame.events.filter(event => event.type === "single_lane_enter"));
    for (const row of frame.observation.agents) if (row.response_role) roles.set(row.id, [row.response_role, row.response_to]);
    const onSection = frame.observation.agents.filter(row => {
      if (row.id === "ordinary") return false;
      const half = row.length_m / 2;
      if (row.movement_id) return true;
      return row.lane_id.endsWith("-in") ? row.s_m + half > approachLength + 1e-6 : row.s_m - half < -1e-6;
    });
    occupancy.set(tick, onSection.map(row => row.id));
    assert(new Set(onSection.map(row => Math.cos(row.yaw_rad) > 0)).size <= 1, `opposing footprints at tick ${tick}`);
  }
  assert.equal(exits.length, 7);
  assert.deepEqual(roles.get("tow"), ["tow_truck", "slope"]);
  assert.deepEqual(roles.get("ambulance"), ["ambulance", "slope"]);
  assert.equal(entries.length, 6);
  assert(entries.every(row => row.tick >= 51 && row.control_source === "flagger"));
  assert(entries.some((row, i) => i > 0 && row.movement_id === entries[i - 1].movement_id &&
    occupancy.get(row.tick - 1).includes(entries[i - 1].agent_id)));
  const oldBatch = new Set();
  for (const [index, event] of entries.entries()) {
    if (index > 0 && entries[index - 1].movement_id !== event.movement_id) {
      for (let tick = event.tick - section.clearance_ticks; tick < event.tick; tick++) {
        assert(!occupancy.get(tick).some(id => oldBatch.has(id)), `last rear was still on section at tick ${tick}`);
      }
      oldBatch.clear();
    }
    oldBatch.add(event.agent_id);
  }
});

test("incident response replay activates flaggers after patrol arrives and preserves response identities", () => {
  const { control, secondary } = compareResponse();
  for (const run of [control, secondary]) {
    assert.equal(run.reopening, run.exits.patrol + 1);
    assert.deepEqual(new Set(run.dispatch.map(row => row.response_role)), new Set(["police", "tow_truck", "ambulance", "fire_engine"]));
    assert(run.entries.every(row => row.tick >= run.reopening));
  }
  assert.equal(secondary.clearance - secondary.blockage, 70);
  assert.equal(secondary.exits["ordinary-ground"], control.exits["ordinary-ground"]);
  assert.equal(secondary.removed, 1);
});

test("refuses a single-lane group without opposite coincident three-dimensional paths", () => {
  const model = scene();
  model.map.movements[1].path_m = [east, [26, 1, 8], west];
  assert.throws(() => new CorridorWorld().reset(model), /single.lane.*path/i);
});

test("a disabled response truck closes the shared neck to both directions until it is cleared", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  const tow = { ...arrival("tow", "west", "heavy_vehicle"), response_role: "tow_truck", response_to: "slope" };
  assert.throws(() => world.step({ target_tick: 1, arrivals: [{ ...tow, response_role: "unsupported" }] }), /response vehicle/i);
  let frame = world.step({ target_tick: 1, arrivals: [tow] });
  while (!frame.observation.agents.some(row => row.id === "tow" && row.movement_id === "eastbound" && row.s_m > 20)) {
    frame = world.step({ target_tick: frame.observation.tick + 1 });
  }
  const actor = frame.observation.agents[0];
  const tick = frame.observation.tick + 1;
  const disabled = world.step({ target_tick: tick,
    arrivals: [arrival("follower", "west"), { ...arrival("ambulance", "east"), response_role: "ambulance", response_to: "slope" }],
    physics: { contacts: [{ kind: "object", agent_ids: ["tow", "workzone-debris"], position_m: actor.position_m,
      contact_time_ns: frame.observation.time_ns, relative_speed_mps: 4 }],
    disabled: [{ agent_id: "tow", position_m: actor.position_m, yaw_rad: actor.yaw_rad }] } });
  assert(disabled.events.some(row => row.type === "contact" && row.agent_ids.includes("tow")));
  assert.equal(disabled.observation.agents.find(row => row.id === "tow").response_role, "tow_truck");
  assert.equal(disabled.observation.single_lane_sections[0].permitted_movement_id, null);
  const clearTick = tick + 70;
  for (let next = tick + 1; next < clearTick; next++) {
    frame = world.step({ target_tick: next });
    assert(!frame.events.some(row => row.type === "single_lane_enter"));
    assert(!frame.boundary.exited.length);
  }
  const clear = world.step({ target_tick: clearTick, physics: { cleared: ["tow"] } });
  assert.deepEqual(clear.boundary.removed.map(row => row.id), ["tow"]);
  assert.equal(clear.observation.single_lane_sections[0].permitted_movement_id, null);
  const entries = [];
  for (let next = clearTick + 1; next <= clearTick + 340; next++) {
    entries.push(...world.step({ target_tick: next }).events.filter(row => row.type === "single_lane_enter"));
  }
  assert.deepEqual(entries.map(row => row.agent_id).sort(), ["ambulance", "follower"]);
  assert(entries.every(row => row.tick >= clearTick + section.clearance_ticks));
});
