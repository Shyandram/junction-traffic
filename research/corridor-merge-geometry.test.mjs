// C-MZ1 MZ-1 geometry (research/corridor-merge-geometry.mjs; spec section 4.3): swept-span sets and pose-sampled sets.
import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { bodyAt, bodiesTouch, POSE_SAMPLE_M, poseSampledBodies, routeCorners, setsTouch, sweptBodies } from "./corridor-merge-geometry.mjs";

const CAR = corridorVehicleFootprint("car");
const HALF = CAR.length_m / 2;
const scene = id => corpusScenes().find(row => row.id === id);
const routesOf = row => compileRoutes(corpusSceneJson(row).map);

// the corners of an oriented planar box (planar-footprints shape)
const cornersOf = body => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([l, w]) => [
  body.x + l * body.halfLength * body.ux - w * body.halfWidth * body.uy, body.y + l * body.halfLength * body.uy + w * body.halfWidth * body.ux]);
const contains = (box, [x, y], eps = 1e-9) => {
  const dx = x - box.x, dy = y - box.y;
  return Math.abs(dx * box.ux + dy * box.uy) <= box.halfLength + eps && Math.abs(-dx * box.uy + dy * box.ux) <= box.halfWidth + eps;
};

test("MZ-1: bodyAt is the detector's own footprint (snapshot -> footprint) at every step-end pose, corner poses included", () => {
  const row = scene("af3/exclusive");
  const build = routesOf(row), routes = { "a-main": build(["main", "out"]), "b-feeder": build(["feeder", "out"]) };
  const world = new CorridorWorld();
  world.restoreFlow(corpusSceneJson(row), { tick: 1, start_lane_id: "main", end_lane_id: "out", active: initialRows(row), pending: [] });
  let compared = 0, cornerPoses = 0;
  for (let step = 0; step < 40; step++) {
    for (const agent of world.step({}).observation.agents) {
      const center = (agent.lane_id === "out" ? 30 : 0) + agent.s_m;
      const body = bodyAt(routes[agent.id], { ...CAR, height_m: agent.height_m }, center);
      assert.ok(Math.abs(body.x - agent.position_m[0]) < 1e-9 && Math.abs(body.y - agent.position_m[1]) < 1e-9, `${agent.id} position at ${step}`);
      assert.ok(Math.abs(Math.atan2(body.uy, body.ux) - agent.yaw_rad) < 1e-12, `${agent.id} yaw at ${step}`);
      assert.equal(body.halfLength, agent.length_m / 2);
      assert.equal(body.halfWidth, agent.width_m / 2);
      assert.equal(body.z, agent.position_m[2]);
      if (agent.lane_id !== "out" && center > 30 - 1.5) cornerPoses++;
      compared++;
    }
  }
  assert.ok(compared > 40, "both bodies compared over the run");
  assert.ok(cornerPoses > 0, "at least one step ends with a centre just before the corner (the protruding pose)");
});

test("MZ-1: every pose-sampled body lies inside a swept-span box of the same interval (pose-sampled is a subset of swept)", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  for (const [from, to] of [[20, 34], [27.3, 30], [29.99, 30.01], [12, 12]]) {
    const swept = sweptBodies(route, CAR, from, to), poses = poseSampledBodies(route, CAR, from, to);
    assert.ok(poses.length > 0);
    for (const pose of poses) {
      assert.ok(swept.some(box => cornersOf(pose).every(corner => contains(box, corner))), `pose at ${pose.center} inside a swept box (${from}..${to})`);
      assert.ok(swept.some(box => box.zLow <= pose.zLow && box.zHigh >= pose.zHigh), "and inside its height range");
    }
  }
});

test("MZ-1: the corner-protrusion pose (centre just before the corner, L/2 past it) is in both sets; swept boxes are not clipped", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  const poses = poseSampledBodies(route, CAR, 25, 34);
  // the feeder heads +y to (30, 0) and turns onto out (+x): a body whose centre is just before 30 still heads +y, its front at y = L/2
  const protruding = poses.filter(pose => pose.uy > 0.5 && pose.y + pose.halfLength > HALF - 1e-6);
  assert.ok(protruding.length >= 1, "a protruding pose is sampled");
  assert.ok(protruding.every(pose => pose.center < 30));
  const tip = [30, HALF - 1e-3];
  assert.ok(sweptBodies(route, CAR, 25, 34).some(box => box.uy > 0.5 && contains(box, tip)), "the swept set covers the protrusion along the incoming span");
  assert.ok(sweptBodies(route, CAR, 25, 34).some(box => box.ux > 0.5 && contains(box, [30 - HALF + 1e-3, 0])), "and the turned body's rear on the outgoing span");
});

