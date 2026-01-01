// Replicate statistics for experiment points: sample sd and a Student-t 95% interval.

// Two-sided 95% t quantiles for df 1..30, then the sparse rows 40/60/120/inf.
const T_SMALL = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
  2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
];
const T_SPARSE = [[40, 2.021], [60, 2.000], [120, 1.980]];
const T_INFINITE = 1.960;

// Between listed rows use the nearest lower df: its quantile is larger, so the interval errs wide.
export function tQuantile975(df) {
  if (df === Infinity) return T_INFINITE;
  if (!(df >= 1)) return T_SMALL[0];
  if (df < 31) return T_SMALL[Math.floor(df) - 1];
  let q = T_SMALL[29];
  for (const [rowDf, value] of T_SPARSE) {
    if (df >= rowDf) q = value;
  }
  return q;
}

export function summarize(values) {
  const xs = (values ?? []).filter((v) => Number.isFinite(v));
  const n = xs.length;
  if (n === 0) return { n: 0, mean: null, sd: null, ci95: null, min: null, max: null };
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  if (n < 2) return { n, mean: xs[0], sd: null, ci95: null, min, max };
  // Identical values must give sd 0 exactly; sum/n and the squared deviations carry float noise
  // (0.1 x3 gives sd ~1.7e-17), which would otherwise produce a sliver interval.
  if (min === max) return { n, mean: min, sd: 0, ci95: null, min, max };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  const half = tQuantile975(n - 1) * sd / Math.sqrt(n);
  return { n, mean, sd, ci95: [mean - half, mean + half], min, max };
}

// The code version of a run: its simulation source hash, its native core hash and, when it ran on the C++ CLI, that binary's hash (null when the JavaScript core
// ran). A run without a source hash (one that never started, or whose fingerprint failed) has no known version and
// adds none, so unstarted cancelled or interrupted records do not make an experiment look changed.
export function runVersion(run) {
  const source = run?.provenance?.source_sha256;
  if (typeof source !== "string" || !source) return null;
  const native = run.provenance.native_core_sha256;
  const cli = run.provenance.core_cli_sha256;
  // The core CLI joins the version only when a run has one, so records of the JS core and older records keep their shape.
  return { source_sha256: source, native_core_sha256: typeof native === "string" && native ? native : null,
    ...(typeof cli === "string" && cli ? { core_cli_sha256: cli } : {}) };
}

export const versionKey = version => `${version.source_sha256}\0${version.native_core_sha256 ?? ""}\0${version.core_cli_sha256 ?? ""}`;

// Distinct code versions of the runs, in first-seen order.
export function distinctVersions(runs) {
  const seen = new Map();
  for (const run of runs ?? []) {
    const version = runVersion(run);
    if (version && !seen.has(versionKey(version))) seen.set(versionKey(version), version);
  }
  return [...seen.values()];
}

function metricMap(run) {
  const map = new Map();
  for (const m of run?.metrics ?? []) map.set(m.name, m.value);
  return map;
}

function sameMetrics(a, b) {
  const ma = metricMap(a);
  const mb = metricMap(b);
  if (ma.size !== mb.size) return false;
  for (const [name, value] of ma) {
    if (!mb.has(name) || !Object.is(mb.get(name), value)) return false;
  }
  return true;
}

function replayHashes(run) {
  return (run?.outputs ?? []).filter((o) => o.kind === "replay").map((o) => o.sha256).sort();
}

