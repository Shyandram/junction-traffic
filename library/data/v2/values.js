// library-v2 value rows (v0.9 T8, G7). Off by default: nothing here is imported by library/data/index.js.
//
// One row = one number (or one range, or one "unavailable") with its quantity definition (`basis`), source, locator inside the
// source, reading level, the date it was read, and what the spread means. Rules enforced by library/v2.js:
//  - `basis` names the quantity definition and fixes the unit; rows of different bases are never combined into one prior.
//  - `spread.kind` says what a standard deviation or range is. Only "multi-vehicle-observed" may be used as a fleet width;
//    repeats of one vehicle ("repeat-single-vehicle") and riders on one bike model ("rider-to-rider") are not a fleet.
//  - `reading` is one of full-text-original | full-text-summariser | page-image | secondary. A search snippet is never a reading.
//  - `accessed` is the date the number was read from the source; `rechecked` is true when T8 (2026-12-09) read the original again.
//  - `calc` (when present) reproduces `value`/`lo`/`hi` from the source's raw numbers; library/v2.test.mjs recomputes it.
//  - `prior` says how the cell table may use the row: centre_and_range | range_only | reference_only | none.
// Current engine values are not changed by anything here; they stay in native/core/world/profile.h and the legacy snapshot.

const T0 = "2026-11-26"; // read by the G7 notes
const T8 = "2026-12-09"; // read (again) in T8

const NHTSA = "nhtsa-fr-2001-07-17-ncap-brake-notice";
const NHTSA_LOC = "Federal Register Vol. 66 No. 137 pp. 37.. (中欄、右欄 Aberdeen 結果段)；100 km/h（62 mph）直線全力煞停，乾濕瀝青各十次";
const ALT = "altoona-new-flyer-xd40-1211";
const SAE = "sae-2009-01-2918-truck-brake-timing";
const AD_E210 = "autodata-corolla-e210-hybrid";

const repeat1 = note => ({ kind: "repeat-single-vehicle", note });
const noSpread = note => ({ kind: "none", note });

export const ROWS_V2 = [];
const add = (...rows) => { ROWS_V2.push(...rows); };

