import { isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { validateBodyBounds } from "./vehicle-body-bounds.mjs";

const fields = new Set(["agent_id", "physics_state", "position_m", "velocity_mps", "yaw_rad", "pitch_rad", "roll_rad", "body_bounds_m",
  "source_vehicle_id", "rider_role"]);
const riderRoles = new Set(["operator", "passenger"]);

export function preparePedestrianPhysics(rows, cleared, returned, walking, incidents, prior, {
  reserved, incoming, objectIds, separatedRiders, canSeparate,
}) {
  requireValid([rows, cleared, returned].every(Array.isArray), "Expected pedestrian physics arrays");
  const live = new Map(walking.map(actor => [actor.id, actor]));
  const clearIds = new Set(cleared);
  requireValid(clearIds.size === cleared.length && Array.from(cleared).every(id => prior.get(id)?.actor.type === "pedestrian"),
    "Invalid pedestrian physics clearance");
  const returnIds = new Set();
  for (const row of returned) {
    const actor = prior.get(row?.agent_id)?.actor;
    requireValid(isRecord(row) && Object.keys(row).length === 1 && isId(row.agent_id) && !clearIds.has(row.agent_id) &&
      !returnIds.has(row.agent_id) && actor?.type === "pedestrian" && actor.physics_state === "settled" && actor.boundary_external &&
      (actor.crosswalk_id || actor.source_edge_id), "Pedestrian physics return requires a settled external participant");
    returnIds.add(row.agent_id);
  }
  const revisions = new Map();
  const takeovers = new Set();
  const newRiders = new Set();
  const issuedRiders = new Set();
  const initial = incidents.filter(({ id }) => !rows.some(row => row?.agent_id === id)).map(({ id, position_m, yaw_rad }) =>
    ({ agent_id: id, physics_state: "settled", position_m, yaw_rad }));
  const external = new Map(incidents.map(source => [source.id, {
    ...source, source_track_id: source.id, type: "pedestrian", boundary_external: true, length_m: 0.5, width_m: 0.5, height_m: 1.5,
  }]));
  for (const row of [...rows, ...initial]) {
    requireValid(isRecord(row) && Object.keys(row).every(key => fields.has(key)), "Invalid pedestrian physics fields");
    const { agent_id: id, physics_state, position_m, velocity_mps = [0, 0, 0], yaw_rad, pitch_rad = 0, roll_rad = 0,
      source_vehicle_id: vehicleId, rider_role: role } = row;
    const previous = prior.get(id)?.actor;
    const incident = external.get(id);
    let source = previous ?? live.get(id) ?? incident;
    requireValid(isId(id) && !revisions.has(id) && !clearIds.has(id) && !returnIds.has(id), `Invalid or duplicate pedestrian physics ID: ${id}`);
    let separated = false;
    if (!source && vehicleId !== undefined) {
      requireValid(isId(vehicleId) && canSeparate(vehicleId) && !reserved.has(id) && !incoming.has(id) && !objectIds.has(id),
        `Rider ${id} requires a new ID and a motorcycle or bicycle updated by physics in the same step`);
      const seat = role === undefined ? "operator" : role;
      const key = JSON.stringify([vehicleId, seat]);
      requireValid(riderRoles.has(seat) && !separatedRiders.has(key) && !issuedRiders.has(key),
        `Invalid or already separated rider role for ${vehicleId}: ${seat}`);
      source = { id, type: "pedestrian", source_track_id: id, length_m: 0.5, width_m: 0.5, height_m: 1.7,
        source_vehicle_id: vehicleId, rider_role: seat };
      newRiders.add(id);
      issuedRiders.add(key);
      separated = true;
    }
    requireValid(source?.type === "pedestrian", `Unknown pedestrian physics ID: ${id}`);
    requireValid((vehicleId === undefined || source.source_vehicle_id === vehicleId) &&
      (role === undefined || source.rider_role === role), `Cannot change rider provenance for ${id}`);
    requireValid(isVector(position_m) && isVector(velocity_mps) && [yaw_rad, pitch_rad, roll_rad].every(Number.isFinite) &&
      Math.abs(pitch_rad) <= Math.PI / 2 && (physics_state === "moving" && isVector(row.velocity_mps) ||
        physics_state === "settled" && velocity_mps.every(speed => speed === 0)), `Invalid pedestrian physics pose: ${id}`);
    const bounds = row.body_bounds_m === undefined ? source.body_bounds_m : validateBodyBounds(row.body_bounds_m, id);
    const height_m = source.height_m ?? 1.7;
    const actor = { id, source_track_id: source.source_track_id, type: "pedestrian", valid: true, crosswalk_id: source.crosswalk_id,
      length_m: source.length_m, width_m: source.width_m, height_m, position_m: [...position_m], velocity_mps: [...velocity_mps],
      yaw_rad, pitch_rad, roll_rad, physics_state, ...(bounds !== undefined && { body_bounds_m: { min: [...bounds.min], max: [...bounds.max] } }),
      ...(source.boundary_external && { boundary_external: true }),
      ...(source.source_edge_id !== undefined && { source_edge_id: source.source_edge_id }),
      ...(source.source_vehicle_id !== undefined && { source_vehicle_id: source.source_vehicle_id, rider_role: source.rider_role }) };
    const takeover = previous === undefined && !separated && !incident;
    revisions.set(id, { actor, from: separated ? undefined : { ...source, height_m }, takeover, separated, incident });
    if (takeover) takeovers.add(id);
  }
  return { revisions, clearIds, returnIds, takeovers, newRiders, issuedRiders };
}
