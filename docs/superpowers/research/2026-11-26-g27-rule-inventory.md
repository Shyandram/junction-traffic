# G27 顯式規則清單：兩套引擎的現況（只記事實）

這份文件是 G27 的第一步，只記錄程式現在做什麼，不提設計、不做建議。依據是 `docs/realism-goals.md`〈2026-11-26 計畫修訂〉：每個行為參數和決策都要是分布，由駕駛個性 × 車種 × 狀況修正 × 動態狀態組成。本文逐條對照這個要求，記下每條規則現在的形式。

## 0. 範圍與讀法

**引擎**
- **沙盒**（Studio）：`studio/sandbox/engine.js`、`rules.js`、`profiles.js`、`directors.js`、`path.js`，加上 `physics/traffic.js` 的 `driverLimits`。步長 `DT = 0.05` s（`engine.js:22`）。
- **研究核心**（JS）：從 `research/corridor-cli.mjs` → `research/corridor-world.mjs` 起，以及它引用的 `research/corridor-*.mjs` 行為模組。步長由場景決定，G15 用 0.1 s。
- **C++ 原生核心**：`native/core/longitudinal.cpp`、`traffic_control.cpp`、`filtering.cpp`。它是研究核心部分函式的雙胞胎，由環境變數 `JUNCTION_NATIVE_CORE` 指定的 addon 載入（`research/corridor-longitudinal.mjs:1-8`、`:21`、`:33`）。C++ 沒有自己的車種表，參數全由 JS 傳入（`docs/superpowers/specs/2026-11-24-vehicle-catalog-design.md:33`）。

**不在範圍內**：中觀與巨觀模型、物理定律（接觸、輪胎、撞擊變形）、繪圖、工具程式。驅動行為決策的物理參數（例如煞車上限）列入。`studio/sandbox/rider.js` 的事故結果權重是啟發式、未校準（`studio/sandbox/rider.js:1-50`），屬事故結果，不列入規則。

**規則編號**：沙盒規則 `S-nn`，研究核心規則 `C-nn`。C++ 雙胞胎不另編號，寫在對應的 `C-nn` 列裡。

**「形式」欄的用詞**
- 常數：一個固定值。
- 門檻：一個比較式的界線。
- 公式：由狀態算出的值。
- 每車抽樣：每輛車抽一次，附分布和種子路徑。
- 每步隨機：每個步長重新抽一次。
- 依車種查表：每個車種一個值。
- 場景提供：由地圖或 manifest 給，程式沒有預設值。

**「標記」欄**：照抄程式註解裡的字樣：`[cited]`、`[假設]`、`[選擇]`、`[推導]`、`[derived]`、`[US]`。沙盒有些註解只寫「assumed, needs source」，照原文記為「assumed（註解原文）」，不改寫成 `[假設]`。沒有任何註解的記為「無」。

**「值來源」欄**
- 參數庫：從 `library/data/legacy.js` 讀入。
- 寫死：程式內的數字。
- 場景提供：由地圖或 manifest 給，程式不給預設值。

**SUMO 欄**只引用四份文件與程式註解裡已有的 SUMO 出處，沒有重新查證：`docs/engine-sumo-strategy.md`（下稱「策略」）、`docs/superpowers/research/2026-11-26-k4-simulator-rules.md`（下稱「K4」）、`docs/car-traffic-parity-results.md`（下稱「parity」）、`docs/engine-field-validation-results.md`（下稱「驗證」）。這些文件沒提到的寫「文件未涵蓋」。

**「預設」有三種意思**，本文分開寫：
- **程式預設**：manifest 沒寫這個鍵時的行為。G15 加入的選項在程式預設下全都關閉。
- **G15 實驗基準**：parity :164，即 `leader-braking-v1`、期望速度汽車 13 m/s、機車 14 m/s。
- **G15 選定**：E1 選 I2（parity :256），E2 選 S0（:476），E3 選 R0（:742）。

## 1. 車種參數表（兩套各一份）

兩套引擎的車種行為參數都來自 `library/data/legacy.js`。這是舊值的快照，沒有出處標記。研究核心的註解寫明「acceleration, braking, gap and longVehicle are calibrated model parameters and stay legacy」（`corridor-world.mjs:75-80`）；車身尺寸改由參數庫的 variant 提供。

| 引擎 | 車種 | 參數（`legacy.js`） |
| --- | --- | --- |
| 沙盒（`:16-21`） | car | v0 13.9、a 1.8、b 2.4、T 1.3、s0 2.2、clearance 0.5、maxLaneOffset 0.55 |
| 沙盒 | motorcycle | v0 13、a 2.6、b 3.2、T 0.9、s0 1.2、clearance 0.35 |
| 沙盒 | heavy_vehicle | v0 11、a 0.9、b 1.9、T 1.8、s0 3、clearance 0.6、maxLaneOffset 0.35 |
| 沙盒 | articulated | v0 10.5、a 0.7、b 1.7、T 2、s0 3.5、clearance 0.6、maxLaneOffset 0.3 |
| 研究核心（`:28-33`） | car／motorcycle／bicycle | acceleration 2.4／3／1、braking 4／3.5／3.1、gap 1.7／0.7／0.8 |
| 研究核心 | bus／heavy／articulated | acceleration 1.2／1.3／1、braking 3.5／4／4、gap 2.5／2.5／3；bus 標 longVehicle |

沙盒的 `bMax`（緊急煞車）不在參數庫，寫死在 `profiles.js:46`：機車 7、汽車 8、其他 6 m/s²。沙盒沒有 bicycle 和 bus；研究核心沒有 v0、T、s0 這類跟車參數，期望速度由每筆到達的 `desired_mps` 給（場景提供，`corridor-world.mjs:355`）。

## 2. 規則表

### 2.1 跟車與期望速度

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-01 | `engine.js:142-149`、`:1468-1486` | IDM 跟車（指數 4）。每個限制（前車、對向、號誌、停車、讓路、路口淨空、行人、會車、警察、單線管制）都轉成一個虛擬前車，取最小加速度 | 公式；`a`、`b`、`T`、`s0` 來自駕駛個性（S-40）；虛擬前車裡，queue 與 oncoming 用 `s0`，其他一律 `s0 = 0.5` | 無；車種值來自參數庫，0.5 寫死 | 車種、速度、間距、相對速度 | 策略列 IDM 為 SUMO 可選模型（策略 :129）；預設是 Krauss（策略 :128） |
| S-02 | `engine.js:1485` | 緊急煞車：非前車限制的間距在 (−3, 0) 且 v > 0.5 時，加速度取 `−bMax` | 門檻；−3 m、0.5 m/s | 無；寫死 | 間距、速度 | 文件未涵蓋 |
| S-03 | `engine.js:1519` | 加速度夾在 [−bMax, 1.3·a] | 常數 1.3 | 無；寫死 | — | 文件未涵蓋 |
| S-04 | `engine.js:1161`、`:1468-1472` | 期望速度 = min(v0, 車道速限（積極者 ×1.15）, 彎道速度, 天氣上限)；彎道速度 = sqrt(2.6／曲率) | 公式；1.15、側向加速度 2.6 | 無；寫死 | 積極旗標、曲率、天氣 | speedFactor 每車抽一次 normc(1, 0.1, 0.2, 2)（K4 :41、:49-50） |
| C-01 | `corridor-longitudinal.mjs:10-19`；C++ `longitudinal.cpp:81-91` | 安全速度求解：stationarySafe = sqrt((b_pref·dt)² + 2·b_pref·stoppingRoom) − b_pref·dt；next = min(free, max(0, v − braking·dt, safe), paced)。確定性，沒有每步雜訊 | 公式 | 無；braking 來自參數庫 | 速度、可用距離、抓地力 | Krauss 類；同參數下與 SUMO Krauss 的 RMSE 0.00024–0.00033 m/s（驗證 :1441，策略 :44） |
| C-02 | `corridor-world.mjs:1592` | 規劃用減速度 `preferredBraking`：沒有駕駛個性時等於 `braking`（最大煞車 × 抓地力）；有駕駛個性時取 min(braking, 舒適減速度 × 抓地力) | 公式 | 無；參數庫 | 抓地力 | 文件未涵蓋 |
| C-03 | `corridor-leader-braking.mjs:12-23`；`corridor-world.mjs:260-263`、`:1666`；C++ `longitudinal.cpp:60-79` | 選用 `following: "leader-braking-v1"`：依前車速度與煞車能力算可行速度，前車煞車取 max(自己舒適, 前車 braking)；時距 `leader_headway_s` 預設 max(1, dt)。時距的取用順序是：個人 `following_headway_s` → 速度相關時距 → 全域時距（`:1559`）。所以沒選 leader-braking、但 `driver_profiles` 替該車種設了 `following_headway_s` 時，也會走移動前車路徑。兩者都沒有時，前車當成停在車尾 − gap 的牆 | 公式；時距 1 s | 無；寫死（1 s）或場景提供 | 前車速度、前車煞車、間距 | 文件未涵蓋（Krauss 的對應在策略 :44） |
| C-04 | `corridor-world.mjs:582-605` | 可用距離扣掉自身 `gap`（靜止間距） | 依車種查表 | 無；參數庫 | 車種 | 除 speedFactor 外每 vType 一值（K4 :41） |
| C-05 | `corridor-world.mjs:1609-1612` | 自由速度 = min(cruise, v + a·開口係數·抓地力·dt, 鑽車縫、變換車道、閃黃、平交道、視距、停車接近、讓路接近、事故速限、行人預視、緊急車等上限) | 公式 | 無 | 抓地力、各上限 | 文件未涵蓋 |
| C-06 | `corridor-world.mjs:209`、`:2589`、`:1602` | 車道速限 `speed_limit_mps` 是硬上限，經 roadLimits 進入速度上限；沒有超速 | 門檻；場景提供 | 場景提供 | 車道 | speedFactor 可超過速限（K4 :41） |
| C-07 | `corridor-world.mjs:1408-1409`、`corridor-leader-braking.mjs:25`；說明見驗證 :1484、:1509 | 選用 `leader_opening_acceleration`（低速開口加速）與 `leader_low_speed_headway`（T(v) = T_low + (T_cruise − T_low)·(3x² − 2x³)，x = min(1, v/v_full)） | 公式；場景提供 | 場景提供 | 速度、間距 | 文件未涵蓋 |

**差異**：沙盒是 IDM 加速度模型，研究核心是 Krauss 類的安全速度模型。沙盒有每車抽樣和每步感知雜訊；研究核心沒有每步隨機，只能選用逐車特性（C-41）。沙盒的 `b` 是舒適減速度，研究核心的 `braking` 是最大煞車（見第 6 節）。

### 2.2 號誌反應：綠、黃、紅、全紅、箭頭、閃光

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-05 | `engine.js:1396-1397` | 綠、`unknown`、`off` 不加限制；紅燈且 `ignoresRed` 也不加限制 | 門檻 | 無 | 燈態、違規旗標 | — |
| S-06 | `engine.js:1399-1405` | 黃燈：每條停止線在第一次看到黃燈時決定一次。needed = v²/(2·max(0.5, d))；needed ≤ b·0.9（積極）或 b·1.3（一般）就停，否則通過 | 門檻；0.9、1.3、0.5 m | 無；寫死；`b` 是每車抽樣 | 速度、距離、b、積極旗標 | 確定：用 `tls.yellow.min-decel`（預設 3）判斷能否煞停，能停才停（K4 :31、:77-81） |
| S-07 | `engine.js:1406` | 紅燈或決定停的黃燈：在 d − 0.3 處放一個虛擬停止車 | 常數 0.3 m | 無；寫死 | — | — |
| S-50 | `engine.js:1366-1394`、`rules.js` | STOP 標誌與紅燈右轉：停在 d − 0.3，1.6 m 內 v < 0.15 持續 1.0 s 算完全停止；紅燈右轉（`turnOnRed`，選用）轉成 STOP，停完後對所有許可方向讓路（S-18）；讓路與停標誌只在沒有號誌時有效 | 門檻；0.3、1.6、0.15、1.0 | 無；寫死 | 速度、距離 | 文件未涵蓋 |
| S-08 | `engine.js:1394-1406` | 其他燈態字串（例如閃光）不在紅與黃之內，都不加限制。沒有全紅與箭頭的獨立處理；全紅就是各群組的紅，箭頭靠群組對應到 movement | 隱含規則 | — | — | — |
| S-09 | `rules.js:97-141` | 由時制產生燈態：黃燈 = clamp(round(0.6·平均淨空), 2, 4)，預設淨空 5；`programsFromTiming` 預設黃 3、全紅 2；行人 WALK_CLEARANCE 4，行人綠 max(4, 綠 − 6) | 公式與常數 | 無；寫死 | 路口幾何 | 文件未涵蓋 |
| C-08 | `corridor-world.mjs:840-864` | `closedGate`：green、permissive_green、flashing_yellow、flashing_red 開；red、yellow 關，除非選用 C-54（黃燈承諾）、C-34（紅燈進入）或 C-56（紅燈右轉）；off 依 `junctionActive` | 門檻 | 無 | 燈態 | — |
| C-09 | `corridor-world.mjs:952-1005`、`corridor-longitudinal.mjs:18`、`:28` | 程式預設的黃燈：黃燈等同紅燈，車在停止線前安全煞停。若 v·dt 大於剩餘距離，`safetyBrake` 把速度直接設成 room/dt，可超過 braking 上限 | 隱含規則；確定 | 無 | 距離 | parity :560（T13-h）：SUMO 不能停就通過（`MSVehicle.cpp`:2935） |
| C-10 | `corridor-world.mjs:1023-1034` | 閃黃：movement 有 `cautionSpeed` 時，接近時以 braking 減到警戒速度 | 公式；場景提供 | 場景提供 | 距離 | 文件未涵蓋 |
| C-11 | `signal-timeline.mjs:3-4` | 燈態集合：red、yellow、green、permissive_green、flashing_red、flashing_yellow、off、unknown。箭頭由地圖把群組對到 movement 表示；全紅就是各群組同時紅 | 場景提供 | 場景提供 | — | — |
| C-12 | `corridor-stop-controls.mjs` | flashing_red 轉成 STOP 控制（C-55） | 門檻 | 無 | 燈態 | 文件未涵蓋 |
| C-54 | `corridor-yellow-commitment.mjs:4-49` | 選用 `yellow_commitment {reaction_s, comfortable_deceleration_mps2, max_red_carry_s, evaluate_on_entry}`：只在黃燈開始那一步判斷。停車距離 = v·reaction + v²/(2·min(舒適, braking)·抓地力)；停不下、且以目前速度到線的時間 < 剩餘黃燈 + min(carry, 紅燈長) 時，允許通過；之後在窗內且有空間（距離 + 1 m）就維持 | 門檻；確定 | 無；場景提供 | 速度、距離、抓地力 | SUMO 能停才停（K4 :77-81） |
| C-55 | `corridor-stop-controls.mjs:16`、`:48` | STOP 控制：`min_stop_s`（預設 0）由地圖給，停住的每一步累計完全停止；多向停依 C-30 | 門檻；場景提供 | 場景提供 | 停止時間 | 文件未涵蓋 |
| C-56 | `corridor-right-turn-on-red.mjs:17-53` | 紅燈右轉：只依地圖列；要有明確的圓形或箭頭紅燈顯示、禁止時段、地區禁止旗標，可帶讓路規則 | 場景提供 | 場景提供 | 時段 | 文件未涵蓋 |

**差異**：黃燈是兩套差最多的一條。沙盒在黃燈開始時決定一次，門檻和每車的 `b` 及積極旗標有關。研究核心的程式預設是黃燈即停，來不及就用超過煞車上限的安全煞車停在線上；要選用 C-15 才有「來不及就通過」。SUMO 是確定的「能停才停」。沙盒把閃光燈態當成不受控，研究核心把 flashing_red 當 STOP、flashing_yellow 當警戒速度。

### 2.3 停止線停車位置與退縮

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-10 | `engine.js:1406`、`:1477` | 停車位置由「d − 0.3 的虛擬停止車」加 IDM 的 s0 = 0.5 決定，沒有退縮參數；車頭約停在線前 0.8 m，速度與 T 會再改變它 | 隱含規則；常數 0.3、0.5 | 無；寫死 | 速度 | `jmStoplineGap` 預設 1 m（K4 :32、:102-103） |
| C-13 | `corridor-stop-setback.mjs`；`corridor-world.mjs:482` | 退縮 `signal_stop_setback_m`：沒寫 = 0；數字 = 所有車同值（S1）；`empirical-quantile-v1` = 依車種的經驗分位數，u·(n−1) 插值，鹽值 `signal_stop_setback`（S2）；`signal_stop_offset_m` 依車種，結果 max(0, 偏移 + 殘差)（S3） | 程式預設常數 0；選用時為常數或每車抽樣 | 無；場景提供 | 車種 | 同上 |
| C-14 | `corridor-world.mjs:921-950` | `signalSetbackGate`：能以舒適減速度停下時，退縮取 min(抽到的值, seen − v²/(2·b_comfort))；不能時保留抽到的值 | 公式 | 註解引 SUMO `MSVehicle.cpp:2806`、`:2836-2837`（`corridor-world.mjs:921-925`） | 速度、距離 | 註解寫兩處差異：SUMO 用自己的停車減速度並以 POSITION_EPS 為下限 |

**差異**：沙盒的停車位置是 IDM 跟虛擬停止車的結果，不是參數。研究核心在程式預設與 G15 選定（S0）下退縮都是 0，車頭停在線上。

### 2.4 綠燈起動

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-11 | `engine.js:979-995` | 沒有獨立的起動延遲。燈態直接讀取，沒有延遲（`engine.js:1372`）；排隊第二輛以後的起動延遲，來自 S-45 的反應延遲（看到的是前車延遲後的速度）。最小擬真度下反應為 0，整條隊列同步起動 | 隱含規則 | — | 擬真度 | `startupDelay` 每 vType 一值，預設 0（K4 :33、:124） |
| C-15a | `corridor-queue-start.mjs:60-70` | 選用 `queue_start_response`（`signal_head`／`signal_queue`）：每車在 [min, max] 均勻抽延遲，SHA-256([seed, id]) → readUInt32LE，取 ceil 到步數 | 每車抽樣（均勻） | 無；場景提供 | 車種 | 同上 |
| C-15b | `corridor-queue-start.mjs:91`、`:280` | 選用 `lognormal-position-v1`：依車種 × 排隊位置 {1, 2–4, 5+} 的分位表，u = traitFraction(seed, id, "queue_start")；隊首從綠燈起算，後車從前車確認起動起算 | 每車抽樣（分位表） | 無；場景提供 | 車種、排隊位置 | parity :818：SUMO 的 startupDelay 不分位置 |
| C-16 | parity :708 | 程式預設：沒有起動反應，綠燈時整條隊列同時可以加速 | 隱含規則 | — | — | 同上 |

**差異**：沙盒沒有起動延遲參數，排隊車的延遲只來自對前車的反應延遲，而且只在細緻擬真度。研究核心的程式預設與 G15 選定（R0）都沒有起動延遲；選用時可依車種抽樣，`lognormal-position-v1` 還依排隊位置。兩套都看不到燈態本身的反應延遲。

### 2.5 插入與入場

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-12 | `engine.js:453-458` | 到達時距：位移指數分布，最小時距 `min_headway_s` 1.2，流率 `rate_vph` 預設 300 × demandScale | 每車抽樣（主 RNG） | 無；寫死預設 | — | 文件未涵蓋 |
| S-13 | `engine.js:838` | 入口空間：room ≥ 車種 s0 + 1.5 才放入 | 門檻 1.5 m | 無；寫死 | 車種 | 文件未涵蓋 |
| S-14 | `engine.js:840-841` | 入場速度 = min(0.8·v0, 最近車速 + sqrt(2·max(0, room − s0)))；sqrt 裡沒有減速度，等於隱含 1 m/s² | 隱含規則；公式 | 無；寫死 | 間距、前車速度 | 文件未涵蓋 |
| C-17 | `corridor-world.mjs:2184-2288`、`:2205`、`:2246-2251` | 程式預設（I0）：請求那一步以請求速度入場；間距小於煞停視界時降為 sqrt(2·b·spacing)；延到之後才入場的車以 0 入場（delayed_zero） | 公式 | 無 | 間距 | 驗證與 parity 的 E1 |
| C-18 | `corridor-world.mjs:2274-2275` | I1 `demand-speed-v1`：維持請求速度，做不到就等（`insertion_speed_limit`）；需要 leader-braking | 門檻 | 無 | — | 註解：SUMO 超過速限的 departSpeed 會移除車輛（`MSLane.cpp:1188-1206`） |
| C-19 | `corridor-world.mjs:2257`、`:1045-1066` | I2 `demand-speed-adaptive-v1`：請求那一步同 I1，之後用 `queuedEntrySpeed` = 2·room/(dt + sqrt(dt² + 2·room/b)) | 公式 | 無 | 可用距離 | parity :256 |
| C-20 | `corridor-world.mjs:66` | I4 `field-replay-oracle-v1`：只供診斷 | — | — | — | — |
| C-57 | `corridor-world.mjs:66`、`:479` | `adaptive-queued-v1`（G15 之前就有）：請求那一步同 I0，之後用 `queuedEntrySpeed`；不要求維持請求速度。其他研究腳本使用（例如 `research/amit-crosswalk-traffic.mjs:315`） | 公式 | 無 | 可用距離 | — |

**差異**：沙盒用隨機到達時距生成車，入口空間不足就留在入口佇列；入場速度和最近車速有關。研究核心的到達時間與期望速度由場景給，入場速度依准入模式（I0、I1、I2、`adaptive-queued-v1`）決定。

### 2.6 空隙接受：許可轉向、無號誌路口、匯流、拉鍊

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-15 | `engine.js:1861-1903` | 沙盒沒有時間空隙門檻；用「衝突點到達時間」判斷（見 S-18）。只考慮 60 m 內、且 otherTime ≤ myTime + 3 s 的車 | 門檻；60 m、3 s | 無；寫死 | 速度、距離 | `jmTimegapMinor` 預設 1 s（K4 :35、:105） |
| S-16 | `engine.js:1368` | 讓路標誌：30 m 內速度上限 max(4.5, 0.45·d) | 公式 | 無；寫死 | 距離 | 文件未涵蓋 |
| S-17 | `engine.js:1094-1107` | 匯流讓行（mergeStandoff），並以 probeClear（2.5 m、pad 0.4）檢查前方淨空 | 門檻 | 無；寫死 | 位置 | 文件未涵蓋 |
| C-21 | `corridor-yield.mjs` | 地圖 `yield_rules`：每條規則一個 `min_gap_s` 與 `priority_lookahead_m`。前視範圍內有優先車且其最早到達時間 < min_gap，就等。可選 clearance_margin_s、approach_speed_mps、許可綠燈、圓環模式。不看讓路車的車種或等待時間 | 門檻；場景提供 | 場景提供 | 優先車到達時間 | `jmTimegapMinor` 1 s，`impatience` 隨等候成長（K4 :35、:109-119） |
| C-22 | `corridor-yield.mjs`；C++ `traffic_control.cpp:310` | 到達時間 `earliestArrival`：以 acceleration 加速到 cruise 的最早到達時間。C++ `predict_priority_approaches` 與 `arrival_time`（`:250`）是雙胞胎 | 公式 | 無 | 速度、距離 | — |
| C-23 | `corridor-world.mjs:1012-1021` | 讓路接近上限：有 `approachSpeed` 時，以 min(2, braking) 減到該速度 | 公式；2 m/s² | 無；寫死 | 距離 | — |
| C-24 | `corridor-controls.mjs:209` | 閃黃讓路規則：距離 14 m、空隙 1.5 s 寫死 | 隱含規則；常數 | 無；寫死 | — | 文件未涵蓋 |
| C-25 | `corridor-merge-guard.mjs:186-310`；C++ `traffic_control.cpp:194`（`plan_zipper_merges`） | 匯流保護，模式 exclusive（預設，單車占用）、approach_following、predictive_zipper。提名順序：已承諾者優先 → 未讓過者優先 → 請求時間早者 → id。拉鍊：同時到達以 1e-6 s 為容差，優先換來向；`WAITING_RIVAL` 3 m／2 m/s；前視 4 s；出口淨空 4 m | 門檻與排序 | 無；寫死 | 承諾、請求時間、來向 | 預測式匯流的 SUMO 來源見 `docs/ankeng-predictive-zipper.md:3` |
| C-27 | `corridor-path-conflicts.mjs:205-246`；C++ `traffic_control.cpp:262-308` | 路徑衝突：雙方在前視 4 s 內到達時，到達時間早者（容差 dt）優先；`braking_approach_priority` 選項 | 門檻與排序 | 無；寫死 | 到達時間 | 文件未涵蓋 |

**差異**：沙盒沒有時間空隙門檻，以雙方到達衝突點的時間差（3 s 視窗）和優先順序決定，參數不分駕駛。研究核心的空隙門檻由地圖逐條給（`min_gap_s`），匯流有獨立的保護與拉鍊規則。兩套都不依讓路車的車種或等待時間調整空隙。

### 2.7 路權與衝突點優先

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-18 | `engine.js:1861-1903`、`:151-160`、`rules.js:28` | `mustYield` 依序：已承諾（有效距離 < 1.5，或 v > 2 且有效距離 < v²/(2·1.6b)）不讓 → 對方已在衝突區內就讓 → 紅燈右轉者一律讓 → 標誌等級（優先 2、無 1、讓路／停 0）→ 轉向優先（直行 2 > 右轉 1 > 左轉 0）→ 先到者，0.3 s 內同時以 id 決定。自己時間用 max(v, 2)，對方用 max(v, 1) | 門檻與排序；1.5 m、1.6、0.3 s | 無；寫死 | 距離、速度、轉向、標誌 | SUMO 逐連接線優先權與衝突時窗（策略 :137） |
| S-19 | `engine.js:1436` | 讓路限制放在 d − 對方寬/2 − 1.5 − |d| | 常數 1.5 m | 無；寫死 | 對方寬度 | — |
| S-20 | `engine.js:1853-1859`、`:1868-1889` | 紅燈下，車頭還沒越過停止線 − 0.5 m 時 movement 算不許可：這時闖紅燈者只讓已在衝突區內的車，別人也不讓它。車頭越過停止線 − 0.5 m 後，`movementPermitted` 回傳 true，闖紅燈者照一般 `mustYield` 規則讓路、也被讓 | 隱含規則 | — | 燈態 | `jmIgnoreFoeProb` 每步重抽（K4 :36） |
| C-28 | `corridor-world.mjs:952-1005` | 保留式互斥：`conflict_movement_ids` 上先保留者先走（first-come），以 movementClearances 的進度門檻釋放 | 門檻；場景提供 | 場景提供 | 保留順序 | 文件未涵蓋 |
| C-29 | `corridor-taiwan-junction.mjs:48-64`；C++ `traffic_control.cpp:75`（`select_unsignalized_releases`，循環以反向邊處理） | 無號誌路口 `unsignalized_junctions`：規則 tw_article_102、jp_article_36_equal、sg_rule_11。優先順序：主次幹道 → 車道數 → 直行先於轉彎（台灣）→ 偏好側來車 → 對向右轉先於左轉。預設前視 35 m、空隙 3 s；壅塞交替：排隊距離 min(18, 前視)、排隊速度 ≤ 1、至少 2 輛；靜止依賴循環時打斷，等待順序依 tick 再依 id | 排序與門檻 | 無；寫死預設 | 道路等級、方向 | 文件未涵蓋 |
| C-30 | `corridor-all-way-stop.mjs:29-39`；C++ `traffic_control.cpp:13-73` | 多向停：停妥者先於滾動者、緊急車先、完全停止 tick 早者、右側無車、id | 排序 | 無 | 停止時間 | 文件未涵蓋 |
| C-32 | `corridor-world.mjs:2709-2724`、`:2980` | 每步開始時，依 agent 陣列順序登記占用與保留（`:2709`）；推進迴圈也依陣列順序（`:2980`，只讀了開頭）。這個順序可能決定同一步的先後 | 隱含規則 | — | 陣列順序 | — |

**差異**：沙盒的衝突優先以到達時間和轉向等級決定，對每對車即時判斷。研究核心以保留式互斥（先到先得）加地圖提供的讓路規則、台灣路口規則和多向停順序決定。兩者都沒有「等待愈久，空隙要求愈低」。

### 2.8 讓行人與行人穿越道

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-21 | `engine.js:1442-1465` | 60 m 內，能停（d > v²/(2·1.5b) 或 v < 1）才讓。行人在道上且在前方 (−2.5, 7) m（被別車困住時 2.5）就讓；等候的行人在行人綠或 off 時、7 m 內就讓。停在 d − 1.0 | 門檻；1.5、7、2.5、1.0 | 無；寫死 | 速度、距離、行人燈態 | `jmCrossingGap` 預設 10 m（K4 :37、:96） |
| S-22 | `engine.js:1546-1604` | `keepCrosswalksClear`：不停在行人穿越道上。引《道路交通安全規則》§102-I-13、《設置規則》§170-I；其餘情形 assumed | 公式；1.6b 與 IDM 判斷 | 法規條號（註解）；其餘 assumed（註解原文，`:1542`） | 位置 | 文件未涵蓋 |
| S-23 | `engine.js:37-59` | 行人相關常數：CROSSWALK_CLEAR 0.5、HOLD 1.0、REACH 1.5、STAND_OFF 0.4／1.0、STEP_BACK 1.0、PASS 1.0 m/s、PASS_PAD 0.1 | 常數 | assumed（註解原文）；寫死 | — | — |
| S-24 | `engine.js:2315-2404`、`:924-937` | 行人：號誌路口綠燈走；無號誌時看 4v + 6 m 內沒有 v > 1 的車才走；路緣等 1 s 確定路口開著；生成為指數到達、率 200 × 比例 +1 s、方向各半、偏移 U·0.8·寬、速度 1.1 + 0.5U | 門檻；每人抽樣 | 無；寫死 | 車速、距離 | 文件未涵蓋 |
| C-33 | `corridor-crossings.mjs`；`corridor-world.mjs:842`、`:1296-1322` | 行人依腳本到達與速度；綠燈或無號誌時，安全島有空位且沒有車占衝突 movement 就走，沒有對來車的空隙判斷。車輛被 `blockedCrossings` 擋住；接近時以 min(pref, 1.6) 減速、蠕行 0.8 m/s 預視 | 門檻；1.6 m/s²、0.8 m/s | 無；寫死 | 占用 | `jmCrossingGap`（K4 :37） |

