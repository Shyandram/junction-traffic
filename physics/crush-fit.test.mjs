// The car front crush coefficients are fitted to the repo's NHTSA NCAP frontal tests (physics/crush-fit.mjs). The library
// entry must be that fit, the engine must use it, and it must beat or match the pre-library pair on held-out cars.
import assert from "node:assert/strict";
import test from "node:test";
import { DATA, LIBRARY } from "../library/index.js";
import { LEGACY } from "../library/data/legacy.js";
import { NCAP_FRONTAL } from "./crush-calibration.mjs";
import { CAR_FRONT_TESTS, fitCarFront, leaveOneOut, logRms, scoreCarFront } from "./crush-fit.mjs";
import { STIFFNESS } from "./damage.js";
import { VEHICLE_PRESETS } from "./vehicle.js";

const sedan = field => LIBRARY.value(LIBRARY.resolve("car.sedan"), field);
const legacyFront = LEGACY.physics_damage.types.car.values.front;

test("the fit uses the eleven passenger-car NCAP tests, not the van", () => {
  assert.deepEqual(CAR_FRONT_TESTS.map(row => row.testNo), NCAP_FRONTAL.filter(row => row.type === "car").map(row => row.testNo));
  assert.equal(CAR_FRONT_TESTS.length, 11);
});

test("the library's car.sedan front crush entry is the fit, rounded to whole units, and the engine uses it", () => {
  const fit = fitCarFront(CAR_FRONT_TESTS);
  assert(Number.isFinite(fit.A) && Number.isFinite(fit.B) && fit.A > 0 && fit.B > 0);
  assert.equal(sedan("crush_front_a_npm"), Math.round(fit.A));
  assert.equal(sedan("crush_front_b_npm2"), Math.round(fit.B));
  assert.deepEqual(STIFFNESS.car.front, [sedan("crush_front_a_npm"), sedan("crush_front_b_npm2"), legacyFront[2]]);
});

test("held out, the fit beats or matches the pre-library pair on model/measured average crush (log-RMS)", () => {
  const loo = leaveOneOut(CAR_FRONT_TESTS);
  const old = scoreCarFront(CAR_FRONT_TESTS, { A: legacyFront[0], B: legacyFront[1] });
  assert.equal(loo.length, 11);
  assert(logRms(loo) <= logRms(old), `LOO ${logRms(loo)} vs legacy ${logRms(old)}`);
  const shipped = scoreCarFront(CAR_FRONT_TESTS, { A: sedan("crush_front_a_npm"), B: sedan("crush_front_b_npm2") });
  assert(logRms(shipped) <= logRms(old));
  assert.deepEqual(STIFFNESS.car.front.slice(0, 2), [sedan("crush_front_a_npm"), sedan("crush_front_b_npm2")], "scoring restores the table");
});


test("the engine sedan lies outside the fitted fleet's mass range, and the library says so", () => {
  // No validity-range field exists in the model schema (validity is free text), so the range and the extrapolation are
  // pinned in the text: the campbell-zones validity and the car.sedan crush notes must state the fleet's mass range and
  // that the engine sedan's mass is below it.
  const masses = CAR_FRONT_TESTS.map(row => row.mass);
  const [low, high] = [Math.min(...masses), Math.max(...masses)];
  const mass = VEHICLE_PRESETS.car.mass;
  assert.ok(mass < low, `engine sedan ${mass} kg vs fleet ${low}–${high} kg`);
  const kg = value => value.toLocaleString("en-US");
  const range = `${kg(low)}–${kg(high)} kg`;
  const crush = DATA.models.find(model => model.id === "campbell-zones");
  const stated = crush.validity.find(text => text.includes(range));
  assert.ok(stated, `campbell-zones validity must state the fit range ${range}`);
  assert.match(stated, new RegExp(`${kg(mass)} kg`));
  const sedanEntry = DATA.variants.find(row => row.id === "car.sedan").physical;
  for (const key of ["crush_front_a_npm", "crush_front_b_npm2"]) {
    assert.ok(sedanEntry[key].note.includes(range), `car.sedan ${key} note must state the fit range ${range}`);
    assert.ok(sedanEntry[key].note.includes(`${kg(mass)} kg`), `car.sedan ${key} note must state the engine sedan's mass`);
  }
});
