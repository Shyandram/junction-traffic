// A real place's first picture has its vehicles: their meshes are asked for while the surroundings are read.
import assert from "node:assert/strict";
import test from "node:test";
import { Renderer } from "./renderer.js";
import { MeshStore } from "./mesh-assets.js";

test("the meshes of the vehicles to be shown are fetched, and said to be there only when they are", async () => {
  let arrive;
  const asked = [], store = new MeshStore([{ key: "car-a", kind: "vehicle", size_m: [4.5, 1.8, 1.5], draws: ["car"] }], key => { asked.push(key); return new Promise(done => { arrive = done; }); });
  const renderer = { realism: true, meshAssets: store };
  const want = () => Renderer.prototype.wantMeshes.call(renderer, { map: {} }, [{ id: "v1", type: "car", length_m: 4.5, width_m: 1.8 }]);
  assert.equal(want(), false);
  await Promise.resolve();
  assert.deepEqual(asked, ["car-a"]);
  arrive({});
  await Promise.all(store.pending.values());
  assert.equal(want(), true);
});

test("the plain view waits for no mesh", () => {
  assert.equal(Renderer.prototype.wantMeshes.call({ realism: false, meshAssets: {} }, { map: {} }, [{}]), true);
});
