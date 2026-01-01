// The physics side of a corridor vehicle handed to an impact or rigid-body solver (research → physics handoffs). The
// footprint and height are the corridor row's (library sizes, research/corridor-world.mjs); the mass is the physics
// preset's curb mass for the same type (physics/vehicle.js VEHICLE_PRESETS, from the library). Both sides of the handoff
// then run one vehicle instead of the corridor's sedan footprint with the legacy 1500 kg car's mass.
import { physicsType, VEHICLE_PRESETS } from "../physics/vehicle.js";
import { requireValid } from "./road-map.mjs";

export function corridorPhysicsMass(type) {
  const preset = VEHICLE_PRESETS[physicsType(type)];
  requireValid(preset, `No physics preset for corridor vehicle type ${type}`);
  return preset.mass;
}

// A corridor observation row as an impact body. The row's own height_m is kept; a type without a corridor height
// (the motorcycle) keeps the 1.5 m these scenes always assumed.
export function corridorImpactBody(row) {
  return { ...row, height_m: row.height_m ?? 1.5, mass_kg: corridorPhysicsMass(row.type) };
}
