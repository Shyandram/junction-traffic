// v0.5 Task 7: the case runner (research/v05/longrun-run.mjs): the detector, the planner choice and one short run. The core-backed tests are skipped without JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";

import { EQUIVALENCE_PLANNERS, EQUIVALENCE_SEEDS, summarise, twinRow } from "./longrun-equivalence.mjs";
import { DETECTOR_AFTER_S, DETECTOR_BEFORE_S, DetectorCounter, runLongCase } from "./longrun-run.mjs";

const skip = process.env.JUNCTION_CORE_CLI ? false : "JUNCTION_CORE_CLI is not set";
const frame = (tick, rows) => ({ observation: { tick, agents: rows.map(([id, s]) => ({ id, s_m: s, lane_id: "through-0" })) } });

test("v05 DetectorCounter counts a car once when its centre passes the station and records the ego's own crossing tick", () => {
  const detector = new DetectorCounter({ station_m: 100, egoId: "ego", dt_s: 0.1 });
  detector.push(frame(1, [["a", 99], ["ego", 90], ["b", 150]]));
  detector.push(frame(2, [["a", 101], ["ego", 93], ["b", 148]])); // a crosses; b is past it already
  detector.push(frame(3, [["a", 104], ["ego", 101], ["c", 98]])); // ego crosses
  detector.push(frame(4, [["a", 107], ["ego", 104], ["c", 102]])); // c crosses after the ego
  assert.equal(detector.egoTick, 3);
  assert.deepEqual(detector.crossings.map(row => [row.id, row.tick]), [["a", 2], ["ego", 3], ["c", 4]]);
  // Flow over [egoTick - 30 s, egoTick + 10 s] of the others (the ego excluded), per hour; here the interval holds a (tick 2) and c (tick 4).
  const flow = detector.flow();
  assert.equal(flow.count, 2);
  assert.ok(Math.abs(flow.veh_per_h - 2 / (DETECTOR_BEFORE_S + DETECTOR_AFTER_S) * 3600) < 1e-9);
  assert.equal(DETECTOR_BEFORE_S, 30);
  assert.equal(DETECTOR_AFTER_S, 10);
});

test("v05 DetectorCounter ignores a car that appears past the station and one that leaves before it", () => {
  const detector = new DetectorCounter({ station_m: 100, egoId: "ego", dt_s: 0.1 });
  detector.push(frame(1, [["a", 120]]));
  detector.push(frame(2, [["b", 130]]));
  detector.push(frame(3, [["a", 95]]));
  assert.deepEqual(detector.crossings, []);
  assert.equal(detector.flow().count, null, "no ego crossing, no interval");
});

test("v05 runLongCase runs a short windowed case with B-RULE and reports the long block, the detector and the gates", { skip }, () => {
  const out = runLongCase({ scenario: "long-freeway/10km", demand: "light", seed: 1, distance_m: 3000, detector_m: 2000 });
  assert.equal(out.args.planner, "B-RULE");
  assert.equal(out.end_reason, "goal_reached");
  assert.equal(out.long.conserved, true);
  assert.ok(out.travel_time_s > 100 && out.detector.egoTick !== null);
  assert.ok(out.gates.L1 && out.gates.L2.status === "pass" && out.gates.L5);
  assert.deepEqual(out.long.checkpoints.map(row => row.at_m), [], "no checkpoint is taken below the 10 km spacing");
});

test("v05 runLongCase with B-CAP drives at 0.8 of it and with full true keeps every car on the road", { skip }, () => {
  const rule = runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, distance_m: 3000, planner: "B-RULE", detector_m: 2000 });
  const cap = runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, distance_m: 3000, planner: "B-CAP", detector_m: 2000 });
  assert.equal(cap.args.planner, "B-CAP");
  assert.equal(cap.end_reason, "goal_reached");
  assert.notEqual(cap.long.stream_sha256, rule.long.stream_sha256);
  assert.ok(cap.travel_time_s > rule.travel_time_s * 1.1, `B-CAP ${cap.travel_time_s} s against B-RULE ${rule.travel_time_s} s: it drives at 0.8 of the cruise speed`);
  const full = runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, distance_m: 3000, full: true, detector_m: 2000 });
  assert.equal(full.long.retired, 0);
  assert.ok(full.long.window.rear_m >= 3000);
  assert.throws(() => runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, planner: "B-NONE" }), /planner/);
});

