// Research → physics handoffs must hand the solver the same car the corridor runs: the corridor footprint and height
// (library sizes) with the physics preset's mass, not the legacy 1500 kg, 4.5 × 1.85 × 1.5 m car.
import assert from "node:assert/strict";
import test from "node:test";
import { VEHICLE_PRESETS } from "../physics/vehicle.js";
import { PhysicsWorld } from "../physics/world.js";
import { corridorVehicleProfile } from "./corridor-world.mjs";
import { ImpactWorld } from "./impact-world.mjs";

const car = corridorVehicleProfile("car");

// Record every body row handed to the planar impact solver or the rigid-body world while `run` executes.
async function solverBodies(run) {
  const rows = [];
  const reset = ImpactWorld.prototype.reset, fromImpact = PhysicsWorld.fromImpactScenario;
  ImpactWorld.prototype.reset = function (scenario) { rows.push(...scenario.impact.bodies); return reset.call(this, scenario); };
  PhysicsWorld.fromImpactScenario = function (scenario, options) { rows.push(...scenario.impact.bodies); return fromImpact.call(this, scenario, options); };
  try { await run(); } finally {
    ImpactWorld.prototype.reset = reset;
    PhysicsWorld.fromImpactScenario = fromImpact;
  }
  return rows.filter(row => row.type === "car");
}

const scenes = {
  "pile-up": async () => (await import("./corridor-pileup-demo.mjs")).createPileupReplay(2),
  "moving crash": async () => (await import("./corridor-moving-crash-demo.mjs")).createMovingCrashReplay(),
  // the pre-g27 original (pinned); the "off" twin (C-PI1, the shared runner scenario) follows the loop
  "pedestrian impact": async () => (await import("./corridor-planar-pedestrian-impact.mjs")).comparePlanarPedestrianImpact({ behaviourLegacy: "pre-g27" }),
  "median intrusion": async () => (await import("./corridor-median-intrusion.mjs")).compareMedianIntrusion(),
  "late obstacle": async () => (await import("./corridor-late-obstacle-impact.mjs")).compareLateObstacleImpact(),
  "impact cli": async () => { const { createImpactScenario, runImpactScenario } = await import("./impact-cli.mjs");
    for (const name of ["rear-end", "offset", "barrier", "overpass"]) runImpactScenario(createImpactScenario(name)); },
};

for (const [name, run] of Object.entries(scenes)) {
  test(`${name}: the solver gets the corridor car's footprint and the physics preset's mass`, async () => {
    const bodies = await solverBodies(run);
    assert.ok(bodies.length > 0, `${name}: no car reached a solver`);
    for (const row of bodies) {
      assert.equal(row.mass_kg, VEHICLE_PRESETS.car.mass, `${name} ${row.id}: mass`);
      assert.deepEqual([row.length_m, row.width_m, row.height_m], [car.length, car.width, car.height], `${name} ${row.id}: size`);
    }
  });
}

// G27 1b Task 7C, ruling C-PI1: in "off" the struck person is a scheduled red-light runner the driver cannot stop for at its first constraint
// (corridor-pedestrian-runner.mjs); the impact reaches the solver once, with the corridor car.
test("pedestrian impact: the solver gets the corridor car's footprint and the physics preset's mass (g27-1b)", async () => {
  const { replayPlanarPedestrianImpact } = await import("./corridor-planar-pedestrian-impact.mjs");
  const { RUNNER_IMPACT, runnerImpactFacts } = await import("./corridor-pedestrian-runner.mjs");
  let run;
  const bodies = await solverBodies(() => { run = replayPlanarPedestrianImpact("impact", { behaviourLegacy: "off" }); });
  assert.deepEqual(runnerImpactFacts(run.runner, { capability: 4, desiredMps: 8, laneY: 0 }), RUNNER_IMPACT);
  assert.deepEqual(bodies.map(row => row.id), ["driver"], "one impact handed to the solver");
  for (const row of bodies) {
    assert.equal(row.mass_kg, VEHICLE_PRESETS.car.mass);
    assert.deepEqual([row.length_m, row.width_m, row.height_m], [car.length, car.width, car.height]);
  }
});

test("the rollover after a median crossing runs on the physics preset's mass", async () => {
  const { ROLLOVER_MASS_KG } = await import("./corridor-median-intrusion.mjs");
  assert.equal(ROLLOVER_MASS_KG, VEHICLE_PRESETS.car.mass);
});

test("the closed-form two-car check uses the physics car footprint", async () => {
  const { compareClosedFormRearImpact } = await import("./impact-balance.mjs");
  const rows = [];
  const fromImpact = PhysicsWorld.fromImpactScenario;
  PhysicsWorld.fromImpactScenario = function (scenario, options) { rows.push(...scenario.impact.bodies); return fromImpact.call(this, scenario, options); };
  let result;
  try { result = compareClosedFormRearImpact(); } finally { PhysicsWorld.fromImpactScenario = fromImpact; }
  for (const row of rows) assert.deepEqual([row.length_m, row.width_m], [VEHICLE_PRESETS.car.length, VEHICLE_PRESETS.car.width]);
  for (const [key, error] of Object.entries(result.absolute_error)) assert.ok(error < 1e-6, `${key}: ${error}`);
});

test("the wheel-lift wreck hull and the tow load are the corridor car", async () => {
  const { WRECK_HULL } = await import("./corridor-wheel-lift-recovery-demo.mjs");
  assert.deepEqual(WRECK_HULL.min.slice(0, 2), [-car.length / 2, -car.width / 2]);
  assert.deepEqual(WRECK_HULL.max, [car.length / 2, car.width / 2, car.height]);
  const { TOW_LIMITS, NOMINAL_CAR_HALF_LENGTH_M } = await import("./corridor-tow-dynamics-demo.mjs");
  assert.equal(TOW_LIMITS.load_mass_kg, VEHICLE_PRESETS.car.mass);
  assert.equal(NOMINAL_CAR_HALF_LENGTH_M, car.length / 2);
});
