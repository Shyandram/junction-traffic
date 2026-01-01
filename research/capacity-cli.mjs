import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ClosedLoopWorld, createCapacityScenario } from "./closed-loop.mjs";
import { runCapacityExperiment } from "./capacity-experiment.mjs";
import { resultJsonOption, streamCollector, writeResultJson } from "./result-json.mjs";
import { streamWorld } from "./world-stream.mjs";

// Units read from capacity-experiment.mjs measureScenario: agent and box tallies are counts of agents.
const UNITS = Object.fromEntries([
  ...["requested", "admitted", "completed", "active", "pending", "peak_waiting", "entered", "released", "cleared",
    "peak_occupancy", "peak_approach_queue", "all_requested_not_entered"].map(key => [key, "count"]),
  ["ticks", "tick"], ["seconds_to_clear", "s"],
]);

async function main(args) {
  const { values } = parseArgs({
    args, options: { seed: { type: "string", default: "42" }, stream: { type: "string" }, export: { type: "string" }, help: { type: "boolean" }, ...resultJsonOption },
  });
  if (values.help) {
    console.log("Usage: node research/capacity-cli.mjs [--seed uint32] [--stream 1|2] [--export NEW_DIRECTORY]");
    return;
  }
  const seed = /^\d+$/.test(values.seed) ? Number(values.seed) : NaN;
  if (values.stream !== undefined) {
    const capacity = values.stream === "1" ? 1 : values.stream === "2" ? 2 : NaN;
    const scenario = createCapacityScenario({ capacity, seed });
    if (values.export !== undefined) {
      await mkdir(values.export);
      const manifest = { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, demand: "arrivals.json" } };
      for (const [name, value] of Object.entries({ manifest, map: scenario.map, arrivals: scenario.arrivals })) {
        await writeFile(join(values.export, name + ".json"), JSON.stringify(value) + "\n", { flag: "wx" });
      }
      return;
    }
    const collector = streamCollector();
    await streamWorld(new ClosedLoopWorld(), scenario, { onFrame: collector.onFrame });
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: collector.report });
  } else {
    if (values.export !== undefined) throw new Error("Export requires --stream 1 or 2");
    const report = runCapacityExperiment({ seed });
    console.log(JSON.stringify(report, null, 2));
    // The seed is an input; echoed as a metric it would make every seed look like a different result.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report,
      units: UNITS, exclude: ["seed"] });
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
