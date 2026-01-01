// G32 phase A figure digitiser and extraction record format (design spec 6.1, Task 2 brief).
// axisFromTicks / toleranceFor turn two reference ticks plus a pixel reading error into a value tolerance;
// validateExtraction enforces the g32-figure-v1 record shape; loadFigure reads and validates figures/<name>.
// An unobtainable figure never carries a number: the caller falls back to median_only or record_only.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SCHEMA = "g32-figure-v1";
export const STATUSES = ["extracted", "unobtainable"];
export const METHODS = ["vector", "raster", "transcribed"];
export const FALLBACKS = ["median_only", "record_only"];
export const SCALES = ["linear", "log"];
export const FIGURES_DIR = join(import.meta.dirname, "figures");

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const isStr = (x) => typeof x === "string" && x.length > 0;
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

function checkTick(t, label) {
  if (!isObj(t) || !isNum(t.px) || !isNum(t.value)) throw new Error(`tick ${label} needs finite px and value`);
}

function checkTicks(a, b, scale) {
  if (!SCALES.includes(scale)) throw new Error(`axis scale must be one of ${SCALES.join("|")}, got ${String(scale)}`);
  checkTick(a, "a");
  checkTick(b, "b");
  if (a.px === b.px) throw new Error("axis ticks must be at different pixel positions");
  if (a.value === b.value) throw new Error("axis ticks must have different values");
  if (scale === "log" && !(a.value > 0 && b.value > 0)) throw new Error("log axis ticks must have positive values");
}

// unitsPerPx is value per pixel (absolute) on a linear axis, and natural-log units per pixel on a log axis.
export function axisFromTicks(a, b, scale) {
  checkTicks(a, b, scale);
  const dpx = b.px - a.px;
  if (scale === "linear") {
    const dv = b.value - a.value;
    return { scale, toValue: (px) => a.value + ((px - a.px) * dv) / dpx, unitsPerPx: Math.abs(dv / dpx) };
  }
  const lnRatio = Math.log(b.value / a.value);
  return {
    scale,
    toValue: (px) => a.value * Math.exp(((px - a.px) * lnRatio) / dpx),
    unitsPerPx: Math.abs(lnRatio / dpx),
  };
}

// Linear axis: absolute tolerance in value units. Log axis: relative tolerance exp(err * |ln(b/a)| / |dpx|) - 1.
export function toleranceFor(axis, readingErrorPx) {
  if (!isNum(readingErrorPx) || readingErrorPx < 0) throw new Error("readingErrorPx must be a finite number >= 0");
  if (axis.scale === "log") return Math.exp(readingErrorPx * axis.unitsPerPx) - 1;
  return readingErrorPx * axis.unitsPerPx;
}

// Half of the last printed decimal digit: 0.23 -> 0.005, 12 -> 0.5, 1.5 -> 0.05.
function naturalDecimals(v) {
  const s = String(Math.abs(v));
  const e = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (e) return Math.max(0, (e[2] ? e[2].length : 0) - Number(e[3]));
  return s.includes(".") ? s.split(".")[1].length : 0;
}

// printedDecimals (optional) restores a trailing zero that JSON drops: 0.40 prints two decimals, JSON keeps 0.4.
function halfLastDigit(v, printedDecimals) {
  return 0.5 * 10 ** -(printedDecimals ?? naturalDecimals(v));
}

function fail(rec, msg) {
  throw new Error(`g32 figure record ${isObj(rec) && rec.id !== undefined ? String(rec.id) : "?"}: ${msg}`);
}

function checkAxes(rec) {
  if (rec.axes === null) return;
  if (!isObj(rec.axes)) fail(rec, "axes must be null or {x, y}");
  // An axis that is not numeric (categorical x, panel labels) is null; at least one axis must be read.
  let present = 0;
  for (const k of ["x", "y"]) {
    const ax = rec.axes[k];
    if (ax === null || ax === undefined) continue;
    if (!isObj(ax)) fail(rec, `axes.${k} must be null or {a, b, scale}`);
    try { checkTicks(ax.a, ax.b, ax.scale); } catch (err) { fail(rec, `axes.${k}: ${err.message}`); }
    present++;
  }
  if (present === 0) fail(rec, "axes needs at least one valid axis (x or y)");
}

function checkSource(rec) {
  const s = rec.source;
  if (!isObj(s)) fail(rec, "source missing");
  if (!isStr(s.url)) fail(rec, "source.url missing");
  if (typeof s.accessed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s.accessed)) fail(rec, "source.accessed must be YYYY-MM-DD");
  if (!isStr(s.figure)) fail(rec, "source.figure missing");
  // An unobtainable figure may never have been opened, so its page may be null.
  if (!(rec.status === "unobtainable" && s.page === null) && !(Number.isInteger(s.page) && s.page >= 1)) fail(rec, "source.page must be a positive integer");
  // An unobtainable figure may never have been downloaded, so its hash and size may be null.
  const hashOptional = rec.status === "unobtainable";
  if (!(hashOptional && s.sha256 === null) && !(typeof s.sha256 === "string" && /^[0-9a-f]{64}$/.test(s.sha256))) fail(rec, "source.sha256 must be 64 lowercase hex characters");
  if (!(hashOptional && s.bytes === null) && !(Number.isInteger(s.bytes) && s.bytes > 0)) fail(rec, "source.bytes must be a positive integer");
}

