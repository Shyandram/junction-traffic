# 小客車與輕型商用車（car 類別）研究筆記

涵蓋 `car.sedan`、`car.suv`、`car.taxi`、`car.van`、`car.light_truck`、`car.police`、`car.ambulance` 七個型號。資料在 `library/data/variants/car.js`，出處在 `library/data/sources/cars.js`，慣量與壓潰所用的實測表在 `library/data/variants/car-reference.js`，車流組成在 `library/data/composition.js`。所有出處都在 2026-11-24 實際打開讀過；沒有取得的資料標 `unavailable`，不用記憶補。

## 一、代表型號與理由

選型依據是台灣 2025 年新車掛牌排行（NOWnews 轉 U-Car，`nownews-2026-01-top10-registrations`）與小型商用車排行（U-CAR，`ucar-2026-01-commercial-top10`）。排行是新車流量，不是保有量；計程車、警車、救護車沒有車款統計，只有報導的陳述，依據較弱。

| 型號 | 代表車款 | 理由 | 依據強度 |
| --- | --- | --- | --- |
| `car.sedan` | Toyota Corolla Altis 1.8 經典（2025） | 2025 年掛牌 9,862 輛，是前十名唯一的轎車（其餘九款依車款判斷不是轎車，報導沒有標車身型式） | 強（排行 + 兩份規格交叉比對） |
| `car.suv` | Toyota Corolla Cross 1.8 汽油豪華 | 掛牌 44,813 輛，全市場第一；一般品牌 SUV 約占新車 39%，含豪華品牌超過 60%（`nownews-2026-02-suv-share`） | 強（排行）；車重只有一個來源 |
| `car.taxi` | Toyota Wish（第二代，台灣國產 2009–2016），尺寸取日本 1.8X 前驅 | 報導稱 Wish 是計程車主流車款（`ucar-2016-wish-taxi-poll`），一篇 2014 年報導估計約三成街頭計程車是 Wish（`kingautos-2014-wish-taxi`，作者估計、無來源） | 弱：不是統計；車款已停產，現行車隊可能不同；尺寸與車重是日本 1.8X 前驅，台灣 2.0 L 沒有取得 |
| `car.van` | 中華汽車 J Space 廂型車 5 人豪華型客車 | 掛牌 16,842（NOWnews）或 16,852（U-CAR）輛，國產輕型商用車第一 | 中：排行不分廂車與貨車 |
| `car.light_truck` | Mitsubishi Delica 標準貨床車（自排 TQ36W） | Delica 掛牌 6,807 輛，小型商用車第三；前兩名 J Space 與 Town Ace 都沒拆廂車與貨車，無從判斷最大宗的貨車車身；Delica 規格頁逐型號標示清楚 | 弱：是近似的取捨，不是銷量證據 |
| `car.police` | Luxgen S5 1.8i（2015–2019 小改款，自排前驅） | TVBS 報導：主流巡邏車是 Luxgen S5、Mitsubishi Lancer 等國產中型房車；警政署參考單價表一般巡邏車為 2,001–2,500 c.c. 轎車，Camry 2.5 尊爵只是高性能巡邏車的參考；部分單位也買 Hyundai Tucson、Mitsubishi Outlander 等 SUV（`tvbs-2024-police-cars`） | 弱：規格取第三方資料庫，沒有指出警用採購的年式與引擎；Lancer 沒有取得規格頁 |
| `car.ambulance` | VW Transporter T6.1 Kombi 長軸平頂（L2H1）前驅 150 PS DSG | 報導稱 Kombi 長期是台灣救護車市場的常用車款（`ucar-2020-kombi-t6-1`），原廠新聞稿稱為主力車款（`ctee-2026-vw-ambulance`） | 弱：沒有救護車車款統計，兩份都不是獨立統計 |

## 二、出處與讀法

