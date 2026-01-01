import { parseArgs } from "node:util";

import { STIFFNESS } from "../physics/damage.js";
import { summarizeImpactLedger } from "../physics/impact-ledger.js";
import { contactBackend } from "../physics/rigid.js";
import { VEHICLE_PRESETS } from "../physics/vehicle.js";
import { PhysicsWorld } from "../physics/world.js";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { requireValid } from "./road-map.mjs";

export function compareClosedFormRearImpact() {
  const masses = [1300, 1800], speeds = [12, 2], positions = [0, 8.5];
  // Two cars of the physics car preset's footprint (was the legacy 4.5 × 1.85 m); the masses are the check's own pair.
  const { length, width } = VEHICLE_PRESETS.car, restitution = 0.15, end = 1.2;
  const contactWidth = Math.min(1.8, Math.max(0.3, width)); // the engine's crush width clamp (physics/damage.js)
  const closingSpeed = speeds[0] - speeds[1];
  const reducedMass = (masses[0] * masses[1]) / (masses[0] + masses[1]);
  const impulse = reducedMass * (1 + restitution) * closingSpeed;
  const loss = 0.5 * reducedMass * (1 - restitution ** 2) * closingSpeed ** 2;
  const contactTime = (positions[1] - positions[0] - length) / closingSpeed;
  const finalSpeed = [speeds[0] - impulse / masses[0], speeds[1] + impulse / masses[1]];
  const zones = ["front", "rear"];
  const coefficients = zones.map(zone => STIFFNESS.car[zone]);
  const stiffness = coefficients[0][1] + coefficients[1][1];
  const shares = coefficients.map((_, index) => coefficients[1 - index][1] / stiffness);
  const crush = coefficients.map(([threshold, spring, maximum], index) =>
    Math.min(maximum, Math.max(0, Math.sqrt(2 * loss * shares[index] / (contactWidth * spring)) - threshold / spring)));
  const world = PhysicsWorld.fromImpactScenario({ impact: { restitution, friction: 0,
    bodies: masses.map((mass_kg, index) => ({
      id: index === 0 ? "rear" : "lead", type: "car", mass_kg, length_m: length, width_m: width,
      position_m: [positions[index], 0, 0], velocity_mps: [speeds[index], 0, 0],
    })) } }, { accounting: true, substep: 0.005 });
  const result = world.step(end);
  requireValid(result.events.length === 1, "The closed-form impact requires one centered contact");
  const event = result.events[0];
  const expected = { contact_time_ns: Math.round(contactTime * 1e9), impulse_ns: impulse, contact_loss_j: loss,
    final_speed_mps: finalSpeed,
    final_position_m: positions.map((x, index) => x + speeds[index] * contactTime + finalSpeed[index] * (end - contactTime)),
    crush_m: crush };
  const [rear, lead] = [world.get("rear"), world.get("lead")];
  const actual = { contact_time_ns: event.contact_time_ns, impulse_ns: event.normal_impulse_ns,
    contact_loss_j: event.dissipated_energy_j, final_speed_mps: [rear.vx, lead.vx], final_position_m: [rear.x, lead.x],
    crush_m: [rear.damage.crush_m.front, lead.damage.crush_m.rear] };
  const absolute_error = Object.fromEntries(Object.keys(expected).map(key => [key, Array.isArray(expected[key]) ?
    Math.max(...expected[key].map((value, index) => Math.abs(actual[key][index] - value))) : Math.abs(actual[key] - expected[key])]));
  return { expected, actual, absolute_error, accounting: summarizeImpactLedger([result.accounting]) };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { vehicles: { type: "string", default: "7" } } });
    const vehicles = Number(values.vehicles);
    const { ledger } = createPileupReplay(vehicles, { physicsAccounting: true });
    console.log(JSON.stringify({ contact_backend: contactBackend, closed_form: compareClosedFormRearImpact(),
      pileup: { vehicles, ...summarizeImpactLedger(ledger) } }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
