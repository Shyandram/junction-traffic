import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MESO_CASE_SCHEMA, validateMesoCase } from "./meso-case.mjs";
import { ltmDescriptors, runMesoCase } from "./meso-case-run.mjs";
import { fdSha256 } from "./section-fd.mjs";
import { REPO_ROOT, locatePython, locateReference } from "./meso-references.mjs";
import { readSumoMesoCase } from "./meso-sumo-cases.mjs";

// Synthetic FD: 7.5 m jam spacing, 5 m/s wave, 2 s headway; not taken from any reference.
const fd = { v_f_mps: 10, w_mps: 5, k_j_veh_per_m_lane: 1 / 7.5, capacity_veh_per_s_lane: 0.5, source: "synthetic test" };
const section = (id, successors) => ({ id, length_m: 100, lanes: 1, external: false, successors, fd });

function chain(trips) {
  return validateMesoCase({
    schema: MESO_CASE_SCHEMA, id: "chain", source: { kind: "synthetic" }, dt_s: 0.01, duration_s: 120, vehicle_length_m: 7.5,
    sections: [section("a", ["b"]), section("b", [])], routes: [{ id: "r", sections: ["a", "b"] }], signals: [],
    demand: { kind: "trips", trips }, measurement: { bin_s: 60, aggregate_s: 300 },
  });
}

test("free flow on an empty chain", () => {
  const run = runMesoCase(chain([{ id: "t0", route_id: "r", request_s: 1 }]), { model: "fifo" });
  assert.equal(run.expressible, true);
  assert.equal(run.trips.length, 1);
  const [trip] = run.trips;
  assert.ok(trip.exit_s >= 21 && trip.exit_s <= 21.02, `exit_s ${trip.exit_s}`); // 1 s request + 2 × 100 m at 10 m/s
  assert.equal(run.series.bin_s, 60);
  assert.equal(run.series.sections.a.exits[0], 1);
  assert.equal(run.series.sections.b.exits[0], 1);
  assert.ok(Math.abs(run.series.sections.a.mean_vehicles[0] - 10 / 60) < 1e-9);
  assert.equal(run.ticks, 12000);
  // The LTM on an empty chain: the same free-flow exit and per-section exit counts.
  const ltm = runMesoCase(chain([{ id: "t0", route_id: "r", request_s: 1 }]), { model: "ltm" });
  assert.deepEqual(ltm.trips, run.trips);
  assert.deepEqual(ltm.series, run.series);
});

test("ltm descriptors carry successors, turn headways, unbounded sources and the FD hash", () => {
  const external = { ...section("x", ["a"]), length_m: 30, external: true };
  const meso = validateMesoCase({
    ...chain([]), sections: [external, { ...section("a", ["b", "c"]), lanes: 2, turn_successors: ["c"], turn_capacity_veh_per_s_lane: 0.2 },
      section("b", []), section("c", [])],
    routes: [{ id: "r1", sections: ["x", "a", "b"] }, { id: "r2", sections: ["x", "a", "c"] }],
  });
  const hash = fdSha256(fd);
  // 100 m at 10 m/s = 1,000 ticks; 1/(0.5 · lanes) s headway; 100 m / 5 m/s = 2,000 hole ticks; floor(100/7.5 · lanes) storage.
  assert.deepEqual(ltmDescriptors(meso), [
    { id: "x", successor_ids: ["a"], storage: null, travel_ticks: 300, headway_ticks: 200, hole_ticks: null, fd_sha256: hash },
    { id: "a", successor_ids: ["b", "c"], storage: 26, travel_ticks: 1000, headway_ticks: 100, hole_ticks: 2000,
      turn_successor_ids: ["c"], turn_headway_ticks: 250, fd_sha256: hash },
    { id: "b", successor_id: null, storage: 13, travel_ticks: 1000, headway_ticks: 200, hole_ticks: 2000, fd_sha256: hash },
    { id: "c", successor_id: null, storage: 13, travel_ticks: 1000, headway_ticks: 200, hole_ticks: 2000, fd_sha256: hash },
  ]);
  // The source admits one trip per 2 s. Turning trips then leave a at the 2.5 s turn headway, straight trips keep the
  // 2 s spacing (a's straight headway is 1 s), all routed through the diverge.
  const trips = [...Array.from({ length: 4 }, (_, k) => ({ id: `c${k}`, route_id: "r2", request_s: 1 + 2 * k })),
    ...Array.from({ length: 4 }, (_, k) => ({ id: `s${k}`, route_id: "r1", request_s: 9 + 2 * k }))];
  const run = runMesoCase({ ...meso, demand: { kind: "trips", trips } }, { model: "ltm" });
  const gaps = (prefix) => {
    const exits = run.trips.filter((trip) => trip.id.startsWith(prefix)).map((trip) => trip.exit_s);
    assert.ok(exits.length === 4 && exits.every((exit) => typeof exit === "number"), prefix);
    return exits.slice(1).map((exit, k) => Number((exit - exits[k]).toFixed(6)));
  };
  assert.deepEqual(gaps("c"), [2.5, 2.5, 2.5]);
  assert.deepEqual(gaps("s"), [2, 2, 2]);
  assert.equal(run.series.sections.a.exits[0], 8);
  assert.equal(run.series.sections.b.exits[0] + run.series.sections.c.exits[0], 8);
  assert.equal("x" in run.series.sections, false);
});

