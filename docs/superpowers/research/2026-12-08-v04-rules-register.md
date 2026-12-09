# v0.4 高速公路規則登記（2026-12-08）

對應計畫：`docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md` 的任務 2。這份只寫文件，沒有改程式、沒有跑任何東西。

依據：
- G12 規格 `docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md`：§3.3（行為凍結與 (c) 範圍）、§6.1（F-01～F-30 總表）、§12 簽核；
- G27 設計 `docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md` §6.5（D73～D75）、D35、D42；
- G27 規則清單 `docs/superpowers/research/2026-11-26-g27-rule-inventory.md`（C-37、C-38、C-170～C-180）；
- v0.4 盤點 `docs/superpowers/research/2026-12-08-v04-inventory.md`；
- F1 的 C-181～C-188 讀自分支 `g12-f1-plan` 的清單（`git show g12-f1-plan:docs/superpowers/research/2026-11-26-g27-rule-inventory.md`）。

## 0. 怎麼讀

**狀態欄用四個詞：**

| 狀態 | 意思 |
| --- | --- |
| 已簽核 | 使用者簽核過的 D 項或 C- 列（日期寫在列裡） |
| (c) 允許 | 落在 G12-D13 (c) 範圍內（使用者同意 2026-11-27；規格 §3.3 的「(c) 可以現在做」表）：形式由 SUMO 文件完整寫出或只是地圖資料，預設關，常數只取文件或 repo 既有值 |
| 未簽核，最簡形式 | 不在已簽核範圍，靠決定 D1 才能做。照路線圖 v0.3 的做法：只做最簡單的一版，預設關，常數標 **[assumption]**，不擬合 |
| 未做 | v0.4 不實作，只說明原因 |

**決定 D1～D5 目前是「provisional (controller 12-08, user may veto)」：** 主控先採用計畫的建議，使用者可以否決。完整文字在第 4 節。

**常數規則：** 每個數字都有一格出處，出處只能是：規格章節、設計規範表、repo 既有值（`file:line`）、其他文件的章節，或 **[assumption]**。**[assumption]** 的意思是沒有出處，也不是看了執行結果之後選的。選值發生在執行之前，值寫進模板或測試，不寫成程式預設。

**開關名：** 都在 manifest 的 `closed_loop.freeway` 區塊內（任務 4 建立，區塊不存在時所有輸出逐位元不變），布林值，預設 false。例外是 `required_successor_transfer_routes`，它是 `closed_loop` 底下的獨立鍵（沿用 F1 的鍵名，讓 F1 的建構器不用改）。

## 1. 規則列

