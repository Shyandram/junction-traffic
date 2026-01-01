# 地圖優先的工作室介面：設計規格

日期：2026-12-09。狀態：已依審查修訂（2026-12-09）；第 10 節是控制者已決定的事項（使用者可否決）；M1 實作中。審查修訂的重點：地圖頁開啟時的鍵盤與 WebGL 守衛（7.4）、不動 `region-map.js`、台中地點的座標來源（6.3）、可注入圖片工廠的圖磚層（M1 測試 4）、冒煙的圖磚封鎖處理（7.2）、圖磚並行數 2 至 4、M2 自帶道路解析、無障礙的清單檢視與焦點順序（8.4）。

## 0. 一頁摘要

使用者要求（2026-12-08 原話）：「介面加入地圖的功能，概念是打開初始頁面點開各個地圖或範例類型、或是世界地圖，然後整個畫面都是地圖像是 google map or google earth，也參考 everycitymap 的呈現」。

本文的建議，一句話：**開啟工作室先看到「起始頁」（世界地圖、真實地點、範例、近期執行四類卡片）。點進任何一張，整個畫面變成地圖（Google Maps 式的滿版平移縮放）。縮到街道層級再點場景，畫面從地圖斜起變成現有的 3D 場景（「潛入」），不做地球儀。**

四個關鍵決定：

1. **沒有地理位置的範例（路口、交流道、行人、碰撞等 114 個核心案例與 4 個沙盒情境），畫在一張「示範地圖」上。** 這是同一個地圖引擎的平面模式：不用圖磚，座標是示意的，按案例分類排成「街區」，每個案例畫成它自己的道路形狀縮圖。不把範例硬放在某個真實地點（那會暗示它是該地的實測，違反本專案「不誇大」的原則）。
2. **底圖用 OpenStreetMap 標準圖磚加 CSS 濾鏡，兩個主題「墨」（Ink）與「夜」（Night）；M1 只出墨。** 有完整本機 OSM 快照的 6 個地點，街道層級改用我們自己的向量繪製（M2，同一組配色），場景本身仍由現有 WebGL 渲染器畫。
3. **圖磚來源可設定**（環境變數），預設仍是 OSM 標準圖磚；**不快取、不預抓、不離線使用圖磚**，因為官方政策明文禁止（第 7.1 節）。離線時退回「無底圖」模式：經緯網格加地點圖釘，仍可用。
4. **不加入程式庫、不新增 npm 套件。** 地圖引擎 `map-core.js` 是**新寫的程式碼**，M1 完全不動 `region-map.js`（與它重複的部分留到 M3 去重）。第一階段（M1）只動 JS 顯示層，不碰 C++ 核心，檔案幾乎全是新增。

示意頁：`docs/superpowers/specs/assets/2026-12-09-map-first-ui-mock.html`（純 HTML，無外部資源，用瀏覽器直接開；起始頁與滿版地圖、墨／夜切換、圖釘按鈕與側欄的外觀示意，地圖是程式畫的假資料）。

## 1. 現況盤點

行號以本分支起點 `a54d0fa`（main）為準。

### 1.1 起始畫面與選場景

| 項目 | 位置 | 現況 |
| --- | --- | --- |
| 起始畫面 | `studio/index.html:143-149`（`#emptyState`） | 只有一張卡：「選擇場景，開始模擬」與一顆「從模板開始」按鈕。載入任何來源後由 `setSource` 隱藏（`studio/js/main.js:217`） |
| 起始按鈕的接線 | `studio/js/ui/workspace-layout.js:122`（`getElementById("openSceneLibrary")` 的 click） | 開「場景與設定」抽屜的「情境」分頁。**這行對 null 沒有防護**：換掉起始畫面時，若 `#openSceneLibrary` 不在頁面上會丟 TypeError（第 8.3 節） |
| 選場景 | `studio/js/ui/scenario-library.js`（`ScenarioLibrary`，類別下拉、搜尋、每頁 12 張卡）；`main.js:161` 建立 | 沙盒情境 4 個（`SANDBOX_TOPICS`，`scenario-library.js:4`）加核心案例；核心案例清單來自 `studio/catalog.mjs` 的 `CORE_CATALOG` |
| 目錄大小 | `studio/catalog.mjs:200`（`CORE_CATALOG`） | 114 個入口，15 個分組（道路事件 24、道路與號誌 16、研究報告 13、碰撞與損壞 11、車輛控制 9、走廊重播 9、核心互動示範 8、感測與天氣 7、行人與穿越 4、自駕互動 v1 4、即時核心 4 等）。研究報告與四個需要檔案的入口不進案例庫（`scenario-library.js` 的 `setCore`） |
| 已存執行結果 | `main.js:354`（`renderRuns`）；每筆有 `name`、`osm`（實景快照路徑，`main.js:372`）、`title` | 只是「情境」分頁底部的清單。**`run.osm` 讓執行結果可以對應到地點**（第 3.3 節用） |
| 從地圖建立場景 | `main.js:1481`（`enableRegionMap`）、`studio/js/ui/region-panel.js`（349 行）、`studio/index.html:23,46` | 頂列「地圖框選」按鈕與情境分頁卡片；整個 `.stage` 換成地圖，搜尋、拉框、預覽、開始模擬。設計見 `docs/superpowers/specs/2026-12-06-region-select-ui.md` |
| 座標選址表單 | `studio/js/ui/core-panel.js:564`（`從地圖匯入場景` 的 `details`）；`loadSiteOptions` 在 `:575` 附近 | 核心分頁的「進階・座標選址」。`loadSiteOptions({site, osm, half, ...})` 可以預填整份表單 |
| 地名搜尋 | `studio/geocode.mjs`（47 行，Nominatim，每秒最多一次，快取 128 筆）；`server.mjs:58`（`POST /geocode`） | 只回 `{label, lat, lon, bounds?}`，最多 8 筆 |
| 路由掛載樣式 | `server.mjs:777`（`builderRoutes(request, response, route, send)`） | 新路由可用同一個樣式掛一行，不必改 `server.mjs` 主體 |

### 1.2 `region-map.js`：已經有的地圖

341 行，`createRegionMap`（`:101`）。

| 能力 | 位置 | 說明 |
| --- | --- | --- |
| 網路麥卡托投影 | `:14-22`（`mercator`、`geographic`）；`TILE_SIZE = 256`、`MAX_ZOOM = 19`（`:5-6`） | 緯度夾在 `MAX_MAP_LATITUDE`（`studio/js/region-bounds.js`） |
| 圖磚層 | `:50-99`（`tileLayer`） | 只載入畫面上的圖磚；同時最多 2 張進行中（`inFlight >= 2`）；離開畫面的圖磚移除。**網址寫死** `https://tile.openstreetmap.org/…`（`:69`） |
| 平移、縮放 | 指標拖曳 `:253-`；滾輪 `:290`（每 100 ms 一級）；鍵盤 `+`/`-`、方向鍵、Shift 加大步（`:304-`） | 整數縮放級，無動畫；容器 `role="region"`、`tabindex=0`，有 `aria-label` |
| 飛到某處 | `focusPlace`（`:202`） | 有邊界框就縮放到範圍，否則 zoom 15 |
| 疊圖 | `paintRoutes`（`:128`）、`paintBox`（`:174`） | 只有「選取框」與預覽路線兩種，沒有通用的圖釘或多邊形層 |
| 版權 | `region-panel.js:76` | 「© OpenStreetMap contributors」，永遠可見 |

缺：圖釘與叢集、可設定圖磚網址、主題、平面（無圖磚）模式、平滑縮放動畫、與 3D 場景的轉場。

### 1.3 哪些有座標，哪些是合成的

**真實地點（有座標，有 OSM 快照）：** 座標與授權取自 `research/fixtures/place-*/README.md` 與 `sources.json` 的描述欄位（沒有讀資料檔內容）。

