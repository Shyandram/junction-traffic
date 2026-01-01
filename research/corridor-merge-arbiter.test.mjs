// C-MZ1 MZ-4 arbiter core, tier 1 (research/corridor-merge-arbiter.mjs; spec sections 5.1-5.6; rev-4 points): exact DP, priority, prefix closure, K8, locks, tier 3,
// and the exhaustive brute-force cross-check (random instances and the corpus core, offline: frozen snapshots, no engine wiring).
import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleProfile } from "./corridor-world.mjs";
import { corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { compileSafeLines, safeLineOf } from "./corridor-merge-lines.mjs";
import { commitLocks } from "./corridor-merge-locks.mjs";
import { oracleMembers } from "./corridor-merge-oracle.mjs";
import { carConstants, playTraced } from "./corridor-merge-containment.mjs";
import { HARD_LIMIT, arbitrateRegion, arrivalStep, bruteForceTier1, intraRegionRing, tier1, tier3, tier3CandidateBound } from "./corridor-merge-arbiter.mjs";

const DT = 0.1, TOL = 1e-8, SIGMA = 27.685, SEAM = 30;
const CAR = corridorVehicleProfile("car");
const car = (id, approach, front, speed, extra = {}) => ({ id, approach, type: "car", front, speed, capability: 4, sigma: SIGMA, seamFront: SEAM, requestTick: 1, cruise: 10,
  acceleration: CAR.acceleration, ...extra });
const problem = (approaches, extra = {}) => ({ target: "out", approaches, dt: DT, tolerance: TOL, ...extra });
const summary = result => result.plan.map(({ id, action, line, predecessors }) => `${id}:${action}${line === null ? "" : `@${Number(line.toFixed(3))}`}${predecessors.length ? `/${predecessors.join(",")}` : ""}`);
const facts = ({ involved, cleared = [] }) => ({ isInvolved: (id, target) => target === "out" && involved.includes(id), hasCleared: id => cleared.includes(id) });

test("MZ-4: the lead-body arrival step is the free rollout's first step with the front at the seam (0 past it)", () => {
  assert.equal(arrivalStep({ front: 30, speed: 0, cruise: 10, acceleration: 2, seamFront: 30, dt: DT }), 0);
  assert.equal(arrivalStep({ front: 29, speed: 10, cruise: 10, acceleration: 2, seamFront: 30, dt: DT }), 1);
  assert.equal(arrivalStep({ front: 20, speed: 10, cruise: 10, acceleration: 2, seamFront: 30, dt: DT }), 10);
  assert.equal(arrivalStep({ front: 20, speed: 0, cruise: 10, acceleration: 0, seamFront: 30, dt: DT, kMax: 50 }), Infinity);
});

test("MZ-4: tier 1 orders by arrival; the later run head yields at sigma to its predecessor set; followers car-follow (P)", () => {
  const result = tier1(problem({ feeder: [car("a1", "feeder", 22, 8), car("a2", "feeder", 10, 8)], ramp: [car("b1", "ramp", 15, 8)] }));
  assert.equal(result.status, "plan");
  assert.deepEqual(result.order, ["a1", "b1", "a2"]);
  assert.deepEqual(summary(result), ["a1:P", "b1:Y@27.685/a1", "a2:Y@27.685/b1"]);
  // a2 is a run head after b1; its predecessor set is every earlier cross-approach body not cleared: b1 (a1 is its own approach)
});

test("MZ-4: the predecessor set holds every earlier uncleared cross-approach body (three approaches); a cleared one is not in it", () => {
  const approaches = { feeder: [car("a1", "feeder", 25, 6)], main: [car("m1", "main", 22, 6)], ramp: [car("r1", "ramp", 12, 6)] };
  assert.deepEqual(summary(tier1(problem(approaches))), ["a1:P", "m1:Y@27.685/a1", "r1:Y@27.685/a1,m1"]);
  approaches.feeder[0] = car("a1", "feeder", 36, 6, { cleared: true });
  assert.deepEqual(summary(tier1(problem(approaches))), ["a1:P", "m1:P", "r1:Y@27.685/m1"]);
});

test("MZ-4: a committed body (sigma out of reach) precedes; two committed heads of different approaches have no tier-1 plan", () => {
  // C-ON2 14 m: c-ramp at 15.9 m and 10 m/s cannot stop before 27.685 m (kappa = 1); b-feeder at 25 m, 3 m/s can, and arrives first (13 steps against 15)
  const one = tier1(problem({ feeder: [car("b-feeder", "feeder", 25, 3, { requestTick: 0 })], ramp: [car("c-ramp", "ramp", 15.9, 10)] }));
  assert.deepEqual(summary(one), ["c-ramp:P", "b-feeder:Y@27.685/c-ramp"]);
  const both = tier1(problem({ feeder: [car("b", "feeder", 17, 10)], ramp: [car("c", "ramp", 15.9, 10)] }));
  assert.equal(both.status, "none");
  assert.equal(both.reason, "no robust order");
});

test("MZ-4: priority: class 1 (commitment) beats arrival; arrival beats the fixed key; ties by (request tick, id)", () => {
  const early = car("a", "feeder", 18, 6), late = car("b", "ramp", 10, 6); // both stoppable before sigma
  assert.deepEqual(tier1(problem({ feeder: [early], ramp: [late] })).order, ["a", "b"]);
  assert.deepEqual(tier1(problem({ feeder: [early], ramp: [{ ...late, commitment: true }] })).order, ["b", "a"], "a valid commitment ranks first");
  const twin = (id, approach, tick) => car(id, approach, 20, 6, { requestTick: tick });
  assert.deepEqual(tier1(problem({ feeder: [twin("z", "feeder", 0)], ramp: [twin("a", "ramp", 1)] })).order, ["z", "a"], "request tick");
  assert.deepEqual(tier1(problem({ feeder: [twin("z", "feeder", 1)], ramp: [twin("a", "ramp", 1)] })).order, ["a", "z"], "then id");
});

test("MZ-4: sigma per approach from compileSafeLines (rev-4 point): in C-AF3 the feeder yields at 29.11 m, main at 27.685 m; the line is the farthest reachable, sigma", () => {
  const row = corpusScenes().find(scene => scene.id === "af3/exclusive");
  const json = corpusSceneJson(row), table = compileSafeLines({ map: json.map, buildRoute: compileRoutes(json.map), shapeOf: () => ({ length_m: CAR.length, width_m: CAR.width }) });
  const sigma = approach => safeLineOf(table, "out", approach, "car");
  assert.ok(Math.abs(sigma("feeder") - 29.11) < 1e-6 && Math.abs(sigma("main") - 27.685) < 1e-6);
  const feederYields = tier1(problem({ main: [car("m", "main", 25, 6, { sigma: sigma("main") })], feeder: [car("f", "feeder", 12, 6, { sigma: sigma("feeder") })] }));
  assert.deepEqual(summary(feederYields), ["m:P", "f:Y@29.11/m"]);
  const mainYields = tier1(problem({ main: [car("m", "main", 12, 6, { sigma: sigma("main") })], feeder: [car("f", "feeder", 25, 6, { sigma: sigma("feeder") })] }));
  assert.deepEqual(summary(mainYields), ["f:P", "m:Y@27.685/f"]);
  // a caller line nearer than sigma is used; one beyond sigma never is
  assert.deepEqual(summary(tier1(problem({ main: [car("m", "main", 25, 6)], feeder: [car("f", "feeder", 12, 6, { line: 20 })] }))), ["m:P", "f:Y@20/m"]);
  assert.deepEqual(summary(tier1(problem({ main: [car("m", "main", 25, 6)], feeder: [car("f", "feeder", 12, 6, { line: 29.5 })] }))), ["m:P", "f:Y@27.685/m"]);
});

test("MZ-4: prefix closure (rev-4 point): a restore that breaks the FIFO-prefix lemma (stoppable leader, committed follower) - the leader is treated as committed", () => {
  // feeder: leader at 24 m, 2 m/s (stops before 27.685); follower at 17 m, 10 m/s (cannot: kappa = 1), 2.37 m behind it - a state restoreFlow accepts
  const leader = car("f1", "feeder", 24, 2), follower = car("f2", "feeder", 17, 10);
  const json = corpusSceneJson({ approaches: ["feeder", "ramp"], mode: "exclusive", hold: 5 }); // hold 5: neither feeder body is inside a region at the restore
  const world = new CorridorWorld();
  world.restoreFlow(json, { tick: 1, start_lane_id: "feeder", end_lane_id: "out", active: initialRows({ vehicles: [["f1", "feeder", 24, 2], ["f2", "feeder", 17, 10], ["r1", "ramp", 20, 6]] }),
    pending: [] });
  assert.equal(world.checkpointExactFlow().active.length, 3, "the engine restores the state");
  const result = tier1(problem({ feeder: [leader, follower], ramp: [car("r1", "ramp", 20, 6)] }));
  assert.deepEqual(result.prefixClosed, ["f1"], "reported");
  assert.deepEqual(summary(result), ["f1:P", "f2:P", "r1:Y@27.685/f1,f2"], "the feeder goes first: f1 must not stop in front of the committed f2");
  // without the closure, the R2-best order would have the ramp first (earlier arrival of r1 over f1 at 2 m/s?) - check the brute force agrees with the closed answer
  assert.deepEqual(bruteForceTier1(problem({ feeder: [leader, follower], ramp: [car("r1", "ramp", 20, 6)] })).order, result.order);
  const ramp = tier1(problem({ feeder: [leader, follower], ramp: [car("r1", "ramp", 26, 9)] }));
  assert.equal(ramp.status, "none", "r1 committed too: two committed approaches, no tier-1 plan");
});

test("MZ-4: prefix closure on prefix-break (rev 4, 5.4, I1): b-lead stoppable, b-follow not; the order is b-lead, b-follow, c-ramp (c-ramp at sigma)", () => {
  // corpus family prefix-break: b-lead 25 m at 4 m/s (2.685 m before sigma, it can stop), b-follow 16 m at 10 m/s (4.37 m behind b-lead's rear, it cannot), c-ramp 18 m at 8 m/s
  const approaches = { feeder: [car("b-lead", "feeder", 25, 4), car("b-follow", "feeder", 16, 10)], ramp: [car("c-ramp", "ramp", 18, 8)] };
  const result = tier1(problem(approaches));
  assert.equal(result.status, "plan");
  assert.deepEqual(result.order, ["b-lead", "b-follow", "c-ramp"]);
  assert.deepEqual(summary(result), ["b-lead:P", "b-follow:P", "c-ramp:Y@27.685/b-follow,b-lead"]);
  assert.deepEqual(result.prefixClosed, ["b-lead"], "b-lead may not yield: it would strand the committed b-follow (the 4ca6a5c rear-end at step 13)");
  assert.deepEqual(result.diagnostics["arbitration.prefix"], { feeder: ["b-lead", "b-follow"] });
  assert.deepEqual(summary(bruteForceTier1(problem(approaches))), summary(result));
  // the same scene in every input order of the approaches gives the same plan
  assert.deepEqual(summary(tier1(problem({ ramp: approaches.ramp, feeder: approaches.feeder }))), summary(result));
});

test("MZ-4: the rev-4 closed prefix C_a (diagnostic arbitration.prefix) also runs to the last class-1 body; in tier 1 a stoppable class-1 body is not barred from yielding", () => {
  // feeder: f1 (stoppable, no commitment), f2 (class 1: an owner record or predicted take, stoppable); ramp: r1 committed (cannot stop) and ahead
  const approaches = { feeder: [car("f1", "feeder", 20, 4), car("f2", "feeder", 8, 4, { commitment: true })], ramp: [car("r1", "ramp", 26, 9)] };
  const result = tier1(problem(approaches));
  assert.deepEqual(result.diagnostics["arbitration.prefix"], { feeder: ["f1", "f2"], ramp: ["r1"] });
  assert.deepEqual(result.prefixClosed, [], "no stoppable body before a committed one");
  assert.equal(result.status, "plan");
  assert.deepEqual(summary(result), ["r1:P", "f1:Y@27.685/r1", "f2:P"], "resolved reading: the class-1 closure is the tier-2/3 domain; tier 1 lets f1 and its run yield");
  assert.deepEqual(summary(bruteForceTier1(problem(approaches))), summary(result));
});

test("MZ-4: the runtime hard limit (rev 4, H14): 10^4 candidates, counted before enumerating; above it merge_arbitration_unknown", () => {
  assert.equal(HARD_LIMIT, 10_000);
  assert.equal(tier3CandidateBound([2, 1]), 3 * 27, "3 orders x 3^3 actions");
  assert.equal(tier3CandidateBound([4, 4]), 70 * 3 ** 8);
  assert.equal(tier3CandidateBound([]), 1);
  // a synthetic component of 2 x 4 bodies: 459 270 candidates > 10^4: unknown before any evaluation
  const component = { feeder: ["a", "b", "c", "d"].map(id => ({ id, requestTick: 0 })), ramp: ["e", "f", "g", "h"].map(id => ({ id, requestTick: 0 })) };
  const unknown = tier3(component, { evaluate: () => { throw new Error("must not enumerate"); }, target: "out" });
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.code, "merge_arbitration_unknown");
  assert.equal(unknown.candidates, 70 * 3 ** 8);
  // 2 + 2 bodies: 6 x 81 = 486 candidates, enumerated
  const small = { feeder: component.feeder.slice(0, 2), ramp: component.ramp.slice(0, 2) };
  assert.equal(tier3(small, { evaluate: () => ({ maxClosing: 0, earliestImpact: Infinity }), target: "out" }).status, "plan");
  // tier 1 over its (polynomial) state budget carries the same code
  const many = Array.from({ length: 8 }, (_, index) => car(`f${index}`, "feeder", 25 - 6.5 * index, 5));
  assert.equal(tier1(problem({ feeder: many, ramp: many.map(body => ({ ...body, id: `r${body.id}`, approach: "ramp" })) }), { budget: 10 }).code, "merge_arbitration_unknown");
});

