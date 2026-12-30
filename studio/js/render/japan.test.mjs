import assert from "node:assert/strict";
import test from "node:test";
import { countryData, whichCountry } from "../countries/index.js";
import { centreMarking, edgeMarking, laneLineMarking, lineRules, paintRules } from "./imported-lines.js";
import { crosswalkBarSpans, laneArrow } from "./road-markings.js";
import { litLamps } from "./signal-lamps.js";
import { planSignals } from "./signal-places.js";
import { artwork, faceRatio } from "./sign-art.js";
import { platesFor } from "./sign-places.js";
import { signSource, signsFor } from "../scenery/street-signs.js";
import { streetThings } from "../scenery/street-things.js";
import { builtModel, placeStreet } from "./street-furniture.js";
import { streetMarks } from "./street-markings.js";

const TOKYO = { coordinate_frame: { origin_lat: 35.67, origin_lon: 139.766 }, import_metadata: { driving_side: "left" } };

test("Japan's paint is drawn as Japan's, while the package keeps the layout it had", () => {
  assert.deepEqual([whichCountry(TOKYO).code, lineRules(TOKYO), paintRules(TOKYO)], ["JP", "TW", "JP"]);
  const tails = { stop: new Map([["a", 30]]), slow: new Map() }, lane = { id: "a", source_highway: "primary" }, other = { id: "b" };
  assert.deepEqual(laneLineMarking("JP", lane, other, tails, 100).map(run => run.style), ["jp_lane", "jp_lane_solid"]);
  assert.equal(centreMarking("JP", lane, other, tails, 100, 2, 13), "jp_centre");
  assert.equal(centreMarking("JP", { id: "a", source_highway: "residential" }, other, tails, 100, 1, 6), "jp_centre_dashed");
  assert.equal(centreMarking("JP", { id: "a", source_highway: "residential" }, other, tails, 100, 1, 5), "none");
  assert.equal(edgeMarking("JP", lane, true), "edge");
});

test("crossing bars are 45 cm with gaps of 45 to 90 cm", () => {
  const spans = crosswalkBarSpans(12, countryData("JP").zebraBar);
  for (const [i, [from, to]] of spans.entries()) {
    assert.ok(Math.abs(to - from - 0.45) < 1e-9);
    if (i) assert.ok(from - spans[i - 1][1] >= 0.45 && from - spans[i - 1][1] <= 0.9);
  }
});

test("arrows are the 5 m Japanese ones", () => {
  for (const turns of [["through"], ["left"], ["right", "through"], ["left", "right"]]) {
    const arrow = laneArrow(turns, "JP"), points = arrow.polygons.flat();
    assert.equal(arrow.stemWidth, 0.15);
    assert.ok(Math.abs(Math.max(...points.map(p => p[0])) - (turns.includes("through") ? 5 : 2.5 + (turns.length > 1 ? 0 : 2.5))) < 1e-9 || turns.join() === "left,right", turns.join());
    assert.equal(points.some(p => p[1] > 0.5), turns.includes("left"), turns.join());
    assert.equal(points.some(p => p[1] < -0.5), turns.includes("right"), turns.join());
  }
});

// A crossroads seen from the west arm: traffic heading east, keeping left (north), a through lane and a right-turn lane.
function crossroads() {
  const lane = (id, path) => ({ id, centerline_m: path.map(([x, y]) => [x, y, 0]) });
  const lanes = [lane("in-through", [[-60, 4.8], [-9, 4.8]]), lane("in-right", [[-60, 1.6], [-9, 1.6]]), lane("out", [[9, 4.8], [60, 4.8]]), lane("south", [[1.6, -9], [1.6, -60]])];
  const map = { lanes, movements: [{ id: "t", incoming_lane_id: "in-through", outgoing_lane_id: "out", path_m: [[-9, 4.8, 0], [9, 4.8, 0]] },
    { id: "r", incoming_lane_id: "in-right", outgoing_lane_id: "south", path_m: [[-9, 1.6, 0], [1.6, -9, 0]] }], import_metadata: { driving_side: "left" } };
  const stop = (groupId, laneId, y) => ({ groupId, stopId: `s-${laneId}`, laneId, yaw: 0, mid: [-9, y, 0], line: [[-9, y - 1.6, 0], [-9, y + 1.6, 0]] });
  return { map, stops: [stop("main", "in-through", 4.8), stop("turn", "in-right", 1.6)] };
}

test("one head an approach, green on the driver's left, far over the road and near, with an arrow lamp for the turn phase", () => {
  const { map, stops } = crossroads(), style = countryData("JP").signal;
  const [green, red] = ["green", "red"].map(name => style.face.lamps.find(([lamp]) => lamp === name)[1]);
  assert.ok(green > 0 && red < 0); // lateral is to the driver's left
  const plan = planSignals(map, stops, { country: "JP", style, laneWidth: () => 3.2, interior: new Set(), groundZ: 0 });
  assert.equal(plan.posts.length, 2);
  const [far, near] = plan.posts;
  assert.ok(far.base[0] > 6 && near.base[0] < -6, "one beyond the junction, one at the near kerb");
  assert.ok(far.base[1] > 6.4 && near.base[1] > 6.4, "poles on the left kerb");
  assert.ok(far.faces[0].base[1] < far.base[1] - 1.5, "the far head hangs over the road");
  for (const post of plan.posts) {
    assert.deepEqual(post.faces.map(face => face.groupId), ["main", "turn"]);
    const arrow = post.faces[1].face;
    assert.equal(arrow.arrow, "right");
    assert.deepEqual(arrow.lamps.map(([lamp, lateral]) => [lamp, lateral]), [["green", red]]); // under the red lamp
    assert.ok(arrow.lamps[0][2] < style.face.lamps[0][2]);
    const lit = states => litLamps(post.faces[1], id => states[id]);
    assert.deepEqual(lit({ main: "red", turn: "green" }), ["green"]);
    assert.deepEqual(lit({ main: "green", turn: "green" }), [], "no arrow beside a round green");
    assert.deepEqual(lit({ main: "red", turn: "red" }), ["red"], "the arrow face has no red lamp, so nothing shows");
  }
});

