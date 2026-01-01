// v0.4 T10a Step 1: the gate module (research/v04/interchange-gates.mjs) on synthetic runs. No native binary needed.
// A synthetic run is the compact shape runInterchange returns: frames of { tick, agents[] }, flat events, and the lane table.
import assert from "node:assert/strict";
import test from "node:test";

import { evaluateGates, STALL_S, STILL_MPS, TELEPORT_M } from "./interchange-gates.mjs";
import { INTERCHANGE_RUN_TYPES, buildInterchangeScenario } from "./interchange-run.mjs";

const STEP = 0.1;
const LANES = [
  { id: "L0", speed_limit_mps: 20, allowed_types: ["car", "heavy_vehicle"] },
  { id: "L1", speed_limit_mps: 20, allowed_types: ["car"] },
];
const agent = (id, lane_id, x, speed, extra = {}) => ({ id, type: "car", lane_id, position_m: [x, 0, 0], speed_mps: speed, wait_reason: null, ...extra });
const frame = (tick, agents) => ({ tick, agents });
const spawn = (tick, id) => ({ tick, type: "spawn", agent_id: id, agent_type: "car" });
const done = (tick, id) => ({ tick, type: "despawn", agent_id: id, reason: "route_completed" });

// One car, 700 ticks, moving at 10 m/s, completed at the end. The baseline every test mutates.
function clean(over = {}) {
  const frames = [];
  for (let tick = 1; tick <= 700; tick += 1) frames.push(frame(tick, tick < 700 ? [agent("a", "L0", tick, 10)] : []));
  return { exit_code: 0, end_reason: "duration_reached", step_s: STEP, hash: "h1", repeat_hash: "h1", admitted: 1, pending_final: 0,
    frames, events: [spawn(1, "a"), done(700, "a")], lanes: LANES, ...over };
}
const still = (reason, ticks, over = {}) => {
  const frames = [];
  for (let tick = 1; tick <= ticks; tick += 1) frames.push(frame(tick, [agent("a", "L0", 5, 0, { wait_reason: reason }), ...(over.extra?.(tick) ?? [])]));
  return frames;
};

test("v04 constants are the plan's assumptions, named", () => {
  assert.equal(STALL_S, 60);
  assert.equal(STILL_MPS, 0.1);
  assert.equal(TELEPORT_M, 5);
});

test("v04 gates accept a clean synthetic run", () => {
  const g = evaluateGates(clean());
  for (const key of ["A1", "A2", "A3", "A4", "A5", "A6"]) assert.equal(g[key].pass, true, `${key} ${JSON.stringify(g[key])}`);
  assert.equal(g.soft.drain.pass, true);
  assert.equal(g.soft.drain.hard, false);
  assert.equal(g.completion.completed, 1);
  assert.equal(g.completion.rate, 1);
});

test("v04 gates flag a synthetic run with a stall", () => {
  // Stationary 61 s with wait_reason required_lane_change, which is not exempt.
  const run = clean({ frames: still("required_lane_change", 611), events: [spawn(1, "a")], admitted: 1 });
  const g = evaluateGates(run);
  assert.equal(g.A4.pass, false);
  assert.equal(g.A4.stalls.length, 1);
  assert.equal(g.A4.stalls[0].wait_reason, "required_lane_change");
  assert.ok(g.A4.stalls[0].seconds > 60);
});

test("v04 a stall of exactly 60 s or less passes, and signal, merge_queue and queue stalls are exempt but reported", () => {
  assert.equal(evaluateGates(clean({ frames: still("required_lane_change", 600), events: [spawn(1, "a")] })).A4.pass, true);
  for (const reason of ["signal", "merge_queue", "queue"]) {
    const g = evaluateGates(clean({ frames: still(reason, 700), events: [spawn(1, "a")] }));
    assert.equal(g.A4.pass, true, reason);
    assert.equal(g.A4.exempt.length, 1, reason);
    assert.equal(g.A4.exempt[0].wait_reason, reason);
  }
});

test("v04 a stationary car with no wait reason behind a stationary leader on its lane is a queue (exempt), behind a moving leader it is a stall", () => {
  const frames = lead => Array.from({ length: 700 }, (_, i) => frame(i + 1, [
    agent("lead", "L0", 50 + (lead ? 0 : i * 0.1), lead ? 0 : 10, { s_m: 50 + (lead ? 0 : i * 0.1), wait_reason: lead ? "signal" : null }),
    agent("foll", "L0", 40, 0, { s_m: 40 })]));
  const queued = evaluateGates(clean({ frames: frames(true), events: [spawn(1, "lead"), spawn(1, "foll")], admitted: 2 }));
  const reasons = queued.A4.exempt.map(e => `${e.agent_id}:${e.wait_reason}`).sort();
  assert.deepEqual(reasons, ["foll:queue_behind_stopped_leader", "lead:signal"]);
  assert.equal(queued.A4.pass, true);
  const moving = evaluateGates(clean({ frames: frames(false), events: [spawn(1, "lead"), spawn(1, "foll")], admitted: 2 }));
  assert.equal(moving.A4.pass, false);
  assert.equal(moving.A4.stalls[0].agent_id, "foll");
  assert.equal(moving.A4.stalls[0].wait_reason, "none");
});