test("MZ-4: rev 4.1 (2.3): order edges of earlier rounds are lower bounds: only orders extending E_R; contradictory edges leave no tier-1 order", () => {
  const approaches = { feeder: [car("a1", "feeder", 18, 6)], ramp: [car("b1", "ramp", 15, 6)] };
  assert.deepEqual(summary(tier1(problem(approaches))), ["a1:P", "b1:Y@27.685/a1"], "unconstrained: a1 arrives first");
  const constrained = tier1(problem(approaches, { edges: [["b1", "a1"]] }));
  assert.deepEqual(summary(constrained), ["b1:P", "a1:Y@27.685/b1"], "the earlier round's edge b1 -> a1 is kept");
  assert.deepEqual(summary(bruteForceTier1(problem(approaches, { edges: [["b1", "a1"]] }))), summary(constrained));
  const ring = tier1(problem(approaches, { edges: [["b1", "a1"], ["a1", "b1"]] }));
  assert.equal(ring.status, "none");
  assert.equal(ring.reason, "order edges");
  // an edge against FIFO on one approach has no extension either; an edge naming a body not in the problem (cleared, gone) is dropped
  const fifo = { feeder: [car("a1", "feeder", 18, 6), car("a2", "feeder", 8, 6)], ramp: [car("b1", "ramp", 15, 6)] };
  assert.equal(tier1(problem(fifo, { edges: [["a2", "a1"]] })).reason, "order edges");
  assert.deepEqual(summary(tier1(problem(approaches, { edges: [["gone", "a1"]] }))), ["a1:P", "b1:Y@27.685/a1"]);
  assert.throws(() => tier1(problem(approaches, { edges: [["a1"]] })), /edge/);
});

