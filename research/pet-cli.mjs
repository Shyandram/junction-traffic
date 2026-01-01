import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { measurePet } from "./pet-observer.mjs";
import { compareTaichungReference, compareYieldRule } from "./pet-study.mjs";
import { loadReplayScenario } from "./replay.mjs";
import { readJson } from "./scene-input.mjs";
import { takeResultJsonArg, writeResultJson } from "./result-json.mjs";

const usage = "Usage: node research/pet-cli.mjs --taichung-reference | --compare-yield | [--closed-loop] <manifest.json> <pet-bindings.json>";

try {
  const { args, path: resultPath } = takeResultJsonArg(process.argv.slice(2));
  let report;
  if (args.length === 1 && args[0] === "--help") console.log(usage);
  else if (args.length === 1 && args[0] === "--taichung-reference") {
    console.log(JSON.stringify(report = await compareTaichungReference(), null, 2));
  } else if (args.length === 1 && args[0] === "--compare-yield") {
    console.log(JSON.stringify(report = await compareYieldRule(), null, 2));
  } else {
    const closedLoop = args[0] === "--closed-loop";
    const files = closedLoop ? args.slice(1) : args;
    if (files.length !== 2 || files.some(file => file.startsWith("--"))) throw new Error(usage);
    const load = closedLoop ? loadCorridorScenario : loadReplayScenario;
    const [scenario, bindings] = await Promise.all([load(files[0]), readJson(files[1])]);
    const result = await measurePet(scenario, bindings, closedLoop ? { world: new CorridorWorld() } : {});
    console.log(JSON.stringify(report = result, null, 2));
  }
  if (report !== undefined) await writeResultJson(resultPath, { script: import.meta.url, parameters: { args }, report: () => report,
    units: { conflicts_per_right_turn_car: "1", near_conflicts_per_observable_leader: "1" } });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
