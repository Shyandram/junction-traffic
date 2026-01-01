// G32 v0.3 Task 11: the US-101 runner, synthetic pages in a temp directory only. No real data is read here.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLocked } from "./g32/acceptance.mjs";
import { loadG32Ledger } from "./g32/ledger.mjs";
import { loadSettings } from "./g32/ngsim-cpp-replay.mjs";
import { parseCsvLine, run, summariseMode } from "./g32/ngsim-cpp-run.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const cfg = loadLocked("B");
const settings = loadSettings();
const FT = 1 / 0.3048;
const IDS = { c: 1, f: 2, o: 3, b: 4 };

// Synthetic scene: a cutter c (lane 2 -> 3), a follower f and an old leader o in lane 3, a background car b in lane 2.
// 10 Hz, 20 m/s, the cutter ramps across at 1 m/s; the follower brakes mildly after the cut-in. Two copies 100 s apart.
function scene(idOffset, timeOffsetS) {
  const rows = [];
  const mk = (id, k, f) => ({ id: IDS[id] + idOffset, k, ...f });
  const vF = k => { const t = k / 10; return t <= 0.1 ? 20 : t <= 3.1 ? 20 - 2 * (t - 0.1) : t <= 9.1 ? 14 + (t - 3.1) : 20; };
  let x = 0; const xF = [];
  for (let k = -80; k <= 260; k++) { if (k > -80) x += 0.5 * (vF(k - 1) + vF(k)) * 0.1; xF[k + 80] = x; }
  const x0 = xF[80];
  for (let k = -80; k <= 260; k++) {
    const t = k / 10, lat = Math.min(9, Math.max(2, 5 + t)), after = k >= 10;
    rows.push(mk("c", k, { lat, lon: 15 + 20 * t, lane: lat >= 6 ? 3 : 2, v: 20, prec: 0, sp: 0, len: 4.5 }));
    rows.push(mk("f", k, { lat: 7.5, lon: xF[k + 80] - x0, lane: 3, v: vF(k), prec: (after ? IDS.c : IDS.o) + idOffset, sp: (after ? 15 + 20 * t : 40 + 20 * t) - (xF[k + 80] - x0), len: 4.5 }));
    rows.push(mk("o", k, { lat: 7.5, lon: 40 + 20 * t, lane: 3, v: 20, prec: 0, sp: 0, len: 4.5 }));
    rows.push(mk("b", k, { lat: 4.4, lon: 500 + 20 * t, lane: 2, v: 20, prec: 0, sp: 0, len: 4.5 }));
  }
  return rows.map(r => [r.id, r.k + 1000 + timeOffsetS * 10, 1118847000000 + Math.round((r.k / 10 + timeOffsetS) * 1000), r.lat * FT, r.lon * FT, r.len * FT, 1.8 * FT, 2,
    r.v * FT, 0, r.lane, r.prec, 0, r.sp * FT, 0, "us-101"].join(","));
}

function makeData() {
  const dir = mkdtempSync(join(tmpdir(), "ngsim-run-"));
  mkdirSync(join(dir, "pages"));
  const lines = [...scene(0, 0), ...scene(10, 100)];
  const header = cfg.select_columns.join(",");
  const half = Math.ceil(lines.length / 2);
  const pages = [lines.slice(0, half), lines.slice(half)];
  const files = pages.map((p, i) => {
    const text = `${header}\n${p.join("\n")}\n`;
    const path = `pages/page-00${i}.csv`;
    writeFileSync(join(dir, path), text);
    return { path, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) };
  });
  const base = loadG32Ledger();
  const ledger = { ...base, datasets: [{ ...base.datasets[0], status: "local", files }] };
  return { dir, ledger };
}

test("g32 parseCsvLine splits plain and quoted fields", () => {
  assert.deepEqual(parseCsvLine("a,b,c"), ["a", "b", "c"]);
  assert.deepEqual(parseCsvLine('a,"b,c",d'), ["a", "b,c", "d"]);
});

