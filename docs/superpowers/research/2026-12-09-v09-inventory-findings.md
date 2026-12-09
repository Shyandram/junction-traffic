# v0.9 盤點發現的處理（Task 3）：過時文件與 C4、C5、C6

日期：2026-12-09。對應計畫 `docs/superpowers/plans/2026-12-09-v09-field-calibration.md` Task 3 與主控裁定 C3 到 C6。讀的程式是分支 `v09-t34` 的基底 `f69e9b18`。INV 指 `2026-12-09-g27-cpp-rule-inventory.md`。**只改文件，沒有改任何 C++、JS 行為或常數，沒有跑模擬。**

## 0. 結論

| 項目 | 做了什麼 | 對建議的影響 |
| --- | --- | --- |
| C3 README | 重寫 `native/core/world/README.md` 的「尚未實作」清單，並更正頂端「Remaining gaps」一句；V-03 登記列改為「未實作」 | 完成。**INV 附錄 A 說 README 的 Signals 一行與程式相符，這句不對**：RTOR、閃紅、號誌故障與備援都已實作（第 1 節） |
| C4 緊急車通道 | 只寫文件註記（第 3 節）；另有 4 個 INV 沒列的通道常數（增補文件 N-118） | 建議不變：C++ 為準，登記具名 [assumption]（K-515），**把 N-118 的四個數字一起登記** |
| C5 抓地力 | 列出兩邊規則（第 4 節） | **前提要更正：** JS 研究核心（`research/corridor-weather.mjs:5`）與 C++ 一樣只收 (0, 1]；只有 `physics/weather.js:201` 沒有上限。建議從「匯出器加檢查」降為「只寫 README」（已寫），檢查可省 |
| C6 JS 選項 | 列表（第 5 節） | 建議不變；**另發現 `allow_concurrent_followers`（C-106）在 C++ 是被默默忽略，不是被拒絕**，而 AMIT 套件會設它，T5 要先確認 |

## 1. README 對帳（INV D、L 節每一列）

「舊 README」是改前的「What Is Not Implemented Yet」與 Scenario loader 的 Remaining gaps 句。「矛盾」欄：舊文與程式或 INV 相反者寫「是」。

