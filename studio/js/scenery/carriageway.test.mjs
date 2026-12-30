// The mapped carriageway on made-up streets: a straight road along +x, 60 m long, in London unless said otherwise.
import assert from "node:assert/strict";
import test from "node:test";
import { layCarriageway, sideUse, withoutStubs } from "./carriageway.js";
import { buildScenery as readOsm } from "./osm-scenery.js";
import { buildScene } from "../render/scene-builder.js";
import { buildScenery } from "../render/scenery.js";
import { MATERIAL, STRIDE } from "../render/geometry.js";

const GB = { coordinate_frame: { origin: { lat: 51.52, lon: -0.13 } }, import_metadata: { driving_side: "left" }, lanes: [] };
const line = (y, x0 = 0, x1 = 60) => [[x0, y], [x1, y]];
const street = (tags = {}, extra = {}) => ({ id: 1, line: line(0), nodes: [1, 2], tags: { highway: "residential", ...tags }, ...extra });
const data = (streets, more = {}) => ({ streets, kerbs: [], kerbNodes: [], footways: [], buildings: [], obstacles: [], areas: [], turning: [], rails: [], ...more });
const laid = (d, map = GB, geometries = new Map()) => layCarriageway(d, map, geometries);
// Half widths at the middle of the first road: [left, right].
const halves = out => { const road = out.roads[0], i = road.left.length >> 1; return [road.left[i][1], -road.right[i][1]].map(v => Math.round(v * 100) / 100); };
const lane = (y, width = 3.25) => ({ map: { ...GB, lanes: [{ id: "a", source_way_id: 1 }] }, geometries: new Map([["a", { center: line(y).map(p => [...p, 0]), width }]]) });
const footways = y => [{ line: line(y), width: 2.5 }, { line: line(-y), width: 2.5 }];

test("each side takes kerb, then width tag, then footway, then lane count, then the road class", () => {
  const width = tags => halves(laid(data([street(tags)], { footways: footways(6) })));
  assert.deepEqual(halves(laid(data([street()], { kerbs: [line(3.5), line(-4)], footways: footways(6) }))), [3.5, 4]);
  assert.deepEqual(width({ width: "7.2" }), [3.6, 3.6]);
  assert.deepEqual(width({}), [4.75, 4.75], "footway centre 6 m off, 2.5 m wide");
  assert.deepEqual(halves(laid(data([street({ lanes: "2" })]))), [3, 3]);
  const out = laid(data([street()]));
  assert.deepEqual(halves(out), [2.75, 2.75]);
  assert.equal(out.stats.class, 60);
});

test("a kerb node measures its side, a footway the map denies does not, and another road ends the look", () => {
  assert.deepEqual(halves(laid(data([street()], { kerbNodes: [[29, 3.8], [31, -3.8]] }))), [3.8, 3.8]);
  assert.deepEqual(halves(laid(data([street({ "sidewalk:left": "no" })], { footways: footways(6) }))), [2.75, 4.75]);
  const other = { id: 2, line: line(5), nodes: [3, 4], tags: { highway: "residential" } };
  assert.deepEqual(halves(laid(data([street(), other], { footways: [{ line: line(9), width: 2.5 }] }))), [2.75, 2.75]);
});

test("never narrower than the simulated lanes, never into a building or past a mapped tree", () => {
  const { map, geometries } = lane(2);
  assert.deepEqual(halves(laid(data([street({ width: "5" })]), map, geometries)), [3.63, 2.5]);
  assert.deepEqual(halves(laid(data([street()], { buildings: [{ footprint: [[0, 2], [60, 2], [60, 9], [0, 9]] }] }))), [1.8, 2.75]);
  const trees = Array.from({ length: 13 }, (_, i) => [i * 5, 3.5]);
  assert.deepEqual(halves(laid(data([street()], { footways: footways(7), obstacles: trees }))), [3.15, 5.75]);
});

test("a cycle track takes no road kerb; a US footway behind a verge does not widen the street past its class", () => {
  assert.deepEqual(halves(laid(data([street({ highway: "cycleway" })], { kerbs: [line(4)] }))), [1, 1]);
  const chicago = { coordinate_frame: { origin: { lat: 41.86, lon: -87.66 } }, lanes: [] };
  assert.deepEqual(halves(laid(data([street()], { footways: footways(8) }), chicago)), [5, 5]);
  assert.deepEqual(halves(laid(data([street()]), chicago)), [4.5, 4.5]);
});

test("a shelter beside the road keeps its own depth", () => {
  const trees = Array.from({ length: 13 }, (_, i) => [i * 5, 4.5, 1.2]);
  assert.equal(halves(laid(data([street()], { footways: footways(7), obstacles: trees })))[0], 3.3);
});

