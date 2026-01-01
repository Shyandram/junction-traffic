import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { prepareAmitSignalClip } from "../research/amit-calibration.mjs";
import { buildAmitThroughGeometry } from "../research/amit-corridor-geometry.mjs";
import { createCorridorFootprintAudit } from "../research/corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { START_RULE_FUNCTIONS, createAmitSignalMotionAudit } from "../research/amit-signal-motion.mjs";
import { loadYingcaiSumoTools } from "../research/yingcai-sumo.mjs";
import { METRICS, blocks } from "./amit-metrics.mjs";
import { AMIT_RUN_SCHEMA, channelOf, fieldRun, junctionRun, modelCollisionAudit, startOptions, sumoRun, validateAmitRun } from "./amit-run.mjs";
import { assertVerified, loadLedger } from "./ledger.mjs";
import { markings, SYNTHETIC_RUN as synthetic, syntheticPackage } from "./test-support.mjs";

// Scratch directories of this file, removed after its tests (the tamper copy alone is tens of MB).
const scratchDirs = [];
const scratch = prefix => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
};
after(() => { for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true }); });


const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AMIT = join(ROOT, ".junction-env/data/amit-si-4.3");
const hasAmit = existsSync(`${AMIT}/A03/A03-01_TRJ.csv`);
const CLI = join(ROOT, "parity/cli.mjs");

function sampleRun() {
  return {
    schema: AMIT_RUN_SCHEMA, engine: "field", clip: "A03-01", site: "A03", data_role: "calibration", variant: null, seed: null,
    step_ns: 100_100_100, duration_ticks: 100, channels: { count: 2 },
    cycles: [{
      green_start_ns: 1_001_001_000, green_end_ns: 5_005_005_000, coverage: "complete", queued: true, first_s: 1.5,
      crossings: [{ agent_id: "7", type: "car", t_s: 1.5, channel: 0 }, { agent_id: "8", type: "motorcycle", t_s: 1.6, channel: 1 }],
      entry_crossings: [{ agent_id: "9", type: "car", t_s: 0.4 }],
      motion: { status: "paired", stop_distance_m: 1.2, green_to_move_s: 0.9, move_to_stop_s: 0.6 },
    }],
    exit_windows: [{ start_s: 0, car: 3, motorcycle: 1 }], partial_window: null,
    trips: [{ agent_id: "7", type: "car", entry_s: 0.2, exit_s: 4.1 }, { agent_id: "9", type: "car", entry_s: 1.4, exit_s: null }],
    admissions: [], pending_at_end: 0, collisions: 0, safety_brakes: null, frames_sha256: null,
  };
}

// A stop line whose direction keeps line_fraction as the downstream fraction (amit-calibration.mjs downstreamFraction).
const obsSameOrder = { stop: { line_m: [[0, 1, 0], [0, 0, 0]], direction_xy: [1, 0] } };
const obsReversed = { stop: { line_m: [[0, 0, 0], [0, 1, 0]], direction_xy: [1, 0] } };

test("validateAmitRun accepts the documented shape and rejects non-finite values", () => {
  assert.deepEqual(validateAmitRun(sampleRun()), []);
  assert.match(validateAmitRun({ ...sampleRun(), cycles: [{ ...sampleRun().cycles[0], first_s: NaN }] }).join(), /first_s/);
});

test("validateAmitRun names structural faults", () => {
  const run = sampleRun();
  const bad = (patch, pattern) => assert.match(validateAmitRun({ ...run, ...patch }).join(), pattern);
  bad({ schema: "other" }, /schema/);
  bad({ engine: "vissim" }, /engine/);
  bad({ data_role: "test" }, /data_role/);
  bad({ channels: { count: 0 } }, /channels/);
  bad({ cycles: [{ ...run.cycles[0], crossings: [{ agent_id: "7", type: "car", t_s: 1, channel: 2 }] }] }, /crossings\[0\]\.channel/);
  bad({ cycles: [{ ...run.cycles[0], crossings: [...run.cycles[0].crossings].reverse() }] }, /crossings.*order/);
  bad({ cycles: [{ ...run.cycles[0], motion: { ...run.cycles[0].motion, stop_distance_m: Infinity } }] }, /stop_distance_m/);
  bad({ exit_windows: [{ start_s: 0, car: -1, motorcycle: 0 }] }, /exit_windows\[0\]\.car/);
  bad({ partial_window: undefined }, /partial_window/);
  bad({ partial_window: { start_s: 120, end_s: 120, car: 0, motorcycle: 0 } }, /partial_window/);
  bad({ partial_window: { start_s: 120, end_s: 150, car: 1.5, motorcycle: 0 } }, /partial_window\.car/);
  assert.deepEqual(validateAmitRun({ ...run, partial_window: { start_s: 120, end_s: 150, car: 2, motorcycle: 0 } }), []);
  bad({ trips: [{ agent_id: "7", type: "car", entry_s: 3, exit_s: 2 }] }, /trips\[0\]/);
  bad({ admissions: [{ agent_id: "1", type: "car", request_s: 0, spawn_s: null, requested_mps: 5, admitted_mps: null, binding: null }] }, /admissions/);
  bad({ collisions: 1 }, /collisions/);
  bad({ frames_sha256: "abc" }, /frames_sha256/);
  assert.match(validateAmitRun(null).join(), /object/);
  // Duplicate block keys (fix round 1).
  bad({ trips: [...run.trips, { ...run.trips[0] }] }, /trips: duplicate agent_id 7/);
  bad({ exit_windows: [...run.exit_windows, { ...run.exit_windows[0] }] }, /exit_windows: duplicate start_s 0/);
  bad({ partial_window: { start_s: 0, end_s: 30, car: 0, motorcycle: 0 } }, /exit_windows: duplicate start_s 0/);
  bad({ cycles: [run.cycles[0], run.cycles[0]] }, /cycles: duplicate green_start_ns/);
});

