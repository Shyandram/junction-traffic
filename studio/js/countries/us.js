// The United States. Every question of index.js QUESTIONS; a value with no source is assumed.
// Signals: MUTCD 11th edition (Texas MUTCD 2025 part 4 follows it): §4D.05 two or more primary faces; §4D.07 8 ft apart, within 20
// degrees; §4D.08 40-180 ft past the stop line; §4D.09 overhead bottom at least 15 ft, top at most 25.6 ft; §4D.06 ¶20 dull black
// backplates; §4E.02 12 inch lenses; §4E.04 vertical red-yellow-green; §4I.02 orange hand above white walking person, flashing
// 50-60 a minute in the change interval; §4I.03 head bottom 7-10 ft.
import { US_CANADA, US_MEXICO } from "../render/land-borders.js";
import { BLACK, BLUE, BROWN, FOOT, GREY, RED, SILVER, US_VOLUMES, WHITE, WRECK_FMCSA, lampOf, vertical } from "./shared.js";

// The 48 contiguous states. Land borders from data (land-borders.js); the points at sea are drawn by hand. Alaska and Hawaii are not in.
const WHOLE = [...US_CANADA, [44.7, -66.9], [43, -68], [40, -69], [35, -74], [31, -79], [25.8, -79.7], [24.7, -80], [24, -81], [24, -82.5], [24.8, -83.5], [25.5, -90],
  ...US_MEXICO.toReversed(), [32.5, -117.3], [33.5, -118.6], [34.5, -120.7], [36.5, -122.2], [38.5, -123.9], [40.5, -124.7], [43, -124.7], [46, -124.2], [48.5, -124.8], [48.3, -124], [48.22, -123.6], [48.45, -123.15], [48.8, -123.1]];
// The same, kept a little inside the border (Detroit, Niagara and the Rio Grande follow Natural Earth 1:10m, public domain).
const INSIDE = [[48.2, -124.8], [48.5, -122.5], [48.8, -120.0], [48.9, -117.5], [48.9, -95.5], [48.4, -93.5], [48.0, -91.0], [47.5, -89.7],
    [47.5, -87.5], [46.8, -85.5], [46.2, -84.6], [45.9, -84.0], [44.0, -82.4], [43.05, -82.42], [42.88, -82.472], [42.72, -82.49],
    [42.59, -82.556], [42.556, -82.65], [42.42, -82.805], [42.357, -82.944], [42.3335, -83.04], [42.307, -83.082], [42.273, -83.112],
    [42.24, -83.132], [42.05, -83.162], [41.75, -83.3], [41.7, -83.45], [41.85, -81.0], [42.45, -79.5], [42.84, -78.945], [42.89, -78.905], [42.93, -78.895],
    [42.962, -78.925], [43.0, -79.0], [43.06, -79.018], [43.09, -79.028], [43.1, -79.052], [43.16, -79.04], [43.26, -79.045], [43.3, -77.5], [43.5, -76.3], [44.4, -75.6], [44.9, -74.8], [44.95, -73.4],
    [44.95, -71.5], [45.3, -70.9], [45.7, -70.4], [46.4, -70.0], [47.2, -68.9], [47.3, -68.3], [46.9, -67.8], [45.2, -67.3],
    [44.8, -66.8], [43.0, -68.0], [40.0, -69.0], [35.0, -74.0], [31.0, -79.0], [25.8, -79.7], [24.7, -80.0], [24.0, -81.0],
    [24.0, -82.5], [24.8, -83.5], [25.5, -90.0], [25.963, -97.12], [25.966, -97.25], [25.932, -97.31], [25.915, -97.355],
    [25.874, -97.37], [25.889, -97.442], [25.897, -97.486], [25.901, -97.502], [25.915, -97.52], [25.957, -97.564], [25.999, -97.612],
    [26.035, -97.66], [26.046, -97.776], [26.066, -97.802], [26.066, -97.94], [26.045, -98.06], [26.077, -98.1], [26.068, -98.18],
    [26.09, -98.232], [26.115, -98.3], [26.163, -98.34], [26.19, -98.372], [26.25, -98.55], [26.272, -98.63], [26.31, -98.72],
    [26.38, -98.82], [26.404, -99.0], [26.45, -99.09], [26.58, -99.165], [26.85, -99.24], [26.96, -99.37], [27.2, -99.43],
    [27.28, -99.458], [27.37, -99.48], [27.46, -99.466], [27.5, -99.48], [27.54, -99.499], [27.62, -99.546], [27.653, -99.641],
    [27.743, -99.756], [27.843, -99.854], [27.963, -99.931], [28.073, -100.009], [28.203, -100.181], [28.363, -100.286],
    [28.503, -100.344], [28.613, -100.401], [28.703, -100.474], [28.843, -100.551], [28.943, -100.616], [29.123, -100.661],
    [29.213, -100.753], [29.373, -100.978], [29.473, -101.059], [29.563, -101.216], [29.633, -101.25], [29.713, -101.368],
    [29.778, -101.43], [29.805, -101.54], [29.805, -101.8], [29.815, -102.0], [29.835, -102.155], [29.905, -102.32],
    [29.795, -102.52], [29.755, -102.675], [29.605, -102.761], [29.435, -102.831], [29.355, -102.846], [29.235, -102.866],
    [29.065, -103.086], [29.008, -103.12], [29.065, -103.416], [29.165, -103.55], [29.295, -103.856], [29.395, -104.096],
    [29.545, -104.34], [29.665, -104.51], [29.815, -104.575], [29.985, -104.67], [30.215, -104.685], [30.313, -104.768],
    [30.385, -104.81], [30.465, -104.856], [30.555, -104.879], [30.625, -104.975], [30.695, -105.02], [30.768, -105.145],
    [30.815, -105.205], [30.855, -105.356], [30.962, -105.489], [31.087, -105.598], [31.185, -105.76], [31.22, -105.783], [31.32, -105.908], [31.41, -106.02], [31.488, -106.208],
    [31.582, -106.283], [31.65, -106.309], [31.72, -106.357], [31.748, -106.39], [31.7589, -106.429], [31.7559, -106.473],
    [31.7593, -106.492], [31.775, -106.518], [31.779, -108.2], [31.9, -108.2], [31.95, -111.0], [32.75, -114.8], [32.75, -116.95], [32.58, -117.3],
    [33.5, -118.6], [34.5, -120.7], [36.5, -122.2], [38.5, -123.9], [40.5, -124.7], [43.0, -124.7], [46.0, -124.2], [48.0, -124.8]];

