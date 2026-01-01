import assert from "node:assert/strict";
import test from "node:test";

import { compareLandslideDeposits } from "./corridor-landslide-deposit-demo.mjs";
import { compileLandslideDeposit } from "./corridor-landslide-deposit.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const scene = () => createRoadIncidentScene(false);
const ground = scene().map.lanes.find(lane => lane.id === "ground");
const thin = { id: "slope", from_s_m: 52, to_s_m: 72, volume_m3: 5, depth_gradient: 0.08, shoulder_setback_m: 0.55,
  obstruction_depth_m: 0.12, minimum_center_clearance_m: 2.4, grip_scale: 0.35, restricted_speed_mps: 4 };

function close(actual, expected) {
  assert(Math.abs(actual - expected) <= 1e-9, `${actual} differs from ${expected}`);
}

// T2 (G27 1b Task 7C): the thin-layer run's car leaves one tick earlier under "off" (exit tick 269, not 270): nothing clamps its step to the room behind the settled
// rock (6 gap_intrusion records against 2 safety_brakes under pre-g27; no overrun, no contact). The original pins "pre-g27"; the twin changes only that tick.
for (const [legacy, suffix, groundExits] of [["pre-g27", "", [237, 270, 306]], ["off", " (g27-1b)", [237, 269, 306]]]) test(`falling debris removal leaves the thin layer slippery and the deep deposit closed${suffix}`, t => {
  const { baseline, thin, deep, excavation_tick } = compareLandslideDeposits({ fallingObject: true, behaviourLegacy: legacy });
  const reference = baseline.falling_object;
  for (const run of [baseline, thin, deep]) {
    const rock = run.falling_object;
    assert.deepEqual(rock.blocked_lanes, ["ground"]);
    assert.equal(rock.contact_tick, reference.contact_tick);
    assert(rock.contact_tick < rock.settled_tick && rock.settled_tick < rock.removed_tick);
    assert.equal(Object.keys(run.exits).length, 5);
    for (const id of ["deck-0", "deck-1", "downstream"]) assert.equal(run.exits[id], baseline.exits[id]);
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
  }
  assert(thin.falling_object.first_wait_tick < reference.removed_tick);
  assert.equal(thin.falling_object.first_post_removal_acceleration.tick, reference.removed_tick);
  close(reference.first_post_removal_acceleration.mps2, 2.4);
  close(thin.falling_object.first_post_removal_acceleration.mps2, 0.84);
  assert(deep.first_hold_tick < reference.removed_tick && reference.removed_tick < excavation_tick);
  assert.equal(deep.falling_object.first_post_removal_acceleration.tick, excavation_tick);
  assert.deepEqual([baseline, thin, deep].map(run => run.exits["ground-0"]), groundExits);
  t.diagnostic(JSON.stringify({ ground_exit_ticks: [baseline, thin, deep].map(run => run.exits["ground-0"]),
    ground_acceleration_mps2: [reference.first_post_removal_acceleration.mps2, thin.falling_object.first_post_removal_acceleration.mps2],
    object_removal_tick: reference.removed_tick, excavation_tick }));
});

test("a triangular deposit preserves input volume and derives a thin pavement band", () => {
  const { runout_width_m, paved_width_m, obstructed_width_m, centered_clear_width_m, pavement_volume_m3,
    road_incident, surface_patch } = compileLandslideDeposit(ground, thin);
  close(runout_width_m, 2.5);
  close(paved_width_m, 1.95);
  close(obstructed_width_m, 0.45);
  close(centered_clear_width_m, 2.6);
  close(pavement_volume_m3, 3.042);
  assert.equal(road_incident.effect, "restricted");
  assert.equal(road_incident.speed_limit_mps, 4);
  close(road_incident.measurements.debris_depth_m, 0.156);
  close(road_incident.measurements.remaining_width_m, 3.05);
  assert.equal(road_incident.measurements.debris_volume_m3, 5);
  assert.deepEqual(road_incident.lane_ranges, [{ lane_id: "ground", from_s_m: 52, to_s_m: 72 }]);
  assert.deepEqual(surface_patch.min_m.slice(0, 2), [52, -1.75]);
  close(surface_patch.max_m[1], 0.2);
});

