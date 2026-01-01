// Passenger-car and light-commercial variants. Dimensions, mass and power come from the spec page of one representative
// Taiwan model per variant; centre of gravity and inertia are scaled from NHTSA measured vehicles; front crush stiffness
// is the CRASH default coefficient class chosen by wheelbase, as tabulated in Batista 2005 Table 2 (the paper's own label:
// "published CRASH coefficients recalculated to car class default width"; it does not name the original table), except car.sedan,
// the engine's car, whose front A and B are fitted to the repo's NHTSA NCAP tests (sedanFrontCrush). A field
// with no source stays `legacy` (sedan, van: the engine value, unchanged) or becomes `unavailable` (the other variants).
// R13: compile never borrows a physical value across variants, so an unavailable field is NaN and an engine falls back to
// its own class legacy value, never to car.sedan's. Why each model was chosen: notes/cars.md.
import { CLASSES } from "../classes.js";
import { unavailable, vehicleLegacy } from "../legacy-entries.js";
import { MODELS } from "../models.js";
import { FIELDS } from "../../schema.js";
import { LEGACY } from "../legacy.js";
import { NHTSA, crashDefaultClass, meanNormalised } from "./car-reference.js";

const modelById = new Map(MODELS.map(model => [model.id, model]));
// Every field the car class's models read; each variant must carry one entry for each.
const REQUIRED = [...new Set(CLASSES.find(cls => cls.id === "car").models.flatMap(ref => modelById.get(ref.model).requires))];

const PS_TO_W = 735.49875; // one metric horsepower in watts
const HEYDINGER = "heydinger-1999-sae-1999-01-1336";
const BATISTA = "batista-2005-crash-coefficients";
const rec = (key, value, source, status, note) => ({ value, unit: FIELDS[key].unit, source, status, note });
const measured = (key, value, source, note) => rec(key, value, source, "measured", note);
const derived = (key, value, source, note) => rec(key, value, source, "derived", note);
const watts = ps => Math.round(ps * PS_TO_W);

const NO_SOURCE = "此型號沒有查到出處；物理層不從別的型號借值，編譯後是 NaN";
const FRONT_WHY = "UN R127（見出處 unece-wp29-2010-127-pedestrian）只定義量法，沒有各車款的實測值；NHTSA ESV 論文 05-0103（https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/19/05-0103-O.pdf）與 IHRA 摘要（esv19 Print 04.pdf）的 PDF 以 HTTP 403 拒絕下載，未取得；Simms 等 2011（IRCOBI IRC-11-64）表 1 的引擎蓋前緣高度是參數化模擬的典型車型值，不是各車款實測，未採用。此模型（front-geometry-contact）尚未實作，沒有引擎需要這個值";
const PAYLOAD_WHY = "引擎的質量是空車重加載重，沒有出處說明模擬時載重取多少；慣量比例取自 NHTSA 實測：除 1992 Ford E150 外，實測車內有一位駕駛，換算慣量時已在 note 說明";

// A sourced value replaces a legacy one: keep the old number, and say which engine it came from.
function replaced(old, entry) {
  if (!old || old.status !== "legacy") return entry;
  return { ...entry, note: `${entry.note}；legacy: ${old.value}（${old.source}：${old.note}）` };
}

// Engine values that scale with vehicle mass. vehicleSpec itself scales the cornering stiffness this way when a caller
// overrides the mass; scaling the pitch and roll spring and damper the same way is this library's assumption.
const MASS_SCALED = new Set(["cornering_front_npr", "cornering_rear_npr", "pitch_stiffness_nmprad", "pitch_damping_nmsprad", "roll_stiffness_nmprad", "roll_damping_nmsprad"]);

