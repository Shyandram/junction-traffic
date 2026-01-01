import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { createAllWayStopDemoScenario } from "./corridor-all-way-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION_TICKS = 280;
const MEDIC = "medic";
const OBSTRUCTION = "road-obstruction";
const CLEAR_OBSTRUCTION_AT = 130;
const STOP_WARNINGS_AT = 210;
const conditions = ["ordinary", "wide", "narrow", "lane-line", "blocked", "red-ordinary", "red-junction",
  "signal-priority-legacy", "signal-priority", "all-way-ordinary", "all-way-priority", "curve-ordinary", "curve-wide", "curve-narrow", "curve-blocked",
  "curve-line-ordinary", "curve-line-open", "curve-line-blocked", "curve-line-late-clear",
  "curve-line-compound-ordinary", "curve-line-compound-open", "curve-line-compound-blocked",
  "curve-line-hairpin-blocked", "curve-line-surveyed-blocked", "curve-line-surveyed-hairpin-blocked"];
const CURVE_RADIUS_M = 320;
const PAIRED_CURVE = { radius: 58, start: 32, angleStep: 0.05, bends: 16, width: 3.8 };

function lane(id, centerline_m, successors = [], width_m = 3.5) {
  return { id, centerline_m, successors, width_m, allowed_types: ["car", "motorcycle"] };
}

function arrival(id, start_lane_id, end_lane_id, entry_front_s_m) {
  return { id, type: "car", start_lane_id, end_lane_id, entry_front_s_m, desired_mps: 9, entry_speed_mps: 7,
    ...(id === MEDIC && { response_role: "ambulance" }) };
}

function signal(active) {
  return { agent_id: MEDIC, active, siren: active, lights: active };
}

function curvePoint(station, lateral, z) {
  const angle = station / CURVE_RADIUS_M;
  return [(CURVE_RADIUS_M - lateral) * Math.sin(angle), CURVE_RADIUS_M - (CURVE_RADIUS_M - lateral) * Math.cos(angle), z];
}

function passageCase(scenario, actions, condition) {
  const laneLine = condition === "lane-line";
  const curved = condition.startsWith("curve-");
  const width = condition.endsWith("narrow") ? 3.2 : laneLine ? 3.5 : curved ? 5.4 : 4.6;
  const centerline = z => curved ? Array.from({ length: 53 }, (_, i) => curvePoint(5 * i, 0, z)) : [[0, 0, z], [260, 0, z]];
  const road = lane("road", centerline(0), [], width);
  const deck = lane("deck", centerline(8), [], width);
  scenario.map.lanes.push(road, deck);
  const arrivals = [arrival("lead", "road", "road", 56), arrival(MEDIC, "road", "road", 27), arrival("deck", "deck", "deck", 56)];
  if (laneLine) {
    scenario.map.lanes.push(lane("adjacent", [[0, width, 0], [260, width, 0]], [], width));
    arrivals.push(arrival("neighbor", "adjacent", "adjacent", 57));
  }
  scenario.map.emergency_passages = [{ id: "responder-passage", responder_lane_id: "road", source_s_m: [0, 250],
    mode: laneLine ? "lane-line" : "same-lane", ...(laneLine && { adjacent_lane_id: "adjacent" }) }];
  actions[0].arrivals = arrivals;
  const active = !condition.endsWith("ordinary");
  actions[0].emergency_signals = [signal(active)];
  if (active) actions[STOP_WARNINGS_AT - 1].emergency_signals = [signal(false)];
  if (condition.endsWith("blocked")) {
    const position_m = curved ? curvePoint(76, 1.25, 0) : [76, 1.25, 0];
    actions[0].physics = { objects: [{ id: OBSTRUCTION, kind: "obstruction", physics_state: "settled", position_m,
      yaw_rad: curved ? 76 / CURVE_RADIUS_M : 0, length_m: 3, width_m: 1.4, height_m: 1 }] };
    actions[CLEAR_OBSTRUCTION_AT - 1].physics = { cleared_objects: [OBSTRUCTION] };
  }
}

