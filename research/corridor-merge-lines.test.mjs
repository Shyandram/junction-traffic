// C-MZ1 MZ-3 lines (research/corridor-merge-lines.mjs; spec sections 2.2, 4.5, 4.6): clearance lines, the safe line sigma, reachability (kappa), clearance, involvement.
import assert from "node:assert/strict";
import test from "node:test";

import { corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { corpusSceneJson, corpusScenes } from "./corridor-merge-corpus.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { bodyAt, poseSampledBodies, setsTouch, sweptBodies } from "./corridor-merge-geometry.mjs";
import { compileMergeGuard } from "./corridor-merge-guard.mjs";
import {
  boundLine, clearanceLine, compileSafeLines, crossingPath, hasCleared, involvement, lineReachable, needsArbitration, regionExtent, releaseCenter, remainingPath, safeLineOf,
  splitSeparation, yieldLine,
} from "./corridor-merge-lines.mjs";
import { createCorridorLoadScenario } from "./corridor-load-benchmark.mjs";

const CAR = corridorVehicleFootprint("car");
const HALF = CAR.length_m / 2;
const GAP = corridorVehicleSpacing("car").gap_m;
const DT = 0.1, TOL = 1e-8;
const scene = id => corpusScenes().find(row => row.id === id);
const near = (actual, expected, message, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, `${message}: ${actual} vs ${expected}`);

// the corpus scene's map and route builder, and a body { route, center } from a corpus vehicle row [id, lane, front, speed]
function sceneOf(id) {
  const row = scene(id), json = corpusSceneJson(row), build = compileRoutes(json.map);
  const bodies = Object.fromEntries(row.vehicles.map(([name, lane, front, speed]) => [name, { route: build([lane, "out"]), center: front - HALF, front, speed }]));
  return { row, map: json.map, build, bodies };
}
const shapeOf = type => corridorVehicleFootprint(type);

test("MZ-3: C-AF3 scene: b-feeder's whole-body clearance line against a-main's remaining path is 29.11 m (census part 6), in both tiers", () => {
  const { bodies } = sceneOf("af3/exclusive");
  const main = bodies["a-main"], feeder = bodies["b-feeder"];
  const until = releaseCenter({ route: main.route, shape: CAR, seam: 30, gap: GAP });
  assert.equal(until, 30 + GAP + HALF, "the release: main's rear past its seam by the yielding body's standstill gap");
  for (const tier of ["robust", "known"]) {
    const path = remainingPath(tier, { route: main.route, shape: CAR, center: main.center, until });
    const { line, touches } = clearanceLine({ route: feeder.route, shape: CAR, center: feeder.center, against: path });
    near(line, 29.11, `${tier} line`);
    assert.equal(touches, true);
    assert.equal(setsTouch([bodyAt(feeder.route, CAR, line - HALF)], path), false, "the stopped body at the line is outside the partner's path");
    assert.equal(setsTouch([bodyAt(feeder.route, CAR, line - HALF + 1e-6)], path), true, "and the line is the farthest such front");
  }
});

test("MZ-3: probe 5: c-ramp's clearance line against the resting b-feeder's remaining path is 27.685 m (the corner protrusion), reachable at step 0", () => {
  const { bodies } = sceneOf("probe5/exclusive/held");
  const feeder = bodies["b-feeder"], ramp = bodies["c-ramp"];
  const until = releaseCenter({ route: feeder.route, shape: CAR, seam: 30, gap: GAP });
  for (const tier of ["robust", "known"]) {
    const path = remainingPath(tier, { route: feeder.route, shape: CAR, center: feeder.center, until });
    near(clearanceLine({ route: ramp.route, shape: CAR, center: ramp.center, against: path }).line, 30 - HALF, `${tier} line`);
  }
  const path = remainingPath("robust", { route: feeder.route, shape: CAR, center: feeder.center, until });
  const { line } = clearanceLine({ route: ramp.route, shape: CAR, center: ramp.center, against: path });
  assert.equal(lineReachable({ front: ramp.front, speed: ramp.speed, capability: 4, line, dt: DT, tolerance: TOL }), true);
});

test("MZ-3: C-ON2 14 m (spec 5.5): the robust line 27.685 m is out of reach from 15.9 m at 10 m/s (kappa = 1); the static-body line is bounded by sigma", () => {
  const { bodies, map, build } = sceneOf("probe5/exclusive/held");
  const feeder = bodies["b-feeder"], ramp = { ...bodies["c-ramp"], front: 15.9, center: 15.9 - HALF };
  const sigma = safeLineOf(compileSafeLines({ map, buildRoute: build, shapeOf }), "out", "ramp", "car");
  const until = releaseCenter({ route: feeder.route, shape: CAR, seam: 30, gap: GAP });
  const robust = clearanceLine({ route: ramp.route, shape: CAR, center: ramp.center,
    against: remainingPath("robust", { route: feeder.route, shape: CAR, center: feeder.center, until }) }).line;
  near(robust, 27.685, "robust line");
  assert.equal(canStopBefore(robust - 15.9, 10, 4, DT, 0, TOL), false, "9.6 > 9.318");
  const robustYield = yieldLine({ raw: robust, sigma, front: 15.9, speed: 10, capability: 4, dt: DT, tolerance: TOL });
  assert.equal(robustYield.reachable, false);
  assert.equal(robustYield.kappa, 1);
  // tier 2 against the body at rest (a single pose): the raw stop short of it lies past the seam (30.01 m), inside the crossing path; sigma bounds it
  const staticPath = remainingPath("known", { route: feeder.route, shape: CAR, center: feeder.center, until: feeder.center });
  assert.equal(staticPath.length, 1);
  const raw = clearanceLine({ route: ramp.route, shape: CAR, center: ramp.center, against: staticPath }).line;
  near(raw, 30.01, "raw static-body line");
  const handed = yieldLine({ raw, sigma, front: 15.9, speed: 10, capability: 4, dt: DT, tolerance: TOL });
  assert.ok(handed.line <= sigma, "no line beyond sigma");
  near(handed.line, 27.685, "bounded static-body line");
  assert.equal(handed.kappa, 1, "out of reach: Y_B or B, never a line inside the crossing path (R4)");
});

test("MZ-3: a body already inside the partner's path has line -Infinity (a physical obstruction), and no touch up to the limit returns the limit", () => {
  const { bodies } = sceneOf("probe5/exclusive/held");
  const feeder = bodies["b-feeder"], ramp = bodies["c-ramp"];
  const rampPath = remainingPath("robust", { route: ramp.route, shape: CAR, center: ramp.center, until: releaseCenter({ route: ramp.route, shape: CAR, seam: 30, gap: GAP }) });
  // b-feeder at rest at 29.99 m lies in c-ramp's remaining path
  assert.deepEqual(clearanceLine({ route: feeder.route, shape: CAR, center: feeder.center, against: rampPath }), { line: -Infinity, touches: true });
  // far from the merge, limited to 10 m of centre travel: no touch
  assert.deepEqual(clearanceLine({ route: ramp.route, shape: CAR, center: 3, limit: 10, against: poseSampledBodies(feeder.route, CAR, 3, 4) }),
    { line: 10 + HALF, touches: false });
  assert.equal(lineReachable({ front: 10, speed: 0, capability: 4, line: -Infinity, dt: DT, tolerance: TOL }), false);
});

test("MZ-3: sigma per (approach, vehicle type): 27.685 m for feeder and ramp; 29.11 m for the feeder and 27.685 m for main in the C-AF3 scene; seam 30 m", () => {
  const probe = sceneOf("probe5/exclusive/held"), af3 = sceneOf("af3/exclusive"), three = sceneOf("af3-ramp/predictive_zipper/5");
  const table = compileSafeLines({ map: probe.map, buildRoute: probe.build, shapeOf });
  assert.deepEqual(table.map(row => [row.target, row.approach, row.type]), [["out", "feeder", "car"], ["out", "ramp", "car"]],
    "rev 3: the scene fleet per lane, the approach lanes' admitted types (the corpus lanes admit car only)");
  for (const row of table) assert.equal(row.seam, 30);
  near(safeLineOf(table, "out", "feeder", "car"), 30 - HALF, "feeder");
  near(safeLineOf(table, "out", "ramp", "car"), 30 - HALF, "ramp");
  assert.throws(() => safeLineOf(table, "out", "feeder", "motorcycle"), /no safe line/, "a type the lane does not admit has no row (restoreFlow refuses it, spec 4.6)");
  const af3Table = compileSafeLines({ map: af3.map, buildRoute: af3.build, shapeOf });
  near(safeLineOf(af3Table, "out", "feeder", "car"), 29.11, "feeder against main (and the target-lane sweep)");
  near(safeLineOf(af3Table, "out", "main", "car"), 30 - HALF, "main against the turned feeder body's rear on out");
  near(safeLineOf(compileSafeLines({ map: three.map, buildRoute: three.build, shapeOf }), "out", "feeder", "car"), 30 - HALF, "three approaches: the most restrictive");
});

test("MZ-3: sigma per (approach, own type) against every partner type the partner lanes admit (rev 3, spec 4.6)", () => {
  const { map } = sceneOf("probe5/exclusive/held");
  const mixed = structuredClone(map);
  mixed.lanes.find(lane => lane.id === "feeder").allowed_types = ["car", "bus"];
  mixed.lanes.find(lane => lane.id === "ramp").allowed_types = ["motorcycle", "car"];
  const build = compileRoutes(mixed);
  const table = compileSafeLines({ map: mixed, buildRoute: build, shapeOf });
  assert.deepEqual(table.map(row => [row.approach, row.type]), [["feeder", "bus"], ["feeder", "car"], ["ramp", "car"], ["ramp", "motorcycle"]], "own types: the approach's");
  const bus = corridorVehicleFootprint("bus");
  near(safeLineOf(table, "out", "ramp", "car"), 30 - bus.length_m / 2, "the ramp clears the feeder's bus protrusion");
  near(safeLineOf(table, "out", "ramp", "motorcycle"), 30 - bus.length_m / 2, "for every own type");
  near(safeLineOf(table, "out", "feeder", "car"), 30 - HALF, "the feeder clears the ramp's car and motorcycle only");
  near(safeLineOf(table, "out", "feeder", "bus"), 30 - HALF, "a bus yielder stops with its front at the car's protrusion");
  assert.throws(() => safeLineOf(table, "out", "ramp", "bus"), /no safe line/, "no bus row on the ramp");
});

test("MZ-3: sigma takes a fleet override for every lane (a global worst case moves it upstream)", () => {
  const { map, build } = sceneOf("probe5/exclusive/held");
  const global = compileSafeLines({ map, buildRoute: build, shapeOf, fleet: ["bus", "car", "motorcycle"] });
  const bus = corridorVehicleFootprint("bus");
  near(safeLineOf(global, "out", "feeder", "car"), 30 - bus.length_m / 2, "a bus's protrusion past the corner");
  near(safeLineOf(global, "out", "feeder", "bus"), 30 - bus.length_m / 2, "and for a bus yielder");
  assert.throws(() => safeLineOf(global, "out", "feeder", "truck"), /no safe line/);
});

test("MZ-3: no handed-out line is beyond sigma; sigma equals the entry line for holds >= 5 m and moves it upstream for a 1 m hold", () => {
  const { map, build } = sceneOf("probe5/exclusive/held");
  const sigma = safeLineOf(compileSafeLines({ map, buildRoute: build, shapeOf }), "out", "ramp", "car");
  for (const hold of [15, 10, 5]) assert.equal(boundLine(30 - hold, sigma), 30 - hold, `hold ${hold}`);
  assert.equal(boundLine(30 - 1, sigma), sigma, "hold 1 m");
  assert.ok(sigma < 29);
  for (const line of [-Infinity, 0, 27, 27.685, 28, 29.99, 30, 30.01, Infinity]) assert.ok(boundLine(line, sigma) <= sigma, `line ${line}`);
  assert.equal(boundLine(20, -Infinity), -Infinity);
  // yieldLine also bounds a clearance line: the resting body's line can never pass sigma
  for (const raw of [12, 27.685, 29.5, 30.01]) {
    const { line } = yieldLine({ raw, sigma, front: 5, speed: 0, capability: 4, dt: DT, tolerance: TOL });
    assert.equal(line, Math.min(raw, sigma));
  }
});

test("MZ-3: compileSafeLines does not depend on the order of zones, approaches, lanes or the fleet", () => {
  const { map, build } = sceneOf("af3-ramp/predictive_zipper/5");
  const base = compileSafeLines({ map, buildRoute: build, shapeOf, fleet: ["car", "motorcycle", "bus"] });
  const shuffled = structuredClone(map);
  shuffled.lanes.reverse();
  shuffled.merge_zones[0].approach_lane_ids.reverse();
  const rebuilt = compileRoutes(shuffled);
  assert.deepEqual(compileSafeLines({ map: shuffled, buildRoute: rebuilt, shapeOf, fleet: ["bus", "motorcycle", "car"] }), base);
  assert.ok(Object.isFrozen(base) && Object.isFrozen(base[0]));
});

test("MZ-3: rev 3 swept boxes for both tiers: the known tier's remaining path is the swept-span set (pose sampling kept in the geometry module only)", () => {
  const { bodies } = sceneOf("probe5/exclusive/held");
  const ramp = bodies["c-ramp"];
  const until = releaseCenter({ route: ramp.route, shape: CAR, seam: 30, gap: GAP });
  assert.deepEqual(remainingPath("known", { route: ramp.route, shape: CAR, center: ramp.center, until }), sweptBodies(ramp.route, CAR, ramp.center, until));
  assert.deepEqual(remainingPath("known", { route: ramp.route, shape: CAR, center: 20, until: 20 }), sweptBodies(ramp.route, CAR, 20, 20), "a body at rest");
  assert.deepEqual(remainingPath("known", { route: ramp.route, shape: CAR, center: 20, until: 19 }), [], "already past");
  assert.throws(() => remainingPath("sampled", { route: ramp.route, shape: CAR, center: 20, until: 21 }), /tier/);
});

test("MZ-3: braking <= 0 (review I2): a moving body reaches no line (committed, kappa = 1); a body at rest is static and reaches every line not behind its front", () => {
  for (const capability of [0, -1, Number.NaN]) {
    assert.equal(lineReachable({ front: 10, speed: 5, capability, line: 1000, dt: DT, tolerance: TOL }), false, `capability ${capability} moving`);
    assert.equal(lineReachable({ front: 10, speed: 2 * TOL, capability, line: 1000, dt: DT, tolerance: TOL }), false, `capability ${capability} creeping`);
    assert.equal(yieldLine({ raw: 1000, sigma: 1000, front: 10, speed: 5, capability, dt: DT, tolerance: TOL }).kappa, 1);
    // at rest on zero grip it cannot accelerate, and a cap of 0 holds it at 0: it stays where it is
    assert.equal(lineReachable({ front: 10, speed: 0, capability, line: 1000, dt: DT, tolerance: TOL }), true, `capability ${capability} at rest`);
    assert.equal(lineReachable({ front: 10, speed: TOL, capability, line: 10 - TOL, dt: DT, tolerance: TOL }), true, "within the tolerance");
    assert.equal(lineReachable({ front: 10, speed: 0, capability, line: 9.9, dt: DT, tolerance: TOL }), false, "a line behind the front");
    assert.equal(lineReachable({ front: 10, speed: 0, capability, line: -Infinity, dt: DT, tolerance: TOL }), false);
    assert.equal(yieldLine({ raw: 1000, sigma: 1000, front: 10, speed: 0, capability, dt: DT, tolerance: TOL }).kappa, 0);
  }
  // positive capability: a line behind the front is never reachable, even at rest or creeping under capability * dt (canStopBefore alone answers true there: the
  // decelerated speed max(0, v - b dt) is 0); found by the MZ-4 brute-force cross-check (random instance 965: a body at rest 3 m past sigma was given a yield)
  for (const speed of [0, 0.2, 0.4]) {
    assert.equal(lineReachable({ front: 30.728, speed, capability: 4, line: 27.685, dt: DT, tolerance: TOL }), false, `past the line at ${speed} m/s`);
    assert.equal(yieldLine({ raw: 27.685, sigma: 27.685, front: 30.728, speed, capability: 4, dt: DT, tolerance: TOL }).kappa, 1);
  }
  assert.equal(lineReachable({ front: 10, speed: 0, capability: 4, line: 10 - TOL / 2, dt: DT, tolerance: TOL }), true, "within the tolerance");
  // the solver's own test otherwise (canStopBefore, tau = 0)
  assert.equal(lineReachable({ front: 15.9, speed: 10, capability: 4, line: 27.685, dt: DT, tolerance: TOL }), canStopBefore(11.785, 10, 4, DT, 0, TOL));
  assert.throws(() => lineReachable({ front: 0, speed: 0, capability: 4, line: 1, dt: DT }), /tolerance/);
});

test("MZ-3: cleared = rear past its seam by the yielding body's standstill gap (1b-AQ, C-AQ1), or off the route", () => {
  assert.equal(hasCleared({ rear: 31.7, seam: 30, gap: 1.7, onRoute: true, tolerance: TOL }), true);
  assert.equal(hasCleared({ rear: 31.7 - 1e-9, seam: 30, gap: 1.7, onRoute: true, tolerance: TOL }), true, "within the tolerance");
  assert.equal(hasCleared({ rear: 31.69, seam: 30, gap: 1.7, onRoute: true, tolerance: TOL }), false);
  assert.equal(hasCleared({ rear: 0, seam: 30, gap: 1.7, onRoute: false, tolerance: TOL }), true, "left the route");
});

// an involvement row: the step-start facts the world derives for one vehicle and region (spec 2.2)
const candidate = (id, approach, extra = {}) => ({ id, approach, requestTick: 1, reachesTarget: true, excluded: false, regionOverlap: false, cleared: false,
  owner: false, member: false, contender: false, front: 5, speed: 0, capability: 4, sigma: 27.685, ...extra });

test("MZ-3: involvement criteria (a)-(d), the exclusions, and the 1b-AG order", () => {
  const rows = [
    candidate("z-overlap", "feeder", { regionOverlap: true }),
    candidate("y-overlap-cleared", "feeder", { regionOverlap: true, cleared: true }),
    candidate("x-owner", "ramp", { owner: true, requestTick: 0 }),
    candidate("w-member", "ramp", { member: true }),
    candidate("v-unstoppable", "feeder", { front: 15.9, speed: 10 }),
    candidate("u-stoppable", "feeder", { front: 5, speed: 10 }),
    candidate("t-contender", "ramp", { contender: true }),
    candidate("s-lane-change", "ramp", { owner: true, excluded: true }),
    candidate("r-other-target", "ramp", { owner: true, reachesTarget: false }),
    candidate("q-no-grip", "feeder", { capability: 0, front: 1, speed: 1 }),
    candidate("p-no-grip-at-rest", "feeder", { capability: 0, front: 1, speed: 0 }),
  ];
  const result = involvement(rows, { dt: DT, tolerance: TOL });
  assert.deepEqual(result.map(row => [row.id, row.reasons]), [
    ["x-owner", ["b"]],
    ["q-no-grip", ["c"]],
    ["t-contender", ["d"]],
    ["v-unstoppable", ["c"]],
    ["w-member", ["b"]],
    ["z-overlap", ["a"]],
  ]);
  assert.equal(needsArbitration(result), true);
  assert.equal(needsArbitration(result.filter(row => row.approach === "feeder")), false, "one approach: no arbitration (A8)");
  assert.equal(needsArbitration([]), false);
});

test("MZ-3: involvement does not depend on the input order, and frozen inputs are not modified", () => {
  const rows = Object.freeze(["a", "b", "c", "d", "e", "f"].map((id, index) => Object.freeze(candidate(id, index % 2 ? "ramp" : "feeder",
    { regionOverlap: index % 3 === 0, front: 10 + index, speed: index * 2, requestTick: index % 2 }))));
  const base = involvement(rows, { dt: DT, tolerance: TOL });
  for (const order of [[5, 4, 3, 2, 1, 0], [2, 0, 4, 1, 5, 3], [1, 3, 5, 0, 2, 4]]) {
    assert.deepEqual(involvement(order.map(index => rows[index]), { dt: DT, tolerance: TOL }), base);
  }
  assert.throws(() => involvement([candidate("a", "feeder"), candidate("a", "ramp")], { dt: DT, tolerance: TOL }), /duplicate/);
});

const guardOf = (map, build) => compileMergeGuard(map, build, TOL);

test("MZ-3: the region extent comes from the compiled guard's region rows, in every mode", () => {
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const { map, build } = sceneOf(`probe5/${mode}/held`);
    const guard = guardOf(map, build);
    // exclusive / zipper: approach region [15, 30] and target region [30, 34]; approach_following: the approach region runs past the seam by the outlet clearance
    assert.deepEqual(regionExtent(guard, build(["feeder", "out"]), "car", "out"), { start: 15, end: 34 }, mode);
    assert.equal(regionExtent(guard, build(["feeder", "out"]), "car", "elsewhere"), null);
  }
  const { map, build } = sceneOf("probe5/exclusive/held");
  const wide = structuredClone(map);
  wide.merge_zones[0].outlet_clearance_m = 9;
  assert.deepEqual(regionExtent(guardOf(wide, compileRoutes(wide)), build(["ramp", "out"]), "car", "out"), { start: 15, end: 39 });
});

