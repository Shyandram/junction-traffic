import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint } from "./planar-footprints.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const STEP_NS = 100_000_000;
const SHOULDER_Y = -3.2;
const SHOULDER_WIDTH_M = 2.8;
const STOP_SECONDS = 3;
const GAP_SECONDS = 4;
const recoveringId = "recovering";
const priorityId = "mainline-car";
const variants = ["open", "busy"];
const repairVariants = ["repaired-open", "repaired-busy", "repaired-closed"];
const physicalVariants = ["physical-open", "physical-busy"];

function lane(id, start, end, y, successors, width_m = 3.6) {
  return { id, centerline_m: [[start, y, 0], [end, y, 0]], successors, width_m, allowed_types: ["car"] };
}

function movement(id, incoming_lane_id, outgoing_lane_id, points) {
  return { id, incoming_lane_id, outgoing_lane_id, path_m: points.map(([x, y]) => [x, y, 0]) };
}

function arrival(id, tick, route_lane_ids, desired_mps, entry_speed_mps) {
  return { id, tick, type: "car", start_lane_id: route_lane_ids[0], end_lane_id: route_lane_ids.at(-1),
    route_lane_ids, desired_mps, entry_speed_mps, entry_front_s_m: CAR_LENGTH_M };
}

export function createShoulderReentryScenario(variant, { scriptedReturn = true, priorityTick } = {}) {
  const withRepair = repairVariants.includes(variant);
  const physicalReturn = physicalVariants.includes(variant);
  if (!withRepair && !physicalReturn && !variants.includes(variant)) throw new Error(`Unknown shoulder reentry case: ${variant}`);
  const shoulder = { ...lane("shoulder", 110, 165, SHOULDER_Y, ["acceleration"], SHOULDER_WIDTH_M),
    road_class: "shoulder", speed_limit_mps: 9 };
  const acceleration = { ...lane("acceleration", 167, 260, SHOULDER_Y, ["outlet"], SHOULDER_WIDTH_M), road_class: "shoulder" };
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [lane("approach", 0, 70, 0, ["mainline", "shoulder"]), lane("mainline", 110, 260, 0, ["outlet"]),
      shoulder, acceleration, lane("outlet", 320, 440, 0, [])],
    movements: [
      movement("mainline-through", "approach", "mainline", [[70, 0], [110, 0]]),
      movement("pull-off", "approach", "shoulder", [[70, 0], [80, -0.4], [100, -2.8], [110, SHOULDER_Y]]),
      movement("resume", "shoulder", "acceleration", [[165, SHOULDER_Y], [167, SHOULDER_Y]]),
      movement("mainline-merge", "mainline", "outlet", [[260, 0], [320, 0]]),
      movement("shoulder-merge", "acceleration", "outlet", [[260, SHOULDER_Y], [275, SHOULDER_Y], [310, -0.3], [320, 0]]),
    ],
    signal_groups: [],
    stop_lines: [{ id: "recovery-line", lane_id: shoulder.id,
      line_m: [[165, SHOULDER_Y - SHOULDER_WIDTH_M / 2, 0], [165, SHOULDER_Y + SHOULDER_WIDTH_M / 2, 0]] }],
    stop_controls: [{ id: "recovery-stop", stop_line_id: "recovery-line", movement_id: "resume", min_stop_s: STOP_SECONDS }],
    yield_rules: [{ id: "shoulder-yields", movement_id: "shoulder-merge", priority_movement_ids: ["mainline-merge"],
      min_gap_s: GAP_SECONDS, priority_lookahead_m: 120, shoulder_reentry: true }], // ruling 1b-AN: the explicit shoulder re-entry flag enables the predicted yield
  };
  const mainRoute = ["approach", "mainline", "outlet"];
  const originalRoute = withRepair || physicalReturn ? mainRoute : ["approach", "shoulder", "acceleration", "outlet"];
  const arrivals = [arrival(recoveringId, 1, originalRoute, 18, 18)];
  if (variant === "busy" || variant === "repaired-busy") arrivals.push(arrival(priorityId, priorityTick ?? (withRepair ? 265 : 184), mainRoute, 24, 24));
  if (variant === "physical-busy") arrivals.push(arrival(priorityId, 265, mainRoute, 24, 24));
  const scenario = { manifest: { schema_version: "0.1", scenario_id: `shoulder-reentry-${variant}`, site_id: "synthetic-freeway",
    coordinate_frame: { axes: "ENU" }, step_ns: STEP_NS, duration_ticks: 650,
    closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } }, map, arrivals: [] };
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (const { tick, ...request } of arrivals) actions[tick - 1].arrivals = [request];
  if (withRepair) {
    map.emergency_pullovers = [{ id: "right-shoulder", entry_lane_id: "approach", refuge_lane_id: "shoulder", stop_front_s_m: 40 }];
    actions[19].vehicle_failures = [{ agent_id: recoveringId, max_speed_mps: 8 }];
    actions[179].vehicle_repairs = [{ agent_id: recoveringId }];
    if (variant === "repaired-closed") scenario.closures = [{ lane_id: "acceleration", tick: 170, until_tick: 230 }];
  }
  if (physicalReturn && scriptedReturn) addPhysicalReturn(map, actions);
  return { scenario, actions };
}