test("model runs may carry admissions, seeds and a frame digest", () => {
  const run = { ...sampleRun(), engine: "junction", variant: "I0", seed: 42, safety_brakes: 0, frames_sha256: "a".repeat(64),
    admissions: [{ agent_id: "7", type: "car", request_s: 0.1, spawn_s: null, requested_mps: 5, admitted_mps: null, binding: null,
      field_entry_mps: 5 }],
    pending_at_end: 1 };
  assert.deepEqual(validateAmitRun(run), []);
  assert.deepEqual(validateAmitRun({ ...run, admissions: [{ ...run.admissions[0], field_entry_mps: null }] }), []);
  // M-2 (fix round 1): a model record must carry field_entry_mps, null when the field has no entry speed.
  for (const engine of ["junction", "sumo"]) {
    const { field_entry_mps: _, ...bare } = run.admissions[0];
    assert.match(validateAmitRun({ ...run, engine, admissions: [bare] }).join(), /admissions\[0\]\.field_entry_mps/);
  }
});

test("channelOf splits the stop line into equal bands", () => {
  assert.equal(channelOf({ line_fraction: 0.49 }, obsSameOrder, { count: 2 }), 0);
  assert.equal(channelOf({ line_fraction: 1 }, obsSameOrder, { count: 2 }), 1);
  assert.equal(channelOf({ line_fraction: 0.2 }, obsSameOrder, { count: 1 }), 0);
  assert.equal(channelOf({ line_fraction: 0.2 }, obsReversed, { count: 2 }), 1);
  assert.equal(channelOf({ line_fraction: 0 }, obsSameOrder, { count: 2 }), 0);
});

test("channelOf refuses a crossing without a line position", () => {
  assert.throws(() => channelOf({}, obsSameOrder, { count: 2 }), /line_fraction/);
  assert.throws(() => channelOf({ line_fraction: 0.5 }, obsSameOrder, { count: 0 }), /channel count/);
});

/** An audit start row (research/amit-signal-motion.mjs result().starts) of the synthetic clip's 10 s green. */
function syntheticStart(agent_id, line_fraction, channel, { position = 1, onset_s = 1, leader_id = null, leader_trigger_s = null, status = "paired" } = {}) {
  return { green_start_ns: 10e9, agent_id, type: "car", position, position_group: position === 1 ? "1" : position <= 4 ? "2-4" : "5+",
    channel, line_fraction, front_to_stop_m: 2 * position, onset_s, detection_s: onset_s + 0.4, leader_id, leader_start: leader_id === null ? null : true,
    leader_trigger_s, status };
}

function syntheticClip() {
  const S = 1e9;
  const stop = (agent_id, t, line_fraction, signal_state = "green") => ({ line_id: "stop", agent_id, type: "car", time_ns: t * S, signal_state, line_fraction });
  const entry = (agent_id, t) => ({ line_id: "entry", agent_id, type: "car", time_ns: t * S, signal_state: "red" });
  const entries = [entry("e05", 5), entry("e10", 10), entry("e399", 39.9), entry("e40", 40), entry("e90", 90)];
  const cohort = [...entries, stop("a", 11, 0.3), stop("b", 12, 0.8), stop("y", 15, 0.5, "yellow"), stop("g", 25, 0.5), stop("c", 45, 0.1),
    { line_id: "exit", agent_id: "e10", type: "car", time_ns: 30 * S, signal_state: null }];
  return {
    id: "X01-01", siteId: "X01", step_ns: 100_000_000, duration_ticks: 1500, cohort, entries,
    observation: obsSameOrder,
    field: { bin_s: 120, windows: [
      { start_s: 0, end_s: 120, by_type: { car: { counts: { exit: 1 } }, motorcycle: { counts: { exit: 0 } } } },
      { start_s: 120, end_s: 150, by_type: { car: { counts: { exit: 2 } }, motorcycle: { counts: { exit: 1 } } } }] },
    fieldQueue: { samples: [{ tick: 99, missing: false, stopped: { car: 1, motorcycle: 0 } }, { tick: 399, missing: true, stopped: { car: 0, motorcycle: 0 } }] },
    fieldSignalMotion: { cycles: [{ green_start_ns: 10 * S, status: "paired", initial_front_to_stop_m: 1.5, sustained_motion_offset_s: 0.8, motion_to_passage_s: 0.2 }],
      starts: [syntheticStart("a", 0.3, 0, { onset_s: 0.8 }), syntheticStart("q", 0.2, 0, { position: 2, leader_id: "a", leader_trigger_s: 0.5, status: "pre_leader_start" }),
        syntheticStart("b", 0.8, 1)] },
    fieldSignalDischarge: { windows: [
      { green_start_ns: 0, green_end_ns: 3 * S, known_onset: false, coverage: "complete", final_count: null, curve: null },
      { green_start_ns: 10 * S, green_end_ns: 20 * S, known_onset: true, coverage: "complete", final_count: { total: 2 }, curve: [{ elapsed_ns: 1 * S }] },
      { green_start_ns: 40 * S, green_end_ns: 50 * S, known_onset: true, coverage: "partial", final_count: null, curve: null }] },
  };
}

test("fieldRun joins motion and queue by key and bounds entry crossings by the next known onset (synthetic clip)", () => {
  const run = fieldRun(syntheticClip(), { dataRole: "development", channels: { count: 2 } });
  assert.deepEqual(validateAmitRun(run), []);
  assert.deepEqual(run.cycles.map(c => c.green_start_ns), [10e9, 40e9]);
  const [first, second] = run.cycles;
  assert.equal(first.queued, true);
  assert.equal(first.first_s, 1);
  // Yellow-state and out-of-window stop crossings are left out.
  assert.deepEqual(first.crossings.map(c => [c.agent_id, c.t_s, c.channel]), [["a", 1, 0], ["b", 2, 1]]);
  // [10 s, 40 s): the 10 s entry is in, the 5 s entry precedes every known onset, the 40 s entry starts the next cycle.
  assert.deepEqual(first.entry_crossings.map(c => [c.agent_id, c.t_s]), [["e10", 0], ["e399", 29.9]]);
  assert.deepEqual(first.motion, { status: "paired", stop_distance_m: 1.5, green_to_move_s: 0.8, move_to_stop_s: 0.2 });
  assert.equal(second.coverage, "partial");
  assert.equal(second.queued, null);
  assert.equal(second.first_s, null);
  assert.deepEqual(second.crossings.map(c => c.agent_id), ["c"]);
  // The last cycle's entries run to the clip end.
  assert.deepEqual(second.entry_crossings.map(c => [c.agent_id, c.t_s]), [["e40", 0], ["e90", 50]]);
  assert.deepEqual(second.motion, { status: "not_audited", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null });
  assert.deepEqual(run.trips.find(t => t.agent_id === "e10"), { agent_id: "e10", type: "car", entry_s: 10, exit_s: 30 });
  assert.equal(run.trips.find(t => t.agent_id === "e40").exit_s, null);
  // The final 30 s bin is not a block: it is reported apart (Tasks 4+5 ruling).
  assert.deepEqual(run.exit_windows, [{ start_s: 0, car: 1, motorcycle: 0 }]);
  assert.deepEqual(run.partial_window, { start_s: 120, end_s: 150, car: 2, motorcycle: 1 });
  const exact = syntheticClip();
  exact.field.windows[1].end_s = 240;
  assert.equal(fieldRun(exact, { dataRole: "development", channels: { count: 2 } }).partial_window, null);
});

