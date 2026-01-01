import assert from "node:assert/strict";
import test from "node:test";

test("median containment, rollover intrusion, and solved opposing contact have distinct traffic outcomes", async () => {
  const { compareMedianIntrusion } = await import("./corridor-median-intrusion.mjs");
  const { contained, rollover, impact } = compareMedianIntrusion();
  assert.equal(contained.first_opposing_exposure_tick, null);
  assert.equal(contained.contacts.length, 0);
  assert(rollover.first_opposing_exposure_tick > 0);
  assert(rollover.rollover_roll_rad > 1.5);
  const flight = rollover.rollover_diagnostics;
  assert(flight.takeover_tick < flight.trip_tick && flight.trip_tick < flight.first_landing_tick);
  assert(flight.first_landing_tick < flight.settled_tick && flight.airborne_ticks > 0);
  assert(flight.ground_impulse_ns > 0 && flight.maximum_penetration_m < 0.01);
  assert.deepEqual(rollover.departing_final_lanes, ["west"]);
  assert.equal(rollover.contacts.length, 0);
  assert(impact.first_opposing_exposure_tick >= 1);
  const [first] = impact.contacts;
  assert.deepEqual(new Set(first.agent_ids), new Set(["departing", "west-lead"]));
  assert(first.normal_impulse_ns > 0);
  assert(first.contact_time_ns > (first.tick - 1) * 100_000_000 && first.contact_time_ns <= first.tick * 100_000_000);
  assert.deepEqual(impact.removed.toSorted(), ["departing", "west-lead"]);
  assert(rollover.exits["west-follow"] > contained.exits["west-follow"]);
  assert(impact.exits["west-follow"] > contained.exits["west-follow"]);
  assert.equal(rollover.exits.deck, contained.exits.deck);
  assert.equal(impact.exits.deck, contained.exits.deck);
});

test("median intrusion visibility separates ambient conditions from the core obstruction protection", async () => {
  const { compareMedianVisibility } = await import("./corridor-median-intrusion.mjs");
  const { cases: { clear, occluded, fog }, reaction_delay_ticks } = compareMedianVisibility();
  assert(clear.first_visible_tick < occluded.first_visible_tick);
  assert.equal(clear.first_speed_cap_tick, clear.first_visible_tick + reaction_delay_ticks + 1);
  assert(clear.first_speed_cap_tick < clear.first_obstruction_wait_tick);
  assert(occluded.target_status_counts.occluded > 0);
  assert(fog.target_status_counts.attenuated > 0);
  assert.equal(fog.first_speed_cap_tick, null);
  assert(fog.first_brake_tick > clear.first_brake_tick);
  assert(fog.first_obstruction_wait_tick >= fog.first_brake_tick);
  assert(clear.first_lidar_return_tick >= clear.first_opposing_exposure_tick);
  assert.equal(clear.first_lidar_return_tick, occluded.first_lidar_return_tick);
  assert.equal(fog.first_lidar_return_tick, null);
  for (const row of [occluded, fog]) {
    assert.equal(row.first_opposing_exposure_tick, clear.first_opposing_exposure_tick);
    assert.deepEqual(row.departing_final_position_m, clear.departing_final_position_m);
    assert.equal(row.exits.deck, clear.exits.deck);
  }
});

test("driver attention and response delay change distinct parts of the same warning sequence", async () => {
  const { compareMedianDriverResponse } = await import("./corridor-median-intrusion.mjs");
  const { cases: { reference, delayed, "attention-gap": attentionGap } } = compareMedianDriverResponse();
  assert.equal(reference.first_visible_tick, delayed.first_visible_tick);
  assert.equal(reference.first_visible_tick, attentionGap.first_visible_tick);
  assert.equal(delayed.first_noticed_tick, reference.first_noticed_tick);
  assert(attentionGap.first_noticed_tick > reference.first_noticed_tick);
  assert(reference.first_brake_tick < delayed.first_brake_tick);
  assert(delayed.first_brake_tick < attentionGap.first_brake_tick);
  for (const sample of [reference, delayed, attentionGap]) {
    assert.equal(sample.first_speed_cap_tick, sample.first_noticed_tick + sample.driver_response.reaction_delay_ticks + 1);
    assert.equal(sample.first_brake_tick, sample.first_speed_cap_tick);
    assert.equal(sample.first_opposing_exposure_tick, reference.first_opposing_exposure_tick);
    assert.equal(sample.exits.deck, reference.exits.deck);
    assert.equal(sample.contacts.length, 0);
  }
});
