// The near level of a version 2 mesh asset (native/scene): textured indexed geometry, moving parts, a skeleton with its clips.
// Parsing checks, part motion, pose maths, the shader code the agent program takes in under MESH2, and the GPU model.
// The far levels of the same file keep the version 1 layout (mesh-assets.js).
// The last `near.glass_indices` indices are window glass, drawn after everything opaque. A vertex's fourth id byte is its
// share of a motorcycle's steering angle, about the header's `steer` axis { at, axis }.

import { cityMirrorVertices } from "./city-mirrors.js";

export const NEAR_STRIDE = 36;
// The cabin lining and the lamps of a parked car use different bits in iColor.a.
export const OWN_CABIN_FLAG = 1 << 14;
const NO_CABIN = [1e9, 0, 1e9, -1e9];   // Mesh2Model.cabin unset: nothing of it is anyone's lining
export const MAX_NEAR_MATERIALS = 32;
export const MAX_NEAR_PARTS = 16;
export const MAX_JOINTS = 128;
export const KINDS = ["plastic", "paint", "glass", "rubber", "chrome", "cloth", "skin", "metal"];
// Node ids 1 to 4 and 9 to 12 are wheels, 1 and 2 the steered ones; 8 is the seated driver (native/scene/src/main.cpp).
const FRONT = [1, 2], WHEELS = [1, 2, 3, 4, 9, 10, 11, 12];
// Part ids are positions in this list (the shader tells wheels by number), so a file must hold exactly these, in order.
export const VEHICLE_PARTS = ["body", "wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr", "glass", "lamps_front", "lamps_rear", "driver",
  "wheel_3l", "wheel_3r", "wheel_4l", "wheel_4r"];

const fail = text => { throw new Error(`JMSH: ${text}`); };
const whole = value => Number.isInteger(value) && value >= 0;
const triple = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

const object = value => typeof value === "object" && value !== null && !Array.isArray(value);
const within = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;

// Refuses anything that would draw garbage or read outside the file. `start` is where the binary part begins.
export function checkNear(head, buffer, start) {
  const { near, materials, parts, images, joints, clips, steer } = head, size = buffer.byteLength - start;
  const fits = (at, length) => whole(at) && whole(length) && at + length <= size;
  if (!object(near) || !Array.isArray(materials) || !Array.isArray(parts) || !Array.isArray(images)) fail("incomplete near level");
  if (![materials, parts, images, joints ?? []].every(list => Array.isArray(list) && list.every(object))) fail("an entry that is not an object");
  if (!materials.length || materials.length > MAX_NEAR_MATERIALS || !parts.length || parts.length > MAX_NEAR_PARTS) fail("too many or no materials or parts");
  if (![2, 4].includes(near.index_bytes) || !whole(near.indices) || !near.indices || near.indices % 3 || !whole(near.vertices) || !near.vertices) fail("incomplete near level");
  if (near.glass_indices !== undefined && !(whole(near.glass_indices) && near.glass_indices % 3 === 0 && near.glass_indices <= near.indices)) fail("bad glass range");
  if (!fits(near.vertex_at, near.vertices * NEAR_STRIDE) || !fits(near.index_at, near.indices * near.index_bytes)) fail("truncated near level");
  for (const image of images) {
    if (!["image/webp", "image/png", "image/jpeg"].includes(image.type)) fail(`image type ${image.type} (run native/scene/pack.py)`);
    if (!fits(image.at, image.length) || !image.length) fail("truncated image");
    if (!(within(image.width, 1, 1024) && within(image.height, 1, 1024))) fail("image over the size limit");
  }
  for (const material of materials) {
    if (!KINDS.includes(material.kind) || !triple(material.color) || !material.color.every(value => within(value, 0, 1)) || !within(material.rough, 0, 1) || !within(material.metal, 0, 1)) fail("bad material");
    for (const key of ["base", "normal", "orm"]) if (!(Number.isInteger(material[key]) && material[key] >= -1 && material[key] < images.length)) fail("material names a missing image");
  }
  parts.forEach((part, i) => {
    if (typeof part.name !== "string" || !triple(part.pivot) || !within(part.radius, 0, 10)) fail("bad part");
    if (parts.length > 1 && part.name !== VEHICLE_PARTS[i]) fail(`bad part order: ${part.name} at ${i}`);
  });
  if (steer !== undefined && !(object(steer) && triple(steer.at) && triple(steer.axis) && Math.abs(Math.hypot(...steer.axis) - 1) < 1e-3)) fail("bad steering axis");
  if (joints !== undefined) {
    if (!joints.length || joints.length > MAX_JOINTS) fail("bad joint count");
    // Parents come before their children, so the tree has no cycle.
    joints.forEach((joint, j) => { if (!triple(joint.bind) || !(Number.isInteger(joint.parent) && joint.parent >= -1 && joint.parent < j)) fail("bad joint tree"); });
    if (!object(clips) || !object(clips.walk) || !object(clips.idle)) fail("missing clip");
    for (const clip of Object.values(clips)) {
      if (!(object(clip) && whole(clip.frames) && clip.frames >= 1 && clip.period_s > 0) || !fits(clip.at, clip.frames * (12 + 16 * joints.length))) fail("truncated clip");
      if (!new Float32Array(buffer.slice(start + clip.at, start + clip.at + clip.frames * (12 + 16 * joints.length))).every(Number.isFinite)) fail("clip holds a non-number");
    }
  }
  const bytes = new Uint8Array(buffer, start + near.vertex_at, near.vertices * NEAR_STRIDE);
  const floats = new DataView(buffer, start + near.vertex_at, near.vertices * NEAR_STRIDE);
  for (let i = 0; i < near.vertices; i++) {
    const o = i * NEAR_STRIDE;
    if (bytes[o + 24] >= materials.length || bytes[o + 25] > 4 && bytes[o + 25] !== 15 && bytes[o + 25] !== 16 || bytes[o + 26] >= parts.length) fail("vertex names a missing material or part");
    if (![0, 4, 8, 16, 20].every(k => Number.isFinite(floats.getFloat32(o + k, true)))) fail("vertex holds a non-number");
    if (joints === undefined) continue;
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const weight = bytes[o + 32 + k];
      if (weight && bytes[o + 28 + k] >= joints.length) fail("vertex names a missing joint");
      sum += weight;
    }
    if (sum !== 255) fail("joint weights do not sum to one");
  }
  const view = new DataView(buffer, start + near.index_at, near.indices * near.index_bytes);
  for (let i = 0; i < near.indices; i++) if ((near.index_bytes === 2 ? view.getUint16(i * 2, true) : view.getUint32(i * 4, true)) >= near.vertices) fail("index outside the vertices");
}