test("v04 gates flag a contact event and allow tolerated_touch", () => {
  const contact = { tick: 5, type: "contact", agent_ids: ["a", "b"], kind: "rear_end" };
  const g = evaluateGates(clean({ events: [spawn(1, "a"), contact, done(700, "a")] }));
  assert.equal(g.A3.pass, false);
  assert.equal(g.A3.contacts, 1);
  const touch = { tick: 5, type: "tolerated_touch", agent_ids: ["a", "b"] };
  const t = evaluateGates(clean({ events: [spawn(1, "a"), touch, done(700, "a")] }));
  assert.equal(t.A3.pass, true);
  assert.equal(t.A3.tolerated_touches, 1);
});

test("v04 red_overrun events are counted apart from A3, with their wait reason and physical flag", () => {
  const red = { tick: 9, type: "red_overrun", agent_id: "a", reason: "signal", physical: false, source: "closedGate" };
  const g = evaluateGates(clean({ events: [spawn(1, "a"), red, done(700, "a")] }));
  assert.equal(g.A3.pass, true);
  assert.deepEqual(g.red_overrun, { count: 1, physical_false: 1, by_reason: { signal: 1 } });
});

test("v04 A1 fails on a nonzero exit or an unknown end reason", () => {
  assert.equal(evaluateGates(clean({ exit_code: 1 })).A1.pass, false);
  assert.equal(evaluateGates(clean({ end_reason: null })).A1.pass, false);
  assert.equal(evaluateGates(clean({ end_reason: "all_complete" })).A1.pass, true);
});

test("v04 A2 compares the two stream hashes and is null, not a pass, without the repeat", () => {
  assert.equal(evaluateGates(clean({ repeat_hash: "h2" })).A2.pass, false);
  const g = evaluateGates(clean({ repeat_hash: undefined }));
  assert.equal(g.A2.pass, null);
});

test("v04 conservation counts a missed_exit continuation", () => {
  // Two admitted cars: a completes, b misses its exit and completes on its continuation. Neither is lost.
  const frames = [frame(1, [agent("a", "L0", 1, 10), agent("b", "L0", 0, 10)]), frame(2, [agent("b", "L0", 3, 10)]), frame(3, [])];
  const events = [spawn(1, "a"), spawn(1, "b"), done(2, "a"), { tick: 2, type: "missed_exit", agent_id: "b", requested_exit_lane_id: "x", continuation_lane_id: "L0" }, done(3, "b")];
  const g = evaluateGates(clean({ frames, events, admitted: 2 }));
  assert.equal(g.A5.pass, true, JSON.stringify(g.A5));
  assert.equal(g.A5.missed_exit, 1);
  assert.equal(g.A5.completed_at_destination, 1);
  assert.equal(g.A5.missed_exit_completed, 1);
  assert.equal(g.completion.completed, 2);
  // An admitted car that is neither completed, active nor pending is a conservation failure.
  const lost = evaluateGates(clean({ frames, events, admitted: 3 }));
  assert.equal(lost.A5.pass, false);
});

test("v04 A5 flags a step over 5 m and a non-finite value", () => {
  const jump = clean({ frames: [frame(1, [agent("a", "L0", 0, 10)]), frame(2, [agent("a", "L0", 5.5, 10)]), frame(3, [])], events: [spawn(1, "a"), done(3, "a")] });
  const j = evaluateGates(jump);
  assert.equal(j.A5.pass, false);
  assert.equal(j.A5.teleports.length, 1);
  const nan = clean({ frames: [frame(1, [agent("a", "L0", Number.NaN, 10)]), frame(2, [])], events: [spawn(1, "a"), done(2, "a")] });
  assert.equal(evaluateGates(nan).A5.pass, false);
});

test("v04 A6 flags speed over the lane cap plus 0.01 and a class in a lane that forbids it", () => {
  const fast = clean({ frames: [frame(1, [agent("a", "L0", 0, 20.02)]), frame(2, [])], events: [spawn(1, "a"), done(2, "a")] });
  assert.equal(evaluateGates(fast).A6.pass, false);
  assert.equal(evaluateGates(fast).A6.speed_violations.length, 1);
  const edge = clean({ frames: [frame(1, [agent("a", "L0", 0, 20.01)]), frame(2, [])], events: [spawn(1, "a"), done(2, "a")] });
  assert.equal(evaluateGates(edge).A6.pass, true);
  const heavy = clean({ frames: [frame(1, [agent("a", "L1", 0, 10, { type: "heavy_vehicle" })]), frame(2, [])], events: [spawn(1, "a"), done(2, "a")] });
  const h = evaluateGates(heavy);
  assert.equal(h.A6.pass, false);
  assert.equal(h.A6.class_violations.length, 1);
});

