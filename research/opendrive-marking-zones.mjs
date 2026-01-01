import { compareMarkingZones, createMarkingZoneCompiler } from "./map-marking-zones.mjs";
import { requireValid } from "./road-map.mjs";

const neutralColors = new Set(["standard", "white"]);
const permissions = new Set(["both", "increase", "decrease", "none"]);
const stripes = new Map([
  ["broken", [true, true]], ["broken broken", [true, true]], ["broken solid", [true, false]], ["solid broken", [false, true]],
  ["solid", [false, false]], ["solid solid", [false, false]], ["curb", [false, false]], ["edge", [false, false]], ["grass", [false, false]],
]);

function legalIntervals(road, section, inner, outer, note) {
  const intervals = [[], []];
  const marks = inner.lane.source.road_marks;
  for (const [index, mark] of marks.entries()) {
    const start = section.start + mark.s_offset_m;
    const end = index + 1 < marks.length ? section.start + marks[index + 1].s_offset_m : section.end;
    const meaning = stripes.get(mark.type);
    const requested = mark.lane_change ?? "both";
    const label = `Section ${section.index}, outer marking of lane ${inner.id}, road s ${start}–${end}`;
    if (requested === "none") continue;
    if (!meaning || !permissions.has(requested) || mark.unresolved_details) {
      note("warning", "lane_change_marking_unresolved", `${label}: ${mark.type}, ${requested}`, road.id);
      continue;
    }
    const permitted = inner.id < outer.id ? ["increase", "decrease"] : ["decrease", "increase"];
    let conflict = false, unresolvedColor = false;
    for (const [side, direction] of permitted.entries()) {
      if (requested !== "both" && requested !== direction) continue;
      if (!meaning[side]) {
        conflict ||= mark.lane_change !== null;
        continue;
      }
      if (!neutralColors.has(mark.color)) {
        unresolvedColor = true;
        continue;
      }
      const last = intervals[side].at(-1);
      if (last?.[1] === start) last[1] = end;
      else intervals[side].push([start, end]);
    }
    if (conflict) note("warning", "lane_change_marking_conflict", `${label}: ${requested} conflicts with a non-crossable stripe`, road.id);
    if (unresolvedColor) note("warning", "lane_change_marking_unresolved", `${label}: unverified crossing policy for color ${mark.color}`, road.id);
  }
  return intervals;
}

function stationPairs(stations, indexByStation, from, to, interval, geometry) {
  const first = indexByStation.get(interval[0]), last = indexByStation.get(interval[1]);
  requireValid(first !== undefined && last > first, "Missing OpenDRIVE road-mark samples");
  const origin = geometry.arcLengths(from.lane.id), target = geometry.arcLengths(to.lane.id);
  const low = from.forward ? first : stations.length - 1 - last;
  const high = from.forward ? last : stations.length - 1 - first;
  return Array.from({ length: high - low + 1 }, (_, index) => [origin[low + index], target[low + index]]);
}

export function deriveOpenDriveMarkingZones(map, roads, blockedRoads, note) {
  const zones = [];
  const geometry = createMarkingZoneCompiler(map);
  for (const road of roads) {
    if (blockedRoads.has(road.id) || blockedRoads.has(undefined)) continue;
    for (const section of road.sections) {
      const indexByStation = new Map(section.stations.map((station, index) => [station, index]));
      for (const inner of section.lanes.values()) {
        const outer = section.lanes.get(inner.id + Math.sign(inner.id));
        if (!outer || inner.forward !== outer.forward || ![inner, outer].every(({ lane }) => lane.allowed_types.includes("car"))) continue;
        const intervals = legalIntervals(road, section, inner, outer, note);
        if (!intervals.some(rows => rows.length)) continue;
        for (const [side, rows] of intervals.entries()) {
          const [from, to] = side === 0 ? [inner, outer] : [outer, inner];
          for (const [index, roadStations] of rows.entries()) {
            const pairs = stationPairs(section.stations, indexByStation, from, to, roadStations, geometry);
            const row = { id: `xodr-mark:${encodeURIComponent(road.id)}:${section.index}:${from.id}:${to.id}:${index}`,
              source_lane_id: from.lane.id, target_lane_id: to.lane.id,
              source_s_m: [pairs[0][0], pairs.at(-1)[0]], target_s_m: [pairs[0][1], pairs.at(-1)[1]],
              allowed_types: ["car"], source: "OpenDRIVE roadMark",
              source_road_marking: { road_id: road.id, section_index: section.index, lane_id: inner.id, road_s_m: roadStations } };
            const error = geometry.validate(row, pairs);
            if (error) note("warning", "lane_change_geometry_unsupported", error, road.id);
            else zones.push(row);
          }
        }
      }
    }
  }
  return zones.sort(compareMarkingZones);
}
