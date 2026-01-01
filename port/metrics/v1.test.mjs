import assert from "node:assert/strict";
import test from "node:test";

import { METRIC_DEFINITIONS, METRIC_VERSION, aggregateV1, brakeEpisodes, classifyCollision, closestApproach, collisionIncidents,
  computeV1Metrics, countToleratedTouches, leadOf } from "./v1.mjs";

const DT = 0.1;
const car = (id, x, y, speed, extra = {}) => ({ id, type: "car", length_m: 4.63, width_m: 1.78, position_m: [x, y, 0], yaw_rad: 0,
  velocity_mps: [speed, 0, 0], ...extra });
const frame = (tick, agents, events = []) => ({ observation: { tick, time_ns: Math.round(tick * DT * 1e9), agents }, events });
const contact = (a, b, x, y, extra = {}) => ({ type: "contact", agent_ids: [a, b], position_m: [x, y, 0.7], kind: "rear_end", severity: "minor", ...extra });
const byName = metrics => Object.fromEntries(metrics.map(metric => [metric.name, metric.value]));

test("the panel has the nine v1 metrics, versioned, in order", () => {
  assert.equal(METRIC_VERSION, "v1-0.1.0");
  assert.deepEqual(METRIC_DEFINITIONS.map(m => m.name), ["collisions", "at_fault_collisions", "tolerated_touches", "min_thw_s", "min_ttc_s",
    "hard_brake_count", "emergency_brake_count", "completed", "completion_ratio"]);
  const panel = computeV1Metrics({ frames: [frame(1, [car("ego", 10, 0, 5)])], egoId: "ego" });
  assert.deepEqual(panel.map(m => m.name), METRIC_DEFINITIONS.map(m => m.name));
});

test("a tolerated touch is not a collision and is counted on its own", () => {
  const frames = [frame(1, [car("ego", 10, 0, 1), car("lead", 15, 0, 0)]),
    frame(2, [car("ego", 10.1, 0, 1), car("lead", 15, 0, 0)], [{ type: "tolerated_touch", agent_ids: ["ego", "lead"], condition: "creep_kiss" }])];
  const metrics = byName(computeV1Metrics({ frames, egoId: "ego" }));
  assert.equal(metrics.collisions, 0);
  assert.equal(metrics.at_fault_collisions, 0);
  assert.equal(metrics.tolerated_touches, 1);
  assert.equal(countToleratedTouches(frames, "other"), 0);
});

test("contacts that do not involve the ego are ignored", () => {
  const frames = [frame(1, [car("ego", 10, 0, 5), car("a", 50, 0, 0), car("b", 45, 0, 10)]),
    frame(2, [car("ego", 10.5, 0, 5), car("a", 50, 0, 0), car("b", 46, 0, 10)], [contact("a", "b", 48, 0)])];
  assert.equal(byName(computeV1Metrics({ frames, egoId: "ego" })).collisions, 0);
});

test("a run of consecutive contact ticks is one incident; a later run is a second one", () => {
  const prior = frame(1, [car("ego", 100, 0, 5), car("body", 90, 0, 20)]);
  const hit = tick => frame(tick, [car("ego", 100, 0, 5), car("body", 97.8, 0, 20)], [contact("ego", "body", 97.7, 0)]);
  const frames = [prior, hit(2), hit(3), hit(4), frame(5, [car("ego", 100, 0, 5)]), frame(6, [car("ego", 100, 0, 5)]), hit(7)];
  const incidents = collisionIncidents(frames, "ego");
  assert.equal(incidents.length, 2);
  assert.deepEqual(incidents.map(i => [i.first_tick, i.last_tick, i.ticks]), [[2, 4, 3], [7, 7, 1]]);
  assert.equal(byName(computeV1Metrics({ frames, egoId: "ego" })).collisions, 2);
});

test("nuPlan types: struck from behind is ACTIVE_REAR and not the ego's fault", () => {
  const ego = car("ego", 100, 0, 5), other = car("body", 94, 0, 20);
  assert.deepEqual(classifyCollision(ego, other, [97.8, 0]), { type: "ACTIVE_REAR", zone: "rear", at_fault: false });
});

test("nuPlan types: the ego driving into a stopped car is STOPPED_TRACK and its fault", () => {
  const ego = car("ego", 100, 0, 12), other = car("lead", 105, 0, 0);
  assert.deepEqual(classifyCollision(ego, other, [102.3, 0]), { type: "STOPPED_TRACK", zone: "front", at_fault: true });
});

test("nuPlan types: a stopped ego is never at fault (STOPPED_EGO), even from the front", () => {
  const ego = car("ego", 100, 0, 0), other = car("oncoming", 106, 0, -15, { yaw_rad: Math.PI });
  assert.deepEqual(classifyCollision(ego, other, [102.3, 0]), { type: "STOPPED_EGO", zone: "front", at_fault: false });
});