**差異**：沙盒的車會對路緣與道上的行人判斷能否停下；沙盒行人對來車有距離門檻（4v + 6 m）。研究核心的行人和車都只看占用，沒有空隙判斷。沙盒有不停在行人穿越道上的規則（S-22）；研究核心以接收空間（C-45）與行人預視（C-33）處理。

### 2.9 闖紅燈與違規

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-25 | `profiles.js:53`；`engine.js:1397` | `ignoresRed`：只在細緻擬真度，rng() < `redRunner`（預設 0.02）。抽到的車整趟無視所有紅燈 | 每車抽樣（Bernoulli） | 無；寫死預設 | 擬真度 | `jmDriveAfterRedTime` 每 vType 固定門檻（K4 :34、:87） |
| S-26 | `engine.js:2564` | 越過紅燈停止線時記 `red_light_violation` 事件 | — | — | — | — |
| C-34 | `corridor-red-behavior.mjs:39-47` | 選用 `red_entry_behavior`：seed、min_red_s、clear_s、approach_m；`willingness_by_type` 每車 Bernoulli（SHA-256([seed, id])），或 `attempt_rate_per_s_by_type` 每個紅燈窗以指數抽嘗試時間（SHA-256([seed, id, group, movement, ordinal])）。需要空間（距離 + 1 m）與淨空時間。到達列也可帶腳本 `red_entry` 窗 | 每車抽樣或每紅燈窗抽樣；依車種 | 無；場景提供 | 車種、紅燈經過時間 | 同上 |
| C-35 | `corridor-stop-controls.mjs:67-68` | 選用 `stop_compliance`：每車 Bernoulli（SHA-256(["corridor-stop-compliance-v1", seed, id])）決定是否滾動停車，最大滾動速度 `max_roll_speed_mps`，依車種的意願 | 每車抽樣；依車種 | 無；場景提供 | 車種 | 文件未涵蓋 |
| C-36 | `corridor-lane-change.mjs:422-425` | 禁止跨越的標線：每車在每個區域抽一次（SHA-256([seed, zoneId, agentId]) → readUIntBE(0, 6)/2⁴⁸）是否越線 | 每車每區抽樣 | 無；場景提供 | 區域 | 文件未涵蓋 |

**差異**：沙盒的闖紅燈是每車一個整趟有效的旗標，只在細緻擬真度，不分車種，也不看紅燈已經多久。研究核心的闖紅燈是選用的，可依車種給意願或嘗試率，並以紅燈經過時間（`min_red_s`、`clear_s`）限制；另有 STOP 滾動停車與越線兩種違規。

### 2.10 車道選擇與變換

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-27 | `path.js`；`engine.js:798`、`:887` | 沙盒沒有車道變換模型。路線在生成時從需求選項挑一條固定車道序列；同車道內的側向偏好 `lanePreference` = (lr + lr − 1)·maxLaneOffset（三角分布，lateralRng） | 每車抽樣 | 無；寫死 | 車種 | LC2013、SL2015（策略 :134-135） |
| C-37 | `corridor-lane-change.mjs:190-330` | 只在地圖 `lane_change_zones` 內，車種為 car（slower-leader 也可 motorcycle）。觸發：路線必要轉換、路邊停車、較慢前車、停止隊列。意圖 8 s、冷卻 3 s、`GAP_SECONDS` 1、隊列前車 ≤ 2 m/s；前車速度 ≤ cruise − 1 且目標車道空間 > 原車道 + 車長（投影 2 s）才算有利 | 門檻與公式 | 無；寫死 | 速度、空間 | 同上 |
| C-38 | `corridor-lane-change.mjs:449-450`；`corridor-mobil.mjs` | 空隙檢查：need = max(gap, v·1 s + v²/2b)，或 relative-braking-v1。選用 MOBIL（politeness、門檻、安全減速度），IDM 式加速度，舒適預設 min(2, braking) | 公式；場景提供 | 無 | 速度 | LC2013（策略 :134） |
| C-39 | `corridor-world.mjs:676-738` | 改道：封路時重新找路；選用壅塞改道，節省時間 ≥ `policy.saving` 且過冷卻期才改 | 門檻；場景提供 | 場景提供 | 車道延誤 | 文件未涵蓋 |

**差異**：沙盒沒有車道變換。研究核心只在地圖標示的區域內變換車道，參數不分駕駛。

### 2.11 機車鑽車縫與障礙旁通過

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-28 | `engine.js:1297-1309` | 繞行條件：前視 max(18, 4v)；前車是障礙物、或機車紅燈排隊（v ≤ 4、前面是在紅燈下停的機車、25 m 內有紅燈停止線、本身不闖紅燈）、或機車遇到較慢的非機車（vAlong < max(2.5, 0.6v)）。分心時不繞；路口內只繞真正的障礙；旗手可禁止 | 門檻 | 無；寫死 | 車種、速度、燈態 | SL2015 子車道，`minGapLat` 0.6 m、`lcSigma` 0（K4 :38、:133-134） |
| S-29 | `engine.js:1906-2084` | `passOption`：側向淨距 = clearance + 0.012v；機車分道 ±0.45；左右借道餘裕 0.3；群組距離 L + 4；距路口 45 m 內車身須留在車道；不從對向超移動中的車；通過速度 max(min(v0, 9 機車／8), v)，紅燈排隊時 4；掃掠帶餘裕 0.25 | 公式與常數 | 無；`clearance` 參數庫，其餘寫死 | 車種、速度 | 同上 |
| S-30 | `engine.js:2105-2164` | 進行中的繞行：回位帶被占就維持；繞行停滯 5 s 放棄、冷卻 2.5 s；鑽縫速度上限 max(3, 前車 + 6（積極）／4)；借道時對向 12 m 內、2.5 s 內會到就放棄；結束冷卻 1.5 s | 門檻 | 無；寫死 | 積極旗標 | 文件未涵蓋 |
| S-31 | `engine.js:66-67` | 側向運動 LATERAL：比例 機車 0.7／其他 0.47、上限 1.5／1.0、微移 0.8／0.3、minV 0.2、增益 1.1、ramp 1.6、crabV 1.5 | 依車種查表 | 無；寫死 | 車種 | — |
| S-32 | `engine.js:918-922` | 預設側向位置：車道寬 ≥ 3.0 m 時機車靠右（laneWidth/2 − w/2 − 0.45），否則取 lanePreference，夾在 (laneWidth − w)/2 − 0.25 | 公式 | 無；寫死 | 車種、車道寬 | — |
| C-40 | `corridor-filtering.mjs:6-15`；C++ `filtering.cpp:26` | 只在標了 `filtering` 的直線水平車道；只限機車，前車是速度 < min(4, cruise) − 0.5 的汽車。預設：側向速度 0.8、鑽縫速度 4、邊緣淨距 0.1、側向淨距 0.15、縱向淨距 0.45、前視 9 m、回位餘裕 4、最小速度優勢 0.5。C++ `choose_motorcycle_filtering` 同邏輯，id 平手以標籤比較 | 門檻；常數 | 無；寫死預設 | 車種、速度 | 同上 |
| C-41s | `corridor-seam-filtering.mjs` | 跨相鄰對齊車道接縫鑽縫；被夾時退回 | 門檻 | 無 | 位置 | — |

**差異**：沙盒任何道路都能鑽縫和繞行，有積極旗標與通過餘裕（acceptMargin）的差別。研究核心只在地圖標示的路段做，參數不分駕駛。

### 2.12 借對向車道、窄路會車與倒車

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-33 | `engine.js:2052` | 借對向：對向空隙須在 passTime + acceptMargin（積極 0.2、一般 1.5 s）後仍留 ≥ 12 m；側向爬行 1.0／0.6 m/s | 門檻；acceptMargin 每車（積極旗標） | 無；寫死 | 積極旗標 | 對向超車，前視 150 m（K4 :39；策略 :86-102） |
| S-34 | `engine.js:1241-1255` | 窄路會車：需寬 = w1 + w2 + 0.9；對峙 6 s 後處理；間距 < 60 靠右、< 30 會車點、< 15 微移；速度上限 clamp(1.4 + 4·(寬 − 需寬), 1.4, 4.5) | 門檻與公式 | 無；寫死 | 寬度、間距 | bidi 窄路（K4 :136；策略 :102、:115） |
| S-35 | `engine.js:2167-2297` | `resolveMeeting`：最窄處夠寬就擠過，否則在寬處讓。讓者依序：有無可到的寬處（tx < ty − 2）→ 坡度 > 0.04 時下坡者讓 → 車長差 > 2 m 時短者讓 → 較近的寬處。倒車到 80 m 內的寬處，否則以 1.3 爬行；通過者在 14 m 外等讓者停妥，上限 3／5 | 排序與門檻 | 無；寫死 | 坡度、車長 | 文件未涵蓋 |
| S-36 | `engine.js:1518`、`:2511` | 倒車：−1.0 m/s² 到 −1.2 m/s，下限 −1.5 | 常數 | 無；寫死 | — | 文件未涵蓋 |
| S-37 | `engine.js:1656-1828` | 窄路段占用（narrowClaims）依寬度級別；煞車距離 v²/(2·1.4b)；上坡者優先（坡度 0.015），除非對方已等 40 s；否則等最久者 12 s 後優先 | 門檻；依等待時間 | 無；寫死 | 坡度、等待時間 | `alternateOneWay`（K4 :137；策略 :111-112） |
| C-42 | `corridor-single-lane.mjs:97-120`、`:130-155`；C++ `traffic_control.cpp:148` | 單線路段：control_source 為 flagger、portable_signal、uncontrolled。批次 `max_convoy_vehicles` 預設 3、清空 `clearance_ticks` 0、前視 25 m、退縮 0（uncontrolled 必須 > 0）。放行：緊急車優先 → `priority_rule: "uphill"` 的上坡方向 → uncontrolled 依等待開始時間、需求時間、上次服務；受控則輪流 | 排序；場景提供 | 無；寫死預設 | 等待開始時間、坡度 | `alternateOneWay`（K4 :137） |

研究核心沒有借對向車道超車或倒車的規則。

### 2.13 旗手與警察指揮

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-38 | `directors.js:16-37` | 旗手：min_go 5、max_go 45、gap 4 s、clearance 0、max_platoon null、hold_setback 1.0、detect 150 m。警察：min_go 10、gap 4、max_go_factor 1.5、上限 120、滑桿 300、無號誌 max_go 40、黃 3、全紅 2 | 常數 | 依值逐一標記：`[假設]`、`[US]` Parr & Wolshon、`[選擇]`、`[derived]` §145 | — | 文件未涵蓋 |
| S-39 | `directors.js:69-101`、`:558-597`、`:1721-1735` | 能否停下 canStop(v, d, reaction, brake, accel)；停車減速度 min(1.3b, maxBrake 或 bMax)；指揮變化在駕駛反應時間後才被看見；已不能停、正在借道、或在出口段內的車承諾通過。警察的停：反應 0，每個序號決定一次；紅一定停，不論 `ignoresRed` | 公式 | 部分 `[假設]`（`CLEAR_MARGIN_M`、`STUCK_S`） | 反應時間、速度 | 文件未涵蓋 |
| S-40d | `directors.js:637-677` | 施工段內禁止超車（§101-I-1） | 門檻 | `[cited]` 法規 | 位置 | — |
| C-44 | `corridor-single-lane.mjs:7`、`:130-134` | 研究核心的旗手是 C-42 的 `flagger` 控制來源；遵從是確定的，沒有不遵從的機率。警察只出現在緊急車角色（`corridor-emergency-response.mjs:3`） | 確定 | — | — | — |

**差異**：沙盒有旗手與警察兩種指揮，判斷能否停下時用個人的反應時間與 `b`。研究核心只有單線路段的 flagger 控制來源，沒有警察指揮路口。兩套的遵從都是確定的。

沙盒的警察要 `allowPolice` 才啟用（`engine.js:258-263`）。

### 2.14 路口淨空與防堵死

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-41 | `engine.js:1425-1433` | 路口淨空（blockBox 預設開）：出口剩餘空間 < 距離 + 車長 + 2.5、有效距離 ≥ 1.5、還能停（v ≤ 2 或有效距離 ≥ v²/(2·1.6b)），就停在 距離 − 2.0 − |d| | 門檻 | 無；寫死 | 速度、出口空間 | `keepClear`（策略 :137）；`jmIgnoreKeepClearTime` −1（K4 :97） |
| S-42 | `engine.js:616-682` | 死結處理（每 20 tick）：v < 0.3、有 waitFor、停 > 5 s 的車形成循環時：依等待原因排序（yield 0、box 1、meeting 1、crosswalk 3）放行 4 s；循環經過行人時，車可緩行 6 s，行人可回頭一次；純實體互卡時讓能動的一輛忽略前車 6 s；互卡超過 10 s 時，路口內進度最多的那輛「穿過」前車 8 s（ghost，不算碰撞），註解比作 SUMO teleport | 隱含規則；門檻 | 無；寫死 | 停止時間、等待原因 | teleport 預設 300 s（K4 :40、:128-129） |
| C-45 | `corridor-world.mjs:764-797` | `canReceive`：下游接收空間要能容下車長（加 single-lane 出口淨空或平交道緩衝），否則不進入（`downstream_queue`） | 門檻 | 無 | 下游空間 | `keepClear`（策略 :137） |

研究核心沒有 teleport 或穿過；靜止依賴循環由 C-29 的打斷規則處理，C-45 的接收空間用來預防堵死。

### 2.15 駕駛個性：分心、積極與其他特性

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-40 | `profiles.js:33-57` | `driverProfile`，見第 5 節 | 每車抽樣 | 無；寫死 | 車種（只有基準值）、擬真度 | speedFactor（K4 :41） |
| S-43 | `engine.js:901`、`:1512-1517` | 分心：細緻擬真度下，指數間隔，率 `distractionRate`/60（預設 0.3/min）；每次 1.2 + 1.8U s，期間加速度凍結；分心時不做繞行 | 每車指數過程（主 RNG） | 無；寫死 | 擬真度 | sigma 每步打瞌睡，預設 0.5（K4 :56-59） |
| S-44 | `engine.js:1067` | 感知雜訊：細緻擬真度下，距離乘 1 ± 0.05U，每步每對重抽（第 1b 期 "off" 的抽法改了，見下方「既有列的補充」S-44 的第 1b 期 Task 3 註記） | 每步隨機 | 無；寫死 | 擬真度 | 同上 |
| S-46 | `engine.js:731-783` | 腳本 `sudden_brake`：減速 7，跟隨者設 T 0.5、s0 1.2、v0 ×1.25、a ×1.3 | 場景腳本 | 無；寫死 | — | — |
| C-41 | `corridor-driver-profiles.mjs` | 選用 `driver_profiles`：見第 5 節 | 每車抽樣（均勻） | 無；場景提供 | 車種 | — |
| C-47 | `corridor-driver-response.mjs` | 每車腳本：reaction_ticks、hold、max_speed 上限、attention_gaps，可接視線觀察器；不是抽樣 | 場景提供 | 場景提供 | 視線 | — |

**差異**：沙盒的駕駛個性是內建的（`driverProfile`），有積極旗標、分心和感知雜訊，但只在細緻擬真度。研究核心沒有內建個性，只有選用的 `driver_profiles`（三個獨立均勻特性）與腳本反應。

### 2.16 天氣與視距

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-47 | `physics/traffic.js:50-68` | `driverLimits`：gripFactor = min(1, 0.4 + 0.6·sqrt(μ))；速度上限 min(v0·gripFactor, 視距速度)；側向加速度 min(2.6, 0.45μg)；maxBrake 0.92μg；maxAccel min(3.5, 0.6μg)；headwayScale 1 + 1.2·(1 − μ) + 0.4（能見度 < 200 m） | 公式 | 註解寫「observed ≈ 5–10 % in rain」，沒有出處標記；寫死 | μ、能見度 | 文件未涵蓋 |
| S-48 | `physics/weather.js:222-227` | 視距速度：反應 1.2 s、餘裕 0.85、a = 0.8μg 下 v·t + v²/2a = 0.85·能見度，下限 2 m/s | 公式 | 無；寫死 | 能見度、μ | 文件未涵蓋 |
| S-49 | `engine.js:1468-1472`、`:1134-1139` | 天氣上限每 0.5 s 更新；舒適減速 min(b, 0.55·maxBrake)；時距 T·headwayScale；bMax min(bMax, maxBrake) | 公式 | 無；寫死 | μ | — |
| C-48 | `corridor-weather.mjs`；`corridor-world.mjs:1264-1280`、`:1084-1089`、`:73` | `driverConditionsAt`：grip_scale 乘到 braking 與 acceleration；sight_distance = ln(20)/消光係數，視距速度用反應 `WEATHER_REACTION_S` 1.2 s。天氣不改跟車時距 | 公式 | 無；寫死 | 抓地力、視距 | 文件未涵蓋 |

**差異**：沙盒在濕路與低能見度時拉長時距，研究核心不拉長。兩套的視距反應時間都是 1.2 s。

### 2.17 反應延遲

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-45 | `engine.js:979-995`；`profiles.js:50` | 細緻擬真度：reaction = settings.reaction（預設 0.9 s）·(0.75 + 0.5U)，每車抽樣。只用在看其他車（延遲後的狀態以延遲時的速度外推，歷史 2.5 s）與指揮變化（`directors.js:97-101`），不用在燈態 | 每車抽樣（均勻） | 無；寫死 | 擬真度 | actionStepLength 等沒有在 K4 表中；SUMO 除 speedFactor 外每 vType 一值（K4 :41） |
| C-49 | `corridor-yellow-commitment.mjs`、`corridor-queue-start.mjs`、`corridor-driver-response.mjs` | 研究核心的程式預設沒有反應延遲。只有選用的黃燈承諾 `reaction_s`、起動延遲（C-15a/b）與腳本反應 | 選用 | 場景提供 | — | — |

**差異**：沙盒在細緻擬真度下每車有反應延遲，用在看其他車與指揮變化。研究核心的程式預設沒有反應延遲，只有選用的黃燈承諾 `reaction_s`、起動延遲與腳本。

### 2.18 其他：緊急車、平交道、路邊停車

| ID | 位置 | 情境 | 形式 |
| --- | --- | --- | --- |
| C-50 | `corridor-emergency-response.mjs`、`-passage.mjs`、`-junction.mjs`、`-pullovers.mjs` | 緊急車警笛與燈號可讓其他車讓道、讓緊急車闖紅燈；聽覺與視覺範圍、靠邊等 5 s（`REFUGE_WAIT_SECONDS`） | 確定；細節見 C-63～C-67（§2.19） |
| C-51 | `corridor-rail-crossing.mjs` | 平交道 phase 不為 open 時關閉 | 確定；細節見 C-59、C-68 |
| C-52 | `corridor-roadside-stops.mjs`、`corridor-parking.mjs`、`corridor-transit.mjs` | 路邊停車、違停、障礙物、公車站：作為障礙或停靠點 | 場景提供；路邊停車與障礙只是占用，沒有駕駛規則；公車與停車場見 C-69、C-70 |
| C-53 | `corridor-waiting-areas.mjs`、`-waiting-queue-choice.mjs`、`-waiting-transfer.mjs` | 待轉區與排隊選擇（`chooseWaitingAreaQueues`） | 細節見 C-73～C-75 |

### 2.19 補充盤點（G27 設計審查後新增）

