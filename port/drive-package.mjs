// Makes a real place ready for the direct path (native/drive, junction_gym/direct.py), which then needs no Node: the files the core
// reads, drive.json with what the car's driver is told besides, and reset.json with what a reset replies once.
//   node drive-package.mjs PLACE DIRECTORY     PLACE is the `place` of a reset, as JSON; prints the scenario's hash
//   node drive-package.mjs --many PLACE DIRECTORY    PLACE's id, seed or both are lists: one directory each, DIRECTORY/<id>/seed-<seed>
//   node drive-package.mjs                     for each line {"type": "package", "place": ..., "directory": ...} of stdin
// The first two add prepared.json: what the directory holds and which program wrote it. JunctionEnv(prepared=) opens such a directory
// without Node and refuses it for anything else.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mapCore, mapCounts, mapStep } from "../research/map-core.mjs";
import { CAR } from "../research/site-stop-clearance.mjs";
import { LIGHT } from "../studio/js/drive-info.js";
import { WAIT_LABELS } from "../studio/js/sources/common.js";
import { mapToDriven, placeMap, placeSummary, zonePieces } from "./place-map.mjs";
import { buildPlace, PLACE_DEFAULTS, placeFiles } from "./place.mjs";
import { kitOfBuild } from "./place-kit.mjs";
import { PLAN_DATA, programFiles } from "./plan-cache.mjs";
import { visibilityScene } from "./visibility.mjs";
import { verticalProfilesPath } from "../research/site-vertical-profiles.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sha256 = data => createHash("sha256").update(data).digest("hex");
// By path from the project's root, null where this copy of the project has no such file.
export const hashFiles = paths => Object.fromEntries(paths.map(path => {
  try {
    return [path, sha256(readFileSync(resolve(ROOT, path)))];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [path, null];
  }
}));
// Every program and data file that decides what is written here, but for those of the place.
export const packagerFiles = () => programFiles(ROOT, "port/drive-package.mjs", [...PLAN_DATA, "research/vehicle-body-shapes.json"]);

/** Those files and the place's own, each with its hash. */
export function placeProgram(spec, program) {
  const heights = verticalProfilesPath(sha256(readFileSync(resolve(ROOT, placeFiles(spec)[0]))));
  return { ...program, ...hashFiles([...placeFiles(spec), ...(heights ? [heights] : [])]) };
}

/** The directory's files, [name, text] in the order of writing. */
export function driveFiles(build, spec, program) {
  const { files, limits, ego, place } = build;
  const map = mapToDriven(files), stepNs = build.scenario.manifest.step_ns;
  // A whole-number key would stand first in a JavaScript object whatever the order; the library keeps the order it is given.
  const odd = (map.signal_groups ?? []).find(row => /^\d+$/.test(row.id));
  if (odd) throw new Error(`the direct path cannot name a signal group ${odd.id}, a whole number`);
  const { buildings } = place.visibility ? visibilityScene(place.surroundings, map.coordinate_frame.origin, place.country, place.footprints) : { buildings: null };
  const drive = {
    format: "junction-drive-v1", scenario_sha256: build.scenarioSha256,
    ego: { id: ego.id, entry_tick: ego.entryTick, desired_mps: ego.desired_mps },
    limits: { step_s: stepNs / 1e9, duration_ticks: limits.durationTicks, entry_cap_ticks: limits.entryCapTicks,
      blocked_s: limits.egoBlockedS, blocked_ticks: Math.round(limits.egoBlockedS * 1e9 / stepNs) },
    tell: { signal_timing: place.signalTiming, visibility: place.visibility, ground_truth: place.groundTruth },
    car_length_m: CAR.length,
    zone_pieces: Object.fromEntries([...zonePieces(map)].map(([id, pieces]) => [id, Object.fromEntries(pieces)])),
    buildings, wait_words: WAIT_LABELS, light_words: LIGHT,
  };
  const reset = { scenario_sha256: build.scenarioSha256, place: placeSummary(build), map: placeMap(map) };
  const written = [...files, ["reset.json", JSON.stringify(reset)], ["drive.json", JSON.stringify(drive)]]; // drive.json last: a directory with it is whole
  if (program) {
    written.unshift(["prepared.json", JSON.stringify({ format: "junction-prepared-v1", place: spec, defaults: PLACE_DEFAULTS,
      program: placeProgram(spec, program),
      files: Object.fromEntries(written.map(([name, text]) => [name, sha256(text)])) })]);
  }
  return written;
}

