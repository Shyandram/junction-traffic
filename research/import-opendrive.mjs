import { parseMapXml } from "./map-xml.mjs";
import { deriveOpenDriveMarkingZones } from "./opendrive-marking-zones.mjs";
import { isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";

const STATION_EPS = 1e-6;
const SEAM_M = 0.05;
const MAX_ARC_STEP_RAD = 0.1;
const VEHICLE_LANE_TYPES = new Set(["driving", "entry", "exit", "onRamp", "offRamp", "connectingRamp"]);
const ROAD_CLASSES = new Set(["town", "rural", "motorway"]);
const ENDPOINTS = [["start", "predecessor"], ["end", "successor"]];
const LINK_NAME = Object.fromEntries(ENDPOINTS);

const children = (node, name) => node?.children.filter(child => child.name === name) ?? [];

function one(node, name, required = false) {
  const rows = children(node, name);
  requireValid(rows.length <= 1 && (!required || rows.length === 1),
    `Expected ${required ? "one" : "at most one"} OpenDRIVE <${name}> in <${node?.name ?? "missing parent"}>`);
  return rows[0];
}

function value(node, key) {
  const raw = node.attributes[key];
  requireValid(isId(raw), `Missing OpenDRIVE ${node.name}.${key}`);
  return raw.trim();
}

function decimal(node, key) {
  const raw = value(node, key);
  const number = Number(raw);
  requireValid(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) && Number.isFinite(number),
    `Invalid OpenDRIVE number ${node.name}.${key}: ${raw}`);
  return number;
}

function integer(node, key) {
  const raw = value(node, key);
  const number = Number(raw);
  requireValid(/^[+-]?\d+$/.test(raw) && Number.isSafeInteger(number), `Invalid OpenDRIVE integer ${node.name}.${key}: ${raw}`);
  return number;
}

function ordered(rows, end, label, firstAtZero = false) {
  requireValid(!firstAtZero || rows[0]?.start === 0, `OpenDRIVE ${label} must start at station 0`);
  let previous = -1;
  for (const row of rows) {
    requireValid(row.start >= 0 && row.start > previous && row.start < end,
      `OpenDRIVE ${label} stations must increase and stay inside their section`);
    previous = row.start;
  }
  return rows;
}

function firstAfter(rows, station) {
  let first = 0;
  let last = rows.length;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    if (rows[middle].start <= station) first = middle + 1;
    else last = middle;
  }
  return first;
}

const activeAt = (rows, station) => rows[firstAfter(rows, station) - 1];

function polynomial(row, station) {
  if (!row) return 0;
  const ds = station - row.start;
  return ((row.d * ds + row.c) * ds + row.b) * ds + row.a;
}

function interiorExtrema(row) {
  const scale = Math.max(Math.abs(row.b), Math.abs(row.c), Math.abs(row.d));
  if (scale === 0) return [];
  const a = 3 * (row.d / scale);
  const b = 2 * (row.c / scale);
  const c = row.b / scale;
  if (a === 0) return b === 0 ? [] : [-c / b];
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return [];
  const root = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant));
  return root === 0 ? [0] : [root / a, c / root];
}

function polynomials(node, name, coordinate, end, required = false) {
  const rows = ordered(children(node, name).map(row => ({
    start: decimal(row, coordinate), a: decimal(row, "a"), b: decimal(row, "b"), c: decimal(row, "c"), d: decimal(row, "d"),
  })), end, name, required);
  for (const [index, row] of rows.entries()) {
    const next = rows[index + 1];
    const until = next?.start ?? end;
    const values = [row.a, polynomial(row, until)];
    for (const ds of interiorExtrema(row)) {
      if (ds > 0 && ds < until - row.start) values.push(polynomial(row, row.start + ds));
    }
    requireValid(values.every(Number.isFinite), `Nonfinite OpenDRIVE ${name} polynomial`);
    requireValid(name !== "width" || Math.min(...values) >= -STATION_EPS, "Negative OpenDRIVE lane width");
    requireValid(index > 0 || row.start === 0 || Math.abs(row.a) <= SEAM_M, `Discontinuous OpenDRIVE initial ${name}`);
    requireValid(!next || Math.abs(values[1] - next.a) <= SEAM_M, `Discontinuous OpenDRIVE ${name}`);
  }
  return rows;
}

