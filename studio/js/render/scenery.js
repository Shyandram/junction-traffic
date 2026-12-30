// Real surroundings (OpenStreetMap, already in scene ENU metres) turned into a few merged static meshes:
//  - solids: buildings, rails and barriers, grouped in 250 m chunks with contiguous vertex ranges so the
//    renderer frustum-culls per chunk and merges neighbouring visible chunks into one draw call;
//  - flat: land-cover areas, water and rail ballast, drawn right after the ground without depth writes
//    (painter's order by layer) so they never fight the ground or the road surface;
//  - ground: extra ground plane where the scenery reaches beyond the scene's own ground.
// Trees and lamps become instanced props (see props.js sceneryProps).
import { countryData } from "../countries/index.js";
import { MATERIAL, RAIL_HEAD, STRIDE, densify, nearestStation, offsetPolyline, polylineLength, poseAlong } from "./geometry.js";
import { guardrailSection } from "./guardrail-section.js";
import { AREA_SURFACE, SURFACE, kerbParam, pavingParam } from "./surface-textures.js";
import { homeYards, weeds } from "../scenery/yards.js";
import { addArcade, addFacade } from "./building-parts.js";
import { frontageSteps } from "../scenery/frontage.js";
import { islandGrounds, laidRoad, pocketSteps } from "../scenery/pockets.js";
import { SLOT_M, wallFront } from "../scenery/shop-signs.js";
import { addGrounds, addSignedFronts, signSpans } from "./building-grounds.js";
import { addRoofParts, roofPlan } from "./building-roofs.js";
import { abroadTown, addAbroadFront, addChimney, addCornice, addRoofUnits, frontUnits, shopStretches, skirtRoof } from "./building-abroad.js";
import { SCHEME_STEP, addDownpipes, wallScheme } from "./wall-scheme.js";
import { houseLook, houseOf, houseRoof, mainFront, partyWalls, wallsOf } from "./house-look.js";
import { addBalconies, addCrown, addHouseParts } from "./house-parts.js";
import { roofOver } from "./roof-shape.js";
import { CITY_REGION, cityFace, cityLook, cityPaint, cityStreets } from "./city-fronts.js";
import { addCityRoof, addStationEntrance } from "./city-parts.js";
import { drawShape } from "./city-shapes.js";
import { footprintIndex, groundPlan, streetFinder, taiwanHeight } from "../scenery/building-front.js";
import { DRESS, DRESS_STEP, FACADE_BASE, FLAT_ROOF, GROUND, OPENING, WALL_MATERIALS, random, plotColour, storeyLayout, wallLook, wallRuns } from "./wall-looks.js";
import { hexToRgb, v3 } from "./math.js";
import { ROAD_COLORS } from "./scene-builder.js";
import { cutOut } from "./underpass.js";
import { drain } from "./deferred.js";
import { drape } from "../scenery/terrain.js";
import { coveredFaces, drawLandmark } from "./landmarks/index.js";

export const SCENERY_CHUNK = 250;
// [假設] How far from where the camera looks the houses of the first picture reach at the least; the rest follow it. From a
// seat or behind a car the view runs down the street, and a view from above takes in about as much ground as it is far away.
export const NEAR_HOUSES_M = 150, SEAT_HOUSES_M = 250, VIEW_HOUSES = 1.5;
export const DETAIL_CHUNK = 32;

const AREA_STYLE = {
  residential: ["#8d8a80", 1], commercial: ["#97918b", 1], industrial: ["#767a74", 1], bare: ["#7d7463", 2],
  school: ["#94847a", 2], civic: ["#9b9992", 2], religious: ["#968a7a", 2], market: ["#77736f", 2], station: ["#7c8086", 2],
  construction: ["#8a7357", 2], brownfield: ["#7b715c", 2], court: ["#6f7d78", 5],
  grass: ["#5a6b45", 3], farmland: ["#93915e", 2], forest: ["#4e6a42", 4], scrub: ["#6a7550", 4], wetland: ["#5f7a66", 4],
  sand: ["#c8b98f", 3], rock: ["#8c8a84", 3], pitch: ["#50703f", 5], parking: ["#55585a", 5],
};
const WATER = "#3f6377";
const BALLAST = "#6f6a62";
const ROOF = { gabled: "#7a5a4a", hipped: "#6f5446", pyramidal: "#6f5446", default: "#8b8d8b" };
// Visual cross-sections in metres. The map supplies the alignment and the feature kind.
const mirroredSection = side => [...side, ...side.slice().reverse().map(([width, z]) => [-width, z])];
const SOLID_BARRIERS = {
  wall: { color: "#a19a8d", section: mirroredSection([
    [0.15, 0], [0.15, 1.86], [0.178, 1.86], [0.19, 1.872], [0.19, 1.974], [0.186, 1.988], [0.175, 1.997], [0.163, 2],
  ]) },
  retaining_wall: { color: "#8f8a80", section: mirroredSection([
    [0.34, 0], [0.34, 0.07], [0.332, 0.118], [0.309, 0.17], [0.273, 0.215],
    [0.235, 0.265], [0.211, 0.32], [0.20, 0.386], [0.197, 1.743],
    [0.193, 1.767], [0.179, 1.786], [0.159, 1.797], [0.138, 1.8],
  ]) },
  city_wall: { color: "#9a8f7c", section: mirroredSection([
    [0.60, 0], [0.49, 2.29], [0.552, 2.29], [0.57, 2.308], [0.57, 2.464],
    [0.564, 2.484], [0.549, 2.496], [0.53, 2.5],
  ]) },
  default: { color: "#9a958b", section: mirroredSection([
    [0.125, 0], [0.125, 0.06], [0.111, 0.13], [0.093, 1.55],
    [0.089, 1.573], [0.077, 1.591], [0.058, 1.6],
  ]) },
};
const HEDGE_SECTION = mirroredSection([
  [0.31, 0], [0.34, 0.18], [0.385, 0.38], [0.422, 0.64], [0.44, 0.91], [0.424, 1.05],
  [0.383, 1.19], [0.326, 1.28], [0.263, 1.345], [0.183, 1.386], [0.089, 1.4],
]);
const GUARD_RAIL_SECTION = guardrailSection(0.26, 0.52, 0.80);
const circle = Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)]);
const FENCE_RAIL_SECTIONS = [0.28, 0.80, 1.33].map(z => circle.map(([x, y]) => [0.022 * x, z + 0.022 * y]));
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

export const painted = ([r, g, b]) => g > r + 0.03 || b > r + 0.03;
export const WALL_STRIDE = 8; // two vec4 per vertex of the solids, zero off buildings
// Growable vertex writer in the 10-float layout (avoids huge JS arrays for 20k buildings).
class Writer {
  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity * STRIDE);
    this.length = 0;
    this.material = 0;
    // Where on a building face the next vertices are (wall-textures.js): { o, t, b, bayW, floorH, look }, or null.
    this.face = null;
    this.walls = new Float32Array(capacity * WALL_STRIDE);
    this.raise = null;  // (x, y) -> how much higher a vertex is drawn than it is given, where the land is not flat
    this.land = null;   // { terrain, level }: triangles are laid on the land, as high over it as they are given over `level`
  }
  vertex(x, y, z, nx, ny, nz, rgb, a = 1, normalScale = 1 + this.material) {
    // No stone or concrete is green or blue: such a face is paint, which shows no grain (with concrete's it looked like turf).
    if (normalScale === 1 + MATERIAL.concrete && painted(rgb)) normalScale = 1 + MATERIAL.generic;
    if (this.length + STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
      const walls = new Float32Array(next.length / STRIDE * WALL_STRIDE);
      walls.set(this.walls);
      this.walls = walls;
    }
    const d = this.data;
    const o = this.length;
    d[o] = x; d[o + 1] = y; d[o + 2] = this.raise ? z + this.raise(x, y) : z;
    d[o + 3] = nx * normalScale; d[o + 4] = ny * normalScale; d[o + 5] = nz * normalScale;
    d[o + 6] = rgb[0]; d[o + 7] = rgb[1]; d[o + 8] = rgb[2]; d[o + 9] = a;
    const face = this.face;
    if (face) {
      // Metres along the face's two axes, then the bay width and storey height; the look, four numbers.
      const p = [x - face.o[0], y - face.o[1], z - face.o[2]];
      this.walls.set([v3.dot(p, face.t), v3.dot(p, face.b), face.bayW, face.floorH, ...face.look], o / STRIDE * WALL_STRIDE);
    }
    this.length += STRIDE;
  }
  tri(a, b, c, rgb, n) {
    if (this.land) {
      for (const piece of drape(this.land.terrain, a, b, c, this.land.level)) for (let i = 2; i < piece.length; i++) this.plainTri(piece[0], piece[i - 1], piece[i], rgb);
      return;
    }
    this.plainTri(a, b, c, rgb, n);
  }
  plainTri(a, b, c, rgb, n) {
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
  shadedQuad(points, normals, colors) {
    // The fragment shader reads the material from normal length. Interpolation
    // between these two directions is shortest at their midpoint.
    const midpoint = v3.scale(v3.add(normals[0], normals[1]), 0.5);
    const scale = (1.006 + this.material) / v3.length(midpoint);
    const smooth = scale < 1.995 + this.material;
    const flat = smooth ? null : v3.normalize(midpoint);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.vertex(...points[i], ...(flat ?? normals[i]), colors[i], 1, smooth ? scale : 1 + this.material);
    }
  }
  result() { return this.data.subarray(0, this.length); }
  wallResult() { return this.walls.subarray(0, this.length / STRIDE * WALL_STRIDE); }
}

function cleanRing(points, { keepClosure = false } = {}) {
  const out = [];
  for (const p of points ?? []) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out.at(-1);
    if (last && Math.abs(last[0] - p[0]) < 1e-3 && Math.abs(last[1] - p[1]) < 1e-3) continue;
    out.push([p[0], p[1]]);
  }
  if (out.length > 1 && Math.abs(out[0][0] - out.at(-1)[0]) < 1e-3 && Math.abs(out[0][1] - out.at(-1)[1]) < 1e-3) {
    if (keepClosure && out.length >= 4) out[out.length - 1] = out[0];
    else out.pop();
  }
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

const PARAPET_M = 0.9, PARAPET_WIDTH_M = 0.2;

function inset(ring, d) {
  return ring.map((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1, lb = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n0 = [-(p[1] - a[1]) / la, (p[0] - a[0]) / la], n1 = [-(b[1] - p[1]) / lb, (b[0] - p[0]) / lb];
    const k = d / Math.max(0.35, 1 + n0[0] * n1[0] + n0[1] * n1[1]);
    return [p[0] + (n0[0] + n1[0]) * k, p[1] + (n0[1] + n1[1]) * k];
  });
}

const insideRing = (ring, x, y) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Parapet of a flat roof. Stair heads, tanks and roof plant are not mapped and not drawn.
function addParapet(w, ring, roofZ, top, wall) {
  const inner = inset(ring, PARAPET_WIDTH_M);
  w.face = null;
  w.material = MATERIAL.concrete;
  const cap = wall.map(v => v * 0.6 + 0.2), side = wall.map(v => v * 0.6 + 0.12);
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length, a = ring[i], b = ring[j], c = inner[j], d = inner[i];
    w.quad([a[0], a[1], top], [b[0], b[1], top], [c[0], c[1], top], [d[0], d[1], top], cap, [0, 0, 1]);
    w.quad([c[0], c[1], roofZ], [d[0], d[1], roofZ], [d[0], d[1], top], [c[0], c[1], top], side);
  }
}

