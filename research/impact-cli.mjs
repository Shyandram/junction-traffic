import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { corridorPhysicsMass } from "./corridor-physics-body.mjs";
import { corridorVehicleProfile } from "./corridor-world.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { streamWorld } from "./world-stream.mjs";
import { resultJsonOption, streamCollector, writeResultJson } from "./result-json.mjs";

const CASES = ["rear-end", "offset", "barrier", "overpass"];
// The corridor car with the physics preset's mass (was the legacy 4.5 × 1.85 × 1.5 m, 1500 kg car).
const CAR = corridorVehicleProfile("car");
const car = (id, x, y, speed, z = 0) => ({ id, type: "car", position_m: [x, y, z], velocity_mps: [speed, 0, 0], yaw_rad: 0,
  length_m: CAR.length, width_m: CAR.width, height_m: CAR.height, mass_kg: corridorPhysicsMass("car") });

export function createImpactScenario(name) {
  requireValid(CASES.includes(name), `Unknown impact case ${name}`);
  const barrier = name === "barrier";
  const bodies = name === "offset" ? [car("a", 0, -0.75, 10), car("b", 12, 0.75, 0)] :
    barrier ? [car("a", 0, 0, 35 * 0.44704), { id: "wall", type: "object", position_m: [12, 0, 0], yaw_rad: 0,
      length_m: 0.6, width_m: 5.4, height_m: 2, static: true }] :
      [car("a", 0, 0, 15), car("b", 12, 0, 5, name === "overpass" ? 6 : 0)];
  const lanes = [{ id: "level-road", centerline_m: [[-8, 0, 0], [42, 0, 0]], width_m: 3.5,
    road_class: "road", allowed_types: ["car"], successors: [] }];
  if (name === "overpass") lanes.push({ ...lanes[0], id: "bridge-deck", road_class: "bridge",
    centerline_m: [[-8, 0, 6], [42, 0, 6]] });
  return {
    manifest: { schema_version: "0.1", scenario_id: `synthetic-impact-${name}`, site_id: "synthetic-impact",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: 100_000_000, duration_ticks: 20,
      source: { dataset: "synthetic", recording_id: name }, closed_loop: { model: "planar-impact-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [] },
    impact: { restitution: barrier ? 0.1 : 0.2, friction: 0, bodies },
  };
}

function summarize(observation, scenario) {
  const inputById = new Map(scenario.impact.bodies.map(body => [body.id, body]));
  const momentum = [0, 0, 0];
  let energy = 0, angularMomentum = 0;
  for (const actor of observation.agents) {
    if (actor.static) continue;
    const { mass_kg: mass, length_m, width_m, yaw_inertia_kg_m2: inertia = mass * (length_m ** 2 + width_m ** 2) / 12 } = inputById.get(actor.id);
    const velocity = actor.velocity_mps;
    const [x, y] = actor.position_m;
    angularMomentum += inertia * actor.yaw_rate_rad_s + mass * (x * velocity[1] - y * velocity[0]);
    energy += (mass * velocity.reduce((sum, value) => sum + value ** 2, 0) + inertia * actor.yaw_rate_rad_s ** 2) / 2;
    for (const [axis, value] of velocity.entries()) momentum[axis] += mass * value;
  }
  return { kinetic_energy_j: energy, momentum_kg_mps: momentum, angular_momentum_kg_m2_s: angularMomentum,
    bodies: observation.agents.map(({ id, position_m, velocity_mps, yaw_rate_rad_s }) => ({ id, position_m, velocity_mps, yaw_rate_rad_s })) };
}

export function runImpactScenario(scenario) {
  const world = new ImpactWorld();
  const initial = world.reset(scenario);
  const contacts = [];
  let frame;
  do {
    frame = world.step();
    contacts.push(...frame.events);
  } while (!frame.done);
  return { scenario_id: scenario.manifest.scenario_id, step_ns: scenario.manifest.step_ns, contacts,
    initial: summarize(initial, scenario), final: summarize(frame.observation, scenario) };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, input: { type: "string" }, stream: { type: "boolean" },
      export: { type: "string" } } });
    requireValid(!(values.case && values.input) && !(values.stream && values.export),
      "Usage: node research/impact-cli.mjs [--case CASE | --input FILE] [--stream | --export NEW_FILE]");
    const resultPath = values["result-json"];
    delete values["result-json"];
    const writeResult = report => writeResultJson(resultPath, { script: import.meta.url, parameters: values, report });
    if (Object.keys(values).length === 0) {
      const report = CASES.map(name => runImpactScenario(createImpactScenario(name)));
      console.log(JSON.stringify(report, null, 2));
      await writeResult(() => report);
    }
    else {
      const scenario = values.input ? await readJson(values.input) : createImpactScenario(values.case ?? "rear-end");
      if (values.stream) {
        const collector = streamCollector();
        await streamWorld(new ImpactWorld(), scenario, { onFrame: collector.onFrame });
        await writeResult(collector.report);
      }
      else if (values.export !== undefined) {
        new ImpactWorld().reset(scenario);
        const destination = resolve(values.export);
        await writeFile(destination, `${JSON.stringify(scenario, null, 2)}\n`, { flag: "wx" });
        console.log(destination);
      } else {
        const report = runImpactScenario(scenario);
        console.log(JSON.stringify(report, null, 2));
        await writeResult(() => report);
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