這一節是 G27 設計審查要求的補充逐行盤點。讀的範圍見第 8 節。本節的規則編號接在 C-57 之後。「略讀」或「掃描」過的部分不產生規則列；只有逐行讀過的段落才列。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| C-58 | `corridor-world.mjs:2995-3002`（`step()`） | 車身與有效的道路事故（封閉）重疊時，該步速度直接設為 0，回報的加速度是 −v/dt，不受煞車能力限制（`road_failure_hold`）。和隱含規則第 1 條同類 | 確定；瞬停 | 無 | 事故範圍 | 文件未涵蓋 |
| C-59 | `corridor-road-incidents.mjs:79-94`；`corridor-world.mjs:1448`、`:1611`；`corridor-rail-crossing.mjs:233-245` | 路段速限（事故的 `restricted` 速限、movement 的 `speed_limits`）與平交道 `approach_speed_mps`：在視界 cruise·dt + cruise²/(2b) 內，以 v = sqrt((b·dt)² + cap² + 2·b·d) − b·dt 接近，到段時不超過上限。b 是最大煞車 × 抓地力，不是舒適減速度。上限是硬性，沒有超速 | 公式；確定 | 場景提供 | 距離、抓地力 | 文件未涵蓋 |
| C-60 | `corridor-world.mjs:1462`、`:1613`；C++ `longitudinal.cpp:235-236` | 前車搜尋視界：只在 v_free·dt + v_free²/(2·b_pref) 之內找前車；有時距 T 時再加 v_free·(T − dt)。視界外視為無前車。視界依舒適減速度（b_pref）而定 | 公式；確定 | 無 | 速度、b_pref、T | 文件未涵蓋 |
| C-61 | C++ `longitudinal.cpp:280-327`（`can_receive` 與衝突閘門）；JS 對應 C-45 | 出口儲存的計算：所需空間 = 本車長加間距，再加上同一 movement 其他擁有者保留的長度；選用 `credit_occupancy` 時，剛過出口但還在儲存段的移動車仍計入儲存（`released_rear` < 所需 + gap）。衝突 movement 的擁有者進度 ≤ 衝突淨空點時，本車不進入（`ConflictHold`） | 門檻；確定 | 場景提供（淨空點、出口長度） | 擁有者進度、出口長度 | `keepClear`（策略 :137） |
| C-62 | `corridor-world.mjs:661-674`、`:2628-2634` | 壅塞改道的延誤估計：每 `intervalTicks` 取樣一次，每條車道的延誤 = Σ 時距 · max(0, 1 − v/cruise)。`scheduled-clearance` 模式另用號誌預報的隊列清空時間（`forecastQueueClearances`），等於駕駛知道未來的號誌 | 公式；確定 | 場景提供（時距、取樣間隔） | 車道上的車速 | 文件未涵蓋 |
| C-63 | `corridor-emergency-pullovers.mjs:15-31`、`:49-104`；`corridor-world.mjs:2648-2666` | 故障車找避車處：在最大煞車 × 抓地力的煞停距離之外，選最近的可用避車處；找不到時，只有 car 可以用換車道去較遠的避車處；都沒有就在車道內煞停。受阻時每 ceil(1/dt) 步（1 s）重找；停住 5 s（`REFUGE_WAIT_SECONDS`）後可以放棄避車處 | 確定；1 s、5 s | 無；寫死 | 車種、煞停距離 | 文件未涵蓋 |
| C-64 | `corridor-emergency-response.mjs:15-30`、`:49-60`、`:94-110`；`corridor-world.mjs:2686-2699`；`driver-visibility.mjs:4`、`:8-9`、`:48-51` | 緊急車警示的察覺：聽覺範圍預設 100 m，且高差 ≤ 2 m；視覺範圍預設 65 m，只看前方半平面；有視線觀察器時看它的結果（目標高度 0.2、0.55、0.85 三條射線，透射率門檻預設 0.05，水平視角 ±90°），沒有時以透射率 ≥ 0.05 判定。預設反應 0 步、`complies` 為 true、聽覺與視覺都有。只有警笛會讓駕駛進入「準備讓道」，只有燈光只會被察覺 | 確定；逐車腳本可覆寫 | 預設寫死；場景可給 | 距離、高差、視線、天氣 | 文件未涵蓋 |
| C-65 | `corridor-emergency-passage.mjs:13-19`、`:276-331`；`corridor-world.mjs:2949-2958` | 緊急車讓道：準備好的駕駛側移讓出通道，側向速度 0.8 m/s、側向淨距 0.2 m、邊緣淨距 0.1 m，讓道時車速上限 2.5 m/s；緊急車通過時上限 7 m/s。一車被多輛緊急車要求時，讓最近的一輛。同車道而相鄰車道可用時，先試地圖的換車道區 | 確定；常數 | 預設寫死；場景可覆寫 | 位置、車道寬 | 文件未涵蓋 |
| C-66 | `corridor-emergency-junction.mjs:2-50`；`corridor-world.mjs:2774-2805` | 緊急車路口請求：鳴警笛的緊急車在 max(聽覺, 視覺範圍) 內，對號誌路口提出請求，近者先；開燈且號誌沒有故障保護時可以闖紅燈；衝突方向在 `signal_preemption` 開啟、或被擋的駕駛已準備讓道時停住 | 確定；排序 | 場景提供 | 距離、燈態 | 文件未涵蓋 |
| C-67 | `corridor-emergency-signal-plan.mjs:95-127` | 緊急車號誌優先：黃 → 全紅 → 給緊急車綠 → 放行黃 → 恢復全紅；衝突 movement 或行人穿越道有人時延後給綠。這是號誌控制器，不是駕駛行為 | 控制器；場景提供 | 場景提供 | 占用 | 文件未涵蓋 |
| C-68 | `corridor-rail-crossing.mjs:11-37`、`:162-245` | 平交道：列車時刻產生 warning → occupied → recovery → open 四相，非 open 時關閉（C-51）。駕駛完全遵從，沒有搶越警示的情形，也沒有「停、看、聽」的完全停車；接近速度見 C-59。偵測器取樣與號誌優先是控制器 | 確定 | 場景提供 | 相位 | 文件未涵蓋 |
| C-69 | `corridor-transit.mjs:46-67` | 公車停站：停在站位中心（速度 0 且位置誤差 ≤ 1e-8 m），停留固定 `dwell_ticks`，時間到才離站。停留時間沒有分布，也沒有上下車模型 | 確定 | 場景提供 | — | 文件未涵蓋 |
| C-70 | `corridor-parking.mjs:60-92` | 停車場：容量、入口閘數、出入口服務時間都是固定的 tick 數；滿了或閘口忙就在路上等（`parking_full`、`parking_gate`）；出場依準備時間排序 | 確定 | 場景提供 | 容量 | 文件未涵蓋 |
| C-71 | `corridor-lane-change-restrictions.mjs:3-49` | 依時段啟用的禁止變換車道：時段內完全遵守，沒有違規機率 | 確定 | 場景提供 | 時段 | 文件未涵蓋 |
| C-72 | `corridor-movement-clearance.mjs:3-4`、`:38-91` | 幾何轉向淨空點：衝突 movement 在擁有者越過淨空點後才可以進入。淨空點用該 movement 允許車種中最大的半對角線（加 1e-5 m）計算，解析度 0.05 m；只用在單純的號誌 movement。不依實際車輛的尺寸 | 確定；幾何 | 地圖選用 `geometric_movement_clearance` | 車種上限 | 文件未涵蓋 |
| C-73 | `corridor-waiting-areas.mjs:330-336`、`:361-411`、`:349-358` | 待轉區格位：取最後一個占用格之後的格位（不跳格），開到格位中心停住，等出口號誌。選用 `require_new_exit_green` 時，若進入時出口已是綠燈，要等它變成非綠後的下一個綠燈。格位側移用五次平滑曲線 | 確定 | 地圖提供（格位） | 格位占用、出口燈態 | 文件未涵蓋 |
| C-74 | `corridor-waiting-queue-choice.mjs:3`、`:27-84` | 待轉區通道選擇：距離分岔 12 m 內（或一步可達）才決定；依序比較：封閉、受阻、負載（排隊數／格數）、維持原通道。較近的車先選。駕駛知道每個通道的確實排隊數 | 確定；12 m | 無；寫死 | 排隊數 | 文件未涵蓋 |
| C-75 | `corridor-waiting-transfer.mjs:8`、`:76`、`:153-230` | 待轉區內換通道：只有排頭車、原通道出口受阻而目標通道可用時才換；最高 1.2 m/s，以五次平滑曲線移動；同一個待轉區一次只換一輛，請求早者先 | 確定；1.2 m/s | 無；寫死 | 出口受阻 | 文件未涵蓋 |
| C-76 | `corridor-driver-response.mjs:40-80` | 腳本反應（C-47）的細節：看到目標後經過 `reaction_ticks` 才反應；注意力空檔內清掉「已看到」，空檔結束後重新計時；看不到目標時重置；反應期間速度上限 `max_speed_mps`，持續 `hold_ticks`；同一目標只反應一次，直到看不到為止 | 腳本；逐車給定 | 場景提供 | 視線、注意力空檔 | 文件未涵蓋 |
| C-77 | `corridor-world.mjs:1296-1322`（`crossingPreviewLimit`） | 車輛的行人到達預視：行人到達預報與本車的到達、清空時間（以 max(v, 0.8) 與 cruise 取小者的步調估算）重疊時，接近速度上限為 0（預報要停）或 0.8 m/s，減速度取 min(b_pref, 1.6) | 公式；0.8 m/s、1.6 m/s² | 無；寫死 | 行人預報、距離 | 文件未涵蓋 |
| C-78 | `corridor-weather.mjs:6-7`、`:15`、`:236-243`；`corridor-world.mjs:1269`、`:1292-1294` | 視距（`driverConditionsAt`）只在場景的環境（ambient）給了 `visibility_m` 時啟用（消光係數 ln(20)/visibility_m > 0）；沒給時 sight_distance 一律 Infinity，車在有消光係數的體積內也一樣。啟用後，在車的位置上方 1.2 m（`driverEyeHeightM`）取該點所有有效體積與環境的消光係數相加（被 `shelter_from_ambient` 體積罩住的點不加環境值）；sight = ln(20)/消光，消光為 0 時 Infinity。只取眼高那一個點的消光，不沿視線積分、不前看（前方有霧帶時，進入之前視距不變）。`visibilityDepth = Math.log(20)`（程式沒有註解；ln(20) 對應透射率 5% 是 [推導]，不是程式寫的） | 公式 | 無；寫死（ln 20、1.2 m）；`visibility_m` 場景提供，須 > 0 | 位置、tick、能見度 | 文件未涵蓋 |
| C-79 | `corridor-weather.mjs:3`、`:5`、`:151-159`、`:212-234` | 抓地力係數 grip_scale ∈ (0, 1]（`isGripScale`）。某點的值 = min(該點所有有效體積的 grip_scale（預設 1）、環境 grip_scale（預設 1）、乾燥模型的 grip_scale（C-80）)。重疊取最小，不相乘。被 `shelter_from_ambient` 體積罩住的點略過環境與乾燥模型，只用體積自己的值。grip_scale 由場景直接給，不由 `rain_mm_h` 或水膜推導（C-80 的乾燥模型除外） | 公式；min | 場景提供，無預設分布 | 位置、tick | 文件未涵蓋 |
| C-80 | `corridor-weather.mjs:126-148` | 濕路乾燥（`surface_drying`）：視窗 [tick, until_tick) 內，t = now − tick（單位 tick）；水膜 = max(0, W0·e^(−t/τ) − E·τ·(1 − e^(−t/τ)))，W0 = `initial_water_film_mm`，τ = `drainage_time_ticks`（> 0），E = `evaporation_mm_per_tick`（預設 0）。濕比例 = 水膜/W0（W0 = 0 時為 0）；grip_scale = `wet_grip_scale`·濕比例 + (1 − 濕比例)，在 `wet_grip_scale` 與 1 之間線性。視窗外沒有值。編譯時檢查不得與有降水（rain 或 snow > 0）的環境期間重疊 | 公式；確定 | 場景提供全部參數（`wet_grip_scale` ∈ (0, 1]）；無預設 | tick | 文件未涵蓋 |
| C-81 | `corridor-weather.mjs:245-268`；`corridor-world.mjs:2696`；`driver-visibility.mjs:48` | 光線透射率 `opticalTransmission` = exp(−光學深度)。深度 = 各有效體積內的線段長 × 該體積消光係數，加上環境消光 × 光線未被 `shelter_from_ambient` 體積罩住的長度（罩住的區間先取聯集，不重複扣）。罩住的扣除只在環境消光 > 0 時才做。研究核心在緊急車視覺察覺且沒有逐車視線結果時用它：透射率 ≥ 0.05（C-64） | 公式；Beer–Lambert | 無；0.05 見 C-64 | 光線端點、tick | 文件未涵蓋 |
| C-82 | `corridor-world.mjs:1040-1043`（`motionGripAt`）、`:1262-1279`（`drivingEnvironment`）及其呼叫者 `:881`、`:1286`、`:1444`、`:1574`、`:1590`、`:2875`、`:936`、`:1049`、`:2210`、`:2267`、`:2271`、`:2622`、`:2894`、`:2907`、`:2925`；`corridor-surface-patches.mjs:31-39` | 抓地力在哪裡取樣。主速度更新（`drivingEnvironment`）：天氣抓地力取當下 tick 的一個點，沒有沿路線前看：車身中心（採待轉區與換車道姿態）；側偏 `offset_m` 只在緊急讓道彎道 `bend` 時加入（只有 `:1590` 傳 `bend`，`:1269`），其他情形取車道中心，不含 `offset_m`。路面補丁（surface patch）取這一步預估的行進線段（travel = max(v, min(cruise, v + a·dt))·dt）上與補丁相交者的最小 grip_scale，起點與終點一律加呼叫者傳入的側偏（`:1276`）；兩者取最小。所以濾車道的機車（`offset_m` ≠ 0），天氣抓地力與視距來自車道中心，補丁抓地力來自側偏後的路徑。`drivingEnvironment` 的呼叫者與傳入的（舊側偏, 新側偏）：`:881` 讓路淨空（0, 0）、`:1286` 濾車道停車淨空（offset, nextOffset ?? offset）、`:1444` C++ 批次打包（`agent.offset_m ?? 0`, 0）、`:1574` 鑽車縫（oldOffset, oldOffset）、`:1590` 主更新（oldOffset, nextOffset, bend）、`:2875` 入場煞車（`agent.offset_m ?? 0`, 0）。其他呼叫者（`motionGripAt`）都只取一個點、不取線段：車頭（`:936` 號誌退縮）、車身中心（`:1049`、`:2210` 加 `request.offset_m`；`:2267`、`:2271`、`:2894`、`:2907` 不加）、車輛位置快照（`:2622` 避車處）、傳給換車道檢查的函式（`:2925`）。每次決策一個 grip 值，不分輪 | 公式；min | 無；寫死 | 位置、tick | 文件未涵蓋 |
| C-83 | `corridor-world.mjs:1293-1301`（`filteringStoppingClearance`）；呼叫處 `:1584`（接縫鑽縫）、`:1592-1593`（`chooseFiltering` 的 `rearClearance`、`frontClearance`） | 鑽車縫的停車淨距（第 1b 期盤點閘門）。車速 0 時等於靜止間距 `gap`；否則等於 gap + v·max(dt, T) + v²/(2·b)。b = min(braking, 個人舒適減速度)·抓地力，沒有個人舒適減速度時用 braking。T 依序取個人 `following_headway_s`、速度相關時距（C-07）、全域 `leader_headway_s`，都沒有時用 dt。抓地力取 `drivingEnvironment`（C-82）在舊側偏與新側偏之間的值。機車用它判斷後車與自己需要的縱向淨距；算自己時新側偏是 0 | 公式 | 無；寫死；待簽核（第 1b 期盤點閘門） | 速度、時距、抓地力 | 文件未涵蓋 |
| C-84 | `corridor-waiting-transfer.mjs:215-231`（`advanceWaitingTransfer`）；`corridor-world.mjs:3048-3052`（`transferCap`） | 待轉區內換通道（C-75）的速度。進度的時鐘速率 = min(1, cap/1.2)。cap = min(外部速限（`speedCaps`）, 駕駛反應速限（`driverResponse`）, 故障速限, cruise)，車有事故或故障時 cap = 0。換道經過的車道被封，或掃過的範圍碰到障礙時，這一步時鐘速率為 0，速度直接變成 0，不受煞車能力限制。速度是五次平滑曲線的位置對時間的導數，沒有加速度上限。換完的那一步速度設為 0，停在新格位中心 | 公式；1.2 m/s（C-75） | 無；寫死；待簽核（第 1b 期盤點閘門） | 封路、障礙、速限 | 文件未涵蓋 |
| C-85 | `corridor-world.mjs:963-1016`（`gateAhead`）；批次版 `:1335-1369`（`centeredGates`） | 閘門的檢查順序與範圍。沿路線依序看車頭前方的每個轉換（transition），傳回第一個成立的閘門。每個轉換先看單線管制退縮與號誌退縮（C-14）。這兩個閘門自己檢查目標點是否在視界內，所以入口在視界外的轉換也可能被退縮閘門擋下。接著，入口超過「車頭 + 視界」就停止往下看。其餘依序是：關閉（`closedGate`，C-08、C-104）→ 待轉區已滿 → 退縮 0 的單線管制 → 必要停車（STOP、多向停）→ 入場檢查（`entering`）時，轉換只要屬於無號誌路口，或有讓路規則、衝突 movement、行人穿越 movement，就回傳 `conflict` → 無號誌路口 → 讓路 → 無號誌路口的其他成員被保留 → 衝突 movement 還沒清空（C-28、C-72）→ 接收空間（C-45）。沒有 permit、也不是行人穿越 movement 的轉換，做完關閉檢查就跳過，不檢查接收空間。有待轉區格位（`slot`）時，接收空間改為檢查前方空間是否 ≥ exit + 格位站點 + 半徑（沒有半徑時用車長/2）− entry，不足時回傳 `waiting_area_blocked`（`:1008-1012`）。沒有 permit、關閉、行人穿越 movement，也沒有轉向限制時，一開始就回傳沒有閘門（`:965`）。批次版沒有 `entering` 與待轉區兩項，衝突與接收空間交給 C++ 批次判斷（C-61、C-126、C-127） | 排序；門檻 | 無；待簽核（第 1b 期盤點閘門） | 位置、視界 | 文件未涵蓋 |
| C-86 | `corridor-lane-change.mjs:397-420`（`beneficialLeader`）；呼叫處 `:215-222` | 「較慢前車」與停止隊列觸發（C-37）的前車篩選。前車要在前視距離內（本車車頭到前車車尾）。前視距離 = min(視距, max(8, 參考速度 × 前視時間))；前視時間一般 3 s，停止隊列觸發（`queue_bypass`）用 5 s（`QUEUE_LOOKAHEAD_SECONDS`）。參考速度由呼叫處給：取現速與近期速度兩者的大值。近期速度在 `pace_lateral_entry`、而且換道意圖屬於這個區域時 = 上次記錄的 recent·exp(−dt/5)（`SPEED_DECAY_SECONDS` = 5，`:12`、`:216-217`），否則 = 現速；`:260`（`compileLaneChanges` 內，本閘門沒有讀）用同一常數更新 recent。視距只在停止隊列觸發且有天氣時給。前車是路邊停車，或速度 > cruise − 1，就不算。停止隊列觸發另外排除：沒有煞車值的、故障車、事故、行人、物件，以及速度 > 2 m/s 的（`QUEUE_LEADER_MAX_SPEED_MPS`，即 C-37 的 ≤ 2 m/s）。選用 `minimum_closing_speed_mps` 時，本車速度 − 前車速度小於它也不算。沒有 MOBIL 時，目標車道空間 =（目標前車車尾 − 本車目標位置 + 2·目標前車速度）/ `maxRatio`，大於「原車道空間 + 車長」才算有利（C-37 的「投影 2 s」）。有 MOBIL 時改由 `mobilPermits` 判斷，本車舒適減速度預設 min(2, braking)（第 6 節） | 門檻與公式；8 m、3 s、5 s、1 m/s、`SPEED_DECAY_SECONDS` 5 s | 無；寫死；待簽核（第 1b 期盤點閘門） | 速度、視距、前車種類 | 文件未涵蓋 |
| C-87 | `corridor-leader-braking.mjs:49-53`（`openingAccelerationFactor`）；`corridor-world.mjs:1409-1424`（`openingAccelerationFactors`）、`:3016-3017` | 低速開口加速（C-07 的 `leader_opening_acceleration`）的係數。blend = max(0, 1 − v/v_full)；opening = max(0, 間距) + preview·max(0, 前車速度 − v)；係數 = 1 − blend + blend·opening/(opening + gap_scale)。只在前視 `lookahead_m` 內找到有速度的前車時才算。係數乘在加速度上（C-05）。每步在任何車移動之前對所有車算一次，兩條執行路徑用同一份觀察。不適用的情形見 C-07 的補充 | 公式 | 場景提供（`full_acceleration_speed_mps`、`gap_scale_m`、`opening_preview_s`、`lookahead_m`）；待簽核（第 1b 期盤點閘門） | 速度、間距、前車速度 | 文件未涵蓋 |
| C-88 | `corridor-world.mjs:346-351`（`prepareScenario` 的 `routeFor`） | 有待轉區時的路線選擇。到達沒有明寫路線（`route_lane_ids`），而 `network.findRoute` 找到的路線上有待轉區不支援這輛車（車種或車身尺寸）時，改找一條排除不相容車道（`incompatibleLanes`）的路線。找不到就拒絕場景。路線在編譯時決定一次 | 規則；確定 | 場景提供（待轉區）；待簽核（第 1b 期盤點閘門） | 車種、車身尺寸 | 文件未涵蓋 |
| C-89 | `corridor-queue-start.mjs:105-297`（`compileLognormalPosition`）；`amit-signal-motion.mjs:7-8`、`:105`（`START_RULE_CONSTANTS`） | `lognormal-position-v1`（C-15b）的編譯檢查、追蹤範圍與放行。確認起動規則的 `min_step_m`、`min_intervals` 必須等於 `amit-signal-motion.mjs` 的 `MIN_ADVANCE_M` 0.02 與 `ADVANCE_INTERVALS` 3（`:7-8`，經 `START_RULE_CONSTANTS` 匯出；檢查在 `corridor-queue-start.mjs:113-115`），`interval_s` 必須等於步長（`:116-118`）。只追蹤沿路線到自己停止線的距離 ≤ distance_m + jitter_m + 1 m 的車（`:204`）；多出的 1 m 在程式註解（`:203`）標為 [assumed]。軌跡另外要求到停止線的距離 ≥ −(distance_m + jitter_m) − 1e-4 m（`:206`），只接連續的 tick，換了停止線或斷一步就重來，最多保留 standing + 1 幀（`:207-208`）。後車的放行：前車的窗口不見、屬於另一個窗口，或前車追蹤失敗（`lost`）時，從發現的那一步起算延遲（`leader_lost`，`:227`；docstring `:97` 標為 [assumed]）；前車確認起動時，從前車的 detection tick 起算（`:228`）。延遲步數 = ceil(delay_s/dt)（`:282`）。綠燈結束時窗口失效（`:212`）。距離容差 `WINDOW_TOLERANCE_M` 1e-4 m（`:29`）。排隊中、確認起動、前車與隊列池的規則見 C-90～C-92 | 門檻與排序；0.02 m、3、1 m、1e-4 m | 程式註解 [assumed]（1 m、`leader_lost`）；其餘無；待簽核（第 1b 期盤點閘門） | 排隊位置、前車確認 | parity :818（見 C-15b） |
| C-90 | `amit-signal-motion.mjs:13`（`STANDING_WINDOW_S`）、`:76-80`（`queuedAtGreen`）；`corridor-queue-start.mjs:158`、`:255-258` | `lognormal-position-v1` 綠燈前的「排隊中」判定。等候窗是 1 s（`STANDING_WINDOW_S`），換成步數 = round(1 s·1e9/stepNs)（`:158`）。車要在綠燈前一幀（toTick）與它往前一個等候窗的那一幀（fromTick）都有軌跡，兩幀到停止線的距離差 \|Δ\| ≤ jitter_m（含等號）才算排隊中；少一幀就不算。候選另外要：車頭在停止線上或上游（d ≤ 1e-4 m）、自己下一個 movement 的停止線與號誌群組就是這個窗口的、車種有分位表（`:255-258`） | 門檻；1 s、jitter_m | 無；寫死；待簽核（第 1b 期盤點閘門） | 位置、軌跡 | 文件未涵蓋 |
| C-91 | `amit-signal-motion.mjs:54-69`（`confirmedOnsetStep`）；`corridor-queue-start.mjs:213-217`、`:276` | 確認起動（`confirmed-onset-v1`）。從綠燈前一幀開始，每一步比較車頭到停止線的距離。這一步的前進量 ≥ `MIN_ADVANCE_M` − 1e-8 m（0.02 − 1e-8 m）算「前進」；run 從前進開始的前一幀起算（`:61`）。run ≥ `ADVANCE_INTERVALS`（3），而且自 run 第一幀起的淨前進量 > jitter_m（嚴格大於）時確認：onset = run 第一幀的 tick，detection = 確認的這一步（`:63`）。沒有前進的一步，run 歸零（`:65`）。距離是 null（推不出車頭），或 tick 不是上一幀 + 1 時，追蹤失敗（`lost`），之後不再判定（`:56-58`）。已確認或已失敗的狀態不再更新（`:55`）。非候選的前車也用同一個觸發 | 門檻；0.02 m、1e-8 m、3、jitter_m | 無；寫死；待簽核（第 1b 期盤點閘門） | 位置 | 文件未涵蓋 |
| C-92 | `amit-signal-motion.mjs:87-96`（`findLeader`）、`:10`；`corridor-queue-start.mjs:236-291` | `lognormal-position-v1` 綠燈開始時的前車與排隊位置。號誌群組這一幀是 red、下一幀是 green 時，為群組的每條停止線開一個窗口（`:236-238`）。隊列池：所有非行人、推得出車頭的車，不分 movement 或車種；車頭在停止線上游 distance_m（含 1e-4 m 容差）內，或車身跨在線上（車頭在線下游、車尾在線上游）的才放入；整台在線下游的不放入；跨線的車一律不是候選（`:244-259`）。每台車的 `channel` 都是 0（`:261`），所以車道只靠側向重疊區分。池依車頭位置由前到後排序，同位置依 id（`:264`）。前車：已放入的車中，同 channel、車尾不在本車車頭之後（rear ≥ front）、側向嚴格重疊 \|Δlat\| < (w_f + w_l)/2（沒有寬容量）、間距最小者；同間距依 id（`findLeader`）。排隊位置 = 前車位置 + 1，沒有前車是 1（`:269`）；分組 {1, 2–4, 5+}（`amit-signal-motion.mjs:10`）。沒有前車的候選，ready = 綠燈 tick + 延遲步數（`:283`）。一台車同時在兩個本步開啟的池時，保留它是候選的那一個，否則保留第一個（`:273-274`） | 排序與門檻；1e-4 m | 無；寫死；待簽核（第 1b 期盤點閘門） | 位置、車寬 | 文件未涵蓋 |
| C-93 | `corridor-longitudinal.mjs`（`advanceReference`，常數 `REST_SNAP_MPS` 在 `corridor-leader-braking.mjs`）；C++ `longitudinal.cpp` `advance_longitudinal_vehicle`、批次工作列 `RestSnap` 欄；`corridor-world.mjs` 呼叫處（`motion.legacy ? 0 : REST_SNAP_MPS`） | 靜止吸附與滾動停車（Ruling 1b-M，2026-12-01；使用者 2026-12-02 裁決 1b-R、1b-S 修訂）。跟車模型 `leader-braking-v1` 下，前車的速度恰為 0，而且間距給出的速度上限本身 < `REST_SNAP_MPS`（是間距在壓住本車，不是本車自己的加速上限；1b-R）時，本車不再以 gap / headway 爬行，而是以固定的低速 min(`REST_SNAP_MPS`, room / dt, 自由速度, 步調速度（`pacedSpeed`）) 把剩下的 room 滾完（room ≤ 容差時目標速度為 0），然後在停車位置恰好停下（room 0、速度 0；1b-S）。每步位移 = 速度 × dt，沒有位置跳動。速度變化須在煞車能力（速度 − 煞車能力 × dt ≤ 滾動速度，D14，U5）與加速上限（滾動速度 ≤ 自由速度）之內，否則維持規劃速度。沒有前車、前車在動、有安全煞車時不適用，所以從靜止起步（前車在動，或本車受自己的加速上限限制）不受影響。理由：`leader-braking-v1` 對靜止前車回傳 gap / headway，間距每步縮小 (1 − dt/headway)，速度永遠到不了 0，所以 `wait_reason`（`nextSpeed === 0`）、`planStart`（`speed === 0`）、等候區的 `position >= center && speed === 0` 與用靜止判定的指標都看不到排隊的後車（診斷：census-task-5.md「T3 診斷」）。被吸附或滾動的後車仍照吸附前的規劃速度詢問起動回應（`wouldMove`）；規則把後車停在恰好靜止（前車恰為 0、滾動在 room 0 結束）時，後車不能安全前進，所以不詢問起動回應（Ruling 1b-U，2026-12-02；`docs/amit-green-start-response.md:11`：延遲在車輛第一次「可」安全前進時才抽）。起動回應照 `signal_queue` 的語意串連：每台後車在前車離開、空間打開之後才詢問。核心仍回報 `restHeld`，只供測試。已知限制（Ruling 1b-X，2026-12-02，設計延後）：交給下游 meso 路段的移交若發生在封閉開始之前不久，會留下一輛等待中的行程，使視窗移動被 `repartitionWindow` 的 backlog 檢查拒絕，直到那輛車進入（`research/exploration-ltm-window.test.mjs` 的 "(g27-1b)" 測試登記為已知失敗，census-task-5.md「ltm-window :67」）。`pre-g27` 傳 0（不啟用），逐位元相同；JS 與 C++ 用同一個常數（由 JS 傳入） | 門檻與滾動速度；`REST_SNAP_MPS` = 0.1 m/s（dt 0.1 s 時每步 0.01 m，SUMO 文件的停止速度，只作對照，沒有讀 SUMO 原始碼） | `assumed`；待簽核列入（第 1b 期 Task 5） | 前車速度、間距、目前速度、煞車能力、加速上限 | 文件未涵蓋 |
| C-94 | `corridor-world.mjs:570`（`interval.braking_mps2 = agent.profile.braking`）；`corridor-emergency-passage.mjs:449`、`corridor-roadside-stops.mjs:188`、`corridor-waiting-transfer.mjs:196` | 前車公布的煞車能力 `braking_mps2` 是參數庫值，不乘抓地力（保守）。跟車者讀它當前車的煞車能力（`leaderBrakingSpeed`、`movingLeader`），其餘能力產物（`profile.braking * grip`）都乘抓地力。研究核心不變（Ruling 1b-Z，2026-12-02，第 6 期 Task 6 Step 0 盤點），第 2 期重新檢討 | 無新數字 | `[假設]`；待簽核（第 1b 期 Task 6，docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md） | 前車煞車能力、抓地力 | 文件未涵蓋 |
| C-95 | 研究核心的跟車空間與前車等待原因（census-task-6.md 表 1 的 1.1 至 1.6）及其 C++ 批次旗標；處置為新增，尚無對應程式行（第 1b 期 Task 7 以後實作） | 兩輛研究核心車之間的外來接觸（還原或匯入、拋錨車等，`onset: "exogenous"`）算碰撞：後車停在前車車尾、不重疊，在接觸點建立道路事故，由既有道路事故規則接手（C-58 停止、封閉、人員與拖吊、復原）。涵蓋 census-task-6.md 表 6 的 6.7 至 6.12（隊列、下游隊列的車身項、並線與路徑區內有車身、換道目標的車身項、等候區阻塞、緊急通道與縫隙淨空的車身項）（Ruling 1b-Y，2026-12-02） | 無新數字 | 待簽核（第 1b 期 Task 6，docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md） | 前車位置與速度、道路事故規則 | 文件未涵蓋 |
| C-96 | `corridor-world.mjs:3119-3123`（C-58 `road_failure_hold`）；`INVARIANT_EXEMPT_STATES` 述詞待後續任務實作 | C-58 `road_failure_hold` 是豁免的接觸狀態：車身與道路事故重疊即已撞到，所以瞬間停止不算瞬停違規。`INVARIANT_EXEMPT_STATES` 述詞 `roadIncidentContact`（附具名測試），加碰撞事件 `onset: "exogenous"`；既有停止與事故處理不變（Ruling 1b-AA，2026-12-02） | 無新數字 | 待簽核（第 1b 期 Task 6，docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md） | 道路事故重疊、車速 | 文件未涵蓋 |
| C-97 | census-task-6.md 表 1 的 1.8、1.9、1.12、1.15、1.16、1.24、1.27、1.28、1.30 至 1.32、1.43、1.46、1.47 與 1.7a（排程封閉） | 停不下越過 <reason> 後沒有既有規則接手，一個 `(source, reason)` 一條：`closure`（排程封閉）、`pedestrian_crossing`（行人穿越道閘）、`turn_restriction`、`emergency_yield`、`waiting_area_stop`、`waiting_area_full`、`conflict`、`downstream_queue` 的規則項（儲位關閉、預留長度、出口長度）、`transit_stop`、`waiting_area_next_green`。規則類在第 7 任務越過後的處置待簽核；實體類改由 C-95 接手 | 無新數字 | 待簽核（第 1b 期 Task 6，docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md） | 越過的限制、事件 | 文件未涵蓋 |
| C-98 | `corridor-world.mjs:1246-1260`（`signal_pass`、`vehicle_signal_violation`）；`allowsRedEntry` `:954`、`allowsYellowCommitment` `:958` | 停不下越過紅燈、而車輛沒有 `redEntry` 狀態時沒有既有規則接手：`signal_pass` 只在 `allowsRedEntry` 或黃燈承諾時帶 `vehicle_signal_violation`。涵蓋 census-task-6.md 表 1 的 1.13、1.14。黃燈照 R25 通過 | 無新數字 | 待簽核（第 1b 期 Task 6，docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md） | 號誌狀態、`redEntry` | 文件未涵蓋 |
| C-99 | `physics/weather.js:199`（`volume.grip_scale`，沒有上限）；`research/corridor-capability.mjs`（`capabilityOf`）；`studio/sandbox/engine.js` `bMax`（U5） | 抓地力 > 1 時能力超過參數庫值：能力 = 參數庫能力 × 抓地力，上限 0.92·μ·g，而 μ 隨抓地力一起放大，所以 `grip_scale > 1` 的天氣區域會讓研究核心與沙盒的煞車能力高於參數庫值（沙盒另在 `mu.peak > 1` 時同樣）。要不要以 1 為上限？現在不設上限（review M18，2026-11-26 計畫；U5） | 無新數字 | 待簽核（第 1b 期 Task 6 Step 6，census-task-6.md「Mover census (U5), predicted」） | 抓地力、μ、參數庫能力 | 文件未涵蓋 |

**既有列的補充**
- C-07：開口加速係數在下列情形不用：車速 ≥ `fullSpeed`、換車道中、在待轉區、故障、事故、緊急讓道中、在有鑽車占用的車道上（`corridor-world.mjs:1398-1413`）。
- C-32：推進迴圈（`:2980-3039`）與 C++ 批次（`longitudinal.cpp:209-469`）都依陣列順序，前面的車先寫入匯流、路徑、號誌擁有者與出口名額，後面的車讀到的是更新後的狀態。另外，批次中本步新增的掃掠區沒有速度資料（`longitudinal.cpp:263-266`），若最近的區間是它，後車會把它當成靜止障礙 [推導，未以執行確認；常見情形下舊區間排在前面，會先被找到]。
- C-33：車輛一側不是只看占用，還有 C-77 的行人到達預視。第 7 節第 16 條的寫法照此修正。
- C-45：C++ 的雙胞胎見 C-61。
- C-47、C-50、C-51、C-52、C-53：細節見 C-76、C-63～C-68、C-69～C-70、C-73～C-75。
- C-48（`corridor-weather.mjs` 逐行讀完後補充；新規則見 C-78～C-82）：
  - 視距速度（`corridor-world.mjs:1084-1089`）解 v·1.2 + v²/(2b) = 視距，沒有餘裕、沒有最低速度（沙盒 S-48 是 0.85 餘裕、下限 2 m/s、a = 0.8μg）。b = `profile.braking × grip`，是最大煞車，不是舒適減速度（`:1445`、`:1591`）。
  - 視距上限 = max(v − b·dt, 視距速度)（`:1292-1294`）：一步內不會要求比全力煞車更多的減速。
  - grip 也乘到舒適減速度：min(braking, `driverComfortBrakingMps2`·grip)（`:938`、`:1446`、`:1592`）。
  - 環境欄位 `rain_mm_h`、`snow_mm_h`、`wind_mps`、`wind_from_rad`、`temperature_c`、`cloud_cover`、`time_of_day_h`、`water_film_mm`、`snow_mm`、`condition`、`surface` 只驗證並放進觀察輸出（`weather.at`，`corridor-world.mjs:2145`）；駕駛計算只吃 grip_scale（C-79）與 `visibility_m`（C-78）。`rainExposure` 在 `corridor-world.mjs` 沒有呼叫者，只有 `range-sensors.mjs` 的雨雜訊用（感測器，不是駕駛）。
- 隱含規則第 1 條的 C++ 雙胞胎：`longitudinal.cpp:96`，安全煞車時速度 = room/step。

