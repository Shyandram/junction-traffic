import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { buildShoulderReturn } from "../physics/return-package.mjs";
import { comparePhysicalShoulderReturns, createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function setup({ closed = false, occupied = false, yaw = 0, sensor = false, legacy } = {}) {
  const { scenario, actions } = createShoulderReentryScenario("open");
  if (legacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = legacy;
  actions[0].arrivals[0].route_lane_ids = ["approach", "mainline", "outlet"];
  if (closed) scenario.closures = [{ lane_id: "acceleration", tick: 18, until_tick: 23 }];
  if (occupied) scenario.map.roadside_stops = [{ id: "parked", lane_id: "shoulder", s_m: 38, type: "car",
    lateral_offset_m: 0, kind: "obstruction", clear_tick: 22 }];
  if (sensor) scenario.range_sensors = { sensors: [{ id: "recovery-radar", type: "radar", period_ticks: 1, latency_ticks: 2,
    range_m: 50, mount: { agent_id: "recovering", component_id: "front-radar", position_m: [1, 0, 1] } }] };
  const world = new CorridorWorld();
  world.reset(scenario);
  for (const action of actions.slice(0, 15)) world.step(action);
  const comfortBefore = world.driverComfortTraits().get("recovering"); // the D15 trait before any takeover (undefined under pre-g27)
  const pose = { agent_id: "recovering", position_m: [147.75, -3.2, 0], yaw_rad: yaw };
  world.step({ target_tick: 16, physics: { moving: [{ ...pose, velocity_mps: [0, 0, 0] }] } });
  const row = { agent_id: "recovering", lane_id: "shoulder", s_m: 37.75 };
  return { world, pose, row, comfortBefore };
}

test("settled physics returns the original vehicle without a spawn or a discontinuity", () => {
  const { world, pose, row } = setup();
  assert.throws(() => world.step({ target_tick: 17, physics: { returned: [row] } }), /settled/i);
  const settled = world.step({ target_tick: 17, physics: { disabled: [pose] } }).observation.agents[0];
  const result = world.step({ target_tick: 18, physics: { returned: [row] } });
  const actor = result.observation.agents[0];
  assert.equal(actor.id, settled.id);
  assert.equal(actor.request_tick, settled.request_tick);
  assert.equal(actor.physics_state, undefined);
  assert.deepEqual(actor.position_m, settled.position_m);
  assert.deepEqual(actor.velocity_mps, [0, 0, 0]);
  assert.deepEqual(result.boundary, { requested: [], entered: [], exited: [] });
  assert.deepEqual(result.events.map(event => event.type), ["vehicle_physics_return"]);
  const exits = [];
  for (let target_tick = 19; target_tick <= 450; target_tick++) exits.push(...world.step({ target_tick }).boundary.exited);
  assert.deepEqual(exits.map(({ id, lane_id }) => ({ id, lane_id })), [{ id: actor.id, lane_id: "outlet" }]);
});

test("returning to traffic retains component failure across delayed sampling and a second takeover", () => {
  const { world, pose, row } = setup({ sensor: true });
  const components = [{ id: "front-radar", kind: "sensor", state: "failed", remaining_function: 0 }];
  const settled = world.step({ target_tick: 17, physics: { disabled: [{ ...pose, damage: { disabled: true, components } }] } });
  assert(settled.events.some(event => event.type === "vehicle_component_state" && event.state === "failed"));
  const returned = world.step({ target_tick: 18, physics: { returned: [row] } });
  const agent = returned.observation.agents[0];
  assert.equal(agent.id, row.agent_id);
  assert.equal(agent.physics_state, undefined);
  assert.deepEqual(agent.damage, { disabled: false, components });
  assert.deepEqual(returned.events.map(event => event.type), ["vehicle_physics_return"]);
  assert.equal(returned.observation.range_measurements[0].tick, 16);
  assert.equal(returned.observation.range_measurements[0].status, undefined);
  agent.damage.components[0].state = "intact";
  for (const target_tick of [19, 20]) {
    const frame = world.step({ target_tick });
    const [reading] = frame.observation.range_measurements;
    assert.equal(frame.observation.agents[0].damage.components[0].state, "failed");
    assert.equal(reading.tick, target_tick - 2);
    assert.equal(reading.available_tick, target_tick);
    assert.equal(reading.status, "mount_damaged");
    assert.deepEqual(reading.detections, []);
  }
  const moving = world.step({ target_tick: 21, physics: { moving: [{ ...pose, velocity_mps: [0, 0, 0],
    damage: { disabled: false } }] } });
  assert.deepEqual(moving.observation.agents[0].damage.components, components);
  assert.equal(moving.events.some(event => event.type === "vehicle_component_state"), false);
  const repaired = world.step({ target_tick: 22, physics: { disabled: [{ ...pose, damage: { disabled: true,
    components: [{ ...components[0], state: "intact", remaining_function: 1 }] } }] } });
  assert(repaired.events.some(event => event.type === "vehicle_component_state" && event.state === "intact"));
  world.step({ target_tick: 23, physics: { returned: [row] } });
  const frame = world.step({ target_tick: 24 });
  assert.equal(frame.observation.agents[0].damage.components[0].state, "intact");
  assert.equal(frame.observation.range_measurements[0].tick, 22);
  assert.equal(frame.observation.range_measurements[0].status, undefined);
});

test("a parked obstruction blocks the return until the current road is clear", () => {
  const { world, pose, row } = setup({ occupied: true });
  world.step({ target_tick: 17, physics: { disabled: [pose] } });
  assert.throws(() => world.step({ target_tick: 18, physics: { returned: [row] } }), /overlaps another actor/i);
  for (let target_tick = 18; target_tick < 22; target_tick++) world.step({ target_tick });
  assert(world.step({ target_tick: 22, physics: { returned: [row] } }).events.some(event => event.type === "vehicle_physics_return"));
});

test("native return collision distinguishes overpasses and edge contact from a rotated overlap", { skip: !nativeCore }, () => {
  // x, y, forward x/y, half-length, half-width, radius, base, top
  const radius = Math.hypot(2, 1);
  const placement = new Float64Array([0, 0, 1, 0, 2, 1, radius, 0, 1.5]);
  const obstacles = new Float64Array([
    0, 0, 1, 0, 2, 1, radius, 4, 5.5,
    0, 2, 1, 0, 2, 1, radius, 0, 1.5,
    0, 2.4, 0, 1, 2, 1, radius, 0, 1.5,
  ]);
  assert.equal(nativeCore.hasPhysicsReturnOverlap(placement, obstacles.subarray(0, 18)), false);
  assert.equal(nativeCore.hasPhysicsReturnOverlap(placement, obstacles), true);
  assert.equal(nativeCore.findPhysicsOverlap(placement, obstacles.subarray(0, 18)), -1);
  assert.equal(nativeCore.findPhysicsOverlap(placement, obstacles), 2);
});

test("returned cars use normal right-of-way and finish their original trip", () => {
  const { "physical-open": open, "physical-busy": busy } = comparePhysicalShoulderReturns().cases;
  for (const row of [open, busy]) {
    assert(row.physics_return_tick > 0 && row.physics_return_tick < row.dwell_complete_tick);
    assert(row.dwell_complete_tick < row.merge_tick && row.merge_tick < row.recovery_exit_tick);
    assert.equal(row.footprints.overlapping_intervals, 0);
    assert.equal(row.footprints.inconclusive_intervals, 0);
  }
  assert(busy.priority_merge_tick < busy.merge_tick && busy.merge_tick > open.merge_tick);
  assert(busy.yield_ticks > 0);
});

test("invalid physical returns preserve the previous tick and custody", () => {
  const { world, pose, row } = setup({ closed: true });
  world.step({ target_tick: 17, physics: { disabled: [pose] } });
  for (const physics of [{ returned: [{ ...row, s_m: 35 }] }, { returned: [row, row] },
    { returned: [row], cleared: [row.agent_id] }, { returned: [row] }]) {
    assert.throws(() => world.step({ target_tick: 18, physics }), /return/i);
  }
  for (let target_tick = 18; target_tick < 23; target_tick++) {
    assert.equal(world.step({ target_tick }).observation.agents[0].physics_state, "settled");
  }
  assert.equal(world.step({ target_tick: 23, physics: { returned: [row] } }).observation.agents[0].physics_state, undefined);
  const misaligned = setup({ yaw: Math.PI });
  misaligned.world.step({ target_tick: 17, physics: { disabled: [misaligned.pose] } });
  assert.throws(() => misaligned.world.step({ target_tick: 18, physics: { returned: [misaligned.row] } }), /alignment/i);
});

test("tyre-driven recovery projects its stopped position and preserves the original trip and merge priority", () => {
  const baseline = comparePhysicalShoulderReturns().cases["physical-busy"];
  const { scenario, actions, summary } = buildShoulderReturn("busy");
  const first = actions[summary.takeover_tick - 1].physics.moving[0];
  const stopped = actions[summary.settled_tick - 1].physics.disabled[0];
  const { returned: [receipt] } = actions[summary.return_tick - 1].physics;
  assert.equal(first.agent_id, "recovering");
  assert.equal(receipt.agent_id, first.agent_id);
  assert.equal(receipt.lane_id, "shoulder");
  assert(Math.abs(receipt.s_m - (stopped.position_m[0] - 110)) < 1e-8);
  assert.notEqual(receipt.s_m, 37.75);
  assert(summary.settled_tick < summary.return_tick && summary.priority_merge_tick < summary.merge_tick);
  assert.equal(summary.merge_tick, baseline.merge_tick);
  assert.equal(summary.exit_tick, baseline.recovery_exit_tick);

  const world = new CorridorWorld();
  world.reset(scenario);
  const frames = actions.map(action => world.step(JSON.parse(JSON.stringify(action))));
  const returning = frames[summary.return_tick - 1];
  const actor = returning.observation.agents.find(row => row.id === "recovering");
  assert.equal(actor.request_tick, 1);
  assert.equal(actor.physics_state, undefined);
  assert.deepEqual(actor.velocity_mps, [0, 0, 0]);
  assert.equal(frames.flatMap(frame => frame.events).filter(event => event.agent_id === "recovering" && event.type === "spawn").length, 1);
  assert.equal(frames.at(-1).done, true);
});

test("a temporarily closed continuation retries while stopped and emits only the successful return in the replay", () => {
  const { scenario, actions, summary } = buildShoulderReturn("closed");
  const closure = scenario.closures[0];
  assert(summary.deferred_return_ticks.length > 0);
  assert.equal(summary.return_tick, closure.until_tick);
  assert.deepEqual(actions.filter(action => action.physics?.returned).map(action => action.target_tick), [summary.return_tick]);
  const world = new CorridorWorld();
  world.reset(scenario);
  const frames = actions.map(action => world.step(action));
  for (const tick of summary.deferred_return_ticks) {
    assert.equal(frames[tick - 1].observation.agents.find(row => row.id === "recovering").physics_state, "settled");
  }
  assert(summary.exit_tick > summary.return_tick);
});

test("a returned car keeps its comfort trait: bit-identical in off, absent under pre-g27 (ruling 1b-K)", () => {
  for (const legacy of ["off", "pre-g27"]) {
    const { world, pose, row, comfortBefore } = setup({ legacy });
    assert.equal(world.driverComfortTraits().has("recovering"), false, "taken over: not a driver any more");
    if (legacy === "off") assert.ok(Number.isFinite(comfortBefore) && comfortBefore > 0, "off: the trait is drawn at admission");
    else assert.equal(comfortBefore, undefined);
    world.step({ target_tick: 17, physics: { disabled: [pose] } });
    world.step({ target_tick: 18, physics: { returned: [row] } });
    assert.ok(Object.is(world.driverComfortTraits().get("recovering"), comfortBefore), `${legacy}: first return`);
    // a second takeover and return carry the same value again, with no redraw and no default
    for (const target_tick of [19, 20]) world.step({ target_tick });
    world.step({ target_tick: 21, physics: { moving: [{ ...pose, velocity_mps: [0, 0, 0] }] } });
    world.step({ target_tick: 22, physics: { disabled: [pose] } });
    world.step({ target_tick: 23, physics: { returned: [row] } });
    assert.ok(Object.is(world.driverComfortTraits().get("recovering"), comfortBefore), `${legacy}: second return`);
    for (let target_tick = 24; target_tick <= 60; target_tick++) world.step({ target_tick }); // the C-02 planner reads the trait
  }
});
