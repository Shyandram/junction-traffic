// C-MZ1 MZ-5 locks and hysteresis (research/corridor-merge-locks.mjs; spec rev 3 sections 2.2, 2.3, 5.6, 10; rule input R3).
import assert from "node:assert/strict";
import test from "node:test";

import {
  activeLocks, admits, clampHeldLine, commitLocks, compareRestrictiveness, lockFor, locksFromCheckpoint, locksToCheckpoint, passageCommitments, relaxComponent,
} from "./corridor-merge-locks.mjs";

const set = predecessors => typeof predecessors === "string" ? [predecessors] : predecessors;
const P = { action: "P", line: null, predecessors: [] };
const Y = (line, predecessors = "j") => ({ action: "Y", line, predecessors: set(predecessors) });
const YB = (predecessors = "j") => ({ action: "Y_B", line: null, predecessors: set(predecessors) });
const B = { action: "B", line: null, predecessors: [] };
const plan = (id, action, target = "out") => ({ id, target, ...action });

// the step's frozen facts: which bodies are in which region's problem (involved, or excluded but present), and which predecessors have cleared, despawned or left the
// target's route (for the yielding body)
function facts({ involved = ["i", "j", "k", "h"], cleared = [], reopened = [], relaxed = [] } = {}) {
  const inRegion = new Set(involved.map(entry => entry.includes("@") ? entry : `${entry}@out`));
  const clearedSet = new Set(cleared);
  return { isInvolved: (id, target) => inRegion.has(`${id}@${target}`), hasCleared: (predecessor, target, id) => clearedSet.has(predecessor) || clearedSet.has(`${predecessor}>${id}`),
    reopened: new Set(reopened), relaxed: new Set(relaxed) };
}
const commit = (previous, tick, plans, options) => commitLocks(previous, { tick, plans, ...facts(options) });
const summary = locks => locks.map(lock => [lock.id, lock.target, lock.action, lock.line, lock.predecessors.join(","), lock.since]);

test("MZ-5: restrictiveness order P < Y(far) < Y(near) < Y_B < B; admits = no less restrictive", () => {
  const ladder = [P, Y(30), Y(20), YB(), B];
  for (let a = 0; a < ladder.length; a++) for (let b = 0; b < ladder.length; b++) {
    assert.equal(Math.sign(compareRestrictiveness(ladder[a], ladder[b])), Math.sign(a - b), `${a} vs ${b}`);
  }
  assert.equal(compareRestrictiveness(Y(20, "j"), Y(20, ["h", "k"])), 0, "the predecessor set does not order");
  assert.equal(admits(null, P), true, "no lock admits everything");
  assert.equal(admits({ action: "Y", line: 20 }, Y(25)), false);
  assert.equal(admits({ action: "Y", line: 20 }, Y(20)), true);
  assert.equal(admits({ action: "Y", line: 20 }, YB()), true);
  assert.equal(admits({ action: "P", line: null }, B), true, "a locked P admits any escalation");
  assert.throws(() => compareRestrictiveness({ action: "Q" }, P), /action/);
});

test("MZ-5: escalation is immediate; de-escalation under a lock throws; an equal action keeps the lock and its since", () => {
  const start = commit([], 10, [plan("i", Y(25))]);
  assert.deepEqual(summary(start), [["i", "out", "Y", 25, "j", 10]]);
  assert.deepEqual(summary(commit(start, 11, [plan("i", Y(20))])), [["i", "out", "Y", 20, "j", 11]], "a nearer line at once");
  assert.deepEqual(summary(commit(start, 11, [plan("i", B)])), [["i", "out", "B", null, "", 11]], "brake at once");
  assert.deepEqual(summary(commit(start, 11, [plan("i", Y(25))])), [["i", "out", "Y", 25, "j", 10]], "equal: the lock and its since are kept");
  assert.throws(() => commit(start, 11, [plan("i", P)]), /de-escalat/);
  assert.throws(() => commit(start, 11, [plan("i", Y(26))]), /de-escalat/);
  const braking = commit(start, 11, [plan("i", YB())]);
  assert.throws(() => commit(braking, 12, [plan("i", Y(20))]), /de-escalat/, "Y_B to a line is a de-escalation");
});

