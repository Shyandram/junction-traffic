import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const doc = JSON.parse(readFileSync(new URL("./node-examples.json", import.meta.url), "utf8"));

// Each example is a case: input plus the hand-calculated result. The checks below are the node invariants of
// register row K-416 applied to the written numbers, so a slip in the hand calculation shows up here.
function cases(example) {
  if (example.cases) return example.cases.map((c) => ({ id: `${example.id}/${c.name}`, input: { ...example.input, demand_S: c.demand_S }, result: c.result, tol: doc.tolerance_abs_veh_per_h }));
  return [{ id: example.id, input: example.input, result: example.result, tol: example.tolerance_abs_veh_per_h ?? doc.tolerance_abs_veh_per_h }];
}

test("v08 node examples: the hand-calculated flows satisfy the node invariants (demand, supply, conservation, turning fractions)", () => {
  for (const example of doc.examples) {
    for (const { id, input, result, tol } of cases(example)) {
      const q = result.in_flow;
      const { turning_f: f, supply_R: R, demand_S: S } = input;
      const out = R.map((_, j) => q.reduce((s, qi, i) => s + f[i][j] * qi, 0));
      q.forEach((qi, i) => assert.ok(qi >= 0 && qi <= S[i] + tol, `${id}: in flow ${i} outside [0, demand]`));
      out.forEach((o, j) => assert.ok(o <= R[j] + tol + 1e-6, `${id}: out flow ${j} above supply`));
      assert.ok(Math.abs(q.reduce((a, b) => a + b, 0) - out.reduce((a, b) => a + b, 0)) <= 1e-6, `${id}: sum in != sum out`);
      if (result.out_flow) result.out_flow.forEach((o, j) => assert.ok(Math.abs(o - out[j]) <= Math.max(tol, 1e-9), `${id}: out flow ${j} differs from f q`));
      f.forEach((row) => assert.ok(Math.abs(row.reduce((a, b) => a + b, 0) - 1) <= 1e-9, `${id}: turning row does not sum to 1`));
    }
  }
});

test("v08 node examples: the merge shares are in the capacity ratio only when both demands exceed their share, and the diverge cuts the free exit (FIFO)", () => {
  const byId = Object.fromEntries(doc.examples.map((e) => [e.id, e]));
  const [both, one] = byId["N1-merge-restricted"].cases;
  assert.ok(Math.abs(both.result.in_flow[0] / both.result.in_flow[1] - 2000 / 1000) < 1e-12);
  assert.equal(both.conditional_share_rule_applies, true);
  assert.equal(one.conditional_share_rule_applies, false);
  assert.ok(Math.abs(one.result.in_flow[0] / one.result.in_flow[1] - 2) > 1);
  assert.equal(one.result.in_flow[1], one.demand_S[1]);
  const n2 = byId["N2-diverge-fifo"];
  const free = n2.input.demand_S[0] * n2.input.turning_f[0][0];
  assert.ok(n2.result.out_flow[0] < free, "exit 1 must receive less than its unblocked share");
  assert.ok(Math.abs(n2.result.out_flow[1] - n2.input.supply_R[1]) < 1e-9);
  assert.ok(Math.abs(n2.result.out_flow[0] / n2.result.out_flow[1] - n2.input.turning_f[0][0] / n2.input.turning_f[0][1]) < 1e-9);
  assert.equal(doc.examples.length, 4);
});
