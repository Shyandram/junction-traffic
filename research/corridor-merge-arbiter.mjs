// C-MZ1 MZ-4: the arbiter core, TIER 1 ONLY (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, sections 5.1-5.6; rev-4 firm points).
// Pure and engine-independent, not wired into the engine. Not in this step: tier 2 (shadow-verified time-separated plans), cross-region composition (2.3), successor
// owners (5.7). Tier 3 is the enumeration and selection over a caller-supplied evaluation (the closing speeds need the shadow and geometry, wired with tier 2).
//
// The region problem (frozen snapshot of one region, target lane t):
//   { target, approaches: { [lane]: [body, ...] in FIFO order (front first) }, dt, tolerance, budget? }
//   body = { id, approach, type, front, speed, capability, sigma (compileSafeLines row of (t, approach, type): the safe line, a front position on the body's route),
//            requestTick, arrival? (lead-body arrival step; computed here from the free rollout when absent), cruise?, acceleration?, seamFront (front position of its seam),
//            commitment? (5.2 class 1: owner record, predicted take or mode grant; a locked P is added from the locks), cleared? (already cleared: never a predecessor),
//            obstructedBy?: [ids] (K8 (a), precomputed by the caller: j's body lies in i's remaining path at step start, l_j(i) = -Infinity, and i can stop short of j),
//            line? (optional clearance line against its predecessor set; default sigma: Lemma 2) }
//
// Rules implemented (each cited):
//  - action family A = {P, Y(lambda, P_i), Y_B(P_i), B} (5.1). Tier 1 uses P and Y only: a run head with an empty predecessor set proceeds (P), one with a non-empty set yields
//    at its line Y(lambda_i, P_i); run followers (same approach as the body before them in pi) car-follow: P. Y_B and B are tiers 2-3.
//  - lines (Lemma 2; rev-4 point "the arbiter takes the farthest reachable line, sigma"): lambda_i = min(body.line ?? sigma_i, sigma_i), the farthest line any partner
//    allows; under a Y lock lambda_held = min(lambda_i, lambda_lock) (2.3). Feasible iff reachable (corridor-merge-lines lineReachable: canStopBefore at capability, with the
//    braking <= 0 guard).
//  - predecessor set P_i (5.1, rev 3): every earlier cross-approach body of pi that has not cleared.
//  - prefix closure (rev 4, 5.4, replacing Lemma 3): per approach, the bodies up to its LAST committed body (kappa = 1: sigma not reachable) cannot yield (a yielding
//    leader would strand its committed follower: corpus `prefix-break`); `prefixClosed` lists the stoppable bodies so restricted. Lemma 3's "committed bodies are a FIFO
//    prefix" fails after a restore, a grip drop, or with headway-0 profiles. The rev-4 closed prefix C_a (up to the last committed OR class-1 body) is reported as the
//    diagnostic `arbitration.prefix`; it is the enumeration domain of tiers 2-3. Resolved reading (reported): in tier 1 a class-1 body that can stop is NOT barred from
//    yielding by the closure (rev 4 extends the closure so that tier 2 enumerates class-1 bodies with their R2 key; the tier-1 greedy already places them first whenever
//    that is feasible, and barring them would empty tier 1 where a robust plan exists).
//  - priority (5.2, R2): class 1 (commitment, including a locked P) first, then the lead-body arrival step (the free rollout's first step with front >= seam; 0 past it), then
//    (request tick, id). Resolved ambiguity (reported): "a same-approach follower inherits its lead's position in the FIFO" is read as: a follower's arrival key is
//    max(its own, the body ahead's), so it never outranks its lead; FIFO already forbids placing it first.
//  - K8 obstruction (5.2): i cannot be placed before an obstructor j; when the best head is obstructed by a queue head j, j is placed immediately before it (j takes the
//    key just above i's for this placement only; j's followers do not inherit it). Mutual obstruction: no feasible order (a stand-off, reported).
//  - search (5.4): exact backward DP over (k_1..k_A, a_last) (feasible completion of every state, memoised), then the lexicographically best order built greedily:
//    at each position the highest-key queue head whose placement leaves a feasible completion. Cost O(prod (n_a + 1) * A^2); a state count over `budget`
//    (default 10^6: tier 1 is polynomial) returns "unknown" with code merge_arbitration_unknown, never a guess (Codex note). Tier 3 counts its candidates from the closed
//    prefixes BEFORE enumerating and stops at the rev-4 hard limit 10^4 (H14).
//  - Not here (rev 4, 2.3; later steps): the cross-region meet loop with predecessor-set union and the cross-region cycle detection.
//  - rev 4.1 (2.3): `problem.edges` ([h, i]: h before i, the order edges of earlier rounds) are lower bounds: tier 1 (and the brute force) consider only orders that extend
//    them; no extension -> "none" with reason "order edges" (the region takes tier 3). `intraRegionRing` is the defensive wait-for check (merge_standoff with the cycle;
//    thrown under JUNCTION_G27_INVARIANTS=throw); arbitrateRegion runs it on the committed locks of the region.
//  - rev 4.1 (5.4): no disjoint-window pruning (none was implemented in this module: tier 3 enumerates every FIFO interleaving); H17: the diagnostic
//    `arbitration.tail` lists the tail bodies (behind the closed prefixes) that tier 1's order places before a closed-prefix body (tier 2 will place the tail last).
//  - locks (5.6): actions must be admitted by the active locks (corridor-merge-locks admits); if the locked domain has no tier-1 plan, the region's locks are relaxed for the
//    step (relaxComponent) and the search reruns over the full A; the chosen plan is committed once (commitLocks).
import { invariantMode } from "../physics/g27-invariants.js";
import { lineReachable } from "./corridor-merge-lines.mjs";
import { activeLocks, admits, clampHeldLine, commitLocks, compareRestrictiveness, lockFor, passageCommitments, relaxComponent } from "./corridor-merge-locks.mjs";

