import assert from "node:assert/strict";
import test from "node:test";

async function api() {
  return import("./closed-loop.mjs").catch(error => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    assert.fail("The closed-loop core is not implemented");
  });
}

test("the paired scenarios change capacity while sharing map, seed and arrival requests", async () => {
  const { createCapacityScenario } = await api();
  const single = createCapacityScenario({ capacity: 1, seed: 42 });
  const double = createCapacityScenario({ capacity: 2, seed: 42 });
  assert.deepEqual(single.map, double.map);
  assert.deepEqual(single.arrivals, double.arrivals);
  assert.notDeepEqual(single.arrivals, createCapacityScenario({ capacity: 1, seed: 43 }).arrivals);
  assert.equal(single.capacity, 1);
  assert.equal(double.capacity, 2);
  assert.throws(() => createCapacityScenario({ capacity: 3 }), /capacity/);
  assert.throws(() => createCapacityScenario({ seed: -1 }), /seed/);
});

function overlaps(first, second) {
  const [a, b] = [first, second].map(agent => {
    const forward = [Math.cos(agent.yaw_rad), Math.sin(agent.yaw_rad)];
    return { ...agent, forward, side: [-forward[1], forward[0]] };
  });
  const dot = (x, y) => x[0] * y[0] + x[1] * y[1];
  const distance = [a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]];
  const radius = (agent, axis) => (
    Math.abs(dot(agent.forward, axis)) * agent.length_m / 2 +
    Math.abs(dot(agent.side, axis)) * agent.width_m / 2
  );
  return [a.forward, a.side, b.forward, b.side].every(axis =>
    Math.abs(dot(distance, axis)) < radius(a, axis) + radius(b, axis) - 1e-8);
}

test("the one-place box blocks a waiting rider until another cycle, with correctly gated entry and exit", async () => {
  const { createCapacityScenario, ClosedLoopWorld } = await api();
  const world = new ClosedLoopWorld();
  const initial = world.reset(createCapacityScenario({ capacity: 1, seed: 42 }));
  assert.equal(initial.tick, 0);
  assert.throws(() => world.step({ "scooter-1": {} }), /empty actions/);
  const activeReservations = new Set();
  const releases = [];
  let sawCapacityWait = false;
  let previous = initial;
  for (let i = 0; i < 900; i++) {
    const { observation, events } = world.step();
    assert.equal(observation.tick, i + 1);
    assert.equal(observation.time_ns, (i + 1) * 100_000_000);
    for (const event of events) {
      if (event.type === "box_reserved") {
        assert.equal(previous.signals.ns.state, "green");
        activeReservations.add(event.agent_id);
      }
      if (event.type === "box_clear") activeReservations.delete(event.agent_id);
      if (event.type === "box_release") {
        assert.equal(previous.signals.ew.state, "green");
        releases.push(observation.tick);
      }
    }
    assert(activeReservations.size <= 1);
    sawCapacityWait ||= observation.agents.some(agent => agent.wait_reason === "capacity");
    previous = observation;
  }
  assert(sawCapacityWait);
  assert.equal(new Set(releases.map(tick => Math.floor(tick / 300))).size, releases.length);
  assert(releases.length >= 2);
});

test("the two-place box holds two distinct scooters and keeps all footprints separated", async () => {
  const { createCapacityScenario, ClosedLoopWorld } = await api();
  const world = new ClosedLoopWorld();
  let previous = world.reset(createCapacityScenario({ capacity: 2, seed: 42 }));
  let peak = 0;
  let crossedStopLine = false;
  let sawRedStop = false;
  for (let i = 0; i < 1_200; i++) {
    const { observation } = world.step();
    const { agents } = observation;
    peak = Math.max(peak, agents.filter(agent => agent.behavior === "box_waiting").length);
    for (const [index, agent] of agents.entries()) {
      const before = previous.agents.find(prior => prior.id === agent.id);
      if (agent.type === "car" && before) {
        const stop = -9 - agent.length_m / 2;
        if (before.position_m[1] <= stop && agent.position_m[1] > stop) {
          crossedStopLine = true;
          assert.equal(previous.signals.ns.state, "green");
        }
        if (observation.signals.ns.state === "red" && agent.position_m[1] <= stop && agent.velocity_mps[1] === 0) sawRedStop = true;
      }
      for (const other of agents.slice(index + 1)) {
        assert(!overlaps(agent, other), `overlap at tick ${observation.tick}: ${agent.id} with ${other.id}`);
      }
    }
    previous = observation;
  }
  assert.equal(peak, 2);
  assert(crossedStopLine);
  assert(sawRedStop);
});

test("applied braking stays within each vehicle's limits for the full experiment", async () => {
  const { createCapacityScenario, ClosedLoopWorld } = await api();
  for (const capacity of [1, 2]) {
    const world = new ClosedLoopWorld();
    world.reset(createCapacityScenario({ capacity, seed: 42 }));
    let result;
    do {
      result = world.step();
      for (const [id, action] of Object.entries(result.applied_actions)) {
        const isCar = id.startsWith("car-");
        const brake = isCar ? 4 : 3.5;
        const accelerate = isCar ? 2.4 : 3;
        assert(action.acceleration_mps2 >= -brake - 1e-8,
          `${id} braked at ${action.acceleration_mps2} m/s² on tick ${result.observation.tick}`);
        assert(action.acceleration_mps2 <= accelerate + 1e-8);
      }
    } while (!result.done);
  }
});
