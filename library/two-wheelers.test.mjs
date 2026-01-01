import assert from "node:assert/strict";
import test from "node:test";

import { DATA, LIBRARY } from "./index.js";
import { LEGACY } from "./data/legacy.js";
import { SOURCES as TWO_WHEELER_SOURCES } from "./data/sources/two-wheelers.js";
import { BICYCLE_HELMET_G, CHILD_P50, NAHSIT, YOUTH_HELMET_G, cgRatio, hipRatio, mean, pooled } from "./data/variants/people-reference.js";
import { validateLibrary } from "./schema.js";

const MOTORCYCLES = ["motorcycle.scooter", "motorcycle.e_scooter", "motorcycle.underbone", "motorcycle.heavy"];
const MC_TEMPLATES = ["scooter", "e_scooter", "underbone", "heavy_motorcycle"];
const BICYCLES = ["bicycle.standard", "bicycle.e_bike"];
const PEDESTRIANS = ["pedestrian.adult_male", "pedestrian.adult_female", "pedestrian.elderly_male", "pedestrian.elderly_female", "pedestrian.child_young",
  "pedestrian.child_older", "pedestrian.pregnant", "pedestrian.stroller", "pedestrian.wheelchair"];
const RIDERS = ["rider.adult_male", "rider.adult_female", "rider.elderly_male", "rider.elderly_female", "rider.delivery", "rider.passenger_adult",
  "rider.passenger_child", "rider.cyclist_commuter", "rider.cyclist_sport", "rider.cyclist_child", "rider.cyclist_elderly"];

const variants = new Map(DATA.variants.map(v => [v.id, v]));
const sources = new Map(DATA.sources.map(s => [s.id, s]));
const phys = id => variants.get(id).physical;
const val = (id, key) => phys(id)[key]?.value;
const requiredFor = classId => {
  const cls = DATA.classes.find(c => c.id === classId);
  return [...new Set(cls.models.flatMap(ref => DATA.models.find(m => m.id === ref.model).requires))];
};
const within = (a, b, fraction) => Math.abs(a - b) / b <= fraction;
const idsOf = classId => DATA.variants.filter(v => v.class === classId).map(v => v.id);

test("the four classes have exactly the variants the brief lists, with Chinese labels and render templates on the vehicles", () => {
  assert.deepEqual(idsOf("motorcycle").sort(), [...MOTORCYCLES].sort());
  assert.deepEqual(idsOf("bicycle").sort(), [...BICYCLES].sort());
  assert.deepEqual(idsOf("pedestrian").sort(), [...PEDESTRIANS].sort());
  assert.deepEqual(idsOf("rider").sort(), [...RIDERS].sort());
  for (const id of [...MOTORCYCLES, ...BICYCLES, ...PEDESTRIANS, ...RIDERS]) assert.match(variants.get(id).label, /[一-鿿]/, id);
  MOTORCYCLES.forEach((id, i) => assert.equal(variants.get(id).render.template, MC_TEMPLATES[i], id));
  assert.equal(variants.get("bicycle.standard").render.template, "bicycle");
  assert.equal(variants.get("bicycle.e_bike").render.template, "e_bike");
  for (const id of ["motorcycle.scooter", "bicycle.standard", "pedestrian.adult_male", "rider.adult_male"]) {
    assert.ok(DATA.classes.some(c => c.defaultVariant === id), `${id} stays a default`);
  }
});

test("every variant carries every field its class's models require, plus the person fields, and validation is clean", () => {
  for (const id of [...MOTORCYCLES, ...BICYCLES]) for (const key of requiredFor(variants.get(id).class)) assert.ok(phys(id)[key], `${id}.${key}`);
  for (const id of PEDESTRIANS) for (const key of [...requiredFor("pedestrian"), "cg_height_m", "hip_height_m"]) assert.ok(phys(id)[key], `${id}.${key}`);
  for (const id of RIDERS) for (const key of [...requiredFor("rider"), "cg_height_m", "hip_height_m", "helmet_mass_kg", "cargo_mass_kg"]) assert.ok(phys(id)[key], `${id}.${key}`);
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
});

