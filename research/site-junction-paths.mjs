// Tangent-continuous junction movement paths (junction swept-path design, plan 1). The path starts at the incoming lane end
// with that lane's heading and ends at the outgoing lane start with its heading. Lane ends are not moved here (the importer
// moves them first, site-stop-clearance.mjs), so a turn can be tighter than a vehicle can steer; the caller lists those by class.
import { filletConnector } from "./freeway-interchange-geometry.mjs";

const MAX_HEADING_STEP = 3 * Math.PI / 180; // sampling resolution of a curve, not a model value
const MAX_CHORD_M = 1;
const MAX_CHORD_STEP = 2 * MAX_HEADING_STEP + 1e-9; // between neighbouring chords, and between a chord and the lane it joins
const STRAIGHT_RAD = 1e-3; // tangents this close to the chord: the two-point path is already continuous
const BEZIER_SAMPLES = 400;
const U_TURN_RAD = 2.5; // no other turn is sharper (site-osm)
const MAX_BISECTIONS = 30; // of one Bezier sample interval, where the curve turns faster than the samples see
const MIN_SEGMENT_M = 1e-6; // below this two vertices are one point: a shorter chord's heading is rounding noise

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const cross = (ax, ay, bx, by) => ax * by - ay * bx;

// The radius of the arc of fillet(), or null where there is none.
function filletRadius(a, h0, b, h1, turn) {
  const det = Math.sin(turn);
  if (Math.abs(det) < 1e-6 || Math.abs(turn) > Math.PI - 1e-3) return null;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const d0 = cross(dx, dy, Math.cos(h1), Math.sin(h1)) / det;
  const d1 = cross(Math.cos(h0), Math.sin(h0), dx, dy) / det;
  return d0 > 1e-6 && d1 > 1e-6 ? Math.min(d0, d1) / Math.tan(Math.abs(turn) / 2) : null;
}

// One circular arc tangent to both ends plus a straight remainder on the longer side.
function fillet(id, a, h0, b, h1) {
  const turn = wrap(h1 - h0), radius = filletRadius(a, h0, b, h1, turn);
  if (radius === null) return null;
  const { a_m: lead } = filletConnector(id, { x: a[0], y: a[1], z: 0, heading_rad: h0 }, { x: b[0], y: b[1], heading_rad: h1 },
    { radius_m: radius, spiral_length_m: 0, turn: turn > 0 ? "left" : "right" });
  const sign = Math.sign(turn);
  const start = [a[0] + lead * Math.cos(h0), a[1] + lead * Math.sin(h0)];
  const centre = [start[0] - sign * radius * Math.sin(h0), start[1] + sign * radius * Math.cos(h0)];
  const steps = Math.ceil(Math.abs(turn) / MAX_HEADING_STEP);
  const points = [[a[0], a[1]]];
  for (let i = 0; i <= steps; i++) {
    const heading = h0 + turn * i / steps;
    points.push([centre[0] + sign * radius * Math.sin(heading), centre[1] - sign * radius * Math.cos(heading)]);
  }
  points.push([b[0], b[1]]);
  return { points, radius };
}

// The turn at every vertex of the polyline, the two lane joins included: points.length values.
function chordSteps(points, h0, h1) {
  const headings = [h0, ...points.slice(1).map((point, i) => Math.atan2(point[1] - points[i][1], point[0] - points[i][0])), h1];
  return headings.slice(1).map((heading, i) => Math.abs(wrap(heading - headings[i])));
}

// |wrap(angle)| for a comparison with MAX_HEADING_STEP only: away from that limit (by far more than wrap rounds) the angle itself will do.
function sizeOf(angle) {
  const size = Math.abs(angle);
  return size < 3 && Math.abs(size - MAX_HEADING_STEP) > 1e-9 ? size : Math.abs(wrap(angle));
}

