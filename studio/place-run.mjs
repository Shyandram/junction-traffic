// A finished place run on disk: the package directory that made a replay, and what that package knows about its signals.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const readJson = path => readFile(path, "utf8").then(JSON.parse).catch(() => null);

// The package is found by its run record (studio-run.json), which names the replays it produced.
export async function findRunPackage(runs, name) {
  const entries = await readdir(runs, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith("-package")) continue;
    const record = await readJson(join(runs, entry.name, "studio-run.json"));
    if (record?.outputs?.some(output => output.path?.replace(/^studio\/runs\//u, "") === name)) return join(runs, entry.name);
  }
  return null;
}

// { step_s, document } for the replay `name`, or null when it has no package with signals. The file is named by the manifest and must
// be a plain file name inside the package.
export async function runSignals(runs, name) {
  const directory = await findRunPackage(runs, name);
  if (!directory) return null;
  const manifest = await readJson(join(directory, "manifest.json"));
  const file = manifest?.closed_loop?.signals;
  if (typeof file !== "string" || !/^[\w.-]+\.json$/u.test(file)) return null;
  const document = await readJson(join(directory, file));
  return document && { step_s: (manifest.step_ns ?? 1e8) / 1e9, document };
}