| 目錄 | 地點 | 座標（WGS84） | 範圍 | 授權（來源記錄） |
| --- | --- | --- | --- | --- |
| `place-a05` | 桃園春日路與民光東路 | 25.006206, 121.312167 | 北緯 25.0044–25.0080 | OSM ODbL 1.0 |
| `place-a05-walk` | 同上，人行道版 | 同 A05 | 同 A05 | OSM ODbL 1.0 |
| `place-bridge-tunnel` | 花蓮台 9 線仁水隧道與清水溪橋 | 24.2203678, 121.689306 | 半寬 150 m；快照 121.682–121.714, 24.214–24.243 | OSM ODbL 1.0 |
| `place-chicago-pilsen` | 芝加哥 Pilsen 四向停車 | 41.8560622, -87.6612638 | 半寬 65 m | OSM ODbL 1.0 |
| `place-london-bloomsbury` | 倫敦 Bloomsbury | 51.5238, -0.1295 | 半寬 80 m | OSM ODbL 1.0 |
| `place-london-hammersmith` | 倫敦 Hammersmith 轉向箭頭 | 51.4927889, -0.2248026 | 半寬 80 m | OSM ODbL 1.0 |
| `place-oxford-the-plain` | 牛津 The Plain 圓環 | 51.7500, -1.2440 | 四側各 100 m | OSM ODbL 1.0 |
| `place-taichung-route300` | 台中 300 路公車廊道 | 24.15635, 120.661 | 半寬 245 m（`sources.json` 的 `selection`） | OSM ODbL 1.0；站牌與班表為政府資料開放授權 |
| `place-taichung-yingcai` | 台中英才路 8 路口 | 約 24.1531, 120.6670（`sources.json` 的 bbox 中心） | bbox 120.6640–120.6700, 24.1502–24.1559 | OSM ODbL 1.0 |

資料大小（只量位元組，沒讀內容）：`osm.json` 在 50–270 KB 之間，台中兩處只有軸線或進路子集，沒有完整路網快照，所以不能做街道向量底圖，只放圖釘。`package-site` 預設快照是 `place-a05/osm.json`（`catalog.mjs:309`）。伺服器已有 `GET /studio-api/osm-file/<path>`（`main.js:419` 的 `loadScenery` 使用）可把快照送到瀏覽器。

**合成（沒有地理位置）：**

- 核心案例目錄的 114 個入口（`catalog.mjs`），其中多數用腳本產生的合成走廊。
- 4 個沙盒情境（`junction`、`narrow`、`obstacle`、`crash`）。
- 高速公路交流道模板：G12 設計第 5.2 節列的型式（Y、喇叭、苜蓿葉、堆疊、渦輪、菱形族、SPUI、DDI、部分苜蓿葉、轉接道、雙 C；共 12 種，確切 id 由 `research/freeway-template*.mjs` 為準，圖鑑要讀模板而不是寫死）。**目前它們不在 `catalog.mjs` 裡**；v0.4 計畫（`docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`）只讓其中四種過閘（菱形、部分苜蓿葉、喇叭、苜蓿葉），其餘八種只跑結構測試。圖鑑要標出「可執行」與「僅結構」。
- v1 自駕基準案例：`catalog.mjs:168-177`（E2、S1、L3、P7）與 `port/suite/` 的樣板。
- 自訂場景（蓋路）：`user-scenario:<id>`（`main.js:296`），使用者畫的合成路網。

## 2. 資訊架構

### 2.1 起始頁

起始頁取代 `#emptyState`（同一個位置，同樣在載入來源後隱藏）。版面仿 everycitymap 首頁：標題、滿版淡色背景、一排卡片、一個搜尋欄。

```
Junction Studio
你的交通場景地圖                                      [搜尋城市或地點…]

┌ 世界地圖 ┐ ┌ 真實地點 ┐ ┌ 示範地圖 ┐ ┌ 近期執行 ┐
│  縮圖    │ │ 8 個地點 │ │ 114 案例 │ │ 最近 3 筆│
└──────────┘ └──────────┘ └──────────┘ └──────────┘

真實地點（卡片列，各帶一行說明與授權）
[桃園 A05] [花蓮 仁水隧道] [倫敦 Bloomsbury] …

範例類型（依目錄分組的橫列：路口與號誌 / 高速公路交流道 / 行人與穿越 / 碰撞與損壞 / 道路事件 / 車輛控制 / 感測與天氣 / 自駕互動）
```

四張主卡與「打開」的行為：

| 卡片 | 內容 | 打開後 |
| --- | --- | --- |
| 世界地圖 | 文字與圖示，**不載入圖磚**（起始頁不連外） | 進入滿版地圖（第 3 節），縮放 2，中心在有圖釘的區域；圖釘是真實地點與搜尋結果 |
| 真實地點 | 第 1.3 節的地點，每張卡有名稱、一行說明、授權標示；沒有快照的標示「僅圖釘」 | 進入滿版地圖，飛到該地點（zoom 17），側欄開啟 |
| 範例 | M1：連到現有場景庫（按鈕 `#openSceneLibrary`，開「場景與設定」的「情境」分頁）。M2：示範地圖（平面模式，第 2.3 節，15 個分組） | M1：開場景庫抽屜 |
| 近期執行 | 最近 3 筆已存執行（`app.runs`，來自 `/studio-api/status`） | 直接開啟該筆重播（等同現在點 `data-run-name` 的按鈕） |

卡片列（範例類型）每張卡直接開啟對應場景，等同現有 `ScenarioLibrary` 的 `onCore` 或 `onSandbox`，所以沒有地圖也能用（伺服器沒啟動時，只有沙盒情境與「載入 JSONL」，與現在一致）。

**沒有時鐘（D7，控制者刪除）：** everycitymap 的「Cities across time」列不借用。起始頁沒有會動的元素，地點卡片不帶時區。

### 2.2 「打開」的語意

- **地點：** 在地圖上選圖釘 → 側欄顯示名稱、座標、授權、快照範圍、可用場景（見 3.3）。按「開啟」才載入，不是點圖釘就載入。
- **範例：** 在示範地圖上選一個縮圖 → 側欄顯示說明與選項（沿用 `catalog.mjs` 的 `options`）→ 「開啟」。與現有流程一致（`core-panel` 的選項表單）。
- **近期執行：** 直接開。
- 任何一種開啟成功，`setSource` 照舊執行；地圖退到背景（保留縮放與中心），頂列出現「回到地圖」按鈕（沿用 `regionMode` 的「回到地圖」切換方式，`main.js:1485-1494`）。

### 2.3 沒有地理位置的範例怎麼「像地圖」

三個選項：

| 選項 | 做法 | 優點 | 缺點 |
| --- | --- | --- | --- |
| A. 抽象滿版畫布 | 把範例排在一張平面上，用地圖操作（平移、縮放、圖釘、搜尋），每個範例畫成自己的道路形狀 | 誠實（座標是示意的）；與世界地圖共用引擎與側欄；縮放時由「街區標籤」變成「縮圖」再變成「完整示意圖」 | 要為約 20 種道路形狀寫簡單繪圖函式 |
| B. 放在代表性真實地點 | 例如把「平交道」放在某個真實平交道 | 看起來更像地圖 | **暗示該案例是該地的實測，違反誠實原則**；114 個案例要編 114 個地點；高速公路交流道在台灣的對應位置還要查證 |
| C. 圖庫，點開才進滿版示意圖 | 起始頁是卡片牆，點一張才進單一場景的示意圖 | 最簡單 | 沒有「整個畫面都是地圖」的感覺，只是現有案例庫換皮 |

**建議 A，並保留 C 當作起始頁的捷徑列。** 理由：使用者要的是「整個畫面都是地圖」的體驗，A 以最低的誤導風險給出它；C 已經在起始頁的橫列裡，免費得到。

示範地圖的規則：

- **座標：** 平面座標，單位「格」，原點在中央。畫面清楚標示「示意位置，非真實地點」（頂列徽章），主題固定用藍圖色（第 5 節），避免和真實地圖混淆。
- **街區：** 每個目錄分組是一個街區，標籤字樣用目錄 `group` 原文。街區內案例按目錄順序排成格子（確定性排列，不隨機，這樣同一個案例永遠在同一位置，網址可以分享）。
- **縮放層級：** 遠：街區名稱與點；中：縮圖卡；近：完整道路形狀（約 20 種繪圖函式：十字路口、T 字、圓環、窄路、平交道、橋隧、匝道出口、匯入、交流道 12 型、行人穿越、碰撞點等），按 `catalog.mjs` 的 `id` 前綴與 `group` 對照。對不到形狀的案例用通用圖示，不要硬湊。
- **自訂場景（蓋路）：** 獨立街區「我的場景」，縮圖用 `builder-render.js` 的路網繪製（現有）。
- **交流道街區：** 12 型都列，每張卡標「可執行」或「僅結構」，讀自模板模組與 v0.4 的過閘狀態，不寫死。

