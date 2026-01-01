import assert from "node:assert/strict";
import test from "node:test";

import { advanceEmergencyResponse, compileEmergencyResponse, prepareEmergencyUpdates } from "./corridor-emergency-response.mjs";

const driver = { id: "driver", type: "car", position_m: [0, 0, 0], yaw_rad: 0 };
const ambulance = { id: "medic", type: "car", response_role: "ambulance", position_m: [-30, 0, 0] };
const roles = new Map([["driver", undefined], ["medic", "ambulance"], ["tow", "tow_truck"]]);
const warningsOn = { agent_id: "medic", active: true, siren: true, lights: true };
const warningsOff = { agent_id: "medic", active: false, siren: false, lights: false };

function tick(config, previous, number, rows, actors = [driver, ambulance], hooks) {
  const events = [];
  const updates = prepareEmergencyUpdates(rows, roles, config);
  const state = advanceEmergencyResponse(config, previous, updates, actors, number, events, hooks);
  return { state, events };
}

test("omitted emergency response does not take actions or track warnings", () => {
  const config = compileEmergencyResponse(undefined);
  assert.equal(config, null);
  assert.deepEqual(tick(config, null, 1), { state: null, events: [] });
  assert.throws(() => prepareEmergencyUpdates([warningsOn], roles, config), /emergency_response/);
});

test("emergency signal updates require eligible roles and unique complete boolean snapshots", () => {
  const config = compileEmergencyResponse({});
  for (const agent_id of ["driver", "tow", "missing"]) {
    assert.throws(() => prepareEmergencyUpdates([{ ...warningsOn, agent_id }], roles, config), /emergency_signals/);
  }
  for (const invalid of [null, { ...warningsOn, lights: undefined }, { ...warningsOn, active: 1 }, { ...warningsOn, active: false }]) {
    assert.throws(() => prepareEmergencyUpdates([invalid], roles, config), /emergency_signals/);
  }
  assert.throws(() => prepareEmergencyUpdates([warningsOn, warningsOn], roles, config), /emergency_signals/);
  for (const responseRole of ["police", "ambulance", "fire_engine", "engineering_rescue", "hazmat_response"]) {
    assert.deepEqual(prepareEmergencyUpdates([warningsOn], new Map([["medic", responseRole]]), config).get("medic"), warningsOn);
  }
});

test("invalid emergency response parameters cannot silently change driver traits", () => {
  for (const value of [null, { auditory_range_m: -1 }, { visual_range_m: Infinity }, { signal_preemption: 0 },
    { default_reaction_ticks: 1.5 }, { driver_profiles: [{ agent_id: "driver", complies: null }] },
    { driver_profiles: [{ agent_id: "driver" }, { agent_id: "driver" }] }]) {
    assert.throws(() => compileEmergencyResponse(value), /emergency_response/);
  }
});

test("drivers acknowledge the warning once and become ready after their configured delay", () => {
  const config = compileEmergencyResponse({ default_reaction_ticks: 7,
    driver_profiles: [{ agent_id: "driver", reaction_ticks: 2 }] });
  const first = tick(config, null, 8, [warningsOn]);
  assert.deepEqual(first.state.awareness.get("driver").get("medic"),
    { heard: true, seen: false, noticed_tick: 8, ready_tick: 10, complies: true });
  assert.deepEqual(first.events.map(event => event.type), ["emergency_signal_changed", "emergency_warning_noticed"]);
  assert.equal(first.state.readyByDriver.has("driver"), false);
  const second = tick(config, first.state, 9);
  assert.deepEqual(second.events, []);
  assert.equal(second.state.readyByDriver.has("driver"), false);
  const third = tick(config, second.state, 10);
  assert.deepEqual(third.state.readyByDriver.get("driver"), ["medic"]);
  assert.deepEqual(third.events.map(event => event.type), ["emergency_driver_ready"]);
  assert.deepEqual(tick(config, third.state, 11).events, []);
});

test("a driver can notice a warning and decline yielding", () => {
  const config = compileEmergencyResponse({ driver_profiles: [{ agent_id: "driver", complies: false }] });
  const { state, events } = tick(config, null, 1, [warningsOn]);
  assert.equal(state.awareness.get("driver").get("medic").complies, false);
  assert.equal(state.readyByDriver.has("driver"), false);
  assert.deepEqual(events.map(event => event.type), ["emergency_signal_changed", "emergency_warning_noticed"]);
});

