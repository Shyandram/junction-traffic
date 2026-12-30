// An underpass as it is built: the ground is open over the ramp, with walls, down to where a road has its clearance under a
// roof; beyond that the road is in a tunnel. Inferred from the road's depth, not mapped. A tunnel that nowhere goes below the
// street (in a hill, or on a map of its own) keeps its lining as it was. Display only.
import { densify, nearestStation, offsetPolyline, polylineLength, poseAlong } from "./geometry.js";

const CLEARANCE_M = 4.6;  // 市區道路及附屬工程設計標準 §14: deeper than a road's clearance the ground can cover it
const SHY_M = 0.3;        // assumed: from the lane edge to the wall
export const PARAPET_M = 0.9; // assumed
const BELOW_M = 0.05, UNDER_M = 0.005;
const RAIL_HALF_M = 1.7;    // the drawn ballast
const ROOF_M = 0.5;       // assumed: the thinnest roof a road or track above is carried on
const WALL_M = 0.4;       // assumed: thickness of a head wall
// The light under a roof, where no sun reaches and lamps hang, against the open shade's, and how far in from a mouth it gets
// there (assumed: judged from pictures; walls and road must read as they do in a lit tunnel).
const LIT = 2.5, LIT_M = 20;
// How far above the road the arched lining of a tunnel this wide reaches (tunnelShell, portal lip included).
const rise = width => (width / 2 + 1.69) * 0.85 + 0.2;

const area = p => p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;
const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function clip(polygon, a, b, keep) {
  const out = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length], s = turn(a, b, p) * keep, t = turn(a, b, q) * keep;
    if (s >= 0) out.push(p);
    if (s * t < 0) out.push([p[0] + (q[0] - p[0]) * s / (s - t), p[1] + (q[1] - p[1]) * s / (s - t)]);
  }
  return out.length > 2 && Math.abs(area(out)) > 1e-4 ? out : null;
}
const inside = (polygon, point) => polygon.every((a, i) => turn(a, polygon[(i + 1) % polygon.length], point) > 1e-6);

// A hole's box, worked out once: every triangle drawn flat is tried against every hole.
const boxes = new WeakMap();
const boxOf = hole => {
  let box = boxes.get(hole);
  if (!box) {
    const xs = hole.map(p => p[0]), ys = hole.map(p => p[1]);
    boxes.set(hole, box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]);
  }
  return box;
};

// Convex pieces of a convex polygon without the convex holes.
export function cutOut(polygon, holes) {
  let pieces = [polygon];
  for (const hole of holes) {
    const [x0, x1, y0, y1] = boxOf(hole);
    if (pieces.length === 1 && (pieces[0].every(p => p[0] < x0) || pieces[0].every(p => p[0] > x1) ||
      pieces[0].every(p => p[1] < y0) || pieces[0].every(p => p[1] > y1))) continue;
    pieces = pieces.flatMap(piece => {
      if (piece.every(p => p[0] < x0) || piece.every(p => p[0] > x1) ||
        piece.every(p => p[1] < y0) || piece.every(p => p[1] > y1)) return [piece];
      const outside = [];
      let rest = piece;
      for (let i = 0; i < hole.length && rest; i++) {
        const a = hole[i], b = hole[(i + 1) % hole.length], cut = clip(rest, a, b, -1);
        if (cut) outside.push(cut);
        rest = clip(rest, a, b, 1);
      }
      return outside;
    });
  }
  return pieces;
}

// Lanes side by side, either way round, are one tunnel with one portal.
function together(runs) {
  const out = [];
  for (const run of runs) {
    const beside = (other, points) => [[0, 0], [points.length - 1, other.points.length - 1]].map(([i, j]) =>
      Math.hypot(points[i][0] - other.points[j][0], points[i][1] - other.points[j][1]));
    let points = run.points, gaps;
    const found = out.find(other => [run.points, [...run.points].reverse()].some(candidate => {
      points = candidate;
      gaps = beside(other, candidate);
      return Math.max(...gaps) <= (run.width + other.width) * 0.75;
    }));
    if (!found) { out.push({ ...run }); continue; }
    const count = Math.max(points.length, found.points.length), at = (line, i) => line[Math.round(i * (line.length - 1) / (count - 1))];
    found.width = Math.max(found.width, (found.width + run.width) / 2 + (gaps[0] + gaps[1]) / 2);
    found.points = Array.from({ length: count }, (_, i) => at(found.points, i).map((value, axis) => (value + at(points, i)[axis]) / 2));
  }
  return out;
}

