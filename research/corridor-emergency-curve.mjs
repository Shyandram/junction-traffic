import { requireValid } from "./road-map.mjs";
import { createEmergencyRibbon } from "./corridor-emergency-ribbon.mjs";
import { createSurveyedStripProjection, surveyedSeamMatches } from "./corridor-surveyed-seam.mjs";

const MAX_JOINT_TURN_RAD = 0.12;
const MAX_TOTAL_TURN_RAD = 0.85;
const MIN_FORWARD_HEADING = Math.cos(0.85);
const EPS = 1e-8;
const dot = ([x, y], [u, v]) => x * u + y * v;
const horizontalDirection = ([x, y]) => {
  const length = Math.hypot(x, y);
  return [x / length, y / length];
};

function canonicalSpans(spans) {
  const aligned = [];
  for (const span of spans) {
    const prior = aligned.at(-1);
    if (prior && span.direction.every((value, axis) => Math.abs(value - prior.direction[axis]) <= EPS)) prior.end = span.end;
    else aligned.push({ ...span });
  }
  return aligned;
}

export function compileEmergencyCurve({ segment, width, start, end }, id,
    { paired = false, intrinsic: forcedIntrinsic, frame, surveyedAdjacent } = {}) {
  const spans = paired ? canonicalSpans(segment.spans) : segment.spans;
  const error = `Emergency curve ${id} needs bounded changes of heading and grade`;
  const tangents = spans.map(({ direction: [x, y, z] }) => {
    const horizontal = Math.hypot(x, y);
    requireValid(horizontal > 0 && Math.abs(z) <= 0.15, error);
    return [x / horizontal, y / horizontal];
  });
  const normals = tangents.map(([x, y]) => [-y, x]);
  const miters = [normals[0]], turns = [0];
  let maxTanHalf = 0;
  for (let i = 1; i < normals.length; i++) {
    const a = normals[i - 1], b = normals[i];
    const cosine = dot(a, b);
    const angle = Math.atan2(Math.abs(a[0] * b[1] - a[1] * b[0]), cosine);
    requireValid(angle <= MAX_JOINT_TURN_RAD, error);
    turns.push(turns.at(-1) + angle);
    miters.push([(a[0] + b[0]) / (1 + cosine), (a[1] + b[1]) / (1 + cosine)]);
    maxTanHalf = Math.max(maxTanHalf, Math.tan(angle / 2));
  }
  miters.push(normals.at(-1));
  const forward = frame?.forward ?? tangents[0];
  const monotone = tangents.every(tangent => dot(tangent, forward) >= MIN_FORWARD_HEADING) &&
    (!surveyedAdjacent || surveyedAdjacent.spans.every(span => dot(horizontalDirection(span.direction), forward) >= MIN_FORWARD_HEADING));
  const intrinsic = paired && (forcedIntrinsic ?? !monotone);
  requireValid((paired ? intrinsic || monotone : turns.at(-1) <= MAX_TOTAL_TURN_RAD) && spans.slice(1).every(span =>
    Math.abs(span.offset - start) > EPS && Math.abs(span.offset - end) > EPS),
  `${error} with interval bounds away from direction changes`);

  const origin = frame?.origin ?? spans[0].start;
  const [originX, originY] = origin;
  const projection = (x, y) => (x - originX) * forward[0] + (y - originY) * forward[1];
  const minimumForward = spans.reduce((min, span) => Math.min(min, dot(span.direction, forward)), 1);
  const halfRoad = width / 2;
  const ribbon = intrinsic && createEmergencyRibbon(spans, tangents, normals, miters, width, id);
  const offsetProjection = halfRoad * miters.reduce((max, miter) => Math.max(max, Math.abs(dot(miter, forward))), 0);
  const pieces = spans.map((span, i) => {
    const miter = miters[i], next = miters[i + 1];
    const slope = next.map((value, axis) => (value - miter[axis]) / (span.end - span.offset));
    requireValid(intrinsic || halfRoad * Math.abs(dot(slope, forward)) < minimumForward / 2, error);
    const anchor = projection(...span.start);
    const rate = dot(span.direction, forward);
    return { span, miter, slope, anchor, rate, endProjection: anchor + rate * (span.end - span.offset) };
  });

  function pieceIndex(value, endOf) {
    let left = 0, right = pieces.length - 1;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (value < endOf(pieces[middle])) right = middle;
      else left = middle + 1;
    }
    return left;
  }
  const pieceAt = (value, endOf) => pieces[pieceIndex(value, endOf)];
  const projectedEnd = row => row.endProjection;

  function pairedLateral(halfLength, halfWidth) {
    let result = halfWidth;
    for (const [index, piece] of pieces.entries()) {
      const { span, miter, slope, anchor, rate, endProjection } = piece;
      const width = halfRoad * Math.max(Math.abs(dot(miter, forward)), Math.abs(dot(miters[index + 1], forward))) +
        halfLength * dot(tangents[index], forward) + halfWidth * Math.abs(dot(normals[index], forward));
      const first = Math.max(0, pieceIndex(anchor - width, projectedEnd) - 1);
      const last = pieceIndex(endProjection + width, projectedEnd);
      for (let i = first; i <= last; i++) {
        const target = pieces[i], normal = normals[i];
        const minProjection = i === 0 ? -Infinity : target.anchor;
        const maxProjection = i === pieces.length - 1 ? Infinity : target.endProjection;
        const from = Math.max(anchor, minProjection - width);
        const until = Math.min(endProjection, maxProjection + width);
        if (from > until + EPS) continue;
        const corners = [];
        for (const value of [from, until]) {
          const distance = (value - anchor) / rate;
          const bank = miter.map((component, axis) => component + distance * slope[axis]);
          const centre = normal.map((_, axis) => span.start[axis] - target.span.start[axis] + distance * span.direction[axis]);
          for (const offset of [-halfRoad, halfRoad]) for (const x of [-halfLength, halfLength]) for (const y of [-halfWidth, halfWidth]) {
            const body = bank.map((component, axis) => offset * component + x * tangents[index][axis] + y * normals[index][axis]);
            const along = value + dot(body, forward);
            const lateral = dot(centre, normal) + dot(body, normal) - offset;
            corners.push([along, lateral]);
            if (along >= minProjection && along <= maxProjection) result = Math.max(result, Math.abs(lateral));
          }
        }
        // Station, offset and body coordinates enter separately as affine variables.
        // Their image is enclosed by the convex hull of the corners. Clip this hull
        // to the target projection band by testing the corners and edge intersections.
        for (let a = 0; a < corners.length; a++) for (let b = a + 1; b < corners.length; b++) {
          const [p, x] = corners[a], [q, y] = corners[b];
          for (const boundary of [minProjection, maxProjection]) {
            if (boundary <= Math.min(p, q) || boundary >= Math.max(p, q)) continue;
            result = Math.max(result, Math.abs(x + (boundary - p) * (y - x) / (q - p)));
          }
        }
      }
    }
    return result;
  }

  const envelopes = new Map();
  function extent({ length, width: bodyWidth }) {
    const key = `${length}/${bodyWidth}`;
    const cached = envelopes.get(key);
    if (cached) return cached;
    if (ribbon) {
      const bounds = ribbon.extent({ length, width: bodyWidth });
      envelopes.set(key, bounds);
      return bounds;
    }
    // Project every material point onto the same fixed horizontal axis. Its station on the
    // unshifted centreline cannot be farther away than radius station metres.
    const radius = (Math.hypot(length, bodyWidth) / 2 + offsetProjection) / minimumForward;
    let angle = 0;
    for (let i = 0, j = 0; i < spans.length; i++) {
      while (j + 1 < spans.length && spans[j + 1].offset - spans[i].end <= radius + EPS) j++;
      angle = Math.max(angle, turns[j] - turns[i]);
    }
    // Bound the body point in the normal at that station. Account for rotation of the
    // rectangle, the centreline's lateral excursion and the mitred centre offset.
    const lateral = paired ? pairedLateral(length / 2, bodyWidth / 2) :
      bodyWidth / 2 + (length / 2 + radius + halfRoad * maxTanHalf) * Math.sin(angle) + halfRoad * (1 - Math.cos(angle));
    const result = { radius, lateral };
    envelopes.set(key, result);
    return result;
  }

  function shift(pose, offset, lateralVelocity) {
    const s = pose.s_m;
    const { span, miter, slope } = pieceAt(s, row => row.span.end);
    const speed = Math.hypot(...pose.velocity_mps);
    for (let axis = 0; axis < 2; axis++) {
      const shift = miter[axis] + (s - span.offset) * slope[axis];
      pose.position_m[axis] += shift * offset;
      pose.velocity_mps[axis] += shift * lateralVelocity + offset * slope[axis] * speed;
    }
  }

  function atProjection(value) {
    const index = pieceIndex(value, projectedEnd);
    const { span, anchor, rate } = pieces[index];
    const distance = (value - anchor) / rate;
    const [dx, dy, dz] = span.direction;
    return { rate: dot(tangents[index], forward), direction: tangents[index], normal: normals[index],
      point: [span.start[0] + dx * distance, span.start[1] + dy * distance],
      height: span.start[2] + dz * distance, grade: dz / rate };
  }

  function stationAtProjection(value) {
    const { span, anchor, rate } = pieceAt(value, projectedEnd);
    return span.offset + (value - anchor) / rate;
  }

  function projectStation(s) {
    const { span, anchor, rate } = pieceAt(s, row => row.span.end);
    return anchor + (s - span.offset) * rate;
  }

  function obstacleInterval({ x, y, ux, uy, halfLength, halfWidth }) {
    const center = projection(x, y);
    const radius = halfLength * Math.abs(dot([ux, uy], forward)) + halfWidth * Math.abs(dot([-uy, ux], forward));
    const clamp = value => Math.max(0, Math.min(segment.length, stationAtProjection(value)));
    return { from: clamp(center - radius), until: clamp(center + radius) };
  }

  const cornerExtension = halfRoad * maxTanHalf;
  return { extent, shift, obstacleInterval: ribbon ? ribbon.obstacleInterval : obstacleInterval, cornerExtension, spans, intrinsic,
    ...(ribbon && { chart: ribbon.chart }),
    frame: { origin, forward },
    contiguousRunout: intrinsic ? 2 * cornerExtension / Math.min(...spans.map(span => Math.hypot(...span.direction.slice(0, 2)))) :
      (2 * offsetProjection + 2 * cornerExtension) / minimumForward,
    projectStation, atProjection, stationAtProjection, projectedJoins: pieces.slice(0, -1).map(projectedEnd) };
}

