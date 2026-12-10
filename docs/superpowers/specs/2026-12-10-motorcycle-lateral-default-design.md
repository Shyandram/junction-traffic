# 機車並排與鑽車縫預設啟動：設計（M1-design）

- **日期：** 2026-12-10。分支 `v10-moto`（由 `claude-md` 分出，基底 `a0312c44`）。
- **狀態：只有設計，沒有實作。** 沒有建置、沒有執行、沒有讀 `research/fixtures/` 的內容、沒有讀留出資料。以下所有「現況」都是讀程式碼得到的，行號指這個基底；每一條都標了行號，實作者動手前請先重核。
- **起因：** 使用者 2026-12-10：「機車並排鑽車縫應該預設啟動」。現在 C++ 核心裡同一車道的車（含機車）一律單列跟車；並排只發生在場景自己設定了鑽縫區的地方，而 AMIT 與安坑的評分場景都沒設（`docs/status/progress.json` 的 2026-12-09 紀錄）。
- **語言：** 文件用繁體中文，程式註解用英文。標記：[既有值]＝repo 內已有的值（附檔案行號）、[規格]＝已簽核規格、[引用]＝公開來源、[假設]＝本設計新定，簽核前不得宣稱有依據。

## 0. 結論摘要

1. **今天的真相：** 機車能不能鑽、能不能並排，完全看場景有沒有 `filtering` 區。預設情況下，車道內每一輛車（含機車）的「前車」就是前方最近、橫向範圍有重疊的那一輛；機車的車身只有 0.7 m，但所有車的橫向範圍預設都是「未記錄」，等於整條車道，所以不會因為窄就被放過。
2. **「預設啟動」的最小做法：** 在載入場景時，替每條「允許機車、有車道寬、有一段夠長的直線」的車道，自動產生等價於手寫的鑽縫區（車道邊緣區與相鄰車道之間的接縫區），然後沿用現有的鑽縫、接縫、跟車、煞車、接觸判定程式。新邏輯放新檔案 `native/core/world/moto_lateral.{h,cpp}`，`world.cpp` 只加小掛鉤。
3. **一個場景層級開關：** `closed_loop.motorcycle_lateral`，值 `"default"`（缺省）、`"off"`、`"on"`。`"off"` 讓輸出與今天逐位元相同，所有舊釘值在 `"off"` 下可重現。每條車道另有 `motorcycle_lateral: "off"` 可以禁用自動區。手寫的 `filtering` 區照舊，優先於自動區。
4. **三件事要補才安全（現況缺的）：** (a) C++ 的車道內鑽縫「回正前不檢查前後車煞停空間」，JS 版有（`research/corridor-filtering.mjs:151-171`），接縫版有（`world.cpp:2186-2197`），車道內版沒有；(b) 前車資格只認汽車（`filtering.cpp:58`、`world.cpp:2178`）；(c) 沒有「帶著側向偏移通過路口」的規則。
5. **範圍切割：** 彎道、路口內部、坡度車道、前後不對齊的相鄰車道不做（仍單列），理由在 §3.2。範圍內的是「直線進口道」，剛好是排隊與起步發生的地方。
6. **會變的東西：** 凡是含機車需求且車道允許機車的場景，輸出都會變。需要重釘的表與工具在 §6。
7. **要使用者決定的：** §8 的七題，每題都有建議值；其中「機車可以保持側向偏移直到停止線」（移到隊首）是最大的行為決定。

## 1. 現況調查

### 1.1 前車（leader）與間距怎麼選

- 一般車道裡，機車與汽車走同一條純量路徑：`advance_scalar_agent`（`world.cpp:2388`）。前方空間由 `query_room_ahead`（`world.cpp:323`）問占用索引：沿路線找 `from` 最小的占用列，列在 `nearest_interval`（`longitudinal.cpp:49-66`）裡被略過的只有三種：自己、已在後方的、以及「橫向分開」的。
- 「橫向分開」由 `laterally_separated`（`longitudinal.cpp:30-34`）判斷，**查詢的橫向下界是 NaN（未提供）就永遠不分開**。查詢的橫向範圍來自 `lateral_bounds`（`world.cpp:206-209`）：**場景沒有任何 `lane_filtering` 也沒有 `emergency_passages` 時，回傳全 NaN**。占用列的橫向範圍也來自同一個函式（`world.cpp:2841-2843`、`5324-5335`）。所以預設情況下橫向偏移與車寬都不能讓前車被放過：前方最近的那一輛永遠是前車。
- 批次路徑 `advance_centered_batch` 的每個路段 `LateralClearance` 欄在 `world.cpp:6238` 固定寫 `absent`（NaN），批次路徑根本不看橫向。批次只在 `can_batch`（`world.cpp:5952`）全部條件成立時使用，其中有 `scenario_->lane_filtering.empty()`、`crosswalks.empty()`、`junctions.empty()` 等；只要場景有一條鑽縫區，所有車（不只機車）都改走純量路徑。
- 車身：汽車 4.63 × 1.78 m，機車 1.8 × 0.7 m，大型車 2.5 m 寬，公車 2.49 m（`world/profile.h:49-54`）。
- **兩輛機車今天能不能並排？** 不能。(1) 預設兩輛機車的橫向偏移都是 0，各自對方的前車；(2) 手寫鑽縫區裡，候選前車必須是汽車：`filtering.cpp:58` 的 `!candidate[car_column]`，而 `car_column` 在 `world.cpp:229`、`269` 只對 `type == "car"` 寫 1；機車被鑽縫的對象不含機車；(3) 進場時不能帶橫向偏移：`scenario.cpp:2558-2561` 與 `stream.cpp:415-418` 對非零 `entry_lateral_offset_m` 直接丟錯（JS 版支援，`docs/motorcycle-filtering.md`「側移區內的進場車身檢查」）。結論：C++ 裡兩輛機車永遠一前一後。

### 1.2 鑽縫、接縫鑽縫、待轉區各改變了什麼

