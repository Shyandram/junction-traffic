import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { ARTICULATED_TYPE, screenArticulatedEnvelope } from "./articulated-merge-geometry.mjs";
import { MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { screenStaging } from "./traffic-merge-staging.mjs";

const DRAWBARS_M = [7.5, 10];
const OUTLET_GRID_M = 0.25;
const MAX_OUTLET_M = 20;

function outletRequirement(waiting, owner, waitingType, ownerType, drawbars) {
  const half = corridorVehicleFootprint(ownerType).length_m / 2;
  const seam = owner.transitions[0].entry;
  const maximum = Math.min(MAX_OUTLET_M, owner.length - seam - half);
  const distances = Array.from({ length: Math.max(0, Math.floor(maximum / OUTLET_GRID_M)) + 1 },
    (_, bin) => bin * OUTLET_GRID_M).filter(distance => distance <= maximum);
  const holds = screenArticulatedEnvelope(waiting, owner, waitingType, ownerType,
    drawbars, distances.map(distance => seam + half + distance));
  const release = holds.indexOf(0);
  return release < 0 ? null : distances[release];
}

export function screenAnkengArticulation(map) {
  requireValid(map.merge_zones?.length > 0 && !map.lane_change_zones?.length,
    "Expected a fixed-route Ankeng map with protected merge zones");
  const routeFor = compileRoutes(map);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const zones = map.merge_zones.map(zone => {
    const { target_lane_id: target, approach_lane_ids: approaches, outlet_clearance_m: configuredOutlet = MERGE_OUTLET_CLEARANCE_M } = zone;
    requireValid(approaches.length === 2 && [target, ...approaches].every(id => lanes.has(id)), `Expected two known approaches at ${target}`);
    const types = lanes.get(target).allowed_types;
    requireValid(types.includes(ARTICULATED_TYPE) && approaches.every(id =>
      types.every(type => lanes.get(id).allowed_types.includes(type))), `Approach and target vehicle classes differ at ${target}`);
    const paths = approaches.map(id => routeFor([id, target]));
    requireValid(paths.every(route => {
      const { entry, exit } = route.transitions[0];
      return entry === exit;
    }), `Expected a zero-length seam at ${target}`);
    const rigid = screenStaging(map, zone, configuredOutlet, types);
    const articulated = screenStaging(map, zone, configuredOutlet, types, DRAWBARS_M);
    const watched = new Set([target, ...approaches]);
    const pathConflicts = (map.path_conflicts ?? []).filter(conflict =>
      conflict.paths.flat().some(section => watched.has(section.lane_id))).map(conflict => conflict.id);
    const relatedMerges = map.merge_zones.filter(other => other !== zone &&
      [other.target_lane_id, ...other.approach_lane_ids].some(id => watched.has(id))).map(other => other.target_lane_id);
    const cases = approaches.flatMap((approach, side) => types.flatMap((waitingType, wi) => types.map((ownerType, oi) => {
      const baseline = zone.approach_hold_by_type_m?.[approach]?.[waitingType] ?? zone.hold_distance_m;
      const pair = articulated.pairs[side][wi][oi];
      const articulatedPair = [waitingType, ownerType].includes(ARTICULATED_TYPE);
      const rigidOutlet = outletRequirement(paths[side], paths[1 - side], waitingType, ownerType, [null]);
      return { approach, waiting_type: waitingType, owner_type: ownerType, configured_hold_m: baseline,
        rigid_hold_m: rigid.pairs[side][wi][oi][0], articulated_hold_m: pair[0],
        configured_hold_shortfall_m: Math.max(0, pair[0] - baseline),
        rigid_outlet_clearance_m: rigidOutlet,
        articulated_outlet_clearance_m: articulatedPair ?
          outletRequirement(paths[side], paths[1 - side], waitingType, ownerType, [null, ...DRAWBARS_M]) : rigidOutlet };
    })));
    return { target_lane_id: target, approach_lane_ids: approaches,
      approach_lengths_m: paths.map(route => route.transitions[0].entry),
      outlet_length_m: routeFor([target]).length,
      configured_outlet_clearance_m: configuredOutlet, interacting_merge_targets: relatedMerges,
      interacting_path_conflicts: pathConflicts, cases };
  });
  return { analysis: "Fixed-route planar geometry; compare waiting positions and independently cleared outlet poses",
    drawbar_m: DRAWBARS_M, outlet_grid_m: OUTLET_GRID_M, max_outlet_m: MAX_OUTLET_M, zones };
}

async function main() {
  const [input] = process.argv.slice(2);
  requireValid(process.argv.length === 3, "Usage: node research/ankeng-articulated-screen.mjs ANKENG_MAP_JSON");
  const raw = await readFile(input);
  const result = screenAnkengArticulation(JSON.parse(raw));
  console.log(JSON.stringify({ map_sha256: createHash("sha256").update(raw).digest("hex"), ...result }, null, 2));
}

if (import.meta.main) await main();
