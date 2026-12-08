import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { toTicks } from "../section-fd.mjs";
import {
  FD_K400, ceilTicks, criticalDensity, effectiveCapacity, flux, freeDensity, headwayTicks, holeTicks, kinks, queueDensity, rankineHugoniot,
  riemannCellAverages, riemannPieces, travelTicks,
} from "./ctm-analytic.mjs";

const C = FD_K400.capacity_veh_per_s_lane;

test("v08 analytic: the S1 Rankine-Hugoniot tail speed from the registered FD and the case rates is -1.98 m/s within 0.01", () => {
  // S1 (register K-432): demand 1.5 C into 2 lanes, bottleneck B discharges C over 1 lane.
  const speed = rankineHugoniot(1.5 * C, C, FD_K400, { lanes: 2 });
  assert.ok(Math.abs(speed - -1.98) <= 0.01, `got ${speed}`);
  // The lane count cancels when the flows are quoted per lane (0.4491 and 0.2994 veh/s/lane).
  assert.ok(Math.abs(rankineHugoniot(0.75 * C, 0.5 * C, FD_K400, { lanes: 1 }) - speed) < 1e-12);
  // It is not -w: the upstream state is far from the apex of the FD.
  assert.ok(Math.abs(speed) < FD_K400.w_mps / 3);
});

test("v08 analytic: the free-flow and queue densities satisfy the FD on both branches", () => {
  const q = 0.5 * C;
  assert.equal(freeDensity(q) * FD_K400.v_f_mps, q);
  assert.ok(Math.abs(queueDensity(q) - (FD_K400.k_j_veh_per_m_lane - q / FD_K400.w_mps)) < 1e-15);
  // The flow on the queue branch is w (k_j - k): recover q from the density.
  assert.ok(Math.abs(FD_K400.w_mps * (FD_K400.k_j_veh_per_m_lane - queueDensity(q)) - q) < 1e-15);
  // k_c = C / v_f = 23.95 veh/km/lane, and the capacity point lies on both branches' edge.
  assert.ok(Math.abs(1000 * criticalDensity() - 23.952) < 1e-3);
  assert.ok(Math.abs(freeDensity(C) - criticalDensity()) < 1e-15);
  // The congested branch at flow C lies right of k_c: the FD is a trapezoid (apex 0.769 > C).
  assert.ok(queueDensity(C) > criticalDensity());
  assert.equal(FD_K400.shape, "trapezoid");
  // Out of range flows are refused, not clamped.
  assert.throws(() => freeDensity(1.01 * C), /outside/);
  assert.throws(() => queueDensity(-0.1), /outside/);
});

test("v08 analytic: the speed is -w only at the apex of a triangular FD and the sign follows the flows", () => {
  const triangle = { ...FD_K400, capacity_veh_per_s_lane: (FD_K400.v_f_mps * FD_K400.w_mps * FD_K400.k_j_veh_per_m_lane) / (FD_K400.v_f_mps + FD_K400.w_mps), source: "apex" };
  const apex = triangle.capacity_veh_per_s_lane;
  assert.ok(Math.abs(rankineHugoniot(apex, 0.5 * apex, triangle) - -FD_K400.w_mps) < 1e-9);
  // A queue that discharges faster than it is fed shrinks: the tail moves downstream.
  assert.ok(rankineHugoniot(0.2 * C, 0.9 * C) > 0);
  assert.throws(() => rankineHugoniot(2.5 * C, C, FD_K400, { lanes: 2 }), /exceeds the capacity/);
  assert.throws(() => rankineHugoniot(C, 0, FD_K400), /positive/);
});

test("v08 analytic: the tick helpers restate research/section-fd.mjs rounding and report the effective capacity", () => {
  for (const seconds of [1.67, 1.22 / 2, 500 / 7.5, 500 / 25, 0.835, 1.67 / 3]) {
    for (const dt of [0.01, 0.1]) assert.equal(ceilTicks(seconds, dt), toTicks(seconds, dt));
  }
  // A 500 m section: hole return 66.67 s, free travel 20 s.
  assert.equal(holeTicks(500, FD_K400, 0.01), 6667);
  assert.equal(holeTicks(500, FD_K400, 0.1), 667);
  assert.equal(travelTicks(500, FD_K400, 0.01), 2000);
  // Headway: 1.67 s on one lane is exact at 0.01 s; two lanes round 0.835 s up to 0.84 s (99.4 % of C).
  assert.equal(headwayTicks(FD_K400, 1, 0.01), 167);
  assert.equal(headwayTicks(FD_K400, 2, 0.01), 84);
  const one = effectiveCapacity(FD_K400, 1, 0.1);
  assert.equal(headwayTicks(FD_K400, 1, 0.1), 17);
  assert.ok(Math.abs(one.ratio - 1.67 / 1.7) < 1e-12);
  assert.ok(Math.abs(effectiveCapacity(FD_K400, 2, 0.1).ratio - 0.835 / 0.9) < 1e-12);
  assert.ok(Math.abs(effectiveCapacity(FD_K400, 1, 0.01).ratio - 1) < 1e-12);
  assert.throws(() => ceilTicks(0, 0.1), /positive/);
});

