# v0.9 任務 5：AMIT 的 C++ 評分線與 JS 對照

日期：2026-12-09。分支 `v09-t5`（從 `v09` 的 `ddbce5bf` 切出）。計畫：`docs/superpowers/plans/2026-12-09-v09-field-calibration.md` 任務 5。這份文件只描述差異，沒有調整任何東西，沒有改任何 `native/` 檔案。

## 摘要

- **K-524 觸發。** 六個開發與校準片段（A02-01、A02-02、A02-03、A03-01、A03-02、A03-03）的 C++ 出口流量都比 JS 少 37% 到 53%，遠超過停下門檻 7.5%（G4 流量門檻 15% 的一半，K-524）。依規則停下回報，不繼續擬合。
- **原因已找到（用執行驗證，不是只讀程式）：** G15 的 AMIT 包的 `through` 移動帶 `allow_concurrent_followers: true`（`research/amit-calibration.mjs:246`），JS 世界讀它（`research/corridor-controls.mjs:227`），讓同一個受號誌控制的移動內可以同時有多台車；C++ 核心沒有這條規則（`grep` 整個 `native/core` 沒有讀它的程式，清單 `2026-12-09-g27-cpp-rule-inventory.md` 把 C-106 列為「待簽核、未移植」），**接受這個鍵但忽略它**，所以一次只放一台車進移動。
- **對照實驗：** 把包裡每個移動的 `allow_concurrent_followers` 改成 `false`（衍生副本，原包不動）後，JS 和 C++ 在六個片段上的結果**完全相同**：每個週期的越線時刻（差 < 1e-9 s）、每台車的入出時刻、出口窗口、入場時刻、`pending`、碰撞、安全煞車、全部 15 個指標值，只剩 `frames_sha256`（編碼不同）與 `binding` 欄（C++ 不回報，記為 null）不同。也就是說，除了這個鍵之外，C++ 評分線與 JS 沒有任何可見差異。
- 沒有更動 `world.cpp`、`scenario.cpp`（T2 負責）。要讓 C++ 的結果等於 JS 的預設包，需要把 C-106 移植進核心（目前待簽核），這是控制者的決定；T7 在這之前量到的 C++ 基準，是「關閉同時追隨」的值，不等於 G15 的 JS 基準。

## 方法

評分線：`parity/amit-run-cpp.mjs` 的 `junctionCppRun(packageManifestPath, options)`。

- 與 `junctionRun`（`parity/amit-run.mjs`）相同的部分：鎖定的規程、包的身分與台帳閘門（`packageIdentity`：留出與外部檢查片段在跑任何東西之前就被拒絕）、通道分帶、起動規則、所有觀測器（有向線、佇列、運動、足跡碰撞）、`assembleRun`、`behaviour_legacy: "pre-g27"`（R20）。為此在 `parity/amit-run.mjs` 把九個原本私有的輔助函式加上 `export`（`packageIdentity`、`modelStartOptions`、`channelsFor`、`applyClosedLoop`、`monitoringLines`、`cohortOf`、`byRequest`、`fieldEntry`、`assembleRun`），行為與輸出不變（`parity/amit-run.test.mjs` 32 個測試：31 通過、1 略過〔SUMO〕、0 失敗）。
- 不同的部分（都在介面層，不改核心）：
  1. 核心讀的是包目錄，所以每次執行寫一份衍生副本：包的其他檔案原樣複製，`manifest.json` 的 `closed_loop` 套用變體覆寫、`behaviour_legacy: "pre-g27"`、拿掉 `study`（核心的鍵清單不認它；觀測器從 JS 端的副本讀）、拿掉數值為 0 的 `signal_stop_setback_m`（0 與沒有相同，`research/corridor-stop-setback.mjs` 的 `compileBase`，所以不改任何位元）。其他核心不支援的鍵由核心自己拒絕，錯誤訊息指名該鍵；`queue_start_response` 非空一律拒絕（核心沒有它，否則會靜默變成 R0）。
  2. 幀只在第一張與每 600 tick 帶完整號誌，其餘是 `signals_delta`；評分線每 tick 重建完整號誌（有向線觀測器要用號誌狀態判斷越線時是否為綠燈）。
  3. `admissions`：`request_s`、`spawn_s` 來自 `spawn` 事件，`admitted_mps` 取入場那一 tick 該車的速度，`binding` 為 null（核心不回報），`requested_mps` 取到達的 `entry_speed_mps`。
  4. `frames_sha256` 是 CLI 標準輸出的雜湊，不是 JS 幀 JSON 的雜湊，兩者不可互比；同一份包在 C++ 兩次執行的雜湊相同（單元測試）。
