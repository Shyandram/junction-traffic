// Compile validated library data into typed arrays indexed by variant number, with behaviour fallbacks applied once
// here so the hot path never branches on missing values.
import { BEHAVIOUR_FIELDS, FIELDS, validateLibrary } from "./schema.js";

const usable = entry => entry && typeof entry.value === "number" && Number.isFinite(entry.value);

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function compileLibrary(data) {
  const { errors, warnings: dataWarnings } = validateLibrary(data);
  if (errors.length) throw new Error(`invalid library data (${errors.length}):\n${errors.join("\n")}`);

  // Entries are handed out frozen; freezing a clone leaves the caller's data alone.
  const source = deepFreeze(structuredClone({
    sources: data.sources ?? [], models: data.models ?? [], classes: data.classes ?? [], variants: data.variants ?? [],
    composition: data.composition ?? {}, occupancy: data.occupancy ?? {},
  }));
  const classes = source.classes.map(c => c.id);
  const variants = source.variants.map(v => v.id);
  const classIndex = new Map(classes.map((id, i) => [id, i]));
  const index = new Map(variants.map((id, i) => [id, i]));
  const classOf = Int32Array.from(source.variants, v => classIndex.get(v.class));
  const defaultOf = new Map();
  for (const cls of source.classes) {
    const i = index.get(cls.defaultVariant);
    if (i !== undefined) defaultOf.set(cls.id, i);
  }
  const classRecord = new Map(source.classes.map(c => [c.id, c]));

  // Physical layer: the variant's own value, else NaN. A variant is one consistent body, so a missing value is never
  // borrowed from the class default (that would mix two different vehicles); the behaviour layer below does fall back.
  const fields = new Map();
  const fallbacks = []; // behaviour fallbacks would be listed here; the physical layer has none
  for (const key of Object.keys(FIELDS)) {
    const column = new Float64Array(variants.length).fill(NaN);
    source.variants.forEach((variant, i) => {
      const own = variant.physical?.[key];
      if (usable(own)) column[i] = own.value;
    });
    fields.set(key, column);
  }

  // Behaviour layer: the variant's own value, else its class's, else NaN.
  const behaviour = new Map();
  for (const [engine, keys] of Object.entries(BEHAVIOUR_FIELDS)) {
    for (const key of Object.keys(keys)) {
      const column = new Float64Array(variants.length).fill(NaN);
      source.variants.forEach((variant, i) => {
        const own = variant.behaviour?.[engine]?.[key];
        const inherited = classRecord.get(variant.class).behaviour?.[engine]?.[key];
        if (usable(own)) column[i] = own.value;
        else if (usable(inherited)) column[i] = inherited.value;
      });
      behaviour.set(`${engine}.${key}`, column);
    }
  }

  const records = new Map();
  for (const list of [source.sources, source.models, source.classes, source.variants]) for (const record of list) records.set(record.id, record);

  const composition = new Map();
  for (const [key, shares] of Object.entries(source.composition)) {
    composition.set(key, Object.freeze(Object.entries(shares).map(([id, entry]) => Object.freeze({ variant: index.get(id), share: entry.value }))));
  }

  const occupancy = new Map();
  for (const [host, counts] of Object.entries(source.occupancy)) {
    occupancy.set(host, Object.freeze(Object.entries(counts).map(([count, entry]) => Object.freeze({ passengers: Number(count), share: entry.value }))));
  }

  const warnings = [...dataWarnings];
  const warned = new Set();
  function resolve(id) {
    if (typeof id !== "string" || id === "") return -1;
    const exact = index.get(id);
    if (exact !== undefined) return exact;
    if (defaultOf.has(id)) return defaultOf.get(id);
    // An unknown "<class>.<x>" still carries a usable class: fall back to its default, once-warned so a run notes it.
    const classId = id.slice(0, Math.max(id.indexOf("."), 0));
    const fallback = defaultOf.get(classId);
    if (fallback === undefined) return -1;
    if (!warned.has(id)) {
      warned.add(id);
      warnings.push(`unknown variant "${id}"; using the default of class "${classId}" (${variants[fallback]})`);
    }
    return fallback;
  }

  const value = (i, key) => fields.get(key)?.[i] ?? NaN;

  function view(id, { layer, engine } = {}) {
    if (layer !== "physical" && layer !== "behaviour") throw new Error(`view: layer must be "physical" or "behaviour", not "${layer}"`);
    if (layer === "behaviour" && !Object.hasOwn(BEHAVIOUR_FIELDS, engine)) throw new Error(`view: unknown behaviour engine "${engine}"`);
    const i = resolve(id);
    const out = {};
    if (i >= 0) {
      if (layer === "physical") {
        for (const [key, column] of fields) if (!Number.isNaN(column[i])) out[key] = column[i];
      } else {
        for (const key of Object.keys(BEHAVIOUR_FIELDS[engine])) {
          const v = behaviour.get(`${engine}.${key}`)[i];
          if (!Number.isNaN(v)) out[key] = v;
        }
      }
    }
    // Missing values are omitted rather than NaN so a caller's `?? default` still works.
    return Object.freeze(out);
  }

  return Object.freeze({
    classes, variants, index, classOf, defaultOf, fields, behaviour,
    fallbacks: Object.freeze(fallbacks), warnings,
    resolve, value, view,
    entry: id => records.get(id),
    // Passenger counts with their shares for a host class (empty when none is known): persons besides the operator.
    occupancy: hostClassId => occupancy.get(hostClassId) ?? Object.freeze([]),
    // The "<class>@<host>" mix when it exists, else the plain "<class>" mix.
    composition: (classId, hostClassId) =>
      (hostClassId === undefined ? undefined : composition.get(`${classId}@${hostClassId}`)) ?? composition.get(classId) ?? Object.freeze([]),
  });
}
