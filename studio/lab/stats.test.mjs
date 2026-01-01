import assert from "node:assert/strict";
import { test } from "node:test";

import { distinctVersions, pairedDifferences, runVersion, summarize, summarizePoint, tQuantile975 } from "./stats.mjs";

function run(replicate, metricMap, replaySha = "h") {
  return {
    status: "done",
    rerun: 0,
    replicate,
    metrics: Object.entries(metricMap).map(([name, value]) => ({ name, value, unit: null, source: "sandbox" })),
    outputs: [{ kind: "replay", sha256: replaySha }],
    provenance: { source_sha256: "s1" },
  };
}

test("t quantiles match the table and stay conservative between rows", () => {
  assert.equal(tQuantile975(1), 12.706);
  assert.equal(tQuantile975(4), 2.776);
  assert.equal(tQuantile975(30), 2.042);
  assert.equal(tQuantile975(45), 2.021);   // uses the nearest lower listed df (40)
  assert.equal(tQuantile975(1000), 1.980); // ≥120
  assert.equal(tQuantile975(Infinity), 1.960);
});

test("summarize gives sample sd and a t interval", () => {
  const s = summarize([1, 2, 3, 4]);
  assert.equal(s.n, 4); assert.equal(s.mean, 2.5);
  assert.ok(Math.abs(s.sd - 1.2909944) < 1e-6);
  assert.ok(Math.abs(s.ci95[0] - 0.44587) < 1e-3 && Math.abs(s.ci95[1] - 4.55413) < 1e-3);
  assert.deepEqual([s.min, s.max], [1, 4]);
});

test("no interval for one value or zero spread", () => {
  assert.equal(summarize([5]).ci95, null); assert.equal(summarize([5]).sd, null);
  assert.equal(summarize([2, 2, 2]).ci95, null);
  assert.deepEqual(summarize([]), { n: 0, mean: null, sd: null, ci95: null, min: null, max: null });
});

test("counts n per metric and ignores reruns and unfinished runs", () => {
  // three done replicates, one failed, one rerun; metric "b" only in two runs
  const p = summarizePoint([run(0, { a: 1, b: 10 }), run(1, { a: 2 }), run(2, { a: 3, b: 12 }),
    { ...run(3, {}), status: "failed" }, { ...run(0, { a: 1, b: 10 }), rerun: 1 }]);
  assert.equal(p.n, 3); assert.equal(p.failed, 1);
  assert.equal(p.metrics.a.n, 3); assert.equal(p.metrics.b.n, 2);
  assert.equal(p.reproducible, true);
});

test("seed-insensitive points carry no interval", () => {
  const p = summarizePoint([run(0, { a: 4 }), run(1, { a: 4 }), run(2, { a: 4 })]);
  assert.equal(p.seedInsensitive, true); assert.equal(p.metrics.a.ci95, null);
});

test("a rerun with different metrics is not reproducible; output hashes are reported separately", () => {
  const p = summarizePoint([run(0, { a: 1 }, "x"), { ...run(0, { a: 2 }, "y"), rerun: 1 }]);
  assert.equal(p.reproducible, false); assert.equal(p.outputsIdentical, false);
  const q = summarizePoint([run(0, { a: 1 }, "x"), { ...run(0, { a: 1 }, "z"), rerun: 1 }]);
  assert.equal(q.reproducible, true); assert.equal(q.outputsIdentical, false);
  assert.equal(summarizePoint([run(0, { a: 1 })]).reproducible, null);
});

test("point summary reports unit/source of first occurrence, other statuses and source hashes", () => {
  const first = run(0, { a: 1 });
  first.metrics[0].unit = "m/s";
  const second = run(1, { a: 3 });
  second.metrics[0].unit = "km/h";
  second.provenance.source_sha256 = "s2";
  const p = summarizePoint([
    first, second,
    { ...run(2, {}), status: "timeout" }, { ...run(3, {}), status: "cancelled" },
    { ...run(4, {}), status: "interrupted" }, run(5, { a: 2 }),
  ]);
  assert.deepEqual([p.n, p.failed, p.timeout, p.cancelled, p.interrupted], [3, 0, 1, 1, 1]);
  assert.equal(p.metrics.a.unit, "m/s"); assert.equal(p.metrics.a.source, "sandbox");
  assert.equal(p.metrics.a.mean, 2);
  assert.deepEqual(p.versions, [{ source_sha256: "s1", native_core_sha256: null }, { source_sha256: "s2", native_core_sha256: null }]);
  assert.equal(p.seedInsensitive, false);
});