| 機制 | 載入 | 每步決策 | 對前車的影響 |
| --- | --- | --- | --- |
| 車道內鑽縫（`lane` 的 `filtering` 區塊） | `scenario.cpp:1171-1204`：需 `side`、`width_m`、`start_s_m`、`end_s_m`，兩點直線，z 相等；預設 `return_margin 4`、`edge_clearance 0.1`、`lateral_clearance 0.15`、`longitudinal_clearance 0.45`、`max_lateral_speed 0.8`、`max_filter_speed 4`、`lookahead 9`、`min_speed_advantage 0.5` | `world.cpp:2449-2480` 呼叫 `choose_motorcycle_filtering`（`filtering.cpp:23-104`）：後輪尾已過區段起點、離末端 ≥ 回正餘裕、有邊緣空間時，找前方 9 m 內、橫向重疊、速度比自己可能速度慢 0.5 m/s 以上的汽車；車速 ≤ 4 m/s 才側移；側移到 `±(車道寬/2 − 0.1 − 半車寬)`；通過後（車尾越過前車車頭 + 0.45 m）回正；側移中 `filter_gate = 區段末端 − 車頭`（硬停等）、速度上限 4 m/s | 機車的查詢帶變成「這一步掃過的橫向範圍」（`world.cpp:2577-2578`），與占用列橫向分開（含 0.15 m 淨距）的前車被略過。汽車在區段末端前 13 m（回正餘裕 + 前視）內把橫向範圍改成整條車道（`world.cpp:2580-2589`，登記簿 N-082），讓機車有地方回位 |
| 接縫鑽縫（兩條相鄰車道各有 `filtering`，互指 `seam_lane_id`） | `scenario.cpp:2025-2050`：兩條都要有車道寬、2 點直線、起訖相同、側向間距**恰等於**兩寬平均（容差 1e-8）、z 相等；每條車道最多一個接縫 | `plan_seam_filter`（`world.cpp:2143-2212`）：側移到車道線上（`±車道寬/2`），車身同時占兩條車道；前車限汽車（`world.cpp:2178`）；被夾（兩側都有車）就退回；回正前檢查前後車煞停空間（`world.cpp:2186-2197`）；接縫另一側的占用由 `reserve_seam_filter`（`world.cpp:2214-2231`）以相鄰車道的路線寫一份 | 相鄰車道的汽車以自己的橫向範圍查詢，接縫上的機車在它那條車道的投影範圍與汽車分開時被略過 |
| 待轉區、機慢車停等區（`waiting_areas`） | `scenario.cpp:1828-1925` | 格位制：依序填、停在格位中心、等出口號誌（`world.cpp:2663-2706`） | 與橫向偏移系統無關，用格位與保留區，不改前車選擇 |

另外：`scripted_lateral` 與 `interaction.sidestep` 走 G26 後軸運動學（`ensure_lateral_state`，`world.cpp:2307-2316`），它每步把 `lateral_offset_m` 覆寫成 `lateral->axle.d_out`（`world.cpp:6078`）。兩套橫向機制不能同時作用於同一輛車。

### 1.3 阻擋「在任意車道啟用」的限制（逐項）

| # | 限制 | 位置 | 對預設啟動的意義 |
| --- | --- | --- | --- |
| L1 | 區段要有 `filtering` 區塊，且車道是 2 點直線、z 相等 | `scenario.cpp:1198-1204`、JS 同規則 `research/corridor-filtering.mjs:57-62` | 必須由載入器自動產生；多點直線可以取最長直段，彎道與坡度車道不做 |
| L2 | 區段範圍 `start < end < 車道長`，`return_margin < end − start` | `scenario.cpp:1199-1201` | 自動區要自己滿足；`end = 車道長` 不被允許，所以「保持偏移到停止線」要加 `open_end` 欄位（§3.3 D4） |
| L3 | 車道寬 `width_m` 用 `min(filtering.width_m, lane.width_m)`；沒有車道寬就不能做接縫 | `scenario.cpp:1183-1184`、`2031` | 沒有 `width_m` 的車道不產生區 |
| L4 | 一條車道最多一個 `filtering`、一個接縫對象；接縫要成對、起訖相同 | `scenario.cpp:2032-2035` | 三線道的中間車道需要左右各一個接縫；結構要放寬為「每側一個」 |
| L5 | 接縫要求側向間距恰等於兩寬平均（1e-8） | `scenario.cpp:2037-2044` | 真實地圖的車道不會剛好貼合；自動導出要有容差並用量到的間距當 `shift` |
| L6 | 區段不得與同層停止線、行穿線相交（JS 編譯期檢查，容差 0.30 m） | `research/corridor-filtering.mjs:46-68`；C++ 沒檢查 | 這條規則會讓機車到不了停止線；「移到隊首」要明確放寬它（§3.3 D4、§8 Q1） |
| L7 | 區段末端要回正，汽車讓出整條車道 | `filtering.cpp:40`、`world.cpp:2580-2589` | 汽車在最後 13 m 的橫向範圍是整車道，機車在排隊的車尾就被擋住，到不了隊首 |
| L8 | 偏移只在 `lane_filtering.find(lane_id)` 找到的路段更新；其他路段（路口移動段、無區的車道）`filter_offset` 保持進入時的值 | `world.cpp:2440`、`2449-2452` | 帶著偏移離開區段的機車會永遠偏著；目前靠「區段末端必須先回正」避免，`open_end` 開了就需要在其他路段緩回（D5） |
| L9 | 換道：`has_lane_change` 的機車不鑽縫；但換道**不**檢查偏移是否為 0（只有 `agent.lateral`、`lateral_targets` 會延後，`world.cpp:5394-5397`）；改道與待轉區選道已檢查偏移（`world.cpp:5100`、`1957`） | 同左 | 偏移不為 0 的機車要延後換道並先回正（D7） |
| L10 | 匯流守門員／仲裁器按路線位置，不看橫向（`merge_guard`、`merge_arbiter`） | `world.cpp:2849-2853` | 偏移不改變位置序，但「並排進匯流」會破壞它們的先後假設；匯流來源車道不做自動區 |
| L11 | 信號與停止線：閘門以車頭位置計（`gate_ahead`，`world.cpp:2660-2662`），機車與汽車一樣停在線前 | 同左 | 不需改；偏移的機車可以停在線上，隊首的機車車頭可以超過隊首汽車的車頭（汽車停線前保留靜止間距） |
| L12 | 剎車能力與 G21：每步減速度 ≤ `grip × min(b, 0.92 g)`（`world.cpp:41-46`，觀測器 `research/v09/g21-observer.mjs:15-22`）；`free_speed` 的 `max(speed − braking·dt, …)` 下限保證上限速度（`world.cpp:2573-2575`）；`advance_longitudinal_vehicle` mode 1 在煞不住時回報 overrun，不超過能力（`world.cpp:2790-2800`） | 同左 | 結構上不會超過能力；但橫向回正「突然讓一輛近車變成前車」會造成 overrun 事件（接觸），是 §1.4 的 (a) |
| L13 | 接觸判定用實際車姿（`apply_lateral_pose`，`world.cpp:1585-1596`，沿路徑法線偏移），不依賴橫向占用模型 | 同左 | 計畫的 0.15 m 側向淨距若成立，不會產生接觸；彎道上法線偏移與占用模型的橫向座標略有出入（外側車道更長） |
| L14 | 串流欄位：`lateral_offset_m` 只在非零或有 `lateral` 時輸出（`world.cpp:7765`、`stream.cpp:1311`）；事件 `filter_start`、`filter_pass`、`filter_end`、`seam_filter_*` 已存在 | 同左 | 不需新欄位；事件量會增加 |
| L15 | `lane_filtering.empty()` 同時是五處的總開關：橫向範圍、列速度、流量檢查點資格（`world.cpp:3910`）、`held_rest` 稽核（`4084`）、批次資格（`5952`） | 同左 | 把自動區放進同一張表（載入時），這五處自動跟著；有鑽縫區的場景不支援流量檢查點，這個既有限制照舊 |
| L16 | 汽車（批次路徑）完全不看橫向（L1.1） | `world.cpp:6238` | 場景裡有機車需求時，批次路徑關閉（與今天有手寫區的場景相同）；沒有機車需求的場景維持批次，輸出不變 |

