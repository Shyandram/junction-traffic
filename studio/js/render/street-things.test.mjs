import assert from "node:assert/strict";
import test from "node:test";
import { streetThings } from "../scenery/street-things.js";
import { Occupancy } from "./props.js";
import { readFile } from "node:fs/promises";
import { lookAt, multiply, ortho, perspective } from "./math.js";
import { builtModel, inPicture, loadStreetAssets, placeStreet, reachOf, treeKind } from "./street-furniture.js";

// Nodes by id at metre positions; ways list node ids.
function map(spec, wayList = []) {
  const nodes = new Map(spec.map(([id, x, y, tags]) => [id, { id, x, y, tags }]));
  const ways = new Map(wayList.map(([id, ids, tags]) => [id, { id, nodes: ids, tags }]));
  return { nodes, ways, point: id => nodes.has(id) ? [nodes.get(id).x, nodes.get(id).y] : null, barriers: [] };
}
const kinds = result => result.things.map(thing => thing.kind);

test("mapped furniture is named; what has no model or no visible form is counted instead", () => {
  const result = streetThings(map([
    [1, 0, 0, { amenity: "bench", backrest: "no" }], [2, 1, 0, { emergency: "fire_hydrant", "fire_hydrant:type": "underground" }],
    [3, 2, 0, { amenity: "telephone", booth: "K6" }], [4, 3, 0, { amenity: "telephone", booth: "KX100" }],
    [5, 4, 0, { highway: "bus_stop", shelter: "yes" }], [6, 4, 0.5, { public_transport: "platform" }],
    [7, 5, 0, { amenity: "waste_basket" }], [8, 6, 0, { natural: "tree", height: "12" }], [9, 7, 0, { barrier: "bollard", material: "wood" }],
    [10, 8, 0, { advertising: "column" }], [11, 9, 0, { amenity: "bench", level: "-1" }],
  ]));
  assert.deepEqual(kinds(result), ["bench_backless", "phone_k6", "bus_stop", "bin", "bollard_wood"]);
  assert.equal(result.things[2].shelter, true);
  assert.deepEqual(result.trees.map(tree => tree.height), [12]);
  assert.deepEqual(result.undrawn, { "underground hydrant (nothing above ground)": 1, "telephone (KX100)": 1, "advertising column": 1, "below ground": 1 });
});

test("a tree row is spaced along its whole length and does not repeat a tree mapped by itself", () => {
  const result = streetThings(map([[1, 0, 0], [2, 10, 0], [3, 20, 0], [4, 14, 0.5, { natural: "tree" }]], [[9, [1, 2, 3], { natural: "tree_row" }]]));
  assert.deepEqual(result.trees.map(tree => Math.round(tree.position[0])), [14, 0, 7]);
});

test("a gate on a mapped wall opens the wall where it stands", () => {
  const spec = map([[1, 0, 0], [2, 5, 0, { barrier: "gate" }], [3, 10, 0], [4, 50, 50, { barrier: "gate" }]], [[9, [1, 2, 3], { barrier: "wall" }]]);
  spec.barriers.push({ id: 9, kind: "wall", line: [[0, 0], [5, 0], [10, 0]] });
  const result = streetThings(spec);
  assert.deepEqual(kinds(result), ["gate"]);
  assert.deepEqual(spec.barriers.map(b => b.line.map(p => +p[0].toFixed(2))), [[0, 4.4], [5.6, 10]]);
  assert.equal(result.undrawn["gate off a wall or fence"], 1);
});