test("a raised lane's road is left to its structure; a bridge over another road is not painted on it", () => {
  const { map, geometries } = lane(0);
  geometries.get("a").center = [[0, 0, 4], [60, 0, 4]];
  assert.equal(laid(data([street()]), map, geometries).roads.length, 0);
  const under = { id: 2, line: [[30, -20], [30, 20]], nodes: [3, 4], tags: { highway: "primary" } };
  const out = laid(data([street({ bridge: "yes", layer: "1" }), under]));
  assert.deepEqual(out.roads.map(r => r.id), [2]);
  assert.equal(out.skipped["bridge over a road or railway"], 1);
  assert.equal(laid(data([street({ tunnel: "yes" })])).roads.length, 0);
});

test("surfaces follow the surface tag and the class", () => {
  const kinds = [{ surface: "sett" }, { highway: "pedestrian" }, { highway: "track" }, { highway: "service" }, { surface: "concrete" }]
    .map(tags => laid(data([street(tags)])).roads[0].surface);
  assert.deepEqual(kinds, ["sett", "paving", "gravel", "asphalt", "concrete"]);
  assert.equal(laid(data([street({ highway: "footway" })])).roads.length, 0);
});

test("a centre line only where the map gives lanes and the country paints one", () => {
  const paint = (tags, map = GB) => laid(data([street(tags)]), map).paint.filter(p => p.points.every(q => Math.abs(q[1]) < 0.2)).length;
  assert.equal(paint({}), 0);
  assert.equal(paint({ lanes: "2", lane_markings: "no" }), 0);
  assert.equal(paint({ lanes: "2", oneway: "yes" }), 0);
  assert.ok(paint({ lanes: "2" }) >= 9, "diagram 1008: 2 m marks, 4 m gaps");
  const chicago = { coordinate_frame: { origin: { lat: 41.86, lon: -87.66 } }, lanes: [] };
  assert.equal(paint({ lanes: "2" }, chicago), 0, "a US local street has none");
});

test("cycle tags: sides, contraflow, type and buffer", () => {
  assert.deepEqual(sideUse({ oneway: "yes", "cycleway:right": "lane", "cycleway:right:oneway": "-1" }, "right", true).cycle,
    { width: 1.5, mandatory: true, forward: false, buffer: 0 });
  assert.equal(sideUse({ oneway: "yes", cycleway: "lane" }, "right", true).cycle, undefined, "the kerb side of a one-way road in Britain is the left");
  assert.equal(sideUse({ oneway: "yes", cycleway: "lane" }, "left", true).cycle.forward, true);
  assert.equal(sideUse({ "cycleway:both": "lane", "cycleway:both:lane": "advisory", "cycleway:left:width": "1.25" }, "left", true).cycle.width, 1.25);
  assert.equal(sideUse({ "cycleway:right": "lane", "cycleway:right:buffer": "yes" }, "right", false).cycle.buffer, 0.6);
  assert.deepEqual(sideUse({ "parking:left": "lane", "parking:left:orientation": "diagonal" }, "left", false), { parking: 4.5, bays: false });
});

test("a cycle lane is painted beyond the simulated lanes where it fits, and listed where it does not", () => {
  const { map, geometries } = lane(-1.625);
  const tags = { "cycleway:left": "lane", "cycleway:left:lane": "advisory", lanes: "1", oneway: "yes" };
  const fits = laid(data([street(tags)], { footways: footways(5) }), map, geometries);
  const painted = fits.paint.filter(p => p.points.every(q => q[1] > 0));
  assert.ok(painted.length > 10);
  assert.ok(painted.every(p => p.points.every(q => q[1] > 2 && q[1] < 3.8)), "between 1.5 m inside the kerb at 3.75 m and the kerb");
  const tight = laid(data([street(tags)], { kerbs: [line(1.3), line(-3.3)] }), map, geometries);
  assert.equal(tight.paint.length, 0);
  assert.deepEqual(tight.unplaced.map(u => u.kind), ["cycle_lane"]);
});

test("kerbs stand where the map has one, stop at a road mouth and give way to a drawn footway", () => {
  const out = laid(data([street({ sidewalk: "both" })]));
  assert.equal(out.kerbs.length, 2);
  assert.equal(laid(data([street()])).kerbs.length, 0);
  assert.equal(laid(data([street()], { footways: footways(4) })).kerbs.length, 0, "the footway has its own kerb");
  const cross = { id: 2, line: [[30, -20], [30, 0]], nodes: [3, 4], tags: { highway: "residential" } };
  assert.equal(laid(data([street({ sidewalk: "both" }), cross])).kerbs.length, 3, "the side road's side is open");
});

