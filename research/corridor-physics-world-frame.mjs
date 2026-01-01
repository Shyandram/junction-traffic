const toNs = seconds => Math.round(seconds * 1e9);

export function corridorVehicleDamage({ damage, components }, settled = false) {
  return { ...damage, disabled: settled || damage?.disabled === true, ...(components && { components }) };
}

export function corridorPhysicsWorldFrame({ events, sustained, faults, time }, vehicles, objects, originNs,
  { settled = false, wheelTelemetry = false } = {}) {
  const poses = vehicles.map(row => {
    const { id, position_m, yaw_rad, pitch_rad, roll_rad, body_bounds_m, velocity_mps, yaw_rate_rad_s } = row;
    return { agent_id: id, position_m, yaw_rad, pitch_rad, roll_rad,
      ...(body_bounds_m && { body_bounds_m }), damage: corridorVehicleDamage(row, settled),
      ...(wheelTelemetry && row.wheels !== undefined && { wheels: structuredClone(row.wheels) }),
      ...(!settled && { velocity_mps, yaw_rate_rad_s }) };
  });
  const physics = { [settled ? "disabled" : "moving"]: poses };
  if (events.length || sustained.length || faults.length) physics.contact_time_basis = "target-step";
  if (events.length) physics.contacts = events.map(({ type, tick, ...event }) =>
    ({ ...event, contact_time_ns: originNs + event.contact_time_ns }));
  if (sustained.length) physics.sustained_contacts = sustained.map(({ agent_ids, position_m, dissipated_energy_j, normal_impulse_ns }) =>
    ({ agent_ids, position_m, dissipated_energy_j, impulse_magnitude_ns: normal_impulse_ns }));
  if (faults.length) physics.vehicle_faults = faults.map(({ agent_id, fault_id, component_id, kind, source, sources, time_s, onset_s, detected_s }) =>
    ({ agent_id, fault_id, component_id, kind, source, ...(sources && { sources }), fault_time_ns: originNs + toNs(time_s),
      onset_ns: toNs(onset_s), ...(detected_s !== undefined && { detected_time_ns: originNs + toNs(Math.min(detected_s, time)) }) }));
  if (objects.length) physics.objects = objects;
  return physics;
}
