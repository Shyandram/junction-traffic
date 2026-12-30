// Which side an imported place drives on when nobody says. Land that drives on the left, the right-driving coast and border near it, and
// (coarsely) the right-driving land come from Natural Earth (driving-side.py, which also cites the list of left-driving countries). Near
// where the sides differ, and on no land the data draws (1:10m omits many small islands, on either side), nothing is guessed.
// OSM's driving_side is not read: the snapshots hold roads, not the country relations that carry it, and on a road it marks a local exception.
import { inPolygon } from "../studio/js/country-coarse.js";
import { LEFT_LAND, RIGHT_EDGE, RIGHT_LAND } from "./driving-side-data.mjs";

const NEAR_M = 2000;       // the sides differ this close to the area: unknown (covers the data's simplification and scale; assumed)
const OFFSHORE_M = 8000;   // past a ring but this close it is still that land: rings far from the other side are simplified 5 km
const CLEAR_M = 10000;     // ... unless right-driving land is this close, where the ring is drawn finely (assumed)
const pairs = flat => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
const boxed = flat => {
  const line = pairs(flat), lats = line.map(p => p[0]), lons = line.map(p => p[1]);
  return { line, box: [Math.min(...lats), Math.min(...lons), Math.max(...lats), Math.max(...lons)] };
};
const within = ({ line, box: [s, w, n, e] }, lat, lon) => lat >= s && lat <= n && lon >= w && lon <= e && inPolygon(lat, lon, line);
let land, edges, others;

// Metres from the point to the nearest of the lines; Infinity beyond `reach`.
function distance(lat, lon, lines, reach) {
  const y = 111_320, x = y * Math.cos(lat * Math.PI / 180);
  let best = Infinity;
  for (const { line, box: [s, w, n, e] } of lines) {
    if ((s - lat) * y > reach || (lat - n) * y > reach || (w - lon) * x > reach || (lon - e) * x > reach) continue;
    for (let i = 0; i + 1 < line.length || i === 0; i++) {
      const a = line[i], b = line[i + 1] ?? a;
      const ax = (a[1] - lon) * x, ay = (a[0] - lat) * y, dx = (b[1] - a[1]) * x, dy = (b[0] - a[0]) * y;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best <= reach ? best : Infinity;
}

// area: as selectSite / selectSiteBounds return it -> { side: "left" | "right", known }. Unknown places get "right" and the caller says so.
export function drivingSideFor({ origin, half_size_m, bounds }) {
  const { lat, lon } = origin ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { side: "right", known: false };
  land ??= LEFT_LAND.map(boxed);
  edges ??= RIGHT_EDGE.map(boxed);
  const radius = bounds ? Math.hypot((bounds.maxlat - bounds.minlat) * 111_320, (bounds.maxlon - bounds.minlon) * 111_320 * Math.cos(lat * Math.PI / 180)) / 2 : Math.SQRT2 * (half_size_m ?? 0);
  const right = distance(lat, lon, edges, radius + CLEAR_M);
  const inside = land.some(ring => within(ring, lat, lon));
  if (inside) return right <= radius + NEAR_M ? { side: "right", known: false } : { side: "left", known: true };
  const offshore = distance(lat, lon, land, OFFSHORE_M) < Infinity;
  if (right <= radius + NEAR_M || offshore && right < Infinity) return { side: "right", known: false };
  if (offshore) return { side: "left", known: true };
  others ??= RIGHT_LAND.map(boxed);
  return { side: "right", known: others.some(ring => within(ring, lat, lon)) || distance(lat, lon, others, OFFSHORE_M) < Infinity };
}
