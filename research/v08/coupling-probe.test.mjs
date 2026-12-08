// v0.8 T8: tests of the coupling probe, the counterfactual and the seed guard. The pure tests need no core; the native one is skipped without JUNCTION_CORE_CLI.
// Every number in a fixture row makes a condition happen; none is a model value.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { counterfactualOfEvent, lowerToSlowestAhead } from "./coupling-counterfactual.mjs";
import { checkSeed, classifyEntry, mechanismTable, reconcile, runProbeCase, summarizeEvents } from "./coupling-probe.mjs";

const row = (extra = {}) => ({ tick: 100, id: "ghost-through-0-car-1", lane_id: "through-0", forced: false, entered_from: "front", s_m: 1000, speed_mps: 25, ghost_speed_mps: 25, desired_mps: 25,
  gap_lead_m: null, gap_follow_m: 40, follower_speed_mps: 25, leader_speed_mps: null, deferred_ticks: 0, ...extra });

test("v08 coupling-probe classifies a forced entry as front, rear or inside from the trace row", () => {
  const front = classifyEntry(row({ forced: true, deferred_ticks: 50, gap_follow_m: 10, follower_speed_mps: 27.78 }));
  assert.equal(front.edge, "front"); assert.equal(front.kind, "forced"); assert.equal(front.side, "follow"); assert.ok(front.closing_follower_mps > 0);
  const rear = classifyEntry(row({ forced: true, deferred_ticks: 50, entered_from: "rear", gap_lead_m: 5, leader_speed_mps: 20, gap_follow_m: null, follower_speed_mps: null }));
  assert.equal(rear.edge, "rear"); assert.equal(rear.side, "lead"); assert.ok(rear.closing_leader_mps > 0);
  const inside = classifyEntry(row({ forced: true, deferred_ticks: 50, entered_from: "inside" }));
  assert.equal(inside.edge, "inside");
  assert.equal(classifyEntry(row()), null, "an entry admitted at once is not an event");
  assert.equal(classifyEntry(row({ deferred_ticks: 3 })).kind, "deferred");
});

test("v08 coupling-probe counts per class and per seed and the total equals the record's entry_unsafe_gap.forced", () => {
  // The 10 km heavy seed 2 record of the v0.5 W-12 matrix: 22 sent, 2 forced at the front, entries rear 1 and front 21.
  const record = JSON.parse(readFileSync(new URL("../v05/longrun-results-w12/10km-heavy-s2.json", import.meta.url), "utf8")).long;
  const trace = [];
  for (const [edge, count] of Object.entries(record.edge_entries)) for (let i = 0; i < count; i++) trace.push(row({ id: `${edge}-${i}`, entered_from: edge }));
  let marked = 0;
  for (const [edge, count] of Object.entries(record.forced_by_edge)) for (let i = 0; i < count; i++) { const hit = trace.filter(r => r.entered_from === edge && !r.forced)[0]; hit.forced = true; hit.deferred_ticks = 50; marked += 1; }
  assert.equal(marked, record.entry_unsafe_gap.forced);
  assert.deepEqual(reconcile(trace, record), []);
  const summary = summarizeEvents(trace);
  assert.equal(summary.forced, record.entry_unsafe_gap.forced);
  assert.deepEqual(summary.forced_by_edge, record.forced_by_edge);
  // A trace that lost one forced entry or one row fails the reconciliation by name.
  const lost = trace.map(r => ({ ...r })); lost.find(r => r.forced).forced = false;
  assert.ok(reconcile(lost, record).some(d => d.name === "forced"));
  assert.ok(reconcile(trace.slice(1), record).some(d => d.name === "sent"));
});

test("v08 counterfactual: an entry whose speed is lowered to the slowest member ahead is reported as avoidable only when the follower's closing speed becomes non-positive", () => {
  assert.equal(lowerToSlowestAhead(27.78, 25), 25);
  assert.equal(lowerToSlowestAhead(25, 27.78), 25);
  assert.equal(lowerToSlowestAhead(25, null), 25);
  const event = row({ forced: true, deferred_ticks: 50, ghost_speed_mps: 25, follower_speed_mps: 27.78, gap_follow_m: 10 });
  const base = { entered_from: "front", desired_mps: 27.78, ghost_ahead: { speed_mps: 25 } };
  const avoidable = counterfactualOfEvent({ row: event, follower_entry: base });
  assert.equal(avoidable.verdict, "avoidable"); assert.ok(avoidable.parts[0].closing_before_mps > 0); assert.ok(avoidable.parts[0].closing_after_mps <= 0);
  // The ghost ahead of the follower is faster than the candidate: lowering to it leaves the follower faster than the candidate, so the entry is NOT avoidable.
  const still = counterfactualOfEvent({ row: event, follower_entry: { ...base, ghost_ahead: { speed_mps: 26.5 } } });
  assert.equal(still.verdict, "needs_real_feedback"); assert.ok(still.parts[0].closing_after_mps > 0);
  // No ghost ahead in the lane: nothing to lower to.
  assert.equal(counterfactualOfEvent({ row: event, follower_entry: { ...base, ghost_ahead: null } }).verdict, "needs_real_feedback");
  // The speed the entry came with (its own ghost speed at entry) also lowers it: a prefill car whose ghost was bound at 25 m/s but which was given 27.78 m/s.
  assert.equal(counterfactualOfEvent({ row: event, follower_entry: { ...base, entered_from: "prefill", ghost_speed_mps: 25, ghost_ahead: null } }).verdict, "avoidable");
  // The lead side is judged on the leader: a real leader that passed through the candidate's ghost at 27.78 m/s is avoidable only if its lowered speed is not above the candidate's.
  const lead = row({ forced: true, deferred_ticks: 50, side: "lead", gap_lead_m: -2.6, leader_speed_mps: 27.78 });
  assert.equal(counterfactualOfEvent({ row: lead, follower_entry: { ...base, desired_mps: 25 }, leader_entry: { ...base, entered_from: "prefill", ghost_speed_mps: 25 } }).verdict, "avoidable");
  assert.equal(counterfactualOfEvent({ row: lead, follower_entry: null, leader_entry: { ...base, entered_from: "prefill", ghost_speed_mps: 27.78, ghost_ahead: null } }).verdict, "needs_real_feedback");
  // No real follower that came through the boundary or the prefill.
  assert.equal(counterfactualOfEvent({ row: event, follower_entry: null }).verdict, "no_boundary_pair");
  // A rear candidate blocked by a slower real leader cannot be fixed by the ghost world: it needs the real car's feedback.
  const rear = row({ forced: true, deferred_ticks: 50, entered_from: "rear", gap_lead_m: 5, leader_speed_mps: 20, ghost_ahead: { speed_mps: 25 } });
  assert.equal(counterfactualOfEvent({ row: rear, follower_entry: null }).verdict, "needs_real_feedback");
});

