import assert from "node:assert/strict";
import test from "node:test";

import { tQuantile975 } from "../../studio/lab/stats.mjs";
import { compareReports } from "./compare.mjs";
import { freezeManifest, recordBaselineRun } from "./freeze.mjs";
import { buildManifest } from "./manifest.mjs";
import { holmAdjust, pairedTwoSidedP, studentTTwoSidedP } from "./pvalue.mjs";

const T_SMALL_DFS = Array.from({ length: 30 }, (_, i) => i + 1);

// --- manifest and freeze -------------------------------------------------------------------------------------------------------------
const planner = { name: "B-RULE", version: "0.1.0", sha256: "p".repeat(64) };
const suiteOf = (provenanceA = { a: 1 }) => ({ name: "v1", version: "1.0.0", backend: "cpp",
  templates: [{ id: "t/alpha", provenance: provenanceA }, { id: "t/beta", provenance: { b: 2 } }, { id: "c/fixed", provenance: { c: 3 }, fixedSeed: true }] });
const manifestOf = (over = {}) => buildManifest({ suites: [suiteOf()], split: "dev", planners: [planner], seeds_per_template: 3,
  metric_version: "v1-0.1.0", protocol_version: "p-1", splits_sha256: "s".repeat(64), ...over });

test("v05 buildManifest hashes the same inputs to the same content_sha256 and changes it when one seed list changes", () => {
  const a = manifestOf(), b = manifestOf();
  assert.equal(a.schema, "junction-bench-manifest-v1");
  assert.equal(a.content_sha256, b.content_sha256);
  assert.match(a.content_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(a.templates.map(t => t.id), ["t/alpha", "t/beta", "c/fixed"]);
  assert.deepEqual(a.templates[0].seeds, [1, 2, 3]);
  assert.deepEqual(a.templates[2].seeds, [1], "a fixedSeed template runs once at the first seed");
  assert.equal(a.templates[0].suite_version, "1.0.0");
  assert.equal(a.templates[0].backend, "cpp");
  assert.equal("suite_sha256" in a, false, "there is no suite hash in the code base");
  assert.notEqual(manifestOf({ seeds_per_template: 4 }).content_sha256, a.content_sha256);
  assert.notEqual(manifestOf({ suites: [suiteOf({ a: 2 })] }).content_sha256, a.content_sha256);
  assert.notEqual(a.templates[0].template_provenance_sha256, manifestOf({ suites: [suiteOf({ a: 2 })] }).templates[0].template_provenance_sha256);
  assert.notEqual(manifestOf({ metric_version: "v1-0.2.0" }).content_sha256, a.content_sha256);
});

test("v05 buildManifest takes a seed count per suite and marks dev-only templates with a field, without changing a manifest that uses neither", () => {
  const base = manifestOf();
  const two = suiteOf(), other = { name: "long", version: "1.2.0", backend: "cpp", templates: [{ id: "l/10", provenance: { l: 1 } }, { id: "l/100", provenance: { l: 2 } }] };
  const mixed = (over = {}) => buildManifest({ suites: [two, other], split: "test", planners: [planner], seeds_per_template: 3, metric_version: "v1-0.1.0", protocol_version: "p-1", splits_sha256: "s".repeat(64), ...over });
  const plain = mixed();
  assert.deepEqual(plain.templates.find(t => t.id === "l/10").seeds, [1000001, 1000002, 1000003]);
  const bySuite = mixed({ seeds_by_suite: { long: 2 } });
  assert.deepEqual(bySuite.templates.find(t => t.id === "l/10").seeds, [1000001, 1000002]);
  assert.deepEqual(bySuite.templates.find(t => t.id === "t/alpha").seeds, [1000001, 1000002, 1000003], "other suites keep the default count");
  assert.notEqual(bySuite.content_sha256, plain.content_sha256);
  const devOnly = mixed({ dev_only: { ids: ["l/10", "l/100"], reason: "returns after the meso boundary coupling in v0.8 (G17)" } });
  const row = devOnly.templates.find(t => t.id === "l/10");
  assert.deepEqual([row.seeds, row.dev_only, row.dev_only_reason], [[], true, "returns after the meso boundary coupling in v0.8 (G17)"]);
  assert.equal(devOnly.templates.length, plain.templates.length, "the templates stay in the list");
  assert.equal(Object.hasOwn(devOnly.templates.find(t => t.id === "t/alpha"), "dev_only"), false);
  assert.notEqual(devOnly.content_sha256, plain.content_sha256);
  assert.equal(manifestOf({ seeds_by_suite: null, dev_only: null }).content_sha256, base.content_sha256, "unused options leave the manifest as it was");
  assert.throws(() => mixed({ dev_only: { ids: ["nope"], reason: "x" } }), /nope/);
});

test("v05 buildManifest uses the bench-v1 provenance hash", async () => {
  const { createHash } = await import("node:crypto");
  const { canonicalJson } = await import("../../studio/lab/provenance.mjs");
  const manifest = manifestOf();
  assert.equal(manifest.templates[0].template_provenance_sha256, createHash("sha256").update(canonicalJson({ a: 1 })).digest("hex"));
});

test("v05 freezeManifest refuses a second test-split baseline run and names the freeze", () => {
  const manifest = manifestOf({ split: "test", seeds_per_template: 2 });
  const freeze = freezeManifest(manifest, { frozen_at: "2026-12-09T00:00:00.000Z", note: "baseline" });
  assert.equal(freeze.schema, "junction-bench-freeze-v1");
  assert.equal(freeze.manifest_content_sha256, manifest.content_sha256);
  assert.equal(freeze.test_run_count, 0);
  const once = recordBaselineRun(freeze, { ran_at: "2026-12-09T01:00:00.000Z" });
  assert.equal(once.test_run_count, 1);
  assert.equal(freeze.test_run_count, 0, "the input record is not mutated");
  assert.throws(() => recordBaselineRun(once, { ran_at: "2026-12-10T00:00:00.000Z" }), error =>
    error.code === "test_split_already_run" && error.message.includes(manifest.content_sha256) && error.message.includes("2026-12-09T00:00:00.000Z"));
  // freezing the same test split again, from a record that already ran, is refused too
  assert.throws(() => freezeManifest(manifest, { frozen_at: "2026-12-11T00:00:00.000Z", previous: once }), error => error.code === "test_split_already_run");
  // dev has no such limit
  const dev = freezeManifest(manifestOf(), { frozen_at: "2026-12-09T00:00:00.000Z" });
  assert.equal(recordBaselineRun(recordBaselineRun(dev, { ran_at: "x" }), { ran_at: "y" }).test_run_count, 2);
});

// --- compare -------------------------------------------------------------------------------------------------------------------------
const AXES = { suite_version: "1.0.0", metric_version: "v1-0.1.0", splits_sha256: "s".repeat(64), protocol_version: "p-1" };
function record({ planner: plannerName = "B-RULE", scenario = "t/alpha", seed, values, status = "done", endReason = "goal_reached", axes = {}, prov = {}, planHash = "p", scenarioSha, code = {} }) {
  const metrics = Object.entries(values).map(([name, value]) => ({ name, value, unit: "x" }));
  return {
    schema: "junction-result-v1", status, error: status === "failed" ? "boom" : null, seed, rerun: 0, replicate: null, design_point: null,
    provenance: { source_sha256: "src1", native_core_sha256: "nat1", core_cli_sha256: "cli1", ...code },
    metrics: metrics.filter(m => Number.isFinite(m.value)),
    benchmark: { ...AXES, ...axes, scenario_id: scenario, seed, planner: { name: plannerName, version: "1", sha256: planHash }, end_reason: endReason,
      template_provenance_sha256: prov[scenario] ?? `prov-${scenario}`, hashes: { scenario_sha256: scenarioSha ?? `sc-${scenario}-${seed}` },
      metrics: Object.entries(values).map(([name, value]) => ({ name, value, unit: "x", calibration: value === null ? "structural_na" : "under_validation" })) },
  };
}
const reportOf = (records, extra = {}) => ({ schema: "junction-bench-report-v2", failures: [], timeouts: [], ...extra, episodes: records.length });
const side = (records, extra) => ({ report: reportOf(records, extra), records });
// A: speed 10,11,12,13 ; B: speed 11,12.5,12.5,14 -> diffs 1, 1.5, 0.5, 1  (mean 1, sd sqrt(1/6))
const speedA = [10, 11, 12, 13], speedB = [11, 12.5, 12.5, 14];
const build = (overA = {}, overB = {}, scenarios = ["t/alpha"]) => {
  const mk = (speeds, over, planner) => scenarios.flatMap(scenario => speeds.map((speed, index) =>
    record({ planner, scenario, seed: index + 1, values: { mean_speed: speed, ttc_min: null, completion_ratio: 1 }, ...over })));
  return [side(mk(speedA, overA, "B-RULE")), side(mk(speedB, overB, "B-CV"))];
};

test("v05 compareReports refuses and names the axis", () => {
  const cases = [
    ["suite_version", { axes: { suite_version: "1.0.1" } }],
    ["template_provenance_sha256", { prov: { "t/alpha": "other" } }],
    ["scenario_sha256", { scenarioSha: "other" }],
    ["metric_version", { axes: { metric_version: "v1-0.2.0" } }],
    ["splits_sha256", { axes: { splits_sha256: "z".repeat(64) } }],
    ["protocol_version", { axes: { protocol_version: "p-2" } }],
    ["source_sha256", { code: { source_sha256: "src2" } }],
    ["native_core_sha256", { code: { native_core_sha256: "nat2" } }],
    ["core_cli_sha256", { code: { core_cli_sha256: "cli2" } }],
  ];
  for (const [axis, over] of cases) {
    const [a, b] = build({}, over);
    const out = compareReports(a, b);
    assert.equal(out.schema, "junction-bench-compare-v1");
    assert.equal(out.refused?.axis, axis, axis);
    assert.notDeepEqual(out.refused.a, out.refused.b, axis);
    assert.deepEqual(out.templates, [], `${axis}: no differences are output`);
  }
  const [a, b] = build();
  const ok = compareReports(a, b);
  assert.equal(ok.refused, null);
  // different planner hashes are the object of the comparison, not an axis
  assert.equal(ok.axes.planner.a[0].name, "B-RULE");
  assert.equal(ok.axes.planner.b[0].name, "B-CV");
});

test("v05 compareReports pairs by seed from the per-seed records and leaves out structural_na metrics", () => {
  const [a, b] = build();
  // shuffle B so only seed pairing (not position) gives the right answer
  b.records.reverse();
  const out = compareReports(a, b);
  const [row] = out.templates;
  assert.equal(row.id, "t/alpha");
  assert.equal(row.n_pairs, 4);
  assert.equal(row.metrics.mean_speed.n, 4);
  assert.ok(Math.abs(row.metrics.mean_speed.mean_diff - 1) < 1e-12);
  const sd = Math.sqrt(1 / 6), t = 1 / (sd / 2);
  assert.ok(Math.abs(row.metrics.mean_speed.p - studentTTwoSidedP(t, 3)) < 1e-12);
  assert.equal(row.metrics.mean_speed.ci95.length, 2);
  assert.equal("ttc_min" in row.metrics, false, "structural_na is left out");
  // zero spread: every diff is 0, so there is no test
  assert.equal(row.metrics.completion_ratio.p, null);
  assert.equal(row.metrics.completion_ratio.holm_p, null);
  // Holm family = the template's metrics with a p: one here, so holm_p equals p
  assert.equal(row.metrics.mean_speed.holm_p, row.metrics.mean_speed.p);
  // baseline B flips the sign
  const flipped = compareReports(a, b, { baseline: "B" }).templates[0].metrics.mean_speed;
  assert.ok(Math.abs(flipped.mean_diff + 1) < 1e-12);
  // reports alone are refused with a named error
  assert.throws(() => compareReports({ report: a.report }, b), error => error.code === "records_required");
  assert.throws(() => compareReports(a, { report: b.report }), error => error.code === "records_required");
  assert.throws(() => compareReports(a, b, { baseline: "C" }), /baseline/);
});

test("v05 compareReports lists failed and timed out records per side and leaves them out of the pairs", () => {
  const [a, b] = build();
  b.records[3] = record({ planner: "B-CV", seed: 4, values: { mean_speed: 99 }, status: "failed" });
  a.records[0] = record({ seed: 1, values: { mean_speed: 99 }, endReason: "time_limit" });
  a.report.timeouts = [{ planner: "B-RULE", scenario_id: "t/alpha", seed: 1, end_reason: "time_limit" }];
  b.report.failures = [{ planner: "B-CV", scenario_id: "t/alpha", seed: 4, end_reason: null, error: "boom" }];
  const out = compareReports(a, b);
  assert.equal(out.templates[0].n_pairs, 2);
  assert.equal(out.templates[0].metrics.mean_speed.n, 2);
  assert.deepEqual(out.timeouts, { a: a.report.timeouts, b: [] });
  assert.deepEqual(out.failures, { a: [], b: b.report.failures });
});

test("v05 compareReports Holm-adjusts across the metrics of one template", () => {
  const mk = (planner, f) => [1, 2, 3, 4, 5].map(seed => record({ planner, seed, values: { m1: f.m1(seed), m2: f.m2(seed) } }));
  const a = side(mk("B-RULE", { m1: s => s, m2: s => s * 2 }));
  const b = side(mk("B-CV", { m1: s => s + 1 + (s % 2) * 0.1, m2: s => s * 2 + 0.5 + (s % 3) * 0.2 }));
  const { metrics } = compareReports(a, b).templates[0];
  const ps = [metrics.m1.p, metrics.m2.p];
  assert.deepEqual([metrics.m1.holm_p, metrics.m2.holm_p], holmAdjust(ps));
  assert.ok(metrics.m1.holm_p >= metrics.m1.p && metrics.m2.holm_p >= metrics.m2.p);
});

test("v05 compareReports output has no rank, no score and no total field", () => {
  const [a, b] = build({}, {}, ["t/alpha", "t/beta"]);
  const out = compareReports(a, b);
  const bad = [];
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (value && typeof value === "object") for (const [key, v] of Object.entries(value)) {
      if (/rank|score|total|overall|winner/i.test(key)) bad.push(`${path}.${key}`);
      walk(v, `${path}.${key}`);
    }
  };
  walk(out, "out");
  assert.deepEqual(bad, []);
  assert.deepEqual(out.templates.map(t => t.id), ["t/alpha", "t/beta"]);
});

