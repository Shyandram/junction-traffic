// junction-bench freeway AV templates (v0.4 Task 11a; plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md), suite version 1.1.0. The v1 suite
// (port/suite/v1/index.mjs, SUITE_VERSION 1.0.0) is not edited and not imported for its templates; only its cut-in helpers (port/suite/v1/cutin.mjs) are reused.
// Three templates (F2 is v0.4 T11b), all C++-only: freeway/f1-merge-cut-in (a ramp car merges 0.8 s ahead of the ego at an entrance with a parallel acceleration lane) and
// freeway/f3-lane-drop (the ego changes lanes before a dropped lane ends, target-lane traffic at a light or a heavy density) and
// freeway/f2-exit-weave (the ego takes an exit across a weave, against entering traffic, weave_priority on). `buildScenario(id, seed, options)` returns
// the build object of the Episode (port/suite/v1/matrix.mjs buildCell). Seeds are the dev split of port/seeds.mjs (port/suite/splits.json); the test split is not used here.
import { SPLITS, splitsSha256 } from "../index.mjs";
import { Episode } from "../../episode.mjs";
import { computeV1Metrics } from "../../metrics/v1.mjs";
import { seedsFor } from "../../bench.mjs";
import * as f1 from "./scenarios/f1-merge-cut-in.mjs";
import * as f2 from "./scenarios/f2-exit-weave.mjs";
import * as f3 from "./scenarios/f3-lane-drop.mjs";

export { SPLITS, splitsSha256 };
export const SUITE_VERSION = "1.1.0";
export const TEMPLATES = new Map([f1.template, f2.template, f3.template].map(template => [template.id, template]));
export const BUILDERS = new Map([[f1.ID, f1.build], [f2.ID, f2.build], [f3.ID, f3.build]]);

export function listScenarios() {
  return [...TEMPLATES.values()].map(({ id, family, title, sources }) => ({ id, family, title, sources: [...sources] }));
}

export function buildScenario(id, seed, options = {}) {
  const build = BUILDERS.get(id);
  if (!build) throw new Error(`Unknown freeway scenario: ${id}`);
  return build(seed, options);
}

// The scenario without the synchronous-boundary keys, for the freestanding C++ loader and CLI (a synchronous package needs --stdin-actions, which
// research/freeway-package.mjs does not pass). The Episode runs the full build; the lateral command of F1 needs the boundary, so only F3 runs freestanding.
export function standaloneScenario(build) {
  const scenario = structuredClone(build.scenario);
  delete scenario.manifest.closed_loop.external_flow;
  delete scenario.manifest.closed_loop.boundary_exchange;
  return scenario;
}

export const devSeeds = count => seedsFor("dev", count);

// Length of the ego's route: the mainline (both templates end on a through lane at the end of the 2,000 m road, port/suite/freeway/geometry.mjs MAIN).
const routeLengthM = build => build.routeLengthM ?? build.scenario.map.lanes.find(lane => lane.id === build.ego.route.end_lane_id).centerline_m.reduce((sum, point, index, list) =>
  (index === 0 ? 0 : sum + Math.hypot(...point.map((value, axis) => value - list[index - 1][axis]))), 0);

// One episode on the C++ backend with the core's rule driver (B-RULE, the empty action every tick). Returns the episode's frames, the v1 metric panel for the ego and
// a summary over the whole run (every agent): model contacts, tolerated touches, missed exits, stalls, the largest per-tick step.
export function runEpisode(id, seed, options = {}, { cliPath = process.env.JUNCTION_CORE_CLI } = {}) {
  const build = buildScenario(id, seed, options);
  const episode = new Episode({ build, backend: "cpp", cliPath });
  let progress = 0, result = episode.reset();
  while (!episode.ended) {
    result = episode.step(null);
    progress += result.reward_terms?.progress_m ?? 0;
  }
  const frames = episode.frames();
  const metrics = computeV1Metrics({ frames, egoId: build.ego.id, endReason: episode.endReason, progressM: progress, routeLengthM: routeLengthM(build) });
  const panel = Object.fromEntries(metrics.map(metric => [metric.name, metric.value]));
  episode.close();
  return { build, frames, panel, endReason: episode.endReason, summary: summarise(frames, build) };
}

