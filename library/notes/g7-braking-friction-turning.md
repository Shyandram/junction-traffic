# G7 切片：煞車能力、輪胎路面摩擦、轉彎幾何（公開出處研究筆記）

2026-11-26 查閱。只有筆記，沒有改 `library/data/`、`schema.js` 或任何引擎檔，所以不動任何釘住的結果。所有數字都來自這次實際打開的文件或網頁；沒有打開的只列為線索，不進出處登錄。需求來源：G27 D12（煞車能力 = 物理層能力分布 × 當下抓地力；現行摩擦極限 0.92μg，S-47，[假設]）與 G26（最小轉彎半徑、軸距、前後懸）。

先說結論：

- **煞車能力**：只有小客車級（NHTSA 2001 年 Aberdeen 十輛 ABS 車）和一輛聯結車（SAE 2009 年）有可用的實測，而且都是單一場地、單一車輛組的結果。公車有一份 Altoona 全載實測。機車的數字是騎士達到的減速度，經第二手整理，混了技術與車況。自行車、單體大貨車沒有任何實測，只有法規下限。法規值一律是下限，不是均值。
- **0.92 沒有直接出處**。能報的是：法規下限（ABS 附著利用率 e > 0.75；機車 ABS 約 0.70 倍 PBC）、一個推得的小客車級範圍（0.82 到 0.96 倍 PFC），以及「聯結車實測約 0.5 g，而路面 PFC 0.93」，後者說明重型車乾路面是煞車力矩受限，不是摩擦受限，一個係數套全部類別是錯的。
- **μ**：沒有台灣現場輪胎摩擦量測。能放的是試驗場面值與法規指定的試驗路面值，標明各是哪種輪胎、哪種水膜。
- **轉彎**：台灣出處（市區道路設計規範的設計車種）把半徑定義得清楚，製造商頁面（Hino、成運）沒有定義「最小迴轉半徑」。兩者換成 G26 用的後軸中心半徑後，卡車落在 7.65 m（G26 暫用 9.40 m），公車落在 9.3 m 或 6.9 m（暫用 8.54 m，看製造商指的是哪一個點）。汽車與暫用值同一量級。
- **懸伸**：轎車與休旅車補到有出處的前後懸（第三方資料庫頁面）；機車與其餘型號仍缺。

## 〇、讀法與指標定義

減速度有三種不同的量，混用會出錯，每一列都標。

| 代號 | 意義 |
| --- | --- |
| `v²/2s` | 停車距離換算的距離平均減速度，含踏板與管路建立時間，所以低於穩態值，速度越低偏差越大 |
| `MFDD` | 法規的平均充分發展減速度（ECE R13 / R78 的 dm、MFDD），通常取 0.8v 到 0.1v 之間，不含建立時間 |
| `穩態` | 實測加速度計在減速度趨於穩定後的讀數 |

**閱讀等級**：

- **全文（原文）**：我下載或抓取原文並用 `pdftotext` 或 HTML 轉文字，直接讀到這個數字。
- **全文（摘要器）**：用 WebFetch 讀頁面，數字經小模型轉述，沒有逐字對原文。
- **全文（頁面圖片）**：PDF 內容是圖，轉成圖片後用人讀。
- **第二手**：別人整理的綜述。
- **搜尋摘錄**：只有搜尋結果的摘要句，沒有打開。這一級不進出處登錄。

**標準差的意義**：本筆記的標準差，除機車是騎士之間的變異外，都是同一輛車或同一組車的重複量測，不是車隊（不同車之間）的分布。**車隊之間的分布沒有任何出處**，下面每個「均值、spread」欄都要照這個讀。

## 一、最大減速度（G27 D12 的能力分布）

### 1.1 小客車級（`car.*`）

主要出處：NHTSA 2001 年 7 月 17 日《聯邦公報》公告（Vol. 66, No. 137，`nhtsa-fr-2001-07-17-ncap-brake-notice`），描述 1998 至 1999 年在 Aberdeen Test Center 的簡化 NCAP 煞車試驗。條件：十輛有 ABS 的車（五輛轎車含一輛對照車 Pontiac Grand Am、兩輛 minivan、一輛全尺寸 van、一輛 SUV、一輛只有後輪 ABS 的皮卡），100 km/h（62 mph）直線全力煞停，乾與濕瀝青，各十次，載重與輕載兩種條件；**公告沒有說各組平均距離是哪一種載重**，只說標準差是輕載條件。測試表面的 PFC：乾 0.89 到 0.95，濕 0.85 到 0.88。

| 組 | 條件 | 平均停車距離 | `v²/2s`（推導，100 km/h） | 重複量測的 SD | 讀法 |
| --- | --- | --- | --- | --- | --- |
| 五輛轎車 | 乾，ABS | 46.3 m | 8.33 m/s²（0.85 g） | 每輛十次停車的距離 SD 0.43 到 0.98 m，約 0.08 到 0.18 m/s² | 全文（原文） |
| 五輛轎車 | 濕，ABS | 51.2 m | 7.54 m/s²（0.77 g） | 距離 SD 0.55 到 1.88 m | 同上 |
| 三輛 van（兩 minivan 加一全尺寸） | 乾 | 50.3 m | 7.67 m/s²（0.78 g） | 距離 SD 0.40 到 0.95 m | 同上 |
| 三輛 van | 濕 | 52.7 m | 7.32 m/s²（0.75 g） | 距離 SD 0.27 到 1.01 m | 同上 |
| SUV 加皮卡（後輪 ABS） | 乾 | 56.4 m | 6.84 m/s²（0.70 g） | SUV 2.47 m；皮卡更大（駕駛要修調以免前輪鎖死） | 同上 |
| SUV 加皮卡 | 濕 | 62.2 m | 6.20 m/s²（0.63 g） | SUV 0.82 m | 同上 |
| 對照車 Grand Am | 乾 | 最短 42.4 m、最長 45.7 m | 9.10 與 8.44 m/s² | 範圍，不是 SD | 同上 |

- 最短一次 9.10 m/s²（0.93 g）是這份出處看到的最高單次值，不是上限。
- 煞車建立時間（約 0.2 s 的踏板應用）算在距離裡，所以 `v²/2s` 低於穩態值。沒有穩態值。
- 這是 1998 至 1999 年的十輛車，不代表現行台灣車款。**車輛之間的 SD 沒有**（只有分組平均）。
- 公告自己寫：踏板力 500 N 目標、實際峰值高到三倍，ABS 作動後對停車距離「看起來不受影響」；最關鍵的是煞車施加速率（0.2 s 內超過 445 N 才穩定）。
- 公告也寫：Aberdeen 與 TRC 之間 PFC 不同使停車距離差 6 到 15 英尺，同時在別處寫「小幅 PFC 變化與停車距離沒有相關」，兩句在同一份文件內並存，沒有調和。

**法規下限（不是能力分布）**：

| 規範 | 條件 | 值 | 換算 | 讀法 |
| --- | --- | --- | --- | --- |
| UN R13-H 02 系列（EU 2026/502 轉載） | M1，Type-0，100 km/h，引擎脫開，空車與滿載都要達到 | `MFDD ≥ 6.43 m/s²`，`s ≤ 0.1v + 0.0060v²`；引擎連接 80% vmax 時 5.76 m/s² | 0.66 g | 全文（摘要器，分段讀，附件三第 2.1.1 款） |
| 台灣車輛安全檢測基準附件四十二之三（動態煞車）§5.3.1 | M1、N1，同上 | 6.43 與 5.76 m/s²，與上列相同；聯結未煞車拖車的 M1 不得小於 5.4 m/s² | 同上 | 全文（原文） |
| UN R13 09 系列 Rev.5（2004 年版） | M1，Type-0，80 km/h | `MFDD ≥ 5.8 m/s²`，`s ≤ 0.1v + v²/150` | 0.59 g | 全文（原文，表以頁面圖片核對） |
| 49 CFR 571.135（FMVSS 135） | 冷效能，100 km/h，GVWR 與 LLVW | 停車距離 ≤ 70 m | `v²/2s` ≥ 5.51 m/s²；ABS 失效 ≤ 85 m（4.54）；熱第二次停車 ≤ 89 m（4.33） | 全文（原文） |

- R13 的 M1 下限改版：09 系列 5.8 m/s²（80 km/h）被 R13-H 的 6.43 m/s²（100 km/h）取代，兩者試驗速度不同，不能直接比。台灣現行採 6.43。
- 上表 NHTSA 平均能力（8.33 m/s²）高於所有法規下限，合理；SUV 加皮卡的 6.84 與 6.20 m/s² 已經接近 R13-H 的 6.43。

