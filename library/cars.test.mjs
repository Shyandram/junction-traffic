import assert from "node:assert/strict";
import test from "node:test";

import { DATA, LIBRARY } from "./index.js";
import { LEGACY } from "./data/legacy.js";
import { NHTSA, crashDefaultClass, meanNormalised } from "./data/variants/car-reference.js";
import { SOURCES as CAR_SOURCES } from "./data/sources/cars.js";
import { validateLibrary } from "./schema.js";

const IDS = ["car.sedan", "car.suv", "car.taxi", "car.van", "car.light_truck", "car.police", "car.ambulance"];
const TEMPLATES = ["sedan", "suv", "taxi", "van", "light_truck", "police", "ambulance"];
const variants = new Map(DATA.variants.filter(v => v.class === "car").map(v => [v.id, v]));
const sources = new Map(DATA.sources.map(s => [s.id, s]));
const phys = id => variants.get(id).physical;
const carModels = DATA.classes.find(c => c.id === "car").models.map(ref => DATA.models.find(m => m.id === ref.model));
const required = [...new Set(carModels.flatMap(m => m.requires))];

test("the car class has exactly the seven variants, each with a Chinese label and a render template", () => {
  assert.deepEqual([...variants.keys()].sort(), [...IDS].sort());
  IDS.forEach((id, i) => {
    assert.match(variants.get(id).label, /[一-鿿]/, id);
    assert.equal(variants.get(id).render.template, TEMPLATES[i], id);
  });
});

test("every car variant carries every field its models require", () => {
  assert.ok(required.length > 30);
  for (const id of IDS) for (const key of required) assert.ok(phys(id)[key], `${id}.${key}`);
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
});