const inRing = (x, y, ring) => ring.reduce((within, [xi, yi], i) => { const [xj, yj] = ring.at(i - 1); return (yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi ? !within : within; }, false);

// The mapped ways through this building, widened to the lanes the simulation runs on them (capped at 6 m a side).
function openings(ring, id, passages, onRoad) {
  return passages.flatMap(passage => {
    if (passage.building !== undefined && passage.building !== id) return [];
    // An end that stops at or outside a front runs on, so walls and ceiling reach an oblique one; one deep inside stays. (6 m: the
    // widest the opening gets, below.)
    const on = (p, q) => { const l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
      const front = !inRing(p[0], p[1], ring) || nearestStation([...ring, ring[0]].map(c => [c[0], c[1], 0]), p).distance < 1;
      return [p[0] + (p[0] - q[0]) / l * (front ? 6 : 0), p[1] + (p[1] - q[1]) / l * (front ? 6 : 0), 0]; };
    const given = passage.line, way = { ...passage, line: [on(given[0], given[1]), ...given.slice(1, -1).map(p => [p[0], p[1], 0]), on(given.at(-1), given.at(-2))] };
    const inner = stretches(way.line, (x, y) => inRing(x, y, ring));
    let half = way.half;
    for (const [from, to] of inner) for (let s = from; s <= to; s += 2) {
      const { position: [x, y], yaw } = poseAlong(way.line, s);
      for (const side of [-1, 1]) for (let d = half; d <= 6 && onRoad(x - Math.sin(yaw) * d * side, y + Math.cos(yaw) * d * side, 0); d += 0.1) half = d;
    }
    return inner.length ? [{ ...way, half: half + 0.3, inner }] : [];
  });
}

// A footprint standing over an open trench is cut back to the wall on its own side (the overlap comes from the assumed lane width);
// one the middle of the trench runs through is left out. null: left out.
function trimToTrench(ring, trenches) {
  let out = ring;
  const side = ([a, b], p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  for (const quad of trenches) {
    const mid = [0, 1].map(k => quad.reduce((sum, p) => sum + p[k], 0) / 4);
    const edges = [[quad[0], quad[3]], [quad[1], quad[2]]];
    const over = edges.some(([a, b]) => [0, 0.25, 0.5, 0.75, 1].some(t => inRing(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, out)))
      || out.some(p => quad.every((a, i) => side([a, quad[(i + 1) % 4]], p) > 0));
    if (inRing(mid[0], mid[1], out)) return null;
    if (!over) continue;
    const centre = [0, 1].map(k => out.reduce((sum, p) => sum + p[k], 0) / out.length);
    const away = e => Math.hypot((e[0][0] + e[1][0]) / 2 - centre[0], (e[0][1] + e[1][1]) / 2 - centre[1]);
    const wall = away(edges[0]) < away(edges[1]) ? edges[0] : edges[1], trench = Math.sign(side(wall, mid));
    const kept = [];
    for (let i = 0; i < out.length; i++) {
      const p = out[i], q = out[(i + 1) % out.length], s = -trench * side(wall, p), t = -trench * side(wall, q);
      if (s >= 0) kept.push(p);
      if (s * t < 0) kept.push([p[0] + (q[0] - p[0]) * s / (s - t), p[1] + (q[1] - p[1]) * s / (s - t)]);
    }
    if (kept.length < 3) return null;
    out = kept;
  }
  return out;
}

// Side walls and ceiling of a way through a building.
function addLining(w, ring, way, groundZ, colour) {
  const line = way.line, top = groundZ + way.height;
  const offset = k => offsetPolyline(line, k * way.half, 0).left;
  for (const k of [1, -1]) {
    const side = offset(k);
    for (const [from, to] of stretches(side, (x, y) => inRing(x, y, ring))) {
      const cut = piece(side, from, to);
      if (k < 0) cut.reverse(); // the face looks into the way
      for (let i = 1; i < cut.length; i++) {
        const a = cut[i - 1], b = cut[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        w.quad([a[0], a[1], groundZ], [b[0], b[1], groundZ], [b[0], b[1], top], [a[0], a[1], top], colour, [(b[1] - a[1]) / l, (a[0] - b[0]) / l, 0]);
      }
    }
  }
  // The ceiling is the footprint over each stretch of the way, so it meets an oblique front with no gap.
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 0.01) continue;
    const u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let part = ring;
    // Along the way from a to b, across it half to each side (a little past the joints, so bends leave no sliver).
    for (const [n, limit] of [[u, u[0] * b[0] + u[1] * b[1] + 0.2], [[-u[0], -u[1]], -(u[0] * a[0] + u[1] * a[1]) + 0.2],
      [[-u[1], u[0]], -u[1] * a[0] + u[0] * a[1] + way.half], [[u[1], -u[0]], u[1] * a[0] - u[0] * a[1] + way.half]]) {
      const over = p => n[0] * p[0] + n[1] * p[1] - limit, kept = [];
      part.forEach((p, k) => {
        const q = part[(k + 1) % part.length], s = over(p), t = over(q);
        if (s <= 0) kept.push(p);
        if (s * t < 0) kept.push([p[0] + (q[0] - p[0]) * s / (s - t), p[1] + (q[1] - p[1]) * s / (s - t)]);
      });
      part = kept;
    }
    part = part.length > 2 ? cleanRing(part) : [];
    if (part.length < 3) continue;
    const corners = ccw(part), tris = triangulate(corners);
    for (let k = 0; k < tris.length; k += 3) w.tri(...[tris[k], tris[k + 2], tris[k + 1]].map(j => [corners[j][0], corners[j][1], top]), colour, [0, 0, -1]);
  }
}

// A pier standing a little out of a front, s metres along it from a.
function addPier(w, a, t, s, z0, z1, colour) {
  const at = (ds, out) => [a[0] + t[0] * (s + ds) + t[1] * out, a[1] + t[1] * (s + ds) - t[0] * out];
  w.face = null;
  w.material = MATERIAL.concrete;
  const ring = [at(-0.18, 0), at(-0.18, 0.07), at(0.18, 0.07), at(0.18, 0)];
  for (let i = 0; i < 3; i++) {
    const p = ring[i], q = ring[i + 1], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    w.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], colour, [(q[1] - p[1]) / l, (p[0] - q[0]) / l, 0]);
  }
}

// The outline and heights a building is drawn with; null where nothing of it is drawn.
function standing(building, details) {
  const ring = ccw(cleanRing(building.footprint));
  if (ring.length < 3 || Math.abs(signedArea(ring)) < 2) return null;
  const levels = Number.isFinite(building.levels) && building.levels > 0 ? building.levels : null;
  let height = Number.isFinite(building.height) && building.height > 0 ? building.height : levels ? levels * 3.1 + 1 : 8;
  // No measured height: a Taiwanese street building's 4 m ground floor and 3 m storeys, so an arcade has its clear height.
  if (details && !building.measured && building.rank === undefined && levels >= 2) height = Math.max(height, taiwanHeight(levels));
  const minHeight = Number.isFinite(building.min_height) ? Math.max(0, building.min_height) : 0;
  return height <= minHeight + 0.3 ? null : { ring, levels, height, minHeight };
}