test("run cycles gain the audit's start rows, keyed by green onset (Task 15)", () => {
  const run = fieldRun(syntheticClip(), { dataRole: "development", channels: { count: 2 } });
  const [first, second] = run.cycles;
  const row = (agent_id, channel, rest) => ({ agent_id, type: "car", channel, ...rest });
  assert.deepEqual(first.starts, [
    row("a", 0, { position: 1, position_group: "1", front_to_stop_m: 2, onset_s: 0.8, detection_s: 1.2000000000000002, leader_id: null,
      leader_start: null, leader_trigger_s: null, status: "paired" }),
    row("q", 0, { position: 2, position_group: "2-4", front_to_stop_m: 4, onset_s: 1, detection_s: 1.4, leader_id: "a", leader_start: true,
      leader_trigger_s: 0.5, status: "pre_leader_start" }),
    row("b", 1, { position: 1, position_group: "1", front_to_stop_m: 2, onset_s: 1, detection_s: 1.4, leader_id: null, leader_start: null,
      leader_trigger_s: null, status: "paired" })]);
  assert.deepEqual(second.starts, []);
  // `starts` is the last key of a cycle, so a pre-Task 15 record is the same bytes without it.
  assert.equal(Object.keys(first).at(-1), "starts");
  assert.deepEqual(validateAmitRun(run), []);
});

test("fieldRun refuses start rows channelled differently from the run's channel bands", () => {
  // A start rule with another channel function (here: every start in channel 0) is refused.
  const clip = syntheticClip();
  clip.fieldSignalMotion.starts[2].channel = 0;
  assert.throws(() => fieldRun(clip, { dataRole: "development", channels: { count: 2 } }), /start of b .*channel 0.*bands give 1/);
  const bare = syntheticClip();
  delete bare.fieldSignalMotion.starts;
  assert.throws(() => fieldRun(bare, { dataRole: "development", channels: { count: 2 } }), /no start rows/);
  const stray = syntheticClip();
  stray.fieldSignalMotion.starts.push({ ...syntheticStart("z", 0.1, 0), green_start_ns: 7e9 });
  assert.throws(() => fieldRun(stray, { dataRole: "development", channels: { count: 2 } }), /start of z .*no known-onset cycle/);
});

test("validateAmitRun checks start rows when a cycle has them and accepts records from before Task 15", () => {
  const base = sampleRun();
  assert.equal("starts" in base.cycles[0], false);
  assert.deepEqual(validateAmitRun(base), []);
  const good = { agent_id: "7", type: "car", position: 1, position_group: "1", channel: 0, front_to_stop_m: 0.5, onset_s: 0.9, detection_s: 1.3,
    leader_id: null, leader_start: null, leader_trigger_s: null, status: "paired" };
  const withStarts = rows => ({ ...base, cycles: [{ ...base.cycles[0], starts: rows }] });
  assert.deepEqual(validateAmitRun(withStarts([good, { ...good, agent_id: "8", position: 2, position_group: "2-4", leader_id: "7", leader_start: false,
    leader_trigger_s: 0.5, status: "no_sustained_motion", onset_s: null, detection_s: null }])), []);
  const bad = (patch, pattern) => assert.match(validateAmitRun(withStarts([{ ...good, ...patch }])).join(), pattern);
  bad({ position: 0 }, /starts\[0\]\.position/);
  bad({ position_group: "2-4" }, /starts\[0\]\.position_group/);
  bad({ channel: 2 }, /starts\[0\]\.channel/);
  bad({ status: "early" }, /starts\[0\]\.status/);
  bad({ onset_s: null }, /starts\[0\]: a paired start needs a finite onset_s/);
  bad({ onset_s: NaN }, /starts\[0\]\.onset_s/);
  bad({ leader_id: "6" }, /starts\[0\]: position 1 has no leader/);
  bad({ detection_s: null }, /starts\[0\]\.detection_s: finite exactly when onset_s is/);
  bad({ front_to_stop_m: -1 }, /starts\[0\]\.front_to_stop_m/);
  bad({ leader_start: false }, /starts\[0\]\.leader_start/);
  assert.match(validateAmitRun({ ...base, cycles: [{ ...base.cycles[0], starts: "none" }] }).join(), /starts: not an array/);
});

test("fieldRun refuses a complete cycle whose crossings disagree with the discharge curve", () => {
  const clip = syntheticClip();
  clip.fieldSignalDischarge.windows[1].final_count.total = 3;
  assert.throws(() => fieldRun(clip, { dataRole: "development", channels: { count: 2 } }), /2 crossings but the discharge curve counts 3/);
  const unaudited = syntheticClip();
  delete unaudited.fieldSignalMotion;
  assert.throws(() => fieldRun(unaudited, { dataRole: "development", channels: { count: 2 } }), /prepareAmitSignalClip audits/);
  assert.throws(() => fieldRun(syntheticClip(), { dataRole: "test", channels: { count: 2 } }), /unknown data role/);
});

