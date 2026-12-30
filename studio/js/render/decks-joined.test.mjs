// Lanes of one road at one height are one deck: parapets on its outer sides only (deck-edges.js).
import assert from "node:assert/strict";
import test from "node:test";
import { buildScene } from "./scene-builder.js";
import { STRIDE } from "./geometry.js";

const lane = (id, centerline_m, road_class = "bridge") => ({ id, centerline_m, successors: [], width_m: 3.25, allowed_types: ["car"], road_class });
const built = lanes => buildScene({ map: { lanes, movements: [] } });
const vertices = scene => [scene.opaque, ...scene.decks.map(deck => deck.mesh)]
  .flatMap(array => Array.from({ length: array.length / STRIDE }, (_, i) => Array.from(array.slice(i * STRIDE, i * STRIDE + 3))));
// The distances across at which a parapet's top (0.95 above the deck) stands, near x.
const parapets = (scene, z, x0 = 10, x1 = 90) => [...new Set(vertices(scene)
  .filter(([x, , h]) => x >= x0 && x <= x1 && Math.abs(h - z - 0.95) < 1e-3).map(([, y]) => Math.round(y * 10) / 10))].sort((a, b) => a - b);
const line = (y, z = 6) => Array.from({ length: 11 }, (_, i) => [i * 10, y, z]);

test("two directions of one bridge are one deck: a parapet on each outer side, none between", () => {
  const scene = built([lane("east", line(-1.625)), lane("west", line(1.625).reverse())]);
  const at = parapets(scene, 6);
  assert(at.every(y => Math.abs(y) > 3), `${at}`);
  assert(at.some(y => y > 3) && at.some(y => y < -3), `${at}`);
});

test("a narrow gap between the lanes is part of the deck", () => {
  const scene = built([lane("east", line(-2.2)), lane("west", line(2.2).reverse())]);
  assert(parapets(scene, 6).every(y => Math.abs(y) > 3.6));
  const middle = vertices(scene).filter(([x, y, z]) => Math.abs(y) < 0.1 && Math.abs(z - 6) < 0.05 && x >= 0 && x <= 100);
  assert(middle.length > 0, "the gap is paved");
});

test("two separate decks, apart or at different heights, stay two", () => {
  assert.equal(parapets(built([lane("east", line(-5)), lane("west", line(5).reverse())]), 6).filter(y => Math.abs(y) < 4).length > 1, true);
  assert(parapets(built([lane("low", line(0)), lane("high", line(3.25, 9))]), 6).some(y => y > 1));
});

test("a lane that leaves the deck gets its parapets where it has left", () => {
  const slip = Array.from({ length: 11 }, (_, i) => [i * 10, 3.25 + Math.max(0, i - 5) * 1.5, 6]);
  const scene = built([lane("main", line(0)), lane("slip", slip)]);
  assert(parapets(scene, 6, 10, 40).every(y => y < 0 || y > 3), `${parapets(scene, 6, 10, 40)}`);
  assert(parapets(scene, 6, 90, 100).some(y => y > 1 && y < 3), "the main road's own left side again");
});

test("an embankment that ends against a bridge is closed by an end wall", () => {
  const bank = lane("bank", [[0, 0, 5.5], [40, 0, 0.5]].reverse(), "road"), span = lane("span", [[40, 0, 5.5], [100, 0, 5.5]]);
  bank.centerline_m = [[0, 0, 0.5], [40, 0, 5.5]];
  const scene = built([bank, span]);
  const foot = vertices(scene).filter(([x, y, z]) => Math.abs(x - 40) < 0.01 && Math.abs(y) < 1.7 && z < 0);
  assert(foot.length > 0, "a face down to the ground at the end");
});

test("the path from a bridge's foot into a tunnel is open to the sky: no ground over it", () => {
  const span = lane("span", [[-60, 0, 6], [-10, 0, 0.06]]), tunnel = lane("tunnel", [[0, 0, -0.23], [60, 0, -6]], "tunnel");
  const path = [[-10, 0, 0.06], [-5, 0, -0.08], [0, 0, -0.23]];
  const scene = buildScene({ map: { lanes: [span, tunnel], movements: [{ id: "m", incoming_lane_id: "span", outgoing_lane_id: "tunnel", path_m: path }] } });
  const covers = (x, y) => Array.from({ length: scene.ground.length / STRIDE / 3 }, (_, i) => [0, 1, 2].map(k => scene.ground.slice((3 * i + k) * STRIDE, (3 * i + k) * STRIDE + 2)))
    .some(([a, b, c]) => { const side = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]), s = [side(a, b), side(b, c), side(c, a)]; return s.every(v => v > 0) || s.every(v => v < 0); });
  assert.deepEqual([-3, -2, -1, -0.5].filter(x => covers(x, 0.3)), []);
});

