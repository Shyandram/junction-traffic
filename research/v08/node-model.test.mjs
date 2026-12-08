// v0.8 T6: the Tampere-like node model of the C++ macro library against hand calculations (research/v08/node-examples.json, written by T1),
// the published 4 x 4 example of Corthout (2012), two independent reference implementations and the invariants of register row K-416.
// Needs JUNCTION_MACRO_CLI (skipped when unset). Tolerances come from research/v08/tolerances.json only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FD_K400 } from "./ctm-analytic.mjs";
import {
  mergeShareViolations, mulberry32, nodeViolations, solveNodeAlgorithm, solveNodeDemandProportional, solveNodeFixedPoint, solveNodeNoDemandCheck,
  solveNodeNoFifo,
} from "./node-model-oracle.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sha256 = text => createHash("sha256").update(text).digest("hex");
const tolText = readFileSync(join(here, "tolerances.json"), "utf8");
const lock = JSON.parse(readFileSync(join(here, "tolerance-lock.json"), "utf8"));
const examplesText = readFileSync(join(here, "node-examples.json"), "utf8");
const tol = JSON.parse(tolText).node;
const examples = JSON.parse(examplesText);
const macroCli = process.env.JUNCTION_MACRO_CLI;
const cliTest = (name, body) => test(name, { skip: macroCli ? false : "JUNCTION_MACRO_CLI is not set" }, body);

