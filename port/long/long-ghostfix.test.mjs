// v0.8 T8: tests of the non-mesoscopic comparison arm `ghostFix` (rules register K-480, V8-09). The native tests are skipped without JUNCTION_CORE_CLI (a build of THIS worktree);
// short 10 km runs only. The numbers marked fixture make a condition happen; none is a model value.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { checkRun, validStrictOf, ARMS } from "../../research/v08/longghostfix-run.mjs";
import { confirmationAllowed, checkSeed } from "../../research/v08/seed-guard.mjs";
import { CONFIRM_R2_SEEDS, checkSeedR2, confirmationR2Allowed } from "../../research/v08/seed-guard-r2.mjs";
import { LongEpisode, checkGhostFix, capOpeningCars, placeOwnTrajectory, aheadCapDesired } from "./long-episode.mjs";
import { ghostField } from "./ghost.mjs";
import * as rule from "../planners/rule.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const baseline = JSON.parse(readFileSync(new URL("../../research/v08/baseline-hashes.json", import.meta.url), "utf8"));
const named = name => baseline.long.find(run => run.name === name);

function drive(options) {
  const policy = rule.createPlanner();
  const episode = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 2, demand: "heavy", ...options });
  try {
    let result = episode.reset();
    while (!episode.ended) result = episode.step(policy.act(result.obs));
    const record = episode.record({ planner: { name: policy.name, version: policy.version } });
    return { record, long: record.long };
  } finally { episode.close(); }
}

test("v08 ghostFix option: absent or null is the v0.5 behaviour, unknown keys and versions are rejected", () => {
  assert.equal(checkGhostFix(undefined), null);
  assert.equal(checkGhostFix(null), null);
  assert.deepEqual({ ...checkGhostFix({ version: "g1" }) }, { version: "g1", opening_cap: false, front_lookahead: false });
  assert.deepEqual({ ...checkGhostFix({ version: "g1", opening_cap: true, front_lookahead: true }) }, { version: "g1", opening_cap: true, front_lookahead: true });
  assert.throws(() => checkGhostFix({ version: "g9" }), /version/);
  assert.throws(() => checkGhostFix({ version: "g1", extra: true }), /unknown key/);
  assert.throws(() => checkGhostFix({ version: "g1", opening_cap: 1 }), /boolean/);
  assert.throws(() => checkGhostFix([]), /object/);
});

test("v08 longghostfix-run refuses a seed at or above 1000001 and refuses seeds 6 to 8 before the confirmation flag", () => {
  const base = { scenario: "long-freeway/10km", demand: "heavy", planner: "B-RULE", arm: "g1" };
  assert.throws(() => checkRun({ ...base, seed: 1000001 }), /test split/);
  assert.throws(() => checkRun({ ...base, seed: 1000001, confirm: true, verdict: { adopt: true, rounds_open: false } }), /test split/);
  for (const seed of [6, 7, 8]) assert.throws(() => checkRun({ ...base, seed }), /confirmation seeds/);
  for (const seed of [1, 2, 3, 4, 5]) assert.equal(checkRun({ ...base, seed }).seed, seed);
  // The flag needs an adoption verdict with no rule round open, and is only for the reserved seeds.
  assert.throws(() => checkRun({ ...base, seed: 6, confirm: true, verdict: null }), /no verdict/);
  assert.throws(() => checkRun({ ...base, seed: 6, confirm: true, verdict: { adopt: false, rounds_open: false } }), /not an adoption/);
  assert.throws(() => checkRun({ ...base, seed: 6, confirm: true, verdict: { adopt: true, rounds_open: true } }), /rule round is open/);
  assert.equal(checkRun({ ...base, seed: 6, confirm: true, verdict: { adopt: true, rounds_open: false } }).seed, 6);
  assert.throws(() => checkRun({ ...base, seed: 1, confirm: true, verdict: { adopt: true, rounds_open: false } }), /reserved seeds/);
  // The guard functions themselves.
  assert.throws(() => checkSeed(1000020), /test split/);
  assert.equal(confirmationAllowed({ adopt: true, rounds_open: false }).allowed, true);
  assert.equal(confirmationAllowed({ adopt: true }).allowed, false, "a verdict that does not say the rounds are closed is not enough");
});

