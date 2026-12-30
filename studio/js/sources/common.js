// Helpers shared by every data source: agent normalization, interpolation and event labels.
import { swing } from "../render/body-pose.js";
import { angleLerp } from "../render/math.js";
import { poseAlong, polylineLength } from "../render/geometry.js";
import { longitudinalCrushBounds } from "../crush.js";

export function speedOf(agent) {
  if (Number.isFinite(agent.speed_mps)) return Math.abs(agent.speed_mps);
  const v = agent.velocity_mps;
  return Array.isArray(v) ? Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0) : 0;
}

function indicatorOf(agent) {
  if (agent.indicator !== undefined) return agent.indicator;
  const target = agent.maneuver?.target_offset_m;
  if (Number.isFinite(target) && agent.maneuver.type !== "return") {
    const current = agent.lateral_offset_m ?? 0;
    if (Math.abs(target - current) > 0.2) return target > current ? "left" : "right";
  }
  const change = agent.lane_change;
  if (change?.direction) return change.direction;
  return null;
}

// Nose-up pitch from the climb between two frames, for replays that move bodies along sloped paths without pitch_rad.
function climbPitch(prior, after) {
  if (!prior || !after || Number.isFinite(after.pitch_rad) || Number.isFinite(prior.pitch_rad)) return null;
  const yaw = after.yaw_rad ?? 0;
  const run = (after.position_m[0] - prior.position_m[0]) * Math.cos(yaw) + (after.position_m[1] - prior.position_m[1]) * Math.sin(yaw);
  const rise = after.position_m[2] - prior.position_m[2];
  if (Math.abs(run) < 0.05 || Math.abs(rise) > Math.abs(run)) return null;
  // Moving against the heading (reversing, or a feed whose yaw lags): climbing backwards means nose down.
  return Math.atan2(rise * Math.sign(run), Math.abs(run));
}

// Loose physics bodies (detached wheels, debris): kept apart from agents so ids, trails and counts never mix.
function normalizeObject(object) {
  if (!object || object.valid === false || !Array.isArray(object.position_m)) return null;
  return { ...object, position_m: [object.position_m[0], object.position_m[1], object.position_m[2] ?? 0], yaw_rad: object.yaw_rad ?? 0,
    length_m: object.length_m ?? 0.6, width_m: object.width_m ?? 0.6, height_m: object.height_m ?? 0.4, speed: speedOf(object) };
}

function guardrailTransform(prior, after, alpha) {
  const angle = angleLerp(prior.yaw_rad, after.yaw_rad, alpha) - prior.yaw_rad;
  const [x0, y0, z0] = prior.position_m;
  const [x, y, z] = prior.position_m.map((value, axis) => value + (after.position_m[axis] - value) * alpha);
  const c = Math.cos(angle), s = Math.sin(angle);
  return ([px, py, pz]) => [x + c * (px - x0) - s * (py - y0), y + s * (px - x0) + c * (py - y0), z + (pz - z0)];
}

function quaternionProduct([w, x, y, z], [a, b, c, d]) {
  return [w * a - x * b - y * c - z * d, w * b + x * a + y * d - z * c,
    w * c - x * d + y * a + z * b, w * d + x * c - y * b + z * a];
}

function blendRigidMotion(prior, after, alpha, seconds) {
  const valid = (v, count) => Array.isArray(v) && v.length === count && v.every(Number.isFinite);
  const qa = prior?.orientation_wxyz, qb = after?.orientation_wxyz;
  if (!valid(qa, 4) || !valid(qb, 4) || !valid(prior.center_m, 3) || !valid(after.center_m, 3)) return after;
  const [cosine, ...vector] = quaternionProduct(qb, [qa[0], -qa[1], -qa[2], -qa[3]]);
  const sine = Math.hypot(...vector);
  const rateA = prior.angular_velocity_rad_s, rateB = after.angular_velocity_rad_s;
  const velocity = valid(rateA, 3) && valid(rateB, 3) ? rateA.map((value, i) => (value + rateB[i]) / 2) : [0, 0, 0];
  const speed = Math.hypot(...velocity);
  const axis = sine > 1e-8 ? vector.map(value => value / sine) : speed > 1e-8 ? velocity.map(value => value / speed) : [0, 1, 0];
  const angle = 2 * Math.atan2(sine, cosine);
  const turn = 2 * Math.PI;
  const estimated = seconds * axis.reduce((total, value, i) => total + value * velocity[i], 0);
  const halfAngle = 0.5 * alpha * (angle + turn * Math.round((estimated - angle) / turn));
  return {
    ...after,
    center_m: prior.center_m.map((value, i) => value + (after.center_m[i] - value) * alpha),
    orientation_wxyz: quaternionProduct([Math.cos(halfAngle), ...axis.map(value => value * Math.sin(halfAngle))], qa),
  };
}

function blendObjects(previous, next, alpha, seconds = 0, timeNs) {
  const before = new Map((previous ?? []).map(item => [item.id, item]));
  const railTransforms = new Map();
  const out = [];
  for (const raw of next ?? []) {
    const after = normalizeObject(raw);
    if (!after) continue;
    const prior = normalizeObject(before.get(after.id));
    if (!prior) { out.push(after); continue; }
    const deflection = prior.guardrail_deflection_m;
    const nextDeflection = after.guardrail_deflection_m;
    const plasticOffset = prior.guardrail_plastic_offset_m;
    const nextPlasticOffset = after.guardrail_plastic_offset_m;
    const oldProfile = prior.guardrail_profile, newProfile = after.guardrail_profile;
    const advancingProfile = oldProfile && newProfile &&
      oldProfile.stations_m.length === newProfile.stations_m.length &&
      oldProfile.joined.every((value, index) => value === newProfile.joined[index]);
    let transform;
    const span = after.guardrail_span_id;
    const oldUp = oldProfile?.panel_up_xyz, newUp = newProfile?.panel_up_xyz;
    const up = oldUp?.length === 3 && newUp?.length === 3 ? oldUp.map((v, k) => v + (newUp[k] - v) * alpha) : null;
    const upLength = up ? Math.hypot(...up) : 0;
    const oldEnds = oldProfile?.end_panel_up_xyz, newEnds = newProfile?.end_panel_up_xyz;
    const oldDirections = oldProfile?.station_panel_up_xyz, newDirections = newProfile?.station_panel_up_xyz;
    if (advancingProfile && !oldProfile.flexible_span && !newProfile.flexible_span && !oldUp && !newUp &&
        prior.guardrail_released && after.guardrail_released && prior.guardrail_span_id === span) {
      // Use a common pivot for every section to retain both the bend and coincident seams during yaw.
      const rootId = span || after.id;
      if (!railTransforms.has(rootId)) {
        const oldRoot = rootId === after.id ? prior : normalizeObject(before.get(rootId));
        const newRoot = rootId === after.id ? after : normalizeObject(next.find(item => item.id === rootId));
        if (oldRoot?.guardrail_released && newRoot?.guardrail_released &&
            oldRoot.guardrail_span_id === span && newRoot.guardrail_span_id === span) {
          railTransforms.set(rootId, guardrailTransform(oldRoot, newRoot, alpha));
        }
      }
      transform = railTransforms.get(rootId);
    }
    const polePose = body => ({ center_m: body.position_m, orientation_wxyz: body.pole_orientation_wxyz,
      angular_velocity_rad_s: body.pole_fall?.angular_velocity_rad_s });
    const oldPost = prior.guardrail_post, newPost = after.guardrail_post;
    const oldBase = oldPost?.collision_geometry?.base_m, newBase = newPost?.collision_geometry?.base_m;
    const oldLean = oldPost?.collision_geometry?.lean_xy_per_m, newLean = newPost?.collision_geometry?.lean_xy_per_m;
    const movingPost = Number.isFinite(oldPost?.weak_axis_deflection_m) && Number.isFinite(newPost?.weak_axis_deflection_m) &&
      oldBase?.length === 3 && newBase?.length === 3 && oldPost.failed === newPost.failed && oldPost.stump_failed === newPost.stump_failed;
    const clamps = after.pole_slipbase_clamps, oldClamps = prior.pole_slipbase_clamps;
    const { friction_work_j: nextClampWork, hold_down_impulse_ns: nextClampImpulse, ...clampShape } = clamps ?? {};
    const oldFall = prior.pole_fall, newFall = after.pole_fall;
    const oldBend = oldFall?.bend, bend = newFall?.bend;
    const oldGround = oldFall?.ground_compression, ground = newFall?.ground_compression;
    const bendPoint = (a, b) => a.map((value, axis) => value + (b[axis] - value) * alpha);
    out.push({ ...(alpha < 0.5 ? prior : after),
      ...(oldClamps && Array.isArray(clamps?.bolts) && {
        pole_slipbase_clamps: {
          ...clampShape,
          bolts: clamps.bolts.map(bolt => {
            const { exit_s, exit_time_ns, ...seat } = bolt;
            return Number.isFinite(exit_time_ns) && timeNs < exit_time_ns ? seat : bolt;
          }),
          ...blendOptional({ friction_work_j: 0, hold_down_impulse_ns: 0, ...oldClamps },
            { friction_work_j: nextClampWork, hold_down_impulse_ns: nextClampImpulse },
            ["friction_work_j", "hold_down_impulse_ns"], alpha),
        },
      }),
      ...(movingPost && { guardrail_post: {
        ...(alpha < 0.5 ? oldPost : newPost),
        ...blendOptional(oldPost, newPost, ["weak_axis_deflection_m", "strong_axis_deflection_m"], alpha),
        collision_geometry: { ...newPost.collision_geometry,
          ...(oldLean?.length === 2 && newLean?.length === 2 && {
            lean_xy_per_m: oldLean.map((value, axis) => value + (newLean[axis] - value) * alpha),
          }),
          base_m: oldBase.map((value, axis) => value + (newBase[axis] - value) * alpha) },
      } }),
      ...(after.wheel_motion && { wheel_motion: blendRigidMotion(prior.wheel_motion, after.wheel_motion, alpha, seconds) }),
      ...(prior.pole_orientation_wxyz && after.pole_orientation_wxyz && {
        pole_orientation_wxyz: blendRigidMotion(polePose(prior), polePose(after), alpha, seconds).orientation_wxyz,
      }),
      ...((oldBend && bend || oldGround && ground) && { pole_fall: { ...(alpha < 0.5 ? oldFall : newFall),
        ...(oldBend && bend && {
          tip_position_m: bendPoint(oldFall.tip_position_m, newFall.tip_position_m),
          bend: { ...bend, ...blendOptional(oldBend, bend, ["angle_rad", "permanent_angle_rad", "plastic_work_j"], alpha),
            position_m: bendPoint(oldBend.position_m, bend.position_m) },
        }),
        ...(oldGround && ground && {
          ground_compression: blendOptional(oldGround, ground, ["compression_m", "peak_compression_m", "damping_work_j"], alpha),
        }),
      } }),
      ...(Number.isFinite(deflection) && Number.isFinite(nextDeflection) &&
        { guardrail_deflection_m: deflection + (nextDeflection - deflection) * alpha }),
      ...(Number.isFinite(plasticOffset) && Number.isFinite(nextPlasticOffset) &&
        { guardrail_plastic_offset_m: plasticOffset + (nextPlasticOffset - plasticOffset) * alpha }),
      ...(advancingProfile && { guardrail_profile: {
        ...newProfile,
        ...(upLength > 1e-8 && { panel_up_xyz: up.map(value => value / upLength) }),
        ...(oldEnds && newEnds && { end_panel_up_xyz: newEnds.map((end, i) =>
          end && oldEnds[i] ? end.map((value, axis) => oldEnds[i][axis] + (value - oldEnds[i][axis]) * alpha) : end) }),
        ...(oldDirections && newDirections && { station_panel_up_xyz: newDirections.map((direction, i) =>
          direction.map((value, axis) => oldDirections[i][axis] + (value - oldDirections[i][axis]) * alpha)) }),
        ...(oldProfile.next_joint && newProfile.next_joint && { next_joint: { ...newProfile.next_joint,
          ...blendOptional(oldProfile.next_joint, newProfile.next_joint,
            ["rotation_rad", "permanent_rotation_rad", "elastic_moment_nm", "plastic_work_j"], alpha),
        } }),
        joined: oldProfile.joined,
        stations_m: oldProfile.stations_m.map((station, i) => station.map((edge, j) =>
          transform ? transform(edge) : edge.map((value, k) => value + (newProfile.stations_m[i][j][k] - value) * alpha))),
      } }),
      position_m: transform ? transform(prior.position_m) :
        prior.position_m.map((value, axis) => value + (after.position_m[axis] - value) * alpha),
      yaw_rad: angleLerp(prior.yaw_rad, after.yaw_rad, alpha),
      pitch_rad: (prior.pitch_rad ?? 0) + ((after.pitch_rad ?? 0) - (prior.pitch_rad ?? 0)) * alpha,
      roll_rad: (prior.roll_rad ?? 0) + ((after.roll_rad ?? 0) - (prior.roll_rad ?? 0)) * alpha });
  }
  return out;
}

