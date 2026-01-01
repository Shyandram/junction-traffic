import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { METRICS } from "./amit-metrics.mjs";
import { CHANNELS_PATH } from "./amit-source.mjs";
import { LEDGER_PATH, ROOT } from "./ledger.mjs";
import { PROBES_PATH } from "./probes.mjs";
import { computeAmitDeltas } from "./delta.mjs";
import { lockedFieldRuns } from "./experiment.mjs";
import { DELTA_CLIPS, LOCK_PATH, PROTOCOL_PATH, SPEC_PATH, loadLockedProtocol, protocolSha256, requireDelta } from "./protocol.mjs";

/** sha256(canonicalJson(protocol.deltas)) printed by `node parity/cli.mjs delta` at the lock (Task 7 Step 4). */
const PINNED_DELTAS_SHA256 = "31b9933367e8612e13e45833a589b0e3c50d45f4e28de3a40a08fe6befc4163d";
/** sha256 of protocol.json's bytes at the lock: catches a protocol and lock regenerated together. */
const PINNED_PROTOCOL_SHA256 = "7b4eb1db4ffadfa91df9719256eaf4086d23d9a31d6751f8fec3f736b2dbd433";

const sha256 = text => createHash("sha256").update(text).digest("hex");
const FIELD_DIR = join(ROOT, ".junction-env/results/g15/field");
const ANKENG_DAYS = ["research/fixtures/ankeng-vd", "research/fixtures/ankeng-vd-calibration", "research/fixtures/ankeng-vd-holdout",
  "research/fixtures/ankeng-vd-holdout-20250331", "research/fixtures/ankeng-vd-holdout-20250407", "research/fixtures/ankeng-vd-holdout-20250414",
  "research/fixtures/ankeng-vd-holdout-20250421", ".junction-env/data/ankeng-20250428"];
const hasInputs = existsSync(join(FIELD_DIR, "A03-01.json")) && existsSync(join(ROOT, ".junction-env/data/ankeng-20250428/study.json"));
/** The 5a39239 rule: with .junction-env present the data-dependent checks must run (absent inputs fail them); a checkout
 * without it (a fresh clone, a worktree without the symlink) skips them with this reason. */
const hasEnv = existsSync(join(ROOT, ".junction-env"));
const NO_ENV = "no .junction-env in this checkout: the G15 field runs and Ankeng 2025-04-28 live there";

test("the protocol lock verifies and pending δ throw", () => {
  const p = loadLockedProtocol(); assert.throws(() => requireDelta(p, "seattle", "flow"), /pending/);
  assert.ok(requireDelta(p, "amit", "lead_mae_s") > 0);
});

test("locked δ table is pinned", () => { assert.equal(sha256(canonicalJson(loadLockedProtocol().deltas)), PINNED_DELTAS_SHA256); });

test("the protocol bytes are pinned", () => { loadLockedProtocol(); assert.equal(protocolSha256(), PINNED_PROTOCOL_SHA256); });

test("every primary metric has a locked, finite δ and no secondary metric has one", () => {
  const p = loadLockedProtocol();
  for (const [name, metric] of Object.entries(METRICS)) {
    if (metric.primary) assert.ok(Number.isFinite(requireDelta(p, "amit", name)), name);
    else assert.throws(() => requireDelta(p, "amit", name), /unknown/, name);
  }
  for (const name of ["flow_wape", "speed_mae_kph"]) assert.ok(requireDelta(p, "ankeng", name) > 0);
  for (const suite of ["seattle", "yingcai", "open_loop_spacing"]) assert.throws(() => requireDelta(p, suite, "x"), /pending/);
});

test("requireDelta throws on insufficient and unknown rows", () => {
  const p = { deltas: { amit: { a: { status: "insufficient_data", value: null }, b: { status: "locked", value: 0.2 } } } };
  assert.throws(() => requireDelta(p, "amit", "a"), /δ for amit\.a is insufficient_data/);
  assert.equal(requireDelta(p, "amit", "b"), 0.2);
  assert.throws(() => requireDelta(p, "amit", "c"), /unknown/);
  assert.throws(() => requireDelta(p, "nowhere", "c"), /unknown/);
});

