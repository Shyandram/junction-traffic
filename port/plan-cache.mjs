// Keeps the plans of real places on disk between processes. The plan (planSiteScenario) is the slow part of opening a place and takes
// no seed; the scenario of each seed is still made from it. Off unless a directory is given: JUNCTION_PLAN_CACHE=<directory>.
// An entry is found only by the same map, surroundings, area, settings, planner files and Node; the directory can be emptied at any time.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";

import { mapAddonPath, mapStep } from "../research/map-core.mjs";
import { planSiteScenario } from "../research/site-scenario.mjs";
import { placeVerticalProfiles } from "../research/site-vertical-profiles.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PLANNER = "research/site-scenario.mjs";
// What the planner's files read besides each other. A place's height record goes into the key of its plan.
export const PLAN_DATA = ["taipei-bus-routes.json"].map(name => `research/fixtures/demand-counts/${name}`);
const HASH_BYTES = 32;

const sha = parts => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

// The files that decide a plan: the planner, all it imports, and its data. Paths from `root`, sorted.
export function programFiles(root = ROOT, entry = PLANNER, data = PLAN_DATA) {
  const found = new Set(data), queue = [resolve(root, entry)];
  while (queue.length) {
    const path = queue.pop(), name = relative(root, path);
    if (found.has(name)) continue;
    found.add(name);
    for (const [, to] of readFileSync(path, "utf8").matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      queue.push(resolve(dirname(path), to));
    }
  }
  return [...found].sort();
}

// One hash of the content of those files, or null if a program file cannot be read: then nothing is kept. No git is needed.
export function programHash(root = ROOT, entry = PLANNER, data = PLAN_DATA) {
  try {
    return sha(programFiles(root, entry, data).flatMap(name => {
      let content = "absent"; // a data file the public copy does not carry
      try {
        content = sha([readFileSync(resolve(root, name))]);
      } catch (error) {
        if (error.code !== "ENOENT" || !data.includes(name)) throw error;
      }
      return [name, "\0", content];
    })).toString("hex");
  } catch {
    return null;
  }
}

// Read when the program starts: a file changed under a running process is not what the process runs.
let program;
const ownProgram = () => {
  if (program !== undefined) return program;
  program = programHash();
  // The C++ of the map step is part of the program where it runs (research/map-core.mjs).
  if (program && mapStep !== "js") program = sha([program, mapStep, readFileSync(mapAddonPath)]).toString("hex");
  return program;
};
if (process.env.JUNCTION_PLAN_CACHE) ownProgram();

function keyOf(hash, bytes, area, settings) {
  const mapHash = sha([bytes]).toString("hex");
  // Every setting there is, so that one added later is not forgotten.
  const rows = Object.keys(settings).sort().map(name => [name,
    sha([settings[name] instanceof Uint8Array ? settings[name] : serialize(settings[name])]).toString("hex")]);
  return sha([JSON.stringify(["junction-plan-v1", process.version, process.versions.tz, process.arch, hash, mapHash,
    sha([placeVerticalProfiles(mapHash) ?? ""]).toString("hex"), area, rows])]);
}

// The stored plan, or null: missing, cut short, damaged or another's.
function read(path, key) {
  try {
    const entry = readFileSync(path), body = entry.subarray(HASH_BYTES);
    return sha([key, body]).equals(entry.subarray(0, HASH_BYTES)) ? deserialize(body) : null;
  } catch {
    return null;
  }
}

function write(directory, path, key, plan) {
  const aside = `${path}.${randomUUID()}.tmp`; // several processes may store the same plan
  try {
    const body = serialize(plan);
    try { mkdirSync(directory); } catch { /* there already, or the write below says why not */ }
    writeFileSync(aside, Buffer.concat([sha([key, body]), body]));
    renameSync(aside, path);
  } catch (error) {
    process.stderr.write(`plan not kept in ${directory}: ${error.message}\n`);
    try { rmSync(aside, { force: true }); } catch { /* the directory is none */ }
  }
}

// planSiteScenario(bytes, area, settings), from `directory` if it is there. Returns { plan, cached }. `hash` and `make` are for tests.
export function cachedPlan(bytes, area, settings, { directory = process.env.JUNCTION_PLAN_CACHE, hash, make = planSiteScenario } = {}) {
  // Where C++ and JavaScript are compared, nothing is taken from a store.
  if (!directory || mapStep === "check") return { plan: make(bytes, area, settings), cached: false };
  const running = hash === undefined ? ownProgram() : hash;
  if (!running) return { plan: make(bytes, area, settings), cached: false };
  const key = keyOf(running, bytes, area, settings), path = join(directory, `${key.toString("hex")}.plan`);
  const stored = read(path, key);
  if (stored) return { plan: stored, cached: true };
  const plan = make(bytes, area, settings);
  write(directory, path, key, plan); // before anything is built from the plan
  return { plan, cached: false };
}