**本筆記沒有的**：Consumer Reports、Car & Driver、Euro NCAP 之類的車款分布（會員制、網站拒絕或沒打開）；沒有台灣車款的煞車量測。現在無法給車隊分布寬度。

### 1.2 機車（`motorcycle.*`）

**實測**：只有騎士達到的減速度，混了騎士技術與車況。出處是 Nathan Rose 的文獻回顧部落格文章（`rose-motorcyclist-braking-review`，第二手，網頁文字經摘要器讀，總表是圖片沒讀到）。該文列出 15 項研究，下面只收有數值、乾瀝青的：

| 研究（依該文） | 條件 | 值（g） | 備註 |
| --- | --- | --- | --- |
| Ecker 等 2001 | 300 位以上騎士約 600 次，Honda CB500，乾瀝青 | 均值 0.63，SD 0.12 | 非 ABS，騎士之間的變異 |
| Vavryn 2004 | 181 人 800 次，騎士自己的車，含 BMW 與速克達（ABS） | 非 ABS 有經驗者 0.67（SD 0.14），新手 0.57；ABS 0.80（SD 0.11） | 見下方出處衝突 |
| Bartlett、Baxter、Robar 2007 | 112 位騎士，乾瀝青或混凝土 | 只用後輪 0.37 ± 0.06；只用前輪 0.60 ± 0.16；前後並用 0.74 ± 0.15 | 騎士之間的變異 |
| Bartlett 與 Greear 2010 | 288 次，STAR 訓練車（250 cc 以下）與騎士自己的車 | 合併 0.62 ± 0.15（Basic I 0.60、Basic II 0.64、有經驗 0.61） | 非 ABS 假設，停車場，路面未寫 |
| Hugemann 與 Lange 1993 | 18 位騎士 74 次，乾瀝青 | 熟練者均值 0.70 到 0.81，新手 0.44 到 0.52 | |
| Dunn 2012 | BMW R1100RS（ABS）、Buell、Harley，多為乾瀝青 | BMW 前後並用 0.642 到 0.842；濕路 BMW 兩個煞車 0.637 到 0.827 | **唯一濕路值**，一輛車 |

- **出處衝突**：第一次搜尋摘要把 0.67 ± 0.14 歸給 Hugemann 與 Lange，網頁表格歸給 Vavryn。兩份原始論文（SAE）都沒打開，無法判定，暫以網頁表格為準，在此記錄。
- **騎士技術與車況混在一起**：所有機車均值是騎士達到的值，不是車輛能力；新手比熟練者低約 0.1 到 0.3 g。沒有任何一項是速克達（`motorcycle.scooter`）專用的有出處數值。Honda 或 SYM 的 CBS 速克達濕路減速度沒有找到（搜尋命中 RACC 報告與 KMUTNB 論文，前者拒絕存取，後者沒打開）。
- 拿這些值當能力分布時：ABS 乾路約 0.80 g（SD 0.11）是目前最直接的數字，非 ABS 約 0.62 到 0.67 g（SD 0.12 到 0.15）。後者含技術差異，用作「能力」會低估車輛，用作「騎士選擇的減速度」比較合理（屬 G27 D15 的行為分布）。

**法規下限**（UN R78 03 系列，日本國土交通省的英日對照版，`unece-r78-03-mlit`，全文（原文，`pdftotext`））：

| 條件 | 值 | 換算 |
| --- | --- | --- |
| L3，全部主煞車作動，乾，輕載，100 km/h 或 0.9 Vmax | `s ≤ 0.0060V²` | `v²/2s` ≥ 6.43 m/s² |
| L3，單一煞車控制（CBS 或分配式），60 km/h | `s ≤ 0.1V + 0.0076V²`，MFDD ≥ 5.1 m/s² | |
| L3，只有前輪煞車 | MFDD ≥ 4.4 m/s² | |
| L3，ABS，高摩擦路面（PBC 名目 0.9），60 km/h | `MFDD ≥ 6.17 m/s²` | 約 0.70 倍 PBC |
| L3，ABS，低摩擦路面（PBC ≤ 0.45） | `MFDD ≥ 6.87 × P`（P 是量到的 PBC） | 0.70 倍 P |

### 1.3 自行車（`bicycle.*`）

**沒有打開任何自行車減速度實測。** 只有法規下限：

- 16 CFR 1512（美國 CPSC 自行車規定，`cfr-16-1512-bicycles`，全文（原文，eCFR 轉文字））：騎士至少 68.1 kg 的手煞車、只有手煞車的車，從 24 km/h（等效地面速度超過 15 mph 的車）停車距離不得超過 4.57 m；等效地面速度較低的車從 16 km/h。換算 `v²/2s`：24 km/h 對 4.57 m 為 4.86 m/s²；16 km/h 對 4.57 m 為 2.16 m/s²。試驗是乾、清潔、鋪裝路面，測試道的摩擦係數「低於 1.0」，沒有給下限。這是下限，不是自行車的典型值。
- 搜尋摘錄（只有摘要，沒打開，**不進出處登錄**）：TRID 1701901 摘要寫雙煞車 0.40 到 0.71 g、只用後煞 0.25 到 0.37 g（11 到 21 mph）；MDPI 2673-4591/70/1/26 引述某車雙煞車乾瀝青平均 5.08 m/s²、電輔車約 4.15 m/s²；ScienceDirect S2666691X25001034 引述電動自行車約 6 m/s²。這些網站拒絕存取（403）或連線失敗，無法驗證，只能當線索。
- 濕路：沒有任何值。

### 1.4 公車（`bus.city`、`bus.coach`）

**Altoona（美國 FTA 公車測試）New Flyer XD40 柴油公車**（`altoona-new-flyer-xd40-1211`，全文（原文）；12 年 50 萬英里試驗，bus 編號 1211，2012 年 9 月到廠）。條件：煞車試驗在耐久試驗的 GVW 段之後，「煞車視為充分磨合」，**滿載 GVW 39,980 lb**（空車 27,730 lb，GVWR 42,540 lb），乾路面 skid number 70 到 76，濕路面 30 到 36，各速度四次直線全力煞停；報告在讀到的段落沒有提到 ABS。

| 速度 | 乾，四次停車距離（ft） | 平均 | `v²/2s`（推導） | 備註 |
| --- | --- | --- | --- | --- |
| 20 mph | 40.95、33.52、36.36、39.06 | 37.48 | 3.50 m/s²（0.36 g） | 逐次 3.20 到 3.91 |
| 30 mph | 68.67、66.04、69.94、62.44 | 66.78 | 4.42 m/s² | |
| 40 mph | 107.34、100.44、110.46、110.80 | 107.26 | 4.89 m/s² | |
| 45 mph | 141.58、155.68、130.95、120.01 | 137.06 | 4.84 m/s²（0.49 g） | 逐次 4.26 到 5.53，同一輛車 SD 約 0.54 m/s² |
| 20 mph 濕 | 34.47、30.18、30.09、29.18 | 30.98 | 4.23 m/s²（0.43 g） | |

- **兩個要當衝突記錄的現象**：(1) 同樣 20 mph，濕路停車距離（30.98 ft）反而比乾路（37.48 ft）短；(2) 20 mph 的 `v²/2s` 只有 3.5 m/s²，比 45 mph 的 4.84 低很多。後者符合「煞車建立時間在低速佔比大」，前者報告沒有解釋，可能與兩個路面的駕駛、起點或磨合有關，沒有證據判斷。不要把 20 mph 當能力。
- **能用的**：滿載乾路約 4.8 到 4.9 m/s²（`v²/2s`，40 與 45 mph），這是下限式的距離平均值（含建立時間），不是穩態值，也不是 MFDD。同一輛車的重複 SD 約 0.5 m/s²，車與車之間沒有資料。
- **法規下限**：49 CFR 571.121（FMVSS 121）Table II，60 mph，公車（載重與空車）≤ 280 ft（`v²/2s` ≥ 4.21 m/s²），欄位對應已對原文複核（`cfr-49-571-121-fmvss121`，全文（原文））。UN R13 Annex 4（2004 版）與台灣附件四十二之三 §6.3.1：M2、M3 Type-0，60 km/h，MFDD ≥ 5.0 m/s²，`s ≤ 0.15v + v²/130`。
- 4.84（距離平均）低於 5.0（R13 的 MFDD）不是衝突：兩者量的東西不同（前者含建立時間，後者取 0.8v 到 0.1v），試驗條件也不同（美國 45 mph 對 60 km/h）。
- **`bus.coach` 沒有任何實測**。成運 DM 規格表列 WABCO 四輪碟煞與 ABS（圖片讀），沒有減速度。