test("a code version is the source and native core hash pair; runs without a source hash add none", () => {
  assert.deepEqual(runVersion({ provenance: { source_sha256: "s", native_core_sha256: "n" } }), { source_sha256: "s", native_core_sha256: "n" });
  assert.deepEqual(runVersion({ provenance: { source_sha256: "s" } }), { source_sha256: "s", native_core_sha256: null });
  assert.equal(runVersion({ provenance: { source_sha256: null, native_core_sha256: null } }), null);
  assert.equal(runVersion({}), null);
  const a = run(0, { a: 1 });
  const b = { ...run(1, { a: 2 }), provenance: { source_sha256: "s1", native_core_sha256: "n2" } };
  const unstarted = { ...run(2, {}), status: "cancelled", provenance: { source_sha256: null, native_core_sha256: null } };
  assert.deepEqual(distinctVersions([a, b, unstarted, a]),
    [{ source_sha256: "s1", native_core_sha256: null }, { source_sha256: "s1", native_core_sha256: "n2" }]);
});

test("a point whose counted runs span two code versions gets no interval and is marked mixed", () => {
  const a = run(0, { a: 1 });
  const b = run(1, { a: 2 });
  const c = { ...run(2, { a: 4 }), provenance: { source_sha256: "s1", native_core_sha256: "n" } };
  const mixed = summarizePoint([a, b, c]);
  assert.equal(mixed.mixedVersions, true);
  assert.equal(mixed.metrics.a.ci95, null);
  assert.ok(mixed.metrics.a.sd > 0);
  assert.equal(mixed.versions.length, 2);
  // Unstarted (null provenance) and failed runs of another version are not in the interval, so they do not mix it.
  const clean = summarizePoint([a, b, { ...c, status: "failed" }, { ...run(3, {}), status: "cancelled", provenance: { source_sha256: null } }]);
  assert.equal(clean.mixedVersions, false);
  assert.ok(Array.isArray(clean.metrics.a.ci95));
});

test("seed-insensitive needs identical replay outputs too; runs without replay outputs are ignored", () => {
  // Same metrics, different replay hashes: the outputs do depend on the seed.
  const differ = summarizePoint([run(0, { a: 4 }, "x"), run(1, { a: 4 }, "y"), run(2, { a: 4 }, "x")]);
  assert.equal(differ.seedInsensitive, false);
  assert.equal(differ.metricsSeedInsensitive, true);
  assert.equal(differ.metrics.a.ci95, null); // zero spread still gives no interval
  const same = summarizePoint([run(0, { a: 4 }, "x"), run(1, { a: 4 }, "x")]);
  assert.equal(same.seedInsensitive, true);
  assert.equal(same.metricsSeedInsensitive, false);
  // Stdout-only reports have no replay output: the metrics alone decide.
  const report = r => ({ ...r, outputs: [{ kind: "stdout", sha256: String(r.replicate) }] });
  const stdoutOnly = summarizePoint([report(run(0, { a: 4 })), report(run(1, { a: 4 }))]);
  assert.equal(stdoutOnly.seedInsensitive, true);
  assert.equal(stdoutOnly.metricsSeedInsensitive, false);
  // One run with a replay, one without: nothing to compare the hash against.
  const partial = summarizePoint([run(0, { a: 4 }, "x"), { ...run(1, { a: 4 }), outputs: [] }]);
  assert.equal(partial.seedInsensitive, true);
  // Different metrics: neither flag.
  const varies = summarizePoint([run(0, { a: 1 }, "x"), run(1, { a: 2 }, "y")]);
  assert.equal(varies.seedInsensitive, false);
  assert.equal(varies.metricsSeedInsensitive, false);
});

