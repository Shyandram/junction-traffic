// A stored place: all of a real place that does not depend on the seed, on where the car comes in and goes out, or on what its program is
// told. junction_place (native/map/place_*.cpp) makes from it, without Node, the directory that drive-package.mjs writes, for any
// of those; JavaScript makes it once for each place, traffic level, pedestrian level and duration.
//   node place-kit.mjs PLACE FILE      PLACE as for drive-package.mjs; what it says of the seed, the ends and the program is left out
//   junction_place FILE PLACE DIRECTORY
// The file: a line "junction-place-kit-v1 <sha256 of the rest>", a line of JSON, and the texts that line gives the place of. It names the
// program and map files it was made with; junction_place refuses it where one of them has changed.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

import { PUBLISHED_PLANS, PUBLISHED_SPLITS } from "../research/site-signal-published.mjs";
import { DEMAND_LEVELS } from "../research/site-demand.mjs";
import { FREEWAY_HIGHWAYS } from "../research/site-osm.mjs";
import { roadLength } from "../research/site-geometry.mjs";
import { approximateSignalPlans, controllerOf, drainTicks, scenarioParts, SITE_TRAFFIC_PROFILES } from "../research/site-scenario.mjs";
import { LOOKAHEAD_M, MIN_GAP_S, pairApproaches, PLAN_FIGURES } from "../research/site-signal-timing.mjs";
import { compileTurnCalendar } from "../research/site-turn-calendar.mjs";
import { queueBackM } from "../research/site-walk-phases.mjs";
import { WALKER_RATES, WALKER_SPEED_MPS } from "../research/site-walkers.mjs";
import { vehicleBodies } from "../research/vehicle-bodies.mjs";
import { CAR } from "../research/site-stop-clearance.mjs";
import { signalTimingFor } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";
import { LIGHT } from "../studio/js/drive-info.js";
import { WAIT_LABELS } from "../studio/js/sources/common.js";
import { hashFiles, packagerFiles, placeProgram } from "./drive-package.mjs";
import { placeMap, zonePieces } from "./place-map.mjs";
import { buildPlace, EGO_ID, entriesAndExits, entryTimeOf, laneLength, PLACE_DEFAULTS, PLACE_KEYS, placeParts } from "./place.mjs";
import { visibilityScene } from "./visibility.mjs";

export const KIT_FORMAT = "junction-place-kit-v1";
// What a drive may choose of a place whose kit is stored already.
const CHOSEN = ["seed", "entry", "exit", "entry_time_s", "signal_timing", "visibility", "ground_truth", "range_sensors"];
export const kitPlace = spec => Object.fromEntries(Object.entries({ traffic: PLACE_DEFAULTS.traffic, pedestrians: PLACE_DEFAULTS.pedestrians, ...spec })
  .filter(([key]) => !CHOSEN.includes(key)));

// JSON with -0 kept: the sign can turn an angle.
export const exact = value => JSON.stringify(value, (_, item) => Object.is(item, -0) ? JSON.rawJSON("-0") : item);
const sha256 = data => createHash("sha256").update(data).digest("hex");

/** What is stored of a build of buildPlace, by name; texts: the parts of the files that never change. Nothing in it may depend on the
 *  seed, the ends or what the program is told (place-kit.test.mjs). */
