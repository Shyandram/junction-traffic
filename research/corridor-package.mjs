import { mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import { CorridorWorld } from "./corridor-world.mjs";
import { isId, requireValid } from "./road-map.mjs";
import { compileTurnCalendar } from "./site-turn-calendar.mjs";
import { signalDocument } from "./signal-document.mjs";

const sidecars = [
  ["signals", "signalIntervals"],
  ["signal_faults", "signalFaults"],
  ["closures", "closures"],
  ["parking", "parking"],
  ["pedestrians", "pedestrians"],
  ["weather", "weather"],
  ["range_sensors", "range_sensors"],
  ["driver_visibility", "driver_visibility"],
  ["driver_response", "driver_response"],
  ["emergency_response", "emergency_response"],
];

// The map of a package: map.json before it is written.
export function packageMap({ map, manifest }) {
  if (!map.route_restrictions?.some(rule => rule.calendar)) return map;
  const evaluate = compileTurnCalendar(manifest.turn_calendar, manifest.step_ns, manifest.duration_ticks);
  const route_restrictions = map.route_restrictions.flatMap(({ calendar, ...rule }) => {
    if (!calendar) return [rule];
    const active_ticks = evaluate(calendar);
    return active_ticks.length ? [{ ...rule, active_ticks }] : [];
  });
  return { ...map, route_restrictions };
}

// The files of a package, file name -> text, manifest.json last. No file access: writeCorridorPackage writes them, and so does the
// port for a real place (port/native-backend.mjs), so that an episode there runs the very bytes a package run does.
export function corridorPackageFiles(scenario) {
  const closedLoop = { ...scenario.manifest.closed_loop, demand: "arrivals.json" };
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: closedLoop };
  const documents = [["map.json", packageMap(scenario)], ["arrivals.json", scenario.arrivals]];
  for (const [key, property] of sidecars) {
    const value = key === "signals" ? signalDocument(scenario.signalCycles, scenario[property]) : scenario[property];
    if (value === undefined) delete closedLoop[key];
    else {
      const filename = `${key}.json`;
      closedLoop[key] = filename;
      documents.push([filename, value]);
    }
  }
  const files = documents.map(([filename, value]) => [filename, `${JSON.stringify(value, null, 2)}\n`]);
  if (scenario.actions !== undefined) files.push(["actions.jsonl", scenario.actions.map(row => JSON.stringify(row)).join("\n") + "\n"]);
  files.push(["manifest.json", `${JSON.stringify(manifest, null, 2)}\n`]);
  return files;
}

export async function writeCorridorPackage(scenario, directory) {
  requireValid(isId(directory), "Expected a new directory for the corridor package");
  new CorridorWorld().reset(scenario);
  const destination = resolve(directory);
  const draft = join(destination, ".manifest.json.tmp");
  const manifestPath = join(destination, "manifest.json");
  const contents = corridorPackageFiles(scenario)
    .map(([filename, text]) => [filename === "manifest.json" ? draft : join(destination, filename), text]);

  await mkdir(destination).catch(error => {
    if (error.code === "EEXIST") throw new Error(`Scenario package destination already exists: ${destination}`, { cause: error });
    throw error;
  });
  const created = [];
  try {
    for (const [path, data] of contents) {
      const file = await open(path, "wx");
      created.push(path);
      try {
        await file.writeFile(data, "utf8");
      } finally {
        await file.close();
      }
    }
    await rename(draft, manifestPath);
    return manifestPath;
  } catch (error) {
    await Promise.allSettled(created.map(path => unlink(path)));
    await rmdir(destination).catch(() => {});
    throw error;
  }
}
