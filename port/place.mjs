// A real place as a junction-av-v1 episode (docs/superpowers/specs/2026-12-25-drive-real-places-design.md §2): the importer's
// scenario of the place plus one arrival, the driven car. Nothing else of the scenario changes, so the traffic, the signal plan and
// the scenario id are those of the place without the port. Everything is read from local files; nothing is downloaded.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { corridorPackageFiles, packageMap } from "../research/corridor-package.mjs";
import { createLaneNetwork } from "../research/road-map.mjs";
import { DEMAND_WARMUP_S, routeDesiredMps } from "../research/site-demand.mjs";
import { createApproximateSiteScenario } from "../research/site-scenario.mjs";
import { selectSite, selectSiteBounds, placeArea } from "../research/site-selection.mjs";
import { vehicleBodies, withBodyVariants } from "../research/vehicle-bodies.mjs";
import { drivenZones } from "./driven-zones.mjs";
import { cachedPlan } from "./plan-cache.mjs";
import { CAR } from "../research/site-stop-clearance.mjs";
import { countryOf } from "../studio/js/render/signal-styles.js";
import { demandDefault, PLACES } from "../studio/js/places.js";

export const EGO_ID = "ego";
export const TRAFFIC_LEVELS = ["none", "trips", "quiet", "normal", "peak"];
// ASSUMED: how long the car may wait outside a full entrance after its entry time, and how long without 1 m of progress ends the run.
const ENTRY_CAP_S = 300;
const EGO_BLOCKED_S = 180;
export const PLACE_KEYS = new Set(["id", "area", "seed", "traffic", "pedestrians", "entry", "exit", "entry_time_s", "duration_s",
  "signal_timing", "visibility", "ground_truth", "range_sensors"]);
// What a place is where its spec does not say.
export const PLACE_DEFAULTS = { seed: 1, traffic: "normal", pedestrians: "none", signal_timing: false, visibility: false, ground_truth: false };
const AREA_KEYS = new Set(["lat", "lon", "half_size_m", "snapshot", "surroundings", "driving_side"]);
const root = fileURLToPath(new URL("..", import.meta.url));

export class PlaceError extends Error {}
const requirePlace = (ok, message) => { if (!ok) throw new PlaceError(message); };
const readLocal = path => {
  try {
    return readFileSync(resolve(root, path));
  } catch (error) {
    throw new PlaceError(`cannot read ${path}: ${error.message} (snapshots are local files; nothing is downloaded)`);
  }
};

// The snapshot, area and importer settings of a place id of studio/js/places.js, "hsinchu", or an area with a local snapshot.
function placeInput({ id, area }) {
  requirePlace((id === undefined) !== (area === undefined), "give either place.id or place.area");
  if (area !== undefined) {
    for (const key of Object.keys(area)) requirePlace(AREA_KEYS.has(key), `unknown place.area field ${key}`);
    requirePlace([area.lat, area.lon, area.half_size_m].every(Number.isFinite) && typeof area.snapshot === "string",
      "place.area needs lat, lon, half_size_m and snapshot (a local OSM JSON file)");
    return { bytes: readLocal(area.snapshot), area: selectSite(`${area.lat},${area.lon}`, area.half_size_m).area, known: undefined,
      settings: { ...(area.driving_side && { drivingSide: area.driving_side }),
        ...(area.surroundings && { walkSource: readLocal(area.surroundings) }) },
      surroundings: area.surroundings };
  }
  if (id === "hsinchu") {
    return { bytes: readLocal("studio/fixtures/hsinchu-station-800x600.json"), known: undefined, settings: {}, surroundings: undefined,
      area: selectSiteBounds(JSON.parse(readLocal("studio/fixtures/hsinchu-bounds.json"))).area };
  }
  const known = PLACES.find(row => row.id === id && row.snapshots.length);
  requirePlace(known, `unknown place ${id}; places with a snapshot: ${[...PLACES.filter(row => row.snapshots.length).map(row => row.id), "hsinchu"].join(", ")}`);
  // As the Studio does (studio/server.mjs): a known place's footways and crossings are read too, they are where cars stop.
  return { bytes: readLocal(known.snapshots[0].path), area: placeArea(known), known,
    settings: { drivingSide: known.drivingSide, ...(known.surroundings && { walkSource: readLocal(known.surroundings) }) },
    // Buildings hide cars from the driver. A place without a second snapshot has them in its road snapshot.
    surroundings: known.surroundings ?? known.snapshots[0].path, footprints: known.footprints };
}

