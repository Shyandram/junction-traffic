import { mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import { CorridorWorld } from "./corridor-world.mjs";
import { isId, requireValid } from "./road-map.mjs";
import { compileTurnCalendar } from "./site-turn-calendar.mjs";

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

function packageMap({ map, manifest }) {
  if (!map.route_restrictions?.some(rule => rule.calendar)) return map;
  const evaluate = compileTurnCalendar(manifest.turn_calendar, manifest.step_ns, manifest.duration_ticks);
  const route_restrictions = map.route_restrictions.flatMap(({ calendar, ...rule }) => {
    if (!calendar) return [rule];
    const active_ticks = evaluate(calendar);
    return active_ticks.length ? [{ ...rule, active_ticks }] : [];
  });
  return { ...map, route_restrictions };
}

export async function writeCorridorPackage(scenario, directory) {
  requireValid(isId(directory), "Expected a new directory for the corridor package");
  new CorridorWorld().reset(scenario);
  const destination = resolve(directory);
  const closedLoop = { ...scenario.manifest.closed_loop, demand: "arrivals.json" };
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: closedLoop };
  const documents = [["map.json", packageMap(scenario)], ["arrivals.json", scenario.arrivals]];
  for (const [key, property] of sidecars) {
    const value = key === "signals" ? scenario.signalCycles ?? scenario[property] : scenario[property];
    if (value === undefined) delete closedLoop[key];
    else {
      const filename = `${key}.json`;
      closedLoop[key] = filename;
      documents.push([filename, value]);
    }
  }
  const draft = join(destination, ".manifest.json.tmp");
  const manifestPath = join(destination, "manifest.json");
  const contents = documents.map(([filename, value]) => [join(destination, filename), `${JSON.stringify(value, null, 2)}\n`]);
  if (scenario.actions !== undefined) {
    contents.push([join(destination, "actions.jsonl"), scenario.actions.map(row => JSON.stringify(row)).join("\n") + "\n"]);
  }
  contents.push([draft, `${JSON.stringify(manifest, null, 2)}\n`]);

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
