import assert from "node:assert/strict";
import test from "node:test";

import { measureLateralPullover as trial } from "./corridor-lateral-pullover-demo.mjs";

test("an inner-lane fault reuses both legal lateral transfers to reach the refuge", () => {
  const { events, actor, sweep } = trial();
  assert.deepEqual(events.filter(row => row.type === "lane_change_end").map(row => row.target_lane_id), ["middle", "outer"]);
  assert.equal(events.find(row => row.type === "vehicle_failure").pullover_id, "edge-refuge");
  assert.equal(actor.lane_id, "deceleration");
  assert(Math.abs(actor.s_m + actor.length_m / 2 - 90) < 1e-6);
  assert.equal(actor.vehicle_failure.state, "awaiting_recovery");
  assert.equal(sweep.overlapping_intervals, 0);
  assert.equal(sweep.inconclusive_intervals, 0);
});

test("a vehicle waits finitely when the second transfer is shut or misses the first window", () => {
  for (const blocked of [trial("closed"), trial("marking")]) {
    assert.deepEqual(blocked.events.filter(row => row.type === "lane_change_end").map(row => row.target_lane_id), ["middle"]);
    assert.equal(blocked.events.filter(row => row.type === "vehicle_failure_stop").length, 1);
    assert.equal(blocked.actor.lane_id, "middle");
    assert.equal(blocked.actor.vehicle_failure.state, "awaiting_recovery");
    assert.equal(blocked.actor.vehicle_failure.unreached_refuge_lane_id, "deceleration");
  }
  const late = trial("late");
  assert.equal(late.events.find(row => row.type === "vehicle_failure").state, "braking_in_lane");
  assert.equal(late.actor.lane_id, "inner");
  assert.equal(late.actor.vehicle_failure.state, "awaiting_recovery");
});

test("after finding a lateral gap, the vehicle can still stop behind traffic short of the refuge", () => {
  const { events, actor, sweep } = trial("occupied");
  const rejection = events.find(row => row.type === "lane_change_blocked" && row.zone_id === "out-2");
  const move = events.find(row => row.type === "lane_change_start" && row.zone_id === "out-2");
  assert.equal(rejection.reason, "target_follower");
  assert(move.tick > rejection.tick);
  assert.equal(actor.lane_id, "outer");
  assert.equal(actor.vehicle_failure.stop_reason, "refuge_wait_timeout");
  assert.equal(actor.vehicle_failure.unreached_refuge_lane_id, "deceleration");
  assert.equal(sweep.overlapping_intervals, 0);
  assert.equal(sweep.inconclusive_intervals, 0);
});

test("a marking restriction lifted while the vehicle still has a feasible window allows the second transfer", () => {
  const clear = trial();
  const ordinarySecondStart = clear.events.find(row => row.type === "lane_change_start" && row.zone_id === "out-2").tick;
  const reopened = trial("marking", { markingUntil: ordinarySecondStart + 25 });
  const blocked = reopened.events.find(row => row.type === "lane_change_blocked" && row.zone_id === "out-2");
  assert.equal(blocked.reason, "temporary_marking");
  assert(reopened.events.find(row => row.type === "lane_change_start" && row.zone_id === "out-2").tick > blocked.tick);
  assert.equal(reopened.actor.lane_id, "deceleration");
});

test("refuge closure triggers one reroute to an available backup and preserves the original vehicle", () => {
  const { events, actor, sweep } = trial("backup-before");
  assert.equal(events.find(row => row.type === "vehicle_failure").pullover_id, "edge-refuge");
  const revisions = events.filter(row => row.type === "vehicle_failure_replanned");
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].tick, 12);
  assert.equal(revisions[0].previous_pullover_id, "edge-refuge");
  assert.equal(revisions[0].pullover_id, "backup-refuge");
  assert.deepEqual(events.filter(row => row.type === "lane_change_end").map(row => row.target_lane_id), ["middle", "outer"]);
  assert.equal(actor.id, "ego");
  assert.equal(actor.lane_id, "backup");
  assert.equal(sweep.overlapping_intervals + sweep.inconclusive_intervals, 0);
});

