// The engine-wide READ-RANGE INVENTORY d_read of C-MZ1 (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md rev 5.6, 4.2 held_rest
// condition 2 and "Dependency closure" rev 5.5; A16 (i) 6). Research code: inventory, bound and lint support only; no engine behaviour change.
//
// What it is. Every distance or range name that the engine's step uses where a range bounds a query is listed once per module (READ_RANGE_NAMES in
// corridor-read-range-inventory-sites.mjs, keyed `file::name`), under a RULE that says which READ CHANNEL the range belongs to and, for a planar range, its
// maximum over the scenario:
//  - "route": the read selects bodies or objects by the reader's own route: its forward lanes (leader search, room ahead, gates, merge regions and bare-junction
//    contenders of the reader's targets, queue-start and transit queues). The bodies such a read can reach are on the reader's forward lanes, or have the
//    reader's forward lanes among their own forward lanes, at any distance along the lane graph. The dependency closure's lane-level bounds cover this channel
//    with no distance: W-bar is the forward lane graph, R-bar that set plus every lane merging into it, and a unit whose W-bar meets the closure's R-bar (or
//    whose R-bar meets the closure's W-bar) joins the closure. So the lane-level bound is an OUTER bound for this channel (documented, rev 5.5 allows it).
//  - "planar": the read reaches across lanes the lane graph does not link (lateral filtering and seams, lane-change targets, path and movement conflicts,
//    crossings and walkers, stop controls, unsignalized junctions, single-lane sections, rail, emergency vehicles, roadside stops, waiting areas, sensors,
//    driver visibility, physics, incidents, contacts). Its range contributes to d_read; condition 2 then requires every body and pending spawn outside the
//    closure to keep its geometric reach set farther than d_read from the closure's geometry.
//  - "none": the name is not a read range: a measured distance or room compared with a range named elsewhere, a coordinate or footprint datum, an output
//    field, compile-time validation, or code outside the step.
// d_read(scene) = max over the planar rules whose feature is present of the rule's maximum (Infinity where no finite bound is established in this round).
//
// DETECTION RULE of the lint (corridor-read-range-inventory.test.mjs), over corridor-world.mjs and every module it imports (engineModules()):
//  R1. A RANGE NAME is an identifier, property or #private name that ends in a length unit (`_m`, or `_M` on an UPPER_SNAKE constant) or whose last word is
//      one of range, radius, lookahead, horizon, distance, sight, reach, visibility, gap, clearance (any case).
//  R2. It is IN A SPATIAL QUERY when it occurs in a statement (the tokens between `;`, `{` and `}`) that holds a relational operator (<, <=, >, >=) or a
//      Math.min / Math.max call: where a range bounds a search, a threshold or a clamp.
//  R3. One entry per (module, name); the lint fails on a detected pair with no entry and on an entry no longer detected (stale).
// The rule is lexical (flagged heuristic): a range under a name outside the lexicon (`limit`, `window`) is not detected by R1. The CHANNEL argument is what the
// bound rests on: a planar read exists only in the feature modules listed below, each gated by its feature; the core modules' reads are route reads.
import { engineModules, parse } from "./engine-source-scan.mjs";
import { READ_RANGE_NAMES } from "./corridor-read-range-inventory-sites.mjs";

