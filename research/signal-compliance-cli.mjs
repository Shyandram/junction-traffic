import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { loadReplayScenario } from "./replay.mjs";
import { readJson } from "./scene-input.mjs";
import { measureSignalCompliance } from "./signal-compliance.mjs";

const usage = "Usage: node research/signal-compliance-cli.mjs [--closed-loop] <manifest.json> <approach-bindings.json>";
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") console.log(usage);
  else {
    const closedLoop = args[0] === "--closed-loop";
    const files = closedLoop ? args.slice(1) : args;
    if (files.length !== 2) throw new Error(usage);
    const load = closedLoop ? loadCorridorScenario : loadReplayScenario;
    const [scenario, bindings] = await Promise.all([load(files[0]), readJson(files[1])]);
    console.log(JSON.stringify(await measureSignalCompliance(scenario, bindings,
      closedLoop ? { world: new CorridorWorld() } : {}), null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
