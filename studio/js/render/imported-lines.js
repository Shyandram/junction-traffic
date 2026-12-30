// Which line a real road carries between its lanes, for maps imported from OpenStreetMap. Display only.
//
// Imported lanes name their road piece, direction and index but no neighbours, so every lane used to get a solid edge on both sides.
// Here neighbours come from that record and the geometry, and the line styles from the rules of the country:
//   Taiwan, 道路交通標誌標線號誌設置規則 (K0040014): §182 lane line, white dashed 4/6 m; §167 no lane changes, double solid white,
//     near junctions; §183-1 fast/slow lanes, solid white 10 cm, a lane line near junctions (60 m); §165 double solid yellow, single along
//     each side of a median; §181 dashed yellow; §166 no overtaking near junctions, double solid yellow; §183 edge, solid white 15 cm.
//   Great Britain, Traffic Signs Manual ch. 5 (2018), mark/gap in m up to 40 mph (over 40): lane line diagram 1005 1/5 (2/7), centre
//     line 1008 2/4 (3/6), both 1004 4/2 (6/3) for at least 5 marks before signals or a give-way (table 2-3). All white.
//   United States, MUTCD part 3: §3A.04 broken line 10/30 ft; §3B.01 centre lines yellow; §3B.09 left edge of a divided road yellow.
//   Japan, 標識令 (335M50004002003) 別表第四 and 第六: 車道中央線 white, solid 15-20 cm on four lanes or more, on 5.5 m or more broken
//     (3-10 m marks, gap 1 to 2 times) otherwise; lane lines white 10-15 cm, the same marks, solid before a junction (the length is assumed).
//     Painted only: the package keeps the lane-change layout of lineRules (drawnLines of countries/jp.js).
//   Edge lines are optional on lit town roads in Britain (§2.5) and the US (§3B.10): left out up to 40 mph.
import { nearestStation, polylineLength, poseAlong } from "./geometry.js";
import { countryData, whichCountry } from "../countries/index.js";

export const SOLID_BEFORE_STOP_M = 30;   // §167 and §166 say "near a junction" and give no length: assumed, as in the sandbox
export const LANE_LINE_BEFORE_STOP_M = 60;      // §183-1
// A lane the map keeps for buses (bus-lane-marks.js paints it): a bus may use it and a car may not.
export const isBusLane = lane => lane?.allowed_types?.includes("bus") === true && !lane.allowed_types.includes("car");
const TOUCH_M = 0.6;                     // neighbouring lanes' edges lie closer than this
const MEDIAN_MAX_M = 15;                 // the other carriageway of a divided road is closer than this (assumed)
const LOCAL = new Set(["residential", "unclassified"]), UNMARKED = new Set(["service", "living_street", "track", "pedestrian"]);
export const FAST_MPS = 40 * 0.44704 + 0.1;

// The rule set of the lines: "TW" | "GB" | "US". A country with no file borrows a neighbour's layout where its paintBorrow box
// says so (Toronto, Dublin), else Taiwan's, and every line is white (yellowLines). The layout stays because the drawn-line
// lane-change zones follow it (research/drawn-lane-zones.mjs).
export const lineRules = map => whichCountry(map).paint;
// The rule set whose paint is drawn: the same, unless the country paints otherwise than the lane-change layout it shares.
export const paintRules = map => countryData(whichCountry(map).code).drawnLines ?? lineRules(map);

