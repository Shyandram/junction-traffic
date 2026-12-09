// library-v2 (v0.9 T8): the sourced priors are complete, traceable, off by default, and change nothing the engines read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DATA } from "./data/index.js";
import { N001_CELLS } from "./data/v2/n001.js";
import { SOURCES_V2 } from "./data/v2/sources.js";
import { ROWS_V2 } from "./data/v2/values.js";
import { validateLibrary } from "./schema.js";
import { coverageV2, LIBRARY_V2_ID, PARAMETER_SET_V2, priorFor, READING_LEVELS, validateV2, withV2 } from "./v2.js";

const here = path => new URL(path, import.meta.url);
const clone = x => structuredClone(x);
const rowOf = id => ROWS_V2.find(r => r.id === id);
const check = (rows = ROWS_V2, cells = N001_CELLS, sources = SOURCES_V2) => validateV2({ sources, rows, cells }, DATA).errors;

test("v09 library-v2 is a named parameter set, off by default", () => {
  assert.equal(LIBRARY_V2_ID, "library-v2");
  assert.equal(PARAMETER_SET_V2.enabledByDefault, false);
  assert.ok(Object.isFrozen(PARAMETER_SET_V2));
});

test("v09 library-v2 changes nothing the engines read: DATA does not contain it and no default entry point imports it", () => {
  const ids = new Set(DATA.sources.map(s => s.id));
  for (const s of SOURCES_V2) assert.ok(!ids.has(s.id), `${s.id} must not be in DATA.sources`);
  for (const file of ["./index.js", "./data/index.js", "./compile.js", "./schema.js"]) {
    assert.ok(!/v2\b|library-v2/.test(readFileSync(here(file), "utf8").replace(/validateLibrary|SOURCES_V2/g, "")), `${file} must not import library-v2`);
  }
  // The merged view is a separate object; DATA itself is untouched and the merged view is a valid library.
  const before = JSON.stringify(DATA);
  const merged = withV2(DATA);
  assert.equal(JSON.stringify(DATA), before);
  assert.equal(merged.sources.length, DATA.sources.length + SOURCES_V2.length);
  assert.deepEqual(validateLibrary(merged).errors, []);
});

test("v09 library-v2 passes its own validator (shape, sources, readings, recomputed numbers, cells)", () => {
  assert.deepEqual(check(), []);
});

test("v09 every library-v2 value row carries source, locator, reading level, access date and the quantity definition", () => {
  const ids = new Set([...DATA.sources, ...SOURCES_V2].map(s => s.id));
  let n = 0;
  for (const r of ROWS_V2) {
    if (r.role === "unavailable" || r.role === "engine_current_unsourced") continue;
    n++;
    assert.ok(ids.has(r.source), `${r.id} source`);
    assert.ok(r.locator.trim(), `${r.id} locator`);
    assert.ok(READING_LEVELS.includes(r.reading), `${r.id} reading`);
    assert.match(r.accessed, /^2026-1[12]-\d\d$/);
    assert.ok(r.basis && r.conditions.trim(), `${r.id} basis and conditions`);
  }
  assert.ok(n >= 80, `value rows: ${n}`);
});

test("v09 a search snippet is not a reading level and a row without a source is rejected", () => {
  const rows = clone(ROWS_V2);
  rows.find(r => r.id === "acc-bike-parkin").reading = "search-snippet";
  assert.ok(check(rows).some(e => /acc-bike-parkin: reading "search-snippet"/.test(e)));
  const rows2 = clone(ROWS_V2);
  rows2.find(r => r.id === "acc-car-class").source = "no-such-source";
  assert.ok(check(rows2).some(e => /acc-car-class: source "no-such-source" does not exist/.test(e)));
});

test("v09 a stored number that disagrees with the source's raw numbers is rejected", () => {
  const rows = clone(ROWS_V2);
  rows.find(r => r.id === "brk-bus-altoona-45mph").value = 5.4;
  assert.ok(check(rows).some(e => /brk-bus-altoona-45mph: value 5.4 differs from the recomputed/.test(e)));
});