// The near level with left and right exchanged, for traffic that keeps left: the driver, the wheel and the dashboard move to
// the right. Only for a mesh with nothing that reads wrong reversed (index `rhd`: no lettering, maker's marks removed).
// The far levels show no cabin and stay as they are.
export function mirrorNear(asset) {
  const buffer = asset.buffer.slice(0), { near, start } = asset;
  const view = new DataView(buffer, start + near.vertex_at, near.vertices * NEAR_STRIDE);
  for (let i = 0; i < near.vertices; i++) {
    const o = i * NEAR_STRIDE;
    view.setFloat32(o + 4, -view.getFloat32(o + 4, true), true);
    view.setInt8(o + 13, -view.getInt8(o + 13));
  }
  // The winding turns over with the mirror: turned back.
  const indices = new DataView(buffer, start + near.index_at, near.indices * near.index_bytes), wide = near.index_bytes === 4;
  const get = i => wide ? indices.getUint32(i * 4, true) : indices.getUint16(i * 2, true);
  const set = (i, v) => wide ? indices.setUint32(i * 4, v, true) : indices.setUint16(i * 2, v, true);
  for (let i = 0; i < near.indices; i += 3) { const b = get(i + 1); set(i + 1, get(i + 2)); set(i + 2, b); }
  // A part is named after the side it is on (wheel_fl): the names change sides too, for whoever hides a part by name (hidden_parts).
  const parts = asset.parts.map(part => ({ ...part, name: part.name?.replace(/(?<=_[fr34])[lr]$/, side => side === "l" ? "r" : "l"),
    pivot: [part.pivot[0], -part.pivot[1] || 0, part.pivot[2]] }));
  const driverEye = asset.driverEye?.map((v, axis) => axis === 1 ? -v : v);
  return { ...asset, buffer, parts, driverEye, key: `${asset.key}:rhd` };
}

// ---- moving parts -------------------------------------------------------------------------------

// Where the shader puts a point (model metres) of part `node`: wheels roll with the ground covered; the front pair of a car
// also steers about its own upright axis. A motorcycle names a raked steering axis instead (`axis`), and everything that
// turns with the handlebar says how much of the angle it takes (`share`, 0 to 1).
export function partPoint(parts, node, point, rolled_m, steer_rad, axis = null, share = 0) {
  let out = [...point];
  const wheel = WHEELS.includes(node) && parts[node]?.radius > 0;
  if (wheel) {
    const { pivot, radius } = parts[node];
    const angle = rolled_m / radius, c = Math.cos(angle), s = Math.sin(angle);
    const q = out.map((value, i) => value - pivot[i]);
    let [x, y, z] = [c * q[0] + s * q[2], q[1], c * q[2] - s * q[0]];
    if (!axis && FRONT.includes(node)) [x, y] = [Math.cos(steer_rad) * x - Math.sin(steer_rad) * y, Math.sin(steer_rad) * x + Math.cos(steer_rad) * y];
    out = [x + pivot[0], y + pivot[1], z + pivot[2]];
  }
  if (axis && share > 0) {
    const angle = steer_rad * share;
    out = add(axis.at, turnVector([...axis.axis.map(value => value * Math.sin(angle / 2)), Math.cos(angle / 2)], sub(out, axis.at)));
  }
  return out;
}

const corners = ["front-left","front-right","rear-left","rear-right"];

// The core writes a four-bit mask. A PhysicsWorld replay instead names the detached
// component. A failed tyre or missing telemetry alone does not remove a physical wheel.
export function detachedWheelMask(agent) {
  if (agent.detached_wheel_mask != null) return agent.detached_wheel_mask & 15;
  let mask = 0;
  const parts = agent.components ?? agent.damage?.components;
  if (Array.isArray(parts)) for (const part of parts) {
    if (part?.state !== "detached" || typeof part.id !== "string" || !part.id.startsWith("wheel-")) continue;
    const corner = corners.indexOf(part.id.slice(6));
    if (corner >= 0) mask |= 1 << corner;
  }
  if (Array.isArray(agent.wheels)) for (const wheel of agent.wheels) {
    if (!wheel?.detached) continue;
    const corner = corners.indexOf(wheel.id);
    if (corner >= 0) mask |= 1 << corner;
  }
  return mask;
}

