// Real surroundings (OpenStreetMap, already in scene ENU metres) turned into a few merged static meshes:
//  - solids: buildings, rails and barriers, grouped in 250 m chunks with contiguous vertex ranges so the
//    renderer frustum-culls per chunk and merges neighbouring visible chunks into one draw call;
//  - flat: land-cover areas, water and rail ballast, drawn right after the ground without depth writes
//    (painter's order by layer) so they never fight the ground or the road surface;
//  - ground: extra ground plane where the scenery reaches beyond the scene's own ground.
// Trees and lamps become instanced props (see props.js sceneryProps).
import { MATERIAL, STRIDE, offsetPolyline } from "./geometry.js";
import { hexToRgb } from "./math.js";

export const SCENERY_CHUNK = 250;

const AREA_STYLE = {
  residential: ["#8d8a80", 1], commercial: ["#8f8786", 1], industrial: ["#8a8a84", 1], bare: ["#8e8470", 2],
  grass: ["#6f8a58", 3], farmland: ["#93915e", 2], forest: ["#4e6a42", 4], scrub: ["#6a7550", 4], wetland: ["#5f7a66", 4],
  sand: ["#c8b98f", 3], rock: ["#8c8a84", 3], pitch: ["#5f8f58", 5], parking: ["#55585a", 5],
};
const WATER = "#3f6377";
const BALLAST = "#6f6a62";
const PALETTES = {
  residential: ["#d8cfc0", "#c9b9a3", "#e6e0d4", "#b9a48c", "#d4c4b0", "#a88f78", "#cfc8bb", "#e2d6c2"],
  commercial: ["#a9b1b6", "#8e989e", "#c4c7c6", "#7f8a92", "#b8b2a6", "#9aa5ab"],
  industrial: ["#b4b6b2", "#9ea3a2", "#c8c6bc", "#8d9290"],
  civic: ["#cfc6b4", "#b9ad97", "#d8d2c4"],
  default: ["#c6bfb2", "#b3aa9b", "#d1cbc0", "#a59c8e", "#bdb6a9", "#9c968c"],
};
const KIND_PALETTE = {
  house: "residential", residential: "residential", apartments: "residential", detached: "residential", terrace: "residential",
  commercial: "commercial", office: "commercial", retail: "commercial", hotel: "commercial", industrial: "industrial",
  warehouse: "industrial", factory: "industrial", school: "civic", university: "civic", hospital: "civic", church: "civic",
  public: "civic", civic: "civic",
};
const ROOF = { gabled: "#7a5a4a", hipped: "#6f5446", pyramidal: "#6f5446", default: "#8b8d8b" };
const BARRIER = {
  wall: [2.0, 0.3, "#a19a8d", MATERIAL.concrete], fence: [1.5, 0.06, "#5d625f", MATERIAL.metal],
  guard_rail: [0.8, 0.08, "#aeb4b6", MATERIAL.metal], hedge: [1.4, 0.8, "#4f6b3c", MATERIAL.area],
  retaining_wall: [1.8, 0.5, "#8f8a80", MATERIAL.concrete], city_wall: [2.5, 1.2, "#9a8f7c", MATERIAL.concrete],
  default: [1.6, 0.25, "#9a958b", MATERIAL.concrete],
};
const NAMED = {
  white: "#f2f2ee", black: "#2a2a2a", grey: "#8c8c8c", gray: "#8c8c8c", darkgrey: "#555555", darkgray: "#555555",
  lightgrey: "#c8c8c8", lightgray: "#c8c8c8", silver: "#c0c0c0", red: "#a84a3c", darkred: "#7a2e26", brown: "#7a5a44",
  maroon: "#6e3b32", beige: "#d8ccb0", tan: "#c8ad86", yellow: "#d8c46a", orange: "#cf8a4a", cream: "#ece3c8",
  green: "#5c7c52", darkgreen: "#3d5a3a", blue: "#4f6f9a", lightblue: "#9fb8cf", pink: "#d6a5a0", sandstone: "#cdb88f",
  brick: "#9a5a44", ivory: "#eee8d5", khaki: "#c3b58a",
};

