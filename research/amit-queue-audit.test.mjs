import assert from "node:assert/strict";
import test from "node:test";

import { compareAmitQueues, createAmitQueueAudit } from "./amit-queue-audit.mjs";

const stepNs = 1e9;
const line = (id, x) => ({ id, line_m: [[x, 0, 0], [x, 6, 0]], direction_xy: [1, 0] });
const observation = { upstream: line("entry", 0), stop: line("stop", 12) };
const intervals = [
  { tick: 0, until_tick: 2, state: "red" }, { tick: 2, until_tick: 3, state: "green" },
  { tick: 3, until_tick: 5, state: "red" }, { tick: 5, until_tick: 6, state: "green" },
  { tick: 6, until_tick: 7, state: "red" }, { tick: 8, until_tick: 9, state: "green" },
];

function car(id, x, y, velocity = 0, type = "car") {
  return { id, type, valid: true, position_m: [x, y, 0], length_m: 4, width_m: 2,
    yaw_rad: 0, velocity_mps: [velocity, 0, 0] };
}

test("counts only stopped vehicles in the visible approach and clips a tail at the upstream gate", () => {
  const field = createAmitQueueAudit(observation, stepNs, intervals);
  field.observe({ tick: 1, agents: [car("head", 10, 1), car("tail", 1, 3, 0.5, "motorcycle"),
    car("moving", 6, 3, 0.501), car("beside", 6, 7), car("past", 11, 2), car("before", -3, 1)] });
  field.observe({ tick: 4, agents: [], frameObserved: false });
  assert.deepEqual(field.result().samples, [
    { tick: 1, stopped: { car: 1, motorcycle: 1 }, tail_m: 12, upstream_censored: true }, { tick: 4, missing: true },
  ]);
});

test("agrees on a stopped front numerically at the upstream gate", () => {
  const audit = createAmitQueueAudit(observation, stepNs, intervals);
  audit.observe({ tick: 1, agents: [car("on-gate", -2.00001, 1), car("upstream", -2.01, 1)] });
  assert.deepEqual(audit.result().samples[0],
    { tick: 1, stopped: { car: 1, motorcycle: 0 }, tail_m: 12, upstream_censored: true });
});

test("includes a speed at the definition's limit after vector rounding", () => {
  const norm = Math.hypot(4, 5);
  const rotated = { ...car("slow", 6, 1), velocity_mps: [2 / norm, 2.5 / norm, 0] };
  const audit = createAmitQueueAudit(observation, stepNs, intervals);
  audit.observe({ tick: 1, agents: [rotated] });
  assert.equal(audit.result().samples[0].stopped.car, 1);
});

test("compares paired counts, leaves censored distances unscored and accumulates pending vehicle-seconds", () => {
  const model = createAmitQueueAudit(observation, stepNs, intervals, { trackPending: true });
  model.observe({ tick: 0, agents: [], pending: { car: 0, motorcycle: 0 } });
  model.observe({ tick: 1, agents: [], pending: { car: 1, motorcycle: 2 } });
  model.observe({ tick: 2, agents: [], pending: { car: 1, motorcycle: 0 } });
  model.observe({ tick: 3, agents: [], pending: { car: 0, motorcycle: 0 } });
  model.observe({ tick: 4, agents: [car("tail", 5, 1, 0, "motorcycle")], pending: { car: 0, motorcycle: 0 } });
  assert.deepEqual(model.result().pending_vehicle_seconds, { car: 2, motorcycle: 2 });
  assert.deepEqual(model.result().samples.map(row => row.tail_m), [0, 9]);
  const field = createAmitQueueAudit(observation, stepNs, intervals);
  field.observe({ tick: 1, agents: [car("a", 1, 1)] });
  field.observe({ tick: 4, agents: [] });
  assert.deepEqual(compareAmitQueues(field.result(), model.result()), { paired_samples: 2, tail_samples: 1,
    stopped_mae: { car: 0.5, motorcycle: 0.5, total: 1 }, tail_mae_m: 9 });
});