| 出處 | 種類 | 怎麼讀的 | 用在 |
| --- | --- | --- | --- |
| `nownews-2026-01-top10-registrations`、`ucar-2026-01-commercial-top10`、`nownews-2026-02-suv-share` | report | 報導全文 | 選型、組成 |
| `ucar-altis-spec` + `kingautos-altis-1.8-classic-spec` | report | 規格頁；Altis 兩份互相比對 | sedan 尺寸、車重、功率 |
| `ucar-corolla-cross-spec` + `toyota-jp-corolla-cross-spec-202509` | report + manufacturer（日本市場） | 規格頁；日本 PDF 轉文字；尺寸與軸距互相比對 | suv 尺寸、車重、功率、輪距 |
| `ucar-j-space-van-spec` + `kingautos-j-space-cq3a3-spec` | report | 規格頁；尺寸互相比對 | van |
| `ucar-delica-truck-spec` | report | 規格頁（六個車型有明確型號列） | light_truck |
| `toyota-jp-wish-2009-catalog`（1.8X 前驅頁）+ `ucar-wish-2009-launch` | manufacturer（日本市場）+ report | 目錄頁；上市報導（只取台灣 2.0 L 功率） | taxi |
| `autodata-luxgen-s5-1.8i-170hp-at` | report（第三方資料庫） | 單一車型頁（另讀了世代索引頁） | police |
| `autodata-vw-t6-1-kombi-150-dsg-l2h1` | report（第三方資料庫） | 單一車型頁 | ambulance |
| `heydinger-1999-sae-1999-01-1336` | paper | 下載 PDF（lfs.net 轉載）轉文字，讀全文與完整資料表 | CG、慣量 |
| `batista-2005-crash-coefficients` | paper（arXiv 預印本） | 下載 PDF 轉文字，讀全文 | 前側壓潰 A、B |
| `thb-2025-yearbook-table26` | dataset | 下載公路局統計年報 PDF，讀表 26 | 車流組成 |

沒有用到 abstract-only 出處。U-CAR、kingautos、TVBS、auto-data 都是第二手的規格轉載，種類是 `report`；只有 toyota.jp 的兩頁是原廠，而且都是日本市場的車。

## 三、方法

- **尺寸、質量、功率**：取代表車款規格頁的值（`measured`）。功率是公制馬力 × 735.49875 W，所以是 `derived`。質量是規格表車重，不含駕駛與載重。
- **重心與慣量**（`derived`）：取 NHTSA 實測車（Heydinger 等 1999，油箱全滿，重量欄為牛頓；除 1992 Ford E150 外車內有一位駕駛，E150 車內無乘員），照該文的正規化方式把實測值化成無因次比：`a/L`、重心高/車頂高、俯仰與偏航慣量 / `m(L/2)²`、側傾慣量 / `m(T/2)²`，再乘上代表車款自己的軸距、全高（NHTSA 的車頂高以規格表全高近似）、空車重與輪距。對應如下：轎車用五輛 1998 年款緊湊型四門房車平均（Protégé、Sentra、Neon、SL、Tracer）；休旅車與計程車用 1998 Honda CR-V；警車用 1998 Lumina；廂型車用 1998 Astro；救護車用 1992 Ford E150。小貨車（Delica）沒有適合的參考車，重心與慣量是 `unavailable`：前置引擎皮卡以軸距正規化的比值套到半頭前置、全長 4.96 m 而軸距 2.47 m 的車身，偏航回轉半徑 / 全長只有約 0.235（其他型號 0.28–0.31）。
  - 慣量代入的是規格表空車重，實測重量含滿油箱，且除救護車（E150 無乘員）外含一位駕駛，所以其餘六個型號的慣量約偏低一位駕駛的份額（約 5–6%）；救護車沒有這項偏差，但基礎廂型車未含救護車改裝。
  - 俯仰與側傾慣量是額外加的欄位（`inertia_pitch_kgm2`、`inertia_roll_kgm2`），引擎目前不讀，由 `vehicleSpec` 重算；側傾只在輪距有出處的型號給。