function referencePose(geometry, station) {
  const ds = station - geometry.start;
  const angle = geometry.curvature * ds;
  const half = angle / 2;
  const chord = half === 0 ? ds : ds * (Math.sin(half) / half);
  return {
    x: geometry.x + chord * Math.cos(geometry.heading + half),
    y: geometry.y + chord * Math.sin(geometry.heading + half),
    heading: geometry.heading + angle,
    curvature: geometry.curvature,
  };
}

function parsePlan(road, length) {
  const plan = one(road, "planView", true);
  const geometries = ordered(children(plan, "geometry").map(node => {
    const shape = node.children[0];
    requireValid(node.children.length === 1 && (shape?.name === "line" || shape?.name === "arc"),
      `Unsupported OpenDRIVE geometry: ${shape?.name ?? "missing"}`);
    const curvature = shape.name === "arc" ? decimal(shape, "curvature") : 0;
    const segmentLength = decimal(node, "length");
    requireValid(segmentLength > 0 && Number.isFinite(curvature * segmentLength), "Invalid OpenDRIVE geometry length or curvature");
    return { start: decimal(node, "s"), length: segmentLength, x: decimal(node, "x"), y: decimal(node, "y"),
      heading: decimal(node, "hdg"), curvature };
  }), length, "geometry", true);
  for (const [index, geometry] of geometries.entries()) {
    const next = geometries[index + 1];
    const end = geometry.start + geometry.length;
    requireValid(Math.abs(end - (next?.start ?? length)) <= STATION_EPS, "Discontinuous OpenDRIVE geometry stations");
    const pose = referencePose(geometry, end);
    requireValid([pose.x, pose.y, pose.heading].every(Number.isFinite), "Nonfinite OpenDRIVE road endpoint");
    if (!next) continue;
    requireValid(Math.hypot(pose.x - next.x, pose.y - next.y) <= SEAM_M, "Disconnected OpenDRIVE geometry seam");
    const diff = pose.heading - next.heading;
    requireValid(Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))) <= 1e-3, "Discontinuous OpenDRIVE geometry heading");
  }
  return geometries;
}

function sourceMarks(lane, length) {
  return ordered(children(lane, "roadMark").map(mark => ({
    start: decimal(mark, "sOffset"), type: value(mark, "type"), color: mark.attributes.color ?? null,
    lane_change: mark.attributes.laneChange ?? null,
    ...(mark.children.some(child => child.name === "explicit" || child.name === "sway" ||
      (child.name === "type" && children(child, "line").some(line => ![undefined, "none"].includes(line.attributes.rule)))) &&
      { unresolved_details: true }),
  })), length, "roadMark").map(({ start, ...mark }) => ({ s_offset_m: start, ...mark }));
}