export const DEFAULT_BUDGET = 1_000_000;
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** The lead-body arrival step (5.2 class 2): the first step k at which the free rollout v <- min(max(v, cruise), v + a dt) brings the front to the seam (0 if past it). */
export function arrivalStep({ front, speed, cruise, acceleration, seamFront, dt, kMax = 100_000 }) {
  if (front >= seamFront) return 0;
  let x = front, v = speed;
  for (let k = 1; k <= kMax; k++) {
    v = Math.min(Math.max(v, cruise), v + Math.max(0, acceleration) * dt);
    x += v * dt;
    if (x >= seamFront) return k;
  }
  return Infinity;
}

// R2 comparator on keys: negative when a ranks first
function compareKeys(a, b) {
  return (b.commitment - a.commitment) || (a.arrival - b.arrival) || (a.requestTick - b.requestTick) || byCodeUnit(a.id, b.id);
}

function prepare(problem, lockDomain, commitmentsFromLocks) {
  const { dt, tolerance } = problem;
  if (!(dt > 0) || !Number.isFinite(tolerance)) throw new RangeError("C-MZ1 arbiter: invalid dt or tolerance");
  const lanes = Object.keys(problem.approaches).sort(byCodeUnit);
  const seen = new Set();
  const queues = lanes.map(lane => problem.approaches[lane].map(body => {
    if (seen.has(body.id)) throw new RangeError(`C-MZ1 arbiter: duplicate body ${body.id}`);
    seen.add(body.id);
    if (body.approach !== undefined && body.approach !== lane) throw new RangeError(`C-MZ1 arbiter: ${body.id} listed under ${lane}, approach ${body.approach}`);
    if (!Number.isFinite(body.sigma) && body.sigma !== -Infinity) throw new RangeError(`C-MZ1 arbiter: ${body.id} has no sigma`);
    return body;
  }));
  // kappa and the prefix closure
  const prefixClosed = [];
  const closedPrefix = {};
  const info = new Map();
  for (const [a, queue] of queues.entries()) {
    let arrivalAhead = -Infinity, lastCommitted = -1;
    const rows = queue.map(body => {
      const lock = lockDomain ? lockFor(lockDomain, body.id, problem.target) : null;
      const raw = Math.min(body.line ?? body.sigma, body.sigma);
      const line = clampHeldLine(lock, raw);
      const kappa = lineReachable({ front: body.front, speed: body.speed, capability: body.capability, line, dt, tolerance }) ? 0 : 1;
      const own = body.arrival ?? arrivalStep({ front: body.front, speed: body.speed, cruise: body.cruise ?? 10, acceleration: body.acceleration ?? 0, seamFront: body.seamFront, dt });
      arrivalAhead = Math.max(arrivalAhead, own);
      return { body, approach: a, lock, line, kappa, key: { id: body.id, requestTick: body.requestTick ?? 0, arrival: arrivalAhead,
        commitment: body.commitment || commitmentsFromLocks.has(body.id) ? 1 : 0 } };
    });
    let lastClosed = -1;
    rows.forEach((row, index) => {
      if (row.kappa === 1) lastCommitted = index;
      if (row.kappa === 1 || row.key.commitment === 1) lastClosed = index;
    });
    rows.forEach((row, index) => {
      row.committed = index <= lastCommitted;
      if (row.committed && row.kappa === 0) prefixClosed.push(row.body.id);
      info.set(row.body.id, row);
    });
    // rev 4 (5.4): the closed prefix C_a = the bodies up to the last committed OR class-1 body (the tier-2/3 enumeration domain; diagnostic `arbitration.prefix`)
    if (lastClosed >= 0) closedPrefix[lanes[a]] = Object.freeze(rows.slice(0, lastClosed + 1).map(row => row.body.id));
    queues[a] = rows;
  }
  // K8 obstructors (only bodies of this problem count)
  for (const row of info.values()) {
    row.obstructors = (row.body.obstructedBy ?? []).filter(id => info.has(id)).sort(byCodeUnit);
    row.after = [];
  }
  // rev 4.1 (2.3): order edges [h, i] of earlier rounds (h before i) are lower bounds: only orders extending E_R. An edge naming a body that is not in the problem
  // (cleared, gone) is dropped: it constrains nothing that remains.
  for (const edge of problem.edges ?? []) {
    if (!Array.isArray(edge) || edge.length !== 2 || typeof edge[0] !== "string" || typeof edge[1] !== "string") throw new TypeError("C-MZ1 arbiter: an order edge is [h, i]");
    const [h, i] = edge;
    if (info.has(h) && info.has(i) && !info.get(i).after.includes(h)) info.get(i).after.push(h);
  }
  for (const row of info.values()) row.after.sort(byCodeUnit);
  return { lanes, queues, info, prefixClosed: prefixClosed.sort(byCodeUnit), closedPrefix: Object.freeze(closedPrefix) };
}