test("MZ-1: pose samples are at most 0.1 m apart and include the interval ends and both sides of every corner", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  assert.deepEqual(routeCorners(route, 0, route.length), [30]);
  assert.deepEqual(routeCorners(route, 30, 40), [], "a corner at the interval start is the start itself");
  const centers = poseSampledBodies(route, CAR, 27.31, 31.07).map(pose => pose.center);
  assert.equal(centers[0], 27.31);
  assert.equal(centers.at(-1), 31.07);
  assert.ok(centers.includes(30) && centers.some(center => center < 30 && center > 30 - 1e-6), "both sides of the corner");
  for (let index = 1; index < centers.length; index++) {
    assert.ok(centers[index] > centers[index - 1], "strictly increasing");
    assert.ok(centers[index] - centers[index - 1] <= POSE_SAMPLE_M + 1e-12, "at most 0.1 m apart");
  }
  assert.deepEqual(poseSampledBodies(route, CAR, 12, 12).map(pose => pose.center), [12], "a static body is one pose");
});

test("MZ-1: the touch test is the C-CD1 one: planar overlap and overlapping heights", () => {
  const map = { lanes: [
    { id: "low", centerline_m: [[0, 0, 0], [20, 0, 0]], successors: [] },
    { id: "high", centerline_m: [[10, -10, 5], [10, 10, 5]], successors: [] },
    { id: "level", centerline_m: [[10, -10, 0], [10, 10, 0]], successors: [] },
    { id: "abut", centerline_m: [[10, -10, 1.5], [10, 10, 1.5]], successors: [] },
  ], movements: [] };
  const build = compileRoutes(map);
  const low = bodyAt(build(["low"]), CAR, 10);
  assert.equal(bodiesTouch(low, bodyAt(build(["level"]), CAR, 10)), true);
  assert.equal(bodiesTouch(low, bodyAt(build(["high"]), CAR, 10)), false, "5 m above a 1.5 m body");
  assert.equal(bodiesTouch(bodyAt(build(["low"]), { ...CAR, height_m: 6 }, 10), bodyAt(build(["high"]), CAR, 10)), true, "a 6 m tall body below reaches up");
  assert.equal(setsTouch(sweptBodies(build(["low"]), CAR, 0, 20), sweptBodies(build(["high"]), CAR, 0, 20)), false);
  assert.equal(setsTouch(sweptBodies(build(["low"]), CAR, 0, 20), sweptBodies(build(["level"]), CAR, 0, 20)), true);
  // exactly abutting heights do not touch (C-CD1 uses >=)
  assert.equal(bodiesTouch(low, bodyAt(build(["abut"]), CAR, 10)), false);
});

test("MZ-1: sets are frozen, deterministic, and the touch answer does not depend on element order", () => {
  const build = routesOf(scene("probe5/exclusive/held"));
  const feeder = build(["feeder", "out"]), ramp = build(["ramp", "out"]);
  const a = poseSampledBodies(feeder, CAR, 25, 34), b = sweptBodies(ramp, CAR, 20, 34);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a[0]) && Object.isFrozen(b) && Object.isFrozen(b[0]));
  assert.deepEqual(poseSampledBodies(feeder, CAR, 25, 34), a);
  const reversed = [...a].reverse(), rotated = [...b.slice(1), b[0]];
  assert.equal(setsTouch(a, b), setsTouch(reversed, rotated));
  assert.equal(setsTouch(a, b), true);
  assert.equal(setsTouch(poseSampledBodies(feeder, CAR, 10, 20), b), false);
});

test("MZ-1: invalid intervals and shapes throw", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  assert.throws(() => sweptBodies(route, CAR, 20, 10), /interval/);
  assert.throws(() => poseSampledBodies(route, CAR, Number.NaN, 10), /interval/);
  assert.throws(() => bodyAt(route, { length_m: 0, width_m: 1 }, 10), /shape/);
});

test("MZ-1: a lateral offset shifts the pose along the left normal (snapshot), and a swept set padded by |offset| contains the offset poses", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  const plain = bodyAt(route, CAR, 20), shifted = bodyAt(route, CAR, 20, { offset_m: 0.5 });
  assert.ok(Math.abs(shifted.x - (plain.x - 0.5)) < 1e-12 && Math.abs(shifted.y - plain.y) < 1e-12, "the feeder heads +y, so left is -x");
  const padded = sweptBodies(route, CAR, 26, 33, { padding_m: 0.5 });
  for (const pose of poseSampledBodies(route, CAR, 26, 33, { offset_m: 0.5 })) {
    assert.ok(padded.some(box => cornersOf(pose).every(corner => contains(box, corner))), `offset pose at ${pose.center}`);
  }
});

