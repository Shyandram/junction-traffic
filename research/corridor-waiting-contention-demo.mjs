import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const rows = [
  { id: "west", x: -3, stations: [7, 3] },
  { id: "shared", x: 0, stations: [15, 11] },
  { id: "east", x: 3, stations: [6.5] },
];
const closeTick = 190, firstExitGreen = 315, reopenTick = 850;
const duration = 1250;
const step_ns = 100_000_000;

export function createWaitingContentionScenario(enableTransfer = true) {
  const lane = (id, points, successors) => ({ id, centerline_m: points, successors, width_m: 1.4, allowed_types: ["motorcycle"] });
  const connector = (id, incoming_lane_id, outgoing_lane_id, path_m) => ({ id, incoming_lane_id, outgoing_lane_id, path_m, width_m: 1.4 });
  const lanes = [lane("feeder", [[0, -64, 0], [0, -52, 0]], rows.map(({ id }) => `approach-${id}`)),
    lane("sink", [[0, 88, 0], [0, 114, 0]], [])];
  const movements = [], stop_lines = [], channels = [];
  const signal_groups = ["first", "second"].map(id => ({ id, movement_ids: [], stop_line_ids: [] }));
  for (const { id, x, stations } of rows) {
    const approach = `approach-${id}`, holding = `holding-${id}`, outlet = `out-${id}`;
    const p = y => [x, y, 0];
    lanes.push(lane(approach, [p(-48), p(-15)], [holding]), lane(holding, [p(0), p(20)], [outlet]),
      lane(outlet, [p(30), p(74)], [`merge-${id}`]), lane(`merge-${id}`, [p(74), [0, 88, 0]], ["sink"]));
    movements.push(connector(`feeder-${id}`, "feeder", approach, [[0, -52, 0], p(-48)]),
      connector(`first-${id}`, approach, holding, [p(-15), p(0)]),
      connector(`second-${id}`, holding, outlet, [p(20), p(30)]));
    for (const [stage, source, y] of [[0, approach, -15], [1, holding, 20]]) {
      const group = signal_groups[stage], movement = `${group.id}-${id}`;
      stop_lines.push({ id: `line-${movement}`, lane_id: source, line_m: [[x - 0.7, y, 0], [x + 0.7, y, 0]] });
      group.movement_ids.push(movement);
      group.stop_line_ids.push(`line-${movement}`);
    }
    channels.push({ id, entry_movement_id: `first-${id}`, exit_movement_id: `second-${id}`,
      slot_centers_m: stations.map(p) });
  }
  const box = { id: "box", allowed_types: ["motorcycle"], polygon_m: [[-4.3, 0, 0], [4.3, 0, 0], [4.3, 20, 0], [-4.3, 20, 0]],
    entry_signal_group_id: "first", exit_signal_group_id: "second", channels,
    ...(enableTransfer && { in_box_transfer: ["west", "east"].map(from_channel_id => ({ from_channel_id, to_channel_id: "shared" })) }) };
  const arrivals = [[1, "resident", "shared"], [14, "west-head", "west"], [27, "east-head", "east"], [40, "west-rear", "west"]]
    .map(([tick, id, row]) => ({ tick, id, type: "motorcycle", start_lane_id: "feeder", end_lane_id: "sink",
      route_lane_ids: ["feeder", `approach-${row}`, `holding-${row}`, `out-${row}`, `merge-${row}`, "sink"],
      entry_front_s_m: 6, entry_speed_mps: 5, desired_mps: 8 }));
  const scenario_id = `waiting-row-contention-${enableTransfer ? "scheduled" : "fixed"}`;
  return {
    manifest: { schema_version: "0.1", scenario_id, site_id: "synthetic-waiting-row-contention", coordinate_frame: { axes: "ENU" },
      closed_loop: { model: "lane-following-v1", external_flow: true }, step_ns, duration_ticks: duration,
      source: { dataset: "synthetic", recording_id: scenario_id } },
    map: { topology_version: "connected-3d-v1", lanes, movements, stop_lines, signal_groups, waiting_areas: [box],
      merge_zones: [{ target_lane_id: "sink", approach_lane_ids: rows.map(({ id }) => `merge-${id}`), hold_distance_m: 12 }] },
    arrivals,
    signalIntervals: [
      { signal_group_id: "first", tick: 0, until_tick: firstExitGreen, state: "green", source: "synthetic" },
      { signal_group_id: "first", tick: firstExitGreen, until_tick: duration + 1, state: "red", source: "synthetic" },
      { signal_group_id: "second", tick: 0, until_tick: firstExitGreen, state: "red", source: "synthetic" },
      { signal_group_id: "second", tick: firstExitGreen, until_tick: duration + 1, state: "green", source: "synthetic" },
    ],
    closures: ["west", "east"].map(id => ({ lane_id: `out-${id}`, tick: closeTick, until_tick: reopenTick })),
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
  const lifecycle = [], exits = {};
  let requested = 0, claimPeak = 0, contentionPeak = 0;
  audit.step(world.reset(scenario).agents);
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const { observation, events } = world.step();
    for (const row of events) {
      if (row.type === "arrival_requested") requested++;
      if (row.type.startsWith("box_")) lifecycle.push(row);
      if (row.type === "despawn") exits[row.agent_id] = row.tick;
    }
    const slots = observation.waiting_areas.box.slots;
    claimPeak = Math.max(claimPeak, slots.filter(row => row.agent_id !== null).length);
    if (tick >= closeTick && tick < reopenTick) {
      contentionPeak = Math.max(contentionPeak, new Set(slots.filter(row => row.channel_id !== "shared" &&
        ["waiting", "transferring"].includes(row.stage)).map(row => row.channel_id)).size);
    }
    requireValid(requested === observation.agents.length + Object.values(observation.pending).reduce((sum, value) => sum + value, 0) +
      Object.keys(exits).length, `Waiting row demand did not balance at tick ${tick}`);
    audit.step(observation.agents);
  }
  requireValid(Object.keys(exits).length === scenario.arrivals.length, "Waiting row contention did not clear the original demand");
  const demand_sha256 = createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex");
  return { demand_sha256, exits, lifecycle, peak_reserved_slots: claimPeak, peak_blocked_donor_rows: contentionPeak, audit: audit.result() };
}

export function compareWaitingContention() {
  return { step_ns, close_tick: closeTick, reopen_tick: reopenTick,
    fixed: measure(createWaitingContentionScenario(false)), scheduled: measure(createWaitingContentionScenario(true)) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareWaitingContention(), null, 2));
    else {
      requireValid(values.case === undefined || ["fixed", "scheduled"].includes(values.case), "Choose fixed or scheduled");
      console.log(await writeCorridorPackage(createWaitingContentionScenario(values.case !== "fixed"), values.export));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareWaitingContention(), values.case === "fixed" ? "fixed" : "scheduled")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