/**
 * The tier-1 action of the head `row` placed after `placed` (ids in pi, in order) with the previous approach `last`, or null when infeasible.
 * Exported for the brute-force cross-check only through `tier1PlanFeasible`.
 */
function placement(row, placedIds, info, last) {
  for (const id of row.obstructors) if (!placedIds.has(id)) return null; // K8: i is never placed before an obstructor
  for (const id of row.after) if (!placedIds.has(id)) return null; // rev 4.1: the order extends E_R
  const predecessors = [];
  for (const id of placedIds) {
    const other = info.get(id);
    if (other.approach !== row.approach && !other.body.cleared) predecessors.push(id);
  }
  predecessors.sort(byCodeUnit);
  const follower = last === row.approach;
  const action = follower || !predecessors.length ? { action: "P", line: null, predecessors: [] } : { action: "Y", line: row.line, predecessors };
  if (action.action === "Y" && (row.committed || row.kappa === 1)) return null; // a committed (or prefix-closed) body cannot yield
  if (row.lock && !admits(row.lock, action)) return null;
  return action;
}

/**
 * Tier 1 (5.3, 5.4): the lexicographically best robust plan of a region problem. `locks` (optional) is the active lock list (the locked domain).
 * Returns { status: "plan" | "none" | "unknown", order, plan: [{ id, target, action, line, predecessors }], prefixClosed, states, reason? } (frozen).
 */
