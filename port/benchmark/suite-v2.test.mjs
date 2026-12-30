import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { runBenchV1 } from "../bench-v1.mjs";
import { METRIC_DEFINITIONS } from "../metrics/v1.mjs";
import { buildV1Report } from "../report.mjs";
import * as freeway from "../suite/freeway/index.mjs";
import * as longFreeway from "../suite/long-freeway/index.mjs";
import * as v1 from "../suite/v1/index.mjs";
import { FREEWAY, SPLITS_SHA256, V1 } from "./suite-constants.mjs";
import { SUITE_V2_NAME, buildScenario, suiteV2, v2Steps } from "./suite-v2.mjs";

const sha256Hex = text => createHash("sha256").update(text).digest("hex");
const RUN_MJS = fileURLToPath(new URL("./run.mjs", import.meta.url));
const NATIVE = process.env.JUNCTION_CORE_CLI && process.env.JUNCTION_NATIVE_CORE;

test("v05 the suite-v2 list has 40 templates and the v1 and freeway suite versions are unchanged", () => {
  const list = suiteV2();
  assert.equal(list.name, SUITE_V2_NAME);
  assert.equal(list.templates.size, 40);
  const by = version => [...list.templates.values()].filter(template => template.suiteVersion === version).map(template => template.id);
  assert.equal(by("1.0.0").length, 35);
  assert.equal(by("1.1.0").length, 3);
  assert.deepEqual(by(longFreeway.SUITE_VERSION), ["long-freeway/10km", "long-freeway/100km"], "/500km is not in the frozen list");
  assert.equal(v1.SUITE_VERSION, "1.0.0");
  assert.equal(freeway.SUITE_VERSION, "1.1.0");
  assert.deepEqual([...list.templates.keys()], [...v1.TEMPLATES.keys(), ...freeway.TEMPLATES.keys(), "long-freeway/10km", "long-freeway/100km"]);
  assert.deepEqual(list.suites.map(suite => [suite.name, suite.version, suite.templates.length]),
    [["v1", "1.0.0", 35], ["freeway", "1.1.0", 3], ["long-freeway", longFreeway.SUITE_VERSION, 2]]);
  for (const template of list.templates.values()) {
    assert.ok(template.provenance && typeof template.provenance === "object", `${template.id} has provenance`);
  }
});

test("v05 the v1 suite is unchanged by v0.5", () => {
  assert.equal(v1.SUITE_VERSION, V1.suite_version);
  assert.equal(freeway.SUITE_VERSION, FREEWAY.suite_version);
  assert.equal(v1.splitsSha256(), SPLITS_SHA256);
  const hash = template => sha256Hex(canonicalJson(template.provenance));
  assert.deepEqual(Object.keys(V1.templates).length, 35);
  assert.deepEqual(Object.keys(FREEWAY.templates).length, 3);
  for (const [id, expected] of Object.entries(V1.templates)) assert.equal(hash(v1.TEMPLATES.get(id)), expected, `v1 template ${id}`);
  for (const [id, expected] of Object.entries(FREEWAY.templates)) assert.equal(hash(freeway.TEMPLATES.get(id)), expected, `freeway template ${id}`);
  // The same through the suite-v2 list (the wrapper must not change a provenance).
  const list = suiteV2();
  for (const [id, expected] of [...Object.entries(V1.templates), ...Object.entries(FREEWAY.templates)]) assert.equal(hash(list.templates.get(id)), expected, `suite-v2 ${id}`);
  assert.deepEqual(new Set(v1.TEMPLATES.keys()), new Set(Object.keys(V1.templates)), "no v1 template was added or removed");
  assert.deepEqual(new Set(freeway.TEMPLATES.keys()), new Set(Object.keys(FREEWAY.templates)));
});

// --- runBenchV1 default output, with injected steps and a synthetic build ------------------------------------------------------------
const lane = (id, x0, x1, successors) => ({ id, centerline_m: [[x0, 0], [x1, 0]], successors });
const fakeBuild = (id, seed) => ({ scenarioId: id, ego: { id: "ego", route: { start_lane_id: "a", end_lane_id: "b" } }, roles: {}, params: {}, interactionBlock: null,
  scenario: { map: { lanes: [lane("a", 0, 100, ["b"]), lane("b", 100, 200, [])] } }, scenarioSha256: sha256Hex(`${id}@${seed}`) });