test("the A03-01 field run is reproducible and covers every known-onset green", { skip: !hasAmit && "AMIT data absent" }, async () => {
  await assertVerified(loadLedger(), "amit-A03-01", "develop");
  const clip = await prepareAmitSignalClip(`${AMIT}/A03/A03-01`, { release: "4.3", movement: { approach: "A", exit: "C" },
    start: startOptions({ count: 1 }, "A03-01") });
  const a = fieldRun(clip, { dataRole: "calibration", channels: { count: 1 } }), b = fieldRun(clip, { dataRole: "calibration", channels: { count: 1 } });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const known = clip.fieldSignalDischarge.windows.filter(w => w.known_onset);
  assert.equal(a.cycles.length, known.length);
  assert.deepEqual(validateAmitRun(a), []);
  // Invariants against the existing observers.
  for (const [index, cycle] of a.cycles.entries()) {
    const window = known[index];
    assert.equal(cycle.green_start_ns, window.green_start_ns);
    if (cycle.coverage === "complete") assert.equal(cycle.crossings.length, window.final_count.total);
    if (cycle.first_s !== null && cycle.crossings.length) assert.equal(cycle.crossings[0].t_s, cycle.first_s);
    assert.ok(cycle.crossings.every(row => row.channel === 0));
    // Task 15: each start's position is its leader chain's depth; a leader with a start row is in the same cycle and channel,
    // nearer the line (fix round 2: a leader may be any vehicle ahead, then leader_start is false).
    const byId = new Map(cycle.starts.map(row => [row.agent_id, row]));
    for (const row of cycle.starts) {
      const leader = row.leader_id === null ? null : byId.get(row.leader_id);
      assert.equal(row.leader_start, row.leader_id === null ? null : Boolean(leader));
      if (leader) assert.equal(row.position, leader.position + 1);
      else assert.ok(row.leader_id === null ? row.position === 1 : row.position >= 2);
      assert.ok(!leader || (leader.channel === row.channel && leader.front_to_stop_m < row.front_to_stop_m));
    }
  }
  assert.ok(a.cycles.some(cycle => cycle.starts.some(row => row.position > 1)), "some A03-01 cycle has a follower");
  // The start window reaches L (19.5 m at A03-01), past the 12 m approach window of the first-vehicle rows (ruling I2).
  assert.ok(a.cycles.some(cycle => cycle.starts.some(row => row.front_to_stop_m > 12)), "no A03-01 start beyond 12 m");
  for (const type of ["car", "motorcycle"]) {
    assert.equal(a.exit_windows.reduce((sum, w) => sum + w[type], 0) + (a.partial_window?.[type] ?? 0), clip.field.by_type[type].counts.exit);
    const trips = a.trips.filter(trip => trip.type === type);
    assert.equal(trips.length, clip.field.by_type[type].counts.entry);
    assert.equal(trips.filter(trip => trip.exit_s !== null).length, clip.field.by_type[type].entry_to_exit.completed);
  }
  const motionKeys = new Set(clip.fieldSignalMotion.cycles.map(row => row.green_start_ns));
  assert.ok(a.cycles.some(cycle => motionKeys.has(cycle.green_start_ns)));
  assert.ok(a.cycles.filter(cycle => !motionKeys.has(cycle.green_start_ns)).every(cycle => cycle.motion.status === "not_audited"));
});