// A legacy entry from an engine preset made for a different-size vehicle (mass or length more than 10% off the sourced
// variant): scale it by mass (or by frontal area for CdA) as `derived`, or drop it as `unavailable`. Tyre pressure is the
// friction functions' default argument, not a per-vehicle preset, so it stays legacy.
function retire(key, old, preset, own) {
  if (old.source === "legacy-weather_surface") return old;
  const mass = own.curb_mass_kg.value, length = own.length_m.value;
  const from = `legacy: ${old.value}（${old.source}：${old.note}）`;
  const off = `引擎預設 ${preset.type}（質量 ${preset.mass} kg、全長 ${preset.length} m）與本型號（${mass} kg、${length} m）相差超過 10%`;
  if (MASS_SCALED.has(key)) {
    const ratio = mass / preset.mass;
    const why = key.startsWith("cornering") ? "vehicleSpec 在呼叫端改質量時也這樣縮放側偏剛度" : "俯仰與側傾的剛度與阻尼比照質量縮放，是本庫的假設，引擎沒有這樣做";
    return derived(key, Math.round(old.value * ratio), old.source, `${from}；${off}，所以 × 質量比 ${mass} ÷ ${preset.mass} = ${ratio.toFixed(3)}（${why}）；仍是引擎預設值縮放，不是實測`);
  }
  if (key === "cda_m2") {
    const ratio = (own.width_m.value * own.height_m.value) / (preset.width * preset.height);
    return derived(key, Number((old.value * ratio).toFixed(3)), old.source, `${from}；${off}，所以 × 迎風面積比（寬 × 高）${own.width_m.value} × ${own.height_m.value} ÷ (${preset.width} × ${preset.height}) = ${ratio.toFixed(3)}，假設阻力係數不變；仍是引擎預設值縮放，不是實測`);
  }
  return unavailable(key, `${from}；${off}，且這個量不隨質量縮放，所以不沿用`);
}

function variant({ id, label, template, note, legacy, preset, values }) {
  const physical = {};
  for (const key of REQUIRED) physical[key] = legacy?.[key] ?? unavailable(key, NO_SOURCE);
  for (const [key, entry] of Object.entries(values)) physical[key] = replaced(legacy?.[key], entry);
  if (legacy) {
    const row = { type: preset, ...LEGACY.physics_vehicle.types[preset].values };
    for (const [key, entry] of Object.entries(physical)) {
      if (entry.status === "legacy") physical[key] = retire(key, entry, { type: preset, mass: row.mass, length: row.length, width: row.width, height: row.height }, physical);
    }
  }
  return { id, class: "car", label, render: { template }, note, physical };
}

const names = ids => ids.map(id => NHTSA[id].name).join("、");
const fmt = (x, digits = 3) => x.toFixed(digits);

// Centre of gravity and inertia from NHTSA measured vehicles, in the paper's own normalisation: a/L, CG height over roof
// height, and pitch/yaw inertia over m(L/2)², roll inertia over m(T/2)². The representative's own wheelbase, height,
// curb mass and track are then put back in. Mass is the spec-sheet curb weight, not the measured weight (which includes
// a full tank and, for every row but the E150, a driver), so those inertias are low by about the driver's share (5-6%).
function bodyValues({ refs, wheelbase, height, mass, track, proxyNote, noReference }) {
  if (noReference) {
    return Object.fromEntries(["cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2", "inertia_pitch_kgm2"].map(key => [key, unavailable(key, noReference)]));
  }
  const k = meanNormalised(refs);
  const occupied = refs.every(id => NHTSA[id].occupants === 1);
  if (!occupied && !refs.every(id => NHTSA[id].occupants === 0)) throw new Error("mixed occupancy in one reference set");
  const base = `NHTSA 實測 ${names(refs)}（${HEYDINGER}，${occupied ? "駕駛人在車內" : "車內無乘員"}、油箱全滿，重量欄為牛頓）${refs.length > 1 ? "取平均" : ""}`;
  const caveat = proxyNote ? `；近似：${proxyNote}` : "";
  const out = {
    cg_from_front_axle_m: derived("cg_from_front_axle_m", Number((k.aOverL * wheelbase).toFixed(3)), HEYDINGER,
      `${base}；a/L = ${fmt(k.aOverL)}，× 軸距 ${wheelbase} m${caveat}`),
    cg_height_m: derived("cg_height_m", Number((k.hOverRoof * height).toFixed(3)), HEYDINGER,
      `${base}；重心高 / 車頂高 = ${fmt(k.hOverRoof)}，× 全高 ${height} m${caveat}`),
    inertia_yaw_kgm2: derived("inertia_yaw_kgm2", Math.round(k.kYaw * mass * (wheelbase / 2) ** 2), HEYDINGER,
      `${base}；Izz / (m(L/2)²) = ${fmt(k.kYaw)}，× 空車重 ${mass} kg × (軸距 ${wheelbase} m / 2)²${caveat}`),
    inertia_pitch_kgm2: derived("inertia_pitch_kgm2", Math.round(k.kPitch * mass * (wheelbase / 2) ** 2), HEYDINGER,
      `${base}；Iyy / (m(L/2)²) = ${fmt(k.kPitch)}，× 空車重 ${mass} kg × (軸距 ${wheelbase} m / 2)²；引擎沒有欄位入口，由 vehicleSpec 以質量與外框重算${caveat}`),
  };
  if (track !== undefined) {
    out.inertia_roll_kgm2 = derived("inertia_roll_kgm2", Math.round(k.kRoll * mass * (track / 2) ** 2), HEYDINGER,
      `${base}；Ixx / (m(T/2)²) = ${fmt(k.kRoll)}，× 空車重 ${mass} kg × (輪距 ${track} m / 2)²；引擎沒有欄位入口，由 vehicleSpec 重算${caveat}`);
  }
  return out;
}