test("the surroundings reader hands the carriageway its roads, kerbs and things", () => {
  const origin = { lat: 51.52, lon: -0.13 };
  const node = (id, dx, dy, tags) => ({ type: "node", id, lat: origin.lat + dy / 111270, lon: origin.lon + dx / 69400, tags });
  const out = readOsm({ elements: [node(1, 0, 0), node(2, 40, 0), node(3, 0, 4), node(4, 40, 4), node(5, 20, -3, { barrier: "kerb" }), node(6, 40, 0, { highway: "turning_circle" }),
    node(7, 10, 5, { natural: "tree" }), node(8, 30, 5, { highway: "bus_stop" }),
    { type: "way", id: 10, nodes: [1, 2], tags: { highway: "residential" } }, { type: "way", id: 11, nodes: [3, 4], tags: { barrier: "kerb" } }] }, origin, { country: "GB" }).road_data;
  assert.deepEqual(out.streets.map(w => w.id), [10]);
  assert.equal(out.kerbs.length, 1);
  assert.equal(out.kerbNodes.length, 1);
  assert.equal(out.obstacles.length, 2);
  assert.ok(out.obstacles.some(o => o[2] > 0.5), "a stop holds the road back on its own");
  assert.equal(out.turning.length, 1);
});

const scene = map => ({ map: { ...map, movements: [], stop_lines: [], signals: [] }, agents: [] });
const asphalt = mesh => {
  const ys = [];
  for (let o = 0; o < mesh.length; o += STRIDE) if (Math.round(Math.hypot(mesh[o + 3], mesh[o + 4], mesh[o + 5]) - 1) === MATERIAL.asphalt) ys.push(mesh[o + 1]);
  return [Math.min(...ys), Math.max(...ys)].map(v => Math.round(v * 100) / 100);
};

test("the drawn scene: asphalt kerb to kerb, a zebra that reaches both kerbs, footways kept beside it", () => {
  const map = { ...GB, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, -1.625, 0], [60, -1.625, 0]], width_m: 3.25 }] };
  const d = data([street()], { footways: footways(6) });
  const built = buildScene(scene(map), { streets: d, crossings: [{ line: [[30, -6], [30, 6]], zebra: true, style: "zebra" }] });
  const bars = built.zebras.flatMap(z => z.bars.flat()).map(p => p[1]);
  assert.ok(Math.min(...bars) < -3.5 && Math.max(...bars) > 3.5, `bars ${Math.min(...bars)} to ${Math.max(...bars)}`);
  const drawn = buildScenery({ sidewalks: d.footways }, { groundZ: -0.02, carriageway: built.carriageway, onRoad: () => false });
  assert.deepEqual(asphalt(drawn.flat), [-4.75, 4.75]);
  assert.equal(drawn.counts.sidewalks, 2);
  assert.ok(drawn.solids.length > 0, "footways beside the carriageway stay");
  const across = buildScenery({ sidewalks: [{ line: line(0), width: 2.5 }] }, { groundZ: -0.02, carriageway: built.carriageway });
  assert.equal(across.solids.length, 0, "a footway mapped along the carriageway is not raised in it");
});

test("the simulated map is untouched", () => {
  const map = { ...GB, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, 0, 0], [60, 0, 0]], width_m: 3.25 }] };
  const before = JSON.stringify(map);
  const built = buildScene(scene(map), { streets: data([street()]) });
  assert.equal(JSON.stringify(map), before);
  assert.deepEqual(built.geometries.get("a"), buildScene(scene(map)).geometries.get("a"));
});

test("a width that changes tapers, so that no edge or kerb runs across the road", () => {
  const out = laid(data([street({ sidewalk: "both" })], { kerbs: [[[0, 3], [20, 3]], [[20, 6], [40, 6]]] }));
  const road = out.roads[0];
  road.left.slice(1).forEach((p, i) => assert.ok(Math.abs(p[1] - road.left[i][1]) <= 0.36 * (p[0] - road.left[i][0]) + 1e-6, `${p[0]}: ${road.left[i][1]} to ${p[1]}`));
});

test("shared-lane symbols of the two directions do not lie on each other on a narrow path", () => {
  const out = laid(data([street({ highway: "service", "cycleway:both": "shared_lane" })]));
  const middles = out.paint.map(p => p.points[0]);
  const left = middles.filter(p => p[1] > 0.3).map(p => p[0]), right = middles.filter(p => p[1] < -0.3).map(p => p[0]);
  assert.ok(Math.max(...left) < Math.min(...right) || Math.max(...right) < Math.min(...left));
});