export function cssColor(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return hexToRgb(text);
  if (/^#[0-9a-f]{3}$/.test(text)) return hexToRgb(`#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`);
  const rgb = text.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
  if (rgb) return [rgb[1] / 255, rgb[2] / 255, rgb[3] / 255].map(v => Math.min(1, v));
  if (NAMED[text]) return hexToRgb(NAMED[text]);
  return null;
}

// Growable vertex writer in the 10-float layout (avoids huge JS arrays for 20k buildings).
class Writer {
  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity * STRIDE);
    this.length = 0;
    this.material = 0;
  }
  vertex(x, y, z, nx, ny, nz, rgb, a = 1) {
    if (this.length + STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const s = 1 + this.material;
    const d = this.data;
    const o = this.length;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = nx * s; d[o + 4] = ny * s; d[o + 5] = nz * s;
    d[o + 6] = rgb[0]; d[o + 7] = rgb[1]; d[o + 8] = rgb[2]; d[o + 9] = a;
    this.length += STRIDE;
  }
  tri(a, b, c, rgb, n) {
    let nx, ny, nz;
    if (n) [nx, ny, nz] = n;
    else {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
    }
    this.vertex(a[0], a[1], a[2], nx, ny, nz, rgb);
    this.vertex(b[0], b[1], b[2], nx, ny, nz, rgb);
    this.vertex(c[0], c[1], c[2], nx, ny, nz, rgb);
  }
  quad(a, b, c, d, rgb, n) {
    this.tri(a, b, c, rgb, n);
    this.tri(a, c, d, rgb, n);
  }
  box(cx, cy, z0, length, width, height, yaw, rgb) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const hx = length / 2, hy = width / 2;
    const p = (x, y, z) => [cx + x * c - y * s, cy + x * s + y * c, z];
    const z1 = z0 + height;
    const b = [p(-hx, -hy, z0), p(hx, -hy, z0), p(hx, hy, z0), p(-hx, hy, z0)];
    const t = [p(-hx, -hy, z1), p(hx, -hy, z1), p(hx, hy, z1), p(-hx, hy, z1)];
    this.quad(t[0], t[1], t[2], t[3], rgb);
    this.quad(b[0], b[1], t[1], t[0], rgb);
    this.quad(b[1], b[2], t[2], t[1], rgb);
    this.quad(b[2], b[3], t[3], t[2], rgb);
    this.quad(b[3], b[0], t[0], t[3], rgb);
  }
  result() { return this.data.subarray(0, this.length); }
}

function cleanRing(points) {
  const out = [];
  for (const p of points ?? []) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out.at(-1);
    if (last && Math.abs(last[0] - p[0]) < 1e-3 && Math.abs(last[1] - p[1]) < 1e-3) continue;
    out.push([p[0], p[1]]);
  }
  if (out.length > 1 && Math.abs(out[0][0] - out.at(-1)[0]) < 1e-3 && Math.abs(out[0][1] - out.at(-1)[1]) < 1e-3) out.pop();
  return out;
}

function signedArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return area / 2;
}

function ccw(ring) {
  return signedArea(ring) < 0 ? ring.slice().reverse() : ring;
}

// Reduce very long rings (large land-cover polygons) before ear clipping.
function decimate(ring, max) {
  if (ring.length <= max) return ring;
  const step = ring.length / max;
  const out = [];
  for (let k = 0; k < max; k++) out.push(ring[Math.floor(k * step)]);
  return out;
}