function commonProjection(mainCurve, curve, projections, visit) {
  const joins = [...new Set([...projections, ...mainCurve.projectedJoins, ...curve.projectedJoins])].sort((a, b) => a - b);
  let minScale = Infinity, maxScale = -Infinity, minShift = Infinity, maxShift = -Infinity;
  for (const [index, from] of joins.slice(0, -1).entries()) {
    const to = joins[index + 1];
    const a = mainCurve.atProjection(from), b = curve.atProjection(from);
    const scale = b.rate / a.rate;
    minScale = Math.min(minScale, scale);
    maxScale = Math.max(maxScale, scale);
    for (const along of [0, to - from]) {
      const gap = a.point.map((value, axis) => value - b.point[axis] +
        along * (a.direction[axis] / a.rate - b.direction[axis] / b.rate));
      const shift = dot(gap, b.normal);
      minShift = Math.min(minShift, shift);
      maxShift = Math.max(maxShift, shift);
      visit?.(from, to, scale, shift, a.height - b.height + along * (a.grade - b.grade));
    }
  }
  return {
    toAdjacent: station => curve.stationAtProjection(mainCurve.projectStation(station)),
    toSource: station => mainCurve.stationAtProjection(curve.projectStation(station)),
    lateralRange: (min, max) => [Math.min(min * minScale, min * maxScale) + minShift,
      Math.max(max * minScale, max * maxScale) + maxShift],
  };
}