export const laneLength = lane => lane.centerline_m.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - lane.centerline_m[i][0],
  point[1] - lane.centerline_m[i][1]), 0);

// Why the car cannot start on an entry lane, or null. With lights the core takes no vehicle longer than its first lane
// (world/scenario.cpp resolve_arrival_route); a lane that leads nowhere but to itself has no drive on it.
function unusable(map, network, lane, exits) {
  if (map.signal_groups?.length && laneLength(lane) < CAR.length) return "it is shorter than the car";
  const routeTo = network.routesFrom(lane.id, "car");
  return exits.some(end => end !== lane.id && routeTo(end)) ? null : "no road out can be reached from it";
}

// Lanes where a car can come into the area and leave it: nothing leads into the one, the other leads nowhere. Only entries a drive
// can be started on are listed.
export function entriesAndExits(map, network = createLaneNetwork(map)) {
  const led = new Set(map.lanes.flatMap(lane => lane.successors ?? []));
  const car = lane => !lane.allowed_types || lane.allowed_types.includes("car");
  const ids = lanes => lanes.filter(car).map(lane => lane.id).sort();
  const exits = ids(map.lanes.filter(lane => !(lane.successors ?? []).length));
  const into = map.lanes.filter(lane => !led.has(lane.id) && car(lane));
  return { entries: ids(into.filter(lane => !unusable(map, network, lane, exits))), exits };
}

// The car's entry, exit and lane path. A named entry or exit is kept; the other end (or both) is the pair with the longest path
// that crosses a junction (ASSUMED default, so that there is something to drive through). The core routes the car itself; this path
// only chooses the ends and the speed.
function chooseRoute(map, entry, exit) {
  const network = createLaneNetwork(map);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const { entries, exits } = entriesAndExits(map, network);
  if (entry !== undefined && lanes.has(entry) && !entries.includes(entry)) {
    const why = unusable(map, network, lanes.get(entry), exits);
    requirePlace(!why, `entry ${entry} cannot be driven from: ${why}; entries: ${entries.join(", ")}`);
  }
  for (const [name, id] of [["entry", entry], ["exit", exit]]) {
    requirePlace(id === undefined || lanes.has(id), `${name} ${id} is not a lane of this place; entries: ${entries.join(", ")}; exits: ${exits.join(", ")}`);
  }
  const movements = new Set((map.movements ?? []).map(row => `${row.incoming_lane_id}>${row.outgoing_lane_id}`));
  let best = null;
  // Not back out the way it came in, unless both ends are named or there is no other drive: the same way can also be the road
  // straight through.
  for (const sameWay of [false, true]) {
    if (best) break;
    for (const start of entry === undefined ? entries : [entry]) {
      const routeTo = network.routesFrom(start, "car");
      for (const end of exit === undefined ? exits : [exit]) {
        if (start === end || !sameWay && (entry === undefined || exit === undefined) && lanes.get(start).source_way_id === lanes.get(end).source_way_id) continue;
        const path = routeTo(end);
        if (!path) continue;
        const crosses = path.some((id, i) => i && movements.has(`${path[i - 1]}>${id}`)) ? 1 : 0;
        const length = path.reduce((sum, id) => sum + laneLength(lanes.get(id)), 0);
        if (!best || crosses > best.crosses || crosses === best.crosses && length > best.length) best = { start, end, path, crosses, length };
      }
    }
  }
  if (best) return best;
  // A named pair the successor graph does not join may still be reached with a lane change: the core decides.
  if (entry !== undefined && exit !== undefined) return { start: entry, end: exit, path: [entry, exit], length: null };
  const reachable = entry === undefined ? entries : exits.filter(id => network.findRoute(entry, id, "car"));
  throw new PlaceError(`no car route for entry ${entry ?? "(any)"} and exit ${exit ?? "(any)"}; ` +
    `${entry === undefined ? `entries: ${reachable.join(", ")}` : `exits reachable from ${entry}: ${reachable.join(", ")}`}`);
}

