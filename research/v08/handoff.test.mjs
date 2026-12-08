// v0.8 T7 (register rows K-413b, K-414, K-417, K-418, K-470 to K-473): CTM | meso | CTM hand-off through junction_macro_cli.
// Thresholds come from tolerances.json (lock verified) and the case inputs from handoff-inputs.json (hash verified); a failed
// check is a reported failure. The CLI cases need JUNCTION_MACRO_CLI; the judge unit tests do not.
import assert from "node:assert/strict";
import test from "node:test";

import { FD_K400, effectiveCapacity, rankineHugoniot } from "./ctm-analytic.mjs";
import {
  C_eff, buildCase, criticalDensityEff, inputs, lockedHashes, macroCli, noQueue, runHybrid, slope, tailWindows, tolerances,
} from "./handoff-measure.mjs";

const skip = macroCli() ? false : "JUNCTION_MACRO_CLI is not set";
const tol = tolerances;
const cache = new Map();
const run = (name, args = []) => {
  const key = `${name}|${args.join(" ")}`;
  if (!cache.has(key)) cache.set(key, runHybrid(buildCase(name), args));
  return cache.get(key);
};
const ok = (outcome) => {
  assert.equal(outcome.status, 0, outcome.stderr);
  return outcome.result;
};

// A synthetic result for the judge unit tests: 12 stations of 250 m, the queue tail passing the centres at `speed` (m/s, negative).
const syntheticResult = ({ speed, queueScale = 1 }) => {
  const q_in = C_eff;
  const q_b = tol.handoff.bottleneck_capacity * C_eff;
  const stations = Array.from({ length: 12 }, (_, i) => ({ segment: i < 4 ? "up" : i < 8 ? "mid" : "down", kind: i < 4 || i >= 8 ? "ctm" : "meso", from_m: i * 250, to_m: (i + 1) * 250 }));
  const free = (q_in / FD_K400.v_f_mps) * 250;
  const queue = (FD_K400.k_j_veh_per_m_lane - q_b / FD_K400.w_mps) * 250 * queueScale;
  const samples = [];
  for (let tick = 0; tick <= 3600 * 10; tick += 10) {
    const t = tick * 0.1;
    samples.push({ tick, occupancy: stations.map((s, i) => (t >= 120 + (3000 - (s.from_m + s.to_m) / 2) / -speed ? queue : free)) });
  }
  return { dt_s: 0.1, record_stride_ticks: 10, stations, samples };
};

test("v08 handoff: the tolerance file and the inputs file have the locked hashes", () => {
  assert.equal(lockedHashes.tolerances.actual, lockedHashes.tolerances.expected);
  assert.equal(lockedHashes.inputs.actual, lockedHashes.inputs.expected);
});

test("v08 handoff judge: the slope of a straight line is exact and a wave 20 percent off the prediction fails the bottleneck check", () => {
  assert.ok(Math.abs(slope([0, 1, 2, 3], [1, 3, 5, 7]) - 2) < 1e-12);
  const predicted = rankineHugoniot(C_eff, tol.handoff.bottleneck_capacity * C_eff, { ...FD_K400, capacity_veh_per_s_lane: C_eff, source: "t" });
  assert.ok(Math.abs(predicted + 2.5) < 1e-9);
  assert.equal(tailWindows(syntheticResult({ speed: predicted })).pass, true);
  assert.equal(tailWindows(syntheticResult({ speed: predicted * 1.2 })).pass, false);
  assert.equal(tailWindows(syntheticResult({ speed: predicted * 0.8 })).pass, false);
});

test("v08 handoff judge: the no-queue predicate fails on a CTM cell above k_c and on a meso bin above k_c, and passes on free flow", () => {
  const k_c = criticalDensityEff();
  const segments = (max) => [{ id: "up", kind: "ctm", max_cell_density: max }, { id: "mid", kind: "meso" }];
  const stations = [{ segment: "mid", kind: "meso", from_m: 0, to_m: 250 }];
  const samples = (occupancy) => Array.from({ length: 361 }, (_, i) => ({ tick: i * 10, occupancy: [occupancy] }));
  const base = { dt_s: 0.1, record_stride_ticks: 10, stations };
  assert.equal(noQueue({ ...base, report: { segments: segments(k_c) }, samples: samples(0.9 * k_c * 250) }).pass, true);
  assert.equal(noQueue({ ...base, report: { segments: segments(k_c * 1.01) }, samples: samples(0.9 * k_c * 250) }).pass, false);
  assert.equal(noQueue({ ...base, report: { segments: segments(k_c) }, samples: samples(1.1 * k_c * 250) }).pass, false);
});

