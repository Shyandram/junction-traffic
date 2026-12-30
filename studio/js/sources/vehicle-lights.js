// Display state only: which lamps a vehicle would have on, decided from what the frame already says. Nothing here reaches the core.
//   indicator  "left" | "right" | "hazard" | null
//   beacon     "police" | "red" | "blue" | "amber" | null
// In Britain the blue lamp is kept for emergency vehicles (SI 1989/1796, reg. 16); theirs are drawn blue on both sides.
// Chicago's police bars are blue in the photos the US police car was made from; other US services keep the red light spill.
// The turn ahead needs the core's `route_ahead` and `lane_change_target` (manifest closed_loop.vehicle_lights or the CLI's
// --vehicle-lights); without them only the manoeuvres in progress are signalled.
import { countryOf } from "../render/signal-styles.js";
import { countryData } from "../countries/index.js";

// Taiwan 道路交通安全規則 art. 102(4)(5): signal 30 m before the junction. Japan's Cabinet Order art. 21 says the same; California
// Vehicle Code 22108 says 100 ft. Britain and Australia give no distance: 30 m is assumed there.
export const SIGNAL_BEFORE_M = 30;
export const FLASH_HZ = 1.5;   // UN R48 6.5.9: 90 ± 30 flashes a minute
export const BEACON_HZ = 2;    // assumed: no source found for the pattern; the two banks take turns

const EMERGENCY = new Set(["police", "ambulance", "fire_engine", "engineering_rescue", "hazmat_response"]);
const WORKING = new Set(["tow_truck", "road_maintenance"]);
export const TWO_WHEELS = new Set(["motorcycle", "bicycle", "e_scooter"]);

const hash = text => { let value = 2166136261; for (const c of String(text)) value = Math.imul(value ^ c.codePointAt(0), 16777619); return value >>> 0; };
const cycle = (id, timeNs, hz) => ((timeNs ?? 0) * 1e-9 * hz + hash(id) % 1000 / 1000) % 1;
export const blinkOn = (id, timeNs) => cycle(id, timeNs, FLASH_HZ) < 0.5;
// [left bank lit, right bank lit]
export const beaconBanks = (id, timeNs) => { const left = cycle(id, timeNs, BEACON_HZ) < 0.5; return [left, !left]; };

const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const startHeading = line => heading(line[0], line[1]);
const endHeading = line => heading(line.at(-2), line.at(-1));
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const length = line => line.reduce((sum, p, i) => i ? sum + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) : 0, 0);
const TURN_RAD = Math.PI / 4;   // a smaller bend of a movement is the road's own shape, not a turn

const indexes = new WeakMap();
function indexOf(map) {
  let index = indexes.get(map);
  if (index) return index;
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  const movements = new Map((map.movements ?? []).map(movement => [movement.id, movement]));
  const next = new Map(), previous = new Map();
  const link = (from, to) => {
    (next.get(from) ?? next.set(from, []).get(from)).push(to);
    (previous.get(to) ?? previous.set(to, []).get(to)).push(from);
  };
  for (const movement of movements.values()) link(movement.from_lane_id, movement.to_lane_id);
  for (const lane of lanes.values()) for (const to of lane.successors ?? []) link(lane.id, to);
  const left = map.import_metadata?.driving_side === "left";
  index = { lanes, movements, next, previous, curb: left ? "left" : "right", other: left ? "right" : "left",
    country: map.import_metadata?.country_code ?? countryOf(map) };
  indexes.set(map, index);
  return index;
}

const onRing = (index, id) => index.lanes.get(id)?.source_junction === "roundabout";

// The side a change of heading turns to; a U-turn is made to the offside.
function sideOf(index, delta, atLeast = TURN_RAD) {
  if (Math.abs(delta) > Math.PI * 0.85) return index.other;
  return Math.abs(delta) < atLeast ? null : delta > 0 ? "left" : "right";
}

function turnSide(index, movement) {
  if (movement.turn === "left" || movement.turn === "right") return movement.turn;
  const from = index.lanes.get(movement.from_lane_id)?.centerline_m, to = index.lanes.get(movement.to_lane_id)?.centerline_m;
  if (from?.length > 1 && to?.length > 1) return sideOf(index, wrap(startHeading(to) - endHeading(from)));
  const path = movement.path_m;
  return path?.length > 1 ? sideOf(index, wrap(endHeading(path) - startHeading(path))) : null;
}

// How far before a roundabout exit its signal starts: from the exit before it (Highway Code 186, Japan's Cabinet Order art. 21;
// assumed for Taiwan, whose rules say nothing of roundabouts, and elsewhere).
function sincePreviousExit(index, laneId) {
  let distance = length(index.lanes.get(laneId)?.centerline_m ?? []);
  const seen = new Set([laneId]);
  for (let at = laneId; ;) {
    const before = (index.previous.get(at) ?? []).find(id => onRing(index, id) && !seen.has(id));
    if (!before || (index.next.get(before) ?? []).some(id => !onRing(index, id))) return distance;
    seen.add(before);
    distance += length(index.lanes.get(before).centerline_m ?? []);
    at = before;
  }
}

