import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { compileBridgeSettlement } from "./corridor-bridge-settlement.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["baseline", "staged"];
const onsetTick = 56, reopenTick = 126, finishTick = 190;
const panel = { id: "deck-panel", lane_id: "span", from_s_m: 25, to_s_m: 35,
  posted_speed_mps: 8, vertical_accel_limit_mps2: 0.5, closure_offset_m: 0.3 };
const approach = { id: "bridge-entry-control", kind: "bridge_failure", effect: "closed", lane_ids: ["bridge-entry"] };

function settlementScene(variant) {
  const scenario = createRoadIncidentScene(false);
  scenario.manifest.scenario_id = `bridge-settlement-${variant}`;
  const lane = (id, centerline_m, successors = [], road_class) => ({
    id, centerline_m, successors, width_m: 3.5, allowed_types: ["car"], ...(road_class && { road_class }),
  });
  scenario.map.lanes = [
    lane("ramp", [[0, 0, 8], [35, 0, 8]], ["bridge-entry", "tunnel-entry"]),
    lane("bridge-entry", [[35, 0, 8], [45, 0, 8]], ["span"]),
    lane("span", [[45, 0, 8], [125, 0, 8]], ["exit"], "bridge"),
    lane("tunnel-entry", [[35, 0, 8], [52, 16, 8]], ["tunnel"]),
    lane("tunnel", [[52, 16, 8], [100, 16, 8], [125, 0, 8]], ["exit"], "tunnel"),
    lane("exit", [[125, 0, 8], [180, 0, 8]]),
    lane("ground", [[0, 0, 0], [180, 0, 0]]),
    lane("adjacent", [[0, -4.5, 8], [180, -4.5, 8]], [], "bridge"),
  ];
  scenario.map.merge_zones = [{ target_lane_id: "exit", approach_lane_ids: ["span", "tunnel"], hold_distance_m: 15 }];
  return scenario;
}

export function createBridgeSettlementReplay(variant = "staged") {
  requireValid(variants.includes(variant), `Unknown bridge settlement variant: ${variant}`);
  const scenario = settlementScene(variant);
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  function arrive(tick, id, start_lane_id, end_lane_id, entry_front_s_m, entry_speed_mps = 8) {
    (actions[tick - 1].arrivals ??= []).push({ id, type: "car", start_lane_id, end_lane_id, entry_front_s_m,
      entry_speed_mps, desired_mps: panel.posted_speed_mps });
  }
  arrive(1, "mild-probe", "span", "exit", 15);
  arrive(1, "downstream", "span", "exit", 58);
  arrive(1, "lower", "ground", "ground", CAR_LENGTH_M);
  arrive(1, "adjacent", "adjacent", "adjacent", CAR_LENGTH_M);
  arrive(40, "detour", "ramp", "exit", CAR_LENGTH_M);
  arrive(50, "exposed", "span", "exit", 29, 0);
  arrive(53, "committed", "span", "exit", 10);
  arrive(148, "repaired", "ramp", "exit", CAR_LENGTH_M);

  const keyframes = [];
  if (variant === "staged") {
    for (const [tick, offset] of [[3, -0.005], [6, -0.15], [onsetTick, -0.42], [reopenTick, -0.08]]) {
      const { road_incident, peak_offset_m, peak_curvature_per_m } = compileBridgeSettlement(panel, offset);
      keyframes.push({ tick, peak_offset_m, peak_curvature_per_m, effect: road_incident.effect });
      actions[tick - 1].physics = { road_incidents: [road_incident, ...(road_incident.effect === "closed" ? [approach] : [])],
        ...(tick === reopenTick && { cleared_road_incidents: [approach.id] }) };
    }
    keyframes.push({ tick: finishTick, peak_offset_m: 0, peak_curvature_per_m: 0, effect: "cleared" });
    actions[finishTick - 1].physics = { cleared_road_incidents: [panel.id] };
  }
  return { scenario, actions, settlement_profile: { step_ns: scenario.manifest.step_ns, panel, keyframes } };
}

