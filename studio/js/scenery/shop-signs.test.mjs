import assert from "node:assert/strict";
import test from "node:test";
import { INFERRED_WORDS, shopSigns, wallFront } from "./shop-signs.js";
import { buildScenery as readScenery } from "./osm-scenery.js";
import { buildScenery as drawScenery } from "../render/scenery.js";
import { wallRuns } from "../render/wall-looks.js";

// A rectangular house, counter-clockwise, its south face on y = y0. A street runs east-west at y = 0, south of it.
const house = (id, x0, y0, x1, y1, more = {}) => ({ id, ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ...more });
const front = ({ id, ring, kind = "apartments", ground = 1, floorH = 3.2, storeys = 4, photo = false, variation = 0.37 }) =>
  wallFront(ring, wallRuns(ring), { id, kind, variation, base: 0, floorH, storeys, ground, opening: 1, photo, eave: floorH * storeys, bay: 3 });
const street = (highway, y = 0) => ({ id: 1, line: [[-100, y], [100, y]], tags: { highway } });
// A row of 12 m houses on the north side of the street.
const row = () => Array.from({ length: 14 }, (_, i) => house(i + 1, -84 + 12 * i, 8, -72.4 + 12 * i, 18, { variation: i / 15 }));
const run = (houses, more = {}) => shopSigns({ country: "TW", fronts: houses.map(front), buildings: houses.map(h => ({ id: h.id, footprint: h.ring })),
  streets: [street("residential")], ...more });
const shop = (name, x, y, more = {}) => ({ id: name, position: [x, y], name, trade: "restaurant", level: null, ...more });
const corners = s => [-1, 1].flatMap(i => [-1, 1].map(j => [s.center[0] + s.u[0] * s.w / 2 * i - s.u[1] * s.depth / 2 * j,
  s.center[1] + s.u[1] * s.w / 2 * i + s.u[0] * s.depth / 2 * j]));

test("a mapped shop gets a flat sign with its own name on the street face, between the shop front and the windows above", () => {
  const { signs, counts } = run([house(1, -8, 8, 8, 18)], { shops: [shop("好味食堂", 0, 10)] });
  const flat = signs.find(s => s.kind === "fascia");
  assert.equal(flat.text, "好味食堂");
  assert.equal(flat.source, "mapped");
  assert.deepEqual(flat.out.map(v => Math.round(v) || 0), [0, -1]);
  assert(flat.center[1] < 8 && flat.center[1] > 7.5, "on the south wall, projecting no more than 0.5 m");
  assert(flat.center[2] - flat.h / 2 >= 2.7, "above the 2.7 m shop front");
  assert(flat.center[2] + flat.h / 2 <= 3.2 + 0.72, "below the sill of the first floor window");
  assert(flat.h <= 2 && Math.abs(flat.center[0]) < 3);
  assert.equal(counts.mapped, signs.filter(s => s.source === "mapped").length);
  assert.equal(counts.inferred, 0);
});

test("abroad only mapped names are hung, and no trade is made up; elsewhere there are none", () => {
  const fronts = [house(1, -8, 8, 8, 18)], streets = [street("primary")], shops = [shop("好味食堂", 0, 10)];
  for (const country of ["GB", "US"]) {
    assert.deepEqual(run(fronts, { country, shops, streets }).signs.map(s => [s.text, s.source]), [["好味食堂", "mapped"]]);
    assert.equal(run(fronts, { country, streets }).signs.length, 0, "a main street front with no mapped shop stays bare");
  }
  assert.equal(run(fronts, { country: null, shops, streets }).signs.length, 0);
});

test("a shop on an upper floor or deep inside a building gets no street fascia", () => {
  assert.equal(run([house(1, -8, 8, 8, 18)], { shops: [shop("Upstairs Dining Room", 0, 10, { level: "3" })] }).signs.length, 0);
  assert.equal(run([house(1, -30, 8, 30, 60)], { shops: [shop("中庭櫃位", 0, 34)] }).signs.length, 0);
});

test("inferred signs stand on main or commercial frontage only, in plain trade words, and say they are inferred", () => {
  const houses = [house(1, -60, 8, 60, 18)];
  assert.equal(run(houses).signs.length, 0, "a residential street in a residential area has none");
  const main = run(houses, { streets: [street("tertiary")] });
  assert(main.signs.length >= 1 && main.counts.inferred === main.signs.length);
  for (const s of main.signs) {
    assert.equal(s.source, "inferred");
    assert(INFERRED_WORDS.includes(s.text), s.text);
    assert.doesNotMatch(s.text, /\d/);
    assert.deepEqual(s.out.map(v => Math.round(v) || 0), [0, -1], "only the face on the street");
  }
  const shops = run(houses, { areas: [{ kind: "commercial", polygon: [[-90, -20], [90, -20], [90, 40], [-90, 40]] }] });
  assert(shops.signs.length >= 1, "a commercial area counts whatever the street class");
  assert.deepEqual(run(houses, { streets: [street("tertiary")] }), main, "the same every time");
  assert.equal(run([{ ...houses[0], kind: "apartments", storeys: 14 }], { streets: [street("tertiary")] }).signs.length, 0, "residential towers have none");
  assert.equal(run([{ ...houses[0], kind: "school" }], { streets: [street("primary")] }).signs.length, 0);
});