export function normalizeAgent(agent) {
  if (!agent || agent.valid === false || !Array.isArray(agent.position_m)) return null;
  return {
    ...agent,
    position_m: [agent.position_m[0], agent.position_m[1], agent.position_m[2] ?? 0],
    yaw_rad: agent.yaw_rad ?? 0,
    length_m: agent.length_m ?? (agent.type === "pedestrian" ? 0.5 : 4.5),
    width_m: agent.width_m ?? (agent.type === "pedestrian" ? 0.5 : 1.8),
    speed: speedOf(agent),
    indicator: indicatorOf(agent),
  };
}

export function observedRefugeState(id, observation) {
  const row = observation?.refuge_occupancy?.find(item => item.refuge_id === id);
  if (!row) return null;
  const heading = row.approaching_agent_ids ?? [];
  const ids = row.reserved_agent_ids ?? [];
  const approaching = new Set(heading);
  return { id, capacity: row.capacity, count: row.reserved,
    on: ids.filter(agent => !approaching.has(agent)), heading, waiting: row.waiting_agent_ids ?? [], ids };
}

// Named body joints (core-frame-adapter.js). Orientations take the shorter way round (normalised lerp). Only the pelvis' position
// is lerped: every other joint keeps its offset in its parent segment's frame, so that limbs turning fast do not shorten between
// frames. Parents come first, the trunk before the limbs (native/core/human_body.cpp: which segment each joint hangs from).
const TRUNK = [["pelvis"], ["waist", "pelvis"], ["neck", "waist"], ["shoulder_l", "waist"], ["shoulder_r", "waist"], ["hip_l", "pelvis"], ["hip_r", "pelvis"]];
const LIMBS = ["l", "r"].flatMap(side => [[`elbow_${side}`, `shoulder_${side}`], [`wrist_${side}`, `elbow_${side}`], [`knee_${side}`, `hip_${side}`], [`ankle_${side}`, `knee_${side}`]]);
// Composed this way a limb can swing through a road that both frames have it above. What would go under is held at the lower of the
// two frames, or at rest on the road if that is lower still, by turning it up about its joint: lengths stay. The radius is the
// core's contact sphere there, for its 1.77 m person (human_body.cpp build()); `hand` reaches the drawn fingers' end.
const JOINT_RADIUS = { waist: 0.11, neck: 0.06, shoulder: 0.05, elbow: 0.04, wrist: 0.03, hip: 0.08, knee: 0.06, ankle: 0.045, hand: 0.035 };
const HAND_M = 0.17;  // wrist to the drawn fingertips: the core's 0.086 and 0.085 more of mesh (body-pose.test.mjs)
const turned = ([w, x, y, z], [a, b, c]) => {
  const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
};
// The turn (w x y z) about `root` that lifts `end` to `floor`, in the vertical plane it is in (`toward` when it hangs straight
// down and has none); null when it is high enough.
function lift(root, end, floor, toward) {
  if (end[2] >= floor - 1e-6) return null;
  const v = end.map((value, axis) => value - root[axis]), length = Math.hypot(...v);
  const [dx, dy] = Math.hypot(v[0], v[1]) > 1e-9 ? v : toward, flat = Math.hypot(dx, dy) || 1;
  const rise = Math.max(-length, Math.min(length, floor - root[2])), wanted = Math.sqrt(length * length - rise * rise);
  const [x, y, z, w] = swing(v, [dx / flat * wanted, dy / flat * wanted, rise]);
  return [w, x, y, z];
}

// `road` is the ground under the body (null: an older recording that does not say).
function blendJoints(a, b, alpha, road = null) {
  const before = new Map(a.map(joint => [joint.name, joint])), after = new Map(b.map(joint => [joint.name, joint])), out = new Map();
  const rest = name => road === null ? Infinity : road + JOINT_RADIUS[name];
  const floorOf = name => Math.min((before.get(name) ?? after.get(name)).position_m[2], after.get(name).position_m[2], rest(name.replace(/_[lr]$/, "")));
  const compose = ([name, parent]) => {
    const now = after.get(name), prior = before.get(name) ?? now;
    const sign = prior.quaternion.reduce((sum, value, k) => sum + value * now.quaternion[k], 0) < 0 ? -1 : 1;
    const q = prior.quaternion.map((value, k) => value + (sign * now.quaternion[k] - value) * alpha), norm = Math.hypot(...q) || 1;
    const offset = (joint, from) => turned([from.quaternion[0], ...from.quaternion.slice(1).map(v => -v)], joint.position_m.map((value, axis) => value - from.position_m[axis]));
    let position_m;
    if (parent) {
      const x = offset(prior, before.get(parent) ?? after.get(parent)), y = offset(now, after.get(parent)), root = out.get(parent);
      position_m = turned(root.quaternion, x.map((value, axis) => value + (y[axis] - value) * alpha)).map((value, axis) => root.position_m[axis] + value);
    } else position_m = prior.position_m.map((value, axis) => value + (now.position_m[axis] - value) * alpha);
    out.set(name, { name, quaternion: q.map(value => value / norm), position_m });
  };
  // The joints of one rigid segment (chest, pelvis) turn about `name` together, so that the spans between them stay.
  const holdSegment = (name, ends) => {
    const root = out.get(name);
    for (let pass = 0; pass < 32; pass++) {
      const under = ends.map(end => [floorOf(end) - out.get(end).position_m[2], end]).sort((p, q) => q[0] - p[0])[0];
      const turn = lift(root.position_m, out.get(under[1]).position_m, floorOf(under[1]), turned(root.quaternion, [1, 0, 0]));
      if (!turn) return;
      for (const end of ends) {
        const joint = out.get(end);
        joint.position_m = turned(turn, joint.position_m.map((value, axis) => value - root.position_m[axis])).map((value, axis) => value + root.position_m[axis]);
      }
      root.quaternion = quaternionProduct(turn, root.quaternion);
    }
  };
  TRUNK.slice(0, 2).forEach(compose);
  holdSegment("pelvis", ["waist"]);
  TRUNK.slice(2).forEach(compose);
  holdSegment("waist", ["neck", "shoulder_l", "shoulder_r"]);
  holdSegment("pelvis", ["hip_l", "hip_r"]);
  for (const [name, parent] of LIMBS) {
    compose([name, parent]);
    const root = out.get(parent), joint = out.get(name), turn = lift(root.position_m, joint.position_m, floorOf(name), turned(root.quaternion, [1, 0, 0]));
    if (turn) joint.position_m = turned(turn, joint.position_m.map((value, axis) => value - root.position_m[axis])).map((value, axis) => value + root.position_m[axis]);
    if (!name.startsWith("wrist")) continue;
    // The hand has no joint beyond the wrist: its own turn keeps the fingers' end up.
    const tip = row => turned(row.quaternion, [0, 0, -HAND_M]).map((value, axis) => value + row.position_m[axis]);
    const floor = Math.min(tip(before.get(name) ?? after.get(name))[2], tip(after.get(name))[2], rest("hand"));
    const hand = lift(joint.position_m, tip(joint), floor, turned(root.quaternion, [1, 0, 0]));
    if (hand) joint.quaternion = quaternionProduct(hand, joint.quaternion);
  }
  return b.map(joint => out.get(joint.name));
}

// yaw, pitch (nose up positive), roll of the renderer's Rz(yaw) Ry(-pitch) Rx(roll), blended the shorter way round.
function blendAttitude(a, b, alpha) {
  const quat = ({ yaw_rad: yaw = 0, pitch_rad: pitch = 0, roll_rad: roll = 0 }) => {
    const [cy, sy, cp, sp, cr, sr] = [yaw / 2, -pitch / 2, roll / 2].flatMap(half => [Math.cos(half), Math.sin(half)]);
    return [cy * cp * cr + sy * sp * sr, cy * cp * sr - sy * sp * cr, cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr];  // w x y z
  };
  const p = quat(a), n = quat(b), sign = p.reduce((sum, value, k) => sum + value * n[k], 0) < 0 ? -1 : 1;
  const q = p.map((value, k) => value + (sign * n[k] - value) * alpha), length = Math.hypot(...q) || 1;
  const [w, x, y, z] = q.map(value => value / length);
  return { yaw_rad: Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z)), pitch_rad: Math.asin(Math.max(-1, Math.min(1, 2 * (x * z - w * y)))),
    roll_rad: Math.atan2(2 * (y * z + w * x), 1 - 2 * (x * x + y * y)) };
}

// A tumbling body crosses +-pi: go the short way only then, so every other pair blends as before.
function lerpRoll(a, b, alpha) {
  return a + (Math.abs(b - a) > Math.PI ? b - a - 2 * Math.PI * Math.sign(b - a) : b - a) * alpha;
}

function blendOptional(a, b, fields, alpha) {
  return Object.fromEntries(fields.filter(field =>
    Number.isFinite(a[field]) && Number.isFinite(b[field])).map(field => [field, a[field] + (b[field] - a[field]) * alpha]));
}

function interpolateTreadPatch(a, b, alpha) {
  const valid = p => p?.normal?.length === 3 && Array.isArray(p.normal) && p.normal.every(Number.isFinite) &&
    Number.isFinite(p.plane_m) && Number.isFinite(p.compression_m) && p.compression_m > 0;
  a = valid(a) ? a : null;
  b = valid(b) ? b : null;
  const compatible = a && b && a.normal.reduce((dot, value, axis) => dot + value * b.normal[axis], 0) > 0.5;
  if (compatible) {
    const direction = a.normal.map((value, axis) => value + (b.normal[axis] - value) * alpha);
    const length = Math.hypot(...direction);
    return { normal: direction.map(value => value / length),
      ...blendOptional(a, b, ["plane_m", "compression_m"], alpha) };
  }
  const patch = a && b ? (alpha < 0.5 ? a : b) : a ?? b;
  if (!patch) return null;
  const weight = a && b ? Math.abs(1 - 2 * alpha) : a ? 1 - alpha : alpha;
  return weight > 0 ? { ...patch, plane_m: patch.plane_m - (1 - weight) * patch.compression_m,
    compression_m: weight * patch.compression_m } : null;
}