test("a stop sign stands at the kerb of the drawn carriageway, a mini roundabout lies on the ground, an island stands up", () => {
  // Sydney: where the sign layer (sign-places.js) draws the signs, the scene draws none.
  const map = { ...GB, coordinate_frame: { origin: { lat: -33.87, lon: 151.21 } }, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, -1.625, 0], [60, -1.625, 0]], width_m: 3.25 }],
    stop_lines: [{ id: "s", lane_id: "a", line_m: [[50, 0, 0], [50, -3.25, 0]] }], stop_controls: [{ stop_line_id: "s" }] };
  const d = data([street()], { footways: footways(6) });
  const posts = built => { const out = []; for (let o = 0; o < built.opaque.length; o += STRIDE) if (built.opaque[o + 2] > 1.5) out.push(built.opaque[o + 1]); return Math.min(...out.map(Math.abs)); };
  const full = { map: { movements: [], signals: [], ...map }, agents: [] };
  assert.ok(posts(buildScene(full, { streets: d })) > 4.75, `post at ${posts(buildScene(full, { streets: d }))}`);
  const low = { ...full, map: { ...full.map, lanes: [...map.lanes, { id: "b", road_class: "bridge", centerline_m: [[200, 0, -2], [260, 0, -2]] }] } };
  const mini = buildScene(low, { marks: { mini_roundabout: [[20, 30]] } });
  const disc = mini.street.polygons.flatMap(p => p.points).filter(p => Math.hypot(p[0] - 20, p[1] - 30) < 4);
  assert.ok(disc.length > 10 && disc.every(p => Math.abs(p[2] - mini.groundZ) < 0.05));
  const island = buildScenery({}, { carriageway: { roads: [], discs: [], paint: [], kerbs: [], areas: [{ polygon: [[0, 0], [10, 0], [10, 1], [0, 1]], surface: "paving", island: true }] } });
  assert.ok(island.solids.length > 0);
});

test("a kerb node does not take the road into the mapped footway beside it", () => {
  assert.deepEqual(halves(laid(data([street()], { kerbNodes: [[30, 6.1]], footways: [{ line: line(5.3), width: 2 }] }))), [4.3, 2.75]);
});

test("a stop sign whose kerbside is all road, beside a wide cross street, steps back along its own road", () => {
  // Sydney: where the signs are drawn by the sign layer (sign-places.js) the scene draws none.
  const map = { ...GB, coordinate_frame: { origin: { lat: -33.87, lon: 151.21 } }, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, -1.625, 0], [60, -1.625, 0]], width_m: 3.25 }],
    stop_lines: [{ id: "s", lane_id: "a", line_m: [[50, 0, 0], [50, -3.25, 0]] }], stop_controls: [{ stop_line_id: "s" }] };
  const cross = { id: 2, line: [[53, -30], [53, 30]], nodes: [3, 4], tags: { highway: "residential", width: "10" } };
  const built = buildScene({ map: { movements: [], signals: [], ...map }, agents: [] }, { streets: data([street({ width: "8" }), cross]) });
  const post = [];
  for (let o = 0; o < built.opaque.length; o += STRIDE) if (built.opaque[o + 2] > 2.19 && built.opaque[o + 2] < 2.21) post.push([built.opaque[o], built.opaque[o + 1]]);
  const [x, y] = post[0];
  assert.ok(y < -4 && y > -7 && x < 48, `post at ${x}, ${y}`);
});

test("a disc that closes a bend lies under the roads, not on them", () => {
  const road = { highway: "residential", surface: "asphalt", left: [[0, 3], [10, 3]], right: [[0, -3], [10, -3]], centre: [[0, 0], [10, 0]] };
  const last = discs => {
    const { flat } = buildScenery({}, { carriageway: { roads: [road], discs, areas: [], paint: [], kerbs: [] } });
    return Array.from(flat.slice(flat.length - STRIDE + 6, flat.length - STRIDE + 9)).join();
  };
  assert.equal(last([{ x: 0, y: 0, r: 2, surface: "gravel" }]), last([]));
});

test("the source says what set the width: a footway that binds a kerb node or a tag is named", () => {
  const out = laid(data([street({ width: "14" })], { kerbNodes: [[30, -3.8]], footways: footways(6) }));
  assert.deepEqual(out.roads[0].sources[out.roads[0].sources.length >> 1], ["footway", "kerb"]);
});

test("one post or tree alone does not pinch the road; a row of them does", () => {
  assert.equal(halves(laid(data([street()], { footways: footways(7), obstacles: [[30, 3.5]] })))[0], 5.75);
  assert.equal(halves(laid(data([street()], { footways: footways(7), obstacles: [[30, 3.5], [38, 3.5]] })))[0], 3.15);
});

test("an island a lane merely clips still stands; a mini-roundabout has asphalt under it", () => {
  const areas = [{ polygon: [[0, 1.2], [10, 1.2], [10, 2.4], [0, 2.4]], surface: "paving", island: true }];
  const built = buildScenery({}, { carriageway: { roads: [], discs: [], paint: [], kerbs: [], areas }, onRoad: (x, y, radius) => y < 1.4 + radius });
  assert.ok(built.solids.length > 0);
  const out = laid(data([street()], { minis: [[30, 0]] }));
  assert.ok(out.discs.some(d => d.x === 30 && d.r >= 3 && d.surface === "asphalt"));
});

test("the corner where service roads meet has the service road's colour", () => {
  const out = laid(data([street({ highway: "service" }), { id: 2, line: [[60, 0], [60, 30]], nodes: [2, 3], tags: { highway: "service" } }]));
  assert.equal(out.joins[0].highway, "service");
});

