// Planar polyline helpers in the shared ENU frame (x east, y north, metres).

export function polylineLength(points) {
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1]);
  }
  return length;
}

/**
 * Project a point onto a polyline.
 * Returns { s, d, distance, heading } where s is the arc length of the foot point
 * (may be < 0 or > length when the point lies beyond an end), d is the signed lateral
 * offset (left of travel is positive), and heading is the segment direction in radians.
 */
export function project(points, [x, y]) {
  let best = null;
  let offset = 0;
  const last = points.length - 2;
  for (let index = 0; index <= last; index++) {
    const [ax, ay] = points[index];
    const [bx, by] = points[index + 1];
    const dx = bx - ax, dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    let t = ((x - ax) * dx + (y - ay) * dy) / (length * length);
    // Allow extrapolation only past the first and last vertex.
    if (index > 0) t = Math.max(t, 0);
    if (index < last) t = Math.min(t, 1);
    const fx = ax + t * dx, fy = ay + t * dy;
    const distance = Math.hypot(x - fx, y - fy);
    if (!best || distance < best.distance) {
      const d = (dx * (y - ay) - dy * (x - ax)) / length;
      best = { s: offset + t * length, d, distance, heading: Math.atan2(dy, dx) };
    }
    offset += length;
  }
  return best;
}

export function pointAt(points, s) {
  let offset = 0;
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1];
    const [bx, by] = points[index];
    const length = Math.hypot(bx - ax, by - ay);
    if (offset + length >= s || index === points.length - 1) {
      const t = length === 0 ? 0 : Math.min(Math.max((s - offset) / length, 0), 1);
      return { point: [ax + t * (bx - ax), ay + t * (by - ay)], heading: Math.atan2(by - ay, bx - ax) };
    }
    offset += length;
  }
  return { point: [...points[0]], heading: 0 };
}

export const angleDifference = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** SUMO angle (degrees, 0 = north, clockwise) → ENU heading in radians (0 = east, counter-clockwise). */
export const sumoAngleToHeading = degrees => (90 - degrees) * Math.PI / 180;