test("nothing stands in a lane, on a mapped crossing or inside a building; a bench faces the road", () => {
  const occupancy = new Occupancy(16);
  occupancy.addSegment([-50, 0], [50, 0], 3.25);
  const things = [[1, "bench", [0, 6]], [2, "bin", [10, 1]], [3, "bin", [20, 6]], [4, "bollard", [30, 6]]].map(([id, kind, position]) => ({ id, kind, position, yaw: null }));
  const { placed, omitted } = placeStreet({ street: { things, canopies: [], undrawn: {}, country: "GB" }, trees: [{ position: [40, 3], height: 9, seed: 0.9 }, { position: [40, 8], height: 9, seed: 0.9 }], // seed 0.9: the generic tree
    crossings: [{ line: [[30, -8], [30, 8]] }], buildings: [{ footprint: [[18, 4], [22, 4], [22, 8], [18, 8]] }] }, occupancy, 2);
  assert.equal(placed.bench.length, 1);
  assert(Math.abs(placed.bench[0].yaw + Math.PI / 2) < 1e-6, "faces -y, the road");
  assert.equal(placed.bench[0].z, 2);
  assert.equal(placed.tree.length, 1);
  assert(Math.abs(placed.tree[0].sz - 9 / 4.827) < 1e-6, "9 m from the 4.827 m model");
  assert.equal(placed.bin, undefined);
  assert.deepEqual(omitted, { "tree in a lane or crossing": 1, "bin in a lane or crossing": 1, "bin inside a building": 1, "bollard in a lane or crossing": 1 });
});

test("a bench mapped beside another faces the same way", () => {
  const occupancy = new Occupancy(16);
  occupancy.addSegment([-50, 0], [50, 0], 3.25);
  occupancy.addSegment([20, -50], [20, 50], 3.25);
  const things = [[1, [10, 8]], [2, [14, 7]], [3, [14.5, 7.4]]].map(([id, position]) => ({ id, kind: "bench", position, yaw: null }));
  const { placed } = placeStreet({ street: { things, canopies: [], undrawn: {} } }, occupancy, 0);
  assert.equal(placed.bench[2].yaw, placed.bench[1].yaw);
});

test("a long mapped shelter roof stands on posts no further apart than 6 m", () => {
  const { placed } = placeStreet({ street: { things: [], undrawn: {}, canopies: [{ id: 2, polygon: [[0, 0], [20, 0], [20, 2], [0, 2], [0, 0]] }] } }, new Occupancy(16), 0);
  assert.equal(placed.canopy_post.length, 10);
});

test("a shelter stands behind its stop, and a roof over a lane is left out", () => {
  const occupancy = new Occupancy(16);
  occupancy.addSegment([-50, 0], [50, 0], 3.25);
  const { placed, omitted } = placeStreet({ street: { things: [{ id: 1, kind: "bus_stop", position: [0, 4], yaw: null, shelter: true }], country: "GB", undrawn: {},
    canopies: [{ id: 2, polygon: [[20, -1], [28, -1], [28, 1], [20, 1], [20, -1]] }] } }, occupancy, 0);
  assert(Math.abs(placed.shelter[0].y - 5) < 1e-6);
  assert.equal(placed.canopy, undefined);
  assert.equal(omitted["shelter roof over a lane"], 1);
});

test("the built models stand on the ground at their real sizes", () => {
  for (const [kind, country, height] of [["phone_k6", "GB", 2.5], ["post_box", "GB", 1.52], ["post_box", "US", 1.2], ["bollard", "GB", 1], ["bin", "GB", 1.08], ["bus_stop", "TW", 2.85]]) {
    const data = builtModel(kind, country), z = [];
    for (let o = 0; o < data.length; o += 11) z.push(data[o + 2]);
    assert(Math.abs(Math.min(...z)) < 1e-3, kind);
    assert(Math.abs(Math.max(...z) - height) < 0.02, `${kind} ${Math.max(...z)}`);
  }
});

test("every part of the baked bench touches the rest", async t => {
  const base = new URL("../../assets/street/", import.meta.url);
  const index = await readFile(new URL("index.json", base), "utf8").catch(() => null);
  if (!index) return t.skip("no model folder (public copy)");
  for (const key of ["bench", "bench_backless"]) {
    const model = JSON.parse(index).models[key], data = new Float32Array((await readFile(new URL(model.file, base))).buffer);
    const boxes = model.near.map(part => [0, 1, 2].map(axis => {
      const v = Array.from({ length: part.count }, (_, i) => data[(part.first + i) * 8 + axis]);
      return [Math.min(...v), Math.max(...v)];
    }));
    const meet = (a, b) => a.every(([low, high], axis) => low <= b[axis][1] + 0.01 && b[axis][0] <= high + 0.01);
    const joined = new Set([0]);
    for (const i of joined) boxes.forEach((box, j) => meet(boxes[i], box) && joined.add(j));
    assert.equal(joined.size, boxes.length, key);
    assert(Math.abs(Math.min(...boxes.map(box => box[2][0]))) < 0.02, `${key} stands on the ground`);
  }
});

