// The core takes no car onto a lane shorter than itself at a place with signal groups (native/core/world/scenario.cpp). This is
// its test: the first segment of the route, which is the whole entry lane, in three dimensions.
import { createLaneNetwork } from "../research/road-map.mjs";
import { CAR } from "../research/site-stop-clearance.mjs";

const length = line => line.slice(1).reduce((sum, [x, y, z = 0], i) => sum + Math.hypot(x - line[i][0], y - line[i][1], z - (line[i][2] ?? 0)), 0);

export const enterable = (map, lane) => !map.signal_groups?.length || length(lane.centerline_m) >= CAR.length;

// A parking aisle or a driveway ends among the buildings, and a car appearing there reads as a road that starts from nothing
// (seen at Hsinchu). They stay as exits, and are offered as entries only where there is nothing else.
export function streetEntries(entries, lanes, wayTags) {
  const streets = entries.filter(id => !["parking_aisle", "driveway"].includes(wayTags.get(lanes.get(id).source_way_id)?.service));
  return streets.length ? streets : entries;
}

const COMPASS = ["東", "東北", "北", "西北", "西", "西南", "南", "東南"];
// Which of eight compass directions [x east, y north] points in, 0 = east, counting towards north.
const octant = (x, y) => (Math.round(Math.atan2(y, x) / (Math.PI / 4)) + 8) % 8;
// The side of the place (its centre is the origin) a lane's outer end is on.
const outer = (map, id, exit) => {
  const line = map.lanes.find(lane => lane.id === id).centerline_m;
  return exit ? line.at(-1) : line[0];
};
const movementsOf = map => new Set((map.movements ?? []).map(row => `${row.incoming_lane_id}>${row.outgoing_lane_id}`));

// The entries and exits as a driver reads them. names: OSM way id (text) -> road name. zones: every lane-change zone open to the
// driven car. Returns { entries, exits, changes: { entry: [exits on the way to which a lane change is possible] } }; a row is
// { id, point, side, label }.
export function describeEnds(map, names, { entries, exits, reach }, zones = [], network = createLaneNetwork(map)) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const rows = (ids, exit) => {
    const out = ids.map(id => {
      const line = lanes.get(id).centerline_m, point = exit ? line.at(-1) : line[0];
      const [a, b] = exit ? line.slice(-2) : line.slice(0, 2);
      const side = octant(point[0], point[1]), heading = COMPASS[octant(b[0] - a[0], b[1] - a[1])];
      const name = names.get(String(lanes.get(id).source_way_id));
      const label = name ? `${name}（${exit ? `往${COMPASS[side]}側離開` : `${COMPASS[side]}側進來`}）` : `${COMPASS[side]}側無名道路，往${heading}`;
      return { id, point: [point[0], point[1], point[2] ?? 0], side, label };
    });
    const total = new Map(), seen = new Map();
    for (const row of out) total.set(row.label, (total.get(row.label) ?? 0) + 1);
    for (const row of out) {
      if (total.get(row.label) < 2) continue;
      seen.set(row.label, (seen.get(row.label) ?? 0) + 1);
      row.label += `${row.label.endsWith("）") ? "" : "・"}第 ${seen.get(row.label)} 車道`;
    }
    return out;
  };
  const changes = {};
  for (const entry of entries) {
    const open = (reach?.[entry] ?? exits.filter(exit => network.findRoute(entry, exit, "car"))).filter(exit => {
      const path = network.findRoute(entry, exit, "car");
      return path && zones.some(zone => path.includes(zone.source_lane_id) &&
        network.findRoute(zone.target_lane_id, exit, "car", { excludedLanes: new Set([zone.source_lane_id]) }));
    });
    if (open.length) changes[entry] = open;
  }
  return { entries: rows(entries, false), exits: rows(exits, true), changes };
}

// The way the form starts with: through a junction, past the middle of the place and out on the far side, the shortest such;
// failing that the farthest round from where it came in (ASSUMED as what one would want to drive first).
const MIDDLE_M = 30; // ASSUMED
export function crossingPair(map, entries, reach, network = createLaneNetwork(map)) {
  const movements = movementsOf(map);
  const lines = new Map(map.lanes.map(lane => [lane.id, lane.centerline_m]));
  const lengths = new Map(map.lanes.map(lane => [lane.id, length(lane.centerline_m)]));
  let best = null;
  for (const entry of entries) {
    for (const exit of reach[entry] ?? []) {
      const path = network.findRoute(entry, exit, "car");
      if (!path) continue;
      const [a, b] = [outer(map, entry, false), outer(map, exit, true)];
      const turn = octant(a[0], a[1]) - octant(b[0], b[1]);
      const apart = Math.min(Math.abs(turn), 8 - Math.abs(turn));
      const middle = path.some(id => lines.get(id).some(([x, y]) => Math.hypot(x, y) <= MIDDLE_M));
      // The shortest such way: a longer one winds about.
      const rank = [path.some((id, i) => i && movements.has(`${path[i - 1]}>${id}`)) || !movements.size ? 1 : 0, middle ? 1 : 0,
        Math.min(apart, 3), -path.reduce((sum, id) => sum + lengths.get(id), 0)];
      const better = !best || rank.findIndex((value, i) => value !== best.rank[i]) >= 0 &&
        rank[rank.findIndex((value, i) => value !== best.rank[i])] > best.rank[rank.findIndex((value, i) => value !== best.rank[i])];
      if (better) best = { entry, exit, rank };
    }
  }
  return best && { entry: best.entry, exit: best.exit };
}