### 1.5 單體大貨車（`heavy_vehicle.*`）與聯結車（`articulated_vehicle.*`）

**單體大貨車（rigid_truck、garbage_truck、fire_engine、tow_truck）沒有任何實測**，只有下限：

| 規範 | 條件 | 值 | 換算 |
| --- | --- | --- | --- |
| FMVSS 121 Table II，60 mph | 滿載單體卡車 310 ft；空車單體卡車 335 ft | | 3.81 與 3.52 m/s² |
| UN R13 與台灣附件四十二之三 §6.3.1 | N2、N3，Type-0，60 km/h | `MFDD ≥ 5.0 m/s²`，`s ≤ 0.15v + v²/130` | |

**聯結車**：SAE 2009-01-2918（Bayan、Cornetto、Dunn、Sauer，SEA Limited，`sae-2009-01-2918-truck-brake-timing`，全文（原文，網路轉載版））。條件：2006 年 International 9400i 6x4 牽引車拖 2000 年 Trailmobile 48 英尺雙軸平板半拖車，TRC 混凝土 skid pad（名目 ASTM peak 0.93、slide 0.82），ABS 全作動，全力煞車，煞車已磨合。

| 載重 | 速度 | 穩態減速度（g），逐次 | 均值 | 備註 |
| --- | --- | --- | --- | --- |
| 空車（LLVW，zero payload） | 30 mph（三次）與 60 mph（五次） | 30 mph：0.61、0.54、0.64；60 mph：0.37、0.51、0.51、0.51、0.55 | 全部八次 0.53（SD 0.08，約 5.2 m/s²） | 60 mph 的 0.37 是離群，單一值 |
| 滿載 GCW 80,000 lb | 30 mph（四次）與 60 mph（四次） | 30 mph：0.51、0.53、0.56、0.54；60 mph：0.44、0.41、0.45、0.46 | 全部八次 0.49（SD 0.05，約 4.8 m/s²） | 表中另有第 38、39 次沒有列穩態值 |

- **只有一輛車**。SD 是同一輛的重複量測。60 mph 滿載（0.44）明顯低於 30 mph 滿載（0.54），可能是煞車熱衰退或磨合，論文沒有分析，沒有證據判斷。
- 穩態 0.5 g 對 PFC 0.93 的比約 0.53。**重型氣煞車乾路面是煞車力矩受限，不是摩擦受限**。
- 濕路：同一份論文在 TRC 濕 Jennite（peak 0.30 到 0.34、slide 0.15）彎道（半徑 500 ft）上做半載 30 mph 煞停，穩態 0.13 到 0.20 g（五次，ABS 開啟與關閉混在一起）。這是彎道煞車，不是直線，也只有一個載重。
- 法規下限：FMVSS 121 60 mph，滿載牽引車（兩軸，或三軸 70,000 lb 以下）250 ft（4.72 m/s²）、三軸大於 70,000 lb 的牽引車 310 ft（3.81）、空載牽引車 235 ft（5.02）；R13 N3 為 5.0 m/s²。
- 搜尋摘錄矛盾（不進出處登錄）：一篇 2023 年 Applied Sciences（MDPI）論文的搜尋摘要說，約 15 t 的空載聯結車乾路約 7.25 到 7.5 m/s²，另一項「harsh braking」研究說平均最大 8.6 m/s²。這與 SAE 的 5.2 m/s² 差很多；MDPI 拒絕存取，沒有打開，無法判定誰對。**在查證前不要用**。
- Hart 與 Bruza（`hart-bruza-brake-comparison`，全文（原文）；作者在澳洲，試驗地點未讀到）在連續灑水、估計 μ 0.45 的彎道上，各種拖車與牽引車組合的最大穩定平均減速度 0.156 到 0.273 g；彎道限制，不是直線能力。

### 1.6 建議的物理層參數（G27 D12 要的 mean、spread、bounds）

以下是**推導與建議**，不是出處值，標 [推導]。能放的只有這些：

| 類別 | 條件 | 均值 | spread | 下界 | 上界 | 狀態 |
| --- | --- | --- | --- | --- | --- | --- |
| car（轎車） | 乾，ABS | 8.3 m/s²（`v²/2s`） | 車與車之間沒有出處；重複 SD 0.1 到 0.2 | 6.43（R13-H，只有新車型的下限，不是分布下界） | 沒有出處；觀察到單次最高 9.1 | 單一組（1998 至 1999，五輛） |
| car（van） | 乾，ABS | 7.7 | 同上 | 同上 | | 三輛 |
| car（SUV、皮卡） | 乾 | 6.8 | | | | 兩輛，含後輪 ABS 皮卡 |
| car 各組 | 濕，ABS | 轎車 7.5、van 7.3、SUV 加皮卡 6.2 | | | | 試驗場濕瀝青 PFC 0.85 到 0.88，不是一般濕路 |
| motorcycle | 乾，ABS | 0.80 g（騎士達到） | SD 0.11 g（騎士之間） | 6.17 m/s²（R78，ABS） | 沒有出處 | 第二手 |
| motorcycle | 乾，非 ABS | 0.62 到 0.67 g | SD 0.12 到 0.15 g | | | 第二手，含技術差異 |
| bicycle | 乾 | **沒有** | | 4.86 m/s²（只是 CPSC 對煞車的下限，不是人達到的值） | | 只有法規 |
| bus | 乾，滿載 GVW | 約 4.8 到 4.9 m/s²（距離平均，含建立時間） | 重複 SD 約 0.5 | 4.21（FMVSS 121 距離換算）；5.0（R13，MFDD，另一種量） | | 單一車型 |
| heavy_vehicle（單體） | | **沒有** | | 3.5 到 3.8（FMVSS 121）；5.0（R13） | | 只有法規 |
| articulated_vehicle | 乾，ABS，單一牽引車加平板 | 空車 5.2、滿載 4.8（穩態） | 重複 SD 0.5 到 0.8 m/s² | 3.8 到 5.0（法規） | | 一輛車 |

不要把法規下限當均值。截斷上限應是摩擦極限，它隨類別不同（見第二節）。

## 二、摩擦極限係數（取代 0.92）

**沒有直接的出處支持 0.92，也沒有一個可套用於所有類別的出處係數。** 能報的：

**(a) 法規下限（附著利用率）**：

- UN R13 Annex 13 §5.2.1、§6.2.1（2004 年版，M、N 類）：ABS 附著利用率 `e > 0.75`，在 PBC 約 0.8 的乾路與 0.3 以下的濕路、50 km/h 起始量測；空車與滿載都要。R13-H 的 Annex 6 沒讀到（EUR-Lex 頁面分段取，附件六在讀到的範圍之外）。
- UN R78 03 系列：機車 ABS，MFDD ≥ 6.17 m/s²（PBC 名目 0.9）與 ≥ 6.87 × P（低摩擦路面）都等於約 0.70 倍 PBC。
- 這些都是**下限**，ABS 設計只要達標就核准。

**(b) 推導的小客車級範圍**：用第 1.1 節的 `v²/2s`（g）除以同一份公告的 PFC：

| 組 | 乾 | 濕 |
| --- | --- | --- |
| 轎車（五輛） | 0.85 g ÷ PFC 0.89 到 0.95 = 0.89 到 0.96 | 0.77 g ÷ 0.85 到 0.88 = 0.87 到 0.90 |
| van（三輛） | 0.78 ÷ 0.89 到 0.95 = 0.82 到 0.88 | 0.75 ÷ 0.85 到 0.88 = 0.85 到 0.88 |
| SUV 加皮卡 | 0.70 ÷ 0.89 到 0.95 = 0.73 到 0.78 | 0.63 ÷ 0.85 到 0.88 = 0.72 到 0.74 |

- **轎車的 0.89 到 0.96 剛好包含 0.92，但這不是出處**：它只是五輛 1998 年款的距離平均除以參考胎 PFC。分母是 ASTM E1136 參考胎在 40 mph 量到的峰值，與車輛自己輪胎的峰值不同；分子含煞車建立時間；van 與 SUV 組只有 0.73 到 0.88。公告自己也說 PFC 小變化與停車距離沒有相關，所以這個比值對 PFC 的測量誤差不穩。
- **美國現行規範的乾路 PFC 已改**：公告當時寫「名目 0.90」；FMVSS 135 現行條文 S6.2.1 與 FMVSS 121 S6.1.7 寫 1.02（ASTM F2493 參考胎、ASTM E1337-19、40 mph、不灑水）；UN R78 附件三仍寫名目 0.9。同樣叫「乾路」，參考值差 13%，比值要看分母用哪一代。
- FMVSS 135 的 `z = 0.9k`（S7.4.5）不是摩擦利用係數：它是**沒有 ABS 的車**，後軸附著利用曲線必須低於的限線，用來避免後輪先鎖死，**不能引用成 0.92 的出處**。

