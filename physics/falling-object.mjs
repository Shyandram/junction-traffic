import { G } from "./weather.js";

const SURFACE_TOLERANCE_M = 1e-9;
const vector = value => Array.isArray(value) && value.length === 3 && [...value].every(Number.isFinite);
const positive = value => Number.isFinite(value) && value > 0;

// An upright body translates in the vertical plane identified by azimuth_rad. Grade is the
// signed rise per horizontal metre along that direction. The surface catches the uphill
// edge of the footprint. The model has one support plane, no rotation and no fragmentation.
export function createFallingObject({
  id, kind = "debris", position_m, along_speed_mps = 0, vertical_speed_mps = 0,
  yaw_rad = 0, mass_kg, length_m, width_m, height_m,
}, {
  reference_m, azimuth_rad = 0, grade = 0, kinetic_friction = 0.5, static_friction = kinetic_friction,
}) {
  if (typeof id !== "string" || !id.trim() || !["debris", "obstruction"].includes(kind) || !vector(position_m) ||
      ![yaw_rad, along_speed_mps, vertical_speed_mps].every(Number.isFinite) ||
      ![mass_kg, length_m, width_m, height_m].every(positive)) throw new Error("Invalid falling object");
  if (!vector(reference_m) || ![azimuth_rad, grade].every(Number.isFinite)) throw new Error("Invalid falling object support surface");
  if (![kinetic_friction, static_friction].every(Number.isFinite) ||
      kinetic_friction < 0 || static_friction < kinetic_friction) throw new Error("Invalid support friction");

  const [x0, y0, z0] = position_m;
  const [xRef, yRef, zRef] = reference_m;
  const east = Math.cos(azimuth_rad), north = Math.sin(azimuth_rad);
  const cosSlope = 1 / Math.hypot(1, grade), sinSlope = grade * cosSlope;
  const footprintAlong = length_m / 2 * Math.cos(yaw_rad - azimuth_rad);
  const footprintAcross = width_m / 2 * Math.sin(azimuth_rad - yaw_rad);
  const supportOffset = Math.abs(grade) * (Math.abs(footprintAlong) + Math.abs(footprintAcross));
  const baseSupport = zRef + grade * ((x0 - xRef) * east + (y0 - yRef) * north) + supportOffset;
  if (!Number.isFinite(baseSupport) || z0 < baseSupport - SURFACE_TOLERANCE_M) {
    throw new Error("Falling object starts below the support surface");
  }
  const clearance = Math.max(0, z0 - baseSupport);
  const relativeVertical = vertical_speed_mps - grade * along_speed_mps;
  const rootSpeed = Math.hypot(relativeVertical, Math.sqrt(2 * G * clearance));
  const normalImpactSpeed = rootSpeed * cosSlope;
  // Use the equivalent rational form for a descending body to avoid cancellation close to the surface.
  const impactTime = relativeVertical < 0 ? 2 * clearance / (rootSpeed - relativeVertical) : (relativeVertical + rootSpeed) / G;
  const xImpact = x0 + east * along_speed_mps * impactTime;
  const yImpact = y0 + north * along_speed_mps * impactTime;
  const zImpact = baseSupport + grade * along_speed_mps * impactTime;
  const verticalImpact = vertical_speed_mps - G * impactTime;
  const tangentImpact = cosSlope * along_speed_mps + sinSlope * verticalImpact;

  // The instantaneous impulse removes the normal velocity. Coulomb friction acts during
  // supported sliding, with a static threshold for staying at rest on the plane.
  const velocity = (horizontal, vertical) => [east * horizontal, north * horizontal, vertical];
  const surfaceVelocity = tangent => tangent === 0 ? [0, 0, 0] : velocity(cosSlope * tangent, sinSlope * tangent);
  const alongGravity = -G * sinSlope;
  const canRest = Math.abs(grade) <= static_friction;
  const slidingAcceleration = direction => alongGravity - Math.sign(direction) * kinetic_friction * G * cosSlope;
  const firstAcceleration = slidingAcceleration(tangentImpact);
  const stopTime = tangentImpact === 0 ? 0 : tangentImpact * firstAcceleration < 0 ? -tangentImpact / firstAcceleration : Infinity;
  const afterStopAcceleration = canRest ? 0 : slidingAcceleration(alongGravity);
  const meta = { id, kind, yaw_rad, mass_kg, length_m, width_m, height_m };
  const supportCorner = (offset, axis) => Math.sign(grade * offset) * axis;
  const reachForward = supportCorner(footprintAlong, length_m / 2);
  const reachLeft = supportCorner(footprintAcross, width_m / 2);

  return {
    ground_impact: normalImpactSpeed === 0 ? null : {
      time_s: impactTime,
      position_m: [xImpact + reachForward * Math.cos(yaw_rad) - reachLeft * Math.sin(yaw_rad),
        yImpact + reachForward * Math.sin(yaw_rad) + reachLeft * Math.cos(yaw_rad), zImpact],
      incoming_velocity_mps: velocity(along_speed_mps, verticalImpact),
      outgoing_velocity_mps: surfaceVelocity(tangentImpact),
      closing_speed_mps: normalImpactSpeed,
      normal_impulse_ns: mass_kg * normalImpactSpeed,
      dissipated_energy_j: 0.5 * mass_kg * normalImpactSpeed ** 2,
    },
    sample(elapsed_s) {
      if (!Number.isFinite(elapsed_s) || elapsed_s < 0) throw new Error("Invalid falling object sample time");
      if (elapsed_s < impactTime) {
        const horizontal = along_speed_mps * elapsed_s;
        return { ...meta, physics_state: "moving",
          position_m: [x0 + east * horizontal, y0 + north * horizontal, z0 + vertical_speed_mps * elapsed_s - G * elapsed_s ** 2 / 2],
          velocity_mps: velocity(along_speed_mps, vertical_speed_mps - G * elapsed_s) };
      }
      const slideTime = elapsed_s - impactTime;
      const firstTime = Math.min(slideTime, stopTime);
      const secondTime = slideTime - firstTime;
      const firstDistance = tangentImpact * firstTime + firstAcceleration * firstTime * firstTime / 2;
      const distance = firstDistance + afterStopAcceleration * secondTime * secondTime / 2;
      const speed = slideTime < stopTime ? tangentImpact + firstAcceleration * firstTime : afterStopAcceleration * secondTime;
      const resting = canRest && slideTime >= stopTime;
      return { ...meta, physics_state: resting ? "settled" : "moving",
        position_m: [xImpact + east * cosSlope * distance, yImpact + north * cosSlope * distance, zImpact + sinSlope * distance],
        velocity_mps: surfaceVelocity(speed) };
    },
  };
}
