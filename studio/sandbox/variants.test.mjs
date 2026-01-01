// Sandbox vehicle variants (library-backed bodies). The class-mode digest pins the behaviour that existed before
// variants: with vehicleDetail "class" a run must stay bit-identical, so old experiment records still reproduce.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";

import { LIBRARY, DATA } from "../../library/index.js";
import { compileLibrary } from "../../library/compile.js";
import { FIELDS } from "../../library/schema.js";
import { runSandbox } from "../lab/sandbox-run.mjs";
import { expandDesign, findTarget } from "../lab/targets.mjs";
import { DT, SandboxWorld } from "./engine.js";
import { VEHICLE, buildVariantTable, driverProfile, drawBody, mulberry32 } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const FIXTURE = new URL("./fixtures/class-mode-digest.json", import.meta.url);
const junction = SCENARIOS.find(scene => scene.id === "junction");
const SANDBOX_TYPES = ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle", "pedestrian"];
const TWO_WHEELERS = ["motorcycle"];

function newWorld({ seed = 7, settings = {}, library, drop = [] } = {}) {
  const values = settingsFor(junction, { seed, maxFrames: 0, ...settings });
  for (const key of drop) delete values[key];
  return new SandboxWorld(junction, values, { library });
}

// SHA-256 over the JSON of [time, [[id, x, y, v] ...]] taken from the observation every second.
function digestRun({ seed, durationS, settings = {}, library, drop }) {
  const world = newWorld({ seed, settings, library, drop });
  const steps = Math.round(durationS / DT);
  const every = Math.round(1 / DT);
  const sequence = [];
  for (let i = 1; i <= steps; i++) {
    world.step({ observe: false });
    if (i % every !== 0) continue;
    const { agents } = world.observe([]).observation;
    sequence.push([i * DT, agents.map(a => [a.id, a.position_m[0], a.position_m[1], a.speed_mps])]);
  }
  const json = JSON.stringify(sequence);
  return { sha256: createHash("sha256").update(json).digest("hex"), snapshots: sequence.length, agentRows: sequence.reduce((n, [, rows]) => n + rows.length, 0) };
}

const PROCEDURE = "junction scenario, settingsFor defaults except seed 7 and vehicleDetail 'class'; step 120 s at DT=0.05; every 1 s take " +
  "observe([]).observation.agents and keep [id, position_m[0], position_m[1], speed_mps]; sha256 of JSON.stringify([[time_s, rows]...])";
const expectedDigest = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

// G27 1b (T2): sha256/agentRows pin the "pre-g27" run; sha256_g27_1b/agentRows_g27_1b the same procedure under "off".
test("class mode reproduces the pre-variant digest", () => {
  const got = digestRun({ seed: 7, durationS: 120, settings: { vehicleDetail: "class", behaviourLegacy: "pre-g27" } });
  if (process.env.UPDATE_CLASS_DIGEST) {
    const siblings = Object.fromEntries(Object.entries(expectedDigest()).filter(([key]) => key.endsWith("_g27_1b")));
    writeFileSync(FIXTURE, JSON.stringify({ procedure: PROCEDURE, scenario: "junction", seed: 7, durationS: 120, ...got, ...siblings }, null, 2) + "\n");
  }
  const expected = expectedDigest();
  assert.equal(got.snapshots, expected.snapshots);
  assert.equal(got.agentRows, expected.agentRows);
  assert.equal(got.sha256, expected.sha256);
});
test("class mode reproduces the pre-variant digest (g27-1b)", () => {
  const got = digestRun({ seed: 7, durationS: 120, settings: { vehicleDetail: "class", behaviourLegacy: "off" } });
  const expected = expectedDigest();
  assert.equal(got.snapshots, expected.snapshots);
  assert.equal(got.agentRows, expected.agentRows_g27_1b);
  assert.equal(got.sha256, expected.sha256_g27_1b);
});

test("an absent vehicleDetail means class mode, in the engine and in the experiment runner", () => {
  const expected = expectedDigest();
  assert.equal(digestRun({ seed: 7, durationS: 120, settings: { behaviourLegacy: "pre-g27" }, drop: ["vehicleDetail"] }).sha256, expected.sha256);
  // Old records hold fully expanded parameters without the key: they must still equal an explicit class run.
  const { vehicleDetail, maxFrames, ...old } = settingsFor(junction, { seed: 7 });
  assert.equal(vehicleDetail, "variant", "Studio's default");
  void maxFrames;
  const absent = runSandbox({ scenario: "junction", settings: old, durationS: 30 });
  const explicit = runSandbox({ scenario: "junction", settings: { ...old, vehicleDetail: "class" }, durationS: 30 });
  const variant = runSandbox({ scenario: "junction", settings: { ...old, vehicleDetail: "variant" }, durationS: 30 });
  assert.deepEqual(absent.metrics, explicit.metrics);
  assert.notDeepEqual(variant.metrics, explicit.metrics, "variant bodies change the run");
});