test("MZ-5: predecessor SETS (rev 3): the lock holds until every predecessor has cleared", () => {
  const held = commit([], 10, [plan("i", Y(25, ["h", "j"]))]);
  assert.deepEqual(summary(held), [["i", "out", "Y", 25, "h,j", 10]]);
  assert.throws(() => commit(held, 11, [plan("i", P)], { cleared: ["j"] }), /de-escalat/, "h, earlier and of a third approach, is still in the crossing");
  assert.throws(() => commit(held, 11, [plan("i", P)], { cleared: ["h"] }), /de-escalat/);
  assert.deepEqual(summary(commit(held, 11, [plan("i", P)], { cleared: ["h", "j"] })), [["i", "out", "P", null, "", 11]]);
  assert.deepEqual(summary(commit([], 10, [plan("i", Y(25, ["k", "h", "j"]))])), [["i", "out", "Y", 25, "h,j,k", 10]], "stored sorted");
});

test("MZ-5: an equally restrictive plan with a new predecessor set keeps since and takes the new set (review I3), so the lock follows the bodies it yields to", () => {
  const held = commit([], 10, [plan("i", Y(25, "j"))]);
  const switched = commit(held, 11, [plan("i", Y(25, "k"))]);
  assert.deepEqual(summary(switched), [["i", "out", "Y", 25, "k", 10]]);
  // the old predecessor clears while i is yielding to the new one: the lock still holds
  assert.throws(() => commit(switched, 12, [plan("i", P)], { cleared: ["j"] }), /de-escalat/);
  assert.equal(activeLocks(switched, facts({ cleared: ["j"] })).length, 1);
  assert.deepEqual(summary(commit(switched, 12, [plan("i", P)], { cleared: ["k"] })), [["i", "out", "P", null, "", 12]], "released when k clears");
  const braking = commit([], 10, [plan("i", YB("j"))]);
  assert.deepEqual(summary(commit(braking, 11, [plan("i", YB(["j", "k"]))])), [["i", "out", "Y_B", null, "j,k", 10]], "the same for Y_B");
});

test("MZ-5: de-escalation only after the predecessors have cleared, despawned or left the target's route (hasCleared); exclusion does NOT release (rev 3)", () => {
  const held = commit([], 10, [plan("i", Y(25))]);
  assert.deepEqual(summary(commit(held, 11, [plan("i", P)], { cleared: ["j"] })), [["i", "out", "P", null, "", 11]], "cleared: released, the new plan locks");
  assert.deepEqual(summary(commit(held, 11, [plan("i", P)], { cleared: ["j>i"] })), [["i", "out", "P", null, "", 11]], "cleared for this yielder's gap");
  assert.throws(() => commit(held, 11, [plan("i", P)], { cleared: ["j>k"] }), /de-escalat/, "cleared only for another yielder's gap");
  // j is in physics takeover / a lane change / a waiting-area transfer: excluded from the choice of actions, but a static obstacle still in the crossing
  assert.throws(() => commit(held, 11, [plan("i", P)], { involved: ["i", "k"] }), /de-escalat/, "an excluded (non-involved) predecessor keeps the lock");
  assert.equal(activeLocks(held, facts({ involved: ["i"] })).length, 1);
  assert.equal(activeLocks(held, facts({ cleared: ["j"] })).length, 0);
});

test("MZ-5: a holder that leaves the region's problem loses its lock; a lock with no plan this step is kept (conservative)", () => {
  const held = commit([], 10, [plan("i", Y(25)), plan("k", Y(18))]);
  assert.deepEqual(summary(commit(held, 11, [plan("k", Y(18))], { involved: ["j", "k"] })), [["k", "out", "Y", 18, "j", 10]]);
  assert.deepEqual(summary(commit(held, 11, [plan("k", Y(18))])), [["i", "out", "Y", 25, "j", 10], ["k", "out", "Y", 18, "j", 10]]);
  assert.throws(() => commit(held, 11, [plan("z", P)]), /not involved/);
});

test("MZ-5: no alternation: an arbiter proposing P and Y in turn commits Y until the predecessor clears, then P once", () => {
  // the C-AQ7 flip-flop shape (census: profiles flipped between brake and line every step): the unconstrained best action alternates; the lock filters it
  let locks = [];
  const committed = [];
  for (let tick = 0; tick < 12; tick++) {
    const options = { cleared: tick >= 8 ? ["j"] : [] };
    // in preference order: before j clears the unconstrained choice flips between P and Y every step; after it, only P
    const proposals = tick >= 8 ? [P] : tick % 2 ? [P, Y(22)] : [Y(22), P];
    const domain = lockFor(activeLocks(locks, facts(options)), "i", "out");
    const chosen = proposals.find(action => admits(domain, action));
    locks = commit(locks, tick, [plan("i", chosen)], options);
    committed.push(lockFor(locks, "i", "out").action);
  }
  assert.deepEqual(committed, ["Y", "Y", "Y", "Y", "Y", "Y", "Y", "Y", "P", "P", "P", "P"]);
  assert.equal(committed.filter((action, tick) => tick > 0 && action !== committed[tick - 1]).length, 1, "one change only");
});

