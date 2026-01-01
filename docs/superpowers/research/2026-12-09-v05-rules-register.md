# v0.5 規則與常數登記（2026-12-09）

對應計畫：`docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md` 的任務 1。這份只寫文件，沒有改程式、沒有建置、沒有跑任何模擬。檔案行號都在分支 `v05-t1-register`（從 `v05` 開，內容是 v0.4 加 main，提交 c55a830）上逐一讀過。

依據：
- 計畫的 Global Constraints、「常數登記」、「規則登記預告」、任務 2a 到 12 與「給使用者的決定」；
- 規格：`docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md` §6.5、§7.3；`docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md` §10、§12.0 V-G12-1；
- G27 設計 `docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md` 的 D 項總表（D11、D34、D36、D37、D42）；
- 格式沿用 `docs/superpowers/research/2026-12-08-v04-rules-register.md`；
- v0.4 最終閘門 `docs/superpowers/research/2026-12-08-v04-final-gate.md` §2.4、§5。

## 0. 怎麼讀

**狀態欄用四個詞：**

| 狀態 | 意思 |
| --- | --- |
| 基礎設施 | 不是車輛行為規則：核心多一個動作鍵或旗標，沒有該設定時位元組不變 |
| 量測定義 | 只計數或只比較，不改任何車輛行為 |
| 未簽核，最簡形式 | 沒有已簽核的規則涵蓋。靠決定 C1（controller 12-08，provisional）才能做：只做最簡單的一版，預設關，常數標 **[assumption]**，不擬合，日後歸 G27 的 D 項 |
| 預留 | v0.5 不建；只在探測證明需要且使用者簽核之後才建 |

**沒有任何 W 規則被已簽核的規則涵蓋。** G12-D13 (c) 的範圍（形式由 SUMO 文件完整寫出或只是地圖資料）沒有包含窗口、幽靈車流、`retire` 或兩線道匝道與左側換道。所以每一條行為性的 W 規則都是「未簽核，最簡形式」，都**預設關**：沒有對應的開關、場景範本欄位或模板時，既有場景的輸出逐位元不變。

**決定 C1 到 C4 目前是「provisional (controller 12-08, user may veto)」：** 主控先採用計畫的建議，使用者可以否決，沒有及時回覆就採建議。完整文字與否決後果在第 4 節。

**常數規則（計畫 Global Constraints「G27 規則先於擬合」）：** 每個數字都有一格出處，出處只能是：規格章節、規範表、repo 既有值（`file:line`）、其他文件的章節、使用者回答，或 **[assumption]**。**[assumption]** 的意思是沒有出處，也不是看了任何 v0.5 執行結果之後選的：選值在第一次 v0.5 執行之前，寫進模板、測試或本登記，不是程式內的預設值，之後不依結果調整。標 **[assumption]** 的列，「為何不是擬合」一欄寫明它是定義、探測夾具、測試容差、成本上限、警示門檻或避免無限等待的上限，並且不當作模型值。後續任何新常數必須先加進這份文件，才能出現在程式裡。

**行號注意：** v0.4 的文件與計畫引用的 `native/core/world/lane_change.cpp`、`scenario.cpp` 行號，在合併 main 之後的 v05 上整體位移了約 2 到 8 行。本登記的行號是目前這棵樹上的值；與計畫不一致處列在第 6 節。

## 1. 規則列