### 1.4 已知缺口（動手前要補）

(a) **車道內鑽縫的回正沒有「前後車煞停空間」檢查。** JS：`corridor-filtering.mjs:151-171`（`rearClearance`、`frontClearance`），文件 `docs/motorcycle-filtering.md`「回正時保留後車煞停空間」與「連續慢車與回併前方的煞停空間」記錄原版在合成矩陣裡有 8 次與 18 次安全截步，修正後為 0。C++ 車道內路徑（`filtering.cpp:93-101`）只檢查 0.45 m 縱向淨距與橫向重疊。接縫路徑有（`world.cpp:2186-2197`）。預設啟動前要把它補進車道內路徑，否則「回正」會在擁擠時製造 overrun。
(b) **前車資格只認汽車**：機車、公車、大型車、自行車都不會被鑽。
(c) **進場不能帶偏移**（§1.1）：兩輛機車在車道入口處不能並排進場，入口仍是單列。這個限制本設計不解（§8 Q6）。
(d) **N-081、C-83（接縫停車淨距）在登記簿「未簽核」**（`docs/superpowers/research/2026-12-09-g27-cpp-rule-inventory.md` N-081）。預設啟動等於把它變成預設行為，需要簽核或明確標成 [假設]。

### 1.5 G27 登記簿與文獻已有的規則與參數

| 項目 | 內容 | 狀態 | 來源 |
| --- | --- | --- | --- |
| D43 機車鑽車與停止線滲透 | 建議 (b)：機車專屬兩個維度「往前鑽」、「側向餘裕」；**可鑽的地方改成「幾何容許，且沒有禁止標線」，沙盒與研究核心兩套一致**（今天沙盒任何道路都可以，研究核心只在標了 `filtering` 的路段） | 已簽核（2026-11-26） | `docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md` §4.9 D43、§4.10 |
| C-40 / N-080 | 預設值：側向速度 0.8、鑽縫速度 4、邊緣淨距 0.1、側向淨距 0.15、縱向淨距 0.45、前視 9 m、回位餘裕 4 m、最小速度優勢 0.5；前車是速度 < min(4, 巡航) − 0.5 的汽車 | 已簽核；數值是具名常數，D43 要求日後改成分布（需擬合，現在不做） | `docs/superpowers/research/2026-12-09-g27-cpp-rule-inventory.md` N-080；`docs/motorcycle-filtering.md` 開頭「全部參數是合成基準值」 |
| C-41s / N-081 | 接縫鑽縫、被夾退回、停車淨距 `gap + v·max(dt, 時距) + v²/(2·減速度)` | C-41s 已簽核，C-83 待簽核 | 同上 N-081 |
| N-082 | 汽車在區段末端前讓出整條車道 | 已簽核（確定規則） | 同上 N-082 |
| S-28～S-32（沙盒） | 沙盒的繞行條件、通過選項（側向淨距 `clearance + 0.012 v`）、預設側向位置（機車靠右 `車道寬/2 − 半車寬 − 0.45`） | JS 引擎，凍結；D43 要求改成每車因子 | `docs/superpowers/research/2026-11-26-g27-rule-inventory.md` 200–204 行 |
| D44 / C-53、C-73～C-75 | 待轉區格位與換道 | 已簽核 | 同 D43 |
| 法規 | 紅燈時不得插入「車道間」（安全規則 §102 第 1 項第 12 款）；同車道內前行是否算「插入」沒有明說；會車與超車側向間距下限 0.5 m（§100、§101）；停等區規則 | [引用] K1 B3、A9 | G27 設計 §4.10 |
| 其他模擬器 | SUMO SL2015 子車道 `minGapLat` 0.6 m、`lcSigma` 0；Vissim 同車道內超越、側向距離隨速度內插再乘常態因子；Aimsun 非車道式 | [假設：參數名待依公開文件核對]（原文已如此標） | G27 設計 §4.10（K4 §1、§3.5、§4.5） |
| 現地方向證據 | 空拍 A03 的低速超越，67 次全部從汽車右側通過 | [引用] `docs/motorcycle-filtering.md`「擴大空拍觀測與低速回併檢查」；該文也列了 A04、A05 的數字，**在 G15 帳本裡 A04、A05 是留出資料**（已用 grep 核對帳本角色：`amit-A04-*`、`amit-A05-*`、`amit-A06-*` 為 holdout，`amit-A02-*` 與 `amit-A01` 為 development，`amit-A03-*` 為 calibration），本設計**不使用** A04、A05 的任何數字 | 帳本 `research/fixtures/g15/data-ledger.json`（只讀 id 與 role） |

**未涵蓋的事：** 登記簿與文獻都沒有「預設情況下機車何時、往哪側、以多大機率鑽」的校準值，只有確定的觸發條件（慢車、有空間）。本設計不引入機率，不新增擬合參數。

## 2. 「預設啟動」的定義

在 `closed_loop.motorcycle_lateral` 為 `"default"`（缺省）時，對每條**允許機車、有車道寬、含一段足夠長的直線**的車道，機車可以：

- (a) **並排：** 前方是比自己慢的車（汽車、機車、大型車皆可，§3.3 D1），而車道寬夠，就沿車道右緣或在車道線上側移通過；通過時與前車並排，停在隊裡時也維持並排（例如停等時兩輛機車一左一右）。
- (b) **鑽車縫：** 在相鄰兩條同向車道的接縫上，車身跨兩條車道前進。
- (c) **移到信號隊首：** 在直線進口道上，機車保持偏移一直走到停止線，停在隊首汽車旁（D4）。

**範圍之外（本版不做）：** 自由流（> 4 m/s）中的超越（`max_filter_speed 4` 是既有上限，高速同車道超越需要另外的模型與校準）；習慣性側向偏好（D43 的 z₄、S-32）；入口並排進場（C++ 拒絕非零進場偏移）；彎道、路口內部、坡度車道；沒有 `width_m` 的車道。這些都明確寫進使用者回報，不是遺漏。

**能鑽到什麼程度（用既有數值算，沒有擬合）：**

- 車道邊緣鑽過一輛汽車：機車內緣 = `W/2 − 0.1 − 0.7` 要 ≥ 汽車半寬 0.89 + 淨距 0.15，得 **W ≥ 3.68 m**。3.5 m 的車道邊緣鑽不過汽車（與 `docs/motorcycle-filtering.md` 掃描一致：3.2 m 全無，3.8、4.5 m 可）；但鑽得過機車（機車半寬 0.35）。
- 兩輛汽車各在 W 寬車道中央：接縫寬度 = `W − 1.78`，機車需 `0.7 + 2×0.15 = 1.0` m，得 **W ≥ 2.78 m**。所以 3.5 m 車道上的「鑽車縫」是可行的，也是這個功能對一般市區道路真正有用的部分。
- 大型車（2.5 m）旁：接縫 `W − 2.5`，3.5 m 車道上只剩 1.0 m，剛好不夠，不會鑽。

## 3. 設計

### 3.1 開關與覆寫（反向相容）

