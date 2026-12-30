import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { Renderer } from "./renderer.js";
import { gaitCycle, meshTemplate, parseMeshAsset, walkFrame } from "./mesh-assets.js";
import { STEER_LAG_M, VEHICLE_PARTS, clipPose, jointPositions, partMask, partPoint, poseFromPositions, mirrorNear, segmentTargets, skinMatrices, turnVector, vehicleMotion } from "./mesh-v2.js";

const near = (a, b, tolerance = 1e-5) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const nearPoint = (a, b, tolerance = 1e-5) => a.forEach((value, axis) => near(value, b[axis], tolerance));

// A version 2 file: one triangle in every level, one bone chain of two joints and a tiny image.
function sample(change = () => {}) {
  const bin = [];
  const at = () => bin.length;
  const put = (Type, values) => { const bytes = new Uint8Array(new Type(values).buffer); for (const byte of bytes) bin.push(byte); while (bin.length % 4) bin.push(0); };
  const lod = { vertices: 3, indices: 3 };
  lod.frames_at = at(); put(Uint16Array, [0, 0, 0, 0x7f00, 0, 65535, 0, 0, 0x7f00, 0, 0, 65535, 0, 0x7f00, 0]);
  lod.colours_at = at(); put(Uint8Array, [255, 0, 0, 1, 0, 255, 0, 1, 0, 0, 255, 1]);
  lod.indices_at = at(); put(Uint16Array, [0, 1, 2]);
  const vertex_at = at();
  const vertex = new Uint8Array(3 * 36), view = new DataView(vertex.buffer);
  for (let i = 0; i < 3; i++) {
    view.setFloat32(i * 36, i, true);
    vertex.set([0, 1, 0], i * 36 + 24);
    vertex.set([1, 0, 0, 0, 255, 0, 0, 0], i * 36 + 28);
  }
  put(Uint8Array, vertex);
  const index_at = at(); put(Uint16Array, [0, 1, 2]);
  const clipAt = at(); put(Float32Array, [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const imageAt = at(); put(Uint8Array, [1, 2, 3, 4]);
  const head = { version: 2, key: "person_test", kind: "pedestrian", size_m: [0.5, 0.6, 1.7], min: [-1, -1, 0], max: [1, 1, 2], frames: 1, stride_m: 1.4, lods: [lod, lod],
    near: { vertices: 3, indices: 3, vertex_at, index_at, index_bytes: 2 },
    materials: [{ kind: "cloth", color: [1, 1, 1], rough: 0.8, metal: 0, base: 0, normal: -1, orm: -1 }],
    parts: [{ name: "body", pivot: [0, 0, 0], radius: 0 }],
    joints: [{ name: "root", parent: -1, bind: [0, 0, 1] }, { name: "head", parent: 0, bind: [0, 0, 1.5] }],
    clips: { walk: { at: clipAt, frames: 1, period_s: 1 }, idle: { at: clipAt, frames: 1, period_s: 8 } },
    images: [{ at: imageAt, length: 4, type: "image/webp", width: 4, height: 4 }] };
  const body = new Uint8Array(bin);
  change(head, body);
  let json = JSON.stringify(head);
  while (json.length % 4) json += " ";
  const buffer = new ArrayBuffer(8 + json.length + body.length), out = new DataView(buffer);
  out.setUint32(0, 0x48534d4a, true);
  out.setUint32(4, json.length, true);
  new Uint8Array(buffer).set(new TextEncoder().encode(json), 8);
  new Uint8Array(buffer).set(body, 8 + json.length);
  return buffer;
}

test("a version 2 file is read back: near level, materials, parts, joints and clips; its far levels are the version 1 ones", () => {
  const asset = parseMeshAsset(sample());
  assert.equal(asset.version, 2);
  assert.equal(asset.near.vertices, 3);
  assert.equal(asset.materials[0].kind, "cloth");
  assert.equal(meshTemplate(asset, 1).length, 33);
  const pose = clipPose(asset, "walk", 0.5);
  nearPoint(pose.root, [0, 0, 1]); nearPoint(pose.turn[1], [0, 0, 0, 1]);
});

test("a mirrored near level swaps left and right and keeps its faces facing out", () => {
  const asset = parseMeshAsset(sample((head, body) => {
    const view = new DataView(body.buffer, head.near.vertex_at);
    view.setFloat32(4, 0.7, true);
    view.setInt8(13, 127);
    head.parts[0].pivot = [1, 0.5, 0.3];
  }));
  asset.parts[0].name = "wheel_fl";
  const mirrored = mirrorNear(asset);
  assert.equal(mirrored.parts[0].name, "wheel_fr", "the wheel now on the right is the right one");
  const at = (a, offset) => new DataView(a.buffer, a.start + a.near.vertex_at + offset);
  near(at(mirrored, 4).getFloat32(0, true), -0.7); near(at(asset, 4).getFloat32(0, true), 0.7, 1e-6);
  assert.equal(at(mirrored, 13).getInt8(0), -127);
  assert.deepEqual([...new Uint16Array(mirrored.buffer.slice(mirrored.start + mirrored.near.index_at, mirrored.start + mirrored.near.index_at + 6))], [0, 2, 1]);
  assert.deepEqual(mirrored.parts[0].pivot, [1, -0.5, 0.3]);
  assert.equal(mirrored.key, "person_test:rhd");
});

test("damaged version 2 files are refused", () => {
  const refused = (change, what) => assert.throws(() => parseMeshAsset(sample(change)), what);
  refused(head => { head.near = undefined; }, /incomplete/);
  refused(head => { head.near.vertices = 4000; }, /truncated/);
  refused(head => { head.near.index_bytes = 3; }, /incomplete/);
  refused((head, body) => { body[head.near.index_at] = 9; }, /outside the vertices/);
  refused((head, body) => { body[head.near.vertex_at + 24] = 5; }, /missing material/);
  refused((head, body) => { body[head.near.vertex_at + 26] = 5; }, /missing material or part/);
  refused((head, body) => { body[head.near.vertex_at + 28] = 7; }, /missing joint/);
  refused((head, body) => { body[head.near.vertex_at + 32] = 100; }, /sum to one/);
  refused(head => { head.materials[0].base = 3; }, /missing image/);
  refused(head => { head.images[0].type = "rgba"; }, /pack\.py/);
  refused(head => { head.images[0].width = 4096; }, /size limit/);
  refused(head => { head.images[0].length = 1e6; }, /truncated image/);
  refused(head => { head.joints[0].parent = 1; }, /joint tree/);
  refused(head => { head.clips.walk.frames = 500; }, /truncated clip/);
  refused(head => { delete head.clips.idle; }, /missing clip/);
  refused(head => { head.parts = []; }, /parts/);
});

const parts = [{ name: "body", pivot: [0, 0, 0], radius: 0 }, { name: "wheel_fl", pivot: [1.3, 0.8, 0.33], radius: 0.33 }, { name: "wheel_fr", pivot: [1.3, -0.8, 0.33], radius: 0.33 },
  { name: "wheel_rl", pivot: [-1.3, 0.8, 0.33], radius: 0.33 }, { name: "wheel_rr", pivot: [-1.3, -0.8, 0.33], radius: 0.33 }, { name: "glass", pivot: [0, 0, 1.2], radius: 0 }];

test("wheels turn about their own pivots, only the front pair steers and nothing else moves", () => {
  const top = [1.3, 0.8, 0.66], rolled = 0.33 * Math.PI / 2;
  // A quarter turn carries the top of the wheel forward to the height of the axle.
  nearPoint(partPoint(parts, 1, top, rolled, 0), [1.63, 0.8, 0.33]);
  nearPoint(partPoint(parts, 1, parts[1].pivot, 7, 0.4), parts[1].pivot);
  const steered = partPoint(parts, 1, [1.63, 0.8, 0.33], 0, Math.PI / 2);
  nearPoint(steered, [1.3, 1.13, 0.33]);
  nearPoint(partPoint(parts, 3, [-0.97, 0.8, 0.33], 0, 0.5), [-0.97, 0.8, 0.33]);
  nearPoint(partPoint(parts, 5, [0.2, 0, 1.3], 5, 0.5), [0.2, 0, 1.3]);
});

test("parts are hidden or darkened by name", () => {
  assert.equal(partMask(parts, ["wheel_fl", "glass", "no_such_part"]), 2 + 32);
  assert.equal(partMask(parts, undefined), 0);
});

test("roll and steering follow the drawn path and ignore a jump", () => {
  const memory = new Map();
  const at = (x, y, yaw) => vehicleMotion(memory, { id: "c", position_m: [x, y, 0], yaw_rad: yaw }, 2.6);
  assert.deepEqual(at(0, 0, 0), { rolled: 0, steer: 0 });
  near(at(1, 0, 0).rolled, 1);
  const turning = at(2, 0, 0.1);
  // One metre of travel takes the angle most of the way to what the turn needs.
  near(turning.steer, Math.atan(2.6 * 0.1 / 1) * (1 - Math.exp(-1 / STEER_LAG_M)), 1e-6);
  near(at(2, 0, 0.1).steer, turning.steer);
  near(at(200, 0, 0.1).rolled, turning.rolled);
});

test("a jump of yaw on a short step neither throws the wheels to lock nor leaves them there when the vehicle stops", () => {
  const memory = new Map();
  const at = (x, yaw) => vehicleMotion(memory, { id: "c", position_m: [x, 0, 0], yaw_rad: yaw }, 2.6).steer;
  at(0, 0);
  const jumped = at(0.03, 0.4);
  assert.ok(Math.abs(jumped) < 0.05, `${jumped}`);
  near(at(0.031, 0.4), jumped);
});

test("a motorcycle's front end turns about its raked axis: the wheel, and by their share the hands", () => {
  const moto = [{ name: "body", pivot: [0, 0, 0], radius: 0 }, { name: "wheel_fl", pivot: [0.72, 0, 0.29], radius: 0.29 }];
  const r = 26 * Math.PI / 180, axis = { at: [0.37, 0, 0.95], axis: [-Math.sin(r), 0, Math.cos(r)] };
  const fromAxis = p => { const d = p.map((v, i) => v - axis.at[i]), along = d.reduce((t, v, i) => t + v * axis.axis[i], 0); return Math.hypot(...d.map((v, i) => v - along * axis.axis[i])); };
  const grip = [0.25, 0.27, 1.05];
  // A point of the steering axis stays; a grip swings round it, all the way or in part, keeping its distance from it.
  nearPoint(partPoint(moto, 0, axis.at, 0, 0.5, axis, 1), axis.at);
  const full = partPoint(moto, 0, grip, 0, 0.5, axis, 1), half = partPoint(moto, 0, grip, 0, 0.5, axis, 0.5);
  near(fromAxis(full), fromAxis(grip)); near(fromAxis(half), fromAxis(grip));
  assert.ok(full[0] < half[0] && half[0] < grip[0], "a left turn draws the left grip back");
  nearPoint(partPoint(moto, 0, grip, 0, 0.5, axis, 0), grip);
  // The front wheel takes the angle about the same axis, not about its own hub.
  assert.ok(Math.abs(partPoint(moto, 1, moto[1].pivot, 0, 0.5, axis, 1)[1]) > 0.008);
});

test("every level of detail takes a walking figure's step from the same phase", () => {
  const asset = { kind: "pedestrian", stride_m: 1.4, size_m: [0.4, 0.6, 1.75], frames: 9 };
  const agent = { height_m: 1.5, velocity_mps: [1, 0] };
  near(gaitCycle(asset, agent, 3), 3 / (1.4 * 1.5 / 1.75));
  for (const distance of [0.3, 1.0, 2.2, 5.9]) {
    const cycle = gaitCycle(asset, agent, distance);
    assert.equal(walkFrame(asset, agent, distance), Math.floor((cycle % 1) * 8));
  }
});

test("a struck pedestrian's near level is posed from the body segments the physics computed", { skip: !existsSync(new URL("../../assets/meshes/", import.meta.url)) }, () => {
  const file = readFileSync(new URL("../../assets/meshes/person_male_05.jmsh", import.meta.url));
  const asset = parseMeshAsset(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  // Lying back over a bonnet: ankle, knee, hip, neck and crown in the world, heading +y.
  const origin = [10, 20, 0], yaw = Math.PI / 2;
  const points = { ankle: [10, 20, 0.1], knee: [10, 20.05, 0.5], hip: [10, 20.1, 0.9], neck: [10, 20.6, 1.25], crown: [10, 20.8, 1.35] };
  const segments = [["shank", "ankle", "knee"], ["thigh", "knee", "hip"], ["trunk", "hip", "neck"], ["head", "neck", "crown"]]
    .map(([name, from, to]) => ({ name, from_m: points[from], to_m: points[to], radius_m: 0.1 }));
  const { targets, scale } = segmentTargets(asset.joints, segments, origin, yaw);
  const found = jointPositions(asset.joints, poseFromPositions(asset.joints, targets, clipPose(asset, "idle", 0)));
  const world = name => { const p = found[asset.joints.findIndex(j => j.name === `Bip01 ${name}`)]; return [origin[0] - p[1] * scale, origin[1] + p[0] * scale, p[2] * scale]; };
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const middle = name => world(`L ${name}`).map((v, i) => (v + world(`R ${name}`)[i]) / 2);
  for (const [name, at] of [["hip", world("Pelvis")], ["neck", world("Neck")], ["knee", middle("Calf")], ["ankle", middle("Foot")]]) {
    assert.ok(gap(at, points[name]) < 0.08, `${name}: ${(gap(at, points[name]) * 100).toFixed(1)} cm off`);
  }
  // Arms are not computed: they keep the idle pose's bend and hang beside the trunk, not stretched out from the bind pose.
  assert.ok(gap(world("L Hand"), world("R Hand")) < 0.8, `hands ${gap(world("L Hand"), world("R Hand")).toFixed(2)} m apart`);
  assert.equal(segmentTargets(asset.joints, segments.slice(1), origin, yaw), null);
});

test("damaged near levels are refused with a JMSH error, whatever is wrong with them", () => {
  const refused = (change, what) => assert.throws(() => parseMeshAsset(sample(change)), error => /^JMSH:/.test(error.message) && what.test(error.message), String(what));
  refused(head => { head.near.indices = 0; }, /incomplete/);
  refused(head => { head.near.vertices = 0; }, /incomplete/);
  refused(head => { head.near.glass_indices = 6; }, /glass/);
  refused(head => { delete head.materials[0].rough; }, /bad material/);
  refused(head => { head.materials[0].metal = "1"; }, /bad material/);
  refused(head => { head.materials[0].color = [1e308, 0, 0]; }, /bad material/);
  refused(head => { head.parts[0].radius = "0.3"; }, /bad part/);
  refused(head => { head.parts = VEHICLE_PARTS.slice(0, 3).map(name => ({ name, pivot: [0, 0, 0], radius: 0 })); [head.parts[1], head.parts[2]] = [head.parts[2], head.parts[1]]; }, /part order/);
  refused(head => { head.parts = [null]; }, /not an object/);
  refused(head => { head.materials = [null]; }, /not an object/);
  refused(head => { head.images = [null]; }, /not an object/);
  refused(head => { head.steer = { at: [0, 0, 0], axis: [0, 0, 3] }; }, /steering/);
  refused((head, body) => { new DataView(body.buffer).setFloat32(head.near.vertex_at, NaN, true); }, /non-number/);
});

const chain = [{ parent: -1, bind: [0, 0, 1] }, { parent: 0, bind: [0, 0, 1.3] }, { parent: 1, bind: [0, 0.2, 1.3] }, { parent: 2, bind: [0, 0.5, 1.3] }, { parent: 1, bind: [0, -0.2, 1.3] }, { parent: 1, bind: [0, 0, 1.6] }];

test("a pose made from joint positions puts the joints back where they were given", () => {
  const half = Math.SQRT1_2;
  const turn = [[0, 0, half, half], [0, 0, half, half], [half, 0, 0, half], [half, 0, 0, half], [0, 0, half, half], [0, 0, half, half]];
  const truth = jointPositions(chain, { root: [3, 4, 1.1], turn });
  const found = jointPositions(chain, poseFromPositions(chain, truth));
  found.forEach((at, j) => nearPoint(at, truth[j], 1e-6));
  // The skinning matrix of each joint carries its bind position to the posed position.
  const matrices = skinMatrices(chain, poseFromPositions(chain, truth), new Float32Array(chain.length * 12));
  chain.forEach((joint, j) => nearPoint([0, 1, 2].map(r => matrices.slice(j * 12 + r * 4, j * 12 + r * 4 + 3).reduce((s, v, a) => s + v * joint.bind[a], matrices[j * 12 + r * 4 + 3])), truth[j], 1e-5));
});

test("unknown joints are inherited, not invented", () => {
  const targets = chain.map(joint => [...joint.bind]);
  targets[2] = null;
  const found = jointPositions(chain, poseFromPositions(chain, targets));
  found.forEach((at, j) => nearPoint(at, chain[j].bind, 1e-6));
  nearPoint(turnVector([0, 0, 0, 1], [1, 2, 3]), [1, 2, 3]);
});

const folder = new URL("../../assets/meshes/", import.meta.url);
const shipped = existsSync(folder) ? JSON.parse(readFileSync(new URL("index.json", folder), "utf8")).assets.filter(entry => !entry.mesh).map(({ key }) => {
  const file = readFileSync(new URL(`${key}.jmsh`, folder));
  return parseMeshAsset(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
}) : [];

test("every shipped vehicle can show its brake lamps, head lamps and turn signals at every level", { skip: !existsSync(new URL("../../assets/meshes/", import.meta.url)) }, () => {
  // Bicycles carry no lamps of their own and a semi-trailer has none at the front.
  for (const asset of shipped.filter(a => a.kind !== "pedestrian" && a.kind !== "rider" && a.kind !== "extra" && !a.key.startsWith("bicycle"))) {
    const levels = asset.lods.map((_, level) => {
      const template = meshTemplate(asset, level);
      return Array.from({ length: template.length / 11 }, (_, i) => ({ x: template[i * 11], y: template[i * 11 + 1], part: template[i * 11 + 10] }));
    });
    if (asset.near) {
      const bytes = new DataView(asset.buffer, asset.start + asset.near.vertex_at);
      levels.push(Array.from({ length: asset.near.vertices }, (_, i) => ({ x: bytes.getFloat32(i * 36, true), y: bytes.getFloat32(i * 36 + 4, true), part: bytes.getUint8(i * 36 + 25) })));
    }
    levels.forEach((points, level) => {
      const has = test => assert.ok(points.some(test), `${asset.key} level ${level}: ${test}`);
      const front = !asset.key.startsWith("trailer");
      if (front) has(p => p.part === 3 && p.x > 0);
      has(p => p.part === 2 && p.x < 0);
      for (const x of front ? [1, -1] : [-1]) for (const y of [1, -1]) has(p => p.part === 4 && p.x * x > 0 && p.y * y > 0);
    });
  }
});

test("every shipped near level is complete: people have a skeleton, vehicles have their wheels", { skip: !shipped.length }, () => {
  for (const asset of shipped) {
    if (asset.key.endsWith("_bare") || asset.kind === "extra") continue;   // an extra is a part drawn over one of these
    assert.equal(asset.version, 2, asset.key);
    if (asset.kind === "pedestrian" || asset.kind === "rider") { assert.ok(asset.joints.length >= 20, asset.key); continue; }
    const wheels = asset.parts.filter(part => part.name.startsWith("wheel_") && part.radius > 0);
    assert.equal(wheels.length, asset.kind === "scooter" ? 2 : asset.key.startsWith("trailer") ? 6 : 4, asset.key);
    // The pivot and radius are those of the vertices that turn: nothing off-centre, nothing left behind, on the road.
    const view = new DataView(asset.buffer, asset.start + asset.near.vertex_at);
    for (const wheel of wheels) {
      const node = asset.parts.indexOf(wheel), low = [1e9, 1e9], high = [-1e9, -1e9];
      for (let i = 0; i < asset.near.vertices; i++) {
        if (view.getUint8(i * 36 + 26) !== node) continue;
        for (const [n, axis] of [[0, 0], [1, 2]]) {
          const value = view.getFloat32(i * 36 + axis * 4, true);
          low[n] = Math.min(low[n], value); high[n] = Math.max(high[n], value);
        }
      }
      // The trailer's wheel members reach 1.5 cm past its tyres fore and aft (hub parts of the source).
      for (const [n, axis] of [[0, 0], [1, 2]]) {
        assert.ok(Math.abs((low[n] + high[n]) / 2 - wheel.pivot[axis]) < 0.008, `${asset.key} ${wheel.name} centre ${(low[n] + high[n]) / 2} pivot ${wheel.pivot[axis]}`);
        assert.ok(Math.abs((high[n] - low[n]) / 2 - wheel.radius) < (asset.key.startsWith("trailer") ? 0.02 : 0.012), `${asset.key} ${wheel.name} extent ${(high[n] - low[n]) / 2} radius ${wheel.radius}`);
      }
      assert.ok(Math.abs(low[1]) < 0.02, `${asset.key} ${wheel.name} lowest ${low[1]}`);
    }
    for (const wheel of wheels) assert.ok(wheel.radius > (asset.kind === "scooter" ? 0.22 : 0.25) && wheel.radius < 0.6 && Math.abs(wheel.pivot[2] - wheel.radius) < 0.03, `${asset.key} ${wheel.name} ${wheel.radius} ${wheel.pivot}`);
  }
});

test("shipped people: poses from joint positions, walking and not, stay within a centimetre", { skip: !shipped.length }, () => {
  for (const asset of shipped.filter(a => a.joints)) {
    const poses = [clipPose(asset, "walk", 0.3), clipPose(asset, "idle", 0)];
    // Not a walk: both arms raised a right angle, everything below them turned with them.
    const arms = clipPose(asset, "idle", 0);
    asset.joints.forEach((joint, j) => {
      let up = j;
      while (up >= 0 && !/UpperArm/.test(asset.joints[up].name)) up = asset.joints[up].parent;
      if (up < 0) return;
      const side = / L /.test(asset.joints[up].name) ? 1 : -1, s = Math.SQRT1_2, q = arms.turn[j];
      arms.turn[j] = [s * side * q[3] + s * q[0], s * q[1] - s * side * q[2], s * q[2] + s * side * q[1], s * q[3] - s * side * q[0]];
    });
    poses.push(arms);
    for (const pose of poses) {
      const truth = jointPositions(asset.joints, pose);
      const found = jointPositions(asset.joints, poseFromPositions(asset.joints, truth));
      const worst = Math.max(...found.map((at, j) => Math.hypot(at[0] - truth[j][0], at[1] - truth[j][1], at[2] - truth[j][2])));
      assert.ok(worst < 0.01, `${asset.key}: ${(worst * 1000).toFixed(1)} mm`);
    }
  }
});

test("the public export denies unlisted mesh files and the compiler", () => {
  const config = new URL("../../../scripts/export-public.config.json", import.meta.url);
  if (!existsSync(config)) return;
  const { deny } = JSON.parse(readFileSync(config, "utf8"));
  assert.ok(deny.includes("studio/assets/meshes") && deny.includes("native/scene"));
});

test("the renderer's walked distances are the near level's", () => {
  const renderer = { near: null, gl: null };
  Renderer.prototype.setMeshAssets.call(renderer, null);
  assert.ok(renderer.walked instanceof Map);
  assert.equal(renderer.near.walked, renderer.walked);
});

test("every compiled motorcycle holds both grips, and the fingers on them steer with the bars",
  { skip: !existsSync(new URL("../../../native/scene/assets.json", import.meta.url)) && "compiled motorcycles absent from the public edition" }, () => {
  // The axis of each model's left grip tube; the right one mirrors it. The naked 125's is measured on its own triangles, the
  // scooter's is the generator's (native/scene/gen/scooter.py).
  const grips = { scooter: [[0.258, 0.306, 0.993], [0.3, 0.217, 0.993]], cvt: [[0.263, 0.339, 1.018], [0.284, 0.241, 1.018]],
    bicycle: [[0.172, 0.3, 1.09], [0.305, 0.252, 1.09]] };   // a city bicycle's bars sweep back
  // The electric one is the generator's scooter compiled 1.827 m long instead of 1.855.
  grips.e = grips.cvt.map(axis => axis.map(value => value * 1.827 / 1.855));
  grips.heavy = [[0.376, 0.355, 1.03], [0.402, 0.232, 1.035]];   // native/scene/gen/naked.py, centred as compiled
  const ridden = shipped.filter(asset => asset.kind === "scooter" && !asset.key.endsWith("_bare"));
  assert.equal(ridden.length, 9);
  for (const asset of ridden) {
    const [a, b] = grips[asset.key.split("_")[0]];
    const along = [b[0] - a[0], b[1] - a[1]], length = Math.hypot(...along);
    const { near: level, buffer, start } = asset;
    const view = new DataView(buffer, start + level.vertex_at, level.vertices * 36);
    for (const side of [1, -1]) {
      let above = 0, below = 0, loose = 0;
      for (let i = 0; i < level.vertices; i++) {
        const material = asset.materials[view.getUint8(i * 36 + 24)];
        if (!["skin", "cloth"].includes(material.kind) || material.base < 0) continue;
        const [x, y, z] = [view.getFloat32(i * 36, true), side * view.getFloat32(i * 36 + 4, true), view.getFloat32(i * 36 + 8, true)];
        const t = ((x - a[0]) * along[0] + (y - a[1]) * along[1]) / (length * length);
        if (t < 0 || t > 1) continue;
        const across = ((y - a[1]) * along[0] - (x - a[0]) * along[1]) / length, up = z - a[2];
        if (Math.hypot(across, up) > 0.045) continue;
        if (up > Math.abs(across)) above++;
        if (-up > Math.abs(across)) below++;
        if (view.getUint8(i * 36 + 27) < 250) loose++;
      }
      assert.ok(above >= 5 && below >= 5, `${asset.key} side ${side}: ${above} hand vertices over the grip, ${below} under it`);
      assert.equal(loose, 0, `${asset.key} side ${side}: fingers on the grip must turn with it`);
    }
  }
});

// The near level's triangles: corner positions, lamp code and moving part.
function nearTriangles(asset) {
  const { near: level, buffer, start } = asset;
  const view = new DataView(buffer, start + level.vertex_at, level.vertices * 36);
  const Index = level.index_bytes === 2 ? Uint16Array : Uint32Array;
  const indices = new Index(buffer.slice(start + level.index_at, start + level.index_at + level.indices * level.index_bytes));
  const vertex = i => ({ p: [0, 4, 8].map(at => view.getFloat32(i * 36 + at, true)), part: view.getUint8(i * 36 + 25), node: view.getUint8(i * 36 + 26) });
  return Array.from({ length: level.indices / 3 }, (_, t) => [0, 1, 2].map(c => vertex(indices[t * 3 + c])));
}

test("front turn signals can be seen from straight ahead", { skip: !shipped.length }, () => {
  for (const asset of shipped.filter(a => a.kind !== "pedestrian" && a.kind !== "rider" && a.near && !a.key.startsWith("bicycle") && !a.key.startsWith("trailer"))) {
    const area = [0, 0];
    for (const corners of nearTriangles(asset)) {
      if (!corners.every(v => v.part === 4 && v.p[0] > 0)) continue;
      const [a, b, c] = corners.map(v => v.p);
      // The triangle's area as projected on the plane across the road.
      area[a[1] + b[1] + c[1] > 0 ? 0 : 1] += Math.abs((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])) / 2;
    }
    // Both faces of a closed lens project; 40 square centimetres of that is a lamp 6 cm across at the least.
    for (const side of area) assert.ok(side > (asset.kind === "scooter" ? 0.0015 : 0.004), `${asset.key}: ${area.map(v => (v * 1e4).toFixed(0))} cm2 of front turn signal`);
  }
});

// Wheelbase, tyre radius and height (metres) each vehicle mesh has to stay near: values of the class of vehicle it stands
// for, from general knowledge and, where the source's own geometry settled it (NV200 tyres, which are about 4 cm too large
// for the real car; the Isuzu's long wheelbase; the DAF cab height), from the mesh as built. They catch a miniature or a
// later change of scale; they are not measurements of a particular vehicle.
const REAL_SIZES = {
  car_sedan: [2.71, 0.32, 1.46], car_crossover: [2.70, 0.36, 1.69],
  van_nv200: [2.73, 0.35, 1.86],
  truck_canter: [2.50, 0.355, 2.6], truck_isuzu: [7.0, 0.45, 3.6], tractor_daf: [3.6, 0.52, 3.5],
};

test("no vehicle shrinks to a miniature of the thing it stands for", { skip: !shipped.length }, () => {
  for (const asset of shipped.filter(a => REAL_SIZES[a.key])) {
    const pivot = name => asset.parts.find(part => part.name === name);
    const got = [pivot("wheel_fl").pivot[0] - pivot("wheel_rl").pivot[0], pivot("wheel_fl").radius, asset.size_m[2]];
    got.forEach((value, i) => assert.ok(Math.abs(value / REAL_SIZES[asset.key][i] - 1) < 0.1,
      `${asset.key} ${["wheelbase", "tyre radius", "height"][i]} ${value.toFixed(3)}, real ${REAL_SIZES[asset.key][i]}`));
  }
});

test("a bicycle's front end turns with its bars", { skip: !shipped.length }, () => {
  for (const asset of shipped.filter(a => a.key.startsWith("bicycle") && a.near)) {
    assert.ok(asset.steer, `${asset.key} has no steering axis`);
    const triangles = nearTriangles(asset).flat();
    const wheel = asset.parts.findIndex(part => part.name === "wheel_fl");
    assert.ok(triangles.some(v => v.node === wheel));
    const view = new DataView(asset.buffer, asset.start + asset.near.vertex_at);
    let turning = 0, behind = 0;
    for (let i = 0; i < asset.near.vertices; i++) {
      const x = view.getFloat32(i * 36, true), z = view.getFloat32(i * 36 + 8, true), share = view.getUint8(i * 36 + 27);
      if (share !== 255 || view.getUint8(i * 36 + 26) !== 0) continue;
      if (z > 0.6) turning++;
      if (x < 0) behind++;
    }
    assert.ok(turning > 500, `${asset.key}: ${turning} vertices of fork and bars turn`);
    assert.equal(behind, 0, `${asset.key}: nothing behind the middle turns`);
  }
});
