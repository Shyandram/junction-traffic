// The drawn skeleton against the core's joints (body-pose.js), on the real meshes of studio/assets/meshes.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { BODY_JOINTS, adaptCoreFrame, namedJoints } from "../sources/core-frame-adapter.js";
import { interpolateObservation } from "../sources/common.js";
import { LiveSource } from "../sources/live.js";
import { CORE, attitude, bodyAsset, bodyHeight, bodyState, clipState, figureState, jointSegments, stateMatrices } from "./body-pose.js";
import { builtInVehicle, fleet } from "./fleet/catalogue.js";
import { MeshStore, meshBox, parseMeshAsset, pickMesh } from "./mesh-assets.js";
import { clipPose, turnVector } from "./mesh-v2.js";

const folder = new URL("../../assets/meshes/", import.meta.url);
const present = existsSync(new URL("index.json", folder));
const entries = present ? JSON.parse(readFileSync(new URL("index.json", folder), "utf8")).assets : [];
const load = key => {
  const bytes = readFileSync(new URL(`${key}.jmsh`, folder));
  return parseMeshAsset(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
};
const sources = new URL("../../../native/scene/assets.json", import.meta.url);
const compiled = existsSync(sources);
const assets = entries.filter(entry => !entry.mesh).map(entry => load(entry.key));   // a derived entry has no file of its own
// The Studio's store with every mesh already there; `only` leaves one motorcycle to sit on.
async function stored(only = null) {
  const store = new MeshStore(entries.filter(entry => !only || entry.kind !== "scooter" || entry.key === only), key => assets.find(a => a.key === key));
  await store.loadAll();
  return store;
}
const meshes = await stored();
if (!compiled) {
  for (const m of fleet.filter(s => s.key.startsWith("studio_classic125"))) {
    meshes.entries.push(m);
    meshes.assets.set(m.key,builtInVehicle(m.key));
  }
}
const machines = entries.filter(entry => entry.kind === "scooter" && entry.draws.includes("motorcycle")).map(entry => entry.key);
// The person who sits on each machine (native/scene/assets.json), for the thrown one to be the same.
const spec = compiled ? JSON.parse(readFileSync(sources,"utf8")).assets : [];
const person = key => spec.find(asset => asset.key === key);
const people = assets.filter(asset => asset.kind === "pedestrian" || asset.kind === "rider");
const skip = !present;
const privateRiders = skip || !compiled && "compiled rider files absent from the public edition";

// The core's own posture from segment turns (native/core/human_body.cpp build(); lengths and offsets as there), rows as streamed.
const L = { ...CORE, mid: 0.2155, upperTrunk: 0.2421, upperArm: 0.2817, forearm: 0.2689, hipHalf: 0.09, shoulderHalf: 0.19, drop: 0.04 };
const axisAngle = (axis, degrees) => [Math.cos(degrees * Math.PI / 360), ...axis.map(v => v * Math.sin(degrees * Math.PI / 360))];
const wxyz = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
const rotate = ([w, x, y, z], v) => turnVector([x, y, z, w], v);
const plus = (a, b) => a.map((value, i) => value + b[i]);
function corePose({ root = [10, 20, null], body = [1, 0, 0, 0], bend = {}, height = 1.7 } = {}) {
  const s = height / L.height, q = BODY_JOINTS.map(name => wxyz(body, bend[name] ?? [1, 0, 0, 0])), at = [];
  const i = name => BODY_JOINTS.indexOf(name), along = (from, name, v) => plus(at[i(from)], rotate(q[i(name)], v.map(value => value * s)));
  at[0] = [root[0], root[1], root[2] ?? (L.ankle + L.shank + L.thigh) * s];
  at[1] = along("pelvis", "pelvis", [0, 0, L.lowerTrunk]);
  at[2] = along("waist", "waist", [0, 0, L.mid + L.upperTrunk]);
  for (const [side, m] of [["l", 1], ["r", -1]]) {
    at[i(`shoulder_${side}`)] = along("neck", "waist", [0, m * L.shoulderHalf, -L.drop]);
    at[i(`elbow_${side}`)] = along(`shoulder_${side}`, `shoulder_${side}`, [0, 0, -L.upperArm]);
    at[i(`wrist_${side}`)] = along(`elbow_${side}`, `elbow_${side}`, [0, 0, -L.forearm]);
    at[i(`hip_${side}`)] = along("pelvis", "pelvis", [0, m * L.hipHalf, 0]);
    at[i(`knee_${side}`)] = along(`hip_${side}`, `hip_${side}`, [0, 0, -L.thigh]);
    at[i(`ankle_${side}`)] = along(`knee_${side}`, `knee_${side}`, [0, 0, -L.shank]);
  }
  return namedJoints(at.map((p, k) => [...p, ...q[k]]));
}

const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
const everywhere = turn => Object.fromEntries(BODY_JOINTS.map(name => [name, turn]));
const POSES = {
  standing: {},
  bent: { bend: { waist: axisAngle(Y, 70), neck: axisAngle(Y, 60), elbow_l: axisAngle(Y, -90), elbow_r: axisAngle(Y, -40), hip_l: axisAngle(Y, -80), knee_l: axisAngle(Y, 30), ankle_l: axisAngle(Y, -20) } },
  headTurned: { bend: { neck: axisAngle(Z, 55), wrist_l: axisAngle(Z, 40) } },
  turnedLeft: { body: axisAngle(Z, 90), bend: { elbow_l: axisAngle(Y, -90) } },
  turnedRight: { body: axisAngle(Z, -90), bend: { knee_r: axisAngle(Y, 90) } },
  lyingLeft: { body: axisAngle(X, -90), root: [10, 20, 0.14] },
  lyingRight: { body: axisAngle(X, 90), root: [10, 20, 0.14] },
  supine: { body: wxyz(axisAngle(Z, 30), axisAngle(Y, -90)), root: [10, 20, 0.12] },
  flying: { body: wxyz(axisAngle(Z, 140), axisAngle([0.6, 0.8, 0], 130)), root: [10, 20, 1.6], bend: { hip_l: axisAngle(Y, -70), knee_r: axisAngle(Y, 100), shoulder_l: axisAngle(X, 110), shoulder_r: axisAngle(Y, -120) } },
};

const matricesOf = (asset, state) => stateMatrices(asset, state, [0, 0, 0], new Float64Array(asset.joints.length * 12));
const moved = (m, j, p) => [0, 1, 2].map(row => m[j * 12 + row * 4] * p[0] + m[j * 12 + row * 4 + 1] * p[1] + m[j * 12 + row * 4 + 2] * p[2] + m[j * 12 + row * 4 + 3]);
const jointId = (asset, name) => asset.joints.findIndex(joint => joint.name === `Bip01 ${name}`);
const DRAWN = { pelvis: null, waist: null, neck: "Neck", shoulder_l: "L UpperArm", elbow_l: "L Forearm", shoulder_r: "R UpperArm", elbow_r: "R Forearm",
  hip_l: "L Thigh", knee_l: "L Calf", ankle_l: "L Foot", hip_r: "R Thigh", knee_r: "R Calf", ankle_r: "R Foot", wrist_l: "L Hand", wrist_r: "R Hand" };
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test("every core joint is where the drawn skin's joint is, in every posture and on every person", { skip }, t => {
  assert(compiled ? people.length >= 11 : people.length === 9, `people ${people.length}`);
  let worst = 0, lift = [1, -1], stretch = [9, 0];
  const ends = { crown: 0 };
  for (const asset of people) {
    for (const [name, spec] of Object.entries(POSES)) {
      const rows = corePose(spec), state = bodyState(asset, rows), m = matricesOf(asset, state), s = bodyHeight(rows) / asset.size_m[2];
      for (const row of rows) {
        if (!DRAWN[row.name]) continue;
        const j = jointId(asset, DRAWN[row.name]), drawn = moved(m, j, asset.joints[j].bind);
        let wanted = row.position_m;
        if (row.name.startsWith("ankle")) {
          const up = s * asset.joints[j].bind[2] - CORE.ankle * bodyHeight(rows) / CORE.height;
          lift = [Math.min(lift[0], up), Math.max(lift[1], up)];
          wanted = plus(wanted, rotate(row.quaternion, [0, 0, up]));
        }
        worst = Math.max(worst, distance(drawn, wanted));
      }
      for (const [j, joint] of state.entries()) {
        assert(joint.p.concat(joint.q, joint.U).every(Number.isFinite), `${asset.key} ${name} ${asset.joints[j].name}`);
        if (/UpperArm|Forearm|Thigh|Calf/.test(asset.joints[j].name)) {
          // The stretch along the bone against the person's scale.
          const scale = [0, 4, 8].map(k => joint.U[k]).reduce((a, b) => a + b) / s - 2;
          stretch = [Math.min(stretch[0], scale), Math.max(stretch[1], scale)];
        }
      }
      // Beyond the last joint: the crown of the head.
      const k = bodyHeight(rows) / CORE.height, neck = rows[2], head = jointId(asset, "Head");
      const crown = moved(m, head, [asset.joints[head].bind[0], 0, asset.size_m[2]]);
      ends.crown = Math.max(ends.crown, distance(crown, plus(neck.position_m, rotate(neck.quaternion, [0, 0, CORE.head * k]))));
    }
  }
  t.diagnostic(`worst joint error ${(worst * 100).toFixed(4)} cm; ankle lift ${lift.map(v => (v * 100).toFixed(1))} cm; limb stretch ${stretch.map(v => v.toFixed(3))}; crown against the core's vertex ${(ends.crown * 100).toFixed(1)} cm`);
  assert(worst < 1e-6, `joint error ${worst} m`);
});

test("twist comes from the core's quaternions: a point in front of a bone stays in front of it", { skip }, t => {
  let worst = 0;
  for (const asset of people) {
    for (const spec of [POSES.standing, POSES.turnedLeft, POSES.turnedRight, POSES.lyingLeft, POSES.supine]) {
      const rows = corePose(spec), m = matricesOf(asset, bodyState(asset, rows));
      for (const [joint, row] of [["Pelvis", "pelvis"], ["Head", "neck"], ["L Thigh", "hip_l"], ["R Forearm", "elbow_r"], ["L Foot", "ankle_l"]]) {
        const j = jointId(asset, joint), bind = asset.joints[j].bind;
        const front = moved(m, j, plus(bind, [0.1, 0, 0])), at = moved(m, j, bind);
        const forward = rotate(rows.find(r => r.name === row).quaternion, [1, 0, 0]);
        const got = front.map((v, i) => v - at[i]);
        const cosine = got.reduce((sum, v, i) => sum + v * forward[i], 0) / Math.hypot(...got);
        worst = Math.max(worst, Math.acos(Math.min(1, cosine)) * 180 / Math.PI);
        assert(cosine > 0, `${asset.key} ${joint} is turned back to front: ${got} ${forward}`);
      }
    }
  }
  // Not zero where the mesh's own bind bone is bent (the forearm of the A-pose): the swing onto the core's bone carries that.
  t.diagnostic(`largest angle between a point in front of the bind bone and the core's forward: ${worst.toFixed(1)} degrees`);
});

test("between frames and through the hand-over no limb shortens", { skip }, t => {
  const lengths = rows => [["shoulder_l", "elbow_l"], ["elbow_l", "wrist_l"], ["hip_r", "knee_r"], ["knee_r", "ankle_r"], ["pelvis", "waist"], ["waist", "neck"]]
    .map(pair => distance(...pair.map(name => rows.find(joint => joint.name === name).position_m)));
  const spin = angle => ({ body: axisAngle(Y, angle), bend: { hip_r: axisAngle(Y, -angle / 2), elbow_l: axisAngle(Y, -angle / 2) } });
  const frame = (angle, time_ns) => ({ tick: 1, time_ns, agents: [{ id: "p", type: "pedestrian", position_m: [10, 20, 0], joints: corePose(spin(angle)) }] });
  const whole = lengths(corePose(spin(0)));
  for (const alpha of [0.25, 0.5, 0.75]) {
    const mid = interpolateObservation(frame(0, 0), frame(120, 1e8), alpha).agents[0].joints;
    lengths(mid).forEach((length, i) => assert(Math.abs(length - whole[i]) < 1e-9, `bone ${i} at ${alpha}: ${length} for ${whole[i]}`));
  }
  // The hand-over: each limb's drawn length stays between what it is in the seat and at the core's frame.
  const [before, after] = handOver("riders");
  const at = alpha => {
    const rider = interpolateObservation(before, after, alpha).agents.find(a => a.id === "moto-rider"), asset = bodyAsset(meshes, rider, []) ?? assert.fail();
    const state = figureState(asset, rider, meshes, new Map());
    if (asset.seatRig) return lengths(asset.joints.map(({ name },i) => ({ name,position_m:state[i].p })));
    return [["L Thigh", "L Calf"], ["L Calf", "L Foot"], ["L UpperArm", "L Forearm"], ["R Forearm", "R Hand"]].map(pair => distance(...pair.map(name => state[jointId(asset, name)].p)));
  };
  const a = at(1e-9), b = at(1 - 1e-9);
  for (const alpha of [0.25, 0.5, 0.75]) at(alpha).forEach((length, i) => assert(length > Math.min(a[i], b[i]) - 0.005 && length < Math.max(a[i], b[i]) + 0.005, `limb ${i} at ${alpha}: ${length} of ${a[i]}..${b[i]}`));
});

// Frame pairs of the core's runs in which a limb turned below the road both frames had it above (review, 2026-12-23), and the
// pairs where holding it up first bent the trunk or left a hand pointing into the road.
const between = readFileSync(new URL("../sources/core-bodies-between.fixture.jsonl", import.meta.url), "utf8").trim().split("\n").map(line => JSON.parse(line));
// None of them asks the pelvis to lift its hips: a supine body rolling about its long axis does (not a core run).
const rolling = degrees => corePose({ body: wxyz(axisAngle(X, degrees), axisAngle(Y, -90)), root: [10, 20, 0.12] }).map(row => [...row.position_m, ...row.quaternion]);
between.push({ name: "rolling over", road_m: 0, a: rolling(30), b: rolling(150) });
const BONES = [["waist", "pelvis"], ["neck", "waist"], ...["l", "r"].flatMap(c => [[`shoulder_${c}`, "waist"], [`elbow_${c}`, `shoulder_${c}`], [`wrist_${c}`, `elbow_${c}`], [`hip_${c}`, "pelvis"], [`knee_${c}`, `hip_${c}`], [`ankle_${c}`, `knee_${c}`]])];
// Spans that are one rigid body in the core (chest, pelvis) without being a bone of the tree.
BONES.push(["shoulder_l", "neck"], ["shoulder_r", "neck"], ["shoulder_l", "shoulder_r"], ["hip_l", "hip_r"]);
// The drawn fingers' end, 0.17 m from the wrist along the hand (measured below: 8.6 cm past the core's knuckle).
// What the rule holds a joint at: the lower of the two frames, or at rest on the road (the core's contact radius there) if lower.
const RADIUS = { pelvis: 0, waist: 0.11, neck: 0.06, shoulder: 0.05, elbow: 0.04, wrist: 0.03, hip: 0.08, knee: 0.06, ankle: 0.045 };
const tip = row => plus(row.position_m, rotate(row.quaternion, [0, 0, -0.17]));

test("between frames no joint goes under the road, and no limb changes length more than the two frames do", t => {
  for (const { name, road_m, a, b } of between) {
    const frame = (joints, time_ns) => ({ tick: 1, time_ns, agents: [{ id: "p", type: "pedestrian", position_m: [0, 0, 0], ground_z_m: road_m, joints: namedJoints(joints) }] });
    const z = rows => Object.fromEntries(namedJoints(rows).map(row => [row.name, row.position_m[2]]));
    const length = (joints, child, parent) => distance(...[child, parent].map(n => joints.find(row => row.name === n).position_m));
    const za = z(a), zb = z(b);
    let deepest = 0, stretch = 0, step = 0, previous = namedJoints(a);
    const ta = Object.fromEntries(namedJoints(a).map(row => [row.name, tip(row)[2]])), tb = Object.fromEntries(namedJoints(b).map(row => [row.name, tip(row)[2]]));
    for (let k = 1; k <= 200; k++) {
      const joints = interpolateObservation(frame(a, 0), frame(b, 1e8), k / 200).agents[0].joints;
      for (const [i, joint] of joints.entries()) {
        const floor = Math.min(za[joint.name], zb[joint.name], road_m + RADIUS[joint.name.replace(/_[lr]$/, "")]);
        deepest = Math.max(deepest, floor - joint.position_m[2]);
        if (joint.name.startsWith("wrist")) deepest = Math.max(deepest, Math.min(ta[joint.name], tb[joint.name], road_m + 0.035) - tip(joint)[2]);
        step = Math.max(step, distance(joint.position_m, previous[i].position_m));
      }
      for (const [child, parent] of BONES) {
        const [p, q] = [namedJoints(a), namedJoints(b)].map(rows => length(rows, child, parent)), now = length(joints, child, parent);
        stretch = Math.max(stretch, Math.min(p, q) - now, now - Math.max(p, q));
      }
      previous = joints;
    }
    t.diagnostic(`${name}: deepest under ${(deepest * 100).toFixed(1)} cm, length outside the frames' ${(stretch * 100).toFixed(2)} cm, largest move in 1/200 of the step ${(step * 100).toFixed(1)} cm`);
    assert(deepest < 1e-4, `${name}: a joint or fingertip ${(deepest * 100).toFixed(2)} cm under`);
    assert(stretch < 2e-4, `${name}: a span ${(stretch * 100).toFixed(2)} cm off`);
  }
});

test("where the drawn hands, feet and hips end against the core's", { skip }, t => {
  const range = () => [1e9, -1e9], widen = (r, v) => { r[0] = Math.min(r[0], v); r[1] = Math.max(r[1], v); };
  const ends = { fingers: range(), toe: range(), heel: range(), sole: range(), hips: range(), waist: range() };
  for (const asset of people) {
    const view = new DataView(asset.buffer, asset.start + asset.near.vertex_at), s = 1.7 / asset.size_m[2], k = 1.7 / CORE.height;
    const own = names => {
      const ids = names.map(name => jointId(asset, name)), out = [];
      for (let i = 0; i < asset.near.vertices; i++) {
        if ([0, 1, 2, 3].some(n => view.getUint8(i * 36 + 32 + n) > 127 && ids.includes(view.getUint8(i * 36 + 28 + n)))) out.push([0, 4, 8].map(o => view.getFloat32(i * 36 + o, true)));
      }
      return out;
    };
    const bind = name => asset.joints[jointId(asset, name)].bind;
    const along = bind("L Hand").map((v, i) => v - bind("L Forearm")[i]), length = Math.hypot(...along);
    const fingers = Math.max(...own(["L Hand"]).map(p => p.reduce((sum, v, i) => sum + (v - bind("L Hand")[i]) * along[i] / length, 0)));
    widen(ends.fingers, fingers * s - CORE.hand * k);
    const foot = own(["L Foot", "L Toe0"]);
    // The core's foot: heel 0.06 behind the ankle, sole the ankle's height below it (human_body.cpp).
    widen(ends.toe, (Math.max(...foot.map(p => p[0])) - bind("L Foot")[0]) * s - (CORE.foot - 0.06) * k);
    widen(ends.heel, (bind("L Foot")[0] - Math.min(...foot.map(p => p[0]))) * s - 0.06 * k);
    widen(ends.sole, Math.min(...foot.map(p => p[2])) * s);
    const rows = corePose(POSES.standing), state = bodyState(asset, rows), at = name => rows.find(j => j.name === name).position_m;
    widen(ends.hips, distance(state[jointId(asset, "L Thigh")].p.map((v, i) => (v + state[jointId(asset, "R Thigh")].p[i]) / 2), at("pelvis")));
    // The mesh has no joint at the waist: the bind point at the core's share of the trunk, carried by the spine joint below it.
    const hips = bind("L Thigh").map((v, i) => (v + bind("R Thigh")[i]) / 2), point = hips.map((v, i) => v + (bind("Neck")[i] - v) * CORE.lowerTrunk / CORE.trunk);
    widen(ends.waist, distance(moved(matricesOf(asset, state), jointId(asset, "Spine"), point), at("waist")));
  }
  t.diagnostic(`drawn minus core, cm (smallest..largest over ${people.length} people at 1.70 m): ${Object.entries(ends).map(([name, r]) => `${name} ${r.map(v => (v * 100).toFixed(1)).join("..")}`).join(", ")}`);
});

test("a thrown rider's hand stays closed: its fingers reach less far than the same person's walking", { skip: privateRiders }, () => {
  const reach = asset => {
    const view = new DataView(asset.buffer, asset.start + asset.near.vertex_at), hand = jointId(asset, "L Hand"), wrist = asset.joints[hand].bind;
    const along = wrist.map((v, i) => v - asset.joints[jointId(asset, "L Forearm")].bind[i]), length = Math.hypot(...along);
    let far = 0;
    for (let n = 0; n < asset.near.vertices; n++) {
      if (![0, 1, 2, 3].some(k => view.getUint8(n * 36 + 32 + k) > 127 && view.getUint8(n * 36 + 28 + k) === hand)) continue;
      far = Math.max(far, [0, 4, 8].reduce((sum, o, i) => sum + (view.getFloat32(n * 36 + o, true) - wrist[i]) * along[i] / length, 0));
    }
    return far;
  };
  const riders = assets.filter(asset => asset.kind === "rider");
  assert.equal(riders.length, 4);
  for (const rider of riders) {
    const walker = spec.find(other => other.kind === "pedestrian" && other.fbx === person(rider.key).fbx);
    assert.ok(reach(rider) < reach(assets.find(a => a.key === walker.key)), `${rider.key}: fingers straight`);
  }
});

test("q and -q draw the same body, and nothing stands up: a lying body's drawn joints stay near the road", { skip }, () => {
  const asset = people[0], rows = corePose(POSES.lyingLeft);
  const flipped = rows.map(row => ({ ...row, quaternion: row.quaternion.map(v => -v) }));
  const a = matricesOf(asset, bodyState(asset, rows)), b = matricesOf(asset, bodyState(asset, flipped));
  assert(a.every((v, i) => Math.abs(v - b[i]) < 1e-9));
  for (const [j, joint] of asset.joints.entries()) assert(moved(a, j, joint.bind)[2] < 0.6, joint.name);
});

const lines = readFileSync(new URL("../sources/core-bodies.fixture.jsonl", import.meta.url), "utf8").trim().split("\n")
  .map(line => JSON.parse(line)).filter(row => row.type === "frame");
const observe = raw => ({ ...raw.observation, agents: adaptCoreFrame(raw.observation, { riders: raw.observation.riders, ragdolls: raw.observation.ragdolls }) });
function handOver(kind) {
  const i = lines.findIndex(row => row.observation[kind]?.length);
  return [observe(lines[i - 1]), observe(lines[i])];
}

for (const machine of ["scooter_1", "scooter_2", "cvt_1", "cvt_2", "cvt_3", "cvt_4"]) test(`a thrown rider is the person who sat on ${machine} and starts from its seat, without a jump`, { skip: privateRiders }, async t => {
  assert.deepEqual(machines.slice().sort(), ["cvt_1", "cvt_2", "cvt_3", "cvt_4", "scooter_1", "scooter_2"]);
  const store = await stored(machine);
  const [before, after] = handOver("riders");
  const early = interpolateObservation(before, after, 1e-9), rider = early.agents.find(a => a.id === "moto-rider");
  assert(rider.handover, "the first frames of a thrown rider go over from the seat");
  const bike = rider.handover.prior, scooter = assets.find(a => a.key === machine), asset = bodyAsset(store, rider, early.agents, "TW");
  assert.equal(pickMesh(store.entries, bike, false, "TW").key, machine);
  assert.equal(person(asset.key).fbx, person(machine).rider.fbx, "the same person");
  assert.deepEqual(person(asset.key).rider.helmet, person(machine).rider.helmet, "the same helmet");
  const state = figureState(asset, rider, store, new Map(), "TW"), seated = matricesOf(asset, state);
  // The seated start against the rider baked onto the scooter mesh, vertex by vertex: nearest baked vertex of every skinned one.
  const along = bike.length_m / scooter.size_m[0];
  const vertices = (mesh) => {
    const view = new DataView(mesh.buffer, mesh.start + mesh.near.vertex_at, mesh.near.vertices * 36);
    return Array.from({ length: mesh.near.vertices }, (_, i) => ({ p: [0, 4, 8].map(k => view.getFloat32(i * 36 + k, true)),
      joints: [0, 1, 2, 3].map(k => view.getUint8(i * 36 + 28 + k)), weights: [0, 1, 2, 3].map(k => view.getUint8(i * 36 + 32 + k) / 255) }));
  };
  const c = attitude(bike.yaw_rad, bike.pitch_rad, bike.roll_rad);
  const baked = vertices(scooter).map(v => plus(bike.position_m, turnVector(c, [v.p[0] * along, v.p[1] * along, v.p[2] * along])));
  const cells = new Map(), key = p => p.map(v => Math.floor(v / 0.05)).join();
  for (const p of baked) { const k = key(p); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(p); }
  const off = vertices(asset).map(v => {
    const p = [0, 0, 0];
    v.weights.forEach((w, k) => { if (w) moved(seated, v.joints[k], v.p).forEach((value, axis) => { p[axis] += w * value; }); });
    let best = 0.2;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
      for (const q of cells.get(key(plus(p, [dx * 0.05, dy * 0.05, dz * 0.05]))) ?? []) best = Math.min(best, distance(p, q));
    }
    return best;
  }).sort((a, b) => a - b);
  t.diagnostic(`seated start to the baked rider: median ${(off[off.length >> 1] * 100).toFixed(1)} cm, 90 % ${(off[off.length * 0.9 | 0] * 100).toFixed(1)} cm, worst ${(off.at(-1) * 100).toFixed(1)} cm`);
  assert(off[off.length >> 1] < 0.02, "the skeleton starts where the baked rider sits");
  // The hands as well: the baked fingers close over the grip, and so do the thrown rider's.
  const hands = ["L Hand", "R Hand"].map(name => jointId(asset, name));
  const held = vertices(asset).filter(v => v.joints.some((j, k) => v.weights[k] > 0.5 && hands.includes(j))).map(v => {
    const p = [0, 0, 0];
    v.weights.forEach((w, k) => { if (w) moved(seated, v.joints[k], v.p).forEach((value, axis) => { p[axis] += w * value; }); });
    return Math.min(...baked.map(q => distance(p, q)));
  }).sort((a, b) => a - b);
  t.diagnostic(`hands against the baked ones: median ${(held[held.length >> 1] * 100).toFixed(1)} cm, 90 % ${(held[held.length * 0.9 | 0] * 100).toFixed(1)} cm, worst ${(held.at(-1) * 100).toFixed(1)} cm`);

  // At the core's frame the figure is the core's; between, it moves evenly. The jump left is what one step holds.
  const end = interpolateObservation(before, after, 1 - 1e-9).agents.find(a => a.id === "moto-rider");
  const late = figureState(asset, end, store, new Map(), "TW"), core = bodyState(asset, after.agents.find(a => a.id === "moto-rider").joints);
  assert(late.every((joint, j) => distance(joint.p, core[j].p) < 1e-6));
  const b1 = after.agents.find(a => a.id === "moto");
  const inBike = (p, b) => turnVector(attitude(b.yaw_rad, b.pitch_rad, b.roll_rad).map((v, i) => i < 3 ? -v : v), p.map((v, i) => v - b.position_m[i]));
  let posture = 0, travel = 0, where = "";
  for (const [j, joint] of core.entries()) {
    const d = distance(inBike(joint.p, b1), inBike(state[j].p, bike));
    if (d > posture) { posture = d; where = asset.joints[j].name; }
    travel = Math.max(travel, distance(joint.p, state[j].p));
  }
  const k = lines.findIndex(row => row.observation.riders?.length);
  const step = Math.max(...lines[k + 1].observation.riders[0].joints.map((row, i) => distance(row.slice(0, 3), lines[k].observation.riders[0].joints[i].slice(0, 3))));
  t.diagnostic(`the core's own rider joints move ${(step * 100).toFixed(1)} cm over the next step`);
  t.diagnostic(`hand-over over one step of ${((after.time_ns - before.time_ns) / 1e9).toFixed(2)} s: largest joint move ${(travel * 100).toFixed(1)} cm in the world, ${(posture * 100).toFixed(1)} cm against the motorcycle (${where})`);
});