const runCli = (mode, body) => spawnSync(macroCli, [mode, "-"], { input: typeof body === "string" ? body : JSON.stringify(body), encoding: "utf8", maxBuffer: 1 << 28 });
const solveBatch = nodes => {
  const run = runCli("node", { schema: "junction-macro-node-v1", nodes });
  assert.equal(run.status, 0, `junction_macro_cli node failed: ${run.stderr}`);
  const doc = JSON.parse(run.stdout);
  assert.equal(doc.results.length, nodes.length);
  return doc.results;
};
const solveOne = node => solveBatch([node])[0];
const runNetwork = body => {
  const run = runCli("network", body);
  assert.equal(run.status, 0, `junction_macro_cli network failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
};
const sum = values => values.reduce((a, b) => a + b, 0);
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b} (diff ${Math.abs(a - b)}, allowed ${eps})`);
const nearAll = (a, b, eps, what) => { assert.equal(a.length, b.length, `${what}: length`); a.forEach((x, i) => near(x, b[i], eps, `${what}[${i}]`)); };
// Hand example input in the batch format: the priority of an approach is its capacity (oriented capacity proportional).
const asNode = ({ capacity_C, turning_f, supply_R }, demand_S) => ({ demand: demand_S, supply: supply_R, turning: turning_f, priority: capacity_C });

test("v08 node: the tolerance and example files match their locks", () => {
  assert.equal(sha256(tolText), lock.sha256);
  assert.equal(sha256(examplesText), lock.also_locked["node-examples.json"]);
  assert.equal(tol.random_nodes, 10000);
  assert.equal(tol.seed, 1);
});

cliTest("v08 node: a simple link (one in, one out) gives min(demand, supply)", () => {
  const cases = [[0.3, 0.5], [0.5, 0.3], [0.4, 0.4], [0, 0.2], [0.2, 0], [0, 0]];
  const results = solveBatch(cases.map(([s, r]) => ({ demand: [s], supply: [r], turning: [[1]], priority: [1] })));
  results.forEach((result, k) => {
    const [s, r] = cases[k];
    near(result.in_flow[0], Math.min(s, r), tol.tol, `in ${k}`);
    near(result.out_flow[0], Math.min(s, r), tol.tol, `out ${k}`);
  });
});

cliTest("v08 node: on a merge with the supply binding the flows are proportional to the priorities within 1e-9, and an approach whose demand is below its share passes its full demand and the rest goes to the other", () => {
  const n1 = examples.examples.find(e => e.id === "N1-merge-restricted");
  for (const c of n1.cases) {
    const result = solveOne(asNode(n1.input, c.demand_S));
    nearAll(result.in_flow, c.result.in_flow, examples.tolerance_abs_veh_per_h, `${c.name} in_flow`);
    nearAll(result.out_flow, c.result.out_flow, examples.tolerance_abs_veh_per_h, `${c.name} out_flow`);
    nearAll(result.alpha, c.result.a, 1e-12, `${c.name} alpha`);
    if (c.conditional_share_rule_applies) {
      // Both demands are at least their share: the flows are in the ratio of the capacities 2000 : 1000.
      near(result.in_flow[0] / result.in_flow[1], 2000 / 1000, tol.share_tol, "share ratio");
    } else {
      // Approach 2 is below its share 600: it passes its whole demand 400, approach 1 takes the rest of the supply.
      near(result.in_flow[1], c.demand_S[1], tol.tol * 1e3, "demand-limited approach passes its demand");
      near(result.in_flow[0], n1.input.supply_R[0] - c.demand_S[1], examples.tolerance_abs_veh_per_h, "the other approach takes the rest");
    }
  }
});

cliTest("v08 node: on a diverge with one exit blocked the flow into every exit is reduced in proportion (FIFO), and the oracle agrees", () => {
  const n2 = examples.examples.find(e => e.id === "N2-diverge-fifo");
  const node = asNode(n2.input, n2.input.demand_S);
  const result = solveOne(node);
  nearAll(result.in_flow, n2.result.in_flow, examples.tolerance_abs_veh_per_h, "in_flow");
  nearAll(result.out_flow, n2.result.out_flow, examples.tolerance_abs_veh_per_h, "out_flow");
  nearAll(result.alpha, n2.result.a, 1e-12, "alpha");
  // FIFO: exit 1 is free, yet it gets 0.7 of the cut flow, not 0.7 of the demand.
  assert.ok(result.out_flow[0] < 0.7 * n2.input.demand_S[0] - 100);
  near(result.out_flow[0] / result.out_flow[1], 0.7 / 0.3, 1e-9, "out flows keep the turning ratio");
  for (const oracle of [solveNodeAlgorithm, solveNodeFixedPoint]) {
    const reference = oracle(node);
    nearAll(result.in_flow, reference.in_flow, 1e-9, "oracle in_flow");
    nearAll(result.out_flow, reference.out_flow, 1e-9, "oracle out_flow");
  }
  // Negative control: the same node without FIFO sends the free exit its whole share and fails the FIFO check.
  const noFifo = solveNodeNoFifo(node);
  assert.ok(noFifo.out_flow[0] > result.out_flow[0] + 100, "the no-FIFO control must pass more to the free exit");
  assert.ok(nodeViolations(node, noFifo, 1e-6).some(p => /FIFO/.test(p)), "the checks must reject the no-FIFO control");
  assert.deepEqual(nodeViolations(node, result, 1e-9), []);
});

cliTest("v08 node: when no supply binds, every in flow equals its demand", () => {
  const node = { demand: [0.2, 0.3, 0.1], supply: [0.6, 0.4], turning: [[0.5, 0.5], [1, 0], [0, 1]], priority: [0.5, 0.5, 0.5] };
  const result = solveOne(node);
  nearAll(result.in_flow, node.demand, tol.tol, "in_flow");
  nearAll(result.alpha, [1, 1], 0, "alpha");
});

cliTest("v08 node: with a supply of zero on an exit the flow towards that exit is zero", () => {
  // Exit 2 is closed. Approach 1 feeds it (FIFO blocks the whole approach), approach 2 does not and keeps its flow.
  const node = { demand: [0.3, 0.25], supply: [0.5, 0], turning: [[0.6, 0.4], [1, 0]], priority: [0.5, 0.5] };
  const result = solveOne(node);
  near(result.out_flow[1], 0, tol.tol, "flow into the closed exit");
  near(result.in_flow[0], 0, tol.tol, "the FIFO approach feeding the closed exit is blocked");
  near(result.in_flow[1], 0.25, tol.tol, "the approach that does not feed it is not blocked");
  assert.deepEqual(nodeViolations(node, result, tol.tol), []);
});

function randomNode(rng) {
  const nIn = 1 + Math.floor(rng() * tol.max_incoming);
  const nOut = 1 + Math.floor(rng() * tol.max_outgoing);
  const capacity = Array.from({ length: nIn }, () => 0.15 + 0.6 * rng());
  const demand = capacity.map(c => (rng() < 0.15 ? 0 : c * (rng() < 0.5 ? 1 : rng())));
  const turning = Array.from({ length: nIn }, () => {
    const raw = Array.from({ length: nOut }, () => (rng() < 0.3 ? 0 : rng() + 0.01));
    if (sum(raw) === 0) raw[Math.floor(rng() * nOut)] = 1;
    const total = sum(raw);
    return raw.map(x => x / total);
  });
  const inflowToExit = Array.from({ length: nOut }, (_, j) => sum(demand.map((s, i) => turning[i][j] * s)));
  // Supply: sometimes plentiful, sometimes a fraction of what the exit is asked for, sometimes zero.
  const supply = inflowToExit.map(w => {
    const u = rng();
    return u < 0.1 ? 0 : u < 0.35 ? w * 1.5 + 0.05 : w * rng() + 0.001;
  });
  return { demand, supply, turning, priority: capacity };
}
const permute = (values, order) => order.map(index => values[index]);
const shuffled = (n, rng) => {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) { const k = Math.floor(rng() * (i + 1)); [order[i], order[k]] = [order[k], order[i]]; }
  return order;
};

