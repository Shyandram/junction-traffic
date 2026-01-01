import { parseArgs } from "node:util";

import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { compareVdSeries } from "./freeway-vd-study.mjs";
import { requireValid } from "./road-map.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { readReplayFrames } from "./view-replay.mjs";

const usage = "Usage: node research/freeway-vd-cli.mjs CONFIG_JSON INVENTORY_XML SNAPSHOT_DIRECTORY [--compare-stream]";

async function compareStream(config, field) {
  let observer;
  let initialScene;
  for await (const { scene, frame } of readReplayFrames(process.stdin)) {
    requireValid(!frame.observation?.exploration, "Detector comparison requires microscale coverage across the whole study map");
    if (!observer) {
      observer = createSimVdObserver(scene, config.detectors, { duration_s: config.minutes * 60 });
      initialScene = scene;
    }
    requireValid(scene === initialScene, "Detector comparison requires a single fixed study map");
    observer.step(frame.observation);
  }
  requireValid(observer, "Expected frames on standard input with --compare-stream");
  const simulated = observer.result();
  return { simulated, comparison: compareVdSeries(field, simulated) };
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean" }, "compare-stream": { type: "boolean" },
  } });
  if (values.help && !positionals.length) console.log(usage);
  else {
    requireValid(!values.help && positionals.length === 3, usage);
    const { config, source, field } = await loadFreewayVdStudy(...positionals);
    const comparison = values["compare-stream"] ? await compareStream(config, field) : {};
    console.log(JSON.stringify({ study: "freeway-vd-minute-study-v1", source, field, ...comparison }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