**(c) 反例：重型車**。SAE 聯結車穩態 0.49 到 0.53 g，路面 PFC 0.93，比值約 0.53；Altoona 公車 0.49 g 對 skid number 70 至 76 的路面（約 0.7，兩種量不同，只是量級）。乾路面這些車受煞車力矩限制，不論摩擦極限設多少，能力都落在約 0.5 g。所以 D12 的「能力 × 抓地力」不是一個摩擦係數乘以全部類別，建議用 **min(能力分布抽樣, ζ_類別 × μ × g)**，ζ 要依類別給：

- 小客車級 ABS：約 0.72 到 0.96（推導，範圍裡有 0.92 但不是出處）；
- 機車：下限約 0.70，上限沒有出處；
- 重型車：乾路面不起限制作用，濕路面或低 μ 才可能由摩擦限制，沒有直接量。

引擎現行的 0.92μg 乘乾路 μ 1.0 為 9.0 m/s²；高於小客車級各組均值（8.3、7.7、6.8），低於單次最高 9.1；對重型車則完全不起作用。

## 三、摩擦係數 μ（依路面與濕度）

引擎現行 `SURFACE_MU`（見 `environment.md`）乾峰值 1.0、濕峰值 0.72，維持 `legacy`。下表是這次補到的對照，**每一列都標量測方法**；沒有台灣現場輪胎摩擦。

| 出處 | 表面與濕度 | 量與方法 | 值 | 閱讀 |
| --- | --- | --- | --- | --- |
| NHTSA 2001 公告 | Aberdeen 乾瀝青試驗路面 | PFC，ASTM E1136 參考胎，ASTM E1337，40 mph | 0.89 到 0.95（Phase I）；三場地輪迴 0.91 到 1.00 | 全文（原文） |
| 同上 | Aberdeen 濕瀝青（灑水） | 同上 | 0.85 到 0.88；三場地輪迴 0.83 到 0.97 | 同上 |
| FMVSS 135、121（現行 CFR） | 法規指定乾試驗面 | PFC，ASTM F2493 參考胎，E1337-19，40 mph，不灑水 | 1.02 | 全文（原文） |
| FMVSS 121 | 法規指定濕試驗面 | 同上，灑水 | 0.55 | 同上 |
| UN R78 03 系列 | 高摩擦面 | PBC | 名目 0.9 | 全文（原文） |
| UN R78 03 系列 | 低摩擦面 | PBC | ≤ 0.45 | 同上 |
| SAE 2009-01-2918 | TRC 混凝土 skid pad，乾 | ASTM peak、slide | 0.93、0.82 | 全文（原文） |
| 同上 | TRC 濕 Jennite（瀝青表面塗封層），濕 | ASTM peak、slide | peak 0.30 到 0.34、slide 0.15 | 同上 |
| Altoona（XD40 報告） | PTI 試驗跑道，乾與濕 | skid number | 70 到 76（乾）、30 到 36（濕） | 全文（原文） |
| `vti-report-980-friction`（已有出處） | 瑞典新鋪面，濕，70 km/h | SFT，自動灑水，約 15 % 滑移 | 眾數級距 0.65 到 0.70 | 見 `environment.md` |

- **只有 VTI 一筆是一般道路濕路。** 其餘都是試驗場，濕的 0.85 到 0.88 已經高於引擎的 0.72 與 VTI 的 0.65 到 0.70，不能用作道路濕路。
- 水泥混凝土、透水瀝青、鋪磚、標線、鋼蓋：只有 SAE 的混凝土 skid pad（乾 0.93）；其餘沒有輪胎摩擦。這與 `environment.md` 第五節的缺口相同，沒有新增。
- 台灣的出處：只搜到論文與研究摘要的線索（臺大、成大碩士論文，BPN 與 DFT 對照；成大論文稱 ABS 約縮短 10 到 15% 煞車距離），沒打開，不進出處登錄。沒有找到台灣鋪面的輪胎摩擦係數。
- 速度與水膜的影響：此次沒有新增；沿用 VTI 報告的 0.55 在 40 km/h 約等於 0.50 在 70 km/h。

## 四、轉彎幾何（G26）

### 4.1 要先講清楚的：三個「半徑」不是同一個量

- **G26 的量**：`1/κ_max = ℓ_wb / tan δ_max`，後軸中心的路徑半徑（來源：`g26-lateral-kinematics-design.md` §3.2、§3.3）。暫用值 rigid_truck 9.40 m、bus.city 8.54 m、car.sedan 3.95 m，轉向角是 legacy 0.6 rad 前後（0.6、0.62、0.6）。
- **製造商的「最小迴轉半徑」**：Hino、成運、U-CAR 的頁面都沒有定義。可能是外側前輪輪跡半徑（日系規格慣例；本筆記沒有打開任何日本規格定義文件），也可能是車身最外點。兩種讀法換成 G26 的量差很多，所以下面並排列出，都標 [推導]，不合併成一個數。
- **台灣設計規範**：圖 1.1 到 1.6 有標示：`R`（左前輪最小轉向半徑，外側前輪輪跡），`MIN`（右後輪內側輪跡），`MAX`（前懸外角的軌跡）。這是**設計車種**的包絡，不是某輛車的規格。

換算公式（`ℓ` 軸距，`t` 前輪距，`W` 車寬，`o_f` 前懸）：

- 讀法 A（R 是外側前輪輪跡）：`R_ra = √(R² − ℓ²) − t/2`；
- 讀法 B（R 是車身外側角點）：`R_ra = √(R² − (ℓ + o_f)²) − W/2`。

### 4.2 各型號

| 型號 | 製造商值與出處 | ℓ | 前懸 / 後懸 | 讀法 A 的 `R_ra`（δ） | 讀法 B 的 `R_ra`（δ） | 暫用值 |
| --- | --- | --- | --- | --- | --- | --- |
| `heavy_vehicle.rigid_truck`（Hino 500 底盤 GH8J-T8A-UGF） | 最小迴轉半徑 10,800 mm，單位列為 mm，頁面沒有定義（`hino-tw-500-17t-chassis`，全文（原文，curl 解析 HTML，整列對欄位逐格複核）） | 6.43 | 1.28 / 2.675 m | 7.65 m（0.70 rad，t 取底盤頁前輪距 2.05 m） | 6.31 m（0.80 rad，W 取 2.5 m） | 9.40 m（0.6 rad） |
| 同一頁其他底盤 | K8A 8,000、P8A 9,400、M8A 8,700、R8A 9,900、T8G 10,800 mm | 4.63、5.53、5.08、5.83、6.45 | 前懸全 1.28 m | 未算 | 未算 | |
| `bus.city`（成運 MB120NSE，2 門） | 「Turning Radius (m) 12」，整數，沒有定義（`master-mb120nse-12m2d-dm`，全文（頁面圖片）） | 6.1 | 2.73 / 3.30 m | 約 9.3 m（0.58 rad；前輪距不在出處，假設 2.0 到 2.2 m，結果 9.23 到 9.33） | 6.88 m（0.73 rad，W = 2.49 m） | 8.54 m（0.62 rad） |
| `bus.coach` 旁證（Hino RM 360P 大客車底盤） | 最小迴轉半徑 9,500 mm（`hino-tw-rm360p-bus-chassis`，全文（原文）） | 6.0 | 2.435 / 3.38 m | 約 6.3 m（0.76 rad，t 假設 2.1 m） | 約 3.1 m（W 假設 2.5 m） | 無 |
| `articulated_vehicle.semi_trailer` 牽引車（Hino 700 SH1E…） | 最小迴轉半徑 5,900 mm，五個車型相同，**只是牽引車，沒有聯結後的值**（`hino-tw-700-tractor`，全文（原文）） | 3.30 | 1.41 / 0.935 m | 未算（沒有輪距的列入欄位） | 未算 | 無 |
| `car.sedan`（Corolla Altis） | 「迴轉半徑」5.2 m（GR Sport 5.4 m），沒有寫「最小」（`ucar-altis-spec`，全文（摘要器）：頁面表格排版難讀，對應是順序推得）；auto-data 全球版 E210 頁面寫 `Minimum turning circle (turning diameter)` 10.4 到 10.8 m，即半徑 5.2 到 5.4 m（標籤明寫最小與直徑） | 2.70 | 0.935 / 0.995 m | 3.68 到 3.91 m（0.63 rad 起，t = 1.531 m） | 沒算（`√(R² − (ℓ + o_f)²)` 需 R > 3.64 才有值，5.2 時為 2.83 m） | 3.95 m（0.6 rad） |
| `car.police`（Luxgen S5） | turning circle 10.8 m（`autodata-luxgen-s5-1.8i-170hp-at`，全文（摘要器），沒有標最小或直徑） | 2.72 | 頁面未列 | 若 10.8 是直徑，R 5.4 m，`R_ra` 3.89 m | | 無 |
| `car.ambulance`（VW T6.1 Kombi L2H1） | Minimum turning circle 13.2 m（`autodata-vw-t6-1-kombi-150-dsg-l2h1`，全文（摘要器）） | 3.40 | 0.906 / 0.998 m | R 6.6 m；輪距頁面沒列，未換算 | | 無 |
| `car.suv`（Corolla Cross） | 全球版 facelift 頁面沒列轉彎半徑；搜尋摘錄寫其他年式 10.4 m（沒打開） | 2.64 | 0.955 / 0.865 m | 無 | | 無 |
| `motorcycle.scooter`（SYM 迪爵 125） | **沒有**（TVBS 規格表沒有迴轉半徑欄） | 1.25 | 沒有 | | | 2.29 m |