test("a lone shelter or stop still keeps its place", () => {
  assert.equal(halves(laid(data([street()], { footways: footways(7), obstacles: [[30, 4.5, 1.2]] })))[0], 3.3);
});

test("no kerb is drawn across a simulated lane or junction path", () => {
  const map = { ...GB, movements: [{ path_m: Array.from({ length: 41 }, (_, i) => [30, i / 2 - 10, 0]) }] };
  const out = laid(data([street({ sidewalk: "both" })]), map);
  const points = out.kerbs.flatMap(k => k.inner);
  assert.ok(points.length > 10 && points.every(p => Math.abs(p[0] - 30) >= 1.5));
});

test("a width the assumed US verge limit sets counts as assumed, not as measured from the footway", () => {
  const chicago = { coordinate_frame: { origin: { lat: 41.86, lon: -87.66 } }, lanes: [] };
  const sources = laid(data([street()], { footways: footways(8) }), chicago).roads[0].sources;
  assert.deepEqual(sources[sources.length >> 1], ["class", "class"]);
});

const way = (id, nodes, points, tags = {}) => ({ id, nodes, line: points, tags: { highway: "residential", ...tags } });

test("the outer corner of a bend is filled to the road's own width, whatever cycle track ends on the same node", () => {
  const out = laid(data([way(1, [1, 2], [[-30, 0], [0, 0]]), way(2, [2, 3], [[0, 0], [0, 30]]), way(3, [2, 4], [[0, 0], [20, -20]], { highway: "cycleway" })]));
  assert.ok(out.contains([1.8, -1.8]));
  assert.ok(out.joins.some(j => j.surface === "asphalt" && j.points.some(p => Math.hypot(p[0] - 1.94, p[1] + 1.94) < 0.5)));
});

test("where one way runs on into a wider one the width runs out over the taper, with no step", () => {
  const out = laid(data([way(1, [1, 2], [[-30, 0], [0, 0]], { width: "10" }), way(2, [3, 2], [[30, 0], [0, 0]], { width: "6" })]));
  const [a, b] = out.roads;
  assert.ok(Math.abs(a.left.at(-1)[1] - 3) < 0.05 && Math.abs(a.right.at(-1)[1] + 3) < 0.05);
  assert.ok(Math.abs(Math.abs(b.left.at(-1)[1]) - 3) < 0.05);
  assert.ok(a.left.at(-2)[1] < 3.8);
});

test("nothing is laid over the open ramp of an underpass", () => {
  const hole = [[20, 2], [40, 2], [40, 8], [20, 8]], over = [[20, -6], [40, -6], [40, -5.5], [20, -5.5]];
  const out = layCarriageway(data([street()], { kerbs: [line(5)], footways: footways(6) }), GB, new Map(), { holes: [hole, over] });
  for (const p of [[30, 2.5], [30, 4], [30, -5.8]]) assert.ok(!out.contains(p), String(p));
  assert.ok(out.kerbs.every(kerb => kerb.inner.every(([x, y]) => !(x > 20 && x < 40 && y > 2.05 && y < 8))));
  const across = layCarriageway(data([street()]), GB, new Map(), { holes: [[[25, -5], [35, -5], [35, 5], [25, 5]]] });
  assert.ok(!across.contains([30, 0]) && across.contains([10, 0]));
});

test("a bridge over mapped water stands on a deck with parapets, whether or not a lane runs on it", () => {
  const bridge = street({ bridge: "yes", layer: "1" }), pond = { polygon: [[20, -10], [40, -10], [40, 10], [20, 10]] };
  const out = laid(data([bridge], { water: [pond] })), [deck] = out.decks;
  assert.ok(out.contains([30, 0]) && out.decks.length === 1);
  // No mapped outline: a parapet just outside each edge of the road, along the whole bridge way.
  for (const rail of deck.rails) assert.ok(Math.abs(rail[0][1]) > 2.75 && rail[0][0] < 0.1 && rail.at(-1)[0] > 59.9, JSON.stringify(rail[0]));
  assert.equal(deck.rails.length, 2);
  // A mapped man_made=bridge outline is the deck: parapets on its sides along the road, none across its ends.
  const outline = [[18, -8], [42, -8], [42, 8], [18, 8]];
  const [mapped] = laid(data([bridge], { water: [pond], bridges: [outline] })).decks;
  assert.deepEqual(mapped.polygon, outline);
  assert.deepEqual(mapped.rails.toSorted((a, b) => a[0][1] - b[0][1]), [[[18, -8], [42, -8]], [[42, 8], [18, 8]]]);
  // Dry ground needs none; a foot or cycle bridge has no structure drawn and stays off the water.
  assert.equal(laid(data([street()], { water: [pond] })).decks.length, 0);
  assert.ok(!laid(data([street({ highway: "cycleway", bridge: "yes" })], { water: [pond] })).contains([30, 0]));
});

