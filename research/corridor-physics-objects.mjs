import { indexIds, isId, isVector, requireValid } from "./road-map.mjs";

const kinds = new Set(["detached_component", "debris", "obstruction"]);
const fields = new Set(["id", "kind", "physics_state", "position_m", "velocity_mps", "yaw_rad", "pitch_rad", "roll_rad",
  "length_m", "width_m", "height_m", "mass_kg", "source_agent_id", "source_component_id"]);
const positive = value => Number.isFinite(value) && value > 0;

export function compilePhysicsObjects(rows, cleared, prior, reserved, incoming) {
  const ids = indexIds(rows, "physics object");
  requireValid(Array.isArray(cleared) && new Set(cleared).size === cleared.length &&
    Array.from(cleared).every(id => prior.get(id)?.actor.type === "object" && !ids.has(id)), "Invalid physics object clearance");
  const actors = rows.map(row => {
    const old = prior.get(row.id)?.actor;
    const { id, kind, physics_state, position_m, velocity_mps = [0, 0, 0], yaw_rad, pitch_rad = 0, roll_rad = 0,
      length_m, width_m, height_m, mass_kg = old?.mass_kg, source_agent_id = old?.source_agent_id,
      source_component_id = old?.source_component_id } = row;
    requireValid(Object.keys(row).every(key => fields.has(key)) && kinds.has(kind) && (old ? old.type === "object" &&
      old.physics_object_kind === kind && old.source_agent_id === source_agent_id && old.source_component_id === source_component_id :
      !reserved.has(id) && !incoming.has(id)), `Invalid or duplicate physics object: ${id}`);
    requireValid(isVector(position_m) && isVector(velocity_mps) && [yaw_rad, pitch_rad, roll_rad].every(Number.isFinite) &&
      Math.abs(pitch_rad) <= Math.PI / 2 && [length_m, width_m, height_m].every(positive) && (mass_kg === undefined || positive(mass_kg)) &&
      (physics_state === "moving" && isVector(row.velocity_mps) || physics_state === "settled" && velocity_mps.every(speed => speed === 0)),
    `Invalid physics object pose or dimensions: ${id}`);
    requireValid(kind === "detached_component" ? isId(source_agent_id) && isId(source_component_id) && source_agent_id !== id :
      source_agent_id === undefined && source_component_id === undefined, `Invalid physics object provenance: ${id}`);
    return { id, type: "object", valid: true, physics_object_kind: kind, physics_state,
      position_m: [...position_m], velocity_mps: [...velocity_mps], yaw_rad, pitch_rad, roll_rad, length_m, width_m, height_m,
      ...(mass_kg !== undefined && { mass_kg }), ...(source_agent_id !== undefined && { source_agent_id, source_component_id }) };
  });
  return { ids, actors };
}

export function validateObjectSpawns(actors, prior, next, detached) {
  const issued = new Set();
  for (const { id, source_agent_id: sourceId, source_component_id: partId } of actors) {
    if (prior.has(id) || sourceId === undefined) continue;
    const source = (next.get(sourceId) ?? prior.get(sourceId))?.actor;
    const part = source?.damage?.components?.find(item => item.id === partId);
    const key = JSON.stringify([sourceId, partId]);
    requireValid(part?.state === "detached" && !detached.has(key) && !issued.has(key),
      `Physics object ${id} requires an unreported detached source component`);
    issued.add(key);
  }
  return issued;
}