cliTest("v08 node: 10000 random nodes (seed 1, 1 to 3 in, 1 to 3 out, random turning rows that sum to 1) satisfy the invariants: 0 <= in flow <= demand, out flow <= supply, sum in = sum out, no NaN, and the result does not depend on the order of the approaches; the merge share rule is asserted only for nodes in which every approach's demand is at least its share (conditional, M4)", () => {
  const rng = mulberry32(tol.seed);
  const nodes = Array.from({ length: tol.random_nodes }, () => randomNode(rng));
  const results = solveBatch(nodes);
  let merges = 0;
  let binding = 0;
  results.forEach((result, k) => {
    const problems = nodeViolations(nodes[k], result, tol.tol);
    assert.deepEqual(problems, [], `node ${k}: ${problems.join("; ")}`);
    const share = mergeShareViolations(nodes[k], result, tol.share_tol);
    if (share !== null) { merges += 1; assert.deepEqual(share, [], `node ${k}: merge share`); }
    if (nodes[k].supply.some((r, j) => result.out_flow[j] >= r - 1e-12 && sum(nodes[k].demand.map((s, i) => nodes[k].turning[i][j] * s)) > r)) binding += 1;
  });
  // The ensemble must exercise the conditional rule and the binding case, otherwise the assertions above are vacuous.
  assert.ok(merges >= 100, `only ${merges} nodes exercised the conditional merge share rule`);
  assert.ok(binding >= 2000, `only ${binding} nodes had a binding supply`);
  // Order independence: permute the approaches and the exits of every node and compare.
  const prng = mulberry32(tol.seed + 1);
  const permutedNodes = [];
  const orders = [];
  for (const node of nodes) {
    const inOrder = shuffled(node.demand.length, prng);
    const outOrder = shuffled(node.supply.length, prng);
    orders.push({ inOrder, outOrder });
    permutedNodes.push({
      demand: permute(node.demand, inOrder), supply: permute(node.supply, outOrder), priority: permute(node.priority, inOrder),
      turning: inOrder.map(i => permute(node.turning[i], outOrder)),
    });
  }
  solveBatch(permutedNodes).forEach((result, k) => {
    nearAll(result.in_flow, permute(results[k].in_flow, orders[k].inOrder), tol.tol, `node ${k} in_flow under permutation`);
    nearAll(result.out_flow, permute(results[k].out_flow, orders[k].outOrder), tol.tol, `node ${k} out_flow under permutation`);
  });
});