// --- detection (R1, R2) -----------------------------------------------------------------------------------------------------------------------------------------------
export const isRangeName = name => /_m$/.test(name) || /^[A-Z][A-Z0-9_]*_M$/.test(name) || /(range|radius|lookahead|horizon|distance|sight|reach|visibility|gap|clearance)$/i.test(name);
const RELATIONAL = new Set(["<", "<=", ">", ">="]);
const STATEMENT_END = new Set([";", "{", "}"]);
/** The (module, name) pairs of R1 + R2: [{ key: "file::name", file, name, lines: [line numbers] }], sorted by key. */
export function readRangeNames(files = engineModules()) {
  const found = new Map();
  for (const file of files) {
    const { tokens } = parse(file);
    let start = 0;
    for (let index = 0; index <= tokens.length; index++) {
      if (index < tokens.length && !(tokens[index].type === "punc" && STATEMENT_END.has(tokens[index].value))) continue;
      const statement = tokens.slice(start, index);
      start = index + 1;
      const query = statement.some(token => token.type === "punc" && RELATIONAL.has(token.value)) ||
        statement.some((token, at) => (token.value === "min" || token.value === "max") && statement[at - 1]?.value === "." && statement[at - 2]?.value === "Math");
      if (!query) continue;
      for (const token of statement) {
        if (token.type !== "id" || !isRangeName(token.value.replace(/^#/, ""))) continue;
        const key = `${file}::${token.value}`;
        if (!found.has(key)) found.set(key, { key, file, name: token.value, lines: [] });
        found.get(key).lines.push(token.line);
      }
    }
  }
  return [...found.values()].sort((a, b) => a.key < b.key ? -1 : 1);
}

// --- feature presence (json = the scenario as loaded: manifest, map, ...) ---------------------------------------------------------------------------------------------
const some = value => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;
const map = json => json.map ?? {};
const lanes = json => map(json).lanes ?? [];
const FEATURES = Object.freeze({
  always: () => true,
  signals: json => some(map(json).signal_groups) || some(json.signalIntervals) || some(json.signalFaults) || some(map(json).signal_fail_safes) ||
    some(map(json).stop_lines) || some(map(json).yield_rules) || some(map(json).movements),
  stopControls: json => some(map(json).stop_controls) || some(map(json).all_way_stops) || some(map(json).unsignalized_junctions) || some(map(json).stop_lines),
  walkers: json => some(json.pedestrians) || some(map(json).crosswalks) || some(map(json).pedestrian_network),
  emergency: json => some(json.emergency_response) || some(map(json).emergency_passages) || some(map(json).emergency_pullovers),
  filtering: json => lanes(json).some(lane => lane.filtering !== undefined),
  lateral: json => FEATURES.filtering(json) || FEATURES.emergency(json) || FEATURES.laneChange(json),
  laneChange: json => some(map(json).lane_change_zones) || some(map(json).lane_change_restrictions),
  movements: json => some(map(json).movements) || some(map(json).geometric_movement_clearance),
  pathConflicts: json => some(map(json).path_conflicts) || some(map(json).movements),
  singleLane: json => some(map(json).single_lane_sections),
  rail: json => some(map(json).rail_crossings),
  singleLaneOrRail: json => FEATURES.singleLane(json) || FEATURES.rail(json),
  roadside: json => some(map(json).roadside_stops),
  waitingAreas: json => some(map(json).waiting_areas),
  diverge: json => lanes(json).some(lane => (lane.successors?.length ?? 0) > 1),
  sensors: json => some(json.range_sensors),
  driverVisibility: json => some(json.driver_visibility),
});

// --- rules ------------------------------------------------------------------------------------------------------------------------------------------------------------
// { channel: "route" | "planar" | "none", feature (FEATURES name, planar only), max(json, checkpoint) (planar only), source, why }
const UNBOUNDED = () => Infinity;
const maxOf = values => values.filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
export const READ_RANGE_RULES = Object.freeze({
  // route channel (lane-level outer bound)
  "route-horizon": { channel: "route", source: "corridor-world: horizon = v_free dt + v_free^2 / (2 b_pref), followingHorizon, targetHorizon, readyDistance, reach, lookahead",
    why: "roomAhead / gateAhead / pathConflictRoom / targetControlRoom / entryGap along the reader's own route: the read's extent along the route is the horizon; what it reaches off the route is the planar rule of the structure it reads (path conflicts, lateral occupancy)" },
  "occupancy": { channel: "route", source: "corridor-native-occupancy: per-lane occupancy rows, gate gaps, merge horizons", why: "occupancy is indexed by the reader's route lanes" },
  "leader": { channel: "route", source: "corridor-leader-braking / corridor-longitudinal: the leader on the reader's route, its braking distance", why: "the leader is on the reader's forward lanes" },
  "merge-guard": { channel: "route", source: "corridor-merge-guard: regions of the reader's targets (horizon, reach, WAITING_RIVAL_DISTANCE_M = 3, TURN_HISTORY_DISTANCE_M = 80)",
    why: "rivals are bodies whose own routes pass a region of the same target: their forward lanes share the target with the reader's" },
  "bare-junction": { channel: "route", source: "corridor-bare-junction: contenders of an exit two approach lanes feed (braking reach)", why: "contenders feed the same exit: their forward lanes share it" },
  "queue-start": { channel: "route", source: "corridor-queue-start / amit-signal-motion: the queue on the reader's approach (window_m, jitter_m)", why: "the queue is the reader's own lane" },
  "transit": { channel: "route", source: "corridor-transit: stop positions on the bus route", why: "stops on the reader's route" },
  // planar channel (contributes to d_read)
  "signals": { channel: "planar", feature: "signals", max: UNBOUNDED, source: "corridor-controls / red-behavior / yellow-commitment: flash-yield priority lookahead, stop lines, live clearance",
    why: "a signal's conflicting approaches cross; not bounded in this round (the held_rest certificate reads the fork state, so signal worlds reach it: with a body or spawn outside the closure, condition 2 fails)" },
  "stop-controls": { channel: "planar", feature: "stopControls", max: UNBOUNDED, source: "corridor-stop-controls / all-way-stop: heads of the other approaches", why: "crossing approaches; not bounded in this round" },
  "unsignalized": { channel: "planar", feature: "stopControls", max: UNBOUNDED, source: "corridor-taiwan-junction: queue_distance_m, lookahead", why: "crossing approaches; not bounded in this round" },
  "yield": { channel: "planar", feature: "signals", max: UNBOUNDED, source: "corridor-yield: yield rule distance, earliest arrivals", why: "yield rules are movement permits; not bounded in this round" },
  "walkers": { channel: "planar", feature: "walkers", max: UNBOUNDED, source: "corridor-crossings / pedestrian-network: crossing bands, walker ranges", why: "walkers cross lanes; not bounded in this round" },
  "emergency": { channel: "planar", feature: "emergency", max: json => json.emergency_response ? Infinity : 0,
    source: "corridor-emergency-response (auditory_range_m, visual_range_m), passage, pullovers, curve, ribbon, junction", why: "lateral passages and pullovers; not bounded in this round" },
  "lateral": { channel: "planar", feature: "lateral", max: UNBOUNDED, source: "corridor-world lateral occupancy: edge_clearance_m, min/max_lateral_m, return_margin_m, start/end_s_m",
    why: "lateral offsets of filtering, emergency passage and lane changes reach adjacent lanes; not bounded in this round" },
  "filtering": { channel: "planar", feature: "filtering", max: UNBOUNDED, source: "corridor-filtering / seam-filtering: lookahead_m, lateral and longitudinal clearances, adjacent seam lanes",
    why: "seams read the adjacent lane; not bounded in this round" },
  "lane-change": { channel: "planar", feature: "laneChange", max: UNBOUNDED, source: "corridor-lane-change / geometry / mobil / restrictions: target-lane gaps, sight distance",
    why: "the target lane is not on the reader's forward graph; not bounded in this round" },
  "path-conflicts": { channel: "planar", feature: "pathConflicts", max: UNBOUNDED, source: "corridor-path-conflicts: conflict regions of crossing paths, stoppingHorizon", why: "crossing paths; not bounded in this round" },
  "movement-clearance": { channel: "planar", feature: "movements", max: UNBOUNDED, source: "corridor-movement-clearance: CLEARANCE_MARGIN_M between movement paths", why: "movement paths cross; not bounded in this round" },
  "diverge": { channel: "planar", feature: "diverge", max: UNBOUNDED, source: "corridor-world #projectDivergeBodies (F2): a body near a split is projected onto the sibling branches its swept body overlaps (DIVERGE_SAMPLE_M; the window covers the whole route since F2 round 6 M4)",
    why: "the projected body sits on a branch that is not on its own forward lanes, and a reader on that branch follows it at any distance along the branch; not bounded in this round" },
  "single-lane": { channel: "planar", feature: "singleLane", max: UNBOUNDED, source: "corridor-single-lane: opposing approaches, exitClearance, lookahead", why: "opposing directions; not bounded in this round" },
  "single-lane-or-rail": { channel: "planar", feature: "singleLaneOrRail", max: UNBOUNDED, source: "corridor-world exitClearance (single-lane exit clearance, rail exit buffer)", why: "as single-lane and rail" },
  "rail": { channel: "planar", feature: "rail", max: UNBOUNDED, source: "corridor-rail-crossing: track clearance, detectors", why: "trains cross lanes; not bounded in this round" },
  "roadside": { channel: "planar", feature: "roadside", max: UNBOUNDED, source: "corridor-roadside-stops: stop ranges, rotation radius", why: "roadside bodies beside lanes; not bounded in this round" },
  "waiting-areas": { channel: "planar", feature: "waitingAreas", max: UNBOUNDED, source: "corridor-waiting-areas / queue-choice / transfer", why: "waiting areas beside junctions; not bounded in this round" },
  "sensors": { channel: "planar", feature: "sensors", max: json => maxOf((json.range_sensors?.sensors ?? []).map(sensor => sensor.range_m)) || Infinity,
    source: "range-sensors: range_m of each sensor (measuredRange <= range)", why: "a sensor sees any body within its range" },
  "driver-visibility": { channel: "planar", feature: "driverVisibility", max: json => maxOf((json.driver_visibility?.observers ?? []).map(observer => observer.range_m)) || Infinity,
    source: "driver-visibility: range_m of each observer", why: "an observer samples its targets within its range" },
  "incidents": { channel: "planar", feature: "always", max: (json, checkpoint) => checkpoint?.road_incidents || checkpoint?.contact_incidents ? Infinity : 0,
    source: "corridor-road-incidents / contact-incidents: incident lane ranges (from_s_m, to_s_m), horizons", why: "an incident blocks lanes around it; not bounded in this round" },
  "physics": { channel: "planar", feature: "always", max: (json, checkpoint) => checkpoint ? 0 : Infinity, source: "corridor-physics-*: external actors and objects", why: "physical actors arrive only through the harness channel (an exogenous change, 5.6), and the state given here (the exact checkpoint, which refuses them (C-150), or the held_rest certificate's fork-state view, after condition 2 has refused a world holding any) has none; without a state, unbounded" },
  "contact": { channel: "planar", feature: "always", max: () => CONTACT_READ_M, source: "footprint overlap tests (corridor-world TOLERANCE = 1e-8, contact projection)",
    why: "contacts are read by footprint overlap with a tolerance; CONTACT_READ_M (0.5 m) bounds every tolerance constant of the core modules (checked by the lint)" },
  // no read range
  "measured": { channel: "none", source: "a measured distance or room (gap, distance, clearance, *Gap)", why: "compared with a range named elsewhere; it is the result of a read, not its extent" },
  "geometry": { channel: "none", source: "coordinates, footprints, body extents, route stations (position_m, width_m, radius, offset_m, ...)", why: "a datum of a body or of the map; footprints and reach sets carry it" },
  "environment": { channel: "none", source: "weather volumes, surface patches, atmospheric visibility (sight)", why: "limits the reader's own speed from scenario fields; reads no other body" },
  "validation": { channel: "none", source: "compile-time checks (road-map seams, AMIT geometry, alignment)", why: "runs at prepare time, not in the step" },
  "output": { channel: "none", source: "observation and event fields (remaining_route_m, route_s_m, distance_to_movement_m)", why: "written for the frame, not read by the step" },
  "outside": { channel: "none", source: "field-audit code the engine never calls (directed-line observer)", why: "not in the step" },
  "lexical": { channel: "none", source: "a name the lexicon matches that is not a distance (needsLiveSignalClearance, nonnegativeRange, RELATIVE_BRAKING_GAP)", why: "a function or a policy name" },
});
/** The contact term of d_read: an upper bound on every tolerance constant used by the core modules' overlap tests (the lint checks the bound). */
export const CONTACT_READ_M = 0.5;

/** One entry per (module, name): { id, file, name, rule, channel, ... }. */
export const READ_RANGE_INVENTORY = Object.freeze(Object.entries(READ_RANGE_NAMES).flatMap(([rule, keys]) => keys.map(id => {
  const definition = READ_RANGE_RULES[rule];
  if (!definition) throw new Error(`read-range inventory: unknown rule ${rule}`);
  const [file, name] = id.split("::");
  return Object.freeze({ id, file, name, rule, ...definition });
})));

/**
 * d_read of a scene (4.2 condition 2; rev 5.5): the maximum over the planar rules whose feature is present of the rule's maximum. `json` is the scenario as
 * loaded (sceneOf(row).json), `checkpoint` the world's exact checkpoint at the step start (incidents). Returns { d_read, terms: [{ rule, max }] } (terms: the
 * present planar rules, largest first). Route reads are bounded by the lane-level R-bar / W-bar, not by d_read.
 */
export function dRead(json, checkpoint = null) {
  const used = new Set(READ_RANGE_INVENTORY.map(entry => entry.rule));
  const terms = [];
  for (const [rule, definition] of Object.entries(READ_RANGE_RULES)) {
    if (definition.channel !== "planar" || (!used.has(rule) && rule !== "contact")) continue;
    if (!FEATURES[definition.feature](json)) continue;
    const max = definition.max(json, checkpoint);
    if (max > 0) terms.push({ rule, max });
  }
  terms.sort((a, b) => b.max - a.max);
  return { d_read: terms.length ? terms[0].max : 0, terms };
}
export { FEATURES as READ_RANGE_FEATURES };
