import assert from "node:assert/strict";
import test from "node:test";

import { BEHAVIOUR_FIELDS, FIELDS, MODEL_ROLES, SOURCE_KINDS, STATUSES, validateLibrary } from "./schema.js";
import { fixture, val, withRiders } from "./test-fixture.mjs";

const errorsOf = data => validateLibrary(data).errors;
const mentions = (errors, text) => errors.some(e => e.includes(text));
const sedan = data => data.variants[0].physical;

test("vocabularies and field table match the brief", () => {
  assert.deepEqual(STATUSES, ["measured", "derived", "calibrated", "assumed", "legacy", "unavailable"]);
  assert.deepEqual(SOURCE_KINDS, ["standard", "paper", "dataset", "manufacturer", "regulation", "report", "abstract-only", "repo-document"]);
  assert.deepEqual(MODEL_ROLES, ["dynamics", "contact", "crush", "behaviour", "friction", "visibility", "structure", "render"]);
  assert.deepEqual(BEHAVIOUR_FIELDS.corridor, { acceleration: "m/s²", max_decel_mps2: "m/s²", comfort_decel_mps2: "m/s²", gap: "m" });
  assert.equal(FIELDS.crush_left_b_npm2.unit, "N/m²");
  assert.equal(FIELDS.mu_slide_wet_ice.unit, "1");
  assert.deepEqual(FIELDS.height_m.domains, ["vehicle", "person", "environment"]);
  assert.ok(FIELDS.width_m.domains.includes("person") && FIELDS.length_m.domains.includes("person"));
  for (const [key, spec] of Object.entries(FIELDS)) assert.ok(spec.min < spec.max && spec.label && spec.domains.length, key);
});

test("empty data and the fixture validate clean", () => {
  assert.deepEqual(validateLibrary({}), { errors: [], warnings: [] });
  assert.deepEqual(validateLibrary({ sources: [], models: [], classes: [], variants: [], composition: {}, legacy: {} }), { errors: [], warnings: [] });
  assert.deepEqual(validateLibrary(fixture()), { errors: [], warnings: [] });
});

test("an entry needs a known status", () => {
  const data = fixture();
  sedan(data).length_m.status = "guessed";
  assert.ok(mentions(errorsOf(data), "status"));
  delete sedan(data).length_m.status;
  assert.ok(mentions(errorsOf(data), "status"));
});

test("an entry's unit must equal the field's unit", () => {
  const data = fixture();
  sedan(data).length_m.unit = "mm";
  assert.ok(mentions(errorsOf(data), 'unit "mm" must be "m"'));
});

test("a source must exist, and is required unless assumed or unavailable", () => {
  const data = fixture();
  sedan(data).length_m.source = "nowhere";
  assert.ok(mentions(errorsOf(data), 'source "nowhere" does not exist'));
  delete sedan(data).length_m.source;
  assert.ok(mentions(errorsOf(data), "source is required"));
  for (const status of ["derived", "calibrated", "legacy"]) {
    const other = fixture();
    delete sedan(other).length_m.source;
    sedan(other).length_m.status = status;
    assert.ok(mentions(errorsOf(other), "source is required"), status);
  }
  const assumed = fixture();
  Object.assign(sedan(assumed).length_m, { status: "assumed", note: "typical" });
  delete sedan(assumed).length_m.source;
  assert.deepEqual(errorsOf(assumed), []);
});

test("assumed and unavailable entries need a note", () => {
  const data = fixture();
  sedan(data).length_m.status = "assumed";
  assert.ok(mentions(errorsOf(data), "needs a note"));
  const gone = fixture();
  delete gone.variants[1].physical.height_m.note;
  assert.ok(mentions(errorsOf(gone), "needs a note"));
});

test("unavailable if and only if the value is null", () => {
  const data = fixture();
  sedan(data).length_m.value = null;
  assert.ok(mentions(errorsOf(data), "null exactly when"));
  const reverse = fixture();
  reverse.variants[1].physical.height_m.value = 1.7;
  assert.ok(mentions(errorsOf(reverse), "null exactly when"));
});

