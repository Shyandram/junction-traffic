import { createHash } from "node:crypto";
import { driverSpread } from "./site-driver-spread.mjs";
import { CENTRE_WAIT_BASIS, LEFT_WAIT_BASIS, centreWaitBoxes, leftWaitBoxes } from "./site-left-wait.mjs";
import { simulationSource } from "./site-overpass.mjs";
import { open } from "node:fs/promises";

import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { vehicleBodies, withBodyVariants } from "./vehicle-bodies.mjs";
import { countryOf } from "../studio/js/render/signal-styles.js";
import { countryData } from "../studio/js/countries/index.js";
import { wreckClearanceBlock } from "./wreck-clearance.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { parseSiteCrossSections } from "./site-cross-sections.mjs";
import { parseSiteVerticalProfiles, placeVerticalProfiles } from "./site-vertical-profiles.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { keepSnapshotText } from "./map-core.mjs";
import { drivingSideFor } from "./driving-side.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { compilePedestrianNetwork } from "./pedestrian-network.mjs";
import { WALKER_CROWD, WALKER_RATES, siteWalkerTrips } from "./site-walkers.mjs";
import { drawnCarriageway, kerbQueues } from "./site-walk-kerbs.mjs";
import { PARALLEL_WALK, TURNER_TAIL_S, addMovementWaits, greenTogether, walkRun, queueBackM } from "./site-walk-phases.mjs";
import { roadLength, siteExtent } from "./site-geometry.mjs";
import { createSiteTunnelShelter } from "./site-tunnel-weather.mjs";
import { defaultClock, routingMap, validateTurnCalendarClock } from "./site-turn-calendar.mjs";
import { BUS_MODES, loadBusData, planBuses } from "./site-buses.mjs";
import { countedHour, DEMAND_DURATION_S, DEMAND_LEVELS, DEMAND_WARMUP_S, drawDemand, planDemand, routeDesiredMps } from "./site-demand.mjs";
import { createSiteCrash, findSiteCrashPlacements } from "./site-crash.mjs";
import { publishedJunction } from "./site-signal-published.mjs";
import { MOTORCYCLE_PCU, planJunction, signalStages, splitJunction } from "./site-signal-timing.mjs";
import { expandSignalCycles } from "./signal-timeline.mjs";
import { mixRecord, resolveVehicleMix } from "../studio/js/vehicle-mix.js";
import { signalTimingFor } from "../studio/js/country-coarse.js";
import { junctionRules } from "./site-junction-rules.mjs";
import { TURN_SPEED } from "./site-turn-speed.mjs";
import { backgroundLaneZones } from "./drawn-lane-zones.mjs";
import { corridorPackageFiles } from "./corridor-package.mjs";

const STEP_NS = 100_000_000;
const GREEN_TICKS = 180;
const CLEARANCE_TICKS = 30;
const WALK_START_TICKS = 70;
const WALK_CLEARANCE_MPS = 1;
const STEP_HZ = 1e9 / STEP_NS;
// A vehicle still able to drive after a contact that can have hurt nobody is moved off the road (道路交通事故處理辦法 art. 3 para. 1
// item 4 and para. 2; 道路交通管理處罰條例 art. 62 para. 2). The law gives no time: 300 s is ASSUMED (the one measured figure found,
// a mean of about 5 min, is for disabled vehicles on a Californian freeway, another case).
const MINOR_CONTACT_CLEARANCE = { after_ticks: 300 * STEP_HZ };
// A vehicle that cannot stop when the light turns yellow goes through, without a violation: the JS engine's rule R25, approved by the user for the C++ core
// 2026-12-23 (yellow_decision.h).
const CLOSED_LOOP = { model: "lane-following-v1", minor_contact_clearance: MINOR_CONTACT_CLEARANCE,
  behaviour: { yellow_decision: { model: "cannot-stop-goes-v1" } } };
export const SITE_TRAFFIC_PROFILES = {
  single: { routes: 1, trips: 12, spacing: [35, 31] },
  mixed: { routes: 6, trips: 24, spacing: [35, 31] },
  peak: { routes: 6, trips: 48, spacing: [13, 15] },
  closure: { routes: 6, trips: 24, spacing: [35, 31], closureTicks: 300 },
  crash: { routes: 6, trips: 24, spacing: [35, 31], crashTicks: 300 },
};
export const SITE_TRAFFIC_LIMITS = {
  trips: { min: 1, max: 64 },
  vehiclesPerHour: { min: 120, max: 7200 },
  motorcyclePercent: { min: 0, max: 100 },
  clearanceSeconds: { min: 10, max: 300 },
  durationSeconds: { min: 1, max: 3600 },
  crashKmh: { min: 10, max: 36 },
};

export async function readSiteSnapshot(path) {
  const source = await open(path, "r");
  try {
    const stat = await source.stat();
    requireValid(stat.isFile() && stat.size <= 64 * 1024 * 1024, "Expected a local OSM JSON snapshot up to 64 MiB");
    return await source.readFile();
  } finally {
    await source.close();
  }
}

function readSnapshot(bytes) {
  const whole = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), source = simulationSource(whole);
  return source === whole ? keepSnapshotText(source, bytes) : source;
}

function distanceFromCenter(points) {
  let closest = Infinity;
  for (const [index, [x, y]] of points.entries()) {
    const [rightX, rightY] = points[index + 1] ?? [x, y];
    const dx = rightX - x, dy = rightY - y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared > 0 ? Math.max(0, Math.min(1, -(x * dx + y * dy) / lengthSquared)) : 0;
    closest = Math.min(closest, Math.hypot(x + t * dx, y + t * dy));
  }
  return closest;
}

function portalRank(lane, end, half, extent) {
  const [x, y] = end ? lane.centerline_m.at(-1) : lane.centerline_m[0];
  if (!extent) return Math.abs(half - Math.max(Math.abs(x), Math.abs(y)));
  const [[west, south], [east, north]] = extent;
  return Math.abs(Math.min(x - west, east - x, y - south, north - y));
}

// Whether a car put at the start of `lane` would stand in the path of traffic going the same way on another lane: the lane leaves that
// path within a car's length (the lane added to the ring of Oxford's The Plain, beside the exit that turns off at the same node). Nothing
// leads into it, so it is not a place where trips come from. 1.8 m: two cars with centres closer than a car's width touch.
function startsInTraffic(lane, lanes) {
  const along = (points, step) => points.slice(1).flatMap((end, i) => {
    const start = points[i], length = Math.hypot(end[0] - start[0], end[1] - start[1]), count = Math.max(1, Math.ceil(length / step));
    return Array.from({ length: count }, (_, k) => ({ x: start[0] + (end[0] - start[0]) * k / count, y: start[1] + (end[1] - start[1]) * k / count,
      z: start[2] ?? 0, dx: (end[0] - start[0]) / (length || 1), dy: (end[1] - start[1]) / (length || 1), travel: length / count }));
  });
  let travelled = 0;
  const front = along(lane.centerline_m, 0.5).filter(point => (travelled += point.travel) <= 4.6);
  // Only lanes that come near it at all; the 2 m are more than the 1.8 asked for.
  const near = axis => [Math.min(...front.map(point => point[axis])) - 2, Math.max(...front.map(point => point[axis])) + 2];
  const [x, y] = [near("x"), near("y")], outside = (points, axis, [from, to]) => points.every(p => p[axis] < from) || points.every(p => p[axis] > to);
  const others = lanes.filter(other => other.id !== lane.id && !outside(other.centerline_m, 0, x) && !outside(other.centerline_m, 1, y))
    .flatMap(other => along(other.centerline_m, 0.5));
  return front.some(a => others.some(b => Math.hypot(a.x - b.x, a.y - b.y) < 1.8 && Math.abs(a.z - b.z) < 2 && a.dx * b.dx + a.dy * b.dy > 0));
}