**第 1b 期盤點閘門（2026-11-27）的既有列補充**（行號照 e202746；新規則見 C-83～C-92；只記程式現在做什麼）
- C-01：stoppingRoom ≤ 容差時，stationarySafe = 0，不開根號（`corridor-longitudinal.mjs:13-14`；C++ `longitudinal.cpp:84-86`）。
- C-03：前車煞停距離用離散式：n = floor(v_L/r)，r = max(本車舒適減速度, 前車 braking)·dt，距離 = max(0, dt·n·(v_L − r·(n + 1)/2))（`corridor-leader-braking.mjs:6-10`）。可行速度由預算 = 間距 + 前車煞停距離解出（`:12-23`）。C++ `moving_leader_speed`（`longitudinal.cpp:60-77`）同式；時距為 0 時回傳無限大，等於不用移動前車限制。
- C-05：自由速度裡的各項上限，除了 cruise、加速項、視距上限（另有下限，見 C-48 的補充）與讓路接近上限（另有下限，見下面 C-23），都先取 max(v − braking·dt, 上限) 再取最小（逐車路徑 `corridor-world.mjs:1605-1623`，批次 `:1462-1472`）。所以這些上限在一步內要求的減速度不會超過 braking。換車道時 cruise 改為 max(v − braking·dt, cruise/`maxRatio`)（`:1610`）。
- C-14：退縮後的目標點不早於進口車道段的起點：target = max(進口段起點, entry − setback)（`:955-956`）。只在 red 或 yellow 時作用；只有在 `closedGate` 回傳 `"signal"` 時才成立（`:957-958`）。
- C-15a：`planStart`（`corridor-queue-start.mjs:48-69`）只對速度恰為 0、等候原因是 `signal`（`signal_queue` 模式也接受 `queue`）的車作用；下一個轉換要在 `distance_m` 內，且群組是 green。已排定的延遲維持到 `readyTick`。min = max 時 u 取 0，不雜湊；max = 0，或延遲取整後為 0 步時，不保持。
- C-15b：分位表取 `quantiles_s[floor(u·K)]`，不插值（`corridor-queue-start.mjs:280`）；C-13 的退縮則是在 u·(n − 1) 插值。觸發與放行的細節見 C-89。
- C-23（更正）：`yieldApproachLimit` 的呼叫處傳入（`preferredBraking`, `braking`）（`corridor-world.mjs:1469`、`:1621`），所以接近時的減速度是 min(2, 規劃減速度 b_pref)，不是 min(2, braking)（`:1031`）。結果另有下限 v − braking·dt（`:1030`）。只在 `approachSpeed` < cruise、而且不是運作中的無號誌路口時作用（`:1027-1029`）。
- C-34：嘗試率模型的 u = (雜湊值 + 0.5)/2³²，嘗試時間 = −log1p(−u)/率（`corridor-red-behavior.mjs:39-40`）。「可嘗試秒數」只在同時滿足 min_red_s 與 clear_s 的步長累加（`:49-54`）。意願係數為 1 時不雜湊（`:42`）。狀態依（紅燈窗, movement）重建。下列情形不作用：換車道中、有側偏、本車已有腳本的 `red_entry`、群組有故障、紅燈窗起點不明（`knownOnset`）（`:25`、`:31-33`）。空間檢查不通過時，`clearSince` 重設（`:48`）。
- C-35：滾動停車的接近上限 = max(roll, sqrt((b·dt)² + roll² + 2·b·d) − b·dt)，b 是最大煞車 × 抓地力，不是舒適減速度（`corridor-stop-controls.mjs:75-78`）。下列情形不作用：多向停（除非 `allow_all_way`，且不是應變車輛）、無號誌路口、單線管制、平交道、換車道中、有側偏。每個（控制, 入口）只決定一次。已經有停止狀態或速度 ≤ 1e-8 時，不給上限（`:74`）。
- C-36：`willingness_probability` 為 1 或 0 時不雜湊（`corridor-lane-change.mjs:422-427`）。
- C-41：某個特性的範圍 min = max 時直接取 min，不雜湊（`corridor-driver-profiles.mjs:13-18`）。
- C-54：程式另外有這些條件（`corridor-yellow-commitment.mjs:25-50`）。不作用的情形：在入場時（除非 `evaluate_on_entry`）、本車已有闖紅燈許可、換車道中、有側偏、群組有故障、燈態的 tick 不是整數。不在入場時，決定只在「燈態 tick = 現在 tick = 黃燈窗起點」那一步做；`evaluate_on_entry` 的入場判定則在黃燈期間、黃燈窗起點 ≤ 燈態 tick ≤ 現在 tick 時都可以做，記為 `origin: "boundary_entry"`（`:37-39`、`:45`）。兩者都要黃燈窗起點已知、速度 > 容差。「能停」是 d ≥ 停車距離 − 容差，「來得及」是到線時間 < 預算（嚴格小於）。紅燈中的承諾到 (now − 黃燈結束)·dt < carry − 容差 為止。同一步同時有黃燈承諾與闖紅燈許可時，閘門用黃燈承諾（`corridor-world.mjs:1391`）。
- 第 6 節「舒適減速預設 min(2, braking)」的位置，在 e202746 是 `corridor-world.mjs:512`（`reserveOccupancy`，前車區間）、`:1031`（讓路接近，傳入的是 b_pref，見上面 C-23）、`corridor-lane-change.mjs:411`（MOBIL 輸入）。


### 2.20 G26 設計提議的沙盒常數（2026-11-26 加入）

這些由 G26 設計 §4.4 提議，使用者 2026-11-26 簽核。行號照 G26 設計引用的 `studio/sandbox/engine.js`。全部歸 G27 D23 的具名常數。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-51 | `engine.js:1832-1836` | `lateralClear` 的側向餘裕與前後窗 | 0.2 m；前後窗 ±(L/2 + 0.8) | 無；寫死 | 車長 | — |
| S-52 | `engine.js:1151` | 前車迴圈的走廊半寬餘裕 | 0.2 + 0.015·v | 無；寫死 | 速度 | — |
| S-53 | `engine.js:1174-1179` | 彎道擺動估計 | κ/8·(L² + L_other²)；G26-D10 (a) 取代幾何部分後只剩餘裕 | 無；寫死 | 曲率、兩車車長 | — |
| S-54 | `engine.js:2113-2121`、`:2140-2142` | `continueManeuver` 的常數（與 S-30 重疊） | 0.15、0.2、max(3, 1.2·v)、0.25 | 無；寫死 | 速度 | — |
| S-55 | `engine.js:2530` | 道路邊界的餘裕 | 0.1 與 0.6 m | 無；寫死 | — | — |

### 2.21 第 2 期盤點閘門新增（2026-11-27）

這一節是 G27 第 2 期（M1 黃燈與閃光、M2 停止位置、M3 起動、M4 縱向、M5 插入、M16 反應延遲）的盤點閘門。讀的範圍見第 8 節。編號 C-100 起，專供本閘門使用。

- 讀法同 §2.19：只列逐行讀過的段落；位置欄寫檔案與行號；「歸屬」寫該列所屬的 G27 模組（M1–M17）與決定（D 編號，見設計 §2）；狀態欄是簽核狀態。
- 沒有出處標記的數字一律記為「無」。程式註解裡有字樣的，照抄。
- 與 C++ 有雙胞胎的規則，在「情境與規則」欄末寫「C++ 雙胞胎」，並說明是否一致；不一致處在 §2.21 末尾的「JS 與 C++ 對照」列出。
- 這一節只描述程式現在做什麼，不做任何決定。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO | 歸屬 | 狀態 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-100 | `corridor-controls.mjs:111-114`、`:130`；使用處 `corridor-world.mjs:1023-1034`（已讀，見 C-10） | 閃黃的警戒速度預設。號誌群組沒寫 `flashing_yellow_speed_mps` 時取 5 m/s，且須 > 0。群組只要有任一個 flashing_yellow 區間，或故障保護的備援燈態是 flashing_yellow，該群組每個 movement 就帶這個警戒速度。實際限速只在當下顯示燈態是 flashing_yellow 時才用（world :1029）。 | 常數預設 5 m/s；場景可逐群組覆寫 | 無；寫死預設 | 群組、顯示燈態 | 文件未涵蓋 | M1；D25 | 待簽核（第 2 期盤點閘門） |
| C-101 | `corridor-controls.mjs:111`、`:129`；`corridor-stop-controls.mjs:33-44`（已讀） | 閃紅轉成 STOP 的掛載方式。群組有任一個 flashing_red 區間，或備援燈態是 flashing_red，該群組每個 movement 加一個閃紅停止控制，`minStopSeconds` 寫死為 0，不經地圖的 `min_stop_s`（C-55）。控制只在顯示燈態是 flashing_red 時啟用（`activeStopControl`，stop-controls :43）。最短停止時間為 0 時，仍要先累計至少 1 個完全停止的步長才算停好（stop-controls :36）。 | 常數 0 s；門檻 | 無；寫死 | 顯示燈態、停止步數 | 文件未涵蓋 | M1；D25、D26 | 待簽核（第 2 期盤點閘門） |
| C-102 | `corridor-controls.mjs:200-211`；使用處 `corridor-world.mjs:890-893` | 閃紅對閃黃的讓路規則（C-24 的觸發條件）。只在整張地圖同時有閃紅與閃黃群組時才編譯（`hasFlashingRed && hasFlashingYellow`，是全圖旗標，不分路口）。對每個有閃紅控制的 movement，找出與它衝突、帶警戒速度、且兩方向都沒有明寫讓路規則的 movement，當成優先方；有任一個就建立 `flashYieldRule`：距離 14 m、空隙 1.5 s（C-24）。優先方的前視距離至少提高到 14 m。world 只在閃紅方當下顯示 flashing_red、沒有別的讓路阻擋時才用，且只計入當下顯示 flashing_yellow 的優先方。 | 門檻；14 m、1.5 s | 無；寫死 | 顯示燈態、衝突關係 | 文件未涵蓋 | M6；D25、D35 | 待簽核（第 2 期盤點閘門） |
| C-103 | `corridor-controls.mjs:15`、`:57-69`、`:285-296` | 號誌故障的顯示對應。故障種類只有三種：dark 顯示 off、stuck_red 顯示 red、stuck_green 顯示 green；區間 [tick, until_tick) 由場景給。故障期間駕駛看到的是顯示態，不是指令態；故障保護（fail-safe）的顯示覆蓋優先於故障顯示（`failSafe?.display_overrides[id] ?? fault?.displayed_state`）。顯示 off 時，無號誌路口規則（C-29）是否啟用，看該路口所有群組的顯示態是否都是 off（`corridor-taiwan-junction.mjs:201-203`；沒有號誌群組的路口永遠啟用）。 | 對應表；場景提供區間 | 場景提供 | 故障種類、故障保護 | 文件未涵蓋 | M1、M6；D25、D37 | 待簽核（第 2 期盤點閘門） |
| C-104 | `corridor-controls.mjs:271-303`；使用處 `corridor-world.mjs:840-863`（已讀，補記該處行為） | 每個 tick 每個群組的燈態優先序：鐵道號誌優先指令 > 外部覆蓋（`signalOverrides`，緊急車號誌優先等） > 排定區間 > 沒有區間時 `{state: "unknown"}`；再被故障或故障保護的顯示覆蓋。紅燈且群組有紅燈右轉標示時，附 `red_display`。`closedGate`（world :840-863，燈態判斷在 :858-863）的開放燈態只有 green、permissive_green、flashing_red、flashing_yellow、紅燈右轉允許、緊急車或闖紅燈與黃燈承諾的許可，以及 off 且路口規則啟用；**`unknown` 不在其中，所以沒有排定區間的 tick 等同關閉（回傳 "signal"）**。沙盒 S-05 則把 `unknown` 當不受控（不加限制）。C-08 的敘述沒有列出 `unknown`。 | 優先序；門檻 | 場景提供區間；無 | 時間、覆蓋來源 | 文件未涵蓋 | M1；D25、D60 | 待簽核（第 2 期盤點閘門） |
| C-105 | `corridor-controls.mjs:306-326`；使用處 `corridor-world.mjs:2632` | 「排定清空」改道（C-62）所需的號誌預報，參與資格：入口車道只有 1 個後繼、movement 屬於某個號誌群組、該群組沒有任何故障區間也沒有故障保護、入口車道不在被阻塞集合、入口與出口車道本步沒被封、沒有外部覆蓋。顯示燈態與排定燈態及來源必須一致才預報。若當下是紅燈，沿排定區間往後找下一個非紅的區間，且它必須是 green（當下是 yellow 或其他燈態時不預報）；清空時間 = (綠燈開始 − 現在)·步長 + 該車道延誤估計（`delays.get(lane) ?? 0`）；綠燈長度不足延誤時，不給預報。駕駛等於知道未來的號誌。 | 公式；確定 | 無；場景提供號誌時制 | 號誌時制、車道延誤 | 文件未涵蓋 | M9；D42 | 待簽核（第 2 期盤點閘門） |
| C-106 | `corridor-controls.mjs:12-14`、`:29-41`、`:227-269` | 同時追隨（`allow_concurrent_followers`）的編譯限制，決定後車能否在前車駛出前進入同一 movement（world :789，起點取出口）。沒有車輛衝突的號誌 movement 只要求屬於號誌群組。有車輛衝突時：必須是受保護的號誌 movement（不能帶讓路規則、平交道、單線管制、無號誌路口、閃紅控制、警戒速度、多向停），且進口、路徑、出口每一小段與首尾弦線的夾角不超過 15°（cos(π/12)；長度 ≤ 1e-8 m 的小段略過）。路徑成立時設 `followerExitMovement`（接收空間保留，見 C-61）。行人穿越的局部化 movement 版本要求直行、等高、直線（側偏容差 1e-8 m）。出口若有別的進口車道，必須都是被排除的受保護進口。`credit_committed_exit_occupancy` 要求同時追隨，`credit_recent_exit_occupancy` 要求前者。 | 門檻；15° | 無；寫死 | 路徑幾何 | 文件未涵蓋 | M13；D51、D23 | 待簽核（第 2 期盤點閘門） |
| C-107 | `corridor-controls.mjs:143-162`；使用處 `corridor-world.mjs:811-818` | 無號誌路口進口的 STOP 控制。進口車道若恰有一條停止線就用它，沒有就不設停止位置（`stopId` 為 undefined）；多於一條則拒絕場景。控制的 `minStopSeconds` 寫死為 0。world 只在下列情形回傳這個控制：該路口的壅塞交替已啟動（`junctionReleases` 含此路口，見 C-134）、該 movement 屬於 `alwaysStop`（見 C-133）、該車已有一次路口停止紀錄、被打斷循環、或距離停止線 ≤ 0.05 m 且有人擋著（world :817）。 | 常數 0 s；門檻 0.05 m | 無；寫死 | 路口狀態、距離 | 文件未涵蓋 | M6；D37 | 待簽核（第 2 期盤點閘門） |
| C-108 | `corridor-controls.mjs:12-13`、`:43-55`、`:122-126`、`:163`；`corridor-yield.mjs:46-54` | 只拒絕場景、不改變行為的有效性門檻：停止線必須碰到進口車道終點，容差 0.05 m（`STOP_TOLERANCE_M`）；直線判定容差 1e-8 m；每條停止線都必須綁到一個控制；讓路優先關係不得成環。這些不是駕駛規則，列在此處只為完整。 | 有效性門檻 | 無；寫死 | — | — | —（物理與驗證，不入模組） | 待簽核（第 2 期盤點閘門） |
| C-109 | `corridor-yield.mjs:9`、`:26-30`、`:36-41`、`:89-103`、`:199` | 圓環讓路模式（`priority_lookahead_mode: "roundabout"`）。環道車道的定義是 `source_junction === "roundabout"` 且 `source_lane_count === 1`，多車道圓環不納入；優先 movement 的進出車道必須都是環道車道，否則拒絕場景。預測時，環上車輛沿路線往後逐段追蹤：每段須在環前視（所有規則的最大距離）內、下一車道仍是環道車道、`canApproach` 為真，遇到 `canContinue` 為假就停止追蹤。環上追蹤得到的紀錄標 `viaRoundabout`，只有 mode 為 roundabout 的規則才計入（:199）。 | 門檻與排序 | 無；寫死（單車道條件）；前視由場景給 | 車道類型、距離 | 文件未涵蓋 | M6；D35、D36 | 待簽核（第 2 期盤點閘門） |
| C-110 | `corridor-yield.mjs:58-61`、`:24` | 條件式讓路（`when_signal`）：只允許 `permissive_green`。規則只在該 movement 所屬群組當下顯示 permissive_green 時有效，其餘燈態不讓（`activeYieldRule`）。 | 門檻 | 場景提供 | 顯示燈態 | 文件未涵蓋 | M6；D35 | 待簽核（第 2 期盤點閘門） |
| C-111 | `corridor-yield.mjs:63-71`、`:77`（C-22 的細節） | 讓路時推算他車到達時間的假設。優先車的到達時間 = 以 `profile.acceleration`（硬體加速度，不乘抓地力與開口係數）從現速加速到該車的 `cruise` 後等速；已超過 cruise 時用現速；距離為 0 時回傳 0。等於讓路者知道優先車的加速度與 cruise，而且假設它全力加速。 | 公式；確定 | 無 | 速度、cruise、加速度 | 文件未涵蓋 | M6；D35 | 待簽核（第 2 期盤點閘門） |
| C-112 | `corridor-yield.mjs:73-106`、`:108-188` | 優先車預測的篩選（C-21、C-22 的前置）。距離用車頭（`position + length/2`），取路線上第一個「入口 + 容差 ≥ 車頭」的轉換；距離 = max(0, 入口 − 車頭)；距離 ≤ 該 movement 的前視（各規則的最大 `priority_lookahead_m`）才記錄，並且要 `canApproach`（優先車自己沒被它的控制擋住）。非環道時每輛車只記錄路線上的第一個轉換；非環道時 `canApproach` 為假，整輛車不記錄；環道追蹤中遇到 `canApproach` 為假就停止，已記錄的保留。C++ 雙胞胎 `traffic_control.cpp:310-353`（`predict_priority_approaches`），逐行對照一致，見末尾對照表。 | 門檻；公式 | 無；前視場景提供 | 車頭位置、距離 | 文件未涵蓋 | M6；D35 | 待簽核（第 2 期盤點閘門） |
| C-113 | `corridor-yield.mjs:194-206`；使用處 `corridor-world.mjs:880-892` | 讓路阻擋者的判定與必要空隙。阻擋者 = 優先 movement 的預測紀錄中，不是自己、距離 ≤ 規則距離、到達時間 < 必要空隙（嚴格小於）者，取到達時間最小的一個，平手取先遇到的。必要空隙預設 = `min_gap_s`（C-21）。路口內（`inJunction`，無號誌路口規則）不套用 `yield_rules`；紅燈右轉有自己的讓路規則時優先使用它。規則有 `clearance_margin_s` 且有優先車在預測內時，必要空隙 = max(min_gap_s, 本車清空路口所需時間 + 邊際 + dt)；清空時間用 earliestArrival 算，距離 = 出口 − 入口 + 車長，速度上限取 min(cruise, 事故限速)，加速度乘抓地力（world :880-889）。 | 公式；門檻 | 場景提供空隙與邊際 | 到達時間、抓地力 | `jmTimegapMinor` 1 s（K4 :35） | M6；D35 | 待簽核（第 2 期盤點閘門） |
| C-114 | `corridor-merge-guard.mjs:90-93`、`:126-143`、`:146-174` | 匯流區的幾何：進口車道上的保留區從「進口車道末端 − 保持距離」開始。保持距離 `hold_distance_m` 由場景給（> 0），可用 `approach_hold_by_type_m` 依車種、依車道改成較短的值（≤ 預設值）；車種沒列就用預設值。目標車道上的保留區從匯流點起算長度 `outlet_clearance_m`（預設 4 m，C-25）。`approach_following` 模式下，沿著該進口走的路線，保留區延伸到末端 + 淨空，且目標車道上的區段由進口區段代表。所有區段依起點排序。 | 場景提供；常數預設 4 m | 預設 4 m 寫死；其餘場景提供 | 車種、路線 | 文件未涵蓋 | M6、M2；D36 | 待簽核（第 2 期盤點閘門） |
| C-115 | `corridor-merge-guard.mjs:97-123`、`:195-198`、`:203-207` | `approach_following` 模式的煞車包絡（`approach_following_brake_envelope`）與預設拒絕。四種值：`stop_safe`（提名時不帶進口來源，不共用進口）、`same_approach`（同一進口的車共用占用）、`continue_if_committed`（來不及停的車視為已承諾，見 C-116）、`alternate_when_waiting`（見 C-118、C-119，另有 `approach_following_batch_size`，預設 1，須為正整數）。有包絡設定的目標車道一律加入 `stopSafeTargets`：進口區段在目標沒有被提名者時一律不得越過保持線（`holdsEntry`，預設拒絕）；目標已有擁有者時，提名紀錄繼承擁有者，`stop_safe` 不帶來源。沒有包絡設定時，只有車頭正好在保持線上（容差內）的車才會被提名（:259）。拉鍊模式另有 `zipper_approach_policy` 的 `stop_safe`、`receiving_space`（C-120）。 | 場景提供選項 | 場景提供 | 擁有者、提名 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-116 | `corridor-merge-guard.mjs:225-233`、`:248-249`、`:256-260` | 匯流的「已承諾」與「即將到達」判定。travel = min(cruise, 現速 + a·dt)·dt；停止距離 = 以 `brakingFor(agent)`（最大煞車 × 抓地力）每步減速的離散積分（`floor(v / (b·dt))` 步，位移 = dt·n·(v − b·dt·(n+1)/2)）。距離保持線 < 停止距離 − 容差：已承諾（來不及停）。距離 < travel − 容差：即將到達（一步內越線）。只有 `continue_if_committed` 與 `alternate_when_waiting` 才算已承諾；停止距離的計算只在地圖有這兩種模式之一時進行（全圖旗標 `hasCommittedHandoff`）。 | 公式；確定 | 無 | 速度、煞車、距離 | 文件未涵蓋 | M6；D36、D12 | 待簽核（第 2 期盤點閘門） |
| C-117 | `corridor-merge-guard.mjs:208-222`、`:299-307`（C-25 的提名順序） | 提名順序的確切形式。取代現有提名者的條件依序為：本車已承諾而現有者沒有；承諾相同時，現有者在 `merge_yield` 等待而本車不是；兩者 `merge_yield` 狀態相同時，本車的請求 tick（`originalRequestTick ?? tick`）較早（嚴格小於）。**沒有 id 作為最後的平手規則，平手時保留先遇到者（依 agent 陣列順序，見 C-32）**。目標已有擁有者時不再提名；非包絡模式的目標若與擁有者衝突，該目標的進入名單標為 null（全部拒絕，:211）。排隊中的插入請求以 `entryFront ?? 車長` 當車頭，同樣經過提名。（C-25 的敘述「→ id」只在 C-119、C-121 的排序成立，不在此處。） | 排序 | 無 | 承諾、等待原因、請求 tick | 文件未涵蓋 | M6、M5；D36、D63、D34 | 待簽核（第 2 期盤點閘門） |
| C-118 | `corridor-merge-guard.mjs:5-7`、`:233`、`:240-255`、`:276-277` | `alternate_when_waiting` 的「等候中的對手」。常數 `WAITING_RIVAL_DISTANCE_M` 3 m、`WAITING_RIVAL_SPEED_MPS` 2 m/s：距保持線 ≤ 3 m 且速度 ≤ 2 m/s 的車算「就緒（ready）」。有此模式時，車輛前視距離再加 3 m 以便看到等候者。另一側有就緒者（且 `canAdvance`）才可能讓出（C-119）。（C-25 把這兩個常數列在拉鍊規則下；程式裡它們用於 `approach_following` 的 `alternate_when_waiting`，不用於 `predictive_zipper`。） | 常數 | 無；寫死 | 距離、速度 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-119 | `corridor-merge-guard.mjs:8`、`:240-248`、`:263-298` | `alternate_when_waiting` 的輪流邏輯。歷史窗 `TURN_HISTORY_DISTANCE_M` 80 m：車尾離保留區末端不到 80 m 的已通過車，用來數同一來源連續通過的台數（streak）；`batch > 1` 時最近通過者（通過距離最小者）的來源是 previous，streak 往後數到來源改變或達 batch 為止；`batch` 為 1 時 previous 取最近清空者的來源。沒有擁有者時，候選 = 已承諾或即將到達且 `canAdvance` 者；排序：已承諾優先 → 偏好者（`batch>1` 且 0<streak<batch 時為 previous 來源，否則為「就緒且來源不是 previous」）優先 → 請求 tick 早者 → id 字典序。有擁有者時：`batch === 1`，或 previous 等於擁有者來源且 streak ≥ batch，且對向有就緒者，才把進入名單改成「擁有者加上已承諾的同來源車」，即對其他同來源的後續車關閉進入，讓對向就緒者能在擁有者清空後接手。 | 排序與門檻；80 m | 無；寫死；`batch` 場景提供 | 來源、streak、就緒 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-120 | `corridor-merge-guard.mjs:312-364` | 預測式拉鍊的「就緒宣告」條件。只有進口區段、尚未被占用的目標、車頭 ≤ 保持線 + 容差、且一步內到得了保持線（`travel > distance + 容差`，travel = min(cruise, v + a·dt)·dt）、`canTravel` 為真的車才宣告。`zipper_approach_policy: "receiving_space"` 另要求整車能駛出保留的出口（距離 = 區段末端 − 車頭 + 車長 + 淨空）。宣告的到達時間 = 距離 / min(cruise, v + a·dt)；請求 tick = `originalRequestTick ?? tick`。`canUseTarget` 為假的目標不接受任何宣告。 | 門檻；公式 | 無 | 速度、距離、出口空間 | 預測式匯流見 `docs/ankeng-predictive-zipper.md:3` | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-121 | `corridor-merge-guard.mjs:9-10`、`:366-380`；C++ `traffic_control.cpp:194-241` | 拉鍊宣告的排序。比較順序：（若 `prefer_ready_rival`）不重複上一個通過來向者優先 → 到達時間（差 < 1e-6 s 視為相同）→ 不重複來向者優先 → 請求 tick 早者 → id 字典序。「上一個通過的來向」= 目標車道上離匯流點最近、尾端已過保留區末端的車所來自的進口（`rear − region.end ≥ −容差` 且 `rear < laneEnd`，取距離最小者）。C++ 用逐筆比較勝者，JS 用陣列排序；程式註解明寫只假設兩個進口，因為「差 < 容差」不具遞移性，3 個以上近乎同時到達時兩者可能排出不同結果（`:10`）。 | 排序；容差 1e-6 s | 註解：「numerical tie tolerance, not a behavioural parameter」（`:9`）；兩進口假設（`:10`）；其餘無 | 到達時間、來向 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-122 | `corridor-merge-guard.mjs:5`、`:335-346` | 擁有者的清空預報。目標已有擁有者時，只對擁有者本身（速度 > 0 且與區段重疊）預報：清空點 = 區段末端（進口區段再加淨空）；時間 = (清空點 − 車尾) / 現速。只在時間 ≤ `ZIPPER_LOOKAHEAD_S` 4 s 且 `canTravel` 為真時記錄；同一目標以最後記錄者為準。預報供 C-123 的後車減速。 | 門檻；4 s | 無；寫死 | 速度、距離 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-123 | `corridor-merge-guard.mjs:384-401`；使用處 `corridor-world.mjs:1475`、`:1668`；C++ `longitudinal.cpp` 的 `PacedSpeed` | 拉鍊步調速度（`zipperSpeed`，進入每車的 `pacedSpeed`，再進入縱向安全速度，見 C-01）。對尚未越過保持線的進口區段：time = 預報清空時間 + dt；距離 = 保持線 − 車頭。`zipper_pacing: "steady_approach"`：速度上限 = max(v − braking·dt, 距離 / time)。其他：若 距離 ≥ v·time 不限制；否則用等加速度 a = 2(距離 − v·time)/time² 把車頭延到預報時刻，a 下限 −braking，上限速度 = max(0, v + a·dt)。braking 是最大煞車 × 抓地力。多個區段取最小。 | 公式；確定 | 無 | 速度、距離、預報時間 | 文件未涵蓋 | M6、M4；D36、D33 | 待簽核（第 2 期盤點閘門） |
| C-124 | `corridor-merge-guard.mjs:176-198`、`:427-477` | 匯流保留的不變式。區段重疊 = 車頭 > 起點 + 容差 且 車尾 < 末端 − 容差。衝突 = 有擁有者、與擁有者不共用進口來源、且（擁有者是共用的或不是本車）。`roomAhead`：前視範圍內第一個有衝突的區段，回傳 起點 − 車頭（即 merge_queue 的停車線）。`reserve`：車頭越過起點 + 容差即登記；遇到衝突直接丟錯「Overlapping merge zone footprints」（不是行為，是不變式；C++ 為 `logic_error`，`longitudinal.cpp:392`）；同來源第二輛車讓擁有者標為 shared；不同來源讓來源清空。`canAdmit`（排隊插入，M5）：互斥模式下只要目標有擁有者就不放入；其他模式看衝突與進入名單。`protectsPlacement`（:458-460）：插入的車身只要與任一保留區重疊（含容差），該位置就受保護。 | 門檻；容差場景提供 | 無 | 擁有者、來源 | 文件未涵蓋 | M6、M13、M5；D36、D13、D34 | 待簽核（第 2 期盤點閘門） |
| C-125 | `corridor-merge-guard.mjs:416-425` | `approach_following` 模式下的改道限制：車輛只有在新舊路線重疊的 following 區段（目標車道與來源進口）完全相同時才能改道；其他模式不限。 | 門檻 | 無 | 路線 | 文件未涵蓋 | M9；D42 | 待簽核（第 2 期盤點閘門） |
| C-126 | `corridor-native-occupancy.mjs:291-302`、`:293`；C++ `longitudinal.cpp:348-399` | 原生批次的匯流打包。可見的區段範圍上界 `mergeUntil` = max(位置 + 半車長 + 煞車視界, 位置 + freeSpeed·dt + 半車長) + 容差；每個區段帶「進入被拒」旗標（`holdsEntry`）。C++ 的 `roomAhead` 與 `entryGap`（`longitudinal.cpp:362-373`）與 JS 的 `roomAhead`／`entryGap`（merge-guard :427-448）逐行對照一致；`reserve` 迴圈（`:387-399`）與 JS `reserve` 一致。 | 門檻；公式 | 無 | 位置、視界 | 文件未涵蓋 | M6；D36 | 待簽核（第 2 期盤點閘門） |
| C-127 | `corridor-native-occupancy.mjs:205-211`、`:207`、`:264-266`；C++ `longitudinal.cpp`（衝突閘門）；JS `corridor-world.mjs:990-994` | 衝突閘門的打包預設值：movement 擁有者的進度預設 −∞（沒有進度紀錄的擁有者視為尚未清空）；出口車長預設 −1（無保留）；衝突 movement 沒有幾何淨空點時，淨空距離取 ∞（擁有者在路口內就一直擋），路口內成員之間的淨空距離也是 ∞。JS 在 world :990-994 以 `clearance === undefined → 擋` 與 `progress ?? −∞` 表達同一規則。 | 預設值；確定 | 無 | 擁有者進度 | `keepClear`（策略 :137） | M13；D51 | 待簽核（第 2 期盤點閘門） |
| C-128 | `corridor-native-occupancy.mjs:223-236`；JS `corridor-world.mjs:1114-1116` | movement 保留（C-28）的起點與保留終點：起點 = 入口 − 單線管制的 `setback`（沒有則 0）；保留到 出口 + `exitClearance`（沒有則 0）後才釋放。JS 與原生打包一致。 | 公式 | 場景提供 | 管制設定 | 文件未涵蓋 | M6、M11；D47 | 待簽核（第 2 期盤點閘門） |
| C-129 | `corridor-native-occupancy.mjs:304`；JS `corridor-world.mjs:1638-1639` | 故障車的停車前緣預設：`stopFront` 沒給時取路線長度；打包預設 ∞ 表示沒故障。JS 對 `requiredTransfer` 的車另用路線長度，那類車不進批次（`canBatch`，world :1527）。 | 預設值 | 無 | 故障狀態 | 文件未涵蓋 | M17；D57 | 待簽核（第 2 期盤點閘門） |
| C-130 | `corridor-native-occupancy.mjs:79-83`、`:98-114`、`:308`；C++ `filtering.cpp`；JS `corridor-filtering.mjs:115` | 原生鑽縫打包：路邊占用只標「是不是汽車」與速度（非有限值記為 NaN）；`side` 左為 +1、右為 −1；機車巡航速度沒給時取 `max_filter_speed_mps`（JS 同，filtering.mjs :115）。批次工作的 `isCar` 旗標（`agent.type === "car"`）傳給 C++，傳給 C++（用途在 `filtering.cpp`，本次未逐行讀）。 | 預設值 | 無 | 車種 | 文件未涵蓋 | M10；D43 | 待簽核（第 2 期盤點閘門） |
| C-131 | `corridor-native-occupancy.mjs:340-353`、`:368-402`；C++ `longitudinal.cpp:437-452`；JS `corridor-world.mjs:493-514`、`:517-541` | 批次後鏡射到 JS 占用表的掃掠區間：只有 id 與區間；在有鑽縫設定的車道才加車種、車速（鑽縫前的速度）、側向 ±半車寬與 `filteringFollower`。掃掠區間沒有煞車資料，後面的 JS 車讀到時一律當靜止（C-32 補充）。車體足跡打包：鑽縫車道取 `curve ? 2 : 鑽縫旗標`，曲線時 pad = 曲線半徑 − 半車長，側向半徑 = 曲線側向半寬，否則取半車寬；JS `occupy` 同式。批次排除路線經過緊急通道管理車道、接縫鑽縫車道的車，以及行經鑽縫車道的機車（`canBatch`，world :1525-1534）；曲線的 `extent` 只出現在緊急通道車道，所以曲線包絡不會進批次。 | 公式；確定 | 無 | 車種、車道類型 | 文件未涵蓋 | M10、M4；D43、D33 | 待簽核（第 2 期盤點閘門） |
| C-132 | `traffic_control.cpp:11-73`；JS `corridor-all-way-stop.mjs:5-7`、`:22-39`、`:107-132` | 多向停放行（C-30 的細節與 C++ 雙胞胎）。候選取路線上第一個「車頭 ≤ 入口 + 1e-8 m」的轉換；候選：已記完全停止 tick，且車頭距入口 ≤ 0.05 m（`STOP_TOLERANCE_M`）、控制不再要求停；或有滾動停車候選；兩者都要 `canProceed` 為真才列入。排序：非滾動 > 緊急車（只有停妥者可帶緊急優先）> 完全停止 tick 早者 > 在同 tick、同等級者中，沒有他車在其右側（頭向外積 > 1e-8，`HEADING_TOLERANCE`）者 > id；全部都有人在右側時取 id 最小。C++ `priority()` 的 0–3 等級編碼等價於前兩層，逐行對照一致。 | 排序；0.05 m、1e-8 | 無；寫死 | 停止 tick、頭向 | 文件未涵蓋 | M6；D37 | 待簽核（第 2 期盤點閘門） |
| C-133 | `corridor-taiwan-junction.mjs:7-9`、`:48-64`、`:185-197`、`:232-235` | 無號誌路口的讓路關係（C-29 的細節）。兩 movement 只有在出口車道相同，或任一方在 `conflict_movement_ids` 宣告對方時才算衝突。`priorityReason(我, 他)` 回傳我要讓他：（台灣）我方等級較低則讓（等級 = 標了主幹則 major=1 / minor=0，否則 = 進口車道數）；等級相同時，我轉彎、他直行則讓；再看頭向外積 > 1e-8：他在偏好側（右手規則為我的右側，日本為左側）則讓；頭向平行時，（台灣）我右轉、他左轉、出口相同則讓。即：**右轉者讓對向且同出口的左轉者**（C-29 寫成「對向右轉先於左轉」，字面不明確；此為程式實際方向）。`alwaysStop` = 讓的原因含 major_road 或 lane_count（必停，不論有無來車）。日本規則（`jp_article_36_equal`，左手）與新加坡規則（`sg_rule_11_uncontrolled`，右手）只用「偏好側來車」一層，且要求無標主幹、各進口車道數相同、全為不受控的直行 movement。阻擋者 = 優先 movement 的預測紀錄中到達時間 < `min_gap_s`（預設 3 s，嚴格小於）者，依到達時間再依 id 排序。 | 排序與門檻；3 s、35 m | 無；寫死預設 | 道路等級、車道數、轉向、頭向 | 文件未涵蓋 | M6；D37 | 待簽核（第 2 期盤點閘門） |
| C-134 | `corridor-taiwan-junction.mjs:16-32`、`:42-46`、`:213-218`、`:240-256`；C++ `traffic_control.cpp:75-100` | 壅塞交替（只限 `tw_article_102`）的啟動與放行。排隊判定：預測距離 ≤ `queue_distance_m`（預設 min(18, 前視)）且還在原進口車道上的車；速度 ≤ `max_queue_speed_mps`（預設 1）算「慢」。啟動 = 有兩個互相衝突的進口，各自「慢車數」≥ `min_queued_vehicles_per_approach`（預設 2，須 ≥ 2）；一旦啟動，只要有兩個衝突進口各至少 1 輛車排隊就維持（遲滯，不重新要求 2 輛）。路口不再啟用時，狀態與 `lastPass` 清空。放行排序：該進口上次放行 tick 小者（沒放行過 = −1，最優先）→ 距離近者 → 等待 tick 早者 → id。C++ 雙胞胎（`group_modes` 非 0 的分支）逐行對照一致。 | 門檻與排序；18 m、1 m/s、2 輛 | 無；寫死預設 | 排隊數、速度、上次放行 | 文件未涵蓋 | M6；D37 | 待簽核（第 2 期盤點閘門） |
| C-135 | `corridor-taiwan-junction.mjs:66-80`、`:239`、`:261-269`；C++ `traffic_control.cpp:101-145` | 無號誌路口的靜止循環打斷。靜止 = 距離 ≤ `lineTolerance` 0.05 m 且速度 ≤ 容差。對沒有啟動交替的群組，把靜止車依等待 tick、id 排序；某車的每個直接阻擋者都能沿「阻擋者的阻擋者」（只經過靜止車）回到它自己時，放行該車（`cycleBreak`），每群組每步最多一輛。阻擋者不在候選或不靜止則不放行。C++ 以反向邊搜尋做同一判定，逐行對照一致。 | 排序與圖判定；0.05 m | 無；寫死 | 靜止狀態、阻擋關係 | 文件未涵蓋 | M6、M13；D37、D51 | 待簽核（第 2 期盤點閘門） |
| C-136 | `corridor-single-lane.mjs:98-121`、`:130-134`、`:185-244`；C++ `traffic_control.cpp:148-192` | 單線路段放行（C-42 的細節與 C++ 雙胞胎）。使用中的一側繼續放行的條件：該側就緒、對側沒有優先回應車（緊急車）、且（對側沒人就緒，或 受控 且 本批已通過台數 < `max_convoy_vehicles`）；不受控（uncontrolled）路段不延長車隊。空閒且清空時間（`clearance_ticks`，預設 0）已過時：先看優先回應車 → 上坡優先方向就緒 → 不受控時依「就緒開始 tick」→「預計到達時間（earliestArrival）」→ 不是上次通行方向 → 受控時輪流（不是上次通行方向者優先）。就緒 = 距離（入口 − 退縮 − 車頭）在 [−1e-8, 前視 25 m] 且 `canApproach`。C++ 雙胞胎逐行對照一致。 | 排序與門檻；3 輛、25 m、0 tick | 無；寫死預設 | 就緒 tick、到達時間、上次通行 | `alternateOneWay`（K4 :137） | M11、M12；D47、D48 | 待簽核（第 2 期盤點閘門） |
| C-137 | `corridor-path-conflicts.mjs:6`、`:186-260`；C++ `traffic_control.cpp:262-308` | 路徑衝突的預測與優先（C-27 的細節與 C++ 雙胞胎）。距離與到達時間用車中心位置（不是車頭）：distance = max(0, 區域起點 − position)，位置已過起點 + 容差者不計；到達時間 > max(dt, 4 s)（`LOOKAHEAD_S`）者不計。對方已持有區域則不算就緒，但仍算「有需求」。就緒 = 能清空（`canClear`，出口距離 = 區域末端 − position）。兩側都有就緒者時：`first.eta < second.clear + dt` 且 `second.eta < first.clear + dt`（兩邊在對方清空前就到）才選優先方：`first.eta ≤ second.eta + dt` 選 0 否則 1。兩側都有需求時，沒能清空的車被標為受阻。`protectsPlacement`（:181-184，M5）：插入的車身與區域重疊（含容差）、車種受該衝突涵蓋時，該位置受保護。C++ 逐行對照一致。 | 門檻與排序；4 s、dt | 無；寫死 | 到達時間、能否清空 | 文件未涵蓋 | M6、M5；D36、D34 | 待簽核（第 2 期盤點閘門） |
| C-138 | `corridor-path-conflicts.mjs:203-212`、`:249-254`（JS 獨有，無 C++ 雙胞胎） | `braking_approach_priority` 選項：只對該路徑衝突啟用，速度 > 容差、區域未被占用、且 距離 < v²/(2·braking) − 容差（來不及停，braking 由呼叫端給）的車記為「已承諾」；若選出的優先方自己沒有已承諾者，而對側有已承諾者且能清空，改選對側。程式註解：對側已讓行者下一步可煞車，所以比較時不加反應步。 | 門檻；公式 | 場景提供旗標 | 速度、煞車、距離 | 文件未涵蓋 | M6；D36、D12 | 待簽核（第 2 期盤點閘門） |
| C-139 | `corridor-path-conflicts.mjs:197-202`、`:255-258`（JS 獨有，無 C++ 雙胞胎） | `receiving_approach_guard` 選項：距離 ≤ 停止視界 + 容差 且 車不能清空出口時，標為受阻（停在區域前）。停止視界 = nextSpeed·dt + nextSpeed²/(2·braking)；nextSpeed = max(v, min(cruise, v + a·dt))；braking 由呼叫端給（`brakingFor(agent, true)`）。 | 門檻；公式 | 場景提供旗標 | 速度、煞車、出口空間 | 文件未涵蓋 | M6、M13；D36、D51 | 待簽核（第 2 期盤點閘門） |

