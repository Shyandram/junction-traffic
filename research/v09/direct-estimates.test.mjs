// v0.9 Task 13: the direct estimates. Synthetic inputs only (no clip, no day): the estimators are checked on constructed trajectories;
// the committed results and parameter set v1 are checked for hashes, the gate list and loadability (JS compile, and the C++ core when
// JUNCTION_CORE_CLI is set; the C++ part is heavy: run it under the heavy lock).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { cppClosedLoop, streamCore, writeCppPackage } from "../../parity/amit-run-cpp.mjs";
import { compileV09, exportBehaviourSet } from "./behaviour-quantities.mjs";
import { CURRENT, T_GRID, bestT, pairSegments, replayWindow, stoppedPairGaps, windowParams } from "./direct-estimates-core.mjs";
import { CALIBRATION_CLIPS, ANKENG_CALIBRATION_DAY, bootstrapInterval, laneMinuteSummary } from "./direct-estimates.mjs";
import { buildParamSet, canonical, loadParamSet, sha256Of, signalStopBlock, startResponseBlock, verifyParamSet } from "./param-set-v1.mjs";
import { queuePackage } from "./start-stop-support.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const cli = process.env.JUNCTION_CORE_CLI;
const skipCli = cli ? false : "JUNCTION_CORE_CLI is needed";
const python = process.env.JUNCTION_PYTHON;
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-t13-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const DT = 0.1;

// A constructed leader: cruise at 8 m/s, brake to 3 m/s, hold, accelerate back. Rows as extractStream writes them.
function leaderRows(n) {
  const rows = [];
  let s = 30;
  let v = 8;
  for (let k = 0; k < n; k++) {
    const phase = k % 200;
    const target = phase < 60 ? 8 : phase < 120 ? 3 : 8;
    v += Math.max(-3.0 * DT, Math.min(2.0 * DT, target - v));
    s += v * DT;
    rows.push({ tick: k, sLr: s - 4.6, vL: v });
  }
  return rows;
}

function followerTrace(T, s0, type = "car") {
  const leader = leaderRows(300);
  const params = { s0, a: CURRENT[type].a, b: CURRENT[type].b, bLeader: CURRENT[type].b, v0: 12, dt: DT };
  // the follower is built by replay itself, so the "observed" gaps are exactly what the model gives at T
  const window = leader.map(r => ({ ...r, sF: 0, vF: 8, gap: 0 }));
  window[0].sF = leader[0].sLr - (s0 + 8 * T);
  const gaps = replayWindow(window, { ...params, T });
  return window.map((r, k) => ({ ...r, gap: gaps[k], vF: 8 }));
}

test("v09 open loop recovers a known time headway on a constructed trajectory", () => {
  for (const T of [0.8, 1.5, 2.2]) {
    const window = followerTrace(T, 1.7);
    const best = bestT([window], () => ({ s0: 1.7, a: CURRENT.car.a, b: CURRENT.car.b, bLeader: CURRENT.car.b, v0: 12, dt: DT }));
    assert.equal(best.T, T);
    assert.ok(best.rmse < 1e-6, `rmse ${best.rmse}`);
  }
  assert.equal(T_GRID[0], 0.2);
  assert.equal(T_GRID.at(-1), 3);
});

test("v09 stopped pairs: a run of at least two seconds below 0.5 m/s is one event with the median gap", () => {
  const rows = (v, gaps) => gaps.map((gap, k) => ({ tick: k, leader: "L", leaderType: "car", gap, vF: v, vL: v }));
  const stopped = rows(0.1, Array(30).fill(2.0));
  const moving = rows(4, Array(30).fill(9));
  const short = rows(0.1, Array(10).fill(1));
  const events = stoppedPairGaps([{ type: "car", follower: "F", leader: "L", rows: [...stopped, ...moving, ...short] }], DT);
  assert.equal(events.length, 1);
  assert.equal(events[0].gap_m, 2.0);
});