- 設定：E3 的 R0，由 `parity/experiment.mjs` 的 `loadExperiment("E3")`、`experimentOutcomes`、`junctionVariantSpec` 算出，不是手寫：`following: "leader-braking-v1"`、`admission: "demand-speed-adaptive-v1"`、`signal_stop_setback_m: 0`、`queue_start_response: null`。R0 沒有任何隨機特徵，所以 K-500 的種子 42 對這次執行沒有作用（`seed: null`）。
- 資料：A02-01..03（`development`）與 A03-01..03（`calibration`），只經 `node parity/cli.mjs package`（台帳閘門與雜湊檢查）與 `node parity/cli.mjs field`；場資料指標用 `readLockedFieldRun` 對 `protocol.inputs.field_runs` 的鎖定雜湊檢查通過。沒有碰任何留出或受污染的片段。
- 二進位：`junction_core_cli` sha256 `d767e4aa37962c64e53789af3404e232778acf549971dc913aaae9fcd3815e20`（v0.9 T0 基準的同一個建置）。另用 `.junction-env/native-core` 裡安裝的建置（sha256 `6677a989…`）跑了一次，結果的所有數值與計數相同。
- 腳本：`research/v09/cpp-vs-js-field.mjs`，輸出 JSON（不提交，放在 `.verification/`）與表。

## 出口流量（K-524 判準）

每個片段四個執行：JS 預設包、C++ 預設包、JS 對照、C++ 對照。「出站」是 `trips` 中 `exit_s` 非空的車數；「與 JS 相對差」的基準是同一組的 JS（預設對預設、對照對對照）。

| 片段 | 引擎 | 出站車數（exit_s 非空） | 進場車數 | 未入場（結束時） | 安全煞車 | 模型碰撞 | 與 JS 出口流量相對差 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A02-01 | JS（預設包） | 330 | 332 | 0 | 141 | 0 | — |
| A02-01 | C++（預設包） | 172 | 176 | 156 | 0 | 0 | -47.9% |
| A02-01 | JS（對照：關閉同時追隨） | 172 | 176 | 156 | 0 | 0 | — |
| A02-01 | C++（對照：關閉同時追隨） | 172 | 176 | 156 | 0 | 0 | +0.0% |
| A02-02 | JS（預設包） | 370 | 374 | 4 | 184 | 0 | — |
| A02-02 | C++（預設包） | 193 | 197 | 181 | 0 | 0 | -47.8% |
| A02-02 | JS（對照：關閉同時追隨） | 193 | 197 | 181 | 0 | 0 | — |
| A02-02 | C++（對照：關閉同時追隨） | 193 | 197 | 181 | 0 | 0 | +0.0% |
| A02-03 | JS（預設包） | 367 | 368 | 0 | 197 | 0 | — |
| A02-03 | C++（預設包） | 172 | 175 | 193 | 0 | 0 | -53.1% |
| A02-03 | JS（對照：關閉同時追隨） | 172 | 175 | 193 | 0 | 0 | — |
| A02-03 | C++（對照：關閉同時追隨） | 172 | 175 | 193 | 0 | 0 | +0.0% |
| A03-01 | JS（預設包） | 132 | 132 | 0 | 43 | 0 | — |
| A03-01 | C++（預設包） | 83 | 87 | 45 | 0 | 0 | -37.1% |
| A03-01 | JS（對照：關閉同時追隨） | 83 | 87 | 45 | 0 | 0 | — |
| A03-01 | C++（對照：關閉同時追隨） | 83 | 87 | 45 | 0 | 0 | +0.0% |
| A03-02 | JS（預設包） | 119 | 119 | 0 | 38 | 0 | — |
| A03-02 | C++（預設包） | 66 | 71 | 48 | 0 | 0 | -44.5% |
| A03-02 | JS（對照：關閉同時追隨） | 66 | 71 | 48 | 0 | 0 | — |
| A03-02 | C++（對照：關閉同時追隨） | 66 | 71 | 48 | 0 | 0 | +0.0% |
| A03-03 | JS（預設包） | 139 | 139 | 0 | 46 | 0 | — |
| A03-03 | C++（預設包） | 79 | 82 | 57 | 0 | 0 | -43.2% |
| A03-03 | JS（對照：關閉同時追隨） | 79 | 82 | 57 | 0 | 0 | — |
| A03-03 | C++（對照：關閉同時追隨） | 79 | 82 | 57 | 0 | 0 | +0.0% |

