import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { createRampQueueObserver } from "./ramp-queue-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["clear", "opening-gap", "queued", "late", "ramp-open", "ramp-spillback", "ramp-bypass", "ramp-bypass-blocked"];

export function createFreewayExitScene(variant = "clear") {
  requireValid(variants.includes(variant), `Expected one of: ${variants.join(", ")}`);
  const lane = (id, x0, x1, y, successors = []) => ({ id, centerline_m: [[x0, y, 0], [x1, y, 0]], width_m: 3.5,
    allowed_types: ["car"], road_class: id === "ramp" ? "ramp" : "freeway", successors });
  const lanes = [lane("inner", 0, 600, 7, ["next"]), lane("middle", 0, 600, 3.5, ["next"]),
    lane("outer", 0, 600, 0, ["next", "deceleration"]), lane("next", 660, 810, 3.5),
    lane("deceleration", 625, 760, -3.5, ["ramp"]),
    { ...lane("ramp", 760, 890, -3.5), centerline_m: [[760, -3.5, 0], [825, -10, 0], [890, -28, 0]], speed_limit_mps: 50 / 3.6 }];
  const byId = new Map(lanes.map(row => [row.id, row]));
  const movements = lanes.flatMap(row => row.successors.flatMap(outgoing => {
    const start = row.centerline_m.at(-1), end = byId.get(outgoing).centerline_m[0];
    return start.every((value, axis) => value === end[axis]) ? [] : [{ id: `${row.id}-${outgoing}`,
      incoming_lane_id: row.id, outgoing_lane_id: outgoing, path_m: [start, end] }];
  }));
  const lane_change_zones = [["out-1", "inner", "middle", [30, 220]], ["out-2", "middle", "outer", [270, 460]]]
    .map(([id, source_lane_id, target_lane_id, stations]) => ({ id, source_lane_id, target_lane_id,
      source_s_m: stations, target_s_m: [...stations], allowed_types: ["car"], source: "synthetic dashed marking" }));
  const roadside_stops = variant === "queued" ? [300, 365, 430].map((s_m, index) => ({ id: `queue-${index}`, lane_id: "outer", s_m,
    lateral_offset_m: 0, kind: "obstruction", type: "car" })) : [];
  const arrivals = [{ id: "ego", tick: 1, type: "car", start_lane_id: "inner", end_lane_id: "ramp", missed_exit_end_lane_id: "next",
    entry_front_s_m: variant === "late" ? 495 : CAR_LENGTH_M, entry_speed_mps: 25, desired_mps: 25 }];
  if (variant === "opening-gap") arrivals.push({ id: "outer-traffic", tick: 1, type: "car", start_lane_id: "outer", end_lane_id: "next",
    entry_front_s_m: 85, entry_speed_mps: 27, desired_mps: 27 });
  const scenario = { manifest: { schema_version: "0.1", scenario_id: `freeway-exit-${variant}`, site_id: "synthetic-freeway-exit",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1" },
    source: { dataset: "synthetic", recording_id: variant } },
  map: { topology_version: "connected-3d-v1", lanes, movements, lane_change_zones, roadside_stops, stop_lines: [], signal_groups: [] },
  arrivals };
  if (variant.startsWith("ramp-")) {
    addRampTerminal(scenario, variant !== "ramp-open");
    if (variant.startsWith("ramp-bypass")) {
      const { map } = scenario;
      map.destination_groups = [{ id: "through", lane_ids: ["next", "outer-through"] }];
      map.lane_change_zones.push({ id: "avoid-queue", source_lane_id: "outer", target_lane_id: "middle",
        source_s_m: [462, 575], target_s_m: [462, 575], allowed_types: ["car"], trigger: "stopped-queue",
        source: "synthetic dashed marking" });
      arrivals.find(row => row.id === "outer-through").destination_group_id = "through";
      arrivals.find(row => row.id === "middle-through").tick = variant === "ramp-bypass" ? 1670 : 1690;
      arrivals.sort((a, b) => a.tick - b.tick);
    }
  }
  return scenario;
}

