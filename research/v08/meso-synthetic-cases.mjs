// S1..S6 of the v0.8 scenario catalog (register row K-432) as junction-meso-case-v1 documents. Interface layer
// only: it restates the catalog's numbers in the case format and starts no engine.
import { readFileSync } from "node:fs";

import { FD_K400 } from "./ctm-analytic.mjs";
import { requestTimes } from "./meso-scenario-expected.mjs";

const catalog = JSON.parse(readFileSync(new URL("./meso-scenario-catalog.json", import.meta.url), "utf8"));

export const SCENARIO_IDS = catalog.scenarios.map((s) => s.id);
export const scenario = (id) => catalog.scenarios.find((s) => s.id === id);

const round6 = (x) => Number(x.toFixed(6));
const fd = () => ({ v_f_mps: FD_K400.v_f_mps, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: FD_K400.k_j_veh_per_m_lane, capacity_veh_per_s_lane: FD_K400.capacity_veh_per_s_lane, source: "v08 register K-400" });

// The unrounded request rate the catalog's closed-form module uses (rate_over_C * C; S6 is 0.8 of two lanes).
function rateOf(id, source) {
  const C = FD_K400.capacity_veh_per_s_lane;
  return id === "S6" ? 0.8 * 2 * C : source.rate_over_C * C;
}

// Returns the case; `duration_s` shortens the run (trips later than it are left out), `dt_s` is 0.1 or 0.01.
export function mesoCase(id, { dt_s = 0.1, duration_s } = {}) {
  const s = scenario(id);
  const run_s = duration_s ?? s.duration_s;
  const routeIds = s.routes.map((r) => r.id);
  const trips = [];
  for (const source of s.sources) {
    requestTimes(rateOf(id, source), source.end_s, dt_s).forEach((t, i) => {
      if (t > run_s) return;
      const k = i + 1;
      // S4: odd requests take r1, even r2; every other scenario names its route.
      const route_id = source.route.startsWith("alternate") ? routeIds[(k - 1) % 2] : source.route;
      trips.push({ id: `${source.section}-${String(k).padStart(5, "0")}`, route_id, request_s: t });
    });
  }
  return {
    schema: "junction-meso-case-v1", id: `v08-${id}`, source: { kind: "synthetic", green_origin: "half-open", notes: [`v0.8 catalog ${id}, K-400 FD`] },
    dt_s, duration_s: run_s, vehicle_length_m: catalog.fd.vehicle_length_m,
    sections: s.sections.map((x) => ({ id: x.id, length_m: x.length_m, lanes: x.lanes, external: x.external === true, successors: x.successors, fd: fd() })),
    routes: s.routes.map((r) => ({ id: r.id, sections: r.sections })),
    signals: s.signals.map((g) => ({ section_id: g.section_id, cycle_s: g.cycle_s, green_s: round6(g.green_duration_s - dt_s), start_in_cycle_s: g.start_in_cycle_s })),
    demand: { kind: "trips", trips }, measurement: { bin_s: 60, aggregate_s: 300 },
  };
}

// A hand-sized case for engine tests: sections as [id, length_m, lanes, successors, external?], one route over all.
export function chainCase({ id, dt_s = 0.01, duration_s, sections, routes, trips, signals = [] }) {
  return {
    schema: "junction-meso-case-v1", id, source: { kind: "synthetic", green_origin: "half-open", notes: ["v0.8 T2 engine test"] },
    dt_s, duration_s, vehicle_length_m: catalog.fd.vehicle_length_m,
    sections: sections.map(([sid, length_m, lanes, successors, external = false]) => ({ id: sid, length_m, lanes, external, successors, fd: fd() })),
    routes, signals, demand: { kind: "trips", trips }, measurement: { bin_s: 60, aggregate_s: 300 },
  };
}
