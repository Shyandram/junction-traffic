// C-MZ1 MZ-2 envelopes (research/corridor-merge-envelopes.mjs; spec sections 3, 4.1, 4.2): robust envelopes, the bracketed shadow rollout, mu, leader monotonicity.
import assert from "node:assert/strict";
import test from "node:test";

import { compileRoutes } from "./route-geometry.mjs";
import { corridorVehicleProfile } from "./corridor-world.mjs";
import { corpusScenes } from "./corridor-merge-corpus.mjs";
import { oracleMembers } from "./corridor-merge-oracle.mjs";
import { carConstants, playTraced } from "./corridor-merge-containment.mjs";
import { brakingStep, freeStep, lawStep, leaderMonotonicity, marginBoxes, robustEnvelope, separationMargin, shadowBracket, shadowRollout } from "./corridor-merge-envelopes.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const DT = 0.1;
const CAR = corridorVehicleProfile("car");
const near = (actual, expected, message, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} vs ${expected}`);

test("MZ-2: robust lo is capability braking (semi-implicit), hi the free rollout with the known cap at k = 0 only", () => {
  const envelope = robustEnvelope({ front: 10, speed: 10, capability: 4, acceleration: 2, cruise: 12, cap: 5, K: 4, dt: DT });
  assert.deepEqual(envelope.loSpeed.map(v => Number(v.toFixed(12))), [10, 9.6, 9.2, 8.8, 8.4]);
  near(envelope.lo[1], 10 + 0.96, "lo_1");
  // k = 0: min(free 10.2, max(10 - 0.4, 5)) = 9.6; afterwards free again: 9.8, 10.0, 10.2
  assert.deepEqual(envelope.hiSpeed.map(v => Number(v.toFixed(12))), [10, 9.6, 9.8, 10, 10.2]);
  near(envelope.hi[4], 10 + (9.6 + 9.8 + 10 + 10.2) * DT, "hi_4");
  for (let k = 0; k <= 4; k++) assert.ok(envelope.lo[k] <= envelope.hi[k]);
  assert.ok(Object.isFrozen(envelope) && Object.isFrozen(envelope.lo));
});

test("MZ-2: robust envelope under an action: Y(line) bounds hi at the line; Y_B and B have hi = lo; braking <= 0 coasts (spec 3 guard)", () => {
  const yielding = robustEnvelope({ front: 10, speed: 10, capability: 4, acceleration: 2, cruise: 10, action: { kind: "Y", line: 15 }, K: 20, dt: DT });
  assert.ok(yielding.hi.every((front, k) => front <= Math.max(15, yielding.lo[k]) + 1e-12));
  assert.equal(yielding.hi.at(-1), Math.max(15, yielding.lo.at(-1)));
  for (const kind of ["Y_B", "B"]) {
    const braking = robustEnvelope({ front: 10, speed: 10, capability: 4, acceleration: 2, cruise: 10, action: { kind }, K: 30, dt: DT });
    assert.deepEqual(braking.hi, braking.lo);
    assert.equal(braking.loSpeed.at(-1), 0, "stopped after 2.5 s");
  }
  for (const capability of [0, -1]) {
    const coasting = robustEnvelope({ front: 0, speed: 5, capability, acceleration: 0, cruise: 10, K: 10, dt: DT });
    assert.ok(coasting.loSpeed.every(v => v === 5), `capability ${capability}: no braking`);
    near(coasting.lo[10], 5, "coasts 5 m in 1 s");
  }
  assert.equal(brakingStep(12, 4, 10, DT), 10, "above cruise the solver's floor is min(cruise, v - b dt)");
  assert.equal(freeStep(12, 2, 10, DT), 12, "hi never assumes a slow-down above cruise");
  assert.throws(() => robustEnvelope({ front: 0, speed: 1, capability: 4, acceleration: 1, cruise: 1, K: -1, dt: DT }), /horizon/);
  assert.throws(() => robustEnvelope({ front: 0, speed: 1, capability: 4, acceleration: 1, cruise: 1, K: 1, dt: 0 }), /dt/);
  assert.throws(() => robustEnvelope({ front: 0, speed: 1, capability: 4, acceleration: 1, cruise: 1, action: { kind: "GO" }, K: 1, dt: DT }), /action/);
});

test("MZ-2: mu (H13, rev 4) is 1e-6 m on different lanes and 0 on the same lane", () => {
  assert.equal(separationMargin(false), 1e-6);
  assert.equal(separationMargin(true), 0);
  assert.throws(() => separationMargin(), /sameLane/);
});

test("MZ-2: mu boxes (rev 4.1, 4.3): inflated by 1e-6 m on all four sides for different-lane pairs, unchanged on the same lane", () => {
  const a = footprint({ position_m: [0, 0], yaw_rad: 0, length_m: 4, width_m: 2 });
  const beside = footprint({ position_m: [0, 2 + 1.5e-6], yaw_rad: 0, length_m: 4, width_m: 2 }); // 1.5e-6 m apart laterally
  const behind = footprint({ position_m: [-4 - 1.5e-6, 0], yaw_rad: 0, length_m: 4, width_m: 2 }); // 1.5e-6 m apart longitudinally
  assert.equal(footprintsOverlap(a, beside), false);
  assert.equal(footprintsOverlap(a, behind), false);
  const [ma] = marginBoxes([a], false), [mb] = marginBoxes([beside], false), [mc] = marginBoxes([behind], false);
  assert.equal(footprintsOverlap(ma, mb), true, "the lateral side is inflated (rev 4.1: lengthening alone missed it)");
  assert.equal(footprintsOverlap(ma, mc), true, "and the longitudinal one");
  assert.equal(ma.halfWidth, 1 + 1e-6);
  assert.equal(ma.halfLength, 2 + 1e-6);
  assert.equal(marginBoxes([a], true)[0], a, "same lane: mu = 0");
});

// a straight two-lane road (a, b) and a body on it
function road() {
  const map = { lanes: [{ id: "a", centerline_m: [[0, 0, 0], [100, 0, 0]], successors: ["b"] }, { id: "b", centerline_m: [[100, 0, 0], [300, 0, 0]], successors: [] }], movements: [] };
  return compileRoutes(map)(["a", "b"]);
}
const constants = () => carConstants();
const body = (id, route, position, speed, extra = {}) => ({ id, route, position, speed, ...constants(), cruise: 10, cap: Infinity, ...extra });

test("MZ-2: shadow of a lone free body is the free rollout to cruise; a body at a line cap stops at the line; Y_B (cap 0) stops at capability", () => {
  const route = road();
  const free = shadowRollout({ dt: DT, headway: 1, bodies: [body("i", route, 10, 6)] }, { K: 40 });
  const a = constants().acceleration;
  near(free.speed.get("i")[1], Math.min(10, 6 + a * DT), "first step");
  near(free.speed.get("i")[40], 10, "cruise");
  const gone = shadowRollout({ dt: DT, headway: 1, bodies: [body("i", route, 10, 8, { control: { kind: "line", line: 40, seam: 100, predecessors: [{ id: "j", seam: 100, gap: 1.7 }] } })],
    outside: [] }, { K: 200 });
  assert.equal(gone.releasedAt.get("i"), 0, "the predecessor is absent (despawned): released at once");
  assert.deepEqual(gone.position.get("i"), shadowRollout({ dt: DT, headway: 1, bodies: [body("i", route, 10, 8)] }, { K: 200 }).position.get("i"), "and then free");
  const held = shadowRollout({ dt: DT, headway: 1, bodies: [body("i", route, 10, 8, { control: { kind: "line", line: 40, seam: 100, predecessors: [{ id: "j", seam: 100, gap: 1.7 }] } }),
    body("j", route, 5, 0, { cap: 0 })] }, { K: 200 });
  near(held.position.get("i").at(-1) + CAR.length / 2, 40, "held at the line while j has not cleared", 0.05);
  assert.equal(held.releasedAt.get("i"), null);
  const yb = shadowRollout({ dt: DT, headway: 1, bodies: [body("i", route, 10, 8, { control: { kind: "brake", seam: 100, predecessors: [{ id: "j", seam: 100, gap: 1.7 }], forever: true } })] }, { K: 30 });
  const lo = robustEnvelope({ front: 10 + CAR.length / 2, speed: 8, capability: constants().capability, acceleration: a, cruise: 10, action: { kind: "Y_B" }, K: 30, dt: DT });
  yb.position.get("i").forEach((position, k) => near(position + CAR.length / 2, lo.lo[k], `Y_B is the robust lo at k=${k}`));
});

test("MZ-2: the bracket: an outside leader at robust lo (brakes) and hi (free); lo^K <= hi^K for its follower; lo^K = hi^K without an outside leader", () => {
  const route = road();
  const snapshot = { dt: DT, headway: 1, bodies: [body("f", route, 20, 8)], outside: [body("l", route, 35, 8)] };
  const { lo, hi } = shadowBracket(snapshot, { K: 80 });
  assert.deepEqual(lo.bracketed, ["f"]);
  assert.deepEqual(hi.bracketed, ["f"]);
  for (let k = 0; k <= 80; k++) assert.ok(lo.position.get("f")[k] <= hi.position.get("f")[k] + 1e-12, `k=${k}`);
  assert.ok(lo.position.get("f")[80] < hi.position.get("f")[80] - 1, "the bracket is wide");
  const inside = shadowBracket({ dt: DT, headway: 1, bodies: [body("f", route, 20, 8), body("l", route, 35, 8)], outside: [] }, { K: 80 });
  assert.deepEqual(inside.lo.bracketed, []);
  assert.deepEqual(inside.lo.position, inside.hi.position, "the whole chain inside: one trajectory");
  assert.deepEqual([...inside.lo.leaderOf.get("f")].slice(0, 3), ["l", "l", "l"]);
});

test("MZ-2: rev 4.1 rule 2 (corrected): S_k(i) keeps every body that can be nearest ahead; it drops b only behind some b' certainly ahead of i and certainly behind b", () => {
  const route = road(), half = CAR.length / 2;
  // i's front at 100; d's rear in [110, 112], c's rear in [130, 132] (given brackets of the outside bodies)
  const interval = (rearLo, rearHi, speed) => ({ lo: [{ position: rearLo + half, speed }, null], hi: [{ position: rearHi + half, speed }, null] });
  const snapshot = { dt: DT, headway: 1, bodies: [body("i", route, 100 - half, 8)], outside: [body("d", route, 110 + half, 0), body("c", route, 130 + half, 0)] };
  const bracket = shadowBracket(snapshot, { K: 1, outsideTrajectories: new Map([["d", interval(110, 112, 0)], ["c", interval(130, 132, 0)]]) });
  assert.deepEqual(bracket.possibleLeaders.get("i")[0], ["d"], "c is certainly beyond d, which is certainly ahead of i; d is the leader (the spec's wording dropped it)");
  // the swap case: d's rear in [110, 114], c's rear in [112, 116]: their order is not fixed, both stay
  const swap = shadowBracket(snapshot, { K: 1, outsideTrajectories: new Map([["d", interval(110, 114, 0)], ["c", interval(112, 116, 0)]]) });
  assert.deepEqual(swap.possibleLeaders.get("i")[0], ["c", "d"]);
  // a body only possibly ahead (its interval straddles i's front) stays too; one certainly behind i is not a candidate
  const straddle = shadowBracket(snapshot, { K: 1, outsideTrajectories: new Map([["d", interval(90, 101, 0)], ["c", interval(130, 132, 0)]]) });
  assert.deepEqual(straddle.possibleLeaders.get("i")[0], ["c", "d"]);
  const behind = shadowBracket(snapshot, { K: 1, outsideTrajectories: new Map([["d", interval(80, 85, 0)], ["c", interval(130, 132, 0)]]) });
  assert.deepEqual(behind.possibleLeaders.get("i")[0], ["c"]);
  // lo^K follows the most restrictive candidate at its lo, hi^K the least restrictive at its hi
  const i = snapshot.bodies[0], state = { position: i.position, speed: i.speed };
  const rowsAt = (b, position, speed) => {
    // b's row on the road's second lane (route offset 100): from its rear to its front, local to the segment
    const part = route.parts[1];
    return [{ id: b.id, segment: part.segment, from: position - half - part.offset, until: position + half - part.offset, speed_mps: speed, braking_mps2: b.braking }];
  };
  const viaD = lawStep(i, state, rowsAt(snapshot.outside[0], 110 + half, 0), { dt: DT, k: 0, headway: 1 });
  assert.equal(bracket.lo.position.get("i")[1], viaD.position);
});

test("MZ-2: rev 4.1 rule 1: a leader whose lo speed is exactly 0 (and hi speed positive) is evaluated in both rest-snap branches; lo^K takes the lower, hi^K the higher", () => {
  const route = road(), half = CAR.length / 2, gap = constants().gap;
  // the follower 0.02 m behind the standstill gap of a leader at rest (outside: robust lo stays at rest, robust hi starts moving)
  const leader = body("l", route, 50, 0), follower = body("f", route, 50 - CAR.length - gap - 0.02, 0.05);
  const bracket = shadowBracket({ dt: DT, headway: 1, bodies: [follower], outside: [leader] }, { K: 1, outsideTrajectories: new Map([["l", {
    lo: [{ position: 50, speed: 0 }, null], hi: [{ position: 50, speed: 0.05 }, null] }]]) });
  const rows = (speed, position = 50) => {
    const part = route.parts[0];
    return [{ id: "l", segment: part.segment, from: position - half - part.offset, until: position + half - part.offset, speed_mps: speed, braking_mps2: leader.braking }];
  };
  const state = { position: follower.position, speed: follower.speed };
  const snap = lawStep(follower, state, rows(0), { dt: DT, k: 0, headway: 1 }), creep = lawStep(follower, state, rows(Number.MIN_VALUE), { dt: DT, k: 0, headway: 1 });
  assert.ok(snap.position > creep.position, `the rest snap rolls the room (${snap.speed} m/s), a creeping leader holds the follower (${creep.speed} m/s)`);
  assert.equal(bracket.lo.position.get("f")[1], creep.position, "lo^K: the no-snap branch");
  assert.ok(bracket.hi.position.get("f")[1] >= snap.position, "hi^K: at least the snap branch");
});

test("MZ-2: the shadow is a pure function of the frozen snapshot: input order, repeated calls and frozen inputs", () => {
  const route = road();
  const bodies = Object.freeze([body("c", route, 5, 9), body("a", route, 30, 4), body("b", route, 18, 7)].map(Object.freeze));
  const base = shadowRollout({ dt: DT, headway: 1, bodies }, { K: 60 });
  assert.deepEqual(shadowRollout({ dt: DT, headway: 1, bodies: [...bodies].reverse() }, { K: 60 }), base);
  assert.deepEqual(shadowRollout({ dt: DT, headway: 1, bodies }, { K: 60 }), base);
  assert.throws(() => shadowRollout({ dt: DT, headway: 1, bodies: [bodies[0], bodies[0]] }, { K: 1 }), /duplicate/);
  assert.throws(() => shadowRollout({ dt: DT, headway: 1, bodies: [{ ...bodies[0], speed: Number.NaN }] }, { K: 1 }), /speed/);
  assert.throws(() => shadowRollout({ dt: DT, headway: 1, bodies }, { K: 1, bracket: "mid" }), /bracket/);
});

// K9 (spec 17): the shadow must track the solver exactly. With the world's own processing order (Gauss-Seidel) and the realised state, ONE shadow step reproduces every
// realised step of the plant exactly, for every body, in every scene of these families and both orders.
// Since F2 round 7 5a (e39e452, corner car-following) the engine takes a planar clearance the shadow does not compute: it is given the engine's own witness for the
// step, as the containment measurement is (corridor-merge-containment.mjs). The test was not updated with that rule and failed from then on.
test("MZ-2: K9 fidelity: one Gauss-Seidel shadow step from the realised state reproduces the engine's step exactly (corpus plays, both orders)", () => {
  const scenes = corpusScenes().filter(row => ["af3", "probe5", "many", "c-on2", "r7-three"].includes(row.family));
  const k = constants();
  let steps = 0, witnessed = 0;
  for (const row of scenes) {
    const members = [];
    for (const member of oracleMembers(row, "A")) { members.push(member); if (members.length === 2) break; } // the generator is huge for "many": never spread it
    for (const member of members) for (const order of [row.vehicles.map((_, index) => index), row.vehicles.map((_, index) => row.vehicles.length - 1 - index)]) {
      const run = playTraced(row, member, { order, steps: Math.min(row.steps, 160) });
      for (let t = 0; t + 1 < run.trace.length; t++) {
        const now = run.trace[t], then = run.trace[t + 1];
        const caps = id => Math.min(now.sceneCaps.get(id) ?? Infinity, now.controlCaps.get(id) ?? Infinity);
        const bodies = now.order.map(id => ({ id, route: run.routes.get(id), ...now.bodies.get(id), ...k, cruise: 10, cap: caps(id) }));
        const cornerWitness = new Map([...(now.corner ?? [])].map(([id, witness]) => [id, [witness]]));
        witnessed += cornerWitness.size;
        const step = shadowRollout({ dt: DT, headway: 1, bodies }, { K: 1, order: now.order, cornerWitness });
        for (const id of now.order) {
          const realised = then.bodies.get(id), predicted = step.position.get(id)[1];
          if (!realised) assert.ok(Number.isNaN(predicted), `${row.id} t=${t} ${id} despawned`);
          else {
            assert.equal(predicted, realised.position, `${row.id} ${member.label} t=${t} ${id} position`);
            assert.equal(step.speed.get(id)[1], realised.speed, `${row.id} t=${t} ${id} speed`);
          }
          steps++;
        }
      }
    }
  }
  assert.ok(steps > 10000, `${steps} body-steps`);
  assert.ok(witnessed < steps / 10, `${witnessed} of ${steps} body-steps took the engine's witness`); // the law itself stays under test
});

