// Independent reference implementations of the v0.8 node model (register row K-416, plan task T6). Nothing here calls or mirrors the C++ code:
//   solveNodeAlgorithm  the solution algorithm of Corthout (2012) section 4.3 transcribed into a recursive function over plain arrays;
//   solveNodeFixedPoint the same model written as its defining fixed point (a reduction factor per exit, found by bisection and
//                       Gauss-Seidel sweeps from alpha = infinity downwards), a different algorithm from the combinatorial one;
// plus deliberately wrong variants (negative controls) and the invariant checks the tests apply to every node.
// Rule (the "Tampere-like" class, see native/core/macro/node_model.h): oriented priority P_ij = f_ij p_i, one reduction factor per exit,
// all flows of one approach keep the turning fractions (FIFO), approaches below their share pass their whole demand.
//
// Input shape: { demand: S[], supply: R[], turning: f[i][j], priority: p[] }; output { in_flow, out_flow, alpha } (alpha_j = 1 when the exit
// never binds a supply-constrained approach).

const sum = values => values.reduce((a, b) => a + b, 0);
const outFlows = (turning, q, nOut) => Array.from({ length: nOut }, (_, j) => sum(q.map((qi, i) => turning[i][j] * qi)));

export function solveNodeAlgorithm({ demand, supply, turning, priority }) {
  const nIn = demand.length;
  const nOut = supply.length;
  const q = new Array(nIn).fill(null);
  const alphaOut = new Array(nOut).fill(1);
  const step = (open, reduced) => {
    if (open.length === 0) return;
    // Reduction factor of every exit that still has an open approach.
    const alphas = reduced.map((r, j) => {
      const share = sum(open.map(i => turning[i][j] * priority[i]));
      return share > 0 ? Math.max(0, r) / share : Infinity;
    });
    let jStar = 0;
    alphas.forEach((a, j) => { if (a < alphas[jStar]) jStar = j; });
    const feeding = open.filter(i => turning[i][jStar] > 0);
    const demandLimited = feeding.filter(i => demand[i] <= alphas[jStar] * priority[i]);
    const fixedNow = demandLimited.length ? demandLimited : feeding;
    for (const i of fixedNow) q[i] = demandLimited.length ? demand[i] : Math.min(demand[i], alphas[jStar] * priority[i]);
    if (!demandLimited.length) alphaOut[jStar] = alphas[jStar];
    const reducedNext = reduced.map((r, j) => r - sum(fixedNow.map(i => turning[i][j] * q[i])));
    step(open.filter(i => !fixedNow.includes(i)), reducedNext);
  };
  step(demand.map((_, i) => i), supply.slice());
  return { in_flow: q, out_flow: outFlows(turning, q, nOut), alpha: alphaOut };
}

export function solveNodeFixedPoint({ demand, supply, turning, priority }) {
  const nIn = demand.length;
  const nOut = supply.length;
  const alpha = new Array(nOut).fill(Infinity);
  const flowThrough = (j, a) => sum(demand.map((s, i) => {
    if (!(turning[i][j] > 0)) return 0;
    let cap = a;
    for (let other = 0; other < nOut; other += 1) if (other !== j && turning[i][other] > 0) cap = Math.min(cap, alpha[other]);
    return turning[i][j] * Math.min(s, priority[i] * cap);
  }));
  for (let sweep = 0; sweep < 20000; sweep += 1) {
    let change = 0;
    for (let j = 0; j < nOut; j += 1) {
      let next = Infinity;
      if (flowThrough(j, Infinity) > supply[j]) {
        let lo = 0;
        let hi = Math.max(...demand.map((s, i) => s / priority[i])) * 1.0000001 + 1e-300;
        for (let n = 0; n < 200; n += 1) {
          const mid = (lo + hi) / 2;
          if (flowThrough(j, mid) <= supply[j]) lo = mid; else hi = mid;
        }
        next = (lo + hi) / 2;
      }
      const delta = Number.isFinite(next) && Number.isFinite(alpha[j]) ? Math.abs(next - alpha[j]) : next === alpha[j] ? 0 : Infinity;
      change = Math.max(change, delta);
      alpha[j] = next;
    }
    if (change < 1e-16) break;
  }
  const q = demand.map((s, i) => {
    let cap = Infinity;
    for (let j = 0; j < nOut; j += 1) if (turning[i][j] > 0) cap = Math.min(cap, alpha[j]);
    return Math.min(s, priority[i] * cap);
  });
  return { in_flow: q, out_flow: outFlows(turning, q, nOut), alpha: alpha.map(a => (Number.isFinite(a) ? a : 1)) };
}

// ---- Negative controls: each is a plausible wrong rule that the tests must reject. ----

