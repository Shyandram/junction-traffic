import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";

import { ANKENG_BLOCK_MINUTES, ankengFieldSeries, computeAnkengDeltas, fiveMinuteBlocks } from "./ankeng-field.mjs";
import { ROOT } from "./ledger.mjs";

const rows = (minutes, flow, speed, station = "merge-section") =>
  minutes.map(minute_index => ({ minute_index, station, flow_veh: flow, speed_kph: speed }));

// Day A: minutes 0–4 flow 10 at 80 km/h, 5–9 flow 20 at 90 km/h, and a partial sixth block (minute 10, flow 1000) that is
// never a block. Day B: two blocks of flow 30 at 100 km/h.
function twoDays() {
  return [
    { day: "2025-01-06", minutes: 11, rows: [...rows([0, 1, 2, 3, 4], 10, 80), ...rows([5, 6, 7, 8, 9], 20, 90), ...rows([10], 1000, 10)] },
    { day: "2025-01-13", minutes: 10, rows: rows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 30, 100) },
  ];
}

test("Ankeng δ strata are days and blocks are 5-minute runs", () => {
  // Day A draws {10,10}, {10,20}, {20,20} with probability 1/4, 1/2, 1/4; day B always {30,30}.
  // Pooled flow means {20, 22.5, 25}, point 22.5: half-width 2.5, relative 2.5 / 22.5 = 1/9.
  // Pooled speed means {90, 92.5, 95}: half-width 2.5 km/h.
  const d = computeAnkengDeltas(twoDays());
  assert.equal(ANKENG_BLOCK_MINUTES, 5);
  assert.ok(Math.abs(d.flow_wape.value - 1 / 9) < 1e-12);
  assert.equal(d.flow_wape.kind, "relative_halfwidth");
  assert.equal(d.flow_wape.field_point, 22.5);
  assert.equal(d.speed_mae_kph.value, 2.5);
  assert.equal(d.speed_mae_kph.kind, "halfwidth");
  assert.equal(d.speed_mae_kph.field_point, 92.5);
  assert.deepEqual(d.flow_wape.blocks_by_day, { "2025-01-06": 2, "2025-01-13": 2 });
  assert.deepEqual(d.flow_wape.leftover_minutes_by_day, { "2025-01-06": 1, "2025-01-13": 0 });
  // Per-day point estimates are a diagnostic beside the day-stratified δ (R3, F6).
  assert.equal(d.flow_wape.per_day["2025-01-06"].field_point, 15);
  assert.equal(d.flow_wape.per_day["2025-01-13"].field_point, 30);
  assert.equal(d.flow_wape.status, "locked");
});

test("blocks are full 5-minute runs of one series; a day with fewer than 2 blocks is insufficient", () => {
  assert.deepEqual(fiveMinuteBlocks(11), [[0, 5], [5, 10]]);
  assert.deepEqual(fiveMinuteBlocks(4), []);
  const days = [...twoDays(), { day: "2025-01-20", minutes: 4, rows: rows([0, 1, 2, 3], 5, 50) }];
  const d = computeAnkengDeltas(days);
  assert.equal(d.flow_wape.status, "insufficient_data");
  assert.match(d.flow_wape.reason, /2025-01-20 has 0 usable blocks/);
});

test("two excerpts of one day share the day stratum but must not overlap", () => {
  const day = "2025-03-17";
  const a = { day, start_minute: 478, minutes: 10, rows: rows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 10, 80) };
  const b = { day, start_minute: 511, minutes: 10, rows: rows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 20, 90) };
  assert.deepEqual(computeAnkengDeltas([a, b]).flow_wape.blocks_by_day, { [day]: 4 });
  assert.throws(() => computeAnkengDeltas([a, { ...b, start_minute: 480 }]), /overlap/);
});

test("null flow and speed minutes are left out of the statistic", () => {
  const days = twoDays();
  days[1].rows.push({ minute_index: 3, station: "ramp-ws", flow_veh: null, speed_kph: null });
  const d = computeAnkengDeltas(days);
  assert.ok(Math.abs(d.flow_wape.value - 1 / 9) < 1e-12);
  assert.equal(d.speed_mae_kph.value, 2.5);
});