test("v09 pair segments exclude two seconds around a leader's lateral move and ticks before the entry run-in", () => {
  const dt = DT;
  const ticks = new Map();
  const leaderTicks = new Map();
  const rows = [];
  for (let k = 0; k < 400; k++) {
    ticks.set(k, { s: 20 + k * 0.5, n: 0, v: 5, a: 0 });
    leaderTicks.set(k, { s: 40 + k * 0.5, n: k < 200 ? 0 : 1.5, v: 5, a: 0 });
    rows.push({ tick: k, leader: "L", leaderType: "car", gap: 15, vF: 5, aF: 0, sF: 20 + k * 0.5, nF: 0, vL: 5, sLr: 40 + k * 0.5, nL: 0, wL: 1.8 });
  }
  const vehicles = new Map([["F", { type: "car", firstS: 20, ticks, w: 1.8 }], ["L", { type: "car", firstS: 40, ticks: leaderTicks, w: 1.8 }]]);
  const segments = pairSegments({ vehicles, rows: new Map([["F", rows]]) }, dt);
  assert.ok(segments.length >= 1);
  const covered = new Set(segments.flatMap(s => s.rows.map(r => r.tick)));
  // entry: 12 m + 25 / 8 m at 5 m/s means 15.125 m of travel, 31 ticks at 0.5 m per tick
  assert.ok(![...covered].some(t => t < 31), "no tick inside the run-in");
  // the leader moves laterally by more than 1 m between ticks 180 and 200 (the displacement is measured over 2 s): ticks near it are out
  assert.ok(![...covered].some(t => t >= 200 && t <= 220), "the lateral event and the two seconds around it are removed");
});

test("v09 the estimators name only calibration data (T13-1)", () => {
  assert.deepEqual(CALIBRATION_CLIPS, ["A03-01", "A03-02", "A03-03"]);
  assert.equal(ANKENG_CALIBRATION_DAY, "ankeng-2025-04-14");
  for (const file of ["direct-estimates.mjs", "direct-estimates-core.mjs", "param-set-v1.mjs", "fit/start_fit.py"]) {
    const text = readFileSync(join(here, file), "utf8");
    for (const banned of [/A0[1246]-/, /\bA0[1246]\b/, /2025-05/, /2025-03/, /2025-04-(07|21|28)/, /i-?80/i, /us-?101/i, /zhubei/i]) {
      assert.doesNotMatch(text.replace(/T13-1[^\n]*/g, ""), banned, `${file} mentions ${banned}`);
    }
  }
});

test("v09 the bootstrap is seeded and reproducible (K-501)", () => {
  const units = Array.from({ length: 40 }, (_, i) => i);
  const stat = s => s.reduce((a, b) => a + b, 0) / s.length;
  assert.deepEqual(bootstrapInterval(units, stat, { draws: 500 }), bootstrapInterval(units, stat, { draws: 500 }));
  const { lo, hi } = bootstrapInterval(units, stat, { draws: 2000 });
  assert.ok(lo < 19.5 && hi > 19.5);
});

test("v09 lane-minute summary splits free-flow lane-minutes at 12 vehicles", () => {
  const rows = [{ station: "x", volume: 5, speed_kph: 90, occupancy_pct: 3 }, { station: "x", volume: 13, speed_kph: 40, occupancy_pct: 30 }, { station: "x", volume: null, speed_kph: null, occupancy_pct: null }];
  const out = laneMinuteSummary(rows).x;
  assert.equal(out.lane_minutes, 3);
  assert.equal(out.with_speed, 2);
  assert.equal(out.free_flow, 1);
  assert.equal(out.speed_mps_free.p50, 25);
});

test("v09 start fit: the shared-sigma model recovers a synthetic lognormal and the tables are the G15 100-quantile form", { skip: python ? false : "JUNCTION_PYTHON is needed" }, () => {
  const dir = scratch();
  const step = 0.1001001;
  const rows = [];
  // deterministic synthetic delays: quantiles of a lognormal (median 1.0 s for followers, 2.0 s for heads, sigma 0.5), as tick-quantised onsets
  const z = [-1.28, -0.67, -0.25, 0, 0.25, 0.67, 1.28];
  let id = 0;
  const add = (type, group, position, median, base) => {
    for (const q of z) {
      for (let rep = 0; rep < 3; rep++) {
        const delay = median * Math.exp(0.5 * q);
        const k = Math.max(0, Math.round(delay / step));
        const row = { clip: "S01-01", step_s: step, green_start_ns: 1e9 * (1 + (id % 9)), coverage: "complete", agent_id: `a${id++}`, type, position, position_group: group, status: "paired",
          onset_s: base === "green" ? k * step : (k + 5) * step, leader_trigger_s: base === "green" ? null : 5 * step };
        rows.push(row);
      }
    }
  };
  add("car", "1", 1, 2.0, "green");
  add("motorcycle", "1", 1, 2.0, "green");
  add("car", "2-4", 3, 1.0, "leader");
  add("motorcycle", "2-4", 3, 1.0, "leader");
  writeFileSync(join(dir, "in.json"), JSON.stringify(rows));
  const run = spawnSync(python, ["-I", "-B", join(here, "fit/start_fit.py"), join(dir, "in.json"), join(dir, "out.json")], { encoding: "utf8", env: { ...process.env, V09_START_FIT_DRAWS: "30" } });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
  assert.equal(out.n_paired, rows.length);
  // the seven quantile points have a standard deviation of 0.784, so the sample's log spread is 0.5 * 0.784
  assert.ok(Math.abs(out.sigma.value - 0.5 * 0.784) < 0.08, `sigma ${out.sigma.value}`);
  assert.ok(Math.abs(out.merged_cells.head.median_s - 2.0) < 0.4);
  assert.ok(Math.abs(out.merged_cells["car:follower"].median_s - 1.0) < 0.3);
  for (const cell of ["car:1", "car:2-4", "car:5+", "motorcycle:1", "motorcycle:2-4", "motorcycle:5+"]) assert.equal(out.cells[cell].quantiles_s.length, 100);
  assert.deepEqual(out.cells["car:5+"].quantiles_s, out.cells["car:2-4"].quantiles_s, "5+ shares the merged follower table");
});

