import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { actorBody } from "./range-sensors.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["clear", "occluded", "fog"];
const radarCases = ["fog", "radar-fog", "radar-blind"];
const driver = "ground-car";
const radarId = "approach-radar";
const reactionTicks = 4;
const speedCap = 4;
const holdTicks = 25;

function matchesRunner(scan, runner) {
  if (!runner?.valid) return false;
  const center = actorBody(runner).center;
  const { position_m, basis_enu } = scan.pose;
  return scan.detections.some(({ range_m, azimuth_rad, elevation_rad }) => {
    const horizontal = range_m * Math.cos(elevation_rad);
    const forward = horizontal * Math.cos(azimuth_rad);
    const left = horizontal * Math.sin(azimuth_rad);
    const up = range_m * Math.sin(elevation_rad);
    return center.every((coordinate, i) => Math.abs(coordinate - (position_m[i] +
      forward * basis_enu[0][i] + left * basis_enu[1][i] + up * basis_enu[2][i])) < 1e-8);
  });
}

function run(name, behaviourLegacy) {
  requireValid(cases.includes(name) || radarCases.includes(name), `Unknown visibility case: ${name}`);
  const radarInstalled = name === "radar-fog" || name === "radar-blind";
  const scenario = createRedPedestrianScenario("early-red");
  const arrivals = scenario.arrivals.filter(row => row.id !== "follower-car");
  arrivals[0].entry_front_s_m = 28;
  scenario.manifest.scenario_id = `driver-visibility-${name}`;
  scenario.manifest.source.recording_id = name;
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy; // a test pins a behaviour; otherwise the world follows the switch
  scenario.arrivals = [];
  scenario.signalIntervals = scenario.signalIntervals.filter(row => row.signal_group_id === "walk");
  scenario.signalIntervals.push({ signal_group_id: "town", state: "green", tick: 0, until_tick: 601, source: "synthetic" });
  scenario.driver_visibility = { observers: [{ id: "driver-eyes", agent_id: driver, target_ids: ["runner"],
    eye_offset_m: [0.3, 0, 1.2], range_m: 65, half_fov_rad: Math.PI / 3 }] };
  if (name === "occluded") scenario.driver_visibility.obstacles = [{ id: "roadside-screen", min_m: [-7, -3.6, 0], max_m: [-4.5, -1.05, 2.7] }];
  if (radarCases.includes(name)) scenario.weather = { volumes: [{ id: "crosswalk-fog", min_m: [-10, -8, 0], max_m: [2, 8, 4],
    tick: 0, until_tick: 601, optical_extinction_per_m: 0.55 }] };
  if (radarInstalled) scenario.range_sensors = { sensors: [{ id: radarId, type: "radar", range_m: 20,
    period_ticks: 2, phase_tick: 1, half_fov_rad: 0.5, half_vertical_fov_rad: 0.15,
    mount: { agent_id: driver, position_m: [1.6, 0, 0.8], yaw_rad: name === "radar-blind" ? Math.PI / 2 : 0 } }] };

  const world = new CorridorWorld();
  const actions = [], statuses = {};
  const radar = { installed: radarInstalled, first_echo_tick: null, first_echo_matches_runner: null,
    target_present_scans: { unsampled: 0, empty: 0, echo: 0 } };
  const result = { first_visible_tick: null, first_cap_tick: null, first_brake_tick: null,
    first_crossing_wait_tick: null, crossing_entry_tick: null, ground_stop_line_tick: null, bridge_exit_tick: null, completed: 0,
    body_comparable_frames: 0, body_overlap_frames: 0 };
  let observation = world.reset(scenario);
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const action = { target_tick: tick };
    const incoming = arrivals.filter(row => row.tick === tick);
    if (incoming.length) action.arrivals = incoming;
    const before = observation.agents.find(row => row.id === driver);
    const firstWarning = Math.min(result.first_visible_tick ?? Infinity, radar.first_echo_tick ?? Infinity);
    if (before?.lane_id === "west" && observation.tick >= firstWarning + reactionTicks &&
      observation.tick < firstWarning + reactionTicks + holdTicks) {
      action.speed_caps = [{ agent_id: driver, max_speed_mps: speedCap }];
      result.first_cap_tick ??= tick;
    }
    const frame = world.step(action);
    actions.push(action);
    observation = frame.observation;
    const car = observation.agents.find(row => row.id === driver);
    const runner = observation.agents.find(row => row.id === "runner");
    if (radarInstalled && car?.valid) {
      const scan = observation.range_measurements.find(row => row.sensor_id === radarId);
      if (runner?.valid) radar.target_present_scans[!scan ? "unsampled" : scan.detections.length ? "echo" : "empty"]++;
      if (car.lane_id === "west" && scan?.detections.length > 0 && radar.first_echo_tick === null) {
        radar.first_echo_tick = tick;
        radar.first_echo_matches_runner = matchesRunner(scan, runner);
      }
    }
    if (car?.valid && runner?.valid) {
      result.body_comparable_frames++;
      result.body_overlap_frames += Number(footprintsOverlap(footprint(car), footprint(runner)));
    }
    const target = observation.driver_visibility[0].targets[0];
    if (target) {
      statuses[target.status] = (statuses[target.status] ?? 0) + 1;
      if (target.status === "visible") result.first_visible_tick ??= tick;
    }
    if (frame.applied_actions[driver]?.acceleration_mps2 < -1e-8) result.first_brake_tick ??= tick;
    if (car?.wait_reason === "pedestrian_crossing") result.first_crossing_wait_tick ??= tick;
    for (const event of frame.events) {
      if (event.type === "pedestrian_conflict_entry") result.crossing_entry_tick = tick;
      if (event.type === "signal_pass" && event.agent_id === driver) result.ground_stop_line_tick = tick;
      if (event.type === "despawn") {
        result.completed++;
        if (event.agent_id === "bridge-car") result.bridge_exit_tick = tick;
      }
    }
  }
  return { scenario, actions, result: { ...result, statuses, radar } };
}

export function compareDriverVisibility({ behaviourLegacy } = {}) {
  return { study: "synthetic-driver-visibility-v1", step_ns: 100_000_000, reaction_delay_ticks: reactionTicks, speed_cap_mps: speedCap,
    cases: Object.fromEntries(cases.map(name => [name, run(name, behaviourLegacy).result])) };
}

export function compareRadarWarning({ behaviourLegacy } = {}) {
  return { study: "synthetic-radar-warning-v1", step_ns: 100_000_000, reaction_delay_ticks: reactionTicks, speed_cap_mps: speedCap,
    cases: Object.fromEntries(radarCases.map(name => [name, run(name, behaviourLegacy).result])) };
}

if (import.meta.main) {
  try {
    let report, exported;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, "compare-radar": { type: "boolean" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    requireValid(!values["compare-radar"] || values.export === undefined, "Run --compare-radar or --export separately");
    if (values.export === undefined) console.log(JSON.stringify(report = values["compare-radar"] ? compareRadarWarning() : compareDriverVisibility(), null, 2));
    else {
      exported = run(values.case ?? "occluded");
      const { scenario, actions } = exported;
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that run's own measurement (the visibility and radar cases alike).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : exported.result),
      // statuses[status]++ per scanned tick, and radar.target_present_scans[kind]++ per scan: tallies.
      units: { statuses: "count", target_present_scans: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
