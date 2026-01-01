import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { hasSweptOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const PLANAR_TOLERANCE_M = 1e-8;
const PLANAR_TOLERANCE_M2 = PLANAR_TOLERANCE_M ** 2;
const FOOTPRINT_EDGE_PADDING_M = 0.125;
const VEHICLE_TYPES = ["car", "motorcycle"];

function validateBreaks(values, name) {
  requireValid(Array.isArray(values) && values.length >= 2 &&
    [...values].every((value, index) => Number.isFinite(value) && value >= 0 && value <= 1 &&
      (index === 0 || value > values[index - 1])),
  `Expected ${name} with at least two increasing fractions in [0, 1]`);
}

const difference = (a, b) => a.map((value, axis) => value - b[axis]);
const translate = (point, offset) => point.map((value, axis) => value + offset[axis]);
const cross = ([ax, ay], [bx, by]) => ax * by - ay * bx;
const dot = ([ax, ay], [bx, by]) => ax * bx + ay * by;
const planarLength = ([x, y]) => Math.hypot(x, y);

function orderedGate({ line_m: [a, b] }, direction) {
  return cross(direction, difference(a, b)) > 0 ? [a, b] : [b, a];
}

function pointAt([a, b], fraction) {
  return a.map((coordinate, axis) => (1 - fraction) * coordinate + fraction * b[axis]);
}

function band(gate, fractions) {
  return fractions.map(fraction => pointAt(gate, fraction));
}

function selectedBand(gate, breaks) {
  return band(gate, [breaks[0], breaks.at(-1)]);
}

function validateEnvelope(entry, exit) {
  // In a convex envelope, connectors between matched, ordered gate intervals stay inside their strips.
  const corners = [entry[0], entry[1], exit[1], exit[0]];
  const edges = corners.map((point, index) => difference(corners[(index + 1) % corners.length], point));
  requireValid(edges.every((edge, index) => cross(edge, edges[(index + 1) % edges.length]) > PLANAR_TOLERANCE_M2),
    "Expected a non-intersecting convex envelope between the AMIT through gates");
}

function railClearance(from, to, entry, exit) {
  const vector = difference(to, from);
  const length = planarLength(vector);
  requireValid(Number.isFinite(length) && length > PLANAR_TOLERANCE_M, "Invalid AMIT channel boundary length");
  return Math.min(...[entry, exit].map(point => Math.abs(cross(vector, difference(point, from))) / length));
}

function line(id, points, direction) {
  return { id, line_m: points, direction_xy: [...direction] };
}

function lane(id, left, right, centerline_m, width_m, allowed_types, successors) {
  return { id, centerline_m, left_boundary_m: left, right_boundary_m: right, width_m, allowed_types: [...allowed_types], successors };
}

function validateIndependentFootprints(map, channels) {
  const buildRoute = compileRoutes(map);
  const tested = [];
  for (const channel of channels) {
    const dimensions = channel.allowed_types.map(corridorVehicleFootprint);
    const boundingBody = { length_m: Math.max(...dimensions.map(body => body.length_m)),
      width_m: Math.max(...dimensions.map(body => body.width_m)) };
    const route = buildRoute([channel.approach_lane_id, channel.departure_lane_id]);
    const sweeps = sweptPlanarFootprints(route, boundingBody, { padding_m: FOOTPRINT_EDGE_PADDING_M });
    for (const prior of tested) {
      requireValid(!hasSweptOverlap(prior.sweeps, sweeps), `AMIT swept footprint overlap for ${prior.id} and ${channel.id}`);
    }
    tested.push({ id: channel.id, sweeps });
  }
}

export function addAmitDividerCrossings(parallelMap, channels, measuredLine, {
  minimum_closing_speed_mps, commitment_policy, maximum_lateral_speed_mps, pace_lateral_entry, ...settings
}) {
  requireValid(channels.length === 2 && channels.every(channel => channel.allowed_types.includes("motorcycle")),
    "The AMIT divider crossing experiment requires two physical motorcycle-accessible channels");
  const direction = difference(measuredLine[1], measuredLine[0]);
  const stations = channels.map(channel => {
    const lane = parallelMap.lanes.find(row => row.id === channel.approach_lane_id);
    requireValid(lane.centerline_m.length === 3, "The AMIT divider crossing experiment requires a surveyed upstream gate");
    const [runout, upstream, stop] = lane.centerline_m;
    const path = difference(stop, upstream);
    const runoutLength = planarLength(difference(upstream, runout));
    const length = planarLength(path);
    const projection = dot(path, direction);
    const range = measuredLine.map(point => runoutLength + dot(difference(point, upstream), direction) * length / projection);
    requireValid(range[0] >= 0 && range[1] <= runoutLength + length && range[0] < range[1],
      `Surveyed AMIT divider extends outside approach ${lane.id}`);
    return range;
  });
  return channels.map(({ approach_lane_id }, i) => {
    const j = 1 - i;
    return { id: `divider:${i + 1}-${j + 1}`, source_lane_id: approach_lane_id, target_lane_id: channels[j].approach_lane_id,
      source_s_m: stations[i], target_s_m: stations[j], station_pairs_m: stations[i].map((value, k) => [value, stations[j][k]]),
      allowed_types: ["motorcycle"], trigger: "slower-leader", prohibited_crossing: { ...settings }, source: "AMIT-SI surveyed solid divider",
      ...(minimum_closing_speed_mps !== undefined && { minimum_closing_speed_mps }),
      ...(maximum_lateral_speed_mps !== undefined && { maximum_lateral_speed_mps }),
      ...(pace_lateral_entry !== undefined && { pace_lateral_entry }),
      ...(commitment_policy !== undefined && { commitment_policy }) };
  });
}

export function buildAmitParallelThroughGeometry(source, movement = {}, { entryBreaks, stopBreaks = entryBreaks, exitBreaks,
  channelTypes } = {}) {
  validateBreaks(entryBreaks, "entryBreaks");
  validateBreaks(stopBreaks, "stopBreaks");
  validateBreaks(exitBreaks, "exitBreaks");
  requireValid(entryBreaks.length === stopBreaks.length && entryBreaks.length === exitBreaks.length,
    "AMIT entry, stop and exit breaks must define the same number of channels");
  requireValid(channelTypes === undefined || (Array.isArray(channelTypes) && channelTypes.length === entryBreaks.length - 1 &&
    [...channelTypes].every(types => Array.isArray(types) && types.length > 0 && new Set(types).size === types.length &&
      [...types].every(type => VEHICLE_TYPES.includes(type)))), "Expected valid AMIT channel types for every band");

  const { map, observation } = buildAmitThroughGeometry(source, movement);
  const { stop, exit_line: exit, upstream } = observation;
  const direction = stop.direction_xy;
  const stopGate = orderedGate(stop, direction);
  const exitGate = orderedGate(exit, direction);
  const upstreamGate = orderedGate(upstream, direction);
  const stopBand = selectedBand(stopGate, stopBreaks);
  validateEnvelope(selectedBand(upstreamGate, entryBreaks), stopBand);
  validateEnvelope(stopBand, selectedBand(exitGate, exitBreaks));

  const [baseApproach, baseDeparture] = map.lanes;
  const startOffset = difference(baseApproach.centerline_m[0], baseApproach.centerline_m[1]);
  const runoutOffset = [...direction.map(component => -component * observation.entry_front_s_m), 0];
  const endOffset = difference(baseDeparture.centerline_m[1], baseDeparture.centerline_m[0]);
  const [sourceStop] = map.stop_lines;
  const [sourceExit] = map.exit_lines;
  const [signal] = map.signal_groups;
  const lanes = [];
  const movements = [];
  const stops = [];
  const exits = [];
  const channels = [];

  for (let index = 1; index < entryBreaks.length; index++) {
    const entry_fraction = entryBreaks.slice(index - 1, index + 1);
    const stop_fraction = stopBreaks.slice(index - 1, index + 1);
    const exit_fraction = exitBreaks.slice(index - 1, index + 1);
    const entranceBand = band(stopGate, stop_fraction);
    const departureBand = band(exitGate, exit_fraction);
    const upstreamBand = band(upstreamGate, entry_fraction);
    const [upstreamLeft, upstreamRight] = upstreamBand;
    const [stopLeft, stopRight] = entranceBand;
    const [exitLeft, exitRight] = departureBand;
    const upstreamMid = pointAt(upstreamBand, 0.5);
    const entranceMid = pointAt(entranceBand, 0.5);
    const departureMid = pointAt(departureBand, 0.5);
    requireValid(dot(direction, difference(entranceMid, upstreamMid)) > PLANAR_TOLERANCE_M &&
      dot(direction, difference(departureMid, entranceMid)) > PLANAR_TOLERANCE_M,
    `AMIT channel ${index} must travel forward through its upstream, stop and exit gates`);
    const sameSplit = movement.upstreamLineM === undefined && entry_fraction.every((value, position) => value === stop_fraction[position]);
    const beforeUpstream = point => translate(point, runoutOffset);
    const inlet = (up, atStop) => sameSplit ? [translate(atStop, startOffset), atStop] : [beforeUpstream(up), up, atStop];
    const approachPath = inlet(upstreamMid, entranceMid);
    const endPoint = translate(departureMid, endOffset);
    const entry_width_m = cross(direction, difference(upstreamLeft, upstreamRight));
    const stop_width_m = cross(direction, difference(stopLeft, stopRight));
    const exit_width_m = cross(direction, difference(exitLeft, exitRight));
    const minimum_width_m = Math.min(entry_width_m, stop_width_m, exit_width_m,
      2 * railClearance(upstreamLeft, stopLeft, upstreamMid, entranceMid), 2 * railClearance(upstreamRight, stopRight, upstreamMid, entranceMid),
      2 * railClearance(stopLeft, exitLeft, entranceMid, departureMid), 2 * railClearance(stopRight, exitRight, entranceMid, departureMid));
    const requestedTypes = channelTypes?.[index - 1] ?? VEHICLE_TYPES;
    const allowed_types = requestedTypes.filter(type => corridorVehicleFootprint(type).width_m <= minimum_width_m + PLANAR_TOLERANCE_M);
    requireValid(allowed_types.length > 0 && (!channelTypes || allowed_types.length === requestedTypes.length),
      `AMIT channel ${index} does not fit its selected vehicle bodies`);

    const approach_lane_id = `approach:${index}`;
    const departure_lane_id = `departure:${index}`;
    const movement_id = `through:${index}`;
    const stop_line_id = `${stop.id}:${index}`;
    const exitLineId = `${exit.id}:${index}`;
    lanes.push(
      lane(approach_lane_id, inlet(upstreamLeft, stopLeft), inlet(upstreamRight, stopRight), approachPath,
        Math.min(entry_width_m, stop_width_m), allowed_types, [departure_lane_id]),
      lane(departure_lane_id, [exitLeft, translate(exitLeft, endOffset)], [exitRight, translate(exitRight, endOffset)],
        [departureMid, endPoint], exit_width_m, allowed_types, []),
    );
    movements.push({ id: movement_id, incoming_lane_id: approach_lane_id, outgoing_lane_id: departure_lane_id,
      path_m: [entranceMid, departureMid], allow_concurrent_followers: true });
    stops.push({ ...sourceStop, id: stop_line_id, lane_id: approach_lane_id, line_m: entranceBand });
    exits.push({ ...sourceExit, id: exitLineId, lane_id: departure_lane_id, line_m: departureBand });
    channels.push({ id: `channel-${index}`, approach_lane_id, departure_lane_id, movement_id, stop_line_id,
      entry_fraction, stop_fraction, exit_fraction, entry_front_s_m: planarLength(difference(upstreamMid, approachPath[0])),
      entry_width_m, stop_width_m, exit_width_m, minimum_width_m, allowed_types,
      upstream: line(`${upstream.id}:${index}`, upstreamBand, direction),
      stop: line(stop_line_id, entranceBand, direction), exit_line: line(exitLineId, departureBand, direction) });
  }

  const parallelMap = { ...map, lanes, movements, stop_lines: stops, exit_lines: exits,
    signal_groups: [{ ...signal, stop_line_ids: stops.map(stopLine => stopLine.id), movement_ids: movements.map(path => path.id) }],
    import_metadata: { ...map.import_metadata, operational_scope: "parallel_through_channels",
      geometry_assumption: "paired_marking_bands", entry_breaks: [...entryBreaks], stop_breaks: [...stopBreaks], exit_breaks: [...exitBreaks],
      footprint_edge_padding_m: FOOTPRINT_EDGE_PADDING_M } };
  createLaneNetwork(parallelMap);
  validateIndependentFootprints(parallelMap, channels);
  return { map: parallelMap, observation, channels };
}
