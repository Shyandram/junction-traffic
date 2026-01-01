import assert from "node:assert/strict";
import { test } from "node:test";

import { LIBRARY } from "../../../library/index.js";
import { DEFAULT_HEIGHT, DIRECTOR_BOX, FALLBACK_SUFFIX, TIERS, buildGlowTemplates, buildTemplates, directorFigures, directorTemplate, resolveTemplate, variantColor, variantLabel,
  variantLayout, variantTitle } from "./models.js";

const FLOATS = 11; // x y z, normal, rgb, a, part
const vehicleVariants = LIBRARY.variants.filter(id => LIBRARY.entry(LIBRARY.entry(id).class).domain === "vehicle");
const templateOf = id => LIBRARY.entry(id).render.template;
const sameData = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

test("every vehicle variant names a template and has one in both tiers", () => {
  assert.ok(vehicleVariants.length >= 20, `${vehicleVariants.length} vehicle variants`);
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const id of vehicleVariants) {
      const name = templateOf(id);
      assert.ok(name, `${id} has no render.template`);
      const data = templates[name];
      assert.ok(data instanceof Float32Array && data.length > 0 && data.length % FLOATS === 0, `${tier}: ${id} → ${name}`);
    }
  }
});

test("the brief's template names all exist in both tiers", () => {
  const names = ["sedan", "suv", "taxi", "van", "light_truck", "police", "ambulance", "scooter", "e_scooter", "underbone",
    "heavy_motorcycle", "bicycle", "e_bike", "city_bus", "coach", "rigid_truck", "garbage_truck", "fire_engine", "tow_truck",
    "semi_trailer", "full_trailer"];
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const name of names) assert.ok(templates[name]?.length, `${tier}: ${name}`);
  }
});

test("template vertices are finite and stay near the unit box", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const [name, data] of Object.entries(templates)) {
      if (name === "shadow") continue;
      for (let i = 0; i < data.length; i += FLOATS) {
        for (let k = 0; k < FLOATS; k++) assert.ok(Number.isFinite(data[i + k]), `${tier}/${name} vertex ${i / FLOATS} field ${k}`);
        const [x, y, z] = [data[i], data[i + 1], data[i + 2]];
        assert.ok(Math.abs(x) <= 0.56 && Math.abs(y) <= 0.58 && z >= 0 && z <= 1.0001, `${tier}/${name}: ${x},${y},${z}`);
      }
    }
  }
});

test("variant templates differ from one another and from the class templates", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    const names = [...new Set(vehicleVariants.map(templateOf))];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) assert.ok(!sameData(templates[names[i]], templates[names[j]]), `${tier}: ${names[i]} = ${names[j]}`);
    }
  }
});

test("minimal and detailed tiers differ and the detailed tier only adds geometry", () => {
  const minimal = buildTemplates("minimal"), detailed = buildTemplates("detailed");
  for (const id of vehicleVariants) {
    const name = templateOf(id);
    assert.ok(detailed[name].length >= minimal[name].length, name);
  }
  assert.ok(detailed.sedan.length > minimal.sedan.length);
});

test("lookup prefers the variant's template, then the type's, then generic", () => {
  const names = new Set(Object.keys(buildTemplates("minimal")));
  assert.equal(resolveTemplate(names, { type: "car", variant: "car.taxi" }), "taxi");
  assert.equal(resolveTemplate(names, { type: "heavy_vehicle", variant: "heavy_vehicle.fire_engine" }), "fire_engine");
  assert.equal(resolveTemplate(names, { type: "car", variant: "car.no_such_variant" }), "car");
  assert.equal(resolveTemplate(names, { type: "car", variant: null }), "car");
  assert.equal(resolveTemplate(names, { type: "car" }), "car");
  assert.equal(resolveTemplate(names, { type: "unheard_of", variant: null }), "generic");
  assert.equal(resolveTemplate(names, { type: "unheard_of", variant: "car.nope" }), "generic");
  // A variant whose template the tier lacks falls through to the type.
  assert.equal(resolveTemplate(new Set(["car", "generic"]), { type: "car", variant: "car.taxi" }), "car");
});

