// C-MZ1 MZ-2 / A14 (research/corridor-merge-containment.mjs; spec 4.2 "MZ-2 containment test", 11 A14; rev-4 points): the whole-horizon containment MEASUREMENT of the
// bracketed shadow (rev 4.1: per-step S-based bracket, both rest-snap branches) over the corpus core in two processing orders, every violation with its cause, the
// passed-leader case, the time-varying limiter fixtures (modelled, with negative controls) and the GS fixtures.
// REV 5: a record, not a gate. The bracket's numbers below are the measurement that retired it (spec 4.2, 19.6); the robust-envelope column stays the tier-1 containment
// check (0 violations), and A14 is now the lookahead-equality harness (corridor-merge-lookahead.test.mjs, measureLookaheadCorpus).
import assert from "node:assert/strict";
import test from "node:test";

import { corpusScenes } from "./corridor-merge-corpus.mjs";
import { GS_FIXTURES, LIMITER_FIXTURES, a14Plays, carConstants, measureCorpus, measureFixture, measureGsFixture, measureRun, playTraced, snapshotAt } from "./corridor-merge-containment.mjs";
import { shadowBracket, shadowRollout } from "./corridor-merge-envelopes.mjs";

const KNOWN_CAUSES = new Set(["external cap changed", "gauss-seidel (component row)", "gauss-seidel (outside row)", "control release", "bracket", "corner-clearance"]);
let core = null;
const coreMeasurement = () => core ??= measureCorpus({ tier: "core" });

