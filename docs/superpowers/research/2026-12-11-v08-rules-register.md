# v0.8 規則與常數登記（K-400 起）

日期：2026-12-08（計畫日期 2026-12-11）。分支 `v08-t1`，任務 T1。計畫：`docs/superpowers/plans/2026-12-11-v08-scale-algorithms.md`（第二版）。

**這份登記在任何 v0.8 比較或量測執行之前定稿。** 後面的任務（T2 到 T13）用到的每個常數都在這裡有列編號與出處類型，程式與測試引用列編號，不內嵌數字。容差、輸入、種子、時長、界的機器可讀版是 `research/v08/tolerances.json`，它的 sha256 在 `research/v08/tolerance-lock.json`；情境目錄是 `research/v08/meso-scenario-catalog.json`；節點手算例是 `research/v08/node-examples.json`（兩者也在鎖裡）。

## 0. 怎麼讀、怎麼改

- **出處類型** 只有四種：**規格值**（附章節）、**repo 既有值**（附 `檔:行`）、**文獻**（附出處、頁或表、取得日期 2026-12-08）、**[assumption]**（沒有出處，由登記者先定，之後不因結果改）。讀不到的來源寫 `unavailable`，**沒有用記憶補值**（來源狀態見 `docs/superpowers/research/2026-12-11-v08-sources.md`）。
- **沒有擬合。** 沒有任何一列的值是從資料或 SUMO 輸出回頭調出來的；「SUMO 與 Junction 的數字差」不是校準依據（D18、D19）。
- **改這份登記的規則。** 只有「規則修訂輪」（T8 與 T11 合計至多 2 輪，K-423）可以改，而且只能新增列，不覆蓋舊列；改 `tolerances.json` 必須同時更新 `tolerance-lock.json` 並在登記寫原因。後面的任務要用新常數，**先在這裡加一列、再在程式或測試出現**。
- 單位：長度 m、時間 s、流量 veh/s（每車道除非寫「總」）、密度 veh/m（每車道）。

## 1. 常數與容差登記

「若否決」欄是使用者否決該列所依據的決定時的後果。負責任務是第一個使用它的任務。

| 列 | 值 | 負責 | 用在 | 出處類型與出處 | 為何不是擬合（只有 [assumption] 要寫）／若否決 |
| --- | --- | --- | --- | --- | --- |
| K-400 對照用 FD | v_f 25；k_j 1/7.5（約 0.1333）；w 7.5（τ_j 1.0 s）；C = 1/1.67 = 0.59880 veh/s/lane；k_c = C/v_f = 0.023952（23.95 veh/km/lane）；壅塞枝 k_q(q) = k_j − q/w；梯形頂（三角頂峰值 v_f·w·k_j/(v_f+w) = 0.7692 > C）；車長 7.5 含間隙；一個 SUMO 路段一條邊 | T1（解析）、T2 | T2、T4、T7 | repo 既有值：`research/meso-sumo-cases.mjs:13`（論文 τ_f 1.67、τ_j 1.00）、`:221-223`（w = 車長/τ_j、k_j = 1/車長、C = 1/τ_f）、`:24` 的 `VEHICLE_LENGTH_M 7.5`；**v_f 25 m/s 是 [assumption]**（合成） | v_f 是合成情境的選擇，不是調出來的：選 25 讓 S1 到 S6 的行駛時間是整齊的秒數（500 m = 20 s）。否決：換 v_f 要重算整個目錄 |
| K-401 比較步長 | dt 0.01 s（對照與解析）；平行測試與長程 0.1 s | T2 | T2、T4、T9 | repo 既有值：計畫裁定 R5（`docs/meso-comparison.md`「沿用的計畫裁定」）；0.1 s 是 `port/long` 的 `dt_s` | — |
| K-410 移植等價 | 每輛車離開時刻差 0 tick；60 s 格 `mean_vehicles` 與 `exits` 差 0；檢查點 canonical JSON 相同（另 1 個有限案例比位元組）；每案至少 100 筆行程、至少 1 段占用量 > k_c·L·車道數；檢查點在第 3000 tick；平行測試 S1 到 S5 用 dt 0.1，S1 另跑 dt 0.01 共 600 s | T2 | T2 | 同演算法的等價要求（不是容差）；100 筆、1 段、3000 tick、600 s 是 **[assumption]**（非空過檢查的門檻與取樣點） | 門檻只決定「測試有沒有鑑別力」，不影響模型。否決：改門檻只會放寬或收緊檢查 |
| K-411 SUMO meso-LTM 等價（主要） | 密度 MAE/k_j ≤ 0.10；起始與消散時刻差 ≤ 300 s；未配對路段 0；完成車數差 ≤ 1% 請求數；平均旅行時間相對差 ≤ 5%；**非空過：** SUMO 臂與 C++ 臂在該案例都至少有一段占用量超過 1.0 × k_c·L·車道數，否則該案例標「無鑑別力」，不算通過 | T4 | T4 | 前三項 repo 既有值：`research/meso-metrics.mjs:7` 與 `judgeV1`（設計 §8.4 V1，原是「提案，無文獻依據」）；完成數 1% **[assumption]**；旅行時間 5% 是**借用** `docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md:466` 的數字（那裡量的是混合模式對全微觀的自車旅行時間，另一件事），**[assumption]**（M2）；非空過係數 1.0 **[assumption]** | 全部在跑之前寫死並雜湊；判定程式只讀 `tolerances.json`，失敗就是失敗（D19）。**預測：S1 到 S5 多數判失敗**（D4：已量到 SUMO meso-LTM 對 LIFT 的 onset 差 900 s、未配對路段各 1，`docs/meso-comparison.md`「Against」表）。失敗的意義是「在合成案例上與 SUMO meso-LTM 不等效」，不是「模型缺陷」。否決：放寬容差違反「事先寫定」 |
| K-412 預設 `--mesosim` 與 `sumo-micro` | 只報告，不判通過；S6 與 `cpp-ltm-overtaking` 也只報告 | T4 | T4 | 演算法不同（`docs/engine-sumo-strategy.md` §0：中觀 LTM 的等效版以 meso-LTM 為對照） | 否決：要對預設 `--mesosim` 的等效版需另寫 Eissfeldt 佇列模型，約 +3 日（D2） |
| K-413a 空位回傳延遲 | 下游放行一輛後，同段被擋的上游車最早進入時刻 = 放行 tick + `hole_ticks`，`hole_ticks = ceil(L/w)`（6 位小數貼齊後取整，`ctm-analytic.mjs` 的 `holeTicks`）；差 0 tick；holes-off 負對照的延遲是 0，必須使測試失敗。500 m 段 dt 0.01 為 6667 tick、dt 0.1 為 667 tick | T2 | T2、T9 | 規格值：LTM 空位以 L/w 回傳（Corthout 2012 式 A.2、p.172；Ni 等 arXiv 2606.09282v2 Algorithm 1，p.6）；取整 repo 既有值：`research/section-fd.mjs:19` | 取整規則不是擬合。否決：不量延遲則無法驗證回傳空位（B1 的 a 部分） |
| K-413b 隊尾速度 | **預測值 = Rankine–Hugoniot 速度 (q_b − q_in)/(k_b − k_in)**，由 `research/v08/ctm-analytic.mjs` 的 `rankineHugoniot` 依 K-400 的 FD、案例進流量與瓶頸放行量算出；**S1 預測 −1.984 m/s（每車道 q_in 0.4491、q_b 0.2994）**；量測值 = 對 ≥ 3 個連續路段，取該段占用量（每 tick 的 CLI 追蹤 `--occupancy-trace`）首次越過 (occ_free + occ_queue)/2 的 tick，對該段中心位置的最小平方斜率（occ_free = q_in/v_f·L·車道數；occ_queue = (車道數·k_j − q_b/w)·L；S1 每段 17.96、93.41、門檻 55.69）；容差 10% **對預測值（不是對 w）**；瓶頸放行率對 C 相差 ≤ 2%；適用案例 S1、`bottleneck-0.8C`、路段場 hold；S5 只有一個上游段，不適用 | T1（預測）、T2 | T2、T7、T9 | RH 公式：規格值（LWR 震波，Corthout 2012 附錄 A.2 圖 A-2 p.171 以斜率定義 w_s）；10% 是設計 §8.4 V8 的提案值；2% 與量測定義、取 ≥ 3 段、門檻 1/2 **[assumption]**（先登記） | 預測值由 FD 與案例速率算出，沒有從 C++ 輸出取。**說明：** 與 −w = −7.5 m/s 無關，因為上游狀態遠離 FD 頂點（B1）。否決：回到「對 w 量」物理上不成立 |
| K-414 守恆 | 整數帳違反 0；實數帳誤差 ≤ 1e-9 輛 | T2 | T2、T5、T7 | 設計 §6.4、§8.4 V9；1e-9 是浮點加總誤差上界 **[assumption]** | — |
| K-415 CTM：震波與扇形波 | 震波速度相對誤差 ≤ 3%（≥ 200 胞、觀察 ≥ 100 個胞時間）；扇形波密度 L1 誤差 ≤ 5% k_j；**輸入：** 震波左狀態流量 0.8 C（自由枝）、右狀態 0.4 C（壅塞枝）；靜止震波兩側都 0.5 C（兩枝各一）；扇形波左 k_j、右 0，≥ 200 胞、≥ 100 胞時間；靜止震波位置偏差 ≤ 1 胞 | T5 | T5 | **[assumption]**（離散化容差與測試輸入；先登記） | 容差與輸入是檢查的嚴格度，不是模型常數。**給 T5 的提醒：** K-400 的梯形頂 FD 是分段線性，Riemann 解的「扇形波」退化成分段常數（−w 與 v_f 兩個波，中間是容量平台），CTM 在這種接觸間斷會有數值擴散；L1 5% 是否容得下由 T5 如實報告，**不得改這個值**。否決：改容差要在 T5 跑之前，經控制者核准 |
| K-416 節點不變量 | 容差 1e-12：0 ≤ 入流 ≤ 需求；出口流量 ≤ 供給；Σ入 = Σ出；供給不限制時入流 = 需求；**合流供給受限時比例 = 優先權比例（1e-9），條件是每個進口的需求都不低於其份額，否則該進口通過全部需求、其餘按比例（隨機測試寫成條件式）**；隨機節點 10,000 個、種子 1、入出各 1 到 3；3 個有出處的手算例（容差 1e-9 veh/h）與一個已發表的 4 進 4 出例（容差 0.5 veh/h，因為論文表只印整數） | T1（手算例）、T6 | T6 | 不變量取自設計 §4.2 與 Corthout 2012 第 4 章 p.48-55（讀全文；Daganzo 1995 與 Tampère 2011 全文 `unavailable`）；數量與種子 **[assumption]**；手算例見 `research/v08/node-examples.json` | 手算例由 T1 作者寫，不由 T6 作者寫（M4）。否決：沒有獨立手算例，T6 的參照實作與 C++ 可能共享誤解 |
| K-417 交接：假隊列 | 三段共用 K-400 的 FD。**正對照：** 0.9 倍有效容量需求下任何胞與段的密度 ≤ k_c（容差 1e-9）。**瓶頸案例 `bottleneck-0.8C`（與負對照分開命名）：** 末端 CTM 胞的供給降為 0.8 C，需求 1.1 C，隊尾速度對 RH 預測 ≤ 10%（量測定義同 K-413b）。**負對照 `meso-capacity-0.8C`：** 中觀容量降到 0.8 C，0.9 C 需求下中觀入口必須出現隊列；時長 3600 s | T7 | T7 | 設計 §8.4 V8（0.9 C 零隊列）；RH 預測見 K-413b；兩個 0.8 C 案例、1.1 倍、時長 **[assumption]** | 四個案例定義都是為了讓測試有鑑別力，不是調出來的。**有效容量見 §5 表** |
| K-418 CTM 時間步 | 單獨 CTM 解析案例 dt 1.0 s、dx = v_f·dt（CFL = 1）；CTM｜中觀｜CTM 交接案例用中觀的 dt 0.1 s、dx = v_f·dt = 2.5 m；CFL > 1 載入即拒絕。登記「名目容量 C」與「取整後有效容量」（§5 表），T7 的 0.9 倍以有效容量為準並**報告**兩者差距（不調） | T5 | T5、T7 | Courant 條件（規格值，Corthout 2012 A.3 p.173）；dt **[assumption]**；取整規則 repo 既有值：`research/section-fd.mjs:19` | — |
| K-420 耦合交換粒度 | 預設每個核心 tick 一次同步查詢（lockstep，10 次往返／模擬秒），候選時刻解析度與現行 `admit` 相同；若 T8 的 IPC 預算顯示低於 50 倍即時，才改成每 10 tick 預取並**在 T9 之前**改登記 | T8 | T8、T9、T10 | **[assumption]**；L1 預算由 T8 估 | — |
| K-421 耦合目標（gate） | **樣本內**：dev 重需求（1,200 veh/h/lane）10 km 與 100 km 種子 1 到 3 共 6 次，採用的臂至少 5 次 `valid` 且至少 5 次 `valid_strict`；**確認**：同設定種子 6 到 8（6 次），在修訂輪全部結束後只跑一次，至少 5 次 `valid_strict`；L1 到 L5 全過、L1 ≥ 50 倍即時。判決寫「樣本內 x/6、確認 y/6」 | T8 | T8、T11 | repo 既有值：K-71（5/6）、v0.5 閘門 L1 到 L5（`docs/superpowers/research/2026-12-09-v05-final-gate.md`）；確認種子數 **[assumption]** | 判準在跑之前寫下；5/6 沿用 K-71。否決：不保留確認種子，判決變成樣本內（D17） |
| K-422 耦合目標（報告） | B-CAP 同矩陣 `valid` 與 `valid_strict` 次數；輕與壅塞需求；500 km 輕；兩個臂並列 | T8 | T8、T11 | 只報告 | — |
| K-423 規則修訂輪 | **兩個臂合計**至多 2 輪，只用種子 1 到 3，每輪先寫機制證據；種子 6 到 8 在修訂輪結束前不跑 | T8 | T8、T11 | 仿 v0.5 W-11、W-12（`…-v05-final-gate.md` §0、§2）；數量 **[assumption]** | — |
| K-424 路段場 | 路段長 500 m；**FD 與幽靈入場許可一致**：每車道容量 C = 1/`HEADWAY_S`（1.0 s）、v_f = 該車種期望速度（K-06：27.78 m/s；W-10 大型車 25 m/s）、k_j = 1/7.5、三角 FD（w = C·v_f/(v_f·k_j − C) ≈ 10.3 m/s，T8 以實際常數重算）。壅塞需求 2,400 veh/h/lane（0.67 veh/s）低於場容量 1.0，幽靈車流不會在入口被場改形。**不使用 K-400** | T8 | T8、T9 | 規格與 repo 既有值：K-06、K-11（`port/suite/long-freeway/index.mjs:34` 的 `HEADWAY_S`、`:72` 引 K-11）、W-10（同檔 `:26`）；500 m 與 k_j 1/7.5 **[assumption]**（k_j 同 K-400 的車長 7.5 m） | 沿用規格值，沒有量微觀容量（D18）。否決：把微觀容量當 FD 輸入屬 G27 簽核後的校準，延到 v0.9 |
| K-425 反事實閘門（寫在跑之前） | **非中觀對照臂（V8-09 `ghostFix`）**：T8 在看到追蹤之後、**跑任何臂之前**選定並寫下最小改動；種子 1 到 3 重需求 6 次實際跑；**對照臂 ≥ 5/6 `valid` 與 `valid_strict` → 採用對照臂、確認種子跑一次、取消 T9 到 T11 的中觀耦合；< 5/6 → T9 到 T11 才開工** | T8 | T8 | **[assumption]**（決策規則）；5/6 是 K-71 | 規則先於結果 |
| K-426 靈敏度報告 | 只報告：T11 矩陣裡各需求（輕、重、壅塞）在偵測器量到的流量與場容量 C 的比；**沒有掃描、沒有擇優、沒有新情境、沒有任何回寫**（I11） | T11 | T11 | **[assumption]**；不是擬合 | — |
| K-427 中觀採用差距 | 中觀臂標「推薦」須：種子 1 到 3 的 B-RULE 重需求 `valid_strict` 次數 ≥ 對照臂 + 1 **且** ≥ 5/6；或 B-CAP 重需求（種子 1 到 5、10 與 100 km，共 10 次）`valid_strict` 次數 ≥ 對照臂 + 3。否則報告「中觀沒有比對照臂更好」 | T8 | T11 | **[assumption]**（先登記） | — |
| K-428 `valid_strict` | `valid_strict = valid && rear_held_ticks < 100`，`rear_held_ticks` 是「後緣候選被中觀保留」的 tick 數（與 K-18 同界與同單位）；與 `valid` 並列報告 | T10 | T10、T11 | K-18 的界；套用方式 **[assumption]** | — |
| K-429 確認種子 | dev 種子 6、7、8（`port/suite/splits.json`：dev 範圍 1 到 1000，test 自 1000001 起） | T8 | T8、T11 | repo 既有值（`port/suite/splits.json`）；選 6 到 8 **[assumption]** | — |
| K-430 超車延伸 | `overtaking` 只對 `lanes ≥ 2` 生效；出口順序按 `ready_tick`（同值按 id 字典序）；容量照舊；S6 慢車 `desired_mps` 15、快車 25，每第 5 輛是慢車 | T3 | T3 | **[assumption]**（最簡形式；未簽核；日後歸 G27 換道分布） | 預設關。否決：不做超車，只剩 FIFO |
| K-431 車種速度 | 每輛可帶 `desired_mps`；`travel_ticks = ceil(L / min(v_f, desired))`，取整規則同 `toTicks` | T3 | T3 | `research/section-fd.mjs:19`（取整）；用法 **[assumption]** | — |
| **K-432 情境目錄 S1 到 S6**（新列） | 見 §3 與 `research/v08/meso-scenario-catalog.json`：段、路線、需求、號誌、時長 3600 s、`bin_s` 60、`aggregate_s` 300、外部來源段 100 m、決定性等間隔請求（第 k 輛 = `round(k/λ/dt)·dt`，k = 1 起，不晚於需求結束）、行程 id `<來源段>-<k 五位數>`；號誌 `green_s = green_duration_s − dt`（`green_origin: half-open`） | T1 | T2、T3、T4、T7 | 計畫 T1 表（控制者定）；需求倍數、號誌週期、時長是 **[assumption]**（合成）；請求規則 **[assumption]**；半開綠燈 repo 既有值：`research/meso-sumo-cases.mjs:32-37` 的 NOTES | 合成案例的欄位全部在這裡寫死，T1 沒有改計畫表的任何數字（S2、S4 的 SUMO 出口段見 §4，那是輸入寫出器的事，不改案例） |
| **K-433 SUMO 開關與對映值**（新列） | 見 §4 與 `tolerances.json` 的 `sumo_map`：步長 0.01、`--time-to-teleport -1`、`--seed 1`、邊長 2500、tauff = taufj = taujf = 1.47、taujj = 1.0、vType 全欄、邊速 25、`edgeData` 60 s、號誌出口的 100 m 出口邊 | T1 | T4 | 公開文件（`unavailable` 格見 §4）；**對映規則：開關值只由公開文件與目錄決定，不調**；1.47 = 1/C − 車長/v_f 是 **[assumption]**（依論文表 1 的相同關係 1.67 − 5/12.5 = 1.27，公開文件只說總間距由淨間距加車長算出） | 不是校準：沒有看過任何 SUMO 輸出；T4 只**報告** SUMO 實際放行率與 C 的差（D18、D19）。否決：若要量放行率回調參數，屬校準，延到 v0.9 |
| **K-434 CTM 與節點與交接的測試輸入**（新列） | 併入 K-415、K-416、K-417 的「輸入」欄與 `tolerances.json` 的 `ctm_shock`、`ctm_fan`、`node`、`handoff` | T1 | T5、T6、T7 | **[assumption]** | 見各列 |
| **K-435 耦合矩陣與守衛**（新列） | 重需求 1,200 veh/h/lane；10 km 與 100 km；樣本內種子 1 到 3；B-CAP 種子 1 到 5；輕需求另含 500 km 種子 1；dev 種子上限 1000；**test 種子下限 1000001（任何代理、任何任務不得跑）**；`rear_held_ticks_max` 100；IPC 倍即時下限 50 | T8 | T8、T11 | repo 既有值：`port/suite/splits.json`、K-71；矩陣 **[assumption]**（沿用計畫 T11 Step 2） | 守衛是邊界，不是參數 |
| **K-438 判定程式測試向量**（新列） | 失敗向量：MAE 0.11 k_j、onset 差 600 s、1 個未配對；通過向量：MAE 0.05 k_j、onset 0、未配對 0、完成數差 0.5%、旅行時間差 2% | T4 | T4 | **[assumption]**（測試輸入：只用來證明判定函式能失敗也能通過，各自落在登記界的兩側） | — |

