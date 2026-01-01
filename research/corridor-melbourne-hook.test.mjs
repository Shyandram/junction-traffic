import assert from "node:assert/strict";
import { test } from "node:test";

import { compareMelbourneHookTurns, createMelbourneHookScenario } from "./corridor-melbourne-hook.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const hookRoute = ["south-feeder", "approach", "holding", "out"];
const directRoute = ["south-feeder", "inner", "out"];
const travelers = ["car-turn", "motorcycle-turn", "bicycle-hook-choice", "bicycle-direct-choice"];

function run(name) {
  const scenario = createMelbourneHookScenario(name);
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const frames = Array.from({ length: scenario.manifest.duration_ticks }, () => world.step());
  return { initial, frames, events: frames.flatMap(frame => frame.events) };
}

test("the sign configuration changes which modeled travelers may take each right-turn route", () => {
  for (const mode of ["signed", "unsigned", "no-bicycle-hook"]) {
    const { map, arrivals } = createMelbourneHookScenario(mode);
    const network = createLaneNetwork(map);
    for (const type of ["car", "motorcycle", "bicycle"]) {
      assert.equal(network.allowsRoute(hookRoute, type), mode === "signed" || (mode === "unsigned" && type === "bicycle"), `${mode} ${type} hook`);
      assert.equal(network.allowsRoute(directRoute, type), mode !== "signed", `${mode} ${type} direct`);
    }
    const byId = Object.fromEntries(arrivals.map(row => [row.id, row]));
    for (const id of travelers) {
      const hook = mode === "signed" || mode === "unsigned" && id === "bicycle-hook-choice";
      assert.deepEqual(byId[id].route_lane_ids, hook ? hookRoute : directRoute);
    }
  }
});

test("a signed hook turn comes to a full stop, waits for destination green and yields to traffic still in the junction", () => {
  const { initial, frames, events } = run("signed");
  const traffic = [initial, ...frames.map(frame => frame.observation)];
  const car = tick => traffic[tick].agents.find(row => row.id === "car-turn");
  const lifecycle = events.filter(row => row.agent_id === "car-turn" && row.type.startsWith("box_"));
  assert.deepEqual(lifecycle.map(row => row.type), ["box_reserved", "box_enter", "box_release", "box_clear"]);
  const [entered, stopped, released, cleared] = lifecycle;
  assert.equal(traffic[entered.decision_tick].signals.ns.state, "green");
  const firstDestinationGreen = traffic.findIndex(observation => observation.signals.ew.state === "green");
  assert(stopped.tick < firstDestinationGreen && firstDestinationGreen < released.decision_tick);
  assert.equal(traffic[released.decision_tick].signals.ew.state, "green");
  assert.equal(traffic[released.decision_tick].signals.ns.state, "red");
  const slotPosition = traffic[stopped.tick].waiting_areas.box.slots[0].position_m;
  assert(Math.hypot(...car(stopped.tick).position_m.map((coordinate, axis) => coordinate - slotPosition[axis])) < 1e-8);
  for (let tick = stopped.tick; tick <= firstDestinationGreen; tick++) {
    assert.deepEqual(car(tick).position_m, car(stopped.tick).position_m);
    assert.equal(Math.hypot(...car(tick).velocity_mps), 0);
  }
  const competitorWait = traffic.findIndex((observation, tick) => tick > firstDestinationGreen && tick < released.tick &&
    car(tick)?.wait_reason === "conflict" && observation.agents.some(row => row.id === "late-through" && row.movement_id === "north-through"));
  assert(competitorWait > firstDestinationGreen);
  assert.deepEqual(car(competitorWait).position_m, car(stopped.tick).position_m);
  assert.equal(Math.hypot(...car(competitorWait).velocity_mps), 0);
  const pedestrianWait = traffic.findIndex((observation, tick) => tick > competitorWait && tick < released.tick &&
    car(tick)?.wait_reason === "pedestrian_crossing" && observation.agents.some(row => row.id === "walker" && row.crosswalk_id === "east-walk"));
  assert(pedestrianWait > competitorWait);
  assert.deepEqual(car(pedestrianWait).position_m, car(stopped.tick).position_m);
  assert.equal(Math.hypot(...car(pedestrianWait).velocity_mps), 0);
  assert(cleared.tick < events.find(row => row.agent_id === "car-turn" && row.type === "despawn").tick);
});

test("paired sign cases preserve demand, finish all trips and keep through traffic and pedestrians clear", () => {
  const { cases } = compareMelbourneHookTurns();
  assert.equal(new Set(Object.values(cases).map(row => row.demand_sha256)).size, 1);
  assert.deepEqual(cases.signed.turns.filter(row => row.path === "hook").map(row => row.id), travelers);
  assert.deepEqual(cases.unsigned.turns.filter(row => row.path === "hook").map(row => row.id), ["bicycle-hook-choice"]);
  assert.deepEqual(cases["no-bicycle-hook"].turns.filter(row => row.path === "hook"), []);
  for (const row of Object.values(cases)) {
    assert.equal(row.requested, 7);
    assert.equal(row.completed, row.requested);
    assert.equal(row.footprint_audit.overlapping_frames, 0);
    assert.equal(row.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(row.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});
