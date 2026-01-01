import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const PULSE_TICKS = 240;
const STRESS_PULSES = 50;
const HALF_BOX_M = 6;
const APPROACH_START_M = 50;
const DEPARTURE_END_M = 30;
const LANE_WIDTH_M = 3.5;
const MIN_STOP_S = 0.4;
const SPEED_MPS = 8;
const definitions = [
  ["north", "a", [0, -1]], ["east", "b", [-1, 0]], ["south", "c", [0, 1]], ["west", "d", [1, 0]],
];
const cases = {
  staggered: { south: 1, north: 11, east: 21, west: 31 },
  simultaneous: { north: 1, east: 1, south: 1, west: 1 },
  "yield-right": { north: 1, west: 1 },
};

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car"], width_m: LANE_WIDTH_M, road_class: "urban" };
}

export function createAllWayStopDemoScenario(caseName = "simultaneous", { reverseDeclarations = false, stress = false } = {}) {
  requireValid(Object.hasOwn(cases, caseName), `Unknown all-way STOP case. Expected ${Object.keys(cases).join(", ")}`);
  const lanes = [], movements = [], stop_lines = [], stop_controls = [];
  for (const [approach, , [dx, dy]] of definitions) {
    // The center of each travel lane sits half a lane width right of the street centerline.
    const point = (along, right = LANE_WIDTH_M / 2) => [along * dx + right * dy, along * dy - right * dx, 0];
    const incoming = `${approach}:in`, outgoing = `${approach}:out`, movement = `${approach}:through`, stop = `${approach}:line`;
    lanes.push(lane(incoming, [point(-APPROACH_START_M), point(-HALF_BOX_M)], [outgoing]),
      lane(outgoing, [point(HALF_BOX_M), point(DEPARTURE_END_M)]));
    movements.push({ id: movement, incoming_lane_id: incoming, outgoing_lane_id: outgoing, path_m: [point(-HALF_BOX_M), point(HALF_BOX_M)] });
    stop_lines.push({ id: stop, lane_id: incoming, line_m: [point(-HALF_BOX_M, 0), point(-HALF_BOX_M, LANE_WIDTH_M)] });
    stop_controls.push({ id: `${approach}:stop`, movement_id: movement, stop_line_id: stop, min_stop_s: MIN_STOP_S });
  }
  const pulseCount = stress ? STRESS_PULSES : 1;
  const arrivals = [];
  for (let pulse = 0; pulse < pulseCount; pulse++) {
    for (const [approach, rank] of definitions) {
      if (!Object.hasOwn(cases[caseName], approach)) continue;
      arrivals.push({ id: `${rank}-${approach}-${pulse + 1}`, type: "car", tick: pulse * PULSE_TICKS + cases[caseName][approach],
        start_lane_id: `${approach}:in`, end_lane_id: `${approach}:out`, entry_front_s_m: 18,
        desired_mps: SPEED_MPS, entry_speed_mps: SPEED_MPS });
    }
  }
  const group = { id: "intersection-stop", movement_ids: movements.map(({ id }) => id) };
  if (reverseDeclarations) {
    for (const rows of [lanes, movements, stop_lines, stop_controls, group.movement_ids, arrivals]) rows.reverse();
  }
  return {
    manifest: { schema_version: "0.1", scenario_id: `synthetic-all-way-stop-${caseName}${stress ? "-stress" : ""}`,
      site_id: "synthetic-four-way-stop", coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS,
      duration_ticks: pulseCount * PULSE_TICKS, source: { dataset: "synthetic", recording_id: caseName },
      closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements, stop_lines, stop_controls, signal_groups: [], all_way_stops: [group] },
    arrivals,
  };
}

function scheduledOrder(rows, property) {
  return rows.filter(row => row[property] !== null).sort((a, b) => a[property] - b[property] || a.id.localeCompare(b.id))
    .map(row => row.approach);
}