| 列 | 規則（規格 §） | 狀態 | 開關名 | 常數與出處 | 負責任務 |
| --- | --- | --- | --- | --- | --- |
| V-01 | **F-01 非小客車的強制換道（J14）**（§6.2 F-01；§3.3「(c) 不做」第一項） | 未簽核，最簡形式（D1）。歸 D42，第 4 期 | `closed_loop.freeway.class_lane_changes` | 意圖 8 s、空隙 1.0 s、冷卻 3.0 s、最多 4 段轉換：repo 既有值 `native/core/world/lane_change.cpp:21,23,24,28`（清單 C-37、C-172；G12-D16 答「否」，維持具名常數）。不為各車種另設常數 | T4 |
| V-02 | **F-01 後繼車道之後的必要轉換**（§6.2 F-01；交流道連接道要用） | 未簽核，最簡形式（D1）。歸 D42，第 4 期。取代 F1 的 C-188（已撤回，見 §5） | `closed_loop.required_successor_transfer_routes`（`true` 或 `{ cuts }`） | 每次搜尋 4,096 個狀態單位、每個場景 32,768：**[assumption]**（F1 C-188 量測 Codex 私有原型的搜尋計數，是計算上限，不是模型值；沿用是為了 F1 場景不用改）。最多 4 段：`lane_change.cpp:28`。搜尋順序（先不轉換、再少轉換、再依後繼與區 id）：F1 C-188 的寫法，沒有數字。測試用的「512 筆相同請求」：**[assumption]**（測試參數） | T6 |
| V-03 | **F-03 緊迫度＋F-15 強制匯入**（§6.2 F-03；§6.5 F-15） | **未實作（v0.9 T3 更正，2026-12-09）：`closed_loop.freeway.merge_urgency` 以 `true` 載入被拒絕**（`native/core/world/freeway.cpp:58-66`：布林值只收 `false`，`true` 丟出 `merge_urgency is not built in v0.4`）；匯流探測沒有停滯（`2026-12-08-v04-merge-probe.md`），所以只保留開關名。下列「常數」與 §3 的最簡形式是當時的設計，**目前沒有任何程式讀它們**。原簽核狀態：未簽核，最簡形式（D1）。歸 D74 (a)，與 D35 合用（F-03 第 4 期、D35 的部分第 3 期） | `closed_loop.freeway.merge_urgency` | 場景參數 `urgent_from_remaining_m`：**[assumption]**，程式沒有預設值，由模板在執行前寫入。緊迫段以下的空隙：`relative-braking-v1`（`lane_change.cpp:787-793`，`:944`，`:1037`），後車延遲用舊值 `GAP_SECONDS` 1.0 s（`lane_change.cpp:23`；規格 §6.2 F-03「D54 之前沿用舊值」）。緊迫段以上：現有的 1.0 s 規則。規格的 h(r) 形狀是 [假設]，這裡不採用連續函數 | T7 |
| V-04 | **F-14 加速車道的匯入空隙**（§6.5 F-14） | 結構：(c) 允許，已簽核（C-177 `acceleration_lane: "dead-end"`，2026-11-27）。行為：沿用現有固定空隙，不加新規則；每車臨界間距屬 D35 (b)，第 3 期，v0.4 不做 | 無新開關（F0 的 JS 開關 `acceleration_lane`） | 固定空隙 1.0 s：`lane_change.cpp:23`（清單 C-38）。探測用的需求（主線 3 車道 1,800 veh/h，匝道 600 veh/h，3 個種子）：**[assumption]**，探測夾具，不是模型值 | T7（探測）、T10a |
| V-05 | **F-16 合作讓行**（§6.5 F-16；G12-D6） | 未簽核，最簡形式（D1）。D73 簽了原則（確定版、所有車一樣，V-G12-3，2026-11-27），形式沒簽，SUMO 的 lcCooperative 決策式文件沒寫（§3.3 排除在 (c) 外）。歸 D73，第 4 期 | `closed_loop.freeway.cooperative_yield` | 場景參數 `yield_decel_mps2`：**[assumption]**，程式沒有預設值，由模板在執行前寫入。「匯入視窗」用該匯流區自己的長度，沒有新數字。判斷後車是否已在 `relative-braking-v1` 內：`lane_change.cpp:787` | T7 |
| V-06 | **F-17 禮讓換道**（主線外側車在入口前移往內側）（§6.5） | 未做。計畫 T7 只寫了減速上限，沒有「往內側換道」的行為，所以不算 F-17 的最簡形式。建議 v0.5。歸 D73 | 無 | 無 | 無（見第 6 節提醒） |
| V-07 | **F-19 交織段的優先規則（防死結）**（§6.2 F-19） | 連接方式：(c) 允許，已簽核（C-178，只改 SUMO 輸出）。Junction 端的執行期優先規則：未簽核，最簡形式（D1）。歸 D42，第 4 期 | `closed_loop.freeway.weave_priority` | 規則本身沒有數字。停滯判定 60 s：**[assumption]**（閘門 A4，無出處）。交織長度 220 m 只是 F1 cloverleaf 的探測現象（F1 final-gate §7，`2026-11-28-g12-f1-results/final-gate.md`），不是模型常數 | T9 |
| V-08 | **F-22 錯過出口**（§6.2 F-22；G12-D8） | 小客車：已簽核（C-173，2026-11-27）。擴到 bus、heavy_vehicle、articulated_vehicle：未簽核，最簡形式（D1）。歸 D42，第 4 期 | 小客車不用開關；其餘車種隨 `class_lane_changes` | 沒有數字。續行到下一個出口，不停在 hold 點（規格 §6.2 F-22；G12-D8） | T4（切換）、T6（測試）、T9 |
| V-09 | **F-11 依車種的車道速限（只有地圖資料）**（§6.4 F-11） | (c) 允許，已簽核（C-179，2026-11-27）。速度係數那一半（D32 (b)）不做 | `closed_loop.freeway.class_speed_limits`，車道欄位 `speed_limit_by_type_mps` | 有效上限 = min(車道速限, 該車種上限)，硬上限（同現有 C-06）。匝道與環道速限：規範 §4.3 的 `rampDesignSpeedRange`（`research/freeway-design-code.mjs`）。T4 測試用的 22.2 與 27.8 m/s：**[assumption]**（測試夾具）；容差 0.01 m/s：**[assumption]**（測試容差）。C++ 不依曲率減速（`2026-12-07-ui2-capability-probe.md` 結論 3），所以速限是唯一的彎道控制 | T4、T5 |
| V-10 | **F-27 車道許可層（含 F-06 大型車、F-26 機車的靜態許可）**（§6.3 F-27） | (c) 允許，已簽核（C-175，2026-11-27）。C++ 已有 `allowed_types`（`scenario.cpp:1095`），本期只新增一項載入檢查：起始車道禁止該車種時，載入就拒絕並寫出車道 id（不是行為規則） | 無（既有）；載入檢查隨 `closed_loop.freeway` | 沒有數字 | T4 |
| V-11 | **F-20 車道縮減的模板降階**（§6.5 F-20；§5.2 車道縮減列） | 只有地圖結構，不加行為：行為沿用現有末端匯流（C-25）。不在 §3.3 的 (c) 表內，靠 D1 涵蓋。歸 D36、D37、D74（併入位置） | 無新開關（JS 規則值 `class_speed_limits`、`class_lane_changes` 見 V-01、V-09） | 漸變 Vd/2 : 1：規格 §5.2 車道縮減列，數值取自 `DESIGN_CODE`（T5 測試斷言對照表，不寫死）。匯流保持 35 m（`MERGE_HOLD_M`，`research/ankeng-ramp-model.mjs:17`，`research/freeway-template.mjs:69`）：repo 既有值，但**是看了一次執行結果之後才採用的啟發式**（F0 final-gate §7），使用者還沒裁定；沿用，不改。收斂長度 `END_MERGE_CONVERGENCE_M` 35 m：同上，待使用者決定 | T5 |
| V-12 | **F-12 最低速限**（§6.4） | 未做。它是 D32 的下截斷（E-1），屬速度係數那一半，D32 在第 2 期擬合；v0.4 沒有速度係數，沒有東西可以截斷 | 無 | 無 | 無 |
| V-13 | **F-25 匝道儀控**（§6.6） | 未做。屬 F2 的控制，不屬 G27 分期；路線圖 v0.4 沒有要求 | 無 | 無 | 無 |
| V-14 | **必要轉換的淨空距離隨接近速度調整**（出口換道的保持淨空；調查 `2026-12-08-v04-exit-lane-change.md` §3.1、§9 候選 1；歸 F-03 的 `relative-braking-v1` 空隙形式） | 未簽核，最簡形式（D1）。預設關。歸 D74 (a)、D35 | `closed_loop.freeway.required_room: "relative-braking-v1"`（唯一允許的值，其他值載入時拒絕） | 沒有新數字。規則：必要轉換開始時，本車道與目標車道前方所需的淨空原為 `distance + step_room`（`native/core/world/lane_change.cpp` 保持淨空區塊，27.78 m/s 時 86.1 m）；開關開啟且最近的前車在動（速度大於既有的 `kEps` 1e-7 m/s，且有煞車資料）時，改取 `min(原淨空, relative_braking_gap(...)` 的收斂量)，靜態間距取 0（量測的淨空已扣掉車輛間距 `gap_m`）。`relative_braking_gap`：`lane_change.cpp:729`（規格 §6.2 F-03 的 g_floor）；自車減速度＝車型減速度，反應時間＝既有 1.0 s（`lane_change.cpp:24` `kGapSeconds`）或互動緩衝，與 `target_gap` 相同。**[assumption]** 取最小值這一點：控制員的要求是「對靜止或較慢的前車不得比現在寬鬆」；前車速度低到約 17 m/s 以下時收斂量大於原淨空，取最小值就等於原規則；前車在 17 m/s 到本車速度之間時，新規則比原規則寬鬆（以煞車物理為依據），這是對「較慢」前車的解讀，已在文件 §2.1 標明。靜止前車與無前車：原規則不變（測試固定）。控制限制（號誌、匯流）一律維持原淨空 | T15 |
| V-15 | **出口必要區的空隙政策**（調查 §9 候選 2） | 未簽核，最簡形式（D1）。預設關。只有地圖資料，沒有原生改動 | 模板規則 `rules.exit_gap_policy: "relative-braking-v1"`（`research/freeway-rules.mjs` 的選用規則；其他值拒絕；`freewayScenario` 在沒有 `closed_loop.freeway` 區塊時拒絕） | 沒有新數字。把核心早已解析的區上 `gap_policy`（`lane_change.cpp:952`、`:1046` `zone->relative_braking_gap`；JS 同名 `research/corridor-lane-change.mjs:51-52`）寫在出口的必要區（擁有者是出口元素，含交織出口區）。**[assumption]** 範圍只限出口的必要區：入口匯入區、車道縮減區維持固定 1.0 s 空隙（V-04 的決定不動）；只有一個值 | T15 |
| V-16 | **必要轉換的嘗試距離與保持點算式一致**（調查 §3.4、§9 候選 4） | 未簽核，最簡形式（D1）。預設關。歸 D42 | `closed_loop.freeway.required_distance: "hold-run-v1"`（唯一允許的值，其他值載入時拒絕） | 沒有新數字。保持點由 `run = width x 8`（28 m）導出（`lane_change.cpp` `required_entry`、`required_window`），但嘗試距離是 `max(width x 8, recent x 3)`（`lane_change.cpp` `plan_candidate`，27.78 m/s 時 83.3 m），所以 100 m 的最後一區只有 8.9 m 可開始。開關開啟時必要轉換用 `distance = max(width x 8, min(原嘗試距離, 區內剩餘長度))`，視窗開到剩餘長度等於保持點用的 run 為止。**[assumption]** 縮短的嘗試距離代表更快的側移（28 m 在 27.78 m/s 約 1 s 完成 3.5 m）；這是保持點算式本來就假設的最後起點，不是舒適性的主張。與凍結的 JS 不同（JS 不改） | T15 |
| V-17 | **錯過出口的續行只用在出口必要區**（範圍澄清；G12-D8 (b)、C-173；不是新編號的規則） | 未簽核，最簡形式（D1）。預設關。歸 D42（G12-D8） | `closed_loop.freeway.missed_exit_scope: "exit-zones"`（唯一允許的值，其他值載入時拒絕；只能寫在 `closed_loop.freeway` 區塊內）。地圖側：區列欄位 `required_role: "exit"`，由模板規則 `rules.missed_exit_scope: "exit-zones"` 寫在出口元素的必要區（含交織出口區）；沒有開關時不寫這個欄位。載入時：欄位沒有鍵、欄位值不是 `"exit"`、有鍵卻沒有任何區被標為 `"exit"`，都拒絕；`freewayScenario` 在沒有區塊或區塊沒有同值的鍵時拒絕 | 沒有新數字。V-08 的續行（車自己的起點車道，T5b、T10c）原本在路線上每一個必要轉換都生效，所以先出匝道、再匯入另一向主線的車，也會放棄入口匯入（T10c、T10b 的接觸連鎖，每一次接觸都有一輛放棄入口匯入的車）。開關開啟時，只有 `required_role: "exit"` 的區套用續行（過了保持點就放棄並續行，保持點不當停車點）；入口匯入區與車道縮減區維持原本的保持點與等候（F1：匯入不了的車在保持點等）。實作是區上的一個旗標 `missed_exit_here`（`lane_change.h` `missed_exit_applies`），開關關閉時每個區都是真，所以位元組不變。**[assumption]** 範圍只限出口的必要區，一個值；沒有新常數 | T16 |
| V-18 | **必要轉換的目標空隙搜尋**（調查 `2026-12-08-v04-exit-lane-change.md` §9 候選 6；設計 `2026-12-08-v04-gap-seeking.md`；來源是 Toledo、Koutsopoulos、Ben-Akiva 2007 的目標空隙選擇結構，細節 [to verify]，只取結構，不取效用函數） | 未簽核，最簡形式（D1）。預設關。歸 D42、D73 | `closed_loop.freeway.gap_seeking: "target-gap-v1"`（唯一允許的值，其他值載入時拒絕） | 沒有新數字。必要轉換被 `target_leader` 或 `target_follower` 擋住時，在現有空隙規則下預測三個候選（維持速度＝相鄰空隙、加速＝前方空隙、減速＝後方空隙）最早被接受的時間，最早者勝，同時間依維持、加速、減速排序；勝者是減速時，該步加一個速度上限 `max(0, v - a_dec x dt)`，經 `motion_cap` 用 min() 與其他上限合成。`a_dec` = `min(2, braking)`：repo 既有值 `native/core/world/world.cpp:293`（C-38）。加速的加速度為車輛自己的 `profile.acceleration_mps2`，上限為期望速度。預測視窗 8 s：repo 既有的 `kIntentSeconds`（`lane_change.cpp:22`），**[assumption]** 它也適合當預測視窗；其他車輛等速：**[assumption]** | T17 |