| 列 | 規則 | 狀態 | 開關／位置 | 常數與出處 | 負責任務 | 若使用者否決時的後果 |
| --- | --- | --- | --- | --- | --- | --- |
| W-01 | **`retire` 動作**：依 id 移除車輛，事件 `retire`，不算完成也不算失敗，守恆帳另列（`admitted = completed + active + retired`）。不改任何車輛行為；被移除的車釋放它佔用的車道位置、合併區與佇列，id 保留不重用 | 基礎設施；未簽核；預設關：沒有 `closed_loop.long_run` 區塊時，動作鍵 `retire` 照舊被拒（動作鍵白名單 `native/core/world/stream.cpp:302-303`，錯誤原文不變） | 場景 `closed_loop.long_run = { "version": "w1", "retire": true }`；步驟動作鍵 `retire: ["<agent_id>", ...]`；`closed_loop` 鍵白名單 `native/core/world/scenario.cpp:207-247`（未知鍵的拒絕訊息在 `:247`） | 沒有數字。錯誤原文三個：`retire: unknown agent <id>`、`retire: agent <id> is owned by external physics`、`retire: duplicate id <id>`（計畫 T3） | T3 | 窗口沒有辦法把越界的車移出，W-02、W-03 無法成立，長程只能全微觀（成本上限見 K-48，約 20 km） |
| W-02 | **幽靈車流 ghost-v1 與入場許可**：每條車道一個 Poisson 入口，車沿自由流軌跡 `s_j(t) = origin_s_m + desired_mps * (t - T_j)` 前進，進入窗口時才實體化，位置與速度等於幽靈軌跡；入場許可：實體化時與前方真車的間距至少「入場速度 x 1.0 s」、與後方真車的間距至少「後車速度 x 1.0 s」，否則延後（釘在邊界），延後超過 5 s 被迫放入。**介面層（需求與窗口策略），不是車輛行為：車在核心裡怎麼跟車、換道、避撞都不變。** 開環、單向，幽靈車不為任何真車減速。因為介面層，依 C++ 優先規則可以留在 `port/long/` 的 JS（與 v0.3 `port/demand.mjs` 同一種分工），C++ 版延後，不在 v0.5 | 未簽核，最簡形式（C1）。只用於新套件 `long-freeway/*`（版本 `"1.2.0"`），不碰任何既有場景 | 場景範本欄位（`long-freeway/*` 的 `demand`: `"light"`、`"heavy"`、`"congested"`）；程式在 `port/long/ghost.mjs` 與 `port/long/long-episode.mjs` | 600／1,200／2,400 veh/h/lane（K-07 到 K-09）；期望速度 27.78 m/s（K-06）；入場車頭時距 1.0 s（K-11）；延後上限 5 s（K-12）；強制入場速度 `min(desired_mps, 前方真車速度)`（K-13）；抽樣沿用 `port/demand.mjs:87` `createDemand` 與 `port/seeds.mjs:9,15` 的 `deriveSeed`、`createRng` | T6 | 不建 W-02、W-03：長程只能全微觀（上限約 20 km），500 km 與 100 km 的無上限目標不成立 |
| W-03 | **窗口政策**：自車後 `rear_m`、前 `front_m`；車越過 `rear_m + margin` 或 `front_m + margin` 才 `retire`（自車除外）。後緣退場會截短自車後方的排隊車隊（速度低於 2.0 m/s 的被退場車記 `rear_queue_truncated`）；前緣之外沒有任何東西回頭影響幽靈車（開環）。窗口邊界在步驟內是常數，取該步開始時（`t0`）自車位置，所以窗口落後自車至多一個 tick。**介面層，同 W-02** | 未簽核，最簡形式（C1）。同 W-02 | `WindowPolicy`（`port/long/window.mjs`）；`rear_m`、`front_m`、`margin_m` 是 `LongEpisode` 的建構參數 | `rear_m` 300 m、`front_m` 1,000 m、`margin_m` 100 m（K-01 到 K-03）；慢車門檻 2.0 m/s（K-20，repo 既有值 `native/core/world/lane_change.cpp:31`）；窗口介面預留 `sectionState(position, t)` 掛鉤，預設自由流（決定 U2，不是常數） | T6 | 同 W-02 |
| W-04 | **有效性旗標**：`front_congested_ticks`（前緣壅塞）、`front_empty_ticks`、`rear_blocked_ticks`（後緣被擋）、`rear_queue_truncated`、`entry_unsafe_gap { deferred_ghosts, deferred_ticks, forced }`、核心佇列的重疊延後數 `deferred_admissions`；只計數，不改任何車輛行為；記錄的 `valid` 欄依旗標判定，是有效性標記，不是閘門失敗 | 量測定義 | 記錄的 `long` 區塊（`LongEpisode.record()`）；`valid=false` 的條件寫在 K-17 到 K-19 | 前緣帶 300 m（K-14）；壅塞速度門檻 13.89 m/s（K-15）；持續 100 tick（K-16）；無效條件 K-17 到 K-19；各旗標的族群與空窗口處理見計畫 T6 | T6（定義）、T7（報告） | 沒有旗標，前緣壅塞（Review Focus 1）會被當成有效結果默默通過；不建議否決 |
| W-05 | **評測凍結與比較**：版本軸一致才比較，成對差異（既有 `pairedDifferences`，`studio/lab/stats.mjs:162`）加雙尾 Student-t p 值與 Holm 校正；軸不同就拒絕並指名，不輸出差異；輸出沒有排名、沒有總分欄位 | 量測定義（規格 §6.5：t 分布 95% 信賴區間、成對差異、Holm 校正、失敗與逾時分開列出）。新增的只有 p 值與 Holm（現有程式沒有） | `port/benchmark/*`（純 JS，與 C++ 無關） | Holm 家族 = 一個模板內所有有 p 值的指標（K-52）；收斂容差 1e-12 與測試容差（K-53）。不顯示 p 的條件：`n < 2` 或 `sd = 0` | T4a | 改家族或不用 Holm，不必重跑：輸出同時給原始 p 與校正 p |
| W-06 | **兩線道匝道的必要轉換**（stack、turbine） | **預留**，探測前不建；T2b 證明需要才建。未簽核（G12 的 C-185 仍待簽核） | `closed_loop.freeway.two_lane_ramp_transfers`（暫名） | 預期沿用既有 8 s、1.0 s、3.0 s、最多 4 段（K-25 到 K-28），不新增常數 | T11 | `stack`、`turbine` 維持 `structure-only`（C1、C4） |
| W-07 | **左側進出口的換道**（directional_y） | **預留**，同上。未簽核（G12 的 C-182 仍待簽核） | `closed_loop.freeway.left_side_transfers`（暫名） | 預期把必要轉換的「向右」鏡像為「向左」，不新增常數 | T11 | `directional_y` 維持 `structure-only` |
| W-08 | **集散道路與織出口的規則** | **預留**，探測證明現有 `weave_priority` 與 `exit-zones` 不夠才建 | 無（位置待 T8 決定） | 無 | T8 | 缺口寫進報告，該型閘門記為具名失敗，不調需求或幾何去湊 |
| W-09 | **入口必要區的空隙政策**（entrance_gap_policy） | **未簽核，最簡形式，預設關**。V-15 的範圍從出口延伸到入口必要區；來源是 T2b 的 `double_c` 種子 3 A4 失敗（`WB-ramp-e1` 入口停了 148.7 s，入口區沒有 `gap_policy`，用固定 1.0 s 空隙）。由 T5 在控制者決定 D-b 下加入，**不屬於推薦設定**，是否納入由控制者決定 | 模板規則 `rules.entrance_gap_policy: "off" 或 "relative-braking-v1"`（`research/freeway-rules.mjs`；`research/freeway-template.mjs` 把 `gap_policy` 寫到擁有者是入口的必要區；沒有 `closed_loop.freeway` 區塊時拒收，與 V-15 相同）。只改地圖資料，沒有原生改動 | 無新常數；用核心既有的每區 `gap_policy "relative-braking-v1"`（V-15 同一機制） | T5 | 規則維持預設關；`double_c` 種子 3 在推薦設定下保留 A4 失敗並記在報告 |
| W-10 | **大型車的每類最高速度**：幽靈車與實體化後的車，大型車（核心的 `heavy_vehicle`）以高速公路速限標誌對大型車的限速行駛（總重 20 t 以上大貨車 90 km/h = 25 m/s），小客車維持車道限速 27.78 m/s。幽靈車的軌跡依各自的類別速度；每一類自成一條 Poisson 流（獨立 Poisson 流相加仍是 Poisson），類別占比 K-62。**介面層加既有 C++ 開關，沒有新增 C++**。來源是控制者決定（12-09，可否決）：所有幽靈同速時，自車與車流同速，幾乎沒有車越過窗口邊界，窗口幾乎沒被測到（T6 發現 1） | 未簽核，最簡形式（C1）。**long-freeway 套件預設開**（版本 1.2.0 尚未凍結，來源記在套件 provenance 的 `large_vehicle_speed`）；`buildScenario(..., { w10: false })` 回到 T6 的行為，`stream_sha256` 與 T6 位元組相同（v05 29ca3b9 的 10 km 重需求種子 1 為 `e6fde4d0...92ba0`，兩邊一致）。不碰任何既有套件 | 套件 `port/suite/long-freeway/index.mjs`（`LARGE_CLASS`、`LARGE_SPEED_MPS`、`LARGE_SHARE`、`buildScenario` 的 `w10`）；幽靈場 `ghostField({ class_speeds_mps })`（`port/long/ghost.mjs`）；核心端用既有的 V-09 `closed_loop.freeway.class_speed_limits`（`native/core/world/freeway.cpp:111-146` `parse_class_limits` 與 `build_class_posted_limits`、`scenario.cpp:1116-1117,1164`、`scenario.h:477-482` `posted_for`、`world.cpp:1143,2369` 把該類別的車道上限套到進場與每步速度）加車道欄位 `speed_limit_by_type_mps`（由 `research/freeway-template.mjs` 的 `class_speed_limits: "map"` 寫出） | 25 m/s（K-61）；大型車占比 0.122（K-62）；大型車類別與 20 t 條件的套用範圍（K-63） | T7 | 回到所有幽靈同速：窗口邊界幾乎沒有進場，窗口測試只測到第一個窗口；長程報告要註明窗口沒有被邊界進場測到 |
| W-11 | **幽靈車流的車頭時距與同車道不穿越**（v0.5 fix 1，控制者決定 12-09，可否決）。A：每條車道每個類別的到達間隔用 Cowan (1975) "Useful headway models", Transportation Research 9(6) 的 M2 模型（平移負指數）：間隔 = 最小車頭時距 + 指數分布，指數的平均是 `1/rate - 最小值`，所以平均間隔仍是 `1/rate`（需求不變）。最小車頭時距由入場許可（`window.mjs` `admit`）推出：`headway_s + dt + (gap_m + (L_前 + L_自)/2) / 速度`（K-68），所以幽靈車流在車道內已經滿足入場許可；若 `1/rate` 不大於最小值（需求超過規則能載的量），該對取最小值並計為飽和（`field.stats().saturated_pairs`），不改需求。B：同車道各類別的獨立流以不同速度開環行進，小客車幽靈會穿過前方的大型車幽靈（M2 單獨量到：10 km 種子 1 的快照，相鄰對比入場許可間距近的占 4.0、8.9、17.2 percent（600、1,200、2,400 veh/h/lane），車身重疊 0.6、2.2、3.6 percent）；窗口邊緣的真大型車以 25 m/s 與邊緣同速停在後緣後 21 到 28 m，永不遠離，後面來的小客車被釘住 5 s 後被迫放入。處理用 Newell (2002) 簡化跟車：`x_m(t) = min(自由軌跡, x_(m-1)(t) - d_m)`，`d_m` 是入場許可要的間距（K-69），閉式解（每類一個前綴最小值）。**介面層，沒有新增 C++** | 未簽核，最簡形式（C1）。long-freeway 套件預設開（版本 1.2.0 尚未凍結，來源記在 provenance 的 `ghost_headway`）；`buildScenario(..., { w11: false })` 與 T7 的 W-10-only 流位元組相同（`stream_sha256`、幽靈列與建置雜湊三處測試）；`w11_merge: false` 只用 A（M2，不合併，診斷用） | `ghostField({ min_headway: { headway_s, gap_m, dt_s, merge? } })`、`LaneStream.minHeadwayS`、`LaneMerge`（`port/long/ghost.mjs`）；`buildScenario` 的 `w11`、`w11_merge`（`port/suite/long-freeway/index.mjs`，`MIN_HEADWAY`） | 沒有新數字：1.0 s（K-11）、1.7 m（`STANDSTILL_GAP_M`）、0.1 s（一個 tick）都是入場許可與 `prefill` 已用的值（K-68、K-69） | T7 fix 1 | 回到 W-10-only：同車道幽靈互相穿過，後緣被迫放入使 16 次長程執行中 14 次無效 |
| W-12 | **前緣進場的速度保持**（v0.5 fix 2，控制者決定 12-09，可否決）。從窗口前緣進場的幽靈車，到達請求的 `desired_mps` 取它的幽靈車「當下（合併後）的速度」，不取類別最高速度。理由：W-11 的車道合併讓一條幽靈車道以最慢成員的速度（大型車之後 25 m/s）行進；前緣從後方掃過這樣的車隊，車從最後一輛先進場；核心把已進場的車朝類別期望速度（27.78 m/s）加速（它的前車還是幽靈，沒有前車），它追上下一個候選車，候選車被迫放入而重疊（fix 1 的剩餘機制 2，16 次執行中 12 次有強制進場，其中約 94% 是前緣）。幽靈世界裡一條車道不能超過它最慢的成員，所以前緣進場的車與幽靈世界一致的速度就是幽靈的速度。後緣與窗口內的進場維持類別最高速度。**沒有新數字：速度來自幽靈軌跡。** 已知限制：被保持的車，在它的車隊於窗口內解散後也不會加速；它在 1 km 的前緣區，離自車很遠，所以接受 | 未簽核，最簡形式（C1）。long-freeway 套件預設開（版本 1.2.0 尚未凍結，來源記在 provenance 的 `front_entry_speed_hold`）；需要 W-11（沒有合併就沒有車隊速度）；`buildScenario(..., { w12: false })` 與 W-11 的流位元組相同（測試：10 km 重需求種子 1 建置雜湊 `0f3328ca...`，3 km 的 `stream_sha256` `b0444183...`，兩者在 6b2f369 記錄） | `entryDesiredMps`（`port/long/long-episode.mjs`）；`buildScenario` 的 `w12`（`port/suite/long-freeway/index.mjs`）；`build.long.w12` | 沒有新數字（K-70） | T7 fix 2 | 回到 W-11：前緣進場的車以類別最高速度加速，追上下一個候選車，造成強制進場 |

