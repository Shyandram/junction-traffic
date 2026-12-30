import assert from "node:assert/strict";
import test from "node:test";
import { signSource, signsFor } from "../scenery/street-signs.js";
import { CLEAR_M, placeSigns, platesFor } from "./sign-places.js";
import { artwork } from "./sign-art.js";
import { packAtlas, signMesh } from "./signs.js";

// ways: [id, [node ids], tags]; nodes: id -> [x, y, tags]
function source(nodes, ways, relations = []) {
  const byId = new Map(Object.entries(nodes).map(([id, [x, y, tags]]) => [Number(id), { id: Number(id), x, y, tags }]));
  return signSource({ nodes: byId, ways: new Map(ways.map(([id, ids, tags]) => [id, { id, nodes: ids, tags }])), relations,
    point: id => byId.has(id) ? [byId.get(id).x, byId.get(id).y] : null });
}
const codes = found => found.signs.map(s => s.code).sort();
const EAST = 0, NORTH = Math.PI / 2;
// A lane running east into a junction at the origin.
const lane = (id, extra = {}) => ({ id, width_m: 3.5, centerline_m: [[-40, -1.75, 0], [-6, -1.75, 0]], source_way_id: 7, source_direction: "forward",
  source_end_node: 2, ...extra });
const controlled = (more = {}) => ({ lanes: [lane("a")], movements: [{ id: "m1", incoming_lane_id: "a" }, { id: "m2", incoming_lane_id: "a" }],
  stop_lines: [{ id: "s", lane_id: "a", line_m: [[-6, 0, 0], [-6, -3.5, 0]] }], ...more });

test("a simulated stop has one sign for the approach, with ALL WAY where the control says so", () => {
  const found = signsFor(controlled({ stop_controls: [{ movement_id: "m1", stop_line_id: "s" }, { movement_id: "m2", stop_line_id: "s" }],
    all_way_stops: [{ movement_ids: ["m1", "m2"] }] }), null, "US");
  assert.deepEqual(codes(found), ["stop"]);
  assert.equal(found.signs[0].all_way, true);
  assert(Math.abs(found.signs[0].travel - EAST) < 1e-9);
  assert.deepEqual(platesFor(found.signs[0], "US").map(p => p.spec.face ?? p.spec.plate), ["us_stop", "all_way"]);
  assert.deepEqual(platesFor(found.signs[0], "TW").map(p => p.spec.face), ["tw_stop"]);
});

test("a give way the simulation enforces from a sign or a roundabout is signed, a merge or a priority rule is not", () => {
  const rule = id => ({ id, movement_id: "m1" });
  assert.deepEqual(codes(signsFor(controlled({ yield_rules: [rule("osm-yield:m1")] }), null, "GB")), ["give_way"]);
  assert.deepEqual(codes(signsFor(controlled({ yield_rules: [rule("osm-roundabout-yield:m1")] }), null, "GB")), ["give_way"]);
  const merge = signsFor(controlled({ yield_rules: [rule("yield:m1")], unsignalized_junctions: [{ rule: "stop_by_class" }] }), null, "GB");
  assert.deepEqual(codes(merge), []);
  assert.equal(merge.omitted["give way between lanes that merge (no sign)"], 1);
});

test("a mapped stop or give way is signed off the simulated roads only, on the side of the traffic it names", () => {
  const roads = source({ 1: [-30, 0], 2: [-6, 0, { highway: "give_way", direction: "forward" }], 3: [0, 0] }, [[7, [1, 2, 3], { highway: "residential" }]]);
  assert.deepEqual(codes(signsFor(null, roads, "GB")), ["give_way"]);
  const simulated = signsFor({ lanes: [lane("a")] }, roads, "GB");
  assert.deepEqual(codes(simulated), []);
  assert.equal(simulated.omitted["mapped give way the simulation does not enforce"], 1);
  const back = source({ 1: [-30, 0], 2: [-6, 0, { highway: "stop", direction: "backward" }], 3: [0, 0] }, [[7, [1, 2, 3], { highway: "residential" }]]);
  assert(Math.abs(Math.abs(signsFor(null, back, "US").signs[0].travel) - Math.PI) < 1e-9);
});