// v0.5 fix 1: B-CAP reads the cruise speed from the backend (the T7 first run filled it in here and ran a `B-CAP-native` variant that stopped the ego, cap 0.8 x null).
test("v05 runLongCase with B-CAP uses the backend's own cruise speed: the ego moves and the planner list has no fill-in variant", { skip }, () => {
  const out = runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, distance_m: 3000, planner: "B-CAP" });
  assert.equal(out.end_reason, "goal_reached");
  assert.ok(out.progress_m > 2900);
  assert.equal(Object.hasOwn(out.args, "cruise_filled"), false);
  assert.throws(() => runLongCase({ scenario: "long-freeway/10km", demand: "heavy", seed: 2, distance_m: 3000, planner: "B-CAP-native" }), /planner/);
});

// ---- the full-micro twin comparison (research/v05/longrun-equivalence.mjs) ----

const caseOut = (travel, flow, over = {}) => ({ end_reason: "goal_reached", travel_time_s: travel, progress_m: 10_000, detector: { egoTick: 1800, flow: { count: flow / 90, veh_per_h: flow } },
  long: { valid: true, conserved: true, realtime_factor: 100, wall_s: 4, front_congested_ticks: 0, rear_blocked_ticks: 0, entry_unsafe_gap: { forced: 0 }, ...over } });

test("v05 the equivalence set is seeds 1 to 5 and the two planners B-RULE and B-CAP", () => {
  assert.deepEqual(EQUIVALENCE_SEEDS, [1, 2, 3, 4, 5]);
  assert.deepEqual(EQUIVALENCE_PLANNERS, ["B-RULE", "B-CAP"]);
});

test("v05 twinRow gives relative differences against the full run and whether each is inside the 5 and 10 percent tolerances", () => {
  const row = twinRow({ seed: 1, planner: "B-RULE", window: caseOut(360, 1080), full: caseOut(350, 1200) });
  assert.ok(Math.abs(row.travel_time_rel_diff - 10 / 350) < 1e-12 && row.travel_time_within === true);
  assert.ok(Math.abs(row.flow_rel_diff - 0.1) < 1e-12 && row.flow_within === true, "exactly at the tolerance is inside");
  const off = twinRow({ seed: 2, planner: "B-CAP", window: caseOut(400, 1000), full: caseOut(350, 1200) });
  assert.equal(off.travel_time_within, false);
  assert.equal(off.flow_within, false);
  assert.equal(off.window_valid, true);
});

test("v05 summarise counts the rows inside each tolerance per planner and reports the mean absolute differences", () => {
  const rows = [
    twinRow({ seed: 1, planner: "B-RULE", window: caseOut(360, 1080), full: caseOut(350, 1200) }),
    twinRow({ seed: 2, planner: "B-RULE", window: caseOut(400, 1000), full: caseOut(350, 1200) }),
    twinRow({ seed: 1, planner: "B-CAP", window: caseOut(350, 1200), full: caseOut(350, 1200) }),
  ];
  const sum = summarise(rows);
  assert.equal(sum["B-RULE"].n, 2);
  assert.equal(sum["B-RULE"].travel_time_within, 1);
  assert.equal(sum["B-RULE"].flow_within, 1);
  assert.ok(Math.abs(sum["B-RULE"].mean_abs_travel_time_rel_diff - (10 / 350 + 50 / 350) / 2) < 1e-12);
  assert.equal(sum["B-CAP"].travel_time_within, 1);
});
