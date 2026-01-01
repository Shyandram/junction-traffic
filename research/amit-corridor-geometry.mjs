import { createLaneNetwork, isRecord, isVector, requireValid } from "./road-map.mjs";

const OPPOSITE = new Map([["A", "C"], ["B", "D"], ["C", "A"], ["D", "B"]]);
const LONGEST_BODY_M = 4.5;
// Today's run-in upstream of the 12 m line: the 25 m approach minus the 12 m offset (the defaults below). The I3 insertion
// line keeps the same run-in, so approachLengthM = insertionOffsetM + 13 (G15 plan Task 10).
const DEFAULT_APPROACH_M = 25;
const DEFAULT_UPSTREAM_OFFSET_M = 12;
const INSERTION_RUN_IN_M = DEFAULT_APPROACH_M - DEFAULT_UPSTREAM_OFFSET_M;

function namedRow(rows, id, label) {
  requireValid(Array.isArray(rows), `Expected AMIT ${label} records`);
  const found = rows.filter(row => row?.id === id);
  requireValid(found.length === 1, `Expected one AMIT ${label} ${id}`);
  return found[0];
}

function flatLine(row, elevation) {
  const line = row?.line_m;
  requireValid(Array.isArray(line) && line.length === 2 && isVector(line[0]) && isVector(line[1]) &&
    line.every(point => point[2] === elevation), `Expected a finite planar AMIT marking ${row?.id}`);
  const [a, b] = line;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  requireValid(Number.isFinite(length) && length > 0, `Expected a nonzero AMIT marking ${row.id}`);
  return { line, midpoint: [a[0] / 2 + b[0] / 2, a[1] / 2 + b[1] / 2, elevation],
    tangent: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] };
}

function extend([x, y, z], [east, north], length) {
  return [(x + east * length) || 0, (y + north * length) || 0, z || 0];
}

export function validateAmitThroughMovement({ approach, exit } = {}) {
  requireValid(OPPOSITE.has(approach) && OPPOSITE.get(approach) === exit, "Expected AMIT opposite through legs");
}

/**
 * One AMIT through movement as a two-lane corridor map plus its monitoring lines. `insertionOffsetM` (G15 I3, plan Task 10
 * and R18) adds an insertion line parallel to the stop line at perpendicular distance L upstream of it (the probe's measure),
 * which is L / cos θ along the approach direction, and lengthens the approach to L / cos θ + 13 m; the 12 m monitoring line, the stop line and the exit line are unchanged, so every scoring line is the same with
 * and without it. `observation.entry_front_s_m` stays the 12 m line's station, `observation.insertion_front_s_m` is the
 * insertion line's. Without the option the result is unchanged.
 */
