// How each country's traffic lights look and where they stand.
// Display only: the simulation reads the signal groups, never these heads or posts. Values with no source are marked assumed.
//
// The values and their sources are in countries/<code>.js.
import { COUNTRIES, NONE, countryData, whichCountry } from "../countries/index.js";

// "TW" | "GB" | "US" | "other" | null (no geographic origin: a sandbox or hand-built scene).
export const countryOf = map => whichCountry(map).code;

// The country at a coordinate, for a place not yet imported. Without a stated driving side, the left is assumed: it matters only
// to tell Britain and Ireland from their neighbours.
export function countryAt(lat, lon, drivingSide) {
  return whichCountry({ lat, lon, driving_side: drivingSide || "left" }).code;
}

// Sandbox scenes keep what they always drew.
export const SIGNAL_STYLES = { sandbox: NONE.signal, ...Object.fromEntries(COUNTRIES.map(c => [c.code, c.signal])), other: countryData("other").signal };
export const signalStyle = map => countryData(countryOf(map)).signal;
