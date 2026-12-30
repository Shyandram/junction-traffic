// Builds the closed_loop.crash_physics block of a scenario package (v0.6 V6-01, register rows K-27 and K-28).
//
// The C++ core carries no tyre specification table. The package does: one entry per corridor vehicle type with the 24 spec
// fields of VehicleState::Spec, and the road surface. Every value comes from the JS library through vehicleSpec(), so the
// library stays the single source. The core rejects a block with a missing type or a missing field.
import { ragdollFrontKind } from "../physics/ragdoll.js";
import { physicsType, vehicleSpec } from "../physics/vehicle.js";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

export const CRASH_VEHICLE_TYPES = Object.freeze(["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]);

// [package key, vehicleSpec key]: the order of physics/native-vehicle.js SPEC_FIELDS and of VehicleState::Spec.
export const CRASH_SPEC_FIELDS = Object.freeze([
  ["mass", "mass"], ["inertia", "inertia"], ["a", "a"], ["b", "b"], ["wheelbase", "wheelbase"], ["track", "track"],
  ["cg_height", "cgHeight"], ["front", "front"], ["max_steer", "maxSteer"], ["steer_rate", "steerRate"],
  ["power", "power"], ["brake_front", "brakeFront"], ["drive_front", "driveFront"], ["lean", "lean"], ["cda", "cda"],
  ["rolling", "rolling"], ["cornering_front", "corneringFront"], ["cornering_rear", "corneringRear"],
  ["pitch_stiffness", "pitchStiffness"], ["pitch_damping", "pitchDamping"], ["pitch_inertia", "pitchInertia"],
  ["roll_stiffness", "rollStiffness"], ["roll_damping", "rollDamping"], ["roll_inertia", "rollInertia"],
]);

// The dry road of physics/native-vehicle.js:13 (`DRY`), the default of every vehicle body without an environment.
export const CRASH_DRY_SURFACE = Object.freeze({ surface: "dry", mu_peak: 1, mu_slide: 0.8 });

// The PhysicsWorld effect kind of each body type (register K-92): 0 to 4 index the five ragdoll vehicle fronts, 5 is the pedestrian, 6 the
// motorcycle (rider), 7 the bicycle. The same rule as physics/native-world.js (#register), so the core has no type table of its own.
function effectKind(type) {
  if (type === "pedestrian") return 5;
  if (type === "motorcycle") return 6;
  if (type === "bicycle") return 7;
  const kind = ragdollFrontKind(type);
  return kind < 0 ? ragdollFrontKind(physicsType(type)) : kind;
}
export const CRASH_EFFECT_KINDS = Object.freeze(Object.fromEntries([...CRASH_VEHICLE_TYPES, "pedestrian"].map(type => [type, effectKind(type)])));

/** The tyre specification of one traffic type, at the corridor footprint and the library preset mass. */
export function crashVehicleSpec(type) {
  const { length_m, width_m } = corridorVehicleFootprint(type);
  const spec = vehicleSpec(type, { length: length_m, width: width_m });
  return Object.fromEntries(CRASH_SPEC_FIELDS.map(([key, source]) => [key, Number(spec[source] ?? 0)]));
}

/** `closed_loop.crash_physics` for world-v1: all six corridor vehicle types and the dry road. */
export function crashPhysicsBlock({ types = CRASH_VEHICLE_TYPES, frontLandmarks, frontPlanform, compliantContact, compliantContactMode,
  permanentContactDeformation, breakawayPoles, guardrails, guardrailPosts, guardrailRuns, articulatedVehicles } = {}) {
  return {
    version: "world-v1",
    vehicle_specs: Object.fromEntries(types.map(type => [type, crashVehicleSpec(type)])),
    environment: { ...CRASH_DRY_SURFACE },
    effect_kinds: { ...CRASH_EFFECT_KINDS },
    ...(frontLandmarks !== undefined && { front_landmarks: frontLandmarks }),
    ...(frontPlanform !== undefined && { front_planform: frontPlanform }),
    ...(compliantContact !== undefined && { compliant_contact: compliantContact }),
    ...(compliantContactMode !== undefined && { compliant_contact_mode: compliantContactMode }),
    ...(permanentContactDeformation !== undefined && { permanent_contact_deformation: permanentContactDeformation }),
    ...(breakawayPoles !== undefined && { breakaway_poles: breakawayPoles }),
    ...(guardrails !== undefined && { guardrail_deflection: guardrails }),
    ...(guardrailPosts !== undefined && { guardrail_posts: guardrailPosts }),
    ...(guardrailRuns !== undefined && { guardrail_runs: guardrailRuns }),
    ...(articulatedVehicles !== undefined && { articulated_vehicles: articulatedVehicles }),
  };
}
