// G26 measurement tools (plan Task 2): rectGap (regress/common.mjs) and the keep-clear-run.mjs argument parsing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rectGap } from "./regress/common.mjs";
import { parseArgs } from "./regress/keep-clear-run.mjs";

test("rectGap: separated, touching, overlapping, rotated", () => {
  const box = (x, y, yaw = 0) => ({ x, y, yaw, length: 2, width: 1 });
  assert.equal(rectGap(box(0, 0), box(3, 0)), 1);
  assert.equal(rectGap(box(0, 0), box(2, 0)), 0);
  assert.ok(Math.abs(rectGap(box(0, 0), box(1.5, 0)) + 0.5) < 1e-12);
  assert.ok(Math.abs(rectGap(box(0, 0), box(0, 2, Math.PI / 2)) - 0.5) < 1e-12);
  assert.ok(Math.abs(rectGap(box(0, 0), box(3, 3)) - Math.sqrt(5)) < 1e-12); // corner to corner: Euclidean, not the SAT lower bound (M12)
});

test("keep-clear-run parses --settings/--arm/--detail and leaves the positional form unchanged", () => {
  assert.deepEqual(parseArgs(["root", "3", "heavy15", "600"]),
    { root: "root", seed: 3, label: "heavy15", seconds: 600, settings: {}, arm: null, detail: false });
  assert.deepEqual(parseArgs(["root", "3", "heavy15", "600", "--settings", '{"kinematics":"rear-axle"}', "--arm", "diagnostic", "--detail"]),
    { root: "root", seed: 3, label: "heavy15", seconds: 600, settings: { kinematics: "rear-axle" }, arm: "diagnostic", detail: true });
  // The sweep puts --rules before KC_ARGS.
  const rules = '{"directors":{"p1":{"role":"police","kind":"junction","junction_id":"J1"}}}';
  assert.deepEqual(parseArgs(["root", "5", "user", "1800", "--rules", rules, "--detail"]),
    { root: "root", seed: 5, label: "user", seconds: 1800, settings: {}, arm: null, detail: true, rules: JSON.parse(rules) });
});

