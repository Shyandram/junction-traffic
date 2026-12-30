import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { codesWith, countryData } from "../studio/js/countries/index.js";
import { validateMap, requireValid, isRecord } from "./road-map.mjs";
import { clipSiteRoad, inSiteExtent, offsetSiteRoad, roadLength, siteExtent, smoothBends, trimRoad } from "./site-geometry.mjs";
import { deriveSiteLaneChanges } from "./site-lane-changes.mjs";
import { inferLaneCounts } from "./site-lane-counts.mjs";
import { markedTurnTargets, osmTurnLanes } from "./site-turn-lanes.mjs";
import { importSitePedestrianNetwork } from "./site-pedestrian-network.mjs";
import { buildSiteWalkers, prepareSiteWalkers } from "./site-walkers.mjs";
import { CROSSING_REACH_M, ENTRY_LANE_M, crossingRule, crossingStations, cutCrossingEnds, joinShortPieces, mappedCrossings, slideCut, stopClear } from "./site-crossings.mjs";
import { bindSitePedestrianCrossings, retainSafeSiteRefuges, selectedSitePedestrianCrossings } from "./site-pedestrian-crossings.mjs";
import { alignForks } from "./site-forks.mjs";
import { excludes, compileSitePriorityControls, pathsMeet, priorityCountry } from "./site-priority-controls.mjs";
import { compileSiteSignControls, isOsmPrioritySign } from "./site-sign-controls.mjs";
import { compileSiteRoundaboutControls } from "./site-roundabout-controls.mjs";
import { activeAt, parseConditionalOn, parseConditionalTurn } from "./site-turn-calendar.mjs";
import { compileViaRestriction } from "./site-via-restrictions.mjs";
import { compileSiteVerticalProfiles } from "./site-vertical-profiles.mjs";
import { roadHeights } from "./site-road-heights.mjs";
import { DRIVE_ROADS, simulationSource } from "./site-overpass.mjs";
import { connectSharedSiteRoads } from "./site-single-lane.mjs";
import { directedSignal, reachableExits, ruleAcross, signalClusters, turnBetween } from "./site-signal-clusters.mjs";
import { CAR_TURN_M } from "./site-junction-paths.mjs";
import { CAR, laneLength, moveLaneEnds } from "./site-stop-clearance.mjs";
import { mendShortTurns } from "./site-turn-mend.mjs";
import { CLASS_MIN_RADIUS_M } from "./junction-pose-invariants.mjs";
import { importRoadsInCore, laneChangesInCore } from "./map-core.mjs";

const FREEWAY_CLASSES = new Set(["motorway", "motorway_link"]);
// 高速公路 (motorway), 快速公路 (trunk in Taiwan OSM practice) and their ramps (匝道).
export const FREEWAY_HIGHWAYS = new Set([...FREEWAY_CLASSES, "trunk", "trunk_link"]);
// Legal speed of a freeway or expressway lane (v0.4 T8c, user ruling 2026-12-08: 「高速公路照法規」).
//   高速公路及快速公路交通管制規則 (K0040019, amended 2026-01-02) 第5條第1項: 汽車行駛高速公路及快速公路，應依速限標誌指示。
//   It gives no numeric default, so OSM `maxspeed` stands in for the sign.
//   道路交通安全規則 (K0040013, amended 2026-11-06) 第93條第1項第1款: on a road with no speed-limit sign or marking,
//   「行車時速不得超過五十公里」. That is the only numeric default; a freeway way without a valid maxspeed gets it and a
//   freeway_speed_unsigned diagnostic, because real national freeways are signed (a data gap, not a rule).
const UNSIGNED_FREEWAY_MPS = 50 / 3.6;
// An ordinary road in a freeway import keeps the route cap the scenario always used: 13.89 m/s, or 11.11 m/s when untagged.
const ORDINARY_ROUTE_CAP_MPS = 13.89;
const ORDINARY_UNTAGGED_MPS = 11.11;
const ACCESS_ALLOWED = new Set(["yes", "designated", "permissive", "official"]);
const TURN_VEHICLE_TYPES = new Map([["motorcar", "car"], ["motorcycle", "motorcycle"], ["bus", "bus"], ["psv", "bus"],
  ["bicycle", "bicycle"], ["hgv", "heavy_vehicle"]]);
const TURN_RESTRICTIONS = new Set(["no_left_turn", "no_right_turn", "no_straight_on", "no_u_turn", "no_entry", "no_exit",
  "only_left_turn", "only_right_turn", "only_straight_on", "only_u_turn"]);
const LANE_WIDTH_M = 3.25;
const SPLIT_SWEEP_M = 1; // [assumed] room for the corners of a car bending out at a split
const STOP_SETBACK_M = 0.5; // before a mapped stop line, as at mapped stop and give-way signs
const byId = (a, b) => a.id - b.id;
const marked = tag => typeof tag === "string" && tag !== "no";
const pointsDistance = (a, b) => Math.hypot(...a.map((point, axis) => point - b[axis]));

function snapshotObjects(source) {
  requireValid(isRecord(source) && Number(source.version) === 0.6 && Array.isArray(source.elements) &&
    source.elements.length <= 200_000, "Expected a bounded OSM API 0.6 JSON snapshot");
  requireValid(!source.remark, "OSM snapshot contains an incomplete provider response");
  const byType = { node: new Map(), way: new Map(), relation: new Map() };
  for (const row of source.elements) {
    requireValid(isRecord(row) && Object.hasOwn(byType, row.type) && Number.isSafeInteger(row.id) && row.id > 0 &&
      !byType[row.type].has(row.id) && (row.tags === undefined || isRecord(row.tags)), "Invalid or duplicate OSM element");
    byType[row.type].set(row.id, row);
  }
  return byType;
}

function access(tags, kind, direction) {
  const type = kind === "car" ? "motorcar" : kind;
  const modes = [...(kind === "bus" ? ["bus", "psv"] : [type]), "motor_vehicle", "vehicle", "access"];
  for (const mode of modes) {
    const value = tags[`${mode}:${direction}`] ?? tags[mode];
    if (value !== undefined) return ACCESS_ALLOWED.has(value);
  }
  return true;
}

// Access and one-way rules with a time condition (motor_vehicle:conditional = "delivery @ (07:00-11:00)"), read at the start of a run
// planned by demand (without one they block the import, as before):
// inside the hours the value replaces the plain tag, outside them the plain tag stays. A condition the grammar cannot read
// closes the road when one of its values would (the cautious choice: no traffic where it may be forbidden); one about the
// vehicle's size does not apply to cars; a one-way condition leaves the plain tag. Each choice is reported.
function resolveConditions(tags, clock, diagnose, wayId) {
  const keys = Object.keys(tags).filter(key => /^(?:access|vehicle|motor_vehicle|motorcar|motorcycle|bus|psv|oneway)(?::(?:forward|backward))?:conditional$/.test(key));
  if (!keys.length) return tags;
  const resolved = { ...tags };
  for (const key of keys) {
    const mode = key.slice(0, -":conditional".length);
    const value = String(tags[key]);
    const parsed = parseConditionalOn(value, clock);
    if (parsed) {
      const active = activeAt(clock, parsed.calendar);
      if (active) resolved[mode] = parsed.value;
      diagnose("information", "conditional_access_evaluated", { way_id: wayId, key, value, active });
    } else {
      const closes = !mode.startsWith("oneway") && !/weight|length|height|width/.test(value) &&
        [...value.matchAll(/(?:^|;)\s*([a-z_]+)\s*@/g)].some(([, rule]) => !ACCESS_ALLOWED.has(rule));
      if (closes) resolved[mode] = "no";
      diagnose("approximation", "conditional_access_assumed", { way_id: wayId, key, value, closed: closes });
    }
  }
  return resolved;
}

// The lanes the map keeps for buses, by what each lane may carry; null where it keeps none. Read from the lane lists
// (`access:lanes=no||`, `vehicle:lanes=yes|no`, with `bus:lanes`), listed left to right like the lanes themselves, else from a
// count (`lanes:psv=1`) with a tag that names the side. What cannot be placed is reported and left open to all.
function keptLanes(tags, direction, count, allowed, bidirectional, report) {
  if (!count) return null;
  let unplaced = false;
  const cells = mode => {
    const value = tags[`${mode}:lanes:${direction}`] ?? (bidirectional ? undefined : tags[`${mode}:lanes`]);
    const list = value?.split("|");
    if (list && list.length !== count || bidirectional && tags[`${mode}:lanes`] !== undefined) unplaced = true;
    return list?.length === count ? list : undefined;
  };
  const lists = Object.fromEntries(["motorcar", "motorcycle", "bus", "psv", "motor_vehicle", "vehicle", "access"].map(mode => [mode, cells(mode)]));
  const cell = (modes, index) => modes.map(mode => lists[mode]?.[index]).find(Boolean);
  let lanes = Array.from({ length: count }, (_, index) => {
    const open = allowed.filter(type => type === "bus" || ACCESS_ALLOWED.has(
      cell([type === "car" ? "motorcar" : type, "motor_vehicle", "vehicle", "access"], index) ?? "yes"));
    const bus = ACCESS_ALLOWED.has(cell(["bus", "psv"], index));
    return open.length === allowed.length ? allowed : [...open, ...(bus && !open.includes("bus") ? ["bus"] : [])];
  });
  const stated = ["psv", "bus"].map(mode => tags[`lanes:${mode}:${direction}`] ?? (bidirectional ? undefined : tags[`lanes:${mode}`]))
    .find(value => value !== undefined);
  if (lanes.every(types => types === allowed) && stated !== undefined) {
    const number = Number(stated);
    // `left` and `right` are the way's; travelling against the way they change over.
    const sides = ["left", "right"].filter(side => tags[`busway:${side}`] === "lane" || tags[`cycleway:${side}`] === "share_busway")
      .map(side => (side === "left") === (direction === "forward"));
    if (sides.length === 1 && number > 0) lanes = lanes.map((types, index) => (sides[0] ? index < number : index >= count - number) ? ["bus"] : types);
    else unplaced = true;
  }
  // Never the last lane of a direction that general traffic has.
  if (allowed.includes("car") && lanes.every(types => !types.includes("car"))) unplaced = true;
  else if (lanes.some(types => types !== allowed)) return lanes;
  if (unplaced) report(direction);
  return null;
}