test("projecting signs keep to the legal size, projection and clearance, and are lettered top to bottom", () => {
  const { signs } = run(row(), { streets: [street("primary")] });
  const blades = signs.filter(s => s.kind === "blade");
  assert(blades.length > 0, "some stand out from the wall");
  for (const b of blades) {
    assert(b.vertical && b.h <= 6 && b.center[2] - b.h / 2 >= 3 && b.center[2] + b.h / 2 <= 12.8);
    assert(Math.min(...corners(b).map(c => c[1])) >= 8 - 1.5, "no more than 1.5 m out from the wall");
    assert(Math.max(...corners(b).map(c => c[1])) <= 8, "not into the wall");
    assert(Math.abs(b.u[0]) < 1e-9, "at right angles to the wall");
  }
});

test("over a carriageway a projecting sign hangs at 4.6 m or more", () => {
  const { signs } = run(row(), { streets: [street("primary")], onRoad: (x, y) => y < 8 });
  const blades = signs.filter(s => s.kind === "blade");
  assert(blades.length > 0 && blades.every(b => b.center[2] - b.h / 2 >= 4.6));
});

test("no sign goes through a neighbour, another sign, a lamp or a post", () => {
  const houses = [...row(), house(99, -90, 7.4, 90, 7.9)];
  assert.equal(run(houses, { streets: [street("primary")] }).signs.filter(s => s.center[1] < 8 && s.center[1] > 7.4).length, 0, "a wall 10 cm off leaves no room");
  const clear = run(row(), { streets: [street("primary")] }).signs;
  for (const [i, a] of clear.entries()) for (const b of clear.slice(i + 1)) {
    const apart = Math.abs(a.center[2] - b.center[2]) >= (a.h + b.h) / 2 || Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) > 0.2;
    assert(apart);
  }
  const blade = clear.find(s => s.kind === "blade");
  const posted = run(row(), { streets: [street("primary")], posts: [{ position: [blade.center[0], blade.center[1]], top: 9 }] }).signs;
  assert(!posted.some(s => s.kind === "blade" && Math.abs(s.center[0] - blade.center[0]) < 0.3), "the post's place stays free");
});

test("no sign hides a signal head from its approach", () => {
  const houses = row();
  const blade = run(houses, { streets: [street("primary")] }).signs.find(s => s.kind === "blade");
  // Traffic runs east along the kerb; the head is beyond the sign at its height.
  const head = { position: [blade.center[0] + 12, blade.center[1], blade.center[2]], yaw: 0 };
  const after = run(houses, { streets: [street("primary")], heads: [head] });
  assert(!after.signs.some(s => s.kind === "blade" && Math.abs(s.center[0] - blade.center[0]) < 0.3));
  assert(after.omitted["hides a signal head"] >= 1);
});

test("no sign hides a pedestrian signal from across its crossing, or a road sign's face; each is counted by its name", () => {
  const houses = row();
  const blade = run(houses, { streets: [street("primary")] }).signs.find(s => s.kind === "blade");
  const [x, y, z] = blade.center;
  // A head 4 m beyond the sign and at its height: a walker 10 m away looks through the sign, a driver's distances are not asked.
  const walker = { position: [x + 4, y, z], yaw: 0, back: [10], side: [0], eye: z - blade.base, what: "a pedestrian signal" };
  const plate = { position: [x + 12, y, z], yaw: 0, what: "a road sign" };
  for (const head of [walker, plate]) {
    const after = run(houses, { streets: [street("primary")], heads: [head] });
    assert(!after.signs.some(s => s.kind === "blade" && Math.abs(s.center[0] - x) < 0.3), head.what);
    assert(after.omitted[`hides ${head.what}`] >= 1, JSON.stringify(after.omitted));
  }
});

test("a shop the map's own name says has closed gets no sign", () => {
  assert.equal(run([house(1, -8, 8, 8, 18)], { shops: [shop("國際影城 (已停業)", 0, 10)] }).signs.length, 0);
});

