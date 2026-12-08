// Street-level vectors for the world map: at zoom 16 and deeper, the places that have a local OSM snapshot get their
// roads drawn by us, in the map theme's palette (spec sections 4.2 and 4.3). The highway parser here is our own:
// osm-scenery.js's buildScenery returns buildings, water and trees but not roads, and it is not changed. Everything
// except loadVector() and drawVector() is pure, so node:test runs it without a DOM.
import { mercator } from "./map-core.js";

export const VECTOR_MIN_ZOOM = 16;

// OSM `highway` class -> base line width in CSS pixels at zoom 16 (section 4.3). A "*_link" takes its parent's class.
export const ROAD_BASE = { motorway: 2.2, trunk: 2.2, primary: 1.8, secondary: 1.4, tertiary: 1, residential: 1, unclassified: 1,
  service: 0.6, track: 0.6, footway: 0.5, path: 0.5, cycleway: 0.5 };
const FALLBACK_BASE = 1; // an unlisted class (living_street, pedestrian, steps ...) is drawn like a residential street
const DASHED = new Set(["footway", "path", "cycleway"]);
const MAJOR = new Set(["motorway", "trunk", "primary", "secondary"]);
const NOT_BUILT = new Set(["proposed", "construction", "abandoned", "razed", "no", "platform", "services", "rest_area", "corridor"]);

const classOf = highway => (highway.endsWith("_link") ? highway.slice(0, -5) : highway);
export const roadBase = highway => ROAD_BASE[classOf(highway)] ?? FALLBACK_BASE;

// w(z) = base * 1.35^(z - 16), clamped to [0.4, 3 x base].
export function lineWidth(highway, zoom) {
  const base = roadBase(highway);
  return Math.min(3 * base, Math.max(0.4, base * 1.35 ** (zoom - VECTOR_MIN_ZOOM)));
}

// Road palette per map theme (the paper colour is the theme's own, spec 4.3). Ink's minor and casing colours are
// [design choice]: the spec fixes only the ink line (#1f2328) and the night pair.
export const VECTOR_PALETTES = {
  ink: { paper: "#f4f1ea", major: "#1f2328", minor: "#5b6168", casing: "#b4b0a6", edge: "#c2410c" },
  night: { paper: "#0f141a", major: "#8fa3b8", minor: "#3a4654", casing: "#0a0e12", edge: "#ffb454" },
};

export function roadStyle(way, zoom, theme = "ink") {
  const palette = VECTOR_PALETTES[theme] ?? VECTOR_PALETTES.ink;
  const width = lineWidth(way.highway, zoom);
  const dashed = DASHED.has(classOf(way.highway)) || way.tunnel;
  return { width, color: MAJOR.has(classOf(way.highway)) ? palette.major : palette.minor, dash: dashed ? [4, 3] : [],
    casing: way.bridge ? width + 2 : 0, casingColor: palette.casing };
}

