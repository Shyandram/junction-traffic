// Bus variants. bus.city is the 成運 MB120NSE 12 m 2-door low-floor electric city bus (maker's DM: size, wheelbase, overhangs,
// curb and gross mass, motor power). Taiwan's engine `bus` preset (12,500 kg, 12 m) is within 10% of it, so the engine's
// chassis block stays as legacy (R13). bus.coach has only a dimension sheet (no curb mass), so nothing from an engine
// preset is kept. Why these models: notes/heavy.md.
import { vehicleLegacy } from "../legacy-entries.js";
import { CG_WHY, derived, frontGeometryUnavailable, makeVariant, measured, requiredFor } from "./heavy-common.js";

const REQUIRED = requiredFor("bus");
const BUS_LEGACY = vehicleLegacy({ corridor: "bus", physics: "bus", damage: "bus", render: "bus", frontGeometry: true });
const NO_SOURCE = "此型號沒有查到這個量的出處；物理層不從別的型號借值，編譯後是 NaN";
const DM = "master-mb120nse-12m2d-dm";

const CITY_GVW = 16300;
const CITY_CURB = 12700;

export const VARIANTS = [
  makeVariant({
    id: "bus.city", cls: "bus", label: "市區公車（預設）", template: "city_bus", legacy: BUS_LEGACY, preset: "bus", required: REQUIRED, fill: NO_SOURCE,
    note: "代表型號：成運汽車 MB120NSE 12 米 2 門低地板純電市區巴士（左駕）。先說明：交通部掛牌統計下電動巴士廠商市占第一的華德動能（25%）的 12 米車規格沒有找到（只找到 10 米 RAC-700 的第二手報導 ucar-2021-hwader-rac700，不是 12 米），所以本型號取市占第二的成運汽車（19%）（ctee-2025-12-electric-bus-share；該文只給百分比，與 technews-hwader-production-line 的華德約 15% 不一致，兩者定義不同）。這是依規則 R16 取市占第二，不是最大宗；沒有找到市區公車車款銷量或電動公車占市區公車的比例，用電動車代表市區公車也沒有統計支持。"
      + "規格以成運 DM 為準（尺寸、軸距、前後懸、空車重、總重、馬達功率讀自影像 PDF），官網頁（master-ebus-models-page）同一型號列 12,160 × 2,500 mm，與 DM 的 11,980 × 2,490 mm 不同，DM 自己的前懸 + 軸距 + 後懸又是 12,130 mm，見 notes/heavy.md 的衝突表；同廠 3 門型 DM（master-mb120nse-12m3d-dm）的尺寸與官網一致，所以只有 2 門型 DM 與官網不同。尺寸上限對照 tw-road-traffic-safety-rules 第 38 條（上限，不是車款值）。"
      + "R13：引擎的 bus 預設（12,500 kg、12 m）與 DM（12,700 kg、11.98 m）都在 10% 以內，所以底盤、懸吊、壓潰係數仍沿用引擎值並標 legacy（這些是引擎的代表值，不是這輛車的實測）；被取代的尺寸、質量、功率留舊值在各筆 note。",
    values: {
      length_m: measured("length_m", 11.98, DM, "DM 車輛尺寸 11,980 × 2,490 × 3,280 mm 的長；官網頁（master-ebus-models-page）同型號為 12,160 mm；DM 前懸 + 軸距 + 後懸 = 12,130 mm"),
      width_m: measured("width_m", 2.49, DM, "DM 2,490 mm；官網頁 2,500 mm；道路交通安全規則第 38 條上限 2.5 m"),
      height_m: measured("height_m", 3.28, DM, "DM 3,280 mm；官網頁同值；新型式大客車高度上限 3.5 m（第 38 條）"),
      wheelbase_m: measured("wheelbase_m", 6.1, DM, "DM 軸距 6,100 mm；官網頁同值；引擎預設 bus 也是 6.1 m"),
      overhang_front_m: measured("overhang_front_m", 2.73, DM, "DM Front / Rear Overhang 2,730 / 3,300 mm 的前懸"),
      overhang_rear_m: measured("overhang_rear_m", 3.3, DM, "DM 後懸 3,300 mm；佔軸距 54%，在第 38 條客車後懸上限（軸距 60%）內；第 37 條的後懸定義不含保險桿，DM 沒有說明這個 3,300 mm 含不含保險桿"),
      curb_mass_kg: measured("curb_mass_kg", CITY_CURB, DM, "DM Curb Weight 12,700 kg；規格表沒有說明是否含駕駛、電池與冷媒"),
      payload_kg: derived("payload_kg", CITY_GVW - CITY_CURB, DM, `DM Gross Weight ${CITY_GVW} kg − Curb Weight ${CITY_CURB} kg = ${CITY_GVW - CITY_CURB} kg；DM 沒有說明總重所含的乘客數與每人重量（座位 29 + 2 折疊椅、立位 27）；額定上限（總重−自重），非代表載重；沙盒不加入（R28）`),
      power_w: measured("power_w", 250000, DM, "DM 馬達最大輸出 250 kW（德國 ZF AVE-130 輪邊馬達）；官網頁同為 250 kW"),
      ...frontGeometryUnavailable(),
    },
  }),
  makeVariant({
    id: "bus.coach", cls: "bus", label: "遊覽車", template: "coach", required: REQUIRED, fill: NO_SOURCE,
    note: "代表型號：沒有選定。組成表把遊覽車（114 年底營業遊覽車 13,846 輛，占大客車 46.7%，thb-2025-yearbook-table26-bus-truck）對應到本型號，所以它必須代表遊覽車；但沒有取得任何一款台灣遊覽車整車的規格：Hino RM 360P 與 RN8J 的頁面只有底盤（hino-tw-rm360p-bus-chassis、hino-tw-rn8j-bus-chassis，全高 1,625 至 1,770 mm 是底盤高，空車重是底盤車自重），車身由車體廠打造；程達車體（Gen-Chen）等車體廠的整車規格沒有找到；沒有遊覽車的車款或廠牌銷量。依規則（代表車款要有出處、取不到規格就 unavailable），全部 unavailable，不用電動城際巴士替代。"
      + "候選（未採用，也不新增型號）：成運 12 米長途城際巴士（1 門、純電，master-12m-intercity-sheet：12,150 × 2,500 × 3,490 mm、軸距 6,100 mm、核定總重 18,500 kg、450 kW）是一個不同的車隊區隔（電動公路客運），不是遊覽車；記在 notes/heavy.md 供日後新增型號時參考。",
    values: frontGeometryUnavailable(),
  }),
];

// The engine's centre of gravity and yaw inertia stay on the city bus (a close preset) but nothing measured backs them;
// the coach has none. Either way the entry says why no measured value replaced it.
for (const variant of VARIANTS) {
  for (const key of ["cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2"]) variant.physical[key].note += `；沒有大型車實測可取代：${CG_WHY}`;
}
