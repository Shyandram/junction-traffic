import assert from "node:assert/strict";
import test from "node:test";

import { compareFallingObject } from "./corridor-falling-object-demo.mjs";

test("airborne debris becomes localized ground occupancy and leaves deck traffic unchanged", () => {
  const { baseline, fall, release_tick, clear_tick, step_ns } = compareFallingObject();
  const { first_block_tick, settle_tick, blocked_lanes, swept_blocked_lanes, airborne_over_road_ticks, contact } = fall;
  assert(airborne_over_road_ticks > 0);
  assert(first_block_tick > release_tick && first_block_tick < settle_tick && settle_tick < clear_tick);
  assert.deepEqual(blocked_lanes, ["ground"]);
  assert.deepEqual(swept_blocked_lanes, ["ground"]);
  assert.deepEqual(contact.agent_ids, ["falling-debris", "ground-support"]);
  assert(contact.contact_time_ns > first_block_tick * step_ns && contact.contact_time_ns < settle_tick * step_ns);
  assert(contact.dissipated_energy_j > 0);
  assert.equal(contact.contact_time_ns, release_tick * step_ns + Math.round(fall.ground_impact.time_s * 1e9));
  assert.equal(contact.normal_impulse_ns, fall.ground_impact.normal_impulse_ns);
  assert.deepEqual(fall.upper_exits, baseline.upper_exits);
});

test("ground traffic waits upstream and clears the road after obstacle removal with no detected overlap", () => {
  const { baseline, fall, clear_tick } = compareFallingObject();
  assert(fall.first_wait_tick !== null && fall.first_wait_tick < clear_tick);
  assert.equal(fall.resume_tick, clear_tick);
  assert.deepEqual(Object.keys(fall.ground_exits).sort(), Object.keys(baseline.ground_exits).sort());
  assert.equal(Object.keys(fall.ground_exits).length + Object.keys(fall.upper_exits).length, 4);
  for (const id of Object.keys(fall.ground_exits)) assert(fall.ground_exits[id] > baseline.ground_exits[id]);
  assert.equal(fall.audit.overlapping_frames, 0);
  assert.equal(fall.audit.swept_actors.overlapping_intervals, 0);
  assert.equal(fall.audit.swept_actors.inconclusive_intervals, 0);
});
