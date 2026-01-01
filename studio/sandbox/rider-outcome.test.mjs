import assert from "node:assert/strict";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { RIDER_OUTCOMES, chooseRiderOutcome, outcomeWeights } from "./rider.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const fixed = value => () => value;

test("outcome weights follow speed, impact side and what was hit", () => {
  assert.equal(chooseRiderOutcome({ speed: 1, impact: "front", other: "vehicle" }, fixed(0.1)), "stayed");
  assert.equal(chooseRiderOutcome({ speed: 12, impact: "front", other: "vehicle" }, fixed(0.9)), "thrown_over");
  assert.equal(chooseRiderOutcome({ speed: 12, impact: "side", other: "vehicle" }, fixed(0.9)), "thrown_aside");
  // Nobody vaults a bus or a truck, and side hits do not throw a rider over the bars.
  for (let i = 0; i < 50; i++) {
    assert.notEqual(chooseRiderOutcome({ speed: 15, impact: "front", other: "heavy" }, fixed(i / 50)), "thrown_over");
    assert.notEqual(chooseRiderOutcome({ speed: 15, impact: "side", other: "vehicle" }, fixed(i / 50)), "thrown_over");
  }
  for (const crash of [{ speed: 1, impact: "rear", other: "object" }, { speed: 8, impact: "front", other: "pedestrian" }]) {
    assert.equal(outcomeWeights(crash).length, RIDER_OUTCOMES.length);
  }
});

function world(seed, physics = "full") {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const sandbox = new SandboxWorld(junction, settingsFor(junction, { maxFrames: 0, seed, physics }));
  sandbox.demand = [];
  sandbox.crossingDemand = [];
  return sandbox;
}

function motorcycle(sandbox, s, speed) {
  const route = sandbox.route(["east-in", "east-out"]);
  sandbox.spawnAgent("motorcycle", route, driverProfile("motorcycle", sandbox.settings, sandbox.rng), speed);
  const bike = [...sandbox.agents.values()].at(-1);
  bike.s = s;
  Object.assign(bike, route.path.offsetPose(bike.s, 0));
  bike.d = 0;
  bike.v = speed;
  bike.vx = Math.cos(bike.yaw) * speed;
  bike.vy = Math.sin(bike.yaw) * speed;
  return bike;
}

// A crash set up directly (bike against a parked car ahead, or a car striking the bike's side), then
// stepped until the rider is at rest. Seeds are tried in order until the wanted outcome comes up.
function crash(outcome, { speed, side = false, physics = "full" }) {
  for (let seed = 1; seed < 400; seed++) {
    const sandbox = world(seed, physics);
    const bike = motorcycle(sandbox, 20, speed);
    const heading = [Math.cos(bike.yaw), Math.sin(bike.yaw)];
    const left = [-heading[1], heading[0]];
    let other;
    if (side) {
      const route = sandbox.route(["east-in", "east-out"]);
      sandbox.spawnAgent("car", route, driverProfile("car", sandbox.settings, sandbox.rng), 0);
      other = [...sandbox.agents.values()].at(-1);
      Object.assign(other, { x: bike.x + left[0] * 1.6, y: bike.y + left[1] * 1.6, yaw: bike.yaw - Math.PI / 2, v: 10 });
      other.vx = -left[0] * 10;
      other.vy = -left[1] * 10;
    } else {
      sandbox.addStatic({ id: "parked", type: "car", lane_id: "east-in", s_m: 23.2 });
      other = sandbox.agents.get("parked");
    }
    const events = [];
    sandbox.events = events;
    const toward = side ? left : heading;
    sandbox.contact(bike, other, toward, 0.05);
    if (bike.riderOutcome !== outcome) continue;
    const rider = sandbox.pedestrians.get(`${bike.id}-rider`);
    const frames = [];
    for (let tick = 0; tick < 12 / DT && rider && rider.rider.phase !== "rest"; tick++) {
      const step = sandbox.step({ observe: true });
      events.push(...step.events);
      frames.push(step);
    }
    return { sandbox, bike, other, rider, events, frames, seed };
  }
  assert.fail(`no seed produced ${outcome}`);
}

