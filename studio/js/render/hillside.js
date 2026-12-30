// A place's land as meshes: the surface itself with the bore of a tunnel cut out of it, the block a tunnel's mouth is set in,
// and the dark at the far end where the map cuts the tunnel off. The heights are scenery/terrain.js's.
import { MATERIAL, STRIDE } from "./geometry.js";
import { MOUTH_M, WALL_FILL_M } from "../scenery/terrain.js";
import { cutOut } from "./underpass.js";

// The plain view's colours; the realistic shader works its own out (gl.js, uLand).
const MEADOW = [0.36, 0.42, 0.29], WOOD = [0.25, 0.34, 0.22], ROCK = [0.46, 0.45, 0.42];
const between = (from, to, v) => { const t = Math.min(1, Math.max(0, (v - from) / (to - from))); return t * t * (3 - 2 * t); };

// The footprint of a mouth's opening, counter-clockwise: from just behind its plane to where the land is over the arch.
const opening = ({ at, out, radius }) => {
  const p = (deep, side) => [at[0] - out[0] * deep - out[1] * side, at[1] - out[1] * deep + out[0] * side];
  return [p(0.1, -radius - 0.25), p(0.1, radius + 0.25), p(MOUTH_M, radius + 0.25), p(MOUTH_M, -radius - 0.25)].reverse();
};

// How much of the land at (x, y) is under trees, from the shares of a canopy height map (scenery/canopy.js); 1 beyond the map,
// where only the slope tells wood from rock [assumed], going over to it in the map's outer part. `known`: how far the map tells.
const EDGE_M = 90, STEEP_WOOD = 0.25;
export function woodedBy(cover) {
  if (!cover) return Object.assign(() => 1, { known: () => 0 });
  const { step_m: step, x0_m: x0, y0_m: y0, columns, rows } = cover;
  const share = Uint8Array.from(atob(cover.share_uint8_base64), c => c.charCodeAt(0));
  const inward = (x, y) => Math.min(x - x0, y - y0, x0 + columns * step - x, y0 + rows * step - y);
  return Object.assign((x, y) => {
    const u = (x - x0) / step - 0.5, v = (y - y0) / step - 0.5, i = Math.floor(u), j = Math.floor(v);
    const margin = inward(x, y);
    if (margin <= step) return 1;
    const at = (a, b) => share[Math.min(rows - 1, Math.max(0, b)) * columns + Math.min(columns - 1, Math.max(0, a))] / 255, s = u - i, t = v - j;
    const here = (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t;
    return here + (1 - here) * between(EDGE_M, step, margin);
  }, { known: (x, y) => between(step, EDGE_M, inward(x, y)) });
}

const inside = (x, y, ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) within = !within;
  }
  return within;
};