export function kitOf(build) {
  const { scenario, files, limits, place } = build;
  const { plan, demand, keyRows, overrides, motorcyclePercent } = scenarioParts.get(scenario), { map, everyZone } = placeParts.get(build);
  const texts = {}, put = (name, text) => { texts[name] = text; return name; };
  const file = name => files.find(([row]) => row === name)?.[1];
  const inner = (value, depth) => JSON.stringify(value, null, 2).replaceAll("\n", `\n${"  ".repeat(depth)}`);

  // map.json and the map a reset tells, key by key. Signals and give-way rules follow the flows of a demand; the driven car's zones its exit.
  const flowing = new Set(demand ? ["yield_rules", "signal_groups", "import_metadata"] : []);
  const whole = { ...map };
  if (demand && !plan.map.yield_rules) delete whole.yield_rules; // made of the flows alone, and then the last key
  // With trips the seed decides how long the run is, and so how much of a rule that holds by the clock is written: kept to the longest run.
  const trips = !demand && tripsOf(plan, motorcyclePercent), timed = trips && scenario.map.route_restrictions?.some(rule => rule.calendar);
  const mapKeys = Object.keys(whole).map(key => ({ key, ...(!flowing.has(key) && !(timed && key === "route_restrictions") && { text: put(`map ${key}`, inner(whole[key], 1)) }) }));
  const told = placeMap({ ...whole, ...(everyZone.length && { lane_change_zones: whole.lane_change_zones ?? [] }) });
  const toldKeys = ["lanes", "movements", "stop_lines", "crosswalks", "waiting_areas", "lane_change_zones", "signal_groups", "yield_rules", "stop_controls",
    "all_way_stops", "unsignalized_junctions"].map(key => ({ key, ...(key !== "lane_change_zones" && !flowing.has(key) && told[key] !== undefined && { text: put(`told ${key}`, JSON.stringify(told[key])) }) }));

  const index = new Map(map.lanes.map((lane, i) => [lane.id, i])), joined = new Set((map.movements ?? []).map(row => `${row.incoming_lane_id}>${row.outgoing_lane_id}`));
  const car = lane => !lane.allowed_types || lane.allowed_types.includes("car");
  const { entries, exits } = entriesAndExits(map);
  const network = { entries, exits, signals: Boolean(map.signal_groups?.length), car_length_m: CAR.length,
    lanes: map.lanes.map(lane => [lane.id, car(lane) ? 1 : 0, laneLength(lane), JSON.stringify(lane.source_way_id) ?? "", FREEWAY_HIGHWAYS.has(lane.source_highway) ? 1 : 0,
      lane.speed_limit_mps ?? null, lane.source_speed_mps ?? null, (lane.successors ?? []).map(id => index.get(id)), (lane.successors ?? []).map(id => joined.has(`${lane.id}>${id}`) ? 1 : 0)]),
    // Turn rules in force all the time; the others are not asked by a search (createLaneNetwork).
    rules: (map.route_restrictions ?? []).filter(row => !row.active_ticks && (!row.applies_to_types || row.applies_to_types.includes("car")) && !row.except_types?.includes("car"))
      .map(({ kind, lane_groups }) => ({ kind, groups: lane_groups.map(group => group.map(id => index.get(id))) })) };
  const own = (whole.lane_change_zones ?? []).filter(zone => zone.source_then);
  const pieces = zonePieces({ ...map, lane_change_zones: [...own, ...everyZone] });
  const zones = everyZone.map((zone, i) => ({ id: zone.id, from: index.get(zone.source_lane_id), to: index.get(zone.target_lane_id), text: put(`zone ${i}`, inner(zone, 2)),
    told: put(`zone told ${i}`, JSON.stringify(zone)), ...(pieces.has(zone.id) && { pieces: Object.fromEntries(pieces.get(zone.id)) }) }));

  // The manifest, with what a seed decides emptied.
  const manifest = JSON.parse(file("manifest.json")), { generation, closed_loop: loop } = manifest;
  delete loop.range_sensors;
  Object.assign(manifest, { scenario_id: "", ...(!demand && { duration_ticks: 0 }) });
  const named = !demand && "duration_seconds" in overrides; // the length of the run, where the trips decide it
  Object.assign(generation, { seed: 0, trips: 0, ...(named && { duration_seconds: 0 }), ...(!demand && { routes: [] }) });
  if (loop.wreck_clearance) loop.wreck_clearance.seed = 0;
  if (loop.crash_physics) loop.crash_physics.vehicle_bodies = {};
  const key = keyRows.map((row, i) => i === 2 ? "seed" : i === 3 ? "trips" : row === overrides ? "overrides" : row?.traffic_profile && row.routes ? "routes" : [JSON.stringify(row)]);

  const look = countryData(place.country);
  const bodies = Object.fromEntries(["car", "motorcycle"].filter(type => look.bodies[type]).map(type => [type, look.bodies[type]]));
  const kinds = [...new Set(Object.values(bodies).flat().map(([variant]) => variant))];
  const { buildings } = visibilityScene(place.surroundings, map.coordinate_frame.origin, place.country, place.footprints);
  const { buses, summary, drawn } = demand ?? {};
  if (buses) throw new Error("a stored place has no buses");
  const odd = (whole.signal_groups ?? []).find(row => /^\d+$/.test(row.id));
  if (odd) throw new Error(`the direct path cannot name a signal group ${odd.id}, a whole number`);
  return { texts, head: {
    fields: [...PLACE_KEYS], ego: EGO_ID, step_ns: manifest.step_ns, entry_time_s: entryTimeOf(place.traffic), empty: place.traffic === "none",
    limits: { step_s: manifest.step_ns / 1e9, entry_cap_ticks: limits.entryCapTicks, blocked_s: limits.egoBlockedS, blocked_ticks: Math.round(limits.egoBlockedS * 1e9 / manifest.step_ns) },
    ...(demand ? { duration_ticks: limits.durationTicks } : { trips, ...(timed && { timed_rules: timedRules(scenario, trips.longest) }) }),
    ...(demand && { demand: demandOf(drawn), signals: signalsOf(plan, whole.import_metadata) }),
    ...(!demand && { signals_text: put("signals", file("signals.json")) }),
    files: files.map(([name]) => name).filter(name => name !== "range_sensors.json"), map: mapKeys, told: toldKeys,
    told_zones: put("told zones", (whole.lane_change_zones ?? []).map(zone => JSON.stringify(zone)).join(",")), has_told_zones: whole.lane_change_zones !== undefined,
    zone_pieces: Object.fromEntries(own.map(zone => [zone.id, Object.fromEntries(pieces.get(zone.id))])),
    network, zones, manifest, key, overrides: { ...overrides, ...(named && { duration_seconds: 0 }) }, bodies: { shares: bodies, shapes: vehicleBodies(kinds.map(variant => ({ variant }))), physics: Boolean(loop.crash_physics) },
    ...(plan.walkers && { walkers: { rate: WALKER_RATES[plan.walkers.level], scale: plan.walkers.scale ?? 1, speed: WALKER_SPEED_MPS,
      terminals: plan.walkers.terminals.map(row => [row.id, row.component, row.position_m]) } }),
    buildings: put("buildings", JSON.stringify(buildings)), wait_words: put("wait words", JSON.stringify(WAIT_LABELS)), light_words: put("light words", JSON.stringify(LIGHT)),
  } };
}

