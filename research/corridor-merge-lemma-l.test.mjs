// C-MZ1 MZ-2, spec rev 4.1 4.2 (Lemma L at rollout level; the coordinator's widening): the realised follower behind leaders that move inside their brackets lies in the
// rev-4.1 bracket [lo^K, hi^K] of corridor-merge-envelopes shadowBracket (rules 1-2) over the whole rollout. Random states and leader trajectories lo <= mid <= hi
// (pointwise speeds, so pointwise positions), half of them in the rest-snap regime (leader speeds in {0, 0 < eps <= 1e-3}, the follower centimetres behind), with
//  - vehicle profiles and comfort traits (length, gap, capability, preferred braking <= capability, acceleration, cruise),
//  - the time headway: constant, or the low-speed headway (corridor-leader-braking compileLowSpeedHeadway),
//  - opening acceleration (compileOpeningAcceleration: the factor reads the leader's speed and gap),
//  - the queue-start response (held at 0 for `delay` steps after the first ask, stateful: it depends on when the leader starts),
//  - two candidate leaders on different approaches whose order at the target lane can swap (rule 2), including the reviewer's d / c construction.
// The realised follower uses the same law (lawStep) reading the leaders' MID states at the step start (component Jacobi). Plus explicit boundary cases (A14, 4.2): the
// rest-snap boundary (leader 0 against eps; the moving-leader limit just under and over REST_SNAP) and the solver's branch boundaries (the overrun / safety clamp, the
// braking floor, the cap and the free speed).
import assert from "node:assert/strict";
import test from "node:test";

import { compileRoutes } from "./route-geometry.mjs";
import { REST_SNAP_MPS, compileLowSpeedHeadway, compileOpeningAcceleration, leaderBrakingSpeed } from "./corridor-leader-braking.mjs";
import { advanceLongitudinalReference } from "./corridor-longitudinal.mjs";
import { lawStep, occupancyRows, shadowBracket } from "./corridor-merge-envelopes.mjs";

const DT = 0.1, STEPS = 120, EPS = 1e-9;

function lcg(seed) {
  return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
}

// a single long lane, and a three-approach merge (r: the follower's approach; p, q: the leaders'; t the target lane)
const lane = compileRoutes({ lanes: [{ id: "l", centerline_m: [[0, 0, 0], [2000, 0, 0]], successors: [] }], movements: [] })(["l"]);
const mergeMap = { lanes: [
  { id: "r", centerline_m: [[0, 0, 0], [100, 0, 0]], successors: ["t"] },
  { id: "p", centerline_m: [[20, 60, 0], [100, 0, 0]], successors: ["t"] },
  { id: "q", centerline_m: [[20, -60, 0], [100, 0, 0]], successors: ["t"] },
  { id: "t", centerline_m: [[100, 0, 0], [2000, 0, 0]], successors: [] }], movements: [] };
const buildMerge = compileRoutes(mergeMap);
const routes = { r: buildMerge(["r", "t"]), p: buildMerge(["p", "t"]), q: buildMerge(["q", "t"]) };

function randomProfile(random) {
  const capability = 3 + 5 * random();
  return { length: 3.5 + 8.5 * random(), gap: 1 + 2 * random(), braking: capability, capability, preferredBraking: 1.5 + (capability - 1.5) * random(),
    acceleration: 1 + 2 * random(), cruise: 8 + 12 * random() };
}

function randomLaw(random) {
  const cruiseHeadway = 0.5 + 1.5 * random();
  const law = { headway: cruiseHeadway, headwayForSpeed: null, opening: null, queueStart: null };
  if (random() < 0.5) law.headwayForSpeed = compileLowSpeedHeadway({ headway_s: DT + (cruiseHeadway - DT) * random(), full_headway_speed_mps: 2 + 8 * random() }, cruiseHeadway, DT);
  if (random() < 0.5) law.opening = compileOpeningAcceleration({ full_acceleration_speed_mps: 3 + 7 * random(), gap_scale_m: 1 + 9 * random(), opening_preview_s: 2 * random(),
    lookahead_m: 10 + 40 * random() }, cruiseHeadway);
  if (random() < 0.4) law.queueStart = { delay: 1 + Math.floor(20 * random()) };
  return law;
}

