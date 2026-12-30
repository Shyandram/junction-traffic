import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { replaceBuildings } from "./city-model.js";
import { cityModelFor } from "./surroundings.js";
import { needsPlaces } from "../../../research/private-places.mjs";
import { placeById } from "../places.js";

const project = (lat, lon) => [lon, lat]; // the test's degrees are metres
const box = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const mapped = (id, ring) => ({ id, footprint: ring, height: 10, min_height: 0, kind: "yes", levels: 3 });

test("the model's buildings stand in place of the map's, and the map keeps those the model does not have", () => {
  const scenery = { attribution: "map", buildings: [mapped("same", box(0, 0, 10)), mapped("shifted", box(24, 1, 10)), mapped("apart", box(60, 0, 10)), mapped("touching", box(29.5, 0, 10))] };
  replaceBuildings(scenery, { credit: "model", buildings: [{ id: "a", use: "402", height_m: 31.5, floors: 8, ring: box(0, 0, 10).reverse() },
    { id: "b", use: "412", height_m: 20, ring: box(20, 0, 10) }, { id: "far", use: "401", height_m: 5, ring: box(900, 0, 10) }] }, project, points => points[0][0] < 500);
  assert.deepEqual(scenery.buildings.map(b => b.id), ["apart", "touching", "a", "b"]);
  const [, , a, b] = scenery.buildings;
  assert.deepEqual([a.height, a.levels, a.levels_mapped, a.measured, a.kind, a.shop], [31.5, 8, true, true, "commercial", true]);
  assert.deepEqual([b.levels, b.levels_mapped, b.kind, b.shop], [6, undefined, "apartments", false], "storeys not given: from the height");
  assert.deepEqual(a.footprint, box(0, 0, 10), "counter-clockwise, as the map's are");
  assert.deepEqual([scenery.city_model.placed, scenery.city_model.replaced, scenery.city_model.kept], [2, 2, 2]);
  assert.match(scenery.city_model.words, /2 棟建物的輪廓、高度與樓層取自model.*平頂/);
  assert.match(scenery.attribution, /map；model/);
});

const id = "place-tokyo-ginza", root = new URL("../../../", import.meta.url), place = placeById(id);
const skip = needsPlaces(id) || !existsSync(new URL(place.cityModel, root));
test("Ginza has the city model; no other place does", { skip }, () => {
  assert.equal(cityModelFor(place).buildings, place.cityModel);
  assert.equal(cityModelFor({ lat: 25.0583, lon: 121.5332 }).buildings, null);
  const record = JSON.parse(readFileSync(new URL(place.cityModel.replace("buildings.json", "buildings.sources.json"), root)));
  for (const { path, sha256 } of record.files) assert.equal(createHash("sha256").update(readFileSync(new URL(path, new URL(place.cityModel, root)))).digest("hex"), sha256, path);
  assert.match(record.license, /CC BY 4\.0/);
});
