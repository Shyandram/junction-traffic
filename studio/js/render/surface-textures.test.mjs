import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";
import { AREA_SURFACE, LAYER, SURFACE, SurfaceTextures, kerbParam, noisePixels, pavingParam, surfaceRegion } from "./surface-textures.js";
import { createEnvironment, updateEnvironment } from "./environment.js";
import { MATERIAL } from "./geometry.js";
import { buildScenery } from "./scenery.js";
import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { WALL_FACADES, WALL_MATERIALS } from "./wall-looks.js";

// The codes must stay inside their own material and clear of each other (the shader splits them at 0.05, 0.15, 0.25, 0.45).
test("surface codes stay inside one material and apart", () => {
  for (const angle of [-3, -0.1, 0, 0.7, 1.5707, 3.1]) {
    assert(pavingParam(angle) >= 0.05 && pavingParam(angle) <= 0.95);
    assert(kerbParam(angle) >= 0.05 && kerbParam(angle) <= 0.95);
  }
  assert(SURFACE.grass < SURFACE.soil && SURFACE.soil < SURFACE.paved && SURFACE.paved < SURFACE.toned && SURFACE.toned < 0.45);
  assert.deepEqual([AREA_SURFACE.school, AREA_SURFACE.residential], [SURFACE.toned, SURFACE.paved]);
  assert.equal(AREA_SURFACE.bare, SURFACE.soil);
  assert.deepEqual([AREA_SURFACE.pitch, AREA_SURFACE.court], [SURFACE.grass, SURFACE.paved]);
});

test("land cover carries its surface into the mesh", () => {
  const square = x => [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10]];
  const { flat } = buildScenery({ areas: [{ kind: "grass", polygon: square(0) }, { kind: "bare", polygon: square(20) }] });
  const codes = new Set();
  for (let o = 0; o < flat.length; o += 10) codes.add(+(Math.hypot(flat[o + 3], flat[o + 4], flat[o + 5]) - 1).toFixed(3));
  assert.deepEqual([...codes].sort(), [MATERIAL.area + SURFACE.grass, MATERIAL.area + SURFACE.soil]);
});

test("square flags in Britain, plain concrete in the United States", () => {
  const at = (lat, lon, driving_side) => ({ coordinate_frame: { origin: { lat, lon } }, import_metadata: { driving_side } });
  assert.equal(surfaceRegion(at(51.49, -0.22, "left")), 1);
  assert.equal(surfaceRegion(at(41.85, -87.66, "right")), 2);
  assert.equal(surfaceRegion(at(25.0, 121.31, "right")), 0);
  assert.equal(surfaceRegion(undefined), 0);
});

const folder = new URL("../../assets/textures/", import.meta.url);
test("the baked files cover every layer, credit every original and stay small", { skip: !existsSync(new URL("index.json", folder)) }, () => {
  const { layers } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  assert.deepEqual(layers.map(layer => layer.name), Object.keys(LAYER));
  const credits = readFileSync(new URL("CREDITS.md", folder), "utf8");
  let bytes = 0;
  for (const { name, size_m, mean } of layers) {
    assert(size_m > 0.5 && size_m < 10 && mean.length === 3 && mean.every(v => v > 0 && v < 1), name);
    assert(credits.includes(`## ${name}:`), name);
    for (const suffix of ["c", "n"]) bytes += statSync(new URL(`${name}_${suffix}.jpg`, folder)).size;
  }
  assert(bytes < 4e6, `${bytes} bytes`);
});

test("the building materials cover every layer, credit every original and stay small", { skip: !existsSync(new URL("walls.json", folder)) }, () => {
  const { materials, facades } = JSON.parse(readFileSync(new URL("walls.json", folder), "utf8"));
  assert.deepEqual(materials.map(layer => layer.name), WALL_MATERIALS);
  assert.deepEqual(facades.map(layer => layer.name), WALL_FACADES);
  const credits = readFileSync(new URL("CREDITS.md", folder), "utf8");
  let bytes = 0;
  for (const { name } of [...materials, ...facades]) {
    assert(credits.includes(`## ${name}:`), name);
    for (const suffix of ["c", "n"]) bytes += statSync(new URL(`${name}_${suffix}.jpg`, folder)).size;
  }
  assert(bytes < 4e6, `${bytes} bytes`);
});

// Loads both texture sets with a stand-in GL; `file` answers each URL: false for 404, "reject" for a network failure.
async function loaded(file) {
  const gl = new Proxy({}, { get: (_, key) => key === "createTexture" ? () => ({}) : typeof key === "string" && /^[A-Z_0-9]+$/.test(key) ? 0 : () => {} });
  const surfaces = new SurfaceTextures(gl), said = [];
  const saved = { fetch: globalThis.fetch, raf: globalThis.requestAnimationFrame, bitmap: globalThis.createImageBitmap, info: console.info };
  globalThis.fetch = async url => {
    const answer = file(url);
    if (answer === "reject") throw new TypeError("network down");
    if (!answer) return { ok: false, status: 404 };
    const json = url.endsWith(".json") ? JSON.parse(readFileSync(new URL(url.split("/").pop(), folder), "utf8")) : null;
    return { ok: true, status: 200, json: async () => json, blob: async () => url };
  };
  globalThis.requestAnimationFrame = done => done();
  globalThis.createImageBitmap = async () => ({ width: 4, close() {} });
  console.info = (...args) => said.push(args.join(" "));
  try { await surfaces.load("t"); } finally {
    Object.assign(globalThis, { fetch: saved.fetch, requestAnimationFrame: saved.raf, createImageBitmap: saved.bitmap });
    console.info = saved.info;
  }
  return { surfaces, said };
}