// The local files a place is made of (placeInput); a height record of the place's own comes besides (site-vertical-profiles.mjs).
export function placeFiles({ id, area }) {
  if (area) return [area.snapshot, area.surroundings].filter(Boolean);
  if (id === "hsinchu") return ["studio/fixtures/hsinchu-station-800x600.json", "studio/fixtures/hsinchu-bounds.json"];
  const known = PLACES.find(row => row.id === id);
  return [known.snapshots[0].path, known.surroundings, known.footprints].filter(Boolean);
}

// What there is to drive, for a program that has not chosen yet: the places with a snapshot, or one place's entries, exits and
// the pairs of them a route joins without a lane change. traffic: the level the Studio's form uses at that place.
export function describePlaces(spec) {
  const level = id => { const found = id === "hsinchu" ? "normal" : demandDefault(PLACES.find(row => row.id === id));
    return found === "none" ? "trips" : found; };
  if (spec === undefined) {
    return { places: [...PLACES.filter(row => row.snapshots.length).map(row => row.id), "hsinchu"].map(id => ({ id, traffic: level(id) })) };
  }
  requirePlace(spec !== null && typeof spec === "object" && !Array.isArray(spec), "place must be an object");
  for (const key of Object.keys(spec)) requirePlace(key === "id" || key === "area", `describe takes place.id or place.area, not ${key}`);
  const input = placeInput(spec);
  // The settings of a build at the normal level, so that the plan kept for one serves the other.
  const { map } = cachedPlan(input.bytes, input.area, { ...input.settings, trafficProfile: "mixed", demand: "normal", pedestrians: "none" }).plan;
  const network = createLaneNetwork(map), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const { entries, exits } = entriesAndExits(map, network);
  const routesOf = new Map(entries.map(entry => [entry, network.routesFrom(entry, "car")]));
  const routes = entries.flatMap(entry => exits.flatMap(exit => {
    if (entry === exit) return [];
    const path = routesOf.get(entry)(exit);
    return path ? [{ entry, exit, length_m: Math.round(path.reduce((sum, id) => sum + laneLength(lanes.get(id)), 0)) }] : [];
  }));
  return { entries, exits, routes, ...(spec.id !== undefined && { traffic: level(spec.id) }) };
}

/** When the car comes in where nobody says, seconds. */
export const entryTimeOf = traffic => ["none", "trips"].includes(traffic) ? 1 : DEMAND_WARMUP_S;

/** A build of buildPlace -> its map without the zones made for the driven car, and those zones before the car's exit leaves some out; for a
 *  stored place (place-kit.mjs). */
export const placeParts = new WeakMap();

