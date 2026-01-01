# 環境（路面、天氣與路側物）研究筆記

涵蓋 `surface`、`weather`、`barrier`、`pole`、`tree`、`curb`、`bollard`、`wall` 八個類別的 28 個型號。資料在 `library/data/variants/{surface,weather,barrier,pole,tree,curb,bollard,wall}.js`，共用建構在 `environment-common.js`，出處在 `library/data/sources/environment.js`，測試在 `library/environment.test.mjs`。所有出處都在 2026-11-24 實際打開讀過；沒有取得的資料標 `unavailable`，不用記憶補。

先說結論：這一批能放進欄位的值很少。

- 路面：引擎讀的 `SURFACE_MU` 表沒有出處，本批找到的瑞典與 NASA 量測只能拿來對照，不能替換；其他五種鋪面沒有任何輪胎摩擦係數，擺錘讀數（BPN）不是摩擦係數，只放在說明。
- 天氣：七個型號對應 `CONDITIONS` 的七個 id，值全部維持 `legacy`；氣象署的「大雨」門檻剛好等於引擎的 40 mm/h，但那是等級下限，不是這種天氣的典型值。
- 護欄：兩個型號各取一次撞擊試驗的實測值（高度、動態變形、工作寬度），試驗條件各不相同，寫在說明。
- 路緣石與車阻：規範只給高度範圍，值取範圍內的邊界或中點，標 `assumed`。
- 樹：只有兩個轉引來的直徑（4 in、20 in）。
- 桿件、牆與橋墩：沒有取得任何尺寸，全部 `unavailable`；車阻只有規範的高度範圍。

## 一、型號與各自代表的條件

| 型號 | 代表的條件 | 填入的值（狀態） |
| --- | --- | --- |
| `surface.dense_asphalt`（預設） | 引擎的「乘用車胎在瀝青路面」表，整張當作密級配瀝青 | 16 個摩擦與排水係數全部 `legacy`，與 `physics/weather.js` 相同 |
| `surface.porous_asphalt`、`cement_concrete`、`interlocking_pavers`、`road_marking`、`steel_cover` | 沒有輪胎摩擦係數可用 | 全部 `unavailable`；說明裡有擺錘與 PFT 的對照數字 |
| `weather.clear`（預設）、`cloudy`、`rain`、`heavy_rain`、`fog`、`snow`、`ice` | `CONDITIONS` 的同名組合 | 四個欄位全部 `legacy` |
| `barrier.w_beam`（預設） | MASH TL-3 3-11 試驗 MGSSYP-1：Midwest Guardrail System、6 × 8 in 南方黃松木柱、2,270 kg 級皮卡（試驗慣性質量 2,281 kg）、100.2 km/h、24.9 度 | 高度 0.787 m、動態變形 1.016 m、工作寬度 1.367 m（`measured`） |
| `barrier.new_jersey` | 永久混凝土紐澤西型護欄半截面，「NCHRP 350 更新」3-10 試驗（1,095 kg 小客車、97.9 km/h、26.1 度） | 寬 0.381 m、高 0.813 m、工作寬度 0.485 m（`measured`） |
| `barrier.crash_cushion` | 沒有出處 | 全部 `unavailable` |
| `pole.rigid_light`（預設）、`breakaway_light`、`signal_pole`、`sign_post` | 沒有出處 | 全部 `unavailable` |
| `tree.small` | 約 4 in 直徑，各州「開始算固定物」的門檻 | 直徑、長、寬 0.1016 m（`derived`） |
| `tree.medium`（預設） | 沒有出處 | 全部 `unavailable` |
| `tree.large` | 約 20 in 直徑，致命樹撞事故的胸高直徑中位數 | 直徑、長、寬 0.508 m（`derived`） |
| `curb.barrier`（預設） | 屏障式（立）緣石，人行道 15 cm 以下 | 高度 0.15 m（`assumed`，取範圍上限） |
| `curb.mountable` | 可跨式（斜）緣石 | 高度 0.10 m（`assumed`，取三版規範都屬可跨式的邊界） |
| `bollard.steel`（預設） | 規範 14.2 第 6 款：路緣斜坡處的人行道車阻，高度宜 0.6 m 至 0.75 m | 高度 0.675 m（`assumed`，範圍中點）；其餘 `unavailable` |
| `wall.concrete`（預設）、`wall.bridge_pier` | 沒有出處 | 全部 `unavailable` |