test("an absent vehicleDetail means class mode, in the engine and in the experiment runner (g27-1b)", () => {
  assert.equal(digestRun({ seed: 7, durationS: 120, settings: { behaviourLegacy: "off" }, drop: ["vehicleDetail"] }).sha256, expectedDigest().sha256_g27_1b);
});

test("the lab exposes vehicleDetail as an enum parameter and new designs record it explicitly", async () => {
  const target = findTarget("sandbox", "junction");
  const param = target.parameters.find(p => p.key === "vehicleDetail");
  assert.equal(param.type, "enum");
  assert.deepEqual(param.values, ["variant", "class"]);
  assert.equal(param.default, "variant");
  const { runs } = await expandDesign({ target: { kind: "sandbox", id: "junction" }, durationS: 60 }, target);
  assert.equal(runs[0].parameters.vehicleDetail, "variant");
  const pinned = await expandDesign({ target: { kind: "sandbox", id: "junction" }, durationS: 60, fixed: { vehicleDetail: "class" } }, target);
  assert.equal(pinned.runs[0].parameters.vehicleDetail, "class");
});

// The values are pinned as literals in library/legacy.test.mjs; this checks only the wiring.
test("VEHICLE is built from the library's legacy sandbox table as copies", () => {
  assert.deepEqual(Object.keys(VEHICLE), Object.keys(DATA.legacy.sandbox.types));
  assert.notEqual(VEHICLE.car, DATA.legacy.sandbox.types.car.values, "rows are copies");
});

test("vehicleDetail is a Studio setting defaulting to variants", async () => {
  const { COMMON_SETTINGS } = await import("./scenarios.js");
  const field = COMMON_SETTINGS.find(f => f.key === "vehicleDetail");
  assert.equal(field.label, "車種細分");
  assert.equal(field.default, "variant");
  assert.deepEqual(field.options.map(([value]) => value), ["variant", "class"]);
});

// --- helpers ----------------------------------------------------------------------------------------------------------

function libraryWith(edit) {
  const data = structuredClone(DATA);
  edit(data);
  return compileLibrary(data);
}
const variantOf = (data, id) => data.variants.find(v => v.id === id);
const setPhysical = (data, id, field, value) => {
  variantOf(data, id).physical[field] = value === null
    ? { value: null, unit: FIELDS[field].unit, status: "unavailable", note: "test: removed" }
    : { value, unit: FIELDS[field].unit, status: "assumed", note: "test fixture" };
};
const only = (data, key, id) => { data.composition[key] = { [id]: { value: 1, unit: "1", status: "assumed", note: "test fixture" } }; };

// One variant per class carrying exactly the class legacy body (two-wheelers: bike 185 kg + rider 75 kg = 260 kg).
function legacyBodyLibrary() {
  return libraryWith(data => {
    const body = (type, id, mass, extra = {}) => {
      only(data, type, id);
      for (const [field, value] of Object.entries({ length_m: VEHICLE[type].length, width_m: VEHICLE[type].width, height_m: VEHICLE[type].height, curb_mass_kg: mass, ...extra })) setPhysical(data, id, field, value);
      // The library checks wheelbase + overhangs against the length; the legacy length is not a real vehicle's.
      for (const field of ["wheelbase_m", "overhang_front_m", "overhang_rear_m"]) if (variantOf(data, id).physical[field]) setPhysical(data, id, field, null);
    };
    body("car", "car.sedan", 1400, { payload_kg: 0 });
    body("motorcycle", "motorcycle.scooter", 185, { payload_kg: 0 });
    body("heavy_vehicle", "heavy_vehicle.rigid_truck", 12000, { payload_kg: 5000 }); // R28: a payload is not added
    body("articulated_vehicle", "articulated_vehicle.semi_trailer", 22000, { payload_kg: 0 });
    only(data, "pedestrian", "pedestrian.adult_male");
    for (const [field, value] of [["length_m", 0.5], ["width_m", 0.5], ["height_m", 1.7], ["body_mass_kg", 75]]) setPhysical(data, "pedestrian.adult_male", field, value);
    only(data, "rider@motorcycle", "rider.adult_male");
    for (const [field, value] of [["body_mass_kg", 74], ["helmet_mass_kg", 1], ["cargo_mass_kg", 0]]) setPhysical(data, "rider.adult_male", field, value);
  });
}

