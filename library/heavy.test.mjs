import assert from "node:assert/strict";
import test from "node:test";

import { DATA, LIBRARY } from "./index.js";
import { LEGACY } from "./data/legacy.js";
import { SOURCES as HEAVY_SOURCES } from "./data/sources/heavy.js";
import { validateLibrary } from "./schema.js";

const BUS = ["bus.city", "bus.coach"];
const HEAVY = ["heavy_vehicle.rigid_truck", "heavy_vehicle.garbage_truck", "heavy_vehicle.fire_engine", "heavy_vehicle.tow_truck"];
const ARTIC = ["articulated_vehicle.semi_trailer", "articulated_vehicle.full_trailer"];
const ALL = [...BUS, ...HEAVY, ...ARTIC];
const TEMPLATES = ["city_bus", "coach", "rigid_truck", "garbage_truck", "fire_engine", "tow_truck", "semi_trailer", "full_trailer"];

const variants = new Map(DATA.variants.map(v => [v.id, v]));
const sources = new Map(DATA.sources.map(s => [s.id, s]));
const phys = id => variants.get(id).physical;
const requiredFor = classId => {
  const cls = DATA.classes.find(c => c.id === classId);
  return [...new Set(cls.models.flatMap(ref => DATA.models.find(m => m.id === ref.model).requires))];
};
const idsOf = classId => DATA.variants.filter(v => v.class === classId).map(v => v.id);
const within = (a, b, fraction) => Math.abs(a - b) / b <= fraction;

test("the three classes have exactly the brief's variants, with Chinese labels and render templates", () => {
  assert.deepEqual(idsOf("bus").sort(), [...BUS].sort());
  assert.deepEqual(idsOf("heavy_vehicle").sort(), [...HEAVY].sort());
  assert.deepEqual(idsOf("articulated_vehicle").sort(), [...ARTIC].sort());
  ALL.forEach((id, i) => {
    assert.match(variants.get(id).label, /[一-鿿]/, id);
    assert.equal(variants.get(id).render.template, TEMPLATES[i], id);
  });
  for (const id of ["bus.city", "heavy_vehicle.rigid_truck", "articulated_vehicle.semi_trailer"]) assert.ok(DATA.classes.some(c => c.defaultVariant === id), id);
});

test("every variant carries every field its class's models require, and validation is clean", () => {
  for (const id of ALL) for (const key of requiredFor(variants.get(id).class)) assert.ok(phys(id)[key], `${id}.${key}`);
  assert.ok(requiredFor("articulated_vehicle").includes("trailer_mass_kg"));
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
});

test("every measured, derived or calibrated value cites a fetched source and explains itself", () => {
  for (const id of ALL) {
    for (const [key, entry] of Object.entries(phys(id))) {
      assert.ok(entry.note, `${id}.${key}: needs a note`);
      if (!["measured", "derived", "calibrated"].includes(entry.status)) continue;
      const source = sources.get(entry.source);
      assert.ok(source, `${id}.${key}: source ${entry.source}`);
      if (source.kind === "repo-document") {
        // Only an engine value scaled to this vehicle may cite an engine table, and its note must say how.
        assert.equal(entry.status, "derived", `${id}.${key}`);
        assert.match(entry.note, /legacy: .*(質量比|迎風面積比)/, `${id}.${key}`);
        continue;
      }
      assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, entry.source);
      assert.match(source.url, /^https:\/\//, entry.source);
      assert.ok(entry.note.length >= 5, `${id}.${key}: note too short`);
      if (entry.status === "derived") assert.match(entry.note, /[×=平均÷−]/, `${id}.${key}: derived needs the method`);
    }
  }
});