test("an all-way stop mapped at its junction signs every arm", () => {
  const roads = source({ 1: [-30, 0], 2: [0, 0, { highway: "stop", stop: "all" }], 3: [30, 0], 4: [0, -30], 5: [0, 30] },
    [[7, [1, 2, 3], { highway: "residential" }], [8, [4, 2, 5], { highway: "residential" }]]);
  const found = signsFor(null, roads, "US");
  assert.deepEqual(codes(found), ["stop", "stop", "stop", "stop"]);
  assert(found.signs.every(s => s.all_way && Math.hypot(...s.at) > 5));
});

test("a give way the control holds one way only counts the mapped one of the other way", () => {
  const roads = source({ 1: [-30, -1.75], 2: [-8, -1.75, { highway: "give_way", direction: "backward" }], 3: [0, -1.75] }, [[7, [1, 2, 3], { highway: "residential" }]]);
  const found = signsFor(controlled({ yield_rules: [{ id: "osm-yield:m1", movement_id: "m1" }] }), roads, "GB");
  assert.deepEqual([codes(found), found.omitted["mapped give way the simulation does not enforce"]], [["give_way"], 1]);
});

test("the halves of a divided road share one name plate for each approach", () => {
  const way = (id, ids, name, extra = {}) => [id, ids, { highway: "primary", name, ...extra }];
  const roads = source({ 1: [-30, 0], 2: [0, 0], 3: [0, 30], 4: [30, 0], 5: [0, -30], 6: [-30, 30], 7: [30, 30], 8: [0, 60] },
    [way(7, [1, 2, 4], "A", { oneway: "yes" }), way(8, [7, 3, 6], "A", { oneway: "yes" }), way(9, [5, 2, 3, 8], "B")]);
  const plates = signsFor(null, roads, "TW").signs.filter(s => s.code === "name");
  for (const [i, a] of plates.entries()) for (const b of plates.slice(i + 1))
    assert(a.names[0].name !== b.names[0].name || Math.abs(a.travel - b.travel) > 0.8, JSON.stringify([a, b]));
});

test("a turn restriction is signed on the approach it starts from", () => {
  const nodes = { 1: [-30, 0], 2: [0, 0], 3: [30, 0], 4: [0, 30] };
  const ways = [[7, [1, 2], { highway: "tertiary" }], [8, [2, 3], { highway: "tertiary" }], [9, [2, 4], { highway: "tertiary" }]];
  const relation = tags => [{ type: "relation", id: 5, tags: { type: "restriction", ...tags }, members: [{ type: "way", role: "from", ref: 7 }, { type: "node", role: "via", ref: 2 }, { type: "way", role: "to", ref: 9 }] }];
  const found = signsFor(null, source(nodes, ways, relation({ restriction: "no_left_turn" })), "GB");
  assert.deepEqual(codes(found), ["no_left"]);
  assert(found.signs[0].at[0] < 0 && Math.abs(found.signs[0].travel - EAST) < 1e-9);
  const timed = signsFor(null, source(nodes, ways, relation({ "restriction:conditional": "no_left_turn @ (Mo-Fr 07:00-09:00,17:00-19:00)" })), "TW");
  assert.deepEqual(platesFor(timed.signs[0], "TW").map(p => p.spec.text ?? p.spec.face), ["tw_no_left", "07:00-09:00  17:00-19:00"]);
});

const oneWayStreet = (tags = {}) => source({ 1: [-40, 0], 2: [0, 0], 3: [40, 0], 4: [-40, 30], 5: [-40, -30], 6: [40, 30], 7: [40, -30] },
  [[7, [1, 2, 3], { highway: "residential", oneway: "yes", name: "A", ...tags }], [8, [5, 1, 4], { highway: "residential", name: "B" }],
    [9, [7, 3, 6], { highway: "residential", name: "C" }]]);

