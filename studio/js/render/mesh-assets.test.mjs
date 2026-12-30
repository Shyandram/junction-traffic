import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { MeshStore, loadMeshAssets, meshBox, meshLamps, meshTemplate, parseMeshAsset, pickMesh, rigidPair, walkFrame, walkedDistance } from "./mesh-assets.js";
import { raiseArms } from "./mesh-v2.js";
import { NearLevel } from "./near-level.js";
import { Renderer } from "./renderer.js";
import { directorArms, resolveTemplate } from "./models.js";

// Two triangles: one brake lamp left of the centre line, one head lamp right of it; two frames that differ in height.
function sample(change = {}) {
  const points = [[-2, 0.5, 0.5], [-2, 0.6, 0.5], [-2, 0.5, 0.6], [2, -0.5, 0.5], [2, -0.6, 0.5], [2, -0.5, 0.6]];
  const min = [-2, -1.2, 0], max = [2, 1.2, 2], lod = { vertices: 6, indices: 6, frames_at: 0, colours_at: 120, indices_at: 144 };
  const head = { version: 1, key: "car_test", kind: "vehicle", size_m: [4, 2, 1.5], min, max, frames: 2, stride_m: 1.4,
    lods: [lod, lod], ...change };
  let json = JSON.stringify(head);
  while (json.length % 4) json += " ";
  const buffer = new ArrayBuffer(8 + json.length + 156), view = new DataView(buffer), start = 8 + json.length;
  view.setUint32(0, 0x48534d4a, true);
  view.setUint32(4, json.length, true);
  new Uint8Array(buffer).set(new TextEncoder().encode(json), 8);
  for (let frame = 0; frame < 2; frame++) points.forEach((p, i) => {
    const at = start + frame * 60 + i * 10;
    p.forEach((value, axis) => view.setUint16(at + axis * 2, Math.round((value + (axis === 2 ? frame : 0) - min[axis]) / (max[axis] - min[axis]) * 65535), true));
    view.setInt8(at + 6, 127);
  });
  points.forEach((_, i) => { new Uint8Array(buffer).set([255, 0, 51, i < 3 ? 2 : 3], start + 120 + i * 4); view.setUint16(start + 144 + i * 2, i, true); });
  return buffer;
}
const near = (a, b, tolerance = 1e-3) => assert.ok(Math.abs(a - b) < tolerance, `${a} is not ${b}`);

test("a mesh asset becomes an 11-float template in the unit box, with mirrors allowed past the body", () => {
  const asset = parseMeshAsset(sample());
  const data = meshTemplate(asset);
  assert.equal(data.length, 6 * 11);
  near(data[0], -0.5); near(data[1], 0.25); near(data[2], 0.5 / 1.5);
  near(data[3], 4);                       // the shader divides normals by the box: x normal carries the length
  near(data[6], 1); near(data[8], 0.2); assert.equal(data[9], 1); assert.equal(data[10], 2);
  near(meshTemplate(asset, 0, 1)[2], 1.5 / 1.5);
});

test("broken files are refused instead of drawn", () => {
  assert.throws(() => parseMeshAsset(new ArrayBuffer(16)), /not a JMSH/);
  assert.throws(() => parseMeshAsset(sample({ version: 3 })), /version/);
  assert.throws(() => parseMeshAsset(sample({ frames: 9 })), /truncated/);
  assert.throws(() => parseMeshAsset(sample({ size_m: [4, 0, 1] })), /size/);
  const lod = { vertices: 6, indices: 6, frames_at: 0, colours_at: 120, indices_at: 144 };
  for (const change of [{ lods: [lod] }, { lods: undefined }, { min: undefined }, { frames: undefined }, { frames: 0 },
    { lods: [lod, { ...lod, colours_at: -4 }] }, { lods: [lod, { ...lod, frames_at: undefined }] }]) assert.throws(() => parseMeshAsset(sample(change)), /incomplete/, JSON.stringify(change));
  assert.throws(() => parseMeshAsset(sample({ lods: [lod, { ...lod, vertices: 5 }] })), /outside/);
});