**JS 與 C++ 對照**（`traffic_control.cpp` 與原生占用打包，逐段對照 JS 實作）

| C++ 函式 | 位置 | JS 雙胞胎 | 對照結果 |
| --- | --- | --- | --- |
| `select_all_way_heads` | `traffic_control.cpp:11-73` | `corridor-all-way-stop.mjs:29-39` | 一致（等級編碼等價於非滾動 > 緊急車；tick、頭向外積、id 同序）。見 C-132。 |
| `select_unsignalized_releases` | `:75-146` | `corridor-taiwan-junction.mjs:208-271` | 一致（交替排序與循環打斷皆同）。見 C-134、C-135。 |
| `plan_single_lane_sections` | `:148-192` | `corridor-single-lane.mjs:98-121` | 一致（`preferred` 對 `lastServed` 的處理、就緒開始 tick、到達時間平手規則逐一核對）。見 C-136。 |
| `plan_zipper_merges` | `:194-241` | `corridor-merge-guard.mjs:366-380` | **有差異**：C++ 以逐筆比較的「目前最佳」選勝者，JS 用陣列排序；比較式相同，但容差 1e-6 s 不具遞移性，3 個以上近乎同時到達的進口可能得到不同勝者（程式註解 `:10` 已說明只假設兩個進口）。兩進口時一致。見 C-121。 |
| `prepare_path_conflict_forecast`、`select_path_conflict_entries` | `:262-308` | `corridor-path-conflicts.mjs:186-260` | 一致（優先選擇、受阻標記）。JS 獨有的 C-138、C-139 不在 C++。見 C-137。 |
| `predict_priority_approaches` | `:310-353` | `corridor-yield.mjs:73-106` | 一致（直行與環道分支、`canApproach`／`canContinue` 之後處理的順序等價）。見 C-112。 |
| `arrival_time` | `:250-258` | `corridor-yield.mjs:63-71`（`earliestArrival`） | 一致。見 C-111。 |
| 匯流打包（`longitudinal.cpp:348-399`） | `corridor-native-occupancy.mjs:291-302` | `corridor-merge-guard.mjs:427-477` | 一致。見 C-126。 |
| 衝突閘門與保留打包 | `corridor-native-occupancy.mjs:205-236` | `corridor-world.mjs:990-994`、`:1114-1116` | 一致。見 C-127、C-128。 |
| 起動保持（M3） | `corridor-native-occupancy.mjs:254`、`:308`、`:361`；C++ `longitudinal.cpp:381-383` | `corridor-world.mjs:1441`、`:1476`、`:1497`（批次）；`:1679`（逐車路徑） | 一致。`planStart`（`corridor-queue-start.mjs:48-70`、`:169-174`）只讀該車步前的速度、等待原因、`agent.queueStart`、當 tick 的號誌與 `queueStartStates`（步前計算），不讀同一步其他車的結果；批次對每輛車先呼叫，逐車路徑在 `nextSpeed > 容差` 後才呼叫，結果相同，只有呼叫次數不同。C++ `start_held` = `HoldStart` 且 `next_speed > 容差`，與 JS 的條件相同；保持時位置取 `held_position`、速度 0。見 C-15a、C-15b。 |
| 前車時距的哨兵值（M4） | `corridor-native-occupancy.mjs:1478` 傳 `?? 0`；C++ `longitudinal.cpp:236`、`:263` 以 `headway == 0` 判斷 | `corridor-world.mjs:1559`、`:1614-1615`、`:1666` 以 `leaderHeadway !== null` 判斷 | 一致：`leader_headway_s`、駕駛的 `following_headway_s`、低速時距都經驗證須 ≥ 步長（`corridor-world.mjs:136-139`、`corridor-driver-profiles.mjs:8`、`corridor-leader-braking.mjs:29`），所以有效的時距不會是 0；null（沒選 leader-braking）對應 0，兩邊都不找移動前車。見 C-03。 |
| 道路占用查詢（M4、M5） | `corridor-native-occupancy.mjs:116-166`（`nativeRoadClearance`、`nativeRoadAdmissionBlocked`） | `corridor-world.mjs:582-605`（`roomAhead`）、`:615-626`（`hasAdmissionSpace`） | **未對照演算法本體**：查詢窗口一致（前方 `front` 到 `front + 視界 + gap`；插入 `max(0, rear − gap)` 到 `front + gap`），但 C++ 的查詢本體（`nearestRoadRoute`、`roadRouteAdmissionBlocked`）不在 `traffic_control.cpp`，本次沒有讀。 |
| 批次投影的提交順序 | `corridor-native-occupancy.mjs:404-457` | `corridor-world.mjs:517-541`（`occupy`）、`:559-574`（`initialOccupancyBatch`） | 只涵蓋提交順序：依 agent 陣列順序提交（註解「keeps priority」），屬 C-32；足跡的幾何同 C-131。沒有執行比對。 |
| 掃掠區間鏡射 | `corridor-native-occupancy.mjs:340-353` | `corridor-world.mjs:493-541` | 對可進批次的車一致；批次排除路線經過緊急通道管理車道、接縫鑽縫車道的車，以及行經鑽縫車道的機車（`corridor-world.mjs:1525-1534`）。是依程式閱讀的推論，沒有另外執行。見 C-131。 |

**既有列的確認與更正**（本閘門讀到的程式與既有列比對）
- 確認，內容與程式一致（不需更正）：C-10、C-12、C-21、C-22、C-23、C-24、C-27、C-30、C-32、C-42、C-45、C-55、C-61、C-62，以及 C-01、C-03、C-04、C-05、C-15a、C-15b、C-60 在原生批次打包的欄位（`corridor-native-occupancy.mjs:305-308`）。共 21 列。
- 確認但需補充或更正（以下三列，共 3 列）：C-08、C-25、C-29。
- C-08：開放燈態清單沒有寫出 `unknown` 是關閉；見 C-104。
- C-25：「提名順序 … → id」只在 `alternate_when_waiting` 與拉鍊排序成立，提名本身沒有 id 平手規則（C-117）；「WAITING_RIVAL 3 m／2 m/s」屬於 `approach_following` 的 `alternate_when_waiting`，不屬於拉鍊（C-118）；「前視 4 s」只用在擁有者清空預報（C-122）。
- C-29：「對向右轉先於左轉」的方向，程式是右轉者讓同出口的對向左轉者（C-133）。
- C-24：常數 14 m、1.5 s 確認；觸發條件見 C-102。

### 2.22 AV 埠 P2 多尺度控制（待簽核）

這一節記 AV 埠 P2（計畫 `docs/superpowers/plans/2026-11-27-av-port-p2.md`）新增的控制。編號 C-150～C-169 專供 P2 使用（裁定 P2-R2）。欄位同 §2.21。

- D1a（`speed_caps`、`lane_change_requests` 可送進可遷移的外部車流世界）不新增規則：速度上限照同步邊界的方式以煞車能力限制（`Math.max(minSpeed, requested)`，`corridor-world.mjs:1460-1467`、`:1623`），換道請求在沒有換道區的可遷移世界一律回報 `deferred`／`unavailable_zone`。
- D1b（`physics` 可送進同一類世界）只收障礙類子鍵：`disabled`、`moving`、`objects`、`cleared`、`cleared_objects`（裁定 T0-R4，`corridor-world.mjs:2479-2484`）。這些子鍵沿用既有的物理端回報規則（`docs/disabled-vehicle-feed.md`），不新增規則。其他子鍵（`returned`、`road_incidents`、`surface_patches`、`contacts`、`vehicle_faults`、行人相關等，以及任何未列的鍵）一律拒絕，該步不變，錯誤訊息指明歸 AV P3／D2。外部車流世界的事故車與物件投影改為第一筆 `physics` 才建立（`corridor-world.mjs:270-281`，裁定 T0-R1），不改變任何現有場景的行為。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO | 歸屬 | 狀態 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-150 | `corridor-world.mjs:2017`（`checkpointFlow()`）、`:2076`（`checkpointExactFlow()`）、`:2090`（`hasPhysicalActors()`）；子鍵限制 `:2479-2484` | 車流檢查點拒絕物理端接管中的參與者。外部車流世界的 `physics` 只收 `disabled`、`moving`、`objects`、`cleared`、`cleared_objects`（裁定 T0-R4），這些子鍵產生的狀態都在 `#physicalActors` 裡；路面、道路事故等其他物理狀態在這類世界無法送入，所以不會被檢查點默默丟掉。可遷移世界只要還有任何物理端參與者（事故車、移動中的接管車、路面物件），`checkpointFlow()` 與 `checkpointExactFlow()` 就丟出 `Corridor flow checkpoint requires no physical actors`，不再默默丟掉它們。判斷式與唯讀的 `hasPhysicalActors()` 相同，供混合世界延後換窗。檢查放在既有的 `supportsMigration` 檢查之後，既有的錯誤訊息與順序不變。防呆，不改變行為：在 D1b 之前，可遷移世界不可能有物理端參與者。帶物理參與者的遷移是 P3 的 D2。 | 門檻（有或無）；無參數 | 無 | 物理端參與者數 | 文件未涵蓋 | AV P2；D1b（裁定 P2-R1） | 待簽核（防呆，不改變行為） |
| C-151 | `exploration-ego.mjs:44`（`demandSourceSection()`）；使用處 `exploration-corridor.mjs:742`（`step`）；波次公式 `exploration-ego.mjs:10`（`createWaveDemand()`，即原 `exploration-corridor.mjs:157-162`） | 自車模式（AV 埠 P2）的 F10 波次車流從哪個路段進入。波次公式不變：每 750 tick 12 趟、三分之二是汽車，`request_tick` 與 `desired_mps` 同原式，波次 0 … ceil(時限 / 750) − 1，約 576 veh/h；每個波次在請求 tick 的前一個波次才產生（計畫 R11、R12）。卸載關（`unload: false`）時沿用現行的固定來源 `sections[0]`，T2 的兩組用這個，所以在同一條車道注入。卸載開（預設）時改用緊鄰窗口的上游中觀路段 `window.upstream.at(-1)`，取請求 tick 當下的窗口。不用 `sections[0]`，因為它是下一個要卸載的區塊，幾乎每一趟都會被刪掉。理由與依賴：插在窗口旁的趟次，通常在窗口再移動一次之後才離開該路段，於是進入下一個中觀路段，而不是微觀。中觀以 `MESO_SPEED_MPS` 13 m/s 移動，窗口以自車的速度移動，所以只有自車的平均速度低於 13 m/s 時，趟次才追得上窗口。速度相同時，每個區塊的競賽是平手，由 `travel_ticks` 的 `ceil` 與步進順序決定；每次換窗都重來，直到某一次輸掉而被刪除。R3 讓受前車限制（低於 13 m/s）的自車較常見，但 13 m/s 的自由自車也可能出現。Task 5 量測無阻擋自車的最壞情況卸載比例；使用者 2026-11-30 決定：接受在自車後方卸載；閘門改為「被卸載的趟次從未在自車前方」，卸載比例只回報（計畫 dd4008f；裁定 P2-T8a 把原 P2-T5a 的 todo 改成這個斷言）。Task 8 Step 4a（2da22e3、b956f5c）：100 km 卸載 96.48%，沒有任何被卸載的趟次曾在自車前方。M4 與 T5 的紀錄帶 `depends_on: ["C-151"]`。Task 3 時卸載本身（R9，C-153）還沒做，這一列只決定來源位置。Task 5 量測（種子 47，選項 (a)）：25 km 無阻擋自車（進入 tick 1，平均 12.98 m/s，100 m 內沒有微觀前車）卸載 285/312 = 0.914；25 km 名目（進入 tick 800）卸載 301/348 = 0.865；兩者都遠高於 Task 8 的 25%。趟次是在上游中觀裡流失的，還沒到窗口：名目被卸載的 301 趟中有 296 趟、無阻擋的 285 趟中有 275 趟從未進入微觀。13 m/s 的自由自車時，就是上面的中觀對窗口速度競賽；自車較慢時競賽會贏，但比例仍高（審查與 Task 5 修正輪量測，進入 tick 1：12 m/s 0.902、11 m/s 0.812、10 m/s 0.809，其中被卸載而曾進入微觀的只有 6、0、2 趟）——自車後方的車隊把微觀填滿（最多 39–46 輛），入口（`INLET_PENDING_LIMIT`）節流中觀到微觀的交接，中觀的積壓被卸載。單一車道不能超車，是這個流失避不開的原因：自車生成後請求的趟次全在自車後方，在終點前唯一的出口就是卸載（名目 25 km 只完成 2 趟，都在自車前方）。所有量測中沒有任何被卸載的趟次曾在自車前方，也沒有趟次在請求後的第一次換窗就被卸載，所以來源沒有餵給下一個要卸載的區塊（Task 5 修正輪的測試固定了前一點）。(b) 跳過競賽但仍受入口節流，推論比例仍高（未量測）；(d) 未建、未量測。 | 來源位置的選擇。選項：(a) 現行：窗口相鄰的中觀來源；(b) 在窗口第一條車道當地到達（既有的 `localArrivals` 路徑），在自車後方直接進入微觀，沒有競賽；(c) 固定來源，只卸載最後一趟之後的區塊；(d)（Task 5 提案，未建、未量測）注入在窗口前方的下游中觀，趟次在自車前方，能到達終點 | 速率是合成試驗的（`docs/exploration-corridor.md:37`），不是實測，標為合成；13 m/s 是合成的中觀速度（`docs/exploration-corridor.md:5`） | `unload`、請求 tick 當下的窗口、自車平均速度（相對 13 m/s） | 文件未涵蓋 | AV P2；R11（計畫） | 已決定：(a)（使用者 2026-11-30，接受後方卸載） |
| C-152 | `exploration-ego.mjs:60`（`egoOverrunCheck()`）；邊距 `exploration-ego.mjs:66`（`windowMargins()`）；使用處 `exploration-corridor.mjs:509`（`#checkOverrun()`，在 `step` 開頭 `:692` 呼叫）；錯誤類別 `exploration-corridor.mjs:26`（`EgoWindowOverrun`）；交接條件 `corridor-world.mjs:3062-3063`（`boundaryExit`） | 自車模式（AV 埠 P2）自車永不降到中觀（spec §7.1）。微觀核心在車頭到達路線終點時把車交給下游中觀（`boundaryExit`：`next.position + agent.profile.length / 2 >= next.route.length - TOLERANCE`）。每一步開頭、任何中觀或微觀呼叫之前，用上一步觀測到的自車位置量 `exit_margin_m`，即自車車頭（中心 + 車長 / 2）沿主線到窗口出口的距離；若小於 2 × max(巡航速度, 目前速度) × 步長，`step` 丟出 `EgoWindowOverrun`（帶 `tick`、`front_margin_m`），tick 與世界都不變，回合結束（之後的 `step` 一律拒絕，直到 reset；port 對應為 `engine_error`）。目前的行為：結束回合。正常情況下窗口跟著自車移動（R4），不會觸發；會觸發的是跟隨被延後太久（跨接縫的車讓換窗一直延後）或 `followWindow: false`。Task 5 加了延伸前方（R8），自車不會再開到最後載入的區塊；也加了 C-154，讓窗口入口的待進入列不會讓換窗一直延後（種子 47 的 10 km 沒有 C-154 時在 tick 4920 觸發）。取代 Task 3 在步進之後才檢查的防呆（那時中觀與微觀都已步進）。檢查在換窗之前、量的是目前的窗口，所以在溢出那一步仍待處理（被延後）的跟隨請求救不了這一回合，即使它在同一步本來會成功；Task 8 要報告任何發生時仍有待處理請求的 `EgoWindowOverrun`。物理驅動的自車（Task 9，D1b）只回報姿態，沒有車道內的 `s_m`：混合世界把姿態投影到窗口主線車道上最近的點（三維，弧長與車道的 `length_m` 一致；平手時取較後面的車道，`exploration-corridor.mjs` 的 `nearestStation()`）來定位自車，核心回報的 `lane_id` 仍須是窗口車道。這個定位餵給 `goal_reached` 與上面的 `exit_margin_m`、`rear_margin_m`、`front_margin_m`，所以也屬於這一列待簽核的部分（幾何，不是駕駛規則；測試以核心自己的 `route_s_m` 在 1e-6 內核對）。 | 門檻。參數：2 個 tick 的行程（假設，計畫 R6），步長 0.1 s；速度取 max(巡航, 目前)，因為物理端驅動的自車可能超過巡航速度。選項：(a) 現行：結束回合；(b) 在窗口出口用 `receiving_slots` 把自車擋住，等窗口移動（這是新的駕駛規則，未建） | 2 個 tick 為假設，無出處；13 m/s 巡航是合成的中觀速度（`docs/exploration-corridor.md:5`，R3） | 自車到窗口出口的距離、巡航速度、目前速度、`followWindow`、跟隨是否被延後 | 文件未涵蓋 | AV P2；R6（計畫） | 待簽核（使用者在結束回合與擋在出口之間決定） |
| C-153 | `exploration-ego.mjs:86`（`unloadPolicy()`）；使用處 `exploration-corridor.mjs:720`（`step`，換窗成功之後），卸載本身 `:606`（`#unload()`） | 自車模式（AV 埠 P2）卸載自車後方的區塊（spec §7.2 第 5 項、Q3；計畫 R9、R12）。換窗成功的同一步，若窗口後方的中觀區塊多於 `upstreamChunks` 塊，最舊的區塊被卸載：用剩下的區塊重新 `buildLayout`，這些區塊的路段、地圖車道與路段資訊因此移除；上游中觀從它的檢查點去掉這些路段後重建（`meso-network.mjs` 不改）。排在被卸載路段裡、或在那裡等待進入的趟次離開模型，計入 `unloaded`，並從 `#byId` 刪除；發出一個 `network_unload` 事件（`removed_indexes`、`removed_agent_ids`、`scene_revision`）。守恆式加上 `unloaded`。`unload: false` 時不卸載（T5 對照與 T2 用），若載入範圍 `upstreamChunks + routeChunks + aheadChunks + mesoAheadChunks` 超過 `EXTENSION_CHUNK_LIMIT`（256），reset 時拒絕。移除趟次是模型邊界的決定。Task 5 量測（種子 47）：10 km、封閉開，144 趟中卸載 91 趟；25 km 名目（進入 tick 800）卸載 301/348 = 0.865；25 km 無阻擋自車（進入 tick 1）卸載 285/312 = 0.914。被卸載的趟次幾乎都在上游中觀裡流失、從未進入微觀（名目 296/301，無阻擋 285 趟中 275 趟）：13 m/s 時是中觀對窗口的速度競賽，自車較慢時是自車後方的車隊讓入口節流中觀到微觀的交接（見 C-151 的速度量測）。單一車道不能超車，所以避不開：自車後方的趟次在終點前唯一的出口就是卸載。沒有被卸載的趟次曾在自車前方（測試固定）。計畫假設的 0.25 合理性上限因此不成立。使用者 2026-11-30 決定：接受在自車後方卸載；閘門改為「被卸載的趟次從未在自車前方」，卸載比例只回報（計畫 dd4008f；裁定 P2-T8a 把原 P2-T5a 的 todo 改成這個斷言）。Task 8 Step 4a（2da22e3、b956f5c）：100 km 卸載 96.48%，沒有任何被卸載的趟次曾在自車前方。卸載與遷移：同一步換窗把超過容量的微觀車隊搬進中觀時，卸載重建要用 `migrated: true`（測試固定）。M4、T4、T5 的紀錄帶 `depends_on: ["C-153"]`。 | 門檻與選擇。參數：`upstreamChunks` 2（假設，計畫 R2）。選項：(a) 現行：卸載並刪除趟次；(b) `unload: false`：不卸載，路線最多約 250 塊（約 100 km）；(c) 被卸載的路段清空後才卸載（後方車流不斷時，載入範圍不受限） | `upstreamChunks` 2 為假設，無出處 | `unload`、`upstreamChunks`、換窗、自車後方的趟次數、注入位置（C-151） | 文件未涵蓋 | AV P2；R9（計畫） | 已決定：(a)（使用者 2026-11-30，接受後方卸載；> 25% 停止條件改為從未在自車前方的斷言） |
| C-154 | `exploration-ego.mjs:96`（`followInletHold()`）；使用處 `exploration-corridor.mjs:764`（`step`，上游中觀的 `outlet_capacity`），計數 `:560`（`#countHold()`）；它解開的拒絕在 `exploration-window.mjs:83`（窗口入口有待進入的列時，`repartitionWindow` 不換窗） | 自車模式（AV 埠 P2）換窗延後時暫停中觀到微觀的交接。跟隨請求因接縫被佔用（`seam_occupied`）而在這一步延後時，上游中觀這一步不交任何趟次給微觀（`outlet_capacity` 0），窗口入口的待進入列因此排空，之後的重試才會成功。spec §7.1 規定跨接縫或交接中的車讓窗口留在原位、之後重試；但中觀一直往一列車隊供車時，入口的待進入列永遠不空（`repartitionWindow` 不搬動它們），重試一直失敗，自車開到窗口出口而觸發 C-152。種子 47、10 km：沒有這條時，換窗從 tick 4260 起一直延後（入口有 4 列待進入），tick 4920 溢出；有這條時每次延後 1–21 tick，自車到達終點。只影響延後的 tick，沒有延後時行為不變；`would_strand_ego`（R5）的延後不暫停；非自車模式不變。暫停適用於所有 `seam_occupied` 延後，不只它要解開的入口拒絕：出口接縫的交接與跨接縫的車也回報 `seam_occupied`，這些情況暫停沒有幫助，只會延遲趟次（`repartitionWindow` 不回報拒絕原因，所以刻意選了較寬的暫停）。暫停的 tick 記在 `exploration.seam_hold`（`count` 段數、`max_ticks` 最長一段、`total_ticks` 合計；裁定 P2-T5c）。種子 47、10 km：12 段、最長 21 tick。Task 8 計畫修正（裁定 P2-T5c）：Step 4a 與 M4 一起報告暫停 tick 與延後 tick；停止回報條件改為最長暫停 > 300 或最長延後 > 300；並加一個關閉 C-154 的對照，預期以 `EgoWindowOverrun` 結束，讓 Step 4a 要揭露的車隊問題仍看得到。 | 門檻（有或無）；無參數。選項：(a) 現行：延後時暫停交接；(b) 換窗時把入口的待進入列搬回中觀（同匯流支線的做法，要改 `repartitionWindow`）；(c) 不處理，讓 C-152 結束回合；(d) 較窄的暫停：只在 `repartitionWindow` 因入口待進入列拒絕（`exploration-window.mjs:83`）時暫停，需要它回報原因或在本地預先檢查 | 無出處（Task 5 為了讓重試能成功而加） | 跟隨請求是否延後與原因、窗口入口的待進入列 | 文件未涵蓋 | AV P2；R4（計畫）；提議裁定 P2-T5b | 待簽核（使用者在四個選項間決定；Task 8 依裁定 P2-T5c 報告暫停 tick） |