// ---- Task 5: the C++ CTM link against the closed-form solutions above. Needs JUNCTION_MACRO_CLI (skipped when unset). ----

const here = dirname(fileURLToPath(import.meta.url));
const tolerancesText = readFileSync(join(here, "tolerances.json"), "utf8");
const lock = JSON.parse(readFileSync(join(here, "tolerance-lock.json"), "utf8"));
const tol = JSON.parse(tolerancesText);
const macroCli = process.env.JUNCTION_MACRO_CLI;
const cliTest = (name, body) => test(name, { skip: macroCli ? false : "JUNCTION_MACRO_CLI is not set" }, body);

const Vf = FD_K400.v_f_mps;
const Kj = FD_K400.k_j_veh_per_m_lane;
const { k_c: Kc } = kinks();
const fdJson = () => ({
  v_f_mps: FD_K400.v_f_mps, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: FD_K400.k_j_veh_per_m_lane,
  capacity_veh_per_s_lane: FD_K400.capacity_veh_per_s_lane,
});
// A case on the standalone grid of register K-418: dt 1.0 s, dx = v_f dt (CFL 1).
const dtStandalone = tol.ctm_time.dt_standalone_s;
const dxStandalone = tol.ctm_time.dx_over_vf_dt * Vf * dtStandalone;
const makeCase = ({ cells, steps, initial, inflow, outflow, dt = dtStandalone, dx = dxStandalone, stride = 1 }) => {
  const body = {
    schema: "junction-macro-case-v1", fd: fdJson(), link: { length_m: cells * dx, dx_m: dx, dt_s: dt },
    initial, steps, record_stride: stride,
  };
  if (inflow !== undefined) body.inflow_veh_per_s = inflow;
  if (outflow !== undefined) body.outflow_veh_per_s = outflow;
  return body;
};
const runCli = body => spawnSync(macroCli, ["case", "-"], { input: typeof body === "string" ? body : JSON.stringify(body), encoding: "utf8", maxBuffer: 1 << 28 });
const runOk = body => {
  const run = runCli(body);
  assert.equal(run.status, 0, `junction_macro_cli failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
};
const sum = values => values.reduce((total, value) => total + value, 0);
// Position (m) of the single upward crossing of `level` along the cell centres, linearly interpolated.
const crossing = (density, level, dx) => {
  for (let index = 0; index + 1 < density.length; index += 1) {
    if (density[index] < level && density[index + 1] >= level) {
      return (index + 0.5) * dx + ((level - density[index]) / (density[index + 1] - density[index])) * dx;
    }
  }
  return NaN;
};
const slope = (xs, ys) => {
  const mx = sum(xs) / xs.length;
  const my = sum(ys) / ys.length;
  return sum(xs.map((x, index) => (x - mx) * (ys[index] - my))) / sum(xs.map(x => (x - mx) ** 2));
};
const split = (cells, kLeft, kRight) => [{ to_m: (cells / 2) * dxStandalone, density_veh_per_m: kLeft }, { to_m: cells * dxStandalone, density_veh_per_m: kRight }];

test("v08 ctm: the tolerance file still matches its lock and the oracle matches the flux function", () => {
  assert.equal(createHash("sha256").update(tolerancesText).digest("hex"), lock.sha256);
  // Flux and kinks of the trapezoid, and a fan that is a staircase of contact waves.
  assert.equal(flux(Kc), C);
  assert.ok(Math.abs(flux(kinks().k_c2) - C) < 1e-15);
  const pieces = riemannPieces(Kj, 0);
  assert.deepEqual(pieces.map(piece => piece.k), [Kj, kinks().k_c2, Kc, 0]);
  assert.ok(Math.abs(pieces[0].xi_to - -FD_K400.w_mps) < 1e-12 && pieces[1].xi_to === 0 && Math.abs(pieces[2].xi_to - Vf) < 1e-12);
  // The exact solution conserves vehicles: the content between the waves equals the initial content plus the net boundary flux.
  const dx = 25, cells = 400, t = 60;
  const averages = riemannCellAverages({ kL: Kj, kR: 0, x0_m: cells * dx / 2, t_s: t, dx_m: dx, cells });
  assert.ok(Math.abs(sum(averages) * dx - (Kj * cells * dx / 2 + 0 - 0)) < 1e-9); // zero flux in, flux C out would need t large; here nothing leaves
});

cliTest("v08 ctm: a density step from free flow to congestion (shock) moves at the Rankine-Hugoniot speed within the registered tolerance", () => {
  const { min_cells, min_cell_times, left_flow_over_C, right_flow_over_C, rel_tol } = tol.ctm_shock;
  const cells = min_cells, steps = 2 * min_cell_times;
  const kLeft = freeDensity(left_flow_over_C * C), kRight = queueDensity(right_flow_over_C * C);
  const result = runOk(makeCase({ cells, steps, initial: split(cells, kLeft, kRight), inflow: left_flow_over_C * C, outflow: right_flow_over_C * C }));
  const level = (kLeft + kRight) / 2;
  const times = [], positions = [];
  for (const record of result.records) {
    times.push(record.t_s);
    positions.push(crossing(record.density, level, result.dx_m));
  }
  assert.ok(positions.every(Number.isFinite));
  const measured = slope(times, positions);
  const predicted = rankineHugoniot(left_flow_over_C * C, right_flow_over_C * C);
  const relative = Math.abs(measured - predicted) / Math.abs(predicted);
  console.log(`# shock: measured ${measured.toFixed(4)} m/s, predicted ${predicted.toFixed(4)} m/s, relative error ${(100 * relative).toFixed(3)} %`);
  assert.ok(relative <= rel_tol, `relative error ${relative}`);
  // The shock stays inside the link for the whole observation, so no boundary effect is in the number.
  assert.ok(positions[positions.length - 1] > 2 * result.dx_m);
});