環境類別沒有畫面模型（類別的模型清單裡沒有 `box-template`），所以環境型號都沒有 `render`。

## 二、路面

引擎的 `SURFACE_MU` 是單張表，不分材質。依「引擎讀的值不替換」的規則，`surface.dense_asphalt` 維持 legacy，對照結果如下。

| 對照 | 引擎值 | 出處值與條件 | 結論 |
| --- | --- | --- | --- |
| 濕路面峰值 | `wet` 峰值 0.72（速度 0）；`tyreFriction` 在 70 km/h、水膜 0 到 1.5 mm 算得 0.709 到 0.683 | VTI 報告 980：Surface Friction Tester，自動灑水、花紋測試胎、70 km/h、約 15 ± 2 % 滑移（取最大制動力附近），新鋪面分布中最常見的級距是 0.65 到 0.70（不到 20 % 的路段，是眾數級距，不是範圍），約 5.5 % 的新鋪面低於 0.53；MPD 低於 0.35 mm 的路段一般 0.75 到 0.85 | 與最常見級距同一量級（0.709 略高於 0.70），沒有看到衝突，但輪胎與水膜條件不同，不要求相等；瑞典量測是新鋪面，台灣舊鋪面可能較低 |
| 冰面滑動 | `ice` 滑動 0.09、峰值 0.14；`wet_ice` 滑動 0.05 | NASA（Horne 1969）：18 °F 結合緊密的薄冰、50 mph、光面測試胎鎖死輪，無溝槽鋪面 0.04、有溝槽 0.08；SAE 960959（`macnabb-1996-ice-friction`，只讀摘要）慣用鎖死輪約 0.10 | 出處之間差一倍（0.04 到 0.10），引擎的 0.09 在中間偏高；條件不同，保留引擎值，列為衝突 |
| 乾路面 | `dry` 峰值 1.0、滑動 0.8 | 沒有取得可比的乾路面輪胎摩擦 | 無法對照 |
| 紋理與高速濕摩擦 | 引擎不讀 `texture_depth_mm` | NASA：80 mph 濕路面穩態摩擦隨紋理增加（0.12 mm 對 0.19，到 0.32 mm 對 0.4；光面測試胎、0.02 in 水膜；跑道新鋪面） | 只能說同向變化，不放進欄位 |
| 速度的影響 | `tyreFriction` 的濕路面速度損失 | VTI 報告 980：0.55 在 40 km/h 約等於 0.50 在 70 km/h | 沒有拿來換算，只記錄 |

**擺錘讀數不換算成摩擦係數。** 標線與人孔蓋的出處都是擺錘值（BPN、SRV），ASTM E303 商店頁（`astm-e303-scope`，只讀範圍摘錄）寫相近鋪面的讀數不會數值相等、也不一定與其他摩擦量測相關；VTI 報告 980 提到 SRT = 75.9 × PFT − 1.3 的換算式，是轉述另一份筆記的一行，筆記沒有取得，所以不用。沒有取得擺錘或 PFT 到輪胎煞車摩擦的換算出處，故這些數字只放在型號說明，不放進欄位。

標線與人孔蓋的數字（條件各異，不能互比）：