function addPhysicalReturn(map, actions) {
  const takeoverTick = 20, settledTick = 161, returnTick = 180;
  const route = compileRoutes(map)(["approach", "shoulder"]);
  const station = 37.75;
  const stop = route.parts.at(-1).offset + station;
  const start = 2.25 + 18 * 0.1 * (takeoverTick - 2);
  const duration = (settledTick - takeoverTick + 1) * STEP_NS / 1e9;
  for (let tick = takeoverTick; tick <= settledTick; tick++) {
    const angle = ((tick - takeoverTick + 1) / (settledTick - takeoverTick + 1)) * Math.PI / 2;
    const position = start + (stop - start) * Math.sin(angle);
    const speed = (stop - start) * Math.PI / (2 * duration) * Math.cos(angle);
    const { position_m, yaw_rad, velocity_mps } = poseAt(route, position, speed);
    const pose = { agent_id: recoveringId, position_m, yaw_rad };
    actions[tick - 1].physics = tick === settledTick ? { disabled: [pose] } : { moving: [{ ...pose, velocity_mps }] };
  }
  actions[returnTick - 1].physics = { returned: [{ agent_id: recoveringId, lane_id: "shoulder", s_m: station }] };
}

function outsideShoulder(actor) {
  const { y, ux, uy, halfLength, halfWidth } = footprint(actor);
  return Math.abs(y - SHOULDER_Y) + halfLength * Math.abs(uy) + halfWidth * Math.abs(ux) > SHOULDER_WIDTH_M / 2;
}