test("at a node a measured width outranks an assumed one, which runs out from it", () => {
  const out = laid(data([way(1, [1, 2], [[-30, 0], [0, 0]], { width: "10" }), way(2, [2, 3], [[0, 0], [30, 0]])]));
  const [a, b] = out.roads;
  assert.ok(Math.abs(a.left.at(-1)[1] - 5) < 0.05, "the measured road is not pinched");
  assert.ok(Math.abs(b.left[0][1] - 5) < 0.05 && b.left[1][1] > 4 && b.left.at(-1)[1] < 2.8);
});

test("a bridge's piers stand off a mapped road no lane runs on, as off the simulated ones", () => {
  const map = { ...GB, movements: [], signals: [], lanes: [{ id: "a", road_class: "bridge", centerline_m: [[0, 0, 6], [120, 0, 6]], width_m: 3.25 }] };
  const cross = way(1, [1, 2], [[28, -30], [28, 30]], { highway: "service", width: "12" });
  const built = buildScene({ map, agents: [] }, { streets: data([cross]) });
  assert.ok(built.piers.piers.length >= 3);
  for (const pier of built.piers.piers) for (const [x] of pier.columns) assert.ok(Math.abs(x - 28) > 6 + 0.67, `column at ${x} in the road`);
});

test("a road through a building passage is drawn, and the building does not pinch it", () => {
  const out = laid(data([street({ tunnel: "building_passage", width: "6" })], { buildings: [{ footprint: [[20, -2], [40, -2], [40, 8], [20, 8]] }] }));
  assert.ok(out.contains([30, 2.5]) && out.contains([30, -2.5]));
});

test("a kerb node, a dropped kerb at one spot, is not carried along the street", () => {
  const left = more => { const out = laid(data([street()], { kerbNodes: [[4, 6]], ...more })); return x => out.roads[0].left.find(p => Math.abs(p[0] - x) < 0.01)[1]; };
  const at = left({});
  assert.ok(Math.abs(at(4) - 6) < 0.05 && Math.abs(at(30) - 2.75) < 0.05, `${at(4)} ${at(30)}`);
  // Where a footway is mapped along the street, a node farther out than it (a corner curve) does not widen the road.
  assert.ok(Math.abs(left({ footways: footways(6) })(4) - 4.75) < 0.05);
});

test("the far side of a T keeps one width past the side street's mouth", () => {
  const out = laid(data([way(1, [1, 2], [[-30, 0], [0, 0]], { width: "10" }), way(2, [2, 3], [[0, 0], [30, 0]]), way(3, [2, 4], [[0, 0], [0, 30]])]));
  assert.ok(out.contains([1, -3.5]) && out.contains([-1, -3.5]));
});

test("the drawn surfaces are cut at the edge of an underpass's open ramp", () => {
  const road = { id: 1, highway: "residential", surface: "asphalt", left: [[0, 3], [20, 3]], right: [[0, -3], [20, -3]], centre: [[0, 0], [20, 0]] };
  const hole = [[5, -1], [12, -1], [12, 2], [5, 2]];
  const { flat } = buildScenery({}, { carriageway: { roads: [road], discs: [], paint: [], kerbs: [], areas: [] }, trenches: [hole] });
  const covered = p => { for (let o = 0; o < flat.length; o += 3 * STRIDE) {
    const t = [0, 1, 2].map(k => [flat[o + k * STRIDE], flat[o + k * STRIDE + 1]]);
    const side = t.map((a, i) => { const b = t[(i + 1) % 3]; return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); });
    if (side.every(v => v > 1e-6) || side.every(v => v < -1e-6)) return true;
  } return false; };
  for (const p of [[6, 0], [8.3, 1.4], [11, -0.6]]) assert.ok(!covered(p), `drawn over the ramp at ${p}`);
  for (const p of [[2.3, 0.4], [8.3, -2.2], [15.7, 1.1]]) assert.ok(covered(p), `road missing at ${p}`);
});

test("no kerb stands on a junction path that gives no width, taken as wide as it is drawn", () => {
  const map = { ...GB, movements: [{ id: "m", path_m: [[20, 1.3, 0], [40, 1.3, 0]] }] };
  const out = laid(data([street({ "sidewalk": "both" })]), map);
  assert.ok(out.kerbs.length);
  assert.ok(out.kerbs.every(kerb => kerb.inner.every(([x, y]) => !(y > 0 && x > 22 && x < 38))));
});

test("a signal post holds back only an assumed edge, and only beside simulated lanes", () => {
  const post = (y, more) => data([street()], { obstacles: [[30, y, 1.6, "post"]], ...more });
  const { map, geometries } = lane(0);
  assert.deepEqual(halves(laid(post(3.5), map, geometries)), [1.9, 2.75]);
  assert.deepEqual(halves(laid(post(3.5))), [2.75, 2.75], "no lane runs here: the post stands on the road and must move");
  assert.deepEqual(halves(laid(post(1), map, geometries)), [2.75, 2.75], "a post inside the lane is not a kerb");
  assert.deepEqual(halves(laid(post(3.5, { footways: footways(6) }), map, geometries)), [4.75, 4.75], "a measured width holds");
});