test("glow anchors follow the lamps of the model", () => {
  const lamps = meshLamps(parseMeshAsset(sample()));
  assert.deepEqual(lamps.map(lamp => lamp.kind), [0, 1]);
  assert.ok(lamps[0].p[0] > 0.5 && lamps[0].p[1] < 0 && lamps[1].p[0] < -0.5 && lamps[1].p[1] > 0);
});

test("white lenses at the rear cannot pull a headlamp glow onto the cab doors", () => {
  const asset = parseMeshAsset(sample());
  const lights = meshTemplate(asset);
  // Give both rear corners a white lens tagged like the front one. One shares the front
  // lamp's side, the other would create a second, entirely spurious headlamp.
  const left = lights.slice(0, 3 * 11);
  for (let i = 0; i < left.length; i += 11) left[i + 10] = 3;
  const right = left.slice();
  for (let i = 0; i < right.length; i += 11) right[i + 1] *= -1;
  const mixed = { kind: "vehicle", size_m: asset.size_m, templates: [Float32Array.of(...lights, ...left, ...right)] };
  assert.deepEqual(meshLamps(mixed), meshLamps(asset));
  assert.deepEqual(meshLamps({ kind: "vehicle", size_m: asset.size_m, templates: [left] }), []);
});

test("the glow stays two centimetres beyond the lens, independent of vehicle length", () => {
  const lights = meshTemplate(parseMeshAsset(sample()));
  for (const length of [1.9, 4, 12, 13.6]) {
    const [head, tail] = meshLamps({ kind: "vehicle", size_m: [length, 2, 1.5], templates: [lights] });
    near((head.p[0] - 0.5) * length, 0.02);
    near((tail.p[0] + 0.5) * length, -0.02);
  }
});

const assets = [
  { key: "car_a", kind: "vehicle", size_m: [4.6, 1.8, 1.5], draws: ["car", "car.sedan"] },
  { key: "car_long", kind: "vehicle", size_m: [6, 2, 2], draws: ["car"] },
  { key: "amb_gb", kind: "vehicle", size_m: [5.3, 2.3, 3], draws: ["car.ambulance"], countries: ["GB"] },
  { key: "scooter_1", kind: "scooter", size_m: [1.72, 0.7, 1.7], draws: ["motorcycle"] },
  { key: "scooter_1_bare", kind: "scooter", size_m: [1.72, 0.7, 1.2], draws: [] },
];
const car = { id: "c1", type: "car", length_m: 4.63, width_m: 1.78, height_m: 1.435 };

test("the pick is stable per id, fits the simulated length and leaves known models and other classes alone", () => {
  assert.equal(pickMesh(assets, car).key, "car_a");
  assert.equal(pickMesh(assets, car), pickMesh(assets, { ...car }));
  assert.equal(pickMesh(assets, { ...car, variant: "car.sedan" }).key, "car_a");
  for (const agent of [{ ...car, length_m: 9 }, { ...car, variant: "car.taxi" }, { ...car, type: "bus" }, { ...car, external: true }]) assert.equal(pickMesh(assets, agent), null);
  assert.equal(pickMesh(null, car), null);
});

test("a motorcycle whose rider came off gets the same scooter without its rider", () => {
  const bike = { id: "m", type: "motorcycle", length_m: 1.8, width_m: 0.7 };
  assert.equal(pickMesh(assets, bike).key, "scooter_1");
  assert.equal(pickMesh(assets, bike, true).key, "scooter_1_bare");
});

test("the common vehicle of a place is picked more often, and two looks can share one bare machine", () => {
  const entries = [
    { key: "cvt_1", kind: "scooter", size_m: [1.85, 0.7, 1.7], draws: ["motorcycle"], countries: ["TW"], bare: "cvt_bare" },
    { key: "naked", kind: "scooter", size_m: [1.85, 0.7, 1.7], draws: ["motorcycle"], weight: 0.25 },
    { key: "cvt_bare", kind: "scooter", size_m: [1.85, 0.7, 1.2], draws: [] },
  ];
  const bike = i => ({ id: `m${i}`, type: "motorcycle", length_m: 1.8 });
  const picks = Array.from({ length: 1000 }, (_, i) => pickMesh(entries, bike(i), false, "TW").key);
  const common = picks.filter(key => key === "cvt_1").length;
  assert(common > 730 && common < 870, `${common} of 1000`);
  assert.equal(pickMesh(entries, bike(0), false, "US").key, "naked");
  const scooter = picks.indexOf("cvt_1");
  assert.equal(pickMesh(entries, bike(scooter), true, "TW").key, "cvt_bare");
});