// Bit set of the parts named in `names`, for hiding or darkening them.
export function partMask(parts, names, detached = 0) {
  let mask = 0;
  // The native mask is front-left, front-right, rear-left, rear-right. Match on part name:
  // mirrorNear has already swapped the left and right wheel names on right-hand-drive models.
  if (detached) for (let corner = 0; corner < 4; corner++) {
    if (!(detached & (1 << corner))) continue;
    const index = parts.findIndex(part => part.name === VEHICLE_PARTS[1 + corner]);
    if (index >= 0) mask |= 1 << index;
  }
  for (const name of names ?? []) { const i = parts.findIndex(part => part.name === name); if (i >= 0) mask |= 1 << i; }
  return mask;
}

export const STEER_LAG_M = 1;
// Ground covered and steering angle per vehicle, from the drawn positions alone (display only: the simulation computes neither).
// The steering angle is the one a bicycle model needs for the turn just made; a jump in the replay changes nothing.
export function vehicleMotion(memory, agent, wheelbase_m) {
  const [x, y] = agent.position_m, yaw = agent.yaw_rad ?? 0, last = memory.get(agent.id);
  let rolled = last?.rolled ?? 0, steer = last?.steer ?? 0;
  if (last) {
    const dx = x - last.x, dy = y - last.y, step = Math.hypot(dx, dy);
    if (step > 0.02 && step < 3) {
      const forward = Math.sign(dx * Math.cos(yaw) + dy * Math.sin(yaw)) || 1;
      const turn = Math.atan2(Math.sin(yaw - last.yaw), Math.cos(yaw - last.yaw));
      rolled += forward * step;
      // The replay's yaw moves in steps, so the angle follows over about a metre of travel: one jump on a short step
      // cannot throw the wheels to full lock, or leave them there when the vehicle stops.
      const wanted = Math.max(-0.6, Math.min(0.6, Math.atan(wheelbase_m * turn / (forward * step))));
      steer += (wanted - steer) * (1 - Math.exp(-step / STEER_LAG_M));
    } else if (step <= 0.02) { memory.set(agent.id, { ...last, rolled, steer }); return { rolled, steer }; }
  }
  memory.set(agent.id, { x, y, yaw, rolled, steer });
  return { rolled, steer };
}

// ---- poses --------------------------------------------------------------------------------------

const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const turnVector = (q, v) => {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [v[0] + q[3] * tx + q[1] * tz - q[2] * ty, v[1] + q[3] * ty + q[2] * tx - q[0] * tz, v[2] + q[3] * tz + q[0] * ty - q[1] * tx];
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
// The smallest rotation that turns direction a into direction b.
function swing(a, b) {
  const u = unit(a), v = unit(b), d = dot(u, v);
  if (d < -0.99999) { const axis = unit(cross(Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], u)); return [...axis, 0]; }
  const q = [...cross(u, v), 1 + d], l = Math.hypot(...q);
  return q.map(value => value / l);
}

// The pose of a clip at `phase` cycles (wrapping): { root, turn: one quaternion per joint }.
export function clipPose(asset, name, phase) {
  const clip = asset.clips[name], count = asset.joints.length, stride = 3 + 4 * count;
  const data = asset.clipData[name] ??= new Float32Array(asset.buffer.slice(asset.start + clip.at, asset.start + clip.at + clip.frames * stride * 4));
  const at = (phase - Math.floor(phase)) * clip.frames, first = Math.floor(at) % clip.frames, second = (first + 1) % clip.frames, k = at - Math.floor(at);
  const mix = i => data[first * stride + i] * (1 - k) + data[second * stride + i] * k;
  const turn = [];
  for (let j = 0; j < count; j++) {
    const o = 3 + j * 4;
    let flip = 0;
    for (let c = 0; c < 4; c++) flip += data[first * stride + o + c] * data[second * stride + o + c];
    const q = [0, 1, 2, 3].map(c => data[first * stride + o + c] * (1 - k) + (flip < 0 ? -1 : 1) * data[second * stride + o + c] * k);
    const l = Math.hypot(...q) || 1;
    turn.push(q.map(value => value / l));
  }
  return { root: [mix(0), mix(1), mix(2)], turn };
}

// Joint positions of a pose: bone lengths are the model's own.
export function jointPositions(joints, pose) {
  const at = [];
  joints.forEach((joint, j) => { at.push(joint.parent < 0 ? [...pose.root] : add(at[joint.parent], turnVector(pose.turn[joint.parent], sub(joint.bind, joints[joint.parent].bind)))); });
  return at;
}

