import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { pickRow, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["open", "restricted", "detour", "held", "occupied"];
const localComparison = { baseline: "local-open", local: "local", whole: "local-whole" };
const localVariants = new Set(Object.values(localComparison));
const rockfallRange = { lane_id: "span", from_s_m: 18, to_s_m: 27 };
const rockfallClose = 4;
const rockfallClear = 104;

export function createRoadIncidentScene(detour = true) {
  const lane = (id, centerline_m, successors = []) =>
    ({ id, centerline_m, successors, width_m: 3.5, allowed_types: ["car", "motorcycle"] });
  const lanes = [
    lane("ramp", [[0, 0, 8], [40, 0, 8]], detour ? ["span", "bypass"] : ["span"]),
    lane("span", [[40, 0, 8], [80, 0, 8]], ["exit"]),
    lane("exit", [[80, 0, 8], [140, 0, 8]]),
    lane("ground", [[0, 0, 0], [140, 0, 0]]),
  ];
  if (detour) lanes.push(lane("bypass", [[40, 0, 8], [56, 22, 6], [80, 0, 8]], ["exit"]));
  return {
    manifest: { schema_version: "0.1", scenario_id: "road-incident", site_id: "synthetic-layered-road",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 450,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements: [], signal_groups: [], stop_lines: [] },
    arrivals: [],
  };
}

// `windows` (G27 1b Ruling 1b-V, default = the original scene): { durationTicks, heldReopenTick, heldClearTick } move the run length and the
// "held" variant's reopening (closed to restricted) and clearance ticks; the other variants keep their ticks.
function replay(variant, windows = {}) {
  if (localVariants.has(variant)) return localReplay(variant);
  if (!variants.includes(variant)) throw new Error(`Expected --variant one of ${variants.join(", ")}`);
  const { durationTicks = 450, heldReopenTick = 140, heldClearTick = 185 } = windows;
  const scenario = createRoadIncidentScene();
  scenario.manifest.duration_ticks = durationTicks;
  scenario.manifest.scenario_id = `road-incident-${variant}`;
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (let index = 0; index < 6; index++) {
    const type = index % 2 === 0 ? "car" : "motorcycle";
    actions[index * 20].arrivals = [[`upper-${index}`, "ramp", "exit"], [`lower-${index}`, "ground", "ground"]]
      .map(([id, start_lane_id, end_lane_id]) => ({ id, type, start_lane_id, end_lane_id,
        desired_mps: 8, entry_speed_mps: 8, entry_front_s_m: CAR_LENGTH_M }));
  }
  if (variant === "occupied") {
    const bridge = { id: "span-failure", kind: "bridge_failure", lane_ids: ["span"], effect: "closed",
      measurements: { remaining_width_m: 0 } };
    actions[66 - 1].physics = { road_incidents: [bridge] };
    actions[140 - 1].physics = { cleared_road_incidents: [bridge.id] };
  } else if (variant !== "open") {
    const event = { id: "slope-event", kind: "landslide", lane_ids: ["span"] };
    const restriction = { ...event, effect: "restricted", speed_limit_mps: 3,
      measurements: { debris_depth_m: 0.15, remaining_width_m: 3.1 } };
    actions[10 - 1].physics = { road_incidents: [{ ...event, effect: "reported",
      measurements: { slope_displacement_m: 0.04, remaining_width_m: 3.5 } }] };
    actions[20 - 1].physics = { road_incidents: [restriction] };
    if (variant !== "restricted") {
      actions[36 - 1].physics = { road_incidents: [{ ...event, effect: "closed",
        lane_ids: variant === "held" ? ["span", "bypass"] : ["span"],
        measurements: { remaining_width_m: 0 } }] };
      actions[(variant === "held" ? heldReopenTick : 140) - 1].physics = { road_incidents: [restriction] };
    }
    actions[(variant === "held" ? heldClearTick : 185) - 1].physics = { cleared_road_incidents: [event.id] };
  }
  return { scenario, actions };
}

function localReplay(variant) {
  const scenario = createRoadIncidentScene(false);
  scenario.manifest.scenario_id = `rockfall-${variant}`;
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  function arrival(tick, id, lane, end, front, type = "car") {
    (actions[tick - 1].arrivals ??= []).push({ id, type, start_lane_id: lane, end_lane_id: end,
      desired_mps: 8, entry_speed_mps: 8, entry_front_s_m: front });
  }
  arrival(1, "downstream", "span", "exit", 36);
  arrival(2, "exposed", "span", "exit", 22);
  arrival(3, "upstream", "span", "exit", 6);
  arrival(45, "follower", "ramp", "exit", 25, "motorcycle");
  arrival(1, "lower-0", "ground", "ground", CAR_LENGTH_M);
  arrival(45, "lower-1", "ground", "ground", 4.5, "motorcycle");
  if (variant !== "local-open") {
    const report = { id: "rockfall", kind: "rockfall", lane_ids: ["span"],
      ...(variant === "local" && { lane_ranges: [{ ...rockfallRange }] }) };
    actions[rockfallClose - 1].physics = { road_incidents: [report] };
    actions[rockfallClear - 1].physics = { cleared_road_incidents: [report.id] };
  }
  return { scenario, actions };
}

function measure(variant, { windows, behaviourLegacy } = {}) {
  const { scenario, actions } = replay(variant, windows);
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = new Map(), detours = new Set(), incidentEvents = [];
  let requested = 0, peakWaiting = 0, firstHold = null, firstHeldVehicleResumedTick = null;
  for (const action of actions) {
    const { observation, events, boundary, applied_actions } = world.step(action);
    requested += boundary.requested.length;
    for (const { id, tick } of boundary.exited) exits.set(id, tick);
    for (const event of events) {
      if (event.type === "route_changed" && event.next_lane_id === "bypass") detours.add(event.agent_id);
      if (event.type.startsWith("road_incident_")) incidentEvents.push(event);
    }
    if (firstHold === null) {
      const held = Object.entries(applied_actions).find(([, applied]) => applied.reason === "road_failure_hold");
      if (held) firstHold = { agent_id: held[0], tick: observation.tick };
    }
    if (firstHold !== null && firstHeldVehicleResumedTick === null && applied_actions[firstHold.agent_id]?.speed_mps > 0) {
      firstHeldVehicleResumedTick = observation.tick;
    }
    const queued = observation.agents.filter(row => row.id.startsWith("upper-") && row.wait_reason !== null).length;
    peakWaiting = Math.max(peakWaiting, queued + observation.pending.car + observation.pending.motorcycle);
    if (requested !== observation.pending.car + observation.pending.motorcycle + observation.agents.length + exits.size) {
      throw new Error(`Incident experiment failed demand conservation at tick ${observation.tick}`);
    }
  }
  if (exits.size !== requested) throw new Error(`Incident experiment did not clear all ${requested} trips`);
  return { exits, detours, incidentEvents, peakWaiting, firstHold, firstHeldVehicleResumedTick, step: scenario.manifest.step_ns / 1e9 };
}

export function compareRoadIncidents(options = {}) {
  const control = measure("open", options);
  return variants.map(variant => {
    const result = variant === "open" ? control : measure(variant, options);
    const differences = [...control.exits].map(([id, tick]) => [id, result.exits.get(id) - tick]);
    const delays = differences.filter(([id]) => id.startsWith("upper-")).map(([, delta]) => delta * result.step);
    if (differences.some(([id, difference]) => id.startsWith("lower-") && difference !== 0)) {
      throw new Error("A declared upper-road incident affected travel on the lower road");
    }
    return { variant, completed: result.exits.size, detoured: result.detours.size, peak_waiting: result.peakWaiting,
      upper_mean_delay_s: delays.reduce((sum, delay) => sum + delay, 0) / delays.length,
      upper_max_delay_s: Math.max(...delays), lower_delay_s: 0, first_hold: result.firstHold,
      first_held_vehicle_resumed_tick: result.firstHeldVehicleResumedTick, events: result.incidentEvents };
  });
}

export function compareLocalRoadIncidents() {
  const runs = Object.fromEntries(Object.entries(localComparison).map(([label, variant]) => {
    const { exits, incidentEvents } = measure(variant);
    const held = new Set(incidentEvents.filter(event => event.type === "road_incident_exposure").map(event => event.agent_id));
    return [label, { completed: exits.size, downstream_exit_tick: exits.get("downstream"),
      exposed_exit_tick: exits.get("exposed"), upstream_exit_tick: exits.get("upstream"), held_vehicle_ids: [...held],
      lower_exits: Object.fromEntries([...exits].filter(([id]) => id.startsWith("lower-"))) }];
  }));
  return { step_ns: createRoadIncidentScene(false).manifest.step_ns, close_tick: rockfallClose, clear_tick: rockfallClear,
    local_range: { ...rockfallRange }, ...runs };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, variant: { type: "string", default: "detour" },
      "compare-local": { type: "boolean" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = values["compare-local"] ? compareLocalRoadIncidents() : compareRoadIncidents(), null, 2));
    else {
      const { scenario, actions } = replay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pickRow(compareRoadIncidents(), "variant", values.variant)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