cliTest("v08 node: a general 2-in 2-out node agrees with the oracle", () => {
  const n3 = examples.examples.find(e => e.id === "N3-two-in-two-out");
  const node = asNode(n3.input, n3.input.demand_S);
  const result = solveOne(node);
  nearAll(result.in_flow, n3.result.in_flow, examples.tolerance_abs_veh_per_h, "hand in_flow");
  nearAll(result.out_flow, n3.result.out_flow, examples.tolerance_abs_veh_per_h, "hand out_flow");
  nearAll(result.alpha, n3.result.a, 1e-12, "hand alpha");
  for (const oracle of [solveNodeAlgorithm, solveNodeFixedPoint]) {
    const reference = oracle(node);
    nearAll(result.in_flow, reference.in_flow, 1e-9, "oracle in_flow");
    nearAll(result.out_flow, reference.out_flow, 1e-9, "oracle out_flow");
  }
  // The same on 2000 random 2 x 2 nodes against both oracles (flows in veh/s, tolerance 1e-9 because of the bisection oracle).
  const rng = mulberry32(tol.seed + 2);
  const nodes = [];
  while (nodes.length < 2000) { const node = randomNode(rng); if (node.demand.length === 2 && node.supply.length === 2) nodes.push(node); }
  const results = solveBatch(nodes);
  results.forEach((result, k) => {
    const algorithm = solveNodeAlgorithm(nodes[k]);
    nearAll(result.in_flow, algorithm.in_flow, tol.tol, `node ${k} algorithm in_flow`);
    const fixedPoint = solveNodeFixedPoint(nodes[k]);
    nearAll(result.in_flow, fixedPoint.in_flow, 1e-9, `node ${k} fixed-point in_flow`);
  });
});

cliTest("v08 node: the published 4-in 4-out example of Corthout (2012, tables 4-1 to 4-4) is reproduced within the registered tolerance", () => {
  const n4 = examples.examples.find(e => e.id === "N4-published-4x4");
  const node = asNode(n4.input, n4.input.demand_S);
  const result = solveOne(node);
  nearAll(result.in_flow, n4.result.in_flow, tol.published_example_tol_veh_per_h, "in_flow vs the printed table");
  near(result.alpha[2], 0.685, 5e-4, "printed a_7");
  [0, 1, 3].forEach(j => near(result.alpha[j], 1, 1e-12, `alpha[${j}] is 1`));
  assert.deepEqual(nodeViolations(node, result, 1e-9), []);
  // The oracles agree with the program on the same table input.
  nearAll(result.in_flow, solveNodeAlgorithm(node).in_flow, 1e-9, "oracle in_flow");
});

test("v08 node negative controls: the wrong rules (no FIFO, demand-proportional shares, no demand check) fail the hand examples and the invariants", () => {
  const n1 = examples.examples.find(e => e.id === "N1-merge-restricted");
  const [both, one] = n1.cases;
  const nodeBoth = asNode(n1.input, both.demand_S);
  const nodeOne = asNode(n1.input, one.demand_S);
  // Demand-proportional shares break the capacity ratio of the first case.
  const proportional = solveNodeDemandProportional(nodeBoth);
  assert.ok(Math.abs(proportional.in_flow[0] / proportional.in_flow[1] - 2) > 0.5);
  // Skipping the demand check wastes supply in the second case (maximality fails; the flows differ from the hand value 1400).
  const lazy = solveNodeNoDemandCheck(nodeOne);
  assert.ok(Math.abs(lazy.in_flow[0] - one.result.in_flow[0]) > 100);
  assert.ok(nodeViolations(nodeOne, lazy, 1e-6).some(p => /maximality/.test(p)));
  // The no-FIFO rule fails the FIFO check on a random sample, while the correct oracle never does.
  const rng = mulberry32(tol.seed + 3);
  let rejected = 0;
  for (let k = 0; k < 500; k += 1) {
    const node = randomNode(rng);
    assert.deepEqual(nodeViolations(node, solveNodeAlgorithm(node), tol.tol), []);
    if (nodeViolations(node, solveNodeNoFifo(node), 1e-9).length) rejected += 1;
  }
  assert.ok(rejected >= 30, `only ${rejected} of 500 random nodes rejected the no-FIFO control`);
});