test("v09 quantity definitions are not mixed: a basis the quantity does not define is rejected", () => {
  const rows = clone(ROWS_V2);
  rows.find(r => r.id === "brk-art-sae-loaded").basis = "mean_0_to_v_full_throttle";
  assert.ok(check(rows).some(e => /brk-art-sae-loaded: basis "mean_0_to_v_full_throttle" is not defined for max_decel_mps2/.test(e)));
  // The three braking definitions in the N-001 b cells stay visible: car and bus are v2s (with build-up), articulated is steady.
  assert.equal(priorFor("car", "b").basis, "v2s");
  assert.equal(priorFor("bus", "b").basis, "v2s");
  assert.equal(priorFor("articulated_vehicle", "b").basis, "steady");
  assert.equal(priorFor("motorcycle", "b").basis, "rider_achieved");
});

test("v09 only a multi-vehicle observation can be a fleet width; repeats of one vehicle, riders and model lists are not", () => {
  for (const r of ROWS_V2) {
    if (r.spread.kind === "multi-vehicle-observed") assert.ok(r.spread.n >= 2 && typeof r.spread.sd === "number", r.id);
  }
  const fleet = N001_CELLS.filter(c => c.fleetSpread === "available").map(c => `${c.class}.${c.q}`).sort();
  assert.deepEqual(fleet, ["car.s0", "motorcycle.s0"]);
  const cells = clone(N001_CELLS);
  cells.find(c => c.class === "bus" && c.q === "b").fleetSpread = "available"; // Altoona is one bus repeated
  assert.ok(check(ROWS_V2, cells).some(e => /cell bus\.b: fleetSpread available needs a multi-vehicle row/.test(e)));
  const rows = clone(ROWS_V2);
  rows.find(r => r.id === "brk-bus-class-dry").spread.fleet = true;
  assert.ok(check(rows).some(e => /only a multi-vehicle-observed spread may be marked as a fleet width/.test(e)));
});

test("v09 a secondary reading cannot set a prior centre, and a regulatory floor is never a prior", () => {
  const rows = clone(ROWS_V2);
  const r = rows.find(x => x.id === "acc-car-class");
  r.reading = "secondary";
  assert.ok(check(rows).some(e => /acc-car-class: a secondary reading cannot set a prior centre/.test(e)));
  const rows2 = clone(ROWS_V2);
  rows2.find(x => x.id === "brk-car-floor-tw-annex-42-3").prior = "centre_and_range";
  assert.ok(check(rows2).some(e => /brk-car-floor-tw-annex-42-3: a regulatory floor is not a prior/.test(e)));
});

test("v09 unavailable rows are null, name what was searched, and nothing is invented", () => {
  const na = ROWS_V2.filter(r => r.role === "unavailable");
  assert.ok(na.length >= 20);
  for (const r of na) {
    assert.equal(r.value, null, r.id);
    assert.ok(r.searched.trim().length > 10, `${r.id} searched`);
    assert.equal(r.source, null);
  }
  for (const id of ["na-brk-bicycle-measured", "na-brk-heavy-rigid-measured", "na-brk-coach-measured", "na-mu-taiwan-road"]) assert.ok(rowOf(id), id);
  const rows = clone(ROWS_V2);
  rows.find(r => r.id === "na-mu-taiwan-road").value = 0.8;
  assert.ok(check(rows).some(e => /na-mu-taiwan-road: unavailable rows have value null/.test(e)));
});

test("v09 N-001 cells: 6 classes x 3 values, current values equal profile.h, outcomes match their rows", () => {
  assert.equal(N001_CELLS.length, 18);
  const text = readFileSync(here("../native/core/world/profile.h"), "utf8");
  const table = {};
  for (const m of text.matchAll(/\{"(\w+)",\s*([\d.]+),\s*([\d.]+),\s*(?:true|false),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/g)) {
    table[m[1]] = { a: Number(m[5]), b: Number(m[6]), s0: Number(m[7]) };
  }
  assert.deepEqual(Object.keys(table), ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]);
  for (const c of N001_CELLS) assert.equal(c.current, table[c.class][c.q], `${c.class}.${c.q} current`);
  const outcomes = N001_CELLS.reduce((acc, c) => ({ ...acc, [c.outcome]: (acc[c.outcome] ?? 0) + 1 }), {});
  assert.deepEqual(outcomes, { sourced: 7, partial: 5, "no-source": 6 });
  assert.deepEqual(N001_CELLS.filter(c => c.outcome === "sourced").map(c => `${c.class}.${c.q}`),
    ["car.a", "car.b", "car.s0", "motorcycle.s0", "bus.a", "bus.b", "articulated_vehicle.b"]);
});

