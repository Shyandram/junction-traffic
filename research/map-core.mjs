// The map step in C++ (native/map), stage by stage; docs/superpowers/specs/2026-12-27-map-to-scene-cpp-design.md. JavaScript is the reference
// and what runs unless asked otherwise:
//   JUNCTION_MAP_ADDON=<junction_map.node>   the built addon
//   JUNCTION_MAP_STEP=cpp                    the stages that are ported run there
//   JUNCTION_MAP_STEP=check                  both run, a difference of one bit is an error, and JavaScript's result is used
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { countryForPoint } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";
import { CLASS_MIN_RADIUS_M } from "./junction-pose-invariants.mjs";
import { validateTurnCalendarClock } from "./site-turn-calendar.mjs";

export const mapStep = process.env.JUNCTION_MAP_STEP || "js";
if (!["js", "cpp", "check"].includes(mapStep)) throw new Error(`JUNCTION_MAP_STEP must be js, cpp or check, not ${mapStep}`);
export const mapAddonPath = process.env.JUNCTION_MAP_ADDON && resolve(process.env.JUNCTION_MAP_ADDON);
if (mapStep !== "js" && !mapAddonPath) throw new Error(`JUNCTION_MAP_STEP=${mapStep} needs JUNCTION_MAP_ADDON, the path of junction_map.node`);
export const mapCore = mapStep === "js" ? null : createRequire(import.meta.url)(mapAddonPath);
// How often each stage ran there, was compared, and was left to JavaScript because the input has something the C++ does not know.
export const mapCounts = { cpp: 0, compared: 0, left: 0, roads: { cpp: 0, compared: 0, left: 0, why: {} },
  places: 0 }; // stored places opened there and compared (port/drive-package.mjs)

// ---- lane ends (research/site-stop-clearance.mjs moveLaneEnds; native/map/lane_ends.h)

const SIDES = ["centerline_m", "left_boundary_m", "right_boundary_m"];
const WORDS = ["junction_path_folded", "junction_turn_below_design_vehicle", "stop_position_not_clear", "stop_position_not_clear_of_riders",
  "u_turn", "roundabout", "stop_line", "short_lanes", "no_room"]; // as in native/map/node_binding.cpp
const isLine = line => Array.isArray(line) && line.length >= 2 && line.every(p => p.length === 3 && p.every(Number.isFinite));

// The input as numbers, or null where it holds what the C++ does not take (points of two coordinates, another way to read headings).
function packLaneEnds(lanes, pairs, headingOf, { ruled, limits, junctions, standing }) {
  if (!headingOf.ofChord || !lanes.every(lane => isLine(lane.centerline_m) && SIDES.slice(1).every(side => !lane[side] || isLine(lane[side])))) return null;
  const numberOf = () => { const known = new Map(); return value => known.get(value) ?? known.set(value, known.size).get(value); };
  // Lanes are grouped there by `${segment}:${direction}`, so by their text; nodes are compared as they are.
  const segment = numberOf(), direction = numberOf(), node = numberOf(), index = new Map(lanes.map((lane, i) => [lane.id, i]));
  const out = [lanes.length, pairs.length, junctions.size, standing.length, standing.width];
  for (const lane of lanes) {
    const types = lane.allowed_types;
    out.push(lane.width_m ?? 0, segment(`${lane.source_segment_id}`), direction(`${lane.source_direction}`), node(lane.source_start_node),
      (types?.includes("car") ?? true ? 1 : 0) | (types?.includes("motorcycle") ? 2 : 0) | (lane.source_junction ? 4 : 0) | (ruled.has(lane.id) ? 8 : 0) |
      (limits.has(lane.id) ? 16 : 0), limits.get(lane.id) ?? 0);
    for (const side of SIDES) {
      out.push(lane[side]?.length ?? 0);
      for (const [x, y, z] of lane[side] ?? []) out.push(x, y, z);
    }
  }
  for (const pair of pairs) out.push(node(pair.node), index.get(pair.from), index.get(pair.to));
  for (const [id, { at, roads }] of junctions) {
    out.push(node(id), at.length, roads.length);
    for (const p of at) out.push(p[0], p[1]);
    for (const { half, points } of roads) {
      out.push(half, points.length);
      for (const p of points) out.push(p[0], p[1]);
    }
  }
  return Float64Array.from(out);
}