// ---------------------------------------------------------------------------------------------------------------------------
// 1. Maximum deceleration (physical capability, G27 D12). Cell b of N-001.
// ---------------------------------------------------------------------------------------------------------------------------
const NHTSA_GROUPS = [
  // [id suffix, group label, n vehicles, dry mean distance m, wet mean distance m, dry SD range note]
  ["sedan", "五輛轎車（含對照車 Grand Am），ABS", 5, 46.3, 51.2, "每輛十次停車距離 SD 0.43 至 0.98 m（乾）、0.55 至 1.88 m（濕）"],
  ["van", "三輛 van（兩 minivan、一全尺寸），ABS", 3, 50.3, 52.7, "每輛距離 SD 0.40 至 0.95 m（乾）、0.27 至 1.01 m（濕）"],
  ["suvpickup", "一輛 SUV 加一輛只有後輪 ABS 的皮卡", 2, 56.4, 62.2, "SUV 乾 2.47 m、濕 0.82 m；皮卡更大（駕駛修調以免前輪鎖死）"],
];
for (const [key, label, n, dry, wet, sdNote] of NHTSA_GROUPS) {
  for (const [surface, s] of [["dry", dry], ["wet", wet]]) {
    add({
      id: `brk-car-${key}-${surface}`,
      scope: { kind: "class", id: "car", group: label },
      quantity: "max_decel_mps2", basis: "v2s", role: "measured",
      value: Math.round(((100 / 3.6) ** 2 / (2 * s)) * 100) / 100,
      calc: { kind: "v2s_kmh_m", v_kmh: 100, s_m: [s] },
      spread: repeat1(`${sdNote}；組內車與車之間的 SD 沒有（只有分組平均距離）`),
      conditions: `${surface === "dry" ? "乾" : "濕"}瀝青，100 km/h，${n} 輛，十次平均；公告沒有說各組平均距離是輕載或載重；測試面 PFC 乾 0.89 至 0.95、濕 0.85 至 0.88；含約 0.2 s 的踏板建立時間，所以低於穩態值`,
      source: NHTSA, locator: NHTSA_LOC, reading: "full-text-original", accessed: T8, rechecked: true,
      prior: surface === "dry" ? "none" : "none",
      note: "1998 至 1999 年的十輛車（Aberdeen Test Center），不代表現行台灣車款；v²/2s 是本庫由平均停車距離推導。",
    });
  }
}
add({
  id: "brk-car-class-dry",
  scope: { kind: "class", id: "car", group: "十輛 ABS 車（乾瀝青，三組依車數加權的平均距離）" },
  quantity: "max_decel_mps2", basis: "v2s", role: "derived",
  value: 7.79, lo: 6.84, hi: 8.33,
  calc: { kind: "v2s_kmh_m_weighted", v_kmh: 100, groups: [{ n: 5, s_m: 46.3 }, { n: 3, s_m: 50.3 }, { n: 2, s_m: 56.4 }], lo_from: ["brk-car-suvpickup-dry"], hi_from: ["brk-car-sedan-dry"] },
  spread: { kind: "group-means", note: "lo、hi 是三個分組平均的最小與最大，不是車隊分布的界限；十輛車是 NCAP 試驗樣本，不是台灣車隊的隨機樣本" },
  conditions: "乾，ABS，100 km/h；v²/2s（含建立時間）；中心 = 以 10 輛車的平均距離（49.52 m）換算",
  source: NHTSA, locator: `${NHTSA_LOC}；由 brk-car-sedan/van/suvpickup-dry 三列推導`, reading: "full-text-original", accessed: T8, rechecked: true,
  prior: "centre_and_range",
  note: "N-001 car 的 b 先驗中心與範圍。引擎現值 4.0 m/s² 低於任何一組乾路平均（6.84 至 8.33）；能力定義（D12）是物理層上限，與引擎現值的語意是否一致要等 T15 的擬合前確認，這裡不改現值。",
});
add(
  {
    id: "brk-car-floor-tw-annex-42-3",
    scope: { kind: "class", id: "car", group: "M1、N1，Type-0，100 km/h" },
    quantity: "max_decel_mps2", basis: "mfdd", role: "regulatory_floor", value: 6.43,
    spread: noSpread("法規下限，不是分布"),
    conditions: "引擎脫開；引擎連接 5.76 m/s²；平均充分發展減速度（MFDD，0.8v 至 0.1v），不含建立時間",
    source: "tw-vsc-annex-42-3-dynamic-braking", locator: "附件四十二之三 動態煞車 §5.3.1", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "與 UN R13-H（EU 2026/502）§2.1.1 相同；MFDD 與 v²/2s 是不同的量，不能直接和 brk-car-*-dry 比。",
  },
  {
    id: "brk-car-floor-r13h",
    scope: { kind: "class", id: "car", group: "M1，Type-0，100 km/h" },
    quantity: "max_decel_mps2", basis: "mfdd", role: "regulatory_floor", value: 6.43,
    spread: noSpread("法規下限，不是分布"),
    conditions: "引擎脫開；引擎連接 5.76",
    source: "eurlex-un-r13h-02-reg-2026-502", locator: "Annex 3 §2.1.1", reading: "full-text-summariser", accessed: T0, rechecked: false,
    prior: "none", note: "摘要器讀；同值已由台灣附件原文交叉驗證（見上一列）。",
  },
);
// Motorcycles: rider-achieved deceleration, second-hand review.
add(
  {
    id: "brk-moto-abs-dry",
    scope: { kind: "class", id: "motorcycle", group: "有 ABS 的車，乾瀝青（Vavryn 2004，依 Rose 綜述的網頁表格）" },
    quantity: "max_decel_mps2", basis: "rider_achieved", role: "measured", value: 7.85,
    calc: { kind: "g_to_ms2", g: 0.80 },
    spread: { kind: "rider-to-rider", sd: 1.08, sd_unit: "m/s²", n: 181, n_unit: "riders（800 次；依綜述）", note: "SD 0.11 g；騎士之間的變異，車型混合（含 BMW 與速克達），不是車隊分布" },
    conditions: "騎士自己的車，乾瀝青；量的是騎士達到的減速度（技術與車況混在一起），不是車輛能力",
    source: "rose-motorcyclist-braking-review", locator: "綜述文章的研究表（Vavryn 2004 列）；總表為圖片未讀", reading: "secondary", accessed: T0, rechecked: false,
    prior: "reference_only", note: "原始論文（SAE）沒打開；0.67 ± 0.14 的歸屬（Vavryn 或 Hugemann 與 Lange）有衝突，未判定。",
  },
  {
    id: "brk-moto-nonabs-dry",
    scope: { kind: "class", id: "motorcycle", group: "非 ABS，乾瀝青（Ecker 2001、Vavryn 2004、Bartlett 與 Greear 2010 的合併範圍）" },
    quantity: "max_decel_mps2", basis: "rider_achieved", role: "derived_range", value: null, lo: 6.08, hi: 6.57,
    calc: { kind: "g_range_to_ms2", g_lo: 0.62, g_hi: 0.67 },
    spread: { kind: "rider-to-rider", sd: null, note: "各研究的 SD 為 0.12 至 0.15 g（騎士之間）；含技術差異，新手比熟練者低約 0.1 至 0.3 g" },
    conditions: "騎士達到的減速度，非 ABS；Bartlett 與 Greear 的 0.62 ± 0.15（288 次）路面未寫",
    source: "rose-motorcyclist-braking-review", locator: "綜述文章的研究表（Ecker 2001 0.63、Vavryn 2004 0.67、Bartlett 與 Greear 2010 0.62 列）", reading: "secondary", accessed: T0, rechecked: false,
    prior: "range_only", note: "用作「騎士選擇的減速度」比 用作「車輛能力」合理（屬 D15 行為分布）；速克達專用數值沒有。",
  },
  {
    id: "brk-moto-class",
    scope: { kind: "class", id: "motorcycle", group: "非 ABS 下緣到 ABS 平均（騎士達到的減速度）" },
    quantity: "max_decel_mps2", basis: "rider_achieved", role: "derived_range", value: null, lo: 6.08, hi: 7.85,
    calc: { kind: "from_rows", lo_from: "brk-moto-nonabs-dry", hi_from: "brk-moto-abs-dry" },
    spread: { kind: "rider-to-rider", sd: null, note: "兩端各是騎士之間的 SD 0.11 至 0.15 g；範圍不是車隊分布" },
    conditions: "騎士達到的減速度（技術與車況混合），乾瀝青；台灣機車的 ABS 與非 ABS 比例沒有資料，所以不設中心",
    source: "rose-motorcyclist-braking-review", locator: "由 brk-moto-nonabs-dry、brk-moto-abs-dry 推導", reading: "secondary", accessed: T0, rechecked: false,
    prior: "range_only", note: "N-001 motorcycle 的 b：只有範圍，沒有中心；引擎現值 3.5 低於整個範圍，維持現值直到擬合。",
  },
  {
    id: "brk-moto-floor-r78-abs",
    scope: { kind: "class", id: "motorcycle", group: "L3，ABS，高摩擦面（PBC 名目 0.9），60 km/h" },
    quantity: "max_decel_mps2", basis: "mfdd", role: "regulatory_floor", value: 6.17,
    spread: noSpread("法規下限"),
    conditions: "MFDD ≥ 6.17 m/s²（約 0.70 倍 PBC）；低摩擦面 ≥ 6.87 × P",
    source: "unece-r78-03-mlit", locator: "Annex 3 §9.3、§9.4", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "出版年未知（檔案沒標日期）。",
  },
);
// Bicycles: regulatory floor only.
add({
  id: "brk-bike-floor-cpsc",
  scope: { kind: "class", id: "bicycle", group: "騎士至少 68.1 kg，只有手煞車的車，24 km/h（等效地面速度 > 15 mph）" },
  quantity: "max_decel_mps2", basis: "v2s", role: "regulatory_floor", value: 4.86, lo: 2.16, hi: 4.86,
  calc: { kind: "v2s_kmh_m", v_kmh: 24, s_m: [4.57], lo_calc: { v_kmh: 16, s_m: [4.57] } },
  spread: noSpread("法規下限；lo 是等效速度較低的車（16 km/h）"),
  conditions: "停車距離 ≤ 4.57 m；乾、清潔、鋪裝路面，摩擦係數「低於 1.0」",
  source: "cfr-16-1512-bicycles", locator: "16 CFR §1512.5、§1512.18", reading: "full-text-original", accessed: T0, rechecked: false,
  prior: "reference_only", note: "是煞車對自行車的要求，不是騎士達到的值。引擎現值 3.1 m/s² 低於 24 km/h 車的要求（4.86）。",
});
// Bus: Altoona full-load dry stops.
const ALT_STOPS = [
  ["20mph", 20, [40.95, 33.52, 36.36, 39.06], "dry", "不當能力：低速建立時間占比大，且濕路 20 mph 反而比乾路短、報告沒有解釋"],
  ["30mph", 30, [68.67, 66.04, 69.94, 62.44], "dry", ""],
  ["40mph", 40, [107.34, 100.44, 110.46, 110.80], "dry", ""],
  ["45mph", 45, [141.58, 155.68, 130.95, 120.01], "dry", ""],
  ["20mph-wet", 20, [34.47, 30.18, 30.09, 29.18], "wet", "濕路 20 mph 距離比乾路短，報告沒有解釋"],
];
for (const [key, mph, ft, surface, extra] of ALT_STOPS) {
  const mean = ft.reduce((a, b) => a + b, 0) / ft.length;
  const v = mph * 0.44704, s = mean * 0.3048;
  add({
    id: `brk-bus-altoona-${key}`,
    scope: { kind: "class", id: "bus", group: "New Flyer XD40（40 ft 柴油市區公車，bus 1211），滿載 GVW 39,980 lb" },
    quantity: "max_decel_mps2", basis: "v2s", role: "measured",
    value: Math.round(((v * v) / (2 * s)) * 100) / 100,
    calc: { kind: "v2s_mph_ft", v_mph: mph, s_ft: ft },
    spread: repeat1(`四次停車的距離逐次 ${ft.join("、")} ft（同一輛車）`),
    conditions: `${surface === "dry" ? "乾，skid number 70 至 76" : "濕，skid number 30 至 36"}，${mph} mph，四次直線全力煞停，煞車視為充分磨合；含建立時間；報告在讀到的段落沒有提到 ABS${extra ? "；" + extra : ""}`,
    source: ALT, locator: "§4.2 Bus Braking，Table 4.2-6 Braking Test Data Forms 與 4.2-III Discussion", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "一輛車、一個場地；車與車之間沒有資料。",
  });
}
add({
  id: "brk-bus-class-dry",
  scope: { kind: "class", id: "bus", group: "New Flyer XD40，40 與 45 mph 乾路八次停車" },
  quantity: "max_decel_mps2", basis: "v2s", role: "derived",
  value: 4.87, lo: 4.26, hi: 5.53,
  calc: { kind: "v2s_mph_ft_pool", pools: [{ v_mph: 40, s_ft: [107.34, 100.44, 110.46, 110.80] }, { v_mph: 45, s_ft: [141.58, 155.68, 130.95, 120.01] }] },
  spread: repeat1("lo、hi 是八次停車逐次值的最小與最大（同一輛車的重複），不是車隊分布"),
  conditions: "滿載乾路，v²/2s（含建立時間，不是穩態、不是 MFDD）；中心 = 40 與 45 mph 兩個平均值的平均",
  source: ALT, locator: "§4.2，由 brk-bus-altoona-40mph、-45mph 推導", reading: "full-text-original", accessed: T8, rechecked: true,
  prior: "centre_and_range", note: "N-001 bus 的 b 先驗；只有一款車，bus.coach 沒有任何實測。",
});
add(
  {
    id: "brk-bus-floor-fmvss121",
    scope: { kind: "class", id: "bus", group: "公車（載重與空車），60 mph" },
    quantity: "max_decel_mps2", basis: "v2s", role: "regulatory_floor", value: 4.21,
    calc: { kind: "v2s_mph_ft", v_mph: 60, s_ft: [280] },
    spread: noSpread("法規距離上限換算的下限"),
    conditions: "停車距離 ≤ 280 ft",
    source: "cfr-49-571-121-fmvss121", locator: "Table II", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "R13 M2、M3：MFDD ≥ 5.0 m/s²（另一種量，見 brk-heavy-floor-tw-annex）。",
  },
  {
    id: "brk-heavy-floor-fmvss121-loaded",
    scope: { kind: "class", id: "heavy_vehicle", group: "滿載單體卡車，60 mph" },
    quantity: "max_decel_mps2", basis: "v2s", role: "regulatory_floor", value: 3.81, lo: 3.52, hi: 3.81,
    calc: { kind: "v2s_mph_ft", v_mph: 60, s_ft: [310], lo_calc: { v_mph: 60, s_ft: [335] } },
    spread: noSpread("lo 是空車單體卡車（335 ft）"),
    conditions: "停車距離 ≤ 310 ft（滿載）、335 ft（空車）",
    source: "cfr-49-571-121-fmvss121", locator: "Table II", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "法規下限；單體大貨車（rigid、garbage、fire、tow）沒有任何實測。",
  },
  {
    id: "brk-heavy-floor-tw-annex",
    scope: { kind: "class", id: "heavy_vehicle", group: "M2、M3、N2、N3，Type-0，60 km/h" },
    quantity: "max_decel_mps2", basis: "mfdd", role: "regulatory_floor", value: 5.0,
    spread: noSpread("法規下限"),
    conditions: "MFDD ≥ 5.0 m/s²，s ≤ 0.15v + v²/130",
    source: "tw-vsc-annex-42-3-dynamic-braking", locator: "附件四十二之三 §6.3.1", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "適用公車與大貨車；MFDD 與 v²/2s 不同，不能直接與 Altoona 值比。",
  },
);
// Articulated: SAE steady-state decelerations of one tractor-semitrailer.
const SAE_EMPTY = [0.61, 0.54, 0.64, 0.37, 0.51, 0.51, 0.51, 0.55];
const SAE_LOADED = [0.51, 0.53, 0.56, 0.54, 0.44, 0.41, 0.45, 0.46];
add(
  {
    id: "brk-art-sae-empty",
    scope: { kind: "class", id: "articulated_vehicle", group: "International 9400i 6x4 牽引車加 48 ft 平板半拖車，空車（LLVW）" },
    quantity: "max_decel_mps2", basis: "steady", role: "measured", value: 5.20,
    calc: { kind: "g_list_mean_to_ms2", g: SAE_EMPTY },
    spread: repeat1("八次（30 mph 三次、60 mph 五次），SD 0.08 g（約 0.8 m/s²）；60 mph 的 0.37 是離群"),
    conditions: "TRC 混凝土 skid pad（ASTM peak 0.93、slide 0.82），ABS 全作動，全力煞車，煞車已磨合；穩態減速度（建立後），不含建立時間",
    source: SAE, locator: "Table C（Group A）穩態減速度欄", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "一輛車、一個場地。",
  },
  {
    id: "brk-art-sae-loaded",
    scope: { kind: "class", id: "articulated_vehicle", group: "同上，滿載 GCW 80,000 lb" },
    quantity: "max_decel_mps2", basis: "steady", role: "measured", value: 4.78,
    calc: { kind: "g_list_mean_to_ms2", g: SAE_LOADED },
    spread: repeat1("八次（30 mph 四次、60 mph 四次），SD 0.05 g（約 0.5 m/s²）；60 mph 滿載（0.44）明顯低於 30 mph（0.54），可能是熱衰退，沒有證據判斷"),
    conditions: "同上；穩態",
    source: SAE, locator: "Table E（Group B）穩態減速度欄", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "一輛車、一個場地。",
  },
  {
    id: "brk-art-class",
    scope: { kind: "class", id: "articulated_vehicle", group: "SAE 一輛牽引車加半拖車，空車與滿載" },
    quantity: "max_decel_mps2", basis: "steady", role: "derived", value: 4.78, lo: 4.78, hi: 5.20,
    calc: { kind: "from_rows", value_from: "brk-art-sae-loaded", lo_from: "brk-art-sae-loaded", hi_from: "brk-art-sae-empty" },
    spread: repeat1("同一輛車、兩個載重；不是車隊分布"),
    conditions: "穩態（不含建立時間），乾，ABS；中心取滿載（引擎的 articulated 設為載貨車隊）",
    source: SAE, locator: "由 brk-art-sae-empty、-loaded 推導", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "centre_and_range", note: "N-001 articulated 的 b 先驗。基準是穩態，與 car、bus 的 v²/2s（含建立時間）不同，兩者不可互相替換。重型氣煞車乾路面是煞車力矩受限，不是摩擦受限（見 grip 列）。",
  },
  {
    id: "brk-art-floor-fmvss121",
    scope: { kind: "class", id: "articulated_vehicle", group: "牽引車，60 mph" },
    quantity: "max_decel_mps2", basis: "v2s", role: "regulatory_floor", value: 4.72, lo: 3.81, hi: 5.02,
    calc: { kind: "v2s_mph_ft", v_mph: 60, s_ft: [250], lo_calc: { v_mph: 60, s_ft: [310] }, hi_calc: { v_mph: 60, s_ft: [235] } },
    spread: noSpread("滿載兩軸或三軸 ≤ 70,000 lb 250 ft（4.72）；三軸 > 70,000 lb 310 ft（3.81，lo）；空載 235 ft（5.02，hi）"),
    conditions: "停車距離 ≤ 上列",
    source: "cfr-49-571-121-fmvss121", locator: "Table II", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "法規下限；R13 N3 為 5.0 m/s²（MFDD）。",
  },
  {
    id: "brk-art-hart-bruza-curve",
    scope: { kind: "class", id: "articulated_vehicle", group: "各種牽引車與拖車組合，連續灑水彎道（半徑 152.4 m）" },
    quantity: "max_decel_mps2", basis: "curve_limited_steady", role: "measured", value: null, lo: 1.53, hi: 2.68,
    calc: { kind: "g_range_to_ms2", g_lo: 0.156, g_hi: 0.273 },
    spread: { kind: "group-means", note: "不同組合之間的範圍，彎道限制" },
    conditions: "估計 μ 0.45 的灑水彎道上最大穩定平均減速度；彎道限制，不是直線能力",
    source: "hart-bruza-brake-comparison", locator: "全文（結果表）", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "none", note: "出版年未知（只知道檔案 2019/11 上傳）。",
  },
);

