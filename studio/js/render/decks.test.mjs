// Upper decks (raised lanes that pass over another road) are built into their own meshes so the renderer can fade or
// clip them (overlap-view.js). Everything else keeps its old mesh.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildScene, laneGeometry } from "./scene-builder.js";
import { MATERIAL, STRIDE } from "./geometry.js";

const lane = (id, centerline_m, road_class) => ({ id, centerline_m, successors: [], width_m: 3.5, allowed_types: ["car"], ...(road_class && { road_class }) });
// The `staged` smoke scene's shape: a ground lane with raised lanes right above it, plus a bridge that crosses nothing.
const map = { lanes: [lane("ground", [[0, 0, 0], [180, 0, 0]]), lane("ramp", [[0, 0, 8], [35, 0, 8]]),
  lane("span", [[45, 0, 8], [125, 0, 8]], "bridge"), lane("far", [[0, 40, 8], [100, 40, 8]], "bridge")] };

const trianglesOf = arrays => {
  const out = [];
  for (const array of arrays) {
    for (let i = 0; i + 3 * STRIDE <= array.length; i += 3 * STRIDE) out.push(Array.from(array.slice(i, i + 3 * STRIDE), value => value.toFixed(5)).join(","));
  }
  return out.sort();
};
const verticesOf = array => Array.from({ length: array.length / STRIDE }, (_, i) => array.slice(i * STRIDE, i * STRIDE + 3));

test("a repeated road station draws a vertical sidewall at the authored lane width", () => {
  const path = y => [[0, y, 0], [8, y, 0], [8, y, 0.84], [18, y, 0.84]];
  const center = lane("step", path(0));
  for (const road of [center, { ...center, left_boundary_m: path(1.75), right_boundary_m: path(-1.75) }]) {
    const geometry = laneGeometry(road);
    assert.deepEqual(geometry.left.filter(point => point[0] === 8), [[8, 1.75, 0], [8, 1.75, 0.84]]);
    assert.deepEqual(geometry.right.filter(point => point[0] === 8), [[8, -1.75, 0], [8, -1.75, 0.84]]);
    const { opaque } = buildScene({ map: { lanes: [road] } });
    const face = Array.from({ length: opaque.length / STRIDE }, (_, i) => opaque.slice(i * STRIDE, i * STRIDE + 6))
      .filter(([x, , z, nx]) => x === 8 && z > 0 && nx < -0.99);
    assert.ok(face.some(([, y, z]) => y === 1.75 && Math.abs(z - 0.848) < 1e-5));
    assert.ok(face.some(([, y, z]) => y === -1.75 && Math.abs(z - 0.008) < 1e-5));
    const paint = [];
    for (let i = 0; i < opaque.length; i += STRIDE) {
      const [x, , z, nx, ny, nz] = opaque.slice(i, i + 6);
      if (x === 8 && Math.abs(Math.hypot(nx, ny, nz) - (1 + MATERIAL.paint)) < 1e-6) paint.push([z, nz]);
    }
    assert.ok(paint.some(([z]) => Math.abs(z - 0.03) < 1e-6));
    assert.ok(paint.some(([z]) => Math.abs(z - 0.87) < 1e-6));
    assert.ok(paint.every(([, nz]) => nz > 0), "lane markings lie on the two treads of the step");
  }
});

test("the terrain sits below the surveyed side of a banked road", () => {
  const banked = { ...lane("banked", [[0, 0, 0], [16, 2, 0]]),
    left_boundary_m: [[0, 1.75, 0], [16, 3.75, 0]],
    right_boundary_m: [[0, -1.75, -0.1], [16, 0.25, -0.4]] };
  const tunnel = lane("tunnel", [[0, 15, -4], [16, 15, -4]], "tunnel");
  const built = buildScene({ map: { lanes: [banked, tunnel] } });
  assert.ok(Math.abs(built.groundZ + 0.42) < 1e-9);
});

test("a raised lane that passes over another lane is a deck with its own mesh; one that crosses nothing is not", () => {
  const scene = buildScene({ map });
  assert.deepEqual(scene.decks.map(deck => deck.id).sort(), ["ramp", "span"]);
  for (const deck of scene.decks) {
    assert.deepEqual(deck.under, ["ground"]);
    assert(deck.mesh.length > 0);
    assert.equal(deck.zMax > 7.9 && deck.zMax < 8.5, true);
    assert.equal(deck.width, 3.5);
    assert(deck.center.length >= 2);
  }
});

test("deck geometry leaves the opaque mesh and nothing is lost or added", () => {
  const scene = buildScene({ map });
  const nearRoad = verticesOf(scene.opaque).filter(([, y]) => Math.abs(y) < 5);
  assert(nearRoad.every(([, , z]) => z < 7), "no deck vertex stays in the opaque mesh");
  assert(scene.decks.every(deck => verticesOf(deck.mesh).some(([, , z]) => z > 7)));
  // Union of the opaque mesh and the decks, including the flared bridge piers. Re-taken when piers were planned around the
  // roads below (bridge-piers.js): the span over the ground lane now stands on frames.
  // Re-taken when ends in the air were closed: twelve triangles added, the ramp's two end walls to the ground and four end
  // faces of the deck's depth over the ground lane.
  const union = trianglesOf([scene.opaque, ...scene.decks.map(deck => deck.mesh)]);
  assert.equal(createHash("sha256").update(JSON.stringify(union)).digest("hex").slice(0, 16), "cf58e38dec1e1246");
});

test("a bridge pier widens continuously toward the deck soffit", () => {
  // By itself: over the ground lane of `map` it stands on a frame astride it (bridge-piers.js).
  const pier = verticesOf(buildScene({ map: { lanes: [map.lanes[2]] } }).opaque).filter(([x, y, z]) => Math.abs(x - 45) < 0.8 && Math.abs(y) < 1.5 && z < 7.11);
  const widths = [...new Set(pier.filter(([, , z]) => z >= 5.71).map(([, , z]) => z))]
    .sort((a, b) => a - b)
    .map(height => Math.max(...pier.filter(([, , z]) => z === height).map(([, y]) => Math.abs(y))));
  assert(widths.length >= 5);
  assert(widths.every((width, i) => !i || width > widths[i - 1]));
  assert(widths.at(-1) > 1.3);
});

test("scenes with no overlap have no decks and keep a non-empty opaque mesh", () => {
  const scene = buildScene({ map: { lanes: [map.lanes[0], map.lanes[3]] } });
  assert.deepEqual(scene.decks, []);
  assert(scene.opaque.length > 0);
});

test("a deck's `under` lists every lane it passes over", () => {
  const two = { lanes: [lane("g1", [[0, 0, 0], [100, 0, 0]]), lane("g2", [[50, -30, 0], [50, 30, 0]]), lane("up", [[0, 0, 8], [100, 0, 8]])] };
  assert.deepEqual(buildScene({ map: two }).decks.find(deck => deck.id === "up").under.sort(), ["g1", "g2"]);
});