function gradedCompoundCenterline(start) {
  const points = [[0, 0, 0], [start, 0, 0.055 * start]];
  let heading = 0;
  function append(length) {
    const [x, y] = points.at(-1);
    const east = x + length * Math.cos(heading);
    points.push([east, y + length * Math.sin(heading), 0.055 * east]);
  }
  for (const { count, length, turn } of [{ count: 7, length: 2.8, turn: 0.08 },
    { count: 10, length: 3.45, turn: -0.085 }, { count: 5, length: 4.1, turn: 0.06 }]) {
    for (let step = 0; step < count; step++) {
      heading += turn;
      append(length);
    }
  }
  append(185);
  // The exit follows the last bend segment's heading and grade. Offset one
  // continuous tangent so both lanes share the same grade transition stations.
  points.splice(-2, 1);
  return points;
}

function curvedLaneLineCase(scenario, actions, condition) {
  const hairpin = condition.includes("-hairpin-");
  const surveyed = condition.includes("-surveyed-");
  const { radius, start, angleStep, bends } = hairpin ?
    { ...PAIRED_CURVE, angleStep: Math.PI / 56, bends: 56 } :
    surveyed ? { ...PAIRED_CURVE, radius: 80 } : PAIRED_CURVE;
  const compound = condition.includes("-compound-");
  const width = hairpin ? 4.8 : compound || surveyed ? 4.3 : PAIRED_CURVE.width;
  const point = (angle, offset = 0) => [start + (radius - offset) * Math.sin(angle), radius - (radius - offset) * Math.cos(angle), 0];
  const endAngle = bends * angleStep;
  const arc = Array.from({ length: bends + 1 }, (_, index) => point(index * angleStep));
  const [endX, endY] = arc.at(-1);
  const main = compound ? gradedCompoundCenterline(start) :
    [[0, 0, 0], ...arc, [endX + 185 * Math.cos(endAngle), endY + 185 * Math.sin(endAngle), 0]];
  const normal = (a, b) => {
    const x = b[0] - a[0], y = b[1] - a[1], length = Math.hypot(x, y);
    return [-y / length, x / length];
  };
  const directions = main.slice(1).map((point, index) => normal(main[index], point));
  const side = main.map(([x, y, z], index) => {
    const a = directions[Math.max(0, index - 1)], b = directions[Math.min(directions.length - 1, index)];
    const scale = width / (1 + a[0] * b[0] + a[1] * b[1]);
    return [x + scale * (a[0] + b[0]), y + scale * (a[1] + b[1]), z];
  });
  // Extra collinear survey vertices on one lane still describe the same bend geometry.
  let sidePoints = hairpin ? side.flatMap((point, index) => index > 0 && index % 3 === 0 ?
    [point.map((value, axis) => (value + side[index - 1][axis]) / 2), point] : [point]) : side;
  if (surveyed) {
    // The adjacent arc has a different set of actual turns and a small lateral survey drift.
    const sideArc = [point(0, width), ...Array.from({ length: bends }, (_, index) => {
      const angle = (index + 0.5) * angleStep;
      return point(angle, width + 0.075 * Math.sin(Math.PI * angle / endAngle));
    }), point(endAngle, width)];
    const [x, y] = sideArc.at(-1);
    sidePoints = [[0, width, 0], ...sideArc, [x + 185 * Math.cos(endAngle), y + 185 * Math.sin(endAngle), 0]];
  }
  scenario.map.lanes.push(lane("road", main, [], width), lane("adjacent", sidePoints, [], width),
    lane("deck", main.map(([x, y, z]) => [x, y, z + 8]), [], width));
  scenario.map.emergency_passages = [{ id: "responder-passage", responder_lane_id: "road", adjacent_lane_id: "adjacent",
    source_s_m: [0, 250], mode: "lane-line", ...(surveyed && { surveyed_seam_tolerance_m: 0.18 }) }];
  actions[0].arrivals = [arrival("lead", "road", "road", hairpin ? 142 : 37), arrival(MEDIC, "road", "road", hairpin ? 128 : 14),
    arrival("neighbor", "adjacent", "adjacent", hairpin ? 138 : 39), arrival("deck", "deck", "deck", hairpin ? 142 : 37)];
  const active = !condition.endsWith("-ordinary");
  actions[0].emergency_signals = [signal(active)];
  if (active) actions[STOP_WARNINGS_AT - 1].emergency_signals = [signal(false)];
  if (condition.endsWith("-blocked") || condition.endsWith("-late-clear")) {
    const piece = 9;
    const [nx, ny] = directions[piece];
    const offCenter = (axis, offset) => (main[piece][axis] + main[piece + 1][axis]) / 2 + offset;
    const yaw_rad = hairpin ? 2.1 : compound ? Math.atan2(-nx, ny) : 0.36;
    const position_m = compound ? [offCenter(0, 2.9 * nx), offCenter(1, 2.9 * ny), offCenter(2, 0)] :
      point(yaw_rad, hairpin ? 3.1 : 3.4);
    actions[0].physics = { objects: [{ id: OBSTRUCTION, kind: "obstruction", physics_state: "settled", position_m,
      yaw_rad, length_m: 2, width_m: 1.2, height_m: 1 }] };
    const clearTick = condition.endsWith("-blocked") ? 100 : CLEAR_OBSTRUCTION_AT;
    actions[clearTick - 1].physics = { cleared_objects: [OBSTRUCTION] };
  }
}