// Steps a run and records every moving agent and pedestrian once, at first sight.
function observeRun({ durationS = 240, ...options } = {}) {
  const world = newWorld(options);
  const seen = new Map();
  const note = a => {
    if (a.static || seen.has(a.id)) return;
    seen.set(a.id, { id: a.id, type: a.type, variant: a.variant, variantFallback: a.variantFallback, riderVariant: a.riderVariant, passengerVariants: a.passengerVariants,
      length: a.length, width: a.width, height: a.height, mass: a.mass, riderStature: a.riderStature, riderMass: a.riderMass });
  };
  const snapshots = [];
  for (let i = 1; i <= Math.round(durationS / DT); i++) {
    world.step({ observe: false });
    for (const a of world.agents.values()) note(a);
    for (const p of world.pedestrians.values()) if (!p.rider) note(p);
    if (i % 100 === 0) snapshots.push(world.observe([]).observation.agents);
  }
  return { world, seen: [...seen.values()], snapshots };
}

const classOfVariant = (library, id) => library.classes[library.classOf[library.index.get(id)]];

// What a variant's body must be, computed straight from the library (not through the sandbox table code).
function oracle(library, a) {
  const value = (id, field) => library.value(library.index.get(id), field);
  const optional = x => (Number.isFinite(x) ? x : 0);
  const legacy = VEHICLE[a.type];
  let dims;
  if (a.type === "pedestrian") dims = [value(a.variant, "length_m"), value(a.variant, "width_m"), value(a.variant, "height_m"), value(a.variant, "body_mass_kg")];
  else {
    const bike = TWO_WHEELERS.includes(a.type);
    const own = value(a.variant, "curb_mass_kg"); // R28: payload_kg is not added
    const person = id => value(id, "body_mass_kg") + optional(value(id, "helmet_mass_kg")) + optional(value(id, "cargo_mass_kg"));
    // The operator and every passenger add their body mass (+ helmet, + cargo) to the bike's curb mass.
    const rider = bike ? [a.riderVariant, ...a.passengerVariants].reduce((sum, id) => sum + person(id), 0) : 0;
    dims = [value(a.variant, "length_m"), value(a.variant, "width_m"), bike ? legacy.height : value(a.variant, "height_m"), own + rider];
  }
  const fallback = !dims.every(Number.isFinite);
  return { fallback, dims: fallback ? [legacy.length, legacy.width, legacy.height, legacy.mass] : dims };
}

function checkAgents(library, seen) {
  for (const a of seen) {
    const want = oracle(library, a);
    const label = `${a.id} (${a.variant})`;
    assert.equal(a.variantFallback, want.fallback, label);
    // Length carries the engine's existing +-3 % per-vehicle jitter; pedestrians have none.
    const ratio = a.length / want.dims[0];
    assert(ratio >= 0.97 - 1e-9 && ratio <= 1.03 + 1e-9, `${label} length ${a.length} vs ${want.dims[0]}`);
    assert.equal(a.width, want.dims[1], label);
    assert.equal(a.height, want.dims[2], label);
    assert(Math.abs(a.mass - want.dims[3]) < 1e-9, `${label} mass ${a.mass} vs ${want.dims[3]}`);
    for (const key of ["length", "width", "height", "mass"]) assert(Number.isFinite(a[key]) && a[key] > 0, `${label} ${key} = ${a[key]}`);
  }
}

// --- variant mode on the real library ---------------------------------------------------------------------------------