| **K-480 對照臂 `ghostFix` g1**（新列，V8-09；T8 補登記） | `ghostFix = { version: "g1", opening_cap, front_lookahead }`，兩個開關各自獨立，**登記的對照臂 `g1` 兩個都開**。(1) `opening_cap`：開場視窗的真車（`build.schedule` 內的預填到達，自車除外）的 `desired_mps` 改為 `min(desired_mps, entry_speed_mps)`；`entry_speed_mps` 是該車的幽靈在開場時的合併速度，進場速度不變。這是把 W-12（K-70，前緣進場取幽靈速度）延伸到開場那批車，**沒有新數字**。(2) `front_lookahead`：幽靈在 `[rear, front + L]` 內就成為真車（原為 `[rear, front]`），**L = `margin_m` = 100 m（K-03）**；被延後的前緣候選釘在 `front + L`；退休邊界（`front + margin_m`，嚴格大於才退休）、`front_congested` 的前緣帶（front − 300 m 到 front）、有效性定義（K-17 到 K-19）、`admit()` 都不變。缺席（選項不存在）＝v0.5 行為，位元相同 | T8 | T8、T11 | repo 既有值：W-12（K-70）、K-03（`port/suite/long-freeway/index.mjs` 的 `WINDOW.margin_m`）；兩個開關的選擇依據是 T8 的機制表（`…-v08-coupling-design.md` §1，12 次追蹤執行）：B-RULE 重需求 6 次中無效的 4 次共 8 次強制入場，**全部**是前緣；其中 6 次的真鄰車是開場那批車，它們的幽靈被前車綁在 25 m/s、真車卻以 27.78 m/s 自由行駛而跑到前緣（機制 M1，`opening_cap` 的反事實可消除 6/8）；另 2 次是幽靈在開場時仍自由、之後才被前車綁住（機制 M2，`opening_cap` 消除不了）；視野延伸的反事實可消除 5/8（M1 的 3 次在開場時已被擋住，消除不了）；兩者聯集 8/8（一階估計，真車以紀錄的執行為準）。**不調任何數字**：沒有新常數，L 取既有的 K-03 | 否決：只剩 v0.5 行為，K-425 閘門沒有對照臂可比（D16） |
| **K-481 `valid_strict` 對非中觀臂**（新列） | 對照臂沒有路段場、不保留任何候選，`rear_held_ticks` 定義為 0，所以 `valid_strict = valid && rear_held_ticks < 100`（K-428）逐字恆等於 `valid`；腳本 `research/v08/longghostfix-run.mjs` 的 `validStrictOf` 實作這條式子，並在紀錄的 `long` 區塊沒有 `meso_coupling` 時取 0。為了不讓「恆等」掩蓋東西，報告另列不入閘門的 `ghost_fix.opening_capped_cars`（被降速的開場車數）與 `ghost_fix.lookahead_entries`（在延伸帶 `(front, front + L]` 進場的車數）。 | T8 | T8、T11 | K-428 的式子；0 是定義 **[assumption]** | — |
| **K-482 採用條件與閘門判讀**（新列，補充 K-421、K-425） | 樣本內 6 次（B-RULE、重需求、10 km 與 100 km、種子 1 到 3，兩個臂各自）：**`valid` 次數 ≥ 5 且 `valid_strict` 次數 ≥ 5** 才採用；另要求 6 次的 L1、L2、L3、L5 全為 `pass`（L1 ≥ 50 倍即時；L3 以第二個新程序的 `stream_sha256` 相等；L5 是旗標齊全且重算相等，不是 `valid`）；L4 只在 500 km 評，T8 不跑 500 km，列 `not_applicable`，不入條件。**任何一項不成立就不採用**，中觀（T9 到 T11）才開工。判決寫成「樣本內 x/6」；採用時確認種子 6 到 8（10 km 與 100 km，共 6 次）**只跑一次**，判決再加「確認 y/6」（`valid_strict` ≥ 5 才算確認達標，但**確認結果不回頭改任何規則、也不改採用決定**） | T8 | T8、T11 | repo 既有值：K-71、K-421、K-425、`research/v05/longrun-gates.mjs` | 判準在跑之前寫下，不因結果改 |
| **K-483 每次交換成本預算**（新列，供 T9；T8 補登記） | 預算 = 50 倍即時所允許的每 tick 牆鐘 − 現有的最慢每 tick 牆鐘：0.1 s 的 tick 在 50 倍即時下是 2.0 ms；v0.5 的 W-12 矩陣（`research/v05/longrun-results-w12`，16 次記錄）最慢的一次是 10 km 壅塞種子 2，115.47 倍即時 = 0.866 ms／tick；差 = 1.134 ms，**登記 1.1 ms 每次交換**（K-420 預設每 tick 一次，所以也是每 tick 的路段場成本上界，含 IPC 往返、JSON 編解碼與路段場推進；超過就依 K-420 改成每 10 tick 預取，並在 T9 之前改登記）。對 B-RULE 重需求矩陣（最慢 188.9 倍，0.529 ms／tick）餘裕是 1.47 ms | T8 | T9、T10 | 由 repo 既有記錄與 K-422、K-420 的 50 倍算出的**推導值**；取整往下是 [assumption] | 不是調出來的：沒有掃描、沒有擇優 |
| **K-484 T8 的執行協定**（新列） | 機制追蹤（步驟 1 與 2）：B-RULE 與 B-CAP、重需求、10 km 與 100 km、種子 1 到 3，共 12 次，用現有 `LongEpisode` 的 `trace` 加唯讀的幽靈世界孿生，**不是耦合執行**（沒有任何臂）。對照臂執行（步驟 5）：`g1`，B-RULE 重需求 10 km 與 100 km 種子 1 到 3（6 次，樣本內）；B-CAP 重需求同矩陣（6 次，只報告）；每次兩個新程序（第二個做 L3）；每次一次重工作鎖、`thermal-run 12 82`；`ghostFix` 缺席的對照用同一份追蹤的 12 次（`stream_sha256` 與 T0 的三個具名長程執行相等）。腳本 `longghostfix-run.mjs` 與 `coupling-probe.mjs` 拒絕種子 ≥ 1000001，也拒絕種子 6 到 8，除非 `--confirm` 且 `--verdict` 檔案寫著 `adopt: true` 與 `rounds_open: false` | T8 | T8、T11 | repo 既有值：K-421、K-423、K-429、K-435；其餘 **[assumption]**（流程） | — |
| **K-485 只報告的項目**（新列） | 對照臂 B-CAP 重需求 6 次的 `valid`／`valid_strict`；兩個開關各自單開的 B-RULE 重需求 6 次（消融，不改任何規則、不入判決）；強制入場的前緣／後緣拆分；每次的倍即時 | T8 | T8、T11 | 只報告（K-422） | — |
| **K-486 機制分類與反事實的定義**（新列） | 事件 = `LongEpisode` 的 `trace` 中 `forced` 或 `deferred_ticks > 0` 的到達；邊 = `entered_from`（前緣、後緣、內部）；側 = 入場許可的哪一邊不足（前車間距、後車間距、兩邊、皆無），用 `window.mjs` 的 `HEADWAY_S`（K-11）與 `STANDSTILL_GAP_M` 重算；**速度反事實**：把違規的真鄰車（後車或前車）進場時的 `desired_mps` 降為 `min(desired, 該車幽靈進場時的合併速度, 同車道最近的前方幽靈的速度)`，只有當它對候選的接近速度變成非正才算「可消除」；**視野反事實**：候選的幽靈第一次進入 `[rear, front + margin_m]` 的那一 tick，以當時紀錄執行中的真車套 `admit()` 一次，通過才算「可消除」；其餘列「需要真車回饋」或「仍被擋」。分類程式 `research/v08/coupling-probe.mjs`、`coupling-counterfactual.mjs` | T8 | T8 | 定義：`port/long/window.mjs`、K-11；其餘 **[assumption]**（分析定義，不影響任何執行） | — |