function turnCost(road, next) {
  const [a, b] = road.centerline_m.slice(-2);
  const [c, d] = next.centerline_m;
  const difference = Math.atan2(d[1] - c[1], d[0] - c[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
  return Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference)));
}

function companionRoute(network, lanes, byId, car) {
  const carIds = car.map(lane => lane.id);
  if (network.allowsRoute(carIds, "motorcycle")) return carIds;
  const sameRoadSegment = (a, b) => a.source_segment_id === b.source_segment_id && a.source_direction === b.source_direction;
  const riders = lanes.filter(lane => lane.allowed_types.includes("motorcycle"));
  const starts = riders.filter(lane => sameRoadSegment(lane, car[0]));
  const exits = riders.filter(lane => sameRoadSegment(lane, car.at(-1)));
  for (const start of starts) {
    for (const end of exits) {
      const ids = network.findRoute(start.id, end.id, "motorcycle");
      if (ids?.length === car.length && ids.every((id, i) => sameRoadSegment(byId.get(id), car[i]))) return ids;
    }
  }
  return null;
}

function selectRoutes(map, endpoints, limit) {
  const network = createLaneNetwork(map);
  const compile = compileRoutes(map);
  const { lanes, import_metadata } = map;
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const shared = new Map(map.movements.filter(move => move.source_osm_way_id !== undefined)
    .map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move]));
  const usable = lanes.filter(lane => lane.allowed_types.includes("car"));
  const hasPredecessor = new Set(usable.flatMap(lane => lane.successors));
  const { area } = import_metadata;
  const extent = area.bounds && siteExtent(area, createWgs84EnuProjector(area.origin));
  const half = extent ? Math.max(...extent.flat().map(Math.abs)) : area.half_size_m;
  const rank = (lane, end) => portalRank(lane, end, half, extent);
  const atBoundary = (lanes, end) => lanes.toSorted((a, b) => rank(a, end) - rank(b, end)).slice(0, 40);
  const starts = endpoints ? [byId.get(endpoints.start)]
    // At the edge of the area the road goes on outside, and lanes that meet there are cut, not added: the test is for starts inside.
    : atBoundary(usable.filter(lane => !hasPredecessor.has(lane.id) && !(rank(lane, false) > 4.6 && startsInTraffic(lane, usable))), false);
  const ends = endpoints ? [byId.get(endpoints.end)] : atBoundary(usable.filter(lane => !lane.successors.length), true);
  if (endpoints) requireValid(starts[0] && ends[0], "Unknown selected route lane ID");
  const candidates = new Map();
  for (const start of starts) {
    if (compile([start.id]).length < 4.5) continue;
    const routeTo = network.routesFrom(start.id, "car");
    for (const end of ends) {
      const laneIds = routeTo(end.id);
      if (!laneIds) continue;
      const route = compile(laneIds);
      if (route.length < 30) continue;
      const path = laneIds.map(id => byId.get(id));
      const wayDirections = new Map();
      for (const lane of path) {
        if (wayDirections.has(lane.source_way_id) && wayDirections.get(lane.source_way_id) !== lane.source_direction) break;
        wayDirections.set(lane.source_way_id, lane.source_direction);
      }
      if (!endpoints && path.some(lane => wayDirections.get(lane.source_way_id) !== lane.source_direction)) continue;
      const pieces = path.flatMap((lane, i) => {
        const move = shared.get(`${lane.id}>${path[i + 1]?.id}`);
        return move ? [lane, move] : [lane];
      });
      const classes = [...new Set(pieces.map(piece => piece.road_class))];
      const nearest = Math.min(...pieces.map(piece => distanceFromCenter(piece.centerline_m ?? piece.path_m)));
      const bothStructures = classes.includes("bridge") && classes.includes("tunnel");
      const bends = path.slice(1).reduce((sum, lane, index) => sum + turnCost(path[index], lane), 0);
      const score = (bothStructures ? 1000 : 0) - nearest * 3 - bends * 18 + Math.min(route.length, 4 * half) / 20;
      const origin = `${start.source_segment_id}:${start.source_direction}`;
      const destination = `${end.source_segment_id}:${end.source_direction}`;
      const key = limit === 1 ? "" : `${origin}>${destination}`;
      if (candidates.has(key) && score <= candidates.get(key).score) continue;
      const desired = routeDesiredMps(path);
      candidates.set(key, { lane_ids: laneIds, source_way_ids: [...new Set(pieces.map(piece => piece.source_way_id ?? piece.source_osm_way_id))],
        road_classes: classes, length_m: route.length, distance_from_selection_m: nearest, desired_mps: desired, score, origin, destination });
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score);
  const usedOrigins = new Set(), usedDestinations = new Set();
  const selected = [];
  while (ranked.length && selected.length < limit) {
    let index = ranked.findIndex(row => !usedOrigins.has(row.origin) && !usedDestinations.has(row.destination));
    if (index === -1) index = ranked.findIndex(row => !usedOrigins.has(row.origin) || !usedDestinations.has(row.destination));
    const [{ score, origin, destination, ...summary }] = ranked.splice(Math.max(0, index), 1);
    usedOrigins.add(origin);
    usedDestinations.add(destination);
    const motorcycle = companionRoute(network, lanes, byId, summary.lane_ids.map(id => byId.get(id)));
    selected.push({ ...summary, motorcycle_allowed: motorcycle !== null, lane_ids_by_type: { car: summary.lane_ids,
      ...(motorcycle && { motorcycle }) } });
  }
  return selected;
}

// The pedestrian rules, each off unless asked for, with the core settings it turns on (register K-801..).
export const PEDESTRIAN_RULES = {
  // Drivers give way to a walker waiting where there is no signal; the walker takes the gap. ts = 3 s: HCM 2010 default.
  give_way: { pedestrian_give_way: { version: "kerb-wait-v1", start_up_s: 3 } },
  parallel_walk: { pedestrian_turn_yield: { version: "turn-yield-v1", start_up_s: 3 } },
  // Footway walkers keep off each other; kerb queues beside the crosswalk mouth (walker_footway.cpp, site-walkers.mjs).
  avoid: { pedestrian_footway: { version: "social-force-v1" } },
};
// "new" is all of them (Studio's choice beside the pedestrian level), "original" or nothing is none, else a comma-separated list.
export const pedestrianRuleList = value => value === "new" ? Object.keys(PEDESTRIAN_RULES) : !value || value === "original" ? [] :
  Array.isArray(value) ? value : value.split(",");

// node -> the node that stands for its signal controller: a crosswalk joins the controllers it names.
export function controllerOf(map) {
  const parent = new Map();
  const root = node => {
    while (parent.has(node)) node = parent.get(node);
    return node;
  };
  for (const { source_signal_controller_node_ids: controls } of (map.crosswalks ?? []).filter(row => row.signal_group_id)) {
    if (!controls) continue;
    const roots = controls.map(root);
    const shared = Math.min(...roots);
    for (const node of roots) if (node !== shared) parent.set(node, shared);
  }
  return root;
}