test("a value must be finite and within the field's range", () => {
  for (const bad of [NaN, Infinity, "1.8"]) {
    const data = fixture();
    sedan(data).width_m.value = bad;
    assert.ok(mentions(errorsOf(data), "finite"), String(bad));
  }
  for (const bad of [-1, 300]) {
    const data = fixture();
    sedan(data).width_m.value = bad;
    assert.ok(mentions(errorsOf(data), "plausible range"), String(bad));
  }
});

test("a field must be known and apply to the class's domain", () => {
  const data = fixture();
  sedan(data).nonsense_m = val("length_m", 1);
  assert.ok(mentions(errorsOf(data), 'unknown field "nonsense_m"'));
  const wrongDomain = fixture();
  sedan(wrongDomain).stature_m = val("stature_m", 1.7);
  assert.ok(mentions(errorsOf(wrongDomain), "does not apply to domain"));
});

test("length, width and height apply to person variants too", () => {
  const { data } = withRiders(fixture());
  const rider = data.variants.find(v => v.id === "rider.adult");
  rider.physical = { length_m: val("length_m", 0.6), width_m: val("width_m", 0.5), height_m: val("height_m", 1.75) };
  assert.deepEqual(errorsOf(data), []);
});

test("names inherited from Object.prototype are unknown, not looked up (no throw)", () => {
  const data = fixture();
  sedan(data).constructor = val("length_m", 1);
  sedan(data).toString = val("length_m", 1);
  data.models[0].requires.push("constructor");
  data.classes[0].behaviour.constructor = {};
  data.classes[0].behaviour.sandbox.toString = { value: 1, unit: "m", status: "calibrated", source: "s1" };
  let result;
  assert.doesNotThrow(() => { result = validateLibrary(data); });
  assert.ok(mentions(result.errors, 'unknown field "constructor"'));
  assert.ok(mentions(result.errors, 'unknown field "toString"'));
  assert.ok(mentions(result.errors, 'requires unknown field "constructor"'));
  assert.ok(mentions(result.errors, 'unknown behaviour engine "constructor"'));
  assert.ok(mentions(result.errors, 'unknown key "toString"'));
});

test("ids are unique and every variant's class exists", () => {
  const dup = fixture();
  dup.variants.push({ ...dup.variants[0] });
  assert.ok(mentions(errorsOf(dup), 'duplicate id "car.sedan"'));
  const clash = fixture();
  clash.sources.push({ ...clash.sources[0], id: "car" });
  assert.ok(mentions(errorsOf(clash), 'duplicate id "car"'));
  const orphan = fixture();
  orphan.variants[1].class = "ghost";
  assert.ok(mentions(errorsOf(orphan), 'class "ghost" does not exist'));
});

test("defaultVariant must belong to its class", () => {
  const data = fixture();
  data.classes.push({ id: "bus", domain: "vehicle", label: "Bus", defaultVariant: "car.sedan", models: [] });
  assert.ok(mentions(errorsOf(data), 'belongs to class "car"'));
});

test("a missing defaultVariant is an error, or a warning when the class has no variants", () => {
  const withVariants = fixture();
  withVariants.classes[0].defaultVariant = "car.gone";
  const strict = validateLibrary(withVariants);
  assert.ok(mentions(strict.errors, 'defaultVariant "car.gone" is missing'));
  assert.deepEqual(strict.warnings, []);

  const empty = fixture();
  empty.classes.push({ id: "bus", domain: "vehicle", label: "Bus", defaultVariant: "bus.city", models: [] });
  const lenient = validateLibrary(empty);
  assert.deepEqual(lenient.errors, []);
  assert.ok(mentions(lenient.warnings, 'defaultVariant "bus.city" is missing'));
});

test("class model references must exist and match the role", () => {
  const data = fixture();
  data.classes[0].models.push({ role: "crush", model: "m.none" });
  assert.ok(mentions(errorsOf(data), 'model "m.none" does not exist'));
  const mismatch = fixture();
  mismatch.classes[0].models[0].role = "crush";
  assert.ok(mentions(errorsOf(mismatch), 'has role "dynamics", not "crush"'));
});

