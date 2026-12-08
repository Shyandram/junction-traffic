// v0.8 T2 (register rows K-413a, K-413b, K-414, K-440, K-441): the C++ meso network against closed-form numbers that no engine
// produced (ctm-analytic.mjs). A failed check is a reported failure; tolerances are read from tolerances.json only (lock verified).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FD_K400, holeTicks, rankineHugoniot } from "./ctm-analytic.mjs";
import { holeReturn, departureRate, ledger, queueOccupancies, saturatedDischarge, tailSpeed } from "./meso-measure.mjs";
import { requestTimes } from "./meso-scenario-expected.mjs";
import { chainCase, mesoCase } from "./meso-synthetic-cases.mjs";
import { mesoCli, runCpp } from "./meso-cpp.mjs";

const tolerancesText = readFileSync(new URL("./tolerances.json", import.meta.url));
const lock = JSON.parse(readFileSync(new URL("./tolerance-lock.json", import.meta.url), "utf8"));
const tol = JSON.parse(tolerancesText);
const skip = mesoCli() ? false : "JUNCTION_MESO_CLI is not set";
const C = FD_K400.capacity_veh_per_s_lane;
const rel = (measured, expected) => Math.abs(measured - expected) / Math.abs(expected);
const trips = (section, rate, end_s, dt_s, route_id = "r1") => requestTimes(rate, end_s, dt_s).map((t, i) => ({ id: `${section}-${String(i + 1).padStart(5, "0")}`, route_id, request_s: t }));

// K-440 H1: src (100 m) -> M (500 m, last section, red until the 300 s phase 0 of a 400 s cycle).
const holeCase = (dt_s) => chainCase({
  id: "v08-H1", dt_s, duration_s: 450,
  sections: [["src", 100, 1, ["M"], true], ["M", 500, 1, []]], routes: [{ id: "r1", sections: ["src", "M"] }],
  trips: trips("src", 1.5 * C, 200, dt_s), signals: [{ section_id: "M", cycle_s: 400, green_s: 100, start_in_cycle_s: 100 }],
});
const holeJudgement = (run, dt_s) => {
  const measured = holeReturn(run.trace, "M");
  const expected = holeTicks(500, FD_K400, dt_s);
  return { measured, expected, pass: measured.delay_ticks !== null && Math.abs(measured.delay_ticks - expected) <= tol.hole_return.delay_diff_ticks };
};

// K-413b on S1 (K-440: dt 0.01, 900 s). Prediction from the closed form only.
// K-442: the holes-off control runs 1200 s (the end of the demand) so that its tail can be measured at all.
const s1Tail = (holesOff = false) => {
  const meso = mesoCase("S1", { dt_s: tol.parity.fine_dt_s, duration_s: holesOff ? 1200 : 900 });
  const run = runCpp(meso, { trace: true, holesOff });
  assert.equal(run.status, 0, run.stderr);
  const lambda = 1.5 * C;
  const predicted = rankineHugoniot(lambda, C, FD_K400, { lanes: 2 });
  const rows = [["A4", -250], ["A3", -750], ["A2", -1250]].map(([id, centre_m]) => ({
    id, centre_m, threshold: queueOccupancies({ lanes: 2, length_m: 500, q_in: lambda, q_b: C, fraction: tol.queue_tail.crossing_fraction }).threshold,
  }));
  const measured = tailSpeed(run.trace, rows);
  const upstream = queueOccupancies({ lanes: 2, length_m: 500, q_in: lambda, q_b: C, fraction: tol.queue_tail.crossing_fraction });
  return { run, predicted, measured, discharge: saturatedDischarge(run.trace, { upstream: "A4", threshold: upstream.threshold, bottleneck: "B" }), meso };
};
const tailPass = ({ measured, predicted }) => measured.speed_mps !== null && rel(measured.speed_mps, predicted) <= tol.queue_tail.rel_tol;
const dischargePass = ({ discharge }) => discharge.rate_veh_per_s !== null && rel(discharge.rate_veh_per_s, C) <= tol.queue_tail.discharge_rel_tol;

test("v08 meso-cpp analytic: the tolerance file still has the locked hash", () => {
  assert.equal(createHash("sha256").update(tolerancesText).digest("hex"), lock.sha256);
  assert.ok(tol.queue_tail.min_sections >= 3 && tol.queue_tail.cases.includes("S1"));
});

test("v08 meso-cpp analytic: the hole-return delay equals hole_ticks", { skip }, () => {
  for (const dt_s of [tol.parity.fine_dt_s, tol.parity.parity_dt_s]) {
    const run = runCpp(holeCase(dt_s), { trace: true });
    assert.equal(run.status, 0, run.stderr);
    const { measured, expected, pass } = holeJudgement(run, dt_s);
    assert.equal(expected, dt_s === 0.01 ? 6667 : 667, "the independent formula gives the registered tick counts");
    assert.equal(measured.release_tick, 300 / dt_s, "the first release is the start of the green phase");
    assert.equal(measured.occupancy_before, Math.floor(500 * FD_K400.k_j_veh_per_m_lane), "M is full (storage 66) just before the release");
    assert.ok(pass, `delay ${measured.delay_ticks} ticks, expected ${expected} (dt ${dt_s})`);
  }
});

test("v08 meso-cpp analytic: on S1 the queue tail speed, measured from the occupancy trace over at least three sections, matches the Rankine-Hugoniot prediction of ctm-analytic.mjs within the registered tolerance", { skip }, () => {
  const result = s1Tail();
  assert.ok(result.measured.points.length >= tol.queue_tail.min_sections);
  console.log(`S1 tail speed measured ${result.measured.speed_mps} m/s, predicted ${result.predicted} m/s, relative difference ${rel(result.measured.speed_mps, result.predicted)}`);
  assert.ok(tailPass(result), `measured ${result.measured.speed_mps}, predicted ${result.predicted}`);
});