// A shared longitudinal axis supports independently surveyed vertices with no exact point pairing.
export function compileSurveyedEmergencyCurve(source, adjacent, id, tolerance) {
  const main = source.curve;
  if (main.intrinsic) {
    const curve = compileEmergencyCurve({ ...adjacent, start: 0, end: adjacent.segment.length }, id, { paired: true, intrinsic: true });
    const a = main.chart, b = curve.chart;
    const [dx, dy] = horizontalDirection(main.spans[0].direction);
    const side = Math.sign(dot(main.spans[0].start.map((v, index) => curve.spans[0].start[index] - v), [-dy, dx]));
    const across = side * (source.width + adjacent.width) / 2;
    requireValid(side !== 0 && surveyedSeamMatches(a.edge(side * source.width / 2), b.edge(-side * adjacent.width / 2), tolerance),
      `Surveyed emergency passage ${id} has a discontinuous seam or differing road levels`);
    const corresponding = (from, to, fromLength, toLength, offset) => station => {
      if (station <= 0) return 0;
      if (station >= fromLength) return toLength;
      const found = to.stationAt(from.point(station, offset));
      if (found !== undefined) return found;
      // A surveyed end cap can differ by up to the declared tolerance.
      if (station <= tolerance + EPS) return 0;
      if (fromLength - station <= tolerance + EPS) return toLength;
      requireValid(false, `Surveyed emergency passage ${id} lacks a nearby adjacent station`);
    };
    const toAdjacent = corresponding(a, b, source.segment.length, adjacent.segment.length, across);
    const toSource = corresponding(b, a, adjacent.segment.length, source.segment.length, -across);
    return { ...adjacent, curve, across, outerPadding: tolerance,
      start: toAdjacent(source.start), end: toAdjacent(source.end), projection: {
        toAdjacent, toSource,
        toAdjacentBounds: createSurveyedStripProjection(a, b, Math.max(1.5 * adjacent.width, Math.abs(across) + source.width / 2 + tolerance)),
        toSourceBounds: createSurveyedStripProjection(b, a, Math.max(1.5 * source.width, Math.abs(across) + adjacent.width / 2 + tolerance)),
      } };
  }
  const curve = compileEmergencyCurve({ ...adjacent, start: 0, end: adjacent.segment.length }, id,
    { paired: true, intrinsic: false, frame: main.frame });
  const lower = main.projectStation(source.start), upper = main.projectStation(source.end);
  const adjacentStart = curve.projectStation(0), adjacentEnd = curve.projectStation(adjacent.segment.length);
  requireValid(lower >= adjacentStart - EPS && upper <= adjacentEnd + EPS,
    `Surveyed emergency passage ${id} lacks full adjacent coverage`);
  const a = main.atProjection(lower), b = curve.atProjection(lower);
  const side = Math.sign(dot(b.point.map((value, axis) => value - a.point[axis]), a.normal));
  const across = side * (source.width + adjacent.width) / 2;
  const sourceEdge = side * source.width / 2;
  const adjacentInner = -side * adjacent.width / 2;
  let outerPadding = 0;
  const projection = commonProjection(main, curve, [0, lower, upper, adjacentStart, adjacentEnd, main.projectStation(source.segment.length)],
    (from, to, scale, shift, heightError) => {
      if (from < lower || to > upper) return;
      requireValid(side !== 0 && Math.abs(heightError) <= 0.05 + EPS &&
        Math.abs(scale * sourceEdge + shift - adjacentInner) <= tolerance + EPS,
      `Surveyed emergency passage ${id} has a discontinuous seam or differing road levels`);
      const outerEdge = (-adjacentInner - shift) / scale;
      outerPadding = Math.max(outerPadding, side * outerEdge - (source.width / 2 + adjacent.width));
    });
  return { ...adjacent, curve, across, outerPadding, projection,
    start: curve.stationAtProjection(lower), end: curve.stationAtProjection(upper) };
}

