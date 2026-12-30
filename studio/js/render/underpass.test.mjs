import assert from "node:assert/strict";
import test from "node:test";
import { buildOccupancy, generateProps } from "./props.js";
import { buildScene } from "./scene-builder.js";
import { cutOut, shade, underpass } from "./underpass.js";

const size = piece => Math.abs(piece.reduce((sum, [x, y], i) => sum + x * piece[(i + 1) % piece.length][1] - piece[(i + 1) % piece.length][0] * y, 0) / 2);

test("the ground is cut away exactly over the hole", () => {
  const pieces = cutOut([[0, 0], [10, 0], [10, 10], [0, 10]], [[[2, 2], [5, 2], [5, 4], [2, 4]], [[4, 3], [6, 3], [6, 6], [4, 6]]]);
  assert(Math.abs(pieces.reduce((sum, piece) => sum + size(piece), 0) - (100 - 6 - 6 + 1)) < 1e-6);
});

test("a ramp is open with walls until a road has its clearance under the ground", () => {
  const lane = y => ({ path: [[0, y, 0], [75, y, -6], [100, y, -6]], width: 3.5 });
  const cut = underpass([lane(0), lane(3.5)], -0.02);
  const east = Math.max(...cut.holes.flat().map(point => point[0]));
  assert(east > 61 && east < 65, `${east}`);                       // 4.6 m and a 0.5 m roof down at 8 %
  assert(cut.walls.every(([a]) => a[1] < 0 || a[1] > 3.5));         // none between the two lanes
  assert.equal(cut.lined.length, 1);                               // one lining for the pair, where its arch fits
  assert(cut.lined[0].width > 6 && cut.lined[0].points.every(point => Math.abs(point[1] - 1.75) < 1e-6 && point[2] < -4.6));
  assert(cut.lined[0].points[0][0] > 61 && cut.roofs.length === 0);        // the arch fits from the mouth, no flat roof
});

test("the street level stays at grade over an underpass", () => {
  const street = { id: "s", centerline_m: [[0, 20, 0], [100, 20, 0]], width_m: 3.5 };
  const tunnel = { id: "t", road_class: "tunnel", centerline_m: [[0, 0, 0], [75, 0, -6], [100, 0, -6]], width_m: 3.5 };
  const built = buildScene({ map: { lanes: [street, tunnel] } });
  assert.equal(built.groundZ, -0.02);
});

test("a tunnel that does not go below the street keeps its lining, and one short of its clearance is open", () => {
  const level = underpass([{ path: [[0, 0, 0], [40, 0, 0]], width: 3.5 }], -0.02);
  assert.equal(level.lined.length, 1);
  assert.equal(level.holes.length, 0);
  const shallow = underpass([{ path: [[0, 0, 0], [50, 0, -4], [100, 0, 0]], width: 3.5 }], -0.02);
  assert.equal(shallow.lined.length, 0);
  assert(shallow.holes.length > 40);
});

test("a long tunnel with a shallow mouth is lined where it is deep", () => {
  const cut = underpass([{ path: [[0, 0, 0], [60, 0, -4.8], [400, 0, -6]], width: 7 }], -0.02);
  assert(cut.lined.length === 1 && cut.lined[0].points.at(-1)[0] === 400 && cut.lined[0].points[0][0] > 55);
});

test("a lower trench beside a higher one is walled from the one up to the other", () => {
  const lane = (y, depth) => ({ path: [[0, y, -depth], [20, y, -depth]], width: 3.5 });
  const cut = underpass([lane(0, 4), lane(3.5, 2)], -0.02);
  assert(cut.walls.some(([a, , top]) => a[1] > 1.75 && a[1] < 2.2 && a[2] === -4 && top === -2));
});

test("the road below ground has a floor out to the trench walls and the feet of the lining, not a slot down to the sky", () => {
  const built = buildScene({ map: { lanes: [{ id: "s", centerline_m: [[0, 20, 0], [100, 20, 0]], width_m: 3.5 },
    { id: "t", road_class: "tunnel", centerline_m: [[0, 0, 0], [75, 0, -6], [100, 0, -6]], width_m: 4 }] } }, { showGuides: false });
  const floor = new Set();
  for (let i = 0; i < built.opaque.length; i += 10) {
    const [x, y, z] = built.opaque.slice(i, i + 3), road = Math.max(-6, -0.08 * x);
    if (x >= 0 && x <= 100 && z < road - 0.02 && z > road - 0.04) floor.add(Math.abs(y).toFixed(1));
  }
  assert(floor.has("2.3") && floor.has("3.3"), [...floor].join());
});

