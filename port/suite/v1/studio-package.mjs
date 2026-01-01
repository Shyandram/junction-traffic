// Studio export of four v1 matrix cells (G32 v0.3 Task 12): E2 (ego nudge), S1 (tight side cut-in), L3 (lead hard brake) and P7
// (pedestrian enters). `node port/suite/v1/studio-package.mjs --case e2 --export DIR` writes a scenario package the C++ core
// replays (`junction_core_cli DIR --actions DIR/actions.jsonl`), the way the studio's package entries do: manifest.json, map.json,
// arrivals.json, pedestrians.json for P7, and actions.jsonl (the cell's scheduled boundary input per tick plus the ego's scripted
// event, which is the same row the B-EVENT policy sends in port/native-backend.mjs).
// --interaction on (default) turns on the v0.3 interaction switch where it changes what the replay shows; off keeps the suite
// build unchanged (the 9a cells have no switch, E2 and S1 have only `lateral`, which the cell needs to steer at all).
// The C++ core is needed to replay: these cells use boundary fields the JS CorridorWorld rejects.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { resultJsonOption, writeResultJson } from "../../../research/result-json.mjs";
import { buildScenario } from "./index.mjs";

// case -> template id, and the interaction block the ON build carries. Parameters are the core's documented prior defaults
// (native/core/world/README.md) except where a line says otherwise; they are demonstration values, not fitted.
export const CASES = Object.freeze({
  e2: { id: "v1/e2-ego-nudge", on: { reaction: true, jerk: true, intrusion: true, sidestep: true, lateral: true },
    why: "the neighbours see the 1 m nudge (intrusion prediction, delayed reaction) and may sidestep" },
  s1: { id: "v1/s1-side-cut-in", on: { reaction: true, jerk: true, intrusion: true, sidestep: true, lateral: true },
    why: "the ego brakes for the cutter's predicted edge before the car crosses the line, with a reaction delay and a jerk limit" },
  l3: { id: "v1/l3-lead-hard-brake", on: { reaction: true, jerk: true, params: { max_decel_override_mps2: { lead: 6 } } },
    why: "the lead's -6 m/s2 command is honoured (the 4 m/s2 truncation of the OFF build is lifted for the lead) and the ego reacts after a delay" },
  p7: { id: "v1/p7-pedestrian-enters", on: { reaction: true, jerk: true },
    why: "the ego perceives the external pedestrian pose after a reaction delay and brakes with a jerk limit" },
});

// The ego's scripted action (build.eventScript) as the C++ boundary rows it becomes (port/native-backend.mjs #controls).
function egoControls(action, id) {
  const rows = {};
  if (Object.hasOwn(action, "max_speed_mps")) rows.speed_caps = [{ agent_id: id, max_speed_mps: action.max_speed_mps }];
  if (Object.hasOwn(action, "target_speed_mps")) rows.target_speeds = [{ agent_id: id, speed_mps: action.target_speed_mps }];
  if (Object.hasOwn(action, "acceleration_mps2")) rows.accelerations = [{ agent_id: id, acceleration_mps2: action.acceleration_mps2 }];
  if (Object.hasOwn(action, "lateral_target_m")) rows.lateral_targets = [{ agent_id: id, offset_m: action.lateral_target_m }];
  return rows;
}

// The package documents and the per-tick action rows of one case. `interaction` is "on" or "off".
export function buildStudioPackage(name, interaction = "on") {
  const spec = CASES[name];
  if (!spec) throw new Error(`Unknown case ${name}; use ${Object.keys(CASES).join(", ")}`);
  if (!["on", "off"].includes(interaction)) throw new Error(`--interaction must be on or off, got ${interaction}`);
  const build = buildScenario(spec.id, 0);
  const { scenario } = build;
  const closedLoop = { ...scenario.manifest.closed_loop };
  if (interaction === "on") closedLoop.interaction = { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false,
    lateral: false, ...structuredClone(spec.on) };
  const documents = [["map.json", scenario.map], ["arrivals.json", scenario.arrivals ?? []]];
  closedLoop.demand = "arrivals.json";
  if (scenario.pedestrians !== undefined) {
    closedLoop.pedestrians = "pedestrians.json";
    documents.push(["pedestrians.json", scenario.pedestrians]);
  }
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: closedLoop };
  const egoId = build.ego.id;
  const actions = Array.from({ length: manifest.duration_ticks }, (_, index) => {
    const tick = index + 1;
    const row = structuredClone(build.schedule.get(tick) ?? { target_tick: tick });
    const script = build.eventScript.find(item => tick >= item.from_tick && (item.to_tick === null || tick <= item.to_tick));
    if (script) for (const [key, rows] of Object.entries(egoControls(script.action, egoId))) row[key] = [...(row[key] ?? []), ...rows];
    return row;
  });
  return { spec, build, manifest, documents, actions, interaction };
}

export async function writeStudioPackage(name, directory, interaction = "on") {
  const result = buildStudioPackage(name, interaction);
  const destination = resolve(directory);
  await mkdir(destination, { recursive: true });
  for (const [file, value] of [...result.documents, ["manifest.json", result.manifest]]) {
    await writeFile(join(destination, file), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  }
  await writeFile(join(destination, "actions.jsonl"), result.actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
  return result;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string", default: "e2" }, interaction: { type: "string", default: "on" },
      export: { type: "string" } } });
    if (!values.export) throw new Error("--export DIR is required");
    const result = await writeStudioPackage(values.case, values.export, values.interaction);
    const { manifest, build } = result;
    console.log(JSON.stringify({ manifest: join(resolve(values.export), "manifest.json"), cell: build.cell, interaction: result.interaction,
      note: result.interaction === "on" ? result.spec.why : "suite build unchanged" }));
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => ({
      duration_ticks: manifest.duration_ticks, step_ns: manifest.step_ns,
      vehicles: (build.scenario.arrivals?.length ?? 0) + [...build.schedule.values()].reduce((sum, row) => sum + (row.arrivals?.length ?? 0), 0),
      action_rows: result.actions.length }),
    units: { step_ns: "ns" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