| INV 列 | 規則 | 舊 README | 程式與新 README | 矛盾 |
| --- | --- | --- | --- | --- |
| N-035 | 讓路規則（`yield_rules`） | 「independent yield rules」未實作 | 已實作（`scenario.cpp:1566` `parse_yields`）；新 README 列在「Built since Slice 4」 | 是 |
| N-036、N-037 | 讓路細節、圓環模式 | 未提 | 已實作，併入同一條 | 否 |
| N-038 | 保留式互斥 | 未提 | 已實作（Unsignalized control 條） | 否 |
| N-039、N-040 | 無號誌路口（台灣、日本、新加坡） | 「Taiwan unsignalized junctions」未實作 | 已實作（`unsignalized_junctions`，`scenario.cpp:1396`） | 是 |
| N-041、N-042 | 多向停 | 「all-way stops」未實作 | 已實作（`all_way_stops`，`scenario.cpp:1373`） | 是 |
| N-043 | 路徑衝突（占用即停） | 「path conflicts」未實作 | 簡化版已實作；ETA 優先版只匯出給 JS（INV 附錄 A）。新 README 寫明 | 是（部分） |
| N-044、N-045 | 單線路段 | 未提 | 已實作（`single_lane_sections`） | 否 |
| N-046 | 出口接收（下游排隊） | 未提 | 已實作 | 否 |
| N-047、N-048 | 無號誌無規則路口（`bare_junction`） | 未提 | 已實作 | 否 |
| N-049、N-050 | 同步排序、閘門順序 | 未提 | 已實作 | 否 |
| N-026 | 閃紅＝停止標誌 | 「flashing red/yellow」未實作 | 閃紅已實作；閃黃只當可進，`caution_speed_mps` 載入被拒（`scenario.cpp:1202`）。新 README 兩者分開寫 | 是（閃紅） |
| N-027 | 紅燈右轉 | 「RTOR」未實作 | 已實作（`parse_yields("right_turn_on_red",true)`，`scenario.cpp:1567`） | 是 |
| N-030 | 闖紅燈（腳本視窗） | 「red-entry behaviour」未實作 | 只有腳本化 `red_entry` 視窗已實作；隨機闖紅燈沒有。新 README 寫明 | 是（部分） |
| N-031 | 號誌故障與備援 | 「signal faults and fail-safes」未實作 | 已實作（`signal_faults`、`signal_fallbacks`，`scenario.cpp:2981-3030`） | 是 |
| N-032 | 緊急車號誌優先 | 「signal priority」未實作 | 已實作 | 是 |
| N-099 | 封路與壅塞改道 | 「congestion rerouting」未實作 | 已實作（`world.cpp:5004-5062`） | 是 |
| N-101 | 平交道 | 「rail crossings」未實作 | 已實作（`rail_crossings`） | 是 |
| N-102 | 公車停站 | 「transit stops」未實作 | 已實作（`transit_stop`） | 是 |
| N-103 | 故障車避車 | 「vehicle failures, repairs and pullovers」未實作 | 已實作（`vehicle_failure`、`emergency_pullovers`） | 是 |
| N-104、N-105 | 待轉區 | 未提 | 已實作（`waiting_areas`） | 否 |
| N-106 | 路邊停車、事故、物件 | 「road closures and incidents beyond roadside stops」 | 已實作（`closures`、`road_incidents`） | 是 |
| N-107 | 停車場 | 「parking facilities」未實作 | 已實作（`parking` 側檔，`scenario.cpp:2441`） | 是 |
| N-083、N-084 | 緊急車通道與察覺 | 「emergency response, passage」未實作 | 已實作（`emergency_passages`，`scenario.cpp:2875`） | 是 |
| N-052 | C-MZ1 匯流仲裁 | 「approach_following and predictive_zipper legacy merge guards」未實作 | 這兩個模式在 C++ 一律改走 C-MZ1（`scenario.cpp:2104-2106`）；新 README 寫明 | 部分 |
| N-086 | 逐車腳本反應 | 「driver response delays and profiles」未實作 | 腳本化 `driver_response` 已實作；範圍抽樣沒有（C-41，第 5 節） | 部分 |
| 附錄 C | 流量檢查點 | 「exact-flow checkpoints」未實作 | `checkpoint_flow`、`restore_flow` 存在（`world.cpp:3837`、`:3893`），是基礎設施 | 是 |
| 感測 | `range_sensors` 輸出、視線、路面片 | 「active range_sensors outputs (accepted … and ignored)」「surface patches」「driver visibility occlusion」未實作 | phase 1b 下掃描列已輸出（`stream.cpp:999`）、視線側檔與路面片（`world.cpp:4312`）已實作 | 是 |

仍然**沒有**的（舊文與程式一致，新文保留）：停車位置退縮（C-13、C-14）、黃燈承諾（C-54）、起動反應（C-15、C-16）、幾何轉向淨空、同時追隨（C-106）、低速開口加速（C-87）、閃黃警戒速度、沒有 C++ 對應的 S 規則、高速公路未建項目、沙盒缺口。新 README 另標「v0.9 預定新增」一段。

**INV 附錄 A 的更正：** 附錄 A 第二點說「README 的 Signals 一行（setback、red-entry、黃燈承諾、起動、閃燈）與程式相符」。**不符的部分是 RTOR、閃紅、故障與備援（都已實作）。** INV 本文沒有錯，這句只在附錄；本任務沒有改 INV，這裡只記錄。

## 2. V-03

`docs/superpowers/research/2026-12-08-v04-rules-register.md`：§1 的 V-03 列狀態改為「未實作（v0.9 T3 更正）：`closed_loop.freeway.merge_urgency` 以 `true` 載入被拒絕」，註明程式位置 `native/core/world/freeway.cpp:58-66`（布林值只收 `false`，`true` 丟出 `merge_urgency is not built in v0.4`）與依據（匯流探測沒有停滯，`2026-12-08-v04-merge-probe.md`）；§0 的狀態分類表把 V-03 從「未簽核，最簡形式」移到「未做」；常數表 `urgent_from_remaining_m` 加註「C++ 不讀這個欄位」；§3 的 V-03 句加「未實作」前綴。原簽核狀態字樣保留（歷史）。

## 3. C4：緊急車通道常數（只寫註記，不量化）