規則列數：18 列。其中 15 列有實作（V-01～V-05、V-07～V-11、V-14～V-18，其中 V-04 只有結構），3 列不做（V-06、V-12、V-13）。V-14 到 V-16 是 T15（2026-12-08）加的出口換道規則，V-17 是 T16（2026-12-08）對 V-08 的範圍澄清，V-18 是 T17（2026-12-08）的目標空隙搜尋，全部預設關。

### 1.1 狀態分類

| 類別 | 列 |
| --- | --- |
| 已簽核 | V-08 的小客車部分（C-173） |
| (c) 允許（含已簽核的 C- 列） | V-04 的結構（C-177）、V-07 的連接方式（C-178）、V-09（C-179）、V-10（C-175） |
| 未簽核，最簡形式（靠 D1） | V-01、V-02、V-05、V-07 的執行期優先規則、V-08 的非小客車部分、V-11、V-14、V-15、V-16、V-17 |
| 未做 | V-03（F-03，開關名保留、`true` 載入被拒絕；v0.9 T3 更正）、V-06（F-17）、V-12（F-12）、V-13（F-25） |

## 2. 常數登記

每個進入 v0.4 的數字都在這裡。「來源類型」：規格、規範、repo、文件（其他研究文件）、使用者（使用者回答）、**[assumption]**。

