import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DATA } from "./index.js";
import { FIELDS, MODEL_ROLES, validateLibrary } from "./schema.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const models = new Map(DATA.models.map(m => [m.id, m]));
const classes = new Map(DATA.classes.map(c => [c.id, c]));
const sources = new Map(DATA.sources.map(s => [s.id, s]));

const CLASS_TABLE = {
  car: ["vehicle", "car.sedan"],
  motorcycle: ["vehicle", "motorcycle.scooter"],
  bicycle: ["vehicle", "bicycle.standard"],
  bus: ["vehicle", "bus.city"],
  heavy_vehicle: ["vehicle", "heavy_vehicle.rigid_truck"],
  articulated_vehicle: ["vehicle", "articulated_vehicle.semi_trailer"],
  pedestrian: ["person", "pedestrian.adult_male"],
  rider: ["person", "rider.adult_male"],
  surface: ["environment", "surface.dense_asphalt"],
  weather: ["environment", "weather.clear"],
  barrier: ["environment", "barrier.w_beam"],
  pole: ["environment", "pole.rigid_light"],
  tree: ["environment", "tree.medium"],
  curb: ["environment", "curb.barrier"],
  bollard: ["environment", "bollard.steel"],
  wall: ["environment", "wall.concrete"],
};

const MODEL_TABLE = {
  "planar-two-axle": ["dynamics", "implemented"],
  "single-track-lean": ["dynamics", "implemented"],
  "articulated-rigid-outline": ["dynamics", "implemented"],
  "articulated-multibody": ["dynamics", "planned"],
  "oriented-box-contact": ["contact", "implemented"],
  "front-geometry-contact": ["contact", "planned"],
  "campbell-zones": ["crush", "implemented"],
  "idm-sandbox": ["behaviour", "implemented"],
  "corridor-longitudinal": ["behaviour", "implemented"],
  ragdoll: ["dynamics", "implemented"],
  "rider-separation": ["dynamics", "implemented"],
  "pedestrian-walk": ["behaviour", "implemented"],
  "surface-friction-states": ["friction", "implemented"],
  "horne-hydroplaning": ["friction", "implemented"],
  "koschmieder-visibility": ["visibility", "implemented"],
  "rigid-fixed-object": ["structure", "implemented"],
  "breakaway-pole": ["structure", "planned"],
  "barrier-deflection": ["structure", "planned"],
  "box-template": ["render", "implemented"],
};

const CRUSH_FIELDS = ["front", "rear", "left", "right"].flatMap(zone => [`crush_${zone}_a_npm`, `crush_${zone}_b_npm2`, `crush_${zone}_max_m`]);
const modelsOf = classId => classes.get(classId).models.map(ref => ref.model);

test("every class in the spec table exists with its domain and default variant id", () => {
  assert.deepEqual([...classes.keys()].sort(), Object.keys(CLASS_TABLE).sort());
  for (const [id, [domain, defaultVariant]] of Object.entries(CLASS_TABLE)) {
    assert.equal(classes.get(id).domain, domain, id);
    assert.equal(classes.get(id).defaultVariant, defaultVariant, id);
    assert.match(classes.get(id).label, /\p{Script=Han}/u, `${id}: label is Traditional Chinese`);
  }
});

test("the shipped data validates with no errors and no warnings (every class has its default variant)", () => {
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
});

test("the model table matches the brief: ids, roles and statuses", () => {
  assert.deepEqual([...models.keys()].sort(), Object.keys(MODEL_TABLE).sort());
  for (const [id, [role, status]] of Object.entries(MODEL_TABLE)) {
    assert.equal(models.get(id).role, role, id);
    assert.equal(models.get(id).status, status, id);
    assert.ok(MODEL_ROLES.includes(models.get(id).role));
  }
});

