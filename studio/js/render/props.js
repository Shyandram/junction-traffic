// Roadside "real objects" for the realistic mode, generated deterministically from the scene map:
// street lights, trees, shrubs, buildings set back from town roads, utility poles with wires, curbs and
// sidewalks, guardrails and tunnel lamps. Everything is placed outside lane boundaries and checked against
// an occupancy index of lanes, junction movements, crosswalks and other areas. Point-like props are
// instanced and chunked for frustum culling and distance LOD; continuous pieces go into one static mesh.
import { InstancedModel } from "./gl.js";
import { MATERIAL, MeshBuilder, color, emissive } from "./geometry.js";
import { hashString, hexToRgb, mulberry32 } from "./math.js";
import { TemplateBuilder, glowSprites } from "./models.js";

// --- templates (metres; x forward, y left, z up; iDims is a per-instance scale) ---------------------

function streetlightTemplate() {
  const b = new TemplateBuilder();
  b.box([-0.16, -0.16, 0], [0.16, 0.16, 0.45], "#5f6466", 0);
  b.box([-0.08, -0.08, 0.45], [0.08, 0.08, 7.9], "#7c8284", 0, { taperX: [0.025, 0.025], taperY: 0.025 });
  b.box([-0.05, -0.04, 7.7], [1.75, 0.04, 7.8], "#7c8284", 0);
  b.box([1.42, -0.2, 7.52], [2.16, 0.2, 7.74], "#3b3f41", 0, { taperX: [0.08, 0.1], taperY: 0.04 });
  b.box([1.5, -0.15, 7.47], [2.08, 0.15, 7.52], "#ffffff", 5, { bottom: true });
  return b.result();
}
const STREETLIGHT_GLOW = glowSprites([{ p: [1.8, 0, 7.42], kind: 2, rgb: [1.0, 0.8, 0.55] }]);

function treeTemplate(detailed) {
  const b = new TemplateBuilder();
  b.box([-0.14, -0.14, 0], [0.14, 0.14, 2.7], "#5b4635", 0, { taperX: [0.03, 0.03], taperY: 0.03 });
  if (detailed) {
    b.box([-1.7, -1.6, 2.1], [1.6, 1.7, 4.4], "#56763d", 6, { taperX: [0.5, 0.5], taperY: 0.5, bottom: true });
    b.box([-1.25, -1.3, 4.0], [1.3, 1.2, 6.3], "#4f6f38", 6, { taperX: [0.55, 0.55], taperY: 0.55 });
    b.box([-1.0, 0.2, 2.8], [0.9, 2.0, 4.9], "#5a7a40", 6, { taperX: [0.3, 0.3], taperY: 0.3, bottom: true });
    b.box([-0.3, -1.9, 3.0], [1.4, -0.3, 4.8], "#4b6a36", 6, { taperX: [0.3, 0.3], taperY: 0.3, bottom: true });
  } else {
    b.box([-1.6, -1.6, 2.1], [1.6, 1.6, 6.1], "#54733b", 6, { taperX: [0.8, 0.8], taperY: 0.8, bottom: true });
  }
  return b.result();
}

function coniferTemplate(detailed) {
  const b = new TemplateBuilder();
  b.box([-0.12, -0.12, 0], [0.12, 0.12, 1.6], "#4f3d2f", 0);
  if (detailed) {
    b.box([-1.7, -1.7, 1.0], [1.7, 1.7, 3.7], "#2f4b33", 6, { taperX: [1.25, 1.25], taperY: 1.25, bottom: true });
    b.box([-1.3, -1.3, 2.9], [1.3, 1.3, 5.7], "#2c4630", 6, { taperX: [0.98, 0.98], taperY: 0.98, bottom: true });
    b.box([-0.9, -0.9, 4.9], [0.9, 0.9, 8.0], "#2a432e", 6, { taperX: [0.82, 0.82], taperY: 0.82, bottom: true });
  } else {
    b.box([-1.6, -1.6, 1.0], [1.6, 1.6, 8.0], "#2d4730", 6, { taperX: [1.45, 1.45], taperY: 1.45, bottom: true });
  }
  return b.result();
}

function shrubTemplate() {
  const b = new TemplateBuilder();
  b.box([-0.8, -0.7, 0], [0.8, 0.7, 0.9], "#58703f", 6, { taperX: [0.25, 0.25], taperY: 0.25 });
  b.box([-0.5, -0.3, 0.3], [0.6, 0.9, 1.15], "#4e6838", 6, { taperX: [0.2, 0.2], taperY: 0.2 });
  return b.result();
}

function buildingTemplate() {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.5, 0], [0.5, 0.5, 1], "#ffffff", 7);
  b.box([-0.485, -0.485, 1.0], [0.485, 0.485, 1.004], "#a3a39f", 8);
  b.box([0.05, 0.1, 1.0], [0.2, 0.3, 1.025], "#b8b8b4", 0);
  return b.result();
}

function poleTemplate() {
  const b = new TemplateBuilder();
  b.box([-0.13, -0.13, 0], [0.13, 0.13, 9.4], "#6e5b49", 0, { taperX: [0.03, 0.03], taperY: 0.03 });
  b.box([-0.07, -1.05, 8.55], [0.07, 1.05, 8.7], "#5d4c3d", 0);
  for (const y of [-0.95, 0, 0.95]) b.box([-0.04, y - 0.04, 8.7], [0.04, y + 0.04, 8.86], "#c9cfcf", 0);
  return b.result();
}