export function summarise(frames, build) {
  const events = {}, pairs = new Set(), still = new Map();
  const last = new Map();
  let maxStep = 0, stalls = 0;
  for (const frame of frames) {
    for (const event of frame.events) {
      events[event.type] = (events[event.type] ?? 0) + 1;
      if (event.type === "contact") pairs.add([...(event.agent_ids ?? [])].sort().join("+"));
    }
    for (const agent of frame.observation.agents) {
      const before = last.get(agent.id);
      if (before) maxStep = Math.max(maxStep, Math.hypot(agent.position_m[0] - before[0], agent.position_m[1] - before[1]));
      last.set(agent.id, agent.position_m);
      const slow = Math.hypot(...agent.velocity_mps) < 0.1;
      still.set(agent.id, slow ? (still.get(agent.id) ?? 0) + 1 : 0);
      if (still.get(agent.id) === 600) stalls += 1; // 60 s at the 0.1 s step: the plan's A4 stall time [assumption]
    }
  }
  const spawned = events.spawn ?? 0, completed = frames.reduce((count, frame) => count + frame.events.filter(event => event.type === "despawn" && event.reason === "route_completed").length, 0);
  return { spawned, completed, contact_events: events.contact ?? 0, contact_pairs: pairs.size, tolerated_touches: events.tolerated_touch ?? 0, missed_exits: events.missed_exit ?? 0,
    lane_changes: events.lane_change_end ?? 0, stalls, max_step_m: Math.round(maxStep * 1000) / 1000, events, ego: build.ego.id };
}

// F1: did the ramp car's swept body reach lane 0 (lateral offset within 5 % of the target) while its station was inside the parallel part (the zone req-e1)?
export function f1Merge(frames, build) {
  const { parallel_part_m: [from, to], lateral_target_m: target } = build.params;
  const rampStart = build.scenario.map.lanes.find(lane => lane.id === f1.RAMP_LANE).reference_s_m[0];
  for (const frame of frames) {
    const car = frame.observation.agents.find(agent => agent.id === f1.RAMP_CAR_ID);
    if (car?.lateral_offset_m >= 0.95 * target) {
      const station = rampStart + car.s_m;
      return { merged: station >= from && station <= to, tick: frame.observation.tick, station_m: station };
    }
  }
  return { merged: false, tick: null, station_m: null };
}

// F3: did the ego change into lane 1, and did it finish its route?
export function f3Drop(frames, endReason) {
  const change = frames.flatMap(frame => frame.events.map(event => ({ event, tick: frame.observation.tick }))).find(({ event }) =>
    event.type === "lane_change_end" && event.agent_id === "ego");
  const missed = frames.some(frame => frame.events.some(event => event.type === "missed_exit" && event.agent_id === "ego"));
  return { changed: change !== undefined, change_tick: change?.tick ?? null, missed_exit: missed, completed: endReason === "goal_reached" };
}

// F2: did the ego take the exit (enter the exit ramp lane) or miss it (the counted missed_exit event, then its own-lane continuation), and did it stall (below 0.1 m/s for
// 60 s, the plan's A4 stall time [assumption])? `outcome` is "exited", "missed_exit" or "neither".
export function f2Exit(frames, build) {
  const events = frames.flatMap(frame => frame.events.map(event => ({ event, tick: frame.observation.tick })));
  const mine = events.filter(({ event }) => event.agent_id === build.ego.id);
  const entered = mine.find(({ event }) => event.type === "lane_enter" && event.lane_id === f2.EXIT_LANE);
  const missed = mine.filter(({ event }) => event.type === "missed_exit");
  const done = mine.find(({ event }) => event.type === "despawn" && event.reason === "route_completed");
  let still = 0, longest = 0;
  for (const frame of frames) {
    const row = frame.observation.agents.find(agent => agent.id === build.ego.id);
    if (!row) continue;
    still = Math.hypot(...row.velocity_mps) < 0.1 ? still + 1 : 0;
    longest = Math.max(longest, still);
  }
  const changeStart = events.filter(({ event }) => event.agent_id === build.ego.id && event.type === "lane_change_start").at(0)?.tick ?? null;
  const intent = mine.find(({ event }) => event.type === "lane_change_intent");
  const blocked = mine.filter(({ event }) => event.type === "lane_change_blocked");
  return { outcome: entered ? "exited" : missed.length > 0 ? "missed_exit" : "neither", exit_tick: entered?.tick ?? null, missed_exit_events: missed.length, missed_exit_tick: missed[0]?.tick ?? null,
    completed_tick: done?.tick ?? null, intent_tick: intent?.tick ?? null, blocked_events: blocked.length, blocked_reasons: [...new Set(blocked.map(({ event }) => event.reason))], lane_change_start_tick: changeStart, ego_stalled: longest >= 600, ego_longest_still_ticks: longest };
}