規則列數：12 列。其中 9 列在 v0.5 實作（W-01 到 W-05，W-02、W-03 在 `port/` 的 JS 層；W-09 是模板規則，T5 加入；W-10 在 T7 加入，介面層加既有的 V-09 開關；W-11 在 T7 fix 1 加入，介面層；W-12 在 T7 fix 2 加入，介面層），3 列預留（W-06 到 W-08）。沒有任何一列已簽核。

### 1.1 狀態分類

| 類別 | 列 |
| --- | --- |
| 已簽核 | 無 |
| 基礎設施，預設關 | W-01 |
| 未簽核，最簡形式，預設關（靠 C1） | W-02、W-03、W-09；W-10、W-11、W-12（long-freeway 套件預設開，`w10: false`、`w11: false`、`w12: false` 關） |
| 量測定義（不改行為） | W-04、W-05 |
| 預留，探測前不建 | W-06、W-07、W-08 |

## 2. 常數登記

每個進入 v0.5 的數字都在這裡。「來源類型」：規格、規範、repo、文件（其他研究文件）、使用者、推導（由別的值算出，不是新數字）、**[assumption]**。**[assumption]** 列的最後一欄寫「為何不是擬合」。

### 2.1 窗口、幽靈車流、入場許可（T6）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） |
| --- | --- | --- | --- | --- | --- |
| K-01 | `rear_m` 300 m | W-03 窗口後緣 | **[assumption]** | 無出處。下限依據（K-04、K-05）只說明 300 m 比觀測半徑與煞停距離大，不能推出 300 | 選於執行前，是窗口設計值；靈敏度只報告前緣（K-45），不據以改選 |
| K-02 | `front_m` 1,000 m | W-03 窗口前緣 | **[assumption]** | 無出處 | 同上；靈敏度表 500 m 與 2,000 m 只報告（K-45） |
| K-03 | `margin_m` 100 m | W-03 退場邊距 | **[assumption]** | 無出處 | 避免車在邊界上來回的設計值，不是校準值 |
| K-04 | 觀測半徑預設 100 m | K-01 的下限依據 | repo | `port/native-backend.mjs:178`（`radiusM = 100`） | 不適用 |
| K-05 | 100 km/h 的煞停距離：4 m/s² 約 96.5 m、2 m/s² 約 192.9 m | K-01 的下限依據 | 推導（物理，非校準） | v² / (2a)，v = 27.78 m/s。2 m/s² 與核心的舒適減速度上限同值：`native/core/world/world.cpp:293`（`std::min(2.0, braking)`）。計畫寫「4 m/s² 約 190 m」，與這個算式不符，見第 6 節 | 不適用 |
| K-06 | 期望速度 27.78 m/s（100 km/h） | W-02 幽靈車流 | repo | F0 夾具 `research/g12-interchanges/*.json` 的主線 `speed_limit_mps`（例：`research/g12-interchanges/diamond.json:14`，27.77777777777778） | 不適用 |
| K-07 | 輕需求 600 veh/h/lane | W-02、T6、T7 | 文件 | v0.4 最終閘門 §2.4 的 F0 重現流量 `docs/superpowers/research/2026-12-08-v04-final-gate.md:51-57`。27.78 m/s 下約 6 veh/km/lane（推導），是輕流量 | 不適用 |
| K-08 | 重需求 1,200 veh/h/lane（凍結清單的長程模板用這個） | W-02、T6、T7、T9 | 文件 | 同上。約 12 veh/km/lane（推導），仍是輕流量 | 不適用 |
| K-09 | 壅塞需求 2,400 veh/h/lane（只在 dev、10 km，T7 的壅塞格） | W-02、T7 | **[assumption]** | 取流量上限包絡 `research/v04/interchange-gates.mjs:11`（`FLOW_ENVELOPE_VEH_PER_H = 2400`，規格 `docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md:732,1153` 的 HCM 約 2,400 pc/h/ln，二手，單位是當量）。27.78 m/s 下約 24 veh/km/lane，低於臨界密度 28 veh/km/lane（K-41），所以**不保證觸發壅塞** | 這是流量包絡，不是壅塞的定義；選值在執行前，結果只報告，不據以改需求 |
| K-10 | 預跑時間 `fill_s` | T6：自車進入前先填窗口 | 推導 | 由窗口內車數與「每車道每刻收一輛」決定，算法 `research/v04/region-cost.mjs:43`（`fill_s: perLane / STEP_HZ`），`STEP_HZ = 10`：`research/v04/region-cost.mjs:23`。不是調出來的 | 不適用 |
| K-11 | 入場車頭時距 1.0 s | W-02 入場許可：與前後真車的間距門檻 | **[assumption]**（用法）；值有 repo 來源 | 值：`native/core/world/scenario.cpp:385`（`leader_headway_s` 預設 `std::max(1.0, scenario.dt)`）、`native/core/world/lane_change.cpp:25`（`kGapSeconds = 1.0`）、`research/v04/interchange-run.mjs:25`（`leader_headway_s: 1`） | 數值有來源，把它拿來當入場門檻沒有來源；是介面層的許可門檻，不是模型值，也不看結果調整 |
| K-12 | 入場延後上限 5 s | W-02：延後超過就強制放入並記 `forced` | **[assumption]** | 無出處 | 避免無限等待的上限，不是校準值；一次強制放入就使記錄無效（K-19） |
| K-13 | 強制入場速度 `min(desired_mps, 前方真車速度)` | W-02 | **[assumption]** | 無出處 | 讓被迫放入的車以跟車而不是全速進場，仍記無效，不當模型 |
| K-14 | 前緣壅塞帶 300 m（`front_m - 300` 到 `front_m`，相對自車） | W-04 `front_congested_ticks` | **[assumption]** | 無出處 | 警示用的量測帶，不是閘門 |
| K-15 | 前緣壅塞速度門檻 13.89 m/s（= 0.5 x 27.78 m/s） | W-04 | **[assumption]** | 無出處 | 警示門檻，不是閘門 |
| K-16 | 持續 100 tick（10 s，一 tick 0.1 s）才計入 | W-04 | **[assumption]** | 無出處；tick 長度見 K-10 的 `STEP_HZ = 10` | 警示門檻 |
| K-17 | 無效條件：`front_congested_ticks >= 100`（累計 10 s） | W-04 `valid` | **[assumption]** | 無出處 | 「任一不為零」的舊寫法一個 tick 就判無效，改成最短累計時間；有效性標記，不是閘門失敗 |
| K-18 | 無效條件：`rear_blocked_ticks >= 100`（累計 10 s） | W-04 `valid` | **[assumption]** | 無出處 | 同上 |
| K-19 | 無效條件：`entry_unsafe_gap.forced >= 1` | W-04 `valid` | **[assumption]** | 無出處 | 一次強制入場已違反入場許可，所以只要一次就無效 |
| K-20 | 慢車速度 2.0 m/s（被退場時記 `rear_queue_truncated`） | W-03 | repo | `native/core/world/lane_change.cpp:31`（`kQueueLeaderMaxSpeedMps = 2.0`） | 不適用 |
| K-21 | 自車停住 180 s 結束（`egoBlockedS`）、進場上限 600 tick | `LongEpisode` 限制 | repo | `port/suite/template.mjs:21`（`LIMITS`）；`port/suite/long-corridor.mjs:24`（`entryCapTicks: 600`）；判定在 `port/native-backend.mjs:190,272` | 不適用 |

