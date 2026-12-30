// Motorcycle share defaults by jurisdiction, with their sources. Only free, public national statistics are used. A "share" here
// is the share of generated trips that are motorcycles (the scene generator draws each trip's vehicle type from it), while the
// statistics measure the share of vehicle-miles driven on the whole national road network. The two agree only if trips are
// about equally long, and a national figure does not describe one junction; the Studio says so wherever it shows the number.
// The scene generator takes whole percentages (SITE_TRAFFIC_LIMITS), so `percent` is the measured share rounded to an integer.
//
// status "cited": percent comes from the source below. status "none": no usable traffic-share source was found (the reviewed
// sources are listed with why they do not measure it), so the country uses the global fallback.
// Retrieved 2026-12-09 (the free pages and the PDF named in `url`).

import { COUNTRIES } from "./countries/index.js";

export const GLOBAL_MIX = Object.freeze({
  // Existing behaviour of research/site-scenario.mjs when no share is set: every third trip is a motorcycle (single-route
  // profile) or one in three by the demand generator's random draw (multi-route profiles).
  percent: 33,
  status: "assumption",
  text: "預設假設：每三輛有一輛機車",
});

// Each country's row is in its file (countries/, `mix`).
export const JURISDICTION_MIX = Object.freeze(Object.fromEntries(COUNTRIES.filter(c => c.mix).map(c => [c.code, Object.freeze(c.mix)])));
