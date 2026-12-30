import assert from "node:assert/strict";
import { test } from "node:test";

import { PLACES } from "../places.js";
import { footprintBox, FOOTPRINT_MIN_ZOOM, normalizePath, runBadges } from "./map-layers.js";

test("layers: the footprint is the simulable box, centre plus or minus the half width, only for places that have a snapshot", () => {
  const a05 = PLACES.find(place => place.id === "place-a05");
  const box = footprintBox(a05);
  assert.ok(Math.abs((box.maxlat + box.minlat) / 2 - a05.lat) < 1e-9 && Math.abs((box.maxlon + box.minlon) / 2 - a05.lon) < 1e-9);
  const metresNorth = (box.maxlat - box.minlat) * 111_320 / 2;
  assert.ok(Math.abs(metresNorth - a05.halfSizeM) < 1, `${metresNorth} m`);
  const metresEast = (box.maxlon - box.minlon) * 111_320 * Math.cos(a05.lat * Math.PI / 180) / 2;
  assert.ok(Math.abs(metresEast - a05.halfSizeM) < 1, `${metresEast} m`);
  assert.equal(footprintBox(PLACES.find(place => place.id === "place-taichung-route300")), null, "pin-only places have no simulable box");
  assert.equal(footprintBox({ snapshots: [{}], lat: 1, lon: 1, halfSizeM: null }), null);
  const bounds = { minlat: 1, minlon: 2, maxlat: 3, maxlon: 4 };
  assert.deepEqual(footprintBox({ snapshots: [{}], lat: 2, lon: 3, halfSizeM: null, bounds }), bounds, "a place of a stated rectangle");
  assert.equal(FOOTPRINT_MIN_ZOOM, 15);
});

test("layers: a saved run badges the place whose snapshot path its osm path matches; others are left out", () => {
  const places = PLACES;
  const runs = [{ name: "a.jsonl", osm: "research/fixtures/place-a05/osm.json" }, { name: "b.jsonl", osm: "./research/fixtures/place-a05-walk/osm.json" },
    { name: "c.jsonl", osm: "research/fixtures/place-chicago-pilsen/osm.json" }, { name: "d.jsonl", osm: "studio/runs/osm/downloaded.json" },
    { name: "e.jsonl" }, { name: "f.jsonl", osm: null }];
  const badges = runBadges(places, runs);
  assert.deepEqual([...badges].sort(), [["place-a05", { count: 2, names: ["a.jsonl", "b.jsonl"] }], ["place-chicago-pilsen", { count: 1, names: ["c.jsonl"] }]]);
  assert.equal(runBadges(places, []).size, 0);
  assert.equal(runBadges(places, undefined).size, 0);
  assert.equal(normalizePath("./a\\b/c.json"), "a/b/c.json");
});
