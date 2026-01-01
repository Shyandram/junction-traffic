import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const startTick = 31;
const releaseTick = 56;
const speedCap = 7;
const cruise = 15;
const stepNs = 100_000_000;
const actors = ["ego", "follower", "second-follower", "adjacent"];

export function createEgoBrakingReplay(condition) {
  requireValid(condition === "baseline" || condition === "brake", "Expected baseline or brake");
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "ego-braking", site_id: "synthetic-two-lane",
      coordinate_frame: { axes: "ENU" }, step_ns: stepNs, duration_ticks: 400,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" }, source: { dataset: "synthetic", recording_id: "ego-braking" } },
    map: { topology_version: "connected-3d-v1", lanes: ["main", "adjacent"].map((id, index) => ({
      id, centerline_m: [[0, index * 3.5, 0], [400, index * 3.5, 0]], width_m: 3.5, successors: [], allowed_types: ["car"],
    })), movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [],
  };
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (const [index, id] of actors.entries()) {
    const lane = id === "adjacent" ? "adjacent" : "main";
    actions[index].arrivals = [{ id, type: "car", start_lane_id: lane, end_lane_id: lane,
      entry_front_s_m: [120, 93, 66, 93][index], desired_mps: cruise, entry_speed_mps: cruise }];
  }
  if (condition === "brake") {
    for (let tick = startTick; tick < releaseTick; tick++) actions[tick - 1].speed_caps = [{ agent_id: "ego", max_speed_mps: speedCap }];
  }
  return { scenario, actions };
}

function run({ scenario, actions }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  return actions.map(action => world.step(action));
}

const agentsById = frame => new Map(frame.observation.agents.map(agent => [agent.id, agent]));
const exitTicks = frames => new Map(frames.flatMap(frame => frame.boundary.exited).map(row => [row.id, row.tick]));

// One condition's own run, for its exported package: each actor's exit tick, the closest gap in each leader-follower
// pair (the same gap as compareEgoBraking), and the safety brakes. Both conditions report the same names.
function measureEgoBrakingRun(condition) {
  const frames = run(createEgoBrakingReplay(condition));
  const exits = exitTicks(frames);
  const gaps = [["ego", "follower"], ["follower", "second-follower"]].map(([leader, follower]) =>
    ({ id: `${leader}/${follower}`, leader, follower, min_gap_m: Infinity }));
  for (const frame of frames) {
    const agents = agentsById(frame);
    for (const row of gaps) {
      const leader = agents.get(row.leader), follower = agents.get(row.follower);
      if (!leader || !follower) continue;
      row.min_gap_m = Math.min(row.min_gap_m, leader.position_m[0] - follower.position_m[0] - (leader.length_m + follower.length_m) / 2);
    }
  }
  return { completed: exits.size, exit_ticks: Object.fromEntries(actors.map(id => [id, exits.get(id) ?? null])),
    gaps: gaps.map(({ id, min_gap_m }) => ({ id, min_gap_m: Number.isFinite(min_gap_m) ? min_gap_m : null })),
    emergency_brakes: frames.flatMap(frame => frame.events).filter(isCannotStopEvent).length };
}

export function compareEgoBraking() {
  const baseline = run(createEgoBrakingReplay("baseline"));
  const brake = run(createEgoBrakingReplay("brake"));
  const controlExits = exitTicks(baseline), brakeExits = exitTicks(brake);
  const metrics = Object.fromEntries(actors.map(id => [id, {
    first_slower_tick: null, peak_speed_reduction_mps: 0,
    exit_delay_ticks: controlExits.has(id) && brakeExits.has(id) ? brakeExits.get(id) - controlExits.get(id) : null,
  }]));
  const gaps = [["ego", "follower"], ["follower", "second-follower"]].map(([leader, follower]) =>
    ({ leader, follower, baseline_gap_m: Infinity, brake_gap_m: Infinity }));
  for (const [index, frame] of brake.entries()) {
    const control = agentsById(baseline[index]), treatment = agentsById(frame);
    for (const id of actors) {
      if (!control.has(id) || !treatment.has(id)) continue;
      const difference = control.get(id).velocity_mps[0] - treatment.get(id).velocity_mps[0];
      if (difference > 1e-6) metrics[id].first_slower_tick ??= frame.observation.tick;
      metrics[id].peak_speed_reduction_mps = Math.max(metrics[id].peak_speed_reduction_mps, difference);
    }
    for (const row of gaps) {
      for (const [agents, key] of [[control, "baseline_gap_m"], [treatment, "brake_gap_m"]]) {
        const leader = agents.get(row.leader), follower = agents.get(row.follower);
        if (!leader || !follower) continue;
        const gap = leader.position_m[0] - follower.position_m[0] - (leader.length_m + follower.length_m) / 2;
        row[key] = Math.min(row[key], gap);
      }
    }
  }
  return { start_tick: startTick, release_tick: releaseTick, speed_cap_mps: speedCap, step_ns: stepNs, actors: metrics, gaps,
    baseline_completed: controlExits.size, brake_completed: brakeExits.size,
    emergency_brakes: brake.flatMap(frame => frame.events).filter(isCannotStopEvent).length };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string", default: "brake" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareEgoBraking(), null, 2));
    else {
      const { scenario, actions } = createEgoBrakingReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actionsLog = join(values.export, "actions.jsonl");
      await writeFile(actionsLog, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log: actionsLog }));
    }
    // An export is one condition: its result is that run's own measurement.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measureEgoBrakingRun(values.condition)),
      // emergency_brakes counts safety_brake events ("pre-g27") or overrun events ("off", R28); exit_ticks are boundary exit ticks.
      units: { emergency_brakes: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