// A pose from joint positions (array by joint index; null where unknown). Joints are turned from the root down: towards one
// known point below it by the smallest swing, towards two or more by aligning both directions. Positions say nothing about
// twist about a bone's own axis, so that is inherited from the joint above. Joints with nothing known below keep the bend
// they have in `rest` (a pose; the bind pose without one), so that unknown arms hang instead of sticking out.
export function poseFromPositions(joints, targets, rest = null) {
  const children = joints.map(() => []);
  joints.forEach((joint, j) => { if (joint.parent >= 0) children[joint.parent].push(j); });
  // The nearest known joints below j, through unknown ones.
  const below = j => children[j].flatMap(c => targets[c] ? [c] : below(c));
  const pose = { root: null, turn: [] };
  const known = targets.findIndex(Boolean);
  if (known < 0) return { root: [...joints[0].bind], turn: joints.map(() => [0, 0, 0, 1]) };
  pose.root = targets[0] ? [...targets[0]] : add(targets[known], sub(joints[0].bind, joints[known].bind));
  const at = [];
  joints.forEach((joint, j) => {
    const up = joint.parent;
    at.push(up < 0 ? pose.root : add(at[up], turnVector(pose.turn[up], sub(joint.bind, joints[up].bind))));
    let turn = up < 0 ? [0, 0, 0, 1] : pose.turn[up];
    if (rest) turn = up < 0 ? rest.turn[j] : qmul(turn, qmul([-rest.turn[up][0], -rest.turn[up][1], -rest.turn[up][2], rest.turn[up][3]], rest.turn[j]));
    const aims = below(j).map(c => ({ now: sub(joints[c].bind, joint.bind), wanted: sub(targets[c], at[j]) })).filter(a => Math.hypot(...a.now) > 1e-4);
    if (aims.length) {
      // The longest direction leads; the one most across it fixes the turn about the first.
      aims.sort((a, b) => Math.hypot(...b.now) - Math.hypot(...a.now));
      turn = qmul(swing(turnVector(turn, aims[0].now), aims[0].wanted), turn);
      const axis = unit(aims[0].wanted), across = v => sub(v, axis.map(value => value * dot(v, axis)));
      let best = null, most = 0.02;
      for (const aim of aims.slice(1)) { const size = Math.hypot(...across(turnVector(turn, aim.now))); if (size > most && Math.hypot(...across(aim.wanted)) > 0.02) { best = aim; most = size; } }
      if (best) {
        const from = across(turnVector(turn, best.now)), to = across(best.wanted);
        const angle = Math.atan2(dot(cross(from, to), axis), dot(from, to));
        turn = qmul([...axis.map(value => value * Math.sin(angle / 2)), Math.cos(angle / 2)], turn);
      }
    }
    pose.turn.push(turn);
  });
  return pose;
}

// The pose with its arms raised for a gesture: `arms` is { L: [upper, fore], R: [...] }, directions in the model's frame (x
// forward, y left). Each named bone is swung to its direction and everything below it (hand, fingers) goes with it.
export function raiseArms(joints, pose, arms) {
  const turn = pose.turn.map(q => [...q]);
  const index = name => joints.findIndex(joint => joint.name === `Bip01 ${name}`);
  const under = (j, top) => j >= 0 && (j === top || under(joints[j].parent, top));
  for (const [side, [upper, fore]] of Object.entries(arms)) {
    const chain = ["UpperArm", "Forearm", "Hand"].map(bone => index(`${side} ${bone}`));
    if (chain.some(j => j < 0)) continue;
    for (const [k, wanted] of [upper, fore].entries()) {
      const top = chain[k], end = chain[k + 1];
      const delta = swing(turnVector(turn[top], sub(joints[end].bind, joints[top].bind)), wanted);
      for (let j = 0; j < joints.length; j++) if (under(j, top)) turn[j] = qmul(delta, turn[j]);
    }
  }
  return { root: pose.root, turn };
}

// Joint targets of a struck pedestrian from the body segments the physics computed (shank: ankle to knee, thigh: knee to hip,
// trunk: hip to neck, head: neck to head; one leg for both), in the model's frame: origin and yaw of the drawn instance, scale
// from the segment lengths. The physics is planar, so the two legs lie side by side as far apart as the model's own. Returns
// { targets, scale }, or null when a segment is missing.
export function segmentTargets(joints, segments, origin, yaw) {
  const by = Object.fromEntries(segments.map(segment => [segment.name, segment]));
  const bind = name => joints.findIndex(joint => joint.name === `Bip01 ${name}`);
  const ids = Object.fromEntries(["Pelvis", "Neck", "Head", "L Thigh", "R Thigh", "L Calf", "R Calf", "L Foot", "R Foot"].map(name => [name, bind(name)]));
  if (!["shank", "thigh", "trunk", "head"].every(name => by[name]) || Object.values(ids).some(id => id < 0)) return null;
  const span = (a, b) => Math.hypot(...sub(b, a));
  const at = name => joints[ids[name]].bind;
  const scale = (span(by.shank.from_m, by.shank.to_m) + span(by.thigh.from_m, by.thigh.to_m) + span(by.trunk.from_m, by.trunk.to_m))
    / (span(at("L Foot"), at("L Calf")) + span(at("L Calf"), at("L Thigh")) + span(at("Pelvis"), at("Neck")));
  if (!(scale > 0)) return null;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const local = world => { const d = sub(world, origin); return [(c * d[0] + s * d[1]) / scale, (c * d[1] - s * d[0]) / scale, d[2] / scale]; };
  const ankle = local(by.shank.from_m), knee = local(by.shank.to_m), hip = local(by.thigh.to_m), neck = local(by.trunk.to_m), crown = local(by.head.to_m);
  // The model's left: across the trunk and the heading.
  let left = cross(unit(sub(neck, hip)), [1, 0, 0]);
  left = Math.hypot(...left) > 0.1 ? unit(left) : [0, 1, 0];
  const beside = (point, name) => add(point, left.map(value => value * at(name)[1]));
  const targets = joints.map(() => null);
  targets[0] = hip;
  targets[ids.Pelvis] = hip;
  targets[ids.Neck] = neck;
  targets[ids.Head] = add(neck, unit(sub(crown, neck)).map(value => value * span(at("Neck"), at("Head"))));
  for (const side of ["L", "R"]) {
    targets[ids[`${side} Thigh`]] = beside(hip, `${side} Thigh`);
    targets[ids[`${side} Calf`]] = beside(knee, `${side} Calf`);
    targets[ids[`${side} Foot`]] = beside(ankle, `${side} Foot`);
  }
  return { targets, scale };
}