test("every measured, derived or calibrated value cites a fetched source and explains itself", () => {
  for (const id of [...MOTORCYCLES, ...BICYCLES, ...PEDESTRIANS, ...RIDERS]) {
    for (const [key, entry] of Object.entries(phys(id))) {
      assert.ok(entry.note, `${id}.${key}: needs a note`);
      if (!["measured", "derived", "calibrated"].includes(entry.status)) continue;
      const source = sources.get(entry.source);
      assert.ok(source, `${id}.${key}: source ${entry.source}`);
      if (source.kind === "repo-document") {
        // Only a footprint scaled from the engine's square may cite an engine table, and it says which ratio it used.
        assert.equal(entry.status, "derived", `${id}.${key}`);
        assert.match(entry.note, /legacy: .*身高比|legacy: .*按身高比縮放/, `${id}.${key}`);
        continue;
      }
      assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, entry.source);
      assert.match(source.url, /^https:\/\//, entry.source);
      assert.ok(entry.note.length >= 5, `${id}.${key}: note too short`);
      if (entry.status === "derived") assert.match(entry.note, /[×=平均÷+]/, `${id}.${key}: derived needs the method`);
    }
  }
});

test("no two-wheeler value comes from a rider-inclusive engine preset; sourced values replace them and keep the old number", () => {
  // Every engine two-wheeler preset is bike plus rider (230 kg and 95 kg include the rider), the library's values are the vehicle alone.
  assert.ok(LEGACY.physics_vehicle.types.motorcycle.values.mass > 200 && LEGACY.physics_vehicle.types.bicycle.values.mass > 90);
  for (const id of [...MOTORCYCLES, ...BICYCLES]) {
    for (const [key, entry] of Object.entries(phys(id))) {
      // The friction functions' default tyre pressure belongs to no per-vehicle preset.
      if (entry.source === "legacy-weather_surface") continue;
      assert.notEqual(entry.status, "legacy", `${id}.${key}: a rider-inclusive engine preset value was kept`);
      assert.ok(!/^legacy-(physics_vehicle|physics_damage|corridor|sandbox|render_height)$/.test(entry.source ?? ""), `${id}.${key}: cites ${entry.source}`);
    }
  }
  assert.equal(phys("motorcycle.scooter").tyre_pressure_kpa.status, "legacy");
  // The scooter preset is also more than 10% off the sourced scooter (102 kg, 1.8 m), and the note says so.
  const preset = LEGACY.physics_vehicle.types.motorcycle.values;
  assert.equal(within(preset.mass, val("motorcycle.scooter", "curb_mass_kg"), 0.1), false);
  assert.equal(within(preset.length, val("motorcycle.scooter", "length_m"), 0.1), false);
  const scooter = phys("motorcycle.scooter");
  for (const key of ["cornering_front_npr", "pitch_stiffness_nmprad", "cda_m2", "crush_front_a_npm", "inertia_yaw_kgm2"]) {
    assert.equal(scooter[key].status, "unavailable", key);
  }
  assert.match(scooter.cornering_front_npr.note, /legacy: 14000，含騎士（legacy-physics_vehicle/);
  assert.match(scooter.cornering_front_npr.note, /相差超過 10%/);
  // Sourced values that replaced an engine number keep it in the note.
  assert.match(scooter.curb_mass_kg.note, /legacy: 230（legacy-physics_vehicle/);
  assert.match(scooter.length_m.note, /legacy: 1.9（legacy-corridor/);
  // The bicycle default keeps nothing of the 95 kg bike-plus-rider preset: CG, inertia, crush, mass, size are unavailable, old number in the note.
  const bike = phys("bicycle.standard");
  for (const key of ["curb_mass_kg", "length_m", "height_m", "cg_height_m", "cg_from_front_axle_m", "inertia_yaw_kgm2", "crush_front_a_npm", "power_w", "cda_m2"]) {
    assert.equal(bike[key].status, "unavailable", key);
    assert.match(bike[key].note, /legacy: .*，含騎士/, key);
  }
  assert.match(bike.curb_mass_kg.note, /legacy: 95，含騎士/);
  assert.match(bike.cg_height_m.note, /legacy: 0.62，含騎士/);
  // The e-bike has one sourced mass and nothing borrowed.
  assert.equal(val("bicycle.e_bike", "curb_mass_kg"), 22);
  assert.equal(phys("bicycle.e_bike").length_m.status, "unavailable");
  // The model text says what the library's mass means.
  const lean = DATA.models.find(m => m.id === "single-track-lean");
  assert.match(lean.summary, /curb_mass_kg 不含騎士/);
});