function sourceLane(node, sectionLength, road, index, side) {
  const id = integer(node, "id");
  const type = value(node, "type");
  requireValid(Math.sign(id) === side, `Invalid OpenDRIVE lane ID ${id} in side ${side} for road ${road.id}`);
  const direction = node.attributes.direction ?? "standard";
  requireValid(direction === "standard" || direction === "reversed", `Unsupported OpenDRIVE lane direction: ${direction}`);
  for (const name of ["dynamicLaneDirection", "dynamicLaneType"]) {
    const raw = node.attributes[name];
    requireValid(raw === undefined || raw === "false" || raw === "0", `Unsupported OpenDRIVE ${name}`);
  }
  requireValid(type !== "bidirectional", "Unsupported bidirectional OpenDRIVE lane");
  requireValid(!children(node, "height").length, "Unsupported OpenDRIVE lane height profile");
  requireValid(!children(node, "access").length, "Unsupported OpenDRIVE lane access restriction");
  const widths = polynomials(node, "width", "sOffset", sectionLength, true);
  requireValid(!children(node, "border").length, "Unsupported OpenDRIVE lane border profile");
  const forward = (road.rule === "RHT" ? id < 0 : id > 0) === (direction === "standard");
  const link = one(node, "link");
  const links = Object.fromEntries(ENDPOINTS.map(([endpoint, tag]) => {
    const ids = children(link, tag).map(row => integer(row, "id"));
    requireValid(!ids.includes(0) && new Set(ids).size === ids.length, "Invalid OpenDRIVE lane link IDs");
    return [endpoint, ids];
  }));
  const limits = children(node, "speed").map(speed => ({
    s_offset_m: decimal(speed, "sOffset"), value: value(speed, "max"), unit: speed.attributes.unit ?? "m/s",
  }));
  const rules = children(node, "rule").map(rule => ({ s_offset_m: decimal(rule, "sOffset"), value: value(rule, "value") }));
  requireValid([...limits, ...rules].every(record => record.s_offset_m >= 0 && record.s_offset_m < sectionLength),
    "OpenDRIVE lane speed or rule station outside its section");
  const lane = {
    id: `xodr:${encodeURIComponent(road.id)}:${index}:${id}`,
    centerline_m: [], left_boundary_m: [], right_boundary_m: [], successors: [],
    allowed_types: VEHICLE_LANE_TYPES.has(type) ? ["car", "motorcycle"] : [],
    source: { road_id: road.id, section_index: index, lane_id: id, lane_type: type, road_marks: sourceMarks(node, sectionLength),
      ...(limits.length ? { speed_limits: limits } : {}), ...(rules.length ? { rules } : {}) },
  };
  return { lane, id, forward, widths, links };
}

function pointAt(pose, elevation, offset) {
  const point = [pose.x - offset * Math.sin(pose.heading), pose.y + offset * Math.cos(pose.heading), elevation];
  requireValid(isVector(point), "Nonfinite OpenDRIVE position");
  return point;
}

function sectionStations(road, section, lanes, step, budget, deriveLaneChanges) {
  const { start, end } = section;
  const breaks = new Set([start, end]);
  for (const rows of [road.plan, road.elevations, road.offsets]) {
    for (let index = firstAfter(rows, start); rows[index]?.start < end; index++) breaks.add(rows[index].start);
  }
  for (const { widths } of lanes) for (const { start: delta } of widths) if (delta > 0) breaks.add(start + delta);
  if (deriveLaneChanges) for (const { lane } of lanes) for (const mark of lane.source.road_marks) breaks.add(start + mark.s_offset_m);
  const stops = [...breaks].sort((a, b) => a - b);
  const samples = [start];
  budget.remaining -= lanes.length;
  for (let index = 1; index < stops.length; index++) {
    const from = stops[index - 1];
    const to = stops[index];
    const { curvature } = activeAt(road.plan, from);
    const count = Math.max(1, Math.ceil((to - from) / step), Math.ceil(Math.abs(curvature) * (to - from) / MAX_ARC_STEP_RAD));
    budget.remaining -= count * lanes.length;
    requireValid(budget.remaining >= 0, "OpenDRIVE lane sample budget exceeded");
    for (let i = 1; i < count; i++) samples.push(from + (to - from) * i / count);
    samples.push(to);
  }
  return samples;
}

function sourceValidity(node) {
  return children(node, "validity").map(range => {
    const from_lane_id = integer(range, "fromLane");
    const to_lane_id = integer(range, "toLane");
    requireValid(from_lane_id <= to_lane_id, `Invalid OpenDRIVE validity on <${node.name}>`);
    return { from_lane_id, to_lane_id };
  });
}

function coversLane(structure, laneId) {
  return !structure.validity.length || structure.validity.some(({ from_lane_id, to_lane_id }) =>
    from_lane_id <= laneId && laneId <= to_lane_id);
}