function interpolateSuspensionGeometry(prior, after, alpha, timeNs) {
  const selected = alpha < 0.5 ? prior : after;
  if (!selected || prior?.wheels?.length !== 4 || after?.wheels?.length !== 4 ||
      prior.wheel_diameter_m !== after.wheel_diameter_m || prior.wheel_width_m !== after.wheel_width_m ||
      prior.wheel_rim_radius_m !== after.wheel_rim_radius_m) return selected;
  return {
    ...selected,
    wheels: selected.wheels.map((wheel, corner) => {
      const a = prior.wheels[corner], b = after.wheels[corner];
      if (!a?.offset_m || !b?.offset_m) return wheel;
      const patch = interpolateTreadPatch(a.beam_tread_patch, b.beam_tread_patch, alpha);
      const roadSupport = Number.isFinite(b.road_support?.last_transition_time_ns) &&
        timeNs < b.road_support.last_transition_time_ns ? a.road_support : b.road_support ?? a.road_support;
      return {
        ...blendOptional(a, b, ["vertical_rate_mps", "tyre_compression_m", "suspension_travel_m", "spin_angle_rad", "spin_rate_rad_s"], alpha),
        ...(patch ? { beam_tread_patch: patch } : {}),
        ...(roadSupport && { road_support: roadSupport }),
        offset_m: a.offset_m.map((value, axis) => value + (b.offset_m[axis] - value) * alpha),
        yaw_offset_rad: angleLerp(a.yaw_offset_rad, b.yaw_offset_rad, alpha),
      };
    }),
  };
}

function interpolateArticulation(before, after, alpha) {
  if (!before || !after) return after ?? before;
  const blendPoint = (a, b) => a.map((value, axis) => value + (b[axis] - value) * alpha);
  const interpolate = (a, b) => ({
    ...b,
    position_m: blendPoint(a.position_m, b.position_m),
    ...(a.velocity_mps?.length === 3 && b.velocity_mps?.length === 3 && {
      velocity_mps: blendPoint(a.velocity_mps, b.velocity_mps),
    }),
    yaw_rad: angleLerp(a.yaw_rad, b.yaw_rad, alpha),
    ...blendOptional(a, b, ["suspension_heave_m", "suspension_heave_rate_mps", "pitch_rad", "pitch_rate_rad_s", "road_bank_rad"], alpha),
    ...(a.pitch_pivot_m?.length === 3 && b.pitch_pivot_m?.length === 3 && {
      pitch_pivot_m: blendPoint(a.pitch_pivot_m, b.pitch_pivot_m),
    }),
    ...(Number.isFinite(a.roll_rad) && Number.isFinite(b.roll_rad) && { roll_rad: angleLerp(a.roll_rad, b.roll_rad, alpha) }),
    ...(Number.isFinite(a.roll_rate_rad_s) && Number.isFinite(b.roll_rate_rad_s) && {
      roll_rate_rad_s: a.roll_rate_rad_s + (b.roll_rate_rad_s - a.roll_rate_rad_s) * alpha,
    }),
    ...(Number.isFinite(a.axle_roll_rad) && Number.isFinite(b.axle_roll_rad) && { axle_roll_rad: angleLerp(a.axle_roll_rad, b.axle_roll_rad, alpha) }),
    ...(a.roll_phase && b.roll_phase && {
      roll_phase: alpha < 0.5 ? a.roll_phase : b.roll_phase,
      roll_over_center: alpha < 0.5 ? a.roll_over_center : b.roll_over_center,
    }),
    ...(a.roll_axis_offset_m?.length === 2 && b.roll_axis_offset_m?.length === 2 && {
      roll_axis_offset_m: blendPoint(a.roll_axis_offset_m, b.roll_axis_offset_m),
    }),
    ...(a.axle_roll_offset_m?.length === 2 && b.axle_roll_offset_m?.length === 2 && {
      axle_roll_offset_m: blendPoint(a.axle_roll_offset_m, b.axle_roll_offset_m),
    }),
    ...(a.axle_wheel_loads_n?.length === 2 && b.axle_wheel_loads_n?.length === 2 && {
      axle_wheel_loads_n: a.axle_wheel_loads_n.map((value, i) => value + (b.axle_wheel_loads_n[i] - value) * alpha),
    }),
    ...(a.drive_axles?.length === 2 && b.drive_axles?.length === 2 && {
      drive_axles: b.drive_axles.map((next, i) => ({
        ...next, ...blendOptional(a.drive_axles[i], next, ["offset_m", "load_n", "slip_rad"], alpha),
      })),
    }),
    ...(a.tandem_axles?.length === 2 && b.tandem_axles?.length === 2 && {
      tandem_axles: b.tandem_axles.map((next, i) => {
        const previous = a.tandem_axles[i];
        return { ...next, ...blendOptional(previous, next, ["offset_m", "road_height_m", "suspension_offset_m",
          "axle_elevation_m", "axle_vertical_speed_mps", "suspension_force_n", "axle_roll_rate_rad_s"], alpha),
          ...(Number.isFinite(previous.axle_roll_rad) && Number.isFinite(next.axle_roll_rad) && {
            axle_roll_rad: angleLerp(previous.axle_roll_rad, next.axle_roll_rad, alpha),
          }),
          ...((previous.tyre_edge_contacts || next.tyre_edge_contacts) && {
            tyre_edge_contacts: (alpha < 0.5 ? previous : next).tyre_edge_contacts,
          }),
          ...(previous.tread_offsets_m?.length === 2 && next.tread_offsets_m?.length === 2 && {
            tread_offsets_m: blendPoint(previous.tread_offsets_m, next.tread_offsets_m),
          }),
          ...(previous.wheel_loads_n?.length === 2 && next.wheel_loads_n?.length === 2 && {
            wheel_loads_n: blendPoint(previous.wheel_loads_n, next.wheel_loads_n),
          }) };
      }),
    }),
  });
  const tractor = interpolate(before.tractor, after.tractor);
  const trailer = interpolate(before.trailer, after.trailer);
  const sample = alpha < 0.5 ? before : after;
  const stop = sample.hitch_stop;
  const hitch = before.hitch && after.hitch ? {
    ...blendOptional(before.hitch, after.hitch, ["vertical_force_n", "roll_moment_nm"], alpha),
    ...(sample.hitch?.roll_coupling && {
      roll_coupling: sample.hitch.roll_coupling,
      roll_moment_nm: sample.hitch.roll_moment_nm,
    }),
    tractor_point_m: blendPoint(before.hitch.tractor_point_m, after.hitch.tractor_point_m),
    trailer_point_m: blendPoint(before.hitch.trailer_point_m, after.hitch.trailer_point_m),
    tractor_velocity_mps: blendPoint(before.hitch.tractor_velocity_mps, after.hitch.tractor_velocity_mps),
    trailer_velocity_mps: blendPoint(before.hitch.trailer_velocity_mps, after.hitch.trailer_velocity_mps),
  } : after.hitch ?? before.hitch;
  const difference = trailer.yaw_rad - tractor.yaw_rad;
  const angle = Math.atan2(Math.sin(difference), Math.cos(difference));
  const cushion = stop?.cushion;
  const compression = cushion ? Math.max(0, Math.abs(angle) - cushion.engagement_angle_rad) : 0;
  const firstCushion = before.hitch_stop?.cushion, secondCushion = after.hitch_stop?.cushion;
  let loadedFraction = alpha;
  if (firstCushion?.compression_rad === 0 && secondCushion?.compression_rad > 0) {
    loadedFraction = Math.min(1, compression / secondCushion.compression_rad);
  } else if (secondCushion?.compression_rad === 0 && firstCushion?.compression_rad > 0) {
    loadedFraction = 1 - Math.min(1, compression / firstCushion.compression_rad);
  }
  const moment = firstCushion && secondCushion
    ? blendOptional(firstCushion, secondCushion, ["resisting_moment_nm"], loadedFraction).resisting_moment_nm
    : cushion?.resisting_moment_nm;
  return { tractor, trailer, ...(hitch && { hitch }),
    ...(sample.road_plane && { road_plane: sample.road_plane }),
    ...(stop && { hitch_stop: { ...stop, angle_rad: angle, ...(cushion && { cushion: { ...cushion,
      compression_rad: compression, resisting_moment_nm: compression > 0 ? moment : 0 } }) } }) };
}

// Blend two observations. Agents present in only one frame are shown from that frame.
export function interpolateObservation(previous, next, alpha, stepSeconds = 0.1, shorteningTimes) {
  if (!previous || alpha >= 1) return finalize(next, previous, stepSeconds);
  if (!next || alpha <= 0) return finalize(previous, null, stepSeconds, next);
  const before = new Map();
  for (const raw of previous.agents ?? []) {
    const agent = normalizeAgent(raw);
    if (agent) before.set(agent.id, agent);
  }
  const agents = [];
  const timeNs = lerpTime(previous, next, alpha);
  for (const raw of next.agents ?? []) {
    const after = normalizeAgent(raw);
    if (!after) continue;
    const prior = before.get(after.id);
    if (!prior || Math.hypot(after.position_m[0] - prior.position_m[0], after.position_m[1] - prior.position_m[1]) > 30) {
      // A rider the core has just thrown goes over from the seat of the motorcycle as it was a frame ago (render/body-pose.js).
      const bike = !prior && after.joints && before.get(after.source_vehicle_id);
      agents.push(bike ? { ...after, handover: { alpha, prior: bike } } : after);
      continue;
    }
    const pick = alpha < 0.5 ? prior : after;
    const crushTime = shorteningTimes?.get(after.id) ?? next.time_ns;
    const crushShape = timeNs >= crushTime ? after : prior;
    const timedCrush = shorteningTimes !== undefined &&
      (prior.localized_crush_m || after.localized_crush_m || prior.height_localized_crush_m || after.height_localized_crush_m ||
        longitudinalCrushBounds(prior) || longitudinalCrushBounds(after));
    const speed = prior.speed + (after.speed - prior.speed) * alpha;
    const climb = climbPitch(prior, after);
    agents.push({
      ...pick,
      ...(timedCrush && { body_bounds_m: crushShape.body_bounds_m, crush_contact_spans_m: crushShape.crush_contact_spans_m,
        localized_crush_m: crushShape.localized_crush_m, height_localized_crush_m: crushShape.height_localized_crush_m }),
      ...blendOptional(prior, after, ["suspension_heave_m", "suspension_heave_rate_mps"], alpha),
      ...(prior.joints && after.joints && { joints: blendJoints(prior.joints, after.joints, alpha, after.ragdoll?.ground_z_m ?? after.ground_z_m ?? null) }),
      // Likewise a walker whom the core's joints have just taken over.
      ...(!prior.joints && after.joints && { joints: after.joints, handover: { alpha, prior } }),
      ...(pick.suspension_geometry && {
        suspension_geometry: interpolateSuspensionGeometry(prior.suspension_geometry, after.suspension_geometry, alpha, timeNs),
      }),
      ...(after.articulation || prior.articulation ?
        { articulation: interpolateArticulation(prior.articulation, after.articulation, alpha) } : {}),
      position_m: prior.position_m.map((value, axis) => value + (after.position_m[axis] - value) * alpha),
      yaw_rad: angleLerp(prior.yaw_rad, after.yaw_rad, alpha),
      pitch_rad: climb ?? (prior.pitch_rad ?? 0) + ((after.pitch_rad ?? 0) - (prior.pitch_rad ?? 0)) * alpha,
      roll_rad: lerpRoll(prior.roll_rad ?? 0, after.roll_rad ?? 0, alpha),
      // A motorcycle that has lost its rider falls about all three axes at once: between frames its attitude turns as one quaternion.
      ...((prior.bike_body || after.bike_body) && blendAttitude(prior, after, alpha)),
      speed,
      brake: after.brake ?? (prior.speed - after.speed > 0.08 * stepSeconds * 10),
    });
  }
  const base = alpha < 0.5 ? previous : next;
  const objectStepSeconds = (next.time_ns - previous.time_ns) * 1e-9;
  return { ...base, agents, objects: blendObjects(previous.physics_objects, next.physics_objects, alpha,
    objectStepSeconds > 0 ? objectStepSeconds : stepSeconds, timeNs),
    tick: next.tick, time_ns: timeNs };
}

function lerpTime(previous, next, alpha) {
  return previous.time_ns + (next.time_ns - previous.time_ns) * alpha;
}

