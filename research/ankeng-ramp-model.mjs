import { isId, isVector, requireValid } from "./road-map.mjs";

const APPROACHES = [
  { path: "southboundWestApproach", id: "ramp-ws", fieldId: "VD-N3-S-31-I-WS-21-安坑", linkId: "0000301010110F", connectorIndices: [1] },
  { path: "southboundEastApproach", id: "ramp-es", fieldId: "VD-N3-S-31-I-ES-22-安坑", linkId: "0000301010120F", connectorIndices: [0, 1] },
];
const WIDTH_M = 3.5;
const ENTRY_BUFFER_M = 7;
const CONFLUENCE_BLEND_M = 30;
const RECEIVER_TAPER_M = 35;
// The inner connector is still outside the through lanes in the archived
// alignment over this interval. Finish registering it before the lines converge.
const RECEIVER_BLEND_START_M = 120;
const RECEIVER_BLEND_END_M = 80;
// WS and ES car footprints can overlap about 30 m before the mapped join.
// Start the guard farther upstream to allow for vehicle heading and clearance.
const CONFLUENCE_HOLD_M = 35;
const RECEIVER_HOLD_M = 25;
const REGISTRATION_RADIUS_M = 15;

const laneId = (part, index) => `ankeng-${part}-${index}`;
const clamp = (value, lower, upper) => Math.max(lower, Math.min(upper, value));
const distanceXY = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function axisOf(points, wayIds = []) {
  let length = 0;
  const segments = points.slice(1).map((end, index) => {
    const start = points[index];
    const span = distanceXY(start, end);
    requireValid(Number.isFinite(span) && span > 0, "Expected distinct Ankeng ramp vertices");
    const segment = { start, end, span, from: length, wayId: wayIds[index] };
    length += span;
    return segment;
  });
  requireValid(segments.length > 0, "Expected Ankeng ramp geometry");

  function point(station) {
    const segment = segments.find(row => station <= row.from + row.span) ?? segments.at(-1);
    const fraction = clamp((station - segment.from) / segment.span, 0, 1);
    return segment.start.map((value, index) => value + fraction * (segment.end[index] - value));
  }

  function direction(station) {
    const before = point(Math.max(0, station - 1));
    const after = point(Math.min(length, station + 1));
    const span = distanceXY(before, after);
    requireValid(span > 0 && Number.isFinite(span), "Expected a finite direction along the Ankeng ramp");
    return [(after[0] - before[0]) / span, (after[1] - before[1]) / span];
  }

  function nearest(position) {
    let best = { offset: Infinity };
    for (const { start, end, from, span, wayId } of segments) {
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const fraction = clamp(((position[0] - start[0]) * dx + (position[1] - start[1]) * dy) / span ** 2, 0, 1);
      const offset = distanceXY(position, [start[0] + fraction * dx, start[1] + fraction * dy]);
      if (offset < best.offset) best = { offset, station: from + span * fraction, wayId };
    }
    return best;
  }

  return { length, vertices: segments.map(row => row.from), point, direction, nearest };
}

function mappedAxis(ways, project) {
  const points = [];
  const wayIds = [];
  let previous;
  for (const way of ways) {
    requireValid(way?.tags?.oneway === "yes" && way.tags.highway === "motorway_link" &&
      way.nodes?.length >= 2 && way.centerline?.length === way.nodes.length,
    "Expected ordered southbound Ankeng motorway links");
    if (previous) {
      requireValid(previous.nodes.at(-1) === way.nodes[0] && distanceXY(previous.centerline.at(-1), way.centerline[0]) < 1e-8,
        `Disconnected OSM ramp ways ${previous.id} and ${way.id}`);
    }
    const projected = way.centerline.map(([lon, lat]) => project({ lon, lat }));
    requireValid(projected.every(isVector), `Invalid projected OSM way ${way.id}`);
    points.push(...projected.slice(previous ? 1 : 0));
    wayIds.push(...Array(way.nodes.length - 1).fill(way.id));
    previous = way;
  }
  return axisOf(points, wayIds);
}

function offsetPose(axis, station, offset, elevation) {
  const [x, y] = axis.point(station);
  const [dx, dy] = axis.direction(station);
  return [x - offset * dy, y + offset * dx, elevation];
}

function rampSamples(axis, from, extra) {
  const end = axis.length;
  const grid = Array.from({ length: Math.floor((end - from) / 5) }, (_, index) => from + 5 * (index + 1));
  const interior = [...axis.vertices, ...grid, ...extra]
    .filter(station => station > from + 1e-5 && station < end - 1e-5)
    .sort((a, b) => a - b)
    .filter((station, index, sorted) => index === 0 || station - sorted[index - 1] > 1e-5);
  return [from, ...interior];
}

function smoothStep(progress) {
  const fraction = clamp(progress, 0, 1);
  return fraction ** 2 * (3 - 2 * fraction);
}

function rampLane(id, centerline_m, successor) {
  return { id, centerline_m, width_m: WIDTH_M, road_class: "ramp", successors: [successor], allowed_types: ["car"] };
}