**判讀**（[推導]，依賴上面的讀法假設）：

- 汽車：讀法 A 的 3.68 到 3.91 m 與暫用的 3.95 m 同一量級，沒有衝突。
- 卡車（讀法 A）：7.65 m 小於暫用的 9.40 m，也接近 G26 §3.7 所說預設路口右轉動線最小半徑 7.86 m。意思是 Hino 的轉向角（約 0.70 rad）大於暫用的 legacy 0.6 rad。若讀法 B，結果更小。
- 公車：兩個讀法落在暫用值 8.54 m 兩邊（9.3 與 6.9），無法判定暫用值偏大或偏小。
- RM 360P 讀法 B（約 3.1 m）會推出約 1.1 rad 的轉向角，不合理；這是我的判斷，不是出處。
- Hino 底盤頁的 K8A、P8A 兩個車型，頁面的全長列與最小迴轉半徑列數值剛好都是 8,000 與 9,400 mm；M8A、R8A、T8A 的兩列不同（8,650、9,700、10,450 對 8,700、9,900、10,800）。可能是巧合，也可能第一組有欄位錯位，沒有證據判斷；本筆記只用 T8A 與 RM 360P。
- **建議**：G26 把「最小迴轉半徑」寫成參數庫欄位時，必須同時寫定義（外側前輪輪跡或車身外角），否則兩個讀法差到 1.3 至 2.5 m。目前 `schema.js` 沒有這個欄位，沒有改。

### 4.3 台灣設計車種（市區道路及附屬工程設計規範，115 年 4 月 23 日修正）

`nlma-urban-road-design-code-115`（既有出處；本次補讀第一章表 1.1，並把圖 1.1 至 1.6 轉成圖片讀半徑標註；WB12 那一頁依頁序判定為圖 1.4，沒有看到圖名）。表 1.1 的車體尺寸（m）：

| 設計車種 | 全長 | 全寬 | 前懸 | 前軸距 | 後懸 | 備註 |
| --- | --- | --- | --- | --- | --- | --- |
| 小客車 P | 5.5 | 2.1 | 0.9 | 3.3 | 1.3 | |
| 貨車 SU | 9.0 | 2.5 | 1.2 | 6.0 | 1.8 | |
| 大客車 BUS | 12.2 | 2.5 | 2.1 | 7.6 | 2.5 | |
| 中型半聯結車 WB12 | 15.0 | 2.5 | 1.2 | 3.9 | 1.8 | 中軸距 7.5，結軸 0.6 |
| 大型半聯結車 WB15 | 16.5 | 2.5 | 0.9 | 5.4 | 0.6 | 中軸距 9.0，結軸 0.6 |
| 全聯結車 WB18 | 20.0 | 2.5 | 0.6 | 3.0 | 1.0 | 中 6.1、軸結 1.2、結軸 1.7、後軸距 6.4 |

圖上的半徑（人讀圖片，圖注：適用設計速率小於 20 km/h 的轉向彎道、迴轉或槽化設計）：

| 設計車種 | R（左前輪） | MIN（右後輪內側） | MAX（前懸外角） | 讀法 A 的 `R_ra`（用 MIN 反推的輪距） |
| --- | --- | --- | --- | --- |
| P | 7.50 | 4.94 | 8.05 | 約 5.83 m |
| SU | 13.00 | 9.04 | 13.59 | 約 10.29 m |
| BUS | 13.00 | 8.09 | 14.32 | 約 9.32 m |
| WB12 | 13.00 | 7.17 | 13.41 | |
| WB15 | 14.00 | 6.69 | 14.37 | |
| WB18 | 14.00 | 7.21 | 14.14 | |

- 我檢查 P 與 BUS 的 MIN 值是否與 R 與軸距的自行車模型一致：P 的 `√(7.5² − 3.3²) − 4.94 = 1.80 m` 等於圖上輪距，BUS 同樣得 2.46 m，所以 R 是外側前輪輪跡、MIN 是內側後輪輪跡，這個定義有自洽證據。
- **這是設計包絡，不是車輛能力**：BUS 的 `R_ra` 約 9.32 m，SU 約 10.29 m，都大於暫用的 8.54 與 9.40 m；P（軸距 3.3 m，比 Altis 長 0.6 m）的 5.83 m 大於暫用的 3.95 m。意思是 G26 暫用值比設計規範假設的車轉得更緊。
- 規範的轉向軌跡圖只標了 R、MIN、MAX，沒有標轉向角。
- 道路交通安全規則第 106 條（迴車）第 6 款：「聯結車不得迴轉」（`tw-road-traffic-safety-rules`，既有出處，本次全文再讀到）。這是行為規則，與轉彎能力無關，但 G26 若要模擬聯結車迴轉要注意。我用「迴轉」「轉彎半徑」「轉彎圓」關鍵字在整部規則裡搜尋，沒有找到最小轉彎半徑的限值。

### 4.4 軸距與前後懸

| 型號 | 軸距 | 前懸 | 後懸 | 出處與讀法 |
| --- | --- | --- | --- | --- |
| `car.sedan` | 2.70 m | 0.935 m | 0.995 m | auto-data Corolla XII (E210) 1.8i hybrid 頁面（全球版，長 4,630 與軸距 2,700 與台灣 Altis 相同；加起來 4,630 mm；`autodata-corolla-e210-hybrid`，全文（摘要器）） |
| `car.suv` | 2.64 m | 0.955 m | 0.865 m | auto-data Corolla Cross facelift 2024 hybrid 頁面（長 4,460，三者加起來剛好 4,460；`autodata-corolla-cross-2024-hybrid`，全文（摘要器）） |
| `car.ambulance` | 3.40 m | 0.906 m | 0.998 m | 既有（`autodata-vw-t6-1-kombi-150-dsg-l2h1`），本次再讀頁面，一致 |
| `car.police`（Luxgen S5） | 2.72 m | **頁面未列** | **頁面未列** | 長 4,690 mm，加起來差 1,970 mm，分配不明 |
| `car.taxi`、`car.van`、`car.light_truck` | 見既有筆記 | **沒有** | **沒有** | 這次沒有找 |
| `motorcycle.*` | scooter 1.25（TVBS 規格表）、Gogoro EZZY 1.34 | **沒有** | **沒有** | TVBS 兩份規格表都沒有前後懸 |
| `bus.city` | 6.10 | 2.73 | 3.30 | 既有（成運 DM） |
| 對照：Altoona New Flyer XD40（40 ft 柴油市區公車） | 283.25 in = 7.195 m | 86.0 in = 2.184 m | 120.75 in = 3.067 m | `altoona-new-flyer-xd40-1211`，全長 40 ft 10 in = 12.446 m，三者相加吻合 |
| 對照：Hino RM 360P 大客車底盤 | 6.00 | 2.435 | 3.38 | 既有 |
| `heavy_vehicle.rigid_truck`（Hino 500 底盤） | 6.43 | 1.28 | 2.675（底盤）或 3.395（整車推導） | 既有 |
| `articulated_vehicle.semi_trailer` 牽引車 | 3.30 | 1.41 | 0.935 | 既有（本次對 HTML 原文複核） |

