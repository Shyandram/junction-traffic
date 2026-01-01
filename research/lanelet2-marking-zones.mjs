import { compareMarkingZones, createMarkingZoneCompiler } from "./map-marking-zones.mjs";

const paintTypes = new Set(["line_thin", "line_thick"]);
const paintDirections = new Map([["dashed", ["left", "right"]], ["dashed_solid", ["right"]], ["solid_dashed", ["left"]],
  ["solid", []], ["solid_solid", []]]);
const toggle = new Set(["yes", "no"]);
const supportedKeys = new Set(["lane_change", "lane_change:left", "lane_change:right"]);
const STATION_TOLERANCE_M = 1e-7;
const SEAM_CLEARANCE_M = 0.05;

function directionsOf(tags) {
  const { type, subtype, color = "white", temporary = "no", lane_change: override,
    "lane_change:left": left, "lane_change:right": right } = tags;
  if (color !== "white" || temporary !== "no" || !paintTypes.has(type) ||
      Object.keys(tags).some(key => key.startsWith("lane_change:") && !supportedKeys.has(key))) return null;
  if (override !== undefined) {
    if (!toggle.has(override) || left !== undefined || right !== undefined) return null;
    return override === "yes" ? ["left", "right"] : [];
  }
  if (left !== undefined || right !== undefined) {
    if (!toggle.has(left) || !toggle.has(right)) return null;
    return [left === "yes" && "left", right === "yes" && "right"].filter(Boolean);
  }
  return paintDirections.get(subtype) ?? null;
}

function closestFraction(point, center, fractions) {
  let bestDistance = Infinity, fraction = null, tied = false;
  for (let i = 1; i < center.length; i++) {
    const [x, y] = center[i - 1];
    const east = center[i][0] - x, north = center[i][1] - y;
    const dx = point[0] - x, dy = point[1] - y;
    const t = Math.min(1, Math.max(0, (dx * east + dy * north) / (east ** 2 + north ** 2)));
    const distance = (dx - t * east) ** 2 + (dy - t * north) ** 2;
    const candidate = fractions[i - 1] + t * (fractions[i] - fractions[i - 1]);
    if (distance < bestDistance - 1e-8) {
      bestDistance = distance;
      fraction = candidate;
      tied = false;
    } else if (Math.abs(distance - bestDistance) <= 1e-8 && Math.abs(candidate - fraction) > 1e-9) tied = true;
  }
  return tied ? null : fraction;
}

function stationTable(strip, geometry) {
  const { lane, centerline, fractions } = strip;
  const keys = lane.centerline_m === centerline ? fractions : [0, ...lane.centerline_m.slice(1, -1)
    .map(point => closestFraction(point, centerline, fractions)), 1];
  if (!keys.every((value, i) => Number.isFinite(value) && (i === 0 || value > keys[i - 1]))) return null;
  const lengths = geometry.arcLengths(lane.id);
  if (keys.length !== lengths.length) return null;
  let index = 0;
  return { keys, at(fraction) {
    while (index + 1 < keys.length - 1 && fraction > keys[index + 1]) index++;
    if (fraction === keys[index + 1]) return lengths[index + 1];
    const t = (fraction - keys[index]) / (keys[index + 1] - keys[index]);
    return lengths[index] + t * (lengths[index + 1] - lengths[index]);
  } };
}

function clearancePoint(pairs, clearance) {
  if (clearance === 0) return pairs[0];
  const index = pairs.findIndex(pair => pair.every(station => station >= clearance));
  if (index < 1) return null;
  const before = pairs[index - 1], after = pairs[index];
  const fraction = Math.max(...before.map((value, axis) => (clearance - value) / (after[axis] - value)));
  return before.map((value, axis) => value + fraction * (after[axis] - value));
}