test("a tree is drawn at the height asked, whether or not the models have loaded yet", async t => {
  const index = await readFile(new URL("../../assets/street/index.json", import.meta.url), "utf8").catch(() => null);
  if (!index) return t.skip("no model folder (public copy)");
  const models = JSON.parse(index).models;
  const kinds = [{}, { taxon: "Platanus" }, { taxon: "Cinnamomum camphora" }, { taxon: "Roystonea" }, { taxon: "Ficus microcarpa" },
    { taxon: "Terminalia mantaly" }, { taxon: "Cupressus" }, { taxon: "龍柏" }];
  for (const tree of kinds) {
    const { placed } = placeStreet({ trees: [{ ...tree, position: [0, 0], height: 9, seed: 0.9, mapped: true }], street: { things: [], canopies: [], undrawn: {} } }, null, 0);
    const [[kind, [put]]] = Object.entries(placed);
    assert(Math.abs(put.sz * models[kind].height_m - 9) < 0.02, kind);
  }
});

test("on a footway a thing stands a kerb higher; a mapped road without lanes blocks; a stop's shelter is away from the road", () => {
  const scenery = { sidewalks: [{ line: [[-20, 8], [20, 8]], width: 3 }], roads: [{ line: [[-20, 2], [20, 2]], half: 2.75 }],
    street: { canopies: [], undrawn: {}, country: "GB", things: [{ id: 1, kind: "bus_stop", position: [0, 6.6], yaw: null, shelter: true },
      { id: 2, kind: "bin", position: [5, 3], yaw: null }, { id: 3, kind: "bin", position: [5, 12], yaw: null }] } };
  const { placed, omitted } = placeStreet(scenery, null, 1);
  assert(Math.abs(placed.bus_stop[0].z - 1.12) < 1e-6);
  assert.equal(placed.bin.length, 1);
  assert.equal(placed.bin[0].z, 1);
  assert.equal(omitted["bin on a mapped road"], 1);
  assert(Math.abs(placed.shelter[0].y - 7.6) < 1e-6, "the footway beside the stop does not turn it round");
});

// Traffic signs moved to scenery/street-signs.js, which reads the side from the country and the direction (sign tests there).
test("traffic signs are left to the sign layer: neither drawn nor counted as furniture", () => {
  const result = streetThings(map([[1, 0, 0, { traffic_sign: "GB:616" }], [2, 9, 0, { traffic_sign: "GB:951" }]]));
  assert.deepEqual([kinds(result), result.undrawn], [[], {}]);
});

test("without the model folder nothing is loaded and nothing fails", async () => {
  assert.equal(await loadStreetAssets("x", async () => ({ ok: false })), null);
});

test("a tree is the kind the map names, and otherwise one usual in that country", () => {
  const result = streetThings(map([[1, 0, 0, { natural: "tree", "species:en": "London Plane" }], [2, 5, 0, { natural: "tree", leaf_type: "needleleaved" }]]));
  assert.match(treeKind(result.trees[0], "TW", result.trees[0].seed), /^tree_plane/);
  assert.equal(treeKind({ taxon: "Roystonea regia" }, "TW", 0), "tree_palm");
  assert.equal(treeKind({ taxon: "Acer" }, "GB", 0), "tree", "a named kind with no model of its own is not given another's");
  assert.equal(treeKind({}, "TW", 0.6), "tree");
  assert.equal(treeKind({}, null, 0.1), "tree");
});