test("MZ-4: rev 4.1 (2.3): the intra-region wait-for ring check reports merge_standoff with the cycle, and throws under JUNCTION_G27_INVARIANTS=throw", () => {
  const plan = [{ id: "a", target: "out", action: "Y", line: 27, predecessors: ["b"] }, { id: "b", target: "out", action: "Y", line: 27, predecessors: ["c"] },
    { id: "c", target: "out", action: "Y", line: 27, predecessors: ["a"] }, { id: "d", target: "out", action: "P", line: null, predecessors: [] }];
  const previous = process.env.JUNCTION_G27_INVARIANTS;
  try {
    delete process.env.JUNCTION_G27_INVARIANTS;
    assert.deepEqual(intraRegionRing(plan, "out"), { code: "merge_standoff", target: "out", cycle: ["a", "b", "c"] });
    assert.equal(intraRegionRing(plan.slice(3), "out"), null);
    assert.equal(intraRegionRing([plan[0], { ...plan[1], predecessors: [] }], "out"), null);
    process.env.JUNCTION_G27_INVARIANTS = "throw";
    assert.throws(() => intraRegionRing(plan, "out"), /merge_standoff.*cycle a, b, c/);
  } finally {
    if (previous === undefined) delete process.env.JUNCTION_G27_INVARIANTS; else process.env.JUNCTION_G27_INVARIANTS = previous;
  }
  // a tier-1 plan never has a ring (every edge points to an earlier position of pi); arbitrateRegion checks its committed sets
  const f = facts({ involved: ["a1", "b1", "a2"] });
  const result = arbitrateRegion(problem({ feeder: [car("a1", "feeder", 22, 8), car("a2", "feeder", 10, 8)], ramp: [car("b1", "ramp", 15, 8)] }), { facts: f, tick: 1 });
  assert.equal(result.standoff, null);
});