test("an empty or single-run point is never seed-insensitive", () => {
  assert.equal(summarizePoint([]).seedInsensitive, false);
  assert.equal(summarizePoint([]).n, 0);
  assert.equal(summarizePoint([run(0, { a: 1 })]).seedInsensitive, false);
});

test("identical values give exactly zero spread despite float noise", () => {
  for (const v of [0.1, 0.7]) {
    const s = summarize([v, v, v]);
    assert.equal(s.sd, 0); assert.equal(s.ci95, null); assert.equal(s.mean, v);
  }
  // A constant metric next to a varying one must not get a sliver interval either.
  const p = summarizePoint([run(0, { c: 0.1, v: 1 }), run(1, { c: 0.1, v: 2 }), run(2, { c: 0.1, v: 4 })]);
  assert.equal(p.seedInsensitive, false);
  assert.equal(p.metrics.c.sd, 0); assert.equal(p.metrics.c.ci95, null);
  assert.ok(Array.isArray(p.metrics.v.ci95));
  const q = summarizePoint([run(0, { c: 0.7, v: 1 }), run(1, { c: 0.7, v: 2 }), run(2, { c: 0.7, v: 4 })]);
  assert.equal(q.metrics.c.sd, 0); assert.equal(q.metrics.c.ci95, null);
});

test("a failed rerun is visible through rerunStatus", () => {
  const failed = summarizePoint([run(0, { a: 1 }), { ...run(0, {}), rerun: 1, status: "failed" }]);
  assert.equal(failed.rerunStatus, "failed"); assert.equal(failed.reproducible, null);
  assert.equal(failed.n, 1); assert.equal(failed.failed, 0);
  assert.equal(summarizePoint([run(0, { a: 1 })]).rerunStatus, null);
  const ok = summarizePoint([run(0, { a: 1 }), { ...run(0, { a: 1 }), rerun: 1 }]);
  assert.equal(ok.rerunStatus, "done"); assert.equal(ok.reproducible, true);
});

test("the core CLI hash is part of the code version only when a run has one", () => {
  const plain = { provenance: { source_sha256: "s", native_core_sha256: null } };
  assert.deepEqual(runVersion(plain), { source_sha256: "s", native_core_sha256: null });
  const withCli = { provenance: { source_sha256: "s", native_core_sha256: null, core_cli_sha256: "c1" } };
  assert.deepEqual(runVersion(withCli), { source_sha256: "s", native_core_sha256: null, core_cli_sha256: "c1" });
  const other = { provenance: { source_sha256: "s", native_core_sha256: null, core_cli_sha256: "c2" } };
  assert.equal(distinctVersions([plain, withCli, other, withCli]).length, 3);
  assert.equal(distinctVersions([plain, { provenance: { source_sha256: "s", native_core_sha256: null, core_cli_sha256: null } }]).length, 1);
});

// --- paired differences against a control design point (UI-1 task 4) ---------------------------------------------

const seeded = (point, seed, metricMap, extra = {}) => ({ ...run(0, metricMap), design_point: point, seed, replicate: seed, ...extra });

test("paired differences match a hand calculation: mean, sample sd and the t interval of the differences", () => {
  // Control point 0 and point 1 share seeds 1..4. d = [2, 3, 1, 4]: mean 2.5, sd sqrt(5/3), t(0.975, 3) = 3.182.
  const base = [10, 12, 11, 15], other = [12, 15, 12, 19];
  const runs = [
    ...base.map((v, i) => seeded(0, i + 1, { a: v })),
    ...other.map((v, i) => seeded(1, i + 1, { a: v })),
  ];
  const result = pairedDifferences(runs, [0, 1], 0);
  assert.equal(result.baseline, 0);
  assert.deepEqual(result.points.map(p => p.design_point), [1]); // the control is not compared with itself
  const a = result.points[0].metrics.a;
  assert.equal(a.n, 4);
  assert.equal(a.mean, 2.5);
  assert.ok(Math.abs(a.sd - Math.sqrt(5 / 3)) < 1e-12);
  const half = 3.182 * Math.sqrt(5 / 3) / 2;
  assert.ok(Math.abs(a.ci95[0] - (2.5 - half)) < 1e-9 && Math.abs(a.ci95[1] - (2.5 + half)) < 1e-9, a.ci95.join());
  assert.deepEqual([a.min, a.max], [1, 4]);
});

