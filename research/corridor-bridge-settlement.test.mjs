import assert from "node:assert/strict";
import test from "node:test";

import { compareBridgeSettlement } from "./corridor-bridge-settlement-demo.mjs";
import { compileBridgeSettlement } from "./corridor-bridge-settlement.mjs";

const panel = { id: "panel", lane_id: "span", from_s_m: 25, to_s_m: 35,
  posted_speed_mps: 8, vertical_accel_limit_mps2: 0.5, closure_offset_m: 0.3 };
const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);

test("a localized settlement gives a continuous elevation and grade and a curvature-derived speed cap", () => {
  const profile = compileBridgeSettlement(panel, -0.15);
  assert.deepEqual(profile.sample(24), { offset_m: 0, grade: 0, curvature_per_m: 0 });
  assert.deepEqual(profile.sample(36), { offset_m: 0, grade: 0, curvature_per_m: 0 });
  close(profile.sample(25).offset_m, 0);
  close(profile.sample(35).grade, 0);
  close(profile.sample(27.5).offset_m, -0.075);
  close(profile.sample(27.5).grade, -0.015 * Math.PI);
  close(profile.sample(30).offset_m, -0.15);
  close(profile.sample(30).curvature_per_m, 0.003 * Math.PI ** 2);
  assert.equal(profile.road_incident.effect, "restricted");
  close(profile.road_incident.speed_limit_mps, Math.sqrt(0.5 / (0.003 * Math.PI ** 2)));
  assert.deepEqual(profile.road_incident.lane_ranges, [{ lane_id: "span", from_s_m: 25, to_s_m: 35 }]);
});

test("reported, restricted and closed status come from the same signed offset and declared thresholds", () => {
  assert.equal(compileBridgeSettlement(panel, 0.005).road_incident.effect, "reported");
  const lifted = compileBridgeSettlement(panel, 0.15);
  assert.equal(lifted.road_incident.effect, "restricted");
  close(lifted.sample(30).offset_m, 0.15);
  assert.deepEqual(lifted.road_incident, compileBridgeSettlement(panel, -0.15).road_incident);
  const closed = compileBridgeSettlement(panel, -0.3).road_incident;
  assert.equal(closed.effect, "closed");
  assert.equal(closed.speed_limit_mps, undefined);
  assert.equal(closed.measurements.surface_offset_m, 0.3);
  assert.throws(() => compileBridgeSettlement({ ...panel, to_s_m: 25 }, 0), /geometry/i);
  assert.throws(() => compileBridgeSettlement(panel, Infinity), /offset/i);
});

test("the same network slows, holds and detours by measured severity and reopens after repair", () => {
  const { baseline, staged, onset_tick, reopen_tick, finish_tick } = compareBridgeSettlement();
  assert.equal(baseline.demand_sha256, staged.demand_sha256);
  assert.deepEqual(staged.panel_timeline.map(row => row.effect), ["reported", "restricted", "closed", "restricted", "cleared"]);
  assert.deepEqual(staged.approach_timeline, [[onset_tick, "closed"], [reopen_tick, "cleared"]]);
  assert.equal(staged.panel_timeline.at(-1).tick, finish_tick);
  assert.deepEqual(staged.detours, ["detour"]);
  assert(staged.tunnel_entries.detour > onset_tick && staged.tunnel_entries.detour < reopen_tick);
  assert.deepEqual(baseline.detours, []);
  assert.deepEqual(staged.exposed_ids, ["exposed"]);
  assert.equal(staged.first_exposed_hold_tick, onset_tick);
  assert.equal(staged.first_exposed_move_tick, reopen_tick);
  assert(staged.first_approach_hold_tick >= onset_tick && staged.first_approach_hold_tick < reopen_tick);
  assert(staged.mild_peak_mps > 0 && staged.mild_peak_mps <= staged.panel_timeline[1].speed_limit_mps + 1e-8);
  assert(staged.repair_peak_mps > staged.mild_peak_mps && staged.repair_peak_mps <= staged.panel_timeline[3].speed_limit_mps + 1e-8);
  for (const id of ["committed", "mild-probe", "exposed"]) assert(staged.exits[id] > baseline.exits[id]);
  for (const id of ["downstream", "lower", "adjacent"]) assert.equal(staged.exits[id], baseline.exits[id]);
  for (const run of [baseline, staged]) {
    assert.equal(Object.keys(run.exits).length, 8);
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.audit.swept_actors.inconclusive_intervals, 0);
  }
});