test("the field CLI refuses holdout clips before reading any clip", () => {
  const out = mkdtempSync(join(tmpdir(), "g15-field-"));
  const run = spawnSync(process.execPath, [CLI, "field", "--clips", "A03-01,A04-01", "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /amit-A04-01 is holdout/);
  assert.deepEqual(readdirSync(out), []);
});

test("the field CLI writes one valid record per clip", { skip: !hasAmit && "AMIT data absent" }, () => {
  const out = mkdtempSync(join(tmpdir(), "g15-field-"));
  const run = spawnSync(process.execPath, [CLI, "field", "--clips", "A03-02", "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(out), ["A03-02.json"]);
  const record = JSON.parse(readFileSync(join(out, "A03-02.json"), "utf8"));
  assert.deepEqual(validateAmitRun(record), []);
  assert.equal(record.data_role, "calibration");
  assert.deepEqual(record.channels, { count: 1 });
});

test("the starts CLI refuses a clip the ledger does not allow for fit, before reading any field run", () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-starts-"));
  const out = join(dir, "starts.json");
  const run = spawnSync(process.execPath, [CLI, "starts", "--clips", "A03-01,A02-01", "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /amit-A02-01 is development; fit not allowed/);
  assert.deepEqual(readdirSync(dir), []);
  const usage = spawnSync(process.execPath, [CLI, "starts", "--clips", "A03-01"], { encoding: "utf8" });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /usage: node parity\/cli.mjs starts/);
});

const FIELD_DIR = join(ROOT, ".junction-env/results/g15/field");
const hasFieldRuns = ["A03-01", "A03-02"].every(clip => existsSync(join(FIELD_DIR, `${clip}.json`)));

test("the starts CLI writes the start rows of the named calibration clips as one array (Task 15)", { skip: !hasFieldRuns && "G15 field runs absent" }, () => {
  const out = join(mkdtempSync(join(tmpdir(), "g15-starts-")), "starts.json");
  const run = spawnSync(process.execPath, [CLI, "starts", "--clips", "A03-02,A03-01", "--out", out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const rows = JSON.parse(readFileSync(out, "utf8"));
  const expected = ["A03-02", "A03-01"].flatMap(clip => {
    const record = JSON.parse(readFileSync(join(FIELD_DIR, `${clip}.json`), "utf8"));
    return record.cycles.flatMap(cycle => cycle.starts.map(row => ({ clip, step_s: record.step_ns / 1e9, green_start_ns: cycle.green_start_ns,
      coverage: cycle.coverage, ...row })));
  });
  assert.ok(expected.length > 0);
  assert.deepEqual(rows, expected);
  assert.deepEqual(JSON.parse(run.stdout), { written: [out], rows: expected.length });
});

test("channel-rows prints each record's per-channel class counts from complete cycles", () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-rows-"));
  writeFileSync(join(dir, "X.json"), JSON.stringify(sampleRun()));
  const run = spawnSync(process.execPath, [CLI, "channel-rows", "--runs", dir], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [{ clip: "A03-01", engine: "field",
    rows: [{ channel: 0, car: 1, motorcycle: 0 }, { channel: 1, car: 0, motorcycle: 1 }] }]);
});

test("channel-rows refuses holdout records and role mismatches, printing nothing (fix round 2)", () => {
  const rows = dir => spawnSync(process.execPath, [CLI, "channel-rows", "--runs", dir], { encoding: "utf8" });
  const holdout = mkdtempSync(join(tmpdir(), "g15-rows-"));
  writeFileSync(join(holdout, "A03-01.json"), JSON.stringify(sampleRun()));
  writeFileSync(join(holdout, "A04-01.json"), JSON.stringify({ ...sampleRun(), clip: "A04-01", site: "A04", data_role: "holdout" }));
  const refused = rows(holdout);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /amit-A04-01 is holdout; develop not allowed/);
  assert.equal(refused.stdout, "");
  const mismatch = mkdtempSync(join(tmpdir(), "g15-rows-"));
  writeFileSync(join(mismatch, "A03-01.json"), JSON.stringify({ ...sampleRun(), data_role: "development" }));
  const wrongRole = rows(mismatch);
  assert.equal(wrongRole.status, 1);
  assert.match(wrongRole.stderr, /data_role development differs from the ledger role calibration of amit-A03-01/);
  assert.equal(wrongRole.stdout, "");
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 8: model run records (junctionRun, sumoRun) and the `package` CLI.

const SUMO_VERSION = "1.28.0";
// The same binary resolution as sumoRun (loadYingcaiSumoTools: SUMO_HOME, else PATH).
const sumoTools = await loadYingcaiSumoTools({}).catch(() => null);
const hasSumo = Boolean(sumoTools?.versions.sumo.includes(SUMO_VERSION));

test("a synthetic package must state its start rule; a real clip's comes from the fixtures (Tasks 15+16 fix round 1)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-pkg-"));
  const manifest = await syntheticPackage(dir);
  const raw = JSON.parse(readFileSync(manifest, "utf8"));
  delete raw.closed_loop.study.g15.start_rule;
  writeFileSync(manifest, `${JSON.stringify(raw, null, 2)}\n`);
  await assert.rejects(junctionRun(manifest, synthetic), /synthetic package needs a start_rule/);
  rmSync(dir, { recursive: true, force: true });
  // Field and model share one rule per clip: the site's jitter amplitude, the clip's insertion offset L, and the same trigger,
  // leader search and queued test (fix round 2, binding on Task 17).
  const jitter = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/standing-jitter.json"), "utf8")).sites;
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8")).visibility;
  for (const clip of ["A02-01", "A03-02"]) {
    const field = startOptions({ count: 1 }, clip), model = startOptions({ count: 1 }, clip, { model: true });
    assert.deepEqual([field.jitter_m, field.window_m], [jitter[clip.slice(0, 3)].jitter_m, probes[clip].insertion_offset_m]);
    assert.deepEqual([model.jitter_m, model.window_m], [field.jitter_m, field.window_m]);
    for (const name of ["trigger", "leaderOf", "queued"]) {
      assert.equal(field[name], START_RULE_FUNCTIONS[name]);
      assert.equal(model[name], START_RULE_FUNCTIONS[name]);
    }
  }
});

test("a model frame stream runs through the same start-rule functions as the field (fix round 2, binding on Task 17)", () => {
  // A synthetic model stream: corridor agents (centre, yaw, footprint; no source front) queued in one file, released at green.
  const { observation } = buildAmitThroughGeometry(markings());
  const stop = observation.stop;
  const [dx, dy] = stop.direction_xy;
  const norm = Math.hypot(dx, dy);
  const u = [dx / norm, dy / norm];
  const yaw = Math.atan2(u[1], u[0]);
  const [p0, p1] = stop.line_m;
  const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const agentAt = (id, gap, moved) => {
    const s = -gap + moved;
    const centre = [mid[0] + (s - 2.25) * u[0], mid[1] + (s - 2.25) * u[1], 0];
    return { id, type: "car", valid: true, position_m: centre, yaw_rad: yaw, length_m: 4.5, width_m: 1.8, velocity_mps: [0, 0, 0] };
  };
  const intervals = [{ signal_group_id: observation.signal_group_id, tick: 0, until_tick: 20, state: "red" },
    { signal_group_id: observation.signal_group_id, tick: 20, until_tick: 80, state: "green" }];
  const calls = { trigger: 0, leaderOf: 0, queued: 0 };
  const options = startOptions({ count: 1 }, "A02-01", { model: true });
  const spied = { ...options, ...Object.fromEntries(["trigger", "leaderOf", "queued"].map(name =>
    [name, (...args) => { calls[name]++; return options[name](...args); }])) };
  const runWith = start => {
    const audit = createAmitSignalMotionAudit(observation, intervals, 100_000_000, { start });
    for (let tick = 0; tick < 80; tick++) {
      const moved = move => Math.max(0, tick - move) * 0.05;
      audit.observe({ tick, agents: [agentAt("m1", 1, moved(20)), agentAt("m2", 7, moved(26)), agentAt("m3", 13, moved(32))] });
    }
    return audit.result([]).starts;
  };
  const rows = runWith(spied);
  assert.deepEqual(rows, runWith(options));
  assert.deepEqual(rows.map(row => [row.agent_id, row.position, row.leader_id, row.status]),
    [["m1", 1, null, "paired"], ["m2", 2, "m1", "paired"], ["m3", 3, "m2", "paired"]]);
  assert.ok(calls.trigger > 0 && calls.leaderOf === 3 && calls.queued === 3, JSON.stringify(calls));
});

test("a never-admitted request is listed with spawn_s null", async () => {
  const PERMANENTLY_BLOCKED_PACKAGE = await syntheticPackage(mkdtempSync(join(tmpdir(), "g15-pkg-")));
  const r = await junctionRun(PERMANENTLY_BLOCKED_PACKAGE, synthetic);
  const a = r.admissions.find(x => x.agent_id === "blocked");
  assert.equal(a.spawn_s, null);
  assert.equal(a.admitted_mps, null);
  assert.equal(a.binding, null);
  assert.equal(a.request_s, 4 * 0.1);
  assert.equal(a.requested_mps, 6);
  assert.equal(a.field_entry_mps, 6);
  assert.equal(r.pending_at_end, 1);
  assert.deepEqual(r.admissions.find(x => x.agent_id === "stopper"),
    { agent_id: "stopper", type: "car", request_s: 0, spawn_s: 0, requested_mps: 0, admitted_mps: 0, binding: "none", field_entry_mps: 0 });
  assert.deepEqual(validateAmitRun(r), []);
  assert.equal(r.engine, "junction");
  assert.equal(r.variant, "I0");
  assert.equal(r.seed, null);
  assert.equal(r.data_role, "development");
  assert.match(r.frames_sha256, /^[0-9a-f]{64}$/);
  assert.equal(r.collisions, 0);
  assert.equal("start_releases" in r, false, "only a lognormal-position-v1 run counts start releases");
  // Byte-identical on a rerun (Global Constraints: determinism).
  assert.equal(JSON.stringify(await junctionRun(PERMANENTLY_BLOCKED_PACKAGE, synthetic)), JSON.stringify(r));
});

test("a lognormal-position-v1 run counts its start releases by base, leader_lost included (Task 17 fix round 1)", async () => {
  const manifest = await syntheticPackage(mkdtempSync(join(tmpdir(), "g15-pkg-")));
  const cells = Object.fromEntries(["car", "motorcycle"].flatMap(type => ["1", "2-4", "5+"].map(group => [`${type}:${group}`, { quantiles_s: [0.5] }])));
  // The synthetic package's start rule (jitter 0.25 m, window 30 m) at its 0.1 s step.
  const response = { mode: "lognormal-position-v1", seed: 7, distance_m: 30, cells,
    trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: 0.1, jitter_m: 0.25 } };
  const r = await junctionRun(manifest, { ...synthetic, closedLoop: { ...synthetic.closedLoop, queue_start_response: response } });
  assert.equal(Object.keys(r).at(-1), "start_releases", "the last key: earlier records keep their bytes");
  assert.deepEqual(r.start_releases, { green: 1, leader_detection: 0, leader_lost: 0 });
  assert.deepEqual(validateAmitRun(r), []);
  for (const [bad, message] of [[{ ...r, start_releases: { green: 1 } }, /start_releases/], [{ ...r, start_releases: { ...r.start_releases, leader_lost: -1 } }, /start_releases/],
    [{ ...r, start_releases: { ...r.start_releases, other: 0 } }, /start_releases/], [{ ...r, engine: "sumo" }, /start_releases/]]) {
    assert.match(validateAmitRun(bad).join("; "), message);
  }
});

test("a SUMO run record is byte-identical on a rerun (fix round 1, I-1)", { skip: !hasSumo && "SUMO 1.28.0 absent" }, async () => {
  const request = (id, tick, type, speed) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: type === "car" ? 13 : 14, entry_speed_mps: speed, entry_front_s_m: buildAmitThroughGeometry(markings()).observation.entry_front_s_m });
  const dir = mkdtempSync(join(tmpdir(), "g15-sumo-rerun-"));
  const flowing = await syntheticPackage(dir, { arrivals: [request("a", 1, "car", 8), request("b", 6, "motorcycle", 9),
    request("c", 12, "car", 7), request("d", 40, "car", 10)] });
  const options = { ...synthetic, variant: { name: "default" }, seed: 42 };
  const first = await sumoRun(flowing, options);
  assert.deepEqual(validateAmitRun(first), []);
  assert.ok(first.admissions.every(row => row.spawn_s !== null), "every request is inserted");
  // SUMO writes the wall-clock time and the run folder into the FCD header comment; the digest must not see them.
  assert.equal(JSON.stringify(await sumoRun(flowing, options)), JSON.stringify(first));
});