function roadDefinition(way, diagnose, crossSection, profiled, clock, inferred) {
  let tags = way.tags ?? {};
  if (!DRIVE_ROADS.has(tags.highway) || tags.area === "yes" || tags.construction !== undefined) return null;
  if (clock) tags = resolveConditions(tags, clock, diagnose, way.id);
  const roadClass = marked(tags.bridge) ? "bridge" : marked(tags.tunnel) ? "tunnel" : "road";
  const declaredLayer = /^-?\d+$/.test(tags.layer ?? "") ? Number(tags.layer) : null;
  const layer = declaredLayer ?? (roadClass === "bridge" ? 1 : roadClass === "tunnel" ? -1 : 0);
  const cleanLaneCount = key => /^[1-9]\d*$/.test(tags[key] ?? "") && Number(tags[key]) <= 12 ? Number(tags[key]) : null;
  const total = cleanLaneCount("lanes");
  const defaultOneway = tags.highway === "motorway" || ["roundabout", "circular"].includes(tags.junction) ? "yes" : "no";
  const oneway = tags.oneway ?? defaultOneway;
  const alternating = oneway === "alternating";
  const sharedCount = total === 1 && !tags["lanes:forward"] && !tags["lanes:backward"];
  if (!["yes", "true", "1", "-1", "no", "false", "0"].includes(oneway) && !(alternating && sharedCount)) {
    diagnose("blocking", "variable_oneway", { way_id: way.id });
    return null;
  }
  const onlyForward = ["yes", "true", "1"].includes(oneway);
  const onlyBackward = oneway === "-1";
  const bidirectional = !onlyForward && !onlyBackward;
  const sharedSingleLane = bidirectional && sharedCount;
  const bothWays = cleanLaneCount("lanes:both_ways") ?? 0;
  let forward = cleanLaneCount("lanes:forward");
  let backward = cleanLaneCount("lanes:backward");
  if (bidirectional) {
    forward ??= Math.max(1, total !== null && backward !== null ? total - bothWays - backward : Math.floor((total - bothWays) / 2));
    backward ??= Math.max(1, total !== null ? total - bothWays - forward : 1);
  } else {
    forward = onlyForward ? forward ?? total ?? 1 : 0;
    backward = onlyBackward ? backward ?? total ?? 1 : 0;
  }
  if (inferred && !crossSection) [forward, backward] = [forward && (inferred.forward ?? forward), backward && (inferred.backward ?? backward)];
  const typeForDirection = direction => {
    const busPermission = tags[`bus:${direction}`] ?? tags.bus ?? tags[`psv:${direction}`] ?? tags.psv;
    if (tags.highway === "busway") return ACCESS_ALLOWED.has(busPermission ?? "designated") ? ["bus"] : [];
    const types = [];
    if (access(tags, "car", direction)) types.push("car");
    const motorcycle = tags[`motorcycle:${direction}`] ?? tags.motorcycle;
    if (access(tags, "motorcycle", direction) && (!/^(?:motorway|trunk)/.test(tags.highway) || ACCESS_ALLOWED.has(motorcycle))) {
      types.push("motorcycle");
    }
    if ((busPermission !== undefined || crossSection?.directions[direction].some(lane => lane.allowed_types.includes("bus"))) &&
        access(tags, "bus", direction)) types.push("bus");
    return types;
  };
  const allowed = { forward: typeForDirection("forward"), backward: typeForDirection("backward") };
  if (tags.highway === "busway" && Object.entries(tags).some(([key, value]) =>
    /^(?:motorcar|motorcycle|motor_vehicle|vehicle)(?::(?:forward|backward))?$/.test(key) && ACCESS_ALLOWED.has(value))) {
    diagnose("blocking", "busway_mode_override_unresolved", { way_id: way.id });
  }
  if (crossSection) {
    requireValid(bidirectional && !sharedSingleLane && ["forward", "backward"].every(direction =>
      crossSection.directions[direction].every(lane => lane.allowed_types.every(type => allowed[direction].includes(type)))),
    `Cross-section contradicts direction or access on OSM way ${way.id}`);
  }
  if (!clock && Object.keys(tags).some(key => /^(?:access|vehicle|motor_vehicle|motorcar|motorcycle|bus|psv|oneway):.*conditional$/.test(key))) {
    diagnose("blocking", "conditional_access_unresolved", { way_id: way.id });
  }
  if (!(forward && allowed.forward.length) && !(backward && allowed.backward.length)) return null;
  if (!crossSection && (total === null || (bidirectional && total > 2 && (!tags["lanes:forward"] || !tags["lanes:backward"])))) {
    diagnose("approximation", "inferred_lane_counts", { way_id: way.id, forward, backward,
      ...(inferred && { from_way_ids: inferred.from_way_ids, ...(inferred.width_m && { width_m: inferred.width_m }) }) });
  }
  if (!profiled && !sharedSingleLane && (roadClass !== "road" || layer !== 0)) {
    diagnose("approximation", "estimated_vertical_profile", { way_id: way.id, road_class: roadClass, source_layer: layer });
  }
  const explicitSpeed = /^(\d+(?:\.\d+)?)(?:\s+(mph|km\/h))?$/.exec(tags.maxspeed ?? "");
  const speed = explicitSpeed && (explicitSpeed[2] === "mph" ? Number(explicitSpeed[1]) * 0.44704 : Number(explicitSpeed[1]) / 3.6);
  const signedSpeed = speed && speed <= 50 ? speed : null;
  const unsignedFreeway = signedSpeed === null && FREEWAY_HIGHWAYS.has(tags.highway);
  if (unsignedFreeway) diagnose("approximation", "freeway_speed_unsigned", { way_id: way.id, assumed_kph: 50,
    basis: "道路交通安全規則第93條第1項第1款" });
  // a reviewed cross-section says itself what each lane carries
  const report = direction => diagnose("approximation", "bus_lane_unplaced", { way_id: way.id, direction });
  const kept = crossSection || tags.highway === "busway" ? {} : Object.fromEntries(["forward", "backward"].map(direction =>
    [direction, keptLanes(tags, direction, direction === "forward" ? forward : backward, allowed[direction], bidirectional, report)]));
  if (tags["busway:left"] === "opposite_lane" || tags["busway:right"] === "opposite_lane") report("against");
  return { way, tags, roadClass, layer: Math.max(-5, Math.min(5, layer)), allowed, kept, forward, backward, bidirectional, crossSection,
    sharedSingleLane, alternating, speed_mps: unsignedFreeway ? UNSIGNED_FREEWAY_MPS : signedSpeed };
}

export function coverageFor(bounds, area, project) {
  if (bounds === undefined) return "unknown";
  requireValid(isRecord(bounds) && ["minlat", "minlon", "maxlat", "maxlon"].every(key => Number.isFinite(bounds[key])) &&
    bounds.minlat < bounds.maxlat && bounds.minlon < bounds.maxlon, "Invalid OSM snapshot bounds");
  if (area.bounds) {
    const selection = area.bounds;
    return bounds.minlat <= selection.minlat && bounds.maxlat >= selection.maxlat &&
      bounds.minlon <= selection.minlon && bounds.maxlon >= selection.maxlon ? "covered" : "partial";
  }
  const { lat, lon } = area.origin, size = area.half_size_m;
  const west = project({ lat, lon: bounds.minlon })[0], east = project({ lat, lon: bounds.maxlon })[0];
  const south = project({ lat: bounds.minlat, lon })[1], north = project({ lat: bounds.maxlat, lon })[1];
  return west <= -size && east >= size && south <= -size && north >= size ? "covered" : "partial";
}

function registryAdd(registry, id, value) {
  if (!registry.has(id)) registry.set(id, []);
  registry.get(id).push(value);
}

// A road's vertices at their heights (site-road-heights.mjs). Beside a surveyed or designed profile the old 30 m ramp to the
// road's own level remains (assumed).
function elevationVertices(vertices, rideZ, heights, profiled, auto) {
  const result = [];
  for (const [index, vertex] of vertices.entries()) {
    const point = [vertex.point[0], vertex.point[1], heights.get(vertex.id) ?? auto?.heights.get(vertex.id) ?? 0];
    const previous = result.at(-1)?.point;
    if (previous) {
      const length = Math.hypot(point[0] - previous[0], point[1] - previous[1]);
      if (length < 0.0001) continue;
      const at = (fraction, z) => result.push({ id: null, point: [previous[0] + (point[0] - previous[0]) * fraction,
        previous[1] + (point[1] - previous[1]) * fraction, z] });
      const from = vertices[index - 1].id;
      if (profiled) { /* the profile gives every node */ }
      else if (heights.has(from) || heights.has(vertex.id)) {
        if (length > 25 && (point[2] !== rideZ || previous[2] !== rideZ)) {
          const ramp = Math.min(30 / length, 0.45);
          for (const fraction of [ramp, 1 - ramp]) at(fraction, rideZ);
        }
      } else for (const [fraction, z] of auto.between(from, vertex.id)) at(fraction, z);
    }
    result.push({ point, id: vertex.id });
  }
  return result;
}

// The selection's edge may run between a junction and its crossing: that road goes on past it, far enough for the line and a
// car before it. points: one piece between nodes; junction: which of its end nodes hold one.
function reachPast(points, ends, junction, bound, crossings, clear) {
  const along = roadLength(points), dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  let out = 0;
  for (const row of crossings) for (const s of crossingStations(points, row.wide ?? row.line)) {
    let at = 0, i = 1;
    while (i < points.length - 1 && at + dist(points[i - 1], points[i]) < s) at += dist(points[i - 1], points[i++]);
    const t = (s - at) / (dist(points[i - 1], points[i]) || 1);
    const beyond = Math.max(...[0, 1].flatMap(axis => { const v = points[i - 1][axis] + (points[i][axis] - points[i - 1][axis]) * t; return [bound[0][axis] - v, v - bound[1][axis]]; }));
    if (beyond > 0 && [s, along - s].some((d, k) => d < CROSSING_REACH_M && junction(ends[k]) && inSiteExtent(points.at(-k), bound))) out = Math.max(out, beyond);
  }
  return out ? [bound[0].map(v => v - out - clear - ENTRY_LANE_M), bound[1].map(v => v + out + clear + ENTRY_LANE_M)] : bound;
}

// The lanes of a piece cut by the selection's edge, taken `by` further out along the mapped road, no further than its next
// node. entries: [{ lane, by }], lanes nothing leads into.
export function reachEntries(segments, lanes, entries, projected, bound) {
  const done = new Set(), byKey = new Map(segments.map(segment => [segment.key, segment]));
  for (const { lane, by } of entries.toSorted((a, b) => b.by - a.by)) {
    const k = lane.source_direction === "forward" ? 0 : -1, side = `${lane.source_segment_id}:${k}`;
    if (done.has(side)) continue;
    done.add(side);
    const segment = byKey.get(lane.source_segment_id), p = segment.points.at(k), ids = segment.road.way.nodes;
    for (let i = 0; i + 1 < ids.length; i++) {
      const [a, b] = [projected.get(ids[i]), projected.get(ids[i + 1])], [ux, uy] = [b[0] - a[0], b[1] - a[1]];
      const along = ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / (ux * ux + uy * uy || 1);
      if (along <= 0 || along >= 1 || Math.hypot(a[0] + ux * along - p[0], a[1] + uy * along - p[1]) > 0.01) continue;
      const outer = k ? b : a, room = Math.hypot(outer[0] - p[0], outer[1] - p[1]), step = Math.min(by, room);
      // Only an end the edge cut: its road goes on to a node outside the selection.
      if (room < 0.01 || inSiteExtent(outer, bound)) break;
      const [dx, dy] = [(outer[0] - p[0]) / room * step, (outer[1] - p[1]) / room * step];
      for (const row of lanes.filter(row => row.source_segment_id === segment.key)) {
        const start = row.source_direction === lane.source_direction, [x, y, z] = row.centerline_m.at(start ? 0 : -1);
        row.centerline_m = start ? [[x + dx, y + dy, z], ...row.centerline_m.slice(1)] : [...row.centerline_m.slice(0, -1), [x + dx, y + dy, z]];
      }
      break;
    }
  }
}

function defineSegments(roads, nodes, projected, bound, pedestrianCrossingNodes, vertical, auto, crossings, clear, onward, priority) {
  const shares = new Map();
  for (const road of roads) for (const id of new Set(road.way.nodes)) registryAdd(shares, id, road.layer);
  const raws = [], ending = new Map(); // ending: the pieces at each node
  for (const road of roads) {
    const ids = road.way.nodes;
    const profile = vertical.profiles.get(road.way.id);
    const seen = new Set();
    const repeated = new Set(ids.filter(id => {
      const duplicate = seen.has(id);
      seen.add(id);
      return duplicate;
    }));
    let first = 0;
    for (let end = 1; end < ids.length; end++) {
      const id = ids[end];
      if (end !== ids.length - 1 && shares.get(id).length < 2 && !repeated.has(id) && !pedestrianCrossingNodes.has(id) &&
        !["traffic_signals", "stop", "give_way"].includes(nodes.get(id).tags?.highway)) continue;
      const raw = ids.slice(first, end + 1).map(id => ({ id, point: projected.get(id) }));
      const geometry = elevationVertices(raw, auto.structures.get(road.way.id)?.z ?? 0, profile?.heights ?? vertical.shared, profile !== undefined, auto);
      // Where a line would be set back: a signal or stop sign, and, but in Britain (no setback at a give-way), any junction.
      const junction = node => ["traffic_signals", "stop"].includes(nodes.get(node)?.tags?.highway) || priority && shares.get(node).length > 1;
      const extent = reachPast(geometry.map(vertex => vertex.point), [ids[first], id], junction, bound,
        crossings.filter(row => row.wayId === undefined || row.wayId === road.way.id), clear);
      const span = { road, profile, geometry, first, extent, ends: [ids[first], id] };
      raws.push(span);
      for (const node of span.ends) registryAdd(ending, node, span);
      first = end;
    }
  }
  // A road that changes way beyond the edge (place A05, 8 m past it, onto a bridge) goes on over the next way's line, level.
  for (const span of raws.filter(row => row.extent !== bound)) span.ends.forEach((node, k) => {
    if (ending.get(node).length > 1 || inSiteExtent(projected.get(node), bound)) return;
    const z = span.geometry.at(-k).point[2], on = onward(node).map(point => ({ id: null, point: [point[0], point[1], z] }));
    span.geometry = k ? [...span.geometry, ...on] : [...on.toReversed(), ...span.geometry];
  });
  const segments = [];
  for (const { road, profile, geometry, first, extent } of raws) {
    for (const [pieceIndex, piece] of clipSiteRoad(geometry, extent).entries()) {
      const key = `osm:${road.way.id}:${first}:${pieceIndex}`;
      const points = piece.map(vertex => vertex.point);
      if (roadLength(points) < 0.02) continue;
      segments.push({ key, road, points, profile, first: piece[0].id ?? `${key}:a`, last: piece.at(-1).id ?? `${key}:b` });
    }
  }
  return segments;
}