function syntheticDay(files) {
  const dir = mkdtempSync(join(tmpdir(), "g15-ankeng-"));
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const listed = Object.keys(files).map(name => {
    const bytes = readFileSync(join(dir, name));
    return { path: relative(ROOT, join(dir, name)), sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  });
  return { dir, listed };
}

test("an Ankeng day is gated by its ledger row before any read", async () => {
  const { dir, listed } = syntheticDay({ "study.json": "{}", "VD.xml": "<x/>" });
  const row = role => ({ schema: "g15-data-ledger-v1", datasets: [{ id: "ankeng-2000-01-03", role, status: "local", contaminated: false,
    conditional: null, files: listed }] });
  // holdout: refused by role, before anything in the directory is parsed (the files are not valid VD data)
  await assert.rejects(ankengFieldSeries(dir, { ledger: row("holdout") }), /ankeng-2000-01-03 is holdout; develop not allowed/);
  // a directory no ledger row lists
  await assert.rejects(ankengFieldSeries(dir, { ledger: { schema: "g15-data-ledger-v1", datasets: [] } }), /no ledger row lists/);
  // an XML file the row does not list is refused: the loader would read it
  writeFileSync(join(dir, "VDLive_0800.xml"), "<x/>");
  await assert.rejects(ankengFieldSeries(dir, { ledger: row("development") }), /VDLive_0800\.xml is not in the ledger row/);
});

test("a day with exactly one 5-minute block is insufficient", () => {
  const days = [...twoDays(), { day: "2025-01-20", minutes: 7, rows: rows([0, 1, 2, 3, 4, 5, 6], 5, 50) }];
  const d = computeAnkengDeltas(days);
  assert.equal(d.flow_wape.status, "insufficient_data");
  assert.match(d.flow_wape.reason, /2025-01-20 has 1 usable blocks \(< 2\)/);
  assert.equal(d.flow_wape.blocks_by_day["2025-01-20"], 1);
});

test("a resample with no finite value is a null draw and makes the δ insufficient", () => {
  // Two days of three blocks; each day's third block holds only null minutes. A draw is null when both days draw their
  // null block three times: probability (1/3)^6 = 1/729, so about 14 of 10,000 draws.
  const day = name => ({ day: name, minutes: 15, rows: [...rows([0, 1, 2, 3, 4], 10, 80), ...rows([5, 6, 7, 8, 9], 20, 90),
    ...rows([10, 11, 12, 13, 14], null, null)] });
  const d = computeAnkengDeltas([day("2025-01-06"), day("2025-01-13")]);
  assert.deepEqual(d.flow_wape.usable_by_day, { "2025-01-06": 2, "2025-01-13": 2 });
  assert.ok(d.flow_wape.null_draws > 0);
  assert.equal(d.flow_wape.status, "insufficient_data");
  assert.match(d.flow_wape.reason, /null draws of 10000/);
  assert.equal(d.speed_mae_kph.status, "insufficient_data");
});

function loaderDay(startAt, detectors) {
  return async () => ({ config: { start_at: startAt, minutes: 1 }, field: { bins: [{ minute_index: 0, detectors }] } });
}
const devRow = (id, listed) => ({ schema: "g15-data-ledger-v1", datasets: [{ id, role: "development", status: "local", contaminated: false,
  conditional: null, files: listed }] });

test("a day's start date must match its ledger id", async () => {
  const { dir, listed } = syntheticDay({ "study.json": "{}", "VD.xml": "<x/>" });
  await assert.rejects(ankengFieldSeries(dir, { ledger: devRow("ankeng-2000-01-03", listed), load: loaderDay("2000-01-10T07:44:00+08:00", []) }),
    /starts on 2000-01-10 but is listed by ankeng-2000-01-03/);
});

test("station flow sums lanes (null if a lane is missing) and speed is volume-weighted", async () => {
  const { dir, listed } = syntheticDay({ "study.json": "{}", "VD.xml": "<x/>" });
  const detectors = [
    { id: "two-lane", lanes: [{ volume: 10, speed_kph: 80 }, { volume: 30, speed_kph: 100 }] },
    { id: "lane-missing", lanes: [{ volume: null, speed_kph: null }, { volume: 5, speed_kph: 60 }] },
    { id: "speed-missing", lanes: [{ volume: 4, speed_kph: null }, { volume: 6, speed_kph: 70 }] },
    { id: "empty", lanes: [{ volume: 0, speed_kph: null }, { volume: 0, speed_kph: null }] },
  ];
  const series = await ankengFieldSeries(dir, { ledger: devRow("ankeng-2000-01-03", listed), load: loaderDay("2000-01-03T07:44:00+08:00", detectors) });
  assert.deepEqual([series.day, series.start_minute, series.ledger_id], ["2000-01-03", 464, "ankeng-2000-01-03"]);
  assert.deepEqual(series.rows, [
    { minute_index: 0, station: "two-lane", flow_veh: 40, speed_kph: 95 },          // (10·80 + 30·100) / 40
    { minute_index: 0, station: "lane-missing", flow_veh: null, speed_kph: null },
    { minute_index: 0, station: "speed-missing", flow_veh: 10, speed_kph: null },
    { minute_index: 0, station: "empty", flow_veh: 0, speed_kph: null },
  ]);
});