test("v08 longghostfix-run refuses a scenario, planner, demand or arm outside the dev matrix", () => {
  const base = { scenario: "long-freeway/10km", demand: "heavy", planner: "B-RULE", arm: "g1", seed: 1 };
  assert.throws(() => checkRun({ ...base, scenario: "long-freeway/500km" }), /scenario must be/);
  assert.throws(() => checkRun({ ...base, planner: "B-EVENT" }), /planner must be/);
  assert.throws(() => checkRun({ ...base, demand: "extreme" }), /demand must be/);
  assert.throws(() => checkRun({ ...base, arm: "g4" }), /arm must be/);
  assert.equal(ARMS.none, null);
  assert.deepEqual({ ...ARMS.g1 }, { version: "g1", opening_cap: true, front_lookahead: true });
});

test("v08 longghostfix-run: valid_strict of an arm with no hold equals valid, and a hold of 100 ticks or more makes it false (K-481)", () => {
  assert.equal(validStrictOf({ valid: true }), true);
  assert.equal(validStrictOf({ valid: false }), false);
  assert.equal(validStrictOf({ valid: true, meso_coupling: { rear_held_ticks: 99 } }), true);
  assert.equal(validStrictOf({ valid: true, meso_coupling: { rear_held_ticks: 100 } }), false);
});

// ---- rule round 2 (K-494): g3 ----

// A two-class ghost field with the lane merge: cars at 27.78 m/s and large vehicles at 25 m/s (the fixture of port/long/long.test.mjs, W-10 and W-11).
const LANES = ["through-0", "through-1", "through-2"], DT = 0.1, V = 100 / 3.6;
const mixedField = () => ghostField({ seed: 7, lanes: LANES, rate_veh_per_h: 1200, desired_mps: V, class_shares: { car: 0.878, heavy_vehicle: 0.122 }, class_speeds_mps: { heavy_vehicle: 90 / 3.6 },
  min_headway: { headway_s: 1.0, gap_m: 1.7, dt_s: DT }, origin_s_m: 0, dt_s: DT, road_end_m: 1e9, t_start_s: -2500, exclude_variants: ["car.police", "car.ambulance", "heavy_vehicle.fire_engine"] });
const whole = { rear: -1e9, front: 1e9 };

test("v08 g3 option: the two new keys exist for g3 only, default to off, and g1 and g2 refuse them", () => {
  assert.deepEqual({ ...checkGhostFix({ version: "g3" }) }, { version: "g3", opening_cap: false, front_lookahead: false, ahead_cap: false, own_trajectory: false });
  assert.deepEqual({ ...checkGhostFix({ version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true }) },
    { version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true });
  for (const version of ["g1", "g2"]) {
    assert.throws(() => checkGhostFix({ version, ahead_cap: true }), /unknown key: ahead_cap/);
    assert.throws(() => checkGhostFix({ version, own_trajectory: true }), /unknown key: own_trajectory/);
    assert.deepEqual(Object.keys(checkGhostFix({ version, opening_cap: true })), ["version", "opening_cap", "front_lookahead"], "g1 and g2 keep exactly the old option object (so the scenario hash is the old one)");
  }
  assert.throws(() => checkGhostFix({ version: "g3", ahead_cap: "yes" }), /boolean/);
  assert.equal(ARMS.g3 !== undefined, true, "the run script names the arm g3");
  assert.deepEqual({ ...ARMS.g3 }, { version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true });
});

