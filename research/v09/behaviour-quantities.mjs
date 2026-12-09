// v0.9 T10: the quantities and the export of a compiled parameter set for the C++ behaviour sampler (native/core/world/behaviour/).
//
// The library registry (library/behaviour/quantities.js) has four corridor quantities. The C++ core knows two more, declared here without changing the library:
//   corridor.headway_s              the per-vehicle leader headway (D31): the net time gap of leader_headway_s (research/v09 rules register, section 3), lognormal, seconds
//   corridor.desired_speed_factor   the per-vehicle desired-speed factor (D32): multiplies the scenario's desired speed, lognormal, dimensionless
// Both families are the provisional lognormal mapping of D16a ([選擇]); neither is read by the engine before T12 (the profile fields exist and are unused).
// `compileParameterSet(set, { quantities: V09_QUANTITIES })` accepts entries of the two; `exportBehaviourSet` writes the manifest value of closed_loop.behaviour_set.
import { QUANTITIES } from "../../library/behaviour/quantities.js";
import { buildPurposes } from "../../library/behaviour/purposes.js";
import { compileParameterSet } from "../../library/behaviour/parameter-set.js";

// v0.9 T15: the probit and the normal CDF of the library, re-exported for the fit (this file is the exempt reader of library internals; the fit code itself may not name the folder).
export { normalCdf, ppnd16 } from "../../library/behaviour/normal.js";

const quantity = (engine, name, kind, family, unit, inventory) => Object.freeze({ engine, quantity: name, kind, family, unit, boundsField: null, inventory: Object.freeze(inventory) });

export const V09_EXTRA_QUANTITIES = Object.freeze([
  quantity("corridor", "headway_s", "trait", "lognormal", "s", ["N-002", "N-003"]),
  quantity("corridor", "desired_speed_factor", "trait", "lognormal", "1", ["N-009"]),
]);

export const V09_QUANTITIES = Object.freeze([...QUANTITIES, ...V09_EXTRA_QUANTITIES]);

/** The purpose registry that covers the six corridor quantities (and the library's sandbox ones), for createStream({ purposes }). */
export const v09Purposes = () => buildPurposes(V09_QUANTITIES);

export const compileV09 = (set, options = {}) => compileParameterSet(set, { quantities: V09_QUANTITIES, ...options });

/**
 * The value of closed_loop.behaviour_set: `{ seed, zero_variance, parameter_set: { modelVersion, entries } }`. Only the corridor entries are written: the C++ core
 * has no sandbox quantities and rejects them. Infinite bounds become null in JSON, which the C++ loader reads as infinity.
 */
export function exportBehaviourSet(compiled, { seed, zeroVariance = false } = {}) {
  if (!Number.isSafeInteger(seed)) throw new Error("exportBehaviourSet needs a safe integer seed");
  const entries = compiled.entries.filter(entry => entry.engine === "corridor");
  return JSON.parse(JSON.stringify({ seed, ...(zeroVariance && { zero_variance: true }), parameter_set: { modelVersion: compiled.modelVersion, entries } }));
}
