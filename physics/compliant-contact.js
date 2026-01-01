import { nativeCore } from "./native-core.js";
import { pointVelocity } from "./rigid.js";

const nativePulse = nativeCore?.sampleCompliantContact;
export const compliantContactBackend = nativePulse ? "cpp" : "javascript";

function samplePulse(mass, speed, stiffness, restitution, time) {
  const omega = Math.sqrt(stiffness / mass);
  const loading = Math.PI / (2 * omega);
  const release = loading * (1 + restitution);
  const peak = speed / omega;
  const permanent = peak * (1 - restitution ** 2);
  if (time >= release) return { compression: permanent - restitution * speed * (time - release), closing: -restitution * speed, force: 0 };
  if (time <= loading) {
    const compression = peak * Math.sin(omega * time);
    return { compression, closing: speed * Math.cos(omega * time), force: stiffness * compression };
  }
  const phase = omega * (time - loading) / restitution;
  const cosine = Math.cos(phase);
  return { compression: permanent + peak * restitution ** 2 * cosine,
    closing: -speed * restitution * Math.sin(phase), force: stiffness * peak * cosine };
}

/**
 * Isolated, frictionless contact with a frozen normal and moment arms.
 * The linear unloading spring leaves permanent crush and returns e² of the normal energy.
 * This reduced model does not perform contact discovery, recontact or multi-body collision handling.
 */
export function createCompliantContact(first, second, point, normal, { stiffness, restitution }) {
  if (!Number.isFinite(stiffness) || stiffness <= 0 || !Number.isFinite(restitution) || restitution < 0 || restitution > 1 ||
    Math.abs(Math.hypot(...normal) - 1) > 1e-8) throw new RangeError("Invalid compliant contact parameters");
  const [nx, ny] = normal;
  const a = { ...first }, b = { ...second };
  const arm = body => (point[0] - body.x) * ny - (point[1] - body.y) * nx;
  const armA = arm(a), armB = arm(b);
  const [ax, ay] = pointVelocity(a, point), [bx, by] = pointVelocity(b, point);
  const speed = (ax - bx) * nx + (ay - by) * ny;
  const inverseMass = a.invMass + b.invMass + armA ** 2 * a.invInertia + armB ** 2 * b.invInertia;
  if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(inverseMass) || inverseMass <= 0) {
    throw new RangeError("Expected a closing contact with positive effective mass");
  }
  const mass = 1 / inverseMass;
  const omega = Math.sqrt(stiffness / mass);
  const duration_s = Math.PI / (2 * omega) * (1 + restitution);
  return { duration_s, effective_mass_kg: mass, released_compression_m: speed / omega * (1 - restitution ** 2),
    at(time) {
      if (!Number.isFinite(time) || time < 0) throw new RangeError("Invalid contact time");
      const { compression, closing, force } = (nativePulse ?? samplePulse)(mass, speed, stiffness, restitution, time);
      const impulse = mass * (speed - closing);
      const drift = mass * (speed * time - compression);
      const move = (body, sign, moment) => ({ x: body.x + time * body.vx + sign * drift * nx * body.invMass,
        y: body.y + time * body.vy + sign * drift * ny * body.invMass,
        vx: body.vx + sign * impulse * nx * body.invMass, vy: body.vy + sign * impulse * ny * body.invMass,
        yaw: body.yaw + time * body.r + sign * moment * body.invInertia * drift,
        r: body.r + sign * moment * body.invInertia * impulse });
      return { first: move(a, -1, armA), second: move(b, 1, armB), compression_m: compression, force_n: force, impulse_ns: impulse };
    } };
}
