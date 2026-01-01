import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION_TICKS = 850;
const TURN = "south-to-east";
const THROUGH = "west-to-east";
const CASES = {
  "california-circular": { red_display: "circular" },
  "california-arrow": { red_display: "arrow" },
  "quebec-unrestricted": { red_display: "circular" },
  "quebec-montreal": { red_display: "circular", regional_prohibition: true },
  "quebec-timed": { red_display: "circular", prohibited_intervals: [{ tick: 90, until_tick: 300 }] },
};

const source = "synthetic controller";
const signal = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function createRightTurnOnRedScenario(name) {
  requireValid(Object.hasOwn(CASES, name), `Expected --case ${Object.keys(CASES).join(" | ")}`);
  const { red_display, regional_prohibition, prohibited_intervals } = structuredClone(CASES[name]);
  const lane = (id, centerline_m, successors, allowed_types) => ({ id, centerline_m, successors, allowed_types, width_m: 3.5 });
  const arrival = (id, type, tick, start_lane_id, entry_front_s_m, speed) => ({
    id, type, tick, start_lane_id, end_lane_id: "east", entry_front_s_m, entry_speed_mps: speed, desired_mps: speed,
  });
  const turnPath = Array.from({ length: 5 }, (_, index) => {
    const angle = (index + 1) * Math.PI / 12;
    return [8 - 8 * Math.cos(angle), -8 + 8 * Math.sin(angle), 0];
  });

  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-right-turn-on-red-${name}`, site_id: "synthetic-right-turn-on-red",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: name }, closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("west", [[-50, 0, 0], [-9, 0, 0]], ["east"], ["car", "bicycle"]),
        lane("south", [[0, -50, 0], [0, -8, 0]], ["east"], ["car"]),
        lane("east", [[8, 0, 0], [52, 0, 0]], [], ["car", "bicycle"]),
      ],
      movements: [
        { id: THROUGH, incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-9, 0, 0], [8, 0, 0]] },
        { id: TURN, incoming_lane_id: "south", outgoing_lane_id: "east", path_m: [[0, -8, 0], ...turnPath, [8, 0, 0]] },
      ],
      stop_lines: [
        { id: "major-line", lane_id: "west", line_m: [[-9, -1.75, 0], [-9, 1.75, 0]] },
        { id: "turn-line", lane_id: "south", line_m: [[-1.75, -8, 0], [1.75, -8, 0]] },
      ],
      signal_groups: [
        { id: "major-signal", movement_ids: [THROUGH], stop_line_ids: ["major-line"] },
        { id: "turn-signal", movement_ids: [TURN], stop_line_ids: ["turn-line"], red_display },
        { id: "walk-signal", movement_ids: [], stop_line_ids: [] },
      ],
      right_turn_on_red: [{ id: "south-right-turn-on-red", movement_id: TURN,
        priority_movement_ids: [THROUGH], min_gap_s: 4, priority_lookahead_m: 38,
        ...(regional_prohibition !== undefined && { regional_prohibition }),
        ...(prohibited_intervals !== undefined && { prohibited_intervals }) }],
      crosswalks: [{ id: "turn-crosswalk", path_m: [[2, -7, 0], [2, -1.7, 0]],
        signal_group_id: "walk-signal", conflict_movement_ids: [TURN] }],
    },
    signalIntervals: [
      signal("major-signal", "green", 0, 430), signal("major-signal", "yellow", 430, 450),
      signal("major-signal", "red", 450, DURATION_TICKS + 1),
      signal("turn-signal", "red", 0, 460), signal("turn-signal", "green", 460, DURATION_TICKS + 1),
      signal("walk-signal", "red", 0, 100), signal("walk-signal", "green", 100, 175),
      signal("walk-signal", "red", 175, DURATION_TICKS + 1),
    ],
    arrivals: [
      arrival("priority-car", "car", 1, "west", 10, 9),
      arrival("turn-priority-car", "car", 1, "south", 38, 4),
      arrival("turn-pedestrian", "car", 105, "south", 38, 4),
      arrival("priority-bicycle", "bicycle", 195, "west", 18, 5),
      arrival("turn-priority-bicycle", "car", 195, "south", 35, 4),
      arrival("turn-after-window", "car", 320, "south", 22, 4),
    ],
    pedestrians: [{ id: "pedestrian", tick: 102, direction: 1, crosswalk_id: "turn-crosswalk", speed_mps: 1 }],
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeCrosswalks: true,
    includeSameSection: true, sweptActor: () => true });
  const trace = createHash("sha256");
  const turns = new Map(scenario.arrivals.filter(row => row.start_lane_id === "south").map(({ id, tick }) => [id,
    { agent_id: id, request_tick: tick, stop_tick: null, pass: null, completed_tick: null, wait_ticks: {}, yield_waits: [] }]));
  const priorityPasses = [], violations = [];
  let completed = 0, pedestrianExit = null;
  let previous = world.reset(scenario), frame;
  trace.update(JSON.stringify(previous));
  audit.step(previous.agents);
  do {
    frame = world.step();
    trace.update(JSON.stringify(frame));
    audit.step(frame.observation.agents);
    for (const { id, wait_reason: reason } of frame.observation.agents) {
      const turn = turns.get(id);
      if (turn && reason) turn.wait_ticks[reason] = (turn.wait_ticks[reason] ?? 0) + 1;
    }
    for (const event of frame.events) {
      const turn = turns.get(event.agent_id);
      switch (event.type) {
        case "right_turn_on_red_full_stop": turn.stop_tick = event.tick; break;
        case "yield_wait": if (turn) turn.yield_waits.push(event); break;
        case "signal_pass": {
          const pass = { ...event, signal_state: previous.signals[event.signal_group_id].state };
          if (turn) turn.pass = pass;
          else priorityPasses.push(pass);
          break;
        }
        case "vehicle_signal_violation": case "pedestrian_signal_violation": violations.push(event); break;
        case "despawn":
          if (event.reason === "crosswalk_cleared") {
            pedestrianExit = event.tick;
            completed++;
          } else if (event.reason === "route_completed") {
            completed++;
            if (turn) turn.completed_tick = event.tick;
          }
          break;
      }
    }
    previous = frame.observation;
  } while (!frame.done);
  const [policy] = scenario.map.right_turn_on_red;
  return { red_display: scenario.map.signal_groups.find(row => row.id === "turn-signal").red_display,
    regional_prohibition: policy.regional_prohibition ?? false, prohibited_intervals: policy.prohibited_intervals ?? [],
    requested: scenario.arrivals.length + scenario.pedestrians.length, completed,
    demand_sha256: hash([scenario.arrivals, scenario.pedestrians]), turns: [...turns.values()],
    priority_passes: priorityPasses, pedestrian_crosswalk_exit_tick: pedestrianExit,
    violations, footprint_audit: audit.result(), trace_sha256: trace.digest("hex") };
}

export function compareRightTurnOnRed() {
  const scenarios = Object.keys(CASES).map(name => [name, createRightTurnOnRedScenario(name)]);
  const results = scenarios.map(([name, scenario]) => [name, measure(scenario)]);
  const demand = results[0][1].demand_sha256;
  requireValid(results.every(([, row]) => row.demand_sha256 === demand), "Expected matched vehicle and pedestrian demand");
  return { experiment: "synthetic-right-turn-on-red", step_ms: STEP_NS / 1e6, duration_s: DURATION_TICKS * STEP_NS / 1e9,
    demand_sha256: demand, cases: Object.fromEntries(results) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      requireValid(values.case !== undefined, "Specify --case with --export");
      console.log(await writeCorridorPackage(createRightTurnOnRedScenario(values.case), values.export));
    } else {
      report = values.case === undefined ? compareRightTurnOnRed() : measure(createRightTurnOnRedScenario(values.case));
      console.log(JSON.stringify(report, null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createRightTurnOnRedScenario(values.case))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