// A run without demand: its batch of trips, one after another over the routes.
function tripsOf(plan, percent) {
  const { trips, spacing } = SITE_TRAFFIC_PROFILES[plan.trafficProfile], region = plan.map.import_metadata.area.bounds !== undefined;
  const drain = drainTicks(plan.map, plan.routes, trips, approximateSignalPlans(plan.map, plan.pedestrianRules));
  return { trips, spacing, region, ...(percent !== undefined && { motorcycle_percent: percent }), drain, routes: plan.routes,
    longest: Math.max(36000, 10 + trips * (spacing[0] + spacing[1]) + Math.max(3000, drain)) }; // no run is longer: at most an hour, or the trips and their drain
}

// The turn rules as packageMap writes them for a run of `ticks`.
function timedRules({ map, manifest }, ticks) {
  const evaluate = compileTurnCalendar(manifest.turn_calendar, manifest.step_ns, ticks);
  return map.route_restrictions.map(({ calendar, ...rule }) => calendar ? { ...rule, active_ticks: evaluate(calendar), timed: true } : rule);
}

// The entries and what can be drawn at each; the routes in one list.
function demandOf(drawn) {
  const routes = new Map(), number = route => routes.get(route) ?? routes.set(route, routes.size).get(route);
  const entries = drawn.map(({ key, vph, motorcyclePercent, choices, open }) => ({ key, vph, percent: motorcyclePercent, open: open.map(row => [row.choice, row.weight]),
    choices: choices.map(({ weight, barred, starts }) => ({ weight, barred, starts: starts.map(rows => rows.map(number)) })) }));
  return { entries, routes: [...routes.keys()].map(({ car, motorcycle, desired_mps }) => ({ car, motorcycle, desired_mps })) };
}