test("sumoRun refuses a bare variant name, unconsumed variant fields and an upstream package (Tasks 8+9 carry)", async () => {
  const dir = scratch("g15-sumo-spec-");
  const p = await syntheticPackage(dir);
  // A string named the group but ran SUMO defaults (amit-run.mjs, before Task 11): "depart-max" ran as "default".
  await assert.rejects(sumoRun(p, { ...synthetic, variant: "depart-max", seed: 42 }), /must be an object/);
  // The preregistered rule form is resolved by parity/experiment.mjs sumoVariantSpec; sumoRun takes member lists only.
  await assert.rejects(sumoRun(p, { ...synthetic, variant: { name: "S2", vtype_distribution: { rule: "setback-members-v1" } }, seed: 42 }),
    /vtype_distribution/);
  await assert.rejects(sumoRun(p, { ...synthetic, variant: { name: "S2", vtype_distribution: { car: [] } }, seed: 42 }), /vtype_distribution/);
  const upstream = await syntheticPackage(dir, { insertion: "upstream" });
  await assert.rejects(sumoRun(upstream, { ...synthetic, variant: { name: "default" }, seed: 42 }), /line12 package only/);
});

test("depart-max and default give different SUMO runs (Tasks 8+9 carry)", { skip: !hasSumo && "SUMO 1.28.0 absent" }, async () => {
  // Requested entry speeds are below the desired speeds, so departSpeed="max" inserts faster than the numeric request.
  const request = (id, tick, type, speed) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: type === "car" ? 13 : 14, entry_speed_mps: speed, entry_front_s_m: buildAmitThroughGeometry(markings()).observation.entry_front_s_m });
  const dir = scratch("g15-sumo-max-");
  const p = await syntheticPackage(dir, { arrivals: [request("a", 1, "car", 4), request("b", 30, "motorcycle", 5), request("c", 60, "car", 3)] });
  const base = await sumoRun(p, { ...synthetic, variant: { name: "default", depart_speed: "request" }, seed: 42 });
  const max = await sumoRun(p, { ...synthetic, variant: { name: "depart-max", depart_speed: "max" }, seed: 42 });
  assert.equal(base.variant, "default");
  assert.equal(max.variant, "depart-max");
  assert.notEqual(max.frames_sha256, base.frames_sha256);
  const speeds = run => run.admissions.map(row => row.admitted_mps);
  assert.ok(base.admissions.every(row => Math.abs(row.admitted_mps - row.requested_mps) < 1e-6), "default inserts at the request");
  assert.ok(speeds(max).every((speed, i) => speed > speeds(base)[i]), "max inserts faster than the request");
});

