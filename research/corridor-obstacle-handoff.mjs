import { corridorVehicleBraking } from "./corridor-world.mjs";
import { sweptImpactContact, sweptLinearOverlapWindow } from "./impact-contact.mjs";
import { isVector, requireValid } from "./road-map.mjs";

const vehicleTypes = new Set(["car", "motorcycle", "bicycle", "heavy_vehicle", "articulated_vehicle"]);
const fixedShapeFields = ["yaw_rad", "length_m", "width_m", "height_m"];
const byId = (a, b) => a < b ? -1 : Number(a > b);
const level = row => (row.pitch_rad ?? 0) === 0 && (row.roll_rad ?? 0) === 0;

function fixed(row) {
  return row.physics_state === "settled" && level(row) &&
    (row.velocity_mps === undefined || isVector(row.velocity_mps) && row.velocity_mps.every(speed => speed === 0));
}

function continuousMotion(prior, next, dt) {
  if (prior?.physics_state !== "moving" || next.physics_state !== "moving" || !level(prior) || !level(next) ||
      !isVector(prior.position_m) || !isVector(next.position_m) || !isVector(prior.velocity_mps) || !isVector(next.velocity_mps) ||
      prior.velocity_mps[2] !== 0 || !Number.isFinite(prior.mass_kg) || prior.mass_kg <= 0 ||
      (next.mass_kg ?? prior.mass_kg) !== prior.mass_kg || fixedShapeFields.some(key => prior[key] !== next[key])) return false;
  return prior.velocity_mps.every((speed, index) => next.velocity_mps[index] === speed &&
    Math.abs(next.position_m[index] - prior.position_m[index] - speed * dt) <= 1e-7);
}

function startingBodies(observation, physics, dt) {
  const before = new Map((observation.physics_objects ?? []).map(row => [row.id, row]));
  const bodies = new Map([...before].filter(([, row]) => fixed(row)).map(([id, row]) =>
    [id, { ...row, type: "object", static: true, velocity_mps: [0, 0, 0], yaw_rate_rad_s: 0 }]));
  for (const id of physics.cleared_objects ?? []) bodies.delete(id);
  for (const row of physics.objects ?? []) {
    bodies.delete(row.id);
    const prior = before.get(row.id);
    if (continuousMotion(prior, row, dt)) {
      bodies.set(row.id, { ...prior, type: "object", static: false, yaw_rate_rad_s: 0 });
      continue;
    }
    if (!fixed(row)) continue;
    if (prior && (!fixed(prior) || !isVector(row.position_m) ||
        row.position_m.some((value, index) => value !== prior.position_m[index]) ||
        fixedShapeFields.some(key => prior[key] !== row[key]))) continue;
    bodies.set(row.id, { ...row, type: "object", static: true, velocity_mps: [0, 0, 0], yaw_rate_rad_s: 0 });
  }
  return [...bodies.values()];
}

function controlledElsewhere(actions, physics) {
  const busy = new Set([...(physics.cleared ?? []), ...(physics.cleared_objects ?? [])]);
  for (const rows of [physics.moving, physics.disabled, physics.returned, physics.vehicle_faults,
    actions.vehicle_failures, actions.vehicle_repairs, actions.speed_caps, actions.lane_change_requests]) {
    for (const row of rows ?? []) busy.add(row.agent_id);
  }
  for (const rows of [physics.contacts, physics.sustained_contacts]) {
    for (const { agent_ids } of rows ?? []) for (const id of agent_ids) busy.add(id);
  }
  return busy;
}

/** Propose ownership transfers from the last committed corridor observation. No solver state is advanced here. */
export function predictObstacleTakeovers(observation, actions, stepNs) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0 && Number.isSafeInteger(observation?.tick) &&
    actions?.target_tick === observation.tick + 1, "Obstacle takeover requires the next synchronous step");
  const physics = actions.physics ?? {};
  const busy = controlledElsewhere(actions, physics);
  const dt = stepNs / 1e9;
  const obstacles = startingBodies(observation, physics, dt).filter(row => !busy.has(row.id));
  if (!obstacles.length) return [];
  const proposals = [];
  for (const actor of observation.agents) {
    if (!actor.valid || actor.physics_state !== undefined || busy.has(actor.id) || !vehicleTypes.has(actor.type) ||
        !level(actor) || actor.velocity_mps[2] !== 0) continue;
    const speed = Math.hypot(...actor.velocity_mps);
    // Use the speed after a full step of maximum braking as a lower bound on straight-line travel.
    const minimumSpeed = speed - corridorVehicleBraking(actor.type) * dt;
    if (minimumSpeed <= 0) continue;
    const vehicle = { ...actor, height_m: actor.height_m ?? (actor.type === "motorcycle" ? 1.65 : 1.5), yaw_rate_rad_s: 0 };
    const brakingBound = { ...vehicle, velocity_mps: actor.velocity_mps.map(value => value * (minimumSpeed / speed)) };
    let earliest;
    for (const object of obstacles) {
      const candidate = obstacleContact(vehicle, brakingBound, object, dt);
      if (!candidate) continue;
      const { time } = candidate;
      if (earliest && (time > earliest.full_braking_contact_s ||
          time === earliest.full_braking_contact_s && byId(object.id, earliest.obstacle.id) >= 0)) continue;
      earliest = { vehicle, obstacle: object, full_braking_contact_s: time,
        ...(candidate.window && { braking_overlap_window_s: candidate.window }) };
    }
    if (earliest) proposals.push(earliest);
  }
  return proposals.sort((a, b) => a.full_braking_contact_s - b.full_braking_contact_s || byId(a.vehicle.id, b.vehicle.id));
}

function obstacleContact(vehicle, brakingBound, obstacle, dt) {
  if (obstacle.static) {
    const hit = sweptImpactContact(brakingBound, obstacle, dt);
    return hit?.time_s > 0 ? { time: hit.time_s } : null;
  }
  const slow = sweptLinearOverlapWindow(brakingBound, obstacle, dt);
  const fast = sweptLinearOverlapWindow(vehicle, obstacle, dt);
  if (!slow || !fast || slow[0] <= 0 || fast[0] <= 0) return null;
  // At a shared instant, collision at both longitudinal bounds implies collision at all intermediate positions.
  const from = Math.max(slow[0], fast[0]), until = Math.min(slow[1], fast[1]);
  return until - from > 1e-10 ? { time: slow[0], window: [from, until] } : null;
}
