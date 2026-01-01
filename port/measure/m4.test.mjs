// AV port P2 Task 8: M4 long-run harness. The dry runs (--route-chunks) run in this host's process tree without the R16 gate
// and are marked dry_run, so judge() never uses them (port/measure/judge.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { validateResult } from "../../studio/lab/result.mjs";
import { T2_EXPERIMENT, judge } from "./judge.mjs";
import { buildM4Scenario, frameAccounting, routeOrder, stateBounds, windowCapacity } from "./m4-long-run.mjs";
import { t2Fields } from "./t2-run.mjs";

const M4 = new URL("./m4-long-run.mjs", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function dryRun(name, args, { planner = "B-RULE" } = {}) {
  const out = join(dir, `${name}.json`);
  const run = spawnSync(process.execPath, [M4, "--route-chunks", "3", "--planner", planner, "--seed", "1", "--out", out,
    "--run-dir", join(dir, name), ...args], { encoding: "utf8", env: { ...process.env } });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(readFileSync(out, "utf8"));
}

const metric = (record, name) => record.metrics.find(row => row.name === name)?.value;

test("a 3-chunk dry run writes a valid record", () => {
  const record = dryRun("hash", ["--mode", "hash"]);
  assert.deepEqual(validateResult(record), []);
  assert.equal(record.status, "done");
  assert.equal(record.experiment_id, "av-port-p2/m4-long-run");
  assert.equal(record.measurement.dry_run, true);
  assert.equal(record.parameters.route_chunks, 3);
  assert.equal(record.parameters.planner, "B-RULE");
  const m = record.measurement.m4;
  assert.equal(m.end_reason, "goal_reached");
  for (const key of ["frames_sha256", "actions_sha256", "scenario_sha256"]) assert.match(m[key], /^[0-9a-f]{64}$/, key);
  assert.equal(m.conservation_violations, 0);
  assert.equal(m.ego_window_overrun, 0);
  assert.deepEqual(Object.keys(m.seam_hold).sort(), ["count", "max_ticks", "total_ticks"]);
  assert.ok(Number.isSafeInteger(m.window_shift_deferred_count) && Number.isSafeInteger(m.max_deferred_ticks));
  assert.ok(Number.isSafeInteger(m.unloaded) && m.loaded_chunks_max >= 1 && Number.isSafeInteger(m.observation_incomplete_ticks));
  assert.deepEqual(m.unloaded_ever_ahead, []);
  assert.ok(m.sim_s > 0 && m.distance_km > 1);
  // The actions file is the hashed lines, so its own sha256 is actions_sha256.
  const actions = readFileSync(m.actions_file);
  assert.equal(createHash("sha256").update(actions).digest("hex"), m.actions_sha256);
  // Pending sign-off rows (plan R9, R11, P2-T5c).
  assert.deepEqual(record.measurement.depends_on, ["C-151", "C-152", "C-153", "C-154"]);
});

test("a replay of the dry-run actions in its own process reproduces both hashes", () => {
  const source = join(dir, "hash.json");
  const record = dryRun("replay", ["--mode", "replay", "--of", source]);
  assert.deepEqual(validateResult(record), []);
  const original = JSON.parse(readFileSync(source, "utf8")).measurement.m4;
  assert.equal(record.measurement.m4.frames_sha256, original.frames_sha256);
  assert.equal(record.measurement.m4.actions_sha256, original.actions_sha256);
  assert.deepEqual(record.measurement.m4.matches, { frames: true, actions: true, scenario: true });
});

// AV P2 Task 9: the hybrid serves speed caps, so B-CAP drives M4 too (plan Task 9 Step 5).
test("--planner B-CAP: every step after reset carries the cap, and the replay reproduces it", () => {
  const record = dryRun("cap-hash", ["--mode", "hash"], { planner: "B-CAP" });
  assert.deepEqual(validateResult(record), []);
  assert.equal(record.parameters.planner, "B-CAP");
  const m = record.measurement.m4;
  assert.equal(m.end_reason, "goal_reached");
  const rows = readFileSync(m.actions_file, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const capped = rows.filter(row => row.proposals.length);
  assert.ok(capped.length > 100);
  assert.ok(capped.every(row => row.proposals.length === 1 && row.proposals[0].agent_id === "ego" &&
    row.proposals[0].max_speed_mps === 0.8 * 13));
  // Reset steps carry no proposal; every step after reset does.
  assert.equal(capped[0].tick, rows.length - capped.length + 1);
  assert.notEqual(m.frames_sha256, JSON.parse(readFileSync(join(dir, "hash.json"), "utf8")).measurement.m4.frames_sha256);
  const replay = dryRun("cap-replay", ["--mode", "replay", "--of", join(dir, "cap-hash.json")], { planner: "B-CAP" });
  assert.deepEqual(replay.measurement.m4.matches, { frames: true, actions: true, scenario: true });
  const bad = spawnSync(process.execPath, [M4, "--route-chunks", "3", "--planner", "B-CV", "--mode", "hash", "--out",
    join(dir, "bad.json")], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--planner must be one of B-RULE, B-CAP/);
});

test("timing and rss dry runs write valid records with their metrics", () => {
  const timing = dryRun("timing", ["--mode", "timing", "--repeats", "2"]);
  assert.deepEqual(validateResult(timing), []);
  assert.equal(timing.measurement.repeats.length, 2);
  for (const name of ["rtf", "step_ms_p50", "step_ms_p95", "wall_s", "sim_s", "distance_km"]) {
    assert.ok(Number.isFinite(metric(timing, name)), name);
  }
  assert.ok(timing.measurement.repeats.every(row => row.rtf > 0 && row.end_reason === "goal_reached"));
  const rss = dryRun("rss", ["--mode", "rss"]);
  assert.deepEqual(validateResult(rss), []);
  const series = rss.measurement.m4.rss_series;
  assert.ok(series.length >= 1);
  assert.deepEqual(series.map(row => row.km), series.map((_, at) => at + 1));
  for (const row of series) {
    assert.ok(row.rss_mib > 0 && row.heap_used_mib > 0);
    assert.deepEqual(Object.keys(row.sizes).sort(), ["by_id", "chunks", "loaded_chunks", "pending_demand", "section_info", "sections"]);
    assert.equal(row.bounds.chunks, 12);
    assert.equal(row.bounds.pending_demand, 24);
    assert.ok(row.bounds.by_id > row.sizes.by_id);
  }
});

test("the T5 bounds come from the trial: 2 + 4 + 2 + 4 chunks, two waves, and meso storage + window capacity + 24", () => {
  const ego = { upstreamChunks: 2, behindChunks: 1, aheadChunks: 2, mesoAheadChunks: 2, extendBatch: 4 };
  // ⌊lane / (shortest profile length + its standstill gap)⌋ per window lane.
  assert.equal(windowCapacity({ laneLengths: [400, 401.5], spacings: [{ length_m: 4.5, gap_m: 2 }, { length_m: 2, gap_m: 1 }] }),
    Math.floor(400 / 3) + Math.floor(401.5 / 3));
  const bounds = stateBounds({ ego, mesoStorage: [50, 50, 48], windowCapacity: 500 });
  assert.deepEqual(bounds, { chunks: 12, sections: 12, section_info: 12, loaded_chunks: 12, pending_demand: 24, by_id: 148 + 500 + 24 });
});

test("scenario options: --unload off, and the C-154-off contrast at seed 47, entry tick 800", () => {
  const nominal = buildM4Scenario({ km: 10, seed: 1 });
  assert.equal(nominal.scenarioId, "long-corridor/10km");
  assert.equal(nominal.build.trialOptions.ego.routeChunks, 25);
  const off = buildM4Scenario({ km: 100, seed: 1, unload: false });
  assert.equal(off.build.trialOptions.ego.unload, false);
  assert.notEqual(off.build.scenarioSha256, buildM4Scenario({ km: 100, seed: 1 }).build.scenarioSha256);
  const contrast = buildM4Scenario({ km: 10, seed: 1, trialSeed: 47, entryTick: 800, c154: false });
  assert.equal(contrast.build.trialOptions.seed, 47);
  assert.equal(contrast.build.ego.entryTick, 800);
  assert.equal(contrast.build.trialOptions.ego.inletHold, false);
  assert.throws(() => buildM4Scenario({ km: 50, seed: 1 }), /--km/);
});

test("routeOrder ranks micro rows along the main lanes: chunk first, then s", () => {
  const order = routeOrder(new Map([["a", 0], ["b", 1]]));
  assert.ok(order({ lane_id: "b", s_m: 1 }) > order({ lane_id: "a", s_m: 300 }));
  assert.ok(order({ lane_id: "a", s_m: 5 }) > order({ lane_id: "a", s_m: 4 }));
  assert.throws(() => order({ lane_id: "z", s_m: 0 }), /off the main lanes/);
});

test("t2-run record fields: null bias and WAPE stay out of the metrics, and judge reads the stored t2 block", () => {
  const arm = ego => ({ ego_spawn_tick: 900, ego_goal_tick: 900 + ego * 10, ego_travel_s: ego, detectors: {}, all_trip_mean_travel_s: null });
  const result = { hybrid: arm(700), full_micro: arm(690),
    t2: { ego_error: 10 / 690, flow_wape: { 5: 0.04, 10: null }, all_trip_bias: null, pass_a: true, pass_b: false,
      fallback_entry: false, detector_span_complete: true } };
  const fields = t2Fields({ seed: 1, closure: true, trialOptions: { seed: 9 }, result });
  assert.deepEqual(fields.metrics.map(row => row.name), ["ego_error", "hybrid_ego_travel_s", "full_micro_ego_travel_s", "max_flow_wape"]);
  assert.equal(fields.metrics.find(row => row.name === "max_flow_wape").value, 0.04);
  assert.equal(fields.measurement.t2.all_trip_bias, null);
  const records = [1, 2, 3, 4, 5].flatMap(seed => [false, true].map(closure => {
    const { parameters, measurement } = t2Fields({ seed, closure, trialOptions: {}, result });
    return { experiment_id: T2_EXPERIMENT, status: "done", parameters, measurement };
  }));
  const verdict = judge(records).find(row => row.id === "T2");
  assert.equal(verdict.verdict, "fail");
  assert.ok(verdict.values.runs.every(run => run.pass_a && !run.pass_b && run.null_wapes === 1));
});

// Review I2 (Task 8 fix round 1): the Step 4a gate instruments (user decision C-151/C-153: no unloaded trip ever ahead of the
// ego; ruling P2-T5c: an open deferral counts to termination), on synthetic frames. `order` here is the row's `pos`.
const EGO = "ego";
function frame(tick, positions, events = [], { requested = 0, unloaded = 0, loaded = 10, complete = true } = {}) {
  const exploration = { completed: 0, upstream: { pending: 0, in_sections: 0 }, downstream: { pending: 0, in_sections: 0 },
    micro_active: requested - unloaded, micro_pending: 0, in_transfer: 0, unloaded, requested, loaded_chunks: loaded,
    ego: { spawned: EGO in positions, observation_complete: complete } };
  const agents = Object.entries(positions).map(([id, pos]) => ({ id, pos }));
  return { observation: { tick, agents, exploration }, events: events.map(event => ({ tick, ...event })) };
}
const accounting = () => frameAccounting({ egoId: EGO, order: row => row.pos });

test("Step 4a gate: a trip once ahead of the ego and later unloaded is flagged; a trip only ever behind is not", () => {
  const book = accounting();
  book.startEpisode();
  book.onFrame(frame(1, { [EGO]: 100, ahead: 150, behind: 50 }, [], { requested: 3 }));
  // `ahead` falls behind the ego before it is unloaded: being ahead once is enough.
  book.onFrame(frame(2, { [EGO]: 200, ahead: 160, behind: 60 }, [], { requested: 3 }));
  book.onFrame(frame(3, { [EGO]: 300 }, [{ type: "network_unload", removed_agent_ids: ["behind", "ahead"] }],
    { requested: 3, unloaded: 2 }));
  const out = book.finish();
  assert.deepEqual(out.unloaded_ever_ahead, ["ahead"]);
  assert.equal(out.ever_ahead_count, 1);
  assert.equal(out.identity_violations, 0);
  // A trip level with the ego is not ahead.
  const level = accounting();
  level.onFrame(frame(1, { [EGO]: 100, side: 100 }, [{ type: "network_unload", removed_agent_ids: ["side"] }], { requested: 2, unloaded: 1 }));
  assert.deepEqual(level.finish().unloaded_ever_ahead, []);
});

test("Step 4a gate: a deferral still open at termination counts to the last tick, per index and continuous", () => {
  const closed = accounting();
  closed.onFrame(frame(10, { [EGO]: 1 }, [{ type: "window_shift_deferred" }]));
  closed.onFrame(frame(13, { [EGO]: 1 }, [{ type: "window_shift", deferred_ticks: 3 }]));
  const done = closed.finish();
  assert.deepEqual([done.window_shift_deferred_count, done.max_deferred_ticks, done.open_deferral_ticks_at_end,
    done.max_continuous_deferred_ticks], [1, 3, 0, 3]);
  const open = accounting();
  open.onFrame(frame(10, { [EGO]: 1 }, [{ type: "window_shift_deferred" }]));
  open.onFrame(frame(12, { [EGO]: 1 }, [{ type: "window_shift", deferred_ticks: 2 }]));
  // A new request is deferred at tick 20 and never resolves before the run ends at tick 29.
  open.onFrame(frame(20, { [EGO]: 1 }, [{ type: "window_shift_deferred" }]));
  open.onFrame(frame(25, { [EGO]: 1 }, [{ type: "window_shift_deferred" }]));
  open.onFrame(frame(29, { [EGO]: 1 }));
  const end = open.finish();
  assert.equal(end.window_shift_deferred_count, 3);
  assert.equal(end.open_deferral_ticks_at_end, 5, "ticks 25..29 of the last deferred request");
  assert.equal(end.max_deferred_ticks, 5);
  assert.equal(end.max_continuous_deferred_ticks, 10, "ticks 20..29, across the re-request at 25");
});

test("frame accounting counts identity violations, the loaded-chunk peak and incomplete observations after reset only", () => {
  const book = accounting();
  book.onFrame(frame(1, { [EGO]: 1 }, [], { loaded: 12, complete: false }));
  book.startEpisode();
  book.onFrame(frame(2, { [EGO]: 1 }, [], { loaded: 9, complete: false }));
  const bad = frame(3, { [EGO]: 1 }, [], { requested: 4 });
  bad.observation.exploration.micro_active = 3;
  book.onFrame(bad);
  const out = book.finish();
  assert.equal(out.loaded_chunks_max, 12);
  assert.equal(out.observation_incomplete_ticks, 1);
  assert.equal(out.identity_violations, 1);
  assert.equal(out.last_tick, 3);
  assert.equal(out.last, bad.observation.exploration);
});