test("a one-way street is signed where it begins and barred at its far end", () => {
  const found = signsFor(null, oneWayStreet(), "GB"), by = code => found.signs.filter(s => s.code === code);
  assert.equal(by("oneway").length, 1);
  assert(by("oneway")[0].at[0] < -30 && Math.abs(by("oneway")[0].travel - EAST) < 1e-9);
  assert.equal(by("no_entry").length, 1);
  assert(by("no_entry")[0].at[0] > 30 && Math.abs(Math.abs(by("no_entry")[0].travel) - Math.PI) < 1e-9, "read by those who would turn in");
  const cycles = signsFor(null, oneWayStreet({ "oneway:bicycle": "no" }), "GB").signs.find(s => s.code === "no_entry");
  assert.deepEqual(platesFor(cycles, "GB").map(p => p.spec.face ?? p.spec.plate), ["uk_no_entry", "except_cycles"]);
});

test("in the United States ONE WAY faces each crossing approach, pointing with the flow", () => {
  const found = signsFor(null, oneWayStreet(), "US");
  const facing = found.signs.filter(s => s.code.startsWith("oneway"));
  // Northbound traffic on B meets A, which runs east: to its right.
  assert(facing.some(s => s.code === "oneway_right" && Math.abs(s.travel - NORTH) < 1e-9 && s.at[0] === -40));
  assert(facing.some(s => s.code === "oneway_left" && Math.abs(s.travel + NORTH) < 1e-9 && s.at[0] === -40));
});

test("half of a divided road and a roundabout are not signed as one-way streets", () => {
  const found = signsFor(null, source({ 1: [-40, 0], 2: [40, 0], 3: [40, 8], 4: [-40, 8], 5: [-40, 30], 6: [40, 30] },
    [[7, [1, 2], { highway: "primary", oneway: "yes", name: "A" }], [8, [3, 4], { highway: "primary", oneway: "yes", name: "A" }],
      [9, [4, 5], { highway: "residential" }], [10, [2, 6], { highway: "residential" }]]), "TW");
  assert.deepEqual(codes(found).filter(c => c === "oneway" || c === "no_entry"), []);
  assert.equal(found.omitted["half of a divided road (no one-way sign)"], 2);
});

test("a changed speed limit is signed where it starts; a missing tag is no change", () => {
  const road = (a, b) => source({ 1: [-40, 0], 2: [0, 0], 3: [40, 0] },
    [[7, [1, 2], { highway: "residential", name: "A", ...(a && { maxspeed: a }) }], [8, [2, 3], { highway: "residential", name: "A", ...(b && { maxspeed: b }) }]]);
  const found = signsFor(null, road("30 mph", "20 mph"), "GB");
  assert.deepEqual(found.signs.map(s => [s.code, s.value, Math.round(s.travel * 100)]).sort(), [["speed", 20, 0], ["speed", 30, 314]]);
  assert.deepEqual(codes(signsFor(null, road("30 mph", null), "GB")), []);
  assert.deepEqual(codes(signsFor(null, road("50", "50"), "TW")), []);
});

const flat = { lanes: [lane("a")], import_metadata: { driving_side: "right" } };
const stopSign = { code: "stop", evidence: "simulated stop", at: [-6, -1.75, 0], travel: EAST };
const place = (signs, country, scenery = null, map = flat, more = {}) => placeSigns({ signs, map, scenery, country, groundZ: 0, ...more });

test("a post stands off the road on the driver's side, its plate 2.1 m up", () => {
  const { posts } = place([stopSign], "US");
  assert.equal(posts.length, 1);
  const [x, y] = posts[0].base;
  assert(y < -3.5 - 0.375 - 0.3, `plate clear of the lane edge: ${y}`);
  assert(x <= -5.9);
  const [plate] = posts[0].plates;
  assert(Math.abs(plate.z - plate.h / 2 - CLEAR_M) < 1e-9);
  const left = place([stopSign], "GB", null, { ...flat, import_metadata: { driving_side: "left" } }).posts[0].base;
  assert(left[1] > 0, "on the left in Britain");
});

