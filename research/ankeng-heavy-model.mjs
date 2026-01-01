import { hasSweptOverlap, sweptAnkengFootprints } from "./ankeng-drop-hold.mjs";
import { alignAnkengEsRamp } from "./ankeng-es-alignment.mjs";
import { smoothAnkengHeavyAlignment } from "./ankeng-heavy-alignment.mjs";
import { MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const TYPES = ["car", "heavy_vehicle", "articulated_vehicle"];
const DROP = "ankeng-after-drop-2";

export function screenMixedMerge(map, zone, shapes, routeFor = compileRoutes(map)) {
  const { target_lane_id: target, approach_lane_ids } = zone;
  const approaches = approach_lane_ids.map(lane => routeFor([lane]));
  const owners = approach_lane_ids.map(lane => shapes.flatMap(shape => {
    const route = routeFor([lane, target]);
    const [transition] = route.transitions;
    requireValid(transition.entry === transition.exit, `Expected a shared seam at ${target}`);
    return sweptAnkengFootprints(route, shape);
  }));
  const outlet = routeFor([target]);
  const largestHalf = Math.max(...shapes.map(shape => shape.length_m / 2));
  const incoming = approaches.flatMap(approach => shapes.flatMap(shape => sweptAnkengFootprints(approach, shape)));
  const maxOutlet = Math.floor(outlet.length - largestHalf);
  const maxHold = Math.floor(Math.min(...approaches.map(route => route.length)) - largestHalf);
  const defaultOutlet = zone.outlet_clearance_m ?? MERGE_OUTLET_CLEARANCE_M;

  function testOutlet(distance) {
    if (!Number.isFinite(distance) || distance <= 0 || distance > maxOutlet) return false;
    const released = shapes.flatMap(shape => sweptAnkengFootprints(outlet, shape, distance + shape.length_m / 2));
    return !hasSweptOverlap(incoming, released);
  }

  const outletClear = testOutlet(defaultOutlet);

  function testApproach(hold, at, waitingShapes) {
    if (!Number.isFinite(hold) || hold <= 0 || hold > maxHold) return false;
    const route = approaches[at];
    const waiting = waitingShapes.flatMap(shape => sweptAnkengFootprints(route, shape, 0, route.length - hold - shape.length_m / 2));
    return owners.every((owner, other) => other === at || !hasSweptOverlap(waiting, owner));
  }
  const testIncoming = hold => approaches.every((_, at) => testApproach(hold, at, shapes));
  return { testHold: hold => outletClear && testIncoming(hold), testIncoming, testApproach, testOutlet, maxHold, maxOutlet, outletClear };
}

export function screenAnkengClassHolds(map) {
  const routeFor = compileRoutes(map);
  const profiles = TYPES.map(type => [type, corridorVehicleFootprint(type)]);
  return map.merge_zones.map(zone => {
    const screen = screenMixedMerge(map, zone, profiles.map(([, shape]) => shape), routeFor);
    const { hold_distance_m: baseline, approach_lane_ids: approaches } = zone;
    requireValid(Number.isSafeInteger(baseline) && screen.testHold(baseline),
      `Expected a screened mixed-vehicle baseline at ${zone.target_lane_id}`);
    const approach_hold_by_type_m = Object.fromEntries(approaches.map((lane, index) => [lane,
      Object.fromEntries(profiles.map(([type, shape]) => [type,
        screenedDistance(1, baseline, hold => screen.testApproach(hold, index, [shape]))]))]));
    return { ...zone, approach_hold_by_type_m };
  });
}

export function screenAnkengOutletClearances(map) {
  requireValid(!map.lane_change_zones?.length && map.merge_zones?.length > 0 &&
    map.lanes.every(lane => lane.allowed_types.every(type => TYPES.includes(type))),
    "Outlet clearance screening requires fixed lanes, merge zones, and the modeled Ankeng vehicle classes");
  const bin_m = 0.25;
  const shapes = TYPES.map(type => ({ ...corridorVehicleFootprint(type), ...corridorVehicleSpacing(type) }));
  const buildRoute = compileRoutes(map);
  const zones = map.merge_zones.map(zone => {
    const { target_lane_id, approach_lane_ids, outlet_clearance_m: baseline_m } = zone;
    requireValid((zone.mode ?? "exclusive") === "exclusive" && baseline_m >= bin_m &&
      screenMixedMerge(map, zone, shapes, buildRoute).testOutlet(baseline_m),
      `Expected an independently screened exclusive baseline at ${target_lane_id}`);
    const outlet = buildRoute([target_lane_id]);
    const approaches = approach_lane_ids.map(lane => buildRoute([lane, target_lane_id]));
    let screened_m = bin_m;
    let blocked_bins = 0;
    for (let lower = bin_m; lower < baseline_m; lower += bin_m) {
      const upper = Math.min(baseline_m, lower + bin_m);
      const owners = shapes.flatMap(shape => {
        const half = shape.length_m / 2;
        return sweptAnkengFootprints(outlet, shape, lower + half, upper + half);
      });
      // Both routes share the outlet. Use the largest reachable follower front in this bin.
      const overlap = approaches.some(route => shapes.some(shape => {
        const seam = route.transitions[0].entry;
        const centerLimit = seam + upper - shape.gap_m - shape.length_m / 2;
        return hasSweptOverlap(owners, sweptAnkengFootprints(route, shape, 0, centerLimit));
      }));
      if (overlap) {
        blocked_bins++;
        screened_m = upper;
      }
    }
    return { target_lane_id, baseline_m, screened_m, blocked_bins };
  });
  return { bin_m, zones };
}

function screenedDistance(original, maximum, passes) {
  if (passes(original)) return original;
  if (!passes(maximum)) return null;
  // A longer reservation removes poses from the waiting or released sweep.
  let low = Math.ceil(original);
  let high = maximum;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (passes(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function createAnkengHeavyModel(model, { alignEs = false } = {}) {
  const original = model.map;
  requireValid(original.merge_zones?.length === 3 && original.merge_zones.some(zone => zone.target_lane_id === DROP) &&
    original.merge_zones.every(zone => (zone.mode ?? "exclusive") === "exclusive") &&
    original.lanes.every(lane => lane.allowed_types.length === 1 && lane.allowed_types[0] === "car"),
    "Expected the Ankeng three-inlet map with its original exclusive protection");
  const { map: mainline, diagnostics: alignment } = smoothAnkengHeavyAlignment(original, model.detectorBindings);
  const es = alignEs ? alignAnkengEsRamp(mainline, model.detectorBindings) : null;
  const map = es?.map ?? mainline;
  const profiles = Object.fromEntries(TYPES.map(type => [type, corridorVehicleFootprint(type)]));
  const routeFor = compileRoutes(map);
  let drop_hold_9_pass;
  const zones = map.merge_zones.map(zone => {
    const screen = screenMixedMerge(map, zone, Object.values(profiles), routeFor);
    const originalOutlet = zone.outlet_clearance_m ?? MERGE_OUTLET_CLEARANCE_M;
    const chosenOutlet = screenedDistance(originalOutlet, screen.maxOutlet, screen.testOutlet);
    const chosen = screenedDistance(zone.hold_distance_m, screen.maxHold, screen.testIncoming);
    if (zone.target_lane_id === DROP) drop_hold_9_pass = chosenOutlet !== null && screen.testIncoming(9);
    return { target_lane_id: zone.target_lane_id, original_hold_m: zone.hold_distance_m, chosen_hold_m: chosen,
      original_outlet_clearance_m: originalOutlet, chosen_outlet_clearance_m: chosenOutlet,
      original_outlet_clearance_pass: screen.outletClear, certified: chosen !== null && chosenOutlet !== null };
  });
  requireValid(zones.every(zone => zone.certified), `No screened mixed-vehicle hold for ${zones.filter(zone => !zone.certified)
    .map(zone => zone.target_lane_id).join(", ")}`);
  return { map: { ...map, lanes: map.lanes.map(lane => ({ ...lane, allowed_types: [...TYPES] })),
    merge_zones: map.merge_zones.map((zone, index) => ({ ...zone, hold_distance_m: zones[index].chosen_hold_m,
      outlet_clearance_m: zones[index].chosen_outlet_clearance_m })) },
    diagnostics: { footprint_models: profiles, alignment, ...(es ? { es_alignment: es.diagnostics } : {}), drop_hold_9_pass, zones } };
}
