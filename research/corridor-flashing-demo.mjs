import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION_TICKS = 1_000;
const MAJOR = "west-to-east";
const MINOR = "south-to-north";
const MAJOR_SIGNAL = "major-signal";
const MINOR_SIGNAL = "minor-signal";
const APPROACH_SPEED_MPS = 5;
const CASES = ["flashing", "steady"];

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car", "motorcycle"] };
}

function arrival(id, tick, approach, front, speed, type = "car") {
  const [start_lane_id, end_lane_id] = approach === MAJOR ? ["west", "east"] : ["south", "north"];
  return { id, tick, type, start_lane_id, end_lane_id, entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed };
}

function timeline(caseName) {
  const periods = [
    [0, "green", "red"],
    [150, "yellow", "red"],
    ...(caseName === "flashing" ? [
      [180, "flashing_yellow", "flashing_red"],
    ] : [
      [180, "red", "red"],
      [190, "red", "green"],
      [360, "red", "yellow"],
      [390, "red", "red"],
      [400, "green", "red"],
      [570, "yellow", "red"],
    ]),
    [600, "red", "red"],
    [630, "green", "red"],
    [760, "yellow", "red"],
    [790, "red", "red"],
    [800, "red", "green"],
  ];
  return periods.flatMap(([tick, major, minor], i) => [[MAJOR_SIGNAL, major], [MINOR_SIGNAL, minor]].map(([signal_group_id, state]) => ({
    signal_group_id, state, tick, until_tick: periods[i + 1]?.[0] ?? DURATION_TICKS + 1, source: "synthetic controller",
  })));
}

export function createFlashingDemoScenario(caseName = "flashing") {
  requireValid(CASES.includes(caseName), "Expected flashing or steady signal comparison case");
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-taiwan-flashing-${caseName}`, site_id: "synthetic-taiwan-flashing",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: caseName }, closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("west", [[-60, 0, 0], [-5, 0, 0]], ["east"]),
        lane("east", [[5, 0, 0], [53, 0, 0]]),
        lane("south", [[0, -50, 0], [0, -5, 0]], ["north"]),
        lane("north", [[0, 5, 0], [0, 52, 0]]),
      ],
      movements: [
        { id: MAJOR, incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] },
        { id: MINOR, incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -5, 0], [0, 5, 0]] },
      ],
      stop_lines: [
        { id: "major-line", lane_id: "west", line_m: [[-5, -1.75, 0], [-5, 1.75, 0]] },
        { id: "minor-line", lane_id: "south", line_m: [[-1.75, -5, 0], [1.75, -5, 0]] },
      ],
      signal_groups: [
        { id: MAJOR_SIGNAL, movement_ids: [MAJOR], stop_line_ids: ["major-line"], flashing_yellow_speed_mps: APPROACH_SPEED_MPS },
        { id: MINOR_SIGNAL, movement_ids: [MINOR], stop_line_ids: ["minor-line"] },
      ],
      yield_rules: [{ id: "minor-yields-to-major", movement_id: MINOR, priority_movement_ids: [MAJOR],
        min_gap_s: 3, priority_lookahead_m: 45 }],
    },
    signalIntervals: timeline(caseName),
    arrivals: [
      arrival("major-before", 1, MAJOR, 15, 10),
      arrival("major-priority", 226, MAJOR, 24, 10),
      arrival("minor-competing", 230, MINOR, 36, 6),
      arrival("minor-later", 420, MINOR, 22, 8, "motorcycle"),
      arrival("major-after", 610, MAJOR, 51.5, 4.5),
      arrival("minor-after", 680, MINOR, 22, 8),
    ],
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const trace = createHash("sha256");
  const waits = Object.fromEntries(scenario.arrivals.map(({ id }) => [id, {}]));
  const requestTicks = new Map(scenario.arrivals.map(({ id, tick }) => [id, tick]));
  const passes = [];
  const controlEvents = [];
  const completions = [];
  let previous = world.reset(scenario);
  let result;
  trace.update(JSON.stringify(previous));
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const { agents } = result.observation;
    audit.step(agents);
    for (const { id, wait_reason: reason } of agents) {
      if (reason) waits[id][reason] = (waits[id][reason] ?? 0) + 1;
    }
    for (const event of result.events) {
      if (event.type === "signal_pass") {
        const actor = agents.find(agent => agent.id === event.agent_id);
        passes.push({ agent_id: event.agent_id, movement_id: event.movement_id, tick: event.tick,
          state_at_decision: previous.signals[event.signal_group_id]?.state, speed_mps: actor ? Math.hypot(...actor.velocity_mps) : null });
      }
      if (/^(?:stop_sign_|flashing_|yield_)/.test(event.type)) controlEvents.push(event);
      if (event.type === "despawn" && event.reason === "route_completed") {
        completions.push({ agent_id: event.agent_id, tick: event.tick,
          request_to_exit_s: (event.tick - requestTicks.get(event.agent_id)) * STEP_NS / 1e9 });
      }
    }
    previous = result.observation;
  } while (!result.done);
  return { signal_intervals: scenario.signalIntervals, passes, control_events: controlEvents,
    stopped_ticks_by_agent_and_reason: waits, completions,
    footprint_audit: audit.result(), trace_sha256: trace.digest("hex") };
}

export function runFlashingDemo() {
  const flashing = createFlashingDemoScenario("flashing");
  const steady = createFlashingDemoScenario("steady");
  const shared = JSON.stringify(flashing.arrivals);
  requireValid(shared === JSON.stringify(steady.arrivals), "Signal scenarios must share the same demand");
  return {
    experiment: "synthetic-taiwan-flashing",
    step_ns: STEP_NS,
    approach_speed_mps: APPROACH_SPEED_MPS,
    shared_demand_sha256: createHash("sha256").update(shared).digest("hex"),
    legal_sources: {
      flashing_indications: "https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=211",
      transitions: "https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=231",
      road_priority: "https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102",
    },
    cases: { flashing: measure(flashing), steady: measure(steady) },
  };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      console.log(await writeCorridorPackage(createFlashingDemoScenario(values.case), values.export));
    } else {
      console.log(JSON.stringify(report = values.case === undefined ? runFlashingDemo() :
        measure(createFlashingDemoScenario(values.case)), null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createFlashingDemoScenario(values.case))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
