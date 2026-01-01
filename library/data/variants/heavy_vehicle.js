// Heavy-vehicle variants. heavy_vehicle.rigid_truck is the Hino 500 17 t gull-wing box truck (complete vehicle: Hino Taiwan's
// bodied-vehicle page for size and finished weight, its chassis page for overhangs, track and power). The engine `truck`
// preset (9,000 kg, 8.5 m) is more than 10% shorter, so no engine chassis value is kept as is (R13). Garbage truck, fire engine
// and tow truck have no spec page for a complete vehicle, so every field is unavailable. Why: notes/heavy.md.
import { vehicleLegacy } from "../legacy-entries.js";
import { CG_WHY, derived, frontGeometryUnavailable, makeVariant, measured, requiredFor, watts } from "./heavy-common.js";

const REQUIRED = requiredFor("heavy_vehicle");
const TRUCK_LEGACY = vehicleLegacy({ corridor: "heavy_vehicle", sandbox: "heavy_vehicle", physics: "truck", damage: "truck", render: "heavy_vehicle", frontGeometry: true });
const GULL = "hino-tw-500-17t-gullwing";
const CHASSIS = "hino-tw-500-17t-chassis";

const NO_SOURCE = "此型號沒有查到這個量的出處；物理層不從別的型號借值，編譯後是 NaN";
const BODY_WHY = "特種車的車身（垃圾壓縮箱、消防水箱與泵、拖吊板）由車體廠依採購規格打造，底盤頁只有底盤車的尺寸與自重，沒有取得任何一款整車的完整規格；採購規格（搜尋摘要稱消防署 50 公尺雲梯車參考規格的尺寸與重量欄留空由機關填寫，PDF 沒有打開）寫的是需求，不是車輛實測；道路交通安全規則第 38 條只給上限（消防車 15 m、2.6 m、4.2 m、40 t），不當作車款數值";
const GVW = 17000, CURB = 9580, LENGTH = 11.105, WHEELBASE = 6.43, FRONT = 1.28;

function empty({ id, label, template, note }) {
  return makeVariant({ id, cls: "heavy_vehicle", label, template, note, required: REQUIRED, fill: `${NO_SOURCE}；${BODY_WHY}`, values: frontGeometryUnavailable() });
}