// Without FIFO: every (approach, exit) pair is its own commodity, an exit that is full only cuts its own commodity. Violates "all flows of
// one approach keep the turning fractions" (out flows are no longer f times the approach flow).
export function solveNodeNoFifo({ demand, supply, turning, priority }) {
  const nIn = demand.length;
  const nOut = supply.length;
  const perExit = Array.from({ length: nOut }, () => new Array(nIn).fill(0));
  for (let j = 0; j < nOut; j += 1) {
    // Single-exit sub-problem with the commodity demands f_ij S_i, shared in the ratio of the priorities by water filling.
    const wants = demand.map((s, i) => turning[i][j] * s);
    const weights = priority.map((p, i) => (turning[i][j] > 0 ? p : 0));
    let left = supply[j];
    let open = wants.map((_, i) => i).filter(i => weights[i] > 0);
    while (open.length) {
      const a = left / sum(open.map(i => weights[i]));
      const done = open.filter(i => wants[i] <= a * weights[i]);
      if (!done.length) { open.forEach(i => { perExit[j][i] = a * weights[i]; }); break; }
      done.forEach(i => { perExit[j][i] = wants[i]; left -= wants[i]; });
      open = open.filter(i => !done.includes(i));
    }
  }
  const out = perExit.map(row => sum(row));
  const q = demand.map((_, i) => sum(perExit.map(row => row[i])));
  return { in_flow: q, out_flow: out, alpha: new Array(nOut).fill(1) };
}

// Shares in the ratio of the demands instead of the priorities (the oriented-capacity rule replaced by a demand-proportional one).
export function solveNodeDemandProportional(input) {
  return solveNodeAlgorithm({ ...input, priority: input.demand.map(s => Math.max(s, 1e-300)) });
}

// Skips the demand-constrained check (step 4a): an approach below its share is cut to the share-based value anyway when the exit binds.
export function solveNodeNoDemandCheck({ demand, supply, turning, priority }) {
  const nOut = supply.length;
  const alphas = supply.map((r, j) => {
    const share = sum(priority.map((p, i) => turning[i][j] * p));
    return share > 0 ? r / share : Infinity;
  });
  const q = demand.map((s, i) => {
    let cap = Infinity;
    for (let j = 0; j < nOut; j += 1) if (turning[i][j] > 0) cap = Math.min(cap, alphas[j]);
    return Math.min(s, priority[i] * cap);
  });
  return { in_flow: q, out_flow: outFlows(turning, q, nOut), alpha: alphas.map(a => (Number.isFinite(a) && a < 1 ? a : 1)) };
}

// ---- Invariants ----

// Returns a list of violated invariants (empty = all hold). `tol` is absolute in the flow unit of the input.
export function nodeViolations({ demand, supply, turning, priority }, result, tol) {
  const problems = [];
  const q = result.in_flow;
  const out = result.out_flow;
  q.forEach((qi, i) => {
    if (!Number.isFinite(qi)) problems.push(`in flow ${i} is not finite`);
    else if (qi < -tol || qi > demand[i] + tol) problems.push(`in flow ${i} = ${qi} outside [0, demand ${demand[i]}]`);
  });
  out.forEach((oj, j) => {
    if (!Number.isFinite(oj)) problems.push(`out flow ${j} is not finite`);
    else if (oj > supply[j] + tol) problems.push(`out flow ${j} = ${oj} above supply ${supply[j]}`);
  });
  if (Math.abs(sum(q) - sum(out)) > tol) problems.push(`sum in ${sum(q)} != sum out ${sum(out)}`);
  // FIFO: the flows of one approach keep the turning fractions, so out_j = sum_i f_ij q_i.
  const expected = outFlows(turning, q, supply.length);
  expected.forEach((e, j) => { if (Math.abs(e - out[j]) > tol) problems.push(`out flow ${j} is not sum f q (FIFO)`); });
  // When no exit is over-subscribed by the demands, every approach passes its whole demand.
  const wanted = outFlows(turning, demand, supply.length);
  if (wanted.every((w, j) => w <= supply[j])) demand.forEach((s, i) => { if (Math.abs(q[i] - s) > tol) problems.push(`approach ${i} is cut although no supply binds`); });
  // Maximality: an approach below its demand feeds at least one exit that is full.
  q.forEach((qi, i) => {
    if (qi < demand[i] - tol && !supply.some((r, j) => turning[i][j] > 0 && out[j] >= r - 1e-9 * Math.max(1, r))) {
      problems.push(`approach ${i} is cut but none of its exits is full (maximality)`);
    }
  });
  return problems;
}

// Merge share rule (one exit): when the supply binds and every approach has at least its share of it, the flows are in the priority ratio.
// Returns null when the rule does not apply to this node, otherwise the list of violations.
export function mergeShareViolations({ demand, supply, turning, priority }, result, shareTol) {
  if (supply.length !== 1 || !turning.every(row => row[0] === 1)) return null;
  const R = supply[0];
  const totalPriority = sum(priority);
  if (!(sum(demand) > R)) return null;
  if (!demand.every((s, i) => s >= (R * priority[i]) / totalPriority)) return null;
  return result.in_flow.flatMap((qi, i) => (Math.abs(qi - (R * priority[i]) / totalPriority) > shareTol ? [`approach ${i}: ${qi} vs share ${(R * priority[i]) / totalPriority}`] : []));
}

// Deterministic PRNG (mulberry32) for the random-node ensemble.
export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