// mark(part): called when a part of the work is done (port/measure/av-speed.mjs times them).
// planCache: the directory that keeps plans (plan-cache.mjs).
export function buildPlace(spec, { mark = () => {}, planCache } = {}) {
  requirePlace(spec !== null && typeof spec === "object" && !Array.isArray(spec), "place must be an object");
  for (const key of Object.keys(spec)) requirePlace(PLACE_KEYS.has(key), `unknown place field ${key}`);
  const { seed = PLACE_DEFAULTS.seed, traffic = PLACE_DEFAULTS.traffic, pedestrians = PLACE_DEFAULTS.pedestrians, duration_s: durationS } = spec;
  requirePlace(Number.isSafeInteger(seed) && seed >= 0, `place.seed must be a whole number >= 0, got ${seed}`);
  requirePlace(TRAFFIC_LEVELS.includes(traffic), `place.traffic must be one of ${TRAFFIC_LEVELS.join(", ")}`);
  requirePlace(durationS === undefined || Number.isFinite(durationS) && durationS > 0, "place.duration_s must be a positive number");
  const input = placeInput(spec);
  mark("read");
  // "none" is the place as planned for normal traffic (its clock and signal timing) with every other vehicle taken out.
  const demand = traffic === "trips" ? "none" : traffic === "none" ? "normal" : traffic;
  const { plan, cached } = cachedPlan(input.bytes, input.area, { ...input.settings, trafficProfile: "mixed", demand, pedestrians },
    { directory: planCache });
  mark(cached ? "stored_plan" : "plan");
  requirePlace(plan.canExport, `the place cannot be run: ${plan.diagnostics.filter(row => row.level === "blocking").map(row => row.code).join(", ")}`);
  const scenario = createApproximateSiteScenario(plan, { seed, mixPlace: input.known, ...(durationS !== undefined && { durationSeconds: durationS }) });
  mark("scenario");

  const stepS = scenario.manifest.step_ns / 1e9;
  const entryTimeS = spec.entry_time_s ?? entryTimeOf(traffic);
  requirePlace(Number.isFinite(entryTimeS) && entryTimeS >= 0, "place.entry_time_s must be a number >= 0");
  const entryTick = Math.max(1, Math.round(entryTimeS / stepS));
  const durationTicks = scenario.manifest.duration_ticks;
  requirePlace(entryTick < durationTicks, `place.entry_time_s ${entryTimeS} is not inside the run of ${durationTicks * stepS} s`);

  const map = JSON.parse(JSON.stringify(packageMap(scenario))); // map.json as the core reads it (calendar turn rules compiled)
  const route = chooseRoute(map, spec.entry, spec.exit);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const ego = { id: EGO_ID, tick: entryTick, type: "car", start_lane_id: route.start, end_lane_id: route.end,
    desired_mps: routeDesiredMps(route.path.map(id => lanes.get(id))) };
  const others = traffic === "none" ? [] : scenario.arrivals;
  requirePlace(!others.some(row => row.id === EGO_ID), "the place already has a vehicle called ego");
  withBodyVariants([ego], scenario.map, countryOf);
  const physics = scenario.manifest.closed_loop.crash_physics;
  if (physics) Object.assign(physics.vehicle_bodies ??= {}, vehicleBodies([ego]));
  else delete ego.variant;
  const after = others.findIndex(row => row.tick > entryTick);
  scenario.arrivals = after < 0 ? [...others, ego] : [...others.slice(0, after), ego, ...others.slice(after)];
  if (spec.range_sensors !== undefined) {
    requirePlace(Array.isArray(spec.range_sensors) && spec.range_sensors.length, "place.range_sensors must be a non-empty array");
    scenario.range_sensors = { sensors: spec.range_sensors.map(row => ({ ...row, mount: { ...row.mount, agent_id: EGO_ID } })) };
  }
  const { elements } = JSON.parse(input.bytes);
  const wayTags = new Map(elements.filter(row => row.type === "way").map(row => [row.id, row.tags ?? {}]));
  // Only changes after which the car's exit can still be reached: the core puts off any other (target_route_unavailable).
  const network = createLaneNetwork(map);
  const everyZone = drivenZones(map, wayTags, elements), zones = everyZone.filter(zone => network.findRoute(zone.target_lane_id, route.end, "car",
    { excludedLanes: new Set([zone.source_lane_id]) })); // as the core searches
  if (zones.length) scenario.map = { ...scenario.map, driven_lane_change_zones: zones };
  const files = corridorPackageFiles(scenario);
  const hash = createHash("sha256");
  for (const [name, text] of files) hash.update(name).update("\0").update(text);
  mark("package");
  const made = {
    scenario, files, scenarioSha256: hash.digest("hex"), schedule: new Map(),
    ego: { id: EGO_ID, entryTick, route: { start_lane_id: route.start, end_lane_id: route.end }, desired_mps: ego.desired_mps },
    limits: { durationTicks, entryCapTicks: Math.round(ENTRY_CAP_S / stepS), egoBlockedS: EGO_BLOCKED_S },
    place: { id: spec.id ?? null, seed, traffic, pedestrians, entry: route.start, exit: route.end, signalTiming: spec.signal_timing === true,
      visibility: spec.visibility === true, groundTruth: spec.ground_truth === true, surroundings: input.surroundings ? readLocal(input.surroundings) : null,
      footprints: input.footprints ? readLocal(input.footprints) : null,
      country: countryOf(scenario.map) },
  };
  placeParts.set(made, { map, everyZone });
  return made;
}
