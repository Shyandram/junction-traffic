import assert from "node:assert/strict";
import test from "node:test";
import { DATA } from "../data/index.js";
import { compileParameterSet } from "./parameter-set.js";
import { GROUPS, LEVELS, groupOf } from "./pooling.js";
import { PURPOSES, isRegistry } from "./purposes.js";

// test fixtures, not model values: a quantity list with one decision probit quantity and one lognormal quantity
const quantities = Object.freeze([
  Object.freeze({ engine: "fixture", quantity: "threshold", kind: "decision", family: "probit", unit: "s", boundsField: null, inventory: ["S-00"] }),
  Object.freeze({ engine: "fixture", quantity: "time", kind: "trait", family: "lognormal", unit: "s", boundsField: null, inventory: ["S-00"] }),
]);
const entry = (over = {}) => ({ engine: "fixture", quantity: "time", level: "class", key: "car", median: 2, sigma: 0, inventory: ["S-00"], tag: "[選擇]", ...over });
const build = (entries, existing = []) => compileParameterSet({ modelVersion: "fixture-v", entries, existing }, { quantities });
const rejects = (over, pattern, qs) => assert.throws(() => compileParameterSet({ modelVersion: "fixture-v", entries: [entry(over)], existing: [] }, { quantities: qs ?? quantities }), pattern, JSON.stringify(over));

test("lookup falls back class → group → all → prior and reports the level", () => {
  const prior = entry({ level: "prior", key: "prior", median: 5, tag: "[cited]", citation: "fixture" });
  const full = build([entry({ median: 1 }), entry({ level: "group", key: "two_wheel", median: 2 }), entry({ level: "all", key: "all", median: 3 }), prior]);
  assert.deepEqual([full.lookup("fixture", "time", "car").sourceLevel, full.lookup("fixture", "time", "car").median], ["class", 1]);
  assert.deepEqual([full.lookup("fixture", "time", "motorcycle").sourceLevel, full.lookup("fixture", "time", "motorcycle").median], ["group", 2]);
  assert.deepEqual([full.lookup("fixture", "time", "bus").sourceLevel, full.lookup("fixture", "time", "bus").median], ["all", 3]);
  assert.equal(full.lookup("fixture", "time", "bus").sourceKey, "all");
  const onlyPrior = build([prior]);
  assert.deepEqual([onlyPrior.lookup("fixture", "time", "bus").sourceLevel, onlyPrior.lookup("fixture", "time", "bus").median], ["prior", 5]);
  assert.deepEqual(LEVELS, ["class", "group", "all", "prior"]);
});

test("lookup with every level empty throws naming engine, quantity and class", () => {
  const compiled = build([entry()]);
  assert.throws(() => compiled.lookup("fixture", "time", "bus"), /no parameter for fixture\.time at class bus, group heavy, all or prior/);
  assert.throws(() => compiled.lookup("fixture", "threshold", "car"), /no parameter for fixture\.threshold at class car, group light_four_wheel, all or prior/);
  assert.throws(() => compiled.lookup("fixture", "time", "pedestrian"), /pedestrian/);
});

test("every vehicle class in the library is in exactly one group", () => {
  const vehicles = DATA.classes.filter(c => c.domain === "vehicle").map(c => c.id);
  assert.ok(vehicles.length >= 6);
  for (const id of vehicles) assert.equal(Object.values(GROUPS).filter(members => members.includes(id)).length, 1, id);
  assert.deepEqual([...Object.values(GROUPS).flat()].sort(), [...vehicles].sort());
  assert.equal(groupOf("bus"), "heavy");
  assert.equal(groupOf("bicycle"), "two_wheel");
  assert.throws(() => groupOf("pedestrian"), /pedestrian/);
  assert.ok(Object.isFrozen(GROUPS) && Object.values(GROUPS).every(Object.isFrozen));
});

test("legacy pointers resolve to the snapshot value", () => {
  const compiled = compileParameterSet({ modelVersion: "fixture-v", existing: [], entries: [
    { engine: "corridor", quantity: "max_decel_mps2", level: "class", key: "car", legacy: { engine: "corridor", type: "car", key: "max_decel_mps2" }, sigma: 0, inventory: ["C-01"], tag: "[選擇]" },
  ] });
  assert.ok(Object.is(compiled.lookup("corridor", "max_decel_mps2", "car").median, DATA.legacy.corridor.types.car.values.max_decel_mps2));
  assert.deepEqual(compiled.lookup("corridor", "max_decel_mps2", "car").bounds, [0.5, 15]);
  assert.equal(compiled.lookup("corridor", "max_decel_mps2", "car").kind, "physical");
  assert.equal(compiled.lookup("corridor", "max_decel_mps2", "car").unit, "m/s²");
});

