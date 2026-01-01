import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createResponseScene } from "./corridor-response-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const variants = ["ordinary", "priority", "blocked-exit", "second-crash"];

export function createRescuePriorityReplay(variant) {
  requireValid(variants.includes(variant), "Expected ordinary, priority, blocked-exit or second-crash");
  const scenario = createResponseScene();
  scenario.manifest.scenario_id = `rescue-${variant}`;
  const section = scenario.map.single_lane_sections[0];
  Object.assign(section, { yield_setback_m: 9, exit_clearance_m: 10 });
  if (variant !== "ordinary") section.response_priority_roles = ["ambulance"];
  const reopenTick = variant === "blocked-exit" ? 160 : null;
  if (reopenTick !== null) scenario.closures = [{ lane_id: "west-out", tick: 0, until_tick: reopenTick }];
  const arrival = (id, start, end, front, type = "car", role) => ({
    id, type, start_lane_id: start, end_lane_id: end, desired_mps: 9, entry_speed_mps: 8, entry_front_s_m: front,
    ...(role && { response_role: role, response_to: "slope" }),
  });
  const world = new CorridorWorld();
  world.reset(scenario);
  const actions = [], events = [], exits = {};
  let frame, dispatchTick, block_tick = null, clear_tick = null, overlap_frames = 0, removed = 0;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (tick === 1) input.arrivals = [arrival("tow", "west-in", "east-out", 50, "heavy_vehicle", "tow_truck"),
      arrival("lower", "lower", "lower", 46)];
    if (tick === dispatchTick) input.arrivals = [arrival("follower", "west-in", "east-out", 45),
      arrival("medic", "east-in", "west-out", 50, "car", "ambulance")];
    if (variant === "second-crash" && block_tick === null) {
      const tow = frame?.observation.agents.find(row => row.id === "tow" && row.movement_id === "eastbound" && row.s_m > 20);
      if (tow) {
        block_tick = tick;
        clear_tick = tick + 70;
        input.physics = { contacts: [{ kind: "object", agent_ids: [tow.id, "workzone-debris"], position_m: tow.position_m,
          contact_time_ns: frame.observation.time_ns, relative_speed_mps: 4 }],
        disabled: [{ agent_id: tow.id, position_m: tow.position_m, yaw_rad: tow.yaw_rad }] };
      }
    }
    if (tick === clear_tick) input.physics = { cleared: ["tow"] };
    frame = world.step(input);
    actions.push(input);
    events.push(...frame.events);
    if (dispatchTick === undefined && frame.events.some(row => row.type === "single_lane_enter" && row.agent_id === "tow")) {
      dispatchTick = tick + 1;
    }
    for (const exit of frame.boundary.exited) exits[exit.id] = exit.tick;
    removed += frame.boundary.removed?.length ?? 0;
    // The independent road below has no physical overlap with the upper approach.
    const bodies = frame.observation.agents.filter(row => row.id !== "lower").map(footprint);
    if (bodies.some((body, index) => bodies.slice(index + 1).some(other => footprintsOverlap(body, other)))) overlap_frames++;
  }
  requireValid(overlap_frames === 0 && Object.keys(exits).length + removed === 4 &&
    (variant !== "second-crash" || removed === 1), `Unexpected rescue replay result for ${variant}`);
  return { scenario, actions, events, result: { variant, exits, block_tick, clear_tick, overlap_frames, reopen_tick: reopenTick,
    entries: events.filter(row => row.type === "single_lane_enter"),
    priority_changes: events.filter(row => row.type === "single_lane_response_priority") } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "priority" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = variants.map(variant => createRescuePriorityReplay(variant).result), null, 2));
    else {
      const { scenario, actions } = createRescuePriorityReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(createRescuePriorityReplay(values.variant), "result")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
