// What more than one country file says the same way. Data only.
export const FOOT = 0.3048;
// The three lamps of a vertical head, top first: [name, sideways, height].
export const vertical = (top, spacing, radius) => [["red", 0, top], ["yellow", 0, top - spacing], ["green", 0, top - 2 * spacing]];
// Pedestrian heads. colors: lit symbols; symbol: shape of the "stop" lamp; clearance: what state "yellow" of a walk group shows;
// faces: 2 = the head faces both ways on its post, 1 = only across the crossing.
export const FIGURES = { symbol: "man", colors: { red: "#ff4b3a", green: "#46e07a" }, clearance: "flash-green", faces: 2 };
export const WHITE = "#e9e6dc", BLACK = "#202427", GREY = "#6f777d", SILVER = "#aeb4b8", BLUE = "#2f4f78", RED = "#a63a32",
  BROWN = "#6b5546", GREEN = "#4f6152";
// A street lamp of the assumed kind (scenery/assumed-lamps.js).
export const lampOf = (height_m, spacing_m) => ({ height_m, spacing_m });
// Vehicles a day by OSM highway class, the FHWA midpoints (research/site-demand-data.mjs).
export const US_VOLUMES = { motorway: 82000, trunk: 34000, primary: 17000, secondary: 8500, tertiary: 3700, unclassified: 3700, residential: 390,
  living_street: 390, service: 100, road: 390, busway: 0 };
// A log-normal wreck clearance time (research/wreck-clearance.mjs).
export const time = (median_s, sigma) => ({ median_s, sigma });
// FMCSA-RRA-13-043 table 29: what is used wherever a country has no figure of its own.
export const WRECK_FMCSA = { heavy_add_s: 0, by_class: { no_injury: time(2820, 0.99), injury: time(3240, 0.97), person_down: time(3240, 0.97) },
  provenance: "FMCSA-RRA-13-043 table 29 (truck and bus crashes, PA 2006-2008), log-normal fit; transfer to cars and Britain assumed" };