export function summarizePoint(runs) {
  const all = runs ?? [];
  const originals = all.filter((r) => r.rerun !== 1);
  const counted = originals.filter((r) => r.status === "done");
  const countStatus = (status) => originals.filter((r) => r.status === status).length;

  const byName = new Map();
  for (const r of counted) {
    for (const m of r.metrics ?? []) {
      if (!byName.has(m.name)) byName.set(m.name, { values: [], unit: m.unit ?? null, source: m.source ?? null });
      byName.get(m.name).values.push(m.value);
    }
  }

  // Replicates exist, yet every metric has the same value in all of them. Needs at least one metric seen twice,
  // or there is nothing to compare.
  const entries = [...byName.values()];
  const metricsIdentical = counted.length >= 2
    && entries.some((e) => e.values.length >= 2)
    && entries.every((e) => e.values.every((v) => Object.is(v, e.values[0])));
  // Ruling R17: "seed-insensitive" also needs the replays to be identical; equal counts over different trajectories
  // are not insensitivity. Runs without a replay output (stdout-only reports) have nothing to compare and are skipped.
  const replayed = counted.map(replayHashes).filter((hashes) => hashes.length).map((hashes) => hashes.join(","));
  const outputsAgree = replayed.every((hashes) => hashes === replayed[0]);
  const seedInsensitive = metricsIdentical && outputsAgree;
  const metricsSeedInsensitive = metricsIdentical && !outputsAgree;

  // Ruling R16: an interval over runs of different code versions estimates no single model's variance.
  const mixedVersions = distinctVersions(counted).length > 1;

  const metrics = {};
  for (const [name, e] of byName) {
    const s = summarize(e.values);
    metrics[name] = { ...s, ci95: seedInsensitive || mixedVersions ? null : s.ci95, unit: e.unit, source: e.source };
  }

  // Reproducibility compares the original replicate 0 against its rerun; both must have finished.
  const original = counted.find((r) => r.replicate === 0);
  const rerunRecord = all.find((r) => r.rerun === 1 && r.replicate === 0) ?? all.find((r) => r.rerun === 1);
  // Reported so a failed rerun is not mistaken for "no rerun requested" (both leave reproducible null).
  const rerunStatus = rerunRecord?.status ?? null;
  const rerun = rerunRecord?.status === "done" ? rerunRecord : null;
  let reproducible = null;
  let outputsIdentical = null;
  if (original && rerun) {
    reproducible = sameMetrics(original, rerun);
    const ha = replayHashes(original);
    const hb = replayHashes(rerun);
    if (ha.length || hb.length) {
      outputsIdentical = ha.length === hb.length && ha.every((h, i) => h === hb[i]);
    }
  }


  return {
    n: counted.length,
    failed: countStatus("failed"),
    timeout: countStatus("timeout"),
    cancelled: countStatus("cancelled"),
    interrupted: countStatus("interrupted"),
    metrics,
    seedInsensitive,
    metricsSeedInsensitive,
    mixedVersions,
    rerunStatus,
    reproducible,
    outputsIdentical,
    // Every code version among the point's runs, for display; mixedVersions looks only at the counted runs.
    versions: distinctVersions(all),
  };
}

// Paired differences against a control design point. Every design point of an experiment runs the same seed list (common
// random numbers), so the run of point P with seed k is paired with the control's run with seed k: d = x(P) - x(control). The
// differences are summarised like replicates: sample sd and a Student-t interval on their mean, none for fewer than two pairs,
// zero spread, or a pair of points whose runs mix code versions. Targets without a seed pair by replicate index. Only runs
// that are done and not reruns take part, and only for metrics both runs have.
export function pairedDifferences(runs, pointIds, baseline) {
  if (!pointIds.includes(baseline)) throw new Error(`找不到基準設計點 ${baseline}。`);
  const usable = (runs ?? []).filter((r) => r.status === "done" && r.rerun !== 1);
  const pairKey = (r) => (Number.isFinite(r.seed) ? `seed:${r.seed}` : `replicate:${r.replicate}`);
  const indexed = (point) => {
    const map = new Map();
    for (const r of usable) if (r.design_point === point && !map.has(pairKey(r))) map.set(pairKey(r), r);
    return map;
  };
  const control = indexed(baseline);
  const controlVersions = distinctVersions([...control.values()]);
  const points = [];
  for (const point of pointIds) {
    if (point === baseline) continue;
    const mine = indexed(point);
    const versions = [...controlVersions, ...distinctVersions([...mine.values()])];
    const mixedVersions = new Set(versions.map(versionKey)).size > 1;
    const byName = new Map();
    for (const [key, run] of mine) {
      const other = control.get(key);
      if (!other) continue;
      const controlValues = new Map((other.metrics ?? []).map((m) => [m.name, m.value]));
      for (const m of run.metrics ?? []) {
        if (!controlValues.has(m.name) || !Number.isFinite(m.value) || !Number.isFinite(controlValues.get(m.name))) continue;
        if (!byName.has(m.name)) byName.set(m.name, { diffs: [], unit: m.unit ?? null, source: m.source ?? null });
        byName.get(m.name).diffs.push(m.value - controlValues.get(m.name));
      }
    }
    const metrics = {};
    for (const [name, e] of byName) {
      const s = summarize(e.diffs);
      metrics[name] = { ...s, ci95: mixedVersions ? null : s.ci95, unit: e.unit, source: e.source };
    }
    points.push({ design_point: point, mixedVersions, metrics });
  }
  return { baseline, points };
}