export function validateExtraction(rec) {
  if (!isObj(rec)) throw new Error("g32 figure record must be an object");
  if (rec.schema !== SCHEMA) fail(rec, `schema must be ${SCHEMA}`);
  if (!isStr(rec.id)) fail(rec, "id missing");
  if (!STATUSES.includes(rec.status)) fail(rec, `status must be one of ${STATUSES.join("|")}`);
  if (!METHODS.includes(rec.method)) fail(rec, `method must be one of ${METHODS.join("|")}`);
  if (rec.fallback !== null && rec.fallback !== undefined && !FALLBACKS.includes(rec.fallback)) fail(rec, `fallback must be null or one of ${FALLBACKS.join("|")}`);
  if (rec.notes !== undefined && typeof rec.notes !== "string") fail(rec, "notes must be a string");
  checkSource(rec);
  checkAxes(rec);
  if (rec.reading_error_px !== null && rec.reading_error_px !== undefined && !(isNum(rec.reading_error_px) && rec.reading_error_px >= 0)) fail(rec, "reading_error_px must be null or a finite number >= 0");
  const values = rec.values ?? {};
  const tolerance = rec.tolerance ?? {};
  if (!isObj(values)) fail(rec, "values must be an object");
  if (!isObj(tolerance)) fail(rec, "tolerance must be an object");
  const printed = rec.printed_decimals ?? {};
  if (!isObj(printed)) fail(rec, "printed_decimals must be an object");
  for (const [label, d] of Object.entries(printed)) {
    if (!(label in values)) fail(rec, `printed_decimals ${label} has no value`);
    if (!Number.isInteger(d) || d < 0) fail(rec, `printed_decimals ${label} must be a non-negative integer`);
    const nums = Array.isArray(values[label]) ? values[label] : [values[label]];
    if (nums.some((x) => isNum(x) && d < naturalDecimals(x))) fail(rec, `printed_decimals ${label} is below the decimals of the value`);
  }
  const textValues = rec.text_values ?? [];
  if (!Array.isArray(textValues)) fail(rec, "text_values must be an array");
  textValues.forEach((tv, i) => {
    if (!isObj(tv)) fail(rec, `text_values[${i}] must be an object`);
    if (!isStr(tv.label)) fail(rec, `text_values[${i}] needs a label`);
    if (!isNum(tv.value)) fail(rec, `text_values[${i}] needs a finite value`);
    if (!Number.isInteger(tv.page) || tv.page < 1) fail(rec, `text_values[${i}] needs a page (positive integer)`);
    if (!isStr(tv.quote)) fail(rec, `text_values[${i}] needs a quote`);
  });

  if (rec.status === "unobtainable") {
    // Never a number: a figure that could not be read leaves no values and no tolerances behind.
    if (Object.keys(values).length > 0) fail(rec, "unobtainable record must not carry values");
    if (Object.keys(tolerance).length > 0) fail(rec, "unobtainable record must not carry tolerance");
    if (!isStr(rec.reason)) fail(rec, "unobtainable record needs a reason");
    if (!FALLBACKS.includes(rec.fallback)) fail(rec, `unobtainable record needs a fallback (${FALLBACKS.join("|")})`);
    return;
  }

  if (rec.method === "raster" && (rec.axes === null || !isNum(rec.reading_error_px))) fail(rec, "raster extraction needs at least one axis and reading_error_px");
  for (const [label, v] of Object.entries(values)) {
    const nums = Array.isArray(v) ? v : [v];
    if (nums.length === 0 || !nums.every(isNum)) fail(rec, `value ${label} must be a finite number or a non-empty array of finite numbers`);
    const tol = tolerance[label];
    if (tol === undefined) fail(rec, `value ${label} has no tolerance`);
    if (!isNum(tol) || tol <= 0) fail(rec, `tolerance ${label} must be a finite number > 0`);
    if (rec.method === "transcribed") {
      const half = Math.max(...nums.map((x) => halfLastDigit(x, printed[label])));
      if (tol < half * (1 - 1e-9)) fail(rec, `tolerance ${label} is below half of the last digit (${half})`);
    }
  }
  const textLabels = new Set(textValues.map((tv) => tv.label));
  for (const label of Object.keys(tolerance)) {
    if (!(label in values) && !textLabels.has(label)) fail(rec, `tolerance ${label} has no value`);
    if (!(label in values) && !(isNum(tolerance[label]) && tolerance[label] > 0)) fail(rec, `tolerance ${label} must be a finite number > 0`);
  }
}

// name is a file name under figures/ (".json" appended when missing); dir is overridable for tests.
export function loadFigure(name, dir = FIGURES_DIR) {
  if (!isStr(name) || /[\\/]/.test(name) || name.includes("..")) throw new Error(`g32 figure name must be a plain file name, got ${String(name)}`);
  const file = join(dir, name.endsWith(".json") ? name : `${name}.json`);
  const rec = JSON.parse(readFileSync(file, "utf8"));
  validateExtraction(rec);
  return rec;
}