### 2.4 與現有面板的關係

- 「場景與設定」抽屜與「檢查器」不變。起始頁與地圖是新的「入口層」，不取代抽屜。
- 「地圖框選」（`region-panel.js`）在 M1 維持原樣，作為側欄裡「在這附近框選新範圍」的目標；M3 才把它的地圖面換成共用引擎（避免 M1 動到它的 349 行）。

## 3. 滿版地圖

### 3.1 版面

```
┌──────────────────────────────────────────────────────────────┐
│ [≡ Studio]  [搜尋城市、地點、範例…            ]   [圖層▾][墨|夜] │  浮在地圖上，半透明
│                                                              │
│                  （地圖：滿版）                               │
│            ●桃園      ●花蓮                 ┌ 側欄 ─────────┐ │
│                                              │ 桃園春日路…   │ │
│        ●倫敦 ●倫敦                           │ 25.0062, 121.3│ │
│                                              │ 授權 ODbL     │ │
│                                              │ [開啟場景]    │ │
│                                  [+][−][◎]   └───────────────┘ │
│ © OpenStreetMap contributors · 圖磚來源 · 回報地圖問題         │
└──────────────────────────────────────────────────────────────┘
```

做法：沿用 `is-region-map` 的樣式（`studio.css:79,358`：隱藏抽屜、`.stage` 佔滿格線），新增 `.is-map-home`，並隱藏 `.transport`（播放列）。頂列保留但改成半透明浮層，因為抽屜按鈕（場景與設定、檢查器）要保持可達。

### 3.2 平移與縮放

- **範圍：** 世界（zoom 0-2）到街道（zoom 19）。`MAX_ZOOM = 19` 沿用。
- **互動：** 拖曳平移（pointer events，滑鼠與單指觸控）、滾輪縮放（每 100 ms 一級）、`+`/`-` 與方向鍵、頂列的 `+`／`-` 按鈕。**M1 沒有雙指縮放，也沒有雙擊縮放。**
- **平滑縮放：** M2。現在與 M1 都是整數級跳變（150 ms 的 CSS transform 過渡與 `prefers-reduced-motion` 一起在 M2 做）。
- **世界環繞：** 沿用現有的 `wrap`（`region-map.js:9`）。
- **範例平面：** 同一套手勢，座標用平面（不做環繞）。

### 3.3 圖釘、搜尋（M1）與足跡、徽章（M2）

- **圖釘（pin）：** 每個真實地點一個圖釘；每個圖釘是 DOM `<button>`（可 Tab 聚焦、可 Enter 開啟，順序見第 8.4 節）。**M1 不做叢集**（審查刪除 `clusterPins` 與它的測試：只有 8 個地點）。
- **足跡（footprint）與執行徽章：延到 M2。** 有快照的地點在 zoom ≥ 15 畫範圍方框；已存執行的 `osm` 路徑與地點清單比對，顯示「N 筆執行」徽章。比對不到的（從地圖框選下載的快照，`studio/runs/osm/*.json`）用快照的原點座標畫圖釘；原點由 M2 自己的解析器取得（`scene.map.coordinate_frame.origin` 是場景檔的欄位，`osm-scenery.js:32` 的 `originOf` 讀的是它；OSM 快照本身沒有這個欄位，見 M2 說明）。
- **搜尋：** 同一個輸入框，兩種來源，用前綴分流不另設模式：
  1. 先比對本機清單（地點、範例名稱、分組），即時顯示，不連網；
  2. 按 Enter 才送 `POST /studio-api/geocode`（Nominatim，頻率限制 1.1 秒，沿用 `geocode.mjs`），結果是臨時圖釘，側欄有「在這裡建立場景」按鈕，呼叫既有的地圖框選流程（M1 以 `app.regionPanel.setOpen(true)` 並 `focusPlace`）。
  
  **不做邊打邊搜**（Nominatim 政策禁止自動完成式查詢，且 `geocode.mjs` 本來就限速）。

### 3.4 側欄

右側浮動面板（窄螢幕變底部抽屜，沿用 `NARROW_WORKSPACE`，`workspace-layout.js:1`）。內容：名稱、座標、授權、範圍、可用場景清單，主要按鈕「開啟」。對一個地點，「可用場景」是：

1. 已存的執行（有 `osm` 比對到的）；
2. 「用此地點開始新的模擬」：呼叫 `core.loadSiteOptions({ site: "<lat>,<lon>", osm: "<路徑>", half: <半寬> })`（`core-panel.js` 附近 `:575`），切到「核心」分頁讓使用者調整交通案例，這與現有「座標選址」是同一條路徑，不另造；
3. 對沒有快照的地點：只顯示資訊，按鈕停用並說明原因。

### 3.5 潛入 3D（Google Earth 的感覺，沒有地球儀）

目標：點「開啟」後，不是閃一下換頁，而是地圖放大、傾斜、變成 3D 場景。

流程：

1. 側欄按「開啟」→ 並行做兩件事：(a) 地圖用 600 ms 縮放到該場景的邊界（zoom 取 18 左右）；(b) 在背景呼叫現有開啟流程（`openRun`、`startSandbox`、或 `openSiteForm` 之後的匯入），畫面用小進度條表示；
2. 兩件事都完成後，3D 視圖淡入（300 ms），相機一開始是 `top` 模式（`camera.js:37`，俯仰固定 1.5 rad），中心與比例對齊地圖（見下），再用 800 ms 轉成 `orbit`；
3. 比例對齊：場景有 `coordinate_frame.origin`（`originOf`），地圖在 zoom z、緯度 φ 的公尺每像素是 `156543.03 * cos(φ) / 2^z`；相機的 `top` 視圖用同一個公尺每像素設定高度。**M1 不做對齊，只做淡入；M3 才做相機對齊**（需要先確認 `Camera` 能設定中心與縮放，M3 第一步是寫一個失敗測試）。
4. 返回：頂列「回到地圖」，相機轉回 `top`，淡出，地圖在原位。

沒有地理座標的場景（範例、自訂）：沒有「潛入」，直接淡入，相機用現有的取景（`frameButton`）。示範地圖上這種情形的轉場是「縮圖放大填滿」，同樣淡入。

reduced-motion（`prefers-reduced-motion: reduce`）：全部直接切換，不動畫。

### 3.6 圖層

M1 沒有圖層選單，只有頂列一個「底圖」開關（`aria-pressed`）：關掉就是純色加經緯網格，同「離線」外觀。以下是之後的圖層，各自隨功能出現：

| 圖層 | 何時 | 說明 |
| --- | --- | --- |
| 地點圖釘 | M1，永遠開 | 8 個真實地點與搜尋結果 |
| 可模擬範圍（足跡） | M2 | zoom ≥ 15 |
| 執行結果徽章 | M2 | 見 3.3 |
| 街道向量（本機快照） | M2 | 只在有快照的地點、zoom ≥ 16 |
| 實景（建物、水域、樹） | 不在地圖上 | 同現有「實景圖層」，在 3D 內控制 |
| 網格 | M2 | 經緯網格 |

M2 起圖層狀態記在 `localStorage`（鍵 `junction-studio.map-layers`），失敗不影響頁面（沿用 `region-panel.js:21` 的 try/catch 寫法）。M1 的底圖開關不持久化。

圖層狀態記在 `localStorage`（鍵 `junction-studio.map-layers`），失敗不影響頁面（沿用 `region-panel.js:21` 的 try/catch 寫法）。

### 3.7 版權列

右下角固定顯示：「© OpenStreetMap contributors」（連到 https://www.openstreetmap.org/copyright）、圖磚來源名稱、「回報地圖問題」（連到 https://www.openstreetmap.org/fixthemap）。**不放在可收合的選單裡**（OSM 政策：不得藏在 UI、開關或畫面外）。圖磚設定為其他提供者時，署名字串由設定檔帶入（第 7.1 節）。

## 4. 視覺風格（借 everycitymap）

everycitymap 的特色（取自首頁文字與主題名稱；地圖畫面本身我沒有看到，所以下面是依主題名稱的推斷，**標 [design choice] 的值都是我們自己的選擇，不是它的規格**）：成品感的地圖藝術、8 個主題（Atlas、Watercolor、Ink Wash、Paper、Ink、Metro、Blueprint、Night）、2D／3D／360 度視角、圖層（地形、水、綠地、區域、街道）、起始頁的「城市＋當地時鐘」卡片。