- **前側壓潰 A、B**（`derived`）：Batista 2005 表 2 的「CRASH 預設剛度係數」，依軸距分級，單位是每單位寬度（N/m、N/m²），與引擎的 A、B 一致（該文註腳：預設寬度 1.844 m 的全寬值 A·W = 102.5 kN）。該文只說這些是「published CRASH coefficients recalculated to car class default width」，沒有指出原始表是哪一份（所以本庫不稱它為 CRASH3 或 NHTSA 的表），也沒有說明表 2 的撞擊方向；文中討論固定壁障正面碰撞，所以只用於前側。只用第一至四級（軸距 2.055–2.985 m），第五、六級的 B·W 與文中所列 K 不一致。Altis、Corolla Cross、Wish、Luxgen S5 屬第 3 級（軸距 2.581–2.804 m）。
- **`car.sedan` 的前側壓潰 A、B 例外（`calibrated`，子專案 2 第二批）**：引擎的小客車就是 `car.sedan`，改用對本庫 11 筆 NHTSA NCAP 小客車全寬剛性牆試驗的擬合值（`physics/crush-fit.mjs`，出處 `junction-ncap-frontal-crush-fit` 與 `nhtsa-vehdb-ncap-frontal`）。CRASH 第 3 級（A 55587、B 386608）在同一組 NCAP 對照下模型壓潰平均高估 1.63 倍（對數均方根 0.50），比原引擎值（0.19）還差，所以只留在 note 作為未使用的替代值。其他小客車型號仍是 CRASH 級別，引擎目前不讀它們。
- **引擎預設值的處理（一個型號是一台一致的車）**：編譯時物理層不再從別的型號借值。`car.sedan` 與 `car.van` 原本沿用引擎預設表（小客車 1500 kg、4.5 m；van 2300 kg、5.2 m）；它們的質量與代表車款差超過 10%（1275 kg、1235 kg），所以引擎值不整組沿用：側偏剛度依質量比例縮放（`vehicleSpec` 在呼叫端改質量時也這樣做）、俯仰與側傾的剛度與阻尼同樣依質量縮放（這是本庫的假設，引擎沒有這樣做）、風阻依迎風面積縮放，都是 `derived`，來源是引擎表（`repo-document`），note 寫舊值、比例與算法；不隨質量縮放的量（輪距、最大轉向角、轉向速率、煞車分配、滾動阻力）與最大壓潰量、後側與左右側壓潰係數是 `unavailable`，note 保留舊值。只有胎壓 230 kPa 仍是 `legacy`：它是摩擦函式的預設引數，不屬於任何車種預設表。`library/cars.test.mjs` 機械地檢查：任何仍是 legacy 的車種預設值，其引擎預設的質量與全長都須在代表車款的 10% 內。
- **車流組成**：`car` 的鍵見 `composition.js`。計程車占比由年報計算（`derived`）；轎車/休旅車、廂型車/貨車的切分與警車、救護車份額是 `assumed`，理由寫在各筆 note。

## 四、仍是 unavailable、assumed 或 legacy 的欄位

物理層編譯時不借值：unavailable 的欄位編譯後是 NaN，不從 `car.sedan` 補。

| 欄位 | 型號 | 狀態 | 原因 |
| --- | --- | --- | --- |
| `bumper_top_m`、`bumper_bottom_m`、`bonnet_leading_edge_m`、`windscreen_wad_m` | 全部 | unavailable | 法規（UN R127）只定義量法；NHTSA ESV 05-0103 與 IHRA 摘要的 PDF 以 HTTP 403 拒絕下載（作者與內容沒有確認，只是搜尋結果指向的候選）；Simms 等 2011（IRCOBI IRC-11-64）表 1 的引擎蓋前緣高度（小型車 0.60、中型車 0.67、大型車 0.75、小型 SUV 0.90、中型 SUV 1.02 m）是模擬用的典型車型，不是各車款實測，沒有採用。此模型尚未實作，沒有引擎讀它 |
| `payload_kg` | 全部 | unavailable | 沒有出處說明模擬時載重取多少；慣量比例除 E150 外以駕駛人在車內的實測為基準 |
| 輪距 `track_m` | sedan、van、light_truck、ambulance | unavailable | 規格頁沒有輪距；引擎預設的 1.58 m 與 1.68 m 不隨質量縮放，不沿用（舊值在 note） |
| 最大轉向角、轉向速率、煞車前軸分配、滾動阻力 | sedan、van | unavailable | 沒找到可用出處；引擎預設值屬於質量差超過 10% 的預設表，且不隨質量縮放（舊值在 note） |
| 側偏剛度、俯仰與側傾剛度與阻尼、風阻 | sedan、van | derived（引擎預設值縮放） | 質量或迎風面積縮放，不是實測；仍須輪胎試驗、懸吊試驗與原廠風阻值 |
| 同上全部 | suv、taxi、police、light_truck、ambulance | unavailable | 沒找到可用出處；物理層不借 sedan 的值，編譯後是 NaN |
| 胎壓 `tyre_pressure_kpa` | sedan、van | legacy（230 kPa，摩擦函式的預設引數） | 不屬於車種預設表；其他型號 unavailable |
| 最大壓潰量、後側與左右側壓潰 A、B | 全部 | unavailable | 原始 CRASH3 手冊沒有取得（NTL 上 dot_29986 的 PDF 是掃描影像，沒有文字層，環境也沒有 OCR 工具，所以沒有確認它的內容）；Batista 的表只列前側 |
| 前側壓潰 A、B | van、light_truck、ambulance | unavailable | 該表依軸距只分小客車級別，沒有廂型車與貨車級別；舊的引擎 van 值屬於 2300 kg 的車，不沿用 |
| 重心與慣量 | light_truck | unavailable | 見第三節 |

