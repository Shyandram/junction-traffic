// A coarse, offline answer to "which country is this point in?", only for the countries that have a motorcycle-share default
// (vehicle-mix-data.js). It is NOT a geocoder: the shapes are hand-drawn and kept a little inside each country's border, so a
// point near a border (or in a country that has no default) is reported as unknown. Unknown means the caller uses the global
// fallback and says so. [assumption] hand-drawn outlines, checked against the sample cities in country-coarse.test.mjs.
// Polygons are [lat, lon] rings; boxes are [south, west, north, east].

const BOXES = {
  // Taiwan island only (no Penghu, Kinmen or Matsu). The Fujian coast is more than 100 km west of 120.0 E.
  TW: [[22.0, 120.0, 25.2, 122.0]],
  // Great Britain's England, Wales and southern Scotland, kept east of Ireland and Northern Ireland (west edge -4.9 above 52 N,
  // -5.7 below it) and below the Scottish west coast. Northern Ireland, the Scottish islands and the Channel Islands are unknown.
  GB: [[50.0, -5.7, 52.0, 1.8], [52.0, -4.9, 55.0, 1.8], [55.0, -4.5, 58.6, -1.7]],
};

// The 48 contiguous US states, drawn clockwise from the north-west corner: along 48.9 N, down the Great Lakes shore, the Atlantic,
// Gulf and Mexican border (a little north of the border), up the Pacific. Alaska, Hawaii and the territories are unknown.
const POLYGONS = {
  US: [[48.2, -124.8], [48.5, -122.5], [48.8, -120.0], [48.9, -117.5], [48.9, -95.5], [48.4, -93.5], [48.0, -91.0], [47.5, -89.7],
    [47.5, -87.5], [46.8, -85.5], [46.2, -84.6], [45.9, -84.0], [44.0, -82.4], [43.2, -82.6], [42.9, -83.2], [41.7, -83.6],
    [41.85, -81.0], [42.45, -79.5], [43.0, -78.9], [43.3, -77.5], [43.5, -76.3], [44.4, -75.6], [44.9, -74.8], [44.95, -73.4],
    [44.95, -71.5], [45.3, -70.9], [45.7, -70.4], [46.4, -70.0], [47.2, -68.9], [47.3, -68.3], [46.9, -67.8], [45.2, -67.3],
    [44.8, -66.8], [43.0, -68.0], [40.0, -69.0], [35.0, -74.0], [31.0, -79.0], [25.8, -79.7], [24.7, -80.0], [24.0, -81.0],
    [24.0, -82.5], [24.8, -83.5], [25.5, -90.0], [26.5, -96.5], [26.5, -97.0], [27.2, -99.4], [29.0, -100.9], [29.6, -102.5],
    [30.3, -104.9], [31.95, -106.6], [31.9, -108.1], [31.95, -111.0], [32.75, -114.8], [32.75, -116.95], [32.58, -117.3],
    [33.5, -118.6], [34.5, -120.7], [36.5, -122.2], [38.5, -123.9], [40.5, -124.7], [43.0, -124.7], [46.0, -124.2], [48.0, -124.8]],
};

function inPolygon(lat, lon, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [lat1, lon1] = ring[index], [lat2, lon2] = ring[previous];
    if ((lat1 > lat) !== (lat2 > lat) && lon < (lon2 - lon1) * (lat - lat1) / (lat2 - lat1) + lon1) inside = !inside;
  }
  return inside;
}

// ISO 3166-1 alpha-2 code, or null when the point is outside every outline.
export function countryForPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  for (const [code, boxes] of Object.entries(BOXES)) {
    if (boxes.some(([south, west, north, east]) => lat >= south && lat <= north && lon >= west && lon <= east)) return code;
  }
  for (const [code, ring] of Object.entries(POLYGONS)) if (inPolygon(lat, lon, ring)) return code;
  return null;
}
