import assert from "node:assert/strict";
import test from "node:test";

import { compileLibrary } from "./compile.js";
import { DATA, LIBRARY } from "./index.js";
import { fixture, withRiders } from "./test-fixture.mjs";

const lib = () => compileLibrary(fixture());

test("the shipped data compiles, is frozen, and only warns about default variants not yet written", () => {
  assert.ok(Object.isFrozen(LIBRARY));
  assert.ok(Array.isArray(LIBRARY.classes) && LIBRARY.classes.length > 0);
  assert.equal(LIBRARY.classes.length, DATA.classes.length);
  // Until the variants land, every warning is a missing default variant; nothing else may warn.
  assert.ok(LIBRARY.warnings.every(w => /^class \S+: defaultVariant "\S+" is missing$/.test(w)), LIBRARY.warnings.join("\n"));
  assert.equal(LIBRARY.resolve("no_such_class"), -1);
});

test("compile builds index, class numbers and default variants in data order", () => {
  const L = lib();
  assert.deepEqual(L.classes, ["car"]);
  assert.deepEqual(L.variants, ["car.sedan", "car.suv"]);
  assert.equal(L.index.get("car.suv"), 1);
  assert.ok(L.classOf instanceof Int32Array);
  assert.deepEqual([...L.classOf], [0, 0]);
  assert.equal(L.defaultOf.get("car"), 0);
  assert.ok(L.fields.get("length_m") instanceof Float64Array);
  assert.deepEqual([...L.fields.get("length_m")], [4.6, 4.8]);
  assert.ok(Object.isFrozen(L));
});

test("resolve: exact variant, class default, unknown variant with one warning, unknown class", () => {
  const L = lib();
  assert.equal(L.resolve("car.suv"), 1);
  assert.equal(L.resolve("car"), 0);
  assert.equal(L.warnings.length, 0);
  assert.equal(L.resolve("car.hatchback"), 0);
  assert.equal(L.resolve("car.hatchback"), 0);
  assert.equal(L.warnings.length, 1);
  assert.match(L.warnings[0], /car\.hatchback/);
  assert.equal(L.resolve("car.other"), 0);
  assert.equal(L.warnings.length, 2);
  assert.equal(L.resolve("spaceship"), -1);
  assert.equal(L.resolve("spaceship.x"), -1);
  assert.equal(L.resolve(""), -1);
  assert.equal(L.resolve(undefined), -1);
  assert.equal(L.warnings.length, 2);
});

test("a missing physical value stays NaN: a variant never borrows from the class default", () => {
  const L = lib();
  const i = L.index.get("car.suv");
  assert.ok(Number.isNaN(L.value(i, "height_m")));
  assert.equal(L.value(i, "length_m"), 4.8);
  assert.equal(L.fallbacks.length, 0);
});

test("NaN when the variant has no value, or the key or variant is unknown", () => {
  const L = lib();
  assert.ok(Number.isNaN(L.value(1, "payload_kg")));
  assert.ok(Number.isNaN(L.value(0, "payload_kg")));
  assert.ok(Number.isNaN(L.value(1, "no_such_key")));
  assert.ok(Number.isNaN(L.value(99, "length_m")));
  assert.ok(!L.fallbacks.some(f => f.field === "payload_kg"));
});

test("behaviour value comes from the variant, else the class", () => {
  const L = lib();
  assert.equal(L.behaviour.get("sandbox.v0")[0], 16);
  assert.equal(L.behaviour.get("sandbox.v0")[1], 14);
  assert.equal(L.behaviour.get("sandbox.T")[0], 1.2);
  assert.ok(Number.isNaN(L.behaviour.get("sandbox.s0")[0]));
  assert.ok(Number.isNaN(L.behaviour.get("corridor.gap")[1]));
});

test("view returns frozen objects, omits missing values and picks the layer", () => {
  const L = lib();
  const physical = L.view("car.suv", { layer: "physical" });
  assert.ok(Object.isFrozen(physical));
  assert.equal(physical.length_m, 4.8);
  assert.ok(!("height_m" in physical));
  assert.ok(!("payload_kg" in physical));
  assert.throws(() => { "use strict"; physical.length_m = 1; }, TypeError);
  const behaviour = L.view("car.suv", { layer: "behaviour", engine: "sandbox" });
  assert.ok(Object.isFrozen(behaviour));
  assert.deepEqual({ ...behaviour }, { v0: 14, T: 1.2 });
  assert.deepEqual({ ...L.view("car", { layer: "behaviour", engine: "sandbox" }) }, { v0: 16, T: 1.2 });
  assert.deepEqual({ ...L.view("nothing", { layer: "physical" }) }, {});
  assert.throws(() => L.view("car", { layer: "behaviour" }), /engine/);
  assert.throws(() => L.view("car", { layer: "behaviour", engine: "constructor" }), /unknown behaviour engine/);
  assert.throws(() => L.view("car", { layer: "x" }), /layer/);
});

