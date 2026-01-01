import { parseMapXml } from "./map-xml.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { deriveLanelet2MarkingZones } from "./lanelet2-marking-zones.mjs";
import { isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";

const ROAD_USERS = [["car", "vehicle:car"], ["motorcycle", "vehicle:motorcycle"], ["bicycle", "bicycle"]];
const ROAD_SUBTYPES = new Set(["", "road", "highway", "play_street", "exit"]);
const NON_ROAD_SUBTYPES = new Set(["emergency_lane", "bus_lane", "bicycle_lane", "walkway", "shared_walkway", "crosswalk", "stairs"]);
const PARTICIPANTS = new Set(["vehicle", "vehicle:car", "vehicle:car:electric", "vehicle:car:combustion", "vehicle:bus",
  "vehicle:truck", "vehicle:motorcycle", "vehicle:taxi", "vehicle:emergency", "pedestrian", "bicycle", "train"]);
const MIN_SEGMENT_M = 1e-6;
const MIN_BOUND_WIDTH_M = 0.05;
const CENTERLINE_SEAM_M = 0.05;
const EFFECTIVE_TOLERANCE_M = 1e-6;

function sourceId(value, label) {
  requireValid(typeof value === "string" && /^-?[1-9]\d*$/.test(value), `Invalid Lanelet2 ${label} ID`);
  return value;
}

function decimal(value, label) {
  const number = Number(value);
  requireValid(typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) &&
    Number.isFinite(number), `Invalid Lanelet2 ${label}`);
  return number;
}

function geoPoint(lat, lon, elevation_m, label) {
  requireValid(Number.isFinite(lat) && Math.abs(lat) <= 90, `Invalid Lanelet2 ${label} latitude`);
  requireValid(Number.isFinite(lon) && Math.abs(lon) <= 180, `Invalid Lanelet2 ${label} longitude`);
  requireValid(elevation_m === undefined || Number.isFinite(elevation_m), `Invalid Lanelet2 ${label} elevation`);
  return { lat, lon, elevation_m };
}


function readTags(element, label) {
  const tags = new Map();
  for (const { name, attributes } of element.children) {
    if (name !== "tag") continue;
    const { k, v } = attributes;
    requireValid(isId(k) && typeof v === "string" && !tags.has(k), `Invalid or duplicate Lanelet2 tag on ${label}: ${k}`);
    tags.set(k, v);
  }
  return tags;
}