test("a model references real sources, a known role and known required fields", () => {
  const data = fixture();
  Object.assign(data.models[0], { references: ["s9"], role: "magic", requires: ["length_m", "bogus"] });
  const errors = errorsOf(data);
  assert.ok(mentions(errors, 'reference "s9"') && mentions(errors, 'role "magic"') && mentions(errors, 'unknown field "bogus"'));
});

test("a model record needs its descriptive text: label, summary, equations", () => {
  for (const key of ["label", "summary", "equations"]) {
    for (const bad of [undefined, "", "   ", 7]) {
      const data = fixture();
      if (bad === undefined) delete data.models[0][key]; else data.models[0][key] = bad;
      assert.ok(mentions(errorsOf(data), `model m.dyn: ${key} must be a non-empty string`), `${key}=${String(bad)}`);
    }
  }
});

test("a model's assumptions and validity are arrays of strings", () => {
  for (const key of ["assumptions", "validity"]) {
    for (const bad of [undefined, "text", [1], [""], [null]]) {
      const data = fixture();
      if (bad === undefined) delete data.models[0][key]; else data.models[0][key] = bad;
      assert.ok(mentions(errorsOf(data), `model m.dyn: ${key} must be an array of non-empty strings`), `${key}=${JSON.stringify(bad)}`);
    }
  }
  const ok = fixture();
  ok.models[0].assumptions = ["a", "b"];
  ok.models[0].validity = ["v"];
  assert.deepEqual(errorsOf(ok), []);
});

test("a model's implementations are { engine, path, symbol } strings", () => {
  const notArray = fixture();
  notArray.models[0].implementations = "physics/vehicle.js";
  assert.ok(mentions(errorsOf(notArray), "model m.dyn: implementations must be an array"));
  for (const missing of ["engine", "path", "symbol"]) {
    const data = fixture();
    delete data.models[0].implementations[0][missing];
    assert.ok(mentions(errorsOf(data), `model m.dyn: implementations[0].${missing} must be a non-empty string`), missing);
  }
  const notObject = fixture();
  notObject.models[0].implementations = ["x"];
  assert.ok(mentions(errorsOf(notObject), "model m.dyn: implementations[0] must be an object"));
});

test("an implemented model needs at least one implementation; a planned one may have none", () => {
  const implemented = fixture();
  implemented.models[0].implementations = [];
  assert.ok(mentions(errorsOf(implemented), 'model m.dyn: status "implemented" needs at least one implementation'));
  const planned = fixture();
  Object.assign(planned.models[0], { status: "planned", implementations: [] });
  assert.deepEqual(errorsOf(planned), []);
});

test("hardcoded is optional, an array of strings, and a subset of requires", () => {
  const ok = fixture();
  ok.models[0].hardcoded = ["length_m", "width_m"];
  assert.deepEqual(errorsOf(ok), []);
  const empty = fixture();
  empty.models[0].hardcoded = [];
  assert.deepEqual(errorsOf(empty), []);
  for (const bad of ["length_m", [1], [""], [null]]) {
    const data = fixture();
    data.models[0].hardcoded = bad;
    assert.ok(mentions(errorsOf(data), "model m.dyn: hardcoded must be an array of non-empty strings"), JSON.stringify(bad));
  }
  const outside = fixture();
  outside.models[0].hardcoded = ["length_m", "payload_kg"];
  assert.ok(mentions(errorsOf(outside), 'model m.dyn: hardcoded "payload_kg" is not in requires'));
});

test("a planned model does not take hardcoded", () => {
  const data = fixture();
  Object.assign(data.models[0], { status: "planned", implementations: [], hardcoded: ["length_m"] });
  assert.ok(mentions(errorsOf(data), "model m.dyn: a planned model must not list hardcoded"));
  const none = fixture();
  Object.assign(none.models[0], { status: "planned", implementations: [] });
  assert.deepEqual(errorsOf(none), []);
});

test("a model must be an object and still reports a bad fidelity or status", () => {
  const data = fixture();
  Object.assign(data.models[0], { fidelity: "ultra", status: "done" });
  const errors = errorsOf(data);
  assert.ok(mentions(errors, 'fidelity "ultra" must be light or detailed') && mentions(errors, 'status "done" must be implemented or planned'));
});