K-524 的判準取出站車數：預設包六個片段的相對差是 −47.9%、−47.8%、−53.1%、−37.1%、−44.5%、−43.2%，全部超過 7.5%。對照組六個片段全是 0.0%。

另一個副作用：JS 預設包的 `safety_brakes`（pre-g27 的 `safety_brake` 事件）是 38 到 197，對照組與 C++ 都是 0，所以這些安全煞車來自同時追隨的運作（多台車同時在移動內）。

## 指標對照（JS 與 C++，預設包；對場資料的誤差）

數值是 `parity/amit-metrics.mjs` 的 `METRICS.<name>.error`（該片段所有區塊，對鎖定的場資料執行檔）；`null` 表示一邊沒有可用區塊。對照組的 JS 與 C++ 在每個格子都相同，且等於 C++ 預設包那一欄（因為 C++ 預設包等於對照組），所以不再另列。

### A02-01 與 A03-01（計畫要求的兩個片段）

| 指標 | A02-01 JS | A02-01 C++ | A03-01 JS | A03-01 C++ |
| --- | ---: | ---: | ---: | ---: |
| `headway_w1_s` | 0.7487 | 3.1443 | 0.5924 | 4.2432 |
| `sub_half_second_share` | 0.1408 | 0.1408 | 0.1616 | 0.1616 |
| `lead_mae_s` | 1.7443 | 1.7443 | 3.8779 | 3.8779 |
| `exit_flow_wape_car` | 0.1875 | 0.4219 | 0.0976 | 0.3415 |
| `exit_flow_wape_motorcycle` | 0.1795 | 0.5897 | 0.0220 | 0.7253 |
| `travel_time_mae_s` | 4.0149 | 19.4451 | 8.8599 | 34.2925 |
| `headway_w1_per_channel_s` | 1.9195 | 3.8689 | 0.5924 | 4.2432 |
| `sub_half_second_share_per_channel` | 0.0935 | 0.0935 | 0.1616 | 0.1616 |
| `headway_median_abs_diff_s` | 0.3462 | 3.4217 | 0.5647 | 4.1150 |
| `stop_distance_w1_m` | 0.9386 | 0.9386 | 3.6440 | 3.6440 |
| `green_to_move_w1_s` | 0.7700 | null | 2.5526 | null |
| `entry_headway_w1_s` | 0.7601 | 2.9339 | 1.0461 | 3.9045 |
| `delayed_admission_share` | 0.8464 | 0.9970 | 0.7348 | 0.9848 |
| `admission_delay_median_s` | 3.0531 | 230.0801 | 0.1001 | 132.3323 |
| `entry_speed_mae_mps` | 8.1974 | 10.6532 | 5.7239 | 9.5237 |

### A02-02 與 A02-03

| 指標 | A02-02 JS | A02-02 C++ | A02-03 JS | A02-03 C++ |
| --- | ---: | ---: | ---: | ---: |
| `headway_w1_s` | 0.8984 | 2.9916 | 0.8656 | 3.3701 |
| `sub_half_second_share` | 0.1136 | 0.1136 | 0.1869 | 0.1869 |
| `lead_mae_s` | 2.2669 | 2.2669 | 1.4349 | 1.4349 |
| `exit_flow_wape_car` | 0.0628 | 0.5654 | 0.1955 | 0.4972 |
| `exit_flow_wape_motorcycle` | 0.0513 | 0.4359 | 0.1559 | 0.6989 |
| `travel_time_mae_s` | 5.1538 | 20.9076 | 6.2852 | 21.9785 |
| `headway_w1_per_channel_s` | 2.3287 | 3.9842 | 2.2036 | 3.7152 |
| `sub_half_second_share_per_channel` | 0.0806 | 0.0806 | 0.0854 | 0.0854 |
| `headway_median_abs_diff_s` | 0.5542 | 3.0045 | 0.5554 | 3.7364 |
| `stop_distance_w1_m` | 1.1165 | 1.1165 | 0.6491 | 0.6491 |
| `green_to_move_w1_s` | 0.9454 | null | 0.6083 | null |
| `entry_headway_w1_s` | 0.6703 | 2.7309 | 0.8902 | 3.3719 |
| `delayed_admission_share` | 0.8333 | 0.9947 | 0.9022 | 0.9973 |
| `admission_delay_median_s` | 0.9009 | 254.1542 | 3.5035 | 364.8649 |
| `entry_speed_mae_mps` | 6.9275 | 10.4442 | 9.0700 | 11.0300 |