test("v08 round 2 seed guard: seeds 101 to 103 are refused without the flag and a freeze file, the flag is for those seeds only, test seeds stay refused", () => {
  assert.deepEqual([...CONFIRM_R2_SEEDS], [101, 102, 103]);
  const base = { scenario: "long-freeway/10km", demand: "heavy", planner: "B-RULE", arm: "g3" };
  const freeze = { round: 2, frozen: true, commit: "0123456789abcdef0123456789abcdef01234567" };
  for (const seed of [101, 102, 103]) {
    assert.throws(() => checkRun({ ...base, seed }), /round 2 confirmation seeds/);
    assert.throws(() => checkRun({ ...base, seed, confirmR2: true }), /no freeze file/);
    assert.throws(() => checkRun({ ...base, seed, confirmR2: true, freeze: { ...freeze, frozen: false } }), /round 2 and frozen/);
    assert.throws(() => checkRun({ ...base, seed, confirmR2: true, freeze: { ...freeze, commit: "abc" } }), /no commit hash/);
    assert.equal(checkRun({ ...base, seed, confirmR2: true, freeze }).seed, seed);
  }
  for (const seed of [1, 2, 3, 100, 104, 1000]) assert.equal(checkRun({ ...base, seed }).seed, seed);
  for (const seed of [1, 2, 3, 104]) assert.throws(() => checkRun({ ...base, seed, confirmR2: true, freeze }), /is for the seeds 101, 102, 103/);
  assert.throws(() => checkRun({ ...base, seed: 1000001, confirmR2: true, freeze }), /test split/);
  assert.throws(() => checkRun({ ...base, seed: 1000001 }), /test split/);
  // The guard is separate from the first round's: seeds 6 to 8 still need their own flag, and the new flag does not open them.
  assert.throws(() => checkRun({ ...base, seed: 6, confirmR2: true, freeze }), /confirmation seeds|is for the seeds/);
  assert.equal(confirmationR2Allowed({ round: 2, frozen: true, commit: "0123456789ab" }).allowed, true);
  assert.equal(confirmationR2Allowed({ round: 1, frozen: true, commit: "0123456789ab" }).allowed, false);
  assert.throws(() => checkSeedR2(102, { confirmR2: false, freeze }), /K-490/);
});

test("v08 g3 ghost field accessors: positionOf is the place peek reports, aheadSpeedOf is the merged speed of the ghost ahead, and neither takes or changes a ghost", () => {
  const f = mixedField();
  const rows = f.peek(whole, 300);
  assert.ok(rows.length > 100);
  const before = JSON.stringify(f.peek(whole, 301));
  let followers = 0, free = 0, firsts = 0;
  for (const tick of [300, 301, 1200]) {
    const snapshot = f.peek(whole, tick);
    for (const row of snapshot) {
      const here = f.positionOf(row.lane_id, row.merge_index, tick);
      assert.equal(here.s_m, row.s_m);
      assert.equal(here.speed_mps, row.speed_mps);
      const ahead = f.aheadSpeedOf(row.lane_id, row.merge_index, tick);
      if (row.merge_index === 0) { assert.equal(ahead, null, "the first ghost of a lane has none ahead"); firsts += 1; continue; }
      const leader = snapshot.find(other => other.lane_id === row.lane_id && other.merge_index === row.merge_index - 1);
      if (leader) assert.equal(ahead, leader.speed_mps, `${row.id}: the ghost ahead is the previous in arrival order`);
      assert.ok(row.s_m <= (leader?.s_m ?? Infinity), "no ghost is ahead of the one ahead of it");
      if (row.speed_mps < row.free_mps - 1e-9) followers += 1; else free += 1;
      // A free car behind a large ghost is the case the cap exists for: its own speed is 27.78 while the ghost ahead is at 25.
      if (leader && row.speed_mps > leader.speed_mps + 1e-9) assert.equal(ahead, leader.speed_mps);
    }
  }
  assert.ok(followers > 10 && free > 10 && firsts >= 3, `${followers} followers, ${free} free, ${firsts} lane heads`);
  assert.equal(JSON.stringify(f.peek(whole, 301)), before, "reading does not change what the field shows");
  assert.equal(f.positionOf("through-0", 1e9, 300), null);
  assert.equal(f.positionOf("no-such-lane", 0, 300), null);
  assert.equal(f.aheadSpeedOf("through-0", 0, 300), null);
  // Without the lane merge there is no merge order: both accessors say null.
  const plain = ghostField({ seed: 7, lanes: LANES, rate_veh_per_h: 1200, desired_mps: V, origin_s_m: 0, dt_s: DT, road_end_m: 1e9, t_start_s: -2500 });
  assert.equal(plain.positionOf("through-0", 0, 300), null);
  assert.equal(plain.aheadSpeedOf("through-0", 1, 300), null);
});