test("v08 handoff: at 0.9 times the effective capacity no cell and no meso section exceeds the critical density anywhere on CTM|meso|CTM", { skip }, () => {
  const result = ok(run("no-queue-0.9C"));
  const verdict = noQueue(result);
  assert.deepEqual(verdict.violations, []);
  assert.equal(verdict.pass, true);
  assert.ok(result.report.segments.find((s) => s.kind === "meso").departure_ticks.length > 1500, "non-vacuous: vehicles crossed the whole chain");
});

test("v08 handoff bottleneck-0.8C: with the supply of the last CTM cell at 0.8 C and a demand of 1.1 C, the queue tail speed measured as in K-413b matches the Rankine-Hugoniot prediction within the registered tolerance, and the tail crosses the CTM boundary and the meso section", { skip }, () => {
  const result = ok(run("bottleneck-0.8C"));
  const verdict = tailWindows(result);
  assert.ok(Math.abs(verdict.predicted + 2.5) < 1e-9, `prediction ${verdict.predicted}`);
  assert.equal(verdict.allCrossed, true, JSON.stringify(verdict.crossing));
  assert.equal(verdict.upstreamIncreasing, true);
  assert.deepEqual([...verdict.crossesKinds].sort(), ["ctm", "meso"]);
  assert.equal(verdict.windowsPass, true, `worst relative error ${verdict.worstRel}: ${JSON.stringify(verdict.windows)}`);
  assert.equal(verdict.pass, true);
});

test("v08 handoff negative control meso-capacity-0.8C: with the meso capacity set to 0.8 C a queue appears at the meso entrance at 0.9 C demand", { skip }, () => {
  const result = ok(run("meso-capacity-0.8C"));
  assert.ok(result.report.meso_capacity_veh_per_s < 0.9 * C_eff, "the meso side is below the demand");
  const verdict = noQueue(result);
  assert.equal(verdict.pass, false, "the no-queue predicate must fail on the negative control");
  assert.ok(verdict.violations.some((v) => v.kind === "ctm-cell" && v.where === "up"), `the queue is on the CTM above the meso entrance: ${JSON.stringify(verdict.violations)}`);
  assert.ok(result.report.segments.find((s) => s.id === "up").first_tick_above_report > 0);
  // The bottleneck judge is a different check on a different input: on this run (no downstream limit) it must not find the predicted wave.
  assert.equal(tailWindows(result).pass, false);
});

test("v08 handoff: the effective capacity of the meso section after rounding is reported together with the nominal one, and the report states the ratio", { skip }, () => {
  const report = ok(run("no-queue-0.9C")).report;
  const expected = effectiveCapacity(FD_K400, inputs.geometry.lanes, tol.ctm_time.dt_handoff_s);
  assert.equal(report.nominal_capacity_veh_per_s, expected.nominal_veh_per_s);
  assert.ok(Math.abs(report.effective_capacity_veh_per_s - expected.effective_veh_per_s) < 1e-15);
  assert.ok(Math.abs(report.effective_over_nominal - expected.ratio) < 1e-12);
  assert.ok(report.effective_over_nominal < 1 && report.effective_over_nominal > 0.98);
  assert.equal(report.ctm_capacity_veh_per_s, report.effective_capacity_veh_per_s);
});

test("v08 handoff: the integer ledger (requested = in CTM + in meso + completed) and the real ledger hold at every step, and the two agree", { skip }, () => {
  for (const name of ["no-queue-0.9C", "bottleneck-0.8C", "meso-capacity-0.8C", "swapped-0.9C", "rounding-mismatch"]) {
    // The CLI checks every tick and stops with exit code 3 at the first break (status 0 means zero violations).
    const result = ok(run(name));
    const { report } = result;
    assert.ok(report.max_real_ledger_error_veh <= tol.conservation.real_abs_veh, `${name}: real ledger ${report.max_real_ledger_error_veh}`);
    assert.ok(report.min_residual_veh >= -inputs.ports.epsilon_veh && report.max_residual_veh < 1, `${name}: residual`);
    assert.ok(report.min_buffer_veh >= -inputs.ports.epsilon_veh && report.max_buffer_veh < 2, `${name}: buffer`);
    for (const segment of report.segments.filter((s) => s.kind === "meso")) {
      // arrived = inside + departed holds exactly in the CLI; here the departures cannot exceed the arrivals and the part inside is bounded by the storage.
      assert.ok(segment.arrived >= segment.departure_ticks.length, `${name}: departures exceed arrivals`);
      assert.ok(segment.arrived - segment.departure_ticks.length <= 4 * Math.floor(FD_K400.k_j_veh_per_m_lane * inputs.geometry.station_m) + 2, `${name}: more vehicles inside than the storage`);
    }
  }
});