cliTest("v08 ctm: a step from congestion to free flow (rarefaction fan) matches the analytic profile within the registered L1 error", () => {
  const { min_cells, min_cell_times, left_density_over_kj, right_density_over_kj, l1_over_kj } = tol.ctm_fan;
  const cells = min_cells, steps = 2 * min_cell_times;
  const kLeft = left_density_over_kj * Kj, kRight = right_density_over_kj * Kj;
  const result = runOk(makeCase({ cells, steps, initial: split(cells, kLeft, kRight), inflow: 0 }));
  let worst = 0, last = 0;
  for (const record of result.records) {
    const exact = riemannCellAverages({ kL: kLeft, kR: kRight, x0_m: (cells / 2) * result.dx_m, t_s: record.t_s, dx_m: result.dx_m, cells });
    const l1 = sum(record.density.map((value, index) => Math.abs(value - exact[index]))) / cells / Kj;
    worst = Math.max(worst, l1);
    last = l1;
  }
  console.log(`# fan: L1 over k_j, worst over all steps ${worst.toFixed(5)}, last step ${last.toFixed(5)} (limit ${l1_over_kj})`);
  assert.ok(worst <= l1_over_kj, `L1 ${worst}`);
});

cliTest("v08 ctm: negative control, the fan check fails against a frozen profile (no wave motion at all)", () => {
  const { min_cells, min_cell_times, left_density_over_kj, right_density_over_kj, l1_over_kj } = tol.ctm_fan;
  const cells = min_cells, steps = min_cell_times;
  const kLeft = left_density_over_kj * Kj, kRight = right_density_over_kj * Kj;
  const result = runOk(makeCase({ cells, steps, initial: split(cells, kLeft, kRight), inflow: 0 }));
  const last = result.records[result.records.length - 1];
  const exact = riemannCellAverages({ kL: kLeft, kR: kRight, x0_m: (cells / 2) * result.dx_m, t_s: 0, dx_m: result.dx_m, cells });
  const l1 = sum(last.density.map((value, index) => Math.abs(value - exact[index]))) / cells / Kj;
  console.log(`# fan negative control: L1 over k_j against the unmoved initial profile is ${l1.toFixed(5)}`);
  assert.ok(l1 > l1_over_kj, "the comparison can fail");
  // Informational: how sharp the gate is against a timing error of 50 percent in the wave positions.
  const late = riemannCellAverages({ kL: kLeft, kR: kRight, x0_m: (cells / 2) * result.dx_m, t_s: 1.5 * last.t_s, dx_m: result.dx_m, cells });
  console.log(`# fan gate sharpness: L1 over k_j against the profile at 1.5 t is ${(sum(last.density.map((value, index) => Math.abs(value - late[index]))) / cells / Kj).toFixed(5)}`);
});