function tamperedCopies() {
  const dir = mkdtempSync(join(tmpdir(), "g15-protocol-"));
  const paths = { protocolPath: join(dir, "protocol.json"), lockPath: join(dir, "protocol.lock.json"), ledgerPath: join(dir, "data-ledger.json"),
    probesPath: join(dir, "field-probes.json"), channelsPath: join(dir, "channels.json") };
  copyFileSync(PROTOCOL_PATH, paths.protocolPath);
  copyFileSync(LOCK_PATH, paths.lockPath);
  copyFileSync(LEDGER_PATH, paths.ledgerPath);
  copyFileSync(PROBES_PATH, paths.probesPath);
  copyFileSync(CHANNELS_PATH, paths.channelsPath);
  return paths;
}

test("a changed protocol, ledger or probe file breaks the lock", () => {
  const paths = tamperedCopies();
  assert.doesNotThrow(() => loadLockedProtocol(paths));
  const edit = (path, change) => { const before = readFileSync(path, "utf8"); writeFileSync(path, change(before)); return () => writeFileSync(path, before); };
  let restore = edit(paths.protocolPath, text => text.replace('"status": "locked"', '"status": "locked" '));
  assert.throws(() => loadLockedProtocol(paths), /G15 protocol is not locked: protocol\.json differs/);
  restore();
  restore = edit(paths.ledgerPath, text => `${text}\n`);
  assert.throws(() => loadLockedProtocol(paths), /G15 protocol is not locked: data_ledger_sha256 differs/);
  restore();
  restore = edit(paths.probesPath, text => `${text} `);
  assert.throws(() => loadLockedProtocol(paths), /G15 protocol is not locked: field-probes\.json differs/);
  restore();
  restore = edit(paths.channelsPath, text => `${text} `);
  assert.throws(() => loadLockedProtocol(paths), /G15 protocol is not locked: channels\.json differs/);
  restore();
  assert.throws(() => loadLockedProtocol({ ...paths, lockPath: join(paths.lockPath, "missing") }), /G15 protocol is not locked/);
  assert.equal(protocolSha256(paths.protocolPath), protocolSha256());
});

