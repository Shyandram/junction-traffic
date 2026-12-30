// v0.5 Tasks 5, 8 and 11 (merged by the controller): the eight interchange types v0.4 did not gate, run on the C++ core with the v0.4 gates A1 to A6
// (research/v04/interchange-gates.mjs). Report: docs/superpowers/research/2026-12-09-v05-interchanges.md.
// Scope (controller decision D-a): stack, turbine and directional_y are gated WITHOUT C-185 (two-lane ramp transfers) or C-182 (left side) rules. The probe
// (docs/superpowers/research/2026-12-09-v05-interchange-probe.md section 3.3) shows their fixtures never ask for those behaviours. These tests say that the fixtures
// run and pass; they do not say that a car could change between two ramp lanes or that a left-side rule is built. W-06, W-07 and W-08 stay unbuilt.
// Each run test makes two runs (A2 compares the sha256 of the whole stdout stream). Skipped when JUNCTION_CORE_CLI is unset
// (pattern: research/corridor-native-interaction.test.mjs:9). Run one test file at a time, under thermal-run.
import assert from "node:assert/strict";
import test from "node:test";

import { runInterchange } from "./v04/interchange-run.mjs";
import { INTERCHANGE_RUN_TYPES_V05, gateRun } from "./v05/interchange-run.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const options = { skip: cli ? false : "JUNCTION_CORE_CLI is not set" };
const GATES = ["A1", "A2", "A3", "A4", "A5", "A6"];

// (type, seed) pairs that fail a hard gate with the v0.4 recommended configuration (`rec`), with the mechanism read from the run (T2b probe section 3.2).
// Everything else passes A1 to A6 on seeds 1 to 3.
const REC_FAILURES = new Map([
  ["double_c:3", "門檻廢止，誤差仍在；A4: one car stationary 148.7 s on entrance ramp WB-ramp-e1 (wait reason required_lane_change): the entrance zone keeps the fixed 1.0 s room (124.2 m at 27.8 m/s) and the zone has no gap_policy"],
]);

const memo = new Map();
async function gated(type, seed, config) {
  const key = `${config}:${type}:${seed}`;
  if (!memo.has(key)) memo.set(key, await gateRun({ type, seed, config }));
  return memo.get(key);
}
const failing = row => GATES.filter(gate => row.gates[gate] === false).map(gate => `${gate} ${JSON.stringify(row.stalls.slice(0, 3))}`);

for (const type of INTERCHANGE_RUN_TYPES_V05) {
  for (const seed of [1, 2, 3]) {
    const reason = REC_FAILURES.get(`${type}:${seed}`);
    test(`v05 ${type} runs on C++ and passes A1, A2, A3, A5, A6 (A4 limit retired) (seed ${seed}, rec)`, { ...options, ...(reason && { todo: reason }) }, async t => {
      const { row } = await gated(type, seed, "rec");
      assert.equal(row.exit_code, 0, row.stderr);
      // The A4 60 s stall limit was retired 2026-12-22 (docs/evaluation-policy.md). Rows already marked todo keep asserting it.
      const blocking = reason ? GATES : GATES.filter(gate => gate !== "A4");
      t.diagnostic(`A4 within retired 60 s limit ${row.gates.A4}: ${JSON.stringify(row.stalls.slice(0, 3))}`);
      assert.deepEqual(failing(row).filter(text => blocking.includes(text.split(" ")[0])), []);
      for (const gate of blocking) assert.equal(row.gates[gate], true, gate);
      assert.equal(row.contacts, 0);
    });
  }
}

test("v05 each type's stream hash is stable across two runs", options, async () => {
  for (const type of INTERCHANGE_RUN_TYPES_V05) {
    const { row } = await gated(type, 1, "rec");
    assert.match(row.hash, /^[0-9a-f]{64}$/);
    assert.equal(row.repeat_hash, row.hash, `${type}: two runs of the same package give the same stream`);
  }
});

test("v05 the v05 runner without the entrance rule streams the same bytes as the v0.4 runner", options, async () => {
  const { run } = await gated("ddi", 1, "rec");
  const v04 = await runInterchange({ type: "ddi", seed: 1, cli, missed_exit: "exit-zones", exit_lc: "room+gap" });
  assert.equal(run.hash, v04.hash);
});

// Default-off rule entrance_gap_policy (register W-09). The double_c seed 3 wait is the one rec failure; the other rows are the report's comparison.
test("v05 double_c passes A1 to A6 on seeds 1 to 3 with rec + entrance_gap_policy", options, async () => {
  for (const seed of [1, 2, 3]) {
    const { row } = await gated("double_c", seed, "rec+entrance");
    assert.deepEqual(failing(row), [], `seed ${seed}`);
  }
});
