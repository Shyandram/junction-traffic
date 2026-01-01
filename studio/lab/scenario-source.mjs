// Where the lab finds custom scenarios (UI-5): the scenario files saved by the builder (`<scenarios dir>/<id>/scenario.json`, see
// builder/routes.mjs) and the bundled crossing demo. A saved scenario hides the demo of the same id. Also the demonstration design.
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { userScenarioTarget } from "./user-scenario.mjs";

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const EXAMPLE_FILE = resolve(fileURLToPath(new URL("../builder/fixtures/crossing.scenario.json", import.meta.url)));

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

// The demonstration experiment on the crossing demo: corner radius and the length of the green. For showing how the lab drives a
// custom scenario, not a finding: the values are round numbers around the scenario's own (corner radius 10 m, green 20 s) and the
// run is 60 s long, so it finishes in seconds.
export const EXAMPLE_DESIGNS = Object.freeze([{
  id: "crossing-corner-green",
  label: "示範：圓角半徑與號誌綠燈（十字路口）",
  description: "只作展示，不下結論。掃描圓角半徑與綠燈秒數，各兩個值，兩個種子，每次模擬 60 秒。",
  design: { target: { kind: "user-scenario", id: "crossing-demo" }, vary: [{ key: "corner.c", values: [6, 12] }, { key: "signal.c.green_s", values: [15, 25] }],
    seeds: { start: 1, count: 2 }, durationS: 60 },
}]);

export function createScenarioSource({ scenariosDir } = {}) {
  const root = scenariosDir ? resolve(scenariosDir) : null;
  const example = () => readJson(EXAMPLE_FILE);

  async function saved() {
    if (!root) return [];
    const names = await readdir(root).catch(() => []);
    const found = [];
    for (const name of names.sort()) {
      if (!ID.test(name)) continue;
      const scenario = await readJson(join(root, name, "scenario.json"));
      if (scenario?.id === name) found.push(scenario);
    }
    return found;
  }

  return {
    // The scenario file by id, or null.
    async get(id) {
      if (typeof id !== "string" || !ID.test(id)) return null;
      if (root) {
        const scenario = await readJson(join(root, id, "scenario.json"));
        if (scenario?.id === id) return scenario;
      }
      const demo = await example();
      return demo?.id === id ? demo : null;
    },
    // Public targets (parameter lists) of every scenario that validates; one that does not is left out.
    async listTargets() {
      const files = await saved();
      const demo = await example();
      if (demo && !files.some(file => file.id === demo.id)) files.push(demo);
      const targets = [];
      for (const file of files) {
        try {
          targets.push({ ...userScenarioTarget(file), source: file === demo ? "example" : "saved" });
        } catch { /* a saved file that does not validate is the builder's to report */ }
      }
      return targets;
    },
  };
}