test("pairs are matched by seed, not by order; unmatched, failed, rerun and metric-less runs are left out", () => {
  const runs = [
    seeded(0, 1, { a: 1 }), seeded(0, 2, { a: 2 }), seeded(0, 3, { a: 3 }), seeded(0, 4, { a: 4 }, { status: "failed" }),
    // point 1 lists the seeds in another order, lacks seed 3 and has an extra seed 9 the control never ran
    seeded(1, 2, { a: 12 }), seeded(1, 1, { a: 11 }), seeded(1, 9, { a: 99 }), seeded(1, 4, { a: 14 }),
    seeded(1, 1, { a: 1000 }, { rerun: 1 }),
  ];
  const a = pairedDifferences(runs, [0, 1], 0).points[0].metrics.a;
  assert.equal(a.n, 2);            // seeds 1 and 2 only
  assert.equal(a.mean, 10);        // (11-1 + 12-2) / 2
  assert.equal(a.sd, 0);           // both differences are 10
  assert.equal(a.ci95, null);      // zero spread, like summarize()
});

test("fewer than two pairs give no interval", () => {
  const one = pairedDifferences([seeded(0, 1, { a: 1 }), seeded(1, 1, { a: 4 })], [0, 1], 0).points[0].metrics.a;
  assert.equal(one.n, 1); assert.equal(one.mean, 3); assert.equal(one.ci95, null); assert.equal(one.sd, null);
  // A metric the control never produced has no pairs at all and is not listed.
  const none = pairedDifferences([seeded(0, 1, { a: 1 }), seeded(1, 1, { b: 4 })], [0, 1], 0).points[0].metrics;
  assert.deepEqual(none, {});
});

test("a pair of points that mixes code versions gets no interval", () => {
  const v = sha => ({ provenance: { source_sha256: sha, native_core_sha256: null } });
  const runs = [seeded(0, 1, { a: 1 }, v("s1")), seeded(0, 2, { a: 2 }, v("s1")), seeded(0, 3, { a: 3 }, v("s1")),
    seeded(1, 1, { a: 2 }, v("s1")), seeded(1, 2, { a: 4 }, v("s1")), seeded(1, 3, { a: 7 }, v("s2"))];
  const result = pairedDifferences(runs, [0, 1], 0);
  assert.equal(result.points[0].mixedVersions, true);
  assert.equal(result.points[0].metrics.a.ci95, null);
  assert.equal(result.points[0].metrics.a.n, 3);
});

test("targets without a seed pair by replicate; an unknown control is an error", () => {
  const plain = (point, value) => ({ ...run(0, { a: value }), design_point: point, seed: null });
  const result = pairedDifferences([plain(0, 5), plain(1, 8)], [0, 1], 0);
  assert.equal(result.points[0].metrics.a.mean, 3);
  assert.throws(() => pairedDifferences([plain(0, 5)], [0, 1], 7), /基準/);
});

test("the unit and source of the metric come along, and every other point is compared", () => {
  const withUnit = (point, seed, value) => ({ ...seeded(point, seed, {}), metrics: [{ name: "a", value, unit: "m/s", source: "sandbox" }] });
  const runs = [withUnit(0, 1, 1), withUnit(0, 2, 2), withUnit(1, 1, 2), withUnit(1, 2, 4), withUnit(2, 1, 0), withUnit(2, 2, 1)];
  const result = pairedDifferences(runs, [0, 1, 2], 0);
  assert.deepEqual(result.points.map(p => p.design_point), [1, 2]);
  assert.equal(result.points[0].metrics.a.unit, "m/s"); assert.equal(result.points[0].metrics.a.source, "sandbox");
  assert.equal(result.points[1].metrics.a.mean, -1);
});
