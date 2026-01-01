// Keep crosswalks clear at the signalized junction (studio/README.md, junction section):
// A. a vehicle does not pass its stop line unless the queue ahead leaves room for its whole body beyond the far
//    crosswalk of its movement (道路交通安全規則 §102-I-13), and never comes to rest on a crosswalk when the slow
//    queue ahead would stop it there (assumed, analogy to §111-I-1 / §103-II);
// B. pedestrians wait at the kerb when a standing vehicle blocks their way over the crossing, and go around a
//    standing vehicle's end only within a small reach of the marked crossing.
import assert from "node:assert/strict";
import test from "node:test";
import { resolveBehaviourLegacy } from "../../physics/behaviour-legacy.js";
import { DT, PEDESTRIAN_REACH_M, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const junction = SCENARIOS.find(scene => scene.id === "junction");

// The test-suite switch, resolved once (Ruling P1b-T2f), and the known failures under "off" (G27 1b Task 3, user decision 5,
// 2026-11-28; census-task-3.md "Known failures"): such a test still runs and is reported as todo under "off", and is an
// ordinary test under "pre-g27".
const SWITCH = resolveBehaviourLegacy(undefined);
const knownOff = id => (SWITCH ? false : `known failure ${id} under "off" (docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-3.md, Known failures ${id})`);

// An empty junction: no generated vehicles or pedestrians, only what a test places.
function emptyWorld() {
  return new SandboxWorld(junction, settingsFor(junction, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
}

// Places a vehicle of `type` on the route `laneIds` with its centre at path position `s`.
function place(world, type, laneIds, s, speed = 0) {
  const route = world.route(laneIds);
  const before = new Set(world.agents.keys());
  world.spawnAgent(type, route, driverProfile(type, world.settings, world.rng), speed, null);
  const agent = [...world.agents.values()].find(item => !before.has(item.id));
  agent.s = s;
  const pose = route.path.offsetPose(s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  return agent;
}

// A vehicle held in a queue (not a parked obstruction to drive around): it stays where it is.
function hold(agent) {
  agent.profile = { ...agent.profile, v0: 0.01 };
  agent.v = 0;
}
const keepHeld = agents => { for (const agent of agents) agent.stoppedFor = 0; };

const sortedCrossings = route => [...route.crossings].sort((a, b) => a.s0 - b.s0);
const onCrossing = agent => agent.route.crossings.some(c => agent.s + agent.length / 2 > c.s0 && agent.s - agent.length / 2 < c.s1);

test("A: a platoon behind a short exit queue: only the vehicle that fits beyond the far crosswalk enters", () => {
  const world = emptyWorld();
  const lanes = ["south-in", "south-out"];
  const route = world.route(lanes);
  const [near, far] = sortedCrossings(route);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  assert(near.s0 > stop.s && far.s0 > near.s1, "stop line, near crosswalk, far crosswalk in that order");
  // The exit queue leaves room for one car (4.5 m plus its jam gap) beyond the far crosswalk, not for two.
  const leader = place(world, "car", lanes, far.s1 + 8.5 + 2.25);
  hold(leader);
  const platoon = [80, 70, 60].map(s => place(world, "car", lanes, s, 8));
  const restingOn = new Map();
  for (let i = 0; i < 18 / DT; i++) {
    world.step({ observe: false });
    keepHeld([leader]);
    for (const agent of platoon) {
      if (agent.v < 0.1 && onCrossing(agent)) restingOn.set(agent.id, (restingOn.get(agent.id) ?? 0) + 1);
    }
  }
  // Still green for the platoon: the second car waits for room beyond the far crosswalk, not for the signal.
  assert.equal(world.signalState[stop.group], "green");
  assert.deepEqual([...restingOn].filter(([, ticks]) => ticks > 20), [], "nobody stands on a crosswalk");
  const [first, second, third] = platoon;
  assert(first.s - first.length / 2 > far.s1, `the first car is beyond the far crosswalk (rear at ${(first.s - first.length / 2).toFixed(2)}, crosswalk ends ${far.s1.toFixed(2)})`);
  assert(second.s + second.length / 2 <= stop.s + 0.3, `the second car waits at the stop line (front ${(second.s + second.length / 2).toFixed(2)}, stop line ${stop.s.toFixed(2)})`);
  assert.equal(second.waitReason, "box");
  assert(third.s < second.s);
});

test("A: a vehicle already in the box comes to rest before the far crosswalk, not on it", () => {
  const world = emptyWorld();
  const lanes = ["south-in", "south-out"];
  const route = world.route(lanes);
  const [, far] = sortedCrossings(route);
  const leader = place(world, "car", lanes, far.s1 + 2.25 + 1.0); // the exit queue reaches back to the crosswalk
  hold(leader);
  // In the box (past the near crosswalk) at 3 m/s, with room to stop comfortably before the far crosswalk.
  const car = place(world, "car", lanes, far.s0 - 12, 3);
  assert(car.s - car.length / 2 > sortedCrossings(route)[0].s1, "already past the near crosswalk");
  let hardest = 0;
  for (let i = 0; i < 15 / DT; i++) { world.step({ observe: false }); keepHeld([leader]); hardest = Math.min(hardest, car.acc); }
  assert(car.v < 0.1, "stopped");
  assert(car.s + car.length / 2 <= far.s0, `front ${(car.s + car.length / 2).toFixed(2)} before the crosswalk at ${far.s0.toFixed(2)}`);
  assert(hardest >= -1.6 * car.profile.b, `braking ${hardest.toFixed(2)} m/s2 within 1.6 b`);
});

test("A: with keep-clear switched off for the junction (toolbar rule blockBox: false), drivers enter anyway", () => {
  const world = emptyWorld();
  const id = world.rules.describe().junctions[0].id;
  world.rules.apply({ junctions: { [id]: { blockBox: false } } });
  const lanes = ["south-in", "south-out"];
  assert.equal(world.rules.blockBox(world.route(lanes).movementPieces[0].id), false);
  const route = world.route(lanes);
  const [, far] = sortedCrossings(route);
  const leader = place(world, "car", lanes, far.s1 + 8.5 + 2.25);
  hold(leader);
  const platoon = [80, 70].map(s => place(world, "car", lanes, s, 8));
  for (let i = 0; i < 20 / DT; i++) { world.step({ observe: false }); keepHeld([leader]); }
  assert(platoon[1].s + platoon[1].length / 2 > route.stops.find(item => !item.virtual).s + 0.3);
});

// --- B: pedestrians -------------------------------------------------------------------------------------------------

// cross-east is walked on the walk-ns signal, green from t = 0; east-in vehicles cross it just after their stop line.
function crossingWithTruck(type) {
  const world = emptyWorld();
  const lanes = ["east-in", "east-out"];
  const route = world.route(lanes);
  const near = route.crossings.find(c => c.id === "cross-east");
  let blocker = null;
  if (type) {
    blocker = place(world, type, lanes, (near.s0 + near.s1) / 2);
    hold(blocker);
  }
  const walk = world.crosswalks.get("cross-east");
  assert.equal(world.signalState[walk.crossing.signal_group_id], "green");
  // Walk toward the half of the crossing the vehicle stands on, from the kerb on the other side.
  const along = blocker ? (blocker.x - walk.line[0][0]) * Math.cos(walk.yaw) + (blocker.y - walk.line[0][1]) * Math.sin(walk.yaw) : walk.length;
  const direction = along > walk.length / 2 ? 1 : -1;
  const person = world.addPedestrian("cross-east", { direction, offset: 0, speed: 1.3 });
  return { world, walk, person, blocker, direction };
}

const progress = (person, walk) => (person.direction > 0 ? person.p + 1.2 : walk.length + 1.2 - person.p);

test("B: a pedestrian does not step off the kerb into a crossing blocked by a standing heavy vehicle", () => {
  const { world, walk, person, blocker } = crossingWithTruck("heavy_vehicle");
  let furthest = 0;
  for (let i = 0; i < 12 / DT; i++) {
    world.step({ observe: false });
    keepHeld([blocker]);
    furthest = Math.max(furthest, progress(person, walk));
  }
  // The marked crossing runs 1.5 m past each kerb onto the footway; the person starts 1.2 m before it.
  assert(furthest < 2.7, `walked ${furthest.toFixed(2)} m from the waiting spot (kerb at 2.7 m)`);
  assert.equal(person.state, "waiting");
});

test("B: the same pedestrian crosses when nothing stands on the crossing", () => {
  const { world, walk, person } = crossingWithTruck(null);
  let furthest = 0;
  for (let i = 0; i < 12 / DT; i++) { world.step({ observe: false }); furthest = Math.max(furthest, progress(person, walk)); }
  assert(furthest > 10, `walked ${furthest.toFixed(2)} m`);
});

test("B: round the end of a passenger car standing across the crossing, within reach of the marking", () => {
  const { world, walk, person, blocker } = crossingWithTruck("car");
  const half = (walk.crossing.width_m ?? 3) / 2;
  let furthest = 0, widest = 0;
  for (let i = 0; i < 13 / DT; i++) {
    world.step({ observe: false });
    keepHeld([blocker]);
    furthest = Math.max(furthest, progress(person, walk));
    widest = Math.max(widest, Math.abs(person.offset));
  }
  assert(furthest > walk.length, `walked ${furthest.toFixed(2)} m`);
  assert(widest > half && widest <= half + PEDESTRIAN_REACH_M + 1e-9, `offset ${widest.toFixed(2)} m`);
});

test("B: a pedestrian caught on the crossing by a standing heavy vehicle stays within reach of the marked crossing", () => {
  const { world, walk, person, blocker } = crossingWithTruck("heavy_vehicle");
  // Already walking, a step short of the vehicle.
  person.state = "walking";
  const along = (blocker.x - walk.line[0][0]) * Math.cos(walk.yaw) + (blocker.y - walk.line[0][1]) * Math.sin(walk.yaw);
  person.p = along - person.direction * (blocker.width / 2 + 0.7);
  world.integratePedestrian(person);
  const half = (walk.crossing.width_m ?? 3) / 2;
  let widest = 0;
  for (let i = 0; i < 20 / DT; i++) {
    world.step({ observe: false });
    keepHeld([blocker]);
    widest = Math.max(widest, Math.abs(person.offset));
  }
  assert(widest <= half + PEDESTRIAN_REACH_M + 1e-9, `offset ${widest.toFixed(2)} m (marked half width ${half} m)`);
  assert.equal(person.state, "walking");
  assert.equal(person.v, 0, "waits beside the vehicle");
});

test("B: a vehicle and a pedestrian standing beside its flank do not wait for each other", () => {
  const world = emptyWorld();
  const lanes = ["south-in", "south-out"];
  const route = world.route(lanes);
  const far = sortedCrossings(route).at(-1);
  const walk = world.crosswalks.get(far.id);
  // A heavy vehicle stopped across the far crosswalk (no way round its ends within reach); a person on that
  // crossing beside its front half, walking toward it and close enough to its flank to be in its corridor.
  const truck = place(world, "heavy_vehicle", lanes, far.s0 + 1.0);
  truck.v = 0;
  const ux = Math.cos(walk.yaw), uy = Math.sin(walk.yaw);
  const c = Math.cos(truck.yaw), s = Math.sin(truck.yaw);
  const side = truck.width / 2 + 0.25 + 0.1; // person centre (class half width 0.25 m): 0.1 m of daylight to the flank
  const spot = [truck.x + c * 1.0 - s * side, truck.y + s * 1.0 + c * side];
  const p = (spot[0] - walk.line[0][0]) * ux + (spot[1] - walk.line[0][1]) * uy;
  const offset = -(spot[0] - walk.line[0][0]) * uy + (spot[1] - walk.line[0][1]) * ux;
  const towardTruck = (truck.x - spot[0]) * ux + (truck.y - spot[1]) * uy > 0 ? 1 : -1;
  const person = world.addPedestrian(far.id, { direction: towardTruck, offset, speed: 1.3 });
  Object.assign(person, { state: "walking", p });
  world.integratePedestrian(person);
  const start = truck.s;
  const startProgress = progress(person, walk);
  let contacts = 0, moved = null;
  for (let i = 0; i < 20 / DT; i++) {
    const { events } = world.step({ observe: false });
    contacts += events.filter(event => event.type === "contact").length;
    if (moved === null && truck.s - start > 0.5) moved = world.time;
  }
  assert(truck.s - start > 3, `the truck moved ${(truck.s - start).toFixed(2)} m`);
  // It edges past the person itself (passPedestrian), before resolveDeadlocks could act (a wait of over 5 s) and
  // without the person having to turn back.
  assert(moved !== null && moved < 4, `the truck started at ${moved?.toFixed(2)} s`);
  assert(!person.turnedBack, "the person did not turn back");
  assert.equal(contacts, 0);
  assert(person.state === "done" || progress(person, walk) > startProgress + 1, "the person walks on");
});

test("B: a pedestrian waiting close beside a standing vehicle steps back from its body and stays held (no flicker)", () => {
  const { world, walk, person, blocker } = crossingWithTruck("heavy_vehicle");
  person.state = "walking";
  const along = (blocker.x - walk.line[0][0]) * Math.cos(walk.yaw) + (blocker.y - walk.line[0][1]) * Math.sin(walk.yaw);
  // 0.15 m between the person's body and the vehicle's flank (the vehicle lies across the crossing).
  person.p = along - person.direction * (blocker.width / 2 + person.width / 2 + 0.15);
  world.integratePedestrian(person);
  const gap = () => Math.abs(person.p - along) - blocker.width / 2 - person.width / 2;
  let released = 0;
  for (let i = 0; i < 3 / DT; i++) {
    world.step({ observe: false });
    keepHeld([blocker]);
    if (person.blockedBy !== blocker.id) released++;
  }
  assert(gap() >= 0.35, `gap to the flank ${gap().toFixed(2)} m`);
  assert.equal(released, 0, "held by the vehicle on every step");
  assert.equal(person.v, 0);
});

// A person pinned on cross-east (by a standing heavy vehicle, no way round within reach) and a car route whose path
// crosses cross-east further along.
function pinnedAcrossTheWay() {
  const world = emptyWorld();
  const xLanes = ["east-in", "north-out"], bLanes = ["south-in", "west-out"];
  const xc = world.route(xLanes).crossings.find(c => c.id === "cross-east");
  const bc = world.route(bLanes).crossings.find(c => c.id === "cross-east");
  const truck = place(world, "heavy_vehicle", xLanes, (xc.s0 + xc.s1) / 2);
  hold(truck);
  const walk = world.crosswalks.get("cross-east");
  const along = (truck.x - walk.line[0][0]) * Math.cos(walk.yaw) + (truck.y - walk.line[0][1]) * Math.sin(walk.yaw);
  // From the far side of the truck, walking toward the car's crossing point.
  const direction = along > bc.pc ? -1 : 1;
  const person = world.addPedestrian("cross-east", { direction, offset: 0, speed: 1.3 });
  Object.assign(person, { state: "walking", p: along - direction * (truck.width / 2 + 0.7) });
  world.integratePedestrian(person);
  for (let i = 0; i < 2 / DT; i++) { world.step({ observe: false }); keepHeld([truck]); }
  return { world, truck, person, bc, bLanes };
}

test("B: a car does not wait for a person pinned by another standing vehicle more than 2.5 m from its path", { todo: knownOff("K3-R1") }, () => {
  const { world, truck, person, bc, bLanes } = pinnedAcrossTheWay();
  assert(person.pinned && person.blockedBy === truck.id, "pinned by the truck");
  const ahead = (bc.pc - person.p) * person.direction;
  assert(ahead > 2.5 && ahead < 7, `the person stands ${ahead.toFixed(2)} m short of the car's path`);
  const car = place(world, "car", bLanes, bc.s0 - 40, 8);
  let waited = 0;
  for (let i = 0; i < 10 / DT && world.agents.has(car.id); i++) {
    world.step({ observe: false });
    keepHeld([truck]);
    if (car.waitFor === person.id) waited++;
  }
  assert.equal(waited, 0, "never waits for the pinned person");
  assert(!world.agents.has(car.id) || car.s - car.length / 2 > bc.s1, "the car is past the crosswalk");
});

test("B: a car keeps giving way to a person side-stepping round the end of a standing car", () => {
  // Two lanes per approach: a car standing across cross-east; the person steps round its end (not pinned) and
  // walks on into the path of a turning car.
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, lanesPerApproach: 2 }));
  const xLanes = ["west-in-1", "west-out-1"];
  const xc = world.route(xLanes).crossings.find(c => c.id === "cross-east");
  const standing = place(world, "car", xLanes, (xc.s0 + xc.s1) / 2);
  hold(standing);
  const turning = place(world, "car", ["south-in-2", "west-out-2"], 85, 6);
  const person = world.addPedestrian("cross-east", { direction: -1, offset: 0, speed: 1.3 });
  Object.assign(person, { state: "walking", p: 11.5 });
  world.integratePedestrian(person);
  let clearance = Infinity, hardest = 0, held = 0;
  for (let i = 0; i < 20 / DT && world.agents.has(turning.id); i++) {
    world.step({ observe: false });
    keepHeld([standing]);
    if (person.blockedBy === standing.id) held++;
    if (turning.v > 1) hardest = Math.min(hardest, turning.acc); // braking while still moving (not the last tick of a stop)
    if (person.state === "done") continue;
    const c = Math.cos(turning.yaw), s = Math.sin(turning.yaw), dx = person.x - turning.x, dy = person.y - turning.y;
    const ex = Math.max(0, Math.abs(dx * c + dy * s) - turning.length / 2), ey = Math.max(0, Math.abs(-dx * s + dy * c) - turning.width / 2);
    clearance = Math.min(clearance, Math.hypot(ex, ey) - person.width / 2);
  }
  assert(held > 0, "the standing car held the person for a while");
  assert(clearance >= 0.4, `closest approach ${clearance.toFixed(2)} m`);
  assert(hardest >= -1.6 * turning.profile.b, `braking ${hardest.toFixed(2)} m/s2 above 1 m/s`);
});

test("B: resolveDeadlocks follows a wait for a pedestrian on to the vehicle that holds them", () => {
  // The car waits for the person, the person is held by the truck, the truck waits for the car: a cycle only
  // through the pedestrian link.
  const { world, truck, person } = pinnedAcrossTheWay();
  const car = place(world, "car", ["south-in", "west-out"], 60);
  for (const [agent, reason, waitFor] of [[car, "crosswalk", person.id], [truck, "yield", car.id]]) {
    Object.assign(agent, { v: 0, waitReason: reason, waitFor, stoppedFor: 10 });
  }
  world.resolveDeadlocks();
  assert.equal(car.pedPass?.id, person.id, "the car waiting for the person gets a pass");
  assert(truck.goUntil > world.time, "the truck, which yields, is let go");
});

test("A: behind a leader crawling out over the near crosswalk with an empty exit, the next car is not held", () => {
  const world = emptyWorld();
  const lanes = ["south-in", "south-out"];
  const route = world.route(lanes);
  const stop = route.stops.find(item => !item.virtual).s;
  const leader = place(world, "car", lanes, stop + 4 + 2.25, 2);
  leader.profile = { ...leader.profile, v0: 2 };
  const car = place(world, "car", lanes, stop - 0.3 - 2.5 - 0.5);
  let crossed = null;
  for (let i = 0; i < 10 / DT && crossed === null; i++) {
    world.step({ observe: false });
    if (car.s + car.length / 2 > stop + 0.5) crossed = world.time;
  }
  assert(crossed !== null && crossed < 3, `crossed the stop line at ${crossed?.toFixed(2)} s`);
});

test("A: a keep-clear hold that appears too late to stop at comfortably is not taken", () => {
  const world = emptyWorld();
  const lanes = ["south-in", "south-out"];
  const route = world.route(lanes);
  const far = sortedCrossings(route).at(-1);
  const end = place(world, "car", lanes, 142);
  hold(end);
  // This one stops behind `end` with its rear still on the far crosswalk.
  place(world, "car", lanes, far.s1 + 0.5 + 2.25 - 1.5, 3);
  const car = place(world, "car", lanes, far.s0 - 1 - 2 - 2.25, 3);
  let hardest = 0;
  for (let i = 0; i < 12 / DT; i++) { world.step({ observe: false }); keepHeld([end]); hardest = Math.min(hardest, car.acc); }
  assert(hardest >= -1.6 * car.profile.b, `braking ${hardest.toFixed(2)} m/s2 within 1.6 b`);
});

test("B: a turning heavy vehicle edges past a person standing beside its front half who waits for it", () => {
  // Standing on its near crosswalk, about to turn; the person stands 0.42 m off its flank (about the stand-off),
  // walking toward it, inside the swept corridor of the turn.
  for (const [lanes, side] of [[["south-in", "west-out"], 1], [["south-in", "east-out"], -1]]) {
    const world = emptyWorld();
    const route = world.route(lanes);
    const near = sortedCrossings(route)[0];
    const truck = place(world, "heavy_vehicle", lanes, near.s0 + 1.2);
    const walk = world.crosswalks.get(near.id);
    const ux = Math.cos(walk.yaw), uy = Math.sin(walk.yaw), c = Math.cos(truck.yaw), s = Math.sin(truck.yaw);
    const lateral = side * (truck.width / 2 + 0.25 + 0.42);
    const spot = [truck.x + c * 1.2 - s * lateral, truck.y + s * 1.2 + c * lateral];
    const p = (spot[0] - walk.line[0][0]) * ux + (spot[1] - walk.line[0][1]) * uy;
    const offset = -(spot[0] - walk.line[0][0]) * uy + (spot[1] - walk.line[0][1]) * ux;
    const toward = (truck.x - spot[0]) * ux + (truck.y - spot[1]) * uy > 0 ? 1 : -1;
    const person = world.addPedestrian(near.id, { direction: toward, offset, speed: 1.3 });
    Object.assign(person, { state: "walking", p });
    world.integratePedestrian(person);
    const start = truck.s;
    let moved = null, contacts = 0, waited = 0;
    for (let i = 0; i < 12 / DT; i++) {
      const { events } = world.step({ observe: false });
      contacts += events.filter(event => event.type === "contact").length;
      if (truck.waitFor === person.id) waited++;
      if (moved === null && truck.s - start > 0.5) moved = world.time;
    }
    assert(waited > 0, `${lanes.join(">")}: the truck waited for the person at first`);
    // Before resolveDeadlocks could act (a wait of over 5 s), and without the person turning back.
    assert(moved !== null && moved < 4, `${lanes.join(">")}: the truck started at ${moved?.toFixed(2)} s`);
    assert(!person.turnedBack, `${lanes.join(">")}: the person did not turn back`);
    assert.equal(contacts, 0);
  }
});