| 出處 | 對象 | 數字 | 性質 |
| --- | --- | --- | --- |
| `aston-2020-preformed-thermoplastic` | 預成型 3D 熱塑性標線，英國校園，瀝青基底 12 個月 | 擺錘乾 81.3、濕 68；紋理深度 3.8 mm（周圍瀝青鋪面 4.13 mm） | 量測；3D 圖案產品，不代表台灣平面熱熔標線 |
| `nassiri-2018-wet-markings` | 美國校園油漆標線現場 | 乾 84、88；濕 48、61、65、70 | 量測；TSR 滑塊；騎車者在濕標線上轉彎與煞車多給不安全評分 |
| `taipei-02898-marking-spec` | 臺北市熱處理聚酯標線 | 潮濕狀態 BPN 65 以上（修正條文），現行 45 以上 | 驗收要求，不是量測 |
| `vti-report-980-friction` | 標線 | 摩擦 0.50 以上 | 建議要求（SFT 或 PFT） |
| `ctee-2026-07-manhole-laser` | 19 座使用中的人孔蓋 | BPN 30 到 40，雷射後 60 以上，4 季後 55 以上 | 量測（記者轉述；乾濕未說明） |
| `tvbs-2026-06-manhole-50bpn` | 未下地人、手孔蓋 | 50 BPN | 預告草案的要求 |
| `chou-lee-2011-manhole-skid` | 台灣使用中的鑄鐵人孔蓋 | 多數抗滑不足、新蓋良好（摘要，無數值） | 調查摘要 |
| `vti-report-980-friction`（表 4） | PFT 手推儀：灰色鋪磚 0.25 到 0.35，柏油街道與自行車道 0.64 到 0.68 | 表面乾濕未註明；不是輪胎煞車；報告引入該表時談的是冬季，不同鋪面材料熱性質不同，有的會結霜、有的不會，表中數字是否為冬季狀況沒有說明 | 轉引自 2006 年雜誌 |

## 三、天氣

七個型號的 id 與 `CONDITIONS` 完全相同（`clear`、`cloudy`、`rain`、`heavy_rain`、`fog`、`snow`、`ice`），值逐一等於引擎的快照，狀態全部 `legacy`。

- `heavy_rain`：引擎 40 mm/h 等於中央氣象署（`cwa-warning-definitions`）「大雨」的時雨量門檻（時雨量 40 mm 以上，或 24 小時 80 mm 以上），是這個等級的下限，不是典型強度。氣象署的「豪雨」是 24 小時 200 mm 以上或 3 小時 100 mm 以上（3 小時平均約每小時 33 mm），規格書把 id 稱為「豪雨」，名稱與氣象署不一致；沒有改 id（id 必須與 `CONDITIONS` 一致）。`rain` 的 6 mm/h 沒有對應的氣象署等級（頁面沒有定義小雨與中雨）。
- `fog`：WMO 的霧是能見度低於 1,000 m（`hko-fog-explained` 轉述，香港天文台，非 WMO 原文）；引擎的 120 m 在這個範圍內，但沒有取得台灣的霧分級或濃霧門檻，120 m 的來源仍是引擎。
- `snow`、`ice`：`CONDITIONS` 的 `temperature_c`（−2、−4）與 `ice` 旗標沒有欄位，所以 `weather.ice` 在欄位上與 `weather.clear` 只差能見度與雲量，真正的差別（冰面、溫度）在說明與引擎旗標裡。這是欄位表的缺口，已回報。
- 沒有取得降雪強度、能見度與雲量的出處，沒有對照。

## 四、護欄、桿件與其他路側物

**護欄。**

| 項目 | `barrier.w_beam` | `barrier.new_jersey` |
| --- | --- | --- |
| 試驗 | MASH 3-11（2270P），100.2 km/h、24.9 度 | 「NCHRP 350 更新」3-10（小客車級），97.9 km/h、26.1 度 |
| 高度 | 0.787 m（31 in，頂端安裝高度） | 0.813 m（32 in） |
| 動態變形 | 1.016 m（40.0 in）；永久變位 0.768 m | 報告記 NA（不是 0），`unavailable` |
| 工作寬度 | 1.367 m（53.8 in） | 0.485 m |
| 寬度 | 沒有整體數字 | 0.381 m（半截面底寬） |

