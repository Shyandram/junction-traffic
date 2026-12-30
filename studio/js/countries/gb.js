// Great Britain (and Northern Ireland for looks). Every question of index.js QUESTIONS; a value with no source is assumed.
// Signals: Traffic Signs Manual ch. 6 (2019) §3.1.1 two heads per approach; §3.1.2 primary 1.5 m, better 2.5 m, past the stop line on
// the near (left) side; §3.1.3-3.1.6 the second head far side or a duplicate primary on the off side; §3.2.4-3.2.5 black backing
// board, white border; §3.3.3 450 mm clear of the kerb; figure 3-5 (TSRGD 2016 S14-2-1): 200 mm aspects 305-360 mm apart, lower
// edge 2.1 m up, amber at most 4 m; §6.1 red with amber, amber; table 11-1 pedestrians: red man, green man, blackout.
import { UK_IRELAND } from "../render/land-borders.js";
import { BLACK, BLUE, GREEN, GREY, RED, SILVER, WHITE, WRECK_FMCSA, lampOf, vertical } from "./shared.js";

export default {
  code: "GB", name: "英國", note: null,
  outline: {
    // The Traffic Signs Manual applies to the United Kingdom (ch. 6, 1.1.3), so Northern Ireland is in. The sea points that close
    // each ring are drawn by hand. Needs a left driving side, which tells it from its neighbours.
    whole: { rings: [[[49.8, -6.5], [50, -2], [50.7, 0.3], [50.9, 1.45], [51.2, 1.65], [53, 2], [56, -1.5], [57.6, -1.2], [59.4, -1.2], [60.9, -0.4], [61, -1.6], [59.5, -3.6], [59, -5.2], [57.8, -8.8], [56.5, -7.9], [55.6, -6.7], [54.8, -5.2], [53.5, -5], [52, -5.6], [51.4, -5.7]],
  [...UK_IRELAND, [54, -5.9], [54.3, -5.3], [54.9, -5.6], [55.3, -6], [55.3, -6.9]]], side: "left" },
    // England, Wales and southern Scotland, kept east of Ireland and below the Scottish west coast; Northern Ireland, the Scottish
    // islands and the Channel Islands are unknown here. [assumption]
    inside: { boxes: [[50.0, -5.7, 52.0, 1.8], [52.0, -4.9, 55.0, 1.8], [55.0, -4.5, 58.6, -1.7]] },
    outlying: [],
  },

  side: "left",
  units: { speed: ["mph", 1.609344], distance: ["碼", 0.9144], inches: false },
  zone: () => "Europe/London",

  signal: {
    housing: "#151718", post: "#1e2122",                  // black head, black post (8 of 9 photographs of London and Oxford; shades assumed)
    kerbClear: 0.75,                                      // §3.3.3: 450 mm from the kerb to the nearest part, plus half the board
    face: { depth: 0.21, radius: 0.1, lamps: vertical(3.33, 0.33, 0.1), case: [0.3, 0.3, 1.04], hood: [0.125, 0.17] },  // case and hood sizes assumed
    board: { width: 0.56, height: 1.3, border: 0.045 },   // size assumed, within figure 3-5's 350-450 mm head plus board
    pedestrian: { symbol: "man", colors: { red: "#ff4b3a", green: "#46e07a" }, clearance: "blackout", faces: 1 },
  },
  // EN 12368: levels of at least 100, 200 and 400 cd on the lens's axis, the same for the three colours (Alferdinck, TNO 2009). The highest assumed.
  lampIntensity_cd: { red: 400, yellow: 400, green: 400 },
  mastArms: false,
  // Amber 3 s and red with amber 2 s, fixed (6.1.2); minimum intergreen 5 s, which those two fill (6.5.2); traffic to a crossing
  // also at least 5 s (6.6.7, table 6-1 at x <= 9 m; longer crossing paths are not computed [assumed]), so red follows the amber
  // before the green man (table 11-1 period 3); after the black-out 1-3 s all-red (period 6, 1 s used) before red with amber.
  timing: { yellow_s: () => 3, red_yellow_s: 2, all_red_s: 0, walk_intergreen_s: 5, after_walk_s: 1 },
  walk: { turnsGiveWay: false, clearance_mps: 1.2 }, // ch. 6, 11.7.1
  signalPlan: { vehicle_m: 6, intergreenByDistance: true, maxAllRed_s: null, leftWait: false, uTurnAcross: true }, // ch. 6 table 6-1

  // No priority law at unmarked junctions (Highway Code r.146); side roads give way (r.170-172).
  priority: { law: null, byClass: "give_way_by_class" },
  // Signals: ch.6 11.4.1 recommends 3 m from the stop line to the studs; 18.1.5 (diagram 1001.3) 1.7 m minimum. Stop and give-way
  // lines stay at the mouth of the major road (ch.3 2.3.1, 3.2.2).
  crossing: { half_m: 1.4, stopGap_m: [1.7, 3], stopAtGiveWay: false },
  laneDropTurns: true,
  basis: {
    shortLink: "cited: Highway Code rule 176, for signalled junctions; extended to the others",
    insideFirst: "our reading of Highway Code rule 185 (priority to the right, where the inside lane lies)",
  },

  lines: "GB",
  drawnLines: null, // as lines
  zebraBar: null, // the §185 bars of road-markings.js
  paintBorrow: { box: [49.8, -8.7, 60.9, 1.8], side: "left" }, // Dublin takes British paint, in white
  yellowLines: true,
  stopLine_m: 0.2, // ch.6 4.2.1: 200 mm in towns
  paintAsMapped: true,
  crossingTags: "gb",
  crossingsAsMapped: true, // stripes mean a zebra; studs at signals
  gbMarks: true, // give-way lines, advanced stop lines, zigzags and beacons
  cycleCrossing: { asWalk: "signalled-shared", onlySignalled: true, rule: "GB" },
  cycleLane: { advisoryBroken: true, symbol: "cycle", sharedByPictogramOnly: false, sharedSymbol: true },
  busLanes: false, // painted by the "GB" rule set itself
  // Two rows of 0.4 m squares, 1.5 to 5 m over all (TSM ch.6 12.7, diagram 1055.3).
  cycleMarks: { line: 0.4, apart: 0.7, dash: 0.4, step: 0.8, symbols: false, overAll: true },
  arrowSetback_m: 15,
  railGauge_m: 1.435,
  road: { laneWidth_m: 3, widths: {}, footwayLimit_m: {} },
  footwayToKerb: false, // verges

  signs: {
    plates: { stop: ["uk_stop", 0.75], give_way: ["uk_give_way", 0.68], no_entry: ["uk_no_entry", 0.6], oneway: ["uk_oneway", 0.4], no_left: ["uk_no_left", 0.6],
      no_right: ["uk_no_right", 0.6], ahead_only: ["uk_ahead_from_left", 0.6], mini_roundabout: ["uk_mini_roundabout", 0.6],
      no_cycling: ["uk_no_cycling", 0.6], gb_625_1: ["uk_625_1", 0.6], speed: ["uk_speed_ring", 0.6] },
    kerbClear_m: 0.45, // TSM ch.1
    speedFaces: { 20: "uk_speed_20", 30: "uk_speed_30" }, speedBothSides: true, allWayPlate: false, exceptCyclesPlate: true, timePlate: false,
    miniRoundabout: true, osmCodes: { "GB:616": "no_entry", "GB:951": "no_cycling", "GB:625.1": "gb_625_1" }, aheadOnly: true, noUTurn: false,
    motorcycleBan: false, onewayAtStart: true, onewayFacesCross: false, crossingSigns: false, streetNames: "wall",
  },

  // Britain's mostly hatchbacks are too short for the car class and are not drawn; the CVT meshes are Taiwan's.
  bodies: { car: [["car.sedan", 1], ["car.suv", 1]], motorcycle: [["motorcycle.underbone", 1]] },
  paint: [[GREY, 26], [WHITE, 25], [BLACK, 22], [BLUE, 13], [SILVER, 8], [RED, 5], [GREEN, 1]],
  fleet: { plate: [0.520, 0.111, "yellow"], police: { body: "crossover", scheme: "battenburg", paint: "#f6f7ed" },
    rescue: "highRoof", fire: "pump", taxi: null },
  beacon: { any: "blue", police: null }, // blue is kept for emergency vehicles (SI 1989/1796, reg. 16)
  signalsOnApproach: true, // Highway Code 186

  // The cypress drawn is Leyland's (London's survey says only "cypress species"; i-Tree Eco 2014, 3.6 % of all trees).
  trees: { needle: "tree_cypress", usual: [["tree_plane", 0.65], ["tree", 1]] },
  vending: false, tactile: false, warnDiamonds: false, // mapped drink machines, raised yellow paving, 210 diamonds
  postBox: "pillar",
  busStop: "flag-pole",
  // Lincolnshire Street Lighting Design Guide v6.0 (2022), after BS 5489-1:2020; heights within its ranges, spacing assumed.
  lamps: { setback_m: 0.8, kelvin: 3000, major: lampOf(8, 32), minor: lampOf(6, 30), narrow: lampOf(5, 25) },
  litLanes: false,
  motoBays: false,
  hoarding: { panel: "#2d4763", post: "#22364c", material: "concrete" }, // painted plywood
  shopSigns: "fascia",

  houseTypes: true,
  inferredDetails: false,
  usualHeight_m: { house: 7, detached: 7, semidetached_house: 7, terrace: 9, other: 10 },
  grassShare: 0.65, grassBesideStreet: false,
  surfaceRegion: 1, wallRegion: null,
  abroad: {
    bricks: { brick: [["#997562", 0.35], ["#a46c5c", 0.2], ["#8a7362", 0.2], ["#c19b78", 0.25]], brick_dark: [["#7a5a4e", 0.5], ["#7c695a", 0.5]] },
    walls: [["brick", 0.5], ["brick_dark", 0.25], ["plaster", 0.15], ["stone", 0.1]],
    house_m: 5.5, unit_m: 6, steps: { rise: 0.17, count: 1 }, // frontage of one house, of one unit; up to the front door
    // How a large wall is composed (render/wall-scheme.js).
    facades: { rhythm: [0.35, 0.15, 0.3, 0.2], pilasters: 0.4, courses: 0.65, attic: 0.35, base: 0.45 },
    pitchedRoofs: true, chimneys: true, cornice: false, stucco: true,
    bayFullHeight: false, tallTypeBays: true, bayShare: 0.5,
    shingles: false, trim: null, porchFront: false,
  },

  wreck: WRECK_FMCSA,

  demand: { source: "dft-tra0301", volumes: { motorway: 85000, trunk: 18000, primary: 18000, secondary: 2000, tertiary: 2000,
    unclassified: 2000, residential: 2000, living_street: 2000, service: 100, road: 2000, busway: 0 } },
  mix: {
    name: "英國", status: "cited", percent: 1, measured_percent: 0.88, year: 2023,
    label: "英國道路交通統計 2023",
    measure: "全英國（Great Britain）所有道路的機動車行駛里程中，機車所占比例（2.9 十億車英里，全部 330.8 十億車英里）",
    source: {
      title: "Road traffic estimates in Great Britain: 2023, Headline figures（Table 1）與 Traffic in Great Britain by vehicle type",
      publisher: "UK Department for Transport", series: "Road traffic statistics（TRA01 系列；本項數字取自上述頁面的 Table 1 與正文）",
      urls: ["https://www.gov.uk/government/statistics/road-traffic-estimates-in-great-britain-2023/road-traffic-estimates-in-great-britain-2023-headline-figures",
        "https://www.gov.uk/government/statistics/road-traffic-estimates-in-great-britain-2023/road-traffic-estimates-in-great-britain-2023-traffic-in-great-britain-by-vehicle-type"],
      note: "DfT 正文寫「機車占交通量 1%」；0.88% 是 2.9 ÷ 330.8 的除法，不是 DfT 發布的數字。",
    },
  },
  guide: { lane_width_m: 3.0, width_cite: "DMRB CD 123 (Rev 0, 2019) 7.6：新路口直行車道至少 3.0 m（既有路口可 2.25 至 2.5 m）", service_width_m: 2.25,
    angle_deg: 70, angle_cite: "DMRB CD 123 5.4：新設優先路口的支路進入角度應為 70 度以上" },
};