test("MZ-4: rev 4.1 (5.4, H17): tier 1 logs whether its order places a tail body (after the closed prefixes) before a closed-prefix body", () => {
  // closed prefix: f1 (class 1, stoppable); tail: r1. Free: f1 first (class 1), tail last. An earlier round's edge r1 -> f1 interleaves the tail
  const approaches = { feeder: [car("f1", "feeder", 12, 5, { commitment: true })], ramp: [car("r1", "ramp", 18, 5)] };
  const free = tier1(problem(approaches));
  assert.deepEqual(free.order, ["f1", "r1"]);
  assert.deepEqual(free.diagnostics["arbitration.tail"], { interleaved: [] });
  const edged = tier1(problem(approaches, { edges: [["r1", "f1"]] }));
  assert.deepEqual(edged.order, ["r1", "f1"]);
  assert.deepEqual(edged.diagnostics["arbitration.tail"], { interleaved: ["r1"] });
});

test("MZ-4: K8 obstruction: j placed immediately before i; j's followers do not inherit; mutual obstruction has no order", () => {
  // i3 shape: b-feeder (obstructor, resting in c-ramp's path), c-ramp (committed key: commitment), b2 behind b-feeder
  const approaches = {
    feeder: [car("b-feeder", "feeder", 29.99, 0, { requestTick: 5 }), car("b2", "feeder", 14, 8, { requestTick: 5 })],
    ramp: [car("c-ramp", "ramp", 18, 3, { commitment: true, obstructedBy: ["b-feeder"] })],
  };
  const result = tier1(problem(approaches));
  assert.deepEqual(result.order, ["b-feeder", "c-ramp", "b2"]);
  assert.deepEqual(summary(result), ["b-feeder:P", "c-ramp:Y@27.685/b-feeder", "b2:Y@27.685/c-ramp"]);
  assert.deepEqual(bruteForceTier1(problem(approaches)).order, result.order);
  approaches.feeder[0] = { ...approaches.feeder[0], obstructedBy: ["c-ramp"] };
  const mutual = tier1(problem(approaches));
  assert.equal(mutual.status, "none");
  assert.equal(mutual.reason, "mutual obstruction");
});