- 兩個試驗等級不同（W 型是報告所稱的 MASH 3-11 皮卡試驗，2011 年執行、2013 年報告；紐澤西型是 2006 年報告的 NCHRP 350 更新版小客車試驗），值不能互比。`barrier.w_beam` 用試驗 MGSSYP-1（頂端高 31 in）；同報告的試驗 3-10（MGSSYP-2）頂端高 32 in，動態變形 0.564 m、工作寬度 1.008 m，是另一組條件，沒有混用。
- 工作寬度 1.367 m 大於動態變形 1.016 m，符合「工作寬度包含車體越過護欄的部分」的定義（`txdot-working-width`），測試也檢查這個關係。
- 可移動式的紐澤西型護欄（`mwrsf-trp-03-372-18-nj-pcb`）MASH 3-11 試驗動態變形 0.838 m、工作寬度 1.448 m，與永久錨固的 0.485 m 差很多，說明「型號」必須寫清錨固條件；它不是本庫的型號。
- 測試等級：FHWA 頁面（`fhwa-barrier-test-levels`，2015 年頁面轉述 MASH）寫 TL-1 到 TL-3 是 1100 kg 小客車與 2,270 kg 皮卡各以 25 度、50/70/100 km/h 撞擊；TL-4 加 9,000 kg 單體卡車（15 度、90 km/h）；TL-5、TL-6 以 36,000 kg 曳引車加廂式或油罐拖車取代。EN 1317 的 N2（TB32）是 1,500 kg 小客車、110 km/h、20 度（`trafikverket-fredriksson-w-beam-limits` 轉引，EN 1317 原文付費未取得），與 TL-3 條件不同。EN 1317 的工作寬度分級 W1 到 W8 的界線值沒有取得原文，不收錄。
- 欄位表沒有「測試等級」與「容納等級」欄位；本批新增 `working_width_m`（`barrier-deflection` 模型的 `requires`），測試等級只放說明。
- 質量與側向剛度都沒有取得；護欄長度由場景決定（MGS 試驗安裝 55.2 m，超出 `length_m` 的合理範圍上限 40 m，也不是型號性質）。

**桿件。** 四個型號全部 `unavailable`。已取得的評分準則放在 `pole.breakaway_light` 說明：MASH 對支撐構造的試驗 3-60、3-61、3-62，乘員撞擊速度的準則，NAP 頁面抽取到的字串是「Longitudinal occupant impact velocity: Preferred Maximum 10 ft/s to 16 ft/s」，兩次抽取相同但排版混亂，意思未確認，不換算；德州照明手冊說易斷桿不宜設在可能在基座頂面 28 in 以上被撞的位置，變壓器式易斷座高 17 或 20 in。

**樹。** 4 in 與 20 in 兩個直徑都是 Caltrans 2010 年調查轉述的（猶他州、明尼蘇達州的做法，以及 Zeigler 1986 的事故樹中位數），不是 FHWA 條文本身。調查表混用 caliper、diameter 與 DBH 等說法，沒有定義量測方式。

**路緣石。** 市區道路及附屬工程設計規範表 15.1.1 的兩個版本：

| 分類 | 111 年版（`nlma-urban-road-design-code-111`） | 113 年修正（`nlma-urban-road-design-code-113-briefing`；115 年版 `nlma-urban-road-design-code-115` 全文相同） |
| --- | --- | --- |
| 可跨式 | h ≤ 10 cm；10 < h ≤ 15 cm 且 V/H ≤ 1 | h < 10 cm；10 ≤ h ≤ 15 cm 且 V/H ≤ 1 |
| 屏障式 | 10 < h ≤ 15 cm 且 V/H > 1；15 < h ≤ 20 cm | 10 ≤ h ≤ 15 cm 且 V/H > 1；15 < h ≤ 20 cm；人行道 15 cm 以下為宜，分隔島 20 cm 以下為宜 |

規範是範圍，沒有典型高度，所以 `curb.barrier` 取 0.15 m、`curb.mountable` 取 0.10 m，都是在兩版都屬該分類的邊界值，標 `assumed`；理由是固定物模型需要高度。115 年 4 月 23 日修正版全文已取得並讀過，表 15.1.1 與 15.1 第 3 款和 113 年修正（說明簡報）相同；更後面的修正版若存在沒有打開。

## 五、仍是 `unavailable` 或 `assumed` 的欄位