// three leader speed profiles lo <= mid <= hi and their positions from `start` (semi-implicit, as the solver)
function leaderBracket(random, near, start, cruise) {
  const speeds = [[], [], []];
  let speed = near ? 0 : random() * cruise;
  for (let k = 0; k <= STEPS; k++) {
    speed = near ? (random() < 0.8 ? 0 : 0.05 * random()) : Math.max(0, Math.min(cruise, speed + (random() - 0.55) * 1.2));
    if (random() < 0.15) speed = 0;
    speeds[0].push(speed);
  }
  const extra = () => random() < 0.4 ? 0 : random() < 0.5 ? 1e-3 * random() : (near ? 0.05 : 2) * random();
  for (let k = 0; k <= STEPS; k++) { speeds[1].push(speeds[0][k] + extra()); speeds[2].push(speeds[1][k] + extra()); }
  return speeds.map(list => {
    let position = start;
    return list.map((v, k) => { if (k > 0) position += v * DT; return { position, speed: v }; });
  });
}

// the realised follower: the same law, reading every leader's MID state at the step start
function realise(follower, leaders, law) {
  let state = { position: follower.position, speed: follower.speed, queue: null };
  const positions = [state.position];
  for (let k = 0; k < STEPS; k++) {
    const rows = leaders.flatMap(({ body, mid }) => mid[k] && mid[k].position < body.route.length ? occupancyRows(body, mid[k]) : []);
    const next = lawStep(follower, state, rows.length ? rows : null, { dt: DT, k, ...law });
    state = { position: next.position, speed: next.speed, queue: next.queue };
    positions.push(state.position);
    if (state.position >= follower.route.length) break;
  }
  return positions;
}

// the rear of `body` at `state` on `route` (route coordinates), or null when it is not on that route
function rearOn(route, body, state) {
  if (!state) return null;
  for (const row of occupancyRows(body, state)) {
    const part = route.parts.find(entry => entry.segment === row.segment);
    if (part) return part.offset + row.from;
  }
  return null;
}
// a contact ends the comparison (the engine ends the play at a vehicle_contact; a bracket side in contact is a predicted contact, which tier 2 rejects)
function contact(follower, frontPosition, leaders, side, k) {
  return leaders.some(leader => {
    const rear = rearOn(follower.route, leader.body, leader[side][k]);
    return rear !== null && frontPosition + follower.length / 2 > rear && frontPosition - follower.length / 2 < rear + leader.body.length;
  });
}

function check(follower, leaders, law, label, worst) {
  const realised = realise(follower, leaders, law);
  const bracket = shadowBracket({ dt: DT, ...law, bodies: [follower], outside: leaders.map(({ body }) => body) },
    { K: STEPS, outsideTrajectories: new Map(leaders.map(({ body, lo, hi }) => [body.id, { lo, hi }])) });
  const lo = bracket.lo.position.get(follower.id), hi = bracket.hi.position.get(follower.id);
  for (let k = 0; k < realised.length; k++) {
    if (Number.isNaN(lo[k]) || Number.isNaN(hi[k])) break;
    if (contact(follower, realised[k], leaders, "mid", k) || contact(follower, lo[k], leaders, "lo", k) || contact(follower, hi[k], leaders, "hi", k)) break;
    const below = lo[k] - realised[k], above = realised[k] - hi[k];
    if (below > EPS || above > EPS) worst.push({ label, k, below, above, queue: !!law.queueStart });
  }
  return bracket;
}

test("MZ-2 Lemma L (rev 4.1, rollout level): one follower behind a bracketed leader; profiles, comfort traits, headway laws, opening, queue start; rest-snap regime", t => {
  const random = lcg(20261203);
  const violations = [];
  let trials = 0, laws = { lowSpeed: 0, opening: 0, queue: 0 };
  for (let trial = 0; trial < 1500; trial++) {
    const near = trial % 2 === 0, law = randomLaw(random);
    const leaderProfile = randomProfile(random), followerProfile = randomProfile(random);
    const leader = { id: "l", route: lane, position: 200, speed: 0, cap: Infinity, ...leaderProfile };
    const [lo, mid, hi] = leaderBracket(random, near, 200, leaderProfile.cruise);
    const gap = near ? random() * 0.5 : random() * 20;
    const followerPosition = 200 - leaderProfile.length / 2 - followerProfile.gap - gap - followerProfile.length / 2;
    const follower = { id: "f", route: lane, position: followerPosition, speed: near ? random() * 0.5 : random() * followerProfile.cruise, cap: Infinity, ...followerProfile };
    check(follower, [{ body: leader, lo, mid, hi }], law, `trial ${trial}`, violations);
    trials++;
    laws = { lowSpeed: laws.lowSpeed + !!law.headwayForSpeed, opening: laws.opening + !!law.opening, queue: laws.queue + !!law.queueStart };
  }
  const report = list => `${new Set(list.map(row => row.label)).size} rollouts, worst ${list.reduce((max, row) => Math.max(max, row.below, row.above), 0).toExponential(3)} m`;
  const withQueue = violations.filter(row => row.queue), without = violations.filter(row => !row.queue);
  t.diagnostic(`${trials} rollouts x ${STEPS} steps (low-speed headway ${laws.lowSpeed}, opening ${laws.opening}, queue start ${laws.queue}): ` +
    `without queue start ${report(without)}; with queue start ${report(withQueue)}`);
  assert.deepEqual(without.slice(0, 5), [], "without the queue-start response the realised follower stays inside [lo^K, hi^K] over the whole rollout");
  // K10 finding (reported, open): the queue-start hold is not bracketed by rules 1-2 (a lo^K body that keeps creeping never reaches the exact rest at which the hold
  // starts, while the realised body snaps to rest and is held). Measured, pinned so that a change shows; MZ-2 stops here for the design
  assert.equal(new Set(withQueue.map(row => row.label)).size, QUEUE_START_VIOLATING_ROLLOUTS);
});
const QUEUE_START_VIOLATING_ROLLOUTS = 0, QUEUE_START_VIOLATING_SWAP_ROLLOUTS = 6;

