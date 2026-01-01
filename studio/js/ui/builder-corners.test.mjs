import assert from "node:assert/strict";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { clearCornerRadius, drawRoad, setCornerRadius, setEntry, setControlType } from "./builder-edit.js";
import { centreRadius, cornerRadiusOf, junctionCorners, kerbRadius, MAX_HANDLE_RADIUS_M, radiusFromHandle } from "./builder-corners.js";
import { junctionAt, newScenario, nodeDegree } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

function build(lines) {
  let doc = newScenario({ id: "corners" });
  for (const points of lines) {
    const picks = points.map(([x, y]) => snapPoint(doc, [x, y], { scale: 4 }));
    doc = drawRoad(doc, picks).doc;
  }
  return doc;
}
const centreOf = doc => doc.nodes.find(node => nodeDegree(doc, node.id) >= 3).id;

test("a four-arm crossing has four corners; the kerb arc is tangent to both kerb lines", () => {
  const doc = build([[[-100, 0], [100, 0]], [[0, -100], [0, 100]]]);
  const id = centreOf(doc);
  const corners = junctionCorners(doc, id);
  assert.equal(corners.length, 4);
  for (const corner of corners) {
    near(corner.phi, Math.PI / 2);
    assert.equal(corner.explicit, false, "no radius set yet: the default is an assumption");
    assert.equal(corner.radius, 8);
    near(corner.kerb, kerbRadius(8, 3.25));
    // the kerb lines of a one-lane-each-way road are 3.25 m off the centre line: the corner point is at (+-3.25, +-3.25)
    near(Math.abs(corner.corner[0]), 3.25); near(Math.abs(corner.corner[1]), 3.25);
    for (const point of corner.arc) near(Math.hypot(point[0] - corner.centre[0], point[1] - corner.centre[1]), corner.kerb);
    for (const tangent of corner.tangentPoints) near(Math.hypot(tangent[0] - corner.centre[0], tangent[1] - corner.centre[1]), corner.kerb);
    // tangent points lie on the kerb lines: x = +-3.25 or y = +-3.25
    const [t1, t2] = corner.tangentPoints;
    assert.ok(Math.abs(Math.abs(t1[0]) - 3.25) < 1e-6 || Math.abs(Math.abs(t1[1]) - 3.25) < 1e-6);
    assert.ok(Math.abs(Math.abs(t2[0]) - 3.25) < 1e-6 || Math.abs(Math.abs(t2[1]) - 3.25) < 1e-6);
  }
  // right turn from the east arm (bearing 0) to the north arm: counter-clockwise neighbour
  const [first] = corners;
  assert.equal(first.key, `${first.roads[0]}|${first.roads[1]}`);
});

test("T junction: the straight-through side has no corner (180 degrees)", () => {
  const doc = build([[[-100, 0], [100, 0]], [[0, 80], [0, 0]]]);
  const corners = junctionCorners(doc, centreOf(doc));
  assert.equal(corners.length, 2);
  for (const corner of corners) near(corner.phi, Math.PI / 2);
});

test("a skewed fork has corners of different angles", () => {
  const doc = build([[[0, 0], [100, 0]], [[100, 0], [160, 60]], [[100, 0], [160, -60]]]);
  const corners = junctionCorners(doc, centreOf(doc));
  assert.ok(corners.length >= 1);
  assert.ok(corners.every(corner => corner.phi > 0 && corner.phi < Math.PI));
});

test("the handle sits on the arc; dragging it to the same place returns the radius, and further out gives a larger one", () => {
  const doc = build([[[-100, 0], [100, 0]], [[0, -100], [0, 100]]]);
  const id = centreOf(doc);
  for (const radius of [4, 8, 15, 30]) {
    const set = setCornerRadius(doc, id, radius).doc;
    for (const corner of junctionCorners(set, id)) {
      near(corner.radius, radius);
      assert.equal(corner.explicit, true);
      near(Math.hypot(corner.handle[0] - corner.centre[0], corner.handle[1] - corner.centre[1]), corner.kerb);
      near(radiusFromHandle(corner, corner.handle), radius, 0.051);
    }
  }
  const [corner] = junctionCorners(doc, id);
  const outward = [corner.handle[0] + corner.bisector[0] * 5, corner.handle[1] + corner.bisector[1] * 5];
  assert.ok(radiusFromHandle(corner, outward) > radiusFromHandle(corner, corner.handle));
  assert.equal(radiusFromHandle(corner, corner.corner), 1.6, "at the corner point the kerb radius is zero, so r is half a lane width");
  assert.equal(radiusFromHandle(corner, [1e6 * corner.bisector[0], 1e6 * corner.bisector[1]]), MAX_HANDLE_RADIUS_M);
  assert.equal(centreRadius(kerbRadius(10, 3.25), 3.25), 10);
});

test("dragging a handle writes the corner's own radius; the other corners keep the junction default", () => {
  let doc = build([[[-100, 0], [100, 0]], [[0, -100], [0, 100]]]);
  const id = centreOf(doc);
  const [corner, other] = junctionCorners(doc, id);
  const radius = radiusFromHandle(corner, [corner.handle[0] + corner.bisector[0] * 2, corner.handle[1] + corner.bisector[1] * 2]);
  doc = setCornerRadius(doc, id, radius, corner.roads).doc;
  assert.deepEqual(junctionAt(doc, id).corner_radii, { [corner.key]: radius });
  assert.equal(cornerRadiusOf(doc, id, ...corner.roads).radius, radius);
  assert.equal(cornerRadiusOf(doc, id, ...other.roads).explicit, false);
  assert.equal(cornerRadiusOf(doc, id, corner.roads[1], corner.roads[0]).radius, radius, "either order finds it, like the compiler");
  doc = clearCornerRadius(doc, id, corner.roads).doc;
  assert.equal(cornerRadiusOf(doc, id, ...corner.roads).explicit, false);
});

test("the radius written by the handle changes what the compiler produces", () => {
  let doc = build([[[-120, 0], [120, 0]], [[0, -120], [0, 120]]]);
  const id = centreOf(doc);
  const end = doc.nodes.find(node => nodeDegree(doc, node.id) === 1);
  doc = setEntry(doc, end.id, { vehicles_per_hour: 200 }).doc;
  doc = setControlType(doc, id, "signal").doc;
  const compile = radius => compileScenario({ ...setCornerRadius(doc, id, radius).doc, id: "corner-test" });
  const small = compile(6), large = compile(14);
  assert.equal(small.ok, true);
  assert.equal(large.ok, true);
  assert.notEqual(small.hashes["map.json"], large.hashes["map.json"]);
  const longest = result => Math.max(...result.map.movements.map(movement => movement.path_m.length));
  assert.ok(longest(large) >= longest(small), "a bigger radius gives a finer arc");
});
