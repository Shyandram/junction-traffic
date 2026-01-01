import assert from "node:assert/strict";
import test from "node:test";

import { createAmitLaneBoundaryObserver } from "./amit-lane-boundary.mjs";

const stepNs = 100_000_000;
const line = [[0, 0, 0], [25, 0, 0]];

function body(id, y, { x = 5, z = 0, yaw_rad = 0 } = {}) {
  return { id, type: "motorcycle", position_m: [x, y, z], yaw_rad, length_m: 2, width_m: 0.7 };
}

function observe(observer, snapshots) {
  for (const [tick, agents] of snapshots.entries()) observer.observe({ tick, time_ns: tick * stepNs, agents });
  return observer.result();
}

test("confirms both directions from body clearance and interpolates the center crossing", () => {
  const observer = createAmitLaneBoundaryObserver(line, { stepNs });
  const offsets = [1, 1, 1, 1, 0.2, -0.2, -1, -1, -1, -1, -0.2, 0.2, 1, 1, 1, 1];
  const result = observe(observer, offsets.map((y, index) => [body("rider", y, { x: 5 + 0.5 * index })]));
  assert.equal(result.by_type.motorcycle.eligible_tracks, 1);
  assert.equal(result.by_type.motorcycle.tracks_with_crossing, 1);
  assert.deepEqual(result.by_type.motorcycle.by_direction, { left_to_right: 1, right_to_left: 1 });
  assert.deepEqual(result.events.map(event => [event.time_ns, event.s_m, event.confirmed_tick]),
    [[450_000_000, 7.25, 9], [1_050_000_000, 10.25, 15]]);
});

test("distinguishes straddling, interrupted observations, and crossing the extension of the line", () => {
  const observer = createAmitLaneBoundaryObserver(line, { stepNs });
  const result = observe(observer, Array.from({ length: 12 }, (_, tick) => [
    body("touch", tick < 4 || tick >= 9 ? 1 : -0.1),
    ...(tick === 6 ? [] : [body("occluded", tick < 4 ? 1 : tick < 6 ? -0.2 : -1)]),
    body("outside", tick < 4 ? 1 : -1, { x: 26 }),
    body("above", tick < 4 ? 1 : -1, { z: 5 }),
    body("opposite", tick < 4 ? 1 : -1, { yaw_rad: Math.PI }),
  ]));
  assert.deepEqual(result.events, []);
  assert.equal(result.by_type.motorcycle.eligible_tracks, 2);
  assert.equal(result.by_type.motorcycle.tracks_with_unconfirmed_crossing, 1);
  assert.equal(result.by_type.motorcycle.tracks_with_straddling, 2);
  assert.equal(result.by_type.car.fraction_with_crossing, null);
});

test("uses eligible vehicle time and the interpolated crossing phase, excluding missing frames", () => {
  const observer = createAmitLaneBoundaryObserver(line, { stepNs, signalGroupId: "AT" });
  const offsets = [1, 1, 1, 1, 0.2, -0.2, -1, -1, -1, -1];
  for (const [tick, offset] of offsets.entries()) {
    const agents = [body("confirmed", offset), ...(tick === 6 ? [] : [body("interrupted", 1)])];
    observer.observe({ agents, tick, time_ns: tick * stepNs, signals: { AT: { state: tick < 5 ? "red" : "green" } } });
  }
  const result = observer.result();
  assert.deepEqual(result.events.map(event => [event.signal_state, event.confirmed_tick]), [["red", 9]]);
  const { red, green, unknown } = result.by_signal_state;
  assert.equal(red.motorcycle.eligible_vehicle_s, 0.4);
  assert.equal(red.motorcycle.eligible_tracks, 2);
  assert.equal(red.motorcycle.crossings, 1);
  assert.equal(red.motorcycle.crossings_per_1000_vehicle_s, 2500);
  assert.equal(green.motorcycle.eligible_vehicle_s, 0.4);
  assert.equal(green.motorcycle.eligible_tracks, 1);
  assert.equal(green.motorcycle.crossings_per_1000_vehicle_s, 0);
  assert.equal(unknown.motorcycle.crossings_per_1000_vehicle_s, null);
  assert.equal(observer.result(id => id === "confirmed").by_signal_state.red.motorcycle.eligible_vehicle_s, 0.2);
});

test("records adjacent traffic from before a crossing without requiring neighbors to be study subjects", () => {
  const observer = createAmitLaneBoundaryObserver(line, { stepNs, captureContext: true, include: agent => agent.id === "rider" });
  const moving = (id, x, y, speed, type = "motorcycle") => ({
    ...body(id, y, { x }), type, velocity_mps: [speed, 0, 0],
  });
  const offsets = [1, 1, 1, 1, 1, 1, 1, 1, 0.4, 0.1, -0.3, -1, -1, -1, -1];
  const result = observe(observer, offsets.map((offset, tick) => [
    moving("rider", 5, offset, 4),
    ...(tick === 4 ? [moving("source", 9, 1, 2, "other"), moving("ahead", 12, -1, 3), moving("behind", 2, -1, 1)] : []),
  ]));
  assert.equal(result.by_type.motorcycle.eligible_tracks, 1);
  assert(Math.abs(result.events[0].lateral_speed_at_crossing_mps - 4) < 1e-10);
  assert.deepEqual(result.events[0].pre_crossing, {
    tick: 4, s_m: 5, offset_m: 1, speed_mps: 4,
    source_leader: { agent_id: "source", type: "other", gap_m: 2, speed_mps: 2 },
    target_leader: { agent_id: "ahead", type: "motorcycle", gap_m: 5, speed_mps: 3 },
    target_follower: { agent_id: "behind", type: "motorcycle", gap_m: 1, speed_mps: 1 },
  });
});

test("captures body overlap between two recorded times in a crossing's neighborhood", () => {
  const observer = createAmitLaneBoundaryObserver(line, { stepNs, captureContext: true, include: agent => agent.id === "rider" });
  const offsets = [1, 1, 1, 1, 1, 1, 1, 1, 0.4, 0.1, -0.3, -1, -1, -1, -1];
  const result = observe(observer, offsets.map((offset, tick) => [
    body("rider", offset),
    ...(tick === 8 || tick === 9 ? [body("passing", 0.2, { x: tick === 8 ? 0 : 10 })] : []),
    ...(tick === 9 ? [body("new-track", 0.1, { x: 5 })] : []),
  ]));
  const audit = result.events[0].swept_neighborhood;
  assert.equal(audit.from_tick, 4);
  assert.equal(audit.subject_intervals, 10);
  assert.equal(audit.neighbor_pair_intervals, 1);
  assert.equal(audit.overlapping_intervals, 1);
  assert.equal(audit.inconclusive_intervals, 0);
  assert.equal(audit.first_overlap.other_agent_id, "passing");
  assert.equal(audit.first_overlap.from_tick, 8);
  assert(audit.first_overlap.fraction > 0 && audit.first_overlap.fraction < 1);
});
