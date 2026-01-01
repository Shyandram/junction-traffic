// v0.6 T11 (register V6-06, K-43, K-110 to K-114): the library's behaviour layer wired to the core's per-arrival profile override.
// Wiring only: the mapping table is the register's section 3 ([assumption], listed under G27); nothing here is fitted.
// The library data below are fixtures (not calibrated values); the last tests read the real LIBRARY.
import assert from "node:assert/strict";
import test from "node:test";

import { compileLibrary } from "../../library/compile.js";
import { LIBRARY } from "../../library/index.js";
import { fixture } from "../../library/test-fixture.mjs";
import { BEHAVIOUR_SOURCE, ROLE_FIELDS, ACCEPTED_STATUSES, applyBehaviourSource, libraryProfile } from "./sandbox-behaviour.mjs";
import { SandboxExportError, sandboxPackage } from "./sandbox-package.mjs";

const entry = (value, unit, status = "measured") => ({ value, unit, status, source: "s1" });
const SANDBOX_UNITS = { a: "m/s²", s0: "m", T: "s", comfort_decel_mps2: "m/s²" };

// A library whose car class carries all four wired fields plus a comfortable-deceleration decoy.
function library(mutate) {
  const data = fixture();
  data.classes[0].behaviour = {
    sandbox: { a: entry(2.0, "m/s²"), s0: entry(3.0, "m"), T: entry(1.5, "s"), comfort_decel_mps2: entry(1.1, "m/s²") },
    corridor: { max_decel_mps2: entry(6.5, "m/s²") },
  };
  data.variants[0].behaviour = undefined;
  mutate?.(data);
  return compileLibrary(data);
}

test("v06 libraryProfile follows the V6-06 mapping table (a, max_decel, s0, T) and says the source is the library", () => {
  const profile = libraryProfile("car.sedan", library());
  assert.deepEqual(profile, { acceleration_mps2: 2.0, braking_mps2: 6.5, gap_m: 3.0, leader_headway_s: 1.5, source: "library" });
  assert.deepEqual(Object.keys(ROLE_FIELDS).sort(), ["acceleration_mps2", "braking_mps2", "gap_m", "leader_headway_s"]);
  assert.deepEqual(ROLE_FIELDS.gap_m, { engine: "sandbox", key: "s0" });
  assert.deepEqual(ROLE_FIELDS.leader_headway_s, { engine: "sandbox", key: "T" });
});

test("v06 libraryProfile prefers the variant's own value over the class value", () => {
  const own = library(data => { data.variants[0].behaviour = { sandbox: { s0: entry(4.4, "m") } }; });
  assert.equal(libraryProfile("car.sedan", own).gap_m, 4.4);
  assert.equal(libraryProfile("car.suv", own).gap_m, 3.0);
});

test("v06 libraryProfile returns the class legacy set whole when any core field is missing, and says so", () => {
  const removals = [
    ["acceleration_mps2", d => delete d.classes[0].behaviour.sandbox.a],
    ["braking_mps2", d => delete d.classes[0].behaviour.corridor.max_decel_mps2],
    ["gap_m", d => delete d.classes[0].behaviour.sandbox.s0],
    ["leader_headway_s", d => delete d.classes[0].behaviour.sandbox.T],
  ];
  for (const [role, remove] of removals) {
    const profile = libraryProfile("car.sedan", library(remove));
    assert.deepEqual(profile, { source: "class-legacy", missing: [role] }, role);
    for (const key of ["acceleration_mps2", "braking_mps2", "gap_m", "leader_headway_s"]) assert.equal(key in profile, false, `${role}: no mixed field ${key}`);
  }
  // Two missing at once are both named; an unknown variant is class-legacy too.
  const two = libraryProfile("car.sedan", library(d => { delete d.classes[0].behaviour.sandbox.a; delete d.classes[0].behaviour.sandbox.T; }));
  assert.deepEqual(two, { source: "class-legacy", missing: ["acceleration_mps2", "leader_headway_s"] });
  assert.deepEqual(libraryProfile("nonsense", library()), { source: "class-legacy", missing: [...Object.keys(ROLE_FIELDS)], reason: "unknown variant" });
});

test("v06 libraryProfile accepts only sourced statuses (K-111): assumed and unavailable values count as missing", () => {
  assert.deepEqual([...ACCEPTED_STATUSES].sort(), ["calibrated", "derived", "legacy", "measured"]);
  const assumed = library(d => { d.classes[0].behaviour.sandbox.s0 = { value: 3.0, unit: "m", status: "assumed", note: "placeholder" }; });
  assert.deepEqual(libraryProfile("car.sedan", assumed), { source: "class-legacy", missing: ["gap_m"] });
  const unavailable = library(d => { d.classes[0].behaviour.corridor.max_decel_mps2 = { value: null, unit: "m/s²", status: "unavailable", note: "searched" }; });
  assert.deepEqual(libraryProfile("car.sedan", unavailable), { source: "class-legacy", missing: ["braking_mps2"] });
  for (const status of ["measured", "derived", "calibrated", "legacy"]) {
    const ok = library(d => { d.classes[0].behaviour.sandbox.s0 = { value: 3.0, unit: "m", status, source: "s1", ...(status === "derived" ? { note: "n" } : {}) }; });
    assert.equal(libraryProfile("car.sedan", ok).source, "library", status);
  }
});

