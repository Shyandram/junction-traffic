import assert from "node:assert/strict";
import test from "node:test";

import { createVdLaneTransferAudit } from "./vd-lane-transfer-audit.mjs";

const transfer = (id, speed, progress = 0.5) => ({ id, velocity_mps: [speed, 0, 0], wait_reason: speed ? null : "lane_change_target",
  lane_change: { zone_id: "dashed", progress } });
const event = (type, agent_id, rest = {}) => ({ type, agent_id, zone_id: "dashed", ...rest });
const frame = (tick, agents, events = []) => ({ observation: { tick, agents }, events: events.map(value => ({ tick, ...value })) });

test("audits completed transfer times, active stops, start speed, and distinct blocked vehicles", () => {
  const audit = createVdLaneTransferAudit(100_000_000);
  audit.step(frame(1, [transfer("a", 1), transfer("b", 0)], [
    event("lane_change_intent", "a"), event("lane_change_start", "a", { speed_mps: 0 }),
    event("lane_change_start", "b", { speed_mps: 2 }), event("lane_change_blocked", "c", { reason: "target_follower" }),
  ]));
  audit.step(frame(2, [transfer("b", 0), transfer("c", 0)], [
    event("lane_change_end", "a"), event("lane_change_blocked", "c", { reason: "target_follower" }),
    event("lane_change_start", "c"), event("safety_brake", "b"),
  ]));
  audit.step(frame(3, [transfer("b", 1), transfer("c", 0)]));
  audit.step(frame(4, [transfer("c", 0, 0.25)], [event("lane_change_end", "b")]));
  assert.deepEqual(audit.result(), {
    intents: 1, starts: 3, finishes: 2, safety_brakes: 1, in_progress_at_end: 1,
    vehicles_blocked_by_reason: { target_follower: 1 },
    completed_duration_s: { max: 0.4, median: 0.3 },
    longest_stopped_duration_s: 0.3, zero_speed_starts: 2,
    active_at_end: [{ agent_id: "c", zone_id: "dashed", progress: 0.25, duration_s: 0.3,
      stopped_duration_s: 0.3, longest_stopped_duration_s: 0.3, speed_mps: 0, wait_reason: "lane_change_target" }],
  });
});

test("rejects unmatched and duplicate transfer events or active observations", () => {
  let audit = createVdLaneTransferAudit(100_000_000);
  assert.throws(() => audit.step(frame(1, [], [event("lane_change_end", "a")])), /without.*start/i);
  audit = createVdLaneTransferAudit(100_000_000);
  assert.throws(() => audit.step(frame(1, [transfer("a", 0)], [event("lane_change_start", "a"), event("lane_change_start", "a")])),
    /duplicate.*start/i);
  audit = createVdLaneTransferAudit(100_000_000);
  assert.throws(() => audit.step(frame(1, [transfer("a", 0)])), /observation.*without.*start/i);
});
