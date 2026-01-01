import assert from "node:assert/strict";
import test from "node:test";

import { createRedVehicleScenario } from "./corridor-red-vehicle-demo.mjs";
import { compileYellowCommitment } from "./corridor-yellow-commitment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const commitment = { reaction_s: 1, comfortable_deceleration_mps2: 3, max_red_carry_s: 1 };

function run({ enabled = true, entry = 49, arrivalTick = 20, yellowTicks = 15, blocked = false,
  evaluateOnEntry = false, isolated = false, entrySpeed = 5, queued = false, splitYellow = false } = {}) {
  const scenario = createRedVehicleScenario("compliant");
  if (enabled) scenario.manifest.closed_loop.yellow_commitment = { ...commitment, ...(evaluateOnEntry && { evaluate_on_entry: true }) };
  if (isolated) scenario.map.movements = scenario.map.movements.map(row => ({ ...row, conflict_movement_ids: [] }));
  scenario.arrivals = [{ ...scenario.arrivals[0], tick: arrivalTick, entry_front_s_m: entry, entry_speed_mps: entrySpeed, desired_mps: 5 }];
  if (queued) scenario.arrivals.unshift({ ...scenario.arrivals[0], id: "queue-head", tick: arrivalTick - 1,
    entry_speed_mps: 0, entry_front_s_m: 49 });
  const yellow = 21, red = yellow + yellowTicks;
  const phase = (state, tick, until_tick) => ({ signal_group_id: "major-signal", state, tick, until_tick, source: "synthetic" });
  const yellows = splitYellow ? [phase("yellow", yellow, yellow + 1), phase("yellow", yellow + 1, red)] : [phase("yellow", yellow, red)];
  scenario.signalIntervals = [phase("green", 0, yellow), ...yellows, phase("red", red, 100), phase("green", 100, 601)];
  if (blocked) scenario.closures = [{ lane_id: "east", tick: yellow, until_tick: 100, source: "synthetic" }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
  } while (!frame.done);
  return events;
}

test("yellow commitment reacts at onset and never grants a later arrival automatic passage", () => {
  const passage = events => events.find(event => event.type === "signal_pass");
  assert(passage(run({ enabled: false })).tick > 100);
  assert.equal(passage(run()).signal_state, "yellow");
  assert.equal(passage(run()).entry_source, "yellow_commitment");
  const short = run({ yellowTicks: 10 });
  assert.equal(passage(short).signal_state, "red");
  assert.equal(short.find(event => event.type === "vehicle_signal_violation").red_entry_source, "yellow_commitment");
  for (const settings of [{ arrivalTick: 22 }, { entry: 35 }, { blocked: true }]) {
    const events = run(settings);
    assert.equal(passage(events).entry_source, undefined);
    assert.equal(events.some(event => event.type === "vehicle_signal_violation"), false);
  }
});

test("a punctual entry with observed speed can evaluate the remaining yellow with ordinary admission protections", () => {
  const passage = events => events.find(event => event.type === "signal_pass" && event.agent_id === "motorcycle");
  const options = { arrivalTick: 22, evaluateOnEntry: true, isolated: true };
  assert(passage(run({ ...options, evaluateOnEntry: false })).tick > 100);
  const accepted = passage(run(options));
  assert.equal(accepted.signal_state, "yellow");
  assert.equal(accepted.entry_source, "yellow_commitment");
  assert.equal(accepted.yellow_decision_origin, "boundary_entry");
  assert.equal(passage(run({ ...options, splitYellow: true })).yellow_decision_origin, "boundary_entry");
  for (const variant of [{ blocked: true }, { isolated: false }, { arrivalTick: 36 }, { entrySpeed: 0.5 }, { queued: true }]) {
    const events = run({ ...options, ...variant });
    assert.equal(passage(events).yellow_decision_origin, undefined);
    assert.equal(events.some(event => event.type === "vehicle_signal_violation" && event.agent_id === "motorcycle"), false);
  }
});

test("yellow commitment does not read the comfort trait: min(scenario comfortable, capability) with or without a drawn comfort (D15 ruling 1b-H)", () => {
  const phase = (state, tick, until_tick) => ({ signal_group_id: "g", state, tick, until_tick });
  const decide = compileYellowCommitment(commitment, [phase("green", 0, 5), phase("yellow", 5, 10), phase("red", 10, 20)], 1e-8);
  const motion = { permits: new Map([["m", { groupId: "g" }]]), traffic: { signals: { g: { state: "yellow", tick: 5 } } }, tick: 5, dt: 1 };
  // Speed 10, 40 m to the line: stoppable at the scenario's 3 m/s2 (26.7 m) but not at a drawn comfort of 1 m/s2 (60 m).
  const agent = comfort => ({ id: "a", route: { transitions: [{ entry: 50, movementId: "m" }] }, speed: 10, tick: 5, profile: { braking: 5 },
    ...(comfort !== undefined && { comfortDecelMps2: comfort }) });
  const hasSpace = () => true;
  for (const comfort of [undefined, 5, 1, 0.5]) assert.equal(decide(agent(comfort), 10, motion, 1, hasSpace), null, `comfort ${comfort}`);
  // The capability still caps it: at 40 m, speed 10 and a 1.5 m/s2 capability the vehicle cannot stop and commits, whatever the trait.
  const weak = comfort => ({ ...agent(comfort), profile: { braking: 1.5 } });
  for (const comfort of [undefined, 5, 1]) assert.equal(decide(weak(comfort), 10, motion, 1, hasSpace)?.movement, "m", `weak ${comfort}`);
});
