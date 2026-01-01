import { requireValid } from "./road-map.mjs";

const ADJUSTED_LANES = new Set([
  "ankeng-before-0", "ankeng-before-1", "ankeng-before-2", "ankeng-before-3",
  "ankeng-ramp-connector-0", "ankeng-ramp-connector-1",
]);
const SAMPLE_M = 3;
const HALF_WINDOW_M = 8;
const DOWNSTREAM_HALF_WINDOW_M = 7;
const DOWNSTREAM_TANGENT_WINDOW_M = 2;
const DETECTOR_TANGENT_M = 1;
const DETECTOR_BLEND_M = 5;
const MAX_DISPLACEMENT_M = 0.5;
const DOWNSTREAM_MAX_DISPLACEMENT_M = 0.75;
const DISPLACEMENT_CHECK_M = 0.2;
const EPSILON_M = 1e-6;

const planarDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function unit(x, y) {
  const norm = Math.hypot(x, y);
  requireValid(norm > 0 && Number.isFinite(norm), "Expected a finite direction for Ankeng alignment");
  return [x / norm, y / norm];
}

function smoothWeight(value) {
  const fraction = Math.max(0, Math.min(1, value));
  return fraction ** 2 * (3 - 2 * fraction);
}

function interpolate(stations, points, station) {
  if (station <= 0) return points[0];
  if (station >= stations.at(-1)) return points.at(-1);
  let first = 1;
  let last = stations.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (stations[middle] < station) first = middle + 1;
    else last = middle;
  }
  const start = stations[first - 1];
  const fraction = (station - start) / (stations[first] - start);
  return points[first - 1].map((value, axis) => value + (points[first][axis] - value) * fraction);
}

function planarStations(raw, label) {
  const stations = [0];
  for (let index = 1; index < raw.length; index++) {
    const span = planarDistance(raw[index - 1], raw[index]);
    requireValid(Number.isFinite(span) && span > 0, `Invalid alignment segment on ${label}`);
    stations.push(stations.at(-1) + span);
  }
  return stations;
}

function detectorMidpoint({ line_m: [first, last] }) {
  return first.map((value, index) => (value + last[index]) / 2);
}

function alignLane(lane, bindings) {
  const raw = lane.centerline_m;
  const stations = planarStations(raw, lane.id);
  const end = stations.at(-1);
  const rawPoint = station => interpolate(stations, raw, station);
  const detectorAnchors = bindings.map(binding => {
    const { direction_xy } = binding;
    const point = detectorMidpoint(binding);
    const index = raw.findIndex(candidate => planarDistance(candidate, point) < 1e-4);
    const magnitude = Math.hypot(...direction_xy);
    requireValid(index > 0 && index < raw.length - 1 && magnitude > 0 && Number.isFinite(magnitude),
      `Expected an anchored detector crossing on ${lane.id}`);
    const station = stations[index];
    requireValid(station > DETECTOR_BLEND_M && station < end - DETECTOR_BLEND_M,
      `The detector anchor is too close to the end of ${lane.id}`);
    return { station, point, direction: direction_xy.map(value => value / magnitude) };
  });
  const anchors = [0, end, ...detectorAnchors.map(row => row.station)];
  // End-adjacent samples retain the original seam tangents as well as positions.
  const endpointTangents = [
    Math.min(0.25, stations[1] / 2),
    end - Math.min(0.25, (end - stations.at(-2)) / 2),
  ];
  const protectedStations = [...anchors, ...endpointTangents, ...detectorAnchors.flatMap(({ station }) =>
    [station - DETECTOR_TANGENT_M, station + DETECTOR_TANGENT_M])];
  const regular = Array.from({ length: Math.ceil(end / SAMPLE_M) - 1 }, (_, index) => (index + 1) * SAMPLE_M)
    .filter(station => protectedStations.every(value => Math.abs(value - station) > EPSILON_M));
  const sampleStations = [...new Set(protectedStations), ...regular].sort((a, b) => a - b);
  const centerline_m = sampleStations.map(station => {
    const base = rawPoint(station);
    const detector = detectorAnchors.find(anchor => Math.abs(anchor.station - station) < DETECTOR_BLEND_M);
    if (detector?.station === station) return detector.point;
    const anchorDistance = Math.min(...anchors.map(value => Math.abs(value - station)));
    if (anchorDistance < EPSILON_M || endpointTangents.includes(station)) return base;

    const farBefore = rawPoint(station - HALF_WINDOW_M);
    const nearBefore = rawPoint(station - HALF_WINDOW_M / 2);
    const nearAfter = rawPoint(station + HALF_WINDOW_M / 2);
    const farAfter = rawPoint(station + HALF_WINDOW_M);
    const weight = smoothWeight(anchorDistance / HALF_WINDOW_M);
    const smoothed = base.slice(0, 2).map((coordinate, axis) => {
      const average = (farBefore[axis] + 2 * nearBefore[axis] + 3 * coordinate + 2 * nearAfter[axis] + farAfter[axis]) / 9;
      return coordinate + weight * (average - coordinate);
    });
    if (!detector) return [...smoothed, base[2]];
    const delta = station - detector.station;
    const tangentWeight = smoothWeight((DETECTOR_BLEND_M - Math.abs(delta)) / (DETECTOR_BLEND_M - DETECTOR_TANGENT_M));
    return [...smoothed.map((value, axis) => value +
      tangentWeight * (detector.point[axis] + delta * detector.direction[axis] - value)), base[2]];
  });
  // At matched source stations, both polylines are affine between the union
  // of their vertices, so the maximum planar displacement occurs at a vertex.
  let maxDisplacement = 0;
  for (const station of [...stations, ...sampleStations]) {
    maxDisplacement = Math.max(maxDisplacement, planarDistance(rawPoint(station), interpolate(sampleStations, centerline_m, station)));
  }
  requireValid(maxDisplacement <= MAX_DISPLACEMENT_M, `Local alignment moved ${lane.id} over ${MAX_DISPLACEMENT_M} m`);
  return { lane: { ...lane, centerline_m }, diagnostics: { lane_id: lane.id, max_planar_displacement_m: maxDisplacement } };
}

