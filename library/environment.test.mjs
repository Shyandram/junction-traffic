import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CONDITIONS, tyreFriction } from "../physics/weather.js";
import { DATA, LIBRARY } from "./index.js";
import { LEGACY } from "./data/legacy.js";
import { SOURCES as ENVIRONMENT_SOURCES } from "./data/sources/environment.js";
import { FIELDS, validateLibrary } from "./schema.js";

const IDS = {
  surface: ["surface.dense_asphalt", "surface.porous_asphalt", "surface.cement_concrete", "surface.interlocking_pavers", "surface.road_marking", "surface.steel_cover"],
  weather: ["weather.clear", "weather.cloudy", "weather.rain", "weather.heavy_rain", "weather.fog", "weather.snow", "weather.ice"],
  barrier: ["barrier.w_beam", "barrier.new_jersey", "barrier.crash_cushion"],
  pole: ["pole.rigid_light", "pole.breakaway_light", "pole.signal_pole", "pole.sign_post"],
  tree: ["tree.medium", "tree.small", "tree.large"],
  curb: ["curb.barrier", "curb.mountable"],
  bollard: ["bollard.steel"],
  wall: ["wall.concrete", "wall.bridge_pier"],
};
const ALL = Object.values(IDS).flat();
const STATES = ["dry", "damp", "wet", "flooded", "snow", "slush", "ice", "wet_ice"];

const variants = new Map(DATA.variants.map(v => [v.id, v]));
const sources = new Map(DATA.sources.map(s => [s.id, s]));
const phys = id => variants.get(id).physical;
const val = (id, key) => phys(id)[key]?.value;
const requiredFor = classId => {
  const cls = DATA.classes.find(c => c.id === classId);
  return [...new Set(cls.models.flatMap(ref => DATA.models.find(m => m.id === ref.model).requires))];
};
const idsOf = classId => DATA.variants.filter(v => v.class === classId).map(v => v.id);
const noteText = readFileSync(new URL("./notes/environment.md", import.meta.url), "utf8");

test("each environment class has the variants the spec lists, with Chinese labels, its default kept and no render block", () => {
  for (const [classId, ids] of Object.entries(IDS)) {
    assert.deepEqual(idsOf(classId).sort(), [...ids].sort(), classId);
    assert.equal(DATA.classes.find(c => c.id === classId).defaultVariant, ids[0], classId);
  }
  for (const id of ALL) {
    assert.match(variants.get(id).label, /[一-鿿]/, id);
    // The environment classes list no render model, so no variant needs a render template.
    assert.equal(variants.get(id).render, undefined, id);
  }
});

test("every variant carries every field its class's models require, and validation is clean", () => {
  for (const id of ALL) for (const key of requiredFor(variants.get(id).class)) assert.ok(phys(id)[key], `${id}.${key}`);
  assert.deepEqual(validateLibrary(DATA), { errors: [], warnings: [] });
  // Working width is a field of its own and the planned barrier model reads it.
  assert.deepEqual([FIELDS.working_width_m.unit, FIELDS.working_width_m.domains], ["m", ["environment"]]);
  assert.ok(requiredFor("barrier").includes("working_width_m"));
});

test("every measured, derived, calibrated or assumed-with-source value cites a fetched source and explains itself", () => {
  for (const id of ALL) {
    for (const [key, entry] of Object.entries(phys(id))) {
      assert.ok(entry.note, `${id}.${key}: needs a note`);
      if (entry.status === "unavailable") assert.equal(entry.value, null, `${id}.${key}`);
      if (!entry.source) continue;
      const source = sources.get(entry.source);
      assert.ok(source, `${id}.${key}: source ${entry.source}`);
      if (source.kind === "repo-document") continue; // engine values (legacy) cite the repo snapshot
      assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, entry.source);
      assert.match(source.url, /^https:\/\//, entry.source);
      if (entry.status === "derived") assert.match(entry.note, /[×=÷−]/, `${id}.${key}: derived needs the method`);
    }
  }
  // A value of status measured must come from a source that has real content, not an abstract.
  for (const id of ALL) for (const [key, entry] of Object.entries(phys(id))) {
    if (entry.status === "measured") assert.notEqual(sources.get(entry.source).kind, "abstract-only", `${id}.${key}`);
  }
});

