import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { gradeCss, GRADES, laneGrades, speedGrade, speedRatio } from "./builder-speeds.js";

test("grades follow the sandbox congestion view: above 0.7 green, above 0.35 yellow, else red, no data grey", () => {
  assert.equal(speedGrade(10, 10), "free");
  assert.equal(speedGrade(7.1, 10), "free");
  assert.equal(speedGrade(7, 10), "slow", "exactly 0.7 is not above 0.7");
  assert.equal(speedGrade(3.6, 10), "slow");
  assert.equal(speedGrade(3.5, 10), "jam", "exactly 0.35 is not above 0.35");
  assert.equal(speedGrade(0, 10), "jam");
  assert.equal(speedGrade(undefined, 10), "none");
  assert.equal(speedGrade(Number.NaN, 10), "none");
  assert.equal(speedRatio(30, 10), 1, "faster than the limit counts as 1");
  assert.equal(speedRatio(1, 1), 0.5, "a limit under 2 m/s is read as 2 m/s");
});

test("the thresholds and colours are the ones in the sandbox congestion view", () => {
  const source = readFileSync(new URL("./traffic-tools.js", import.meta.url), "utf8");
  assert.match(source, /Math\.min\(1, entry\[1\] \/ Math\.max\(2, /);
  assert.match(source, /ratio > 0\.7 \? \[0\.3, 0\.85, 0\.45, 0\.75\] : ratio > 0\.35 \? \[1, 0\.8, 0\.25, 0\.8\] : \[1, 0\.3, 0\.25, 0\.85\]/);
  assert.match(source, /\[0\.6, 0\.62, 0\.6, 0\.35\]/);
  assert.deepEqual([GRADES.free.rgba, GRADES.slow.rgba, GRADES.jam.rgba, GRADES.none.rgba], [[0.3, 0.85, 0.45, 0.75], [1, 0.8, 0.25, 0.8], [1, 0.3, 0.25, 0.85], [0.6, 0.62, 0.6, 0.35]]);
  assert.equal(gradeCss("free"), "rgba(77, 217, 115, 0.75)");
});

test("each drawn lane gets its own grade by the compiler's lane id; the road's speed limit is the yardstick", () => {
  const doc = { roads: [{ id: "r1", lanes: { forward: 2, backward: 1 }, speed_limit_mps: 10 }, { id: "r2", lanes: { forward: 0, backward: 1 } }] };
  // r1:f0 runs at 9 (free), r1:f1 at 5 (slow), r1:b0 at 1 (jam), r2:b0 has no vehicle; r2 has no limit: 13.89 is used
  const rows = laneGrades(doc, { "r1:f0": 9, "r1:f1": 5, "r1:b0": 1, "unrelated:f0": 3 });
  assert.deepEqual(rows.map(row => [row.id, row.grade]), [["r1:f0", "free"], ["r1:f1", "slow"], ["r1:b0", "jam"], ["r2:b0", "none"]]);
  assert.equal(rows[0].ratio, 0.9);
  assert.equal(laneGrades(doc, { "r2:b0": 9 }).at(-1).grade, "slow", "9 / 13.89 = 0.65");
});