// Ear clipping for simple CCW polygons (concave allowed, no holes). Returns index triples.
export function triangulate(ring) {
  const n = ring.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];
  const prev = new Int32Array(n), next = new Int32Array(n);
  for (let i = 0; i < n; i++) { prev[i] = (i + n - 1) % n; next[i] = (i + 1) % n; }
  const out = [];
  let remaining = n;
  let i = 0;
  let stall = 0;
  const cross = (a, b, c) => (ring[b][0] - ring[a][0]) * (ring[c][1] - ring[a][1]) - (ring[b][1] - ring[a][1]) * (ring[c][0] - ring[a][0]);
  const insideTri = (a, b, c, p) => {
    const [px, py] = ring[p];
    const d1 = (ring[b][0] - ring[a][0]) * (py - ring[a][1]) - (ring[b][1] - ring[a][1]) * (px - ring[a][0]);
    const d2 = (ring[c][0] - ring[b][0]) * (py - ring[b][1]) - (ring[c][1] - ring[b][1]) * (px - ring[b][0]);
    const d3 = (ring[a][0] - ring[c][0]) * (py - ring[c][1]) - (ring[a][1] - ring[c][1]) * (px - ring[c][0]);
    return d1 >= 0 && d2 >= 0 && d3 >= 0;
  };
  while (remaining > 3) {
    const a = prev[i], b = i, c = next[i];
    let ear = cross(a, b, c) > 1e-9;
    if (ear) {
      for (let p = next[c]; p !== a; p = next[p]) {
        const same = (ring[p][0] === ring[a][0] && ring[p][1] === ring[a][1]) || (ring[p][0] === ring[b][0] && ring[p][1] === ring[b][1])
          || (ring[p][0] === ring[c][0] && ring[p][1] === ring[c][1]);
        if (!same && insideTri(a, b, c, p)) { ear = false; break; }
      }
    }
    if (ear) {
      out.push(a, b, c);
      next[a] = c;
      prev[c] = a;
      remaining--;
      i = c;
      stall = 0;
    } else {
      i = next[i];
      if (++stall > remaining) {
        // Degenerate or self-intersecting input: fan the rest so the cap is not left open.
        for (let p = next[next[i]]; p !== i; p = next[p]) out.push(i, prev[p], p);
        return out;
      }
    }
  }
  out.push(prev[i], i, next[i]);
  return out;
}

function pickColor(building) {
  const css = cssColor(building.colour ?? building.color);
  if (css) return css;
  const palette = PALETTES[KIND_PALETTE[building.kind] ?? "default"];
  const v = Number.isFinite(building.variation) ? building.variation : 0.5;
  return hexToRgb(palette[Math.min(palette.length - 1, Math.floor(v * palette.length))]);
}

function addBuilding(w, building, groundZ) {
  const ring = ccw(cleanRing(building.footprint));
  if (ring.length < 3 || Math.abs(signedArea(ring)) < 2) return false;
  const levels = Number.isFinite(building.levels) && building.levels > 0 ? building.levels : null;
  const height = Number.isFinite(building.height) && building.height > 0 ? building.height : levels ? levels * 3.1 + 1 : 8;
  const minHeight = Number.isFinite(building.min_height) ? Math.max(0, building.min_height) : 0;
  if (height <= minHeight + 0.3) return false;
  const base = groundZ + minHeight;
  const top = groundZ + height;
  const wall = pickColor(building);
  const floorH = Math.min(5.5, Math.max(2.6, levels ? (height - minHeight) / levels : 3.2));
  const roofKind = building.roof ?? "flat";
  let eave = top;
  let ridge = null;
  // Pitched roofs on (near-)rectangular footprints; other shapes keep a flat cap.
  if (ring.length === 4 && roofKind !== "flat" && roofKind !== "skillion") {
    const e0 = Math.hypot(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
    const e1 = Math.hypot(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
    const rise = Math.min(Math.min(e0, e1) * 0.35, (height - minHeight) * 0.45, 5);
    if (rise > 0.6) {
      eave = top - rise;
      ridge = { rise, alongFirst: e0 >= e1 };
    }
  }
  w.material = MATERIAL.wall + floorH / 10;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    const n = [dy / l, -dx / l, 0];
    w.quad([a[0], a[1], base], [b[0], b[1], base], [b[0], b[1], eave], [a[0], a[1], eave], wall, n);
  }
  const roofRgb = ridge ? hexToRgb(ROOF[roofKind] ?? ROOF.gabled) : wall.map(v => v * 0.72 + 0.08);
  w.material = MATERIAL.roof;
  if (!ridge) {
    const tris = triangulate(ring);
    for (let k = 0; k < tris.length; k += 3) {
      const a = ring[tris[k]], b = ring[tris[k + 1]], c = ring[tris[k + 2]];
      w.tri([a[0], a[1], top], [b[0], b[1], top], [c[0], c[1], top], roofRgb, [0, 0, 1]);
    }
    if (minHeight > 0) {
      for (let k = 0; k < tris.length; k += 3) {
        const a = ring[tris[k]], b = ring[tris[k + 1]], c = ring[tris[k + 2]];
        w.tri([a[0], a[1], base], [c[0], c[1], base], [b[0], b[1], base], wall, [0, 0, -1]);
      }
    }
    return true;
  }
  // Gable along the longer axis: ridge over the midpoints of the two short edges.
  const [p0, p1, p2, p3] = ridge.alongFirst ? ring : [ring[1], ring[2], ring[3], ring[0]];
  const m0 = [(p3[0] + p0[0]) / 2, (p3[1] + p0[1]) / 2, top];
  const m1 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, top];
  const e = pt => [pt[0], pt[1], eave];
  w.quad(e(p0), e(p1), m1, m0, roofRgb);
  w.quad(e(p2), e(p3), m0, m1, roofRgb);
  w.material = MATERIAL.wall + floorH / 10;
  w.tri(e(p1), e(p2), m1, wall);
  w.tri(e(p3), e(p0), m0, wall);
  return true;
}