test("the strips say segment by segment whether a lane runs there", () => {
  const { map, geometries } = lane(0);
  geometries.get("a").center = [[0, 0, 0], [30, 0, 0]];
  const strips = laid(data([street()]), map, geometries).strips;
  assert.deepEqual(strips.map(s => s.simulated), [true, false]);
  assert.ok(strips[1].path[0][0] >= 30 && strips[1].path.at(-1)[0] === 60);
});

test("a cycle track leaving from a node of the road does not pinch the road there", () => {
  const track = { id: 2, line: [[30, 0], [32, 0.3], [60, 3]], nodes: [9, 3], tags: { highway: "cycleway" } };
  const parts = [street({}, { line: line(0, 0, 30), nodes: [1, 9] }), street({}, { id: 3, line: line(0, 30, 60), nodes: [9, 4] }), track];
  assert.equal(laid(data(parts)).roads[0].left.at(-1)[1], 2.75);
});

// Measured at the roundabout of place-oxford-the-plain: a mouth leaves pieces of kerb of 0.4 to 2.8 m standing on their own.
test("a short piece of kerb on its own is not drawn; one that carries on from another is", () => {
  const run = (...xs) => ({ inner: xs.map(x => [x, 0]), outer: xs.map(x => [x, 0.16]) });
  const long = run(0, 2, 4, 6), carries = run(6.3, 8), stub = run(20, 20.4), pair = run(30, 32, 32.8), tail = run(40, 42), head = run(42.5, 44.5);
  assert.deepEqual(withoutStubs([long, carries, stub, pair, tail, head]), [long, carries, tail, head]);
});

// Two one-way carriageways with ground between them, as at Broadway in Hammersmith: traffic keeps left, so each has the
// island on its right. Way 1 runs east at y = 9, way 2 west at y = 0.
const pair = (tags = {}, other = tags) => [{ id: 1, line: line(9), nodes: [1, 2], tags: { highway: "primary", oneway: "yes", name: "Broadway", ...tags } },
  { id: 2, line: [[60, 0], [0, 0]], nodes: [3, 4], tags: { highway: "primary", oneway: "yes", name: "Broadway", ...other } }];
const kerbY = out => [...new Set(out.kerbs.map(k => Math.round(k.inner[1][1] * 10) / 10))].sort((a, b) => a - b);

test("the two halves of a divided road are kerbed where they face each other, so the ground between reads as an island", () => {
  assert.equal(kerbY(laid(data(pair({ dual_carriageway: "yes" })))).length, 2, "one kerb on each side of the island");
  for (const y of kerbY(laid(data(pair({ dual_carriageway: "yes" }))))) assert.ok(y > 1 && y < 8, `${y} is on the island's side`);
  assert.equal(kerbY(laid(data(pair()))).length, 2, "two one-ways of one name running opposite, untagged");
  assert.deepEqual(kerbY(laid(data(pair({}, { name: "Other Street" })))), [], "two streets that only run side by side");
  assert.deepEqual(kerbY(laid(data([street({ oneway: "yes" })]))), [], "an ordinary one-way street");
});

// What a build adds where one thing is given to it: the vertices of the second buffer that the first does not have.
const added = (without, with_) => {
  const key = (b, o) => `${b[o].toFixed(2)},${b[o + 1].toFixed(2)},${b[o + 2].toFixed(3)}`, seen = new Set(), out = [];
  for (let o = 0; o < without.length; o += STRIDE) seen.add(key(without, o));
  for (let o = 0; o < with_.length; o += STRIDE) if (!seen.has(key(with_, o))) out.push([with_[o], with_[o + 1], with_[o + 2]]);
  return out;
};

test("a walking path drawn as flat paving stops at the kerb of a mapped road", () => {
  const map = { ...GB, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, -1.625, 0], [60, -1.625, 0]], width_m: 3.25 }] };
  const network = { nodes: [], links: [{ id: "w", from_node_id: "n", to_node_id: "m", path_m: Array.from({ length: 41 }, (_, i) => [30, i / 2 - 10, 0]) }] };
  const streets = () => data([street({ width: "8" })]);
  const paved = added(buildScene(scene(map), { streets: streets() }).opaque, buildScene(scene({ ...map, pedestrian_network: network }), { streets: streets() }).opaque);
  assert.ok(paved.some(p => p[1] > 8) && paved.some(p => p[1] < -8), "the path is still drawn off the road");
  const on = paved.filter(p => Math.abs(p[0] - 30) < 2 && Math.abs(p[1]) < 4);
  assert.deepEqual(on, [], "no paving across the carriageway");
});

