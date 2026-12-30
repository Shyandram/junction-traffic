import assert from "node:assert/strict";
import test from "node:test";

import { LAMP_PRACTICE, assumedLamps, lampColour } from "./assumed-lamps.js";

// A straight street 200 m east, `width` wide, as the drawn carriageway gives it; buildings along both sides unless open country.
function street({ tags = { highway: "residential" }, width = 7, built = true, ...rest } = {}) {
  const xs = Array.from({ length: 101 }, (_, i) => i * 2);
  const roads = [{ id: 1, highway: tags.highway, left: xs.map(x => [x, width / 2]), right: xs.map(x => [x, -width / 2]), centre: xs.map(x => [x, 0]) }];
  const buildings = built ? [-1, 1].map(side => ({ footprint: [[-10, side * 14], [210, side * 14], [210, side * 24], [-10, side * 24]] })) : [];
  const contains = ([x, y], margin = 0) => x >= -margin && x <= 200 + margin && Math.abs(y) <= width / 2 + margin;
  return { roads, contains, streets: [{ id: 1, tags }], buildings, country: "TW", ...rest };
}
const gaps = lamps => lamps.map(l => l.position[0]).sort((a, b) => a - b).slice(1).map((x, i, all) => x - (i ? all[i - 1] : Math.min(...lamps.map(l => l.position[0]))));

test("an urban street with no mapped lamps is lit behind its kerb, marked assumed, at the practice's spacing", () => {
  for (const country of ["TW", "GB", "US"]) {
    const lamps = assumedLamps({ ...street(), country });
    const spec = LAMP_PRACTICE[country].minor;
    assert.ok(lamps.length >= Math.floor(200 / spec.spacing_m), `${country} ${lamps.length}`);
    for (const lamp of lamps) {
      assert.equal(lamp.assumed, true);
      assert.ok(Math.abs(Math.abs(lamp.position[1]) - (3.5 + LAMP_PRACTICE[country].setback_m)) < 1e-6, `${lamp.position}`);
      assert.ok(Math.abs(lamp.yaw + Math.sign(lamp.position[1]) * Math.PI / 2) < 1e-6, "the arm reaches over the road");
      assert.equal(lamp.mounting_m, spec.height_m);
    }
    assert.ok(gaps(lamps).every(gap => Math.abs(gap - spec.spacing_m) < 7), `${country} ${gaps(lamps)}`);
  }
});

test("lit=no, unlit country roads, service ways and roads with mapped lamps get none", () => {
  assert.equal(assumedLamps(street({ tags: { highway: "residential", lit: "no" } })).length, 0);
  assert.equal(assumedLamps(street({ built: false, tags: { highway: "tertiary" } })).length, 0);
  // Small towns are often mapped without their buildings: a residential street, or one in a built-up landuse, is urban.
  assert.ok(assumedLamps(street({ built: false })).length > 3);
  assert.ok(assumedLamps(street({ built: false, tags: { highway: "tertiary" },
    areas: [{ kind: "residential", polygon: [[-20, -50], [220, -50], [220, 50], [-20, 50]] }] })).length > 3);
  assert.ok(assumedLamps(street({ built: false, tags: { highway: "secondary", lit: "yes" } })).length > 3);
  assert.equal(assumedLamps(street({ tags: { highway: "service" } })).length, 0);
  assert.ok(assumedLamps(street({ tags: { highway: "service", lit: "yes" } })).length > 3, "a road the map says is lit");
  const mapped = Array.from({ length: 9 }, (_, i) => ({ position: [i * 25, 4] }));
  assert.equal(assumedLamps(street({ mapped })).length, 0);
});

test("a one-way road is lit from the kerb of the driving side, a wide street from both", () => {
  const oneway = country => new Set(assumedLamps({ ...street({ tags: { highway: "residential", oneway: "yes" } }), country }).map(l => Math.sign(l.position[1])));
  assert.deepEqual([...oneway("TW")], [-1]);
  assert.deepEqual([...oneway("GB")], [1]);
  assert.equal(new Set(assumedLamps(street({ width: 18, tags: { highway: "primary" } })).map(l => Math.sign(l.position[1]))).size, 2);
});

