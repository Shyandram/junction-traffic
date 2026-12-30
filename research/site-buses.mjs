// City buses through an imported junction (setting buses: "timetable", off unless asked for; needs a demand level). Each route and
// direction arrives at its weekday rate for the hour of the run, evenly spaced, the seed moving only its phase. Buses do not stop
// in the area. A counted road already holds the buses among its vehicles, so as many cars are taken out of it again.
import { existsSync, readFileSync } from "node:fs";
import { compileRoutes } from "./route-geometry.mjs";
import { createLaneNetwork } from "./road-map.mjs";

export const BUS_MODES = ["timetable"];
// Data, not code, and not for the public export: research/fixtures is default-deny there.
const DATA = new URL("./fixtures/demand-counts/taipei-bus-routes.json", import.meta.url);
const NEAR_M = 100; // the data belongs to the junction it names (ASSUMED radius)
const BUS_M = 12; // the core's bus is 11.98 m (native/core/world/profile.h) and is not put on a first lane shorter than itself

export function loadBusData(file = DATA) {
  if (!existsSync(file)) throw new Error("The bus timetable file is not part of this copy of the program");
  return JSON.parse(readFileSync(file, "utf8"));
}

const HEADING = { E: 0, N: 90, W: 180, S: 270 };
const turned = (from, to) => ((to - from + 540) % 360) - 180; // degrees, left positive
const headingOf = ([ax, ay], [bx, by]) => Math.atan2(by - ay, bx - ax) * 180 / Math.PI;
export const turnClass = (from, to) => { const turn = turned(from, to); return Math.abs(turn) <= 45 ? "through" : turn > 0 ? "left" : "right"; };

// A lane a bus may use besides those the map keeps for it: an ordinary road carries a bus unless a sign says not (道路交通安全規則第98條
// keeps large vehicles to their lanes but bars them from no road), and the map's tags say where one does.
function open(lane, tags) {
  if (lane.allowed_types.includes("bus")) return true;
  if (!lane.allowed_types.includes("car") || lane.source_highway === "service") return false;
  const direction = lane.source_direction;
  return (tags[`bus:${direction}`] ?? tags.bus ?? tags[`psv:${direction}`] ?? tags.psv) !== "no";
}

/** The lanes each bus route takes through the area, without changing lanes: `{ map, routes, left_out }`. `map` is the one given with
 *  "bus" added to the lanes of those routes that did not admit one, and to nothing else. A route with no such lanes is left out. */