// planned: null, or the flows of a demand level and its stages (site-signal-timing.mjs); else one approach at a time, fixed greens.
export function approximateSignalPlans(map, rules = [], planned = null) {
  const walks = new Map((map.crosswalks ?? []).filter(row => row.signal_group_id).map(row => [row.signal_group_id, row]));
  const root = controllerOf(map);
  // Amber, red with amber and all-red follow the country of the area (country-coarse.js); greens do not.
  const timing = signalTimingFor(map.import_metadata.area.origin);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const incoming = new Map(map.movements.map(movement => [movement.id, movement.incoming_lane_id]));
  const ticks = seconds => Math.round(seconds * STEP_HZ);
  const yellowOf = group => ticks(timing.yellow_s(Math.max(...group.movement_ids
    .map(id => lanes.get(incoming.get(id))?.source_speed_mps).filter(Number.isFinite), -Infinity)));
  const allRed = ticks(timing.all_red_s), redYellow = ticks(timing.red_yellow_s);
  return [...Map.groupBy(map.signal_groups, group => root(group.source_node_id)).values()].map(groups => {
    const junction = groups.filter(group => !group.crossing_role);
    const road = groups.filter(group => group.crossing_role === "motor");
    const pedestrians = groups.filter(group => group.crossing_role === "pedestrian");
    const vehicle = (group, start, end) => ({ group, start, end, yellow: yellowOf(group), redYellow });
    // The change between greens: the longest amber of the controller, its all-red, and the next green's red with amber.
    const slot = GREEN_TICKS + Math.max(CLEARANCE_TICKS, Math.max(0, ...junction.map(yellowOf)) + allRed + redYellow);
    const approaches = [...Map.groupBy(junction, group => group.source_node_id).values()];
    let timed = null;
    // Walking beside the parallel stream has its own green lengths (below), so a plan by demand stands aside there.
    if (planned && approaches.length && !(pedestrians.length && rules.includes("parallel_walk"))) {
      const sources = new Set();
      const sequences = [...new Set(junction.map(group => group.source_node_id))].map(node => {
        const stages = planned.stages.get(node);
        const fromPublished = published => {
          sources.add(published.source);
          return { at: ticks(published.cycle_s), phases: published.phases.map(row =>
            ({ group: row.group, start: ticks(row.start_s), end: ticks(row.end_s), yellow: ticks(row.yellow_s), redYellow: 0 })) };
        };
        const published = publishedJunction(map, stages.flat(), planned.hour);
        if (published) return fromPublished(published);
        // One approach alone: a crossing nobody has modelled, or a piece of a junction the importer did not join. Nothing says
        // how long its traffic must stop, so it keeps the importer's timing.
        if (stages.length === 1) {
          sources.add("synthetic-sequential-phase-v1");
          return { at: slot, phases: stages[0].map(group => vehicle(group, 0, GREEN_TICKS)) };
        }
        const { change, greens } = planJunction(map, { stages, country: timing.country, flows: planned.flows,
          redYellowS: timing.red_yellow_s, yellowS: group => yellowOf(group) / STEP_HZ, walkBeside: !pedestrians.length });
        const splits = splitJunction(map, stages, change, planned.hour);
        if (splits) return fromPublished(splits);
        sources.add("webster-stages-v1");
        let at = 0;
        return { phases: stages.flatMap((stage, i) => {
          const start = at, end = start + ticks(greens[i]);
          at = end + ticks(change[i].yellow) + ticks(change[i].allRed) + redYellow;
          return stage.map(group => vehicle(group, start, end));
        }), at };
      });
      timed = { phases: sequences.flatMap(row => row.phases), end: Math.max(...sequences.map(row => row.at)), source: [...sources].sort().join("+") };
    }
    if (!pedestrians.length) {
      return timed ? { cycle: timed.end, phases: timed.phases, source: timed.source } : { cycle: slot * Math.max(...approaches.map(list => list.length)), source: "synthetic-sequential-phase-v1",
        phases: approaches.flatMap(list => list.map((group, index) => vehicle(group, index * slot, index * slot + GREEN_TICKS))) };
    }
    // Walking with the parallel stream (site-walk-phases.mjs): a crosswalk takes a run of motor greens it may walk in; only the
    // others wait for the separate stage below.
    const rule = rules.includes("parallel_walk") ? PARALLEL_WALK[timing.country] : undefined;
    const lists = [...approaches];
    const slotIds = Array.from({ length: Math.max(...lists.map(list => list.length)) }, (_, i) =>
      [...lists.flatMap(list => list[i]?.movement_ids ?? []), ...road.flatMap(group => group.movement_ids)]);
    const movements = new Map(map.movements.map(movement => [movement.id, movement]));
    // from the furthest queue place to the far end of the road: whoever starts last on the walk is off it when the clearance ends
    const clearOf = (group, mps) => Math.max(CLEARANCE_TICKS,
      Math.ceil(STEP_HZ * (roadLength(walks.get(group.id).path_m) + queueBackM(walks.get(group.id))) / mps));
    const parallel = !rule ? [] : pedestrians.flatMap(group => {
      const run = walkRun(walks.get(group.id), slotIds, movements, rule);
      return run ? [{ group, ...run, clear: clearOf(group, rule.clearance_mps) }] : [];
    });
    // A green with a walk beside it is long enough for the walk, its clearance and the turning vehicles after them.
    const greens = slotIds.map((_, i) => Math.max(GREEN_TICKS, ...parallel.filter(walk => walk.first === i && walk.last === i)
      .map(walk => WALK_START_TICKS + walk.clear + ticks(TURNER_TAIL_S))));
    const starts = greens.reduce((list, green) => [...list, list.at(-1) + green + slot - GREEN_TICKS], [0]);
    const motorPhases = timed ? [...timed.phases] : approaches.flatMap(list => list.map((group, index) => vehicle(group, starts[index], starts[index] + greens[index])));
    const walkPhases = parallel.map(({ group, first, last, clear }) => ({ group, start: starts[first],
      end: starts[last] + greens[last] - ticks(TURNER_TAIL_S) - clear, walkClearance: clear - ticks(timing.walk_buffer_s) }));
    const stage = pedestrians.filter(group => !parallel.some(walk => walk.group === group));
    const motorsEnd = timed?.end ?? starts.at(-1);
    const source = parallel.length ? "synthetic-parallel-walk-v1" : "synthetic-sequential-phase-v1";
    if (!stage.length) return { cycle: motorsEnd, source,
      phases: [...motorPhases, ...road.map(group => vehicle(group, 0, motorsEnd - (slot - GREEN_TICKS))), ...walkPhases] };
    // The crossing road's green spans the junction's phases (so it lengthens with their changes); the walk waits for its own change.
    const motorEnd = motorsEnd + CLEARANCE_TICKS;
    // Amber plus all-red, and no less than the country's intergreen to a crossing (Britain: 5 s, so red follows the amber there too).
    const walkStart = motorEnd + Math.max(CLEARANCE_TICKS, Math.max(0, ...road.map(yellowOf)) + allRed, ticks(timing.walk_intergreen_s));
    const walkEnd = walkStart + WALK_START_TICKS;
    const clear = Math.max(...stage.map(group => clearOf(group, WALK_CLEARANCE_MPS)));
    // The clearance keeps its length; a country's steady don't-walk (US) is its last part; Britain then adds all-red and red with amber.
    const walkClearance = clear - ticks(timing.walk_buffer_s);
    motorPhases.push(...road.map(group => vehicle(group, 0, motorEnd)), ...walkPhases,
      ...stage.map(group => ({ group, start: walkStart, end: walkEnd, walkClearance })));
    const tail = ticks(timing.after_walk_s) + (timing.after_walk_s ? redYellow : 0);
    return { cycle: walkEnd + clear + tail, phases: motorPhases,
      source: parallel.length ? source : "synthetic-exclusive-pedestrian-phase-v1" };
  });
}