// OSM API 0.6 JSON ({ elements: [node, way, ...] }) -> [{ id, highway, points: [[lat, lon] ...], bridge, tunnel, layer }].
// Reads only `way` elements that carry a `highway` tag; geometry comes from node refs, or from an inline `geometry`
// list (Overpass "out geom"). A way with fewer than two resolvable points is dropped.
export function parseHighways(osm) {
  const nodes = new Map();
  for (const element of osm?.elements ?? []) if (element?.type === "node") nodes.set(element.id, [element.lat, element.lon]);
  const roads = [];
  for (const way of osm?.elements ?? []) {
    const tags = way?.tags;
    if (way?.type !== "way" || !tags?.highway || NOT_BUILT.has(tags.highway)) continue;
    const points = (way.nodes?.length ? way.nodes.map(id => nodes.get(id)) : (way.geometry ?? []).map(point => [point.lat, point.lon]))
      .filter(point => point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
    if (points.length < 2) continue;
    const layer = Number.parseInt(tags.layer ?? "0", 10) || 0;
    roads.push({ id: way.id, highway: tags.highway, points, layer,
      bridge: Boolean(tags.bridge) && tags.bridge !== "no", tunnel: tags.tunnel === "yes" || layer < 0 });
  }
  return roads;
}

export function vectorBounds(ways) {
  if (!ways.length) return null;
  const bounds = { minlat: Infinity, maxlat: -Infinity, minlon: Infinity, maxlon: -Infinity };
  for (const way of ways) {
    for (const [lat, lon] of way.points) {
      bounds.minlat = Math.min(bounds.minlat, lat);
      bounds.maxlat = Math.max(bounds.maxlat, lat);
      bounds.minlon = Math.min(bounds.minlon, lon);
      bounds.maxlon = Math.max(bounds.maxlon, lon);
    }
  }
  return bounds;
}

// The server serves only the paths listed in places.js (map-routes.mjs); the path is a query value, never joined here.
export const snapshotUrl = path => `/studio-api/map/snapshot?path=${encodeURIComponent(path)}`;

// Loads and parses a snapshot once. Resolves to { ways, bounds } or null when the snapshot cannot be had (no server).
export function createVectorStore(fetchJson = path => fetch(snapshotUrl(path)).then(response => (response.ok ? response.json() : null))) {
  const cache = new Map(); // path -> { ways, bounds } | null | Promise
  return {
    get: path => { const hit = cache.get(path); return hit && !(hit instanceof Promise) ? hit : null; },
    load(path) {
      if (!cache.has(path)) {
        cache.set(path, Promise.resolve().then(() => fetchJson(path)).then(osm => {
          const ways = parseHighways(osm);
          const value = ways.length ? { ways, bounds: vectorBounds(ways) } : null;
          cache.set(path, value);
          return value;
        }, () => { cache.set(path, null); return null; }));
      }
      const hit = cache.get(path);
      return hit instanceof Promise ? hit : Promise.resolve(hit);
    },
  };
}

// Draws one patch on a 2D context. view: { zoom, left, top, size } (world pixel window of the map surface at `zoom`).
// Returns the number of road paths drawn (the smoke test and the status line read it).
export function drawVector(ctx, patch, { zoom, left, top, size, width, height }, theme = "ink") {
  const palette = VECTOR_PALETTES[theme] ?? VECTOR_PALETTES.ink;
  const toScreen = ([lat, lon]) => { const [x, y] = mercator(lon, lat); return [x * size - left, y * size - top]; };
  const [west, north] = toScreen([patch.bounds.maxlat, patch.bounds.minlon]), [east, south] = toScreen([patch.bounds.minlat, patch.bounds.maxlon]);
  if (east < 0 || west > width || south < 0 || north > height) return 0;
  ctx.fillStyle = palette.paper;
  ctx.fillRect(west, north, east - west, south - north);
  ctx.lineJoin = "round";
  // casings first, then the roads: bridges and tunnels read the same wherever they cross
  const drawn = [];
  for (const way of [...patch.ways].sort((a, b) => a.layer - b.layer)) {
    const style = roadStyle(way, zoom, theme);
    const path = new Path2D();
    way.points.forEach((point, index) => { const [x, y] = toScreen(point); if (index) path.lineTo(x, y); else path.moveTo(x, y); });
    drawn.push({ path, style });
  }
  ctx.lineCap = "butt";
  for (const { path, style } of drawn) if (style.casing) { ctx.setLineDash([]); ctx.strokeStyle = style.casingColor; ctx.lineWidth = style.casing; ctx.stroke(path); }
  ctx.lineCap = "round";
  for (const { path, style } of drawn) { ctx.setLineDash(style.dash); ctx.strokeStyle = style.color; ctx.lineWidth = style.width; ctx.stroke(path); }
  ctx.setLineDash([]);
  return drawn.length;
}