// --- p-values ------------------------------------------------------------------------------------------------------------------------
test("v05 student t two-sided p matches known values", () => {
  // (1) the table: the 97.5% quantile of every T_SMALL row (df 1..30) and the sparse rows gives p = 0.05 to the table's three decimals
  for (const df of [...T_SMALL_DFS, 40, 60, 120]) {
    const p = studentTTwoSidedP(tQuantile975(df), df);
    assert.ok(Math.abs(p - 0.05) < 5e-4, `df ${df}: p ${p}`);
  }
  // (2) closed forms
  assert.ok(Math.abs(studentTTwoSidedP(1, 1) - 0.5) < 1e-9);
  for (const t of [0.3, 1, 2.5, 7]) assert.ok(Math.abs(studentTTwoSidedP(t, 1) - (1 - (2 / Math.PI) * Math.atan(t))) < 1e-9, `df1 t${t}`);
  assert.ok(Math.abs(studentTTwoSidedP(2, 2) - (1 - 2 / Math.sqrt(6))) < 1e-9);
  assert.ok(Math.abs(studentTTwoSidedP(2, 2) - 0.183503) < 1e-6);
  for (const t of [0.1, 1, 3, 10]) assert.ok(Math.abs(studentTTwoSidedP(t, 2) - (1 - t / Math.sqrt(t * t + 2))) < 1e-9, `df2 t${t}`);
  // (3) edges
  assert.equal(studentTTwoSidedP(0, 5), 1);
  assert.equal(studentTTwoSidedP(-2, 5), studentTTwoSidedP(2, 5));
  assert.equal(studentTTwoSidedP(Infinity, 5), 0);
  assert.throws(() => studentTTwoSidedP(1, 0), RangeError);
  assert.equal(pairedTwoSidedP({ n: 1, mean: 1, sd: null }), null);
  assert.equal(pairedTwoSidedP({ n: 5, mean: 1, sd: 0 }), null);
  assert.equal(pairedTwoSidedP({ n: 0, mean: null, sd: null }), null);
  assert.ok(Math.abs(pairedTwoSidedP({ n: 4, mean: 1, sd: Math.sqrt(1 / 6) }) - studentTTwoSidedP(4.898979485566356, 3)) < 1e-12);
});