function addRampTerminal(scenario, holdRed) {
  const { manifest, map, arrivals } = scenario;
  manifest.duration_ticks = 4200;
  manifest.closed_loop.following = "leader-braking-v1";
  const ramp = map.lanes.find(row => row.id === "ramp");
  const outer = map.lanes.find(row => row.id === "outer");
  const [, stop, end] = ramp.centerline_m;
  ramp.centerline_m = ramp.centerline_m.slice(0, 2);
  ramp.successors = ["local-outlet"];
  const connectorEnd = [831.5, -11.8, 0];
  map.lanes.push({ id: "local-outlet", centerline_m: [connectorEnd, end], width_m: ramp.width_m,
    speed_limit_mps: ramp.speed_limit_mps, road_class: "town", successors: [], allowed_types: ["car"] },
  { id: "outer-through", centerline_m: [[600, 0, 0], [810, 0, 0]], width_m: outer.width_m,
    road_class: "freeway", successors: [], allowed_types: ["car"] });
  outer.successors = ["outer-through", "deceleration"];
  map.movements = map.movements.filter(row => row.id !== "outer-next");
  map.movements.push({ id: "ramp-terminal", incoming_lane_id: "ramp", outgoing_lane_id: "local-outlet",
    path_m: [stop, connectorEnd] });
  // The two paths still share pavement just downstream of the modeled lane split.
  map.path_conflicts = [{ id: "outer-exit-diverge", paths: [
    [{ lane_id: "outer-through", start_s_m: 0, end_s_m: 22 }],
    [{ movement_id: "outer-deceleration", start_s_m: 0, end_s_m: 22 }],
  ] }];
  const halfWidth = ramp.width_m / 2;
  const first = ramp.centerline_m[0];
  const dx = stop[0] - first[0], dy = stop[1] - first[1];
  const length = Math.hypot(dx, dy);
  const nx = -dy / length * halfWidth, ny = dx / length * halfWidth;
  map.stop_lines.push({ id: "terminal-line", lane_id: "ramp",
    line_m: [[stop[0] - nx, stop[1] - ny, stop[2]], [stop[0] + nx, stop[1] + ny, stop[2]]] });
  map.signal_groups.push({ id: "terminal", stop_line_ids: ["terminal-line"], movement_ids: ["ramp-terminal"] });
  const releaseTick = 1850;
  const greenTick = holdRed ? releaseTick : 0;
  scenario.signalIntervals = [{ signal_group_id: "terminal", state: "green", tick: greenTick,
    until_tick: manifest.duration_ticks + 1, source: "synthetic" }];
  if (holdRed) scenario.signalIntervals.unshift({ signal_group_id: "terminal", state: "red", tick: 0,
    until_tick: greenTick, source: "synthetic" });
  Object.assign(arrivals[0], { end_lane_id: "local-outlet", tick: 15 });
  // Both signal cases use the same warm-up demand, including matched through vehicles.
  for (let index = 0; index < 40; index++) {
    arrivals.push({ id: `ramp-demand-${index + 1}`, tick: 1 + index * 40, type: "car", start_lane_id: "outer",
      end_lane_id: "local-outlet", entry_front_s_m: 490, entry_speed_mps: 22, desired_mps: 22 });
  }
  for (const [id, lane, destination] of [["outer-through", "outer", "outer-through"], ["middle-through", "middle", "next"]]) {
    arrivals.push({ id, tick: releaseTick - 150, type: "car", start_lane_id: lane, end_lane_id: destination, entry_front_s_m: 470,
      entry_speed_mps: 22, desired_mps: 22 });
  }
  arrivals.sort((a, b) => a.tick - b.tick);
}