test("v08 coupling-probe refuses a test seed and, before the confirmation flag, the reserved seeds 6 to 8", () => {
  assert.throws(() => checkSeed(1000001), /test split/);
  assert.throws(() => checkSeed(1000020), /test split/);
  for (const seed of [6, 7, 8]) assert.throws(() => checkSeed(seed), /confirmation seeds/);
  for (const seed of [1, 2, 3, 4, 5]) assert.equal(checkSeed(seed), seed);
  assert.equal(checkSeed(6, { confirm: true }), 6);
  assert.throws(() => checkSeed(1000001, { confirm: true }), /test split/);
  assert.throws(() => checkSeed(1001), /dev range/);
  assert.throws(() => checkSeed(-1), /non-negative/);
  assert.throws(() => runProbeCase({ scenario: "long-freeway/10km", seed: 1000001 }), /test split/);
});

test("v08 coupling-probe mechanismTable groups events by edge and kind", () => {
  const events = [{ entered_from: "front", forced: true, class: { side: "follow" }, counterfactual: { verdict: "avoidable" } }, { entered_from: "rear", forced: false, class: { side: "lead" }, counterfactual: { verdict: "needs_real_feedback" } }];
  const c = { args: { scenario: "long-freeway/10km", demand: "heavy", seed: 1, planner: "B-RULE" }, long: { valid: true, entry_unsafe_gap: { forced: 1 }, rear_blocked_ticks: 0, front_congested_ticks: 0 }, realtime_factor: 100,
    summary: { by_edge: { front: 1, rear: 1, inside: 0 }, forced_by_edge: { front: 1, rear: 0, inside: 0 } }, reconcile: [], events };
  const table = mechanismTable([c]);
  assert.equal(table.events, 2);
  assert.deepEqual(table.by_edge_kind, { "front/forced": 1, "rear/deferred": 1 });
  assert.equal(table.by_counterfactual["front/forced/avoidable"], 1);
});

test("v08 coupling-probe on a real 10 km run reproduces the record's counters and the T0 hash", { skip: process.env.JUNCTION_CORE_CLI ? false : "JUNCTION_CORE_CLI is not set" }, () => {
  const c = runProbeCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, planner: "B-RULE" });
  assert.deepEqual(c.reconcile, []);
  const baseline = JSON.parse(readFileSync(new URL("./baseline-hashes.json", import.meta.url), "utf8")).long.find(run => run.name === "long-10km-heavy-s2");
  assert.equal(c.hashes.frames_sha256, baseline.frames_sha256, "tracing changes nothing about the run");
  assert.ok(c.events.every(e => e.counterfactual && e.class));
});

test("v08 coupling-counterfactual: the widened edge is the first tick the ghost is inside front + margin, and an old history is reported as insufficient", async () => {
  const { firstWidenedTick } = await import("./coupling-counterfactual.mjs");
  // The ego is at 0 m and stands still (fixture); front 1000 m, margin 100 m: the ghost is inside the widened edge when it is at or below 1100 m. It moves at 25 m/s from 1200 m.
  const history = Array.from({ length: 10 }, (_, i) => ({ tick1: 11 + i, ego_s_m: 0 }));
  const at = tick1 => 1200 - 25 * (tick1 - 11) * 0.1 * 10; // 25 m per tick (fixture), 1200 at tick 11
  const hit = firstWidenedTick(history, at, { frontM: 1000, marginM: 100, startTick1: 11 });
  assert.equal(hit.item.tick1, 15); assert.equal(hit.insufficient_history, false); assert.equal(hit.at_opening, false);
  // Already inside at the first kept step: at the opening when that step is the first of the run, otherwise the history is too short.
  assert.equal(firstWidenedTick(history, () => 900, { frontM: 1000, marginM: 100, startTick1: 11 }).at_opening, true);
  assert.equal(firstWidenedTick(history, () => 900, { frontM: 1000, marginM: 100, startTick1: 3 }).insufficient_history, true);
  assert.equal(firstWidenedTick(history, () => 5000, { frontM: 1000, marginM: 100, startTick1: 11 }), null);
});