test("v05 holm adjusts a worked example", () => {
  assert.deepEqual(holmAdjust([0.01, 0.04, 0.03, 0.005]).map(v => Math.round(v * 1e12) / 1e12), [0.03, 0.06, 0.06, 0.02]);
  // null passes through and only non-null values count toward m
  assert.deepEqual(holmAdjust([null, 0.01, null, 0.04]).map(v => v === null ? null : Math.round(v * 1e12) / 1e12), [null, 0.02, null, 0.04]);
  assert.deepEqual(holmAdjust([]), []);
  assert.deepEqual(holmAdjust([null]), [null]);
  // never below the raw p, never above 1
  for (const ps of [[0.9, 0.8, 0.7], [0.2, 0.3, 0.001, 0.5], [1, 1], [0.6]]) {
    const adj = holmAdjust(ps);
    adj.forEach((value, i) => { assert.ok(value >= ps[i] - 1e-15 && value <= 1, JSON.stringify(ps)); });
  }
  assert.equal(holmAdjust([0.6, 0.7])[0], 1);
});

test("v05 buildManifest covers the 35 v1 templates with the suite version and the real splits hash", async () => {
  const { SUITE_VERSION, TEMPLATES } = await import("../suite/v1/index.mjs");
  const { splitsSha256 } = await import("../suite/index.mjs");
  const manifest = buildManifest({ suites: [{ name: "v1", version: SUITE_VERSION, templates: TEMPLATES.values() }], split: "dev", planners: [planner],
    seeds_per_template: 2, metric_version: "v1-0.1.0", protocol_version: "p-1" });
  assert.equal(manifest.templates.length, TEMPLATES.size);
  assert.equal(manifest.splits_sha256, splitsSha256());
  assert.ok(manifest.templates.every(t => t.suite_version === SUITE_VERSION && /^[0-9a-f]{64}$/.test(t.template_provenance_sha256)));
});
