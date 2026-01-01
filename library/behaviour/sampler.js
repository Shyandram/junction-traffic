// Sampler: a vehicle's latent draws, its per-vehicle or per-event value, and the threshold decision (D10, D19).
// A draw is a pure function of its five hash fields (streams.js), so nothing here depends on call order, and there is no step argument:
// per-event draws exist only for the three registered event kinds, so a per-step Bernoulli cannot be written through this API (ruling 9).
import { realise } from "./compose.js";
import { ppnd16 } from "./normal.js";
import { dimensionsOf } from "./quantities.js";
import { streamUniform } from "./streams.js";

// PER_VEHICLE (default) is D10 (a): one trait per vehicle, reused at every event. PER_EVENT is D10 (b), the sensitivity mode.
export const RESAMPLING = Object.freeze({ PER_VEHICLE: "per-vehicle", PER_EVENT: "per-event" });

// z_k = ppnd16(u) for the latent dimensions of the class, each from its own purpose "latent.<k>" and the empty event key.
export function drawLatents(stream, vehicleId, classId) {
  const z = {};
  for (const k of dimensionsOf(classId)) z[k] = ppnd16(streamUniform(stream, `latent.${k}`, vehicleId, []));
  return Object.freeze(z);
}

export function drawValue(stream, param, vehicleId, { resampling = RESAMPLING.PER_VEHICLE, eventKey, latents = {}, situation = {}, dynamic = {} } = {}) {
  let u;
  if (resampling === RESAMPLING.PER_VEHICLE) {
    if (eventKey !== undefined && !(Array.isArray(eventKey) && eventKey.length === 0)) throw new Error("per-vehicle draws take no event key (D10a)");
    u = streamUniform(stream, `trait.${param.engine}.${param.quantity}`, vehicleId, []);
  } else if (resampling === RESAMPLING.PER_EVENT) {
    if (eventKey === undefined) throw new Error("per-event draws need an eventKey [kind, ...] (D10b)");
    u = streamUniform(stream, `event.${param.engine}.${param.quantity}`, vehicleId, eventKey);
  } else {
    throw new Error(`resampling must be "per-vehicle" or "per-event", got ${String(resampling)}`);
  }
  return realise(param, { z: latents, u, situation, dynamic });
}

// Spec 3.2's threshold form: the vehicle acts when the value reaches the threshold. No random input and no time step.
export function decide(threshold, value) {
  if (typeof threshold !== "number" || typeof value !== "number" || threshold !== threshold || value !== value) throw new Error("decide needs two numbers");
  return value >= threshold;
}
