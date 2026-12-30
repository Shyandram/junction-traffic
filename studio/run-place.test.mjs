import assert from "node:assert/strict";
import test from "node:test";

import { CORE_CATALOG, findEntry } from "./catalog.mjs";
import { PLACES } from "./js/places.js";
import { TRAFFIC_WORDS } from "./js/traffic-words.js";
import { placeRun } from "./run-place.mjs";

const oak = PLACES.find(place => place.id === "place-oak-park");
const record = (extra = {}) => ({ snapshot: { path: "studio/runs/osm/job-1/osm.json", original_path: oak.snapshots[0].path },
  input: { parsed: { origin: { lat: oak.lat, lon: oak.lon } } }, settings: { trips: 24 }, ...extra });

test("a replay made at a listed place carries the place's name and its traffic level", () => {
  assert.deepEqual(placeRun(record(), PLACES), { title: oak.name, detail: TRAFFIC_WORDS.trips });
  assert.deepEqual(placeRun(record({ settings: { demand: { level: "quiet", hour: 20 } } }), PLACES), { title: oak.name, detail: TRAFFIC_WORDS.quiet });
  // A snapshot that was not copied has no original_path (placeSpec takes the path then, too).
  assert.equal(placeRun(record({ snapshot: { path: oak.snapshots[0].path } }), PLACES)?.title, oak.name);
  // Another point cut from that snapshot is not the place.
  assert.equal(placeRun(record({ input: { parsed: { origin: { lat: oak.lat + 0.01, lon: oak.lon } } } }), PLACES), null);
  assert.equal(placeRun(record({ snapshot: { path: "x", original_path: "somewhere/osm.json" } }), PLACES), null);
});

test("a place listed as a rectangle (Hsinchu) is known by its bounds", () => {
  const hsinchu = PLACES.find(place => place.id === "place-hsinchu-station");
  const boxed = bounds => ({ snapshot: { path: "x", original_path: hsinchu.snapshots[0].path }, input: { parsed: {} }, settings: { bounds } });
  assert.equal(placeRun(boxed({ ...hsinchu.bounds }), PLACES)?.title, hsinchu.name);
  assert.equal(placeRun(boxed({ ...hsinchu.bounds, maxlat: hsinchu.bounds.maxlat + 0.001 }), PLACES), null);
});

test("the site form calls the traffic levels what the drive does", () => {
  const labels = findEntry("package-site").options.find(option => option.key === "demand").labels;
  assert.deepEqual(labels, { none: TRAFFIC_WORDS.trips, quiet: TRAFFIC_WORDS.quiet, normal: TRAFFIC_WORDS.normal, peak: TRAFFIC_WORDS.peak });
  assert.ok(CORE_CATALOG.length);
});

test("a drive saved by hand is called by the place its map is of, or by the run it was driven from", async () => {
  const { driveTitle } = await import("./run-place.mjs");
  const oak = PLACES.find(place => place.id === "place-oak-park");
  const name = "20261225-101440-manual-drive-b49b.jsonl";
  assert.deepEqual(driveTitle(name, { osm: oak.snapshots[0].path }, PLACES), { title: oak.name, detail: "駕駛", created: "2026-12-25T10:14:40Z" });
  assert.equal(driveTitle(name, { osm: "studio/runs/osm/job-1/osm.json" }, PLACES, "高雄旗山市區").title, "高雄旗山市區");
  assert.equal(driveTitle(name, { osm: null }, PLACES).title, "手動駕駛");
});