test("variant mode: each agent is a variant of its own class with library dimensions and mass", () => {
  const { seen } = observeRun({ settings: { vehicleDetail: "variant" } });
  const types = new Set(seen.map(a => a.type));
  // The junction scenario has no articulated traffic; that class is covered through the table below.
  for (const type of SANDBOX_TYPES.filter(type => type !== "articulated_vehicle")) assert(types.has(type), `no ${type} spawned`);
  for (const a of seen) {
    assert.equal(classOfVariant(LIBRARY, a.variant), a.type, `${a.id} is ${a.variant}`);
    if (TWO_WHEELERS.includes(a.type)) {
      assert(LIBRARY.composition("rider", a.type).some(row => LIBRARY.variants[row.variant] === a.riderVariant), `${a.id} rider ${a.riderVariant}`);
      assert.equal(classOfVariant(LIBRARY, a.riderVariant), "rider");
      // R23: the operator is never a passenger row, passengers always are, and a motorcycle carries at most two.
      assert(!/^rider\.passenger_/.test(a.riderVariant), `${a.id} operator ${a.riderVariant}`);
      assert(a.passengerVariants.length <= 2 && a.passengerVariants.every(id => /^rider\.passenger_/.test(id) && classOfVariant(LIBRARY, id) === "rider"));
    } else assert.equal(a.riderVariant ?? null, null);
  }
  checkAgents(LIBRARY, seen);
  // Positive cases, so a table that silently fell back everywhere cannot pass: known-good variants keep library values.
  const sedan = seen.find(a => a.variant === "car.sedan");
  assert.equal(sedan.variantFallback, false);
  assert.equal(sedan.width, LIBRARY.value(LIBRARY.index.get("car.sedan"), "width_m"));
  const sedanIndex = LIBRARY.index.get("car.sedan");
  assert.equal(sedan.mass, LIBRARY.value(sedanIndex, "curb_mass_kg"), "an empty car runs at curb mass");
  const scooter = seen.find(a => a.variant === "motorcycle.scooter" && !a.variantFallback);
  assert.equal(scooter.height, VEHICLE.motorcycle.height, "two-wheelers keep the occupied-envelope height");
  assert.equal(scooter.width, LIBRARY.value(LIBRARY.index.get("motorcycle.scooter"), "width_m"));
  const truck = seen.find(a => a.variant === "heavy_vehicle.rigid_truck");
  const truckIndex = LIBRARY.index.get("heavy_vehicle.rigid_truck");
  assert.equal(truck.mass, LIBRARY.value(truckIndex, "curb_mass_kg"), "R28: the legal-maximum payload is not added");
  assert.equal(truck.mass, 9580);
  assert(LIBRARY.value(truckIndex, "payload_kg") > 0, "the fixture variant really has a payload");
});

test("variant mode: drawn bodies follow the class shares, fall back exactly where the library has gaps, and are never NaN", () => {
  const world = newWorld({ settings: { vehicleDetail: "variant" } });
  const fellBack = new Set();
  for (const type of SANDBOX_TYPES) {
    const rows = LIBRARY.composition(type);
    const counts = new Map();
    const N = 40000;
    for (let i = 0; i < N; i++) {
      // A test-only draw key per draw (harness, ruling 8 of the Task 3 report): in "off" the body is drawn under the key.
      const body = world.bodyFor(type, `t:${type}:${i}`);
      counts.set(body.variant, (counts.get(body.variant) ?? 0) + 1);
      for (const key of ["length", "width", "height", "mass"]) assert(Number.isFinite(body[key]) && body[key] > 0, `${body.variant} ${key}`);
      if (body.variantFallback) fellBack.add(body.variant);
      assert.equal(classOfVariant(LIBRARY, body.variant), type);
    }
    // The dedicated stream draws each variant at its composition share (binomial noise at N = 40000 is under 0.003).
    for (const row of rows) {
      const share = (counts.get(LIBRARY.variants[row.variant]) ?? 0) / N;
      assert(Math.abs(share - row.share) < 0.012, `${LIBRARY.variants[row.variant]}: drew ${share.toFixed(4)} vs share ${row.share}`);
    }
  }
  // Exactly the variants whose body fields the library lacks (data today: three heavy trucks, the stroller, the full trailer).
  const missing = new Set();
  for (const type of SANDBOX_TYPES) {
    for (const row of LIBRARY.composition(type)) {
      const i = row.variant;
      const fields = type === "pedestrian" ? ["length_m", "width_m", "height_m", "body_mass_kg"]
        : ["length_m", "width_m", "curb_mass_kg", ...(TWO_WHEELERS.includes(type) ? [] : ["height_m"])];
      if (!fields.every(f => Number.isFinite(LIBRARY.value(i, f)))) missing.add(LIBRARY.variants[i]);
    }
  }
  assert.deepEqual([...fellBack].sort(), [...missing].sort());
  assert(fellBack.size > 0 && fellBack.has("pedestrian.stroller") && fellBack.has("heavy_vehicle.garbage_truck"));
});

