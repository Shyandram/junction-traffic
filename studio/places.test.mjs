import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { test } from "node:test";

import { PLACES, PLACE_DEMAND, demandDefault, demandNote } from "./js/places.js";
import { CASE_CENTRES } from "../research/site-demand-case.mjs";
import { removeContactTags } from "../research/site-overpass.mjs";
import { placeArea, selectSite, selectSiteBounds } from "../research/site-selection.mjs";
import { missingPlaces, needsPlaces } from "../research/private-places.mjs";
import { planSiteScenario } from "../research/site-scenario.mjs";

const root = new URL("../", import.meta.url);
const gone = missingPlaces(); // in the public copy, the places it does not carry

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
  assert.equal(PLACES.length, 14 - gone.length, "fifteen fixtures, the two A05 snapshots share one pin");
  for (const place of PLACES) {
    assert.ok(place.id && place.name && place.summary, place.id);
    assert.ok(Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180, place.id);
    assert.match(place.license, /^ODbL/u, place.id);
    assert.match(place.attribution, /OpenStreetMap/u, place.id);
    assert.ok(Array.isArray(place.snapshots), place.id);
  }
});

test("places: the stated site is a README or sources.json that exists, and the coordinates agree to 1e-4", async t => {
  for (const place of PLACES) {
    // The public copy carries the two pin-only places without their sources.json.
    if (gone.length && !existsSync(new URL(place.coordinate.source, root))) {
      t.diagnostic(`skipped ${place.id}: ${place.coordinate.source} is not in this copy`);
      continue;
    }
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
  for (const place of PLACES.filter(place => place.snapshots.length && !place.bounds)) assert.ok(place.halfSizeM >= 50 && place.halfSizeM <= 1500, place.id);
});

test("places: each importable place states its measured demand default, with date and commit", () => {
  assert.deepEqual(Object.keys(PLACE_DEMAND.level).filter(id => !gone.includes(id)).sort(), PLACES.filter(place => place.snapshots.length).map(place => place.id).sort());
  assert.ok(Object.values(PLACE_DEMAND.level).every(level => ["normal", "none", "quiet"].includes(level)));
  if (!PLACE_DEMAND.run) {
    assert.match(demandNote({ id: "place-tokyo-ginza" }), /推估/);
    assert.deepEqual(PLACE_DEMAND.night, {});
    return;
  }
  for (const run of [PLACE_DEMAND.run, ...Object.values(PLACE_DEMAND.runs)]) {
    assert.match(run.measured, /^\d{4}-\d{2}-\d{2}$/u);
    assert.match(run.commit, /^[0-9a-f]{8}$/u);
  }
  for (const [id, run] of Object.entries(PLACE_DEMAND.runs)) assert.match(demandNote({ id }), new RegExp(run.commit), `${id} names its own run`);
  assert.equal(demandDefault({ id: "picked-on-the-map" }), "none");
  assert.equal(demandNote(null), "");
  assert.ok(demandNote({ id: "place-oxford-the-plain" }));
});

test("places: A05 and Oxford open with the actual volume, Oak Park with night traffic; a note never says of a place that flows that it jams", { skip: !PLACE_DEMAND.run }, () => {
  for (const id of ["place-a05", "place-oxford-the-plain"]) assert.equal(demandDefault({ id }), "normal");
  assert.equal(demandDefault({ id: "place-oak-park" }), "quiet");
  assert.doesNotMatch(demandNote({ id: "place-oak-park" }), /11 時|分時段/u, "no timed rule: its fixed trips still run");
  assert.match(demandNote({ id: "place-taipei-songjiang" }), /推估.*分時段.*固定旅次.*11 時/u);
  for (const [id, level] of Object.entries(PLACE_DEMAND.level)) if (level === "normal") assert.doesNotMatch(demandNote({ id }), /塞|進不了場/u, id);
  assert.match(demandNote({ id: "place-london-hammersmith" }), /進不了場，所以預設不加車流/u);
});

test("places: a night level says what was measured at that level", { skip: !PLACE_DEMAND.run }, () => {
  for (const [id, level] of Object.entries(PLACE_DEMAND.level).filter(([, level]) => level === "quiet")) {
    const note = demandNote({ id });
    if (!PLACE_DEMAND.night[id]) { assert.match(note, /道路等級推估，尚未量測/u, id); continue; }
    assert.doesNotMatch(note, /尚未量測/u, `${id} ${level}`);
    assert.match(note, /20 時[^。]*。[^。]*擦撞[^。]*（\d{4}-\d{2}-\d{2} 量測，版本 [0-9a-f]{8}）/u, id);
  }
});

// What research/site-demand-measure.mjs runs every day, as places a user can open: the same area of the same snapshot.
const MEASURED = { "place-taipei-songjiang": { name: "taipei", side: "right", country: "TW" }, "place-cishan": { name: "cishan", side: "right", country: "TW" },
  "place-oak-park": { name: "oakpark", side: "right", country: "US" }, "place-st-albans": { name: "stalbans", side: "left", country: "GB" },
  "place-hsinchu-station": { side: "right", country: "TW" } };
const json = async path => JSON.parse(await readFile(new URL(path, root), "utf8"));

test("places: what is measured daily is listed, with the measured area, side and country", { skip: needsPlaces() }, async () => {
  for (const [id, { name, side, country }] of Object.entries(MEASURED)) {
    const place = PLACES.find(row => row.id === id);
    assert.ok(place, `${id} is listed`);
    assert.equal(place.drivingSide, side, id);
    assert.equal(place.country, country, id);
    const measured = name ? selectSite(CASE_CENTRES[name].join(","), 150).area :
      selectSiteBounds(await json("studio/fixtures/hsinchu-bounds.json")).area;
    assert.deepEqual(placeArea(place), measured, id);
  }
});

test("places: the snapshots of the measured places carry their source and no contact details", { skip: needsPlaces() }, async () => {
  for (const id of Object.keys(MEASURED)) {
    const bytes = await readFile(new URL(`research/fixtures/${id}/osm.json`, root));
    assert.equal(removeContactTags(JSON.parse(bytes).elements), 0, `${id}: contact tags`);
    const record = await json(`research/fixtures/${id}/sources.json`);
    assert.equal(record.subset.sha256, createHash("sha256").update(bytes).digest("hex"), id);
    assert.match(record.source.url, /^https:/u, id);
    assert.equal(record.source.license, "ODbL-1.0", id);
    assert.match(await readFile(new URL(`research/fixtures/${id}/README.md`, root), "utf8"), /ODbL[\s\S]*/u, id);
    assert.match(await readFile(new URL(`research/fixtures/${id}/README.md`, root), "utf8"), /2026-\d\d-\d\d/u, `${id}: the date`);
  }
});

// What a user gets on pressing 開啟 must be runnable.
test("places: each importable place can be planned at the level its form starts with", { skip: needsPlaces() }, async () => {
  for (const place of PLACES.filter(row => row.snapshots.length)) {
    const { id } = place;
    const plan = planSiteScenario(await readFile(new URL(place.snapshots[0].path, root)), placeArea(place),
      { drivingSide: place.drivingSide, trafficProfile: "mixed", demand: demandDefault(place) });
    assert.deepEqual(plan.diagnostics.filter(row => row.level === "blocking").map(row => row.code), [], id);
  }
});

// Taipei, Hsinchu and St Albans have rules that hold at certain hours: the scenes without a demand level had no clock and were refused.
test("places: a crash, a closure and the fixed trips can be planned where rules hold at certain hours", { skip: needsPlaces() }, async () => {
  for (const id of PLACE_DEMAND.timed) {
    const place = PLACES.find(row => row.id === id), bytes = await readFile(new URL(place.snapshots[0].path, root));
    for (const trafficProfile of ["mixed", "closure", "crash"]) {
      const plan = planSiteScenario(bytes, placeArea(place), { drivingSide: place.drivingSide, trafficProfile });
      assert.deepEqual(plan.diagnostics.filter(row => row.level === "blocking").map(row => row.code), [], `${id} ${trafficProfile}`);
      assert.ok(plan.diagnostics.some(row => row.code === "start_time_assumed"), `${id} ${trafficProfile}: said to be assumed`);
    }
    const named = planSiteScenario(bytes, placeArea(place), { drivingSide: place.drivingSide, trafficProfile: "crash",
      turnCalendar: { start_time: "2026-12-07T08:00:00Z", time_zone: "UTC" } });
    assert.equal(named.canExport, true, `${id}: with a time named`);
    assert.ok(!named.diagnostics.some(row => row.code === "start_time_assumed"), id);
  }
});

test("what does not work at a new place is said on its card", { skip: needsPlaces("place-taipei-songjiang", "place-hsinchu-station", "place-st-albans", "place-cishan") }, () => {
  const note = id => PLACES.find(place => place.id === id).notes ?? "";
  for (const id of ["place-taipei-songjiang", "place-hsinchu-station", "place-st-albans"]) {
    assert.match(note(id), /分時段.*假設時刻/, id);
  }
  assert.match(note("place-cishan"), /建築/);
});
