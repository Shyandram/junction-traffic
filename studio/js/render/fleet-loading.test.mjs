// A browser may see just the generated models, a full private store or only part of a cached index.
import assert from "node:assert/strict";
import test from "node:test";
import { bodyAsset, riderEntry } from "./body-pose.js";
import { fleet } from "./fleet/catalogue.js";
import { loadStudioMeshes, MeshStore, pickMesh, selectedMesh } from "./mesh-assets.js";
import { Renderer } from "./renderer.js";

const bike = { type: "motorcycle", id: "parked:12", length_m: 1.86, parked: true };
const car = { type: "car", id: "parked:40", length_m: 4.5, parked: true };
function renderer(store) {
  return Object.assign(Object.create(Renderer.prototype), { meshAssets: store, realism: true });
}
const scene = { map: {} };
const storeWith = (rows, fail) => new MeshStore([...rows, ...fleet], key => {
  if (key === fail) throw new Error("missing " + fail);
  return { key };
}, fleet);

test("without an index, camera preloading gets parked cars and bare machines, no riders", async () => {
  const store = await loadStudioMeshes("unavailable", async () => ({ ok: false }));
  const r = renderer(store);
  assert.equal(r.wantMeshes(scene, [bike, car]), false);
  await Promise.all(store.pending.values());
  assert.equal(r.wantMeshes(scene, [bike, car]), true);
  assert.match(r.meshFor(bike, true).key, /^studio_.*_bare$/);
  assert.match(r.meshFor(car, true).key, /^studio_/);
  assert.equal(store.pending.size, 2);
  assert.equal(r.meshAwaited(bike, true), false);
});

test("an in-flight or broken kit changes only the failed choice, never a different vehicle", async () => {
  const rows = [
    { key: "base", size_m: [4.5, 1.8, 1.5], kind: "vehicle", draws: [] },
    { key: "plate", size_m: [4.5, 1.8, 1.5], kind: "extra", draws: [] },
    { key: "combined", size_m: [4.5, 1.8, 1.5], kind: "vehicle", draws: ["car"], mesh: "base", extra: "plate", weight: 1e5 },
  ];
  const store = storeWith(rows, "plate"), r = renderer(store);
  const unchanged = selectedMesh(store, bike, true);
  assert.equal(selectedMesh(store, car).key, "combined");
  assert.equal(r.wantMeshes(scene, [car]), false);
  assert.equal(r.meshAwaited(car, true), true);
  assert.equal(selectedMesh(store, car).key, "combined");
  await Promise.all(store.pending.values());
  assert.deepEqual([...store.failed], ["plate"]);
  assert.equal(selectedMesh(store, bike, true), unchanged);
  assert.equal(selectedMesh(store, car), pickMesh(fleet, car));
  assert.equal(r.wantMeshes(scene, [car]), false);
  await Promise.all(store.pending.values());
  assert.equal(r.wantMeshes(scene, [car]), true);
  assert.equal(r.meshFor(car, true).key, pickMesh(fleet, car).key);
  assert.equal(store.ready(rows[0]).key, "base");
});

test("a failed empty frame or rider keeps the seated, thrown and parked variants in one family", async () => {
  const rows = [
    { key: "tour", size_m: [1.86, 0.7, 1.72], draws: ["motorcycle"], kind: "scooter", weight: 1e5 },
    { key: "tour_bare", size_m: [1.86, 0.7, 1.2], draws: [], kind: "scooter" },
    { key: "person", kind: "rider", draws: [], seats: ["tour"] },
  ];
  const riding = { ...bike, parked: false };
  for (const fail of ["tour", "tour_bare", "person"]) {
    const store = storeWith(rows, fail), r = renderer(store);
    assert.equal(r.wantMeshes(scene, [riding]), false);
    await Promise.all(store.pending.values());
    assert.equal(r.wantMeshes(scene, [riding]), false);
    await Promise.all(store.pending.values());
    const chosen = selectedMesh(store, riding);
    assert.match(chosen.key, /^studio_/);
    assert.equal(r.meshFor(riding).key, chosen.key);
    assert.equal(r.meshFor(bike, true).key, chosen.key + "_bare");
    const body = bodyAsset(store, { source_vehicle_id: bike.id }, [riding]);
    assert.equal(body.key, riderEntry(store.entries, chosen).key);
  }
});