export function tier1(problem, { locks = null, budget = problem.budget ?? DEFAULT_BUDGET } = {}) {
  const commitments = new Set(locks ? passageCommitments(locks, problem.target) : []);
  const { lanes, queues, info, prefixClosed, closedPrefix } = prepare(problem, locks, commitments);
  const diagnostics = Object.freeze({ "arbitration.prefix": closedPrefix });
  const A = lanes.length;
  const sizes = queues.map(queue => queue.length);
  let stateCount = A + 1;
  for (const size of sizes) stateCount *= size + 1;
  if (!(stateCount <= budget)) {
    return Object.freeze({ status: "unknown", code: "merge_arbitration_unknown", order: [], plan: [], prefixClosed, diagnostics, states: stateCount, reason: "state budget" });
  }
  const total = sizes.reduce((sum, size) => sum + size, 0);
  // feasible completion from (k vector, last approach); the placed set is the first k_b of every queue
  const memo = new Map();
  const placedOf = k => new Set(k.flatMap((count, b) => queues[b].slice(0, count).map(row => row.body.id)));
  function feasible(k, last) {
    const placedCount = k.reduce((sum, count) => sum + count, 0);
    if (placedCount === total) return true;
    const key = `${k.join(",")}|${last}`;
    if (memo.has(key)) return memo.get(key);
    const placedIds = placedOf(k);
    let result = false;
    for (let a = 0; a < A && !result; a++) {
      if (k[a] === sizes[a]) continue;
      const row = queues[a][k[a]];
      if (!placement(row, placedIds, info, last)) continue;
      const next = [...k];
      next[a]++;
      result = feasible(next, a);
    }
    memo.set(key, result);
    return result;
  }
  const start = sizes.map(() => 0);
  if (!feasible(start, -1)) {
    const edged = [...info.values()].some(row => row.after.length);
    return Object.freeze({ status: "none", order: [], plan: [], prefixClosed, diagnostics, states: memo.size,
      reason: mutualObstruction(info) ? "mutual obstruction" : edged && feasibleWithoutEdges(problem, locks, budget) ? "order edges" : "no robust order" });
  }
  // greedy by the R2 key with K8 promotion
  const k = [...start], order = [], plan = [];
  let last = -1;
  while (order.length < total) {
    const placedIds = placedOf(k);
    const heads = [];
    for (let a = 0; a < A; a++) if (k[a] < sizes[a]) heads.push(queues[a][k[a]]);
    // K8: a head that obstructs another head takes the key just above it (for this placement only)
    const effective = new Map(heads.map(row => [row.body.id, row.key]));
    for (const row of heads) for (const id of row.obstructors) {
      if (!effective.has(id)) continue;
      const promoted = { ...row.key, id: row.key.id, promotedFor: row.body.id };
      if (compareKeys(promoted, effective.get(id)) < 0) effective.set(id, { ...promoted, before: true });
    }
    const ranked = heads.toSorted((x, y) => {
      const kx = effective.get(x.body.id), ky = effective.get(y.body.id);
      const base = compareKeys({ ...kx, id: kx.promotedFor ?? kx.id }, { ...ky, id: ky.promotedFor ?? ky.id });
      if (base !== 0) return base;
      return (ky.before ? 1 : 0) - (kx.before ? 1 : 0) || byCodeUnit(x.body.id, y.body.id);
    });
    let chosen = null;
    for (const row of ranked) {
      const action = placement(row, placedIds, info, last);
      if (!action) continue;
      const next = [...k];
      next[row.approach]++;
      if (!feasible(next, row.approach)) continue;
      chosen = { row, action };
      break;
    }
    if (!chosen) throw new Error("C-MZ1 arbiter: a feasible state has no feasible successor (DP defect)");
    k[chosen.row.approach]++;
    last = chosen.row.approach;
    order.push(chosen.row.body.id);
    plan.push(Object.freeze({ id: chosen.row.body.id, target: problem.target, ...chosen.action, predecessors: Object.freeze(chosen.action.predecessors) }));
  }
  // H17 (rev 4.1): whether the order places a tail body (behind the closed prefixes, committed or class 1) before a closed-prefix body
  const closedIds = new Set(Object.values(closedPrefix).flat());
  const lastClosed = order.findLastIndex(id => closedIds.has(id));
  const interleaved = order.slice(0, Math.max(0, lastClosed)).filter(id => !closedIds.has(id));
  return Object.freeze({ status: "plan", order: Object.freeze(order), plan: Object.freeze(plan), prefixClosed,
    diagnostics: Object.freeze({ ...diagnostics, "arbitration.tail": Object.freeze({ interleaved: Object.freeze(interleaved) }) }), states: memo.size });
}

