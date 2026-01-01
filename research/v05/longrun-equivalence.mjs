// v0.5 Task 7 Step 4 (gate L6, report only): a 10 km windowed run against its full-micro twin. The twin is the same scenario, the same ghost field and the same ego start with
// the whole road as the window (buildScenario full: every ghost of the road is a real car from tick 1 and none is retired), so the only difference is the window.
// Compared per seed and planner: the ego's travel time and the flow past a fixed station (rules register K-23 tolerances 5 and 10 percent, K-66 detector).
//   node research/v05/longrun-equivalence.mjs [--out research/v05/longrun-results/equivalence.json] [--seeds 1,2,3,4,5]
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { EQUIVALENCE_TOLERANCE } from "./longrun-gates.mjs";
import { runLongCase } from "./longrun-run.mjs";

export const EQUIVALENCE_SEEDS = Object.freeze([1, 2, 3, 4, 5]); // K-34
export const EQUIVALENCE_PLANNERS = Object.freeze(["B-RULE", "B-CAP"]); // K-34; B-CAP reads the cruise speed the native backend reports (v0.5 fix 1)
export const EQUIVALENCE_DEMAND = "heavy"; // K-08, the demand of the frozen list
export const EQUIVALENCE_STATION_M = 5000; // K-66 [assumption]: mid-route

const rel = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? Math.abs(a - b) / Math.abs(b) : null);

export function twinRow({ seed, planner, window, full }) {
  const travel = rel(window.travel_time_s, full.travel_time_s);
  const flow = rel(window.detector?.flow?.veh_per_h, full.detector?.flow?.veh_per_h);
  return { seed, planner,
    travel_time_s: { window: window.travel_time_s, full: full.travel_time_s }, travel_time_rel_diff: travel, travel_time_within: travel !== null && travel <= EQUIVALENCE_TOLERANCE.travel_time + 1e-12,
    flow_veh_per_h: { window: window.detector?.flow?.veh_per_h ?? null, full: full.detector?.flow?.veh_per_h ?? null }, flow_count: { window: window.detector?.flow?.count ?? null, full: full.detector?.flow?.count ?? null },
    flow_rel_diff: flow, flow_within: flow !== null && flow <= EQUIVALENCE_TOLERANCE.flow + 1e-12,
    end_reason: { window: window.end_reason, full: full.end_reason }, window_valid: window.long.valid, full_valid: full.long.valid,
    wall_s: { window: window.long.wall_s, full: full.long.wall_s }, realtime_factor: { window: window.long.realtime_factor, full: full.long.realtime_factor } };
}

export function summarise(rows) {
  const out = {};
  for (const planner of new Set(rows.map(row => row.planner))) {
    const mine = rows.filter(row => row.planner === planner);
    const mean = key => { const values = mine.map(row => row[key]).filter(Number.isFinite); return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; };
    out[planner] = { n: mine.length, travel_time_within: mine.filter(row => row.travel_time_within).length, flow_within: mine.filter(row => row.flow_within).length,
      mean_abs_travel_time_rel_diff: mean("travel_time_rel_diff"), mean_abs_flow_rel_diff: mean("flow_rel_diff") };
  }
  return out;
}

export function runEquivalence({ seeds = EQUIVALENCE_SEEDS, planners = [...EQUIVALENCE_PLANNERS], log = () => {} } = {}) {
  const rows = [];
  for (const planner of planners) {
    for (const seed of seeds) {
      const base = { scenario: "long-freeway/10km", demand: EQUIVALENCE_DEMAND, seed, planner, detector_m: EQUIVALENCE_STATION_M, checkpointM: null };
      const window = runLongCase(base);
      const full = runLongCase({ ...base, full: true });
      const row = twinRow({ seed, planner, window, full });
      log(row);
      rows.push(row);
    }
  }
  return { demand: EQUIVALENCE_DEMAND, station_m: EQUIVALENCE_STATION_M, tolerance: EQUIVALENCE_TOLERANCE, rows, summary: summarise(rows) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, item, i, all) => (i % 2 === 0 ? [...acc, [item.replace(/^--/, ""), all[i + 1]]] : acc), []));
  const seeds = args.seeds ? args.seeds.split(",").map(Number) : EQUIVALENCE_SEEDS;
  const result = runEquivalence({ seeds, log: row => console.error(`${row.planner} seed ${row.seed}: travel ${row.travel_time_s.window?.toFixed(1)} vs ${row.travel_time_s.full?.toFixed(1)} s, flow ${row.flow_veh_per_h.window?.toFixed(0)} vs ${row.flow_veh_per_h.full?.toFixed(0)} veh/h`) });
  const text = JSON.stringify(result);
  if (args.out) writeFileSync(args.out, text); else console.log(text);
}