function indexPrimitives(root, name) {
  const results = new Map();
  for (const row of root.children) {
    if (row.name !== name) continue;
    const id = sourceId(row.attributes.id, name);
    requireValid(!results.has(id), `Duplicate ${name} ID ${id}`);
    requireValid(row.attributes.action !== "delete" && row.attributes.visible !== "false", `Lanelet2 ${name} ${id} is deleted`);
    results.set(id, { row, tags: readTags(row, `${name} ${id}`) });
  }
  // An import is independent of element ordering within the OSM document.
  return new Map([...results].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function describeLane(id, relation, ways, relations) {
  const bounds = new Map();
  const regulations = new Set();
  for (const { name, attributes } of relation.row.children) {
    if (name === "tag") continue;
    const { type, role } = attributes;
    requireValid(name === "member", `Unexpected Lanelet2 element in relation ${id}: ${name}`);
    const ref = sourceId(attributes.ref, `lanelet ${id} member`);
    if (role === "regulatory_element") {
      requireValid(type === "relation" && !regulations.has(ref), `Invalid or duplicate regulatory element ${ref} for lanelet ${id}`);
      requireValid(relations.get(ref)?.tags.get("type") === "regulatory_element", `Missing regulatory element ${ref} for lanelet ${id}`);
      regulations.add(ref);
    } else {
      requireValid(type === "way" && ["left", "right", "centerline"].includes(role) && !bounds.has(role),
        `Invalid or duplicate boundary role ${role} for lanelet ${id}`);
      requireValid(ways.has(ref), `Missing ${role} way ${ref} for lanelet ${id}`);
      bounds.set(role, ref);
    }
  }
  requireValid(bounds.has("left") && bounds.has("right") && bounds.get("left") !== bounds.get("right"),
    `Expected two distinct boundaries for lanelet ${id}`);
  return { id, tags: relation.tags, bounds, regulations: [...regulations] };
}

function readWayRefs(wayId, way, nodes) {
  requireValid(way.tags.get("area") !== "yes", `Lanelet2 boundary way ${wayId} must be a linestring`);
  const refs = [];
  for (const { name, attributes } of way.row.children) {
    if (name === "tag") continue;
    requireValid(name === "nd", `Invalid element in Lanelet2 way ${wayId}: ${name}`);
    const ref = sourceId(attributes.ref, `way ${wayId} node`);
    requireValid(nodes.has(ref), `Missing node ${ref} for Lanelet2 way ${wayId}`);
    refs.push(ref);
  }
  requireValid(refs.length >= 2 && refs[0] !== refs.at(-1), `Expected open Lanelet2 way ${wayId}`);
  return refs;
}

const diff = (a, b) => a.map((value, axis) => value - b[axis]);
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const mid = (a, b) => a.map((value, axis) => (value + b[axis]) * 0.5);
const horizontalLength = ([x, y]) => Math.hypot(x, y);

function normalizedStations(points, wayId) {
  let accumulated = 0;
  const stations = [0];
  for (let index = 1; index < points.length; index++) {
    const segment = horizontalLength(diff(points[index], points[index - 1]));
    requireValid(segment > MIN_SEGMENT_M, `Degenerate segment in Lanelet2 way ${wayId}`);
    accumulated += segment;
    stations.push(accumulated);
  }
  requireValid(Number.isFinite(accumulated), `Invalid length for Lanelet2 way ${wayId}`);
  return { stations: stations.map(station => station / accumulated), length: accumulated };
}

function orientWay(way, reversed) {
  if (!reversed) return way;
  return { ids: way.ids.toReversed(), points: way.points.toReversed(),
    stations: way.stations.toReversed().map(station => 1 - station), length: way.length, reversed };
}

function sampler({ points, stations }) {
  let segment = 0;
  return station => {
    while (segment + 1 < stations.length - 1 && stations[segment + 1] < station) segment++;
    if (station === 0) return points[0];
    if (station === 1) return points.at(-1);
    const fraction = (station - stations[segment]) / (stations[segment + 1] - stations[segment]);
    return points[segment].map((value, axis) => value + fraction * (points[segment + 1][axis] - value));
  };
}

function centerBetween(left, right) {
  const rawStations = [...left.stations, ...right.stations].sort((a, b) => a - b);
  // Curved rails can acquire nearly identical fractions when projected to ENU.
  const tolerance = 10 * MIN_SEGMENT_M / Math.min(left.length, right.length);
  const stations = [0];
  for (const station of rawStations) {
    if (station - stations.at(-1) > tolerance && 1 - station > tolerance) stations.push(station);
  }
  stations.push(1);
  const sampleLeft = sampler(left);
  const sampleRight = sampler(right);
  const result = [];
  let previousWidth;
  let previousLeft;
  let previousRight;
  for (const station of stations) {
    const l = sampleLeft(station);
    const r = sampleRight(station);
    const width = diff(l, r);
    const center = mid(l, r);
    if (horizontalLength(width) < MIN_BOUND_WIDTH_M) return null;
    if (result.length) {
      if (horizontalLength(diff(center, result.at(-1))) <= MIN_SEGMENT_M) return null;
      // Check each corner of this ruled strip, including the direction of both sides.
      if ([diff(l, previousLeft), diff(r, previousRight)].some(travel =>
        [previousWidth, width].some(side => cross(travel, side) <= horizontalLength(travel) * 1e-5))) return null;
    }
    result.push(center);
    previousWidth = width;
    previousLeft = l;
    previousRight = r;
  }
  return { centerline: result, fractions: stations };
}

function alignBounds(id, leftWay, rightWay) {
  const aligned = [];
  for (const left of [leftWay, orientWay(leftWay, true)]) {
    for (const right of [rightWay, orientWay(rightWay, true)]) {
      const strip = centerBetween(left, right);
      if (strip) aligned.push({ left, right, ...strip });
    }
  }
  requireValid(aligned.length === 1, `Ambiguous or crossed boundary alignment for Lanelet2 relation ${id}`);
  return aligned[0];
}

function coveredBy2d(point, polygon) {
  let inside = false;
  for (let index = 0; index < polygon.length; index++) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    const edge = diff(b, a);
    const relative = diff(point, a);
    const along = dot(relative, edge);
    const length = horizontalLength(edge);
    if (length > 0 && Math.abs(cross(edge, relative)) <= length * EFFECTIVE_TOLERANCE_M && along >= -EFFECTIVE_TOLERANCE_M &&
      along <= length ** 2 + EFFECTIVE_TOLERANCE_M) return true;
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < a[0] + (point[1] - a[1]) * edge[0] / edge[1]) inside = !inside;
  }
  return inside;
}