cliTest("v08 ctm: a stationary shock (equal flux) stays within one cell", () => {
  const { min_cells, min_cell_times, stationary_flow_over_C, stationary_max_cells } = tol.ctm_shock;
  const cells = min_cells, steps = 2 * min_cell_times;
  const kLeft = freeDensity(stationary_flow_over_C * C), kRight = queueDensity(stationary_flow_over_C * C);
  const result = runOk(makeCase({ cells, steps, initial: split(cells, kLeft, kRight), inflow: stationary_flow_over_C * C, outflow: stationary_flow_over_C * C }));
  const x0 = (cells / 2) * result.dx_m;
  let drift = 0;
  for (const record of result.records) drift = Math.max(drift, Math.abs(crossing(record.density, (kLeft + kRight) / 2, result.dx_m) - x0));
  console.log(`# stationary shock: largest drift ${drift} m (limit ${stationary_max_cells} cell = ${result.dx_m} m)`);
  assert.ok(drift <= stationary_max_cells * result.dx_m);
});

// Cases that exercise every boundary and branch: shock, fan, a rough profile with a bottleneck, and over-demand.
const ledgerCases = () => {
  const cells = tol.ctm_shock.min_cells, steps = 2 * tol.ctm_shock.min_cell_times;
  const rough = [0.02, 0.11, 0.05, 0.13, 0.0, 0.09, 0.1, 0.03].map((density, index, all) => ({ to_m: ((index + 1) * cells / all.length) * dxStandalone, density_veh_per_m: density }));
  return {
    shock: makeCase({ cells, steps, initial: split(cells, freeDensity(0.8 * C), queueDensity(0.4 * C)), inflow: 0.8 * C, outflow: 0.4 * C }),
    fan: makeCase({ cells, steps, initial: split(cells, Kj, 0), inflow: 0 }),
    rough: makeCase({ cells, steps, initial: rough, inflow: 1.1 * C, outflow: 0.8 * C }),
    open: makeCase({ cells, steps, initial: split(cells, 0.03, 0.02), inflow: 0.3 * C }),
  };
};

cliTest("v08 ctm: the cell ledger equals N_in minus N_out within the registered vehicles at every step", () => {
  for (const [name, body] of Object.entries(ledgerCases())) {
    const result = runOk(body);
    const initialStored = sum(result.records[0].density) * result.dx_m;
    let worst = 0;
    for (const record of result.records) {
      worst = Math.max(worst, Math.abs(sum(record.density) * result.dx_m - (initialStored + record.n_in - record.n_out)));
    }
    console.log(`# ledger ${name}: worst residual ${worst.toExponential(3)} veh over ${result.records.length} records`);
    assert.ok(worst <= tol.conservation.real_abs_veh, `${name}: ${worst}`);
    assert.ok(Math.abs(result.records[0].n_in) === 0 && result.records[result.records.length - 1].n_in + result.records[result.records.length - 1].n_out > 0, `${name}: the case moves vehicles`);
  }
});

cliTest("v08 ctm: no cell density leaves [0, k_j]", () => {
  for (const [name, body] of Object.entries(ledgerCases())) {
    for (const record of runOk(body).records) {
      for (const value of record.density) assert.ok(value >= 0 && value <= Kj, `${name}: step ${record.step} has density ${value}`);
    }
  }
});

cliTest("v08 ctm: a link with dt larger than dx over v_f is rejected at load", () => {
  const cells = 40;
  const ok = makeCase({ cells, steps: 5, initial: split(cells, 0.01, 0.01) });
  assert.equal(runCli(ok).status, 0);
  // CFL just above the registered limit: dt scaled so that v_f dt / dx = 2 (the limit is cfl_reject_above).
  const dt = (2 * tol.ctm_time.cfl_reject_above * dxStandalone) / Vf;
  const bad = makeCase({ cells, steps: 5, initial: split(cells, 0.01, 0.01), dt });
  const run = runCli(bad);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /CFL/);
  assert.equal(run.stdout, "");
  // A smaller dt (CFL below 1) is a legal, more diffusive grid.
  assert.equal(runCli(makeCase({ cells, steps: 5, initial: split(cells, 0.01, 0.01), dt: dtStandalone / 2 })).status, 0);
});

