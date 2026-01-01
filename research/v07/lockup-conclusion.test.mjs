// v0.7 T2: the conclusion rule (register K-239 with K-242) on hand-built run lists, one case per branch.
import assert from "node:assert/strict";
import test from "node:test";

import { CONCLUSIONS, decideConclusion, literalK203 } from "./lockup-conclusion.mjs";

const stall = (cause, root = cause, scope = "approach") => ({ scope, id: "west", cause, root, length_s: 400 });
const run = (stalls, mutual_wait_pairs = 0) => ({ stalls, mutual_wait_pairs });

test("v07 decideConclusion: no stall and no mutual wait is conclusion 1, not reproduced", () => {
  const result = decideConclusion([run([]), run([])]);
  assert.equal(result.id, 1);
  assert.equal(result.label, "not_reproduced");
});

test("v07 decideConclusion: an exit_blocked stall that is not a wreck is conclusion 2, even when a pedestrian_band_wait stall and a pair are present", () => {
  const result = decideConclusion([run([stall("pedestrian_band_wait", "pedestrian_band_wait", "crosswalk"), stall("exit_blocked")], 1)]);
  assert.equal(result.id, 2);
  assert.equal(result.label, "reproduced_keep_clear_missing");
});

test("v07 decideConclusion: a mutual-wait pair, or a pedestrian_band_wait stall in a run with a pair, is conclusion 3", () => {
  assert.equal(decideConclusion([run([], 1)]).id, 3);
  assert.equal(decideConclusion([run([stall("pedestrian_band_wait", "pedestrian_band_wait", "crosswalk")], 2)]).id, 3);
});

test("v07 decideConclusion: a pedestrian_band_wait stall without a pair is starvation: conclusion 1 here, conclusion 3 by the literal K-239", () => {
  const runs = [run([stall("pedestrian_band_wait")])];
  const result = decideConclusion(runs);
  assert.equal(result.id, 1);
  assert.equal(result.literal_k203, 3);
  assert.equal(literalK203(runs), 3);
  assert.equal(result.other_mechanisms.ped_starvation, 1);
});

test("v07 decideConclusion: wreck_blocked, queue and other stalls are other mechanisms and give conclusion 1", () => {
  const result = decideConclusion([run([stall("queue", "wreck_blocked"), stall("exit_blocked", "wreck_blocked"), stall("queue"), stall("other")])]);
  assert.equal(result.id, 1);
  assert.deepEqual(result.other_mechanisms, { wreck_blocked: 2, ped_starvation: 0, queue: 1, other: 1, exit_blocked: 0, pedestrian_band_wait: 0 });
  assert.equal(result.literal_k203, 2, "the literal text counts the wreck stall that happens to end with exit_blocked");
  assert.deepEqual(Object.values(CONCLUSIONS), ["not_reproduced", "reproduced_keep_clear_missing", "reproduced_car_pedestrian_mutual_wait"]);
});