function squaredDistanceToLine([x, y], segments) {
  let minimum = Infinity;
  for (const { ax, ay, dx, dy, square } of segments) {
    const fraction = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / square));
    minimum = Math.min(minimum, (x - ax - fraction * dx) ** 2 + (y - ay - fraction * dy) ** 2);
  }
  return minimum;
}

function pathDisplacement(first, second) {
  function directed(from, to) {
    const spans = to.slice(1).map(([x, y], index) => {
      const [ax, ay] = to[index];
      const dx = x - ax;
      const dy = y - ay;
      return { ax, ay, dx, dy, square: dx ** 2 + dy ** 2 };
    });
    let maximum = 0;
    for (let index = 1; index < from.length; index++) {
      const [x, y] = from[index - 1];
      const dx = from[index][0] - x;
      const dy = from[index][1] - y;
      const samples = Math.max(1, Math.ceil(Math.hypot(dx, dy) / DISPLACEMENT_CHECK_M));
      for (let sample = 0; sample <= samples; sample++) {
        maximum = Math.max(maximum, squaredDistanceToLine([x + dx * sample / samples, y + dy * sample / samples], spans));
      }
    }
    return Math.sqrt(maximum);
  }
  const measured = Math.max(directed(first, second), directed(second, first));
  // Distance to the other polyline is 1-Lipschitz along each source span.
  return { measured, upperBound: measured + DISPLACEMENT_CHECK_M / 2 };
}