const SHINGLES = -1;
// details: what the inferred parts need to know (null: they are off). fronts: the walls shop signs hang on.
function addBuilding(w, building, groundZ, region, passages, onRoad, details, fronts, light, town = null, country = null, cityStreet = null) {
  const shape = standing(building, details);
  if (!shape) return false;
  const { levels, minHeight } = shape;
  let { ring, height } = shape;
  const own = drawLandmark(w, building, ring, groundZ + minHeight);
  const covered = own && building.shape ? coveredFaces(building) : null; // its model is a part: the rest is drawn as measured
  if (own && !covered) {
    light.push({ footprint: ring, height, min_height: Math.max(minHeight, own.open), openings: [] });
    return true;
  }
  // Buildings (and parts) that share a wall in the map would flicker: each is drawn a little inside its outline (0.5 to
  // 6 cm, by its own number and height).
  ring = inset(ring, Number.isFinite(building.rank) ? 0.006 * Math.min(building.rank, 8) // pieces of one building: none where they only abut
    : 0.005 + 0.04 * random(building.variation ?? 0.5, 9) + 0.015 * Math.min(height, 60) / 60);
  const base = groundZ + minHeight;
  const top = groundZ + height;
  const roofKind = building.roof ?? "flat";
  let eave = top;
  // A country without houses of its own here gets plain walls, not Taiwan's.
  const wallRegion = countryData(country).wallRegion ?? region;
  let ridge = null, skirt = null, pitched = null, peak = top;
  // The type of house (scenery/house-types.js), its street front, and what each of its walls is.
  const type = (town || details) && building.rank === undefined && minHeight === 0 ? houseOf(building) : null;
  const facing = town && minHeight === 0 ? town.fronts(building, ring) : type?.roof || type?.crown ? ring.map((a, i) => details.street(a, ring[(i + 1) % ring.length], ring)) : null;
  const party = type && facing ? partyWalls(ring, (town ?? details).built) : [], front = facing ? mainFront(type, ring, facing, party) : 0;
  const sides = type && facing ? wallsOf(ring, front, facing, party, (town ?? details).built, town?.street) : null;
  // Which buildings have a pitched roof (building-abroad.js, house-look.js). Where no height was measured it stands on top
  // of the storeys, else under the measured top.
  if (building.rank === undefined && minHeight === 0 && (town || type?.roof)) { // a part keeps what the map says of its roof, below
    const shape = town ? town.roof(building, ring, levels ?? Math.round((top - base) / 3.2), front) : houseRoof(type, building, ring, front);
    // A measured height and a usual one for the kind count the roof in; mapped storeys and a type's do not.
    const under = building.measured || !(building.levels_mapped || building.levels_typical);
    const most = Math.min(shape?.most ?? 5, building.measured ? (height - minHeight) * 0.35 : under ? Math.max(0.9, height - (levels ?? 2) * 2.7) : type ? 5 : 3.5);
    if (shape) {
      pitched = roofOver(ring, shape.slopes, { pitch: shape.pitch, most }) ?? roofOver(ring, ring.map(() => true), { pitch: shape.pitch, most });
      if (pitched) Object.assign(pitched, { slopes: pitched.uprights.length ? shape.slopes : ring.map(() => true), pitch: shape.pitch });
      else skirt = skirtRoof(ring);
      if (skirt) skirt.rise = Math.min(skirt.rise, most);
    }
    const rise = (pitched ?? skirt)?.rise ?? 0;
    if (under) eave = top - rise; else peak = top + rise;
  } else if (ring.length === 4 && roofKind !== "flat" && roofKind !== "skillion") { // elsewhere: a gable where one is mapped
    const e0 = Math.hypot(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
    const e1 = Math.hypot(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
    const rise = Math.min(Math.min(e0, e1) * 0.35, (height - minHeight) * 0.45, 5);
    if (rise > 0.6) {
      eave = top - rise;
      ridge = { rise, first: e0 >= e1 ? 0 : 1 };
    }
  }
  const parapet = !ridge && !skirt && !pitched && minHeight === 0 && height > 5 && ring.length <= 200 && Math.abs(signedArea(ring)) > 30;
  const roofZ = parapet ? top - PARAPET_M : top;
  const { storeys, floorH } = storeyLayout(levels, (ridge || skirt || pitched ? eave : roofZ) - base);
  const mapped = cssColor(building.colour ?? building.color);
  // The middle of a Japanese city has fronts of its own (city-fronts.js); its sheds and sites are plain.
  const city = cityStreet && minHeight === 0 ? cityLook(building, storeys, mapped, covered && building.landmark.rest) : null;
  const drawn = wallLook(town ? town.wall(building, building.look_storeys ?? storeys) : building, wallRegion === CITY_REGION ? 3 : wallRegion, building.look_storeys ?? storeys, mapped);
  const look = houseLook(type, building, town ? town.paint(building, drawn, mapped) : drawn, mapped);
  if (city) Object.assign(look, { layer: WALL_MATERIALS.indexOf("plaster"), plain: WALL_MATERIALS.indexOf("plaster"), colour: city.colour, plainColour: city.side, tint: true, ground: GROUND.lobby });
  const scheme = town && minHeight === 0 && building.rank === undefined ? wallScheme(town.country, building, look, storeys, type) : 0;
  const dressed = DRESS_STEP * (look.dress ?? 0) + SCHEME_STEP * scheme;
  // A part that starts above the ground has no ground floor of its own.
  const ground = minHeight > 0 || town ? GROUND.same : look.ground; // abroad the street fronts are drawn piece by piece
  const runs = wallRuns(ring);
  const face = (a, t, from, total, floor = ground, length = total) => { // length: of this piece of the wall
    if (city) return cityFace(city, { a, t, from, total, base, storeys, floorH, street: cityStreet(a, [a[0] + t[0] * length, a[1] + t[1] * length], ring) });
    const bays = total < 1.5 ? 0 : Math.max(1, Math.round(total / look.bay));
    const opening = bays ? look.opening : OPENING.blank;
    const facts = storeys + (look.tint ? 1024 : 0) + dressed;
    return { o: [a[0] - t[0] * from, a[1] - t[1] * from, base], t, b: [0, 0, 1], bayW: bays ? total / bays : Math.max(total, 0.1), floorH,
      look: [bays ? look.layer : look.plain, opening + 8 * (bays ? floor : GROUND.blank), look.seed, facts] };
  };
  const wall = look.colour, sideRgb = type?.side && hexToRgb(type.side).map(v => v * (0.8 + 0.35 * random(look.seed, 17)));
  const pitchedRgb = town ? town.roofColour(building) : hexToRgb(type?.roof ? type.roof.colours[Math.floor(random(look.seed, 12) * type.roof.colours.length)] : ROOF[roofKind] ?? ROOF.gabled);
  // Several houses under one long street front: the tiles of the house `s` metres along edge i, or null where the front is one.
  const houses = i => {
    const count = Math.round(runs[i].total / SLOT_M);
    return plan?.edges[i] && count >= 2 && storeys <= 6 && !mapped && !building.material && look.layer < FACADE_BASE ? count : 0;
  };
  // An old shop row is one material throughout, each shop a little lighter or darker.
  const plotTone = k => type?.crown ? wall.map(v => v * (0.85 + 0.25 * random(look.seed, k + 11))) : plotColour(look.seed, k);
  const houseColour = (i, s) => houses(i)
    ? plotTone(Math.max(0, Math.min(houses(i) - 1, Math.floor((s + runs[i].from) * houses(i) / runs[i].total)))) : null;
  w.material = MATERIAL.wall;
  const through = openings(ring, building.id, passages, onRoad).filter(way => groundZ + way.height > base);
  const plan = details && minHeight === 0 ? groundPlan(ring, runs, building, { storeys, floorH, street: details.street,
    commercial: details.commercial(ring), passage: through.length > 0, blocked: details.blocked }) : null;
  const arcade = plan?.arcade, clearZ = arcade ? base + arcade.clear : base;
  // As lamp and shop light meet it (lamp-shade.js): an arcade is open to the set-back front, a way through is open.
  light.push({ footprint: arcade ? arcade.inner : ring, height, min_height: minHeight, openings: through });
  // The inferred street front: its opening reaches the arcade's ceiling, or a shop front's head; drawn once the signs are up.
  const fronted = Boolean(plan?.edges.some(Boolean)) && !through.length;
  if (arcade) {
    // Under the arcade: the set-back front and the side walls behind it. The columns' strip stays open to the neighbours.
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], p = arcade.inner[i], q = arcade.inner[(i + 1) % ring.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, 0];
      if (fronted && plan.edges[i]) continue;
      w.face = face(a, t, runs[i].from, runs[i].total, GROUND.same);
      w.quad([p[0], p[1], base], [q[0], q[1], base], [q[0], q[1], clearZ], [p[0], p[1], clearZ], w.face.look[0] === look.layer ? wall : look.plainColour, [t[1], -t[0], 0]);
    }
    addArcade(w, ring, arcade, { floorZ: groundZ + KERB_M - 0.004, kerb: KERB_M - 0.004, ceilingZ: clearZ, colour: look.plainColour,
      face: (o, t) => ({ o: [o[0], o[1], base], t, b: [0, 0, 1], bayW: 8, floorH, look: [look.plain, 8 * GROUND.blank, look.seed, storeys + (look.tint ? 1024 : 0)] }),
      columnColour: ({ edge, s }) => houseColour(edge, s) ?? look.plainColour });
    w.material = MATERIAL.wall;
  }
  const abroad = town && minHeight === 0 ? town.fronts(building, ring) : null;
  const street = i => abroad?.[i] && !through.length && floorH >= 2.4 ? abroad[i] : null;
  // Abroad every front is given a shop's head, so that a mapped name's sign hangs clear of the glazing it gets.
  if (minHeight === 0) fronts.push(wallFront(ring, runs, { id: building.id, ...(covered && { landmark: true }), kind: building.kind ?? "yes", variation: building.variation, base, floorH, storeys,
    ground: (town && look.ground !== GROUND.blank) || fronted && ground !== GROUND.blank ? GROUND.glazing : ground, opening: look.opening, photo: look.layer >= FACADE_BASE, eave, bay: look.bay,
    skin: { plain: look.plain, colour: look.plainColour, seed: look.seed, tint: look.tint ? 1024 : 0 }, ...(arcade && { top: arcade.clear }), openings: through.map(way => ({ line: way.line, half: way.half, top: groundZ + way.height })) }));
  if (building.shape && !through.length) { // a measured shape has no way through cut in it
    const plainFace = (o, t) => ({ o: [o[0], o[1], base], t, b: [0, 0, 1], bayW: 8, floorH, look: [look.plain, 8 * GROUND.blank, look.seed, storeys + (look.tint ? 1024 : 0)] });
    drawShape(w, building.shape, { groundZ, triangulate, covered, plainFace, wallFace: (o, t, total) => face(o, t, 0, total),
      roofFace: { o: [0, 0, 0], t: [1, 0, 0], b: [0, 1, 0], bayW: 1, floorH: 1, look: [FLAT_ROOF, 0, look.seed, 0] },
      colours: { wall: drawn => city ? cityPaint(city, drawn) : drawn.look[0] === look.layer ? wall : look.plainColour, plain: look.plainColour, roof: hexToRgb("#7d7c78").map(v => v * (0.85 + 0.3 * random(look.seed, 1))) } });
    return true;
  }
  const entrance = building.kind === "station_entrance";
  if (entrance) addStationEntrance(w, ring, base, height, look.seed);
  for (let i = 0; i < ring.length && !entrance; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    const n = [dy / l, -dx / l, 0];
    // Over an arcade the front starts at its ceiling, and the strip of wall there (the beam) has no openings. A street front
    // without one starts over its ground floor, which is drawn later.
    const later = fronted && plan.edges[i], floorTop = arcade?.edges[i] ? clearZ : base + floorH;
    const floor = arcade?.edges[i] ? GROUND.blank : fronted ? GROUND.same : ground;
    w.face = face(a, [dx / l, dy / l, 0], runs[i].from, runs[i].total, floor, l);
    // A wall against a neighbour has no windows, one on a gangway few; behind the front the brick is the plain kind.
    const side = sides?.[i], common = type?.side && side && !side.street && !mapped && !building.material;
    if (side?.party && storeys <= 4) w.face.look[1] = 8 * GROUND.blank; // a taller one looks out over its neighbour
    else if (side?.close) w.face.bayW *= 2;
    if (common) w.face.look = [WALL_MATERIALS.indexOf("brick"), w.face.look[1], look.seed, storeys + 1024];
    if (plan?.edges[i]) details.frontages.push({ id: building.id, a, b, from: runs[i].from, total: runs[i].total, base, floorH, storeys,
      ground: arcade?.edges[i] ? "arcade" : plan.edges[i], clear: arcade?.edges[i] ? arcade.clear : null, recess: arcade?.edges[i] ? arcade.depth : 0, inferred: true });
    let paint = city ? cityPaint(city, w.face) : common ? sideRgb : w.face.look[0] === look.layer ? wall : look.plainColour;
    // Abroad a long front is several units, each its own tone (a mapped colour or material stays one).
    const units = town && minHeight === 0 && abroad?.[i] && !through.length && storeys <= 6 && look.layer < WALL_MATERIALS.length && w.face.look[0] === look.layer
      ? frontUnits(town.country, runs[i].total, look.bay, look.seed, type?.unit) : null;
    const toned = units && !mapped && !building.material;
    if (toned) w.face.look[3] = storeys + 1024 + dressed; // brick takes the vertex colour too
    const toneAt = k => toned ? wall.map(v => Math.min(1, v * units.tone(k))) : paint;
    const quad = (from, to, low, colour) => w.quad(...[from, to].map(s => [a[0] + dx / l * s, a[1] + dy / l * s, low]), ...[to, from].map(s => [a[0] + dx / l * s, a[1] + dy / l * s, eave]), colour, n);
    const { from: before, total } = runs[i], count = houses(i);
    const span = (from, to, low) => {
      if (toned) return units.edges.slice(1).forEach((end, k) => {
        const s = Math.max(from, units.edges[k] - before), e = Math.min(to, end - before);
        if (e - s > 0.01) quad(s, e, low, toneAt(k));
      });
      if (!count) return quad(from, to, low, paint);
      for (let k = 0; k < count; k++) {
        const s = Math.max(from, k * total / count - before), e = Math.min(to, (k + 1) * total / count - before);
        if (e - s > 0.01) quad(s, e, low, plotTone(k));
      }
    };
    if (later) {
      const own = fronts.at(-1), inner = arcade?.edges[i] ? [arcade.inner[i], arcade.inner[(i + 1) % ring.length]] : [a, b];
      const facts = { a, b, inner, top: floorTop, base, floorH, storeys, look, colour: paint, plainColour: look.plainColour,
        use: plan.edges[i], id: building.id, run: runs[i], front: own,
        houses: count, houseColour: s => houseColour(i, s) };
      // Until the signs are placed and the ground floor is made: closed shutters, so that no front ever shows a hole.
      const [p, q] = inner, hold = details.holding.writerAt(p[0], p[1]), span_ = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      hold.material = MATERIAL.wall;
      hold.face = face(p, [(q[0] - p[0]) / span_, (q[1] - p[1]) / span_, 0], 0, span_, GROUND.shutter);
      hold.quad([p[0], p[1], base], [q[0], q[1], base], [q[0], q[1], floorTop], [p[0], p[1], floorTop], paint, [(q[1] - p[1]) / span_, (p[0] - q[0]) / span_, 0]);
      hold.face = null;
      details.later.push({ a, b, front: own, top: base + storeys * floorH + 1, ground: (writerAt, signs, lights) => addGrounds(writerAt, facts, signs, lights),
        parts: look.layer >= FACADE_BASE || type?.balconies ? null : (writerAt, signs) => {
          const blades = signs.filter(sign => sign.kind === "blade");
          addFacade(writerAt, { front: type?.front, a, b, run: facts.run, bay: look.bay, plot: SLOT_M, floorH, storeys, base, opening: look.opening, seed: look.seed, colour: paint,
            colourAt: facts.houseColour,
            face: (o, t) => ({ o: [o[0], o[1], base], t, b: [0, 0, 1], bayW: 8, floorH, look: [look.plain, 8 * GROUND.blank, look.seed, storeys + (look.tint ? 1024 : 0)] }),
            clear: (x, y) => details.over(x, y) || blades.some(sign => Math.hypot(sign.center[0] - x, sign.center[1] - y) < 1),
            shops: facts.use === "shops" });
        } });
    }
    const use = street(i), own = w.face; // the storeys over an abroad front keep this edge's wall data
    if (town && minHeight === 0 && !through.length && floorH >= 2.4 && l >= 2.6) {
      const facts = { a, b, base, floorH, storeys, look, colour: wall, plainColour: look.plainColour, use, seed: look.seed + i * 0.137, type, roofColour: pitchedRgb,
        face: (o, t, bayW, floor, h, layer, painted, seed, opening = look.opening) => ({ o, t, b: [0, 0, 1], bayW, floorH: h,
          look: [layer, opening + 8 * floor, seed ?? look.seed, storeys + (painted || toned || look.tint ? 1024 : 0) + (painted ? 0 : dressed)] }) };
      // Where a mapped shop or name is, that stretch of the front is a shop's, whatever the building; on a wall with no
      // street front of its own it stands a hair before it. A long front is drawn unit by unit, in the upper walls' tones.
      town.later.push((writerAt, signs) => {
        const hung = signSpans(signs, { a, dir: [dx / l, dy / l] });
        const spans = [...hung, ...town.shopSpans(a, b, l)].filter(([s, e]) => e > 0 && s < l);
        if (!use && !spans.length) return;
        const at = (s, lift) => [a[0] + dx / l * s + n[0] * lift, a[1] + dy / l * s + n[1] * lift];
        // Unit boundaries on this edge; a front too short for units still has a shop's and a home's part.
        const cuts = units ? units.edges.map(s => s - before) : use === "shop" ? spans.flatMap(([s, e]) => [s, e]).sort((a, b) => a - b) : l < 9 ? [] : Array.from({ length: Math.round(l / 6) }, (_, k) => k * l / Math.round(l / 6));
        const toneOf = s => units ? units.edges.findIndex((end, k) => k && s + before < end) - 1 : 0;
        for (const [from, to, trading, trade] of shopStretches(l, spans, cuts)) {
          if (!use && !trading) continue;
          const lift = use ? 0 : 0.02, k = Math.max(0, toneOf((from + to) / 2));
          addAbroadFront(writerAt(a[0], a[1]), town, { ...facts, a: at(from, lift), b: at(to, lift), use: trading ? "shop" : use, trade, signed: hung.some(([s, e]) => e > from && s < to),
            colour: toned ? toneAt(k) : wall, look, seed: facts.seed + from * 0.071 });
        }
      });
      // A pier where two units meet.
      if (units) town.later.push(writerAt => {
        for (const edge of units.edges.slice(1, -1)) {
          const s = edge - before;
          if (s > 0.3 && s < l - 0.3 && !town.over(a[0] + dx / l * s + n[0] * 0.3, a[1] + dy / l * s + n[1] * 0.3))
            addPier(writerAt(a[0], a[1]), a, [dx / l, dy / l], s, base + floorH, eave, wall.map(v => v * 0.75));
        }
      });
    }
    if (scheme) town.later.push(writerAt => addDownpipes(writerAt(a[0], a[1]), a, b, base + (abroad?.[i] === "shop" ? floorH : 0), eave, town.over, runs[i], look.bay));
    if (use) {
      // Until then the ground storey is a plain windowed wall, so that no front ever shows a hole.
      const hold = town.holding.writerAt(a[0], a[1]);
      hold.material = MATERIAL.wall;
      hold.face = own;
      hold.quad([a[0], a[1], base], [b[0], b[1], base], [b[0], b[1], base + floorH], [a[0], a[1], base + floorH], paint, n);
      hold.face = null;
    }
    if (!through.length) { span(0, l, later || use ? (use ? base + floorH : floorTop) : clearZ); continue; }
    // Over a way through, the wall starts at its clearance height.
    const gap = (x, y) => through.find(way => nearestStation(way.line, [x, y]).distance <= way.half);
    for (const [from, to] of stretches([a, b], (x, y) => !gap(x, y))) span(from, to, base);
    for (const [from, to] of stretches([a, b], gap)) {
      const way = gap(a[0] + dx / l * (from + to) / 2, a[1] + dy / l * (from + to) / 2);
      if (way && groundZ + way.height < eave) span(from, to, groundZ + way.height);
    }
  }
  w.face = null;
  for (const way of through) addLining(w, ring, way, groundZ, look.plainColour);
  const flatRgb = hexToRgb("#7d7c78").map(v => v * (0.85 + 0.3 * random(look.seed, 1)));
  const roofRgb = cssColor(building.roof_colour) ?? (ridge || skirt || pitched ? pitchedRgb : flatRgb);
  // What a pitched roof is covered with: sheet metal, American asphalt shingles (courses over plain plaster), else tiles.
  const covering = type?.walls?.[0][0] === "corrugated" ? WALL_MATERIALS.indexOf("corrugated") : countryData(type?.country).abroad?.shingles ? SHINGLES : WALL_MATERIALS.indexOf("roof_tile");
  const roofFace = (o, t, b, layer) => ({ o, t, b, bayW: 1, floorH: 1, look: [layer === SHINGLES ? WALL_MATERIALS.indexOf("plaster") : layer, 0, look.seed,
    (cssColor(building.roof_colour) || layer !== FLAT_ROOF ? 1024 : 0) + (layer === SHINGLES ? DRESS_STEP * DRESS.laps : 0)] });
  const chimneys = town && building.rank === undefined && look.layer < FACADE_BASE && town.chimneys(building, ring, storeys);
  const brick = look.layer === WALL_MATERIALS.indexOf("stone") ? [0.55, 0.5, 0.4] : [0.43, 0.32, 0.27];
  // Stacks where the party walls would be, every 8 m or so along the front, `back` metres behind it.
  const stacks = (back, z0, z1) => town.later.push(writerAt => {
    const w = writerAt(ring[0][0], ring[0][1]);
    const long = i => Math.hypot(ring[(i + 1) % ring.length][0] - ring[i][0], ring[(i + 1) % ring.length][1] - ring[i][1]);
    const i = ring.map((_, k) => k).sort((a, b) => Boolean(abroad?.[b]) - Boolean(abroad?.[a]) || long(b) - long(a))[0];
    const a = ring[i], b = ring[(i + 1) % ring.length], l = long(i), t = [(b[0] - a[0]) / (l || 1), (b[1] - a[1]) / (l || 1)];
    const count = Math.max(1, Math.round(l / 8));
    for (let k = 0; k < count; k++) {
      const s = (k + (count > 1 ? 0.04 : 0.15)) * l / count + 0.3, p = [a[0] + t[0] * s - t[1] * back, a[1] + t[1] * s + t[0] * back];
      if (insideRing(ring, ...p)) addChimney(w, p, t, z0, z1, brick);
    }
  });
  if (type && sides) (town ? town.later : details.roofs).push(writerAt => addHouseParts(writerAt(ring[front][0], ring[front][1]), type, { ring, front, sides, roof: pitched, base, eave, floorH, storeys,
    wall: { colour: wall, layer: look.plain, seed: look.seed, plain: (o, t) => ({ o: [o[0], o[1], base], t: [t[0], t[1], 0], b: [0, 0, 1], bayW: 8, floorH, look: [look.plain, 8 * GROUND.blank, look.seed, storeys + 1024 + dressed] }) },
    roofFace: (o, t, b) => roofFace(o, t, b, covering), roofColour: roofRgb, over: town?.blocked ?? details.over, seed: look.seed }));
  if (type?.balconies) details.roofs.push(writerAt => ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    addBalconies(writerAt(a[0], a[1]), a, [(b[0] - a[0]) / l, (b[1] - a[1]) / l], l, { base, floorH, storeys, seed: look.seed, colour: wall, over: details.over });
  }));
  if (type?.crown && parapet) details.roofs.push(writerAt => ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    if (sides[i].street && l > 3) addCrown(writerAt(a[0], a[1]), a, [(b[0] - a[0]) / l, (b[1] - a[1]) / l], l, SLOT_M, top, look.seed);
  }));
  w.material = MATERIAL.roof;
  if (pitched) {
    const tiled = covering, tilt = Math.hypot(1, pitched.pitch), lift = ([x, y, z]) => [x, y, eave + z];
    const course = i => { const a = ring[i], b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return { a, b, l, t: [(b[0] - a[0]) / l, (b[1] - a[1]) / l, 0] }; };
    for (const { edge, points } of pitched.planes) {
      const { a, t } = course(edge);
      w.face = roofFace([a[0], a[1], eave], t, [-t[1] / tilt, t[0] / tilt, pitched.pitch / tilt], tiled);
      w.quad(...points.map(lift), roofRgb, [t[1] * pitched.pitch / tilt, -t[0] * pitched.pitch / tilt, 1 / tilt]);
    }
    for (const flat of pitched.flats) {
      const wide = Math.abs(signedArea(flat)) > 3, tris = triangulate(flat);
      w.face = roofFace([0, 0, 0], [1, 0, 0], [0, 1, 0], wide ? FLAT_ROOF : tiled);
      for (let k = 0; k < tris.length; k += 3) w.tri(...[0, 1, 2].map(j => lift(flat[tris[k + j]])), wide ? flatRgb : roofRgb, wide ? [0, 0, 1] : [0, 0.05, 0.9987]); // the wall shader has no tangent on a dead level tile
    }
    w.material = MATERIAL.wall;
    for (const { edge, points } of pitched.uprights) {
      const { a, t } = course(edge), common = type?.side && !sides[edge].street;
      w.face = face(a, t, runs[edge].from, runs[edge].total);
      w.quad(...points.map(lift), common ? sideRgb : w.face.look[0] === look.layer ? wall : look.plainColour, [t[1], -t[0], 0]);
    }
    w.face = null;
    // The eaves stand out a little, with a gutter board, where nothing is below or beside them.
    (town ? town.later : details.roofs).push(writerAt => ring.forEach((_, i) => {
      const { a, b, l, t } = course(i), out = 0.28, at = (s, o, z) => [a[0] + t[0] * s + t[1] * o, a[1] + t[1] * s - t[0] * o, z];
      if (!pitched.slopes[i] || l < 1 || sides?.[i].party || [0.1, l / 2, l - 0.1].some(s => (town ?? details).over(...at(s, out + 0.05, 0)))) return;
      const w = writerAt(a[0], a[1]), low = eave - out * pitched.pitch;
      w.material = MATERIAL.roof;
      w.face = roofFace([a[0], a[1], eave], t, [-t[1] / tilt, t[0] / tilt, pitched.pitch / tilt], tiled);
      w.quad(at(0, out, low + 0.02), at(l, out, low + 0.02), at(l, 0, eave + 0.02), at(0, 0, eave + 0.02), roofRgb, [t[1] * pitched.pitch / tilt, -t[0] * pitched.pitch / tilt, 1 / tilt]);
      w.face = null;
      w.material = MATERIAL.concrete;
      w.quad(at(0, out, low - 0.12), at(l, out, low - 0.12), at(l, out, low + 0.02), at(0, out, low + 0.02), countryData(type?.country).abroad?.trim ?? [0.16, 0.16, 0.16], [t[1], -t[0], 0]);
      w.quad(at(0, out, low - 0.1), at(l, out, low - 0.1), at(l, 0, low - 0.1), at(0, 0, low - 0.1), [0.45, 0.44, 0.42], [0, 0, -1]);
    }));
    if (chimneys) stacks(Math.min(pitched.rise / pitched.pitch, 4.5), eave, eave + pitched.rise + 0.9);
    return true;
  }
  if (skirt) {
    const { inner } = skirt;
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length, a = [...ring[i], eave], b = [...ring[j], eave], c = [...inner[j], eave + skirt.rise], d = [...inner[i], eave + skirt.rise];
      const t = v3.normalize(v3.sub(b, a)), rise = v3.sub(d, a);
      w.face = roofFace(a, t, v3.normalize(v3.sub(rise, t.map(v => v * v3.dot(rise, t)))), WALL_MATERIALS.indexOf("roof_tile"));
      w.quad(a, b, c, d, roofRgb);
    }
    const tris = triangulate(inner);
    w.face = roofFace([0, 0, 0], [1, 0, 0], [0, 1, 0], FLAT_ROOF);
    if (town) w.face.look[1] = 1;
    for (let k = 0; k < tris.length; k += 3) w.tri(...[0, 1, 2].map(j => [...inner[tris[k + j]], eave + skirt.rise]), flatRgb, [0, 0, 1]);
    w.face = null;
    if (chimneys) stacks(1.3, eave, eave + skirt.rise + 0.8);
    return true;
  }
  if (!ridge) {
    const tris = triangulate(ring);
    w.face = roofFace([0, 0, 0], [1, 0, 0], [0, 1, 0], FLAT_ROOF);
    if (town) w.face.look[1] = 1; // seams and patches (wall-textures.js)
    for (let k = 0; k < tris.length; k += 3) {
      const a = ring[tris[k]], b = ring[tris[k + 1]], c = ring[tris[k + 2]];
      w.tri([a[0], a[1], roofZ], [b[0], b[1], roofZ], [c[0], c[1], roofZ], roofRgb, [0, 0, 1]);
    }
    if (minHeight > 0) {
      w.face = null;
      for (let k = 0; k < tris.length; k += 3) {
        const a = ring[tris[k]], b = ring[tris[k + 1]], c = ring[tris[k + 2]];
        w.tri([a[0], a[1], base], [c[0], c[1], base], [b[0], b[1], base], look.plainColour, [0, 0, -1]);
      }
    }
    if (parapet) addParapet(w, ring, roofZ, top, look.plainColour);
    if (city && !city.bare && parapet) addCityRoof(w, ring, roofZ, { colour: look.plainColour, seed: look.seed });
    if (parapet && building.rank === undefined && town?.cornice(building, ring, storeys))
      town.later.push(writerAt => ring.forEach((a, i) => { if (abroad?.[i]) addCornice(writerAt(a[0], a[1]), town, a, ring[(i + 1) % ring.length], top, look.seed); }));
    if (parapet && chimneys) stacks(0.9, roofZ, top + 0.9);
    if (town && minHeight === 0) town.later.push(writerAt =>
      addRoofUnits(writerAt(ring[0][0], ring[0][1]), town.units(building, ring, look.seed), roofZ, look.plainColour));
    if (details && parapet && building.rank === undefined) {
      // Houses stand in a row along the street front, or along the longest wall where there is none.
      const long = i => Math.hypot(ring[(i + 1) % ring.length][0] - ring[i][0], ring[(i + 1) % ring.length][1] - ring[i][1]);
      const i = ring.map((_, k) => k).sort((a, b) => Boolean(plan?.edges[b]) - Boolean(plan?.edges[a]) || long(b) - long(a))[0];
      const next = ring[(i + 1) % ring.length], l = long(i) || 1;
      const roof = roofPlan(ring, { kind: building.kind, storeys, seed: look.seed, front: [(next[0] - ring[i][0]) / l, (next[1] - ring[i][1]) / l] });
      // Written with the ground floors, after the walls are up.
      details.roofs.push(writerAt => addRoofParts(writerAt(ring[0][0], ring[0][1]), roof, roofZ, { wallColour: look.plainColour,
        face: (o, t) => ({ o: [o[0], o[1], roofZ], t, b: [0, 0, 1], bayW: 8, floorH: 3, look: [look.plain, 8 * GROUND.blank, look.seed, 1 + (look.tint ? 1024 : 0)] }) }));
    }
    w.face = null;
    return true;
  }
  // Gable along the longer axis: ridge over the midpoints of the two short edges.
  const [p0, p1, p2, p3] = [0, 1, 2, 3].map(k => ring[(ridge.first + k) % 4]);
  const m0 = [(p3[0] + p0[0]) / 2, (p3[1] + p0[1]) / 2, peak];
  const m1 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, peak];
  const e = pt => [pt[0], pt[1], eave];
  for (const [from, to, apexTo, apexFrom] of [[p0, p1, m1, m0], [p2, p3, m0, m1]]) {
    // Courses run along the eave, up the slope.
    const t = v3.normalize(v3.sub(e(to), e(from))), rise = v3.sub(apexFrom, e(from));
    const up = v3.normalize(v3.sub(rise, t.map(v => v * v3.dot(rise, t))));
    w.face = roofFace(e(from), t, up, WALL_MATERIALS.indexOf("roof_tile"));
    w.quad(e(from), e(to), apexTo, apexFrom, roofRgb);
  }
  w.material = MATERIAL.wall;
  for (const [a, b, apex] of [[p1, p2, m1], [p3, p0, m0]]) {
    const i = ring.indexOf(a), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    w.face = face(a, [(b[0] - a[0]) / l, (b[1] - a[1]) / l, 0], runs[i].from, runs[i].total);
    w.tri(e(a), e(b), apex, w.face.look[0] === look.layer ? wall : look.plainColour);
  }
  w.face = null;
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