test("MZ-3: a crossing path whose region runs past the target lane's end continues onto the successor lane (not clipped)", () => {
  const { map } = sceneOf("probe5/exclusive/held");
  const short = structuredClone(map);
  const out = short.lanes.find(lane => lane.id === "out");
  out.centerline_m = [[30, 0, 0], [34, 0, 0]]; // exactly the 4 m outlet clearance
  out.successors = ["exit"];
  short.lanes.push({ id: "exit", centerline_m: [[34, 0, 0], [34, 30, 0]], successors: [], allowed_types: ["car"] });
  const build = compileRoutes(short), guard = guardOf(short, build);
  const path = crossingPath({ guard, map: short, buildRoute: build, target: "out", approach: "ramp", type: "car", shape: CAR });
  // the body's centre runs to the region end (34) plus half its length: onto exit, heading +y
  assert.ok(path.some(box => box.uy > 0.99 && box.x === 34 && box.y - box.halfLength <= -HALF + 1e-9 && box.y + box.halfLength >= HALF - 1e-9),
    "a box on exit covers the centre up to 2.315 m past the lane end");
  const again = crossingPath({ guard, map: short, buildRoute: build, target: "out", approach: "ramp", type: "car", shape: CAR });
  assert.deepEqual(again, path, "deterministic");
});

