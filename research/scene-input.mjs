import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { isId, requireValid } from "./road-map.mjs";

export function validateManifest(manifest) {
  requireValid(manifest?.schema_version === "0.1", "Expected scene schema version 0.1");
  requireValid(isId(manifest.scenario_id) && isId(manifest.site_id), "Expected scenario and site IDs");
  requireValid(manifest.coordinate_frame?.axes === "ENU", "Scene coordinates must use ENU");
  const { step_ns: step, duration_ticks: duration } = manifest;
  requireValid(Number.isSafeInteger(step) && step > 0 && Number.isSafeInteger(duration) &&
    duration > 0 && Number.isSafeInteger(step * duration), "Invalid scene time step or duration");
}

export const stripBom = text => text.replace(/^\uFEFF/, "");

export async function readJson(path) {
  const content = await readFile(path, "utf8");
  try {
    return JSON.parse(stripBom(content));
  } catch (error) {
    throw new Error(`${path}: invalid JSON`, { cause: error });
  }
}

export function scenarioFile(base, path, label) {
  requireValid(isId(path) && !isAbsolute(path), `Expected a relative ${label} path`);
  return resolve(base, path);
}