- **G26-D5 的對稱假設在汽車上誤差很小**：轎車對稱值 0.965 m，實測 0.935 與 0.995，差 ±0.03 m；休旅車對稱 0.91 m，實測 0.955 與 0.865，差 ±0.05 m。對公車與卡車不能用對稱：公車前懸只占全長的 17.5 到 23%，後懸占 25 到 28%；Hino 底盤前懸占全長的 12%，後懸 26%。
- 機車的前後懸仍缺，對稱假設（0.275 m）沒有出處。

## 五、出處之間的衝突

| 項目 | 出處 A | 出處 B | 處理 |
| --- | --- | --- | --- |
| 乾路 PFC 參考值 | NHTSA 2001 公告：名目 0.90；UN R78：名目 0.9 | FMVSS 135 與 121 現行：1.02（F2493 參考胎） | 參考胎換代，同為乾路但差 13%，比值要標分母 |
| M1 的法規下限 | R13 09 系列（2004 版）：5.8 m/s²，80 km/h | R13-H 02 系列與台灣附件：6.43 m/s²，100 km/h | 試驗速度不同；現行取 6.43 |
| NHTSA 公告內部 | Aberdeen 與 TRC 的 PFC 不同使停車距離差 6 到 15 ft | 同文：PFC 小變化與停車距離沒有相關 | 沒有調和；PFC 比值穩定性有疑 |
| Altoona 乾濕 | 20 mph 乾 37.48 ft | 20 mph 濕 30.98 ft（較短） | 報告沒有解釋；20 mph 不當能力 |
| 機車 0.67 ± 0.14 的歸屬 | 搜尋摘要：Hugemann 與 Lange | 網頁表格：Vavryn 2004 | 兩份原始論文沒打開，未判定 |
| 聯結車能力 | SAE 實測穩態約 0.5 g（約 5 m/s²） | 搜尋摘錄（MDPI 2023）：7.25 到 7.5 m/s² | 後者沒打開；未判定 |
| 最小迴轉半徑 | Hino 卡車 10.8 m、成運公車 12 m（無定義） | G26 暫用值換算 | 兩個讀法分開列（見 4.2），不合併 |
| 設計包絡與暫用值 | 設計規範 BUS 的 `R_ra` 9.32 m | G26 暫用 8.54 m | 設計值保守，不是車輛能力 |
| 聯結車 Hino 底盤頁 | K8A、P8A 的全長列與迴轉半徑列數值相同 | M8A、R8A、T8A 兩列不同 | 可能巧合，未判定 |
| 單車能力與法規 | Altoona 公車 4.84 m/s²（距離平均） | R13 M3 MFDD 5.0 | 量不同，不算衝突 |

## 六、仍然缺的

| 類別 | 欄位 | 缺什麼 | 下一步 |
| --- | --- | --- | --- |
| car | 車隊之間的最大減速度分布 | 只有 1998 至 1999 年十輛車的組平均；沒有車款分布、沒有台灣車款 | Consumer Reports、Car & Driver、Euro NCAP 會員制或沒打開；或開 NHTSA 資料庫（本次 nhtsa.gov 拒絕存取） |
| car | 濕路面（一般道路）能力 | 只有試驗場濕瀝青（PFC 0.85 到 0.88） | 找一般濕路的實測 |
| car | 穩態值與建立時間 | 只有距離平均 | NHTSA 論文（SAE 1999-01-1287、Woods 2001）當時拒絕存取 |
| motorcycle | 速克達專用能力、CBS 濕路 | 沒有 | FIA 輕型機車報告（RACC）拒絕存取；KMUTNB、UKM 論文沒打開 |
| motorcycle | 原始論文（Vavryn 2004、Bartlett 2007） | 只讀到綜述 | SAE |
| bicycle | 任何實測 | 沒有 | MDPI、IEEE、TRID、ScienceDirect 都拒絕存取或沒有內容；需另開途徑 |
| bus | `bus.coach`；市區公車 ABS 穩態、濕路 | 只有一份 40 ft Altoona 距離平均 | 其他 Altoona 報告（不同車型）；穩態值 |
| heavy_vehicle | 單體大貨車、垃圾車、消防車、拖吊車 | 沒有實測 | NHTSA 與 Altoona 之外的貨車試驗 |
| articulated_vehicle | 多車、多載重、濕路直線 | 一輛車一個場地 | |
| 全部 | 摩擦極限係數 ζ | 沒有直接出處 | 見第二節 |
| 全部 | 台灣道路的輪胎摩擦 | 沒有 | 運輸研究所與公路局的量測；本次未取得 |
| 路面 | 水泥混凝土、透水瀝青、鋪磚、標線 | 輪胎摩擦 | 同 `environment.md` |
| 轉彎 | 最小迴轉半徑的定義（Hino、成運、U-CAR、auto-data） | 沒有說明 | 向製造商取規格說明或型式審驗書 |
| 轉彎 | 機車、自行車、聯結車（含拖車）的最小迴轉半徑 | 沒有 | |
| 前後懸 | 機車全部、taxi、van、light_truck、police | 沒有 | 製造商側視圖或第三方資料庫 |
| 轉向角 | 各型號最大轉向角 | 都是 legacy 或 unavailable | 由製造商迴轉半徑與定義反推（見 4.2），仍需定義 |

## 七、出處登錄提案

以下依 `library/README.md` 的 `sources` 形狀，只收這次實際打開的。`retrieved` 都是 2026-11-26。**這個區塊原本不進 `library/data/`**；v0.9 T8（2026-12-09）已把它寫進 `library/data/v2/sources.js`（參數集 `library-v2`，預設關，引擎不讀，見第九節）。沿用的既有出處不重複列（見表後）。

