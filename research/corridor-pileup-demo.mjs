import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { PhysicsWorld } from "../physics/world.js";
import { summarizeImpactLedger } from "../physics/impact-ledger.js";
import { createDisabledVehicleDemoScene, DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { measureCrashTraffic } from "./corridor-moving-crash-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorImpactBody } from "./corridor-physics-body.mjs";
import { corridorPhysicsWorldFrame, corridorVehicleDamage } from "./corridor-physics-world-frame.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const standardCounts = [2, 5, 7];
const braking = { brake: 0.7, steer: 0 };

function fixture(vehicles) {
  if (!standardCounts.includes(vehicles)) throw new Error("Expected a standard pileup size of 2, 5 or 7 vehicles");
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `pileup-${vehicles}`;
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (let index = 0; index < vehicles; index++) {
    actions[index].arrivals = [{
      ...demoArrival(`car-${index}`, "ground", 141 - index * 19.5), desired_mps: 10, entry_speed_mps: index === 0 ? 0 : 10,
    }];
  }
  actions[0].arrivals.push(demoArrival("next", "next"), demoArrival("deck", "deck"));
  actions[vehicles].arrivals = [demoArrival("follower", "ground")];
  return { scenario, actions };
}

function distance(first, second) {
  return Math.hypot(...second.map((value, index) => value - first[index]));
}

export function createPileupReplay(vehicles, { substep, wheelTelemetry = false, physicsAccounting = false } = {}) {
  const { scenario, actions } = fixture(vehicles);
  const traffic = new CorridorWorld();
  traffic.reset(scenario);
  let initial;
  for (const input of actions.slice(0, vehicles)) ({ observation: initial } = traffic.step(input));
  const actors = initial.agents.filter(row => row.lane_id === "ground");
  if (actors.length !== vehicles) throw new Error("All pileup participants must enter before physical takeover");
  const initialPoses = new Map(actors.map(row => [row.id, row.position_m]));
  const firstContacts = new Map();
  const ledger = physicsAccounting ? [] : null;
  const impact = PhysicsWorld.fromImpactScenario({ impact: {
    bodies: actors.map(corridorImpactBody), restitution: 0.15,
  } }, { tyres: true, substep, accounting: physicsAccounting });
  impact.setControl(actors[0].id, braking);
  const dt = scenario.manifest.step_ns / 1e9;
  for (const input of actions.slice(vehicles, DEMO_CLEAR_TICK - 1)) {
    const result = impact.step(dt);
    ledger?.push({ tick: input.target_tick, ...result.accounting });
    const state = impact.observation({ wheelTelemetry });
    const posesById = new Map(state.map(row => [row.id, row]));
    const objects = impact.objects();
    for (const { agent_ids } of result.events) for (const id of agent_ids) {
      if (!posesById.has(id)) continue;
      impact.setControl(id, braking);
      if (!firstContacts.has(id)) firstContacts.set(id, posesById.get(id).position_m);
    }
    const settled = firstContacts.size === vehicles && state.every(row => row.speed_mps <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01) &&
      objects.every(row => row.physics_state === "settled");
    input.physics = corridorPhysicsWorldFrame(result, state, objects, initial.time_ns, { settled, wheelTelemetry });
    if (settled) {
      actions[DEMO_CLEAR_TICK - 1].physics = { cleared: actors.map(row => row.id),
        ...(objects.length && { cleared_objects: objects.map(row => row.id) }) };
      const results = state.map(row => {
        const { id, position_m, body_bounds_m } = row;
        return { id, initial_position_m: initialPoses.get(id), first_contact_frame_position_m: firstContacts.get(id),
          final_position_m: position_m, total_displacement_m: distance(initialPoses.get(id), position_m),
          post_contact_frame_displacement_m: distance(firstContacts.get(id), position_m),
          ...(body_bounds_m && { body_bounds_m }), damage: corridorVehicleDamage(row) };
      });
      return { scenario, actions, actors: results, settled_tick: input.target_tick, ...(ledger && { ledger }) };
    }
  }
  throw new Error("The pileup did not contact all participants and settle before its scheduled clearance");
}

export function runPileup(vehicles) {
  const { scenario, actions, actors } = createPileupReplay(vehicles);
  const baseline = measureCrashTraffic(scenario, fixture(vehicles).actions);
  const { contacts, sustained_contacts = [], settled_tick, ...crash } = measureCrashTraffic(scenario, actions);
  const visited = new Set([actors[0].id]);
  const first_contacts = contacts.filter(({ agent_ids }) => {
    if (agent_ids.every(id => visited.has(id))) return false;
    for (const id of agent_ids) visited.add(id);
    return true;
  });
  return { vehicles, step_ns: scenario.manifest.step_ns, contacts, sustained_contacts, first_contacts, settled_tick, clear_tick: DEMO_CLEAR_TICK, actors,
    baseline, crash };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { ...resultJsonOption, vehicles: { type: "string" }, export: { type: "string" },
      "wheel-telemetry": { type: "boolean" }, "physics-accounting": { type: "boolean" } } });
    let report;
    const counts = values.vehicles === undefined ? standardCounts : [Number(values.vehicles)];
    if (values["wheel-telemetry"] && values.export === undefined) throw new Error("Use --wheel-telemetry with --export");
    if (values.export === undefined) {
      const results = values["physics-accounting"] ?
        counts.map(vehicles => ({ vehicles, ...summarizeImpactLedger(createPileupReplay(vehicles, { physicsAccounting: true }).ledger) })) :
        counts.map(runPileup);
      console.log(JSON.stringify(report = results, null, 2));
    }
    else {
      if (counts.length !== 1) throw new Error("Choose --vehicles 2, 5 or 7 when exporting");
      const { scenario, actions, ledger } = createPileupReplay(counts[0], { wheelTelemetry: values["wheel-telemetry"],
        physicsAccounting: values["physics-accounting"] });
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      const physics_balance_log = ledger && join(values.export, "pileup-physics-balance.jsonl");
      if (physics_balance_log) await writeFile(physics_balance_log, ledger.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, ...(physics_balance_log && { physics_balance_log }) }));
      // The exported pileup's measurement; with physics accounting, also its energy ledger summary.
      if (values["result-json"]) report = { ...runPileup(counts[0]), ...(ledger && { physics_accounting: summarizeImpactLedger(ledger) }) };
    }
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report, exclude: ["vehicles"] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