- **場景層：** `closed_loop.motorcycle_lateral`：
  - 缺省或 `"default"`：自動導出。
  - `"off"`：不導出，也不啟用任何新規則；**輸出與基底逐位元相同**。實作要求：所有新分支都包在 `scenario.moto_lateral != Off` 之內，新結構欄位預設值等於舊行為。
  - `"on"`：與 `"default"` 相同，但不做「載入時有機車需求」的檢查（給外部車流、串流到達的封包，§3.2 的啟用條件）。
- **車道層：** 車道物件可加 `"motorcycle_lateral": "off"`，只禁用該車道的自動區（例如有禁止標線、路肩施工）。手寫的 `filtering` 區塊永遠優先：該車道不再導出，也不被覆寫；與它指定的接縫對象互相的檢查不變。
- **允許清單：** `validate_closed_loop_keys`（`scenario.cpp:210-251`）加 `"motorcycle_lateral"`；舊核心會拒絕帶這個鍵的封包，所以「舊釘值在 off 下重現」只能用新核心。
- **與 `behaviour_legacy` 的關係：** 兩者獨立。G15 評分設定（R20）用 `behaviour_legacy: "pre-g27"`（`research/v09/baseline-field.mjs` 檔頭），預設啟動在 `phase_1b == false` 下也必須能跑（接縫路徑的 `contact.offer` 只在 `phase_1b`，`world.cpp:2774`；其餘不依賴）。**不**讓 `pre-g27` 隱含 `off`（§8 Q5）。
- **啟用條件（載入時，不是逐步）：** 模式不是 `off`，且封包的靜態需求（`scenario.requests`）裡至少一筆 `type == "motorcycle"`，或模式為 `"on"`。理由：(1) 沒有機車的封包（長程高速公路、行人、號誌基準）整個輸出必須不變，且保持批次路徑；(2) 逐步判斷要把 `lane_filtering.empty()` 的五個地方（L15）全改成逐步旗標，掛鉤太大。外部車流與串流到達（`synchronous_boundary`、`external_flow`、`live_controls`）的封包用 `"on"`。

### 3.2 自動區導出（新檔 `native/core/world/moto_lateral.{h,cpp}`，載入時執行）

輸入：已建好的車道網路與車道輸入。輸出：寫進現有的 `scenario.lane_filtering` 與 `scenario.seam_filtering`（讓 L15 的五個開關與既有查詢自動生效），每個自動項目帶 `derived = true`。

1. **直段：** 對每條候選車道取多點中心線的**最長直段**：連續頂點，所有中間點到端點連線的水平距離 ≤ 0.05 m，相對高度差 ≤ 0.05 m，長度 ≥ 15 m。[假設：0.05 m、0.05 m、15 m；現有 C++ 要求 z 恰等（`scenario.cpp:1198`）、JS 驗收容許 0.30 m 比對標線高度（`corridor-filtering.mjs:11`、`docs/motorcycle-filtering.md`）。15 m 取自「回位餘裕 4 + 前視 9 + 至少 2 m 可用」。] 區段起訖用車道站號（沿路線的 3D 弧長，與 `agent.position − part.offset` 同一座標）。
2. **接縫：** 對每對同向、平行（夾角 ≤ 1°）的車道，兩者都在上一步有直段、都允許機車、都有車道寬，且側向間距與兩寬平均的差 ≤ 0.10 m [假設：1°、0.10 m]，直段起點的沿向差 ≤ 0.5 m [假設]。接縫區間取兩個直段的交集（用 A 的站號）；`shift` 用**量到的**間距（不是平均值；現有程式 `scenario.cpp:2049` 也用量到的 `−across`）。同一側有多個候選取間距誤差最小者。反向車道、不同高度、不平行者不產生。
3. **邊緣區：** 沒有同向「右」鄰車道的車道，產生一個右側邊緣區（`side = right`）。左側只在有左鄰同向車道時用接縫，**不**產生左側邊緣區（左邊是中央線或對向）。[假設：理由是現地方向證據全部從右側通過（§1.5），以及不跨對向。]
4. **排除：** 車道有手寫 `filtering`、`emergency_passage`、`waiting_area`（持有與進場車道）、`single_lane` 區段、匯流區（`merge_guard`／`merge_arbiter` 輸入）、停車設施、路邊停車、封閉、公車停靠：整條不產生。車道有換道區（`lane_change` zones）：區段扣掉換道區前後各 13 m（回位餘裕 + 前視），取剩下最長且 ≥ 15 m 的一段。[假設：保守排除，之後可以逐項放寬。]
5. **`open_end`：** 直段終點在車道終點 0.5 m 內，且該車道所有後繼都是路口移動段（`SegmentLocation::Kind::Movement`）時，`open_end = true`（D4）。否則維持現有的閉合末端（回正餘裕 4 m）。
6. **覆寫：** 每條車道依 `motorcycle_lateral: "off"` 取消。導出結果與涵蓋量（有區的車道數與總長、接縫數）寫進診斷，不進串流。
7. **彎道與多段車道的理由：** 現有占用模型以車道站號為橫向座標系；接縫鑽縫假設相鄰兩車道站號一一對應（`world.cpp:2228-2229` 直接把 `agent.position − part.offset` 套到相鄰路線）。彎道上相鄰車道弧長比是 `(R−d)/R`，7% 的差在 60 m 就有 4 m 偏差，不可接受；邊緣區在單一車道內沒有這個問題，但彎道車姿的法線偏移與車道站號的對應沒有驗證過（L13）。所以彎道、路口內部不做，維持單列；多點直線車道只取最長直段。這是範圍切割，不是技術上做不到。進口道的直段（排隊與起步發生處）涵蓋；涵蓋量由 T1 回報。

### 3.3 行為規則（逐條，新規則皆標 [假設]，簽核見 §4）