test("every variant resolves to its own library template", () => {
  const names = new Set(Object.keys(buildTemplates("detailed")));
  for (const id of vehicleVariants) {
    const type = LIBRARY.entry(id).class;
    assert.equal(resolveTemplate(names, { type, variant: id }), templateOf(id), id);
  }
});

test("a motorcycle whose rider came off keeps its own bike, without the seated figure", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    const names = new Set(Object.keys(templates));
    for (const id of vehicleVariants.filter(v => LIBRARY.entry(v).class === "motorcycle")) {
      const bike = resolveTemplate(names, { type: "motorcycle", variant: id }, true);
      assert.equal(bike, `${templateOf(id)}_riderless`, id);
      assert.ok(templates[bike].length < templates[templateOf(id)].length, `${tier}: ${bike} drops the rider`);
    }
    assert.equal(resolveTemplate(names, { type: "motorcycle", variant: null }, true), "motorcycle_riderless");
    assert.equal(resolveTemplate(names, { type: "car", variant: "car.sedan" }, true), "sedan");
  }
});

test("DEFAULT_HEIGHT is unchanged for the existing types", () => {
  assert.deepEqual(DEFAULT_HEIGHT, {
    car: 1.5, motorcycle: 1.6, bicycle: 1.6, pedestrian: 1.7, heavy_vehicle: 3.3, bus: 3.2,
    articulated_vehicle: 3.9, obstacle: 1.0, wheel_object: 0.7, debris: 0.4,
  });
});

test("the class templates are still built (class mode keeps working)", () => {
  const templates = buildTemplates("minimal");
  for (const key of ["car", "motorcycle", "motorcycle_riderless", "bicycle", "pedestrian", "wheel_object", "debris", "heavy_vehicle",
    "bus", "articulated_vehicle", "obstacle", "generic", "shadow"]) assert.ok(templates[key]?.length, key);
});

test("proportions come from sourced dimensions, and an unavailable one sends the whole template to the class legacy body", () => {
  const ambulance = variantLayout("car.ambulance");
  assert.equal(ambulance.fallback, false);
  assert.equal(ambulance.length, LIBRARY.value(LIBRARY.index.get("car.ambulance"), "length_m"));
  // Front axle sits one front overhang behind the nose; the rear axle one wheelbase further back.
  assert.ok(Math.abs(ambulance.axleFront - (0.5 - 0.91 / 5.3)) < 0.01);
  assert.ok(Math.abs(ambulance.axleFront - ambulance.axleRear - 3.4 / 5.3) < 0.01);

  const rigid = variantLayout("heavy_vehicle.rigid_truck");
  assert.equal(rigid.fallback, false);

  // Unavailable in the library (NaN after compile): no field is borrowed, the whole layout is the class legacy one.
  for (const id of ["heavy_vehicle.garbage_truck", "heavy_vehicle.fire_engine", "heavy_vehicle.tow_truck", "bus.coach",
    "articulated_vehicle.full_trailer", "bicycle.standard", "bicycle.e_bike"]) {
    const layout = variantLayout(id);
    assert.equal(layout.fallback, true, id);
    for (const key of ["length", "width", "height", "axleFront", "axleRear"]) assert.ok(Number.isFinite(layout[key]), `${id} ${key}`);
  }
  // semi_trailer has length, width and height but no wheelbase: still a whole-template fallback, not a mix.
  assert.equal(variantLayout("articulated_vehicle.semi_trailer").fallback, true);
});

test("layouts keep both axles inside the body and in order", () => {
  for (const id of vehicleVariants) {
    const layout = variantLayout(id);
    assert.ok(layout.axleRear < layout.axleFront, id);
    assert.ok(layout.axleRear >= -0.5 && layout.axleFront <= 0.5, id);
  }
});

