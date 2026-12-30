import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MeshBuilder, STRIDE } from "../render/geometry.js";
import { groundOf, retainingWall, woodedBy } from "../render/hillside.js";
import { buildOccupancy, sceneryProps } from "../render/props.js";
import { buildScene } from "../render/scene-builder.js";
import { buildScenery } from "../render/scenery.js";
import { placeStreet } from "../render/street-furniture.js";
import { PLACES } from "../places.js";
import { loadScenery } from "./osm-scenery.js";
import { elevationFor } from "./surroundings.js";
import { buildTerrain, drape, landFile, readElevation } from "./terrain.js";
import { landOf } from "../../../research/land-cut.mjs";

// A made-up place: a slope up to the north, a gorge from west to east at y = -40, and the sea from x = 600 on.
const height = (x, y) => x > 600 ? -8 : Math.max(2, 50 + 0.45 * Math.max(0, y + 5) - 24 * Math.exp(-(((y + 40) / 14) ** 2)));
const grid = (step, half) => {
  const n = 2 * half / step + 1, heights = new Int16Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = Math.round(height(-half + i * step, -half + j * step) * 10);
  return { step_m: step, x0_m: -half, y0_m: -half, columns: n, rows: n, unit_m: 0.1, heights_int16_base64: Buffer.from(heights.buffer).toString("base64") };
};
const elevation = { sea_floor_m: -8, grids: [grid(20, 1200), grid(100, 8000)] };
// A road from the south, a bridge over the gorge, and a tunnel into the slope.
const lane = (id, road_class, centerline_m) => ({ id, road_class, width_m: 3.5, centerline_m });
const both = (id, kind, line) => [lane(`${id}+`, kind, line.map(([x, y, z]) => [x + 1.75, y, z])), lane(`${id}-`, kind, line.map(([x, y, z]) => [x - 1.75, y, z]).reverse())];
const map = { lanes: [...both("south", "road", [[0, -200, 0], [0, -75, 0]]), ...both("bridge", "bridge", [[0, -75, 0], [0, -55, 1.5], [0, -25, 1.5], [0, -10, 0]]),
  ...both("short", "road", [[0, -10, 0], [0, 0, 0]]), ...both("tunnel", "tunnel", [[0, 0, 0], [0, 60, -3], [0, 120, -4]])] };
const river = { line: [[-400, -40], [400, -40]], width: 10 };
const land = { elevation, water: [river], areas: [] };
const built = buildScene({ map }, { land }), { terrain, groundHeightAt } = built;

const triangles = data => Array.from({ length: data.length / STRIDE / 3 }, (_, i) => [0, 1, 2].map(k => [...data.subarray((i * 3 + k) * STRIDE, (i * 3 + k) * STRIDE + 3)]));
const inside = ([a, b, c], x, y) => {
  const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det, v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
  return Math.min(u, v, 1 - u - v) >= -1e-9 ? u * a[2] + v * b[2] + (1 - u - v) * c[2] : null;
};
const land_ = triangles(built.ground);
const drawnAt = (x, y) => land_.map(t => inside(t, x, y)).filter(z => z !== null);

test("the elevation is read north up, between its points, in metres", () => {
  const { height: read, half } = readElevation(elevation);
  assert.equal(half, 8000);
  for (const [x, y] of [[0, 200], [-300, 340], [100, 60]]) assert(Math.abs(read(x, y) - height(x, y)) < 0.3, `${x}, ${y}: ${read(x, y)}`);
  assert(Math.abs(read(3000, 2000) - -8) < 0.2 && Math.abs(read(-3000, 2000) - height(-3000, 2000)) < 1);
});

