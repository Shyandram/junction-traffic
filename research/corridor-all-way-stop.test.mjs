import assert from "node:assert/strict";
import test from "node:test";

import { compileAllWayStops } from "./corridor-all-way-stop.mjs";
import { compileStopControls } from "./corridor-stop-controls.mjs";

const lanes = [
  { id: "west", centerline_m: [[-12, 0, 0], [-2, 0, 0]] },
  { id: "south", centerline_m: [[5, -7, 0], [0, -7, 0], [0, -2, 0]] },
  { id: "east", centerline_m: [[12, 0, 0], [2, 0, 0]] },
  { id: "north", centerline_m: [[0, 12, 0], [0, 2, 0]] },
];

function setup(groupMovements = ["west", "south", "east", "north"], additionalGroups = []) {
  const map = {
    lanes,
    movements: lanes.map(({ id }) => ({ id, incoming_lane_id: id })),
    stop_lines: lanes.map(({ id }) => ({ id: `${id}-line`, lane_id: id })),
    stop_controls: lanes.map(({ id }) => ({
      id: `${id}-sign`, movement_id: id, stop_line_id: `${id}-line`, min_stop_s: 0.2,
    })),
    all_way_stops: [{ id: "crossroads", movement_ids: groupMovements }, ...additionalGroups],
  };
  return compileAllWayStops(map, compileStopControls(map));
}

function head(id, from, fullStopTick, stoppedTicks = 2) {
  return {
    id, position: 8, speed: 0, profile: { length: 4 },
    route: { transitions: [{ entry: 10, exit: 14, movementId: from }] },
    stopState: { controlId: `${from}-sign`, stoppedTicks, fullStopTick },
  };
}

const dt = 0.1;
const plan = (agents, canProceed = () => true) => setup().plan(agents, { dt, canProceed });

test("earlier complete stops take priority even if a later head is on the right", () => {
  const earlier = head("z-earlier", "west", 12);
  const later = head("a-later", "south", 13);
  assert.equal(plan([later, earlier]).get("crossroads"), "z-earlier");
});

test("simultaneous adjacent arrivals yield to the right using the final approach tangent", () => {
  const west = head("a-west", "west", 12);
  const south = head("z-south", "south", 12);
  const east = head("y-east", "east", 12);
  assert.equal(plan([south, west]).get("crossroads"), "z-south");
  assert.equal(plan([south, east, west]).get("crossroads"), "y-east");
});

test("a four-head simultaneous cycle resolves deterministically independent of input order", () => {
  const agents = [head("z-west", "west", 12), head("q-south", "south", 12),
    head("a-east", "east", 12), head("y-north", "north", 12)];
  assert.equal(plan(agents).get("crossroads"), "a-east");
  assert.equal(plan([...agents].reverse()).get("crossroads"), "a-east");
  assert.equal(plan([agents[0], agents[2]]).get("crossroads"), "a-east");
});

test("simultaneous groups keep independent releases and the original identifier tiebreak", () => {
  const controller = setup(["west", "east"], [{ id: "north-south", movement_ids: ["north", "south"] }]);
  const west = head("\u{10000}-west", "west", 12);
  const east = head("\uE000-east", "east", 12);
  const north = head("medic", "north", 20);
  const south = head("ordinary", "south", 10);
  const rules = { dt, canProceed: () => true, hasEmergencyPriority: agent => agent.id === north.id };
  assert.deepEqual(Object.fromEntries(controller.plan([east, south, west, north], rules)), {
    crossroads: west.id, "north-south": north.id,
  });
});

test("a blocked early arrival yields to a later eligible head until its exit becomes usable", () => {
  const earlier = head("earlier", "west", 12);
  const later = head("later", "south", 13);
  const seen = [];
  const first = plan([later, earlier], (agent, transition, front, distance) => {
    seen.push([agent.id, transition.movementId, front, distance]);
    return agent.id !== "earlier";
  });
  assert.equal(first.get("crossroads"), "later");
  assert.deepEqual(seen.sort(), [["earlier", "west", 10, 0], ["later", "south", 10, 0]]);
  assert.equal(plan([later, earlier]).get("crossroads"), "earlier");
});

test("only a completed dwell at the current stop line can be selected", () => {
  const incomplete = head("incomplete", "west", 12, 1);
  const passed = { ...head("passed", "south", 12), position: 8.1 };
  const away = { ...head("away", "east", 12), position: 7.8 };
  const invalidTiming = head("invalid", "north", NaN);
  assert.equal(plan([incomplete, passed, away, invalidTiming], () => assert.fail("candidate must be eligible")).size, 0);
});

test("a ready complete stop takes precedence over rolling candidates, which still need a clear gate", () => {
  const stopped = head("stopped", "west", 12);
  const roller = { ...head("roller", "south", undefined), position: 7.9, speed: 1, stopState: undefined };
  const rollingCandidate = agent => agent.id === roller.id ? { control: { id: "south-sign" } } : undefined;
  const controller = setup();
  assert.equal(controller.plan([roller, stopped], { dt, rollingCandidate, canProceed: () => true }).get("crossroads"), stopped.id);
  assert.equal(controller.plan([roller, stopped], { dt, rollingCandidate,
    canProceed: agent => agent.id === roller.id && agent.rollingStop?.control.id === "south-sign" }).get("crossroads"), roller.id);
  assert.equal(controller.plan([roller], { dt, rollingCandidate, canProceed: () => false }).size, 0);
  assert.equal(controller.plan([roller], { dt, canProceed: () => true }).size, 0);
});

test("requires at least two approaches and every movement to have a distinct group", () => {
  assert.throws(() => setup(["west"]), /approaches/i);
  assert.throws(() => setup(["west", "west"]), /unique|duplicate/i);
  assert.throws(() => setup(["west", "missing"]), /stop.controller|STOP.control|movement/i);
  assert.throws(() => setup(["west", "south"], [{ id: "second", movement_ids: ["west", "east"] }]), /movement/i);
});

test("allows an approach's stopped turn movements in the same arbitration group", () => {
  const map = {
    lanes,
    movements: [{ id: "west", incoming_lane_id: "west" }, { id: "west-turn", incoming_lane_id: "west" },
      { id: "south", incoming_lane_id: "south" }],
    all_way_stops: [{ id: "crossroads", movement_ids: ["west", "west-turn", "south"] }],
  };
  const controls = new Map(map.movements.map(({ id }) => [id, { id: `${id}-sign`, minStopSeconds: 0 }]));
  const allWay = compileAllWayStops(map, controls);
  assert.deepEqual(allWay.byMovement.get("west-turn").movementIds, ["west", "west-turn", "south"]);
  assert.equal(allWay.plan([head("turner", "west-turn", 12), head("other", "south", 13)],
    { dt, canProceed: () => true }).get("crossroads"), "turner");
});

test("no all-way configuration leaves the regular STOP policy unchanged", () => {
  assert.equal(compileAllWayStops({}, new Map()), null);
  assert.equal(compileAllWayStops({ all_way_stops: [] }, new Map()), null);
});
