import assert from "node:assert/strict";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

// A car waits behind the westbound roadworks for a gap in oncoming traffic. A motorcycle queued behind it has room
// along the kerb, and the roadworks leave a motorcycle-wide gap inside the lane, so the rider filters up the right
// and slips past the roadworks without entering the oncoming lane.
function runRoadworksQueue({ fallenRiderBehind = false } = {}) {
  const obstacle = SCENARIOS.find(scene => scene.id === "obstacle");
  const world = new SandboxWorld(obstacle, settingsFor(obstacle, { maxFrames: 0, vehicleDetail: "class", eastRate: 60, westRate: 0 }));
  world.demand = [];
  world.crossingDemand = [];
  const route = world.route(["west"]);
  const add = (type, centre) => {
    world.spawnAgent(type, route, driverProfile(type, world.settings, world.rng), 0);
    const agent = [...world.agents.values()].at(-1);
    agent.s = centre;
    agent.v = 0;
    Object.assign(agent, route.path.offsetPose(agent.s, agent.d));
    return agent;
  };
  const laneHalf = world.lanes.get("west").width_m / 2;
  const car = add("car", 112);
  // Hold the car where it stands for 25 s, as a driver waiting for an oncoming gap would (no maneuver, no throttle).
  car.distractedUntil = 25;
  car.frozenAcc = 0;
  const bike = add("motorcycle", 104);
  if (fallenRiderBehind) {
    // A rider thrown off in an earlier crash, lying at rest in the kerb-side corridor 25 m behind the queue.
    const pose = route.path.offsetPose(79, -1.4);
    world.pedestrians.set("earlier-rider", { id: "earlier-rider", type: "pedestrian", state: "collided", length: 0.5, width: 0.5,
      height: 1.7, mass: 75, x: pose.x, y: pose.y, z: 0, yaw: pose.yaw + Math.PI / 3, v: 0, vx: 0, vy: 0, vz: 0, spawnTime: 0,
      uid: world.nextUid++, clearAt: Infinity, rider: { outcome: "thrown", phase: "rest", groundZ: 0, from: [pose.x, pose.y],
        airtime: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0 }, ghost: new Map() });
  }
  const roadworksEnd = 131 + 3;
  let bikePassedFirst = null;
  let maxLeft = -Infinity;
  for (let tick = 0; tick < 40 / DT && bikePassedFirst === null; tick++) {
    world.step({ observe: false });
    if (world.agents.has(bike.id)) maxLeft = Math.max(maxLeft, bike.d + bike.width / 2);
    const bikeThrough = !world.agents.has(bike.id) || bike.s - bike.length / 2 > roadworksEnd;
    const carThrough = !world.agents.has(car.id) || car.s - car.length / 2 > roadworksEnd;
    if (bikeThrough || carThrough) bikePassedFirst = bikeThrough && !carThrough;
  }
  return { bikePassedFirst, maxLeft, laneHalf, contacts: world.stats.contacts };
}

test("a queued motorcycle filters along the kerb and past roadworks that leave it room in its own lane", () => {
  const result = runRoadworksQueue();
  assert.equal(result.bikePassedFirst, true, "the motorcycle gets past the roadworks before the waiting car");
  assert(result.maxLeft <= result.laneHalf + 1e-6, "the motorcycle never enters the oncoming lane");
  assert.deepEqual(result.contacts, { touch: 0, minor: 0, severe: 0 });
});

test("a rider lying on the road far behind does not stop a motorcycle filtering past the queue", () => {
  const result = runRoadworksQueue({ fallenRiderBehind: true });
  assert.equal(result.bikePassedFirst, true, "the motorcycle gets past the roadworks before the waiting car");
  assert.deepEqual(result.contacts, { touch: 0, minor: 0, severe: 0 });
});

// Two same-direction lanes (追撞與事故閃避), both queued behind wrecks. A motorcycle queued in the left lane has no gap on
// the left of the car ahead; it splits the lane line between the two queues, as it may from the right lane.
test("a motorcycle queued in the left lane splits between the two queues", () => {
  const crash = SCENARIOS.find(scene => scene.id === "crash");
  const world = new SandboxWorld(crash, settingsFor(crash, { maxFrames: 0, vehicleDetail: "class", brakeTime: 180 }));
  world.demand = [];
  const add = (type, laneId, centre, offset = null) => {
    const route = world.route([laneId]);
    world.spawnAgent(type, route, driverProfile(type, world.settings, world.rng), 0);
    const agent = [...world.agents.values()].at(-1);
    agent.s = centre;
    agent.v = 0;
    if (offset !== null) {
      agent.lanePreference = offset;
      agent.d = agent.dTarget = offset;
    }
    Object.assign(agent, route.path.offsetPose(agent.s, agent.d));
    return agent;
  };
  for (const laneId of ["left", "right"]) {
    const wreck = add("car", laneId, 215, 0);
    wreck.state = "collided";
    wreck.clearAt = Infinity;
  }
  // Centred a little left, as l-80 stood in the reported scene: no motorcycle-wide gap on its left.
  const car = add("car", "left", 205, 0.1);
  add("car", "right", 205, 0);
  const bike = add("motorcycle", "left", 196);
  let passed = false;
  for (let tick = 0; tick < 25 / DT && !passed; tick++) {
    world.step({ observe: false });
    passed = bike.s + bike.length / 2 > car.s + car.length / 2;
  }
  assert.equal(passed, true, "the motorcycle reaches the front of the queue");
  assert.deepEqual(world.stats.contacts, { touch: 0, minor: 0, severe: 0 });
});