test("g32 the runner reads no row when the ledger refuses", async t => {
  const { dir, ledger } = makeData();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let reads = 0;
  for (const bad of [{ ...ledger, datasets: [{ ...ledger.datasets[0], status: "not_acquired" }] },
    { ...ledger, datasets: [{ ...ledger.datasets[0], role: "calibration" }] },
    { ...ledger, datasets: [{ ...ledger.datasets[0], files: [{ ...ledger.datasets[0].files[0], sha256: "" }, ledger.datasets[0].files[1]] }] }]) {
    await assert.rejects(run({ dataRoot: dir, outPath: join(dir, "x.json"), deps: { ledger: bad, freeze: {}, skipCliHash: true, cli: process.execPath,
      readPage: () => { reads++; return []; } } }));
  }
  assert.equal(reads, 0);
});

test("g32 the runner refuses a page whose hash differs from the ledger", async t => {
  const { dir, ledger } = makeData();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, ledger.datasets[0].files[0].path), "tampered\n");
  await assert.rejects(run({ dataRoot: dir, outPath: join(dir, "x.json"), deps: { ledger, freeze: {}, skipCliHash: true, cli: process.execPath } }), /hashes differ/);
});

test("g32 the runner turns synthetic pages into a summary only file", { skip: !cli }, async t => {
  const { dir, ledger } = makeData();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outPath = join(dir, "out", "summary.json");
  const result = await run({ dataRoot: dir, outPath, deps: { ledger, freeze: { freeze_commit: "test" }, skipCliHash: true, cli, workDir: join(dir, "work") } });
  const text = readFileSync(outPath, "utf8");
  assert.equal(result.detection.events_detected, 2);
  assert.equal(result.replay.events_replayed, 2);
  assert.match(result.attribution, /CC BY-SA 3\.0/);
  assert.deepEqual(result.looks, ["current_baseline_off", "phase_B_complete_on"]);
  assert.equal(text.includes("fol-"), false, "no per-event ids in the output");
  for (const mode of ["off", "on"]) {
    const rows = result[mode].comparisons;
    assert.ok(rows.length >= 2);
    assert.ok(rows.every(r => r.verdict === "record_only"), "two events are far under 30: record only");
    assert.equal(result[mode].perception.events, 2);
  }
  assert.ok(result.on.perception.core_event_types_naming_the_follower.interaction_perceived >= 1);
  assert.equal(result.off.perception.core_event_types_naming_the_follower.interaction_perceived, undefined);
  t.diagnostic(JSON.stringify({ off: result.off.perception, on: result.on.perception }));
});

test("g32 summariseMode judges a group with 30 events in 5 or more blocks and records a smaller one", () => {
  const mk = (i, speed, d) => ({ t0_s: i * 150, speed, obs: { max_decel_smoothed_mps2: 1 + (i % 5) * 0.1, headway_recovery_s: 3 },
    sim: { max_decel_smoothed_mps2: 1 + (i % 5) * 0.1 + d, headway_recovery_s: 3 }, perception: { peak_brake_mps2: 4, capability_brake: true, first_capability_brake_rel_t0_s: 0.5, min_speed_ratio_to_cutter: 0.7 }, eventTypes: {} });
  const items = [...Array.from({ length: 40 }, (_, i) => mk(i, 12, 0)), ...Array.from({ length: 10 }, (_, i) => mk(100 + i, 3, 0))];
  const out = summariseMode(items, cfg);
  const by = (g, q) => out.comparisons.find(r => r.group === g && r.quantity === q);
  assert.equal(by("[10,15)", "max_decel_smoothed_mps2").verdict, "no_contradiction");
  assert.equal(by("[0,5)", "max_decel_smoothed_mps2").verdict, "record_only");
  assert.equal(by("[0,5)", "max_decel_smoothed_mps2").record_only_reason, "events");
  const shifted = summariseMode(items.map(it => ({ ...it, sim: { ...it.sim, max_decel_smoothed_mps2: it.sim.max_decel_smoothed_mps2 + 2 } })), cfg);
  assert.equal(shifted.comparisons.find(r => r.group === "all" && r.quantity === "max_decel_smoothed_mps2").verdict, "contradiction");
});