test("nuPlan types: the ego's front into a moving car is ACTIVE_FRONT and its fault", () => {
  const ego = car("ego", 100, 0, 15), other = car("lead", 106, 0, 4);
  assert.deepEqual(classifyCollision(ego, other, [102.3, 0]), { type: "ACTIVE_FRONT", zone: "front", at_fault: true });
});

test("lateral contact: the ego moving into the other is at fault, the other moving into the ego is not", () => {
  const side = [100, 1.0];
  const egoDrifting = car("ego", 100, 0, 10, { velocity_mps: [10, 1.5, 0] }), parallel = car("adj", 100, 3, 10);
  assert.deepEqual(classifyCollision(egoDrifting, parallel, side), { type: "ACTIVE_LATERAL", zone: "lateral", at_fault: true });
  const egoStraight = car("ego", 100, 0, 10), cutter = car("adj", 100, 3, 10, { velocity_mps: [10, -1.5, 0] });
  assert.deepEqual(classifyCollision(egoStraight, cutter, side), { type: "ACTIVE_LATERAL", zone: "lateral", at_fault: false });
});

test("fault is classified from the frame before the first contact", () => {
  // At the contact tick the ego was already pushed to speed 12; before it was at 5 and struck from behind.
  const before = frame(1, [car("ego", 100, 0, 5), car("body", 94, 0, 20)]);
  const after = frame(2, [car("ego", 100.2, 0, 12), car("body", 97.9, 0, 12)], [contact("ego", "body", 97.8, 0)]);
  const [incident] = collisionIncidents([before, after], "ego");
  assert.equal(incident.type, "ACTIVE_REAR");
  assert.equal(incident.at_fault, false);
  assert.equal(incident.severity, "minor");
});

test("lead selection: same lane ahead only; adjacent lane and cars behind are not leads", () => {
  const ego = car("ego", 100, 0, 10);
  const others = [car("adj", 110, 3.5, 5), car("behind", 90, 0, 5), car("lead", 130, 0, 4), car("far", 160, 0, 0),
    { ...car("ped", 108, 0, 0), type: "pedestrian" }];
  const lead = leadOf(ego, others);
  assert.equal(lead.id, "lead");
  assert.ok(Math.abs(lead.gap_m - (30 - 4.63)) < 1e-9);
  assert.ok(Math.abs(lead.closing_mps - 6) < 1e-9);
  assert.equal(leadOf(ego, others.slice(0, 2)), null);
});

test("minimum time headway and TTC over a closing approach", () => {
  const frames = [0, 1, 2, 3].map(k => frame(k + 1, [car("ego", 100 + 10 * DT * k, 0, 10), car("lead", 130 + 4 * DT * k, 0, 4)]));
  const { thw, ttc } = closestApproach(frames, "ego");
  const gapAt3 = (130 + 4 * DT * 3) - (100 + 10 * DT * 3) - 4.63;
  assert.ok(Math.abs(thw.value - gapAt3 / 10) < 1e-9);
  assert.equal(thw.tick, 4);
  assert.ok(Math.abs(ttc.value - gapAt3 / 6) < 1e-9);
  assert.equal(ttc.lead_id, "lead");
});

test("no closing and a stopped ego leave TTC and time headway undefined (null), not zero", () => {
  const apart = [frame(1, [car("ego", 100, 0, 5), car("lead", 130, 0, 9)]), frame(2, [car("ego", 100.5, 0, 5), car("lead", 130.9, 0, 9)])];
  const metrics = byName(computeV1Metrics({ frames: apart, egoId: "ego" }));
  assert.equal(metrics.min_ttc_s, null);
  assert.ok(metrics.min_thw_s > 0);
  const parked = byName(computeV1Metrics({ frames: [frame(1, [car("ego", 100, 0, 0), car("lead", 110, 0, 0)])], egoId: "ego" }));
  assert.equal(parked.min_thw_s, null);
  assert.equal(parked.min_ttc_s, null);
});

function speedFrames(speeds, extra = {}) {
  let x = 0;
  return speeds.map((v, k) => { x += v * DT; return frame(k + 1, [car("ego", x, 0, v, extra)]); });
}

test("hard brakes: consecutive ticks at or below -4.05 m/s^2 are one episode; separate runs are separate", () => {
  // 20 -> 15 over 3 ticks is -16.7 m/s^2 per tick; a gentle -1 m/s^2 stretch between.
  const speeds = [20, 20, 19.3, 18.6, 18.5, 18.4, 18.3, 17.5, 16.7, 16.6];
  const brakes = brakeEpisodes(speedFrames(speeds), "ego", DT);
  assert.equal(brakes.hard, 2);
  assert.equal(brakes.emergency, 2); // 7 m/s^2 and 8 m/s^2 episodes are both beyond 6
});