// kind -> { templates per LOD, lod switch distance, max draw distance (m, scaled by quality) }
const KINDS = {
  building: { make: () => [buildingTemplate()], lod: 0, dist: 2600 },
  streetlight: { make: () => [streetlightTemplate()], lod: 0, dist: 800, glow: STREETLIGHT_GLOW },
  tree: { make: () => [treeTemplate(true), treeTemplate(false)], lod: 170, dist: 1100 },
  conifer: { make: () => [coniferTemplate(true), coniferTemplate(false)], lod: 170, dist: 1100 },
  shrub: { make: () => [shrubTemplate()], lod: 0, dist: 260 },
  pole: { make: () => [poleTemplate()], lod: 0, dist: 650 },
};
const KIND_NAMES = Object.keys(KINDS);
const CAPS = { building: 25000, streetlight: 15000, tree: 90000, conifer: 90000, shrub: 40000, pole: 10000 };

// --- occupancy index ----------------------------------------------------------------------------------

const MAX_CLEARANCE = 6;

export class Occupancy {
  constructor(cell = 16) {
    this.cell = cell;
    this.cells = new Map();
    this.seg = [];   // ax, ay, bx, by, half
    this.polys = []; // { points, minX, minY, maxX, maxY }
  }

  key(i, j) { return (i + 32768) * 65536 + (j + 32768); }

  insert(id, minX, minY, maxX, maxY) {
    const c = this.cell;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++) {
      for (let j = Math.floor(minY / c); j <= Math.floor(maxY / c); j++) {
        const k = this.key(i, j);
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, list = []);
        list.push(id);
      }
    }
  }

  addSegment(a, b, half) {
    const id = this.seg.length / 5;
    this.seg.push(a[0], a[1], b[0], b[1], half);
    const m = half + MAX_CLEARANCE;
    this.insert(id, Math.min(a[0], b[0]) - m, Math.min(a[1], b[1]) - m, Math.max(a[0], b[0]) + m, Math.max(a[1], b[1]) + m);
  }

  addPolyline(points, half) {
    for (let i = 1; i < points.length; i++) this.addSegment(points[i - 1], points[i], half);
  }

  addPolygon(points) {
    if (!(points?.length >= 3)) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) { minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]); maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]); }
    const id = -1 - this.polys.length;
    this.polys.push({ points, minX, minY, maxX, maxY });
    this.insert(id, minX - MAX_CLEARANCE, minY - MAX_CLEARANCE, maxX + MAX_CLEARANCE, maxY + MAX_CLEARANCE);
    this.addPolyline([...points, points[0]], 0);
  }

  blocked(x, y, clearance = 0) {
    const list = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell)));
    if (!list) return false;
    const s = this.seg;
    for (let k = 0; k < list.length; k++) {
      const id = list[k];
      if (id < 0) {
        const poly = this.polys[-1 - id];
        if (x >= poly.minX && x <= poly.maxX && y >= poly.minY && y <= poly.maxY && inside(poly.points, x, y)) return true;
        continue;
      }
      const o = id * 5;
      const limit = s[o + 4] + clearance;
      if (segmentDistance2(x, y, s[o], s[o + 1], s[o + 2], s[o + 3]) < limit * limit) return true;
    }
    return false;
  }

  // Nearest segment direction within maxDistance (for orienting lamps from map data).
  nearest(x, y, maxDistance = 30) {
    let best = null;
    let bestD = maxDistance * maxDistance;
    const c = this.cell;
    const r = Math.ceil(maxDistance / c);
    const i0 = Math.floor(x / c);
    const j0 = Math.floor(y / c);
    const s = this.seg;
    for (let i = i0 - r; i <= i0 + r; i++) {
      for (let j = j0 - r; j <= j0 + r; j++) {
        const list = this.cells.get(this.key(i, j));
        if (!list) continue;
        for (const id of list) {
          if (id < 0 || s[id * 5 + 4] <= 0) continue;
          const o = id * 5;
          const d = segmentDistance2(x, y, s[o], s[o + 1], s[o + 2], s[o + 3]);
          if (d < bestD) { bestD = d; best = o; }
        }
      }
    }
    if (best === null) return null;
    const [ax, ay, bx, by] = [s[best], s[best + 1], s[best + 2], s[best + 3]];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    return { x: ax + dx * t, y: ay + dy * t, distance: Math.sqrt(bestD) };
  }
}

function segmentDistance2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px, ey = ay + dy * t - py;
  return ex * ex + ey * ey;
}

function inside(points, x, y) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi || 1e-12) + xi) hit = !hit;
  }
  return hit;
}