function run(variant) {
  const { scenario, actions, settlement_profile } = createBridgeSettlementReplay(variant);
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: () => true });
  const tunnel_entries = {}, exposed = new Set();
  const summary = { exits: {}, panel_timeline: [], approach_timeline: [], first_exposed_hold_tick: null, first_exposed_move_tick: null,
    first_approach_hold_tick: null, mild_peak_mps: 0, repair_peak_mps: 0 };
  let requested = 0, phase;
  for (const action of actions) {
    const { observation, events, boundary, applied_actions } = world.step(action);
    const { agents, tick, pending } = observation;
    audit.step(agents);
    requested += boundary.requested.length;
    for (const { id, tick: exit } of boundary.exited) summary.exits[id] = exit;
    requireValid(requested === agents.length + Object.values(pending).reduce((sum, count) => sum + count, 0) + Object.keys(summary.exits).length,
      `Bridge settlement changed demand at tick ${tick}`);
    for (const event of events) {
      if (event.type === "lane_enter" && event.lane_id === "tunnel") tunnel_entries[event.agent_id] = tick;
      if (event.type === "road_incident_exposure" && event.incident_ids.includes(panel.id)) exposed.add(event.agent_id);
      if (event.type === "road_incident_applied" && event.incident_id === panel.id) {
        phase = event.effect;
        summary.panel_timeline.push({ tick, effect: event.effect, speed_limit_mps: event.speed_limit_mps });
      }
      if (event.type === "road_incident_applied" && event.incident_id === approach.id) summary.approach_timeline.push([tick, event.effect]);
      if (event.type === "road_incident_cleared") {
        if (event.incident_id === approach.id) summary.approach_timeline.push([tick, "cleared"]);
        if (event.incident_id === panel.id) {
          phase = undefined;
          summary.panel_timeline.push({ tick, effect: "cleared" });
        }
      }
    }
    if (applied_actions.exposed?.reason === "road_failure_hold") summary.first_exposed_hold_tick ??= tick;
    if (summary.first_exposed_hold_tick !== null && applied_actions.exposed?.speed_mps > 0) summary.first_exposed_move_tick ??= tick;
    if (phase === "closed" && agents.some(actor => actor.id === "committed" && actor.lane_id === panel.lane_id &&
      actor.s_m + actor.length_m / 2 <= panel.from_s_m && Math.hypot(...actor.velocity_mps) === 0)) summary.first_approach_hold_tick ??= tick;
    if (phase === "restricted") {
      const key = tick < onsetTick ? "mild_peak_mps" : "repair_peak_mps";
      for (const actor of agents) {
        if (actor.lane_id !== panel.lane_id || actor.s_m + actor.length_m / 2 <= panel.from_s_m ||
          actor.s_m - actor.length_m / 2 >= panel.to_s_m) continue;
        summary[key] = Math.max(summary[key], Math.hypot(...actor.velocity_mps));
      }
    }
  }
  requireValid(requested === Object.keys(summary.exits).length, "Bridge settlement left unfinished demand");
  const demand_sha256 = createHash("sha256").update(JSON.stringify(actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals]))).digest("hex");
  return { ...summary, demand_sha256, detours: Object.keys(tunnel_entries), tunnel_entries, exposed_ids: [...exposed],
    settlement_profile, audit: audit.result() };
}

export function compareBridgeSettlement() {
  return { onset_tick: onsetTick, reopen_tick: reopenTick, finish_tick: finishTick,
    baseline: run("baseline"), staged: run("staged") };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.variant === undefined, "--variant requires --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareBridgeSettlement(), null, 2));
    else {
      const { scenario, actions, settlement_profile } = createBridgeSettlementReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      const profile_file = join(values.export, "settlement-profile.json");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      await writeFile(profile_file, `${JSON.stringify(report = settlement_profile, null, 2)}\n`, { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, settlement_profile: profile_file }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareBridgeSettlement(), values.variant ?? "staged")),
      // tunnel_entries[agent_id] = tick on each tunnel lane_enter.
      units: { tunnel_entries: "tick" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