- **D1 前車資格擴大。** `FilteringInput` 新增 `leader_mask`（預設只有汽車）。占用列的 `car_column` 在自動模式下寫車種代碼（0＝非車、1＝汽車、2＝機車、3＝大型車與公車、4＝自行車；汽車仍寫 1）；`filtering.cpp:58` 改成查遮罩。手寫區的遮罩維持只有汽車，所以對它行為不變。接縫路徑的 `row.is_car`（`world.cpp:2178`）同理，在 `OccupancyIntervalInfo`（`world/lane_change.h:219-240`）加車種代碼。自動區的遮罩＝全部車種，行人、物體、事故、路邊停車不算。 [假設]
- **D2 邊與順序。** 右接縫優先，其次左接縫，最後右邊緣；已有偏移的車只用偏移正負號對應的那一個。 [假設：右優先的依據是 A03 的方向證據，§1.5]
- **D3 回正前後車煞停空間（補缺口 a）。** 在 `moto_lateral.cpp` 新增一個函式，移植 JS 的 `rearClearance`／`frontClearance`（`corridor-filtering.mjs:151-171`）與接縫版的 `stopping`（`world.cpp:2154-2156`、`2186-2197`）到車道內路徑。只在 `motorcycle_lateral != off` 時啟用，包含手寫區（`off` 時逐位元不變）。
- **D4 保持偏移到停止線（移到隊首）。** `open_end` 區沒有回正餘裕、沒有 `filter_gate`（區段末端不當硬停等）、汽車在末端前不改成整車道的橫向範圍。機車停在停止線閘門（既有，L11），可以與隊首汽車並排，車頭可以超過汽車車頭。**這違反 JS 的「區段不得與停止線相交」規則（L6）**，因此是明確的行為決定（§8 Q1）。 [假設]
- **D5 緩回。** 機車偏移不為 0，且目前所在路段沒有涵蓋它的區（路口移動段、無區車道、區段之後）：每步以 `max_lateral_speed`（0.8 m/s）朝 0 移動，受 D3 的檢查與橫向占用（`filtering.cpp:93-101` 的掃掠重疊測試）限制，被擋就維持。新函式 `ease_offset`，不用抽籤。速度上限維持 4 m/s 直到偏移歸零（既有 `speed_limit`）。 [假設：速率取既有值，路口內沒有量過]
- **D6 排他。** 機車有 `agent.lateral`（G26 後軸運動學）或 `sidestep` 時不啟動鑽縫；偏移不為 0 時不啟動 `select_sidestep`（`world.cpp:2318-2323` 加一條）。 [假設]
- **D7 換道與改道。** 偏移不為 0 的機車：換道請求以 `"deferred"`、原因 `"lateral_offset"` 延後（跟 `agent.lateral` 的延後同一處，`world.cpp:5394-5397`）；有換道意圖或必須換道（`has_lane_change_intent`、`required_transfer`）時，鑽縫不啟動並開始回正（接縫版已有 `!agent.required_transfer`，`world.cpp:2181`）。 [假設]
- **D8 載入多接縫。** `seam_filtering` 由「每車道一個」改成「每側一個」（右、左），手寫的仍只用一個位置。`plan_seam_filter` 與 `reserve_seam_filter` 依偏移正負號選用。 [假設：結構變更，沿用既有演算法]

### 3.4 與其他子系統的互動

- **號誌與停止線：** 不改；機車的 `gate_ahead` 以車頭計。D4 讓機車在紅燈時可以並排停在隊首，綠燈起步時 D5 在路口移動段上緩回。**風險：** 路口內衝突區的掃掠是依中心線路徑加最大車寬編譯（`docs/amit-parallel-through.md` 描述編譯方式：每個車身邊緣外加 0.125 m），偏移到 1.3 m 的機車前 1.6 s 可能超出它。測試場景要有直行加左轉衝突（§5 S1）。
- **換道：** D7。換道區與自動區互斥（§3.2 步驟 4）。
- **匯流守門員與仲裁器：** 匯流來源車道不產生區，所以匯流區內不會有偏移機車；進入匯流區前的車道若有偏移，D5 緩回，區段在匯流區前 13 m 結束（與換道區一樣的扣除）。
- **待轉區、停等區：** 該車道不產生區，手寫格位制不受影響。
- **碰撞與接觸：** 偏移只改變車姿，接觸判定仍用車姿（L13）；0.15 m 側向淨距在規劃裡保證，所以預期**沒有新的車與車接觸**，這是 §5 的驗收項。回正造成的 overrun 靠 D3 避免。
- **剎車能力閘門（G21）：** 沒有新的減速途徑；`filter_cap` 與 D5 只降低目標速度，下限仍是 `speed − braking·dt`（L12）。驗收見 §5。
- **串流與 Studio：** 欄位不變（L14）；事件量增加。Studio 的 `lateral_offset_m` 已被 `core-frame-adapter.js`、`scene-builder.js` 讀取，不應需要改，但要做一次瀏覽器煙霧測試（自己的埠，不用 4400）。Studio 沙盒 C++ 路徑預設隨核心啟動；加一個「關閉機車並排」的實驗室開關是後續介面工作（不在本設計）。
- **批次路徑：** 有機車需求的封包整個走純量路徑（L16），與今天有手寫鑽縫區的封包一樣；`can_batch`（`world.cpp:5952`）不改，因為 `lane_filtering` 非空自然關閉。可能的效能代價由 T3 量測（§8 風險 R2）。

### 3.5 隨機數

**不抽任何隨機數。** 所有決定是確定的函式（平手用既有的車輛標籤比較，`filtering.cpp:16-20`）。非機車車輛沒有任何新抽籤；D43 的每車側向餘裕因子（z₄）需要擬合，不在本版。串流鍵不變。

## 4. 參數與登記表（先登記，後執行）

| 參數 | 值 | 來源 |
| --- | --- | --- |
| 側向速度上限 | 0.8 m/s | [既有值] `scenario.cpp:1192`；N-080 |
| 鑽縫中的速度上限 | 4 m/s | [既有值] `scenario.cpp:1193`；N-080 |
| 前視、回位餘裕 | 9 m、4 m | [既有值] `scenario.cpp:1194`、`1188` |
| 邊緣淨距、側向淨距、縱向淨距 | 0.1、0.15、0.45 m | [既有值] `scenario.cpp:1189-1191`；N-080。**不是現地校準值**（`docs/motorcycle-filtering.md`：「全部參數是合成基準值」）；法規的會車、超車下限 0.5 m 針對超車，鑽縫是否適用屬灰區（K1 B3） |
| 最小速度優勢 | 0.5 m/s | [既有值] `scenario.cpp:1195` |
| 機車與汽車車寬 | 0.7、1.78 m | [既有值] `world/profile.h:49-50` |
| 接縫停車淨距 | `gap + v·max(dt, 時距) + v²/(2·減速度)` | [既有值] N-081（C-83 待簽核） |
| 直段容差（水平 0.05 m、高度 0.05 m）、最短 15 m | | [假設] |
| 相鄰車道：夾角 ≤ 1°、間距容差 0.10 m、起點沿向差 ≤ 0.5 m | | [假設] |
| 邊與順序：右接縫、左接縫、右邊緣；不做左邊緣 | | [假設]，右優先有 A03 方向證據 |
| 前車資格：全車種（行人、物體、事故除外） | | [假設] |
| D3 回正檢查 | 同 JS／接縫版 | [規格]（JS 已簽核的行為移植）；啟用範圍是 [假設] |
| D4 `open_end`：保持偏移到停止線 | | [假設]，違反 L6，待 Q1 |
| D5 緩回速率 | 0.8 m/s | [假設]（借用既有側向速度上限） |
| 換道區、匯流區前的扣除距離 | 13 m | [假設]（= 回位餘裕 4 + 前視 9） |
| 啟用條件：靜態需求有機車 | | [假設] |

**簽核方式：** 這張表在本文件提交時就是「執行前登記」。使用者簽核前，所有 [假設] 值只能用在驗證與報告，不得拿來宣稱校準。依「決定時附建議」的流程，Claude 可以先依建議值實作，並把每一條記入給使用者否決的日誌。

**不做的事：** 不擬合；不引入機率；不改 D43 的 z₃、z₄；不調整任何既有常數。若做 0.15 以外的淨距敏感度（例如 0.3、0.5 m），是另開的報告項，不在本版的必做清單。