test("a -5 m/s^2 brake is hard but not an emergency brake", () => {
  const speeds = [20, 20, 19.5, 19, 18.5, 18.4, 18.4];
  const brakes = brakeEpisodes(speedFrames(speeds), "ego", DT);
  assert.equal(brakes.hard, 1);
  assert.equal(brakes.emergency, 0);
});

test("ticks after the ego left traffic control are not brakes (an impact is not a brake)", () => {
  const frames = speedFrames([20, 20, 20, 0, 0], {}).map((f, k) => (k >= 3 ? frame(f.observation.tick, [car("ego", 5, 0, 0, { physics_state: "moving" })]) : f));
  assert.equal(brakeEpisodes(frames, "ego", DT).hard, 0);
});

test("completion: goal_reached is 1; other end reasons give the progress ratio; unknown stays null", () => {
  const frames = [frame(1, [car("ego", 10, 0, 5)])];
  assert.deepEqual(computeV1Metrics({ frames, egoId: "ego", endReason: "goal_reached", progressM: 100, routeLengthM: 100 })
    .filter(m => m.name.startsWith("complet")).map(m => m.value), [1, 1]);
  const stuck = byName(computeV1Metrics({ frames, egoId: "ego", endReason: "ego_blocked", progressM: 40, routeLengthM: 100 }));
  assert.equal(stuck.completed, 0);
  assert.equal(stuck.completion_ratio, 0.4);
  const over = byName(computeV1Metrics({ frames, egoId: "ego", endReason: "time_limit", progressM: 250, routeLengthM: 100 }));
  assert.equal(over.completion_ratio, 1);
  const unknown = byName(computeV1Metrics({ frames, egoId: "ego" }));
  assert.equal(unknown.completed, null);
  assert.equal(unknown.completion_ratio, null);
});

test("an incident with a collision shows in the panel with its detail", () => {
  const frames = [frame(1, [car("ego", 100, 0, 12), car("lead", 106, 0, 0)]),
    frame(2, [car("ego", 101, 0, 6), car("lead", 106, 0, 0)], [contact("lead", "ego", 103.3, 0, { severity: "severe" })])];
  const metrics = computeV1Metrics({ frames, egoId: "ego", endReason: "ego_collision" });
  const collisions = metrics.find(m => m.name === "collisions");
  assert.equal(collisions.value, 1);
  assert.equal(collisions.detail.incidents[0].type, "STOPPED_TRACK");
  assert.equal(metrics.find(m => m.name === "at_fault_collisions").value, 1);
  assert.equal(metrics.find(m => m.name === "completed").value, 0);
});

test("the panel is pure and repeatable: frames are not written and the result is identical", () => {
  const frames = [frame(1, [car("ego", 100, 0, 12), car("lead", 130, 0, 4)]), frame(2, [car("ego", 101.2, 0, 12), car("lead", 130.4, 0, 4)])];
  const snapshot = JSON.stringify(frames);
  Object.freeze(frames); frames.forEach(f => { Object.freeze(f); Object.freeze(f.observation); });
  const a = computeV1Metrics({ frames, egoId: "ego", endReason: "time_limit", progressM: 10, routeLengthM: 100 });
  const b = computeV1Metrics({ frames, egoId: "ego", endReason: "time_limit", progressM: 10, routeLengthM: 100 });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(frames), snapshot);
});

test("aggregate: counts sum, rates average, minima take the minimum, nulls are skipped", () => {
  const one = computeV1Metrics({ frames: [frame(1, [car("ego", 100, 0, 12), car("lead", 130, 0, 4)])], egoId: "ego", endReason: "goal_reached" });
  const two = computeV1Metrics({ frames: [frame(1, [car("ego", 100, 0, 0)]), frame(2, [car("ego", 100, 0, 0)], [contact("ego", "x", 100, 0)])], egoId: "ego", endReason: "time_limit" });
  const total = aggregateV1([one, two]);
  assert.equal(total.episodes, 2);
  assert.equal(total.collisions, 1);
  assert.equal(total.episodes_with_collision, 1);
  assert.equal(total.completion_rate, 0.5);
  assert.ok(total.min_ttc_s > 0);
  assert.equal(aggregateV1([]).completion_rate, null);
});

test("a contact tick with no previous frame still classifies from the contact frame", () => {
  const only = frame(1, [car("ego", 100, 0, 5), car("body", 97.9, 0, 20)], [contact("ego", "body", 97.8, 0)]);
  const [incident] = collisionIncidents([only], "ego");
  assert.equal(incident.type, "ACTIVE_REAR");
});