| **K-487 規則修訂輪 1：`ghostFix` g2**（新列，K-423 的第 1 輪，兩個臂合計 2 輪中的第 1 輪） | **證據（g1 的樣本內結果 4/6，B-RULE 重需求、10 km 與 100 km、種子 1 到 3，K-480 原樣執行，K-482 判為未採用）：** 10 km 種子 3 有 5 次、100 km 種子 1 有 2 次強制入場，全是前緣；追蹤（`research/v08/coupling-probe.mjs --arm g1`）顯示第一批（10 km 種子 3 的第 73 刻、100 km 種子 1 的第 70 刻，共 4 筆）的候選幽靈**被釘在延伸後的前緣**（`front + margin_m`，1,739 m），而它自己的幽靈位置在 1,656 到 1,696 m，也就是**被釘位置比真位置前 43 到 83 m**，剛好壓在已進場的後車上（間距 −2.5 到 1.7 m）；其餘 3 筆（10 km 種子 3 的第 162、208、300 刻）是這批強制放入的車之後的連鎖（真車超前自己的幽靈 65 到 85 m）。機制：開場時前緣延伸帶內已有許多幽靈，核心每車道每 tick 只收一輛，其餘被延後並「釘在前緣」（`LongEpisode#pinned` 是 v0.5 為前緣掃進來的車寫的，那時候選本來就在前緣上）；延伸帶 100 m 寬時，被釘的位置離它真位置最多 100 m。**改動：** 新增版本 `g2` = `g1` 加上「延後的前緣候選保持它第一次被提出時與延伸前緣的距離」：`pin_offset_m = gate.front − 第一次的 s_m`（≥ 0），之後每 tick 釘在 `gate.front − pin_offset_m`（原本是 `gate.front`）；只在 `front_lookahead` 開時才有 `pin_offset_m`，所以 `front_lookahead` 關或 `ghostFix` 缺席時與 v0.5 位元相同。**沒有新數字**（偏移量是候選自己的、不是常數）。`g1` 保留不改，它的 12 次紀錄與 4/6 是第 0 輪的結果，照實報告。 | T8 | T8 | repo 既有值：K-480、`LongEpisode#pinned` 的語意；第 1 輪的證據在上 | 否決：K-482 對 g1 的判決（未採用）即為最終，中觀開工 |
## 2. 規則登記

| id | 規則 | 狀態 | 開關／位置 | 負責 | 若使用者否決 |
| --- | --- | --- | --- | --- | --- |
| V8-01 | C++ 逐車 LTM 中觀（`MesoLtmNetwork` 的移植，單一路徑佇列、車道數縮放容量與儲存） | 與 JS 逐位元等價；SUMO 對照在 T4 | 獨立庫與 CLI（`native/core/meso`）；世界不載入 | T2 | 嵌進世界：要加 hook（D1） |
| V8-02 | 中觀超車（`lanes ≥ 2`，按 ready_tick 出口）與車種速度 | 未簽核，最簡形式；預設關；與 SUMO `--meso-overtaking` 只報告 | 段描述 `overtaking`、行程 `desired_mps`；缺席＝V8-01 | T3 | 只剩 FIFO |
| V8-03 | link-node CTM（三角或梯形頂 FD，`dx = v_f·dt`）與 Tampère 類節點模型（供給限制互動、優先權比例於容量、分流 FIFO） | 解析驗證；未擬合；Tampère 2011 全文 `unavailable`，規則取自 Corthout 2012 第 4 章 | `native/core/macro` | T5、T6 | 容量驟降、METANET 延後 |
| V8-04 | CTM↔中觀的需求／供給交接與整數帳（累積車數過整數才放車） | 解析驗證 | `native/core/macro/handoff` | T7 | — |
| V8-05 | 長程耦合（中觀臂）：前緣狀態讀取、後緣保留：`mesoCoupling = { version: "m1", front, rear, overtaking }`，三個開關各自獨立 | 未簽核，最簡形式；預設關；**只在對照臂未達標時才建（K-425）** | `port/long/meso-field.mjs` 加 `native/core/meso/road_field` | T9、T10 | 只做對照臂 |
| V8-06 | 幽靈超車（路段場的 V8-02 超車，取代 Newell 合併的「最慢成員」速度）；與 `front` 同級 | 未簽核，最簡形式；預設關 | `mesoCoupling.overtaking` | T10 | — |
| V8-07 | SUMO 對照規程（容差、對映、黑盒） | 流程 | `research/v08/` | T1、T4 | — |
| V8-08 | 四個缺席時不變釘值的核對與更新 | 工程 | 四個既有測試的常數 | T13 | — |
| V8-09 | 非中觀對照臂 `ghostFix`：針對追蹤到的機制（T8 在跑之前選定並登記）對幽靈車流的最小改動；不用中觀 | 未簽核，最簡形式；預設關 | `LongEpisode` 的選項 `ghostFix`（`port/long/ghost.mjs`、`long-episode.mjs`） | T8 | 閘門不決定任何事（D16） |

## 3. 情境目錄 S1 到 S6（K-432）與解析預期

共同欄位：`schema junction-meso-case-v1`；`dt_s` 0.01（平行測試另跑 0.1）；`vehicle_length_m` 7.5；每段 FD 是 K-400；`measurement.bin_s` 60、`aggregate_s` 300；`duration_s` 3600；需求決定性等間隔；外部來源段 `src`（`external: true`，100 m，車道數同進入段）。每車道 C = 0.59880 veh/s，k_c = 0.023952 veh/m/lane。機器可讀版與下面所有預期數字在 `research/v08/meso-scenario-catalog.json`，由 `research/v08/meso-scenario-expected.mjs` 算出，測試 `research/v08/meso-scenario-catalog.test.mjs` 驗證它們一致。

預期數字是**連續（名目容量 C、自由流行駛、Rankine–Hugoniot 震波）的一階估計**，不是模型輸出，沒有跑任何網路引擎。離散取整使有效容量略低（§5）。

| 案例 | 段（長度、車道） | 路線與分流 | 需求 λ 與期間 | 號誌 | 請求數 |
| --- | --- | --- | --- | --- | ---: |
| S1 車道縮減瓶頸 | src(2) → A1、A2、A3、A4（各 500 m、2 車道）→ B（1000 m、1 車道） | src A1 A2 A3 A4 B | 1.5·C = 0.8982 veh/s，(0, 1200] s | 無 | 1077 |
| S2 號誌回堵鏈 | src(1) → L1、L2、L3（各 500 m、1 車道） | src L1 L2 L3 | 0.75·C = 0.4491，(0, 1200] s（= 1.5·C·45/90） | L3 出口：週期 90 s、綠 45 s、起點 0 | 538 |
| S3 匯流 | src1(1)、src2(1) → P1、P2（各 1000 m、1 車道）→ Q（1000 m、1 車道） | src1 P1 Q 與 src2 P2 Q | 每個進口 0.6·C = 0.3593，(0, 1200] s | 無 | 每源 431，共 862 |
| S4 分流 | src(2) → D（1000 m、2 車道）→ E1、E2（各 1000 m、1 車道） | 第 1、3、5… 輛走 E1，第 2、4、6… 輛走 E2 | 1.2·C = 0.7186，(0, 1200] s | E2 出口：週期 90 s、綠 30 s、起點 0（平均 C/3 = 0.1996） | 862 |
| S5 車道數變化 | src(3) → T1（1500 m、3 車道）→ T2（1000 m、2 車道）→ T3（1500 m、3 車道） | 全部直行 | 2.5·C = 1.497，(0, 900] s（> 2 車道容量 2C = 1.198，< 3 車道 3C） | 無 | 1347 |
| S6 超車延伸 | src(2) → O1（2000 m、2 車道）→ O2（500 m、2 車道） | 全部直行；每第 5 輛是慢車（`desired_mps` 15），其餘 25 | 0.8·2C = 0.9581，(0, 1200] s | 無 | 1149 |

**解析預期（時間單位 s，位置從瓶頸入口往上游量）：**

| 案例 | 瓶頸與放行量 | 隊尾速度（RH） | 起始（首輛抵瓶頸入口） | 隊尾通過各段中心 | 消散（全部車通過瓶頸） | 備註 |
| --- | --- | ---: | ---: | --- | ---: | --- |
| S1 | B，C = 0.5988 | **−1.984 m/s** | 85.11 | A4 211.11、A3 463.11、A2 715.11、A1 967.11 | 1883.7 | 隊列最長約 2202 m，超過 A 鏈 2000 m：溢出到外部來源；K-413b 用 A4、A3、A2；各段占用門檻 55.69，k_c·L·車道數 = 23.95 |
| S2 | L3 號誌，平均 0.2994 | −1.984 m/s（週期平均） | 66.23 | L3 192.23、L2 444.23、L1 696.23 | 1863.15（±一個週期 90） | 隊尾隨紅燈階梯式移動，只報告多週期斜率；段門檻 27.84，k_c·L·車道數 = 11.98 |
| S3 | Q，C；壅塞時每進口各 C/2 | −0.758 m/s | 46.78 | P1、P2 都是 706.78 | 1486.32 | 隊尾最遠 880 m，到不了 P 的上游端；SUMO 匯流優先權可能不同，只比總量 |
| S4 | E2 號誌，平均 0.1996 | E2：−1.729；D：−1.729 | E2 86.78 | E2 375.95；溢出進 D 665.11；D 中心 954.28；D 起端 1243.45 | 2246.09（±一個週期） | FIFO 使 D 只放行 E2 速率的 2 倍，**E1 流量也降到 C/3 = 0.1996**（只量事實，不預期 SUMO 相同）；E2 門檻 60.55，D 門檻 121.09 |
| S5 | T2（2 車道），2C = 1.1976 | −1.659 m/s | 64.67 | T1 中心 516.67 | 1189.4 | 只有 T1 一個上游段，K-413b 不適用；T1 門檻 225.15，k_c·L·車道數 = 107.78 |
| S6 | 無（需求為 2 車道容量的 0.8） | — | — | — | — | 理想化 FIFO 遞迴（不是網路輸出）：**不超車時 O1 占用量峰值 128 > 門檻 95.8（有鑑別力）**，超車時 88 < 95.8（無鑑別力）；快車平均旅行時間 169.9 s 對 104.3 s，方向是超車降低旅行時間。T2 的 S6 平行測試**不帶 `desired_mps`**（全部 25 m/s），速度類別只在 T3 延伸出現；報告臂 |