### 4.1 要做哪些主題

**起步做兩個：「墨」（Ink，淺色）與「夜」（Night，深色）。** 加上「藍圖」（Blueprint）專供示範地圖（第 2.3 節，用來和真實地圖區分）。其餘五個主題不做。理由：墨與夜剛好對應工作室現有的深淺色主題（`studio.css` 的 CSS 變數），不引入新概念。

### 4.2 CSS 濾鏡還是自繪向量

| 縮放範圍 | 畫法 | 理由 |
| --- | --- | --- |
| 世界到區域（zoom 0–15） | OSM 標準圖磚 + 容器上的 CSS `filter` | 沒有全球向量資料，也不能下載 OSM 全球資料；濾鏡成本最低 |
| 街道（zoom ≥ 16），**有完整本機快照的 6 個地點** | 用快照自繪向量（Canvas 2D），蓋在濾鏡圖磚上，範圍外仍是圖磚 | 快照只有 50–270 KB，在瀏覽器解析沒有負擔；可以完全控制配色和線寬，得到「成品地圖」的外觀；也是離線時唯一能看的街道 |
| 場景 | 現有 WebGL 渲染器 | 不重做 |

交界處：zoom 15.5 到 16.5 做 300 ms 淡入淡出；向量補丁邊緣用足跡方框圈出，所以「補丁和圖磚風格不一致」的地方也同時是「這裡有圖資」的提示，不用假裝無縫。

**CSS 濾鏡的限制要說清楚：** 它只能整體改色，不能改線寬或隱藏圖層；「夜」用反相濾鏡，圖磚上的文字會變成淺色字（可讀），但綠地和水域的色相會偏移（用 `hue-rotate` 校正）。成品感不如 everycitymap 的渲染。這是「不能下載資料、不能裝程式庫」前提下的合理折衷。

### 4.3 色盤與線寬 [design choice]

**Ink（淺）**

| 用途 | 值 |
| --- | --- |
| 底色（紙） | `#f4f1ea` |
| 水 | `#cfd9de` |
| 綠地 | `#dfe6d3` |
| 建物填色 | `#e4dfd2`，無描邊 |
| 道路中線墨色 | `#1f2328` |
| 文字 | `#1f2328`，暈邊 `#f4f1ea` 2 px |
| 圖釘 | 填 `#c2410c`，描邊 `#f4f1ea` 2 px |
| 濾鏡（圖磚） | `grayscale(1) sepia(0.18) contrast(1.05) brightness(1.04)` |

**Night（深）**

| 用途 | 值 |
| --- | --- |
| 底色 | `#0f141a` |
| 水 | `#16202b` |
| 綠地 | `#14201b` |
| 建物填色 | `#1b232c` |
| 主要道路 | `#8fa3b8`；次要 `#3a4654` |
| 文字 | `#cdd6df`，暈邊 `#0f141a` 2 px |
| 圖釘 | 填 `#ffb454`，描邊 `#0f141a` 2 px |
| 濾鏡（圖磚） | `invert(1) hue-rotate(180deg) grayscale(0.55) brightness(0.82) contrast(0.95)` |

**Blueprint（示範地圖專用）：** 底 `#12355b`、線 `#cfe3ff`、標籤 `#9cc4f2`、方格線 `rgba(207,227,255,0.12)` 每 64 px 一格。

**線寬規則（向量補丁，單位為 CSS 像素，z 為縮放級）：** `w(z) = base × 1.35^(z − 16)`，夾在 [0.4, 3 × base]。`base` 依 OSM `highway` 分級：`motorway`、`trunk` 2.2；`primary` 1.8；`secondary` 1.4；`tertiary`、`residential`、`unclassified` 1.0；`service`、`track` 0.6；`footway`、`path`、`cycleway` 0.5 並用虛線（4 on, 3 off）。隧道（`tunnel=yes` 或 `layer<0`）用虛線；橋（`bridge=yes`）加 1 px 底襯。圖釘半徑 7 px，選取時 10 px 並出現外圈；觸控目標至少 32 px（沿用地圖框選設計第 2 節的規定）。

文字對比：圖釘標籤與側欄文字對底色的對比至少 4.5:1（兩個主題都要在測試裡以公式驗證，見 M1 的測試）。

### 4.4 圖磚與主題的切換

主題是容器上的 `data-theme="ink|night"`，圖磚容器上套一個 `filter`（**一個容器一個濾鏡**，不要每張圖磚各套，否則 GPU 合成成本倍增）；向量補丁與圖釘用同一組 CSS 變數。預設：跟隨工作室的深淺色設定。

## 5. Google Earth（3D 地球儀）要不要做

**建議：延後，不在 M1 到 M3 內。** 保留「2D 地圖加潛入 3D 場景」的轉場，已經提供使用者要的核心感覺。

理由：

1. **工作量：** 球面網格、麥卡托圖磚貼球面、依距離的細節層級、相機繞球操作，在沒有三維程式庫的情況下（不能裝），要在 `studio/js/render/*` 外再寫一套球面渲染。我估計大約是 M2 的 2 至 3 倍，而且與現有場景渲染器（局部平面 ENU 座標）不共用程式。
2. **政策：** 地球儀在高細節層級會同時請求大量圖磚，這正是 OSM 圖磚政策不鼓勵的用量（第 7.1 節）；要做就得換圖磚提供者，那是另一個決定。
3. **用途：** 工作室的場景都是局部（半寬 50–1500 m）。使用者在世界尺度只需要「找到地點」，平面地圖已足夠。
4. **時機：** 目標是 v0.7（行人、騎士、碰撞）後暫停，不應在顯示層大擴張。

**便宜的替代，列為 M3 的選配：** 起始頁背景放一個「旋轉的地球」示意（把 z2 的世界圖磚用 Canvas 2D 以正射投影逆映射畫到圓盤上，約 150 行），點世界地圖卡片時圓盤攤平成麥卡托地圖。注意：它要讀圖磚像素，需要圖磚伺服器允許跨來源讀取，**我沒有驗證 OSM 圖磚是否帶 `Access-Control-Allow-Origin`，標為 [unverified]**；而且會讓起始頁在載入時就連外，與第 2.1 節「起始頁不連外」衝突。所以只有在使用者明確想要時才做，而且預設關閉。

## 6. 資料與介面

### 6.1 新增伺服器端

- `studio/map-routes.mjs`（新）：樣式同 `builderRoutes`，`server.mjs` 只多一行掛載。
  - `GET /studio-api/map/config` → `{ tiles: { url, attribution, maxZoom, minZoom }, themes: [...] }`；
  - `GET /studio-api/map/places` → 地點清單（6.3）加每個地點的快照是否存在（`fs.access`）與已存執行數。
- 環境變數：`JUNCTION_TILE_URL`（含 `{z}/{x}/{y}`，預設 `https://tile.openstreetmap.org/{z}/{x}/{y}.png`）、`JUNCTION_TILE_ATTRIBUTION`（預設「© OpenStreetMap contributors」）、`JUNCTION_TILE_MAXZOOM`（預設 19）。與 `JUNCTION_GEOCODE_URL`（`geocode.mjs:4`）同一風格。

### 6.2 新增前端

- `studio/js/ui/map-core.js`（新，**新寫，不改 `region-map.js`**；M3 去重）：`mercator`、`geographic`、`tileUrl`、`visibleTiles`、`createTileLayer(host, { urlTemplate, createImage, maxInFlight, onStatus })`（`createImage` 可注入，節點測試不需 DOM）、`createMapView`（平移、縮放、鍵盤、圖釘層、主題變數）、`contrastRatio`。
- `studio/js/ui/map-home.js`（新）：起始頁、滿版地圖、側欄、搜尋、地點清單；純函式 `pinOrder`、`searchPlaces`、`THEMES`。
- `studio/js/ui/map-vector.js`（新，M2）：快照 → 向量補丁（自帶 `highway` 解析，見 M2）。
- `studio/js/ui/map-atlas.js`（新，M2）：示範地圖的排版與繪圖函式。
- `studio/map.css`（新）：全部新樣式；`index.html` 多一行 `<link>`；靜態匯出多收這個檔案。

### 6.3 地點清單

`studio/js/places.js`（新，手寫，不從資料檔推導；放在 `studio/js` 下是因為靜態匯出只收這個資料夾的 `.js`，瀏覽器與伺服器匯入同一份）：

