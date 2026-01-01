import { parseArgs } from "node:util";

import { createJunctionCongestionScenario } from "./corridor-junction-congestion-demo.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { measureJunctionAlternation } from "./junction-alternation-observer.mjs";
import { loadReplayScenario } from "./replay.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/junction-alternation-cli.mjs [--summary] (--demo | [--closed-loop] <manifest.json> <junction-binding.json>)";
const demoBinding = new URL("./fixtures/synthetic-t-junction-observation.json", import.meta.url);

try {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { demo: { type: "boolean" }, summary: { type: "boolean" }, "closed-loop": { type: "boolean" }, help: { type: "boolean" } } });
  const output = report => {
    if (!values.summary) return report;
    const { passages, ...summary } = report;
    return summary;
  };
  const closedLoop = values["closed-loop"];
  if (values.help) console.log(usage);
  else if (values.demo && !closedLoop && positionals.length === 0) {
    const binding = await readJson(demoBinding);
    const cases = {};
    for (const name of ["fixed", "alternating"]) {
      cases[name] = output(await measureJunctionAlternation(createJunctionCongestionScenario(name), binding, { world: new CorridorWorld() }));
    }
    console.log(JSON.stringify({ comparison: "synthetic-queued-t-junction", cases }, null, 2));
  } else if (!values.demo && positionals.length === 2) {
    const load = closedLoop ? loadCorridorScenario : loadReplayScenario;
    const [scenario, binding] = await Promise.all([load(positionals[0]), readJson(positionals[1])]);
    console.log(JSON.stringify(output(await measureJunctionAlternation(scenario, binding,
      closedLoop ? { world: new CorridorWorld() } : {})), null, 2));
  } else throw new Error(usage);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
