// The signal stop-line setback: how far upstream of a red or yellow stop line a vehicle's front comes to rest.
// G15 E2 (spec §5.2): S0/S1 are one fixed distance for every vehicle; S2 draws a per-vehicle distance from the per-class
// empirical quantile function of field stop distances (plan R15). S3 adds the site's per-class stop-position offset as
// geometry (the line the class stops at lies that far upstream of the stop line) and draws only the signed residual.
import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { traitFraction } from "./corridor-trait-draw.mjs";
import { isRecord, requireValid } from "./road-map.mjs";

export const EMPIRICAL_QUANTILE_SETBACK = "empirical-quantile-v1";
export const SIGNAL_SETBACK_SALT = "signal_stop_setback";

/**
 * compileSignalSetback(spec, profiles, offset?) -> (agent) => setback in metres.
 * - undefined: 0 for every vehicle; a number: that distance for every vehicle (the draw is unchanged; since ea77335 the
 *   gate in corridor-world.mjs signalSetbackGate caps it at the comfortable stop, so a numeric setback changes frames
 *   where a vehicle cannot stop comfortably before the drawn line but can before the stop line).
 * - { model: "empirical-quantile-v1", seed, by_type_m: { car: number[], motorcycle: number[] } }: per class, a sorted,
 *   finite, non-negative sample. A vehicle's setback is the sample's linear interpolation at u·(n − 1), with
 *   u = traitFraction(seed, agent.id, "signal_stop_setback"): table lookup and interpolation only, keyed by the agent id,
 *   so it is fixed for the vehicle's life and independent of advance order. A vehicle of a class without a sample throws.
 * - offset (closed_loop.signal_stop_offset_m, E2 S3): { car: m, motorcycle: m }, finite and non-negative, map geometry
 *   rather than a trait. The setback is then max(0, offset[class] + value): the sample is a residual about the offset
 *   line and may be negative (a vehicle stopping inside the box), and only the total is clamped at the stop line
 *   (Task 13 ruling). Without an offset the sample and the number must be non-negative, and the result is unchanged.
 * - legacy (G27 1b D11): "pre-g27" (true) keeps u = traitFraction(seed, agent.id, "signal_stop_setback"); "off" draws u
 *   from engine.corridor.signal_stop_setback with key []. It is required, resolved by the world (P1b-T2e).
 */
export function compileSignalSetback(spec, profiles, offset, { legacy } = {}) {
  requireLegacyFlag(legacy);
  const base = compileBase(spec, profiles, offset !== undefined, legacy);
  if (offset === undefined) return base;
  requireValid(isRecord(offset) && Object.keys(offset).length > 0, "Invalid signal stop offset: expected { vehicle type: metres }");
  for (const [type, value] of Object.entries(offset)) {
    requireValid(profiles.has(type), `Signal stop offset: unknown vehicle type ${type}`);
    requireValid(typeof value === "number" && Number.isFinite(value) && value >= 0, `Signal stop offset for ${type} must be a finite nonnegative distance`);
  }
  const offsets = new Map(Object.entries(offset));
  return agent => {
    const line = offsets.get(agent.type);
    requireValid(line !== undefined, `Signal stop offset: no signal stop offset for ${agent.type}`);
    return Math.max(0, line + base(agent));
  };
}

function compileBase(spec, profiles, signed, legacy) {
  if (spec === undefined) return () => 0;
  if (!isRecord(spec)) {
    requireValid(typeof spec === "number" && Number.isFinite(spec) && spec >= 0, "Signal stop setback must be a finite nonnegative distance");
    return () => spec;
  }
  const { model, seed, by_type_m: byType } = spec;
  requireValid(Object.keys(spec).sort().join() === "by_type_m,model,seed" && model === EMPIRICAL_QUANTILE_SETBACK &&
    Number.isSafeInteger(seed) && isRecord(byType) && Object.keys(byType).length > 0,
  `Invalid signal stop setback distribution: expected { model: "${EMPIRICAL_QUANTILE_SETBACK}", seed: integer, by_type_m }`);
  const table = new Map();
  for (const [type, values] of Object.entries(byType)) {
    requireValid(profiles.has(type), `Signal stop setback: unknown vehicle type ${type}`);
    requireValid(Array.isArray(values) && values.length > 0, `Signal stop setback sample for ${type} must be a non-empty array`);
    requireValid(values.every(value => typeof value === "number" && Number.isFinite(value) && (signed || value >= 0)),
      signed ? `Signal stop setback residual sample for ${type} must hold finite distances`
        : `Signal stop setback sample for ${type} must hold finite nonnegative distances (a signed residual needs signal_stop_offset_m)`);
    requireValid(values.every((value, i) => i === 0 || values[i - 1] <= value), `Signal stop setback sample for ${type} must be sorted ascending`);
    table.set(type, Object.freeze([...values]));
  }
  const drawn = new Map();
  const stream = legacy ? null : createEngineStream({ engine: "corridor", seed });
  return agent => {
    const cached = drawn.get(agent.id);
    if (cached !== undefined) return cached;
    const values = table.get(agent.type);
    requireValid(values, `Signal stop setback: no signal stop setback sample for ${agent.type}`);
    const at = (legacy ? traitFraction(seed, agent.id, SIGNAL_SETBACK_SALT, { legacy })
      : engineUniform(stream, "engine.corridor.signal_stop_setback", agent.id, [])) * (values.length - 1);
    const i = Math.floor(at);
    const value = i + 1 < values.length ? values[i] + (at - i) * (values[i + 1] - values[i]) : values[i];
    drawn.set(agent.id, value);
    return value;
  };
}
