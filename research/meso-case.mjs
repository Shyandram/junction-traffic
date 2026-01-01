// junction-meso-case-v1 (spec §8.6): one scenario description that our meso engines, SUMO and the
// LIFT harness all read. Sections are listed in topological order; signals use LIFT's inclusive green.
import { sectionFd } from "./section-fd.mjs";

export const MESO_CASE_SCHEMA = "junction-meso-case-v1";

const SOURCE_KINDS = new Set(["sumo-meso-cases", "lift-config", "synthetic"]);
const GREEN_ORIGINS = new Set(["inclusive", "half-open"]);
// Spec §8.6: the shared output grid is 60 s, aggregated to coarser intervals.
const BIN_S = 60;

const TOP_KEYS = new Set(["schema", "id", "source", "dt_s", "duration_s", "vehicle_length_m", "sections", "routes", "signals", "demand", "measurement"]);
const SECTION_KEYS = new Set(["id", "length_m", "storage_length_m", "lanes", "external", "successors", "turn_successors", "turn_capacity_veh_per_s_lane", "fd"]);

function fail(message) {
  throw new Error(`Invalid meso case: ${message}`);
}
const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonNegative = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isId = (value) => typeof value === "string" && value.length > 0;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function onlyKeys(object, allowed, where) {
  for (const key of Object.keys(object)) if (!allowed.has(key)) fail(`${where} has unknown key ${key}`);
}

function checkSource(source) {
  if (!isObject(source)) fail("source must be an object");
  onlyKeys(source, new Set(["kind", "commit", "notes", "green_origin"]), "source");
  if (!SOURCE_KINDS.has(source.kind)) fail(`source.kind ${source.kind} is not one of ${[...SOURCE_KINDS].join(", ")}`);
  // green_s is always stored in LIFT's inclusive form (ruling R18). green_origin records where it came from:
  // "half-open" (e.g. SUMO, stored as d − dt_s) tells the LIFT harness to apply its float guard; absent = "inclusive".
  if (source.green_origin !== undefined && !GREEN_ORIGINS.has(source.green_origin)) fail(`source.green_origin must be one of ${[...GREEN_ORIGINS].join(", ")}`);
  if (source.commit !== undefined && !isId(source.commit)) fail("source.commit must be a non-empty string");
  if (source.notes !== undefined && !(Array.isArray(source.notes) && source.notes.every((n) => typeof n === "string"))) fail("source.notes must be strings");
}

function checkSections(sections) {
  if (!Array.isArray(sections) || sections.length === 0) fail("sections must be a non-empty array");
  const position = new Map();
  sections.forEach((section, index) => {
    if (!isObject(section) || !isId(section.id)) fail(`section ${index} needs a string id`);
    if (position.has(section.id)) fail(`duplicate section ${section.id}`);
    position.set(section.id, index);
  });
  for (const [index, section] of sections.entries()) {
    const where = `section ${section.id}`;
    onlyKeys(section, SECTION_KEYS, where);
    if (!positive(section.length_m)) fail(`${where} length_m must be positive`);
    if (section.storage_length_m !== undefined && !(positive(section.storage_length_m) && section.storage_length_m <= section.length_m)) {
      fail(`${where} storage_length_m must be positive and at most length_m`);
    }
    if (!Number.isInteger(section.lanes) || section.lanes <= 0) fail(`${where} lanes must be a positive integer`);
    if (typeof section.external !== "boolean") fail(`${where} external must be a boolean`);
    if (!Array.isArray(section.successors)) fail(`${where} successors must be an array`);
    const successors = new Set();
    for (const next of section.successors) {
      if (!position.has(next)) fail(`${where} names unknown successor ${next}`);
      if (position.get(next) <= index) fail(`${where} lists successor ${next} before it; sections must be in topological order`);
      if (successors.has(next)) fail(`${where} repeats successor ${next}`);
      successors.add(next);
    }
    if (section.turn_successors !== undefined) {
      if (!Array.isArray(section.turn_successors)) fail(`${where} turn_successors must be an array`);
      for (const next of section.turn_successors) if (!successors.has(next)) fail(`${where} turn successor ${next} is not a successor`);
      if (section.turn_successors.length > 0 && section.turn_capacity_veh_per_s_lane === undefined) fail(`${where} has turn successors and no turn capacity`);
    }
    if (section.turn_capacity_veh_per_s_lane !== undefined && !positive(section.turn_capacity_veh_per_s_lane)) fail(`${where} turn_capacity_veh_per_s_lane must be positive`);
    try {
      sectionFd(section.fd);
    } catch (error) {
      fail(`${where}: ${error.message}`);
    }
  }
  return position;
}

function checkRoutes(routes, sections, position) {
  if (!Array.isArray(routes) || routes.length === 0) fail("routes must be a non-empty array");
  const ids = new Set();
  for (const route of routes) {
    if (!isObject(route) || !isId(route.id)) fail("every route needs a string id");
    onlyKeys(route, new Set(["id", "sections"]), `route ${route.id}`);
    if (ids.has(route.id)) fail(`duplicate route ${route.id}`);
    ids.add(route.id);
    if (!Array.isArray(route.sections) || route.sections.length === 0) fail(`route ${route.id} needs sections`);
    route.sections.forEach((id, k) => {
      if (!position.has(id)) fail(`route ${route.id} names unknown section ${id}`);
      if (k > 0 && !sections[position.get(route.sections[k - 1])].successors.includes(id)) {
        fail(`route ${route.id} goes ${route.sections[k - 1]} → ${id}, which is not a successor edge`);
      }
    });
  }
  return ids;
}

