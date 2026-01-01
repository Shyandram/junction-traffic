import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const END_MARGIN_M = 5;
const MIN_CAR_WINDOW_M = 3 * 8 + 5;
const allowed = new Map([["yes", [-1, 1]], ["no", []], ["not_left", [1]], ["not_right", [-1]],
  ["only_right", [1]], ["only_left", [-1]]]);
const knownKeys = new Set(["change", "change:forward", "change:backward", "change:lanes", "change:lanes:forward", "change:lanes:backward"]);
const isChangeTag = key => key === "change" || key.startsWith("change:");

function permissions(road, direction, count, diagnose) {
  const { tags, bidirectional, way } = road;
  if (!Object.keys(tags).some(isChangeTag)) return null;
  const detail = { way_id: way.id, direction };
  const unsupported = Object.keys(tags).filter(key => isChangeTag(key) && !knownKeys.has(key));
  if (unsupported.length || (bidirectional && tags["change:lanes"] !== undefined)) {
    diagnose("approximation", "osm_lane_change_tag_unresolved", { ...detail, keys: unsupported.length ? unsupported : ["change:lanes"] });
    return null;
  }
  const key = [`change:lanes:${direction}`, ...(!bidirectional ? ["change:lanes"] : []), `change:${direction}`, "change"]
    .find(name => tags[name] !== undefined);
  if (!key) return null;
  const value = tags[key];
  const values = key.startsWith("change:lanes") ? (typeof value === "string" ? value.split("|") : []) : Array(count).fill(value);
  if (values.length !== count || values.some(row => !allowed.has(row))) {
    diagnose("approximation", "osm_lane_change_tag_unresolved", { ...detail, key, value, lane_count: count });
    return null;
  }
  return { key, value, directions: values.map(row => allowed.get(row)) };
}

export function deriveSiteLaneChanges(map, roads, diagnose) {
  const tagged = new Map(roads.filter(road => Object.keys(road.tags).some(isChangeTag)).map(road => [road.way.id, road]));
  if (!tagged.size) return [];
  const groups = Map.groupBy(map.lanes.filter(lane => tagged.has(lane.source_way_id)), lane => `${lane.source_segment_id}:${lane.source_direction}`);
  const buildRoute = compileRoutes(map);
  const controls = [...map.movements, ...map.stop_lines].map(row => ({ id: row.id, points: row.path_m ?? row.line_m }));
  const paths = map.lanes.map(lane => ({ id: lane.id, points: lane.centerline_m }));
  const zones = [];
  const permissionByDirection = new Map();
  for (const lanes of groups.values()) {
    const [{ source_way_id: way_id, source_direction: direction, source_lane_count: count }] = lanes;
    const permissionKey = `${way_id}:${direction}`;
    if (!permissionByDirection.has(permissionKey)) permissionByDirection.set(permissionKey, permissions(tagged.get(way_id), direction, count, diagnose));
    const permission = permissionByDirection.get(permissionKey);
    if (!permission) continue;
    const { key, value, directions } = permission;
    const byIndex = new Map(lanes.map(lane => [lane.source_lane_index, lane]));
    for (const from of lanes) {
      if (!from.allowed_types.includes("car")) continue;
      for (const move of directions[from.source_lane_index]) {
        const to = byIndex.get(from.source_lane_index + move);
        if (!to?.allowed_types.includes("car")) continue;
        const end = Math.min(buildRoute([from.id]).length, buildRoute([to.id]).length) - END_MARGIN_M;
        const zone = { id: `change:${from.id}:${to.source_lane_index}`, source_lane_id: from.id, target_lane_id: to.id,
          source_s_m: [END_MARGIN_M, end], target_s_m: [END_MARGIN_M, end], allowed_types: ["car"],
          source: `OpenStreetMap way ${way_id} ${key}`, source_osm_change: { way_id, key, value } };
        try {
          requireValid(end - END_MARGIN_M >= MIN_CAR_WINDOW_M, "Insufficient lane-change window before the segment boundary");
          const { width } = compileLaneChangeGeometry(zone, buildRoute, [...paths.filter(row => row.id !== from.id && row.id !== to.id), ...controls]);
          requireValid(end - END_MARGIN_M >= width * 8 + 5, "Insufficient usable distance for a complete car lane change");
          zones.push(zone);
        } catch (error) {
          diagnose("approximation", "osm_lane_change_window_unresolved", { way_id, direction, from_lane_id: from.id, to_lane_id: to.id, reason: error.message });
        }
      }
    }
  }
  return zones;
}
