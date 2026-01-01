import assert from "node:assert/strict";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

function approach(laneWidth, seed = 7) {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const world = new SandboxWorld(junction, settingsFor(junction, { seed, maxFrames: 0, vehicleDetail: "class" })); // the 1.85 m car width below is the class body
  world.demand = [];
  world.crossingDemand = [];
  world.lanes.get("east-in").width_m = laneWidth;
  const route = world.route(["east-in", "east-out"]);
  return { world, route };
}

function spawn(world, route, type) {
  world.spawnAgent(type, route, driverProfile(type, world.settings, world.rng), 0);
  return [...world.agents.values()].at(-1);
}

function offsets(seed, width, type) {
  const { world, route } = approach(width, seed);
  return Array.from({ length: 64 }, () => {
    const vehicle = spawn(world, route, type);
    assert.equal(world.homeOffset(vehicle), vehicle.d, "the initial lateral position is the driver's lane preference");
    return vehicle.d;
  });
}

test("vehicle preferences occupy both sides, are seeded, and shrink to fit narrow lanes", () => {
  const cars = offsets(7, 3.5, "car");
  assert.deepEqual(cars, offsets(7, 3.5, "car"));
  assert.notDeepEqual(cars, offsets(8, 3.5, "car"));
  assert(cars.some(d => d < -0.35) && cars.some(d => d > 0.35));
  assert(cars.every(d => Math.abs(d) <= 0.55));
  const narrow = offsets(7, 2.4, "car");
  assert(narrow.every(d => Math.abs(d) + 1.85 / 2 + 0.25 <= 2.4 / 2 + 1e-9));
  assert(offsets(7, 3.5, "heavy_vehicle").every(d => Math.abs(d) <= 0.25));
});

function queueBesideCar(carOffset) {
  const width = 3.5;
  const { world, route } = approach(width);
  const stop = route.stops.find(control => control.lane === "east-in");
  const leader = spawn(world, route, "car");
  const rider = spawn(world, route, "motorcycle");

  function place(agent, front, offset) {
    agent.s = front - agent.length / 2;
    agent.dTarget = agent.d = offset;
    Object.assign(agent, route.path.offsetPose(agent.s, offset));
  }

  leader.lanePreference = carOffset;
  place(leader, stop.s - 0.7, carOffset);
  place(rider, stop.s - 10, 0);
  let selectedSide = 0;
  let alongside = false;
  for (let step = 0; step < 22 / DT; step++) {
    const { events } = world.step({ observe: false });
    for (const event of events) if (event.type === "maneuver_start" && event.agent_id === rider.id && event.maneuver.type === "filter") {
      selectedSide ||= Math.sign(event.maneuver.target_offset_m);
    }
    assert(rider.s + rider.length / 2 < stop.s, "the rider obeys the red stop line");
    assert(Math.abs(rider.d) + rider.width / 2 <= width / 2 + 1e-6, "the rider stays within the lane");
    if (Math.abs(leader.s - rider.s) < (leader.length + rider.length) / 2 && rider.v < 0.25) {
      const lateralClearance = Math.abs(rider.d - leader.d) - (leader.width + rider.width) / 2;
      assert(lateralClearance > 0.25, "the car and rider have physical lateral space");
      alongside = true;
    }
  }
  assert.deepEqual(world.stats.contacts, { touch: 0, minor: 0, severe: 0 });
  return { selectedSide, alongside };
}

test("a rider can reach a red-light queue on either side of an offset car when it clears the lane edge", () => {
  assert.deepEqual(queueBesideCar(-0.50), { selectedSide: 1, alongside: true });
  assert.deepEqual(queueBesideCar(0.50), { selectedSide: -1, alongside: true });
});

test("a centered car leaves too little side clearance on the same approach", () => {
  assert.deepEqual(queueBesideCar(0), { selectedSide: 0, alongside: false });
});