test("signs are Japan's: stop, one-way, allowed directions, speed; names hang at junctions and main roads", () => {
  assert.deepEqual(platesFor({ code: "no_right" }, "JP")[0].spec, { face: "jp_ahead_left" });
  assert.equal(platesFor({ code: "stop" }, "JP")[0].w, 0.8);
  assert.ok(Math.abs(faceRatio("jp_stop") - 0.866) < 1e-9);
  assert.ok(artwork({ face: "jp_stop" }).layers.some(layer => layer[3] === "ま"));
  assert.ok(artwork({ face: "jp_speed", value: 40 }).layers.length > 3);
  const nodes = new Map([[1, { id: 1, tags: { junction: "yes", name: "銀座四丁目", "name:en": "Ginza 4" } }]]);
  const input = { ways: new Map(), nodes, relations: [], point: () => [0, 0] };
  assert.equal(signSource(input).junctions, undefined);
  const { signs } = signsFor(null, signSource({ ...input, named: true }), "JP");
  assert.deepEqual(signs.map(sign => [sign.code, sign.names[0].name]), [["junction_name", "銀座四丁目"]]);
  assert.deepEqual(signsFor(null, signSource({ ...input, named: true }), "other").signs, []);
});

test("street things: mapped drink machines and a red post box in Japan only, yellow paving on raised pavement", () => {
  const nodes = new Map([[1, { id: 1, tags: { amenity: "vending_machine" } }]]);
  const input = { ways: new Map(), nodes, point: () => [1, 1], barriers: [] };
  assert.deepEqual(streetThings(input).things, []);
  assert.deepEqual(streetThings({ ...input, vending: true }).things.map(thing => thing.kind), ["vending"]);
  for (const kind of ["vending", "tactile_pad", "post_box"]) assert.ok(builtModel(kind, "JP").length > 0, kind);
  // A pavement runs along y = 8, raised; a crossing walks up to it from the south.
  const sidewalks = [{ line: [[-10, 8], [10, 8]], width: 3 }];
  const scenery = { sidewalks, roads: [{ line: [[-20, 0], [20, 0]], half: 6 }], crossings: [{ line: [[0, -6], [0, 6]], zebra: true }], buildings: [],
    street: { things: [], canopies: [], country: "JP" } };
  const { placed } = placeStreet(scenery, null, 0);
  assert.equal(placed.tactile_pad.length, 1); // no pavement at the southern end
  assert.ok(placed.tactile_pad[0].y > 6);
  assert.equal(placeStreet({ ...scenery, street: { ...scenery.street, country: "other" } }, null, 0).placed.tactile_pad, undefined);
});

test("diamonds before a crossing without signals, chevrons on a mapped shared lane", () => {
  const lane = { id: "a", source_way_id: 7, centerline_m: [[0, 0, 0], [100, 0, 0]] };
  const geometries = new Map([["a", { center: lane.centerline_m, width: 3.2 }]]);
  const map = { lanes: [lane], movements: [], crosswalks: [{ path_m: [[90, -3, 0], [90, 3, 0]] }] };
  const painted = (options, marks = {}) => streetMarks(map, geometries, marks, options).polygons;
  assert.equal(painted({ country: "other" }).length, 0);
  assert.equal(painted({ country: "JP" }).length, 2 * 4); // two diamonds of four strokes
  const chevrons = painted({ country: "JP" }, { shared_ways: [7] }).filter(shape => shape.color === "#3b7dd8");
  assert.ok(chevrons.length >= 16 && chevrons.every(shape => shape.points.every(p => p[1] > 0)), "on the left, the kerb side");
  const inner = { id: "b", source_way_id: 7, centerline_m: [[0, -3.2, 0], [100, -3.2, 0]] };
  geometries.set("b", { center: inner.centerline_m, width: 3.2 });
  const two = streetMarks({ ...map, lanes: [lane, inner], crosswalks: [] }, geometries, { shared_ways: [7] }, { country: "JP" }).polygons;
  assert.ok(two.length === chevrons.length && two.every(shape => shape.points.every(p => p[1] > 0)), "the kerb lane only");
});

test("a drink machine faces the pavement unless a building stands behind it", () => {
  const roads = [{ line: [[-20, 0], [20, 0]], half: 3 }], thing = { kind: "vending", position: [0, 5], yaw: null };
  const yaw = buildings => placeStreet({ roads, buildings, street: { things: [thing], canopies: [], country: "JP" } }, null, 0).placed.vending[0].yaw;
  assert.ok(Math.sin(yaw([])) > 0.9, "its back to the road");
  assert.ok(Math.sin(yaw([{ footprint: [[-2, 5.5], [2, 5.5], [2, 9], [-2, 9]] }])) < -0.9, "its back to the building");
});