test("the land meets the roads as they are: never over the roadway, close under it on the ground, clear of the bridge", () => {
  for (const { id, road_class, centerline_m } of map.lanes) {
    if (road_class === "tunnel") continue;
    for (let i = 1; i < centerline_m.length; i++) for (let t = 0; t <= 1; t += 0.02) for (const side of [-1.7, 0, 1.7]) {
      const [a, b] = [centerline_m[i - 1], centerline_m[i]], x = a[0] + side, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t;
      assert(groundHeightAt(x, y) < z, `land over ${id} at ${x}, ${y.toFixed(1)}: ${groundHeightAt(x, y)} over ${z}`);
      if (road_class === "road") assert(groundHeightAt(x, y) > z - 0.35, `${id} floats at ${x}, ${y.toFixed(1)}: ${groundHeightAt(x, y)}`);
    }
  }
  assert(groundHeightAt(0, -40) < -8, "the gorge stays open under the bridge");
  assert(groundHeightAt(0, 60) > 5, "the hill lies over the tunnel");
});

test("the surface on the screen is the one groundHeightAt tells, and it has no cracks", () => {
  for (const [x, y] of [[13.3, -61.7], [-40.2, 25.4], [7.1, 30.3], [210.7, -160.9], [-900.3, 800.1]]) {
    const z = drawnAt(x, y);
    assert(z.length >= 1 && z.every(v => Math.abs(v - groundHeightAt(x, y)) < 0.01), `${x}, ${y}: ${z} and ${groundHeightAt(x, y)}`);
  }
  const edges = new Map(), key = p => `${p.x},${p.y},${p.z}`;
  for (const t of terrain.triangles()) t.forEach((p, i) => { const q = t[(i + 1) % 3], a = key(p), b = key(q), k = a < b ? `${a}|${b}` : `${b}|${a}`; edges.set(k, (edges.get(k) ?? 0) + (a < b ? 1 : -1)); });
  const open = [...edges].filter(([, n]) => n).filter(([k]) => !k.split("|").every(p => p.split(",").slice(0, 2).some(v => Math.abs(v) >= 7999)));
  assert.equal(open.length, 0);
});

test("no land stands in the tunnel's bore, and none is missing over it", () => {
  const radius = 7 / 2 + 1.3, floor = y => y < 60 ? -y / 20 : -3 - (y - 60) / 60;
  let over = 0;
  for (const t of land_) for (const [a, b] of [[1 / 3, 1 / 3], [0.02, 0.96], [0.96, 0.02], [0.02, 0.02], [0.5, 0.48], [0.48, 0.02], [0.02, 0.5]]) {
    const [x, y, z] = [0, 1, 2].map(k => t[0][k] * a + t[1][k] * b + t[2][k] * (1 - a - b));
    if (Math.abs(x) > radius - 0.2 || y < 0.3 || y > 119) continue;
    const arch = floor(y) + Math.sqrt(1 - (x / radius) ** 2) * radius * 0.85 + 0.2;
    assert(z >= arch - 0.05 || z < floor(y) + 0.05, `land in the bore at ${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`);
    if (z > arch) over++;
  }
  assert(over > 50);
  assert(drawnAt(0.5, 3.2).some(z => z > 4), "over the head wall's block the hill is closed");
  // The block's top is covered with earth, side to side and from the coping back: no ragged edge of land across bare concrete.
  const top = radius * 0.85 + 1.5;
  for (let x = -radius - 1.6; x < radius + 1.6; x += 0.31) for (let y = 0.6; y < 4.9; y += 0.31) {
    assert(Math.max(...drawnAt(x, y)) >= top - 1e-3, `bare at ${x.toFixed(2)}, ${y.toFixed(2)}`);
  }
});

test("the sea is where the elevation has none of the land, and the land ends at its level", () => {
  assert.equal(groundHeightAt(900, 0), terrain.seaZ);
  assert(land_.every(t => t.every(p => p[2] >= terrain.seaZ - 1e-3)));
  assert.equal(drawnAt(900.3, 10.7).length, 0);
});