test("v06 braking_mps2 is never taken from a comfortable-deceleration field", () => {
  // The decoy comfort_decel_mps2 (sandbox 1.1) is present in both runs; the wired value must not move with it and must not
  // appear when the maximum-deceleration field is absent.
  const wired = libraryProfile("car.sedan", library());
  const moved = libraryProfile("car.sedan", library(d => { d.classes[0].behaviour.sandbox.comfort_decel_mps2 = entry(2.9, "m/s²"); }));
  assert.equal(wired.braking_mps2, 6.5);
  assert.deepEqual(moved, wired);
  const noMax = libraryProfile("car.sedan", library(d => { delete d.classes[0].behaviour.corridor.max_decel_mps2; }));
  assert.equal(noMax.source, "class-legacy");
  assert.equal("braking_mps2" in noMax, false);
  for (const [role, { key }] of Object.entries(ROLE_FIELDS)) assert.equal(/comfort/i.test(key), false, `${role} must not map to a comfort field (${key})`);
  // The corridor comfort field is just as excluded.
  const corridorComfort = library(d => { delete d.classes[0].behaviour.corridor.max_decel_mps2; d.classes[0].behaviour.corridor.comfort_decel_mps2 = entry(2.0, "m/s²"); });
  assert.equal(libraryProfile("car.sedan", corridorComfort).source, "class-legacy");
  void SANDBOX_UNITS;
});

test("v06 on the real library every class resolves per the probe: complete classes take library values, the rest fall back whole", () => {
  assert.deepEqual(libraryProfile("car", LIBRARY), { acceleration_mps2: 1.8, braking_mps2: 4, gap_m: 2.2, leader_headway_s: 1.3, source: "library" });
  assert.deepEqual(libraryProfile("motorcycle", LIBRARY), { acceleration_mps2: 2.6, braking_mps2: 3.5, gap_m: 1.2, leader_headway_s: 0.9, source: "library" });
  assert.deepEqual(libraryProfile("heavy_vehicle", LIBRARY), { acceleration_mps2: 0.9, braking_mps2: 4, gap_m: 3, leader_headway_s: 1.8, source: "library" });
  assert.deepEqual(libraryProfile("articulated_vehicle", LIBRARY), { acceleration_mps2: 0.7, braking_mps2: 4, gap_m: 3.5, leader_headway_s: 2, source: "library" });
  for (const type of ["bicycle", "bus"]) {
    assert.deepEqual(libraryProfile(type, LIBRARY), { source: "class-legacy", missing: ["acceleration_mps2", "gap_m", "leader_headway_s"] }, type);
  }
});

test("v06 applyBehaviourSource sets the switch, gives each arrival its class set and lists IDM v0 as unmapped", () => {
  const lib = library();
  const arrivals = [{ id: "a-1", type: "car", tick: 1 }, { id: "a-2", type: "car", tick: 2 }, { id: "a-3", type: "bus", tick: 3 }];
  const closedLoop = { model: "lane-following-v1" };
  const unmapped = [];
  const notes = [];
  applyBehaviourSource({ arrivals, closedLoop, unmapped, notes, library: lib });
  assert.equal(closedLoop.behaviour_source, BEHAVIOUR_SOURCE);
  assert.deepEqual(arrivals[0].profile, { acceleration_mps2: 2.0, braking_mps2: 6.5, gap_m: 3.0, leader_headway_s: 1.5 });
  assert.deepEqual(arrivals[1].profile, arrivals[0].profile);
  assert.equal("profile" in arrivals[2], false, "a type the library cannot wire keeps the class table (no profile)");
  const v0 = unmapped.find(row => row.key === "behaviourSource.v0");
  assert.ok(v0 && v0.level === "ignored" && typeof v0.reason === "string" && v0.reason.length > 0);
  assert.ok(notes.some(note => /bus/.test(note) && /acceleration_mps2/.test(note)), "the class-legacy fallback is named in the notes");
});

test("v06 the exporter writes the switch and profiles only when behaviourSource is given; absent it is byte-identical", () => {
  const base = sandboxPackage({ scenarioId: "junction", durationS: 20 });
  const same = sandboxPackage({ scenarioId: "junction", durationS: 20, behaviourSource: undefined });
  assert.deepEqual(same.files, base.files);
  assert.equal("behaviour_source" in JSON.parse(base.files["manifest.json"]).closed_loop, false);
  assert.equal(JSON.parse(base.files["arrivals.json"]).some(row => "profile" in row), false);

  const wired = sandboxPackage({ scenarioId: "junction", durationS: 20, behaviourSource: BEHAVIOUR_SOURCE });
  assert.equal(JSON.parse(wired.files["manifest.json"]).closed_loop.behaviour_source, BEHAVIOUR_SOURCE);
  const rows = JSON.parse(wired.files["arrivals.json"]);
  assert.ok(rows.length > 0);
  const wiredTypes = new Set(["car", "motorcycle", "heavy_vehicle"]);
  for (const row of rows) {
    assert.ok(wiredTypes.has(row.type), row.type);
    assert.deepEqual(Object.keys(row.profile).sort(), ["acceleration_mps2", "braking_mps2", "gap_m", "leader_headway_s"]);
    for (const value of Object.values(row.profile)) assert.ok(Number.isFinite(value) && value > 0);
  }
  assert.deepEqual(wired.files["map.json"], base.files["map.json"], "only arrivals and the manifest differ");
  assert.deepEqual(sandboxPackage({ scenarioId: "junction", durationS: 20, behaviourSource: BEHAVIOUR_SOURCE }).files, wired.files, "deterministic");
  assert.ok(wired.unmapped.some(row => row.key === "behaviourSource.v0"));
  assert.equal(base.unmapped.some(row => row.key === "behaviourSource.v0"), false);
});

test("v06 the exporter refuses an unknown behaviourSource with a named error", () => {
  for (const behaviourSource of ["library-v2", "", 1, null, true]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 20, behaviourSource }), SandboxExportError, String(behaviourSource));
  }
});