test("a needleleaved tree is the conifer the map names, else one usual in the country where a published list gives one", () => {
  for (const [tags, kind] of [[{ genus: "Cupressus" }, "tree_cypress"], [{ species: "× Cuprocyparis leylandii" }, "tree_cypress"],
    [{ "species:en": "Leyland cypress" }, "tree_cypress"], [{ "species:zh": "龍柏" }, "tree_kaizuka"], [{ species: "Juniperus chinensis 'Kaizuka'" }, "tree_kaizuka"],
    // Other conifers have no model; the swamp and bald cypresses are deciduous trees of another genus.
    [{ genus: "Pinus" }, "tree"], [{ species: "Cupressus sempervirens" }, "tree"], [{ species: "Taxodium distichum", "species:en": "Bald Cypress" }, "tree"], [{ "species:zh": "落羽杉" }, "tree"]]) {
    const [tree] = streetThings(map([[1, 0, 0, { natural: "tree", leaf_type: "needleleaved", ...tags }]])).trees;
    assert.equal(treeKind(tree, "GB", 0.5), kind, JSON.stringify(tags));
  }
  const [bare] = streetThings(map([[1, 0, 0, { natural: "tree", leaf_type: "needleleaved" }]])).trees;
  // London i-Tree Eco 2014: cypresses are its commonest conifers. Taipei inventory: 龍柏 is its commonest single conifer.
  assert.deepEqual(["GB", "TW", "US", null].map(country => treeKind(bare, country, 0.5)), ["tree_cypress", "tree_kaizuka", "tree", "tree"]);
  const { placed } = placeStreet({ trees: [{ ...bare, position: [0, 0] }], street: { things: [], canopies: [], undrawn: {}, country: "GB" } }, null, 0);
  assert.equal(placed.tree_cypress[0].inferred, true);
});

test("the two conifers have scale-leaf sprays of their own", async t => {
  const base = new URL("../../assets/street/", import.meta.url);
  const index = await readFile(new URL("index.json", base), "utf8").catch(() => null);
  if (!index) return t.skip("no model folder (public copy)");
  const { models } = JSON.parse(index), seen = new Set();
  for (const [kind, shape] of [["tree_cypress", "flat-scale-spray"], ["tree_kaizuka", "twisted-scale-spray"]]) {
    assert.equal(models[kind]?.leaves?.shape, shape, kind);
    for (const level of ["near", "far"]) for (const part of models[kind][level].filter(p => p.cutout)) {
      assert.equal(part.texture, `${kind}_leaves.png`);
      assert(part.lit && part.normal === `${kind}_normal.png`, `${kind} ${level}`);
    }
    seen.add((await readFile(new URL(`${kind}_leaves.png`, base))).toString("base64"));
  }
  assert.equal(seen.size, 2);
});

test("an unmapped height is in the kind's own range; a mapped one is kept", () => {
  const height = (tree, kind) => placeStreet({ trees: [{ position: [0, 0], seed: 0.5, ...tree }], street: { things: [], canopies: [], undrawn: {} } }, null, 0).placed[kind][0].sz;
  assert(Math.abs(height({ height: 11, taxon: "Roystonea" }, "tree_palm") * 12 - 15) < 1e-6);
  assert(Math.abs(height({ height: 11, taxon: "Roystonea", mapped: true }, "tree_palm") * 12 - 11) < 1e-6);
});

test("Taiwan's mapped banyan and Terminalia mantaly are drawn as their own kind, by Latin or Chinese name", () => {
  for (const [tags, kind] of [[{ species: "Ficus microcarpa" }, "tree_banyan"], [{ "species:zh": "榕樹" }, "tree_banyan"],
    [{ species: "Terminalia mantaly" }, "tree_mantaly"], [{ "species:zh": "小葉欖仁" }, "tree_mantaly"],
    // Koelreuteria has no model that reads as the species: the broadleaf.
    [{ genus: "Koelreuteria" }, "tree"], [{ "species:zh": "臺灣欒樹" }, "tree"],
    // Terminalia catappa (欖仁, large leaves) and the fig are other trees: no model of theirs.
    [{ species: "Terminalia catappa" }, "tree"], [{ species: "Ficus carica" }, "tree"], [{ "species:zh": "雀榕" }, "tree"]]) {
    const [tree] = streetThings(map([[1, 0, 0, { natural: "tree", ...tags }]])).trees;
    assert.equal(treeKind(tree, "TW", 0.9), kind, JSON.stringify(tags));
  }
});