test("no post stands in a building, on a mapped road or against a lamp; with no clear spot the sign is left out and counted", () => {
  const wall = { footprint: [[-30, -30], [0, -30], [0, -3], [-30, -3]] };
  const none = place([stopSign], "US", { buildings: [wall], roads: [], crossings: [] }, { lanes: [lane("a", { width_m: 2.5, centerline_m: [[-40, -1.75, 0], [-6, -1.75, 0]] })] });
  assert(none.posts.length === 0 || !(none.posts[0].base[1] < -3 && none.posts[0].base[0] > -30 && none.posts[0].base[0] < 0));
  const boxed = place([stopSign], "US", { buildings: [{ footprint: [[-60, -60], [60, -60], [60, 60], [-60, 60]] }], roads: [], crossings: [] });
  assert.equal(boxed.posts.length, 0);
  assert.equal(boxed.omitted["stop: no spot clear of roads, buildings and posts with the face in view"], 1);
  const free = place([stopSign], "US").posts[0].base;
  const moved = place([stopSign], "US", null, flat, { blockers: [[free[0], free[1]]] }).posts[0].base;
  assert(Math.hypot(moved[0] - free[0], moved[1] - free[1]) >= 0.69);
});

test("beyond the simulated map a post stands on the mapped footway of its side, or nowhere", () => {
  const far = { ...stopSign, at: [300, 0, 0] };
  const walked = y => ({ buildings: [], roads: [], crossings: [], sidewalks: [{ line: [[280, y], [320, y]], width: 2 }] });
  const [x, y] = place([far], "US", walked(-12)).posts[0].base;
  assert(Math.abs(y + 11.35) < 0.01 && Math.abs(x - 300) < 0.01, `by the kerb edge of the footway: ${x}, ${y}`);
  assert.equal(place([far], "US", walked(8)).posts.length, 0, "the other side's footway is not its own");
  assert.equal(place([far], "US").posts.length, 0);
});

test("on the simulated map too a post stands on the mapped footway, and beside the lane only where there is none", () => {
  const walked = { buildings: [], roads: [], crossings: [], sidewalks: [{ line: [[-40, -7.5], [0, -7.5]], width: 2 }] };
  const [, y] = place([stopSign], "US", walked).posts[0].base;
  assert(Math.abs(y + 6.85) < 0.01, `by the kerb edge of the footway: ${y}`);
  const [, beside] = place([stopSign], "US").posts[0].base;
  assert(beside > -5 && beside < -3.5, `beside the lane: ${beside}`);
});

// A carriageway as laid: kerbs 5 m either side of y = 0.
const drawn = { contains: (p, margin = 0) => Math.abs(p[1]) <= 5 + margin };
const toLine = ([x, y], [ax, ay], [bx, by]) => {
  const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay));
};

test("a post stands beyond the drawn kerb by the legal clearance, off the simulated map too", () => {
  const near = place([stopSign], "US", null, flat, { drawn }).posts[0].base;
  assert(near[1] <= -5 - 0.6 - 0.375 && near[1] > -6.4, `the plate 0.6 m clear of the kerb: ${near}`);
  const far = place([{ ...stopSign, at: [300, 0, 0] }], "US", null, flat, { drawn }).posts[0].base;
  assert(far[1] <= -5.97 && far[1] > -6.4 && Math.abs(far[0] - 300) < 1, `beside the drawn road: ${far}`);
});

test("a shared post stands where its widest plate is clear of the kerb", () => {
  const speed = { code: "speed", value: 30, evidence: "speed limit changes", at: [-6, -1.75, 0], travel: EAST };
  const name = { code: "name", evidence: "street name", at: [-6, -1.75, 0], travel: EAST, names: [{ name: "中正東路一段三百五十巷" }] };
  const { posts: [post] } = place([speed, name], "TW", null, flat, { drawn });
  const half = Math.max(...post.plates.map(p => p.w)) / 2;
  assert(post.plates.length === 2 && post.base[1] <= -5 - 0.5 - half + 1e-9, `${post.base} for a plate ${2 * half} m wide`);
});