function checkSignals(signals, position) {
  if (!Array.isArray(signals)) fail("signals must be an array");
  const seen = new Set();
  for (const signal of signals) {
    if (!isObject(signal)) fail("every signal must be an object");
    onlyKeys(signal, new Set(["section_id", "cycle_s", "green_s", "start_in_cycle_s"]), `signal ${signal.section_id}`);
    if (!position.has(signal.section_id)) fail(`signal on unknown section ${signal.section_id}`);
    if (seen.has(signal.section_id)) fail(`two signals on section ${signal.section_id}`);
    seen.add(signal.section_id);
    if (!positive(signal.cycle_s)) fail(`signal ${signal.section_id} cycle_s must be positive`);
    if (!(nonNegative(signal.green_s) && signal.green_s <= signal.cycle_s)) fail(`signal ${signal.section_id} green_s must lie in [0, cycle_s]`);
    if (!(nonNegative(signal.start_in_cycle_s) && signal.start_in_cycle_s < signal.cycle_s)) fail(`signal ${signal.section_id} start_in_cycle_s must lie in [0, cycle_s)`);
  }
}

function checkDemand(demand, routeIds) {
  if (!isObject(demand)) fail("demand must be an object");
  if (demand.kind === "trips") {
    onlyKeys(demand, new Set(["kind", "trips"]), "demand");
    if (!Array.isArray(demand.trips)) fail("demand.trips must be an array");
    const ids = new Set();
    for (const trip of demand.trips) {
      if (!isObject(trip) || !isId(trip.id)) fail("every trip needs a string id");
      onlyKeys(trip, new Set(["id", "route_id", "request_s"]), `trip ${trip.id}`);
      if (ids.has(trip.id)) fail(`duplicate trip ${trip.id}`);
      ids.add(trip.id);
      if (!routeIds.has(trip.route_id)) fail(`trip ${trip.id} names unknown route ${trip.route_id}`);
      if (!nonNegative(trip.request_s)) fail(`trip ${trip.id} request_s must be non-negative`);
    }
  } else if (demand.kind === "lift-generated") {
    onlyKeys(demand, new Set(["kind", "time_interval_s", "per_route"]), "demand");
    if (!positive(demand.time_interval_s)) fail("demand.time_interval_s must be positive");
    if (!isObject(demand.per_route)) fail("demand.per_route must be an object");
    // LIFT objects/path.py _fill_demand reads DEMAND[path.id] for every path.
    for (const id of Object.keys(demand.per_route)) if (!routeIds.has(id)) fail(`demand names unknown route ${id}`);
    for (const id of routeIds) {
      const counts = demand.per_route[id];
      if (!Array.isArray(counts) || !counts.every((n) => Number.isInteger(n) && n >= 0)) fail(`demand for route ${id} must be non-negative integer counts`);
    }
  } else {
    fail(`demand.kind ${demand.kind} is not trips or lift-generated`);
  }
}

function checkMeasurement(measurement) {
  if (!isObject(measurement)) fail("measurement must be an object");
  onlyKeys(measurement, new Set(["bin_s", "aggregate_s"]), "measurement");
  if (measurement.bin_s !== BIN_S) fail(`measurement.bin_s must be ${BIN_S}`);
  if (!(positive(measurement.aggregate_s) && Number.isInteger(measurement.aggregate_s / BIN_S))) fail(`measurement.aggregate_s must be a positive multiple of ${BIN_S}`);
}

export function validateMesoCase(raw) {
  if (!isObject(raw)) fail("expected an object");
  onlyKeys(raw, TOP_KEYS, "case");
  if (raw.schema !== MESO_CASE_SCHEMA) fail(`schema must be ${MESO_CASE_SCHEMA}`);
  if (!isId(raw.id)) fail("id must be a non-empty string");
  checkSource(raw.source);
  for (const key of ["dt_s", "duration_s", "vehicle_length_m"]) if (!positive(raw[key])) fail(`${key} must be positive`);
  const position = checkSections(raw.sections);
  const routeIds = checkRoutes(raw.routes, raw.sections, position);
  checkSignals(raw.signals, position);
  checkDemand(raw.demand, routeIds);
  checkMeasurement(raw.measurement);
  return structuredClone(raw);
}

// LIFT link.py:82 holds the exit unless (start + t) mod cycle <= green, an inclusive test.
// Computed in integer ticks so phase boundaries do not drift with float time.
export function signalHeld(signal, tick, dt_s) {
  if (!Number.isInteger(tick) || tick < 0) throw new Error(`Invalid signal tick ${tick}`);
  const start = Math.round(signal.start_in_cycle_s / dt_s);
  const cycle = Math.round(signal.cycle_s / dt_s);
  const green = Math.round(signal.green_s / dt_s);
  return (start + tick) % cycle > green;
}

export function heldExits(mesoCase, tick) {
  const bySection = new Map(mesoCase.signals.map((signal) => [signal.section_id, signal]));
  const held = [];
  for (const section of mesoCase.sections) {
    const signal = bySection.get(section.id);
    if (signal && signalHeld(signal, tick, mesoCase.dt_s)) held.push(section.id);
  }
  return held;
}