test("a mesh keeps its proportions, scaled to the simulated length", () => {
  const box = meshBox(assets[0], car);
  near(box.length_m, 4.63); near(box.width_m, 1.8 * 4.63 / 4.6); near(box.height_m, 1.5 * 4.63 / 4.6);
});

test("a vehicle that exists in one country is drawn there only", () => {
  const ambulance = { id: "a", type: "car", variant: "car.ambulance", length_m: 5.304 };
  assert.equal(pickMesh(assets, ambulance, false, "GB").key, "amb_gb");
  assert.equal(pickMesh(assets, ambulance, false, "TW"), null);
});

test("an unplaced scene's library vehicle is drawn as the Taiwanese one, whose composition it was drawn from", () => {
  const taxi = [{ key: "taxi", kind: "vehicle", size_m: [4.6, 1.8, 1.6], draws: ["car", "car.taxi"], countries: ["TW"] }];
  const agent = { ...car, variant: "car.taxi" };
  assert.equal(pickMesh(taxi, agent, false, null).key, "taxi");
  assert.equal(pickMesh(taxi, agent, false, "GB"), null);
  assert.equal(pickMesh(taxi, car, false, null), null, "a class-only agent says nothing about Taiwan");
});

test("a response vehicle of the core is drawn as that service where there is a mesh for it, else as its class", () => {
  const entries = [...assets, { key: "police", kind: "vehicle", size_m: [4.6, 1.8, 1.7], draws: ["car.police"], countries: ["TW"] }];
  const responder = { ...car, response_role: "police" };
  assert.equal(pickMesh(entries, responder, false, "TW").key, "police");
  assert.equal(pickMesh(entries, responder, false, "GB").key, "car_a");
  assert.equal(pickMesh(entries, { ...car, response_role: "ambulance" }, false, "TW").key, "car_a");
});

test("a derived entry is its base mesh with an extra part, ready when both are", async () => {
  const entries = [{ key: "sedan", kind: "vehicle", size_m: [4, 2, 1.5], draws: [] },
    { key: "police", kind: "vehicle", size_m: [4, 2, 1.5], draws: ["car.police"], mesh: "sedan", extra: "kit" }, { key: "kit", kind: "extra", size_m: [4, 2, 1.5], draws: [] }];
  const asked = [];
  const store = new MeshStore(entries, async key => { asked.push(key); return { key, size_m: [4, 2, 1.5] }; });
  assert.equal(store.ready(entries[1]), null);
  assert.ok(store.awaited(entries[1]));
  await Promise.all(store.pending.values());
  const police = store.ready(entries[1]);
  assert.deepEqual([police.key, police.extra.key], ["sedan", "kit"]);
  assert.equal(police, store.ready(entries[1]), "the same object every frame");
  assert.deepEqual(asked.sort(), ["kit", "sedan"]);
  // A livery's paint goes with the mesh that is drawn, so that a place without that mesh keeps the template's colour.
  entries[1].paint = "#0e132b";
  store.assets.delete("police");
  assert.equal(meshBox(store.ready(entries[1]), { length_m: 4 }).paint, "#0e132b");
  assert.equal("paint" in meshBox(store.ready(entries[0]), { length_m: 4 }), false);
  // Drawn at its own size, both parts alike, whatever length the simulator gives the agent.
  entries[1].trueSize = true;
  store.assets.delete("police");
  const sized = store.ready(entries[1]);
  assert.deepEqual([sized, sized.extra].map(part => meshBox(part, { length_m: 6 }).length_m), [4, 4]);
});

