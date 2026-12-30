// Roadside objects for the realistic mode, generated deterministically from the scene map: street lights, curbs and sidewalks,
// guardrails and tunnel lamps. No hand-coded trees, shrubs, houses or poles (user rule 2026-12-23: no unrealistic models).
// Everything is placed outside lane boundaries and checked against an occupancy index of lanes, junction movements, crosswalks and
// other areas. Point-like props are instanced and chunked for frustum culling; continuous pieces go into one static mesh.
import { InstancedModel } from "./gl.js";
import { MATERIAL, MeshBuilder, color, emissive, nearestStation } from "./geometry.js";
import { runsOnAt } from "./junction-paint.js";
import { hashString, mulberry32 } from "./math.js";
import { TemplateBuilder, addCurvedGuardrail, glowSprites } from "./models.js";
import { KERB_M } from "./scenery.js";

// --- templates (metres; x forward, y left, z up; iDims is a per-instance scale) ---------------------

function streetlightTemplate() {
  const b = new TemplateBuilder();
  const metal = "#7c8284";
  b.tube([0, 0, 0], [0, 0, 0.065], 0.18, "#5f6466", 0, { endRadius: 0.16, sections: 12 });
  b.tube([0, 0, 0.06], [0, 0, 0.45], 0.125, metal, 0, { endRadius: 0.086, sections: 10 });
  b.tube([0, 0, 0.42], [0, 0, 6.46], 0.082, metal, 0, { endRadius: 0.057, sections: 10 });
  const arm = Array.from({ length: 9 }, (_, index) => {
    const angle = index * Math.PI / 16;
    const radius = 0.057 - 0.019 * index / 8;
    const x = 1.32 * (1 - Math.cos(angle)), z = 6.45 + 1.25 * Math.sin(angle);
    return Array.from({ length: 10 }, (_, station) => {
      const section = station * Math.PI / 5;
      const radial = radius * Math.cos(section);
      return [x + radial * Math.cos(angle), radius * Math.sin(section), z - radial * Math.sin(angle)];
    });
  });
  b.loft(arm, metal);
  b.ellipsoid([1.74, 0, 7.625], [0.43, 0.199, 0.122], "#3b3f41", 0, { sections: 12, rings: 6 });
  b.ellipsoid([1.80, 0, 7.541], [0.32, 0.146, 0.070], "#ffffff", 5, { sections: 10, rings: 4 });
  return b.result();
}
const STREETLIGHT_TOP_M = 7.747; // the model's highest point, for lamps the map gives a height
const STREETLIGHT_GLOW = glowSprites([{ p: [1.8, 0, 7.42], kind: 2, rgb: [1.0, 0.8, 0.55] }]);

// kind -> { templates per LOD, lod switch distance, max draw distance (m, scaled by quality) }
const KINDS = {
  streetlight: { make: () => [streetlightTemplate()], lod: 0, dist: 800, glow: STREETLIGHT_GLOW },
};
const KIND_NAMES = Object.keys(KINDS);
const CAPS = { streetlight: 15000 };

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
// holes: the open trenches. A road under the ground is not in the way of anything on it; a level way through a building is.
// groundZ: null where the land has its own heights: there a road is under the ground in a tunnel, at whatever height.
export function buildOccupancy(map, geometries, holes = [], groundZ = -Infinity) {
  const under = (point, road) => groundZ === null ? road.road_class === "tunnel" : (point[2] ?? 0) < groundZ - 0.05;
  const occ = new Occupancy(16);
  for (const hole of holes) occ.addPolygon(hole);
  for (const lane of map.lanes ?? []) {
    const g = geometries.get(lane.id);
    if (!g) continue;
    for (let i = 1; i < g.center.length; i++) {
      if (under(g.center[i - 1], lane) && under(g.center[i], lane)) continue;
      const half = Math.max(Math.hypot(g.left[i][0] - g.right[i][0], g.left[i][1] - g.right[i][1]),
        Math.hypot(g.left[i - 1][0] - g.right[i - 1][0], g.left[i - 1][1] - g.right[i - 1][1])) / 2;
      occ.addSegment(g.center[i - 1], g.center[i], half);
    }
  }
  // Turning traffic sweeps wider than its lane; where a road only runs on, nothing turns.
  const runsOn = runsOnAt(map), lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  for (const movement of map.movements ?? []) if (movement.path_m?.length >= 2 && !movement.path_m.every(point => under(point, movement))) {
    const from = lanes.get(movement.incoming_lane_id), to = lanes.get(movement.outgoing_lane_id);
    occ.addPolyline(movement.path_m, runsOn(from?.source_end_node) ? Math.max(from.width_m ?? 3.5, to?.width_m ?? 3.5) / 2 : 2.4);
  }
  for (const area of [...(map.crosswalks ?? []), ...(map.passing_places ?? []), ...(map.waiting_areas ?? [])]) {
    if (area.polygon_m?.length >= 3) occ.addPolygon(area.polygon_m);
    else if (area.path_m?.length >= 2) occ.addPolyline(area.path_m, 2);
  }
  for (const stop of map.stop_lines ?? []) if (stop.line_m?.length >= 2) occ.addPolyline(stop.line_m, 1.2);
  return occ;
}