// What grows at (x, y), a vertex's alpha for the shader
// (land-surface.js): 0 beside a road, 0.3 open land, 0.8 wood as far as the slope lets it, up to 1 wood the canopy map shows, so on a
// steep face too, and down to -1 where the map has bare rock and few trees stand.
export function grownBy({ cover = null, rocks = [] } = {}) {
  const wooded = woodedBy(cover), boxes = rocks.map(ring => [0, 1].flatMap(k => [Math.min(...ring.map(p => p[k])), Math.max(...ring.map(p => p[k]))]));
  const bare = (x, y) => rocks.some((ring, i) => { const [x0, x1, y0, y1] = boxes[i]; return x >= x0 && x <= x1 && y >= y0 && y <= y1 && inside(x, y, ring); });
  return (x, y) => { const share = wooded(x, y); return share < 1 && bare(x, y) ? 2 * share - 1 : 0.3 + (0.5 + 0.2 * wooded.known(x, y)) * share; };
}
// Vertex data of the land above the sea, with smooth normals.
export function groundOf(terrain, mouths = [], grown = grownBy()) {
  const triangles = terrain.triangles(), holes = mouths.map(ccw), { seaZ } = terrain;
  const add = ({ n }, x, y, z) => { n[0] += x; n[1] += y; n[2] += z; };
  for (const [a, b, c] of triangles) {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    add(a, x, y, z); add(b, x, y, z); add(c, x, y, z);
  }
  let data = new Float32Array(triangles.length * 3 * STRIDE), length = 0;
  const room = () => { if (length + STRIDE > data.length) { const next = new Float32Array(data.length * 1.5 + STRIDE * 3 | 0); next.set(data); data = next; } };
  // A corner is shared by about six triangles: worked out once, then copied.
  const shared = p => {
    if (p.at === undefined) { p.at = length; vertex(p.x, p.y, p.z, p.n, p.verge); return; }
    room();
    for (let k = 0; k < STRIDE; k++) data[length + k] = data[p.at + k];
    length += STRIDE;
  };
  const vertex = (x, y, z, n, verge) => {
    room();
    const l = Math.hypot(n[0], n[1], n[2]) || 1, up = n[2] / l, wild = between(0.8, 5, verge) * grown(x, y), wood = Math.max(0, wild);
    const rock = Math.max(between(0.66, 0.45, up + STEEP_WOOD * between(0.82, 0.96, wild)), -wild), k = (1 + MATERIAL.ground) / l;
    data[length] = x; data[length + 1] = y; data[length + 2] = z;
    data[length + 3] = n[0] * k; data[length + 4] = n[1] * k; data[length + 5] = n[2] * k;
    for (let c = 0; c < 3; c++) { const green = MEADOW[c] + (WOOD[c] - MEADOW[c]) * wood; data[length + 6 + c] = green + (ROCK[c] - green) * rock; }
    data[length + 9] = wild;
    length += STRIDE;
  };
  for (const [a, b, c] of triangles) {
    if (a.z <= seaZ && b.z <= seaZ && c.z <= seaZ) continue;
    let near = -1;
    for (let i = 0; i < holes.length && near < 0; i++) if (Math.hypot(holes[i][0][0] - a.x, holes[i][0][1] - a.y) < 40) near = i;
    const shore = a.z <= seaZ || b.z <= seaZ || c.z <= seaZ;
    if (near < 0 && !shore) { shared(a); shared(b); shared(c); continue; }
    const corner = p => [p.x, p.y, p.z, p.n, p.verge];
    const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    const on = ([x, y]) => {
      const u = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / det, v = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / det, w = 1 - u - v;
      return [x, y, u * a.z + v * b.z + w * c.z, [0, 1, 2].map(k => u * a.n[k] + v * b.n[k] + w * c.n[k]), Math.min(a.verge, b.verge, c.verge)];
    };
    let pieces = [[a, b, c].map(corner)];
    if (near >= 0) {
      // Of the land over the opening what is above the arch or below the road stays.
      const outline = [a, b, c].map(p => [p.x, p.y]), { at, radius } = mouths[near];
      const over = clip(within(outline, holes[near]).map(on), at[2] + radius * 0.85 + 0.9, 1), under = clip(within(outline, holes[near]).map(on), at[2] - 0.35, -1);
      pieces = [...cutOut(outline, [holes[near]]).map(piece => piece.map(on)), over, under];
    }
    if (shore) pieces = pieces.map(piece => clip(piece, seaZ, 1));
    for (const piece of pieces) for (let i = 2; i < piece.length; i++) for (const p of [piece[0], piece[i - 1], piece[i]]) vertex(...p);
  }
  for (const [a, b, c, d] of [...mouths.flatMap(mouth => backfill(terrain, mouth)), ...terrain.walls.flatMap(wall => wallFill(terrain, wall))]) for (const p of [a, b, c, a, c, d]) vertex(...p);
  return data.subarray(0, length);
}
// Earth over a mouth's block, behind its coping: level with the top, and with the slope from where that is higher, so that the
// block meets the hill under grass and not in a ragged edge.
const FILL_STEP_M = 0.25;
function backfill(terrain, { at, out, radius }) {
  const { wide, top } = block(radius), height = (x, y) => Math.max(at[2] + top, terrain.groundHeightAt(x, y)) + 0.03;
  const deep = Math.ceil((MOUTH_M + 1) / FILL_STEP_M), across = Math.ceil(2 * wide / FILL_STEP_M), e = 0.3;
  const rows = Array.from({ length: deep + 1 }, (_, i) => Array.from({ length: across + 1 }, (_, j) => {
    const back = 0.5 + (MOUTH_M + 1) * i / deep, side = wide * (2 * j / across - 1), x = at[0] - out[0] * back - out[1] * side, y = at[1] - out[1] * back + out[0] * side;
    return [x, y, height(x, y), [height(x - e, y) - height(x + e, y), height(x, y - e) - height(x, y + e), 2 * e], 3];
  }));
  return rows.slice(1).flatMap((row, i) => row.slice(1).map((p, j) => [rows[i][j], rows[i][j + 1], p, row[j]]));
}
// Earth behind a retaining wall, from its top back to the land: rows of points across it, level with the road above.
const WALL_THICK_M = 0.35, DEEP = [WALL_THICK_M - 0.05, 0.9, 1.5, 2.2, 3, 3.8, WALL_FILL_M];
function wallFill(terrain, { front, into, top }) {
  const height = (x, y) => Math.max(top(x, y), terrain.groundHeightAt(x, y)) + 0.02, e = 0.3;
  const rows = front.map(([px, py], i) => DEEP.map((back, k) => {
    const x = px + into[i][0] * back, y = py + into[i][1] * back;
    return [x, y, height(x, y) + (k ? 0 : 0.1), [height(x - e, y) - height(x + e, y), height(x, y - e) - height(x, y + e), 2 * e], 1.2];
  }));
  return rows.slice(1).flatMap((row, i) => row.slice(1).map((p, j) => upward([rows[i][j], rows[i][j + 1], p, row[j]])));
}
const upward = quad => (quad[1][0] - quad[0][0]) * (quad[2][1] - quad[0][1]) - (quad[1][1] - quad[0][1]) * (quad[2][0] - quad[0][0]) < 0 ? quad.reverse() : quad;
// The part of a convex piece above (side 1) or below (-1) a height; corners [x, y, z, normal, verge].
function clip(piece, z, side) {
  const out = [];
  piece.forEach((p, i) => {
    const q = piece[(i + 1) % piece.length], s = (p[2] - z) * side, t = (q[2] - z) * side, k = s / (s - t);
    if (s >= 0) out.push(p);
    if (s * t < 0) out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, z, p[3].map((v, j) => v + (q[3][j] - v) * k), p[4] + (q[4] - p[4]) * k]);
  });
  return out;
}
// The part of a convex outline inside a counter-clockwise ring.
function within(outline, ring) {
  let piece = outline;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], side = ([x, y]) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]), out = [];
    piece.forEach((u, k) => {
      const v = piece[(k + 1) % piece.length], s = side(u), t = side(v);
      if (s >= 0) out.push(u);
      if (s * t < 0) out.push([u[0] + (v[0] - u[0]) * s / (s - t), u[1] + (v[1] - u[1]) * s / (s - t)]);
    });
    piece = out;
  });
  return piece;
}
function ccw(mouth) {
  const ring = opening(mouth), area = ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % 4][1] - ring[(i + 1) % 4][0] * y, 0);
  return area < 0 ? ring.reverse() : ring;
}

