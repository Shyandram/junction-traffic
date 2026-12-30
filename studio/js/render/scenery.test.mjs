import assert from "node:assert/strict";
import test from "node:test";

import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { STRIDE } from "./geometry.js";
import { sceneryProps } from "./props.js";
import { buildScenery } from "./scenery.js";
import { FACADE_BASE, GROUND, OPENING, storeyLayout, wallLook, wallRuns } from "./wall-looks.js";

const tolerance = 1e-5;

function vertices(scenery) {
  const { solids } = buildScenery(scenery);
  const positions = [];
  for (let i = 0; i < solids.length; i += STRIDE) positions.push([...solids.slice(i, i + 3)]);
  return positions;
}

test("guardrails and fences leave space beneath their rails and have posts reaching the ground", () => {
  for (const kind of ["guard_rail", "fence"]) {
    const mesh = vertices({ barriers: [{ kind, line: [[0, 0], [8, 0]] }] });
    const groundVertices = mesh.filter(([, , z]) => Math.abs(z) < tolerance);
    assert.ok(groundVertices.some(([x]) => Math.abs(x) < 0.08), kind);
    assert.ok(groundVertices.some(([x]) => Math.abs(x - 8) < 0.08), kind);
    assert.ok(groundVertices.every(([x]) => Math.abs(x * 0.5 - Math.round(x * 0.5)) < 0.04), kind);
    assert.ok(mesh.some(([x, , z]) => Math.abs(x - 8) < tolerance && z > 0.25), kind);
    const firstPost = groundVertices.filter(([x]) => Math.abs(x) < 0.08);
    const radius = kind === "fence" ? 0.0425 : 0.055;
    assert.equal(new Set(firstPost.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`)).size, 8);
    assert.ok(firstPost.every(([x, y]) => Math.abs(Math.hypot(x, y) - radius) < tolerance), kind);
  }
});

test("map railways have two continuous crowned rails at the source gauge", () => {
  for (const [kind, gauge] of [["tram", 1.435], ["rail", 1.067]]) {
    const mesh = vertices({ railways: [{ kind, line: [[0, 0], [8, 0], [12, 4]] }] });
    for (const center of [-gauge / 2, gauge / 2]) {
      const atStart = mesh.filter(([x, y]) => Math.abs(x) < tolerance && Math.abs(y - center) < 0.046);
      const crown = atStart.filter(([, , z]) => Math.abs(z - 0.15) < tolerance);
      assert.ok(crown.some(([, y]) => Math.abs(y - center + 0.024) < tolerance));
      assert.ok(crown.some(([, y]) => Math.abs(y - center - 0.024) < tolerance));
      assert.ok(atStart.some(([, y, z]) => Math.abs(y - center - 0.045) < tolerance && z < 0.14));
    }
    const triangles = new Map();
    for (const [x, y, z] of mesh) {
      if (Math.abs(z - 0.15) > tolerance || Math.abs(x - 8) > 0.5) continue;
      const key = `${x.toFixed(4)},${y.toFixed(4)}`;
      triangles.set(key, (triangles.get(key) ?? 0) + 1);
    }
    assert.equal(triangles.size, 4);
    assert.ok([...triangles.values()].every(count => count === 6), "both curve segments share the four crown corners");
  }
});

test("retaining walls show the tapered profile and the other solid barriers use their own heights", () => {
  const mesh = vertices({ barriers: [{ kind: "retaining_wall", line: [[0, 0], [7, 0]] }] });
  const halfWidth = height => Math.max(...mesh.filter(([, , z]) => Math.abs(z - height) < tolerance).map(([, y]) => Math.abs(y)));
  assert.ok(halfWidth(0) > halfWidth(1.8));
  for (const [kind, height] of [["wall", 2], ["city_wall", 2.5], ["hedge", 1.4], ["unknown", 1.6]]) {
    const positions = vertices({ barriers: [{ kind, line: [[1, 1], [8, 4], [11, 10]] }] });
    assert.ok(Math.abs(Math.max(...positions.map(([, , z]) => z)) - height) < tolerance, kind);
  }
});

test("unclassified barriers taper from the original base to a rounded cap", () => {
  const mesh = vertices({ barriers: [{ kind: "unknown", line: [[0, 0], [7, 0]] }] });
  const halfWidth = height => Math.max(...mesh.filter(([, , z]) => Math.abs(z - height) < tolerance).map(([, y]) => Math.abs(y)));
  assert.ok(Math.abs(halfWidth(0) - 0.125) < tolerance);
  assert.ok(halfWidth(1.55) < halfWidth(0));
  assert.ok(halfWidth(1.55) > halfWidth(1.573));
  assert.ok(halfWidth(1.573) > halfWidth(1.591));
  assert.ok(halfWidth(1.591) > halfWidth(1.6));
});

test("OSM closed fences retain the last edge from import to render chunks", () => {
  const input = { elements: [
    { type: "node", id: 1, lat: 0, lon: 0 },
    { type: "node", id: 2, lat: 0, lon: 0.0001 },
    { type: "node", id: 3, lat: 0.0001, lon: 0.0001 },
    { type: "node", id: 4, lat: 0.0001, lon: 0 },
    { type: "way", id: 5, nodes: [1, 2, 3, 4, 1], tags: { barrier: "fence" } },
  ] };
  const scenery = importScenery(input, { lat: 0, lon: 0 });
  const mesh = vertices(scenery);
  assert.ok(mesh.some(([x, y, z]) => Math.abs(x) < 0.08 && y > 2 && y < 9 && z > 1.4), "closing edge has fence posts");
  const result = buildScenery(scenery);
  assert.equal(result.counts.barriers, 1);
  assert.ok(result.solids.every(Number.isFinite));
  assert.equal(result.chunks.reduce((count, chunk) => count + chunk.count, 0), mesh.length);
});

// Four nodes on a straight west-east way at the origin's latitude.
const osmWay = tags => ({ elements: [
  ...[0, 1, 2, 3].map(i => ({ type: "node", id: i + 1, lat: 25, lon: 121 + i * 0.0003 })),
  { type: "way", id: 9, nodes: [1, 2, 3, 4], tags },
] });
const ORIGIN = { lat: 25, lon: 121 };

test("a viaduct railway is imported as raised, with its height marked as assumed", () => {
  for (const bridge of ["yes", "viaduct"]) {
    const [rail] = importScenery(osmWay({ railway: "subway", bridge, layer: "1" }), ORIGIN).railways;
    assert.equal(rail.bridge, true, bridge);
    assert.ok(rail.height_m >= 5, bridge);
    assert.equal(rail.height_assumed, true, bridge);
  }
  const [ground] = importScenery(osmWay({ railway: "rail", bridge: "no" }), ORIGIN).railways;
  assert.equal(ground.bridge, false);
  assert.equal(ground.height_m, 0);
});

test("platforms are not railways, and rails below ground level are not drawn", () => {
  assert.equal(importScenery(osmWay({ railway: "platform" }), ORIGIN).railways.length, 0);
  assert.equal(importScenery(osmWay({ railway: "station" }), ORIGIN).railways.length, 0);
  for (const tags of [{ railway: "subway", layer: "-2" }, { railway: "subway", tunnel: "yes" }]) {
    const scenery = importScenery(osmWay(tags), ORIGIN);
    assert.equal(scenery.railways[0].tunnel, true);
    assert.equal(vertices(scenery).length, 0);
  }
});

test("a raised railway stands on a deck with piers that keep off the roads", () => {
  const railways = [{ kind: "subway", line: [[0, 0], [120, 0]], bridge: true, height_m: 7 }];
  const mesh = vertices({ railways });
  const crown = Math.max(...mesh.map(([, , z]) => z));
  assert.ok(crown > 7 && crown < 8.5, "rails sit at the raised height, below the parapet top");
  assert.ok(mesh.some(([, , z]) => Math.abs(z) < tolerance), "piers reach the ground");
  // Between the piers nothing hangs lower than the underside of the deck.
  const pierX = [...new Set(mesh.filter(([, , z]) => Math.abs(z) < tolerance).map(([x]) => Math.round(x)))];
  assert.ok(pierX.length && pierX.length < 40);
  const positions = [];
  const { solids } = buildScenery({ railways }, { onRoad: () => true });
  for (let i = 0; i < solids.length; i += STRIDE) positions.push(solids[i + 2]);
  assert.ok(Math.min(...positions) > 4.6, "no pier where a road runs below, and the deck clears it");
});

test("a relation whose member ways are missing from the extract does not stop the import", () => {
  const scenery = importScenery({ elements: [{ type: "relation", id: 1, tags: { type: "multipolygon", natural: "water" }, members: [{ type: "way", ref: 9, role: "outer" }] }] }, { lat: 25, lon: 121.3, elevation_m: 0 });
  assert.deepEqual(scenery.water, []);
});

test("sidewalks are raised and stop where they would cross a road", () => {
  const { solids } = buildScenery({ sidewalks: [{ width: 2, line: [[-20, 0], [20, 0]] }] }, { onRoad: (x, y, r) => Math.abs(x) < 4 + r });
  let top = -Infinity;
  for (let i = 0; i < solids.length; i += STRIDE) { top = Math.max(top, solids[i + 2]); assert.ok(Math.abs(solids[i]) >= 4, `x ${solids[i]}`); assert.ok(Math.abs(solids[i + 1]) <= 1.001); }
  assert.ok(Math.abs(top - 0.12) < 1e-6);
});

test("a sidewalk whose middle the road covers keeps the part beyond the road's edge", () => {
  // The road lies on the sidewalk's middle and 0.4 m more along x > 0.
  const { solids } = buildScenery({ sidewalks: [{ width: 2.4, line: [[-20, 0], [20, 0]] }] }, { onRoad: (x, y, r) => x > 0 && y < 0.4 + r });
  const beyond = [];
  for (let i = 0; i < solids.length; i += STRIDE) if (solids[i] > 2) beyond.push([solids[i], solids[i + 1]]);
  assert.ok(Math.max(...beyond.map(([x]) => x)) > 19.9);
  assert.ok(Math.min(...beyond.map(([, y]) => y)) >= 0.39 && Math.max(...beyond.map(([, y]) => y)) > 1.19);
});

test("the kerb of a pavement known to reach it runs along the road's edge without steps", () => {
  const edge = x => -0.4 + x / 40; // the road's edge, slanting
  const { solids } = buildScenery({ sidewalks: [{ width: 2.4, to_kerb: true, line: [[-20, 0], [20, 0]] }] }, { onRoad: (x, y, r) => y < edge(x) + r });
  const low = new Map();
  for (let i = 0; i < solids.length; i += STRIDE) low.set(solids[i], Math.min(solids[i + 1], low.get(solids[i]) ?? 9));
  const off = [...low].filter(([x]) => x > -15 && x < 10).map(([x, y]) => y - edge(x));
  assert.ok(off.length > 20 && Math.min(...off) > -0.001 && Math.max(...off) < 0.011, `${Math.min(...off)} ${Math.max(...off)}`);
});

test("sidewalk and crossing tags are read from the map, with an assumed width marked", () => {
  const nodes = [[25, 121.3], [25.0001, 121.3]].map(([lat, lon], i) => ({ type: "node", id: i + 1, lat, lon }));
  const way = (id, tags) => ({ type: "way", id, nodes: [1, 2], tags });
  const scenery = importScenery({ elements: [...nodes, way(3, { highway: "footway", footway: "sidewalk" }), way(4, { highway: "footway", footway: "sidewalk", width: "4" }),
    way(5, { highway: "footway", footway: "crossing", "crossing:markings": "zebra" }), way(6, { highway: "footway", footway: "crossing", crossing: "unmarked" })] }, { lat: 25, lon: 121.3, elevation_m: 0 });
  assert.deepEqual(scenery.sidewalks.map(({ width, width_assumed }) => [width, width_assumed]), [[2.5, true], [4, false]]);
  assert.deepEqual(scenery.crossings.map(crossing => crossing.zebra), [true, false]);
});

test("a flat-roofed building keeps its mapped height at the parapet and footprint at the wall", () => {
  const footprint = [[0, 0], [12, 0], [12, 10], [0, 10]];
  const { solids } = buildScenery({ buildings: [{ footprint, height: 12, levels: 4, kind: "yes", roof: "flat", variation: 0.9 }] });
  const walls = [];
  for (let i = 0; i < solids.length; i += STRIDE) {
    const code = Math.hypot(solids[i + 3], solids[i + 4], solids[i + 5]) - 1;
    if (Math.floor(code + 1e-4) === 7) walls.push([solids[i], solids[i + 1], solids[i + 2], code]);
  }
  assert.ok(Math.abs(Math.max(...walls.map(v => v[2])) - 12) < 1e-5);
  assert.ok(walls.every(([x, y]) => x >= -1e-5 && x <= 12.00001 && y >= -1e-5 && y <= 10.00001));
});

test("a building keeps one look, and looks follow kind, country, height and tags", () => {
  const look = (building, region = 0, storeys = 4) => wallLook({ variation: 0.3, ...building }, region, storeys);
  assert.deepEqual(look({ kind: "apartments" }), look({ kind: "apartments" }));
  assert(look({ kind: "office" }, 2, 12).layer >= FACADE_BASE);
  assert(look({ kind: "house" }, 1, 2).layer < FACADE_BASE && look({ kind: "house" }, 1, 2).opening === OPENING.sash);
  assert.equal(look({ kind: "retail" }, 0).ground, GROUND.shutter);
  assert.equal(look({ kind: "retail" }, 2).ground, GROUND.glazing);
  assert.equal(look({ kind: "yes" }, 0).ground, GROUND.same);
  assert.equal(look({ kind: "yes", shop: true }, 0).ground, GROUND.shutter);
  assert.equal(look({ kind: "shed" }, 0, 1).opening, OPENING.blank);
  assert.equal(look({ kind: "yes", material: "brick" }, 0).layer, 6);
  // Different buildings do not all look alike.
  const looks = new Set(Array.from({ length: 40 }, (_, i) => wallLook({ kind: "apartments", variation: i / 40 }, 0, 4).colour.join()));
  assert(looks.size >= 4);
});

test("storeys match the map and curved walls are laid out as one run", () => {
  assert.deepEqual(storeyLayout(4, 13.1), { storeys: 4, floorH: 3.275 });
  assert.equal(storeyLayout(15, 47.7).storeys, 15);
  assert.equal(storeyLayout(5, 7).storeys, 3); // never lower than 2.2 m
  const bulge = [[0, 0], [10, 0], [10, 10], [5, 10.4], [0, 10]];
  const runs = wallRuns(bulge);
  assert.equal(runs[2].total, runs[3].total);
  assert.equal(runs[2].from, 0);
  assert(Math.abs(runs[3].from - Math.hypot(5, 0.4)) < 1e-9);
  assert.equal(runs[0].total, 10);
});

test("building parts take their outline's look and hide an outline they cover", () => {
  const origin = { lat: 25, lon: 121.3, elevation_m: 0 }, nodes = [], ways = [];
  const way = (id, tags, ring) => {
    const refs = ring.map(([x, y], i) => { nodes.push({ type: "node", id: id * 10 + i, lat: 25 + y / 111000, lon: 121.3 + x / 100900 }); return id * 10 + i; });
    ways.push({ type: "way", id, tags, nodes: [...refs, refs[0]] });
  };
  way(1, { building: "commercial", "building:levels": "1" }, [[0, 0], [30, 0], [30, 10], [0, 10]]);
  way(2, { "building:part": "yes", "building:levels": "5" }, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  way(3, { "building:part": "yes", "building:levels": "3" }, [[0, 0], [30, 0], [30, 10], [0, 10]]);
  way(4, { building: "yes" }, [[50, 0], [60, 0], [60, 10], [50, 10]]);
  const { buildings } = importScenery({ elements: [...nodes, ...ways] }, origin);
  assert.deepEqual(buildings.map(b => b.id), [2, 3, 4]);
  const [tall, low, other] = buildings;
  assert.equal(tall.kind, "commercial");
  assert.equal(tall.variation, low.variation);
  assert(tall.shop && low.shop); // flats over a commercial outline keep its shop floor
  assert(tall.rank > low.rank && other.rank === undefined);
  const look = b => wallLook(b, 0, b.look_storeys);
  assert.deepEqual(look(tall), look(low));
});

test("every building face carries whole bays and storeys, and nothing is added to the building", () => {
  const footprint = [[0, 0], [20, 0], [20, 10], [0, 10]];
  const building = { footprint, height: 12, levels: 4, kind: "retail", roof: "flat", variation: 0.3 };
  const { solids, walls } = buildScenery({ buildings: [building] });
  assert.equal(walls.length / 8, solids.length / 10);
  let faces = 0;
  for (let i = 0; i < solids.length / 10; i++) {
    const [u, h, bayW, floorH] = walls.subarray(i * 8, i * 8 + 4);
    const [x, y, z] = solids.subarray(i * 10, i * 10 + 3);
    assert(x >= -1e-6 && x <= 20 + 1e-6 && y >= -1e-6 && y <= 10 + 1e-6 && z <= 12 + 1e-6, "no sign board, tank or stair head");
    if (!bayW || walls[i * 8 + 4] === 31) continue;
    faces++;
    const bays = 20 / bayW, short = 10 / bayW;
    assert(Math.abs(bays - Math.round(bays)) < 0.05 || Math.abs(short - Math.round(short)) < 0.05); // walls stand 0.5-6 cm inside
    assert(u >= -0.15 && u <= 20 + 0.15 && h >= -1e-4 && Math.abs(floorH - 2.775) < 1e-4);
  }
  assert.equal(faces, 24);
});

test("no mapped building area is lost under its parts", () => {
  const origin = { lat: 25, lon: 121.3, elevation_m: 0 };
  const build = ways => {
    const nodes = [], elements = [];
    ways.forEach(([tags, [x0, y0, x1, y1]], k) => {
      const refs = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i) => {
        nodes.push({ type: "node", id: k * 10 + i + 1, lat: 25 + y / 111000, lon: 121.3 + x / 100900 }); return k * 10 + i + 1;
      });
      elements.push({ type: "way", id: k + 1, tags, nodes: [...refs, refs[0]] });
    });
    return importScenery({ elements: [...nodes, ...elements] }, origin).buildings;
  };
  const outline = [{ building: "yes", height: "20" }, [0, 0, 12, 10]];
  // Parts over 62 % of the outline: the rest is still there, under the part it meets.
  const half = build([outline, [{ "building:part": "yes", height: "9" }, [0, 0, 7.44, 10]]]);
  assert.deepEqual(half.map(b => b.id), [1, 2]);
  assert(Math.abs(half[0].height - 8.95) < 1e-9 && half[0].levels === 3);
  assert.deepEqual(half.map(b => b.rank), [1, 0]); // the outline behind the part it shares walls with
  // Parts off the ground do not stand in for what is under them; the outline ends where they begin.
  const raised = build([outline, [{ "building:part": "yes", height: "20", min_height: "10" }, [0, 0, 12, 10]]]);
  assert.deepEqual(raised.map(b => b.id), [1, 2]);
  assert.equal(raised[0].height, 20); // nothing stands on the ground here, so the outline is as mapped
  const bridge = build([outline, [{ "building:part": "yes", height: "6" }, [0, 0, 10, 10]], [{ "building:part": "yes", height: "20", min_height: "4" }, [0, 0, 12, 10]]]);
  assert(Math.abs(bridge[0].height - 3.95) < 1e-9);
  // A large building keeps a narrow strip its parts miss, although that is under 2 % of it.
  const big = build([[{ building: "yes", height: "12" }, [0, 0, 100, 60]], [{ "building:part": "yes", height: "12" }, [0, 0, 99, 60]]]);
  assert.deepEqual(big.map(b => b.id), [1, 2]);
  // Filled by its parts: left out, as before.
  assert.deepEqual(build([outline, [{ "building:part": "yes", height: "9" }, [0, 0, 6, 10]], [{ "building:part": "yes", height: "20" }, [6, 0, 12, 10]]]).map(b => b.id), [2, 3]);
  // Pieces that only abut meet without a gap; one over another is set behind it.
  const abut = build([outline, [{ "building:part": "yes", height: "9" }, [0, 0, 6, 10]], [{ "building:part": "yes", height: "20" }, [6, 0, 12, 10]]]);
  assert.deepEqual(abut.map(b => b.rank), [0, 0]);
  assert.deepEqual(bridge.map(b => b.rank), [2, 0, 1]);
  // A small addition leaves the building its own height.
  assert.equal(build([outline, [{ "building:part": "yes", height: "3" }, [0, 0, 2, 2]]])[0].height, 20);
});

// The imported lanes are wider than some mapped streets: a fence or lamp of the map must not stand in one.
test("barriers are left open and lamps out where a road lies", () => {
  const onRoad = x => x > 3 && x < 7;
  const { solids } = buildScenery({ barriers: [{ kind: "wall", line: [[0, 0], [10, 0]] }] }, { onRoad });
  const xs = [];
  for (let i = 0; i < solids.length; i += STRIDE) xs.push(solids[i]);
  assert.ok(Math.min(...xs) < 0.5 && Math.max(...xs) > 9.5);
  assert.ok(xs.every(x => x < 3.3 || x > 6.7), "nothing across the road");
  const { lamps } = sceneryProps({ lamps: [{ position: [5, 0] }, { position: [1, 0] }] }, { blocked: onRoad, nearest: () => null }, 0);
  assert.equal(lamps.length, 3);
});

// One quad across a whole town loses its surface shading (seen on Oxford: flat, blue-white ground).
test("paved ground between buildings is laid in pieces no larger than 40 m", () => {
  const buildings = Array.from({ length: 20 }, (_, i) => ({ footprint: [[i * 40, 0], [i * 40 + 5, 0], [i * 40, 5]], height: 5 }));
  const { flat } = buildScenery({ buildings });
  assert.ok(flat.length);
  for (let i = 0; i < flat.length; i += 3 * STRIDE) {
    const xs = [0, 1, 2].map(k => flat[i + k * STRIDE]);
    assert.ok(Math.max(...xs) - Math.min(...xs) <= 40.001);
  }
});