test("a larger volume crosses the centered clearance envelope and closes only the affected interval", () => {
  const deposit = compileLandslideDeposit(ground, { ...thin, volume_m3: 16.2 });
  close(deposit.runout_width_m, 4.5);
  close(deposit.paved_width_m, 3.5);
  close(deposit.obstructed_width_m, 2.45);
  close(deposit.pavement_volume_m3, 12.32);
  close(deposit.road_incident.measurements.remaining_width_m, 1.05);
  assert.equal(deposit.centered_clear_width_m, 0);
  assert.equal(deposit.road_incident.effect, "closed");
  assert.equal(deposit.road_incident.speed_limit_mps, undefined);
  assert.deepEqual(deposit.road_incident.lane_ranges, [{ lane_id: "ground", from_s_m: 52, to_s_m: 72 }]);

  const offsetOnly = compileLandslideDeposit(ground, { ...thin, volume_m3: 7.2 });
  close(offsetOnly.road_incident.measurements.remaining_width_m, 2.55);
  close(offsetOnly.centered_clear_width_m, 1.6);
  assert.equal(offsetOnly.road_incident.effect, "closed");
});

test("a left-side deposit on a north-facing lane clips the correct side and elevation", () => {
  const north = { ...ground, centerline_m: [[10, 20, 8], [10, 160, 8]] };
  const { surface_patch } = compileLandslideDeposit(north, { ...thin, side: "left" });
  close(surface_patch.min_m[0], 8.25);
  close(surface_patch.max_m[0], 10.2);
  assert.equal(surface_patch.min_m[1], 72);
  assert.equal(surface_patch.max_m[1], 92);
  assert(surface_patch.min_m[2] > 7.5 && surface_patch.max_m[2] < 8.5);
});

test("a shoulder-only deposit leaves the road open and incompatible geometry is rejected", () => {
  const deposit = compileLandslideDeposit(ground, { ...thin, volume_m3: 0.2 });
  assert.equal(deposit.paved_width_m, 0);
  assert.equal(deposit.pavement_volume_m3, 0);
  assert.equal(deposit.surface_patch, null);
  assert.equal(deposit.road_incident, null);
  assert.throws(() => compileLandslideDeposit(ground, { ...thin, to_s_m: 142 }), /chainage/i);
  assert.throws(() => compileLandslideDeposit(ground, { ...thin, depth_gradient: 0 }), /deposit/i);
  assert.throws(() => compileLandslideDeposit({ ...ground, centerline_m: [[0, 0, 0], [140, 140, 0]] }, thin), /axis-aligned/i);
});

test("the modeled pavement band reduces measured longitudinal acceleration only at its elevation", () => {
  const deposit = compileLandslideDeposit(ground, thin);
  function acceleration(includeGrip) {
    const world = new CorridorWorld();
    world.reset(scene());
    world.step({ target_tick: 1, arrivals: [["road", "ground", "ground", 64.75], ["deck", "span", "exit", 24.75]]
      .map(([id, start_lane_id, end_lane_id, entry_front_s_m]) => (
        { id, type: "car", start_lane_id, end_lane_id, entry_front_s_m, desired_mps: 8, entry_speed_mps: 0 }
      )) });
    const { applied_actions } = world.step({ target_tick: 2, physics: { road_incidents: [deposit.road_incident],
      ...(includeGrip && { surface_patches: [deposit.surface_patch] }) } });
    return [applied_actions.road.acceleration_mps2, applied_actions.deck.acceleration_mps2];
  }
  const [dryRoad, dryDeck] = acceleration(false);
  const [wetRoad, wetDeck] = acceleration(true);
  close(dryRoad, 2.4);
  close(wetRoad, 0.84);
  close(wetDeck, dryDeck);
});

test("a deeper deposit holds the approach until excavation while through and elevated controls complete", () => {
  const { baseline, thin, deep, install_tick, excavation_tick, cleanup_tick } = compareLandslideDeposits();
  assert(thin.first_entry_tick > install_tick && thin.first_entry_tick < excavation_tick);
  assert(deep.first_hold_tick > install_tick && deep.first_hold_tick < excavation_tick);
  assert(deep.first_entry_tick >= excavation_tick && deep.first_entry_tick < cleanup_tick);
  assert(thin.restricted_passages > 0 && deep.restricted_passages > 0);
  close(thin.restricted_peak_mps, 4);
  close(deep.restricted_peak_mps, 4);
  assert.deepEqual(deep.incident_events, [[install_tick, "closed"], [excavation_tick, "restricted"], [cleanup_tick, "cleared"]]);
  assert.deepEqual(deep.patch_events, [[install_tick, "applied"], [excavation_tick, "updated"], [cleanup_tick, "cleared"]]);
  for (const id of ["ground-0", "ground-1"]) {
    assert(baseline.exits[id] < thin.exits[id] && thin.exits[id] < deep.exits[id]);
  }
  for (const id of ["downstream", "deck-0", "deck-1"]) {
    assert.equal(thin.exits[id], baseline.exits[id]);
    assert.equal(deep.exits[id], baseline.exits[id]);
  }
  for (const run of [baseline, thin, deep]) {
    assert.equal(Object.keys(run.exits).length, 5);
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.audit.swept_actors.inconclusive_intervals, 0);
  }
});
