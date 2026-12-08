// Articulated variants. The default variant keeps the engines' WHOLE-COMBINATION outline (length, width, height, curb mass:
// corridor 16.5 x 2.55 x 3.6 m, sandbox 22,000 kg) as legacy, because that is what the implemented articulated-rigid-outline
// model reads and no sourced combination length or mass exists to replace it. What the Hino 700 4x2 tractor page gives is
// the TRACTOR unit; the schema has no tractor-unit fields, so the tractor's wheelbase, track, length, width, height, curb mass and
// overhangs stay in the note (wheelbase and track are unavailable in the fields). Only the engine power, which is the combination's
// own, goes into a field. The trailer fields are unavailable: no semi-trailer or full-trailer spec was found. See notes/heavy.md.
import { unavailable, vehicleLegacy } from "../legacy-entries.js";
import { CG_WHY, derived, frontGeometryUnavailable, makeVariant, measured, requiredFor, watts } from "./heavy-common.js";

const REQUIRED = requiredFor("articulated_vehicle");
const TRACTOR = "hino-tw-700-tractor";
const FALLBACK = "力學與壓潰表沒有此車種；引擎執行時用 truck 預設（R7 修正前是 car），那是單體貨車的值，不當作聯結車的值沿用";
const SEMI_LEGACY = vehicleLegacy({ corridor: "articulated_vehicle", sandbox: "articulated_vehicle", render: "articulated_vehicle",
  frontGeometry: true, articulation: true, fallbackNote: FALLBACK });
const NO_SOURCE = "此型號沒有查到這個量的出處；物理層不從別的型號借值，編譯後是 NaN";
const TRAILER_WHY = "沒有找到台灣半拖車或全拖車的製造商型錄或型式審驗規格（搜尋只找到法規的總聯結重量表與貨櫃尺寸）；第 38 條只給上限（半聯結車全長 18 m、總聯結重 35 t；全聯結車 20 m、42 t）";

const TRAILER_KEYS = ["hitch_from_rear_axle_m", "trailer_length_m", "trailer_wheelbase_m", "trailer_mass_kg"];
const trailerUnavailable = () => Object.fromEntries(TRAILER_KEYS.map(key => [key, unavailable(key, TRAILER_WHY)]));
// Whole-combination outline fields kept as legacy on the default variant (see the header).
const COMBINATION = ["length_m", "width_m", "height_m", "curb_mass_kg"];

export const VARIANTS = [
  makeVariant({
    id: "articulated_vehicle.semi_trailer", cls: "articulated_vehicle", label: "半拖車聯結車（預設）", template: "semi_trailer", legacy: SEMI_LEGACY, keepLegacy: COMBINATION, required: REQUIRED, fill: `${NO_SOURCE}；${FALLBACK}`,
    note: "欄位約定：長、寬、高與空車重四欄是整個聯結車的外框（剛性外框模型 articulated-rigid-outline 讀的量，已實作），仍是引擎的 legacy 值（走廊 16.5 × 2.55 × 3.6 m，沙盒 22,000 kg），因為沒有任何整車（牽引車加拖車）的長度或質量出處可取代，所以也沒有引擎預設可比較而觸發 R13 的退役。schema 沒有牽引車專用欄位，所以牽引車的軸距 3,300 mm、輪距前 2,030 / 後 1,820 mm 也只寫在這裡；只有功率放進欄位（它是這個聯結車自己的引擎）。"
      + "代表型號：Hino 700 系 4x2 曳引車（SH1EESA-DFAPEAA，手排 12 檔、鋼板懸吊，聯結總重 GCW 35 t）。依據：和泰商用車為 2025 年 3.49 噸以上市場第一（ucar-2026-01-hotai-outlook，間接指 Hino）；35 t 與第 38 條半聯結車 35 t 上限相符；沒有曳引車登記數（大貨車欄含曳引車，定義見 stat-gov-tw-registration-definitions，年報沒有拆開），也沒有曳引車車款排名，所以依據強度弱。取頁面五個車型欄的第一欄。"
      + "牽引車本身的數值只寫在這裡，不放進欄位（會與整車外框混淆）：軸距 3,300 mm、輪距前 2,030 / 後 1,820 mm、全長 5,755 mm、全寬 2,490 mm、全高 3,025 mm（駕駛室頂）、前懸 1,410 mm、後懸 935 mm、完成車/底盤空重 7,340 kg（頁面標示，曳引車沒有車廂，底盤車即整車）、聯結總重 GCW 35,000 kg。"
      + "衝突：走廊的 legacy 全寬 2.55 m 高於道路交通安全規則第 38 條的全寬上限 2.5 m（牽引車頁 2.49 m），沒有改動，留在 legacy。"
      + "拖車（長度、軸距、質量、第五輪位置）沒有找到規格，hitch 與 trailer 欄位全部 unavailable；牽引車的載重（第五輪載荷）、側偏剛度、重心與慣量也沒有出處（重心與慣量各欄的 note 列了查過的文獻，含 umtri-83-10-vol1 的模擬約定）。",
    values: {
      wheelbase_m: unavailable("wheelbase_m", `整個聯結車沒有軸距出處；Hino 700 4x2 曳引車頁的牽引車軸距 3,300 mm（${TRACTOR}）只寫在這裡，不放進欄位，因為同一型號的長度與質量是整車的 legacy 值，混用會變成一台不一致的車`),
      track_m: unavailable("track_m", `整個聯結車沒有輪距出處；曳引車頁的牽引車輪距前 2,030 mm、後 1,820 mm（頁面第一個車型欄，${TRACTOR}）只寫在這裡，不放進欄位，理由同軸距`),
      power_w: derived("power_w", watts(410), TRACTOR, "最大淨馬力 410 ps（E13C-BM，12.9 L）× 735.49875 W/ps"),
      ...frontGeometryUnavailable(),
      ...trailerUnavailable(),
    },
  }),
  makeVariant({
    id: "articulated_vehicle.full_trailer", cls: "articulated_vehicle", label: "全拖車聯結車", template: "full_trailer", required: REQUIRED, fill: `${NO_SOURCE}；${TRAILER_WHY}`,
    note: "代表型號：沒有選定。全聯結車（曳引車或貨車加一輛有前後輪的全拖車，道路交通安全規則第 2 條定義）沒有登記數、車款或規格；第 38 條上限全長 20 m、總聯結重量 42 t，只當測試界線。全部 unavailable。",
    values: { ...frontGeometryUnavailable(), ...trailerUnavailable() },
  }),
];

for (const variant of VARIANTS) {
  for (const key of ["cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2"]) {
    const entry = variant.physical[key];
    if (entry.status === "unavailable") entry.note += `；${CG_WHY}`;
  }
}