test("two-wheeler values reproduce from their spec pages and are plausible bodies", () => {
  assert.equal(val("motorcycle.scooter", "length_m"), 1.8);
  assert.equal(val("motorcycle.scooter", "curb_mass_kg"), 102);
  assert.equal(val("motorcycle.scooter", "power_w"), Math.round(9.6 * 735.49875));
  assert.equal(val("motorcycle.e_scooter", "wheelbase_m"), 1.34);
  assert.equal(val("motorcycle.underbone", "curb_mass_kg"), (123 + 130) / 2);
  assert.equal(val("motorcycle.heavy", "length_m"), Number((83.8 * 0.0254).toFixed(4)));
  assert.equal(val("motorcycle.heavy", "curb_mass_kg"), Number((466 * 0.45359237).toFixed(1)));
  for (const id of MOTORCYCLES) {
    const ratio = val(id, "wheelbase_m") / val(id, "length_m");
    assert.ok(ratio > 0.6 && ratio < 0.75, `${id}: wheelbase / length ${ratio.toFixed(3)}`);
    assert.ok(val(id, "seat_height_m") < val(id, "height_m"), id);
  }
  // Heavier and longer with engine class, in the order of the four picks' sourced sizes.
  assert.ok(val("motorcycle.heavy", "curb_mass_kg") > val("motorcycle.underbone", "curb_mass_kg"));
  assert.ok(val("motorcycle.underbone", "curb_mass_kg") > val("motorcycle.scooter", "curb_mass_kg"));
  // Centre of gravity, inertia, crush and tyre values have no fetched source: unavailable, with the reason.
  for (const id of MOTORCYCLES) {
    for (const key of ["cg_height_m", "cg_from_front_axle_m", "inertia_yaw_kgm2"]) {
      assert.equal(phys(id)[key].status, "unavailable", `${id}.${key}`);
      assert.match(phys(id)[key].note, /ISO 9129/, `${id}.${key}`);
    }
    for (const zone of ["front", "rear", "left", "right"]) {
      assert.equal(phys(id)[`crush_${zone}_a_npm`].status, "unavailable", `${id} ${zone}`);
      assert.match(phys(id)[`crush_${zone}_a_npm`].note, /2002-01-0551/, `${id} ${zone}`);
    }
  }
});

test("an unavailable value compiles to NaN: a two-wheeler never borrows from the scooter default", () => {
  const heavy = LIBRARY.view("motorcycle.heavy", { layer: "physical" });
  assert.ok(!("power_w" in heavy));
  assert.ok(Number.isNaN(LIBRARY.value(LIBRARY.resolve("motorcycle.heavy"), "power_w")));
  assert.equal(heavy.wheelbase_m, val("motorcycle.heavy", "wheelbase_m"));
  assert.equal(LIBRARY.fallbacks.length, 0);
  assert.ok(Number.isNaN(LIBRARY.value(LIBRARY.resolve("bicycle.e_bike"), "wheelbase_m")));
});

