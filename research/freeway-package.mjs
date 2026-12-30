// v0.4 T5b: the package writer for freeway scenarios. It writes the same files as writeCorridorPackage (research/corridor-package.mjs, frozen)
// but replaces its JS-engine check (`new CorridorWorld().reset(scenario)`) with the native loader: the frozen engine refuses the non-car
// required-zone rows and the other closed_loop.freeway inputs the C++ core accepts (plan 2026-12-08-v04-freeway-cpp.md, Tasks 4 and 5).
// The writing code below mirrors writeCorridorPackage; research/freeway-package.test.mjs asserts byte equality on the four F0 pin scenarios.
import { spawn } from "node:child_process";
import { mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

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

// Loads the package with the C++ CLI. The CLI loads, then streams frames: the first stdout byte means the load succeeded, so the run is cut there.
// A load error exits before any output; its stderr text is the error.
function loadNative(cli, manifestPath) {
  return new Promise((done, fail) => {
    const child = spawn(cli, [manifestPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let loaded = false;
    child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
    child.stdout.on("data", () => {
      if (loaded) return;
      loaded = true;
      child.kill("SIGKILL");
    });
    child.on("error", fail);
    child.on("close", code => {
      if (loaded) done();
      else if (code === 0) done();
      else fail(new Error(stderr.trim() || `junction_core_cli exited with ${code}`));
    });
  });
}

/** @returns the manifest path. `options.cli` defaults to JUNCTION_CORE_CLI; with neither, nothing is written. */
export async function writeFreewayPackage(scenario, directory, { cli = process.env.JUNCTION_CORE_CLI } = {}) {
  requireValid(isId(directory), "Expected a new directory for the freeway package");
  requireValid(typeof cli === "string" && cli.length > 0, "JUNCTION_CORE_CLI is not set: the freeway package writer validates with the native loader");
  const destination = resolve(directory);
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
    created[created.length - 1] = manifestPath;
    await loadNative(cli, manifestPath);
    return manifestPath;
  } catch (error) {
    await Promise.allSettled(created.map(path => unlink(path)));
    await rmdir(destination).catch(() => {});
    throw error;
  }
}