test("MZ-4: locks: a held line is clamped (never forward), a Y_B lock has no tier-1 plan and is relaxed for the step, a locked P is a commitment; one commit", () => {
  const approaches = { feeder: [car("a", "feeder", 18, 6)], ramp: [car("b", "ramp", 12, 6)] };
  const f = facts({ involved: ["a", "b"] });
  const held = commitLocks([], { tick: 3, plans: [{ id: "b", target: "out", action: "Y", line: 26, predecessors: ["a"] }], ...f });
  const clamped = arbitrateRegion(problem(approaches), { previousLocks: held, facts: f, tick: 4 });
  assert.deepEqual(summary(clamped), ["a:P", "b:Y@26/a"], "lambda_held = min(sigma, 26)");
  assert.equal(clamped.relaxed, false);
  assert.equal(clamped.locks.find(lock => lock.id === "b").since, 3, "equal plan: since kept");
  const braking = commitLocks([], { tick: 3, plans: [{ id: "b", target: "out", action: "Y_B", line: null, predecessors: ["a"] }], ...f });
  const relaxed = arbitrateRegion(problem(approaches), { previousLocks: braking, facts: f, tick: 4 });
  assert.equal(relaxed.relaxed, true, "Y_B admits no tier-1 action: the locks are relaxed and the search reruns");
  assert.deepEqual(summary(relaxed), ["a:P", "b:Y@27.685/a"]);
  const go = commitLocks([], { tick: 3, plans: [{ id: "b", target: "out", action: "P", line: null, predecessors: [] }], ...f });
  assert.deepEqual(arbitrateRegion(problem(approaches), { previousLocks: go, facts: f, tick: 4 }).order, ["b", "a"], "a locked P ranks in class 1");
});

