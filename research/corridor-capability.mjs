// U5 (G27 phase 1b, plan R10): the braking capability a corridor vehicle uses at a given grip.
// "pre-g27" (legacy) keeps `profile.braking * grip`. In "off" it is brakingCapability(profile.braking, grip, DRY_PEAK_MU * grip, G, zeta):
// the catalogue capability times grip, capped at zeta * mu * g. Every corridor v0 capability is at most 4 m/s2, below 0.92 * 9.81, and
// the cap scales with the same grip, so the cap never binds and the result equals `profile.braking * grip` with Object.is (U5: the
// research core is bit-identical). A capability or grip that is not finite and positive (a stopped road, a zero braking profile)
// is outside brakingCapability's domain and keeps the legacy product, so the research core never throws where it did not before.
import { FRICTION_LIMIT_ZETA, brakingCapability } from "../library/behaviour/index.js";
import { DRY_PEAK_MU, G } from "../physics/weather.js";

/** `agent` is anything with a `.profile.braking` (an agent or an admission request). */
export function capabilityOf(agent, grip, legacy) {
  const capability = agent.profile.braking;
  if (legacy || !(Number.isFinite(capability) && capability > 0 && Number.isFinite(grip) && grip > 0)) return capability * grip;
  return brakingCapability(capability, grip, DRY_PEAK_MU * grip, G, FRICTION_LIMIT_ZETA);
}

/**
 * min(capability, limit) * grip, the comfort-capped form: min(capabilityOf(...), limit * grip) for grip > 0 (the same bits, since multiplying by
 * a positive grip is monotone). For grip <= 0 or a non-finite grip it keeps the old min-then-multiply form, so an infinite limit never meets
 * a zero grip (Infinity * 0 = NaN).
 */
export function cappedCapabilityOf(agent, limit, grip, legacy) {
  if (!(Number.isFinite(grip) && grip > 0)) return Math.min(agent.profile.braking, limit) * grip;
  return Math.min(capabilityOf(agent, grip, legacy), limit * grip);
}