function setRoadClass(item, road, section) {
  const overlapping = road.structures.filter(structure => coversLane(structure, item.id) &&
    structure.s_m < section.end && structure.s_m + structure.length_m > section.start);
  const spanning = overlapping.filter(structure =>
    structure.s_m <= section.start && structure.s_m + structure.length_m >= section.end);
  item.lane.source.structure_ids = overlapping.map(record => record.id);
  const typeIndex = firstAfter(road.types, section.start);
  const roadType = road.types[typeIndex - 1];
  const nextType = road.types[typeIndex];
  if (spanning.length === 1 && overlapping.length === 1) item.lane.road_class = spanning[0].type;
  else if (ROAD_CLASSES.has(roadType?.type) && (!nextType || nextType.start >= section.end)) item.lane.road_class = roadType.type;
}

function sampleSection(node, road, section, step, budget, deriveLaneChanges) {
  requireValid(node.attributes.singleSide === undefined || ["0", "false"].includes(node.attributes.singleSide),
    "Unsupported single-sided OpenDRIVE lane section");
  const duration = section.end - section.start;
  const center = children(one(node, "center", true), "lane");
  requireValid(center.length === 1 && integer(center[0], "id") === 0 && !children(center[0], "width").length,
    "OpenDRIVE lane section requires one widthless center lane");
  section.centerMarks = sourceMarks(center[0], duration);
  const groups = [["left", 1], ["right", -1]].map(([tag, sign]) => {
    const lanes = children(one(node, tag), "lane").map(lane => sourceLane(lane, duration, road, section.index, sign));
    lanes.sort((left, right) => Math.abs(left.id) - Math.abs(right.id));
    requireValid(lanes.every((item, index) => Math.abs(item.id) === index + 1),
      `OpenDRIVE lane IDs must be contiguous within ${tag} in road ${road.id}`);
    return { sign, lanes };
  });
  const lanes = groups.flatMap(group => group.lanes);
  requireValid(lanes.length > 0, `OpenDRIVE road ${road.id} section ${section.index} has no noncenter lane`);
  const stations = sectionStations(road, section, lanes, step, budget, deriveLaneChanges);
  if (deriveLaneChanges) section.stations = stations;
  for (const station of stations) {
    const pose = referencePose(activeAt(road.plan, station), station);
    const z = polynomial(activeAt(road.elevations, station), station);
    const t = polynomial(activeAt(road.offsets, station), station);
    const delta = station - section.start;
    for (const { sign, lanes: neighbors } of groups) {
      let inner = t;
      for (const item of neighbors) {
        const { widths, lane, forward } = item;
        const width = Math.max(0, polynomial(activeAt(widths, delta), delta));
        const outer = inner + sign * width;
        requireValid(1 - Math.max(pose.curvature * inner, pose.curvature * outer) > STATION_EPS,
          "OpenDRIVE lane offset folds over its arc center");
        lane.centerline_m.push(pointAt(pose, z, inner / 2 + outer / 2));
        const innerOnLeft = forward === (sign < 0);
        lane.left_boundary_m.push(pointAt(pose, z, innerOnLeft ? inner : outer));
        lane.right_boundary_m.push(pointAt(pose, z, innerOnLeft ? outer : inner));
        inner = outer;
      }
    }
  }
  for (const item of lanes) {
    if (!item.forward) {
      item.lane.centerline_m.reverse();
      item.lane.left_boundary_m.reverse();
      item.lane.right_boundary_m.reverse();
    }
    setRoadClass(item, road, section);
  }
  section.lanes = new Map(lanes.map(item => [item.id, item]));
}

function roadLinks(node) {
  const link = one(node, "link");
  const links = [];
  for (const [endpoint, tag] of ENDPOINTS) {
    const row = one(link, tag);
    if (!row) continue;
    const type = value(row, "elementType");
    requireValid(type === "road" && row.attributes.elementS === undefined && row.attributes.elementDir === undefined,
      `Unsupported OpenDRIVE junction or nonendpoint road link: ${type}`);
    const contact = value(row, "contactPoint");
    requireValid(contact === "start" || contact === "end", "Invalid OpenDRIVE road link contactPoint");
    links.push([endpoint, { roadId: value(row, "elementId"), contact }]);
  }
  return new Map(links);
}