test("variant mode: a run records only finite numbers and carries the variant fields in its snapshots", () => {
  const { seen, snapshots } = observeRun({ durationS: 300, settings: { vehicleDetail: "variant" } });
  checkAgents(LIBRARY, seen);
  for (const frame of snapshots) {
    for (const agent of frame) {
      for (const [key, value] of Object.entries(agent)) {
        const numbers = Array.isArray(value) ? value : [value];
        for (const x of numbers) if (typeof x === "number") assert(Number.isFinite(x), `${agent.id}.${key} = ${x}`);
      }
      assert(agent.variant === null || typeof agent.variant === "string");
    }
  }
  const frame = snapshots.flat();
  assert(frame.some(agent => agent.variant && agent.variant_fallback === false));
  const bikes = frame.filter(agent => agent.type === "motorcycle" && agent.variant);
  assert(bikes.every(agent => typeof agent.rider_variant === "string" && Array.isArray(agent.passenger_variants)));
  assert(frame.filter(agent => agent.type === "car").every(agent => agent.rider_variant === null && agent.passenger_variants.length === 0));
});

test("class mode emits variant null and null/empty variant fields, consistently for every agent", () => {
  const { seen, snapshots } = observeRun({ durationS: 120, settings: { vehicleDetail: "class" } });
  assert(seen.every(a => a.variant === null && a.variantFallback === false));
  for (const agent of snapshots.flat()) {
    assert.equal(agent.variant, null);
    assert.equal(agent.variant_fallback, null);
    assert.equal(agent.rider_variant, null);
    assert.deepEqual(agent.passenger_variants, []);
  }
});

// --- table, fallback and RNG --------------------------------------------------------------------------------------------

test("drawBody: whole-body fallback never mixes fields, optional masses count as zero, rider mass joins the bike", () => {
  const table = buildVariantTable(LIBRARY);
  const idx = id => LIBRARY.index.get(id);
  // First variant of the heavy mix is the garbage truck: unknown dimensions, so the class body with its id kept.
  const garbage = drawBody(table, "heavy_vehicle", () => 0);
  assert.equal(garbage.variant, "heavy_vehicle.garbage_truck");
  assert.deepEqual([garbage.length, garbage.width, garbage.height, garbage.mass], [VEHICLE.heavy_vehicle.length, VEHICLE.heavy_vehicle.width, VEHICLE.heavy_vehicle.height, VEHICLE.heavy_vehicle.mass]);
  assert.equal(garbage.variantFallback, true);
  // The car mix is cumulative: a draw of 0 is the first listed variant, a draw just under 1 the last.
  const rows = LIBRARY.composition("car");
  assert.equal(drawBody(table, "car", () => 0).variant, LIBRARY.variants[rows[0].variant]);
  assert.equal(drawBody(table, "car", () => 0.999999999).variant, LIBRARY.variants[rows.at(-1).variant]);
  // Sedan: curb mass only.
  const sedan = drawBody(table, "car", () => 0);
  assert.equal(sedan.mass, LIBRARY.value(idx("car.sedan"), "curb_mass_kg"));
  // Scooter plus rider: bike curb mass + rider body + helmet + cargo (unknown cargo is 0).
  for (let seed = 1; seed < 200; seed++) {
    const rng = mulberry32(seed);
    const body = drawBody(table, "motorcycle", rng);
    if (body.variant !== "motorcycle.scooter" || body.variantFallback) continue;
    const rider = idx(body.riderVariant);
    const carried = LIBRARY.value(rider, "body_mass_kg") + (LIBRARY.value(rider, "helmet_mass_kg") || 0) + (LIBRARY.value(rider, "cargo_mass_kg") || 0);
    assert(Math.abs(body.mass - (LIBRARY.value(idx("motorcycle.scooter"), "curb_mass_kg") + carried)) < 1e-9);
    assert.equal(body.height, VEHICLE.motorcycle.height);
    return;
  }
  assert.fail("no scooter drawn");
});

