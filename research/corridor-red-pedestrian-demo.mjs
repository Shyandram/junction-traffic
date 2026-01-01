import { parseArgs } from "node:util";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createCrosswalkWeatherScenario } from "./corridor-weather-experiment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createCrosswalkEncounterObserver } from "./crosswalk-encounter-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["compliant", "early-red"];
const stepNs = 100_000_000;

export function createRedPedestrianScenario(name) {
  requireValid(cases.includes(name) || name === "itinerary", "Expected --case compliant, early-red or itinerary");
  const { map, manifest } = createCrosswalkWeatherScenario();
  map.crosswalks[0].conflict_bands = [{ movement_id: "through", start_s_m: 2, end_s_m: 5 }];
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  const scenario = {
    manifest: { ...manifest, scenario_id: `red-pedestrian-${name}`, duration_ticks: 600,
      source: { dataset: "synthetic", recording_id: name } },
    map,
    arrivals: [
      { id: "ground-car", type: "car", tick: 175, start_lane_id: "west", end_lane_id: "east",
        entry_front_s_m: 37, entry_speed_mps: 8, desired_mps: 8 },
      { id: "follower-car", type: "car", tick: 208, start_lane_id: "west", end_lane_id: "east",
        entry_front_s_m: 37, entry_speed_mps: 8, desired_mps: 8 },
      { id: "bridge-car", type: "car", tick: 175, start_lane_id: "bridge", end_lane_id: "bridge",
        entry_front_s_m: 37, entry_speed_mps: 8, desired_mps: 8 },
    ],
    pedestrians: [
      { id: "patient", crosswalk_id: "town-crosswalk", tick: 201, speed_mps: 1.5 },
      { id: "runner", crosswalk_id: "town-crosswalk", tick: 201, speed_mps: 2.5,
        ...(name === "early-red" && { red_entry_until_tick: 211 }) },
    ],
    signalIntervals: [phase("walk", "green", 0, 200), phase("walk", "red", 200, 350), phase("walk", "green", 350, 601),
      phase("town", "red", 0, 205), phase("town", "green", 205, 335), phase("town", "yellow", 335, 340), phase("town", "red", 340, 601)],
  };
  if (name === "itinerary") {
    map.pedestrian_network = {
      nodes: [-6.5, -3.5, 3.5, 6.5].map((y, index) => ({ id: `walk-${index}`, position_m: [0, y, 0] })),
      links: [
        { id: "approach-walk", from_node_id: "walk-0", to_node_id: "walk-1" },
        { id: "crossing-link", from_node_id: "walk-1", to_node_id: "walk-2", crosswalk_id: "town-crosswalk" },
        { id: "exit-walk", from_node_id: "walk-2", to_node_id: "walk-3" },
      ],
    };
    const [{ id, tick, speed_mps }] = scenario.pedestrians;
    scenario.pedestrians = [{ id, tick, speed_mps, origin_node_id: "walk-0", destination_node_id: "walk-3" }];
  }
  return scenario;
}

function measure(scenario) {
  const world = new CorridorWorld();
  const encounter = createCrosswalkEncounterObserver({ path_m: [[0, -1.5, 0], [0, 1.5, 0]], width_m: 4.8 });
  encounter.observe(world.reset(scenario));
  const events = [];
  let followerWaitTicks = 0, followerMinSpeed = Infinity;
  let frame;
  do {
    frame = world.step();
    encounter.observe(frame.observation);
    const follower = frame.observation.agents.find(agent => agent.id === "follower-car" && agent.lane_id === "west");
    if (follower) {
      followerWaitTicks += Number(follower.wait_reason === "pedestrian_crossing");
      followerMinSpeed = Math.min(followerMinSpeed, Math.hypot(...follower.velocity_mps));
    }
    events.push(...frame.events);
  } while (!frame.done);
  const seconds = tick => tick * stepNs / 1e9;
  const time = (type, id) => seconds(events.find(row => row.type === type && row.agent_id === id)?.tick ?? NaN);
  const { exposure } = encounter.result();
  return {
    runner_departure_s: time("spawn", "runner"), patient_departure_s: time("spawn", "patient"),
    ground_car_pass_s: time("signal_pass", "ground-car"), follower_pass_s: time("signal_pass", "follower-car"),
    follower_crossing_wait_s: seconds(followerWaitTicks), follower_min_approach_mps: followerMinSpeed,
    bridge_car_exit_s: time("despawn", "bridge-car"), completed: events.filter(row => row.type === "despawn").length,
    red_events: events.filter(row => row.type === "pedestrian_signal_violation" || row.type === "pedestrian_conflict_entry"),
    exposure,
  };
}

export function compareRedPedestrianEntry() {
  return { study: "synthetic-pedestrian-red-entry-v1", walk_red_s: 20,
    cases: Object.fromEntries(cases.map(name => [name, measure(createRedPedestrianScenario(name))])) };
}

function runPaceCase(protection, slower, actions) {
  requireValid(protection === "band" || protection === "whole", "Expected --case band or whole for the pace policy");
  const scenario = createRedPedestrianScenario("itinerary");
  scenario.manifest.scenario_id = `pedestrian-pace-${protection}`;
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  if (protection === "whole") delete scenario.map.crosswalks[0].conflict_bands;
  scenario.signalIntervals = [["walk", 240], ["town", 280]].flatMap(([signal_group_id, change]) =>
    [["red", 0, change], ["green", change, 601]].map(([state, tick, until_tick]) =>
      ({ signal_group_id, state, tick, until_tick, source: "synthetic" })));
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true, includeMovements: true,
    sweptActor: row => row.id === "patient" });
  const events = [];
  let paceSteps = 0;
  for (let target_tick = 1; target_tick <= scenario.manifest.duration_ticks; target_tick++) {
    const input = { target_tick };
    const result = slower ? world.stepWithTrafficPolicy(input, ({ pedestrians }) => pedestrians
      .filter(row => row.stage === "crossing").map(({ agent_id }) => ({ agent_id, max_speed_mps: 0.75 }))) :
      { frame: world.step(input), actions: input };
    actions?.push(result.actions);
    paceSteps += result.actions.pedestrian_speed_caps?.length ?? 0;
    events.push(...result.frame.events);
    audit.step(result.frame.observation.agents);
  }
  const tickAt = (type, id) => events.find(row => row.type === type && row.agent_id === id)?.tick ?? null;
  return { scenario, summary: { entry_tick: tickAt("pedestrian_crosswalk_enter", "patient"),
    clear_tick: tickAt("pedestrian_crosswalk_exit", "patient"), ground_pass_tick: tickAt("signal_pass", "ground-car"),
    follower_pass_tick: tickAt("signal_pass", "follower-car"), bridge_exit_tick: tickAt("despawn", "bridge-car"),
    completed: events.filter(row => row.type === "despawn").length, pace_steps: paceSteps, audit: audit.result().swept_actors } };
}

export function comparePedestrianPace() {
  return Object.fromEntries(["band", "whole"].map(kind => [kind,
    { rules: runPaceCase(kind, false).summary, slow: runPaceCase(kind, true).summary }]));
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, "pace-policy": { type: "boolean" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = values["pace-policy"] ? comparePedestrianPace() : compareRedPedestrianEntry(), null, 2));
    else if (values["pace-policy"]) {
      const actions = [];
      const { scenario } = runPaceCase(values.case ?? "band", true, actions);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    else console.log(await writeCorridorPackage(createRedPedestrianScenario(values.case ?? "early-red"), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : (values["pace-policy"] ? runPaceCase(values.case ?? "band", true).summary : measure(createRedPedestrianScenario(values.case ?? "early-red")))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