test("an unmapped tree in Taiwan follows the shares of Taipei's street tree inventory, and is marked inferred", () => {
  // Wei & Cheng 2022, 87,014 trees (2015-2017): banyan 14.9 %, camphor 9.9 %, Terminalia mantaly 2.9 %; Koelreuteria's 7.7 % has no model and
  // is in the broadleaf's share.
  const counts = {};
  for (let i = 0; i < 1000; i++) { const kind = treeKind({}, "TW", i / 1000); counts[kind] = (counts[kind] ?? 0) + 1; }
  assert.deepEqual(counts, { tree_banyan: 149, tree_camphor: 99, tree_mantaly: 29, tree: 723 });
  const trees = [{ position: [0, 0], height: 9, seed: 0.9 }, { position: [20, 0], height: 9, seed: 0.9, taxon: "Ficus microcarpa" }];
  const { placed } = placeStreet({ trees, street: { things: [], canopies: [], undrawn: {}, country: "TW" } }, null, 0);
  assert.deepEqual([placed.tree[0].inferred, placed.tree_banyan[0].inferred], [true, undefined]);
});

test("each of Taiwan's two trees has leaves of its own shape and size, on its own texture", async t => {
  const base = new URL("../../assets/street/", import.meta.url);
  const index = await readFile(new URL("index.json", base), "utf8").catch(() => null);
  if (!index) return t.skip("no model folder (public copy)");
  const { models } = JSON.parse(index), seen = new Set();
  // Leaf (or leaflet) shape and length as the species have them (m).
  for (const [kind, shape, low, high] of [["tree_banyan", "elliptic", 0.04, 0.08], ["tree_mantaly", "obovate-rosette", 0.03, 0.07]]) {
    const model = models[kind];
    assert.equal(model.leaves?.shape, shape, kind);
    assert(model.leaves.length_m[0] >= low && model.leaves.length_m[1] <= high, `${kind} leaf length`);
    for (const level of ["near", "far"]) for (const part of model[level].filter(p => p.cutout)) {
      assert.equal(part.texture, `${kind}_leaves.png`, `${kind} ${level}`);
      assert(part.lit, `${kind} ${level}: lit as leaves, so that the levels match where they switch`);
      assert.equal(part.normal, `${kind}_normal.png`);
    }
    seen.add((await readFile(new URL(`${kind}_leaves.png`, base))).toString("base64"));
  }
  assert.equal(seen.size, 2);
  assert.equal(models.tree_koelreuteria, undefined, "a model left out is not shipped");
});

test("of the full tree models only those out of the picture are left out, for the view and for the sun's", () => {
  const vertices = new Float32Array([[0, 0, 0], [4, 0, 5], [0, -3, 9], [50, 50, 50]].flatMap(p => [...p, 0, 0, 1, 0, 0])), reach = reachOf(vertices, [{ first: 0, count: 3 }]);
  assert.deepEqual(reach, { out: 4, low: 0, high: 9 });
  const trees = Array.from({ length: 900 }, (_, i) => ({ x: (i % 30) * 6 - 90, y: Math.floor(i / 30) * 6 - 90, z: (i % 7) - 3, sx: 0.8 + (i % 5) * 0.2, sy: 1, sz: 0.7 + (i % 3) * 0.4 }));
  const eye = [5, -8, 2], sun = lookAt([0.4, 0.3, 0.8], [0, 0, 0]);
  for (const picture of [multiply(perspective(0.9, 1.6, 0.1, 500), lookAt(eye, [40, 20, 1])), multiply(ortho(-38, 38, -38, 38, -400, 400), sun)]) {
    const row = (r, p) => picture[r] * p[0] + picture[r + 4] * p[1] + picture[r + 8] * p[2] + picture[r + 12];
    const kept = new Set(inPicture(trees, reach, picture));
    assert(kept.size > 20 && kept.size < 400, `${kept.size} of 900`);
    for (const t of trees) for (let turn = 0; turn < 8; turn++) for (const [out, up] of [[0, 0], [4, 5], [3, 9]]) {
      const p = [t.x + Math.cos(turn) * out * t.sx, t.y + Math.sin(turn) * out * t.sy, t.z + up * t.sz], w = row(3, p);
      if (w > 0 && Math.abs(row(0, p)) <= w && Math.abs(row(1, p)) <= w) assert(kept.has(t), "a tree in the picture was left out");
    }
  }
});