test("every environment source is used by a variant, a model or the note, and the note names every one", () => {
  const used = JSON.stringify([DATA.variants, DATA.models]);
  for (const source of ENVIRONMENT_SOURCES) {
    assert.ok(used.includes(`"${source.id}"`) || used.includes(source.id), `${source.id} is not referenced by any variant or model`);
    assert.ok(noteText.includes(source.id), `${source.id} is not named in notes/environment.md`);
    assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/, source.id);
    assert.ok(source.note.length > 20, source.id);
  }
});

test("weather variants mirror physics/weather.js CONDITIONS ids and values exactly, and stay legacy", () => {
  assert.deepEqual(IDS.weather.map(id => id.slice("weather.".length)).sort(), Object.keys(CONDITIONS).sort());
  for (const [condition, row] of Object.entries(CONDITIONS)) {
    const id = `weather.${condition}`;
    for (const key of ["rain_mm_h", "snow_mm_h", "visibility_m", "cloud_cover"]) {
      assert.equal(phys(id)[key].value, row[key], `${id}.${key}`);
      assert.equal(phys(id)[key].status, "legacy", `${id}.${key}`);
    }
    // The legacy snapshot points every condition at its variant.
    assert.equal(LEGACY.weather_conditions.types[condition].variant, id);
  }
  // The temperature and ice flag have no field: the note must say so for the two conditions that carry them.
  assert.match(variants.get("weather.ice").note, /temperature_c = −4/);
  assert.match(variants.get("weather.snow").note, /temperature_c = −2/);
});

test("weather plausibility against the fetched class definitions", () => {
  // CWA 大雨: hourly rain of 40 mm or more. The engine's rain preset is below it, heavy_rain sits at the bound.
  assert.ok(val("weather.rain", "rain_mm_h") < 40);
  assert.equal(val("weather.heavy_rain", "rain_mm_h"), 40);
  assert.match(sources.get("cwa-warning-definitions").applies, /時雨量 40 mm 以上/);
  // WMO: fog is visibility below 1,000 m; the haze presets stay well above it and rain presets reduce visibility stepwise.
  assert.ok(val("weather.fog", "visibility_m") < 1000);
  for (const id of ["weather.clear", "weather.cloudy", "weather.rain", "weather.heavy_rain", "weather.snow", "weather.ice"]) assert.ok(val(id, "visibility_m") >= 1000, id);
  assert.ok(val("weather.clear", "visibility_m") > val("weather.cloudy", "visibility_m") && val("weather.cloudy", "visibility_m") > val("weather.rain", "visibility_m")
    && val("weather.rain", "visibility_m") > val("weather.heavy_rain", "visibility_m"));
  // The naming difference from the spec is on record.
  assert.match(variants.get("weather.heavy_rain").note, /豪雨/);
});

test("surface.dense_asphalt is the engine's own friction table, all legacy, and wet is below dry", () => {
  for (const state of STATES) {
    const engine = tyreFriction(state, 0);
    for (const [kind, expected] of [["peak", engine.peak], ["slide", engine.slide]]) {
      const entry = phys("surface.dense_asphalt")[`mu_${kind}_${state}`];
      assert.equal(entry.status, "legacy", `${state} ${kind}`);
      assert.equal(entry.value, expected, `${state} ${kind}`);
    }
  }
  assert.equal(val("surface.dense_asphalt", "drainage_factor"), LEGACY.weather_surface.types.defaults.values.drainage_factor);
  const order = kind => STATES.map(state => val("surface.dense_asphalt", `mu_${kind}_${state}`));
  for (const kind of ["peak", "slide"]) {
    const [dry, damp, wet, flooded] = order(kind);
    assert.ok(dry > damp && damp > wet && wet > flooded, kind);
    // The wet tyre value stays at or below the dry one (and slide at or below peak) for every state.
    STATES.forEach(state => assert.ok(val("surface.dense_asphalt", `mu_slide_${state}`) < val("surface.dense_asphalt", `mu_peak_${state}`), state));
  }
  assert.ok(val("surface.dense_asphalt", "mu_peak_wet") < val("surface.dense_asphalt", "mu_peak_dry"));
  // VTI 980 (SFT, 70 km/h): the most common bin of new-pavement wet friction is 0.65 to 0.70. That bin is a mode, not a range; the engine's
  // wet peak at that speed is only compared with it, in the note, never swapped in.
  const speed = tyreFriction("wet", 70 / 3.6, { waterFilmMm: 0 }).peak;
  assert.ok(speed >= 0.65 && speed <= val("surface.dense_asphalt", "mu_peak_wet"), String(speed));
  assert.match(variants.get("surface.dense_asphalt").note, /最常見的級距是 0\.65 到 0\.70/);
  assert.match(variants.get("surface.dense_asphalt").note, /0\.709 到 0\.683/);
});

