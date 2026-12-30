// Per place: the lane-change zones background cars get with laneChangeZones: "drawn-lines", and what they could be used for in
// the demand of one seed. Descriptive only.
//   node research/lane-zone-count.mjs SNAPSHOT_DIR [CASE ...]
import { corridorPackageFiles } from "./corridor-package.mjs";
import { importedNeighbours } from "../studio/js/render/imported-lines.js";
import { laneGeometry } from "../studio/js/render/scene-builder.js";
import { createLaneNetwork } from "./road-map.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { caseInput } from "./site-demand-case.mjs";

const PLACES_11 = ["hsinchu", "place-a05", "taipei", "cishan", "place-london-hammersmith", "place-london-bloomsbury",
  "place-oxford-the-plain", "stalbans", "place-chicago-pilsen", "oakpark", "place-bridge-tunnel"];
const [snapshots, ...chosen] = process.argv.slice(2);
for (const id of chosen.length ? chosen : PLACES_11) {
  const { bytes, area, place, settings } = await caseInput(id, "normal", snapshots);
  const plan = planSiteScenario(bytes, area, { ...settings, laneChangeZones: "drawn-lines" });
  const scenario = createApproximateSiteScenario(plan, { seed: 1, mixPlace: place });
  const map = JSON.parse(corridorPackageFiles(scenario)[0][1]);
  const zones = (map.lane_change_zones ?? []).filter(zone => zone.drawn_line);
  const fromTags = (map.lane_change_zones ?? []).length - zones.length;
  const geometries = new Map(map.lanes.map(lane => [lane.id, laneGeometry(lane)]).filter(([, geometry]) => geometry));
  const beside = [...importedNeighbours(map.lanes.filter(lane => geometries.has(lane.id)), geometries)].filter(([, row]) => row.left);
  const carBeside = beside.filter(([left, row]) => [left, row.left].every(id => map.lanes.find(lane => lane.id === id).allowed_types.includes("car"))).length;
  const metres = zones.reduce((sum, zone) => sum + zone.source_s_m[1] - zone.source_s_m[0], 0);
  const network = createLaneNetwork(map);
  const sources = Map.groupBy(zones, zone => zone.source_lane_id);
  const cars = scenario.arrivals.filter(row => row.type === "car");
  const pathOf = row => row.route_lane_ids ?? network.findRoute(row.start_lane_id, row.end_lane_id, "car") ?? [];
  // Cars whose route runs along a zone and could keep their way out from the other lane: the ones who could pass there.
  const could = cars.filter(row => pathOf(row).some(lane => (sources.get(lane) ?? []).some(zone =>
    network.findRoute(zone.target_lane_id, row.end_lane_id, "car", { excludedLanes: new Set([lane]) })))).length;
  // Cars of the demand whose way out no successor path reaches: they would need a change.
  const need = scenario.arrivals.filter(row => !network.findRoute(row.start_lane_id, row.end_lane_id, row.type)).length;
  // Entry road -> exit road pairs that no lane of the entry road reaches by successors, but one change or more would join.
  const led = new Set(map.lanes.flatMap(lane => lane.successors));
  const road = lane => `${lane.source_way_id}:${lane.source_direction}`;
  const car = map.lanes.filter(lane => lane.allowed_types.includes("car"));
  const byId = new Map(car.map(lane => [lane.id, lane]));
  const reach = (starts, changes) => {
    const seen = new Set(starts), queue = [...starts];
    while (queue.length) {
      const id = queue.pop();
      const next = [...byId.get(id).successors, ...(changes ? (sources.get(id) ?? []).map(zone => zone.target_lane_id) : [])];
      for (const to of next) if (byId.has(to) && !seen.has(to)) { seen.add(to); queue.push(to); }
    }
    return seen;
  };
  const exits = car.filter(lane => !lane.successors.length);
  let only = 0, joined = 0;
  for (const lanes of Map.groupBy(car.filter(lane => !led.has(lane.id)), road).values()) {
    const plain = reach(lanes.map(lane => lane.id), false), changed = reach(lanes.map(lane => lane.id), true);
    for (const out of Map.groupBy(exits, road).values()) {
      if (out.some(lane => plain.has(lane.id))) joined++;
      else if (out.some(lane => changed.has(lane.id))) only++;
    }
  }
  console.log(JSON.stringify({ place: id, lanes: map.lanes.length, side_by_side_car_pairs: carBeside, zones: zones.length,
    from_tags: fromTags, zone_m: Math.round(metres), cars: cars.length, cars_passing_a_zone_keeping_exit: could,
    arrivals_needing_a_change: need, road_pairs_joined: joined, road_pairs_only_with_a_change: only }));
}