**不確定性的誠實說明：** (1) S1 到 S5 的消散時刻是「所有請求車輛通過瓶頸」的估計，離散取整與號誌相位會讓實測差幾十秒；K-411 的判準是 300 s 一格的起訖時刻，所以這個估計只用來證明「預期壅塞存在」（案例有鑑別力），不是判準。(2) 計畫表原寫「隊尾約在 126、378、630、882 s 通過 A4、A3、A2、A1 的中心」，那是從隊尾起始算起的差；加上起始 85.11 s 才是上表的絕對時刻（211、463、715、967），**數字沒有更動**。

## 4. SUMO 開關表（K-433；只依公開文件與 `sumo --help`，不看原始碼）

來源：SUMO 公開文件（sumo.dlr.de/docs，2026-12-08 取得）的 `Simulation/Meso.html`、`sumo.html`、`Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html`、`Simulation/Traffic_Lights.html`、`Simulation/Output/TripInfo.html`、`Simulation/Output/Lane-_or_Edge-based_Traffic_Measures.html`、`Networks/PlainXML.html`、`netconvert.html`；論文 Ni 等 arXiv 2606.09282v2（以下「論文」）；本機 `sumo --help` 的選項名稱在 T0 核對（本任務沒有執行 SUMO）。`unavailable` 格：T4 對該格**只報告**。

| 開關或欄位 | 值 | 依據 | 狀態 |
| --- | --- | --- | --- |
| `--mesosim` | true | Meso 文件「Usage Description」 | 文件 |
| `--meso-ltm` | true（主臂 `sumo-meso-ltm`）；false（報告臂 `sumo-meso`） | Meso 文件「LTM: alternative longitudinal model」 | 文件 |
| `--meso-tauff`、`--meso-taufj`、`--meso-taujf` | 各 1.47 s（= 1/C − 車長/v_f = 1.67 − 5/25；三者相同，沒有容量下降） | `sumo --help`：「Factor for calculating the **net** …headway time」；Meso 文件註：tauff、taufj、taujf 是淨時間間距，總間距由淨間距加車長算出；論文 §5.1 表 1：LIFT τ_f 1.67 對應 MESO τ_ff = τ_jf = 1.27（差 0.40 = 5 m/12.5 m/s）；§5.1 文字：τ_ff 與 τ_jf 取同值以排除容量下降 | **公式是 [assumption]**：文件沒有寫「淨 = 總 − 車長/v」；表 2（τ_f 1.22 對 1.07，差 0.15，5 m/35 m/s = 0.143）只近似符合。**S6 慢車（15 m/s）的總間距會是 1.80 s，與 Junction 的固定 1.67 s 不同，S6 只報告** |
| `--meso-taujj` | 1.0 s（= 7.5 m / w） | Meso 文件：「the time for a gap to travel backwards by 7.5m if a car was not traveling at free flow speed」；論文表 1、2 τ_jj = 1.00 | 文件 |
| 自由流時的空位回傳 | SUMO 用 tauff（1.47 s）當空位走 7.5 m 的時間；Junction 的空位一律 L/w | Meso 文件 `meso-tauff` 條目 | **已知結構差異**（文件明寫），不修正；「如何判定車在自由流速度」`unavailable` |
| `--meso-edgelength` | 2500 m（大於任何邊，最長 S6 的 O1 2000 m；一邊一段） | 論文 §5.1：選大於所有邊的值使邊不再細分；`sumo --help` 預設 98 | 文件 |
| `--meso-junction-control` | **S2、S3、S4 true；S1、S5、S6 false**；`--meso-junction-control.limited` false | Meso 文件「Junction Model」：預設 false 時號誌與優先權不生效，true 時依簡化的微觀路口模型（`--no-internal-links true`） | 文件 |
| `--meso-overtaking` | false；只有 S6 的報告臂 true | Meso 文件「Lateral Model」：隨機過程，依車速與密度，與 Junction 的確定性按 ready 順序不同 | 只報告 |
| `--meso-lane-queue` | false（一邊一個佇列代表所有車道） | Meso 文件；論文自己的案例設 true（表 1、2）；計畫 D5 無車道級動態 | 刻意與論文設定不同，已登記 |
| `--meso-multi-queue` | 預設 true（不改） | `sumo --help` | 文件 |
| `--meso-jam-threshold` | 預設 −1（不改；在 LTM 下不用） | Meso 文件：LTM「Instead of classifying segments as jammed/free based on --meso-jam-threshold」 | 文件 |
| `--meso-tls-penalty`、`--meso-tls-flow-penalty`、`--meso-minor-penalty`、`--meso-recheck`、`--meso-interpolate-pos` | 預設 0、0、0、0、false（不改） | Meso 文件；`sumo --help` | 文件 |
| `--step-length` | 0.01 s（與 `dt_s` 一致；SUMO 預設 1） | `sumo --help`；計畫 | 文件 |
| `--begin` / `--end` | 0 / 3600 | `sumo --help` | 文件 |
| `--time-to-teleport` | −1（非正值關閉傳送；預設 300） | `sumo --help`：「non-positive values disable teleporting」；S1 的等待時間約 600 s（§3 估計），傳送會破壞「請求 = 抵達 + 未完成」的帳 | 水管開關，不是校準 |
| `--max-depart-delay` | 預設 −1（車輛不被跳過，不改） | `sumo --help` | 文件 |
| `--seed` | 1（`sigma 0`、`speedDev 0`，行為本身決定性） | `sumo --help`：預設 23423 | 文件 |
| vType | `id car`、`length 5`、`minGap 2.5`、`maxSpeed 25`（S6 慢車型 15）、`speedFactor 1`、`speedDev 0`、`accel 2.6`、`decel 4.5`、`tau 1.0`、`sigma 0`、`vClass passenger`；全部寫出 | Definition_of_Vehicles 文件的 vType 表（預設值 accel 2.6、decel 4.5、tau 1.0、length 5、minGap 2.5、speedDev 0.1、sigma 0.5）；Meso 文件：只有 `length`、`minGap`、`maxSpeed`、`speedFactor`、`speedDev`、`impatience`、`tau` 影響中觀，`accel`、`decel` 只在微觀路口模型作用時用於計算通過時間 | 文件；車長 5 + minGap 2.5 = 7.5 = K-400 的車長 |
| 邊 | `speed 25`、`numLanes` 與 `length` 照案例、`priority 1` | PlainXML 文件 | 文件 |
| 節點型 | 一般與匯流分流 `priority`；有號誌的出口節點 `traffic_light` | PlainXML、Traffic_Lights 文件 | 文件 |
| 匯流優先權（S3） | 兩個進口邊同優先權 | 文件沒有說同優先權時哪邊先走 | **`unavailable`；只比總量** |
| 車道連接（S1、S5 的車道數變化） | netconvert 自動；T4 回讀 `net.xml` 的連結 | netconvert 文件 | 輸入回讀測試（I12）檢查 |
| `departLane`、`departPos`、`departSpeed` | 不設（預設 `first`、`base`、0） | Meso 文件：中觀車輛不模擬當前速度，`departSpeed`、加速度「take no effect」；一個佇列代表一邊的所有車道 | `departLane` 與 `departPos` 在中觀的作用**文件沒寫，`unavailable`**，只報告 |
| 車輛與路線 | 每輛一個 `<vehicle>`，`depart` = 案例 `request_s`（兩位小數，決定性），共用 `<route>` | 文件 | 文件 |
| 號誌 | `<tlLogic id=<節點> type="static" programID="0" offset="0">`，兩個相位 `G`（持續 `green_duration_s`）與 `r`（持續 週期 − 綠），無黃燈；綠燈在 SUMO 是半開區間，案例 `green_s = green_duration_s − dt_s` | Traffic_Lights 文件；半開處理沿用 `research/meso-sumo-cases.mjs:32-37` 的 NOTES（那是一次黑盒觀察） | S2、S4 的起點都是 0，所以 offset 方向不需要；一般起點的方向（`(t − offset) mod 週期`）公開文件只在 actuated 協調處寫明，**`unavailable`** |
| **號誌出口的出口邊** | S2 在 L3 之後、S4 在 E2 之後各加一條 100 m、同車道數與邊速的出口邊（`snk`），路線多走這條邊；比較出口時刻時扣掉它的自由流行駛 4 s | 公開文件沒有說明路線最後一條邊的末端是否受號誌控制；有出口邊則不論如何都受控 | 輸入寫出器的事，**案例本身不改**；扣 4 s 是 [assumption] |
| 輸出 | `--tripinfo-output`；`edgeData` 週期 60 s，取 `density`（veh/km，除以車道數）、`left`、`arrived`、`entered`；請求時刻 = `depart − departDelay`（`research/meso-sumo-cases.mjs:318` 的做法） | TripInfo 文件有 `departDelay`；edgeData 文件有 `density`、`laneDensity`（每車道） | 文件；`density` 在中觀的取樣方式 `unavailable`（T4 用既有讀法並與 `laneDensity` 交叉列報） |
| netconvert | `--node-files --edge-files --tllogic-files --no-turnarounds true` | netconvert 文件 | 文件 |

**對映規則（取代原本的「量 SUMO 放行率當校準輸入」）：** 開關值只由公開文件與目錄決定，**不調**；T4 只**報告** SUMO 實際放行率與 Junction 的 C 的差，不做任何修正或擇優（D18、D19）。

## 5. 取整後的有效容量（K-418、K-413a 的報告表，不調）

`ceil` 取整使離散時間的放行間隔偏長。每車道 C 的名目間隔 1.67 s；下表由 `research/v08/ctm-analytic.mjs` 的 `headwayTicks`、`effectiveCapacity` 算出（測試過）。

| 車道數 | dt 0.01 s：間隔 tick、有效容量、對名目 | dt 0.1 s：間隔 tick、有效容量、對名目 |
| ---: | --- | --- |
| 1 | 167、0.5988、100.0% | 17、0.5882、98.2% |
| 2 | 84、1.1905、99.4% | 9、1.1111、92.8% |
| 3 | 56、1.7857、99.4% | 6、1.6667、92.8% |

dt 0.1 的 2 與 3 車道有效容量只有名目的 92.8%。S1 的 A 段（需求 0.898 < 1.111）、S4 的 D、S5 的 T2（需求 1.497 > 1.111）、S6（0.958 < 1.111）在 dt 0.1 的壅塞判斷不受影響，但 T7 的「0.9 倍有效容量」在 2 車道以上要以這張表為準。

## 6. 任務用到的常數覆蓋檢查（Step 1）

| 任務 | 用到的常數 | 登記列 |
| --- | --- | --- |
| T2 | 測試輸入 S1 到 S6、dt 0.01 與 0.1、100 筆行程、3000 tick、600 s、空位延遲、隊尾斜率、放行率 2%、守恆 | K-401、K-410、K-413a、K-413b、K-414、K-432 |
| T3 | 超車規則、慢車 15、快車 25、每第 5 輛慢 | K-430、K-431、K-432 |
| T4 | 容差、非空過、負對照、SUMO 開關、判定測試向量、出口邊 4 s | K-411、K-412、K-433、K-438 |
| T5 | dt 1.0、dx = v_f·dt、CFL、震波與扇形波的容差與輸入 | K-415、K-418、K-434 |
| T6 | 隨機節點 10,000 個、種子 1、1e-12、1e-9、手算例與已發表例 | K-416、K-434 |
| T7 | 0.9、1.1、兩個 0.8 C、dt 0.1、有效容量、容差 | K-417、K-418、K-413b |
| T8 | 對照臂常數（**T8 看到追蹤、跑任何臂之前補登記，已於 §8 完成**）、確認種子、K-425 規則、交換粒度、路段場 FD | K-420、K-421、K-423、K-424、K-425、K-429、K-435、K-480 到 K-486 |
| T9 | 路段長 500 m、場 FD、每次交換成本預算（K-483，T8 已登記 1.1 ms） | K-424、K-420、K-483 |
| T10 | `valid_strict`、`rear_held_ticks_max` 100 | K-428 |
| T11 | 矩陣、種子、採用差距、靈敏度 | K-421、K-422、K-426、K-427、K-435 |
| T13 | 四個釘值測試：沿用既有常數，不新增 | V8-08 |

兩處原本尚待後補的項目已由 T8 補登記（§8）：對照臂常數與閘門數字（K-480、K-482）、每次交換成本預算（K-483）。

## 7. 與計畫的差異