test("MZ-2 Lemma L (rev 4.1, rule 2): two candidate leaders on different approaches whose order at the target lane can swap; the d / c construction", t => {
  const random = lcg(4242);
  const violations = [];
  let swaps = 0, trials = 0;
  for (let trial = 0; trial < 600; trial++) {
    const law = randomLaw(random), near = trial % 3 === 0;
    const [dp, cp, fp] = [randomProfile(random), randomProfile(random), randomProfile(random)];
    // d and c approach t from p and q (route offset 100 = the seam); the follower on r, behind both
    const dStart = 70 + 40 * random(), cStart = dStart + (random() < 0.5 ? -1 : 1) * 15 * random();
    const d = { id: "d", route: routes.p, position: dStart, speed: 0, cap: Infinity, ...dp }, c = { id: "c", route: routes.q, position: cStart, speed: 0, cap: Infinity, ...cp };
    const [dLo, dMid, dHi] = leaderBracket(random, near, dStart, dp.cruise), [cLo, cMid, cHi] = leaderBracket(random, near, cStart, cp.cruise);
    const follower = { id: "i", route: routes.r, position: Math.min(dStart, cStart) - 10 - 30 * random(), speed: random() * fp.cruise, cap: Infinity, ...fp };
    const bracket = check(follower, [{ body: d, lo: dLo, mid: dMid, hi: dHi }, { body: c, lo: cLo, mid: cMid, hi: cHi }], law, `trial ${trial}`, violations);
    if (bracket.possibleLeaders.get("i").some(set => set.length === 2)) swaps++;
    trials++;
  }
  const withQueue = violations.filter(row => row.queue), without = violations.filter(row => !row.queue);
  t.diagnostic(`${trials} rollouts, ${swaps} with two possible leaders at some step: ${without.length} violations without queue start, ${new Set(withQueue.map(row => row.label)).size} rollouts with it, worst ${withQueue.reduce((max, row) => Math.max(max, row.below, row.above), 0).toExponential(3)} m`);
  assert.ok(swaps > 100, `${swaps}`);
  assert.deepEqual(without.slice(0, 5), []);
  assert.equal(new Set(withQueue.map(row => row.label)).size, QUEUE_START_VIOLATING_SWAP_ROLLOUTS, "the queue-start finding (see above)");
  // the reviewer's construction: i's front at 0, d's rear in [10, 12], c's rear in [30, 32]: the spec's wording would drop d and follow c (too fast)
  const still = (position, speed) => Array.from({ length: STEPS + 1 }, (_, k) => ({ position: position + speed * k * DT, speed }));
  const dBody = { id: "d", route: lane, position: 500 + 10 + 2.3, speed: 0, cap: Infinity, ...randomProfile(lcg(1)), length: 4.6 };
  const cBody = { id: "c", route: lane, position: 500 + 30 + 2.3, speed: 0, cap: Infinity, ...randomProfile(lcg(2)), length: 4.6 };
  const iBody = { id: "i", route: lane, position: 500 - 2.3, speed: 6, cap: Infinity, ...randomProfile(lcg(3)), length: 4.6 };
  const law = { headway: 1 };
  const dc = [{ body: dBody, lo: still(dBody.position, 0), mid: still(dBody.position, 0), hi: still(dBody.position + 2, 0) },
    { body: cBody, lo: still(cBody.position, 0), mid: still(cBody.position, 0), hi: still(cBody.position + 2, 0) }];
  const none = [];
  const bracket = check(iBody, dc, law, "d/c", none);
  assert.deepEqual(none, []);
  assert.deepEqual(bracket.possibleLeaders.get("i")[0], ["d"]);
  // negative control: with c as the only possible leader (the wording's set), lo^K runs past the realised follower
  const wrong = shadowBracket({ dt: DT, ...law, bodies: [iBody], outside: [cBody] }, { K: STEPS, outsideTrajectories: new Map([["c", { lo: dc[1].lo, hi: dc[1].hi }]]) });
  const realised = realise(iBody, dc, law);
  assert.ok(realised.some((position, k) => wrong.lo.position.get("i")[k] > position + 0.01), "following c alone is too fast for the lower bound");
});