test("a variant with an unknown required dimension takes the class legacy body (injected library)", () => {
  const library = libraryWith(data => {
    only(data, "car", "car.sedan");
    setPhysical(data, "car.sedan", "width_m", null);
    only(data, "motorcycle", "motorcycle.scooter");
    only(data, "rider@motorcycle", "rider.adult_male");
    setPhysical(data, "rider.adult_male", "body_mass_kg", null); // unknown rider body mass: the two-wheeler falls back
    only(data, "pedestrian", "pedestrian.adult_male");
    setPhysical(data, "pedestrian.adult_male", "body_mass_kg", null);
  });
  const { seen } = observeRun({ durationS: 240, library, settings: { vehicleDetail: "variant" } });
  for (const type of ["car", "motorcycle", "pedestrian"]) {
    const list = seen.filter(a => a.type === type);
    assert(list.length > 0, type);
    for (const a of list) {
      assert.equal(a.variantFallback, true, `${a.id}`);
      assert.deepEqual([a.width, a.height, a.mass], [VEHICLE[type].width, VEHICLE[type].height, VEHICLE[type].mass], a.id);
    }
  }
  // The two-wheeler keeps its picked variants even on fallback, and does not add a rider to the legacy mass.
  const bike = seen.find(a => a.type === "motorcycle");
  assert.equal(bike.variant, "motorcycle.scooter");
  assert.equal(bike.riderVariant, "rider.adult_male");
  assert.equal(bike.mass, VEHICLE.motorcycle.mass);
});

test("variant draws use their own stream: a variant run with legacy-identical bodies equals the class digest", () => {
  const library = legacyBodyLibrary();
  const got = digestRun({ seed: 7, durationS: 120, settings: { vehicleDetail: "variant", behaviourLegacy: "pre-g27" }, library });
  assert.equal(got.sha256, expectedDigest().sha256);
  // And the variant fields really were on (not a class-mode run in disguise).
  const { seen } = observeRun({ durationS: 60, library, settings: { vehicleDetail: "variant", behaviourLegacy: "pre-g27" } });
  assert(seen.length > 0 && seen.every(a => a.variant && a.variantFallback === false), "all agents are variants without fallback");
  for (const a of seen) assert.equal(a.mass, VEHICLE[a.type].mass, `${a.id} mass`);
});

// G27 1b twin: under "off" class mode takes its lengths from the catalogue (D59), so the pinned class digest (the default
// library's catalogue lengths) is not the comparison. The identity the test states holds with one library on both sides:
// with legacy-identical bodies a variant run equals a class run, so the variant draws touch no other draw.
test("variant draws use their own stream: a variant run with legacy-identical bodies equals the class digest (g27-1b)", () => {
  const library = legacyBodyLibrary();
  const got = digestRun({ seed: 7, durationS: 120, settings: { vehicleDetail: "variant", behaviourLegacy: "off" }, library });
  assert.equal(got.sha256, digestRun({ seed: 7, durationS: 120, settings: { vehicleDetail: "class", behaviourLegacy: "off" }, library }).sha256);
  const { seen } = observeRun({ durationS: 60, library, settings: { vehicleDetail: "variant", behaviourLegacy: "off" } });
  assert(seen.length > 0 && seen.every(a => a.variant && a.variantFallback === false), "all agents are variants without fallback");
  for (const a of seen) assert.equal(a.mass, VEHICLE[a.type].mass, `${a.id} mass`);
});

test("with the real library a variant run is deterministic for a seed and differs from the class run", () => {
  const variant = digestRun({ seed: 7, durationS: 60, settings: { vehicleDetail: "variant" } });
  const again = digestRun({ seed: 7, durationS: 60, settings: { vehicleDetail: "variant" } });
  assert.equal(variant.sha256, again.sha256, "deterministic for a seed");
  assert.notEqual(variant.sha256, digestRun({ seed: 7, durationS: 60, settings: { vehicleDetail: "class" } }).sha256);
});

// --- separated rider --------------------------------------------------------------------------------------------------

function crashBike(library, seeds = 400) {
  for (let seed = 1; seed < seeds; seed++) {
    const world = newWorld({ seed, library, settings: { vehicleDetail: "variant" } });
    world.demand = [];
    world.crossingDemand = [];
    const route = world.route(["east-in", "east-out"]);
    world.spawnAgent("motorcycle", route, driverProfile("motorcycle", world.settings, world.rng), 12);
    const bike = [...world.agents.values()].at(-1);
    bike.s = 20;
    Object.assign(bike, route.path.offsetPose(bike.s, 0));
    bike.d = 0;
    bike.vx = Math.cos(bike.yaw) * 12;
    bike.vy = Math.sin(bike.yaw) * 12;
    world.addStatic({ id: "parked", type: "car", lane_id: "east-in", s_m: 23.2 });
    world.events = [];
    world.contact(bike, world.agents.get("parked"), [Math.cos(bike.yaw), Math.sin(bike.yaw)], 0.05);
    const person = world.pedestrians.get(`${bike.id}-rider`);
    if (person) return { world, bike, person };
  }
  assert.fail("no seed separated the rider");
}