test("posts stand clear of crossings, signals, trees and doors", () => {
  const free = assumedLamps(street()), at = free[1].position;
  for (const key of ["crossings", "posts", "trees", "doors"]) {
    const thing = { crossings: [{ line: [[at[0], -6], [at[0], 6]] }], posts: [[at[0], at[1]]], trees: [{ position: at }], doors: [at] }[key];
    const lamps = assumedLamps(street({ [key]: thing }));
    assert.ok(lamps.every(l => Math.hypot(l.position[0] - at[0], l.position[1] - at[1]) > 1.4), key);
    assert.ok(lamps.length >= free.length - 1, key);
  }
});

test("lamp colour follows the country's source colour", () => {
  assert.ok(lampColour("GB")[2] < lampColour("TW")[2]);
  assert.deepEqual(lampColour("US"), lampColour("TW"));
});

// Hsinchu's street-lamp register (data.gov.tw 164304/164306, read 2026-12-24) has lamps on the lanes OpenStreetMap tags service=alley.
test("a Taiwanese lane (service=alley) is lit; a parking aisle or driveway, and a lane abroad, are not", () => {
  const alley = { highway: "service", service: "alley" };
  const lamps = assumedLamps(street({ tags: alley, width: 4 }));
  assert.equal(lamps.length, 6, "a lamp every 35 m: the spacing that lights as much of a lane as the register does, sparser than the street rule");
  assert.ok(lamps.every(lamp => lamp.mounting_m === 7));
  assert.equal(assumedLamps(street({ tags: { ...alley, lit: "no" }, width: 4 })).length, 0);
  for (const tags of [{ highway: "service", service: "parking_aisle" }, { highway: "service", service: "driveway" }])
    assert.equal(assumedLamps(street({ tags, width: 4 })).length, 0);
  for (const country of ["GB", "US"]) assert.equal(assumedLamps({ ...street({ tags: alley, width: 4 }), country }).length, 0);
});

test("between walls close to the lane's edge the lamp stands against the wall, not in it", () => {
  const buildings = [-1, 1].map(side => ({ footprint: [[-10, side * 2.4], [210, side * 2.4], [210, side * 9], [-10, side * 9]] }));
  const lamps = assumedLamps(street({ tags: { highway: "service", service: "alley" }, width: 4, buildings }));
  assert.ok(lamps.length >= 3);
  for (const lamp of lamps) assert.ok(Math.abs(lamp.position[1]) >= 2 && Math.abs(lamp.position[1]) <= 2.3, `${lamp.position}`);
});

test("lanes are lit after the streets: a lane never takes a street's lamp away", () => {
  const main = street({ tags: { highway: "tertiary" } });
  const xs = Array.from({ length: 31 }, (_, i) => i * 2);
  const side = { id: 0, highway: "service", left: xs.map(y => [98, y]), right: xs.map(y => [102, y]), centre: xs.map(y => [100, y]) };
  const both = { ...main, roads: [side, ...main.roads], streets: [{ id: 0, tags: { highway: "service", service: "alley" } }, ...main.streets],
    contains: ([x, y], margin = 0) => main.contains([x, y], margin) || Math.abs(x - 100) <= 2 + margin && y >= -margin && y <= 60 + margin };
  const places = lamps => lamps.filter(lamp => lamp.mounting_m !== 7).map(lamp => lamp.position.map(Math.round));
  assert.deepEqual(places(assumedLamps(both)), places(assumedLamps({ ...main, contains: both.contains })));
});

test("on a one-way street the lamps stand on the kerb traffic keeps to: left in Britain and Japan, right in Taiwan and America", () => {
  for (const [country, side] of [["GB", 1], ["JP", 1], ["TW", -1], ["US", -1]]) {
    const lamps = assumedLamps({ ...street({ tags: { highway: "residential", oneway: "yes" } }), country });
    assert.ok(lamps.length > 2 && lamps.every(lamp => Math.sign(lamp.position[1]) === side), country);
  }
});
