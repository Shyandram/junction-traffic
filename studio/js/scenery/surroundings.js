// The surroundings of a real place (buildings, land use, water, footways, trees, street furniture) are a second OpenStreetMap
// file beside its road snapshot: fetched once, recorded in surroundings.record.json, read only by Studio's drawing. No importer
// or core reads it, so the traffic packages stay as they are. It is found by location, because a site run carries a pinned
// copy of the road snapshot and not the fixture's path.
import { PLACES } from "../places.js";

const NEAR_M = 150;

const nearest = (origin, key) => {
  const metres = place => Math.hypot((place.lat - origin.lat) * 111320, (place.lon - origin.lon) * 111320 * Math.cos(origin.lat * Math.PI / 180));
  return PLACES.filter(place => place[key] && metres(place) <= NEAR_M).sort((a, b) => metres(a) - metres(b))[0]?.[key] ?? null;
};
export function surroundingsFor(origin) {
  return nearest(origin, "surroundings");
}
// Trees found in a canopy height map (canopy.js), for the places that have them.
export function canopyFor(origin) {
  return nearest(origin, "canopy");
}
// A second snapshot of building footprints (footprints.js), for the places that have one.
export function footprintsFor(origin) {
  return nearest(origin, "footprints");
}
// Buildings of a city model that stand in place of the map's (city-model.js), and their roof and wall surfaces.
export function cityModelFor(origin) {
  return { buildings: nearest(origin, "cityModel"), shapes: nearest(origin, "cityShapes") };
}
// The heights of the land round it (terrain.js), for the places that have a cut of an elevation model.
export function elevationFor(origin) {
  return nearest(origin, "elevation");
}
export function landFor(origin) {
  return nearest(origin, "land");
}
// The buildings with a model of their own (landmarks.js), for the places that have such a list.
export function landmarksFor(origin) {
  return nearest(origin, "landmarks");
}

// One element per type and id: the road snapshot's tags win, because the simulated roads were built from them.
export function mergeOsm(roads, around) {
  const elements = new Map();
  for (const element of [...(around.elements ?? []), ...(roads.elements ?? [])]) {
    const key = `${element.type}/${element.id}`, before = elements.get(key);
    elements.set(key, before ? { ...before, ...element, ...((before.tags || element.tags) && { tags: { ...before.tags, ...element.tags } }) } : element);
  }
  return { ...roads, elements: [...elements.values()] };
}