test("MZ-4: over budget is 'unknown', never a guess (tier 1 and the brute force)", () => {
  const many = Array.from({ length: 8 }, (_, index) => car(`f${index}`, "feeder", 25 - 6.5 * index, 5));
  const ramp = list => list.map(body => ({ ...body, id: `r${body.id}`, approach: "ramp" }));
  assert.equal(tier1(problem({ feeder: many, ramp: ramp(many) }), { budget: 10 }).status, "unknown");
  assert.equal(tier1(problem({ feeder: many, ramp: ramp(many) })).status, "none", "within the default budget it is decided: both heads committed (2.685 m at 5 m/s)");
  assert.equal(bruteForceTier1(problem({ feeder: many.slice(0, 3), ramp: ramp(many.slice(0, 3)) }), { budget: 10 }).status, "unknown");
});

test("MZ-4: tier 3 enumerates {P, Y_B, B} over the committed component: least max closing speed, then latest impact, then R2 with ties to B (c-cd1 17 m: all B)", () => {
  const component = { feeder: [{ id: "b-feeder", requestTick: 0 }, { id: "b2", requestTick: 0 }], ramp: [{ id: "c-ramp", requestTick: 1 }] };
  // the c-cd1 17 m shape: any plan in which b-feeder or c-ramp proceeds touches; b2 B or held behind b-feeder is the same trajectory
  const evaluate = plan => {
    const go = new Set(plan.filter(row => row.action !== "B" && row.action !== "Y_B").map(row => row.id));
    return go.has("b-feeder") || go.has("c-ramp") ? { maxClosing: 3, earliestImpact: 12 } : { maxClosing: 0, earliestImpact: Infinity };
  };
  const result = tier3(component, { evaluate, target: "out" });
  assert.equal(result.status, "plan");
  assert.ok(result.plan.every(row => row.action === "B" || row.action === "Y_B"));
  assert.equal(result.plan.find(row => row.id === "c-ramp").action, "B", "the lower-ranked body's tie goes to B");
  assert.equal(result.maxClosing, 0);
  assert.equal(tier3(component, { evaluate, target: "out", budget: 5 }).status, "unknown");
  // a contact-free proceeding plan is preferred to any braking plan with the same closing speed only by impact time, then R2: here all touch-free plans are equal
  const free = tier3(component, { evaluate: () => ({ maxClosing: 0, earliestImpact: Infinity }), target: "out" });
  assert.deepEqual(free.order, ["b-feeder", "b2", "c-ramp"], "R2 order");
});