function readStructures(objects, road) {
  const seen = new Set();
  return (objects?.children ?? []).filter(node => node.name === "bridge" || node.name === "tunnel").map(node => {
    const id = value(node, "id");
    const start = decimal(node, "s");
    const length = decimal(node, "length");
    requireValid(!seen.has(id) && start >= 0 && length > 0 && start + length <= road.length + STATION_EPS,
      `Invalid OpenDRIVE ${node.name} extent or repeated ID: ${id}`);
    seen.add(id);
    return {
      id, road_id: road.id, type: node.name, s_m: start, length_m: length, validity: sourceValidity(node),
    };
  });
}

function readSignals(nodes, road) {
  return nodes.map(node => {
    requireValid(node.name === "signal" || node.name === "signalReference", `Unsupported OpenDRIVE signals entry <${node.name}>`);
    const id = value(node, "id");
    const s_m = decimal(node, "s");
    const t_m = decimal(node, "t");
    requireValid(s_m >= 0 && s_m <= road.length, `OpenDRIVE signal ${id} station outside road ${road.id}`);
    const elevation = polynomial(activeAt(road.elevations, s_m), s_m);
    const zOffset = node.attributes.zOffset === undefined ? 0 : decimal(node, "zOffset");
    return {
      id, road_id: road.id, kind: node.name, s_m, t_m, orientation: node.attributes.orientation ?? null,
      dynamic: node.attributes.dynamic ?? null, country: node.attributes.country ?? null, type: node.attributes.type ?? null,
      subtype: node.attributes.subtype ?? null, validity: sourceValidity(node),
      position_m: pointAt(referencePose(activeAt(road.plan, s_m), s_m), elevation + zOffset, t_m),
      position_basis: "road_reference",
    };
  });
}

function readRoad(node, step, budget, note, deriveLaneChanges) {
  const id = value(node, "id");
  requireValid(value(node, "junction") === "-1", `Unsupported OpenDRIVE junction road: ${id}`);
  const length = decimal(node, "length");
  requireValid(length > 0, `Invalid OpenDRIVE road length: ${id}`);
  const rule = node.attributes.rule ?? "RHT";
  requireValid(rule === "RHT" || rule === "LHT", `Unsupported OpenDRIVE road rule: ${rule}`);
  requireValid(!one(node, "lateralProfile")?.children.length && !one(node, "surface")?.children.length,
    `Unsupported OpenDRIVE lateral or surface profile: ${id}`);
  const elevation = one(node, "elevationProfile");
  requireValid(!elevation?.children.some(row => row.name !== "elevation" && row.name !== "userData"),
    `Unsupported OpenDRIVE elevation entry: ${id}`);
  const lanes = one(node, "lanes", true);
  const road = {
    id, length, rule, links: roadLinks(node), plan: parsePlan(node, length),
    elevations: polynomials(elevation, "elevation", "s", length), offsets: polynomials(lanes, "laneOffset", "s", length),
    types: ordered(children(node, "type").map(row => {
      const speed = one(row, "speed");
      return { start: decimal(row, "s"), type: value(row, "type"),
        ...(speed ? { speed_limit: { value: value(speed, "max"), unit: speed.attributes.unit ?? "m/s" } } : {}) };
    }), length, "road type"),
  };
  const objects = one(node, "objects");
  road.structures = readStructures(objects, road);
  if (objects?.children.some(row => row.name !== "bridge" && row.name !== "tunnel" && row.name !== "userData")) {
    note("blocking", "unresolved_objects", "Road objects require classification for obstruction and control behavior", id);
  }
  const signalNodes = one(node, "signals")?.children.filter(row => row.name !== "userData") ?? [];
  road.signals = readSignals(signalNodes, road);
  if (road.signals.length) note("blocking", "unresolved_signals", "Signal positions and applicability imported, operational controls require explicit bindings and phase plans", id);
  if (one(node, "railroad")?.children.length) note("blocking", "unresolved_railroad", "Railroad source data require explicit crossing controls", id);

  road.sections = ordered(children(lanes, "laneSection").map(laneSection => ({ start: decimal(laneSection, "s"), laneSection })),
    length, "lane section", true);
  for (const [index, section] of road.sections.entries()) {
    section.index = index;
    section.end = road.sections[index + 1]?.start ?? length;
    sampleSection(section.laneSection, road, section, step, budget, deriveLaneChanges);
    delete section.laneSection;
  }
  const allLanes = road.sections.flatMap(section => [...section.lanes.values()]);
  if (allLanes.some(item => item.lane.source.rules?.length)) {
    note("blocking", "unresolved_lane_rules", "Lane rules are retained and require explicit policy", id);
  }
  if (!deriveLaneChanges && (allLanes.some(item => item.lane.source.road_marks.length) || road.sections.some(section => section.centerMarks.length))) {
    note("warning", "markings_metadata_only", "Lane roadMark summaries imported without lane-change or marking policy", id);
  }
  if (road.types.some(type => type.speed_limit) || allLanes.some(item => item.lane.source.speed_limits?.length)) {
    note("warning", "speed_limits_metadata_only", "Source speed limits are retained but must be enforced by the scenario demand or policy", id);
  }
  return road;
}

