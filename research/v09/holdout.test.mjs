// v0.9 Task 23: the holdout gate helpers (research/v09/holdout*.mjs, core-world.mjs). Synthetic inputs only: no test reads a holdout file (the gate tests use ledger
// objects and temporary files; the positive gate path runs on a synthetic ledger under a temporary root).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { loadLockedProtocolV2 } from "../../parity/protocol-v2.mjs";
import { corridorVehicleFootprint } from "../corridor-world.mjs";
import { seattleScene } from "../engine-field-seattle-trial.mjs";
import { replacementLoad, replacementPaths, summariseDay, weekdayOf } from "./holdout-ankeng.mjs";
import { frozenVtype, movementWape } from "./holdout-external.mjs";
import { AMIT_SEEDS, ENGINES, SUMO_DEFAULT_VARIANT, amitSitePlan, gateAmitClip, holdoutOverride, labelCounts, needsProbes, planOf, scorableGate, sumoDefaultVariant } from "./holdout.mjs";
import { createCoreWorld, createLineReader } from "./core-world.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { loadFrozen } from "./frozen-params.mjs";
import { REPLACEMENT_HOLDOUT_DAYS } from "./sumo-ankeng.mjs";
import { readFileSync } from "node:fs";

const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));

test("T23 plan: the labelled and report-only clips are read from the locked protocol v2", () => {
  const plan = planOf(loadLockedProtocolV2());
  assert.deepEqual(plan.labelled, ["A06-01", "A06-02", "A06-03", "A06-04"]);
  assert.deepEqual(plan.reportOnly, ["A04-01", "A04-02", "A04-03", "A05-01", "A05-02", "A05-03", "A05-04"]);
  assert.deepEqual(plan.suites.A04, ["A04-01", "A04-02", "A04-03"]);
  assert.deepEqual(plan.suites.A05, ["A05-01", "A05-02", "A05-03", "A05-04"]);
  assert.deepEqual(AMIT_SEEDS, [42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
  assert.deepEqual(ENGINES, ["junction", "sumo", "sumo-default"]);
  assert.equal(needsProbes("A06-02"), true);
  assert.equal(needsProbes("A04-01"), false);
  assert.equal(needsProbes("A02-01"), false);
});

test("T23 gate: the ledger refuses the wrong purpose before any file is touched", async () => {
  const ledger = loadLedgerV2();
  const root = join(tmpdir(), "t23-no-such-root"); // never read: every call below must throw before the rehash
  await assert.rejects(gateAmitClip(ledger, "A06-01", "develop", { root }), /holdout; develop not allowed/);
  await assert.rejects(gateAmitClip(ledger, "A06-01", "fit", { root }), /holdout; fit not allowed/);
  await assert.rejects(gateAmitClip(ledger, "A02-01", "score_holdout", { root }), /development; score_holdout not allowed/);
  await assert.rejects(gateAmitClip(ledger, "A03-01", "score_holdout", { root }), /calibration; score_holdout not allowed/);
  await assert.rejects(gateAmitClip(ledger, "A07-01", "score_holdout", { root }), /unknown dataset/);
  // a v2 contamination mark refuses every purpose, and an unpromoted alternate too
  const marked = [...ledger.contaminated.keys()];
  assert.equal(marked.length, 3);
  const { assertUsableV2 } = await import("../../parity/ledger-v2.mjs");
  for (const id of marked) for (const purpose of ["fit", "develop", "score_holdout", "probe_structural"]) assert.throws(() => assertUsableV2(ledger, id, purpose), /contaminated/);
  for (const row of ledger.alternates) assert.throws(() => assertUsableV2(ledger, row.id, "score_holdout"), /unpromoted alternate/);
  // g10-zhubei is not acquired: no purpose passes
  assert.throws(() => assertUsableV2(ledger, "g10-zhubei-20230614", "score_holdout"), /not_acquired/);
});

test("T23 gate: a holdout row with verified files passes score_holdout (synthetic ledger and files)", async () => {
  const root = mkdtempSync(join(tmpdir(), "t23-gate-"));
  try {
    mkdirSync(join(root, "d"));
    const bytes = Buffer.from("synthetic");
    writeFileSync(join(root, "d/A06-01_TRJ.csv"), bytes);
    const row = { id: "amit-A06-01", role: "holdout", status: "local", contaminated: false, files: [{ path: "d/A06-01_TRJ.csv", sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }] };
    const ledger = { datasets: [row], contaminated: new Map(), alternates: [] };
    assert.equal((await gateAmitClip(ledger, "A06-01", "score_holdout", { root })).id, "amit-A06-01");
    writeFileSync(join(root, "d/A06-01_TRJ.csv"), "changed");
    await assert.rejects(gateAmitClip(ledger, "A06-01", "score_holdout", { root }), /files differ from the lock/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("T23 scorable gate: A05 and A06 need a scorable A:C row under score_holdout; A04 and development clips do not", () => {
  const probes = { feasibility: { "A06-01:A:C": { buildable: true, through_trips_by_type: { car: 10, motorcycle: 5 }, known_onset_greens: 6, red_to_green_windows: 6, scorable: true, reason: "scorable" },
    "A06-02:A:C": { buildable: true, through_trips_by_type: { car: 10, motorcycle: 5 }, known_onset_greens: 4, red_to_green_windows: 4, scorable: false, reason: "too_few_red_to_green_windows" } } };
  assert.doesNotThrow(() => scorableGate("A06-01", "score_holdout", probes));
  assert.throws(() => scorableGate("A06-02", "score_holdout", probes), /insufficient_data: too_few_red_to_green_windows/);
  assert.throws(() => scorableGate("A06-03", "score_holdout", probes), /no feasibility row/);
  assert.doesNotThrow(() => scorableGate("A04-01", "score_holdout", probes));
  assert.doesNotThrow(() => scorableGate("A02-01", "develop", probes));
});

test("T23 site plan: one pooled channel, the larger development jitter, no stop-line offset", () => {
  const plan = amitSitePlan({ sites: { A02: { jitter_m: 0.279 }, A03: { jitter_m: 0.275 } } });
  assert.deepEqual(plan.channels, { count: 1 });
  assert.equal(plan.start_rule.jitter_m, 0.279);
  assert.deepEqual(plan.offset_m, { car: 0, motorcycle: 0 });
  assert.throws(() => amitSitePlan({ sites: {} }), /no site amplitude/);
});

test("T23 holdout override: the frozen candidate with the stated start rule and no offset; the clip fixtures are not read", () => {
  const frozen = loadFrozen();
  const base = loadBase(start);
  const site = { channels: { count: 1 }, start_rule: { jitter_m: 0.3, window_m: 33 }, offset_m: { car: 0, motorcycle: 0 } };
  const closedLoop = holdoutOverride(base, frozen.junction.x, { clip: "A06-01", seed: 44, r0: { following: "leader-braking-v1" }, site });
  assert.equal(closedLoop.behaviour.start_response.distance_m, 33);
  assert.equal(closedLoop.behaviour.start_response.trigger.jitter_m, 0.3);
  assert.equal(closedLoop.behaviour.start_response.seed, 44);
  assert.deepEqual(closedLoop.behaviour.signal_stop.offset_m, { car: 0, motorcycle: 0 });
  assert.equal(closedLoop.behaviour.signal_stop.setback_m, frozen.junction.x[5]);
  assert.equal(closedLoop.following, "leader-braking-v1");
  assert.ok(closedLoop.behaviour_set);
});

test("T23 SUMO default variant is the E3 reference job (literal kept equal to the locked experiment)", async () => {
  const { loadLockedProtocol } = await import("../../parity/protocol.mjs");
  const { experimentOutcomes, jobSpecs, loadExperiment, planRuns } = await import("../../parity/experiment.mjs");
  const protocol = loadLockedProtocol();
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const jobs = jobSpecs(planRuns(experiment, protocol, outcomes), experiment, protocol, { outDir: "x", recordsDir: "y", outcomes });
  const variant = jobs.find(job => job.engine === "sumo" && job.variant.name === "default").variant;
  assert.deepEqual(sumoDefaultVariant(), variant);
  assert.throws(() => { SUMO_DEFAULT_VARIANT.name = "x"; }, TypeError);
});

test("T23 labels: counts per K-520 label", () => {
  assert.deepEqual(labelCounts([{ label: "pass" }, { label: "worse" }, { label: "worse" }, { label: "insufficient_data" }, { label: null }]), { pass: 1, "equivalent-within-δ": 0, worse: 2, insufficient_data: 1 });
});

test("T23 Ankeng: the replacement days are loaded from raw/ and are the only holdout ids; weekdays follow the ids", async () => {
  assert.deepEqual(replacementPaths("/d"), { inventory: "/d/raw/VD_0000.xml.gz", snapshots: "/d/raw" });
  const seen = [];
  await replacementLoad("/d/study.json", "/ignored/VD.xml", "/d", async (...args) => { seen.push(args); return {}; });
  assert.deepEqual(seen, [["/d/study.json", "/d/raw/VD_0000.xml.gz", "/d/raw"]]);
  assert.deepEqual(REPLACEMENT_HOLDOUT_DAYS.map(weekdayOf), ["Wed", "Thu", "Mon"]);
});

test("T23 Ankeng summary: not-scorable days are insufficient_data, failed seeds are listed and never averaged away", () => {
  const station = flow => ({ flow_wape: flow, speed_mae_kph: 5, simulated_flow_sum: 50, field_flow_sum: 100, paired_flow_minutes: 40, paired_speed_minutes: 40 });
  const ok = (seed, flow) => ({ engine: "sumo", day: "d", seed, failed: false, objective: 2 + seed / 100, pooled: { "merge-section": station(flow), downstream: station(flow) }, accounting: [] });
  const rows = [ok(42, 0.4), { engine: "sumo", day: "d", seed: 43, failed: true, objective: null, error: "boom" }, ok(44, 0.5)];
  const s = summariseDay(rows, "sumo", "d");
  assert.equal(s.status, "scored");
  assert.equal(s.objective_mean, null);
  assert.deepEqual(s.failed_seeds, [{ seed: 43, error: "boom" }]);
  assert.equal(s.stations.downstream.simulated_to_field_flow, 0.5);
  assert.match(summariseDay([{ engine: "sumo", day: "d", not_scorable: true, error: "no scene" }], "sumo", "d").status, /insufficient_data/);
  assert.equal(summariseDay([], "sumo", "d").status, "not run");
});

test("T23 external: frozen vType attributes and the movement WAPE", () => {
  const frozen = loadFrozen();
  const car = frozenVtype(frozen.sumo.x, "car", { signals: false });
  assert.deepEqual(Object.keys(car), ["tau", "accel", "decel", "minGap", "sigma"]);
  assert.deepEqual(Object.keys(frozenVtype(frozen.sumo.x, "motorcycle", { signals: true })), ["tau", "accel", "decel", "minGap", "sigma", "startupDelay", "jmStoplineGap"]);
  const rows = [{ requested_pcu: 100, a: 90 }, { requested_pcu: 50, a: 70 }];
  assert.equal(movementWape(rows, "a"), 30 / 150);
  assert.equal(movementWape([], "a"), null);
});

test("T23 core world: the line reader joins chunks; the core CLI frames match the runner's world shape (skipped without JUNCTION_CORE_CLI)", async t => {
  const dir = mkdtempSync(join(tmpdir(), "t23-core-"));
  try {
    const file = join(dir, "lines.jsonl");
    const lines = ["{\"a\":1}", "{\"b\":\"é\"}", "", "{\"c\":3}"];
    writeFileSync(file, `${lines.join("\n")}\n`);
    const reader = createLineReader(file, 4);
    const got = [];
    for (let line = reader.next(); line !== null; line = reader.next()) got.push(line);
    reader.close();
    assert.deepEqual(got, lines);
    if (!process.env.JUNCTION_CORE_CLI) { t.skip("JUNCTION_CORE_CLI not set"); return; }
    const demand = { time_step_s: 0.2, duration_s: 60, report_s: 20, reopen_s: 40, cases: { open: [], one: [0], two: [0, 2] }, vehicle: { type: "car", ...corridorVehicleFootprint("car") },
      geometry: { loop_length: 2, entry: -300, upstream: 0, obstruction: 100, merge: 200, downstream: 250, exit: 350, ramp_length: 100, width: 3.6, speed: 27 },
      requests: [{ id: "main-0-0-0", source: "main", lane: 0, time_s: 1 }, { id: "main-1-0-1", source: "main", lane: 1, time_s: 2 }, { id: "ramp-0-0-0", source: "ramp", lane: 0, time_s: 3 }] };
    const scene = seattleScene(demand, "open");
    const world = await createCoreWorld(scene, join(dir, "work"));
    const first = world.reset();
    assert.equal(first.tick, 0);
    let frame;
    let ticks = 0;
    const types = new Set();
    do { frame = world.step(); ticks += 1; for (const event of frame.events) types.add(event.type); } while (!frame.done);
    assert.equal(frame.observation.tick, scene.manifest.duration_ticks);
    assert.equal(ticks, scene.manifest.duration_ticks);
    assert.ok(types.has("arrival_requested") && types.has("spawn"));
    assert.throws(() => world.step(), /ended before the done frame/);
    world.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