// The sea out past the horizon, level at its height: [x, y, z] corners round (cx, cy).
export function seaMesh(mesh, seaZ, reach, paint) {
  mesh.material = MATERIAL.water;
  mesh.quad([-reach, -reach, seaZ], [reach, -reach, seaZ], [reach, reach, seaZ], [-reach, reach, seaZ], paint, [0, 0, 1]);
}

// Half the width of a mouth's block, and how high its top is over the road.
const block = radius => ({ wide: radius + 1.7, top: radius * 0.85 + 1.5 });
// The block a mouth is set in [assumed: a plain concrete head wall]: its face with the arch left open, its top and its sides,
// back to where the land lies over the arch.
export function hillMouth(mesh, { at, out, radius }, color) {
  mesh.material = MATERIAL.concrete;
  const { wide, top } = block(radius), foot = -1.5, face = 0.1, steps = 16, paint = color("#a3a29b"), coping = color("#b9b8b1");
  const p = (deep, side, z) => [at[0] - out[0] * deep - out[1] * side, at[1] - out[1] * deep + out[0] * side, at[2] + z];
  // From the arch straight out to the edge of the face.
  const arch = k => [Math.cos(Math.PI * k / steps) * radius, Math.sin(Math.PI * k / steps) * radius * 0.85 + 0.2];
  const edge = k => {
    const c = Math.cos(Math.PI * k / steps), s = Math.sin(Math.PI * k / steps), t = Math.min(Math.abs(c) > 1e-6 ? wide / Math.abs(c) : Infinity, s > 1e-6 ? (top - 0.2) / s : Infinity);
    return [c * t, s * t + 0.2];
  };
  const front = ([side, z], deep = -face) => p(deep, side, z);
  for (let k = 0; k < steps; k++) {
    mesh.quad(front(arch(k)), front(edge(k)), front(edge(k + 1)), front(arch(k + 1)), paint);
    // The corner of the face between two rays that end on different edges.
    const [a, b] = [edge(k), edge(k + 1)];
    if (Math.abs(a[0]) > wide - 1e-6 && Math.abs(b[0]) < wide - 1e-6 || Math.abs(b[0]) > wide - 1e-6 && Math.abs(a[0]) < wide - 1e-6) {
      mesh.triangle(front(a), front([Math.sign(a[0] + b[0]) * wide, top]), front(b), paint);
    }
  }
  for (const side of [-1, 1]) {
    mesh.quad(front([side * radius, foot]), front([side * wide, foot]), front([side * wide, 0.2]), front([side * radius, 0.2]), paint);
    mesh.quad(p(-face, side * wide, foot), p(MOUTH_M + 1.5, side * wide, foot), p(MOUTH_M + 1.5, side * wide, top), p(-face, side * wide, top), paint);
  }
  mesh.quad(p(-face, -wide, top), p(-face, wide, top), p(MOUTH_M + 1.5, wide, top), p(MOUTH_M + 1.5, -wide, top), paint);
  // A coping along the top, a hand proud of the face.
  const rim = (deep, z) => [p(deep, -wide - 0.1, z), p(deep, wide + 0.1, z)];
  const [a, b] = rim(-face - 0.15, top - 0.3), [c, d] = rim(-face - 0.15, top + 0.08), [e, f] = rim(0.5, top + 0.08), [g, h] = rim(-face, top - 0.3);
  mesh.quad(a, b, d, c, coping);
  mesh.quad(c, d, f, e, coping);
  mesh.quad(g, h, b, a, coping);
}

