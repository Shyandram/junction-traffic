// Poles and posts. No source with a pole mass, height, diameter or fracture strength was fetched, so every field is
// `unavailable`; the breakaway criteria that were fetched are in the notes (they are pass/fail limits of a test, not fields).
import { fill, requiredFor } from "./environment-common.js";

const REQUIRED = requiredFor("pole");
const NONE = "沒有取得桿件的尺寸、質量或斷裂強度的出處（台灣路燈桿標準圖、CNS 燈桿規格與 MASH 試驗報告的桿件資料都沒有取得）";

export const VARIANTS = [
  {
    id: "pole.rigid_light", class: "pole", label: "剛性燈桿（預設）",
    note: "預設型號。沒有引擎的桿件表，也沒有取得台灣路燈桿規格；所有欄位待出處。",
    physical: fill(REQUIRED, {}, NONE),
  },
  {
    id: "pole.breakaway_light", class: "pole", label: "易斷式燈桿",
    note: "沒有取得任何一支易斷式燈桿的尺寸、質量、斷裂能量或斷裂彎矩。已取得的評分準則（不是欄位）："
      + "MASH 對支撐構造的試驗是 3-60（1100C 小客車，19 mph，約 30 km/h）、3-61（1100C，62 mph，100 km/h）與 3-62（2270P，62 mph），乘員撞擊速度的準則，頁面抽取到的字串是「Longitudinal occupant impact velocity: Preferred Maximum 10 ft/s to 16 ft/s」，排版混亂，意思未確認，不換算（nap-27869-sign-luminaire-guidelines）；"
      + "德州的照明手冊（1985 年 AASHTO 規格）說易斷桿不宜設在可能在基座頂面 28 in 以上被撞的位置，變壓器式易斷座舊款高 20 in、新款高 17 in（txdot-hwi-breakaway-light-poles）。",
    physical: fill(REQUIRED, {}, NONE),
  },
  {
    id: "pole.signal_pole", class: "pole", label: "號誌桿",
    note: "沒有取得號誌桿的規格或試驗資料，所有欄位待出處。",
    physical: fill(REQUIRED, {}, NONE),
  },
  {
    id: "pole.sign_post", class: "pole", label: "標誌柱",
    note: "沒有取得標誌柱的規格或試驗資料，所有欄位待出處。",
    physical: fill(REQUIRED, {}, NONE),
  },
];
