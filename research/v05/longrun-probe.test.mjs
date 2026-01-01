// v0.5 Task 2a: tests of the long-run probe. Skipped when JUNCTION_CORE_CLI is not set (sample: research/corridor-native-interaction.test.mjs).
import assert from "node:assert/strict";
import test from "node:test";
import { probeLongRun, probeEntryCase, ENTRY_CASES, windowArrivals, laneIdsOf } from "./longrun-probe.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const options = { skip: cli ? false : "JUNCTION_CORE_CLI is not set" };

test("v05 probeLongRun reports the loader error text for a rejected package", options, async () => {
  const result = await probeLongRun({ length_m: 2000, lanes: 3, ticks: 5, closed_loop: { v05_unknown_key: true } });
  assert.equal(result.loaded, false);
  assert.match(result.error, /Unsupported closed_loop setting in Slice 3: v05_unknown_key/);
  assert.equal(result.load_s, null);
});

test("v05 probeLongRun loads a short road and reports frame bytes and memory", options, async () => {
  const result = await probeLongRun({ length_m: 2000, lanes: 3, ticks: 30 });
  assert.equal(result.loaded, true);
  assert.equal(result.error, null);
  assert.equal(result.frames, 30);
  assert.ok(result.load_s > 0);
  assert.ok(result.frame_bytes_per_tick > 0);
  assert.ok(result.rss_child_hwm_mib > 0);
});

test("v05 a queued mid-run arrival on an occupied position is reported, not dropped", options, async () => {
  const result = await probeEntryCase("same_line_same_position", ENTRY_CASES.same_line_same_position, { ticks: 60 });
  assert.equal(result.error, null);
  assert.equal(result.requested.A.status, "entered");
  assert.equal(result.requested.B.status, "queued");
  assert.ok(result.first_seen.B.frame_tick > result.first_seen.A.frame_tick);
});

test("v05 windowArrivals places one car per lane per tick, front-most first, at the probe density", () => {
  const { arrivals, per_lane } = windowArrivals(laneIdsOf(3), 1000, 2300);
  assert.equal(per_lane, 37);
  assert.equal(arrivals.length, 111);
  const first = arrivals.filter(row => row.start_lane_id === "through-0");
  assert.equal(first[0].tick, 1);
  assert.ok(Math.abs(first[0].entry_front_s_m - (1000 + 36 * 1000 / 28)) < 1e-9);
  assert.ok(first.every((row, i) => i === 0 || row.entry_front_s_m < first[i - 1].entry_front_s_m));
});