function feasibleWithoutEdges(problem, locks, budget) {
  return tier1({ ...problem, edges: [] }, { locks, budget }).status === "plan";
}

/**
 * Rev 4.1 (2.3): the defensive intra-region wait-for check after the loop. `plan` rows { id, predecessors } of one region (target): i waits for every p of P_i. A cycle is
 * a design defect: returns { code: "merge_standoff", target, cycle (the ids on it, smallest first, in wait order) } and throws under JUNCTION_G27_INVARIANTS=throw;
 * null when the graph is acyclic.
 */
export function intraRegionRing(plan, target) {
  const waits = new Map(plan.map(row => [row.id, [...(row.predecessors ?? [])].sort(byCodeUnit)]));
  const state = new Map(), stack = [];
  let cycle = null;
  const visit = id => {
    state.set(id, 1);
    stack.push(id);
    for (const next of waits.get(id) ?? []) {
      if (!waits.has(next) || cycle) continue;
      if (state.get(next) === 1) { cycle = stack.slice(stack.indexOf(next)); return; }
      if (!state.has(next)) visit(next);
      if (cycle) return;
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of [...waits.keys()].sort(byCodeUnit)) if (!state.has(id) && !cycle) visit(id);
  if (!cycle) return null;
  const start = cycle.indexOf([...cycle].sort(byCodeUnit)[0]);
  const ring = [...cycle.slice(start), ...cycle.slice(0, start)];
  const report = Object.freeze({ code: "merge_standoff", target, cycle: Object.freeze(ring) });
  if (invariantMode() === "throw") throw new Error(`C-MZ1 merge_standoff on ${target}: intra-region wait-for cycle ${ring.join(", ")}`);
  return report;
}

function mutualObstruction(info) {
  for (const row of info.values()) for (const id of row.obstructors) if (info.get(id)?.obstructors.includes(row.body.id)) return true;
  return false;
}

/**
 * Brute force (5.4 cross-check): every FIFO-consistent order x every action of A per body (P, Y at sigma or `extraLines` metres before it, Y_B, B), each order searched
 * depth-first over the positions; a prefix is dropped as soon as its last placement breaks a tier-1 rule (the rules depend on the prefix only, so no feasible plan is
 * lost). The rules are coded from the spec text independently of tier1's `placement` (physical reading: a body held by a yield, or behind a held body of its lane, must be
 * able to stop before sigma). The best plan by (pi keys position by position, then action progress). Over `budget` search nodes -> "unknown".
 */
export function bruteForceTier1(problem, { locks = null, budget = 5_000_000, extraLines = [] } = {}) {
  const commitments = new Set(locks ? passageCommitments(locks, problem.target) : []);
  const { lanes, queues, info } = prepare(problem, locks, commitments);
  const A = lanes.length, total = queues.reduce((sum, queue) => sum + queue.length, 0);
  let best = null, nodes = 0;
  const progress = action => action.action === "P" ? [0, 0] : action.action === "Y" ? [1, -action.line] : action.action === "Y_B" ? [2, 0] : [3, 0];
  const orders = [];
  (function interleave(k, prefix) {
    if (orders.length > budget) return;
    if (prefix.length === total) { orders.push([...prefix]); return; }
    for (let a = 0; a < A; a++) if (k[a] < queues[a].length) {
      k[a]++;
      prefix.push(queues[a][k[a] - 1]);
      interleave(k, prefix);
      prefix.pop();
      k[a]--;
    }
  })(lanes.map(() => 0), []);
  if (orders.length > budget) return Object.freeze({ status: "unknown", code: "merge_arbitration_unknown", order: [], plan: [], states: orders.length, reason: "candidate budget" });
  for (const order of orders) {
    const position = new Map(order.map((row, index) => [row.body.id, index]));
    const plan = [];
    const search = (index, heldRun, yielded) => {
      if (++nodes > budget) return false;
      if (index === order.length) {
        if (!best || better(order, plan, best, progress)) best = { order, plan: [...plan] };
        return true;
      }
      const row = order[index];
      const options = [{ action: "P" }, ...[0, ...extraLines].map(back => ({ action: "Y", line: row.line - back })), { action: "Y_B" }, { action: "B" }];
      for (const action of options) {
        const placed = checkPosition(order, index, action, row, position, heldRun, yielded);
        if (!placed) continue;
        plan.push(Object.freeze({ id: row.body.id, target: problem.target, ...placed.full, predecessors: Object.freeze(placed.full.predecessors) }));
        const nextYielded = placed.full.action === "Y" ? new Set([...yielded, row.approach]) : yielded;
        if (!search(index + 1, placed.heldRun, nextYielded) && nodes > budget) return false;
        plan.pop();
      }
      return true;
    };
    search(0, false, new Set());
    if (nodes > budget) return Object.freeze({ status: "unknown", code: "merge_arbitration_unknown", order: [], plan: [], states: nodes, reason: "candidate budget" });
  }
  if (!best) return Object.freeze({ status: "none", order: [], plan: [], states: nodes });
  return Object.freeze({ status: "plan", order: Object.freeze(best.order.map(row => row.body.id)), plan: Object.freeze(best.plan), states: nodes });
}

// one placement under the tier-1 rules, coded from the spec text independently of `placement`: returns { full, heldRun } or null
function checkPosition(order, index, action, row, position, heldRun, yielded) {
  const predecessors = order.slice(0, index).filter(other => other.approach !== row.approach && !other.body.cleared).map(other => other.body.id).sort(byCodeUnit);
  const runHead = index === 0 || order[index - 1].approach !== row.approach;
  if (row.obstructors.some(id => position.get(id) > index)) return null; // K8: never before an obstructor
  if (row.after.some(id => position.get(id) > index)) return null; // rev 4.1: orders extend the earlier rounds' edges
  let held = runHead ? false : heldRun;
  if (runHead) {
    if (action.action === "P") { if (predecessors.length) return null; } // tier 1: crossing while a predecessor is uncleared is not robust
    else if (action.action === "Y") {
      if (!predecessors.length) return null; // nothing to yield to
      if (!(action.line <= row.line)) return null; // never past the farthest allowed line (sigma, the held clamp)
      if (!lineReachable({ front: row.body.front, speed: row.body.speed, capability: row.body.capability, line: action.line, dt: 0.1, tolerance: 1e-8 })) return null;
      held = true;
    } else return null; // Y_B and B are tiers 2-3
  } else if (action.action !== "P") return null; // run followers car-follow
  // a held body (a yielding head, or a follower behind it) must be able to stop before sigma; and a committed body can never be behind a body of its lane that yielded
  if (held && row.kappa === 1) return null;
  if (row.kappa === 1 && yielded.has(row.approach)) return null;
  const full = action.action === "Y" ? { action: "Y", line: action.line, predecessors } : { action: "P", line: null, predecessors: [] };
  if (row.lock && !admits(row.lock, full)) return null;
  return { full, heldRun: held };
}

// K8 (5.2 b) in the comparison, coded independently of tier1's greedy: a body j placed at position p while a body i it obstructs is a queue head (every body of i's
// approach ahead of i is placed before p) and unplaced ranks with i's key, just before it (the best such i). Its precedence covers clearing i's path only; j's followers
// keep their own keys, so a follower whose key outranks i's may come before i ("they come after i when i's commitment ranks first"). Adjacency is not required: the first
// brute force (promotion only when j was immediately before i) preferred [j, i, follower] over [j, follower (class 1), i] (random instance 965).
function effectiveKeys(order) {
  return order.map((row, index) => {
    let key = row.key, before = 0;
    for (let later = index + 1; later < order.length; later++) {
      const holder = order[later];
      if (!holder.obstructors.includes(row.body.id)) continue;
      let head = true;
      for (let between = index; between < later && head; between++) if (order[between].approach === holder.approach) head = false;
      if (head && compareKeys(holder.key, key) < 0) { key = holder.key; before = 1; }
    }
    return { key, before };
  });
}
function better(order, plan, best, progress) {
  const mine = effectiveKeys(order), theirs = effectiveKeys(best.order);
  for (let index = 0; index < order.length; index++) {
    const c = compareKeys(mine[index].key, theirs[index].key) || theirs[index].before - mine[index].before;
    if (c !== 0) return c < 0;
  }
  for (let index = 0; index < plan.length; index++) {
    const [ra, la] = progress(plan[index]), [rb, lb] = progress(best.plan[index]);
    if (ra !== rb) return ra < rb;
    if (la !== lb) return la < lb;
  }
  return false;
}

/**
 * Tier 3 (5.5): every FIFO-consistent order of the committed component and every action in {P, Y_B, B} (Y_B for bodies with a predecessor, B for any), selected by
 * (1) the least maximum worst-case normal closing speed over the touching pairs, (2) the latest earliest impact, (3) the R2 order with ties going to B for the
 * lower-ranked body. `evaluate(plan)` -> { maxClosing, earliestImpact } is the caller's (shadow and geometry, wired with tier 2). Over `budget` -> "unknown".
 */
export const HARD_LIMIT = 10_000; // rev 4, H14: candidates per component in tiers 2 and 3

/** The tier-3 candidate count of a component from its queue sizes, before enumerating: M! / prod(m_a!) * 3^M (an upper bound: a body with no predecessor has 2 actions). */
export function tier3CandidateBound(sizes) {
  let count = 1, placed = 0;
  for (const size of sizes) for (let index = 1; index <= size; index++) count = count * ++placed / index;
  return Math.round(count) * 3 ** placed;
}

export function tier3(component, { evaluate, budget = HARD_LIMIT, target }) {
  const lanes = Object.keys(component).sort(byCodeUnit);
  const queues = lanes.map(lane => component[lane]);
  const bound = tier3CandidateBound(queues.map(queue => queue.length));
  if (bound > budget) return Object.freeze({ status: "unknown", code: "merge_arbitration_unknown", plan: [], order: [], candidates: bound, reason: "hard limit (counted before enumerating)" });
  const keyed = new Map(queues.flat().map(body => [body.id, { id: body.id, requestTick: body.requestTick ?? 0, arrival: body.arrival ?? 0, commitment: body.commitment ? 1 : 0 }]));
  const total = queues.reduce((sum, queue) => sum + queue.length, 0);
  let candidates = 0, best = null, over = false;
  const ACTION_RANK = { P: 0, Y_B: 1, B: 2 };
  const consider = (order, actions) => {
    if (++candidates > budget) { over = true; return; }
    const plan = order.map((body, index) => Object.freeze({ id: body.id, target, action: actions[index].action, line: null, predecessors: Object.freeze(actions[index].predecessors) }));
    const { maxClosing, earliestImpact } = evaluate(plan);
    const row = { order, plan, maxClosing, earliestImpact };
    if (!best) { best = row; return; }
    if (maxClosing !== best.maxClosing) { if (maxClosing < best.maxClosing) best = row; return; }
    if (earliestImpact !== best.earliestImpact) { if (earliestImpact > best.earliestImpact) best = row; return; }
    // R2 order, then ties to B for the lower-ranked body: compare positions by key, then actions from the LAST (lowest-ranked) body: more restrictive wins
    for (let index = 0; index < order.length; index++) {
      const c = compareKeys(keyed.get(order[index].id), keyed.get(best.order[index].id));
      if (c !== 0) { if (c < 0) best = row; return; }
    }
    for (let index = order.length - 1; index >= 0; index--) {
      const d = ACTION_RANK[plan[index].action] - ACTION_RANK[best.plan[index].action];
      if (d !== 0) { if (d > 0) best = row; return; }
    }
  };
  (function interleave(k, prefix) {
    if (over) return;
    if (prefix.length === total) {
      const options = prefix.map(({ body, approach }, index) => {
        const predecessors = prefix.slice(0, index).filter(other => other.approach !== approach).map(other => other.body.id).sort(byCodeUnit);
        return predecessors.length ? [{ action: "P", predecessors: [] }, { action: "Y_B", predecessors }, { action: "B", predecessors: [] }] :
          [{ action: "P", predecessors: [] }, { action: "B", predecessors: [] }];
      });
      const choice = prefix.map(() => 0);
      for (;;) {
        consider(prefix.map(row => row.body), choice.map((index, position) => options[position][index]));
        if (over) return;
        let position = 0;
        while (position < prefix.length && ++choice[position] === options[position].length) choice[position++] = 0;
        if (position === prefix.length) break;
      }
      return;
    }
    for (let a = 0; a < queues.length; a++) if (k[a] < queues[a].length) {
      k[a]++;
      prefix.push({ body: queues[a][k[a] - 1], approach: a });
      interleave(k, prefix);
      prefix.pop();
      k[a]--;
    }
  })(lanes.map(() => 0), []);
  if (over) return Object.freeze({ status: "unknown", code: "merge_arbitration_unknown", plan: [], order: [], candidates, reason: "candidate budget" });
  return Object.freeze({ status: "plan", order: Object.freeze(best.order.map(body => body.id)), plan: Object.freeze(best.plan), candidates, bound, maxClosing: best.maxClosing,
    earliestImpact: best.earliestImpact });
}

/**
 * One region's tier-1 arbitration with locks (5.4, 5.6): the locked domain first; if it has no tier-1 plan, the region's locks are relaxed for the step and the search reruns
 * over the full A; the chosen plan is committed once. `facts` = corridor-merge-locks facts ({ isInvolved, hasCleared, reopened?, relaxed? }).
 * Returns { status, tier: 1 | null, plan, order, relaxed, locks (after commit; unchanged when there is no plan), prefixClosed }.
 */
export function arbitrateRegion(problem, { previousLocks = [], facts, tick, budget } = {}) {
  const active = activeLocks(previousLocks, facts);
  const ids = Object.values(problem.approaches).flat().map(body => body.id);
  const regionLocks = active.filter(lock => lock.target === problem.target);
  let result = tier1(problem, { locks: regionLocks, budget });
  let relaxed = false;
  if (result.status === "none" && regionLocks.length) {
    relaxed = true;
    result = tier1(problem, { locks: relaxComponent(regionLocks, ids), budget });
  }
  if (result.status !== "plan") return Object.freeze({ status: result.status, code: result.code, tier: null, plan: [], order: [], relaxed, locks: previousLocks,
    prefixClosed: result.prefixClosed ?? [], diagnostics: result.diagnostics, reason: result.reason });
  const locks = commitLocks(previousLocks, { tick, plans: result.plan, ...facts, relaxed: new Set([...(facts.relaxed ?? []), ...(relaxed ? ids : [])]) });
  // rev 4.1 (2.3): the committed wait-for graph of this region (the locks' predecessor sets) is checked for a ring (reported; thrown under the invariants flag)
  const standoff = intraRegionRing(locks.filter(lock => lock.target === problem.target), problem.target);
  return Object.freeze({ status: "plan", tier: 1, plan: result.plan, order: result.order, relaxed, locks, prefixClosed: result.prefixClosed, diagnostics: result.diagnostics,
    standoff });
}

export { compareRestrictiveness };