| 值 | 用在 | 來源類型 | 出處 |
| --- | --- | --- | --- |
| 8 s、1.0 s、3.0 s、4 段、2.75 m | 所有換道（V-01、V-02、V-03） | repo | `native/core/world/lane_change.cpp:21,23,24,28,32`。前四個是 C-37、C-38、C-172 的具名常數（D42）。2.75 m（`kPathMarginM`）清單裡沒有對應的 C- 列；它的用途記在計畫 T4（路肩車道 2.65 m 會被拒，所以模板不產生路肩車道） |
| 35 m 匯流保持 | V-11 | repo（啟發式，待裁定） | `research/ankeng-ramp-model.mjs:17`；F0 final-gate §7 說明是看過一次執行後採用 |
| 35 m 收斂長度 | V-11 | repo（待使用者裁定） | `END_MERGE_CONVERGENCE_M`；F0 final-gate §7 |
| 1.5 s 換道穿越時間 | 只在 SUMO 匯出與 T12 報告 | repo（待使用者裁定） | `research/freeway-sumo-export.mjs:79`；F0 final-gate §7（取自一次 SUMO 黑箱觀察，不是文件）。D2 決定維持原值 |
| 3.5 m 車道寬 | AV 模板 | repo | `research/ankeng-ramp-model.mjs`、`port/suite/v1/matrix.mjs:15`（`LANE_W_M`）；模板取規範的 `laneWidthRange` 下限 |
| 匝道、漸變、加速車道、減速車道、2Lr 長度 | 所有模板 | 規範 | `research/freeway-design-code.mjs`（規範表 4.3.8.1～4.3.8.4、4.3.9）經 `freeway-checker.mjs`；模板不寫死 |
| 匝道與環道速限 | V-09 | 規範 | 規範 §4.3 `rampDesignSpeedRange` |
| 漸變 Vd/2 : 1 | V-11 | 規格＋規範 | 規格 §5.2 車道縮減列；`DESIGN_CODE` |
| 4,096 與 32,768 | V-02 | **[assumption]** | F1 C-188 的量測上限，沒有模型出處 |
| 512 筆相同請求 | T6 測試 | **[assumption]** | 測試參數 |
| `urgent_from_remaining_m` | V-03（未實作） | **[assumption]** | 場景參數，程式無預設，模板於執行前寫入；因 V-03 未實作，C++ 不讀這個欄位（v0.9 T3 註記） |
| `yield_decel_mps2` | V-05 | **[assumption]** | 同上 |
| 主線 1,800 veh/h、匝道 600 veh/h、3 車道、3 個種子 | T7 探測 | **[assumption]** | 探測夾具 |
| 22.2 與 27.8 m/s、0.01 m/s | T4 測試 | **[assumption]** | 測試夾具與測試容差 |
| 60 s 停滯時間 | 閘門 A4、V-07 的測試 | **[assumption]** | 無出處。使用者否決 D3 時改為只報告 |
| 0.1 m/s 靜止速度門檻 | 閘門 A4 | **[assumption]** | 無出處 |
| 5 m 每步瞬移上限 | 閘門 A5 | 文件 | `docs/superpowers/research/2026-12-06-traffic-cpp-slice1-smoke.md`（同一檢查） |
| 0.01 m/s 速度不超過車道上限的容差 | 閘門 A6 硬 | **[assumption]** | 容差 |
| 2,400 veh/h/車道 | 閘門 A6 (b) 軟 | 規格 | 規格 §12.0 V-G12-1（HCM 約 2,400 pc/h/ln，二手，單位是當量）。只當上限的健全性檢查 |
| 0.8 倍車道速限的平均速度（輕需求） | 閘門 A6 (a) 軟 | **[assumption]** | 軟指標，只報告 |
| 600 s 排空、進場 180 s | 閘門（只報告） | 使用者 | F1 U8a（使用者 2026-11-30）；F1 U8b (α) 原本是硬門檻，D3 把 C++ 上的這項改為只報告 |
| 種子 1 到 3、duration 600 s | T10a、T10b | **[assumption]** | 測試選擇 |
| 3,000 m 區域上限 | T8 預設 | repo | `studio/js/region-bounds.js:3`（`REGION_LIMIT_M`）；`studio/core-args.mjs:47` |
| 20 分鐘模擬在 2 分鐘內完成、單核 | T8 的新上限 | **[assumption]** | 互動延遲目標（D4）。上限值本身由 T8 量測決定 |
| 每車道每公里 28 輛（臨界密度） | T8 量測 | 規格 | 規格 §10（45 pc/mi/ln 換算，調查 §1 [1][2]，二手） |
| 10 km、雙向各 3 車道的合成走廊 | T8 量測 | 規格 | 規格 §10 表第一列（10 × 6 × 28） |
| 0.8 s 緊空隙 | T11a 的 f1 | repo | `port/suite/v1/cutin.mjs:15`（`TIGHT_GAP_S`） |
| 4 個 SUMO 種子 | T12 | **[assumption]** | 報告用，無判定 |
| Vd 100、3 車道、小客車（T3 探測集） | T3 | **[assumption]** | 探測選擇，不是模型值 |
| 220 m 交織長度 | 只在 V-07 的探測記錄 | 文件 | F1 final-gate；F1 cloverleaf 的探測現象，不是模型常數 |

