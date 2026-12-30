import assert from "node:assert/strict";
import test from "node:test";
import { MeshBuilder, STRIDE } from "./geometry.js";
import { Renderer } from "./renderer.js";

function ringVertices(mesh, x, y, z, radius) {
  const ring = new Set();
  for (let i = 0; i < mesh.data.length; i += STRIDE) {
    const [vx, vy, vz] = mesh.data.slice(i, i + 3);
    if (Math.abs(vz - z) > 1e-9 || Math.hypot(vx - x, vy - y) > radius + 1e-9) continue;
    assert.ok(Math.abs(Math.hypot(vx - x, vy - y) - radius) < 1e-9);
    ring.add(Math.atan2(vy - y, vx - x).toFixed(9));
  }
  return ring.size;
}

test("measurement points and contact markers use round profiles at their reported positions", () => {
  const opaque = new MeshBuilder(), transparent = new MeshBuilder();
  Renderer.prototype.buildOverlays.call({}, {
    agents: [],
    measurementPoints: [{ position: [5, 8, 3], type: "lidar" }],
    markers: [{ position: [4, 6, 2], kind: "contact", age: 0, life: 1 }],
  }, opaque, transparent);
  assert.equal(ringVertices(opaque, 5, 8, 3 + 0.055, 0.11), 16);
  assert.equal(ringVertices(transparent, 4, 6, 2 + 6.2, 0.09), 12);
});

test("each weather guide corner has a round post between the reported floor and ceiling", () => {
  const mesh = new MeshBuilder();
  Renderer.prototype.buildStateOverlays.call({ built: { signalHeads: [] } }, {
    weather: { volumes: [{ min_m: [2, 3, 1], max_m: [4, 7, 5] }] },
  }, new MeshBuilder(), mesh);
  for (const [x, y] of [[2, 3], [4, 3], [4, 7], [2, 7]]) {
    assert.equal(ringVertices(mesh, x, y, 1, 0.06), 12);
    assert.equal(ringVertices(mesh, x, y, 5, 0.06), 12);
  }
});