test("MZ-3: rev 4 (4.6, I4): the crossing path is swept to the release point, max(region end, seam + the largest yielder gap) + L/2; corpus sigma unchanged", () => {
  const { map } = sceneOf("probe5/exclusive/held");
  const narrow = structuredClone(map);
  narrow.merge_zones[0].outlet_clearance_m = 0.5; // region end 30.5 < seam 30 + the car's gap 1.7
  const build = compileRoutes(narrow), guard = guardOf(narrow, build);
  const reach = path => Math.max(...path.map(box => box.x + box.halfLength * box.ux));
  const args = { guard, map: narrow, buildRoute: build, target: "out", approach: "ramp", type: "car", shape: CAR };
  near(reach(crossingPath(args)), 30.5 + CAR.length_m, "without a yielder gap: the rear leaves the region end");
  near(reach(crossingPath({ ...args, yielderGap: GAP })), 30 + GAP + CAR.length_m, "with it: the rear reaches seam + gap (cleared, the partner's release)");
  near(reach(crossingPath({ ...args, yielderGap: 0.2 })), 30.5 + CAR.length_m, "the region end when it lies beyond");
  assert.throws(() => crossingPath({ ...args, yielderGap: -1 }), /yielderGap/);
  // compileSafeLines passes the largest standstill gap of the types the OTHER approaches admit (the yielders of this crossing body)
  const asked = [];
  compileSafeLines({ map: narrow, buildRoute: build, shapeOf, gapOf: type => { asked.push(type); return GAP; } });
  assert.deepEqual([...new Set(asked)].sort(), ["car"]);
  // the corpus layouts: region end = seam + 4 m >= seam + 1.7 m, so sigma is unchanged (the 27.685 / 29.11 values are asserted above with the default gapOf)
  near(safeLineOf(compileSafeLines({ map, buildRoute: compileRoutes(map), shapeOf }), "out", "ramp", "car"), 30 - HALF, "probe 5 ramp");
});