## 5. 測試與關卡（最少的關鍵案例，只用自由來源）

新檔放 `research/v10/`；單元測試用新的原生測試執行檔（模仿 `native/core/world/smoke/behaviour_sampler_test.cpp` 與 `research/v09/behaviour-sampler.test.mjs` 的做法）。

**單元（原生，不需世界）：**

- U1 區段導出：2 點直線；多點含彎道（只取直段）；彎道整條無區；坡度車道無區；無 `width_m` 無區；不允許機車無區；手寫 `filtering` 不被覆寫；`motorcycle_lateral: "off"`；三線道中間車道左右接縫；相鄰間距超出容差無接縫；反向鄰車道無接縫；有換道區的車道被扣除；匯流來源車道整條排除；`open_end` 判定（後繼為路口移動段與為車道各一）。
- U2 前車資格：同一輸入下，自動區的遮罩對機車前車、公車前車的決定；手寫區（遮罩只有汽車）與現有函式在 10,000 組隨機輸入上輸出逐位元相同（與 `filtering.cpp` 現況做對照，保存一份舊函式拷貝在測試裡）。
- U3 D3 回正檢查：後車太近時維持偏移；前車太近時維持偏移；與 JS 參考的同題比較。

**場景（合成，用 CLI 重播）：**

- S1 **紅燈排隊混流：** 兩條 3.5 m 直線進口道、紅燈 30 s、每道排 6 輛汽車再來 8 輛機車，後接直行與左轉衝突。通過標準：(i) 紅燈期間至少有機車的車頭超過隊首汽車的車頭，且至少一對機車與汽車縱向重疊、側向淨距 ≥ 0.15 m；(ii) 綠燈後機車通過路口，沒有死鎖，全部旅次完成；(iii) 逐幀車身無重疊（用既有的接觸事件與掃掠核對，樣式同 `docs/motorcycle-filtering.md` 的「逐步核對」）；(iv) G21 觀測器零違反。
- S2 **兩線道中等流量直線：** 一條 300 m、兩線道、合成需求中等流量（例如每車道 600 veh/h，機車 30%）、跑 600 s。通過標準：鑽縫事件數 > 0；車與車接觸數 = `off` 組（預期 0）；G21 零違反；全部旅次完成。
- S3 **關閉重現：** S1、S2 各用 `"off"` 跑，輸出與以 `claude-md` 基底建的核心逐位元相同（兩個核心各建一次，比 `stream_sha256`）；另外 T2 基準表在 `--moto-off` 下 18／18 相同（§6）。
- S4 **G21 重跑場景：** 用 `research/v09/g21-rerun.mjs run --column baseline` 在預設啟動下重跑，覆蓋 `A02-01..03`（development）與 `A03-01..03`（calibration，不是留出）；硬關卡 T17-4（每車每步減速度 ≤ 能力 + 1e-9）必須為 0。這六段是現場資料封包，由該工具依帳本讀取，設計與測試不直接讀它們。
- S5 **Studio 煙霧：** 自己的埠啟動，載入 S1，確認機車有側向偏移並被畫出；不使用 4400。

**只報告、不當閘門（失敗就失敗，如實列出）：** 用現有的 `frozen-params-v1`（`research/v09/results/frozen-params-v1.json`，`research/v09/frozen-params.mjs`）與現有計分工具，在同一個核心上跑 `off` 與預設兩組：

- AMIT：開發片段 **A02-01..03**（帳本角色 development），用 `research/v09/baseline-field.mjs amit --clips A02-01,A02-02,A02-03`（`pre-g27` 與 `off` 兩種設定，與 T7 相同）與 `g21-rerun.mjs --column frozen` 的子集（種子 42–46）。回報三個指標（`stop_distance_w1_m`、`green_to_move_w1_s`、`lead_mae_s`，`g21-rerun.mjs` 的 `METRIC_NAMES`）、鑽縫事件數、機車縱向重疊的並排對數。
- 安坑：開發日，用 `research/v09/baseline-field.mjs ankeng --days ankeng-2025-03-17,ankeng-2025-04-07`（帳本角色皆為 development，已核對）；回報兩站的流量 WAPE 與速度 MAE。
- 留出資料、A03 以外的 AMIT 片段（A04、A05、A06）、安坑 05-05／05-12／05-19、NGSIM、US-101：**一概不碰。**
- 不做新擬合；結果是前後差，不是通過或失敗。每次重工作業在 `flock /tmp/junction-heavy.lock` 與 thermal-run 之下，一次一個。

## 6. 哪些釘值與基準表會變、怎麼重釘

**原則：** 先證明「關閉時完全不變」，再重釘「預設時的變動」，每一列變動寫明原因（同 `docs/superpowers/research/2026-12-09-v09-repin.md` 的做法）。

1. **新增 `--moto-off` 選項**（新檔 `research/v10/baseline-hashes-moto.mjs` 包住 `research/v09/baseline-hashes.mjs`，不改舊檔）：對每個封包注入 `closed_loop.motorcycle_lateral: "off"`；與 `--legacy-keys` 一樣，`stream_sha256` 要先丟掉這個鍵再雜湊（`research/v07/baseline-packages.mjs` 的 `streamSha256` 要多丟 `motorcycle_lateral`，這是那個檔案唯一要動的地方）。**驗收：** `research/v09/baseline-hashes-t2.json`（15 個封包加 3 個長程執行，T2 後的預設鍵表）在 `--moto-off` 下 18／18 `identical`；`research/v09/baseline-hashes.json`（T0 表）在 `--moto-off --legacy-keys` 下 18／18 `identical`。
2. **預設下的新表：** `research/v10/baseline-hashes-moto.json`。預期**不變**（沒有機車需求）：`collision`、`lanechange`、`signal`、`rail`、`crash-ped`、`xwalk-signalised`、`xwalk-itinerary`、三個長程執行。預期**可能變**：`crash-moto`（一輛機車，`research/v07/baseline-packages.mjs:62-68`；它是前車，自己沒有前車，輸出可能仍相同）、`junction-s1`、`junction-s2`、`junction-s3`、`multilane-heavy30-s1`、`-s1-bare`、`-s2`、`-s2-bare`（沙盒預設機車比例 0.15–0.4，`studio/sandbox/scenarios.js`）。**實際以 `--exposure` 風格的欄位（封包內機車需求數、區段導出數）決定**；每一列變動要附：機車需求數、導出的區數、鑽縫事件數、有無接觸。
3. **測試檔內的釘值與計數：** 先跑 `research/v09/pin-inventory.mjs`（只讀測試原始碼），在新檔 `research/v10/pin-inventory-moto.mjs` 加一個 `moto` 標記（`motorcycle` 與 `filtering` 字樣，且 `runs_cpp`）。候選（依現有 grep，非窮盡）：`research/corridor-native-core.test.mjs`、`research/corridor-filtering-world.test.mjs`、`research/corridor-mixed-junction.test.mjs`、`research/corridor-native-sandbox-goldens.test.mjs`（與 `research/v06/sandbox-goldens.mjs`）、`research/corridor-native-sandbox-*.test.mjs`、`research/corridor-g27-overrun.test.mjs`、`research/corridor-g27-streams.test.mjs`、`research/corridor-queue-discharge.test.mjs`、`research/corridor-dynamic-flow.test.mjs`、`research/amit-replay.test.mjs`、`port/bench.test.mjs`、`port/native-backend.test.mjs`、`port/suite/suite.test.mjs`、`studio/site-import.test.mjs`、`physics/bench/key-cases*.mjs`、`research/v07/key-case-motorcycle.mjs`。處置原則：**測試的主題不是橫向行為者，在其封包加 `motorcycle_lateral: "off"`，保留原釘值（這同時是舊路徑的回歸）；只有 Studio／沙盒的預設黃金檔**（`research/v06/sandbox-goldens.mjs`）才重釘，並附證據。
4. **中立釘：** `research/v04/neutrality-pin.mjs --check`（14 個封包，`research/v04/neutrality-pin.json`）與 `research/g32/v1-neutrality-pin.mjs`（7 個封包）只跑不改；含機車的（例如 `mixed-junction queued-centered`，下一條）若預設下變動，用 `--moto-off` 注入後必須相同。
5. **混流路口案例**（`research/corridor-mixed-junction.mjs`，手寫 `filtering`）：手寫區在預設下要多一個檢查（D3 回正檢查會改變行為）；`"off"` 下與現況相同，預設下重釘並附說明（變動只可能來自 D3 與 D1）。
6. **JS 與 C++ 平價測試**（JS 引擎凍結，C++ 預設改變）：這些測試的封包一律加 `"off"`，讓它們繼續比對 JS，而不是比對新預設。
7. **`research/v09/hook-count.mjs`：** `world.cpp` 淨增 ≤ 80 行、`scenario.cpp` 淨增 ≤ 60 行 [假設：估計值，T2 實作時回報實數]；新邏輯在新檔。