function roadHalfWidth(road) {
  if (road.crossSection) return Math.max(...Object.values(road.crossSection.directions).flat()
    .map(lane => Math.abs(lane.offset_m) + lane.width_m / 2));
  return Math.max(road.forward, road.backward) * LANE_WIDTH_M * (road.bidirectional ? 1 : 0.5);
}

// No stop or give-way line stands farther than this from the nearest edge of the intersecting traveled way, where no crossing
// places it: MUTCD 11th ed. 3B.19 ¶13 ("should not be placed more than 30 feet or less than 4 feet"). ASSUMED the same for
// Taiwan (設置規則 §170 gives a distance to a crossing only) and Great Britain (TSM ch.6 4.1.1 says "as near as practicable").
export const STOP_LINE_MAX_M = 30 * 0.3048;
const JUNCTION_REACH_M = 30; // how far a road's carriageway is carried on past a junction node, the width of any road it meets

// The roads meeting at a junction (merged ones: at any of its nodes) as { points, half, headings }: each mapped piece, run on
// straight past each of those nodes.
function junctionRoads(segments, members) {
  return segments.filter(segment => members.has(segment.first) || members.has(segment.last)).map(segment => {
    let points = segment.points.map(([x, y]) => [x, y]);
    const headings = [];
    for (const [id, end] of [[segment.first, false], [segment.last, true]]) {
      if (!members.has(id)) continue;
      const [p, q] = end ? [points.at(-2), points.at(-1)] : [points[1], points[0]], long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const on = [q[0] + (q[0] - p[0]) / long * JUNCTION_REACH_M, q[1] + (q[1] - p[1]) / long * JUNCTION_REACH_M];
      headings.push(Math.atan2(q[1] - p[1], q[0] - p[0]));
      points = end ? [...points, on] : [on, ...points];
    }
    return { points, half: roadHalfWidth(segment.road), headings };
  });
}

// Metres from the end of a lane, on along its heading, to the edge of the first road that crosses it there (30 degrees or
// more); Infinity where none does.
function toCrossRoad(line, roads) {
  const [p, q] = line.slice(-2), h = Math.atan2(q[1] - p[1], q[0] - p[0]), c = Math.cos(h), s = Math.sin(h);
  const across = roads.filter(road => road.headings.some(other => Math.abs(Math.sin(other - h)) > 0.5));
  for (let d = 0; d <= 3 * STOP_LINE_MAX_M; d += 0.25) {
    const x = q[0] + c * d, y = q[1] + s * d;
    if (across.some(road => road.points.some((b, i) => {
      if (!i) return false;
      const a = road.points[i - 1], ux = b[0] - a[0], uy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / (ux * ux + uy * uy || 1)));
      return Math.hypot(x - a[0] - ux * t, y - a[1] - uy * t) <= road.half;
    }))) return d;
  }
  return Infinity;
}

// Where a two-way road parts into its two one-way carriageways (no junction: nothing crosses), how far from the node the two are a lane
// apart (inner lane from inner lane), else 0. Their lanes start there: from the node itself they run closer than a car is wide, and the importer took the two
// directions for crossing paths and made one give way. A slip road leaves a road that goes on (two two-way arms), so it is not this.
function carriagewaySplit(id, arms, nodes) {
  const two = arms.filter(arm => arm.road.bidirectional);
  if (arms.length !== 3 || two.length !== 1 || nodes.get(id)?.tags?.highway) return 0;
  const out = arm => arm.first === id ? arm.points : arm.points.toReversed();
  const onward = points => { const [a, b] = [points[0], points.at(1)]; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
  const on = onward(out(two[0])) + Math.PI;
  const [a, b] = arms.filter(arm => arm !== two[0]);
  const leaves = arm => (arm.first === id ? arm.road.forward : arm.road.backward) > 0;
  if (leaves(a) === leaves(b) || [a, b].some(arm => Math.cos(onward(out(arm)) - on) < Math.SQRT1_2)) return 0;
  const at = (points, s) => { for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (s <= length) return [p[0] + (q[0] - p[0]) * s / length, p[1] + (q[1] - p[1]) * s / length];
    s -= length;
  } return points.at(-1); };
  // A carriageway's lanes lie about its way, so two ways are a lane apart when they are half of both roads' widths apart.
  const apart = [a, b].reduce((sum, arm) => sum + Math.max(arm.road.forward, arm.road.backward) * LANE_WIDTH_M / 2, 0) + SPLIT_SWEEP_M;
  const end = Math.min(roadLength(a.points), roadLength(b.points));
  let s = 0.5;
  while (s < end) { const [p, q] = [at(out(a), s), at(out(b), s)]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= apart) break; s += 0.5; }
  return s;
}

function travelLanes(allSegments, drivingSide, nodes, includeTunnelSections, clusters) {
  const leftHand = drivingSide === "left";
  // Road pieces inside a merged signal junction carry no lanes; its nodes count as one (site-signal-clusters.mjs).
  const segments = allSegments.filter(segment => !clusters.inside.has(segment));
  const junctionAt = id => clusters.junctionOf.get(id) ?? id;
  const arms = new Map();
  for (const section of segments) {
    registryAdd(arms, junctionAt(section.first), section);
    if (junctionAt(section.last) !== junctionAt(section.first)) registryAdd(arms, junctionAt(section.last), section);
  }
  const lanes = [];
  const tunnelSections = [];
  const incoming = new Map(), outgoing = new Map();
  for (const segment of segments) {
    const { road, points, key } = segment;
    const length = roadLength(points);
    const trim = id => {
      const junction = clusters.junctions.get(clusters.junctionOf.get(id));
      if (junction?.stops.has(id)) return Math.min(length * 0.23, STOP_SETBACK_M);
      // Inside a merged junction the clearance is to the roads meeting at this very node.
      const junctionArms = junction ? clusters.arms.get(id) : arms.get(id);
      if (junctionArms.length < 2) return 0;
      const split = !road.bidirectional && !junction && carriagewaySplit(id, junctionArms, nodes);
      if (split > 5) return Math.min(length * 0.45, split);
      if (directedSignal(id, junctionArms, nodes)) return Math.min(length * 0.23, 0.5);
      const nearSign = junctionArms.length === 2 && isOsmPrioritySign(nodes.get(id)?.tags?.highway);
      let setback = nearSign ? 0.5 : 5;
      if (junctionArms.length > 2 && junctionArms.every(arm => arm.road.roadClass === "road")) {
        for (const arm of junctionArms) {
          if (arm.road === road) continue;
          // Keep the waiting front outside wider crossing roads, with room for connector sweeps.
          setback = Math.max(setback, roadHalfWidth(arm.road) + LANE_WIDTH_M / 2);
        }
      }
      return Math.min(length * 0.23, setback);
    };
    const center = trimRoad(points, trim(segment.first), trim(segment.last));
    const cover = includeTunnelSections && road.roadClass === "tunnel";
    let rightM = Infinity;
    let leftM = -Infinity;
    for (const direction of ["forward", "backward"]) {
      const forward = direction === "forward";
      const start = junctionAt(forward ? segment.first : segment.last);
      const finish = junctionAt(forward ? segment.last : segment.first);
      const design = road.crossSection?.directions[direction];
      const count = design?.length ?? road[direction];
      if (!road.allowed[direction].length) continue;
      for (let index = 0; index < count; index++) {
        const medianIndex = leftHand ? count - 1 - index : index;
        const pitch = road.bidirectional ? (leftHand ? medianIndex + 0.5 : -(medianIndex + 0.5)) : (count - 1) / 2 - index;
        const laneDesign = design?.[medianIndex];
        const offset = laneDesign ? laneDesign.offset_m * (leftHand ? -1 : 1) : pitch * LANE_WIDTH_M;
        const width = laneDesign?.width_m ?? LANE_WIDTH_M;
        const reference = forward ? center : center.toReversed();
        const centerline_m = offsetSiteRoad(reference, offset);
        if (centerline_m.length < 2) continue;
        if (cover) {
          const sourceOffset = forward ? offset : -offset;
          rightM = Math.min(rightM, sourceOffset - width / 2);
          leftM = Math.max(leftM, sourceOffset + width / 2);
        }
        const lane = { id: `${key}:${direction}:${index}`, centerline_m,
          allowed_types: laneDesign?.allowed_types ?? road.kept[direction]?.[index] ?? road.allowed[direction], successors: [],
          width_m: width, road_class: road.roadClass, source_way_id: road.way.id, source_direction: direction, source_segment_id: key,
          source_lane_index: index, source_lane_count: count, source_start_node: start, source_end_node: finish,
          source_name: road.tags.name ?? null, source_highway: road.tags.highway, source_speed_mps: road.speed_mps,
          ...(segment.profile && { vertical_profile_source_ids: segment.profile.source_ids }),
          ...(["roundabout", "circular"].includes(road.tags.junction) && { source_junction: road.tags.junction }),
          ...(laneDesign && { design_offset_m: offset, design_source_ids: road.crossSection.source_ids,
            left_boundary_m: offsetSiteRoad(reference, offset + width / 2),
            right_boundary_m: offsetSiteRoad(reference, offset - width / 2) }) };
        const topology = { lane, segment };
        lanes.push(lane);
        registryAdd(incoming, finish, topology);
        registryAdd(outgoing, start, topology);
      }
    }
    if (cover && rightM < leftM) {
      const options = { preserveVertices: true };
      tunnelSections.push({ id: key, source_way_id: road.way.id,
        right_edge_m: offsetSiteRoad(points, rightM, options), left_edge_m: offsetSiteRoad(points, leftM, options) });
    }
  }
  return { lanes, incoming, outgoing, arms, tunnelSections };
}

function turnRestrictionScope(tags) {
  const legacyTiming = ["day_on", "day_off", "hour_on", "hour_off"].some(key => tags[key] !== undefined);
  const typed = Object.entries(tags).filter(([key]) => key.startsWith("restriction:"))
    .map(([key, value]) => [key.slice("restriction:".length), value]);
  if (tags.type !== "restriction") {
    if (typed.length) return null;
    typed.push([tags.type.slice("restriction:".length), tags.restriction]);
  } else if (typed.length && tags.restriction !== undefined) return null;

  const raw = typed.length ? typed[0][1] : tags.restriction;
  const isConditionalKey = key => key === "conditional" || key.endsWith(":conditional");
  const conditional = typed.some(([key]) => isConditionalKey(key));
  if (typed.some(([key, value]) => isConditionalKey(key) !== conditional || value !== raw)) return null;
  const modes = typed.map(([key]) => !conditional ? key : key === "conditional" ? null : key.slice(0, -":conditional".length));
  if (modes.includes(null) && modes.length !== 1 || modes.some(mode => mode !== null && !TURN_VEHICLE_TYPES.has(mode))) return null;
  const parsed = conditional ? parseConditionalTurn(raw) : undefined;
  // The turn itself can still be known even if its schedule is outside the supported syntax.
  let rule = conditional ? parsed?.value : raw;
  if (conditional && !parsed && typeof raw === "string") {
    const first = /^\s*([a-z_]+)\s*@/.exec(raw)?.[1];
    const values = [...raw.matchAll(/(?:^|;)\s*([a-z_]+)\s*@/g)].map(match => match[1]);
    if (first && values.every(value => value === first)) rule = first;
  }
  if (!TURN_RESTRICTIONS.has(rule)) return null;
  const except = typeof tags.except === "string" ? tags.except.split(";").map(token => token.trim()) : [];
  const scoped = modes.filter(mode => mode !== null);
  if (tags.except !== undefined && (scoped.length || !except.length ||
      except.some(mode => mode !== "moped" && !TURN_VEHICLE_TYPES.has(mode)))) return null;
  const types = modes => [...new Set(modes.map(mode => TURN_VEHICLE_TYPES.get(mode)))].sort();
  const modeledExceptions = except.filter(mode => TURN_VEHICLE_TYPES.has(mode));
  const alwaysActive = legacyTiming || (conditional && !parsed);
  return { kind: rule.startsWith("only_") ? "only" : "no", alwaysActive,
    psv: [...scoped, ...except].includes("psv"), moped: except.includes("moped"), scope: {
    ...(scoped.length && { applies_to_types: types(scoped) }), ...(modeledExceptions.length && { except_types: types(modeledExceptions) }),
    ...(conditional && { source_condition: raw }), ...(parsed && !alwaysActive && { calendar: parsed.calendar }),
  } };
}

