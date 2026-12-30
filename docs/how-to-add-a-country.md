# 怎麼加一個國家（以日本為例）

每個國家一份資料檔，放在 `studio/js/countries/`。現在有 `tw.js`、`gb.js`、`us.js`，加上 `other.js`（沒有資料檔的國家，中性外觀）。日本目前落在 `other`，**這份文件沒有加入日本**。

## 步驟

1. 複製 `other.js` 成 `jp.js`，`code: "JP"`、`name: "日本"`、`note: null`。每個值寫出處；查不到的寫「假設」。
2. 在 `index.js` 匯入，加進 `COUNTRIES`（順序就是判斷順序）。
3. 填 `outline`：`whole`（整個國家，外觀和標線用；可寫 `boxes` 或 `rings`）、`inside`（邊界內側，匯入器的路口規則、流量、時區和機車比例用）、`outlying`（離島，只用於號誌秒數）。靠左國家若和靠右鄰國相接，`whole.side: "left"`。
4. 回答 `index.js` 的 `QUESTIONS` 每一題。漏一題，`countries.test.mjs` 會失敗。
5. 資料檔放不下的東西（見下一節）另外做。
6. 測試：`node --test studio/js/countries/countries.test.mjs`，再跑 `studio/js` 與 `research` 的測試。台、英、美的場景包雜湊要不變。

## 日本要填的內容

| 欄位 | 要填什麼 |
|---|---|
| `outline` | 本州、北海道、九州、四國；沖繩等離島放 `outlying`。靠左 |
| `side`、`units`、`zone` | `"left"`、`null`（公制）、`Asia/Tokyo` |
| `signal`、`lampIntensity_cd`、`mastArms`、`timing`、`walk`、`signalPlan` | 橫式燈箱與位置、紅黃綠燈的光度（燭光）、黃燈與全紅、行人燈閃爍與清除速度 |
| `priority`、`crossing`、`laneDropTurns`、`basis` | 無號誌路口誰先走、停止線離斑馬線多遠。**這是駕駛規則，要使用者簽核** |
| `lines`、`paintBorrow`、`yellowLines`、`stopLine_m`、`cycleMarks` 等 | 標線。`lines` 選一套現有畫法（"TW"、"GB"、"US"），都不像就要在 `imported-lines.js` 加一套 |
| `signs` | 有哪些牌面、尺寸。圖樣要另外畫或取得授權 |
| `trees`、`postBox`、`busStop`、`lamps`、`hoarding`、`shopSigns` | 街道物 |
| `bodies`、`paint`、`fleet`、`beacon`、`signalsOnApproach` | 車型比例（含輕自動車）、車色、空白車牌與當地勤務車配置、警示燈 |
| `houseTypes`、`usualHeight_m`、`wallRegion`、`abroad` 等 | 房屋 |
| `wreck`、`demand`、`mix`、`guide` | 事故清除時間、各級道路日流量、機車比例、設計值 |

## 資料檔以外

- **房屋類型與城鎮**：`scenery/house-types.js`（每個類型和城鎮寫自己的國家）。要讓 `houseTypes: true` 有東西可放，得先加日本的類型。
- **牌面圖樣**：`render/sign-art.js`。新的郵筒或站牌形狀在 `render/street-furniture.js`（`postBox`、`busStop` 目前認得英美兩種）。
- **標線新畫法**：`render/imported-lines.js`、`road-markings.js`、`bus-lane-marks.js`。
- **號誌若不是直式三燈**：`render/signal-places.js`。
- **車輛模型**：`studio/assets/meshes/index.json` 的 `countries`（車牌等）。
- **通行側**：匯入器已由 `research/driving-side.mjs` 依位置判定。

## 注意

- 台灣以外不可默默借用台灣的值。抄了哪一國就寫明「假設」。
- 三個判斷範圍刻意不同（`whichCountry` 回傳 `code`、`inside`、`law`），邊界和離島會有差別。
- 國家代號只寫在 `countries/` 和 `places.js`。