export function compileParallelEmergencyCurve(source, adjacent, id) {
  const error = `Expected aligned same-level adjacent lanes in emergency passage: ${id}`;
  const main = source.curve.spans, side = canonicalSpans(adjacent.segment.spans);
  requireValid(main.length === side.length && main.every((span, index) => {
    const heading = horizontalDirection(side[index].direction);
    return horizontalDirection(span.direction).every((component, axis) => Math.abs(component - heading[axis]) <= EPS);
  }), error);
  const [dx, dy] = horizontalDirection(main[0].direction);
  const across = dot(side[0].start.map((value, axis) => value - main[0].start[axis]), [-dy, dx]);
  requireValid(Math.abs(Math.abs(across) - (source.width + adjacent.width) / 2) <= EPS, error);
  const last = spans => {
    const { start, direction, offset, end } = spans.at(-1);
    return start.map((value, axis) => value + direction[axis] * (end - offset));
  };
  const anchors = [...main.map(span => [span.offset, span.start]), [source.segment.length, last(main)]];
  const points = [...side.map(span => span.start), last(side)];
  // Matching XY miters and vertex elevations put both sloped spans on shared cross-sections.
  requireValid(anchors.every(([s_m, position], index) => {
    const pose = { s_m, position_m: [...position], velocity_mps: [0, 0, 0] };
    source.curve.shift(pose, across, 0);
    return pose.position_m.every((value, axis) => Math.abs(value - points[index][axis]) <= EPS);
  }), error);

  const correspondingStation = (from, to) => station => {
    let first = 0, last = from.length - 1;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (station < from[middle].end) last = middle;
      else first = middle + 1;
    }
    const a = from[first], b = to[first];
    return b.offset + (station - a.offset) * (b.end - b.offset) / (a.end - a.offset);
  };
  const toAdjacent = correspondingStation(main, side), toSource = correspondingStation(side, main);
  const start = toAdjacent(source.start), end = toAdjacent(source.end);
  const curve = compileEmergencyCurve({ ...adjacent, start, end }, id, { paired: true, intrinsic: source.curve.intrinsic });
  if (curve.intrinsic) {
    return { ...adjacent, start, end, across, curve, projection: {
      toAdjacent, toSource, lateralRange: (min, max) => [min - across, max - across],
    } };
  }

  // Both lane clocks use the same horizontal projection. At a fixed projection, lateral
  // coordinates differ by an affine map. Its scale is constant and its intercept linear
  // between joins of either lane. Bound both, including the limits on either side of joins.
  const mainCurve = source.curve;
  const endProjection = Math.max(mainCurve.projectStation(source.segment.length), curve.projectStation(adjacent.segment.length));
  return { ...adjacent, start, end, across, curve, projection: commonProjection(mainCurve, curve, [0, endProjection]) };
}