// Lanes, junction movements, crosswalks, passing places, waiting areas and signal posts.
export function buildOccupancy(map, geometries) {
  const occ = new Occupancy(16);
  for (const lane of map.lanes ?? []) {
    const g = geometries.get(lane.id);
    if (!g) continue;
    for (let i = 1; i < g.center.length; i++) {
      const half = Math.max(Math.hypot(g.left[i][0] - g.right[i][0], g.left[i][1] - g.right[i][1]),
        Math.hypot(g.left[i - 1][0] - g.right[i - 1][0], g.left[i - 1][1] - g.right[i - 1][1])) / 2;
      occ.addSegment(g.center[i - 1], g.center[i], half);
    }
  }
  for (const movement of map.movements ?? []) if (movement.path_m?.length >= 2) occ.addPolyline(movement.path_m, 2.4);
  for (const area of [...(map.crosswalks ?? []), ...(map.passing_places ?? []), ...(map.waiting_areas ?? [])]) {
    if (area.polygon_m?.length >= 3) occ.addPolygon(area.polygon_m);
    else if (area.path_m?.length >= 2) occ.addPolyline(area.path_m, 2);
  }
  for (const stop of map.stop_lines ?? []) if (stop.line_m?.length >= 2) occ.addPolyline(stop.line_m, 1.2);
  return occ;
}

// Small grid of placed point props (radius test) plus a cell set of building footprints.
class PlacedGrid {
  constructor() {
    this.cell = 6;
    this.points = new Map();
    this.footprints = new Set();
  }
  key(i, j) { return (i + 32768) * 65536 + (j + 32768); }
  free(x, y, r) {
    const i0 = Math.floor(x / this.cell), j0 = Math.floor(y / this.cell);
    for (let i = i0 - 1; i <= i0 + 1; i++) {
      for (let j = j0 - 1; j <= j0 + 1; j++) {
        const list = this.points.get(this.key(i, j));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 3) {
          const dx = list[k] - x, dy = list[k + 1] - y, rr = list[k + 2] + r;
          if (dx * dx + dy * dy < rr * rr) return false;
        }
      }
    }
    return !this.footprints.has(this.key(Math.floor(x / 2), Math.floor(y / 2)));
  }
  add(x, y, r) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    let list = this.points.get(k);
    if (!list) this.points.set(k, list = []);
    list.push(x, y, r);
  }
  hasFootprint(x, y) { return this.footprints.has(this.key(Math.floor(x / 2), Math.floor(y / 2))); }
  addFootprint(cx, cy, yaw, w, d) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let u = -w / 2; u <= w / 2 + 1e-6; u += 1) {
      for (let v = -d / 2; v <= d / 2 + 1e-6; v += 1) {
        this.footprints.add(this.key(Math.floor((cx + u * c - v * s) / 2), Math.floor((cy + u * s + v * c) / 2)));
      }
    }
  }
}

// --- placement -------------------------------------------------------------------------------------

const PROFILE = {
  town: { sidewalk: 2.6, lights: 32, streetTrees: 12, buildings: { floors: [2, 7], depth: [9, 20], width: [9, 24] } },
  urban: { sidewalk: 3.2, lights: 28, streetTrees: 15, buildings: { floors: [4, 18], depth: [14, 30], width: [14, 34] } },
  parking: { lights: 30 },
  rural: { poles: 44, trees: { spacing: 6, p: 0.4, offset: [3.2, 18] }, shrubs: { spacing: 5, p: 0.25, offset: [1.8, 4] },
    houses: { spacing: 110, p: 0.35 } },
  road: { poles: 48, trees: { spacing: 8, p: 0.3, offset: [3.5, 15] }, shrubs: { spacing: 6, p: 0.2, offset: [1.8, 4] },
    houses: { spacing: 140, p: 0.25 } },
  mountain: { guardrail: 0.45, conifers: { spacing: 4, p: 0.62, offset: [2.6, 22] }, shrubs: { spacing: 5, p: 0.3, offset: [1.4, 3.5] } },
  bridge: { guardrail: 0.35, lights: 42 },
  ramp: { guardrail: 0.45, lights: 46 },
  freeway: { guardrail: 0.6, lights: 52 },
};
const WALLS = ["#b8b2a6", "#9c8f80", "#c9c2b4", "#8a8f93", "#a46f55", "#d4cfc4", "#6f7a80", "#bfae94", "#e0dcd2", "#7f6f62"];
const LEAF = [[0.95, 1.0, 0.9], [1.05, 1.0, 0.85], [0.85, 0.95, 0.9], [1.1, 1.05, 0.8], [0.9, 0.9, 1.0]];

function pushInstance(list, x, y, z, yaw, sx, sy, sz, rgb) {
  list.push(x, y, z, yaw, sx, sy, sz, 0, rgb[0], rgb[1], rgb[2], 0, 0, 0, 0, 0);
}

// Both faces of a vertical ribbon between z0(p) and z1(p).
function ribbon(mesh, points, z0, z1, col) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const a0 = [a[0], a[1], z0(a)], b0 = [b[0], b[1], z0(b)], a1 = [a[0], a[1], z1(a)], b1 = [b[0], b[1], z1(b)];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-4) continue;
    mesh.quad(a0, b0, b1, a1, col);
    mesh.quad(b0, a0, a1, b1, col);
  }
}

function runLength(run) {
  let s = 0;
  for (let i = 1; i < run.length; i++) s += Math.hypot(run[i].p[0] - run[i - 1].p[0], run[i].p[1] - run[i - 1].p[1]);
  return s;
}