```js
{ id: "place-a05", name: "桃園春日路與民光東路", lat: 25.006206, lon: 121.312167, halfSizeM: 150,
  coordinate: { source: "research/fixtures/place-a05/README.md" },
  snapshots: [{ label: "標準", path: "research/fixtures/place-a05/osm.json" },
              { label: "人行道版", path: "research/fixtures/place-a05-walk/osm.json" }],
  license: "ODbL-1.0", attribution: "© OpenStreetMap contributors" }
```

規則：只列已有 README 或 `sources.json` 載明座標與授權的地點；**座標來源逐地點記錄**：多數在 README，台中路線 300 在 `sources.json` 的 `selection`（精確），台中英才路只有 bbox，座標取中心並標 `approx: true`（測試跳過 1e-4 檢查）。台中兩處沒有完整快照（只有軸線或進路子集），`snapshots` 為空，側欄「開啟」停用並說明。`place-a05-walk` 與 `place-a05` 是同一地點的兩個快照，合併成一個圖釘、兩顆開啟按鈕。測試只讀 README 與 `sources.json` 的描述，不讀資料檔，快照只 `fs.access`。沒有時區欄位（D7 刪除時鐘）。

## 7. 風險

### 7.1 圖磚政策與離線

OSM 基金會圖磚使用政策（https://operations.osmfoundation.org/policies/tiles/ ，我在 2026-12-09 讀取，頁面沒有標日期）重點，以及對本設計的約束：

| 政策 | 約束 |
| --- | --- |
| 「Offline use is not permitted on tile.openstreetmap.org」；禁止預抓與「下載供離線」 | 不做圖磚快取到磁碟、不做預抓、不做離線包。瀏覽器自己的 HTTP 快取不算（政策要求遵守 `Cache-Control`、`ETag`）。離線時圖磚失敗就退回無底圖 |
| 禁止大量下載、z≥14 的大範圍掃描、無頭程式平移縮放 | `tileLayer` 只載畫面內的圖磚（現有行為，保留）；**自動化測試不得對真實圖磚伺服器平移縮放**（第 7.2 節） |
| 須清楚顯示署名，不得藏在選單後 | 第 3.7 節 |
| 須傳送有效的 Referer，不得被代理剝除 | 瀏覽器直連圖磚，不經工作室伺服器代送（保留 Referer）。**注意：** 工作室在 `127.0.0.1:4400` 跑，Referer 是本機網址；政策要求「有效」，我無法確認本機來源是否被接受，標 [unverified]，是要使用者決定的理由之一（第 10 節 D3） |
| 須設定明確的 User-Agent（瀏覽器直連時由瀏覽器提供，無法自訂） | 若改走伺服器代理，必須用可聯絡的 User-Agent 並遵守快取；這是一個要避免的複雜度 |
| 建議圖磚網址可設定，不必更新軟體就能換 | 第 6.1 節的環境變數 |
| 政策只涵蓋標準圖磚；可換託管供應商、商用供應商或自架；向量圖磚可離線，視供應商條款 | 公開發布版預設應換成明確允許應用內使用的供應商，或要使用者自帶網址 |

結論：**目前「本機自己用」的規模符合輕度使用。公開發布時不要預設指向 `tile.openstreetmap.org`。** 建議公開版的預設是「無底圖（網格＋圖釘＋本機向量補丁），圖磚來源由使用者在設定填入」，並在 README 說明。本機自用版維持 OSM 預設。這與已決定的「公開版本另開新 repo、Apache-2.0」相容（第 10 節 D3）。

現有程式在這點上的差距：`region-map.js:69` 把網址寫死；同時進行中上限 2（保守，符合政策精神）。

### 7.2 與瀏覽器驗收的衝突

`studio/browser-smoke.mjs:1423` 用 `Network.setBlockedURLs` 擋下所有非本機的 http(s)，並記錄 `externalRequests`（`:1401-1403`）；多個案例斷言「沒有對外請求」。因此：

- 起始頁**不得**載入圖磚（所以世界地圖卡片不用縮圖，只有文字與圖示）；
- 進入滿版地圖才會請求圖磚。冒煙的封鎖會讓圖磚請求失敗，**瀏覽器會把失敗的載入寫進主控台錯誤**，並且 `externalRequests` 會記下圖磚網址。所以 `map-home` 案例要：(a) 只過濾圖磚主機的主控台錯誤與對外請求，其他錯誤與請求照常失敗；(b) 斷言離線退回的外觀；(c) 結束前把圖磚請求從 `externalRequests` 移除，不讓檔尾的總斷言失效；
- **旗標預算：** `browser-smoke.mjs` 目前每個獨立案例各有 `xxxOnly`、`runXxx` 兩個旗標，並要加進 `standalone`。`map-home` 照做：`mapHomeOnly = args.case === "map-home"`，`runMapHome = !args.case || mapHomeOnly`，加入 `standalone`。它排在所有案例最後，並自己重新載入 `base`（不繼承前面案例留下的場景）；
- 既有七個案例從 `base` 載入，起始頁必須在同一個 `#emptyState` 位置，且不遮住頂列的抽屜按鈕，否則所有案例都會壞。這是 M1 的硬性驗收（現有案例零修改通過）。

### 7.3 效能

| 項目 | 預算 | 作法 |
| --- | --- | --- |
| 圖釘 DOM | M1 最多 8 個，搜尋結果最多再 8 個 | 沒有叢集（審查刪除）；超過 200 個時再設計 |
| 圖磚 | 畫面內 ≤ 約 40 張；同時進行中 2–4 張 | 目前上限 2，M1 用 3（OSM 政策未規定上限，審查要求不超過 4，不用 6）；圖片工廠可注入，測試不需 DOM |
| 濾鏡 | 每個地圖一個容器濾鏡 | 見 4.4 |
| 向量補丁 | 每地點 ≤ 約 5,000 線段 | 解析一次，依主題與縮放級距離屏繪製成點陣，縮放時用 transform 縮放，每跨 1 級才重畫 |
| 起始頁縮圖 | 不連網 | Canvas 2D 本機繪製 |
| 與 3D 渲染並存 | 地圖頁開著時，WebGL 迴圈暫停、全域快捷鍵失效 | 7.4 節的 `app.modalSurface` 鉤子；沿用 `is-region-map` 隱藏 `#viewport` 的做法 |

### 7.4 與現有程式的接線，以及與 v0.6 的衝突（審查修訂）

**阻擋項（審查發現）：地圖頁開啟時，必須讓 WebGL 迴圈暫停、全域鍵盤快捷鍵失效，否則方向鍵、`+`／`-`、Space 會在地圖上轉動 3D 相機、切換播放。** 現況兩處判斷都只認區域地圖與蓋路：

- `studio/js/main.js:~1254`，`frame()` 開頭：`app.regionPanel?.isOpen() || app.builderPanel?.isOpen()`；
- `studio/js/main.js:~771`，全域 `keydown` 守衛，同一個判斷。

做法：新增一個鉤子 `app.modalSurface`（函式，地圖頁開著時回傳 true，由 `main.js` 以一行註冊 `app.modalSurface = () => mapHome.isOpen()`），這兩行各多一個 `app.modalSurface?.() ||`，各改一行。

**M1 對 `main.js` 的全部改動（預算上限 40 行，實作後在報告回報實際行數）：**

| 位置 | 改動 |
| --- | --- |
| import 區 | 1 行：`createMapHome` |
| `~:131` WebGL 失敗 | 現況用 `#emptyState.innerHTML` 覆蓋，會把起始頁整個洗掉。改成：起始頁內容收在 `#homeStart`，失敗時隱藏它並顯示 `#startError`（約 2 行）。這時 `main.js` 會直接 `throw`，所以起始頁本來就不會接線；守衛的目的是留下可讀的訊息而不是半死的按鈕 |
| `frame()`、全域 `keydown` | 各 1 行（上述鉤子） |
| `enableRegionMap` 的 `onToggle` | 1 行：開區域地圖時 `app.mapHome?.setOpen(false)`（必須在它隱藏 `#viewport` 之前） |
| `enableBuilder` 的 `onToggle` | 同一行：既有的 `if (open) app.regionPanel?.setOpen(false)` 旁邊加地圖頁；**互斥的另一半**由地圖頁開啟時（`beforeOpen`）關掉區域地圖與蓋路 |
| `renderRuns` | 1 行：`mapHome.setRuns(runs)`，起始頁的「近期執行」用它 |
| 建立 `createMapHome` | 約 12 至 15 行：根節點、要隱藏的 `#viewport` 與播放列、`layout.closeDrawer`、開啟執行（`openRun`）、開啟地點（`layout.selectTab("core")` 後呼叫 `core.editSite`，它轉給 `loadSiteOptions`；回傳 null 時 `toast`）、`toast` |
| `?home=0` | 0 行：`map-home.js` 自己讀網址，加 `is-compact`（只留標題與「場景庫」按鈕） |