// strips: [{ path, width, clearance }] of the tunnel roads. Returns the holes in the ground, the wall segments as
// [from, to, top] (from and to at road height), the edges of the ground over the mouths, and the runs that get a lining.
// tracks: lines of the railway tracks on the ground; the ground stays closed where one crosses. roads: [{ path, width }] of
// every road; where one runs level over a `joint` (a junction's path into a tunnel) the ground is not opened.
export function underpass(strips, groundZ, tracks = [], roads = []) {
  const open = [], covered = [], portals = [], lined = [];
  // Level: at the street's height there, beside the line and not beyond its ends (where it only leads on into the ramp).
  const level = point => roads.some(({ path, width }) => {
    const near = nearestStation(path, point);
    return near.distance < width / 2 && near.s > 0.01 && near.s < polylineLength(path) - 0.01 && (poseAlong(path, near.s).position[2] ?? 0) >= groundZ + 0.015;
  });
  for (const [index, { path, width, clearance = CLEARANCE_M, joint = false }] of strips.entries()) {
    const points = densify(path, 2);
    if (points.every(point => groundZ - point[2] < BELOW_M)) { lined.push({ points, width }); continue; }
    const { left, right } = offsetPolyline(points, width / 2 + SHY_M, -width / 2 - SHY_M);
    // Covered from where the road has its clearance under a roof of some thickness, or, where it never gets that far down, its
    // clearance alone. (The tolerance: groundZ lies 0.02 under the street.)
    const deepest = Math.max(...points.map(point => groundZ - point[2]));
    const cover = Math.max(clearance, Math.min(clearance + ROOF_M, deepest)) - BELOW_M;
    const mouth = i => portals.push({ edge: [left[i], right[i]], soffit: Math.min(groundZ, points[i][2] + clearance), along: points[i + 1] ?? points[i - 1] });
    let run = [];
    for (let i = 1; i < points.length; i++) {
      const depths = [groundZ - points[i - 1][2], groundZ - points[i][2]];
      const middle = [(points[i - 1][0] + points[i][0]) / 2, (points[i - 1][1] + points[i][1]) / 2];
      const tracked = Math.max(...depths) >= BELOW_M && tracks.some(line => nearestStation(line, middle).distance < RAIL_HALF_M + width / 2 + SHY_M + 1);
      if (Math.max(...depths) >= cover || tracked) {
        if (!run.length) { if (i > 1) mouth(i - 1); run.push(points[i - 1]); }
        run.push(points[i]);
        continue;
      }
      if (run.length) { mouth(i - 1); covered.push({ index, points: run, width, clearance }); run = []; }
      // Open as soon as the road is under the ground: what lies on the ground would run across it.
      if (Math.max(...depths) < UNDER_M || joint && level(middle)) continue;
      const quad = [left[i - 1], right[i - 1], right[i], left[i]];
      if (area(quad) < 0) quad.reverse();
      open.push({ index, quad, z: (points[i - 1][2] + points[i][2]) / 2, edges: [[left[i - 1], left[i]], [right[i - 1], right[i]]] });
    }
    if (run.length) covered.push({ index, points: run, width, clearance });
  }
  // No wall between lanes of one trench; where one of them is lower, a wall from it up to the other.
  const walls = open.flatMap(({ index, z, edges }) => edges.flatMap(([a, b]) => {
    const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const beside = open.filter(other => other.index !== index && inside(other.quad, middle));
    if (beside.some(other => other.z - z < 0.3)) return [];
    return [[a, b, beside.length ? Math.min(...beside.map(other => other.z)) : groundZ + PARAPET_M]];
  }));
  // Under the ground the arch is drawn where it fits; elsewhere the road runs between straight walls up to the ground.
  const roofs = [];
  for (const { points, width, clearance } of together(covered)) {
    const { left, right } = offsetPolyline(points, width / 2 + SHY_M, -width / 2 - SHY_M);
    let run = [];
    for (let i = 1; i < points.length; i++) {
      if (groundZ - Math.max(points[i - 1][2], points[i][2]) >= rise(width)) {
        if (!run.length) run.push(points[i - 1]);
        run.push(points[i]);
        continue;
      }
      if (run.length) { lined.push({ points: run, width }); run = []; }
      walls.push([left[i - 1], left[i], groundZ], [right[i - 1], right[i], groundZ]);
      const roof = Math.min(groundZ - 0.02, Math.max(points[i - 1][2], points[i][2]) + clearance);
      roofs.push({ points: [points[i - 1], points[i]], width, roof });
    }
    if (run.length) lined.push({ points: run, width });
  }
  return { holes: open.map(row => row.quad), walls, portals, lined, roofs, covered };
}