test("what lies on the land is laid on its triangles, what stands on it stands at its height", () => {
  const a = [30, -100, 0.004], b = [60, -100, 0.004], c = [30, -60, 0.004];
  let area = 0;
  for (const piece of drape(terrain, a, b, c, 0)) {
    for (const [x, y, z] of piece) assert(Math.abs(z - groundHeightAt(x, y) - 0.004) < 1e-6);
    for (let i = 2; i < piece.length; i++) area += Math.abs((piece[i - 1][0] - piece[0][0]) * (piece[i][1] - piece[0][1]) - (piece[i - 1][1] - piece[0][1]) * (piece[i][0] - piece[0][0])) / 2;
  }
  assert(Math.abs(area - 600) < 1e-3, `${area}`);

  const footprint = [[60, 90], [72, 90], [72, 100], [60, 100]], low = Math.min(...footprint.map(p => groundHeightAt(...p)));
  const { solids } = buildScenery({ buildings: [{ footprint, height: 6, kind: "yes", variation: 0.5 }] }, { groundZ: built.groundZ, terrain });
  let foot = Infinity;
  for (let i = 2; i < solids.length; i += STRIDE) foot = Math.min(foot, solids[i]);
  assert(Math.abs(foot - low) < 0.05, `a house's foot at ${foot}, the lowest ground round it ${low}`);

  const flatOf = kind => buildScenery({ areas: [{ kind, polygon: footprint }] }, { groundZ: built.groundZ, terrain }).flat.length;
  assert.deepEqual(["grass", "forest", "rock"].map(flatOf), [0, 0, 0], "what grows is the land's own surface");
  assert(flatOf("parking") > 0);

  const lamps = sceneryProps({ lamps: [{ position: [40, 60] }] }, null, groundHeightAt);
  const [lamp] = Object.values(lamps.instances).flat();
  assert(Math.abs(lamp[2] - groundHeightAt(40, 60)) < 1e-3, `${lamp.slice(0, 4)} ${groundHeightAt(40, 60)}`);
});

test("a rail bridge is level from the track on, on piers from the valley, and the track beyond it stays on the ground", () => {
  const railways = [{ line: [[60, -90], [60, -62]], gauge: 1.067 }, { line: [[60, -62], [60, -18]], gauge: 1.067, bridge: true }];
  const own = buildScene({ map }, { land: { ...land }, railways }).terrain;
  const { solids } = buildScenery({ railways }, { groundZ: built.groundZ, terrain: own });
  let lowest = Infinity;
  for (let i = 0; i < solids.length; i += STRIDE) {
    const [x, y, z] = solids.subarray(i, i + 3);
    lowest = Math.min(lowest, z);
    if (y < -64) assert(z < own.groundHeightAt(x, y) + 0.6, `a rail ${z - own.groundHeightAt(x, y)} over the ground at ${y}`);
  }
  assert(lowest < own.groundHeightAt(60, -40), "a pier reaches the river bed");
});

test("the wood's trees stand on the slope, none on rock, in the river, before the tunnel or with its crown over a lane", () => {
  const trees = [[40, 60], [-14, -40], [0, -4], [5, -120], [30, -40]].map(position => ({ position, height: 8, crown: 0.2, seed: 0.3 }));
  const { placed, canopy } = placeStreet({ canopy: { trees } }, { blocked: (x, y, r) => Math.abs(x) < 3.5 + r && y < 0 }, groundHeightAt, { land: terrain });
  const all = Object.values(placed).flat();
  assert.equal(all.length, 1, JSON.stringify(canopy));
  assert(Math.abs(all[0].z - groundHeightAt(40, 60)) < 1e-6);
  // A bush is a crown on the ground, not a small tree on a trunk.
  const [bush] = Object.values(placeStreet({ canopy: { trees: [{ position: [40, 60], height: 2, crown: 1.2, seed: 0.3 }] } }, null, groundHeightAt, { land: terrain }).placed).flat();
  assert(bush.z < groundHeightAt(40, 60) - 0.3, `${bush.z}`);
});

test("the canopy map's shares are read by place, and beyond the map only the slope tells", () => {
  const cover = woodedBy({ step_m: 10, x0_m: -200, y0_m: -200, columns: 40, rows: 40, share_uint8_base64: Buffer.from(Uint8Array.from({ length: 1600 }, (_, i) => i % 40 < 20 ? 0 : 255)).toString("base64") });
  assert.equal(cover(-60, 0), 0);
  assert.equal(cover(60, 0), 1);
  assert.equal(cover(-400, 0), 1);
  assert.equal(woodedBy(null)(5, 5), 1);
  assert.deepEqual([cover.known(0, 0), cover.known(-400, 0), woodedBy(null).known(5, 5)], [1, 0, 0]);
});

