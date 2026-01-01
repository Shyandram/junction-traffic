import { isVector, requireValid } from "./road-map.mjs";

function readBody(body, point, nx, ny, label) {
  requireValid(body && isVector(body.position_m) && isVector(body.velocity_mps) &&
    Number.isFinite(body.yaw_rate_rad_s), `Invalid ${label} impact pose or velocity`);
  const inverseMass = body.inverse_mass_kg;
  const inverseInertia = body.inverse_inertia_kg_m2;
  requireValid(Number.isFinite(inverseMass) && inverseMass >= 0, `Invalid ${label} inverse mass`);
  requireValid(Number.isFinite(inverseInertia) && inverseInertia >= 0, `Invalid ${label} inverse inertia`);
  const x = point[0] - body.position_m[0];
  const y = point[1] - body.position_m[1];
  // The normal and tangent lever arms are the 2D cross products r×n and r×t.
  return { inverseMass, inverseInertia, normalArm: x * ny - y * nx, tangentArm: x * nx + y * ny };
}

function applyImpulse(body, response, direction, x, y, normal, tangent) {
  const [vx, vy, vz] = body.velocity_mps;
  const spin = response.inverseInertia === 0 ? 0 :
    direction * response.inverseInertia * (response.normalArm * normal + response.tangentArm * tangent);
  const velocity = [vx + direction * response.inverseMass * x, vy + direction * response.inverseMass * y, vz];
  const yaw = body.yaw_rate_rad_s + spin;
  requireValid(isVector(velocity) && Number.isFinite(yaw), "Impact response exceeds finite velocity range");
  return { ...body, velocity_mps: velocity, yaw_rate_rad_s: yaw };
}

/** Resolve one planar point impact. The contact normal points from the first body toward the second. */
export function solveImpactImpulse(a, b, { normal_xy: normal, position_m: point, restitution = 0, friction = 0 }) {
  requireValid(Array.isArray(normal) && normal.length === 2 && normal.every(Number.isFinite), "Invalid impact normal");
  const norm = Math.hypot(...normal);
  requireValid(Number.isFinite(norm) && norm > 0, "Invalid impact normal");
  requireValid(isVector(point), "Invalid impact point");
  requireValid(Number.isFinite(restitution) && restitution >= 0 && restitution <= 1, "Invalid impact restitution");
  requireValid(Number.isFinite(friction) && friction >= 0, "Invalid impact friction");

  const nx = normal[0] / norm, ny = normal[1] / norm;
  const first = readBody(a, point, nx, ny, "first body");
  const second = readBody(b, point, nx, ny, "second body");
  const dvx = b.velocity_mps[0] - a.velocity_mps[0];
  const dvy = b.velocity_mps[1] - a.velocity_mps[1];
  const omegaA = a.yaw_rate_rad_s;
  const omegaB = b.yaw_rate_rad_s;
  const normalSpeed = dvx * nx + dvy * ny + omegaB * second.normalArm - omegaA * first.normalArm;
  const inverseMass = first.inverseMass + second.inverseMass;
  const normalInverseMass = inverseMass + first.inverseInertia * first.normalArm * first.normalArm +
    second.inverseInertia * second.normalArm * second.normalArm;
  requireValid(Number.isFinite(normalSpeed) && Number.isFinite(normalInverseMass), "Invalid normal impact response");
  const closingSpeed = Math.max(0, -normalSpeed);
  if (closingSpeed === 0 || normalInverseMass === 0) {
    return { first: { ...a, velocity_mps: [...a.velocity_mps] }, second: { ...b, velocity_mps: [...b.velocity_mps] },
      normal_impulse_ns: 0, tangent_impulse_ns: 0, closing_speed_mps: closingSpeed, dissipated_energy_j: 0 };
  }

  const normalOnly = closingSpeed / normalInverseMass * (1 + restitution);
  let normalImpulse = normalOnly;
  let tangentImpulse = 0;
  let dissipatedEnergy = 0.5 * (1 - restitution) * closingSpeed * normalOnly;
  if (friction > 0) {
    const tangentSpeed = -dvx * ny + dvy * nx + omegaB * second.tangentArm - omegaA * first.tangentArm;
    const crossInverseMass = first.inverseInertia * first.normalArm * first.tangentArm +
      second.inverseInertia * second.normalArm * second.tangentArm;
    const coupling = crossInverseMass / normalInverseMass;
    // Moving along t−coupling*n preserves the normal restitution target. Sum positive terms to avoid cancellation.
    const armA = first.tangentArm - coupling * first.normalArm;
    const armB = second.tangentArm - coupling * second.normalArm;
    const tangentInverseMass = inverseMass * (1 + coupling * coupling) +
      first.inverseInertia * armA * armA + second.inverseInertia * armB * armB;
    const slipAfterNormal = tangentSpeed + crossInverseMass * normalOnly;
    requireValid(Number.isFinite(tangentInverseMass) && Number.isFinite(slipAfterNormal), "Invalid tangent impact response");
    if (tangentInverseMass > 0 && slipAfterNormal !== 0) {
      const direction = -Math.sign(slipAfterNormal);
      const coneSlope = 1 / friction + coupling * direction;
      const coulombLimit = coneSlope > 0 ? normalOnly / coneSlope : Infinity;
      // Limit friction to the energy-decreasing part of the restitution line as well as to the no-slip target.
      const energySlope = -direction * (tangentSpeed + coupling * closingSpeed);
      const amount = Math.min(coulombLimit, Math.abs(slipAfterNormal) / tangentInverseMass,
        Math.max(0, energySlope) / tangentInverseMass);
      if (amount > 0) {
        tangentImpulse = direction * amount;
        normalImpulse = normalOnly - coupling * tangentImpulse;
        dissipatedEnergy += (energySlope - 0.5 * tangentInverseMass * amount) * amount;
      }
    }
  }

  requireValid(Number.isFinite(normalImpulse) && normalImpulse >= 0 && Number.isFinite(tangentImpulse) &&
    Number.isFinite(dissipatedEnergy), "Impact impulse exceeds finite response range");
  const impulseX = normalImpulse * nx - tangentImpulse * ny;
  const impulseY = normalImpulse * ny + tangentImpulse * nx;
  return {
    first: applyImpulse(a, first, -1, impulseX, impulseY, normalImpulse, tangentImpulse),
    second: applyImpulse(b, second, 1, impulseX, impulseY, normalImpulse, tangentImpulse),
    normal_impulse_ns: normalImpulse,
    tangent_impulse_ns: tangentImpulse,
    closing_speed_mps: closingSpeed,
    dissipated_energy_j: dissipatedEnergy,
  };
}