function junctionCase(scenario, actions, condition) {
  Object.assign(scenario.map, {
    lanes: [
      lane("west", [[-90, 0, 0], [-4, 0, 0]], ["east"]), lane("east", [[4, 0, 0], [90, 0, 0]]),
      lane("south", [[0, -90, 0], [0, -4, 0]], ["north"]), lane("north", [[0, 4, 0], [0, 90, 0]]),
    ],
    movements: [
      { id: "west-east", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-4, 0, 0], [4, 0, 0]],
        conflict_movement_ids: ["south-north"] },
      { id: "south-north", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -4, 0], [0, 4, 0]],
        conflict_movement_ids: ["west-east"] },
    ],
    stop_lines: [
      { id: "west-stop", lane_id: "west", line_m: [[-4, -1.5, 0], [-4, 1.5, 0]] },
      { id: "south-stop", lane_id: "south", line_m: [[-1.5, -4, 0], [1.5, -4, 0]] },
    ],
    signal_groups: [
      { id: "west-light", movement_ids: ["west-east"], stop_line_ids: ["west-stop"] },
      { id: "south-light", movement_ids: ["south-north"], stop_line_ids: ["south-stop"] },
    ],
  });
  scenario.signalIntervals = [["west-light", "red"], ["south-light", "green"]].map(([signal_group_id, state]) =>
    ({ signal_group_id, state, tick: 0, until_tick: DURATION_TICKS + 1, source: "synthetic controller" }));
  actions[0].arrivals = [arrival("crossing", "south", "north", 84), arrival(MEDIC, "west", "east", 67)];
  actions[7].emergency_signals = [signal(condition === "red-junction")];
}

function signalPriorityCase(scenario, actions, condition) {
  junctionCase(scenario, actions, "red-junction");
  const signalGroups = ["west-light", "south-light", "walk-light"];
  scenario.map.signal_groups.push({ id: "walk-light", movement_ids: [], stop_line_ids: [] });
  scenario.map.crosswalks = [{ id: "walk", path_m: [[2, -4, 0], [2, 4, 0]], signal_group_id: "walk-light",
    conflict_movement_ids: ["west-east"] }];
  scenario.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1 }];
  actions[0].arrivals.push(arrival("waiting", "south", "north", 45));
  scenario.signalIntervals = [
    ["west-light", "red", 0, 100], ["west-light", "green", 100, 160], ["west-light", "red", 160, DURATION_TICKS + 1],
    ["south-light", "green", 0, 100], ["south-light", "red", 100, 160], ["south-light", "green", 160, DURATION_TICKS + 1],
    ["walk-light", "green", 0, 100], ["walk-light", "red", 100, DURATION_TICKS + 1],
  ].map(([signal_group_id, state, tick, until_tick]) => ({ signal_group_id, state, tick, until_tick, source: "synthetic controller" }));
  if (condition === "signal-priority") {
    scenario.emergency_response.signal_priority = [{ id: "intersection", signal_group_ids: signalGroups,
      yellow_ticks: 4, all_red_ticks: 3, recovery_all_red_ticks: 5 }];
  }
}