function touchesBoundaryBetween(start, end, polygon) {
  const travel = diff(end, start);
  const length = horizontalLength(travel);
  const margin = EFFECTIVE_TOLERANCE_M / length;
  return polygon.some((a, index) => {
    const edge = diff(polygon[(index + 1) % polygon.length], a);
    const relative = diff(a, start);
    const denominator = cross(travel, edge);
    if (Math.abs(denominator) > 1e-12) {
      const t = cross(relative, edge) / denominator;
      const u = cross(relative, travel) / denominator;
      return t > margin && t < 1 - margin && u >= 0 && u <= 1;
    }
    if (Math.abs(cross(travel, relative)) > length * EFFECTIVE_TOLERANCE_M) return false;
    const aStation = dot(travel, relative) / length ** 2;
    const bStation = aStation + dot(travel, edge) / length ** 2;
    return Math.min(aStation, bStation) < 1 - margin && Math.max(aStation, bStation) > margin;
  });
}

function sourceCenterline(id, strip, way) {
  const { left, right, centerline } = strip;
  const start = centerline[0];
  const end = centerline.at(-1);
  const near = (a, b) => Math.hypot(...diff(a, b)) <= CENTERLINE_SEAM_M;
  const options = [way.points, way.points.toReversed()].filter(path => near(path[0], start) && near(path.at(-1), end));
  const polygon = [...left.points, ...right.points.toReversed()];
  requireValid(options.length === 1 && options[0].slice(1, -1).every(point => coveredBy2d(point, polygon)),
    `Explicit centerline must follow Lanelet2 relation ${id} and match both seam midpoints`);
  const resolved = [start, ...options[0].slice(1, -1), end];
  requireValid(resolved.slice(1).every((point, index) => horizontalLength(diff(point, resolved[index])) > MIN_SEGMENT_M &&
    coveredBy2d(mid(point, resolved[index]), polygon) && !touchesBoundaryBetween(resolved[index], point, polygon)),
  `Invalid explicit centerline for Lanelet2 relation ${id}`);
  return resolved;
}

function readOverride(tags, prefix, id) {
  const entries = [...tags].filter(([key]) => key.startsWith(`${prefix}:`)).map(([key, value]) => [key.slice(prefix.length + 1), value]);
  for (const [participant, value] of entries) {
    requireValid(PARTICIPANTS.has(participant) && (value === "yes" || value === "no"),
      `Unsupported Lanelet2 ${prefix} override ${participant} on relation ${id}`);
    requireValid(!entries.some(([other]) => participant.startsWith(`${other}:`)), `Overlapping ${prefix} overrides on relation ${id}`);
  }
  return new Map(entries);
}

