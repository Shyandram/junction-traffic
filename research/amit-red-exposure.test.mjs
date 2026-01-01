import assert from "node:assert/strict";
import test from "node:test";

import { createAmitRedExposureObserver } from "./amit-red-exposure.mjs";

test("first red exposure separates resolved observations from incomplete tracks", () => {
  const gate = (id, x) => ({ id, line_m: [[x, -5, 0], [x, 5, 0]], direction_xy: [1, 0] });
  const observation = { upstream: gate("entry", -5), stop: gate("stop", 0), signal_group_id: "through" };
  const signals = [{ state: "red", tick: 0, until_tick: 2 }, { state: "red", tick: 2, until_tick: 3 },
    { state: "green", tick: 3, until_tick: 5 }, { state: "red", tick: 5, until_tick: 7 }];
  const audit = createAmitRedExposureObserver(observation, signals, { front: actor => actor.position_m.slice(0, 2) });
  const actor = (id, x, y = 0) => ({ id, type: "motorcycle", valid: true, position_m: [x, y, 0] });
  const observe = (tick, agents) => audit.observe({ tick, time_ns: tick * 100_000_000, agents,
    signals: { through: { state: tick < 3 || tick >= 5 ? "red" : "green" } } });
  observe(0, [actor("run", -1), actor("wait", -2), actor("lost", -3), actor("out", -1), actor("boundary", -1)]);
  observe(1, [actor("run", 1), actor("wait", -2), actor("out", -1, 6), actor("boundary", -1)]);
  observe(2, [actor("wait", -1), actor("boundary", -1), actor("lost", 1)]);
  observe(3, [actor("wait", -1), actor("boundary", 1)]);
  observe(4, [actor("wait", -1)]);
  observe(5, [actor("wait", -1), actor("end", -1), actor("excluded", -1)]);
  const result = audit.result(id => id !== "excluded");
  const { clearance, ...outcomes } = result.motorcycle;
  assert.deepEqual(outcomes, { exposed: 6, observable: 2, crossed_red: 1, stayed_upstream: 1, censored: 4,
    crossed_fraction_among_observable: 0.5, lower_fraction: 1 / 6, upper_fraction: 5 / 6,
    censored_by_reason: { missing_sample: 1, left_approach: 1, phase_boundary: 1, recording_ended: 1 } });
  assert.equal(result.car.lower_fraction, null);
  assert.equal(clearance.unknown, 6);
  const samples = new Map(audit.samples(id => id !== "excluded").map(row => [row.agent_id, row]));
  assert.equal(samples.size, 6);
  assert.deepEqual(samples.get("run"), { agent_id: "run", type: "motorcycle", red_start_tick: 0, red_until_tick: 3,
    red_onset_known: false, exposure_tick: 0, outcome_tick: 1, outcome: "crossed_red" });
  assert.equal(samples.get("wait").red_start_tick, 0);
  assert.equal(samples.get("wait").outcome_tick, 3);
  assert.equal(samples.get("boundary").censored_reason, "phase_boundary");
  assert.deepEqual(samples.get("end"), { agent_id: "end", type: "motorcycle", red_start_tick: 5, red_until_tick: 7,
    red_onset_known: true, exposure_tick: 5, outcome_tick: 5, outcome: "censored", censored_reason: "recording_ended" });
});

test("red clearance separates same-path blockers from nearby traffic and requires consecutive clear samples", () => {
  const gate = (id, x) => ({ id, line_m: [[x, -5, 0], [x, 5, 0]], direction_xy: [1, 0] });
  const observation = { upstream: gate("entry", -10), stop: gate("stop", 0), signal_group_id: "through" };
  const audit = createAmitRedExposureObserver(observation,
    [{ tick: 0, until_tick: 10, state: "red" }, { tick: 10, until_tick: 11, state: "green" }],
    { include: actor => actor.type === "motorcycle" });
  const actor = (id, x, y, z = 0, type = "motorcycle") => ({ id, type, valid: true,
    position_m: [x, y, z], yaw_rad: 0, length_m: 2, width_m: 1 });
  for (let tick = 0; tick <= 10; tick++) {
    const agents = [actor("wait", -5, -3), actor("blocked", -5, 0), actor("short", -5, 3),
      actor("leader", -1, 0, 0, "car"), actor("overpass", -1, -3, 6, "car")];
    if (tick === 2 || tick >= 6) agents.push(actor("short-leader", -1, 3, 0, "car"));
    const signals = { through: { state: tick < 10 ? "red" : "green" } };
    audit.observe({ tick, time_ns: tick * 100_000_000, agents, signals });
  }
  assert.deepEqual(audit.result().motorcycle.clearance, { observed_clear: 2, sustained_clear: 1,
    blocked_only: 1, unknown: 0, crossed_red_with_clear: 0, crossed_red_with_sustained_clear: 0 });
});

test("counts eligible decision intervals at known red and drops steps with missing or changed phase", () => {
  const gate = (id, x) => ({ id, line_m: [[x, -5, 0], [x, 5, 0]], direction_xy: [1, 0] });
  const audit = createAmitRedExposureObserver({ upstream: gate("entry", -10), stop: gate("stop", 0), signal_group_id: "through" }, [
    { tick: 0, until_tick: 2, state: "green" }, { tick: 2, until_tick: 15, state: "red" },
    { tick: 15, until_tick: 17, state: "green" },
  ], { eligibility: { min_red_s: 0.4, clear_s: 0.2, approach_m: 3, step_ns: 100_000_000 } });
  const actor = (id, front, y) => ({ id, type: "motorcycle", valid: true, position_m: [front - 1, y, 0], yaw_rad: 0, length_m: 2, width_m: 0.6 });
  for (let tick = 0; tick <= 16; tick++) {
    const agents = [actor("passes", tick >= 9 ? 0.3 : tick >= 5 ? -1 : -5, -3),
      actor("waits", -1, 3), actor("phase_boundary", tick >= 15 ? 0.3 : -2, 0)];
    if (tick <= 7) agents.push(actor("gap", -2, 1.5));
    audit.observe({ tick, time_ns: tick * 100_000_000, agents, signals: { through: { state: tick >= 2 && tick < 15 ? "red" : "green" } } });
  }
  const result = Object.fromEntries(audit.samples().map(row => [row.agent_id, row]));
  assert.deepEqual(result.passes.eligibility, { decision_steps: 2, crossed: true });
  assert.deepEqual(result.waits.eligibility, { decision_steps: 8, crossed: false });
  assert.deepEqual(result.phase_boundary.eligibility, { decision_steps: 8, crossed: false });
  assert.deepEqual(result.gap.eligibility, { decision_steps: 1, crossed: false });
  assert.equal(result.gap.censored_reason, "missing_sample");
});