test("v08 g3 ahead_cap: a free car in front of nobody keeps its speed, a free car behind a slower ghost is lowered to it, rear and inside entries are never capped", () => {
  const f = mixedField();
  // Find a lane position where a free car (27.78 m/s) has a large ghost (25 m/s) directly ahead: the case of the trace.
  const rows = f.peek(whole, 400);
  const behindLarge = rows.find(row => row.speed_mps > 27 && rows.some(other => other.lane_id === row.lane_id && other.merge_index === row.merge_index - 1 && other.speed_mps < 26));
  assert.ok(behindLarge, "the fixture has a free car behind a bound ghost");
  const front = { ...behindLarge, entered_from: "front" };
  const capped = aheadCapDesired({ item: front, desired: V, field: f, tick: 400 });
  assert.deepEqual({ desired: capped.desired, capped: capped.capped }, { desired: 25, capped: true });
  // Already at or below the ghost's speed: unchanged and not counted.
  assert.deepEqual(aheadCapDesired({ item: front, desired: 20, field: f, tick: 400 }), { desired: 20, ahead_mps: 25, capped: false });
  for (const edge of ["rear", "inside"]) assert.deepEqual(aheadCapDesired({ item: { ...front, entered_from: edge }, desired: V, field: f, tick: 400 }), { desired: V, ahead_mps: null, capped: false });
  // The first ghost of a lane: nothing ahead, no cap.
  const head = rows.find(row => row.merge_index === 0);
  assert.deepEqual(aheadCapDesired({ item: { ...head, entered_from: "front" }, desired: V, field: f, tick: 400 }), { desired: V, ahead_mps: null, capped: false });
  // An item without a merge place (a non-merged field) is left alone.
  assert.equal(aheadCapDesired({ item: { entered_from: "front", lane_id: "through-0" }, desired: V, field: f, tick: 400 }).capped, false);
});

test("v08 g3 ahead_cap for the opening cars: the cap is min(desired, entry speed if opening_cap, speed ahead), the ego and cars with no ghost ahead are untouched, the build is not changed", () => {
  const build = { ego: { id: "ego" }, scenarioSha256: "base", schedule: new Map([
    [1, { target_tick: 1, arrivals: [{ id: "a", desired_mps: 27.78, entry_speed_mps: 27.78 }, { id: "b", desired_mps: 27.78, entry_speed_mps: 25 }, { id: "c", desired_mps: 27.78, entry_speed_mps: 27.78 }] }],
    [3, { target_tick: 3, arrivals: [{ id: "ego", desired_mps: 27.78, entry_speed_mps: 20 }, { id: "d", desired_mps: 25, entry_speed_mps: 25 }] }]]) };
  const ahead = id => ({ a: 25, b: 25, c: null, d: 25, ego: 10 })[id] ?? null;
  const both = capOpeningCars(build, { version: "g3", opening_cap: true, ahead_cap: true }, ahead);
  assert.equal(both.capped, 1, "b is lowered by its entry speed");
  assert.equal(both.aheadCapped, 1, "a is lowered by the ghost ahead; b is already at 25; d is at 25; c has none ahead");
  const out = id => [...both.build.schedule.values()].flatMap(input => input.arrivals ?? []).find(arrival => arrival.id === id);
  assert.deepEqual(["a", "b", "c", "d", "ego"].map(id => out(id).desired_mps), [25, 25, 27.78, 25, 27.78]);
  assert.equal(out("a").entry_speed_mps, 25, "a car lowered by the ghost ahead enters at that speed too: the core refuses an entry speed above the desired speed (K-495)");
  assert.equal(out("c").entry_speed_mps, 27.78, "a car that is not lowered is not touched");
  assert.equal(out("b").entry_speed_mps, 25);
  // ahead_cap alone: b keeps its entry-speed-free desired speed of 27.78 and takes 25 from the ghost ahead.
  const aheadOnly = capOpeningCars(build, { version: "g3", opening_cap: false, ahead_cap: true }, ahead);
  assert.equal(aheadOnly.capped, 0);
  assert.equal(aheadOnly.aheadCapped, 2, "a and b");
  // ahead_cap off: the old function, whatever speed function is given.
  const old = capOpeningCars(build, { version: "g2", opening_cap: true }, ahead);
  assert.equal(old.aheadCapped, 0);
  assert.equal(old.capped, 1);
  assert.equal(build.schedule.get(1).arrivals[0].desired_mps, 27.78, "the original build is unchanged");
  assert.notEqual(both.build.scenarioSha256, old.build.scenarioSha256, "the g2 and g3 options give different scenario hashes");
});