function measure(scenario) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const actors = new Map(scenario.arrivals.map(({ id, tick, start_lane_id }) => [id,
    { id, approach: start_lane_id.split(":")[0], request_tick: tick, full_stop_tick: null, pass_tick: null,
      movement_entry_tick: null, completion_tick: null }]));
  const updateTrace = (observation, events) => {
    const byAgent = (a, b) => (a.agent_id ?? a.id ?? "").localeCompare(b.agent_id ?? b.id ?? "");
    const agents = observation.agents.toSorted(byAgent);
    const orderedEvents = events.toSorted((a, b) => byAgent(a, b) || a.type.localeCompare(b.type));
    trace.update(`${JSON.stringify([{ ...observation, agents }, orderedEvents])}\n`);
  };
  let pairedFrames = 0, overlappingFrames = 0, overlappingPairFrames = 0;
  updateTrace(world.reset(scenario), []);
  let step;
  do {
    step = world.step();
    const { agents } = step.observation;
    updateTrace(step.observation, step.events);
    if (agents.length > 1) {
      const bodies = agents.map(footprint);
      let overlap = 0;
      pairedFrames++;
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          if (footprintsOverlap(bodies[i], bodies[j])) overlap++;
        }
      }
      overlappingPairFrames += overlap;
      if (overlap > 0) overlappingFrames++;
    }
    for (const event of step.events) {
      const actor = actors.get(event.agent_id);
      if (event.type === "stop_sign_full_stop") actor.full_stop_tick = event.tick;
      if (event.type === "stop_sign_pass") actor.pass_tick = event.tick;
      if (event.type === "movement_enter") actor.movement_entry_tick = event.tick;
      if (event.type === "despawn" && event.reason === "route_completed") actor.completion_tick = event.tick;
    }
  } while (!step.done);
  const actorRows = [...actors.values()].sort((a, b) => a.id.localeCompare(b.id));
  const pulses = Map.groupBy(actorRows, ({ request_tick }) => Math.floor((request_tick - 1) / PULSE_TICKS));
  const first = pulses.get(0);
  const passOrder = scheduledOrder(first, "pass_tick");
  return { requested: actorRows.length, completed: actorRows.filter(row => row.completion_tick !== null).length,
    first_pulse: { actors: first, stop_order: scheduledOrder(first, "full_stop_tick"), pass_order: passOrder },
    pulses: pulses.size,
    identical_pass_order_pulses: [...pulses.values()].filter(rows => JSON.stringify(scheduledOrder(rows, "pass_tick")) === JSON.stringify(passOrder)).length,
    footprint_audit: { paired_frames_checked: pairedFrames, overlapping_frames: overlappingFrames, overlapping_pair_frames: overlappingPairFrames },
    trace_sha256: trace.digest("hex") };
}

export function runAllWayStopDemo(caseName, { stress = false } = {}) {
  const names = caseName === undefined ? Object.keys(cases) : [caseName];
  return { experiment: "synthetic-four-way-stop", step_ms: STEP_NS / 1e6,
    assumptions: { traffic_side: "right-hand", vehicle_speed_mps: SPEED_MPS, stop_dwell_s: MIN_STOP_S,
      through_movements_only: true, lane_width_m: LANE_WIDTH_M, pulse_spacing_s: PULSE_TICKS * STEP_NS / 1e9 },
    simulation_duration_s: (stress ? STRESS_PULSES : 1) * PULSE_TICKS * STEP_NS / 1e9,
    cases: Object.fromEntries(names.map(name => {
      const base = measure(createAllWayStopDemoScenario(name, { stress }));
      const reverse = measure(createAllWayStopDemoScenario(name, { stress, reverseDeclarations: true }));
      return [name, { ...base, reversed_declarations_trace_sha256: reverse.trace_sha256,
        order_invariant: base.trace_sha256 === reverse.trace_sha256 }];
    })) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, stress: { type: "boolean" }, export: { type: "string" } } });
    const options = { stress: values.stress };
    const result = values.export === undefined ? JSON.stringify(report = runAllWayStopDemo(values.case, options), null, 2) :
      await writeCorridorPackage(createAllWayStopDemoScenario(values.case, options), values.export);
    process.stdout.write(`${result}\n`);
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(runAllWayStopDemo(values.case, options), "cases", values.case)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