function allWayStopCase(scenario, actions, condition) {
  scenario.map = createAllWayStopDemoScenario().map;
  scenario.map.crosswalks = [{ id: "crosswalk", path_m: [[-6, -3.5, 0], [0, 0.5, 0]],
    conflict_movement_ids: ["north:through", "west:through"] }];
  scenario.pedestrians = [{ id: "walker", crosswalk_id: "crosswalk", tick: 10, speed_mps: 1 }];
  for (const [tick, approach, id] of [[1, "south", "committed"], [15, "north", "waiting"], [22, "west", MEDIC]]) {
    actions[tick - 1].arrivals = [{ ...arrival(id, `${approach}:in`, `${approach}:out`, 44), entry_speed_mps: 0, desired_mps: 8 }];
  }
  actions[21].emergency_signals = [signal(true)];
  if (condition === "all-way-priority") scenario.emergency_response.unsignalized_all_way_stop_priority = true;
}

export function createEmergencyDemoReplay(condition = "wide") {
  requireValid(conditions.includes(condition), `Unknown emergency condition: ${condition}`);
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: `synthetic-taiwan-emergency-${condition}`, site_id: "synthetic-taiwan-emergency",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: condition },
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [], emergency_response: { default_reaction_ticks: 2, signal_preemption: false },
  };
  const actions = Array.from({ length: DURATION_TICKS }, (_, index) => ({ target_tick: index + 1 }));
  if (condition.startsWith("red-")) junctionCase(scenario, actions, condition);
  else if (condition.startsWith("signal-priority")) signalPriorityCase(scenario, actions, condition);
  else if (condition.startsWith("all-way")) allWayStopCase(scenario, actions, condition);
  else if (condition.startsWith("curve-line-")) curvedLaneLineCase(scenario, actions, condition);
  else passageCase(scenario, actions, condition);
  return { scenario, actions };
}