class FakeEpisode {
  #n = 0; #build;
  constructor(build) { this.#build = build; }
  get ended() { return this.#n >= 4; }
  get endReason() { return this.ended ? "goal_reached" : null; }
  get tick() { return this.#n; }
  get worldTick() { return this.#n + 1; }
  reset() { return { obs: { n: 0 } }; }
  step() { this.#n += 1; return { obs: { n: this.#n }, reward_terms: { progress_m: 2.5 }, end_detail: null }; }
  frames() { return Array.from({ length: this.#n }, (_, index) => ({ n: index })); }
  record() { return { scenario_sha256: this.#build.scenarioSha256, actions_sha256: sha256Hex("a"), frames_sha256: sha256Hex(`f${this.#n}`), actions: [{ tick: 1, action: null }] }; }
}
const fakeMetrics = ({ frames, progressM }) => METRIC_DEFINITIONS.map(({ name, unit, calibration }, index) => ({ name, value: name === "collisions" ? 0 : index + frames.length + progressM, unit, calibration }));
const fakeSteps = { buildScenario: (id, seed) => fakeBuild(id, seed), createEpisode: build => new FakeEpisode(build), computeV1Metrics: fakeMetrics,
  evaluateCell: () => ({ group: "off", checks_version: "t", ok: true, failed: [], assertions: [{ name: "x", kind: "hard", observed: 1 }] }) };
const ENGINE = { source_sha256: "s".repeat(64), native_core_sha256: "n".repeat(64), git_commit: "c".repeat(40), git_dirty: false };
const eventPlanner = { name: "B-EVENT", version: "t", sha256: "e".repeat(64), create: () => ({ act: () => null }) };

// The digest was taken on one machine and provenance names it (cpu, node, platform): put those three back, or it holds nowhere else.
const AS_FROZEN = [[cpus()[0]?.model, "AMD Ryzen 9 9950X 16-Core Processor"], [process.version, "v24.22.3"], [`${process.platform}-${process.arch}`, "linux-x64"]];
const asFrozen = text => AS_FROZEN.reduce((out, [here, then]) => (here ? out.replaceAll(here, then) : out), text);

// Every file the run writes, plus the returned records and report, as one digest.
async function digestOf(extra = {}) {
  const out = mkdtempSync(join(tmpdir(), "t9-bench-"));
  const now = mock.method(Date, "now", () => 1_800_000_000_000); // a constant: the test runner also reads the clock
  try {
    const { records, report } = await runBenchV1({ split: "dev", planner: eventPlanner, scenarioIds: ["v1/e3-ego-hard-brake", "narrow-road/meeting"], seeds: [1, 2], out,
      engine: ENGINE, command: "t", steps: fakeSteps, ...extra });
    const files = [];
    const walk = dir => { for (const name of readdirSync(dir).sort()) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else files.push([relative(out, path), readFileSync(path, "utf8")]); } };
    walk(out);
    return { digest: sha256Hex(asFrozen(canonicalJson({ records, report, files }))), records, files };
  } finally { now.mock.restore(); rmSync(out, { recursive: true, force: true }); }
}
// Computed on the unmodified port/bench-v1.mjs (commit 29ca3b9), before the templates option existed.
const DEFAULT_OUTPUT_DIGEST = "1e286f87c2de44948bcad5176737c3b6d6657631c3db056251e7b34cee0b0135";

test("v05 runBenchV1 default output is unchanged by the templates option", async () => {
  const before = await digestOf();
  assert.equal(before.digest, DEFAULT_OUTPUT_DIGEST, "the default output of the unmodified runner");
  const explicit = await digestOf({ templates: v1.TEMPLATES });
  assert.equal(explicit.digest, before.digest, "passing the v1 table explicitly is the default");
  assert.equal(before.records[0].benchmark.suite_version, "1.0.0");
});

test("v05 runBenchV1 takes a templates map, its suiteVersion and a metricsOf step", async () => {
  const template = Object.freeze({ id: "z/synthetic", family: "z", title: "t", sources: [], suiteVersion: "9.9.9", backends: ["cpp"], fixedSeed: false, provenance: { z: 1 } });
  const calls = [];
  const { records, report } = await runBenchV1({ split: "dev", planner: eventPlanner, templates: new Map([[template.id, template]]), seeds: [1], engine: ENGINE,
    steps: { ...fakeSteps, metricsOf: (episode, build, run) => { calls.push(episode.tick); return fakeMetrics({ frames: [], progressM: run.progress }); } } });
  assert.equal(records.length, 1, "the default id list is the table's own");
  assert.equal(records[0].benchmark.suite_version, "9.9.9");
  assert.equal(records[0].benchmark.scenario_id, "z/synthetic");
  assert.equal(records[0].benchmark.template_provenance_sha256, sha256Hex(canonicalJson({ z: 1 })));
  assert.deepEqual(calls, [4], "metricsOf got the finished episode");
  assert.equal(report.episodes, 1);
  await assert.rejects(runBenchV1({ split: "dev", planner: eventPlanner, templates: new Map([[template.id, template]]), scenarioIds: ["v1/e3-ego-hard-brake"], seeds: [1], engine: ENGINE, steps: fakeSteps }), /Unknown/);
});

test("v05 a report over templates of several suites states the span and does not warn; a report of one suite is unchanged and a template that spans two versions still warns", async () => {
  const make = (id, version) => Object.freeze({ id, family: "z", title: id, sources: [], suiteVersion: version, backends: ["cpp"], fixedSeed: false, provenance: { id } });
  const table = new Map([make("z/a", "1.0.0"), make("z/b", "1.1.0")].map(template => [template.id, template]));
  const { report, records } = await runBenchV1({ split: "dev", planner: eventPlanner, templates: table, seeds: [1, 2], engine: ENGINE, steps: fakeSteps });
  assert.deepEqual(report.version_axes.suite_version, ["1.0.0", "1.1.0"]);
  assert.ok(!report.warnings.some(text => /suite_version/.test(text)), `no span warning for a per-template suite version: ${JSON.stringify(report.warnings)}`);
  assert.deepEqual(report.suite.multi_suite.templates_by_version, { "1.0.0": ["z/a"], "1.1.0": ["z/b"] });
  assert.match(report.suite.multi_suite.note, /property of the template/);
  // The same records as one default report (the v1 table): no multi_suite key, and a template that itself spans two versions still warns.
  const single = buildV1Report(records.map(record => ({ ...record, benchmark: { ...record.benchmark, suite_version: "1.0.0" } })));
  assert.equal(Object.hasOwn(single.suite, "multi_suite"), false);
  const doctored = records.map((record, index) => (index === 0 ? { ...record, benchmark: { ...record.benchmark, suite_version: "9.9.9" } } : record));
  assert.ok(buildV1Report(doctored, { perTemplateSuite: true }).warnings.some(text => /suite_version/.test(text)), "z/a spans two versions: that is a mixed run");
  assert.ok(buildV1Report(records).warnings.some(text => /suite_version/.test(text)), "the default report still warns on a span");
});

test("v05 run.mjs refuses --split test without a freeze record", () => {
  const out = mkdtempSync(join(tmpdir(), "t9-run-"));
  try {
    const refused = spawnSync(process.execPath, [RUN_MJS, "--split", "test", "--planner", "B-RULE", "--out", out], { encoding: "utf8", env: { ...process.env, JUNCTION_CORE_CLI: "" } });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /freeze/i);
    assert.deepEqual(readdirSync(out), [], "nothing was written");
    const missing = spawnSync(process.execPath, [RUN_MJS, "--split", "test", "--planner", "B-RULE", "--out", out, "--freeze", join(out, "none.json")], { encoding: "utf8" });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /freeze/i);
    const unknown = spawnSync(process.execPath, [RUN_MJS, "--split", "dev", "--planner", "B-NOPE", "--out", out], { encoding: "utf8" });
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /B-NOPE/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test("v05 a long-freeway template record carries a valid flag", { skip: NATIVE ? false : "needs JUNCTION_CORE_CLI and JUNCTION_NATIVE_CORE" }, async () => {
  const ids = ["long-freeway/10km"];
  const list = suiteV2();
  const { records } = await runBenchV1({ split: "dev", planner: "B-RULE", templates: list.templates, scenarioIds: ids, seeds: [1],
    steps: { ...v2Steps, buildScenario: (id, seed, options) => buildScenario(id, seed, { ...options, distance_m: 400 }) } });
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.benchmark.scenario_id, "long-freeway/10km");
  assert.equal(record.benchmark.suite_version, longFreeway.SUITE_VERSION);
  assert.equal(typeof record.benchmark.long.valid, "boolean", "benchmark.long carries the long block with its valid flag");
  assert.equal(typeof record.benchmark.long.conserved, "boolean");
});

test("v05 run.mjs counts the test baseline once for all planners and refuses a second invocation", async () => {
  const { main } = await import("./run.mjs");
  const { freezeManifest } = await import("./freeze.mjs");
  const { suiteV2Manifest } = await import("./suite-v2.mjs");
  const { PLANNERS } = await import("../bench-v1.mjs");
  const dir = mkdtempSync(join(tmpdir(), "t9-freeze-"));
  const sink = () => { const lines = []; return { lines, write: text => lines.push(text) }; };
  try {
    const manifest = suiteV2Manifest({ split: "test", planners: Object.values(PLANNERS), seeds_per_template: 2 });
    // the long-freeway templates (2) and the 25 fixed-seed cells (which run once) have one seed, the other 13 have two
    manifest.templates = manifest.templates.map(template => (template.suite === "long-freeway" ? { ...template, seeds: template.seeds.slice(0, 1) } : template));
    const freezePath = join(dir, "freeze.json");
    writeFileSync(freezePath, JSON.stringify(freezeManifest(manifest, { frozen_at: "2026-12-09T00:00:00.000Z" })));
    const calls = [];
    const runBench = async options => { calls.push({ planner: options.planner, ids: options.scenarioIds.length, seeds: options.seeds }); return { records: [], report: { episodes: 0, failures: [], warnings: [], record_errors: [] } }; };
    const argv = ["--split", "test", "--planner", "all", "--out", join(dir, "out"), "--freeze", freezePath];
    process.env.JUNCTION_CORE_CLI ||= "/unused";
    const first = await main(argv, { runBench, stdout: sink(), stderr: sink() });
    assert.equal(first, 0);
    assert.deepEqual(calls.map(call => call.planner), ["B-RULE", "B-CV", "B-CAP", "B-EVENT"].flatMap(name => [name, name]), "two seed groups per planner");
    assert.deepEqual([...new Set(calls.map(call => `${call.ids}:${call.seeds}`))].sort(), ["13:1000001,1000002", "27:1000001"]);
    assert.equal(JSON.parse(readFileSync(freezePath, "utf8")).test_run_count, 1);
    const stderr = sink();
    const second = await main(argv, { runBench, stdout: sink(), stderr });
    assert.equal(second, 2);
    assert.match(stderr.lines.join(""), /already has 1 baseline run/);
    assert.equal(calls.length, 8, "the second invocation ran nothing");
    // a single planner on the test split and a freeze that no longer matches are refused too
    const single = await main(["--split", "test", "--planner", "B-RULE", "--out", join(dir, "o2"), "--freeze", freezePath], { runBench, stdout: sink(), stderr: sink() });
    assert.equal(single, 2);
    manifest.templates[0] = { ...manifest.templates[0], template_provenance_sha256: "0".repeat(64) };
    writeFileSync(freezePath, JSON.stringify(freezeManifest(manifest, { frozen_at: "2026-12-09T00:00:00.000Z" })));
    const drift = sink();
    assert.equal(await main(argv, { runBench, stdout: sink(), stderr: drift }), 2);
    assert.match(drift.lines.join(""), /changed since the freeze/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v05 run.mjs leaves out the dev-only templates of a freeze record and counts the baseline once", async () => {
  const { main } = await import("./run.mjs");
  const { freezeManifest } = await import("./freeze.mjs");
  const { suiteV2Manifest } = await import("./suite-v2.mjs");
  const { PLANNERS } = await import("../bench-v1.mjs");
  const dir = mkdtempSync(join(tmpdir(), "t9-devonly-"));
  const sink = () => { const lines = []; return { lines, write: text => lines.push(text) }; };
  try {
    const manifest = suiteV2Manifest({ split: "test", planners: Object.values(PLANNERS), seeds_per_template: 2, seeds_by_suite: { "long-freeway": 1 },
      dev_only: { ids: ["long-freeway/10km", "long-freeway/100km"], reason: "returns after the meso boundary coupling in v0.8 (G17)" } });
    assert.equal(manifest.templates.length, 40, "the long templates stay in the list");
    const freezePath = join(dir, "freeze.json");
    writeFileSync(freezePath, JSON.stringify(freezeManifest(manifest, { frozen_at: "2026-12-09T00:00:00.000Z" })));
    const calls = [];
    const runBench = async options => { calls.push({ ids: options.scenarioIds, seeds: options.seeds }); return { records: [], report: { episodes: 0, failures: [], warnings: [], record_errors: [] } }; };
    process.env.JUNCTION_CORE_CLI ||= "/unused";
    assert.equal(await main(["--split", "test", "--planner", "all", "--out", join(dir, "out"), "--freeze", freezePath], { runBench, stdout: sink(), stderr: sink() }), 0);
    assert.ok(calls.every(call => !call.ids.some(id => id.startsWith("long-freeway/"))), "no long template ran");
    assert.deepEqual([...new Set(calls.map(call => `${call.ids.length}:${call.seeds}`))].sort(), ["13:1000001,1000002", "25:1000001"]);
    assert.equal(JSON.parse(readFileSync(freezePath, "utf8")).test_run_count, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v05 the long-freeway inclusion rule is 5 of 6 valid heavy runs (K-71), applied to the stored records and not to anything else", async () => {
  const { LONG_INCLUSION_MIN_VALID, LONG_INCLUSION_RUNS, longInclusion } = await import("./freeze-v2.mjs");
  assert.deepEqual([LONG_INCLUSION_MIN_VALID, LONG_INCLUSION_RUNS], [5, 6]);
  const row = (scenario, demand, seed, valid, extra = {}) => ({ args: { scenario, demand, seed }, end_reason: "goal_reached", long: { valid, ...extra } });
  const six = flags => flags.map((valid, index) => row(index < 3 ? "long-freeway/10km" : "long-freeway/100km", "heavy", (index % 3) + 1, valid));
  assert.equal(longInclusion(six([true, true, true, true, true, false])).include, true);
  assert.equal(longInclusion(six([true, true, true, true, true, true])).include, true);
  assert.equal(longInclusion(six([true, false, true, true, false, true])).include, false);
  assert.deepEqual(longInclusion(six([true, false, false, true, false, false])).valid, 2);
  // only the heavy runs of the 10 km and 100 km templates, seeds 1 to 3, count; another demand or a missing run is an error, not a pass
  assert.throws(() => longInclusion(six([true, true, true, true, true, true]).slice(1)), /6/);
  assert.equal(longInclusion([...six([false, false, false, false, false, false]), row("long-freeway/10km", "light", 1, true)]).include, false, "light runs are not counted");
});

test("v05 buildTestFreeze keeps the long templates in a dev-only form when the rule fails, and gives them 5 seeds when it passes", async () => {
  const { buildTestFreeze } = await import("./freeze-v2.mjs");
  const results = valid => ["long-freeway/10km", "long-freeway/100km"].flatMap(scenario => [1, 2, 3].map(seed => ({ args: { scenario, demand: "heavy", seed }, long: { valid: valid(scenario, seed) } })));
  const failed = buildTestFreeze({ results: results((scenario, seed) => seed === 1), frozenAt: "2026-12-09T00:00:00.000Z" });
  assert.equal(failed.inclusion.include, false);
  const long = failed.freeze.manifest.templates.filter(template => template.suite === "long-freeway");
  assert.deepEqual(long.map(template => [template.id, template.dev_only, template.seeds.length]), [["long-freeway/10km", true, 0], ["long-freeway/100km", true, 0]]);
  assert.equal(failed.freeze.manifest.templates.length, 40);
  assert.equal(failed.freeze.manifest.templates.find(template => template.id === "v1/e3-ego-hard-brake").seeds.length, 1, "a fixed-seed cell runs once");
  assert.equal(failed.freeze.manifest.templates.find(template => template.id === "narrow-road/meeting").seeds.length, 20);
  assert.match(failed.freeze.note, /2 of 6/);
  const passed = buildTestFreeze({ results: results(() => true), frozenAt: "2026-12-09T00:00:00.000Z" });
  assert.deepEqual(passed.freeze.manifest.templates.filter(template => template.suite === "long-freeway").map(template => template.seeds.length), [5, 5]);
  assert.equal(passed.freeze.test_run_count, 0);
});