// ---------------------------------------------------------------------------------------------------------------------------
// 2. Friction utilisation (what fraction of the surface grip a brake system reaches). Replaces the shared 0.92 (S-47, [assumption]).
// ---------------------------------------------------------------------------------------------------------------------------
add({
  id: "grip-engine-current-0.92",
  scope: { kind: "class", id: "all-vehicles", group: "引擎現值（全車種共用）" },
  quantity: "grip_utilisation", basis: "decel_over_pfc", role: "engine_current_unsourced", value: 0.92,
  spread: noSpread("沒有出處"),
  conditions: "0.92 × μ × g；physics/traffic.js:62 的 maxBrake、native/core/world/world.cpp:36 的 kDryBrakingLimitMps2、physics/vehicle.js 的 ABS 係數",
  source: null, locator: "G27 S-47，標 [假設]", reading: null, accessed: T8, rechecked: false,
  prior: "none", note: "沒有直接出處（G7 筆記第二節）；library-v2 不取代它，只提供依類別的有出處範圍。重型車乾路面不受摩擦限制，所以一個係數套全部類別是錯的。",
});
const GRIP_DERIVED = [
  // [key, label, dry/wet, g (distance derived), pfc lo, pfc hi, ratio lo, ratio hi]
  ["sedan-dry", "五輛轎車，乾", 0.85, 0.89, 0.95], ["sedan-wet", "五輛轎車，濕", 0.77, 0.85, 0.88],
  ["van-dry", "三輛 van，乾", 0.78, 0.89, 0.95], ["van-wet", "三輛 van，濕", 0.75, 0.85, 0.88],
  ["suvpickup-dry", "SUV 加皮卡，乾", 0.70, 0.89, 0.95], ["suvpickup-wet", "SUV 加皮卡，濕", 0.63, 0.85, 0.88],
];
const GRIP_RANGES = {
  "sedan-dry": [0.89, 0.96], "sedan-wet": [0.87, 0.90], "van-dry": [0.82, 0.88], "van-wet": [0.85, 0.88],
  "suvpickup-dry": [0.73, 0.78], "suvpickup-wet": [0.72, 0.74],
};
for (const [key, label, g, pfcLo, pfcHi] of GRIP_DERIVED) {
  add({
    id: `grip-car-${key}`,
    scope: { kind: "class", id: "car", group: label },
    quantity: "grip_utilisation", basis: "decel_over_pfc", role: "derived_range", value: null, lo: GRIP_RANGES[key][0], hi: GRIP_RANGES[key][1],
    calc: { kind: "ratio_range_from_row", row: `brk-car-${key}`, den_lo: pfcLo, den_hi: pfcHi },
    spread: noSpread("分子是分組平均 v²/2s（含建立時間），分母是測試面 PFC 範圍；不是車隊分布"),
    conditions: "v²/2s（g）÷ 同一公告的測試面 PFC（ASTM E1136 參考胎、E1337，40 mph）；分母與車輛自己輪胎的峰值不同，公告自己也說 PFC 小變化與停車距離沒有相關，比值對 PFC 測量誤差不穩",
    source: NHTSA, locator: `${NHTSA_LOC}；PFC 在測試面描述段；由 brk-car-*-${key.endsWith("dry") ? "dry" : "wet"} 推導`, reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "美國現行規範的乾路 PFC 已改為 1.02（FMVSS 135、121，F2493 參考胎），分母要標用哪一代。",
  });
}
add(
  {
    id: "grip-car-class-dry",
    scope: { kind: "class", id: "car", group: "三組乾路範圍的聯集" },
    quantity: "grip_utilisation", basis: "decel_over_pfc", role: "derived_range", value: null, lo: 0.73, hi: 0.96,
    calc: { kind: "from_rows", lo_from: "grip-car-suvpickup-dry", hi_from: "grip-car-sedan-dry" },
    spread: noSpread("聯集範圍，不是分布；0.92 落在範圍內，但這不是它的出處"),
    conditions: "同上，乾路",
    source: NHTSA, locator: "由三組乾路列推導", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "range_only", note: "小客車級依類別給 ζ 範圍；min(能力抽樣, ζ × μ × g)。",
  },
  {
    id: "grip-moto-floor-r78",
    scope: { kind: "class", id: "motorcycle", group: "L3 ABS，高摩擦面" },
    quantity: "grip_utilisation", basis: "floor_over_pbc", role: "regulatory_floor", value: 0.70,
    calc: { kind: "ratio_ms2_over_mu", a: 6.17, mu: 0.9 },
    spread: noSpread("法規下限；上限沒有出處"),
    conditions: "MFDD 6.17 m/s² ÷（PBC 名目 0.9 × g）",
    source: "unece-r78-03-mlit", locator: "Annex 3 §9.3、§9.4", reading: "full-text-original", accessed: T0, rechecked: false,
    prior: "reference_only", note: "約 0.70 倍 PBC；ABS 設計只要達標就核准。",
  },
  {
    id: "grip-art-brake-limited",
    scope: { kind: "class", id: "articulated_vehicle", group: "SAE 一輛牽引車加半拖車，乾 TRC 混凝土" },
    quantity: "grip_utilisation", basis: "decel_over_pfc", role: "derived_range", value: null, lo: 0.52, hi: 0.57,
    calc: { kind: "ratio_g_over_pfc_pair", num_g_lo: 0.4875, num_g_hi: 0.53, pfc: 0.93 },
    spread: repeat1("一輛車"),
    conditions: "穩態減速度（g）÷ ASTM peak 0.93；結論：乾路面是煞車力矩受限，不是摩擦受限（比值遠低於小客車級）",
    source: SAE, locator: "Table C、E 與 skid pad 描述", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "證據是「煞車限制」；這不是一個可用的摩擦係數。bus（Altoona 0.49 g 對 skid number 70 至 76，兩種量不同）同理，沒有可比的 PFC。",
  },
);