test("v09 N-001 priors: a sourced cell has the source value as centre and a range; others keep the current value marked unsourced", () => {
  const car = priorFor("car", "b");
  assert.equal(car.centre, 7.79);
  assert.deepEqual([car.lo, car.hi], [6.84, 8.33]);
  assert.equal(car.centreSource, "nhtsa-fr-2001-07-17-ncap-brake-notice");
  const s0 = priorFor("motorcycle", "s0");
  assert.deepEqual([s0.centre, s0.lo, s0.hi], [0.728, 0.264, 0.905]);
  const moto = priorFor("motorcycle", "b");
  assert.equal(moto.centre, 3.5);
  assert.equal(moto.centreSource, null);
  assert.match(moto.centreLabel, /no source/);
  assert.deepEqual([moto.lo, moto.hi], [6.08, 7.85]);
  const heavy = priorFor("heavy_vehicle", "a");
  assert.equal(heavy.centre, 1.3);
  assert.equal(heavy.lo, null);
  assert.equal(priorFor("heavy_vehicle", "s0").lo, null, "a reference with n = 11 sets no range");
  assert.equal(priorFor("bicycle", "b").floorRowId, "brk-bike-floor-cpsc");
});

test("v09 the shared 0.92 grip factor is recorded as unsourced and replaced by per-class ranges", () => {
  const engine = rowOf("grip-engine-current-0.92");
  assert.equal(engine.value, 0.92);
  assert.equal(engine.source, null);
  assert.match(engine.note, /沒有直接出處/);
  const car = rowOf("grip-car-class-dry");
  assert.deepEqual([car.lo, car.hi], [0.73, 0.96]);
  assert.ok(car.lo < 0.92 && car.hi > 0.92);
  const art = rowOf("grip-art-brake-limited");
  assert.ok(art.hi < 0.6, "heavy tractor-semitrailer on dry concrete is brake-torque limited, far below the friction limit");
  assert.equal(rowOf("grip-moto-floor-r78").role, "regulatory_floor");
});

test("v09 engine sources are not changed by library-v2: legacy and checked-in engine tables read the same values", () => {
  const sedan = DATA.variants.find(v => v.id === "car.sedan");
  assert.equal(sedan.physical.overhang_front_m, undefined, "the v2 overhang is a v2 row, not a DATA value");
  const car = DATA.classes.find(c => c.id === "car");
  assert.equal(car.behaviour?.corridor?.max_decel_mps2?.value ?? 4, 4);
});

test("v09 coverage statistic: vehicle physical fields and N-001 cells", () => {
  const c = coverageV2(DATA);
  assert.equal(c.physical.total, c.physical.variants * c.physical.fields);
  assert.deepEqual([c.physical.variants, c.physical.fields, c.physical.total], [21, 49, 1029]);
  assert.equal(c.physical.coveredBefore, 189);
  assert.equal(c.physical.coveredAfter, 193);
  assert.deepEqual(c.physical.gained, ["car.sedan.overhang_front_m", "car.sedan.overhang_rear_m", "car.suv.overhang_front_m", "car.suv.overhang_rear_m"]);
  assert.deepEqual(c.n001, { sourced: 7, partial: 5, "no-source": 6 });
});

test("v09 the recheck mark is honest: rows marked rechecked point at sources whose note records the T8 re-read", () => {
  const noted = new Set(SOURCES_V2.filter(s => /T8 2026-12-09|retrieved/.test(s.note) || s.retrieved === "2026-12-09").map(s => s.id));
  const existing = new Set(["autodata-vw-t6-1-kombi-150-dsg-l2h1"]);
  for (const r of ROWS_V2) if (r.rechecked) assert.ok(noted.has(r.source) || existing.has(r.source), `${r.id} -> ${r.source}`);
});