// Britain (Highway Code 186) and Australia (Road Rules 112, 113) also signal on the way in: the nearside for an exit to that
// side, the offside for one past straight on.
function approachSide(index, entry, exit) {
  // AU (Road Rules 112, 113) has no country file yet.
  if (!countryData(index.country).signalsOnApproach && index.country !== "AU") return null;
  const from = index.lanes.get(entry.from_lane_id)?.centerline_m, to = index.lanes.get(exit.to_lane_id)?.centerline_m;
  return from?.length > 1 && to?.length > 1 ? sideOf(index, wrap(startHeading(to) - endHeading(from))) : null;
}

function routeSignal(index, agent) {
  const current = index.movements.get(agent.movement_id);
  if (current) {
    const fromRing = onRing(index, current.from_lane_id), toRing = onRing(index, current.to_lane_id);
    if (fromRing && !toRing) return index.curb;
    if (!fromRing && !toRing) { const side = turnSide(index, current); if (side) return side; }
  }
  const ahead = agent.route_ahead ?? [];
  for (const step of ahead) {
    const movement = index.movements.get(step.movement_id);
    if (!movement) continue;
    const fromRing = onRing(index, movement.from_lane_id), toRing = onRing(index, movement.to_lane_id);
    if (fromRing && !toRing) {
      if (step.in_m <= sincePreviousExit(index, movement.from_lane_id)) return index.curb;
    } else if (!fromRing && toRing && step.in_m <= SIGNAL_BEFORE_M) {
      const exit = ahead.map(row => index.movements.get(row.movement_id))
        .find(row => row && onRing(index, row.from_lane_id) && !onRing(index, row.to_lane_id));
      const side = exit && approachSide(index, movement, exit);
      if (side) return side;
    } else if (!fromRing && !toRing && step.in_m <= SIGNAL_BEFORE_M) {
      const side = turnSide(index, movement);
      if (side) return side;
    }
  }
  return null;
}

// Signed distance from a point to a lane, seen along the lane: positive when the lane lies to the left.
function offsetTo(line, [x, y]) {
  let best = Infinity, side = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    const px = ax + dx * t, py = ay + dy * t, d = Math.hypot(x - px, y - py);
    // lane direction × (vehicle → lane)
    if (d < best) { best = d; side = Math.sign(dx * (py - y) - dy * (px - x)); }
  }
  return side * best;
}

// The side of the lane a vehicle is changing into, seen along that lane (the heading already turns into the change). A change
// under way names its zone, and the side is that of the target from the lane left, however far across the vehicle is.
export function laneSide(map, agent, laneId) {
  const lanes = indexOf(map).lanes, line = lanes.get(laneId)?.centerline_m;
  if (!line || line.length < 2) return null;
  const zone = agent.lane_change && map.lane_change_zones?.find(row => row.id === agent.lane_change.zone_id);
  const source = lanes.get(zone?.source_lane_id)?.centerline_m;
  const across = offsetTo(line, agent.position_m) - (source?.length > 1 ? offsetTo(source, agent.position_m) : 0);
  return Math.abs(across) > 0.15 ? across > 0 ? "left" : "right" : null;
}

// A vehicle that has broken down, can no longer drive after a crash, or stands in the road as an obstruction. A crashed one is
// assumed to keep its electrics; a motorcycle is assumed to have no hazard switch in use.
const broken = agent => !TWO_WHEELS.has(agent.type) &&
  Boolean(agent.vehicle_failure || agent.damage?.disabled || agent.roadside_stop_kind === "obstruction");

// The core's reported signal decides where the scene has emergency response; elsewhere a vehicle sent to an incident is lit.
// One that merely has the role, or looks the part, is simply driving.
function beaconOf(agent, signals, towing, country) {
  if (EMERGENCY.has(agent.response_role)) {
    const row = signals?.find(signal => signal.agent_id === agent.id);
    const on = signals ? row?.active && row.lights : agent.response_to;
    const { beacon } = countryData(country), police = agent.response_role === "police";
    return on ? beacon.any ?? (police ? beacon.police ?? "police" : "red") : null;
  }
  return WORKING.has(agent.response_role) && (agent.response_to || towing.has(agent.id)) ? "amber" : null;
}

export function signalVehicles(observation, map) {
  const agents = observation?.agents;
  if (!agents) return observation;
  const index = map?.lanes ? indexOf(map) : null;
  const towing = new Set(agents.map(agent => agent.tow_vehicle_id).filter(Boolean));
  for (const agent of agents) {
    if (agent.type === "pedestrian" || agent.type === "bicycle") continue;
    agent.beacon = beaconOf(agent, observation.emergency_signals, towing, index?.country);
    if (broken(agent)) { agent.indicator = "hazard"; continue; }
    if (!index) continue;
    const target = agent.lane_change?.target_lane_id ?? agent.lane_change_target;
    const side = (target && laneSide(map, agent, target)) || routeSignal(index, agent);
    if (side) agent.indicator = side;
  }
  return observation;
}