test("each model carries its description in Traditional Chinese", () => {
  for (const model of models.values()) {
    for (const key of ["label", "summary", "equations"]) {
      assert.match(model[key], /\p{Script=Han}|[=+×·²]/u, `${model.id}.${key}`);
    }
    assert.match(model.label, /\p{Script=Han}/u, `${model.id}.label`);
    assert.ok(model.assumptions.length > 0 && model.validity.length > 0, `${model.id}: needs assumptions and validity`);
    assert.ok(["light", "detailed"].includes(model.fidelity));
  }
});

test("every implemented model points at a file that exists and contains the symbol", () => {
  for (const model of models.values()) {
    if (model.status !== "implemented") continue;
    assert.ok(model.implementations.length >= 1, `${model.id}: no implementation`);
    for (const { engine, path, symbol } of model.implementations) {
      const file = new URL(path, `file://${root}`);
      assert.ok(fs.existsSync(file), `${model.id}: ${path} does not exist`);
      assert.ok(fs.readFileSync(file, "utf8").includes(symbol), `${model.id}: "${symbol}" not found in ${path}`);
      assert.ok(typeof engine === "string" && engine !== "", `${model.id}: engine`);
    }
  }
});

test("native counterparts are listed for the models that have one", () => {
  const native = id => models.get(id).implementations.filter(i => i.engine === "native").map(i => i.path);
  assert.deepEqual(native("planar-two-axle").sort(), ["native/core/body.cpp", "native/core/wheel.cpp"]);
  assert.ok(native("oriented-box-contact").includes("native/core/contact.cpp"));
  assert.ok(native("campbell-zones").includes("native/core/damage.cpp"));
  assert.ok(native("corridor-longitudinal").includes("native/core/longitudinal.cpp"));
});

test("a planned model claims no implementation", () => {
  for (const model of models.values()) {
    if (model.status === "planned") assert.deepEqual(model.implementations, [], model.id);
  }
});

test("every model cites at least one source, and every cited source is fetched and dated", () => {
  const used = new Set();
  for (const model of models.values()) {
    assert.ok(model.references.length >= 1, `${model.id}: no reference`);
    for (const ref of model.references) {
      used.add(ref);
      const source = sources.get(ref);
      assert.ok(source, `${model.id}: reference ${ref} is not in the sources`);
      assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, ref);
      assert.ok(source.url && source.title && source.publisher, ref);
      if (source.kind === "repo-document") assert.ok(fs.existsSync(new URL(source.url, `file://${root}`)), `${ref}: ${source.url} does not exist`);
    }
  }
  // No orphan sources: each one is cited by a model, by a value record (variant or class behaviour) or by a legacy engine table.
  const cited = new Set(used);
  const scan = block => { for (const entry of Object.values(block ?? {})) if (entry?.source) cited.add(entry.source); };
  for (const variant of DATA.variants) { scan(variant.physical); for (const engine of Object.values(variant.behaviour ?? {})) scan(engine); }
  for (const cls of DATA.classes) for (const engine of Object.values(cls.behaviour ?? {})) scan(engine);
  for (const table of Object.values(DATA.legacy)) if (table.source) cited.add(table.source);
  // A fleet-composition share cites its source too, and a variant note may cite the ranking that justifies the choice of model.
  for (const shares of Object.values(DATA.composition)) scan(shares);
  for (const variant of DATA.variants) for (const id of sources.keys()) if (variant.note?.includes(id)) cited.add(id);
  for (const id of sources.keys()) assert.ok(cited.has(id), `source ${id} is not cited by any model, value or legacy table`);
  for (const source of sources.values()) {
    if (source.kind === "repo-document") assert.ok(fs.existsSync(new URL(source.url, `file://${root}`)), `${source.id}: ${source.url} does not exist`);
  }
});

test("sources read only as an abstract or catalogue page say so", () => {
  for (const source of sources.values()) {
    if (source.kind !== "abstract-only") continue;
    assert.ok(source.note && /摘要|目錄|頁面|abstract/i.test(source.note), `${source.id}: abstract-only needs a note on what was read`);
  }
});