```js
export const PROPOSED_SOURCES = [
  {
    id: "unece-r13-09-rev5-2004",
    kind: "regulation",
    title: "UN Regulation No. 13: Uniform provisions concerning the approval of vehicles of categories M, N and O with regard to braking (E/ECE/324 Rev.1/Add.12/Rev.5, 09 series incl. Supplement 7)",
    publisher: "UNECE (United Nations)",
    year: 2004,
    url: "https://documents.un.org/doc/undoc/gen/g04/238/76/pdf/g0423876.pdf",
    retrieved: "2026-11-26",
    applies: "Annex 4 §2.1.1: M1 Type-0 80 km/h dm ≥ 5.8 m/s2; M2, M3, N1, N2, N3 dm ≥ 5.0 m/s2 (test speeds 60 km/h except N1 80 km/h); Annex 13 §5.2, §6.2: ABS adhesion utilisation e > 0.75 on surfaces of about 0.8 (dry) and 0.3 or less",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文，表 §2.1.1 以頁面圖片核對。2004 年版；M1 已由 R13-H 取代。法規下限，不是能力分布。"
  },
  {
    id: "eurlex-un-r13h-02-reg-2026-502",
    kind: "regulation",
    title: "UN Regulation No 13-H (02 series) as published in Regulation (EU) 2026/502: braking of vehicles of categories M1 and N1",
    publisher: "Official Journal of the EU (UNECE R13-H)",
    year: 2026,
    url: "https://eur-lex.europa.eu/eli/reg/2026/502/oj/eng",
    retrieved: "2026-11-26",
    applies: "Annex 3 §2.1.1: Type-0, 100 km/h, engine disconnected: dm ≥ 6.43 m/s2, s ≤ 0.1v + 0.0060v2; engine connected: dm ≥ 5.76 m/s2",
    supports: ["max_decel_mps2"],
    note: "WebFetch 分段（0 到 100k、150k 到 350k 字元）讀，Annex 3 經摘要器轉述，未逐字複核；同值已由台灣附件四十二之三原文交叉驗證。Annex 6（ABS 附著利用率）不在讀到的範圍。"
  },
  {
    id: "tw-vsc-annex-42-3-dynamic-braking",
    kind: "regulation",
    title: "車輛安全檢測基準 附件四十二之三 動態煞車",
    publisher: "交通部（rootlaw 轉載）",
    year: 2026,
    url: "https://www.rootlaw.com.tw/Attach/L-Doc/A040110050009300-1150626-14000-077.pdf",
    retrieved: "2026-11-26",
    applies: "§5.3.1：M1、N1 Type-0 平均最佳減速度 ≥ 6.43 m/s2（引擎脫開）、5.76 m/s2（引擎連接）；§6.3.1：M2、M3、N2、N3 ≥ 5.0 m/s2；§6.3.2、§6.3.6 副煞車與殘餘煞車",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文。與 R13-H、R13 一致，台灣法規下限，不是能力分布。"
  },
  {
    id: "unece-r78-03-mlit",
    kind: "regulation",
    title: "UN Regulation No. 78 (03 series): vehicles of categories L1 to L5 with regard to braking (MLIT 英日對照版)",
    publisher: "UNECE；日本國土交通省",
    url: "https://www.mlit.go.jp/jidosha/un/UN_R078.pdf",
    retrieved: "2026-11-26",
    applies: "Annex 3 §3.3、§4.3、§9.3、§9.4：L3 乾路停車下限（6.43、5.1、4.4 m/s2）；ABS MFDD ≥ 6.17 m/s2（PBC 名目 0.9）與 ≥ 6.87 × P；§1.1：高摩擦面 PBC 名目 0.9、低摩擦面 PBC ≤ 0.45",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文。出版年未知（檔案沒有標日期），入庫時查證。"
  },
  {
    id: "cfr-49-571-135-fmvss135",
    kind: "regulation",
    title: "49 CFR 571.135 (FMVSS No. 135) Light vehicle brake systems",
    publisher: "NHTSA, eCFR",
    year: 2022,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-49?part=571&section=571.135",
    retrieved: "2026-11-26",
    applies: "S6.2.1 PFC 1.02（ASTM F2493、E1337-19、40 mph、不灑水）；S7.5.3(a) 冷效能 100 km/h ≤ 70 m；S7.8.3 ABS 失效 ≤ 85 m；S7.4.5 後軸 z = 0.9k（無 ABS 車的附著利用限線）",
    supports: ["max_decel_mps2", "surface friction reference"],
    note: "curl 取 eCFR HTML 轉文字，全文原文。最後修正 87 FR 34810（2022-06-08）。"
  },
  {
    id: "cfr-49-571-121-fmvss121",
    kind: "regulation",
    title: "49 CFR 571.121 (FMVSS No. 121) Air brake systems",
    publisher: "NHTSA, eCFR",
    year: 2022,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-49?part=571&section=571.121",
    retrieved: "2026-11-26",
    applies: "Table II 60 mph 服務煞車停車距離：公車 280 ft、滿載單體卡車 310、空車單體 335、滿載牽引車（兩軸）250、（三軸大於 70,000 lb）310、空載牽引車 235；S6.1.7 乾 PFC 1.02、S5.3.6.1 濕 PFC 0.55",
    supports: ["max_decel_mps2"],
    note: "curl 取 eCFR HTML 轉文字，Table II 欄位對應已對原文與備註核對。最後修正 87 FR 34808。法規上限距離，換算減速度是下限。"
  },
  {
    id: "cfr-16-1512-bicycles",
    kind: "regulation",
    title: "16 CFR Part 1512 Requirements for bicycles",
    publisher: "US CPSC, eCFR",
    year: 2026,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-16?part=1512",
    retrieved: "2026-11-26",
    applies: "§1512.5、§1512.18：手煞車與腳煞車從 24 km/h 或 16 km/h 停車距離 ≤ 4.57 m；試驗路面乾、清潔、鋪裝，摩擦係數「低於 1.0」",
    supports: ["max_decel_mps2"],
    note: "curl 取 eCFR HTML 轉文字。法規下限，不是騎士達到的值。"
  },
  {
    id: "nhtsa-fr-2001-07-17-ncap-brake-notice",
    kind: "report",
    title: "Federal Register Vol. 66 No. 137 (2001-07-17): NCAP brake performance test proposal and workshop notice",
    publisher: "NHTSA via govinfo.gov",
    year: 2001,
    url: "https://www.govinfo.gov/content/pkg/FR-2001-07-17/pdf/01-17801.pdf",
    retrieved: "2026-11-26",
    applies: "Aberdeen 1998 至 1999：十輛 ABS 車（5 轎車、2 minivan、1 van、1 SUV、1 後輪 ABS 皮卡），100 km/h 乾濕瀝青各十次；平均停車距離、SD、PFC（乾 0.89 到 0.95、濕 0.85 到 0.88）",
    supports: ["max_decel_mps2", "surface friction"],
    note: "pdftotext 全文。只給組平均距離，換算減速度是本庫推導（v²/2s，含建立時間）。載重條件僅標準差標明輕載。"
  },
  {
    id: "sae-2009-01-2918-truck-brake-timing",
    kind: "paper",
    title: "Brake Timing Measurements for a Tractor-Semitrailer Under Emergency Braking (SAE 2009-01-2918)",
    authors: "Fawzi P. Bayan, Anthony D. Cornetto III, Ashley Dunn, Eric Sauer",
    publisher: "SAE International; SEA Limited",
    year: 2009,
    url: "https://redlightrobber.com/red/links_pdf/Truck-Brake-Lag-Times-2009.pdf",
    retrieved: "2026-11-26",
    applies: "2006 International 9400i 6x4 加 Trailmobile 48 ft 平板，TRC 混凝土 skid pad（ASTM peak 0.93、slide 0.82），空車與 GCW 80,000 lb，30 與 60 mph，ABS，穩態減速度 0.37 到 0.64 g；濕 Jennite 彎道半載 0.13 到 0.20 g",
    supports: ["max_decel_mps2", "surface friction"],
    note: "pdftotext 全文，Table A、C、E 逐次讀。網路轉載版，非 SAE 官方頁面。一輛車一個場地，SD 是重複量測。"
  },
  {
    id: "altoona-new-flyer-xd40-1211",
    kind: "report",
    title: "STURAA Test 12 Year 500,000 Mile Bus: New Flyer of America Model XD40 (Bus 1211)",
    publisher: "Penn State Altoona Bus Research and Testing Center; PennDOT",
    year: 2012,
    url: "https://www.pa.gov/content/dam/copapwp-pagov/en/penndot/documents/programs-and-doing-business/transit/procurement/documents/new-flyer-of-america-model-xd40.pdf",
    retrieved: "2026-11-26",
    applies: "40 ft 柴油市區公車，GVW 39,980 lb 滿載，乾（skid number 70 至 76）20、30、40、45 mph 與濕（30 至 36）20 mph 各四次停車距離；車身尺寸（軸距 283.25 in、前懸 86.0 in、後懸 120.75 in、全長 40 ft 10 in）",
    supports: ["max_decel_mps2", "wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "pdftotext 全文。距離平均（含建立時間）換算減速度；乾 20 mph 比濕 20 mph 長，報告沒有解釋。"
  },
  {
    id: "rose-motorcyclist-braking-review",
    kind: "report",
    title: "Braking Capabilities of Motorcyclists: A Literature Review Update",
    authors: "Nathan A. Rose",
    publisher: "nathanarose.com",
    url: "https://www.nathanarose.com/blog/braking-capabilities-of-motorcyclists-a-literature-review-update",
    retrieved: "2026-11-26",
    applies: "15 項機車煞車研究的整理：乾瀝青非 ABS 0.62 到 0.67 g（SD 0.12 到 0.15）、ABS 0.80 g（SD 0.11）、濕路單一值",
    supports: ["max_decel_mps2"],
    note: "第二手綜述；網頁文字經 WebFetch 摘要器讀，總表是圖片沒讀。原始論文（Vavryn 2004、Bartlett 2007 等）沒打開；0.67 ± 0.14 的歸屬有衝突。"
  },
  {
    id: "hart-bruza-brake-comparison",
    kind: "paper",
    title: "Brake System Comparison for European and North-American Heavy Vehicles",
    authors: "Peter Hart; Les Bruza",
    publisher: "HVTT Forum",
    url: "https://hvttforum.org/wp-content/uploads/2019/11/Hart-Brake-System-Comparison-for-European-and-North-American-Heavy-Vehicles.pdf",
    retrieved: "2026-11-26",
    applies: "連續灑水、估計 μ 0.45、半徑 152.4 m 彎道上的聯結車最大穩定平均減速度 0.156 到 0.273 g",
    supports: ["surface friction"],
    note: "pdftotext 全文。彎道限制，不是直線能力。出版年未知（只知道檔案路徑為 2019/11 上傳），入庫時查證。"
  },
  {
    id: "autodata-corolla-e210-hybrid",
    kind: "report",
    title: "Toyota Corolla XII (E210) 1.8i (122 Hp) Hybrid e-CVT — auto-data.net",
    publisher: "auto-data.net（第三方資料庫）",
    url: "https://www.auto-data.net/en/toyota-corolla-xii-e210-1.8i-122hp-hybrid-e-cvt-37775",
    retrieved: "2026-11-26",
    applies: "全球版 E210 轎車：長 4,630、軸距 2,700、前懸 935、後懸 995 mm、輪距 1,531／1,544 mm；最小迴轉直徑 10.4 到 10.8 m",
    supports: ["wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "WebFetch 讀單一頁面，經摘要器轉述。是全球版而非台灣 Altis 頁面，但長與軸距與台灣 Altis 相同。第三方資料庫，沒有原廠頁面佐證。"
  },
  {
    id: "autodata-corolla-cross-2024-hybrid",
    kind: "report",
    title: "Toyota Corolla Cross (facelift 2024) 1.8 (140 Hp) Hybrid e-CVT — auto-data.net",
    publisher: "auto-data.net（第三方資料庫）",
    url: "https://www.auto-data.net/en/toyota-corolla-cross-facelift-2024-1.8-140hp-hybrid-e-cvt-55141",
    retrieved: "2026-11-26",
    applies: "長 4,460、軸距 2,640、前懸 955、後懸 865 mm、輪距 1,560 mm；頁面沒有轉彎直徑",
    supports: ["wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "WebFetch 讀單一頁面，經摘要器轉述。是 2024 年式 hybrid，不是台灣汽油豪華版；長與軸距需和 `ucar-corolla-cross-spec` 對照。"
  }
];
```