// What came back: { lines: for each lane, for each side the new line or undefined, found: the diagnostics, kept: [{ from, to, path }] }.
// Points that were there before are the same arrays, as in JavaScript.
function unpackLaneEnds(numbers, lanes, pairs) {
  let at = 0;
  const next = () => numbers[at++];
  const lines = lanes.map(lane => SIDES.map(side => !next() ? undefined : Array.from({ length: next() }, () => {
    const source = next(), point = [next(), next(), next()];
    return source < 0 ? point : lane[side][source];
  })));
  const list = () => Array.from({ length: next() }, next);
  const found = Array.from({ length: next() }, () => {
    const code = WORDS[next()], rows = list(), reasons = list().map(i => WORDS[i]);
    const movements = () => ({ movement_ids: rows.map(i => `join:${pairs[i].from}>${pairs[i].to}`) });
    return [code, code === "junction_path_folded" ? movements() : code === "junction_turn_below_design_vehicle" ? { ...movements(), reasons }
      : { lane_ids: rows.map(i => lanes[i].id) }];
  });
  const kept = Array.from({ length: next() }, () => {
    const from = next(), to = next(), radius = next(), kink = next();
    const points = Array.from({ length: next() }, () => { next(); return [next(), next(), next()]; });
    return { from, to, points, min_radius_m: Number.isNaN(radius) ? null : radius, ...(!Number.isNaN(kink) && { kink_rad: kink }) };
  });
  return { lines, found, kept };
}

const isSame = (a, b) => Object.is(a, b) || typeof a === "object" && typeof b === "object" && a !== null && b !== null &&
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key, i) => Object.keys(b)[i] === key && isSame(a[key], b[key]));

// The passes over the lane ends. inJavaScript() makes them there, changing `lanes` and telling `keep`; geometry holds the paths it built.
// minimum_m: what the diagnostic of tight turns says beside its rows.
export function passLaneEnds({ lanes, pairs, headingOf, options, geometry, keep, minimum_m }, inJavaScript) {
  const input = mapCore && packLaneEnds(lanes, pairs, headingOf, options);
  if (!input) {
    if (mapCore) mapCounts.left++;
    return inJavaScript();
  }
  const before = lanes.map(lane => SIDES.map(side => lane[side]));
  const { lines, found, kept } = unpackLaneEnds(mapCore.moveLaneEnds(input), lanes, pairs);
  const told = found.map(([code, detail]) => ["approximation", code, { ...(code === "junction_turn_below_design_vehicle" && { minimum_m }), ...detail }]);
  // A path begins with the very point its lane ends with, and ends with the one the next begins with.
  const pathOf = ({ from, to, points, ...rest }) => ({ path_m: [lanes[from].centerline_m.at(-1), ...points.slice(1, -1), lanes[to].centerline_m[0]], ...rest });
  if (mapStep === "cpp") {
    mapCounts.cpp++;
    lanes.forEach((lane, i) => SIDES.forEach((side, k) => { if (lines[i][k]) lane[side] = lines[i][k]; }));
    for (const row of kept) geometry.keep(lanes[row.from].centerline_m, lanes[row.to].centerline_m, pathOf(row));
    for (const row of told) keep(...row);
    return;
  }
  const js = [];
  inJavaScript((...row) => { js.push(row); keep(...row); });
  mapCounts.compared++;
  const differs = what => { throw new Error(`the C++ map step differs from JavaScript: ${what}`); };
  lanes.forEach((lane, i) => SIDES.forEach((side, k) => {
    const old = before[i][k], mine = lines[i][k];
    if (lane[side] === old ? mine : !mine || mine.length !== lane[side].length || !mine.every((p, n) =>
      old.includes(p) || old.includes(lane[side][n]) ? p === lane[side][n] : isSame(p, lane[side][n]))) differs(`${side} of ${lane.id}`);
  }));
  if (!isSame(js, told)) differs(`diagnostics ${JSON.stringify(told)} for ${JSON.stringify(js)}`);
  const index = new Map(lanes.map((lane, i) => [lane.id, i])), had = new Map(kept.map(row => [`${row.from}>${row.to}`, row]));
  const asked = new Map(pairs.map(pair => [`${index.get(pair.from)}>${index.get(pair.to)}`, pair]));
  for (const [key, pair] of asked) {
    const path = geometry.kept(lanes[index.get(pair.from)].centerline_m, lanes[index.get(pair.to)].centerline_m), mine = had.get(key);
    if (Boolean(path) !== Boolean(mine) || path && !isSame(path, pathOf(mine))) differs(`the path ${pair.from} > ${pair.to}`);
  }
  if (kept.some(row => !asked.has(`${row.from}>${row.to}`))) differs("a path nobody asked for");
}