test("MZ-3: a caller-supplied extra region (a path conflict across the feeder) moves sigma upstream", () => {
  const { map, build } = sceneOf("probe5/exclusive/held");
  const crossed = structuredClone(map);
  crossed.lanes.push({ id: "cross", centerline_m: [[20, -10, 0], [40, -10, 0]], successors: [], allowed_types: ["car"] });
  const rebuilt = compileRoutes(crossed);
  const conflict = sweptBodies(rebuilt(["cross"]), CAR, 0, 20);
  const extra = (target, approach) => approach === "feeder" ? conflict : [];
  const table = compileSafeLines({ map: crossed, buildRoute: rebuilt, shapeOf, extra });
  near(safeLineOf(table, "out", "feeder", "car"), 30 - 10 - CAR.width_m / 2, "the stopped feeder body stays out of the crossing lane");
  near(safeLineOf(table, "out", "ramp", "car"), 30 - HALF, "the ramp is unchanged");
  near(safeLineOf(compileSafeLines({ map: crossed, buildRoute: rebuilt, shapeOf }), "out", "feeder", "car"), 30 - HALF, "without the extra region");
  assert.equal(build(["feeder", "out"]).length, rebuilt(["feeder", "out"]).length);
});

// --- spec 4.6 amendment (controller ruling 2026-12-05): the shared prefix of a split that rejoins -------------------------------------------------------------------
// The load benchmark's metro: metro:approach splits into metro:tunnel and metro:detour (both start at (1385, 514, 33)), which rejoin at metro:exit (a merge zone).
const metro = () => {
  const { map } = createCorridorLoadScenario({ corridors: 1, connected: true, mode: "detour", mergePolicy: "approach-following" });
  return { map, build: compileRoutes(map) };
};

