// U5 (G27 phase 1b): the braking capability an engine uses is the catalogue capability times the current grip, capped at the friction
// limit zeta * mu * g. One scalar for every class: no per-type table and no type lookup. The engines pass their own mu and g.
//
// Where mu is 1 (a dry road) and the catalogue capability is below zeta * g (every v0 class is at most 4 m/s2 against 0.92 * 9.81),
// the cap never binds and the result is the legacy `capability * grip` bit for bit.
export const FRICTION_LIMIT_ZETA = 0.92;

// Where the value comes from (S-47, G7 note section 2 gives ranges only; per-class values arrive with phase 2, U6).
export const FRICTION_LIMIT_ZETA_SOURCE = Object.freeze({
  tag: "[假設]",
  inventory: Object.freeze(["S-47"]),
  codeRef: Object.freeze({ file: "physics/traffic.js", needle: "maxBrake: mu.peak * G * 0.92" }),
  note: "G7 note §2 gives ranges only; per-class values arrive with phase 2 (U6)",
});

// min(capability * grip, mu * g * zeta), operand order of physics/traffic.js `mu.peak * G * 0.92`. All five arguments must be finite and > 0.
export function brakingCapability(capability, grip, mu, g, zeta) {
  for (const value of [capability, grip, mu, g, zeta]) {
    if (!(Number.isFinite(value) && value > 0)) throw new Error(`brakingCapability needs finite positive arguments, got ${[capability, grip, mu, g, zeta].join(", ")}`);
  }
  const scaled = capability * grip;
  const limit = mu * g * zeta;
  return scaled < limit ? scaled : limit;
}
