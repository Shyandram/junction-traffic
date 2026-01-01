// C-MZ1 MZ-5: locks and hysteresis of the merge-zone arbitration (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, sections 5.6 and 10;
// rule input R3: "a profile is locked until release or a change in the safety condition; escalation is immediate; de-escalation needs the conflict envelope to be clear").
// Pure and engine-independent, not wired into the engine yet.
//
// A lock is a frozen { id, target, action, line, predecessors, since } per body and region (a body can be involved in two regions, spec 2.3):
//  - action "P" (proceed; a locked P is a passage commitment, spec 5.2 (b)), "Y" (yield at `line`, a front position, to the predecessor set), "Y_B" (brake at capability
//    until the predecessor set has cleared), "B" (tier-3 brake and hold, no predecessors: B only in tier 3, spec 5.5);
//  - predecessors (rev 3): the sorted, duplicate-free predecessor set P_i (frozen array of ids, never the holder itself); non-empty for Y and Y_B, empty for P and B;
//  - since: the tick the lock (its action and line) was set.
// Lock lists are frozen arrays sorted by (id, target) in code-unit order; every function sorts its inputs first, so results never depend on input or insertion order.
//
// Rules (spec rev 3, sections 2.2, 2.3, 5.6):
//  - restrictiveness: P < Y(farther line) < Y(nearer line) < Y_B < B (the predecessor set does not order). Escalation (a more restrictive plan) replaces the lock at
//    once, with since = this tick.
//  - de-escalation (a less restrictive plan) while the lock holds is a defect of the caller (the arbiter must offer only admitted actions, `admits`) and throws.
//  - a Y / Y_B lock holds until EVERY body of its predecessor set has cleared for this body; the caller's `hasCleared(predecessor, target, id)` is true when the
//    predecessor has cleared (1b-AQ / C-AQ1: its rear past its seam by the yielding body's standstill gap), has despawned, or its route no longer reaches the target.
//    EXCLUSION DOES NOT RELEASE (rev 3): a predecessor in physics takeover, a lane change or a waiting-area transfer stays in the problem as a static or known obstacle
//    and stays in the set, so its involvement is not consulted here.
//  - a P lock holds while the holder is in the problem; it admits every action (escalation is immediate), so it only marks the passage commitment.
//  - the holder: `isInvolved(id, target)` is the caller's "still in the region's problem" (involved or excluded). A lock of a holder that has left the problem of that
//    region is dropped. An excluded holder gets no plan, and a lock with no plan this step is kept (conservative).
//  - reopened (a safety-condition change paired with the body, spec 5.6) and relaxed (the component's locked domain has no tier-1/2 plan, spec 5.4) bodies are unconstrained
//    for the step; the plan chosen then sets a new lock.
//  - an equally restrictive plan keeps the lock's since (hysteresis) and takes the plan's predecessor set (review I3, spec 5.6 "a new predecessor"): the lock is released
//    when the bodies it now yields to clear, not when an earlier set does (which would end the hold while the body still yields, against R3).
//  - held lines are clamped: lambda_held = min(lambda_now, lambda_lock) (`clampHeldLine`, spec 2.3).
// Resolved ambiguity (reported): a tier-3 B has no predecessors and does not hold beyond its step (spec 5.6 "no permanent hold"; tier 3 is re-entered every step).
const RANK = Object.freeze({ P: 0, Y: 1, Y_B: 2, B: 3 });
export const ACTIONS = Object.freeze(Object.keys(RANK));
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byKey = (a, b) => byCodeUnit(a.id, b.id) || byCodeUnit(a.target, b.target);
const keyOf = ({ id, target }) => JSON.stringify([id, target]);
const EMPTY_SET = new Set();

function rankOf(action) {
  const rank = RANK[action?.action];
  if (rank === undefined) throw new TypeError(`C-MZ1 lock: unknown action ${action?.action}`);
  return rank;
}