export function approximateSignalCycles(plans) {
  const groups = plans.flatMap(({ cycle, phases, source }) =>
    phases.map(({ group, start, end, yellow, redYellow, walkClearance }) => ({
      signal_group_id: group.id, cycle_ticks: cycle, green_from_tick: start, green_until_tick: end, source,
      ...(walkClearance !== undefined ? { walk_clearance_ticks: walkClearance } : { yellow_ticks: yellow, ...(redYellow && { red_yellow_ticks: redYellow }) }),
    })));
  // A place without signals keeps the v1 document it had.
  return { format: groups.length ? "red-green-cycle-v2" : "red-green-cycle-v1", groups };
}

export function planSiteScenario(bytes, area, settings = {}) {
  // A live download reaches past the chosen area for the scenery; the traffic is built from what lies in the area.
  const source = readSnapshot(bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const design = settings.crossSections === undefined ? undefined : parseSiteCrossSections(settings.crossSections, sha256);
  const own = settings.verticalProfiles === undefined && placeVerticalProfiles(sha256);
  const vertical = settings.verticalProfiles !== undefined ? parseSiteVerticalProfiles(settings.verticalProfiles, sha256, area.origin) :
    own ? parseSiteVerticalProfiles(own, sha256) : undefined;
  // Nobody said which side: the country's (preview, run and command line all come through here).
  const located = settings.drivingSide ? undefined : drivingSideFor(area);
  const demand = settings.demand ?? "none";
  requireValid(demand === "none" || Object.hasOwn(DEMAND_LEVELS, demand), "Unknown demand level");
  requireValid(settings.buses === undefined || BUS_MODES.includes(settings.buses) && demand !== "none",
    'buses must be "timetable", and needs a demand level');
  // The clock of a run planned by demand that names none: the place's own zone, at the hour of the demand. It is used only where
  // the map has something timed (a scheduled turn, a conditional access rule). Without demand (fixed trips, a closure, a crash) the
  // hour is that of the normal level, taken only when something timed needs it; it is told as assumed.
  const given = settings.turnCalendar === undefined ? undefined : validateTurnCalendarClock(settings.turnCalendar);
  let clock = given ? { start_time: given.start_time, time_zone: given.time_zone } :
    demand === "none" ? undefined : defaultClock(area.origin, DEMAND_LEVELS[demand].hour);
  const level = settings.pedestrians ?? "none";
  requireValid(Object.hasOwn(WALKER_RATES, level), "Unknown pedestrian level");
  // The footways, crossings and buildings of a place may be a second snapshot beside its roads (surroundings.json).
  // Its crossings are read with pedestrians or without: they are where cars stop (site-crossings.mjs). Like the roads, only
  // those of the chosen area: a drawn margin changes nothing.
  const walkSource = settings.walkSource ? readSnapshot(settings.walkSource) : undefined;
  const ways = demand === "none" ? undefined : new Map(source.elements.filter(row => row.type === "way").map(way => [way.id, way.tags ?? {}]));
  let timedAccess = demand !== "none";
  const imported = () => importSiteOsm(source, area, { clock: timedAccess ? clock : undefined, inferLanes: demand !== "none",
    ...(level !== "none" ? { walkers: { level, source: walkSource, rooms: pedestrianRuleList(settings.pedestrianRules).includes("avoid") } } : { crossingSource: walkSource }), crossSections: design?.ways, drivingSide: settings.drivingSide || located.side,
    verticalProfiles: vertical?.ways, walkCrossings: settings.walkCrossings, walkSignals: settings.walkSignals,
    includeTunnelSections: settings.includeTunnelSections, signedTurnYields: settings.signedTurnYields,
    laneDropTurns: settings.laneDropTurns, ringDropOuterYields: settings.ringDropOuterYields,
    mendShortTurns: settings.mendShortTurns });
  let built = imported();
  // A place counted by the hour opens at that hour when none is named: its clock, and so what is timed, is read again.
  const atHour = demand === "none" || given ? undefined : countedHour(built.map, ways, demand);
  if (atHour !== undefined) {
    clock = defaultClock(area.origin, atHour);
    // The importer reads the clock for timed access rules only, and tells each one.
    if (built.diagnostics.some(row => row.code.startsWith("conditional_access"))) built = imported();
  }
  if (demand === "none") {
    const access = built.diagnostics.some(row => row.code === "conditional_access_unresolved");
    if (access || built.map.route_restrictions?.some(rule => rule.calendar)) clock ??= defaultClock(area.origin, DEMAND_LEVELS.normal.hour);
    if (access) {
      timedAccess = true;
      built = imported();
    }
  }
  const { map, diagnostics, tunnelSections, walkTerminals, walkScale, crossingEnds } = built;
  if (located && (!located.known || located.side === "left")) diagnostics.push({ level: "information", code: located.known ? "driving_side_from_location" : "driving_side_unknown" });
  const scheduled = (map.route_restrictions ?? []).filter(rule => rule.calendar);
  const turnCalendar = given || scheduled.length ? clock : undefined;
  const timed = scheduled.length || diagnostics.some(row => row.code.startsWith("conditional_access"));
  if (!given && clock && timed) diagnostics.push({ level: "information", code: "start_time_assumed", ...clock });
  const record = settings.sourceRecord;
  if (record !== undefined) requireValid(record?.subset?.sha256 === sha256 && typeof record.source?.url === "string",
    "OSM provenance record does not match the snapshot");
  const upstream = record?.source ?? source.source;
  const sourceMetadata = { provider: "OpenStreetMap", license: "ODbL-1.0", attribution_url: "https://www.openstreetmap.org/copyright",
    sha256, bounds: source.bounds ?? null,
    snapshot_time: source.osm3s?.timestamp_osm_base ?? upstream?.response_date_utc ?? upstream?.downloaded_at ?? null,
    source_url: upstream?.url ?? null, upstream_sha256: upstream?.source_sha256 ?? upstream?.raw_sha256 ?? null };
  map.import_metadata.source = sourceMetadata;
  // Without pedestrians, the second snapshot is recorded only where it moved a lane end.
  if (walkSource && (level !== "none" || crossingEnds)) map.import_metadata.walk_source = { sha256: createHash("sha256").update(settings.walkSource).digest("hex"),
    license: "ODbL-1.0", snapshot_time: walkSource.osm3s?.timestamp_osm_base ?? walkSource.source?.downloaded_at ?? null };
  if (design) {
    const applied = new Set(map.lanes.filter(lane => lane.design_source_ids).map(lane => lane.source_way_id));
    const unused = [...design.ways.keys()].filter(way => !applied.has(way));
    map.import_metadata.cross_sections = { sha256: design.sha256, sources: design.sources, applied_way_ids: [...applied] };
    if (unused.length) diagnostics.push({ level: "information", code: "cross_sections_outside_network", way_ids: unused });
  }
  if (vertical) {
    const applied = new Set([...map.lanes, ...map.movements].filter(piece => piece.vertical_profile_source_ids)
      .map(piece => piece.source_way_id ?? piece.source_osm_way_id));
    const unused = [...vertical.ways.keys()].filter(way => !applied.has(way));
    map.import_metadata.vertical_profiles = { sha256: vertical.sha256, sources: vertical.sources, applied_way_ids: [...applied], ...(own && { of_place: true }) };
    if (unused.length) diagnostics.push({ level: "information", code: "vertical_profiles_outside_network", way_ids: unused });
  }
  const trafficProfile = settings.trafficProfile ?? "single";
  requireValid(Object.hasOwn(SITE_TRAFFIC_PROFILES, trafficProfile), "Unknown site traffic profile");
  requireValid(!settings.endpoints || trafficProfile === "single", "Explicit route endpoints require the single traffic profile");
  const routes = selectRoutes(routingMap(map, turnCalendar, 3600), settings.endpoints, SITE_TRAFFIC_PROFILES[trafficProfile].routes);
  const route = routes[0] ?? null;
  if (!route) diagnostics.push({ level: "blocking", code: "no_driveable_preview_route" });
  if (trafficProfile !== "single" && routes.length === 1) {
    diagnostics.push({ level: "information", code: "only_one_driveable_route" });
  }
  const graph = map.pedestrian_network;
  if (settings.refugeCapacities?.size) {
    requireValid(graph, "No pedestrian network in selected site");
    graph.refuges = [...settings.refugeCapacities.entries()].sort(([a], [b]) => a - b)
      .map(([way, capacity]) => ({ id: `osm-refuge:${way}`, capacity }));
  }
  const needsPedestrianNetwork = settings.walkingEndpoints || graph?.refuges;
  if (needsPedestrianNetwork) requireValid(graph, "No pedestrian network in selected site");
  const pedestrians = needsPedestrianNetwork ? compilePedestrianNetwork(graph, map.crosswalks) : undefined;
  let walking;
  if (settings.walkingEndpoints) {
    const { start, end } = settings.walkingEndpoints;
    const path = pedestrians.findRoute(start, end);
    requireValid(path, "No connected pedestrian route in selected site");
    walking = { origin_node_id: start, destination_node_id: end, link_ids: path.laneIds, length_m: path.length, speed_mps: 1.4 };
  }
  const pedestrianRules = walkTerminals && level !== "none" ? pedestrianRuleList(settings.pedestrianRules) : [];
  requireValid(pedestrianRules.every(rule => Object.hasOwn(PEDESTRIAN_RULES, rule)), "Unknown pedestrian rule");
  const canExport = !diagnostics.some(row => row.level === "blocking");
  const plan = { ...(pedestrianRules.length && { pedestrianRules }),
    map: [["avoid", placed => kerbQueues(placed, drawnCarriageway(placed, area.origin, source, walkSource))], ["parallel_walk", placed => addMovementWaits(placed, greenTogether(placed, approximateSignalPlans(placed, ["parallel_walk"])))]]
      .reduce((placed, [rule, add]) => pedestrianRules.includes(rule) && placed.crosswalks ? add(placed) : placed, map), diagnostics, route, routes, trafficProfile, canExport, ...(turnCalendar && { turnCalendar }),
    ...(ways && { demand, ways, explicitRoute: settings.endpoints !== undefined }),
    ...(atHour !== undefined && { countedHour: atHour }),
    ...(walking && { walking }), ...(tunnelSections && { tunnelSections }),
    ...(settings.laneChangeZones !== undefined && { laneChangeWays: laneChangeWays(source, settings.laneChangeZones) }),
    ...(walkTerminals && { walkers: { level, terminals: walkTerminals, scale: walkScale } }),
    ...(settings.includeOverview && { overview: siteOverview(source, area.origin) }) };
  if (!settings.buses) return plan;
  // busData: a test's own; the program reads its file.
  const data = settings.busData ?? loadBusData();
  const { map: admitting, routes: busRoutes, left_out } = planBuses(plan.map, ways, data, createWgs84EnuProjector(plan.map.import_metadata.area.origin));
  return { ...plan, map: admitting, buses: { routes: busRoutes, left_out, source: data.source, licence: data.licence } };
}

// laneChangeZones: "drawn-lines" gives background cars lane-change zones where the drawn line is broken; left out, the map keeps
// only those of OSM change tags. What the zones need of the source: each way's tags.
function laneChangeWays(source, setting) {
  requireValid(setting === "drawn-lines", 'laneChangeZones must be "drawn-lines" when given');
  return new Map(source.elements.filter(row => row.type === "way").map(row => [row.id, row.tags ?? {}]));
}

function siteOverview(source, origin) {
  if (!source.bounds) return { bounds: null, roads: [] };
  const project = createWgs84EnuProjector(origin);
  const { lat, lon } = origin;
  const step = 0.001;
  const localNorth = project({ lat: lat + (lat > 89 ? -step : step), lon })[1];
  const localEast = project({ lat, lon: lon + (lon > 179 ? -step : step) })[0];
  // The browser uses a rectangular geographic overview and locally aligns the compiled ENU roads with it.
  const meters_per_degree = [Math.max(1, Math.abs(localEast / step)), Math.abs(localNorth / step)];
  const points = new Map(source.elements.filter(row => row.type === "node" && Number.isFinite(row.lon) && Math.abs(row.lon) <= 180 &&
    Number.isFinite(row.lat) && Math.abs(row.lat) <= 90).map(row => [row.id, [row.lon, row.lat]]));
  const roads = [];
  for (const way of source.elements) {
    if (way.type !== "way" || !way.tags?.highway || !Array.isArray(way.nodes)) continue;
    let line = [];
    for (const id of way.nodes) {
      const point = points.get(id);
      if (point) line.push(point);
      else {
        if (line.length >= 2) roads.push(line);
        line = [];
      }
    }
    if (line.length >= 2) roads.push(line);
  }
  return { bounds: source.bounds, roads, meters_per_degree };
}

// Ticks after the last departure that the routes' vehicles need to clear: the slowest drive, two passes of every
// signal cycle the routes cross, and one cycle of queueing for each other vehicle.
export function drainTicks(map, routes, trips, signalPlans) {
  const routeTransitions = new Set(routes.flatMap(row => Object.values(row.lane_ids_by_type)).flatMap(laneIds =>
    laneIds.slice(1).map((id, index) => `${laneIds[index]}>${id}`)));
  const usedMovements = new Set(map.movements.filter(movement =>
    routeTransitions.has(`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`)).map(movement => movement.id));
  const usedCycles = signalPlans.filter(({ phases }) => phases.some(({ group }) => group.movement_ids.some(id => usedMovements.has(id))))
    .map(({ cycle }) => cycle);
  const maxCycle = Math.max(0, ...usedCycles);
  const driveTime = Math.max(0, ...routes.map(row => Math.ceil(20 * row.length_m / row.desired_mps)));
  return driveTime + 2 * usedCycles.reduce((sum, cycle) => sum + cycle, 0) + (trips - 1) * maxCycle;
}

// demand: the run's (demandFor), whose length is its own; the drain time, for which all signal plans are made, is then not asked for.
function trafficForPlan(plan, { seed = 42, trips, vehiclesPerHour, motorcyclePercent: explicitPercent, clearanceSeconds, durationSeconds, crashLaneId, crashKmh, mixPlace }, demand) {
  if (demand) durationSeconds = undefined;
  const profile = SITE_TRAFFIC_PROFILES[plan.trafficProfile ?? "single"];
  trips ??= profile.trips;
  requireValid(Number.isSafeInteger(seed) && seed >= 0, "Expected a nonnegative seed");
  for (const [key, value] of Object.entries({ trips, vehiclesPerHour, motorcyclePercent: explicitPercent, clearanceSeconds, durationSeconds, crashKmh })) {
    const { min, max } = SITE_TRAFFIC_LIMITS[key];
    requireValid(value === undefined || Number.isSafeInteger(value) && value >= min && value <= max,
      `Expected ${key} to be an integer between ${min} and ${max}`);
  }
  requireValid(clearanceSeconds === undefined || profile.closureTicks || profile.crashTicks,
    "Clearance time requires a closure or crash traffic profile");
  requireValid((crashLaneId === undefined && crashKmh === undefined) || profile.crashTicks,
    "Crash lane and speed require a crash traffic profile");
  // The run's own share, else the place's, else its country's default, else undefined (the original every-third rule).
  const motorcycleMix = resolveVehicleMix({ explicit: explicitPercent, place: mixPlace, origin: plan.map.import_metadata.area.origin });
  const motorcyclePercent = motorcycleMix.percent;
  const defaultEventTicks = profile.closureTicks ?? profile.crashTicks ?? 0;
  const eventTicks = clearanceSeconds === undefined ? defaultEventTicks : clearanceSeconds * STEP_HZ;
  const candidates = plan.routes ?? [plan.route];
  const offset = candidates.length ? seed % candidates.length : 0;
  const routes = Array.from({ length: Math.min(candidates.length, trips) }, (_, index) => candidates[(index + offset) % candidates.length]);
  let rng = seed % 4294967296;
  let tick = 10;
  const departures = Array.from({ length: trips }, (_, index) => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    tick = vehiclesPerHour === undefined ? tick + profile.spacing[0] + rng % profile.spacing[1] :
      10 + Math.round((index + 1) * 3600 * STEP_HZ / vehiclesPerHour);
    return { tick, rng };
  });
  const minDurationTicks = tick + eventTicks;
  const region = plan.map.import_metadata.area.bounds !== undefined;
  // A region run must outlast its queues: vehicles wait through whole signal cycles at every junction on the route,
  // so allow the same drive-and-drain time as a package run, with at least five minutes after the last departure.
  const durationTicks = durationSeconds !== undefined ? durationSeconds * STEP_HZ :
    region && !demand ? Math.min(30 * 60 * STEP_HZ, minDurationTicks + Math.max(5 * 60 * STEP_HZ, drainTicks(plan.map, routes, trips, approximateSignalPlans(plan.map, plan.pedestrianRules)))) : undefined;
  return { seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix, routes, eventTicks, departures, minDurationTicks, durationTicks };
}