// Front crush stiffness: the CRASH default class chosen by wheelbase, as tabulated in Batista 2005 Table 2. Per unit width, like the engine's A and B.
function frontCrush(wheelbase, caveat) {
  const c = crashDefaultClass(wheelbase);
  const note = `CRASH 預設剛度係數第 ${c.cls} 級（軸距 ${c.wbMin}–${c.wbMax} m；本車軸距 ${wheelbase} m），照 ${BATISTA} 表 2 的整理（該文稱為「published CRASH coefficients recalculated to car class default width」，沒有指出原始表是哪一份，也沒有指出撞擊方向）；`
    + `該文的 CRASH 係數是每單位寬度（預設寬度 ${c.width} m 的全寬值為 A·W = ${(c.a * c.width / 1000).toFixed(1)} kN、B·W = ${(c.b * c.width / 1000).toFixed(1)} kN/m）；`
    + `該文討論的是固定壁障正面碰撞，所以只用於前側${caveat ? `；${caveat}` : ""}`;
  return {
    crush_front_a_npm: derived("crush_front_a_npm", c.a, BATISTA, `A = ${c.a} N/m；${note}`),
    crush_front_b_npm2: derived("crush_front_b_npm2", c.b, BATISTA, `B = ${c.b} N/m²；${note}`),
  };
}

// The engine's car (car.sedan) front A and B: fitted to the repo's 11 NHTSA NCAP passenger-car barrier tests
// (physics/crush-fit.mjs; physics/crush-fit.test.mjs checks these equal the fit). The CRASH class-3 pair the other
// passenger variants use stays in the note as the unused alternative, with the comparison that rejected it.
const NCAP_FIT = "junction-ncap-frontal-crush-fit";
function sedanFrontCrush(wheelbase, mass) {
  const fitted = { crush_front_a_npm: 77139, crush_front_b_npm2: 1084956 };
  const c = crashDefaultClass(wheelbase);
  const note = `對 NHTSA NCAP 全寬剛性牆試驗 15623、15665、10555、10704、14048、10768、11149、11075、14248、11288、11485 擬合（本儲存庫 ${NCAP_FIT}，方法：每筆 Campbell b0/b1，b0 = 2.24 m/s 為假設，能量取引擎的耗散能量、寬度取引擎的 clamp(車寬, 0.3, 1.8) m，類別值取幾何平均），每單位引擎接觸寬度；`
    + `模型／實測平均壓潰的對數均方根：留一 0.148、樣本內 0.135（原引擎值 0.192）；`
    + `未使用的替代值：${BATISTA} 表 2 的 CRASH 預設係數第 ${c.cls} 級 A = ${c.a} N/m、B = ${c.b} N/m²（軸距 ${c.wbMin}–${c.wbMax} m），在同一組 NCAP 對照的對數均方根為 0.50（模型壓潰平均高估 1.63 倍），所以不用；`
    + `適用範圍：試驗車質量 1,483–2,853 kg，本車 ${mass.toLocaleString("en-US")} kg 在範圍外（外推），撞牆不產生壓潰的速度約 10.2 km/h，擬合假設的 b0 對應 8.1 km/h（見 campbell-zones 的適用範圍）`;
  return Object.fromEntries(Object.entries(fitted).map(([key, value]) =>
    [key, rec(key, value, NCAP_FIT, "calibrated", `${key === "crush_front_a_npm" ? "A" : "B"} = ${value}；${note}`)]));
}

