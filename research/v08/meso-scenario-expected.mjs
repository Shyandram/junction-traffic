// Scenario catalog S1..S6 of the v0.8 plan (register row K-432) and the closed-form expectations written down
// before any v0.8 run. The structural fields restate the plan's Task 1 table; the expectations are continuum
// (Rankine-Hugoniot, free-flow travel, nominal capacity C) first-order numbers, not model output: no network
// engine is run or imported. `research/v08/meso-scenario-catalog.json` is the output of buildCatalog().
import { FD_K400, criticalDensity, rankineHugoniot } from "./ctm-analytic.mjs";

const C = FD_K400.capacity_veh_per_s_lane;
const V = FD_K400.v_f_mps;
const KJ = FD_K400.k_j_veh_per_m_lane;
const DT_S = 0.01;
const SRC_M = 100;
const round6 = (x) => Number(x.toFixed(6));

// Row K-432 rule: the k-th request (k = 1, 2, ...) of a source with rate lambda is at round(k / lambda / dt) * dt,
// for as long as it is not later than the end of the demand.
export function requestTimes(lambda, end_s, dt_s = DT_S) {
  const out = [];
  for (let k = 1; ; k++) {
    const t = Math.round(k / lambda / dt_s) * dt_s;
    if (t > end_s + 1e-9) break;
    out.push(round6(t));
  }
  return out;
}

// Tail trajectory x(t) = speed (t - onset) (m, upstream negative, measured from the bottleneck entry) and the moment
// the last vehicle, still driving at v_f, meets it.
function tail({ onset_s, speed, lastArrivalAtBottleneck_s, distances }) {
  const down = Math.abs(speed);
  const meetT = (V * lastArrivalAtBottleneck_s - speed * onset_s) / (V - speed);
  return {
    speed_mps: round6(speed),
    onset_s: round6(onset_s),
    crossings_s: Object.fromEntries(Object.entries(distances).map(([id, d]) => [id, round6(onset_s + d / down)])),
    last_vehicle_joins_tail_s: round6(meetT),
    max_reach_m: round6(down * (meetT - onset_s)),
  };
}

const occupancy = (id, lanes, length_m, q_in, q_b) => {
  const free = (q_in / V) * length_m;
  const queue = (lanes * KJ - q_b / FD_K400.w_mps) * length_m;
  return { section: id, occ_free: round6(free), occ_queue: round6(queue), threshold: round6((free + queue) / 2), k_c_length_lanes: round6(criticalDensity() * length_m * lanes) };
};

