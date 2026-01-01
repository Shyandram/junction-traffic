# 公車、大型車與聯結車（bus、heavy_vehicle、articulated_vehicle 類別）研究筆記

涵蓋 `bus.city`、`bus.coach`、`heavy_vehicle.rigid_truck`、`heavy_vehicle.garbage_truck`、`heavy_vehicle.fire_engine`、`heavy_vehicle.tow_truck`、`articulated_vehicle.semi_trailer`、`articulated_vehicle.full_trailer` 八個型號。資料在 `library/data/variants/{bus,heavy_vehicle,articulated_vehicle}.js`，共用的建構與 R13 處理在 `heavy-common.js`，出處在 `library/data/sources/heavy.js`，車流組成在 `library/data/composition.js`，測試在 `library/heavy.test.mjs`。所有出處都在 2026-11-24 實際打開讀過；沒有取得的資料標 `unavailable`，不用記憶補。

先說結論：這一批的出處比小客車薄。整車規格只找到三份（成運公車 DM、Hino 17 噸鷗翼貨車頁、Hino 曳引車頁）；重心與慣量完全沒有可用的實測；垃圾車、消防車、拖吊車與拖車沒有任何整車規格。所以八個型號裡有五個（`bus.coach`、垃圾車、消防車、拖吊車、全拖車）全是 `unavailable`，這是查不到的結果，不是疏漏。

## 一、代表型號與理由

| 型號 | 代表車款 | 理由 | 依據強度 |
| --- | --- | --- | --- |
| `bus.city` | 成運汽車 MB120NSE 12 米 2 門低地板純電市區巴士 | 交通部掛牌統計下電動巴士廠商市占華德動能 25%、成運 19%（`ctee-2025-12-electric-bus-share`，已對照原文）。**第一名華德的 12 米車規格沒有找到**（只找到 10 米 RAC-700 的第二手報導），所以取市占第二的成運（依 R16，出處沒有說成運不能代表）。沒有市區公車車款銷量，也沒有電動占市區公車的比例 | 弱：不是最大宗廠商；用電動車代表市區公車沒有統計 |
| `bus.coach` | 沒有選定（全部 unavailable） | 組成表把營業遊覽車 13,846 輛（占大客車 46.7%）對應到本型號，所以它必須代表遊覽車；沒有取得任何台灣遊覽車整車規格（Hino RM 360P、RN8J 只有底盤，車身由車體廠打造；程達車體的整車規格沒有找到），也沒有遊覽車廠牌銷量。成運 12 米城際巴士是不同區隔（電動公路客運），不替代 | 無 |
| `heavy_vehicle.rigid_truck` | Hino 500 系 17 噸鋁合金波浪鷗翼貨車（GH8JT8A-UGF，4x2） | 和泰商用車為 2025 年 3.49 噸以上市場第一（6,611 輛、37.6%，`ucar-2026-01-hotai-outlook`，報導歸給和泰商用車，沒有明說是 Hino 一個品牌）；大貨車登記 176,540 輛。沒有噸位或車款排名；同篇報導說 2026 年「主力 5 噸車需求持續」，但 Hino 300 系 5 噸車（總重 5,000 kg、底盤全長 4.67 至 5.97 m，`hino-tw-300-5t`）依第 3 條（大貨車：總重逾 5,000 kg，或逾 3,500 至 5,000 kg 且全長逾 6 m）多半是小貨車，不屬本類別，所以不取 5 噸級；選這一款是因為它是 Hino 目錄中唯一有整車尺寸與完成車重的大貨車頁面 | 弱：不是銷量證據 |
| `heavy_vehicle.garbage_truck`、`fire_engine`、`tow_truck` | 沒有選定 | 垃圾車全國約 5,500 輛（報導背景數字）；消防車與拖吊車沒有全國數；三者都沒有台灣整車規格頁 | 無 |
| `articulated_vehicle.semi_trailer` | Hino 700 系 4x2 曳引車（SH1EESA-DFAPEAA，聯結總重 35 t） | 同上的和泰第一；35 t 與道路交通安全規則第 38 條半聯結車 35 t 上限相符；曳引車登記數與車款排名都沒有（大貨車欄含曳引車） | 弱 |
| `articulated_vehicle.full_trailer` | 沒有選定 | 全聯結車沒有登記數、車款或規格 | 無 |