// Small grid of placed point props (radius test).
class PlacedGrid {
  constructor() {
    this.cell = 6;
    this.points = new Map();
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
    return true;
  }
  add(x, y, r) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    let list = this.points.get(k);
    if (!list) this.points.set(k, list = []);
    list.push(x, y, r);
  }
}

// --- placement -------------------------------------------------------------------------------------

const PROFILE = {
  town: { sidewalk: 2.6, lights: 32 },
  urban: { sidewalk: 3.2, lights: 28 },
  parking: { lights: 30 },
  mountain: { guardrail: 0.45 },
  bridge: { guardrail: 0.35, lights: 42 },
  ramp: { guardrail: 0.45, lights: 46 },
  freeway: { guardrail: 0.6, lights: 52 },
};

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

// options: { streetlights, sidewalks, guardrails } (all default true)
export function generateProps(scene, built, options = {}) {
  const map = scene.map ?? {};
  const opt = { streetlights: true, sidewalks: true, guardrails: true, ...options };
  const geometries = built.geometries;
  const groundZ = built.groundZ;
  const occ = buildOccupancy(map, geometries, built.holes, built.terrain ? null : groundZ);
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
  for (const [x, y] of built.signalPosts ?? []) placed.add(x, y, 1.2);

  // In a tunnel through a hill they hang in two rows from the lining, whatever lanes run through it.
  if (built.terrain) for (const { points, width } of built.lined) tunnelLamps(mesh, { center: points, width }, null, -Infinity);
  const sides = [];
  for (const lane of map.lanes ?? []) {
    const g = geometries.get(lane.id);
    if (!g || g.center.length < 2) continue;
    const roadClass = lane.road_class ?? "road";
    if (roadClass === "tunnel") {
      if (!built.terrain) tunnelLamps(mesh, g, built.covered, groundZ);
      continue;
    }
    const profile = PROFILE[roadClass] ?? {};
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
      for (const run of runs) sides.push({ lane, roadClass, profile, run, rng, sidewalk });
    }
  }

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

  return {
    instances: Object.fromEntries(Object.entries(instances).map(([kind, list]) => [kind, new Float32Array(list)])),
    lamps: new Float32Array(lamps),
    staticMesh: mesh.toArray(),
    occupancy: occ,
  };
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
  if (line.length < 2) return;
  mesh.material = MATERIAL.metal;
  const stations = line.map((p, i) => [-1, 1].map(side =>
    [p[0] + side * run[i].n[0] * 0.13, p[1] + side * run[i].n[1] * 0.13, p[2]]));
  const [a, b] = line;
  const [nx, ny] = run[0].n;
  if ((b[1] - a[1]) * nx - (b[0] - a[0]) * ny < 0) stations.reverse();
  addCurvedGuardrail(mesh, { stations_m: stations, joined: [false, false] }, 0.8);
  let travelled = 0;
  let next = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= travelled + length) {
      const t = length ? (next - travelled) / length : 0;
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const end = [p[0], p[1], p[2] + 0.79];
      mesh.limb(p, end, 0.059, color("#80878a"), 0.054, 10);
      next += 2;
    }
    travelled += length;
  }
}