1. 新增列 K-432 到 K-435、K-438 與檔案 `meso-scenario-catalog.json`、`meso-scenario-expected.mjs` 與它的測試：計畫要求「情境目錄每個欄位都有數字」，用機器可讀的檔案放最不容易漂移；計畫的 T1 檔案清單沒有它們，屬於增補，沒有改任何計畫數字。
2. SUMO 號誌出口邊（S2 的 L3、S4 的 E2 之後）是輸入寫出器的事，**案例本身不改**（見 §4）。
3. 計畫寫「S6 可能沒有壅塞、標無鑑別力可接受」；解析的理想化 FIFO 遞迴顯示，不超車時 O1 占用量峰值 128 超過門檻 95.8，所以 S6 在不超車臂**有鑑別力**，超車臂無；只報告。
4. Tampère 2011 與 Daganzo 1994、1995、Lebacque 1996 全文讀不到，標 `unavailable`；節點規則取自讀到全文的 Corthout 2012 第 4 章，稱「Tampère 類」（D6）。

## 8. T2 增補列（K-440、K-441；T2 在跑解析測試之前新增，依 §0 的規則）

T2 的解析測試需要幾個手作案例與量測視窗。這些是**測試的輸入與量測定義**，不是模型常數，也不是從任何輸出調出來的；寫在跑之前。數字容差仍只讀 `tolerances.json`（空位延遲差 0、隊尾 10%、放行率 2%、守恆 1e-9）。

| 列 | 值 | 負責 | 用在 | 出處類型 | 為何不是擬合／若否決 |
| --- | --- | --- | --- | --- | --- |
| K-440 T2 解析測試輸入 | **H1（空位回傳）：** 外部來源 src 100 m 1 車道 → M 500 m 1 車道（最後一段）；請求間隔 1/(1.5 C)，第 k 輛 `round(k/λ/dt)·dt`，到 200 s 為止；M 的號誌 cycle 400 s、green_s 100、start_in_cycle_s 100（相位 0 在第 300 s，之前全紅）；總長 450 s；dt 0.01 與 0.1 各一次。預期（獨立算出）：M 在第 300 s 滿額（儲存 floor(500·k_j) = 66）、第一輛在第 300 s 放行、空位 `ceil(500/w/dt)`（6667 或 667 tick）後同段第一輛進入。**S1 隊尾量測：** 用 S1 的 dt 0.01、時長 900 s（第 900 s 之後的行程不放；A2 的越過在約 715 s，900 s 足夠），追蹤檔只取到 900 s。**L2（儲存）：** 兩條互不相連的鏈：src2（100 m、2 車道、外部）→ X2（300 m、2 車道，號誌永遠紅：cycle 3600 s、green_s 0、start 1 s），src3（3 車道）→ X3（300 m、3 車道，同號誌）；請求率 2.5 × 車道數 × C，到 100 s；時長 600 s、dt 0.01。預期儲存 X2 = 80、X3 = 120（L/車長·車道數，獨立算出），比 1.5。**L3（容量）：** 同幾何、X 自由出口（無號誌），請求率 2.5 × 車道數 × C，到 200 s、時長 400 s；X 的放行率 = 車道數 × C，容差用 `queue_tail.discharge_rel_tol`（2%）。 | T2 | `research/v08/meso-cpp-analytic.test.mjs` | [assumption]（測試輸入；選擇的理由：M 500 m 對應登記備註的 6667 與 667 tick；其餘幾何只為把段填滿或把放行壓到容量） | 輸入只決定測試有無鑑別力，不進模型。否決：換輸入只影響測試強度 |
| K-441 量測定義 | **越過：** 某段占用量（追蹤的每 tick `occupancy`）第一次 ≥ 門檻，門檻 = occ_free + `queue_tail.crossing_fraction`（0.5）·(occ_queue − occ_free)，occ_free = q_in/v_f·L、occ_queue = (車道數·k_j − q_b/w)·L（總量，q_in、q_b 為該段全部車道的總流量）；時間 = 該 tick·dt，位置 = 該段中心到瓶頸入口的距離（上游為負）。斜率 = 對 A4、A3、A2 三點的最小平方斜率。**飽和視窗：** 瓶頸上游緊鄰段 U 的占用量 ≥ 其門檻的第一個 tick 到最後一個 tick；放行率 = 此視窗內進入瓶頸段的車數 / 視窗長度（s）。**帳：** 進入網路的車數（來源段的進入次數累計）= 路網內車數（追蹤的占用量和）+ 已離開車數（行程離開時刻 ≤ t），每個 tick 成立；實數帳 = 60 s 格 `mean_vehicles × 格寬` 的總和對追蹤占用量的總和，差 ≤ `conservation.real_abs_veh`。**L3 的放行率：** 第一輛與最後一輛離開之間，（離開數 − 1）/ 時間。 | T2 | `research/v08/meso-cpp-analytic.test.mjs` | [assumption]（量測定義，K-413b 已登記「首次越過 (occ_free + occ_queue)/2、最小平方斜率」，這裡補上單位、位置與飽和視窗的寫法） | 定義固定，不因結果改。否決：改定義屬規則修訂 |

**K-442（T2，K-440 之後補，兩處都在重跑之前寫）。** 第一次跑 K-440 的測試時發現兩個輸入問題，都是測試輸入的錯，與模型通過與否無關，補列如下並如實記錄：(a) **S5 的量測 dt 寫錯。** K-401 已規定解析用 dt 0.01，T2 的第一版測試誤用平行測試的 dt 0.1；在 dt 0.1 下 T2 的放行間隔取整為 9 tick（0.9 s），有效容量 1.111 veh/s，比名目 2 C = 1.198 低 7.3%，這是取整的結果（K-418、§5 的有效容量表），不是模型缺陷。解析用 S5 一律 dt 0.01，時長 1500 s（T1 的消散在約 1189 s 之前，K-441 的視窗足夠；不需要 3600 s 的大追蹤檔）。(b) **holes-off 負對照的 S1 時長。** 負對照 S1 若同樣只跑 900 s，沒有空位回傳時隊尾還來不及越過 A2（A2 的越過在 900 s 之後），量測值為 null，只能算「測不出」而不是「量到錯的速度」。負對照臂的 S1 時長改為 1200 s（需求結束時刻，K-432 的 `end_s`），正常臂仍是 900 s。這只影響「負對照能否量到一個數字」，不影響任何通過判定。

## 9. T3 增補列（K-443 到 K-445；T3 在寫任何超車程式與跑任何 T3 測試之前新增，依 §0 的規則）

T3（超車與車種速度）用 K-430、K-431 的規則，但兩條規則的實作細節與測試輸入沒有登記。下面三列是**規則的最簡實作定義**與**測試的輸入與量測定義**，不是從任何輸出調出來的；先寫、後跑。數字容差仍只讀 `tolerances.json`（沒有為 T3 新增容差；T3 的檢查是整數 tick 的相等、順序與方向，沒有數值容差）。

| 列 | 值 | 負責 | 用在 | 出處類型 | 為何不是擬合／若否決 |
| --- | --- | --- | --- | --- | --- |
| K-443 超車與車種速度的實作定義 | **(a) 超車：** 段描述有選用布林 `overtaking`（缺席或 false = FIFO，與 T2 逐位元相同；true 要求 `lanes ≥ 2`，否則載入時拒絕）。`overtaking` 為真的段，車輛進入時按 `(ready_tick, 行程 id 字典序)` 排序插入段內佇列，所以佇列的最前面永遠是最早可離開的車；出口、轉移、輪替授權、放行間隔、空位（holes）、容量與儲存的程式碼**一行不改**。段內領頭車被下游擋住時整段等（沒有「跳過被擋的領頭車」）。**(b) 車種速度：** 行程有選用 `desired_mps`（正數有限）。段的 `travel_ticks` 對該車改為 `ceil(snap6(L / min(v_f, desired_mps) / dt))`（與 `toTicks` 同一個式子；`desired_mps ≥ v_f` 或缺席時與段的 `travel_ticks` 完全相同）。需要段描述帶 `length_m`、`v_f_mps`、`dt_s` 三個選用欄位（情境執行器只在情境有任何 `desired_mps` 時才寫入）。**(c) 外部來源段不套用車種速度：** 外部來源段（`external: true`，100 m 的需求餵入裝置）不帶上述三欄，所有車在那一段以 `v_f` 行駛；這使 S6 與 T1 的理想化遞迴一致（它的進入 O1 時刻是 `請求 + 100/25` 對所有車）。**(d)** 超車只重排**離開順序**，不改任何一輛車自己的 `ready_tick`。**(e) 檢查點：** 新欄位只在有值時寫（`overtaking: true`、三欄基礎、行程的 `desired_mps`），缺席時檢查點位元組與 T2 相同；還原時，超車段的佇列要求 `(ready_tick, id)` 非遞減，含 `desired_mps` 車的 FIFO 段不要求 `ready_tick` 遞增（慢車在前時 `ready_tick` 本來就不單調）。**未簽核；日後歸 G27 的換道分布（K-430）。** | T3 | T3 | **[assumption]**（最簡形式；取整規則是 K-431 的 repo 既有值 `research/section-fd.mjs:19`） | 沒有數字從輸出調出。(c) 是登記者在看任何輸出之前為了與 T1 遞迴一致而定的。否決 (c)：外部來源段也套速度，S6 在來源段就把車流排成車隊，與 T1 的預期不可比 |
| K-444 T3 測試輸入與量測定義 | 全部用 K-400 的 FD、車長 7.5、`dt_s` 0.1（K-401 的平行測試步長；2 車道的放行間隔 `ceil(snap6(1/(2C)/0.1))` = 9 tick）、`measurement` 60／300。**H-OT（順序）：** src（100 m、2 車道、外部）→ X（1000 m、2 車道，最後一段），一條路線；兩輛車：`a-slow`（請求 1.0 s、`desired_mps` 15）與 `b-fast`（請求 2.0 s、`desired_mps` 25），時長 150 s。預期（測試內獨立算出，不呼叫引擎）：src 行駛 40 tick（100/25/0.1），進 X 時刻 50 與 60，行駛 `ceil(1000/15/0.1)` = 667 與 `ceil(1000/25/0.1)` = 400，ready 717 與 460；**超車開：** b-fast 在 460、a-slow 在 717 離開；**超車關：** a-slow 在 717、b-fast 在 `717 + 9` = 726 離開。**H-CAP（放行間隔）：** 同幾何，X 加號誌 cycle 300 s、green_s 100、start_in_cycle_s 100（紅燈直到第 2000 tick，由 JS `heldExits` 獨立判斷）；20 輛車，第 i 輛（i = 0 到 19）請求 `1.0 + 0.9 i` s，`i % 5 == 4` 的 `desired_mps` 15，其餘 25；時長 400 s。預期：全部 ready 都在第 2000 tick 之前；超車開時離開順序 = 按 `(ready, id)` 排序（獨立算出），相鄰兩輛離開相差**剛好 9 tick**，第一輛在第 2000 tick（綠燈開始）。**H-SP（車種速度）：** src → X（1000 m）→ Y（500 m），全 2 車道；四輛各一類，請求 1、101、201、301 s，`desired_mps` 分別 15、25、30、缺席；時長 600 s，超車關。預期離開 tick = 請求 tick + 40 + `ceil(snap6(1000/min(25,d)/0.1))` + `ceil(snap6(500/min(25,d)/0.1))`（d 缺席視為 25）。**H-1L：** X 只有 1 車道且 `overtaking: true`，必須載入失敗。**H-EQ（相等速度對照）：** S6 的 trips 全帶 `desired_mps` 25（= v_f），超車開與關的輸出位元組必須相同，且等於 T2 的 S6 輸出（下列 pin）。**S6 臂：** 用 `meso-synthetic-cases.mjs` 的 S6，第 k 輛（k 從 1）`k % 5 == 0` 的 `desired_mps` 15，其餘 25（`tolerances.json` 的 `overtaking`），**超車關**（所有段 FIFO）與**超車開**（src 之外的 O1、O2 為 true，src 不套用，K-443c）；方向性與帳用 dt 0.1 時長 3600 s，**峰值量測用 dt 0.01**（K-401 的解析步長）。**量測定義：** `O1 占用量峰值` = 追蹤 `occupancy` 中 O1 欄的最大值；`快車平均旅行時間` = 所有 `k % 5 != 0` 且有離開時刻的行程的 `exit_s − request_s` 平均；`O1 門檻` = `meso-scenario-catalog.json` 的 `k_c_length_lanes_O1`（95.8）；T1 預期（理想化遞迴，不是引擎輸出）：峰值 128（關）與 88（開）、快車旅行時間 169.9 與 104.3 s。**帳與空位：** 每 tick 每段 `占用量 = 累計進入數 − 累計出口數`（追蹤的 `entries`、`exits`）；有空位的段，tick t 後的空位數 = 該段在 `(t − hole_ticks, t]` 內的出口數（空位在出口後 `hole_ticks` 回到上游），且 `占用量 + 空位數 ≤ 儲存量`；`hole_ticks` 與儲存量由 `ltmDescriptors`（JS）獨立算出。**可重複性：** 同一情境兩次的輸出位元組相同；`--roundtrip-at` 3000（S6 開）與 2050（H-CAP）的輸出與不中斷相同。**缺席時不變的 pin：** `research/v08/meso-overtaking-baseline.json`，內容是 T2 合併後（本任務改程式前）的 `junction_meso_cli` 對 `mesoCase(S1..S6, dt 0.1)` 輸出位元組的 sha256，改程式前產生並先提交。 | T3 | T3 | **[assumption]**（測試輸入、量測定義；選擇理由：H-OT 的 1000 m 與 15／25 m/s 使兩輛車的 ready 差 257 tick，遠大於 9 tick 的放行間隔，順序沒有歧義；H-CAP 的 20 輛在紅燈前全部就緒；H-SP 間隔 100 s 使互不干擾） | 輸入全是合成的、先寫定；T1 預期只拿來報告差距，沒有為 T3 登記數值容差，所以對 128／88／169.9／104.3 的比較只**報告**，不判通過；判通過的只有登記過的方向與整數相等。否決：改輸入屬規則修訂 |
| K-445 T3 的報告項（不判通過） | S6 兩臂量到的 O1 峰值對 T1 的 128／88 與門檻 95.8，快車平均旅行時間對 169.9／104.3 s；差距的原因分析（引擎含取整、空位、儲存；遞迴沒有）；`overtaking` 的 `ready_tick` 排序在段內領頭車被擋時不跳過被擋車（K-443a）造成的後果（若有） | T3 | T3 | **[assumption]**（只報告） | 沒有容差，不是判準 |

