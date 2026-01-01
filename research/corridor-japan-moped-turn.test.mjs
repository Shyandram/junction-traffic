import assert from "node:assert/strict";
import { test } from "node:test";

import { compareJapanMopedTurns, createJapanMopedTurnScenario } from "./corridor-japan-moped-turn.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const cases = {
  "three-lanes": { count: 3, sign: "none", stage: "two-stage" },
  "two-lanes": { count: 2, sign: "none", stage: "small-turn" },
  "two-stage-sign": { count: 2, sign: "two-stage", stage: "two-stage" },
  "small-turn-sign": { count: 3, sign: "small-turn", stage: "small-turn" },
};
const mopeds = ["legacy-49cc", "new-125cc-4kw"];

test("the same two general-moped classes follow the lane-count default and each sign exception", () => {
  const { cases: results } = compareJapanMopedTurns();
  assert.deepEqual(Object.keys(results), Object.keys(cases));
  assert.equal(new Set(Object.values(results).map(row => row.demand_sha256)).size, 1);
  for (const [name, expected] of Object.entries(cases)) {
    const row = results[name];
    const { map } = createJapanMopedTurnScenario(name);
    assert.equal(row.inbound_marked_lanes, expected.count);
    assert.equal(map.lanes.filter(lane => ["left", "middle", "inner"].includes(lane.id)).length, expected.count);
    assert.equal(row.sign, expected.sign);
    for (const moped of mopeds) {
      assert.equal(row.turns[moped].method, expected.stage, name);
      assert.equal(row.turns[moped].signal_group_id, expected.stage === "two-stage" ? "destination-round" : "origin-right-arrow");
    }
    assert.equal(row.turns["new-125cc-4kw"].maximum_output_kw, 4);
    assert.equal(row.turns["ordinary-125cc-6kw"].engine_cc, row.turns["new-125cc-4kw"].engine_cc);
    assert.equal(row.turns["ordinary-125cc-6kw"].method, "small-turn");
    assert.equal(row.turns["passenger-car"].method, "small-turn");
  }
});

test("a general moped stays parked through the origin right arrow and leaves on the destination green", () => {
  const scenario = createJapanMopedTurnScenario("three-lanes");
  const world = new CorridorWorld();
  const start = world.reset(scenario);
  const frames = Array.from({ length: scenario.manifest.duration_ticks }, () => world.step());
  const events = frames.flatMap(frame => frame.events);
  const observations = [start, ...frames.map(frame => frame.observation)];
  const subject = mopeds[0];
  const vehicle = tick => observations[tick].agents.find(agent => agent.id === subject);
  const lifecycle = events.filter(event => event.agent_id === subject && event.type.startsWith("box_"));
  assert.deepEqual(lifecycle.map(row => row.type), ["box_reserved", "box_enter", "box_release", "box_clear"]);
  const [entry, stopped, release, clear] = lifecycle;
  assert.equal(observations[entry.decision_tick].signals["origin-round"].state, "green");
  const parked = vehicle(stopped.tick);
  const slot = observations[stopped.tick].waiting_areas.box.slots[0].position_m;
  assert(Math.hypot(...parked.position_m.map((value, axis) => value - slot[axis])) < 1e-8);
  assert(Math.abs(parked.yaw_rad) < 1e-8);
  const destinationGreen = observations.findIndex(observation => observation.signals["destination-round"].state === "green");
  let arrowHeldTicks = 0;
  for (let tick = stopped.tick; tick < destinationGreen; tick++) {
    const signals = observations[tick].signals;
    assert.deepEqual(vehicle(tick).position_m, parked.position_m);
    assert.equal(Math.hypot(...vehicle(tick).velocity_mps), 0);
    if (signals["origin-right-arrow"].state === "green") arrowHeldTicks++;
  }
  assert(arrowHeldTicks > 0);
  const ordinary = events.find(event => event.type === "signal_pass" && event.movement_id === "small-turn" &&
    event.agent_id === "ordinary-125cc-6kw");
  assert.equal(observations[ordinary.decision_tick].signals["origin-round"].state, "red");
  assert.equal(observations[ordinary.decision_tick].signals["origin-right-arrow"].state, "green");
  assert(ordinary.tick < release.tick);
  assert.equal(observations[release.decision_tick].signals["destination-round"].state, "green");
  const pedestrianClear = events.find(event => event.type === "despawn" && event.agent_id === "walker").tick;
  assert(pedestrianClear >= destinationGreen && pedestrianClear < release.tick);
  assert(observations.slice(destinationGreen + 1, pedestrianClear).some(({ agents }) => agents.some(row => row.id === subject &&
    row.wait_reason === "pedestrian_crossing" && Math.hypot(...row.velocity_mps) === 0)));
  assert(clear.tick < events.find(event => event.agent_id === subject && event.type === "despawn").tick);
});

test("the qualified trips clear each compiled intersection without a swept or snapshot footprint overlap", () => {
  for (const row of Object.values(compareJapanMopedTurns().cases)) {
    assert.equal(row.requested, 7);
    assert.equal(row.completed, row.requested);
    assert.equal(row.footprint_audit.overlapping_frames, 0);
    assert.equal(row.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(row.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});