test("the seated start is scaled as its machine is drawn (meshBox): uniformly to the simulated length, whatever the record's width", { skip: privateRiders }, async () => {
  const store = await stored("cvt_3"), [before, after] = handOver("riders");
  const early = interpolateObservation(before, after, 1e-12), found = early.agents.find(a => a.id === "moto-rider");
  const scooter = assets.find(a => a.key === "cvt_3");
  const prior = { ...found.handover.prior, width_m: scooter.size_m[1] * 1.3 }, rider = { ...found, handover: { alpha: 0, prior } };
  const asset = bodyAsset(store, rider, early.agents, "TW"), box = meshBox(scooter, prior);
  const wanted = clipState(asset, clipPose(asset, "seated:cvt_3", 0), { at: prior.position_m, q: attitude(prior.yaw_rad, prior.pitch_rad, prior.roll_rad),
    scale: [box.length_m, box.width_m, box.height_m].map((value, i) => value / scooter.size_m[i]) });
  const state = figureState(asset, rider, store, new Map(), "TW");
  for (const [j, joint] of state.entries()) {
    const a = [...joint.p, ...joint.q, ...joint.U], b = [...wanted[j].p, ...wanted[j].q, ...wanted[j].U];
    assert(a.every((value, i) => Math.abs(value - b[i]) < 1e-9), `${asset.joints[j].name}: ${a} for ${b}`);
  }
});

