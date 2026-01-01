import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { validateMap, requireValid, isRecord } from "./road-map.mjs";
import { clipSiteRoad, inSiteExtent, offsetSiteRoad, roadLength, siteExtent, trimRoad } from "./site-geometry.mjs";
import { deriveSiteLaneChanges } from "./site-lane-changes.mjs";
import { markedTurnTargets, osmTurnLanes } from "./site-turn-lanes.mjs";
import { importSitePedestrianNetwork } from "./site-pedestrian-network.mjs";
import { bindSitePedestrianCrossings, retainSafeSiteRefuges, selectedSitePedestrianCrossings } from "./site-pedestrian-crossings.mjs";
import { compileSiteSignControls, isOsmPrioritySign } from "./site-sign-controls.mjs";
import { compileSiteRoundaboutControls } from "./site-roundabout-controls.mjs";
import { parseConditionalTurn } from "./site-turn-calendar.mjs";
import { compileViaRestriction } from "./site-via-restrictions.mjs";
import { compileSiteVerticalProfiles } from "./site-vertical-profiles.mjs";
import { connectSharedSiteRoads } from "./site-single-lane.mjs";

const DRIVE_ROADS = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street", "service", "busway"]);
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
const LAYER_HEIGHT_M = 6;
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

function roadDefinition(way, diagnose, crossSection, profiled) {
  const tags = way.tags ?? {};
  if (!DRIVE_ROADS.has(tags.highway) || tags.area === "yes" || tags.construction !== undefined) return null;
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
  if (Object.keys(tags).some(key => /^(?:access|vehicle|motor_vehicle|motorcar|motorcycle|bus|psv|oneway):.*conditional$/.test(key))) {
    diagnose("blocking", "conditional_access_unresolved", { way_id: way.id });
  }
  if (!(forward && allowed.forward.length) && !(backward && allowed.backward.length)) return null;
  if (!crossSection && (total === null || (bidirectional && total > 2 && (!tags["lanes:forward"] || !tags["lanes:backward"])))) {
    diagnose("approximation", "inferred_lane_counts", { way_id: way.id, forward, backward });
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
  return { way, tags, roadClass, layer: Math.max(-5, Math.min(5, layer)), allowed, forward, backward, bidirectional, crossSection,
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

function elevationVertices(vertices, rideZ, heights, profiled) {
  const result = [];
  for (const [index, vertex] of vertices.entries()) {
    const point = [vertex.point[0], vertex.point[1], heights.get(vertex.id) ?? rideZ];
    const previous = result.at(-1)?.point;
    if (previous) {
      const length = Math.hypot(point[0] - previous[0], point[1] - previous[1]);
      if (length < 0.0001) continue;
      if (!profiled && length > 25 && (point[2] !== rideZ || previous[2] !== rideZ)) {
        const ramp = Math.min(30 / length, 0.45);
        for (const fraction of [ramp, 1 - ramp]) {
          result.push({ id: null, point: [previous[0] + (point[0] - previous[0]) * fraction,
            previous[1] + (point[1] - previous[1]) * fraction, rideZ] });
        }
      }
    }
    result.push({ point, id: vertex.id });
  }
  return result;
}

function defineSegments(roads, nodes, projected, bound, pedestrianCrossingNodes, vertical) {
  const shares = new Map();
  for (const road of roads) for (const id of new Set(road.way.nodes)) registryAdd(shares, id, road.layer);
  const heights = new Map([...shares].map(([id, layers]) =>
    [id, vertical.shared.get(id) ?? layers.reduce((sum, value) => sum + value * LAYER_HEIGHT_M, 0) / layers.length]));
  const segments = [];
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
      const geometry = elevationVertices(raw, road.layer * LAYER_HEIGHT_M, profile?.heights ?? heights, profile !== undefined);
      for (const [pieceIndex, piece] of clipSiteRoad(geometry, bound).entries()) {
        const key = `osm:${road.way.id}:${first}:${pieceIndex}`;
        const points = piece.map(vertex => vertex.point);
        if (roadLength(points) < 0.02) continue;
        segments.push({ key, road, points, profile, first: piece[0].id ?? `${key}:a`, last: piece.at(-1).id ?? `${key}:b` });
      }
      first = end;
    }
  }
  return segments;
}

function roadHalfWidth(road) {
  if (road.crossSection) return Math.max(...Object.values(road.crossSection.directions).flat()
    .map(lane => Math.abs(lane.offset_m) + lane.width_m / 2));
  return Math.max(road.forward, road.backward) * LANE_WIDTH_M * (road.bidirectional ? 1 : 0.5);
}

function travelLanes(segments, drivingSide, nodes, includeTunnelSections) {
  const leftHand = drivingSide === "left";
  const arms = new Map();
  for (const section of segments) {
    registryAdd(arms, section.first, section);
    registryAdd(arms, section.last, section);
  }
  const lanes = [];
  const tunnelSections = [];
  const incoming = new Map(), outgoing = new Map();
  for (const segment of segments) {
    const { road, points, key } = segment;
    const length = roadLength(points);
    const trim = id => {
      const junctionArms = arms.get(id);
      if (junctionArms.length < 2) return 0;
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
      const start = forward ? segment.first : segment.last;
      const finish = forward ? segment.last : segment.first;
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
          allowed_types: laneDesign?.allowed_types ?? road.allowed[direction], successors: [],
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

function heading(points, end) {
  const [a, b] = end ? points.slice(-2) : points.slice(0, 2);
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
}

function turnAngle(input, output) {
  const start = heading(input.centerline_m, true);
  const difference = heading(output.centerline_m, false) - start;
  return Math.atan2(Math.sin(difference), Math.cos(difference));
}

function segmentHeading(segment, direction, atTravelEnd) {
  const backward = direction === "backward";
  return heading(segment.points, atTravelEnd !== backward) + (backward ? Math.PI : 0);
}

function chooseExitLane(input, candidates, drivingSide, marked) {
  if (marked?.side === "left") return candidates[Math.min(marked.rank, candidates.length - 1)].lane;
  if (marked?.side === "right") return candidates.at(-1 - Math.min(marked.rank, candidates.length - 1)).lane;
  const turn = marked ? 0 : turnAngle(input, candidates[0].lane);
  if (Math.abs(turn) > 2.5) return null;
  if (turn > 0.6) return input.source_lane_index === 0 ? candidates[0].lane : null;
  if (turn < -0.6) return input.source_lane_index === input.source_lane_count - 1 ? candidates.at(-1).lane : null;
  const insideIndex = drivingSide === "left" ? input.source_lane_count - 1 - input.source_lane_index : input.source_lane_index;
  const matched = Math.min(insideIndex, candidates.length - 1);
  return candidates[drivingSide === "left" ? candidates.length - 1 - matched : matched].lane;
}

function chooseExitLanes(input, candidates, drivingSide, marked) {
  if (!candidates.length) return [];
  if (!input.design_source_ids && !candidates.some(({ lane }) => lane.design_source_ids)) {
    const lane = chooseExitLane(input, candidates, drivingSide, marked);
    return lane ? [lane] : [];
  }
  const outputs = new Set();
  for (const type of input.allowed_types) {
    const eligible = candidates.filter(({ lane }) => lane.allowed_types.includes(type));
    if (!eligible.length) continue;
    const lane = chooseExitLane(input, eligible, drivingSide, marked);
    if (lane) outputs.add(lane);
  }
  return [...outputs];
}

function connections(topology, nodes, restrictions, diagnose, drivingSide, crossingControls) {
  const { incoming, outgoing, arms } = topology;
  const movements = [], stop_lines = [], signal_groups = [], yield_rules = [];
  const controlled = new Map();
  const stopLineIds = new Set();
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
    const usesSignal = tag === "traffic_signals";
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
      const rules = (restrictions.get(nodeId) ?? []).filter(rule => rule.from === input.source_way_id);
      for (const exit of exits) {
        if (exit.segment === segment) continue;
        registryAdd(targets, exit.segment.key, exit);
      }
      const { road } = segment;
      const endOfWay = input.source_direction === "forward" ? road.way.nodes.at(-1) : road.way.nodes[0];
      const approach = `${segment.key}:${input.source_direction}`;
      if (junction && endOfWay === nodeId && !turnsByApproach.has(approach)) {
        turnsByApproach.set(approach, osmTurnLanes(road, input, diagnose));
      }
      const tags = turnsByApproach.get(approach);
      const indications = tags?.lists[input.source_lane_index];
      if (tags) input.source_osm_turn = { way_id: input.source_way_id, key: tags.key, indications };
      const candidatesByExit = [...targets.values()];
      const approachHeading = indications?.length && segmentHeading(segment, input.source_direction, true);
      const marked = indications?.length ? markedTurnTargets(tags.lists, input.source_lane_index,
        candidatesByExit, ({ segment: target, lane }) => {
          const angle = segmentHeading(target, lane.source_direction, false) - approachHeading;
          return Math.atan2(Math.sin(angle), Math.cos(angle));
        }, diagnose, { way_id: input.source_way_id, node_id: nodeId, lane_id: input.id }) : null;
      const allowed = lane => !rules.some(rule => rule.only ? rule.to !== lane.source_way_id : rule.to === lane.source_way_id);
      const outputs = candidatesByExit.flatMap(candidates => {
        if (marked && !marked.has(candidates)) return [];
        return chooseExitLanes(input, candidates.filter(({ lane }) => allowed(lane)), drivingSide, marked?.get(candidates));
      });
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
        const movement = { id: `join:${input.id}>${output.id}`, incoming_lane_id: input.id, outgoing_lane_id: output.id,
          path_m: [a, b], source_node_id: nodeId };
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
      if (group.length < 2 || !group.some(movement => byLane.get(movement.incoming_lane_id).design_source_ids)) continue;
      diagnose("approximation", "cross_section_transition_unverified", { node_id: nodeId, exit_lane_id: exit });
      if (junction) continue;
      const insideOrder = drivingSide === "left" ? -1 : 1;
      const ordered = group.toSorted((a, b) => insideOrder *
        (byLane.get(a.incoming_lane_id).source_lane_index - byLane.get(b.incoming_lane_id).source_lane_index));
      for (const [index, movement] of ordered.entries()) {
        if (!index) continue;
        yield_rules.push({ id: `yield:${movement.id}`, movement_id: movement.id,
          priority_movement_ids: ordered.slice(0, index).map(other => other.id), min_gap_s: 2, priority_lookahead_m: 20 });
      }
    }
    if (junction && local.length) controlled.set(nodeId, { nodeId, usesSignal, intersection, approaches, local, byLane, movementArms });
  }
  const signs = compileSiteSignControls(controlled, topology.lanes, nodes, stopLineFor, diagnose);
  const ring = compileSiteRoundaboutControls(controlled, topology.lanes, signs, diagnose);
  const nodeByMovement = new Map(movements.map(row => [row.id, row.source_node_id]));
  yield_rules.push(...ring.yield_rules, ...signs.yield_rules.filter(row => !ring.controlledNodes.has(nodeByMovement.get(row.movement_id))));
  for (const { nodeId, intersection, usesSignal, local, byLane, movementArms } of controlled.values()) {
    if (ring.controlledNodes.has(nodeId)) continue;
    if (signs.controlledNodes.has(nodeId)) {
      // On a signed intersection all movements have a native STOP or yield/priority permit.
      if (intersection) for (const movement of local) {
        movement.conflict_movement_ids = local.filter(other => other !== movement).map(other => other.id);
      }
      continue;
    }
    if (usesSignal) diagnose("approximation", "traffic_signals_without_timing", { node_id: nodeId });
    else diagnose("approximation", "junction_priority_unverified", { node_id: nodeId });
    for (const [segmentId, group] of movementArms) {
      const stopIds = [...new Set(group.map(movement => movement.incoming_lane_id))].map(laneId => stopLineFor(byLane.get(laneId)));
      signal_groups.push({ id: `phase:${nodeId}:${segmentId}`, source_node_id: nodeId,
        movement_ids: group.map(movement => movement.id), stop_line_ids: stopIds });
    }
    for (const movement of local) {
      movement.conflict_movement_ids = local.filter(other => other !== movement).map(other => other.id);
    }
  }
  return { movements, stop_lines, signal_groups, ...(yield_rules.length && { yield_rules }),
    ...(signs.stop_controls.length && { stop_controls: signs.stop_controls }),
    ...(signs.all_way_stops.length && { all_way_stops: signs.all_way_stops }) };
}

export function importSiteOsm(source, area, { crossSections, verticalProfiles, drivingSide = "right", walkCrossings = [],
  walkSignals = new Map(), includeTunnelSections = false } = {}) {
  requireValid(drivingSide === "left" || drivingSide === "right", "Expected driving side left or right");
  const { node: nodes, way: ways, relation: relations } = snapshotObjects(source);
  const diagnostics = [];
  const diagnose = (level, code, detail = {}) => diagnostics.push({ level, code, ...detail });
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
  for (const way of [...ways.values()].sort(byId)) {
    if (!DRIVE_ROADS.has(way.tags?.highway)) continue;
    requireValid(Array.isArray(way.nodes) && way.nodes.length >= 2 && way.nodes.every(id => nodes.has(id)),
      `Missing geometry in OSM way ${way.id}`);
    for (const id of way.nodes) if (!projected.has(id)) projected.set(id, project(nodes.get(id)));
    if (!clipSiteRoad(way.nodes.map(id => ({ point: projected.get(id), id })), bound).length) continue;
    const road = roadDefinition(way, diagnose, crossSections?.get(way.id), verticalProfiles?.has(way.id));
    if (road) (road.sharedSingleLane ? sharedRoads : roads).push(road);
  }
  const vertical = compileSiteVerticalProfiles(verticalProfiles, ways, projected);
  if (vertical.profiles.size) for (const { way } of roads) {
    if (!vertical.profiles.has(way.id) && way.nodes.some(id => vertical.shared.has(id) && inSiteExtent(projected.get(id), bound))) {
      diagnose("approximation", "unprofiled_road_tied_to_vertical_profile", { way_id: way.id });
    }
  }
  const selectedCrossings = selectedSitePedestrianCrossings(walkCrossings, walkSignals, ways, nodes, roads, project, bound);
  const segments = defineSegments(roads, nodes, projected, bound,
    new Set(selectedCrossings.flatMap(row => row.parts.map(part => part.node))), vertical);
  const topology = travelLanes(segments, drivingSide, nodes, includeTunnelSections);
  const withinNodes = new Set([...topology.incoming.keys(), ...topology.outgoing.keys()].filter(id => nodes.has(id) && inSiteExtent(projected.get(id), bound)));
  const restrictions = restrictionsFor(relations, withinNodes, new Set(roads.map(road => road.way.id)), diagnose);
  const signaled = selectedCrossings.filter(row => row.controllers.length);
  requireValid(signaled.every(row => row.controllers.some(id => nodes.get(id)?.tags?.highway === "traffic_signals")),
    "Expected a directly connected signalized junction OSM node for each signalized zebra");
  const crossingControls = new Map(signaled.flatMap(row => row.parts.map(part => [part.node, row])));
  const network = connections(topology, nodes, restrictions.byNode, diagnose, drivingSide, crossingControls);
  const singleLaneSections = connectSharedSiteRoads(sharedRoads, { ways, nodes, relations, projected, bound, topology, network, vertical, diagnose });
  const connectedShared = new Set(network.movements.map(move => move.source_osm_way_id).filter(id => id !== undefined));
  const pedestrianGraph = importSitePedestrianNetwork([...ways.values()].sort(byId), nodes,
    new Set([...roads, ...sharedRoads.filter(road => connectedShared.has(road.way.id))].flatMap(road => road.way.nodes)),
    project, bound, diagnose, new Set(selectedCrossings.map(row => row.wayId)));
  const pedestrianNetwork = retainSafeSiteRefuges(pedestrianGraph, topology.lanes, network.movements, diagnose);
  const crosswalks = bindSitePedestrianCrossings(selectedCrossings, pedestrianNetwork, topology.lanes, network, diagnose);
  const routeRestrictions = [...restrictions.qualifiedNodes, ...restrictions.viaWay].flatMap(rule => {
    const compiled = rule.node === undefined ? compileViaRestriction(rule, ways, topology.lanes, withinNodes) :
      compileNodeTurnPolicy(rule, topology);
    if (compiled === null) diagnose("blocking", "turn_restriction_unresolved", { relation_id: rule.id, reason: "unresolved_lanes" });
    if (compiled && rule.alwaysActive) diagnose("approximation", "turn_condition_always_active", { relation_id: rule.id });
    return compiled ? [compiled] : [];
  });
  if (!topology.lanes.length) diagnose("blocking", "no_routable_roads_in_selection");
  diagnose("approximation", "unverified_widths_lane_connections_and_road_elevation");
  // A freeway import carries a posted limit on every lane; an import without a freeway lane is left exactly as it was.
  if (topology.lanes.some(lane => FREEWAY_HIGHWAYS.has(lane.source_highway))) for (const lane of topology.lanes)
    lane.speed_limit_mps = FREEWAY_HIGHWAYS.has(lane.source_highway) ? lane.source_speed_mps
      : Math.min(ORDINARY_ROUTE_CAP_MPS, lane.source_speed_mps ?? ORDINARY_UNTAGGED_MPS);
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: area.origin,
    projection: "WGS84-ECEF-ENU-local-layout-height" }, lanes: topology.lanes, ...network,
    ...(singleLaneSections.length && { single_lane_sections: singleLaneSections }),
    ...(routeRestrictions.length && { route_restrictions: routeRestrictions }),
    ...(pedestrianNetwork && { pedestrian_network: pedestrianNetwork }),
    ...(crosswalks.length && { crosswalks }),
    attribution: "© OpenStreetMap contributors · ODbL 1.0 · https://www.openstreetmap.org/copyright",
    import_metadata: { format: "openstreetmap-json", version: "site-osm-v1", area, driving_side: drivingSide, source_coverage: coverage,
      field_controls_verified: false, controls_resolved: false } };
  validateMap(map);
  const affected = new Set(routeRestrictions.flatMap(rule => rule.lane_groups.flat()));
  const zones = deriveSiteLaneChanges(map, roads, diagnose).filter(zone => {
    if (!affected.has(zone.source_lane_id) && !affected.has(zone.target_lane_id)) return true;
    diagnose("approximation", "lane_change_with_route_restriction_omitted", { zone_id: zone.id });
    return false;
  });
  if (zones.length) map.lane_change_zones = zones;
  return { map, diagnostics, ...(includeTunnelSections && { tunnelSections: topology.tunnelSections }) };
}