test("a legacy entry is kept only where its engine preset is within 10% of the variant's sourced mass and length (R13)", () => {
  const presetFor = { "bus.city": "bus", "heavy_vehicle.rigid_truck": "truck" };
  for (const id of ALL) {
    const body = phys(id);
    for (const [key, entry] of Object.entries(body)) {
      if (entry.status !== "legacy") continue;
      // The friction functions' default tyre pressure belongs to no per-vehicle preset (R14).
      if (entry.source === "legacy-weather_surface") continue;
      // The semi-trailer keeps the engines' whole-combination outline: only the tractor was sourced, so no sourced combination
      // mass or length exists to trigger retirement and no physics preset exists to compare (the engines fall back to car).
      if (id === "articulated_vehicle.semi_trailer") {
        assert.ok(["length_m", "width_m", "height_m", "curb_mass_kg"].includes(key), `${id}.${key}`);
        continue;
      }
      const preset = LEGACY.physics_vehicle.types[presetFor[id]]?.values;
      assert.ok(preset, `${id}.${key}: legacy entry with no engine preset to compare`);
      assert.ok(body.curb_mass_kg.value !== null && within(preset.mass, body.curb_mass_kg.value, 0.10) && within(preset.length, body.length_m.value, 0.10),
        `${id}.${key}: legacy preset ${preset.mass} kg / ${preset.length} m vs sourced ${body.curb_mass_kg.value} kg / ${body.length_m.value} m`);
    }
  }
  // The rule has teeth: the truck preset is 23% shorter than the Hino truck, so every engine value was scaled or dropped.
  const truck = LEGACY.physics_vehicle.types.truck.values;
  assert.equal(within(truck.length, phys("heavy_vehicle.rigid_truck").length_m.value, 0.10), false);
  const cornering = phys("heavy_vehicle.rigid_truck").cornering_front_npr;
  assert.equal(cornering.status, "derived");
  assert.equal(cornering.value, Math.round(truck.corneringFront * 9580 / truck.mass));
  assert.match(cornering.note, /質量比 9580 ÷ 9000/);
  assert.equal(phys("heavy_vehicle.rigid_truck").crush_front_a_npm.status, "unavailable");
  assert.match(phys("heavy_vehicle.rigid_truck").crush_front_a_npm.note, /legacy: 85000/);
  // The city bus preset (12,500 kg, 12 m) is within 10% of the sourced bus (12,700 kg, 11.98 m), so its chassis block stays.
  const bus = LEGACY.physics_vehicle.types.bus.values;
  assert.ok(within(bus.mass, 12700, 0.10) && within(bus.length, 11.98, 0.10));
  assert.equal(phys("bus.city").cornering_front_npr.status, "legacy");
  assert.equal(phys("bus.city").cornering_front_npr.value, bus.corneringFront);
  // A sourced value that replaced an engine value keeps the old number and says which engine it came from.
  assert.match(phys("bus.city").curb_mass_kg.note, /legacy: 12500（legacy-physics_vehicle/);
  assert.match(phys("bus.city").power_w.note, /legacy: 220000（/);
  assert.match(phys("heavy_vehicle.rigid_truck").curb_mass_kg.note, /legacy: 9000（legacy-physics_vehicle/);
  assert.match(phys("heavy_vehicle.rigid_truck").curb_mass_kg.note, /sandbox heavy_vehicle\.mass = 12000/);
  // Variants with no sourced mass keep nothing from an engine preset.
  for (const id of ["bus.coach", "heavy_vehicle.garbage_truck", "heavy_vehicle.fire_engine", "heavy_vehicle.tow_truck", "articulated_vehicle.full_trailer"]) {
    for (const [key, entry] of Object.entries(phys(id))) assert.notEqual(entry.status, "legacy", `${id}.${key}`);
  }
});

test("sourced dimensions and masses sit inside the Taiwan limits of road traffic safety rules article 38", () => {
  // Limits only (never recorded as vehicle values): length, width, height in m; gross mass in kg.
  const city = phys("bus.city"), truck = phys("heavy_vehicle.rigid_truck"), tractor = phys("articulated_vehicle.semi_trailer");
  assert.ok(city.length_m.value <= 12.2 && city.width_m.value <= 2.5 && city.height_m.value <= 3.5);
  assert.ok(truck.length_m.value <= 12 && truck.width_m.value <= 2.5 && truck.height_m.value <= 3.8);
  // The tractor's own sourced values live in the note; the legacy combination width 2.55 m exceeds the 2.5 m limit (a recorded conflict).
  assert.equal(tractor.length_m.value, 16.5);
  assert.equal(tractor.width_m.value > 2.5, true);
  assert.match(variants.get("articulated_vehicle.semi_trailer").note, /高於道路交通安全規則第 38 條的全寬上限/);
  // Rear overhang over wheelbase: buses at most 60%.
  assert.ok(city.overhang_rear_m.value / city.wheelbase_m.value <= 0.6);
  // Gross mass above curb mass, and the gross mass recomputes from the sheet.
  assert.equal(city.curb_mass_kg.value + city.payload_kg.value, 16300);
  assert.equal(truck.curb_mass_kg.value + truck.payload_kg.value, 17000);
  assert.ok(truck.payload_kg.value > 0 && city.payload_kg.value > 0);
});