test("circumradius of a polygonised circle; default junction turn radii (§3.7)", async () => {
  const { minCircumradius } = await import("./regress/g26-feasibility.mjs");
  const gon = Array.from({ length: 36 }, (_, i) => [10 * Math.cos(i * Math.PI / 18), 10 * Math.sin(i * Math.PI / 18), 0]);
  assert.ok(Math.abs(minCircumradius(gon) - 10) <= 1e-9, `${minCircumradius(gon)}`);
  assert.equal(minCircumradius([[0, 0], [1, 0], [2, 0]]), Infinity);
  const { SandboxWorld } = await import("./engine.js");
  const { SCENARIOS, settingsFor } = await import("./scenarios.js");
  const scene = SCENARIOS.find(item => item.id === "junction");
  const world = new SandboxWorld(scene, settingsFor(scene, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
  for (const approach of ["north", "south", "east", "west"]) {
    const right = minCircumradius(world.movements.get(`${approach}-right`).path_m), left = minCircumradius(world.movements.get(`${approach}-left`).path_m);
    assert.ok(Math.abs(right - 7.86) <= 0.005, `${approach}-right ${right}`);
    assert.ok(Math.abs(left - 11.09) <= 0.005, `${approach}-left ${left}`);
  }
});

test("t1Run passes its constructor options to the world, so g26-residuals.mjs t1 --arm is applied (batch B review M4)", async () => {
  const { t1Run } = await import("./regress/director-t1.mjs");
  const { LIBRARY } = await import("../../library/index.js");
  let touched = 0;
  const library = new Proxy(LIBRARY, { get(target, key) { touched++; return Reflect.get(target, key); } });
  t1Run(1, "flagger", { kinematics: "rear-axle" }, 5, { library });
  assert.ok(touched > 0, "the world built by t1Run reads the library passed in its options");
  const residuals = readFileSync(new URL("./regress/g26-residuals.mjs", import.meta.url), "utf8");
  assert.match(residuals, /t1Run\(seed, "flagger", [^\n]*armOptions\)/);
});

// P33: g_kin < g_old is asserted only where the bodies do not overlap the tangent sweep (2 m past the exit, d 4.0:
// g_old > 0 > g_kin); where both overlap (the brief's d 0.5) rectGap is a penetration depth and the order means
// nothing, so that case asserts only that g_kin is finite and gated by the flag.
test("R1 g_kin is filled only with the flag on, and is < g_old for a car stopped on the outer side of a truck's right turn near the exit", async () => {
  const { r1Pairs } = await import("./regress/keep-clear-run.mjs");
  const kinematics = await import("./kinematics.js");
  const { SandboxWorld } = await import("./engine.js");
  const { SCENARIOS, settingsFor } = await import("./scenarios.js");
  const { driverProfile } = await import("./profiles.js");
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const pairsFor = (extra, dCar) => {
    const w = new SandboxWorld(junction, settingsFor(junction, { seed: 7, maxFrames: 0, demandScale: 0, pedestrianScale: 0, ...extra }));
    const placeBody = (type, laneIds, s, body = undefined) => {
      const route = w.route(laneIds), before = new Set(w.agents.keys());
      w.spawnAgent(type, route, driverProfile(type, w.settings, w.rng), 0, null, body);
      const agent = [...w.agents.values()].find(item => !before.has(item.id));
      agent.s = s;
      const pose = route.path.offsetPose(s, agent.d);
      Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
      return agent;
    };
    // A test-only draw key per draw (harness, ruling 8 of the Task 3 report): in "off" the body is drawn under the key.
    let body = w.bodyFor("heavy_vehicle", "t:r1:0");
    for (let i = 0; i < 200 && body.variant !== "heavy_vehicle.rigid_truck"; i++) body = w.bodyFor("heavy_vehicle", `t:r1:${i + 1}`);
    assert.equal(body.variant, "heavy_vehicle.rigid_truck");
    // The truck at the start of north-right (north-in → east-out), held, waiting for the car.
    const route = w.route(["north-in", "east-out"]), turn = route.path.pieces.find(piece => piece.kind === "movement");
    const truck = placeBody("heavy_vehicle", ["north-in", "east-out"], turn.s0, body);
    // The car held on the turn's exit lane, 2 m past the movement end, on the outer side (d = dCar), stopped by police.
    const exitS = turn.s1 + 2;
    const car = placeBody("car", ["north-in", "east-out"], exitS);
    car.d = dCar; car.dTarget = dCar;
    const pose = car.route.path.offsetPose(exitS, dCar);
    Object.assign(car, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, waitReason: "police" });
    truck.waitFor = car.id;
    for (const a of [truck, car]) { a.v = 0; a.hold = true; }
    return r1Pairs(w, kinematics);
  };
  // Outward, no overlap with the tangent sweep: the kinematic swing reaches the car, the tangent body does not.
  const on = pairsFor({ kinematics: "rear-axle" }, 4.0);
  assert.equal(on.length, 1, JSON.stringify(on));
  assert.ok(Number.isFinite(on[0].g_old) && Number.isFinite(on[0].g_kin), JSON.stringify(on));
  assert.ok(on[0].g_old > 0 && on[0].g_kin < 0, JSON.stringify(on));
  assert.equal(pairsFor({}, 4.0)[0].g_kin, null);
  // Overlap (the brief's d 0.5): finite and flag-gated only.
  const overlap = pairsFor({ kinematics: "rear-axle" }, 0.5);
  assert.equal(overlap.length, 1, JSON.stringify(overlap));
  assert.ok(Number.isFinite(overlap[0].g_kin) && Number.isFinite(overlap[0].g_old), JSON.stringify(overlap));
  const off = pairsFor({}, 0.5);
  assert.equal(off.length, 1);
  assert.equal(off[0].g_kin, null);
});