## 3. 未簽核規則：最簡形式與日後歸屬

每條一句話。這些都預設關，常數都標 **[assumption]**，不依任何執行結果調整。

| 列 | 最簡形式（一句話） | 日後的 G27 歸屬 |
| --- | --- | --- |
| V-01 | 讓 bus、heavy_vehicle、articulated_vehicle 走和小客車同一套必要轉換的程式路徑，用同樣的 8 s、1.0 s、3.0 s，區的列仍然一列只寫一個車種。 | D42（第 4 期；G12-D16 答「否」，常數維持具名常數） |
| V-02 | 目的地可達性剪枝之後，依「不轉換、少轉換、後繼與區 id 的固定順序」搜尋後繼車道之後的必要轉換，最多 4 段，超過 4,096／32,768 就用 `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT` 拒絕。 | D42 |
| V-03 | （**未實作**，見 §1 V-03 列；以下是原設計，沒有程式讀它）剩餘區長大於 `urgent_from_remaining_m` 時用現有 1.0 s 空隙，小於時改用 `relative-braking-v1` 的物理最小空隙（規格 F-03 的 g_floor，後車延遲沿用 1 s 舊值）。 | D74 (a)（緊迫度 h(r) 的形狀與 F-15 的減速度比例；與 D35 合用）。F-15 的「舒適減速度升到能力的一個比例」v0.4 不做 |
| V-05 | 目標車道上、在匯流視窗內、等著匯入的必要轉換車前方的主線後車，減速不超過 `yield_decel_mps2`，且自己正在換道或已在 `relative-braking-v1` 內時不適用。 | D73 |
| V-07 | 交織車道上已在輔助車道的車優先於主線上等著進入的車；主線的等候車不得停在通行車道上擋住優先車，後方通行車道的車套用 V-05 的讓行上限。 | D42（F-19 由 F-02、F-03、F-14 組成；防死結的確定規則） |
| V-17 | 錯過出口的續行只在 `required_role: "exit"` 的必要區生效；入口匯入區與車道縮減區照舊在保持點等候。 | D42（G12-D8） |
| V-08（非小客車） | 非小客車錯過出口時，和小客車一樣放棄轉換並續行到下一個出口。 | D42（G12-D8） |
| V-11 | 縮減的車道在零長度接縫處以末端匯流收尾，前面加一段 Vd/2 : 1 的收斂，行為全部沿用既有末端匯流。 | D36、D37（排序、輪流）；D74（早併或晚併） |