function flatPolygon(w, ring, z, rgb) {
  ring = ccw(decimate(cleanRing(ring), 600));
  if (ring.length < 3) return;
  const tris = triangulate(ring);
  for (let k = 0; k < tris.length; k += 3) {
    const a = ring[tris[k]], b = ring[tris[k + 1]], c = ring[tris[k + 2]];
    w.tri([a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z], rgb, [0, 0, 1]);
  }
}

function flatRibbon(w, line, width, z, rgb) {
  const points = cleanRing(line).map(p => [p[0], p[1], z]);
  if (points.length < 2) return;
  const { left, right } = offsetPolyline(points, width / 2, -width / 2);
  for (let i = 1; i < points.length; i++) w.quad(right[i - 1], right[i], left[i], left[i - 1], rgb, [0, 0, 1]);
}

export function buildScenery(scenery, { groundZ = 0, groundRect = null } = {}) {
  const chunkWriters = new Map();
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (x, y) => {
    if (x < bounds.minX) bounds.minX = x; if (x > bounds.maxX) bounds.maxX = x;
    if (y < bounds.minY) bounds.minY = y; if (y > bounds.maxY) bounds.maxY = y;
  };
  const writerAt = (x, y) => {
    const i = Math.floor(x / SCENERY_CHUNK), j = Math.floor(y / SCENERY_CHUNK);
    const key = (i + 32768) * 65536 + (j + 32768);
    let entry = chunkWriters.get(key);
    if (!entry) chunkWriters.set(key, entry = { writer: new Writer(2048), i, j });
    return entry.writer;
  };
  const counts = { buildings: 0, areas: 0, water: 0, railways: 0, barriers: 0 };

  for (const building of scenery?.buildings ?? []) {
    const ring = building.footprint;
    if (!(ring?.length >= 3)) continue;
    let cx = 0, cy = 0;
    for (const p of ring) { cx += p[0]; cy += p[1]; grow(p[0], p[1]); }
    if (addBuilding(writerAt(cx / ring.length, cy / ring.length), building, groundZ)) counts.buildings++;
  }

  for (const barrier of scenery?.barriers ?? []) {
    const line = cleanRing(barrier.line);
    const [height, thickness, hex, material] = BARRIER[barrier.kind] ?? BARRIER.default;
    const rgb = hexToRgb(hex);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.05) continue;
      const w = writerAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      w.material = material;
      w.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, groundZ, length + thickness * 0.5, thickness, height, Math.atan2(b[1] - a[1], b[0] - a[0]), rgb);
      grow(a[0], a[1]);
    }
    counts.barriers++;
  }

  // Flat layers in painter's order: land cover by layer, water, rail ballast.
  const flat = new Writer(4096);
  const lift = 0.003;
  const areas = (scenery?.areas ?? []).map(area => ({ area, style: AREA_STYLE[area.kind] ?? ["#7f8670", 1] }))
    .sort((a, b) => a.style[1] - b.style[1]);
  for (const { area, style } of areas) {
    if (!(area.polygon?.length >= 3)) continue;
    flat.material = area.kind === "parking" ? MATERIAL.asphalt : MATERIAL.area;
    flatPolygon(flat, area.polygon, groundZ + lift, hexToRgb(style[0]));
    for (const p of area.polygon) grow(p[0], p[1]);
    counts.areas++;
  }
  flat.material = MATERIAL.water;
  for (const water of scenery?.water ?? []) {
    if (water.polygon?.length >= 3) flatPolygon(flat, water.polygon, groundZ + lift, hexToRgb(WATER));
    else if (water.line?.length >= 2) flatRibbon(flat, water.line, Math.max(1, water.width ?? 4), groundZ + lift, hexToRgb(WATER));
    else continue;
    counts.water++;
  }
  flat.material = MATERIAL.gravel;
  const rails = [];
  for (const railway of scenery?.railways ?? []) {
    if (railway.tunnel) continue;
    const line = cleanRing(railway.line);
    if (line.length < 2) continue;
    const gauge = railway.kind === "tram" || railway.kind === "light_rail" ? 1.435 : 1.067;
    flatRibbon(flat, line, railway.kind === "tram" ? 2.2 : 3.4, groundZ + lift, hexToRgb(BALLAST));
    rails.push({ line, gauge, z: groundZ + (railway.bridge ? 0.02 : 0) });
    counts.railways++;
  }
  const railRgb = hexToRgb("#8d8f8f");
  for (const { line, gauge, z } of rails) {
    const points = line.map(p => [p[0], p[1], z]);
    for (const offset of [gauge / 2, -gauge / 2]) {
      const { left } = offsetPolyline(points, offset, 0);
      for (let i = 1; i < left.length; i++) {
        const a = left[i - 1], b = left[i];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < 0.05) continue;
        const w = writerAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        w.material = MATERIAL.metal;
        w.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z, length, 0.09, 0.15, Math.atan2(b[1] - a[1], b[0] - a[0]), railRgb);
      }
    }
  }

  // Concatenate chunks into one buffer with contiguous ranges, sorted for spatial locality.
  const entries = [...chunkWriters.values()].sort((a, b) => a.i - b.i || a.j - b.j);
  let total = 0;
  for (const entry of entries) total += entry.writer.length;
  const solids = new Float32Array(total);
  const chunks = [];
  let offset = 0;
  for (const entry of entries) {
    const data = entry.writer.result();
    solids.set(data, offset);
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let o = 0; o < data.length; o += STRIDE) {
      const x = data[o], y = data[o + 1], z = data[o + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    chunks.push({
      first: offset / STRIDE, count: data.length / STRIDE,
      cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, cz: (minZ + maxZ) / 2,
      radius: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + 1,
    });
    offset += data.length;
  }

  // Ground beyond the scene's own ground rectangle (four quads around it).
  let ground = new Float32Array(0);
  if (Number.isFinite(bounds.minX) && groundRect) {
    const g = new Writer(64);
    g.material = MATERIAL.ground;
    const rgb = hexToRgb("#6c7764");
    const X0 = Math.min(groundRect.x0, bounds.minX - 40), Y0 = Math.min(groundRect.y0, bounds.minY - 40);
    const X1 = Math.max(groundRect.x1, bounds.maxX + 40), Y1 = Math.max(groundRect.y1, bounds.maxY + 40);
    const { x0, y0, x1, y1 } = groundRect;
    const z = groundZ;
    const up = [0, 0, 1];
    const rect = (ax, ay, bx, by) => { if (bx - ax > 0.01 && by - ay > 0.01) g.quad([ax, ay, z], [bx, ay, z], [bx, by, z], [ax, by, z], rgb, up); };
    rect(X0, Y0, X1, y0);
    rect(X0, y1, X1, Y1);
    rect(X0, y0, x0, y1);
    rect(x1, y0, X1, y1);
    ground = g.result().slice();
  }

  return { solids, chunks, flat: flat.result().slice(), ground, counts, bounds };
}