## 二、出處與讀法

| 出處 | 種類 | 怎麼讀的 | 用在 |
| --- | --- | --- | --- |
| `tw-road-traffic-safety-rules` | regulation | curl 取全國法規資料庫第 38 條與整部規則的 HTML 讀原文：第 2、3 條定義與分類、第 37 條丈量量計方法（車長、後懸等）、第 38 條上限 | 上限與量法，測試界線（不當車款值） |
| `thb-2025-yearbook-table26-bus-truck` | dataset | 下載公路局年報 PDF，pdftotext 讀表 26 與前言 | 組成 |
| `stat-gov-tw-registration-definitions` | dataset | WebFetch 讀統計定義頁（大貨車含曳引車），只有定義沒有數字 | 說明年報無法拆出聯結車 |
| `nownews-2024-09-garbage-trucks-5500` | report | 報導全文 | 組成 |
| `ctee-2025-12-electric-bus-share` | report | 報導原文（WebFetch 與 curl 兩次，對上） | 選型 |
| `ucar-2026-01-hotai-outlook` | report | 報導全文 | 選型 |
| `master-mb120nse-12m2d-dm` | manufacturer | 下載 PDF，內容是影像，轉成圖片後**用人讀圖**（pdftotext 讀不到字） | bus.city 尺寸、懸、質量、功率 |
| `master-mb120nse-12m3d-dm` | manufacturer | 同上 | 交叉比對 |
| `master-ebus-models-page` | manufacturer | curl 取官網頁 HTML | 交叉比對、coach |
| `master-12m-intercity-sheet` | manufacturer | PDF 轉圖看圖 | 只作候選記錄（不進欄位） |
| `hino-tw-500-17t-gullwing`、`hino-tw-500-17t-chassis` | manufacturer | curl 取和泰 Hino 頁面 HTML，抽文字讀規格表 | rigid_truck |
| `hino-tw-700-tractor` | manufacturer | 同上 | semi_trailer |
| `hino-tw-rm360p-bus-chassis` | manufacturer | 同上（只有底盤） | coach 的軸距旁證 |
| `hino-tw-rn8j-bus-chassis` | manufacturer | WebFetch 讀頁面（只有底盤） | 說明遊覽車整車規格仍缺 |
| `hino-tw-300-5t` | manufacturer | curl 取和泰 Hino 頁面 HTML 抽文字 | 只用於 5 噸級的分類判斷 |
| `technews-hwader-production-line`、`ucar-2021-hwader-rac700` | report | WebFetch 讀報導全文（前者頁面沒有取得日期） | 華德的市占（約 15%）與 10 米 RAC-700 規格，說明 12 米規格沒有取得 |
| `umtri-83-10-vol1` | report | 下載 PDF 轉文字（掃描 OCR） | 只有模擬約定（重心高 203 cm），不進欄位 |

沒有用到 abstract-only 出處。

打開過、但**沒有取得可用數值**的來源：

