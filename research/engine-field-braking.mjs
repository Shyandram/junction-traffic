import { nativeCore } from "../physics/native-core.js";
import { PhysicsWorld } from "../physics/world.js";

// NHTSA DOT HS 808 874, Table 2.1 and section 2.3. These are test masses and
// reference-tyre surface coefficients. Vehicle-specific tyres and brake pressure are unavailable.
export const vehicles = [["Neon", 1234], ["Taurus", 1710], ["Town Car", 1941]];
export const surfaces = [["dry", 0.86], ["wet", 0.66]];
const initialSpeedKmh = 100;
const step = 0.005;
const maxSteps = Math.ceil(10 / step);

export function brake(vehicle, mass, surface, peak, absModel) {
  const world = new PhysicsWorld({ substep: step, environment: () => ({ mu: { peak, slide: peak * 0.8 }, absModel }) });
  const body = world.add("test", { type: "car", x: 0, y: 0, yaw: 0, speed: initialSpeedKmh / 3.6, mass, abs: true });
  world.setControl("test", { brake: 1, steer: 0 });
  for (let index = 0; body.vx > 0 && index < maxSteps; index++) world.step(step);
  if (body.vx > 0) throw new Error(`Braking simulation did not stop for ${vehicle} on ${surface} asphalt`);
  return { vehicle, test_mass_kg: mass, surface, reference_peak_mu: peak, abs_model: absModel,
    stop_time_s: world.time, stop_distance_m: body.x };
}

if (import.meta.main) {
  const stops = vehicles.flatMap(([vehicle, mass]) => surfaces.flatMap(([surface, peak]) =>
    ["legacy", "regulated"].map(model => brake(vehicle, mass, surface, peak, model))));

  console.log(JSON.stringify({
    source: "https://www.nhtsa.gov/sites/nhtsa.gov/files/braketst.pdf", backend: nativeCore ? "junction-native" : "junction-js",
    initial_speed_kmh: initialSpeedKmh, abs: true, step_s: step, assumed_sliding_to_peak_ratio: 0.8,
    modeled_vehicle: "Generic Junction car with measured test mass and no roll-in speed change",
    stops,
  }, null, 2));
}