### A03-02 與 A03-03

| 指標 | A03-02 JS | A03-02 C++ | A03-03 JS | A03-03 C++ |
| --- | ---: | ---: | ---: | ---: |
| `headway_w1_s` | 0.4160 | 4.4180 | 0.6351 | 4.0387 |
| `sub_half_second_share` | 0.0753 | 0.0753 | 0.1048 | 0.1048 |
| `lead_mae_s` | 4.6838 | 4.6838 | 3.4950 | 3.4950 |
| `exit_flow_wape_car` | 0.0513 | 0.4359 | 0.1667 | 0.6875 |
| `exit_flow_wape_motorcycle` | 0.1875 | 0.5312 | 0.1026 | 0.4615 |
| `travel_time_mae_s` | 7.5157 | 32.2770 | 7.0350 | 32.5101 |
| `headway_w1_per_channel_s` | 0.4160 | 4.4180 | 0.6351 | 4.0387 |
| `sub_half_second_share_per_channel` | 0.0753 | 0.0753 | 0.1048 | 0.1048 |
| `headway_median_abs_diff_s` | 0.0627 | 4.0405 | 0.1687 | 3.7220 |
| `stop_distance_w1_m` | 6.1338 | 6.1338 | 2.6846 | 2.6846 |
| `green_to_move_w1_s` | 2.7027 | 3.4535 | 2.0465 | 2.0020 |
| `entry_headway_w1_s` | 0.5829 | 3.6639 | 0.6223 | 3.3141 |
| `delayed_admission_share` | 0.6639 | 0.9748 | 0.6763 | 0.9928 |
| `admission_delay_median_s` | 0.1001 | 119.8198 | 0.1001 | 209.9099 |
| `entry_speed_mae_mps` | 4.7805 | 8.5187 | 4.2308 | 8.9169 |

A02 三個片段的 `green_to_move_w1_s` 在 C++ 預設包是 `null`：評分函式回報「一邊沒有可用區塊」（`runMetrics` 的原因文字）；沒有再往下查是哪一步缺資料，推測與放行的車數少、起動列配對不到有關，標為推測。A03-02、A03-03 有值但與 JS 不同。

## 逐項差異與原因

| 差異 | 原因 | 狀態 |
| --- | --- | --- |
| 出口流量少 37% 到 53%，入場延遲中位數從 0.1 到 3.5 s 變成 120 到 365 s，旅行時間 MAE 約為 4 到 5 倍 | 核心忽略 `allow_concurrent_followers`，一次只有一台車能在受號誌控制的移動內；放行率受限，入口佇列堆積 | 已解（對照實驗完全重現），修法是移植 C-106（待簽核）或由控制者決定改包 |
| `headway_w1_s`、`headway_median_abs_diff_s`、`entry_headway_w1_s`、出口 WAPE、旅行時間、入場延遲、入場速度誤差 | 同上，流量變少的後果 | 已解 |
| `sub_half_second_share`、`lead_mae_s`、`stop_distance_w1_m`、`sub_half_second_share_per_channel` 兩邊相同 | 這些量取自停止線前的行為，同時追隨不影響它們（對照組也相同） | 已解 |
| `safety_brakes` JS 38 到 197，C++ 0 | 見上；對照組 JS 也是 0 | 已解 |
| `admissions[].binding` C++ 是 null，JS 有 `adaptive_queued`、`none` 等 | 核心的 `spawn` 事件沒有帶 binding；`admitted_mps` 與 `spawn_s` 都相同 | 由設計造成，標記為不比較 |
| `frames_sha256` 不同 | JS 雜湊的是幀 JSON，C++ 雜湊的是 CLI 輸出位元組 | 由設計造成 |
| 未解 | 無 | — |

