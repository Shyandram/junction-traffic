// v0.7 T2: unit tests of the lockup measurement (no core). Every frame list is hand-built; the expected values are worked out in
// the comments (rules register K-240). Step 0.1 s; `stallThresholdS` / `pendingAgeBoundS` are passed small so the lists stay short.
import assert from "node:assert/strict";
import test from "node:test";

import { lockupMetrics } from "./lockup-metrics.mjs";

const frame = (tick, { agents = [], events = [], signals } = {}) =>
  ({ type: "frame", observation: { tick, time_ns: tick * 100_000_000, agents, pending: { pedestrian: 99 }, ...(signals && { signals }) }, events });
const car = (id, wait_reason = null, speed = 0) =>
  ({ id, type: "car", valid: true, wait_reason, velocity_mps: [speed, 0, 0] });
const walker = (id, crosswalk_id, speed = 0) =>
  ({ id, type: "pedestrian", crosswalk_id, velocity_mps: [speed, 0, 0] });
const despawn = (tick, agent_id, agent_type = "car", extra = {}) => ({ type: "despawn", agent_id, agent_type, tick, ...extra });
const requested = (tick, agent_id, crosswalk_id) => ({ type: "pedestrian_requested", agent_id, agent_type: "pedestrian", crosswalk_id, tick });
const spawned = (tick, agent_id, crosswalk_id) => ({ type: "spawn", agent_id, agent_type: "pedestrian", crosswalk_id, tick });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ""} ${actual} vs ${expected}`);

test("v07 lockupMetrics reports the longest stretch without a completed vehicle on a synthetic frame list", () => {
  // Frames 0..100 (0 to 10.0 s). Completions at tick 10 (1.0 s) and tick 15 (1.5 s). Gaps: 0 to 1.0, 1.0 to 1.5, 1.5 to 10.0 = 8.5.
  const frames = range(0, 100).map(tick => frame(tick, {
    agents: [car("west-1")],
    events: tick === 10 ? [despawn(10, "west-0")] : tick === 15 ? [despawn(15, "west-1")] : [],
  }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 5 });
  near(metrics.longest_no_completion_s, 8.5);
  assert.equal(metrics.vehicles_completed, 2);
  assert.equal(metrics.stalls.filter(stall => stall.scope === "global").length, 1);
  near(metrics.stalls.find(stall => stall.scope === "global").length_s, 8.5);
  // a threshold above the gap reports no global stall
  assert.equal(lockupMetrics(frames, null, { stallThresholdS: 9 }).stalls.filter(stall => stall.scope === "global").length, 0);
  // the events argument form gives the same result
  const flat = frames.flatMap(row => row.events);
  near(lockupMetrics(frames.map(row => ({ ...row, events: [] })), flat, { stallThresholdS: 5 }).longest_no_completion_s, 8.5);
});

test("v07 lockupMetrics computes pedestrian pending age from pedestrian_requested and crosswalk_enter events, not from frame counts", () => {
  // ped-a requested at tick 10 (1.0 s), enters (spawn) at tick 60 (6.0 s): age 5.0. ped-b requested at tick 20 (2.0 s) and never
  // starts; the last frame is tick 100 (10.0 s): censored age 8.0. The frames' `pending.pedestrian` (99) is a decoy.
  const events = { 10: [requested(10, "ped-a", "cross-a")], 20: [requested(20, "ped-b", "cross-a")], 60: [spawned(60, "ped-a", "cross-a")] };
  const frames = range(0, 100).map(tick => frame(tick, { events: events[tick] ?? [] }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 1000, pendingAgeBoundS: 6 });
  const crosswalk = metrics.per_crosswalk.find(row => row.id === "cross-a");
  near(crosswalk.max_pending_age_s, 8.0);
  assert.equal(crosswalk.started, 1);
  assert.equal(crosswalk.still_pending_at_end, 1);
  assert.equal(crosswalk.over_bound, 1, "only the censored pedestrian is at or over 6 s");
  near(metrics.pending_age_started_s.max, 5.0);
  // `pedestrian_crosswalk_enter` starts a wait the same way as `spawn`
  const itinerary = lockupMetrics(range(0, 100).map(tick => frame(tick, {
    events: tick === 10 ? [requested(10, "ped-c", "cross-a")] : tick === 40 ? [{ type: "pedestrian_crosswalk_enter", agent_id: "ped-c", agent_type: "pedestrian", crosswalk_id: "cross-a", tick }] : [],
  })), null, { stallThresholdS: 1000 });
  near(itinerary.pending_age_started_s.max, 3.0);
});

test("v07 lockupMetrics reports a stall confined to one crosswalk or one approach even when other vehicles complete", () => {
  // west-1 is in the network for the whole run and never completes; east vehicles east-k are present ticks 10(k-1) to 10k and
  // complete at tick 10k (k = 1..10). cross-a has a queued pedestrian for the whole run and no one finishes; cross-b has a pedestrian
  // requested at tick 0 that finishes at tick 10 (1.0 s).
  const frames = range(0, 100).map(tick => {
    const k = Math.floor(tick / 10) + 1;
    const events = [];
    if (tick > 0 && tick % 10 === 0) events.push(despawn(tick, `east-${tick / 10}`));
    if (tick === 0) events.push(requested(0, "ped-a1", "cross-a"), requested(0, "ped-b1", "cross-b"));
    if (tick === 10) events.push(despawn(10, "ped-b1", "pedestrian", { crosswalk_id: "cross-b" }));
    return frame(tick, { agents: [car("west-1", "queue"), ...(k <= 10 ? [car(`east-${k}`, "signal")] : [])], events });
  });
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 5 });
  near(metrics.longest_no_completion_s, 1.0, "east keeps completing: no global stall");
  assert.equal(metrics.stalls.some(stall => stall.scope === "global"), false);
  const west = metrics.per_approach.find(row => row.id === "west");
  const east = metrics.per_approach.find(row => row.id === "east");
  near(west.longest_no_completion_s, 10.0);
  near(east.longest_no_completion_s, 1.0);
  near(metrics.per_crosswalk.find(row => row.id === "cross-a").longest_no_completion_s, 10.0);
  near(metrics.per_crosswalk.find(row => row.id === "cross-b").longest_no_completion_s, 1.0);
  assert.deepEqual(metrics.stalls.map(stall => `${stall.scope}:${stall.id}`).sort(), ["approach:west", "crosswalk:cross-a"]);
});

test("v07 lockupMetrics classifies a stall as exit_blocked, pedestrian_band_wait, queue or other from the events", () => {
  const stallOf = (agents, extraEvents = []) => {
    const frames = range(0, 100).map(tick => frame(tick, { agents, events: tick === 0 ? extraEvents : [] }));
    return lockupMetrics(frames, null, { stallThresholdS: 5 }).stalls.filter(stall => stall.scope === "global").map(stall => stall.cause);
  };
  assert.deepEqual(stallOf([car("west-1", "downstream_queue")]), ["exit_blocked"]);
  assert.deepEqual(stallOf([car("west-1", "pedestrian_crossing")]), ["pedestrian_band_wait"]);
  assert.deepEqual(stallOf([car("west-1", "queue")]), ["queue"]);
  assert.deepEqual(stallOf([car("west-1", "signal")]), ["queue"]);
  assert.deepEqual(stallOf([car("west-1", null)]), ["other"]);
  // priority: exit_blocked beats pedestrian_band_wait beats queue
  assert.deepEqual(stallOf([car("west-1", "queue"), car("east-1", "pedestrian_crossing"), car("north-1", "downstream_queue")]), ["exit_blocked"]);
  assert.deepEqual(stallOf([car("west-1", "queue"), car("east-1", "pedestrian_crossing")]), ["pedestrian_band_wait"]);
  // the snapshot is the stall's last frame: a downstream_queue wait that ended before the last frame does not count
  const frames = range(0, 100).map(tick => frame(tick, { agents: [car("west-1", tick < 50 ? "downstream_queue" : "queue")] }));
  assert.deepEqual(lockupMetrics(frames, null, { stallThresholdS: 5 }).stalls.filter(stall => stall.scope === "global").map(stall => stall.cause), ["queue"]);
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 5 });
  assert.equal(metrics.stall_causes.queue, metrics.stalls.filter(stall => stall.cause === "queue").length);
  assert.deepEqual(Object.keys(metrics.stall_causes), ["exit_blocked", "pedestrian_band_wait", "queue", "other"]);
  assert.ok(metrics.stalls.find(stall => stall.scope === "approach").wait_reasons.downstream_queue > 0, "the histogram keeps the earlier reason");
});

test("v07 lockupMetrics counts a vehicle-waits-for-pedestrian and pedestrian-waits-for-vehicle pair as one mutual wait", () => {
  // west-1 waits for pedestrian_crossing, stationary, for 10 s; ped-1 stands still on cross-a for the same 10 s; a second walker
  // ped-2 is moving. Threshold 5 s -> exactly one pair, also with two frames of an interruption not present.
  const frames = range(0, 100).map(tick => frame(tick, { agents: [car("west-1", "pedestrian_crossing"), walker("ped-1", "cross-a"), walker("ped-2", "cross-a", 1.2)] }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 5, linkOf: () => true });
  assert.equal(metrics.mutual_wait_pairs, 1);
  near(metrics.max_mutual_wait_s, 10.0);
  near(metrics.max_stationary_walker_s, 10.0);
  near(metrics.max_vehicle_pedestrian_wait_s, 10.0);
  // the route link decides: not linked -> no pair
  assert.equal(lockupMetrics(frames, null, { stallThresholdS: 5, linkOf: () => false }).mutual_wait_pairs, 0);
  // an interruption splits the pair into two short runs, neither reaches 5 s
  const split = range(0, 100).map(tick => frame(tick, { agents: [car("west-1", tick === 50 ? null : "pedestrian_crossing"), walker("ped-1", "cross-a")] }));
  const splitMetrics = lockupMetrics(split, null, { stallThresholdS: 6, linkOf: () => true });
  assert.equal(splitMetrics.mutual_wait_pairs, 0);
});

test("v07 lockupMetrics ignores pedestrians that are crossing normally", () => {
  // ped-1 requested tick 0, enters tick 5, walks (1.2 m/s) and finishes at tick 80; west-1 stops for it (pedestrian_crossing) while it walks.
  const frames = range(0, 100).map(tick => frame(tick, {
    agents: [...(tick >= 5 && tick < 80 ? [walker("ped-1", "cross-a", 1.2)] : []), car("west-1", tick >= 5 && tick < 80 ? "pedestrian_crossing" : null, tick >= 5 && tick < 80 ? 0 : 5)],
    events: tick === 0 ? [requested(0, "ped-1", "cross-a")] : tick === 5 ? [spawned(5, "ped-1", "cross-a")] : tick === 80 ? [despawn(80, "ped-1", "pedestrian", { crosswalk_id: "cross-a" }), despawn(80, "west-1")] : [],
  }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 20, pendingAgeBoundS: 20, linkOf: () => true });
  assert.equal(metrics.mutual_wait_pairs, 0);
  near(metrics.max_stationary_walker_s, 0);
  assert.equal(metrics.stalls.length, 0);
  assert.equal(metrics.over_bound_pedestrians, 0);
  assert.equal(metrics.per_crosswalk[0].completed, 1);
});

test("v07 lockupMetrics splits a pending pedestrian's wait by cause: walker_active, signal_not_green, vehicle_blocked", () => {
  // cross-a uses signal group walk-ns: red at tick 0, green from tick 20. ped-a and ped-b are requested at tick 0; ped-a enters at
  // tick 40 and finishes at tick 60; ped-b enters at tick 70 and finishes at tick 79. Per frame k >= 1 a pending pedestrian waits dt = 0.1 s:
  //   frames 1..19  red                      -> signal_not_green  1.9 s each
  //   frames 20..39 green, nobody walking    -> vehicle_blocked   2.0 s each
  //   frames 40..59 ped-a walking            -> walker_active     2.0 s (ped-b only)
  //   frames 60..69 green, nobody walking    -> vehicle_blocked   1.0 s (ped-b only)
  // totals: signal 3.8, vehicle 5.0, walker 2.0; ped-a age 4.0, ped-b age 7.0; with bound 5.0 ped-b is over and its main cause
  // is vehicle_blocked (3.0 s) -> vehicle-limited.
  const events = {
    0: [requested(0, "ped-a", "cross-a"), requested(0, "ped-b", "cross-a")],
    40: [spawned(40, "ped-a", "cross-a")],
    60: [despawn(60, "ped-a", "pedestrian", { crosswalk_id: "cross-a" })],
    70: [spawned(70, "ped-b", "cross-a")],
    79: [despawn(79, "ped-b", "pedestrian", { crosswalk_id: "cross-a" })],
  };
  const frames = range(0, 79).map(tick => frame(tick, {
    events: events[tick] ?? [],
    signals: tick === 0 ? { "walk-ns": { state: "red" } } : tick === 20 ? { "walk-ns": { state: "green" } } : undefined,
  }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 1000, pendingAgeBoundS: 5, crosswalkSignal: { "cross-a": "walk-ns" } });
  const row = metrics.per_crosswalk[0];
  near(row.wait_seconds_by_cause.signal_not_green, 3.8, "signal");
  near(row.wait_seconds_by_cause.vehicle_blocked, 5.0, "vehicle");
  near(row.wait_seconds_by_cause.walker_active, 2.0, "walker");
  near(row.max_pending_age_s, 7.0);
  assert.equal(row.over_bound, 1);
  assert.equal(row.over_bound_vehicle_limited, 1);
  assert.equal(row.over_bound_capacity_limited, 0);
});

test("v07 lockupMetrics marks a stall whose last frame holds a disabled vehicle as wreck_blocked and keeps the cause field (K-241)", () => {
  const disabled = { id: "south-9", type: "car", wait_reason: "vehicle_disabled", velocity_mps: [0, 0, 0] };
  const frames = range(0, 100).map(tick => frame(tick, { agents: [car("west-1", "queue"), disabled] }));
  const metrics = lockupMetrics(frames, null, { stallThresholdS: 5 });
  const global = metrics.stalls.find(stall => stall.scope === "global");
  assert.equal(global.cause, "queue");
  assert.equal(global.root, "wreck_blocked");
  assert.ok(metrics.stalls.every(stall => stall.root === "wreck_blocked"));
  assert.equal(metrics.stall_roots.wreck_blocked, metrics.stalls.length);
  const clean = lockupMetrics(range(0, 100).map(tick => frame(tick, { agents: [car("west-1", "queue")] })), null, { stallThresholdS: 5 });
  assert.ok(clean.stalls.every(stall => stall.root === "queue"));
});