// What the powers of a curve parameter come to in at(), first() and second() below: [at x4, first x3, second x2].
const powersAt = t => [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3, 3 * (1 - t) ** 2, 6 * (1 - t) * t, 3 * t ** 2, 6 * (1 - t), 6 * t];
const SAMPLE_POWERS = Array.from({ length: BEZIER_SAMPLES + 1 }, (_, i) => powersAt(i / BEZIER_SAMPLES));
// The order in which samples are looked at for one that is too tight: 0, 200, 400, 100, 300, 50, ...
const PROBES = [...new Set([400, 200, 100, 50, 25, 5, 1].flatMap(step => Array.from({ length: BEZIER_SAMPLES / step + 1 }, (_, i) => i * step)))];

// Cubic Bezier with tangent handles of a third of the chord (two thirds for a U-turn): lane shifts and tangents that do not
// meet ahead. below: the caller only asks whether the radius is under this one; { radius } comes back as soon as it is, without points.
// cusps: with `below`, whether a cusp (null) must still be told from a tight curve.
function bezier(a, h0, b, h1, handles = 1, below, cusps = true) {
  const handle = Math.hypot(b[0] - a[0], b[1] - a[1]) * handles / 3;
  const control = [a, [a[0] + handle * Math.cos(h0), a[1] + handle * Math.sin(h0)],
    [b[0] - handle * Math.cos(h1), b[1] - handle * Math.sin(h1)], b];
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = control;
  const x10 = x1 - x0, y10 = y1 - y0, x21 = x2 - x1, y21 = y2 - y1, x32 = x3 - x2, y32 = y3 - y2;
  const xa = x2 - 2 * x1 + x0, ya = y2 - 2 * y1 + y0, xb = x3 - 2 * x2 + x1, yb = y3 - 2 * y2 + y1;
  const vertexOf = p => [p[0] * x0 + p[1] * x1 + p[2] * x2 + p[3] * x3, p[0] * y0 + p[1] * y1 + p[2] * y2 + p[3] * y3];
  const vertex = t => vertexOf(powersAt(t));
  const kept = [0]; // curve parameters of the path's vertices
  let curvature = 0, heading = h0, previous = [a[0], a[1]];
  // The curve at one parameter: its derivative and, until `curvature` has it, how sharply it turns. dx, dy: of the last one asked for.
  let dx, dy;
  const measure = p => { // false at a cusp
    dx = p[4] * x10 + p[5] * x21 + p[6] * x32;
    dy = p[4] * y10 + p[5] * y21 + p[6] * y32;
    const speed = Math.hypot(dx, dy);
    if (speed < 1e-6) return false;
    const bend = Math.abs(cross(dx, dy, p[7] * xa + p[8] * xb, p[7] * ya + p[8] * yb));
    // speed ** 3 is dear: worked out only where the curvature could be the largest so far
    if (!(bend / (speed * speed * speed) < curvature * (1 - 1e-9))) curvature = Math.max(curvature, bend / speed ** 3);
    return true;
  };
  if (below !== undefined) {
    // The derivative is a mean of these three vectors: where all point along the chord by more than a cusp's speed, there is none.
    const long = Math.hypot(x3 - x0, y3 - y0), ahead = (x, y) => x * (x3 - x0) + y * (y3 - y0) > 1e-3 * long;
    if (!cusps || long > 0 && ahead(x10, y10) && ahead(x21, y21) && ahead(x32, y32)) {
      for (const i of PROBES) if (measure(SAMPLE_POWERS[i]) && 1 / curvature < below) return { radius: 1 / curvature };
      curvature = 0;
    }
  }
  const sample = (t, p, tangent) => {
    if (!measure(p)) return false;
    const point = vertexOf(p);
    if (t < 1) {
      const chord = Math.hypot(point[0] - previous[0], point[1] - previous[1]);
      if (chord >= MAX_CHORD_M || sizeOf(tangent - heading) >= MAX_HEADING_STEP) {
        kept.push(t);
        previous = point;
        heading = tangent;
      }
    }
    return true;
  };
  const tangentOf = p => Math.atan2(p[4] * y10 + p[5] * y21 + p[6] * y32, p[4] * x10 + p[5] * x21 + p[6] * x32);
  // Samples (t0, t1]; near a cusp the tangent turns within one interval, so halve until it does not. from, to: the tangents there.
  const walk = (t0, from, t1, p, to, depth) => {
    if (depth < MAX_BISECTIONS && sizeOf(to - from) > MAX_HEADING_STEP) {
      const middle = (t0 + t1) / 2, q = powersAt(middle), between = tangentOf(q);
      return walk(t0, from, middle, q, between, depth + 1) && walk(middle, between, t1, p, to, depth + 1);
    }
    return sample(t1, p, to);
  };
  let from = tangentOf(SAMPLE_POWERS[0]);
  if (!sample(0, SAMPLE_POWERS[0], from)) return null;
  for (let i = 1; i <= BEZIER_SAMPLES; i++) {
    const to = tangentOf(SAMPLE_POWERS[i]);
    if (!walk((i - 1) / BEZIER_SAMPLES, from, i / BEZIER_SAMPLES, SAMPLE_POWERS[i], to, 0)) return null;
    from = to;
  }
  kept.push(1);
  // Each interval may turn by up to two sampling steps, so two neighbouring chords can differ by more: halve those.
  for (let pass = 0; pass < MAX_BISECTIONS; pass++) {
    const wide = new Set(); // intervals next to a vertex that turns too far
    chordSteps(kept.map(vertex), h0, h1).forEach((step, i) => {
      if (step > MAX_CHORD_STEP) wide.add(Math.max(0, i - 1)).add(Math.min(kept.length - 2, i));
    });
    if (!wide.size) break;
    for (const i of [...wide].sort((x, y) => y - x)) { // from the far end, so earlier indices stay valid
      const middle = (kept[i] + kept[i + 1]) / 2;
      if (!measure(powersAt(middle))) return null;
      kept.splice(i + 1, 0, middle);
    }
  }
  return curvature > 0 ? { points: below === undefined ? kept.map(vertex) : undefined, radius: 1 / curvature } : null;
}