// Lamps only under a roof, not along the open ramps.
function tunnelLamps(mesh, g, covered, groundZ) {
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
      const under = !covered || covered.some(run => nearestStation(run.points, p).distance < 2);
      for (const side of under ? [-1, 1] : []) {
        const lx = -Math.sin(yaw) * side * radius * 0.55, ly = Math.cos(yaw) * side * radius * 0.55;
        const z = p[2] < groundZ - 0.05 ? Math.min(p[2] + height * 0.86, groundZ - 0.3) : p[2] + height * 0.86; // below the ground's underside
        const at = x => [p[0] + lx + Math.cos(yaw) * x, p[1] + ly + Math.sin(yaw) * x, z];
        mesh.limb(at(-0.70), at(0.70), 0.073, emissive("#fff1d6"), 0.073, 10);
      }
      next += 9;
    }
    travelled += length;
  }
}

// Height of the ground at a point beside the roads: the mapped footways are drawn a kerb above it (scenery.js).
export function footwayLift(scenery) {
  const footways = new Occupancy(16);
  for (const walk of scenery?.sidewalks ?? []) footways.addPolyline(walk.line, walk.width / 2);
  return (x, y) => footways.blocked(x, y, 0) ? KERB_M : 0;
}

// Mapped street lamps as prop instances. Mapped trees wait for a realistic model (user rule 2026-12-23) and are only counted.
// groundZ: the ground's height, or a function (x, y) of it where the land is not flat.
export function sceneryProps(scenery, occupancy, groundZ) {
  const ground = typeof groundZ === "function" ? groundZ : () => groundZ;
  const instances = Object.fromEntries(KIND_NAMES.map(name => [name, []]));
  const lamps = [], lift = footwayLift(scenery), roads = new Occupancy(16), omitted = {};
  for (const road of scenery?.roads ?? []) roads.addPolyline(road.line, road.half);
  for (const lamp of scenery?.lamps ?? []) {
    const [x, y] = lamp.position ?? [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const why = occupancy?.blocked(x, y, 0) ? "lamp in a lane" : roads.blocked(x, y, 0) ? "lamp on a mapped road" : null; // as other furniture
    if (why) { omitted[why] = (omitted[why] ?? 0) + 1; continue; }
    // Mapped direction first; else toward the nearest lane, else the nearest mapped road (assumed).
    const near = occupancy?.nearest(x, y, 25) ?? roads.nearest(x, y, 25);
    const yaw = lamp.yaw ?? (near && near.distance > 0.3 ? Math.atan2(near.y - y, near.x - x) : 0);
    const z = ground(x, y) + lift(x, y), s = lamp.height ? lamp.height / STREETLIGHT_TOP_M : 1;
    pushInstance(instances.streetlight, x, y, z, yaw, s, s, s, [1, 1, 1]);
    lamps.push(x + Math.cos(yaw) * 1.8 * s, y + Math.sin(yaw) * 1.8 * s, z + 7.42 * s);
  }
  return {
    instances: Object.fromEntries(Object.entries(instances).map(([kind, list]) => [kind, new Float32Array(list)])),
    lamps: new Float32Array(lamps), omitted,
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
      const spec = KINDS[kind];
      for (let o = 0; o < array.length; o += 16) {
        const x = array[o], y = array[o + 1], z = array[o + 2];
        const chunk = chunkFor(x, y);
        (chunk.lists[kind] ??= []).push(o);
        const extent = Math.max(array[o + 4], array[o + 5]) * 2.2;
        chunk.minX = Math.min(chunk.minX, x - extent); chunk.maxX = Math.max(chunk.maxX, x + extent);
        chunk.minY = Math.min(chunk.minY, y - extent); chunk.maxY = Math.max(chunk.maxY, y + extent);
        chunk.minZ = Math.min(chunk.minZ, z);
        chunk.maxZ = Math.max(chunk.maxZ, z + 10 * array[o + 6]);
      }
      total += array.length / 16;
      const lods = spec.make().map(template => new InstancedModel(this.gl, this.programs, template));
      this.models.set(kind, lods);
      if (spec.glow) this.glows.set(kind, lods[0].shareInstances(spec.glow));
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
  // spread: more than 1 for a longer lens than the views have (sensor-camera.js).
  update(viewProj, eye, lodScale, spread = 1) {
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
      const margin = Math.max(cw, 0) * 1.15 + radius * 2.2 * spread;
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
        out[i * 4] = lamps[o]; out[i * 4 + 1] = lamps[o + 1]; out[i * 4 + 2] = lamps[o + 2]; out[i * 4 + 3] = 32;
      }
    }
    return count;
  }
}

