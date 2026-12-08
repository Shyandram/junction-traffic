// Motorcycle variants. Dimensions, mass and power come from one representative Taiwan model per variant (a spec page
// each); everything else the single-track model needs has no fetched source and is `unavailable`, never borrowed from
// another variant. The engine's two-wheeler presets include the rider (the scooter's 230 kg, 2.1 m is also more than 10% off
// the sourced 102 kg, 1.8 m), so their values are dropped with the old number kept in the note; only the friction
// function's default tyre pressure stays legacy. Why each model was chosen: notes/two-wheelers.md.
import { CLASSES } from "../classes.js";
import { unavailable, vehicleLegacy } from "../legacy-entries.js";
import { MODELS } from "../models.js";
import { FIELDS } from "../../schema.js";
import { LEGACY } from "../legacy.js";

const modelById = new Map(MODELS.map(model => [model.id, model]));
export const requiredFields = classId => [...new Set(CLASSES.find(cls => cls.id === classId).models.flatMap(ref => modelById.get(ref.model).requires))];

const PS_TO_W = 735.49875; // one metric horsepower in watts
const rec = (key, value, source, status, note) => ({ value, unit: FIELDS[key].unit, source, status, note });
export const measured = (key, value, source, note) => rec(key, value, source, "measured", note);
export const derived = (key, value, source, note) => rec(key, value, source, "derived", note);
const watts = ps => Math.round(ps * PS_TO_W);

export const NO_SOURCE = "此型號沒有查到出處；物理層不從別的型號借值，編譯後是 NaN";
const NO_BODY_DATA = "沒有取得這個車型的重心與慣量實測表：搜尋只找到量法標準（ISO 9129 質量慣量、ISO 9130 重心）與車輛慣量研究的名稱，沒有打開任何一份有各車款數值的表";
const NO_CRUSH_DATA = "沒有取得機車壓潰剛度表：SAE 2002-01-0551（17 次 Kawasaki 機車撞擊試驗）是付費文件、沒有打開；IMechE 期刊 JAUTO1069（14 款機車與速克達 43 次壁障試驗，能量對軸距縮短的迴歸）只在搜尋結果的摘要文字中看到、沒有打開摘要頁，作者預印本的 PDF（flore.unifi.it）回傳 HTTP 403；沒有一份給出本引擎用的 A、B 係數";
const NO_TYRE_DATA = "沒有取得輪胎側偏剛度、懸吊或煞車分配的量測或原廠值";
const PAYLOAD_WHY = "引擎的機車質量含騎士（230 kg）；沒有出處說明模擬時載重取多少，騎士的質量在 rider 類別";

const WHY = {
  cg_from_front_axle_m: NO_BODY_DATA, cg_height_m: NO_BODY_DATA, inertia_yaw_kgm2: NO_BODY_DATA,
  payload_kg: PAYLOAD_WHY,
};
const reasonFor = key => {
  if (WHY[key]) return WHY[key];
  if (key.startsWith("crush_")) return NO_CRUSH_DATA;
  if (/^(cornering|max_steer|steer_rate|brake_front|rolling|power|cda|pitch)/.test(key)) return NO_TYRE_DATA;
  return NO_SOURCE;
};

// A sourced value replaces a legacy one: keep the old number, and say which engine it came from.
function replaced(old, entry) {
  if (!old || old.status !== "legacy") return entry;
  return { ...entry, note: `${entry.note}；legacy: ${old.value}（${old.source}：${old.note}）` };
}

// Every engine two-wheeler preset describes a bike with its rider (the preset mass includes the rider; CG, inertia, crush,
// power and drag follow). The library's two-wheeler values are the vehicle alone, the rider being a separate class, so
// no preset value may stand in for one: each becomes `unavailable` with the old number kept ("含騎士"). When a sourced mass
// or length also differs from the preset by more than 10%, the note says so. Tyre pressure is the friction functions'
// default argument, not a per-vehicle preset, so it stays legacy.
function retire(key, old, preset, own) {
  if (old.source === "legacy-weather_surface") return old;
  const from = `legacy: ${old.value}，含騎士（${old.source}：${old.note}）`;
  const rider = `引擎預設 ${preset.type}（質量 ${preset.mass} kg 含騎士、全長 ${preset.length} m）描述車加騎士，參數庫的二輪車值不含騎士，所以不沿用`;
  const off = [];
  const mass = own.curb_mass_kg?.value, length = own.length_m?.value;
  if (typeof mass === "number" && Math.abs(mass - preset.mass) / preset.mass > 0.1) off.push(`車重 ${mass} kg 與預設 ${preset.mass} kg 相差超過 10%`);
  if (typeof length === "number" && Math.abs(length - preset.length) / preset.length > 0.1) off.push(`全長 ${length} m 與預設 ${preset.length} m 相差超過 10%`);
  return unavailable(key, `${from}；${rider}${off.length ? `；另外${off.join("、")}` : ""}；${reasonFor(key)}`);
}