test("no walking band is drawn over a traffic island the road closes in: the island is one outline", () => {
  const road = (id, a, b) => ({ id, line: [a, b], nodes: [2 * id, 2 * id + 1], tags: { highway: "residential", width: "6" } });
  const streets = () => data([road(1, [0, 0], [60, 0]), road(2, [0, 14], [60, 14]), road(3, [22, -5], [22, 19]), road(4, [38, -5], [38, 19])]);
  const map = { ...GB, lanes: [{ id: "a", source_way_id: 1, centerline_m: [[0, 0, 0], [60, 0, 0]], width_m: 3.25 }] };
  const network = { nodes: [], links: [{ id: "w", from_node_id: "n", to_node_id: "m", path_m: Array.from({ length: 61 }, (_, i) => [30, i / 2 - 8, 0]) }] };
  const islands = [[[28, 7], [32, 7]]];
  const draw = (m, more) => buildScene(scene(m), { streets: streets(), ...more }).opaque;
  const on = more => added(draw(map, more), draw({ ...map, pedestrian_network: network }, more)).filter(p => p[1] > 3.5 && p[1] < 10.5);
  assert.ok(on({}).length, "without an island the path is paved between the roads");
  assert.deepEqual(on({ islands }), []);
});

test("a fence mapped across a road is left open over the carriageway, not only over the lanes", () => {
  const built = buildScene(scene(GB), { streets: data([street({ width: "8" })]) });
  const draw = barriers => buildScenery({ barriers }, { groundZ: -0.02, carriageway: built.carriageway }).solids;
  const posts = added(draw([]), draw([{ line: [[30, -10], [30, 10]], kind: "fence" }]));
  assert.ok(posts.some(p => p[1] > 8) && posts.some(p => p[1] < -8));
  assert.deepEqual(posts.filter(p => Math.abs(p[1]) < 3), []);
  assert.equal(draw([{ line: [[30, -4.4], [30, 3]], kind: "fence" }]).length, draw([]).length, "a stub of under a metre is not left standing");
});

test("a pavement that meets a road at a slant ends along the kerb, not in a square step into the road", () => {
  // Road: everything on the far side of the line y = x.
  const carriageway = { roads: [], joins: [], discs: [], areas: [], paint: [], kerbs: [], contains: ([x, y], margin = 0) => (y - x) / Math.SQRT2 > -margin };
  const { solids } = buildScenery({ sidewalks: [{ line: [[10, 0], [-10, 0]], width: 4 }] }, { carriageway });
  const points = [];
  for (let o = 0; o < solids.length; o += STRIDE) points.push([solids[o], solids[o + 1]]);
  assert.ok(points.some(([x, y]) => x > 9 && Math.abs(y) > 1.9), "full width away from the road");
  const over = points.filter(([x, y]) => (y - x) / Math.SQRT2 > 0.75); // 0.5 m of overlap is let pass
  assert.deepEqual(over, []);
  assert.ok(points.some(([x, y]) => y < -1.5 && x < 0.5), "the far edge goes on as far as it is off the road");
});

test("a pavement mapped as its own way beside a road says the road has a kerb on that side", () => {
  // An American residential street is held to a half width of 5 m however far off the pavement is: kerbed where the
  // pavement runs, and not by a path that leaves the road.
  const US = { coordinate_frame: { origin: { lat: 41.88, lon: -87.79 } }, import_metadata: { driving_side: "right" }, lanes: [] };
  const sides = footway => kerbY(laid(data([street()], { footways: [{ line: footway, width: 2 }] }), US));
  assert.deepEqual(sides(line(9)), [5]);
  assert.deepEqual(sides(line(20)), [], "too far off to be this road's");
});

test("the halves of a divided road are kerbed towards each other, not where a painted centre line parts them", () => {
  // Left-hand traffic: the half going +x lies north of the one coming back.
  const inner = (apart, tags = {}) => laid(data([0, 1].map(i => street({ highway: "trunk", oneway: "yes", name: "Way", lanes: "2", width: "6", ...tags },
    { id: i + 1, nodes: [2 * i + 1, 2 * i + 2], line: i ? line(-apart).reverse() : line(0) })))).kerbs.length;
  assert.equal(inner(10), 2, "4 m of ground between them is an island");
  assert.equal(inner(10, { dual_carriageway: "no" }), 0, "the map says it is one road");
  assert.equal(inner(6.2), 0, "no room for two kerbs");
});

test("a pavement known to reach the kerb holds the road to its lanes where these lie on it, another one does not", () => {
  const { map, geometries } = lane(0, 6);
  // The lanes reach 3 m out, the pavement in to 2 m; the tag's four lanes would reach 6 m.
  const wide = more => halves(laid(data([street({ lanes: "4" })], { footways: [{ line: line(4.5), width: 5, ...more }] }), map, geometries))[0];
  assert.equal(wide({ to_kerb: true }), 3);
  assert.equal(wide({}), 6);
});