function restrictionsFor(relations, nodeIds, wayIds, diagnose) {
  const byNode = new Map();
  const qualifiedNodes = [];
  const viaWay = [];
  for (const relation of [...relations.values()].sort(byId)) {
    const { tags = {}, members } = relation;
    if (typeof tags.type !== "string" || tags.type !== "restriction" && !tags.type.startsWith("restriction:")) continue;
    requireValid(Array.isArray(members) && members.every(isRecord), `Invalid OSM restriction ${relation.id}`);
    const via = members.filter(member => member.role === "via");
    const from = members.filter(member => member.role === "from" && member.type === "way");
    const to = members.filter(member => member.role === "to" && member.type === "way");
    const directlyAtNode = via.some(member => member.type === "node" && nodeIds.has(member.ref));
    const unknownVia = !via.some(member => member.type === "node") && members.some(member => member.type === "way" && wayIds.has(member.ref));
    if (!directlyAtNode && !unknownVia) continue;
    const rule = turnRestrictionScope(tags);
    if (!rule || from.length !== 1 || to.length !== 1) {
      diagnose("blocking", "turn_restriction_unresolved", { relation_id: relation.id,
        reason: !rule ? "unsupported_rule" : "invalid_members" });
      continue;
    }
    const { kind, psv, moped, scope, alwaysActive } = rule;
    if (psv) diagnose("approximation", "turn_exception_psv_bus_only", { relation_id: relation.id });
    // Imported traffic has a motorcycle class but no separate OSM moped class.
    if (moped) diagnose("approximation", "turn_exception_moped_unmodeled", { relation_id: relation.id });
    if (via.length === 1 && via[0].type === "node") {
      if (alwaysActive || moped || Object.keys(scope).length) qualifiedNodes.push({ id: relation.id, node: via[0].ref, from: from[0].ref, to: to[0].ref,
        kind, scope, alwaysActive });
      else registryAdd(byNode, via[0].ref, { from: from[0].ref, to: to[0].ref, only: kind === "only" });
    } else if (via.length && via.every(member => member.type === "way")) {
      viaWay.push({ id: relation.id, kind, wayIds: [from[0].ref, ...via.map(member => member.ref), to[0].ref], scope, alwaysActive });
    } else diagnose("blocking", "turn_restriction_unresolved", { relation_id: relation.id, reason: "invalid_members" });
  }
  return { byNode, qualifiedNodes, viaWay };
}

function compileNodeTurnPolicy(rule, { incoming, outgoing }) {
  const { id, node, from, to, kind, scope } = rule;
  const start = (incoming.get(node) ?? []).filter(({ lane }) => lane.source_way_id === from).map(({ lane }) => lane);
  const finish = (outgoing.get(node) ?? []).filter(({ lane }) => lane.source_way_id === to).map(({ lane }) => lane.id);
  const target = new Set(finish);
  if (!start.length || !finish.length || kind === "only" && !start.some(lane => lane.successors.some(next => target.has(next)))) return null;
  return { id: `osm-restriction:${id}`, source_relation_id: id, kind, lane_groups: [start.map(lane => lane.id), finish], ...scope };
}

// The same rule where its via node is inside a merged junction: no lane ends there, so it is said from the lane in to the lane
// out (site-signal-clusters.mjs ruleAcross). One entry for each approach it takes an exit from.
function compileJunctionTurnPolicy(rule, junction, clusters, restrictions, { lanes }) {
  const id = clusters.junctionOf.get(rule.node);
  return ruleAcross(rule, junction, clusters, restrictions).map(({ segment, direction, exits }, index) => {
    const lanesOf = (way, travel, end) => lanes.filter(lane => lane.source_way_id === way && lane.source_direction === travel &&
      lane[end] === id).map(lane => lane.id);
    const from = lanesOf(segment.road.way.id, direction, "source_end_node");
    const to = [...new Set(exits.flatMap(exit => lanesOf(exit.segment.road.way.id, exit.direction, "source_start_node")))];
    return from.length && to.length ? { id: `osm-restriction:${rule.id}${index ? `:${index + 1}` : ""}`, source_relation_id: rule.id,
      kind: "no", lane_groups: [from, to], ...rule.scope } : null;
  });
}

function heading(points, end) {
  const [a, b] = end ? points.slice(-2) : points.slice(0, 2);
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
}
heading.ofChord = true; // what the C++ of the lane ends takes for granted (map-core.mjs)

const turnAngle = (input, output) => turnBetween(heading(input.centerline_m, true), heading(output.centerline_m, false));

function segmentHeading(segment, direction, atTravelEnd) {
  const backward = direction === "backward";
  return heading(segment.mapped ?? segment.points, atTravelEnd !== backward) + (backward ? Math.PI : 0);
}

// only: the single way on from a merged junction, taken lane by lane however much it turns, lanes kept to the side of the turn.
function chooseExitLane(input, candidates, drivingSide, marked, only) {
  if (marked?.side === "left") return candidates[Math.min(marked.rank, candidates.length - 1)].lane;
  if (marked?.side === "right") return candidates.at(-1 - Math.min(marked.rank, candidates.length - 1)).lane;
  const turn = marked ? 0 : turnAngle(input, candidates[0].lane);
  if (Math.abs(turn) > 2.5) return null;
  const last = candidates.length - 1;
  if (only && turn > 0.6) return candidates[Math.min(input.source_lane_index, last)].lane;
  if (only && turn < -0.6) return candidates[last - Math.min(input.source_lane_count - 1 - input.source_lane_index, last)].lane;
  if (turn > 0.6) return input.source_lane_index === 0 ? candidates[0].lane : null;
  if (turn < -0.6) return input.source_lane_index === input.source_lane_count - 1 ? candidates.at(-1).lane : null;
  const insideIndex = drivingSide === "left" ? input.source_lane_count - 1 - input.source_lane_index : input.source_lane_index;
  // More lanes in than out and no turn:lanes to say which goes where: neighbours share, as evenly as the count allows, so that
  // no exit lane takes three while another takes one; an odd lane over goes to the outer side.
  const spare = input.source_lane_count - candidates.length;
  // Lanes with arrows that have as many lanes to go on into each take their own: turn lanes on the median side (a drawn right-turn
  // pocket, driving on the left) shift them aside, but no further than the exits allow.
  const inner = marked && (drivingSide === "left" ? marked.rank : marked.of - 1 - marked.rank);
  const matched = marked?.of <= candidates.length ? inner + Math.min(insideIndex - inner, candidates.length - marked.of)
    : spare > 0 && !marked && !input.source_osm_turn
    ? candidates.length - 1 - Math.floor((input.source_lane_count - 1 - insideIndex) * candidates.length / input.source_lane_count)
    : Math.min(insideIndex, candidates.length - 1);
  return candidates[drivingSide === "left" ? candidates.length - 1 - matched : matched].lane;
}

function chooseExitLanes(input, candidates, drivingSide, marked, only) {
  if (!candidates.length) return [];
  if (!input.design_source_ids && !candidates.some(({ lane }) => lane.design_source_ids)) {
    const lane = chooseExitLane(input, candidates, drivingSide, marked, only);
    return lane ? [lane] : [];
  }
  const outputs = new Set();
  for (const type of input.allowed_types) {
    const eligible = candidates.filter(({ lane }) => lane.allowed_types.includes(type));
    if (!eligible.length) continue;
    const lane = chooseExitLane(input, eligible, drivingSide, marked, only);
    if (lane) outputs.add(lane);
  }
  return [...outputs];
}

// A lane for buses alone.
const keptForBuses = lane => !lane.allowed_types.includes("car") && lane.allowed_types.includes("bus");

// The turns of one lane at a node where its approach or an exit has a lane kept for buses (`peers`: the approach's lanes, left to
// right). General traffic is counted among the lanes it may use: it turns from the one nearest the side, arrows are counted
// over those lanes, and straight on it keeps its line, so lanes are matched from the side away from the kept one. A bus lane
// turns where its place in the mapped count lets it.
function keptExitLanes(input, peers, exits, drivingSide, marked, only) {
  const buses = peers.filter(keptForBuses);
  if (keptForBuses(input)) return exits.flatMap(candidates => {
    const own = candidates.filter(({ lane }) => keptForBuses(lane));
    // straight on into bus lanes they keep their order among themselves; turns are as the mapped count has them
    const view = own.length && Math.abs(turnAngle(input, own[0].lane)) <= 0.6 ?
      { ...input, source_lane_index: buses.indexOf(input), source_lane_count: buses.length } : input;
    const lane = chooseExitLane(view, own.length ? own : candidates, drivingSide, marked?.get(candidates), only);
    return lane ? [lane] : [];
  });
  const general = peers.filter(lane => !keptForBuses(lane)), rank = general.indexOf(input);
  return exits.flatMap(candidates => {
    const open = candidates.filter(({ lane }) => !keptForBuses(lane));
    if (!open.length) return [];
    const side = marked?.get(candidates);
    const turn = side ? Math.PI : turnAngle(input, open[0].lane);
    // kept lanes left of general ones, on the approach or on the exit
    const onLeft = keptForBuses(peers[0]) || keptForBuses(candidates[0].lane);
    const extra = Math.abs(turn) <= 0.6 ? Math.max(0, open.length - general.length) : 0;
    const view = { ...input, source_lane_index: rank + (onLeft ? extra : 0), source_lane_count: general.length + extra };
    const lane = chooseExitLane(view, open, drivingSide, side, only);
    return lane ? [lane] : [];
  });
}

// Where a bus lane ends, or parts onto its own road, the general lanes beyond outnumber those in: the one beside the kept side
// feeds the ones left over.
function besideKeptLanes(input, peers, candidates, chosen, plain) {
  const general = peers.filter(lane => !keptForBuses(lane));
  const open = candidates.map(({ lane }) => lane).filter(lane => !keptForBuses(lane));
  const onLeft = keptForBuses(peers[0]) || keptForBuses(candidates[0].lane);
  const extra = open.length - general.length;
  if (extra <= 0 || input !== general.at(onLeft ? 0 : -1) || !chosen.some(lane => open.includes(lane))) return [];
  // only straight on: a turn takes one lane of the road it turns into, however many that has
  if (Math.abs(turnAngle(input, open[0])) > 0.6) return [];
  // more than the bus lane's own place is a road gaining lanes: only where it just carries on
  if (!plain && extra > (peers.length - general.length) - (candidates.length - open.length)) return [];
  return (onLeft ? open.slice(0, extra) : open.slice(-extra)).filter(lane => !chosen.includes(lane));
}

