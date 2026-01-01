import assert from "node:assert/strict";
import test from "node:test";

import { auditPingshanBraking, comparePingshanConfirmation, evaluateRailStop, sweepPingshanDetectorTiming } from "./rail-pingshan-braking-audit.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createPingshanReplay, runPingshanReplay } from "./rail-pingshan-replay.mjs";

test("distinguishes stopping before, at, and beyond the crossing", () => {
  const evaluate = distance_m => evaluateRailStop({
    speed_mps: 20, distance_m, delay_s: 1, deceleration_mps2: 2,
  });
  const clear = evaluate(130);
  assert.equal(clear.stop_margin_m, 10);
  assert.equal(clear.crossing_speed_mps, null);
  assert.equal(clear.required_deceleration_mps2, 20 / 11);
  const boundary = evaluate(120);
  assert.equal(boundary.stop_status, "at_crossing");
  assert.equal(boundary.crossing_speed_mps, 0);
  const short = evaluate(95);
  assert.equal(short.stop_margin_m, -25);
  assert.equal(short.crossing_speed_mps, 10);
});

test("reports no finite braking threshold once the delay alone reaches the crossing", () => {
  const input = { speed_mps: 20, distance_m: 20, delay_s: 1, deceleration_mps2: 2 };
  const result = evaluateRailStop(input);
  assert.equal(result.required_deceleration_mps2, null);
  assert.equal(result.crossing_speed_mps, 20);
  assert.throws(() => evaluateRailStop({ ...input, deceleration_mps2: 0 }), /deceleration/);
});

test("pairs the first west-track alert with a separately sourced visual reference", () => {
  const audit = auditPingshanBraking();
  const [alert, visual] = audit.references;
  assert.equal(alert.first_alert_tick, 280);
  assert.equal(alert.train_entered_tick, 407);
  assert.equal(alert.unbraked_lead_s, 12.7);
  assert.equal(alert.distance_m, 107 / 3.6 * 12.7);
  assert.equal(visual.distance_m, 148);
  assert.equal(visual.speed_kmh, 106);
  assert.equal(alert.results.length, 9);
  assert.equal(visual.results.length, 9);
  assert.equal(alert.results.filter(row => row.stop_status === "before_crossing").length, 4);
  assert.equal(visual.results.filter(row => row.stop_status === "before_crossing").length, 0);
  assert.deepEqual(audit, auditPingshanBraking());
});

test("detector offset moves the first sample, with no alert on the train entry step", () => {
  const shifted = runPingshanReplay("detector-train", { period_ticks: 10, phase_ticks: 8 });
  assert.equal(shifted.detection.first_train_alert_tick, 278);
  const tooLate = runPingshanReplay("detector-train", { period_ticks: 150, phase_ticks: 107 });
  assert.equal(tooLate.detection.first_occupied_tick, 407);
  assert.equal(tooLate.detection.first_train_alert_tick, null);
  assert.deepEqual(shifted.train_events, tooLate.train_events);
  assert.throws(() => runPingshanReplay("detector-train", { period_ticks: 10, phase_ticks: 10 }), /Invalid rail obstruction detector/);
});

test("sweeps every sampling phase and keeps phases without an alert in the denominator", () => {
  const sweep = sweepPingshanDetectorTiming();
  const oneSecond = sweep.periods.find(row => row.period_ticks === 10);
  assert.deepEqual(oneSecond.lead_range_s, [12, 12.9]);
  assert.equal(oneSecond.phases_without_alert, 0);
  assert.deepEqual(oneSecond.braking.map(row => row.phases_stopping_before_crossing), [6, 3, 1, 0]);
  const stress = sweep.periods.find(row => row.period_ticks === 150);
  assert.equal(stress.phases_without_alert, 21);
  assert.deepEqual(stress.lead_range_s, [0.1, 12.9]);
  assert.equal(stress.phases.length, 150);
});

test("a clear sample breaks a detector streak and resetting the world clears it", () => {
  const { scenario, actions } = createPingshanReplay("detector-train", { confirmation_samples: 3 });
  const obstacle = actions[277].physics.objects[0];
  actions[249].physics = { objects: [{ ...obstacle, id: "brief-obstacle" }] };
  actions[269].physics = { cleared_objects: ["brief-obstacle"] };
  const world = new CorridorWorld();
  const run = () => {
    world.reset(scenario);
    const events = actions.flatMap(action => world.step(action).events);
    const samples = events.filter(e => e.type === "rail_obstruction_sample" && e.tick >= 250 && e.tick <= 300);
    assert.deepEqual(samples.map(e => [e.tick, e.occupied_sample_streak]), [[250, 1], [260, 2], [270, 0], [280, 1], [290, 2], [300, 3]]);
    assert.equal(events.find(e => e.type === "rail_obstruction_alert").tick, 300);
    return events;
  };
  assert.deepEqual(run(), run());
  assert.throws(() => runPingshanReplay("detector-train", { confirmation_samples: 0 }), /Invalid rail obstruction detector/);
});

test("persistent occupancy is confirmed later while brief occupancy is filtered", () => {
  const report = comparePingshanConfirmation();
  assert.deepEqual(report.cases.map(row => row.persistent.alert_lead_s), [12.7, 10.7, 9.7]);
  assert.deepEqual(report.cases.map(row => row.transient.first_train_alert_tick), [280, null, null]);
  assert(report.cases.every(row => row.transient.occupied_samples === 1));
});