function runAt(run, s) {
  let travelled = 0;
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i];
    const length = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
    if (travelled + length >= s || i === run.length - 1) {
      const t = length ? Math.min(1, Math.max(0, (s - travelled) / length)) : 0;
      const nx = a.n[0] + (b.n[0] - a.n[0]) * t, ny = a.n[1] + (b.n[1] - a.n[1]) * t;
      const nl = Math.hypot(nx, ny) || 1;
      return {
        p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
        n: [nx / nl, ny / nl], t: [(b.p[0] - a.p[0]) / (length || 1), (b.p[1] - a.p[1]) / (length || 1)],
      };
    }
    travelled += length;
  }
  return { p: run[0].p, n: run[0].n, t: [1, 0] };
}

// options: { buildings, streetlights, poles, shrubs, trees, sidewalks, guardrails } (all default true)
export function generateProps(scene, built, options = {}) {
  const map = scene.map ?? {};
  const opt = { buildings: true, streetlights: true, poles: true, shrubs: true, trees: true, sidewalks: true, guardrails: true, ...options };
  const geometries = built.geometries;
  const groundZ = built.groundZ;
  const occ = buildOccupancy(map, geometries);
  const placed = new PlacedGrid();
  const instances = Object.fromEntries(KIND_NAMES.map(name => [name, []]));
  const lamps = [];
  const mesh = new MeshBuilder();
  const counts = Object.fromEntries(KIND_NAMES.map(name => [name, 0]));
  const can = kind => counts[kind] < CAPS[kind];
  const add = (kind, x, y, z, yaw, sx, sy, sz, rgb) => {
    counts[kind]++;
    pushInstance(instances[kind], x, y, z, yaw, sx, sy, sz, rgb);
  };
  for (const head of built.signalHeads ?? []) placed.add(head.base[0], head.base[1], 1.2);
  const center = built.bounds.center;
  const span = Math.max(built.bounds.size, 60);

  const sides = [];
  for (const lane of map.lanes ?? []) {
    const g = geometries.get(lane.id);
    if (!g || g.center.length < 2) continue;
    const roadClass = lane.road_class ?? "road";
    if (roadClass === "tunnel") {
      tunnelLamps(mesh, g);
      continue;
    }
    const profile = PROFILE[roadClass] ?? PROFILE.road;
    for (const side of [1, -1]) {
      const edge = side > 0 ? g.left : g.right;
      const points = edge.map((p, i) => {
        const c = g.center[i];
        let nx = p[0] - c[0], ny = p[1] - c[1];
        let nl = Math.hypot(nx, ny);
        if (nl < 1e-3) {
          const a = g.center[Math.max(0, i - 1)], b = g.center[Math.min(g.center.length - 1, i + 1)];
          nx = -(b[1] - a[1]) * side; ny = (b[0] - a[0]) * side; nl = Math.hypot(nx, ny) || 1;
        }
        return { p: [p[0], p[1], p[2] ?? 0], n: [nx / nl, ny / nl] };
      });
      const sidewalk = opt.sidewalks ? profile.sidewalk ?? 0 : 0;
      const free = points.map(({ p, n }) => {
        if (occ.blocked(p[0] + n[0] * 1.0, p[1] + n[1] * 1.0, 0.25)) return false;
        if (sidewalk && occ.blocked(p[0] + n[0] * (sidewalk + 0.4), p[1] + n[1] * (sidewalk + 0.4), 0.2)) return false;
        return true;
      });
      const runs = [];
      let current = [];
      for (let i = 0; i < points.length; i++) {
        if (free[i]) current.push({ ...points[i], elevated: points[i].p[2] - groundZ > 0.45 });
        else { if (current.length >= 2) runs.push(current); current = []; }
      }
      if (current.length >= 2) runs.push(current);
      const rng = mulberry32(hashString(`${lane.id}|${side}`));
      // One side per carriageway for utility poles: lanes heading roughly east/north take them.
      const dir = [g.center.at(-1)[0] - g.center[0][0], g.center.at(-1)[1] - g.center[0][1]];
      const poleSide = side < 0 && dir[0] + dir[1] * 0.7 >= 0;
      for (const run of runs) sides.push({ lane, roadClass, profile, run, rng, sidewalk, poleSide });
    }
  }

  // Pass 1: sidewalks, guardrails, street lights (they constrain later props).
  for (const { roadClass, profile, run, rng, sidewalk } of sides) {
    const elevated = run.some(item => item.elevated);
    if (sidewalk && !elevated) sidewalkMesh(mesh, run, sidewalk);
    if (opt.guardrails && profile.guardrail !== undefined && !(roadClass === "bridge" && elevated)) guardrailMesh(mesh, run, profile.guardrail);
    const lift = sidewalk && !elevated ? 0.15 : 0;
    if (opt.streetlights && profile.lights) {
      const length = runLength(run);
      for (let s = profile.lights * (0.3 + rng() * 0.4); s < length - 2 && can("streetlight"); s += profile.lights * (0.9 + rng() * 0.2)) {
        const { p, n } = runAt(run, s);
        const offset = roadClass === "bridge" && elevated ? -0.1 : sidewalk ? 0.55 : Math.max(0.8, profile.guardrail ?? 0) + 0.4;
        const x = p[0] + n[0] * offset, y = p[1] + n[1] * offset;
        if (occ.blocked(x, y, 0.3) || !placed.free(x, y, 1.0)) continue;
        placed.add(x, y, 1.0);
        const yaw = Math.atan2(-n[1], -n[0]);
        const z = p[2] + lift;
        add("streetlight", x, y, z, yaw, 1, 1, 1, [1, 1, 1]);
        lamps.push(x - n[0] * 1.8, y - n[1] * 1.8, z + 7.42);
      }
    }
  }

  // Pass 2: buildings (town/urban frontages, rural houses), then street trees, poles, vegetation.
  for (const { roadClass, profile, run, rng, sidewalk, poleSide } of sides) {
    const elevated = run.some(item => item.elevated);
    const length = runLength(run);
    if (opt.buildings && profile.buildings && !elevated) {
      const spec = profile.buildings;
      let s = rng() * 4;
      while (s < length - 6 && can("building")) {
        let w = spec.width[0] + rng() * (spec.width[1] - spec.width[0]);
        let d = spec.depth[0] + rng() * (spec.depth[1] - spec.depth[0]);
        const setback = sidewalk + 0.4 + rng() * 2.6;
        // Taller towards the scene centre for urban districts.
        const centrality = 1 - Math.min(1, Math.hypot(run[0].p[0] - center[0], run[0].p[1] - center[1]) / span);
        const floors = Math.round(spec.floors[0] + (spec.floors[1] - spec.floors[0]) * Math.pow(rng(), 1.6) * (roadClass === "urban" ? 0.5 + centrality : 1));
        const h = 3.6 + Math.max(1, floors - 1) * 3.2;
        let placedOne = false;
        for (let attempt = 0; attempt < 2 && !placedOne; attempt++) {
          if (s + w > length) w = Math.max(6, length - s);
          const mid = runAt(run, s + w / 2);
          const yaw = Math.atan2(mid.t[1], mid.t[0]);
          const cx = mid.p[0] + mid.n[0] * (setback + d / 2), cy = mid.p[1] + mid.n[1] * (setback + d / 2);
          if (buildingFits(occ, placed, cx, cy, yaw, w, d)) {
            placed.addFootprint(cx, cy, yaw, w, d);
            add("building", cx, cy, groundZ, yaw, w, d, h, hexToRgb(WALLS[Math.floor(rng() * WALLS.length)]));
            placedOne = true;
          } else {
            w *= 0.65;
            d *= 0.6;
          }
        }
        s += placedOne ? w + 0.3 + rng() * 2.5 : 5;
      }
    }
    if (opt.buildings && profile.houses && !elevated) {
      for (let s = rng() * profile.houses.spacing; s < length && can("building"); s += profile.houses.spacing * (0.7 + rng() * 0.6)) {
        if (rng() > profile.houses.p) continue;
        const { p, n, t } = runAt(run, s);
        const w = 8 + rng() * 6, d = 7 + rng() * 5, off = 12 + rng() * 12;
        const cx = p[0] + n[0] * (off + d / 2), cy = p[1] + n[1] * (off + d / 2);
        const yaw = Math.atan2(t[1], t[0]);
        if (!buildingFits(occ, placed, cx, cy, yaw, w, d)) continue;
        placed.addFootprint(cx, cy, yaw, w, d);
        add("building", cx, cy, groundZ, yaw, w, d, 3.6 + rng() * 3.2, hexToRgb(WALLS[Math.floor(rng() * WALLS.length)]));
      }
    }
    if (opt.trees && profile.streetTrees && sidewalk && !elevated) {
      for (let s = profile.streetTrees * rng(); s < length && can("tree"); s += profile.streetTrees * (0.85 + rng() * 0.3)) {
        if (rng() > 0.62) continue;
        const { p, n } = runAt(run, s);
        const off = sidewalk - 0.8;
        const x = p[0] + n[0] * off, y = p[1] + n[1] * off;
        if (occ.blocked(x, y, 0.4) || !placed.free(x, y, 1.6)) continue;
        placed.add(x, y, 1.6);
        const k = 0.6 + rng() * 0.25;
        add("tree", x, y, p[2] + 0.15, rng() * 6.28, k, k, k * (0.9 + rng() * 0.25), LEAF[Math.floor(rng() * LEAF.length)]);
      }
    }
    if (opt.poles && profile.poles && poleSide && !elevated) {
      let previous = null;
      for (let s = rng() * profile.poles; s < length && can("pole"); s += profile.poles * (0.92 + rng() * 0.16)) {
        const { p, n, t } = runAt(run, s);
        const off = 2.2;
        const x = p[0] + n[0] * off, y = p[1] + n[1] * off;
        if (occ.blocked(x, y, 0.5) || !placed.free(x, y, 0.8)) { previous = null; continue; }
        placed.add(x, y, 0.8);
        const yaw = Math.atan2(t[1], t[0]);
        add("pole", x, y, p[2], yaw, 1, 1, 1, [1, 1, 1]);
        const current = { x, y, z: p[2], n: [-Math.sin(yaw), Math.cos(yaw)] };
        if (previous && Math.hypot(x - previous.x, y - previous.y) < profile.poles * 1.6) wires(mesh, previous, current);
        previous = current;
      }
    }
    const vegetation = [["tree", profile.trees], ["conifer", profile.conifers], ["shrub", profile.shrubs]];
    for (const [kind, spec] of vegetation) {
      // Vegetation grows at the foot of embankments (no terrain mesh), but not under bridges.
      if (!spec || (elevated && roadClass === "bridge")) continue;
      if (kind === "shrub" ? !opt.shrubs : !opt.trees) continue;
      const radius = kind === "shrub" ? 0.9 : 2.0;
      // Low-frequency density so vegetation forms groves and clearings rather than an even line.
      const seedX = rng() * 1000;
      for (let s = rng() * spec.spacing; s < length && can(kind); s += spec.spacing * (0.6 + rng() * 0.8)) {
        const grove = 0.5 + 0.5 * Math.sin(s * 0.021 + seedX) * Math.sin(s * 0.0073 + seedX * 0.3);
        if (rng() > spec.p * (0.35 + 1.1 * grove)) continue;
        const { p, n, t } = runAt(run, s);
        if (p[2] - groundZ > 12) continue;
        const off = spec.offset[0] + Math.pow(rng(), 1.3) * (spec.offset[1] - spec.offset[0]) + Math.max(0, p[2] - groundZ) * 0.6;
        const along = (rng() - 0.5) * spec.spacing;
        const x = p[0] + n[0] * off + t[0] * along, y = p[1] + n[1] * off + t[1] * along;
        if (occ.blocked(x, y, radius + 0.6) || !placed.free(x, y, radius)) continue;
        placed.add(x, y, radius);
        const k = kind === "shrub" ? 0.7 + rng() * 0.6 : 0.75 + rng() * 0.6;
        add(kind, x, y, groundZ, rng() * 6.28, k, k, k * (0.85 + rng() * 0.35), LEAF[Math.floor(rng() * LEAF.length)]);
      }
    }
  }

  return {
    instances: Object.fromEntries(Object.entries(instances).map(([kind, list]) => [kind, new Float32Array(list)])),
    lamps: new Float32Array(lamps),
    staticMesh: mesh.toArray(),
    occupancy: occ,
  };
}

