// Benchmark comparison tool (v0.5 Task 4a): two runs of the same frozen benchmark, paired by seed, as differences with a Student-t p and a
// Holm-adjusted p. It reads the per-seed junction-result-v1 records, not the report (the report has panels, not per-seed values), and it
// outputs no rank, no score and no total (spec §6.3(c)). Before any difference it checks every version axis and refuses naming the first
// one that differs.
import { distinctVersions, pairedDifferences } from "../../studio/lab/stats.mjs";
import { holmAdjust, pairedTwoSidedP } from "./pvalue.mjs";

export const COMPARE_SCHEMA = "junction-bench-compare-v1";

export class BenchCompareError extends Error {
  constructor(code, message) { super(message); this.name = "BenchCompareError"; this.code = code; }
}

// The end reasons the v1 report counts as timeouts (port/report.mjs TIMEOUT_REASONS, not exported there).
const TIMEOUT_REASONS = new Set(["time_limit", "ego_blocked", "scenario_ended"]);
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const distinct = values => [...new Map(values.map(value => [JSON.stringify(value ?? null), value ?? null])).entries()]
  .sort(([a], [b]) => byCodeUnit(a, b)).map(([, value]) => value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function checkSide(side, label) {
  if (!side || !Array.isArray(side.records)) {
    throw new BenchCompareError("records_required", `${label} must be { report, records }: the comparison reads the per-seed records, a report alone has no per-seed values`);
  }
  for (const record of side.records) {
    if (!record?.benchmark) throw new BenchCompareError("records_required", `${label} has a record without a benchmark block`);
  }
  const planners = distinct(side.records.map(record => record.benchmark.planner));
  if (new Set(planners.map(planner => planner?.name)).size > 1) {
    throw new BenchCompareError("one_planner_per_side", `${label} has more than one planner (${planners.map(planner => planner?.name).join(", ")}); a side is one planner`);
  }
  return planners;
}

// Values of one field per key (scenario_id, or scenario_id and seed), failed records without the value left out.
function keyed(records, keyOf, valueOf) {
  const map = new Map();
  for (const record of records) {
    const value = valueOf(record);
    if (value === null || value === undefined) continue;
    const key = keyOf(record);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  }
  return map;
}

function versionAxes(a, b) {
  const scalar = (axis, pick) => ({ axis, kind: "scalar", a: distinct(a.map(pick)), b: distinct(b.map(pick)) });
  const perKey = (axis, keyOf, valueOf) => ({ axis, kind: "keyed", a: keyed(a, keyOf, valueOf), b: keyed(b, keyOf, valueOf) });
  const codeField = field => ({ axis: field, kind: "scalar", a: distinct(distinctVersions(a).map(version => version[field] ?? null)),
    b: distinct(distinctVersions(b).map(version => version[field] ?? null)) });
  return [
    scalar("suite_version", record => record.benchmark.suite_version),
    perKey("template_provenance_sha256", record => record.benchmark.scenario_id, record => record.benchmark.template_provenance_sha256),
    perKey("scenario_sha256", record => `${record.benchmark.scenario_id}\0${record.benchmark.seed}`, record => record.benchmark.hashes?.scenario_sha256),
    scalar("metric_version", record => record.benchmark.metric_version),
    scalar("splits_sha256", record => record.benchmark.splits_sha256),
    scalar("protocol_version", record => record.benchmark.protocol_version),
    codeField("source_sha256"), codeField("native_core_sha256"), codeField("core_cli_sha256"),
  ];
}

// The first axis on which the two sides differ, or null. A keyed axis compares only the keys both sides have.
function firstDifference(axes, a, b) {
  for (const entry of axes) {
    if (entry.kind === "scalar") {
      if (!same(entry.a, entry.b)) return { axis: entry.axis, a: entry.a, b: entry.b };
      continue;
    }
    for (const [key, valuesA] of entry.a) {
      const valuesB = entry.b.get(key);
      if (valuesB && !same([...valuesA].sort(byCodeUnit), [...valuesB].sort(byCodeUnit))) {
        const [scenarioId, seed] = key.split("\0");
        return { axis: entry.axis, a: { scenario_id: scenarioId, ...(seed === undefined ? {} : { seed: Number(seed) }), values: [...valuesA].sort(byCodeUnit) },
          b: { scenario_id: scenarioId, ...(seed === undefined ? {} : { seed: Number(seed) }), values: [...valuesB].sort(byCodeUnit) } };
      }
    }
  }
  // The versions of a run as a whole (source, core, CLI together), in case each field matches but the combinations do not.
  const keyOf = records => distinctVersions(records).map(version => JSON.stringify(version)).sort(byCodeUnit);
  return same(keyOf(a), keyOf(b)) ? null : { axis: "code", a: distinctVersions(a), b: distinctVersions(b) };
}

const isTimeout = record => TIMEOUT_REASONS.has(record.benchmark.end_reason);

// Metric values a pair may use: finite, and not structural_na in the record's own panel.
function usableMetrics(record) {
  const panel = new Map((record.benchmark.metrics ?? []).map(metric => [metric.name, metric]));
  return (record.metrics ?? []).filter(metric => Number.isFinite(metric.value) && panel.get(metric.name)?.calibration !== "structural_na"
    && (!panel.has(metric.name) || Number.isFinite(panel.get(metric.name).value)));
}

function asRun(record, designPoint) {
  return { ...record, design_point: designPoint, rerun: 0, status: "done", metrics: usableMetrics(record) };
}

function templateRow(id, recordsA, recordsB, baseline) {
  const pairable = records => records.filter(record => record.status !== "failed" && !isTimeout(record));
  const runs = [...pairable(recordsA).map(record => asRun(record, "A")), ...pairable(recordsB).map(record => asRun(record, "B"))];
  const seedsA = new Set(runs.filter(run => run.design_point === "A").map(run => run.seed));
  const nPairs = new Set(runs.filter(run => run.design_point === "B" && seedsA.has(run.seed)).map(run => run.seed)).size;
  const { points } = pairedDifferences(runs, ["A", "B"], baseline);
  const point = points[0];
  const names = Object.keys(point.metrics).sort(byCodeUnit);
  const ps = names.map(name => pairedTwoSidedP(point.metrics[name]));
  const adjusted = holmAdjust(ps);
  const metrics = {};
  names.forEach((name, index) => {
    const m = point.metrics[name];
    metrics[name] = { n: m.n, mean_diff: m.mean, sd: m.sd, ci95: m.ci95, p: ps[index], holm_p: adjusted[index], unit: m.unit };
  });
  return { id, n_pairs: nPairs, mixed_versions: point.mixedVersions, metrics };
}

// compareReports({ report, records }, { report, records }, { baseline = "A" }) -> junction-bench-compare-v1.
// A is the first side, B the second; the differences are x(other) - x(baseline), paired by seed within each template.
export function compareReports(a, b, { baseline = "A" } = {}) {
  if (baseline !== "A" && baseline !== "B") throw new BenchCompareError("bad_baseline", `baseline must be "A" or "B", got ${baseline}`);
  const plannerA = checkSide(a, "a"), plannerB = checkSide(b, "b");
  const axes = versionAxes(a.records, b.records);
  const refused = firstDifference(axes, a.records, b.records);
  const axisOut = Object.fromEntries(axes.map(entry => [entry.axis, entry.kind === "scalar"
    ? { a: entry.a, b: entry.b, equal: same(entry.a, entry.b) }
    : { keys_compared: [...entry.a.keys()].filter(key => entry.b.has(key)).length, equal: refused?.axis !== entry.axis }]));
  axisOut.planner = { a: plannerA, b: plannerB };
  const base = { schema: COMPARE_SCHEMA, baseline, axes: axisOut, refused };
  if (refused) return { ...base, templates: [], failures: { a: [], b: [] }, timeouts: { a: [], b: [] } };
  const order = [...new Set([...a.records, ...b.records].map(record => record.benchmark.scenario_id))];
  const of = (records, id) => records.filter(record => record.benchmark.scenario_id === id);
  return { ...base, templates: order.map(id => templateRow(id, of(a.records, id), of(b.records, id), baseline)),
    failures: { a: a.report?.failures ?? [], b: b.report?.failures ?? [] }, timeouts: { a: a.report?.timeouts ?? [], b: b.report?.timeouts ?? [] } };
}