// A U-turn (only through a merged junction): straight until the two lane ends are level, then close to a half circle. One
// Bezier over ends that are not level, or with short handles, is a hairpin of a few decimetres radius.
function uTurn(a, h0, b, h1, below) {
  const ahead = (b[0] - a[0]) * Math.cos(h0) + (b[1] - a[1]) * Math.sin(h0);
  const from = ahead > 0 ? [a[0] + ahead * Math.cos(h0), a[1] + ahead * Math.sin(h0)] : a;
  const to = ahead < 0 ? [b[0] + ahead * Math.cos(h1), b[1] + ahead * Math.sin(h1)] : b;
  const turn = bezier(from, h0, to, h1, 2, below);
  return below !== undefined ? turn : turn && { radius: turn.radius, points: [...(ahead > 0 ? [[a[0], a[1]]] : []), ...turn.points,
    ...(ahead < 0 ? [[b[0], b[1]]] : [])] };
}

// The tightest curve every car path should allow: what AASHTO's passenger car (design vehicle P) can follow. TxDOT Roadway
// Design Manual Table 4-1 (txdot.gov, chapter 4.3.3): centreline turning radius 21.0 ft (6.40 m), the path of the front axle's
// middle. The car's wheelbase 11 ft, length 19 ft and rear overhang 5 ft are the Green Book's (2011 Table 2-2). Our paths are followed by the body's middle, 4.5 ft ahead of the rear axle: there the radius is 5.62 m.
export const CAR_TURN_M = Math.hypot(Math.sqrt((21 * 0.3048) ** 2 - (11 * 0.3048) ** 2), 4.5 * 0.3048);