核心報告 `pending` 與評分線算出的未入場數量一致（評分線有檢查，不一致就丟錯）。

## 黃燈（給 T12 的 D24）

計畫說明 `red-green-cycle-v1` 沒有黃燈；但 AMIT 包不用它，它們帶完整的 `signals.json` 時間軸，**每個週期都有黃燈區間**：

| 片段 | 綠 | 黃 | 紅 | 黃燈長度（tick；步長 0.1001 s） |
| --- | ---: | ---: | ---: | --- |
| A02-01 | 7 | 7 | 32 | 30（約 3.0 s） |
| A02-02 | 9 | 8 | 40 | 30 |
| A02-03 | 10 | 10 | 48 | 30、29 |
| A03-01 | 8 | 7 | 28 | 30 |
| A03-02 | 7 | 6 | 24 | 30 |
| A03-03 | 7 | 6 | 27 | 30 |

（表中是時間軸的區間數，不是相位數；紅燈區間比綠、黃多的原因沒有查，這裡不解釋。）黃燈長度都是 3.0 s 左右，來自 AMIT 的號誌檔，不是模型值。C++ 與 JS 對這些黃燈區間的處理在對照組中完全相同（`pre-g27` 的黃燈／紅燈處置），所以黃燈處置在兩邊一致，是否符合場資料是 T12 的題目。

## 單次評估耗時

整次評估（寫衍生包、跑 CLI、解析約 8,300 幀、四個觀測器、組紀錄）每個片段牆鐘 0.14 到 0.30 秒（C++），JS 0.09 到 0.48 秒；六個片段兩個引擎共 24 次評估，整個腳本含載入在 `thermal-run` 下 6 秒，最高 Tctl 64 °C（包與場資料產生階段最高 68 °C）。這是小樣本的粗略值，T7 要重量並鎖定 K-503 的預算；C++ 的數字會隨「同時追隨」被移植而改變（放行車數增加，每個 tick 的工作量也增加）。

## 給 T7 的阻礙

1. **K-524 觸發：** T5 閘門要求停下回報，不繼續擬合。T7 的 C++ 基準若在 C-106 沒有移植之前量，量到的是「同時追隨關閉」的模型，與 G15 的 JS 模型不是同一個。
2. 需要控制者決定：(a) 簽核並移植 C-106（核心變更，`world.cpp`／`scenario.cpp` 在第 2 波只有 T2 能改）；(b) 或接受 C++ 基準在此項關閉的前提下量，並在規程裡標明。
3. `green_to_move_w1_s` 在 A02 的 C++ 預設包是 `null`，會影響 T7 的 A02 起動指標。

## 測試與提交

- `research/v09/cpp-field-run.test.mjs`，5 個測試全過：`v09 cpp-field-run reproduces a synthetic one-lane discharge`（合成佇列；逐車越線時刻、入場、出口窗口相同）、`... states the allow_concurrent_followers gap instead of hiding it`（診斷：JS 4 次越線、C++ 2 次）、`... refuses a holdout clip`（含改標籤的 A02-01）、`... translates closed_loop ...`、`... surfaces a core refusal by name`。
- 缺席時不變：沒有 `native/` 變更；`parity/amit-run.mjs` 只加了 `export`；`node research/g32/v1-neutrality-pin.mjs --check` 7 個相同、`node research/v04/neutrality-pin.mjs --check` 14 個相同、`v05 NativeEpisode default options` 1 通過（6 個雜湊）、`physics/ragdoll-check.mjs` sha256 = `270b44549cb819cabbfd7fee42498c99c1a704deaf818222d08acf4b850bbd4b`。
- 讀的資料片段（purpose）：A02-01、A02-02、A02-03（`development`，經 `assertUsable(develop)` 與 `assertVerified`）；A03-01、A03-02、A03-03（`calibration`，同）。用途：C++ 與 JS 評分線對照。沒有讀任何留出、受污染、替換或備用日，也沒有手動開啟 `research/fixtures/` 的檔案內容（只經 `parity/` 的載入器）。
