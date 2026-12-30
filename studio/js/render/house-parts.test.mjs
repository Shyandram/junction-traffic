import assert from "node:assert/strict";
import test from "node:test";
import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { TYPES } from "../scenery/house-types.js";
import { STRIDE } from "./geometry.js";
import { houseLook, mainFront, slopesFor } from "./house-look.js";
import { buildScenery } from "./scenery.js";
import { DRESS, DRESS_STEP, OPENING, WALL_MATERIALS } from "./wall-looks.js";
import { WALL_GLSL } from "./wall-textures.js";

const degrees = m => m / 111320, plot = [[0, 0], [8, 0], [8, 14], [0, 14]]; // a street runs along y = -9
function drawn(country, house, { tags = { building: "yes" }, plan = plot, walk = null, width, storeys = 2, variation = 0.5 } = {}) {
  const elements = [], node = ([x, y]) => { const id = elements.length + 1; elements.push({ type: "node", id, lat: degrees(y), lon: degrees(x) }); return id; };
  const ids = plan.map(node);
  elements.push({ type: "way", id: 900, nodes: [...ids, ids[0]], tags }, { type: "way", id: 901, nodes: [node([-20, -9]), node([40, -9])], tags: { highway: "residential" } });
  const scenery = importScenery({ elements }, { lat: 0, lon: 0 }, { country });
  scenery.road_data = { streets: [{ line: [[-20, -9], [40, -9]], tags: { highway: "residential" } }] };
  scenery.street = { country };
  if (walk !== null) scenery.sidewalks = [{ line: [[-20, walk], [40, walk]], width }];
  Object.assign(scenery.buildings[0], { house, variation, levels: storeys, height: storeys * 3, levels_typical: true });
  const result = buildScenery(scenery, { details: true }), { front } = result.finish([]), points = [], walls = [];
  for (const mesh of [result, front]) {
    for (let i = 0; i < mesh.solids.length; i += STRIDE) points.push([mesh.solids[i], mesh.solids[i + 1], mesh.solids[i + 2]]);
    for (let i = 0; i < mesh.walls.length; i += 8) if (mesh.walls[i + 3] > 0) walls.push({ layer: Math.round(mesh.walls[i + 4]), code: Math.round(mesh.walls[i + 5]), facts: Math.round(mesh.walls[i + 7]) });
  }
  assert(points.every(p => p.every(Number.isFinite)));
  return { points, walls };
}

test("an American timber house has a porch where the ground before it is free, and none over a footway", () => {
  const before = result => Math.min(...result.points.filter(p => p[2] > 0.3 && p[2] < 3.6 && p[0] > -0.5 && p[0] < 8.5).map(p => p[1]));
  assert(before(drawn("US", "us_frame")) < -2.1);
  assert(before(drawn("US", "us_frame", { walk: -1.5 })) > -0.6);
});

test("its roof is a gable to the street or behind it, never flat; a flat of three storeys stays flat", () => {
  const top = result => Math.max(...result.points.map(p => p[2]));
  assert(top(drawn("US", "us_garage", { variation: 0.1, storeys: 1 })) > 3.8);
  for (const variation of [0.1, 0.4, 0.7, 0.95]) assert(top(drawn("US", "us_frame", { variation })) > 8, `${variation}`);
  assert(top(drawn("US", "us_flats", { storeys: 3 })) < 13);
});

test("a gabled terrace has its gables beside a footway too, but nothing hangs over it", () => {
  const plan = [[0, 0], [12, 0], [12, 9], [0, 9]];
  for (const walk of [null, -0.5]) {
    const { points } = drawn("GB", "gb_gabled", { plan, walk, storeys: 3, variation: 0.9 }), front = points.filter(p => p[2] > 9.6 && p[1] < 0.1);
    assert(front.length > 0, "a gable over the street wall");
    if (walk !== null) assert(points.every(p => p[1] > -0.1));
  }
});

test("no tiled face is dead level: the wall shader would draw it black", () => {
  // Long walls that are not parallel leave a narrow level strip along the ridge.
  const elements = [], node = ([x, y]) => { const id = elements.length + 1; elements.push({ type: "node", id, lat: degrees(y), lon: degrees(x) }); return id; };
  const ids = [[0, 2.7], [4.2, 0], [12.7, 13.9], [8.8, 16.6]].map(node);
  elements.push({ type: "way", id: 900, nodes: [...ids, ids[0]], tags: { building: "house", "building:levels": "2" } });
  const scenery = importScenery({ elements }, { lat: 0, lon: 0 }, { country: "GB" }), { solids, walls } = buildScenery({ ...scenery, street: { country: "GB" } }, { details: true });
  let level = 0, tiles = 0;
  for (let i = 0; i * 8 < walls.length; i++) if (walls[i * 8 + 3] > 0 && Math.round(walls[i * 8 + 4]) === WALL_MATERIALS.indexOf("roof_tile")) {
    tiles++;
    if (Math.hypot(solids[i * STRIDE + 3], solids[i * STRIDE + 4]) < 1e-3) level++;
  }
  assert(tiles > 6);
  assert.equal(level, 0);
});