### 2.2 長程閘門與量測（T2a、T7）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） |
| --- | --- | --- | --- | --- | --- |
| K-22 | 實時倍率 >= 50 | T7 L1 | 規格 | 規格 §7.3 T1（提案值）：`docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md:465` | 不適用 |
| K-23 | 10 km 等效容差：自車旅行時間 5%、偵測器流量 10%，**只報告** | T7 L6 | 規格 | 規格 §7.3 T2：同檔 `:466` | 不適用 |
| K-24 | 500 km 記憶體（L4）：**Node 的活堆積（強制 gc 之後的 `heapUsed`）與核心子程序的 `VmHWM`，各自在 500 km 處不超過 100 km 處的 1.1 倍**（控制者決定 12-09，可否決，取代原本的「Node `maxRSS` 加核心 `VmHWM` 的 RSS」）。Node `process.resourceUsage().maxRSS`（`port/audit.mjs:84`）只報告，不當閘門：V8 的堆積分段成長（heapTotal 33 km 處 52 到 83 MiB、500 km 尾段 104 到 157 MiB），活堆積全程約 16 MiB，RSS 比值會在階梯上誤判（T6 發現 2）。取樣用 `node --expose-gc`，在固定檢查點取（K-64） | T7 L4；T6 的 20 km 對 100 km 測試改成同一個活堆積比值（K-59） | **[assumption]**（1.1 倍的數值來自規格 §7.3 T5 的「不隨里程成長」加上本計畫的 1.1；規格沒有數值，`:469`） | 規格 §7.3 T5 要求「不隨里程成長」，沒有數值（`:469`） | 門檻在執行前固定；若核心保留退場車 id 造成線性項而超過，閘門如實失敗並寫機制，不調門檻。L4 同時報告活堆積與 `VmHWM` 對距離的斜率 |
| K-25 | 意圖 8 s | 所有換道（W-06、W-07 預期沿用；長程場景本身用核心既有行為） | repo | `native/core/world/lane_change.cpp:23`（`kIntentSeconds = 8.0`） | 不適用 |
| K-26 | 空隙 1.0 s | 同上 | repo | `native/core/world/lane_change.cpp:25`（`kGapSeconds = 1.0`） | 不適用 |
| K-27 | 冷卻 3.0 s | 同上 | repo | `native/core/world/lane_change.cpp:26`（`kCooldownSeconds = 3.0`） | 不適用 |
| K-28 | 最多 4 段必要轉換 | 同上；T11 的兩線道匝道要在匝道內再換道 | repo | `native/core/world/lane_change.cpp:30`（`kMaxRequiredTransfers = 4`） | 不適用 |
| K-29 | 路徑邊距 2.75 m | 保持的常數（G12-D16 = 否） | repo | `native/core/world/lane_change.cpp:34`（`kPathMarginM = 2.75`） | 不適用 |
| K-30 | 探測密度 28 veh/km/lane、進入速度 25 m/s | T2a 問題 1、5 的負載 | 規格＋**[assumption]** | 28：`docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md:1084`（§10，45 pc/mi/ln 換算，二手）；沿用 `research/v04/region-cost.json` 的 `density_per_km_lane` 28 與 `entry_mps` 25。25 m/s 是 v0.4 的探測夾具 | 25 m/s 是探測夾具，不是模型值；沿用 v0.4，不挑選結果 |
| K-31 | 探測長度 10、50、100 km，3 車道單向；500 km（5e5 m）單一地圖；核心 RSS 探測用 20 km，跑 1,000、2,000、4,000 模擬秒 | T2a 問題 1、3、5 | **[assumption]** | 無出處（500 km、100 km、10 km 是計畫目標，不是模型值） | 探測選擇，探測前定好，不調整 |
| K-32 | T2a 停止規則的門檻：載入時間或 RSS 在 100 km 的 10 倍以上，站位誤差超過 0.01 m | T2a | **[assumption]** | 無出處 | 停止規則在探測前定好，不是模型值；觸發時停下交給控制者，不調整參數 |
| K-33 | 前緣靈敏度表：`front_m` 500 m、2,000 m（只報告） | T7 | **[assumption]** | 無出處 | 靈敏度報告，不據以改選 K-02 |
| K-34 | 10 km 等效比較的種子 1 到 5，規劃器 B-RULE 與 B-CAP | T7 Step 4 | **[assumption]** | 無出處 | 報告用，不當閘門 |
| K-35 | 長程 dev 種子 1 到 3；輕與重需求；500 km 只跑種子 1、輕需求 | T7 Step 3 | **[assumption]** | 無出處 | 成本考量的測試選擇 |
| K-36 | 10% 無效比例（決定 U2 的觸發值） | U2 | **[assumption]** | 無出處（計畫標明是建議值，由使用者調整） | 是給使用者的決定，不是模型值；只適用於基準實際使用的需求（K-08 的 1,200） |