CG 與慣量對 `car.van`（Astro 近似）、`car.ambulance`（1992 年 E150 近似）是 `derived`，但近似的幅度不小：J Space 的引擎位置與座椅配置不同，a/L 與重心高可能有明顯誤差。

### assumed 的項目

| 項目 | 值 | 理由 |
| --- | --- | --- |
| `car.sedan` 與 `car.suv` 的切分 | 0.55 / 0.45（占非計程車小客車） | 年報沒有車身分類；2025 年新車銷售 SUV 超過 60%（流量），保有車隊較舊，所以取較低的 SUV 比例 |
| `car.van` 與 `car.light_truck` 的切分 | 0.35 / 0.65（占小貨車） | 年報沒有把廂型車另列，也未確認廂型車登記在小客車或小貨車哪一欄 |
| `car.police`、`car.ambulance` | 各 0.1% | 年報只有特種車合計 75,416 輛（約 0.9%），沒有警備車與救護車的個別數 |

## 五、出處衝突與處理

| 衝突 | 處理 |
| --- | --- |
| J Space 2025 全年掛牌：NOWnews 16,842、U-CAR 商用車報導 16,852 | 差 10 輛，不影響選型；兩者都在 `sources` 與型號 note 中保留 |
| J Space 5 人豪華型客車車重：kingautos 單一車型頁（CQ3A3）1235 kg；U-CAR 規格頁依欄位順序推得 CQ333 為 1365 kg（WebFetch 回報該頁欄位標示不明） | 採用有明確標示的 kingautos 1235 kg。兩者型號代碼不同（CQ3A3 雙車色對 CQ333），不能確定誰錯，J Space 質量不確定度約 ±130 kg |
| 警車：TVBS 報導說主流是 Luxgen S5、Lancer，Camry 只是高性能參考，部分單位買 SUV | 取主流的 Luxgen S5（auto-data.net 規格）。Lancer 沒有取得規格頁；S5 規格頁是 2015–2019 小改款，警用採購的年式與引擎不明，排氣量也不在警政署一般巡邏車的 2,001–2,500 c.c. 內；警用 SUV 不另分型號。警用裝備質量沒計入 |
| 計程車：Wish 的報導早於或接近停產（2014、2016），規格取自日本版 1.8X 前驅，台灣版是 2.0 L；日本 1.8X 四驅頁（車重 1440 kg、車高 1600 mm、後輪距 1460 mm）不是前驅車 | 改用前驅 1.8X 頁（1340 kg、1590 mm、後輪距 1470 mm）；在型號 note 標明；功率是台灣 2.0 L 的 141 PS。待確認現行計程車車款與台灣 2.0 L 車重 |
| CRASH 預設剛度 vs NCAP 實測：NCAP 試驗的初始剛度 K（Batista 表 1，例如 2003 Corolla 1595.7 kN/m）遠高於 CRASH 預設第 3 級的 B·W = 712.9 kN/m；該文自己指出兩者差距，並說明以全程平均 K（約 810 kN/m，只是單一車款 BMW 325i 一輛）比較只差約 15% | 採用 CRASH 預設係數，因為它與引擎的 Campbell A、B 定義一致；沒有把表 1 的 K 當成 B。這使前側 B 比舊的引擎值（950000 N/m²）低很多，引擎行為會改變。後來 `car.sedan` 改用 NCAP 擬合值（見上方「例外」）；其他型號仍採 CRASH 級別 |
| 同一個 Altis 的規格頁：U-CAR 欄位對應是推得 | 用 kingautos 的 1.8 經典單頁交叉確認長寬高軸距車重功率，一致 |
| Corolla Cross 尺寸：台灣 U-CAR 與日本 toyota.jp | 長寬高軸距一致；車重沒有第二來源 |
| 前輪距：Corolla Cross 與 Wish 取自日本版 | 台灣版輪距未取得，已在各筆 note 標明 |

## 六、其他限制

- NHTSA 實測是 1998 與 1992 年款，與 2025 年款的車身結構、安全氣囊與配重不同，所以 CG、慣量是「依車型級別估」，不是各車款實測。
- 休旅車與計程車共用 CR-V 一個樣本，沒有分散度。
- 警車（Luxgen S5）功率的 hp 單位沒有標示是 PS 還是 SAE 馬力，本庫依公制馬力換算。
- 救護車質量是基礎廂型車區間的中點，不含改裝；救護車實際更重、重心更高。
- 這些值還沒有接到任何引擎，引擎仍讀自己的表；`library/legacy.test.mjs` 仍保護引擎表與快照一致。
- 沒有調查行為層（sandbox IDM、走廊）的各車款值，七個型號都繼承 `car` 類別的 legacy 行為參數。