test("back porches stand behind a flat, not before it", () => {
  const { points } = drawn("US", "us_flats", { storeys: 3 });
  assert(points.some(p => p[1] > 16 && p[2] > 6));
  assert(!points.some(p => p[1] < -1.9 && p[2] > 6));
  assert(!drawn("US", "us_cottage", { storeys: 1 }).points.some(p => p[1] > 15));
});

test("steps, porches and back porches keep off the whole width of a footway, not only its middle", () => {
  // A path 2.5 m wide whose middle is 3 m from the wall comes within 1.75 m of it; one of 1.2 m stays 2.4 m away.
  const steps = width => drawn("US", "us_flats", { walk: -2.9, width }).points.some(p => p[1] < -1.7 && p[1] > -1.9 && p[2] > 0.16 && p[2] < 0.5);
  assert.deepEqual([steps(2.5), steps(1.2)], [false, true]);
  const back = width => drawn("US", "us_flats", { storeys: 3, walk: 17.4, width }).points.some(p => p[1] > 15 && p[2] > 6);
  assert.deepEqual([back(2.5), back(1.2)], [false, true]);
});

test("a tower has balconies on its walls, an old shop row a crown over the street", () => {
  const wide = [[0, 0], [24, 0], [24, 18], [0, 18]];
  assert(drawn("TW", "tw_tower", { plan: wide, storeys: 12 }).points.some(p => p[1] > 19 && p[2] > 20));
  const crown = result => result.points.filter(p => p[1] < 0.4 && p[2] > 8.2).length;
  assert(crown(drawn("TW", "tw_oldstreet", { storeys: 2 })) > crown(drawn("TW", "tw_townhouse", { storeys: 2 })) + 20);
});

test("the map's colour and material win over the type's wall", () => {
  const look = { layer: WALL_MATERIALS.indexOf("stone"), plain: WALL_MATERIALS.indexOf("stone"), colour: [0.1, 0.2, 0.3], opening: OPENING.wide, bay: 3 };
  assert.deepEqual(houseLook(TYPES.us_frame, { variation: 0.3 }, look, [0.1, 0.2, 0.3]).colour, [0.1, 0.2, 0.3]);
  assert.equal(houseLook(TYPES.us_frame, { variation: 0.3, material: "stone" }, look, null).layer, look.layer);
  assert.notEqual(houseLook(TYPES.us_frame, { variation: 0.3 }, look, null).layer, look.layer);
  assert.equal(houseLook(null, {}, look, null), look);
});

test("a town house's front is its narrow side in America and its long one in Britain", () => {
  const corner = [[0, 0], [8, 0], [8, 20], [0, 20]], streets = [true, true, false, false];
  assert.equal(mainFront(TYPES.us_flats, corner, streets), 0);
  assert.equal(mainFront(TYPES.gb_victorian, corner, streets), 1);
  assert.equal(mainFront(TYPES.gb_georgian, corner, [false, false, false, false], [false, true, false, true]), 0, "never the wall against a neighbour");
  assert.deepEqual(slopesFor("gable", plot, 0), [false, true, false, true]);
  assert.deepEqual(slopesFor("along", plot, 0), [true, false, true, false]);
});

test("the wall's dress rides above the storeys and the paint, and the shader draws every kind", () => {
  const { walls } = drawn("US", "us_frame", { variation: 0.5 });
  assert(walls.some(w => Math.floor(w.facts / DRESS_STEP) === DRESS.laps && (w.facts & 1023) === 2 && w.facts & 1024));
  for (const [name, code] of Object.entries(DRESS)) if (code) assert(new RegExp(`dress == ${code}\\b`).test(WALL_GLSL), name);
  for (const type of Object.values(TYPES)) {
    if (type.dress) assert(type.dress in DRESS, type.dress);
    if (type.walls) assert(type.opening in OPENING, type.opening);
    for (const [material] of type.walls ?? []) assert(WALL_MATERIALS.includes(material), material);
  }
});
