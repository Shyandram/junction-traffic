import assert from "node:assert/strict";
import test from "node:test";

import { compareAmitFirstVehicleTrials, compareAmitSignalAcceptance, measureAmitSignalDischarge } from "./amit-signal-acceptance.mjs";

test("signal acceptance pairs green cycles, retains simultaneous passages, and excludes censored queues", () => {
  const step = 100_000_000;
  const intervals = [
    { tick: 0, until_tick: 10, state: "red" },
    { tick: 10, until_tick: 40, state: "green" },
    { tick: 40, until_tick: 50, state: "red" },
    { tick: 50, until_tick: 80, state: "green" },
    { tick: 80, until_tick: 90, state: "red" },
    { tick: 90, until_tick: 120, state: "green" },
  ];
  const all = [{ start_ns: 0, end_ns: 120 * step }];
  const gap = [{ start_ns: 0, end_ns: 56 * step }, { start_ns: 58 * step, end_ns: 120 * step }];
  const measure = (ticks, coverage) => measureAmitSignalDischarge(ticks.map((tick, index) => ({
    agent_id: `rider-${index}`, type: "motorcycle", time_ns: tick * step, line_id: "stop", signal_state: "green",
  })), intervals, step, coverage);
  const queue = (tick, tail_m, upstream_censored = false) =>
    ({ tick, tail_m, upstream_censored, stopped: { car: 0, motorcycle: 1 } });
  const field = {
    discharge: measure([13, 13, 23, 53, 64, 94], gap),
    queue: { samples: [queue(9, 5), queue(49, 12, true), { tick: 89, missing: true }] },
  };
  const model = {
    discharge: measure([17, 22, 27, 61, 67], all),
    queue: { samples: [queue(9, 6), queue(49, 10), queue(89, 8)] },
  };
  const score = compareAmitSignalAcceptance(field, model, step);
  assert.equal(score.first_vehicle.paired_cycles, 2);
  assert.equal(score.first_vehicle.mae_s, 0.6);
  assert.equal(score.first_vehicle.status, "fail");
  assert.deepEqual(score.cycles[0].field_headways_s, [0, 1]);
  assert.equal(score.cycles[1].field_headways_s, null);
  assert.equal(score.cycles[2].model_first_s, null);
  assert.equal(score.green_headway.field_median_s, 0.5);
  assert.equal(score.green_headway.model_median_s, 0.5);
  assert.equal(score.queue_tail.paired_uncensored_cycles, 1);
  assert.equal(score.queue_tail.relative_difference, 0.2);
  assert.equal(score.queue_tail.status, "pass");
});

test("compares first vehicle errors only on the same observed cycles", () => {
  const row = (tick, model_first_s, field_first_s = 2) =>
    ({ green_start_ns: tick * 1e9, field_queued: true, field_first_s, model_first_s });
  const sumo = { cycles: [row(10, 1), row(30, 1), row(50, null)] };
  const hybrid = { cycles: [row(10, 1.5), row(30, 2.5), row(50, 2)] };
  const score = compareAmitFirstVehicleTrials(sumo, hybrid);
  assert.equal(score.paired_cycles, 2);
  assert.equal(score.sumo_minus_hybrid_mae_s, 0.5);
  assert.deepEqual(score.interval_95_by_block_cycles, { 1: [0.5, 0.5] });
  assert.throws(() => compareAmitFirstVehicleTrials(sumo, { cycles: [row(10, 1.5, 2.1)] }), /identical field cycles/);
});
