import assert from "node:assert/strict";
import test from "node:test";

import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { compileCorridorDriverProfiles } from "./corridor-driver-profiles.mjs";

// G27 1b (Ruling P1b-T2f): this test file is the entry point, so it resolves JUNCTION_BEHAVIOUR_LEGACY once; its tests run
// "off" in the default suite and "pre-g27" in the legacy-switch run. Explicit "pre-g27" stays only on tests pinning a BASE
// literal.
const SWITCH = resolveBehaviourLegacy(undefined);

const car = Object.freeze({ length: 4.5, width: 1.85, acceleration: 2.4, braking: 4, gap: 1.7 });
const motorcycle = Object.freeze({ length: 1.9, width: 0.7, acceleration: 3, braking: 3.5, gap: 0.7 });
const hardware = new Map([["car", car], ["motorcycle", motorcycle]]);
const dt = 0.1;
const compiler = config => compileCorridorDriverProfiles(config, hardware, dt, { legacy: SWITCH });

test("driver traits are optional and untouched vehicle types keep the base profile", () => {
  assert.equal(compiler(undefined), null);
  const profile = compiler({ seed: 0, vehicle_types: { car: { standstill_gap_m: [0, 0] } } });
  assert.equal(profile("rider", "motorcycle", motorcycle), motorcycle);
  assert.deepEqual(profile("driver", "car", car), { ...car, gap: 0 });
  assert.equal(car.gap, 1.7);
  const empty = compiler({ seed: 0, vehicle_types: { car: {} } });
  assert.equal(empty("driver", "car", car), car);
});

test("driver traits reproduce by seed and stable ID independently of processing order", () => {
  const vehicle_types = { car: { standstill_gap_m: [0.8, 3.2], following_headway_s: [0.5, 1.6], comfortable_braking_mps2: [1.4, 3] } };
  const first = compiler({ seed: 18, vehicle_types });
  const repeat = compiler({ seed: 18, vehicle_types });
  const alternate = compiler({ seed: 19, vehicle_types });
  const ids = ["car-08", "car-11", "car-30", "car-55"];
  const sampled = new Map(ids.map(id => [id, first(id, "car", car)]));
  for (const id of [...ids].reverse()) {
    const row = repeat(id, "car", car);
    assert.deepEqual(row, sampled.get(id));
    assert.notDeepEqual(row, alternate(id, "car", car));
    assert(row.gap >= 0.8 && row.gap <= 3.2);
    assert(row.driverHeadwaySeconds >= 0.5 && row.driverHeadwaySeconds <= 1.6);
    assert(row.driverComfortBrakingMps2 >= 1.4 && row.driverComfortBrakingMps2 <= 3);
    assert.equal(row.braking, car.braking);
    assert.equal(row.length, car.length);
  }
  assert.equal(new Set([...sampled.values()].map(row => row.gap)).size, ids.length);
});

test("configured ranges are copied and the remaining trait stays stable when another is added", () => {
  const carRanges = { standstill_gap_m: [1, 2] };
  const onlyGap = compiler({ seed: 4_294_967_295, vehicle_types: { car: carRanges } });
  const allTraits = compiler({ seed: 4_294_967_295,
    vehicle_types: { car: { following_headway_s: [dt, dt], ...carRanges, comfortable_braking_mps2: [4, 4] } } });
  const limited = { ...car, braking: 3.3 };
  const result = allTraits("specific-car", "car", limited);
  carRanges.standstill_gap_m[0] = 50;
  assert.equal(result.gap, onlyGap("specific-car", "car", car).gap);
  assert.equal(result.driverHeadwaySeconds, dt);
  assert.equal(result.driverComfortBrakingMps2, 3.3);
  assert.equal(result.braking, 3.3);
});

test("unknown driver profile properties and invalid sampling ranges fail at compilation", () => {
  for (const config of [null, [], { vehicle_types: {} }, { seed: -1, vehicle_types: {} }, { seed: 0.5, vehicle_types: {} },
    { seed: 4_294_967_296, vehicle_types: {} }, { seed: "1", vehicle_types: {} }, { seed: 0, vehicle_types: null },
    { seed: 0, vehicle_types: {}, seed_offset: 1 }]) {
    assert.throws(() => compiler(config), /driver_profiles/);
  }
  for (const vehicle_types of [{ pedestrian: {} }, { car: null }, { car: { headway_s: [1, 2] } },
    { car: { standstill_gap_m: [-1, 2] } }, { car: { standstill_gap_m: [2, 1] } }, { car: { standstill_gap_m: [1] } },
    { car: { standstill_gap_m: [1, Infinity] } }, { car: { following_headway_s: [0.05, 1] } },
    { motorcycle: { comfortable_braking_mps2: [0, 3] } }, { motorcycle: { comfortable_braking_mps2: [2, 3.6] } }]) {
    assert.throws(() => compiler({ seed: 0, vehicle_types }), /driver_profiles/);
  }
});
