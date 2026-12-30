// Building footprints from a second source (footprints.js), by one rule for every place that has such a snapshot.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { needsPlaces } from "../../../research/private-places.mjs";
import { PLACES } from "../places.js";
import { fitFootprints, ownBuildings } from "./footprints.js";
import { buildScenery } from "./osm-scenery.js";
import { footprintsFor } from "./surroundings.js";

const origin = { lat: 24, lon: 121 };
const M = 1 / 110760, ME = 1 / (111320 * Math.cos(24 * Math.PI / 180));
const at = ([x, y]) => [121 + x * ME, 24 + y * M];
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
let next = 1;
const osmWay = (points, tags, closed = false) => {
  const nodes = points.map(p => ({ type: "node", id: next++, lon: at(p)[0], lat: at(p)[1] }));
  const ids = nodes.map(n => n.id);
  return [...nodes, { type: "way", id: next++, nodes: closed ? [...ids, ids[0]] : ids, tags }];
};
const snapshot = rows => ({ schema: "junction-footprints/1", credit: "© OpenStreetMap contributors, Overture Maps Foundation",
  buildings: rows.map((row, i) => ({ id: `f${i}`, source: "doi:10.5281/zenodo.8174931", ...row, ring: row.ring.map(at) })) });
const build = (elements, rows) => buildScenery({ elements }, origin, { country: "TW", footprints: snapshot(rows) });
const second = scenery => scenery.buildings.filter(b => b.footprint_source);
const inside = ([x, y], ring) => ring.reduce((odd, [ax, ay], i) => { const [bx, by] = ring.at(i - 1); return (ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) ? !odd : odd; }, false);
const xs = b => b.footprint.map(p => p[0]), ys = b => b.footprint.map(p => p[1]);
const road = () => osmWay([[-100, 0], [100, 0]], { highway: "residential", width: "8" });

test("a house only the second source has is added, and the credit names it", () => {
  const scenery = build(road(), [{ ring: box(0, 10, 10, 20), floors: 4 }]);
  assert.equal(second(scenery).length, 1);
  assert.equal(second(scenery)[0].levels, 4);
  assert.equal(second(scenery)[0].levels_mapped, true);
  assert.match(scenery.attribution, /Overture Maps Foundation/);
});

test("without such a snapshot nothing changes", () => {
  const elements = [...road(), ...osmWay(box(0, 10, 10, 20), { building: "yes" }, true)];
  const scenery = buildScenery({ elements }, origin, { country: "TW" });
  assert.equal(scenery.buildings.length, 1);
  assert.equal(scenery.attribution, "© OpenStreetMap contributors");
  assert.equal(scenery.footprints, undefined);
});

test("ours wins where both have the house", () => {
  const scenery = build([...road(), ...osmWay(box(0, 10, 10, 20), { building: "yes" }, true)],
    [{ ring: box(1, 11, 11, 21) }, { ring: box(30, 10, 40, 20) }]);
  assert.equal(scenery.buildings.length, 2);
  assert.equal(scenery.footprints.already, 1);
  assert.equal(second(scenery).length, 1);
});

test("a footprint over the carriageway's edge is cut back behind the kerb", () => {
  const scenery = build(road(), [{ ring: box(0, 3, 10, 15) }]);   // the road's edge is at y = 4
  assert.equal(second(scenery).length, 1);
  assert.ok(Math.min(...ys(second(scenery)[0])) >= 4.29, `${Math.min(...ys(second(scenery)[0]))}`);
  assert.equal(scenery.footprints.cut, 1);
});

test("a footprint that stands in the carriageway is left out, and counted", () => {
  const scenery = build(road(), [{ ring: box(0, -10, 10, 10) }]);
  assert.equal(second(scenery).length, 0);
  assert.equal(scenery.footprints.left_out.road, 1);
});

test("no house on a crossing, on the railway or in water", () => {
  const scenery = build([
    ...osmWay([[0, 30], [20, 30]], { highway: "footway", footway: "crossing" }),
    ...osmWay([[-100, 60], [100, 60]], { railway: "rail" }),
    ...osmWay(box(0, 80, 20, 100), { natural: "water" }, true),
  ], [{ ring: box(5, 27, 12, 33) }, { ring: box(30, 56, 40, 64) }, { ring: box(5, 85, 12, 92) }]);
  assert.equal(second(scenery).length, 0);
  assert.deepEqual(scenery.footprints.left_out, { road: 0, crossing: 1, railway: 1, water: 1, small: 0 });
});

