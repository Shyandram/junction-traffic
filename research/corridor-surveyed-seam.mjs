const EPS = 1e-8;
const HEIGHT_TOLERANCE_M = 0.05;
const dot = ([x, y], [a, b]) => x * a + y * b;
const cross = ([x, y], [a, b]) => x * b - y * a;
const sub = (a, b) => a.map((value, axis) => value - b[axis]);
const interpolate = (a, b, t) => a.map((value, axis) => value + t * (b[axis] - value));

function nearInterval(point, start, end, tolerance) {
  const delta = sub(start, point), step = sub(end, start);
  const size = dot(step, step);
  const center = -dot(delta, step) / size;
  const nearest = delta.map((value, axis) => value + center * step[axis]);
  const allowance = tolerance ** 2 - dot(nearest, nearest);
  if (allowance < -EPS) return null;
  const reach = Math.sqrt(Math.max(0, allowance) / size);
  let from = Math.max(0, center - reach), until = Math.min(1, center + reach);
  if (Math.abs(step[2]) <= EPS) {
    if (Math.abs(delta[2]) > HEIGHT_TOLERANCE_M + EPS) return null;
  } else {
    const a = (-HEIGHT_TOLERANCE_M - delta[2]) / step[2], b = (HEIGHT_TOLERANCE_M - delta[2]) / step[2];
    from = Math.max(from, Math.min(a, b));
    until = Math.min(until, Math.max(a, b));
  }
  return from <= until + EPS ? [from, until] : null;
}

// In each ordered pair of spans the allowed parameter region is convex.
// Reachable edges certify a continuous, monotone match across the entire seam.
export function surveyedSeamMatches(source, adjacent, tolerance) {
  const permitted = tolerance + EPS;
  if ([0, -1].some(index => {
    const [x, y, z] = sub(source.at(index), adjacent.at(index));
    return Math.hypot(x, y) > permitted || Math.abs(z) > HEIGHT_TOLERANCE_M + EPS;
  })) return false;
  const top = new Array(source.length - 1).fill(null);
  let left;
  for (let j = 0; j < adjacent.length - 1; j++) {
    left = j === 0 ? [0, 0] : null;
    for (let i = 0; i < source.length - 1; i++) {
      const bottom = top[i];
      const right = nearInterval(source[i + 1], adjacent[j], adjacent[j + 1], permitted);
      const above = nearInterval(adjacent[j + 1], source[i], source[i + 1], permitted);
      function reachable(free, minimum) {
        if (!free || minimum > free[1] + EPS) return null;
        return [Math.max(free[0], minimum), free[1]];
      }
      top[i] = reachable(above, left ? 0 : bottom?.[0] ?? Infinity);
      left = reachable(right, bottom ? 0 : left?.[0] ?? Infinity);
    }
  }
  return (left?.[1] ?? 0) >= 1 - EPS || (top.at(-1)?.[1] ?? 0) >= 1 - EPS;
}

function bounds(points) {
  return [Math.min(...points.map(row => row[0])), Math.min(...points.map(row => row[1])),
    Math.max(...points.map(row => row[0])), Math.max(...points.map(row => row[1]))];
}

function clip(polygon, target) {
  for (const [index, a] of target.entries()) {
    if (!polygon.length) break;
    const axis = sub(target[(index + 1) % target.length], a);
    const next = [];
    let previous = polygon.at(-1), oldDistance = cross(axis, sub(previous, a));
    for (const point of polygon) {
      const distance = cross(axis, sub(point, a));
      if ((oldDistance >= -EPS) !== (distance >= -EPS)) {
        next.push(interpolate(previous, point, (-EPS - oldDistance) / (distance - oldDistance)));
      }
      if (distance >= -EPS) next.push(point);
      previous = point;
      oldDistance = distance;
    }
    polygon = next;
  }
  return polygon;
}

export function createSurveyedStripProjection(from, to, halfWidth) {
  to.validateWidth(halfWidth);
  const targetCells = to.pieces.map(piece => {
    const polygon = piece.polygon(piece.start, piece.end, -halfWidth, halfWidth);
    return { piece, polygon, box: bounds(polygon) };
  });
  return (start, end, min, max) => {
    from.validateWidth(Math.max(Math.abs(min), Math.abs(max)));
    let fromStation = Infinity, untilStation = -Infinity, minAcross = Infinity, maxAcross = -Infinity;
    for (const piece of from.pieces) {
      const begin = Math.max(start, piece.start), finish = Math.min(end, piece.end);
      if (begin >= finish) continue;
      const shape = piece.polygon(begin, finish, min, max);
      const [x0, y0, x1, y1] = bounds(shape);
      for (const { piece: target, polygon, box: [a, b, c, d] } of targetCells) {
        if (x0 > c + EPS || a > x1 + EPS || y0 > d + EPS || b > y1 + EPS) continue;
        for (const point of clip(shape, polygon)) {
          const { station, across } = target.coordinates(point);
          fromStation = Math.min(fromStation, station);
          untilStation = Math.max(untilStation, station);
          minAcross = Math.min(minAcross, across);
          maxAcross = Math.max(maxAcross, across);
        }
      }
    }
    return fromStation <= untilStation ? { from: fromStation, until: untilStation, min: minAcross, max: maxAcross } : null;
  };
}