### 2.3 交流道閘門（T2b、T5、T8、T11）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） |
| --- | --- | --- | --- | --- | --- |
| K-37 | 停滯時間 60 s | A4 | **[assumption]** | `research/v04/interchange-gates.mjs:6`（程式註解已標 [assumption]，無出處） | 閘門定義，不是模型值；使用者否決 v0.4 的 D3 時改為只報告。R12 已標明 |
| K-38 | 靜止速度門檻 0.1 m/s | A4 | **[assumption]** | `research/v04/interchange-gates.mjs:7` | 閘門定義 |
| K-39 | 每步瞬移上限 5 m | A5 | 文件 | `research/v04/interchange-gates.mjs:8`；`docs/superpowers/research/2026-12-06-traffic-cpp-slice1-smoke.md`（同一檢查） | 不適用 |
| K-40 | 速度不超過車道上限的容差 0.01 m/s | A6 硬 | **[assumption]** | `research/v04/interchange-gates.mjs:9` | 容差 |
| K-41 | 臨界密度 28 veh/km/lane | 負載量法、K-09 的對照 | 規格 | `docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md:1084` | 不適用 |
| K-42 | 排空 600 s（只報告）、進場 180 s | A 閘門的排空檢查 | 使用者 | F1 U8a（使用者 2026-11-30）；`research/v04/interchange-gates.mjs:10`；v0.4 決定 D3 把 C++ 上的排空改為只報告 | 不適用 |
| K-43 | 每車道 2,400 veh/h 流量包絡 | A6 (b) 軟 | 規格 | `research/v04/interchange-gates.mjs:11`；規格 `docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md:1153`（V-G12-1：HCM 約 2,400 pc/h/ln，二手，單位是當量）。只當上限的健全性檢查 | 不適用 |
| K-44 | 平均速度 0.8 倍車道速限（輕需求） | A6 (a) 軟 | **[assumption]** | `research/v04/interchange-gates.mjs:12`（已標 [assumption]） | 軟指標，只報告 |
| K-45 | 入口流量統計區間 300 s | A6 軟（車道入口率） | **[assumption]** | `research/v04/interchange-gates.mjs:13`（已標「沒有出處」）。**計畫的常數登記漏列這個數字**，沿用閘門模組時一併沿用，所以補在這裡 | 統計分箱，只報告 |
| K-46 | 交流道執行：種子 1 到 3、600 s、需求 180 s（`DEFAULT_DURATION_TICKS` 6000） | T2b（種子 1）、T5、T8、T11 | **[assumption]** | `research/v04/interchange-run.mjs:24`（v0.4 T10a 的測試選擇）；需求 180 s 來自 K-42 | 測試選擇 |
| K-47 | 交流道推薦設定：`required_room "relative-braking-v1"`、`missed_exit_scope "exit-zones"`、模板規則 `exit_gap_policy "relative-braking-v1"`；交織型加 `weave_priority` | T2b、T5、T8、T11 | 文件 | `docs/superpowers/research/2026-12-08-v04-final-gate.md:142-150`（§5，控制者 2026-12-08 決定）；v0.4 規則 V-07、V-14、V-15、V-17（`docs/superpowers/research/2026-12-08-v04-rules-register.md` §1） | 不適用；v0.5 不新增開關值 |

### 2.4 成本上限、基準與統計（T4a、T9）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） |
| --- | --- | --- | --- | --- | --- |
| K-48 | 全微觀區域上限約 20 km（互動延遲目標） | W-01 否決後果、窗口的必要性判斷 | 文件 | `research/v04/region-cost.json`（`limit_m` 20000，`target_s` 120）；`docs/superpowers/research/2026-12-08-v04-region-freeway.md`「Cost of a freeway region」 | 不適用 |
| K-49 | test 種子數 20（其餘模板） | T9 凍結 | 規格 | 規格 §6.5「每個 test 模板至少 20 個種子」（`docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md:417`）；`port/suite/splits.json:3`（test 範圍 1000001 到 1000020）；`port/bench.mjs:35` | 不適用 |
| K-50 | 長程 test 種子數 5 | T9 凍結 | **[assumption]** | 無出處（規格 §6.5 的 20 是短場景目標值；長程待 T2a 量到成本後在凍結記錄寫明） | 成本考量；在凍結之前固定，凍結記錄記錄它 |
| K-51 | dev 預設種子 5 | T9 Step 3 | repo | `port/bench.mjs:35`（`BENCH_SPLIT_DEFAULT_SEEDS.dev = 5`）；dev 範圍 1 到 1000：`port/suite/splits.json:2` | 不適用 |
| K-52 | Holm 家族 = 一個模板內所有有 p 值的指標 | W-05 | **[assumption]** | 規格 §6.5 只說「用 Holm 校正」（`:420`），沒有指定家族 | 選在執行前；輸出同時給原始 p 與校正 p，改家族不必重跑 |
| K-53 | 數值容差：不完全 Beta 連分數收斂 1e-12；t 分位數對照表容差 5e-4（表值只有三位小數，`studio/lab/stats.mjs:4-8`）；閉式解容差 1e-9；信賴區間分位 `tQuantile975`（`studio/lab/stats.mjs:13`） | T4a 的 `studentTTwoSidedP` 與測試 | **[assumption]**（容差）；規格（95%） | 95% 區間：規格 §6.5（`:418`）。容差無出處 | 數值方法與測試容差，不是模型值 |
| K-54 | 版本軸：`suite_version`（v1 `"1.0.0"`、freeway `"1.1.0"`、新長程套件 `"1.2.0"`）、`METRIC_VERSION` `"v1-0.1.0"`、`PROTOCOL_VERSION` `"1.0"` | T4a、T9 的凍結與比較 | repo | `port/suite/v1/index.mjs:38`；`port/suite/freeway/index.mjs:16`；`port/metrics/v1.mjs:21`；`port/protocol.mjs:14`；`splitsSha256()`：`port/suite/index.mjs:37-39`；`template_provenance_sha256`：`port/bench-v1.mjs:132`。`"1.2.0"` 是 v0.5 新建值（計畫 Global Constraints） | 不適用 |
| K-55 | 凍結清單 40 個模板（v1 35、freeway 3、長程 2） | T9 | repo＋計畫 | v1 與 freeway 的個數見計畫「盤點 B」；長程 `/10km`、`/100km`（`/500km` 不進 test 凍結） | 不適用 |