test("person bodies reproduce from the survey tables and keep sensible proportions", () => {
  const cm = (sex, band) => pooled(sex, band, "h") / 100;
  assert.equal(val("pedestrian.adult_male", "stature_m"), Number(cm("male", "adult").toFixed(3)));
  assert.equal(val("pedestrian.adult_female", "body_mass_kg"), Number(pooled("female", "adult", "w").toFixed(1)));
  assert.equal(val("pedestrian.elderly_male", "stature_m"), Number(cm("male", "elderly").toFixed(3)));
  assert.equal(val("pedestrian.child_young", "stature_m"), Number(((CHILD_P50[6].boy.h + CHILD_P50[6].girl.h) / 200).toFixed(3)));
  // The survey tables are what the file says they are: nine age groups, 5,581 people in all.
  const total = Object.values(NAHSIT).flatMap(sex => Object.values(sex).flat()).reduce((sum, row) => sum + row.n, 0);
  assert.equal(total, 5581);
  // Taller and heavier: men over women, adults over elderly, elderly over children.
  assert.ok(val("pedestrian.adult_male", "stature_m") > val("pedestrian.adult_female", "stature_m"));
  assert.ok(val("pedestrian.adult_male", "stature_m") > val("pedestrian.elderly_male", "stature_m"));
  assert.ok(val("pedestrian.elderly_female", "stature_m") > val("pedestrian.child_older", "stature_m"));
  assert.ok(val("pedestrian.child_older", "body_mass_kg") > val("pedestrian.child_young", "body_mass_kg"));
  assert.ok(val("pedestrian.pregnant", "body_mass_kg") > val("pedestrian.adult_female", "body_mass_kg"));
  for (const id of [...PEDESTRIANS, ...RIDERS]) {
    const mass = val(id, "body_mass_kg"), stature = val(id, "stature_m");
    if (id === "pedestrian.wheelchair" || mass === null) continue;
    const bmi = mass / stature ** 2;
    assert.ok(bmi > 14 && bmi < 30, `${id}: BMI ${bmi.toFixed(1)}`);
  }
  // Centre of gravity and hip height over stature stay inside the bands the source rows give.
  for (const id of [...PEDESTRIANS, ...RIDERS]) {
    const cg = val(id, "cg_height_m"), hip = val(id, "hip_height_m"), stature = val(id, "stature_m");
    if (cg === null || hip === null || stature === null) continue;
    assert.ok(cg / stature > 0.55 && cg / stature < 0.58, `${id}: CG / stature ${(cg / stature).toFixed(3)}`);
    assert.ok(hip / stature > 0.48 && hip / stature < 0.53, `${id}: hip / stature ${(hip / stature).toFixed(3)}`);
    assert.ok(hip < cg, id);
  }
  for (const age of [6, 10, 18]) {
    for (const sex of ["male", "female", "mix"]) assert.ok(cgRatio(age, sex) > 0.55 && cgRatio(age, sex) < 0.58, `Snyder CG ratio at ${age} ${sex}`);
    assert.ok(hipRatio(age) > 0.48 && hipRatio(age) < 0.53, `Snyder hip ratio at ${age}`);
    // Males sit higher than females at every age in the source, and the ratio falls from childhood to adulthood.
    assert.ok(cgRatio(age, "male") > cgRatio(age, "female"), `sex at ${age}`);
  }
  assert.ok(cgRatio(6, "mix") > cgRatio(10, "mix") && cgRatio(10, "mix") > cgRatio(18, "mix"));
  // The adult male and female centre of gravity reproduce from the report's page-95 percentages.
  assert.equal(val("pedestrian.adult_male", "cg_height_m"), Number((val("pedestrian.adult_male", "stature_m") * 0.561).toFixed(3)));
  assert.equal(val("pedestrian.adult_female", "cg_height_m"), Number((val("pedestrian.adult_female", "stature_m") * 0.555).toFixed(3)));
  assert.match(phys("pedestrian.adult_male").cg_height_m.note, /第 95 頁/);
  // The wheelchair carries the occupied height, never a standing stature.
  assert.equal(phys("pedestrian.wheelchair").stature_m.status, "unavailable");
  assert.equal(val("pedestrian.wheelchair", "height_m"), 1.271);
  assert.equal(val("pedestrian.wheelchair", "cg_height_m"), null);
  // The two-wheeler picks: the underbone mapping is the library's reading of the source, and the note says so.
  assert.match(variants.get("motorcycle.underbone").note, /本庫的解讀/);
  assert.match(sources.get("zhwiki-sym-wolf-125").note, /本庫的解讀/);
});

test("footprints: the engine square stays only within 10% of the engine person, scaled types state the real trigger, strollers have none", () => {
  const person = LEGACY.sandbox.types.pedestrian.values;
  const near = id => within(val(id, "body_mass_kg"), person.mass, 0.1) && within(val(id, "stature_m"), person.height, 0.1);
  const kept = [];
  for (const id of PEDESTRIANS.filter(p => !["pedestrian.stroller", "pedestrian.wheelchair"].includes(p))) {
    const entry = phys(id).length_m;
    if (near(id)) {
      kept.push(id);
      assert.equal(entry.status, "legacy", id);
      continue;
    }
    assert.equal(entry.status, "derived", id);
    assert.equal(entry.value, Number((person.length * val(id, "stature_m") / person.height).toFixed(3)), id);
    assert.match(entry.note, /不是量測的肩寬或胸厚/, id);
    // The note names a trigger that is true: mass or stature more than 10% from the engine's.
    assert.match(entry.note, /相差 \d+\.\d%，超過 10%/, id);
    assert.match(entry.note, /按身高比縮放/, id);
  }
  assert.deepEqual(kept.sort(), ["pedestrian.adult_male", "pedestrian.pregnant"]);
  assert.equal(phys("pedestrian.stroller").length_m.status, "unavailable");
  assert.equal(phys("pedestrian.stroller").walk_speed_mps.status, "unavailable");
  // A wheelchair with its user is a much larger footprint than a walker (measured, ISO 7176 was not available).
  assert.ok(val("pedestrian.wheelchair", "length_m") > 2 * val("pedestrian.adult_male", "length_m"));
  assert.ok(val("pedestrian.wheelchair", "body_mass_kg") > 1.3 * val("pedestrian.adult_male", "body_mass_kg"));
});