| 來源 | 結果 |
| --- | --- |
| UMTRI-83-10 卷 I（`umtri-83-10-vol1`，Ervin 等 1983） | 讀了。只給模擬採用的約定：載貨拖車的組合重心高 80 英寸（203 cm），不是實測；掃描 OCR 品質差 |
| UMTRI-99-19（Winkler 與 Ervin，Rollover of Heavy Commercial Vehicles） | 轉文字後檢索重心與慣量關鍵字：討論滾翻穩定度，沒有逐車實測表（只用「中位數重心高」的描述，沒有數值表） |
| UMTRI-83-17 Vol. 2（Winkler，Inertial properties of commercial vehicles） | deepblue 與 rosap 以 HTTP 403 / Access Denied 拒絕下載，沒有取得 |
| NHTSA DOT HS 811 099（單體卡車與大客車穩定控制的事故問題定義） | 轉文字後檢索慣量與重心關鍵字：事故統計報告，沒有車輛參數表 |
| Talingthaisong 與 Rooppakhun 2020（Scania 泰國客車傾斜試驗模擬） | 讀了表 2 與表 3：子系統質量與座標是模擬輸入，整車靜態穩定係數是設定範圍，不是這台車的實測重心高；沒有取用任何數值，也沒有登錄為出處 |
| 消防署消防車參考規格（臺北市法規資料庫轉載） | 只讀到搜尋摘要；PDF 打不開（404 或被擋） |
| 華德動能 12 米車規格 | 只找到 10 米 RAC-700（`ucar-2021-hwader-rac700`：9,800 × 2,500 × 3,150 mm、軸距 4,500 mm、空車重 10,500 kg、總重 13,200 kg），不是 12 米，沒有採用 |

## 三、方法

- **尺寸、質量、功率**：取代表車款頁面的值（`measured`）；馬力 × 735.49875 W 是 `derived`；總重 − 空車重 = 載重是 `derived`（頁面沒有另列額定載重，乘客數與人均重量也沒說明）。
- **整車與底盤分開**：Hino 的 RK、RM 與 FC/FD 頁面是底盤（全高 1,770–1,865 mm 是底盤高，6,375 kg 是底盤自重），不當作整車。rigid_truck 取鷗翼頁（整車：全長、全寬、全高、軸距、完成車重量），前懸、輪距、功率取同一底盤型號的底盤頁。
- **聯結車的欄位約定（schema 發現）**：schema 只有一組車體欄位，而兩個鉸接模型的讀法不同：已實作的 `articulated-rigid-outline`（走廊與沙盒）讀整個聯結車的長、寬、高與質量（走廊 16.5 × 2.55 × 3.6 m，沙盒 22,000 kg），規劃中的 `articulated-multibody` 把車體、質量、軸距、輪距、重心與慣量當牽引車，拖車另有 `trailer_*` 與 `hitch_from_rear_axle_m`。Hino 曳引車頁給的是牽引車，沒有任何整車（牽引車加拖車）的長度或質量出處。所以 `articulated_vehicle.semi_trailer` 的長、寬、高、空車重四欄**維持引擎的 `legacy` 整車外框值**（預設型號只在有出處的值存在時才換掉舊值），牽引車自己的全長 5,755 mm、全寬 2,490 mm、全高 3,025 mm、前懸 1,410 mm、後懸 935 mm、空車重 7,340 kg 只寫在 note，不放進欄位；連牽引車軸距 3.3 m 與輪距前 2,030 / 後 1,820 mm 也只寫在 note（欄位 `unavailable`），因為放在同一型號會與整車長度和質量混成一台不一致的車；只有功率（這個聯結車自己的引擎）放進欄位。這些欄位沒有牽引車專用的名稱，是 schema 的缺口，見第六節。
- **R13（一個型號是一台一致的車）**：`bus.city` 的引擎預設 `bus`（12,500 kg、12 m）與 DM（12,700 kg、11.98 m）質量與全長都在 10% 內，所以引擎底盤、懸吊、壓潰係數仍沿用並標 `legacy`（引擎的代表值，不是這輛車的實測）。比較用的是空車重（12,700 kg）；`planar-two-axle` 的模型文字說程式讀的質量是空車重加載重，若改比總重（16,300 kg），比引擎預設高 30%，規則就會要求退役——控制者裁決：R13 比較的是空車重與引擎預設質量，維持不變。`heavy_vehicle.rigid_truck` 的引擎預設 `truck`（9,000 kg、8.5 m）全長比 Hino 貨車（11.105 m）短 23%，所以不整組沿用：側偏剛度與俯仰、側傾剛度與阻尼依質量比 9580 ÷ 9000 縮放（`derived`，仍是引擎值縮放），風阻依迎風面積縮放，其餘（轉向、煞車分配、滾動阻力、壓潰係數）`unavailable`，舊值與算法留在 note。沙盒 `heavy_vehicle`（12,000 kg、10.5 m）的質量比 Hino 貨車高 25%，也不沿用。`articulated_vehicle.semi_trailer` 沒有可比較的引擎預設（力學引擎退回 car），也沒有整車長度或質量的出處，所以整車外框四欄的引擎值（走廊與沙盒）沒有觸發退役，仍是 `legacy`；其他型號沒有 `legacy`（預設型號另保留胎壓 230 kPa，R14）。`library/heavy.test.mjs` 機械地檢查這條規則。
- **重心與慣量**：全部 `unavailable`（`bus.city` 除外：它保留引擎的 `legacy` 值，重心高 1.2 m 與以均質長方體算出的偏航慣量，note 註明沒有實測可取代）。小客車的作法（Heydinger 1999 的比值套到代表車款）不能搬到大型車：那是 1992–1998 年款小客車與廂型車的 a/L 與重心高/車頂高，駕駛室前置的貨車與公車比值差很多，所以不推算。測試只對 `bus.city` 的保留值檢查：偏航回轉半徑 / 全長在 0.26–0.34、重心高 / 全高在 0.25–0.5。
- **法規上限只當測試界線**：道路交通安全規則第 38 條給的是上限（全長大客車 12.2 m、大貨車 12 m、半聯結車 18 m、全聯結車 20 m；全寬 2.5 m；全高大客車 3.5 m、其他 3.8 m；總聯結重量 35 t 與 42 t；後懸客車 ≤ 軸距 60%、貨車 ≤ 50%；消防車 15 m、2.6 m、4.2 m、40 t），不記錄成任何車款的尺寸；測試檢查取得的車款值在上限內。
- **車流組成**：見 `composition.js` 的 `bus`、`heavy_vehicle`、`articulated_vehicle`。遊覽車占比與垃圾車占比由統計算出（`derived`），單體大貨車的占比是扣掉垃圾車與兩項假設後的剩餘（隨假設而定，標 `assumed`），其餘是假設，note 都寫了偏差方向。