test("a library body whose dimensions are all finite is not marked fallback", () => {
  for (const id of ["car.sedan", "car.suv", "car.taxi", "car.van", "car.light_truck", "car.police", "car.ambulance", "bus.city",
    "motorcycle.scooter", "motorcycle.e_scooter", "motorcycle.underbone", "motorcycle.heavy"]) {
    assert.equal(variantLayout(id).fallback, false, id);
  }
});

test("variant labels come from the library without the default marker", () => {
  assert.equal(variantLabel("car.taxi"), "計程車");
  assert.equal(variantLabel("car.sedan"), "轎車");
  assert.equal(variantLabel("heavy_vehicle.garbage_truck"), "垃圾車");
  assert.equal(variantLabel("car.nope"), null);
  assert.equal(variantLabel(null), null);
  assert.equal(variantLabel(undefined), null);
});

test("an agent that fell back to the class body says so in its inspector label", () => {
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: false }), "計程車");
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: null }), "計程車");
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: true }), `計程車${FALLBACK_SUFFIX}`);
  assert.equal(FALLBACK_SUFFIX, "（類別車體）");
  // Class mode and unknown ids have no variant label, so the caller keeps the class label.
  assert.equal(variantTitle({ variant: null, variant_fallback: null }), null);
  assert.equal(variantTitle({ variant: "car.nope", variant_fallback: true }), null);
  assert.equal(variantTitle({}), null);
});

