import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { parseSiteCrossSections } from "./site-cross-sections.mjs";
import { parseSiteVerticalProfiles } from "./site-vertical-profiles.mjs";
import { FREEWAY_HIGHWAYS, importSiteOsm } from "./site-osm.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { compilePedestrianNetwork } from "./pedestrian-network.mjs";
import { roadLength, siteExtent } from "./site-geometry.mjs";
import { createSiteTunnelShelter } from "./site-tunnel-weather.mjs";
import { validateTurnCalendarClock } from "./site-turn-calendar.mjs";
import { createSiteCrash, findSiteCrashPlacements } from "./site-crash.mjs";
import { expandSignalCycles } from "./signal-timeline.mjs";
import { mixRecord, resolveVehicleMix } from "../studio/js/vehicle-mix.js";

const STEP_NS = 100_000_000;
const GREEN_TICKS = 180;
const CLEARANCE_TICKS = 30;
const WALK_START_TICKS = 70;
const WALK_CLEARANCE_MPS = 1;
const STEP_HZ = 1e9 / STEP_NS;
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
  const starts = endpoints ? [byId.get(endpoints.start)] : atBoundary(usable.filter(lane => !hasPredecessor.has(lane.id)), false);
  const ends = endpoints ? [byId.get(endpoints.end)] : atBoundary(usable.filter(lane => !lane.successors.length), true);
  if (endpoints) requireValid(starts[0] && ends[0], "Unknown selected route lane ID");
  const candidates = new Map();
  for (const start of starts) {
    if (compile([start.id]).length < 4.5) continue;
    for (const end of ends) {
      const laneIds = network.findRoute(start.id, end.id, "car");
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
      // 13.89 m/s (50 km/h) caps an ordinary route. A route on a motorway or trunk instead desires the highest posted limit on
      // its path, and the per-lane speed_limit_mps (site-osm.mjs: 高速公路及快速公路交通管制規則第5條第1項 sign, else
      // 道路交通安全規則第93條第1項第1款) caps each lane locally (v0.4 T8: the cap made every freeway vehicle drive at 50 km/h).
      const desired = path.some(lane => FREEWAY_HIGHWAYS.has(lane.source_highway))
        ? Math.max(...path.map(lane => lane.speed_limit_mps))
        : Math.min(13.89, ...path.map(lane => lane.source_speed_mps ?? 11.11));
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

function approximateSignalPlans(map) {
  const walks = new Map((map.crosswalks ?? []).filter(row => row.signal_group_id).map(row => [row.signal_group_id, row]));
  const parent = new Map();
  const root = node => {
    while (parent.has(node)) node = parent.get(node);
    return node;
  };
  for (const { source_signal_controller_node_ids: controls } of walks.values()) {
    if (!controls) continue;
    const roots = controls.map(root);
    const shared = Math.min(...roots);
    for (const node of roots) if (node !== shared) parent.set(node, shared);
  }
  return [...Map.groupBy(map.signal_groups, group => root(group.source_node_id)).values()].map(groups => {
    const junction = groups.filter(group => !group.crossing_role);
    const road = groups.filter(group => group.crossing_role === "motor");
    const pedestrians = groups.filter(group => group.crossing_role === "pedestrian");
    const slot = GREEN_TICKS + CLEARANCE_TICKS;
    const approaches = [...Map.groupBy(junction, group => group.source_node_id).values()];
    const junctionEnd = slot * Math.max(...approaches.map(list => list.length));
    const phases = approaches.flatMap(list => list.map((group, index) =>
      ({ group, start: index * slot, end: index * slot + GREEN_TICKS })));
    if (!pedestrians.length) return { cycle: junctionEnd, phases, source: "synthetic-sequential-phase-v1" };
    const motorEnd = junctionEnd + CLEARANCE_TICKS;
    const walkStart = motorEnd + CLEARANCE_TICKS;
    const walkEnd = walkStart + WALK_START_TICKS;
    const clear = Math.max(CLEARANCE_TICKS, ...pedestrians.map(group =>
      Math.ceil(STEP_HZ * roadLength(walks.get(group.id).path_m) / WALK_CLEARANCE_MPS)));
    phases.push(...road.map(group => ({ group, start: 0, end: motorEnd })),
      ...pedestrians.map(group => ({ group, start: walkStart, end: walkEnd })));
    return { cycle: walkEnd + clear, phases, source: "synthetic-exclusive-pedestrian-phase-v1" };
  });
}

function approximateSignalCycles(plans) {
  return { format: "red-green-cycle-v1", groups: plans.flatMap(({ cycle, phases, source }) =>
    phases.map(({ group, start, end }) => ({
      signal_group_id: group.id, cycle_ticks: cycle, green_from_tick: start, green_until_tick: end, source,
    }))) };
}

export function planSiteScenario(bytes, area, settings = {}) {
  const source = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const design = settings.crossSections === undefined ? undefined : parseSiteCrossSections(settings.crossSections, sha256);
  const vertical = settings.verticalProfiles === undefined ? undefined :
    parseSiteVerticalProfiles(settings.verticalProfiles, sha256, area.origin);
  const { map, diagnostics, tunnelSections } = importSiteOsm(source, area, { crossSections: design?.ways, drivingSide: settings.drivingSide,
    verticalProfiles: vertical?.ways, walkCrossings: settings.walkCrossings, walkSignals: settings.walkSignals,
    includeTunnelSections: settings.includeTunnelSections });
  let turnCalendar;
  if (settings.turnCalendar !== undefined) {
    const { start_time, time_zone } = validateTurnCalendarClock(settings.turnCalendar);
    turnCalendar = { start_time, time_zone };
  }
  const scheduled = (map.route_restrictions ?? []).filter(rule => rule.calendar);
  if (scheduled.length && !turnCalendar) diagnostics.push({ level: "blocking", code: "turn_calendar_time_required",
    relation_ids: scheduled.map(rule => rule.source_relation_id) });
  const record = settings.sourceRecord;
  if (record !== undefined) requireValid(record?.subset?.sha256 === sha256 && typeof record.source?.url === "string",
    "OSM provenance record does not match the snapshot");
  const upstream = record?.source ?? source.source;
  const sourceMetadata = { provider: "OpenStreetMap", license: "ODbL-1.0", attribution_url: "https://www.openstreetmap.org/copyright",
    sha256, bounds: source.bounds ?? null,
    snapshot_time: source.osm3s?.timestamp_osm_base ?? upstream?.response_date_utc ?? upstream?.downloaded_at ?? null,
    source_url: upstream?.url ?? null, upstream_sha256: upstream?.source_sha256 ?? upstream?.raw_sha256 ?? null };
  map.import_metadata.source = sourceMetadata;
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
    map.import_metadata.vertical_profiles = { sha256: vertical.sha256, sources: vertical.sources, applied_way_ids: [...applied] };
    if (unused.length) diagnostics.push({ level: "information", code: "vertical_profiles_outside_network", way_ids: unused });
  }
  const trafficProfile = settings.trafficProfile ?? "single";
  requireValid(Object.hasOwn(SITE_TRAFFIC_PROFILES, trafficProfile), "Unknown site traffic profile");
  requireValid(!settings.endpoints || trafficProfile === "single", "Explicit route endpoints require the single traffic profile");
  const routes = selectRoutes(map, settings.endpoints, SITE_TRAFFIC_PROFILES[trafficProfile].routes);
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
  const canExport = !diagnostics.some(row => row.level === "blocking");
  return { map, diagnostics, route, routes, trafficProfile, canExport, ...(turnCalendar && { turnCalendar }),
    ...(walking && { walking }), ...(tunnelSections && { tunnelSections }),
    ...(settings.includeOverview && { overview: siteOverview(source, area.origin) }) };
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
function drainTicks(map, routes, trips, signalPlans = approximateSignalPlans(map)) {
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

function trafficForPlan(plan, { seed = 42, trips, vehiclesPerHour, motorcyclePercent: explicitPercent, clearanceSeconds, durationSeconds, crashLaneId, crashKmh, mixPlace }) {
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
    region ? Math.min(30 * 60 * STEP_HZ, minDurationTicks + Math.max(5 * 60 * STEP_HZ, drainTicks(plan.map, routes, trips))) : undefined;
  return { seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix, routes, eventTicks, departures, minDurationTicks, durationTicks };
}

export function previewSiteScenario(plan, settings = {}) {
  const { routes, eventTicks, minDurationTicks, durationTicks, seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix } = trafficForPlan(plan, settings);
  const compile = compileRoutes(plan.map);
  const diagnostics = [...plan.diagnostics];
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
      ...(durationTicks !== undefined && { durationSeconds: durationTicks / STEP_HZ }) },
    signals: approximateSignalPlans(plan.map).map(({ cycle, phases, source }) => ({ cycle_s: cycle / STEP_HZ, source,
      phases: phases.map(({ group, start, end }) => ({ group_id: group.id, green_from_s: start / STEP_HZ, green_until_s: end / STEP_HZ })) })),
    diagnostics, canRun: !diagnostics.some(row => row.level === "blocking"),
    ...(plan.trafficProfile === "crash" && { crash_lanes: placements.map(row => row.lane) }),
    ...(placement && { crash: { lane_id: placement.lane, point_m: placement.point_m, rear_initial_kmh: settings.crashKmh ?? 28.8 } }) };
}

export function createApproximateSiteScenario(plan, settings = {}) {
  requireValid(plan.canExport, "Site has blocking diagnostics. Inspect the preview before exporting.");
  const { route, walking, turnCalendar, trafficProfile = "single" } = plan;
  const profile = SITE_TRAFFIC_PROFILES[trafficProfile];
  const { ambientWeather, tunnelClearanceM, clearanceSeconds, crashLaneId, crashKmh } = settings;
  const { seed, trips, vehiclesPerHour, motorcyclePercent, motorcycleMix, routes, eventTicks, departures, minDurationTicks,
    durationTicks: configuredTicks } = trafficForPlan(plan, settings);
  requireValid(configuredTicks === undefined || configuredTicks >= minDurationTicks,
    `Simulation duration must be at least ${Math.ceil(minDurationTicks / STEP_HZ)} seconds to include the demand and incident window`);
  const overrides = { ...(vehiclesPerHour !== undefined && { vehicles_per_hour: vehiclesPerHour }),
    ...(motorcyclePercent !== undefined && { motorcycle_percent: motorcyclePercent }),
    ...(clearanceSeconds !== undefined && { clearance_seconds: clearanceSeconds }),
    ...(configuredTicks !== undefined && { duration_seconds: configuredTicks / STEP_HZ }),
    ...(crashLaneId !== undefined && { crash_lane_id: crashLaneId }),
    ...(crashKmh !== undefined && { crash_kmh: crashKmh }) };
  const single = trafficProfile === "single";
  const map = { ...plan.map, import_metadata: { ...plan.map.import_metadata, controls_resolved: true,
    field_controls_verified: false, model_status: "approximate-synthetic-controls", diagnostics: plan.diagnostics } };
  const arrivals = departures.map(({ tick, rng }, index) => {
    const tripRoute = routes[index % routes.length];
    const rider = motorcyclePercent === undefined ? (single ? index % 3 === 2 : (rng >>> 16) % 3 === 2) :
      (rng >>> 16) * 100 < motorcyclePercent * 65536;
    const type = tripRoute.motorcycle_allowed && rider ? "motorcycle" : "car";
    const laneIds = tripRoute.lane_ids_by_type[type];
    return { id: `site-trip-${index + 1}`, tick, type,
      start_lane_id: laneIds[0], end_lane_id: laneIds.at(-1), desired_mps: tripRoute.desired_mps,
      ...(!single && { route_lane_ids: laneIds }) };
  });
  const closure = profile.closureTicks && { lane_id: arrivals[0].start_lane_id, tick: arrivals[0].tick - 1,
    until_tick: arrivals[0].tick - 1 + eventTicks };
  const signalPlans = approximateSignalPlans(map);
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
  const verticalSha = map.import_metadata.vertical_profiles?.sha256;
  const refuges = map.pedestrian_network?.refuges;
  const scenarioKey = createHash("sha256").update(JSON.stringify([siteKey, route.lane_ids_by_type, seed, trips,
    map.import_metadata.cross_sections?.sha256 ?? null, ...(drivingSide === "left" ? [drivingSide] : []),
    ...(walking ? [walking] : []), ...(map.crosswalks ? [map.crosswalks.map(row => row.id)] : []),
    ...(walkSignals.length ? [walkSignals.map(row => [row.source_osm_way_id,
      row.source_signal_controller_node_ids ?? row.source_signal_controller_node_id])] : []),
    ...(refuges ? [{ refuges }] : []),
    ...(map.single_lane_sections?.length ? [{ shared_sections: map.single_lane_sections }] : []),
    ...(verticalSha ? [{ vertical_profile_sha256: verticalSha }] : []), ...(weather ? [{ weather }] : []),
    ...(turnCalendar ? [{ turn_calendar: turnCalendar }] : []),
    ...(Object.keys(overrides).length ? [overrides] : []),
    ...(!single ? [{ traffic_profile: trafficProfile, routes: routes.map(row => row.lane_ids_by_type) }] : [])])).digest("hex");
  const manifest = { schema_version: "0.1", scenario_id: `osm-${scenarioKey.slice(0, 16)}`,
    site_id: `osm-${siteKey.slice(0, 16)}`, coordinate_frame: map.coordinate_frame,
    step_ns: STEP_NS, duration_ticks: durationTicks, closed_loop: { model: "lane-following-v1" },
    ...(turnCalendar && map.route_restrictions?.some(rule => rule.calendar) && { turn_calendar: turnCalendar }),
    source: map.import_metadata.source, generation: { version: "site-osm-v1", seed, trips, route,
      ...overrides, ...(mixRecord(motorcycleMix) && { motorcycle_mix: mixRecord(motorcycleMix) }),
      ...(!single && { traffic_profile: trafficProfile, routes }), ...(closure && { closure }),
      area: map.import_metadata.area, driving_side: drivingSide, model_status: "approximate-synthetic-controls",
      ...(walking && { walking }),
      ...(refuges && { refuges }),
      ...(shelter && { tunnel_weather: shelter.metadata }),
      ...(verticalSha && { vertical_profile_sha256: verticalSha }),
      ...(map.import_metadata.cross_sections && { cross_section_sha256: map.import_metadata.cross_sections.sha256 }) } };
  const signalCycles = approximateSignalCycles(signalPlans);
  const scenario = { manifest, map, arrivals, signalCycles, signalIntervals: expandSignalCycles(signalCycles, durationTicks),
    ...(closure && { closures: [closure] }),
    ...(weather && { weather }),
    ...(walking && { pedestrians: [{ id: "site-walk-1", tick: 1, origin_node_id: walking.origin_node_id,
      destination_node_id: walking.destination_node_id, speed_mps: walking.speed_mps }] }) };
  if (profile.crashTicks) scenario.actions = createSiteCrash(scenario, eventTicks, { crashLaneId, crashKmh });
  return scenario;
}
