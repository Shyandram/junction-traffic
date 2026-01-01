import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { test } from "node:test";

import { PLACES } from "./js/places.js";

const root = new URL("../", import.meta.url);

// Reads only the two descriptive files next to a fixture (README.md or sources.json), never its data files.
async function statedSite(place) {
  const { source } = place.coordinate;
  assert.match(source, /\/(README\.md|sources\.json)$/u, `${place.id}: the coordinate source is a README or sources.json`);
  const text = await readFile(new URL(source, root), "utf8");
  if (source.endsWith("README.md")) {
    const [, lat, lon] = /(-?\d{1,3}\.\d{3,}),\s?(-?\d{1,3}\.\d{3,})/u.exec(text) ?? [];
    return { lat: Number(lat), lon: Number(lon), text };
  }
  const sources = JSON.parse(text);
  const { lat, lon } = sources.selection ?? {};
  const [west, south, east, north] = /bbox=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/u.exec(sources.osm?.url ?? "")?.slice(1).map(Number) ?? [];
  return { lat, lon, bbox: { west, south, east, north }, license: sources.osm?.license, text };
}

test("places: every place has an id, name, coordinate, licence and attribution", () => {
  assert.equal(new Set(PLACES.map(place => place.id)).size, PLACES.length, "ids are unique");
  assert.equal(PLACES.length, 8, "nine fixtures, the two A05 snapshots share one pin");
  for (const place of PLACES) {
    assert.ok(place.id && place.name && place.summary, place.id);
    assert.ok(Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180, place.id);
    assert.match(place.license, /^ODbL/u, place.id);
    assert.match(place.attribution, /OpenStreetMap/u, place.id);
    assert.ok(Array.isArray(place.snapshots), place.id);
  }
});

test("places: the stated site is a README or sources.json that exists, and the coordinates agree to 1e-4", async () => {
  for (const place of PLACES) {
    const site = await statedSite(place);
    if (place.coordinate.approx) {
      // No coordinate is stated: the pin is the centre of the snapshot's bbox, so only check it lies inside it.
      assert.ok(site.bbox && Number.isFinite(site.bbox.west), `${place.id}: sources.json carries the bbox`);
      assert.ok(place.lon > site.bbox.west && place.lon < site.bbox.east && place.lat > site.bbox.south && place.lat < site.bbox.north, place.id);
      continue;
    }
    assert.ok(Math.abs(site.lat - place.lat) < 1e-4, `${place.id} lat ${site.lat} vs ${place.lat}`);
    assert.ok(Math.abs(site.lon - place.lon) < 1e-4, `${place.id} lon ${site.lon} vs ${place.lon}`);
  }
});

test("places: only the Taichung places are approximate or readme-less, and they have no snapshot to import", () => {
  const sourcesOnly = PLACES.filter(place => place.coordinate.source.endsWith("sources.json"));
  assert.deepEqual(sourcesOnly.map(place => place.id).sort(), ["place-taichung-route300", "place-taichung-yingcai"]);
  assert.deepEqual(PLACES.filter(place => place.coordinate.approx).map(place => place.id), ["place-taichung-yingcai"]);
  for (const place of sourcesOnly) assert.deepEqual(place.snapshots, [], `${place.id} has only subsets, so pin only`);
});

test("places: every snapshot file exists (existence only, contents are not read)", async () => {
  for (const place of PLACES) {
    for (const snapshot of place.snapshots) {
      assert.match(snapshot.path, /^research\/fixtures\/[^/]+\/osm\.json$/u);
      await access(new URL(snapshot.path, root));
    }
  }
  const a05 = PLACES.find(place => place.id === "place-a05");
  assert.deepEqual(a05.snapshots.map(snapshot => snapshot.path), ["research/fixtures/place-a05/osm.json", "research/fixtures/place-a05-walk/osm.json"]);
});

test("places: half widths fit the site-import range", () => {
  for (const place of PLACES.filter(place => place.snapshots.length)) assert.ok(place.halfSizeM >= 50 && place.halfSizeM <= 1500, place.id);
});