其他：頂列多一個 `#mapMode`（「地圖」）按鈕放在 `index.html`，事件在 `map-home.js` 內接。地圖頁開啟時 `.layout` 加 `is-map-home`（`map.css`，模仿 `is-region-map`：隱藏抽屜、`.stage` 佔滿）。

互斥：地圖頁、區域地圖、蓋路三者同時只有一個開著。三者都會隱藏 `#viewport` 與播放列並在關閉時還原，所以**開啟者必須先關掉別人再隱藏**。冒煙案例 7 涵蓋。

**WebGL 之外的守衛：** `workspace-layout.js:122` 對 `#openSceneLibrary` 沒有 null 防護，所以起始頁保留同 id 的按鈕，不改那個檔案。

| 共用檔案 | v0.6 動作（計畫行號） | 本設計的接觸 | 避免衝突的做法 |
| --- | --- | --- | --- |
| `studio/js/main.js` | T4：`:249` 的 `openSandbox` 呼叫與設定面板；T13：預設引擎與刪 `?engine=`（約 10 行） | 上表的 ≤ 40 行 | 邏輯全在 `map-home.js`。2026-12-08 控制者確認 v0.6 尚未開工，M1 可直接接線，v0.6 之後在其上 rebase |
| `studio/index.html` | T13：不含「離線舊版」等字串（`:523`） | 取代 `#emptyState`、加 `#mapHome`、`#mapMode`、一個 `<link>` | 一個獨立 commit，只動這幾處 |
| `studio/server.mjs` | T2：掛 4 條路由，`shutdown` 加一行（`:890-910`） | 掛 `map-routes`（import 一行、掛載一行） | 只在路由區（`:777` 一帶）加一行，不碰 `shutdown`；測試用臨時埠，**不碰 4400** |
| `studio/browser-smoke.mjs` | T13 可能新增案例 | 新增 `map-home` 案例與旗標 | 見 7.2 的旗標預算；只在檔尾加案例函式與註冊 |
| `studio/js/ui/workspace-layout.js` | 無 | 不動 | 起始頁保留 `#openSceneLibrary` |
| `studio/js/ui/region-map.js` | 無 | **M1 完全不動** | map-core 是新程式碼；M3 才把兩者去重（並在那時才加區域模式的冒煙案例） |
| `studio/catalog.mjs` | v0.5、v0.6 可能新增條目 | 只讀 | M2 圖鑑讀 `CORE_CATALOG` |

### 7.5 其他

- **使用者地點隱私：** 搜尋字串只送 Nominatim（經伺服器），圖磚請求會洩漏看的位置給圖磚提供者（所有網頁地圖都一樣）；README 要說明。
- **授權：** 快照是 ODbL，向量補丁屬衍生顯示，署名照常顯示。台中的站牌與班表有政府資料開放授權，圖釘側欄顯示來源。
- **誠實：** 示範地圖標示「示意位置」；地點側欄標出「快照年代」（`sources.json` 的取得日期），不暗示是即時地圖。
- **快照過期：** OSM 資料會變，足跡方框附「快照日期」。

## 8. 無障礙

### 8.1 鍵盤

- 地圖容器可聚焦（`tabindex=0`、`role="region"`、`aria-label`），方向鍵平移、`+`/`-` 縮放、Shift 加大步（現有，`region-map.js:304-`）。
- 圖釘是真正的 `<button>`，Tab 順序見 8.4（北到南，再西到東）；Enter 或空白鍵開啟側欄；Esc 關側欄並把焦點還給圖釘。
- M1 沒有叢集。

### 8.2 螢幕閱讀器

- 地圖本身是視覺的，所以**提供等價的「清單檢視」，且它是標準的鍵盤路徑**（8.4）：頁面左側的「地點清單」與圖釘同一份資料。螢幕閱讀器使用者不需要操作地圖。
- `aria-live="polite"` 的狀態區播報：「已移到桃園春日路與民光東路，縮放 17」「圖磚無法載入，使用無底圖」「找到 3 個地點」。
- 圖磚圖片 `alt=""` 且 `aria-hidden`（現有，`region-map.js:105`）。
- 側欄用 `role="complementary"` 與 `aria-labelledby`；開啟時移動焦點到標題，關閉時還原。

### 8.3 其他

- `prefers-reduced-motion: reduce`：縮放、潛入、旋轉全部關閉動畫。
- 顏色：圖釘不單靠顏色區分類型，加形狀（圓＝真實地點、方＝範例、三角＝執行結果）。兩個主題的文字對比 ≥ 4.5:1。
- 觸控目標 ≥ 32 px。
- 起始頁卡片是 `<button>` 或連結，標題用 `<h2>`，可用 Tab 與 Enter 完整操作。
- **相容性提醒：** `workspace-layout.js:122` 對 `#openSceneLibrary` 沒有 null 防護（第 1.1 節）；新起始頁必須保留一顆同 id 的按鈕（文字「場景庫」），或同時改那一行。

### 8.4 清單檢視、圖釘順序與焦點順序（審查修訂）

- **清單檢視是標準的鍵盤與螢幕閱讀器路徑。** 地圖頁左側（窄螢幕在上方）永遠有一個「地點清單」，內容與圖釘同一份資料；地圖本身視為視覺輔助，不要求使用者在地圖上用鍵盤找東西。清單項目是按鈕，Enter 開側欄。
- **圖釘有明確順序：** 緯度由北到南，同緯度（差 < 0.01 度）由西到東，同座標依 `id`。順序由純函式 `pinOrder` 決定並有測試；DOM 順序與它一致，`tabindex` 不用正值。
- **焦點順序：** 頂列（返回、搜尋、底圖開關）→ 地點清單 → 地圖面（方向鍵與 `+`／`-` 在此）→ 圖釘（依上述順序）→ 側欄。側欄開啟時焦點移到側欄標題；Escape 關閉並還原到開啟前的元素（清單項目或圖釘）。
- 全域快捷鍵（Space、方向鍵、數字鍵）在地圖頁開啟時一律不作用（7.4 節的守衛）。

## 9. 階段

大小以一個 Sonnet 子代理的工作量估算；「測試」欄列出先寫、先失敗的測試。所有階段不碰 C++ 核心，不碰 `research/` 與 `native/`。

### M1：最小可用（已依審查縮小；小至中）

範圍：起始頁（取代 `#emptyState`，保留 `#openSceneLibrary`）、四張卡片（世界地圖、真實地點、範例、近期執行）、滿版世界地圖（平移、縮放）、地點圖釘、搜尋框（`POST /studio-api/geocode`，按 Enter 才送）、側欄（「開啟」走既有選址路徑）、可設定圖磚網址、永遠可見的 © OpenStreetMap 署名、離線退回（純色主題底加提示）、墨主題（圖磚容器一個 CSS 濾鏡）、從地圖回到起始頁、Escape 關側欄。

**不做：** 叢集、足跡、執行徽章、圖層選單（只有底圖開關）、雙指縮放、平滑縮放、夜主題、示範地圖、街道向量、潛入對齊。**不動 `region-map.js`、`region-panel.js`、`workspace-layout.js`。**

| 項目 | 檔案 |
| --- | --- |
| 地圖引擎（新寫，不抽自 `region-map.js`；M3 才去重） | 新 `studio/js/ui/map-core.js`、`studio/js/ui/map-core.test.mjs` |
| 地點清單（瀏覽器與伺服器共用，放在 `studio/js` 下才會被靜態匯出收進去） | 新 `studio/js/places.js`、`studio/places.test.mjs` |
| 伺服器路由 | 新 `studio/map-routes.mjs`、`studio/map-routes.test.mjs`；`server.mjs` 加兩行（import 與掛載） |
| 起始頁、地圖頁、側欄、搜尋 | 新 `studio/js/ui/map-home.js`、`studio/js/ui/map-home.test.mjs`（純函式部分）、`studio/map.css` |
| 接線（最後做） | `studio/index.html`（起始頁、`#mapHome`、`#mapMode` 按鈕、`<link>`）、`studio/js/main.js`（7.4 節的清單，≤ 40 行）、`<removed-script>`（多收一個 CSS 檔） |
| 冒煙 | `studio/browser-smoke.mjs`：新案例 `map-home` |

