// Bicycle variants. No spec page for YouBike 2.0 or 2.0E was found (the wiki page gives only the 2.0E's mass relative to
// the 1.0), so almost everything is `unavailable`. The engine's bicycle preset (95 kg, 1.8 m) describes bike plus rider,
// so bicycle.standard keeps none of it (only the default tyre pressure); bicycle.e_bike has one sourced mass and borrows nothing. Why each model was chosen: notes/two-wheelers.md.
import { vehicleLegacy } from "../legacy-entries.js";
import { derived, twoWheeler } from "./motorcycle.js";

export const VARIANTS = [
  twoWheeler({
    id: "bicycle.standard", cls: "bicycle", label: "一般自行車（預設）", template: "bicycle",
    preset: "bicycle",
    legacy: vehicleLegacy({ corridor: "bicycle", physics: "bicycle", damage: "bicycle", render: "bicycle", lean: true }),
    note: "預設型號。代表車款：YouBike 2.0（公共自行車，微笑單車）；全系統累計騎乘約 9.95 億次（截至 2025-05-22，zhwiki-youbike），是台灣最常見的自行車之一，但這不是車輛保有量統計。沒有找到 2.0 的質量、尺寸或輪徑，所以這個型號沒有任何有出處的車體值。引擎的 bicycle 預設（95 kg、1.8 m、重心、偏航慣量與壓潰係數）描述自行車加騎士，參數庫的二輪車值不含騎士（騎士在 rider 類別），所以全部改為 unavailable，舊值與「含騎士」留在各欄的 note；力學引擎的 bicycle 由 motorcycle 預設改寫質量、尺寸、功率、側偏剛度與風阻面積，其餘仍是機車的值，壓潰係數與機車共用同一份。只有胎壓 230 kPa 仍是 legacy。沙盒沒有 bicycle。",
    values: {},
  }),
  twoWheeler({
    id: "bicycle.e_bike", cls: "bicycle", label: "電動輔助自行車", template: "e_bike",
    note: "代表車款：YouBike 2.0E（電動輔助）。電輔車在台北約占 YouBike 車隊的一成多、台南約 27%（搜尋摘要，各市口徑不同，原報導沒有打開，所以不當作出處）。維基百科只說 2.0E 比 1.0 重約 5 kg、1.0 約 17 kg；電輔在 25 km/h 以上關閉（北北基 20 km/h）。其他欄位沒有出處。",
    values: {
      curb_mass_kg: derived("curb_mass_kg", 22, "zhwiki-youbike", "YouBike 1.0 約 17 kg 加上「2.0E 車重較 1.0 增加約 5 公斤」：17 + 5 = 22 kg；兩個數字都帶「約」，且是 1.0 與 2.0E 的比較，不是 2.0E 的磅秤值；不含騎士"),
    },
  }),
];
