import assert from "node:assert/strict";
import test from "node:test";

import { fdSha256, ltmTicks, sectionFd, toTicks } from "./section-fd.mjs";
import { MESO_CASE_SCHEMA, heldExits, signalHeld, validateMesoCase } from "./meso-case.mjs";

// LIFT config.py:5-7 (LENGTH 7.5, SPEED 12.5, REACTION 1): w = LENGTH / REACTION, k_j = 1 / LENGTH.
const LIFT_FD = { v_f_mps: 12.5, w_mps: 7.5, k_j_veh_per_m_lane: 1 / 7.5, source: "test" };

test("toTicks keeps exact quotients exact", () => {
  assert.equal(toTicks(0.61, 0.01), 61);
  assert.equal(toTicks(1.67, 0.01), 167);
  assert.equal(toTicks(1.5, 0.1), 15);
  assert.equal(toTicks(1.9, 0.1), 19);
  assert.equal(toTicks(125 / 7.5, 0.01), 1667);
  assert.equal(toTicks(110.6 / 12.5, 0.01), 885);
  assert.throws(() => toTicks(0, 0.01), /tick/);
  assert.throws(() => toTicks(1, Number.NaN), /tick/);
});

test("sectionFd classifies the FD shape", () => {
  const apex = sectionFd({ ...LIFT_FD, capacity_veh_per_s_lane: 0.625 }); // = LIFT Q_STRAIGHT, config.py:8
  assert.equal(apex.shape, "triangular");
  assert.ok(Object.isFrozen(apex));
  assert.equal(sectionFd({ ...LIFT_FD, capacity_veh_per_s_lane: 1 / 1.67 }).shape, "trapezoid"); // case 1 τ
  const case2 = sectionFd({ ...LIFT_FD, v_f_mps: 33.33, capacity_veh_per_s_lane: 1 / 1.22 }); // case 2 τ, over apex
  assert.equal(case2.shape, "over-apex");
  assert.throws(() => sectionFd({ ...LIFT_FD, capacity_veh_per_s_lane: 0 }), /fd/);
  assert.throws(() => sectionFd({ ...LIFT_FD, capacity_veh_per_s_lane: 0.5, source: "" }), /fd/);
  assert.equal(fdSha256(apex), fdSha256({ ...LIFT_FD, capacity_veh_per_s_lane: 0.625 }));
  assert.equal(fdSha256(apex), fdSha256(JSON.parse(JSON.stringify(apex))));
  assert.notEqual(fdSha256(apex), fdSha256(case2));
  assert.match(fdSha256(apex), /^[0-9a-f]{64}$/);
});

test("ltmTicks reproduces LIFT's storage rule", () => {
  const fd = sectionFd({ ...LIFT_FD, capacity_veh_per_s_lane: 0.625 });
  // LIFT link.py:57: floor((length − INTERSECTION_WIDTH 12) · lanes / LENGTH) = floor(113 / 7.5) = 15.
  assert.deepEqual(ltmTicks(fd, { length_m: 125, storage_length_m: 113, lanes: 1, dt_s: 0.01 }),
    { storage: 15, travel_ticks: 1000, headway_ticks: 160, hole_ticks: 1667 });
  assert.equal(ltmTicks(fd, { length_m: 125, lanes: 2, dt_s: 0.01 }).storage, 33);
});

function chainCase() {
  const fd = { ...LIFT_FD, capacity_veh_per_s_lane: 0.625 };
  return {
    schema: MESO_CASE_SCHEMA, id: "chain", source: { kind: "synthetic" },
    dt_s: 0.01, duration_s: 600, vehicle_length_m: 7.5,
    sections: [
      { id: "a", length_m: 100, lanes: 1, external: false, successors: ["b"], fd },
      { id: "b", length_m: 100, lanes: 1, external: false, successors: [], fd },
    ],
    routes: [{ id: "r", sections: ["a", "b"] }],
    signals: [{ section_id: "a", cycle_s: 60, green_s: 25, start_in_cycle_s: 55 }],
    demand: { kind: "trips", trips: [{ id: "t0", route_id: "r", request_s: 0 }] },
    measurement: { bin_s: 60, aggregate_s: 300 },
  };
}

test("validateMesoCase rejects bad references", () => {
  const good = chainCase();
  const valid = validateMesoCase(good);
  assert.deepEqual(valid, good);
  assert.notEqual(valid, good);
  const unknownRoute = chainCase();
  unknownRoute.routes[0].sections = ["a", "z"];
  assert.throws(() => validateMesoCase(unknownRoute), /meso case/);
  const backwards = chainCase();
  backwards.sections.reverse();
  assert.throws(() => validateMesoCase(backwards), /meso case/);
  const badSignal = chainCase();
  badSignal.signals[0].section_id = "z";
  assert.throws(() => validateMesoCase(badSignal), /meso case/);
  const badFd = chainCase();
  badFd.sections[1].fd = { ...badFd.sections[1].fd, w_mps: -1 };
  assert.throws(() => validateMesoCase(badFd), /meso case.*fd/);
  const generated = chainCase();
  generated.demand = { kind: "lift-generated", time_interval_s: 900, per_route: { r: [10, 5] } };
  assert.equal(validateMesoCase(generated).demand.kind, "lift-generated");
  generated.demand.per_route = { q: [10] };
  assert.throws(() => validateMesoCase(generated), /meso case/);
  const halfOpen = chainCase();
  halfOpen.source.green_origin = "half-open";
  assert.equal(validateMesoCase(halfOpen).source.green_origin, "half-open");
  halfOpen.source.green_origin = "sumo";
  assert.throws(() => validateMesoCase(halfOpen), /meso case.*green_origin/);
});

test("signalHeld follows LIFT's inclusive green test", () => {
  const signal = { section_id: "a", cycle_s: 60, green_s: 25, start_in_cycle_s: 55 };
  assert.equal(signalHeld(signal, 0, 0.01), true);
  assert.equal(signalHeld(signal, 500, 0.01), false);
  assert.equal(signalHeld(signal, 3000, 0.01), false);
  assert.equal(signalHeld(signal, 3001, 0.01), true);
  const halfOpen = { ...signal, green_s: 25 - 0.01 }; // R18: SUMO green of 25 s
  assert.equal(signalHeld(halfOpen, 3000, 0.01), true);
  assert.equal(signalHeld(halfOpen, 2999, 0.01), false);
  const meso = validateMesoCase(chainCase());
  assert.deepEqual(heldExits(meso, 0), ["a"]);
  assert.deepEqual(heldExits(meso, 500), []);
});
