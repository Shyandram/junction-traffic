// Weather variants: one per physics/weather.js CONDITIONS id, same ids. Every value stays `legacy` (the engine reads it and
// no fetched source gives a representative value for these conditions); the notes record what the sources say about the
// class a condition belongs to. temperature_c and the `ice` flag of CONDITIONS have no field, so snow and ice differ from the
// others by the notes only (snow still differs by its own snow_mm_h; ice differs from clear only by visibility and cloud cover).
import { pick } from "../legacy-entries.js";

const FIELD_KEYS = ["rain_mm_h", "snow_mm_h", "visibility_m", "cloud_cover"];

function weather(id, label, note, extra = {}) {
  const key = id.slice("weather.".length);
  return {
    id, class: "weather", label, note,
    physical: Object.fromEntries(FIELD_KEYS.map(field => [field, pick(field, [["weather_conditions", key, field]], extra[field])])),
  };
}

export const VARIANTS = [
  weather("weather.clear", "晴（預設）",
    "預設型號，沿用現有引擎的值（legacy），取自 physics/weather.js 的 CONDITIONS.clear。沒有取得晴天的能見度出處。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
  weather("weather.cloudy", "陰",
    "沿用 CONDITIONS.cloudy（legacy）。沒有取得陰天的能見度或雲量出處。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
  weather("weather.rain", "雨",
    "沿用 CONDITIONS.rain（legacy）：6 mm/h。氣象署警特報說明（cwa-warning-definitions）只定義大雨（時雨量 40 mm 以上，或 24 小時 80 mm 以上），沒有定義小雨與中雨，所以 6 mm/h 沒有出處，只知道它低於大雨的時雨量門檻。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
  weather("weather.heavy_rain", "大雨",
    "沿用 CONDITIONS.heavy_rain（legacy）：40 mm/h。這恰好等於中央氣象署「大雨」的時雨量門檻（cwa-warning-definitions：時雨量 40 mm 以上，或 24 小時 80 mm 以上），所以是大雨等級的下限，不是典型強度，也不是氣象署的「豪雨」（24 小時 200 mm 以上，或 3 小時 100 mm 以上）；規格書把這個 id 稱為「豪雨」，名稱與氣象署不同。數值是引擎的值，保留 legacy。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
  weather("weather.fog", "霧",
    "沿用 CONDITIONS.fog（legacy）：能見度 120 m。WMO 的霧定義是能見度低於 1,000 m（hko-fog-explained 轉述），120 m 在這個範圍內，但頁面沒有濃霧的門檻，也沒有取得台灣的霧分級；120 m 的來源仍是引擎。", {
      visibility_m: "霧的部分（霧時就是霧本身）",
    }),
  weather("weather.snow", "雪",
    "沿用 CONDITIONS.snow（legacy）：雪 3 mm/h。CONDITIONS 另帶 temperature_c = −2，尚無欄位。沒有取得降雪強度與能見度的出處。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
  weather("weather.ice", "結冰",
    "沿用 CONDITIONS.ice（legacy）：沒有降水，能見度 8,000 m。CONDITIONS 另帶 temperature_c = −4 與 ice = true（路面起始有冰），這兩項尚無欄位，所以這個型號與 weather.clear 的差別不在欄位值，只在這段說明。", {
      visibility_m: "霧或霾的部分；降水消光由 effectiveVisibility 另加",
    }),
];
