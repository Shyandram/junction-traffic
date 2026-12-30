// Core frame -> display agents (v0.6 T4). A core frame is protocol-1 JSON: its agent rows already carry position, yaw, size, velocity,
// physics_state, damage and wait_reason, which the renderer reads directly. What the sandbox's 13-field packed agent adds on top
// (register K-65: position, yaw, size, pitch, roll, speed, lateral offset and the flag word) is rebuilt here from the row and from
// the events of the same frame, so the renderer sees the same agent shape from either engine. Nothing is run here and nothing
// from studio/sandbox/engine.js is imported. Unknown optional fields ride along untouched (Review Focus 2).
import { LYING_BOUNDS } from "../../sandbox/rider.js"; // K-66, the same value as sandbox.js
import { speedOf } from "./common.js";

const ZONES = ["front", "rear", "left", "right"];

// Core `damage` = { front, rear, left, right (0..1 ratios), crush_m: { zone: metres }, disabled, severity, max_delta_v_mps }.
// The display shape is what sandbox.js decodeDamage produces: zone depths in metres, `crush_m` and `disabled`. The ratios are kept
// under `ratio` and `severity` stays, so the inspector and the renderer's own ratio fallback still work. Absent: null, never a throw.
export function decodeCoreDamage(damage) {
  if (!damage || typeof damage !== "object") return null;
  const crush = damage.crush_m && typeof damage.crush_m === "object" ? damage.crush_m : null;
  const out = { ...damage, disabled: damage.disabled === true };
  if (crush) {
    out.ratio = Object.fromEntries(ZONES.map(zone => [zone, Number.isFinite(damage[zone]) ? damage[zone] : 0]));
    out.crush_m = Object.fromEntries(ZONES.map(zone => [zone, Number.isFinite(crush[zone]) ? crush[zone] : 0]));
    for (const zone of ZONES) out[zone] = out.crush_m[zone];
  }
  return out;
}

const idsOf = list => (Array.isArray(list) ? list : []).filter(id => typeof id === "string");

// Interface to the renderer for crash_physics.bodies = "articulated-v1": a thrown rider (its own agent) and a struck pedestrian carry
// `joints`, one per BODY_JOINTS in this order: { name, position_m: [x, y, z] world, quaternion: [w, x, y, z] }. A joint is where the
// segment hangs (pelvis: midpoint of the hips) and its orientation is that segment's: identity is standing, facing +x, y to the left.
export const BODY_JOINTS = Object.freeze(["pelvis", "waist", "neck", "shoulder_l", "elbow_l", "shoulder_r", "elbow_r", "hip_l", "knee_l",
  "ankle_l", "hip_r", "knee_r", "ankle_r", "wrist_l", "wrist_r"]);
export function namedJoints(rows) {
  if (!Array.isArray(rows) || rows.length !== BODY_JOINTS.length) return null;
  return rows.map((row, i) => ({ name: BODY_JOINTS[i], position_m: row.slice(0, 3), quaternion: row.slice(3, 7) }));
}

// A jointed body that lies down is bounded so that the display does not stand it up: the renderer lays a pedestrian figure along its
// forward axis when body_bounds_m is lower than 0.6 of its height. Forward is feet to head; the crown is the head length beyond the
// neck (de Leva 1996, male, at 1.772 m); the padding stands for the limbs' thickness (assumed).
const HEAD_M = 0.2429, REFERENCE_HEIGHT_M = 1.772, LIMB_PAD_M = 0.1;
function boundLying(agent, joints) {
  const height = agent.height_m ?? 1.7, [w, x, y, z] = joints[2].quaternion, crown = HEAD_M * height / REFERENCE_HEIGHT_M;
  const up = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  const points = joints.map(joint => joint.position_m).concat([joints[2].position_m.map((value, axis) => value + up[axis] * crown)]);
  const spread = values => [Math.min(...values) - LIMB_PAD_M, Math.max(...values) + LIMB_PAD_M];
  const [low, high] = spread(points.map(point => point[2] - agent.position_m[2]));
  if (high - low >= 0.6 * height) return;
  const yaw = Math.atan2(joints[2].position_m[1] - joints[0].position_m[1], joints[2].position_m[0] - joints[0].position_m[0]);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const local = points.map(([px, py]) => [px - agent.position_m[0], py - agent.position_m[1]]);
  const [back, front] = spread(local.map(([dx, dy]) => c * dx + s * dy)), [right, left] = spread(local.map(([dx, dy]) => c * dy - s * dx));
  agent.yaw_rad = yaw;
  agent.body_bounds_m = { min: [back, right, low], max: [front, left, high] };
}