## 7. 實作切分（每個任務一個 agent，依序做）

**T1 設定與區段導出（只動場景載入端，不動 `world.cpp`）**
檔案：新增 `native/core/world/moto_lateral.{h,cpp}`、`native/core/world/smoke/moto_lateral_test.cpp`；改 `native/core/CMakeLists.txt`（新檔與測試執行檔）、`native/core/world/scenario.h`（`MotoLateralMode`、`FilteringInput` 新欄位 `derived`、`open_end`、`leader_mask`；`SeamFilteringZone` 改成每側一個）、`native/core/filtering.h`（只加有預設值的欄位，`filtering_config_size` 與 Node 綁定的 19 個欄位不變）、`native/core/world/scenario.cpp`（允許鍵、車道鍵 `motorcycle_lateral`、導出呼叫、`use_merge_arbitration` 等排除清單的讀取）。測試：`research/v10/moto-lateral-derive.test.mjs`（執行原生測試）。交付：U1 全過；涵蓋量報告（對合成封包）；`"off"` 下 `stream_sha256` 與基底相同。

**T2 行為（唯一動 `world.cpp` 的任務）**
檔案：`native/core/filtering.cpp`（D1 遮罩、D4 `open_end`）、`native/core/world/moto_lateral.cpp`（D3 回正檢查、D5 `ease_offset`）、`native/core/world/world.cpp`（小掛鉤：列的車種代碼 `world.cpp:229`、`269`；D1/D3/D4/D8 於 `2143-2231`、`2446-2480`、`2580-2589`；D5 於 `2440` 之後；D6 於 `2318`；D7 於 `5394` 與 `2181`）、`native/core/world/lane_change.h`（`OccupancyIntervalInfo` 加車種代碼）。測試：U2、U3；S1、S2 的場景建構（`research/v10/moto-scenes.mjs`）。交付：S1、S2 通過；`"off"` 逐位元；`hook-count` 報告。

**T3 關閉證明、釘值與重釘、效能**
檔案：`research/v10/baseline-hashes-moto.mjs`、`research/v10/pin-inventory-moto.mjs`、`research/v07/baseline-packages.mjs`（只加丟鍵）、各測試檔的封包加 `"off"` 與黃金檔重釘、`docs/superpowers/research/2026-12-10-v10-moto-repin.md`（重釘表與證據）。交付：§6 的 1–6 全部；一次純量路徑與批次路徑的耗時比較（沙盒 S2，報告，不是閘門）。

**T4 現場前後報告、G21、文件**
檔案：`research/v10/moto-before-after.mjs`（包住 `research/v09/baseline-field.mjs`、`g21-rerun.mjs` 與 `frozen-params.mjs` 的匯出，不改它們）、`docs/motorcycle-filtering.md`（改寫「預設啟動」段）、`docs/superpowers/research/2026-12-10-v10-moto-rules-register.md`（§4 登記表的獨立檔案與簽核欄）、Studio 煙霧。交付：S4 的 G21 零違反；§5 的 AMIT／安坑前後報告（誠實列出變差者）。進度頁與 `docs/status/*` 由主控更新，不在任務內。

T1 與 T2 有型別依賴不可平行；T3 在 T2 之後；T4 的報告跑在 T3 之後（核心定案）。

## 8. 需要使用者決定的事（附建議）與風險

**待決（若無回覆，依建議採用，記入日誌供否決）**

- **Q1 移到隊首：** 機車可否保持側向偏移直到停止線，與隊首汽車並排停（違反 JS 的「鑽縫區不得與停止線相交」）。**建議：可以。** 否則機車最多到隊尾前 13 m 的位置就被汽車的整車道範圍擋住，(c) 做不到。退路：保留閉合末端，(c) 縮成「鑽過隊伍中段」。
- **Q2 邊：** 右接縫優先、其次左接縫、右邊緣；不做左邊緣。**建議：照此。**
- **Q3 習慣性側向偏好與自由流並排：** 本版只有慢車與排隊時並排（≤ 4 m/s）；自由流並排（D43 z₄、S-32 的靠右 0.45 m）要擬合分布。**建議：延後，另開擬合簽核。**
- **Q4 大型車與公車當作可鑽的前車：** **建議：是**，幾何決定（W ≥ 3.5 m 時 2.5 m 寬的車旁只剩 1.0 m，不會鑽）。
- **Q5 `pre-g27` 是否隱含關閉：** **建議：不**，G15 評分設定就是 `pre-g27`，預設啟動要在那個設定下可用。
- **Q6 入口並排進場：** C++ 拒絕非零 `entry_lateral_offset_m`，入口仍單列，可能壓低高需求場景的機車流入。**建議：延後**，等前後報告看影響。
- **Q7 上線：** 通過 §5 的關卡後，是否讓 4400 的 Studio 隨預設啟動。**建議：是**，Studio 另加實驗室開關是之後的事。

**風險**