test("FIFO reports diverging routes as not expressible", () => {
  const diverge = validateMesoCase({
    ...chain([]), sections: [section("a", ["b", "c"]), section("b", []), section("c", [])],
    routes: [{ id: "r1", sections: ["a", "b"] }, { id: "r2", sections: ["a", "c"] }],
  });
  const run = runMesoCase(diverge, { model: "fifo" });
  assert.equal(run.expressible, false);
  assert.match(run.reason, /one successor per section/);
  assert.match(run.reason, /routes diverge at a/);
  assert.throws(() => runMesoCase(chain([]), { model: "macro" }), /unknown model macro/);
});

test("identical inputs give identical series", () => {
  const trips = Array.from({ length: 30 }, (_, k) => ({ id: `t${k}`, route_id: "r", request_s: k * 1.3 }));
  const meso = chain(trips);
  meso.signals = [{ section_id: "b", cycle_s: 30, green_s: 12, start_in_cycle_s: 5 }];
  const first = runMesoCase(meso, { model: "fifo" });
  assert.deepEqual(runMesoCase(meso, { model: "fifo" }), first);
  const generated = { ...meso, demand: { kind: "lift-generated", time_interval_s: 60, per_route: { r: [3, 3] } } };
  assert.throws(() => runMesoCase(generated, { model: "fifo" }), /trips/);
  assert.deepEqual(runMesoCase(generated, { model: "fifo", trips }), first);
});

test("the FIFO baseline conserves trips on case 2", (t) => {
  const checkout = locateReference("sumo_meso_cases");
  if (checkout.missing) return t.skip(checkout.missing);
  const meso = readSumoMesoCase(checkout.dir, "scenario2");
  const run = runMesoCase(meso, { model: "fifo" }); // throws on any per-tick conservation violation
  assert.equal(run.trips.length, meso.demand.trips.length);
  // Ruling F16: every trip requested at least 300 s before the end has exited.
  const due = run.trips.filter((trip) => trip.request_s <= meso.duration_s - 300);
  assert.ok(due.length > 0);
  for (const trip of due) assert.equal(typeof trip.exit_s, "number", trip.id);
  t.diagnostic(`unfinished at ${meso.duration_s} s: ${run.trips.filter((trip) => trip.exit_s === null).length}`);
});