// Left and right neighbours of imported lanes: Map lane id -> { left, right } (lane ids).
export function importedNeighbours(lanes, geometries) {
  const out = new Map();
  const groups = Map.groupBy(lanes.filter(lane => lane.source_segment_id !== undefined && lane.source_lane_index !== undefined && geometries.has(lane.id)),
    lane => `${lane.source_segment_id}|${lane.source_direction}`);
  for (const group of groups.values()) {
    group.sort((a, b) => a.source_lane_index - b.source_lane_index);
    for (let i = 1; i < group.length; i++) {
      const [a, b] = [geometries.get(group[i - 1].id), geometries.get(group[i].id)];
      const mid = poseAlong(b.center, polylineLength(b.center) / 2), at = nearestStation(a.center, mid.position), pose = poseAlong(a.center, at.s);
      if (Math.abs(at.distance - (a.width + b.width) / 2) > TOUCH_M) continue;
      const side = Math.cos(pose.yaw) * (mid.position[1] - pose.position[1]) - Math.sin(pose.yaw) * (mid.position[0] - pose.position[0]);
      const [left, right] = side > 0 ? [group[i], group[i - 1]] : [group[i - 1], group[i]];
      out.set(left.id, { ...out.get(left.id), right: right.id });
      out.set(right.id, { ...out.get(right.id), left: left.id });
    }
  }
  return out;
}

// Metres of each lane's end that lie within `reach` of the stop line ahead, also when the last road piece is shorter than that.
export function beforeStop(lanes, stopLines, reach) {
  const byId = new Map(lanes.map(lane => [lane.id, lane])), stops = new Set((stopLines ?? []).map(stop => stop.lane_id)), done = new Map();
  const tail = lane => {
    if (done.has(lane.id)) return done.get(lane.id);
    done.set(lane.id, 0);
    let value = stops.has(lane.id) ? reach : 0;
    if (!value) for (const id of lane.successors ?? []) {
      const next = byId.get(id), [x, y] = lane.centerline_m.at(-1);
      if (!next || Math.hypot(next.centerline_m[0][0] - x, next.centerline_m[0][1] - y) > 1) continue;
      value = Math.max(value, tail(next) - polylineLength(next.centerline_m));
    }
    done.set(lane.id, Math.max(0, value));
    return done.get(lane.id);
  };
  for (const lane of lanes) tail(lane);
  return done;
}

const split = (length, tail, normal, near) => {
  const from = Math.max(0, length - tail);
  if (!(tail > 0)) return normal;
  return [...(from > 0 && normal !== "none" ? [{ style: normal, from_m: 0, to_m: from }] : []), ...(near !== "none" ? [{ style: near, from_m: from, to_m: length }] : [])];
};

// Marking of the line between a lane and its same-direction left neighbour: a style or runs along the lane.
export function laneLineMarking(rules, lane, left, tails, length) {
  const near = key => Math.max(tails[key].get(lane.id) ?? 0, tails[key].get(left.id) ?? 0);
  // Between a bus lane and a general one, that lane's own line in place of the lane line: Taiwan §174, double solid white as
  // §167 draws it (the map says nowhere that buses may leave the lane, the broken-sided form); Britain diagram 1049A, stopping
  // short of the junction (bus-lane-marks.js): the ordinary warning line from there to a stop line, none before a side road.
  const bus = isBusLane(lane) !== isBusLane(left) ? isBusLane(lane) ? lane : left : null;
  if (bus && rules === "TW") return "lane_double_solid";
  if (bus && rules === "GB") {
    const back = tails.bus?.get(bus.id) ?? 0, from = Math.max(0, length - back), style = bus.source_speed_mps > FAST_MPS - 1 ? "gb_bus_wide" : "gb_bus";
    if (!(back > 0)) return style;
    const rest = near("stop") > 0 ? [{ style: bus.source_speed_mps > FAST_MPS ? "gb_warning_fast" : "gb_warning", from_m: from, to_m: length }] : [];
    return [...(from > 0 ? [{ style, from_m: 0, to_m: from }] : []), ...rest];
  }
  if (rules === "GB") return split(length, near("stop"), lane.source_speed_mps > FAST_MPS ? "gb_lane_fast" : "gb_lane", lane.source_speed_mps > FAST_MPS ? "gb_warning_fast" : "gb_warning");
  if (rules === "US") return "us_lane";
  if (rules === "JP") return split(length, near("stop"), "jp_lane", "jp_lane_solid");
  const slow = [lane, left].map(item => !(item.allowed_types ?? ["car"]).includes("car") && (item.allowed_types ?? []).some(type => type === "motorcycle" || type === "bicycle"));
  if (slow[0] !== slow[1]) return split(length, near("slow"), "fast_slow", "lane_dashed");
  return split(length, near("stop"), "lane_dashed", "lane_double_solid");
}