function buildingFits(occ, placed, cx, cy, yaw, w, d) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (const u of [-0.5, -0.25, 0, 0.25, 0.5]) {
    for (const v of [-0.5, 0, 0.5]) {
      const x = cx + u * w * c - v * d * s;
      const y = cy + u * w * s + v * d * c;
      if (occ.blocked(x, y, 1.0) || placed.hasFootprint(x, y) || !placed.free(x, y, 0.2)) return false;
    }
  }
  return true;
}

function sidewalkMesh(mesh, run, width) {
  const edge = run.map(item => item.p);
  const outer = run.map(item => [item.p[0] + item.n[0] * width, item.p[1] + item.n[1] * width, item.p[2]]);
  const curb = run.map(item => [item.p[0] + item.n[0] * 0.2, item.p[1] + item.n[1] * 0.2, item.p[2]]);
  const up = 0.15;
  mesh.material = MATERIAL.concrete;
  mesh.strip(edge.map(p => [p[0], p[1], p[2] + up]), curb.map(p => [p[0], p[1], p[2] + up]), color("#a9a8a1"), 0.002);
  ribbon(mesh, edge, p => p[2] - 0.02, p => p[2] + up, color("#9d9c95"));
  mesh.material = MATERIAL.paver;
  mesh.strip(curb.map(p => [p[0], p[1], p[2] + up]), outer.map(p => [p[0], p[1], p[2] + up]), color("#8f8c85"));
  mesh.material = MATERIAL.concrete;
  ribbon(mesh, outer, p => p[2] - 0.05, p => p[2] + up, color("#85837c"));
}