test("every variant needs an entry for each field its class's models require", () => {
  const data = fixture();
  delete data.variants[1].physical.height_m;
  assert.ok(mentions(errorsOf(data), 'variant car.suv: no entry for "height_m"'));
});

test("composition variants belong to the class and shares sum to 1", () => {
  const data = fixture();
  data.composition.car["car.suv"].value = 0.6;
  assert.ok(mentions(errorsOf(data), "sum to"));
  const near = fixture();
  near.composition.car["car.suv"].value = 0.305;
  assert.deepEqual(errorsOf(near), []);
  const stranger = fixture();
  stranger.classes.push({ id: "bus", domain: "vehicle", label: "Bus", defaultVariant: "bus.city", models: [] });
  stranger.variants.push({ id: "bus.city", class: "bus", label: "City", physical: {} });
  stranger.composition.car["bus.city"] = { value: 0, unit: "1", status: "assumed", note: "n" };
  assert.ok(mentions(errorsOf(stranger), 'variant "bus.city" does not belong'));
});

test("cross-check: centre of gravity below the roof", () => {
  const data = fixture();
  sedan(data).cg_height_m.value = 1.6;
  assert.ok(mentions(errorsOf(data), "cg_height_m"));
});

test("cross-check: bumper bottom below bumper top below the roof", () => {
  const swapped = fixture();
  sedan(swapped).bumper_bottom_m.value = 0.7;
  assert.ok(mentions(errorsOf(swapped), "bumper_bottom_m"));
  const tall = fixture();
  sedan(tall).bumper_top_m.value = 1.5;
  assert.ok(mentions(errorsOf(tall), "bumper_top_m"));
});

test("cross-check: wheelbase plus overhangs within 5% of the length", () => {
  const data = fixture();
  sedan(data).length_m.value = 5.2;
  assert.ok(mentions(errorsOf(data), "within 5%"));
  const absent = fixture();
  delete sedan(absent).overhang_rear_m;
  sedan(absent).length_m.value = 5.2;
  assert.ok(!mentions(errorsOf(absent), "within 5%"));
});

test("behaviour entries are checked against the behaviour field table", () => {
  const data = fixture();
  data.classes[0].behaviour.sandbox.v0.unit = "km/h";
  data.classes[0].behaviour.sandbox.zz = { value: 1, unit: "m", status: "calibrated", source: "s1" };
  data.variants[0].behaviour.corridor = { gap: { value: 2, unit: "m", status: "calibrated" } };
  data.variants[0].behaviour.unknown_engine = {};
  const errors = errorsOf(data);
  assert.ok(mentions(errors, 'unit "km/h" must be "m/s"'));
  assert.ok(mentions(errors, 'unknown key "zz"'));
  assert.ok(mentions(errors, "source is required"));
  assert.ok(mentions(errors, 'unknown behaviour engine "unknown_engine"'));
});

test("a source needs a known kind and its bibliographic fields", () => {
  const data = fixture();
  data.sources[0].kind = "blog";
  delete data.sources[0].url;
  const errors = errorsOf(data);
  assert.ok(mentions(errors, 'kind "blog"') && mentions(errors, "url is required"));
});

test("composition keys may name a host vehicle class: <class>@<host>", () => {
  const { data, mix } = withRiders(fixture());
  data.composition["rider@car"] = mix(0.9, 0.1);
  data.composition.rider = mix(0.5, 0.5);
  assert.deepEqual(errorsOf(data), []);
  // The host key's own shares must still sum to 1.
  data.composition["rider@car"] = mix(0.9, 0.3);
  assert.ok(mentions(errorsOf(data), "composition rider@car: shares sum to"));
});

