// Road surfaces. surface.dense_asphalt is the engine's own table (physics/weather.js SURFACE_MU, "passenger tyres on asphalt")
// and stays entirely `legacy`: the engine reads it, so a sourced alternative is recorded in the note and in
// notes/environment.md, never swapped in. The other surfaces have no tyre friction in any source that was fetched, so their
// friction and drainage fields are `unavailable` (the pendulum and skiddometer numbers in the notes are not tyre
// friction coefficients and are not converted: ASTM E303 says pendulum readings do not necessarily correlate with other
// friction measures).
import { pick } from "../legacy-entries.js";
import { fill, requiredFor } from "./environment-common.js";

const STATES = ["dry", "damp", "wet", "flooded", "snow", "slush", "ice", "wet_ice"];
const friction = Object.fromEntries(STATES.flatMap(state => [
  [`mu_peak_${state}`, pick(`mu_peak_${state}`, [["weather_surface", `state_${state}`, "peak"]], "乘用車胎在瀝青路面；程式沒有附出處")],
  [`mu_slide_${state}`, pick(`mu_slide_${state}`, [["weather_surface", `state_${state}`, "slide"]], "乘用車胎在瀝青路面；程式沒有附出處")],
]));

const REQUIRED = requiredFor("surface");
const NONE = what => `沒有取得${what}的輪胎摩擦係數；物理層不從別的鋪面借值（尤其不把密級配瀝青的表當作此鋪面）`;