/** Negative when `a` is less restrictive than `b`, positive when more, 0 when equal (P < Y far < Y near < Y_B < B; the predecessor does not order). */
export function compareRestrictiveness(a, b) {
  const difference = rankOf(a) - rankOf(b);
  if (difference !== 0 || a.action !== "Y") return difference;
  return a.line < b.line ? 1 : a.line > b.line ? -1 : 0;
}

/** Whether `candidate` is allowed under the lock `constraint` (null: no lock): no less restrictive. */
export function admits(constraint, candidate) {
  return constraint === null || constraint === undefined || compareRestrictiveness(candidate, constraint) >= 0;
}

// The shape rules shared by plans and checkpoint rows; `fail(message)` throws with the caller's prefix.
function checkLock({ id, target, action, line, predecessors }, fail) {
  if (typeof id !== "string" || id === "") fail("invalid id");
  if (typeof target !== "string" || target === "") fail("invalid target");
  if (!Object.hasOwn(RANK, action)) fail(`unknown action ${action}`);
  if (action === "Y" ? !Number.isFinite(line) : line !== null) fail(`invalid line for ${action}`);
  if (!Array.isArray(predecessors)) fail(`invalid predecessors for ${action}: expected an array`);
  const needs = action === "Y" || action === "Y_B";
  if (needs !== (predecessors.length > 0)) fail(`invalid predecessors for ${action}: ${needs ? "a non-empty set is required" : "must be empty"}`);
  for (const predecessor of predecessors) {
    if (typeof predecessor !== "string" || predecessor === "" || predecessor === id) fail(`invalid predecessor ${predecessor} for ${action}`);
  }
}

// a plan's set may come in any order (it is sorted here); a checkpoint row's set must already be sorted and unique
const sortedSet = predecessors => [...predecessors].sort(byCodeUnit);
function checkSorted(predecessors, fail) {
  for (let index = 1; index < predecessors.length; index++) {
    if (byCodeUnit(predecessors[index - 1], predecessors[index]) >= 0) fail("predecessors not strictly sorted (duplicate or out of order)");
  }
}
const lockOf = ({ id, target, action, line, predecessors }, since) => Object.freeze({ id, target, action, line, predecessors: Object.freeze(sortedSet(predecessors)), since });
const sameSet = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/** Whether `lock` still constrains this step (see the rules above). */
function holds(lock, { isInvolved, hasCleared, reopened = EMPTY_SET, relaxed = EMPTY_SET }) {
  if (!isInvolved(lock.id, lock.target) || reopened.has(lock.id) || relaxed.has(lock.id)) return false;
  if (lock.action === "P") return true;
  // exclusion does not release: the predecessors' involvement is not consulted, only clearance (cleared, despawned, route no longer reaches the target)
  return lock.predecessors.some(predecessor => !hasCleared(predecessor, lock.target, lock.id));
}

/** The locks that constrain this step's arbitration (the locked domain), sorted; `facts` = { isInvolved(id, target), hasCleared(predecessor, target, id), reopened?, relaxed? }. */
export function activeLocks(locks, facts) {
  return Object.freeze([...locks].sort(byKey).filter(lock => holds(lock, facts)));
}

/** Spec 5.4: the component's locked domain has no tier-1/2 plan, so its locks are released for the step before tier 3. */
export function relaxComponent(active, ids) {
  const released = new Set(ids);
  return Object.freeze([...active].sort(byKey).filter(lock => !released.has(lock.id)));
}

/** The lock of (id, target), or null. */
export function lockFor(locks, id, target) {
  return locks.find(lock => lock.id === id && lock.target === target) ?? null;
}

/** Spec 2.3: the held line never moves forward past the locked one, lambda_held = min(lambda_now, lambda_lock); unchanged without a Y lock. */
export function clampHeldLine(lock, line) {
  return lock?.action === "Y" ? Math.min(line, lock.line) : line;
}

/** The bodies with a locked P in `target` (passage commitments, spec 5.2 (b)), sorted by id. */
export function passageCommitments(locks, target) {
  return locks.filter(lock => lock.target === target && lock.action === "P").map(lock => lock.id).sort(byCodeUnit);
}

