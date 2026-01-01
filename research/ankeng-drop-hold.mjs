import { createPlanarFootprintAudit } from "./ankeng-connector-audit.mjs";
import { MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { hasSweptOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const TARGET = "ankeng-after-drop-2";
const APPROACHES = ["ankeng-before-2", "ankeng-before-3"];
const PADDING_M = 0.125;
const MINIMUM_TRIAL_M = 6;

export function sweptAnkengFootprints(route, shape, startAt = 0, endAt = route.length) {
  return sweptPlanarFootprints(route, shape, { start_s_m: startAt, end_s_m: endAt, padding_m: PADDING_M });
}

export { hasSweptOverlap };

export function screenAnkengDropHold(map) {
  const zone = map.merge_zones?.find(row => row.target_lane_id === TARGET);
  const baseline = zone?.hold_distance_m;
  requireValid(Number.isSafeInteger(baseline) && baseline >= MINIMUM_TRIAL_M && Array.isArray(zone.approach_lane_ids) &&
    zone.approach_lane_ids.length === APPROACHES.length && APPROACHES.every(id => zone.approach_lane_ids.includes(id)),
    "Expected the modeled Ankeng four-to-three merge geometry");
  for (const id of [...APPROACHES, TARGET]) {
    const types = map.lanes.find(lane => lane.id === id)?.allowed_types;
    requireValid(types?.length === 1 && types[0] === "car", "Ankeng hold screening requires the modeled car-only lanes");
  }
  const shape = corridorVehicleFootprint("car");
  const outletClearance = zone.outlet_clearance_m ?? MERGE_OUTLET_CLEARANCE_M;
  const half = shape.length_m / 2;
  const routeFor = compileRoutes(map);
  const approaches = APPROACHES.map(id => routeFor([id]));
  const completeRoutes = APPROACHES.map(id => routeFor([id, TARGET]));
  requireValid(completeRoutes.every(route => route.transitions[0].entry === route.transitions[0].exit) &&
    approaches.every(route => route.length >= baseline + half), "Expected connected Ankeng merge approaches with room to wait");
  const ownerSweeps = completeRoutes.map(route => sweptAnkengFootprints(route, shape));
  const releasedOutlet = sweptAnkengFootprints(routeFor([TARGET]), shape, outletClearance + half);
  const outletClearancePass = approaches.every(approach => !hasSweptOverlap(sweptAnkengFootprints(approach, shape), releasedOutlet));
  const candidates = [];
  for (let hold = MINIMUM_TRIAL_M; hold <= baseline; hold++) {
    const blocked_approaches = APPROACHES.filter((_, index) => {
      const approach = approaches[index];
      return hasSweptOverlap(sweptAnkengFootprints(approach, shape, 0, approach.length - hold - half), ownerSweeps[1 - index]);
    });
    candidates.push({ hold_distance_m: hold, blocked_approaches, pass: outletClearancePass && !blocked_approaches.length });
  }
  return { target_lane_id: TARGET, baseline_hold_m: baseline,
    recommended_hold_m: candidates.find(row => row.pass)?.hold_distance_m ?? null,
    footprint_m: shape, padding_m: PADDING_M, outlet_clearance_pass: outletClearancePass, candidates };
}

export function createAnkengDropFootprintAudit(map) {
  const center = map.lanes.find(lane => lane.id === TARGET)?.centerline_m[0];
  requireValid(center, "Missing Ankeng lane drop for footprint audit");
  return createPlanarFootprintAudit(center, [...APPROACHES, TARGET].map(lane => [lane]));
}