test("a separated rider takes the rider variant's stature and body mass (+ helmet), else the old 1.7 m and 75 kg", () => {
  const child = libraryWith(data => {
    only(data, "rider@motorcycle", "rider.passenger_child"); // helmet unknown, stature and body mass known
  });
  const a = crashBike(child);
  const kid = LIBRARY.index.get("rider.passenger_child");
  assert.equal(a.bike.riderVariant, "rider.passenger_child");
  assert.equal(a.person.height, LIBRARY.value(kid, "stature_m"));
  assert.equal(a.person.mass, LIBRARY.value(kid, "body_mass_kg"));
  const frame = a.world.observe([]).observation.agents;
  const snap = frame.find(agent => agent.id === a.person.id);
  assert.equal(snap.variant, null);
  assert.equal(snap.rider_variant, "rider.passenger_child");
  assert.equal(frame.find(agent => agent.id === a.bike.id).rider_variant, "rider.passenger_child");

  const adult = libraryWith(data => {
    only(data, "rider@motorcycle", "rider.adult_male");
    setPhysical(data, "rider.adult_male", "stature_m", null);
    setPhysical(data, "rider.adult_male", "body_mass_kg", null);
  });
  const b = crashBike(adult);
  assert.equal(b.person.height, 1.7);
  assert.equal(b.person.mass, 75);
  assert.equal(b.bike.variantFallback, true, "an unknown rider body mass sent the bike to the class body");

  const real = crashBike(LIBRARY);
  const rider = LIBRARY.index.get(real.bike.riderVariant);
  assert.equal(real.person.height, LIBRARY.value(rider, "stature_m"));
  assert.equal(real.person.mass, LIBRARY.value(rider, "body_mass_kg") + (LIBRARY.value(rider, "helmet_mass_kg") || 0));
});

// --- one body per arrival, operators and passengers (R23) --------------------------------------------------------------

test("a body is drawn once per arrival: failed room checks do not redraw it", () => {
  const world = newWorld({ settings: { vehicleDetail: "variant", demandScale: 3 } });
  let draws = 0;
  const bodyFor = world.bodyFor.bind(world);
  // The wrapper forwards the draw key too (harness, ruling 8 of the Task 3 report: in "off" bodyFor takes the arrival's key).
  world.bodyFor = (type, ...rest) => { if (type !== "pedestrian") draws++; return bodyFor(type, ...rest); };
  const admitted = new Map();
  for (let i = 0; i < Math.round(300 / DT); i++) {
    world.step({ observe: false });
    for (const a of world.agents.values()) if (!a.static && a.variant && !admitted.has(a.id)) admitted.set(a.id, a.variant);
  }
  // One draw per admitted vehicle, plus at most one body still held per entry and class when the run ends.
  const held = world.demand.reduce((n, entry) => n + Object.keys(entry.held ?? {}).length, 0);
  assert(admitted.size > 200, `${admitted.size} vehicles admitted`);
  assert.equal(draws, world.stats.spawned + held, "draws = admitted + still held");
  assert.equal(admitted.size, world.stats.spawned);
  // Saturated demand, yet the realised mix follows the shares (the redraw skewed it toward short bodies).
  const counts = new Map();
  for (const variant of admitted.values()) counts.set(variant, (counts.get(variant) ?? 0) + 1);
  const cars = LIBRARY.composition("car");
  const carTotal = cars.reduce((n, row) => n + (counts.get(LIBRARY.variants[row.variant]) ?? 0), 0);
  for (const row of cars.slice(0, 2)) {
    const share = (counts.get(LIBRARY.variants[row.variant]) ?? 0) / carTotal;
    // Within three binomial standard errors of the share for the cars admitted (about 100 here, so about ±0.14):
    // a fixed ±0.06 was 1.2 standard errors and failed on ordinary sampling noise once the junction rules changed
    // the RNG stream. It still fails a skew of more than about 0.14 either way.
    const bound = 3 * Math.sqrt(row.share * (1 - row.share) / carTotal);
    assert(Math.abs(share - row.share) < bound, `${LIBRARY.variants[row.variant]} realised ${share.toFixed(3)} vs ${row.share} (bound ${bound.toFixed(3)}, ${carTotal} cars)`);
  }
});

