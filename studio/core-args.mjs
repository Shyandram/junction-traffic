// Argument building for core entry points: option values from a client are validated against the catalog schema
// and turned into argv. Shared by Studio jobs and the experiment runner so both launch the core the same way.
import { readdir, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { selectSiteBounds } from "../research/site-selection.mjs";
import { hasGeographicBounds, REGION_LIMIT_M, regionLimitFor, regionSize } from "./js/region-bounds.js";
import { parseSite } from "./site-input.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OSM_DIR = join(ROOT, "studio", "runs", "osm");
const SKIP_DIRS = new Set(["node_modules", ".git", "runs", ".junction-amit-a05"]);

export function inside(base, target) {
  const path = relative(base, target);
  return path === "" || (!path.startsWith("..") && !path.includes(":") && !path.startsWith(sep));
}

// Project-relative paths ("/"-separated) of files under `base` that match; bounded in depth and count.
export async function findFiles(predicate, base = ROOT, depth = 0, found = []) {
  if (depth > 5 || found.length > 200) return found;
  let entries;
  try { entries = await readdir(base, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const path = join(base, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) await findFiles(predicate, path, depth + 1, found);
    } else if (predicate(entry.name, path)) found.push(relative(ROOT, path).split(sep).join("/"));
  }
  return found;
}

export async function validateSitePath(value, label) {
  const path = resolve(ROOT, String(value));
  if (!(inside(join(ROOT, "research", "fixtures"), path) || inside(OSM_DIR, path)) || extname(path).toLowerCase() !== ".json") {
    throw Object.assign(new Error(`「${label}」需為 research/fixtures 或 studio/runs/osm 內的 JSON。`), { status: 400 });
  }
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw Object.assign(new Error(`找不到 ${value}。`), { status: 400 });
  return path;
}

// A freeway request (`freeway: true`, set by the region panel's checkbox) is a C++ run of a region with a motorway; the
// server checks the motorway once the snapshot is known (studio/server.mjs). Anything else keeps the ordinary 3 km context.
export function freewayContext(options) {
  return options?.freeway === true ? { engine: "cpp", hasMotorway: true } : {};
}

// `context` ({ engine, hasMotorway }) is optional; without it the limit is the ordinary 3 km (v0.4 T8, decision D4).
export function regionSelection(bounds, context = {}) {
  const invalid = message => Object.assign(new Error(message), { status: 400 });
  if (!hasGeographicBounds(bounds)) throw invalid("框選座標無效。範圍須有寬高且不可跨越日期變更線。");
  const limit = regionLimitFor(context);
  if (regionSize(bounds).longest > limit) {
    throw invalid(limit === REGION_LIMIT_M ? "框選範圍的寬與高皆不得超過 3 公里。" : `框選範圍的寬與高皆不得超過 ${limit / 1000} 公里。`);
  }
  return selectSiteBounds(bounds).area;
}

// Validate option values from the client against the catalog schema and build argv.
export async function buildArgs(entry, options = {}) {
  const argv = [...entry.args];
  const positional = [];
  const rectangle = entry.id === "package-site" && options.bounds !== undefined;
  if (rectangle) argv.push("--bounds", JSON.stringify(regionSelection(options.bounds, freewayContext(options)).bounds));
  for (const option of entry.options) {
    if (rectangle && ["site", "half"].includes(option.key)) continue;
    let value = options[option.key];
    if (value === undefined || value === "" || value === null) value = option.default;
    if (value === undefined || value === "") {
      if (option.required) throw Object.assign(new Error(`缺少「${option.label}」。`), { status: 400 });
      continue;
    }
    let text;
    if (option.type === "integer") {
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < option.min || number > option.max) {
        throw Object.assign(new Error(`「${option.label}」需為 ${option.min}～${option.max} 的整數。`), { status: 400 });
      }
      text = String(number);
    } else if (option.type === "enum") {
      text = String(value);
      if (!option.values.includes(text)) throw Object.assign(new Error(`「${option.label}」不在可選範圍。`), { status: 400 });
    } else if (option.type === "number") {
      const number = Number(value);
      if (!Number.isFinite(number) || number < option.min || number > option.max) {
        throw Object.assign(new Error(`「${option.label}」需為 ${option.min}～${option.max} 的數值。`), { status: 400 });
      }
      text = String(number);
    } else if (option.type === "text") {
      // Free text is passed as one argv item (no shell), but still restricted to the catalog's pattern.
      // A repeatable option takes several items separated by spaces or semicolons, each sent as its own flag.
      text = String(value).trim();
      const items = option.multiple ? text.split(/[\s;]+/).filter(Boolean) : [text];
      const valid = new RegExp(`^(?:${option.pattern})$`);
      // The length limit applies to each item (a split crossing with two 11-digit controllers is about 35 characters).
      if (!items.length || items.length > 8 || items.some(item => item.length > (option.maxLength ?? 80)) || !items.every(item => valid.test(item))) {
        throw Object.assign(new Error(`「${option.label}」格式不符（${option.hint ?? option.pattern}）。`), { status: 400 });
      }
      if (option.multiple) {
        for (const item of items) argv.push(option.flag, item);
        continue;
      }
    } else if (option.type === "flag") {
      if (value === true || value === "true" || value === "on") argv.push(option.flag);
      continue;
    } else if (option.type === "coordinate") {
      // Same parser as the core (plus place-link pins); the core receives a form it accepts.
      text = parseSite(String(value)).core;
    } else if (option.type === "osm-file" || option.type === "site-data") {
      text = await validateSitePath(value, option.label);
    } else if (option.type === "manifest" || option.type === "json-file") {
      const path = resolve(ROOT, String(value));
      if (!inside(ROOT, path) || extname(path).toLowerCase() !== ".json") {
        throw Object.assign(new Error(`「${option.label}」需為專案內的 JSON 檔。`), { status: 400 });
      }
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) throw Object.assign(new Error(`找不到 ${value}。`), { status: 400 });
      text = path;
    } else {
      throw Object.assign(new Error(`Unsupported option type ${option.type}`), { status: 500 });
    }
    if (option.positional) positional.push(text);
    else argv.push(option.flag, text);
  }
  // A positional that starts with "-" (a southern or western coordinate such as -33.85,151.21) would be read as an
  // option by node:util parseArgs, so it goes last, after the "--" terminator. Use withArgs() to add flags later.
  if (positional.some(item => item.startsWith("-"))) return [...argv, "--", ...positional];
  return [...positional, ...argv];
}

// The parameter values a run actually uses: submitted values, else catalog defaults, normalised the way buildArgs
// reads them, so records of equivalent runs hash alike. Validation stays in buildArgs.
export function effectiveParameters(entry, options = {}) {
  const given = options !== null && typeof options === "object" && !Array.isArray(options) ? options : {};
  const rectangle = entry.id === "package-site" && given.bounds !== undefined;
  const parameters = rectangle ? { bounds: regionSelection(given.bounds, freewayContext(given)).bounds } : {};
  for (const option of entry.options ?? []) {
    if (rectangle && ["site", "half"].includes(option.key)) continue;
    let value = given[option.key];
    if (value === undefined || value === "" || value === null) value = option.default;
    if (value === undefined || value === "" || value === null) continue;
    if (option.type === "flag") parameters[option.key] = value === true || value === "true" || value === "on";
    else if (option.type === "integer" || option.type === "number") parameters[option.key] = Number(value);
    else parameters[option.key] = String(value);
  }
  return parameters;
}

// Append flags (export directory, port) before the "--" terminator, if there is one.
export function withArgs(args, extra) {
  const end = args.indexOf("--");
  return end < 0 ? [...args, ...extra] : [...args.slice(0, end), ...extra, ...args.slice(end)];
}