function pairedStations(first, second, startClearance, endClearance) {
  const fractions = [...new Set([...first.keys, ...second.keys])].sort((a, b) => a - b);
  const pairs = fractions.map(f => [first.at(f), second.at(f)]);
  const lengths = pairs.at(-1);
  const start = clearancePoint(pairs, startClearance);
  const reverse = pairs.toReversed().map(pair => lengths.map((length, axis) => length - pair[axis]));
  const fromEnd = clearancePoint(reverse, endClearance);
  const end = fromEnd && lengths.map((length, axis) => length - fromEnd[axis]);
  if (!start || !end || end.some((value, axis) => value - start[axis] <= STATION_TOLERANCE_M)) return null;
  const kept = [start];
  for (const pair of pairs.slice(1, -1)) {
    if (pair.every((value, axis) => value - kept.at(-1)[axis] > STATION_TOLERANCE_M &&
        end[axis] - value > STATION_TOLERANCE_M)) kept.push(pair);
  }
  return [...kept, end];
}

export function deriveLanelet2MarkingZones(map, lanelets, diagnose) {
  if (!map.import_metadata.controls_resolved) return [];
  const byWay = new Map();
  for (const strip of lanelets) {
    for (const side of ["left", "right"]) {
      const way = strip.lane.source.boundary_way_ids[side];
      if (!byWay.has(way)) byWay.set(way, []);
      byWay.get(way).push({ side, strip });
    }
  }
  const result = [];
  const geometry = createMarkingZoneCompiler(map);
  const withPredecessor = new Set(map.lanes.flatMap(lane => lane.successors));
  for (const [wayId, references] of byWay) {
    const note = (code, message) => diagnose("warning", code, message, { way_id: wayId });
    if (references.length > 2) {
      note("lanelet2_lane_change_boundary_ambiguous", `Lanelet2 boundary ${wayId} has more than two users`);
      continue;
    }
    if (references.length !== 2) continue;
    const [a, b] = references;
    const reversed = Boolean(a.strip[a.side].reversed);
    if (a.side === b.side || reversed !== Boolean(b.strip[b.side].reversed) ||
        !references.every(({ strip }) => strip.lane.allowed_types.includes("car"))) continue;
    const tags = a.strip.lane.source.boundary_tags[a.side];
    const permissions = directionsOf(tags);
    if (permissions === null) {
      note("lanelet2_lane_change_marking_unresolved", `Lanelet2 boundary ${wayId} has no supported static marking permission`);
      continue;
    }
    if (!permissions.length) continue;
    const first = stationTable(a.strip, geometry), second = stationTable(b.strip, geometry);
    if (!first || !second) {
      note("lane_change_geometry_unsupported", `Cannot reconcile the centerline stations at Lanelet2 boundary ${wayId}`);
      continue;
    }
    const hasPredecessor = references.some(({ strip }) => withPredecessor.has(strip.lane.id));
    const hasSuccessor = references.some(({ strip }) => strip.lane.successors.length > 0);
    // Keep the maneuver inside the lanelet where this boundary applies, clear of linked seams.
    const pairs = pairedStations(first, second, hasPredecessor ? SEAM_CLEARANCE_M : 0, hasSuccessor ? SEAM_CLEARANCE_M : 0);
    if (!pairs) {
      note("lane_change_geometry_unsupported", `No interval between the seams at Lanelet2 boundary ${wayId}`);
      continue;
    }
    for (const [from, to, index] of [[a, b, 0], [b, a, 1]]) {
      const direction = reversed ? to.side : from.side;
      if (!permissions.includes(direction)) continue;
      const fromId = from.strip.lane.id, toId = to.strip.lane.id;
      const aligned = index === 0 ? pairs : pairs.map(([x, y]) => [y, x]);
      const row = { id: `lanelet2-mark:${wayId}:${fromId}:${toId}`, source_lane_id: fromId, target_lane_id: toId,
        source_s_m: [aligned[0][0], aligned.at(-1)[0]], target_s_m: [aligned[0][1], aligned.at(-1)[1]], allowed_types: ["car"], source: "Lanelet2 boundary",
        source_road_marking: { format: "lanelet2", way_id: wayId, ...(tags.subtype && { subtype: tags.subtype }), boundary_reversed: reversed } };
      const error = geometry.validate(row, aligned);
      if (error) note("lane_change_geometry_unsupported", error);
      else result.push(row);
    }
  }
  return result.sort(compareMarkingZones);
}