function s1() {
  const lambda = 1.5 * C;
  const times = requestTimes(lambda, 1200);
  const speed = rankineHugoniot(lambda, C, FD_K400, { lanes: 2 });
  const onset = times[0] + (SRC_M + 2000) / V;
  return {
    id: "S1", title: "車道縮減瓶頸",
    sections: [
      { id: "src", length_m: SRC_M, lanes: 2, external: true, successors: ["A1"] },
      { id: "A1", length_m: 500, lanes: 2, successors: ["A2"] }, { id: "A2", length_m: 500, lanes: 2, successors: ["A3"] },
      { id: "A3", length_m: 500, lanes: 2, successors: ["A4"] }, { id: "A4", length_m: 500, lanes: 2, successors: ["B"] },
      { id: "B", length_m: 1000, lanes: 1, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src", "A1", "A2", "A3", "A4", "B"] }],
    sources: [{ section: "src", rate_veh_per_s: round6(lambda), rate_over_C: 1.5, end_s: 1200, route: "r1" }],
    signals: [], duration_s: 3600,
    expected: {
      trips: times.length, first_request_s: times[0], last_request_s: times.at(-1), bottleneck: "B", bottleneck_discharge_veh_per_s: round6(C),
      tail: tail({ onset_s: onset, speed, lastArrivalAtBottleneck_s: times.at(-1) + (SRC_M + 2000) / V, distances: { A4: 250, A3: 750, A2: 1250, A1: 1750 } }),
      occupancy: ["A1", "A2", "A3", "A4"].map((id) => occupancy(id, 2, 500, lambda, C)),
      dissipation_s: round6(onset + times.length / C),
      k413b_sections_used: ["A4", "A3", "A2"],
      note: "continuum first order; the queue spills past A1 into the external source before the demand ends (reach exceeds 2000 m)",
    },
  };
}

function s2() {
  const lambda = 0.75 * C;
  const times = requestTimes(lambda, 1200);
  const qb = C * 45 / 90;
  const speed = rankineHugoniot(lambda, qb, FD_K400, { lanes: 1 });
  const onset = times[0] + (SRC_M + 1500) / V;
  return {
    id: "S2", title: "號誌回堵鏈",
    sections: [
      { id: "src", length_m: SRC_M, lanes: 1, external: true, successors: ["L1"] },
      { id: "L1", length_m: 500, lanes: 1, successors: ["L2"] }, { id: "L2", length_m: 500, lanes: 1, successors: ["L3"] },
      { id: "L3", length_m: 500, lanes: 1, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src", "L1", "L2", "L3"] }],
    sources: [{ section: "src", rate_veh_per_s: round6(lambda), rate_over_C: 0.75, end_s: 1200, route: "r1" }],
    signals: [{ section_id: "L3", cycle_s: 90, green_duration_s: 45, start_in_cycle_s: 0 }], duration_s: 3600,
    expected: {
      trips: times.length, first_request_s: times[0], last_request_s: times.at(-1), bottleneck: "L3 signal", bottleneck_discharge_veh_per_s: round6(qb),
      tail: tail({ onset_s: onset, speed, lastArrivalAtBottleneck_s: times.at(-1) + (SRC_M + 1500) / V, distances: { L3: 250, L2: 750, L1: 1250 } }),
      occupancy: ["L1", "L2", "L3"].map((id) => occupancy(id, 1, 500, lambda, qb)),
      dissipation_s: round6(onset + times.length / qb),
      note: "cycle average only: the tail steps with the red phases, so only the slope over several cycles is reported; dissipation is good to about one cycle (90 s)",
    },
  };
}

function s3() {
  const lambda = 0.6 * C;
  const times = requestTimes(lambda, 1200);
  const qb = C / 2;
  const speed = rankineHugoniot(lambda, qb, FD_K400, { lanes: 1 });
  const onset = times[0] + (SRC_M + 1000) / V;
  return {
    id: "S3", title: "匯流",
    sections: [
      { id: "src1", length_m: SRC_M, lanes: 1, external: true, successors: ["P1"] }, { id: "src2", length_m: SRC_M, lanes: 1, external: true, successors: ["P2"] },
      { id: "P1", length_m: 1000, lanes: 1, successors: ["Q"] }, { id: "P2", length_m: 1000, lanes: 1, successors: ["Q"] },
      { id: "Q", length_m: 1000, lanes: 1, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src1", "P1", "Q"] }, { id: "r2", sections: ["src2", "P2", "Q"] }],
    sources: [{ section: "src1", rate_veh_per_s: round6(lambda), rate_over_C: 0.6, end_s: 1200, route: "r1" },
      { section: "src2", rate_veh_per_s: round6(lambda), rate_over_C: 0.6, end_s: 1200, route: "r2" }],
    signals: [], duration_s: 3600,
    expected: {
      trips_per_source: times.length, trips: 2 * times.length, first_request_s: times[0], last_request_s: times.at(-1),
      bottleneck: "Q", bottleneck_discharge_veh_per_s: round6(C), share_per_approach_when_congested_veh_per_s: round6(qb),
      tail: tail({ onset_s: onset, speed, lastArrivalAtBottleneck_s: times.at(-1) + (SRC_M + 1000) / V, distances: { P1: 500, P2: 500 } }),
      occupancy: ["P1", "P2"].map((id) => occupancy(id, 1, 1000, lambda, qb)),
      dissipation_s: round6(onset + 2 * times.length / C),
      note: "round-robin grant gives each approach C/2 while both queue; SUMO right of way may differ, then only totals are compared",
    },
  };
}

function s4() {
  const lambda = 1.2 * C;
  const times = requestTimes(lambda, 1200);
  const qE2 = C * 30 / 90;
  const e2 = times.filter((_, i) => i % 2 === 1);
  const speedE2 = rankineHugoniot(lambda / 2, qE2, FD_K400, { lanes: 1 });
  const onsetE2 = e2[0] + (SRC_M + 1000 + 1000) / V;
  const reachD = onsetE2 + 1000 / Math.abs(speedE2);
  const qD = 2 * qE2;
  const speedD = rankineHugoniot(lambda, qD, FD_K400, { lanes: 2 });
  return {
    id: "S4", title: "分流",
    sections: [
      { id: "src", length_m: SRC_M, lanes: 2, external: true, successors: ["D"] }, { id: "D", length_m: 1000, lanes: 2, successors: ["E1", "E2"] },
      { id: "E1", length_m: 1000, lanes: 1, successors: [] }, { id: "E2", length_m: 1000, lanes: 1, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src", "D", "E1"] }, { id: "r2", sections: ["src", "D", "E2"] }],
    sources: [{ section: "src", rate_veh_per_s: round6(lambda), rate_over_C: 1.2, end_s: 1200, route: "alternate r1, r2 starting with r1 (odd k to E1, even k to E2)" }],
    signals: [{ section_id: "E2", cycle_s: 90, green_duration_s: 30, start_in_cycle_s: 0 }], duration_s: 3600,
    expected: {
      trips: times.length, first_request_s: times[0], last_request_s: times.at(-1), bottleneck: "E2 signal", bottleneck_discharge_veh_per_s: round6(qE2),
      phase_1_E2: { speed_mps: round6(speedE2), onset_s: round6(onsetE2), centre_crossing_s: round6(onsetE2 + 500 / Math.abs(speedE2)) },
      occupancy_E2: occupancy("E2", 1, 1000, lambda / 2, qE2),
      spill_into_D_s: round6(reachD),
      phase_2_D: { speed_mps: round6(speedD), centre_crossing_s: round6(reachD + 500 / Math.abs(speedD)), reaches_D_start_s: round6(reachD + 1000 / Math.abs(speedD)) },
      occupancy_D: occupancy("D", 2, 1000, lambda, qD),
      e1_flow_after_spill_veh_per_s: round6(qD / 2),
      dissipation_s: round6(onsetE2 + e2.length / qE2),
      note: "FIFO in D ties E1 to E2: D discharges 2 x the E2 rate, so E1 receives C/3 although it has no signal; fact only, no SUMO expectation; dissipation is good to about one cycle",
    },
  };
}

function s5() {
  const lambda = 2.5 * C;
  const times = requestTimes(lambda, 900);
  const qb = 2 * C;
  const speed = rankineHugoniot(lambda, qb, FD_K400, { lanes: 3 });
  const onset = times[0] + (SRC_M + 1500) / V;
  return {
    id: "S5", title: "車道數變化",
    sections: [
      { id: "src", length_m: SRC_M, lanes: 3, external: true, successors: ["T1"] }, { id: "T1", length_m: 1500, lanes: 3, successors: ["T2"] },
      { id: "T2", length_m: 1000, lanes: 2, successors: ["T3"] }, { id: "T3", length_m: 1500, lanes: 3, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src", "T1", "T2", "T3"] }],
    sources: [{ section: "src", rate_veh_per_s: round6(lambda), rate_over_C: 2.5, end_s: 900, route: "r1" }],
    signals: [], duration_s: 3600,
    expected: {
      trips: times.length, first_request_s: times[0], last_request_s: times.at(-1), bottleneck: "T2", bottleneck_discharge_veh_per_s: round6(qb),
      tail: tail({ onset_s: onset, speed, lastArrivalAtBottleneck_s: times.at(-1) + (SRC_M + 1500) / V, distances: { T1: 750 } }),
      occupancy: [occupancy("T1", 3, 1500, lambda, qb)],
      dissipation_s: round6(onset + times.length / qb),
      note: "storage and capacity scale with lanes; one upstream section only, so K-413b does not apply (it needs three)",
    },
  };
}

// Idealised FIFO recursion for S6 (storage and holes ignored, valid while occupancy stays below storage 533): each
// vehicle leaves a section at max(ready, previous exit + headway); with overtaking the order is by ready time.
function fifoLeg(vehicles, length_m, headway_s, overtaking) {
  const rows = vehicles.map((v) => ({ ...v, ready: v.entry + length_m / v.v }));
  const order = overtaking ? [...rows].sort((a, b) => a.ready - b.ready || a.k - b.k) : rows;
  let previous = -Infinity;
  for (const row of order) {
    row.exit = Math.max(row.ready, previous + headway_s);
    previous = row.exit;
  }
  return rows.map((r) => ({ k: r.k, v: r.v, slow: r.slow, entry: r.entry, exit: r.exit }));
}

function peak(rows) {
  const events = rows.flatMap((r) => [[r.entry, 1], [r.exit, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let n = 0, max = 0;
  for (const [, d] of events) { n += d; max = Math.max(max, n); }
  return max;
}

function s6() {
  const lambda = 0.8 * 2 * C;
  const times = requestTimes(lambda, 1200);
  const headway = 1 / (2 * C);
  const base = times.map((t, i) => ({ k: i + 1, slow: (i + 1) % 5 === 0, v: (i + 1) % 5 === 0 ? 15 : 25, entry: t + SRC_M / V }));
  const arm = (overtaking) => {
    const o1 = fifoLeg(base, 2000, headway, overtaking);
    const o2 = fifoLeg(o1.map((r) => ({ ...r, entry: r.exit })), 500, headway, overtaking);
    const fast = o2.filter((r) => !r.slow);
    const travel = fast.reduce((s, r, i) => s + (r.exit - times[r.k - 1]), 0) / fast.length;
    return { peak_O1: peak(o1), peak_O2: peak(o2), mean_travel_fast_s: round6(travel) };
  };
  const threshold = round6(criticalDensity() * 2000 * 2);
  const off = arm(false), on = arm(true);
  return {
    id: "S6", title: "超車延伸",
    sections: [
      { id: "src", length_m: SRC_M, lanes: 2, external: true, successors: ["O1"] }, { id: "O1", length_m: 2000, lanes: 2, successors: ["O2"] },
      { id: "O2", length_m: 500, lanes: 2, successors: [] },
    ],
    routes: [{ id: "r1", sections: ["src", "O1", "O2"] }],
    sources: [{ section: "src", rate_veh_per_s: round6(lambda), rate_over_C: 1.6, end_s: 1200, route: "r1", slow_every_k: 5, slow_desired_mps: 15, fast_desired_mps: 25 }],
    signals: [], duration_s: 3600,
    expected: {
      trips: times.length, first_request_s: times[0], last_request_s: times.at(-1), bottleneck: "none (0.8 of the 2-lane capacity)",
      k_c_length_lanes_O1: threshold,
      fifo_recursion_without_overtaking: off, fifo_recursion_with_overtaking: on,
      discriminating_without_overtaking: off.peak_O1 > threshold, discriminating_with_overtaking: on.peak_O1 > threshold,
      note: "idealised FIFO recursion (storage and holes ignored), not a network run; the T2 parity run of S6 carries no desired_mps (all vehicles 25 m/s), the speed classes exist only in the T3 extension; report-only arm",
    },
  };
}

export function buildCatalog() {
  return {
    schema: "junction-v08-scenario-catalog-v1",
    register_row: "K-432",
    fd: { row: "K-400", v_f_mps: V, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: round6(KJ), capacity_veh_per_s_lane: round6(C), headway_s: 1.67, vehicle_length_m: 7.5 },
    common: {
      dt_s: DT_S, parallel_test_dt_s: 0.1, duration_s: 3600, bin_s: 60, aggregate_s: 300, source_length_m: SRC_M,
      request_rule: "k-th request of a source = round(k / rate / dt_s) * dt_s while not later than end_s; ids '<source section>-<k, 5 digits>'",
      green_rule: "case green_s = green_duration_s - dt_s with source.green_origin 'half-open' (44.99 at dt 0.01, 44.9 at dt 0.1)",
    },
    scenarios: [s1(), s2(), s3(), s4(), s5(), s6()],
  };
}