// The demand of a run, or null where the run keeps its batch of trips: no level asked for, a number of trips or an hourly rate
// given (they win), a named route, or a closure or crash case (those time their event by the first departures).
function demandFor(plan, { seed = 42, trips, vehiclesPerHour, durationSeconds, motorcyclePercent, mixPlace }) {
  const profile = SITE_TRAFFIC_PROFILES[plan.trafficProfile];
  const batch = !plan.demand || trips !== undefined || vehiclesPerHour !== undefined || plan.explicitRoute ||
    profile.closureTicks || profile.crashTicks;
  requireValid(!batch || !plan.buses, "Buses come only with the arrivals of a demand level");
  if (batch) return null;
  const mix = resolveVehicleMix({ explicit: motorcyclePercent, place: mixPlace, origin: plan.map.import_metadata.area.origin });
  const ticks = (DEMAND_WARMUP_S + (durationSeconds ?? DEMAND_DURATION_S)) * STEP_HZ;
  const map = routingMap(plan.map, plan.turnCalendar, ticks / STEP_HZ);
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  const network = createLaneNetwork(map);
  const planned = planDemand(map, plan.ways, { level: plan.demand, motorcyclePercent: mix.percent ?? mix.displayPercent,
    explicitPercent: motorcyclePercent, atHour: plan.countedHour, buses: plan.buses,
    companion: car => companionRoute(network, plan.map.lanes, byId, car.map(id => byId.get(id))) });
  return { ...drawDemand(planned, { seed, ticks }), planned, ticks, mix, seed };
}