test("without the files the surfaces stay procedural, quietly", async () => {
  const { surfaces, said } = await loaded(() => false);
  assert.deepEqual([surfaces.state, surfaces.walls.state, surfaces.mask, surfaces.walls.mask], ["absent", "absent", 0, 0]);
  assert.deepEqual(said, []);
});

test("a network failure leaves the surfaces procedural without an error", async () => {
  const { surfaces } = await loaded(() => "reject");
  assert.deepEqual([surfaces.state, surfaces.walls.state], ["absent", "absent"]);
});

const files = { skip: !existsSync(new URL("walls.json", folder)) };
const all = (1 << WALL_MATERIALS.length + WALL_FACADES.length) - 1;
test("every layer loads under its own number", files, async () => {
  const { surfaces } = await loaded(() => true);
  assert.deepEqual([surfaces.state, surfaces.walls.state, surfaces.mask, surfaces.walls.mask], ["ready", "ready", 63, all]);
  const { layers } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  for (const [name, k] of Object.entries(LAYER)) assert.equal(layers[k].name, name);
});

test("a bad picture costs its own layer only", files, async () => {
  const { surfaces } = await loaded(url => !/\/(grass_c|brick_n|fins_c)\.jpg$/.test(url));
  assert.deepEqual([surfaces.state, surfaces.walls.state], ["ready", "ready"]);
  assert.equal(surfaces.mask, 63 & ~(1 << LAYER.grass));
  assert.equal(surfaces.walls.mask, all & ~(1 << WALL_MATERIALS.indexOf("brick")) & ~(1 << WALL_MATERIALS.length + WALL_FACADES.indexOf("fins")));
});

test("kerb stones and lots have codes of their own, clear of smoothly shaded concrete", () => {
  const sidewalk = { line: [[0, 0], [20, 0]], width: 2 };
  const buildings = Array.from({ length: 20 }, (_, i) => ({ footprint: [[i * 10, 20], [i * 10 + 5, 20], [i * 10 + 5, 25]], height: 6, levels: 2, variation: 0.5, roof: "flat" }));
  const { solids, flat } = buildScenery({ sidewalks: [sidewalk], buildings });
  const materials = data => new Set(Array.from({ length: data.length / 10 }, (_, i) => Math.floor(Math.hypot(data[i * 10 + 3], data[i * 10 + 4], data[i * 10 + 5]) - 1 + 0.001)));
  assert(materials(solids).has(MATERIAL.kerb) && materials(solids).has(MATERIAL.paver));
  assert(materials(flat).has(MATERIAL.yard));
});

test("the noise picture tiles and spans light and dark", () => {
  const size = 512, data = noisePixels();
  let min = 255, max = 0, step = 0, seam = 0;
  for (let j = 0; j < size; j++) {
    for (let i = 1; i < size; i++) step += Math.abs(data[j * size + i] - data[j * size + i - 1]);
    seam += Math.abs(data[j * size] - data[j * size + size - 1]);
    for (let i = 0; i < size; i++) { min = Math.min(min, data[j * size + i]); max = Math.max(max, data[j * size + i]); }
  }
  assert(min < 70 && max > 170, `${min} ${max}`);
  assert(seam / size < 1.3 * step / (size * (size - 1)), "no edge where it repeats");
});

// The physical basis of the sizes, so that a changed number shows: brick courses counted in the pictures, facade storeys.
test("brick courses come out 75 mm tall and facades keep the storeys their photographs show", { skip: !existsSync(new URL("walls.json", folder)) }, () => {
  const { materials, facades } = JSON.parse(readFileSync(new URL("walls.json", folder), "utf8"));
  for (const [name, courses] of [["brick", 24], ["brick_dark", 14]]) {
    const course = materials.find(layer => layer.name === name).size_m / courses;
    assert(Math.abs(course - 0.075) < 0.002, `${name} ${course}`);
  }
  assert.deepEqual(facades.map(f => [f.cols, f.rows]), [[16, 10], [14, 8], [6, 6], [6, 6], [6, 6], [16, 12]]);
  const { layers } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  assert.deepEqual(layers.map(layer => layer.size_m), [2.5, 4.04, 1.8, 2.4, 1.4, 2]);
  assert.deepEqual(materials.map(layer => layer.size_m), [1.2, 1, 2, 2.5, 2, 1.5, 1.8, 1.05, 2, 3]);
});

test("shaded walls are lit by a sky that is bluish, not blue, and by the sunlit ground", () => {
  const env = updateEnvironment(createEnvironment(), { timeOfDay: 13 }, true, "#9bb", 0);
  const wall = env.ambSky.map((v, k) => (v + env.ambGround[k]) / 2); // a face that looks sideways
  assert(wall[2] / wall[0] < 1.4 && wall[2] > wall[0], `${wall}`);
  assert(env.ambGround[0] > 0.2);
});

test("an untagged low house is imported with a flat roof", () => {
  const nodes = [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y], i) => ({ type: "node", id: i + 1, lat: 25 + y / 111000, lon: 121.3 + x / 100900 }));
  const ways = Array.from({ length: 30 }, (_, k) => ({ type: "way", id: k + 1, tags: { building: "house", "building:levels": "1" }, nodes: [1, 2, 3, 4, 1] }));
  const { buildings } = importScenery({ elements: [...nodes, ...ways] }, { lat: 25, lon: 121.3, elevation_m: 0 });
  assert.equal(buildings.length, 30);
  assert(buildings.every(b => b.roof === "flat"));
});