### 2.5 測試夾具（不是模型值）

這些數字只出現在測試裡，目的是製造某個旗標條件或檢查某個行為，**與任何現實值無關**，不進程式預設。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合 |
| --- | --- | --- | --- | --- | --- |
| K-56 | 自車 `target_speed_mps = 3`、重需求，使真車隊排滿自車後方約 300 m | T6 測試：後緣入場延後 | **[assumption]** | 無出處 | 夾具：製造入場延後條件 |
| K-57 | 幽靈 `desired_mps = 20`、自車 27.78 m/s；以及幽靈 27.78、自車 20 | T6 測試：進場方向（`entered_from`） | **[assumption]** | 無出處 | 夾具：製造進場方向 |
| K-58 | 前方 600 m 處、`speed_caps` 為 0 的停止車隊 | T6 測試：前緣壅塞旗標 | **[assumption]** | 無出處 | 夾具：製造旗標條件，與現實排隊長度無關 |
| K-59 | 活堆積與核心 `VmHWM` 比值測試：100 km 對 20 km，1.1 倍（取代 T6 的 RSS 20 km 對 100 km 的 `todo` 測試）；100 km 對 50 km 的 RSS 比值只報告 | T6、T7 測試 | **[assumption]** | 見 K-24 | 同 K-24 |
| K-60 | 守恆測試的 5 m 瞬移上限（沿用 K-39）、重疊延後的 5 m（`never ... a teleport over 5 m`） | T6、T7 L2 | 文件 | 見 K-39 | 不適用 |
| K-61 | 大型車最高速度 25 m/s（90 km/h） | W-10 幽靈車速度與車道欄位 `speed_limit_by_type_mps` | 規範 | 《高速公路及快速公路交通管制規則》第 5 條第 1 項「汽車行駛高速公路及快速公路，應依速限標誌指示」（https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040019&flno=5）；數值在交通部高速公路局「行車速限資訊」頁（https://www.freeway.gov.tw/Publish.aspx?cnid=183&p=6，路線速限表 106.1.25 起適用）：「一般車輛速限每小時100及110公里處，總重（以行照核定總重量為準，非以車輛實際載重區分）20公噸以上大貨車之速限均為90公里」。管制規則本身沒有數字，數字在標誌；模板已有的 `class_speed_limits` 欄位（`research/freeway-template.mjs`）就是放這個值的地方 | 不適用 |
| K-62 | 大型車占比 0.122（小客車 0.878） | W-10 類別組成 | 文件＋**[assumption]**（用法） | 行政院主計總處《國情統計通報》第 040 號（2022-03）：2021 年國道通行輛次與延車公里，小型車皆占 87.8%。其餘（大型車與聯結車）是 12.2%，全國平均、通行輛次；**[assumption]**：這 12.2% 全部當 `heavy_vehicle`（核心有 `bus`、`heavy_vehicle`、`articulated_vehicle` 三個大型車類別，統計沒有分），不含 `bus` 與 `articulated_vehicle`；`heavy_vehicle.fire_engine` 變體排除（緊急車，裁定 P8） | 組成比例的選擇在第一次 T7 執行之前，是介面層的需求組成，不是校準值 |
| K-63 | 20 t 條件套用範圍：每一輛 `heavy_vehicle` 幽靈都視為總重 20 t 以上，套用 25 m/s；`bus`（大客車）沒有找到免費官方的獨立速限數字，不建；`articulated_vehicle` 不建 | W-10 | **[assumption]** | 核心沒有總重欄位（`native/core/world/profile.h` 的 `VehicleProfile` 只有尺寸與動力參數）；高公局頁面只對 20 t 以上大貨車給 90 | 套用範圍的選擇，在第一次 T7 執行之前；`heavy_vehicle` 若有 20 t 以下的車，實際速限是 100 或 110，本模型把它們也限在 90（偏慢）。不依結果調整 |
| K-64 | L4 檢查點間距：自車路程每 10 km（10,000 m）一次，在檢查點先強制 gc 再取 `heapUsed`，並讀核心 `VmHWM` | T7 L4 | **[assumption]** | 無出處（1.1 倍來自規格，間距沒有） | 取樣間距，在第一次 T7 執行之前定；500 km 共 50 點、100 km 共 10 點，不依結果調整 |
| K-65 | L4 比較點：100 km 檢查點（參考）對 500 km 檢查點（閘門）各一個樣本；另報告全部檢查點的最大值與最小平方斜率 | T7 L4 | **[assumption]** | 規格只說「不隨里程成長」 | 比較點的定義，不是模型值 |
| K-66 | 10 km 等效的偵測器：路線中點的固定斷面（`s_m` = 5,000），計數車心越過斷面的車（自車除外），區間為自車通過該斷面的時刻前 30 s 到後 10 s（共 40 s），換算成 veh/h；窗口版與全微觀版各取自己的自車通過時刻 | T7 L6 | **[assumption]** | 規格 §7.3 T2 說「偵測器流量」，沒有位置與區間。窗口前緣 1,000 m、後緣 300 m，在 27.78 m/s 下，斷面在窗口內的時間是自車通過前 36 s 到後 10.8 s，區間取其內 | 量測定義；兩邊用同一個斷面與區間，不依結果調整 |
| K-67 | 10 km 等效的需求：1,200 veh/h/lane（K-08），規劃器 B-RULE 與 B-CAP，種子 1 到 5（K-34）；B-CAP 的常數是規劃器自己的（`port/planners/cap.mjs` 的 0.8 與 30 m） | T7 L6 | 文件＋**[assumption]** | 需求同 K-08；其餘見 K-34 | 報告用 |
| K-68 | 幽靈最小車頭時距 = `headway_s + dt + (gap_m + (L_前 + L_自)/2) / 速度`，headway_s 1.0 s、gap_m 1.7 m、dt 0.1 s；小客車對小客車約 1.33 s，`heavy_vehicle` 對 `heavy_vehicle` 約 1.6 s；M2 的指數平均 `1/rate - 最小值` | W-11 A | 推導＋**[assumption]**（用法） | 三個數字都是入場許可已用的值：1.0 s 是 K-11，1.7 m 是 `window.mjs` `STANDSTILL_GAP_M`，0.1 s 是 `admit` 與 `prefill` 讀領先車在 t0、候選車在 t1 的一個 tick；式子由 `admit` 的條件 `gapLead - gap_m >= speed x headway_s` 與 `gapLead = 間距 - (L_前 + L_自)/2 - speed x dt` 解出，測試 `the minimum is the one admit asks` 用真的 `admit` 驗證（高於最小值 1e-6 s 放入，低 0.01 s 延後）。模型來源 Cowan (1975), Transportation Research 9(6), M2 | 不是新常數，是同一條許可規則的車頭時距形式；平均間隔保持 `1/rate`（測試容差 4.5 個標準誤）；需求超過可載量時取最小值並計 `saturated_pairs`，三個基準需求都沒有飽和 |
| K-69 | 同車道不穿越的間距 `d_m` = 同一式子的公尺形式，速度取前後兩輛自由速度的較小者：`(L_前 + L_自)/2 + gap_m + min(v_前, v_自) x (headway_s + dt)`；後車自由軌跡被前車軌跡減 `d_m` 限制（Newell 2002, Transportation Research Part B 36(3), 195-205），後車不早於前車離原點 `d_m` 才上路 | W-11 B | 推導＋**[assumption]**（用法） | 同 K-68；Newell 的簡化跟車模型是模型來源，沒有用他的任何參數（沒有 tau、沒有阻塞密度） | 開環單向：窗口內的真車不影響幽靈。副作用（報告在 `2026-12-09-v05-longrun.md`）：沒有幽靈換道，一條車道的速度被最慢的車決定，幾乎所有幽靈車流落到 25 m/s，與窗口的速度差消失，窗口邊界進場從 843 降到 13（500 km） |
| K-70 | 前緣進場的期望速度 = 該幽靈車當下的合併速度（`min(類別最高速度, 幽靈速度)`） | W-12 | 推導（不是新數值） | 幽靈速度來自 W-11 的 Newell 合併軌跡（K-69）；`entryDesiredMps`（`port/long/long-episode.mjs`）。被強制放入的車也用幽靈速度（不用被降低的進場速度）當期望速度 | 沒有新常數；後緣與窗口內進場不變；限制見 W-12（被保持的車不會在車隊解散後加速） |
| K-71 | 長程納入凍結 test 分割的規則：基準需求 heavy（1,200 veh/h/lane）下，10 km 與 100 km 各種子 1 到 3（共 6 次）至少 5 次有效，才納入 | T9 凍結（fix 2） | **[assumption]** | K-36（至多 10% 無效）對 n = 6 取整：6 次的 10% 是 0.6 次，容許 0 次無效太嚴也沒有統計意義，取 1 次（5/6）。規則在看到 W-12 結果之前定好，機械套用，不依結果改 | 納入規則，不是模型值。不納入時 long-freeway 在清單內以 manifest 欄位 `dev_only` 標記，不刪模板 |

