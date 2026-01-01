import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { VEHICLES, minTurnRadiusM, outerSweepRadiusM } from "./vehicles.mjs";

const header = readFileSync(new URL("../../native/core/world/profile.h", import.meta.url), "utf8");

test("vehicle table matches native/core/world/profile.h", () => {
  const donors = Object.fromEntries([...header.matchAll(/constexpr RearAxleDonor (\w+)\{([^}]*)\}/g)].map(([, name, body]) => [name, body.split(",").map(s => s.trim())]));
  const rows = [...header.matchAll(/\{"(\w+)", ([\d.]+), ([\d.]+), (?:true|false), [\d.]+, [\d.]+, [\d.]+, [\d.]+, (?:true|false), (\w+(?:::\w+)?)\}/g)];
  assert.equal(rows.length, 6);
  for (const [, type, length, width, donor] of rows) {
    assert.equal(VEHICLES[type].length_m, Number(length), `${type} length`);
    assert.equal(VEHICLES[type].width_m, Number(width), `${type} width`);
    if (donor === "std::nullopt") continue;
    const [, wheelbase, , , steer] = donors[donor]; // length, wheelbase, overhang_front, overhang_rear, max_steer, rate
    assert.equal(VEHICLES[type].wheelbase_m, Number(wheelbase), `${type} wheelbase`);
    assert.equal(VEHICLES[type].max_steer_rad, Number(donors[donor][4]), `${type} steer ${steer}`);
  }
});

test("turning radius and corner sweep", () => {
  assert.ok(Math.abs(minTurnRadiusM("car") - 2.7 / Math.tan(0.6)) < 1e-12);
  assert.equal(minTurnRadiusM("bicycle"), null);
  assert.ok(minTurnRadiusM("bus") > minTurnRadiusM("car"));
  assert.ok(outerSweepRadiusM("car", 10) > 10);
});