| 量 | C++（`native/core/world/world.cpp`） | JS（`research/corridor-emergency-passage.mjs`） |
| --- | --- | --- |
| 讓路車側移速度 | 0.9 m/s（`:2454`，`±0.9*dt`） | 0.8 m/s（`:14`，`lateral_speed_mps` 預設，設定可蓋） |
| 讓道時的速度上限 | 4.0 m/s，只對讓路車、不對應變車（`:2439`） | 2.5 m/s（`:17`，`yield_speed_mps`）；應變車通行另有 7 m/s（`:18`，`pass_speed_mps`） |
| 側移目標 | 同車道通道：`(通道寬 − 車寬)/2`，朝應變車反側；跨車道線通道：`0.63 × 通道偏移`（`:2438`） | 由 `compileEmergencyPassage` 內的規劃逐車算出 `target_offset_m`（`:251-336`），不是固定比例 |
| 側向淨距、邊緣淨距 | 沒有對應常數；改用前後 `max(1.5 m, 3·v·dt)` 內有車就不動（`:2445`） | 0.2 m、0.1 m（`:15-16`，`lateral_clearance_m`、`edge_clearance_m`） |
| 通道啟動窗 | 位置 ≤ 通道終點 − 10 m；應變車在自己後方 6 m 到前方 45 m；同車道通道寬 ≥ 兩車寬和 + 0.35 m（`:5459-5468`，**INV 沒列，見增補 N-118**） | 規劃函式內的幾何判斷（本任務沒有逐行比對） |
| 可調設定 | **沒有**：常數寫死在 `world.cpp`，`emergency_passages` 列只有 `id`、`responder_lane_id`、`mode`、`source_s_m`、`adjacent_lane_id` | `settings` 可覆寫五個值（`:256`） |

- **沒有找到 0.63、0.9、4.0、1.5、3 倍的 JS 對應，也沒有在 `docs/` 找到 0.63 的出處**（grep `0.63` 只出現在無關的統計表）。**未驗證**：可能是 C++ 通道模型本來就不同，也可能是移植時的差異。本任務沒有量化差異，沒有跑任何對照。
- **兩邊結構也不同**（規劃：JS 逐車規劃，C++ 固定比例；設定：JS 可調，C++ 不可調），所以「對齊常數」不會讓兩邊一致，只會讓一組常數一致。
- **建議（C4）：** 維持裁定：C++ 為準；在 `2026-12-09-v09-rules-register.md` 登記具名 [assumption] 常數 K-515，內容是 `0.63`、`0.9 m/s`、`4.0 m/s`、`1.5 m`、`3·v·dt`，加增補文件 N-118 的 `10 m`、`−6 m`、`+45 m`、`0.35 m`；標「無出處、不擬合、不對齊 JS、屬 D57 範圍外」。**給 Task 1 的登記列草稿（我沒有寫進登記檔）：**

> K-515 | 緊急車通道的 C++ 常數 | 0.63（目標偏移比例）、0.9 m/s（側移）、4.0 m/s（讓道上限）、1.5 m 與 3·v·dt（前後淨距）、10 m、−6 m、+45 m、0.35 m（啟動窗）| [assumption]，無出處；與 JS 預設（0.8、2.5、7、0.2、0.1）不同；不擬合、不對齊 | `world.cpp:2433-2461`、`:5451-5475`；N-083、N-118

## 4. C5：抓地力大於 1

| | 規則 | 位置 |
| --- | --- | --- |
| C++ 載入 | 天氣體積 `grip_scale`、環境期間、乾燥 `wet_grip_scale` 只收 (0, 1]；大於 1 載入失敗 | `scenario.cpp:774`、`:804`、`:832`、`:864` |
| C++ 取值 | 多個體積與環境取最小值 | `weather.cpp:31-59`（`driving_at`） |
| JS 研究核心（跑套件用） | **一樣只收 (0, 1]**（`isGripScale`）；取最小值 | `research/corridor-weather.mjs:5`、`:14`、`:159`、`:222` |
| JS 物理交通模型 | **沒有上限**，且體積抓地力**相乘** | `physics/weather.js:201`（INV 與計畫引用 `:199`，實際在 `:201`），由 `physics/traffic.js:42`、`:51` 呼叫 |
| Studio 建構器（匯出沙盒套件） | 已夾到 ≤ 1，並驗證 0 < x ≤ 1 | `studio/builder/sandbox-package.mjs:535`、`studio/builder/scenario.mjs:288` |
| 套件匯出器 `research/corridor-package.mjs` | 把天氣側檔原樣寫出，不檢查抓地力 | `corridor-package.mjs:14` |