## 4. 決定 D1～D5（provisional）

全部標記：**provisional (controller 12-08, user may veto)**。來源是計畫「Decisions for the user」。

| 決定 | 內容 | 否決時的後果 |
| --- | --- | --- |
| D1 | 放寬 G12-D13 (c)：每條規則做最簡形式，預設關，常數標 **[assumption]**，不擬合。V-01、V-02、V-03、V-05、V-07 的執行期規則、V-08 的擴充、V-11 靠它成立 | 計畫說 T7、T9 縮成管線，匝道匯入維持固定 1.0 s 空隙 |
| D2 | F1 的 C-181、C-183、C-184、C-186、C-187 核准；C-182（左側）與 C-185（雙線匝道、stack、turbine）延到 v0.5；C-188 撤回（JS 引擎選項，由 T6 取代）。待裁定的 35 m 與 1.5 s 不動 | 見 §5 |
| D3 | 硬閘門：A1～A5 與 A6 的硬部分。軟指標只報告。F1 的 600 s 排空改為只報告。60 s 停滯與 0.8 倍是假設，使用者可以替換 | 60 s 停滯時間改成只報告 |
| D4 | 預設仍是 3 km。T8 量測之後，對 C++ 且含 motorway 或 trunk 的區域放寬 | 維持 3 km |
| D5 | 四型當閘門：diamond、trumpet、partial cloverleaf A2、沒有集散道的 cloverleaf。其餘八型、集散道、左側入口、雙線匝道到 v0.5。號誌端點維持只有保護相位、固定時制（F1 U2） | 閘門型別改變 |