// The map and signal plans a run uses. With a demand level: stages, changes and greens for its volumes (site-signal-timing.mjs).
function signalsFor(plan, demand) {
  if (!demand) return { map: plan.map, plans: approximateSignalPlans(plan.map, plan.pedestrianRules) };
  const flows = new Map();
  for (const { type, route_lane_ids: lanes } of demand.arrivals) for (let index = 1; index < lanes.length; index++) {
    const id = `join:${lanes[index - 1]}>${lanes[index]}`;
    flows.set(id, (flows.get(id) ?? 0) + (type === "motorcycle" ? MOTORCYCLE_PCU : 1) * 3600 * STEP_HZ / demand.ticks);
  }
  return signalsOfFlows(plan, flows);
}

/** flows: movement id -> PCU per hour */
export function signalsOfFlows(plan, flows) {
  const hour = plan.countedHour ?? DEMAND_LEVELS[plan.demand].hour;
  const { stages, map } = signalStages(plan.map, { flows, hour });
  return { map, plans: approximateSignalPlans(map, plan.pedestrianRules, { stages, flows, hour }) };
}

export function previewSiteScenario(plan, settings = {}) {
  const demand = demandFor(plan, settings);
  let { routes, eventTicks, minDurationTicks, durationTicks, seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix } = trafficForPlan(plan, settings, demand);
  if (demand) [durationTicks, minDurationTicks, trips] = [demand.ticks, 0, demand.arrivals.length];
  const compile = compileRoutes(plan.map);
  const diagnostics = [...plan.diagnostics];
  const crowded = demand?.summary.entries.filter(row => row.over_capacity) ?? [];
  if (crowded.length) diagnostics.push({ level: "information", code: "demand_over_entry_capacity", lane_ids: crowded.flatMap(row => row.lane_ids) });
  if (durationTicks !== undefined && durationTicks < minDurationTicks) {
    diagnostics.push({ level: "blocking", code: "duration_too_short", min_duration_seconds: Math.ceil(minDurationTicks / STEP_HZ) });
  }
  const placements = plan.trafficProfile === "crash" ? findSiteCrashPlacements(routes, compile) : [];
  const placement = settings.crashLaneId === undefined ? placements[0] : placements.find(row => row.lane === settings.crashLaneId);
  if (plan.trafficProfile === "crash" && routes.length && !placement) {
    diagnostics.push(settings.crashLaneId ? { level: "blocking", code: "crash_lane_unavailable", lane_id: settings.crashLaneId } :
      { level: "blocking", code: "no_crash_placement" });
  }
  const routePaths = routes.map(route => {
    const spans = compile(route.lane_ids).parts.flatMap(({ segment }) => segment.spans);
    const end = spans.at(-1);
    const path_m = [...spans.map(({ start }) => start), end.start.map((value, axis) => value + end.direction[axis] * (end.end - end.offset))];
    return { ...route, path_m };
  });
  return { routes: routePaths, candidateCount: plan.routes.length,
    traffic: { seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix, clearanceSeconds: eventTicks ? eventTicks / STEP_HZ : null,
      ...(durationTicks !== undefined && { durationSeconds: durationTicks / STEP_HZ }), ...(demand && { demand: demand.summary }) },
    signals: signalsFor(plan, demand).plans.map(({ cycle, phases, source }) => ({ cycle_s: cycle / STEP_HZ, source,
      phases: phases.map(({ group, start, end, yellow, redYellow, walkClearance }) => ({ group_id: group.id, green_from_s: start / STEP_HZ,
        green_until_s: end / STEP_HZ, ...(yellow && { yellow_s: yellow / STEP_HZ }), ...(redYellow && { red_yellow_s: redYellow / STEP_HZ }),
        ...(walkClearance && { walk_clearance_s: walkClearance / STEP_HZ }) })) })),
    diagnostics, canRun: !diagnostics.some(row => row.level === "blocking"),
    ...(plan.trafficProfile === "crash" && { crash_lanes: placements.map(row => row.lane) }),
    ...(placement && { crash: { lane_id: placement.lane, point_m: placement.point_m, rear_initial_kmh: settings.crashKmh ?? 28.8 } }) };
}