// ---------------------------------------------------------------------------------------------------------------------------
// 3. Acceleration. Cell a of N-001. Three different quantities, never mixed (see basis).
// ---------------------------------------------------------------------------------------------------------------------------
const MPH = 0.44704;
add(
  {
    id: "acc-car-sedan-e210",
    scope: { kind: "variant", id: "car.sedan", group: "Toyota Corolla XII (E210) 1.8i hybrid（全球版，auto-data）" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "measured", value: 2.53,
    calc: { kind: "mean_accel_kmh_s", v_kmh: 100, t_s: [11] },
    spread: noSpread("單一型號、單一數字（整秒）"),
    conditions: "廠商標示 0 至 100 km/h 11 s；全油門平均加速度，不是起步峰值，也不是一般駕駛的加速度",
    source: AD_E210, locator: "頁面 Performance 欄「Acceleration 0 - 100 km/h」", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "第三方資料庫轉載廠商值；不是台灣 Altis 頁面。時間只有整秒，換算約 ±5%。",
  },
  {
    id: "acc-car-suv-cross",
    scope: { kind: "variant", id: "car.suv", group: "Toyota Corolla Cross facelift 2024 hybrid（全球版，auto-data）" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "measured", value: 2.78,
    calc: { kind: "mean_accel_kmh_s", v_kmh: 100, t_s: [10] },
    spread: noSpread("單一型號、單一數字（整秒）"),
    conditions: "廠商標示 0 至 100 km/h 10 s；全油門平均",
    source: "autodata-corolla-cross-2024-hybrid", locator: "頁面 Performance 欄「Acceleration 0 - 100 km/h」", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "2024 年式 hybrid，不是台灣汽油豪華版。",
  },
  {
    id: "acc-car-van-t6",
    scope: { kind: "variant", id: "car.ambulance", group: "VW Transporter T6.1 Kombi 2.0 TDI 150 DSG L2H1（全球版，auto-data）" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "measured", value: 2.31,
    calc: { kind: "mean_accel_kmh_s", v_kmh: 100, t_s: [12] },
    spread: noSpread("單一型號、單一數字（整秒）"),
    conditions: "廠商標示 0 至 100 km/h 12 s；全油門平均；車重 2,034 至 2,274 kg",
    source: "autodata-vw-t6-1-kombi-150-dsg-l2h1", locator: "頁面 Performance 欄「Acceleration 0 - 100 km/h」", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "既有出處；救護車型號的底盤，不含醫療裝備質量。",
  },
  {
    id: "acc-car-class",
    scope: { kind: "class", id: "car", group: "三個型號（轎車、休旅、商用 van）的全油門 0 至 100 km/h 平均" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "derived", value: 2.53, lo: 2.31, hi: 2.78,
    calc: { kind: "from_rows", value_from: "acc-car-sedan-e210", lo_from: "acc-car-van-t6", hi_from: "acc-car-suv-cross" },
    spread: { kind: "model-to-model", note: "三個型號之間的範圍，不是車隊分布（沒有銷量權重，也沒有同型號的個體差）" },
    conditions: "全油門 0 至 100 km/h 平均加速度；中心 = 類別預設型號（car.sedan）",
    source: AD_E210, locator: "由三個 acc-car-* 型號列推導", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "centre_and_range", note: "N-001 car 的 a 先驗。這是全油門的能力量，引擎的 a 若是一般駕駛的舒適加速度，兩者語意不同；那由擬合決定，這裡不改現值 2.4。",
  },
  {
    id: "acc-car-india-approach",
    scope: { kind: "class", id: "car", group: "印度 Hyderabad 與 Warangal 24 個號誌進口道，小客車" },
    quantity: "acceleration_mps2", basis: "mean_signal_approach", role: "measured", value: 0.485, lo: 0.347, hi: 0.639,
    spread: { kind: "site-mean-range", note: "lo、hi 是 24 個進口道平均（各為 40 次行駛的平均）的最小與最大；個別車輛的 SD 沒有" },
    conditions: "號誌進口道加速階段的平均加速度（OSM Tracker 一秒間隔）；不是最大加速能力",
    source: "ramireddy-2021-pp-accel-decel", locator: "Table 1（逐進口道）與 §5 文字（全部平均 0.485）", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "reference_only", note: "印度混合車流；與全油門 0 至 100 km/h 平均相差 5 倍，是定義不同，不是衝突。",
  },
  {
    id: "acc-moto-gogoro-s1",
    scope: { kind: "class", id: "motorcycle", group: "Gogoro S1（Super Boost，63 kg 騎士）" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "measured", value: 3.75,
    calc: { kind: "mean_accel_kmh_s", v_kmh: 50, t_s: [3.7] },
    spread: noSpread("單一型號"),
    conditions: "廠商標示 0 至 50 km/h 3.7 s；最佳模式；一般瀝青 0% 坡，GPS 測速",
    source: "gogoro-s1-spec", locator: "規格表「ACCELERATION (0~50 KM/H)」與頁尾測試條件", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "reference_only", note: "高性能電動速克達的最佳模式，不是 125 cc 速克達的典型值；沒有其他速克達的原廠加速資料。",
  },
  {
    id: "acc-moto-india-approach",
    scope: { kind: "class", id: "motorcycle", group: "印度 24 個號誌進口道，二輪車" },
    quantity: "acceleration_mps2", basis: "mean_signal_approach", role: "measured", value: 0.599, lo: 0.444, hi: 0.840,
    spread: { kind: "site-mean-range", note: "24 個進口道平均（各 40 次行駛）的最小與最大；個別車輛 SD 沒有" },
    conditions: "號誌進口道加速階段的平均加速度",
    source: "ramireddy-2021-pp-accel-decel", locator: "Table 1", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "reference_only", note: "印度混合車流。",
  },
  {
    id: "acc-bike-parkin",
    scope: { kind: "class", id: "bicycle", group: "Leeds 日常騎士群體，平地" },
    quantity: "acceleration_mps2", basis: "mean_accel_phase", role: "measured", value: 0.231,
    spread: { kind: "none", note: "摘要沒有人數與 SD" },
    conditions: "整個加速階段（平均持續 26 s、平均輸出功率約 120 W）的平均加速度；不是起步最大加速度，所以是這個群體峰值的下界等級",
    source: "parkin-rotheram-2010-bicycle-acceleration", locator: "摘要", reading: "full-text-summariser", accessed: T8, rechecked: true,
    prior: "reference_only", note: "只有摘要免費可讀（來源種類 abstract-only）；全文 403。英國、不是台灣。",
  },
);
const ALT_ACC = [
  ["10mph", 10, [4.42, 4.29, 4.01, 4.11, 3.83, 4.11]],
  ["20mph", 20, [8.64, 8.13, 8.29, 7.64, 7.73, 7.89]],
  ["30mph", 30, [15.48, 14.67, 14.94, 13.89, 13.08, 13.57]],
];
for (const [key, mph, ts] of ALT_ACC) {
  const t = ts.reduce((a, b) => a + b, 0) / ts.length;
  add({
    id: `acc-bus-altoona-${key}`,
    scope: { kind: "class", id: "bus", group: "New Flyer XD40，SLW（座位載重）" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "measured",
    value: Math.round(((mph * MPH) / t) * 1000) / 1000,
    calc: { kind: "mean_accel_mph_s", v_mph: mph, t_s: ts },
    spread: repeat1(`六次（順逆時針各三次）的到達時間 ${ts.join("、")} s（同一輛車）`),
    conditions: `0 至 ${mph} mph 全油門平均；SLW（空車加每個座位 150 lb），skid pad 賽道；時間用碼表與 Correvit 速度感測器`,
    source: ALT, locator: "§4.1 Performance - Acceleration, Gradeability, and Top Speed，Performance Data Form", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "none", note: "一輛車；SLW 不是滿載 GVW。",
  });
}
add(
  {
    id: "acc-bus-class",
    scope: { kind: "class", id: "bus", group: "New Flyer XD40，0 至 10、20、30 mph 的全油門平均" },
    quantity: "acceleration_mps2", basis: "mean_0_to_v_full_throttle", role: "derived", value: 1.04, lo: 0.94, hi: 1.11,
    calc: { kind: "from_rows_mean", rows: ["acc-bus-altoona-10mph", "acc-bus-altoona-20mph", "acc-bus-altoona-30mph"], lo_from: "acc-bus-altoona-30mph", hi_from: "acc-bus-altoona-20mph" },
    spread: repeat1("lo、hi 是三個速度區間平均的最小與最大（同一輛車）；中心是三個區間平均的算術平均，這個「取三者平均」是 [assumption]，因為引擎的 a 沒有指定速度區間"),
    conditions: "SLW，全油門",
    source: ALT, locator: "§4.1，由 acc-bus-altoona-* 推導", reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "centre_and_range", note: "N-001 bus 的 a 先驗；一款車。引擎現值 1.2 略高於範圍。",
  },
  {
    id: "acc-art-freight-curriculum",
    scope: { kind: "class", id: "articulated_vehicle", group: "重載（60,000 至 80,000 lb）卡車，從靜止，平坦" },
    quantity: "acceleration_mps2", basis: "peak_from_rest", role: "reference_statement", value: 1.07,
    calc: { kind: "ftps2", ftps2: 3.5 },
    spread: noSpread("無出處的數量級"),
    conditions: "「on the order of 3.5 ft/s/s」最大加速度（從靜止，隨速度近似線性下降到約 75 mi/h 為零）",
    source: "freight-curriculum-acceleration", locator: "§4.1 Acceleration 正文", reading: "secondary", accessed: T8, rechecked: true,
    prior: "reference_only", note: "該句沒有引用出處；是教學網頁的數量級，不是量測。",
  },
);

// ---------------------------------------------------------------------------------------------------------------------------
// 4. Standstill gap. Cell s0 of N-001. Observed spacing of stopped follower-leader pairs, not a fitted model parameter.
// ---------------------------------------------------------------------------------------------------------------------------
const CHENNAI = "agrawal-2026-chennai-uav-minimum-gap";
const CHENNAI_LOC = "Table 2（Minimum Gap (m)）與 §5.2.2；樣本 n 為跟車對數";
const GAP_SPREAD = (n, sd) => ({ kind: "multi-vehicle-observed", sd, sd_unit: "m", n, n_unit: "stopped follower-leader pairs", note: "多車觀測的分布（單一地點、36 分鐘）；同一輛車可能在多個對裡，論文沒有去重；位置 MAE 0.24 m 與值同量級，下尾不可靠" });
add(
  {
    id: "gap-car-chennai",
    scope: { kind: "class", id: "car", group: "清奈 Saidapet 幹道，小客車（CAR）" },
    quantity: "standstill_gap_m", basis: "observed_stopped_pair_gap", role: "measured", value: 1.464, lo: 0.703, hi: 1.944,
    stats: { median: 1.324, sd: 1.065, p25: 0.703, p75: 1.944, p90: 2.588, n: 552 },
    spread: GAP_SPREAD(552, 1.065),
    conditions: "兩車皆停 ≥ 3 s（|v| ≤ 0.01 m/s），車尾到車頭的縱向間距；UAV 軌跡、邊界框中心換算；lo、hi 是 P25 與 P75（中心範圍，不是硬界限）",
    source: CHENNAI, locator: CHENNAI_LOC, reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "centre_and_range", note: "N-001 car 的 s0 先驗。印度混合車流、預印本，不是台灣；觀測到的間距不等於跟車模型的 s0 參數（模型 s0 常含額外的安全餘裕設定），由擬合決定。",
  },
  {
    id: "gap-moto-chennai",
    scope: { kind: "class", id: "motorcycle", group: "清奈 Saidapet 幹道，二輪車（TW）" },
    quantity: "standstill_gap_m", basis: "observed_stopped_pair_gap", role: "measured", value: 0.728, lo: 0.264, hi: 0.905,
    stats: { median: 0.547, sd: 0.801, p25: 0.264, p75: 0.905, p90: 1.368, n: 450 },
    spread: GAP_SPREAD(450, 0.801),
    conditions: "同上",
    source: CHENNAI, locator: CHENNAI_LOC, reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "centre_and_range", note: "N-001 motorcycle 的 s0 先驗；二輪占該資料的 70.84%，騎士在擁擠車流中橫向調整，台灣機車車流是否同分布沒有資料。",
  },
  {
    id: "gap-hcv-chennai",
    scope: { kind: "class", id: "heavy_vehicle", group: "清奈，重商用車（HCV，含公車與多軸貨車，中位長度 11.97 m）" },
    quantity: "standstill_gap_m", basis: "observed_stopped_pair_gap", role: "measured", value: 0.833, lo: 0.356, hi: 1.244,
    stats: { median: 0.713, sd: 0.51, p25: 0.356, p75: 1.244, p90: 1.351, n: 11 },
    spread: { kind: "multi-vehicle-observed", sd: 0.51, sd_unit: "m", n: 11, n_unit: "stopped follower-leader pairs", note: "n = 11；作者自己說輕、重商用車的穩態停止觀測太少，估計分布沒有意義" },
    conditions: "同上；類別混合公車與貨車，不能分別指派給 bus 或 heavy_vehicle",
    source: CHENNAI, locator: CHENNAI_LOC, reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "reference_only", note: "n = 11，只當參考，不設先驗。",
  },
  {
    id: "gap-lcv-chennai",
    scope: { kind: "class", id: "car", group: "清奈，輕商用車（LCV，含 van、小巴與小貨車）" },
    quantity: "standstill_gap_m", basis: "observed_stopped_pair_gap", role: "measured", value: 1.199, lo: 0.435, hi: 1.847,
    stats: { median: 0.991, sd: 0.859, p25: 0.435, p75: 1.847, p90: 2.267, n: 19 },
    spread: { kind: "multi-vehicle-observed", sd: 0.859, sd_unit: "m", n: 19, n_unit: "stopped follower-leader pairs", note: "n = 19；作者自己說太少不估分布" },
    conditions: "同上",
    source: CHENNAI, locator: CHENNAI_LOC, reading: "full-text-original", accessed: T8, rechecked: true,
    prior: "reference_only", note: "n = 19，只當參考；對應 car.van 與 car.light_truck 但沒有指派。",
  },
);

// ---------------------------------------------------------------------------------------------------------------------------
// 5. Surface friction reference values of the test surfaces used above (not road surfaces).
// ---------------------------------------------------------------------------------------------------------------------------
const FRIC = (id, group, basis, value, lo, hi, conditions, source, locator, reading, accessed, rechecked, note) => add({
  id, scope: { kind: "test_surface", id: group, group }, quantity: "surface_friction_reference", basis,
  role: "reference_statement", value, ...(lo !== null ? { lo, hi } : {}),
  spread: noSpread("試驗面的標稱或範圍"), conditions, source, locator, reading, accessed, rechecked, prior: "reference_only", note,
});
FRIC("fric-nhtsa-aberdeen-dry", "Aberdeen 乾瀝青", "pfc_e1337_40mph", null, 0.89, 0.95, "ASTM E1136 參考胎，E1337，40 mph（公告寫名目 0.90）", NHTSA, `${NHTSA_LOC}；測試面描述`, "full-text-original", T8, true, "三場地輪迴（round-robin）0.91 至 1.00。");
FRIC("fric-nhtsa-aberdeen-wet", "Aberdeen 濕瀝青（灑水）", "pfc_e1337_40mph", null, 0.85, 0.88, "同上，灑水", NHTSA, `${NHTSA_LOC}；測試面描述`, "full-text-original", T8, true, "三場地輪迴 0.83 至 0.97；試驗場濕面不是一般濕路。");
FRIC("fric-fmvss-dry", "FMVSS 135、121 指定乾試驗面", "pfc_f2493_e1337_19", 1.02, null, null, "ASTM F2493 參考胎，E1337-19，40 mph，不灑水", "cfr-49-571-135-fmvss135", "S6.2.1（FMVSS 121 S6.1.7）", "full-text-original", T0, false, "與 NHTSA 公告當時的名目 0.90 差 13%（參考胎換代）。");
FRIC("fric-fmvss-wet", "FMVSS 121 指定濕試驗面", "pfc_f2493_e1337_19", 0.55, null, null, "同上，灑水", "cfr-49-571-121-fmvss121", "S5.3.6.1", "full-text-original", T0, false, "");
FRIC("fric-r78-high", "UN R78 高摩擦面", "pbc_r78", 0.9, null, null, "名目 PBC", "unece-r78-03-mlit", "Annex 3 §1.1", "full-text-original", T0, false, "");
FRIC("fric-r78-low", "UN R78 低摩擦面", "pbc_r78", 0.45, null, null, "PBC ≤ 0.45（上限）", "unece-r78-03-mlit", "Annex 3 §1.1", "full-text-original", T0, false, "上限值，不是名目值。");
FRIC("fric-sae-concrete-peak", "TRC 混凝土 skid pad，乾", "astm_peak_skid_pad", 0.93, null, null, "ASTM peak", SAE, "試驗場地描述", "full-text-original", T8, true, "slide 0.82（下一列）。");
FRIC("fric-sae-concrete-slide", "TRC 混凝土 skid pad，乾", "astm_slide_skid_pad", 0.82, null, null, "ASTM slide", SAE, "試驗場地描述", "full-text-original", T8, true, "");
FRIC("fric-sae-jennite-peak", "TRC 濕 Jennite（瀝青表面塗封層）", "astm_peak_skid_pad", null, 0.30, 0.34, "ASTM peak，濕", SAE, "試驗場地描述", "full-text-original", T0, false, "slide 0.15。");
FRIC("fric-altoona-dry-sn", "Altoona PTI 試驗跑道，乾", "skid_number", null, 70, 76, "skid number（輪胎滑移量測，單位 SN 不是 μ）", ALT, "§4.2 Stopping Distance Tests", "full-text-original", T8, true, "不可與 PFC、PBC 直接比。");
FRIC("fric-altoona-wet-sn", "Altoona PTI 試驗跑道，濕", "skid_number", null, 30, 36, "skid number", ALT, "§4.2 Stopping Distance Tests", "full-text-original", T8, true, "");

// ---------------------------------------------------------------------------------------------------------------------------
// 6. Turning geometry (G26) and dimensions. Three different radii; every row names which one.
// ---------------------------------------------------------------------------------------------------------------------------
const MAKER = (id, variant, group, value, source, locator, reading, extra = {}) => add({
  id, scope: { kind: "variant", id: variant, group }, quantity: "min_turn_radius_m", basis: extra.basis ?? "maker_undefined", role: "measured", value,
  ...(extra.calc ? { calc: extra.calc } : {}),
  spread: noSpread("廠商單一值"),
  conditions: extra.conditions ?? "製造商的「最小迴轉半徑」，頁面沒有定義是外側前輪輪跡還是車身最外點；換成後軸中心半徑要看讀法（下面 reading_a、reading_b 列）",
  source, locator, reading, accessed: extra.accessed ?? T0, rechecked: extra.rechecked ?? false, prior: "reference_only", note: extra.note ?? "",
});
MAKER("turn-rigid-hino500-t8a", "heavy_vehicle.rigid_truck", "Hino 500 底盤 GH8J-T8A-UGF", 10.8, "hino-tw-500-17t-chassis", "規格表「最小迴轉半徑」10,800 mm（單位列為 mm，頁面沒有定義）", "full-text-original", { note: "同頁其他底盤 K8A 8,000、P8A 9,400、M8A 8,700、R8A 9,900、T8G 10,800 mm；K8A、P8A 的全長列與迴轉半徑列數值相同，可能是欄位錯位，未判定。" });
MAKER("turn-bus-master-mb120nse", "bus.city", "成運 MB120NSE，2 門", 12, "master-mb120nse-12m2d-dm", "規格表「Turning Radius (m) 12」", "page-image", { note: "整數，沒有定義。" });
MAKER("turn-coach-rm360p", "bus.coach", "Hino RM 360P 大客車底盤（旁證，不是 bus.coach 型號）", 9.5, "hino-tw-rm360p-bus-chassis", "規格表「最小迴轉半徑」9,500 mm", "full-text-original");
MAKER("turn-tractor-hino700", "articulated_vehicle.semi_trailer", "Hino 700 牽引車（只是牽引車，沒有聯結後的值）", 5.9, "hino-tw-700-tractor", "規格表「最小迴轉半徑」5,900 mm，五個車型相同", "full-text-original", { note: "聯結後的最小迴轉半徑沒有出處；道路交通安全規則第 106 條第 6 款「聯結車不得迴轉」是行為規則，與能力無關。" });
MAKER("turn-sedan-altis-ucar", "car.sedan", "Corolla Altis（U-CAR 規格）", 5.2, "ucar-altis-spec", "規格表「迴轉半徑」5.2 m（GR Sport 5.4 m），沒有寫「最小」", "full-text-summariser", { note: "頁面表格排版難讀，對應是順序推得。" });
MAKER("turn-sedan-e210-autodata", "car.sedan", "Corolla XII (E210)（auto-data，全球版）", 5.2, AD_E210, "Dimensions 欄「Minimum turning circle (turning diameter)」10.4 至 10.8 m；半徑 = 直徑 / 2", "full-text-original", { basis: "maker_diameter_half", accessed: T8, rechecked: true, calc: { kind: "half", x: 10.4 }, conditions: "標籤明寫「最小迴轉圓（直徑）」；半徑 5.2 至 5.4 m；是外側輪跡或車身最外點仍沒有定義" });
MAKER("turn-ambulance-t6", "car.ambulance", "VW Transporter T6.1 Kombi L2H1（auto-data）", 6.6, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "Dimensions 欄「Minimum turning circle (turning diameter)」13.2 m；半徑 = 直徑 / 2", "full-text-original", { basis: "maker_diameter_half", accessed: T8, rechecked: true, calc: { kind: "half", x: 13.2 }, conditions: "標籤明寫「最小迴轉圓（直徑）」13.2 m；輪距頁面沒有列" });

const READ = (id, variant, group, value, lo, hi, calc, conditions, note) => add({
  id, scope: { kind: "variant", id: variant, group }, quantity: "min_turn_radius_m", basis: id.includes("-a-") ? "reading_a_rear_axle" : "reading_b_rear_axle",
  role: value === null ? "derived_range" : "derived", value, ...(lo !== null ? { lo, hi } : {}), calc,
  spread: noSpread("推導，依賴讀法假設"), conditions, source: "nlma-urban-road-design-code-115", locator: "圖 1.1 至 1.6 的 R、MIN 自洽檢查；公式見 G7 筆記 §4.1", reading: "page-image", accessed: T0, rechecked: false,
  prior: "reference_only", note,
});
READ("turn-a-rigid-hino500-t8a", "heavy_vehicle.rigid_truck", "讀法 A：R 是外側前輪輪跡，R_ra = √(R² − ℓ²) − t/2（ℓ 6.43、t 2.05 m）", 7.65, null, null, { kind: "radius_a", R: 10.8, l: 6.43, t: 2.05 }, "後軸中心半徑（G26 的量）", "G26 暫用 9.40 m；Hino 的轉向角約 0.70 rad，大於暫用 legacy 0.6 rad。");
READ("turn-b-rigid-hino500-t8a", "heavy_vehicle.rigid_truck", "讀法 B：R 是車身外角點，R_ra = √(R² − (ℓ + o_f)²) − W/2（前懸 1.28、W 2.5 m）", 6.31, null, null, { kind: "radius_b", R: 10.8, l: 6.43, of: 1.28, W: 2.5 }, "後軸中心半徑", "兩個讀法差 1.3 m。");
READ("turn-a-bus-master", "bus.city", "讀法 A（前輪距不在出處，假設 2.0 至 2.2 m）", null, 9.23, 9.33, { kind: "radius_a_range", R: 12, l: 6.1, t_lo: 2.0, t_hi: 2.2 }, "後軸中心半徑；輪距是 [assumption]", "G26 暫用 8.54 m。");
READ("turn-b-bus-master", "bus.city", "讀法 B（W 2.49 m）", 6.88, null, null, { kind: "radius_b", R: 12, l: 6.1, of: 2.73, W: 2.49 }, "後軸中心半徑", "兩個讀法落在暫用 8.54 m 兩邊（9.3 與 6.9），無法判定暫用值偏大或偏小。");
READ("turn-a-sedan-ucar", "car.sedan", "讀法 A（R 5.2 與 5.4 m，輪距 1.531 m，軸距 2.70 m）", null, 3.68, 3.91, { kind: "radius_a_range_R", R_lo: 5.2, R_hi: 5.4, l: 2.7, t: 1.531 }, "後軸中心半徑", "與 G26 暫用 3.95 m 同一量級。");

const DESIGN = [
  ["P", "小客車 P", 7.50, 4.94, 8.05, "全長 5.5、全寬 2.1、前懸 0.9、前軸距 3.3、後懸 1.3"],
  ["SU", "貨車 SU", 13.00, 9.04, 13.59, "9.0、2.5、1.2、6.0、1.8"],
  ["BUS", "大客車 BUS", 13.00, 8.09, 14.32, "12.2、2.5、2.1、7.6、2.5"],
  ["WB12", "中型半聯結車 WB12", 13.00, 7.17, 13.41, "15.0、2.5、1.2、3.9、1.8；中軸距 7.5，結軸 0.6"],
  ["WB15", "大型半聯結車 WB15", 14.00, 6.69, 14.37, "16.5、2.5、0.9、5.4、0.6；中軸距 9.0，結軸 0.6"],
  ["WB18", "全聯結車 WB18", 14.00, 7.21, 14.14, "20.0、2.5、0.6、3.0、1.0；中 6.1、軸結 1.2、結軸 1.7、後軸距 6.4"],
];
for (const [key, label, R, MIN, MAX, dims] of DESIGN) {
  add({
    id: `turn-design-${key.toLowerCase()}`,
    scope: { kind: "design_vehicle", id: key, group: label },
    quantity: "min_turn_radius_m", basis: "design_envelope_outer_front_wheel", role: "reference_statement", value: R,
    stats: { MIN_right_rear_inner: MIN, MAX_front_overhang_corner: MAX },
    spread: noSpread("設計車種的包絡，不是某輛車的能力"),
    conditions: `左前輪最小轉向半徑 R（外側前輪輪跡）；MIN ${MIN} m（右後輪內側輪跡）、MAX ${MAX} m（前懸外角軌跡）；適用設計速率小於 20 km/h 的轉向彎道、迴轉或槽化設計；表 1.1 尺寸（全長、全寬、前懸、前軸距、後懸，m）：${dims}`,
    source: "nlma-urban-road-design-code-115", locator: "第一章表 1.1 與圖 1.1 至 1.6（WB12 一頁依頁序判定為圖 1.4，沒看到圖名）", reading: "page-image", accessed: T0, rechecked: false,
    prior: "reference_only", note: key === "P" || key === "BUS" ? "P 與 BUS 的 MIN 與 R、軸距的自行車幾何自洽（輪距 1.80、2.46 m），其餘四個只讀了圖，沒有第二來源。" : "只讀了圖，沒有第二來源。",
  });
}
const DIM = (id, variant, quantity, value, source, locator, accessed, note) => add({
  id, scope: { kind: "variant", id: variant, group: variant }, quantity, basis: "dimension", role: "measured", value,
  spread: noSpread("單一型號"), conditions: "全球版型號的標示尺寸（第三方資料庫轉載）", source, locator, reading: "full-text-original", accessed, rechecked: accessed === T8, prior: "none", note,
});
DIM("dim-sedan-overhang-front", "car.sedan", "overhang_front_m", 0.935, AD_E210, "Dimensions 欄 Front overhang 935 mm", T8, "全球版 E210，長 4,630 與軸距 2,700 與台灣 Altis 相同；G26-D5 的對稱假設值 0.965 m，差 0.03 m。");
DIM("dim-sedan-overhang-rear", "car.sedan", "overhang_rear_m", 0.995, AD_E210, "Dimensions 欄 Rear overhang 995 mm", T8, "三者相加 4,630 mm。");
DIM("dim-suv-overhang-front", "car.suv", "overhang_front_m", 0.955, "autodata-corolla-cross-2024-hybrid", "Dimensions 欄 Front overhang 955 mm", T8, "2024 年式 hybrid；長 4,460、軸距 2,640 三者相加吻合。");
DIM("dim-suv-overhang-rear", "car.suv", "overhang_rear_m", 0.865, "autodata-corolla-cross-2024-hybrid", "Dimensions 欄 Rear overhang 865 mm", T8, "");

// ---------------------------------------------------------------------------------------------------------------------------
// 7. Unavailable: searched, nothing free and readable at a usable reading level. Value null; the reason is in `note`.
// ---------------------------------------------------------------------------------------------------------------------------
const NOT_FOUND = (id, scope, quantity, basis, searched, note) => add({
  id, scope, quantity, basis, role: "unavailable", value: null, spread: noSpread("沒有資料"),
  conditions: "查過但找不到免費且可讀到可用等級的出處", source: null, locator: null, reading: null, searched, accessed: T8, rechecked: false, prior: "none", note,
});
const S_BRAKE_BIKE = "2026-11-26 筆記：MDPI、IEEE、TRID、ScienceDirect 拒絕存取或無內容；T8（2026-12-09）：MDPI 與 DOAJ 頁面回傳 403，沒有重試也沒有改用偽裝瀏覽器；搜尋摘錄（SAE 2020-01-0876、TRID 1701901、2024 保加利亞會議論文）只有摘要句、沒有打開，不進登錄";
NOT_FOUND("na-brk-bicycle-measured", { kind: "class", id: "bicycle", group: "騎士達到的減速度" }, "max_decel_mps2", "rider_achieved", S_BRAKE_BIKE, "只有 16 CFR 1512 的法規下限（brk-bike-floor-cpsc）。N-001 bicycle 的 b 維持現值 3.1，標「無出處、待擬合覆蓋」。");
NOT_FOUND("na-brk-heavy-rigid-measured", { kind: "class", id: "heavy_vehicle", group: "單體大貨車、垃圾車、消防車、拖吊車" }, "max_decel_mps2", "v2s", "NHTSA 與 Altoona 之外的貨車試驗：2026-11-26 筆記與 T8 搜尋都沒找到可打開的實測；2023 Applied Sciences（MDPI）搜尋摘錄與 SAE 實測互相矛盾、拒絕存取，在查證前不用", "只有 FMVSS 121 與 R13 下限。N-001 heavy_vehicle 的 b 維持現值 4.0。聯結車的穩態值（brk-art-class）不能搬給單體卡車。");
NOT_FOUND("na-brk-coach-measured", { kind: "variant", id: "bus.coach", group: "長途客運" }, "max_decel_mps2", "v2s", "成運 DM 規格表（WABCO 四輪碟煞與 ABS，圖片讀）沒有減速度", "bus.coach 沒有任何實測。");
NOT_FOUND("na-brk-moto-scooter", { kind: "variant", id: "motorcycle.scooter", group: "速克達（含 CBS）" }, "max_decel_mps2", "rider_achieved", "Honda 或 SYM CBS 速克達濕路減速度：RACC 報告拒絕存取、KMUTNB 論文沒打開（2026-11-26）；T8 沒有新找到", "沒有速克達專用的有出處數值；brk-moto-* 混合各車型與騎士。");
NOT_FOUND("na-brk-car-wet-road", { kind: "class", id: "car", group: "一般濕路（非試驗場）能力" }, "max_decel_mps2", "v2s", "只有試驗場濕瀝青（PFC 0.85 至 0.88）；VTI 報告 980 的 SFT 0.65 至 0.70 是路面量，不是車輛減速度", "沒有一般道路濕路的車輛減速度實測。");
NOT_FOUND("na-mu-taiwan-road", { kind: "class", id: "all-vehicles", group: "台灣道路的輪胎摩擦係數" }, "surface_friction_reference", "pfc_e1337_40mph", "運研所標線防滑報告：T8 搜尋沒有找到可打開的運研所報告，只有臺大碩士論文（丘宜謙 2006、江東旭 2017、董皓 2024，BPN 與 DFT 對照）的摘要頁，沒打開全文；臺北市施工規範 02898 章只給 BPN 規格門檻（已在 environment 出處）；高公局 SN、IRI 區段檔與公路局、六都 PMS 抗滑紀錄需申請（暫緩，由使用者決定）", "BPN 是擺錘的能量損失讀數，不是輪胎摩擦係數。台灣現場輪胎摩擦沒有免費出處；現行 SURFACE_MU（乾 1.0、濕 0.72）維持 legacy。");
NOT_FOUND("na-mu-concrete-porous-pavers", { kind: "class", id: "surface", group: "水泥混凝土、透水瀝青、鋪磚、標線、鋼蓋的輪胎摩擦" }, "surface_friction_reference", "pfc_e1337_40mph", "與 environment 筆記第五節相同的缺口；T8 沒有新增", "只有 SAE 的混凝土 skid pad（乾 peak 0.93、slide 0.82），那是試驗場，不是道路。");
NOT_FOUND("na-turn-moto-bike-artic", { kind: "class", id: "motorcycle", group: "機車、自行車、聯結車（含拖車）的最小迴轉半徑" }, "min_turn_radius_m", "maker_undefined", "TVBS 規格表沒有迴轉半徑欄；自行車沒有；聯結車只有牽引車（turn-tractor-hino700）", "沒有。");
NOT_FOUND("na-overhang-moto-others", { kind: "class", id: "motorcycle", group: "機車全部、taxi、van、light_truck、police 的前後懸" }, "overhang_front_m", "dimension", "TVBS 兩份規格表沒有前後懸；Luxgen S5 auto-data 頁面長 4,690 mm 加總差 1,970 mm，分配不明；其餘 2026-11-26 筆記說這次沒有找，T8 也沒有補", "沒有。G26-D5 的對稱假設（機車 0.275 m）沒有出處。");

// Unavailable cells of the N-001 table (no source at all for that class and quantity).
NOT_FOUND("na-cell-bicycle-s0", { kind: "class", id: "bicycle", group: "N-001 bicycle s0" }, "standstill_gap_m", "observed_stopped_pair_gap", "清奈資料（agrawal-2026）沒有自行車類別；其他停止間距來源只讀到搜尋摘錄（SAE 2016-01-1466 空拍調查、NGSIM 舊研究），SAE 付費、uidaho 回傳 403，不進登錄", "N-001 bicycle 的 s0 維持現值 0.8，標「無出處、待擬合覆蓋」。");
NOT_FOUND("na-cell-bus-s0", { kind: "class", id: "bus", group: "N-001 bus s0" }, "standstill_gap_m", "observed_stopped_pair_gap", "清奈 HCV（n = 11）混合公車與貨車，不能指派給 bus", "N-001 bus 的 s0 維持現值 2.5。");
NOT_FOUND("na-cell-articulated-s0", { kind: "class", id: "articulated_vehicle", group: "N-001 articulated s0" }, "standstill_gap_m", "observed_stopped_pair_gap", "清奈資料沒有聯結車類別；HCV n = 11 混合", "N-001 articulated 的 s0 維持現值 3.0。");
NOT_FOUND("na-cell-heavy-a", { kind: "class", id: "heavy_vehicle", group: "N-001 heavy_vehicle a" }, "acceleration_mps2", "mean_0_to_v_full_throttle", "T8 搜尋：NCHRP 與 FHWA 的卡車加速度沒有找到可打開的原文；SAE 2012-01-0597、2019-01-0411、700664 付費；Ozkul 與 Washburn 2015 只讀到標題與摘要摘錄；唯一可讀的 3.5 ft/s² 是重載聯結車等級的無出處教學網頁", "N-001 heavy_vehicle 的 a 維持現值 1.3。acc-art-freight-curriculum 不能搬給單體卡車。");

// Fleet-wide spread: the cells that have no multi-vehicle spread. Repeats of one vehicle are not a fleet distribution.
const FLEET_QUANTITIES = [
  ["max_decel_mps2", "最大煞車", ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"], "NHTSA 只有分組平均距離；機車是騎士之間的變異（車型混合）；公車與聯結車各一輛；其餘沒有。車款分布（Consumer Reports、Car & Driver、Euro NCAP）是會員制或沒打開；NHTSA 資料庫與 SAE 1999-01-1287、Woods 2001 拒絕存取（2026-11-26）"],
  ["acceleration_mps2", "最大加速度", ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"], "car 的三個型號與 bus 的一輛車不是車隊分布；號誌進口道平均（Ramireddy）每格是 40 次行駛的平均，沒有個別車輛 SD；沒有其他"],
  ["standstill_gap_m", "靜止間距", ["heavy_vehicle"], "清奈資料只有 car 與 TW 有足夠 n；HCV n = 11、LCV n = 19，作者不估計分布"],
];
for (const [quantity, label, classes, searched] of FLEET_QUANTITIES) {
  for (const cls of classes) {
    NOT_FOUND(`na-fleet-${quantity.replace(/_mps2|_m$/, "")}-${cls}`, { kind: "class", id: cls, group: `${label}的車隊個體間分布` }, quantity, "fleet_spread", searched, "車隊個體間分布沒有出處；不編。先驗寬度由擬合或 D6 的保守預設決定，並標「無出處」。");
  }
}