// Ruling T12-b: an entry where SUMO's (pos − 4.63) + 4.63 loses an ulp (A02-03's departPos 12.999990000778007 on a 25 m
// lane). Before the fix two cars waiting through red were inserted in the same step at the same position and collided.
test("vehicles waiting through red at an ulp-losing entry insert one per step without collisions (T12-b)", { skip: !hasSumo && "SUMO 1.28.0 absent" }, async () => {
  const at = 13.000000000778007;
  const request = (id, tick, type) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: type === "car" ? 13 : 14, entry_speed_mps: 13, entry_front_s_m: at });
  for (const [first, second] of [["car", "car"], ["car", "motorcycle"], ["motorcycle", "car"]]) {
    const p = await syntheticPackage(scratch("g15-sumo-ulp-"), { arrivals: [request("a", 2, first), request("b", 3, second)] });
    const r = await sumoRun(p, { ...synthetic, variant: { name: "default" }, seed: 42 });
    assert.equal(r.collisions, 0, `${first} then ${second}`);
    const [a, b] = ["a", "b"].map(id => r.admissions.find(row => row.agent_id === id).spawn_s);
    // A motorcycle can stop within the 12 m on red and enters at once; two cars wait for green and must not share a step.
    assert.ok(a !== null && b !== null && a !== b, `${first} then ${second}: inserted ${a}, ${b}`);
  }
});

test("a SUMO run inserts each class from its vTypeDistribution (Task 13)", { skip: !hasSumo && "SUMO 1.28.0 absent" }, async () => {
  const request = (id, tick, type, speed) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: type === "car" ? 13 : 14, entry_speed_mps: speed, entry_front_s_m: 13.000000000778007 });
  const p = await syntheticPackage(scratch("g15-sumo-dist-"), { arrivals: [request("a", 1, "car", 4), request("b", 3, "car", 4),
    request("c", 5, "motorcycle", 5), request("d", 8, "car", 4)] });
  const members = values => values.map(value => ({ attrs: { jmStoplineGap: value }, probability: 1 }));
  const variant = { name: "S2", vtype_distribution: { car: members([0.4, 4.3, 7]), motorcycle: members([0.3, 2]) } };
  const r = await sumoRun(p, { ...synthetic, variant, seed: 42 });
  assert.deepEqual(validateAmitRun(r), []);
  assert.equal(r.collisions, 0);
  assert.ok(r.admissions.every(row => row.spawn_s !== null));
  const base = await sumoRun(p, { ...synthetic, variant: { name: "default" }, seed: 42 });
  assert.notEqual(r.frames_sha256, base.frames_sha256, "the run uses the distribution members");
  assert.equal(JSON.stringify(await sumoRun(p, { ...synthetic, variant, seed: 42 })), JSON.stringify(r), "seeded member draws repeat");
});

test("model runners refuse an unlocked protocol", async () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-lock-"));
  const p = await syntheticPackage(dir);
  const tamperedCopy = join(dir, "protocol.json");
  writeFileSync(tamperedCopy, readFileSync(join(ROOT, "research/fixtures/g15/protocol.json"), "utf8").replace('"status": "locked"', '"status": "locked" '));
  await assert.rejects(junctionRun(p, { ...synthetic, protocolPath: tamperedCopy }), /not locked/);
  await assert.rejects(sumoRun(p, { ...synthetic, variant: { name: "default" }, seed: 42, protocolPath: tamperedCopy }), /not locked/);
});

test("model runners refuse a holdout package and a role mismatch before simulating", async () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-gate-"));
  const holdout = await syntheticPackage(dir, { clip: "A04-01", datasetId: "amit-A04-01", synthetic: false });
  await assert.rejects(junctionRun(holdout, { variant: "I0" }), /amit-A04-01 is holdout; develop not allowed/);
  await assert.rejects(sumoRun(holdout, { variant: { name: "default" }, seed: 42 }), /amit-A04-01 is holdout; develop not allowed/);
  // A package labelled synthetic may not reuse a ledger clip id, and a synthetic run must name its role.
  const relabelled = await syntheticPackage(mkdtempSync(join(tmpdir(), "g15-gate-")), { clip: "A02-01" });
  await assert.rejects(junctionRun(relabelled, synthetic), /synthetic package reuses ledger dataset amit-A02-01/);
  await assert.rejects(junctionRun(await syntheticPackage(mkdtempSync(join(tmpdir(), "g15-gate-"))), { ...synthetic, dataRole: undefined }),
    /synthetic package needs an explicit dataRole/);
});

test("the model collision audit counts same-lane overlaps that the default footprint audit skips (R8)", () => {
  const body = (id, x) => ({ id, type: "car", valid: true, lane_id: "approach", s_m: x, position_m: [x, 0, 0], yaw_rad: 0,
    length_m: 4.5, width_m: 1.8, velocity_mps: [0, 0, 0] });
  const agents = [body("a", 0), body("b", 2)];
  const audit = modelCollisionAudit();
  audit.step(agents);
  assert.equal(audit.result().unique_vehicle_pairs, 1);
  const blind = createCorridorFootprintAudit();
  blind.step(agents);
  assert.equal(blind.result().unique_vehicle_pairs, 0);
});