// The core's seated rider (native/core/human_body.cpp add_seated), in the motorcycle's frame.
function coreSeated(height) {
  const s = height / CORE.height, lean = 10 * Math.PI / 180;
  const at = (from, length) => plus(from, [Math.sin(lean) * length * s, 0, Math.cos(lean) * length * s]);
  const hips = [-0.25, 0, 0.76 + 0.11 * s], neck = at(at(hips, L.lowerTrunk), L.mid + L.upperTrunk);
  const points = { "L Thigh": [-0.25, L.hipHalf * s, hips[2]], "L Foot": [0.30, 0.13, 0.34 + (CORE.ankle - 0.02) * s],
    "L UpperArm": [neck[0] - Math.sin(lean) * L.drop * s, L.shoulderHalf * s, neck[2] - Math.cos(lean) * L.drop * s],
    "L Hand": [0.40 - L.hand * s * 0.7, 0.31, 1.07], Neck: neck };
  return points;
}

test("how far the baked riding pose is from the core's own seated posture", { skip: privateRiders }, t => {
  for (const key of machines) {
    const asset = assets.find(a => a.key === entries.find(e => e.kind === "rider" && e.seats.includes(key)).key);
    const state = clipState(asset, clipPose(asset, `seated:${key}`, 0), { at: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] });
    const off = Object.entries(coreSeated(1.7)).map(([name, p]) => `${name} ${(distance(state[jointId(asset, name)].p, p) * 100).toFixed(1)}`);
    t.diagnostic(`${asset.key} on ${key}: seated joints from the core's posture, cm: ${off.join(", ")}`);
  }
});