// A river in the bed terrain.js digs for it: level across, its sides just inside the banks.
const RIVER = "#54736f";
function riverWater(writerAt, { points, half }) {
  const { left, right } = offsetPolyline(points, half + 1, -half - 1);
  for (let i = 1; i < points.length; i++) {
    const w = writerAt(points[i][0], points[i][1]);
    w.material = MATERIAL.water;
    w.quad(right[i - 1], right[i], left[i], left[i - 1], hexToRgb(RIVER), [0, 0, 1]);
  }
}

// Smooth a curved cross-section while keeping real creases at wall bases and cap joints.
function sectionNormals(section) {
  const edges = section.map(([y, z], i) => {
    const [nextY, nextZ] = section[(i + 1) % section.length];
    const dy = nextY - y, dz = nextZ - z;
    const length = Math.hypot(dy, dz);
    return [dz / length, -dy / length];
  });
  const softened = (edge, neighbour) => {
    if (edge[0] * neighbour[0] + edge[1] * neighbour[1] < 0.7) return edge;
    const y = edge[0] + neighbour[0], z = edge[1] + neighbour[1];
    const length = Math.hypot(y, z);
    return [y / length, z / length];
  };
  return edges.map((edge, i) => [
    softened(edge, edges[(i + edges.length - 1) % edges.length]), softened(edge, edges[(i + 1) % edges.length]),
  ]);
}

function hedgeLeaf(w, [a, b, c, d], normal, rgb) {
  const phase = a[0] * 13.4 + a[1] * 9.8 + a[2] * 15.1;
  const along = 0.20 + (0.5 + 0.5 * Math.sin(phase)) * 0.60;
  const across = 0.30 + (0.5 + 0.5 * Math.cos(phase * 1.4)) * 0.40;
  const from = v3.add(a, v3.scale(v3.sub(b, a), across));
  const to = v3.add(d, v3.scale(v3.sub(c, d), across));
  if (v3.length(v3.sub(to, from)) < 0.15) return;
  const anchor = v3.add(from, v3.scale(v3.sub(to, from), along));
  const u = v3.normalize(v3.sub(to, from));
  const v = v3.normalize(v3.cross(normal, u));
  const direction = v3.normalize(v3.add(u, v3.scale(v, Math.sin(phase * 0.7))));
  const width = v3.cross(normal, direction);
  const elevated = v3.add(anchor, v3.scale(normal, 0.009));
  const tip = v3.add(elevated, v3.scale(direction, 0.063));
  const tail = v3.add(elevated, v3.scale(direction, -0.044));
  const ridge = v3.add(elevated, v3.scale(normal, 0.018));
  const light = 0.9 + 0.34 * (0.5 + 0.5 * Math.cos(phase));
  for (const side of [-1, 1]) {
    const edge = v3.add(elevated, v3.scale(width, 0.026 * side));
    const rgbSide = rgb.map(value => value * (light + 0.12 * side));
    if (side < 0) {
      w.tri(tail, edge, ridge, rgbSide);
      w.tri(ridge, edge, tip, rgbSide);
    } else {
      w.tri(tail, ridge, edge, rgbSide);
      w.tri(ridge, tip, edge, rgbSide);
    }
  }
}

