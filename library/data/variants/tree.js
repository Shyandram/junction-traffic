// Street trees, classed by trunk diameter. Both diameters are second-hand (the Caltrans 2010 survey of state practice and
// literature); the rigid model reads length and width as the diameter (rigid-fixed-object assumptions), so they are derived
// from it. tree.medium (the default) has no sourced diameter.
import { unavailable } from "../legacy-entries.js";
import { derived, fill, requiredFor } from "./environment-common.js";

const REQUIRED = requiredFor("tree");
const SOURCE = "caltrans-2010-trees-highway-safety";
const IN = 0.0254; // metres per inch

function sized(inches, why) {
  const diameter = Number((inches * IN).toFixed(4));
  return {
    trunk_diameter_m: derived("trunk_diameter_m", diameter, SOURCE, `${inches} in × 0.0254 m/in = ${diameter} m；${why}`),
    width_m: derived("width_m", diameter, SOURCE, `= trunk_diameter_m ${diameter} m：rigid-fixed-object 模型以直徑當邊長（見模型假設）；樹幹不是方的，這是模型的近似`),
    length_m: derived("length_m", diameter, SOURCE, `= trunk_diameter_m ${diameter} m：同 width_m`),
  };
}

const NONE = "沒有取得樹高的出處；樹冠與樹高不影響撞擊樹幹的剛體接觸，但剛體高度仍需要一個值";

export const VARIANTS = [
  {
    id: "tree.small", class: "tree", label: "小型行道樹（約 4 in 門檻）",
    note: "代表直徑：4 in。Caltrans 2010 的各州做法調查：猶他州在設計淨空區內限制 4 in 直徑，明尼蘇達州把成熟時超過 4 in 的樹視為違規；4 in 是「開始算固定物」的門檻，所以此型號是剛好過門檻的小樹，不是典型大小。調查表混用 caliper、diameter 與 DBH 等說法，沒有定義量測方式。",
    physical: fill(REQUIRED, sized(4, "各州把超過 4 in 的樹當固定物"), NONE),
  },
  {
    id: "tree.medium", class: "tree", label: "中型行道樹（預設）",
    note: "預設型號。沒有取得台灣行道樹的胸徑分級或統計，也沒有找到 4 in 到 20 in 之間的等級出處，所以直徑不填，不在兩個出處值中間插值。",
    physical: fill(REQUIRED, { trunk_diameter_m: unavailable("trunk_diameter_m", "沒有取得中型行道樹直徑的出處") }, "沒有取得中型行道樹直徑的出處；" + NONE),
  },
  {
    id: "tree.large", class: "tree", label: "大型行道樹（約 20 in）",
    note: "代表直徑：20 in。Caltrans 2010 轉引 Zeigler（FHWA-IP-86-17，1986）：致命的樹撞事故傾向於較大的樹，胸高直徑中位數 20 in；這是美國鄉間道路的事故樹，不是台灣行道樹的分級。",
    physical: fill(REQUIRED, sized(20, "致命事故樹木的胸高直徑中位數（轉引）"), NONE),
  },
];
