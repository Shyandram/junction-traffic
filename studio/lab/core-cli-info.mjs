// Provenance of the C++ traffic core CLI (UI-1 task 2). Kept out of provenance.mjs, whose bytes are pinned by the G32
// acceptance lock (research/g32/acceptance.lock.json).
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sha256File } from "./provenance.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cache = new Map(); // path -> { size, mtimeNs, ctimeNs, ino, hash }

async function cachedFileHash(path) {
  const info = await stat(path, { bigint: true });
  const hit = cache.get(path);
  if (hit && hit.size === info.size && hit.mtimeNs === info.mtimeNs && hit.ctimeNs === info.ctimeNs && hit.ino === info.ino) return hit.hash;
  const hash = await sha256File(path);
  cache.set(path, { size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, ino: info.ino, hash });
  return hash;
}

// The C++ traffic core CLI the lab runs when JUNCTION_CORE_CLI names it (a relative path is taken from the repository root,
// like the lab does when it starts the binary): { path, sha256 }, sha256 null when the file cannot be found, or null when the
// variable is not set (the JS core runs).
export async function coreCliInfo(env = process.env) {
  const named = env.JUNCTION_CORE_CLI;
  if (!named) return null;
  const path = resolve(REPO_ROOT, named);
  try {
    return { path, sha256: await cachedFileHash(path) };
  } catch (error) {
    if (error.code === "ENOENT") return { path, sha256: null };
    throw error;
  }
}