// A building site's fence, 2.4 m (assumed), in the country's panels (countries/, `hoarding`).
function addBarrier(writerAt, line, kind, groundZ, country) {
  const closed = line[0] === line.at(-1);
  // A closed loop uses the same miter on both sides of its seam.
  const padded = closed ? [line.at(-2), ...line, line[1]] : line;
  const { left } = offsetPolyline(padded, 1, -1);
  const miters = closed ? left.slice(1, -1) : left;
  const writerFor = (a, b) => writerAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);

  function sweep(section, rgb, material, { smooth = false, foliage = false } = {}) {
    const normals = smooth ? sectionNormals(section) : null;
    // Sample along the same miters as the input line. The foliage only varies inward from that envelope.
    const row = (a, b, t) => {
      if (t === 1) { a = b; t = 0; }
      const x = line[a][0] + (line[b][0] - line[a][0]) * t, y = line[a][1] + (line[b][1] - line[a][1]) * t;
      const mx = miters[a][0] + (miters[b][0] - miters[a][0]) * t - x;
      const my = miters[a][1] + (miters[b][1] - miters[a][1]) * t - y;
      const amplitude = foliage ? Math.sin(Math.PI * t) ** 2 : 0;
      const colors = [];
      const points = section.map(([offset, z]) => {
        if (foliage) {
          const wave = Math.sin(x * 3.7 + y * 2.9 + z * 5.1 + offset * 4.0);
          offset *= 1 - (0.05 + wave * 0.04) * amplitude;
          z *= 1 - (0.018 + wave * 0.018) * amplitude;
          const light = 0.81 + z * 0.19 + wave * 0.10;
          colors.push(rgb.map(value => value * light));
        }
        return [x + offset * mx, y + offset * my, groundZ + z];
      });
      return { points, colors };
    };
    const faceColors = [rgb, rgb, rgb, rgb];
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      const pieces = foliage ? Math.ceil(length / 0.45) : 1;
      const orient = ([y, z]) => [-dy / length * y, dx / length * y, z];
      const sideNormals = normals?.map(([a, b]) => [orient(a), orient(b)]);
      let before = row(i - 1, i, 0);
      for (let j = 1; j <= pieces; j++) {
        const after = row(i - 1, i, j / pieces);
        const w = writerFor(before.points[0], after.points[0]);
        w.material = material;
        for (let k = 0; k < section.length; k++) {
          const next = (k + 1) % section.length;
          const points = [before.points[k], before.points[next], after.points[next], after.points[k]];
          if (sideNormals) {
            const [a, b] = sideNormals[k];
            const colors = foliage ? [before.colors[k], before.colors[next], after.colors[next], after.colors[k]] : faceColors;
            w.shadedQuad(points, [a, b, b, a], colors);
            if (foliage && k % 2 === 0 && k > 0 && a[2] >= -0.35 && section[k][1] < 1.30) {
              hedgeLeaf(w, points, a, colors[0]);
            }
          } else {
            w.quad(...points, rgb);
          }
        }
        before = after;
      }
    }
    if (closed) return;
    const triangles = triangulate(section);
    for (const [end, peer, flip] of [[0, 1, true], [line.length - 1, line.length - 2, false]]) {
      const w = writerFor(line[end], line[peer]);
      w.material = material;
      const cap = row(end, peer, 0).points;
      for (let i = 0; i < triangles.length; i += 3) {
        const [a, b, c] = triangles.slice(i, i + 3).map(index => cap[index]);
        if (flip) w.tri(a, c, b, rgb);
        else w.tri(a, b, c, rgb);
      }
    }
  }

  function posts(spacing, width, height, rgb) {
    const post = (x, y) => {
      const w = writerAt(x, y);
      w.material = MATERIAL.metal;
      const radius = width / 2;
      const rings = [[radius, 0], [radius, height - 0.012], [radius * 0.74, height]].map(([r, z]) =>
        circle.map(([dx, dy]) => [x + dx * r, y + dy * r, groundZ + z]));
      const [base, edge, top] = rings;
      for (let i = 0; i < circle.length; i++) {
        const j = (i + 1) % circle.length;
        const a = [...circle[i], 0], b = [...circle[j], 0];
        w.shadedQuad([base[i], base[j], edge[j], edge[i]], [a, b, b, a], [rgb, rgb, rgb, rgb]);
        w.quad(edge[i], edge[j], top[j], top[i], rgb);
      }
      for (let i = 1; i < top.length - 1; i++) w.tri(top[0], top[i], top[i + 1], rgb, [0, 0, 1]);
    };
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1];
      const dx = line[i][0] - x, dy = line[i][1] - y;
      const count = Math.ceil(Math.hypot(dx, dy) / spacing);
      for (let j = 0; j < count; j++) post(x + dx * j / count, y + dy * j / count);
      if (!closed && i === line.length - 1) post(...line[i]);
    }
  }

  if (kind === "hoarding") {
    const style = countryData(country).hoarding;
    sweep([[-0.03, 0], [-0.03, 2.4], [0.03, 2.4], [0.03, 0]], hexToRgb(style.panel), MATERIAL[style.material]);
    posts(1.8, 0.09, 2.45, hexToRgb(style.post));
  } else if (kind === "edging") {
    sweep([[-0.1, 0], [-0.1, 0.12], [0.1, 0.12], [0.1, 0]], hexToRgb("#b4b1a8"), MATERIAL.concrete);
  } else if (kind === "guard_rail") {
    sweep(GUARD_RAIL_SECTION, hexToRgb("#aeb4b6"), MATERIAL.metal, { smooth: true });
    posts(2, 0.11, 0.70, hexToRgb("#777e80"));
  } else if (kind === "fence") {
    const rgb = hexToRgb("#5d625f");
    for (const rail of FENCE_RAIL_SECTIONS) sweep(rail, rgb, MATERIAL.metal, { smooth: true });
    posts(2.4, 0.085, 1.5, rgb);
  } else if (kind === "hedge") {
    sweep(HEDGE_SECTION, hexToRgb("#4f6b3c"), MATERIAL.area, { smooth: true, foliage: true });
  } else {
    const style = Object.hasOwn(SOLID_BARRIERS, kind) ? SOLID_BARRIERS[kind] : SOLID_BARRIERS.default;
    sweep(style.section, hexToRgb(style.color), MATERIAL.concrete, { smooth: style !== SOLID_BARRIERS.default });
  }
}

// A concrete deck with parapets under one raised track, on round piers every PIER_SPACING_M that are left out where a
// road runs below (onRoad). Illustrative section: OSM records that the track is on a bridge, not the structure.
const DECK = { halfWidth: 2.3, depth: 1.2, parapet: 0.9, parapetWidth: 0.2 };
const PIER_SPACING_M = 30, PIER_RADIUS_M = 0.9;
function addRailDeck(writerAt, line, railZ, groundZ, onRoad) {
  const rgb = hexToRgb("#a7a59e");
  const { halfWidth: h, depth, parapet, parapetWidth: p } = DECK;
  const section = [[-h, -depth * 0.45], [-h * 0.55, -depth], [h * 0.55, -depth], [h, -depth * 0.45], [h, parapet], [h - p, parapet],
    [h - p, 0], [-h + p, 0], [-h + p, parapet], [-h, parapet]];
  const points = line.map(([x, y]) => [x, y, railZ]);
  const rows = section.map(([lateral, z]) => offsetPolyline(points, lateral, 0).left.map(([x, y]) => [x, y, railZ + z]));
  let travelled = 0, nextPier = PIER_SPACING_M / 2;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.05) continue;
    const w = writerAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    w.material = MATERIAL.concrete;
    for (let j = 0; j < rows.length; j++) {
      const from = rows[j], to = rows[(j + 1) % rows.length];
      w.quad(from[i - 1], from[i], to[i], to[i - 1], rgb);
    }
    for (; nextPier <= travelled + length; nextPier += PIER_SPACING_M) {
      const t = (nextPier - travelled) / length;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      if (onRoad(x, y, PIER_RADIUS_M)) continue;
      const ring = z => Array.from({ length: 12 }, (_, k) => [x + Math.cos(k * Math.PI / 6) * PIER_RADIUS_M, y + Math.sin(k * Math.PI / 6) * PIER_RADIUS_M, z]);
      const low = ring(groundZ), high = ring(railZ - depth);
      for (let k = 0; k < 12; k++) w.quad(low[k], low[(k + 1) % 12], high[(k + 1) % 12], high[k], rgb);
    }
    travelled += length;
  }
}

export const KERB_M = 0.12;
const KERB_WIDTH_M = 0.16;   // drawn kerb: height and the light band along the edge (assumed, display only)
const PART_M = 0.5;          // the least of a band beside a road that is still drawn as pavement (assumed)
const YARD_M = 40;                          // yard pieces: one quad over a whole town lost its surface shading
const URBAN_BUILDINGS = 20;                 // from this many mapped buildings on, open ground is drawn paved instead of as grass

// Stations [from, to] of a line where test(x, y) holds, found in 0.25 m steps.
function stretches(line, test) {
  const total = polylineLength(line), count = Math.max(1, Math.ceil(total / 0.25)), out = [];
  let start = null;
  for (let i = 0; i <= count; i++) {
    const s = total * i / count, [x, y] = poseAlong(line, s).position;
    if (test(x, y)) start ??= s;
    else if (start !== null) { out.push([start, s]); start = null; }
  }
  if (start !== null) out.push([start, total]);
  return out;
}

// `found` with the stretches of the line's rest, 3 m and more long, where part(s) finds something left of a pavement: those are
// marked [from, to, true]. [假設] the 3 m.
function withParts(found, total, part) {
  const rest = [...found.map(([from], i) => [i ? found[i - 1][1] : 0, from]), [found.at(-1)?.[1] ?? 0, total]], out = [];
  for (const [from, to] of rest) for (let s = from, start = null; s < to + 0.5; s += 0.25) { // a step past the end closes the last one
    if (s <= to && part(s)) start ??= s;
    else if (start !== null) { if (s - start > 3) out.push([start, Math.min(s, to), true]); start = null; }
  }
  if (!out.length) return found;
  const joined = [];
  for (const next of [...found, ...out].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && (last[2] || next[2]) && next[0] - last[1] <= 0.5) joined[joined.length - 1] = [last[0], next[1], true]; else joined.push(next);
  }
  return joined;
}

// The part of a line between two stations, keeping its corners.
function piece(line, from, to) {
  const stations = [from];
  let travelled = 0;
  for (let i = 1; i < line.length - 1; i++) {
    travelled += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    if (travelled > from + 0.05 && travelled < to - 0.05) stations.push(travelled);
  }
  return [...stations, to].map(s => poseAlong(line, s).position.slice(0, 2));
}

// A raised sidewalk with a light kerb band on both edges, left out where a road or crossing lies below.
function* sidewalkSteps(writerAt, { line, width, asphalt, to_kerb }, groundZ, onRoad, clearAround = () => false, onRoadAlong = () => onRoad) {
  const points = cleanRing(line).map(p => [p[0], p[1], 0]);
  if (points.length < 2) return;
  const top = groundZ + KERB_M, up = [0, 0, 1];
  const surface = hexToRgb(asphalt ? "#6d6e6f" : "#8d8880"), kerb = hexToRgb("#a5a29b");
  const half = width / 2;
  // Between a place off the road and one on it: the last one off it, to a centimetre.
  const border = (on, off, over) => { for (let k = 0; k < 4; k++) { const mid = (off + over) / 2; if (on(mid)) over = mid; else off = mid; } return off; };
  // Each edge is cut for itself: how far to each side the band is off the road at one station of its line, so that it ends
  // along a kerb it meets at a slant instead of in a square step over it.
  const reach = (left, right, side) => {
    const x = (left[0] + right[0]) / 2, y = (left[1] + right[1]) / 2, edge = side > 0 ? left : right;
    if (clearAround(x, y, half)) return 1; // no road anywhere near: nothing to try step by step
    // Nor anywhere near this side of it: a circle over the whole ray.
    if (clearAround((x + edge[0]) / 2, (y + edge[1]) / 2, half / 2 + 0.01)) return 1;
    const on = onRoadAlong((x + edge[0]) / 2, (y + edge[1]) / 2, half / 2 + 0.01);
    let d = 0;
    while (d < half) {
      const next = Math.min(half, d + 0.1);
      if (on(x + (edge[0] - x) * next / half, y + (edge[1] - y) * next / half, 0)) {
        if (to_kerb) d = border(at => on(x + (edge[0] - x) * at / half, y + (edge[1] - y) * at / half, 0), d, next); // this edge is the kerb: no steps in it
        break;
      }
      d = next;
    }
    return d / half;
  };
  // Where the road reaches past the middle of the band: the part still off it on one side, as [offset, offset] to the left of the
  // middle, the outer one the band's edge. null under PART_M.
  const part = (left, right) => {
    for (const side of [1, -1]) {
      const edge = side > 0 ? left : right, x = (left[0] + right[0]) / 2, y = (left[1] + right[1]) / 2;
      let d = half;
      const on = at => onRoad(x + (edge[0] - x) * at / half, y + (edge[1] - y) * at / half, 0);
      while (d > 0 && !on(d - 0.1)) d -= 0.1;
      if (d > 0) d = border(on, d, d - 0.1);
      if (half - d >= PART_M) return [side * d, side * half];
    }
    return null;
  };
  const edgesAt = s => { const { position: [x, y], yaw } = poseAlong(points, s), n = [-Math.sin(yaw) * half, Math.cos(yaw) * half]; return [[x + n[0], y + n[1]], [x - n[0], y - n[1]]]; };
  const total = polylineLength(points);
  // Carried past where the middle of the band meets the road, for as long as one edge is still off it.
  for (const [from, to, partly] of withParts(stretches(points, (x, y) => !onRoad(x, y, 0.3)), total, s => part(...edgesAt(s)))) {
    if (to - from < 0.6) continue;
    const cut = densify(piece(points, Math.max(0, from - half), Math.min(total, to + half)), 0.5);
    const at = offset => offsetPolyline(cut, offset, 0).left;
    const outer = [at(half), at(-half)];
    const fit = [];
    for (let k = 0; k < cut.length; k++) {
      if (k % 40 === 39) yield;
      fit.push([reach(outer[0][k], outer[1][k], 1), reach(outer[0][k], outer[1][k], -1)]);
    }
    const parts = fit.map(([left, right], k) => !partly || left + right > 0 ? null : part(outer[0][k], outer[1][k]));
    // Rows as shares of the half width: outer edge, kerb band, kerb band, outer edge; each held to what is clear.
    const rows = [[half, 0], [half - KERB_WIDTH_M, 0], [half - KERB_WIDTH_M, 1], [half, 1]].map(([d, side]) => {
      const full = at(side ? -d : d);
      return full.map((p, k) => {
        const [x, y] = [(outer[0][k][0] + outer[1][k][0]) / 2, (outer[0][k][1] + outer[1][k][1]) / 2];
        if (parts[k]) { // held to the part: its own two edges, the kerb band along the outer one
          const [low, high] = parts[k].toSorted((a, b) => a - b), at = Math.max(low, Math.min(high, side ? -d : d)) / half;
          return [x + (outer[0][k][0] - x) * at, y + (outer[0][k][1] - y) * at];
        }
        const keep = Math.min(1, fit[k][side] * half / d);
        return [x + (p[0] - x) * keep, y + (p[1] - y) * keep];
      });
    });
    for (let i = 1; i < cut.length; i++) {
      if ([i - 1, i].some(k => !parts[k] && fit[k][0] + fit[k][1] < 0.3 / half)) continue; // nothing left of the band at one end
      const w = writerAt((cut[i - 1][0] + cut[i][0]) / 2, (cut[i - 1][1] + cut[i][1]) / 2);
      const q = (row, k, z) => [rows[row][k][0], rows[row][k][1], z];
      const along = Math.atan2(cut[i][1] - cut[i - 1][1], cut[i][0] - cut[i - 1][0]);
      const stone = MATERIAL.kerb + kerbParam(along), slabs = asphalt ? MATERIAL.asphalt : MATERIAL.paver + pavingParam(along);
      for (const [a, b, material, rgb] of [[0, 1, stone, kerb], [1, 2, slabs, surface], [2, 3, stone, kerb]]) {
        w.material = material;
        w.quad(q(b, i - 1, top), q(b, i, top), q(a, i, top), q(a, i - 1, top), rgb, up);
      }
      w.material = stone;
      w.quad(q(0, i - 1, top), q(0, i, top), q(0, i, groundZ), q(0, i - 1, groundZ), kerb);
      w.quad(q(3, i, top), q(3, i - 1, top), q(3, i - 1, groundZ), q(3, i, groundZ), kerb);
    }
  }
}