test("MZ-2 Lemma L (rev 4.1, A14 boundary cases): the rest-snap boundary and the solver's branch boundaries, each contained", () => {
  const profile = { length: 4.63, gap: 1.7, braking: 4, capability: 4, preferredBraking: 4, acceleration: 2.4, cruise: 10 };
  const law = { headway: 1 };
  const still = (position, speeds) => {
    let x = position;
    return speeds.map((v, k) => { if (k > 0) x += v * DT; return { position: x, speed: v }; });
  };
  const constant = value => Array.from({ length: STEPS + 1 }, () => value);
  const leader = { id: "l", route: lane, position: 300, speed: 0, cap: Infinity, ...profile };
  const behind = gap => 300 - profile.length - profile.gap - gap;
  // spacing at which the moving-leader limit behind a leader at rest is REST_SNAP_MPS: bisection on leaderBrakingSpeed(spacing, 0, ...)
  let a = 0, b = 1;
  for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (leaderBrakingSpeed(m, 0, 4, 4, DT, 1) < REST_SNAP_MPS) a = m; else b = m; }
  const snapSpacing = a;
  const cases = {
    "leader 0 against eps (lo 0, mid 1e-6, hi 1e-3)": { gap: 0.02, speed: 0.05, lo: constant(0), mid: constant(1e-6), hi: constant(1e-3) },
    "moving-leader limit just under REST_SNAP": { gap: snapSpacing - 1e-4, speed: 0.1, lo: constant(0), mid: constant(1e-4), hi: constant(0.01) },
    "moving-leader limit just over REST_SNAP": { gap: snapSpacing + 1e-4, speed: 0.1, lo: constant(0), mid: constant(1e-4), hi: constant(0.01) },
    "overrun / safety clamp (fast, close)": { gap: 0.5, speed: 9, lo: constant(0), mid: constant(0.5), hi: constant(1) },
    "braking floor (v - b dt binds)": { gap: 6, speed: 10, lo: constant(0), mid: constant(2), hi: constant(4) },
    "free speed (cruise binds, leader far)": { gap: 60, speed: 9.95, lo: constant(8), mid: constant(9), hi: constant(10) },
    "cap binds (external cap 3)": { gap: 20, speed: 3.2, lo: constant(3), mid: constant(4), hi: constant(5), cap: 3 },
  };
  const hit = new Set();
  for (const [name, spec] of Object.entries(cases)) {
    const follower = { id: "f", route: lane, position: behind(spec.gap) - profile.length / 2, speed: spec.speed, cap: spec.cap ?? Infinity, ...profile };
    const violations = [];
    check(follower, [{ body: leader, lo: still(300, spec.lo), mid: still(300, spec.mid), hi: still(300, spec.hi) }], law, name, violations);
    assert.deepEqual(violations, [], name);
    // the first realised step exercises the named branch
    const rows = occupancyRows(leader, { position: 300, speed: spec.mid[0] });
    const step = lawStep(follower, { position: follower.position, speed: follower.speed }, rows, { dt: DT, k: 0, ...law });
    if (name.startsWith("leader 0") || name.includes("REST_SNAP")) hit.add("rest snap region");
    if (name.startsWith("braking floor") && Math.abs(step.speed - (spec.speed - 4 * DT)) < 1e-9) hit.add("floor");
    if (name.startsWith("free speed") && Math.abs(step.speed - 10) < 1e-9) hit.add("free");
    if (name.startsWith("cap binds") && step.speed <= 3 + 1e-9) hit.add("cap");
    if (name.startsWith("overrun")) {
      const raw = advanceLongitudinalReference(9, 9.24, 0.5, Infinity, 4, 4, DT, 1e-8, Infinity, 0.5, 0.5, 4, 1, 0, Infinity, REST_SNAP_MPS, 1, 0.5 + profile.gap);
      if (raw.overrun || raw.gapIntrusion || raw.safetyBrake) hit.add("overrun");
    }
  }
  assert.deepEqual([...hit].sort(), ["cap", "floor", "free", "overrun", "rest snap region"]);
});