// Where the road just carries on and gains lanes, the lanes it adds are fed from the lane next to them: the outermost one in,
// which takes the exit it was matched to and every one further out. (Fewer lanes in than out leaves them with no way in.)
// Only lanes the map counts: where the importer inferred the count (site-lane-counts.mjs) nothing is added.
function addedLanes(input, candidates, drivingSide, chosen) {
  const left = drivingSide === "left";
  const outermost = input.source_lane_index === (left ? 0 : input.source_lane_count - 1);
  const at = candidates.findIndex(({ lane }) => chosen.includes(lane));
  // a reviewed cross-section says itself which lane goes where
  if (input.design_source_ids || candidates.some(({ lane }) => lane.design_source_ids)) return [];
  if (!outermost || at < 0 || candidates.length <= input.source_lane_count) return [];
  if (!["lanes", "lanes:forward", "lanes:backward"].some(key => candidates[0].segment.road.tags[key] !== undefined)) return [];
  return (left ? candidates.slice(0, at) : candidates.slice(at + 1)).map(({ lane }) => lane)
    .filter(lane => !chosen.includes(lane) && lane.allowed_types.some(type => input.allowed_types.includes(type)));
}

// A U-turn through a merged junction: from the lane next to the median to the one next to it on the other carriageway, where
// the exit lies on the median side, each step through the junction is possible and turn:lanes does not send the lane elsewhere.
function uTurnLanes(input, candidates, drivingSide, indications) {
  const left = drivingSide === "left";
  const median = lane => lane.source_lane_index === (left ? lane.source_lane_count - 1 : 0);
  const towards = left ? ["right", "sharp_right"] : ["left", "sharp_left"];
  if (!median(input) || indications?.length && !indications.some(turn => towards.includes(turn))) return [];
  const [x, y] = input.centerline_m.at(-1), angle = heading(input.centerline_m, true);
  const side = ([px, py]) => Math.cos(angle) * (py - y) - Math.sin(angle) * (px - x); // positive: to the left
  const eligible = candidates.filter(({ lane }) => lane.allowed_types.some(type => input.allowed_types.includes(type)));
  const lane = eligible.at(left ? -1 : 0)?.lane;
  return lane && (left ? -side(lane.centerline_m[0]) : side(lane.centerline_m[0])) > 0 ? [lane] : [];
}

// Where two lanes of one road go on as one, the law has them take turns while traffic is congested: 道路交通安全規則 art. 98
// para. 1 item 4 (motorcycles art. 99 item 4), and Highway Code rule 134 recommends it at very low speed. No such rule was found
// for Illinois, and other countries were not read, so only these two are marked.
export const LANE_DROP_TURN_COUNTRIES = codesWith("laneDropTurns");
function markLaneDrops(rules, movements, lanes, country, diagnose) {
  const byId = new Map(movements.map(row => [row.id, row])), laneById = new Map(lanes.map(lane => [lane.id, lane]));
  const exits = Map.groupBy(movements, row => row.incoming_lane_id);
  // not where either lane has another way straight on: the road then keeps its lanes (a bus lane ending, say)
  const goesOnlyInto = (lane, out) => exits.get(lane.id).every(row => row.outgoing_lane_id === out.id ||
    Math.abs(turnAngle(lane, laneById.get(row.outgoing_lane_id))) > 0.6);
  // nor where the map's arrows turn a lane: two turn lanes into a one-lane side road are not a road going on
  const turns = lane => lane.source_osm_turn?.indications?.some(turn => /^(sharp_)?(left|right)$/.test(turn));
  for (const rule of rules) {
    if (rule.priority_movement_ids.length !== 1) continue;
    const pair = [rule.movement_id, rule.priority_movement_ids[0]].map(id => byId.get(id));
    const [from, other] = pair.map(row => laneById.get(row.incoming_lane_id));
    const out = laneById.get(pair[0].outgoing_lane_id);
    // 0.6 rad is what chooseExitLane takes for a turn
    if (from === other || pair[0].outgoing_lane_id !== pair[1].outgoing_lane_id || from.source_way_id !== other.source_way_id ||
      from.source_direction !== other.source_direction ||
      [from, other].some(lane => turns(lane) || Math.abs(turnAngle(lane, out)) > 0.6 || !goesOnlyInto(lane, out))) continue;
    if (LANE_DROP_TURN_COUNTRIES.includes(country)) rule.lane_drop_turns = true;
    else diagnose("approximation", "lane_drop_turns_not_applied", { node_id: pair[0].source_node_id, movement_id: rule.movement_id, country });
  }
}