// A retaining wall (terrain.js retainingWalls): plain concrete from below the lower road's verge to a coping a hand over the
// fill, with a return into the fill at each end.
export function retainingWall(mesh, { front, into, top }, color) {
  mesh.material = MATERIAL.concrete;
  const paint = color("#a09f98"), coping = color("#b4b3ac");
  const at = (i, back, z) => [front[i][0] + into[i][0] * back, front[i][1] + into[i][1] * back, z];
  const crown = front.map(([x, y], i) => top(x + into[i][0] * WALL_THICK_M, y + into[i][1] * WALL_THICK_M) + 0.12), foot = front.map(p => p[2] - 0.6);
  for (let i = 1; i < front.length; i++) {
    const h = i - 1;
    mesh.quad(at(h, 0, foot[h]), at(i, 0, foot[i]), at(i, 0, crown[i]), at(h, 0, crown[h]), paint);
    mesh.quad(at(h, -0.05, crown[h] - 0.2), at(i, -0.05, crown[i] - 0.2), at(i, -0.05, crown[i]), at(h, -0.05, crown[h]), coping);
    mesh.quad(at(h, -0.05, crown[h]), at(i, -0.05, crown[i]), at(i, WALL_THICK_M, crown[i]), at(h, WALL_THICK_M, crown[h]), coping);
    mesh.quad(at(h, WALL_THICK_M, crown[h]), at(i, WALL_THICK_M, crown[i]), at(i, WALL_THICK_M, crown[i] - 0.4), at(h, WALL_THICK_M, crown[h] - 0.4), paint);
  }
  for (const i of [0, front.length - 1]) for (let k = 0; k < DEEP.length; k++) {
    const from = k ? DEEP[k - 1] : 0, to = DEEP[k], high = back => k || back ? top(...at(i, back, 0)) + (back > 2 ? -0.25 : back > WALL_THICK_M ? -0.03 : 0.12) : crown[i];
    mesh.quad(at(i, from, foot[i]), at(i, to, foot[i]), at(i, to, high(to)), at(i, from, high(from)), paint);
  }
}

// The dark across a tunnel where the map cuts it off: the tunnel goes on, the simulated road does not.
export function tunnelEnd(mesh, { at, before, radius }, emissive) {
  mesh.material = MATERIAL.generic;
  const long = Math.hypot(at[0] - before[0], at[1] - before[1]) || 1, side = [-(at[1] - before[1]) / long, (at[0] - before[0]) / long];
  const on = (s, z) => [at[0] + side[0] * s, at[1] + side[1] * s, at[2] + z], paint = emissive("#1b1a17");
  mesh.quad(on(-radius - 0.3, -0.5), on(radius + 0.3, -0.5), on(radius + 0.3, radius), on(-radius - 0.3, radius), paint);
}
