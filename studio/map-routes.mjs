// Map routes: tile source configuration and the place list (same mounting style as builder/routes.mjs).
//   GET /studio-api/map/config  -> { tiles: { url, attribution, maxZoom } | { url: null, ... } }
//   GET /studio-api/map/places  -> { places: [...] } each snapshot with `available` (file exists; contents are not read)
//   GET /studio-api/map/snapshot?path=<manifest path>  -> the OSM snapshot JSON, only for a path listed in places.js
//   GET /studio-api/map/interchanges -> { registry, types, runnable }: the freeway interchange registry of this branch
// Environment: JUNCTION_TILE_URL (needs {z}, {x}, {y}; "none" = no basemap, the public-build default),
// JUNCTION_TILE_ATTRIBUTION, JUNCTION_TILE_MAXZOOM. The browser fetches tiles itself; the server never proxies,
// caches or prefetches them (OSM tile policy).
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { CORE_CATALOG } from "./catalog.mjs";
import { PLACES } from "./js/places.js";

const DEFAULT_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const DEFAULT_ATTRIBUTION = "© OpenStreetMap contributors";

export function tileConfig(env = process.env) {
  const raw = env.JUNCTION_TILE_URL?.trim() || DEFAULT_URL;
  let url = null;
  if (raw !== "none") {
    const valid = ["{z}", "{x}", "{y}"].every(token => raw.includes(token)) && /^https?:\/\//u.test(raw) && URL.canParse(raw.replace(/[{}]/gu, ""));
    if (!valid) throw new Error(`JUNCTION_TILE_URL must be an http(s) URL containing {z}, {x} and {y}, or "none" (got ${raw}).`);
    url = raw;
  }
  const maxZoom = env.JUNCTION_TILE_MAXZOOM === undefined ? 19 : Number(env.JUNCTION_TILE_MAXZOOM);
  if (!Number.isInteger(maxZoom) || maxZoom < 2 || maxZoom > 19) throw new Error(`JUNCTION_TILE_MAXZOOM must be an integer from 2 to 19 (got ${env.JUNCTION_TILE_MAXZOOM}).`);
  return { url, attribution: env.JUNCTION_TILE_ATTRIBUTION?.trim() || DEFAULT_ATTRIBUTION, maxZoom };
}

// The interchange registry exists only on branches that have research/freeway-template-registry.mjs; a branch without it
// (or whose registry fails to load) reports `registry: false` and no types.
const loadRegistryFile = root => async () => {
  try { return await import(pathToFileURL(join(root, "research", "freeway-template-registry.mjs")).href); }
  catch { return null; }
};
const SNAPSHOT_PATHS = new Set(PLACES.flatMap(place => place.snapshots.map(snapshot => snapshot.path)));

export function createMapRoutes({ root, env = process.env, loadRegistry = loadRegistryFile(root) }) {
  const tiles = tileConfig(env); // fails at start-up, not on the first request
  const exists = path => access(join(root, path)).then(() => true, () => false);
  return async function mapRoutes(request, response, route, send) {
    if (request.method !== "GET") return false;
    if (route === "/map/config") {
      send(response, 200, { tiles });
      return true;
    }
    if (route === "/map/snapshot") {
      // Only a path that equals a manifest entry exactly is read; the client never supplies a file name of its own.
      const path = new URL(request.url, "http://localhost").searchParams.get("path");
      if (!path || !SNAPSHOT_PATHS.has(path)) { send(response, 404, { error: "Unknown snapshot." }); return true; }
      try {
        const text = await readFile(join(root, path), "utf8");
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        response.end(text);
      } catch { send(response, 404, { error: "Snapshot not found." }); }
      return true;
    }
    if (route === "/map/interchanges") {
      let types = null;
      try { types = (await loadRegistry())?.listTemplates?.() ?? null; } catch { types = null; }
      send(response, 200, { registry: Boolean(types), types: types ?? [],
        runnable: CORE_CATALOG.filter(entry => entry.interchangeType).map(entry => ({ id: entry.id, type: entry.interchangeType })) });
      return true;
    }
    if (route === "/map/places") {
      const places = await Promise.all(PLACES.map(async place => ({ ...place,
        snapshots: await Promise.all(place.snapshots.map(async snapshot => ({ ...snapshot, available: await exists(snapshot.path) }))) })));
      send(response, 200, { places });
      return true;
    }
    return false;
  };
}
