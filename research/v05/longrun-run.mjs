// v0.5 Task 7: run one long-freeway case in this process and write what the gates and the report need. One case per process (the RSS and the heap are process
// numbers); run it with `node --expose-gc` so the L4 checkpoints are taken after a forced gc.
//   node --expose-gc research/v05/longrun-run.mjs --scenario long-freeway/100km --demand light --seed 1 --out out.json [--planner B-RULE|B-CAP] [--front_m N] [--full true] [--detector_m N]
// The ego is driven by a planner of the benchmark (port/planners): B-RULE is the core's own driver (the empty L0 action), B-CAP the cap-and-lane-change rule.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { HEAP_CHECKPOINT_M, LongEpisode } from "../../port/long/long-episode.mjs";
import * as cap from "../../port/planners/cap.mjs";
import * as rule from "../../port/planners/rule.mjs";
import { evaluateLongGates } from "./longrun-gates.mjs";

export const DETECTOR_BEFORE_S = 30; // K-66 [assumption]: the interval of the equivalence detector, relative to the ego's own passage of the station
export const DETECTOR_AFTER_S = 10; // K-66: the window of a run holds a station for the ego 1,000 m before it to 300 m after it (36 s before to 11 s after at 27.78 m/s)

// B-CAP takes its cap from obs.route.cruise_speed_mps, which the native backend now fills with the ego's desired speed (port/native-backend.mjs, v0.5 fix 1); the T7 first run
// had to fill it in here because the backend left it null (so the cap was 0.8 x null = 0). The planner and the observation are used as they are.
const PLANNERS = new Map([[rule.NAME, rule], [cap.NAME, cap]]);

// A fixed cross-section: a car is counted when its centre passes the station between two frames. `push` takes a frame of the episode.
export class DetectorCounter {
  #station; #egoId; #dt; #previous = new Map();
  crossings = []; egoTick = null;

  constructor({ station_m, egoId = "ego", dt_s = 0.1 } = {}) {
    this.#station = station_m; this.#egoId = egoId; this.#dt = dt_s;
  }

  push(frame) {
    const tick = frame.observation.tick, next = new Map();
    for (const agent of frame.observation.agents) {
      const before = this.#previous.get(agent.id);
      if (before !== undefined && before < this.#station && agent.s_m >= this.#station) {
        this.crossings.push({ id: agent.id, tick });
        if (agent.id === this.#egoId) this.egoTick = tick;
      }
      next.set(agent.id, agent.s_m);
    }
    this.#previous = next;
  }

  // The cars other than the ego that crossed in [egoTick - DETECTOR_BEFORE_S, egoTick + DETECTOR_AFTER_S], and the hourly rate over those 40 s.
  flow() {
    if (this.egoTick === null) return { count: null, veh_per_h: null, interval_s: [-DETECTOR_BEFORE_S, DETECTOR_AFTER_S] };
    const from = this.egoTick - DETECTOR_BEFORE_S / this.#dt, to = this.egoTick + DETECTOR_AFTER_S / this.#dt;
    const count = this.crossings.filter(row => row.id !== this.#egoId && row.tick >= from && row.tick <= to).length;
    return { count, veh_per_h: count / (DETECTOR_BEFORE_S + DETECTOR_AFTER_S) * 3600, interval_s: [-DETECTOR_BEFORE_S, DETECTOR_AFTER_S] };
  }
}


export function runLongCase({ scenario, demand = "heavy", seed = 1, planner = rule.NAME, front_m, rear_m, margin_m, distance_m, w10, w11, w11_merge, w12, full, detector_m = null,
  checkpointM = HEAP_CHECKPOINT_M, cliPath, options = null } = {}) {
  const entry = PLANNERS.get(planner);
  if (!entry) throw new Error(`planner must be one of ${[...PLANNERS.keys()].join(", ")}: ${planner}`);
  const policy = entry.createPlanner();
  const episode = new LongEpisode({ scenarioId: scenario, seed, demand, ...(front_m !== undefined && { front_m }), ...(rear_m !== undefined && { rear_m }),
    ...(margin_m !== undefined && { margin_m }), ...(distance_m !== undefined && { distance_m }), ...(w10 !== undefined && { w10 }), ...(w11 !== undefined && { w11 }), ...(w11_merge !== undefined && { w11_merge }), ...(w12 !== undefined && { w12 }), ...(full !== undefined && { full }),
    ...(checkpointM !== null && { heapCheckpointM: checkpointM }), ...(cliPath && { cliPath }),
    // v0.8: extra LongEpisode options (`ghostFix`, later `mesoCoupling`) by name; absent or null adds nothing, so every v0.5 caller is unchanged.
    ...(options ?? {}) });
  const detector = detector_m === null ? null : new DetectorCounter({ station_m: detector_m, egoId: "ego", dt_s: episode.build.long.dt_s });
  try {
    let result = episode.reset();
    detector?.push(episode.latest);
    while (!episode.ended) {
      result = episode.step(policy.act(result.obs));
      detector?.push(episode.latest);
    }
    const record = episode.record({ planner: { name: policy.name, version: policy.version } });
    const gates = evaluateLongGates(record);
    return {
      args: { scenario, demand, seed, planner, planner_version: policy.version, front_m: episode.build.long.front_m, rear_m: episode.build.long.rear_m, margin_m: episode.build.long.margin_m,
        distance_m: episode.build.long.distance_m, ...(options && { options }), w10: episode.build.long.w10, w11: episode.build.long.w11 ?? false, w11_merge: episode.build.long.w11 ? episode.build.long.min_headway.merge !== false : null, w12: episode.build.long.w12 ?? false, full: episode.build.long.full, detector_m, checkpoint_m: checkpointM },
      end_reason: record.benchmark.end_reason, progress_m: record.benchmark.progress_m, travel_time_s: record.benchmark.travel_time_s, mean_speed_mps: record.benchmark.mean_speed_mps,
      metrics: record.benchmark.metrics, long: record.long, gates, node_maxrss_mib: process.resourceUsage().maxRSS / 1024,
      detector: detector ? { station_m: detector_m, egoTick: detector.egoTick, flow: detector.flow(), crossings: detector.crossings.length } : null,
      scenario_sha256: record.scenario_sha256,
    };
  } finally { episode.close(); }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || argv[i + 1] === undefined) throw new Error(`expected --name value pairs, got ${argv[i]}`);
    const raw = argv[i + 1];
    out[key] = raw === "true" ? true : raw === "false" ? false : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { out, ...args } = parseArgs(process.argv.slice(2));
  const result = runLongCase({ ...args, ...(args.checkpoint_m !== undefined && { checkpointM: args.checkpoint_m }) });
  const text = JSON.stringify(result);
  if (out) writeFileSync(out, text); else console.log(text);
}