test("a composition host must exist and be a vehicle class", () => {
  const { data, mix } = withRiders(fixture());
  data.composition["rider@ghost"] = mix(0.9, 0.1);
  assert.ok(mentions(errorsOf(data), 'host class "ghost" does not exist'));
  delete data.composition["rider@ghost"];
  data.composition["rider@rider"] = mix(0.9, 0.1);
  assert.ok(mentions(errorsOf(data), 'host class "rider" is not a vehicle class'));
  delete data.composition["rider@rider"];
  data.composition["rider@car@car"] = mix(0.9, 0.1);
  assert.ok(mentions(errorsOf(data), "key must be"));
  delete data.composition["rider@car@car"];
  data.composition["nobody@car"] = mix(0.9, 0.1);
  assert.ok(mentions(errorsOf(data), "class does not exist"));
});

test("occupancy is per vehicle host, counts are whole numbers and shares sum to 1", () => {
  const data = fixture();
  const share = value => ({ value, unit: "1", status: "assumed", note: "n" });
  data.occupancy = { car: { 0: share(0.8), 1: share(0.2) } };
  assert.deepEqual(errorsOf(data), []);
  data.occupancy.car[1] = share(0.3);
  assert.ok(mentions(errorsOf(data), "occupancy car: shares sum to"));
  data.occupancy.car = { 0: share(0.5), "1.5": share(0.5) };
  assert.ok(mentions(errorsOf(data), "must be a whole number"));
  data.occupancy = { ghost: { 0: share(1) } };
  assert.ok(mentions(errorsOf(data), "host must be an existing vehicle class"));
});

test("legacy rows must name a real variant or class", () => {
  const data = fixture();
  data.legacy = { sandbox: { file: "f", types: { car: { variant: "car.sedan", values: {} }, ghost: { variant: "nope.x", values: {} } } } };
  const errors = errorsOf(data);
  assert.equal(errors.length, 1);
  assert.ok(mentions(errors, "legacy sandbox.ghost"));
});

test("a legacy row with a null variant is valid; an undefined variant is not", () => {
  const data = fixture();
  data.legacy = { sandbox: { types: { obstacle: { variant: null, values: { length: 2 } }, car: { variant: "car.sedan", values: {} } } } };
  assert.deepEqual(errorsOf(data), []);
  data.legacy.sandbox.types.ghost = { values: {} };
  assert.ok(mentions(errorsOf(data), "legacy sandbox.ghost"));
});

test("a legacy engine's source must exist when given", () => {
  const data = fixture();
  data.legacy = { sandbox: { source: "s1", types: {} } };
  assert.deepEqual(errorsOf(data), []);
  data.legacy.sandbox.source = "nope";
  assert.ok(mentions(errorsOf(data), 'legacy sandbox: source "nope" does not exist'));
});

test("fields added for the implemented models carry their units, ranges and domains", () => {
  const expected = {
    steer_rate_radps: "rad/s", brake_front_share: "1", rolling_resistance: "1", tyre_pressure_kpa: "kPa", drainage_factor: "1",
    pitch_stiffness_nmprad: "N·m/rad", roll_stiffness_nmprad: "N·m/rad", pitch_damping_nmsprad: "N·m·s/rad", roll_damping_nmsprad: "N·m·s/rad",
  };
  for (const [key, unit] of Object.entries(expected)) assert.equal(FIELDS[key]?.unit, unit, key);
  assert.ok(FIELDS.length_m.domains.includes("environment"));
  // Tyre pressure is a vehicle property and drainage a road-surface property.
  assert.deepEqual(FIELDS.tyre_pressure_kpa.domains, ["vehicle"]);
  assert.deepEqual(FIELDS.drainage_factor.domains, ["environment"]);
  // Suspension springs may legitimately be zero (a two-wheeler has no roll spring).
  for (const key of ["roll_stiffness_nmprad", "roll_damping_nmsprad", "pitch_stiffness_nmprad", "pitch_damping_nmsprad"]) assert.equal(FIELDS[key].min, 0, key);
  const data = fixture();
  sedan(data).steer_rate_radps = { value: 0.9, unit: "rad/s", source: "s1", status: "legacy" };
  assert.deepEqual(errorsOf(data), []);
  sedan(data).tyre_pressure_kpa = { value: 230, unit: "kpa", source: "s1", status: "legacy" };
  assert.ok(mentions(errorsOf(data), 'unit "kpa" must be "kPa"'));
});
