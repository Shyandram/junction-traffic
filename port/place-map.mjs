// What a program that drives at a real place is told of its map, by the server (native-backend.mjs) and by the package of the direct
// path (drive-package.mjs). Apart from both, so that making a package does not load the suite's scenarios and what they read.
import { compileRoutes } from "../research/route-geometry.mjs";
import { buildMap } from "./observation.mjs";

export const segmentKey = at => at.lane_id ?? at.movement_id ?? `${at.from_lane_id}>${at.to_lane_id}`;

// The map of a place as the driven car has it: to it the zones made for it are lane-change zones like the map's own.
export function mapToDriven(files) {
  const map = JSON.parse(files.find(([name]) => name === "map.json")[1]);
  return map.driven_lane_change_zones ? { ...map, lane_change_zones: [...(map.lane_change_zones ?? []), ...map.driven_lane_change_zones] } : map;
}

// zone id -> where each later piece of a zone that runs over several starts, in the zone's stations
export function zonePieces(map) {
  const long = (map.lane_change_zones ?? []).filter(zone => zone.source_then);
  const route = long.length && compileRoutes(map);
  return new Map(long.map(zone => [zone.id, new Map(route([zone.source_lane_id, ...zone.source_then]).parts.slice(1)
    .map(part => [segmentKey(part.segment.location), part.offset]))]));
}

// What a reset at a place tells once: the map with its rules, and the place.
export function placeMap(map) {
  const rules = ["yield_rules", "stop_controls", "all_way_stops", "unsignalized_junctions"];
  return { ...buildMap(map), ...Object.fromEntries(rules.filter(key => map[key]).map(key => [key, structuredClone(map[key])])) };
}
export function placeSummary({ place: { id, seed, traffic, pedestrians, entry, exit }, scenario, limits }) {
  return { id, seed, traffic, pedestrians, entry_lane_id: entry, exit_lane_id: exit,
    step_s: scenario.manifest.step_ns / 1e9, duration_ticks: limits.durationTicks };
}