### 2.23 G26 實作時發現的規則（S-56～S-65 已簽核；S-66～S-77 待簽核）

G26 實作（計畫 `docs/superpowers/plans/2026-11-26-g26-lateral-kinematics.md`）修改函式之前逐行讀過整個函式，下列規則沒有任何 S 列涵蓋。這裡只記錄，不改、不刪、也不決定。使用者 2026-11-26 簽核：S-56～S-64 照 D23 維持確定性；S-65 的轉彎拒絕照 P25 核准（實作時只改了計數器名稱，行為不變）；S-66～S-77 待使用者簽核。行號照 BASE 3163969 的 `studio/sandbox/engine.js`。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-56 | `engine.js:885-893` | 生成位置：車身中心放在路線 s = 抽到的車身長／2 + 0.5（車尾在路線起點後 0.5 m；用的是乘上 ±3% 亂數之前的車身長），初始 dTarget = d、vd = 0。入場空間與速度是 S-13、S-14 | 常數 0.5 m | 無；寫死；D23（2026-11-26 簽核） | 車身長 | — |
| S-57 | `engine.js:1489-1500` | 繞行中的低速前挪：swerve 或 filter、主要限制是 queue、v < 1.5 m/s、\|dTarget − d\| > 0.03 時，前方真正的空間（queue 間距加保留量，指揮停止也算）> 0.6 + v²/(2·bMax) 就把加速度提到至少 0.5 m/s²，否則設 shuffle。G26 設計 §4.2 列出但沒有 S 列 | 門檻與公式；1.5、0.03、0.6、0.5 | 無；寫死；D23（2026-11-26 簽核） | 速度、bMax、間距 | — |
| S-58 | `engine.js:1501-1505` | 停著無法橫移時往前滾：非倒車、v < 0.4 m/s、\|dTarget − d\| > 0.25，且所有限制的最小間距 > 1.5 m 時，加速度至少 0.4 m/s² | 門檻；0.4、0.25、1.5、0.4 | 無；寫死；D23（2026-11-26 簽核） | 速度、間距 | — |
| S-59 | `engine.js:1529-1532` | 側移的安全層與對峙微移：\|dTarget − d\| > 0.05 且 `lateralClear` 不通過時，dTarget 改成目前位置（保持）；v < 0.5、主要限制是 oncoming、dTarget < d − 0.1 時設 shuffle（往自己這側微移）。`lateralClear` 的餘裕本身是 S-51 | 門檻；0.05、0.5、0.1 | 無；寫死；D23（2026-11-26 簽核） | 速度、限制原因 | — |
| S-60 | `engine.js:2512-2517` | 縱向積分的捨入與停止計時：\|v\| < 1e-3 m/s 視為 0；\|v\| < 0.3 m/s 時 `stoppedFor` 累加（S-42 等規則讀它） | 門檻；1e-3、0.3 | 無；寫死；D23（2026-11-26 簽核） | 速度 | — |
| S-61 | `engine.js:2540-2544` | 煞車痕：有 physics 且加速度 < −4 m/s²（或前一步已在打滑）時交給 `brakingMarks`（減速度 ≥ 0.85·μg 且速度 ≥ 3 m/s 才畫，`physics/traffic.js:129-137`） | 門檻；−4、0.85、3 | 無；寫死；D23（2026-11-26 簽核） | 加速度、μ、速度 | — |
| S-62 | `engine.js:2545-2548` | 機車傾角輸出：lean = −atan(v·車頭角速率/g)，夾 ±0.6 rad，一階濾波 min(1, 6·DT)。G26-D18 的 φ_max 0.6 [假設] 就是這個夾限 | 公式；0.6 rad、6 /s | 無；寫死；D23（2026-11-26 簽核） | 速度、角速率 | — |
| S-63 | `engine.js:2107-2166` | `continueManeuver` 中 S-30／S-54 沒寫到的規則：回位沒有保持且 v < 0.5 時設 shuffle；放棄計時只在 v < 0.3、等候原因不是 signal／stop_sign／crosswalk／yield／box、且不是 filter 時累加；車尾超過 clearS + 1.5 m 才算通過；借道放棄的對向帶是 target + w/2 + 0.5 | 門檻；0.5、0.3、1.5、0.5 | 無；寫死；D23（2026-11-26 簽核） | 速度、等候原因 | — |
| S-64 | `engine.js:2169-2299` | `resolveMeeting` 中 S-34／S-35 沒寫到的規則：靠右的目標 = 右緣 + w/2 + 0.15；讓車者倒車到 s ≤ 讓車點 + 0.3，停在讓車點 − 0.2，離讓車點 < 1.5 m 才移到讓車點的右緣；讓車點有路肩擴寬 > 0.3 m 時角色是 pull_over；通過者等讓車者「停妥」（\|v\| < 0.3 且（\|d − dTarget\| < 0.35 或停 > 2 s））才通過（14 m 與上限 3／5 見 S-35）；對向車的車尾到了本車車尾之後 0.5 m（ds + 半長 < −L/2 − 0.5，`:2264`；程式註解寫「越過車頭」，但式子比的是車尾）時會車結束；寬處搜尋每 1 m，車身前後各 0.5 m 每 1 m 檢查寬度 | 門檻；0.15、0.3、0.2、1.5、0.3、0.35、2 s、0.5 m（會車結束）、1 m、0.5 m | 無；寫死；D23（2026-11-26 簽核） | 寬度、速度 | — |
| S-65 | `kinematics.js` `lateralBands`（G26 計畫 P25 第 3 部分，Task 8 實作；旗標開啟時） | 側移的前向預測到了步數上限仍未穩定（`settled: false`），而路段不是直的（`isStraightWindow` 不成立）時，這一步拒絕這次側移並計數（`kinDiag.capRefusals`；`kinDiag.predictionCaps` 計的是預測到上限的次數）；只在至少一個候選物件通過 `lateralPrefilter` 時才拒絕。直路則改用 `headingReach` 的證明帶 [lo − S, hi + S]，不拒絕 | 規則；步數上限 stepsMax（計畫 I5 的推導式） | 無；計畫裁定；P25（2026-11-26 簽核；計數器改名，行為不變） | 路段曲直、預測步數 | — |
| S-66 | `engine.js:1831-1843` | `lateralClear` 中 S-51 沒寫到的規則：只查車輛（行人不算）；只查目標側（離開側不查，G26-D22）；已在本車側向範圍內（\|item.d − d\| < halfLat + w/2）且前後淨距 > 0.1 m 的物件當成縱向問題，不算側向阻擋 | 門檻；0.1 m | 無；寫死；待簽核 | 位置 | — |
| S-67 | `engine.js:1913-1940` | `passOption` 的本車道邊界與障礙群組（S-29 沒寫到的部分）：右緣餘裕 +0.1（分道時 −0.45 見 S-29）；左緣餘裕 −0.05；右側借道要有同向右鄰車道；紅燈排隊時右緣是車道半寬；群組只收阻擋物（排隊車不起群組），不收對向與橫向，縱向不早於阻擋物 2 m、側向在群組 ± (w + 0.6) 內 | 門檻；0.1、0.05、2、0.6 | 無；寫死；待簽核 | 車種、車道配置 | — |
| S-68 | `engine.js:1966-2015` | `passOption` 的選項排序與死路：機車先選不借道、再選側移最小的；其他車依序取本道左、機車右側鑽縫、借左、借右的第一個可行者。死路：passEnd + 80 m 內、目標走廊 ± (w/2 + 0.3) 內有同向阻擋物，就不選這條線，除非 `passableAhead`（機車：相距 L + 4 內的阻擋物併成一組，在 [右緣, 左緣] 內任何地方留得出 2·(clearance + w/2) 的縫） | 門檻；80 m、0.3 | 無；寫死；待簽核 | 車種 | — |
| S-69 | `engine.js:2019-2084` | `passOption` 逐物件的安全判斷（S-29、S-33 沒寫到的部分）：正後方自己的跟車（側向重疊、縱向淨距 > −0.2）不算；「並排」窗是車頭前 4 m 到車尾後 0（對方 \|vAlong\| > 1 時 2 m）；借道時對向只看側向在 high + 1.5 內且在前方的；對向加速中（acc > 0.2）用 min(v0, \|vAlong\| + acc·t/2)；加速時間用 max(0.5, a)；側向爬行只在 v < 2 且距阻擋物 < 4 m；橫向來車在 [−L/2, passEnd] 內就拒絕；同向前車：間距 < passEnd 且比通過速度慢 1 m/s 以上，或間距 < 2 m 就拒絕；同向後車：間距 < （對方 vAlong > 0.5 時 3，否則 0.5）+ 2·max(0, 對方 vAlong − v) 就拒絕；前方可通過的阻擋物略過 | 門檻；0.2、4、2、1、1.5、0.2、0.5、2、4、1、2、3、0.5、0.5、2 | 無；寫死；待簽核 | 速度、方向 | — |
| S-70 | `engine.js:2111-2118`、`:2138-2143` | `continueManeuver` 回位的窗（S-54 沒寫到的部分）：回位帶不看對向與行人，後窗是車尾後 1.5 m；通過後開始回位前，home 走廊 ± (w/2 + 0.25) 內、\|ds\| < 對方半長 + L/2 + 2 的同向物件（肇因者除外）要淨空 | 門檻；1.5、2 m | 無；寫死；待簽核 | 位置 | — |
| S-71 | `engine.js:1166-1196` | `decide` 前車迴圈中 S-52／S-53 沒寫到的規則：前後淨距 < −(2·對方半長 + L) 的物件略過，後方（ds ≤ 0）淨距 < −0.5 的也略過；對向物件在繞行範圍 [min(d, 目標) − 走廊, max(d, 目標) + 走廊] 內也算擋路；橫向來者：抵達時間 max(0, 間距)/max(v, 1) < 3 s 才看，側向位置預測到 min(抵達, 3) s，朝本車移動（(對方 d − d)·vLat < −0.01）時加 0.3 m，否則 0.05 m；被警察攔住的對向或橫向者，若 probeClear 在 max(2.5, v²/(2b) + 1) m 內淨空就不等（[假設]，G19 Task 11） | 門檻；0.5、3 s、1 m/s、0.01、0.3、0.05、2.5、1 m | 無；寫死；待簽核 | 速度、方向 | — |
| S-72 | `engine.js:1127-1133` | `probeClear`：沿路線每 0.5 m 取樣本車車身（偏移 d 不變、車頭沿路線切線），外加 pad（預設 0.4 m，S-17 的 2.5 m 與 0.4 是呼叫端的值）與對方做分離軸檢查 | 取樣；0.5 m、pad 0.4 | 無；寫死；待簽核 | — | — |
| S-73 | `kinematics.js` `lateralPrefilter`、`lateralBands` 的逐物件判斷（G26 Task 8；旗標開啟時） | 側移的 I5 可達框（橫向 [min(lo, 目標 − W/2) − S, max(hi, 目標 + W/2) + S]，縱向 [sLo − S, sHi + S]，S = `headingReach`）外的物件，只用常數餘裕的邊（S-51 的 0.2／0.25），不讀預測的幾何邊；框只在直路窗（`isStraightWindow`）成立，彎路上每個物件都算可達 | 規則；S 的推導式（計畫 N1） | 無；實作選擇；待簽核 | 位置、路段曲直 | — |
| S-74 | `engine.js` `kinLateralClear`（G26 Task 8；旗標開啟時） | `lateralClear` 的前方窗：只對可達的物件，前窗加上 max(側移預測的前進量, 保持漂移預測的前進量)（後輪軸 s 的前進） | 規則；無新常數 | 無；實作選擇；待簽核 | 速度、預測 | — |
| S-75 | `kinematics.js` `sweepAhead`、`probeSweep`（G26 計畫 P30、P20、P29；旗標開啟時） | 前方掃掠的取樣：車身之間後輪軸行程 ≤ 0.5 m；每步行程上限 b = \|v\|·√(1 + ratio²)·dt′，dt′ = dt/⌈\|v\|·√(1 + ratio²)·dt/0.5⌉（約 9 m/s 以上 dt′ < dt）；步數上限 4·⌈ahead/(\|v\|·dt′)⌉ + 16；速度取 v_lo = max(\|v\|, minV) 與 v_hi = max(v_lo, min(v0, √(側向加速度/κ)))（κ 為探測段每 0.5 m 取樣的最大曲率，無 physics 時側向加速度 2.6）兩者的聯集；每個 tick 快取 | 取樣；0.5 m、4、16、2.6 | 無；計畫裁定（P20、P29、P30）；待簽核 | 速度、曲率 | — |
| S-76 | `kinematics.js` `predictLateral` 的停止條件（G26 計畫 P19、P28、P31；旗標開啟時） | 側移前向預測的「已穩定」：殘差 \|e − 目標\| + max(F, o_r)·\|sin θe\| + (W/2)(1 − cos θe) ≤ 到目前為止最大的 δ_step（P28 用 ≤），而且曲率與側向速率也已穩定（P31）：\|κ − κ_ff\| ≤ dt·δ̇_max/ℓ（κ_ff 為 kinStep 的前饋曲率，直路為 0），\|vd\| ≤ ramp·dt（S-31 的 1.6 m/s²）；兩個容許值都是「下一步的限制器就能消掉」的一步量。後輪軸到路徑兩端也算停止 | 門檻；dt·δ̇_max/ℓ、ramp·dt | 無；計畫裁定（P31）；待簽核 | 曲率、側向速率 | — |
| S-77 | `kinematics.js` `kinStep` 步驟 5（G26 計畫 P34；旗標開啟時） | D16 回正（滿舵反打）在「已穩定」的狀態下不觸發：P19 殘差 ≤ 此速度下的 P9 δ（`stepToleranceMax(max(\|v\|, minV))`），且 \|κ − κ_ff\| ≤ dt·δ̇_max/ℓ、\|vd\| ≤ ramp·dt（S-76 的 P31 容許值）。避免已收斂的車身被踢一下（約 1°、0.3 m/s 橫向） | 規則；無新常數 | 無；計畫裁定（P34）；待簽核 | 殘差、曲率、側向速率 | — |

### 2.24 G27 第 1b 期盤點閘門新增

G27 第 1b 期（計畫 `docs/superpowers/plans/2026-11-26-g27-phase1b-engine-integration.md` Task 0）修改函式之前，逐行讀完要改的每個函式，下列沙盒規則沒有任何 S 列涵蓋。讀的範圍見第 8 節與 `docs/superpowers/research/2026-11-26-g27-p1b-results/inventory-gate.md`。研究核心的新規則是 §2.19 的 C-83～C-92。