export function measureEmergencyCondition(condition) {
  const { scenario, actions } = createEmergencyDemoReplay(condition);
  const world = new CorridorWorld();
  const allWay = condition.startsWith("all-way");
  const curvedLaneLine = condition.startsWith("curve-line-");
  let bendStart, bendEnd;
  if (curvedLaneLine) {
    const points = scenario.map.lanes[0].centerline_m;
    const lengths = points.slice(1, -1).map((point, index) => Math.hypot(...point.map((value, axis) => value - points[index][axis])));
    bendStart = lengths[0];
    bendEnd = lengths.reduce((sum, length) => sum + length, 0);
  }
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, includeCrosswalks: allWay,
    sweptActor: actor => allWay || curvedLaneLine || actor.id === MEDIC });
  const fingerprint = createHash("sha256");
  const requests = actions.flatMap(action => action.arrivals ?? []);
  const demand = scenario.pedestrians ? { vehicles: requests, pedestrians: scenario.pedestrians } : requests;
  const peak_lateral_offset_m = Object.fromEntries(requests.map(row => [row.id, 0]));
  const warning_events = [], signal_passes = [], signal_violations = [], junction_events = [];
  const signal_priority_phases = [];
  const stop_passes = [];
  const passage_actions = {};
  let passed_leader_at_tick = null;
  let obstruction_cleared_tick = null;
  let obstructionPresent = false;
  let passingStation = null, waitedForAdjacentObstacle = 0;
  let lastPassAuthorizedTick = null;
  let final;
  fingerprint.update(JSON.stringify(world.reset(scenario)));
  for (const action of actions) {
    final = world.step(action);
    fingerprint.update(JSON.stringify(final));
    const { observation, events, applied_actions } = final;
    const objects = observation.physics_objects ?? [];
    const hasObstruction = objects.some(row => row.id === OBSTRUCTION);
    if (obstructionPresent && !hasObstruction) obstruction_cleared_tick = observation.tick;
    obstructionPresent = hasObstruction;
    audit.step([...observation.agents, ...objects.map(row => ({ ...row, lane_id: `object:${row.id}` }))]);
    const lead = observation.agents.find(row => row.id === "lead");
    const medic = observation.agents.find(row => row.id === MEDIC);
    if (passed_leader_at_tick === null && lead && medic && lead.lane_id === medic.lane_id &&
        medic.s_m - medic.length_m / 2 > lead.s_m + lead.length_m / 2) {
      passed_leader_at_tick = observation.tick;
      passingStation = medic.s_m;
    }
    if (curvedLaneLine && hasObstruction && medic?.wait_reason === "emergency_passage_clearance") waitedForAdjacentObstacle++;
    if (curvedLaneLine && applied_actions[MEDIC]?.emergency_passage?.action === "pass_lane_line") {
      lastPassAuthorizedTick = observation.tick;
    }
    for (const actor of observation.agents) {
      if (!Object.hasOwn(peak_lateral_offset_m, actor.id)) continue;
      const offset = actor.lateral_offset_m ?? 0;
      if (Math.abs(offset) > Math.abs(peak_lateral_offset_m[actor.id])) peak_lateral_offset_m[actor.id] = offset;
    }
    for (const { emergency_passage } of Object.values(applied_actions)) {
      if (!emergency_passage) continue;
      const { action: kind } = emergency_passage;
      passage_actions[kind] = (passage_actions[kind] ?? 0) + 1;
    }
    for (const event of events) {
      if (event.type.startsWith("emergency_warning_") || event.type === "emergency_driver_ready") warning_events.push(event);
      if (event.type.startsWith("emergency_junction_")) junction_events.push(event);
      if (event.type === "emergency_signal_priority_phase") signal_priority_phases.push(event);
      if (event.type === "signal_pass") signal_passes.push(event);
      if (event.type === "stop_sign_pass") stop_passes.push(event);
      if (event.type === "vehicle_signal_violation" || event.type === "pedestrian_signal_violation") signal_violations.push(event);
    }
  }
  return {
    demand_sha256: createHash("sha256").update(JSON.stringify(demand)).digest("hex"),
    passed_leader_at_tick, obstruction_cleared_tick, peak_lateral_offset_m, passage_actions,
    warning_events, junction_events, signal_passes, signal_violations,
    ...(condition.startsWith("signal-priority") && { signal_priority_phases }),
    ...(allWay && { stop_passes }),
    ...(curvedLaneLine && { curved_lane_line: {
      passed_in_bend: passingStation !== null && passingStation >= bendStart && passingStation <= bendEnd,
      passing_station_m: passingStation,
      waited_for_adjacent_obstacle_ticks: waitedForAdjacentObstacle,
      last_pass_authorized_tick: lastPassAuthorizedTick,
      final_actors_centered: final.observation.agents.every(row => !row.lateral_offset_m),
    } }),
    final_tick: final.observation.tick, footprint_audit: audit.result(), trace_sha256: fingerprint.digest("hex"),
  };
}

export function runEmergencyDemo() {
  return { experiment: "synthetic-taiwan-emergency", step_ns: STEP_NS,
    cases: Object.fromEntries(conditions.map(condition => [condition, measureEmergencyCondition(condition)])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string" }, export: { type: "string" }, help: { type: "boolean" } } });
    if (values.help) {
      console.log("Usage: node research/corridor-emergency-demo.mjs [--condition <condition>] [--export <new-directory>]");
      console.log(`Conditions: ${conditions.join(", ")}`);
    } else if (values.export !== undefined) {
      const { scenario, actions } = createEmergencyDemoReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(dirname(manifest), "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    } else {
      console.log(JSON.stringify(report = values.condition === undefined ? runEmergencyDemo() : measureEmergencyCondition(values.condition), null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measureEmergencyCondition(values.condition ?? "wide")),
      // passage_actions[kind] + 1 for each applied emergency-passage action (one per agent and tick).
      units: { passage_actions: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