// ---- roads, junctions and right of way (research/site-osm.mjs importRoads; native/map/site_import.cpp)

// The text a snapshot was parsed from, where the parsed object is still what the text says: it need not be written again.
const snapshotTexts = new WeakMap();
export const keepSnapshotText = (source, bytes) => { snapshotTexts.set(source, bytes); return source; };
const textOf = source => snapshotTexts.get(source) ?? Buffer.from(JSON.stringify(source) ?? "");

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function clockStart(clock) { // month 0-11, weekday 0-6 from Monday, minute of the day, at the place's own time
  const { start_time, formatter } = validateTurnCalendarClock(clock), at = new Date(start_time);
  const part = Object.fromEntries(formatter.formatToParts(at).map(row => [row.type, row.value]));
  return { month: Number(new Intl.DateTimeFormat("en-GB", { timeZone: clock.time_zone, month: "numeric" }).format(at)) - 1,
    weekday: WEEKDAYS.indexOf(part.weekday), minute: Number(part.hour) * 60 + Number(part.minute) };
}

function roadSettings(area, options, laneDropCountries) {
  const { lat, lon, elevation_m } = area.origin, country = countryForPoint(lat, lon), { crossing, priority } = countryData(country);
  return { lat, lon, elevation_m, half_size_m: area.half_size_m, bounds: area.bounds, left_hand: options.drivingSide === "left", walking: Boolean(options.walkers),
    infer_lanes: Boolean(options.inferLanes), tunnels: Boolean(options.includeTunnelSections), signed_turn_yields: Boolean(options.signedTurnYields),
    lane_drop_turns: Boolean(options.laneDropTurns), ring_drop_outer: Boolean(options.ringDropOuterYields), country, crossing_half_m: crossing.half_m,
    stop_gap_min_m: crossing.stopGap_m[0], stop_gap_m: crossing.stopGap_m[1], stop_at_give_way: Boolean(crossing.stopAtGiveWay),
    lane_drop_country: laneDropCountries.includes(country), priority_law: priority.law, priority_by_class: priority.byClass,
    class_radius: CLASS_MIN_RADIUS_M, clock: options.clock && clockStart(options.clock),
    profiles: [...options.verticalProfiles ?? []].map(([way, { anchors }], sources) => ({ way, sources, anchors: anchors.flatMap(row => [row.node_id, row.up_m]) })) };
}

// native/map/site_out.cpp write(): values in the order of their fields; what is one array or object there is one here. given: things of
// the caller's that stand in the result themselves.
function unpackValue({ numbers, texts }, given) {
  const words = JSON.parse(texts), seen = [];
  let at = 0;
  const next = () => {
    switch (numbers[at++]) {
      case 0: return undefined;
      case 1: return null;
      case 2: return false;
      case 3: return true;
      case 4: return numbers[at++];
      case 5: return words[numbers[at++]];
      case 6: {
        const count = numbers[at++], out = [];
        seen.push(out);
        for (let i = 0; i < count; i++) out.push(next());
        return out;
      }
      case 7: {
        const count = numbers[at++], out = {};
        seen.push(out);
        for (let i = 0; i < count; i++) { const key = words[numbers[at++]]; out[key] = next(); }
        return out;
      }
      case 8: return seen[numbers[at++]];
      case 9: {
        const out = [numbers[at], numbers[at + 1], numbers[at + 2]];
        at += 3;
        seen.push(out);
        return out;
      }
      case 10: return given[numbers[at++]];
      default: throw new Error("the C++ map step sent something unknown");
    }
  };
  return next();
}