- R1 **路口內的衝突幾何：** D4 讓偏移機車進路口，衝突區是依中心線路徑編譯。S1 要有直行與左轉衝突；若出現接觸，退到 Q1 的退路。
- R2 **效能：** 有機車的封包整個走純量路徑。T3 量測；若不可接受，後續把批次路徑的 `LateralClearance`（`longitudinal.cpp:369-381` 已有掛鉤，`world.cpp:6238` 目前寫 NaN）接起來，但那是另一個設計。
- R3 **淨距是合成值：** 0.15 m 側向淨距沒有現場校準；現場回報用 0.15 m 當「分開」門檻（`docs/motorcycle-filtering.md`），不是行為淨距。可能過於貼近。報告時要明說。
- R4 **死鎖與卡住：** 機車被前後夾而停在偏移位置、D5 被擋、與換道延後互相等待。S1、S2 與一次長跑（≥ 20 分鐘，合成）要查「旅次未完成」。
- R5 **評分可能變差：** AMIT、安坑的指標沒有保證變好；前後差如實回報，失敗不做額外診斷（使用者 2026-12-09 的規則）。
- R6 **留出資料衛生：** 本文引用的 `docs/motorcycle-filtering.md` 含 A04、A05 的彙總數字；本設計沒有用，實作者也不得用。任何挑日子的步驟先核對帳本角色。
- R7 **手寫區行為變動：** D1／D3 也套用到手寫區（`off` 以外）。這是行為改進（移植 JS），不是「保持原意」；`"off"` 才是舊行為。
- R8 **接縫停車淨距（C-83）待簽核：** 預設啟動讓它成為預設行為。

## 9. 本次調查沒有驗證的事（實作者要先確認）

- AMIT 與安坑評分封包的車道是否多為直線、有 `width_m`、相鄰車道是否對齊（我沒有讀資料；T1 的涵蓋量報告回答這個問題，用 `research/v09/ankeng-scene-audit.mjs geometry` 之類的工具，只輸出幾何統計）。
- 這些封包目前是否已走純量路徑（`can_batch` 是否因行穿線或路口群組而為假）。
- 純量與批次路徑在沒有橫向偏移時的輸出是否逐位元相同（本設計假設在「機車需求存在」的封包裡兩者不混用，不依賴這個等式）。
- `OccupancyIntervalInfo` 與占用列的欄位改動是否牽動 JS 綁定（`road_interval_stride` 不改；`car_column` 只改寫入值，`world.cpp` 以外的讀取者只有 `longitudinal.cpp:177` 的 JS 側包裝，請核對）。
- SUMO 子車道與 Vissim 的參數名與預設值（本文原樣引用 G27 設計中標 [假設] 的敘述，未重新核對）。

## 10. 控制者裁定（2026-12-10，可否決）

依使用者 2026-12-02「照建議決定、記下可否決」：

1. §8 第 1 題（開放端到停止線、停在前車旁）：**採建議，是。** 否則到不了隊伍前端。
2. 第 2 題（順序：右接縫 → 左接縫 → 右緣；不設左緣）：**採建議。**
3. 第 3 題（自由流時的習慣側向位置、高速並排）：**本次不做，延後另簽。** 本次的「並排」限於排隊與慢速（≤ 鑽縫上限 4 m/s）時機車停到或騎到其他車旁；自由流時同車道仍單列。回報給使用者時要寫明。
4. 第 4 題（大客車、貨車可當可鑽前車，由幾何決定）：**採建議。**
5. 第 5 題（`pre-g27` 不隱含 `off`）：**採建議。**
6. 第 6 題（入口並排進場）：**延後**，看前後對照再說。
7. 第 7 題（通過關卡後 4400 Studio 預設啟動）：**採建議。** 使用者另要求之後更新公開倉庫（含影片、網站），兩個倉庫推送，然後停止開發。
8. **§4 參數登記：** 控制者簽核為 v10 的先驗值（全部仍標 [假設]／合成基準值，不擬合）。
9. **§5 安坑前後對照的日子改為 `ankeng-2025-04-21`、`ankeng-2025-04-28`**（帳本 development，v0.9 用過的開發日）。原寫的 03-17、04-07 雖是 development，但偵測器清單重疊、目前建不出場景（v0.9 已知限制）。AMIT 只用 A02（開發）；A03 是校準資料，可用於 G21 重跑；A04–A06 一律不碰。
10. 驗證失敗照「失敗就失敗」報告，不開計畫外的診斷。

## 11. 控制者裁定（2026-12-10，T2 交回後；可否決）

1. **接受 T2**（80b27360）：D1–D8 接上；`off` 對 T2／T0 基準 18/18 相同；預設只改 signal、junction-s1..s3、multilane-heavy30-s2。T2 的偏離 1–9 全部接受，新常數（D3 跟車條件改為 `gap + v²/2b`、`kStandingSpeed` 0.05 m/s）登記為 [假設]。
2. **換車道區不再整條排除推導區**（T2 發現 2）：多車道路口進口車道全被換車道區蓋住，等於最常見的情境（多車道號誌進口）完全不鑽縫，違背使用者要求。改為：推導區不因換車道區被切；改由 D7（側移中延後換車道、有換車道意圖時不開始鑽縫並回位）處理衝突。T3 做這個改動，並重跑 S1、S2、40 分鐘長跑與 multilane-heavy30 事件表。
3. **G21 觀察器**（T2 發現 3）：煞車能力檢查以**沿車頭方向的速度**計算（側移 0.8 m/s 不是煞車）；`research/v09/g21-observer.mjs` 加一個沿車頭方向的量測選項，T4 兩種都報，硬閘門用沿車頭方向。原本的平面量測結果不改、照列。
4. **路口內兄弟動線的接觸**（junction-s2 一對機車、偶見右轉大車撞停在右緣的機車）：使用者 2026-12-05 規則允許容許接觸、零接觸不是閘門；4400 照使用者要求預設開啟，接觸照實報告、列為已知限制（路口內掃掠路徑）。
5. 手寫接縫區在預設下才真正生效（T2 發現 1：舊程式把汽車判斷欄位放錯，接縫鑽縫從未對汽車啟動）：需要舊行為的測試加 `motorcycle_lateral: "off"`，其餘重釘。

## 12. 控制者裁定與使用者決定（2026-12-10，T3 交回後）

1. **接受 T3**（37f020f1）：推導區不再被換車道區切掉（multilane-heavy30 可用車道 16/16）；G21 觀察器加沿車頭方向；v09 兩張基準表在 `--moto-off` 下 18/18；新表 `research/v10/baseline-hashes-moto.json` 8 列改變。
2. **接受 T3 偏離 1**（bfbe68d2，接縫淨空 `+2·tolerance`，只在預設模式）：浮點相等讓 2.5 m 大車旁剛好 1.0 m 的縫被當成可鑽，與 §2 不符；接觸 88→27、63→18。
3. **使用者決定：AMIT 前後對照不做**（AMIT 場景包只在本機、本機 CPU 被訓練工作壓在 92 °C；使用者選「AMIT 對照不做」）。G21 以合成場景重跑（沿車頭方向為硬閘門）。安坑 4/21、4/28 的資料本來就在版本控制裡、241.30 已有，前後對照照做、只報告。
4. **T4 加一次有界的嘗試**：停止線前，機車不停在大車（類別 3）旁的接縫或路緣（大車起步轉彎時車尾掃到機車是 multilane 剩餘接觸的唯一來源）；有效且無回歸就保留，否則撤回並照實報告。
