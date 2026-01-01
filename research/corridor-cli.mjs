import { runClosureExperiment } from "./corridor-closure-experiment.mjs";
import { SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { createMixedCorridor, createTunnelClosureScenario } from "./corridor-example.mjs";
import { createFilteringScenario, runFilteringExperiment } from "./corridor-filtering-experiment.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createParkingSurgeScenario, runParkingSurgeExperiment } from "./corridor-parking-experiment.mjs";
import { createCrosswalkWeatherScenario, runCrosswalkWeatherExperiment } from "./corridor-weather-experiment.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { readJsonLines } from "./replay.mjs";
import { requireValid } from "./road-map.mjs";
import { streamWorld } from "./world-stream.mjs";
import { streamCollector, takeResultJsonArg, writeResultJson } from "./result-json.mjs";

const usage = "Usage: node research/corridor-cli.mjs <manifest.json> [--actions INPUT.jsonl | --record-stride TICKS] | --example | --closure | --detour | --compare-closure | --parking | --parking-three | --compare-parking | --clear-weather | --fog-weather | --compare-weather | --filtering | --compare-filtering | [example option] --export <new-directory> | --export-filtering <new-directory>";

const COMPARISONS = { "--compare-closure": runClosureExperiment, "--compare-parking": runParkingSurgeExperiment,
  "--compare-weather": runCrosswalkWeatherExperiment, "--compare-filtering": runFilteringExperiment };

async function streamBoundary(scenario, log, onFrame) {
  const actions = readJsonLines(log);
  try {
    await streamWorld(new CorridorWorld({ useEnvLegacy: false }), scenario, { onFrame, actions: async current => {
      const { value, done } = await actions.next();
      requireValid(!done, `Missing boundary action for target tick ${current + 1}`);
      if (current + 1 === scenario.manifest.duration_ticks) {
        requireValid((await actions.next()).done, "Boundary actions contain steps beyond scenario duration");
      }
      return value;
    } });
  } finally {
    await actions.return();
  }
}

async function main() {
  const { args, path: resultPath } = takeResultJsonArg(process.argv.slice(2));
  const writeResult = report => writeResultJson(resultPath, { script: import.meta.url, parameters: { args }, report });
  const [choice, destination, value] = args;
  const exportPath = args.length === 3 && destination === "--export" && choice.startsWith("--") ? value : undefined;
  const packageOption = args.length === 3 && !choice.startsWith("--");
  const boundaryLog = packageOption && destination === "--actions" ? value : undefined;
  const strideArg = packageOption && destination === "--record-stride" ? value : undefined;
  const recordStride = strideArg === undefined ? 1 : Number(strideArg);
  requireValid(strideArg === undefined || /^\d+$/.test(strideArg) && Number.isSafeInteger(recordStride) && recordStride > 0,
    "Expected a positive --record-stride in ticks");
  if (exportPath === undefined && boundaryLog === undefined && strideArg === undefined && (choice === "--export-filtering" ? args.length !== 2 : args.length !== 1)) throw new Error(usage);
  if (choice === "--export-filtering") console.log(await writeCorridorPackage(createFilteringScenario(), destination));
  else if (choice === "--help") console.log(usage);
  else if (Object.hasOwn(COMPARISONS, choice)) {
    const report = COMPARISONS[choice]();
    console.log(JSON.stringify(report, null, 2));
    await writeResult(() => report);
  }
  else {
    let scenario;
    if (choice === "--example") scenario = createMixedCorridor();
    else if (choice === "--filtering") scenario = createFilteringScenario();
    else if (choice === "--closure" || choice === "--detour") scenario = createTunnelClosureScenario(choice === "--detour");
    else if (choice === "--parking" || choice === "--parking-three") {
      scenario = createParkingSurgeScenario({ entryGates: choice === "--parking" ? 2 : 3 });
    } else if (choice === "--clear-weather" || choice === "--fog-weather") {
      scenario = createCrosswalkWeatherScenario({ fog: choice === "--fog-weather" });
    } else if (exportPath === undefined) scenario = await loadCorridorScenario(choice, { useEnvLegacy: false });
    if (exportPath !== undefined) {
      requireValid(scenario, "Expected a built-in corridor example to export");
      console.log(await writeCorridorPackage(scenario, exportPath));
      return;
    }
    const boundary = scenario.manifest.closed_loop?.boundary_exchange === SYNCHRONOUS_BOUNDARY;
    requireValid(boundary === (boundaryLog !== undefined), "Synchronous corridor packages require --actions, and other packages use their scenario demand");
    const collector = streamCollector();
    if (boundary) await streamBoundary(scenario, boundaryLog, collector.onFrame);
    else await streamWorld(new CorridorWorld({ useEnvLegacy: false }), scenario, { onFrame: collector.onFrame, recordStride });
    await writeResult(collector.report);
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
