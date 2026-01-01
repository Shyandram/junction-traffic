import assert from "node:assert/strict";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

function runQueue(laneWidth) {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const world = new SandboxWorld(junction, settingsFor(junction, { maxFrames: 0 }));
  world.demand = [];
  world.crossingDemand = [];
  world.lanes.get("east-in").width_m = laneWidth;
  const route = world.route(["east-in", "east-out"]);
  const stop = route.stops.find(control => control.lane === "east-in");

  function addMotorcycle(front) {
    const profile = driverProfile("motorcycle", world.settings, world.rng);
    world.spawnAgent("motorcycle", route, profile, 0);
    const agent = [...world.agents.values()].at(-1);
    agent.s = front - agent.length / 2;
    Object.assign(agent, route.path.offsetPose(agent.s, agent.d));
    return agent;
  }

  const leader = addMotorcycle(stop.s - 0.65);
  const follower = addMotorcycle(stop.s - 5.2);
  let filterStarts = 0;
  let parkedSideBySide = false;
  for (let tick = 0; tick < 65 / DT && world.stats.completed < 2; tick++) {
    const { events } = world.step({ observe: false });
    filterStarts += events.filter(event => event.type === "maneuver_start" && event.agent_id === follower.id && event.maneuver.type === "filter").length;
    if (world.signalState[stop.group] !== "red" || world.time >= 27) continue;
    for (const agent of [leader, follower]) {
      assert(agent.s + agent.length / 2 < stop.s, "each front remains behind the red stop line");
      assert(Math.abs(agent.d) + agent.width / 2 <= laneWidth / 2 + 1e-6, "both bodies stay in the approach lane");
    }
    const overlap = Math.abs(leader.s - follower.s) < (leader.length + follower.length) / 2;
    if (overlap) {
      assert(Math.abs(leader.d - follower.d) >= (leader.width + follower.width) / 2 + 0.15, "parallel bodies have lateral clearance");
      if (leader.v < 0.25 && follower.v < 0.25) parkedSideBySide = true;
    }
  }
  assert.equal(world.stats.completed, 2, "both motorcycles complete their trips after green");
  assert.equal(world.stats.violations, 0, "neither motorcycle crosses on red");
  return { filterStarts, parkedSideBySide, contacts: world.stats.contacts };
}

test("a motorcycle can use spare width to stop beside a queued motorcycle at red", () => {
  const result = runQueue(5);
  assert.equal(result.filterStarts, 1);
  assert.equal(result.parkedSideBySide, true);
  assert.deepEqual(result.contacts, { touch: 0, minor: 0, severe: 0 });
});

test("motorcycles stay single file at red when the approach cannot fit two bodies", () => {
  const result = runQueue(1.4);
  assert.equal(result.filterStarts, 0);
  assert.equal(result.parkedSideBySide, false);
  assert.deepEqual(result.contacts, { touch: 0, minor: 0, severe: 0 });
});