function verifyRoadLinks(roads) {
  for (const road of roads.values()) {
    for (const [end, { roadId, contact }] of road.links) {
      const target = roads.get(roadId);
      const back = target?.links.get(contact);
      requireValid(back?.roadId === road.id && back.contact === end,
        `OpenDRIVE road link must be reciprocal: ${road.id} ${end} -> ${roadId} ${contact}`);
      const station = end === "start" ? 0 : road.length;
      const targetStation = contact === "start" ? 0 : target.length;
      const pose = referencePose(activeAt(road.plan, station), station);
      const destination = referencePose(activeAt(target.plan, targetStation), targetStation);
      requireValid(Math.hypot(pose.x - destination.x, pose.y - destination.y,
        polynomial(activeAt(road.elevations, station), station) - polynomial(activeAt(target.elevations, targetStation), targetStation)) <= SEAM_M,
      `Disconnected OpenDRIVE road link seam: ${road.id} -> ${roadId}`);
    }
  }
}

function laneConnection(roads, road, section, end) {
  const neighbor = road.sections[section.index + (end === "start" ? -1 : 1)];
  if (neighbor) return { section: neighbor, contact: end === "start" ? "end" : "start" };
  const link = road.links.get(end);
  if (!link) return null;
  const target = roads.get(link.roadId);
  return { section: link.contact === "start" ? target.sections[0] : target.sections.at(-1), contact: link.contact };
}

function endpointWidth(item, section, end) {
  const ds = end === "start" ? 0 : section.end - section.start;
  return polynomial(activeAt(item.widths, ds), ds);
}

function bindLanes(roads, note) {
  for (const road of roads.values()) {
    for (const section of road.sections) {
      for (const [end] of ENDPOINTS) {
        const connection = laneConnection(roads, road, section, end);
        const items = [...section.lanes.values()];
        if (connection && items.every(item => !item.links[end].length)) {
          note("warning", "unlinked_lane_boundary", `No explicit lane link at section ${section.index} ${end}; no route inferred`, road.id);
        }
        for (const item of items) {
          for (const targetId of item.links[end]) {
            const target = connection?.section.lanes.get(targetId);
            const label = `${item.lane.id} ${LINK_NAME[end]} ${targetId}`;
            requireValid(target?.links[connection.contact].includes(item.id), `OpenDRIVE lane link must be reciprocal: ${label}`);
            requireValid(endpointWidth(item, section, end) > 0 && endpointWidth(target, connection.section, connection.contact) > 0,
              `OpenDRIVE lane link at zero-width endpoint: ${label}`);
            const exitsSection = item.forward === (end === "end");
            const exitsTarget = target.forward === (connection.contact === "end");
            requireValid(exitsSection !== exitsTarget, `Incompatible driving directions in OpenDRIVE lane link: ${label}`);
            if (exitsSection) item.lane.successors.push(target.lane.id);
          }
        }
      }
    }
  }
}

