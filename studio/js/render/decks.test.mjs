// Upper decks (raised lanes that pass over another road) are built into their own meshes so the renderer can fade or
// clip them (overlap-view.js). Everything else keeps its old mesh.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildScene } from "./scene-builder.js";
import { STRIDE } from "./geometry.js";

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
  // Union of the opaque mesh and the decks equals what the single mesh held before this change (hash taken then).
  const union = trianglesOf([scene.opaque, ...scene.decks.map(deck => deck.mesh)]);
  assert.equal(createHash("sha256").update(JSON.stringify(union)).digest("hex").slice(0, 16), "9cbb3e0d07fad20c");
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