// Marking of the line between a lane and the opposite lane beside it, seen from `lane`. Both directions' stop lines count.
export function centreMarking(rules, lane, other, tails, length, lanesEachWay, width) {
  const ends = [tails.stop.get(lane.id) ?? 0, tails.stop.get(other.id) ?? 0];
  const runs = (normal, near) => {
    if (!(ends[0] > 0 || ends[1] > 0) || normal === near) return normal;
    const a = Math.min(length, ends[1]), b = Math.max(a, length - ends[0]);
    return [[near, 0, a], [normal, a, b], [near, b, length]].filter(([style, from, to]) => to - from > 0.01 && style !== "none").map(([style, from_m, to_m]) => ({ style, from_m, to_m }));
  };
  if (UNMARKED.has(lane.source_highway)) return "none";
  if (rules === "GB") return width < 5.5 ? "none" : lane.source_speed_mps > FAST_MPS ? runs("gb_centre_fast", "gb_warning_fast") : runs("gb_centre", "gb_warning");
  if (rules === "US") return LOCAL.has(lane.source_highway) ? "none" : "centre_double";
  if (rules === "JP") return !LOCAL.has(lane.source_highway) || lanesEachWay > 1 ? "jp_centre" : width >= 5.5 ? "jp_centre_dashed" : "none";
  if (!LOCAL.has(lane.source_highway) || lanesEachWay > 1) return "centre_double";
  return runs(width >= 6 ? "centre_dashed" : "none", width >= 6 ? "centre_double" : "none");
}

// Marking of an outer edge. `median`: the other carriageway of the same road lies beyond it.
export function edgeMarking(rules, lane, median) {
  if (UNMARKED.has(lane.source_highway)) return "none";
  if (rules === "GB") return lane.source_speed_mps > FAST_MPS ? "edge" : "none";
  if (median) return rules === "JP" ? "edge" : "median_solid";
  return rules === "US" && !(lane.source_speed_mps > FAST_MPS) ? "none" : "edge";
}

// Ids of the innermost lanes of divided roads: an opposite one-way lane of the same road runs beyond their inner edge.
export function medianLanes(lanes, neighbours, geometries, inner) {
  const directions = new Map();
  for (const lane of lanes) directions.set(lane.source_segment_id, (directions.get(lane.source_segment_id) ?? new Set()).add(lane.source_direction));
  const outer = lanes.filter(lane => lane.source_segment_id !== undefined && geometries.has(lane.id) && directions.get(lane.source_segment_id).size === 1 && !neighbours.get(lane.id)?.[inner]);
  const box = new Map(outer.map(lane => { const c = geometries.get(lane.id).center, xs = c.map(p => p[0]), ys = c.map(p => p[1]); return [lane.id, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]]; }));
  const found = new Set();
  for (const lane of outer) {
    const { center, width } = geometries.get(lane.id), mid = poseAlong(center, polylineLength(center) / 2), sign = inner === "left" ? 1 : -1, a = box.get(lane.id);
    for (const other of outer) {
      if (other === lane || (lane.source_name ?? "") !== (other.source_name ?? "") || lane.source_highway !== other.source_highway) continue;
      const b = box.get(other.id), reach = MEDIAN_MAX_M + 8;
      if (b[0] > a[2] + reach || b[2] < a[0] - reach || b[1] > a[3] + reach || b[3] < a[1] - reach) continue;
      const line = geometries.get(other.id).center, near = nearestStation(line, mid.position), pose = poseAlong(line, near.s);
      if (near.distance - width > MEDIAN_MAX_M || Math.cos(pose.yaw - mid.yaw) > -0.9) continue;
      const side = Math.cos(mid.yaw) * (pose.position[1] - mid.position[1]) - Math.sin(mid.yaw) * (pose.position[0] - mid.position[0]);
      if (side * sign > width / 2) { found.add(lane.id); break; }
    }
  }
  return found;
}