export const VARIANTS = [
  makeVariant({
    id: "heavy_vehicle.rigid_truck", cls: "heavy_vehicle", label: "單體大貨車（預設）", template: "rigid_truck", legacy: TRUCK_LEGACY, preset: "truck", required: REQUIRED, fill: NO_SOURCE,
    note: "代表型號：Hino 500 系 17 噸鋁合金波浪鷗翼貨車（GH8JT8A-UGF，鋼板懸吊、手排 6 檔，4x2）。依據：和泰商用車在 2025 年 3.49 噸以上商用車市場登錄 6,611 輛、市占 37.6%、連續五年第一（ucar-2026-01-hotai-outlook；報導歸給和泰商用車，沒有明說是 Hino 一個品牌）；大貨車登記 176,540 輛（thb-2025-yearbook-table26-bus-truck）。ucar 同篇報導說 2026 年「主力 5 噸車需求持續」，即和泰商用車的主力是 5 噸級；但 Hino 300 系 5 噸車（車輛總重 5,000 kg、底盤全長 4.67 至 5.97 m，hino-tw-300-5t）依道路交通安全規則第 3 條（大貨車：總重逾 5,000 kg，或逾 3,500 至 5,000 kg 且全長逾 6 m）多半不是大貨車（是小貨車，屬 car.light_truck 一類），所以本型號不取 5 噸級，而取確屬大貨車的 17 噸級。沒有找到車款或噸位銷量排名，選這一款是因為它是 Hino 目錄中唯一有整車尺寸與完成車重的大貨車頁面（其他 500 系頁面只有底盤），不是銷量證據，依據強度弱。"
      + "整車值取鷗翼頁，前懸、輪距、功率取同一底盤型號（GH8J-T8A-UGF）的底盤頁；底盤頁的 5,715 kg 是底盤車自重，不當作整車空車重。"
      + "R13：引擎的 truck 預設（9,000 kg、8.5 m）全長比本型號（11.105 m）短 23%，所以引擎值不整組沿用：側偏剛度與俯仰、側傾剛度與阻尼依質量比縮放（derived，仍是引擎值縮放不是實測），風阻依迎風面積縮放，其餘（轉向、煞車分配、滾動阻力、壓潰係數、重心高與偏航慣量）unavailable，舊值與算法在各筆 note；只有胎壓 230 kPa 仍是 legacy（摩擦函式的預設引數）。"
      + "尺寸與總重上限對照 tw-road-traffic-safety-rules 第 38 條（上限，不是車款值）。子專案 2 修正 R7 後，力學引擎對 heavy_vehicle 使用 truck 預設（見 library/notes/legacy.md 第四節）。",
    values: {
      length_m: measured("length_m", LENGTH, GULL, "鷗翼完成車全長 11,105 mm（波浪鷗翼廂、鋼板懸吊欄）；第 38 條大貨車上限 12 m"),
      width_m: measured("width_m", 2.5, GULL, "完成車全寬 2,500 mm；等於第 38 條全寬上限；底盤頁全寬 2,490 mm"),
      height_m: measured("height_m", 3.75, GULL, "完成車全高 3,750 mm；第 38 條其餘大型車上限 3.8 m；底盤頁全高 2,740 mm 是無車廂的底盤"),
      wheelbase_m: measured("wheelbase_m", WHEELBASE, GULL, "完成車軸距 6,430 mm；底盤頁 GH8J-T8A-UGF 同值"),
      overhang_front_m: measured("overhang_front_m", FRONT, CHASSIS, "底盤頁前懸 1,280 mm；整車頁沒有前懸，假設裝車廂不改變駕駛室前端"),
      overhang_rear_m: derived("overhang_rear_m", Number((LENGTH - WHEELBASE - FRONT).toFixed(3)), GULL, `完成車全長 ${LENGTH} m − 軸距 ${WHEELBASE} m − 前懸 ${FRONT} m = ${(LENGTH - WHEELBASE - FRONT).toFixed(3)} m，是最後軸中心到車尾（含尾門與保險桿）的距離（整車全長 11,105 mm 比底盤頁全長 10,450 mm 多 655 mm，頁面沒說多的是車廂、尾門或保險桿；底盤頁自己的前懸 + 軸距 + 後懸 = 10,385 mm，與底盤全長也差 65 mm）；道路交通安全規則第 37 條的「後懸」是最後軸中心到車尾、但保險桿不計在內，第 37 條的車長則含前保險桿到車尾最末端，所以這個值含保險桿，比規則的後懸大；保險桿深度頁面沒有給，無法扣除，所以 52.8% 軸距只是規則後懸占比的上限，不能和第 38 條貨車 50% 上限直接比較；頁面也沒有附圖可核對`),
      track_m: derived("track_m", Number(((2.05 + 1.835) / 2).toFixed(4)), CHASSIS, "底盤頁輪距前 2,050 mm 與後 1,835 mm 的平均"),
      curb_mass_kg: measured("curb_mass_kg", CURB, GULL, "鷗翼完成車重量（約）9,580 kg；頁面沒有說明含不含燃油與駕駛"),
      payload_kg: derived("payload_kg", GVW - CURB, GULL, `車輛總重 ${GVW} kg − 完成車重量 ${CURB} kg = ${GVW - CURB} kg；是總重扣自重的上限，頁面沒有另列額定載重；額定上限（總重−自重），非代表載重；沙盒不加入（R28）`),
      power_w: derived("power_w", watts(280), CHASSIS, "底盤頁最大淨馬力 280 ps（J08E-WS）× 735.49875 W/ps"),
      ...frontGeometryUnavailable(),
    },
  }),
  empty({
    id: "heavy_vehicle.garbage_truck", label: "垃圾車", template: "garbage_truck",
    note: "代表型號：沒有選定。唯一的統計是全國垃圾車約 5,500 輛（nownews-2024-09-garbage-trucks-5500，報導背景數字）；車款分布與規格都沒有取得：搜尋找到的壓縮車規格是中國廠商目錄與菲律賓經銷商，不是台灣型錄；Hino、Isuzu 台灣頁面只有貨車底盤。依規則（代表車款須來自台灣市場出處）不用不相干的規格替代，全部 unavailable。",
  }),
  empty({
    id: "heavy_vehicle.fire_engine", label: "消防車", template: "fire_engine",
    note: "代表型號：沒有選定。消防署的消防車參考規格（臺北市法規資料庫轉載）只讀到搜尋摘要（雲梯車的尺寸與重量欄留空由機關填寫），PDF 本文打不開（HTTP 404 或被擋）；全國消防車數量沒有取得（沒有取得全國或地方的可引用數字）；道路交通安全規則第 38 條為消防車另訂上限（全長 15 m、全寬 2.6 m、全高 4.2 m、總重 40 t），只當測試界線。全部 unavailable。",
  }),
  empty({
    id: "heavy_vehicle.tow_truck", label: "拖吊車", template: "tow_truck",
    note: "代表型號：沒有選定。沒有找到台灣拖吊車的車款統計或整車規格（搜尋只找到 Isuzu N 系列與 FVR 的底盤規格表，裝拖吊板後的尺寸與總重要依交通部核定）；公路局年報的特種車合計 75,416 輛不分車種。全部 unavailable。",
  }),
];

// Centre of gravity and inertia have no measured source for large vehicles: the entries carry that reason.
for (const variant of VARIANTS) {
  for (const key of ["cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2"]) {
    const entry = variant.physical[key];
    if (entry.status === "unavailable") entry.note += `；${CG_WHY}`;
  }
}