- **更正：** INV 附錄 A 與計畫 C5 的前提（「JS 能跑、C++ 載入失敗」）只在 `physics/weather.js` 這條路成立；它不是跑套件的核心。**會被匯成套件並進 C++ 的路徑（研究核心、Studio 建構器）都已限制在 (0, 1]。**
- **README：** 已寫（「Grip above 1」一條，說明兩邊範圍與唯一的例外）。
- **建議（C5）：** 維持「C++ 照批次 4、JS 不改」；**不在匯出器加檢查**（沒有已知會產生 > 1 的來源；若控制者仍要，是一行呼叫 `research/corridor-weather.mjs` 的驗證，屬介面層，約 0.1 日）。批次 4 已簽的上限 1 不受影響。

## 5. C6：JS 選項沒移植到 C++（INV §O.2）

「C++ 現況」欄是我在程式裡查到的行為：**拒絕**＝載入丟錯；**忽略**＝鍵存在也不被讀、也不被拒。

| JS 規則（舊編號） | 簽核（舊） | C++ 現況 | 建議（C6） |
| --- | --- | --- | --- |
| 閃黃警戒速度與讓路（C-10、C-100、C-102、C-24） | 部分已簽 | **拒絕**：movement 鍵 `caution_speed_mps`（`scenario.cpp:1202`）；閃黃只當可進 | 維持拒絕，列 README |
| 停車位置退縮（C-13、C-14） | 已簽（D28） | 沒有鍵，**忽略**；停在入口線上 | **移植**（D28，T11） |
| 綠燈起動（C-15、C-16） | 已簽（D29） | 沒有，綠燈整隊同時可加速 | **移植**（D29，T11） |
| 起動確認細節（C-89 到 C-92） | 待簽 | 沒有 | 不移植；T11 只做 D29 的主體 |
| 黃燈承諾（C-54） | 已簽（D24） | 沒有；黃燈＝紅燈，停不下通過並記 `red_overrun`（N-024） | **移植**（D24，T12） |
| 個性範圍（C-41） | 已簽（D4、D31） | 只有逐車覆寫入口（N-020）；沒有範圍抽樣 | **移植**（D31，T12） |
| 幾何轉向淨空（C-72） | 已簽（D36） | **拒絕**：map 鍵 `geometric_movement_clearance`（`scenario.cpp:1079`） | 維持拒絕 |
| 同時追隨（C-106） | 待簽 | **忽略**：`allow_concurrent_followers` 不在拒絕清單，C++ 沒有讀它 | 維持不移植，**但要注意：AMIT 套件會設它**（`research/amit-calibration.mjs:246`、`:1047`，`research/amit-parallel-geometry.mjs:189`，`research/amit-crosswalk-traffic.mjs:353`）。T5 開工第一步要確認匯出的 C++ 套件是否帶這個鍵；帶的話，C++ 與 JS 在該 movement 的放行會不同，要記入 T5 與 T7 的差異表。**這和 INV §O.2 的「未移植」相符，但 INV 沒有寫「忽略而非拒絕」** |
| 低速開口加速（C-87） | 待簽 | 沒有 | **候補**：T16 若顯示放行時距缺口來自它，才在後備前移植 |
| 有待轉區的路線選擇（C-88）、清空改道的號誌預報（C-105） | 待簽 | 沒有 | 維持沒有 |
| 匯流 approach_following／predictive_zipper 細節（C-115、C-116、C-118 到 C-123、C-125） | 待簽 | 兩個模式改走 C-MZ1（`scenario.cpp:2104-2106`）；專屬鍵在未走仲裁時**拒絕**（`:2111-2115`） | 維持（已被 C-MZ1 取代） |
| `braking_approach_priority`、`receiving_approach_guard`（C-138、C-139） | 待簽 | 沒有鍵、**忽略** | 維持沒有 |
| `merge_urgency`（C-192，V-03） | 未簽 | **拒絕**（`freeway.cpp:58-66`） | 維持拒絕 |

**給 Task 2、Task 5 的提醒：** C-13 到 C-16、C-54、C-41 都要加在 `world.cpp` 的純量路徑**與**批次路徑兩處（見 `2026-12-09-v09-inventory-gate.md` 末段）。

## 6. 給控制者的建議摘要

| 編號 | 建議 | 變動 |
| --- | --- | --- |
| C3 | 已完成（README、V-03） | 無 |
| C4 | 採原建議；K-515 的內容加上 N-118 的四個數字（草稿在第 3 節） | 範圍小幅擴大 |
| C5 | **改成只寫 README（已寫）；不加匯出器檢查**，因為研究核心已限制 (0, 1] | 比原建議少一項工作 |
| C6 | 採原建議；T5 開工先查 `allow_concurrent_followers` | 新增一項檢查 |
