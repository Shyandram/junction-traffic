import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { MESO_CASE_SCHEMA, validateMesoCase } from "../meso-case.mjs";
import { FD_K400 } from "./ctm-analytic.mjs";
import { buildCatalog, requestTimes } from "./meso-scenario-expected.mjs";

const stored = JSON.parse(readFileSync(new URL("./meso-scenario-catalog.json", import.meta.url), "utf8"));

test("v08 scenario catalog: the stored JSON is exactly what the closed-form module computes", () => {
  assert.deepEqual(stored, JSON.parse(JSON.stringify(buildCatalog())));
  assert.deepEqual(stored.scenarios.map((s) => s.id), ["S1", "S2", "S3", "S4", "S5", "S6"]);
});

test("v08 scenario catalog: request counts follow the registered rule and S1 has the plan's 1,077 trips", () => {
  const byId = Object.fromEntries(stored.scenarios.map((s) => [s.id, s]));
  assert.equal(byId.S1.expected.trips, 1077);
  const lambda = byId.S1.sources[0].rate_veh_per_s;
  const times = requestTimes(1.5 / 1.67, 1200);
  assert.equal(times.length, 1077);
  assert.ok(Math.abs(lambda - 1.5 / 1.67) < 1e-6);
  assert.ok(times.every((t, i) => i === 0 || t > times[i - 1]));
  for (const s of stored.scenarios) assert.ok(s.expected.trips > 0 && s.expected.first_request_s > 0, s.id);
});

// A structural check only: every catalog entry can be written as a junction-meso-case-v1 (no engine is run).
test("v08 scenario catalog: every scenario validates as a junction-meso-case-v1 with the registered FD", () => {
  const dt = 0.1;
  for (const s of stored.scenarios) {
    const trips = s.sources.flatMap((src) => requestTimes(src.rate_veh_per_s, src.end_s, dt).map((t, i) => ({ id: `${src.section}-${String(i + 1).padStart(5, "0")}`, route_id: s.routes[0].id, request_s: t })));
    const meso = {
      schema: MESO_CASE_SCHEMA, id: `v08-${s.id}`, source: { kind: "synthetic", green_origin: "half-open", notes: ["catalog structure check"] },
      dt_s: dt, duration_s: s.duration_s, vehicle_length_m: stored.fd.vehicle_length_m,
      sections: s.sections.map((x) => ({ id: x.id, length_m: x.length_m, lanes: x.lanes, external: x.external === true, successors: x.successors,
        fd: { v_f_mps: FD_K400.v_f_mps, w_mps: FD_K400.w_mps, k_j_veh_per_m_lane: FD_K400.k_j_veh_per_m_lane, capacity_veh_per_s_lane: FD_K400.capacity_veh_per_s_lane, source: "K-400" } })),
      routes: s.routes, signals: s.signals.map((g) => ({ section_id: g.section_id, cycle_s: g.cycle_s, green_s: Number((g.green_duration_s - dt).toFixed(6)), start_in_cycle_s: g.start_in_cycle_s })),
      demand: { kind: "trips", trips }, measurement: { bin_s: 60, aggregate_s: 300 },
    };
    assert.doesNotThrow(() => validateMesoCase(meso), s.id);
  }
});

test("v08 scenario catalog: S6 is discriminating only without overtaking in the idealised recursion, and S1 to S5 queue past k_c", () => {
  const byId = Object.fromEntries(stored.scenarios.map((s) => [s.id, s]));
  assert.equal(byId.S6.expected.discriminating_without_overtaking, true);
  assert.equal(byId.S6.expected.discriminating_with_overtaking, false);
  assert.ok(byId.S6.expected.fifo_recursion_with_overtaking.mean_travel_fast_s < byId.S6.expected.fifo_recursion_without_overtaking.mean_travel_fast_s);
  for (const id of ["S1", "S2", "S3", "S5"]) for (const o of byId[id].expected.occupancy) assert.ok(o.occ_queue > o.k_c_length_lanes && o.threshold > o.k_c_length_lanes, `${id} ${o.section}`);
  assert.ok(byId.S4.expected.occupancy_E2.occ_queue > byId.S4.expected.occupancy_E2.k_c_length_lanes);
});