test("compile rejects structural violations", () => {
  const withLoading = (loadings, provenance = { "loadings.z1": "[假設]", "loadings.z3": "[假設]" }) => ({ loadings, provenance });
  rejects({ quantity: "nope" }, /unknown quantity fixture\.nope/);
  assert.throws(() => build([entry(), entry()]), /duplicate/);
  rejects({ level: "region" }, /level "region"/);
  rejects({ key: "pedestrian" }, /class key "pedestrian"/);
  rejects({ level: "group", key: "nope" }, /group key "nope"/);
  rejects({ level: "all", key: "car" }, /key must be "all"/);
  rejects({ level: "prior", key: "all", tag: "[cited]", citation: "x" }, /key must be "prior"/);
  rejects({ median: undefined }, /exactly one of median or legacy/);
  rejects({ legacy: { engine: "corridor", type: "car", key: "max_decel_mps2" } }, /exactly one of median or legacy/);
  rejects({ median: undefined, legacy: { engine: "corridor", type: "car", key: "nope" } }, /legacy path/);
  rejects({ median: undefined, legacy: { engine: "corridor", type: "pedestrian", key: "max_decel_mps2" } }, /legacy path/);
  for (const sigma of [-0.1, NaN, Infinity, "0"]) rejects({ sigma }, /sigma/);
  rejects({ median: -1 }, /median/);
  rejects({ median: 0 }, /median/);
  rejects({ median: NaN }, /median/);
  rejects({ quantity: "threshold", median: Infinity }, /median/);
  assert.throws(() => compileParameterSet({ modelVersion: "v", existing: [], entries: [{ engine: "corridor", quantity: "max_decel_mps2", level: "class", key: "car", median: 100, sigma: 0, inventory: ["C-01"], tag: "[選擇]" }] }), /median/);
  rejects({ ...withLoading({ z3: 0.1 }) }, /dimension z3/);
  rejects({ level: "all", key: "all", ...withLoading({ z3: 0.1 }) }, /dimension z3/);
  assert.doesNotThrow(() => build([entry({ level: "group", key: "two_wheel", ...withLoading({ z3: 0.1 }) })]));
  rejects({ quantity: "threshold", ...withLoading({ z1: 0.1 }) }, /cross-behaviour loading is 0 until sourced \(D4b, V1\)/);
  rejects({ quantity: "threshold", ...withLoading({ z2: -0.1 }, { "loadings.z2": "[cited]" }) }, /cross-behaviour loading is 0 until sourced \(D4b, V1\)/);
  assert.doesNotThrow(() => build([entry({ quantity: "threshold", ...withLoading({ z1: 0 }) })]));
  rejects({ gammaSigma: { rain: 0.1 } }, /variance shift is 0 until sourced \(D8c, V2\)/);
  for (const name of ["waiting_time_s", "rejected_gaps", "others_violations"]) rejects({ delta: { [name]: 0.01 } }, /defined in phase 3 \(D9b\)/);
  for (const name of ["cut_in", "memory"]) rejects({ delta: { [name]: 0.01 } }, /off by D9b \(V3\)/);
  assert.doesNotThrow(() => build([entry({ delta: { waiting_time_s: 0, cut_in: 0 }, gammaSigma: { rain: 0 } })]));
  rejects({ loadings: { z1: 0.1 } }, /provenance/);
  rejects({ gamma: { rain: 0.1 } }, /provenance/);
  rejects({ loadings: { z1: 0.1 }, provenance: { "loadings.z1": "[選擇]" } }, /provenance/);
  rejects({ gamma: { rain: 0.1 }, provenance: { "gamma.rain": "" } }, /provenance/);
  assert.doesNotThrow(() => build([entry({ loadings: { z1: 0.1 }, gamma: { rain: 0.1 }, provenance: { "loadings.z1": "[cited]", "gamma.rain": "[假設]" } })]));
  rejects({ gamma: { snow: 0 } }, /situation "snow"/);
  rejects({ delta: { mood: 0 } }, /dynamic feature "mood"/);
  rejects({ loadings: { z9: 0 } }, /loading "z9"/);
  rejects({ tag: "[guess]" }, /tag/);
  rejects({ tag: "[cited]" }, /\[cited\] is only for a prior-level entry/);
  rejects({ inventory: [] }, /inventory/);
  rejects({ inventory: undefined }, /inventory/);
  rejects({ level: "prior", key: "prior", tag: "[選擇]" }, /prior entry must be tagged "\[cited\]" with a citation \(D17a\)/);
  rejects({ level: "prior", key: "prior", tag: "[cited]" }, /prior entry must be tagged "\[cited\]" with a citation \(D17a\)/);
  assert.throws(() => compileParameterSet({ modelVersion: "", entries: [], existing: [] }), /modelVersion/);
});

