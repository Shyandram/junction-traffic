import { loadReplayScenario, ReplayWorld } from "./replay.mjs";
import { createSyntheticJunction, writeSyntheticJunction } from "./synthetic-junction.mjs";
import { measureReplay } from "./replay-metrics.mjs";
import { streamWorld } from "./world-stream.mjs";
import { streamCollector, takeResultJsonArg, writeResultJson } from "./result-json.mjs";

const usage = [
  "Usage:",
  "  node research/replay-cli.mjs [--stream] [manifest.json]",
  "  node research/replay-cli.mjs --generate new-directory",
  "Without a manifest, replays the built-in 20-minute synthetic junction.",
].join("\n");

async function main(argv) {
  const { args, path: resultPath } = takeResultJsonArg(argv);
  if (args[0] === "--help" && args.length === 1) {
    console.log(usage);
    return;
  }
  if (args[0] === "--generate" && args.length === 2 && !args[1].startsWith("--")) {
    console.log(await writeSyntheticJunction(args[1]));
    return;
  }
  const streaming = args[0] === "--stream";
  const positional = streaming ? args.slice(1) : args;
  if (positional.length > 1 || positional.some(value => value.startsWith("--"))) throw new Error(usage);
  const scenario = positional.length
    ? await loadReplayScenario(positional[0])
    : createSyntheticJunction();
  if (streaming) {
    const collector = streamCollector();
    await streamWorld(new ReplayWorld(), scenario, { onFrame: collector.onFrame });
    await writeResultJson(resultPath, { script: import.meta.url, parameters: { args }, report: collector.report });
  } else {
    const report = await measureReplay(scenario);
    console.log(JSON.stringify(report, null, 2));
    await writeResultJson(resultPath, { script: import.meta.url, parameters: { args }, report: () => report });
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
