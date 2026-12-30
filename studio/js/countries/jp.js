// Japan. Every question of index.js QUESTIONS; a value with no source is assumed.
// Looks only. Whatever reaches a simulation package is what a country with no file has (other.js): Japan's driving rules are the user's to decide.
// 標識令 = 道路標識、区画線及び道路標示に関する命令 (昭和35年総理府・建設省令第3号), laws.e-gov.go.jp 335M50004002003, read 2026-12-27.
// 施行令 art. 3 (335CO0000000270): a horizontal vehicle signal is red, yellow, blue from the right. 施行規則 別表第一 (335M50000002060):
// an arm-mounted housing is at least 4.5 m up, round lenses 20 to 45 cm.
import OTHER from "./other.js";
import { vertical } from "./shared.js";

export default {
  ...OTHER,
  fleet: { plate: [0.330, 0.165, "white"], police: { body: "saloon", scheme: "blackSkirt", paint: "#f1f2f1" },
    rescue: null, fire: "compact", taxi: "hail" },
  beacon: { any: null, police: "red" }, // Tokyo MPD, 広報けいしちょう 117, patrol cars
  code: "JP", name: "日本", note: null,
  // For looks only: the main islands and Okinawa, told from the neighbours by the left side. inside and law stay null, as before this file.
  outline: {
    whole: { boxes: [[30.9, 129.3, 45.6, 146.0], [24.0, 122.9, 28.5, 131.4]], side: "left" },
    inside: null,
    outlying: [],
  },

  side: null, // as other: the map says which (it reaches the package)
  units: null,

  // Thin light grey LED heads on grey posts; sizes and colours assumed. face: the horizontal three-lamp head over the road, lamps as
  // [lamp, metres to the driver's left, height] (green on the left, 施行令 art. 3). The arrows of a turn phase hang under it.
  signal: {
    housing: "#b9beba", post: "#9ca29d", kerbClear: 0.6,
    face: { depth: 0.12, radius: 0.15, lamps: [["red", -0.34, 5.3], ["yellow", 0, 5.3], ["green", 0.34, 5.3]], case: [0.16, 1.1, 0.4], hood: [0.165, 0.18] },
    colors: { green: "#19dcb4", yellow: "#ffc23d", red: "#ff4034" }, // 青 lamps are blue-green
    arrowDrop_m: 0.42,
    pedestrian: { symbol: "man", colors: { red: "#ff4034", green: "#19dcb4" }, clearance: "flash-green", faces: 1, square: true,
      // 道路交通法 art. 38 para. 1: drivers let walkers on a crossing go first (read in private copies of the law, not e-Gov); that turning traffic
      // has green with them is assumed. For the signals drawn only; the package's timing keeps the separate walk.
      turnsGiveWay: true },
  },
  mastArms: false, // signal-places.js JP
  // A pavement (歩道) is set off from the carriageway by its kerb (道路構造令 第2条 一), with no verge between [the last assumed].
  footwayToKerb: true,

  lines: null, // the package's lane-change layout, as other (research/drawn-lane-zones.mjs follows it)
  drawnLines: "JP", // what is painted: imported-lines.js
  yellowLines: false, // 標識令 別表第四: 101 車道中央線 and 102 車線境界線 are white; yellow forbids something (102, 102の2) the map does not record
  stopLine_m: 0.45, // 別表第六 停止線 (203): 0.30 to 0.45 m
  // Faces of render/sign-faces-jp.js, widths in m from the figures' cm (標識令 別表第二). 指定方向外進行禁止 (311) shows the ways that
  // are allowed: no right turn is the arrow straight and left. Kerb distance assumed.
  signs: {
    plates: { stop: ["jp_stop", 0.8], no_entry: ["jp_no_entry", 0.6], oneway: ["jp_oneway", 0.35], no_right: ["jp_ahead_left", 0.6], no_left: ["jp_ahead_right", 0.6],
      ahead_only: ["jp_ahead", 0.6], no_u_turn: ["jp_no_u_turn", 0.6], speed: ["jp_speed", 0.6], crossing: ["jp_crossing", 0.6] },
    kerbClear_m: 0.25,
    speedFaces: {}, speedBothSides: false, allWayPlate: false, exceptCyclesPlate: false, timePlate: false,
    miniRoundabout: false, osmCodes: {}, aheadOnly: true, noUTurn: true, motorcycleBan: false,
    onewayAtStart: true, onewayFacesCross: false, streetNames: "intersection", crossingSigns: true,
  },
  // Street things. Drink machines and post boxes only where mapped. Yellow tactile paving: at crossings where the map does not say
  // there is none [assumed]. 別表第五 210 横断歩道又は自転車横断帯あり: the diamonds, before crossings without
  // signals (30 and 50 m, assumed). Cycle chevrons (矢羽根, 安全で快適な自転車利用環境創出ガイドライン) only on mapped shared lanes; size assumed.
  postBox: "jp", vending: true, tactile: true, warnDiamonds: true,
  cycleLane: { advisoryBroken: false, symbol: "chevron", sharedByPictogramOnly: false, sharedSymbol: true },
  // Fronts of a city centre (render/city-fronts.js). [assumed] for the whole country: the one place here is Ginza.
  wallRegion: 4,
  shopSigns: "columns", // scenery/sign-columns.js
  zebraBar: { width: 0.45, minGap: 0.45, maxGap: 0.9 }, // 別表第六 横断歩道 (201): bars 45-50 cm, gaps 45-90 cm, no side lines
};
