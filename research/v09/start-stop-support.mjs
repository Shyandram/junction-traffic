// v0.9 Task 11: synthetic start-wave and stop-position scenarios, run on the JS CorridorWorld and on the C++ core, frame by frame.
// Synthetic only (parity/test-support.mjs markings): no fixture, clip or field data is read.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { CorridorWorld, loadCorridorScenario } from "../corridor-world.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { applyClosedLoop } from "../../parity/amit-run.mjs";
import { cppClosedLoop, streamCore, writeCppPackage } from "../../parity/amit-run-cpp.mjs";
import { markings } from "../../parity/test-support.mjs";

export const STEP_NS = 100_000_000;

/**
 * A single-lane approach with a stop line at x = 0 and `cars` vehicles arriving in a stream (types from `types`, default all cars) at a red that
 * turns green at `redTicks`; the run lasts `duration` ticks. Returns the manifest path.
 */
export async function queuePackage(dir, { cars = 8, types = [], redTicks = 250, duration = 450, approach = 60, every = 9, speed = 8, extraClosedLoop = {},
  arrivalTicks, signals } = {}) {
  const { map, observation } = buildAmitThroughGeometry(markings(), { approachLengthM: approach });
  const at = 6; // near the lane start: a long queue forms upstream of the stop line
  const arrivals = Array.from({ length: cars }, (_, i) => ({ id: `q${String(i).padStart(2, "0")}`, type: types[i] ?? "car", tick: arrivalTicks ? arrivalTicks[i] : 1 + i * every,
    start_lane_id: "approach", end_lane_id: "departure", desired_mps: 13, entry_speed_mps: speed, entry_front_s_m: at }));
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "v09-t11-queue", site_id: "X01", coordinate_frame: map.coordinate_frame,
      step_ns: STEP_NS, duration_ticks: duration, source: { recording_id: "X01-01", derived: "single-through-boundary-demand-v1" },
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", ...extraClosedLoop,
        study: { fitted_on: "X01-01", desired_mps: { car: 13, motorcycle: 14 }, monitoring: observation,
          g15: { schema: "g15-package-v1", clip: "X01-01", site: "X01", dataset_id: null, synthetic: true, insertion: "line12", entry_offset_m: 12,
            start_rule: { jitter_m: 0.25, window_m: 30 }, field_entry_mps: Object.fromEntries(arrivals.map(row => [row.id, row.entry_speed_mps])) } } } },
    map, arrivals,
    signalIntervals: signals ?? [{ signal_group_id: "AT", tick: 0, until_tick: redTicks, state: "red", source: "fixture" },
      { signal_group_id: "AT", tick: redTicks, until_tick: duration + 1, state: "green", source: "fixture" }],
  };
  mkdirSync(dir, { recursive: true });
  return writeCorridorPackage(scenario, join(dir, "queue"));
}

/** A red/green plan for group AT from a list of [state, ticks]; the last interval runs to duration + 1. */
export function plan(phases, duration) {
  let tick = 0;
  return phases.map(([state, ticks], i) => {
    const row = { signal_group_id: "AT", tick, until_tick: i === phases.length - 1 ? duration + 1 : tick + ticks, state, source: "fixture" };
    tick += ticks;
    return row;
  });
}

/** Per-tick rows { tick, agents: Map id -> { s, v } , events } of the JS world; `overrides` is the research-core closed_loop (applyClosedLoop). */
export async function runJs(manifest, overrides = {}) {
  const scenario = await loadCorridorScenario(manifest, { useEnvLegacy: false });
  applyClosedLoop(scenario.manifest.closed_loop, overrides);
  scenario.manifest.closed_loop.behaviour_legacy = overrides.behaviour_legacy ?? "pre-g27";
  const world = new CorridorWorld({ useEnvLegacy: false });
  let frame = world.reset(scenario);
  const rows = [{ tick: frame.observation?.tick ?? 0, agents: rowsOf(frame.observation ?? frame), events: [] }];
  do {
    frame = world.step();
    rows.push({ tick: frame.observation.tick, agents: rowsOf(frame.observation), events: frame.events });
  } while (!frame.done);
  return rows;
}

const rowsOf = obs => new Map(obs.agents.map(agent => [agent.id, { position: agent.position_m, speed: Math.hypot(...agent.velocity_mps) }]));

/** The same rows from junction_core_cli on a derived copy of the package carrying cppClosedLoop(overrides). */
export async function runCpp(manifest, overrides = {}, cli = process.env.JUNCTION_CORE_CLI) {
  const closedLoop = cppClosedLoop(JSON.parse(readFileSync(manifest, "utf8")).closed_loop, overrides);
  if (overrides.behaviour_legacy) closedLoop.behaviour_legacy = overrides.behaviour_legacy;
  const folder = mkdtempSync(join(tmpdir(), "v09-t11-cpp-"));
  writeCppPackage(manifest, folder, closedLoop);
  const rows = [];
  const lines = [];
  await streamCore(cli, folder, (record, line) => {
    lines.push(line);
    if (record.type === "frame") rows.push({ tick: record.observation.tick, agents: rowsOf(record.observation), events: record.events });
  });
  return { rows, lines, folder };
}

/** The largest position and speed difference between two runs over every vehicle and tick (vehicles are matched by id; a missing one counts as infinite). */
export function compareRuns(js, cpp) {
  let position = 0;
  let speed = 0;
  let missing = 0;
  const ticks = Math.min(js.length, cpp.length);
  for (let i = 0; i < ticks; i++) {
    const ids = new Set([...js[i].agents.keys(), ...cpp[i].agents.keys()]);
    for (const id of ids) {
      const a = js[i].agents.get(id);
      const b = cpp[i].agents.get(id);
      if (!a || !b) { missing++; continue; }
      position = Math.max(position, Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]));
      speed = Math.max(speed, Math.abs(a.speed - b.speed));
    }
  }
  return { position, speed, missing, ticks: [js.length, cpp.length] };
}
