// Crash bodies on the skinned meshes (closed_loop.crash_physics.bodies = "articulated-v1"): the core's 15 named joints
// (BODY_JOINTS, core-frame-adapter.js) placed on the Bip01 skeleton of a version 2 person. A joint of the drawn figure is
// { p: world position, q: [x, y, z, w] turn from the bind pose, U: 3 x 3 stretch in the bind frame (rows) }, so that its
// skinning matrix is turn(q) · U about the bind position. Cross-sections are scaled by the person's height; each bone is also
// scaled along its own length to the core's segment, so that every joint ends where the core computed it.
import { clipPose, jointPositions, turnVector } from "./mesh-v2.js";
import { gaitCycle, selectedMesh, walkedDistance } from "./mesh-assets.js";

// native/core/human_body.cpp: de Leva (1996) male segment lengths at its reference height, and its ankle height (assumed there).
export const CORE = { height: 1.772, thigh: 0.4222, shank: 0.4340, lowerTrunk: 0.1457, trunk: 0.6033, head: 0.2429, hand: 0.0862, foot: 0.2581, ankle: 0.07 };

const DOWN = [0, 0, -1], UP = [0, 0, 1];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const span = (a, b) => Math.hypot(...sub(a, b));
const unit = a => mul(a, 1 / (Math.hypot(...a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
// Normalised lerp, the shorter way round.
export function nlerp(a, b, t) {
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((value, i) => value + (sign * b[i] - value) * t), length = Math.hypot(...q) || 1;
  return q.map(value => value / length);
}
// The smallest rotation that turns direction a into direction b.
export function swing(a, b) {
  const u = unit(a), v = unit(b), d = dot(u, v);
  if (d < -0.99999) return [...unit(cross(Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], u)), 0];
  const q = [...cross(u, v), 1 + d], length = Math.hypot(...q);
  return q.map(value => value / length);
}
// The core's quaternions are w x y z, and rounded to 1e-4 in the stream: made unit again here.
const xyzw = ([w, x, y, z]) => { const length = Math.hypot(w, x, y, z) || 1; return [x / length, y / length, z / length, w / length]; };

// Height of the person the joints belong to, from thigh and shank (rider rows carry no height).
export function bodyHeight(joints) {
  const at = name => joints.find(joint => joint.name === name).position_m;
  const leg = side => span(at(`hip_${side}`), at(`knee_${side}`)) + span(at(`knee_${side}`), at(`ankle_${side}`));
  return CORE.height * (leg("l") + leg("r")) / 2 / (CORE.thigh + CORE.shank);
}

const skeletons = new WeakMap();
function indexed(asset) {
  let ids = skeletons.get(asset);
  if (!ids) skeletons.set(asset, ids = Object.fromEntries(asset.joints.map((joint, j) => [joint.name.replace("Bip01 ", ""), j])));
  return ids;
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// s along every direction, s·k along the unit bind direction `axis`.
const stretch = (s, k = 1, axis = null) => IDENTITY.map((value, i) => s * (value + (axis ? (k - 1) * axis[Math.floor(i / 3)] * axis[i % 3] : 0)));
const applied = (U, v) => [U[0] * v[0] + U[1] * v[1] + U[2] * v[2], U[3] * v[0] + U[4] * v[1] + U[5] * v[2], U[6] * v[0] + U[7] * v[1] + U[8] * v[2]];

// The Studio riders have one bind bone per core joint. Retain the core's twist and stretch only
// along the recorded segment so both ends coincide with the joints even for a different stature.
function riderState(asset, core, scale) {
  return asset.joints.map(({ name, bind, tip }, i) => {
    const { p, q } = core[name];
    if (tip === undefined) {
      if (!name.startsWith("wrist")) return { p, q, U: stretch(scale) };
      const forearm = asset.joints[asset.joints[i].parent];
      return { p, q: qmul(q, swing(sub(bind, forearm.bind), DOWN)), U: stretch(scale) };
    }
    const next = asset.joints[tip], axis = sub(next.bind, bind);
    const base = qmul(q, swing(axis, name === "pelvis" || name === "waist" ? UP : DOWN));
    const end = core[next.name].p, turn = qmul(swing(turnVector(base, axis), sub(end, p)), base);
    return { p, q: turn, U: stretch(scale, span(end, p) / (scale * Math.hypot(...axis)), unit(axis)) };
  });
}

function onSaddle(asset, prior, scale, motion) {
  const { rolled = 0, steer = 0 } = motion?.get(prior.id) ?? {};
  const positions = asset.seatRig.pose(rolled / scale, steer);
  const orientation = attitude(prior.yaw_rad, prior.pitch_rad, prior.roll_rad);
  return asset.joints.map(({ name, bind, tip }) => {
    const at = positions[name], end = asset.joints[tip];
    const q = end ? swing(sub(end.bind, bind), sub(positions[end.name], at)) :
      name.startsWith("wrist") ? axisQuat(asset.seatRig.steer.axis, steer) : [0, 0, 0, 1];
    return { p: add(prior.position_m, turnVector(orientation, mul(at, scale))), q: qmul(orientation, q), U: stretch(scale) };
  });
}

// The drawn skeleton of a body whose core joints are `rows`. `feet` of the result: how far the drawn ankles sit above the core's.
export function bodyState(asset, rows) {
  const ids = indexed(asset), bind = name => asset.joints[ids[name]].bind;
  const core = Object.fromEntries(rows.map(row => [row.name, { p: row.position_m, q: xyzw(row.quaternion) }]));
  const height = bodyHeight(rows), s = height / asset.size_m[2], scaled = height / CORE.height;
  if (asset.seatRig) return riderState(asset, core, s);
  const out = asset.joints.map(() => null);
  const set = (name, p, q, U = stretch(s)) => { out[ids[name]] = { p, q, U }; };
  // A bone from bind joint `from` to `to`, turned about `base` so that it ends on `end`.
  const bone = (name, from, to, start, base, end) => {
    const along = sub(bind(to), bind(from)), length = Math.hypot(...along), wanted = sub(end, start);
    const q = qmul(swing(turnVector(base, along), wanted), base);
    set(name, start, q, stretch(s, Math.hypot(...wanted) / (s * length), unit(along)));
  };

  // Trunk: the joints between hips and neck keep their height fraction on the core's two segments.
  const hips = mix(bind("L Thigh"), bind("R Thigh"), 0.5), neck = bind("Neck"), upright = swing(sub(neck, hips), UP);
  const low = qmul(core.pelvis.q, upright), high = qmul(core.waist.q, upright);
  const hip = mix(core.hip_l.p, core.hip_r.p, 0.5), f = CORE.lowerTrunk / CORE.trunk, trunk = span(neck, hips), axis = unit(sub(neck, hips));
  const kLow = span(core.waist.p, hip) / (s * f * trunk), kHigh = span(core.neck.p, core.waist.p) / (s * (1 - f) * trunk);
  for (const name of ["Bip01", "Pelvis", "Spine", "Spine1", "Spine2"]) {
    if (ids[name] === undefined) continue;
    const g = dot(sub(bind(name), hips), axis) / trunk, w = Math.min(1, Math.max(0, (g - f / 2) / f));
    const on = g < f ? mix(hip, core.waist.p, g / f) : mix(core.waist.p, core.neck.p, (g - f) / (1 - f));
    const beside = sub(bind(name), add(hips, mul(axis, g * trunk))), q = nlerp(low, high, w);
    set(name, add(on, turnVector(q, mul(beside, s))), q, stretch(s, kLow + (kHigh - kLow) * w, axis));
  }
  const head = core.neck.q;
  set("Neck", core.neck.p, nlerp(high, head, 0.5));
  set("Head", add(core.neck.p, turnVector(head, mul(sub(bind("Head"), neck), s))), head);

  for (const [side, c] of [["L", "l"], ["R", "r"]]) {
    const shoulder = core[`shoulder_${c}`], elbow = core[`elbow_${c}`], wrist = core[`wrist_${c}`];
    const clavicle = `${side} Clavicle`, upper = `${side} UpperArm`, fore = `${side} Forearm`, hand = `${side} Hand`;
    bone(clavicle, clavicle, upper, add(core.neck.p, turnVector(high, mul(sub(bind(clavicle), neck), s))), high, shoulder.p);
    bone(upper, upper, fore, shoulder.p, qmul(shoulder.q, swing(sub(bind(fore), bind(upper)), DOWN)), elbow.p);
    const hang = swing(sub(bind(hand), bind(fore)), DOWN);
    bone(fore, fore, hand, elbow.p, qmul(elbow.q, hang), wrist.p);
    set(hand, wrist.p, qmul(wrist.q, hang));

    const root = core[`hip_${c}`], knee = core[`knee_${c}`], foot = core[`ankle_${c}`];
    const thigh = `${side} Thigh`, calf = `${side} Calf`, sole = `${side} Foot`, toe = `${side} Toe0`;
    // The mesh's ankle is higher above its sole than the core's: the sole goes where the core's foot lies.
    const ankle = add(foot.p, turnVector(foot.q, [0, 0, s * bind(sole)[2] - CORE.ankle * scaled]));
    bone(thigh, thigh, calf, root.p, qmul(root.q, swing(sub(bind(calf), bind(thigh)), DOWN)), knee.p);
    bone(calf, calf, sole, knee.p, qmul(knee.q, swing(sub(bind(sole), bind(calf)), DOWN)), ankle);
    set(sole, ankle, foot.q);
    set(toe, add(ankle, turnVector(foot.q, mul(sub(bind(toe), bind(sole)), s))), foot.q);
  }
  const loose = out.findIndex(joint => !joint);
  if (loose >= 0) throw new Error(`no body rule for joint ${asset.joints[loose].name}`);
  return out;
}

const axisQuat = (axis, angle) => [...mul(axis, Math.sin(angle / 2)), Math.cos(angle / 2)];
// The renderer's order: roll, then pitch (nose up positive), then yaw.
export const attitude = (yaw = 0, pitch = 0, roll = 0) => qmul(axisQuat(UP, yaw), qmul(axisQuat([0, 1, 0], -pitch), axisQuat([1, 0, 0], roll)));

// The skeleton of a clip pose stood at `place` = { at, q, scale: [along x, y, z of the model] }, exactly as that box is drawn.
export function clipState(asset, pose, { at, q, scale }) {
  const points = jointPositions(asset.joints, pose);
  return points.map((point, j) => {
    const turn = pose.turn[j], axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(v => turnVector(turn, v));
    // turnᵀ · diag(scale) · turn: the box's scale read in the joint's own bind frame.
    const U = IDENTITY.map((_, i) => axes[Math.floor(i / 3)].reduce((sum, value, k) => sum + value * scale[k] * axes[i % 3][k], 0));
    return { p: add(at, turnVector(q, point.map((value, k) => value * scale[k]))), q: qmul(q, turn), U };
  });
}

// Between two skeletons: the root is lerped, every other joint keeps its offset in its parent's turned frame (so no bone
// shortens on the way). The thighs hang from the pelvis and the clavicles from the upper spine here, as the core's body does.
export function blendStates(asset, from, to, t) {
  const ids = indexed(asset), out = [];
  const hung = { "L Thigh": "Pelvis", "R Thigh": "Pelvis", "L Clavicle": "Spine2", "R Clavicle": "Spine2" };
  const inverse = q => [-q[0], -q[1], -q[2], q[3]];
  asset.joints.forEach((joint, j) => {
    const up = ids[hung[joint.name.replace("Bip01 ", "")]] ?? joint.parent, q = nlerp(from[j].q, to[j].q, t);
    const offset = state => turnVector(inverse(state[up].q), sub(state[j].p, state[up].p));
    const p = up < 0 ? mix(from[j].p, to[j].p, t) : add(out[up].p, turnVector(out[up].q, mix(offset(from), offset(to), t)));
    out.push({ p, q, U: mix(from[j].U, to[j].U, t) });
  });
  return out;
}

// Skinning matrices, three rows of four per joint, relative to `origin`.
export function stateMatrices(asset, state, origin, out, offset = 0) {
  state.forEach(({ p, q, U }, j) => {
    const bind = asset.joints[j].bind, columns = [0, 1, 2].map(c => turnVector(q, [U[c], U[3 + c], U[6 + c]]));
    const move = sub(sub(p, origin), turnVector(q, applied(U, bind)));
    for (let row = 0; row < 3; row++) out.set([columns[0][row], columns[1][row], columns[2][row], move[row]], offset + j * 12 + row * 4);
  });
  return out;
}

// The rider mesh of a motorcycle mesh: the index names, for each rider, the machines that person sits on (`seats`, publish.mjs).
export const riderEntry = (entries, machine) => entries.find(entry => entry.kind === "rider" && entry.seats?.includes(machine?.key)) ?? null;

// The mesh a body is drawn with: a thrown rider is the person who sat on that motorcycle's mesh, helmet on; a struck
// pedestrian the person who walked. `store` is the MeshStore (null while loading), `agents` the frame's, to find the motorcycle.
export function bodyAsset(store, agent, agents, country = null) {
  if (!store) return null;
  if (!agent.source_vehicle_id) return store.ready(selectedMesh(store, agent, false, country));
  const bike = agent.handover?.prior ?? agents.find(other => other.id === agent.source_vehicle_id);
  const own = bike && riderEntry(store.entries, selectedMesh(store, bike, false, country));
  // A motorcycle drawn from a template had no person to carry over: the first rider mesh.
  return store.ready(own ?? store.entries.find(entry => entry.kind === "rider"));
}

// The road under a jointed body: a struck pedestrian's ragdoll row and a rider's own row both say it (null: an older
// recording that does not).
export const roadUnder = agent => agent.ragdoll?.ground_z_m ?? agent.ground_z_m ?? null;

// The figure of one frame. Between the last frame before the core's first joints and that frame (`agent.handover`: the agent or
// the motorcycle of that last frame, and how far between) it goes over from what was drawn there: the seated pose on the
// motorcycle, or the walking step. The seated pose is the machine's (clip `seated:<mesh key>`): one person sits differently on each.
export function figureState(asset, agent, store, walked, country = null, motion = null) {
  const state = bodyState(asset, agent.joints), { prior, alpha } = agent.handover ?? {};
  if (!prior) return state;
  let from = null;
  if (agent.source_vehicle_id) {
    const scooter = store && selectedMesh(store, prior, false, country), seated = scooter && `seated:${scooter.key}`;
    if (asset.seatRig && scooter) {
      from = onSaddle(asset, prior, prior.length_m / scooter.size_m[0], motion);
    } else if (asset.clips[seated]) {
      // Uniformly to the simulated length, as the machine with its baked rider is drawn (meshBox).
      const along = prior.length_m / scooter.size_m[0];
      from = clipState(asset, clipPose(asset, seated, 0), { at: prior.position_m, q: attitude(prior.yaw_rad, prior.pitch_rad, prior.roll_rad),
        scale: [along, along, along] });
    }
  } else {
    const covered = walkedDistance(walked, prior), speed = prior.speed ?? Math.hypot(...(prior.velocity_mps ?? [0, 0]));
    const pose = speed > 0.15 && asset.stride_m > 0 ? clipPose(asset, "walk", gaitCycle(asset, prior, covered)) : clipPose(asset, "idle", 0);
    const s = prior.height_m > 0 ? prior.height_m / asset.size_m[2] : 1;
    from = clipState(asset, pose, { at: prior.position_m, q: attitude(prior.yaw_rad), scale: [s, s, s] });
  }
  return from ? blendStates(asset, from, state, alpha) : state;
}

// The stated fallback without a skinned person (templates view, no mesh assets): round limbs between the core's own joints.
// Radii are the core's contact spheres (human_body.cpp).
export function jointSegments(rows) {
  const j = Object.fromEntries(rows.map(row => [row.name, { p: row.position_m, q: xyzw(row.quaternion) }]));
  const height = bodyHeight(rows), k = height / CORE.height;
  const beyond = (name, local) => add(j[name].p, turnVector(j[name].q, mul(local, k)));
  const out = [];
  const limb = (name, from, to, radius) => out.push({ name, from_m: from, to_m: to, radius_m: radius * k });
  limb("trunk", j.pelvis.p, j.waist.p, 0.11);
  limb("trunk", j.waist.p, j.neck.p, 0.125);
  limb("head", j.neck.p, beyond("neck", [0, 0, CORE.head]), 0.095);
  for (const side of ["l", "r"]) {
    limb("trunk", j.neck.p, j[`shoulder_${side}`].p, 0.06);
    limb("arm", j[`shoulder_${side}`].p, j[`elbow_${side}`].p, 0.047);
    limb("arm", j[`elbow_${side}`].p, j[`wrist_${side}`].p, 0.038);
    limb("hand", j[`wrist_${side}`].p, beyond(`wrist_${side}`, [0, 0, -CORE.hand]), 0.035);
    limb("trunk", j.pelvis.p, j[`hip_${side}`].p, 0.09);
    limb("thigh", j[`hip_${side}`].p, j[`knee_${side}`].p, 0.07);
    limb("shank", j[`knee_${side}`].p, j[`ankle_${side}`].p, 0.05);
    // The core's foot starts at the heel, 0.06 behind the ankle and 0.035 below it.
    limb("shank", beyond(`ankle_${side}`, [-0.06, 0, -0.035]), beyond(`ankle_${side}`, [CORE.foot - 0.06, 0, -0.035]), 0.035);
  }
  return out;
}