test("every measured, derived or calibrated car value cites a fetched source and explains itself", () => {
  for (const id of IDS) {
    for (const [key, entry] of Object.entries(phys(id))) {
      assert.ok(entry.note, `${id}.${key}: needs a note`);
      if (!["measured", "derived", "calibrated"].includes(entry.status)) continue;
      const source = sources.get(entry.source);
      assert.ok(source, `${id}.${key}: source ${entry.source}`);
      if (source.kind === "repo-document" && entry.status === "calibrated") {
        // A value fitted in this repo: the note names the tests and the method, and the fitted data is a fetched source.
        assert.match(entry.note, /擬合.*方法/, `${id}.${key}`);
        const data = sources.get("nhtsa-vehdb-ncap-frontal");
        assert.match(data.url, /^https:\/\//);
        assert.match(data.retrieved, /^\d{4}-\d{2}-\d{2}$/);
        for (const testNo of data.title.match(/\d{5}/g).filter(no => no !== "15647")) assert.match(entry.note, new RegExp(testNo), `${id}.${key}`);
        continue;
      }
      if (source.kind === "repo-document") {
        // Only an engine value scaled to this vehicle may cite an engine table, and its note must say how.
        assert.equal(entry.status, "derived", `${id}.${key}`);
        assert.match(entry.note, /legacy: .*(質量比|迎風面積比)/, `${id}.${key}`);
        continue;
      }
      assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, entry.source);
      assert.match(source.url, /^https:\/\//, entry.source);
      // The note is the provenance: where in the source the number is, or the formula that produced it.
      assert.ok(entry.note.length >= 5, `${id}.${key}: note too short`);
      if (entry.status === "derived") assert.match(entry.note, /[×=平均÷]/, `${id}.${key}: derived needs the method`);
    }
  }
});

test("a sourced value that replaced a legacy engine value keeps the old number in its note", () => {
  for (const id of ["car.sedan", "car.van"]) {
    const replaced = Object.entries(phys(id)).filter(([, e]) => ["measured", "derived"].includes(e.status) && /legacy: /.test(e.note));
    assert.ok(replaced.length >= 8, `${id}: only ${replaced.length} replaced entries carry legacy:`);
  }
  const sedan = phys("car.sedan");
  // The old numbers, and which engine they came from, are still readable.
  assert.match(sedan.curb_mass_kg.note, /legacy: 1500（legacy-physics_vehicle/);
  assert.match(sedan.curb_mass_kg.note, /sandbox car\.mass = 1400/);
  assert.match(phys("car.van").curb_mass_kg.note, /legacy: 2300（legacy-physics_vehicle/);
  // Variants without a legacy counterpart have nothing to keep.
  for (const [key, entry] of Object.entries(phys("car.suv"))) assert.notEqual(entry.status, "legacy", `car.suv.${key}`);
});

test("front-end geometry stays unavailable with the reason written down", () => {
  for (const id of IDS) {
    for (const key of ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"]) {
      assert.equal(phys(id)[key].status, "unavailable", `${id}.${key}`);
      assert.match(phys(id)[key].note, /^待出處調查；.*R127/, `${id}.${key}`);
    }
  }
});

test("centre of gravity and inertia reproduce from the NHTSA rows and the spec-sheet size", () => {
  const sedan = phys("car.sedan");
  const k = meanNormalised([482, 453, 496, 455, 454]);
  assert.equal(sedan.cg_height_m.value, Number((k.hOverRoof * 1.435).toFixed(3)));
  assert.equal(sedan.cg_from_front_axle_m.value, Number((k.aOverL * 2.7).toFixed(3)));
  assert.equal(sedan.inertia_yaw_kgm2.value, Math.round(k.kYaw * 1275 * (2.7 / 2) ** 2));
  // The CG sits below half the roof height plus a margin wherever a CG exists (the radius of gyration has its own test).
  for (const id of IDS) {
    const body = phys(id);
    if (body.cg_height_m.status === "unavailable") continue;
    assert.ok(body.cg_height_m.value < body.height_m.value / 2 + 0.1, id);
  }
  for (const row of Object.values(NHTSA)) assert.ok(row.a > 0 && row.a < row.wb && row.h < row.roof, row.name);
});

test("front crush stiffness is the CRASH default class of the wheelbase (Batista 2005 Table 2), for passenger cars only", () => {
  assert.equal(crashDefaultClass(2.7).cls, 3);
  assert.equal(crashDefaultClass(2.825).cls, 4);
  assert.equal(crashDefaultClass(3.4), undefined);
  // Classes 5 and 6 are not in the table: their B·W does not match the paper's own K.
  assert.equal(crashDefaultClass(3.0), undefined);
  // car.sedan (the engine's car) is fitted to the NCAP tests instead (physics/crush-fit.test.mjs checks the value); its note
  // keeps the CRASH class-3 pair as the unused alternative. The other passenger variants keep the CRASH class.
  for (const key of ["crush_front_a_npm", "crush_front_b_npm2"]) {
    assert.equal(phys("car.sedan")[key].status, "calibrated", key);
    assert.equal(phys("car.sedan")[key].source, "junction-ncap-frontal-crush-fit", key);
  }
  assert.match(phys("car.sedan").crush_front_a_npm.note, new RegExp(`${crashDefaultClass(2.7).a}.*${crashDefaultClass(2.7).b}`));
  assert.equal(phys("car.police").crush_front_a_npm.value, crashDefaultClass(2.72).a);
  assert.match(phys("car.police").crush_front_a_npm.note, /original table|沒有指出原始表/);
  assert.doesNotMatch(JSON.stringify(DATA.sources.filter(s => s.id.startsWith("batista"))), /NHTSA 的 CRASH3 預設值/);
  // Vans and trucks have no class in the source, and rear and side zones are not in it at all.
  for (const id of ["car.van", "car.light_truck", "car.ambulance"]) assert.equal(phys(id).crush_front_a_npm.status, "unavailable", id);
  for (const id of IDS) assert.equal(phys(id).crush_rear_a_npm.status, "unavailable", id);
});

test("an unavailable value compiles to NaN: a variant never borrows from the sedan", () => {
  const view = LIBRARY.view("car.light_truck", { layer: "physical" });
  assert.ok(!("crush_front_a_npm" in view));
  assert.ok(Number.isNaN(LIBRARY.value(LIBRARY.resolve("car.light_truck"), "crush_front_a_npm")));
  assert.equal(LIBRARY.fallbacks.length, 0);
  // Sourced fields are the variant's own.
  assert.equal(view.length_m, 4.96);
  assert.equal(LIBRARY.view("car.ambulance", { layer: "physical" }).wheelbase_m, 3.4);
});

test("a legacy entry is kept only where its engine preset is within 10% of the variant's sourced mass and length", () => {
  const presetFor = { "car.sedan": "car", "car.van": "van" };
  const within = (a, b) => Math.abs(a - b) / b <= 0.10;
  for (const id of IDS) {
    const body = phys(id);
    for (const [key, entry] of Object.entries(body)) {
      if (entry.status !== "legacy") continue;
      // The friction functions' default tyre pressure belongs to no per-vehicle preset.
      if (entry.source === "legacy-weather_surface") continue;
      const preset = LEGACY.physics_vehicle.types[presetFor[id]]?.values;
      assert.ok(preset, `${id}.${key}: legacy entry with no engine preset to compare`);
      assert.ok(within(preset.mass, body.curb_mass_kg.value) && within(preset.length, body.length_m.value),
        `${id}.${key}: legacy preset ${preset.mass} kg / ${preset.length} m vs sourced ${body.curb_mass_kg.value} kg / ${body.length_m.value} m`);
    }
  }
  // The rule has teeth: today's two legacy presets fail it, which is why their entries were scaled or dropped.
  assert.equal(within(LEGACY.physics_vehicle.types.car.values.mass, phys("car.sedan").curb_mass_kg.value), false);
  assert.equal(within(LEGACY.physics_vehicle.types.van.values.mass, phys("car.van").curb_mass_kg.value), false);
  // Every scaled entry says which ratio it used, and the ratio is the sourced mass over the preset mass.
  const scaled = phys("car.van").cornering_front_npr;
  assert.equal(scaled.status, "derived");
  assert.equal(scaled.value, Math.round(LEGACY.physics_vehicle.types.van.values.corneringFront * 1235 / LEGACY.physics_vehicle.types.van.values.mass));
  assert.match(scaled.note, /質量比 1235 ÷ 2300/);
});

test("yaw radius of gyration over overall length is plausible for every variant that has an inertia", () => {
  const radii = {};
  for (const id of IDS) {
    const body = phys(id);
    if (body.inertia_yaw_kgm2.status === "unavailable") continue;
    radii[id] = Math.sqrt(body.inertia_yaw_kgm2.value / body.curb_mass_kg.value) / body.length_m.value;
    assert.ok(radii[id] > 0.26 && radii[id] < 0.34, `${id}: radius / length ${radii[id].toFixed(3)}`);
  }
  // The cab-over small truck's wheelbase normalisation gave 0.235; it carries no inertia rather than a wrong one.
  assert.equal(phys("car.light_truck").inertia_yaw_kgm2.status, "unavailable");
  assert.equal(phys("car.light_truck").cg_from_front_axle_m.status, "unavailable");
  assert.equal(Object.keys(radii).length, 6);
});

test("the car mix sums to one and every share says where it comes from", () => {
  const mix = DATA.composition.car;
  assert.deepEqual(Object.keys(mix).sort(), [...IDS].sort());
  const sum = Object.values(mix).reduce((total, e) => total + e.value, 0);
  assert.ok(Math.abs(sum - 1) <= 0.01, `sum ${sum}`);
  for (const [id, entry] of Object.entries(mix)) {
    assert.ok(["derived", "assumed"].includes(entry.status), id);
    assert.ok(entry.note.length > 20, id);
    if (entry.status === "derived") assert.ok(sources.has(entry.source), id);
  }
  assert.equal(mix["car.taxi"].status, "derived");
  assert.ok(Math.abs(mix["car.taxi"].value - 92768 / 8439896) < 0.001);
  assert.equal(LIBRARY.composition("car").length, 7);
});

test("the car sources are web pages or documents opened on a date, none read from memory", () => {
  assert.ok(CAR_SOURCES.length >= 18);
  for (const s of CAR_SOURCES) {
    assert.ok(s.url.startsWith("https://"), s.id);
    assert.match(s.retrieved, /^\d{4}-\d{2}-\d{2}$/, s.id);
    assert.ok(s.note && s.note.length > 10, `${s.id}: needs a note on how it was read`);
    assert.notEqual(s.kind, "repo-document", s.id);
    assert.ok(DATA.sources.includes(s), s.id);
  }
  // Maker pages in this batch are the toyota.jp ones; the spec aggregators are reports.
  for (const s of CAR_SOURCES.filter(s => s.kind === "manufacturer")) assert.match(s.url, /toyota\.jp/, s.id);
});
