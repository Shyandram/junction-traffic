import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

import { parseFreewayVdInventory, parseFreewayVdLive } from "./freeway-vd.mjs";
import { buildObservedVdSeries } from "./freeway-vd-study.mjs";
import { isRecord, requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";

async function xmlSource(path, parse) {
  const bytes = await readFile(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    const plain = /\.gz$/i.test(path) ? gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }) : bytes;
    return { data: parse(plain.toString("utf8")), source: { file: basename(path), sha256 } };
  } catch (error) {
    throw new Error(`Could not read detector XML ${path}: ${error.message}`, { cause: error });
  }
}

export async function loadFreewayVdStudy(configPath, input, directory) {
  const config = await readJson(configPath);
  requireValid(isRecord(config) && Array.isArray(config.detectors) && config.detectors.every(isRecord), "Expected detector configuration rows");
  const inventoryPath = resolve(input);
  const inventory = await xmlSource(inventoryPath, parseFreewayVdInventory);
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = entries.filter(entry => entry.isFile() && /\.xml(?:\.gz)?$/i.test(entry.name))
    .map(entry => resolve(directory, entry.name)).filter(path => path !== inventoryPath).sort();
  requireValid(paths.length > 0, "Expected XML snapshots in the supplied directory");
  const selected = new Set(config.detectors.map(row => row.field_detector_id));
  const files = [];
  const snapshots = [];
  for (const path of paths) {
    const { data, source } = await xmlSource(path, parseFreewayVdLive);
    files.push({ ...source, updated_at: data.updated_at });
    snapshots.push({ ...data, detectors: data.detectors.filter(row => selected.has(row.id)) });
  }
  return { config, inventory: inventory.data, field: buildObservedVdSeries(config, inventory.data, snapshots),
    source: { inventory: inventory.source, snapshots: files } };
}