test("a rider thrown over a parked car lands beyond it and slides to rest", () => {
  const { bike, rider, events, frames } = crash("thrown_over", { speed: 12 });
  assert(rider, "the rider becomes its own body");
  const types = events.map(event => event.type);
  for (const type of ["rider_outcome", "rider_separated", "rider_landed", "rider_at_rest"]) assert(types.includes(type), type);
  const separated = events.find(event => event.type === "rider_separated");
  assert.equal(separated.source_vehicle_id, bike.id);
  assert.equal(separated.rider_role, "operator");
  const landed = events.find(event => event.type === "rider_landed");
  assert(landed.throw_distance_m > 3, `thrown ${landed.throw_distance_m} m`);
  assert(landed.airtime_s > 0.3);
  // Forward of the impact, along the bike's heading.
  const along = (rider.x - bike.x) * Math.cos(bike.yaw) + (rider.y - bike.y) * Math.sin(bike.yaw);
  assert(along > 3, `rider rests ${along.toFixed(1)} m ahead of the bike`);
  assert.equal(rider.rider.phase, "rest");
  assert(Math.abs(Math.abs(bike.roll) - 1.4) < 0.05, "the bike lies on its side");
  // No pedestrian contact with the car while flying over it.
  assert(!events.some(event => event.type === "contact" && event.kind === "pedestrian"));
  const last = frames.at(-1).observation.agents;
  assert.equal(last.find(agent => agent.id === bike.id).rider_separated, true);
  const body = last.find(agent => agent.id === rider.id);
  assert.equal(body.behavior, "lying");
  assert.equal(body.source_vehicle_id, bike.id);
  assert(body.body_bounds_m, "a lying rider is drawn on the road");
});

test("a rider struck from the side is thrown away from the car", () => {
  const { bike, other, rider, events } = crash("thrown_aside", { speed: 6, side: true });
  const outcome = events.find(event => event.type === "rider_outcome");
  assert.equal(outcome.impact, "side");
  const heading = [Math.cos(bike.yaw), Math.sin(bike.yaw)];
  const left = [-heading[1], heading[0]];
  const fromBike = (rider.x - bike.x) * left[0] + (rider.y - bike.y) * left[1];
  assert(fromBike < -0.5, `rider lands on the far side of the bike (${fromBike.toFixed(2)} m)`);
  assert(Math.hypot(rider.x - other.x, rider.y - other.y) > 2);
});

test("going down with the bike keeps the rider sliding beside it", () => {
  const { bike, rider, events } = crash("fell_with_bike", { speed: 8 });
  assert(events.some(event => event.type === "rider_at_rest"));
  assert(Math.hypot(rider.x - bike.x, rider.y - bike.y) < 6, "rider ends near the bike");
  assert(bike.fallen, "the bike is down");
});

test("a rider who stays on is not separated and the bike stays upright", () => {
  const { bike, rider, events } = crash("stayed", { speed: 1.5, physics: "basic" });
  assert.equal(rider, undefined);
  assert(!bike.fallen);
  assert(!events.some(event => event.type === "rider_separated"));
});

test("rider outcomes do not shift the traffic random stream", () => {
  const plain = world(7);
  const crashed = world(7);
  motorcycle(plain, 20, 12);
  const bike = motorcycle(crashed, 20, 12);
  crashed.addStatic({ id: "parked", type: "car", lane_id: "east-in", s_m: 23.2 });
  crashed.contact(bike, crashed.agents.get("parked"), [Math.cos(bike.yaw), Math.sin(bike.yaw)], 0.05);
  assert(bike.riderOutcome);
  assert.equal(crashed.rng(), plain.rng());
});