test("v08 meso-cpp analytic negative control: with --holes off both the hole-return delay test and the tail-speed test fail", { skip }, () => {
  const run = runCpp(holeCase(tol.parity.fine_dt_s), { trace: true, holesOff: true });
  assert.equal(run.status, 0, run.stderr);
  const hole = holeJudgement(run, tol.parity.fine_dt_s);
  assert.equal(hole.measured.delay_ticks, tol.hole_return.holes_off_delay_ticks, "without holes the space returns in the same tick");
  assert.equal(hole.pass, false, "the hole-return judgement must fail without holes");
  const tail = s1Tail(true);
  console.log(`holes off: tail speed measured ${tail.measured.speed_mps} m/s, predicted ${tail.predicted} m/s`);
  assert.equal(tailPass(tail), false, "the tail-speed judgement must fail without holes");
});

test("v08 meso-cpp analytic: the discharge rate at the S1 bottleneck B equals the capacity C within the registered tolerance", { skip }, () => {
  const result = s1Tail();
  console.log(`S1 discharge ${result.discharge.rate_veh_per_s} veh/s over ${result.discharge.window_s} s, C ${C}`);
  assert.ok(dischargePass(result), `rate ${result.discharge.rate_veh_per_s} against C ${C}`);
});

test("v08 meso-cpp analytic: storage and capacity scale with the number of lanes (S5): a 3-lane section holds 1.5 times the vehicles of a 2-lane section of the same length", { skip }, () => {
  const dt_s = tol.parity.fine_dt_s;
  const pair = (lanes, red) => [[`src${lanes}`, 100, lanes, [`X${lanes}`], true], [`X${lanes}`, 300, lanes, []], red];
  const build = (id, signals, end_s, duration_s) => chainCase({
    id, dt_s, duration_s,
    sections: [...pair(2).slice(0, 2), ...pair(3).slice(0, 2)],
    routes: [{ id: "r2", sections: ["src2", "X2"] }, { id: "r3", sections: ["src3", "X3"] }],
    trips: [...trips("src2", 2.5 * 2 * C, end_s, dt_s, "r2"), ...trips("src3", 2.5 * 3 * C, end_s, dt_s, "r3")], signals,
  });
  // L2: both exits red all the time; the sections fill to their storage.
  const red = ["X2", "X3"].map((section_id) => ({ section_id, cycle_s: 3600, green_s: 0, start_in_cycle_s: 1 }));
  const filled = runCpp(build("v08-L2", red, 100, 600), { trace: true });
  assert.equal(filled.status, 0, filled.stderr);
  const peak = (id) => Math.max(...filled.trace.occupancy.map((row) => row[filled.trace.sections.indexOf(id)]));
  assert.equal(peak("X2"), Math.round(300 / 7.5 * 2));
  assert.equal(peak("X3"), Math.round(300 / 7.5 * 3));
  assert.equal(peak("X3") / peak("X2"), 1.5);
  // L3: free exits; each section releases lanes x C (2 per cent registered for the discharge).
  const free = runCpp(build("v08-L3", [], 200, 400), { trace: true });
  assert.equal(free.status, 0, free.stderr);
  for (const lanes of [2, 3]) {
    const { rate_veh_per_s } = departureRate(free.trace, `X${lanes}`);
    assert.ok(rel(rate_veh_per_s, lanes * C) <= tol.queue_tail.discharge_rel_tol, `X${lanes}: ${rate_veh_per_s} against ${lanes * C}`);
  }
  // S5 itself: the 2-lane bottleneck T2 takes 2 C while T1 (3 lanes) is queued.
  // K-442: analytic runs use dt 0.01 (K-401), 1500 s.
  const s5 = runCpp(mesoCase("S5", { dt_s: tol.parity.fine_dt_s, duration_s: 1500 }), { trace: true });
  assert.equal(s5.status, 0, s5.stderr);
  const lambda = 2.5 * C;
  const t1 = queueOccupancies({ lanes: 3, length_m: 1500, q_in: lambda, q_b: 2 * C, fraction: tol.queue_tail.crossing_fraction });
  const discharge = saturatedDischarge(s5.trace, { upstream: "T1", threshold: t1.threshold, bottleneck: "T2" });
  console.log(`S5 bottleneck discharge ${discharge.rate_veh_per_s} veh/s against 2C = ${2 * C}`);
  assert.ok(rel(discharge.rate_veh_per_s, 2 * C) <= tol.queue_tail.discharge_rel_tol);
});

test("v08 meso-cpp analytic: the vehicle ledger (requested = pending + in sections + departed) holds at every tick of S1 to S5", { skip }, () => {
  for (const id of ["S1", "S2", "S3", "S4", "S5"]) {
    const meso = mesoCase(id, { dt_s: tol.parity.parity_dt_s });
    const run = runCpp(meso, { trace: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.run.conservation_violations, tol.conservation.integer_violations);
    const sources = meso.sections.filter((s) => s.external).map((s) => s.id);
    const result = ledger(run.trace, run.result.trips, run.result.series, sources);
    assert.equal(result.first_broken_tick, null, `${id}: ledger breaks at tick ${result.first_broken_tick}`);
    assert.ok(result.real_abs_error_veh <= tol.conservation.real_abs_veh, `${id}: real ledger error ${result.real_abs_error_veh}`);
  }
});