export function buildAmitThroughGeometry(source, {
  approach = "A", exit = OPPOSITE.get(approach), approachLengthM: requestedApproachM, exitLengthM = 22,
  upstreamOffsetM = DEFAULT_UPSTREAM_OFFSET_M, upstreamLineM, insertionOffsetM,
} = {}) {
  requireValid(isRecord(source), "Expected an AMIT observation map");
  validateAmitThroughMovement({ approach, exit });
  const inserting = insertionOffsetM !== undefined;
  if (inserting) {
    requireValid(Number.isFinite(insertionOffsetM) && insertionOffsetM >= upstreamOffsetM && requestedApproachM === undefined,
      "AMIT insertion offset must be finite, at least the upstream offset, and sets the approach length itself");
    requireValid(upstreamLineM === undefined, "AMIT insertion line is not defined for a surveyed upstream gate");
  }
  const stop = namedRow(source.stop_lines, `stopline:${approach}`, "marking");
  const end = namedRow(source.exit_lines, `exitline:${exit}`, "marking");
  const signal = namedRow(source.signal_groups, `${approach}T`, "through signal group");
  requireValid(Array.isArray(signal.stop_line_ids) && signal.stop_line_ids.includes(stop.id),
    `AMIT through signal group ${signal.id} must reference ${stop.id}`);
  const elevation = stop.line_m?.[0]?.[2];
  const entrance = flatLine(stop, elevation);
  const departure = flatLine(end, elevation);
  const delta = departure.midpoint.slice(0, 2).map((coordinate, axis) => coordinate - entrance.midpoint[axis]);
  const distance = Math.hypot(...delta);
  requireValid(Number.isFinite(distance) && distance > 0, "AMIT through markings must have distinct midpoints");
  const direction = delta.map(value => value === 0 ? 0 : value / distance);
  for (const { tangent } of [entrance, departure]) {
    requireValid(Math.abs(tangent[0] * direction[1] - tangent[1] * direction[0]) > 0.1,
      "AMIT through centerline and source markings must have a clear crossing angle");
  }
  // L is a perpendicular distance from the stop line, as parity/probes.mjs firstSeenUpstream measures it (Tasks 10+11
  // ruling): along the approach direction the insertion line is L / cos θ upstream, θ the angle between the direction and
  // the stop-line normal (|tangent × direction| = cos θ).
  const insertionAlongM = inserting ? insertionOffsetM / Math.abs(entrance.tangent[0] * direction[1] - entrance.tangent[1] * direction[0]) : undefined;
  const approachLengthM = inserting ? insertionAlongM + INSERTION_RUN_IN_M : requestedApproachM ?? DEFAULT_APPROACH_M;
  requireValid(Number.isFinite(approachLengthM) && approachLengthM >= LONGEST_BODY_M &&
    Number.isFinite(exitLengthM) && exitLengthM >= LONGEST_BODY_M, "Expected AMIT approach and exit lengths that fit the simulated vehicles");
  requireValid(Number.isFinite(upstreamOffsetM) && upstreamOffsetM > 0 && approachLengthM - upstreamOffsetM >= LONGEST_BODY_M,
    "AMIT upstream offset must be positive and leave room for a vehicle before the measurement line");

  const surveyedUpstream = upstreamLineM === undefined ? undefined : flatLine({ id: "surveyed upstream gate", line_m: upstreamLineM }, elevation);
  requireValid(!surveyedUpstream || Math.abs(surveyedUpstream.tangent[0] * direction[1] - surveyedUpstream.tangent[1] * direction[0]) > 0.1,
    "Expected a clear crossing angle at the AMIT surveyed upstream gate");
  const upstreamPoint = surveyedUpstream?.midpoint ?? extend(entrance.midpoint, direction, -upstreamOffsetM);
  const surveyedOffset = direction.reduce((sum, component, axis) => sum + component * (entrance.midpoint[axis] - upstreamPoint[axis]), 0);
  requireValid(surveyedOffset > 0, "The AMIT inlet must be upstream of the stop line");
  const startPoint = surveyedUpstream ? extend(upstreamPoint, direction, upstreamOffsetM - approachLengthM) :
    extend(entrance.midpoint, direction, -approachLengthM);
  const approachPath = surveyedUpstream ? [startPoint, upstreamPoint, entrance.midpoint] : [startPoint, entrance.midpoint];
  const endPoint = extend(departure.midpoint, direction, exitLengthM);
  const allowedTypes = ["car", "motorcycle"];
  const map = {
    topology_version: "connected-3d-v1",
    coordinate_frame: structuredClone(source.coordinate_frame),
    import_metadata: { ...source.import_metadata, controls_resolved: true, operational_scope: "single_through_movement" },
    lanes: [
      { id: "approach", centerline_m: approachPath, successors: ["departure"], allowed_types: [...allowedTypes] },
      { id: "departure", centerline_m: [departure.midpoint, endPoint], successors: [], allowed_types: [...allowedTypes] },
    ],
    movements: [{ id: "through", incoming_lane_id: "approach", outgoing_lane_id: "departure",
      path_m: [entrance.midpoint, departure.midpoint] }],
    stop_lines: [{ ...structuredClone(stop), lane_id: "approach" }],
    exit_lines: [structuredClone(end)],
    signal_groups: [{ ...structuredClone(signal), stop_line_ids: [stop.id], movement_ids: ["through"] }],
  };
  createLaneNetwork(map);

  const line = (id, points) => ({ id, line_m: points.map(point => [...point]), direction_xy: [...direction] });
  const insertionPoint = inserting ? extend(entrance.midpoint, direction, -insertionAlongM) : undefined;
  const insertion = inserting ? {
    insertion_offset_m: insertionOffsetM,
    insertion_along_m: insertionAlongM,
    insertion_front_s_m: Math.hypot(insertionPoint[0] - startPoint[0], insertionPoint[1] - startPoint[1]),
    insertion: line(`insertion:${approach}`, entrance.line.map(point => extend(point, direction, -insertionAlongM))),
  } : {};
  return {
    map,
    observation: {
      approach, exit, entry_label: `${approach}I`, exit_label: `${exit}O`, signal_group_id: signal.id,
      upstream_offset_m: surveyedUpstream ? surveyedOffset : upstreamOffsetM,
      entry_front_s_m: Math.hypot(upstreamPoint[0] - startPoint[0], upstreamPoint[1] - startPoint[1]),
      geometry_assumption: surveyedUpstream ? "surveyed_upstream_midpoints" : "straight_midpoints",
      upstream: line(`upstream:${approach}`, surveyedUpstream?.line ?? entrance.line.map(point => extend(point, direction, -upstreamOffsetM))),
      stop: line(stop.id, entrance.line), exit_line: line(end.id, departure.line),
      ...insertion,
    },
  };
}

export function approachWindow(upstream, stop, toleranceM = 0) {
  requireValid(Number.isFinite(toleranceM) && toleranceM >= 0, "Expected a nonnegative AMIT approach tolerance");
  const [a, b] = upstream.line_m, [c, d] = stop.line_m;
  const sameOrder = (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) >= 0;
  const corners = sameOrder ? [a, b, d, c] : [a, b, c, d];
  const [cx, cy] = a.slice(0, 2).map((_, axis) => corners.reduce((sum, point) => sum + point[axis], 0) / 4);
  const edges = corners.map(([x, y], index) => {
    const [endX, endY] = corners[(index + 1) % corners.length];
    const side = (px, py) => (endX - x) * (py - y) - (endY - y) * (px - x);
    const sign = Math.sign(side(cx, cy));
    requireValid(sign !== 0 && corners.every(([px, py]) => sign * side(px, py) >= -1e-8),
      "Expected a convex, nondegenerate AMIT approach window");
    const tolerance = Math.max(1e-8, toleranceM * Math.hypot(endX - x, endY - y));
    return (px, py) => sign * side(px, py) >= -tolerance;
  });
  return (x, y) => edges.every(inside => inside(x, y));
}