function approachLane(axis, from, offset, toPosition, id, successor) {
  const end = axis.length;
  const blendStart = end - CONFLUENCE_BLEND_M;
  const elevation = toPosition[2];
  const baselineEnd = offsetPose(axis, end, offset, elevation);
  const shift = [toPosition[0] - baselineEnd[0], toPosition[1] - baselineEnd[1]];
  const centerline = rampSamples(axis, from, [blendStart]).map(station => {
    const [x, y] = offsetPose(axis, station, offset, elevation);
    const blend = smoothStep((station - blendStart) / CONFLUENCE_BLEND_M);
    return [x + shift[0] * blend, y + shift[1] * blend, elevation];
  });
  centerline.push([...toPosition]);
  return rampLane(id, centerline, successor);
}

function connectorLane(axis, receiver, index) {
  const end = axis.length;
  const elevation = receiver.position_m[2];
  const sourceOffset = WIDTH_M * (0.5 - index);
  const transitions = [RECEIVER_BLEND_START_M, RECEIVER_BLEND_END_M, RECEIVER_TAPER_M].map(distance => end - distance);
  const centerline = rampSamples(axis, 0, transitions).map(station => {
    const distance = end - station;
    const sourcePoint = offsetPose(axis, station, sourceOffset, elevation);
    if (distance >= RECEIVER_BLEND_START_M) return sourcePoint;
    // Both connector lanes use the same mainline frame. Only the outer lane
    // changes lateral offset in the final taper into the auxiliary lane.
    const extraRight = index * WIDTH_M * smoothStep(distance / RECEIVER_TAPER_M);
    const framePoint = receiver.point_upstream(distance, extraRight);
    requireValid(isVector(framePoint), "Invalid Ankeng ramp receiver frame");
    const blend = smoothStep((RECEIVER_BLEND_START_M - distance) / (RECEIVER_BLEND_START_M - RECEIVER_BLEND_END_M));
    return [sourcePoint[0] + blend * (framePoint[0] - sourcePoint[0]),
      sourcePoint[1] + blend * (framePoint[1] - sourcePoint[1]), elevation];
  });
  centerline.push([...receiver.position_m]);
  return rampLane(laneId("ramp-connector", index), centerline, receiver.lane_id);
}

function detectorLine(lane, position, index) {
  const axis = axisOf(lane.centerline_m);
  const { station } = axis.nearest(position);
  requireValid(station > 1 && station < axis.length - 1, `Detector crossing must be inside ramp lane ${lane.id}`);
  const [x, y, z] = axis.point(station);
  const direction_xy = axis.direction(station);
  const [dx, dy] = direction_xy;
  const signedDistance = ([px, py]) => (px - x) * dx + (py - y) * dy;
  requireValid(signedDistance(axis.point(station - 1)) < 0 && signedDistance(axis.point(station + 1)) > 0,
    `Detector line must cross directed ramp lane ${lane.id}`);
  const halfWidth = (WIDTH_M - 0.25) / 2;
  const line_m = [-halfWidth, halfWidth].map(width => [x - dy * width, y + dx * width, z]);
  return { id: String(index), lane_id: lane.id, line_m, direction_xy };
}