cliTest("v08 node: invalid input is rejected with a message and no output", () => {
  const good = { demand: [0.3, 0.2], supply: [0.5], turning: [[1], [1]], priority: [0.5, 0.5] };
  const bad = {
    "turning row not summing to 1": { ...good, supply: [0.5, 0.5], turning: [[0.5, 0.4], [1, 0]] },
    "negative demand": { ...good, demand: [-0.1, 0.2] },
    "zero priority": { ...good, priority: [0, 0.5] },
    "negative supply": { ...good, supply: [-1] },
    "turning size mismatch": { ...good, turning: [[1, 0], [1, 0]] },
    "priority size mismatch": { ...good, priority: [0.5] },
  };
  for (const [name, node] of Object.entries(bad)) {
    const run = runCli("node", { schema: "junction-macro-node-v1", nodes: [node] });
    assert.equal(run.status, 1, name);
    assert.equal(run.stdout, "", name);
    assert.match(run.stderr, /node 0/, name);
  }
  assert.equal(runCli("node", { schema: "junction-macro-node-v1", nodes: [{ ...good, extra: 1 }] }).status, 1);
  assert.equal(runCli("node", { schema: "wrong", nodes: [good] }).status, 1);
  assert.equal(runCli("node", { schema: "junction-macro-node-v1", nodes: [{ ...good, demand: [null, 0.2] }] }).status, 1);
});

// ---- Network: links joined by nodes, run on the CTM. ----

const fdJson = {
  v_f_mps: FD_K400.v_f_mps, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: FD_K400.k_j_veh_per_m_lane, capacity_veh_per_s_lane: FD_K400.capacity_veh_per_s_lane,
};
const C = FD_K400.capacity_veh_per_s_lane;
const dt = 1;
const dx = FD_K400.v_f_mps * dt;
const linkJson = (id, cells, lanes = 1, extra = {}) => ({ id, length_m: cells * dx, dx_m: dx, lanes, ...extra });

// Per-link and per-node balance of a network result, in vehicles. Returns the largest absolute violation.
function ledgerViolation(result, nodes) {
  let worst = 0;
  const last = result.records[result.records.length - 1];
  result.records.forEach(record => {
    record.links.forEach((link, l) => { worst = Math.max(worst, Math.abs(result.links[l].initial_stored + link.n_in - link.n_out - link.stored)); });
    nodes.forEach(node => {
      const through = sum(node.incoming.map(id => record.links[result.links.findIndex(l => l.id === id)].n_out));
      const entered = sum(node.outgoing.map(id => record.links[result.links.findIndex(l => l.id === id)].n_in));
      worst = Math.max(worst, Math.abs(through - entered));
    });
  });
  assert.ok(last.step > 0);
  return worst;
}

const mergeNetwork = (extra = {}) => ({
  schema: "junction-macro-network-v1", dt_s: dt, fd: fdJson,
  links: [linkJson("A", 20, 2), linkJson("B", 20, 1), linkJson("D", 20, 1)],
  nodes: [{ id: "merge", incoming: ["A", "B"], outgoing: ["D"], turning: [[1], [1]] }],
  origins: [{ link: "A", veh_per_s: 2 * C }, { link: "B", veh_per_s: C }],
  steps: 1500, record_stride: 25, ...extra,
});

cliTest("v08 node network: a CTM network of two inflow links, a merge node and one outflow link conserves vehicles within 1e-9 and reaches the analytic discharge rate", () => {
  const result = runNetwork(mergeNetwork());
  const nodes = [{ incoming: ["A", "B"], outgoing: ["D"] }];
  assert.ok(ledgerViolation(result, nodes) <= tol.tol * 1e3, "ledger");
  // Once both approaches are saturated (queues on both) the merge discharges the capacity of D, shared in the ratio of the link capacities 2 : 1.
  const final = result.records[result.records.length - 1];
  near(final.links[2].q_out, C, 1e-9, "discharge of the outflow link equals its capacity");
  near(final.links[0].q_out, (2 / 3) * C, 1e-9, "share of the 2-lane approach");
  near(final.links[1].q_out, (1 / 3) * C, 1e-9, "share of the 1-lane approach");
  near(final.nodes[0].alpha[0], 1 / 3, 1e-9, "reduction factor of the merge");
  // Both approach links hold queues at the end (their upstream cells are above the critical density).
  assert.ok(final.stored > 0 || final.links[0].stored > 0);
  // The cumulative discharge over the last 500 s is capacity times time: the analytic rate.
  const earlier = result.records.find(r => r.step === 1000);
  near((final.links[2].n_out - earlier.links[2].n_out) / ((final.step - earlier.step) * dt), C, 1e-9, "mean discharge over the last 500 s");
});