test("a building the map gives a use, or one that is itself a mapped business, carries no inferred signs", () => {
  const houses = [house(1, -60, 8, 60, 18)], main = { streets: [street("primary")] };
  assert.equal(run(houses, { ...main, taken: new Set([1]) }).signs.length, 0);
  assert.equal(run(houses, { ...main, shops: [shop("大賣場", 0, 13, { id: 1 })] }).counts.inferred, 0);
  const scene = readScenery({ elements: [node(1, 25, 121, {}), node(2, 25, 121.0002), node(3, 25.0002, 121.0002), node(4, 25.0002, 121),
    { type: "way", id: 7, nodes: [1, 2, 3, 4, 1], tags: { building: "yes", amenity: "police" } },
    { type: "way", id: 8, nodes: [1, 2, 3, 4, 1], tags: { building: "yes" } }] }, { lat: 25, lon: 121 });
  assert.deepEqual([...scene.unsigned], [7]);
});

test("no sign hangs in the opening of a way through the building", () => {
  // A 6 m wide, 4.5 m high way runs north through the house at x = 0.
  const way = { line: [[0, -5], [0, 30]], half: 3, top: 4.5 };
  const fronts = [{ ...front(house(1, -60, 8, 60, 18)), openings: [way] }];
  const { signs } = shopSigns({ country: "TW", fronts, buildings: [], streets: [street("primary")], shops: [shop("通道口商店", 0, 9)] });
  assert(signs.length > 0);
  for (const s of signs) assert(s.center[2] - s.h / 2 >= 4.5 || corners(s).every(c => Math.abs(c[0]) > 3), `${s.text} at ${s.center}`);
});

test("a long Latin name is never cut in the middle of a word", () => {
  const { signs } = run([house(1, -8, 8, 8, 18)], { shops: [shop("Mercedes-Benz Select", 0, 10), ] });
  assert.equal(signs[0].text, "Mercedes-Benz Select");
  const long = run([house(1, -8, 8, 8, 18)], { shops: [shop("The Extraordinarily Long Company Name Of Somewhere", 0, 10)] }).signs[0].text;
  assert(long.length <= 24 && "The Extraordinarily Long Company Name Of Somewhere".startsWith(long + " "), long);
});

test("where the piers are unknown, a side sign is left out rather than put far from its shop", () => {
  const fronts = [front({ ...house(1, -40, 8, 40, 18), photo: true })];
  const { signs } = shopSigns({ country: "TW", fronts, buildings: [], streets: [street("primary")], shops: [shop("好味食堂", 0, 9)] });
  const flat = signs.find(s => s.source === "mapped" && s.kind === "fascia");
  for (const s of signs.filter(s => s.source === "mapped" && s.kind === "blade")) assert(Math.abs(s.center[0] - flat.center[0]) < 8);
});

test("inferred signs are few: a shop or two to a building, and no trade repeated next door", () => {
  const houses = Array.from({ length: 30 }, (_, i) => house(i + 1, -180 + 12 * i, 8, -168.4 + 12 * i, 18, { variation: i / 31 }));
  const { signs } = run(houses, { streets: [{ id: 1, line: [[-200, 0], [200, 0]], tags: { highway: "primary" } }] });
  const flat = signs.filter(s => s.kind === "fascia");
  assert(flat.length >= 8 && flat.length <= houses.length, `${flat.length}`);
  assert(signs.filter(s => s.kind === "blade").length <= houses.length);
  for (const h of houses) assert(signs.filter(s => s.center[0] > h.ring[0][0] && s.center[0] < h.ring[1][0]).length <= 2);
  for (const a of flat) for (const b of flat) if (a !== b && Math.abs(a.center[0] - b.center[0]) < 25) assert.notEqual(a.text, b.text);
  assert(run([house(1, -60, 8, 60, 18)], { streets: [street("primary")] }).signs.filter(s => s.kind === "fascia").length <= 2);
});

test("a mapped shop left without a sign is counted with its reason", () => {
  const { left } = run([house(1, -8, 8, 8, 18)], { shops: [shop("Upstairs", 0, 10, { level: "3" }), shop("遠處", 200, 200), shop("好味食堂", 0, 10)] });
  assert.deepEqual(left, { "a shop above the ground floor": 1, "no street front near the mapped shop": 1 });
});

const node = (id, lat, lon, tags) => ({ type: "node", id, lat, lon, ...(tags && { tags }) });
test("the map's shops are listed by trade; parking, bicycle hire and benches are not shops", () => {
  const scene = readScenery({ elements: [
    node(1, 25, 121, { amenity: "cafe", name: "咖啡一" }), node(2, 25, 121.0001, { shop: "chemist", name: "藥妝" }),
    node(3, 25, 121.0002, { amenity: "parking", name: "停車場" }), node(4, 25, 121.0003, { amenity: "bicycle_rental", name: "站" }),
    node(5, 25, 121.0004, { amenity: "bench" }), node(6, 25, 121.0005, { shop: "vacant" }), node(7, 25, 121.0006, { amenity: "restaurant", level: "2" }),
  ] }, { lat: 25, lon: 121 });
  assert.deepEqual(scene.shops.map(s => [s.name, s.trade, s.level]), [["咖啡一", "cafe", null], ["藥妝", "chemist", null], [null, "restaurant", "2"]]);
});