// geometry: the connectors the lane-end passes built (not built again). Without it, stop at which lane joins which. bare: the first pass, which
// only asks for that and for the stop lines: what crosses what, and who gives way without a sign, is left out.
function connections(topology, nodes, restrictions, diagnose, drivingSide, crossingControls, clusters, country, geometry, signedTurnYields, laneDropTurns, ringDropOuterYields, mendTurns, bare = false) {
  const { incoming, outgoing, arms } = topology;
  const movements = [], stop_lines = [], signal_groups = [], yield_rules = [];
  // A node the selection names as the controller of a signalled zebra has a signal, tagged or not.
  const walkControllers = new Set([...crossingControls.values()].flatMap(row => row.controllers));
  const controlled = new Map();
  const stopLineIds = new Set();
  const tight = [], kinked = [], merging = [];
  // Movements of one road that meet (one exit lane, or paths too close to pass): the one from further out gives way to those
  // inside it. Not where two lanes of one approach run into one lane and the map says which goes straight on: that one has the
  // way (道路交通安全規則 art. 98 para. 1 item 4; item 6, the lane moved into), whichever side it is on.
  const laneById = new Map(topology.lanes.map(lane => [lane.id, lane]));
  // Of a over b, two lanes of one approach into two exits: a stays on its road (the same way, or its name) and b leaves it — a
  // turning car gives way to one going straight on (art. 102: 轉彎車應讓直行車), whichever lane it is in. Where both stay or both
  // leave, the smaller turn goes on only if the other is a turn by the threshold of the lane assignment (0.6).
  // Into one exit lane: the exit starts nearer a's line, carried straight on, than b's, and a turns no more into it. Where the two
  // are equal, or the shift says one and the turn the other, neither is over the other.
  function goesOnOver(a, b) {
    const lanes = [a, b].map(movement => laneById.get(movement.incoming_lane_id)), out = laneById.get(a.outgoing_lane_id);
    if (lanes[0] === lanes[1] || lanes[0].source_way_id !== lanes[1].source_way_id ||
      lanes[0].source_direction !== lanes[1].source_direction) return false;
    if (a.outgoing_lane_id !== b.outgoing_lane_id) {
      const exits = [a, b].map(movement => laneById.get(movement.outgoing_lane_id));
      const [stays, otherStays] = exits.map((exit, i) => exit.source_way_id === lanes[i].source_way_id ||
        Boolean(exit.source_name) && exit.source_name === lanes[i].source_name);
      if (stays !== otherStays) return stays;
      const [turn, otherTurn] = exits.map((exit, i) => Math.abs(turnAngle(lanes[i], exit)));
      return turn <= 0.6 && otherTurn > 0.6;
    }
    const [u, v] = out.centerline_m[0];
    const [near, far] = lanes.map(lane => { // the sideways shift from each lane's line to the exit lane's start
      const [x, y] = lane.centerline_m.at(-1), angle = heading(lane.centerline_m, true);
      return Math.abs(Math.cos(angle) * (v - y) - Math.sin(angle) * (u - x));
    });
    // 1e-9: equal but for the arithmetic
    return near < far - 1e-9 &&
      Math.abs(turnAngle(lanes[0], out)) <= Math.abs(turnAngle(lanes[1], out)) + 1e-9;
  }
  function mergeYields(group, byLane, meet = () => true) {
    const insideOrder = drivingSide === "left" ? -1 : 1;
    const ordered = group.toSorted((a, b) => insideOrder *
      (byLane.get(a.incoming_lane_id).source_lane_index - byLane.get(b.incoming_lane_id).source_lane_index));
    for (const [index, movement] of ordered.entries()) {
      // those inside it that it does not go straight on over, and any further out that goes straight on over it
      const inside = ordered.filter((other, at) => other !== movement && meet(movement, other) &&
        (goesOnOver(other, movement) || at < index && !goesOnOver(movement, other))).map(other => other.id);
      for (const other of ordered.slice(0, index)) {
        const a = byLane.get(movement.incoming_lane_id), b = byLane.get(other.incoming_lane_id);
        if (a !== b && a.source_way_id === b.source_way_id && a.source_direction === b.source_direction && meet(movement, other) &&
          other.outgoing_lane_id === movement.outgoing_lane_id && !goesOnOver(other, movement) && !goesOnOver(movement, other)) {
          diagnose("approximation", "lane_merge_straight_on_unclear",
            { node_id: movement.source_node_id, movement_ids: [other.id, movement.id] });
        }
      }
      if (!inside.length) continue;
      const rule = { id: `yield:${movement.id}`, movement_id: movement.id, priority_movement_ids: inside, min_gap_s: 2,
        priority_lookahead_m: 20 };
      yield_rules.push(rule);
      merging.push(rule);
    }
  }
  function stopLineFor(lane) {
    const id = `stop:${lane.id}`;
    if (stopLineIds.has(id)) return id;
    stopLineIds.add(id);
    const [x, y, z] = lane.centerline_m.at(-1);
    const angle = heading(lane.centerline_m, true);
    const dx = -Math.sin(angle) * lane.width_m / 2, dy = Math.cos(angle) * lane.width_m / 2;
    stop_lines.push({ id, lane_id: lane.id, line_m: [[x - dx, y - dy, z], [x + dx, y + dy, z]] });
    return id;
  }
  for (const [nodeId, approaches] of incoming) {
    const exits = outgoing.get(nodeId);
    if (!exits) continue;
    const tag = nodes.get(nodeId)?.tags?.highway;
    const merged = clusters.junctions.get(nodeId);
    const usesSignal = merged !== undefined || tag === "traffic_signals";
    // A signal node on an open road mapped for one direction: the other direction passes it without a stop line.
    const signalled = merged ? null : directedSignal(nodeId, arms.get(nodeId), nodes);
    const intersection = arms.get(nodeId).length > 2 || usesSignal;
    // A node whose every arm is a motorway or motorway link (an untagged diverge, merge or fork) is access-controlled and
    // grade-separated: it gets no signal phases and no priority fallback (v0.4 T8: the fallback made motorway traffic wait at red).
    const freewayNode = intersection && !usesSignal && !isOsmPrioritySign(tag) && !crossingControls.has(nodeId) &&
      arms.get(nodeId).every(arm => FREEWAY_CLASSES.has(arm.road.tags.highway));
    const junction = !freewayNode && (intersection || isOsmPrioritySign(tag));
    const local = [];
    const movementArms = new Map();
    const turnsByApproach = new Map();
    for (const { lane: input, segment } of approaches) {
      const targets = new Map();
      const reachable = merged && reachableExits(segment, input.source_direction, merged, clusters, restrictions);
      // A merged junction's rules were applied node by node on the way through it.
      const rules = merged ? [] : (restrictions.get(nodeId) ?? []).filter(rule => rule.from === input.source_way_id);
      for (const exit of exits) {
        if (exit.segment === segment || reachable && !reachable.has(`${exit.segment.key}:${exit.lane.source_direction}`)) continue;
        registryAdd(targets, exit.segment.key, exit);
      }
      const { road } = segment;
      const endOfWay = input.source_direction === "forward" ? road.way.nodes.at(-1) : road.way.nodes[0];
      const approach = `${segment.key}:${input.source_direction}`;
      if (junction && (merged ? merged.nodes.has(endOfWay) : endOfWay === nodeId) && !turnsByApproach.has(approach)) {
        turnsByApproach.set(approach, osmTurnLanes(road, input, diagnose));
      }
      const tags = turnsByApproach.get(approach);
      const indications = tags?.lists[input.source_lane_index];
      if (tags) input.source_osm_turn = { way_id: input.source_way_id, key: tags.key, indications };
      const candidatesByExit = [...targets.values()];
      const approachHeading = tags && segmentHeading(segment, input.source_direction, true);
      const angleTo = ({ segment: target, lane }) => {
        const angle = segmentHeading(target, lane.source_direction, false) - approachHeading;
        return Math.atan2(Math.sin(angle), Math.cos(angle));
      };
      const detail = { way_id: input.source_way_id, node_id: nodeId, lane_id: input.id };
      const marked = indications?.length ? markedTurnTargets(tags.lists, input.source_lane_index,
        candidatesByExit, angleTo, diagnose, detail) : null;
      const allowed = lane => !rules.some(rule => rule.only ? rule.to !== lane.source_way_id : rule.to === lane.source_way_id);
      const uTurns = merged ? candidatesByExit.filter(candidates => Math.abs(turnAngle(input, candidates[0].lane)) > 2.5) : [];
      const onward = candidatesByExit.filter(candidates => !uTurns.includes(candidates));
      const only = Boolean(merged) && onward.length === 1;
      const peers = approaches.filter(row => row.segment === segment && row.lane.source_direction === input.source_direction)
        .map(row => row.lane).sort((a, b) => a.source_lane_index - b.source_lane_index);
      const around = [...peers, ...onward.flat().map(row => row.lane)];
      const kept = !around.some(lane => lane.design_source_ids) && around.some(keptForBuses);
      const general = peers.filter(lane => !keptForBuses(lane));
      let own = marked, open = [];
      if (kept) {
        let lost = [];
        // the arrows of the lanes general traffic may use, counted over those lanes
        if (!keptForBuses(input) && tags) {
          const arrows = general.map(lane => tags.lists[lane.source_lane_index]);
          const marks = (lists, index) => lists[index].length ?
            markedTurnTargets(lists, index, candidatesByExit, angleTo, () => {}, detail) : null;
          own = marks(arrows, general.indexOf(input));
          // a way the map gives only the bus lane's arrow is left as it was, from the lane beside it
          if (arrows.every(list => list.length)) lost = onward.filter(candidates => peers.some((lane, index) =>
            keptForBuses(lane) && marks(tags.lists, index)?.has(candidates)) && !arrows.some((_, index) => marks(arrows, index)?.has(candidates)));
          if (lost.length) diagnose("approximation", "turn_only_from_bus_lane", detail);
        }
        open = onward.filter(candidates => only || !own || own.has(candidates) || lost.includes(candidates))
          .map(candidates => candidates.filter(({ lane }) => allowed(lane))).filter(candidates => candidates.length);
      }
      let outputs = kept ? keptExitLanes(input, peers, open, drivingSide, only ? undefined : own, only) : onward.flatMap(candidates => {
        if (!only && marked && !marked.has(candidates)) return [];
        return chooseExitLanes(input, candidates.filter(({ lane }) => allowed(lane)), drivingSide,
          only ? undefined : marked?.get(candidates), only);
      });
      // a junction, a signal or a side road decides for itself which lane goes where; a road that only buses may take is no
      // side road to general traffic
      const plain = !merged && !crossingControls.has(nodeId) && (!junction && arms.get(nodeId).length === 2 || kept && !usesSignal &&
        arms.get(nodeId).filter(arm => Object.values(arm.road.allowed).some(types => types.includes("car"))).length === 2);
      if (kept && !keptForBuses(input)) for (const candidates of open)
        outputs.push(...besideKeptLanes(input, peers, candidates, outputs, plain));
      else if (!kept && plain)
        for (const candidates of onward) outputs.push(...addedLanes(input, candidates.filter(({ lane }) => allowed(lane)), drivingSide, outputs));
      // the U-turn too is from the lane nearest the median that the vehicle may use
      const nearest = !kept || keptForBuses(input) ? input :
        { ...input, source_lane_index: general.indexOf(input), source_lane_count: general.length };
      for (const candidates of uTurns) {
        const { segment: target, lane } = candidates[0];
        if (reachable.get(`${target.key}:${lane.source_direction}`).gentle) outputs.push(...uTurnLanes(nearest, candidates, drivingSide, indications));
      }
      // Where the map draws no arrows, who turns across the bus lane is not said: the lane beside it does, as the edge lane did.
      if (junction && kept && !keptForBuses(input) && keptForBuses(peers[0]) !== keptForBuses(peers.at(-1))) for (const output of outputs) {
        const angle = turnAngle(input, output);
        if (Math.abs(angle) > 0.6 && (angle > 0) === keptForBuses(peers[0]) && !indications?.length)
          diagnose("approximation", "turn_across_bus_lane", { ...detail, to_way_id: output.source_way_id });
      }
      for (const output of outputs) {
        const a = input.centerline_m.at(-1), b = output.centerline_m[0];
        input.successors.push(output.id);
        if (pointsDistance(a, b) < 0.0001 && !junction) continue;
        if (pointsDistance(a, b) < 0.0001) {
          input.successors.pop();
          diagnose("blocking", "degenerate_controlled_movement",
            { way_id: input.source_way_id, node_id: nodeId, lane_id: input.id });
          continue;
        }
        const id = `join:${input.id}>${output.id}`;
        const { path_m, min_radius_m: radius, kink_rad } = geometry?.junction(input.centerline_m, output.centerline_m) ??
          { path_m: [a, b], min_radius_m: null };
        if (kink_rad !== undefined) kinked.push({ movement_id: id, heading_step_rad: kink_rad });
        const movement = { id, incoming_lane_id: input.id, outgoing_lane_id: output.id, path_m, source_node_id: nodeId,
          ...(radius !== null && { curve_min_radius_m: radius }) };
        // Lane ends are cut back for a car (site-stop-clearance.mjs); a turn still tighter than a class can steer is listed.
        const classes = radius === null ? [] : Object.entries(CLASS_MIN_RADIUS_M)
          .filter(([type, minimum]) => radius < minimum && input.allowed_types.includes(type) && output.allowed_types.includes(type))
          .map(([type, minimum]) => ({ type, min_radius_m: minimum }));
        if (classes.length) tight.push({ movement_id: id, radius_m: radius, classes });
        if (signalled && input.source_direction !== signalled) { movements.push(movement); continue; }
        local.push(movement);
        registryAdd(movementArms, segment.key, movement);
      }
    }
    movements.push(...local);
    const byLane = new Map(approaches.map(({ lane }) => [lane.id, lane]));
    const crossing = crossingControls.get(nodeId);
    if (crossing) {
      const stopIds = [...new Set(local.map(movement => movement.incoming_lane_id))].map(laneId => stopLineFor(byLane.get(laneId)));
      const source = crossing.parts.length === 1 ? crossing.wayId : `${crossing.wayId}:${nodeId}`;
      signal_groups.push({ id: `phase:crossing-road:${source}`, source_node_id: crossing.controllers[0],
        movement_ids: local.map(movement => movement.id), stop_line_ids: stopIds, crossing_role: "motor",
        ...(crossing.parts.length > 1 && { source_crossing_node_id: nodeId }) });
    }
    const receivers = Map.groupBy(local, movement => movement.outgoing_lane_id);
    for (const [exit, group] of receivers) {
      if (group.length < 2) continue;
      // only a reviewed cross-section leaves something to verify; a mapped lane drop merges like any other
      if (group.some(movement => byLane.get(movement.incoming_lane_id).design_source_ids))
        diagnose("approximation", "cross_section_transition_unverified", { node_id: nodeId, exit_lane_id: exit });
      if (!junction) mergeYields(group, byLane);
    }
    if (junction && local.length) controlled.set(nodeId, { nodeId, usesSignal, intersection, approaches, local, byLane, movementArms });
  }
  if (!geometry) return { movements };
  if (mendTurns) {
    // before the controls, which say from these paths what crosses what
    const mended = mendShortTurns(topology.lanes, movements, new Set(stop_lines.map(line => line.lane_id)));
    if (mended.length) diagnose("approximation", "short_turn_started_before_its_piece", { movement_ids: mended });
  }
  if (tight.length) diagnose("approximation", "junction_path_radius_below_vehicle_minimum", { movements: tight });
  if (kinked.length) diagnose("approximation", "junction_path_not_tangent", { movements: kinked });
  const signs = compileSiteSignControls(controlled, topology.lanes, nodes, stopLineFor, diagnose,
    signedTurnYields ? { turnAcross: drivingSide } : {});
  const ring = compileSiteRoundaboutControls(controlled, topology.lanes, signs, diagnose,
    ringDropOuterYields ? { outerYields: drivingSide } : {});
  const nodeByMovement = new Map(movements.map(row => [row.id, row.source_node_id]));
  yield_rules.push(...ring.yield_rules, ...signs.yield_rules.filter(row => !ring.controlledNodes.has(nodeByMovement.get(row.movement_id))));
  const unsignalized_junctions = [];
  for (const record of controlled.values()) {
    const { nodeId, intersection, usesSignal, local, byLane, movementArms } = record;
    if (ring.controlledNodes.has(nodeId)) continue;
    if (signs.controlledNodes.has(nodeId)) {
      if (bare) continue;
      // On a signed intersection all movements have a native STOP or yield/priority permit.
      if (intersection) for (const movement of local) {
        movement.conflict_movement_ids = local.filter(other => other !== movement && excludes(movement, other)).map(other => other.id);
      }
      continue;
    }
    if (!usesSignal && !walkControllers.has(nodeId)) {
      if (bare) continue;
      // No signal is invented where none is mapped. A node on one road (an unresolved sign) has nothing to give way to.
      const control = intersection && !crossingControls.has(nodeId) &&
        compileSitePriorityControls(record, topology.lanes, country);
      diagnose("approximation", "junction_priority_unverified", { node_id: nodeId, ...control?.basis });
      if (control) unsignalized_junctions.push(control.junction);
      // No rule between approaches covers two lanes of one road that meet inside the junction, so the lane-merge give-way does.
      // A yield rule alone does not keep them out of the box together: they are declared conflicting, as all movements were before.
      for (const group of intersection ? movementArms.values() : []) {
        mergeYields(group, byLane, pathsMeet);
        for (const movement of group) {
          const meeting = group.filter(other => pathsMeet(movement, other)).map(other => other.id);
          if (meeting.length) movement.conflict_movement_ids = [...new Set([...movement.conflict_movement_ids ?? [], ...meeting])];
        }
      }
      continue;
    }
    if (usesSignal) diagnose("approximation", "traffic_signals_without_timing", { node_id: nodeId,
      ...(clusters.junctions.has(nodeId) && { merged_node_ids: [...clusters.junctions.get(nodeId).nodes].sort((a, b) => a - b) }) });
    else diagnose("approximation", "junction_priority_unverified", { node_id: nodeId });
    for (const [segmentId, group] of movementArms) {
      const stopIds = [...new Set(group.map(movement => movement.incoming_lane_id))].map(laneId => stopLineFor(byLane.get(laneId)));
      signal_groups.push({ id: `phase:${nodeId}:${segmentId}`, source_node_id: nodeId,
        movement_ids: group.map(movement => movement.id), stop_line_ids: stopIds });
    }
    if (!bare) for (const movement of local) {
      movement.conflict_movement_ids = local.filter(other => other !== movement && excludes(movement, other)).map(other => other.id);
    }
  }
  // Two lanes that end in one lane, ordered by a give-way rule (a roundabout entry, a lane dropped between two ways): the two
  // movements hold the same place, so they are also declared conflicting, and the core lets one follow the other in on that.
  // Where no rule names them (an unresolved node) they stay as they are: a conflict may only join controlled movements.
  const byId = new Map(movements.map(movement => [movement.id, movement]));
  const declare = (movement, other) => { movement.conflict_movement_ids = [...new Set([...movement.conflict_movement_ids ?? [], other.id])]; };
  for (const rule of yield_rules) for (const id of rule.priority_movement_ids) {
    const movement = byId.get(rule.movement_id), other = byId.get(id);
    if (!movement || !other || movement.incoming_lane_id === other.incoming_lane_id || movement.outgoing_lane_id !== other.outgoing_lane_id) continue;
    declare(movement, other);
    declare(other, movement);
  }
  if (laneDropTurns) markLaneDrops(merging, movements, topology.lanes, country, diagnose);
  return { movements, stop_lines, signal_groups, ...(yield_rules.length && { yield_rules }),
    ...(signs.stop_controls.length && { stop_controls: signs.stop_controls }),
    ...(signs.all_way_stops.length && { all_way_stops: signs.all_way_stops }),
    ...(unsignalized_junctions.length && { unsignalized_junctions }) };
}

