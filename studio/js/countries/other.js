// A country with no file of its own. The look is neutral; the page says so. Behaviour at junctions, road widths and anything else
// that reaches a package is what these places had before the country files, much of it Taiwan's: ASSUMED, open to the user.
// Every question of index.js QUESTIONS.
import TW from "./tw.js";
import { BLACK, BLUE, BROWN, FIGURES, GREEN, GREY, RED, SILVER, WHITE, WRECK_FMCSA, US_VOLUMES, vertical } from "./shared.js";

export default {
  code: "other", name: "其他", note: "這個國家沒有專屬資料，外觀是中性的，不是當地的樣子。",
  outline: null,

  side: null, // the map says which
  units: null,
  zone: () => null, // the longitude's whole hour (research/site-turn-calendar.mjs)

  // A plain black vertical head on the kerb of the side traffic drives on. A generic stand-in.
  signal: {
    housing: "#222527", post: "#858d89", kerbClear: 0.6,
    face: { depth: 0.272, radius: 0.139, lamps: vertical(5.35, 0.4), case: [0.42, 0.42, 1.3], hood: [0.156, 0.18] },
    pedestrian: FIGURES,
  },
  lampIntensity_cd: { red: 400, yellow: 400, green: 400 }, // as in Europe (gb.js), assumed; Japan's 警交仕規第1014号 could not be read
  mastArms: false,
  timing: { yellow_s: () => 3, red_yellow_s: 0, all_red_s: 1 }, // amber 3 s and all-red 1 s
  walk: null, // no walk beside the green
  signalPlan: { vehicle_m: 6, intergreenByDistance: false, maxAllRed_s: null, leftWait: false, uTurnAcross: true },

  priority: { law: null, byClass: "stop_by_class" },
  crossing: TW.crossing,
  laneDropTurns: false,
  basis: { shortLink: null, insideFirst: null },

  lines: null, // the box of a neighbour's paintBorrow, else Taiwan's layout
  drawnLines: null, // as lines
  zebraBar: null, // the §185 bars of road-markings.js
  paintBorrow: null,
  yellowLines: false, // every line white
  stopLine_m: null,
  paintAsMapped: false,
  crossingTags: null,
  crossingsAsMapped: false,
  gbMarks: false,
  cycleCrossing: { asWalk: null, onlySignalled: false, rule: "TW" },
  cycleLane: { advisoryBroken: false, symbol: "cycle", sharedByPictogramOnly: false, sharedSymbol: false },
  busLanes: false,
  cycleMarks: { line: 0.1, apart: 1.2, dash: 0.25, step: 0.25, symbols: true, overAll: false }, // as Taiwan [assumed]
  arrowSetback_m: undefined,
  railGauge_m: null,
  road: TW.road,
  footwayToKerb: false,

  signs: null, // no faces: the map's signs are not drawn

  bodies: { car: [["car.sedan", 1], ["car.suv", 1]], motorcycle: [["motorcycle.underbone", 1]] },
  paint: [[WHITE, 29], [BLACK, 23], [GREY, 22], [SILVER, 7], [BLUE, 6], [RED, 6], [BROWN, 4], [GREEN, 3]],
  fleet: null,
  beacon: { any: null, police: null },
  signalsOnApproach: false,

  trees: { needle: null, usual: null }, // the plain broadleaf
  vending: false, tactile: false, warnDiamonds: false, // mapped drink machines, raised yellow paving, 210 diamonds
  postBox: null,
  busStop: null,
  lamps: TW.lamps,
  litLanes: false,
  motoBays: false,
  hoarding: TW.hoarding, // grey steel panels
  shopSigns: null,

  houseTypes: false,
  inferredDetails: false,
  usualHeight_m: {},
  grassShare: 0, grassBesideStreet: false,
  surfaceRegion: 0, wallRegion: 3, // walls, windows and roofs that are no country's
  abroad: null,

  wreck: WRECK_FMCSA,

  demand: { source: "fhwa-fc2023", volumes: US_VOLUMES, assumedHere: true },
  mix: null,
  guide: { lane_width_m: 3.0, width_cite: "車道寬 3.0 m（假設：未取得該國規範原文）", service_width_m: 2.8, angle_deg: 60, angle_cite: "交角 60 度（假設）" },
};