## 四、仍是 unavailable、assumed 或 legacy 的欄位

| 型號 | 欄位 | 狀態 | 原因 |
| --- | --- | --- | --- |
| 全部八個 | 保險桿上下緣、引擎蓋前緣、擋風玻璃包覆距離 | unavailable | UN R127 只涵蓋 M1、N1；大型車前方近乎垂直；沒有取得大型車任何車款的保險桿或前方防撞（under-run）高度頁面或規範本文（道路交通安全規則第 39 條只提到防止捲入與後方安全防護裝置，數值在車輛安全檢測基準，未打開）。front-geometry-contact 尚未實作 |
| 全部（`bus.city` 的重心與偏航慣量是 legacy） | `cg_from_front_axle_m`、`cg_height_m`、`inertia_yaw_kgm2` | unavailable | 見第三節；列了 UMTRI-83-10、UMTRI-83-17、NHTSA 的結果 |
| `bus.city` | 側偏剛度、轉向、懸吊、壓潰係數、重心、偏航慣量 | legacy | 引擎 `bus` 預設在質量與全長 10% 內；仍是引擎代表值，沒有實測 |
| `bus.city` | `payload_kg` | derived | 總重 16,300 − 空車重 12,700 = 3,600 kg；DM 沒說含幾位乘客 |
| `bus.coach` | 全部 | unavailable | 沒有遊覽車整車規格；Hino RM 360P、RN8J 是底盤頁（`hino-tw-rm360p-bus-chassis`、`hino-tw-rn8j-bus-chassis`）；成運城際巴士（12,150 × 2,500 × 3,490 mm、軸距 6,100 mm、核定總重 18,500 kg、450 kW）是不同區隔，只在候選記錄 |
| `heavy_vehicle.rigid_truck` | 轉向、煞車分配、滾動阻力、壓潰係數、最大轉向角 | unavailable | 舊值與算法在 note；R13 引擎預設相差過大 |
| `heavy_vehicle.rigid_truck` | 側偏、俯仰、側傾、風阻 | derived | 引擎值縮放（質量比、迎風面積比），不是實測 |
| `heavy_vehicle.garbage_truck`、`fire_engine`、`tow_truck` | 全部 | unavailable | 沒有台灣整車規格；採購規格寫需求，不是實測；法規只有上限 |
| `articulated_vehicle.semi_trailer` | 載重、側偏、轉向、壓潰、鉸接與拖車欄位（`hitch_from_rear_axle_m`、`trailer_length_m`、`trailer_wheelbase_m`、`trailer_mass_kg`） | unavailable | 沒有找到台灣半拖車型錄或型式審驗規格；Hino 頁面沒有第五輪位置 |
| `articulated_vehicle.semi_trailer` | `wheelbase_m`、`track_m` | unavailable | 牽引車軸距 3,300 mm、輪距 2,030 / 1,820 mm 在各欄的 note，不放進欄位（避免與整車外框混成一台不一致的車）；`power_w` 是 derived（410 ps） |
| `articulated_vehicle.semi_trailer` | 長、寬、高、空車重（整車外框） | legacy | 沒有整車出處；牽引車的值在 note；legacy 全寬 2.55 m 高於第 38 條上限 2.5 m |
| `articulated_vehicle.full_trailer` | 全部 | unavailable | 沒有任何規格 |
| 胎壓 | `tyre_pressure_kpa` | legacy | 只在三個預設型號保留（摩擦函式的預設引數 230 kPa，R14） |
| 組成 | `fire_engine` 0.5%、`tow_truck` 1%、`semi_trailer` 0.9 / `full_trailer` 0.1 | assumed | 沒有登記數；理由在各筆 note |