test("R23: motorcycle operators come from the non-passenger rows, passengers from occupancy and the passenger rows", () => {
  const table = buildVariantTable(LIBRARY);
  const passengerCounts = new Map();
  const N = 40000;
  const rng = mulberry32(5);
  const operators = new Map();
  for (let i = 0; i < N; i++) {
    const body = drawBody(table, "motorcycle", rng);
    assert(!/^rider\.passenger_/.test(body.riderVariant), body.riderVariant);
    assert(body.passengerVariants.every(id => /^rider\.passenger_/.test(id)));
    passengerCounts.set(body.passengerVariants.length, (passengerCounts.get(body.passengerVariants.length) ?? 0) + 1);
    operators.set(body.riderVariant, (operators.get(body.riderVariant) ?? 0) + 1);
  }
  for (const row of LIBRARY.occupancy("motorcycle")) {
    assert(Math.abs((passengerCounts.get(row.passengers) ?? 0) / N - row.share) < 0.01, `${row.passengers} passengers`);
  }
  // Operators are the non-passenger rows renormalised: delivery stays tiny, adult_male leads.
  const rows = LIBRARY.composition("rider", "motorcycle").filter(row => !/^rider\.passenger_/.test(LIBRARY.variants[row.variant]));
  const total = rows.reduce((n, row) => n + row.share, 0);
  for (const row of rows.slice(1, 3)) {
    assert(Math.abs((operators.get(LIBRARY.variants[row.variant]) ?? 0) / N - row.share / total) < 0.012, LIBRARY.variants[row.variant]);
  }
});

test("R23: passenger mass joins the bike; on fallback nothing is added; bicycles carry the operator only", () => {
  const table = buildVariantTable(LIBRARY);
  const value = (id, field) => LIBRARY.value(LIBRARY.index.get(id), field);
  const optional = x => (Number.isFinite(x) ? x : 0);
  let checked = 0;
  for (let seed = 1; seed < 400 && checked < 5; seed++) {
    const body = drawBody(table, "motorcycle", mulberry32(seed));
    if (body.variantFallback || body.passengerVariants.length === 0) continue;
    const person = id => value(id, "body_mass_kg") + optional(value(id, "helmet_mass_kg")) + optional(value(id, "cargo_mass_kg"));
    const want = value(body.variant, "curb_mass_kg") + person(body.riderVariant)
      + body.passengerVariants.reduce((sum, id) => sum + person(id), 0);
    assert(Math.abs(body.mass - want) < 1e-9, `${body.variant}: ${body.mass} vs ${want}`);
    checked++;
  }
  assert.equal(checked, 5);
  // A passenger of unknown body mass sends the bike to the class body, whose legacy mass already includes one rider.
  const library = libraryWith(data => {
    only(data, "motorcycle", "motorcycle.scooter");
    data.composition["rider@motorcycle"] = {
      "rider.adult_male": { value: 0.5, unit: "1", status: "assumed", note: "test fixture" },
      "rider.passenger_adult": { value: 0.5, unit: "1", status: "assumed", note: "test fixture" },
    };
    setPhysical(data, "rider.passenger_adult", "body_mass_kg", null);
    data.occupancy.motorcycle = { 1: { value: 1, unit: "1", status: "assumed", note: "test fixture" } };
  });
  const bike = drawBody(buildVariantTable(library), "motorcycle", mulberry32(1));
  assert.equal(bike.variantFallback, true);
  assert.equal(bike.mass, VEHICLE.motorcycle.mass);
  assert.deepEqual(bike.passengerVariants, ["rider.passenger_adult"], "the picked occupants are still carried");
  // Bicycles: no occupancy table, so no passengers, even if the host class had passenger rows.
  assert.deepEqual([...LIBRARY.occupancy("bicycle")], []);
});

test("a separated rider is the operator only; passengers stay on the bike", () => {
  const library = libraryWith(data => {
    only(data, "motorcycle", "motorcycle.scooter");
    data.composition["rider@motorcycle"] = {
      "rider.adult_male": { value: 0.5, unit: "1", status: "assumed", note: "test fixture" },
      "rider.passenger_adult": { value: 0.5, unit: "1", status: "assumed", note: "test fixture" },
    };
    data.occupancy.motorcycle = { 1: { value: 1, unit: "1", status: "assumed", note: "test fixture" } };
  });
  const { world, bike, person } = crashBike(library);
  assert.deepEqual([...bike.passengerVariants], ["rider.passenger_adult"]);
  assert.equal(person.riderVariant, "rider.adult_male");
  assert.equal([...world.pedestrians.values()].filter(p => p.rider).length, 1, "one separated person");
  const body = world.observe([]).observation.agents.find(agent => agent.id === bike.id);
  assert.deepEqual(body.passenger_variants, ["rider.passenger_adult"]);
});