// Where two results differ: in a value, in the order of keys, or in which parts are one and the same object. -> path or undefined
function difference(js, cpp) {
  const twin = new Map(), taken = new Map();
  const at = (a, b, path) => {
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return Object.is(a, b) ? undefined : `${path}: ${JSON.stringify(b)} for ${JSON.stringify(a)}`;
    if (twin.has(a) || taken.has(b)) return twin.get(a) === b && taken.get(b) === a ? undefined : `${path}: another part is the same object`;
    twin.set(a, b);
    taken.set(b, a);
    const keys = Object.keys(a), own = Object.keys(b);
    if (Array.isArray(a) !== Array.isArray(b) || keys.length !== own.length || keys.some((key, i) => key !== own[i])) {
      return `${path}: ${Array.isArray(b) ? `${b.length} rows` : own} for ${Array.isArray(a) ? `${a.length} rows` : keys}`;
    }
    for (const key of keys) {
      const found = at(a[key], b[key], `${path}.${key}`);
      if (found) return found;
    }
  };
  return at(js, cpp, "");
}

// Both ways give the same parts; diagnostics go into `diagnostics` and, those that come after the walkers', into `later`.
export function importRoadsInCore({ source, area, options, diagnostics, later, walkingOn, simulationSource, laneDropCountries }, inJavaScript) {
  if (!mapCore) return inJavaScript();
  const counts = mapCounts.roads;
  const left = why => { counts.left++; counts.why[why] = (counts.why[why] ?? 0) + 1; return inJavaScript(); };
  const { crossSections, walkCrossings, walkSignals, mendShortTurns, walkers, crossingSource, verticalProfiles, includeTunnelSections } = options;
  if (crossSections?.size || walkCrossings.length || walkSignals.size || mendShortTurns) return left("options");
  const roads = simulationSource(source), walk = walkers?.source ?? crossingSource ?? roads;
  let made;
  try {
    made = mapCore.importSite(textOf(roads), walk === roads ? new Uint8Array() : textOf(walk), Buffer.from(JSON.stringify(roadSettings(area, options, laneDropCountries))));
  } catch (error) {
    if (mapStep === "check") { inJavaScript(); throw error; } // JavaScript's own message for a snapshot it refuses
    return left(error.message);
  }
  if (made.left) return left(made.left);
  const cpp = unpackValue(made, [...verticalProfiles?.values() ?? []].map(row => row.source_ids));
  if (mapStep === "check") {
    const js = inJavaScript(), { network, walking } = js;
    counts.compared++;
    const found = difference({ coverage: js.coverage, lanes: js.lanes, network, sections: js.singleLaneSections, route_restrictions: js.routeRestrictions,
      ...(!walking && js.pedestrianNetwork && { pedestrian_network: js.pedestrianNetwork }), diagnostics: [...diagnostics, ...later], before_people: diagnostics.length,
      crossing_ends: js.crossingEnds, tunnels: js.tunnelSections, roads: walking ? js.roads.map(road => road.way.id) : [],
      change_roads: !walking ? [] : js.roads.filter(({ tags }) => Object.keys(tags).some(key => key === "change" || key.startsWith("change:")))
        .map(({ tags, bidirectional, way }) => ({ tags, bidirectional, way: { id: way.id } })), ...(!walking && { change_zones: cpp.change_zones }) }, cpp);
    if (found) throw new Error(`the C++ map step differs from JavaScript at ${found}`);
    return { ...js, changeZones: cpp.change_zones };
  }
  counts.cpp++;
  diagnostics.push(...cpp.diagnostics.slice(0, cpp.before_people));
  later.push(...cpp.diagnostics.slice(cpp.before_people));
  return { coverage: cpp.coverage, lanes: cpp.lanes, network: cpp.network, singleLaneSections: cpp.sections, routeRestrictions: cpp.route_restrictions,
    pedestrianNetwork: cpp.pedestrian_network, crossingEnds: cpp.crossing_ends, tunnelSections: includeTunnelSections ? cpp.tunnels : undefined,
    roads: cpp.change_roads, walking: walkers && walkingOn(roads, walk, cpp.roads), selectedCrossings: [], changeZones: cpp.change_zones };
}

// The lane-change zones that came with the roads (`made`), or JavaScript's where none did: with a pedestrian level they wait for the walkers.
export function laneChangesInCore(made, diagnostics, inJavaScript) {
  if (!made) return inJavaScript();
  if (mapStep === "check") {
    const before = diagnostics.length, zones = inJavaScript(), found = difference({ zones, diagnostics: diagnostics.slice(before) }, made);
    if (found) throw new Error(`the C++ map step differs from JavaScript at the lane changes ${found}`);
    return zones;
  }
  diagnostics.push(...made.diagnostics);
  return made.zones;
}