先寫、先失敗的測試（`node --test`）：

1. `map-core: mercator and geographic round-trip within 1e-9`（多個緯度，含 ±85）。
2. `map-core: tile url template substitutes z x y and wraps x`（自訂網址、x 環繞）。
3. `map-core: visibleTiles covers the viewport and nothing else`。
4. `map-core: tile layer requests only visible tiles, never more than the concurrency limit`：**注入圖片工廠**（`createImage`），測試用假圖片物件計請求次數，不需要 DOM；平移後離開畫面的圖磚不再請求，沒有預抓。
5. `map-core: tile layer reports offline when every tile fails`、`reports online after a tile loads`。
6. `places: every place has lat, lon, license and a coordinate source`；README 或 `sources.json` 存在；**座標來源逐地點讀取（README 或 `sources.json`），只讀這兩種檔的描述欄位，不讀資料檔**。台中兩處沒有 README，只有 `sources.json`：路線 300 的座標取自 `sources.json` 的 `selection.lat/lon`（精確）；英才路沒有座標，取 `osm.url` 的 bbox 中心，標 `approx`，**不做 1e-4 檢查**。`snapshot` 只 `fs.access`。
7. `places: coordinates agree with the stated site to 1e-4`（非 `approx` 的地點）。
8. `map-routes: default tile config is the OSM standard URL with the attribution`；環境變數覆寫生效；缺 `{z}`、`{x}` 或 `{y}` 的網址被拒絕；`none` 回傳無底圖；`/map/places` 帶 `snapshotAvailable`。
9. `map-home: pins are ordered north to south, then west to east`（鍵盤順序）。
10. `map-home: local search ranks name matches before others and never calls the network`。
11. `map-home: ink theme colours meet 4.5:1 contrast`（公式驗證 4.3 的色盤；主題常數由 JS 套成 CSS 變數，只有一份來源）。
12. 既有 `region-api.test.mjs` 零修改通過（`region-map.js` 沒動，所以是保護線）。

瀏覽器冒煙新案例 `map-home`（`node studio/browser-smoke.mjs --case map-home`；無頭 Chromium 已有 `--password-store=basic`）：

1. 載入 `base`：起始頁四張主卡；**進入地圖前沒有任何對外請求**；頂列抽屜按鈕可點；`#openSceneLibrary` 在。
2. 點「世界地圖」：`.layout.is-map-home` 存在；地圖面寬高等於視窗扣掉頂列（誤差 2 px）；`#viewport` 與播放列隱藏。
3. **圖磚被冒煙的網路封鎖擋下。** 被擋的圖磚載入會在主控台寫錯誤，所以這個案例**只過濾圖磚主機**（`tile.openstreetmap.org`）的錯誤與對外請求，其餘錯誤照樣算失敗；然後斷言離線退回：地圖面 `data-tiles="offline"`、狀態區有播報、圖釘 8 個、署名連結可見且連到 openstreetmap.org/copyright。結束前把這些圖磚請求從全域 `externalRequests` 移除，讓檔尾「沒有第三方請求」的總斷言仍然有意義。
4. **鍵盤隔離（審查阻擋項）：** 地圖開著時按方向鍵、`+`／`-`、Space，3D 相機與播放狀態都不變（`#viewport` 隱藏，焦點在地圖，全域快捷鍵守衛要擋住）；WebGL 迴圈在暫停。
5. 地圖面聚焦後按方向鍵，`data-center` 改變；按 `+`，`data-zoom` 加一；Tab 依「清單、圖釘、側欄」的順序走（8.4 節）；Enter 開側欄；Escape 關閉並把焦點還給圖釘。
6. 側欄「開啟」：切到「核心」分頁，座標欄是 `25.006206,121.312167`，圖資來源欄是 `research/fixtures/place-a05/osm.json`。
7. 與區域地圖、蓋路互斥：開「地圖框選」時地圖頁關閉，反之亦然。
8. 「回到起始頁」按鈕與 `?home=0`。
9. 窄視窗（`Emulation.setDeviceMetricsOverride` 寬 800）：側欄變底部抽屜。
10. 每個案例各截一張圖（起始頁、地圖頁）。既有七個案例零修改通過（單獨跑，見下）。

**實作狀態（2026-12-09，分支 `ui-map-m1`）：** M1 已實作。與上文的差異：地點清單檔是 `studio/js/places.js`（不是 `studio/places.mjs`）；`main.js` 實際變動 31 行（27 增 4 減）；單獨跑 `--case map-home` 與既有各案例都通過。未篩選的整套冒煙在 `builder` 案例失敗（`saved()` 預期資料夾只有 1 個場景，得到 8 個）：前一個案例 `builder-api` 與它共用同一個臨時場景資料夾，這是既有的案例順序問題，與本次改動無關；`builder` 與 `custom-scenario` 單獨跑都通過，所以排在最後的 `map-home` 在未篩選整套中沒有跑到，是單獨跑的。WebGL 失敗守衛（7.4 節）沒有冒煙案例：要在瀏覽器裡讓 `new Renderer` 失敗才測得到。

**驗收：** 上列測試全過；起始頁在伺服器未啟動時仍可用（只有沙盒與 JSONL）；沒有新的 npm 套件；`git diff --stat` 顯示 `main.js` 變動不超過 40 行；`region-map.js` 與 `workspace-layout.js` 的 diff 為空。

### M2：示範地圖、主題、街道向量（中，約 6 個工作日；約 1,100 行）

範圍：示範地圖（平面模式）與約 20 個繪圖函式；夜主題與主題切換；街道向量補丁；搜尋含地名搜尋結果與「在這裡建立場景」；執行結果徽章；雙指縮放；平滑縮放。

| 項目 | 檔案 |
| --- | --- |
| 示範地圖 | 新 `studio/js/ui/map-atlas.js`（排版 `layoutAtlas(catalog)`、繪圖函式表）、`map-atlas.test.mjs` |
| 向量補丁 | 新 `studio/js/ui/map-vector.js`、`map-vector.test.mjs`（固定的合成 OSM 小夾具，**不用 place 快照**） |
| 主題 | `map.css`、`map-core.js`（`setTheme`） |
| 搜尋 | `map-home.js` |

先寫、先失敗的測試：

1. `atlas: layout is deterministic and every CORE_CATALOG entry (minus reports) gets exactly one slot`；
2. `atlas: layout of group g is contiguous and groups do not overlap`；
3. `atlas: glyph table covers every interchange template id exposed by the freeway template module`（缺的明確列為「通用圖示」，測試印出清單，不讓它靜默）；
4. `vector: line width follows w(z)=base*1.35^(z-16) clamped`、`bridge and tunnel styles`；
5. `vector: parses the OSM API 0.6 JSON shape and drops ways without geometry`（合成夾具）；
6. `search: local match ranks places before examples`；Enter 才發 geocode（假的 fetch 計次，輸入 5 個字元只發 0 次）。
7. `vector: highway parser reads only way geometry and tags from the OSM API 0.6 JSON shape`（見下方說明；不依賴 `buildScenery`）。

**M2 要自己寫道路解析。** `studio/js/scenery/osm-scenery.js` 的 `buildScenery`（`:84`）把 OSM 轉成場景用的建物、水域、樹，**不回傳道路**；它同檔的 `originOf`（`:32`）只讀場景的 `coordinate_frame.origin`，不是快照的座標。所以 `map-vector.js` 自帶一個很小的 `highway` 解析（way 的節點座標串加 `highway`、`bridge`、`tunnel`、`layer` 標籤），不重用 `buildScenery`，也不改它。這是 M2 的工作，M1 不碰。

瀏覽器冒煙：`map-atlas`：進示範地圖，徽章「示意位置」可見；縮放後某案例縮圖出現；點案例開側欄；「開啟」後場景載入（用沙盒的 `junction`，不跑核心）；`map-theme`：切到夜，容器 `data-theme="night"`，濾鏡字串與 4.3 一致，署名仍可見；街道向量：進入有快照的地點 zoom 17，補丁畫布有非空像素。


**實作狀態（2026-12-09，分支 `ui-map-m2`）：** M2 已實作，與上文的差異如下。