const ON_FOOT = new Set(["footway", "path", "pedestrian", "cycleway", "steps", "bridleway", "track", "corridor"]);

function* pocketDrawSteps(w, carriageway, scenery, z, { writerAt, groundZ, onRoad, islands }) {
  const { areas = [], kerbs } = carriageway, laid = laidRoad(carriageway);
  yield;
  const slivers = yield* pocketSteps(laid, {
    kerbs: kerbs.map(kerb => kerb.inner), backs: kerbs.map(kerb => kerb.outer), onRoad: (x, y) => onRoad(x, y, -0.4),
    lines: [...(scenery?.islands ?? []), ...(scenery?.barriers ?? []).map(b => b.line), ...(scenery?.water ?? []).flatMap(water => water.line ? [water.line] : [])],
    rings: [...islands, ...areas.map(a => a.polygon), ...(scenery?.areas ?? []).filter(a => !["residential", "commercial", "industrial"].includes(a.kind)).map(a => a.polygon),
      ...(scenery?.water ?? []).flatMap(water => water.polygon ? [water.polygon] : []), ...(scenery?.buildings ?? []).map(b => b.footprint)],
  });
  const [material, colour] = ROAD_SURFACES.asphalt, rgb = hexToRgb(colour), up = [0, 0, 1];
  w.material = material;
  let drawn = 0;
  for (const quad of slivers) {
    if (++drawn % 200 === 0) yield;
    w.quad(...quad.map(p => [p[0], p[1], z]), rgb, up);
  }
  // Narrow ground between two kerbs: one strip at kerb height with a paved top (just under the kerb stones' own tops).
  const top = groundZ + KERB_M - 0.002, paving = hexToRgb(ROAD_SURFACES.paving[1]);
  for (const ring of slivers.raised) {
    yield;
    const writer = writerAt(...ring[0]);
    writer.material = MATERIAL.paver + pavingParam(0);
    flatPolygon(writer, ring, top, paving);
  }
  for (const [a, b] of slivers.faces) { // the ring runs counter-clockwise: its outside is on the right
    const writer = writerAt(...a), long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    writer.material = MATERIAL.kerb + kerbParam(Math.atan2(b[1] - a[1], b[0] - a[0]));
    writer.quad([...a, groundZ], [...b, groundZ], [...b, top], [...a, top], hexToRgb("#a5a29b"), [(b[1] - a[1]) / long, (a[0] - b[0]) / long, 0]);
  }
  return slivers.raised.length;
}

// The forecourt in paving slabs, the ditch cover in concrete lengths with their joints (the kerb's picture).
function* addFrontage(w, { ditches, paving }, z) {
  const up = [0, 0, 1];
  let laid = 0;
  const lay = function* (quads, material, rgb) {
    for (const { points, along } of quads) {
      if (++laid % 100 === 0) yield;
      w.material = material(along);
      const ring = ccw(points);
      for (let i = 2; i < ring.length; i++) w.tri([...ring[0], z], [...ring[i - 1], z], [...ring[i], z], rgb, up);
    }
  };
  yield* lay(paving, along => MATERIAL.paver + pavingParam(along), hexToRgb("#8d8880"));
  yield* lay(ditches, along => MATERIAL.kerb + kerbParam(along), hexToRgb("#8a877f"));
}

// Drawn carriageway surfaces, by the map's surface tag (sett shares the paving's joints, darker: no sett picture).
const ROAD_SURFACES = { asphalt: [MATERIAL.asphalt, ROAD_COLORS.default], service: [MATERIAL.asphalt, "#4a4e50"], concrete: [MATERIAL.concrete, "#807f7a"],
  paving: [MATERIAL.paver, "#8d8880"], sett: [MATERIAL.paver, "#66625c"], gravel: [MATERIAL.gravel, "#6b6254"] };

// A writer that draws level triangles only where there is ground: cut at the edges of underpasses' open ramps.
const overGround = (w, holes) => ({
  get material() { return w.material; },
  set material(value) { w.material = value; },
  tri(a, b, c, rgb, n) {
    for (const piece of cutOut([a, b, c], holes)) for (let i = 2; i < piece.length; i++) {
      w.tri(...[piece[0], piece[i - 1], piece[i]].map(([x, y]) => [x, y, a[2]]), rgb, n);
    }
  },
  quad(a, b, c, d, rgb, n) { this.tri(a, b, c, rgb, n); this.tri(a, c, d, rgb, n); },
});

// The mapped carriageway into the flat layer (painter's order, under the simulated lanes, so overlaps and joins neither flicker
// nor step) with its paint over it, and its kerbs into the solids.
function addCarriageway(flat, writerAt, { roads, joins = [], discs, areas, paint, kerbs, decks = [] }, groundZ, grow, onRoad, terrain = null) {
  const z = groundZ + 0.004, up = [0, 0, 1];
  const use = (surface, along = 0) => {
    const [material, rgb] = ROAD_SURFACES[surface];
    flat.material = material === MATERIAL.paver ? material + pavingParam(along) : material;
    return hexToRgb(rgb);
  };
  const lie = p => [p[0], p[1], z];
  // A bridge over water: its deck under the roads, and a parapet 0.95 m high and 0.2 m thick along each side, as the raised
  // bridges have (scene-builder.js; assumed).
  if (terrain) for (const road of roads) if (terrain.spans.has(road.id)) addSpan((x, y) => Object.assign(writerAt(x, y), { raise: null }), road, terrain, onRoad);
  for (const { polygon, rails } of terrain ? [] : decks) {
    flatPolygon(flat, polygon, z, use("paving"));
    for (const rail of rails) for (let i = 1; i < rail.length; i++) {
      const [a, b] = [rail[i - 1], rail[i]], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!long) continue;
      const n = [-(b[1] - a[1]) / long * 0.1, (b[0] - a[0]) / long * 0.1], w = writerAt(a[0], a[1]), stone = hexToRgb("#a9afb0"), top = groundZ + 0.95;
      const ring = ccw([[a[0] - n[0], a[1] - n[1]], [b[0] - n[0], b[1] - n[1]], [b[0] + n[0], b[1] + n[1]], [a[0] + n[0], a[1] + n[1]]]);
      w.material = MATERIAL.concrete;
      w.quad(...ring.map(p => [p[0], p[1], top]), stone, up);
      ring.forEach((p, k) => { const q = ring[(k + 1) % 4]; w.quad([p[0], p[1], groundZ], [q[0], q[1], groundZ], [q[0], q[1], top], [p[0], p[1], top], stone); });
    }
  }
  const kind = road => road.surface === "asphalt" && road.highway === "service" ? "service" : road.surface;
  // Discs first: the roads are painted over them, so they only fill the wedge where two ways meet.
  for (const { points, surface, highway } of joins) {
    const rgb = use(kind({ surface, highway })), [hub, ...rim] = points.map(([x, y]) => [x, y, z]);
    for (let i = 1; i < rim.length; i++) flat.tri(hub, rim[i - 1], rim[i], rgb, up);
  }
  for (const { x, y, r, surface, highway } of discs) {
    const rgb = use(kind({ surface, highway })), ring = Array.from({ length: 16 }, (_, i) => [x + r * Math.cos(i * Math.PI / 8), y + r * Math.sin(i * Math.PI / 8), z]);
    for (let i = 0; i < 16; i++) flat.tri([x, y, z], ring[i], ring[(i + 1) % 16], rgb, up);
  }
  // Rough surfaces first: where a paved street meets asphalt, the asphalt's edge is the one kept.
  const order = ["gravel", "paving", "sett", "concrete", "service", "asphalt"];
  for (const road of roads.filter(road => !terrain?.spans.has(road.id)).sort((a, b) => order.indexOf(kind(a)) - order.indexOf(kind(b)))) {
    for (let i = 1; i < road.left.length; i++) {
      const rgb = use(kind(road), Math.atan2(road.centre[i][1] - road.centre[i - 1][1], road.centre[i][0] - road.centre[i - 1][0]));
      flat.quad(lie(road.right[i - 1]), lie(road.right[i]), lie(road.left[i]), lie(road.left[i - 1]), rgb, up);
    }
    for (const p of road.left) grow(p[0], p[1]);
    for (const p of road.right) grow(p[0], p[1]);
  }
  for (const area of areas) {
    const rgb = use(area.surface), material = flat.material;
    // A kerbed island stands a kerb above the road, unless a simulated lane runs through where it is mapped.
    if (!area.island || area.polygon.some(([x, y]) => onRoad(x, y, -0.4))) { flatPolygon(flat, area.polygon, z, rgb); continue; }
    const ring = ccw(cleanRing(area.polygon));
    if (ring.length < 3) continue;
    const w = writerAt(...ring[0]), top = groundZ + KERB_M, stone = hexToRgb("#a5a29b");
    w.material = material;
    flatPolygon(w, ring, top, rgb);
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      w.material = MATERIAL.kerb + kerbParam(Math.atan2(b[1] - a[1], b[0] - a[0]));
      w.quad([a[0], a[1], groundZ], [b[0], b[1], groundZ], [b[0], b[1], top], [a[0], a[1], top], stone);
    });
  }
  flat.material = MATERIAL.paint;
  for (const { points, color } of paint) {
    const rgb = hexToRgb(color === "yellow" ? "#e2b23a" : "#e7e3d3");
    // Either winding may come in; the layer is seen from above.
    const ring = ccw(points);
    for (let i = 2; i < ring.length; i++) flat.tri([...ring[0].slice(0, 2), z], [...ring[i - 1].slice(0, 2), z], [...ring[i].slice(0, 2), z], rgb, up);
  }
  const top = groundZ + KERB_M, stone = hexToRgb("#a5a29b");
  for (const { inner, outer } of kerbs) for (let i = 1; i < inner.length; i++) {
    const [a, b, c, d] = [inner[i - 1], inner[i], outer[i], outer[i - 1]], w = writerAt(a[0], a[1]);
    w.material = MATERIAL.kerb + kerbParam(Math.atan2(b[1] - a[1], b[0] - a[0]));
    const ring = ccw([a, b, c, d]);
    w.quad(...ring.map(p => [p[0], p[1], top]), stone, up);
    for (const [p, q] of [[a, b], [c, d]]) w.quad([p[0], p[1], groundZ], [q[0], q[1], groundZ], [q[0], q[1], top], [p[0], p[1], top], stone);
  }
}

// A mapped bridge no lane runs on, where the land falls away under it: a slab between the heights of what it joins, 0.9 m deep,
// with a parapet 0.95 m high, as the simulated bridges are drawn (assumed).
function addSpan(writerAt, mapped, terrain, onRoad) {
  const road = { ...mapped, left: mapped.left.slice(), right: mapped.right.slice(), centre: mapped.centre.slice() };
  // Where it meets a simulated road its strip was cut back square; each side goes on to that road's edge.
  for (const end of [0, 1]) {
    const line = road.centre, a = line.at(end ? -1 : 0), b = line.at(end ? -2 : 1), long = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const reach = p => { for (let d = 0; d < 16; d += 0.25) { const q = [p[0] + (a[0] - b[0]) / long * d, p[1] + (a[1] - b[1]) / long * d]; if (onRoad(q[0], q[1], 0.15)) return q; } return null; };
    const [left, right] = [reach(road.left.at(end ? -1 : 0)), reach(road.right.at(end ? -1 : 0))];
    if (!left || !right) continue;
    const add = (list, p) => end ? list.push(p) : list.unshift(p);
    add(road.left, left); add(road.right, right); add(road.centre, [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2]);
  }
  const [from, to] = terrain.spanLevels(road.centre), count = road.centre.length, total = polylineLength(road.centre) || 1;
  let run = 0;
  const level = road.centre.map((p, i) => { run += i ? Math.hypot(p[0] - road.centre[i - 1][0], p[1] - road.centre[i - 1][1]) : 0; return from + (to - from) * run / total; });
  const stone = hexToRgb("#8c918f"), rail = hexToRgb("#a9afb0");
  const at = (edge, i, up, inwards = 0) => {
    const p = road[edge][i], q = road[edge === "left" ? "right" : "left"][i], long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [p[0] + (q[0] - p[0]) / long * inwards, p[1] + (q[1] - p[1]) / long * inwards, level[i] + up];
  };
  for (let i = 1; i < count; i++) {
    const w = writerAt(...road.centre[i]);
    w.material = MATERIAL.asphalt;
    w.quad(at("right", i - 1, 0.02), at("right", i, 0.02), at("left", i, 0.02), at("left", i - 1, 0.02), hexToRgb("#4a4e50"), [0, 0, 1]);
    w.material = MATERIAL.concrete;
    w.quad(at("left", i - 1, -0.9), at("left", i, -0.9), at("right", i, -0.9), at("right", i - 1, -0.9), stone);
    for (const edge of ["left", "right"]) {
      w.quad(at(edge, i - 1, -0.9), at(edge, i, -0.9), at(edge, i, 0.95), at(edge, i - 1, 0.95), stone);
      w.quad(at(edge, i - 1, 0, 0.18), at(edge, i, 0, 0.18), at(edge, i, 0.95, 0.18), at(edge, i - 1, 0.95, 0.18), rail);
      w.quad(at(edge, i - 1, 0.95), at(edge, i, 0.95), at(edge, i, 0.95, 0.18), at(edge, i - 1, 0.95, 0.18), rail, [0, 0, 1]);
    }
  }
}