test("class model lists use known models, matching roles, and every model is used by some class", () => {
  const used = new Set();
  for (const cls of classes.values()) {
    assert.ok(cls.models.length >= 1, cls.id);
    for (const ref of cls.models) {
      const model = models.get(ref.model);
      assert.ok(model, `${cls.id}: ${ref.model}`);
      assert.equal(model.role, ref.role, `${cls.id}: ${ref.model}`);
      used.add(ref.model);
    }
  }
  for (const id of models.keys()) assert.ok(used.has(id), `model ${id} is not used by any class`);
});

test("class model assignments follow the spec", () => {
  assert.deepEqual(modelsOf("car").filter(m => models.get(m).role === "dynamics"), ["planar-two-axle"]);
  assert.ok(modelsOf("car").includes("campbell-zones"));
  for (const id of ["motorcycle", "bicycle"]) {
    assert.ok(modelsOf(id).includes("single-track-lean"), id);
    assert.ok(!modelsOf(id).includes("planar-two-axle"), id);
  }
  assert.deepEqual(modelsOf("articulated_vehicle").filter(m => models.get(m).role === "dynamics").sort(), ["articulated-multibody", "articulated-rigid-outline"]);
  assert.ok(modelsOf("pedestrian").includes("ragdoll"));
  assert.ok(modelsOf("rider").includes("rider-separation"));
  // Spec 5.2: the surface uses state friction plus Horne; the film depth comes from the weather variant's rain.
  assert.ok(modelsOf("surface").includes("surface-friction-states") && modelsOf("surface").includes("horne-hydroplaning"));
  // Horne belongs to the surface only: the film depth comes from the weather variant's rain at run time, the pressure from the vehicle.
  assert.ok(modelsOf("weather").includes("koschmieder-visibility") && !modelsOf("weather").includes("horne-hydroplaning"));
  assert.deepEqual([...classes.values()].filter(c => modelsOf(c.id).includes("horne-hydroplaning")).map(c => c.id), ["surface"]);
  assert.ok(models.get("koschmieder-visibility").requires.includes("rain_mm_h"));
  // A rider is not handed to the ragdoll after separation: rider.js does ballistic flight and sliding.
  assert.ok(!modelsOf("rider").includes("ragdoll"));
  assert.ok(modelsOf("pole").includes("breakaway-pole"));
  assert.ok(modelsOf("barrier").includes("barrier-deflection"));
  for (const id of ["tree", "curb", "bollard", "wall"]) assert.ok(modelsOf(id).includes("rigid-fixed-object"), id);
});