test("a street name blade does not reach within the clearance of the kerb", () => {
  const blades = { code: "blades", evidence: "street corner", at: [-6, -1.75, 0], travel: EAST, names: [{ name: "South Halsted Street", yaw: 0 }] };
  const { posts: [post] } = place([blades], "US", null, flat, { drawn });
  const half = Math.max(...post.plates.map(p => p.w)) / 2;
  assert(post.base[1] <= -5 - 0.6 - half + 1e-9, `${post.base} for a blade ${2 * half} m long`);
});

test("at a street mouth a no-entry sign goes on into the street, a stop sign further back", () => {
  const cross = (from, to) => ({ contains: (p, m = 0) => Math.abs(p[1]) <= 5 + m || (p[0] >= from - m && p[0] <= to + m) });
  const noEntry = { code: "no_entry", evidence: "one-way street ends", at: [-6, -1.75, 0], travel: EAST };
  const { posts: [into] } = place([noEntry], "US", null, flat, { drawn: cross(-24, 0) });
  assert(into.base[0] > 0, `${into?.base}`);
  const { posts: [back] } = place([stopSign], "US", null, flat, { drawn: cross(-14, 10) });
  assert(back.base[0] < -14, `${back?.base}`);
});

test("no lamp or tree stands between the driver and a sign face, and no post in front of a door", () => {
  const free = place([stopSign], "US", null, flat, { drawn }).posts[0].base;
  const eye = [free[0] - 10, -1.75];
  const between = [eye[0] + (free[0] - eye[0]) * 0.8, eye[1] + (free[1] - eye[1]) * 0.8];
  const past = (more, gap) => {
    const [post] = place([stopSign], "US", null, flat, { drawn, ...more }).posts;
    assert(post, "a clear spot exists");
    assert(toLine(between, [post.base[0] - 10, -1.75], post.base) >= gap, `seen past it: ${post.base}`);
  };
  past({ lamps: [between] }, 0.29);
  past({ trees: [{ x: between[0], y: between[1], r: 1.5, foot: 1 }] }, 1.6);
  const [post] = place([stopSign], "US", null, flat, { drawn, doors: [[free[0], free[1]]] }).posts;
  assert(Math.hypot(post.base[0] - free[0], post.base[1] - free[1]) >= 1.49);
  const hedged = place([stopSign], "US", null, flat, { drawn, trees: Array.from({ length: 40 }, (_, i) => ({ x: -40 + i, y: -5.4, r: 3, foot: 1 })) });
  assert.equal(hedged.posts.length, 0);
  assert.equal(hedged.omitted["stop: no spot clear of roads, buildings and posts with the face in view"], 1);
});

test("signs at one spot share a pole, stacked without overlap, regulatory on top; a mast arm's pole is used", () => {
  const speed = { code: "speed", value: 30, evidence: "speed limit changes", at: [-6, -1.75, 0], travel: EAST };
  const { posts, counts } = place([speed, stopSign], "TW");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].plates.map(p => p.spec.face), ["tw_stop", "tw_speed"]);
  const [top, bottom] = posts[0].plates;
  assert(top.z - top.h / 2 >= bottom.z + bottom.h / 2);
  assert.deepEqual(counts, { stop: 1, speed: 1 });
  const arm = place([stopSign], "TW", null, flat, { armPosts: [[posts[0].base[0] + 1, posts[0].base[1], 0]] }).posts[0];
  assert.equal(arm.own, false);
  const pole = [posts[0].base[0] - 2, posts[0].base[1], 0];
  const both = place([stopSign, { ...speed, at: [-10, -1.75, 0] }], "TW", null, flat, { armPosts: [pole] }).posts;
  assert.deepEqual(both.map(p => [p.own, p.plates.length]), [[false, 2]], "what hangs on one pole is one stack");
});