test("range, elevation, occlusion and individual senses bound warning detection", () => {
  const config = compileEmergencyResponse({ auditory_range_m: 50, visual_range_m: 20,
    driver_profiles: [{ agent_id: "driver", hearing: false }] });
  const front = { ...ambulance, position_m: [15, 0, 0] };
  const variant = (source, hooks) => tick(config, null, 1, [warningsOn], [driver, source], hooks).state;
  assert.equal(variant(front).awareness.get("driver").get("medic").seen, true);
  assert.equal(variant(front, { visible: () => false }).awareness.size, 0);
  assert.equal(variant({ ...front, position_m: [21, 0, 0] }).awareness.size, 0);
  assert.equal(variant(ambulance).awareness.size, 0);

  const siren = { ...warningsOn, lights: false };
  const audible = (position_m, hooks) => tick(compileEmergencyResponse({ auditory_range_m: 50 }), null, 1, [siren],
    [driver, { ...ambulance, position_m }], hooks).state;
  assert.equal(audible([-49, 0, 0]).awareness.get("driver").get("medic").heard, true);
  assert.equal(audible([-51, 0, 0]).awareness.size, 0);
  assert.equal(audible([-35, 0, 4]).awareness.size, 0);
  assert.equal(audible([-49, 0, 0], { audible: () => false }).awareness.size, 0);
});

test("deactivation clears pending reactions and a new warning starts a new delay", () => {
  const config = compileEmergencyResponse({ default_reaction_ticks: 2 });
  const start = tick(config, null, 1, [warningsOn]);
  const stopped = tick(config, start.state, 2, [warningsOff]);
  assert.equal(stopped.state.awareness.size, 0);
  assert.deepEqual(stopped.state.signals.get("medic"), warningsOff);
  assert.deepEqual(stopped.events.map(event => event.type), ["emergency_signal_changed", "emergency_warning_cleared"]);
  const restarted = tick(config, stopped.state, 3, [warningsOn]);
  assert.equal(restarted.state.readyByDriver.size, 0);
  assert.equal(restarted.state.awareness.get("driver").get("medic").ready_tick, 5);
});

test("an active assignment without warnings does not trigger a reaction", () => {
  const config = compileEmergencyResponse({ signal_preemption: false });
  const silent = { ...warningsOff, active: true };
  const { state, events } = tick(config, null, 1, [silent]);
  assert.deepEqual(state.signals.get("medic"), silent);
  assert.equal(state.awareness.size, 0);
  assert.equal(state.readyByDriver.size, 0);
  assert.deepEqual(events.map(event => event.type), ["emergency_signal_changed"]);
  assert.equal(config.signal_preemption, false);
});

test("warning lights alone are noticed but do not trigger yielding", () => {
  const config = compileEmergencyResponse({});
  const actors = [driver, { ...ambulance, position_m: [15, 0, 0] }];
  const lights = tick(config, null, 1, [{ ...warningsOn, siren: false }], actors);
  assert.equal(lights.state.awareness.get("driver").get("medic").seen, true);
  assert.equal(lights.state.readyByDriver.size, 0);
  const siren = tick(config, lights.state, 2, [warningsOn], actors);
  assert.deepEqual(siren.state.readyByDriver.get("driver"), ["medic"]);
  assert.deepEqual(siren.events.map(event => event.type), ["emergency_signal_changed", "emergency_driver_ready"]);
});

test("scheduled responders carry warning state into entry and can be pruned at exit", () => {
  const config = compileEmergencyResponse({});
  const waiting = tick(config, null, 1, [warningsOn], [driver]);
  assert.deepEqual(waiting.state.signals.get("medic"), warningsOn);
  assert.equal(waiting.state.awareness.size, 0);
  const entered = tick(config, waiting.state, 2);
  assert.deepEqual(entered.state.readyByDriver.get("driver"), ["medic"]);
  const ended = tick(config, entered.state, 3, undefined, [driver], { signalIds: new Set() });
  assert.equal(ended.state.signals.size, 0);
  assert.equal(ended.state.awareness.size, 0);
});

test("vanished warnings clear and are ordered deterministically across simultaneous sources", () => {
  const config = compileEmergencyResponse({});
  const police = { ...ambulance, id: "a-police", response_role: "police" };
  const known = new Map([...roles, [police.id, police.response_role]]);
  const rows = [warningsOn, { ...warningsOn, agent_id: police.id }];
  const run = (updates, actors) => {
    const events = [];
    const state = advanceEmergencyResponse(config, null, prepareEmergencyUpdates(updates, known, config), actors, 1, events);
    return { state, events };
  };
  const start = run(rows, [ambulance, police, driver]);
  assert.deepEqual(start, run([...rows].reverse(), [driver, police, ambulance]));
  assert.deepEqual(start.state.readyByDriver.get("driver"), ["a-police", "medic"]);
  const end = tick(config, start.state, 2, undefined, [driver]);
  assert.equal(end.state.awareness.size, 0);
  assert.deepEqual(end.events.map(event => event.emergency_agent_id), ["a-police", "medic"]);
});