test("v04 A6 measures the along-lane speed (ds/dt), not the velocity norm that includes a lane change's lateral component", () => {
  // The engine reports velocity [27.78, -2.1] during a lane change: the norm is 27.86, the along-lane speed is the cap 20 here scaled to 20 m/s.
  const lateral = [];
  for (let tick = 1; tick <= 5; tick += 1) lateral.push(frame(tick, [agent("a", "L0", tick * 2, Math.hypot(20, 2), { s_m: tick * 2 })]));
  lateral.push(frame(6, []));
  const ok = evaluateGates(clean({ frames: lateral, events: [spawn(1, "a"), done(6, "a")] }));
  assert.equal(ok.A6.pass, true, JSON.stringify(ok.A6));
  assert.equal(ok.A6.norm_only_exceedances, 5, "the norm alone would have flagged each tick");
  // A real excess: 2.1 m per tick is 21 m/s on a 20 m/s lane.
  const fast = [];
  for (let tick = 1; tick <= 3; tick += 1) fast.push(frame(tick, [agent("a", "L0", tick * 2.1, 21, { s_m: tick * 2.1 })]));
  fast.push(frame(4, []));
  const bad = evaluateGates(clean({ frames: fast, events: [spawn(1, "a"), done(4, "a")] }));
  assert.equal(bad.A6.pass, false);
  assert.equal(bad.A6.speed_violation_count, 2, "the first sample has no previous one on the lane");
});

test("v04 a per-class speed limit on a lane replaces the lane limit for that class", () => {
  const lanes = [{ id: "L0", speed_limit_mps: 20, speed_limit_by_type_mps: { heavy_vehicle: 15 }, allowed_types: ["car", "heavy_vehicle"] }];
  const frames = [frame(1, [agent("a", "L0", 0, 16, { type: "heavy_vehicle" })]), frame(2, [])];
  const g = evaluateGates(clean({ lanes, frames, events: [spawn(1, "a"), done(2, "a")] }));
  assert.equal(g.A6.pass, false);
});

test("v04 drain is report-only: a vehicle still active or pending at the end fails the drain item, not A1 to A6", () => {
  const frames = [frame(1, [agent("a", "L0", 0, 10)]), frame(2, [agent("a", "L0", 1, 10)])];
  const g = evaluateGates(clean({ frames, events: [spawn(1, "a")], admitted: 1 }));
  assert.equal(g.soft.drain.pass, false);
  assert.equal(g.soft.drain.active, 1);
  for (const key of ["A1", "A3", "A4", "A6"]) assert.equal(g[key].pass, true, key);
  assert.equal(g.A5.pass, true, "an active vehicle still conserves");
  const pending = evaluateGates(clean({ frames: [frame(1, [])], events: [], admitted: 1, pending_final: 1 }));
  assert.equal(pending.soft.drain.pass, false);
  assert.equal(pending.A5.pass, true);
});

test("v04 soft items: through-lane mean speed against 0.8 x limit, and the busiest 300 s lane entry rate against 2400 veh/h", () => {
  const g = evaluateGates(clean(), { through_lane_ids: ["L0"] });
  assert.equal(g.soft.mean_through_speed.mps, 10);
  assert.equal(g.soft.mean_through_speed.limit_ratio, 0.5);
  assert.equal(g.soft.mean_through_speed.within, false);
  assert.ok(Math.abs(g.soft.max_lane_flow.veh_per_h_max - 3600 / 70) < 0.1, "one entry in a 70 s run (the bin is the run when it is shorter than 300 s)");
});

// Controller decision 2026-12-08: interchange entrances are dead-end acceleration lanes (a required lane change), never the exclusive end-merge
// (about 600 veh/h, merge probe section X2). The F1 fixtures carry the rule, the builders pass it to every carriageway.
test("v04 every interchange entrance is a dead-end acceleration lane with a required zone, and the only merge_zones are the trumpet's connector merge", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario, rules } = buildInterchangeScenario({ type, seed: 1 });
    assert.equal(rules.acceleration_lane, "dead-end", type);
    const required = scenario.map.lane_change_zones.filter(zone => /-req-e\d+$/.test(zone.id));
    assert.ok(required.length >= 2, `${type}: a required zone per entrance`);
    const merges = scenario.map.merge_zones ?? [];
    if (type === "trumpet") assert.deepEqual(merges.map(row => [...row.approach_lane_ids].sort()), [["a_to_c", "b_to_c"]]);
    else assert.equal(merges.length, 0, type);
  }
});

test("v04 the scenario carries the successor-transfer key and no JS-engine option", () => {
  const { scenario } = buildInterchangeScenario({ type: "diamond", seed: 1 });
  assert.ok(Array.isArray(scenario.manifest.closed_loop.required_successor_transfer_routes.cuts));
  assert.equal(scenario.manifest.closed_loop.freeway, undefined);
  assert.equal(scenario.manifest.closed_loop.following, "leader-braking-v1");
  assert.equal(scenario.manifest.closed_loop.leader_headway_s, 1);
});