## 10. T7 增補列（K-470 到 K-474，原編號 K-443 到 K-447，與 T3 撞號後改編，內容不變；T7 在跑任何交接測試之前新增，依 §0 的規則）

設計在 `docs/superpowers/research/2026-12-11-v08-handoff-design.md`（本任務第一個提交）。**這些列只新增，不覆蓋 K-417、K-418；`tolerances.json` 與它的鎖沒有改**（容差仍只讀那裡：`handoff`、`queue_tail`、`conservation`、`ctm_time`）。K-470 的機器可讀輸入是 `research/v08/handoff-inputs.json`，雜湊 `0b8f428d133059b17fb6d7a51a92bf894449e27cee93cb737cd7f6b308f1b3f2`；測試先驗這個雜湊。

| 列 | 值 | 負責 | 用在 | 出處類型與出處 | 為何不是擬合（只有 [assumption] 要寫）／若否決 |
| --- | --- | --- | --- | --- | --- |
| K-470 交接案例輸入 | 三段（或交換順序）各 1000 m、單車道、dt 0.1 s、CTM `dx = v_f·dt` = 2.5 m；中觀段切成 4 個 250 m 路段，CTM 段也以 250 m 為一站，共 12 站；取樣每 10 tick；60 s 格；五個案例：`no-queue-0.9C`、`bottleneck-0.8C`、`meso-capacity-0.8C`、`swapped-0.9C`（中觀｜CTM｜中觀）、`rounding-mismatch`（只報告）。需求與容量倍數取自 `tolerances.json` 的 `handoff`；**C 一律是有效容量 C_eff = 1/(17·0.1) = 0.5882 veh/s**（§5 表，單車道 dt 0.1），`rounding-mismatch` 以名目 C 為基準、倍數 0.99 | T7 | `research/v08/handoff.test.mjs` | K-417、K-418 的案例定義加上幾何；長度、站長、取樣、倍數 0.99 與 C 取有效值 **[assumption]** | 輸入只決定檢查有無鑑別力，不進模型。0.99 是為了落在名目與有效容量之間（0.5882 < 0.99·0.5988 = 0.5928 < 0.5988），只報告。否決：換長度要重算預期時刻，不影響模型 |
| K-471 埠的規則 | 實數到整數：`room = storage − (queue + holes) − pending − r`，`R_meso = min(1/(h·dt), max(0, room)/dt)`，殘量 `r += q·dt`，`r ≥ 1 − ε` 放一輛；整數到實數：`m < 1 − ε` 才允許放行，`inflow_limit = max(0, m)/dt`；ε = 1e-9 veh。CTM 的 FD 容量 = 中觀取整後的有效容量（`ctm_capacity: effective`），名目只用在 `rounding-mismatch`。接收量只讀 tick 開始的狀態 | T7 | `native/core/macro/handoff.cpp` | 交界規則 `min(送出, 接收)`（設計 §6.2、Lebacque）；累積過整數放車（設計 §6.3）；公式的具體形式與 ε（與 K-414 的 1e-9 同量級，吸收浮點加總誤差）**[assumption]**；有效容量 repo 既有值：`research/section-fd.mjs:19` 的取整 | 公式由守恆與放行間隔決定，沒有自由參數，ε 只吸收 1e-16 級的浮點誤差。埠最多多出約 15 m 的儲存（`m < 2` 輛），報告。否決：換成預算式規則會改變取整偏差的大小，不改判定標準 |
| K-472 交接量測與判定定義 | **無隊列判定（正對照與負對照共用同一個函式）：** (i) 任何 CTM 胞在任何 tick 的密度 ≤ k_c + `handoff.no_queue_density`（k_c = C_eff/v_f，C++ 逐 tick 累積最大值）；(ii) 任何中觀路段的 60 s 格平均占用量（該格內 1 s 取樣的平均）/ 路段長 ≤ k_c + `handoff.no_queue_density`。**瓶頸判定：** 預測 = `rankineHugoniot(C_eff, 0.8·C_eff)`（`ctm-analytic.mjs`，q_in = C_eff 因為需求 1.1 C 高於容量，首胞只收得下 C_eff）；每站占用量首次 ≥ occ_free + `queue_tail.crossing_fraction`·(occ_queue − occ_free)（occ_free = q_in/v_f·250，occ_queue = (k_j − q_b/w)·250）的取樣時刻為越過時刻，位置 = 站中心到終點的距離（上游為負）；每 `queue_tail.min_sections` 個連續站為一個窗口，窗口內最小平方斜率相對預測的誤差 ≤ `handoff.wave_rel_tol`；全部窗口都過才算通過；另要求 12 站都有越過時刻且遞增。**負對照判定：** 同一個無隊列函式對 `meso-capacity-0.8C` 必須回傳失敗，且失敗出現在 CTM 上游段末胞（密度 > k_c）。**帳：** 實數帳每 tick ≤ `conservation.real_abs_veh`；整數帳違反數 `conservation.integer_violations`；對應條件見設計 (4) | T7 | `research/v08/handoff-measure.mjs`、`handoff.test.mjs` | K-413b 與 K-441 的量測定義延伸到 CTM 站（占用量 = Σ 胞密度·dx）；60 s 格平均是為了避開中觀占用量的整數跳動 **[assumption]**；取樣 1 s **[assumption]** | 定義固定，不因結果改。若正對照因整數跳動而失敗，如實報告，不改定義。否決：改定義屬規則修訂 |
| K-473 只報告的量 | 有效容量與名目容量比（98.2%）；埠的最大緩衝 m 與殘量 r；`rounding-mismatch` 案例的中觀入口隊列是否出現與 CTM 末胞最大密度；負對照的中觀入口隊列首次出現時刻；各案例的終點累積流量；全部不判通過 | T7 | `docs/superpowers/research/2026-12-11-v08-handoff.md` | 只報告 | — |
| K-474 帳的加總方式與浮點雜訊（T7，事後補記，見下） | 實數帳的累積計數（來源、終點、埠的跨越量與吸收量）用 Neumaier 補償加總；CTM 傳回的邊界流量若小於 0 但不低於 −1e-12 veh/s 視為浮點雜訊並取 0，低於 −1e-12 停止（整數帳與實數帳的界不變：`conservation`） | T7 | `native/core/macro/handoff.cpp` | 浮點記帳方式；−1e-12 **[assumption]**（比 1e-9 的帳界小三個數量級） | 這是記帳精度，不是模型常數，也沒有改任何容差。**時序（如實記錄）：** 第一次冒煙執行（36000 tick、需求 0.9 C）用的是單純加總，在第 31232 tick 實數帳誤差 1.0000178e-9 超過 1e-9 而停止（CTM 的 `n_in`、`n_out` 與埠的累積值各自加到約 1900 輛，一個 ulp 約 2e-13，系統性偏差累積到界的量級）；改為補償加總後誤差降到 1e-12 級。負流量取 0 是在第一次測試執行時被「交換順序」案例觸發（一個胞在捨入後有 −1e-19 veh/m 的密度），那次執行同時因檢查點缺欄位而失敗。三個失敗（帳測試、檢查點、交換順序）都是介面錯誤，不是判定結果；同一次執行中三個判定測試（無隊列 0.9 C、瓶頸 0.8 C、負對照）已經通過，它們沒有遇到負流量（遇到就會停止），所以取 0 的規則對它們沒有作用。否決：回到單純加總則 3600 s 的案例會因記帳雜訊而失敗，與模型無關 |

## 11. T8 補登記（K-480 到 K-487，原編號 K-440 到 K-447，與 T2、T3 撞號後改編，內容不變；2026-12-08，分支 `v08-t8`，在任何對照臂執行之前）

順序（計畫 T8 步驟）：(1) 機制追蹤與 (2) 反事實分析只用現有程式（`LongEpisode` 的 `trace` 與一個唯讀的幽靈世界孿生），12 次執行**沒有任何臂、沒有改任何行為**，且 `10 km 重需求 種子 2` 的 `frames_sha256` 與 `research/v08/baseline-hashes.json` 的 `long-10km-heavy-s2` 相同（追蹤是中立的）；(3) 看到追蹤之後選定對照臂，寫成 K-480 到 K-486，**本提交就是這份登記**；(4) 之後才加 `ghostFix` 選項與骨架（先關閉並證明位元相同）、才加行為、才跑任何對照臂。K-480 的兩個開關、K-482 的判準、K-483 的預算在看到任何對照臂結果之前就固定；之後只有規則修訂輪（K-423，兩個臂合計至多 2 輪，只在種子 1 到 3 上）能新增列，不覆蓋本節。`research/v08/tolerances.json` 與其鎖**未改**（本節的數字都在登記裡，不在機器可讀的容差檔）。

**第 1 輪（2026-12-08，K-487）。** g1 在樣本內 4/6，低於 K-482 的 5/6。K-482 寫明「不採用，中觀開工」，同時 K-423 允許至多 2 輪規則修訂（兩個臂合計）、只在種子 1 到 3、先寫機制證據。這一輪用掉兩輪中的 1 輪，留 1 輪給 T11 的中觀臂。證據與改動寫在 K-487；g1 的結果不刪、不覆蓋，與 g2 並列。K-482 的判準對 g2 逐字重用（同樣的 6 次、同樣的條件、同樣的閘門）。確認種子 6 到 8 在這之後才可能跑，且只對最終採用的臂跑一次。

## 12. T4 增補列（K-446 到 K-453；T4 在跑任何 SUMO 模擬之前新增，依 §0 的規則）

T4（SUMO 合成對照）需要一些輸入寫出器的慣例、一組判定與量測的定義，和水管模式的輸入。這些是**測試輸入與量測定義**，不是模型常數，沒有任何一列來自 SUMO 或 Junction 的輸出。K-433 的值一個都沒有改；只有 K-448 對 K-433 的一格（車道連接）作了取代，原因寫在該列。**寫這些列之前只跑過 `netconvert`（看 `net.xml`，沒有跑任何模擬）。** 數字容差仍只讀 `tolerances.json`（沒有為 T4 新增容差）。