cliTest("v08 ctm: with demand 0.9 C on a homogeneous link every cell stays at or below the critical density; with 1.1 C a queue grows from the downstream end", () => {
  const { no_queue_demand_over_C, no_queue_density, bottleneck_demand_over_C, bottleneck_capacity } = tol.handoff;
  const cells = tol.ctm_shock.min_cells, steps = 2 * cells;
  const free = runOk(makeCase({ cells, steps, initial: [{ to_m: cells * dxStandalone, density_veh_per_m: 0 }], inflow: no_queue_demand_over_C * C }));
  let peak = 0;
  for (const record of free.records) peak = Math.max(peak, ...record.density);
  console.log(`# 0.9 C: peak density ${peak} against k_c ${Kc}`);
  assert.ok(peak <= Kc + no_queue_density);
  assert.ok(peak >= 0.8 * Kc, "the demand is really carried (non-vacuous)");

  const jam = runOk(makeCase({ cells, steps, initial: [{ to_m: cells * dxStandalone, density_veh_per_m: 0 }], inflow: bottleneck_demand_over_C * C, outflow: bottleneck_capacity * C }));
  const onset = new Array(cells).fill(null);
  for (const record of jam.records) record.density.forEach((value, index) => { if (onset[index] === null && value > Kc + no_queue_density) onset[index] = record.step; });
  const queued = onset.map((step, index) => ({ step, index })).filter(entry => entry.step !== null);
  console.log(`# 1.1 C into 0.8 C: ${queued.length} cells queued, downstream onset ${onset[cells - 1]}, upstream-most onset ${queued.length ? queued[0].step : null} at cell ${queued.length ? queued[0].index : null}`);
  assert.ok(queued.length >= 10, "a queue of at least ten cells grows");
  assert.notEqual(onset[cells - 1], null, "the downstream cell queues");
  for (let index = cells - 1; index > queued[0].index; index -= 1) assert.ok(onset[index - 1] === null || onset[index - 1] >= onset[index], `cell ${index - 1} queues before ${index}`);
  assert.equal(queued[queued.length - 1].index, cells - 1);
});

cliTest("v08 ctm: two runs give the same bytes", () => {
  const body = ledgerCases().rough;
  const first = runCli(body), second = runCli(body);
  assert.equal(first.status, 0);
  assert.equal(first.stdout, second.stdout);
  assert.ok(first.stdout.length > 1000);
  // The stride option changes which steps are written, never the numbers: every k-th record equals the full run's record.
  const strided = JSON.parse(runCli({ ...body, record_stride: 10 }).stdout);
  const full = JSON.parse(first.stdout);
  for (const record of strided.records) assert.deepEqual(record, full.records[record.step]);
});

cliTest("v08 ctm: an unknown key or a non-finite parameter is rejected at load", () => {
  const cells = 40;
  const base = () => makeCase({ cells, steps: 5, initial: split(cells, 0.01, 0.02) });
  assert.equal(runCli(base()).status, 0);
  const rejects = (mutate, pattern) => {
    const body = base();
    mutate(body);
    const run = runCli(body);
    assert.notEqual(run.status, 0, JSON.stringify(body));
    assert.match(run.stderr, pattern);
    assert.equal(run.stdout, "");
  };
  rejects(body => { body.surprise = 1; }, /unknown key/);
  rejects(body => { body.fd.extra = 1; }, /unknown key/);
  rejects(body => { body.link.lane_count = 2; }, /unknown key/);
  rejects(body => { body.fd.v_f_mps = -1; }, /v_f_mps/);
  rejects(body => { body.link.dt_s = 0; }, /dt_s/);
  rejects(body => { body.steps = 0; }, /steps/);
  rejects(body => { body.fd.capacity_veh_per_s_lane = 0.9; }, /capacity/);
  rejects(body => { body.initial[0].density_veh_per_m = 2 * Kj; }, /density/);
  rejects(body => { body.initial[1].to_m += 3; }, /to_m/);
  rejects(body => { body.link.length_m += 3; }, /length_m/);
  rejects(body => { body.schema = "other"; }, /schema/);
  // Non-finite numbers cannot be written with JSON.stringify, so they are spliced in as text.
  for (const literal of ["1e999", "NaN", "Infinity", "-1e999"]) {
    const run = runCli(JSON.stringify(base()).replace(`"dt_s":${dtStandalone}`, `"dt_s":${literal}`));
    assert.notEqual(run.status, 0, literal);
    assert.equal(run.stdout, "");
  }
  assert.notEqual(runCli("{not json").status, 0);
  assert.notEqual(spawnSync(macroCli, ["case", "/nonexistent/case.json"], { encoding: "utf8" }).status, 0);
});