// --- the brute-force cross-check (5.4): random instances ---------------------------------------------------------------------------------------------------------------
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomProblem(random, index) {
  const lanes = ["feeder", "main", "ramp"].slice(0, 2 + Math.floor(random() * 2));
  const approaches = {};
  let id = 0;
  for (const lane of lanes) {
    const count = Math.floor(random() * 5); // 0..4 per approach
    let front = 26 + random() * 6; // some past sigma, some not
    approaches[lane] = [];
    for (let n = 0; n < count; n++) {
      const speed = random() < 0.2 ? 0 : random() * 10;
      approaches[lane].push(car(`v${index}-${id++}`, lane, front, speed, { requestTick: Math.floor(random() * 3), commitment: random() < 0.1,
        cleared: false, sigma: lane === "main" ? 27.685 : 27.685 + (random() < 0.3 ? 1.425 : 0) }));
      front -= CAR.length + 1.7 + random() * 12;
    }
  }
  // occasionally a K8 obstruction between two heads
  const heads = Object.values(approaches).filter(queue => queue.length).map(queue => queue[0]);
  if (heads.length >= 2 && random() < 0.15) heads[1].obstructedBy = [heads[0].id];
  // occasionally an order edge of an earlier round (rev 4.1) between two bodies of different approaches
  const all = Object.values(approaches).flat(), edges = [];
  if (all.length >= 2 && random() < 0.2) {
    const h = all[Math.floor(random() * all.length)], i = all[Math.floor(random() * all.length)];
    if (h.approach !== i.approach) edges.push([h.id, i.id]);
  }
  return problem(approaches, edges.length ? { edges } : {});
}

test("MZ-4: brute-force cross-check: on 3000 random instances (2-3 approaches, <= 4 bodies each) the DP's plan equals exhaustive enumeration of orders x actions", t => {
  const random = mulberry32(20261203);
  let plans = 0, none = 0, closed = 0;
  for (let index = 0; index < 3000; index++) {
    const instance = randomProblem(random, index);
    const dp = tier1(instance), brute = bruteForceTier1(instance);
    assert.notEqual(brute.status, "unknown");
    assert.equal(dp.status, brute.status, `instance ${index}: ${JSON.stringify(instance.approaches)}`);
    assert.deepEqual(summary(dp), summary(brute), `instance ${index}`);
    if (dp.status === "plan") plans++; else none++;
    if (dp.prefixClosed.length) closed++;
  }
  t.diagnostic(`random: ${plans} with a tier-1 plan, ${none} without, ${closed} with prefix-closed bodies; DP = brute force in all 3000`);
  assert.ok(plans > 1000 && none > 100 && closed > 10, `coverage ${plans}/${none}/${closed}`);
});