test("an articulated vehicle without articulation is split nose to tail inside its own length", () => {
  const lorry = { id: "a", type: "articulated_vehicle", variant: "articulated_vehicle.semi_trailer", length_m: 16.5, position_m: [100, 0, 0], yaw_rad: 0 };
  const [tractor, trailer] = rigidPair(lorry);
  near(tractor.position_m[0] + tractor.length_m / 2, 108.25); near(trailer.position_m[0] - trailer.length_m / 2, 91.75);
  assert.deepEqual([tractor.id, trailer.id, tractor.type, trailer.type], ["a:tractor", "a:trailer", "tractor", "trailer"]);
  assert.equal(rigidPair({ ...lorry, variant: "articulated_vehicle.full_trailer" }), null);
  assert.equal(rigidPair(car), null);
  // Where the record has the two halves, they are drawn there, at their own headings.
  const articulation = { tractor: { position_m: [106, 2, 0], yaw_rad: 0.3, length_m: 6 }, trailer: { position_m: [97, -1, 0], yaw_rad: 0.1, length_m: 13.6 } };
  const [front, back] = rigidPair({ ...lorry, articulation });
  assert.deepEqual([front.position_m, front.yaw_rad, back.position_m, back.yaw_rad], [[106, 2, 0], 0.3, [97, -1, 0], 0.1]);
});

test("each mesh is fetched once, when first asked for, and a damaged one costs only its own kind", async () => {
  const asked = [];
  const store = await loadMeshAssets("x", async url => {
    asked.push(url);
    if (url === "x/index.json") return { ok: true, json: async () => ({ version: 2, assets: [
      { key: "car_test", kind: "vehicle", size_m: [4, 2, 1.5], draws: ["car"] }, { key: "gone", kind: "vehicle", size_m: [4, 2, 1.5], draws: ["bus"] }] }) };
    return url === "x/car_test.jmsh" ? { ok: true, arrayBuffer: async () => sample() } : { ok: false, status: 404 };
  });
  assert.deepEqual(asked, ["x/index.json"]);
  for (let i = 0; i < 3; i++) for (const entry of store.entries) assert.equal(store.ready(entry), null);
  assert.equal((await store.loadAll()).length, 1);
  assert.equal(store.ready(store.entries[0]).key, "car_test");
  assert.equal(store.ready(store.entries[1]), null);
  assert.deepEqual(asked.slice(1), ["x/car_test.jmsh", "x/gone.jmsh"]);
});

test("a director's gesture turns the arm and everything below it", () => {
  const joints = [["Bip01", -1, [0, 0, 1]], ["Bip01 R UpperArm", 0, [0, -0.2, 1.4]], ["Bip01 R Forearm", 1, [0, -0.2, 1.1]],
    ["Bip01 R Hand", 2, [0, -0.2, 0.85]], ["Bip01 R Finger0", 3, [0, -0.2, 0.75]]].map(([name, parent, bind]) => ({ name, parent, bind }));
  const pose = raiseArms(joints, { root: [0, 0, 1], turn: joints.map(() => [0, 0, 0, 1]) }, { R: [[0, -1, 0], [0, -1, 0]] });
  const out = skinned => [skinned[0], skinned[1], skinned[2], skinned[3]];
  assert.deepEqual(out(pose.turn[0]), [0, 0, 0, 1]);
  for (let j = 1; j < 5; j++) near(Math.abs(pose.turn[j][0]), Math.SQRT1_2);
  const { role, arms } = directorArms("director_police_stop");
  assert.equal(role, "police");
  assert.ok(arms.R[0][0] > 0.1 && arms.L[0][2] < -0.1, "the right arm is raised forward, the left hangs");
});

test("the walk pose depends on the ground covered, not on the clock", () => {
  const person = { key: "p", kind: "pedestrian", frames: 9, stride_m: 1.6, size_m: [0.4, 0.5, 1.75] };
  const at = (distance, speed = 1.3) => walkFrame(person, { speed }, distance);
  assert.equal(at(0), 0); assert.equal(at(0.81), 4); assert.equal(at(1.6 * 3 + 0.01), 0);
  assert.equal(at(0.81, 0), 8);           // standing
});

test("the ground covered ignores a change of heading and a jump in the replay", () => {
  const walked = new Map(), step = (x, yaw_rad = 0) => walkedDistance(walked, { id: "w", position_m: [x, 0, 0], yaw_rad });
  assert.equal(step(200), 0); near(step(200.5), 0.5); near(step(200.5, 0.4), 0.5); near(step(20), 0.5); near(step(20.2), 0.7);
});