// Rows of `riders` (T5b, the core's real shape, the one of physics/native-world.js riders()): { id: "<bike>-rider", type: "pedestrian",
// source_vehicle_id, rider_role, outcome, phase: airborne | sliding | rest, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, ... }.
// Only riders who left the bike have a row. The rider is its own pedestrian agent (lying at rest, as sandbox.js shows it) and the
// motorcycle it came from is flagged rider_separated. Rows without a string id are ignored.
function riderAgents(riders) {
  const separated = new Set(), jointed = new Set(), agents = [];
  for (const row of Array.isArray(riders) ? riders : []) {
    if (!row || typeof row !== "object" || typeof row.id !== "string") continue;
    if (typeof row.source_vehicle_id === "string") separated.add(row.source_vehicle_id);
    const { outcome, ...rest } = row;
    const agent = { ...rest, valid: true, rider_outcome: outcome, lateral_offset_m: 0 };
    const joints = namedJoints(row.joints);
    if (joints) {
      agent.joints = joints;
      boundLying(agent, joints);
      jointed.add(row.source_vehicle_id);
    }
    agent.speed = agent.speed_mps = speedOf(agent);
    if (row.phase === "rest" && !joints) agent.body_bounds_m = LYING_BOUNDS;
    agents.push(agent);
  }
  return { separated, jointed, agents };
}

// The one path by which live sessions and replays take `riders` and `ragdolls` into their agents: a motorcycle whose rider has a row
// is flagged rider_separated (drawn without the seated figure), the rider is its own agent, and bodies carry their joints. Per frame,
// with no memory, so seeking backwards needs nothing.
export function attachBodies(agents, { riders = null, ragdolls = null } = {}) {
  const { separated, jointed, agents: riderRows } = riderAgents(riders);
  const bodies = new Map((Array.isArray(ragdolls) ? ragdolls : []).filter(row => typeof row?.id === "string").map(row => [row.id, row]));
  if (!separated.size && !bodies.size && !riderRows.length) return agents;
  const present = new Set(agents.map(agent => agent.id));
  const attached = agents.map(agent => {
    if (!separated.has(agent.id) && !bodies.has(agent.id)) return agent;
    const out = { ...agent };
    if (separated.has(agent.id)) out.rider_separated = true;
    if (jointed.has(agent.id)) out.bike_body = true; // articulated-v1: the motorcycle is a body of its own, falling as one
    const row = bodies.get(agent.id);
    if (row) {
      out.ragdoll = row; // a struck pedestrian: joints (articulated-v1) or the five points of the older ragdoll
      const joints = namedJoints(row.joints);
      if (joints) {
        out.joints = joints;
        boundLying(out, joints);
      }
    }
    return out;
  });
  return attached.concat(riderRows.filter(rider => !present.has(rider.id)));
}

// `events` are the frame's events (core frames keep them next to `observation`, not inside it).
export function adaptCoreFrame(observation, { scene = null, riders = null, ragdolls = null, events = null } = {}) {
  void scene;
  const rows = Array.isArray(observation?.agents) ? observation.agents : [];
  const contacting = new Set(), braking = new Set(), motion = new Map();
  for (const event of events ?? observation?.events ?? []) {
    if (!event || typeof event !== "object") continue;
    if (event.type === "contact") for (const id of idsOf(event.agent_ids)) contacting.add(id);
    else if (event.type === "safety_brake" && typeof event.agent_id === "string") braking.add(event.agent_id);
    else if (event.type === "vehicle_physics_motion" && typeof event.agent_id === "string") motion.set(event.agent_id, event);
  }
  const adapted = rows.map(row => {
    if (!row || typeof row !== "object") return null;
    const agent = { ...row };
    agent.lateral_offset_m = Number.isFinite(row.lateral_offset_m) ? row.lateral_offset_m : 0;
    // A crashed vehicle's display body: the vehicle_physics_motion snapshot of this frame fills what the row lacks.
    const snapshot = motion.get(row.id);
    if (snapshot) {
      agent.physics_state ??= "moving";
      if (!Array.isArray(agent.position_m) && Array.isArray(snapshot.position_m)) agent.position_m = [...snapshot.position_m];
      if (!Array.isArray(agent.velocity_mps) && Array.isArray(snapshot.velocity_mps)) {
        agent.velocity_mps = [...snapshot.velocity_mps];
      }
      if (!Array.isArray(agent.blocked_lane_ids) && Array.isArray(snapshot.blocked_lane_ids)) agent.blocked_lane_ids = [...snapshot.blocked_lane_ids];
    }
    agent.speed = agent.speed_mps = speedOf(agent);
    agent.contact = contacting.has(row.id) || row.behavior === "collided";
    if (agent.contact && !agent.behavior) agent.behavior = "collided";
    if (braking.has(row.id)) agent.brake = true; // else left unset: common.js derives it from the speed change
    agent.waiting = (row.wait_reason ?? null) !== null;
    agent.wait_reason = row.wait_reason ?? null; // the core's own string, passed through unchanged
    agent.distracted = row.distracted === true;
    agent.aggressive = row.aggressive === true;
    agent.maneuver = row.maneuver ?? null;
    agent.damage = decodeCoreDamage(row.damage);
    return agent;
  }).filter(Boolean);
  return attachBodies(adapted, { riders, ragdolls });
}
