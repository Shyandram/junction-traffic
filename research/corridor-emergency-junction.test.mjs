import assert from "node:assert/strict";
import test from "node:test";
import { planEmergencyJunctions } from "./corridor-emergency-junction.mjs";

const permits = new Map([
  ["east", { groupId: "east-head", conflicts: new Set(["north"]) }],
  ["north", { groupId: "north-head", conflicts: new Set() }],
  ["west", { groupId: "west-head", conflicts: new Set(["south"]) }],
  ["south", { conflicts: new Set(["west"]) }],
]);

function approach(id, movementId, position, options) {
  return {
    id, position, tick: 0, responding: true, warnings: true, profile: { length: 6 },
    route: { transitions: [{ movementId, entry: 100, exit: 120 }] },
    ...options,
  };
}

function plan(agents, options, movements = permits) {
  return planEmergencyJunctions(agents, movements, {
    lookahead: 20, tolerance: 1e-8, isActive: agent => agent.responding,
    canOverrideRed: agent => agent.responding && agent.warnings,
    canRequest: () => true, ...options,
  });
}

test("requests apply to an eligible responder and its next signal-controlled approach", () => {
  const queued = approach("queued", "east", 96, { blocked: true });
  const inactive = approach("inactive", "east", 96, { responding: false });
  const farAway = approach("far", "east", 76);
  const secondSignal = approach("second", "east", 96, {
    route: { transitions: [{ movementId: "south", entry: 100, exit: 101 }, { movementId: "east", entry: 105, exit: 120 }] },
  });
  const boundary = approach("boundary", "east", 77);
  const options = { canRequest: agent => !agent.blocked };
  const unavailable = plan([queued, inactive, farAway, secondSignal], options);
  assert.equal(unavailable.holds("ordinary", "north"), false);
  for (const agent of [queued, inactive, farAway, secondSignal]) assert.equal(unavailable.allowsRed(agent.id, "east"), false);
  const ready = plan([queued, inactive, farAway, secondSignal, boundary], options);
  assert.deepEqual(ready.requestFor("boundary", "east"), { agentId: "boundary", movementId: "east", phase: "approaching", distance: 20 });
  assert.equal(ready.allowsRed("boundary", "east"), true);
});

test("requesting traffic to yield does not itself authorize red entry", () => {
  const priority = plan([approach("responder", "north", 94, { warnings: false })]);
  assert.equal(priority.requestFor("responder", "north")?.phase, "approaching");
  assert.equal(priority.holds("car", "east"), true);
  assert.equal(priority.holds("car", "west"), false);
  assert.equal(priority.allowsRed("responder", "north"), false);
  assert.equal(priority.allowsRed("car", "north"), false);
});

test("arbitration is deterministic across asymmetric conflicts and independent of agent iteration order", () => {
  const contenders = [approach("later", "north", 94, { tick: 1 }), approach("B", "east", 94), approach("A", "north", 94),
    approach("away", "east", 90), approach("west", "west", 96)];
  for (const agents of [contenders, contenders.toReversed()]) {
    const priority = plan(agents);
    assert.equal(priority.allowsRed("A", "north"), true);
    assert.equal(priority.allowsRed("B", "east"), false);
    assert.equal(priority.allowsRed("later", "north"), false);
    assert.equal(priority.allowsRed("away", "east"), false);
    assert.equal(priority.holds("B", "east"), true);
    assert.equal(priority.allowsRed("west", "west"), true);
    assert.equal(priority.holds("car", "south"), true);
  }
});

test("an emergency responder already in the connector retains priority until its rear clears", () => {
  const waiting = approach("next", "north", 97);
  const onConnector = approach("first", "east", 121);
  const occupied = plan([waiting, onConnector]);
  assert.deepEqual(occupied.requestFor("first", "east"), { agentId: "first", movementId: "east", phase: "committed", distance: 0 });
  assert.equal(occupied.allowsRed("first", "east"), false);
  assert.equal(occupied.allowsRed("next", "north"), false);
  assert.equal(occupied.holds("next", "north"), true);

  const cleared = plan([waiting, { ...onConnector, position: 123 }]);
  assert.equal(cleared.requestFor("first", "east"), undefined);
  assert.equal(cleared.allowsRed("next", "north"), true);
  assert.equal(cleared.holds("next", "north"), false);
});

test("a priority request leaves ordinary traffic on the same path under its normal controls", () => {
  const priority = plan([approach("following", "east", 90), approach("lead", "east", 96)]);
  assert.equal(priority.allowsRed("lead", "east"), true);
  assert.equal(priority.allowsRed("following", "east"), false);
  assert.equal(priority.holds("ordinary-lead", "east"), false);
});

test("conflicting traffic can identify its deterministic priority blocker and the blocker's phase", () => {
  const movements = new Map(permits);
  movements.set("north", { groupId: "north-head", conflicts: new Set(["west"]) });
  const first = approach("A", "east", 121);
  const second = approach("B", "west", 114);
  for (const agents of [[first, second], [second, first]]) {
    const priority = plan(agents, undefined, movements);
    assert.deepEqual(priority.blockerFor("waiting", "north"), {
      agentId: "A", movementId: "east", phase: "committed", distance: 0,
    });
    assert.equal(priority.blockerFor("B", "west"), undefined);
  }
  const clear = plan([{ ...first, position: 123 }, { ...second, position: 123 }], undefined, movements);
  assert.equal(clear.blockerFor("waiting", "north"), undefined);
});