test("without the asset folder the loader reports nothing to draw", async () => {
  assert.equal(await loadMeshAssets("x", async () => ({ ok: false, status: 404 })), null);
});

const folder = new URL("../../assets/meshes/", import.meta.url);
test("every shipped mesh parses, is listed and has its credit", { skip: !existsSync(folder) }, () => {
  const { assets: entries } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  const credits = readFileSync(new URL("CREDITS.md", folder), "utf8");
  for (const { key, size_m, draws, mesh, extra } of entries) {
    // A derived entry has no file of its own: its two parts are listed, and checked, beside it.
    if (mesh) { assert.ok([mesh, extra].every(part => entries.some(entry => entry.key === part && !entry.mesh)), key); assert.ok(credits.includes(`\`${key}\``), `${key} has no credit`); continue; }
    const file = readFileSync(new URL(`${key}.jmsh`, folder));
    const asset = parseMeshAsset(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    assert.equal(asset.key, key);
    assert.deepEqual(asset.size_m, size_m);
    assert.ok(Array.isArray(draws));
    assert.ok(credits.includes(`\`${key}\``), `${key} has no credit`);
    for (let lod = 0; lod < asset.lods.length; lod++) assert.ok(meshTemplate(asset, lod, asset.frames - 1).every(Number.isFinite));
    if (asset.kind === "pedestrian" || asset.kind === "rider") assert.ok(asset.stride_m > 1 && asset.stride_m < 1.9 && asset.size_m[2] > 1.5 && asset.size_m[2] < 2, `${key} stride ${asset.stride_m}`);
    else if (asset.kind !== "extra") assert.deepEqual([...new Set(meshLamps(asset).map(lamp => lamp.kind))].sort(),
      key.startsWith("bicycle") ? [] : key.startsWith("trailer") ? [1] : [0, 1], `${key} lacks head or brake lamps`);
  }
});

// A near level whose GPU side only remembers what it was given.
function recording(asset, agents, leftTraffic = false) {
  const near = new NearLevel(null, null, null, null);
  near.leftTraffic = leftTraffic;
  const got = {};
  near.models.set(asset.key, { asset, agents, data: null, parts: null, joints: null, model: { upload: (data, parts, count, joints) => Object.assign(got, { parts, joints }) } });
  near.upload(() => {});
  return got;
}

test("nobody sits at the wheel of a parked vehicle, nor on the left where traffic keeps left", () => {
  const asset = { key: "car", kind: "vehicle", size_m: [4.6, 1.8, 1.5], parts: ["body", "wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr", "glass", "lamps_front", "lamps_rear", "driver"].map(name => ({ name, pivot: [0, 0, 0], radius: 0 })) };
  const agent = { id: "c", position_m: [0, 0, 0], yaw_rad: 0, length_m: 4.6 };
  const hidden = (more, left) => (recording(asset, [{ ...agent, ...more }], left).parts[2] >> 8) & 1;
  assert.equal(hidden({}), 0);
  assert.equal(hidden({ roadside_stop_kind: "parked" }), 1);
  assert.equal(hidden({}, true), 1);
  // A car whose interior may be mirrored keeps its driver where traffic keeps left: he sits on the right.
  asset.rhd = true;
  asset.mirrored = { ...asset, key: "car:rhd" };
  const left = new NearLevel(null, null, null, null);
  left.leftTraffic = true;
  left.models.set("car:rhd", { asset: asset.mirrored, agents: [], model: {} });
  left.add(asset, agent);
  assert.equal(left.models.get("car:rhd").agents.length, 1);
  const got = {};
  left.models.get("car:rhd").model = { upload: (data, parts) => { got.parts = parts; } };
  left.upload(() => {});
  assert.equal((got.parts[2] >> 8) & 1, 0);
});

test("a director's figure is posed to the gesture, not left standing idle", () => {
  const added = [];
  const renderer = { scene: { map: { lanes: [] } }, models: new Map(), laneLines: new Map(), near: { add: (mesh, agent) => added.push(agent) },
    meshFor: () => ({ key: "p", kind: "pedestrian", near: {}, joints: [], size_m: [0.5, 0.6, 1.75] }) };
  for (const name of ["director_flagger_stop", "prop_director_flagger_stop", "director_flagger_stop_mirror", "prop_director_flagger_stop_mirror"]) renderer.models.set(name, {});
  Renderer.prototype.addDirectors.call(renderer, new Map(), { timeNs: 0, directors: [{ id: "f", role: "flagger", position_m: [0, 0, 0], gesture: "stop", yaw_rad: 0 }] }, { night: 0 }, true);
  assert.equal(added.length, 1);
  assert.ok(added[0].arms?.R && added[0].arms?.L, "both arms are posed");

  // The near level turns those arms: the joints it uploads differ from the idle ones.
  const joints = [["Bip01", -1, [0, 0, 1]], ["Bip01 R UpperArm", 0, [0, -0.2, 1.4]], ["Bip01 R Forearm", 1, [0, -0.2, 1.1]], ["Bip01 R Hand", 2, [0, -0.2, 0.85]]].map(([name, parent, bind]) => ({ name, parent, bind }));
  const still = { turn: joints.map(() => [0, 0, 0, 1]), root: [0, 0, 1] };
  const buffer = new ArrayBuffer(256);
  new Float32Array(buffer, 0, 3 + 4 * joints.length).set([...still.root, ...still.turn.flat()]);
  const person = { key: "p", kind: "pedestrian", size_m: [0.5, 0.6, 1.75], stride_m: 1.4, joints, parts: [{ name: "body", pivot: [0, 0, 0], radius: 0 }], buffer, start: 0,
    clipData: {}, clips: { idle: { at: 0, frames: 1, period_s: 8 }, walk: { at: 0, frames: 1, period_s: 1 } } };
  const stand = { id: "f", position_m: [0, 0, 0], height_m: 1.75 };
  const idle = [...recording(person, [stand]).joints], posed = [...recording(person, [{ ...stand, arms: added[0].arms }]).joints];
  assert.ok(posed.some((value, i) => Math.abs(value - idle[i]) > 0.1), "the arms moved");
});

test("neighbouring walkers differ: consecutive ids take different people and clothing colours, the same id always the same", () => {
  const people = Array.from({ length: 9 }, (_, i) => ({ key: `person_${i}`, kind: "pedestrian", size_m: [0.4, 0.5, 1.75], draws: ["pedestrian"] }));
  const walker = n => ({ id: `walker-${n}`, type: "pedestrian", height_m: 1.7 });
  const picks = Array.from({ length: 300 }, (_, i) => pickMesh(people, walker(i + 1)).key);
  const looks = picks.map((key, i) => `${key} ${meshBox(people[Number(key.slice(7))], walker(i + 1)).cloth}`);
  for (let i = 0; i + 3 < picks.length; i++) assert.equal(new Set(picks.slice(i, i + 4)).size, 4, `four in a row from walker-${i + 1}`);
  for (const key of new Set(picks)) assert.ok(picks.filter(other => other === key).length >= 20, "every person is used");
  assert.ok(new Set(looks).size >= 60, `${new Set(looks).size} different looks`);
  assert.equal(pickMesh(people, walker(7)), pickMesh(people, walker(7)));
  assert.equal("cloth" in meshBox({ key: "worker_07", kind: "pedestrian", size_m: [0.4, 0.6, 1.8] }, walker(1)), false, "a uniform keeps its colour");
});

test("Britain's ambulance is the British one, at its own size, and Taiwan uses the template", { skip: !existsSync(new URL("ambulance_gb.jmsh", folder)) }, () => {
  const { assets: entries } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  const variant = { id: "a1", type: "car", variant: "car.ambulance", length_m: 5.304 };
  const role = { id: "a2", type: "car", response_role: "ambulance", length_m: 5.304 };
  for (const agent of [variant, role]) assert.equal(pickMesh(entries, agent, false, "GB")?.key, "ambulance_gb", agent.id);
  // A plain car sent as an ambulance stays a car: the body is picked by role only where the sizes fit, as in Taiwan.
  assert.notEqual(pickMesh(entries, { ...role, length_m: 4.5 }, false, "GB")?.key, "ambulance_gb");
  assert.equal(pickMesh(entries, variant, false, "TW"), null);
  assert.notEqual(pickMesh(entries, variant, false, "US")?.key, "ambulance_gb");
  const british = entries.find(entry => entry.key === "ambulance_gb");
  assert.ok(british.trueSize && british.rightHand && !british.rhd, "drawn at its own size, built right-hand drive, never mirrored");
});

test("a mesh built right-hand drive keeps its driver where traffic keeps left", () => {
  const asset = { key: "amb", kind: "vehicle", rightHand: true, size_m: [6, 2.5, 3], parts: ["body", "driver"].map(name => ({ name, pivot: [0, 0, 0], radius: 0 })) };
  const got = recording(asset, [{ id: "a", position_m: [0, 0, 0], yaw_rad: 0, length_m: 6 }], true);
  assert.equal((got.parts[2] >> 1) & 1, 0);
});

test("the British ambulance has a light bar that can flash, half by half", { skip: !existsSync(new URL("ambulance_gb.jmsh", folder)) }, () => {
  const data = readFileSync(new URL("ambulance_gb.jmsh", folder));
  const headBytes = data.readUInt32LE(4), head = JSON.parse(data.subarray(8, 8 + headBytes));
  const parts = new Set();
  for (let i = 0; i < head.near.vertices; i++) parts.add(data[8 + headBytes + head.near.vertex_at + i * 36 + 25]);
  assert.ok(parts.has(15) && parts.has(16), [...parts].join());
});

// A country's own body or livery for a selection rule: [country, library variant, role, the entry that draws it, sim length].
const OWN = [["US", "car.ambulance", "ambulance", "ambulance_us", 5.304], ["GB", "car.police", "police", "car_police_gb", 4.69],
  ["US", "car.police", "police", "car_police_us", 4.69]];
test("a country's emergency vehicles are its own", { skip: !existsSync(new URL("ambulance_gb.jmsh", folder)) }, () => {
  const { assets: entries } = JSON.parse(readFileSync(new URL("index.json", folder), "utf8"));
  for (const [country, variant, role, key, length_m] of OWN) {
    assert.equal(pickMesh(entries, { id: "v", type: "car", variant, length_m }, false, country)?.key, key);
    assert.equal(pickMesh(entries, { id: "r", type: "car", response_role: role, length_m }, false, country)?.key, key);
  }
});

test("each ambulance flashes on both sides, at the front and at the back", { skip: !existsSync(new URL("ambulance_gb.jmsh", folder)) }, () => {
  for (const key of ["ambulance_gb", "ambulance_us_body"]) {
    const data = readFileSync(new URL(`${key}.jmsh`, folder));
    const headBytes = data.readUInt32LE(4), head = JSON.parse(data.subarray(8, 8 + headBytes));
    const seen = new Set();
    for (let i = 0; i < head.near.vertices; i++) {
      const at = 8 + headBytes + head.near.vertex_at + i * 36, part = data[at + 25];
      if (part === 15 || part === 16) seen.add(`${part} ${data.readFloatLE(at) > 0 ? "front" : "back"}`);
    }
    assert.deepEqual([...seen].sort(), ["15 back", "15 front", "16 back", "16 front"], key);
  }
});

test("retired vehicles stay procedural even with a stale mesh index", () => {
  const stale = ["tractor_daf", "ambulance_tw"].map((key, i) => ({ key, draws: [i ? "car.ambulance" : "tractor"], size_m: [i ? 5.304 : 6] }));
  const store = new MeshStore([...stale, { key: "old", mesh: "tractor_daf" }], assert.fail);
  assert.deepEqual(store.entries, []);
  assert.equal(store.ready(stale[0]), null);
  assert.equal(store.pending.size, 0);
  const role = { type: "car", response_role: "ambulance", length_m: 5.304 };
  const names = new Set(["car", "ambulance"]);
  for (const agent of [role, { ...role, variant: "car.ambulance" }]) {
    assert.equal(pickMesh(stale, agent, false, "TW"), null);
    assert.equal(resolveTemplate(names, agent), "ambulance");
  }
  assert.equal(resolveTemplate(names, { ...role, length_m: 4.5 }), "car");
  assert.equal(pickMesh(stale, { type: "tractor", length_m: 6 }), null);
});
