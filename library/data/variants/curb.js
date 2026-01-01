// Curbs, classed by the 市區道路及附屬工程設計規範 table 15.1.1. The regulation gives height ranges, not a typical height, so
// each height is `assumed` at a bound that lies inside the variant's class under the 111, 113 and 115 editions of the table.
import { assumed, fill, requiredFor } from "./environment-common.js";

const REQUIRED = requiredFor("curb");
const NONE = "規範的緣石章節只有高度分類，沒有緣石的寬度；長度由場景決定";

export const VARIANTS = [
  {
    id: "curb.barrier", class: "curb", label: "屏障式（立）緣石（預設）",
    note: "屏障式緣石：規範表 15.1.1 屏障式的高度是 10 到 15 cm 且 V/H > 1（立面較陡），或 15 到 20 cm；113 年修正後（115 年版全文相同）第 3 款：人行道以設置高度 15 cm 以下的屏障式緣石為宜，車道分隔島以 20 cm 以下為宜。規範給的是範圍，不是典型高度，所以取人行道的 15 cm 上限當代表值（assumed）。引擎的固定物是通用方塊，沒有路緣石的表；高度 0.15 m 只表示緣石的面高，車輪爬上低矮緣石的垂直接觸沒有建模。（出處：nlma-urban-road-design-code-115、nlma-urban-road-design-code-111、nlma-urban-road-design-code-113-briefing）",
    physical: fill(REQUIRED, {
      height_m: assumed("height_m", 0.15, "nlma-urban-road-design-code-115", "規範範圍：屏障式 10 到 20 cm（人行道 15 cm 以下）；取人行道上限 15 cm，沒有典型高度的出處。15 cm 在表 15.1.1 是 10 ≤ h ≤ 15 cm 的上界，屬屏障式的條件是緣石面傾斜度 V/H > 1（立面較陡；V/H ≤ 1 的斜面同高度屬可跨式），本庫沒有傾斜度欄位。這個值在 111 年版（屏障式 10 < h ≤ 15 且 V/H > 1，見 nlma-urban-road-design-code-111）與 113、115 年版都屬屏障式。固定物模型需要高度才能處理接觸，所以給值"),
    }, NONE),
  },
  {
    id: "curb.mountable", class: "curb", label: "可跨式（斜）緣石",
    note: "可跨式緣石：113 年修正表 15.1.1：h < 10 cm，或 10 ≤ h ≤ 15 cm 且 V/H ≤ 1（斜面）；111 年版為 h ≤ 10 cm，或 10 < h ≤ 15 cm 且 V/H ≤ 1。規範給的是範圍，所以取 10 cm 當代表值（assumed）：它在兩個版本中都屬可跨式（斜面的 10 cm 邊界值）。車輛可駛上的特性要靠傾斜度，高度欄位無法表達，傾斜度沒有欄位。（出處：nlma-urban-road-design-code-115、nlma-urban-road-design-code-111、nlma-urban-road-design-code-113-briefing）",
    physical: fill(REQUIRED, {
      height_m: assumed("height_m", 0.10, "nlma-urban-road-design-code-115", "規範範圍：可跨式 h < 10 cm，或斜面 10 到 15 cm；取 10 cm 這個三版都屬可跨式的邊界值，沒有典型高度的出處。10 cm 在 115 年版表 15.1.1 屬 10 ≤ h ≤ 15 cm 一列，屬可跨式的條件是緣石面傾斜度 V/H ≤ 1（斜面；V/H > 1 的立面同高度屬屏障式）；h < 10 cm 才不論傾斜度都是可跨式。固定物模型需要高度才能處理接觸，所以給值"),
    }, NONE),
  },
];