export default {
  code: "US", name: "美國", note: null,
  outline: {
    whole: { rings: [WHOLE] },
    inside: { rings: [INSIDE] },
    // Signal rules are law: Hawaii, and mainland Alaska west of the Canadian border (no panhandle). [assumption]
    outlying: [[18.9, -160.3, 22.3, -154.7], [54.0, -168.0, 71.5, -141.1]],
  },

  side: "right",
  units: { speed: ["mph", 1.609344], distance: ["英尺", 0.3048], inches: true },
  // ASSUMED by longitude.
  zone: lon => lon < -114.5 ? "America/Los_Angeles" : lon < -102 ? "America/Denver" : lon < -86 ? "America/Chicago" : "America/New_York",

  signal: {
    housing: "#1b1c1d", post: "#929996",                  // dull black; galvanised pole (assumed)
    kerbClear: 0.75,                                      // pole offset from the kerb (assumed)
    // Over the road the housing bottom is at 5.2 m: at least 15 ft = 4.57 m, top below 25.6 ft (§4D.09); 17 ft assumed. The low face is the
    // near-side one on a post, bottom at 2.6 m, above 8 ft (§4D.09 ¶2 A). Section size assumed.
    // Tunnel visors 10 in long as in New Jersey's specification EBTS-1, assumed for Illinois; cut back below as photographed.
    face: { depth: 0.23, radius: 6 * 0.0254, lamps: vertical(5.2 + 0.535 + 0.356, 0.356), case: [0.3, 0.37, 1.07], hood: [0.17, 0.254, 0.6] },
    low: { depth: 0.23, radius: 6 * 0.0254, lamps: vertical(2.6 + 0.535 + 0.356, 0.356), case: [0.3, 0.37, 1.07], hood: [0.17, 0.254, 0.6] },
    board: { width: 0.63, height: 1.33, border: 0 },      // backplate 5 inches round the head (assumed)
    faceSpacing: 8 * FOOT, farMin: 40 * FOOT, farMax: 180 * FOOT,
    pedestrian: { symbol: "hand", colors: { red: "#ff5200", green: "#f1f4ff" }, clearance: "flash-red", faces: 1, square: true,   // Portland orange hex assumed
      // Least maintained luminance by day in ITE's 2003 draft and California's rule (TTI 0-4447-1, table 4); later modules may have 1400 and 2200.
      luminance_cd_m2: { red: 3750, green: 5300 } },
  },
  // ITE LED Circular Signal Supplement (2005), 12 in: least maintained intensity, as the makers' sheets give it (render/lamp-light.js).
  lampIntensity_cd: { red: 365, yellow: 910, green: 475 },
  mastArms: false,
  // 4F.17: amber 3-6 s by engineering practice; the practice used is Colorado DOT, Guidelines for Traffic Signal Vehicle Change and
  // Clearance Intervals (2024) eq. 1 and table 5: 1 s + v / (2 x 10 ft/s2), v = posted speed + 7 mph, level grade [assumed]. Red
  // clearance 1 s, that guide's floor; its width formula is not applied [assumed]. 4I.06: at least 2 s of steady upraised hand at
  // the end of the pedestrian clearance.
  timing: { yellow_s: mps => Number.isFinite(mps) ? Math.min(6, Math.max(3, Math.ceil(10 * (1 + (mps / 0.3048 + 7 * 5280 / 3600) / 20) - 1e-6) / 10)) : 3,
    red_yellow_s: 0, all_red_s: 1, walk_buffer_s: 2 },
  walk: { turnsGiveWay: true, clearance_mps: 3.5 * 0.3048 }, // MUTCD 4I.06
  signalPlan: { vehicle_m: 6.096, intergreenByDistance: false, maxAllRed_s: 6, leftWait: false, uTurnAcross: true }, // ITE (W+L)/V, L = 20 ft; 4F.17

  // Side road by class gives way (user); equal roads left gives way to right (UVC 11-401) and a left turn to oncoming (UVC 11-402).
  priority: { law: "us_uvc_11_401", byClass: "stop_by_class" },
  crossing: { half_m: 1.5, stopGap_m: [1.22, 1.22], stopAtGiveWay: true }, // MUTCD 3B.19 ¶13: at least 4 ft
  laneDropTurns: false,
  basis: { shortLink: null, insideFirst: null }, // null: "assumed"

  lines: "US",
  drawnLines: null, // as lines
  zebraBar: null, // the §185 bars of road-markings.js
  paintBorrow: { box: [24.5, -125, 49.4, -66.9], side: null }, // Toronto takes American paint, in white
  yellowLines: true,
  stopLine_m: null,
  paintAsMapped: true,
  crossingTags: "us",
  crossingsAsMapped: false,
  gbMarks: false,
  cycleCrossing: { asWalk: "always", onlySignalled: false, rule: "TW" },
  cycleLane: { advisoryBroken: false, symbol: "sharrow", sharedByPictogramOnly: false, sharedSymbol: true },
  busLanes: false,
  cycleMarks: { line: 0.1, apart: 1.2, dash: 0.25, step: 0.25, symbols: true, overAll: false }, // as Taiwan [assumed]
  arrowSetback_m: 5,
  railGauge_m: 1.435,
  // A US residential street is about 30 ft kerb to kerb; its footways stand back behind a strip the map does not record (assumed;
  // half widths, a little over 32 and 46 ft of roadway).
  road: { laneWidth_m: 3.3, widths: { residential: 9, tertiary: 12 }, footwayLimit_m: { residential: 5, unclassified: 5, tertiary: 7, secondary: 7 } },
  footwayToKerb: false, // a planted strip lies between

  signs: {
    plates: { stop: ["us_stop", 0.75], give_way: ["us_yield", 0.9], no_entry: ["us_no_entry", 0.75], oneway_left: ["us_oneway_right", 0.9],
      oneway_right: ["us_oneway_right", 0.9], no_left: ["us_no_left", 0.6], no_right: ["us_no_right", 0.6], speed: ["us_speed", 0.6] },
    kerbClear_m: 0.6, // MUTCD 2A (2 ft)
    speedFaces: {}, speedBothSides: false, allWayPlate: true, exceptCyclesPlate: false, timePlate: false,
    miniRoundabout: false, osmCodes: {}, aheadOnly: false, noUTurn: false, motorcycleBan: false,
    onewayAtStart: false, onewayFacesCross: true, crossingSigns: false, streetNames: "blades", // MUTCD 2B.40: ONE WAY faces every approach
  },

  // Leaning to SUVs (EPA Automotive Trends: truck SUVs half of model year 2024 production).
  bodies: { car: [["car.sedan", 30], ["car.suv", 70]], motorcycle: [["motorcycle.underbone", 1]] },
  paint: [[WHITE, 31], [BLACK, 22], [GREY, 21], [BLUE, 10], [SILVER, 7], [RED, 7], [BROWN, 2]],
  fleet: { plate: [0.305, 0.152, "white"], police: { body: "suv", scheme: "checker", paint: "#eeeeee" },
    rescue: "midRoof", fire: "pumper", taxi: null },
  beacon: { any: null, police: "blue" }, // Chicago's police bars are blue
  signalsOnApproach: false,

  trees: { needle: null, usual: [["tree_plane", 0.5], ["tree", 1]] },
  vending: false, tactile: false, warnDiamonds: false, // mapped drink machines, raised yellow paving, 210 diamonds
  postBox: "collection",
  busStop: "plate",
  // IDOT District 1 lighting guidelines (2025); heights and spacing assumed, 4000 K within its range.
  lamps: { setback_m: 0.9, kelvin: 4000, major: lampOf(9, 45), minor: lampOf(9, 35), narrow: lampOf(8, 30) },
  litLanes: false,
  motoBays: false,
  hoarding: { panel: "#9c8763", post: "#77654a", material: "concrete" }, // plywood
  shopSigns: "fascia",

  houseTypes: true,
  inferredDetails: false,
  usualHeight_m: { house: 7.5, detached: 7.5, other: 8 }, // Chicago's two- and three-flats
  grassShare: 0.75, grassBesideStreet: true,
  surfaceRegion: 2, wallRegion: null,
  abroad: {
    bricks: { brick: [["#7d554a", 0.25], ["#7e695b", 0.25], ["#a97360", 0.2], ["#89645a", 0.15], ["#a1907c", 0.15]], brick_dark: [["#644c46", 0.5], ["#695a4f", 0.5]] },
    walls: [["brick", 0.75], ["brick_dark", 0.25]],
    house_m: 7.5, unit_m: 7.5, steps: { rise: 0.75, count: 3 },
    facades: { rhythm: [0.3, 0.3, 0.3, 0.1], pilasters: 0.45, courses: 0.55, attic: 0.15, base: 0.35 },
    pitchedRoofs: false, chimneys: false, cornice: true, stucco: false,
    bayFullHeight: true, tallTypeBays: false, bayShare: 0.65,
    shingles: true, trim: [0.78, 0.77, 0.73], porchFront: true,
  },

  wreck: WRECK_FMCSA,

  demand: { source: "fhwa-fc2023", volumes: US_VOLUMES },
  mix: {
    name: "美國", status: "cited", percent: 1, measured_percent: 0.62, year: 2023,
    label: "美國聯邦公路總署統計 2023",
    measure: "全美所有道路的機動車行駛里程中，機車所占比例（20,181 百萬車英里，全部 3,246,817 百萬車英里；僅城市道路為 0.63%）",
    source: {
      title: "Highway Statistics 2023, Table VM-1: Annual Vehicle Distance Traveled in Miles and Related Data, by Highway Category and Vehicle Type",
      publisher: "US Federal Highway Administration", series: "Highway Statistics（2025-03 更新）",
      urls: ["https://www.fhwa.dot.gov/policyinformation/statistics/2023/pdf/vm1.pdf"],
      note: "0.62% 是 20,181 ÷ 3,246,817 的除法，不是 FHWA 發布的數字。",
    },
  },
  guide: null, // no US figures read: index.js gives the general ones
};