test("planned models list the fields their design needs", () => {
  const needs = id => models.get(id).requires;
  for (const key of ["hitch_from_rear_axle_m", "trailer_length_m", "trailer_wheelbase_m", "trailer_mass_kg"]) assert.ok(needs("articulated-multibody").includes(key), key);
  for (const key of ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"]) assert.ok(needs("front-geometry-contact").includes(key), key);
  assert.ok(needs("breakaway-pole").includes("breakaway_energy_j") && needs("breakaway-pole").includes("fracture_moment_nm"));
  assert.ok(needs("barrier-deflection").includes("lateral_stiffness_npm") && needs("barrier-deflection").includes("dynamic_deflection_m"));
});

test("requires lists use real field keys without repeats, and fit the domains of the classes that list the model", () => {
  for (const model of models.values()) {
    assert.equal(new Set(model.requires).size, model.requires.length, `${model.id}: repeated field`);
    const users = [...classes.values()].filter(c => c.models.some(ref => ref.model === model.id));
    for (const key of model.requires) {
      assert.ok(Object.hasOwn(FIELDS, key), `${model.id}: ${key}`);
      for (const cls of users) assert.ok(FIELDS[key].domains.includes(cls.domain), `${model.id}: ${key} does not apply to ${cls.id} (${cls.domain})`);
    }
  }
});

test("hardcoded names the requires that the code still takes from constants", () => {
  for (const model of models.values()) {
    const hardcoded = model.hardcoded ?? [];
    for (const key of hardcoded) assert.ok(model.requires.includes(key), `${model.id}: ${key} is not in requires`);
    if (model.status === "planned") assert.ok(model.hardcoded === undefined, `${model.id}: planned models take no hardcoded`);
  }
  // Models whose engine reads a constant table rather than per-entity parameters.
  const all = id => assert.deepEqual([...models.get(id).hardcoded].sort(), [...models.get(id).requires].sort(), id);
  for (const id of ["rider-separation", "pedestrian-walk", "surface-friction-states", "articulated-rigid-outline", "idm-sandbox"]) all(id);
  // The corridor builds its profiles from the legacy snapshot (sub-project 2), so nothing it reads is a code constant.
  assert.equal(models.get("corridor-longitudinal").hardcoded, undefined);
  // STIFFNESS and VEHICLE_PRESETS are built from the legacy snapshot (sub-project 2): no crush or chassis field is a code
  // constant any more; only the tyre pressure default argument remains.
  assert.equal(models.get("campbell-zones").hardcoded, undefined);
  for (const key of CRUSH_FIELDS) assert.ok(models.get("campbell-zones").requires.includes(key), key);
  for (const id of ["planar-two-axle", "single-track-lean"]) assert.deepEqual(models.get(id).hardcoded, ["tyre_pressure_kpa"], id);
});

test("rider-separation says only motorcycle riders are handled today, not bicycle riders", () => {
  const model = models.get("rider-separation");
  const text = [model.summary, ...model.assumptions, ...model.validity].join("\n");
  assert.ok(!/機車或自行車/.test(model.summary));
  assert.match(model.summary, /機車/);
  assert.match(text, /自行車騎士[^\n]*(尚未實作|不處理|沒有)/);
  assert.ok(model.validity.some(v => /自行車/.test(v)));
  assert.ok(model.assumptions.some(a => /自行車/.test(a)));
});

test("quantities the implemented models read are fields, not assumption text", () => {
  const dynamics = ["steer_rate_radps", "brake_front_share", "rolling_resistance", "pitch_stiffness_nmprad", "pitch_damping_nmsprad"];
  const roll = ["roll_stiffness_nmprad", "roll_damping_nmsprad"];
  const planar = models.get("planar-two-axle"), lean = models.get("single-track-lean");
  for (const key of [...dynamics, ...roll]) {
    assert.ok(planar.requires.includes(key) && !planar.hardcoded.includes(key), `planar-two-axle ${key}`);
  }
  for (const key of dynamics) assert.ok(lean.requires.includes(key) && !lean.hardcoded.includes(key), `single-track-lean ${key}`);
  // A lean vehicle runs the pitch branch; its roll spring is zero in the table, so it is not a requirement.
  for (const key of roll) assert.ok(!lean.requires.includes(key), `single-track-lean ${key}`);
  const horne = models.get("horne-hydroplaning");
  assert.deepEqual(horne.requires, ["drainage_factor"]);
  assert.deepEqual(horne.hardcoded, ["drainage_factor"]);
  // Tyre pressure is a vehicle property: the tyre-bearing dynamics models require it, Horne does not.
  for (const model of [planar, lean]) assert.ok(model.requires.includes("tyre_pressure_kpa") && model.hardcoded.includes("tyre_pressure_kpa"), `${model.id} tyre_pressure_kpa`);
  const fixed = models.get("rigid-fixed-object");
  assert.ok(fixed.requires.includes("length_m") && !fixed.hardcoded, "rigid-fixed-object: length_m is caller-supplied, so required but not hardcoded");
  for (const model of models.values()) {
    for (const text of model.assumptions) assert.ok(!/沒有欄位|沒有對應欄位|沒有欄位入口|環境欄位沒有/.test(text) || model.status === "planned" || /慣量/.test(text), `${model.id}: ${text.slice(0, 40)}`);
  }
});