test("compiled sets are deeply frozen and existing records cannot be sampled", () => {
  const record = { id: "existing.fixture.x", engine: "fixture", form: "uniform", inventory: ["S-00"], codeRefs: [{ file: "f.js", needle: "n" }], values: { a: 1 }, note: "n", tag: "[選擇]" };
  const compiled = build([entry()], [record]);
  assert.throws(() => compiled.sampleExisting("existing.fixture.x"), /existing-code distribution existing\.fixture\.x is engine-owned in phase 1a/);
  assert.equal(compiled.existing("existing.fixture.x").form, "uniform");
  assert.throws(() => compiled.existing("existing.fixture.y"), /unknown existing record/);
  assert.ok(Object.isFrozen(compiled) && Object.isFrozen(compiled.entries) && Object.isFrozen(compiled.entries[0]));
  assert.ok(Object.isFrozen(compiled.entries[0].loadings) && Object.isFrozen(compiled.entries[0].inventory) && Object.isFrozen(compiled.entries[0].bounds));
  assert.ok(Object.isFrozen(compiled.existing("existing.fixture.x").codeRefs[0]) && Object.isFrozen(compiled.existing("existing.fixture.x").values));
  assert.throws(() => { compiled.entries[0].median = 9; }, TypeError);
  assert.throws(() => build([entry()], [record, record]), /duplicate existing record/);
  assert.throws(() => build([entry()], [{ ...record, tag: "[x]" }]), /tag/);
  assert.throws(() => build([entry()], [{ ...record, inventory: [] }]), /inventory/);
  assert.throws(() => build([entry()], [{ ...record, base: { engine: "sandbox", type: "car", keys: ["nope"] } }]), /legacy path/);
  assert.throws(() => build([entry()], [{ ...record, base: { type: "car", keys: ["v0"] } }]), /base needs engine, type and a non-empty keys/);
  assert.throws(() => build([entry()], [{ ...record, base: { engine: "sandbox", type: "car", keys: [] } }]), /base needs engine, type and a non-empty keys/);
  for (const values of [{ a: Infinity }, { a: NaN }, { a: "1" }, [1]]) assert.throws(() => build([entry()], [{ ...record, values }]), /values/, JSON.stringify(values));
  assert.throws(() => build([entry()], [{ ...record, note: 3 }]), /note/);
  assert.throws(() => build([entry()], [{ ...record, extra: 1 }]), /unknown field "extra"/);
  assert.doesNotThrow(() => build([entry()], [{ ...record, base: { engine: "sandbox", type: "car", keys: ["v0", "a", "comfort_decel_mps2"] } }]));
});

test("compile rejects an unknown entry field, so a typo cannot compile as a zero term", () => {
  for (const field of ["sigam", "gama", "loading", "deltas", "level2"]) rejects({ [field]: {} }, new RegExp(`unknown field "${field}"`), undefined);
});

test("the compiled set holds the branded purpose registry itself", () => {
  const compiled = build([entry()]);
  assert.ok(isRegistry(compiled.purposes));
  assert.ok(compiled.purposes.has("trait.fixture.time") && compiled.purposes.has("event.fixture.threshold") && compiled.purposes.has("latent.z1"));
  assert.equal(compiled.purposes.list.length, 4 + 2 * quantities.length);
  const real = compileParameterSet({ modelVersion: "v", entries: [], existing: [] });
  assert.deepEqual(real.purposes.list, PURPOSES.list);
});