test("wheelbase plus overhangs match the length, and derived overhangs and track recompute", () => {
  for (const id of ["bus.city", "heavy_vehicle.rigid_truck"]) {
    const b = phys(id);
    const sum = b.wheelbase_m.value + b.overhang_front_m.value + b.overhang_rear_m.value;
    assert.ok(Math.abs(sum - b.length_m.value) <= 0.05 * b.length_m.value, `${id}: ${sum} vs ${b.length_m.value}`);
  }
  const truck = phys("heavy_vehicle.rigid_truck");
  assert.equal(truck.overhang_rear_m.value, Number((11.105 - 6.43 - 1.28).toFixed(3)));
  assert.equal(truck.track_m.value, Number(((2.05 + 1.835) / 2).toFixed(4)));
  assert.equal(truck.power_w.value, Math.round(280 * 735.49875));
  assert.equal(phys("articulated_vehicle.semi_trailer").power_w.value, Math.round(410 * 735.49875));
});

test("a retained engine centre of gravity and yaw inertia stay plausible for the city bus", () => {
  const body = phys("bus.city");
  const radius = Math.sqrt(body.inertia_yaw_kgm2.value / body.curb_mass_kg.value) / body.length_m.value;
  assert.ok(radius > 0.26 && radius < 0.34, `radius / length ${radius.toFixed(3)}`);
  assert.ok(body.cg_height_m.value / body.height_m.value > 0.25 && body.cg_height_m.value / body.height_m.value < 0.5);
  assert.ok(body.cg_from_front_axle_m.value > 0 && body.cg_from_front_axle_m.value < body.wheelbase_m.value);
  // Wherever any variant has a centre of gravity or inertia it must pass the same ratios; today only the city bus does.
  const withInertia = ALL.filter(id => phys(id).inertia_yaw_kgm2.status !== "unavailable");
  assert.deepEqual(withInertia, ["bus.city"]);
});

test("centre of gravity and inertia of the new bodies are unavailable and the reason names the sources tried", () => {
  for (const id of [...HEAVY, ...ARTIC, "bus.coach"]) {
    for (const key of ["cg_height_m", "cg_from_front_axle_m", "inertia_yaw_kgm2"]) {
      assert.equal(phys(id)[key].status, "unavailable", `${id}.${key}`);
      assert.match(phys(id)[key].note, /UMTRI-83-10.*UMTRI-83-17/, `${id}.${key}`);
    }
  }
});

test("front-end geometry and trailer fields stay unavailable with the reason written down", () => {
  for (const id of ALL) {
    for (const key of ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"]) {
      assert.equal(phys(id)[key].status, "unavailable", `${id}.${key}`);
      assert.match(phys(id)[key].note, /^待出處調查；.*R127/, `${id}.${key}`);
    }
  }
  for (const id of ARTIC) {
    for (const key of ["hitch_from_rear_axle_m", "trailer_length_m", "trailer_wheelbase_m", "trailer_mass_kg"]) {
      assert.equal(phys(id)[key].status, "unavailable", `${id}.${key}`);
      assert.match(phys(id)[key].note, /半聯結車全長 18 m|沒有找到台灣半拖車/, `${id}.${key}`);
    }
  }
});

test("the semi-trailer keeps the whole-combination outline and records the tractor's own numbers in the note", () => {
  const semi = variants.get("articulated_vehicle.semi_trailer");
  assert.match(semi.note, /整個聯結車的外框/);
  for (const key of ["length_m", "width_m", "height_m", "curb_mass_kg"]) assert.equal(semi.physical[key].status, "legacy", key);
  assert.equal(semi.physical.length_m.value, 16.5);
  assert.equal(semi.physical.curb_mass_kg.value, 22000);
  // Tractor values never sit next to the combination's length and mass: wheelbase and track are unavailable (numbers in their own
  // notes), everything else tractor-side is in the variant note. Only the power, the combination's own engine, is a value.
  assert.equal(semi.physical.wheelbase_m.status, "unavailable");
  assert.match(semi.physical.wheelbase_m.note, /3,300 mm/);
  assert.equal(semi.physical.track_m.status, "unavailable");
  assert.match(semi.physical.track_m.note, /2,030 mm.*1,820 mm/);
  assert.equal(semi.physical.power_w.status, "derived");
  for (const text of ["3,300 mm", "5,755 mm", "2,490 mm", "3,025 mm", "1,410 mm", "935 mm", "7,340 kg", "GCW 35,000 kg"]) assert.ok(semi.note.includes(text), text);
  assert.equal(semi.physical.overhang_front_m, undefined);
  assert.equal(semi.physical.tyre_pressure_kpa.status, "legacy");
  // The tractor unit is lighter than the legacy combination and shorter than its outline, as it must be.
  assert.ok(7340 < semi.physical.curb_mass_kg.value && 5.755 < semi.physical.length_m.value);
});

