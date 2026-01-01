import assert from "node:assert/strict";
import test from "node:test";

import { compareLateObstacleImpact } from "./corridor-late-obstacle-impact.mjs";

test("early obstacle knowledge yields while late contact is solved and transferred to the corridor", () => {
  const { absent, early, late, "late-shifted": shifted, "moving-hit": moving, "moving-clear": clear } =
    compareLateObstacleImpact();
  assert.equal(absent.contacts.length, 0);
  assert.equal(early.contacts.length, 0);
  assert(early.paused_transfer_tick > 0);
  assert(early.first_transfer_end_tick > early.clear_tick);
  assert.equal(early.safety_brakes, 0);
  assert(early.sweep.intervals_with_selected_actor > 0);
  assert.equal(early.sweep.overlapping_intervals + early.sweep.inconclusive_intervals, 0);
  assert(early.stopped_at_refuge);
  assert.equal(late.takeover_progress > 0 && late.takeover_progress < 1, true);
  assert(late.full_braking_contact_s > 0 && late.full_braking_contact_s <= 0.1);
  const [contact] = late.contacts;
  assert.equal(contact.kind, "object");
  assert.deepEqual(new Set(contact.agent_ids), new Set(["ego", "late-crate"]));
  assert(contact.contact_time_ns > (contact.tick - 1) * 100_000_000 && contact.contact_time_ns <= contact.tick * 100_000_000);
  assert(contact.normal_impulse_ns > 0 && contact.dissipated_energy_j > 0);
  assert(late.takeover_swept_lanes.includes("inner") && late.takeover_swept_lanes.includes("middle"));
  assert.deepEqual(new Set(late.blocked_at_rest), new Set(["inner", "middle"]));
  assert(late.rest_tick < late.clear_tick);
  assert.deepEqual(late.removed, ["ego"]);
  assert(late.follower_past_obstacle_tick > absent.follower_past_obstacle_tick && late.follower_wait_ticks > 0);
  assert(early.follower_past_obstacle_tick > absent.follower_past_obstacle_tick);
  assert(late.exits.follower > late.follower_past_obstacle_tick);
  assert.equal(late.exits.deck, early.exits.deck);
  assert.equal(late.exits.deck, absent.exits.deck);
  assert.equal(late.takeover_tick, 159);
  assert.equal(shifted.takeover_tick, 161);
  assert.equal(shifted.contacts[0].tick, shifted.takeover_tick);
  assert.equal(shifted.exits.deck, late.exits.deck);
  assert.equal(moving.takeover_tick, 159);
  assert(moving.braking_overlap_window_s[0] < moving.braking_overlap_window_s[1]);
  assert(moving.contacts.length >= 1);
  // The impact happens in the takeover tick. With the 4.63 × 1.78 m, 1275 kg car the slowed crate is pushed again in the
  // next two ticks, each push far weaker than the impact (5586, 175 and 66 N·s; 5729, 303 and 0.15 N·s with the same
  // footprint at the legacy 1500 kg); the 4.5 × 1.85 m car's second contact fell in the same tick.
  assert(moving.contacts[0].contact_time_ns > 15_800_000_000 && moving.contacts[0].contact_time_ns <= 15_900_000_000);
  moving.contacts.forEach((event, index) => {
    assert.equal(event.kind, "object");
    assert.deepEqual(event.agent_ids, ["ego", "late-crate"]);
    assert(event.tick >= moving.takeover_tick);
    // The external feed accepts a contact anywhere in the closed step interval; a push already touching at the step start
    // is reported at that start (16.0 s for the third contact).
    assert(event.contact_time_ns >= (event.tick - 1) * 100_000_000 && event.contact_time_ns <= event.tick * 100_000_000);
    if (index > 0) {
      assert(event.tick >= moving.contacts[index - 1].tick);
      assert(event.normal_impulse_ns < moving.contacts[0].normal_impulse_ns);
    }
  });
  // The crate came at the car at 16 m/s along x and the impact takes out nearly all of it. The legacy 1500 kg car left it
  // at +0.32 m/s; the 1275 kg preset car (reduced mass with the 350 kg crate 274.6 kg, was 283.8 kg) leaves it at
  // -0.03 m/s, so the old `> 0` sat on the mass ratio. Pinned as the change in x velocity (15.97 m/s, was 16.32 m/s).
  assert(moving.object_velocity_after_contact_mps[0] - -16 > 15);
  assert(moving.rest_tick < moving.clear_tick);
  assert.deepEqual(moving.removed, ["ego"]);
  assert(moving.follower_past_obstacle_tick > clear.follower_past_obstacle_tick);
  assert.equal(moving.exits.deck, clear.exits.deck);
  assert.equal(clear.takeover_tick, undefined);
  assert.deepEqual(clear.contacts, []);
  assert(clear.stopped_at_refuge);
  assert.equal(clear.sweep.overlapping_intervals + clear.sweep.inconclusive_intervals, 0);
});