**沿用既有出處、需要補 `supports` 或 `applies` 的**：

- `nlma-urban-road-design-code-115`：補第一章表 1.1 與圖 1.1 至 1.6（設計車種尺寸與轉向軌跡半徑），`supports` 補 `wheelbase_m`、`overhang_front_m`、`overhang_rear_m`、最小轉彎半徑（欄位待定）。
- `hino-tw-500-17t-chassis`（`car.aspx?27`）：補最小迴轉半徑列，六個型號 8,000 到 10,800 mm。
- `hino-tw-rm360p-bus-chassis`（`car.aspx?16`）：補最小迴轉半徑 9,500 mm。
- `hino-tw-700-tractor`（`car.aspx?28`）：補最小迴轉半徑 5,900 mm（牽引車）。
- `master-mb120nse-12m2d-dm`：補 Turning Radius 12 m、WABCO 4 輪碟煞與 ABS。
- `ucar-altis-spec`：補迴轉半徑 5.2 m（GR Sport 5.4 m）。
- `autodata-luxgen-s5-1.8i-170hp-at`、`autodata-vw-t6-1-kombi-150-dsg-l2h1`：補 turning circle 10.8 m 與 13.2 m。
- `tw-road-traffic-safety-rules`：補第 106 條「聯結車不得迴轉」。

**未打開、只有搜尋摘錄的，不進登錄**：TRID 1701901（自行車 0.40 到 0.71 g）、MDPI `2673-4591/70/1/26` 與 `1424-8220/22/24/9726`、MDPI Applied Sciences 2023（`10.3390/app13095336`）、ScienceDirect S2666691X25001034、Hugemann 與 Lange 1993、Vavryn 2004、Bartlett 2007、Fambro 等（TRR 1701，駕駛使用約 75% 路面摩擦，是行為量，屬 G27 D15）、Consumer Reports、NHTSA SAE 1999-01-1287 與 Woods 2001（nhtsa.gov 拒絕存取）、RACC FIA 輕型機車報告（拒絕存取）。

## 八、方法與限制

- 查詢不留個人資訊，同一網站請求相隔數秒，沒有爬站。被拒絕存取（HTTP 403）的網站沒有重試，也沒有改用偽裝瀏覽器的方式取得。
- 經 WebFetch 摘要器讀的數字（R13-H 的 6.43 與 5.76、auto-data 與 U-CAR 頁面、Rose 的表）：R13-H 的值由台灣附件原文交叉驗證；其餘頁面來自第三方，沒有第二來源。Hino 與 eCFR 頁面用 curl 取回 HTML 重新讀過原文。
- 換算減速度都用 `v²/2s`，單位換算與逐次計算用 Python 重算過一遍（g = 9.80665 m/s²）。
- 轉彎半徑的圖片讀數（NLMA 圖 1.1 到 1.6）：已用 R 與軸距的自行車幾何交叉驗證 P 與 BUS 兩張；SU、WB12、WB15、WB18 的 MIN 與 MAX 只讀了圖，沒有第二來源。
- 沒有取得的出處與嘗試過的失敗路徑，列在第六節與第七節末。

## 九、寫進參數集 library-v2（v0.9 T8，2026-12-09）

本筆記的有出處值與 T8 新讀的來源，寫成參數集 `library-v2`（`library/v2.js`、`library/data/v2/`）。**預設關**：`library/index.js` 與 `library/data/index.js` 都不匯入它，引擎讀的值一個都沒變；需要先驗的程式要自己匯入 `library/v2.js`。每一列記出處、頁或表（locator）、閱讀等級、讀取日期，以及量的定義（`basis`：`v2s` 是 v²/2s 含建立時間，`steady` 是穩態，`mfdd` 是法規 MFDD，`rider_achieved` 是騎士達到的值，另有加速度與間距的定義，彼此不換算、不混用）。只讀到搜尋摘錄的數字沒有進任何列。總覽與 N-001 十八格的結果見 `docs/superpowers/research/2026-12-09-v09-g7-sources.md`。

T8 重讀原文的來源（2026-12-09，curl 取原檔再讀）：NHTSA 2001 公告（六個組平均距離全部相符）、Altoona XD40（煞車四個平均距離與第 4.1 節加速時間）、SAE 2009-01-2918（Table C、E 的穩態逐次值與筆記相符）、auto-data 的 Corolla E210、Corolla Cross、VW T6.1 三頁。T8 新增來源：清奈 UAV 軌跡的停止最小間距（arXiv 預印本）、印度號誌進口道加速與減速（Periodica Polytechnica，CC BY）、Parkin 與 Rotheram 的自行車加速度（只有摘要）、Gogoro S1 廠商規格、一個無出處的重載卡車加速度教學頁（第二手）。

**新增的衝突與定義提醒**（不調和，只記錄）：

| 項目 | 一邊 | 另一邊 | 處理 |
| --- | --- | --- | --- |
| 小客車最大煞車 | N-001 現值 4.0 m/s² | NHTSA 十輛車乾路 v²/2s 平均 6.84 至 8.33（類別中心 7.79） | 現值低於任何一組乾路平均；引擎的 `braking` 是否就是 D12 的「物理能力」要由 T13 與 T15 前確認；v2 只給先驗，不改現值 |
| 小客車加速度 | 全油門 0 至 100 km/h 平均 2.31 至 2.78（auto-data 轉載廠商值） | 印度號誌進口道加速階段平均 0.485（24 個進口道平均 0.35 至 0.64） | 定義不同（全油門與一般駕駛），差 5 倍不是衝突；分列為兩個 basis |
| 自行車加速度 | 引擎現值 1.0 m/s² | Parkin 摘要：加速階段平均 0.231（平均 26 s） | 前者是峰值語意，後者是階段平均，不能直接比；v2 列為 reference_only |
| 二輪車加速度 | 引擎現值 3.0 | Gogoro S1 0 至 50 km/h 3.7 s（平均 3.75，Super Boost，廠商自測） | 高性能車的最佳模式，不是典型值；reference_only |
| 靜止間距 | 引擎現值 car 1.7、motorcycle 0.7、heavy 2.5 | 清奈：car 中位 1.32、mean 1.46；二輪 mean 0.73；HCV n = 11 mean 0.83 | car、二輪給先驗（印度單一地點，位置誤差 0.24 m 與值同量級）；HCV 只當參考 |
| 公車與聯結車的煞車基準 | 公車 v²/2s（含建立時間） | 聯結車穩態（不含建立時間） | basis 分開記；同一 N-001 的 b 欄內三種定義並存，擬合前要決定用哪一種，不能直接比較 |
| 輕商用與重商用車 | 清奈 LCV n = 19、HCV n = 11 | 作者自己說太少不估計分布 | 只當參考 |

0.92 不再當全車種共用值的做法：`library-v2` 把 0.92 記成「引擎現值、沒有出處」（`grip-engine-current-0.92`），並依類別給有出處的範圍：小客車級 0.73 至 0.96（推導，含 0.92，但不是它的出處）、機車下限約 0.70、聯結車實測只到 0.52 至 0.57（煞車力矩受限，不受摩擦限制）、公車與單體大貨車沒有可比的 PFC。

`unavailable` 的項目與搜尋過的路徑列在 `docs/superpowers/research/2026-12-09-v09-g7-sources.md`。