test("where no storeys are given they are inferred from the neighbours and the size, and marked so", () => {
  const scenery = build(road(), [
    { ring: box(0, 10, 8, 22), floors: 5 }, { ring: box(10, 10, 18, 22), floors: 5 }, { ring: box(20, 10, 28, 22) },
    { ring: box(300, 10, 304, 14) }, { ring: box(400, 10, 410, 22) },
  ]);
  const [, , between, shed, alone] = second(scenery);
  assert.equal(between.levels, 5);
  assert.equal(shed.levels, 1);
  assert.equal(alone.levels, 3);
  assert.ok([between, shed, alone].every(b => b.levels_inferred && !b.levels_mapped && !b.measured));
});

test("the places with a snapshot: the file is the one its sources file names, and the loader finds it", { skip: needsPlaces("place-cishan", "place-hsinchu-station") }, () => {
  const places = PLACES.filter(place => place.footprints);
  if (!places.length) {
    assert.ok(PLACES.every(place => !place.attribution.includes("Overture")));
    return;
  }
  assert.deepEqual(places.map(place => place.id).sort(), ["place-cishan", "place-hsinchu-station"]);
  for (const place of places) {
    const bytes = readFileSync(new URL(`../../../${place.footprints}`, import.meta.url));
    const sources = JSON.parse(readFileSync(new URL(`../../../${place.footprints.replace(/json$/, "sources.json")}`, import.meta.url)));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sources.sha256);
    assert.equal(sources.license, "ODbL-1.0");
    assert.equal(sources.credit, JSON.parse(bytes).credit);
    assert.match(place.attribution, /Overture Maps Foundation/);
    assert.equal(footprintsFor({ lat: place.lat, lon: place.lon }), place.footprints);
  }
  assert.equal(footprintsFor({ lat: 0, lon: 0 }), null);
});

test("against the carriageway as drawn, which may be wider than the mapped road, a house is drawn back or left out", () => {
  const scenery = build(road(), [{ ring: box(0, 5, 10, 17) }, { ring: box(20, 5, 30, 8) }]);
  const onDrawn = ([, y]) => y < 6.5;
  fitFootprints(scenery, onDrawn);
  assert.equal(second(scenery).length, 1);
  const twice = build(road(), [{ ring: box(0, 3, 10, 17) }]);   // over the mapped road and over the drawn one
  fitFootprints(twice, onDrawn);
  assert.equal(twice.footprints.cut, 1, "one house, counted once");
  assert.ok(Math.min(...ys(second(scenery)[0])) >= 6.5, `${Math.min(...ys(second(scenery)[0]))}`);
  assert.deepEqual([scenery.footprints.added, scenery.footprints.cut, scenery.footprints.left_out.road], [1, 1, 1]);
  fitFootprints(scenery, onDrawn);
  assert.deepEqual([scenery.footprints.added, scenery.footprints.cut, scenery.footprints.left_out.road], [1, 1, 1], "a second build changes nothing");
});

test("the houses of the second snapshot move no road: the carriageway is measured from ours alone", () => {
  const elements = [...road(), ...osmWay(box(40, 10, 50, 20), { building: "yes" }, true)];
  const scenery = build(elements, [{ ring: box(0, 4.5, 10, 17) }]);
  assert.equal(scenery.buildings.length, 2);
  assert.equal(scenery.road_data.buildings.length, 1);
  assert.equal(ownBuildings(scenery.buildings).length, 1);
  assert.equal(ownBuildings(scenery.buildings), ownBuildings(scenery.buildings), "the same list each time, so that what was built stays");
});

test("no added house holds a signal post", () => {
  const scenery = build(road(), [{ ring: box(0, 6, 10, 18) }, { ring: box(20, 6, 30, 18) }]);
  fitFootprints(scenery, () => false, [[9.8, 6.1, 0], [25, 12, 0]]);
  const [kept] = second(scenery);
  assert.equal(second(scenery).length, 1, "a post in the middle leaves no house");
  assert.ok(Math.hypot(9.8 - Math.min(9.8, Math.max(...xs(kept))), 0) < 1 && !inside([9.8, 6.1], kept.footprint), "cut clear of the post");
});

test("a bent road's two ends are not joined into one more road", () => {
  const bend = osmWay([[0, 0], [100, 0], [100, 100]], { highway: "residential", width: "8" });
  assert.equal(second(build(bend, [{ ring: box(45, 45, 55, 55) }])).length, 1);
});