test("A14 (rev 4.1, JS): corpus core, every play (free, first passing, stand-off) x 2 orders, every step: robust envelopes always hold; every violation has a cause", t => {
  const { results, causes } = coreMeasurement();
  const total = key => results.reduce((sum, row) => sum + key(row), 0);
  assert.equal(results.length, 846);
  assert.equal(total(row => row.robust.violations.length), 0, "the robust envelope [lo, hi] contains every realised front");
  // 49,024,523 robust checks (54,774,146 before F2 C-CD1). The checks per play grow with its traced length (K = min(300, steps left)); a play stops at its first
  // vehicle_contact (playTraced). C-CD1 (merge of 5d5c5c1) reports overlaps of bodies whose routes share a lane that the engine did not report before: each of the 274
  // plays that got shorter now ends at exactly the step of its first, formerly unreported, footprint overlap (none got longer). Traced steps 129,855 -> 105,897
  // (105,923 after F2 rounds 6-7, f4bcc3c: 28 plays change length by one or two steps), so fewer checks; the safety assertion above is unchanged and holds.
  // F2 #16 (merge of b798f64): 48,973,950 checks; the bend platoons run slower, and the free throughput/*/6+6@10 listed play now ends at its first contact at step 80
  // (b3|c2 at the uncontrolled seam) instead of 104 (b4|c3)
  assert.ok(total(row => row.robust.checks) > 48_900_000);
  for (const cause of Object.keys(causes)) assert.ok(KNOWN_CAUSES.has(cause), `cause ${cause}`);
  assert.equal(causes.unexplained, undefined, "no unexplained deviation: the shadow is the engine's law for the corpus feature set");
  // the measured table (deterministic): locked-input changes (excepted), the in-step component rows (must be 0 after MZ-6), and the corner clearance (F2 round 7 5a:
  // the engine's planar term, witnessed exactly; see corridor-merge-containment "corner-clearance"). Before F2: { cap 10276, GS 4050, bracket 12 }. The contact-truncated
  // plays (above) take cap to 5876 and GS to 3070; 5a changes the bend platoons' motion (GS 3070 -> 2342) and gives 13132 corner-clearance deviations (outside the 12
  // K10 windows the 1-D replay stays inside [lo^K, hi^K] at every one). The 12 bracket deviations are gone from the realised plays (K10, below: the finding stays in the
  // shadow law). 27 corner-clearance deviations are above hi^K (c-ramp, c-aq6b / r8-i1 reversed): b2 is held back behind b-feeder, so it is not yet c-ramp's leader at
  // the seam and c-ramp runs on (the chain from the witnessed root, not a K10 case: the 1-D replay stays inside the bracket there)
  // F2 #16 (merge of b798f64: a binding planar clearance is a stationary room, mirrored in the witnessed shadow replay): GS 2342 -> 1925, corner-clearance 13132 -> 15379
  assert.deepEqual(causes, { "external cap changed": 5876, "gauss-seidel (component row)": 1925, "corner-clearance": 15379 });
  // an external-cap change only in scenes whose own actions change a cap; a corner clearance only where a same-route platoon follows through a bend
  for (const row of results) for (const violation of row.violations) {
    if (violation.cause === "external cap changed") assert.match(row.id, /^(c-aq6|c-cd1|c-lv1|m3|probe5|c-or2)\//, row.id);
    if (violation.cause === "bracket") assert.match(row.id, /^many\/[a-z_]+\/6\+4@8$/, row.id);
    if (violation.cause === "corner-clearance") assert.match(row.id, /^(c-aq6b|c-aq7-regress|i3|many|prefix-break|r7-three|r8-i1|throughput)\//, row.id);
  }
  const byCause = {};
  for (const row of results) for (const violation of row.violations) {
    const entry = byCause[violation.cause] ??= { count: 0, max: 0 };
    entry.count++;
    if (violation.front !== null) entry.max = Math.max(entry.max, Math.min(violation.lo, violation.hi) - violation.front, violation.front - Math.max(violation.lo, violation.hi));
  }
  t.diagnostic(`A14 core: ${results.length} plays, ${total(row => row.checks)} shadow checks; ${JSON.stringify(byCause)}`);
  // measured: the in-step component rows (Gauss-Seidel) stay at or below 0.064 m over the whole horizon (rev 4 had 0.227 m: the bracket read outside rows at step end)
  assert.ok(byCause["gauss-seidel (component row)"].max < 0.065, `GS max ${byCause["gauss-seidel (component row)"].max}`);
  // measured: the corner clearance holds a follower back by at most 0.0598 m over the whole horizon (0.0597 m, r8-i1)
  // F2 #16: 0.0640 m since the planar room is stationary (was < 0.06, 0.0597 m)
  assert.ok(byCause["corner-clearance"].max < 0.065, `corner-clearance max ${byCause["corner-clearance"].max}`);
  assert.equal(byCause.bracket, undefined, "no realised bracket deviation since 5a (K10 below)");
});

test("A14 K10 finding (rev 4.1 literal rule): the bracket does not bound the shadow's own law (many 6+4@8, b5: hi^K ahead but slower); the corners proposal removes it", () => {
  const row = corpusScenes().find(scene => scene.id === "many/exclusive/6+4@8");
  const play = a14Plays(row).find(entry => entry.member.label.startsWith("b0>c0") && entry.orderName === "listed");
  const run = playTraced(row, play.member, { order: play.order });
  // Since F2 round 7 5a (merge of f4bcc3c) the REALISED play no longer shows it: the corner clearance holds the platoon back through the bend (witnesses on b1..b5,
  // c1..c3; b5 at steps 216-219), so b5's front at step 223, where both former violations fell (s 79 + k 144, s 122 + k 101: 0.0174 m above hi^K), is 0.409 m behind
  // its pre-5a place and the realised b5 never passes hi^K. The play's 536 deviations are all corner-clearance and below lo^K (at s = 79, b5 first at k = 32, root c2
  // behind c1 at s + 3). The label did not hide the finding: it is a property of the shadow law, so it is checked on the law itself. The 1-D replay from s (the
  // shadow's own law with the outside bodies on their realised motion, no witness: exactly what "bracket" attributed before) still leaves hi^K at the same (s, b5, k),
  // by the same 0.0174 m, and nowhere else in the play.
  const realised = measureRun(run, play.member).violations;
  // F2 #16: 536 -> 629 (the platoon is held back further; still all corner-clearance, below lo^K)
  assert.equal(realised.length, 629);
  assert.ok(realised.every(violation => violation.cause === "corner-clearance" && violation.side === "below lo"));
  const last = run.trace.length - 1, out = [];
  for (let s = 0; s < last; s++) {
    const K = Math.min(300, last - s), snapshot = snapshotAt(run, play.member, s);
    if (!snapshot.bodies.length) continue;
    const { lo, hi } = shadowBracket(snapshot, { K });
    const outsideTrajectories = new Map(snapshot.outside.map(body => [body.id, Array.from({ length: K + 1 }, (_, j) => run.trace[s + j]?.bodies.get(body.id) ?? null)]));
    const replay = shadowRollout(snapshot, { K, outsideTrajectories });
    for (const body of snapshot.bodies) for (let k = 1; k <= K; k++) {
      const [x, l, h] = [replay, lo, hi].map(rollout => rollout.position.get(body.id)[k]);
      if ([x, l, h].some(Number.isNaN)) continue;
      if (x > Math.max(l, h) + 1e-6 || x < Math.min(l, h) - 1e-6) { out.push({ s, id: body.id, k, above: x - Math.max(l, h), snapshot, K }); break; }
    }
  }
  assert.deepEqual(out.map(entry => [entry.s, entry.id, entry.k]), [[79, "b5", 144], [122, "b5", 101]]);
  for (const entry of out) assert.ok(entry.above > 0 && entry.above < 0.018, `${entry.s}: ${entry.above}`);
  // the mechanism: at the first step the 1-D replay of b5 passes hi^K, hi^K is AHEAD of it but SLOWER (held close behind its leader): the next speed is non-increasing in
  // the own position, so the per-component order of (position, speed) is not preserved by the law
  const { snapshot, K } = out[0];
  const { hi } = shadowBracket(snapshot, { K });
  const replay = shadowRollout(snapshot, { K, outsideTrajectories: new Map(snapshot.outside.map(body => [body.id, Array.from({ length: K + 1 }, (_, j) => run.trace[79 + j]?.bodies.get(body.id) ?? null)])) });
  const first = Array.from({ length: K + 1 }, (_, k) => k).find(k => replay.position.get("b5")[k] > hi.position.get("b5")[k] + 1e-6);
  assert.ok(first <= K);
  assert.ok(hi.position.get("b5")[first - 1] >= replay.position.get("b5")[first - 1] && hi.speed.get("b5")[first - 1] < replay.speed.get("b5")[first - 1],
    "hi^K ahead but slower one step before");
  // the proposal (corners: the speed bound over the state box) contains the law's replay; it is not the default because the Lemma L property test fails with it (low-speed
  // headway / opening: the law is not monotone in the own speed either). Reported for design (K10)
  for (const entry of out) {
    const corners = shadowBracket(entry.snapshot, { K: entry.K, corners: true });
    const law = shadowRollout(entry.snapshot, { K: entry.K, outsideTrajectories: new Map(entry.snapshot.outside.map(body => [body.id,
      Array.from({ length: entry.K + 1 }, (_, j) => run.trace[entry.s + j]?.bodies.get(body.id) ?? null)])) });
    for (const body of entry.snapshot.bodies) for (let k = 1; k <= entry.K; k++) {
      const [x, l, h] = [law, corners.lo, corners.hi].map(rollout => rollout.position.get(body.id)[k]);
      if (![x, l, h].some(Number.isNaN)) assert.ok(x <= Math.max(l, h) + 1e-6 && x >= Math.min(l, h) - 1e-6, `corners: ${entry.s} ${body.id} k=${k}`);
    }
  }
});

test("A14: the passed-leader case (rev-4 point): one shadow with the passed leader at robust lo is exceeded; the bracket contains the follower", () => {
  const results = coreMeasurement().results.filter(row => /^(throughput|many)\//.test(row.id));
  const chained = results.reduce((sum, row) => sum + row.passed.chained, 0), exceeded = results.reduce((sum, row) => sum + row.passed.loOnlyExceeded, 0);
  // 27,666 (30,723 before F2 C-CD1): the (s, body) count grows with the traced length of the throughput and many plays, which now stop at their first contact (C-CD1
  // reports the shared-route overlaps; 27,645 after 5d5c5c1, then F2 rounds 6-7 change some play lengths by a step); the follower still exceeds the single lo shadow
  // F2 #16: 27,666 -> 27,198 (the free throughput listed play is shorter, see above)
  assert.equal(chained, 27_198);
  assert.ok(exceeded / chained > 0.99, "the follower runs faster than a shadow in which the passed leader brakes (leaderBrakingSpeed assumes braking; the leader keeps going)");
  const bracketViolations = results.flatMap(row => row.violations.filter(violation => violation.cause === "bracket"));
  assert.equal(bracketViolations.length, 0, "the bracket holds on the realised plays; the K10 cases (above) are in the shadow law's own replay");
});

test("GS fixtures (rev 4.1, 12.6): gs-static-row in both orders: order-dependent frames and in-step component rows under their own cause until MZ-6", t => {
  assert.deepEqual(Object.keys(GS_FIXTURES), ["gs-static-row"], "gs-lane-change, gs-waiting-area, gs-cut-in: not built in MZ-2 (see GS_FIXTURES)");
  const fixture = measureGsFixture("gs-static-row");
  t.diagnostic(JSON.stringify(fixture));
  assert.deepEqual(fixture.orders.map(order => order.orderName), ["listed", "reversed"]);
  for (const order of fixture.orders) {
    assert.equal(order.robust, 0);
    assert.deepEqual(Object.keys(order.causes).sort(), ["corner-clearance", "gauss-seidel (component row)"],
      "no bracket violation: only the in-step component rows (component Jacobi, MZ-6) and the witnessed corner clearance (F2 round 7 5a)");
  }
  // [202, 196] before F2: C-CD1 ends both plays at their first reported contact (listed 287 -> 108 steps, reversed 125 -> 66), [198, 173]; 5a then holds the platoon
  // back through the bend (listed ends at 104), [144, 175] with [110, 27] corner-clearance
  // F2 #16 (merge of b798f64): [139, 31] with [92, 172] corner-clearance; listed now ends at its first contact at step 80 (b3|c2), checks 40677 -> 25549
  assert.deepEqual(fixture.orders.map(order => order.causes["gauss-seidel (component row)"]), [139, 31]);
  assert.deepEqual(fixture.orders.map(order => order.causes["corner-clearance"]), [92, 172]);
  // the MZ-6 pass condition (identical frames in both orders) is NOT met yet: the engine is Gauss-Seidel. The frames are compared over the common prefix of the two
  // plays (67 frames since C-CD1; 126 before). Over the same 67 frames the pre-F2 plays give exactly 56 differing frames and max 0.870 m (2.139 m only at frames 100-125,
  // which the reversed play no longer reaches), so 115 -> 56 and 2.139 -> 0.870 is the truncation alone; 5a moves the max to 0.837 m. The assertion's purpose is that
  // the orders genuinely differ, not by rounding: every differing frame differs by at least 0.105 m (pre-F2, after C-CD1 and now), and the largest by more than 0.5 m
  // (pre-F2 data: 0.40 m by frame 40, 0.81 m by frame 60; first difference at frame 11)
  assert.equal(fixture.differing, 56);
  assert.ok(fixture.minDiff > 0.1, `min ${fixture.minDiff}`);
  assert.ok(fixture.maxDiff > 0.5, `max ${fixture.maxDiff}`);
});

test("A14: time-varying limiters in the shadow (rev 4.1): the signal plan stepped, sight at the predicted pose, the walker gate bracketed: 0 violations; left out, each fails", t => {
  for (const name of Object.keys(LIMITER_FIXTURES)) {
    const modelled = measureFixture(name), control = measureFixture(name, { modelled: false });
    t.diagnostic(`${name}: modelled ${modelled.checks} checks ${modelled.violations.length} violations; left out ${control.checks} checks ${control.violations.length} violations`);
    assert.ok(modelled.checks > 1000, `${name}: ${modelled.checks} checks`);
    assert.deepEqual(modelled.violations, [], `${name}: the realised car lies in [lo^K, hi^K] at every step and horizon`);
    // the negative control: without the limiter the shadow runs ahead of the car (the limiter only slows it), so the car falls below lo^K
    assert.ok(control.violations.length > 0, `${name}: the control must fail`);
    assert.ok(control.violations.every(violation => violation.side === "below lo" && violation.error < 0), `${name}: the limiter only slows the car`);
  }
});

test("A14 corner-clearance witness (F2 round 7 5a): exact; the one-step replay reproduces the engine only with the witnessed bound, never without it or with it moved 1 mm", () => {
  // the throughput platoon through the bend (the family with most corner-clearance causes); every body in the component, one step from each realised step start
  const row = corpusScenes().find(scene => scene.id === "throughput/exclusive/6+6@10");
  const play = a14Plays(row).find(entry => entry.member.label === "free" && entry.orderName === "listed");
  const run = playTraced(row, play.member, { order: play.order });
  const { gap } = carConstants();
  let witnesses = 0, binding = 0;
  for (let t = 0; t + 1 < run.trace.length; t++) {
    const corner = run.trace[t].corner;
    if (!corner.size) continue;
    const one = snapshotAt(run, play.member, t, undefined, { component: new Set(run.trace[t].order) });
    const replay = cornerWitness => shadowRollout(one, { K: 1, order: run.trace[t].order, cornerWitness });
    const exact = new Map([...corner].map(([id, witness]) => [id, [witness]]));
    const withWitness = replay(exact), without = replay(null);
    for (const body of one.bodies) {
      const realised = run.trace[t + 1].bodies.get(body.id);
      if (!realised) continue;
      assert.ok(Math.abs(withWitness.position.get(body.id)[1] - realised.position) <= 1e-6, `step ${t}: ${body.id} reproduced with the witnesses`);
    }
    for (const [id, witness] of corner) {
      witnesses++;
      // the witness is the 5a branch: the planar clearance below the 1-D raw distance, the spacing taken = min(1-D spacing, planar - gap)
      assert.ok(witness.planar < witness.raw, `${id} at ${t}`);
      assert.equal(witness.bound, Math.min(witness.spacing, Math.max(0, witness.planar - gap)));
      const realised = run.trace[t + 1].bodies.get(id);
      if (!realised) continue;
      const oneD = without.position.get(id)[1];
      assert.ok(realised.position <= oneD + 1e-6, `${id} at ${t}: the planar term only holds the follower back`);
      if (Math.abs(oneD - realised.position) <= 1e-6) continue;
      binding++; // the 1-D law misses the step: the witness is what the engine used, to the last digit
      const moved = new Map(exact);
      moved.set(id, [{ ...witness, bound: witness.bound + 1e-3, planar: witness.planar + 1e-3 }]);
      assert.ok(Math.abs(replay(moved).position.get(id)[1] - realised.position) > 1e-6, `${id} at ${t}: a witness moved by 1 mm must not reproduce the step`);
    }
  }
  assert.ok(witnesses > 0 && binding > 0, `${witnesses} witnesses, ${binding} binding`);
});