test("closure during a transfer keeps both-lane commitment until the transfer ends", () => {
  const { events, atClosure, actor, sweep } = trial("backup-during");
  assert.equal(atClosure.lane_change.target_lane_id, "middle");
  assert.equal(atClosure.vehicle_failure.pullover_id, "edge-refuge");
  const finish = events.find(row => row.type === "lane_change_end");
  const revision = events.find(row => row.type === "vehicle_failure_replanned");
  assert.equal(revision.tick, finish.tick + 1);
  assert.equal(actor.lane_id, "backup");
  assert.equal(sweep.overlapping_intervals + sweep.inconclusive_intervals, 0);
});

test("debris occupying the berth triggers replanning after the committed lane change", () => {
  const { events, actor, sweep } = trial("debris");
  const replan = events.find(row => row.type === "vehicle_failure_replanned");
  assert.equal(replan.reason, "berth_occupied");
  assert.equal(replan.blocker_id, "debris");
  assert.equal(replan.tick, events.find(row => row.type === "lane_change_end").tick + 1);
  assert.equal(actor.lane_id, "backup");
  assert.equal(sweep.overlapping_intervals + sweep.inconclusive_intervals, 0);
});

test("a swept-only crossing and an elevated obstacle preserve the original refuge", () => {
  const elevated = trial("debris-elevated");
  const passing = trial("debris-sweep");
  const moved = passing.debrisEvents.find(row => row.type === "physics_object_motion");
  assert(moved.swept_blocked_lane_ids.includes("deceleration"));
  assert(!moved.blocked_lane_ids.includes("deceleration"));
  for (const { events, actor } of [elevated, passing]) {
    assert(!events.some(row => row.type === "vehicle_failure_replanned"));
    assert.equal(actor.lane_id, "deceleration");
    assert.equal(actor.vehicle_failure.pullover_id, "edge-refuge");
  }
});

test("obstructed refuge without an alternative leaves the original car stopped short of the debris", () => {
  const { events, actor } = trial("debris-no-backup");
  assert(!events.some(row => row.type === "vehicle_failure_replanned"));
  assert(events.some(row => row.type === "vehicle_failure_stop" && row.stop_reason === "refuge_wait_timeout"));
  assert.equal(actor.vehicle_failure.unreached_refuge_lane_id, "deceleration");
  assert(Math.hypot(...actor.velocity_mps) === 0);
  assert(actor.position_m[0] + actor.length_m / 2 < 715 - 0.35);
});

test("debris clearance before the wait expires releases the original plan", () => {
  const { events, actor } = trial("debris-no-backup", { clearDebrisAt: 500 });
  assert(!events.some(row => row.type === "vehicle_failure_replanned"));
  assert.equal(actor.lane_id, "deceleration");
  assert.equal(actor.vehicle_failure.pullover_id, "edge-refuge");
});

test("a new object ahead can pause a committed lane change and release the same transfer", () => {
  const { events, pausedTransfer, sweep, actor } = trial("debris-transfer");
  assert.equal(pausedTransfer.zone_id, "out-1");
  assert(pausedTransfer.progress > 0 && pausedTransfer.progress < 1);
  assert(pausedTransfer.tick < 100);
  const first = events.filter(row => row.zone_id === "out-1");
  assert.equal(first.filter(row => row.type === "lane_change_start").length, 1);
  assert(first.find(row => row.type === "lane_change_end").tick > 100);
  assert(!events.some(row => row.type === "vehicle_failure_replanned"));
  assert.equal(actor.lane_id, "deceleration");
  assert.equal(sweep.overlapping_intervals + sweep.inconclusive_intervals, 0);
});