- 這裡只記錄，不改、不刪，也不決定。全部待使用者簽核。
- 行號照 e202746（G26 合併後的 main）。既有列寫的 `engine.js` 行號不是 e202746 的位置：S-01～S-50 的是 G26 之前的，G26 列（例如 S-71、S-72）的也不同。目前的位置見 `inventory-gate.md`。
- 欄位同 §2.23。G26 的 S-56～S-77 已涵蓋的部分不重複，只引用。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO |
| --- | --- | --- | --- | --- | --- | --- |
| S-78 | `engine.js:1091-1094`（`perceptionRadius`）；`decide` 的 `:1203-1205`、`:1376` | 感知半徑。一般是 min(170, 45 + 6.5·\|v\|) m。會車中、借道中，或本車道有對向車道且 leftBorrow − right < 7.5 m（窄的雙向路）時用 170 m。決定繞行時若半徑 < 170 m，就以 170 m 重新觀察一次；`observeNeighbors` 再跑一遍，感知雜訊也再抽一次（S-79） | 公式；170、45、6.5、7.5 | 無；寫死；待簽核 | 速度、道路寬度 | — |
| S-79 | `engine.js:1096-1132`（`observeNeighbors`） | 鄰車的篩選，以及感知雜訊作用在哪些量上。以格網取半徑內的物件，略過距離 > 半徑 + 10 m 的。投影到本車路線的 [s − 40, s + 半徑 + 10] 上，側向 \|d\| > 14 m 或高差 > 3 m 的略過。位置與速度先經過反應延遲（S-45，`perceived`）。方向分類：行人一律算橫向；非靜止、非障礙物，且相對航向在 (0.9, 2.25) rad 之間的算橫向；≥ 2.25 rad 算對向；其餘算同向。感知雜訊（S-44）對每個通過上述篩選的物件抽一次，只乘在縱向的 s 與 ds 上；側向 d、vAlong、vLat 與半長、半寬都不加雜訊 | 門檻；10、40、14、3 m，0.9、2.25 rad | 無；寫死；待簽核 | 距離、高差、相對航向 | — |
| S-80 | `engine.js:285-293`、`:329-330`、`:553`、`:836-888`、`:931`、`:936`、`:945`、`:980-984`、`:1117`、`:1577-1578`；`profiles.js:36-53` | 主串流 `rng` 的抽取順序與條件。第 4 節列了用途，沒有列順序。建構時先把 `rng` 交給 `definition.create(settings, rng)`（`sceneScenario` 不抽，見 S-83；其他場景的 `create` 本閘門沒有讀），再為每個需求入口抽第一個到達時距，再為每個行人需求抽初次到達（S-94）。每一步的 `spawnVehicles` 對每個有排隊車的入口：路線有多個選項時先抽一次路線，再以 `pickType` 抽一次車種。入口空間不足（S-13），或窄路入口被對向占用時，這一步放棄；抽到的路線與車種不保留，下一步重抽。車身則依車種保留在入口（`held[type]`），車種換了就另抽一個車身。通過檢查後，`driverProfile` 依序抽：aggressive（只在細緻擬真度）、v0、a、b、spacing（兩次）、反應（反應 > 0 時）、ignoresRed（只在細緻擬真度）。`spawnAgent` 再抽車長 ±3%，分心率 > 0 時再抽第一個分心間隔。模擬中另外會抽：感知雜訊（每次觀察每個物件）、分心（每次發作抽持續時間與下一個間隔）、行人生成（每人四次）、規則改變時的改道（S-95）。`lateralRng` 只用於 lanePreference，只有 maxLaneOffset ≠ 0 的車種會抽，每次抽兩個 | 抽樣順序 | 無；待簽核 | 擬真度、入口狀態 | — |
| S-81 | `profiles.js:70-79`（`pickType`）、`:100-104`（`pickIndex`）、`:189-225`（`drawBody`）；`engine.js:893-895`（`bodyFor`）、`:993` | 車種與車身的抽法。`pickType` 只取權重 > 0 的項，roll = U·權重和，依物件鍵的順序逐項扣減，取第一個使 roll ≤ 0 的項；都沒有時取最後一項，沒有任何項時取 car。`pickIndex` 取第一個 roll < 累積比例的索引，累積比例的最後一項固定為 1。`drawBody` 只在 `vehicleDetail: "variant"` 時使用，依序以 `variantRng` 抽車型、駕駛人、乘客人數、每位乘客；沒有組成表的類別用類別車身，不抽。行人也經過 `bodyFor("pedestrian")` 抽 `variantRng` | 抽樣方法 | 無；待簽核 | 權重、組成表 | — |
| S-82 | `scenarios.js:5-35`（`COMMON_SETTINGS`）、`:565-569`（`settingsFor`）；`engine.js:285-291`、`:915-924`（`typeMix`）；`profiles.js:34-35` | 設定的預設值，以及引擎缺鍵時的值。第 5 節已列 aggressiveShare 0.15、reaction 0.9、distractionRate 0.3、redRunner 0.02。`settingsFor` 依序合併：共通設定的預設、場景設定的預設、場景的 `defaults`、呼叫者的覆寫。共通預設另有 motorcycleShare 0.35、heavyShare 0.04、vehicleDetail `"variant"`、seed 7。引擎本身缺鍵時：seed 1，vehicleDetail 視為 class，redRunner 0，demandScale 1，pedestrianScale 1。細緻擬真度下 aggressiveShare、reaction、distractionRate 缺鍵時沒有預設，比較式為假：不積極（但仍抽一次亂數）、反應 0、不分心。設了 motorcycleShare，且入口沒寫 `useGlobalMix: false` 時，車種比例 = {car: max(0, 1 − 機車 − 大型車), motorcycle, heavy_vehicle}；否則用入口的 `mix`，沒寫時是 {car: 1}。未知車種用 car 的基準值，但 bMax 是 6.0，不是 car 的 8.0（`profiles.js:46`）；未知擬真度用最小擬真度 | 常數與合併規則 | 無；寫死；待簽核 | 設定 | — |
| S-83 | `scenarios.js:522-560`（`sceneScenario` 的 `create`） | 以載入的地圖跑沙盒時的需求與號誌。入口是沒有前驅、有中心線、允許非行人車種的車道。每個入口以深度優先列出路線：不重複經過車道，深度 > 12 停止，最多 40 條。到達時在這些路線中均勻抽一條（S-80）。流率是 `entryRate`（預設 240 輛/時），最小時距沿用 S-12 的 1.2 s。每個號誌群組的時制：綠 24 s、黃 3 s、紅 = 週期 − 27 s；週期 = max(2, 群組數)·29 s，偏移 = −序號·29 s。每條行人穿越道 100 人/時。不抽 `rng` | 場景預設；24、3、29 s，12、40，240、100 | 無；寫死；待簽核 | 地圖拓樸 | — |
| S-84 | `engine.js:440-492`（`route`） | 路線上的停止位置與它們的關聯。每條停止線在路線上的每個交點各成一個停止位置（`path.crossings`，見 S-85）。每段路口 movement 找一個已有的停止位置：s 在 (movement 起點 − 25, 起點 + 1] m 內，且車道相同（或停止線沒有車道）；找到就把 movement 綁上去，只綁第一個。找不到時，在 movement 起點放一條虛擬停止線 `end:<車道>`，給工具列的標誌與警察用；號誌對虛擬線不加限制（`:1461`）。行人穿越道依路線順序，對到它所在的 movement（容差 ±0.1 m）和該 movement 的非虛擬停止線；沒有停止線時用 movement 起點（S-22 用） | 門檻；25 m、1 m、0.1 m | 無；寫死；待簽核 | 地圖幾何 | — |
| S-85 | `path.js:110-117`（`crossings`）、`:137-150`（`segmentIntersection`）；`engine.js:445-449`、`:457-458` | 停止線重複計入。`segmentIntersection` 的 t、u 都包含端點（0 ≤ t, u ≤ 1；\|分母\| < 1e-9 視為平行）。停止線恰好通過路線折線的頂點時，前後兩段各算一次，`crossings` 傳回兩個相同的 s，`route` 就放入兩個同 id 的停止位置。實測（內建 junction 場景、預設設定，以 e202746 執行）：需求的路線選項共 84 個（不同的路線 12 條）；這 84 個選項上的非虛擬停止位置 168 個，其中 84 個是重複，每條停止線都出現兩次（以 12 條不同路線算，是 24 個中 12 個重複），例如 stop-north 在 s = 106.8 m 出現兩次；第二份的 `movement` 是 null（S-84 只綁第一個）。越過紅燈停止線時，`red_light_violation` 記兩次（`:2677-2683`），已以執行確認：junction 場景、seed 3、細緻擬真度、redRunner 1，跑 2400 步，46 次事件對應 23 次不同的（tick, 車, 停止線）越線，`stats.violations` 也是 46。警察指揮的 `noteCrossing` 已在 `directors.js:1500-1504` 依（車, 停止線）每步只算一次，所以這部分不重複。後果 [推導，未以執行確認]：STOP 控制（地圖控制或工具列的停標誌）的停止計時（S-96）在同一步加兩次（`:1450-1451`），1.0 s 的完全停止約 0.5 s 就達成；紅燈右轉時，只有第一份轉成 STOP，計時只加一次，但沒有 movement 的第二份每步都放紅燈的停止限制（`:1472`），即使第一份已記入 `stopDone`，所以在重複的停止線上紅燈右轉不會完成。計畫目標中的「sandbox stop-line double count」指的就是這一條 | 隱含規則 | —；待簽核 | 地圖幾何 | — |
| S-86 | `engine.js:1213-1215`（`decide`） | 彎道速度的曲率取樣：κ = max(κ(s + 6), κ(s + 18), 0.8·κ(s + 30))，s 是車身中心。κ > 1e-4 時才限速（S-04 的 sqrt(側向加速度/κ)；有 physics 時，側向加速度取 S-47 的值） | 公式；6、18、30 m，0.8，1e-4 | 無；寫死；待簽核 | 曲率 | — |
| S-87 | `engine.js:1134-1139`（`isBlockingObject`）、`:1144-1157`（`mergeStandoff`）；`decide` 的 `:1260-1273` | 前車限制的其他規則。同向前車若是「阻擋物」，間距另扣保留距離（機車 1.0 m、其他 3.0 m），留出繞行空間。阻擋物是：靜止物、事故車，或速度 < 0.5 m/s、停了 > 4 s、等候原因不在 WAITING 集合裡的車；行人不算。橫向物件當成前車時，速度一律當 0。速度 < 2.5 m/s 的非行人限制標為 slow，路口淨空（S-41）用它找出口隊列。匯流處互卡（`mergeStandoff`）：不是對向；雙方速度都 ≤ 1 m/s；至少一方已停 ≥ 3 s；對方在等本車；雙方不在同一段，且至少一方在路口內；本車前方 probeClear 淨空。這時，對方前方不淨空、或本車離 movement 終點較近（差 > 0.1 m）、或兩者相同時 uid 較小，本車先走，並維持 6 s。先走者速度上限 1.5 m/s | 門檻；1.0、3.0 m，0.5 m/s、4 s，2.5 m/s，1 m/s、3 s，0.1 m，6 s，1.5 m/s | 無；寫死；待簽核 | 車種、速度、停止時間 | — |
| S-88 | `decide` 的 `engine.js:1292-1337` | 窄路與對向的其他規則（S-34、S-35、S-64 沒寫到的部分）。對峙計時只在 v < 0.3、間距 < 12 m、而且雙方互等時累加。對峙 > 6 s 時，還要對方不在會車中、本車前方沒有比對向車更近的同向車（側向 < 3 m），才進入 `resolveMeeting`。靠右的目標取兩處右緣中較右的一處：目前位置，以及間距 < 30 m 時的 min(對向車位置, s + 25)（否則也是目前位置）。間距 < 15 m 且 v < 2 時才微移。速度上限只在間距 < 25 m、而且寬度 < 需寬 + 0.9 時才加。寬路上，對向車道上的車侵入本車走廊（例如在繞障礙），間距 < 30 m，本車不在借道，對方也不是靜止物時：本車靠右，速度上限 max(1.5, 間距/4)，v < 1 時微移。倒車時，後方 4 m 內有同向車就停止倒車，會車改成爬行 | 門檻；0.3、12、6 s、3、30、25、15、2、0.9、1.5、4、1、4 m | 無；寫死；待簽核 | 間距、速度、寬度 | — |
| S-89 | `decide` 的 `engine.js:1344-1414` | 繞行的重新規劃，以及借道的「通過門」。進行中的 swerve、filter 或 return 碰到另一個同向阻擋物，且間距 < 12 m 時，重新規劃；新線與目前的線相差 < 0.3 m 時，只延長 clearS。機車紅燈排隊的觸發（S-28）另外要求：前車 vAlong < 0.5 m/s，且前車的等候原因是 signal、queue 或 police；前車在本車所在的車道上（`pieceAt(blocking.s)` 的車道 = 本車車道）；紅燈停止線不是虛擬線、在本車車道上，位置 ≥ max(車頭, 前車 s + 前車半長)（`:1367-1371`）。路口內的鑽縫，若肇因車不是真正的障礙物就結束；在旗手管制段內也一樣結束並回位（`work_zone`）。借道等候：選項要借道、受阻，且 v < 0.5 時，在 s + passEnd + 16 m 標一個通過門。借道進行中（車尾 < clearS + 1.5）時，門設在 clearS + L + 8 m，並標為進行中。對向駕駛只讓進行中的借道：門投影在本車路線 [s − 5, s + ds + 5] 內、離路線 ≤ 6 m，就在「門 − 車頭 − 1 m」處停車；但只在這個距離 > v²/(2b) − 1 時才讓（能以舒適減速度停下） | 門檻；12、0.3、0.5、16、1.5、8、5、6、1 m | 無；寫死；待簽核 | 間距、速度 | — |
| S-90 | `decide` 的 `engine.js:1420-1422`、`:1436`、`:1488-1503`、`:1517-1523`、`:1584` | 號誌、衝突點與行人的檢查範圍。停止位置只看距離在 −0.5～140 m 的；群組沒有控制時燈態當成 unknown（S-05：不加限制）。衝突點只看距離 ≤ 70 m、而且衝突點 + L/2 ≥ s − 0.5 的。死結放行中（`goUntil`，S-42）略過衝突點，也略過不停在行人穿越道上的規則（S-22）。行人穿越道沒有控制時，燈態當成 green。在路緣被站在穿越道上的車擋住的行人（`kerbHold`），在路開始打開（`kerbOpenFor` > 0）之前，不算即將起步。等候原因（S-42、S-87 用）只在 v < 0.5 m/s 時設定 | 門檻；0.5、140、70、0.5 m，0.5 m/s | 無；寫死；待簽核 | 距離、速度 | — |
| S-91 | `decide` 的 `engine.js:1568-1575`；場景值 `scenarios.js:509` | 腳本 `sudden_brake`（S-46）在 `decide` 的執行方式。還沒開始保持、且 v > 0.1 m/s 時，加速度 = −decel，不經 IDM，之後仍夾在 [−bMax, 1.3a]（S-03）。速度降到 0.1 m/s 以下後保持 `hold` 秒，期間加速度 ≤ 0；時間到就清除腳本。分心期間，這些結果被凍結加速度取代（S-43 的補充）。內建 crash 場景的腳本給 decel 7.5、hold 5（`scenarios.js:509`） | 門檻；0.1 m/s | 無；寫死；待簽核 | 速度、時間 | — |
| S-92 | `engine.js:1191-1196`（`driverLimits` 包裝）；`physics/traffic.js:41-68` | 天氣與路面上限（S-47、S-49）怎麼取樣。每車在 (tick + uid) mod 10 = 0 時更新，即每 0.5 s，依 uid 錯開。道路等級取車身中心所在的車道。摩擦係數以期望速度 v0（不是現速）求 `tyreFriction`，取樣點在車輛位置上方 1 m（`friction`）。能見度取車輛上方 1.2 m 的局部值與環境值中較小者。隧道等級視為乾燥，水膜 0。gripFactor 的 sqrt 裡 μ 夾到 ≤ 1 | 公式；10 tick、1 m、1.2 m | 註解「observed ≈ 5–10 % in rain」（S-47）；寫死；待簽核 | 位置、道路等級、速度 | — |
| S-93 | `engine.js:834-890`（`spawnVehicles`）、`:905-914`（`oncomingAtEntry`） | 入場檢查的範圍（S-13、S-14 沒寫到的部分）。到達時間到了就排入入口佇列，可累積多輛；一個入口一步最多放入一輛。查看範圍 reach = 車身長 + 30 m，以 reach/2 + 12 m 的半徑取格網。同路線或同起始車道的車，用它的車尾位置；其他路線的車要能投影到本路線、側向 ≤ 2.5 m、s ≤ reach 才算。room = 最近的車尾 − 車身長（用乘 ±3% 之前的長度）。範圍內沒有車時，入場速度 = 0.8·v0。工具列的禁行使所有路線都不允許時，丟棄這筆到達，計入 `rejected`。窄路上入口段被對向占用（`claimConflict`）時，到達留在佇列；探測用的車身放在 L/2 + 0.5，b = 2，需寬 = 兩類代表寬度 + 0.9 | 門檻；30、12、2.5 m，0.8，b = 2、0.9 m | 無；寫死；待簽核 | 間距、路線 | — |
| S-94 | `engine.js:330`、`:974-987`（`spawnPedestrians`）、`:990-1009`（`addPedestrian`） | 行人生成的其他規則（S-24 沒寫到的部分）。每個行人需求的初次到達是 U·6 s。工具列禁止穿越時，每 1 s 重查一次，不抽亂數。寬度沒給時取 2.4 m（偏移 U·0.8·寬，見 S-24）。起點在穿越線兩端外 1.2 m。直接呼叫 `addPedestrian` 時速度預設 1.3 m/s。每次生成依序抽：下一個間隔、方向、偏移、速度 | 每人抽樣；6 s、1 s、2.4 m、1.2 m、1.3 m/s | 無；寫死；待簽核 | 設定 | — |
| S-95 | `engine.js:537-560`（`onRulesChanged`） | 規則改變時的改道。靜止物、事故車，以及沒有 `entryIndex` 的車（不是由需求入口生成的車）跳過（`:541`）。只對整條路線（`route.laneIds`）不再允許的車作用（`:542-543`），而且車頭（s + L/2）所在的段要是一般車道，不是路口 movement（`:544-545`）。候選是同一入口的路線中，到目前車道為止都相同、而且允許的；以 `rng` 均勻抽一條。沒有候選就維持原路線 | 規則；每次一抽 | 無；寫死；待簽核 | 規則、位置 | — |
| S-96 | `decide` 的 `engine.js:1449-1458` | STOP 標誌（含紅燈右轉）完全停止的計時。每一步，只要離停止線 < 1.6 m 且 v < 0.15 m/s，`agent.stopTimer` 就加 DT（0.05 s）。不要求連續：中間開走再停下，計時繼續累加。計時器每台車一個，不分停止線：沒有達到 1.0 s 就離開的部分，帶到下一條 STOP 線。只有在達到 ≥ 1.0 s、把這條線的 key 記入 `stopDone` 時才歸零（`:1453-1454`）。事件 `stop_sign_full_stop` 的 `stopped_ticks` 一律記 round(1/DT) = 20，不是實際累加的步數（`:1455`）。重複的停止位置見 S-85 | 門檻；1.6 m、0.15 m/s、1.0 s | 無；寫死；待簽核 | 速度、距離 | — |
| S-97 | `engine.js:600`（`setLive`，e202746；G27 第 1b 期 Task 3 之後在 `:650-657`） | 即時改需求倍率時重抽到達時距。`setLive` 收到 `demandScale` 時，每個需求入口以新倍率再抽一個時距（從現在的時間起算），和已排定的下一個到達取較早的：只會提前，不會延後。抽到較晚的時距就丟掉，但這次抽取已經用掉主串流 `rng` 的一個值（舊行為）。第 1b 期 Task 3 的 "off" 沿用同一條規則：時距抽在 `engine.sandbox.demand_headway` 的下一個事件序號上，較早的到達帶著那個序號（較晚的序號就跳過）。第 1b 期 Task 3 實作時發現，盤點閘門（S-80）沒有列 | 規則；每次改倍率每個入口一抽 | 無；寫死；待簽核 | 需求倍率、時間 | — |

**既有列的補充**（第 1b 期盤點閘門，2026-11-27；行號照 e202746）
- 第 4 節：引擎在 `settings.seed` 缺鍵時用 1（`engine.js:285-290`，三條串流都是）。「預設 7」是 Studio 共通設定的預設（`scenarios.js:6`），由 `settingsFor` 填入。第 4 節列的 `:512`、`:798`（路線）在 e202746 是 `:553`（改道）、`:842`（入場的路線抽樣）；騎士事故結果的 `:2714` 是 `:2832`（`riderOutcome`，`:2831-2870`）。
- S-01：`idm`（`engine.js:145-154`）另有下限：比值用 max(0, v)/max(0.1, v0)；期望間距的動態項 ≥ 0；間距取 max(0.05, gap) m。
- S-02：程式排除的只有 reason 為 `queue` 的限制（`engine.js:1549`），也就是同向與橫向的非行人前車，以及旗手施工段內禁止超車的前車限制（`directors.js:671`，`constraints.push({ gap: leaderRear - at, speed: leader.v, reason: "queue", by: leader.id });`，S-40d），它的 reason 也是 `queue`，所以同樣不觸發緊急煞車；前車迴圈的 `oncoming`（對向）、`pedestrian` 限制，以及其他所有限制，間距在 (−3, 0) 且 v > 0.5 時都取 −bMax。
- S-26：越線的判定是「之前 < 停止線 s ≤ 車頭」。旗標關閉時，之前 = 車頭 − v·DT，v 是這一步更新後的速度；旗標開啟時用 `frontBefore`（`engine.js:2666-2684`）。地圖 STOP 控制（`stop.control`）的停止線、沒有群組的停止線，以及本車正在紅燈右轉的 movement 不算。警察指揮的車道交給警察（`noteCrossing`）。重複的停止位置見 S-85。
- S-43：下一次分心的間隔從這次發作開始時算起，不是從發作結束時算起（`engine.js:1576-1578`）。分心期間的凍結加速度取代前挪（S-57）、往前滾（S-58）、緊急煞車（S-02）與腳本 `sudden_brake`（S-91，−decel 與保持期間的 min(acc, 0)）的結果，但仍夾在 S-03 的範圍內（`:1580-1583`）。倒車時不用凍結值（`:1582`）。
- S-44：在 e202746 的位置是 `engine.js:1117`。雜訊只作用在縱向距離，見 S-79。
- S-44（第 1b 期 Task 3，D11 修訂，使用者決定 3，2026-11-28）："off" 的 U 改成每車每步一次 SHA-256，再對每個被觀察物件用 splitmix64 混出：s 是 `engine.sandbox.perception_noise`、主體 drawKey、事件鍵 `[tick]` 的雜湊的前 64 位元，物件 uid 的 U 是以 s 為種子的 SplitMix64 第 uid 個輸出（取前 52 位元）。規則本身（1 ± 0.05U、每步每對一個值、只乘在縱向距離上）不變；"pre-g27" 照舊用主 RNG。原因是效能（每步每對一次 SHA-256 太慢）；這個雜訊還沒有用在任何結果裡。紀錄見 `2026-11-26-g27-p1b-results/census-task-3.md` 的「D11 修訂」。
- S-47、隱含規則第 10 條：濕度 = max(0, 1 − μ.peak)（`physics/traffic.js:57`），所以 μ > 1 時，headwayScale 的濕度項是 0，不會低於 1。
- S-49：每 0.5 s 的更新依 uid 錯開，見 S-92。有 physics 時，加速度 a 先取 min(a, maxAccel)（`engine.js:1533`），S-03 的上限 1.3a 用的是這個值（`:1583`）。
- S-50：「持續 1.0 s」的計時方式見 S-96（不要求連續；沒達到的部分帶到下一條 STOP 線）。
- G26 的 S-56～S-77 在這次讀的函式中仍然成立，位置對照見 `inventory-gate.md`。

### 2.25 G12 F0（2026-11-27）

這一節記 G12 第 0 期（F0，高速公路基礎）的兩批規則。編號 C-170 起，是 G12 規格 §12.4 分給 G12 的區段（C-170～C-189）。

- C-170～C-174 是 G12 規格 §12.4 建議補進清單的五條既有程式規則（位置、規則、類型、歸屬照規格抄）。「形式與參數」欄的內容即規格的「類型」欄；規格沒有給的欄位（標記／值來源、條件變數、SUMO）寫「未另列」，不在這裡補寫。
- C-175～C-180 是 F0 新增的六個規則開關（實作計畫 R2，`research/freeway-rules.mjs` 的 `FREEWAY_RULE_DEFAULTS`）。六個預設都關（取值的第一個），開關關著時不降階出任何新欄位（計畫 R1）。
- 這一節的程式行號是 G12 規格讀到的行號，不是本期重讀的結果。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO | 歸屬 | 狀態 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-170 | `corridor-lane-change.mjs:17`、`:117-122`；`corridor-world.mjs:1067-1069`、`:1646` | 必要轉換的保持點 hold = 區尾 − 包絡 − run − cruise·dt − 0.1 m，run = compactRun，沒有時取寬·8（`:119-120`）；沒有錯過出口設定時，車停在 hold | 公式；寫死 | 未另列 | 未另列 | 未另列 | D74；停住的部分依 G12-D8 | 已簽核（使用者，2026-11-27，G12 §12 簽核行） |
| C-171 | `corridor-lane-change.mjs:275-276` | 必要換道等到剩餘距離 ≤ 轉換長度 + 近期速度 × 8 s + 半徑才開始。**8 s 是 C-37 已列的 `INTENT_SECONDS`**，新的只有這個式子的形式 | 門檻的式子；寫死 | 未另列 | 未另列 | 未另列 | D74（式子）；8 s 屬 D42（C-37） | 已簽核（使用者，2026-11-27，G12 §12 簽核行） |
| C-172 | `corridor-lane-change.mjs:18`、`:130-132`、`:265-266` | 轉換長度 max(寬 × 8, 近期速度 × 3)；較慢前車 max(寬 × 5, 近期速度 × 2.5)；compact max(compactRun, 近期速度 × 2)。必要換道鏈最多 4 段，下一段從前一段結束後再加 cruise × 冷卻開始。**3 s 冷卻是 C-37 已列的 `COOLDOWN_SECONDS`**，新的只有轉換長度與鏈長上限 | 公式；寫死 | 未另列 | 未另列 | 未另列 | D42、D71（換道時間）；3 s 屬 D42（C-37） | 已簽核（使用者，2026-11-27，G12 §12 簽核行） |
| C-173 | `corridor-lane-change.mjs:195-199`；`corridor-world.mjs:374-387`、`:2281-2282` | 錯過出口：只限 car；過 hold 後放棄轉換、續行；入場時沒有窗口就直接續行 | 確定；場景提供 | 未另列 | 未另列 | 未另列 | D42（G12-D8） | 已簽核（使用者，2026-11-27，G12 §12 簽核行） |
| C-174 | `corridor-shoulder-reentry.mjs:17-18`、`:57-61` | 路肩停車 3 s；回到主線的讓路規則 `min_gap_s` 4、`priority_lookahead_m` 120 | 門檻；場景提供 | 未另列 | 未另列 | 未另列 | D35 | 已簽核（使用者，2026-11-27，G12 §12 簽核行） |
| C-175 | `research/freeway-rules.mjs` | 開關 `lane_permissions`。取值 `"off"`（預設）、`"static"`。F-06（大型車）、F-26、F-27。開（`"static"`）時降階為：車道的 `allowed_types` 取自解出的靜態層。 | 開關；取值 off／static | 計畫 R2；規格 §6 | 車道、車種 | 未另列 | F-06、F-26、F-27；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |
| C-176 | `research/freeway-rules.mjs` | 開關 `lane_change_prohibitions`。取值 `"off"`（預設）、`"static"`。F-09；F-07（只限地圖標為 `no_change` 的路段）。開時降階為：加速車道、減速車道、輔助車道與單線匝道車道，以及地圖標為 `no_change` 的路段，不產生任意性（`slower-leader`）區；爬坡車道只在被標記時受影響（F-07 第 5 款適用於低於最低速度的情形，那一項在等待清單）；手寫的區與 `no_change` 項矛盾時拒絕。 | 開關；取值 off／static | 計畫 R2；規格 §6 | 車道角色、路段旗標 | 未另列 | F-09、F-07；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |
| C-177 | `research/freeway-rules.mjs` | 開關 `acceleration_lane`。取值 `"end-merge"`（預設）、`"dead-end"`。F-14（只做結構）。開（`"dead-end"`）時降階為：死路加速車道，加一個必要轉換區（car），取代現在的零長度末端匯流。 | 開關；取值 end-merge／dead-end | 計畫 R2；規格 §6 | 入口類型 | 死路加速車道（Motorways.md:24） | F-14；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |
| C-178 | `research/freeway-rules.mjs` | 開關 `weave_connection`。取值 `"single"`（預設）、`"sumo-two-lane"`。F-19。開（`"sumo-two-lane"`）時降階為：只改 SUMO 輸出，下匝道由最外側兩條車道到達，車道 0 有優先權；Junction 的地圖不變（計畫 R6）。 | 開關；取值 single／sumo-two-lane | 計畫 R2、R6；規格 §6 | 出口類型 | 出口由兩條最外側車道到達，車道 0 優先（Motorways.md:38-55） | F-19；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |
| C-179 | `research/freeway-rules.mjs` | 開關 `class_speed_limits`。取值 `"off"`（預設）、`"map"`。F-11（只做地圖資料）。開（`"map"`）時降階為：地圖層加 SUMO `<restriction>`；Junction 側只在限速全程一致時，對每個到達設定 `desired_mps` 上限（計畫 R4）。 | 開關；取值 off／map | 計畫 R2、R4；規格 §6 | 車種、車道限速 | `<type>` 的 `<restriction vClass=… speed=…/>`（PlainXML.md:816-821） | F-11；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |
| C-180 | `research/freeway-rules.mjs` | 開關 `overtake_right`。取值 `"allowed"`（預設）、`"prohibited"`。F-05／D75（使用者決定 2026-11-27）。`"allowed"` 是現在的行為：雙向都是不帶 `mobil` 的 `slower-leader` 區（計畫 R30）。`"prohibited"` 在 F0 拒絕（計畫 R5），留給第 4 期 D75。等效對照執行時，SUMO 的右側超車設定經一個沒有預設值的必要引數（`sumo_overtake_right`）給定，每份報告都記錄這個值（裁定 G12F0-N1）。 | 開關；取值 allowed／prohibited | 計畫 R2、R5；規格 §6 | 車道角色、行駛方向 | `--lanechange.overtake-right`（SUMO 預設 false；等效對照設 true 以對應 Junction 的 `"allowed"`） | F-05、D75；G12-D13 (c) | 已簽核（G12-D13 (c) 範圍，使用者同意 2026-11-27；主控裁定 G12F0-N4）；預設關 |

C-181～C-189 保留給 G12 F0 實作中找到的規則。

F-01～F-30 的規則形式在 G12 規格 §6，決定在 G27 D73～D75（第 4 期）；本清單只列程式裡已有的規則。

### 2.27 G12 v0.4（2026-12-08）

v0.4 把高速公路行為放進 C++ 核心（`native/core/world`），全部放在 manifest 的 `closed_loop.freeway` 區塊後面，布林開關，預設關，區塊不存在時輸出逐位元不變。完整的規則登記、常數出處與每條規則的最簡形式在 `docs/superpowers/research/2026-12-08-v04-rules-register.md`；這裡只列要進清單的規則列。

- 編號：G12 的 C-170～C-189 區段，C-170～C-180 用於 F0，C-181～C-188 用於 F1（分支 `g12-f1-plan` 的 §2.26，由任務 1 帶入時可能另有位置）。C-189 保留。v0.4 在區段用完之後接 C-190 起，是本期的選擇 [選擇]，主控合併時若與其他分支衝突請重排。
- 這些列都是未簽核的最簡形式，靠決定 D1（放寬 G12-D13 (c)，provisional：主控 2026-12-08 採用計畫建議，使用者可否決）才能做。每條預設關，常數標 [假設]，不擬合。
- 位置欄的行號是 2026-12-08 讀 `v04` 分支的結果。

| ID | 位置 | 情境與規則 | 形式與參數 | 標記／值來源 | 條件變數 | SUMO | 歸屬 | 狀態 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-190 | `native/core/world/lane_change.cpp:975-981`、`:1165`、`:1192`、`:1331`（現況：只有 car 與 slower-leader 的 motorcycle）；新檔 `freeway.cpp` | 開關 `closed_loop.freeway.class_lane_changes`。開時，`required_entry` 與 `plan` 接受 bus、heavy_vehicle、articulated_vehicle，與小客車走同一套必要轉換，區的列仍一列一個車種。F-01、J14 | 開關；沿用既有常數 | 8 s、1.0 s、3.0 s、4 段：repo 值（`lane_change.cpp:21,23,24,28`，C-37、C-172）；不另設常數 | 車種、路線需要的轉換 | 文件未涵蓋 | F-01、D42 | 未簽核，最簡形式（D1 provisional）；預設關 |
| C-191 | 新檔 `required_search.cpp`；`lane_change.cpp:1151-1228` 的呼叫處 | manifest 鍵 `closed_loop.required_successor_transfer_routes`（`true` 或 `{ cuts }`）。後繼車道之後的必要轉換：剪除到不了目的地的車道，依不轉換、少轉換、後繼與區 id 的固定順序搜尋，最多 4 段；超過搜尋預算時以 `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT` 拒絕。取代 F1 的 C-188（撤回） | 開關；規劃式；兩個搜尋預算 | 4,096／32,768：[假設]（F1 C-188 的量測上限，不是模型值）；4 段：`lane_change.cpp:28` | 車道拓撲、轉換窗口、切點 | 文件未涵蓋 | F-01、D42 | 未簽核，最簡形式（D1 provisional）；鍵不在時行為不變 |
| C-192 | `lane_change.cpp:760-805`、`:787-793`、`:1037`；新檔 `freeway_merge.cpp` | 開關 `closed_loop.freeway.merge_urgency`。場景參數 `urgent_from_remaining_m`：剩餘區長大於它時用現有 1.0 s 空隙，小於時改用 `relative-braking-v1` 的物理最小空隙。F-03、F-15（F-15 的減速度比例不做） | 開關；兩段門檻；場景提供 | `urgent_from_remaining_m`：[假設]，無程式預設，由模板於執行前寫入；後車延遲 1.0 s：舊值（規格 §6.2 F-03「D54 之前沿用」） | 剩餘區長 | 文件未涵蓋（lcAssertive 只有固定值） | F-03、F-15、D74 (a)、D35 | 未簽核，最簡形式（D1 provisional）；預設關 |
| C-193 | 新檔 `freeway_merge.cpp`；`world.cpp` 的減速上限鉤子 | 開關 `closed_loop.freeway.cooperative_yield`。場景參數 `yield_decel_mps2`：匯流視窗內、前方有等候的必要轉換車的主線後車，減速不超過此值；自己在換道或已在 `relative-braking-v1` 內時不適用。F-16 | 開關；上限；場景提供 | `yield_decel_mps2`：[假設]，無程式預設，由模板於執行前寫入 | 後車位置、匯流視窗 | lcCooperative、lcCooperativeSpeed（決策式文件沒寫，所以不在 (c)） | F-16、D73 | 未簽核，最簡形式（D1 provisional；D73 簽的是「確定版、所有車一樣」，形式沒簽）；預設關 |
| C-194 | 新檔 `freeway_weave.cpp`；`world.cpp`／`lane_change.cpp` 的鉤子 | 開關 `closed_loop.freeway.weave_priority`。交織車道上已在輔助車道的車優先；主線等候車不得停在通行車道上擋住優先車；通行車道後方的車套用 C-193 的上限。防死結。F-19 | 開關；確定規則 | 規則沒有數字；測試用的 60 s 停滯時間：[假設] | 車道角色、區內等候 | Motorways.md:38-55 只寫連接方式（C-178 已簽核），沒有優先的執行期規則 | F-19、D42 | 未簽核，最簡形式（D1 provisional）；預設關 |
| C-195 | `lane_change.cpp:1331-1345`；`scenario.cpp:2516-2518` | 錯過出口的續行擴到 bus、heavy_vehicle、articulated_vehicle（隨 `class_lane_changes`）。小客車的部分是 C-173，已簽核。F-22 | 確定；場景提供 | 無數字 | 車種 | 未另列 | F-22、D42（G12-D8） | 未簽核，最簡形式（D1 provisional；小客車部分見 C-173） |
| C-196 | `scenario.cpp:1095-1103`、`world.cpp:133-175`；新檔 `freeway.cpp` | 開關 `closed_loop.freeway.class_speed_limits` 與車道欄位 `speed_limit_by_type_mps`。有效上限 = min(車道速限, 該車種上限)，硬上限。只有地圖資料，不含 D32 的速度係數。F-11 | 開關；依車種查表；硬上限 | 匝道與環道速限取規範 §4.3 的 `rampDesignSpeedRange`；測試用 22.2、27.8 m/s、容差 0.01 m/s：[假設] | 車種、車道 | `<restriction vClass=… speed=…/>`（PlainXML.md:816-821） | F-11、G12-D13 (c) | (c) 範圍內（C-179 已簽核該形式）；C++ 的開關為 D1 provisional 下實作；預設關 |
| C-197 | `research/freeway-template.mjs`（lane_drop 降階） | 車道縮減降階為末端匯流：縮減的車道在零長度接縫處以 `merge_zones` 收尾，加一段 Vd/2 : 1 的收斂。只有地圖結構，行為沿用 C-25。F-20（結構） | 地圖降階 | 漸變 Vd/2 : 1：規格 §5.2，取自 `DESIGN_CODE`；匯流保持 35 m：repo 值（`research/ankeng-ramp-model.mjs:17`），是看了一次執行後採用的啟發式，使用者未裁定（F0 final-gate §7） | 縮減位置、Vd | 未另列 | F-20、D36、D37、D74 | 未簽核，最簡形式（D1 provisional，只有結構）；預設關 |

沒有新列的 v0.4 規則：
- F-14 加速車道的結構已簽核（C-177）；匯入空隙沿用現有固定 1.0 s（C-38），每車臨界間距屬 D35 (b)，v0.4 不做。
- F-27 車道許可層已簽核（C-175）；C++ 的 `allowed_types` 已存在，v0.4 只加一項載入檢查（起始車道禁止該車種時，載入就拒絕並寫出車道 id）。
- 不做：F-12 最低速限（D32 的下截斷）、F-17 禮讓換道、F-25 儀控（F2）。F-17 沒有最簡形式可做，建議 v0.5（D73）。