// Skinning matrices of a pose, three rows of four per joint, written into `out` from `offset`.
export function skinMatrices(joints, pose, out, offset = 0) {
  const at = jointPositions(joints, pose);
  joints.forEach((joint, j) => {
    const q = pose.turn[j], moved = sub(at[j], turnVector(q, joint.bind));
    const x = turnVector(q, [1, 0, 0]), y = turnVector(q, [0, 1, 0]), z = turnVector(q, [0, 0, 1]);
    for (let row = 0; row < 3; row++) out.set([x[row], y[row], z[row], moved[row]], offset + j * 12 + row * 4);
  });
  return out;
}

// ---- shader code (gl.js includes it in the agent program under MESH2) ----------------------------

export const MESH2_VS_DECL = `
in vec3 a2Pos;
in vec3 a2Normal;
in vec2 a2Uv;
in vec4 a2Ids;     // material, lamp code, moving part, share of the steering angle
in vec4 a2Joints;
in vec4 a2Weights;
in vec4 iParts;    // ground covered (m), steering (rad), hidden parts, darkened parts
uniform vec3 uSize;
uniform vec4 uPivot[${MAX_NEAR_PARTS}];   // pivot, wheel radius (0: does not move)
uniform vec4 uMatColor[${MAX_NEAR_MATERIALS}]; // rgb, kind
uniform sampler2D uJoints;
uniform float uSkinned;
uniform float uLiningFrom; // model z (driver-eye.js liningFrom)
uniform vec4 uCabin;      // [model z, model |y|, z, model x]: one's own paint within |y| is a lining above z (driver-eye.js)
                          // and, behind x, above the lower z too (dash.js)
uniform vec3 uSteerAt;    // a motorcycle's steering axis (uSteerAxis zero: the front wheels steer about their own)
uniform vec3 uSteerAxis;
vec3 turnAbout(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
vec3 aPos;
vec3 aNormal;
vec4 aColor;
float aPart;
out vec2 vUv;
flat out int vMat;
flat out float vDarkPart;
flat out float vOwnCabin;
out float vInCabin;
out float vInUpper;   // of a car, within the cabin's width
out float vAbove;     // model z over the belt line: trim and pillars above it are the light lining
out float vInBare;    // inside a shell with no interior of its own: any surface there is lining, its livery's plastic too
bool mesh2Hidden;
void mesh2Vertex() {
  vec3 p = a2Pos;
  vec3 n = a2Normal;
  int node = int(a2Ids.z + 0.5);
  // 1 is a skinned person. 2 is a bicycle with a small palette just for the crank and legs.
  if (uSkinned > 0.5 && (uSkinned < 1.5 || a2Joints.x > 0.0)) {
    vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0);
    for (int k = 0; k < 4; k++) {
      float w = a2Weights[k];
      if (w <= 0.0) continue;
      int x = int(a2Joints[k] + 0.5) * 3;
      r0 += w * texelFetch(uJoints, ivec2(x, gl_InstanceID), 0);
      r1 += w * texelFetch(uJoints, ivec2(x + 1, gl_InstanceID), 0);
      r2 += w * texelFetch(uJoints, ivec2(x + 2, gl_InstanceID), 0);
    }
    p = vec3(dot(r0, vec4(p, 1.0)), dot(r1, vec4(p, 1.0)), dot(r2, vec4(p, 1.0)));
    n = normalize(vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n)));
    // A whole body from the core (iParts.y 1): iParts.x is the road below the instance, and no skin goes under it.
    if (uSkinned < 1.5 && iParts.y > 0.5) p.z = max(p.z, iParts.x + 0.005);
  }
  vec4 pivot = uPivot[node];
  if (((node >= 1 && node <= 4) || (node >= 9 && node <= 12)) && pivot.w > 0.0) {
    // Rolled and steered in model metres, before the box scales them, so a wheel stays round.
    float angle = mod(iParts.x / pivot.w, 6.2831853);
    float c = cos(angle), s = sin(angle);
    vec3 q = p - pivot.xyz;
    q = vec3(c * q.x + s * q.z, q.y, c * q.z - s * q.x);
    n = vec3(c * n.x + s * n.z, n.y, c * n.z - s * n.x);
    if (node <= 2 && dot(uSteerAxis, uSteerAxis) == 0.0) {
      float ct = cos(iParts.y), st = sin(iParts.y);
      q.xy = vec2(ct * q.x - st * q.y, st * q.x + ct * q.y);
      n.xy = vec2(ct * n.x - st * n.y, st * n.x + ct * n.y);
    }
    p = q + pivot.xyz;
  }
  if (a2Ids.w > 0.0 && dot(uSteerAxis, uSteerAxis) > 0.0) {
    float angle = iParts.y * a2Ids.w / 255.0;
    p = uSteerAt + turnAbout(p - uSteerAt, uSteerAxis, angle);
    n = turnAbout(n, uSteerAxis, angle);
  }
  mesh2Hidden = ((int(iParts.z + 0.5) >> node) & 1) != 0;
  vDarkPart = float((int(iParts.w + 0.5) >> node) & 1);
  vOwnCabin = float((int(iColor.a + 0.5) & ${OWN_CABIN_FLAG}) != 0);
  vInBare = float(p.z > uCabin.z && p.x < uCabin.w && abs(p.y) < uCabin.y);
  vInCabin = float(p.z > uCabin.x && abs(p.y) < uCabin.y);
  vInUpper = float(abs(p.y) < uCabin.y);
  vAbove = p.z - uLiningFrom;
  vMat = int(a2Ids.x + 0.5);
  vUv = a2Uv;
  aPos = p / uSize;
  aNormal = n * uSize;
  aColor = vec4(uMatColor[vMat].rgb, 1.0);
  aPart = a2Ids.y;
}
`;