// JUNCTION_MAP_STEP=check: what native/map makes of the place's stored form is every one of those files, byte for byte.
export function checkStoredPlace(build, spec, written, program, kit = kitOfBuild(build, spec, program)) {
  const [[, hash], ...made] = JSON.parse(mapCore.openPlace(kit, JSON.stringify(spec)));
  const own = made.filter(([name]) => program || name !== "prepared.json");
  const differs = what => { throw new Error(`the place opened in C++ differs from JavaScript: ${what}`); };
  if (hash !== build.scenarioSha256) {
    const at = written.findIndex(([name, text], i) => own[i]?.[0] !== name || own[i][1] !== text && !["reset.json", "drive.json", "prepared.json"].includes(name));
    differs(at < 0 ? "the scenario's hash" : written[at][0]);
  }
  if (own.length !== written.length) differs(`the files ${own.map(([name]) => name)} for ${written.map(([name]) => name)}`);
  written.forEach(([name, text], i) => { if (own[i][0] !== name || own[i][1] !== text) differs(name); });
  mapCounts.places++;
}

// program: hashFiles(packagerFiles()), taken before the first place is built; with it the directory gets its prepared.json.
export function writeDrivePackage(spec, directory, { program, planCache } = {}) {
  const build = buildPlace(spec, { planCache }), written = driveFiles(build, spec, program);
  if (mapStep === "check") checkStoredPlace(build, spec, written, program);
  mkdirSync(directory, { recursive: true });
  rmSync(join(directory, "drive.json"), { force: true }); // of an earlier writing: not whole until the end
  for (const [name, text] of written) writeFileSync(join(directory, name), text);
  return build.scenarioSha256;
}

// Every id with every seed; a place that cannot be made is told and the others are still made. Returns how many failed.
export function writeMany({ id, seed = PLACE_DEFAULTS.seed, ...rest }, directory, say = console.log) {
  const program = hashFiles(packagerFiles()), stored = process.env.JUNCTION_PLAN_CACHE;
  const plans = stored ?? mkdtempSync(join(tmpdir(), "junction-plans-")); // a plan serves every seed
  let failed = 0;
  try {
    for (const one of [id].flat()) for (const number of [seed].flat()) {
      const to = join(directory, one ?? "area", `seed-${number}`);
      try {
        say(`${writeDrivePackage({ ...(one !== undefined && { id: one }), ...rest, seed: number }, to, { program, planCache: plans })} ${to}`);
      } catch (error) {
        failed++;
        say(`failed ${to}: ${error.message}`);
      }
    }
  } finally {
    if (!stored) rmSync(plans, { recursive: true, force: true });
  }
  return failed;
}

function answer(message) {
  try {
    switch (message.type) {
      case "package": return { type: "package_ok", scenario_sha256: writeDrivePackage(message.place, message.directory) };
      case "close": return { type: "close_ok" };
      default: throw new Error(`unknown message type ${message.type}`);
    }
  } catch (error) {
    return { type: "error", code: "invalid_request", message: error.message, fatal: false };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const many = process.argv[2] === "--many", [place, directory] = process.argv.slice(many ? 3 : 2);
  if (many) {
    process.exitCode = writeMany(JSON.parse(place), directory) ? 1 : 0;
  } else if (place) {
    process.stdout.write(`${writeDrivePackage(JSON.parse(place), directory, { program: hashFiles(packagerFiles()) })}\n`);
  } else {
    createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => process.stdout.write(`${JSON.stringify(answer(JSON.parse(line)))}\n`));
  }
}