function guardrailMesh(mesh, run, offset) {
  const line = run.map(item => [item.p[0] + item.n[0] * offset, item.p[1] + item.n[1] * offset, item.p[2]]);
  mesh.material = MATERIAL.metal;
  ribbon(mesh, line, p => p[2] + 0.48, p => p[2] + 0.8, color("#aeb4b6"));
  let travelled = 0;
  let next = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= travelled + length) {
      const t = length ? (next - travelled) / length : 0;
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
      mesh.box([p[0], p[1], p[2] + 0.4], [0.1, 0.12, 0.8], yaw, color("#80878a"));
      next += 2;
    }
    travelled += length;
  }
}

function wires(mesh, a, b) {
  mesh.material = MATERIAL.generic;
  for (const off of [-0.95, 0, 0.95]) {
    const points = [];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      const sag = 0.45 * 4 * t * (1 - t);
      points.push([a.x + a.n[0] * off + (b.x + b.n[0] * off - a.x - a.n[0] * off) * t,
        a.y + a.n[1] * off + (b.y + b.n[1] * off - a.y - a.n[1] * off) * t, a.z + (b.z - a.z) * t + 8.86 - sag]);
    }
    ribbon(mesh, points, p => p[2] - 0.03, p => p[2], color("#2a2d2e"));
  }
}

