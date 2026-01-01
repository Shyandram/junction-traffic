import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { eligibleDays, parseDgpaCalendar, readDgpaCalendar, registerSplit } from "./meso-calendar.mjs";
import { computeRegistration, registrationMismatches } from "./meso-register.mjs";
import { REPO_ROOT } from "./meso-references.mjs";

const FIXTURES = join(REPO_ROOT, "research/fixtures/meso-n3s");
const HEADER = "西元日期,星期,是否放假,備註";

test("DGPA calendar parses the 2026 New Year holiday", () => {
  const calendar = readDgpaCalendar(join(FIXTURES, "calendar/115.csv"), "utf-8");
  assert.deepEqual(calendar.get("20260101"), { weekday: "四", holiday: true, note: "開國紀念日" });
  assert.deepEqual(calendar.get("20260102"), { weekday: "五", holiday: false, note: "" });
  // 114.csv is Big5 without a BOM (sources.json records the encoding).
  assert.deepEqual(readDgpaCalendar(join(FIXTURES, "calendar/114.csv"), "big5").get("20250101"), { weekday: "三", holiday: true, note: "開國紀念日" });
  assert.equal(parseDgpaCalendar(`﻿${HEADER}\r\n20260101,四,2,開國紀念日\r\n`).get("20260101").holiday, true);
  assert.throws(() => parseDgpaCalendar(`${HEADER}\n20260101,四,1,\n`), /是否放假/);
  assert.throws(() => parseDgpaCalendar(`西元日期,星期,放假,備註\n`), /header/);
  assert.throws(() => parseDgpaCalendar(`${HEADER}\n20260101,五,2,\n`), /weekday/);
});

// 2026-03-02 (Mon) .. 2026-03-15 (Sun), with a Fri 6 – Mon 9 four-day break.
const WEEK = ["一", "二", "三", "四", "五", "六", "日"];
const synthetic = new Map(Array.from({ length: 14 }, (_, k) => {
  const date = `202603${String(k + 2).padStart(2, "0")}`;
  const weekday = WEEK[k % 7];
  return [date, { weekday, holiday: weekday === "六" || weekday === "日" || (k >= 4 && k <= 7), note: "" }];
}));

test("eligibleDays drops weekends, holidays and days next to a 3-day break", () => {
  const days = eligibleDays(synthetic, { from: "20260302", to: "20260315", breakRunDays: 3 });
  // Thu 5 precedes and Tue 10 follows the break; the 2-day weekend 14–15 does not touch Fri 13; Mon 2 stays.
  assert.deepEqual(days, ["20260302", "20260303", "20260304", "20260311", "20260312", "20260313"]);
  assert.deepEqual(eligibleDays(synthetic, { from: "20260303", to: "20260311", breakRunDays: 3 }), ["20260303", "20260304", "20260311"]);
  assert.deepEqual(eligibleDays(synthetic, { from: "20260302", to: "20260315", breakRunDays: 5 }), ["20260302", "20260303", "20260304", "20260305", "20260310", "20260311", "20260312", "20260313"]);
  const gap = new Map(synthetic);
  gap.delete("20260308");
  assert.throws(() => eligibleDays(gap, { from: "20260302", to: "20260315", breakRunDays: 3 }), /contiguous/);
});

test("one third of the permutation is holdout", () => {
  const days = Array.from({ length: 60 }, (_, k) => `2026${String(1 + Math.floor(k / 28)).padStart(2, "0")}${String(1 + (k % 28)).padStart(2, "0")}`);
  const split = registerSplit(days, { seed: 7, holdoutEvery: 3 });
  assert.equal(split.permutation.length, 60);
  assert.deepEqual(split.permutation.map((p) => p.date).sort(), days);
  assert.equal(split.permutation.filter((p) => p.partition === "holdout").length, 20);
  split.permutation.forEach((p, k) => assert.equal(p.partition, k % 3 === 2 ? "holdout" : "train"));
  for (const key of ["assignment_sha256", "holdout_sha256", "train_sha256"]) assert.match(split[key], /^[0-9a-f]{64}$/);
  assert.deepEqual(registerSplit(days, { seed: 7, holdoutEvery: 3 }), split);
  assert.notEqual(registerSplit(days, { seed: 8, holdoutEvery: 3 }).assignment_sha256, split.assignment_sha256);
  assert.notDeepEqual(split.permutation.map((p) => p.date), days);
});

test("the committed registration reproduces", () => {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, "research/meso-register.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const { registration } = computeRegistration(FIXTURES);
  assert.equal(registration.eligible_count, registration.eligible_count | 0);
  assert.ok(registration.eligible_count >= 60, "pool must cover the 40 + 20 quotas");
  assert.deepEqual(registrationMismatches({ ...registration, holdout_sha256: "0".repeat(64) }, registration), ["holdout_sha256"]);
});

// Rules v2 (scaled-down Task 10 ruling, reviewer note (c)): the calendar and split lines are v1 byte-for-byte, so the
// split hashes registered in v1 (commit 18903fb) are unchanged and only rules_sha256 moves.
test("rules v2 keeps the v1 split: only rules_sha256 changes", () => {
  const text = readFileSync(join(FIXTURES, "rules.json"), "utf8");
  assert.ok(text.includes(`  "calendar": { "from": "20250602", "to": "20261030", "weekdays": "Mon-Fri", "break_run_days": 3 },\n`));
  assert.ok(text.includes(`  "split": { "seed": 20261124, "holdout_every": 3, "quotas": { "train": 40, "holdout": 20 } },\n`));
  const { registration, rules } = computeRegistration(FIXTURES);
  assert.equal(rules.version, "meso-n3s-rules-v2");
  assert.deepEqual([registration.eligible_count, registration.assignment_sha256, registration.holdout_sha256, registration.train_sha256], [
    325, "bf6389ec2ed6ae2e15880ae8a573c7491355353c9cd43ac9f4692055e214a6b4",
    "f5a1b4b2066ceb6658c5567ee3129f8b4bb9995b9150ba6011a6cf7d1f660ebb", "c010c0cf8a93b3f7bd8213af8ea6c405f70c564c8523c5c97d7ec18637dc99cf",
  ]);
  const stored = JSON.parse(readFileSync(join(FIXTURES, "registration.json"), "utf8"));
  assert.equal(stored.rules_sha256, registration.rules_sha256);
  assert.deepEqual(stored.superseded, [{ rules_sha256: "1dee6b2cad870510a3cd05163236a281be9021a6ea52e53022eaa11aa5ed1721", registered_before_commit: "07d850710e370f5be6d6835003d9e266cc50abdd" }]);
});