test("MZ-5: an infeasible locked domain relaxes the component's locks for the step (spec 5.4); a safety-condition change reopens the full family", () => {
  const held = commit([], 10, [plan("i", Y(25)), plan("k", Y(18))]);
  const active = activeLocks(held, facts());
  assert.deepEqual(summary(relaxComponent(active, ["i"])), [["k", "out", "Y", 18, "j", 10]]);
  assert.deepEqual(summary(commit(held, 11, [plan("i", P), plan("k", Y(18))], { relaxed: ["i"] })), [["i", "out", "P", null, "", 11], ["k", "out", "Y", 18, "j", 10]]);
  assert.deepEqual(summary(commit(held, 11, [plan("i", Y(27)), plan("k", Y(18))], { reopened: ["i"] })), [["i", "out", "Y", 27, "j", 11], ["k", "out", "Y", 18, "j", 10]]);
  assert.throws(() => commit(held, 11, [plan("i", P), plan("k", P)], { relaxed: ["i"] }), /de-escalat/, "only the relaxed bodies");
});

test("MZ-5: a locked P is a passage commitment (5.2 b), kept while planned, escalated at once; locks are per (body, region)", () => {
  const options = { involved: ["i", "j", "j@out2", "x@out2"] };
  const go = commit([], 3, [plan("j", P), plan("i", Y(25)), plan("j", Y(40, "x"), "out2")], options);
  assert.deepEqual(passageCommitments(go, "out"), ["j"]);
  assert.deepEqual(passageCommitments(go, "out2"), []);
  const kept = commit(go, 4, [plan("j", P), plan("i", Y(25)), plan("j", Y(40, "x"), "out2")], options);
  assert.equal(lockFor(kept, "j", "out").since, 3);
  const escalated = commit(kept, 5, [plan("j", Y(29, "i")), plan("i", Y(25)), plan("j", Y(40, "x"), "out2")], options);
  assert.deepEqual(summary(escalated.filter(lock => lock.id === "j")), [["j", "out", "Y", 29, "i", 5], ["j", "out2", "Y", 40, "x", 3]]);
});

test("MZ-5: a B lock (tier 3, no predecessor) does not hold beyond its step (no permanent hold, spec 5.6)", () => {
  const braking = commit([], 7, [plan("i", B)]);
  assert.equal(activeLocks(braking, facts()).length, 0);
  assert.deepEqual(summary(commit(braking, 8, [plan("i", P)])), [["i", "out", "P", null, "", 8]]);
});

test("MZ-5: a held line never moves forward past the locked one (spec 2.3, 5.6: lambda_held = min(lambda_now, lambda_lock))", () => {
  const held = commit([], 10, [plan("i", Y(25))]);
  const lock = lockFor(activeLocks(held, facts()), "i", "out");
  assert.equal(clampHeldLine(lock, 26.5), 25, "the predecessor advanced and the fresh line moved forward: clamped");
  assert.equal(clampHeldLine(lock, 24), 24, "a nearer line is an escalation, taken");
  assert.equal(clampHeldLine(null, 26.5), 26.5, "no lock");
  assert.equal(clampHeldLine(lockFor(commit([], 1, [plan("i", P)]), "i", "out"), 26.5), 26.5, "a P lock has no line");
});

test("MZ-5: plans are validated", () => {
  assert.throws(() => commit([], 1, [plan("i", { action: "Y", line: null, predecessors: ["j"] })]), /line/);
  assert.throws(() => commit([], 1, [plan("i", { action: "Y", line: 20, predecessors: [] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "Y_B", line: null, predecessors: [] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "P", line: 3, predecessors: [] })]), /line/);
  assert.throws(() => commit([], 1, [plan("i", { action: "P", line: null, predecessors: ["j"] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "B", line: null, predecessors: ["j"] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "Y", line: 20, predecessors: ["i"] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "Y", line: 20, predecessors: ["j", "j"] })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "Y", line: 20, predecessors: "j" })]), /predecessor/);
  assert.throws(() => commit([], 1, [plan("i", { action: "GO", line: null, predecessors: [] })]), /action/);
  assert.throws(() => commit([], 1, [plan("i", P), plan("i", Y(3))]), /duplicate/);
  assert.throws(() => commitLocks([], { tick: 1.5, plans: [], ...facts() }), /tick/);
});