| 型號 | 欄位 | 狀態 | 理由 |
| --- | --- | --- | --- |
| 五種非預設鋪面 | 16 個摩擦係數、`drainage_factor` | `unavailable` | 沒有輪胎摩擦係數的出處；擺錘值不換算 |
| 所有鋪面 | `texture_depth_mm` | 未填 | 欄位存在但沒有型號被模型要求；Aston 論文的 4.13 mm（英國校園瀝青）與 3.8 mm（3D 圖案標線）都不代表台灣的密級配瀝青或平面熱熔標線，所以不填 |
| `weather.*` | 全部 | `legacy` | 沒有出處替換；氣象署只給等級門檻，不給典型值 |
| `barrier.w_beam`、`new_jersey` | `length_m`、`mass_kg`、`lateral_stiffness_npm`；W 型的 `width_m`；紐澤西型的 `dynamic_deflection_m` | `unavailable` | 見第四節 |
| `barrier.crash_cushion` | 全部 | `unavailable` | 沒有出處 |
| 四個桿件 | 全部 | `unavailable` | 沒有尺寸、質量、斷裂強度的出處 |
| `tree.small`、`large` | `height_m` | `unavailable` | 沒有樹高出處 |
| `tree.medium` | 全部 | `unavailable` | 沒有 4 in 到 20 in 之間的等級出處，不內插 |
| `curb.*` | `length_m`、`width_m` | `unavailable` | 規範沒有寬度；長度由場景決定 |
| `curb.*` | `height_m` | `assumed` | 規範只給範圍，見上 |
| `bollard.steel` | 除高度外 | `unavailable` | 規範只給人行道車阻的高度範圍與淨寬，沒有材質、直徑與強度 |
| `bollard.steel` | `height_m` | `assumed` | 規範範圍 0.6 到 0.75 m 取中點 0.675 m（人行道車阻，不是防撞型車阻） |
| 兩個 `wall` | 全部 | `unavailable` | 沒有尺寸出處 |

沒有環境的車流組成：沒有出處支持任何環境型號的比例，`composition.js` 沒有環境的鍵。車輛與人員的組成已在前三批放入（`car`、`motorcycle`、`bicycle`、`bus`、`heavy_vehicle`、`articulated_vehicle`、`pedestrian`、`rider@motorcycle`、`rider@bicycle`），鍵與類別一致，測試檢查這點。

## 六、出處與讀法

| 出處 | 種類 | 怎麼讀的 | 用在 |
| --- | --- | --- | --- |
| `nlma-urban-road-design-code-111` | regulation | curl 下載 PDF，pdftotext 讀第 15.1 節與第 20.2 節 | 緣石分類與高度 |
| `nlma-urban-road-design-code-115` | regulation | curl 下載 PDF，pdftotext 讀封面、第 15.1、14.2 第 6 款與 20.2 節 | 緣石高度、車阻高度（現行版） |
| `nlma-urban-road-design-code-113-briefing` | report | WebFetch 回傳二進位，改以 pdftotext 讀第 15 章兩頁 | 111 到 113 年緣石修正的說明 |
| `cwa-warning-definitions` | report | WebFetch 讀頁面（模型抽取） | 大雨、豪雨門檻 |
| `hko-fog-explained` | report | WebFetch 讀頁面（模型抽取） | 霧的 WMO 定義 |
| `vti-report-980-friction` | report | curl 下載 PDF，pdftotext 讀瑞典文全文 | 濕摩擦對照、標線與鋪磚 |
| `nasa-sp5073-horne-wallops` | report | curl 下載 PDF，pdftotext 讀 OCR 全文 | 紋理與摩擦、冰面對照 |
| `nassiri-2018-wet-markings` | report | curl 下載 PDF，pdftotext 讀全文 | 標線擺錘值 |
| `aston-2020-preformed-thermoplastic` | paper | curl 下載 PDF，pdftotext 讀全文 | 標線擺錘值與紋理 |
| `taipei-02898-marking-spec` | regulation | curl 下載 PDF，pdftotext 讀全文 | 標線 BPN 要求 |
| `tvbs-2026-06-manhole-50bpn` | report | WebFetch 讀報導（模型抽取） | 人孔蓋 50 BPN 草案 |
| `ctee-2026-07-manhole-laser` | report | curl 取 HTML，讀文章內容 | 人孔蓋實測 BPN |
| `chou-lee-2011-manhole-skid` | abstract-only | WebFetch 只讀摘要頁 | 人孔蓋抗滑調查 |
| `astm-e303-scope` | abstract-only | WebFetch 讀商店頁的範圍摘錄 | 擺錘值不等於摩擦係數 |
| `fhwa-barrier-test-levels` | report | curl 取存檔 HTML | TL-1 到 TL-6 |
| `mwrsf-trp-03-272-13-mgs-syp` | report | curl 下載 PDF，pdftotext 讀摘要與試驗摘要頁 | W 型護欄 |
| `mwrsf-trp-03-177-06-nj-permanent` | report | curl 下載 PDF，pdftotext 讀試驗描述與摘要頁 | 紐澤西型護欄 |
| `mwrsf-trp-03-372-18-nj-pcb` | report | curl 下載 PDF，pdftotext 讀摘要頁與結果 | 可移動式紐澤西型對照 |
| `trafikverket-fredriksson-w-beam-limits` | report | pdftotext 讀全文 | EN 1317 N2 條件（轉引） |
| `nap-27869-sign-luminaire-guidelines` | report | WebFetch 讀頁面（模型抽取兩次） | 易斷支撐的 MASH 試驗與 OIV |
| `txdot-hwi-breakaway-light-poles` | report | WebFetch 讀頁面（模型抽取） | 易斷桿的撞擊高度與基座高度 |
| `caltrans-2010-trees-highway-safety` | report | curl 下載 PDF，pdftotext 讀摘要與各州表 | 樹的直徑門檻（轉引） |