test("a place without an elevation is drawn on flat ground as before", () => {
  const flat = buildScene({ map });
  assert.equal(flat.terrain, null);
  assert.equal(flat.groundHeightAt(40, 60), flat.groundZ);
  assert(triangles(flat.ground).flat().every(p => Math.abs(p[2] - flat.groundZ) < 1e-6));
  assert.equal(PLACES.filter(place => place.elevation).length, 1);
});

test("the elevation of a place is found, credited and the one its record names; without the file the place is still shown", async () => {
  for (const place of PLACES.filter(place => place.elevation)) for (const key of ["elevation", "canopy"]) {
    const file = new URL(`../../../${place[key]}`, import.meta.url), bytes = readFileSync(file), record = JSON.parse(readFileSync(new URL(String(file).replace(/json$/, "record.json"))));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), record.file.sha256);
    assert(JSON.parse(bytes).credit.length > 10 && record.source.license_url && record.source.attribution);
    assert.equal(elevationFor(place), place.elevation);
  }
  const place = PLACES.find(row => row.elevation), held = globalThis.fetch, info = console.info;
  const read = async missing => {
    globalThis.fetch = async url => ({ ok: !(missing && decodeURIComponent(url).includes(missing)), status: 404, json: async () => ({ elements: [], trees: [], credit: "" }) });
    return loadScenery("/studio-api/osm-file/x", { map: { coordinate_frame: { origin: { latitude_deg: place.lat, longitude_deg: place.lon, lat: place.lat, lon: place.lon } } } });
  };
  try {
    console.info = () => {};
    const whole = await read(null), flat = await read("elevation"), bare = await read("trees.json");
    assert(whole.elevation && whole.canopy);
    assert(!flat.elevation && flat.canopy);
    assert(bare.elevation && !bare.canopy);
  } finally { globalThis.fetch = held; console.info = info; }
});

test("the page names the source of the land and says what of it is assumed", () => {
  const page = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert(page.includes("圖上找到 ${found - (filled ?? 0)} 棵"), "plants filled in are not counted as found");
  assert.match(page, /data\.elevation && renderer\.built\?\.terrain \? landWords\(/);
  const words = /function landWords[\s\S]*?\n}/.exec(page)[0];
  for (const part of ["${credit}", "推定", "海岸線不是圖資", "道路維持模擬的高度"]) assert(words.includes(part), part);
});

test("a raised road keeps its ground where a lower one runs close beside it, and the lower one stays clear", () => {
  const own = buildTerrain(elevation, { groundZ: 0, roads: [{ path: [[-60, -150, 5], [-60, -90, 5]], half: 1.75 }, { path: [[-53.2, -150, 0], [-53.2, -90, 0]], half: 1.75 }] });
  for (let y = -145; y < -95; y += 0.7) for (const side of [-1.7, 0, 1.7]) {
    const up = own.groundHeightAt(-60 + side, y), down = own.groundHeightAt(-53.2 + side, y);
    assert(up < 5 && up > 4.6, `the raised road's ground is at ${up}`);
    assert(down < 0.001 && down > -0.4, `the lower road's ground is at ${down}`);
  }
  // With room between them the upper road's bank lies there, not a cut into the hill the model has.
  const roomy = buildTerrain(elevation, { groundZ: 0, roads: [{ path: [[-60, -150, 5], [-60, -90, 5]], half: 1.75 }, { path: [[-47, -150, 0], [-47, -90, 0]], half: 1.75 }] });
  assert(roomy.walls.length === 0 && Math.abs(roomy.groundHeightAt(-54, -120) - (4.78 - (6 - 1.75 - 1))) < 0.25, `${roomy.groundHeightAt(-54, -120)}`);
  // A concrete wall stands between them: its face clear of the lower road, up to the fill, with earth behind and none before it.
  assert.equal(own.walls.length, 1);
  const mesh = new MeshBuilder(), [wall] = own.walls;
  retainingWall(mesh, wall, () => [0.5, 0.5, 0.5, 1]);
  const points = triangles(mesh.toArray()).flat();
  assert(Math.max(...points.map(p => p[0])) < -53.2 - 1.75 - 0.7);
  assert(Math.max(...points.map(p => p[2])) > 3 && Math.min(...points.map(p => p[2])) < -0.4);
  const earth = triangles(groundOf(own)), before = earth.filter(t => t.every(p => p[1] > -140 && p[1] < -100 && p[0] > wall.front[20][0] && p[0] < -53));
  assert(before.length > 20 && before.every(t => t.every(p => p[2] < 0.05)), "land comes through the wall");
  for (let x = -58; x < wall.front[20][0] - 0.4; x += 0.3) {
    const z = Math.max(...earth.map(t => inside(t, x, -120.3)).filter(v => v !== null));
    assert(z > wall.top(x, -120.3) - 0.05, `a gap behind the wall at ${x}`);
  }
});