test("v08 g3 own_trajectory: a deferred front candidate is at its own ghost's place and speed of every tick, drops out past front + margin or the road end, and rear candidates are not touched", () => {
  const f = mixedField();
  const rows = f.peek(whole, 400);
  const row = rows.find(item => item.s_m > 500 && item.speed_mps < 26 && item.free_mps > 27); // a car ghost held behind a large one: its own speed is 25
  assert.ok(row);
  const item = { ...row, entered_from: "front", deferred_ticks: 3, pin_offset_m: 5 };
  for (const tick of [400, 410, 450]) {
    const placed = placeOwnTrajectory({ item, field: f, tick, frontLimitM: 1e9, roadM: 1e9 });
    const own = f.positionOf(row.lane_id, row.merge_index, tick);
    assert.equal(placed.item.s_m, own.s_m);
    assert.equal(placed.item.speed_mps, own.speed_mps);
    assert.equal(placed.item.deferred_ticks, 3, "the other fields of the candidate are kept");
  }
  // The place moves at the ghost's own speed (25 m/s here), not at the window's: 5 s later it is 125 m on.
  const a = placeOwnTrajectory({ item, field: f, tick: 400, frontLimitM: 1e9, roadM: 1e9 }).item.s_m, b = placeOwnTrajectory({ item, field: f, tick: 450, frontLimitM: 1e9, roadM: 1e9 }).item.s_m;
  assert.ok(Math.abs((b - a) - 25 * 5) < 1e-6, `moved ${b - a} m in 5 s`);
  // Past the zone the candidate is dropped (strictly past the line: the retire rule is strictly greater too).
  const now = f.positionOf(row.lane_id, row.merge_index, 400).s_m;
  assert.deepEqual(placeOwnTrajectory({ item, field: f, tick: 400, frontLimitM: now - 0.5, roadM: 1e9 }), { drop: true });
  assert.ok(placeOwnTrajectory({ item, field: f, tick: 400, frontLimitM: now, roadM: 1e9 }).item, "exactly on the line is still inside");
  assert.deepEqual(placeOwnTrajectory({ item, field: f, tick: 400, frontLimitM: 1e9, roadM: now + item.length_m / 2 - 0.1 }), { drop: true });
  // Not applicable: a rear or inside candidate, or one with no merge place.
  assert.equal(placeOwnTrajectory({ item: { ...item, entered_from: "rear" }, field: f, tick: 400, frontLimitM: 1e9, roadM: 1e9 }), null);
  assert.equal(placeOwnTrajectory({ item: { ...item, entered_from: "inside" }, field: f, tick: 400, frontLimitM: 1e9, roadM: 1e9 }), null);
  assert.equal(placeOwnTrajectory({ item: { ...item, merge_index: undefined }, field: f, tick: 400, frontLimitM: 1e9, roadM: 1e9 }), null);
});