test("surfaces other than dense asphalt carry no friction numbers, so none is borrowed from the engine table", () => {
  for (const id of IDS.surface.slice(1)) {
    for (const [key, entry] of Object.entries(phys(id))) {
      assert.equal(entry.status, "unavailable", `${id}.${key}`);
      assert.ok(Number.isNaN(LIBRARY.value(LIBRARY.resolve(id), key)), `${id}.${key} compiles to NaN`);
    }
  }
  // The pendulum numbers are in the notes, labelled as readings, not converted.
  assert.match(variants.get("surface.road_marking").note, /不是摩擦係數/);
  assert.match(variants.get("surface.steel_cover").note, /BPN 不是輪胎摩擦係數/);
});

test("barrier values are the measured numbers of one test each, and working width covers the dynamic deflection", () => {
  const w = phys("barrier.w_beam");
  // MwRSF TRP-03-272-13, test MGSSYP-1 (MASH 3-11): 40.0 in, 53.8 in, 31 in.
  assert.equal(w.dynamic_deflection_m.value, 1.016);
  assert.equal(w.working_width_m.value, 1.367);
  assert.equal(w.height_m.value, 0.787);
  assert.ok(w.working_width_m.value >= w.dynamic_deflection_m.value);
  assert.ok(Math.abs(w.dynamic_deflection_m.value - 40.0 * 0.0254) < 1e-3 && Math.abs(w.working_width_m.value - 53.8 * 0.0254) < 2e-3 && Math.abs(w.height_m.value - 31 * 0.0254) < 1e-3);
  // The other test of the same report used a 32 in rail: its numbers must not leak into this variant.
  assert.notEqual(w.height_m.value, 0.813);
  for (const key of ["length_m", "width_m", "mass_kg", "lateral_stiffness_npm"]) assert.equal(w[key].status, "unavailable", key);
  assert.match(variants.get("barrier.w_beam").note, /MGSSYP-1/);
  assert.match(variants.get("barrier.w_beam").note, /不是台灣的施工型式/);
  const nj = phys("barrier.new_jersey");
  assert.equal(nj.height_m.value, 0.813);
  assert.equal(nj.width_m.value, 0.381);
  assert.equal(nj.working_width_m.value, 0.485);
  // The report records NA for the deflection: that is not zero.
  assert.equal(nj.dynamic_deflection_m.status, "unavailable");
  assert.match(variants.get("barrier.new_jersey").note, /NA/);
  for (const id of ["barrier.w_beam", "barrier.new_jersey"]) {
    assert.ok(val(id, "height_m") >= 0.7 && val(id, "height_m") <= 0.9, id);
    const deflection = val(id, "dynamic_deflection_m");
    if (typeof deflection === "number") assert.ok(val(id, "working_width_m") >= deflection, id);
  }
  for (const entry of Object.values(phys("barrier.crash_cushion"))) assert.equal(entry.status, "unavailable");
  // Test levels as the archived FHWA page states them, kept verbatim (including its 9,000 kg).
  assert.match(sources.get("fhwa-barrier-test-levels").applies, /9,000 kg 單體卡車/);
});

test("curb heights sit inside the regulation's classes under the 111, 113 and 115 tables, with the face-slope condition stated", () => {
  const barrier = val("curb.barrier", "height_m"), mountable = val("curb.mountable", "height_m");
  // Table 15.1.1: barrier curbs 10 to 20 cm (sidewalk 15 cm or less), mountable curbs at most 15 cm (flat face at most 10 cm).
  assert.ok(barrier > 0.10 && barrier <= 0.15, String(barrier));
  assert.ok(mountable > 0 && mountable <= 0.10, String(mountable));
  assert.ok(mountable < barrier);
  for (const id of ["curb.barrier", "curb.mountable"]) {
    assert.equal(phys(id).height_m.status, "assumed", id);
    assert.equal(phys(id).height_m.source, "nlma-urban-road-design-code-115", id);
    assert.match(phys(id).height_m.note, /沒有典型高度的出處/, id);
    assert.equal(phys(id).length_m.status, "unavailable", id);
  }
  assert.match(sources.get("nlma-urban-road-design-code-111").applies, /h ≤ 10 cm/);
  assert.match(sources.get("nlma-urban-road-design-code-113-briefing").applies, /h < 10 cm/);
  assert.match(sources.get("nlma-urban-road-design-code-115").applies, /可跨式 h < 10 cm/);
  for (const id of ["curb.barrier", "curb.mountable"]) assert.match(phys(id).height_m.note, /V\/H/, id);
  // The 113 briefing explains a change; the full text is the 115 version.
  assert.equal(sources.get("nlma-urban-road-design-code-113-briefing").kind, "report");
});