export const VARIANTS = [
  {
    id: "surface.dense_asphalt", class: "surface", label: "密級配瀝青（預設）",
    note: "預設型號，沿用現有引擎的值（legacy）。physics/weather.js 的 SURFACE_MU 只有一張「乘用車胎在瀝青路面」的表，不分材質，所以整張表當作密級配瀝青的預設；道路等級係數（橋、山區等）在 LEGACY.weather_surface 的 road_* 列，尚無欄位。"
      + "對照出處但不替換（引擎讀這張表）：VTI 報告 980（瑞典，Surface Friction Tester：自動灑水、花紋測試胎、70 km/h、約 15 ± 2 % 滑移）量到新鋪面的濕摩擦分布中最常見的級距是 0.65 到 0.70（不到 20 % 的路段，不是範圍；約 5.5 % 的新鋪面低於 0.53）；引擎 wet 峰值在速度 0 時是 0.72，在 70 km/h、水膜 0 到 1.5 mm 經 tyreFriction 算得 0.709 到 0.683，與最常見級距同一量級（0.709 略高於 0.70），沒有看到衝突，但兩者的輪胎與水膜條件不同，不要求相等。"
      + "引擎 ice 的滑動值 0.09 高於 NASA（Horne 1969）在 18 °F 結合緊密的薄冰上、50 mph、光面測試胎鎖死輪量到的 0.04（無溝槽）與 0.08（有溝槽）瀝青鋪面，列為出處衝突：輪胎與冰況不同，引擎值保留。乾、潮濕、積水、雪、雪泥、濕冰沒有可對照的出處。（出處：vti-report-980-friction、nasa-sp5073-horne-wallops、macnabb-1996-ice-friction）",
    physical: {
      ...friction,
      drainage_factor: pick("drainage_factor", [["weather_surface", "defaults", "drainage_factor"]], "waterFilmDepth 的預設引數，呼叫端不傳"),
    },
  },
  {
    id: "surface.porous_asphalt", class: "surface", label: "排水性瀝青",
    note: "沒有取得排水性瀝青的輪胎摩擦、排水係數或紋理深度。定性對照：NASA（Horne 1969）的跑道試驗中，高速濕路面的穩態制動摩擦隨平均紋理深度增加（紋理 0.12 mm 對 0.19，到 0.32 mm 對 0.4；80 mph、光面測試胎、0.02 in 水膜），開放紋理的鋪面在濕與積水下抗滑較好；這是跑道新鋪面，不是排水性瀝青的量測。（出處：nasa-sp5073-horne-wallops）",
    physical: fill(REQUIRED, {}, NONE("排水性瀝青")),
  },
  {
    id: "surface.cement_concrete", class: "surface", label: "水泥混凝土",
    note: "沒有取得水泥混凝土路面的輪胎摩擦係數；Nassiri（2018）的素混凝土擺錘值只在長條圖，內文沒有數值。（出處：nassiri-2018-wet-markings）",
    physical: fill(REQUIRED, {}, NONE("水泥混凝土")),
  },
  {
    id: "surface.interlocking_pavers", class: "surface", label: "連鎖磚",
    note: "沒有取得連鎖磚的輪胎摩擦係數。VTI 報告 980 表 4 轉引的 PFT 手推儀量測（表面乾濕沒有註明，不是輪胎煞車；報告引入該表時談的是冬季，不同鋪面材料的熱性質不同，有的會結霜、有的不會，表中數字是否為冬季狀況沒有說明）：灰色鋪磚 0.25 到 0.35、柏油街道與自行車道 0.64 到 0.68；同一報告指出平滑的鋪磚與混凝土表面在潮濕時摩擦可能很低。這些數字不放進欄位。（出處：vti-report-980-friction）",
    physical: fill(REQUIRED, {}, NONE("連鎖磚")),
  },
  {
    id: "surface.road_marking", class: "surface", label: "標線（熱熔型）",
    note: "沒有取得標線的輪胎摩擦係數。擺錘讀數（BPN、SRV）不是摩擦係數，ASTM E303 說明擺錘值與其他摩擦量測不一定相關，所以不換算也不放進欄位。對照數字，每筆的條件不同，不能互相比較："
      + "（量測）預成型 3D 熱塑性標線在英國校園的瀝青基底上，12 個月後乾 81.3、濕 68（Purohit 2020）；（量測）美國校園的油漆標線現場，乾 84 與 88、濕 48 到 70，TSR 滑塊（Nassiri 2018），該研究說擺錘不模擬煞車與轉彎，且騎車者在濕標線上轉彎與煞車時多給不安全評分；"
      + "（要求）臺北市工程施工規範修正條文：熱處理聚酯標線施工後潮濕狀態 BPN 65 以上，現行條文為 45 以上；（要求）VTI 報告 980 建議標線摩擦 0.50 以上（SFT 或 PFT）。（出處：aston-2020-preformed-thermoplastic、nassiri-2018-wet-markings、taipei-02898-marking-spec、vti-report-980-friction、astm-e303-scope）",
    physical: fill(REQUIRED, {}, NONE("標線")),
  },
  {
    id: "surface.steel_cover", class: "surface", label: "鋼板與鑄鐵人孔蓋",
    note: "沒有取得鋼板或人孔蓋的輪胎摩擦係數，也沒有取得鋼板的任何量測；只有鑄鐵人孔蓋的擺錘數字：19 座使用中的人孔蓋 BPN 原為 30 至 40，雷射加工後 60 以上，4 季後仍在 55 以上（工商時報 2026 報導，未說明乾濕）；交通部公路局預告修正《公路用地使用規則》，要求 900 平方公分以上未下地的人、手孔蓋抗滑值 50 BPN（TVBS 2026 報導，預告草案）；Chou 與 Lee（2011）摘要：多數使用中的鑄鐵人孔蓋抗滑不足，新鑄的都良好。VTI 報告 980 的瑞典自行車道量測也指出標線、井蓋與異質鋪面的摩擦低於柏油。BPN 不是輪胎摩擦係數，不換算。（出處：ctee-2026-07-manhole-laser、tvbs-2026-06-manhole-50bpn、chou-lee-2011-manhole-skid、vti-report-980-friction、astm-e303-scope）",
    physical: fill(REQUIRED, {}, NONE("鋼板與人孔蓋")),
  },
];
