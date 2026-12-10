// compileParameterSet: validation of a parameter set, resolution of legacy-snapshot pointers, and the pooled lookup.
// A compiled set is data plus a lookup. It samples nothing: sampling is sampler.js, and engine-owned draws are only recorded.
import { DATA } from "../data/index.js";
import { buildPurposes } from "./purposes.js";
import { lookupChain, GROUPS, LEVELS, groupOf } from "./pooling.js";
import { DIMENSIONS, DYNAMIC_FEATURES, QUANTITIES, SITUATIONS, boundsOf, dimensionsOf } from "./quantities.js";

const TAGS = ["[選擇]", "[cited]", "[假設]"];
const PROVENANCE_TAGS = ["[cited]", "[假設]"];
// v0.9 T10: a fitted value carries "fit:<procedure id>" (spec D7: the provenance of a parameter is [cited], [假設] or fit:<id>). No set holds one before the
// calibration tasks; the check only keeps this compiler and the C++ loader (native/core/world/behaviour/parameter_set.cpp) accepting the same tags.
const isFitTag = tag => typeof tag === "string" && /^fit:\S+$/u.test(tag);
const entryTagOk = tag => TAGS.includes(tag) || isFitTag(tag);
const provenanceTagOk = tag => PROVENANCE_TAGS.includes(tag) || isFitTag(tag);
const isFiniteNumber = value => typeof value === "number" && value === value && value !== Infinity && value !== -Infinity;
const isText = value => typeof value === "string" && value !== "";

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function legacyValue(legacy, pointer) {
  const types = legacy?.[pointer?.engine]?.types;
  const type = types !== undefined && Object.hasOwn(types, pointer.type) ? types[pointer.type] : undefined;
  const values = type?.values;
  const value = values !== undefined && Object.hasOwn(values, pointer.key) ? values[pointer.key] : undefined;
  return isFiniteNumber(value) ? value : undefined;
}

const ENTRY_FIELDS = ["engine", "quantity", "level", "key", "median", "legacy", "sigma", "loadings", "gamma", "gammaSigma", "delta", "provenance",
  "note", "inventory", "tag", "codeRef", "citation"];
const EXISTING_FIELDS = ["id", "engine", "form", "inventory", "codeRefs", "values", "base", "note", "tag"];