test("a level road keeps to the street over a bridge and into its tunnel, with a road far below it", () => {
  const level = { lanes: [...both("south", "road", [[0, -200, 0], [0, -75, 0]]), ...both("bridge", "bridge", [[0, -75, 0], [0, -10, 0]]),
    ...both("short", "road", [[0, -10, 0], [0, 0, 0]]), ...both("tunnel", "tunnel", [[0, 0, 0], [0, 120, 0]].reverse()), lane("under", "road", [[-60, -62, -8.8], [60, -62, -8.8]])] };
  const own = buildScene({ map: level }, { land });
  assert.equal(own.groundZ, -0.02);
  assert.deepEqual(own.decks.map(deck => deck.id).sort(), ["bridge+", "bridge-"]);
  assert(own.groundHeightAt(0, -62) < -8.8 && own.groundHeightAt(0, -150) > -0.4);
  // The land comes up to the bank: no concrete wall down to the low road.
  assert(triangles(own.opaque).every(t => t.every(p => p[1] > -90 || p[2] > -1)));
  // The mouth is where the road comes out, not at the far end: the hill stands over the tunnel from there on.
  const earth = triangles(own.ground), at = (x, y) => earth.map(t => inside(t, x, y)).filter(z => z !== null);
  assert(Math.max(...at(0.5, 3.2)) > 4 && Math.max(...at(0.5, 112)) > 40, `${at(0.5, 3.2)}; ${at(0.5, 112)}`);
  // Things on the land keep off the road below the street, and may stand over the tunnel.
  const occupied = buildOccupancy(level, own.geometries, own.holes, null);
  assert(occupied.blocked(30, -62, 0.5) && !occupied.blocked(0, 60, 0.5));
});

test("land worked out ahead gives the same land, and only for the roads and heights it was made for", () => {
  const roads = [{ path: [[0, -200, 0], [0, 0, 0]], half: 3.5 }], own = buildTerrain(elevation, { roads }), laid = landFile(own);
  const again = buildTerrain(elevation, { roads }, laid);
  const info = console.info, said = [];
  try {
    console.info = text => said.push(text);
    const grounds = [own, again].map(terrain => groundOf(terrain));
    assert.equal(grounds[0].length, grounds[1].length);
    assert(grounds[0].every((v, i) => Math.abs(v - grounds[1][i]) < 0.004));
    assert.equal(said.length, 0);
    const moved = [{ path: [[3, -200, 0], [3, 0, 0]], half: 3.5 }];
    assert.equal(buildTerrain(elevation, { roads: moved }, laid).groundHeightAt(3, 40), buildTerrain(elevation, { roads: moved }).groundHeightAt(3, 40));
    assert.equal(said.length, 1);
  } finally { console.info = info; }
});

// Fails when the roads, the elevation or the rules of the land have changed since: node research/land-cut.mjs <place> makes it anew.
test("the land worked out ahead for a place is that of its map, elevation and the rules as they are", async () => {
  for (const place of PLACES.filter(place => place.land)) {
    const file = JSON.parse(readFileSync(new URL(`../../../${place.land}`, import.meta.url))), now = landFile(await landOf(place));
    assert.deepEqual(file, now, place.id);
  }
});
