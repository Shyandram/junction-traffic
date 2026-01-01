import assert from "node:assert/strict";
import test from "node:test";

test("physical car and motorcycle contact changes roadway occupancy and the bike's mounted sensor", async () => {
  const { compareMotorcycleImpact } = await import("./corridor-motorcycle-impact.mjs");
  const { braking, impact } = compareMotorcycleImpact();
  assert.equal(braking.contact_count, 0);
  assert(impact.contact_count > 0);
  assert.equal(impact.first_contact.kind, "side");
  assert.deepEqual(new Set(impact.first_contact.agent_ids), new Set(["car", "bike"]));
  assert(impact.first_contact.normal_impulse_ns > 0);
  assert(impact.bike.damage.crush_m.front > 0);
  assert(impact.bike.damage.components.some(row => row.id === "suspension-front" && row.state === "failed"));
  assert(impact.physical_bike_bounds_m);
  assert.deepEqual(impact.bike.body_bounds_m, impact.physical_bike_bounds_m);
  assert.deepEqual(impact.bike.position_m, impact.physical_bike_position_m);
  assert(impact.bike.blocked_lane_ids.includes("ground"));
  assert(!braking.bike.blocked_lane_ids.includes("ground"));
  assert(!impact.bike.blocked_lane_ids.includes("deck"));
  assert(impact.radar_sample_before_failure);
  assert.equal(impact.radar_failure_tick, impact.radar_component_tick);
  assert.equal(braking.radar_failure_tick, null);
  assert.equal(impact.deck_exit_tick, braking.deck_exit_tick);
  assert.deepEqual(impact.removed.sort(), ["bike", "car"]);
});