/** Build both detector-fed approaches and their common connector from the archived OSM ways. */
export function buildAnkengRamps({ topology, inventory, project, receiver }) {
  requireValid(isId(receiver?.lane_id) && isVector(receiver.position_m) && typeof receiver.point_upstream === "function",
    "Expected the Ankeng ramp receiving lane position and upstream frame");
  const frameOrigin = receiver.point_upstream(0, 0);
  requireValid(isVector(frameOrigin) && frameOrigin.every((value, index) => Math.abs(value - receiver.position_m[index]) < 1e-5),
    "Expected the Ankeng ramp frame to meet the receiving lane");
  const byId = new Map(topology.ways.map(way => [way.id, way]));
  const [west, east] = APPROACHES.map(approach => topology.paths[approach.path]);
  const connectorStart = west.findIndex(id => east.includes(id));
  const eastConnectorStart = east.indexOf(west[connectorStart]);
  const connectorIds = west.slice(connectorStart);
  requireValid(connectorStart > 0 && eastConnectorStart > 0 && connectorIds.length === east.length - eastConnectorStart &&
    connectorIds.every((id, index) => east[eastConnectorStart + index] === id), "Expected shared Ankeng ramp connector ways");
  const connectorWays = connectorIds.map(id => byId.get(id));
  const connector = mappedAxis(connectorWays, project);
  requireValid(connector.length > RECEIVER_BLEND_START_M, "Ankeng connector is shorter than the receiver alignment");
  const confluence = connectorWays[0].nodes[0];
  const connection = connectorWays.at(-1).nodes.at(-1);
  requireValid(String(confluence) === String(topology.onramp_confluence?.node_id) &&
    String(connection) === String(topology.mainline_ramp_connection?.node_id), "Ankeng connector does not match the mapped junction nodes");
  const receiverOffset = distanceXY(connector.point(connector.length), receiver.position_m);
  requireValid(receiverOffset <= REGISTRATION_RADIUS_M, "Ankeng ramp receiver is outside the horizontal registration radius");

  // The archived connector is untagged for lane count. The 2019 field study describes a
  // two-lane uphill entry ramp, so keep its lanes separate until the modeled receiving seam.
  requireValid(connectorWays.every(way => way.tags.lanes === undefined || way.tags.lanes === "2"),
    "Ankeng connector lane count conflicts with the modeled two-lane ramp");
  const connectorLanes = [0, 1].map(index => connectorLane(connector, receiver, index));

  const lanes = [];
  const detectorBindings = [];
  const routes = [];
  const approachDiagnostics = [];
  const prefixes = [west.slice(0, connectorStart), east.slice(0, eastConnectorStart)];
  for (const [index, { id, fieldId, linkId, connectorIndices }] of APPROACHES.entries()) {
    const laneCount = connectorIndices.length;
    const ways = prefixes[index].map(wayId => byId.get(wayId));
    const axis = mappedAxis(ways, project);
    requireValid(ways.at(-1).nodes.at(-1) === confluence &&
      distanceXY(axis.point(axis.length), connector.point(0)) < 1e-5, `Ramp ${id} does not reach the shared Ankeng connector`);
    const matches = inventory.filter(row => row.id === fieldId && row.link_id === linkId);
    const [field] = matches;
    requireValid(matches.length === 1 && field.road_direction === "S" && field.lane_count === laneCount &&
      Number.isFinite(field.position_lon) && Number.isFinite(field.position_lat), `Invalid Ankeng detector ${fieldId}`);
    const position = project({ lon: field.position_lon, lat: field.position_lat });
    const { station, offset, wayId } = axis.nearest(position);
    requireValid(offset <= REGISTRATION_RADIUS_M, `Ankeng detector ${fieldId} is outside the horizontal registration radius`);
    const taggedCount = byId.get(wayId).tags.lanes;
    requireValid(taggedCount === undefined || Number(taggedCount) === laneCount,
      `Ankeng detector ${fieldId} lane count conflicts with its mapped way`);
    const from = station - ENTRY_BUFFER_M;
    requireValid(from >= 0 && axis.length - station > CONFLUENCE_BLEND_M, `Ankeng detector ${fieldId} is too near a ramp endpoint`);

    const boundLanes = [];
    // WS's last OSM segment approaches from the right of the two-lane ES way.
    for (const [at, connectorIndex] of connectorIndices.entries()) {
      const start = laneId(id, at);
      const next = connectorLanes[connectorIndex];
      const offset = WIDTH_M * ((laneCount - 1) / 2 - at);
      const lane = approachLane(axis, from, offset, next.centerline_m[0], start, next.id);
      lanes.push(lane);
      boundLanes.push(detectorLine(lane, position, at));
      routes.push({ detector_id: id, lane_id: String(at), start_lane_id: start });
    }
    detectorBindings.push({ id, lanes: boundLanes });
    approachDiagnostics.push({
      detector_id: id, field_detector_id: fieldId, link_id: linkId, lane_count: laneCount, way_ids: prefixes[index],
      length_m: axis.length - from, mapped_length_m: axis.length, detector_along_m: station - from,
      detector_offset_m: offset, detector_way_id: wayId,
    });
  }
  const confluenceMerges = connectorLanes.flatMap(target => {
    const incoming = lanes.filter(lane => lane.successors[0] === target.id);
    return incoming.length > 1
      ? [{ target_lane_id: target.id, approach_lane_ids: incoming.map(lane => lane.id), hold_distance_m: CONFLUENCE_HOLD_M }]
      : [];
  });
  const receiverMerge = {
    target_lane_id: receiver.lane_id,
    approach_lane_ids: connectorLanes.map(lane => lane.id),
    hold_distance_m: RECEIVER_HOLD_M,
  };
  return {
    lanes: [...lanes, ...connectorLanes],
    detectorBindings,
    routes,
    mergeZones: [...confluenceMerges, receiverMerge],
    diagnostics: {
      source: topology.source,
      elevation_model: "Flat at the receiving lane elevation. Ramp elevations are unmeasured.",
      lane_width_m: WIDTH_M,
      confluence_node_id: String(confluence),
      mainline_connection_node_id: String(connection),
      confluence_blend_m: CONFLUENCE_BLEND_M,
      confluence_hold_m: CONFLUENCE_HOLD_M,
      receiver_offset_m: receiverOffset,
      connector: {
        way_ids: connectorIds, lane_count: connectorLanes.length,
        lane_count_basis: "The archived OSM connector has no lane count. The 2019 field survey describes a two-lane entry ramp.",
        length_m: connector.length, taper_m: RECEIVER_TAPER_M,
        receiver_alignment: {
          reference: "Modeled mainline auxiliary lane extended upstream. The lateral alignment is an assumption.",
          blend_start_upstream_m: RECEIVER_BLEND_START_M,
          blend_end_upstream_m: RECEIVER_BLEND_END_M,
        },
      },
      approaches: approachDiagnostics,
    },
  };
}