## 5. F1 的 C-181～C-188 處理

這些列在分支 `g12-f1-plan`，原狀態都是「待簽核」。這裡只記 D2 的處理，不重抄列的內容。若任務 1 沒有把這些列帶進清單，附錄 §2.27 記同樣的處理。

| 列 | 內容（一句話） | D2 處理（provisional） |
| --- | --- | --- |
| C-181 | 交織區降階 | 核准 |
| C-182 | 左側匝道 | 延到 v0.5 |
| C-183 | 彎道轉換區的站點配對 | 核准 |
| C-184 | 匝道分流與匯流的連接降階 | 核准；`END_MERGE_CONVERGENCE_M` 35 m 維持待裁定 |
| C-185 | 雙線匝道（選擇車道、增加車道） | 延到 v0.5 |
| C-186 | 端點路口的固定時制與保護相位 | 核准（維持只有保護相位，F1 U2） |
| C-187 | 死路加速車道只保留小客車必要轉換 | 核准 |
| C-188 | JS 引擎的後繼車道必要轉換開關 | 撤回；由 V-02（T6，C++）取代，沿用同一個 manifest 鍵 |

## 6. 給主控的提醒

1. **F-17 沒有對應的行為。** 計畫任務 2 列了「F-16 與 F-17（合作讓行）」，但 T7 只寫了後車的減速上限，沒有主線外側車往內側換道。我把 F-17 寫成未做（V-06）。若要做最簡形式，T7 要加一條。
2. **計畫 T5 的規則值前後不一致。** T5 的 Interfaces 寫 `class_speed_limits` 為 `map` 時輸出 `speed_limit_by_type_mps`，T5 測試與 Self-review 寫 `"lane"`。F0 既有的取值是 `off`／`map`（清單 C-179）。T5 動手前要定一個。
3. **D3 動到使用者回答過的項目。** F1 U8b (α)（使用者 2026-11-30）要求排空門檻保留為硬門檻。D3 在 C++ 上改成只報告，理由是引擎不同。這要使用者可見。
4. **計畫常數登記漏列的數字**（已補在 §2）：0.1 m/s 靜止門檻、0.01 m/s 容差、T4 的 22.2 與 27.8 m/s、512 筆請求、種子與持續時間、探測的需求與車道數、10 km 走廊與 28 輛/公里、3,000 m、0.8 s 緊空隙、1.5 s 穿越時間、220 m。
5. **35 m 是看過執行結果後採用的值**（F0 final-gate §7），不是 v0.4 的新數字，但它違反「選值前不看執行」的原則。計畫已寫「沿用」，這裡只是標出。
6. **2.75 m 路徑餘裕**在清單裡沒有 C- 列。

## 7. 不做的 F 規則（備查）

F-02 的 SUMO 等效開始規則（D74 (a) 的第二部分，需要黑箱調整，不在 (c)）、F-04、F-05、F-06 的借道超車、F-07、F-08～F-10、F-13、F-18、F-21、F-23、F-24、F-28～F-30、重型機車（C++ 沒有輪廓，`profile.h:44-49`）、F2 到 F5。理由見計畫的 Self-review 與規格 §3.3。