test("MZ-5: the result does not depend on the order of plans, predecessors or previous locks, and is frozen", () => {
  const plans = [plan("k", Y(18, ["j", "h"])), plan("i", Y(25)), plan("j", P), plan("j", Y(40, "x"), "out2")];
  const options = { involved: ["i", "j", "k", "h", "j@out2", "x@out2"] };
  const base = commit([], 4, plans, options);
  for (const order of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) assert.deepEqual(commit([], 4, order.map(index => plans[index]), options), base);
  assert.deepEqual(commit([], 4, [plan("k", Y(18, ["h", "j"])), ...plans.slice(1)], options), base);
  assert.deepEqual(base.map(lock => `${lock.id}@${lock.target}`), ["i@out", "j@out", "j@out2", "k@out"], "sorted by id, then target");
  const next = commit(base, 5, plans, options);
  assert.deepEqual(commit([...base].reverse(), 5, [...plans].reverse(), options), next);
  assert.ok(Object.isFrozen(base) && base.every(lock => Object.isFrozen(lock) && Object.isFrozen(lock.predecessors)));
});

test("MZ-5: exact checkpoint (rev 3 row [id, target, action, line, [predecessors], since]): round trip, absent when empty, malformed rows throw", () => {
  const locks = commit([], 4, [plan("k", Y(18.25, ["j", "h"])), plan("i", YB()), plan("j", P), plan("j", B, "out2")], { involved: ["i", "j", "k", "h", "j@out2"] });
  const rows = locksToCheckpoint(locks);
  assert.deepEqual(rows, [["i", "out", "Y_B", null, ["j"], 4], ["j", "out", "P", null, [], 4], ["j", "out2", "B", null, [], 4], ["k", "out", "Y", 18.25, ["h", "j"], 4]]);
  assert.deepEqual(locksFromCheckpoint(JSON.parse(JSON.stringify(rows)), { tick: 4 }), locks);
  assert.equal(JSON.stringify(locksToCheckpoint(locksFromCheckpoint(rows, { tick: 9 }))), JSON.stringify(rows));
  assert.equal(locksToCheckpoint([]), undefined, "present only when non-empty");
  assert.deepEqual(locksFromCheckpoint(undefined, { tick: 0 }), []);
  assert.throws(() => locksFromCheckpoint(rows, { tick: 3 }), /merge_locks.*since/, "a lock set after the restore tick");
  assert.throws(() => locksFromCheckpoint(rows), /merge_locks.*tick/, "the restore tick is required");
  assert.throws(() => locksFromCheckpoint(undefined, { tick: -1 }), /merge_locks.*tick/);
  const bad = [
    "not an array",
    [["i", "out", "Y", 20, ["j"]]],
    [["", "out", "P", null, [], 1]],
    [["i", 3, "P", null, [], 1]],
    [["i", "out", "GO", null, [], 1]],
    [["i", "out", "Y", null, ["j"], 1]],
    [["i", "out", "Y", Infinity, ["j"], 1]],
    [["i", "out", "P", 2, [], 1]],
    [["i", "out", "Y_B", null, [], 1]],
    [["i", "out", "P", null, ["j"], 1]],
    [["i", "out", "B", null, ["j"], 1]],
    [["i", "out", "Y", 20, "j", 1]],
    [["i", "out", "Y", 20, null, 1]],
    [["i", "out", "Y", 20, ["k", "j"], 1]],
    [["i", "out", "Y", 20, ["j", "j"], 1]],
    [["i", "out", "Y", 20, ["i"], 1]],
    [["i", "out", "Y", 20, [""], 1]],
    [["i", "out", "Y", 20, ["j"], -1]],
    [["i", "out", "Y", 20, ["j"], 1.5]],
    [["k", "out", "P", null, [], 1], ["i", "out", "P", null, [], 1]],
    [["i", "out", "P", null, [], 1], ["i", "out", "P", null, [], 1]],
  ];
  for (const rows of bad) assert.throws(() => locksFromCheckpoint(rows, { tick: 10 }), /merge_locks/, JSON.stringify(rows));
});
