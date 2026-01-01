import { hasGeographicBounds } from "./js/region-bounds.js";

export const OSM_USER_AGENT = "junction-studio/1.0";
const SEARCH_URL = process.env.JUNCTION_GEOCODE_URL ?? "https://nominatim.openstreetmap.org/search";
const resultsByQuery = new Map();
const CACHE_SIZE = 128;
let lastRequest = -Infinity;
let searching = false;

function selection(row) {
  const lat = Number(row?.lat), lon = Number(row?.lon);
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
      typeof row?.display_name !== "string" || !row.display_name.trim()) return null;
  const [minlat, maxlat, minlon, maxlon] = Array.isArray(row.boundingbox) ? row.boundingbox.map(Number) : [];
  const bounds = { minlat, minlon, maxlat, maxlon };
  return { label: row.display_name, lat, lon, ...(hasGeographicBounds(bounds) && { bounds }) };
}

export async function geocode(body) {
  const { q } = body ?? {};
  const query = typeof q === "string" ? q.trim() : "";
  if (query.length < 1 || query.length > 200) {
    throw Object.assign(new Error("請輸入 1～200 個字元的城市或地點。"), { status: 400 });
  }
  if (resultsByQuery.has(query)) return { results: resultsByQuery.get(query) };
  if (searching || performance.now() - lastRequest < 1100) {
    throw Object.assign(new Error("搜尋服務限制查詢頻率，請稍候再搜尋。"), { status: 429 });
  }
  searching = true;
  lastRequest = performance.now();
  try {
    const url = new URL(SEARCH_URL);
    url.search = new URLSearchParams({ format: "jsonv2", limit: "8", q: query });
    const response = await fetch(url, { headers: { "User-Agent": OSM_USER_AGENT }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`Geocoder HTTP ${response.status}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error("Expected geocoder results");
    const results = rows.map(selection).filter(Boolean).slice(0, 8);
    if (resultsByQuery.size === CACHE_SIZE) resultsByQuery.delete(resultsByQuery.keys().next().value);
    resultsByQuery.set(query, results);
    return { results };
  } catch (cause) {
    throw Object.assign(new Error("無法查詢地點，請稍後再試。", { cause }), { status: 502 });
  } finally {
    searching = false;
  }
}
