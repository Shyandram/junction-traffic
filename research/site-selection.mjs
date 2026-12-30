import { requireValid } from "./road-map.mjs";

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function coordinates(value) {
  const values = value.split(",").map(part => part.trim());
  if (values.length !== 2 || !values.every(part => decimal.test(part))) return null;
  const [lat, lon] = values.map(part => Number(part) || 0);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon, elevation_m: 0 } : null;
}

function googleLocation(value) {
  const message = "Expected a Google Maps coordinate pin or viewport, or explicit coordinates lat,lon";
  let url;
  try { url = new URL(value); } catch { throw new Error(message); }
  requireValid(url.protocol === "https:" && !url.username && !url.password && !url.port &&
    ["www.google.com", "maps.google.com", "google.com", "www.google.com.tw", "maps.google.com.tw"].includes(url.hostname), message);
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { throw new Error(message); }
  const parameters = url.searchParams;
  for (const key of ["query", "q", "center", "api", "map_action"]) requireValid(parameters.getAll(key).length <= 1, message);
  requireValid(!parameters.has("query_place_id") && !parameters.has("place_id") && !parameters.has("cid"), message);
  const legacy = /^\/maps\/?$/.test(path) || (url.hostname.startsWith("maps.") && path === "/");
  const officialSearch = /^\/maps\/search\/?$/.test(path) && parameters.get("api") === "1";
  let origin;
  if (officialSearch || legacy) {
    requireValid(!(parameters.has("query") && parameters.has("q")) &&
      !(parameters.has("center") && (parameters.has("query") || parameters.has("q"))), message);
    const query = officialSearch ? parameters.get("query") : parameters.get("q");
    origin = query === null ? null : coordinates(query);
    if (origin) return { origin, input: "google-pin" };
  }
  if (legacy && parameters.get("api") === "1" && parameters.get("map_action") === "map") {
    origin = coordinates(parameters.get("center") ?? "");
  } else if (!url.search) {
    const viewport = /^\/maps\/@([^,]+,[^,]+),\d+(?:\.\d+)?z\/?$/.exec(path);
    if (viewport) origin = coordinates(viewport[1]);
    const pin = /^\/maps\/search\/([^/]+)\/?$/.exec(path);
    if (pin && coordinates(pin[1])) return { origin: coordinates(pin[1]), input: "google-pin" };
  }
  requireValid(origin, message);
  return { origin, input: "google-viewport" };
}

export function selectSite(value, halfSizeM) {
  requireValid(typeof value === "string" && value.trim().length > 0 && value.length <= 2048, "Expected site coordinates or a Google Maps URL");
  requireValid(Number.isFinite(halfSizeM) && halfSizeM >= 50 && halfSizeM <= 5_000,
    "Expected a site half-size of 50–5000 metres");
  const trimmed = value.trim();
  const direct = coordinates(trimmed);
  const { origin, input } = direct ? { origin: direct, input: "coordinates" } : googleLocation(trimmed);
  return { area: { origin, half_size_m: halfSizeM }, input };
}

export function selectSiteBounds(bounds) {
  const { minlat, minlon, maxlat, maxlon } = bounds ?? {};
  requireValid([minlat, minlon, maxlat, maxlon].every(Number.isFinite) && minlat >= -90 && maxlat <= 90 &&
    minlon >= -180 && maxlon <= 180 && minlat < maxlat && minlon < maxlon, "Invalid site bounds");
  const origin = { lat: (minlat + maxlat) / 2, lon: (minlon + maxlon) / 2, elevation_m: 0 };
  return { area: { origin, bounds: { minlat, minlon, maxlat, maxlon } }, input: "bounds" };
}

// The area of a place of studio/js/places.js: a square of halfSizeM about its pin, or its own stated rectangle.
export const placeArea = place => place.bounds ? selectSiteBounds(place.bounds).area : selectSite(`${place.lat},${place.lon}`, place.halfSizeM).area;