function measure({ scenario, actions }) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, sweptActor: actor => actor.id === recoveringId });
  world.reset(scenario);
  const result = { enter_shoulder_tick: null, full_stop_tick: null, dwell_complete_tick: null, release_tick: null, merge_tick: null,
    priority_merge_tick: null, recovery_exit_tick: null, priority_exit_tick: null, acceleration_max_mps: 0,
    stationary_ticks: 0, outside_shoulder_during_stop_ticks: 0, yield_ticks: 0, priority_blocker_ids: [] };
  let requested = 0, completed = 0;
  for (const action of actions) {
    const frame = world.step(action);
    audit.step(frame.observation.agents);
    requested += frame.boundary.requested.length;
    completed += frame.boundary.exited.length;
    if (requested !== completed + frame.observation.agents.length + frame.observation.pending.car) {
      throw new Error(`Unbalanced reentry demand at step ${frame.observation.tick}`);
    }
    for (const event of frame.events) {
      if (event.agent_id === recoveringId) {
        if (event.type === "lane_enter" && event.lane_id === "shoulder") result.enter_shoulder_tick = event.tick;
        if (event.type === "stop_sign_full_stop") result.dwell_complete_tick = event.tick;
        if (event.type === "stop_sign_pass") result.release_tick = event.tick;
        if (event.type === "movement_enter" && event.movement_id === "shoulder-merge") result.merge_tick = event.tick;
        if (event.type === "yield_wait") result.priority_blocker_ids.push(event.priority_agent_id);
        if (event.type === "vehicle_failure_stop") result.failure_stop_tick = event.tick;
        if (event.type === "vehicle_repair") result.repair_tick = event.tick;
        if (event.type === "vehicle_reentry") result.reentry_tick = event.tick;
        if (event.type === "vehicle_physics_return") result.physics_return_tick = event.tick;
      } else if (event.agent_id === priorityId) {
        if (event.type === "movement_enter" && event.movement_id === "mainline-merge") result.priority_merge_tick = event.tick;
      }
    }
    for (const { id, tick } of frame.boundary.exited) {
      if (id === recoveringId) result.recovery_exit_tick = tick;
      if (id === priorityId) result.priority_exit_tick = tick;
    }
    const actor = frame.observation.agents.find(row => row.id === recoveringId);
    if (actor?.lane_id === "acceleration") result.acceleration_max_mps = Math.max(result.acceleration_max_mps, Math.hypot(...actor.velocity_mps));
    if (actor?.wait_reason === "yield") result.yield_ticks++;
    if (actor?.wait_reason === "stop_sign" && Math.hypot(...actor.velocity_mps) === 0) {
      result.full_stop_tick ??= frame.observation.tick;
      result.stationary_ticks++;
      if (actor.lane_id !== "shoulder" || outsideShoulder(actor)) result.outside_shoulder_during_stop_ticks++;
    }
  }
  const { swept_actors: footprints } = audit.result();
  return { ...result, footprints };
}

export function compareShoulderReentry() {
  return { step_ns: STEP_NS, minimum_stop_s: STOP_SECONDS, minimum_gap_s: GAP_SECONDS,
    cases: Object.fromEntries(variants.map(variant => [variant, measure(createShoulderReentryScenario(variant))])) };
}

/**
 * Ruling 1b-AN: the busy case with the mainline car admitted at each given tick (the default case is 184), to see the shoulder re-entry yield decided from when the mainline car
 * enters the conflict zone and when it clears it. `behaviourLegacy` pins the behaviour switch ("off" for the g27-1b twins).
 */
export function compareShoulderPriorityTimings(ticks, behaviourLegacy) {
  return { step_ns: STEP_NS, cases: Object.fromEntries(ticks.map(tick => {
    const input = createShoulderReentryScenario("busy", { priorityTick: tick });
    if (behaviourLegacy !== undefined) input.scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
    return [tick, measure(input)];
  })) };
}

export function compareShoulderRepairs() {
  return { step_ns: STEP_NS, cases: Object.fromEntries(repairVariants.map(variant => [variant, measure(createShoulderReentryScenario(variant))])) };
}

export function comparePhysicalShoulderReturns() {
  return { step_ns: STEP_NS, cases: Object.fromEntries(physicalVariants.map(variant => [variant, measure(createShoulderReentryScenario(variant))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string" }, export: { type: "string" }, "compare-repairs": { type: "boolean" },
      "compare-physics-returns": { type: "boolean" } } });
    const comparePhysical = values["compare-physics-returns"];
    const compareRepairs = values["compare-repairs"];
    if ((comparePhysical && compareRepairs) || ((comparePhysical || compareRepairs) && values.export !== undefined)) {
      throw new Error("Run each comparison separately from --export and other comparisons");
    }
    if (values.export === undefined) {
      if (values.variant !== undefined) throw new Error("Use --variant with --export");
      const compare = comparePhysical ? comparePhysicalShoulderReturns : compareRepairs ? compareShoulderRepairs : compareShoulderReentry;
      console.log(JSON.stringify(report = compare(), null, 2));
    } else {
      const { scenario, actions } = createShoulderReentryScenario(values.variant ?? "busy");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : (c => pick((c.startsWith("repaired-") ? compareShoulderRepairs : c.startsWith("physical-") ? comparePhysicalShoulderReturns : compareShoulderReentry)(), "cases", c))(values.variant ?? "busy")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