/** scenario -> what it was made from, for a stored place (port/place-kit.mjs), which makes the scenario of any other seed from it. */
export const scenarioParts = new WeakMap();

export function createApproximateSiteScenario(plan, settings = {}) {
  requireValid(plan.canExport, "Site has blocking diagnostics. Inspect the preview before exporting.");
  const { route, walking, turnCalendar, trafficProfile = "single" } = plan;
  const profile = SITE_TRAFFIC_PROFILES[trafficProfile];
  const { ambientWeather, tunnelClearanceM, clearanceSeconds, crashLaneId, crashKmh } = settings;
  // crashes, bodies and riders computed by the core, so it knows whether a rider stayed on (docs/disabled-vehicle-feed.md);
  // crashPhysics: false keeps the simplified post-crash path
  const crashPhysics = settings.crashPhysics === false ? undefined : { ...crashPhysicsBlock(), bodies: "articulated-v1" };
  const closedLoop = { ...CLOSED_LOOP, ...(crashPhysics && { crash_physics: crashPhysics }),
    ...(plan.walkers && { pedestrian_crowd: WALKER_CROWD }),
    ...Object.assign({}, ...(plan.pedestrianRules ?? []).map(rule => PEDESTRIAN_RULES[rule])) };
  const demand = demandFor(plan, settings);
  let { seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix, routes, eventTicks, departures, minDurationTicks,
    durationTicks: configuredTicks } = trafficForPlan(plan, settings, demand);
  if (demand) {
    [configuredTicks, minDurationTicks, trips, departures] = [demand.ticks, 0, demand.arrivals.length, []];
    // A vehicle held outside by a full road enters as fast as the road then allows, not from rest.
    closedLoop.admission = "adaptive-queued-v1";
  }
  requireValid(configuredTicks === undefined || configuredTicks >= minDurationTicks,
    `Simulation duration must be at least ${Math.ceil(minDurationTicks / STEP_HZ)} seconds to include the demand and incident window`);
  const overrides = { ...(vehiclesPerHour !== undefined && { vehicles_per_hour: vehiclesPerHour }),
    ...(motorcyclePercent !== undefined && { motorcycle_percent: motorcyclePercent }),
    ...(clearanceSeconds !== undefined && { clearance_seconds: clearanceSeconds }),
    ...(configuredTicks !== undefined && { duration_seconds: configuredTicks / STEP_HZ }),
    ...(crashLaneId !== undefined && { crash_lane_id: crashLaneId }),
    ...(crashKmh !== undefined && { crash_kmh: crashKmh }) };
  const single = trafficProfile === "single";
  const signals = signalsFor(plan, demand);
  const map = { ...signals.map, import_metadata: { ...signals.map.import_metadata, controls_resolved: true,
    field_controls_verified: false, model_status: "approximate-synthetic-controls", diagnostics: plan.diagnostics } };
  const arrivals = demand ? demand.arrivals : departures.map(({ tick, rng }, index) => {
    const tripRoute = routes[index % routes.length];
    const rider = motorcyclePercent === undefined ? (single ? index % 3 === 2 : (rng >>> 16) % 3 === 2) :
      (rng >>> 16) * 100 < motorcyclePercent * 65536;
    const type = tripRoute.motorcycle_allowed && rider ? "motorcycle" : "car";
    const laneIds = tripRoute.lane_ids_by_type[type];
    return { id: `site-trip-${index + 1}`, tick, type,
      // movingEntry: a trip is already on the road when it reaches the area, so it comes in at its road speed, lowered by the core to what
      // can stop. Off by default: it cleared the contacts beside appearing vehicles, but Hsinchu had more contacts elsewhere (2026-12-24).
      start_lane_id: laneIds[0], end_lane_id: laneIds.at(-1), desired_mps: tripRoute.desired_mps,
      ...(settings.movingEntry && { entry_speed_mps: tripRoute.desired_mps }),
      ...(!single && { route_lane_ids: laneIds }) };
  });
  // with computed bodies the package says each car's and motorcycle's body type, so that the core collides the shape that is drawn
  if (crashPhysics) withBodyVariants(arrivals, map, countryOf);
  const closure = profile.closureTicks && { lane_id: arrivals[0].start_lane_id, tick: arrivals[0].tick - 1,
    until_tick: arrivals[0].tick - 1 + eventTicks };
  const signalPlans = signals.plans;
  const walkSignals = map.crosswalks?.filter(row => row.signal_group_id !== undefined) ?? [];
  let durationTicks = configuredTicks;
  if (durationTicks === undefined) {
    durationTicks = minDurationTicks + Math.max(1800, drainTicks(map, routes, trips, signalPlans));
    if (walking) {
      const walkLinks = new Set(walking.link_ids);
      const walkedCrossings = new Set(map.pedestrian_network?.links.filter(row => walkLinks.has(row.id)).map(row => row.crosswalk_id));
      const usedWalkSignals = new Set(walkSignals.filter(row => walkedCrossings.has(row.id)).map(row => row.signal_group_id));
      const walkCycles = signalPlans.reduce((sum, { cycle, phases }) =>
        sum + cycle * phases.filter(({ group }) => usedWalkSignals.has(group.id)).length, 0);
      durationTicks = Math.max(durationTicks, 2 + walkCycles + Math.ceil(walking.length_m / walking.speed_mps * STEP_HZ));
    }
  }
  const shelter = tunnelClearanceM === undefined ? undefined : createSiteTunnelShelter(plan.tunnelSections, tunnelClearanceM, durationTicks + 1);
  const weather = ambientWeather !== undefined || shelter ? { volumes: shelter?.volumes ?? [],
    ...(ambientWeather !== undefined && { ambient: ambientWeather }) } : undefined;
  const siteKey = createHash("sha256").update(JSON.stringify([map.import_metadata.source.sha256, map.import_metadata.area])).digest("hex");
  const drivingSide = map.import_metadata.driving_side;
  // A place's own heights are not part of the scenario key: the same traffic drives on them as did before they were known.
  const { sha256: verticalSha, of_place: ownHeights } = map.import_metadata.vertical_profiles ?? {};
  const refuges = map.pedestrian_network?.refuges;
  // Taiwan's left-turn waiting boxes (site-left-wait.mjs), off unless asked for: leftWait: true, or { off: [node ids] } for all but some.
  const boxes = countryData(countryOf(map)).signalPlan.leftWait && settings.leftWait ? leftWaitBoxes(map, signalPlans, settings.leftWait === true ? {} : settings.leftWait) : [];
  if (boxes.length) plan.diagnostics.push({ level: "information", code: "left_wait_assumed", message: LEFT_WAIT_BASIS,
    movement_ids: boxes.map(row => row.movement_id) });
  // Waiting short of the centre on a left turn that gives way (§102), off unless asked for: centreWait: true, or { off: [node ids] }.
  const waits = settings.centreWait ? centreWaitBoxes(map, settings.centreWait === true ? {} : settings.centreWait)
    .filter(row => !boxes.some(box => box.movement_id === row.movement_id)) : [];
  if (waits.length) plan.diagnostics.push({ level: "information", code: "centre_wait_assumed", message: CENTRE_WAIT_BASIS,
    movement_ids: waits.map(row => row.movement_id) });
  // A yielding driver sees past the previous small junction (approved by the user 2026-12-24); yieldSight: false is for comparison.
  closedLoop.behaviour = { ...closedLoop.behaviour, ...(settings.yieldSight !== false && { yield_sight: { model: "past-junction-joins-v1" } }),
    ...(settings.movingEntry && { entry: { model: "in-traffic-v1" } }),
    // at a light one standing before a full exit is not coming (approved by the user 2026-12-25); fullExit: false is for comparison
    ...(settings.fullExit !== false && { full_exit: { model: "not-coming-at-lights-v1" } }),
    ...(boxes.length && { left_wait: { model: "tw-box-v1", basis: LEFT_WAIT_BASIS, boxes } }),
    ...junctionRules(map, plan.diagnostics) };
  const keyRows = [siteKey, route.lane_ids_by_type, seed, trips,
    map.import_metadata.cross_sections?.sha256 ?? null, ...(drivingSide === "left" ? [drivingSide] : []),
    ...(walking ? [walking] : []), ...(map.crosswalks ? [map.crosswalks.map(row => row.id)] : []),
    ...(walkSignals.length ? [walkSignals.map(row => [row.source_osm_way_id,
      row.source_signal_controller_node_ids ?? row.source_signal_controller_node_id])] : []),
    ...(refuges ? [{ refuges }] : []),
    ...(map.single_lane_sections?.length ? [{ shared_sections: map.single_lane_sections }] : []),
    ...(verticalSha && !ownHeights ? [{ vertical_profile_sha256: verticalSha }] : []), ...(weather ? [{ weather }] : []),
    ...(turnCalendar ? [{ turn_calendar: turnCalendar }] : []),
    ...(Object.keys(overrides).length ? [overrides] : []), { closed_loop: closedLoop },
    ...(!single && !demand ? [{ traffic_profile: trafficProfile, routes: routes.map(row => row.lane_ids_by_type) }] : []),
    ...(demand ? [{ demand: plan.demand }] : [])];
  const scenarioKey = createHash("sha256").update(JSON.stringify(keyRows)).digest("hex");
  // What nobody drives away is taken off by recovery (user 2026-12-24); wreckClearance: false leaves it for ever. Like the body shapes it
  // is not part of the scenario key: the scenario id seeds traffic, and the runs with and without the rule must carry the same traffic.
  const wrecks = settings.wreckClearance === false ? undefined : wreckClearanceBlock(countryOf(map), seed);
  // driverSpread: true gives drivers their signed differences (site-driver-spread.mjs). Not part of the key, for the same reason.
  const spread = settings.driverSpread ? driverSpread(arrivals, seed, closedLoop) : undefined;
  // Approved by the user 2026-12-26 for all real places: one follows another of his movement into a junction, and one who gives way
  // judges the gap for when he gets to his line. false is for comparison. Not part of the key either, for the same reason.
  const approved = { ...(settings.followInJunction !== false && { follow_in_junction: { model: "exit-room-reserved-v1" } }),
    ...(settings.yieldApproach !== false && { yield_approach: { model: "due-at-arrival-v1" } }),
    // turnSpeed: true takes curves by measured side acceleration (site-turn-speed.mjs). Not approved; not part of the key.
    ...(settings.turnSpeed && { turn_speed: TURN_SPEED }),
    // One who turns across traffic at a light goes once those coming are past where their paths cross (user, 2026-12-26, all places;
    // yieldAtCrossing: false is for comparison). centreWait is off unless asked for. Neither is part of the key.
    ...(waits.length && { centre_wait: { model: "centre-wait-v1", basis: CENTRE_WAIT_BASIS, boxes: waits } }),
    ...(settings.yieldAtCrossing !== false && { yield_at_crossing: { model: "at-crossing-v1" } }) };
  // Of two abreast in one lane whose ways would bring their bodies together, the one behind makes room (user, 2026-12-26: at the places
  // marked abreastTurn in studio/js/places.js; abreastTurn: true or false here is for comparison). Not part of the key.
  const abreast = settings.abreastTurn ?? settings.mixPlace?.abreastTurn;
  const manifest = { schema_version: "0.1", scenario_id: `osm-${scenarioKey.slice(0, 16)}`,
    site_id: `osm-${siteKey.slice(0, 16)}`, coordinate_frame: map.coordinate_frame,
    step_ns: STEP_NS, duration_ticks: durationTicks,
    // the shapes are not part of the scenario key: the scenario id seeds traffic, which they must not change
    closed_loop: structuredClone({ ...closedLoop, behaviour: { ...closedLoop.behaviour, ...approved }, ...spread?.closedLoop, ...(crashPhysics && { crash_physics: { ...crashPhysics, vehicle_bodies: vehicleBodies(arrivals) } }),
      ...(abreast && { abreast_turn: { clearance_m: 0.15, model: "behind-yields-swept-v1" } }),
      ...(wrecks && { wreck_clearance: wrecks }) }),
    ...(turnCalendar && map.route_restrictions?.some(rule => rule.calendar) && { turn_calendar: turnCalendar }),
    source: map.import_metadata.source, generation: { version: "site-osm-v1", seed, trips, route,
      ...overrides, ...(mixRecord(motorcycleMix) && { motorcycle_mix: mixRecord(motorcycleMix) }),
      ...(!single && !demand && { traffic_profile: trafficProfile, routes }), ...(closure && { closure }),
      ...(demand && { demand: demand.summary }),
      area: map.import_metadata.area, driving_side: drivingSide, model_status: "approximate-synthetic-controls",
      ...(walking && { walking }),
      ...(plan.walkers && { pedestrians: { level: plan.walkers.level, people_per_hour: Math.round(WALKER_RATES[plan.walkers.level] * plan.walkers.scale), demand: "assumed",
        ...(plan.pedestrianRules && { rules: plan.pedestrianRules }) } }),
      ...(refuges && { refuges }),
      ...(shelter && { tunnel_weather: shelter.metadata }),
      ...(verticalSha && { vertical_profile_sha256: verticalSha }),
      ...(map.import_metadata.cross_sections && { cross_section_sha256: map.import_metadata.cross_sections.sha256 }) } };
  const signalCycles = approximateSignalCycles(signalPlans);
  const scenario = { manifest, map, arrivals: spread?.arrivals ?? arrivals, signalCycles, signalIntervals: expandSignalCycles(signalCycles, durationTicks),
    ...(closure && { closures: [closure] }),
    ...(weather && { weather }),
    ...(walking && { pedestrians: [{ id: "site-walk-1", tick: 1, origin_node_id: walking.origin_node_id,
      destination_node_id: walking.destination_node_id, speed_mps: walking.speed_mps }] }),
    ...(plan.walkers && { pedestrians: siteWalkerTrips(plan.walkers, plan.walkers.level, seed, durationTicks) }) };
  if (plan.laneChangeWays) {
    const zones = backgroundLaneZones(JSON.parse(corridorPackageFiles(scenario)[0][1]), plan.laneChangeWays); // the map as the core reads it
    if (zones.length) scenario.map = { ...scenario.map, lane_change_zones: [...(scenario.map.lane_change_zones ?? []), ...zones] };
  }
  if (profile.crashTicks) scenario.actions = createSiteCrash(scenario, eventTicks, { crashLaneId, crashKmh });
  scenarioParts.set(scenario, { plan, demand: demand?.planned, keyRows, overrides, motorcyclePercent });
  return scenario;
}