test("an unavailable value compiles to NaN: a variant never borrows from another body", () => {
  const view = LIBRARY.view("heavy_vehicle.garbage_truck", { layer: "physical" });
  assert.deepEqual(Object.keys(view), []);
  assert.ok(Number.isNaN(LIBRARY.value(LIBRARY.resolve("heavy_vehicle.fire_engine"), "length_m")));
  // The tourist coach has no complete-vehicle spec (only chassis pages), so nothing is filled in; the intercity bus is not used instead.
  assert.deepEqual(Object.keys(LIBRARY.view("bus.coach", { layer: "physical" })), []);
  for (const entry of Object.values(phys("bus.coach"))) assert.equal(entry.status, "unavailable");
  assert.match(variants.get("bus.coach").note, /遊覽車/);
  assert.match(variants.get("bus.coach").note, /master-12m-intercity-sheet/);
  assert.equal(LIBRARY.view("heavy_vehicle.rigid_truck", { layer: "physical" }).length_m, 11.105);
  assert.equal(LIBRARY.fallbacks.length, 0);
});

test("the bus, heavy-vehicle and articulated mixes sum to one, name their variants, and say how they were made", () => {
  for (const [key, ids] of [["bus", BUS], ["heavy_vehicle", HEAVY], ["articulated_vehicle", ARTIC]]) {
    const mix = DATA.composition[key];
    assert.deepEqual(Object.keys(mix).sort(), [...ids].sort(), key);
    const sum = Object.values(mix).reduce((total, e) => total + e.value, 0);
    assert.ok(Math.abs(sum - 1) <= 0.01, `${key} sum ${sum}`);
    for (const [id, entry] of Object.entries(mix)) {
      assert.ok(["derived", "assumed"].includes(entry.status), id);
      assert.ok(entry.note.length > 20, id);
      if (entry.status === "derived") assert.ok(sources.has(entry.source), id);
    }
    assert.equal(LIBRARY.composition(key).length, ids.length);
  }
  assert.ok(Math.abs(DATA.composition.bus["bus.coach"].value - 13846 / 29677) < 0.001);
  assert.ok(Math.abs(DATA.composition.heavy_vehicle["heavy_vehicle.garbage_truck"].value - 5500 / (176540 + 5500)) < 0.001);
  assert.equal(DATA.composition.heavy_vehicle["heavy_vehicle.fire_engine"].status, "assumed");
  assert.equal(DATA.composition.articulated_vehicle["articulated_vehicle.semi_trailer"].status, "assumed");
});

test("the heavy sources are pages or documents opened on a date, none read from memory", () => {
  assert.ok(HEAVY_SOURCES.length >= 12);
  for (const s of HEAVY_SOURCES) {
    assert.ok(s.url.startsWith("https://"), s.id);
    assert.match(s.retrieved, /^\d{4}-\d{2}-\d{2}$/, s.id);
    assert.ok(s.note && s.note.length > 10, `${s.id}: needs a note on how it was read`);
    assert.notEqual(s.kind, "repo-document", s.id);
    assert.ok(DATA.sources.includes(s), s.id);
  }
  // Maker pages are the makers' own; the regulation is the regulation.
  for (const s of HEAVY_SOURCES.filter(s => s.kind === "manufacturer")) assert.match(s.url, /masterebus\.com|hino\.com\.tw/, s.id);
  assert.equal(sources.get("tw-road-traffic-safety-rules").kind, "regulation");
  // The image-only brochures say they were read from a rendered page, not transcribed by a program.
  assert.match(sources.get("master-mb120nse-12m2d-dm").note, /看圖/);
});

test("wherever a spec gives gross and curb mass, payload is derived as gross minus curb with the formula in the note", () => {
  for (const [id, gross, curb] of [["bus.city", 16300, 12700], ["heavy_vehicle.rigid_truck", 17000, 9580]]) {
    const payload = phys(id).payload_kg;
    assert.equal(payload.status, "derived", id);
    assert.equal(payload.value, gross - curb, id);
    assert.match(payload.note, new RegExp(`${gross} kg . .{0,12}${curb} kg|${gross} kg − .*${curb} kg`), id);
  }
  // Variants with a gross mass but no curb mass cannot derive one: the semi-trailer's GCW is a combination mass, the tractor's own curb is in the note only.
  assert.equal(phys("articulated_vehicle.semi_trailer").payload_kg.status, "unavailable");
});

test("the truck's derived rear overhang says how the regulation measures it and why the 50% limit is not applied", () => {
  const note = phys("heavy_vehicle.rigid_truck").overhang_rear_m.note;
  assert.match(note, /第 37 條/);
  assert.match(note, /保險桿不計在內/);
  assert.match(note, /上限/);
});