test("entry returns the frozen source record and leaves the input data unfrozen", () => {
  const data = fixture();
  const L = compileLibrary(data);
  assert.equal(L.entry("car.sedan").label, "Sedan");
  assert.equal(L.entry("car").domain, "vehicle");
  assert.equal(L.entry("m.dyn").role, "dynamics");
  assert.equal(L.entry("s1").kind, "standard");
  assert.equal(L.entry("nope"), undefined);
  assert.ok(Object.isFrozen(L.entry("car.sedan")) && Object.isFrozen(L.entry("car.sedan").physical.length_m));
  assert.ok(!Object.isFrozen(data.variants[0]));
});

test("composition follows data order and gives variant numbers", () => {
  const data = fixture();
  data.composition.car = {
    "car.suv": data.composition.car["car.suv"],
    "car.sedan": data.composition.car["car.sedan"],
  };
  const L = compileLibrary(data);
  assert.deepEqual(L.composition("car").map(c => ({ ...c })), [{ variant: 1, share: 0.3 }, { variant: 0, share: 0.7 }]);
  assert.deepEqual([...L.composition("bus")], []);
});

test("occupancy gives passenger counts with shares per host class", () => {
  const data = fixture();
  data.occupancy = { car: { 0: { value: 0.75, unit: "1", status: "assumed", note: "n" }, 2: { value: 0.25, unit: "1", status: "assumed", note: "n" } } };
  const L = compileLibrary(data);
  assert.deepEqual(L.occupancy("car").map(o => ({ ...o })), [{ passengers: 0, share: 0.75 }, { passengers: 2, share: 0.25 }]);
  assert.deepEqual([...L.occupancy("bus")], []);
});

test("composition(class, host) prefers the host mix and falls back to the plain mix", () => {
  const { data, mix } = withRiders(fixture());
  data.composition.rider = mix(0.5, 0.5);
  data.composition["rider@car"] = mix(0.9, 0.1);
  const L = compileLibrary(data);
  const shares = list => list.map(c => c.share);
  assert.deepEqual(shares(L.composition("rider", "car")), [0.9, 0.1]);
  assert.deepEqual(shares(L.composition("rider")), [0.5, 0.5]);
  // No "rider@bus" mix: the plain one applies, and an unknown host does not throw.
  assert.deepEqual(shares(L.composition("rider", "bus")), [0.5, 0.5]);
  // Without a plain mix and without a matching host: empty.
  delete data.composition.rider;
  assert.deepEqual([...compileLibrary(data).composition("rider", "bus")], []);
});

test("compileLibrary throws with every validation error in the message", () => {
  const data = fixture();
  data.variants[0].physical.width_m.value = -3;
  data.variants[1].physical.length_m.status = "guessed";
  data.classes[0].models[0].model = "m.none";
  assert.throws(() => compileLibrary(data), error => {
    assert.match(error.message, /width_m/);
    assert.match(error.message, /guessed/);
    assert.match(error.message, /m\.none/);
    return true;
  });
});

test("a data key named like an Object.prototype member is reported, not a crash", () => {
  const data = fixture();
  data.variants[0].physical.constructor = { value: 1, unit: "m", status: "measured", source: "s1" };
  data.classes[0].behaviour.constructor = {};
  assert.throws(() => compileLibrary(data), error => {
    assert.ok(error instanceof Error && !(error instanceof TypeError));
    assert.match(error.message, /unknown field "constructor"/);
    assert.match(error.message, /unknown behaviour engine "constructor"/);
    return true;
  });
});

test("validation warnings carry over to the compiled library", () => {
  const data = fixture();
  data.classes.push({ id: "bus", domain: "vehicle", label: "Bus", defaultVariant: "bus.city", models: [] });
  const L = compileLibrary(data);
  assert.equal(L.resolve("bus"), -1);
  assert.match(L.warnings[0], /bus\.city/);
});