function compileEntry(raw, { legacy, quantities, classes }) {
  const name = `entry ${raw?.engine}.${raw?.quantity} at ${raw?.level}:${raw?.key}`;
  const fail = message => { throw new Error(`${name}: ${message}`); };
  for (const field of Object.keys(raw)) if (!ENTRY_FIELDS.includes(field)) fail(`unknown field "${field}"`);
  const quantity = quantities.find(q => q.engine === raw.engine && q.quantity === raw.quantity);
  if (quantity === undefined) fail(`unknown quantity ${raw.engine}.${raw.quantity}`);
  if (!LEVELS.includes(raw.level)) fail(`level "${raw.level}" is not one of ${LEVELS.join(", ")}`);
  if (raw.level === "class" && !(classes.some(c => c.domain === "vehicle" && c.id === raw.key))) fail(`class key "${raw.key}" is not a vehicle class in the library`);
  if (raw.level === "group" && !Object.hasOwn(GROUPS, raw.key)) fail(`group key "${raw.key}" is not one of ${Object.keys(GROUPS).join(", ")}`);
  if (raw.level === "all" && raw.key !== "all") fail('key must be "all" at level all');
  if (raw.level === "prior" && raw.key !== "prior") fail('key must be "prior" at level prior');

  const hasMedian = raw.median !== undefined;
  const hasLegacy = raw.legacy !== undefined;
  if (hasMedian === hasLegacy) fail("exactly one of median or legacy is required");
  let median = raw.median;
  if (hasLegacy) {
    median = legacyValue(legacy, raw.legacy);
    if (median === undefined) fail(`legacy path ${raw.legacy?.engine}.types.${raw.legacy?.type}.values.${raw.legacy?.key} is not a finite number`);
  }
  if (!isFiniteNumber(median)) fail("median must be a finite number");
  if (!isFiniteNumber(raw.sigma) || raw.sigma < 0) fail("sigma must be finite and >= 0");
  const bounds = boundsOf(quantity);
  if (median < bounds[0] || median > bounds[1]) fail(`median ${median} is outside the bounds [${bounds[0]}, ${bounds[1]}]`);
  if (quantity.family === "lognormal" && !(median > 0)) fail("median must be > 0 for a lognormal quantity");
  if (quantity.family === "logitnormal" && !(median > 0 && median < 1)) fail("median must be in (0, 1) for a logitnormal quantity");

  const loadings = raw.loadings ?? {};
  const gamma = raw.gamma ?? {};
  const gammaSigma = raw.gammaSigma ?? {};
  const delta = raw.delta ?? {};
  const provenance = raw.provenance ?? {};
  const allowed = raw.level === "class" ? dimensionsOf(raw.key) : (raw.level === "group" && raw.key === "two_wheel" ? DIMENSIONS : DIMENSIONS.slice(0, 2));
  for (const key of Object.keys(loadings)) {
    if (!DIMENSIONS.includes(key)) fail(`unknown loading "${key}"`);
    if (!isFiniteNumber(loadings[key])) fail(`loading ${key} must be a finite number`);
    if (loadings[key] !== 0 && !allowed.includes(key)) fail(`loading on dimension ${key} which level ${raw.level} key ${raw.key} lacks`);
    if (loadings[key] !== 0 && quantity.kind === "decision" && (key === "z1" || key === "z2")) fail("cross-behaviour loading is 0 until sourced (D4b, V1)");
  }
  for (const key of Object.keys(gamma)) {
    if (!SITUATIONS.includes(key)) fail(`unknown situation "${key}" in gamma`);
    if (!isFiniteNumber(gamma[key])) fail(`gamma ${key} must be a finite number`);
  }
  for (const key of Object.keys(gammaSigma)) {
    if (!SITUATIONS.includes(key)) fail(`unknown situation "${key}" in gammaSigma`);
    if (!isFiniteNumber(gammaSigma[key])) fail(`gammaSigma ${key} must be a finite number`);
    if (gammaSigma[key] !== 0) fail("variance shift is 0 until sourced (D8c, V2)");
  }
  for (const key of Object.keys(delta)) {
    if (!DYNAMIC_FEATURES.includes(key)) fail(`unknown dynamic feature "${key}" in delta`);
    if (!isFiniteNumber(delta[key])) fail(`delta ${key} must be a finite number`);
    if (delta[key] !== 0) fail(key === "cut_in" || key === "memory" ? `${key} is off by D9b (V3)` : "dynamic-state form is defined in phase 3 (D9b)");
  }
  for (const [group, names] of [["loadings", loadings], ["gamma", gamma]]) {
    for (const key of Object.keys(names)) {
      if (names[key] !== 0 && !provenanceTagOk(provenance[`${group}.${key}`])) {
        fail(`non-zero coefficient ${group}.${key} needs provenance "[cited]" or "[假設]" (spec 3.2)`);
      }
    }
  }
  if (!entryTagOk(raw.tag)) fail(`tag must be one of ${TAGS.join(", ")} or fit:<procedure id>`);
  if (!Array.isArray(raw.inventory) || raw.inventory.length === 0 || !raw.inventory.every(isText)) fail("inventory must be a non-empty array of IDs");
  if (raw.tag === "[cited]" && raw.level !== "prior") fail("[cited] is only for a prior-level entry");
  if (raw.level === "prior" && !(raw.tag === "[cited]" && isText(raw.citation))) fail('a prior entry must be tagged "[cited]" with a citation (D17a)');
  if (raw.codeRef !== undefined && !(isText(raw.codeRef?.file) && isText(raw.codeRef?.needle))) fail("codeRef needs file and needle");

  return {
    engine: raw.engine, quantity: raw.quantity, family: quantity.family, median, sigma: raw.sigma,
    loadings: { ...loadings }, gamma: { ...gamma }, gammaSigma: { ...gammaSigma }, delta: { ...delta }, bounds,
    kind: quantity.kind, unit: quantity.unit, sourceLevel: raw.level, sourceKey: raw.key,
    inventory: [...raw.inventory], tag: raw.tag, provenance: { ...provenance },
    ...(raw.note !== undefined && { note: raw.note }), ...(raw.codeRef !== undefined && { codeRef: { ...raw.codeRef } }),
    ...(raw.citation !== undefined && { citation: raw.citation }),
  };
}

