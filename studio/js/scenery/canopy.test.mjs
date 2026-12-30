import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hides, placeCanopy, readCanopy, sightlines } from "./canopy.js";
import { loadScenery } from "./osm-scenery.js";
import { placeStreet } from "../render/street-furniture.js";
import { PLACES } from "../places.js";

const tree = (position, extra = {}) => ({ position, height: 8, crown: 3, seed: 0.9, ...extra });

test("a derived tree on a blocked spot moves within its crown or is left out; one the map already has is not doubled", () => {
  const road = (_, [x, y]) => Math.abs(y) < 2 ? "carriageway" : null;
  const { placed, counts } = placeCanopy([tree([0, 1]), tree([20, 0], { crown: 1 }), tree([40, 9]), tree([60, 9])], { mapped: [[61, 9]], blocked: road });
  assert.equal(placed.length, 2);
  assert(Math.abs(placed[0].position[1]) >= 2 && Math.hypot(placed[0].position[0], placed[0].position[1] - 1) <= 3);
  assert.deepEqual(counts, { found: 4, mapped: 1, moved: 1, movedFor: { carriageway: 1 }, dropped: { carriageway: 1 } });
});

test("a crown does not stand between drivers and a signal head", () => {
  const lines = sightlines([{ position: [0, 0, 5], yaw: 0 }], [{ centerline_m: [[-60, -3, 0], [-5, -3, 0]] }, { centerline_m: [[-5, 3, 0], [-60, 3, 0]] }]);
  assert(lines.length > 0 && lines.every(([[x, y]]) => x <= -8 && y === -3), "only the lane coming towards its face");
  const crown = { x: -10, y: -1.5, r: 2, foot: 2, top: 8 };
  assert(hides(lines, crown));
  assert(!hides(lines, { ...crown, y: 6 }));
  assert(!hides(lines, { ...crown, foot: 6 }), "drivers see under it");
  assert(!hides(lines, { ...crown, x: 10 }), "behind the head");
});

test("placeStreet draws the height map's trees as tall and wide as measured, off lanes, roads and houses", () => {
  const scenery = { trees: [{ position: [50, 20], height: 9, seed: 0.9 }], buildings: [{ footprint: [[10, 10], [30, 10], [30, 30], [10, 30]] }],
    roads: [{ line: [[-99, 0], [99, 0]], half: 4 }], street: { things: [], canopies: [], undrawn: {} },
    canopy: { trees: [tree([0, 12]), tree([20, 20]), tree([50, 21]), tree([0, 3.5])] } };
  const { placed, canopy } = placeStreet(scenery, null, 1);
  const derived = placed.tree.filter(t => t.derived);
  assert.equal(derived.length, 2);
  assert(Math.abs(derived[0].sz * 4.827 - 8) < 0.02, "height");
  assert(Math.abs(derived[0].sx * 3.9 - 3) < 0.02 || Math.abs(derived[0].sx - 0.6 * derived[0].sz) < 1e-9, "crown, within the shape's limits");
  assert(derived.every(t => Math.abs(t.y) > 4 && t.z === 1));
  assert.deepEqual(canopy, { found: 4, mapped: 1, moved: 1, movedFor: { carriageway: 1 }, dropped: { building: 1 } });
});

test("a derived tree beside a house stands far enough off that its crown is not through the wall", () => {
  const scenery = { trees: [], buildings: [{ footprint: [[0, 0], [10, 0], [10, 10], [0, 10]] }], street: { things: [], canopies: [], undrawn: {} }, canopy: { trees: [tree([-0.5, 5], { crown: 4 })] } };
  const { placed, canopy } = placeStreet(scenery, null, 0), [put] = placed.tree;
  assert.equal(canopy.movedFor.wall, 1);
  assert(-put.x >= 0.6 * 3.9 * put.sx - 1e-9, `${put.x}`);
});

test("a derived tree that would hide a signal head is moved from there; a mapped one stays", () => {
  const scenery = { trees: [{ position: [-10, -5.5], height: 9, seed: 0.9 }], street: { things: [], canopies: [], undrawn: {} }, canopy: { trees: [tree([-10, -4])] } };
  const sight = sightlines([{ position: [0, -3, 5], yaw: 0 }], [{ centerline_m: [[-60, -3, 0], [-5, -3, 0]] }]);
  const free = placeStreet({ ...scenery, trees: [] }, null, 0), watched = placeStreet({ ...scenery, trees: [] }, null, 0, { sight });
  assert.deepEqual([free.canopy.moved, free.canopy.movedFor], [0, {}]);
  assert.equal((watched.canopy.movedFor["hides a signal head"] ?? 0) + (watched.canopy.dropped["hides a signal head"] ?? 0), 1);
});

test("each place's height map trees match their record, and stay apart from the mapped trees that shape the road", async t => {
  const root = new URL("../../../", import.meta.url), read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
  const places = PLACES.filter(place => place.canopy);
  assert.equal(places.length, 11);
  // The public copy carries only some places' data.
  for (const place of places.filter(place => existsSync(new URL(place.canopy, root)))) {
    const record = read(place.canopy.replace("trees.json", "trees.record.json"));
    assert.equal(createHash("sha256").update(readFileSync(new URL(place.canopy, root))).digest("hex"), record.file.sha256, place.id);
    assert.equal(read(place.canopy).trees.length, record.file.trees, place.id);
    assert.match(record.source.license, /^CC BY 4\.0/);
  }
  const bloomsbury = places.find(place => place.id === "place-london-bloomsbury");
  t.mock.method(globalThis, "fetch", async url => ({ ok: true, json: async () => read(decodeURIComponent(String(url).split("/osm-file/")[1])) }));
  const scene = { map: { lanes: [], coordinate_frame: { origin: { lat: bloomsbury.lat, lon: bloomsbury.lon } } } };
  const scenery = await loadScenery(`/studio-api/osm-file/${encodeURIComponent(bloomsbury.snapshots[0].path)}`, scene);
  assert.equal(scenery.canopy.trees.length, read(bloomsbury.canopy).trees.length);
  assert.equal(scenery.road_data.obstacles.length - scenery.street.things.filter(thing => thing.kind !== "gate").length - scenery.lamps.length, scenery.trees.length);
});

test("readCanopy projects each tree and seeds it from its own position", () => {
  const read = readCanopy({ credit: "c", trees: [[1, 2, 8, 3], [1, 3, 8, 3]] }, (lat, lon) => [lon, lat]);
  assert.deepEqual(read.trees[0].position, [2, 1]);
  assert.notEqual(read.trees[0].seed, read.trees[1].seed);
});