// The roads of the selection as lanes, their junctions and controls, and without a pedestrian level the mapped footways: all that
// native/map/site_import.cpp does too (map-core.mjs). `told`: diagnostics that come after those about walkers and crosswalks.
function importRoads(source, area, { crossSections, verticalProfiles, drivingSide, walkCrossings, walkSignals, includeTunnelSections, walkers,
  clock, crossingSource, inferLanes, signedTurnYields, laneDropTurns, ringDropOuterYields, mendShortTurns: mendTurns }, diagnose, told) {
  const { node: nodes, way: ways, relation: relations } = snapshotObjects(simulationSource(source));
  const project = createWgs84EnuProjector(area.origin);
  const projected = new Map();
  const bound = siteExtent(area, project);
  const coverage = coverageFor(source.bounds, area, project);
  if (coverage === "partial") diagnose("blocking", "snapshot_does_not_cover_selection");
  if (coverage === "unknown") diagnose("approximation", "snapshot_coverage_unverified");
  const roads = [], sharedRoads = [];
  for (const id of crossSections?.keys() ?? []) {
    requireValid(DRIVE_ROADS.has(ways.get(id)?.tags?.highway), `Unknown cross-section road ${id} in OSM snapshot`);
  }
  for (const id of verticalProfiles?.keys() ?? []) {
    requireValid(DRIVE_ROADS.has(ways.get(id)?.tags?.highway), `Unknown vertical profile road ${id} in OSM snapshot`);
  }
  const laneCounts = inferLanes ? inferLaneCounts([...ways.values()].sort(byId)
    .filter(way => DRIVE_ROADS.has(way.tags?.highway) && way.nodes?.every(id => nodes.has(id))), nodes) : new Map();
  for (const way of [...ways.values()].sort(byId)) {
    if (!DRIVE_ROADS.has(way.tags?.highway)) continue;
    requireValid(Array.isArray(way.nodes) && way.nodes.length >= 2 && way.nodes.every(id => nodes.has(id)),
      `Missing geometry in OSM way ${way.id}`);
    for (const id of way.nodes) if (!projected.has(id)) projected.set(id, project(nodes.get(id)));
    if (!clipSiteRoad(way.nodes.map(id => ({ point: projected.get(id), id })), bound).length) continue;
    const road = roadDefinition(way, diagnose, crossSections?.get(way.id), verticalProfiles?.has(way.id), clock, laneCounts.get(way.id));
    if (road) (road.sharedSingleLane ? sharedRoads : roads).push(road);
  }
  const vertical = compileSiteVerticalProfiles(verticalProfiles, ways, projected);
  if (vertical.profiles.size) for (const { way } of roads) {
    if (!vertical.profiles.has(way.id) && way.nodes.some(id => vertical.shared.has(id) && inSiteExtent(projected.get(id), bound))) {
      diagnose("approximation", "unprofiled_road_tied_to_vertical_profile", { way_id: way.id });
    }
  }
  const selectedCrossings = selectedSitePedestrianCrossings(walkCrossings, walkSignals, ways, nodes, roads, project, bound);
  const crossingNodes = new Set(selectedCrossings.flatMap(row => row.parts.map(part => part.node)));
  // Every drivable way and railway of the snapshot, so that a height does not depend on the selection.
  const all = [...ways.values()].sort(byId).filter(way => way.nodes?.every(id => nodes.has(id)));
  const flat = new Map();
  const point = id => flat.get(id) ?? (nodes.has(id) ? flat.set(id, project(nodes.get(id))).get(id) : undefined);
  const auto = roadHeights(all.filter(way => DRIVE_ROADS.has(way.tags?.highway)), all.filter(way => way.tags?.railway && !marked(way.tags.tunnel)), point,
    new Set(all.flatMap(way => way.nodes).filter(id => ["traffic_signals", "stop", "give_way", "crossing"].includes(nodes.get(id).tags?.highway))), vertical.shared,
    all.filter(way => way.tags?.highway && !DRIVE_ROADS.has(way.tags.highway) && !marked(way.tags.tunnel)));
  for (const { way, layer, roadClass } of roads) if (layer !== 0 && roadClass === "road" && !vertical.profiles.has(way.id)) {
    diagnose("approximation", "layer_without_structure_kept_level", { way_id: way.id, source_layer: layer });
  }
  for (const { way } of roads) if (auto.approaches.has(way.id)) diagnose("approximation", "ramp_on_approach_assumed", { way_id: way.id });
  for (const { way } of [...roads, ...sharedRoads]) {
    const found = auto.structures.get(way.id);
    if (!found || vertical.profiles.has(way.id)) continue;
    if (found.level) diagnose("approximation", "structure_kept_level", { way_id: way.id, reason: found.level });
    else if (found.grade > 0.0801 || found.short) diagnose("approximation", "ramp_steeper_than_recommended",
      { way_id: way.id, grade: Math.round(found.grade * 1000) / 1000, ...(found.short && { clearance: "short_at_a_crossing" }) });
  }
  // Pedestrians (site-walkers.mjs), only when asked for: mapped crossings, split at mid-block ones.
  requireValid(!walkers || !walkCrossings.length && !walkSignals.size, "Choose either a pedestrian level or explicit walk crossings");
  const walk = walkers?.source ?? crossingSource ?? simulationSource(source);
  const walking = walkers && prepareSiteWalkers({ walk, nodes, roads, project, bound, diagnose });
  // Lane ends before the crossings (site-crossings.mjs), with pedestrians or without, those just past the selection's edge too.
  // A zebra named by the selection is bound by its own rules (site-pedestrian-crossings.mjs).
  const stopping = (({ mapped, ringed }) => mapped.filter(row => row.stops && !ringed.has(row) &&
    (walking || !selectedCrossings.some(chosen => chosen.wayId === row.id || chosen.parts.some(part => part.node === row.id)))))(
    mappedCrossings({ walk, nodes, roads, project, bound: [bound[0].map(v => v - CROSSING_REACH_M), bound[1].map(v => v + CROSSING_REACH_M)] }));
  const country = priorityCountry(area.origin);
  const segments = defineSegments(roads, nodes, projected, bound, walking ? walking.splitNodes : crossingNodes, vertical, auto,
    stopping, stopClear(country).normal, node => {
      // The line, outwards from the node, of the one drivable way not selected itself that starts or ends here.
      const next = [...ways.values()].filter(way => DRIVE_ROADS.has(way.tags?.highway) && (way.nodes[0] === node || way.nodes.at(-1) === node) &&
        !roads.some(road => road.way.id === way.id));
      if (next.length !== 1 || !next[0].nodes.every(id => nodes.has(id))) return [];
      return (next[0].nodes[0] === node ? next[0].nodes : next[0].nodes.toReversed()).slice(1).map(id => project(nodes.get(id)).slice(0, 2));
    }, countryData(country).crossing.stopAtGiveWay);
  alignForks(segments, nodes, LANE_WIDTH_M); // before anything is measured along the branches (site-forks.mjs)
  // Via-way, conditional and class-specific rules are compiled onto lanes, so their via node, or every node of their via ways,
  // must stay a lane end of its own.
  const roadIds = new Set(roads.map(road => road.way.id));
  const segmentNodes = segments.flatMap(segment => [segment.first, segment.last]);
  const { qualifiedNodes, viaWay } = restrictionsFor(relations, new Set(segmentNodes), roadIds, () => {});
  const heldNodes = new Set(qualifiedNodes.map(rule => rule.node));
  const viaRules = viaWay.map(rule => rule.wayIds.slice(1, -1).flatMap(id => ways.get(id)?.nodes ?? []));
  const crossingFrom = (segment, node) => {
    const line = segment.first === node ? segment.points : segment.points.toReversed();
    return Math.min(...stopping.filter(row => row.wayId === undefined || (segment.covers?.has(row.wayId) ?? row.wayId === segment.road.way.id))
      .flatMap(row => crossingStations(line, row.wide ?? row.line)));
  };
  // A junction is kept apart for a node rule only where the rule cannot be said from a lane in to a lane out.
  const cluster = (held, report) => signalClusters(segments, nodes, { splitNodes: crossingNodes, diagnose: report, heldNodes: held,
    viaRules, crossingFrom, room: CAR.length + stopClear(country).min });
  const free = cluster(new Set(), () => {});
  const plainRules = restrictionsFor(relations, new Set(segmentNodes), roadIds, () => {}).byNode;
  const unsaid = qualifiedNodes.filter(rule => {
    const junction = free.junctions.get(free.junctionOf.get(rule.node));
    return !junction || !ruleAcross(rule, junction, free, plainRules).length;
  });
  const clusters = cluster(new Set(unsaid.map(rule => rule.node)), diagnose);
  const signaled = selectedCrossings.filter(row => row.controllers.length);
  requireValid(signaled.every(row => row.controllers.some(id => nodes.get(id)?.tags?.highway === "traffic_signals" || clusters.junctionOf.has(id))),
    "Expected a directly connected signalized junction OSM node for each signalized zebra");
  // Any node of a merged junction stands for the junction.
  for (const row of signaled) row.controllers = [...new Set(row.controllers.map(id => clusters.junctionOf.get(id) ?? id))].sort((a, b) => a - b);
  const crossingControls = walking ? walking.controls : new Map(signaled.flatMap(row => row.parts.map(part => [part.node, row])));
  const passable = id => !nodes.get(id)?.tags?.highway?.match(/^(traffic_signals|stop|give_way)$/) && !heldNodes.has(id) &&
    !crossingControls.has(id) && !clusters.junctionOf.has(id) && !walking?.splitNodes.has(id);
  // A piece of road whose lanes are shorter than a car joins its neighbour. A node or way a turn restriction names stays.
  // A merged junction (site-signal-clusters.mjs) holds its arms by reference: the arm is kept and takes its neighbour in.
  const restricted = new Set([...relations.values()].filter(row => row.tags?.type?.startsWith("restriction"))
    .flatMap(row => row.members?.map(member => `${member.type}/${member.ref}`) ?? []));
  const held = new Set([...restricted].filter(ref => ref.startsWith("way/")).flatMap(ref => ways.get(+ref.slice(4))?.nodes ?? []));
  const crumb = () => new Set(travelLanes(segments, drivingSide, nodes, false, clusters).lanes
    .filter(lane => laneLength(lane.centerline_m) < CAR.length).map(lane => lane.source_segment_id));
  for (let short = crumb(); joinShortPieces(segments,
    piece => short.has(piece.key),
    id => nodes.has(id) && passable(id) && !nodes.get(id).tags?.highway && !nodes.get(id).tags?.barrier && !restricted.has(`node/${id}`) && !held.has(id)
      && !crossingNodes.has(id),
    piece => clusters.junctionOf.has(piece.first) || clusters.junctionOf.has(piece.last),
    (gone, kept, node, far) => {
      if (clusters.arms.has(far)) clusters.arms.set(far, clusters.arms.get(far).map(piece => piece === gone ? kept : piece));
      clusters.arms.delete(node);
    }); short = crumb());
  // Bends a car cannot follow are rounded before the lanes are laid, so that lines and boundaries bend together
  // (site-geometry.mjs). The inner lane bends tighter than the road's middle by its offset.
  const bent = [];
  for (const segment of segments) {
    if (segment.road.crossSection) continue;
    const { points, tight } = smoothBends(segment.points, CAR_TURN_M + roadHalfWidth(segment.road) - LANE_WIDTH_M / 2, (LANE_WIDTH_M - CAR.width) / 2);
    segment.points = points;
    if (tight.length) bent.push({ way_id: segment.road.way.id, at_m: tight.map(m => Math.round(m * 10) / 10) });
  }
  if (bent.length) diagnose("approximation", "road_bend_below_design_vehicle", { ways: bent });
  // Lanes are laid again wherever a piece too short for its line has taken road from its neighbour (slideCut).
  let topology, crossingEnds, ruled, giveWay;
  for (let pass = 0; ; pass++) {
    topology = travelLanes(segments, drivingSide, nodes, includeTunnelSections, clusters);
    const control = (lane, end) => {
      const id = end === "tail" ? lane.source_end_node : lane.source_start_node, tag = nodes.get(id)?.tags?.highway;
      if (clusters.junctions.has(id) || tag === "traffic_signals" || tag === "stop" || crossingControls.has(id)) return "stop";
      return (topology.arms.get(id)?.length ?? 0) > 2 || tag === "give_way" ? "priority" : null;
    };
    const byKey = new Map(segments.map(segment => [segment.key, segment])), short = [];
    ruled = new Set();
    crossingEnds = cutCrossingEnds(topology.lanes, stopping, crossingRule(country, control, { walking: Boolean(walking), join: lane => passable(lane.source_start_node) }),
      { short, governed: ruled, covers: (lane, wayId) => byKey.get(lane.source_segment_id).covers?.has(wayId) ?? wayId === lane.source_way_id });
    // Only for a line: an exit short of road alone is left, one that shares the piece with such an approach is served too. The
    // end moved is the one away from the crossing's junction.
    const moved = [...Map.groupBy(short, row => `${row.segment}:${(row.direction === "forward") === (row.end === "tail")}`).values()]
      .filter(rows => {
        if (!rows.some(row => row.end === "tail")) return false;
        const [{ segment: key, direction, end }] = rows, segment = byKey.get(key);
        const node = (direction === "forward") === (end === "tail") ? segment.first : segment.last;
        return pass < 2 && slideCut(topology.arms, segment, node, Math.max(...rows.map(row => row.by)), passable);
      });
    if (moved.length) continue;
    // A give-way line that stands at the mouth (Britain) (site-crossings.mjs): no turn moves it back.
    if (!countryData(country).crossing.stopAtGiveWay) for (const lane of topology.lanes) if (control(lane, "tail") === "priority") ruled.add(lane.id);
    giveWay = topology.lanes.filter(lane => nodes.get(lane.source_end_node)?.tags?.highway === "give_way");
    break;
  }
  const withinNodes = new Set([...topology.incoming.keys(), ...topology.outgoing.keys(), ...clusters.junctionOf.keys()].filter(id => nodes.has(id) && inSiteExtent(projected.get(id), bound)));
  const restrictions = restrictionsFor(relations, withinNodes, roadIds, diagnose);
  // A first pass finds which lanes join which, then lane ends are moved to where a waiting car is clear (site-stop-clearance.mjs).
  // Merges and diverges between freeway arms only are left: nobody is held there.
  // Paths are not built yet: straight stand-ins, so that the pass also says which approaches get a stop line.
  const first = connections(topology, nodes, restrictions.byNode, () => {}, drivingSide, crossingControls, clusters,
    country, { junction: (a, b) => ({ path_m: [a.at(-1), b[0]], min_radius_m: null }) }, undefined, undefined, undefined, undefined, true);
  const pairs = first.movements
    .filter(row => !topology.arms.get(row.source_node_id).every(arm => FREEWAY_CLASSES.has(arm.road.tags.highway)))
    .map(row => ({ node: row.source_node_id, from: row.incoming_lane_id, to: row.outgoing_lane_id }));
  for (const lane of topology.lanes) { lane.successors.length = 0; delete lane.source_osm_turn; }
  // The lines no crossing places: a signal's or a stop sign's, and a mapped give-way's. Other junctions have none painted.
  const painted = new Set([...first.stop_lines.map(line => line.lane_id), ...giveWay.map(lane => lane.id)]);
  const lined = topology.lanes.filter(lane => painted.has(lane.id) && !ruled.has(lane.id));
  const junctions = new Map([...new Set([...pairs.map(pair => pair.node), ...lined.map(lane => lane.source_end_node)])].map(node => {
    const members = new Set(clusters.junctions.get(node)?.nodes ?? [node]);
    return [node, { at: [...members].filter(id => projected.has(id)).map(id => projected.get(id).slice(0, 2)), roads: junctionRoads(segments, members) }];
  }));
  // How far back each line that no crossing places may still go (STOP_LINE_MAX_M).
  const limits = new Map(), beyond = [];
  for (const lane of lined) {
    const d = toCrossRoad(lane.centerline_m, junctions.get(lane.source_end_node).roads);
    if (d === Infinity) continue;
    limits.set(lane.id, Math.max(0, STOP_LINE_MAX_M - d));
    if (d > STOP_LINE_MAX_M) beyond.push(lane.id);
  }
  if (beyond.length) diagnose("approximation", "stop_line_beyond_limit", { lane_ids: beyond });
  const laid = new Map(topology.lanes.map(lane => [lane.id, laneLength(lane.centerline_m)]));
  const geometry = moveLaneEnds(topology.lanes, pairs, heading, diagnose, { ruled, limits, junctions });
  // Vehicles start on a lane nothing leads into: what that move took off one, its road gives back past the selection's edge.
  const entered = new Set(pairs.map(pair => pair.to));
  reachEntries(segments, topology.lanes, topology.lanes.filter(lane => !entered.has(lane.id))
    .map(lane => ({ lane, by: laid.get(lane.id) - laneLength(lane.centerline_m) })).filter(row => row.by > 0.01), projected, bound);
  // A lane cut just past a corner of its offset keeps a few centimetres that may point backwards: paths take their heading
  // from the lane's last piece.
  for (const lane of topology.lanes) for (const [end, next] of [[0, 1], [-1, -2]]) {
    const line = lane.centerline_m;
    if (line.length > 2 && Math.hypot(line.at(end)[0] - line.at(next)[0], line.at(end)[1] - line.at(next)[1]) < 0.1) {
      lane.centerline_m = line.toSpliced(next, 1);
    }
  }
  const network = connections(topology, nodes, restrictions.byNode, diagnose, drivingSide, crossingControls, clusters,
    priorityCountry(area.origin), geometry, signedTurnYields, laneDropTurns, ringDropOuterYields, mendTurns);
  const singleLaneSections = connectSharedSiteRoads(sharedRoads, { ways, nodes, relations, projected, bound, topology, network, vertical, diagnose });
  const connectedShared = new Set(network.movements.map(move => move.source_osm_way_id).filter(id => id !== undefined));
  const pedestrianGraph = !walking && importSitePedestrianNetwork([...ways.values()].sort(byId), nodes,
    new Set([...roads, ...sharedRoads.filter(road => connectedShared.has(road.way.id))].flatMap(road => road.way.nodes)),
    project, bound, diagnose, new Set(selectedCrossings.map(row => row.wayId)));
  const pedestrianNetwork = walking ? undefined : retainSafeSiteRefuges(pedestrianGraph, topology.lanes, network.movements, diagnose);
  const routeRestrictions = [...restrictions.qualifiedNodes, ...restrictions.viaWay].flatMap(rule => {
    const junction = clusters.junctions.get(clusters.junctionOf.get(rule.node));
    const compiled = rule.node === undefined ? [compileViaRestriction(rule, ways, topology.lanes, withinNodes, clusters.junctionOf)] :
      junction ? compileJunctionTurnPolicy(rule, junction, clusters, restrictions.byNode, topology) :
      [compileNodeTurnPolicy(rule, topology)];
    if (!compiled.length || compiled.includes(null)) told("blocking", "turn_restriction_unresolved", { relation_id: rule.id, reason: "unresolved_lanes" });
    const found = compiled.filter(Boolean);
    if (found.length && rule.alwaysActive) told("approximation", "turn_condition_always_active", { relation_id: rule.id });
    return found;
  });
  if (!topology.lanes.length) told("blocking", "no_routable_roads_in_selection");
  told("approximation", "unverified_widths_lane_connections_and_road_elevation");
  // A freeway import carries a posted limit on every lane; an import without a freeway lane is left exactly as it was.
  if (topology.lanes.some(lane => FREEWAY_HIGHWAYS.has(lane.source_highway))) for (const lane of topology.lanes)
    lane.speed_limit_mps = FREEWAY_HIGHWAYS.has(lane.source_highway) ? lane.source_speed_mps
      : Math.min(ORDINARY_ROUTE_CAP_MPS, lane.source_speed_mps ?? ORDINARY_UNTAGGED_MPS);
  return { coverage, lanes: topology.lanes, network, singleLaneSections, routeRestrictions, pedestrianNetwork, crossingEnds,
    tunnelSections: topology.tunnelSections, roads, walking, selectedCrossings };
}