export const MESH2_FS_DECL = `
precision highp sampler2DArray;
in vec2 vUv;
flat in int vMat;
flat in float vDarkPart;
flat in float vOwnCabin;
in float vInCabin;
in float vInBare;
in float vInUpper;
in float vAbove;
uniform vec4 uMatColor[${MAX_NEAR_MATERIALS}];
uniform vec4 uMatSurface[${MAX_NEAR_MATERIALS}]; // roughness, metalness, base colour layer, normal layer
uniform vec4 uMatMore[${MAX_NEAR_MATERIALS}];    // roughness/metalness layer
uniform sampler2DArray uColorMaps; // sRGB
uniform sampler2DArray uDataMaps;  // linear
uniform float uGlass;              // 1: the pass that draws the windows, see-through
uniform float uGlassFar;           // metres per metre of length at which the near level ends; the windows are opaque just before
uniform int uGarment;              // the material of a person's clothes and limbs, -1 for anything else
// Tangent frame from screen derivatives, so the file needs no tangents.
vec3 mappedNormal(vec3 n, vec3 world, vec3 texel) {
  vec3 dp1 = dFdx(world), dp2 = dFdy(world);
  vec2 du1 = dFdx(vUv), du2 = dFdy(vUv);
  vec3 p2 = cross(dp2, n), p1 = cross(n, dp1);
  vec3 t = p2 * du1.x + p1 * du2.x, b = p2 * du1.y + p1 * du2.y;
  float scale = max(dot(t, t), dot(b, b));
  if (scale <= 1e-20) return n;
  vec3 m = texel * 2.0 - 1.0;
  // Texture rows run downwards, glTF's green channel upwards.
  return normalize(mat3(t * inversesqrt(scale), -b * inversesqrt(scale), n) * m);
}
`;

// Replaces the version 1 albedo, gloss, specular and reflection of the realistic fragment shader.
export const MESH2_FS_SURFACE = `
    vec4 ms = uMatSurface[vMat];
    int kind = int(uMatColor[vMat].w + 0.5);
    float rough = ms.x, metal = ms.y;
    bool painted = vPart == 1;
    if (ms.z >= 0.0) {
      vec4 texel = texture(uColorMaps, vec3(vUv, ms.z));
      if (texel.a < 0.5) discard;
      if (!painted && vPart < 2) albedo = texel.rgb * albedo;   // lamps look the same at every level
      // The middle of a person's body map is the upper garment (the Rocketbox layout all nine share).
      if (vCloth.a > 0.5 && vMat == uGarment && vUv.x > 0.31 && vUv.x < 0.69) {
        vec3 own = pow(texel.rgb, vec3(1.0 / 2.2));
        if (!skinTone(own)) albedo = pow(garment(vCloth.rgb, own), vec3(2.2));
      }
    }
    if (ms.w >= 0.0) n = mappedNormal(n, vWorld, texture(uDataMaps, vec3(vUv, ms.w)).rgb);
    float orm = uMatMore[vMat].x;
    if (orm >= 0.0) { vec2 gb = texture(uDataMaps, vec3(vUv, orm)).gb; rough *= gb.x; metal *= gb.y; }
    if (vPart >= 2) { rough = 0.15; metal = 0.0; kind = 2; }
    reflectK = 0.0;
    if (kind == 1) { gloss = 0.9; specK = 0.055; reflectK = 0.3; }                       // paint under a clear coat
    else if (kind == 2) { gloss = 0.95; specK = 0.07; reflectK = vPart < 2 ? 0.3 : 0.7; albedo *= 0.55; gGlintSun = 0.5;   // glass [assumption]
      if (vPart < 2) albedo = vec3(dot(albedo, vec3(0.333))); }   // windows: neutral, the sky seen in them faint; lamps as before
    else if (kind == 3) { gloss = 0.08; specK = 0.02; }                                  // rubber
    else if (kind == 4) { gloss = 0.92; specK = 0.7; reflectK = 0.8; albedo *= 0.3; }    // chrome
    else if (kind == 5) { gloss = 0.04; specK = 0.015; }                                 // cloth
    else if (kind == 6) { gloss = 0.3; specK = 0.028; }                                  // skin
    else {
      gloss = clamp(1.0 - rough, 0.05, 0.95);
      specK = mix(0.035, 0.5, metal);
      reflectK = mix(0.12 * gloss * gloss, 0.6 * gloss, metal);
      albedo *= 1.0 - 0.55 * metal;
    }
    if (vDarkPart > 0.5) { albedo *= 0.25; reflectK *= 0.4; }
    if (vScuff > 0.0) { gloss = mix(gloss, 0.3, vScuff); reflectK *= 1.0 - 0.9 * vScuff; }
    if (uSurface.x > 0.0) { gloss = mix(gloss, 0.9, uSurface.x * 0.5); reflectK = max(reflectK, 0.15 * uSurface.x); }
    // Inside the vehicle looked from. The imported trim is as dark as 0.6 % reflectance, which no plastic is: at noon it read as
    // a hole. [assumption] no trim under 4 %.
    // Seen from inside, a surface that faces away is the other side of what the eye meets: lit as facing the eye, and body
    // paint seen that way is a lining (it showed as white slivers along the edges of the dashboard and pillars).
    bool lining = false;
    bool behind = vOwnCabin > 0.5 && dot(normalize(vNormal), uEye - vWorld) < 0.0;
    if (behind) {
      n = -n;
      lining = vPart == 1 || kind == 1;
    }
    lining = lining || vOwnCabin > 0.5 && (vInCabin > 0.999 && (vPart == 1 || kind == 1) || vInBare > 0.999 && (vPart == 1 || kind <= 1));
    if (lining) { albedo = vec3(0.04); gloss = 0.2; specK = 0.03; reflectK = 0.0; cabinSky = albedo; }
    // A car's roof lining, header and pillar trim are light grey to beige above the belt line. [assumption] the reflectance: a
    // third of the cloth's, since the sky lamp here reaches inside unshaded and more read as white as the buildings outside.
    float upper = vOwnCabin > 0.5 && vInUpper > 0.999 && (lining || vPart == 0 && kind <= 1) ? smoothstep(-0.015, 0.015, vAbove) : 0.0;
    if (upper > 0.0) {
      vec3 light = vec3(0.13, 0.12, 0.105);
      albedo = mix(albedo, light, upper); cabinSky = mix(cabinSky, light, upper);
      if (upper > 0.5) { lining = true; gloss = 0.1; specK = 0.02; reflectK = 0.0; }
    }
    if (vOwnCabin > 0.5 && !lining && vPart == 0 && (kind == 0 || kind == 3 || kind >= 5)) {
      float shade = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
      albedo += max(0.04 - shade, 0.0);
      cabinSky = albedo;
    }
    // Trim and lining, as against the bonnet and mirrors the eye sees from outside: closed in from the lamps, open to the
    // windows ahead and at the sides, and not a mirror for the open sky.
    if (vOwnCabin > 0.5 && (lining || kind != 1 && vPart != 1)) {
      vec3 facing = behind ? -vLocalNormal : vLocalNormal;
      cabinWindow = 0.5 + 0.7 * max(facing.x, 0.0) + 0.5 * abs(facing.y);   // [assumption]
      cabinSky = albedo;
      reflectK *= 0.2;
      gCabinShade = 0.12;                                                   // [assumption]
      gGlintMax = 0.03;   // and no sun sheen along edges seen at a glance, which drew pale slits under the roof [assumption]
    }
`;