const geometryUnavailable =Object.fromEntries(["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"]
  .map(key => [key, unavailable(key, FRONT_WHY)]));
const payloadUnavailable = { payload_kg: unavailable("payload_kg", PAYLOAD_WHY) };

const SEDAN_LEGACY = vehicleLegacy({ corridor: "car", sandbox: "car", physics: "car", damage: "car", render: "car", frontGeometry: true });
const VAN_LEGACY = vehicleLegacy({ physics: "van", damage: "van", frontGeometry: true });

// ---- Representative models ----
const ALTIS = { wheelbase: 2.7, height: 1.435, mass: 1275, power: 140 };
const CROSS = { wheelbase: 2.64, height: 1.62, mass: 1325, power: 140, track: Number(((1.570 + 1.550 + 1.580 + 1.560) / 4).toFixed(3)) };
const WISH = { wheelbase: 2.75, height: 1.59, mass: 1340, power: 141, track: Number(((1.48 + 1.47) / 2).toFixed(3)) };
const J_SPACE = { wheelbase: 2.61, height: 1.955, mass: 1235, power: 107 };
const DELICA = { wheelbase: 2.47, height: 1.92, mass: 1555, power: 133 };
const LUXGEN_S5 = { wheelbase: 2.72, height: 1.49, mass: 1410, power: 170, track: Number(((1.555 + 1.565) / 2).toFixed(3)) };
const KOMBI = { wheelbase: 3.4, height: 1.99, mass: Math.round((2034 + 2274) / 2), power: 150 };