function applyHeaderOffset(map, node) {
  const offset = Object.fromEntries(["x", "y", "z", "hdg"].map(key => [key, decimal(node, key)]));
  const cos = Math.cos(offset.hdg);
  const sin = Math.sin(offset.hdg);
  const transform = ([x, y, z]) => {
    const point = [x * cos - y * sin + offset.x, x * sin + y * cos + offset.y, z + offset.z];
    requireValid(isVector(point), "Nonfinite OpenDRIVE position after header offset");
    return point;
  };
  for (const lane of map.lanes) {
    for (const key of ["centerline_m", "left_boundary_m", "right_boundary_m"]) lane[key] = lane[key].map(transform);
  }
  for (const signal of map.import_metadata.signals) signal.position_m = transform(signal.position_m);
  map.import_metadata.header_offset = offset;
}

export function importOpenDrive(source, options = {}) {
  requireValid(isRecord(options), "Expected OpenDRIVE import options");
  const { sample_step_m: step = 2, derive_lane_changes: deriveLaneChanges = false } = options;
  requireValid(Number.isFinite(step) && step >= 0.1 && step <= 10, "OpenDRIVE sample_step_m must be between 0.1 and 10");
  requireValid(typeof deriveLaneChanges === "boolean", "Expected a boolean OpenDRIVE derive_lane_changes option");
  const root = parseMapXml(source);
  requireValid(root.name === "OpenDRIVE", "Expected <OpenDRIVE> XML root");
  const header = one(root, "header", true);
  const major = integer(header, "revMajor");
  const minor = integer(header, "revMinor");
  requireValid(major === 1 && minor >= 4 && minor <= 8, `Unsupported OpenDRIVE version ${major}.${minor}`);
  requireValid(!children(root, "junction").length && !children(root, "junctionGroup").length,
    "Unsupported OpenDRIVE junctions; topology requires explicit conversion to Junction movements");
  const diagnostics = [];
  const note = (severity, code, message, road_id) => {
    diagnostics.push({ severity, code, message, ...(road_id === undefined ? {} : { road_id }) });
  };
  const roads = new Map();
  const budget = { remaining: 500_000 };
  for (const node of children(root, "road")) {
    const road = readRoad(node, step, budget, note, deriveLaneChanges);
    requireValid(!roads.has(road.id), `Duplicate OpenDRIVE road ID: ${road.id}`);
    roads.set(road.id, road);
  }
  requireValid(roads.size > 0, "OpenDRIVE map has no roads");
  if (children(root, "controller").length) note("blocking", "unresolved_controllers", "Source controllers require explicit Junction phase timelines");
  const georeference = one(header, "geoReference")?.text.trim() || null;
  if (georeference !== null) note("warning", "georeference_not_projected", "Source coordinates retained; geographic projection is not converted");
  verifyRoadLinks(roads);
  bindLanes(roads, note);
  const entries = [...roads.values()];
  const map = {
    topology_version: "connected-3d-v1",
    lanes: entries.flatMap(road => road.sections.flatMap(section => [...section.lanes.values()].map(item => item.lane))),
    movements: [], stop_lines: [], signal_groups: [],
    import_metadata: {
      format: "OpenDRIVE", version: `${major}.${minor}`, sample_step_m: step, georeference,
      controls_resolved: !diagnostics.some(row => row.severity === "blocking"),
      roads: entries.map(road => ({ id: road.id, length_m: road.length, rule: road.rule, types: road.types,
        sections: road.sections.map(({ start, end, centerMarks }) => ({ s_m: start, end_s_m: end, center_road_marks: centerMarks })) })),
      structures: entries.flatMap(road => road.structures),
      signals: entries.flatMap(road => road.signals),
    },
  };
  const offset = one(header, "offset");
  if (offset) applyHeaderOffset(map, offset);
  validateMap(map);
  if (deriveLaneChanges) {
    const blocked = new Set(diagnostics.filter(row => row.severity === "blocking").map(row => row.road_id));
    map.lane_change_zones = deriveOpenDriveMarkingZones(map, entries, blocked, note);
    map.import_metadata.lane_change_policy = "road_markings";
  }
  return { map, diagnostics };
}