常數列數：K-01 到 K-71，共 71 列（K-61 到 K-67 是 T7 加入：K-61 到 K-63 給 W-10，K-64 到 K-67 給 L4 與 L6；K-68、K-69 是 T7 fix 1 加入，給 W-11，它們不是新數值，是入場許可常數的推導形式；K-70、K-71 是 T7 fix 2 加入：K-70 給 W-12，不是新數值，K-71 是長程納入凍結 test 分割的規則）。其中 **[assumption]** 的列共 43 列（整列是 [assumption] 的 42 列，K-30 只有 25 m/s 夾具是），見第 5 節。

## 3. 未簽核規則：最簡形式與日後歸屬

每條一句話。這些都預設關，常數都標 **[assumption]** 或有出處，不依任何執行結果調整。

| 列 | 最簡形式（一句話） | 日後的 G27 歸屬 |
| --- | --- | --- |
| W-01 | 只有一個動作鍵：依 id 把車從世界移除、發一個 `retire` 事件，其他車輛行為一律不變。 | 沒有對應的 D 項（基礎設施，不是行為規則）；歸屬由使用者在 G27 簽核時決定 |
| W-02 | 沿路以自由流軌跡走的 Poisson 幽靈車，進窗口時才實體化；實體化前加一道固定 1.0 s 的前後車頭時距許可，延後超過 5 s 被迫放入並記為無效。 | D34（插入與入場，建議 (b) 統一用 I2）、D11（亂數串流）；D10（抽樣的時間結構）。若 C++ 化，由使用者決定是否併入 |
| W-03 | 自車前後各一個固定長度的窗口，越界加邊距後移除，不回頭影響窗口外。 | 沒有對應的 D 項（需求與窗口策略，介面層）；G17 中觀銜接（決定 U2）與 G18 CTM 才會提供前方路段狀態 |
| W-04 | 只計數：前緣壅塞、後緣被擋、入場間距、佇列截短；超過固定累計時間就把記錄標為無效。 | 沒有（量測定義） |
| W-05 | 版本軸一致才比較；成對差異加 t 檢定與 Holm；沒有總分。 | 沒有（規格 §6.5 的量測定義） |
| W-06 | 兩線道匝道的內側線在匝道內以同一套必要轉換（8 s、1.0 s、3.0 s）換到外側線再匯入。 | D42（第 4 期）；G12 C-185 待簽核 |
| W-07 | 左側進出口把必要轉換的「向右」鏡像為「向左」，不新增常數。 | D42（第 4 期）；G12 C-182 待簽核 |
| W-08 | 集散道路與織出口只在探測證明現有 `weave_priority` 與 `exit-zones` 不夠時才補規則。 | D36、D37（排序、輪流）、D42 |
| W-09 | 入口必要區套用與出口相同的每區 `gap_policy "relative-braking-v1"`，不新增常數。 | D42 的換道空隙部分（V-15 的範圍延伸）；歸屬由使用者在 G27 簽核時決定 |

## 4. 決定 C1 到 C4（provisional）

全部標記：**provisional (controller 12-08, user may veto)**。來源是計畫「給使用者的決定」中的控制者暫定決定。U1（P5、P7）與 U2（中觀銜接）是另外給使用者的決定，建議都是「現在不做」，不排程，不在本登記的規則列內。

| 決定 | 內容 | 否決時的後果 | 影響的列 |
| --- | --- | --- | --- |
| C1 | 擴大 G12-D13 (c) 到 v0.5：新規則（W-02、W-03、W-06 到 W-08）用最簡形式、預設關、常數標 [assumption]、不擬合、日後歸 G27 的 D 項 | W-06 到 W-08 不建，`stack`、`turbine`、`directional_y` 維持 `structure-only`；W-02、W-03 不建，長程只能用全微觀（上限約 20 km） | W-01 到 W-03、W-06 到 W-08 |
| C2 | 凍結基準只含 C++ 能跑的模板（40 個）；JS 混合的 `long-corridor/*` 留在 v0 套件，不進凍結清單 | 要把 JS 混合世界納入，C++ 閘門不適用，違反 C++ 優先規則 | K-55 |
| C3 | 不設單一總分；結果比較是成對差異加 Holm 校正；10 km 等效只報告（依規格 §6.3(c)） | 等 E1、E2 證明指標能改變排名後另立版本 | W-05、K-23 |
| C4 | T11（stack、turbine、directional_y）延後，因為它們要兩線道匝道與左側換道的新 C++ 規則（C-182、C-185 仍待簽核） | 使用者簽核並要這三型時，T11 在 wave 3 做 | W-06、W-07 |