test("v08 handoff: no vehicle is lost or duplicated when a fractional CTM flow crosses into the meso section over 3600 s", { skip }, () => {
  const { report } = ok(run("no-queue-0.9C"));
  const meso = report.segments.find((s) => s.kind === "meso");
  // Whole vehicles are created only when the cumulative flow crosses an integer: arrived = crossed - residual, and the flow was fractional.
  assert.ok(Math.abs(meso.entry_crossed_veh - meso.entry_residual_veh - meso.arrived) < 1e-9);
  assert.ok(meso.entry_residual_veh >= -inputs.ports.epsilon_veh && meso.entry_residual_veh < 1);
  assert.ok(report.max_residual_veh > 0.5, "the flow per tick is a fraction of a vehicle");
  // The CLI rejects a departure that is not the oldest arrival, so ids are neither skipped nor repeated.
  assert.ok(meso.departure_ticks.every((tick, i) => i === 0 || tick > meso.departure_ticks[i - 1]));
  // Everything the meso released has been absorbed by the CTM below it, apart from the buffer: sink side total <= source side total.
  assert.ok(report.sink_total_veh <= report.source_total_veh);
});

test("v08 handoff: two runs give the same bytes; checkpoint at tick N and continue gives the same bytes as the uninterrupted run", { skip }, () => {
  const plain = run("bottleneck-0.8C");
  const again = runHybrid(buildCase("bottleneck-0.8C"));
  assert.equal(again.stdout, plain.stdout);
  const resumed = runHybrid(buildCase("bottleneck-0.8C"), ["--roundtrip-at", "13337"]);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.stdout, plain.stdout);
});

test("v08 handoff: swapping the order CTM|meso|CTM for meso|CTM|meso keeps the same ledger and the same no-false-queue result at 0.9 C", { skip }, () => {
  const a = ok(run("no-queue-0.9C"));
  const b = ok(run("swapped-0.9C"));
  assert.deepEqual(b.stations.map((s) => s.kind).join(), ["meso", "meso", "meso", "meso", "ctm", "ctm", "ctm", "ctm", "meso", "meso", "meso", "meso"].join());
  assert.equal(noQueue(b).pass, true, JSON.stringify(noQueue(b).violations));
  assert.equal(noQueue(a).pass, true);
  assert.ok(b.report.max_real_ledger_error_veh <= tol.conservation.real_abs_veh);
  assert.ok(Math.abs(b.report.source_total_veh - a.report.source_total_veh) < 1e-6, "same demand entered the chain");
});

test("v08 handoff: an invalid case is rejected at load with exit code 1 and an empty stdout", { skip }, () => {
  const good = buildCase("no-queue-0.9C", { steps: 10 });
  for (const bad of [
    { ...good, surprise: 1 },
    { ...good, segments: [good.segments[0], { ...good.segments[0], id: "other" }] },
    { ...good, segments: [{ kind: "ctm", id: "a", length_m: 1000 }, { kind: "meso", id: "b", length_m: 1100 }] },
    { ...good, source_veh_per_s: Number.NaN },
    { ...good, ctm_capacity: "half" },
  ]) {
    const outcome = runHybrid(bad);
    assert.equal(outcome.status, 1, JSON.stringify(bad).slice(0, 80));
    assert.equal(outcome.stdout, "");
  }
});

test("v08 handoff report-only rounding-mismatch (not judged): the CTM at the nominal capacity and a demand between the effective and the nominal one", { skip }, (t) => {
  const result = ok(run("rounding-mismatch"));
  const verdict = noQueue(result);
  t.diagnostic(JSON.stringify({ demand: result.report.source_total_veh / 3600, effective: C_eff, noQueuePass: verdict.pass, violations: verdict.violations.slice(0, 4), up_first_tick_above: result.report.segments[0].first_tick_above_report }));
  assert.ok(result.report.max_real_ledger_error_veh <= tol.conservation.real_abs_veh);
});