function collectPermissions(descriptor, relations, diagnose) {
  const { id, tags, regulations } = descriptor;
  const local = (severity, code, message) => diagnose(severity, code, message, { lane_id: id });
  const subtype = tags.get("subtype") ?? "";
  const participants = readOverride(tags, "participant", id);
  const direction = readOverride(tags, "one_way", id);
  const generalDirection = tags.get("one_way");
  requireValid(generalDirection === undefined || (direction.size === 0 && ["yes", "no"].includes(generalDirection)),
    `Invalid or overlapping one_way overrides on Lanelet2 relation ${id}`);

  if (!ROAD_SUBTYPES.has(subtype) && !NON_ROAD_SUBTYPES.has(subtype)) {
    local("blocking", "lanelet2_unknown_subtype", `Lanelet ${id} has unsupported subtype ${subtype}`);
  }
  if (subtype === "crosswalk" || subtype === "exit" || subtype === "play_street") {
    local("blocking", "lanelet2_unsupported_shared_space", `Lanelet ${id} needs additional shared-space or crossing rules for subtype ${subtype}`);
  }
  for (const ref of regulations) {
    const subtype = relations.get(ref).tags.get("subtype") ?? "unknown";
    local("blocking", "lanelet2_unsupported_regulatory_element", `Lanelet ${id} references unsupported regulation ${ref} (${subtype})`);
  }
  const extraControls = [...tags.keys()].filter(key => /^(?:access|vehicle|motor_vehicle|motorcar|motorcycle|bicycle|oneway|maxspeed|turn|turn_direction|height|width|temporary|dynamic|fallback)(?::|$)|^speed_limit(?::|$)/.test(key));
  if (extraControls.length || tags.get("location") === "private") {
    local("blocking", "lanelet2_unsupported_lane_controls", `Lanelet ${id} has unsupported access or control tags: ${[...extraControls,
      ...(tags.get("location") === "private" ? ["location=private"] : [])].join(", ")}`);
  }
  if ([...participants.keys()].some(participant => participant.startsWith("vehicle:car:"))) {
    local("warning", "lanelet2_unsupported_car_subclasses", `Lanelet ${id} distinguishes car subtypes beyond the shared car profile`);
  }
  const allowed = [];
  for (const [type, participant] of ROAD_USERS) {
    const motorVehicle = type !== "bicycle";
    const access = participants.size === 0 ? (motorVehicle ? ROAD_SUBTYPES.has(subtype) : subtype === "bicycle_lane") :
      (participants.get(participant) ?? (motorVehicle ? participants.get("vehicle") : undefined)) === "yes";
    if (!access) continue;
    const appliesDirection = generalDirection ?? direction.get(participant) ?? (motorVehicle ? direction.get("vehicle") : undefined);
    const carSubclassDirection = type === "car" && [...direction].some(([role, setting]) => role.startsWith("vehicle:car:") && setting === "no");
    if (appliesDirection === "no" || carSubclassDirection) {
      local("blocking", "lanelet2_unsupported_bidirectional", `Lanelet ${id} has unsupported bidirectional access for ${type}`);
    } else allowed.push(type);
  }
  return allowed;
}

function structureFor(tags, id) {
  const bridge = tags.has("bridge") && tags.get("bridge") !== "no";
  const tunnel = tags.has("tunnel") && tags.get("tunnel") !== "no";
  requireValid(!(bridge && tunnel), `Ambiguous bridge and tunnel on Lanelet2 relation ${id}`);
  return bridge ? "bridge" : tunnel ? "tunnel" : tags.get("location") === "nonurban" ? "rural" : "town";
}

function topologyKey(lanelet, end = false) {
  const endpoint = way => end ? way.ids.at(-1) : way.ids[0];
  return `${endpoint(lanelet.left)}:${endpoint(lanelet.right)}`;
}

