// Number fields for a speed or a distance: typed in the unit of the scene's country, held and sent in SI (units.js).
import { toStored, toTyped, typedRange, typedUnit } from "../units.js";

// The lab's site options that are a speed or a distance. crashKmh is stored as a whole number.
const KINDS = { half: { kind: "distance" }, crashKmh: { kind: "speed", whole: true } };

export const unitLabel = (label, kind, country) => String(label).replace(typedUnit(kind, null).unit, typedUnit(kind, country).unit);

// One <input type="number">. The stored value is kept as it was given until somebody types another, so that changing the
// country (or coming back to it) never moves it by a rounding.
export function localField(input, kind, { whole = false, range = null, country = null } = {}) {
  let at = country, stored, shown = "";
  const get = () => {
    if (input.value === "") return undefined;
    return input.value === shown ? stored : toStored(input.valueAsNumber, kind, at, { whole });
  };
  const set = value => {
    stored = value === "" || value === undefined || value === null ? undefined : Number(value);
    shown = stored === undefined ? "" : String(Math.round(toTyped(stored, kind, at)));
    // A metric value may have decimals of its own; show those as they are.
    if (stored !== undefined && typedUnit(kind, at).per === 1 && Number.isInteger(stored)) shown = String(stored);
    input.value = shown;
  };
  const limits = () => { if (range) [input.min, input.max] = typedRange(range, kind, at, { whole }); };
  limits();
  return { get, set, country(next) {
    if (next === at) return;
    const value = get();
    at = next;
    limits();
    set(value);
  }, get unit() { return typedUnit(kind, at).unit; } };
}

// A lab target with its speed and distance options in the country's unit; the same object where nothing changes.
export function localTarget(target, country) {
  if (target?.id !== "package-site" || typedUnit("speed", country).per === 1 && typedUnit("distance", country).per === 1) return target;
  return { ...target, parameters: target.parameters.map(param => {
    const of = KINDS[param.key];
    if (!of) return param;
    const [min, max] = typedRange([param.min, param.max], of.kind, country, of);
    return { ...param, label: unitLabel(param.label, of.kind, country), min, max,
      ...(Number.isFinite(param.default) && { default: toTyped(param.default, of.kind, country) }) };
  }) };
}

const converted = (design, one) => ({ ...design,
  fixed: Object.fromEntries(Object.entries(design.fixed ?? {}).map(([key, value]) => [key, KINDS[key] ? one(value, KINDS[key]) : value])),
  vary: (design.vary ?? []).map(item => (KINDS[item.key] ? { ...item, values: item.values.map(value => one(value, KINDS[item.key])) } : item)) });

// The design as the lab takes it, from one built out of typed numbers.
export const storedDesign = (design, country) => converted(design, (value, of) => toStored(value, of.kind, country, of));

// The typed text of a form's speed and distance rows, from the units of one country (null: SI) to those of another. In place.
export function typedForm(params, from, to) {
  for (const [key, of] of Object.entries(KINDS)) {
    const state = params[key];
    if (!state) continue;
    const one = token => {
      if (!/^-?\d+(\.\d+)?$/u.test(token)) return token; // not a number yet: left as typed
      return String(toTyped(toStored(Number(token), of.kind, from, of), of.kind, to));
    };
    if (state.fixed) state.fixed = one(String(state.fixed).trim());
    if (state.list) state.list = String(state.list).split(/[,，、;；\s]+/u).filter(Boolean).map(one).join(", ");
  }
}
