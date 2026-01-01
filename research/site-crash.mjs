import { PhysicsWorld } from "../physics/world.js";
import { SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { corridorPhysicsWorldFrame } from "./corridor-physics-world-frame.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

export function findSiteCrashPlacements(routes, compile) {
  const lanes = new Set(routes.flatMap(route => route.lane_ids));
  const placements = [];
  for (const lane of lanes) {
    const route = compile([lane]);
    const span = route.parts[0]?.segment.spans.find(row => row.end - row.offset >= 24 && Math.abs(row.direction[2]) <= 0.025);
    if (span) placements.push({ lane, offset: span.offset,
      point_m: span.start.map((point, axis) => point + span.direction[axis] * 10) });
  }
  return placements;
}

export function createSiteCrash(scenario, clearanceTicks, { crashLaneId, crashKmh } = {}) {
  const { manifest, map, arrivals } = scenario;
  const placements = findSiteCrashPlacements(manifest.generation.routes, compileRoutes(map));
  const placement = crashLaneId === undefined ? placements[0] : placements.find(row => row.lane === crashLaneId);
  requireValid(placement, crashLaneId ? `Selected lane cannot host this crash: ${crashLaneId}` :
    "Crash requires a nearly level, straight 24 m span on a selected traffic route");
  const { lane, offset } = placement;
  const start = arrivals[0].tick - 1;
  const leadId = "site-crash-lead", rearId = "site-crash-rear";
  const actions = Array.from({ length: manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  const place = (id, front) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: 8,
    entry_front_s_m: offset + front, entry_speed_mps: 0 });
  actions[start - 3].arrivals = [place(leadId, 14)];
  actions[start - 2].arrivals = [place(rearId, 6)];
  Object.assign(manifest.closed_loop, { external_flow: true, boundary_exchange: SYNCHRONOUS_BOUNDARY });
  const traffic = new CorridorWorld();
  let observation = traffic.reset(scenario);
  for (const action of actions.slice(0, start - 1)) ({ observation } = traffic.step(action));
  const actors = [leadId, rearId].map(id => observation.agents.find(row => row.id === id));
  requireValid(actors.every(row => row?.lane_id === lane), "Crash vehicles could not be placed on the selected lane");
  const speed = crashKmh === undefined ? 8 : crashKmh / 3.6;
  const bodies = actors.map(row => ({ ...row, velocity_mps: row.id === rearId ?
    [speed * Math.cos(row.yaw_rad), speed * Math.sin(row.yaw_rad), 0] : [0, 0, 0] }));
  const physics = PhysicsWorld.fromImpactScenario({ impact: { bodies, restitution: 0.15 } }, { tyres: true });
  const dt = manifest.step_ns / 1e9;
  let contactTick;
  for (let index = start - 1; index < actions.length; index++) {
    const action = actions[index];
    const frame = physics.step(dt);
    if (frame.events.length && contactTick === undefined) {
      contactTick = action.target_tick;
      for (const { id } of actors) physics.setControl(id, { brake: 0.7, steer: 0 });
    }
    const vehicles = physics.observation();
    const objects = physics.objects();
    const settled = contactTick !== undefined && vehicles.every(row => row.speed_mps <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01) &&
      objects.every(row => row.physics_state === "settled");
    action.physics = corridorPhysicsWorldFrame(frame, vehicles, objects, observation.time_ns, { settled });
    const clear = (contactTick ?? start) + clearanceTicks;
    if (action.target_tick >= clear) break;
    if (!settled) continue;
    actions[clear - 1].physics = { cleared: [leadId, rearId], ...(objects.length && { cleared_objects: objects.map(row => row.id) }) };
    manifest.generation.crash = { lane_id: lane, contact_tick: contactTick, settled_tick: action.target_tick, clearance_tick: clear,
      ...(crashKmh !== undefined && { rear_initial_kmh: crashKmh }) };
    return actions;
  }
  throw new Error("The collision did not settle before the scheduled clearance");
}