決定 D1～D5 與 F1 列的處理（全部 provisional：主控 2026-12-08 採用計畫建議，使用者可否決）：

| 決定 | 內容 |
| --- | --- |
| D1 | 放寬 G12-D13 (c)：最簡形式、預設關、常數標假設、不擬合（C-190～C-197 靠它） |
| D2 | F1 的 C-181、C-183、C-184、C-186、C-187 核准；C-182（左側）、C-185（雙線匝道）延到 v0.5；C-188 撤回，由 C-191 取代。待裁定的 `END_MERGE_CONVERGENCE_M` 35 m 與 `LANE_CHANGE_CROSSING_S` 1.5 s 維持原值 |
| D3 | 硬閘門 A1～A5 與 A6 的硬部分；軟指標只報告；F1 的 600 s 排空改為只報告；60 s 停滯與 0.8 倍是假設 |
| D4 | 區域上限預設 3 km，量測後對 C++ 且含 motorway 或 trunk 的區域放寬 |
| D5 | 四型當閘門：diamond、trumpet、partial cloverleaf A2、無集散道的 cloverleaf；其餘到 v0.5 |

## 3. G15 實驗規則：預設與選用

在程式裡，G15 加入的規則全部是 `closed_loop` 下的選用鍵，程式預設都關閉。

| 實驗 | 組別 | manifest 鍵與值 | 程式預設 | G15 結果 |
| --- | --- | --- | --- | --- |
| 跟車 | 實驗基準 | `following: "leader-braking-v1"` | 不選（前車當牆） | 實驗基準（parity :164） |
| E1 入場 | I0 | `admission` 不寫 | 是 | — |
| E1 | I0-B0 | `following: null`（不用跟車模型），入場同 I0 | — | 參照列，不可保留（`parity/protocol.mjs:245`） |
| E1 | I1 | `demand-speed-v1` | 否 | 未保留（parity :234） |
| E1 | I2 | `demand-speed-adaptive-v1` | 否 | **選定**（parity :256） |
| E1 | I3 | `admission` 不寫，入場線移到可見範圍上緣（`insertion: "upstream"`，`parity/protocol.mjs:251`） | 否 | 未保留（parity :236、:269） |
| E1 | I4 | `field-replay-oracle-v1` | 否 | 只供診斷 |
| E2 退縮 | S0 | 退縮 0 | 是 | **選定**（parity :476） |
| E2 | S1／S2／S3 | 數字 1 m／`empirical-quantile-v1`／`signal_stop_offset_m` | 否 | 未保留（parity :440-442） |
| E3 起動 | R0 | 不設起動反應 | 是 | **選定**（parity :742） |
| E3 | R1 | `signal_head` | 否 | 只供診斷 |
| E3 | R2 | `lognormal-position-v1` | 否 | 未保留（parity :738） |
| 其他 | — | `yellow_commitment`、`red_entry_behavior`、`stop_compliance`、`driver_profiles`、`leader_opening_acceleration`、`leader_low_speed_headway` | 否 | 都是選用 |

E1 的候選是 I1、I2、I3，I0 為退回組（parity :256）。JS 與 C++ 一致的宣稱只涵蓋特定組別：parity :214（E1 的 I1–I4，seed 42）、:424（E2 的 S1–S3）、:717（E3 的 R2）。I0 等組沒有做 JS／C++ 交叉檢查（parity :214）。另有 `research/corridor-native-core.test.mjs` 的測試案例。

## 4. 隨機性清單

**沙盒**：亂數產生器是 mulberry32（`profiles.js:59-68`），共三條串流（`engine.js:267-272`）。

| 串流 | 種子 | 用途 | 抽法 |
| --- | --- | --- | --- |
| `rng` | settings.seed（預設 7） | 需求時距（`:457`）、路線（`:512`、`:798`）、車種（`profiles.js:73`）、駕駛個性（`profiles.js:36-53`）、車長 ±3%（`:892`）、分心（`:901`、`:1513-1514`）、行人生成（`:312`、`:930-934`）、騎士（`profiles.js:192-209`）、感知雜訊（`:1067`） | 前幾項是每車一次；感知雜訊和分心在模擬中每步抽 |
| `lateralRng` | seed ^ 0x9e3779b9 | lanePreference（`:887`） | 每車 |
| `variantRng` | seed ^ 0x7f4a7c15 | 車身變體（`:850`） | 每車 |

另外，騎士事故結果每次碰撞另建一個 mulberry32，種子是 (seed·0x9e3779b1) ^ (uid·0x85ebca6b) ^ tick（`engine.js:2714`、`rider.js:45-68`），屬事故結果，不是行為規則。

感知雜訊和分心與需求共用 `rng`。所以只要多一輛車或多一次感知，之後所有抽樣都會改變（隱含規則）。

**研究核心**：沒有 `Math.random`，也沒有可變狀態的產生器。所有抽樣都是 SHA-256 雜湊：

| 用途 | 雜湊輸入 | 讀法 |
| --- | --- | --- |
| 駕駛個性（`corridor-driver-profiles.mjs:16`） | ["corridor-driver-profiles-v1", seed, agentId, trait] | readUInt32BE |
| 通用特性（`corridor-trait-draw.mjs:14`） | [seed, agentId, salt] | readUInt32LE / 2³² |
| 起動延遲均勻（`corridor-queue-start.mjs:65`） | [seed, id] | readUInt32LE |
| 闖紅燈意願（`corridor-red-behavior.mjs:42`） | [seed, id] | readUInt32LE |
| 闖紅燈嘗試時間（`:39`） | [seed, id, group, movement, ordinal] | readUInt32LE |
| 停車遵從（`corridor-stop-controls.mjs:67`） | ["corridor-stop-compliance-v1", seed, id] | readUInt32LE |
| 越線（`corridor-lane-change.mjs:425`） | [seed, zoneId, agentId] | readUIntBE(0, 6) |

起動延遲（均勻）和闖紅燈意願用同樣的雜湊輸入 [seed, id]。兩項設定填了相同的 seed 時，同一輛車的兩個抽樣值相同，兩個特性就完全相關（已用一行 node 確認兩式值相同）。seed 不同時沒有這個問題。C++ 核心沒有亂數（`native/core` 找不到 rand、random、mt19937）。

查核方法：在所有非測試、非 demo 的 `research/corridor-*.mjs` 搜尋 `createHash|traitFraction|randomWord|Math.random`。上表以外的命中都不是行為抽樣：`corridor-chunks.mjs:17` 用來產生道路幾何，其他（`corridor-response-exposure.mjs`、`-recovery-team.mjs`、`-recovery-worker.mjs`、`-pileup-response.mjs`、`-japan-moped-turn.mjs`、`-melbourne-hook.mjs`、`-mixed-junction.mjs`、`-roundabout-crossing.mjs`、`-sensor-continuity.mjs`）是報表用的需求或軌跡雜湊。

## 5. 駕駛個性機制與相關性

**沙盒 `driverProfile`**（`profiles.js:33-57`）。擬真度分兩級（`:10-31`）：
- 最小（預設）：spread 0.05、spacingSpread 0.30、反應 0、不分心、無感知雜訊、無違規。
- 細緻：spread 0.18、spacingSpread 0.40、反應 = settings.reaction、分心、感知雜訊 0.05、違規。

抽樣：
- v0、a、b 各自 × (1 + U(−1, 1)·spread)，三者獨立。
- `spacingScale` = 1 + (U + U − 1)·spacingSpread，三角分布。**T 和 s0 共用這一個值，所以完全正相關。**
- `aggressive`（只在細緻）：rng() < aggressiveShare（預設 0.15）。積極者一次改變多項：v0 ×1.12、a ×1.2、T ×0.65、s0 ×0.7、clearance ×0.7、acceptMargin 0.2（一般 1.5）、黃燈門檻 0.9b（一般 1.3b，S-06）、車道速限 ×1.15（S-04）、鑽縫速度 +6（一般 +4，S-30）。**這些特性透過同一個旗標相關。**
- `ignoresRed`（只在細緻）：獨立 Bernoulli。
- 反應：× (0.75 + 0.5U)，獨立。
- 分布形狀相同，各車種只差基準值；不分車種的分布寬度、積極比例或闖紅燈比例。

**研究核心 `driver_profiles`**（`corridor-driver-profiles.mjs`）：
- 依車種設 `standstill_gap_m`、`following_headway_s`、`comfortable_braking_mps2` 的 [min, max]。
- 每個特性各自用雜湊抽均勻分布，**彼此獨立、不相關**。
- 舒適減速不超過硬體 braking。
- 它與 C-34、C-35、C-15a 的抽樣也沒有共同的潛在變數（除了第 4 節所說 seed 相同時的巧合）。

## 6. 兩套引擎的參數語意差異

| 名稱 | 沙盒 | 研究核心 |
| --- | --- | --- |
| 減速度 | `b` = IDM 舒適減速度（汽車 2.4）；`bMax` = 緊急上限（汽車 8，寫死） | `braking` = 最大煞車（汽車 4）；舒適減速只在選用 driver_profiles 時存在；沒選時規劃也用 `braking`（C-02） |
| 間距 | `s0` = IDM 靜止間距（汽車 2.2） | `gap` = 靜止間距（汽車 1.7），直接從可用距離扣 |
| 時距 | `T` = IDM 期望時距（汽車 1.3） | `leader_headway_s` 預設 max(1, dt)，只在 leader-braking-v1 |
| 加速度 | `a` = IDM 最大加速度（汽車 1.8） | `acceleration` = 每步上限（汽車 2.4） |
| 期望速度 | `v0`，參數庫（汽車 13.9）× 每車抽樣 | 每筆到達 `desired_mps`，場景提供 |
| 舒適減速預設 | — | min(2, braking)，散在 `corridor-world.mjs:501`、`:1020`、`corridor-lane-change.mjs:411`（MOBIL 輸入） |
| 步長 | 0.05 s | 場景提供（G15 0.1 s） |

`docs/superpowers/specs/2026-11-24-vehicle-catalog-design.md:31` 已記錄「沙盒 IDM 的 `b` 是舒適減速度，核心的 `braking` 是最大煞車」；策略 :330 也提到。

## 7. 隱含規則

以下規則沒有寫成參數或選項，而是由程式結構產生。每條都標「隱含規則」。

1. 「隱含規則」研究核心的安全煞車：`safetyBrake` 時速度直接設為 room/dt，位置停在可用距離（`corridor-longitudinal.mjs:18`、`:28`），減速度可超過 braking 上限。程式預設的黃燈依賴它（C-09）。 C++ 雙胞胎在 `longitudinal.cpp:96`。同類的還有 C-58（事故重疊即停）。
2. 「隱含規則」研究核心既沒選 leader-braking、該車種也沒有 `driver_profiles` 的 `following_headway_s` 時，前車當作靜止的牆（C-03）。
3. 「隱含規則」研究核心沒有選 driver_profiles 時，規劃減速度等於最大煞車（C-02）。
4. 「隱含規則」沙盒停車位置來自 d − 0.3 與 s0 = 0.5，沒有退縮參數（S-10）。
5. 「隱含規則」沙盒入場速度的 sqrt(2·(room − s0)) 沒有減速度，等於 1 m/s²（S-14）；空間檢查用車種 s0，速度用個人 s0。
6. 「隱含規則」沙盒車長每車 ±3% 隨機（`engine.js:892`），與行為無關但改變間距。
7. 「隱含規則」沙盒死結處理的 ghost：互卡 10 s 後一輛車可穿過另一輛 8 s，不算碰撞（S-42）。
8. 「隱含規則」沙盒的 moving-away 豁免與 anti-wedge 跳過只在指揮區啟用（`engine.js:2017-2024`，`[選擇]`／`[derived]`；`docs/superpowers/rulings/2026-11-25-traffic-direction.md:33`）。
9. 「隱含規則」`physics/traffic.js:65` 算出 `reactionExtra`（能見度 < 150 m 加 0.4 s），但沒有任何程式使用它。
10. 「隱含規則」沙盒的 headwayScale 用 1 − μ 當「濕度」。道路等級係數或局部抓地力 < 1 時，乾路也會拉長時距（`physics/traffic.js:57`、`physics/weather.js:209`）。
11. 「隱含規則」沙盒的閃光等其他燈態視同不受控（S-08）；燈態沒有反應延遲（S-11）。
12. 「隱含規則」沙盒的闖紅燈者在越過停止線 − 0.5 m 之前，只讓已在衝突區內的車，其他車也不讓它；越線後照一般規則（S-20）。
13. 「隱含規則」研究核心闖紅燈與黃燈承諾模組的空間檢查多加 1 m（`corridor-red-behavior.mjs:47`、`corridor-yellow-commitment.mjs:49`）。
14. 「隱含規則」舒適減速預設 min(2, braking) 寫在多處（第 6 節）。
15. 「隱含規則」閃黃讓路 14 m／1.5 s 寫死（C-24）。
16. 「隱含規則」研究核心的行人沒有對來車的空隙判斷，只看占用（C-33）。車的一側有行人到達預視（C-77，補充盤點時發現；原寫法「車也不判斷行人空隙」不正確）。
17. 「隱含規則」研究核心同一步內的先後，由 agent 陣列順序決定（C-32）推進迴圈與 C++ 批次都已逐行確認（C-32 的補充）。
18. 「隱含規則」沙盒的感知雜訊與分心和需求共用一條亂數串流（第 4 節）。
19. 「隱含規則」研究核心起動延遲與闖紅燈意願在 seed 相同時完全相關（第 4 節）。
20. 「隱含規則」沙盒的最小擬真度（預設）下，反應 0，整條隊列同時起動（S-11）。

## 8. 覆蓋範圍

| 狀態 | 檔案 |
| --- | --- |
| 全讀 | `studio/sandbox/profiles.js`、`directors.js` 的參數與判斷段、`engine.js` 的決策、縱向、死結、會車、繞行、行人段；`physics/traffic.js:41-68`；`research/corridor-longitudinal.mjs`、`corridor-leader-braking.mjs`、`corridor-driver-profiles.mjs`、`corridor-trait-draw.mjs`、`corridor-stop-setback.mjs`、`corridor-yellow-commitment.mjs`、`corridor-red-behavior.mjs`、`corridor-queue-start.mjs`、`corridor-filtering.mjs`；`corridor-world.mjs` 的閘門、准入、advance、改道、canReceive。補充盤點：`corridor-world.mjs` 的 `step()` 全部（:2399-3097）、`sampleLaneDelays`（:661-674）、`crossingPreviewLimit`（:1296-1322）、`openingAccelerationFactors`、`prepareCenteredBatch`、`prepareCenteredRuns`（:1398-1600）；`native/core/longitudinal.cpp:1-470`；`corridor-surface-patches.mjs`、`driver-visibility.mjs` |
| 逐行讀，略去驗證式（`requireValid`）與事件輸出行（補充盤點） | `corridor-driver-response.mjs`、`corridor-road-incidents.mjs`、`corridor-transit.mjs`、`corridor-parking.mjs`、`corridor-lane-change-restrictions.mjs`、`corridor-movement-clearance.mjs`、`corridor-stop-controls.mjs`、`signal-timeline.mjs`、`corridor-waiting-areas.mjs`、`corridor-waiting-queue-choice.mjs`、`corridor-waiting-transfer.mjs`、`corridor-rail-crossing.mjs`、`corridor-roadside-stops.mjs`、`corridor-emergency-response.mjs`、`corridor-emergency-junction.mjs`、`corridor-weather.mjs`（含驗證式與幾何，共 320 行；第 1 期盤點閘門，新規則 C-78～C-82 待簽核）。略去的驗證式只檢查過其中的數字門檻（都是 > 0 一類的有效性條件）。**第 2 期盤點閘門（2026-11-27）逐行讀，驗證式也讀，沒有略去**：`research/corridor-controls.mjs`（全檔 333 行）、`research/corridor-merge-guard.mjs`（全檔 479 行；先前的 :186-310 略讀也已補讀）、`research/corridor-native-occupancy.mjs`（全檔 457 行，含先前已讀的 :241-250）、`native/core/traffic_control.cpp`（全檔 355 行）、`research/corridor-yield.mjs`（全檔 206 行）；新規則 C-100～C-139 待簽核（§2.21） |
| 逐函式讀（第 1b 期盤點閘門，2026-11-27；行號照 e202746；函式清單與行號見 `docs/superpowers/research/2026-11-26-g27-p1b-results/inventory-gate.md`） | 沙盒 `engine.js`：`constructor`（:271-348）、`route`（:440-492）、`sampleHeadway`（:494-499）、`onRulesChanged`（:537-560）、`spawnVehicles`（:834-890）、`bodyFor`（:893-895）、`oncomingAtEntry`、`typeMix`、`spawnAgent`（:927-959）、`homeOffset`、`defaultOffset`、`spawnPedestrians`（:974-987）、`addPedestrian`（:990-1009）、`recordHistory`、`perceived`、`edges`、`perceptionRadius`、`observeNeighbors`（:1096-1132）、`isBlockingObject`、`mergeStandoff`、`passPedestrian`、`probeClear`、`driverLimits`、`decide`（:1198-1595）、`integrate`（:2583-2686）、`riderOutcome`（:2831-2870，只看亂數）；`profiles.js` 全檔；`path.js` 的 `crossings`、`insideRanges`、`segmentIntersection`、`pointInPolygon`（:110-160）；`scenarios.js` 的 `COMMON_SETTINGS`（:5-35）、crash 腳本（:509）、`sceneScenario.create`（:522-560）、`settingsFor`（:565-569）；`physics/traffic.js` 的 `friction`、`driverLimits`（:41-68）。研究核心：`corridor-yellow-commitment.mjs`、`corridor-longitudinal.mjs`、`corridor-leader-braking.mjs`、`corridor-trait-draw.mjs`、`corridor-driver-profiles.mjs`、`corridor-red-behavior.mjs`、`corridor-stop-setback.mjs`、`corridor-queue-start.mjs`、`corridor-stop-controls.mjs` 全檔；`amit-signal-motion.mjs` 的 `confirmedOnsetStep`、`queuedAtGreen`、`findLeader` 與常數（:1-105）；`corridor-lane-change.mjs` 的 `beneficialLeader`、`willingToCross`（:397-427）；`corridor-waiting-transfer.mjs` 的 `advanceWaitingTransfer`（:215-231）；`corridor-merge-guard.mjs` 的 `reserve`（:462-477）；`corridor-world.mjs` 的 `validateCorridorManifest`、`prepareScenario`、`reserveOccupancy`、`canReceive` 與輔助函式（:750-807）、`closedGate`、`signalSetbackGate`、`gateAhead`、`yieldApproachLimit`、`recordSafetyBrake`、`filteringStoppingClearance`、`crossingPreviewLimit`、`centeredGates`、`signalEntryPlan`、`openingAccelerationFactors`、`prepareCenteredBatch`、`advance`、`restoreFlowAgent`、`validateFlowFootprints`，以及 `step()` 的車輛迴圈（:3005-3076）；`corridor-native-occupancy.mjs` 的 `advanceNativeCenteredBatch`（:168-363）；C++ `longitudinal.cpp` 的 `moving_leader_speed`、`solve_longitudinal`、`advance_longitudinal_vehicle`（:60-101）、`advance_centered_batch`（:183-465）；`node_binding.cpp` 的 `solve`（:184-207）、`advance_longitudinal`（:859-885）。新規則 S-78～S-96（§2.24）、C-83～C-92（§2.19），待簽核 |
| 略讀 | `rules.js`、`path.js`；`corridor-taiwan-junction.mjs`、`corridor-all-way-stop.mjs`、`corridor-lane-change.mjs:190-330`、`corridor-single-lane.mjs:84-155`、`corridor-path-conflicts.mjs`、`corridor-crossings.mjs`、`corridor-seam-filtering.mjs`、`corridor-mobil.mjs`；`filtering.cpp` 的函式清單。第 2 期盤點閘門為了對照 C++ 雙胞胎，另外整檔讀了 `corridor-all-way-stop.mjs`、`corridor-taiwan-junction.mjs`、`corridor-single-lane.mjs`、`corridor-path-conflicts.mjs`；只有與 C++ 雙胞胎對應或程式讀到的決定才產生 C-132～C-139，這四檔的其餘規則（單線路段的聯合控制與緊急車回應優先、路徑衝突的幾何驗證等）仍留在本列，不算逐行盤點完成。補充盤點只讀了列出的行：`corridor-emergency-passage.mjs:13-24`、`:276-333`，`corridor-emergency-pullovers.mjs:15-32`、`:49-105`，`corridor-emergency-signal-plan.mjs:95-127` |
| 只掃描常數與函式名 | `corridor-emergency-curve.mjs`、`corridor-emergency-ribbon.mjs`（幾何，沒有看到駕駛門檻）；上列三個緊急車檔案的其餘行 |
| 範圍外，附理由 | `corridor-boundary.mjs`、`corridor-physics-feed.mjs`、`corridor-physics-return.mjs`：外部引擎與物理接管的介面，`step()` 中只看到它們給的速度上限、換車道請求，以及接回時速度 0；`native/core/longitudinal.cpp:471-531`（`visit_route_occupancy`、`project_route_occupancy` 與其批次版：路線占用的幾何投影，沒有駕駛規則）；各種 `*-demo.mjs`、`*-experiment.mjs`：示範與實驗腳本；`impact-*`、`corridor-tow-*`、`corridor-winch-pull.mjs`、`corridor-wheel-lift.mjs`：碰撞與救援物理；`import-*`、`view-scene.mjs`、`result-json.mjs`：工具 |
| 沒有讀（逐行），且是行為相關或可能相關 | 第 1–2 期擬合前必讀的五個檔案（`corridor-controls.mjs`、`corridor-merge-guard.mjs`、`corridor-native-occupancy.mjs`、`native/core/traffic_control.cpp`、`corridor-yield.mjs`）已於 2026-11-27 讀完，移到「逐行讀」列。第 3 期以後擬合前必讀：上列「略讀」的其餘檔案；`corridor-lane-change-geometry.mjs`、`corridor-destinations.mjs`、`site-turn-calendar.mjs`、`corridor-signal-fail-safe.mjs`、`range-sensors.mjs`、`pedestrian-network.mjs`、`corridor-roundabout-crossing.mjs`、`corridor-median-intrusion.mjs`、`corridor-japan-moped-turn.mjs`、`corridor-melbourne-hook.mjs`、`corridor-shoulder-reentry.mjs`、`corridor-pileup-response.mjs`、`corridor-mixed-junction.mjs`、`corridor-obstacle-handoff.mjs`、`corridor-recovery-*.mjs`；沙盒 `engine.js` 沒有列出的段落 |

沒有逐行讀的部分可能還有本文沒列的門檻。G27 設計（§2 的盤點閘門）規定：上表「略讀」「只掃描」「沒有讀」三列中該期的檔案讀完、新規則簽核之前，不做該期的擬合。第 2 期的檔案已讀完，C-100～C-139 待簽核。第 1b 期盤點閘門（2026-11-27）讀完 1b 要修改的函式，新規則 S-78～S-96、C-83～C-92 待簽核；`path.js`、`scenarios.js` 等只讀了列出的函式，其餘仍留在原列。

## 9. 缺口：使用者原則要求而兩套都沒有的情形

依〈2026-11-26 計畫修訂〉的四層結構（駕駛個性 × 車種 × 狀況修正 × 動態狀態），以下情形兩套引擎都沒有表示：

1. **依車種的個性分布**：沙盒的分布寬度、積極比例、闖紅燈比例不分車種；研究核心可依車種設範圍，但沒有車種專屬的維度，例如機車鑽到前面的傾向。
2. **特性間的相關**：沒有共同的潛在個性；沙盒只有 T 與 s0 完全相關，以及積極旗標的一組綁定；研究核心各特性獨立。
3. **黃燈的機率式停或過**：兩套都是確定的門檻，研究核心程式預設甚至沒有「通過」。
4. **停車位置的分布**：沙盒沒有參數；研究核心的分布選項（S2、S3）沒有保留，選定為 0。
5. **依等待時間降低空隙要求**（類似 SUMO impatience）：兩套都沒有。沙盒只有窄路占用的 12 s／40 s 等待優先，研究核心只有等待順序。
6. **狀況修正**：車流狀態、日夜、地點類型、周圍行人、執法都不改變任何行為參數。只有天氣改變速度上限與（沙盒的）時距。
7. **剛發生的事件**：沒有任何規則依「剛發生的事件」（例如剛看到事故、剛被超車）改變行為。
8. **研究核心的每步隨機**：沒有每步打瞌睡或感知誤差；沙盒的感知雜訊只在細緻擬真度。
9. **研究核心的反應延遲**：程式預設沒有。
10. **對旗手與警察的不遵從**：兩套都是確定的遵從；沙盒警察下的紅燈連 `ignoresRed` 也會停。
11. **研究核心的行人空隙接受**：行人與車都只看占用。
12. **沙盒的車道變換**：沒有模型。
13. **研究核心的借對向超車與倒車**：沒有規則。
14. **換道中止**（2026-11-26 使用者要求加入）：兩套都沒有。研究核心換道中同時跟原車道與目標車道的前車，取較近者（`corridor-world.mjs` 的 `targetSpacing`，等待原因 `lane_change_target`），所以目標車道前車急煞時換道車會跟著煞。但沒有中止或回原車道的規則。側向進度依沿路線的距離計算（`corridor-lane-change.mjs` 的 quintic），車停下時就停在換道途中：實測 4 m/s 時車身跨在車道線上，6 m/s 時車身已在目標車道內，但邏輯上仍在換道中（`docs/superpowers/research/2026-11-26-lane-change-target-brake-baseline.md`）。換道中目標車道前車被當成靜止的牆（`targetSpacing` 計入 `stationaryRoom`），所以在三個量測變體裡，換道車都沒有超過煞車能力。換道開始前的間距檢查只在換道區設定 `RELATIVE_BRAKING_GAP` 時，才考慮前車以自己的能力急煞。沙盒沒有車道變換（第 12 點）。列為 G27 D72，選項待寫。
15. **兩套引擎與 JS／C++ 的不一致（第 2 期盤點閘門找到，2026-11-27）**：
    - `unknown` 號誌燈態：研究核心視為關閉（`corridor-world.mjs:840-863`），沙盒 S-05 不限制。C-08 沒有列 `unknown`。歸 G29。
    - 拉鍊匯流的勝者：C++ `plan_zipper_merges`（`native/core/traffic_control.cpp:231-240`）用逐一比較取最佳，JS（`corridor-merge-guard.mjs:371-379`）用 `Array.sort`。比較式相同，但 1e-6 s 的 ETA 容差不可遞移，三個以上近乎同時到達的進口可能選出不同勝者；兩個進口時一致（JS 註解 `:10` 假設兩個）。是既有缺陷，不是行為規則；修正時兩邊改成同一個確定順序。

## 10. 規則計數

- 沙盒：`S-` 開頭的規則 98 條（S-01～S-97，加 S-40d）。S-51～S-55 是 G26 提議、2026-11-26 加入的（§2.20）。S-56 起是 G26 實作時發現的（§2.23）：S-56～S-64 照 D23、S-65 照 P25 已簽核（2026-11-26），S-66～S-77 待簽核。S-78～S-96 的 19 條是第 1b 期盤點閘門（2026-11-27）新增的（§2.24），待簽核。 S-97 是第 1b 期 Task 3 實作時發現的（§2.24），待簽核。
- 研究核心：`C-` 開頭的規則 138 條（C-01～C-99 共 97 條，C-15 拆成 C-15a、C-15b，另有 C-41s；C-26、C-31、C-43、C-46 不用；加上 C-100～C-139 共 40 條；加上 C-150 共 1 條）。其中 C-58～C-82 的 25 條是補充盤點新增的（§2.19）。C-83～C-92 的 10 條是第 1b 期盤點閘門（2026-11-27）新增的（§2.19），待簽核；C-93 是第 1b 期 Task 5 的靜止吸附（Ruling 1b-M），C-94～C-99 是第 1b 期 Task 6 新增（census-task-6.md，待簽核）。C-78～C-82 是第 1 期盤點閘門讀 `corridor-weather.mjs` 時新增的 5 條（視距啟用條件與眼高、抓地力的組合、濕路乾燥、光線透射率、抓地力的取樣位置），待使用者簽核。C-100～C-139 的 40 條是第 2 期盤點閘門（2026-11-27）新增的（§2.21），待使用者簽核；其中 C-108 只記有效性門檻，不是駕駛規則。C-150 是 AV 埠 P2 的車流檢查點防呆（§2.22，2026-11-27），待使用者簽核；C-150～C-169 保留給 P2。C++ 不另計，雙胞胎寫在 C-01、C-03、C-22、C-25、C-27、C-29、C-30、C-40、C-42 的位置欄，以及 C-112、C-121、C-126～C-128、C-132、C-134～C-137（§2.21 末尾有對照表）。
- 隱含規則 20 條（第 7 節），與上面的規則部分重疊。
- G12 F0：C-170～C-174 五條已簽核（2026-11-27）；C-175～C-180 六條是 G12-D13 (c) 的預設關開關，主控裁定 G12F0-N4 視為已簽核（§2.25）。加上這 11 條，研究核心 C- 規則合計 136 條（含 AV 埠 P2 的 C-150～C-154；合併 av-p2 時重算，2026-12-01）。