function measure(variant) {
  const scenario = createFreewayExitScene(variant);
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const changes = [], blocked = [];
  let missed = null, exit = null, minMainlineSpeed = Infinity, frame;
  let deceleration = null, rampEntrySpeed = null, maxRampSpeed = null;
  const rampQueue = scenario.signalIntervals && {
    green_tick: scenario.signalIntervals.find(row => row.state === "green").tick,
    first_stopped_tick: {}, peak_stopped_on_outer_lane: 0, furthest_upstream_outer_center_m: null,
    trips: Object.fromEntries(["ego", "outer-through", "middle-through"].map(id =>
      [id, { stopped_ticks: 0, completed_tick: null, actual_end_lane_id: null }])),
    completed_trips: 0, requested_trips: scenario.arrivals.length,
  };
  const connectedQueue = rampQueue && createRampQueueObserver(scenario.map, {
    lane_ids: ["outer", "deceleration", "ramp"], max_gap_m: 10, max_speed_mps: 2, step_ns: scenario.manifest.step_ns, bridge_gap_ticks: 30,
  });
  connectedQueue?.step(initial);
  do {
    frame = world.step();
    connectedQueue?.step(frame.observation);
    if (rampQueue) measureRampQueue(frame, rampQueue);
    const ego = frame.observation.agents.find(row => row.id === "ego");
    if (ego) {
      const speed = Math.hypot(...ego.velocity_mps);
      if (["inner", "middle", "outer"].includes(ego.lane_id)) minMainlineSpeed = Math.min(minMainlineSpeed, speed);
      if (ego.lane_id === "deceleration") {
        deceleration ??= { entered_tick: frame.observation.tick, entry_speed_mps: speed };
        if (speed < deceleration.entry_speed_mps - 1e-7) deceleration.braking_tick ??= frame.observation.tick;
      }
      if (ego.lane_id === "ramp") {
        rampEntrySpeed ??= speed;
        maxRampSpeed = Math.max(maxRampSpeed ?? 0, speed);
      }
    }
    for (const event of frame.events) {
      if (event.agent_id !== "ego") continue;
      if (event.type === "lane_change_end") changes.push({ from: event.source_lane_id, to: event.target_lane_id, tick: event.tick });
      if (event.type === "lane_change_blocked") blocked.push(event);
      if (event.type === "missed_exit") missed = event;
      if (event.type === "lane_enter" && ["next", "ramp"].includes(event.lane_id)) exit = { lane_id: event.lane_id, tick: event.tick };
    }
  } while (!frame.done);
  return { variant, changes, blocked, missed, exit, minimum_mainline_speed_mps: minMainlineSpeed,
    deceleration, ramp_entry_speed_mps: rampEntrySpeed, maximum_ramp_speed_mps: maxRampSpeed,
    ...(rampQueue && { ramp_queue: { ...rampQueue, connected_queue: connectedQueue.result() } }) };
}

function measureRampQueue(frame, result) {
  let stoppedOnOuter = 0;
  for (const agent of frame.observation.agents) {
    if (Math.hypot(...agent.velocity_mps) >= 0.1) continue;
    const trip = result.trips[agent.id];
    if (trip) trip.stopped_ticks++;
    if (!agent.id.startsWith("ramp-demand-") || !agent.lane_id) continue;
    result.first_stopped_tick[agent.lane_id] ??= frame.observation.tick;
    if (agent.lane_id !== "outer") continue;
    stoppedOnOuter++;
    const station = agent.position_m[0];
    result.furthest_upstream_outer_center_m = Math.min(station, result.furthest_upstream_outer_center_m ?? station);
  }
  result.peak_stopped_on_outer_lane = Math.max(result.peak_stopped_on_outer_lane, stoppedOnOuter);
  for (const event of frame.events) {
    if (event.agent_id === "outer-through" && event.trigger === "stopped-queue") {
      const trip = result.trips[event.agent_id];
      if (event.type === "lane_change_blocked") trip.first_bypass_block ??= event;
      if (event.type === "lane_change_start") trip.bypass_start_tick = event.tick;
      if (event.type === "lane_change_end") trip.bypass_end_tick = event.tick;
    }
    if (event.type !== "despawn" || event.reason !== "route_completed") continue;
    result.completed_trips++;
    const trip = result.trips[event.agent_id];
    if (trip) Object.assign(trip, { completed_tick: event.tick, actual_end_lane_id: event.end_lane_id });
  }
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "clear" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = variants.map(measure), null, 2));
    else console.log(await writeCorridorPackage(createFreewayExitScene(values.variant), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.variant)),
      // The peak of stoppedOnOuter, a per-frame tally of stopped ramp-demand vehicles on the outer lane.
      units: { peak_stopped_on_outer_lane: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