function alignDownstream(map, bindings) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  function channel(section) {
    const rows = [0, 1, 2].map(index => lanes.get(`ankeng-${section}-${index}`));
    requireValid(rows.every(lane => Number.isFinite(lane?.width_m) && lane.width_m > 0 && lane.width_m === rows[1]?.width_m),
      `Expected three equal-width Ankeng ${section} lanes`);
    return rows;
  }
  const afterDrop = channel("after-drop");
  const tunnel = channel("tunnel");
  const downstreamDetectors = tunnel.map(lane => bindings.find(row => row.lane_id === lane.id));
  requireValid(downstreamDetectors.every(Boolean), "Expected all three Ankeng tunnel detector lanes");
  const detectorPoints = downstreamDetectors.map(detectorMidpoint);
  const middle = afterDrop[1].centerline_m;
  const raw = [...middle, ...tunnel[1].centerline_m.slice(1)];
  const stations = planarStations(raw, "shared downstream alignment");
  const portal = stations[middle.length - 1];
  const end = stations.at(-1);
  const rawPoint = station => interpolate(stations, raw, station);
  const detectorIndex = raw.findIndex(point => planarDistance(point, detectorPoints[1]) < 1e-4);
  requireValid(detectorIndex >= middle.length && detectorIndex < raw.length - 1, "Expected an interior downstream detector anchor");
  const detectorStation = stations[detectorIndex];
  function seam(station, center, left) {
    const [nx, ny] = unit(left[0] - center[0], left[1] - center[1]);
    return { station, point: center, direction: [ny, -nx] };
  }
  const anchors = [
    seam(0, middle[0], afterDrop[0].centerline_m[0]),
    seam(portal, middle.at(-1), afterDrop[0].centerline_m.at(-1)),
    { station: detectorStation, point: raw[detectorIndex], direction: downstreamDetectors[1].direction_xy },
    seam(end, raw.at(-1), tunnel[0].centerline_m.at(-1)),
  ];
  function closestAnchor(station) {
    return anchors.reduce((closest, anchor) =>
      Math.abs(closest.station - station) <= Math.abs(anchor.station - station) ? closest : anchor);
  }
  const tangentWeight = distance => smoothWeight((DETECTOR_BLEND_M - Math.abs(distance)) / (DETECTOR_BLEND_M - DETECTOR_TANGENT_M));
  function sharedPoint(station) {
    const rawCenter = rawPoint(station);
    const anchor = closestAnchor(station);
    const delta = station - anchor.station;
    const influence = smoothWeight(Math.abs(delta) / DOWNSTREAM_HALF_WINDOW_M);
    const weight = tangentWeight(delta);
    const before = rawPoint(station - DOWNSTREAM_HALF_WINDOW_M);
    const nearBefore = rawPoint(station - DOWNSTREAM_HALF_WINDOW_M / 2);
    const nearAfter = rawPoint(station + DOWNSTREAM_HALF_WINDOW_M / 2);
    const after = rawPoint(station + DOWNSTREAM_HALF_WINDOW_M);
    return rawCenter.slice(0, 2).map((value, axis) => {
      const average = (before[axis] + 2 * nearBefore[axis] + 3 * value + 2 * nearAfter[axis] + after[axis]) / 9;
      const smoothCenter = value + influence * (average - value);
      return smoothCenter + weight * (anchor.point[axis] + delta * anchor.direction[axis] - smoothCenter);
    });
  }
  const protectedStations = anchors.flatMap(({ station }) => [station - DETECTOR_TANGENT_M, station, station + DETECTOR_TANGENT_M])
    .filter(station => station >= 0 && station <= end);
  const regularlySpaced = Array.from({ length: Math.floor(end / SAMPLE_M) }, (_, index) => (index + 1) * SAMPLE_M)
    .filter(station => protectedStations.every(value => Math.abs(value - station) > EPSILON_M));
  const grid = [...new Set(protectedStations), ...regularlySpaced].sort((a, b) => a - b);
  const frames = grid.map(station => {
    const [x, y] = sharedPoint(station);
    const before = sharedPoint(Math.max(0, station - DOWNSTREAM_TANGENT_WINDOW_M));
    const after = sharedPoint(Math.min(end, station + DOWNSTREAM_TANGENT_WINDOW_M));
    const startDirection = unit(after[0] - before[0], after[1] - before[1]);
    const anchor = closestAnchor(station);
    const weight = tangentWeight(station - anchor.station);
    const [dx, dy] = unit(...startDirection.map((value, axis) => value + weight * (anchor.direction[axis] - value)));
    return { station, x, y, z: rawPoint(station)[2], dx, dy };
  });
  function laneResult(lane, index, isTunnel) {
    const offset = (1 - index) * lane.width_m;
    const sectionFrames = frames.filter(frame => isTunnel ? frame.station >= portal : frame.station <= portal);
    const centerline_m = sectionFrames.map(({ station, x, y, z, dx, dy }) =>
      station === detectorStation ? detectorPoints[index] : [x - dy * offset, y + dx * offset, z]);
    centerline_m[0] = lane.centerline_m[0];
    centerline_m[centerline_m.length - 1] = lane.centerline_m.at(-1);
    const { measured, upperBound } = pathDisplacement(lane.centerline_m, centerline_m);
    requireValid(upperBound <= DOWNSTREAM_MAX_DISPLACEMENT_M, `Downstream alignment exceeded displacement bound on ${lane.id}`);
    return { lane: { ...lane, centerline_m }, diagnostics: { lane_id: lane.id, max_planar_displacement_m: measured,
      certified_planar_displacement_m: upperBound } };
  }
  return [...afterDrop.map((lane, index) => laneResult(lane, index, false)),
    ...tunnel.map((lane, index) => laneResult(lane, index, true))];
}

/** Smooth short-span centerline kinks for the opt-in rigid-envelope Ankeng model. */
export function smoothAnkengHeavyAlignment(map, detectorBindings) {
  const bindings = detectorBindings.flatMap(row => row.lanes);
  const diagnostics = [];
  const downstream = new Map(alignDownstream(map, bindings).map(row => [row.lane.id, row]));
  const lanes = map.lanes.map(lane => {
    if (downstream.has(lane.id)) return downstream.get(lane.id).lane;
    if (!ADJUSTED_LANES.has(lane.id)) return lane;
    const adjusted = alignLane(lane, bindings.filter(row => row.lane_id === lane.id));
    diagnostics.push(adjusted.diagnostics);
    return adjusted.lane;
  });
  requireValid(diagnostics.length === ADJUSTED_LANES.size, "Expected the Ankeng mainline and connector lanes");
  const downstreamDiagnostics = [...downstream.values()].map(row => row.diagnostics);
  const allDiagnostics = [...diagnostics, ...downstreamDiagnostics];
  return {
    map: { ...map, lanes },
    diagnostics: {
      method: "Local station-weighted alignment with fixed lane seams and directed detector anchors",
      sample_spacing_m: SAMPLE_M,
      smoothing_half_window_m: HALF_WINDOW_M,
      detector_tangent_m_each_side: DETECTOR_TANGENT_M,
      displacement_limit_m: DOWNSTREAM_MAX_DISPLACEMENT_M,
      max_planar_displacement_m: Math.max(...allDiagnostics.map(row => row.max_planar_displacement_m)),
      downstream: {
        method: "Parallel lanes offset from one smoothed center channel through the portal",
        smoothing_half_window_m: DOWNSTREAM_HALF_WINDOW_M,
        tangent_window_m: DOWNSTREAM_TANGENT_WINDOW_M,
        max_certified_planar_displacement_m: Math.max(...downstreamDiagnostics.map(row => row.certified_planar_displacement_m)),
      },
      lanes: allDiagnostics,
    },
  };
}