// `bus`: the largest bus of the package's closed_loop.vehicle_variants (vehicle-variants.mjs largestOfClass); none: the core's.
export function planBuses(map, ways, data, project, bus) {
  const busLength = Math.max(BUS_M, bus?.length ?? 0);
  const [lon, lat] = data.junction;
  const [x, y] = project({ lat, lon });
  if (Math.hypot(x, y) > NEAR_M) throw new Error("No bus timetable for this place");
  const tagsOf = lane => ways.get(lane.source_way_id) ?? {};
  const widened = { ...map, lanes: map.lanes.map(lane => open(lane, tagsOf(lane)) && !lane.allowed_types.includes("bus") ?
    { ...lane, allowed_types: [...lane.allowed_types, "bus"] } : lane) };
  const network = createLaneNetwork(widened), compile = compileRoutes(widened);
  const byId = new Map(widened.lanes.map(lane => [lane.id, lane]));
  const nodeOf = new Map(widened.movements.map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move.source_node_id]));
  const fed = new Set(widened.lanes.flatMap(lane => lane.successors));
  const onRoad = (lane, { road, dir }, end) => {
    const line = lane.centerline_m, [from, to] = end ? line.slice(-2) : line;
    return tagsOf(lane).name?.startsWith(road) && Math.abs(turned(headingOf(from, to), HEADING[dir])) <= 45;
  };
  const busOnly = lane => !lane.allowed_types.includes("car");
  const routes = [], left_out = [], used = new Set();
  for (const row of data.routes) {
    const out = why => left_out.push({ name: row.name, go_back: row.go_back, why, per_hour: row.per_hour });
    if (!row.per_hour.some(rate => rate > 0)) { out("no timetable"); continue; }
    const starts = widened.lanes.filter(lane => !fed.has(lane.id) && lane.allowed_types.includes("bus") && onRoad(lane, row.from, false));
    const ends = widened.lanes.filter(lane => !lane.successors.length && lane.allowed_types.includes("bus") && onRoad(lane, row.to, true));
    if (!starts.length || !ends.length) { out(`no ${starts.length ? "exit" : "entry"} lane on ${(starts.length ? row.to : row.from).road}`); continue; }
    const turn = turnClass(HEADING[row.from.dir], HEADING[row.to.dir]);
    // Lower is better: through and left turns keep to a lane kept for buses; else a left turn takes the innermost lane, the others
    // the kerb lane. 第98條第1項第1款: with three lanes or more a large vehicle stays out of the inner one except to turn left.
    const rank = (lane, lanes) => {
      const general = lanes.filter(other => !busOnly(other) && other.source_segment_id === lane.source_segment_id &&
        other.source_direction === lane.source_direction).map(other => other.source_lane_index).sort((a, b) => a - b);
      if (turn !== "right" && busOnly(lane)) return 0;
      if (turn !== "left" && general.length >= 3 && lane.source_lane_index === general[0]) return null;
      return turn === "left" ? 1 + lane.source_lane_index : 100 - lane.source_lane_index;
    };
    let best;
    for (const start of starts) for (const end of ends) {
      const first = rank(start, widened.lanes), last = rank(end, widened.lanes);
      if (first === null || last === null) continue;
      const lanes = network.findRoute(start.id, end.id, "bus");
      if (!lanes || compile(lanes).length < 30) continue;
      const nodes = lanes.map((id, i) => nodeOf.get(`${id}>${lanes[i + 1]}`)).filter(node => node !== undefined);
      if (new Set(nodes).size !== nodes.length) continue;
      const score = first * 1000 + last;
      if (!best || score < best.score) best = { score, lanes };
    }
    if (!best) { out("no way through without changing lanes"); continue; }
    best.lanes.forEach(id => used.add(id));
    // It is put on the first lane long enough to hold it; `entry` is the lane at the edge, whose road's count it belongs to.
    const [entry] = best.lanes;
    while (best.lanes.length > 1 && compile(best.lanes.slice(0, 1)).length < busLength) best.lanes.shift();
    routes.push({ id: row.id, go_back: row.go_back, name: row.name, per_hour: row.per_hour, turn, from: row.from, to: row.to, entry, lanes: best.lanes,
      desired_from: best.lanes.map(id => byId.get(id)) });
  }
  return { map: { ...map, lanes: map.lanes.map(lane => used.has(lane.id) && !lane.allowed_types.includes("bus") ?
    { ...lane, allowed_types: [...lane.allowed_types, "bus"] } : lane) }, routes, left_out };
}

/** The bus arrivals over `ticks` ticks (10 a second) at clock hour `hour`; `phase(key)` draws once in 0 to 1. */
export function busArrivals(routes, { hour, ticks, phase, desiredMps }) {
  const arrivals = [];
  for (const route of routes) {
    const rate = route.per_hour[hour];
    if (!(rate > 0)) continue;
    const headway = 36000 / rate, first = phase(`${route.id}:${route.go_back}`) * headway;
    const desired_mps = desiredMps(route.desired_from);
    for (let n = 0; ; n += 1) {
      const tick = Math.max(1, Math.round(first + n * headway));
      if (tick > ticks) break;
      arrivals.push({ id: `site-bus-${route.id}-${route.go_back}-${n + 1}`, tick, type: "bus", start_lane_id: route.lanes[0],
        end_lane_id: route.lanes.at(-1), desired_mps, entry_speed_mps: desired_mps, route_lane_ids: route.lanes });
    }
  }
  return arrivals;
}

/** How many vehicles an hour to take out of each turn of a counted entry, because the buses put in stand for them.
 *  `counted`: the count's own buses in the bus lane by turn (vehicles in the counted hour), where it has that column; `inserted`:
 *  the buses an hour put in on this entry by turn; `scale`: the run's volume over the counted one; `large`: large vehicles counted. */
export function replacedByBuses({ counted, inserted, scale, large }) {
  if (counted) return { left: (counted.left ?? 0) * scale, through: (counted.through ?? 0) * scale, right: (counted.right ?? 0) * scale };
  const total = inserted.left + inserted.through + inserted.right;
  const share = total > 0 ? Math.min(1, (large ?? 0) * scale / total) : 0;
  return { left: inserted.left * share, through: inserted.through * share, right: inserted.right * share };
}
