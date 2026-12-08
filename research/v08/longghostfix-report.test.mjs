// v0.8 T8: the K-425 / K-482 verdict function. Fixture rows make a condition happen; none is a model value.
import assert from "node:assert/strict";
import test from "node:test";

import { confirmationOf, rowOf, verdictOf } from "./longghostfix-report.mjs";

const gatesPass = { L1: "pass", L2: "pass", L3: "pass", L4: "not_applicable", L5: "pass", L6: "not_run" };
const row = (scenario, seed, extra = {}) => ({ name: `${scenario}-${seed}`, arm: "g1", scenario, seed, planner: "B-RULE", demand: "heavy", valid: true, valid_strict: true, gates: { ...gatesPass }, ...extra });
const sample = (overrides = {}) => ["long-freeway/10km", "long-freeway/100km"].flatMap(scenario => [1, 2, 3].map(seed => row(scenario, seed, overrides[`${scenario}/${seed}`] ?? {})));

test("v08 longghostfix verdict: 5 of 6 valid and valid_strict with every gate passing adopts the arm", () => {
  const verdict = verdictOf(sample({ "long-freeway/10km/1": { valid: false, valid_strict: false } }));
  assert.equal(verdict.valid, 5); assert.equal(verdict.valid_strict, 5); assert.equal(verdict.adopt, true); assert.equal(verdict.rounds_open, false);
});

test("v08 longghostfix verdict: 4 of 6 does not adopt, a failed gate does not adopt, an incomplete sample does not adopt", () => {
  const four = verdictOf(sample({ "long-freeway/10km/1": { valid: false, valid_strict: false }, "long-freeway/100km/2": { valid: false, valid_strict: false } }));
  assert.equal(four.adopt, false); assert.equal(four.valid, 4);
  const gate = verdictOf(sample({ "long-freeway/100km/3": { gates: { ...gatesPass, L3: "fail" } } }));
  assert.equal(gate.adopt, false); assert.equal(gate.gates_ok, false);
  const notRun = verdictOf(sample({ "long-freeway/100km/3": { gates: { ...gatesPass, L3: "not_run" } } }));
  assert.equal(notRun.adopt, false, "an L3 that was not run is not a pass");
  const incomplete = verdictOf(sample().slice(1));
  assert.equal(incomplete.adopt, false); assert.equal(incomplete.complete, false);
  // valid but not valid_strict counts against the second condition only.
  const strict = verdictOf(sample({ "long-freeway/10km/1": { valid_strict: false }, "long-freeway/10km/2": { valid_strict: false } }));
  assert.equal(strict.valid, 6); assert.equal(strict.valid_strict, 4); assert.equal(strict.adopt, false);
});

test("v08 longghostfix verdict: B-CAP rows, light demand and other seeds are not part of the sample", () => {
  const rows = [...sample({ "long-freeway/10km/1": { valid: false, valid_strict: false } }), row("long-freeway/10km", 1, { planner: "B-CAP", valid: false, valid_strict: false }), row("long-freeway/10km", 4), row("long-freeway/10km", 1, { demand: "light" })];
  const verdict = verdictOf(rows);
  assert.equal(verdict.sample_runs, 6); assert.equal(verdict.adopt, true);
});

test("v08 longghostfix rowOf recomputes valid from the counters and re-evaluates L3 with the repeat", () => {
  const long = { sent: 1, deferred_admissions: 0, entry_unsafe_gap: { forced: 0, deferred_ghosts: 0, deferred_ticks: 0 }, front_congested_ticks: 0, front_empty_ticks: 0, rear_blocked_ticks: 0, rear_queue_truncated: 0,
    valid: true, conserved: true, materialized: 3, retired: 1, active_at_end: 1, completed: 1, steps: { teleports: 0, nonfinite: 0, max_step_m: 1 }, realtime_factor: 100, route_distance_m: 1e4, stream_sha256: "abc", forced_by_edge: { rear: 0, front: 0, inside: 0 } };
  const record = { arm: "g1", args: { scenario: "long-freeway/10km", seed: 1, planner: "B-RULE", demand: "heavy" }, end_reason: "goal_reached", long };
  const same = rowOf("a", record, { long: { stream_sha256: "abc" } });
  assert.equal(same.gates.L3, "pass"); assert.equal(same.repeat_equal, true); assert.equal(same.valid_recomputed, true); assert.equal(same.valid_strict, true);
  const differ = rowOf("a", record, { long: { stream_sha256: "xyz" } });
  assert.equal(differ.gates.L3, "fail");
  assert.equal(rowOf("a", record, null).gates.L3, "not_run");
});

test("v08 round 2 confirmationOf (K-492): counts valid_strict over seeds 101 to 103 only, 5 of 6 reaches, 4 of 6 does not, other seeds and planners are not counted", () => {
  const rows = (overrides = {}) => ["long-freeway/10km", "long-freeway/100km"].flatMap(scenario => [101, 102, 103].map(seed => row(scenario, seed, { forced: 0, realtime_factor: 150, ...(overrides[`${scenario}/${seed}`] ?? {}) })));
  const five = confirmationOf(rows({ "long-freeway/10km/101": { valid: false, valid_strict: false, forced: 2 } }));
  assert.equal(five.valid_strict, 5); assert.equal(five.runs, 6); assert.equal(five.reached, true); assert.equal(five.forced, 2); assert.equal(five.min_realtime_factor, 150);
  const four = confirmationOf(rows({ "long-freeway/10km/101": { valid: false, valid_strict: false }, "long-freeway/100km/103": { valid: false, valid_strict: false } }));
  assert.equal(four.valid_strict, 4); assert.equal(four.reached, false);
  const noise = [...rows(), row("long-freeway/10km", 1), row("long-freeway/10km", 101, { planner: "B-CAP" })];
  assert.equal(confirmationOf(noise).runs, 6);
  assert.equal(confirmationOf(rows().slice(1)).reached, false, "an incomplete set does not reach");
});
