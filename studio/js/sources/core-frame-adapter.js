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

// Rows of `riders` (T5b, the core's real shape, the one of physics/native-world.js riders()): { id: "<bike>-rider", type: "pedestrian",
// source_vehicle_id, rider_role, outcome, phase: airborne | sliding | rest, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, ... }.
// Only riders who left the bike have a row. The rider is its own pedestrian agent (lying at rest, as sandbox.js shows it) and the
// motorcycle it came from is flagged rider_separated. Rows without a string id are ignored.
function riderAgents(riders) {
  const separated = new Set(), agents = [];
  for (const row of Array.isArray(riders) ? riders : []) {
    if (!row || typeof row !== "object" || typeof row.id !== "string") continue;
    if (typeof row.source_vehicle_id === "string") separated.add(row.source_vehicle_id);
    const { outcome, ...rest } = row;
    const agent = { ...rest, valid: true, rider_outcome: outcome, lateral_offset_m: 0 };
    agent.speed = agent.speed_mps = speedOf(agent);
    if (row.phase === "rest") agent.body_bounds_m = LYING_BOUNDS;
    agents.push(agent);
  }
  return { separated, agents };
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
  const { separated, agents: riderRows } = riderAgents(riders);
  const bodies = new Map((Array.isArray(ragdolls) ? ragdolls : []).filter(row => typeof row?.id === "string").map(row => [row.id, row]));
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
    if (separated.has(row.id)) agent.rider_separated = true;
    if (bodies.has(row.id)) agent.ragdoll = bodies.get(row.id); // a struck pedestrian: the five joint points (T5b); the body shape is drawn from them
    return agent;
  }).filter(Boolean);
  return adapted.concat(riderRows);
}