function compileExisting(raw, legacy) {
  const fail = message => { throw new Error(`existing record ${raw?.id}: ${message}`); };
  if (!isText(raw?.id) || !isText(raw.engine) || !isText(raw.form)) fail("id, engine and form are required");
  if (!TAGS.includes(raw.tag)) fail(`tag must be one of ${TAGS.join(", ")}`);
  if (!Array.isArray(raw.inventory) || raw.inventory.length === 0 || !raw.inventory.every(isText)) fail("inventory must be a non-empty array of IDs");
  if (!Array.isArray(raw.codeRefs) || !raw.codeRefs.every(ref => isText(ref?.file) && isText(ref?.needle))) fail("codeRefs must be {file, needle} entries");
  for (const field of Object.keys(raw)) if (!EXISTING_FIELDS.includes(field)) fail(`unknown field "${field}"`);
  if (raw.values !== null && (typeof raw.values !== "object" || Array.isArray(raw.values) || !Object.values(raw.values).every(isFiniteNumber))) {
    fail("values must be null or an object of finite numbers");
  }
  if (!isText(raw.note)) fail("note must be a non-empty string");
  if (raw.base !== undefined) {
    if (!(isText(raw.base?.engine) && isText(raw.base.type) && Array.isArray(raw.base.keys) && raw.base.keys.length > 0 && raw.base.keys.every(isText))) {
      fail("base needs engine, type and a non-empty keys array");
    }
    for (const key of raw.base.keys) {
      if (legacyValue(legacy, { engine: raw.base.engine, type: raw.base.type, key }) === undefined) fail(`legacy path ${raw.base.engine}.types.${raw.base.type}.values.${key} is not a finite number`);
    }
  }
  return {
    id: raw.id, engine: raw.engine, form: raw.form, inventory: [...raw.inventory], codeRefs: raw.codeRefs.map(ref => ({ file: ref.file, needle: ref.needle })),
    values: raw.values === null ? null : { ...raw.values },
    ...(raw.base !== undefined && { base: { engine: raw.base.engine, type: raw.base.type, keys: [...raw.base.keys] } }), note: raw.note, tag: raw.tag,
  };
}

export function compileParameterSet(set, { legacy = DATA.legacy, quantities = QUANTITIES, classes = DATA.classes } = {}) {
  if (!isText(set?.modelVersion)) throw new Error("modelVersion must be a non-empty string");
  const entries = [];
  const index = new Map();
  for (const raw of set.entries ?? []) {
    const compiled = compileEntry(raw, { legacy, quantities, classes });
    const id = `${compiled.engine}.${compiled.quantity}`;
    const slot = `${compiled.sourceLevel}:${compiled.sourceKey}`;
    if (!index.has(id)) index.set(id, new Map());
    if (index.get(id).has(slot)) throw new Error(`entry ${id} at ${compiled.sourceLevel}:${compiled.sourceKey}: duplicate (engine, quantity, level, key)`);
    index.get(id).set(slot, compiled);
    entries.push(compiled);
  }
  const records = new Map();
  for (const raw of set.existing ?? []) {
    const record = compileExisting(raw, legacy);
    if (records.has(record.id)) throw new Error(`duplicate existing record ${record.id}`);
    records.set(record.id, deepFreeze(record));
  }
  const compiled = {
    modelVersion: set.modelVersion,
    purposes: buildPurposes(quantities), // the branded registry itself: createStream rejects a copy
    entries: deepFreeze(entries),
    lookup(engine, quantity, classId) {
      const slots = index.get(`${engine}.${quantity}`);
      for (const [level, key] of lookupChain(classId)) {
        const found = slots?.get(`${level}:${key}`);
        if (found !== undefined) return found;
      }
      throw new Error(`no parameter for ${engine}.${quantity} at class ${classId}, group ${groupOf(classId)}, all or prior`);
    },
    existing(id) {
      if (!records.has(id)) throw new Error(`unknown existing record ${id}`);
      return records.get(id);
    },
    sampleExisting(id) {
      throw new Error(`existing-code distribution ${id} is engine-owned in phase 1a`);
    },
  };
  return Object.freeze(compiled);
}
