import { contactBackend } from "../physics/rigid.js";
import { PhysicsWorld } from "../physics/world.js";

// ESV paper 285, Tables 1 and 2. Table 2 and Figures 8–9 identify the car-to-car tests.
export const cases = [
  { id: "OW3759", target_kg: 1493, impact_kmh: 32.1, measured_delta_v_kmh: 18.4, measured_pulse_ms: 93 },
  { id: "CR01001", target_kg: 1439, impact_kmh: 32, measured_delta_v_kmh: 19.4, measured_pulse_ms: 93 },
  { id: "CR01002", target_kg: 1461, impact_kmh: 32, measured_delta_v_kmh: 17.2, measured_pulse_ms: 116 },
];

const defaultRestitution = 0.15;
const massRatios = [0.9, 1, 1.1];

export function impact(test, restitution, massRatio) {
  const width_m = 1.85, length_m = 4.5;
  const world = PhysicsWorld.fromImpactScenario({ impact: { restitution, friction: 0, bodies: [
    { id: "target", type: "car", mass_kg: test.target_kg, width_m, length_m, position_m: [5, 0, 0] },
    { id: "striker", type: "car", mass_kg: test.target_kg * massRatio, width_m, length_m,
      position_m: [0, 0, 0], velocity_mps: [test.impact_kmh / 3.6, 0, 0] },
  ] } }, { substep: 0.005 });
  const { events } = world.step(0.2);
  if (events.length !== 1) throw new Error(`Expected one impact for ${test.id}`);
  const delta = world.get("target").vx * 3.6;
  const error = delta - test.measured_delta_v_kmh;
  const threshold = Math.max(1, test.measured_delta_v_kmh * 0.1);
  return { delta_v_kmh: delta, error_kmh: error, threshold_kmh: threshold,
    within_delta_v_threshold: Math.abs(error) <= threshold };
}

export function evaluateRearImpacts() {
  // Matching model names do not establish the instrumentation mass of the striker.
  // The inferred coefficient assumes equal test masses and a stationary target.
  const [development] = cases;
  const fitted = 2 * development.measured_delta_v_kmh / development.impact_kmh - 1;
  return { backend: contactBackend, source: "https://www.nhtsa.gov/sites/nhtsa.gov/files/18esv-000285.pdf",
    assumptions: { stationary_target: true, striker_to_target_mass_ratios: massRatios,
      generic_body_length_m: 4.5, generic_body_width_m: 1.85, overlap_fraction: 1, longitudinal_tyre_forces: false },
    default_restitution: defaultRestitution, fitted_restitution: fitted, fit_case: development.id,
    scope: "Conditional target Delta-v screening. The contact solver applies an impulse and does not predict the measured pulse duration.",
    cases: cases.map(test => ({ ...test, partition: test === development ? "development" : "holdout",
      existing: impact(test, defaultRestitution, 1), fitted_equal_mass: impact(test, fitted, 1),
      fitted_mass_sensitivity: massRatios.map(ratio => ({ striker_to_target_mass_ratio: ratio, ...impact(test, fitted, ratio) })),
      pulse_status: "insufficient_model_resolution" })) };
}

if (import.meta.main) console.log(JSON.stringify(evaluateRearImpacts(), null, 2));
