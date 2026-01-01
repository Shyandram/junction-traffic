import assert from "node:assert/strict";
import test from "node:test";

import { COMPOSITION } from "../library/data/composition.js";
import { corridorVehicleProfile } from "../research/corridor-world.mjs";
import { createDemand } from "./demand.mjs";
import { createRng, deriveSeed } from "./seeds.mjs";

const STEP_NS = 1e8; // 0.1 s, the corridor tick
const HOUR_TICKS = 36_000;

const entrance = (over = {}) => ({
  id: "north", start_lane_id: "n-in", end_lane_ids: ["s-out"], rate_veh_per_h: 600,
  class_shares: { car: 0.5, motorcycle: 0.5 }, desired_mps: 10, ...over,
});
const demandOf = (entrances, seed = 7, durationTicks = HOUR_TICKS) => createDemand({ entrances, seed, stepNs: STEP_NS, durationTicks });
const flat = map => [...map.entries()].flatMap(([tick, list]) => list.map(arrival => ({ tick, ...arrival })));

test("same seed gives identical demand", () => {
  assert.deepEqual(demandOf([entrance()], 7), demandOf([entrance()], 7));
});

test("different seeds differ", () => {
  assert.notDeepEqual(demandOf([entrance()], 7), demandOf([entrance()], 8));
});

test("rate over one hour", () => {
  const total = flat(demandOf([entrance()])).length;
  assert.ok(Math.abs(total - 600) <= 4 * Math.sqrt(600), `total ${total}`);
});

test("class shares", () => {
  const arrivals = flat(demandOf([entrance({ rate_veh_per_h: 2000 })]));
  assert.ok(arrivals.length >= 1500, `only ${arrivals.length} arrivals`);
  const n = 2000;
  const first = arrivals.slice(0, Math.min(n, arrivals.length));
  const share = first.filter(a => a.type === "motorcycle").length / first.length;
  assert.ok(Math.abs(share - 0.5) <= 4 * Math.sqrt(0.25 / first.length), `motorcycle share ${share}`);
});

test("sub-seeds are independent", () => {
  assert.notEqual(deriveSeed(7, "demand"), deriveSeed(7, "ego_entry"));
  const before = demandOf([entrance()], 7);
  const ego = createRng(deriveSeed(7, "ego_entry"));
  for (let i = 0; i < 100; i += 1) ego(); // consuming the ego-entry stream must not move demand
  assert.deepEqual(demandOf([entrance()], 7), before);
});

test("adding an entrance leaves the others unchanged", () => {
  const alone = flat(demandOf([entrance()]));
  const both = flat(demandOf([entrance(), entrance({ id: "east", start_lane_id: "e-in" })])).filter(a => a.id.startsWith("north-"));
  assert.deepEqual(both, alone);
});

test("variants come from COMPOSITION keys", () => {
  const arrivals = flat(demandOf([entrance({ rate_veh_per_h: 2000 })]));
  assert.ok(arrivals.length > 0);
  for (const a of arrivals) {
    assert.ok(Object.hasOwn(COMPOSITION[a.type], a.variant), `${a.type} -> ${a.variant}`);
    assert.ok(a.variant.startsWith(`${a.type}.`));
  }
  assert.ok(new Set(arrivals.filter(a => a.type === "car").map(a => a.variant)).size >= 3, "car variants should vary");
});

test("arrival fields follow the boundary format", () => {
  const arrivals = flat(demandOf([entrance({ end_lane_ids: ["s-out", "w-out"] })]));
  const ids = new Set();
  const ends = new Set();
  for (const a of arrivals) {
    assert.ok(!ids.has(a.id), "ids are unique");
    ids.add(a.id);
    ends.add(a.end_lane_id);
    assert.match(a.id, /^north-\d+$/);
    assert.equal(a.start_lane_id, "n-in");
    assert.equal(a.desired_mps, 10);
    assert.equal(a.entry_front_s_m, a.length_m, "the core default: request.entryFront ?? length");
    assert.ok(a.tick >= 1 && a.tick <= HOUR_TICKS);
    assert.ok(Number.isFinite(a.length_m) && Number.isFinite(a.width_m));
    if (a.type === "motorcycle") assert.equal(a.height_m, undefined, "two-wheelers take no library height");
    else assert.ok(Number.isFinite(a.height_m));
  }
  assert.deepEqual([...ends].sort(), ["s-out", "w-out"]);
});

test("a class without a COMPOSITION entry falls back to the core profile", () => {
  const arrivals = flat(createDemand({
    entrances: [entrance({ class_shares: { articulated_vehicle: 1 } })], seed: 7, stepNs: STEP_NS, durationTicks: HOUR_TICKS, composition: {},
  }));
  assert.ok(arrivals.length > 0);
  for (const a of arrivals) {
    assert.equal(a.variant, null);
    for (const key of ["length_m", "width_m", "height_m"]) assert.ok(!(key in a), `${key} omitted`);
    assert.equal(a.entry_front_s_m, corridorVehicleProfile("articulated_vehicle").length);
  }
});

test("bad entrances are rejected", () => {
  assert.throws(() => demandOf([entrance({ desired_mps: undefined })]), /desired_mps/);
  assert.throws(() => demandOf([entrance({ rate_veh_per_h: 0 })]), /rate_veh_per_h/);
  assert.throws(() => demandOf([entrance({ class_shares: { train: 1 } })]), /class/);
  assert.throws(() => demandOf([entrance({ end_lane_ids: [] })]), /end_lane_ids/);
  assert.throws(() => demandOf([entrance(), entrance()]), /duplicate/);
});

test("rng is a stable [0, 1) stream", () => {
  const a = createRng(5);
  const b = createRng(5);
  for (let i = 0; i < 1000; i += 1) {
    const x = a();
    assert.equal(x, b());
    assert.ok(x >= 0 && x < 1);
  }
  assert.notEqual(createRng(5)(), createRng(6)());
  assert.ok(Number.isInteger(deriveSeed(7, "demand")) && deriveSeed(7, "demand") >= 0 && deriveSeed(7, "demand") < 2 ** 32);
});

test("exclude_variants drops variants and keeps the stream layout", () => {
  const excluded = ["car.police", "car.ambulance"];
  const base = flat(demandOf([entrance({ rate_veh_per_h: 4000 })]));
  const kept = flat(demandOf([entrance({ rate_veh_per_h: 4000, exclude_variants: excluded })]));
  assert.equal(kept.length, base.length);
  assert.deepEqual(kept.map(a => [a.tick, a.id, a.type, a.end_lane_id]), base.map(a => [a.tick, a.id, a.type, a.end_lane_id]),
    "one variant draw per arrival either way, so ticks, ids and classes are unchanged");
  assert.ok(base.some(a => excluded.includes(a.variant)), "the unexcluded sample draws an emergency variant");
  assert.ok(kept.every(a => !excluded.includes(a.variant)));
  // The draw renormalises over the remaining variants of the same class.
  for (const a of kept) assert.ok(Object.hasOwn(COMPOSITION[a.type], a.variant), a.variant);
  const allCars = Object.keys(COMPOSITION.car);
  assert.throws(() => demandOf([entrance({ exclude_variants: allCars })]), /exclude_variants/);
  assert.throws(() => demandOf([entrance({ exclude_variants: ["car.hovercraft"] })]), /exclude_variants/);
  assert.throws(() => demandOf([entrance({ exclude_variants: "car.police" })]), /exclude_variants/);
});