| 列 | 值 | 負責 | 用在 | 出處類型 | 為何不是擬合／若否決 |
| --- | --- | --- | --- | --- | --- |
| K-446 輸入寫出器慣例 | **(a) 節點與邊：** 邊 id = 路段 id（外部來源段 `src` 也是一條邊）；節點 id `n0…` 由「路段終點與後繼起點相同、共用後繼的路段終點相同」並查集決定；座標只是形狀（邊的 `length` 屬性寫案例長度，座標對不上也不影響）；起點節點在 y 軸排開，分流的後繼在 y 軸展開；節點型 `priority`，有號誌的終點 `traffic_light`；邊 `speed` 25、`priority` 1、`numLanes` 與 `length` 照案例；netconvert 旗標 `--no-turnarounds true`。**(b) 出口邊：** 有號誌且沒有後繼的路段（S2 的 L3、S4 的 E2）後面加一條 100 m、同車道數、同邊速的邊 `snk-<路段>`（K-433），路線多走它，tlLogic 放在該路段的終點節點，`offset` 0（案例的起點都是 0；起點非 0 時寫出器拒絕，因為方向 `unavailable`）；兩個相位 `G`（`green_s + dt`）與 `r`（週期減綠），每個車道一個連結。**(c) 車輛：** 每個行程一個 `<vehicle>`，`id` 與案例的行程 id 相同，`depart` 取兩位小數，路線共用，依 `depart`、id 排序；vType `car` 依 K-433；S6 另有 vType `slow`（`maxSpeed` 15），行程 id 尾數是 5 的倍數（`overtaking.slow_every`）者用它。**(d) 輸出：** `edgeData`（60 s）、`--tripinfo-output`、`--summary-output`；`--no-step-log true`。 | T4 | T4 | **[assumption]**（寫出器的形狀選擇；全部由案例與 K-433 決定，沒有自由度可以調到結果） | 這些慣例只決定 SUMO 輸入檔長什麼樣，在看任何模擬結果之前固定。否決：換慣例只影響輸入檔的外觀 |
| K-447 SUMO 臂與開關（補 K-433） | 臂：`sumo-meso-ltm`（主要）= `--mesosim --meso-ltm` 加 K-433 的 tau、`--meso-edgelength`、`--meso-junction-control`（S2、S3、S4 true，其餘 false）、`--meso-overtaking false`；`sumo-meso` = **同一組開關只把 `--meso-ltm` 關掉**（報告臂；Eissfeldt 佇列對 tau 的語意不同，K-412）；`sumo-meso-ltm-overtaking` = 主要臂加 `--meso-overtaking true`，**只有 S6**（報告）；`sumo-micro`（S1 到 S5，報告）= 不加 `--mesosim`，行程多設 `departLane="best" departSpeed="max"`（K-433 的「不設」只對中觀臂；微觀以預設的 depart 速度 0 插入 0.9 veh/s 以上的流量會讓插入本身成為瓶頸），其餘同。`--step-length` 0.01、`--time-to-teleport -1`、`--seed 1`、`--begin 0`、`--end 3600` 照 K-433。**若微觀臂在 0.01 s 步長下一個案例超過 600 s 牆鐘，在跑正式比較之前再補一列把微觀臂的步長改成 0.1 s**（速度理由，與任何指標無關；微觀臂只報告）。 | T4 | T4 | 公開文件（Meso 頁「LTM」「Junction Model」「Lateral Model」；`sumo --help`）；`departLane`、`departSpeed` 的微觀預設與意義取自 Definition_of_Vehicles 文件；其餘 **[assumption]**（臂的組合） | 不是校準：沒有看過任何 SUMO 輸出。否決：要別的微觀 depart 設定只影響報告臂 |
| K-448 車道連接（取代 K-433 的「netconvert 自動」一格） | 每條路段的每條車道連到每個後繼的每條車道（全對全）；出口邊與其路段同車道數，**逐車道一對一**（所以號誌每車道一個連結）；以 `--connection-files` 給 netconvert；回讀檢查：每個後繼對有連接、兩側每條車道都被用到、沒有路段對以外的連接（內部路口車道不算）。 | T4 | T4 | **[assumption]**。原因（只看 `net.xml`，沒有模擬）：netconvert 自動連接讓 S1 的 A4 車道 0 沒有任何連接（只有車道 1 到 B）、S4 的 D 被拆成「車道 0 只通 E1、車道 1 只通 E2」、S5 的 T1 車道 0 沒有連接。這三個都使 SUMO 輸入**不是案例**（案例是「一個佇列由所有車道共用，分流在佇列末端」），也使中觀的 multi-queue 把 D 的末段依車道拆成兩個佇列。全對全使輸入等於案例的描述 | 這個決定由 `net.xml` 的結構做出，在任何模擬之前；兩種連接都不會用來挑結果。否決：回到自動連接，S1、S4、S5 的 SUMO 輸入就不是案例，結果只能解釋成「路網不同」 |
| K-449 比較與判定的定義 | **配對：** 判定只有 `cpp-ltm` 對 `sumo-meso-ltm` 的 S1 到 S5；其餘配對（Junction 各臂對各 SUMO 臂）列出同樣的數字，不給判決，S6 全部不給判決（K-412）。**序列：** 比較的路段 = 案例的非外部路段（不含 `src` 與 `snk-*`）；SUMO 密度 = `edgeData` 的 `density` 除以車道數，`laneDensity` 交叉列報；兩邊都用 60 s 格、300 s 聚合、`research/meso-metrics.mjs` 的 `compareRuns`（密度 MAE/k_j、起始與消散時刻差取各路段最大、未配對路段數）。**行程：** 完成 = 有離開時刻；SUMO 離開時刻 = `arrival` 減 K-433 的出口邊自由行駛 4 s（路線以 `snk-*` 結束時）；請求時刻 = `depart − departDelay`。`完成車數差` = \|完成數 Junction − 完成數 SUMO\| / 請求數；`旅行時間相對差` = \|平均 Junction − 平均 SUMO\| / 平均 SUMO（各臂對自己完成的行程取平均）。**判決：** 非空過先判（K-411：兩臂在 60 s 格上都有某段的平均占用量 > `non_vacuous.occupancy_over_kc_lanes` · k_c · 長度 · 車道數），不成立 = 「無鑑別力」，不算通過；其次六項（密度、起始、消散、未配對、完成數、旅行時間）都在 `sumo_meso_ltm` 的界內才是「通過」，否則「失敗」。判定程式只讀 `tolerances.json`。 | T4 | T4 | K-411、K-433；`compareRuns` repo 既有（`research/meso-metrics.mjs`）；完成數與旅行時間的分母取法 **[assumption]** | 定義固定，不因結果改；判定函式有失敗與通過的測試向量（K-438）。否決：換分母屬規則修訂 |
| K-450 放行率報告（不判） | 對每個案例各取一組「壅塞路段」：S1 A4、S2 L3、S3 P1 與 P2（兩者相加）、S4 E2、S5 T1；放行率 = 這些路段在**自己的 60 s 格平均密度 > k_c 的各格**內離開數（SUMO 用 `left` 加 `arrived`）之和 ÷（格數 × 60 s）；對照基準 = S1 C、S2 C × 45/90、S3 C、S4 C × 30/90、S5 2C（K-433、K-432）。兩邊（SUMO 與 Junction）各報一個數字與對基準的相對差，**只報告，不修正任何東西**（K-433 的對映規則） | T4 | T4 | **[assumption]**（只報告） | 沒有容差，不是判準 |
| K-451 負對照 | 臂：`cpp-ltm-holes-off`（`--holes off`，S1 一個案例）與 `js-fifo`（舊 `MesoNetwork`，`runMesoCase(…, { model: "fifo" })`，凡是可表達的案例都跑並列報，判決只看 S1）；各自對 `sumo-meso-ltm` 的 S1 用 K-449 同一套判定。**K-411 有鑑別力 = 兩個負對照都判「失敗」，且 S1 的 `cpp-ltm` 與 `sumo-meso-ltm` 都有壅塞（非空過）**；任一個負對照「通過」或 S1 無鑑別力，報告 K-411 不具鑑別力。dt 與 `cpp-ltm` 相同（0.01） | T4 | T4 | 計畫 T4 與 Review Focus 3 | 負對照的目的就是證明判定會失敗。否決：沒有負對照，K-411 通過的意義不明 |
| K-452 水管模式的輸入 | 每個案例 S1 到 S5 的每個臂各跑一次**縮短版**：案例 `duration_s` 600、SUMO `--end 600`（請求時刻晚於 600 s 的行程不放）；檢查：每個臂跑得完、`netconvert` 回讀通過、行程 id 不重複且都是請求過的、**請求數 = 抵達數 + 執行中 + 等待插入 + 尚未載入**（SUMO 的 `--summary-output` 最後一列：`running`、`waiting`、`loaded`；`ended` 必須等於 `tripinfo` 的筆數，因為沒有傳送）；Junction 臂的守恆由 CLI 的帳本（`conservation_violations` = 0）與 JS 的 `runMesoCase` 守恆。水管階段**不印、不存任何指標值**（密度、旅行時間、完成數、放行率） | T4 | `research/v08/meso-vs-sumo.test.mjs` | **[assumption]**（水管的輸入；600 s 只是為了短，且已含號誌與壅塞的開始） | 縮短只影響水管是否跑得完，與正式比較的判決無關。否決：水管用全長只是更慢 |
| K-453 S6 的臂 | `cpp-ltm`（全部 25 m/s，T2 的基線）、`cpp-ltm-speeds-fifo`（行程帶 `desired_mps`，超車關）、`cpp-ltm-overtaking`（行程帶 `desired_mps`，O1 與 O2 `overtaking` 為真，K-444 的 S6 建法）；SUMO：`sumo-meso-ltm`（兩種 vType，超車關）、`sumo-meso-ltm-overtaking`（`--meso-overtaking true`）、`sumo-meso`（兩種 vType）。全部只報告；列出每個 Junction 臂對每個 SUMO 臂的 K-449 數字，不給判決 | T4 | T4 | K-412、K-430、K-444 | 加 `cpp-ltm-speeds-fifo` 是為了讓「速度」與「超車」兩個因素分開看，不是為了挑臂。否決：少一個報告臂 |

## 13. 規則修訂輪 2（K-490 到 K-494；2026-12-09，分支 `ghost-r2`，從 `v08` 的 `4aed84d8` 切出；在任何追蹤、任何臂執行之前）

來源：使用者 2026-12-09 的決定「照建議，另列確認種子再修一輪」，由控制者登記下列輸入。**本節的 K-490 到 K-493 在任何執行之前提交，之後不改**；g3 的定義（K-494）在讀完追蹤之後、跑任何 g3 之前另列新列（依 §0 只新增列、不覆蓋）。`research/v08/tolerances.json` 與其鎖**不改**（本節的數字在登記裡，不在機器可讀的容差檔）。

| 列 | 值 | 負責 | 用在 | 出處類型 | 為何不是擬合／若否決 |
| --- | --- | --- | --- | --- | --- |
| **K-490 新確認種子** | dev 種子 **101、102、103**（`port/suite/splits.json`：dev 範圍 1 到 1000）。控制者挑選：沒有任何長程執行用過它們（紀錄只有種子 1 到 8：樣本內 1 到 3、B-CAP 1 到 5、第一次確認 6 到 8）。test 種子（≥ 1000001）任何代理、任何任務不得跑 | 控制者 | 本輪確認 | repo 既有值：`port/suite/splits.json`；選 101 到 103 **[assumption]**（數字的選擇） | 挑選時沒有看過這三個種子的任何輸出。否決：改用 6 到 8 則是第二次使用同一批確認種子（K-429 已用完） |
| **K-491 規則修訂輪 2（K-423 的最後一輪）** | 兩個臂合計 2 輪中的第 2 輪，也是**最後一輪**。**只在種子 1 到 3 上開發**（含追蹤與樣本內執行）。確認只跑**一次**，且在 g3 **凍結之後**：凍結 = 提交，**提交雜湊在確認執行之前記下**；看到確認結果之後**不再有任何改動**（程式、規則、容差、種子、判準皆然）。腳本以 `--confirm-r2` 加一個寫著凍結提交雜湊的檔案才放行種子 101 到 103，否則拒絕；種子 ≥ 1000001 永遠拒絕 | 控制者 | 本輪 | 登記 K-423 的上限；使用者 2026-12-09 的決定 | 規則先於結果。否決：修訂後再修訂等於用確認種子調參數（D17） |
| **K-492 判準（沿用 K-421、K-482，不改）** | 重需求 1,200 veh/h/lane、規劃器 B-RULE、10 km 與 100 km。**樣本內**（種子 1 到 3，共 6 次）：`valid` ≥ 5/6 **且** `valid_strict` ≥ 5/6，**且** L1、L2、L3、L5 全 pass（L1 ≥ 50 倍即時；L3 以第二個新程序的 `stream_sha256` 相等；L4 只在 500 km 評，不跑）。**確認**（種子 101 到 103，共 6 次，只跑一次）：`valid_strict` ≥ 5/6。**判決寫成「樣本內 x/6、確認 y/6」**；兩者都達標才算達標。確認結果不回頭改任何規則 | 控制者 | 本輪 | repo 既有值：K-421、K-482、K-71（5/6） | 判準在跑之前寫下，不因結果改 |
| **K-493 反事實基線（確認種子，各跑一次）** | 同樣的確認種子與設定（B-RULE、重需求、10 km 與 100 km、種子 101 到 103）另跑：(a) `ghostFix` **缺席**（v0.7／v0.8 預設行為，反事實基線）一次；(b) **g2** 一次。與 g3 並列，只用來把新臂和同一批種子上的基線比較，**不入判決、不改任何東西**。三個臂合計對種子 101 到 103 各跑 6 次（共 18 次執行，各有第二個新程序做 L3 時另計）；每次一次重工作鎖與 `thermal-run 12 82` | 控制者 | 本輪 | 只報告（仿 T8 多跑的缺席對照，這次先登記） | 這次對照先寫進登記，不像第一次是事後多跑的 |

