// One file per country (tw.js, gb.js, us.js, jp.js, other.js), and the one function that says which country a point, map or package is in.
// Adding a country: docs/how-to-add-a-country.md. Every file answers every question below; countries.test.mjs fails otherwise.
import TW from "./tw.js";
import GB from "./gb.js";
import US from "./us.js";
import JP from "./jp.js";
import OTHER from "./other.js";
import { FIGURES } from "./shared.js";

export const COUNTRIES = [TW, GB, US, JP]; // checked in this order
// Whose vehicles the library variants are (library/data/composition.js).
export const LIBRARY_COUNTRY = TW.code;
// The questions, by group. null means "none here"; a missing key is an unanswered question and fails the test.
export const QUESTIONS = [
  "code", "name", "note", "outline",
  "side", "units", "zone",                                                             // driving
  "signal", "lampIntensity_cd", "mastArms", "timing", "walk", "signalPlan",             // signals
  "priority", "crossing", "laneDropTurns", "basis",                                     // junctions with nothing mapped
  "lines", "paintBorrow", "yellowLines", "stopLine_m", "paintAsMapped", "crossingTags", "crossingsAsMapped", "gbMarks",
  "cycleCrossing", "cycleLane", "busLanes", "cycleMarks", "arrowSetback_m", "railGauge_m", "road", "footwayToKerb", "drawnLines", "zebraBar", // markings
  "signs", "trees", "postBox", "vending", "tactile", "warnDiamonds", "busStop", "lamps", "litLanes", "motoBays", "hoarding", "shopSigns", // signs and street things
  "bodies", "paint", "fleet", "beacon", "signalsOnApproach",                                     // vehicles
  "houseTypes", "inferredDetails", "usualHeight_m", "grassShare", "grassBesideStreet", "surfaceRegion", "wallRegion", "abroad", // houses
  "wreck", "demand", "mix", "guide",                                                    // aftermath and figures
];

// A scene with no geographic origin (a sandbox, a hand-built map): it has no local look to get wrong, and keeps what such scenes
// always drew, which in places is Taiwan's (the library's vehicles and the sandbox's paint are Taiwanese).
export const NONE = {
  ...OTHER, code: null, name: "沒有地點", note: null,
  signal: { pedestrian: FIGURES },
  lines: "TW", yellowLines: true, wallRegion: null, litLanes: true, motoBays: true,
};

const DATA = { TW, GB, US, JP, other: OTHER };
// The data of a code whichCountry gave; any other code (null, or a code with no file) has none.
export const countryData = code => DATA[code] ?? NONE;
// Drawing only: a country whose driving rules are not filled in (side: null) still has the side its outline says.
export const keepsLeft = code => (countryData(code).side ?? countryData(code).outline?.whole.side) === "left";
export const codesWith = key => COUNTRIES.filter(c => c[key]).map(c => c.code);

export function inPolygon(lat, lon, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [lat1, lon1] = ring[index], [lat2, lon2] = ring[previous];
    if ((lat1 > lat) !== (lat2 > lat) && lon < (lon2 - lon1) * (lat - lat1) / (lat2 - lat1) + lon1) inside = !inside;
  }
  return inside;
}

const inBox = ([south, west, north, east], lat, lon, open) => open ? lat > south && lat < north && lon > west && lon < east
  : lat >= south && lat <= north && lon >= west && lon <= east;
const within = (shape, lat, lon) => Boolean(shape) && (shape.boxes?.some(box => inBox(box, lat, lon, shape.open)) ||
  shape.rings?.some(ring => inPolygon(lat, lon, ring)) || false);

// where: a map (coordinate_frame), or { lat, lon, driving_side }.
// -> code   "TW" | "GB" | "US" | "other" | null (no origin): the whole country, for looks and paint.
//    inside the code only well inside its border (else null): junction rules of the importer, demand, clock, figures that are national.
//    law    inside, or an outlying part: signal timing and what goes with it.
//    paint  the rule set of the road lines ("other" may borrow a neighbour's layout; drawn in white).
// The three differ near borders and on islands (as they did before this file): see countries.test.mjs.
export function whichCountry(where) {
  const frame = where?.coordinate_frame ?? {}, origin = frame.origin ?? frame.origin_wgs84 ?? {};
  const lat = where?.lat ?? frame.origin_lat ?? origin.lat ?? frame.latitude, lon = where?.lon ?? frame.origin_lon ?? origin.lon ?? frame.longitude;
  const side = where?.import_metadata ? where.import_metadata.driving_side : where?.driving_side;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { code: null, inside: null, law: null, paint: NONE.lines };
  const whole = COUNTRIES.find(c => (!c.outline.whole.side || c.outline.whole.side === side) && within(c.outline.whole, lat, lon));
  const inside = COUNTRIES.find(c => within(c.outline.inside, lat, lon))?.code ?? null;
  const law = inside ?? COUNTRIES.find(c => c.outline.outlying.some(box => inBox(box, lat, lon)))?.code ?? null;
  const borrow = whole ?? COUNTRIES.find(({ paintBorrow: p }) => p && (!p.side || p.side === side) && inBox(p.box, lat, lon, true));
  return { code: whole?.code ?? "other", inside, law, paint: borrow?.lines ?? "TW" };
}