test("MZ-1: the sampling lemma's precondition: sample_m < min(L, W) / 4 for every shape (throws otherwise)", () => {
  const route = routesOf(scene("probe5/exclusive/held"))(["feeder", "out"]);
  const moto = corridorVehicleFootprint("motorcycle"); // min(1.8, 0.7) / 4 = 0.175
  assert.ok(poseSampledBodies(route, moto, 20, 25).length > 0);
  assert.throws(() => poseSampledBodies(route, moto, 20, 25, { sample_m: 0.175 }), /sampl/);
  assert.throws(() => poseSampledBodies(route, { length_m: 4, width_m: 0.4 }, 20, 25), /sampl/, "a 0.4 m wide body needs samples under 0.1 m");
  assert.throws(() => poseSampledBodies(route, CAR, 20, 25, { sample_m: 0 }), /sampl/);
});

// a lane whose two spans meet at local s = 10 (a corner inside the segment), entered after an 11.11 m lane: the route position 11.11 + s rounds onto the corner for
// s = 9.999999999999998 (one ulp below 10), so the route pose turns while the restored local pose (corridor-world snapshot) does not
const CORNER_LOCAL_S = 9.999999999999998;
function cornerScene() {
  const lane = (id, centerline_m, successors) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  const json = corpusSceneJson(scene("probe5/exclusive/held"));
  json.map.merge_zones = [];
  json.map.lanes = [lane("a", [[0, 0, 0], [11.11, 0, 0]], ["b"]), lane("b", [[11.11, 0, 0], [21.11, 0, 0], [21.11, 20, 0]], [])];
  return { json, route: compileRoutes(json.map)(["a", "b"]) };
}

test("MZ-1: bodyAt takes a restored local pose (snapshot's restoredLocalS) at a span end inside a segment, as the detector draws it", () => {
  const { json, route } = cornerScene();
  const position = route.parts[1].offset + CORNER_LOCAL_S;
  assert.ok(CORNER_LOCAL_S < 10 && position - route.parts[1].offset >= 10, "the precondition: rounding puts the route position on the corner");
  const restored = bodyAt(route, CAR, position, { restoredLocalS: CORNER_LOCAL_S }), plain = bodyAt(route, CAR, position);
  assert.equal(restored.ux, 1, "the restored body still heads along the first span (+x)");
  assert.ok(plain.uy > 0.99, "the route position takes the turned span's yaw");
  const world = new CorridorWorld();
  world.restoreFlow(json, { tick: 1, start_lane_id: "a", end_lane_id: "b", pending: [],
    active: [{ id: "held", lane_id: "b", s_m: CORNER_LOCAL_S, speed_mps: 0, start_lane_id: "a", type: "car", tick: 1, desired_mps: 10, wait_reason: null }] });
  const [agent] = world.step({ speed_caps: [{ agent_id: "held", max_speed_mps: 0 }] }).observation.agents;
  assert.equal(agent.s_m, CORNER_LOCAL_S, "the body has not moved: its restored local s is kept");
  assert.deepEqual([restored.x, restored.y, Math.atan2(restored.uy, restored.ux)], [agent.position_m[0], agent.position_m[1], agent.yaw_rad]);
  assert.throws(() => bodyAt(route, CAR, position, { restoredLocalS: -1 }), /restored/);
});

test("MZ-1: the held b-feeder of probe 5 (restored at 29.99 m, never moved) is drawn as the detector draws it", () => {
  const row = scene("probe5/exclusive/held");
  const route = routesOf(row)(["feeder", "out"]);
  const world = new CorridorWorld();
  world.restoreFlow(corpusSceneJson(row), { tick: 1, start_lane_id: "feeder", end_lane_id: "out", active: initialRows(row), pending: [] });
  const agent = world.step({ speed_caps: [{ agent_id: "b-feeder", max_speed_mps: 0 }] }).observation.agents.find(row => row.id === "b-feeder");
  const body = bodyAt(route, CAR, agent.s_m, { restoredLocalS: agent.s_m });
  assert.deepEqual([body.x, body.y, Math.atan2(body.uy, body.ux)], [agent.position_m[0], agent.position_m[1], agent.yaw_rad]);
});

test("MZ-1: a pose-sampled set starting at a restored body's step-start position draws that first pose from the restored local s", () => {
  const { route } = cornerScene();
  const position = route.parts[1].offset + CORNER_LOCAL_S;
  const [still] = poseSampledBodies(route, CAR, position, position, { restoredLocalS: CORNER_LOCAL_S });
  assert.equal(still.ux, 1, "a static (held) body is its restored pose");
  const moving = poseSampledBodies(route, CAR, position, position + 1, { restoredLocalS: CORNER_LOCAL_S });
  assert.equal(moving[0].ux, 1);
  assert.ok(moving.slice(1).every(pose => pose.uy > 0.99), "every later pose is a route pose");
});
