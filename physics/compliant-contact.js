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

function contactKinematics(first, second, point, normal) {
  if (normal.length !== 2 || !normal.every(Number.isFinite) || Math.abs(Math.hypot(...normal) - 1) > 1e-8) {
    throw new RangeError("Invalid contact normal");
  }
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
  return { mass, speed,
    at(time, sample) {
      if (!Number.isFinite(time) || time < 0) throw new RangeError("Invalid contact time");
      const { compression, closing, force } = sample(time);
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

/**
 * Isolated, frictionless contact with a frozen normal and moment arms.
 * The linear unloading spring leaves permanent crush and returns e² of the normal energy.
 */
export function createCompliantContact(first, second, point, normal, { stiffness, restitution }) {
  if (!Number.isFinite(stiffness) || stiffness <= 0 || !Number.isFinite(restitution) || restitution < 0 || restitution > 1) {
    throw new RangeError("Invalid compliant contact parameters");
  }
  const motion = contactKinematics(first, second, point, normal);
  const { mass, speed } = motion;
  const omega = Math.sqrt(stiffness / mass);
  const sample = time => (nativePulse ?? samplePulse)(mass, speed, stiffness, restitution, time);
  return { duration_s: Math.PI / (2 * omega) * (1 + restitution), effective_mass_kg: mass,
    released_compression_m: speed / omega * (1 - restitution ** 2), at: time => motion.at(time, sample) };
}

/** Campbell loading with an optional post-yield force drop and elastic unloading for an isolated pair. */
export function createCampbellContact(first, second, point, normal, { yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m, load_drop }) {
  const nativeCampbell = nativeCore?.sampleCampbellContact;
  if (!nativeCampbell) throw new Error("Campbell contact requires a native core built with sampleCampbellContact");
  const motion = contactKinematics(first, second, point, normal);
  const drop = load_drop ? [load_drop.compression_m, load_drop.retained_force_fraction] : [];
  const sample = time => nativeCampbell(motion.mass, motion.speed, yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m, time, ...drop);
  const { duration, peakTime, peakCompression, residualCompression } = sample(0);
  return { duration_s: duration, loading_duration_s: peakTime, peak_compression_m: peakCompression, effective_mass_kg: motion.mass,
    released_compression_m: residualCompression, at: time => motion.at(time, sample) };
}