test("v08 g3 with both new switches off is g2: the same bytes and the same counters, and with them on two runs are the same bytes", { skip }, () => {
  const g2 = drive({ ghostFix: { version: "g2", opening_cap: true, front_lookahead: true } });
  const g3off = drive({ ghostFix: { version: "g3", opening_cap: true, front_lookahead: true } });
  assert.equal(g3off.record.frames_sha256, g2.record.frames_sha256);
  assert.equal(g3off.long.ghost_fix.version, "g3");
  assert.equal(g3off.long.ghost_fix.opening_capped_cars, g2.long.ghost_fix.opening_capped_cars);
  assert.equal(g3off.long.ghost_fix.lookahead_entries, g2.long.ghost_fix.lookahead_entries);
  assert.equal(g3off.long.ghost_fix.ahead_capped_cars, 0);
  assert.equal(g3off.long.ghost_fix.own_dropped, 0);
  const on = { version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true };
  const a = drive({ seed: 3, ghostFix: on }), b = drive({ seed: 3, ghostFix: on });
  const g2seed3 = drive({ seed: 3, ghostFix: { version: "g2", opening_cap: true, front_lookahead: true } });
  assert.equal(a.record.frames_sha256, b.record.frames_sha256, "deterministic");
  assert.notEqual(a.record.frames_sha256, g2seed3.record.frames_sha256, "the switches act");
  assert.ok(a.long.ghost_fix.ahead_capped_cars > 0, "some car had a slower ghost ahead of it");
  assert.equal(a.long.conserved, true);
  assert.equal(a.long.materialized, a.long.retired + a.long.active_at_end + a.long.completed);
  assert.equal(a.long.valid, a.long.front_congested_ticks < 100 && a.long.rear_blocked_ticks < 100 && a.long.entry_unsafe_gap.forced < 1, "the validity definition is the v0.5 one");
  // The two switches are independent.
  const capOnly = drive({ seed: 3, ghostFix: { ...on, own_trajectory: false } }), trackOnly = drive({ seed: 3, ghostFix: { ...on, ahead_cap: false } });
  assert.equal(trackOnly.long.ghost_fix.ahead_capped_cars, 0);
  assert.equal(capOnly.long.ghost_fix.own_dropped, 0);
});

test("v08 ghostFix absent: the named 10 km long run hashes equal the T0 table, and the options with both switches off change nothing", { skip }, () => {
  const t0 = named("long-10km-heavy-s2");
  const absent = drive({});
  assert.equal(absent.record.frames_sha256, t0.frames_sha256);
  assert.equal(absent.record.actions_sha256, t0.actions_sha256);
  assert.equal(absent.record.scenario_sha256, t0.scenario_sha256);
  assert.equal(Object.hasOwn(absent.long, "ghost_fix"), false, "no new field when the option is absent");
  const off = drive({ ghostFix: { version: "g1", opening_cap: false, front_lookahead: false } });
  assert.equal(off.record.frames_sha256, t0.frames_sha256);
  assert.equal(off.record.scenario_sha256, t0.scenario_sha256);
  const { ghost_fix: block, ...rest } = off.long;
  const { wall_s: _a, realtime_factor: _b, rss_peak_mib: _c, node_rss_peak_mib: _d, core_rss_peak_mib: _e, steps: _f, ...expected } = absent.long;
  const { wall_s: _g, realtime_factor: _h, rss_peak_mib: _i, node_rss_peak_mib: _j, core_rss_peak_mib: _k, steps: _l, ...got } = rest;
  assert.deepEqual(got, expected, "every counter of the long block is the same with both switches off");
  assert.deepEqual(block, { version: "g1", opening_cap: false, front_lookahead: false, opening_capped_cars: 0, lookahead_entries: 0 });
});

test("v08 ghostFix opening_cap: only the opening cars whose ghost speed is below their desired speed are lowered, the ego and the entry speeds are untouched, the original build is not changed", async () => {
  const { capOpeningCars } = await import("./long-episode.mjs");
  const build = { ego: { id: "ego" }, scenarioSha256: "base", schedule: new Map([
    [1, { target_tick: 1, arrivals: [{ id: "ghost-a", desired_mps: 27.78, entry_speed_mps: 25 }, { id: "ghost-b", desired_mps: 27.78, entry_speed_mps: 27.78 }] }],
    [2, { target_tick: 2 }],
    [3, { target_tick: 3, arrivals: [{ id: "ego", desired_mps: 27.78, entry_speed_mps: 20 }] }]]) };
  const { build: capped, capped: count } = capOpeningCars(build, { version: "g1", opening_cap: true });
  assert.equal(count, 1);
  assert.equal(capped.schedule.get(1).arrivals[0].desired_mps, 25);
  assert.equal(capped.schedule.get(1).arrivals[0].entry_speed_mps, 25);
  assert.equal(capped.schedule.get(1).arrivals[1].desired_mps, 27.78);
  assert.equal(capped.schedule.get(3).arrivals[0].desired_mps, 27.78, "the ego is never capped");
  assert.equal(build.schedule.get(1).arrivals[0].desired_mps, 27.78, "the original build is unchanged");
  assert.notEqual(capped.scenarioSha256, "base");
});