test("a path to a level underpass is no trench: the ground stays", () => {
  const road = lane("road", [[-60, 0, 0], [-10, 0, 0]], "road"), tunnel = lane("tunnel", [[0, 0, -0.3], [60, 0, -0.3]], "tunnel");
  const movements = [{ id: "m", incoming_lane_id: "road", outgoing_lane_id: "tunnel", path_m: [[-10, 0, 0], [-5, 0, -0.15], [0, 0, -0.3]] }];
  const area = scene => scene.holes.length;
  assert.equal(area(buildScene({ map: { lanes: [road, tunnel], movements } })), area(buildScene({ map: { lanes: [road, tunnel], movements: [] } })));
});

test("a level joint into a descending tunnel adds no arch and no hole; neither does a long way across a junction", () => {
  const road = lane("road", [[-60, 0, 0], [-10, 0, 0]], "road"), tunnel = lane("tunnel", [[0, 0, 0], [20, 0, -0.5], [60, 0, -6]], "tunnel");
  const far = lane("far", [[-60, 40, 0], [-30, 40, 0]], "road"), deep = lane("deep", [[30, 40, -0.3], [90, 40, -6]], "tunnel");
  const lanes = [road, tunnel, far, deep];
  const join = (from, to, path_m) => ({ id: `${from}>${to}`, incoming_lane_id: from, outgoing_lane_id: to, path_m });
  const bare = buildScene({ map: { lanes, movements: [] } });
  const scene = buildScene({ map: { lanes, movements: [join("road", "tunnel", [[-10, 0, 0], [0, 0, 0]]), join("far", "deep", [[-30, 40, 0], [30, 40, -0.3]])] } });
  assert.deepEqual([scene.holes.length, scene.lined.length], [bare.holes.length, bare.lined.length]);
});

// The map's edge cuts a bridge off in the air: it is closed down to the ground, as an embankment that stops short is.
test("a bridge that ends with nothing going on is closed, unless a road runs under that end", () => {
  const ground = lane("street", [[0, 40, 0], [100, 40, 0]], "default");
  const under = lane("under", [[100, -30, 0], [100, 30, 0]], "default");
  const wall = (scene, x) => {
    const feet = vertices(scene).filter(([vx, y, z]) => Math.abs(vx - x) < 1e-3 && Math.abs(Math.abs(y) - 1.625) < 1e-3 && Math.abs(z - scene.groundZ) < 1e-3);
    return new Set(feet.map(([, y]) => Math.sign(y))).size === 2;
  };
  assert.ok(wall(built([lane("deck", line(0)), ground]), 100), "closed at the far end");
  assert.ok(wall(built([lane("deck", line(0)), ground]), 0), "and at the near one");
  assert.ok(!wall(built([lane("deck", line(0)), ground, under]), 100), "left open over a road");
  assert.ok(!wall(built([lane("deck", line(0)), lane("on", [[100, 0, 6], [200, 0, 6]]), ground]), 100), "and where it goes on");
  // The pieces of a way stand apart at a junction, joined by a path.
  const joined = buildScene({ map: { lanes: [lane("deck", line(0)), lane("on", [[108, 0, 6], [200, 0, 6]]), ground],
    movements: [{ id: "m", incoming_lane_id: "deck", outgoing_lane_id: "on", path_m: [[100, 0, 6], [108, 0, 6]] }] } });
  assert.ok(!wall(joined, 100) && !wall(joined, 108), "and where a path joins the next piece");
  assert.ok(!wall(buildScene({ map: { lanes: [lane("deck", line(0)), ground], movements: [{ id: "u", incoming_lane_id: "a", outgoing_lane_id: "b", path_m: [[100, -30, 0], [100, 30, 0]] }] } }), 100), "and over a junction's path");
});

test("the lanes cut off at one edge close as one deck: to the ground, or by the deck's own depth over a road", () => {
  const ground = lane("street", [[0, 40, 0], [100, 40, 0]], "default");
  // The y of the corners at `z` of faces standing across x = 100.
  const corners = (scene, z) => [...new Set(vertices(scene).filter(([x, y, h]) => Math.abs(x - 100) < 1e-3 && Math.abs(h - z) < 1e-3 && Math.abs(y) < 8).map(([, y]) => +y.toFixed(2)))];
  const across = ys => [Math.min(...ys), Math.max(...ys)];
  const two = [lane("east", line(-1.625)), lane("west", line(1.625).reverse())];
  const open = built([...two, ground]);
  assert.deepEqual(across(corners(open, open.groundZ)), [-3.25, 3.25]);
  // A road under one side only: no wall to the ground, and the end of the whole deck is faced.
  const over = built([...two, ground, lane("under", [[100, -30, 0], [100, -3, 0]], "default")]);
  assert.deepEqual(corners(over, over.groundZ).filter(y => Math.abs(Math.abs(y) - 3.25) < 0.01 || Math.abs(y) < 0.01), []);
  assert.deepEqual(across(corners(over, 6 - 0.9)), [-3.25, 3.25]);
  // Lanes laid over one another and cut together do not go on into one another.
  const laid = built([lane("a", line(0)), lane("b", line(0.5)), ground]);
  assert.ok(corners(laid, laid.groundZ).length >= 2, `${corners(laid, laid.groundZ)}`);
});
