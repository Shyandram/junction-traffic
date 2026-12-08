// Synthetic scenes for the v08 carla tests: scenarios are written inline (junction-user-scenario-v1) and compiled by the existing
// builder; nothing here reads research/fixtures.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compileScenario, writePackage } from "../../studio/builder/compile.mjs";

const base = (id, nodes, roads, junctions, entries, duration = 60) => ({
  format: "junction-user-scenario-v1", id, name: id, nodes, roads, junctions,
  demand: { seed: 3, arrival: "fixed", entries }, events: [], run: { duration_s: duration, engine: "cpp" },
});

export const SCENARIOS = {
  straight: () => base("v08-straight",
    [{ id: "a", x: -150, y: 0, kind: "end" }, { id: "b", x: 150, y: 0, kind: "end" }],
    [{ id: "r", from: "a", to: "b", lanes: { forward: 1, backward: 1 } }], [],
    [{ id: "from-a", node: "a", vehicles_per_hour: 720, mix: { car: 0.8, motorcycle: 0.2 } }]),
  multilane: () => base("v08-multilane",
    [{ id: "a", x: -150, y: 0, kind: "end" }, { id: "b", x: 150, y: 0, kind: "end" }],
    [{ id: "r", from: "a", to: "b", lanes: { forward: 2, backward: 2 } }], [],
    [{ id: "from-a", node: "a", vehicles_per_hour: 900, mix: { car: 1 } }]),
  bend: () => base("v08-bend",
    [{ id: "a", x: 0, y: 0, kind: "end" }, { id: "b", x: 200, y: 120, kind: "end" }],
    [{ id: "r", from: "a", to: "b", via: [[80, 10], [140, 50]], lanes: { forward: 1, backward: 1 } }], [],
    [{ id: "from-a", node: "a", vehicles_per_hour: 600, mix: { car: 1 } }]),
  crossing: () => base("v08-crossing",
    [{ id: "c", x: 0, y: 0, kind: "junction" }, { id: "n", x: 0, y: 120, kind: "end" }, { id: "s", x: 0, y: -120, kind: "end" },
      { id: "e", x: 120, y: 0, kind: "end" }, { id: "w", x: -120, y: 0, kind: "end" }],
    ["n", "s", "e", "w"].map(k => ({ id: `r${k}`, from: "c", to: k, lanes: { forward: 1, backward: 1 } })),
    [{ node: "c", control: { type: "signal" }, corner_radius_m: 10, signal: { green_s: 20, yellow_s: 3, all_red_s: 2 } }],
    [{ id: "from-w", node: "w", vehicles_per_hour: 360, mix: { car: 1 } }, { id: "from-s", node: "s", vehicles_per_hour: 240, mix: { car: 0.8, motorcycle: 0.2 } }], 90),
  // freeway-style merge: two lanes of main line plus a single-lane ramp joining at a priority node
  merge: () => base("v08-merge",
    [{ id: "m", x: 0, y: 0, kind: "junction" }, { id: "w", x: -200, y: 0, kind: "end" }, { id: "e", x: 200, y: 0, kind: "end" }, { id: "ramp", x: -150, y: -60, kind: "end" }],
    [{ id: "main-w", from: "m", to: "w", lanes: { forward: 2, backward: 2 } }, { id: "main-e", from: "m", to: "e", lanes: { forward: 2, backward: 2 } },
      { id: "ramp-r", from: "m", to: "ramp", lanes: { forward: 1, backward: 1 } }],
    [{ node: "m", control: { type: "priority", major_roads: ["main-w", "main-e"] }, corner_radius_m: 30 }],
    [{ id: "from-w", node: "w", vehicles_per_hour: 600, mix: { car: 1 } }, { id: "from-ramp", node: "ramp", vehicles_per_hour: 300, mix: { car: 1 } }], 90),
};

export function compile(name) {
  const result = compileScenario(SCENARIOS[name]());
  if (!result.ok) throw new Error(`scenario ${name} blocked: ${JSON.stringify(result.report.issues?.filter(i => i.level === "block"))}`);
  return { result, map: JSON.parse(result.files["map.json"]) };
}

export const coreCli = () => process.env.JUNCTION_CORE_CLI || null;

// compile + run junction_core_cli -> { dir, packageDir, replay, map }; null when the C++ core binary is not available
export function runScenario(name) {
  const cli = coreCli();
  if (!cli) return null;
  const { result, map } = compile(name);
  const dir = mkdtempSync(join(tmpdir(), `v08-carla-${name}-`));
  const packageDir = join(dir, "package");
  mkdirSync(packageDir);
  writePackage(packageDir, result.files);
  const replay = join(dir, "replay.jsonl");
  const run = spawnSync("bash", ["-c", `'${cli}' '${packageDir}' > '${replay}'`], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`junction_core_cli failed: ${run.stderr}`);
  return { dir, packageDir, replay, map };
}

export function writeText(path, text) { writeFileSync(path, text); }