// ---- GPU ----------------------------------------------------------------------------------------

// Decodes the file's images once, at one size per asset (a texture array needs it). No-op where the browser cannot.
export async function decodeImages(asset) {
  if (!asset.near || !asset.images.length || typeof globalThis.createImageBitmap !== "function") return asset;
  const side = Math.max(...asset.images.flatMap(image => [image.width, image.height]));
  asset.bitmaps = await Promise.all(asset.images.map(image => createImageBitmap(new Blob([new Uint8Array(asset.buffer, asset.start + image.at, image.length)], { type: image.type }),
    { premultiplyAlpha: "none", colorSpaceConversion: "none", resizeWidth: side, resizeHeight: side, resizeQuality: "high" })));
  asset.imageSide = side;
  return asset;
}

// Bytes on the GPU: vertices, indices and both texture arrays with their mip chains.
export const nearBytes = asset => asset.near.vertices * NEAR_STRIDE + asset.near.indices * asset.near.index_bytes + Math.round(asset.images.length * (asset.imageSide ?? 0) ** 2 * 4 * 4 / 3);

export function nearVertexData({ key, buffer, start, near }) {
  const source = new Uint8Array(buffer, start + near.vertex_at, near.vertices * NEAR_STRIDE);
  return cityMirrorVertices(key, source, NEAR_STRIDE);
}