## 五、出處衝突與解決

| 衝突 | 內容 | 解決 |
| --- | --- | --- |
| 成運 12 米 2 門車尺寸 | 官網頁 12,160 × 2,500 × 3,280 mm；DM 11,980 × 2,490 × 3,280 mm；DM 自己的前懸 2,730 + 軸距 6,100 + 後懸 3,300 = 12,130 mm，全長與懸量差 150 mm（比官網的 12,160 近） | 取 DM（同一份文件有空車重與前後懸，一個型號一份文件）；官網值寫在 note，高度與軸距兩者一致；沒有證據判斷哪個較準（DM 的全長可能是不含保險桿的車身長，未證實）。3 門型 DM 的尺寸與官網一致，只有 2 門型 DM 不同 |
| 成運官網的複製欄位 | 9 米車與 12 米 3 門車的軸距 6,100 mm、總重 16,300 kg 與 12 米 2 門車相同 | 官網頁只當交叉比對，數值以 DM 為準；3 門 DM 的空車重與前後懸和 2 門不同，顯示官網欄位是複製 |
| 華德動能市占 | ctee（`ctee-2025-12-electric-bus-share`，交通部掛牌，11 月止）25%；technews（`technews-hwader-production-line`，頁面沒有取得日期）稱台灣市占約 15% | 兩者定義不同（掛牌數累計與未說明）且都由華德角度寫成，不能互相取代；選型只用「華德第一、成運第二」的次序，ctee 明確支持，technews 只有華德的單一數字 |
| 華德 12 米規格 | 只有 10 米 RAC-700 的第二手資料（`ucar-2021-hwader-rac700`） | 不用；`bus.city` 取成運並註明（R16） |
| 和泰市占的歸屬 | U-CAR 把 37.6% 歸給和泰商用車，沒有明說只含 Hino | 在 note 照實寫「和泰商用車」，選 Hino 標為間接推論 |
| Hino 17 噸貨車的總重與後懸 | 總重 17 t 超過第 38 條前後單軸車輛 15 t 的一般上限（型式審驗車輛依附件十一，沒有打開）；整車「全長 − 軸距 − 前懸」= 3.395 m，占軸距 52.8%，高於貨車後懸 50% 上限（底盤頁後懸 2.675 m，占 41.6%；整車全長比底盤頁全長多 655 mm，頁面沒說多的是車廂、尾門或保險桿） | 已對照第 37 條定義：後懸是最後軸中心到車尾、但**保險桿不計在內**，車長則是前保險桿到車尾最末端；所以全長推得的 3.395 m 含保險桿與尾門，比規則的後懸大，52.8% 只是上限，不能直接與 50% 比較；保險桿深度頁面沒有給，無法扣除，頁面也沒有附圖。數值照記錄（`derived`，note 說明量法差異），衝突標為量法不同、未違規也未證實合規 |
| Hino 底盤頁自己的尺寸 | GH8J-T8A-UGF：前懸 1,280 + 軸距 6,430 + 後懸 2,675 = 10,385 mm，底盤全長 10,450 mm，差 65 mm | 照頁面記錄；差可能是保險桿或量法，頁面沒說；schema 交叉檢查容許 5%，不影響；整車 11,105 mm 的懸量由全長推得，含這 65 mm 的不確定 |
| `bus.city` 總重與第 38 條 | DM 總重 16,300 kg（DM 列前軸 RL82A、後軸 AVE-130，是前後各一軸的兩軸車）高於第 38 條前後均為單軸車輛 15 t 的一般上限；型式審驗車輛依附件十一（沒有打開） | 照 DM 記錄；不判斷是否合規（附件十一未查）；載重 3,600 kg 由此總重導出 |
| 引擎 `truck` 與 Hino 貨車 | 力學 9,000 kg、8.5 m、2.45 × 3.4 m；走廊 10 m、2.5 × 3.3 m；沙盒 12,000 kg、10.5 m；Hino 整車 9,580 kg、11.105 m、2.5 × 3.75 m | 引擎值都不沿用（R13），舊值留在 note；質量差 6% 但長度差 23% 以上，力學預設比這輛貨車小 |
| 曳引車長度與懸量 | 前懸 1,410 + 軸距 3,300 + 後懸 935 = 5,645 mm，全長 5,755 mm，差 110 mm（只在 note） | 照頁面記錄，差在 2% 內 |
| 聯結車全寬 | 走廊 legacy 2.55 m；第 38 條全寬上限 2.5 m；Hino 曳引車 2.49 m | 不改動 legacy（沒有整車出處），在 note 與此處記錄為衝突，引擎值本身可能偏大 |
| 完成車/底盤空重 | Hino 頁面的「完成車/底盤空重」在底盤頁是底盤車自重，在曳引車頁是整車（無車廂） | 貨車用鷗翼頁的完成車重量 9,580 kg（約），曳引車用 7,340 kg；note 各自說明 |