// The LIFT harness, run the way research/meso-compare-cli.mjs runs it: `<JUNCTION_PYTHON or python3> -I -B` from an empty
// directory. Callers skip first when locatePython() finds no numpy.
function liftHarness(args) {
  const cwd = mkdtempSync(join(tmpdir(), "meso-case-run-py-"));
  try {
    const result = spawnSync(locatePython().python, ["-I", "-B", join(REPO_ROOT, "research/meso-lift-harness.py"), ...args],
      { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("ltm expresses the LIFT sample's diverges, turns and external sources", (t) => {
  const lift = locateReference("lift");
  if (lift.missing) return t.skip(lift.missing);
  const python = locatePython();
  if (python.missing) return t.skip(python.missing);
  const work = mkdtempSync(join(tmpdir(), "meso-case-run-"));
  try {
    const path = join(work, "sample.json");
    liftHarness(["export-sample", "--lift", lift.dir, "--out", path]);
    const sample = JSON.parse(readFileSync(path, "utf8"));
    assert.ok(sample.sections.some((s) => s.external && s.successors.length >= 2), "a diverging external source");
    assert.ok(sample.sections.some((s) => (s.turn_successors ?? []).length > 0), "a turn");
    // A fixed trip list keeps the test short: 12 trips per route, 20 s apart, on the first 1,200 s of the sample.
    const trips = sample.routes.flatMap((route, r) => Array.from({ length: 12 }, (_, k) => ({ id: `${route.id}-${k}`, route_id: route.id, request_s: 3 * r + 20 * k })));
    const meso = validateMesoCase({ ...sample, duration_s: 1200, demand: { kind: "trips", trips } });
    const run = runMesoCase(meso, { model: "ltm" }); // throws on any per-tick conservation violation
    assert.equal(run.expressible, true);
    assert.equal(run.trips.length, trips.length);
    for (const trip of run.trips) assert.equal(typeof trip.exit_s, "number", trip.id);
    assert.equal(runMesoCase(meso, { model: "fifo" }).expressible, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("ltm matches LIFT per vehicle on a one-link signalised case", (t) => {
  const lift = locateReference("lift");
  if (lift.missing) return t.skip(lift.missing);
  const python = locatePython();
  if (python.missing) return t.skip(python.missing);
  // Synthetic: one 110 m section at the case-1 LIFT parameters (spec §4.4: v_f 12.5 m/s, τf 1.67 s; 7.5 m jam
  // spacing and 1.0 s reaction give w = 7.5 m/s), signal cycle 60 s, green 25 s, and 20 trips 2 s apart.
  const linkFd = { v_f_mps: 12.5, w_mps: 7.5, k_j_veh_per_m_lane: 1 / 7.5, capacity_veh_per_s_lane: 1 / 1.67, source: "synthetic test (spec §4.4 case-1 LIFT τ)" };
  const meso = validateMesoCase({
    schema: MESO_CASE_SCHEMA, id: "one-link-signal", source: { kind: "synthetic" }, dt_s: 0.01, duration_s: 180, vehicle_length_m: 7.5,
    sections: [{ id: "s", length_m: 110, lanes: 1, external: false, successors: [], fd: linkFd }], routes: [{ id: "r", sections: ["s"] }],
    signals: [{ section_id: "s", cycle_s: 60, green_s: 25, start_in_cycle_s: 0 }],
    demand: { kind: "trips", trips: Array.from({ length: 20 }, (_, k) => ({ id: `t${k}`, route_id: "r", request_s: 1 + 2 * k })) },
    measurement: { bin_s: 60, aggregate_s: 60 },
  });
  const work = mkdtempSync(join(tmpdir(), "meso-case-run-"));
  try {
    const casePath = join(work, "case.json");
    const out = join(work, "lift.json");
    writeFileSync(casePath, JSON.stringify(meso));
    liftHarness(["run", "--lift", lift.dir, "--case", casePath, "--seed", "0", "--arm", "lwr", "--out", out]);
    const reference = JSON.parse(readFileSync(out, "utf8")).trips.map((trip) => trip.exit_s).sort((a, b) => a - b);
    const ours = runMesoCase(meso, { model: "ltm" }).trips.map((trip) => trip.exit_s).sort((a, b) => a - b);
    assert.equal(ours.length, 20);
    assert.equal(reference.length, 20);
    // Some trips wait through the red, so the signal is exercised.
    assert.ok(ours.some((exit, k) => exit - (1 + 2 * k) > 110 / 12.5 + 1), "a trip held by the signal");
    ours.forEach((exit, k) => assert.ok(Math.abs(exit - reference[k]) <= 0.02 + 1e-9, `trip ${k}: ltm ${exit} s, LIFT ${reference[k]} s`));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("ltm on case 2 conserves trips and is deterministic", (t) => {
  const checkout = locateReference("sumo_meso_cases");
  if (checkout.missing) return t.skip(checkout.missing);
  const meso = readSumoMesoCase(checkout.dir, "scenario2");
  const run = runMesoCase(meso, { model: "ltm" }); // throws on any per-tick conservation violation
  assert.equal(run.expressible, true);
  assert.equal(run.trips.length, meso.demand.trips.length);
  const due = run.trips.filter((trip) => trip.request_s <= meso.duration_s - 300);
  for (const trip of due) assert.equal(typeof trip.exit_s, "number", trip.id);
  assert.deepEqual(runMesoCase(meso, { model: "ltm" }), run);
});