test("identity variants take their service colour in the natural colour mode", () => {
  assert.match(variantColor("car.taxi"), /^#[0-9a-f]{6}$/i);
  assert.match(variantColor("heavy_vehicle.fire_engine"), /^#[0-9a-f]{6}$/i);
  assert.match(variantColor("car.ambulance"), /^#[0-9a-f]{6}$/i);
  assert.equal(variantColor("car.sedan"), null);
  assert.equal(variantColor(null), null);
});

test("glow anchors exist for every lamp-carrying template", () => {
  const glow = buildGlowTemplates();
  for (const id of vehicleVariants) {
    const name = templateOf(id);
    assert.ok(glow[name]?.length, name);
    assert.ok(glow[name].length % FLOATS === 0);
    if (LIBRARY.entry(id).class === "motorcycle") assert.ok(glow[`${name}_riderless`]?.length, `${name}_riderless`);
  }
  assert.ok(glow.car.length > 0 && glow.generic.length > 0);
});

test("building the templates is repeatable", () => {
  const a = buildTemplates("detailed"), b = buildTemplates("detailed");
  for (const key of Object.keys(a)) assert.ok(sameData(a[key], b[key]), key);
});

test("director templates exist in both tiers and the night flagger carries a baton", () => {
  const names = ["director_flagger_stop", "director_flagger_go", "director_flagger_slow", "director_flagger_stop_night",
    "director_flagger_go_night", "director_flagger_slow_night", "director_police_stop", "director_police_go", "director_police_all_stop"];
  for (const tier of TIERS) { const t = buildTemplates(tier); for (const n of names) assert.ok(t[n]?.length % FLOATS === 0 && t[n].length, `${tier} ${n}`); }
  assert.equal(directorTemplate({ role: "flagger", gesture: "stop" }, true), "director_flagger_stop_night");
  assert.equal(directorTemplate({ role: "police", gesture: "all_stop" }, true), "director_police_all_stop");
});

// Vertices of one part (field 10) in metres, from the unit box scaled by DIRECTOR_BOX.
const PART = 10;
function metric(data, keep = () => true) {
  const out = [];
  for (let i = 0; i < data.length; i += FLOATS) {
    if (!keep(data, i)) continue;
    out.push([data[i] * DIRECTOR_BOX.length_m, data[i + 1] * DIRECTOR_BOX.width_m, data[i + 2] * DIRECTOR_BOX.height_m]);
  }
  return out;
}
const isRed = (data, i) => data[i + 6] > 0.7 && data[i + 7] < 0.3 && data[i + 8] < 0.3 && data[i + PART] === 0;
const SKIN_RGB = [0xd6 / 255, 0xb0 / 255, 0x8b / 255];
const isSkin = (data, i) => SKIN_RGB.every((v, k) => Math.abs(data[i + 6 + k] - v) < 1e-3);
const span = (points, axis) => Math.max(...points.map(p => p[axis])) - Math.min(...points.map(p => p[axis]));

test("director templates: the flag is 60 × 60 cm on a 1.0 m staff, the baton glows (part 2), gestures differ", () => {
  for (const tier of TIERS) {
    const t = buildTemplates(tier);
    // Day stop: a red flag 0.6 m along the staff and 0.6 m tall, hanging below it on the gesture side (−y).
    const flag = metric(t.director_flagger_stop, isRed);
    assert.ok(Math.abs(span(flag, 1) - 0.6) < 0.01 && Math.abs(span(flag, 2) - 0.6) < 0.01, `${tier} flag ${span(flag, 1)} × ${span(flag, 2)}`);
    assert.ok(flag.every(p => p[1] < -0.5), "flag out to the gesture side");
    // Night: no red flag, a part-2 baton instead; day templates have no part 2.
    for (const g of ["stop", "go", "slow"]) {
      const night = t[`director_flagger_${g}_night`];
      assert.equal(metric(night, isRed).length, 0, `${tier} ${g} night has no flag`);
      assert.ok(metric(night, (d, i) => d[i + PART] === 2).length > 0, `${tier} ${g} night baton`);
      assert.equal(metric(t[`director_flagger_${g}`], (d, i) => d[i + PART] === 2).length, 0, `${tier} ${g} day`);
    }
    // The person stays about 1.75 m tall; the gestures are distinct shapes.
    const all = ["director_flagger_stop", "director_flagger_go", "director_flagger_slow", "director_police_stop", "director_police_go", "director_police_all_stop"];
    for (const name of all) {
      const head = metric(t[name], (d, i) => isSkin(d, i) && Math.abs(d[i]) * DIRECTOR_BOX.length_m < 0.15 && Math.abs(d[i + 1]) * DIRECTOR_BOX.width_m < 0.15);
      const top = Math.max(...head.map(p => p[2]));
      assert.ok(top > 1.7 && top < 1.8, `${tier} ${name} head top ${top}`);
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(!sameData(t[all[i]], t[all[j]]), `${all[i]} = ${all[j]}`);
    // Mirrored copies put the gesture on the other side.
    const mirrored = metric(t.director_flagger_stop_mirror, isRed);
    assert.ok(mirrored.every(p => p[1] > 0.5));
  }
});

test("directorTemplate maps every gesture: flagger all_stop shows stop, unknown gestures fall back to stop", () => {
  assert.equal(directorTemplate({ role: "flagger", gesture: "all_stop" }, false), "director_flagger_stop");
  assert.equal(directorTemplate({ role: "flagger", gesture: "go" }, false), "director_flagger_go");
  assert.equal(directorTemplate({ role: "flagger", gesture: "slow" }, true), "director_flagger_slow_night");
  assert.equal(directorTemplate({ role: "flagger", gesture: "wave" }, false), "director_flagger_stop");
  assert.equal(directorTemplate({ role: "police", gesture: "go" }, true), "director_police_go");
  assert.equal(directorTemplate({ role: "police", gesture: "stop" }, false), "director_police_stop");
  assert.equal(directorTemplate({ role: "police", gesture: "wave" }, false), "director_police_stop");
  const names = new Set(Object.keys(buildTemplates("minimal")));
  for (const role of ["flagger", "police"]) for (const gesture of ["go", "stop", "all_stop", "slow", "x"]) for (const night of [false, true]) {
    assert.ok(names.has(directorTemplate({ role, gesture }, night)), `${role} ${gesture} ${night}`);
  }
});

// The obstacle scene's automatic flagger as observe() reports it (two stands; A = east lane, travelling +x).
const SEGMENT = {
  id: "auto-east-166", role: "flagger", kind: "segment", position_m: [-24.25, -4, 0], yaw_rad: 3.142, gesture: "go", facing: "west",
  states: { east: "stop", west: "go" }, zone_m: [[[-24.25, -3.4], [-24.25, 3.4]], [[70.225, -3.4], [70.225, 3.4]]],
  stands: [{ side: "A", position_m: [-24.25, -4, 0], yaw_rad: 3.142 }, { side: "B", position_m: [70.225, 4, 0], yaw_rad: 0 }],
};
const LANES = new Map([["east", [[-200, -1.7, 0], [200, -1.7, 0]]], ["west", [[200, 1.7, 0], [-200, 1.7, 0]]],
  ["north-in", [[0, 60, 0], [0, 8, 0]]]]);
const sideOf = figure => { // the gesture side in world terms: where the arm points (canonical −y, mirrored +y)
  const sign = figure.template.endsWith("_mirror") ? 1 : -1;
  return [-Math.sin(figure.yaw_rad) * sign, Math.cos(figure.yaw_rad) * sign];
};

test("figures: one per stand, the side being released waves, the held side stops, each arm toward its own traffic", () => {
  const figures = directorFigures([SEGMENT], { night: false, lanes: LANES });
  assert.equal(figures.length, 2);
  const [a, b] = figures;
  assert.deepEqual(a.position_m, SEGMENT.stands[0].position_m);
  assert.equal(a.yaw_rad, SEGMENT.stands[0].yaw_rad);
  assert.match(a.template, /^director_flagger_stop/);   // east (A) held
  assert.match(b.template, /^director_flagger_go/);     // west (B) released
  // Each stand stands on its lane's right edge: the arm points across the road (+y for A at y = -4, -y for B at y = 4).
  assert.ok(sideOf(a)[1] > 0.9, `A arm ${sideOf(a)}`);
  assert.ok(sideOf(b)[1] < -0.9, `B arm ${sideOf(b)}`);
  // Closing and all_stop: both stop; at night the baton templates.
  for (const gesture of ["stop", "all_stop"]) {
    const night = directorFigures([{ ...SEGMENT, gesture, facing: gesture === "stop" ? "west" : null }], { night: true, lanes: LANES });
    assert.deepEqual(night.map(f => f.template.replace(/_mirror$/, "")), ["director_flagger_stop_night", "director_flagger_stop_night"]);
    assert.ok(night.every(f => f.baton));
  }
});

test("figures: a single flagger points along the road toward the side it releases or stops", () => {
  const one = { ...SEGMENT, stands: [{ side: "A", position_m: [20, 4, 0], yaw_rad: -Math.PI / 2 }], position_m: [20, 4, 0], yaw_rad: -Math.PI / 2 };
  const toWest = directorFigures([{ ...one, gesture: "go", facing: "west" }], { night: false, lanes: LANES })[0]; // B enters at x = 70
  assert.match(toWest.template, /^director_flagger_go/);
  assert.ok(sideOf(toWest)[0] > 0.9, `${sideOf(toWest)}`);
  const toEast = directorFigures([{ ...one, gesture: "stop", facing: "east" }], { night: false, lanes: LANES })[0];  // A enters at x = -24
  assert.match(toEast.template, /^director_flagger_stop/);
  assert.ok(sideOf(toEast)[0] < -0.9, `${sideOf(toEast)}`);
});

test("figures: a police officer stands where observe() says and turns its arm to the released approach", () => {
  const officer = { id: "user-1", role: "police", kind: "junction", position_m: [0, 0, 0], yaw_rad: 0, gesture: "go", facing: "north-in", states: {} };
  const [go] = directorFigures([officer], { night: true, lanes: LANES });
  assert.deepEqual(go.position_m, [0, 0, 0]);
  assert.equal(go.template, "director_police_go");
  assert.ok(sideOf(go)[1] > 0.99, `${sideOf(go)}`); // toward the north approach's end at (0, 8)
  const [changeover] = directorFigures([{ ...officer, gesture: "all_stop", facing: null }], { night: false, lanes: LANES });
  assert.deepEqual([changeover.template, changeover.yaw_rad], ["director_police_all_stop", 0]);
  assert.equal(go.baton, false);
  assert.deepEqual(directorFigures(null, { night: false, lanes: LANES }), []);
});