test("the preregistration encodes E1–E3, the rulings and Q6", () => {
  const p = loadLockedProtocol();
  assert.deepEqual(p.seeds.stochastic, [42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
  assert.equal(p.seeds.bootstrap, 42); assert.equal(p.seeds.draws, 10000); assert.deepEqual(p.seeds.restarts, [1, 2, 3]);
  assert.equal(p.delta_rule.id, "field-bootstrap-v1");
  assert.match(p.delta_rule.basis, /^決定紀錄 Q1; R3/);
  assert.match(p.delta_rule.basis, /half-width analogue/);
  assert.deepEqual(p.delta_rule.computed_on.slice(0, 6), ["amit-A02-01", "amit-A02-02", "amit-A02-03", "amit-A03-01", "amit-A03-02", "amit-A03-03"]);
  assert.ok(p.delta_rule.computed_on.includes("ankeng-2025-04-14") && !p.delta_rule.computed_on.some(id => /2025-05-/.test(id)));
  assert.match(p.primary_rule, /決定紀錄 Q6/);
  assert.equal(p.metrics.amit.headway_w1_per_channel_s.primary, false);
  assert.match(p.metrics.amit.green_to_move_w1_s.definition, /first-vehicle-only fallback/);
  // Ruling 201 (fix round 1 of Tasks 8+9): entry speed error is against the field entry speed, not the request.
  assert.match(p.metrics.amit.entry_speed_mae_mps.definition, /\|admitted − field\|.*field_entry_mps/);
  assert.equal(p.experiment_defaults.release, "4.3"); assert.equal(p.experiment_defaults.movement, "A:C");
  assert.deepEqual(p.experiment_defaults.desired_mps, { car: 13, motorcycle: 14 });
  assert.equal(p.experiment_defaults.following, "leader-braking-v1");
  assert.deepEqual(Object.fromEntries(Object.entries(p.g4_thresholds).filter(([k]) => k !== "note").map(([k, v]) => [k, v.value])),
    { exit_flow_wape: 0.15, lead_mae_s: 0.5, headway_median_abs_diff_s: 0.3, ankeng_speed_mae_kph: 5 });
  assert.deepEqual(p.closed_loop_objective.terms.map(t => [t.name, t.scale, t.weight]),
    [["flow", 0.15, 0.2], ["lead", 0.5, 0.2], ["headway_median", 0.3, 0.2], ["headway_w1", 0.3, 0.2], ["travel_time", 1, 0.2]]);
  const groups = id => p.experiments[id].groups.map(g => `${g.engine}:${g.name}`);
  assert.deepEqual(groups("E1"), ["junction:I0", "junction:I0-B0", "junction:I1", "junction:I2", "junction:I3", "junction:I4", "sumo:default", "sumo:depart-max"]);
  assert.deepEqual(groups("E2"), ["junction:S0", "junction:S1", "junction:S2", "junction:S3", "sumo:stopgap0", "sumo:default", "sumo:S2"]);
  assert.deepEqual(groups("E3"), ["junction:R0", "junction:R1", "junction:R2", "sumo:default", "sumo:R2"]);
  for (const [id, target, reference, candidates, fallback] of [["E1", "headway_w1_s", "I0", ["I1", "I2", "I3"], "I0"],
    ["E2", "stop_distance_w1_m", "S0", ["S1", "S2", "S3"], "S0"], ["E3", "green_to_move_w1_s", "R0", ["R2"], "R0"]]) {
    const e = p.experiments[id];
    assert.equal(e.target, target); assert.equal(e.reference, reference); assert.equal(e.groups[0].name, reference);
    assert.deepEqual(e.branch.candidates, candidates); assert.equal(e.branch.fallback, fallback);
    assert.deepEqual(e.development_clips, ["A02-01", "A02-02", "A02-03"]); assert.deepEqual(e.direction_check_clips, ["A03-01", "A03-02", "A03-03"]);
    for (const g of e.groups) if (g.retainable) assert.ok(candidates.includes(g.name) && g.engine === "junction", `${id} ${g.name}`);
  }
  const e1 = Object.fromEntries(p.experiments.E1.groups.map(g => [`${g.engine}:${g.name}`, g]));
  assert.equal(e1["junction:I3"].insertion, "upstream"); assert.equal(e1["junction:I3"].closed_loop.admission, undefined);
  assert.equal(e1["junction:I4"].retainable, false); assert.equal(e1["junction:I0-B0"].retainable, false);
  assert.equal(e1["sumo:depart-max"].depart_speed, "max");
  assert.match(p.experiments.E2.inherits.sumo, /numeric request departSpeed/);
  assert.match(p.experiments.E3.inherits.sumo, /S0 → stopgap0, S1 → default, S2 → S2, S3 → S2/);
  assert.match(p.experiments.E2.groups.find(g => g.name === "S3").condition, /offset_supported === true/);
  assert.deepEqual(p.packages.key, ["clip", "insertion"]);
  assert.deepEqual(p.experiment_group_key, ["engine", "name"]);
  assert.deepEqual(Object.keys(p.experiments), ["E1", "E2", "E3"]);
  const s2 = p.experiments.E2.groups.find(g => g.engine === "junction" && g.name === "S2").closed_loop.signal_stop_setback_m;
  assert.deepEqual(s2, { model: "empirical-quantile-v1", seed: "$run_seed", by_type_m: { $from: "research/fixtures/g15/setback-fit.json", pointer: "/by_type_m" } });
  assert.equal(p.inputs.field_probes_sha256, protocolSha256(PROBES_PATH));
  // Q7: exit flow resamples cycle-aligned super-blocks; the other primaries their own blocks.
  assert.deepEqual(Object.fromEntries(Object.entries(p.metrics.amit).filter(([, m]) => m.primary).map(([k, m]) => [k, m.resample])), {
    headway_w1_s: "block", sub_half_second_share: "block", lead_mae_s: "block", exit_flow_wape_car: "cycle_super_block",
    exit_flow_wape_motorcycle: "cycle_super_block", travel_time_mae_s: "block" });
  assert.deepEqual(p.deltas.amit.exit_flow_wape_car.units_by_clip, { "A02-01": 3, "A02-02": 3, "A02-03": 3, "A03-01": 6, "A03-02": 5, "A03-03": 6 });
  // Every experiment names the contrast resampling unit of every primary metric and of its target; each equals the
  // metric's δ unit, and exit flow resamples δ ④'s cycle-aligned super-blocks (fix round 2 ruling).
  for (const [id, e] of Object.entries(p.experiments)) {
    const units = e.contrast_resampling.units;
    assert.equal(e.contrast_resampling.strata, "clip");
    for (const [name, metric] of Object.entries(p.metrics.amit).filter(([, m]) => m.primary)) {
      assert.ok(units[name], `${id} names no contrast unit for ${name}`);
      assert.equal(units[name].unit, metric.resample === "block" ? metric.block : metric.resample, `${id} ${name}`);
      assert.equal(units[name].unit, p.deltas.amit[name].resample === "block" ? metric.block : p.deltas.amit[name].resample, `${id} ${name} vs δ`);
    }
    assert.ok(units[e.target], `${id} names no contrast unit for its target`);
    for (const name of ["exit_flow_wape_car", "exit_flow_wape_motorcycle"]) {
      assert.equal(units[name].unit, "cycle_super_block");
      assert.equal(units[name].unit, p.deltas.amit[name].resample);
      assert.equal(units[name].metric_unit, "window");
    }
  }
  // The §8.2 rule and the P10 insufficiency rule are preregistered; the spec they were copied from is hashed.
  assert.match(p.g15_rule.metric_passes, /θ̂ ≤ 0 and U ≤ δ_m/);
  assert.equal(p.g15_rule.spec, SPEC_PATH);
  assert.match(p.g15_rule.spec_sha256, /^[0-9a-f]{64}$/);
  assert.match(p.g15_rule.insufficient.per_metric, /at least 2 usable resample units/);
  assert.match(p.g15_rule.insufficient.null_draws, /5% null draws/);
});

test("the locked δ recompute from the gated inputs (canonical equality, pre-flight F7)", t => {
  // Task 15 regenerates the field runs (their file hashes change); the δ table itself must not. Wherever .junction-env
  // exists this check must run, not skip (Tasks 6+7 carry): absent inputs fail it, and the field runs must be the
  // regenerated ones with start rows. Without .junction-env it skips (final review I4, the 5a39239 rule).
  if (!hasEnv) return t.skip(NO_ENV);
  assert.ok(hasInputs, "the G15 field runs and Ankeng 2025-04-28 must be present for the F7 recompute (.junction-env exists)");
  const runs = lockedFieldRuns(loadLockedProtocol(), DELTA_CLIPS);
  assert.ok(runs.every(run => run.cycles.every(cycle => Array.isArray(cycle.starts))), "field runs predate Task 15 (no start rows)");
  assert.equal(canonicalJson(computeAmitDeltas(runs)), canonicalJson(loadLockedProtocol().deltas.amit));
  const dir = mkdtempSync(join(tmpdir(), "g15-delta-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "protocol.json");
  const run = spawnSync(process.execPath, [join(ROOT, "parity/cli.mjs"), "delta", "--field", ".junction-env/results/g15/field",
    "--ankeng", ANKENG_DAYS.join(","), "--out", out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(canonicalJson(JSON.parse(readFileSync(out, "utf8")).deltas), canonicalJson(loadLockedProtocol().deltas));
});

test("delta CLI refuses an Ankeng directory no ledger row lists, before reading any input", () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-unlisted-"));
  const out = join(dir, "protocol.json");
  const run = spawnSync(process.execPath, [join(ROOT, "parity/cli.mjs"), "delta", "--field", join(dir, "no-field-runs"),
    "--ankeng", dir, "--out", out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no ledger row lists/);
  assert.equal(existsSync(out), false);
});