test("the pregnant woman's height cites the survey it comes from, her mass the pilot study that gives the difference", () => {
  const p = phys("pedestrian.pregnant");
  assert.equal(p.stature_m.source, "nahsit-peng-2023");
  assert.equal(p.height_m.source, "nahsit-peng-2023");
  assert.equal(p.stature_m.value, val("pedestrian.adult_female", "stature_m"));
  assert.equal(p.body_mass_kg.source, "frontiers-2023-pregnancy-gait");
  assert.match(p.body_mass_kg.note, /nahsit-peng-2023/);
  assert.match(p.body_mass_kg.note, /frontiers-2023-pregnancy-gait/);
});

test("walking speeds follow the Taiwanese observations and the condition they describe", () => {
  assert.equal(val("pedestrian.adult_male", "walk_speed_mps"), 1.23);
  assert.equal(val("pedestrian.adult_female", "walk_speed_mps"), 1.18);
  assert.equal(val("pedestrian.elderly_male", "walk_speed_mps"), 0.89);
  assert.equal(val("pedestrian.elderly_female", "walk_speed_mps"), 0.89);
  assert.equal(val("pedestrian.child_older", "walk_speed_mps"), Number(((1.17 * 168 + 1.15 * 215) / (168 + 215)).toFixed(2)));
  // The 6-year-old has no observation (the study covers 7 to 12), so the value is an assumption, not a measurement.
  assert.equal(phys("pedestrian.child_young").walk_speed_mps.status, "assumed");
  assert.ok(val("pedestrian.pregnant", "walk_speed_mps") < val("pedestrian.adult_female", "walk_speed_mps"));
  assert.equal(val("pedestrian.pregnant", "walk_speed_mps"), Number((1.18 * 0.83 / 1.17).toFixed(2)));
  assert.equal(val("pedestrian.wheelchair", "walk_speed_mps"), 1.04);
  assert.ok(val("pedestrian.adult_male", "walk_speed_mps") > val("pedestrian.elderly_male", "walk_speed_mps"));
});

test("helmets: the worn mass is stored, the wearing rate is in the note, and a missing figure is unavailable", () => {
  for (const id of ["rider.adult_male", "rider.adult_female", "rider.elderly_male", "rider.elderly_female", "rider.delivery", "rider.passenger_adult"]) {
    assert.equal(val(id, "helmet_mass_kg"), 1.314, id);
    assert.match(phys(id).helmet_mass_kg.note, /96\.4%/, id);
  }
  assert.equal(phys("rider.passenger_child").helmet_mass_kg.status, "unavailable");
  const adultBicycle = Number((mean(BICYCLE_HELMET_G) / 1000).toFixed(3));
  assert.equal(BICYCLE_HELMET_G.length, 30);
  for (const id of ["rider.cyclist_commuter", "rider.cyclist_sport", "rider.cyclist_elderly"]) {
    assert.equal(val(id, "helmet_mass_kg"), adultBicycle, id);
    assert.match(phys(id).helmet_mass_kg.note, /11\.7%/, id);
  }
  assert.equal(val("rider.cyclist_child", "helmet_mass_kg"), Number((mean(YOUTH_HELMET_G) / 1000).toFixed(3)));
  assert.equal(YOUTH_HELMET_G.length, 19);
  // A bicycle helmet is far lighter than a motorcycle helmet.
  assert.ok(adultBicycle < 0.5 && val("rider.adult_male", "helmet_mass_kg") > 1);
  assert.equal(phys("rider.delivery").cargo_mass_kg.status, "unavailable");
  assert.equal(phys("rider.adult_male").cargo_mass_kg.status, "assumed");
  assert.equal(phys("rider.cyclist_sport").body_mass_kg.status, "unavailable");
});