## 5. 所有 [assumption] 一覽

在這份登記之外不得新增 [assumption]；新增必須先改本登記。

| 常數列 | 內容 | 性質（為何不是擬合） |
| --- | --- | --- |
| K-01、K-02、K-03 | `rear_m` 300、`front_m` 1,000、`margin_m` 100 | 窗口設計值 |
| K-09 | 壅塞需求 2,400 veh/h/lane | 壅塞格的需求，流量包絡，不保證壅塞 |
| K-11 | 入場車頭時距 1.0 s（值有來源，用法沒有） | 介面層許可門檻 |
| K-12、K-13 | 延後上限 5 s、強制入場速度 | 避免無限等待的上限 |
| K-14 到 K-19 | 前緣帶 300 m、13.89 m/s、100 tick、三個無效條件 | 警示與有效性標記，不是閘門 |
| K-24、K-59 | 活堆積與核心 VmHWM 的 1.1 倍（Node RSS 只報告） | 沒有規格數值；失敗如實報告 |
| K-30（25 m/s）、K-31、K-32 | 探測夾具、探測長度、停止規則門檻 | 探測選擇，探測前定好 |
| K-33、K-34、K-35 | 靈敏度、等效比較種子、長程 dev 種子 | 報告用 |
| K-36 | 10% 觸發值 | 給使用者的決定 |
| K-37、K-38、K-40、K-44、K-45 | 60 s、0.1 m/s、0.01 m/s、0.8 倍、300 s | v0.4 閘門模組已標 [assumption]，沿用 |
| K-46 | 種子 1 到 3、600 s | 測試選擇 |
| K-50 | 長程 test 種子數 5 | 成本考量 |
| K-52、K-53 | Holm 家族、數值容差 | 沒有規格指定；改了不必重跑 |
| K-56、K-57、K-58 | 測試夾具 | 與現實值無關 |
| K-62、K-63 | 大型車占比 0.122、20 t 條件套用範圍（W-10；速度 K-61 有來源） | 介面層需求組成與套用範圍，執行前定，不調整 |
| K-64、K-65、K-66、K-67 | L4 檢查點間距與比較點、L6 的偵測器與需求 | 取樣與量測定義，報告用 |
| K-68、K-69 | W-11 的最小車頭時距與同車道不穿越間距 | 由 K-11、K-12 的入場許可推出的形式，用法是 [assumption]，不調整 |
| K-71 | 長程納入 test 分割的 5/6 規則 | 規則在結果之前定好，機械套用，不調整 |

以列計：整列是 [assumption] 的 42 列是 K-01、K-02、K-03、K-09、K-11、K-12、K-13、K-14、K-15、K-16、K-17、K-18、K-19、K-24、K-31、K-32、K-33、K-34、K-35、K-36、K-37、K-38、K-40、K-44、K-45、K-46、K-50、K-52、K-53、K-56、K-57、K-58、K-59、K-62、K-63、K-64、K-65、K-66、K-67、K-68、K-69、K-71；再加 K-30 一列（只有 25 m/s 是），共 43 列，與第 2 節末尾相同。

## 6. 計畫與程式的不一致（供控制者決定要不要改計畫）

下列都是這份登記用「目前這棵樹上實際讀到的值」處理；沒有改計畫。

1. **`native/core/world/lane_change.cpp` 的行號整體位移約 2 行。** 計畫 Global Constraints 與常數登記寫意圖 `:21`、空隙 `:23`、冷卻 `:24`、最多 4 段 `:28`、路徑邊距 `:32`、慢車門檻 `:29`。這棵樹實際是 `:23`、`:25`、`:26`、`:30`、`:34`、`:31`（K-20、K-25 到 K-29）。數值本身（8.0、1.0、3.0、4、2.75、2.0）沒變。原因是計畫引用的是 v0.4 分支（afe3a70），這棵樹是 v0.4 合併 main 之後的內容。
2. **`native/core/world/scenario.cpp:377` 不是 `leader_headway_s` 的預設值。** 該行是一段拒絕訊息；預設 `std::max(1.0, scenario.dt)` 在 `:385`（K-11）。計畫的 `closed_loop` 鍵白名單 `:213-214` 與未知鍵拒絕 `:245`：白名單函式從 `:207` 開始，拒絕訊息 `Unsupported closed_loop setting in Slice 3: <key>` 在 `:247`。
3. **`research/v04/interchange-gates.mjs` 的 `FLOW_ENVELOPE_VEH_PER_H` 在 `:11`，計畫寫 `:12`**（常數登記的壅塞需求列；`:12` 是 `MEAN_SPEED_RATIO`）。計畫「閘門 A1 到 A6 常數」列寫 `:6-13`，範圍是對的。
4. **100 km/h 的煞停距離寫錯。** 計畫常數登記寫「100 km/h 時以 4 m/s² 煞停約 190 m」。27.78 m/s 在 4 m/s² 是 96.5 m；約 190 m 是 2 m/s²（192.9 m）的值（K-05）。對 `rear_m` 300 m 的下限結論不變（兩者都小於 300 m），只是敘述要改。
5. **`research/corridor-native-interaction.test.mjs:9` 不是 `JUNCTION_CORE_CLI` 略過樣板。** 該行是一行 import；`const cli = process.env.JUNCTION_CORE_CLI` 在 `:12`（計畫 Global Constraints「測試命名」）。
6. **計畫的常數登記漏列：** 閘門模組的 `FLOW_BIN_S` 300 s（K-45）、T2a 與 T7 的探測長度與種子（K-30 到 K-35）、K-23 兩個等效容差各自、t 分布與 Holm 的數值容差與家族（K-52、K-53）、T6 與 T7 的測試夾具數字（K-56 到 K-58）。這份登記補上。
7. **2,400 veh/h/lane 低於臨界密度（約 24 對 28 veh/km/lane）。** 計畫已寫「不保證觸發」；這裡明記它是自由流上限包絡，T7 對 U2 的證據不能只靠它（計畫 U2 已有同樣的限制）。
8. **W-02 的 JS 實作與 C++ 優先規則的關係**：計畫用「介面層，不是車輛行為」為由允許 `port/` JS。這份登記依計畫處理（W-02、W-03 標「介面層」），但**沒有任何已簽核的規則說「窗口與入場許可算介面層」**；這個分類是控制者的決定（C1 的一部分）。若使用者認為入場許可算車輛行為，W-02 的 C++ 版要提前，T6 要改。

## 7. 沒有做的事

沒有改任何程式、夾具、`native/`、G32 雜湊鎖定檔、`docs/status/*`、`docs/realism-goals.md`、`CLAUDE.md`、`AGENTS.md`；沒有讀 `research/fixtures/` 的資料內容與留出日；沒有建置、沒有跑任何模擬或測試。T0 的基準（二進位雜湊、pin、6 個 episode 雜湊）不在這份文件內。