test("4.6 amendment: on a split that rejoins, each approach's forbidden path starts at its separation point; sigma is finite and outside the remainder", () => {
  const { map, build } = metro();
  const guard = compileMergeGuard(map, build, TOL), table = compileSafeLines({ map, buildRoute: build, shapeOf });
  assert.deepEqual(table.report.noSafeLine, []);
  for (const [reader, other] of [["metro:tunnel", "metro:detour"], ["metro:detour", "metro:tunnel"]]) {
    const route = build([reader, "metro:exit"]), seam = route.transitions[0].entry, otherRoute = build([other, "metro:exit"]);
    const envelope = sweptBodies(route, CAR, 0, seam);
    const from = splitSeparation({ route: otherRoute, shape: CAR, envelope, limit: otherRoute.transitions[0].entry });
    assert.ok(from > 0 && from < 10, `${other} separates from ${reader} near the split (${from})`);
    assert.equal(setsTouch(sweptBodies(otherRoute, CAR, from, from + HALF), envelope), false, "the remainder's first increment is clear of the reader's lane");
    assert.equal(setsTouch(sweptBodies(otherRoute, CAR, from - HALF, from), envelope), true, "the increment before it still touches (the prefix)");
    const sigma = safeLineOf(table, "metro:exit", reader, "car");
    assert.ok(Number.isFinite(sigma) && sigma < seam && sigma > seam - 10, `${reader}: sigma ${sigma}, seam ${seam}`);
    const remainder = crossingPath({ guard, map, buildRoute: build, target: "metro:exit", approach: other, type: "car", shape: CAR, yielderGap: GAP, from });
    assert.equal(setsTouch([bodyAt(route, CAR, sigma - HALF)], remainder), false, "the stopped body at sigma is outside the other approach's remainder");
    assert.equal(setsTouch([bodyAt(route, CAR, sigma - HALF + 1e-6)], remainder), true, "and sigma is the farthest such front");
    const full = crossingPath({ guard, map, buildRoute: build, target: "metro:exit", approach: other, type: "car", shape: CAR, yielderGap: GAP });
    assert.equal(setsTouch([bodyAt(route, CAR, HALF)], full), true, "against the full path (with the shared start) no line exists");
  }
});

