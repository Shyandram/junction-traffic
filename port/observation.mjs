// junction-av-v1 observation (spec §5.3, docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md). Ground truth from one
// core frame and the policy rows that describe the same world state. Poses are given in world ENU and in the ego frame
// (forward, left, up; the vehicle-mount convention of docs/scenario-step-v0.md). Pure: it never writes to its inputs.

const clone = value => (value === undefined ? undefined : structuredClone(value));
const defined = entries => Object.fromEntries(entries.filter(([, value]) => value !== undefined));

// World ENU vector into the ego frame. Yaw only: corridor agents report no roll, and the pitch they may report is ignored here.
function toEgoFrame([x, y, z], yaw) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  return [cos * x + sin * y, -sin * x + cos * y, z];
}
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const minus = (a, b) => a.map((value, axis) => value - b[axis]);

// Fields an agent row may carry beyond its pose (research/corridor-world.mjs snapshot; physics actors add physics_state).
const AGENT_DETAIL_KEYS = ["lane_id", "movement_id", "from_lane_id", "to_lane_id", "s_m", "lane_change", "wait_reason",
  "physics_state", "damage", "waiting_area_id", "lateral_offset_m", "required_lane_change_zone_id", "vehicle_failure"];

function agentBody(agent) {
  return defined([["id", agent.id], ["type", agent.type], ["length_m", agent.length_m], ["width_m", agent.width_m],
    ["height_m", agent.height_m], ["position_m", [...agent.position_m]], ["yaw_rad", agent.yaw_rad],
    ["velocity_mps", [...agent.velocity_mps]], ...AGENT_DETAIL_KEYS.map(key => [key, clone(agent[key])])]);
}

// The ego: its observation row plus the progress fields of its policy row. Acceleration is the core's applied value for the
// tick; the corridor reports no yaw rate, so yaw_rate_rps is null rather than a finite difference made up here. Task 10 (lateral
// control): lateral_offset_m is the body-centre offset from the route lane's centreline, positive to the left (0 when the ego has no
// lateral state, as always in the JS world), and heading_rad is the body heading in world ENU, the same value as yaw_rad, so that a
// planner steering with lateral_target_m reads both without knowing the core's field names.
function egoBlock(agent, row, applied) {
  if (!agent) return null;
  return { ...agentBody(agent), lateral_offset_m: agent.lateral_offset_m ?? 0, heading_rad: agent.yaw_rad, speed_mps: Math.hypot(...agent.velocity_mps),
    acceleration_mps2: applied?.acceleration_mps2 ?? null, yaw_rate_rps: null,
    route_s_m: row?.route_s_m ?? null, remaining_route_m: row?.remaining_route_m ?? null };
}

function routeBlock(row) {
  if (!row) return null;
  return { route_lane_ids: [...row.route_lane_ids], destination_lane_id: row.destination_lane_id,
    next_movement_id: row.next_movement_id ?? null, distance_to_movement_m: row.distance_to_movement_m ?? null,
    next_signal_group_id: row.next_signal_group_id ?? null,
    lane_change_options: (row.lane_change_options ?? []).map(option => structuredClone(option)),
    ...(row.target_route_lane_ids && { target_route_lane_ids: [...row.target_route_lane_ids] }),
    cruise_speed_mps: row.cruise_speed_mps, route_s_m: row.route_s_m, remaining_route_m: row.remaining_route_m };
}

// Objects within radiusM of the ego (3D distance between reported positions), nearest first; equal distances are ordered by
// id with a plain code-unit comparison so that the cut at maxObjects is stable (plan Review Focus 3).
function objectsAround(ego, observation, radiusM, maxObjects) {
  if (!ego) return [];
  const others = [...observation.agents, ...(observation.physics_objects ?? [])].filter(agent => agent.id !== ego.id);
  const rows = [];
  for (const agent of others) {
    const offset = minus(agent.position_m, ego.position_m);
    const distance = Math.hypot(...offset);
    if (!(distance <= radiusM)) continue;
    rows.push({ ...agentBody(agent), distance_m: distance, relative: {
      position_m: toEgoFrame(offset, ego.yaw_rad), yaw_rad: wrapAngle(agent.yaw_rad - ego.yaw_rad),
      velocity_mps: toEgoFrame(minus(agent.velocity_mps, ego.velocity_mps), ego.yaw_rad) } });
  }
  rows.sort((a, b) => a.distance_m - b.distance_m || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return rows.slice(0, maxObjects);
}

function weatherBlock(weather) {
  if (!weather) return null;
  return { ambient: clone(weather.ambient) ?? null, volumes: clone(weather.volumes) ?? [] };
}

export function buildObservation({ frame, policyInput, egoId, radiusM, maxObjects }) {
  const { observation } = frame;
  const agent = observation.agents.find(row => row.id === egoId) ?? null;
  const row = policyInput?.vehicles?.find(vehicle => vehicle.agent_id === egoId) ?? null;
  const ego = egoBlock(agent, row, frame.applied_actions?.[egoId]);
  return {
    ego,
    objects: objectsAround(agent, observation, radiusM, maxObjects),
    route: routeBlock(row),
    signals: structuredClone(observation.signals ?? {}),
    ...(observation.signal_faults && { signal_faults: structuredClone(observation.signal_faults) }),
    weather: weatherBlock(observation.weather),
  };
}

// The static map sent at reset (spec §5.3): lane centrelines, movements, stop lines, crosswalks, waiting areas, lane-change
// zones and speed limits, whichever the scenario map has.
const MAP_LISTS = ["stop_lines", "crosswalks", "waiting_areas", "lane_change_zones", "signal_groups"];
export function buildMap(map) {
  const out = {
    lanes: map.lanes.map(lane => defined([["id", lane.id], ["centerline_m", clone(lane.centerline_m)], ["width_m", lane.width_m],
      ["successors", [...(lane.successors ?? [])]], ["allowed_types", clone(lane.allowed_types) ?? null],
      ["speed_limit_mps", lane.speed_limit_mps], ["road_class", lane.road_class]])),
    movements: (map.movements ?? []).map(movement => defined([["id", movement.id],
      ["incoming_lane_id", movement.incoming_lane_id], ["outgoing_lane_id", movement.outgoing_lane_id],
      ["path_m", clone(movement.path_m)], ["speed_limit_mps", movement.speed_limit_mps]])),
  };
  for (const key of MAP_LISTS) if (map[key] !== undefined) out[key] = structuredClone(map[key]);
  return out;
}