test("v08 ghostFix g1 on a 10 km run: the opening cap and the lookahead act, the counters say so, two runs are the same bytes, and the long block's conservation holds", { skip }, () => {
  const t0 = named("long-10km-heavy-s2");
  const a = drive({ ghostFix: { version: "g1", opening_cap: true, front_lookahead: true } });
  const b = drive({ ghostFix: { version: "g1", opening_cap: true, front_lookahead: true } });
  assert.equal(a.record.frames_sha256, b.record.frames_sha256, "deterministic");
  assert.notEqual(a.record.frames_sha256, t0.frames_sha256);
  assert.notEqual(a.record.scenario_sha256, t0.scenario_sha256);
  assert.ok(a.long.ghost_fix.opening_capped_cars > 0, "some opening car had a ghost slower than its desired speed");
  assert.ok(a.long.ghost_fix.lookahead_entries > 0, "ghosts entered inside the extension band");
  assert.equal(a.long.conserved, true);
  assert.equal(a.long.materialized, a.long.retired + a.long.active_at_end + a.long.completed);
  // The two switches are independent: the lookahead alone leaves the schedule (and its scenario hash) as it is.
  const lookahead = drive({ ghostFix: { version: "g1", opening_cap: false, front_lookahead: true } });
  assert.equal(lookahead.record.scenario_sha256, t0.scenario_sha256);
  assert.equal(lookahead.long.ghost_fix.opening_capped_cars, 0);
  assert.ok(lookahead.long.ghost_fix.lookahead_entries > 0);
  const opening = drive({ ghostFix: { version: "g1", opening_cap: true, front_lookahead: false } });
  assert.equal(opening.long.ghost_fix.lookahead_entries, 0);
  assert.ok(opening.long.ghost_fix.opening_capped_cars > 0);
  // The validity definition is the one of v0.5: valid is recomputed from the counters and equals the stored value.
  for (const run of [a, lookahead, opening]) {
    const long = run.long;
    assert.equal(long.valid, long.front_congested_ticks < 100 && long.rear_blocked_ticks < 100 && long.entry_unsafe_gap.forced < 1);
  }
});

test("v08 ghostFix g2 (rule round 1, K-487): the kept pin offset only exists with the lookahead on, g1 stays what it was, and two runs are the same bytes", { skip }, () => {
  const g1 = drive({ ghostFix: { version: "g1", opening_cap: true, front_lookahead: true } });
  const g2a = drive({ ghostFix: { version: "g2", opening_cap: true, front_lookahead: true } });
  const g2b = drive({ ghostFix: { version: "g2", opening_cap: true, front_lookahead: true } });
  assert.equal(g2a.record.frames_sha256, g2b.record.frames_sha256, "deterministic");
  assert.equal(g2a.long.ghost_fix.version, "g2");
  assert.equal(g1.long.ghost_fix.version, "g1");
  // Without the lookahead there is no offset to keep: g2 and g1 are the same run.
  const g1Open = drive({ ghostFix: { version: "g1", opening_cap: true, front_lookahead: false } });
  const g2Open = drive({ ghostFix: { version: "g2", opening_cap: true, front_lookahead: false } });
  assert.equal(g2Open.record.frames_sha256, g1Open.record.frames_sha256);
  // The validity definition is unchanged: valid recomputed from the counters equals the stored value.
  assert.equal(g2a.long.valid, g2a.long.front_congested_ticks < 100 && g2a.long.rear_blocked_ticks < 100 && g2a.long.entry_unsafe_gap.forced < 1);
});