function tunnelLamps(mesh, g) {
  const radius = g.width / 2 + 1.3;
  const height = radius * 0.85 + 0.2 - 0.12;
  let travelled = 0;
  let next = 4;
  for (let i = 1; i < g.center.length; i++) {
    const a = g.center[i - 1], b = g.center[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
    while (next <= travelled + length) {
      const t = length ? (next - travelled) / length : 0;
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t];
      for (const side of [-1, 1]) {
        const lx = -Math.sin(yaw) * side * radius * 0.55, ly = Math.cos(yaw) * side * radius * 0.55;
        mesh.box([p[0] + lx, p[1] + ly, p[2] + height * 0.86], [1.4, 0.18, 0.1], yaw, emissive("#fff1d6"), { bottom: true });
      }
      next += 9;
    }
    travelled += length;
  }
}

// Convert scenery point features (trees, lamps) to prop instances.
export function sceneryProps(scenery, occupancy, groundZ) {
  const instances = Object.fromEntries(KIND_NAMES.map(name => [name, []]));
  const lamps = [];
  for (const tree of scenery?.trees ?? []) {
    const [x, y] = tree.position ?? [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const h = Number.isFinite(tree.height) ? Math.min(40, Math.max(2, tree.height)) : 7 + (hashString(`${x},${y}`) % 50) / 10;
    const seed = hashString(`${x.toFixed(1)},${y.toFixed(1)}`);
    const conifer = seed % 5 === 0;
    const k = h / (conifer ? 8 : 6.3);
    const w = Math.min(k, 1.6) * (0.85 + (seed >>> 8 & 255) / 255 * 0.3);
    pushInstance(instances[conifer ? "conifer" : "tree"], x, y, groundZ, (seed >>> 4 & 1023) / 1023 * 6.28, w, w, k, LEAF[seed % LEAF.length]);
  }
  for (const lamp of scenery?.lamps ?? []) {
    const [x, y] = lamp.position ?? [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const near = occupancy?.nearest(x, y, 25);
    const yaw = near && near.distance > 0.3 ? Math.atan2(near.y - y, near.x - x) : 0;
    pushInstance(instances.streetlight, x, y, groundZ, yaw, 1, 1, 1, [1, 1, 1]);
    lamps.push(x + Math.cos(yaw) * 1.8, y + Math.sin(yaw) * 1.8, groundZ + 7.42);
  }
  return {
    instances: Object.fromEntries(Object.entries(instances).map(([kind, list]) => [kind, new Float32Array(list)])),
    lamps: new Float32Array(lamps),
  };
}

// --- drawing ---------------------------------------------------------------------------------------

const CHUNK = 128;

export class PropSystem {
  constructor(gl, programs) {
    this.gl = gl;
    this.programs = programs;
    this.models = new Map();   // kind -> [InstancedModel per LOD]
    this.glows = new Map();    // kind -> shared-instance glow view
    this.staging = new Map();  // kind -> [Float32Array per LOD]
    this.fill = new Map();     // kind -> [count per LOD]
    this.chunks = [];
    this.signature = NaN;
    this.drawn = 0;
    this.total = 0;
    this.lampCount = 0;
  }

  dispose() {
    for (const list of this.models.values()) for (const model of list) model.dispose();
    this.models.clear();
    this.glows.clear();
    this.staging.clear();
    this.fill.clear();
    this.chunks = [];
    this.signature = NaN;
    this.total = 0;
  }

  setData(data) {
    this.dispose();
    const chunks = new Map();
    const chunkFor = (x, y) => {
      const key = (Math.floor(x / CHUNK) + 32768) * 65536 + Math.floor(y / CHUNK) + 32768;
      let chunk = chunks.get(key);
      if (!chunk) {
        chunk = { lists: {}, lamps: [], minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
        chunks.set(key, chunk);
      }
      return chunk;
    };
    let total = 0;
    for (const kind of KIND_NAMES) {
      const array = data.instances?.[kind];
      if (!array?.length) continue;
      for (let o = 0; o < array.length; o += 16) {
        const x = array[o], y = array[o + 1], z = array[o + 2];
        const chunk = chunkFor(x, y);
        (chunk.lists[kind] ??= []).push(o);
        const extent = Math.max(array[o + 4], array[o + 5]) * (kind === "building" ? 0.75 : 2.2);
        chunk.minX = Math.min(chunk.minX, x - extent); chunk.maxX = Math.max(chunk.maxX, x + extent);
        chunk.minY = Math.min(chunk.minY, y - extent); chunk.maxY = Math.max(chunk.maxY, y + extent);
        chunk.minZ = Math.min(chunk.minZ, z);
        chunk.maxZ = Math.max(chunk.maxZ, z + (kind === "building" ? array[o + 6] : 10 * array[o + 6]));
      }
      total += array.length / 16;
      const lods = KINDS[kind].make().map(template => new InstancedModel(this.gl, this.programs, template));
      this.models.set(kind, lods);
      if (KINDS[kind].glow) this.glows.set(kind, lods[0].shareInstances(KINDS[kind].glow));
      this.staging.set(kind, lods.map(() => new Float32Array(array.length)));
      this.fill.set(kind, lods.map(() => 0));
    }
    const lamps = data.lamps ?? new Float32Array(0);
    for (let o = 0; o < lamps.length; o += 3) chunkFor(lamps[o], lamps[o + 1]).lamps.push(lamps[o], lamps[o + 1], lamps[o + 2]);
    this.chunks = [...chunks.values()].map(chunk => {
      const out = { ...chunk, kinds: [] };
      for (const kind of KIND_NAMES) {
        const offsets = chunk.lists[kind];
        if (!offsets) continue;
        const source = data.instances[kind];
        const packed = new Float32Array(offsets.length * 16);
        offsets.forEach((offset, i) => packed.set(source.subarray(offset, offset + 16), i * 16));
        out.kinds.push({ kind, index: KIND_NAMES.indexOf(kind), data: packed });
      }
      if (!Number.isFinite(out.minX)) {
        out.minX = out.maxX = chunk.lamps[0] ?? 0;
        out.minY = out.maxY = chunk.lamps[1] ?? 0;
        out.minZ = out.maxZ = chunk.lamps[2] ?? 0;
      }
      out.cx = (out.minX + out.maxX) / 2;
      out.cy = (out.minY + out.maxY) / 2;
      out.cz = (out.minZ + out.maxZ) / 2;
      out.radius = Math.hypot(out.maxX - out.minX, out.maxY - out.minY, out.maxZ - out.minZ) / 2 + 2;
      out.lamps = new Float32Array(chunk.lamps);
      return out;
    });
    this.total = total;
    this.lampCount = lamps.length / 3;
  }

  // Frustum culling per chunk and distance LOD; GPU buffers are refilled only when the visible set changes.
  update(viewProj, eye, lodScale) {
    const m = viewProj;
    let signature = 7;
    for (let c = 0; c < this.chunks.length; c++) {
      const chunk = this.chunks[c];
      chunk.lod = -1;
      const { cx, cy, cz, radius } = chunk;
      const cw = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
      if (cw < -radius) continue;
      const px = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
      const py = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
      const margin = Math.max(cw, 0) * 1.15 + radius * 2.2;
      if (Math.abs(px) > margin || Math.abs(py) > margin) continue;
      const distance = Math.max(0, Math.hypot(cx - eye[0], cy - eye[1], cz - eye[2]) - radius);
      chunk.distance = distance;
      chunk.lod = 0;
      for (const entry of chunk.kinds) {
        const spec = KINDS[entry.kind];
        let lod = distance > spec.dist * lodScale ? -1 : spec.lod && distance > spec.lod * lodScale ? 1 : 0;
        entry.lod = lod;
        signature = (Math.imul(signature, 31) + c * 64 + entry.index * 4 + lod + 2) | 0;
      }
    }
    if (signature === this.signature) return;
    this.signature = signature;
    for (const counts of this.fill.values()) counts.fill(0);
    for (const chunk of this.chunks) {
      if (chunk.lod < 0) continue;
      for (const entry of chunk.kinds) {
        if (entry.lod < 0) continue;
        const counts = this.fill.get(entry.kind);
        const target = this.staging.get(entry.kind)[entry.lod];
        target.set(entry.data, counts[entry.lod] * 16);
        counts[entry.lod] += entry.data.length / 16;
      }
    }
    let drawn = 0;
    for (const [kind, models] of this.models) {
      const counts = this.fill.get(kind);
      const staging = this.staging.get(kind);
      models.forEach((model, lod) => {
        model.upload(staging[lod], counts[lod]);
        drawn += counts[lod];
      });
    }
    this.drawn = drawn;
  }

  draw() {
    for (const models of this.models.values()) for (const model of models) model.draw();
  }

  drawGlow() {
    for (const glow of this.glows.values()) glow.draw();
  }

  // Nearest lamp heads to a focus point, merged into the sorted list already in out (vec4 xyz+range per lamp,
  // squared distances alongside). Returns the new count.
  collectLamps(focus, radius, out, max, distances, count = 0) {
    const r2 = radius * radius;
    for (const chunk of this.chunks) {
      if (!chunk.lamps.length) continue;
      const dx = Math.max(0, Math.abs(focus[0] - chunk.cx) - (chunk.maxX - chunk.minX) / 2);
      const dy = Math.max(0, Math.abs(focus[1] - chunk.cy) - (chunk.maxY - chunk.minY) / 2);
      if (dx * dx + dy * dy > r2) continue;
      const lamps = chunk.lamps;
      for (let o = 0; o < lamps.length; o += 3) {
        const ex = lamps[o] - focus[0], ey = lamps[o + 1] - focus[1];
        const d = ex * ex + ey * ey;
        if (d > r2) continue;
        if (count === max && d >= distances[max - 1]) continue;
        let i = count < max ? count++ : max - 1;
        while (i > 0 && distances[i - 1] > d) {
          distances[i] = distances[i - 1];
          out[i * 4] = out[i * 4 - 4]; out[i * 4 + 1] = out[i * 4 - 3]; out[i * 4 + 2] = out[i * 4 - 2]; out[i * 4 + 3] = out[i * 4 - 1];
          i--;
        }
        distances[i] = d;
        out[i * 4] = lamps[o]; out[i * 4 + 1] = lamps[o + 1]; out[i * 4 + 2] = lamps[o + 2]; out[i * 4 + 3] = 22;
      }
    }
    return count;
  }
}

