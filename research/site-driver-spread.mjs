// The importer setting driverSpread (off unless asked for): drivers differ only where a signed rule comes with a sourced distribution.
// Everything else stays one value per class: desired speed (D32) and headway (D31) have no identified distribution, comfortable
// deceleration, acceleration and braking are point values (param-set-v1.json), and the start response (D29) needs a start window that
// no source gives for an imported road. The yellow-light draw (D24, research/v09/yellow-prior.mjs) has a source, but the core's block for
// it replaces the rule approved on 2026-12-23 that one who cannot stop goes through without a violation.
import { compileParameterSet, createStream, drawValue } from "../library/behaviour/index.js";
import { LEGACY } from "../library/data/legacy.js";

// The motorcycle's standing gap (D31), the registered estimate from observed stopped pairs (v0.9 T13-7); its spread includes measurement
// noise. Written out here, pinned to research/v09/results/param-set-v1.json by the test: the importer runs where the results are not.
export const MOTORCYCLE_GAP = { engine: "corridor", quantity: "gap", level: "class", key: "motorcycle", median: 0.5280019301703427,
  sigma: 0.9091022802038942, inventory: ["C-04", "N-001"], tag: "fit:T13-s0-motorcycle" };
const gaps = compileParameterSet({ modelVersion: "v09-param-set-v1", entries: [MOTORCYCLE_GAP] });

// The arrivals with a profile on each motorcycle, and what closed_loop takes. The core reads a profile whole (V6-06): its other
// three values are the ones the class already has.
export function driverSpread(arrivals, seed, closedLoop) {
  const stream = createStream({ modelVersion: gaps.modelVersion, seed, purposes: gaps.purposes });
  const gap = gaps.lookup("corridor", "gap", "motorcycle");
  const { acceleration, max_decel_mps2: braking } = LEGACY.corridor.types.motorcycle.values;
  const own = arrivals.map(arrival => arrival.type !== "motorcycle" ? arrival : { ...arrival, profile: { acceleration_mps2: acceleration,
    braking_mps2: braking, gap_m: drawValue(stream, gap, arrival.id), leader_headway_s: closedLoop.leader_headway_s ?? 1 } });
  return { arrivals: own, closedLoop: { behaviour_source: "library-v1" } };
}