## 六、需要確認與已知限制

1. **聯結車欄位約定（已裁決，不改 schema）**：聯結車的長、寬、高、空車重指整個聯結車（已實作的 articulated-rigid-outline 讀整個外框）。這批保留整車的 legacy 值，牽引車的值只在 note，等規劃中的多體模型（子專案 3）的設計補牽引車欄位。`crossChecks` 的「軸距 + 前後懸 ≈ 全長 ± 5%」若把牽引車懸量配整車全長會報錯，所以牽引車懸量不放進欄位。
2. **沒有總重欄位（已處理）**：規格頁普遍給總重（GVW），schema 只有 `curb_mass_kg` 與 `payload_kg`，所以凡規格同時給總重與空車重，`payload_kg` 填 `derived` = 總重 − 空車重，公式寫在 note（`bus.city` 16,300 − 12,700、`rigid_truck` 17,000 − 9,580）；只有總重沒有空車重的（城際巴士候選、曳引車的 GCW）無法導出，仍 unavailable。
3. **大型車重心與慣量沒有實測**：需要取得 UMTRI-83-17 Vol. 2（Winkler 1983）或 NHTSA 車輛研究測試中心的重型車量測，或各車廠的重心高資料，才能填。
4. **代表型號的依據偏弱**：`bus.city` 取市占第二的成運（華德 12 米規格沒有找到，R16 認可）；貨車與曳引車是 Hino 目錄的取捨；`bus.coach` 沒有遊覽車整車規格，全部 unavailable。後續若取得程達等車體廠的 12 米遊覽車規格或華德 12 米規格，應補。
   - **候選（不新增型號）**：成運 12 米長途城際巴士（1 門、純電；`master-12m-intercity-sheet`）是電動公路客運區隔，規格頁只有尺寸、軸距、核定總重 18,500 kg 與 450 kW，沒有空車重；若日後要為公路客運獨立建型號，它可作起點。
