// Bollards. Only the regulation's height range for pedestrian-crossing bollards was fetched (height is `assumed` at its midpoint);
// every other field is `unavailable`.
import { assumed, fill, requiredFor } from "./environment-common.js";

export const VARIANTS = [
  {
    id: "bollard.steel", class: "bollard", label: "鋼製車阻（預設）",
    note: "預設型號。沒有引擎的車阻表。市區道路及附屬工程設計規範 14.2 第 6 款只對路緣斜坡處的車阻給高度宜 0.6 m 至 0.75 m、淨寬 1.5 m 以上、不宜有銳角，沒有材質、直徑或耐撞強度；沒有取得台灣車阻標準圖，也沒有取得 MASH 的車阻試驗報告（只在搜尋摘要看到一份廠商的管樁規格表，沒有打開，不使用）。高度取範圍中點，標 assumed；其餘欄位待出處。（出處：nlma-urban-road-design-code-115）",
    physical: fill(requiredFor("bollard"), {
      height_m: assumed("height_m", 0.675, "nlma-urban-road-design-code-115", "規範 14.2 第 6 款：車阻高度宜 0.6 m 至 0.75 m（路緣斜坡處的人行道車阻）；取中點 (0.6 + 0.75) ÷ 2 = 0.675 m，規範只給範圍。固定物模型需要高度才能處理接觸，所以給值；這是人行道車阻，不是防撞型車阻"),
    }, "沒有取得車阻尺寸的出處"),
  },
];
