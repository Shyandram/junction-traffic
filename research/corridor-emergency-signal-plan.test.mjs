import assert from "node:assert/strict";
import test from "node:test";

import { compileEmergencySignalPlan } from "./corridor-emergency-signal-plan.mjs";

const row = { id: "main", signal_group_ids: ["east", "north", "walk"],
  yellow_ticks: 2, all_red_ticks: 2, recovery_all_red_ticks: 2 };
const eastRequest = { agentId: "medic", movementId: "east-through", phase: "approaching" };
const northRequest = { agentId: "engine", movementId: "north-through", phase: "approaching" };
const eastOrdinary = { east: { state: "green" }, north: { state: "red" }, walk: { state: "red" } };
const northOrdinary = { east: { state: "red" }, north: { state: "green" }, walk: { state: "green" } };

function fixture() {
  return {
    map: {
      signal_groups: [
        { id: "east", movement_ids: ["east-through"] },
        { id: "north", movement_ids: ["north-through"] },
        { id: "walk", movement_ids: [] },
      ],
      crosswalks: [{ id: "east-crossing", signal_group_id: "walk", conflict_movement_ids: ["east-through"] }],
    },
    permits: new Map([
      ["east-through", { groupId: "east", conflicts: new Set(["north-through"]) }],
      ["north-through", { groupId: "north", conflicts: new Set(["east-through"]) }],
    ]),
  };
}

function runner(config = fixture(), ordinary = () => northOrdinary) {
  const plan = compileEmergencySignalPlan([row], config);
  let states;
  let signals = ordinary(0);
  return (tick, requests, options = {}) => {
    const result = plan.step(states, { tick, requests, signals, occupiedMovements: new Set(), blockedCrossings: new Set(),
      occupiedCrosswalks: new Set(), ...options });
    states = result.states;
    signals = { ...ordinary(tick), ...Object.fromEntries(result.overrides) };
    const colors = Object.fromEntries(Object.entries(signals).map(([id, { state }]) => [id, state]));
    return { ...result, colors, phase: result.observations[0]?.phase };
  };
}

test("emergency transfer waits for configured yellow, all red, and whole body and walking clearance", () => {
  const step = runner();
  const noRequest = step(1, []);
  assert.equal(noRequest.overrides.size, 0);
  const yellow = step(2, [eastRequest]);
  assert.equal(yellow.phase, "yellow");
  assert.deepEqual(yellow.colors, { east: "red", north: "yellow", walk: "red" });
  assert.equal(yellow.overrides.get("north").source, "emergency_signal_preemption");
  assert.equal(step(3, [eastRequest]).phase, "yellow");
  assert.equal(step(4, [eastRequest]).phase, "all_red");
  assert.equal(step(5, [eastRequest]).phase, "all_red");
  const occupiedMovements = new Map([["north-through", new Set(["tail"])]]);
  assert.equal(step(6, [eastRequest], { occupiedMovements }).phase, "all_red");
  assert.equal(step(7, [eastRequest], { occupiedCrosswalks: new Set(["east-crossing"]) }).phase, "all_red");
  assert.equal(step(8, [eastRequest], { blockedCrossings: new Set(["east-through"]) }).phase, "all_red");
  const granted = step(9, [eastRequest]);
  assert.equal(granted.phase, "granted");
  assert.deepEqual(granted.colors, { east: "green", north: "red", walk: "red" });
  assert.deepEqual(granted.observations[0], { controller_id: "main", agent_id: "medic", movement_id: "east-through",
    signal_group_id: "east", phase: "granted", phase_started_tick: 9,
    command_overrides: { east: "green", north: "red", walk: "red" } });
});

test("a committed responder retains its green, then recovery waits for clearance and rejoins the current ordinary phase", () => {
  const step = runner(fixture(), tick => tick < 5 ? northOrdinary : eastOrdinary);
  for (let tick = 1; tick < 5; tick++) step(tick, [eastRequest]);
  assert.equal(step(5, [eastRequest]).phase, "granted");
  assert.equal(step(6, [northRequest, { ...eastRequest, phase: "committed" }]).phase, "granted");
  assert.deepEqual(step(7, [northRequest], { occupiedMovements: new Set(["east-through"]) }).colors,
    { east: "yellow", north: "red", walk: "red" });
  assert.equal(step(8, [northRequest]).phase, "release_yellow");
  assert.equal(step(9, [northRequest]).phase, "recovery_all_red");
  assert.equal(step(10, [northRequest]).phase, "recovery_all_red");
  assert.equal(step(11, [northRequest], { occupiedMovements: new Set(["east-through"]) }).phase, "recovery_all_red");
  const resumed = step(12, [northRequest]);
  assert.equal(resumed.phase, undefined);
  assert.equal(resumed.overrides.size, 0);
  assert.deepEqual(resumed.colors, { east: "green", north: "red", walk: "red" });
  assert.equal(step(13, [northRequest]).phase, "yellow");
});