test("a mouth has a head wall with a roof's thickness under it, and the lamps light the inside", () => {
  const lane = { id: "t", road_class: "tunnel", centerline_m: [[0, 0, 0], [75, 0, -6], [120, 0, -6]], width_m: 4 };
  const cut = underpass([{ path: lane.centerline_m, width: 4 }], -0.02);
  const [mouth] = cut.portals;
  assert(-0.02 - mouth.soffit >= 0.4, `${mouth.soffit}`);
  const data = [], vertex = (x, z) => data.push(x, 0, z, 0, 0, 1, 0.5, 0.5, 0.5, 1);
  vertex(mouth.edge[0][0] + 1, -5.5); vertex(110, -5.9); vertex(110, 2);
  shade(data, cut, -0.02);
  // The tunnel is lit: the lamps' light is taken in linear terms, as the shader reads the colour (power 2.2).
  const left = i => (data[i] / 0.5) ** 2.2;
  assert(left(6) < 1.2 && Math.abs(left(16) - 2.5) < 0.01 && data[26] === 0.5, `${left(6)} ${left(16)}`);
});

test("the lamps of an underpass hang under its roof only, not along the open ramps", () => {
  const map = { lanes: [{ id: "s", centerline_m: [[0, 20, 0], [120, 20, 0]], width_m: 3.5 },
    { id: "t", road_class: "tunnel", centerline_m: [[0, 0, 0], [75, 0, -6], [120, 0, -6]], width_m: 4 }] };
  const built = buildScene({ map }), size = covered => generateProps({ map }, { ...built, covered }, { streetlights: false, guardrails: false }).staticMesh.length;
  assert(size(built.covered) > 0 && size(built.covered) < size(undefined));
});

test("a level way through a building is not lined as a tunnel: no arch and no lamps of one", () => {
  const map = { lanes: [{ id: "p", road_class: "tunnel", centerline_m: [[0, 0, 0], [30, 0, 0]], width_m: 3.5 }] };
  assert.equal(buildScene({ map }).covered.length, 1);
  assert.equal(buildScene({ map }, { passages: [{ line: [[-5, 0], [35, 0]] }] }).covered.length, 0);
});

test("the ground stays closed where a track crosses, the walls reach below the floor, and a level passage still keeps things off", () => {
  const path = [[0, 0, 0], [30, 0, -2.4], [60, 0, 0]], cut = underpass([{ path, width: 3.5 }], -0.02, [[[30, -20], [30, 20]]]);
  assert(cut.holes.length > 0 && cut.holes.every(hole => hole.every(([x]) => x < 28 || x > 32)));
  const built = buildScene({ map: { lanes: [{ id: "s", centerline_m: [[0, 20, 0], [100, 20, 0]], width_m: 3.5 },
    { id: "t", road_class: "tunnel", centerline_m: [[0, 0, 0], [75, 0, -6], [100, 0, -6]], width_m: 4 }] } }, { showGuides: false });
  let foot = 0;
  for (let i = 0; i < built.opaque.length; i += 10) {
    const [x, y, z] = built.opaque.slice(i, i + 3);
    if (Math.abs(Math.abs(y) - 2.3) < 0.01 && x > 5 && x < 40 && z < -0.08 * x - 0.04) foot++;
  }
  assert(foot > 0);
  const passage = { lanes: [{ id: "p", road_class: "tunnel", centerline_m: [[0, 0, 0], [30, 0, 0]], width_m: 3.5 }] };
  assert(buildOccupancy(passage, buildScene({ map: passage }).geometries, [], -0.02).blocked(15, 0, 0));
});

test("a turn sweeps wider than its lane, a road that only changes its number of lanes does not", () => {
  const lane = (id, way, x0, x1) => ({ id, width_m: 3, source_segment_id: way, source_start_node: x0, source_end_node: x1, centerline_m: [[x0, 0, 0], [x1, 0, 0]] });
  const map = { lanes: [lane("a", "1", 0, 30), { ...lane("b", "2", 30, 60), centerline_m: [[40, 0, 0], [70, 0, 0]] }],
    movements: [{ id: "m", incoming_lane_id: "a", outgoing_lane_id: "b", path_m: [[30, 0, 0], [40, 0, 0]] }] };
  const taken = scene => buildOccupancy(scene, buildScene({ map: scene }).geometries, [], -0.02).blocked(35, 2, 0);
  assert.equal(taken(map), false);
  assert.equal(taken({ ...map, signal_groups: [{ id: "s", source_node_id: 30, phases: [] }] }), true);
});
