// v0.9 Task 6b: the Ankeng scene audit helpers. Synthetic inputs only; the gate test never reaches a data file.
import assert from "node:assert/strict";
import test from "node:test";

import { ANKENG_DAY, bindingAt, crossingStation, diagnosticVariant, levelRates, loadDay, syntheticArrivals, syntheticCase, sustainedMax } from "./ankeng-scene-audit.mjs";

test("v09 t6b audit refuses every day except the calibration day before the loader runs", async () => {
  const stub = () => { throw new Error("loader must not be called"); };
  for (const id of ["ankeng-2025-05-05", "ankeng-2025-05-12", "ankeng-2025-05-19", "ankeng-2025-04-21", "ankeng-2025-04-28", "ankeng-2025-03-17"]) {
    await assert.rejects(() => loadDay(id, { load: stub }), /only ankeng-2025-04-14 may be loaded/);
  }
  assert.equal(ANKENG_DAY, "ankeng-2025-04-14");
});

test("v09 t6b crossingStation and bindingAt agree on a synthetic bent lane", () => {
  const map = { lanes: [{ id: "L", centerline_m: [[0, 0, 0], [100, 0, 0], [100, 50, 0]] }] };
  const binding = bindingAt(map, "L", 120, "0");
  assert.ok(Math.abs(crossingStation(map.lanes[0].centerline_m, binding.line_m.map(p => p.slice(0, 2))) - 120) < 1e-9);
  assert.throws(() => bindingAt(map, "L", 151, "0"), /beyond lane/);
});

test("v09 t6b synthetic arrivals have the requested rate and no field fields", () => {
  const spec = syntheticCase("entry-before-1");
  const { arrivals, minutes } = syntheticArrivals(spec);
  assert.equal(minutes, 21);
  assert.ok(arrivals.every(a => a.type === "car" && a.start_lane_id === "ankeng-before-1" && a.end_lane_id === "ankeng-tunnel-1"));
  const firstStep = arrivals.filter(a => a.tick < 3 * 600).length; // 600 veh/h for 3 minutes
  assert.equal(firstStep, 30);
  const ids = new Set(arrivals.map(a => a.id));
  assert.equal(ids.size, arrivals.length);
  const full = syntheticArrivals(syntheticCase("full-uniform"));
  const firstLevel = full.arrivals.filter(a => a.tick < 3 * 600).length; // 2000 veh/h total for 3 minutes
  assert.ok(Math.abs(firstLevel - 100) <= 6, `got ${firstLevel}`);
});

test("v09 t6b level rates and the sustained maximum", () => {
  const perMinute = [10, 10, 10, 20, 20, 20, 30, 30, 30, 30, 30, 30];
  const rows = levelRates(perMinute, [1, 2, 3, 4], { stepMinutes: 3, measured: 2 });
  assert.deepEqual(rows.map(r => r.rate_vph), [600, 1200, 1800, 1800]);
  assert.deepEqual(sustainedMax(rows), { max_rate_vph: 1800, plateau_mean_vph: 1800, plateau_levels: 2 });
});

test("v09 t6b diagnostic variants only touch the named map parts", () => {
  const scenario = { map: { lanes: [], path_conflicts: [{ id: "x" }], merge_zones: [{ target_lane_id: "ankeng-after-drop-2" }, { target_lane_id: "other" }] } };
  assert.equal(diagnosticVariant(scenario, "neutral"), scenario);
  assert.deepEqual(diagnosticVariant(scenario, "no-path-conflicts").map.path_conflicts, []);
  assert.equal(diagnosticVariant(scenario, "zipper").map.merge_zones[0].mode, "predictive_zipper");
  assert.equal(diagnosticVariant(scenario, "zipper").map.merge_zones[1].mode, undefined);
  assert.throws(() => diagnosticVariant(scenario, "nope"), /unknown variant/);
});

test("v09 t6b fixed-lane bound caps each lane by capacity and demand", async () => {
  const { fixedLaneBound } = await import("./ankeng-scene-audit.mjs");
  const bound = fixedLaneBound({ a: 100, b: 100, c: 600 }, 600, 60);
  assert.deepEqual(bound.lanes, { a: 100, b: 100, c: 600 });
  assert.equal(bound.total, 800);
  assert.equal(fixedLaneBound({ a: 100, b: 100, c: 600 }, 300, 60).total, 500);
});