**K-494（g3 的臂名與定義）尚未寫。** 順序：先登記本節（本提交）；再用現有探針追蹤種子 1 到 3（`research/v08/coupling-probe.mjs`，g2 臂；無改動）；讀完追蹤，把**機制證據**與 **g3 的完整定義**寫成 K-494（新列，在跑任何 g3 之前提交）。候選機制只有控制者已列出的兩個，**沒有追蹤證據就不實作其他機制**：(M-a) 新進場的自由幽靈，進場速度取同車道最近的前方幽靈的速度（避免它以 27.78 m/s 進場，卻在幽靈世界裡已被 25 m/s 車隊綁住）；(M-b) 被延後的候選沿自己的軌跡走，不隨視窗移動、也不被強制放入。新常數只能是規格值、repo 既有值（附 `檔:行`）、引用的免費文獻或 **[assumption]**，不擬合。

**K-494 的證據與定義（2026-12-09；讀完追蹤之後、跑任何 g3 之前新增；§13 的 K-490 到 K-493 不改）。**

**證據。** 用現有探針 `research/v08/coupling-probe.mjs --arm g2`（沒有改程式）追蹤 g2 在 B-RULE 重需求、10 km 與 100 km、種子 1 到 3 的 6 次，紀錄在 `research/v08/coupling-probe-results/ghostfix-r2/`（`reconcile` 全為空；`frames` 與 T8 的 g2 紀錄一致處以強制入場數核對：6 次的強制入場 0、0、2、0、0、0）。6 次中 5 次有效，**唯一無效的是 10 km 種子 3（強制入場 2，兩筆都是前緣）**：

| 事件 | 觀察 | 機制 |
| --- | --- | --- |
| 10 km 種子 3 第 73 刻，`ghost-through-2-car-99` 被強制放入（延後 50 刻，前車間距 12.8 m < 1.7 + 25 × 1.0 = 26.7 m） | 候選被 g2 的「保留釘位偏移」釘在 1,684.94 m，它**自己的幽靈**在第 73 刻的位置是 1,671.05 m（用唯讀孿生量，同車道前車 `heavy_vehicle-12` 的幽靈在 1,708.29 m，兩者隔 37.2 m）：**釘位比自己的幽靈位置前 13.9 m**，貼向真前車（1,705.79 m，25 m/s）。原因：釘位隨視窗前緣走（自車速度），幽靈走自己的速度（25 m/s，被前車綁住）；5 s 內累積誤差 | **M-b**：被延後的前緣候選沒有走自己的軌跡 |
| 10 km 種子 3 第 208 刻，`ghost-through-1-car-96` 被強制放入（後車間距 1.56 m，真後車 `car-97` 速度 27.78 m/s） | `car-97` 是第 23 刻的前緣進場，進場時它的幽靈速度 27.78 m/s（自由），但**同車道最近的前方幽靈 `car-96` 當時是 25.00 m/s，在前方 43.5 m**（被更前的大型車綁住）。`car-97` 的幽靈在第 208 刻已被綁在 25 m/s（2,063.02 m），真車以 27.78 m/s 自由行駛，在 2,104.82 m：**比自己的幽靈前 41.8 m**，然後 `car-96` 被前緣掃進來時貼在它前面 | **M-a**：新進場的自由幽靈進場速度沒有取同車道最近前方幽靈的速度 |
| 10 km 種子 1 第 416 刻（有效，未強制，延後 38 刻） | 前緣候選 25 m/s，真後車是開場那批的 `prefill` 車，期望速度 27.78 m/s，後車間距 77.9 m。**只是接近失敗，沒有反事實證據**（探針判「需要真車回饋」）；推測是同一個 M-a（開場車的幽靈在開場時自由，但前方幽靈 25 m/s）| 未證實，不單獨當作證據 |
| 100 km 種子 3 第 846 刻（有效，延後 41 刻） | **後緣**候選，前車 27.78 m/s，間距 29.6 m（門檻 29.48 m）。沒有失敗 | 後緣，沒有失敗證據，**不處理** |

**g3 的定義。** 版本值 `"g3"`；選項 `ghostFix = { version: "g3", opening_cap, front_lookahead, ahead_cap, own_trajectory }`，四個布林各自獨立；登記的臂 `g3` **四個都開**。`opening_cap`、`front_lookahead` 與保留釘位偏移（K-480、K-487）**逐字照 g2**。`ahead_cap`、`own_trajectory` 只有版本 `"g3"` 才接受（g1、g2 傳這兩個鍵會被拒絕，所以 g1、g2 的行為不可能改變）。兩個新開關都關時，g3 與 g2 的輸出位元組相同。

1. **`ahead_cap`（M-a）。** 範圍：開場那批真車（`build.schedule` 的預填到達，自車除外）與**前緣進場**（`entered_from = front`，含延伸帶）；**後緣與內部進場不變**。這些車的 `desired_mps` 在 g2 的值之外再取 `min(…, ahead_speed_mps)`，`ahead_speed_mps` = 同一幽靈車道裡**緊鄰前方的那一輛幽靈**（合併順序中的前一輛）在進場那一刻（開場車：開場刻 E；前緣進場：該 tick 的 t1）的合併速度（`LaneMerge.positionAt` 的速度）；前方沒有幽靈（該車道第一輛）時沒有上限。進場速度（`entry_speed_mps`）與入場許可檢查用的速度不變。理由：幽靈車道不會超車，且合併規則下被綁住的幽靈不會再加速（慢一級的線一旦在下面就永遠在下面），所以「最近前方幽靈的速度」是這輛幽靈之後一定會被降到的速度上界；這是 W-12（K-70，前緣進場取幽靈速度）與 K-480 `opening_cap`（開場車取幽靈速度）的同一個規則再往前一步（K-486 的速度反事實已用同樣的定義）。**沒有新數字。** 限制（與 W-12 相同）：被限速的車在車隊解散後不會加速。
2. **`own_trajectory`（M-b）。** 範圍：延後的**前緣**候選（`entered_from = front`）；後緣候選仍照 v0.5 釘在後緣。每個後續 tick，候選被放在它自己的幽靈**在該 tick t1 的位置與合併速度**（`ghostField` 的唯讀存取器，不改任何幽靈狀態），不再釘在延伸前緣（g2 的 `pin_offset_m` 在 `own_trajectory` 開時不使用）。若它的幽靈位置已超過延伸前緣（`gate.front`）、或車身前端超過路尾，候選**離開真車能存在的區帶**（與核心的退休邊界同一條線：`front + margin_m`），從延後清單移除、計入 `ghost_fix.own_dropped`，**不強制放入、不送核心**（它等同一輛前緣沒被掃到的幽靈）。入場許可 `admit()`、5 s 的強制放入規則（`DEFER_MAX_S`）與有效性定義（`forced < 1`）**全部不變**：自己的軌跡上仍擋滿 5 s 就是強制入場，照舊判無效。
3. **存取器。** `port/long/ghost.mjs` 加：列多一個欄位 `merge_index`（只在合併模式、只是位置索引）與 `ahead_speed_mps`；欄位物件多兩個唯讀方法 `positionOf(lane_id, merge_index, tick)` 與 `aheadSpeedOf(lane_id, merge_index, tick)`。**不改任何既有欄位、claim 邏輯、順序**；缺席 `ghostFix` 時沒有任何路徑讀它們，位元相同由 `baseline-hashes --long --check` 與測試證明。
4. **計數。** `ghost_fix` 區塊（只有選項存在時才有）加 `ahead_capped_cars`（被 `ahead_cap` 真的降速的車數，含開場車）與 `own_dropped`；`opening_capped_cars`、`lookahead_entries` 照舊。

**新常數：無。** 全部是既有規則的延伸（`HEADWAY_S`、`DEFER_MAX_S`、`margin_m`、W-12、K-480、K-487）。**[assumption]（都不是數字）：** (a) `ahead_cap` 與 `own_trajectory` 只用在前緣側（前緣進場、開場車；後緣不處理），依據是兩筆失敗都在前緣側、後緣沒有失敗證據；(b) 離開區帶的候選直接移除而不強制放入（等於它沒被掃到）；(c) 「緊鄰前方一輛」而不是「前方最慢一輛」（照控制者的候選定義）。**不改：** `tolerances.json` 與其鎖、`admit()`、`window.mjs`、有效性定義、`port/suite/long-freeway/*`、`native/`。

**執行規則（K-491、K-492 的解讀，先寫下）：** (1) 樣本內 6 次（g3，B-RULE 重需求，10 km 與 100 km，種子 1 到 3，每次兩個新程序）只跑一次，不因結果改 g3。(2) **樣本內未達 K-492（`valid` 或 `valid_strict` < 5/6，或 L1、L2、L3、L5 任一不 pass）時，g3 不凍結、不採用，種子 101 到 103 的三個臂（g3、g2、缺席）都不跑**（沿用 K-482「確認只對採用的臂跑」；這三個種子留給之後使用）。(3) 達標則凍結：提交、記下雜湊，再依 K-493 一次跑完 18 次。(4) 凍結提交之後、確認之前，只許改文件，不許改 `port/`、`research/`、`native/` 的任何檔。

**K-495（K-494 的補列，2026-12-09；寫在跑任何 g3 之前，K-494 的文字不改）。** 第一次跑 g3 的單元測試（10 km 種子 3，**不是 K-492 的樣本內執行**）時，核心拒絕了一輛被 `ahead_cap` 降速的車：`Invalid entry speed for ghost-through-1-car-97`（`native/core/world/world.cpp:3797`、`scenario.cpp:2637`：進場速度必須 ≤ 期望速度）。K-494 寫的「進場速度不變」因此不可行：這正是 W-12（K-70）把期望速度取成幽靈速度的原因（進場速度本來就是幽靈速度）。**補充規則：** `ahead_cap` 降低一輛車的 `desired_mps` 時，**同一輛車的 `entry_speed_mps` 也取 `min(entry_speed_mps, desired_mps)`**（也就是「進場速度取緊鄰前方幽靈的速度」，與控制者的候選定義一致）；沒有被 `ahead_cap` 降速的車一個位元都不變。入場許可 `admit()` 檢查用的候選速度仍是幽靈自己的速度（不改，偏保守）。開場車：被降速的車同樣降低 `entry_speed_mps`；預填的位置照舊由 `prefill()` 以幽靈速度推算（不改，也無法在不改 `port/suite/long-freeway` 與 `ghost.mjs` 的 `prefill()` 的前提下重算），所以被降速的開場車在第 E 刻最多落後它的幽靈位置 `(幽靈速度 − 前方速度) × (E − 進場刻) × dt`（≤ 2.78 m/s × 2.2 s ≈ 6 m）；這是已知的近似，**報告在 `ghost_fix` 計數旁，不調**。這一列是實作限制引起的補充，沒有新常數。

**K-496（凍結記錄，2026-12-09，在任何確認執行之前）。** g3 樣本內（K-492）：`valid` 5/6、`valid_strict` 5/6、L1、L2、L3、L5 六次全 pass，最低即時倍率 159（10 km 種子 3）；唯一無效的仍是 10 km 種子 3（強制入場 1，前緣）。依 K-494 執行規則 (3) **凍結**：凍結提交 `fe0549da25d718e75f0192bfbffbcc581410aa65`（含 `port/long/long-episode.mjs`、`port/long/ghost.mjs`、`research/v08/longghostfix-run.mjs`、`seed-guard-r2.mjs`、`longghostfix-report.mjs`、探針臂 `g3` 與樣本內紀錄 `research/v08/longghostfix-results/g3/`）；凍結檔 `research/v08/ghost-r2-freeze.json` 記下同一個雜湊。**此後 `port/`、`research/`、`native/` 不改**（確認紀錄寫在 `research/v08/ghost-r2-results/`，腳本在 `--confirm-r2` 時用 `git diff` 檢查這一點）；確認（K-493）一次跑完：g3、g2、缺席各 6 次（種子 101 到 103、10 km 與 100 km），每次兩個新程序。

**K-497（結果記錄，2026-12-09，確認執行之後；不改 K-490 到 K-496）。** 依 K-492 判準：g3 **樣本內 5/6（`valid`）、5/6（`valid_strict`）、L1、L2、L3、L5 全 pass；確認（種子 101 到 103，一次）`valid_strict` 3/6**，未達 ≥ 5/6，判決「樣本內 5/6、確認 3/6」，**g3 不採用為預設**。K-493 的對照：同一批種子 g2 3/6、`ghostFix` 缺席 2/6（各一次）。確認之後沒有改任何東西；K-423 的兩輪規則修訂用完。事後追蹤（只是文件）見 `docs/superpowers/research/2026-12-09-v08-ghost-r2.md` 第 5 節：剩下的前緣強制入場是入場許可門檻上的浮點取整邊界（差 10⁻¹² m 量級），不是真的間距不足；沒有處理。結果紀錄：`research/v08/longghostfix-results/g3/`（樣本內）、`research/v08/ghost-r2-results/{g3,g2,none}/`（確認）。
