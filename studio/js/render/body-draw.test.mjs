// The renderer's own frame with whole bodies in it: Renderer.render on a GL that draws nothing, and what it handed to the near
// level, the ordinary batches and the overlays. The shader's part is in near-level.render.test.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { interpolateObservation } from "../sources/common.js";
import { detachedWheelMask } from "./mesh-v2.js";
import { vehiclePoint } from "./cockpit.js";
import { adaptCoreFrame } from "../sources/core-frame-adapter.js";
import { figureState, riderEntry, stateMatrices } from "./body-pose.js";
import { builtInVehicle, fleet } from "./fleet/catalogue.js";
import { MeshStore, parseMeshAsset, pickMesh } from "./mesh-assets.js";
import { driverHead, OWN_CABIN_FLAG } from "./driver-eye.js";
import { Renderer } from "./renderer.js";

const folder = new URL("../../assets/meshes/", import.meta.url);
const skip = !existsSync(new URL("index.json", folder)) && "no meshes";
const compiled = existsSync(new URL("../../../native/scene/assets.json", import.meta.url));
const entries = skip ? [] : JSON.parse(readFileSync(new URL("index.json", folder), "utf8")).assets;
if (!compiled) entries.push(...fleet.filter(m => m.key.startsWith("studio_classic125") || m.key === "studio_saloon"));
const assets = new MeshStore(entries, key => {
  if (key.startsWith("studio_")) return builtInVehicle(key);
  const bytes = readFileSync(new URL(`${key}.jmsh`, folder));
  return parseMeshAsset(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
});
await assets.loadAll();

// The core's rows with the road `lift` metres up, so that a road assumed at zero shows.
const lines = readFileSync(new URL("../sources/core-bodies.fixture.jsonl", import.meta.url), "utf8").trim().split("\n")
  .map(line => JSON.parse(line)).filter(row => row.type === "frame");
function observe(raw, lift = 3) {
  const observation = structuredClone(raw.observation);
  for (const agent of observation.agents) agent.position_m[2] = (agent.position_m[2] ?? 0) + lift;
  for (const row of [...observation.riders ?? [], ...observation.ragdolls ?? []]) {
    row.ground_z_m = lift;
    if (row.position_m) row.position_m[2] += lift;
    for (const joint of row.joints) joint[2] += lift;
  }
  return { ...observation, agents: adaptCoreFrame(observation, { riders: observation.riders, ragdolls: observation.ragdolls }) };
}
function handOver(kind) {
  const i = lines.findIndex(row => row.observation[kind]?.length);
  return [observe(lines[i - 1]), observe(lines[i])];
}

globalThis.window ??= { devicePixelRatio: 1 };
const gl = new Proxy({ checkFramebufferStatus: () => 1 }, { get: (own, key) => key in own ? own[key] : /^[A-Z][A-Z0-9_]*$/.test(key) ? 1 : (own[key] = () => ({})) });
const canvas = { width: 960, height: 540, clientWidth: 960, clientHeight: 540, getContext: () => gl };
function studio(meshes, coordinate_frame) {
  const renderer = new Renderer(canvas);
  assert(renderer.setRealism(true), renderer.realismError);
  renderer.setMeshAssets(meshes);
  renderer.setScene({ manifest: {}, map: { coordinate_frame, lanes: [{ id: "a", centerline_m: [[0, 0, 3], [900, 0, 3]], width_m: 3.5 }], movements: [], stop_lines: [], signal_groups: [] } });
  return renderer;
}
// One frame seen from ten metres off `at`; returns the ordinary batches and the view the overlays got.
function draw(renderer, observation, at) {
  Object.assign(renderer.camera, { target: [...at], distance: 10, pitch: 0.5 });
  const out = {};
  renderer.drawAgentGroups = groups => { out.groups = groups; };
  renderer.buildStateOverlays = () => {};
  renderer.buildOverlays = view => { out.view = view; };
  renderer.render({ agents: observation.agents, signals: {}, time_ns: observation.time_ns, layers: {}, colorMode: "natural" });
  return out;
}
const inNear = (renderer, id) => [...renderer.near.models.values()].flatMap(entry => entry.agents.map((agent, i) => ({ entry, i, agent }))).find(x => x.agent.id === id);
const batched = (groups, id) => [...groups].filter(([, list]) => list.some(agent => agent.id === id)).map(([name]) => name);

test("wheel loss from the side-impact replay removes the source wheel exactly once", async t => {
  const { sideImpact } = await import("../../../scripts/g11-side-impact.mjs");
  const { before, detached, after, release } = sideImpact();
  assert.equal(detachedWheelMask(before.agents.find(a => a.id === "car")), 0);
  assert.ok(release.time_s * 1e9 <= detached.timeNs);
  assert.ok(detached.timeNs < after.timeNs);
  const sample = detached.agents, wreck = sample.find(a => a.id === "car");
  const later = after.agents.find(a => a.id === wreck.id);
  assert.ok(detachedWheelMask(later) & 1);
  assert.equal(after.agents.filter(a => a.objectId === release.object_id).length, 1);
  const loose = sample.filter(a => a.objectId === release.object_id);
  assert.equal(loose.length, 1);
  assert.equal(loose[0].type, "wheel_object");
  assert.equal(detachedWheelMask(wreck), 1);
  assert.equal(detachedWheelMask({components:wreck.components}), 1);
  assert.equal(detachedWheelMask({wheels:wreck.wheels}), 1);
  assert.equal(detachedWheelMask({components:[{id:"wheel-front-left",state:"impaired"}]}), 0);
  assert.equal(detachedWheelMask({wheels:[{id:"rear-left",observed:false}]}), 0);
  const spec = fleet.find(m => m.key === "studio_saloon");
  const store = new MeshStore([spec], key => builtInVehicle(key));
  await store.loadAll();
  const renderer = studio(store);
  const { groups } = draw(renderer, {agents:[wreck, ...loose],time_ns:detached.timeNs}, wreck.position_m);
  const { entry, i } = inNear(renderer, wreck.id);
  assert.equal(entry.parts[4*i+2] & 30, 2, "only the left front wheel is missing");
  assert.equal(batched(groups, loose[0].id).length, 1);
  // Compare the glass and the driver's eye to the box actually sent to mesh2Vertex.
  const { body_bounds_m:bounds } = wreck;
  const pose = { ...wreck, position_m:Array.from(entry.data.slice(16*i,16*i+3)) };
  const drawn = entry.asset.size_m.map((size,k) => (bounds.max[k]-bounds.min[k])/size);
  const world = p => vehiclePoint(pose,p.map((n,k) => n*drawn[k]));
  const cabin = renderer.cockpit.vehicles(renderer.near,false).find(row => row.agent.id === wreck.id);
  for (const mirror of cabin.cockpit.mirrors) {
    const point = cabin.place(mirror.centre), expected = world(mirror.centre);
    assert.ok(Math.hypot(...point.map((n,k) => n-expected[k])) < 1e-5, mirror.side+" floated off its housing");
  }
  const seat = renderer.driverSeat(wreck);
  const eye = vehiclePoint(seat.body,seat.eye), head = world(driverHead(entry.asset));
  assert.ok(Math.hypot(...eye.map((n,k) => n-head[k])) < 1e-5, "camera above a crushed roof");
  const data = new Float32Array(16);
  renderer.writeInstance(data, 0, wreck, {colorMode:"natural",timeNs:detached.timeNs});
  assert.equal((data[15] >> 16) & 15, 1, "the opaque distance levels agree");
  t.diagnostic(`front-left detached at ${release.time_s}s, loose wheel mass ${release.mass_kg}kg`);
});

test("the near pass hides the detached road corner after a side swap, independently of driver and lamps", async () => {
  const spec = fleet.find(m => m.key === "studio_saloon");
  const meshes = new MeshStore([spec], key => builtInVehicle(key));
  await meshes.loadAll();
  const [length_m,width_m,height_m] = spec.size_m, position_m = [0,0,3];
  const view = { colorMode:"natural", timeNs:2e8 };
  for (const right of [false,true]) {
    const renderer = studio(meshes);
    renderer.leftTraffic = right;
    for (let corner = 0; corner < 4; corner++) {
      const car = { id:"dented", type:"car", variant:"car.sedan", yaw_rad:0, length_m, width_m, height_m,
        position_m, velocity_mps:[0,0,0], detached_wheel_mask:1 << corner, damage:{ front:0.2, disabled:true } };
      draw(renderer, {agents:[car], time_ns:view.timeNs}, position_m);
      const { entry, i } = inNear(renderer, car.id);
      const wheel = 1 << (1 + (right ? corner ^ 1 : corner));
      assert.equal(entry.asset.key, spec.key + (right ? ":rhd" : ""));
      assert.equal(entry.parts[4*i+2], wheel);
      assert.equal(entry.data[16*i+13], 2, "hazards on a disabled vehicle");
      renderer.near.ego = car.id;
      renderer.near.upload((data, index, agent) => renderer.writeInstance(data, index, agent, view));
      assert.equal(entry.parts[4*i+2], wheel | (1 << 5) | (1 << 8));
      const flags = entry.data[16*i+11];
      assert.ok(flags & OWN_CABIN_FLAG);
      assert.equal(flags & 8192, 0, "an occupied car retains its lights");
      const parked = new Float32Array(16);
      renderer.writeInstance(parked, 0, { ...car, parked:true }, view);
      assert.equal(parked[11] & OWN_CABIN_FLAG, 0);
      assert.ok(parked[11] & 8192);
      renderer.near.ego = null;
    }
  }
});

test("a body with core joints is drawn on the near level from those joints, its road under it", { skip }, () => {
  for (const [kind, id] of [["ragdolls", "person"], ["riders", "moto-rider"]]) {
    const observation = handOver(kind)[1], agent = observation.agents.find(a => a.id === id), renderer = studio(assets);
    const { view } = draw(renderer, observation, agent.position_m), found = inNear(renderer, id);
    assert(found, `${id} is not on the near level`);
    const { entry, i } = found, asset = entry.asset, joints = asset.joints.length * 12;
    const state = figureState(asset, agent, assets, new Map());
    const wanted = stateMatrices(asset, state, state[0].p, new Float32Array(joints));
    assert.deepEqual([...entry.joints.slice(i * joints, (i + 1) * joints)], [...wanted], `${id}: not the core's pose`);
    assert.deepEqual([...entry.parts.slice(i * 4, i * 4 + 2)], [Math.fround(3 - state[0].p[2]), 1], `${id}: the shader's road`);
    const footprint = view.nearAgents.find(a => a.id === id);
    assert.equal(footprint?.position_m[2], 3, `${id}: the shadow lies on the road`);
    assert.equal(view.articulated.length, 0);
  }
});

test("the wheels and bar of a motorcycle that is a body of its own stay as they were", { skip }, () => {
  const renderer = studio(assets);
  const bike = (x, bike_body) => ({ tick: 1, time_ns: x * 1e8, agents: [{ id: "moto", type: "motorcycle", position_m: [x, 0, 3], yaw_rad: x / 20, length_m: 1.9, width_m: 0.75, height_m: 1.1, ...(bike_body && { bike_body, rider_separated: true }) }] });
  const wheels = (x, body) => { draw(renderer, bike(x, body), [x, 0, 3]); const { entry, i } = inNear(renderer, "moto") ?? assert.fail("not near"); return [...entry.parts.slice(i * 4, i * 4 + 2)]; };
  wheels(10, false);
  const riding = wheels(10.5, false);
  assert(riding[0] !== 0 && riding[1] !== 0, `ridden, the wheel rolls and steers: ${riding}`);
  assert.deepEqual(wheels(11.3, true), riding);
  assert.deepEqual(wheels(12, true), riding);
});

test("without meshes: seated or standing until the core's first joints, then limbs", () => {
  for (const [kind, id] of [["riders", "moto-rider"], ["ragdolls", "person"]]) {
    const [before, after] = handOver(kind), renderer = studio(null);
    const between = interpolateObservation(before, after, 0.5), agent = between.agents.find(a => a.id === id);
    assert(agent.joints && agent.handover);
    const early = draw(renderer, between, agent.position_m);
    assert.equal(early.view.articulated.length, 0, `${id}: no limbs before the core's frame`);
    const riderless = after.agents.find(a => a.id === "moto");
    if (kind === "riders") {
      assert.equal(batched(early.groups, id).length, 0, "the rider is only on the seat");
      const seated = batched(early.groups, "moto");
      const late = draw(renderer, after, riderless.position_m);
      assert.notDeepEqual(seated, batched(late.groups, "moto"), "seated until then, riderless after");
      assert(late.view.articulated.some(a => a.id === id && a.segments.length >= 16));
    } else {
      assert.equal(batched(early.groups, id).length, 1, "the walker is still on his feet");
      const late = draw(renderer, after, agent.position_m);
      assert.equal(batched(late.groups, id).length, 0);
      assert(late.view.articulated.some(a => a.id === id && a.segments.length >= 16));
    }
  }
});

test("a ridden motorcycle brings what its fall will need: its rider and its bare machine", { skip }, () => {
  // In Taiwan as well, where the CVT meshes are picked and their bare machine is another.
  for (const [country, frame, prefix] of [[null, undefined, compiled ? "scooter_" : "studio_classic125"],
    ["TW", { origin: { lat: 25, lon: 121 } }, compiled ? "cvt_" : "studio_classic125"]]) {
    const wanted = new Set();
    const store = new MeshStore(assets.entries, key => { wanted.add(key); return assets.assets.get(key); });
    const renderer = studio(store, frame), moto = { type: "motorcycle", position_m: [0, 0, 3], length_m: 1.9, width_m: 0.75, height_m: 1.1 };
    const id = Array.from({ length: 200 }, (_, n) => `moto-${n}`).find(id => pickMesh(store.entries, { ...moto, id }, false, country)?.key.startsWith(prefix)) ?? assert.fail(`no id on ${prefix}`);
    const agent = { ...moto, id };
    draw(renderer, { tick: 1, time_ns: 0, agents: [agent] }, agent.position_m);
    const drawn = pickMesh(store.entries, agent, false, country), bare = pickMesh(store.entries, agent, true, country), rider = store.entries.find(e => e.seats?.includes(drawn.key));
    assert.deepEqual([...store.pending.keys()].sort(), [bare.key, drawn.key, rider.key].sort(), country ?? "no country");
  }
});

test("while a mesh is on its way its agent waits; one that cannot be had leaves the built-in shape", { skip }, async () => {
  const car = { type: "car", id: "car-1", position_m: [0, 0, 3], length_m: 4.6, width_m: 1.8, height_m: 1.5 };
  for (const arrives of [true, false]) {
    let answer;
    const store = new MeshStore(assets.entries, key => new Promise((resolve, reject) => { answer = () => arrives ? resolve(assets.assets.get(key)) : reject(new Error("missing")); }));
    const renderer = studio(store), show = () => draw(renderer, { tick: 1, time_ns: 0, agents: [car] }, car.position_m);
    assert.deepEqual(batched(show().groups, car.id), [], "no plain car first");
    assert.equal(renderer.stats.awaited, 1);
    await Promise.resolve();
    const warn = console.warn; console.warn = () => {};
    answer(); await Promise.all(store.pending.values()); console.warn = warn;
    const { groups } = show();
    assert.equal(renderer.stats.awaited, 0);
    assert(arrives ? inNear(renderer, car.id) || batched(groups, car.id)[0].startsWith("mesh:") : batched(groups, car.id).length === 1 && !batched(groups, car.id)[0].startsWith("mesh:"));
  }
});

// The CVT scooters are Taiwan's only (assets.json countries): every mesh the renderer picks has to be picked with the place's country.
test("in Taiwan a CVT scooter is drawn, and the one thrown off it is its own rider, starting from its own seat", { skip: skip || !compiled && "CVT is a private file" }, () => {
  // cvt_3 the only CVT, beside scooter_1: a pick without the country lands on scooter_1 and its other person. cvt_3's is not the first rider mesh.
  const store = new MeshStore(assets.entries.filter(entry => entry.kind !== "scooter" || entry.key.startsWith("cvt_3") || entry.key === "cvt_bare" || entry.key.startsWith("scooter_1")),
    key => assets.assets.get(key));
  for (const entry of store.entries) store.assets.set(entry.key, assets.assets.get(entry.key));
  const [before, after] = handOver("riders"), moto = before.agents.find(a => a.id === "moto");
  const id = Array.from({ length: 200 }, (_, n) => `moto-${n}`).find(id => pickMesh(store.entries, { ...moto, id }, false, "TW")?.key === "cvt_3") ?? assert.fail("no id on cvt_3");
  for (const agent of [...before.agents, ...after.agents]) {
    if (agent.id === "moto") agent.id = id;
    if (agent.source_vehicle_id === "moto") agent.source_vehicle_id = id;
  }
  const renderer = studio(store, { origin: { lat: 25, lon: 121 } });
  assert.equal(renderer.country, "TW");
  const at = before.agents.find(a => a.id === id).position_m;
  draw(renderer, before, at);
  assert.equal(inNear(renderer, id)?.entry.asset.key, "cvt_3", "ridden");
  const between = interpolateObservation(before, after, 0.25), agent = between.agents.find(a => a.id === "moto-rider");
  assert(agent.handover);
  // cvt_bare has no near level (assets.json near_triangles 0): it is in the ordinary batches.
  assert.match(batched(draw(renderer, between, at).groups, id).join(), /^mesh:cvt_bare:/, "his machine, bare");
  const { entry, i } = inNear(renderer, "moto-rider") ?? assert.fail("rider not near"), asset = entry.asset, joints = asset.joints.length * 12;
  assert.equal(asset.key, riderEntry(store.entries, { key: "cvt_3" }).key, "the person of cvt_3");
  const wanted = country => { const state = figureState(asset, agent, store, new Map(), country); return [...stateMatrices(asset, state, state[0].p, new Float32Array(joints))]; };
  assert.notDeepEqual(wanted(null), wanted("TW"));
  assert.deepEqual([...entry.joints.slice(i * joints, (i + 1) * joints)], wanted("TW"), "not the seated pose of cvt_3");
  draw(renderer, after, at);
  assert.equal(inNear(renderer, "moto-rider")?.entry.asset.key, asset.key, "the same person once the hand-over is done");
});