test("a struck walker goes over from the step he was in to the core's joints", { skip }, t => {
  const [before, after] = handOver("ragdolls");
  const at = alpha => interpolateObservation(before, after, alpha).agents.find(a => a.id === "person");
  const start = at(1e-9);
  assert(start.joints && start.handover);
  const asset = bodyAsset(meshes, start, []), walked = new Map();
  const a = figureState(asset, start, meshes, walked), b = figureState(asset, at(1 - 1e-9), meshes, walked);
  const move = Math.max(...a.map((joint, j) => distance(joint.p, b[j].p)));
  const prior = start.handover.prior, core = after.agents.find(a => a.id === "person").joints;
  // The same against the core's own joints a row later, for scale: what one step holds.
  const i = lines.findIndex(row => row.observation.ragdolls?.length);
  const step = Math.max(...lines[i + 1].observation.ragdolls[0].joints.map((row, k) => distance(row.slice(0, 3), core[k].position_m)));
  t.diagnostic(`walker hand-over from a ${(prior.speed ?? 0).toFixed(1)} m/s walker: largest joint move over the step ${(move * 100).toFixed(1)} cm; the core's own joints move ${(step * 100).toFixed(1)} cm over the next step`);
  assert(a.every(joint => joint.p[2] > -0.05), "no joint under the road at the walking end");
});

