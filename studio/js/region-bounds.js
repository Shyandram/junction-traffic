export const MAX_MAP_LATITUDE = 85.0511287798066;
export const REGION_WARNING_M = 1500;
export const REGION_LIMIT_M = 3000;
// v0.4 T8, decision D4 (provisional, user may veto): the longest side of a region that contains a motorway or trunk when the
// run is on the C++ core. It is the measured value in research/v04/region-cost.json (largest side whose extrapolated 20-minute
// run finishes within 2 minutes on one core; the 2-minute target is an assumption). A test keeps this constant equal to the record.
export const REGION_LIMIT_FREEWAY_M = 20000;
const FREEWAY_HIGHWAYS = new Set(["motorway", "motorway_link", "trunk", "trunk_link"]);

export function regionLimitFor({ engine, hasMotorway } = {}) {
  return engine === "cpp" && hasMotorway === true ? REGION_LIMIT_FREEWAY_M : REGION_LIMIT_M;
}

// True when an OSM element list (Overpass JSON `elements`) has a way tagged motorway or trunk (links included).
export function hasFreewayRoad(elements) {
  return Array.isArray(elements) && elements.some(row => row?.type === "way" && FREEWAY_HIGHWAYS.has(row.tags?.highway));
}

export function hasGeographicBounds(bounds) {
  return bounds && [bounds.minlat, bounds.minlon, bounds.maxlat, bounds.maxlon].every(Number.isFinite) &&
    bounds.minlat >= -MAX_MAP_LATITUDE && bounds.maxlat <= MAX_MAP_LATITUDE && bounds.minlat < bounds.maxlat &&
    bounds.minlon >= -180 && bounds.maxlon <= 180 && bounds.minlon < bounds.maxlon;
}

export function regionSize(bounds) {
  const radians = Math.PI / 180;
  const midLatitude = (bounds.minlat + bounds.maxlat) / 2 * radians;
  const eccentricitySquared = 0.0066943799901413165;
  const factor = 1 - eccentricitySquared * Math.sin(midLatitude) ** 2;
  const radius = 6378137 / Math.sqrt(factor);
  const width = (bounds.maxlon - bounds.minlon) * radians * radius * Math.cos(midLatitude);
  const height = (bounds.maxlat - bounds.minlat) * radians * radius * (1 - eccentricitySquared) / factor;
  return { width, height, area: width * height / 1e6, longest: Math.max(width, height) };
}
