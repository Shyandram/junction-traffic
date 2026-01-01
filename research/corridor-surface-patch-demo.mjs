import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const oil = { id: "spill", kind: "oil", min_m: [10, -1.25, -0.25], max_m: [85, 1.25, 0.25], grip_scale: 0.25 };
const startTick = 15;
const clearTick = 90;
const lanes = ["ground", "next", "deck"];

function fixture(withSpill) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = "local-surface-contamination";
  scenario.manifest.duration_ticks = 250;
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = lanes.map(id => ({ ...demoArrival(id, id), desired_mps: 14, entry_speed_mps: 0 }));
  if (withSpill) {
    actions[startTick - 1].physics = { surface_patches: [oil] };
    actions[clearTick - 1].physics = { cleared_surface_patches: [oil.id] };
  }
  return { scenario, actions };
}

function measure({ scenario, actions }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = {}, motion = new Map(), events = [];
  let demand = 0, safetyBrakes = 0;
  for (const input of actions) {
    const frame = world.step(input);
    const { observation, boundary, applied_actions } = frame;
    demand += boundary.requested.length;
    for (const { id, tick } of boundary.exited) exits[id] = tick;
    for (const event of frame.events) {
      if (event.type.startsWith("surface_patch_")) events.push(event);
      if (isCannotStopEvent(event)) safetyBrakes++;
    }
    motion.set(observation.tick, applied_actions.ground);
    if (demand !== observation.agents.length + observation.pending.car + Object.keys(exits).length) {
      throw new Error(`Contamination experiment did not conserve vehicle demand at step ${observation.tick}`);
    }
  }
  return { exits, motion, events, safetyBrakes };
}

function compare() {
  const dry = measure(fixture(false)), spill = measure(fixture(true));
  const same = (a, b) => a?.acceleration_mps2 === b?.acceleration_mps2 && a?.speed_mps === b?.speed_mps;
  const firstDifference = [...dry.motion].find(([tick, step]) => !same(step, spill.motion.get(tick)))?.[0];
  if (firstDifference === undefined || dry.exits.ground >= spill.exits.ground ||
    lanes.slice(1).some(id => dry.exits[id] !== spill.exits[id]) || dry.safetyBrakes + spill.safetyBrakes !== 0) {
    throw new Error("The surface contamination control or layered-route comparison failed");
  }
  const pair = tick => ({ dry: dry.motion.get(tick), spill: spill.motion.get(tick) });
  return { step_ns: fixture(true).scenario.manifest.step_ns, patch_events: spill.events, first_different_tick: firstDifference,
    first_different_step: pair(firstDifference), before_cleanup: pair(clearTick - 1), at_cleanup: pair(clearTick),
    exit_ticks: { dry: dry.exits, spill: spill.exits } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compare(), null, 2));
    else {
      const { scenario, actions } = fixture(true);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is the spill run: its result is that run's own measurement (measure(), without the per-tick motion).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => {
        if (values.export === undefined) return report;
        const { exits, events, safetyBrakes } = measure(fixture(true));
        return { exit_ticks: exits, patch_events_count: events.length, safety_brakes: safetyBrakes };
      } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
