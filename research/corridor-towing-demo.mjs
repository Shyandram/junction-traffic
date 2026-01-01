import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const attachTick = 90, shoulderTick = 130, yardTick = 184, clearTick = 190;

function run(withTow) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = withTow ? "roadside-moving-recovery" : "roadside-stationary-recovery";
  delete scenario.range_sensors;
  const { lanes } = scenario.map;
  const ground = lanes.find(lane => lane.id === "ground");
  scenario.map.lanes = [ground, lanes.find(lane => lane.id === "deck"), { ...ground, id: "shoulder",
    centerline_m: [[0, -3.5, 0], [160, -3.5, 0]], allowed_types: ["car", "heavy_vehicle"] }];
  const actions = [];
  const world = new CorridorWorld();
  world.reset(scenario);
  let frame, from, firstUnblocked = null, requested = 0, removed = 0;
  const exits = {};
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (tick === 1) input.arrivals = [demoArrival("wreck", "ground", 50), demoArrival("elevated", "deck")];
    if (tick === 2) {
      input.physics = { disabled: [{ agent_id: "wreck", position_m: [48, 0, 0], yaw_rad: 0,
        damage: { disabled: true, severity: "severe" } }] };
      input.arrivals = [demoArrival("follower", "ground")];
    }
    if (tick === 30) input.arrivals = [{ ...demoArrival("tow", "shoulder", 62), type: "heavy_vehicle",
      desired_mps: withTow ? 0.01 : 8, entry_speed_mps: 0, response_role: "tow_truck", response_to: "wreck" }];
    if (withTow && tick >= attachTick && tick < clearTick) {
      const ids = ["wreck", "tow"];
      if (tick === attachTick) from = ids.map(id => frame.observation.agents.find(actor => actor.id === id).position_m);
      const first = Math.min(1, (tick - attachTick) / (shoulderTick - attachTick));
      const second = Math.max(0, Math.min(1, (tick - shoulderTick) / (yardTick - shoulderTick)));
      input.physics = { moving: ids.map((id, index) => {
        const [x, y, z] = from[index];
        const position_m = [x + first * 6 + second * 10, y + (-3.5 - y) * first - 4.5 * second, z];
        const previous = frame.observation.agents.find(actor => actor.id === id).position_m;
        return { agent_id: id, position_m, yaw_rad: 0, velocity_mps: position_m.map((value, axis) => (value - previous[axis]) * 10),
          ...(id === "wreck" && tick === attachTick && { tow_vehicle_id: "tow" }),
          ...(id === "tow" && tick === attachTick && { damage: { disabled: false } }) };
      }) };
    }
    if (tick === clearTick) input.physics = { cleared: withTow ? ["wreck", "tow"] : ["wreck"] };
    frame = world.step(input);
    actions.push(input);
    const { observation, boundary, events } = frame;
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const { id, tick: exit } of boundary.exited) exits[id] = exit;
    if (tick >= 2 && firstUnblocked === null && !observation.agents.some(actor => actor.blocked_lane_ids?.includes("ground")) &&
      !events.some(row => row.swept_blocked_lane_ids?.includes("ground"))) firstUnblocked = tick;
    if (requested !== observation.agents.length + observation.pending.car + observation.pending.heavy_vehicle + removed + Object.keys(exits).length) {
      throw new Error(`Recovery experiment failed demand conservation at tick ${tick}`);
    }
  }
  if (Object.keys(exits).length + removed !== requested) throw new Error("Recovery experiment did not clear all trips");
  return { scenario, actions, result: { main_lane_clear_tick: firstUnblocked, exits, removed } };
}

export function compareTowing() {
  return { step_ns: 100_000_000, attach_tick: attachTick, clear_tick: clearTick, stationary: run(false).result, towing: run(true).result };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareTowing(), null, 2));
    else {
      const { scenario, actions } = run(true);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareTowing(), "towing")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