/** Import a bounded OSM-XML Lanelet2 road graph in local WGS84 east/north/up metres. */
export function importLanelet2(source, { origin: requestedOrigin, derive_lane_changes: deriveLaneChanges = false } = {}) {
  requireValid(typeof deriveLaneChanges === "boolean", "Expected a boolean Lanelet2 derive_lane_changes option");
  const root = parseMapXml(source);
  requireValid(root.name === "osm", "Expected Lanelet2 OSM XML root");
  const nodes = indexPrimitives(root, "node");
  const ways = indexPrimitives(root, "way");
  const relations = indexPrimitives(root, "relation");
  const descriptors = [...relations].filter(([, relation]) => relation.tags.get("type") === "lanelet")
    .map(([id, relation]) => describeLane(id, relation, ways, relations));
  requireValid(descriptors.length > 0, "No Lanelet2 lanelet relations in OSM map");

  const wayIds = new Set(descriptors.flatMap(descriptor => [...descriptor.bounds.values()]));
  const wayRefs = new Map([...wayIds].map(id => [id, readWayRefs(id, ways.get(id), nodes)]));
  const usedIds = [...new Set([...wayRefs.values()].flat())].sort();
  const positions = new Map(usedIds.map(id => {
    const { row, tags } = nodes.get(id);
    const label = `node ${id}`;
    return [id, geoPoint(decimal(row.attributes.lat, `${label} latitude`), decimal(row.attributes.lon, `${label} longitude`),
      tags.has("ele") ? decimal(tags.get("ele"), `${label} elevation`) : undefined, label)];
  }));
  if (requestedOrigin !== undefined) requireValid(isRecord(requestedOrigin), "Invalid Lanelet2 origin");
  const { lat, lon, elevation_m = 0 } = requestedOrigin ?? positions.get(usedIds[0]);
  const origin = geoPoint(lat, lon, elevation_m, "origin");
  const projector = createWgs84EnuProjector(origin);
  const projected = new Map([...positions].map(([id, node]) => {
    const point = projector(node);
    requireValid(isVector(point), `Invalid ENU projection for Lanelet2 node ${id}`);
    return [id, point];
  }));
  const boundaries = new Map([...wayRefs].map(([id, ids]) => {
    const points = ids.map(ref => projected.get(ref));
    return [id, { ids, points, ...normalizedStations(points, id) }];
  }));

  const diagnostics = [];
  const diagnose = (severity, code, message, details = {}) => diagnostics.push({ severity, code, message, ...details });
  const missingElevation = [...positions.values()].filter(node => node.elevation_m === undefined).length;
  if (missingElevation) diagnose("warning", "lanelet2_elevation_defaulted", `Used origin height for ${missingElevation} nodes with no elevation`);
  for (const [id, { tags }] of relations) {
    if (tags.get("type") === "restriction") diagnose("blocking", "lanelet2_unsupported_turn_restriction", `Unsupported OSM turn restriction ${id}`);
  }
  for (const [id, { tags }] of ways) {
    if (tags.get("type") === "stop_line") diagnose("blocking", "lanelet2_unsupported_stop_line", `Unresolved Lanelet2 stop line ${id}`);
  }

  const lanelets = descriptors.map(descriptor => {
    const { id, tags, bounds, regulations } = descriptor;
    const startDiagnostics = diagnostics.length;
    const allowed = collectPermissions(descriptor, relations, diagnose);
    const roadClass = structureFor(tags, id);
    const knownLayer = tags.has("layer") && tags.get("layer") !== "0";
    const laneHasMissing = [...bounds.values()].some(way => wayRefs.get(way).some(ref => positions.get(ref).elevation_m === undefined));
    if (laneHasMissing && (roadClass === "bridge" || roadClass === "tunnel" || knownLayer || missingElevation !== positions.size)) {
      diagnose("blocking", "lanelet2_unknown_structure_elevation", `Missing required height in lanelet ${id}`, { lane_id: id });
    }
    const strip = alignBounds(id, boundaries.get(bounds.get("left")), boundaries.get(bounds.get("right")));
    const blocked = diagnostics.slice(startDiagnostics).some(diagnostic => diagnostic.severity === "blocking");
    const lane = {
      id, road_class: roadClass, successors: [], allowed_types: blocked ? [] : allowed,
      centerline_m: bounds.has("centerline") ? sourceCenterline(id, strip, boundaries.get(bounds.get("centerline"))) : strip.centerline,
      left_boundary_m: strip.left.points, right_boundary_m: strip.right.points,
      source: { relation_id: id, boundary_way_ids: { left: bounds.get("left"), right: bounds.get("right") },
        boundary_node_ids: { left: strip.left.ids, right: strip.right.ids },
        boundary_reversed: { left: Boolean(strip.left.reversed), right: Boolean(strip.right.reversed) },
        boundary_tags: { left: Object.fromEntries(ways.get(bounds.get("left")).tags), right: Object.fromEntries(ways.get(bounds.get("right")).tags) },
        ...(bounds.has("centerline") ? { centerline_way_id: bounds.get("centerline") } : {}),
        regulatory_element_ids: regulations, tags: Object.fromEntries(tags) },
    };
    return { ...strip, lane };
  });
  const starts = new Map();
  for (const lanelet of lanelets) {
    const key = topologyKey(lanelet);
    if (!starts.has(key)) starts.set(key, []);
    starts.get(key).push(lanelet.lane.id);
  }
  for (const lanelet of lanelets) {
    lanelet.lane.successors = (starts.get(topologyKey(lanelet, true)) ?? []).filter(id => id !== lanelet.lane.id);
  }
  const map = {
    topology_version: "connected-3d-v1", lanes: lanelets.map(lanelet => lanelet.lane),
    movements: [], stop_lines: [], signal_groups: [],
    coordinate_frame: { axes: "ENU", origin, projection: "WGS84-ECEF-ENU" },
    import_metadata: { format: "lanelet2", version: "osm-xml-v1", traffic_rule_profile: "lanelet2-generic-subset",
      controls_resolved: !diagnostics.some(item => item.severity === "blocking") },
  };
  validateMap(map);
  if (deriveLaneChanges) {
    map.lane_change_zones = deriveLanelet2MarkingZones(map, lanelets, diagnose);
    map.import_metadata.lane_change_policy = "road_markings";
  }
  return { map, diagnostics };
}
