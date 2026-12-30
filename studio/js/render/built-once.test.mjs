import test from "node:test";
import assert from "node:assert/strict";
import { Renderer } from "./renderer.js";

function stand() {
  const made = [], renderer = Object.create(Renderer.prototype);
  const mesh = { upload() {} };
  Object.assign(renderer, { camera: {}, bodyTemplates: new Map(), carWheelLayouts: new Map(), scenery: null, scenerySerial: 0, realism: false, buildingDetails: true, gl: {}, programs: {},
    groundMesh: mesh, staticMesh: mesh, farHeads: mesh, transparentMesh: mesh, guideMesh: mesh, plainMesh: mesh, gridLines: mesh,
    *sceneryLayerSteps() { made.push(["layer", this.scenery, this.scenerySerial, this.built.groundZ]); },
    updateSigns() { made.push(["signs"]); } });
  return { made, renderer };
}
const map = { lanes: [{ id: "a", centerline_m: [[0, 0, 0], [40, 0, 0]], width_m: 3.5 }] };
const scenery = { buildings: [], areas: [], water: [], trees: [], railways: [], passages: [], islands: [] };

test("surroundings handed to setScene are built with the roads, once", () => {
  const { made, renderer } = stand(), options = { showGuides: true };
  renderer.setScene({ map, agents: [] }, options, { scenery });
  assert.equal(renderer.scenery, scenery);
  assert.equal(renderer.scenerySerial, 1);
  assert.deepEqual(made.map(([what]) => what), ["layer", "signs"]);
  assert.equal(made[0][1], scenery);
  // Built again later (a changed option), the scene keeps them without being handed them.
  renderer.setScene(renderer.scene, renderer.sceneOptions);
  assert.equal(renderer.scenery, scenery);
  assert.equal(renderer.scenerySerial, 1);
});

test("null leaves the old place's surroundings out, and nothing given keeps what there is", () => {
  const { renderer } = stand();
  renderer.scenery = scenery;
  renderer.setScene({ map, agents: [] }, {});
  assert.equal(renderer.scenery, scenery);
  renderer.setScene({ map, agents: [] }, {}, { scenery: null });
  assert.equal(renderer.scenery, null);
});

test("the scene comes in pieces, and surroundings that arrive between two of them are the ones built", () => {
  const { made, renderer } = stand(), other = { ...scenery };
  const steps = renderer.sceneSteps({ map, agents: [] }, {}, { scenery });
  assert.equal(steps.next().done, false);
  assert.deepEqual(made.map(([what]) => what), []);
  renderer.setScenery(other);
  made.length = 0;
  while (!steps.next().done);
  assert.deepEqual(made, []);
  assert.equal(renderer.scenery, other);
});