/**
 * The locks after this step's commit (called once per component after the fixpoint, spec 5.7): `plans` [{ id, target, action, line, predecessors }] (one per involved body and region), `previous` the locks of the last step,
 * `facts` as activeLocks plus `tick`. Throws on a malformed or duplicate plan, a plan for a body not involved in its region, or a de-escalation under a holding lock.
 */
export function commitLocks(previous, { tick, plans, ...facts }) {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new RangeError(`C-MZ1 lock: invalid tick ${tick}`);
  const active = new Map(activeLocks(previous, facts).map(lock => [keyOf(lock), lock]));
  const planned = new Set();
  const result = [];
  for (const plan of [...plans].sort(byKey)) {
    const fail = message => { throw new TypeError(`C-MZ1 lock plan ${plan.id}@${plan.target}: ${message}`); };
    checkLock(plan, fail);
    checkSorted(sortedSet(plan.predecessors), fail);
    const key = keyOf(plan);
    if (planned.has(key)) throw new RangeError(`C-MZ1 lock: duplicate plan for ${plan.id}@${plan.target}`);
    planned.add(key);
    if (!facts.isInvolved(plan.id, plan.target)) throw new RangeError(`C-MZ1 lock: ${plan.id} is not involved in ${plan.target}`);
    const lock = active.get(key);
    if (!lock) {
      result.push(lockOf(plan, tick));
      continue;
    }
    const order = compareRestrictiveness(plan, lock);
    if (order < 0) throw new RangeError(`C-MZ1 lock: de-escalation of ${plan.id}@${plan.target} from ${lock.action} under its lock (predecessors ${lock.predecessors.join(",")})`);
    // equal: keep since (hysteresis); a changed predecessor set is taken (review I3), so the lock is released by the bodies this one now yields to, not by the old ones
    result.push(order > 0 ? lockOf(plan, tick) : sameSet(lock.predecessors, sortedSet(plan.predecessors)) ? lock : lockOf(plan, lock.since));
  }
  for (const [key, lock] of active) if (!planned.has(key)) result.push(lock);
  return Object.freeze(result.sort(byKey));
}

/** Exact checkpoint field `merge_locks` (spec 10): rows [id, target, action, line|null, [predecessors, sorted], since] (rev 3; release steps
 * are recomputed from the frozen snapshot, never stored), sorted; undefined (field absent) when there are no locks. */
export function locksToCheckpoint(locks) {
  if (!locks.length) return undefined;
  return [...locks].sort(byKey).map(({ id, target, action, line, predecessors, since }) => [id, target, action, line, [...predecessors], since]);
}

/** Restores `merge_locks` (absent: no locks) at the restore `tick`. A malformed, unsorted or duplicated row, or a lock set after `tick`, throws. */
export function locksFromCheckpoint(rows, { tick } = {}) {
  const fail = message => { throw new TypeError(`merge_locks: ${message}`); };
  if (!Number.isSafeInteger(tick) || tick < 0) fail(`invalid restore tick ${tick}`);
  if (rows === undefined) return Object.freeze([]);
  if (!Array.isArray(rows)) fail("expected an array of rows");
  const locks = rows.map((row, index) => {
    if (!Array.isArray(row) || row.length !== 6) fail(`row ${index}: expected [id, target, action, line, [predecessors], since]`);
    const [id, target, action, line, predecessors, since] = row;
    const failRow = message => fail(`row ${index}: ${message}`);
    checkLock({ id, target, action, line, predecessors }, failRow);
    checkSorted(predecessors, failRow);
    if (!Number.isSafeInteger(since) || since < 0 || since > tick) fail(`row ${index}: invalid since ${since} (restore tick ${tick})`);
    if (index > 0 && byKey({ id: rows[index - 1][0], target: rows[index - 1][1] }, { id, target }) >= 0) fail(`row ${index}: rows not strictly sorted by (id, target)`);
    return lockOf({ id, target, action, line, predecessors }, since);
  });
  return Object.freeze(locks);
}