test("tree diameters come from the two second-hand figures, and the medium default has none", () => {
  const small = phys("tree.small"), large = phys("tree.large");
  assert.equal(small.trunk_diameter_m.value, Number((4 * 0.0254).toFixed(4)));
  assert.equal(large.trunk_diameter_m.value, Number((20 * 0.0254).toFixed(4)));
  assert.equal(large.width_m.value, large.trunk_diameter_m.value);
  assert.equal(large.length_m.value, large.trunk_diameter_m.value);
  assert.equal(small.width_m.value, small.trunk_diameter_m.value);
  // R18: the length_m floor is 0.05 m (as width_m), so the 0.1016 m trunk is a valid length and is derived like the other sizes.
  assert.equal(FIELDS.length_m.min, FIELDS.width_m.min);
  assert.ok(small.trunk_diameter_m.value >= FIELDS.length_m.min);
  assert.equal(small.length_m.status, "derived");
  assert.equal(small.length_m.value, small.trunk_diameter_m.value);
  // The Caltrans note has no measurement-height claim (the survey gives none).
  assert.doesNotMatch(variants.get("tree.small").note, /24 in/);
  assert.doesNotMatch(sources.get("caltrans-2010-trees-highway-safety").note, /24 in/);
  assert.ok(small.trunk_diameter_m.value < large.trunk_diameter_m.value);
  for (const entry of Object.values(phys("tree.medium"))) assert.equal(entry.status, "unavailable");
  for (const id of ["tree.small", "tree.large"]) assert.equal(phys(id).height_m.status, "unavailable", id);
  assert.match(sources.get("caltrans-2010-trees-highway-safety").note, /次級調查/);
});

test("poles, bollards and walls have no invented numbers: every field is unavailable with a reason, except the bollard height range", () => {
  for (const id of [...IDS.pole, ...IDS.bollard, ...IDS.wall]) {
    for (const [key, entry] of Object.entries(phys(id))) {
      if (id === "bollard.steel" && key === "height_m") continue;
      assert.equal(entry.status, "unavailable", `${id}.${key}`);
      assert.ok(entry.note.length > 5, `${id}.${key}`);
    }
  }
  // Regulation 14.2 clause 6: bollard height 0.6 m to 0.75 m at the crossing; the value is the midpoint and says so.
  const bollard = phys("bollard.steel").height_m;
  assert.equal(bollard.status, "assumed");
  assert.ok(bollard.value >= 0.6 && bollard.value <= 0.75 && bollard.value === (0.6 + 0.75) / 2, String(bollard.value));
  assert.match(bollard.note, /\(0\.6 \+ 0\.75\) ÷ 2/);
  assert.match(variants.get("pole.breakaway_light").note, /3-60/);
});

test("composition keys are consistent: every vehicle and person class has one, no environment class does", () => {
  const classes = new Map(DATA.classes.map(c => [c.id, c]));
  for (const key of Object.keys(DATA.composition)) {
    const [classId, host] = key.split("@");
    assert.ok(classes.has(classId), key);
    if (host !== undefined) assert.equal(classes.get(host).domain, "vehicle", key);
    assert.notEqual(classes.get(classId).domain, "environment", `${key}: no source supports an environment composition`);
  }
  for (const cls of DATA.classes) {
    if (cls.domain === "environment") continue;
    const own = Object.hasOwn(DATA.composition, cls.id);
    const ridden = Object.keys(DATA.composition).some(key => key.startsWith(`${cls.id}@`));
    assert.ok(own || ridden, `${cls.id} has no composition`);
    // The library resolves it too.
    assert.ok(LIBRARY.composition(cls.id, cls.id === "rider" ? "motorcycle" : undefined).length > 0, cls.id);
  }
});