// What the signal stages and greens are worked out from, once the flows are known.
export function signalsOf(plan, metadata) {
  const { country, yellow_s: yellowOf, ...timing } = signalTimingFor(plan.map.import_metadata.area.origin), { map } = plan, hour = plan.countedHour ?? DEMAND_LEVELS[plan.demand].hour, { nodes } = pairApproaches(map, hour), controller = controllerOf(map);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane])), used = new Set((map.signal_groups ?? []).flatMap(group => group.movement_ids ?? []));
  const movements = map.movements.filter(movement => used.has(movement.id)), numbers = new Map(), number = lane => numbers.get(lane) ?? numbers.set(lane, numbers.size).get(lane);
  const moves = movements.map(movement => [movement.id, number(movement.incoming_lane_id), number(movement.outgoing_lane_id), movement.path_m.map(([x, y]) => [x, y])]);
  const width = lane => map.lanes.filter(row => row.source_segment_id === lane.source_segment_id).reduce((sum, row) => sum + row.width_m, 0);
  const walks = new Map((map.crosswalks ?? []).filter(row => row.signal_group_id).map(row => [row.signal_group_id, row]));
  const { diagnostics, controls_resolved, field_controls_verified, model_status } = metadata;
  return { hour, country, timing, plan: countryData(country).signalPlan, no_speed_yellow_s: yellowOf(-Infinity), origin: map.import_metadata.area.origin,
    lanes: [...numbers.keys()].map(id => { const lane = lanes.get(id), speed = lane.source_speed_mps;
      return { id, line: [lane.centerline_m[0], lane.centerline_m[1], lane.centerline_m.at(-2), lane.centerline_m.at(-1)].map(([x, y]) => [x, y]),
        speed: speed ?? null, ...(Number.isFinite(speed) && { yellow_s: yellowOf(speed) }), width: width(lane) }; }),
    movements: moves, groups: map.signal_groups ?? [], controllers: (map.signal_groups ?? []).map(group => String(controller(group.source_node_id))),
    walk_lengths: Object.fromEntries((map.signal_groups ?? []).filter(group => group.crossing_role === "pedestrian")
      .map(({ id }) => [id, roadLength(walks.get(id).path_m) + queueBackM(walks.get(id))])),
    nodes, yield_rules: map.yield_rules ?? null, gap: { min_gap_s: MIN_GAP_S, priority_lookahead_m: LOOKAHEAD_M },
    figures: PLAN_FIGURES, metadata: map.import_metadata, metadata_after: { controls_resolved, field_controls_verified, model_status, diagnostics },
    published_plans: PUBLISHED_PLANS, published_splits: PUBLISHED_SPLITS };
}

// The sources junction_place is built from, as native/map/place_sources.cmake hashes them: a program built from others refuses the file.
function nativeSources() {
  const directory = new URL("../native/map/", import.meta.url);
  const files = readdirSync(directory).filter(name => /^(js|place)_.*\.(cpp|h)$/.test(name)).sort();
  return sha256(files.map(name => `${name} ${sha256(readFileSync(new URL(name, directory)))}\n`).join(""));
}

/** The bytes of the stored place of `spec`. */
export const placeKit = (spec, { program = hashFiles(packagerFiles()), planCache } = {}) =>
  kitOfBuild(buildPlace(kitPlace(spec), { planCache }), spec, program);

/** The same of a build of any seed; without a program it names no files. */
export function kitOfBuild(build, spec, program) {
  const place = kitPlace(spec), { head, texts } = kitOf(build);
  const at = {}, parts = [];
  let from = 0;
  for (const [name, text] of Object.entries(texts)) {
    const bytes = Buffer.from(text);
    at[name] = [from, bytes.length];
    parts.push(bytes);
    from += bytes.length;
  }
  const rest = Buffer.concat([Buffer.from(`${exact({ place, defaults: PLACE_DEFAULTS, program: program ? placeProgram(place, program) : {}, native: nativeSources(), ...head, texts: at })}\n`), ...parts]);
  return Buffer.concat([Buffer.from(`${KIT_FORMAT} ${sha256(rest)}\n`), rest]);
}

export function writePlaceKit(spec, path, options) {
  const bytes = placeKit(spec, options), aside = `${path}.${randomUUID()}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(aside, bytes);
    renameSync(aside, path);
  } finally {
    rmSync(aside, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) writePlaceKit(JSON.parse(process.argv[2]), process.argv[3]);