function finalize(observation, previous, stepSeconds, following = null) {
  if (!observation) return null;
  const before = new Map((previous?.agents ?? []).map(agent => [agent.id, agent]));
  const after = new Map((following?.agents ?? []).map(agent => [agent.id, agent]));
  const agents = [];
  for (const raw of observation.agents ?? []) {
    const agent = normalizeAgent(raw);
    if (!agent) continue;
    const prior = before.get(agent.id);
    if (agent.brake === undefined && prior) agent.brake = speedOf(prior) - agent.speed > 0.08 * stepSeconds * 10;
    const ahead = after.get(agent.id);
    const priorAgent = normalizeAgent(prior), aheadAgent = normalizeAgent(ahead);
    const climb = priorAgent ? climbPitch(priorAgent, agent) : aheadAgent ? climbPitch(agent, aheadAgent) : null;
    if (climb !== null) agent.pitch_rad = climb;
    agents.push(agent);
  }
  return { ...observation, agents, objects: blendObjects(null, observation.physics_objects, 1) };
}

// Everything with a body that is drawn: the agents, and the loose objects as further ones.
export function bodiesOf(observation) {
  const objects = observation?.objects ?? [];
  if (!objects.length) return observation?.agents ?? [];
  return [...(observation.agents ?? []), ...objects.map(object => ({
    ...object, id: `object:${object.id}`, objectId: object.id, objectKind: object.physics_object_kind ?? object.kind ?? "debris",
    type: ["guardrail", "pole"].includes(object.physics_object_kind) ? object.physics_object_kind : object.physics_object_kind === "obstruction" ? "obstacle"
      : /wheel/i.test(object.source_component_id ?? "") ? "wheel_object" : "debris",
  }))];
}

// Tow bar ends: rear of the tow truck to the front of the wreck it pulls.
export function towLinks(observation) {
  const agents = observation.agents ?? [];
  const links = [];
  for (const wreck of agents) {
    if (!wreck.tow_vehicle_id) continue;
    const tow = agents.find(agent => agent.id === wreck.tow_vehicle_id);
    if (!tow) continue;
    const end = (agent, sign) => [agent.position_m[0] + Math.cos(agent.yaw_rad) * agent.length_m / 2 * sign,
      agent.position_m[1] + Math.sin(agent.yaw_rad) * agent.length_m / 2 * sign, agent.position_m[2]];
    const towRear = end(tow, -1);
    // Pick the wreck end nearer the truck (it may be pulled backwards).
    const front = end(wreck, 1), rear = end(wreck, -1);
    const near = Math.hypot(front[0] - towRear[0], front[1] - towRear[1]) <= Math.hypot(rear[0] - towRear[0], rear[1] - towRear[1]) ? front : rear;
    links.push([towRear, near]);
  }
  return links;
}

export const MANEUVER_LABELS = {
  swerve: "Swerve", filter: "Filtering", pass_oncoming: "Passing", yield_oncoming: "Yield to oncoming traffic", pull_over: "Pull over", return: "Return to lane",
};
const CONTACT_KINDS = { rear_end: "Rear-end collision", head_on: "Head-on collision", side: "Side impact", pedestrian: "Pedestrian impact", object: "Obstacle impact" };
// Body segments of physics-driven pedestrians (`physics_poses` lines of a package's physics sidecar, or the
// sandbox): samples per agent by time. Between samples the segments are interpolated; after the last one the
// pose is held, since the body is at rest until it is cleared.
export class PoseTrack {
  constructor() {
    this.byAgent = new Map();
  }

  add(message) {
    const time = message.time_ns / 1e9;
    for (const row of message.agents ?? []) {
      if (!Array.isArray(row.segments) || !row.segments.length) continue;
      let list = this.byAgent.get(row.agent_id);
      if (!list) this.byAgent.set(row.agent_id, list = []);
      list.push({ time, segments: row.segments });
    }
  }

  attach(agents, time) {
    if (!this.byAgent.size) return;
    for (const agent of agents) {
      const list = this.byAgent.get(agent.id);
      if (!list || time < list[0].time - 1e-6) continue;
      let low = 0, high = list.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (list[mid].time <= time + 1e-9) low = mid;
        else high = mid - 1;
      }
      const a = list[low], b = list[low + 1];
      if (!b || b.time - a.time > 0.5) {
        agent.segments = a.segments;
        continue;
      }
      const t = Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time)));
      const mix = (p, q) => p.map((value, axis) => value + (q[axis] - value) * t);
      agent.segments = a.segments.map((segment, i) => {
        const other = b.segments[i];
        return other ? { ...segment, from_m: mix(segment.from_m, other.from_m), to_m: mix(segment.to_m, other.to_m) } : segment;
      });
    }
  }
}
export const SEVERITY = { touch: "Scrape", minor: "Minor", moderate: "Moderate", severe: "Severe", critical: "Critical" };
export const RAIL_PHASES = { open: "Open", warning: "Warning", occupied: "Train crossing", recovery: "Clearing" };
export const INCIDENT_KINDS = { landslide: "Landslide", debris: "Rockfall", collapse: "Washout", flood: "Flood", subsidence: "Subsidence",
  bridge_failure: "Bridge damage", other: "Other" };
export const PATCH_KINDS = { oil: "Oil", water: "Water", other: "Other" };
export const OBJECT_KINDS = { detached_component: "Detached part", debris: "Debris", obstruction: "Obstacle", guardrail: "Guardrail", pole: "Pole" };
export const COMPONENT_STATES = { detached: "Detached", failed: "Failed", impaired: "Damaged", intact: "Normal" };
export const EFFECT_LABELS = { reported: "Reported", restricted: "Speed limit", closed: "Closed" };
export const WAIT_LABELS = {
  signal: "Signal", waiting_area_next_green: "Next green", queue: "Following", yield: "Yield", stop_sign: "STOP", crosswalk: "Pedestrian", meeting: "Passing", blocked: "Blocked",
  oncoming: "Oncoming", pedestrian: "Pedestrian", junction_alternation: "Alternating traffic",
  rail_crossing: "Rail crossing", downstream_queue: "Spillback", road_incident: "Incident", closure: "Closure", turn_restriction: "Timed restriction",
  road_failure: "Road damage",
  single_lane_yield: "Narrow road", single_lane_control: "Single lane", police: "Police control", vehicle_disabled: "Disabled", waiting_for_recovery: "Awaiting recovery", disabled_vehicle: "Crash obstruction",
  road_object: "Obstacle", pedestrian_crossing: "Crossing", roadside_stop: "Parked vehicle", conflict: "Conflict area occupied", path_conflict: "Diverging traffic",
  crosswalk_entry: "Waiting at kerb", refuge_full: "Refuge full", vehicle_failure: "Stopping after failure",
  waiting_area_full: "Turn box full", waiting_area_stop: "Approaching turn box", waiting_area_blocked: "Turn box blocked", waiting_area_transfer_blocked: "Changing rows",
  right_turn_on_red_stop: "Stop before right on red",
  transit_stop: "Bus stop",
  merge_queue: "Merge occupied", all_way_stop: "All-way stop", junction_stop: "Stop at junction", queue_start_response: "Starting delay",
  motorcycle_seam_clearance: "Waiting for gap", required_lane_change: "Lane change", lane_change_target: "Target lane", boundary_queue: "Exit queue",
  // --driven: why the car, due, is not on the road yet.
  entry_queue: "Queue at entry", entry_occupied: "Entry occupied", entry_no_room_to_stop: "Short gap",
  entry_speed_limit: "Entry speed limit", entry_in_path: "Conflicting path", entry_gap: "Reserved path",
  entry_cuts_off: "Insufficient braking distance", entry_merge_reserved: "Merge zone occupied",
};
export const RIDER_ROLES = { operator: "Rider", passenger: "Passenger" };
// rider_outcome events and agents[].rider_outcome: what happened to a motorcycle rider in a crash.
export const RIDER_OUTCOMES = { stayed: "Seated", fell_with_bike: "Sliding with bike", thrown_over: "Thrown over", thrown_aside: "Ejected", separating: "Separating", left_behind: "Trailing bike" };
const IMPACT_SIDES = { front: "Front", side: "Side", rear: "Rear" };
export const SENSOR_STATUS = { mount_damaged: "Mount damaged", mount_unavailable: "Unavailable" };
// agents[].vehicle_failure.state (research/corridor-emergency-pullovers.mjs, corridor-world.mjs).
export const FAILURE_STATES = { seeking_refuge: "Seeking refuge", braking_in_lane: "Braking in lane", awaiting_recovery: "Awaiting recovery", awaiting_route: "Ready to rejoin" };
// observation.driver_visibility[].targets[].status (docs/weather-visibility-validation.md).
export const VISIBILITY_STATUS = { visible: "Visible", attenuated: "Attenuated", occluded: "Occluded", outside_view: "Outside view",
  target_unavailable: "Missing target", observer_unavailable: "Missing observer" };
const lanes = list => (list ?? []).join("、");
const CLEARANCE_REASONS = { source_clearance: "Short gap", target_clearance: "Short target gap", target_leader: "Leader in target lane", target_follower: "Follower in target lane" };
const EMERGENCY_EVENT_LABELS = {
  emergency_signal_changed: "Emergency warning", emergency_warning_noticed: "Warning detected",
  emergency_driver_ready: "Preparing to yield", emergency_warning_cleared: "Warning ended",
  emergency_signal_priority_phase: "Signal priority", emergency_junction_request: "Priority requested",
  emergency_junction_released: "Emergency vehicle passed", emergency_yield_lane_change: "Yielding to emergency vehicle",
};
const WAITING_AREA_EVENT_LABELS = {
  box_reserved: "Turn space reserved", box_enter: "Arrived in turn box", box_release: "Second turn stage",
  box_clear: "Turn space released", box_interrupted: "Physics in turn box",
  box_transfer_start: "Changing turn queue", box_transfer_end: "Queue change complete",
};
const uniqueIds = ids => [...new Set(ids.filter(id => typeof id === "string" && id))];

function guardrailEventTime(timeNs) {
  return Number.isFinite(timeNs) ? `　場景時間 ${(timeNs / 1e6).toFixed(3)} ms` : "";
}

// Map core and sandbox events to a short, typed record for the event panel and 3D markers.
// Events that only need a name.
const PLAIN_EVENTS = {
  seam_filter_start: "Filtering started", seam_filter_retreat: "Filtering ended", seam_filter_clear: "Filtered through gap",
  filter_start: "Passing beside queue", filter_end: "Returned to lane", filter_pass: "Overtake",
  gap_intrusion: "Short following gap", yellow_decision: "Stopping on amber", pedestrian_wait_vehicle: "Pedestrian waiting",
  pedestrian_wait_gap: "Waiting for gap", pedestrian_step_off: "Stepped off kerb", tolerated_touch: "Minor contact",
  junction_alternation: "Alternating priority", merge_standoff: "Merge deadlock",
};