test("v09 results and param-set-v1 are consistent (hash, rebuild, gates)", () => {
  const stored = loadParamSet();
  assert.ok(verifyParamSet(stored), "the stored sha256 is the canonical hash of the body");
  assert.equal(canonical(stored), canonical(buildParamSet()), "rebuilt from research/v09/results/direct-*.json it is the same file");
  assert.match(stored.sha256, /^[0-9a-f]{64}$/);
  for (const entry of stored.entries) assert.match(entry.tag, /^(fit:\S+|\[假設\])$/);
  for (const name of ["direct-following.json", "direct-following-sensitivity.json", "direct-families.json", "direct-families-sensitivity.json", "direct-stop.json", "direct-start.json", "direct-ankeng.json"]) {
    const text = readFileSync(join(here, "results", name), "utf8");
    assert.doesNotMatch(text, /amit:\d+:/, `${name} carries no track id`);
  }
  const following = JSON.parse(readFileSync(join(here, "results", "direct-following.json"), "utf8"));
  assert.deepEqual(following.clips, CALIBRATION_CLIPS);
  assert.equal(following.sensitivity, false);
  assert.equal(JSON.parse(readFileSync(join(here, "results", "direct-following-sensitivity.json"), "utf8")).sensitivity, true);
});

test("v09 param-set-v1 loads and round-trips", { skip: skipCli }, async () => {
  const stored = loadParamSet();
  const compiled = compileV09({ modelVersion: stored.modelVersion, entries: stored.entries });
  const set = exportBehaviourSet(compiled, { seed: 42 });
  assert.deepEqual(JSON.parse(JSON.stringify(set)), set, "the manifest value survives a JSON round trip");
  assert.equal(sha256Of(JSON.parse(JSON.stringify(stored.entries))), sha256Of(stored.entries));
  // the blocks translate to the T11 forms
  const stop = signalStopBlock(stored);
  const start = startResponseBlock(stored, "A03-01", 42);
  assert.deepEqual(Object.keys(stop).sort(), ["offset_m", "setback_m"]);
  assert.equal(start.mode, "lognormal-position-v1");
  assert.deepEqual(Object.keys(start.cells).sort(), ["car:1", "car:2-4", "car:5+", "motorcycle:1", "motorcycle:2-4", "motorcycle:5+"]);
  // the C++ core accepts the set and both blocks on a synthetic queue of cars and motorcycles, and releases the queue through the start response
  const dir = scratch();
  const manifest = await queuePackage(dir, { cars: 8, types: ["car", "motorcycle", "car", "motorcycle", "car", "car", "motorcycle", "car"], redTicks: 250, duration: 600,
    extraClosedLoop: {} });
  const base = JSON.parse(readFileSync(manifest, "utf8")).closed_loop;
  const closed = cppClosedLoop(base, {});
  closed.behaviour_set = set;
  closed.behaviour = { signal_stop: stop, start_response: { ...start, trigger: { ...start.trigger, interval_s: 0.1, jitter_m: 0.25 }, distance_m: 30 } };
  const folder = join(scratch(), "run");
  writeCppPackage(manifest, folder, closed);
  const counts = {};
  let ticks = 0;
  await streamCore(cli, folder, record => {
    if (record.type !== "frame") return;
    ticks++;
    for (const event of record.events ?? []) counts[event.type] = (counts[event.type] ?? 0) + 1;
  });
  assert.ok(ticks > 500);
  assert.ok((counts.queue_start_release ?? 0) >= 4, `the start response released the queue: ${JSON.stringify(counts)}`);
});
