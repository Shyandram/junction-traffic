// "Which country is this point in?" for figures that are national (motorcycle share, demand) and for signal timing. The outlines
// and each country's values are in countries/; unknown (null) means the caller uses the global fallback and says so. Outlines are
// hand-drawn and checked against the sample cities in the tests.
import { countryData, whichCountry } from "./countries/index.js";

export { inPolygon } from "./countries/index.js";

// ISO 3166-1 alpha-2 code, or null when the point is not well inside any outline.
export function countryForPoint(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) ? whichCountry({ lat, lon }).inside : null;
}

// Signal timing of an imported place, seconds, by country (the sequence itself is research/signal-timeline.mjs); outlying parts
// follow their country too.
export function signalTimingFor(origin) {
  const country = whichCountry({ lat: origin?.lat, lon: origin?.lon }).law;
  return { country, walk_buffer_s: 0, walk_intergreen_s: 0, after_walk_s: 0, ...countryData(country).timing };
}