test("a Taiwanese street name hangs on the arm beside the head where it has room, else on the pole", () => {
  const name = { code: "name", evidence: "street name", at: [-6, -1.75, 0], travel: EAST, names: [{ name: "春日路" }] };
  const [post] = place([name], "TW").posts, pole = [post.base[0] + 1, post.base[1], 0], h = 5.15;
  const arm = long => ({ base: pole, yaw: EAST, free: [[pole[0], pole[1] + 0.9, h], [pole[0], pole[1] + 0.9 + long, h]] });
  const { posts, walls } = place([name], "TW", null, flat, { armPosts: [pole], pipes: [arm(3)] });
  assert.deepEqual([posts.length, walls.length], [0, 1]);
  assert.equal(walls[0].position[2], h);
  assert(walls[0].position[0] < pole[0] - 0.09, "in front of the pipe");
  assert(Math.abs(walls[0].position[1] + walls[0].w / 2 + 0.12 - (pole[1] + 3.9)) < 1e-9, "beside the head");
  const short = place([name], "TW", null, flat, { armPosts: [pole], pipes: [arm(0.5)] });
  assert.deepEqual([short.posts.length, short.walls.length], [1, 0]);
});

test("a London street name goes on a wall that faces the street, or nowhere", () => {
  const name = { code: "wall_name", evidence: "street name", at: [0, 0], travel: EAST, names: [{ name: "Gordon Square" }] };
  const house = { footprint: [[2, 5], [20, 5], [20, 12], [2, 12]] };
  const { walls } = place([name], "GB", { buildings: [house], roads: [], crossings: [] }, null);
  assert.equal(walls.length, 1);
  assert(Math.abs(walls[0].position[1] - 4.96) < 0.01 && Math.abs(walls[0].yaw - NORTH) < 1e-9, "read by those looking north at it");
  assert.equal(place([name], "GB", null, null).omitted["street name: no wall faces the street near the corner"], 1);
});

test("every plate has a drawing, packs into one atlas and becomes triangles", () => {
  const signs = [stopSign, { ...stopSign, code: "oneway_left", at: [10, -1.75, 0] },
    { code: "blades", evidence: "street name", at: [-20, -1.75, 0], travel: EAST, names: [{ name: "West 18th Street", yaw: 0 }, { name: "South Peoria Street", yaw: NORTH }] },
    { code: "speed", value: 30, evidence: "speed limit changes", at: [30, -1.75, 0], travel: EAST }];
  const placed = place(signs, "US");
  const specs = new Map(placed.posts.flatMap(p => p.plates).map(p => [JSON.stringify(p.spec), p]));
  for (const { spec } of specs.values()) assert(artwork(spec).layers.length > 0, JSON.stringify(spec));
  const tiles = packAtlas(specs);
  assert.equal(tiles.size, specs.size);
  const boxes = [...tiles.values()];
  assert(boxes.every((a, i) => boxes.every((b, j) => i === j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)));
  const mesh = signMesh(placed, tiles);
  assert(mesh.count > 0 && mesh.count % 3 === 0 && mesh.data.every(Number.isFinite));
  assert(mesh.control > 0 && mesh.control < mesh.count, "the control's signs come first");
  // Faces and backs are wound to be seen from their own side only.
  for (let i = 0; i < mesh.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => mesh.data.subarray((i + k) * 9, (i + k) * 9 + 9));
    const u = [0, 1, 2].map(k => b[k] - a[k]), v = [0, 1, 2].map(k => c[k] - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert(n[0] * a[3] + n[1] * a[4] + n[2] * a[5] > 0, `triangle ${i / 3}`);
  }
});

test("a London street name is mounted over a shop front, not across its window", () => {
  const name = { code: "wall_name", evidence: "street name", at: [0, 0], travel: EAST, names: [{ name: "Gordon Square" }] };
  const front = extra => ({ footprint: [[0, 5], [30, 5], [30, 15], [0, 15]], height: 9, ...extra });
  const foot = (building, shops = []) => { const [w] = place([name], "GB", { buildings: [building], shops, roads: [], crossings: [] }, null).walls; return w.position[2] - w.h / 2; };
  assert(foot(front({})) < 2.7);
  // three storeys of 3 m: the board tops out at 3.05 m and the upstairs sills are at 3.85 m
  for (const at of [foot(front({ kind: "retail" })), foot(front({}), [{ position: [12, 6], name: "x" }])]) assert(at >= 3.05 && at + 0.23 <= 3.85, `${at}`);
});