export function describeEvent(event, scene) {
  // Everyone the event names, so clicking it can select any of them (first is the subject).
  const ids = uniqueIds([...(event.agent_ids ?? []), event.agent_id,
    event.object_id ? `object:${event.object_id}` : null, event.tow_vehicle_id, event.priority_agent_id,
    event.emergency_agent_id, event.responder_id, event.blocker_id, event.lead_vehicle_id, event.following_agent_id,
    event.through_agent_id, event.train_id, ...(event.yielding_agent_ids ?? []), event.other_id]);
  const movementIds = uniqueIds([event.movement_id, ...(event.movement_ids ?? []), event.priority_movement_id,
    event.permitted_movement_id]);
  const base = { tick: event.tick, ids, movementIds, raw: event, position: event.position_m ?? null };
  if (event.type === "waiting_area_channel_choice") return { ...base, category: "control", label: "Turn queue choice",
    detail: [...ids, event.waiting_area_id, event.previous_channel_id === event.channel_id ? event.channel_id :
      `${event.previous_channel_id} → ${event.channel_id}`].filter(Boolean).join("・"), important: true };
  const emergencyLabel = Object.hasOwn(EMERGENCY_EVENT_LABELS, event.type) ? EMERGENCY_EVENT_LABELS[event.type] : null;
  if (emergencyLabel) {
    return { ...base, category: "control", label: emergencyLabel,
      detail: [...ids, ...movementIds, event.phase].filter(Boolean).join("・"), important: true };
  }
  if (Object.hasOwn(WAITING_AREA_EVENT_LABELS, event.type)) {
    const slot = Number.isInteger(event.slot) ? `第 ${event.slot + 1} 格` : null;
    const target = Number.isInteger(event.target_slot) ? `→ ${event.target_channel_id} 第 ${event.target_slot + 1} 格` : null;
    return { ...base, category: "control", label: WAITING_AREA_EVENT_LABELS[event.type],
      detail: [...ids, event.waiting_area_id, event.channel_id, slot, target, ...movementIds].filter(Boolean).join("・"), important: true };
  }
  if (event.type === "live_control") {
    const names = { demand: "Demand", weather: "Weather", signals: "Signal phase", speed_limits: "Speed limit", lane_types: "Vehicle restrictions", clear_traffic: "Clear traffic", lane_closures: "Closure" };
    return { ...base, category: "control", label: `你改了${names[event.reason] ?? "Settings"}`, detail: "", important: false };
  }
  switch (event.type) {
    case "contact": {
      const poles = scene?.manifest?.closed_loop?.crash_physics?.breakaway_poles;
      const poleContact = ["breakaway_pole", "fallen_pole", "anchored_pole"].includes(event.source);
      const guardrailContact = ["guardrail_post", "released_guardrail_beam", "supported_guardrail_beam"].includes(event.source);
      const looseWheel = guardrailContact && event.contact_parts?.[1] === "loose_wheel" ? event.agent_ids?.[1] : null;
      const railObject = event.guardrail_post_contact || looseWheel ? event.agent_ids?.[0] : null;
      const objectContact = poleContact || railObject;
      const targets = objectContact ? uniqueIds(ids.map(id => {
        const object = id === railObject || id === looseWheel || (poleContact && (id === event.object_id || (poles && Object.hasOwn(poles, id))));
        return object && !id.startsWith("object:") ? `object:${id}` : id;
      })) : ids;
      const names = objectContact ? targets.map(id => id.replace(/^object:/, "")) : ids;
      // Physics contacts carry crush per participant; show the deepest one.
      const damage = (event.damage ?? []).filter(Boolean);
      const crush = damage.reduce((worst, item) => item.crush_m > (worst?.crush_m ?? 0) ? item : worst, null);
      const zone = { front: "Front", rear: "Rear", left: "Left", right: "Right" }[crush?.zone];
      const deltaV = damage.reduce((max, item) => Math.max(max, item.delta_v_mps ?? 0), 0);
      const severity = SEVERITY[event.severity];
      const rail = event.guardrail_deflection;
      const pulse = event.contact_pulse;
      const shortenings = Array.isArray(pulse?.permanent_shortening_m) ? pulse.permanent_shortening_m.flatMap((depth, side) => {
        const id = event.agent_ids?.[side];
        return id && Number.isFinite(depth) && depth > 0 ? [`${id} ${(depth * 100).toFixed(1)} cm`] : [];
      }) : [];
      const dynamicRail = rail?.model === "dynamic";
      const railEnd = { unloaded: "Normal release", rail_end: "End of rail", support_failure: "Support lost", interrupted: "Contact interrupted" }[rail?.end_reason];
      const vertical = event.normal_xyz?.[2] * event.normal_impulse_ns;
      const railPart = guardrailContact ? {
        front_left_wheel: "Front left wheel", front_right_wheel: "Front right wheel",
        rear_left_wheel: "Rear left wheel", rear_right_wheel: "Rear right wheel", underbody: "Underbody", chassis: "Body", loose_wheel: "Loose wheel",
      }[event.contact_parts?.[1]] : null;
      const railComponent = event.source === "supported_guardrail_beam" ? "Rail beam" :
        { stump: "Post stump", beam: "Detached rail" }[event.contact_parts?.[0]] ?? "Guardrail post";
      const fallenPoleLabel = pulse && !pulse.subsequent_pole_impact ? "Sliding pole contact" : "Fallen pole contact";
      const poleLabel = { fallen_pole: fallenPoleLabel, anchored_pole: "Pole impact" }[event.source];
      const kind = railPart ? `${railPart} hit ${railComponent}` : dynamicRail ? "Guardrail impact" :
        poleLabel ?? CONTACT_KINDS[event.kind] ?? "Collision";
      const railDetail = dynamicRail ? [
        Number.isFinite(rail.duration_s) ? `Contact ${(rail.duration_s * 1000).toFixed(0)} ms` : null,
        Number.isFinite(rail.peak_deflection_m) ? `最大偏移 ${rail.peak_deflection_m.toFixed(2)} m` : null,
        rail.plastic_work_j > 0 ? `屈服耗能 ${(rail.plastic_work_j / 1000).toFixed(2)} kJ` : null,
        railEnd,
        rail.spring_energy_dissipated_j > 0 ? `接觸彈簧耗能 ${(rail.spring_energy_dissipated_j / 1000).toFixed(2)} kJ` : null,
      ].filter(Boolean).map(value => `　${value}`).join("") : "";
      const pulseDetail = pulse ? [
        Number.isFinite(pulse.duration_s) ? `Contact ${(pulse.duration_s * 1000).toFixed(1)} ms` : null,
        Number.isFinite(pulse.peak_compression_m) ? `Peak compression ${(pulse.peak_compression_m * 100).toFixed(1)} cm` : null,
        event.source === "campbell_coupled" && Number.isFinite(event.tangent_impulse_ns) && event.tangent_impulse_ns !== 0
          ? `切向衝量 ${Math.abs(event.tangent_impulse_ns).toFixed(1)} N·s` : null,
        pulse.tangent_friction_work_j > 0 ? `滑動耗能 ${(pulse.tangent_friction_work_j / 1000).toFixed(2)} kJ` : null,
        !pulse.interrupted && Number.isFinite(pulse.last_load_time_ns) && Number.isFinite(event.contact_time_ns)
          ? `承力結束後 ${((event.contact_time_ns - pulse.last_load_time_ns) / 1e6).toFixed(1)} ms 分離` : null,
        pulse.interrupted ? "Contact interrupted" : null,
        !pulse.interrupted && Number.isFinite(pulse.residual_compression_m) ?
          `Residual compression ${(pulse.residual_compression_m * 100).toFixed(1)} cm` : null,
        shortenings.length ? `Permanent shortening ${shortenings.join("、")}` : null,
      ].filter(Boolean).map(value => `　${value}`).join("") : "";
      return { ...base, ids: targets, category: "collision", label: `${kind}${severity ? `・${severity}` : ""}`
        + (damage.some(item => item.newly_disabled) ? " · Disabled" : ""),
        detail: `${names.join(" × ")}　Relative speed ${(event.relative_speed_mps ?? 0).toFixed(1)} m/s`
          + (crush && !pulse ? `　${zone} crush ${(crush.crush_m * 100).toFixed(0)} cm` : "")
          + (deltaV ? `　Δv ${deltaV.toFixed(1)} m/s` : "")
          + (event.dissipated_energy_j ? `　${(event.dissipated_energy_j / 1000).toFixed(1)} kJ` : "")
          + (event.breakaway_compression_s > 0 ? `　釋放前壓縮 ${(event.breakaway_compression_s * 1000).toFixed(1)} ms` : "")
          + (event.breakaway_support_damage_j ? `　底座損傷 ${(event.breakaway_support_damage_j / 1000).toFixed(2)} kJ` : "")
          + (Number.isFinite(vertical) && vertical !== 0 ? `　垂向法向衝量 ${(Math.abs(vertical) / 1000).toFixed(2)} kN·s` : "")
          + (Number.isFinite(event.tyre_contact?.compression_m) ? `　胎面壓縮 ${(event.tyre_contact.compression_m * 1000).toFixed(1)} mm` : "")
          + (Number.isFinite(event.guardrail_post_contact?.duration_s) ? `　撞柱接觸 ${(event.guardrail_post_contact.duration_s * 1000).toFixed(1)} ms` : "")
          + (Number.isFinite(event.guardrail_post_contact?.peak_deflection_m) ? `　柱身位移 ${(event.guardrail_post_contact.peak_deflection_m * 100).toFixed(1)} cm` : "")
          + (Number.isFinite(event.guardrail_post_contact?.contact_height_m) ? `　撞擊高度 ${(event.guardrail_post_contact.contact_height_m * 100).toFixed(1)} cm` : "")
          + (Number.isFinite(event.guardrail_post_contact?.wheel_separation_work_j)
            ? `　輪組分離功 ${(event.guardrail_post_contact.wheel_separation_work_j / 1000).toFixed(2)} kJ` : "")
          + railDetail + pulseDetail, important: true };
    }
    case "guardrail_tread_load": {
      const depth = event.tyre_contact?.compression_m;
      return { ...base, category: "other", label: "Wheel on beam",
        detail: ids.join(" × ") + (Number.isFinite(depth) ? `　胎面壓縮 ${(depth * 1000).toFixed(1)} mm` : ""), important: false };
    }
    case "rail_crossing_train_conflict":
      return { ...base, category: "collision", label: "Rail conflict",
        detail: `${event.train_id ?? ""} ↔ ${ids.join("、")}　${event.crossing_id ?? ""}`, important: true };
    case "rail_crossing_phase":
      return { ...base, category: "control", label: `平交道${RAIL_PHASES[event.phase] ?? event.phase ?? ""}`, detail: event.crossing_id ?? "",
        important: event.phase === "warning" || event.phase === "occupied" };
    case "rail_crossing_train_enter":
      return { ...base, category: "control", label: "Train entering", detail: `${event.train_id ?? ""}　${event.crossing_id ?? ""}`, important: true };
    case "rail_crossing_enter":
      return { ...base, category: "control", label: "Rail crossing cleared", detail: `${ids[0] ?? ""}　${event.crossing_id ?? ""}`, important: false };
    case "single_lane_phase":
      return { ...base, category: "control", label: event.movement_id ? "Right of way" : "Release ended",
        detail: `${event.section_id ?? ""}${event.movement_id ? `　${event.movement_id}` : ""}`, important: false };
    case "single_lane_response_priority":
      return { ...base, category: "control", label: !event.agent_id ? "Emergency priority" :
        event.priority_basis === "driver_yield" ? "Emergency yielding" : "Priority granted",
        detail: [...ids, event.section_id, ...movementIds].filter(Boolean).join("・"), important: Boolean(event.agent_id) };
    case "single_lane_enter":
      // Only the convoy leader counts as a meeting, so the metric is one per release, not one per vehicle.
      return { ...base, category: "meeting", label: "Single lane entry",
        detail: `${ids[0] ?? ""}　${event.section_id ?? ""}${event.convoy_index ? `・第 ${event.convoy_index} 輛` : ""}`, important: (event.convoy_index ?? 1) === 1 };
    case "safety_brake":
      return { ...base, category: "control", label: `安全煞停${WAIT_LABELS[event.reason] ? `（${WAIT_LABELS[event.reason]}）` : ""}`,
        detail: `${ids[0] ?? ""}${event.reason && !WAIT_LABELS[event.reason] ? `　${event.reason}` : ""}`, important: true };
    case "missed_exit":
      return { ...base, category: "swerve", label: "Missed exit",
        detail: `${ids[0] ?? ""}${event.requested_exit_lane_id ? `　原 ${event.requested_exit_lane_id}` : ""}${event.continuation_lane_id ? ` → 續行 ${event.continuation_lane_id}` : ""}`,
        important: true };
    case "yield_wait":
      return { ...base, category: "control", label: "Yielding",
        detail: `${ids[0] ?? ""}　讓 ${event.priority_agent_id ?? event.priority_movement_id ?? ""}`
          + (Number.isFinite(event.predicted_arrival_s) ? `（${event.predicted_arrival_s.toFixed(1)} s 到達）` : ""), important: true };
    case "yield_pass":
      return { ...base, category: "control", label: "Passed after yield", detail: `${ids[0] ?? ""}${event.rule_id ? `　${event.rule_id}` : ""}`, important: false };
    case "road_incident_applied":
    case "road_incident_cleared": {
      const cleared = event.type.endsWith("cleared");
      return { ...base, category: "control", label: cleared ? "Incident cleared" : `道路事故${EFFECT_LABELS[event.effect] ?? ""}`,
        detail: `${event.incident_id ?? ""}　${INCIDENT_KINDS[event.kind] ?? event.kind ?? ""}　${lanes(event.lane_ids)}${event.updated ? " · Update" : ""}`,
        important: !cleared && (event.effect === "closed" || event.effect === "restricted"), laneIds: event.lane_ids ?? [] };
    }
    case "lane_closed":
    case "lane_reopened":
      return { ...base, category: "control", label: event.type === "lane_closed" ? "Closure" : "Lane restored", detail: event.lane_id ?? "",
        important: event.type === "lane_closed", laneIds: event.lane_id ? [event.lane_id] : [] };
    case "signal_fault_started":
    case "signal_fault_cleared":
      return { ...base, category: "control", label: event.type === "signal_fault_started" ? "Signal fault" : "Signal restored",
        detail: [event.signal_group_id, event.fault_id].filter(Boolean).join("・"), important: true };
    case "surface_patch_applied":
    case "surface_patch_cleared": {
      const cleared = event.type.endsWith("cleared");
      return { ...base, category: "control", label: cleared ? "Surface cleaned" : `路面污染（${PATCH_KINDS[event.kind] ?? event.kind ?? ""}）`,
        detail: `${event.patch_id ?? ""}${event.updated ? " · Update" : ""}`, important: !cleared, patchId: event.patch_id };
    }
    case "vehicle_cleared":
      return { ...base, category: "collision", label: event.reason === "minor_contact_cleared" ? "Minor crash cleared" :
        event.reason === "removed_by_recovery" ? "Removed after incident" : "Crash cleared", marker: "cleared",
        detail: `${ids[0] ?? ""}${event.blocked_lane_ids?.length ? `　恢復 ${lanes(event.blocked_lane_ids)}` : ""}`, important: true };
    case "articulation_ground_contact":
    case "vehicle_ground_contact": {
      if (event.kind === "body_road_step") {
        const part = event.contact_parts?.[1] === "trailer" ? "Trailer" : "Tractor";
        const impulse = event.normal_impulse_ns;
        return { ...base, category: "other", label: part + "Road step impact", important: true,
          detail: `${ids[0] ?? ""}${Number.isFinite(impulse) ? `　側壁衝量 ${(impulse / 1000).toFixed(2)} kN·s` : ""}` };
      }
      const impulse = event.normal_impulse_ns * (event.normal_xyz?.[2] ?? 1);
      const label = event.type === "vehicle_ground_contact" ? "Underbody contact" :
        event.contact_parts?.[1] === "trailer" ? "Trailer ground contact" : "Tractor ground contact";
      return { ...base, category: "other", label,
        important: true, detail: `${ids[0] ?? ""}${Number.isFinite(impulse) ? `　向上衝量 ${(impulse / 1000).toFixed(2)} kN·s` : ""}` };
    }
    case "wheel_ground_contact": {
      const impulse = event.normal_impulse_ns;
      return { ...base, category: "other", label: "Loose wheel impact", important: true,
        detail: `${event.object_id ?? ""}${Number.isFinite(impulse) ? `　階差衝量 ${impulse.toFixed(1)} N·s` : ""}` };
    }
    case "articulation_self_contact": {
      const impulse = event.normal_impulse_ns;
      const normalZ = event.normal_xyz?.[2];
      return { ...base, category: "other", label: "Trailer cab impact", important: true,
        detail: `${ids[0] ?? ""}${Number.isFinite(impulse) ? `　衝量 ${(impulse / 1000).toFixed(2)} kN·s` : ""}`
          + (Number.isFinite(impulse) && Number.isFinite(normalZ) ? `　拖車垂向分量 ${(impulse * normalZ / 1000).toFixed(2)} kN·s` : "") };
    }
    case "physics_object_spawned":
      return { ...base, category: "collision",
        label: { detached_component: "Part detached", debris: "Debris", obstruction: "Obstacle intrusion" }[event.kind] ?? "Object appeared",
        detail: `${event.object_id ?? ""}${event.source_agent_id ? ` ← ${event.source_agent_id}${event.source_component_id ? `/${event.source_component_id}` : ""}` : ""}`
          + (event.blocked_lane_ids?.length ? `　阻塞 ${lanes(event.blocked_lane_ids)}` : ""), important: true };
    case "physics_object_motion":
      return { ...base, category: "other", label: event.physics_state === "settled" ? "Object stopped" : "Object moved",
        detail: event.object_id ?? "", important: false };
    case "guardrail_contact_start": {
      const time = guardrailEventTime(event.contact_time_ns);
      const speed = Number.isFinite(event.closing_speed_mps) ? " · Closing speed " + event.closing_speed_mps.toFixed(1) + " m/s" : "";
      return { ...base, category: "other", label: "Guardrail contact", detail: ids.join(" × ") + time + speed, important: true };
    }
    case "guardrail_panel_folded": {
      const depth = Number.isFinite(event.panel_fold_depth_m) ? `　摺曲 ${(event.panel_fold_depth_m * 100).toFixed(1)} cm` : "";
      return { ...base, ids: [`object:${event.object_id}`], category: "other", label: "Rail buckle", detail: (event.object_id ?? "") + depth, important: true };
    }
    case "guardrail_joint_failed": {
      const sections = event.section_ids ?? [];
      const bending = event.source === "released_joint_bending";
      const tension = event.source === "supported_joint_tension";
      const work = bending && Number.isFinite(event.joint_plastic_work_j)
        ? `　塑性耗能 ${event.joint_plastic_work_j.toFixed(1)} J` : "";
      const force = tension && Number.isFinite(event.joint_force_n)
        ? `　拉力 ${(event.joint_force_n / 1000).toFixed(2)} kN` : "";
      return { ...base, ids: sections.map(id => `object:${id}`), category: "other",
        label: bending ? "Joint separation" : tension ? "Joint rupture" : "Joint opened",
        detail: sections.join("／") + guardrailEventTime(event.failure_time_ns) + work + force, important: true };
    }
    case "guardrail_post_connector_failed":
      return { ...base, category: "other", label: "Rail detached from post",
        detail: (event.object_id ?? "") + guardrailEventTime(event.failure_time_ns), important: true };
    case "guardrail_post_cracked": {
      const axis = { weak: "Weak axis", strong: "Strong axis" }[event.post_crack_axis];
      const force = Number.isFinite(event.post_force_n) ? `　${(event.post_force_n / 1000).toFixed(2)} kN` : "";
      const deflection = Number.isFinite(event.post_deflection_m) ? `　${(event.post_deflection_m * 1000).toFixed(1)} mm` : "";
      return { ...base, ids: event.object_id ? [`object:${event.object_id}`] : ids, category: "other",
        label: "Post fracture", detail: [event.object_id, axis].filter(Boolean).join("　") +
          guardrailEventTime(event.crack_time_ns) + deflection + force, important: true };
    }
    case "guardrail_post_failed":
      return { ...base, category: "other", label: "Post failure",
        detail: (event.object_id ?? "") + guardrailEventTime(event.failure_time_ns), important: true };
    case "guardrail_section_released":
      return { ...base, category: "other", label: "Rail unsupported",
        detail: (event.object_id ?? "") + guardrailEventTime(event.release_time_ns), important: true };
    case "guardrail_span_released": {
      const sections = event.section_ids ?? [];
      return { ...base, ids: sections.map(id => `object:${id}`), category: "other",
        label: "Rail section detached", detail: sections.join("／") + guardrailEventTime(event.release_time_ns), important: true };
    }
    case "physics_object_cleared":
      return { ...base, category: "collision", label: "Object removed", detail: event.object_id ?? "", important: true };
    case "vehicle_component_state":
      return { ...base, category: "collision", label: `零件${COMPONENT_STATES[event.state] ?? event.state ?? ""}`,
        detail: `${ids[0] ?? ""}　${event.component_id ?? event.kind ?? ""}`, important: event.state !== "intact" };
    case "vehicle_tow_attached":
    case "vehicle_tow_released":
      return { ...base, category: "control",
        label: event.type.endsWith("attached") ? "Tow connected" : "Tow released", detail: `${ids[0] ?? ""}${event.tow_vehicle_id ? ` ← ${event.tow_vehicle_id}` : ""}`,
        important: true };
    case "vehicle_physics_motion":
    case "pedestrian_physics_motion":
      return { ...base, category: "other", label: event.takeover ? "Physics takeover" : "Physics motion", detail: ids[0] ?? "", important: !!event.takeover };
    case "pedestrian_physics_settled":
      return { ...base, category: "collision", label: "Pedestrian down", detail: ids[0] ?? "", important: true };
    case "pedestrian_physics_cleared":
      return { ...base, category: "collision", label: "Pedestrian removed", detail: ids[0] ?? "", important: false };
    case "lane_enter":
      return { ...base, category: "flow", label: "Lane entry", detail: `${ids[0] ?? ""} → ${event.lane_id ?? ""}`, important: false };
    case "transit_stop_arrive":
    case "transit_stop_depart":
      return { ...base, category: "control", label: event.type.endsWith("arrive") ? "Bus arrival" : "Bus departure",
        detail: `${ids[0] ?? ""}　${event.stop_id}`, important: true };
    case "transit_service_interrupted":
      return { ...base, category: "control", label: "Service interrupted",
        detail: `${ids[0] ?? ""}　${event.remaining_stop_ids?.join("、") ?? ""}`, important: true };
    case "movement_enter":
      return { ...base, category: "flow", label: "Junction entry", detail: `${ids[0] ?? ""} → ${event.movement_id ?? ""}`, important: false };
    case "merge_zone_enter":
      return { ...base, category: "flow", label: "Merge entry", detail: `${ids[0] ?? ""}${event.zone_id ? `　${event.zone_id}` : ""}`, important: false };
    case "pedestrian_requested":
      return { ...base, category: "flow", label: "Pedestrian demand", detail: ids[0] ?? "", important: false };
    case "pedestrian_crosswalk_enter":
    case "pedestrian_crosswalk_exit":
      return { ...base, category: "flow", label: event.type.endsWith("enter") ? "Entered crosswalk" : "Left crosswalk",
        detail: `${ids[0] ?? ""}${event.crosswalk_id ? `　${event.crosswalk_id}` : ""}`, important: event.type.endsWith("enter") };
    case "rider_separated":
      return { ...base, category: "collision", label: `${RIDER_ROLES[event.rider_role] ?? "Rider"}分離`,
        detail: `${ids[0] ?? ""}${event.source_vehicle_id ? ` ← ${event.source_vehicle_id}` : ""}`, important: true };
    case "rider_outcome":
      return { ...base, category: "collision", label: `騎士${RIDER_OUTCOMES[event.outcome] ?? event.outcome ?? ""}`,
        detail: `${ids[0] ?? ""}${event.impact ? `　${IMPACT_SIDES[event.impact] ?? event.impact}受撞` : ""}` +
          `${Number.isFinite(event.closing_speed_mps) ? `　${(event.closing_speed_mps * 3.6).toFixed(0)} km/h` : ""}`,
        important: event.outcome !== "stayed" };
    case "rider_landed":
      return { ...base, category: "collision", label: "Rider landed",
        detail: `${ids[0] ?? ""}${Number.isFinite(event.throw_distance_m) ? `　拋出 ${event.throw_distance_m.toFixed(1)} m` : ""}` +
          `${Number.isFinite(event.airtime_s) ? `・滯空 ${event.airtime_s.toFixed(2)} s` : ""}`, important: false };
    case "rider_at_rest":
      return { ...base, category: "collision", label: "Rider stopped",
        detail: `${ids[0] ?? ""}${Number.isFinite(event.travel_m) ? `　距撞擊點 ${event.travel_m.toFixed(1)} m` : ""}`, important: false };
    case "contact_sustained":
      return { ...base, category: "other", label: "Sustained contact", detail: ids.join(" × "), important: false };
    case "vehicle_failure":
      return { ...base, category: "control", label: event.state === "braking_in_lane" ? "Failure · braking" : "Failure · seeking refuge",
        detail: `${ids[0] ?? ""}${event.pullover_id ? `　→ ${event.pullover_id}` : ""}${Number.isFinite(event.max_speed_mps) ? `　上限 ${(event.max_speed_mps * 3.6).toFixed(0)} km/h` : ""}`,
        important: true };
    case "vehicle_failure_stop":
      return { ...base, category: "control", label: "Vehicle stopped", detail: `${ids[0] ?? ""}${event.pullover_id ? `　${event.pullover_id}` : event.lane_id ? `　${event.lane_id}` : ""}`,
        important: false };
    case "vehicle_repair":
      return { ...base, category: "control", label: "Repaired", detail: ids[0] ?? "", important: false };
    case "vehicle_physics_return":
      return { ...base, category: "control", label: "Physics released", detail: `${ids[0] ?? ""}${event.lane_id ? `　${event.lane_id}` : ""}`, important: false };
    case "vehicle_reentry":
      return { ...base, category: "flow", label: "Rejoined traffic", detail: `${ids[0] ?? ""}${event.end_lane_id ? ` → ${event.end_lane_id}` : ""}`, important: false };
    case "vehicle_fault":
      return { ...base, category: "control", label: "Vehicle failure",
        detail: `${ids[0] ?? ""}${event.fault_id ? `　${event.fault_id}` : ""}${event.kind ? `　${event.kind}` : ""}`, important: true };
    case "maneuver_start": {
      const type = event.maneuver?.type;
      const category = type === "pass_oncoming" || type === "yield_oncoming" || type === "pull_over" ? "meeting" : "swerve";
      return { ...base, category, label: MANEUVER_LABELS[type] ?? type ?? "Lateral manoeuvre",
        detail: `${ids[0] ?? ""}${event.maneuver?.reason_agent_id ? `　因 ${event.maneuver.reason_agent_id}` : ""}`, important: true };
    }
    case "maneuver_end":
      return { ...base, category: "swerve", label: `${MANEUVER_LABELS[event.maneuver?.type] ?? "Action"}結束`, detail: ids[0] ?? "", important: false };
    case "meeting_resolved":
      return { ...base, category: "meeting", label: "Passing complete", detail: ids.join(" ↔ "), important: false };
    case "lane_change_intent":
    case "lane_change_start":
    case "lane_change_end": {
      const phase = event.type.slice("lane_change_".length);
      const queue = event.trigger === "stopped-queue";
      const prohibited = event.marking_crossing === "prohibited";
      const label = prohibited ? { intent: "Preparing to cross line", start: "Crossing solid line", end: "Crossing complete" }[phase]
        : queue ? { intent: "Preparing to pass queue", start: "Passing queue", end: "Queue passed" }[phase]
        : event.obstruction_id && phase !== "end" ? (phase === "start" ? "Evasive lane change" : "Preparing lane change")
        : { intent: "Preparing lane change", start: "Lane change started", end: "Lane change complete" }[phase];
      return { ...base, category: prohibited && phase === "start" ? "control" : "swerve", label,
        detail: `${ids[0] ?? ""}${event.obstruction_id ? `　障礙 ${event.obstruction_id}` : ""}`
          + (event.source_lane_id && event.target_lane_id ? `　${event.source_lane_id}→${event.target_lane_id}` : "")
          + (event.lead_vehicle_id ? `　前車 ${event.lead_vehicle_id}` : ""),
        important: phase === "start" || (phase === "intent" && (queue || prohibited)) };
    }
    case "lane_change_blocked":
      return { ...base, category: "swerve", label: event.reason === "temporary_marking" ? "Work zone restriction" : "Lane change blocked",
        detail: `${ids[0] ?? ""}${event.obstruction_id ? `　障礙 ${event.obstruction_id}` : ""}${event.zone_id ? `　區段 ${event.zone_id}` : ""}`
          + (event.restriction_ids?.length ? `　規則 ${event.restriction_ids.join("、")}` : "")
          + (CLEARANCE_REASONS[event.reason] ? `　${CLEARANCE_REASONS[event.reason]}` : "")
          + (event.blocker_id ? `　受 ${event.blocker_id} 阻` : "")
          + (Number.isFinite(event.gap_m) && Number.isFinite(event.required_gap_m) ? `（間距 ${event.gap_m.toFixed(0)}/${event.required_gap_m.toFixed(0)} m）` : ""),
        important: true };
    case "lane_change_restriction_activated":
    case "lane_change_restriction_released":
      return { ...base, category: "control", label: event.type.endsWith("activated") ? "Work zone active" : "Work zone cleared",
        detail: `${event.restriction_id ?? ""}${event.zone_id ? `　區段 ${event.zone_id}` : ""}`, important: event.type.endsWith("activated") };
    case "vehicle_disabled":
      return { ...base, category: "collision", label: "Vehicle disabled", marker: "disabled",
        detail: `${ids[0] ?? ""}${event.blocked_lane_ids?.length ? `　阻塞 ${lanes(event.blocked_lane_ids)}` : event.lane_id ? `　阻塞 ${event.lane_id}` : ""}`, important: true };
    case "deadlock_resolved":
      return { ...base, category: "flow", label: "Deadlock resolved", detail: `${event.agent_id ?? ""} 緩慢穿越 ${event.through_agent_id ?? ""}（${(event.agent_ids ?? []).length} 車循環等待）`, important: true };
    case "stop_sign_full_stop":
      return { ...base, category: "control", label: event.turn_on_red ? "Right on red after stop" : "STOP",
        detail: [ids[0] ?? "", Number.isFinite(event.stopped_ticks) && `停 ${(event.stopped_ticks * (scene?.manifest?.step_ns ?? 1e8) / 1e9).toFixed(1)} 秒`].filter(Boolean).join("　"), important: false };
    case "stop_sign_compliance_decision":
      return { ...base, category: "control", label: event.decision === "rolling_stop" ? "Rolling stop intent" : "Full stop",
        detail: [...ids, ...movementIds].join("・"), important: false };
    case "stop_sign_roll_blocked":
      return { ...base, category: "control", label: "Rolling stop blocked",
        detail: [...ids, ...movementIds, WAIT_LABELS[event.reason] ?? event.reason].filter(Boolean).join("・"), important: false };
    case "stop_sign_violation":
      return { ...base, category: "control", label: event.signal_group_id ? "Missed flashing red stop" : "Missed stop sign",
        detail: [...ids, ...movementIds, Number.isFinite(event.speed_mps) ? `${event.speed_mps.toFixed(1)} m/s` : null].filter(Boolean).join("・"), important: true };
    case "lane_marking_decision":
      return { ...base, category: "control", label: event.decision === "attempt_crossing" ? "Attempted line crossing" : "Respected solid line",
        detail: [...ids, event.zone_id].filter(Boolean).join("・"), important: false };
    case "lane_marking_crossed":
      return { ...base, category: "control", label: "Centre crossed line",
        detail: [...ids, event.source_lane_id, event.target_lane_id].filter(Boolean).join("・"), important: true };
    case "right_turn_on_red_full_stop":
      return { ...base, category: "control", label: "Stopped for red turn",
        detail: [...ids, ...movementIds, event.signal_group_id].filter(Boolean).join("・"), important: true };
    case "reroute":
      return { ...base, category: "flow", label: "Rerouted", detail: `${ids[0] ?? ""}　${(event.lane_ids ?? []).join(" → ")}`, important: false };
    case "traffic_cleared":
      return { ...base, category: "flow", label: "Clear traffic", detail: `移除 ${event.count ?? 0} 個用路人`, important: true };
    case "stop_sign_pass":
      return { ...base, category: "control", label: event.all_way_stop_id ? "All-way stop" : "Stop sign cleared",
        detail: `${ids[0] ?? ""}${event.all_way_stop_id ? `　${event.all_way_stop_id}` : ""}`, important: false };
    case "signal_pass":
      if (event.entry_source === "right_turn_on_red") return { ...base, category: "control", label: "Permitted right on red",
        detail: [...ids, ...movementIds, event.signal_group_id].filter(Boolean).join("・"), important: true };
      return { ...base, category: "control", label: event.signal_state?.startsWith("flashing") ? `閃光號誌通過（${event.signal_state === "flashing_red" ? "Flashing red" : "Flashing amber"}）`
        : event.signal_state === "permissive_green" ? "Permissive signal" : "Passed signal",
        detail: `${ids[0] ?? ""}${event.signal_state === "permissive_green" && event.signal_group_id ? `　${event.signal_group_id}` : ""}`, important: false };
    case "junction_stop":
      return { ...base, category: "control", label: "Yield at junction", detail: `${ids[0] ?? ""}${event.junction_id ? `　${event.junction_id}` : ""}`, important: false };
    case "junction_pass":
      return { ...base, category: "control", label: event.control_mode === "congestion_alternation" ? "Alternating flow" : "Crossed junction",
        detail: `${ids[0] ?? ""}${event.junction_id ? `　${event.junction_id}` : ""}`, important: event.control_mode === "congestion_alternation" };
    case "roadside_stop_cleared": {
      const obstruction = event.roadside_stop_kind === "obstruction";
      return { ...base, category: "control", label: obstruction ? "Obstacle cleared" : "Parked vehicle left",
        detail: `${ids[0] ?? event.roadside_stop_id ?? ""}${event.lane_id ? `　${event.lane_id}` : ""}`, important: obstruction };
    }
    case "near_miss":
      return { ...base, category: "collision", label: `險撞・TTC ${Number(event.ttc_s ?? 0).toFixed(1)} s`, detail: ids.join(" → "), important: false };
    case "scripted_brake":
      return { ...base, category: "control", label: "Scripted hard braking", detail: ids[0] ?? "", important: true };
    case "wreck_cleared":
      return { ...base, category: "collision", label: "Crash cleared", marker: "cleared", detail: ids.join("、"), important: true };
    case "red_light_violation":
      return { ...base, category: "control", label: "Red light violation", detail: ids[0] ?? "", important: true };
    // Pedestrian red entries (research/corridor-crossings.mjs): stepping off the kerb on red, then the first step into
    // a conflict band with a vehicle movement.
    case "pedestrian_signal_violation":
      return { ...base, category: "control", label: "Pedestrian red light violation",
        detail: `${ids[0] ?? ""}　${event.crosswalk_id ?? ""}${event.signal_group_id ? `　${event.signal_group_id}` : ""}${event.signal_state ? ` ${event.signal_state}` : ""}`,
        important: true };
    case "pedestrian_conflict_entry":
      return { ...base, category: "control", label: "Pedestrian in conflict area",
        detail: `${ids[0] ?? ""}　${event.crosswalk_id ?? ""}${event.movement_ids?.length ? `　動線 ${event.movement_ids.join("、")}` : ""}`, important: true };
    // G32 AV interaction (closed_loop.interaction, native/core/world/README.md): `agent_id` is the driver, `other_id` the hazard.
    case "interaction_intrusion":
      return { ...base, category: "swerve", label: "Predicted intrusion",
        detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`
          + (Number.isFinite(event.predicted_intrusion_m) ? `　預測侵入 ${event.predicted_intrusion_m.toFixed(2)} m` : "")
          + (Number.isFinite(event.inward_speed_mps) ? `　向內 ${event.inward_speed_mps.toFixed(2)} m/s` : ""), important: true };
    case "interaction_perceived":
      return { ...base, category: "control", label: "Driver reacted",
        detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`, important: true };
    case "interaction_sidestep":
      return { ...base, category: "swerve", label: "Evasive move", detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`, important: true };
    case "spawn":
    case "despawn":
    case "arrival_requested":
    case "exit":
      return { ...base, category: "flow", label: { spawn: "Arrival", despawn: "Departure", arrival_requested: "Demand", exit: "Departure" }[event.type],
        detail: `${ids[0] ?? ""}${event.end_lane_id ? `　經 ${event.end_lane_id}` : ""}`
          + (event.reason && event.reason !== "route_completed" && event.type === "despawn" ?
            `　${event.reason === "minor_contact_cleared" ? "Minor crash removal" : event.reason === "removed_by_recovery" ? "Incident removal" : event.reason}` : ""), important: false };
    default:
      // G27 R28: in "off" runs a vehicle that cannot stop records a typed overrun (`<reason>_overrun`, research/corridor-overrun.mjs) in place of
      // safety_brake, which only "pre-g27" streams carry.
      if (/_overrun$/.test(event.type ?? "")) return { ...base, category: "control", label: `停不下（含越線）${WAIT_LABELS[event.reason] ? `（${WAIT_LABELS[event.reason]}）` : ""}`,
        detail: `${ids[0] ?? ""}${event.reason && !WAIT_LABELS[event.reason] ? `　${event.reason}` : ""}`, important: true };
      return { ...base, category: "other", label: PLAIN_EVENTS[event.type] ?? event.type ?? "Event", detail: ids.join("、"), important: false };
  }
}

// Where an event happened, for focus and markers: its own position, then the agents or objects it names, then
// the map feature it refers to (crossing, surface patch, lane, single-lane section, sensor).
export function eventActor(observation, id) {
  if (!id) return null;
  const object = id.startsWith("object:");
  const rows = object ? observation?.objects ?? observation?.physics_objects : observation?.agents;
  return rows?.find(item => item.id === (object ? id.slice(7) : id) && item.valid !== false && Array.isArray(item.position_m)) ?? null;
}

export function eventMovementPath(scene, id) {
  if (!id) return null;
  const path = scene?.map?.movements?.find(item => item.id === id)?.path_m;
  return path?.length ? path : null;
}

const eventPoint = p => Array.isArray(p) ? [p[0], p[1], p[2] ?? 0] : null;
// Arc-length point of a polyline. Its middle vertex need not be near its middle by distance.
const eventPointAlong = (line, s) => !line?.length ? null : line.length === 1 ? eventPoint(line[0])
  : eventPoint(poseAlong(line, s ?? polylineLength(line) / 2).position);

export function matchesEventSearch(event, query) {
  if (!query) return true;
  const searchable = [event.label, event.detail, event.raw?.type, event.raw?.reason, ...(event.ids ?? []),
    ...(event.movementIds ?? [])].join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(term => searchable.includes(term));
}

export function resolveEventFocus(event, scene, observation, { actorId, movementId } = {}) {
  const selectedId = movementId ? null : actorId ?? event.ids?.find(id => eventActor(observation, id)) ?? event.ids?.[0] ?? null;
  const actor = eventActor(observation, selectedId);
  const movementPath = movementId ? eventMovementPath(scene, movementId) : null;
  const position = movementId ? eventPointAlong(movementPath)
    : (actorId ? eventPoint(actor?.position_m) : null) ??
      resolveEventPosition(event, scene, observation) ?? eventPoint(actor?.position_m);
  return { actorId: selectedId, actorPresent: !!actor, waitReason: actor?.wait_reason, movementPath, position };
}

export function resolveEventPosition(described, scene, observation) {
  if (described.position) return eventPoint(described.position);
  const event = described.raw ?? {};
  const map = scene?.map ?? {};
  for (const id of described.ids ?? []) {
    const body = eventActor(observation, id);
    if (body) return eventPoint(body.position_m);
  }
  const movementMid = id => eventPointAlong(eventMovementPath(scene, id));
  if (event.crossing_id) {
    const crossing = map.rail_crossings?.find(item => item.id === event.crossing_id);
    const path = eventMovementPath(scene, crossing?.movement_ids?.[0]);
    if (path?.length) return eventPoint(path[0]);
  }
  if (event.crosswalk_id) {
    const crossing = map.crosswalks?.find(item => item.id === event.crosswalk_id);
    const line = crossing?.path_m ?? crossing?.polygon_m;
    if (line?.length) return eventPointAlong(line);
  }
  if (event.patch_id) {
    const patch = observation?.surface_patches?.find(item => item.id === event.patch_id);
    if (patch) return patch.min_m.map((value, axis) => (value + patch.max_m[axis]) / 2);
  }
  const laneIds = [...(described.laneIds ?? []), event.lane_id, ...(event.blocked_lane_ids ?? [])].filter(Boolean);
  for (const id of laneIds) {
    const line = map.lanes?.find(item => item.id === id)?.centerline_m;
    if (line?.length) return eventPointAlong(line);
  }
  if (event.section_id) {
    const section = map.single_lane_sections?.find(item => item.id === event.section_id);
    const mid = movementMid(event.movement_id ?? section?.movement_ids?.[0]);
    if (mid) return mid;
  }
  const zoneId = event.zone_id ?? map.lane_change_restrictions?.find(item => item.id === event.restriction_id)?.zone_id;
  const zone = zoneId && map.lane_change_zones?.find(item => item.id === zoneId);
  const zoneLine = zone && map.lanes?.find(item => item.id === zone.source_lane_id)?.centerline_m;
  if (zoneLine?.length) {
    const range = zone.source_s_m;
    // source_s_m is either [start, end] or the full station list of the zone.
    return eventPointAlong(zoneLine, Array.isArray(range) && range.length ? (range[0] + range[range.length - 1]) / 2 : undefined);
  }
  for (const id of described.movementIds ?? []) {
    const position = movementMid(id);
    if (position) return position;
  }
  if (event.sensor_id) return eventPoint(scene?.range_sensors?.sensors?.find(item => item.id === event.sensor_id)?.position_m);
  return null;
}

// Radars and lidars report silently: a lost target is just an empty detection list. Turn changes in the
// per-sensor return count into events, so a rain dropout shows up in the event list.
export class SensorWatch {
  constructor() { this.counts = new Map(); this.statuses = new Map(); this.sight = new Map(); }
  update(observation, tick) {
    const out = [];
    for (const measurement of observation?.range_measurements ?? []) {
      // A mount that becomes damaged (or recovers) is reported once, for any sensor type.
      const { sensor_id, mount_agent_id } = measurement;
      const capture = measurement.tick ?? tick;
      const available = measurement.available_tick ?? tick;
      const timing = { sensor_id, capture_tick: capture, available_tick: available };
      const latency = capture === available ? "" : `・第 ${capture} 步取樣，第 ${available} 步送達`;
      const status = measurement.status ?? null;
      const was = this.statuses.get(sensor_id);
      this.statuses.set(sensor_id, status);
      if ((status === "mount_damaged" && was !== status) || (was === "mount_damaged" && !status)) {
        out.push({ tick, ids: mount_agent_id ? [mount_agent_id] : [],
          raw: { type: status === "mount_damaged" ? "sensor_mount_damaged" : "sensor_mount_restored", ...timing },
          position: null, category: status === "mount_damaged" ? "collision" : "control",
          label: status === "mount_damaged" ? `${measurement.type === "lidar" ? "LiDAR" : "Radar"}支架受損` : "Sensor restored",
          detail: `${sensor_id}${latency}`, important: status === "mount_damaged" });
      }
      if (status === "mount_damaged" || status === "mount_unavailable") {
        this.counts.delete(sensor_id);
        continue;
      }
      // Radar only: lidar returns come and go with every passing vehicle.
      if (measurement.type !== "radar") continue;
      const list = measurement.detections;
      if (!Array.isArray(list)) continue;
      const count = list.filter(hit => hit?.return_kind !== "rain_clutter").length;
      const before = this.counts.get(sensor_id);
      this.counts.set(sensor_id, count);
      if (before === undefined || (before > 0) === (count > 0)) continue;
      const ambient = capture === tick ? observation.weather?.ambient?.condition : null;
      out.push({ tick, ids: mount_agent_id ? [mount_agent_id] : [], raw: { type: count ? "sensor_target_regained" : "sensor_target_lost", ...timing },
        position: null, category: "control", label: count ? "Radar acquired" : "Radar lost target",
        detail: `${sensor_id}${latency}${ambient && ambient !== "clear" ? `　${ambient}` : ""}`, important: !count });
    }
    // Driver line of sight: report when a target becomes visible or stops being visible (fog, blockers, view cone).
    // Unavailable observers or targets (not yet spawned, cleared) are not changes of sight.
    for (const view of observation?.driver_visibility ?? []) {
      if (view.status !== "ok") continue;
      for (const target of view.targets ?? []) {
        if (target.status === "target_unavailable") continue;
        const key = `${view.observer_id}|${target.target_id}`;
        const visible = target.status === "visible";
        const before = this.sight.get(key);
        this.sight.set(key, visible);
        if (before === undefined || before === visible) continue;
        out.push({ tick, ids: [view.agent_id, target.target_id].filter(Boolean), raw: { type: visible ? "sight_regained" : "sight_lost", ...target },
          position: null, category: "control", label: visible ? "Target visible" : `視線${VISIBILITY_STATUS[target.status] ?? target.status}`,
          detail: `${view.agent_id ?? view.observer_id} → ${target.target_id}${target.blocker_ids?.length ? `　遮蔽 ${target.blocker_ids.join("、")}` : ""}`,
          important: !visible });
      }
    }
    return out;
  }
}

export const EVENT_COLORS ={ collision: "#ff4b3a", swerve: "#4fc3d9", meeting: "#b08ae0", control: "#e0b65a", flow: "#8c968f", other: "#c8c3b4" };

// Positions of lidar returns and radar detections in world coordinates (static sensors and posed measurements).
export function measurementPoints(scene, observation) {
  const sensors = new Map((scene?.range_sensors?.sensors ?? []).map(sensor => [sensor.id, sensor]));
  const points = [];
  for (const measurement of observation?.range_measurements ?? []) {
    if (measurement.status === "mount_unavailable") continue;
    let toWorld = null;
    if (measurement.pose?.position_m && measurement.pose?.basis_enu) {
      const { position_m: origin, basis_enu: [f, l, u] } = measurement.pose;
      toWorld = ([x, y, z]) => origin.map((value, i) => value + x * f[i] + y * l[i] + z * u[i]);
    } else {
      const sensor = sensors.get(measurement.sensor_id);
      if (sensor?.position_m && Number.isFinite(sensor.yaw_rad)) {
        const cos = Math.cos(sensor.yaw_rad);
        const sin = Math.sin(sensor.yaw_rad);
        const [e, n, u] = sensor.position_m;
        toWorld = ([x, y, z]) => [e + cos * x - sin * y, n + sin * x + cos * y, u + z];
      }
    }
    if (!toWorld) continue;
    const lidar = measurement.type === "lidar";
    for (const reading of (lidar ? measurement.points : measurement.detections) ?? []) {
      let local = reading.position_m;
      if (!lidar && Number.isFinite(reading.range_m)) {
        const horizontal = reading.range_m * Math.cos(reading.elevation_rad ?? 0);
        local = [horizontal * Math.cos(reading.azimuth_rad ?? 0), horizontal * Math.sin(reading.azimuth_rad ?? 0), reading.range_m * Math.sin(reading.elevation_rad ?? 0)];
      }
      if (Array.isArray(local)) points.push({ type: measurement.type, position: toWorld(local) });
    }
  }
  return points;
}