沒有取得原文的標準：MASH 2016（`aashto-mash-2016` 只有前段）、EN 1317-2、交通部交通工程規範、台灣的護欄與路燈標準圖。打開過但沒有用上的資料：英國 CD 377（沒有 W 值表，指向 EN 1317-2）；FHWA 與 Iowa DOT 的樹木頁面（HTTP 403，沒有取得）；TRB HRB 與 BAST 的摩擦報告（連線失敗，沒有取得）。

## 七、衝突與處理

| 衝突 | 處理 |
| --- | --- |
| 引擎 `ice` 滑動 0.09 與 NASA 的 0.04、0.08、SAE 的約 0.10 | 條件各異（輪胎、冰況、溫度），引擎值保留 `legacy`，出處值只記在 `surface.dense_asphalt` 說明 |
| 引擎 heavy_rain 40 mm/h 與規格書的「豪雨」 | 氣象署的豪雨是 24 小時 200 mm 或 3 小時 100 mm；40 mm/h 是「大雨」時雨量門檻，型號 id 不變，說明寫明 |
| 擺錘讀數與輪胎摩擦係數 | 不換算；標線與人孔蓋的摩擦係數 `unavailable` |
| MASH TL-3 與 EN 1317 N2 | 試驗車與速度、角度都不同，只記條件，不互換 |
| FHWA 頁面「9,000 kg 單體卡車」與 MASH 的 10000S | 照 FHWA 頁面原文，MASH 2016 原文沒有取得，不更正 |
| 同一份 MwRSF 報告的兩個試驗（3-11 頂端 31 in、3-10 頂端 32 in） | 只用 3-11，其餘記在 `mwrsf-trp-03-272-13-mgs-syp` 與本筆記 |
| 緣石高度分類 111 年版（≤ 10 cm）與 113、115 年版（< 10 cm） | 值取三版都屬同一分類的邊界；三版都記錄 |
| 臺北市標線 BPN：現行 45 與修正條文 65 | 兩個都是要求值，不是量測，只放說明 |
| 欄位範圍與真值 | 樹的直徑 0.1016 m 低於 `length_m` 原本的下限 0.2 m：經控制者裁定（R18）把下限降到 0.05 m（同 `width_m`），0.2 m 是範圍的缺陷，不是可疑的值，`tree.small` 的長度因此填 `derived`；護欄試驗長度 55.2 m 高於上限 40 m（長度由場景決定，不填） |
