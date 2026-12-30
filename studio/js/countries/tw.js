// Taiwan. Every question of index.js QUESTIONS; a value with no source is assumed.
// Signals: 道路交通標誌標線號誌設置規則 (K0040014) §199 dark green, §203 faces and order, §221 places (tw-signals.js), §231 flashing green man.
import { BLACK, BLUE, BROWN, FIGURES, GREY, RED, SILVER, WHITE, lampOf, time } from "./shared.js";

export default {
  code: "TW", name: "台灣", note: null,
  outline: {
    // [south, west, north, east]. whole: with the outlying islands, for looks and paint.
    whole: { boxes: [[21.8, 119.2, 25.4, 122.2], [24.3, 118.1, 24.6, 118.6], [25.9, 119.8, 26.4, 120.6]], open: true },
    // Taiwan island only (no Penghu, Kinmen or Matsu). The Fujian coast is more than 100 km west of 120.0 E.
    inside: { boxes: [[21.85, 120.0, 25.2, 122.0]] },
    // Signal rules are law, so outlying parts follow them too: Penghu, Kinmen, Matsu (Nangan and Beigan, Dongyin). [assumption]
    outlying: [[23.15, 119.3, 23.8, 119.75], [24.38, 118.22, 24.53, 118.5], [26.13, 119.9, 26.3, 120.1], [26.33, 120.44, 26.4, 120.52]],
  },

  // Driving and units.
  side: "right",
  units: null, // metric
  zone: () => "Asia/Taipei",

  // Signals.
  // Square LED faces (4 of 4 photographs) under a square hood that slopes back below (2 of 4 seen from the side); its length assumed.
  signal: { pedestrian: { ...FIGURES, square: true, hood_m: 0.18 } },
  lampIntensity_cd: { red: 400, yellow: 400, green: 400 }, // assumed as in Europe (gb.js): CNS 14546 could not be read
  mastArms: true, // Taiwan's mast arms and faces are planned by render/tw-signals.js
  // §231: ¶1 amber by speed limit (table in the official attachment: 50 and under 3 s, 51-60 4 s, 61 and over 5 s); ¶2 at least
  // 1 s all-red. ¶2 also gives a junction-width formula for through traffic (宜; with "not less than (W+L)/2V"), longer than 1 s
  // at wide junctions: not applied, open; ¶5 flashing green for the whole walk clearance.
  timing: { yellow_s: mps => { const kmh = Math.round(mps * 3.6); return kmh > 60 ? 5 : kmh > 50 ? 4 : 3; }, red_yellow_s: 0, all_red_s: 1 },
  walk: { turnsGiveWay: true, clearance_mps: 1 }, // art. 231 item 5
  signalPlan: { vehicle_m: 6, intergreenByDistance: false, maxAllRed_s: null, leftWait: true, uTurnAcross: false }, // leftWait: 待轉區; uTurnAcross: see site-signal-timing.mjs

  // Junctions with nothing mapped (research/site-priority-controls.mjs), and stop lines before crossings.
  priority: { law: "tw_article_102", byClass: "stop_by_class" },
  crossing: { half_m: 2, stopGap_m: [1, 2], stopAtGiveWay: true }, // §170: 2 to 3 m, not less than 1 m where the site requires it
  laneDropTurns: true,
  basis: {
    shortLink: "cited: 道路交通安全規則 art. 102 para. 1 item 13, for signalled junctions; extended to the others",
    insideFirst: "our reading of 道路交通安全規則 art. 102 para. 1 item 10 (multi-lane roundabouts), applied to the entry lanes",
  },

  // Markings.
  lines: "TW", // the rule set render/imported-lines.js paints
  drawnLines: null, // as lines
  zebraBar: null, // the §185 bars of road-markings.js
  paintBorrow: null,
  yellowLines: true,
  stopLine_m: null, // the §170 width of road-markings.js
  paintAsMapped: false,
  crossingTags: null, // which tags a crossing's paint is read from (scenery/road-marks.js)
  crossingsAsMapped: false,
  gbMarks: false,
  cycleCrossing: { asWalk: null, onlySignalled: false, rule: "TW" },
  cycleLane: { advisoryBroken: false, symbol: "cycle", sharedByPictogramOnly: true, sharedSymbol: false },
  busLanes: true,
  // Cycle crossing paint (render/street-markings.js): 0.1 m dashes, 1.2 m apart between the lines, with symbols.
  cycleMarks: { line: 0.1, apart: 1.2, dash: 0.25, step: 0.25, symbols: true, overAll: false },
  arrowSetback_m: undefined,
  railGauge_m: null,
  road: { laneWidth_m: 3.25, widths: {}, footwayLimit_m: {} },
  footwayToKerb: false, // whether a pavement's width is read from its crossings' kerb nodes (scenery/footway-widths.js): a strip may lie between

  // Signs: face and width in metres per sign code (scenery/street-signs.js, render/sign-places.js).
  signs: {
    plates: { stop: ["tw_stop", 0.66], give_way: ["tw_give_way", 0.9], no_entry: ["tw_no_entry", 0.65], oneway: ["tw_oneway", 0.5],
      oneway_left: ["tw_oneway_side", 0.7], oneway_right: ["tw_oneway_side", 0.7], no_left: ["tw_no_left", 0.65], no_right: ["tw_no_right", 0.65],
      no_u_turn: ["tw_no_u_turn", 0.65],
      no_motorcycle: ["tw_no_moto", 0.65], speed: ["tw_speed", 0.65] },
    kerbClear_m: 0.5, // art. 18 (50 cm to 2 m)
    speedFaces: {}, speedBothSides: false, allWayPlate: false, exceptCyclesPlate: false, timePlate: true,
    miniRoundabout: false, osmCodes: {}, aheadOnly: false, noUTurn: true, motorcycleBan: true,
    onewayAtStart: true, onewayFacesCross: false, crossingSigns: false, streetNames: "plate",
  },

  // Vehicles. Shares are assumed: yellow taxis; 4 CVT scooters to 0.5 naked 125.
  bodies: { car: [["car.sedan", 45], ["car.suv", 49], ["car.taxi", 6]], motorcycle: [["motorcycle.scooter", 4], ["motorcycle.underbone", 0.5]] },
  paint: [[WHITE, 35], [BLACK, 20], [GREY, 18], [SILVER, 14], [BLUE, 6], [RED, 5], [BROWN, 2]],
  fleet: { plate: [0.380, 0.160, "white"], police: { body: "fastback", scheme: "whiteDoors", paint: "#11203f" },
    rescue: "panel", fire: "tanker", taxi: "estate" },
  beacon: { any: null, police: null }, // null: the service's own (police or red)
  signalsOnApproach: false,

  // Street things.
  trees: { needle: "tree_kaizuka", // 龍柏, 1,220 of the street and park trees in Taipei's inventory
    // Shares of Taipei's 87,014 inventoried street trees, 2015-2017 (Wei & Cheng 2022, doi:10.3389/fenvs.2022.994389); every
    // species without a model here is the generic broadleaf. Using Taipei's list for all of Taiwan is assumed.
    usual: [["tree_banyan", 0.149], ["tree_camphor", 0.248], ["tree_mantaly", 0.277], ["tree", 1]] },
  vending: false, tactile: false, warnDiamonds: false, // mapped drink machines, raised yellow paving, 210 diamonds
  postBox: null,
  busStop: null,
  // Heights, setback and 4000 K assumed; spacing 3.5 times the height (Taipei's 3 to 4.5). lane: see scenery/assumed-lamps.js.
  lamps: { setback_m: 0.5, kelvin: 4000, major: lampOf(10, 35), minor: lampOf(8, 28), narrow: lampOf(6, 21), lane: lampOf(7, 35) },
  litLanes: true,
  motoBays: true,
  hoarding: { panel: "#c3c6c2", post: "#7c8285", material: "metal" }, // plain steel panels
  shopSigns: "stacked", // vertical boards and blades over shop fronts (scenery/shop-signs.js)

  // Houses (types and towns: scenery/house-types.js).
  houseTypes: true,
  inferredDetails: true, // arcades, window cages, tanks: scenery/building-front.js
  usualHeight_m: {},
  grassShare: 0, grassBesideStreet: true, // town houses do not stand on lawns
  surfaceRegion: 0, wallRegion: null, // wall-looks.js regions
  abroad: null, // street fronts, roofs and walls of render/building-abroad.js

  // Aftermath. ASSUMED from the abstract: freeway figures hold on city streets; "mostly within 15" is a median of 10 min.
  // 卓明君、賈毓虎、徐福聲、傅強, 運輸學刊 35(1), 2023, pp. 1-27.
  wreck: { heavy_add_s: 1200, by_class: { no_injury: time(600, 0.6), injury: time(1800, 0.6), person_down: time(1800, 0.6) },
    provenance: "Cho et al. 2023, J. Chin. Inst. Transp. 35(1): freeway A2/A3 and large vehicle; medians and sigma assumed from it" },

  // Demand and figures.
  demand: null, // the fallback of research/site-demand-data.mjs
  mix: {
    name: "台灣", status: "none", percent: null, year: null,
    label: null,
    measure: null,
    source: null,
    reviewed: Object.freeze([
      "交通部統計處「民眾日常使用運具狀況調查」（111 年）：機車占外出旅次的 45.8%、自用小客車 25.0%。這是人的旅次運具占比，不是路上車輛的比例。",
      "交通部公路局機動車輛登記數（機車約 1,468 萬輛、自用小客車約 717 萬輛）：這是登記數，不是路上車流。",
    ]),
    note: "找不到可引用的全國車流（車輛數或車公里）機車比例，所以台灣沿用全球假設。若要精確，請在地點或本次執行直接設定。",
  },
  guide: { lane_width_m: 3.0, width_cite: "市區道路及附屬工程設計規範（內政部，115-04-23 修正）2.2.1：主要及次要道路每車道不得小於 3.0 公尺（服務道路 2.8 公尺）",
    service_width_m: 2.8, angle_deg: 60, angle_cite: "同規範 4.2.2：平面交叉斜交時相交銳角宜大於 60 度" },
};