// Vertex list without the coincident points that a zero-length lead or remainder of a fillet leaves. A curve's own vertices
// stay however small its radius is: dropping them would turn the curve into a chord.
function distinct(all) {
  const end = all.at(-1), apart = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) > MIN_SEGMENT_M;
  const points = [all[0]];
  for (const point of all.slice(1, -1)) if (apart(point, points.at(-1)) && apart(point, end)) points.push(point);
  points.push(end);
  return points;
}

// How far the path turns the other way than from h0 to h1 (radians): a right turn's swing to the left. 0 where the two lanes make
// no turn (TURN_RAD, what site-osm takes as one), since a lane shift has to swing both ways.
export const TURN_RAD = 0.6;
export function counterTurn(path, h0, h1) {
  const net = wrap(h1 - h0);
  if (Math.abs(net) <= TURN_RAD) return 0;
  const headings = [h0, ...path.slice(1).map((point, i) => Math.atan2(point[1] - path[i][1], point[0] - path[i][0])), h1];
  return headings.slice(1).reduce((sum, heading, i) => sum + Math.max(0, -Math.sign(net) * wrap(heading - headings[i])), 0);
}

// { kink_rad } when the polyline, or either lane join, turns by more than two sampling steps at one vertex; {} otherwise.
function kink(path, h0, h1) {
  const step = Math.max(...chordSteps(path, h0, h1));
  return step > MAX_CHORD_STEP ? { kink_rad: step } : {};
}

// Arc, straight, arc at one radius (Dubins, the four forms with a straight middle), for ends a fillet cannot join at
// CAR_TURN_M: offset or skewed ones, where the path first swings the other way or starts its turn late. The curve steps from
// none to 1/radius at each join, as the fillet's does. A path that turns more than the change of heading and one swing back
// and forth of DUBINS_SWING is a loop, not a turn (ASSUMED). -> shortest first, { length, points() }.
const DUBINS_SWING = Math.PI / 2;
export function dubins(a, h0, b, h1, radius) {
  const mod = angle => { const m = angle - 2 * Math.PI * Math.floor(angle / (2 * Math.PI)); return m > 2 * Math.PI - 1e-6 ? 0 : m; };
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) / radius, line = Math.atan2(dy, dx);
  const alpha = mod(h0 - line), beta = mod(h1 - line);
  const sa = Math.sin(alpha), ca = Math.cos(alpha), sb = Math.sin(beta), cb = Math.cos(beta), cab = Math.cos(alpha - beta);
  const found = [];
  const add = (first, last, squared, angles) => {
    if (!(squared >= 0)) return;
    const straight = Math.sqrt(squared), [t, q] = angles(straight).map(mod);
    if (t + q <= Math.abs(wrap(h1 - h0)) + DUBINS_SWING + 1e-6) found.push({ length: (t + straight + q) * radius, points: () => trace([[first, t], [0, straight], [last, q]]) });
  };
  const trace = parts => {
    let [x, y] = a, heading = h0;
    const points = [[x, y]];
    for (const [side, amount] of parts) {
      const steps = Math.ceil(side ? amount / MAX_HEADING_STEP : amount * radius / MAX_CHORD_M);
      for (let i = 0; i < steps; i++) {
        const turn = side * amount / steps, chord = side ? 2 * radius * Math.sin(amount / steps / 2) : amount * radius / steps;
        x += chord * Math.cos(heading + turn / 2);
        y += chord * Math.sin(heading + turn / 2);
        heading += turn;
        points.push([x, y]);
      }
    }
    points[points.length - 1] = [b[0], b[1]];
    return points;
  };
  add(1, 1, 2 + d * d - 2 * cab + 2 * d * (sa - sb), () => { const k = Math.atan2(cb - ca, d + sa - sb); return [k - alpha, beta - k]; });
  add(-1, -1, 2 + d * d - 2 * cab + 2 * d * (sb - sa), () => { const k = Math.atan2(ca - cb, d - sa + sb); return [alpha - k, k - beta]; });
  add(1, -1, d * d - 2 + 2 * cab + 2 * d * (sa + sb), p => { const k = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p); return [k - alpha, k - beta]; });
  add(-1, 1, d * d - 2 + 2 * cab - 2 * d * (sa + sb), p => { const k = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p); return [alpha - k, beta - k]; });
  return found.sort((x, y) => x.length - y.length);
}
const DUBINS_RADII = [1.6, 1.25, 1]; // of CAR_TURN_M, the widest that fits: a search order, not model values