test("between frames the fallen motorcycle turns as one quaternion, through the vertical without a flip", () => {
  const bike = attitudeAngles => ({ id: "moto", type: "motorcycle", bike_body: true, position_m: [0, 0, 0], length_m: 1.8, width_m: 0.7, ...attitudeAngles });
  const frame = (angles, time_ns) => ({ tick: 1, time_ns, agents: [bike(angles)] });
  const a = { yaw_rad: 0.2, pitch_rad: 1.4, roll_rad: 0.3 }, b = { yaw_rad: 0.2 + Math.PI, pitch_rad: 1.4, roll_rad: 0.3 + Math.PI };  // the same side of the vertical
  let previous = attitude(a.yaw_rad, a.pitch_rad, a.roll_rad);
  for (const alpha of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const mid = interpolateObservation(frame(a, 0), frame(b, 1e8), alpha).agents[0];
    const q = attitude(mid.yaw_rad, mid.pitch_rad, mid.roll_rad);
    const turned = 2 * Math.acos(Math.min(1, Math.abs(q.reduce((sum, v, i) => sum + v * previous[i], 0))));
    assert(turned < 0.2, `alpha ${alpha}: turned ${turned} rad`);
    previous = q;
  }
});

test("a live session attaches the same bodies as a replay", () => {
  const raw = lines.find(row => row.observation.riders?.length).observation;
  const source = new LiveSource();
  source.accept({ protocol_version: 1, session_id: "s", revision: 1, status: "paused", frame: { observation: raw, events: [] } });
  const replayed = adaptCoreFrame(raw, { riders: raw.riders, ragdolls: raw.ragdolls });
  const rider = source.frames[0].observation.agents.find(agent => agent.id === "moto-rider");
  assert.deepEqual(rider.joints, replayed.find(agent => agent.id === "moto-rider").joints);
  assert.equal(source.frames[0].observation.agents.find(agent => agent.id === "moto").bike_body, true);
});

test("without a skinned mesh the body is drawn as limbs between the core's joints, lying when it lies", () => {
  const limbs = jointSegments(corePose(POSES.lyingLeft));
  assert(limbs.length >= 16);
  assert(limbs.every(limb => limb.from_m[2] < 0.6 && limb.to_m[2] < 0.6), "no upright figure");
});