export class Mesh2Model {
  constructor(gl, asset, locations) {
    this.gl = gl;
    this.asset = asset;
    this.instances = 0;
    this.capacity = 0;
    this.partCapacity = 0;
    this.glows = [];
    const { near, buffer, start } = asset;
    this.vao = gl.createVertexArray();
    this.buffers = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
    const [vertexBuffer, indexBuffer, instanceBuffer, partBuffer] = this.buffers;
    this.instanceBuffer = instanceBuffer;
    this.partBuffer = partBuffer;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, nearVertexData(asset), gl.STATIC_DRAW);
    for (const [name, size, type, normalized, offset] of [["a2Pos", 3, gl.FLOAT, false, 0], ["a2Normal", 3, gl.BYTE, true, 12], ["a2Uv", 2, gl.FLOAT, false, 16],
      ["a2Ids", 4, gl.UNSIGNED_BYTE, false, 24], ["a2Joints", 4, gl.UNSIGNED_BYTE, false, 28], ["a2Weights", 4, gl.UNSIGNED_BYTE, true, 32]]) {
      gl.enableVertexAttribArray(locations[name]);
      gl.vertexAttribPointer(locations[name], size, type, normalized, NEAR_STRIDE, offset);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(buffer, start + near.index_at, near.indices * near.index_bytes), gl.STATIC_DRAW);
    this.indexType = near.index_bytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    for (const [i, name] of ["iPose", "iDims", "iColor", "iExtra"].entries()) {
      gl.enableVertexAttribArray(locations[name]);
      gl.vertexAttribPointer(locations[name], 4, gl.FLOAT, false, 64, i * 16);
      gl.vertexAttribDivisor(locations[name], 1);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, partBuffer);
    gl.enableVertexAttribArray(locations.iParts);
    gl.vertexAttribPointer(locations.iParts, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(locations.iParts, 1);
    gl.bindVertexArray(null);

    this.pivots = new Float32Array(MAX_NEAR_PARTS * 4);
    asset.parts.forEach((part, i) => this.pivots.set([...part.pivot, part.radius], i * 4));
    this.colors = new Float32Array(MAX_NEAR_MATERIALS * 4);
    this.surfaces = new Float32Array(MAX_NEAR_MATERIALS * 4);
    this.more = new Float32Array(MAX_NEAR_MATERIALS * 4);
    // Colour images are sRGB, the others are numbers; each set is one texture array.
    const colorLayers = [], dataLayers = [];
    const layer = (list, image) => { if (image < 0 || !asset.bitmaps) return -1; let at = list.indexOf(image); if (at < 0) at = list.push(image) - 1; return at; };
    asset.materials.forEach((m, i) => {
      this.colors.set([...m.color, KINDS.indexOf(m.kind)], i * 4);
      this.surfaces.set([m.rough, m.metal, layer(colorLayers, m.base), layer(dataLayers, m.normal)], i * 4);
      this.more.set([layer(dataLayers, m.orm), 0, 0, 0], i * 4);
    });
    this.colorMaps = this.textureArray(colorLayers, gl.SRGB8_ALPHA8);
    this.dataMaps = this.textureArray(dataLayers, gl.RGBA8);
    this.jointWidth = (asset.joints?.length ?? asset.pedals?.count ?? 1) * 3;
    this.jointRows = 0;
    this.joints = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.joints);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.jointWidth, 1, 0, gl.RGBA, gl.FLOAT, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  textureArray(images, format) {
    const { gl } = this, side = images.length ? this.asset.imageSide : 1;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(side)) + 1, format, side, side, Math.max(1, images.length));
    images.forEach((image, i) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.asset.bitmaps[image]));
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  // instanceData: the ordinary 16 floats per instance; partData: iParts; jointData: joints x 12 floats per instance.
  upload(instanceData, partData, count, jointData) {
    const { gl } = this;
    if (count > this.capacity) {
      this.capacity = Math.max(16, Math.ceil(count * 1.5));
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 64, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 16, gl.DYNAMIC_DRAW);
    }
    if (count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, instanceData, 0, count * 16);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, partData, 0, count * 4);
      if (jointData) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.joints);
        if (count > this.jointRows) {
          this.jointRows = this.capacity;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.jointWidth, this.jointRows, 0, gl.RGBA, gl.FLOAT, null);
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.jointWidth, count, gl.RGBA, gl.FLOAT, jointData);
        gl.activeTexture(gl.TEXTURE0);
      }
    }
    this.instances = count;
  }

  // Draws with the bound MESH2 program; `uniforms` are its locations. `range`: "opaque", "glass" (the windows, last in the
  // index list) or "all".
  draw(uniforms, range = "all") {
    const { indices, glass_indices: glass = 0, index_bytes: width } = this.asset.near;
    const [first, count] = range === "glass" ? [indices - glass, glass] : range === "opaque" ? [0, indices - glass] : [0, indices];
    if (!this.instances || !count) return;
    const { gl } = this;
    gl.uniform3fv(uniforms.uSize, this.asset.size_m);
    gl.uniform4fv(uniforms.uPivot, this.pivots);
    if (uniforms.uMatColor) gl.uniform4fv(uniforms.uMatColor, this.colors);
    // A skinned person's first cloth material is the body; the later one is hair.
    if (uniforms.uGarment) gl.uniform1i(uniforms.uGarment, this.asset.joints ? this.asset.materials.findIndex(m => m.kind === "cloth") : -1);
    if (uniforms.uMatSurface) gl.uniform4fv(uniforms.uMatSurface, this.surfaces);
    if (uniforms.uMatMore) gl.uniform4fv(uniforms.uMatMore, this.more);
    gl.uniform1f(uniforms.uSkinned, this.asset.joints ? 1 : this.asset.pedals ? 2 : 0);
    if (uniforms.uCabin) gl.uniform4fv(uniforms.uCabin, this.cabin ?? NO_CABIN);
    if (uniforms.uLiningFrom) gl.uniform1f(uniforms.uLiningFrom, this.liningFrom ?? NO_CABIN[0]);
    if (uniforms.uSteerAt) gl.uniform3fv(uniforms.uSteerAt, this.asset.steer?.at ?? [0, 0, 0]);
    if (uniforms.uSteerAxis) gl.uniform3fv(uniforms.uSteerAxis, this.asset.steer?.axis ?? [0, 0, 0]);
    if (uniforms.uGlass) gl.uniform1f(uniforms.uGlass, range === "glass" ? 1 : 0);
    for (const [unit, name, target, texture] of [[2, "uColorMaps", gl.TEXTURE_2D_ARRAY, this.colorMaps], [3, "uDataMaps", gl.TEXTURE_2D_ARRAY, this.dataMaps], [4, "uJoints", gl.TEXTURE_2D, this.joints]]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, texture);
      if (uniforms[name]) gl.uniform1i(uniforms[name], unit);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, count, this.indexType, first * width, this.instances);
  }

  dispose() {
    const { gl } = this;
    for (const view of this.glows) view.dispose();
    for (const buffer of this.buffers) gl.deleteBuffer(buffer);
    for (const texture of [this.colorMaps, this.dataMaps, this.joints]) gl.deleteTexture(texture);
    gl.deleteVertexArray(this.vao);
  }
}
