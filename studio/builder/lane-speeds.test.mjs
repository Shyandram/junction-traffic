import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { laneSpeedsFromMeasures, laneSpeedsFromReplay } from "./lane-speeds.mjs";

// A hand-made replay: two lanes, step 1 s. Frames at t = 1, 2, 3 s, each weighted 1 s.
//   lane "a:f0": one vehicle at 10 m/s in frames 1 and 2, at 4 m/s in frame 3   -> time-mean (10 + 10 + 4) / 3 = 8 m/s
//   lane "b.1:b0" (a dot in the road id): two vehicles, 2 m/s and 4 m/s, frame 2 only -> 3 m/s
//   lane "c:f0": never used -> absent
const scene = { type: "scene", manifest: { step_ns: 1e9 }, map: { lanes: ["a:f0", "b.1:b0", "c:f0"].map(id => ({ id, centerline_m: [[0, 0, 0], [100, 0, 0]] })), stop_lines: [] } };
const agent = (id, lane, speed) => ({ id, lane_id: lane, velocity_mps: [speed, 0, 0], position_m: [0, 0, 0], s_m: 5, length_m: 4.6, yaw_rad: 0 });
const frame = (t, agents) => ({ type: "frame", observation: { time_ns: t * 1e9, agents }, events: [] });
const rows = [scene, frame(1, [agent("v1", "a:f0", 10)]), frame(2, [agent("v1", "a:f0", 10), agent("v2", "b.1:b0", 2), agent("v3", "b.1:b0", 4)]), frame(3, [agent("v1", "a:f0", 4)])];

test("lane mean speeds from a small hand-computed replay (m/s, keyed by the compiler's lane ids)", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui4-speeds-"));
  try {
    const path = join(scratch, "replay.jsonl");
    writeFileSync(path, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`);
    const lanes = await laneSpeedsFromReplay(path);
    assert.deepEqual(Object.keys(lanes).sort(), ["a:f0", "b.1:b0"]);
    assert.ok(Math.abs(lanes["a:f0"] - 8) < 1e-9, `${lanes["a:f0"]}`);
    assert.ok(Math.abs(lanes["b.1:b0"] - 3) < 1e-9, `${lanes["b.1:b0"]}`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("only lane speed measures are picked out", () => {
  assert.deepEqual(laneSpeedsFromMeasures([{ name: "traffic.mean_speed_kmh", value: 36 }, { name: "traffic.lane.x:f0.mean_speed_kmh", value: 36 }, { name: "traffic.queue.x:f0.max_m", value: 3 }]), { "x:f0": 10 });
});