5. **力學引擎缺陷（R7）**：`physics/**` 對 heavy_vehicle 與 articulated_vehicle 退回 car 預設（見 `notes/legacy.md` 第四節）。子專案 2 已修正：兩者改用 truck 預設；`rigid_truck` 的導出值要等力學引擎改讀型號值（子專案 2 任務 6）才會被用到。呼叫端給的車長短於 truck 預設（11.105 m）時，軸距依車長等比例縮短，兩軸留在車身內（推導規則，見 `physics/vehicle.js` 的 `vehicleSpec` 與 docs/vehicle-deformation-validation.md「最終審查的修正」）。

## 七、修正記錄（控制者裁決後）

- R16：`bus.city` 維持成運，note 開頭明寫華德 12 米規格沒有找到、成運市占第二（華德 25%、成運 19%）。
- `bus.coach` 改為全部 unavailable（原用電動城際巴士，不是遊覽車）；城際巴士記為候選，不新增型號。
- 聯結車的長、寬、高、空車重指整個聯結車（維持 legacy），牽引車數值只在 note；schema 不改。
- 凡規格同時給總重與空車重，`payload_kg` 為 `derived` = 總重 − 空車重（`bus.city`、`rigid_truck`）。
- 貨車後懸：第 37 條定義後懸為最後軸中心到車尾、保險桿不計在內，車長含保險桿；全長推得的 3.395 m 含保險桿與尾門，所以 52.8% 只是規則後懸占比的上限，與第 38 條 50% 上限的量法不同，note 與衝突表已說明。

## 八、第二輪修正記錄（審查後）

- 聯結車 `wheelbase_m`、`track_m` 改為 `unavailable`（牽引車數值在各欄 note），`legacy.test.mjs` 的斷言還原；`power_w` 留（聯結車自己的引擎）。
- 登錄先前只寫在文字裡的數字的出處：UMTRI-83-10 卷 I（`umtri-83-10-vol1`）、technews 華德（`technews-hwader-production-line`）、U-CAR 2021 RAC-700（`ucar-2021-hwader-rac700`）、Hino 300 系 5 噸（`hino-tw-300-5t`）；Thai Scania 論文的 SSF 範圍、Scania Euro 5 暢銷、彰化縣 132 輛（只見搜尋摘要）已從文字移除。
- 規則出處補第 37 條（量法）；ucar 的「主力 5 噸車需求持續」與大貨車分類邊界寫進貨車 note；Hino 底盤頁 65 mm 差與 `bus.city` 總重 16,300 kg 對第 38 條 15 t 上限記入衝突表；後懸 note 軟化為「全長比底盤頁多 655 mm，原因頁面沒說」；單體大貨車占比標 `assumed`。
