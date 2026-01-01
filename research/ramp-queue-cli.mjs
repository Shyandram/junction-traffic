import { parseArgs } from "node:util";

import { createRampQueueObserver } from "./ramp-queue-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { readReplayFrames } from "./view-replay.mjs";

const usage = "Usage: node research/ramp-queue-cli.mjs --lanes outer,deceleration,ramp [--gap-m 10] [--speed-mps 2] [--stop-s-m METRES] [--bridge-gap-ticks 0] < replay.jsonl";

async function observeReplay(config) {
  let initialScene, observer;
  for await (const { scene, frame } of readReplayFrames(process.stdin)) {
    requireValid(!frame.observation?.exploration, "Queue observation requires coverage across the full study path");
    if (!observer) {
      initialScene = scene;
      observer = createRampQueueObserver(scene.map, { ...config, step_ns: scene.manifest.step_ns });
    }
    requireValid(scene === initialScene, "Queue observation requires one fixed study map");
    observer.step(frame.observation);
  }
  requireValid(observer, "Expected scene and observation frames on standard input");
  return observer.result();
}

try {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, lanes: { type: "string" }, "gap-m": { type: "string", default: "10" },
    "speed-mps": { type: "string", default: "2" }, "stop-s-m": { type: "string" },
    "bridge-gap-ticks": { type: "string", default: "0" },
  } });
  if (values.help) console.log(usage);
  else {
    requireValid(values.lanes !== undefined, usage);
    const number = value => value.trim() ? Number(value) : NaN;
    const report = await observeReplay({ lane_ids: values.lanes.split(",").map(id => id.trim()),
      max_gap_m: number(values["gap-m"]), max_speed_mps: number(values["speed-mps"]), bridge_gap_ticks: number(values["bridge-gap-ticks"]),
      stop_s_m: values["stop-s-m"] === undefined ? undefined : number(values["stop-s-m"]) });
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