test("MZ-2: leader monotonicity of the solver (rev-4 point), measured: monotone in spacing; in leader speed except behind a leader at EXACT rest (the rest snap); a static (in-step) row is not conservative against the moving row", () => {
  const k = constants();
  const result = leaderMonotonicity({ speeds: [0, 0.05, 0.1, 0.3, 0.5, 1, 2, 4, 6, 8, 10], spacings: [0, 0.001, 0.01, 0.03, 0.05, 0.08, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 40],
    leaderSpeeds: [0, 1e-6, 1e-3, 0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10], capability: k.capability, preferredBraking: k.preferredBraking, acceleration: k.acceleration, cruise: 10 });
  assert.ok(result.checked > 10000);
  const kinds = new Set(result.violations.map(violation => violation.kind));
  const speed = result.violations.filter(violation => violation.kind === "leader speed");
  const wall = result.violations.filter(violation => violation.kind === "moving vs static row");
  assert.deepEqual([...kinds].sort(), ["leader speed", "moving vs static row"]);
  // (1) leader speed: only when the slower leader is at exact rest: the follower rolls the room at REST_SNAP_MPS (1b-M) while a barely moving leader holds it to the
  //     smaller leader-braking speed; small rooms (<= 0.08 m) and low follower speeds only; at most 0.09 m/s
  assert.equal(speed.length, 120);
  for (const violation of speed) {
    assert.equal(violation.slower, 0, JSON.stringify(violation));
    assert.ok(violation.followerSlow <= 0.1 + 1e-12 && violation.spacing <= 0.08 && violation.speed <= 0.3, JSON.stringify(violation));
  }
  // (2) a static row (the world's in-step row has no speed) can give a FASTER follower than the same leader as a moving row: the moving row adds the time headway, the wall
  //     only the stationary stop. So the Gauss-Seidel in-step row is not uniformly conservative (A14 records "above hi" Gauss-Seidel violations); up to 0.64 m/s here
  assert.equal(wall.length, 373);
  assert.ok(Math.max(...wall.map(violation => violation.followerSlow - violation.followerFast)) <= 0.64 + 1e-9);
  assert.ok(!kinds.has("spacing"), "monotone in the spacing");
});