// --- the corpus core, offline: frozen snapshots of the plays, every region, DP against brute force -----------------------------------------------------------------------
function corpusProblems(row, state, routes, table, constants) {
  const json = corpusSceneJson(row);
  const problems = [];
  for (const zone of json.map.merge_zones) {
    const approaches = {};
    for (const lane of zone.approach_lane_ids) approaches[lane] = [];
    for (const id of state.order) {
      const route = routes.get(id), body = state.bodies.get(id);
      const part = route.parts.find(entry => zone.approach_lane_ids.includes(entry.segment.location.lane_id));
      if (!part) continue;
      const target = route.parts.find(entry => entry.segment.location.lane_id === zone.target_lane_id);
      if (!target) continue;
      const front = body.position + constants.length / 2, seamFront = target.offset;
      if (body.position - constants.length / 2 >= seamFront + constants.gap) continue; // cleared: not involved
      if (front < part.offset) continue; // not yet on this approach (the downstream region of the cross layout)
      const lane = part.segment.location.lane_id;
      approaches[lane].push({ id, approach: lane, type: "car", front, speed: body.speed, capability: constants.capability, cruise: 10, acceleration: constants.acceleration,
        sigma: part.offset + safeLineOf(table, zone.target_lane_id, lane, "car"), seamFront, requestTick: 1 });
    }
    for (const lane of Object.keys(approaches)) approaches[lane].sort((a, b) => b.front - a.front || (a.id < b.id ? -1 : 1));
    if (Object.values(approaches).filter(queue => queue.length).length < 2) continue;
    problems.push({ target: zone.target_lane_id, approaches, dt: DT, tolerance: TOL });
  }
  return problems;
}

test("MZ-4: corpus core offline: at every 5th step of the free and first passing plays, every region's DP plan equals the brute force (none over budget), A13 counts", t => {
  const constants = carConstants();
  let snapshots = 0, plans = 0, none = 0, unknown = 0, closed = 0, largestPrefix = 0, largestCount = 0;
  const shapeOf = () => ({ length_m: constants.length, width_m: CAR.width });
  for (const row of corpusScenes()) {
    const json = corpusSceneJson(row), table = compileSafeLines({ map: json.map, buildRoute: compileRoutes(json.map), shapeOf });
    const members = [];
    for (const member of oracleMembers(row, "A")) { members.push(member); if (members.length === 2) break; }
    for (const member of members) {
      let run;
      try { run = playTraced(row, member, { steps: Math.min(row.steps, 300) }); } catch { continue; }
      for (let s = 0; s < run.trace.length; s += 5) for (const instance of corpusProblems(row, run.trace[s], run.routes, table, constants)) {
        snapshots++;
        const dp = tier1(instance), brute = bruteForceTier1(instance, { budget: 200_000 });
        // A13 (rev 4): the closed-prefix sizes and the tier-2/3 candidate count of the region (an upper bound: the whole region as one component)
        const sizes = Object.values(dp.diagnostics["arbitration.prefix"]).map(prefix => prefix.length);
        largestPrefix = Math.max(largestPrefix, ...sizes);
        largestCount = Math.max(largestCount, tier3CandidateBound(sizes));
        if (brute.status === "unknown") { unknown++; continue; }
        assert.equal(dp.status, brute.status, `${row.id} ${member.label} s=${s}`);
        assert.deepEqual(summary(dp), summary(brute), `${row.id} ${member.label} s=${s}`);
        if (dp.status === "plan") plans++; else none++;
        if (dp.prefixClosed.length) closed++;
      }
    }
  }
  t.diagnostic(`corpus core: ${snapshots} region snapshots; DP = brute force: ${plans} plans, ${none} without a tier-1 plan; brute force over budget: ${unknown}; prefix-closed: ${closed}`);
  t.diagnostic(`A13: largest closed prefix ${largestPrefix} per approach, largest candidate count ${largestCount} (hard limit ${HARD_LIMIT})`);
  assert.ok(snapshots > 500);
  assert.equal(unknown, 0, "every snapshot decided by the brute force");
  assert.ok(largestCount <= HARD_LIMIT, "no corpus snapshot reaches merge_arbitration_unknown (A13)");
});
