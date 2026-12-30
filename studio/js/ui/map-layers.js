// Map layers that come from data we already have: the simulable footprint of a place (zoom 15 and deeper) and the badge
// that says how many saved runs belong to a place. Pure; map-home.js draws them.
import { mercator } from "./map-core.js";

export const FOOTPRINT_MIN_ZOOM = 15;

// The box the site importer can simulate: the place's centre plus or minus its half width. Places without a snapshot
// (the Taichung pin-only places) have no such box.
export function footprintBox(place) {
  if (!place.snapshots?.length) return null;
  if (place.bounds) return { ...place.bounds };
  if (!(place.halfSizeM > 0)) return null;
  const dLat = place.halfSizeM / 111_320;
  const dLon = place.halfSizeM / (111_320 * Math.cos(place.lat * Math.PI / 180));
  return { minlat: place.lat - dLat, maxlat: place.lat + dLat, minlon: place.lon - dLon, maxlon: place.lon + dLon };
}

// The box's corners in the engine's unit square: { west, north, east, south }.
export function footprintUnits(box) {
  const [west, north] = mercator(box.minlon, box.maxlat), [east, south] = mercator(box.maxlon, box.minlat);
  return { west, north, east, south };
}

export const normalizePath = path => String(path).replace(/\\/gu, "/").replace(/^(\.\/)+/u, "");

// runs: the saved runs ({ name, osm }) -> Map(place id -> { count, names }) for every place one of whose snapshot paths
// equals a run's osm path. A run whose snapshot is not a place's (a downloaded one) matches nothing.
export function runBadges(places, runs) {
  const byPath = new Map(places.flatMap(place => place.snapshots.map(snapshot => [normalizePath(snapshot.path), place.id])));
  const badges = new Map();
  for (const run of runs ?? []) {
    const id = run?.osm ? byPath.get(normalizePath(run.osm)) : null;
    if (!id) continue;
    const badge = badges.get(id) ?? { count: 0, names: [] };
    badge.count++;
    badge.names.push(run.name);
    badges.set(id, badge);
  }
  return badges;
}