test("the building drawing hands over each wall with its storey layout and ground floor", () => {
  const { fronts } = drawScenery({ buildings: [{ id: 9, footprint: [[0, 0], [12, 0], [12, 8], [0, 8]], height: 13.4, levels: 4, kind: "retail", variation: 0.4 }] });
  assert.equal(fronts.length, 1);
  const [f] = fronts;
  assert.equal(f.id, 9);
  assert.equal(f.storeys, 4);
  assert(f.floorH > 2.5 && f.ground === 1 && f.faces.length === 4);
  assert(f.faces.some(face => Math.abs(face.a[1]) < 0.1 && face.total > 11.8 && face.bay > 2));
});

test("a mapped shop upstairs gets a side sign above the ground floor, and several stack without meeting", () => {
  const houses = [house(1, -12, 8, 12, 18, { storeys: 6 })], main = { streets: [street("primary")] };
  const up = run(houses, { ...main, shops: [shop("牙醫診所", 0, 8.5, { level: "3" }), shop("瑜珈教室", 0, 8.6, { level: "2" })] });
  const mapped = up.signs.filter(s => s.source === "mapped");
  assert.deepEqual(mapped.map(s => s.kind), ["blade", "blade"], JSON.stringify(up.left));
  for (const sign of mapped) assert(sign.center[2] - sign.h / 2 >= 3.2, `${sign.center[2]} ${sign.h}`);
  const [a, b] = mapped;
  assert(Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) > 0.5 || Math.abs(a.center[2] - b.center[2]) >= (a.h + b.h) / 2);
  const long = run(houses, { ...main, shops: [shop("The Very Long Upstairs Studio", 0, 8.5, { level: "2" })] });
  assert.equal(long.counts.mapped, 0);
  assert.equal(long.left["a shop above the ground floor"], 1);
});

test("an inferred trade upstairs hangs only on a taller house, above that house's own side sign", () => {
  const many = storeys => Array.from({ length: 30 }, (_, i) => house(i + 1, -180 + 12 * i, 8, -168.4 + 12 * i, 18, { variation: i / 31, storeys }));
  const main = { streets: [{ id: 1, line: [[-200, 0], [200, 0]], tags: { highway: "primary" } }] };
  const blades = storeys => run(many(storeys), main).signs.filter(s => s.kind === "blade");
  const stacked = list => list.filter(s => list.some(o => o !== s && Math.hypot(o.center[0] - s.center[0], o.center[1] - s.center[1]) < 0.1 && o.center[2] < s.center[2]));
  assert.equal(stacked(blades(3)).length, 0);
  assert(stacked(blades(6)).length >= 1);
});

const longRow = () => Array.from({ length: 16 }, (_, i) => house(i + 1, -176 + 22 * i, 8, -154.4 + 22 * i, 18, { variation: i / 17, storeys: 4 }));
const primary = { streets: [{ id: 1, line: [[-200, 0], [200, 0]], tags: { highway: "primary" } }] };

test("signs come in several styles and sizes, all inside the regulation's limits", () => {
  const { signs } = run(longRow(), primary);
  const flat = signs.filter(s => s.kind === "fascia"), side = signs.filter(s => s.kind === "blade");
  assert(new Set(signs.map(s => s.style)).size >= 3, `${[...new Set(signs.map(s => s.style))]}`);
  assert(new Set(side.map(s => s.w)).size >= 2 && new Set(flat.map(s => s.h.toFixed(2))).size >= 3);
  for (const s of flat) assert(s.h >= 0.55 && s.h <= 2 && s.depth + 0.04 <= 0.5, `${s.h}`);
  for (const s of side) assert(s.w + 0.04 <= 1.5 && s.h <= 6 && s.center[2] - s.h / 2 >= 3 - 1e-9, `${s.w} ${s.h} ${s.center[2]}`);
  const named = run(longRow(), { ...primary, shops: [shop("Mos Burger 摩斯漢堡", -165, 9)] }).signs.find(s => s.source === "mapped");
  assert.equal(named.text, "Mos Burger 摩斯漢堡");
});

test("a building with two trades may stack their side signs", () => {
  const side = run(longRow(), primary).signs.filter(s => s.kind === "blade");
  const above = side.filter(s => side.some(o => o !== s && Math.hypot(o.center[0] - s.center[0], o.center[1] - s.center[1]) < 0.1 && o.center[2] < s.center[2]));
  assert(above.length >= 1, `${side.length}`);
  for (const s of above) assert(side.some(o => o !== s && o.text !== s.text && Math.abs(o.center[0] - s.center[0]) < 0.1));
});