- **示範地圖**（`map-atlas.js`）：同一個地圖引擎的平面模式（`createMapView({ planar })`，一格等於 `2^zoom / 4` 像素，無圖磚、不環繞），藍圖主題，徽章「示意位置」。街區依分組、卡片依案例庫順序；縮放 3 以下是街區按鈕，4 起每個案例是一張帶道路形狀的卡片（每張都是有標籤的 `<button>`），5 起帶名稱。繪圖函式 24 個基本形狀加 12 個交流道型式，共 37 個含通用圖示（比「約 20 個」多，因為交流道各有自己的形狀）；目前案例庫的 101 個入口都對得到形狀，通用圖示只是後備。範例清單是標準的鍵盤路徑。起始頁的「範例」卡多一顆「範例地圖」，「場景庫」保留；頂列的「範例地圖／世界地圖」開關在兩種模式間切換。「開啟」「先設定」走 `ScenarioLibrary.launch`，與場景庫的卡片同一條路。
- **交流道街區：main 沒有 `research/freeway-template-registry.mjs`**（它在 v0.5 分支上）。新路由 `GET /studio-api/map/interchanges` 在登記表存在時回傳 `listTemplates()`（型式、閘門狀態、說明），不存在或載入失敗時回傳 `registry: false`；此時圖鑑仍列出 12 個已知型式名稱，狀態標「此分支沒有登記表」。沒有任何 Studio 入口能執行交流道型式（`runnable` 為空），所以側欄不給「開啟」並明說原因。v0.5 合併後，這一區會自動顯示登記表的 12 個狀態；有入口帶 `interchangeType` 時才會出現「開啟」。
- **夜間主題：** 頂列「夜間」開關，存 `localStorage`（`junction-studio.map-theme`，讀寫都在 try/catch 內），只存墨與夜。圖磚濾鏡與色盤如 4.3；主題常數是唯一來源（含對比測試）。
- **街道向量**（`map-vector.js`）：自帶 `highway` 解析（節點參照或行內 `geometry`），沒有用到 `osm-scenery.js` 的 `enuProjector`／`originOf`：快照座標本來就是經緯度，直接用 `map-core.js` 的麥卡托投影，所以不需要場景用的 ENU 投影。快照走 `GET /studio-api/map/snapshot?path=`，只放行 `places.js` 清單內的路徑（逐字比對，不拼接使用者路徑）。線寬 `w(z)=base·1.35^(z−16)` 夾在 [0.4, 3×base]，步道與隧道虛線，橋有 1 px 底襯。**與規格的差異：** 沒有 15.5 至 16.5 的淡入淡出（直接在縮放 16 切換）；向量補丁直接在每次繪製時畫在疊圖畫布上，沒有離屏點陣快取（每地點線段數在預算內）；補丁底色填滿快照範圍。
- **足跡與徽章：** 縮放 15 起畫可模擬方框（中心加減半寬），有快照的地點才有；足跡沒有「快照日期」（`sources.json` 的取得日期欄位沒有讀取）。執行徽章只比對 `run.osm` 與地點快照路徑完全相同者；從地圖框選下載的快照（`studio/runs/osm/*.json`）沒有做原點解析與圖釘，**延後**。
- **平滑縮放：** 150 ms 的 transform 過渡（圖磚、網格、疊圖三層從舊比例縮放到 1，圖釘過渡位置），`prefers-reduced-motion` 時不動畫。**雙指縮放與搜尋含地名結果的「在這裡建立場景」按鈕沒有做**（後者 M1 已用「地圖框選」說明取代，M2 未改）。
- **接線：** `main.js` 只多 2 行（`examples`、`onOpenExample`）；`scenario-library.js` 多 `items()` 與 `launch()`；`app.modalSurface` 對兩種模式都成立（`isOpen()`）。

**驗收：** 上列測試與冒煙全過；不連外（圖磚被擋）；M1 案例仍通過。

### M3：潛入對齊、框選合併、收尾（中，約 6 個工作日；約 900 行）

範圍：相機與地圖比例對齊的潛入與返回；把 `region-panel.js` 的地圖面換成共用引擎（框選變成工具）；圖層選單完整版；圖磚來源設定畫面；選配項目（旋轉地球示意、離線陸地輪廓）依使用者決定。

先寫、先失敗的測試：

1. `dive: metres-per-pixel at zoom z and latitude matches 156543.03*cos(lat)/2^z`；
2. `dive: camera top-view parameters reproduce the map scale within 1 %`（先確認 `Camera` 可設定，不行就先記錄並提最小修改）；
3. `region-panel: selection box survives the engine swap`（沿用 `region-api.test.mjs` 與框選相關測試）；
4. 瀏覽器冒煙 `map-dive`：點開啟，轉場期間 `#view` 不透明度由 0 升到 1，結束後相機模式為 `orbit`；`prefers-reduced-motion`（`Emulation.setEmulatedMedia`）時沒有動畫（轉場時間為 0）；「回到地圖」後中心與縮放級還原。

**驗收：** 測試全過；框選行為與合併前逐項相同（既有案例與地圖框選的手動清單）。

### 時程

M1 與 v0.6 並行（純顯示層，檔案幾乎都是新增，接線 commit 等 v0.6 的 T4、T13 合併後）。M2 與 v0.7 並行。M3 視情況，**v0.7 之後暫停前可不做**；暫停時 M1 與 M2 已經完整可用。

## 10. 已決定的事（2026-12-08，控制者決定，使用者可否決）

原第 10 節是「需要使用者決定的事」。使用者尚未逐項回覆；控制者依建議決定如下，下表是決定紀錄，也是 M1 的範圍依據。要否決任何一項，只需指出編號。

| # | 決定 | 內容 |
| --- | --- | --- |
| D1 | 範例的「地圖」 | 示範地圖（平面模式，M2）加起始頁卡片列。M1 的「範例」卡只連到現有場景庫 |
| D2 | 地球儀 | 不做（含旋轉地球示意）。2D 地圖加潛入 3D 場景即可 |
| D3 | 圖磚來源 | 本機自用預設 OSM 標準圖磚；網址、署名、最大縮放可由環境變數設定；公開發布版預設「無底圖」（`JUNCTION_TILE_URL=none`，或靜態版沒有伺服器就沒有設定）。不預抓、不快取、不離線使用 |
| D4 | 主題 | 墨（Ink）與夜（Night）；**M1 只出墨**，夜在 M2。示範地圖用藍圖 |
| D5 | 離線陸地輪廓 | 不做，也不新增資料檔 |
| D6 | 起始頁時機 | 沒有 `?run=`、`?live=1` 時出現；`?home=0` 跳過（只留標題與「場景庫」按鈕，即舊空畫面） |
| D7 | 當地時鐘 | **刪除**。起始頁沒有會動的元素，地點卡片不帶時區 |
| D8 | 地圖框選併入共用引擎 | M3 |
| D9 | 暫停點 | 做完 M2 暫停，M3 留待之後 |
| D10 | 範例縮圖繪圖函式 | M2 做約 20 種；對不到的用通用圖示並列出 |

審查後額外砍掉或延後的項目（M1 不做）：

- 圖釘叢集（`clusterPins` 與它的測試）：現在只有 8 個地點，沒有叢集的需求；搜尋結果最多 8 筆。等資料量到了再做。
- 足跡方框與執行結果徽章：延到 M2（需要快照範圍與 `osm` 比對，連同街道向量一起做）。
- 圖層選單：M1 只有一個「底圖」開關。其餘圖層隨各自的功能在 M2、M3 出現。
- 雙指縮放：M1 沒有。觸控只有單指拖曳與按鈕 `+`／`-`。平滑縮放動畫同樣延到 M2。
- 圖磚同時進行數：2 至 4，M1 用 3，不用 6。

## 11. 這份設計沒做的事

- 沒有看到 everycitymap 的地圖畫面本身，只有首頁文字與主題名稱；第 4 節是依此推斷的設計選擇。
- 沒有驗證 OSM 圖磚的跨來源標頭，也沒有驗證本機 Referer 是否被接受（均標 [unverified]）。
- 沒有讀任何 `research/fixtures` 資料檔的內容，座標與授權來自 README 與 `sources.json` 的描述欄位。
- 12 種交流道的確切 id 沒有逐一列出；圖鑑實作時讀模板模組。
- 沒有讀 `Camera` 的完整 API；M3 的對齊先以測試確認。