test("4.6 amendment: approaches that do not share a split keep their full path (no separation); a zone with no safe line is listed in the compile report", () => {
  const { map, build } = sceneOf("probe5/exclusive/held");
  const feeder = build(["feeder", "out"]), ramp = build(["ramp", "out"]);
  assert.equal(splitSeparation({ route: ramp, shape: CAR, envelope: sweptBodies(feeder, CAR, 0, feeder.transitions[0].entry), limit: ramp.transitions[0].entry }), null);
  assert.deepEqual(compileSafeLines({ map, buildRoute: build, shapeOf }).report.noSafeLine, []);
  // the detour laid on the tunnel (one geometry, still a split): the envelopes never separate before the seam, so nothing is left out and sigma stays -Infinity
  const { map: metroMap } = metro();
  const laid = structuredClone(metroMap);
  laid.lanes.find(lane => lane.id === "metro:detour").centerline_m = structuredClone(laid.lanes.find(lane => lane.id === "metro:tunnel").centerline_m);
  const table = compileSafeLines({ map: laid, buildRoute: compileRoutes(laid), shapeOf });
  assert.deepEqual(table.report.noSafeLine.map(row => `${row.approach}/${row.type}`).filter(key => key.startsWith("metro:")).sort(),
    ["metro:detour/car", "metro:detour/motorcycle", "metro:tunnel/car", "metro:tunnel/motorcycle"]);
  assert.equal(Object.keys(table).includes("report"), false, "the report is not enumerable: the rows compare as before");
});

