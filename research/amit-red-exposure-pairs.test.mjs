import assert from "node:assert/strict";
import test from "node:test";

import * as exposurePairs from "./amit-red-exposure-pairs.mjs";

const { compareAmitRedExposurePairs } = exposurePairs;

const request = agent_id => ({ agent_id, type: "motorcycle" });
const sample = (id, outcome, start = 10) => ({ ...request(id), red_start_tick: start, red_until_tick: start + 5, outcome });

test("matches by trip and red window and carries censoring into the paired rate difference", () => {
  const names = ["f", "s", "both", "neither", "hidden", "different", "field-only", "sim-only", "no-red"];
  const observed = [sample("f", "crossed_red"), sample("s", "stayed_upstream"), sample("both", "crossed_red"),
    sample("neither", "stayed_upstream"), sample("hidden", "censored"), sample("different", "crossed_red"),
    sample("field-only", "crossed_red")];
  const simulated = [sample("f", "stayed_upstream"), sample("s", "crossed_red"), sample("both", "crossed_red"),
    sample("neither", "stayed_upstream"), sample("hidden", "crossed_red"), sample("different", "crossed_red", 20),
    sample("sim-only", "crossed_red", 20)];
  const result = compareAmitRedExposurePairs(names.map(request), observed, simulated);
  const { exposure, same_window } = result.by_type.motorcycle;
  assert.deepEqual(exposure, { upstream_trips: 9, field_recorded: 7, simulation_recorded: 7, neither_recorded: 1,
    field_only_recorded: 1, simulation_only_recorded: 1, different_window: 1, same_window: 5 });
  assert.deepEqual(same_window.outcomes, { both_crossed: 1, field_only_crossed: 1, simulation_only_crossed: 1,
    neither_crossed: 1, censored_on_either_side: 1 });
  assert.deepEqual(same_window.field_rate_bounds, [2 / 5, 3 / 5]);
  assert.deepEqual(same_window.simulation_rate_bounds, [3 / 5, 3 / 5]);
  assert.deepEqual(same_window.simulation_minus_field_bounds, [0, 1 / 5]);
  assert.equal(same_window.complete_pairs, 4);
  assert.deepEqual(result.windows.map(({ red_start_tick, by_type }) => [red_start_tick, by_type.motorcycle]), [
    [10, { field_recorded: 7, simulation_recorded: 5, same_window: 5, field_crossed: 4, simulation_crossed: 3 }],
    [20, { field_recorded: 0, simulation_recorded: 2, same_window: 0, field_crossed: 0, simulation_crossed: 2 }],
  ]);
  assert.equal(result.pairs.find(row => row.agent_id === "different").status, "different_window");
  assert.equal(result.pairs.some(row => row.agent_id === "no-red"), false);
  assert.equal(result.by_type.car.same_window.simulation_minus_field_bounds, null);
});

test("the same start tick with different phase end never qualifies as a match", () => {
  const field = sample("car-at-line", "crossed_red");
  const sim = { ...field, red_until_tick: field.red_until_tick + 1 };
  const result = compareAmitRedExposurePairs([request(field.agent_id)], [field], [sim]);
  assert.equal(result.by_type.motorcycle.exposure.different_window, 1);
  assert.equal(result.by_type.motorcycle.same_window.field_rate_bounds, null);
});

test("candidate and compliant comparisons use the same field trips when their coverage differs", () => {
  const requests = ["shared", "compliant-only", "candidate-only"].map(request);
  const field = requests.map(row => sample(row.agent_id, "crossed_red"));
  const compliant = compareAmitRedExposurePairs(requests, field,
    [sample("shared", "stayed_upstream"), sample("compliant-only", "stayed_upstream")]);
  const candidate = compareAmitRedExposurePairs(requests, field,
    [sample("shared", "crossed_red"), sample("candidate-only", "stayed_upstream")]);
  const { motorcycle } = exposurePairs.compareAmitCommonRedWindows(compliant, candidate);
  assert.equal(motorcycle.trips, 1);
  assert.equal(motorcycle.compliant_only_pairs, 1);
  assert.equal(motorcycle.candidate_only_pairs, 1);
  assert.deepEqual(motorcycle.field_rate_bounds, [1, 1]);
  assert.deepEqual(motorcycle.compliant.simulation_minus_field_bounds, [-1, -1]);
  assert.deepEqual(motorcycle.candidate.simulation_minus_field_bounds, [0, 0]);
});
