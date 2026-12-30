import assert from "node:assert/strict";
import test from "node:test";
import { MeshBuilder, STRIDE } from "./geometry.js";
import { Renderer } from "./renderer.js";
import { buildScene } from "./scene-builder.js";

test("the globes of a British zebra flash, both together, and a paused picture has them lit", () => {
  const road = { id: "r", centerline_m: [[-40, 0, 0], [40, 0, 0]], width_m: 3.5 };
  const map = { lanes: [road], coordinate_frame: { origin: { lat: 51.5, lon: -0.13 } }, import_metadata: { driving_side: "left" } };
  const built = buildScene({ map }, { showGuides: false, crossings: [{ line: [[0, -3], [0, 3]], zebra: true, style: "zebra" }] });
  assert.equal(built.belisha.length, 2);
  const lit = (timeNs, paused) => {
    const renderer = Object.create(Renderer.prototype), opaque = new MeshBuilder();
    renderer.built = { signalHeads: [], belisha: built.belisha };
    renderer.buildStateOverlays({ signals: {}, timeNs, paused }, opaque, new MeshBuilder());
    const data = opaque.toArray(), glowing = built.belisha.map(([x, y, z]) => {
      for (let i = 0; i < data.length; i += STRIDE) if (data[i + 9] > 1.5 && Math.hypot(data[i] - x, data[i + 1] - y, data[i + 2] - z) < 0.16) return true;
      return false;
    });
    return { glowing, signature: renderer.overlaySignature({ timeNs, paused, signals: {} }) };
  };
  assert.deepEqual(lit(30.2e9).glowing, [true, true]);
  assert.deepEqual(lit(30.7e9).glowing, [false, false]);
  assert.deepEqual(lit(30.7e9, true).glowing, [true, true]);
  assert.notEqual(lit(30.2e9).signature, lit(30.7e9).signature);
});