test("a canceled request finishes clearance and skips the green grant", () => {
  const step = runner();
  assert.equal(step(1, [eastRequest, northRequest]).observations[0].agent_id, "medic");
  assert.equal(step(2, []).phase, "yellow");
  assert.equal(step(3, [northRequest]).phase, "all_red");
  assert.equal(step(4, [northRequest]).phase, "all_red");
  assert.equal(step(5, [northRequest]).overrides.size, 0);
  assert.equal(step(6, [northRequest]).observations[0].agent_id, "engine");
});

test("priority waits for positively confirmed all red and pedestrian protection inputs", () => {
  const step = runner();
  for (let tick = 1; tick < 5; tick++) step(tick, [eastRequest]);
  assert.equal(step(5, [eastRequest], { occupiedCrosswalks: undefined }).phase, "all_red");
  assert.equal(step(6, [eastRequest], { occupiedMovements: undefined }).phase, "all_red");
  assert.equal(step(7, [eastRequest], { signals: northOrdinary }).phase, "all_red");
  assert.equal(step(8, [eastRequest]).phase, "all_red");
  assert.equal(step(9, [eastRequest]).phase, "granted");

  const unknown = runner(fixture(), () => ({ ...northOrdinary, north: { state: "unknown" } }));
  assert.equal(unknown(1, [eastRequest]).overrides.size, 0);
});

test("an already-red junction starts clearance directly and keeps unrelated signals on schedule", () => {
  const red = runner(fixture(), () => ({ east: { state: "red" }, north: { state: "red" }, walk: { state: "red" },
    nearby: { state: "green" } }));
  assert.equal(red(1, [eastRequest]).phase, "all_red");
  assert.equal(red(2, [eastRequest]).phase, "all_red");
  const granted = red(3, [eastRequest]);
  assert.equal(granted.phase, "granted");
  assert.equal(granted.colors.nearby, "green");
  assert.equal(granted.overrides.has("nearby"), false);
});

test("compilation rejects a signal group that is external, under another controller, or unsafe to change together", () => {
  const config = fixture();
  const plan = compileEmergencySignalPlan([row], config);
  assert.deepEqual([...plan.byMovement], [["east-through", "main"], ["north-through", "main"]]);
  assert.equal(compileEmergencySignalPlan(undefined, config), null);
  assert.equal(compileEmergencySignalPlan([], config), null);
  assert.throws(() => compileEmergencySignalPlan([row], { ...config, externalSignalGroupIds: ["east"] }), /external/i);
  assert.throws(() => compileEmergencySignalPlan([row], { ...config, railSignalGroupIds: new Set(["north"]) }), /rail/i);
  assert.throws(() => compileEmergencySignalPlan([row], { ...config, signalFaults: [{ signal_group_id: "east" }] }), /fault/i);
  assert.throws(() => compileEmergencySignalPlan([row, { ...row, id: "other" }], config), /overlap/i);
  assert.throws(() => compileEmergencySignalPlan([{ ...row, signal_group_ids: ["east", "walk"] }], config), /conflict/i);
  assert.throws(() => compileEmergencySignalPlan([{ ...row, signal_group_ids: ["east", "north"] }], config), /crosswalk/i);

  const mixed = fixture();
  mixed.map.crosswalks[0].signal_group_id = "north";
  assert.throws(() => compileEmergencySignalPlan([row], mixed), /vehicle and pedestrian/i);

  const conflictsWithinGroup = fixture();
  conflictsWithinGroup.map.signal_groups[0].movement_ids.push("north-through");
  conflictsWithinGroup.map.signal_groups.splice(1, 1);
  conflictsWithinGroup.permits.get("north-through").groupId = "east";
  assert.throws(() => compileEmergencySignalPlan([{ ...row, signal_group_ids: ["east", "walk"] }], conflictsWithinGroup), /conflict/i);
});