// The tunnels of a place whose land is drawn (scenery/terrain.js): each goes into the hill where its road does, lined all the
// way. The end nearer to a road in the open is its mouth; the other end is where the map cuts it off. open: the lines of
// those roads. -> as underpass(), with nothing opened, and { mouths, ends }.
export function hillTunnel(strips, open = []) {
  const covered = together(strips.map(({ path, width }, index) => ({ index, points: densify(path, 2), width })));
  const mouths = [], ends = [], portals = [];
  for (const run of covered) {
    const off = p => Math.min(...open.flatMap(line => [line[0], line.at(-1)]).map(q => Math.hypot(q[0] - p[0], q[1] - p[1])));
    if (off(run.points.at(-1)) < off(run.points[0])) run.points.reverse();
    const half = run.width / 2 + 1.3, [a, b] = run.points, long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, out = [(a[0] - b[0]) / long, (a[1] - b[1]) / long];
    mouths.push({ at: a, out, half: half + 0.3, radius: half, top: a[2] + half * 0.85 + 0.45 });
    ends.push({ at: run.points.at(-1), before: run.points.at(-2), radius: half });
    portals.push({ edge: [[a[0] - out[1] * half, a[1] + out[0] * half], [a[0] + out[1] * half, a[1] - out[0] * half]] });
  }
  return { holes: [], walls: [], roofs: [], portals, mouths, ends, covered, lined: covered.map(({ points, width }) => ({ points, width })) };
}

// The head wall of a mouth: from the soffit to the top of the parapet, with thickness and a coping, a little wider than the walls.
export function headWall(mesh, { edge: [a, b], soffit, along }, groundZ, color) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, wide = [dx / l * WALL_M, dy / l * WALL_M];
  const side = ((along[0] - a[0]) * -dy + (along[1] - a[1]) * dx) >= 0 ? 1 : -1, into = [-dy / l * side * WALL_M, dx / l * side * WALL_M];
  const top = groundZ + PARAPET_M;
  const at = (end, back, z, out = 0) => [(end ? b[0] + wide[0] : a[0] - wide[0]) + into[0] * back - into[0] * out, (end ? b[1] + wide[1] : a[1] - wide[1]) + into[1] * back - into[1] * out, z];
  const paint = color("#a7a8a2"), coping = color("#c3c3bc");
  for (const back of [0, 1]) mesh.quad(at(0, back, soffit), at(1, back, soffit), at(1, back, top), at(0, back, top), paint);
  mesh.quad(at(0, 0, soffit), at(0, 1, soffit), at(1, 1, soffit), at(1, 0, soffit), color("#5c5e5b"));
  for (const end of [0, 1]) mesh.quad(at(end, 0, soffit), at(end, 1, soffit), at(end, 1, top), at(end, 0, top), paint);
  // The coping: a lighter course standing 0.1 m proud of the face.
  const course = [[top - 0.18, 0.25], [top + 0.04, 0.25]];
  for (const [z] of course) mesh.quad(at(0, 0, z, 0.25), at(1, 0, z, 0.25), at(1, 1, z), at(0, 1, z), coping);
  mesh.quad(at(0, 0, course[0][0], 0.25), at(1, 0, course[0][0], 0.25), at(1, 0, course[1][0], 0.25), at(0, 0, course[1][0], 0.25), coping);
}

// Vertex colours under a roof raised by the lamps' light with the distance from the nearest mouth. data: MeshBuilder data (10 floats a vertex).
export function shade(data, { covered, portals }, groundZ) {
  const mouths = portals.map(({ edge: [a, b] }) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  if (!mouths.length) return;
  for (const { points, width } of covered) {
    const reach = width / 2 + 1.7;
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs) - reach, Math.max(...xs) + reach, Math.min(...ys) - reach, Math.max(...ys) + reach];
    for (let i = 0; i < data.length; i += 10) {
      const x = data[i], y = data[i + 1], z = data[i + 2];
      if (x < x0 || x > x1 || y < y0 || y > y1 || z > groundZ - 0.015 || data[i + 9] > 1.5 || data.shaded?.has(i)) continue;
      const near = nearestStation(points, [x, y]);
      if (near.distance > reach) continue;
      const floor = poseAlong(points, near.s).position[2];
      if (z < floor - 0.1 || z > floor + 7) continue;
      const light = (1 + (LIT - 1) * Math.min(1, Math.min(...mouths.map(m => Math.hypot(x - m[0], y - m[1]))) / LIT_M)) ** (1 / 2.2);
      for (let k = 6; k < 9; k++) data[i + k] *= light;
      (data.shaded ??= new Set()).add(i);
    }
  }
}