const straightOn = (a, h0, b, h1) => {
  const chord = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return Math.abs(wrap(h0 - chord)) < STRAIGHT_RAD && Math.abs(wrap(h1 - chord)) < STRAIGHT_RAD;
};

// Whether junctionPath(...) with the same ends and `fits` has a min_radius_m under DESIGN_LIMIT_M, without the path: the search for
// where to put a lane end asks it of thousands of ends that are then not used.
export const DESIGN_LIMIT_M = CAR_TURN_M - 1e-3;
export function belowDesignVehicle(a, h0, b, h1, fits) {
  if (straightOn(a, h0, b, h1)) return false;
  let radius;
  if (Math.abs(wrap(h1 - h0)) > U_TURN_RAD) radius = uTurn(a, h0, b, h1, DESIGN_LIMIT_M)?.radius;
  else {
    const arc = filletRadius(a, h0, b, h1, wrap(h1 - h0));
    if (arc !== null && arc >= DESIGN_LIMIT_M) return false;
    // With an arc under the limit a cusp of the other curve changes nothing: the arc is then the path.
    radius = bezier(a, h0, b, h1, 1, DESIGN_LIMIT_M, arc === null)?.radius ?? arc ?? undefined;
  }
  if (radius === undefined || radius >= DESIGN_LIMIT_M) return false;
  // Arcs of DUBINS_RADII are all at least CAR_TURN_M: the first that fits will do.
  return !(fits && DUBINS_RADII.some(times => dubins(a, h0, b, h1, times * CAR_TURN_M).some(candidate => fits(candidate.points()))));
}

// a, b are [x, y, z]; h0, h1 the lane headings there. min_radius_m is null for a straight path. kink_rad is present only
// where no tangent-continuous path was built. fits(points): whether a car following them stays where it may drive
// (site-stop-clearance.mjs); given it, a path a car cannot follow gives way to arcs and a straight that it can.
export function junctionPath(id, a, h0, b, h1, fits) {
  if (straightOn(a, h0, b, h1)) return { path_m: [a, b], min_radius_m: null };
  const candidates = (Math.abs(wrap(h1 - h0)) > U_TURN_RAD ? [uTurn(a, h0, b, h1)]
    : [fillet(id, a, h0, b, h1), bezier(a, h0, b, h1)]).filter(Boolean);
  let best = candidates.reduce((kept, next) => !kept || next.radius > kept.radius ? next : kept, null);
  if (fits && !(best?.radius >= DESIGN_LIMIT_M)) {
    // The widest that fits and does not swing out; where every one does, the one that swings least.
    let chosen;
    search: for (const times of DUBINS_RADII) {
      for (const candidate of dubins(a, h0, b, h1, times * CAR_TURN_M)) {
        const points = candidate.points();
        if (!fits(points)) continue;
        const against = counterTurn(points, h0, h1);
        if (!chosen || against < chosen.against - 1e-6) chosen = { points, radius: times * CAR_TURN_M, against };
        if (against <= MAX_CHORD_STEP) break search;
      }
    }
    best = chosen ?? best;
  }
  if (!best) return { path_m: [a, b], min_radius_m: null, ...kink([a, b], h0, h1) };
  const points = distinct(best.points);
  const stations = [0];
  for (let i = 1; i < points.length; i++) {
    stations.push(stations[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const path_m = points.map(([x, y], i) => i === 0 ? a : i === points.length - 1 ? b
    : [x, y, a[2] + (b[2] - a[2]) * stations[i] / stations.at(-1)]);
  return { path_m, min_radius_m: best.radius, ...kink(path_m, h0, h1) };
}