cliTest("v08 node network: priorities that differ from the capacities change the split (the share follows the priority, not the demand)", () => {
  const body = mergeNetwork();
  body.nodes[0].priority = [1, 1];
  const final = runNetwork(body).records.at(-1);
  near(final.links[0].q_out, 0.5 * C, 1e-9, "equal priorities give equal shares");
  near(final.links[1].q_out, 0.5 * C, 1e-9, "equal priorities give equal shares");
});

cliTest("v08 node network: a blocked exit of a diverge cuts the flow into the free exit in proportion (FIFO) once the queue reaches the node", () => {
  // A feeds exits E (free) and F (discharges 0.2 C only); turning 0.5 / 0.5. In steady state q_A = 0.2 C / 0.5 and E gets the same 0.2 C.
  const body = {
    schema: "junction-macro-network-v1", dt_s: dt, fd: fdJson,
    links: [linkJson("A", 20), linkJson("E", 20), linkJson("F", 10)],
    nodes: [{ id: "diverge", incoming: ["A"], outgoing: ["E", "F"], turning: [[0.5, 0.5]] }],
    origins: [{ link: "A", veh_per_s: C }], destinations: [{ link: "F", veh_per_s: 0.2 * C }],
    steps: 2500, record_stride: 50,
  };
  const result = runNetwork(body);
  assert.ok(ledgerViolation(result, [{ incoming: ["A"], outgoing: ["E", "F"] }]) <= tol.tol * 1e3, "ledger");
  const final = result.records.at(-1);
  near(final.links[2].q_out, 0.2 * C, 1e-9, "F discharges its limit");
  near(final.links[1].q_in, final.links[2].q_in, 1e-9, "E and F receive equal flows (turning 0.5 / 0.5)");
  near(final.links[0].q_out, 0.4 * C, 1e-9, "the approach is cut to the blocked exit's limit over its turning fraction");
  // Without the blockage E would receive 0.5 C.
  assert.ok(final.links[1].q_in < 0.25 * C);
});

cliTest("v08 node network: two runs give the same bytes and an invalid network is rejected", () => {
  const body = JSON.stringify(mergeNetwork({ steps: 300, record_density: true }));
  const first = runCli("network", body);
  const second = runCli("network", body);
  assert.equal(first.status, 0);
  assert.equal(first.stdout, second.stdout);
  const reject = (mutate, pattern) => {
    const net = mergeNetwork({ steps: 5 });
    mutate(net);
    const run = runCli("network", net);
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, pattern);
  };
  reject(net => { net.nodes.push({ id: "again", incoming: ["A"], outgoing: ["B"], turning: [[1]] }); }, /already has/);
  reject(net => { net.origins.push({ link: "D", veh_per_s: C }); }, /attached to a node/);
  reject(net => { net.nodes[0].turning = [[1], [1], [1]]; }, /turning/);
  reject(net => { net.links[0].dx_m = 1; }, /CFL|whole number/);
  reject(net => { net.nodes[0].incoming = ["A", "nope"]; }, /unknown link/);
  reject(net => { net.surprise = 1; }, /unknown key/);
});

test("v08 node oracle: both reference implementations reproduce every hand calculation and the published example without the C++ code", () => {
  for (const example of examples.examples) {
    const list = example.cases ? example.cases.map(c => ({ input: example.input, demand: c.demand_S, result: c.result })) : [{ input: example.input, demand: example.input.demand_S, result: example.result }];
    const eps = example.tolerance_abs_veh_per_h ?? examples.tolerance_abs_veh_per_h;
    for (const item of list) {
      const node = asNode(item.input, item.demand);
      for (const oracle of [solveNodeAlgorithm, solveNodeFixedPoint]) {
        const result = oracle(node);
        nearAll(result.in_flow, item.result.in_flow, eps, `${example.id} ${oracle.name} in_flow`);
      }
    }
  }
});