// Writers by square chunk of `size` metres; merge() concatenates them into one buffer with contiguous ranges.
function chunked(size, raise = null) {
  const chunkWriters = new Map();
  const writerAt = (x, y) => {
    const i = Math.floor(x / size), j = Math.floor(y / size);
    const key = (i + 32768) * 65536 + (j + 32768);
    let entry = chunkWriters.get(key);
    if (!entry) {
      chunkWriters.set(key, entry = { writer: new Writer(2048), i, j });
    }
    entry.writer.raise = raise; // whatever the last piece written here asked for
    return entry.writer;
  };
  // How far each chunk is written now: what is made later is put back here, so that the order of the pieces stays.
  const mark = () => new Map([...chunkWriters].map(([key, { writer }]) => [key, writer.length]));
  // inserts: [[mark, other chunked set]], in the order of their marks.
  function* mergeSteps(inserts = []) {
    // Concatenate chunks into one buffer with contiguous ranges, sorted for spatial locality.
    const all = new Map();
    for (const set of [chunkWriters, ...inserts.map(([, other]) => other.entries)]) for (const [key, { i, j }] of set) all.set(key, { key, i, j });
    const entries = [...all.values()].sort((a, b) => a.i - b.i || a.j - b.j);
    let total = 0;
    for (const entry of entries) {
      yield;
      const own = chunkWriters.get(entry.key)?.writer;
      entry.parts = [];
      let from = 0;
      for (const [at, other] of inserts) {
        const to = at.get(entry.key) ?? 0, later = other.entries.get(entry.key)?.writer;
        if (own) entry.parts.push([own, from, to]);
        if (later) entry.parts.push([later, 0, later.length]);
        from = to;
      }
      if (own) entry.parts.push([own, from, own.length]);
      for (const [, first, end] of entry.parts) total += end - first;
    }
    const solids = new Float32Array(total), walls = new Float32Array(total / STRIDE * WALL_STRIDE);
    const chunks = [];
    let offset = 0;
    for (const entry of entries) {
      yield;
      const start = offset;
      for (const [writer, from, to] of entry.parts) {
        solids.set(writer.result().subarray(from, to), offset);
        walls.set(writer.wallResult().subarray(from / STRIDE * WALL_STRIDE, to / STRIDE * WALL_STRIDE), offset / STRIDE * WALL_STRIDE);
        offset += to - from;
      }
      const data = solids.subarray(start, offset);
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let o = 0; o < data.length; o += STRIDE) {
        const x = data[o], y = data[o + 1], z = data[o + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      chunks.push({
        first: start / STRIDE, count: data.length / STRIDE,
        cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, cz: (minZ + maxZ) / 2,
        radius: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + 1,
      });
    }
    return { solids, walls, chunks };
  }
  const merge = inserts => drain(mergeSteps(inserts));
  return { writerAt, merge, mergeSteps, mark, entries: chunkWriters };
}

// What the inferred parts are told about their surroundings.
function buildingDetails(scenery, carriageway, onRoad, posts) {
  const footways = (scenery.sidewalks ?? []).map(s => ({ line: s.line.map(p => [p[0], p[1], 0]), half: 0.6 }));
  const commercial = (scenery.areas ?? []).filter(area => area.kind === "commercial");
  const built = footprintIndex((scenery.buildings ?? []).filter(b => !(b.min_height >= 2)).map(b => b.footprint));
  return {
    street: streetFinder(scenery.road_data?.streets ?? [], (scenery.buildings ?? []).filter(b => !(b.min_height >= 2)).map(b => b.footprint)),
    commercial: ring => { const [x, y] = [0, 1].map(k => ring.reduce((sum, p) => sum + p[k], 0) / ring.length); return commercial.some(area => insideRing(area.polygon, x, y)); },
    // A column keeps off the carriageway, lanes and the middle of a mapped footway.
    blocked: (x, y) => onRoad(x, y, 0.3) || Boolean(carriageway?.contains([x, y], 0.3))
      || footways.some(f => f.line.length > 1 && nearestStation(f.line, [x, y]).distance < f.half),
    built,
    // Nothing stands out over the carriageway, into a neighbour, or within 6 m of a signal post (assumed, so it hides no head).
    over: (x, y) => onRoad(x, y, 0.2) || Boolean(carriageway?.contains([x, y], 0.2)) || posts.some(p => Math.hypot(p[0] - x, p[1] - y) < 6)
      || built(x, y),
    frontages: [],
    later: [], // what waits for the shop signs
    roofs: [], // and what stands on the roofs
    holding: chunked(SCENERY_CHUNK), // and what stands there meanwhile
  };
}

// onRoad(x, y, radius): true where a road, junction or crossing lies below; keeps bridge piers off it.
// details: also draw what is typical of the buildings but not mapped (Taiwan's ground floors, arcades and roofs; British and
// American fronts and roofs, building-abroad.js).
export const buildScenery = (scenery, options) => drain(buildScenerySteps(scenery, options));

// The same in pieces: each `yield` of it is a place to let a frame by.
export function* buildScenerySteps(scenery, { groundZ = 0, groundRect = null, onRoad = () => false, region = 0, carriageway = null, trenches = [], details = false, posts = [], later = false, near = null, reach = NEAR_HOUSES_M, terrain = null } = {}) {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (x, y) => {
    if (x < bounds.minX) bounds.minX = x; if (x > bounds.maxX) bounds.maxX = x;
    if (y < bounds.minY) bounds.minY = y; if (y > bounds.maxY) bounds.maxY = y;
  };
  // terrain: the land where it is not flat (scenery/terrain.js). What stands or lies on the ground is still made at groundZ, and
  // moved to the land's height as it is written: each point by itself, a building as one.
  const lie = terrain && ((x, y) => terrain.groundHeightAt(x, y) - groundZ);
  const onLand = writer => Object.assign(writer, terrain && { land: { terrain, level: groundZ } });
  const large = chunked(SCENERY_CHUNK, lie), { writerAt } = large;
  const counts = { buildings: 0, areas: 0, water: 0, railways: 0, barriers: 0, sidewalks: 0, trimmedAtTrench: 0, leftOffTrench: 0, medianStrips: 0 };

  const inferred = details && countryData(scenery?.street?.country).inferredDetails ? buildingDetails(scenery, carriageway, onRoad, posts) : null;
  const town = details ? abroadTown(scenery, { carriageway, onRoad, posts }) : null;
  if (town) Object.assign(town, { later: [], holding: chunked(SCENERY_CHUNK) }); // what waits for the frames after the walls
  const cityStreet = countryData(scenery?.street?.country).wallRegion === CITY_REGION ? cityStreets(scenery) : null;
  const fronts = []; // the walls shop signs hang on (scenery/shop-signs.js)
  const lightBuildings = []; // the walls as light meets them
  // With `later` and `near` ([x, y], where the camera looks), the buildings farther than `reach` from it are made after the
  // first picture, nearest first. Each one's share is put back where it would have been, so the result is the same.
  const holding = (inferred ?? town)?.holding, far = [];
  // A building stands on the lowest ground round its walls; what is made for it later stands there too.
  const build = (at, building, solids, own) => {
    if (!terrain) return addBuilding(solids(...at), building, groundZ, region, scenery.passages ?? [], onRoad, own.inferred, own.fronts, own.light, own.town, scenery.street?.country, cityStreet);
    const ring = building.footprint, low = Math.min(...ring.flatMap((p, i) => { const q = ring[(i + 1) % ring.length]; return [lie(...p), lie((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)]; }));
    const raised = writers => (x, y) => Object.assign(writers(x, y), { raise: () => low }), w = solids(...at);
    const held = own => own && { ...own, holding: { ...own.holding, writerAt: raised(own.holding.writerAt) } };
    const lists = [own.inferred?.later, own.inferred?.roofs, own.town?.later].filter(Boolean), from = lists.map(list => list.length);
    w.raise = () => low;
    const made = addBuilding(w, building, groundZ, region, scenery.passages ?? [], onRoad, held(own.inferred), own.fronts, own.light, held(own.town), scenery.street?.country, cityStreet);
    w.raise = lie;
    lists.forEach((list, k) => {
      for (let i = from[k]; i < list.length; i++) {
        const item = list[i], up = call => call && ((writers, ...rest) => call(raised(writers), ...rest));
        list[i] = typeof item === "function" ? up(item) : { ...item, ground: up(item.ground), parts: up(item.parts) };
      }
    });
    return made;
  };
  const lists = () => [fronts, lightBuildings, ...(inferred ? [inferred.frontages, inferred.later, inferred.roofs] : []), ...(town ? [town.later] : [])];
  let marks = null; // as far as each chunk is written, unless a building has been added since
  for (const building of scenery?.buildings ?? []) {
    let ring = building.footprint;
    if (!(ring?.length >= 3)) continue;
    if (trenches.length && !(building.min_height >= 4.5)) { // one raised over the road passes over the trench
      const trimmed = trimToTrench(ring, trenches);
      if (!trimmed) { counts.leftOffTrench++; continue; }
      if (trimmed !== ring) { counts.trimmedAtTrench++; ring = trimmed; }
    }
    let cx = 0, cy = 0;
    for (const p of ring) { cx += p[0]; cy += p[1]; grow(p[0], p[1]); }
    const at = [cx / ring.length, cy / ring.length], whole = { ...building, footprint: ring };
    const away = later && near ? Math.hypot(at[0] - near[0], at[1] - near[1]) : 0;
    if (away > reach) {
      if (!standing(whole, inferred)) continue;
      marks ??= { solids: large.mark(), held: holding?.mark(), lengths: lists().map(list => list.length) };
      far.push({ building: whole, at, away, marks });
      counts.buildings++;
      continue;
    }
    marks = null;
    if (build(at, whole, writerAt, { inferred, fronts, light: lightBuildings, town })) counts.buildings++;
  }

  // The far buildings, one a step; then what each added goes back into the lists at its place. Returns the merged solids.
  let farMade = false;
  function* farSteps() {
    for (const item of [...far].sort((a, b) => a.away - b.away)) {
      yield;
      const solids = chunked(SCENERY_CHUNK, lie), held = chunked(SCENERY_CHUNK);
      const own = { inferred: inferred && { ...inferred, frontages: [], later: [], roofs: [], holding: held }, town: town && { ...town, later: [], holding: held }, fronts: [], light: [] };
      build(item.at, item.building, solids.writerAt, own);
      item.solids = solids;
      item.held = held;
      item.lists = [own.fronts, own.light, ...(inferred ? [own.inferred.frontages, own.inferred.later, own.inferred.roofs] : []), ...(town ? [own.town.later] : [])];
    }
    lists().forEach((list, k) => {
      const out = [];
      let from = 0;
      const take = to => { for (; from < to; from++) out.push(list[from]); };
      for (const item of far) {
        take(item.marks.lengths[k]);
        for (const value of item.lists[k]) out.push(value);
      }
      take(list.length);
      list.length = 0;
      for (const value of out) list.push(value);
    });
    farMade = true;
  }
  const farInserts = () => far.map(item => [item.marks.solids, item.solids]);
  const heldMerge = () => holding ? holding.merge(farMade ? far.map(item => [item.marks.held, item.held]) : []) : chunked(SCENERY_CHUNK).merge();
  const housesSteps = far.length ? function* () {
    if (!farMade) yield* farSteps();
    const merged = yield* large.mergeSteps(farInserts());
    return { ...merged, holding: heldMerge() };
  } : null;

  for (const barrier of scenery?.barriers ?? []) {
    const line = cleanRing(barrier.line, { keepClosure: true });
    if (line.length < 2) continue;
    // Left open where a road lies: the imported lanes are wider than some mapped streets, and a mapped road is wider than
    // its lanes. What is left under a metre long is not a fence. [假設] the margin and the metre.
    const open = stretches(line, (x, y) => !onRoad(x, y, 0) && !carriageway?.contains([x, y], -0.3));
    if (open.length === 1 && open[0][0] === 0 && open[0][1] >= polylineLength(line)) addBarrier(writerAt, line, barrier.kind, groundZ, scenery.street?.country);
    else for (const [from, to] of open) if (to - from >= 1) addBarrier(writerAt, piece(line, from, to), barrier.kind, groundZ, scenery.street?.country);
    for (const [x, y] of line) grow(x, y);
    counts.barriers++;
  }

  // The slow pieces beside the road (the cut pavements, the slots and strips, the forecourts) are made by groundSteps: at
  // once, or with `later` over the frames after the first picture. They go back to these places, so the result is the same.
  const walks = (scenery?.sidewalks ?? []).filter(sidewalk => sidewalk.line?.length >= 2);
  const walkAt = large.mark(), walkPieces = chunked(SCENERY_CHUNK, lie);
  for (const sidewalk of walks) {
    for (const [x, y] of sidewalk.line) grow(x, y);
    counts.sidewalks++;
  }

  yield;
  // Flat layers in painter's order: land cover by layer, water, rail ballast.
  if (town) counts.abroad = town.made;
  const flat = onLand(new Writer(4096));
  const lift = 0.003;
  // Lots and yards between the buildings of a city block: the map leaves them blank, and grass there reads as countryside.
  if (counts.buildings >= URBAN_BUILDINGS) {
    flat.material = MATERIAL.yard;
    const { minX, minY, maxX, maxY } = bounds, z = groundZ + lift;
    for (let x = minX; x < maxX; x += YARD_M) for (let y = minY; y < maxY; y += YARD_M) {
      const x1 = Math.min(maxX, x + YARD_M), y1 = Math.min(maxY, y + YARD_M);
      flat.quad([x, y, z], [x1, y, z], [x1, y1, z], [x, y1, z], hexToRgb("#6e6c68"), [0, 0, 1]);
    }
  }
  // On a place with land, rock and what grows is the land's own surface (hillside.js), not a flat patch on it.
  const areas = (scenery?.areas ?? []).filter(area => !terrain || !["rock", "grass", "scrub", "forest"].includes(area.kind)).map(area => ({ area, style: AREA_STYLE[area.kind] ?? ["#7f8670", 1] }))
    .sort((a, b) => a.style[1] - b.style[1]);
  // Behind and beside homes the ground is each plot's own: the yards go over the zoned land and under everything mapped on it.
  let yards = counts.buildings >= URBAN_BUILDINGS && details;
  const layYards = () => {
    if (!yards) return;
    yards = false;
    for (const yard of homeYards(scenery, scenery.street?.country, (x, y) => onRoad(x, y, 4) || Boolean(carriageway?.contains([x, y], 4)))) {
      flat.material = MATERIAL.area + yard.surface;
      if (yard.asphalt) flat.material = MATERIAL.asphalt;
      // Tiles are laid like a footway's slabs, square to the house.
      else if (yard.tile) flat.material = MATERIAL.paver + pavingParam(Math.atan2(yard.polygon[2][1] - yard.polygon[1][1], yard.polygon[2][0] - yard.polygon[1][0]));
      flatPolygon(flat, yard.polygon, groundZ + lift, hexToRgb(yard.colour));
      if (yard.surface !== SURFACE.grass) {
        flat.material = MATERIAL.area;
        flatRibbon(flat, [...yard.polygon, yard.polygon[0]], 0.12, groundZ + lift, hexToRgb("#615e59"));
      }
      counts.yards = (counts.yards ?? 0) + 1;
    }
  };
  for (const { area, style } of areas) {
    if (style[1] > 1) layYards();
    if (!(area.polygon?.length >= 3)) continue;
    flat.material = area.kind === "parking" ? MATERIAL.asphalt : MATERIAL.area + (AREA_SURFACE[area.kind] ?? 0);
    flatPolygon(flat, area.polygon, groundZ + lift, hexToRgb(style[0]));
    for (const p of area.polygon) grow(p[0], p[1]);
    counts.areas++;
    if (area.kind === "brownfield") for (const patch of weeds(area)) {
      flat.material = MATERIAL.area + SURFACE.grass;
      flatPolygon(flat, patch, groundZ + lift, hexToRgb("#6b6b48"));
    }
  }
  layYards();
  flat.material = MATERIAL.water;
  const wet = trenches.length ? overGround(flat, trenches) : flat;
  for (const water of scenery?.water ?? []) {
    if (water.polygon?.length >= 3) flatPolygon(wet, water.polygon, groundZ + lift, hexToRgb(WATER));
    else if (terrain?.rivers.some(river => river.line === water.line)) riverWater((x, y) => Object.assign(writerAt(x, y), { raise: null }), terrain.rivers.find(river => river.line === water.line));
    // A brook down a slope: its usual width is for a stream on the level [assumed].
    else if (water.line?.length >= 2) flatRibbon(wet, water.line, Math.max(1, terrain ? (water.width ?? 4) * 0.4 : water.width ?? 4), groundZ + lift, hexToRgb(terrain ? RIVER : WATER));
    else continue;
    counts.water++;
  }
  flat.material = MATERIAL.gravel;
  const rails = [];
  for (const railway of scenery?.railways ?? []) {
    if (railway.tunnel) continue;
    let line = cleanRing(railway.line);
    if (line.length < 2) continue;
    if (terrain && !railway.bridge) line = densify(line.map(([x, y]) => [x, y, 0]), 6);
    const gauge = railway.gauge_m ?? (railway.kind === "tram" || railway.kind === "light_rail" ? 1.435 : 1.067);
    const z = groundZ + (railway.bridge ? railway.height_m ?? 0 : 0);
    if (railway.bridge && terrain) {
      // Level from the track at its end, on piers down to the valley.
      const level = Math.max(...terrain.spanLevels(line)) + 0.02, foot = Math.min(...densify(line.map(([x, y]) => [x, y, 0]), 4).map(([x, y]) => terrain.groundHeightAt(x, y))) - 2;
      const still = (x, y) => Object.assign(writerAt(x, y), { raise: null });
      addRailDeck(still, line, level, foot, onRoad);
      rails.push({ line, gauge, z: level, writers: still });
      counts.railways++;
      continue;
    }
    if (z > groundZ) addRailDeck(writerAt, line, z, groundZ, onRoad);
    else flatRibbon(flat, line, railway.kind === "tram" ? 2.2 : 3.4, groundZ + lift, hexToRgb(BALLAST));
    rails.push({ line, gauge, z });
    counts.railways++;
  }
  // Ground the road closes in around a mapped walk over an island is that island: one outline, raised and kerbed.
  const grounds = carriageway?.roads.length ? islandGrounds(laidRoad(carriageway), scenery?.islands ?? [], { onRoad: (x, y) => onRoad(x, y, -0.4) }) : [];
  const slotAt = large.mark(), slotPieces = chunked(SCENERY_CHUNK, lie), flatAt = flat.length, besides = onLand(new Writer(4096));
  const onGround = trenches.length ? overGround(besides, trenches) : besides;
  function* groundSteps() {
    for (const sidewalk of walks) {
      yield;
      const near = carriageway?.contains.near;
      // Left out where a lane lies below, or where it is mapped well inside the drawn carriageway.
      yield* sidewalkSteps(walkPieces.writerAt, sidewalk, groundZ, (x, y, radius) => onRoad(x, y, radius) || Boolean(carriageway?.contains([x, y], -0.5)),
        near && ((x, y, r) => !onRoad(x, y, r) && !near([x, y], r)), near && ((mx, my, r) => {
          const laid = carriageway.contains.around([mx, my], r);
          return (x, y, radius) => onRoad(x, y, radius) || laid([x, y], -0.5);
        }));
    }
    // What a Taiwanese street has beside its carriageway where the map says nothing (scenery/frontage.js): inferred, so it
    // goes with the other inferred things. Its height is between the yard ground and the road.
    if (inferred && carriageway && counts.buildings >= URBAN_BUILDINGS) {
      const front = yield* frontageSteps({ roads: carriageway.roads.filter(road => !ON_FOOT.has(road.highway) && road.highway !== "service"), kerbs: carriageway.kerbs, contains: p => Boolean(carriageway.contains?.(p)) || onRoad(p[0], p[1], 0) }, scenery);
      yield;
      yield* addFrontage(onGround, front, groundZ + 0.0035);
      yield;
    }
    // Slots of bare ground the separately laid pieces leave in road mouths (scenery/pockets.js), laid just under the roads.
    if (carriageway?.roads.length) counts.medianStrips = yield* pocketDrawSteps(onGround, carriageway, scenery, groundZ + 0.0038, { writerAt: slotPieces.writerAt, groundZ, onRoad, islands: grounds });
  }
  // The flat layer with `pieces` at its place in the painter's order: under the carriageway.
  // A generator: a town's flat layer is over a hundred megabytes, and one copy of it would hold the page for tens of frames.
  const FLAT_PIECE = 1 << 19; // floats in one copy
  function* flatSteps(pieces) {
    const own = flat.result(), out = new Float32Array(own.length + pieces.length);
    for (const [from, at] of [[own.subarray(0, flatAt), 0], [pieces, flatAt], [own.subarray(flatAt), flatAt + pieces.length]])
      for (let i = 0; i < from.length; i += FLAT_PIECE) { out.set(from.subarray(i, i + FLAT_PIECE), at + i); yield; }
    return out;
  }
  const flatWith = pieces => drain(flatSteps(pieces));
  const inserts = [[walkAt, walkPieces], [slotAt, slotPieces]];
  if (!later) drain(groundSteps());
  const withIslands = grounds.length ? { ...carriageway, areas: [...(carriageway.areas ?? []), ...grounds.map(polygon => ({ polygon, surface: "concrete", island: true }))] } : carriageway;
  yield;
  if (carriageway) addCarriageway(trenches.length ? overGround(flat, trenches) : flat, writerAt, withIslands, groundZ, grow, onRoad, terrain);
  const railRgb = hexToRgb("#8d8f8f"), railWebRgb = hexToRgb("#515453");
  const section = [[-0.024, -0.15], [-0.024, -0.017], ...RAIL_HEAD, [0.024, -0.017], [0.024, -0.15]];
  for (const { line, gauge, z, writers = writerAt } of rails) {
    const points = line.map(p => [p[0], p[1], z]);
    for (const offset of [gauge / 2, -gauge / 2]) {
      const rows = section.map(([lateral, height]) =>
        offsetPolyline(points, offset + lateral, 0).left.map(([x, y]) => [x, y, z + 0.15 + height]));
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < 0.05) continue;
        const w = writers((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        w.material = MATERIAL.metal;
        for (let j = 1; j < rows.length; j++) {
          const low = rows[j - 1], high = rows[j];
          const rgb = j > 2 && j < 2 + RAIL_HEAD.length ? railRgb : railWebRgb;
          w.quad(low[i - 1], low[i], high[i], high[i - 1], rgb);
        }
      }
    }
  }

  const { solids, walls, chunks } = large.merge(later ? [] : inserts);
  // Until the pavements are cut, a plain surface lies where they will be, under the road.
  let meanwhile = besides.result();
  if (later) {
    const plain = onLand(new Writer(1024));
    for (const { line, width, asphalt } of walks) {
      plain.material = asphalt ? MATERIAL.asphalt : MATERIAL.concrete;
      flatRibbon(trenches.length ? overGround(plain, trenches) : plain, line, width, groundZ + 0.0033, hexToRgb(asphalt ? "#6d6e6f" : "#8d8880"));
    }
    meanwhile = plain.result();
  }
  // What is left to make once the first picture stands: null where there is nothing.
  const laterSteps = later && (far.length || walks.length || inferred || carriageway?.roads.length) ? function* () {
    if (far.length && !farMade) yield* farSteps();
    yield* groundSteps();
    const merged = yield* large.mergeSteps([...farInserts(), ...inserts]);
    yield;
    // splice: the same as `flat`, told as what differs from the first picture's, so that it need not be sent again.
    const pieces = besides.result();
    return { ...merged, ...(far.length && { holding: heldMerge() }), flat: yield* flatSteps(pieces), splice: { at: flatAt, skip: meanwhile.length, pieces }, medianStrips: counts.medianStrips };
  } : null;

  // Ground beyond the scene's own ground rectangle (four quads around it).
  let ground = new Float32Array(0);
  if (Number.isFinite(bounds.minX) && groundRect && !terrain) {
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

  // finish(signs): the ground floors of the inferred street fronts and the parts in front of them, once the shop signs are
  // placed: the floor under a sign is an open shop, so what is a shop is decided once (scenery/shop-signs.js). The small
  // parts come back as square chunks that are only made (make()) when the view comes near them: most of a town never does.
  const finish = (signs = []) => drain(finishSteps(signs));
  function* finishSteps(signs = []) {
    const front = chunked(SCENERY_CHUNK), near = new Map();
    const lights = inferred ? [] : null; // lit shop fronts, where they stand
    for (const { a, b, top, ground: drawGround, parts } of inferred?.later ?? []) {
      yield;
      drawGround(front.writerAt, signs, lights);
      if (!parts) continue;
      const key = `${Math.floor((a[0] + b[0]) / 2 / DETAIL_CHUNK)},${Math.floor((a[1] + b[1]) / 2 / DETAIL_CHUNK)}`;
      const chunk = near.get(key) ?? near.set(key, { walls: [], box: [Infinity, Infinity, -Infinity, -Infinity], top: 0 }).get(key);
      chunk.walls.push(parts);
      chunk.top = Math.max(chunk.top, top);
      for (const [x, y] of [a, b]) chunk.box = [Math.min(chunk.box[0], x), Math.min(chunk.box[1], y), Math.max(chunk.box[2], x), Math.max(chunk.box[3], y)];
    }
    if (inferred) yield* addSignedFronts(front.writerAt, fronts, inferred.later, signs, lights);
    for (const made of [...inferred?.roofs ?? [], ...town?.later ?? []]) {
      yield;
      made(front.writerAt, signs);
    }
    yield; // merging is a piece of its own
    const detail = [...near.values()].map(({ walls, box: [x0, y0, x1, y1], top }) => ({
      cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cz: top / 2, radius: Math.hypot(x1 - x0, y1 - y0, top) / 2 + 1,
      // made a wall at a time (deferred.js), or at once
      *steps() {
        const writer = new Writer(2048);
        for (const parts of walls) {
          yield;
          parts(() => writer, signs);
        }
        return { solids: writer.result(), walls: writer.wallResult() };
      },
      make() { return drain(this.steps()); },
    }));
    return { front: front.merge(), detail, lights };
  }

  return { lightBuildings, solids, walls, chunks, flat: flatWith(meanwhile), ground, counts, laterSteps, bounds, fronts, frontages: inferred?.frontages ?? [], finish, finishSteps, holding: heldMerge(), housesSteps };
}