test("the compositions sum to one, name their method, and rider mixes are per host class", () => {
  const sum = key => Object.values(DATA.composition[key]).reduce((total, e) => total + e.value, 0);
  const expect = {
    motorcycle: MOTORCYCLES, bicycle: BICYCLES, pedestrian: PEDESTRIANS,
    "rider@motorcycle": ["rider.delivery", "rider.adult_male", "rider.adult_female", "rider.elderly_male", "rider.elderly_female", "rider.passenger_adult", "rider.passenger_child"],
    "rider@bicycle": ["rider.cyclist_commuter", "rider.cyclist_sport", "rider.cyclist_child", "rider.cyclist_elderly"],
  };
  for (const [key, ids] of Object.entries(expect)) {
    assert.deepEqual(Object.keys(DATA.composition[key]).sort(), [...ids].sort(), key);
    assert.ok(Math.abs(sum(key) - 1) <= 0.01, `${key}: sum ${sum(key)}`);
    for (const [id, entry] of Object.entries(DATA.composition[key])) {
      assert.ok(["derived", "assumed"].includes(entry.status), `${key}.${id}`);
      assert.ok(entry.note.length > 20, `${key}.${id}`);
      if (entry.status === "derived") assert.ok(sources.has(entry.source), `${key}.${id}`);
      if (entry.status === "derived") assert.match(entry.note, /[×÷=]/, `${key}.${id}: derived needs the method`);
    }
  }
  assert.equal(LIBRARY.composition("rider", "motorcycle").length, 7);
  assert.equal(LIBRARY.composition("rider", "bicycle").length, 4);
  assert.equal(LIBRARY.composition("rider", "car").length, 0);
  assert.equal(LIBRARY.composition("motorcycle").length, 4);
  // Shares that come from statistics.
  assert.ok(Math.abs(DATA.composition.motorcycle["motorcycle.heavy"].value - 279_703 / 14_674_347) < 0.001);
  assert.equal(DATA.composition.motorcycle["motorcycle.e_scooter"].value, 0.053);
  assert.ok(Math.abs(DATA.composition["rider@motorcycle"]["rider.elderly_male"].value - 0.528 * 0.134 / 1.27) < 0.001);
  assert.ok(Math.abs(DATA.composition.pedestrian["pedestrian.elderly_female"].value - 0.1119) < 0.002);
  assert.equal(DATA.composition.pedestrian["pedestrian.wheelchair"].status, "assumed");
  assert.match(DATA.composition.pedestrian["pedestrian.adult_male"].note, /暴露的代稱/);
});

test("the sources of this batch are pages or documents opened on a date, none read from memory", () => {
  assert.ok(TWO_WHEELER_SOURCES.length >= 25);
  for (const s of TWO_WHEELER_SOURCES) {
    assert.ok(s.url.startsWith("https://"), s.id);
    assert.match(s.retrieved, /^\d{4}-\d{2}-\d{2}$/, s.id);
    assert.ok(s.note && s.note.length > 10, `${s.id}: needs a note on how it was read`);
    assert.notEqual(s.kind, "repo-document", s.id);
    assert.ok(DATA.sources.includes(s), s.id);
  }
  // Only the Honda page comes from a maker, and it says it applies to US products.
  assert.deepEqual(TWO_WHEELER_SOURCES.filter(s => s.kind === "manufacturer").map(s => s.id), ["hondanews-2024-cbr650r-spec"]);
  // A source that was only read as an abstract must say so; none of this batch is abstract-only.
  assert.equal(TWO_WHEELER_SOURCES.filter(s => s.kind === "abstract-only").length, 0);
  // The CNS 2396 introduction gives no mass, so no value may be derived from it.
  const derivedFromBsmi = DATA.variants.flatMap(v => Object.values(v.physical ?? {})).filter(e => e.source === "bsmi-cns2396-intro");
  assert.equal(derivedFromBsmi.length, 0);
});

test("motorcycle occupancy cites the 113 survey and agrees with its mean of 1.27 persons", () => {
  const table = DATA.occupancy.motorcycle;
  assert.deepEqual(Object.keys(table), ["0", "1", "2"]);
  for (const entry of Object.values(table)) {
    assert.equal(entry.source, "motc-2025-motorcycle-survey-113");
    assert.ok(["measured", "derived"].includes(entry.status));
  }
  assert.ok(Math.abs(Object.values(table).reduce((sum, e) => sum + e.value, 0) - 1) <= 0.01);
  const persons = Object.entries(table).reduce((sum, [passengers, e]) => sum + (1 + Number(passengers)) * e.value, 0);
  assert.ok(Math.abs(persons - 1.27) < 0.01, `mean persons ${persons}`);
  assert.deepEqual(LIBRARY.occupancy("motorcycle").map(o => o.passengers), [0, 1, 2]);
  assert.deepEqual([...LIBRARY.occupancy("bicycle")], []);
  assert.ok(sources.get("motc-2025-motorcycle-survey-113").supports.includes("occupancy.motorcycle"));
});