// What buildSiteWalkers() takes, for roads that were not made here; what this part has to say was told where they were made.
function walkingOn(area, diagnose, source, walk, roadIds) {
  const { node: nodes, way: ways } = snapshotObjects(source), project = createWgs84EnuProjector(area.origin);
  let quiet = true;
  const walking = prepareSiteWalkers({ walk, nodes, roads: roadIds.map(id => ({ way: ways.get(id) })), project, bound: siteExtent(area, project),
    diagnose: (...row) => { if (!quiet) diagnose(...row); } });
  quiet = false;
  return walking;
}

export function importSiteOsm(source, area, { crossSections, verticalProfiles, drivingSide = "right", walkCrossings = [],
  walkSignals = new Map(), includeTunnelSections = false, walkers, clock, crossingSource, inferLanes = false, signedTurnYields = true,
  laneDropTurns = true, ringDropOuterYields = true, mendShortTurns = false } = {}) {
  requireValid(drivingSide === "left" || drivingSide === "right", "Expected driving side left or right");
  const diagnostics = [], later = [];
  const into = rows => (level, code, detail = {}) => rows.push({ level, code, ...detail });
  const diagnose = into(diagnostics);
  const options = { crossSections, verticalProfiles, drivingSide, walkCrossings, walkSignals, includeTunnelSections, walkers, clock, crossingSource,
    inferLanes, signedTurnYields, laneDropTurns, ringDropOuterYields, mendShortTurns };
  const { coverage, lanes, network, singleLaneSections, routeRestrictions, pedestrianNetwork: footways, crossingEnds, tunnelSections, roads,
    walking, selectedCrossings, changeZones } = importRoadsInCore({ source, area, options, diagnostics, later, simulationSource,
    laneDropCountries: LANE_DROP_TURN_COUNTRIES, walkingOn: (...snapshot) => walkingOn(area, diagnose, ...snapshot) }, () => importRoads(source, area, options, diagnose, into(later)));
  const people = walking && buildSiteWalkers(walking, lanes, network, walkers.level, walkers);
  const pedestrianNetwork = people ? people.pedestrianNetwork : footways;
  const crosswalks = people ? people.crosswalks : bindSitePedestrianCrossings(selectedCrossings, pedestrianNetwork, lanes, network, diagnose);
  diagnostics.push(...later);
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: area.origin,
    projection: "WGS84-ECEF-ENU-local-layout-height" }, lanes, ...network,
    ...(singleLaneSections.length && { single_lane_sections: singleLaneSections }),
    ...(routeRestrictions.length && { route_restrictions: routeRestrictions }),
    ...(pedestrianNetwork && { pedestrian_network: pedestrianNetwork }),
    ...(crosswalks.length && { crosswalks }),
    attribution: "© OpenStreetMap contributors · ODbL 1.0 · https://www.openstreetmap.org/copyright",
    import_metadata: { format: "openstreetmap-json", version: "site-osm-v1", area, driving_side: drivingSide, source_coverage: coverage,
      field_controls_verified: false, controls_resolved: false } };
  validateMap(map);
  const zones = laneChangesInCore(changeZones, diagnostics, () => {
    const affected = new Set(routeRestrictions.flatMap(rule => rule.lane_groups.flat()));
    return deriveSiteLaneChanges(map, roads, diagnose).filter(zone => {
      if (!affected.has(zone.source_lane_id) && !affected.has(zone.target_lane_id)) return true;
      diagnose("approximation", "lane_change_with_route_restriction_omitted", { zone_id: zone.id });
      return false;
    });
  });
  if (zones.length) map.lane_change_zones = zones;
  return { map, diagnostics, ...(crossingEnds && { crossingEnds }), ...(includeTunnelSections && { tunnelSections }),
    // Only a download that asks for it (studio/server.mjs): the built-in places and older snapshots keep the packages they had.
    ...(people && { walkTerminals: people.terminals, walkScale: source.source?.walker_demand === "area" ? people.scale : 1 }) };
}