export function twoWheeler({ id, cls, label, template, note, legacy, preset, values }) {
  const physical = {};
  for (const key of requiredFields(cls)) physical[key] = legacy?.[key] ?? unavailable(key, reasonFor(key));
  for (const [key, entry] of Object.entries(values)) physical[key] = replaced(legacy?.[key], entry);
  if (legacy) {
    const row = LEGACY.physics_vehicle.types[preset].values;
    for (const [key, entry] of Object.entries(physical)) {
      if (entry.status === "legacy") physical[key] = retire(key, entry, { type: preset, mass: row.mass, length: row.length }, physical);
    }
  }
  return { id, class: cls, label, render: { template }, note, physical };
}

const DIJUE = "tvbs-2025-03-sym-shex-dijue-spec";
const EZZY = "tvbs-2026-04-gogoro-ezzy-spec";
const WOLF = "zhwiki-sym-wolf-125";
const HONDA = "hondanews-2024-cbr650r-spec";
const MCCOM = "motorcyclecom-2024-cbr650r-abs";
const IN = 0.0254, LB = 0.45359237;
const inches = x => Number((x * IN).toFixed(4));

export const VARIANTS = [
  twoWheeler({
    id: "motorcycle.scooter", cls: "motorcycle", label: "速克達（預設）", template: "scooter", preset: "motorcycle",
    legacy: vehicleLegacy({ corridor: "motorcycle", sandbox: "motorcycle", physics: "motorcycle", damage: "motorcycle", render: "motorcycle", lean: true }),
    note: "預設型號。代表車款：SYM 全新迪爵 125（碟煞、CBS 版）。2025 年全年掛牌 58,195 輛，居台灣機車第一（tvbs-2026-01-motorcycle-top20 與 ucar-2026-01-motorcycle-top10 一致）。規格取 TVBS 2025-03-19 報導表中的全新迪爵欄（第二手，未指名原廠頁面）。質量是整備質量，不含騎士。同一車款 2026 年式的座高與車重在另一篇報導不同，見 notes/two-wheelers.md。",
    values: {
      length_m: measured("length_m", 1.8, DIJUE, "規格表全新迪爵欄的全長 1,800 mm"),
      width_m: measured("width_m", 0.7, DIJUE, "規格表全寬 700 mm"),
      height_m: measured("height_m", 1.09, DIJUE, "規格表全高 1,090 mm"),
      wheelbase_m: measured("wheelbase_m", 1.25, DIJUE, "規格表軸距 1,250 mm"),
      curb_mass_kg: measured("curb_mass_kg", 102, DIJUE, "規格表整備質量 102 kg，不含騎士（整備質量是否含油，表中沒有說明）"),
      power_w: derived("power_w", watts(9.6), DIJUE, `規格表最大馬力 9.6 ps／7,000 rpm × 735.49875 W/ps = ${watts(9.6)} W`),
      seat_height_m: measured("seat_height_m", 0.75, DIJUE, "規格表座墊高 750 mm"),
    },
  }),
  twoWheeler({
    id: "motorcycle.e_scooter", cls: "motorcycle", label: "電動速克達", template: "e_scooter",
    note: "代表車款：Gogoro EZZY（綠牌，單電池）。2025 年電動機車累計掛牌 8,706 輛，是 TVBS 表內累計第一（tvbs-2026-01-electric-motorcycle-dec；表只列前 10 名）。規格取 TVBS 2026-04-20 報導；質量是含電池的約 87 kg，馬力是「採 2.5kW 輪轂馬達設定」的馬達額定，不是尖峰輸出。EZZY 500（白牌、5.5 kW、含電池 102 kg）是另一個型號，不在此。",
    values: {
      length_m: measured("length_m", 1.827, EZZY, "報導規格 1,827 mm（Ezzy 區段）"),
      width_m: measured("width_m", 0.685, EZZY, "報導規格 685 mm"),
      height_m: measured("height_m", 1.23, EZZY, "報導規格 1,230 mm"),
      wheelbase_m: measured("wheelbase_m", 1.34, EZZY, "報導規格軸距 1,340 mm"),
      curb_mass_kg: measured("curb_mass_kg", 87, EZZY, "報導寫含電池約 87 kg，不含騎士；另一篇（tvbs-2025-06-gogoro-ezzy-launch）寫車身 77 kg 不含電池，差 10 kg 相當於一顆電池"),
      power_w: measured("power_w", 2500, EZZY, "報導寫「採 2.5kW 輪轂馬達設定」，取為馬達額定功率 2,500 W；沒有尖峰功率"),
      seat_height_m: measured("seat_height_m", 0.745, "tvbs-2025-06-gogoro-ezzy-launch", "報導寫 74.5 公分座高"),
    },
  }),
  twoWheeler({
    id: "motorcycle.underbone", cls: "motorcycle", label: "檔車（打檔街車）", template: "underbone",
    note: "代表車款：SYM 野狼 125（噴射版）。依據很弱：沒有找到檔車銷量統計，只有維基百科頁說它 1974 年至今仍生產、現行商用主要是中華郵政郵差，頁面稱它是「1970年代小排氣量打檔街車的代表」（zhwiki-sym-wolf-125，頁面帶「疑似由大量愛好者內容組成」標籤）。頁面沒有用 underbone 這個詞；把打檔街車對應到 underbone 型號是本庫的解讀。頁面只給一組尺寸，沒有分世代；車重噴射版為 123 到 130 kg 的範圍，取中點。",
    values: {
      length_m: measured("length_m", 1.89, WOLF, "頁面規格全長 1890 mm"),
      width_m: measured("width_m", 0.774, WOLF, "頁面規格全寬 774 mm"),
      height_m: measured("height_m", 1.06, WOLF, "頁面規格全高 1060 mm"),
      wheelbase_m: measured("wheelbase_m", 1.22, WOLF, "頁面規格軸距 1220 mm"),
      curb_mass_kg: derived("curb_mass_kg", 126.5, WOLF, "頁面寫噴射版車重 123 到 130 kg，取平均 (123 + 130) ÷ 2 = 126.5 kg；範圍可能來自不同年份與煞車配置，頁面沒有說明含不含油"),
      power_w: derived("power_w", watts(10.0), WOLF, `資訊框最大馬力 10.0 ps／8500 r.p.m. × 735.49875 W/ps = ${watts(10.0)} W`),
      seat_height_m: measured("seat_height_m", 0.768, WOLF, "頁面規格座高 768 mm"),
    },
  }),
  twoWheeler({
    id: "motorcycle.heavy", cls: "motorcycle", label: "大型重型機車", template: "heavy_motorcycle",
    note: "代表車款：Honda CBR650R（2024 年式，美規）。依據弱：TVBS 2025 年 12 月大型重機表的累計欄中，CBR650R 為表內最高（746 輛；累計欄沒有標年份，且只含 12 月前十名），其次 CB650R 721、CB350 692（tvbs-2026-01-heavy-motorcycle-dec）。規格是美國市場：軸距、座高、質量取 Honda 美國新聞稿，全長、全寬、全高取 motorcycle.com 規格頁；台灣販售車的規格未取得。Honda 的 Curb Weight 466 lbs 與 motorcycle.com 的 wet weight 相同，應含燃油。功率未取得。",
    values: {
      length_m: measured("length_m", inches(83.8), MCCOM, "規格頁全長 83.8 in × 0.0254 = 2.1285 m（美規）"),
      width_m: measured("width_m", inches(29.5), MCCOM, "規格頁全寬 29.5 in × 0.0254 = 0.7493 m"),
      height_m: measured("height_m", inches(45.1), MCCOM, "規格頁全高 45.1 in × 0.0254 = 1.1455 m"),
      wheelbase_m: measured("wheelbase_m", inches(57.0), HONDA, "Honda 美國規格軸距 57.0 in × 0.0254 = 1.4478 m；motorcycle.com 同為 57 in"),
      curb_mass_kg: measured("curb_mass_kg", Number((466 * LB).toFixed(1)), HONDA, "Honda 美國規格 Curb Weight 466 lbs × 0.45359237 = 211.4 kg；含燃油（同值在 motorcycle.com 是 wet weight），不含騎士"),
      seat_height_m: measured("seat_height_m", inches(31.9), HONDA, "Honda 美國規格座高 31.9 in × 0.0254 = 0.8103 m"),
    },
  }),
];
