// Longitudinal barriers. Each sourced variant is one crash-test article under one test condition (the note names it); the values of
// another test (for example MGSSYP-2 at a 813 mm rail height) are never mixed in. length_m stays unavailable: a barrier run is as
// long as the scene needs, and the 55.2 m test installation is also over the schema's 40 m range for a length.
import { fill, measured, requiredFor } from "./environment-common.js";

const REQUIRED = requiredFor("barrier");
const LENGTH = "護欄的長度由場景決定；試驗安裝的長度不是型號的性質";

export const VARIANTS = [
  {
    id: "barrier.w_beam", class: "barrier", label: "W 型鋼板護欄（預設）",
    note: "代表試驗：MASH TL-3 的 3-11 試驗（試驗 MGSSYP-1），Midwest Guardrail System 配 6 × 8 in 南方黃松木柱（MwRSF TRP-03-272-13）：12 號 W 型鋼板、柱距 1,905 mm、頂端高 31 in（787 mm）；試驗車 2004 Dodge Ram 1500（試驗慣性質量 2,281 kg），100.2 km/h、24.9 度。"
      + "這是美國的木柱 MGS，不是台灣的施工型式：市區道路及附屬工程設計規範第 20.2 節只說護欄依交通部交通工程規範辦理，該規範與台灣護欄的撞擊試驗報告沒有取得，所以台灣常見的 W 型護欄（柱材、柱距、高度）是否與此相同未知。"
      + "測試等級：FHWA 頁面（2015，轉述 MASH）寫 TL-3 是 2,270 kg 皮卡與 1100 kg 小客車各以 100 km/h、25 度撞擊；EN 1317 的 N2（TB32：1,500 kg 小客車、110 km/h、20 度，轉引自 Fredriksson 與 Holmén）試驗條件不同，兩者不能互換。（出處：mwrsf-trp-03-272-13-mgs-syp、fhwa-barrier-test-levels、trafikverket-fredriksson-w-beam-limits、nlma-urban-road-design-code-111）"
      + "質量與側向剛度沒有取得（報告給的是整段試驗護欄，不是單位質量或彈簧剛度）；寬度（斷面深度）報告內文沒有整體數字。",
    physical: fill(REQUIRED, {
      height_m: measured("height_m", 0.787, "mwrsf-trp-03-272-13-mgs-syp", "頂端安裝高度 31 in（787 mm），試驗 MGSSYP-1（3-11）；不是 3-10 試驗的 32 in"),
      dynamic_deflection_m: measured("dynamic_deflection_m", 1.016, "mwrsf-trp-03-272-13-mgs-syp", "最大動態變形 40.0 in（1,016 mm）在第 15 號柱的鋼軌，高速攝影量得，試驗 MGSSYP-1（3-11，2270P、100.2 km/h、24.9 度）；永久變位 768 mm"),
      working_width_m: measured("working_width_m", 1.367, "mwrsf-trp-03-272-13-mgs-syp", "工作寬度 53.8 in（1,367 mm），高速攝影量得，同一試驗 MGSSYP-1（3-11）"),
    }, "報告沒有給可用的值（見型號說明）；" + LENGTH),
  },
  {
    id: "barrier.new_jersey", class: "barrier", label: "紐澤西型混凝土護欄（永久，半截面）",
    note: "代表試驗：MwRSF TRP-03-177-06 的「NCHRP 350 更新」3-10 試驗（試驗 2214NJ-1）：永久混凝土紐澤西型護欄的半截面（一側）試驗件，底寬 381 mm、頂寬 152 mm、頂端高 813 mm，鋼筋混凝土、以環氧錨固在試驗場地面；試驗車 2002 Kia Rio（試驗慣性質量 1,095 kg），97.9 km/h、26.1 度。這不是 MASH 2016 的 3-11 皮卡試驗，也不是完整的雙面中央護欄；寬度 381 mm 是半截面的底寬。"
      + "報告摘要把永久變位與動態變形都記 NA，這不等於 0，所以動態變形是 unavailable；工作寬度 485 mm 是報告量到的值。對照：可移動式（自由放置，箱梁加勁）的紐澤西型護欄 MASH 3-11 試驗動態變形 838 mm、工作寬度 1,448 mm（TRP-03-372-18），說明錨固與否差別很大；那不是本型號。台灣的混凝土護欄標準圖沒有取得。（出處：mwrsf-trp-03-177-06-nj-permanent、mwrsf-trp-03-372-18-nj-pcb、fhwa-barrier-test-levels）",
    physical: fill(REQUIRED, {
      width_m: measured("width_m", 0.381, "mwrsf-trp-03-177-06-nj-permanent", "半截面試驗件的底寬 381 mm（頂寬 152 mm）；完整雙面中央護欄較寬，報告沒有給"),
      height_m: measured("height_m", 0.813, "mwrsf-trp-03-177-06-nj-permanent", "頂端安裝高度 32 in（813 mm），自試驗場地面量到護欄頂"),
      working_width_m: measured("working_width_m", 0.485, "mwrsf-trp-03-177-06-nj-permanent", "工作寬度 485 mm，試驗 2214NJ-1（1,095 kg 小客車、97.9 km/h、26.1 度）；報告沒有說明量法的細節"),
    }, "報告沒有給可用的值（見型號說明）；" + LENGTH),
  },
  {
    id: "barrier.crash_cushion", class: "barrier", label: "緩衝設施",
    note: "沒有取得任何一種緩衝設施的試驗報告或規格，所有欄位待出處。MASH 對緩衝設施另有試驗矩陣，原文沒有取得。",
    physical: fill(REQUIRED, {}, "沒有取得緩衝設施的出處"),
  },
];