export const VARIANTS = [
  variant({
    id: "car.sedan", label: "轎車（預設）", template: "sedan", legacy: SEDAN_LEGACY, preset: "car",
    note: "代表型號：Toyota Corolla Altis 1.8 經典（2025 年款）。2025 年全年掛牌 9,862 輛，是前十名中唯一的轎車（其餘九款依車款判斷是休旅車、電動休旅車或廂型車，報導沒有標車身型式），其他轎車都沒進前十（nownews-2026-01-top10-registrations）。取最低階的 1.8 經典，因為 U-CAR 與 kingautos 兩份規格互相吻合（油電車 1370–1395 kg，見 ucar-altis-spec）。"
      + "這是類別預設型號。引擎預設的小客車（1500 kg、4.5 m）與 Altis（1275 kg）質量差超過 10%，所以引擎值不整組沿用：側偏剛度與俯仰、側傾剛度與阻尼依質量縮放（derived），風阻依迎風面積縮放，其餘不隨質量縮放的量（輪距、轉向、煞車分配、滾動阻力、最大壓潰量、後側與左右側壓潰係數）是 unavailable；舊值與算法都在各筆 note（legacy: 值，並註明是哪個引擎）。只有胎壓 230 kPa 仍是 legacy：它是摩擦函式的預設引數，不是這輛車的預設表。",
    values: {
      length_m: measured("length_m", 4.63, "ucar-altis-spec", "Altis 1.8 經典 4630 mm；kingautos-altis-1.8-classic-spec 同值（GR Sport 為 4635）"),
      width_m: measured("width_m", 1.78, "ucar-altis-spec", "1780 mm；kingautos 同值"),
      height_m: measured("height_m", ALTIS.height, "ucar-altis-spec", "1435 mm；kingautos 同值"),
      wheelbase_m: measured("wheelbase_m", ALTIS.wheelbase, "ucar-altis-spec", "2700 mm；kingautos 同值"),
      curb_mass_kg: measured("curb_mass_kg", ALTIS.mass, "kingautos-altis-1.8-classic-spec", "1.8 經典車重 1275 kg；ucar-altis-spec 同值；規格表的車重，不含駕駛"),
      power_w: derived("power_w", watts(ALTIS.power), "kingautos-altis-1.8-classic-spec", `140 hp（U-CAR 為 140 PS）× ${PS_TO_W} W/PS = ${watts(ALTIS.power)} W，引擎最大功率`),
      ...bodyValues({ refs: [482, 453, 496, 455, 454], ...ALTIS }),
      ...sedanFrontCrush(ALTIS.wheelbase, ALTIS.mass),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.suv", label: "休旅車", template: "suv",
    note: "代表型號：Toyota Corolla Cross 1.8 汽油豪華。2025 年全年掛牌 44,813 輛，全市場第一（nownews-2026-01-top10-registrations）；一般品牌 SUV 約占新車銷售 39%、加豪華品牌超過 60%（nownews-2026-02-suv-share，是銷售流量不是保有量）。取汽油豪華版；油電車 1380–1400 kg（ucar-corolla-cross-spec）。"
      + "CG 與慣量以 1998 Honda CR-V 近似（NHTSA 資料庫裡唯一的小型休旅車，單車身樣本）。壓潰係數取小客車級別，因為該表依軸距分，沒有休旅車級別，Corolla Cross 是轎車平台的跨界車，但這是近似。",
    values: {
      length_m: measured("length_m", 4.46, "ucar-corolla-cross-spec", "汽油豪華 4460 mm（GR Sport 4455）；toyota.jp 日本版 4455–4460 一致"),
      width_m: measured("width_m", 1.825, "ucar-corolla-cross-spec", "1825 mm；toyota.jp 日本版一致"),
      height_m: measured("height_m", CROSS.height, "ucar-corolla-cross-spec", "1620 mm；toyota.jp 日本版 1600–1620（依車型）"),
      wheelbase_m: measured("wheelbase_m", CROSS.wheelbase, "ucar-corolla-cross-spec", "2640 mm；toyota.jp 日本版一致"),
      track_m: derived("track_m", CROSS.track, "toyota-jp-corolla-cross-spec-202509", "日本版 1.8 L 油電 S 與 G 車型的前輪距 1570、1550 與後輪距 1580、1560 mm 的平均；台灣版輪距沒有查到，這是日本市場同車身的值"),
      curb_mass_kg: measured("curb_mass_kg", CROSS.mass, "ucar-corolla-cross-spec", "1.8 汽油豪華車重 1325 kg，規格表車重，不含駕駛；沒有第二個來源交叉比對"),
      power_w: derived("power_w", watts(CROSS.power), "ucar-corolla-cross-spec", `140 PS × ${PS_TO_W} W/PS = ${watts(CROSS.power)} W，引擎最大功率`),
      ...bodyValues({ refs: [487], ...CROSS, proxyNote: "只有 1998 Honda CR-V 一輛，車重 1545 kg，輪胎與懸吊不同世代" }),
      ...frontCrush(CROSS.wheelbase, "SUV 沒有專屬級別，用小客車級別近似"),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.taxi", label: "計程車", template: "taxi",
    note: "代表型號：Toyota Wish（第二代，台灣國產 2009–2016）。報導稱 Wish 是台灣計程車的主流車款（ucar-2016-wish-taxi-poll），一篇 2014 年的報導估計約三成街頭計程車是 Wish（kingautos-2014-wish-taxi，作者的估計，沒有引用來源）。"
      + "兩者都不是車輛統計，2014 年那篇報導的標題已稱 Wish 即將停產、由 Sienta 接任，現行車隊可能已變，列為待確認。尺寸與車重取日本市場 1.8X 前驅（FF）車型的目錄值（toyota-jp-wish-2009-catalog），與台灣前驅的車型同一世代車身；功率取台灣 2.0 L 的 141 PS（ucar-wish-2009-launch）。台灣 2.0 L 的尺寸與車重沒有取得，車重可能與 1.8 L 不同。"
      + "計程車的計費表、車頂燈與 LPG 鋼瓶增加的質量沒有出處，未計入。",
    values: {
      length_m: measured("length_m", 4.59, "toyota-jp-wish-2009-catalog", "4590 mm，日本版 1.8X 前驅（FF）；非台灣來源"),
      width_m: measured("width_m", 1.695, "toyota-jp-wish-2009-catalog", "1695 mm，日本版"),
      height_m: measured("height_m", WISH.height, "toyota-jp-wish-2009-catalog", "1590 mm，日本版 1.8X 前驅（四驅版為 1600 mm）"),
      wheelbase_m: measured("wheelbase_m", WISH.wheelbase, "toyota-jp-wish-2009-catalog", "2750 mm，日本版"),
      track_m: derived("track_m", WISH.track, "toyota-jp-wish-2009-catalog", "日本版 1.8X 前驅的前輪距 1480 mm 與後輪距 1470 mm 的平均（四驅版後輪距為 1460 mm）"),
      curb_mass_kg: measured("curb_mass_kg", WISH.mass, "toyota-jp-wish-2009-catalog", "日本版 1.8X 前驅（FF）車重 1340 kg（全時四驅 1.8X 為 1440 kg，不是這輛車）；台灣 2.0 L 的車重沒有取得"),
      power_w: derived("power_w", watts(WISH.power), "ucar-wish-2009-launch", `台灣 2.0 L 141 PS × ${PS_TO_W} W/PS = ${watts(WISH.power)} W`),
      ...bodyValues({ refs: [487], ...WISH, proxyNote: "只有 1998 Honda CR-V 一輛，Wish 是小型多功能旅行車，高度與前軸負荷介於轎車與休旅車之間" }),
      ...frontCrush(WISH.wheelbase),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.van", label: "廂型車", template: "van", legacy: VAN_LEGACY, preset: "van",
    note: "代表型號：中華汽車 J Space 廂型車（5 人豪華型客車）。2025 年全年掛牌 16,842 輛（nownews-2026-01-top10-registrations），或 16,852 輛（ucar-2026-01-commercial-top10），是國產輕型商用車第一。"
      + "排行不分廂型車與貨車，所以不能由此得知廂型車身占多少。車重取 kingautos 有明確標示的 1235 kg；U-CAR 依欄位順序推得 1365 kg，兩者不同，見 notes/cars.md。"
      + "力學引擎的 van 預設（2300 kg、5.2 m）是更大的車，質量與全長都差超過 10%，所以引擎值不整組沿用：側偏剛度與俯仰、側傾剛度與阻尼依質量縮放（derived），風阻依迎風面積縮放，其餘不隨質量縮放的量與前、後、左右側壓潰係數是 unavailable；舊值與算法都在各筆 note。只有胎壓仍是 legacy（摩擦函式的預設引數）。"
      + "CG 與慣量以 1998 Chevrolet Astro 近似（NHTSA 資料庫的後驅廂型車，車頂高 1.86 m 最接近）；J Space 的引擎與座椅配置不同，是近似。",
    values: {
      length_m: measured("length_m", 4.165, "ucar-j-space-van-spec", "4165 mm；kingautos-j-space-cq3a3-spec 同值（與別的來源交叉比對一致）"),
      width_m: measured("width_m", 1.685, "ucar-j-space-van-spec", "1685 mm；kingautos 同值"),
      height_m: measured("height_m", J_SPACE.height, "ucar-j-space-van-spec", "1955 mm；kingautos 同值"),
      wheelbase_m: measured("wheelbase_m", J_SPACE.wheelbase, "ucar-j-space-van-spec", "2610 mm；kingautos 同值"),
      curb_mass_kg: measured("curb_mass_kg", J_SPACE.mass, "kingautos-j-space-cq3a3-spec", "5 人豪華型客車（CQ3A3）車重 1235 kg；U-CAR 欄位順序推得同車型 1365 kg，未採用，見 notes/cars.md"),
      power_w: derived("power_w", watts(J_SPACE.power), "ucar-j-space-van-spec", `107 PS × ${PS_TO_W} W/PS = ${watts(J_SPACE.power)} W；kingautos 為 107 hp`),
      ...bodyValues({ refs: [492], ...J_SPACE, proxyNote: "1998 Chevrolet Astro 為 4.3 L 後驅廂型車，車重 2031 kg，遠重於 J Space，只取無因次比值" }),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.light_truck", label: "小貨車", template: "light_truck",
    note: "代表型號：Mitsubishi Delica 標準貨床車（自排 TQ36W）。Delica 2025 年全年掛牌 6,807 輛，是小型商用車第三名，前面的 J Space（16,852）與 Town Ace（16,035）都沒有拆廂車與貨車，無法判斷哪個貨車車身賣得最多（ucar-2026-01-commercial-top10）。"
      + "選 Delica 是因為它的規格頁逐車型標示清楚（J Space 貨車的車重是依欄位順序推得），並且與 van 變體用不同車款。這是近似的取捨，不是銷量證據。"
      + "重心與慣量是 unavailable：Delica 是半頭前置、貨床伸出後軸的小貨車（全長 4.96 m，軸距只有 2.47 m），NHTSA 的前置引擎皮卡比值以軸距正規化，套到這種車身會讓偏航慣量偏低（回轉半徑 / 全長約 0.235，其他型號 0.28–0.31），沒有適合的實測參考車。",
    values: {
      length_m: measured("length_m", 4.96, "ucar-delica-truck-spec", "標準貨床車 4960 mm（底盤車 4765）"),
      width_m: measured("width_m", 1.8, "ucar-delica-truck-spec", "1800 mm（底盤車 1695）"),
      height_m: measured("height_m", DELICA.height, "ucar-delica-truck-spec", "1920 mm（底盤車 1830）"),
      wheelbase_m: measured("wheelbase_m", DELICA.wheelbase, "ucar-delica-truck-spec", "2470 mm"),
      curb_mass_kg: measured("curb_mass_kg", DELICA.mass, "ucar-delica-truck-spec", "自排標準貨床車 1555 kg（手排 1535 kg；底盤車 1245–1265 kg）；總重與載重頁面沒有"),
      power_w: derived("power_w", watts(DELICA.power), "ucar-delica-truck-spec", `133 PS × ${PS_TO_W} W/PS = ${watts(DELICA.power)} W`),
      ...bodyValues({ noReference: "半頭前置的小貨車沒有適合的 NHTSA 實測參考車；前置引擎皮卡以軸距正規化的比值套到全長遠大於軸距的車身會使偏航慣量偏低" }),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.police", label: "警用巡邏車", template: "police",
    note: "代表型號：Luxgen S5 1.8i（2015–2019 小改款，自排前驅）。TVBS 報導指出警用巡邏車主流是 Luxgen S5、Mitsubishi Lancer 等國產中型房車；警政署 2020 年參考單價表以 2,001–2,500 c.c. 轎車為一般巡邏車，Camry 2.5 尊爵版只是高性能巡邏車的參考，彰化新增 Camry；部分單位也買 Hyundai Tucson、Mitsubishi Outlander 等國產 SUV（tvbs-2024-police-cars）。"
      + "依報導取主流的 S5。Lancer 沒有取得規格頁；S5 的規格取自 auto-data.net（第三方資料庫，不是原廠）的 1.8i 170 hp 自排頁，該頁是小改款，沒有指出警用採購的是哪個年式與引擎，S5 的排氣量也不在報導的 2,001–2,500 c.c. 範圍內，這兩點都是不確定。"
      + "警用 SUV 與 Camry 不在此型號內（SUV 不另分型號，歸入 car.suv）；警用裝備（車頂燈、無線電）質量沒有出處，未計入。CG 與慣量以 1998 Chevrolet Lumina（中型房車）近似。",
    values: {
      length_m: measured("length_m", 4.69, "autodata-luxgen-s5-1.8i-170hp-at", "4690 mm"),
      width_m: measured("width_m", 1.805, "autodata-luxgen-s5-1.8i-170hp-at", "1805 mm"),
      height_m: measured("height_m", LUXGEN_S5.height, "autodata-luxgen-s5-1.8i-170hp-at", "1490 mm（另一個第三方來源 cararac 為 1515 mm，只見於搜尋摘要，沒有取得原頁）"),
      wheelbase_m: measured("wheelbase_m", LUXGEN_S5.wheelbase, "autodata-luxgen-s5-1.8i-170hp-at", "2720 mm"),
      track_m: derived("track_m", LUXGEN_S5.track, "autodata-luxgen-s5-1.8i-170hp-at", "前輪距 1555 mm 與後輪距 1565 mm 的平均"),
      curb_mass_kg: measured("curb_mass_kg", LUXGEN_S5.mass, "autodata-luxgen-s5-1.8i-170hp-at", "1410 kg，不含警用裝備"),
      power_w: derived("power_w", watts(LUXGEN_S5.power), "autodata-luxgen-s5-1.8i-170hp-at", `170 hp × ${PS_TO_W} W/PS = ${watts(LUXGEN_S5.power)} W（渦輪增壓 1.8 L 引擎；hp 是否為公制馬力沒有標示）`),
      ...bodyValues({ refs: [466], ...LUXGEN_S5, proxyNote: "1998 Chevrolet Lumina 為前驅中型房車，車重 1584 kg，輪胎與懸吊不同世代" }),
      ...frontCrush(LUXGEN_S5.wheelbase),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
  variant({
    id: "car.ambulance", label: "救護車", template: "ambulance",
    note: "代表型號：Volkswagen Transporter T6.1 Kombi 長軸平頂（L2H1）前驅 150 PS DSG。報導稱 Kombi 長期是台灣救護車市場的常用車款（ucar-2020-kombi-t6-1），原廠新聞稿稱其為各機關的主力車款（ctee-2026-vw-ambulance）；兩者都不是統計，也沒有找到消防署的救護車車款統計。"
      + "尺寸與質量是基礎廂型車（auto-data.net，第三方資料庫，不是原廠）；車重是 2034–2274 kg 區間（依選配）的中點，不含擔架、氧氣、醫療設備與人員，改裝後會更重，沒有出處。"
      + "CG 與慣量以 1992 Ford E150 Econoline（全尺寸廂型車）近似，那一筆是 IPMD v5 量測，誤差約 3%，而且是 1992 年款。",
    values: {
      length_m: measured("length_m", 5.304, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "5304 mm"),
      width_m: measured("width_m", 1.904, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "1904 mm（含後視鏡 2297 mm）"),
      height_m: measured("height_m", KOMBI.height, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "1990 mm（平頂 H1）"),
      wheelbase_m: measured("wheelbase_m", KOMBI.wheelbase, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "3400 mm"),
      overhang_front_m: measured("overhang_front_m", 0.906, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "906 mm"),
      overhang_rear_m: measured("overhang_rear_m", 0.998, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "998 mm；906 + 3400 + 998 = 5304 與全長一致"),
      curb_mass_kg: derived("curb_mass_kg", KOMBI.mass, "autodata-vw-t6-1-kombi-150-dsg-l2h1", "出處給的是區間 2034–2274 kg，取中點 (2034 + 2274) ÷ 2 = 2154；基礎廂型車，未含救護車改裝"),
      power_w: derived("power_w", watts(KOMBI.power), "autodata-vw-t6-1-kombi-150-dsg-l2h1", `150 hp × ${PS_TO_W} W/PS = ${watts(KOMBI.power)} W；U-CAR 的救護車版為 150 PS（ucar-2020-kombi-t6-1）`),
      ...bodyValues({ refs: ["T319"], ...KOMBI, proxyNote: "1992 Ford E150 為後驅全尺寸廂型車，車重 2257 kg、車頂高 2.02 m，與 Kombi 的質量與高度相近，但前驅與軸距 3.4 m 對 3.515 m 的配置不同" }),
      ...payloadUnavailable,
      ...geometryUnavailable,
    },
  }),
];