test("the package CLI refuses holdout clips before reading any clip", () => {
  const out = mkdtempSync(join(tmpdir(), "g15-pkg-"));
  const run = spawnSync(process.execPath, [CLI, "package", "--clip", "A04-01", "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /amit-A04-01 is holdout/);
  assert.deepEqual(readdirSync(out), []);
  const upstream = spawnSync(process.execPath, [CLI, "package", "--clip", "A04-01", "--insertion", "upstream", "--out", out], { encoding: "utf8" });
  assert.equal(upstream.status, 1);
  assert.match(upstream.stderr, /amit-A04-01 is holdout/);
  const unknown = spawnSync(process.execPath, [CLI, "package", "--clip", "A02-01", "--insertion", "line6", "--out", out], { encoding: "utf8" });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown insertion line6/);
  assert.deepEqual(readdirSync(out), []);
});

test("the package CLI builds the I3 upstream package with the field-probes offset (F13)", { skip: !hasAmit && "AMIT data absent" }, async () => {
  const out = scratch("g15-pkg-");
  const cli = spawnSync(process.execPath, [CLI, "package", "--clip", "A03-01", "--insertion", "upstream", "--out", out], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  const path = join(out, "A03-01-upstream", "manifest.json");
  assert.deepEqual(JSON.parse(cli.stdout).written, [path]);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const g15 = manifest.closed_loop.study.g15;
  const probes = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/field-probes.json"), "utf8"));
  assert.equal(g15.insertion, "upstream");
  assert.equal(g15.entry_offset_m, probes.visibility["A03-01"].insertion_offset_m);
  assert.equal(manifest.closed_loop.study.monitoring.upstream_offset_m, 12, "the 12 m monitoring line is unchanged");
  const arrivals = JSON.parse(readFileSync(join(out, "A03-01-upstream", "arrivals.json"), "utf8"));
  const front = manifest.closed_loop.study.monitoring.insertion_front_s_m;
  const inserted = arrivals.filter(row => row.entry_front_s_m === front).length;
  assert.deepEqual(g15.insertion_lines, { inserted, kept_12m: arrivals.length - inserted });
  assert.ok(inserted > 0 && inserted < arrivals.length);
  assert.equal(Object.keys(g15.field_entry_mps).length, arrivals.length);
});

test("Junction and SUMO runs share the field request clock", { skip: (!hasAmit || !hasSumo) && "AMIT data or SUMO 1.28.0 absent" }, async t => {
  const out = mkdtempSync(join(tmpdir(), "g15-pkg-"));
  const cli = spawnSync(process.execPath, [CLI, "package", "--clip", "A02-01", "--out", out], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  const A02_01_PACKAGE = join(out, "A02-01-line12", "manifest.json");
  assert.deepEqual(JSON.parse(cli.stdout).written, [A02_01_PACKAGE]);
  const opts = { variant: "I0", closedLoop: { following: "leader-braking-v1" } };
  const j = await junctionRun(A02_01_PACKAGE, opts), s = await sumoRun(A02_01_PACKAGE, { ...opts, variant: { name: "default" }, seed: 42 });
  assert.deepEqual(j.admissions.map(a => [a.agent_id, a.request_s]), s.admissions.map(a => [a.agent_id, a.request_s]));
  assert.deepEqual(validateAmitRun(j), []);
  assert.deepEqual(validateAmitRun(s), []);
  assert.equal(j.data_role, "development");
  assert.equal(s.data_role, "development");
  assert.deepEqual(j.channels, { count: 2 });
  // An on-time spawn has spawn_s === request_s in both engines (Review Focus 5: field seconds for both clocks).
  for (const run of [j, s]) assert.ok(run.admissions.some(a => a.spawn_s === a.request_s));
  // F8: every model crossing has a channel; the single-lane A02 model puts all of them in one channel.
  for (const run of [j, s]) {
    const channels = new Set(run.cycles.flatMap(cycle => cycle.crossings.map(row => row.channel)));
    assert.equal(channels.size, 1, `${run.engine} crossings split across channels ${[...channels]}`);
  }
  // Task 15: model starts are channelled by the same snapped line fraction as model crossings, so the single-lane A02
  // model queues in one channel, and every position is the depth of its leader chain in that channel.
  for (const run of [j, s]) {
    const startChannels = new Set(run.cycles.flatMap(cycle => cycle.starts.map(row => row.channel)));
    assert.ok(startChannels.size <= 1, `${run.engine} starts split across channels ${[...startChannels]}`);
    assert.ok(run.cycles.some(cycle => cycle.starts.some(row => row.position > 1)), `${run.engine} has no follower start`);
    for (const cycle of run.cycles) {
      const byId = new Map(cycle.starts.map(row => [row.agent_id, row]));
      for (const row of cycle.starts) {
        if (row.leader_start) assert.equal(row.position, byId.get(row.leader_id).position + 1);
        else assert.equal(row.position === 1, row.leader_id === null);
      }
    }
  }
  // Task 11 readiness: the model records key cycles, windows and trips like the field run of the same clip.
  await assertVerified(loadLedger(), "amit-A02-01", "develop");
  const clip = await prepareAmitSignalClip(`${AMIT}/A02/A02-01`, { release: "4.3", movement: { approach: "A", exit: "C" },
    start: startOptions({ count: 2 }, "A02-01") });
  const field = fieldRun(clip, { dataRole: "development", channels: { count: 2 } });
  for (const run of [j, s]) {
    assert.deepEqual(run.cycles.map(c => c.green_start_ns), field.cycles.map(c => c.green_start_ns));
    assert.deepEqual(run.exit_windows.map(w => w.start_s), field.exit_windows.map(w => w.start_s));
    assert.deepEqual(run.partial_window?.start_s, field.partial_window?.start_s);
    // Model trips are field trips; a field trip without a model trip is a request the model never admitted.
    const modelTrips = new Set(run.trips.map(trip => trip.agent_id));
    const fieldTrips = new Set(field.trips.map(trip => trip.agent_id));
    assert.ok([...modelTrips].every(trip => fieldTrips.has(trip)));
    const neverAdmitted = new Set(run.admissions.filter(a => a.spawn_s === null).map(a => a.agent_id));
    assert.deepEqual([...fieldTrips].filter(trip => !modelTrips.has(trip)), [...fieldTrips].filter(trip => neverAdmitted.has(trip)));
    assert.equal(modelTrips.size + run.pending_at_end, fieldTrips.size);
    for (const [name, metric] of Object.entries(METRICS)) {
      const keys = metric.block ? blocks(field, metric.block) : [];
      const value = metric.error([run], field, keys);
      assert.ok(value === null || Number.isFinite(value), `${run.engine} ${name} = ${value}`);
      t.diagnostic(`dev-only ${run.engine} ${name} ${value}`);
    }
  }
});
