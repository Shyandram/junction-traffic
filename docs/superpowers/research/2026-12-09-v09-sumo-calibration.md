# v0.9 任務 14：SUMO 入場速度差的原因、微型車隊檢查、對映表與等預算校準

日期：2026-12-09。分支 `v09-t14`，從 `v09` 的 `c1e64cc1` 切出。計畫：`docs/superpowers/plans/2026-12-09-v09-field-calibration.md` 任務 14。登記：`docs/superpowers/research/2026-12-09-v09-rules-register.md` 末尾的「T14 登記」（A、B、C 三節在任何微型車隊運行之前提交，D 節在任何校準評估之前提交，commit `f9d52bdb`、`8582a1c5`）。

**規則遵守：** SUMO 只當黑盒（已安裝的 1.28.0 二進位、`--xml-validation` 的接受與拒絕、公開文件）；沒有讀、抄或移植 SUMO 原始碼（靜態測試 `research/v09/sumo-calibrate.test.mjs` 的最後一項）；沒有安裝任何東西；沒有改 C++。資料：只有校準角色的 A03-01、A03-02、A03-03，經 `parity/amit-run.mjs` 與 `parity/amit-run-cpp.mjs` 的台帳閘門套件與鎖定的現地執行檔；其他資料都沒碰；沒有印出任何現地資料內容（只有彙總數字）。微型車隊檢查是合成的，不讀任何資料。

## 1. 摘要

1. **入場速度誤差差一個數量級（SUMO 0.2 到 0.7，Junction 4 到 9 m/s）的原因是真實的入場規則差異，不是量法、不是觀測點、不是 `departSpeed` 設定。** 兩邊的定義與觀測完全相同；準時入場的車兩邊都準（Junction 0.19 到 0.31，SUMO 0.20 到 0.25 m/s）。差異全在「延遲入場」的車：SUMO 等到能以**原請求速度**插入才進場；Junction 的 R0（`demand-speed-adaptive-v1`）在請求那一拍以原速試進，進不去就改成「排隊入場」，用**當時空間允許的最高速度**進場（平均 2.9 到 3.4 m/s，現地約 9.6 到 10.5 m/s）。SUMO 的數字等於請求速度與現地速度之差（0.178 對 0.178），所以它**不是引擎的量測**，只是輸入的誤差。第 2 節。
2. **`leader_headway_s` 是淨時間間距，已實測確認。** 20 輛車的穩態：（車頭對車頭 − 車長 − `gap_m`）÷ v 與 `leader_headway_s` 的最大差 1.5e-5 s（8 點）；機車 4.3e-5 s（設計外 8 點）。登記第 3 節的程式判讀正確，不用修正。
3. **SUMO 的 `tau` 與 Junction 的 `leader_headway_s` 同單位，直接對映（恆等）。** SUMO 微型車隊：H1（總放行間隔 ＝ `tau` ＋ (L ＋ `minGap`) ÷ v）成立，最大相對差 0.0049%（遠低於 1%）；H0 與 H2 不成立（10.0%）。第 3、4 節。
4. **SUMO 等預算校準（組 A，`Krauss`）已跑完：** 3 個重啟 × 1500 次評估（D = 14），樣本內目標值 8.019 到 8.236（參考組 16.494，約 −51%），重啟間標準差 0.115；多個參數沒有被辨識（跨重啟差很大）。約 2.3 重工作小時，最高 73 °C。第 6 節。
5. **範圍限制：** `speedFactor` 在這條評分線不可搜尋（D 由 16 降為 14，登記修訂）；機車橫向參數 `unavailable`；SUMO 一側的安坑複驗沒做（沒有走台帳閘門的 SUMO 安坑載入器）；組 B（`EIDM`）沒做。第 7 節。

## 2. 入場速度誤差的原因（任務首項）

**量測定義（兩邊相同）：** `parity/amit-metrics.mjs` 的 `entrySpeedError`：已入場且有現地入場速度的請求，`|admitted_mps − field_entry_mps|` 的平均。`admitted_mps` 是入場後第一個觀測的速度（Junction：`spawn` 事件那一拍的速度；SUMO：第一個 FCD 樣本）。`research/v09/entry-speed-check.mjs` 在 A03-01..03 上把它依「準時入場」（`spawn_s` 等於 `request_s`）與「延遲入場」拆開（Junction：C++ 核心、R0、`pre-g27`；SUMO：E3 的 `default` 組、種子 42）。

| 片段 | 引擎 | 誤差（總） | 延遲入場比例 | 準時的誤差 | 延遲的誤差 | 延遲者入場速度平均 | 延遲者現地入場速度平均 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A03-01 | Junction | 5.724 | 0.735 | 0.314 | 7.676 | 2.87 | 10.54 |
| A03-01 | SUMO | 0.178 | 0.652 | 0.249 | 0.140 | 10.40 | 10.54 |
| A03-02 | Junction | 4.781 | 0.664 | 0.186 | 7.107 | 3.20 | 10.30 |
| A03-02 | SUMO | 0.201 | 0.445 | 0.200 | 0.203 | 11.05 | 11.25 |
| A03-03 | Junction | 4.231 | 0.676 | 0.197 | 6.162 | 3.39 | 9.56 |
| A03-03 | SUMO | 0.181 | 0.525 | 0.202 | 0.161 | 9.22 | 9.39 |

（Junction 的總誤差 5.724、4.781、4.231 與 T7 基準表相同；SUMO 的 0.178、0.201、0.181 與 P3 的 `default` 組相同。）

**證據：**

- **不是定義或觀測點：** 準時入場的子集裡兩邊都是 0.2 到 0.3 m/s，而且 SUMO 的總誤差**逐位等於**「請求速度與現地速度之差」（A03-01 都是 0.178，A03-02 都是 0.201，A03-03 都是 0.181）。SUMO 的 `departSpeed` 設成請求速度（`research/amit-sumo.mjs:149-151`），車一進場就是這個速度，所以它的誤差只反映套件裡「請求速度」與「現地入場速度」的小差，與引擎行為無關。
- **不是 `departSpeed` 的設定：** SUMO 側就是這樣設計的；若改成別的值，改的是 SUMO 的入場假設，不是兩邊口徑不同。
- **真實的模型差異：** E3 的 R0 是 `closed_loop.admission = "demand-speed-adaptive-v1"`（`parity/experiment.mjs` 算出）。`native/core/world/world.cpp:1106-1158`（`try_admit_to_road`）：請求那一拍（`current_tick == req.tick`）用請求速度試進；進不去時，之後每一拍走「排隊入場」`queued_entry_speed`（`world.cpp:1046-1073`）：速度被前車、停止線閘門與轉換空間限制到「從那個速度能停下來」的最高值。於是被延遲的車以低速進場（平均 2.9 到 3.4 m/s，幾乎不是 0），而現地同一批車過 12 m 上游線時是約 10 m/s。SUMO 的數值 `departSpeed` 則是「等到能以這個速度插入」，延遲的車仍以原速入場。這是 `research/amit-sumo-ablation.mjs` 裡 `sumo-like-diagnostic` 與 `zero_if_delayed_in` 兩個舊診斷已經在處理的同一個差異（SUMO 的插入規則 ＝ Junction 的 `demand-speed-v1`）。
- **對校準的影響：** `entry_speed_mae_mps` 是 `primary: false`、沒有 δ，也不在 K-517 的目標函數六項裡，所以這個差異不影響 T14／T15 的目標值；但它代表兩個引擎的**入場狀態**不同（延遲的車，Junction 以約 3 m/s 進入、SUMO 以約 10 m/s 進入），停止線前的量測（首車、時距）可能因此帶著這個差異；T15 若發現 R0 的首車誤差大，要先看這一項。
- **結論（給控制者）：** 兩邊的 `entry_speed_mae_mps` 不該並排比較（SUMO 的值沒有資訊）；若要讓 SUMO 與 Junction 的入場口徑一致，可用 Junction 的 `demand-speed-v1`（與 SUMO 的插入規則相同）當對照設定，或把 SUMO 延遲的車改成低速入場（`zero_if_delayed_in`）；這是新設定，不在 T14 範圍。

## 3. 微型車隊檢查

登記（跑之前）：預測、設計點（16 取 8 的半部分因子設計）、判準、Junction 一側的預測，全部在 commit `f9d52bdb`。**預期（寫在結果之前）：** H1 最可能成立或接近，離散時間可能使最大相對差超過 1%（信心：中）。

### 3.1 SUMO 一側（登記的 8 點）

| `tau` | v | L | `minGap` | 量測 | H0 | H1 | H2 | 已穩定跟車者 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.0 | 15 | 4.5 | 1.0 | 1.3667 | 1.3000 | 1.3667 | 1.5000 | 19/19 |
| 1.0 | 15 | 7.5 | 2.5 | 1.6667 | 1.5000 | 1.6667 | 1.5000 | 19/19 |
| 1.0 | 25 | 4.5 | 2.5 | 1.2800 | 1.1800 | 1.2800 | 1.3000 | 15/19 |
| 1.0 | 25 | 7.5 | 1.0 | 1.3400 | 1.3000 | 1.3400 | 1.3000 | 15/19 |
| 1.5 | 15 | 4.5 | 2.5 | 1.9667 | 1.8000 | 1.9667 | 2.0000 | 19/19 |
| 1.5 | 15 | 7.5 | 1.0 | 2.0667 | 2.0000 | 2.0667 | 2.0000 | 19/19 |
| 1.5 | 25 | 4.5 | 1.0 | 1.7200 | 1.6800 | 1.7200 | 1.8000 | 16/19 |
| 1.5 | 25 | 7.5 | 2.5 | 1.9000 | 1.8000 | 1.9000 | 1.8000 | 17/19 |

判定（K-522，1% 準則）：**H1 成立**（最大相對差 4.88e-5，即 0.0049%）；**H0 不成立**、**H2 不成立**（都是 10.0%）。設計外的 8 點（補集）H1 的相對差全部 < 5e-5，結論相同（`research/v09/results/sumo-platoon-complement.json`）。量測值比預測多約 7e-5 s（0.1 s 步長的離散量級）。25 m/s 時只有 15 到 17 輛跟車者在 30 秒窗內已穩定（較晚進場的車還在趨近），已穩定者之間的離散度 < 1e-3 s。碰撞數 0。**預期與結果：** 預期 H1 成立或接近且可能超過 1%；結果 H1 成立且遠低於 1%（預期的後半「可能超過 1%」沒有發生）。

### 3.2 Junction 一側（`leader_headway_s` 是不是淨時間間距）

C++ 核心、car（L = 4.63 m）、v ∈ {15, 25}、`leader_headway_s` ∈ {1.0, 1.5}、`gap_m` ∈ {1.0, 2.5}（每車 `profile` 覆寫）。判準：淨時間間距與 `leader_headway_s` 的最大絕對差 ≤ 一個步長（0.1 s）。

| v | `leader_headway_s` | `gap_m` | 淨間距量測（s） | 總間距量測（s） | 總間距預測（s） |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 1.0 | 1.0 | 1.00000 | 1.37533 | 1.37533 |
| 15 | 1.0 | 2.5 | 1.00000 | 1.47533 | 1.47533 |
| 25 | 1.0 | 1.0 | 1.00000 | 1.22520 | 1.22520 |
| 25 | 1.0 | 2.5 | 1.00000 | 1.28520 | 1.28520 |
| 15 | 1.5 | 1.0 | 1.50000 | 1.87533 | 1.87533 |
| 15 | 1.5 | 2.5 | 1.50000 | 1.97533 | 1.97533 |
| 25 | 1.5 | 1.0 | 1.50001 | 1.72521 | 1.72520 |
| 25 | 1.5 | 2.5 | 1.50001 | 1.78521 | 1.78520 |

最大差 1.45e-5 s（機車 8 點 4.3e-5 s）。**`leader_headway_s` ＝ 淨時間間距，總放行間隔 ＝ `leader_headway_s` ＋ (L ＋ `gap_m`) ÷ v**，與登記第 3 節一致。

### 3.3 `leader_headway_s` 與 `tau` 怎麼對映

兩邊的結構相同：總放行間隔 ＝ 淨時間間距 ＋（車長 ＋ 靜止間距）÷ v；SUMO 是 `tau` 與 `minGap`，Junction 是 `leader_headway_s` 與 `gap_m`。所以 **`tau` ↔ `leader_headway_s`、`minGap` ↔ `gap_m` 都是恆等對映**。注意兩邊的預設靜止間距不同（Junction car 1.7 m、SUMO 2.5 m），所以「同一個總間距」要求 `tau` ＝ `leader_headway_s` ＋ (`gap_m` − `minGap`) ÷ v（隨速度而變）；對映表對映的是參數，不是總間距。

## 4. 對映表（鎖定）

`research/v09/results/sumo-mapping-table.json`，並寫進 `research/v09/protocol-v2.json` 的 `mapping_table`（狀態 `locked`；控制者在 T22 鎖雜湊）。只換單位與設初始值，不設 SUMO 的校準預設值（K-522）。

| Junction | SUMO | 換算 | 狀態 |
| --- | --- | --- | --- |
| `leader_headway_s` | `tau` | 恆等（淨時間間距） | 已驗證（第 3 節） |
| `gap_m` | `minGap` | 恆等（靜止淨間距） | 已驗證 |
| `acceleration_mps2` | `accel` | 恆等 | 未由車隊檢查驗證 |
| 舒適（偏好）減速度 | `decel` | 恆等（依定義） | 未驗證（穩態無作用） |
| `braking_mps2`（最大煞車能力，D14） | `emergencyDecel` | 恆等（依定義） | 未驗證，不在 SUMO 搜尋空間 |
| `signal_stop.setback_m` | `jmStoplineGap` | 恆等（E2 的既有換算） | 未重測 |
| `start_response` | `startupDelay` | SUMO 一個車種一個延遲、沒有隊列位置 | 未驗證 |
| 無（R0 沒有駕駛不完美） | `sigma` | 無 | SUMO 獨有維度 |
| `desired_mps`、`desired_speed_factor` | `maxSpeed`、`speedFactor` | 無 | `speedFactor` 在這條線不可搜尋 |
| 無 | `minGapLat`、`maxSpeedLat`、`latAlignment` | 無 | `unavailable` |

## 5. SUMO 校準設計（登記 D 節與修訂）

- 資料：A03-01..03（校準）；目標：六項（流量 WAPE 車與機車 ÷ 0.15、首車 ÷ 0.5、時距中位數差 ÷ 0.3、時距 W1 ÷ 0.3、旅行時間 ÷ 1.0），片段取平均，MRMin 取 SUMO 種子 {42, 43, 44} 的最小者；DE `rand/1/bin`、F 0.5、CR 0.9、族群 10 × D；重啟種子 {1, 2, 3}；每重啟 N ＝ 1500 次評估（與 T7 的 A03 讀法下 Junction 的 N 相同）。
- 搜尋空間：每個車種 7 個參數（`tau`、`accel`、`decel`、`minGap`、`sigma`、`startupDelay`、`jmStoplineGap`），**D = 14**，下限 40 × D = 560 ≤ 1500。界：SUMO 預設值 ±50%，零預設值的兩個用 [0, 3] s 與 [0, 2] m（[assumption]）。屬性存在性用 `--xml-validation always` 逐一確認（`research/v09/results/sumo-attribute-check.json`，不存在的對照屬性被拒絕）；`tau` 與 `minGap` 的預設值（1.0、2.5）另由車隊實測確認。
- **登記修訂（第一次校準評估之前，由冒煙測試發現）：** 拿掉 `speedFactor`（6 次冒煙評估全部被 SUMO 以「Departure speed … too high」中止；≥ 1 時被 `maxSpeed` 蓋住不起作用）。見登記。
- 參考組（SUMO `default`，只設 `jmStoplineGap` = 0）：目標值 **16.494**（種子 42：16.526，43：16.494，44：16.532；`research/v09/results/sumo-reference.json`）；一次候選評估（3 種子 × 3 片）牆鐘 2.08 秒。

## 6. 校準結果

三個重啟都跑完登記的預算：**每個重啟 1500 次評估（含初始族群 140），共 4500 次，D = 14，下限 560 通過，0 次失敗**（每次評估 ＝ 3 種子 × A03 三片 ＝ 9 次 SUMO 運行，約 1.8 秒）。這是**樣本內**（A03 校準片段）的目標值，不是確認分數；確認輪 1 的分數由 T16 負責（登記 D 節）。

| 組 | 目標值（MRMin，樣本內） | 對參考組 |
| --- | ---: | ---: |
| SUMO 預設值組（參考） | 16.494 | — |
| 重啟 1 最佳 | 8.063 | −51.1% |
| 重啟 2 最佳（三個中最低） | **8.019** | −51.4% |
| 重啟 3 最佳 | 8.236 | −50.1% |
| 三個重啟的平均與標準差 | 8.106（標準差 0.115） | |

最佳點的目標值由 `research/v09/results/sumo-calibration.json`（重新評分與搜尋時的值逐位相同，種子 42、43、44 各自的分數都列在內）。每一項（換算回原單位，種子與片段平均）：

| 量測 | 參考組 | 重啟 1 | 重啟 2 | 重啟 3 | G4 門檻 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 出口流量 WAPE，車 | 7.5% | 5.9% | 5.9% | 5.9% | 15% |
| 出口流量 WAPE，機車 | 9.9% | 6.1% | 5.9% | 8.3% | 15% |
| 首車 MAE（s） | 3.84 | 1.26 | 1.37 | 1.39 | 0.5 |
| 時距中位數差（s） | 0.206 | 0.068 | 0.062 | 0.090 | 0.3 |
| 時距 W1（s） | 0.552 | 0.276 | 0.290 | 0.286 | 0.3 |
| 旅行時間 MAE（s） | 5.15 | 3.62 | 3.56 | 3.28 | 1（目標函數的換算尺，不是 G4 門檻） |

進步幾乎全來自首車（3.84 → 約 1.3 s）與旅行時間；流量與時距在預設值已經接近。碰撞數：最佳點的 9 次運行全為 0。

**最佳點（各自單位；界見登記）：**

| 參數 | 重啟 1 | 重啟 2 | 重啟 3 | 界 |
| --- | ---: | ---: | ---: | --- |
| car `tau` | 0.693 | 0.716 | 0.578 | [0.5, 1.5] |
| car `accel` | 1.537 | 1.832 | 1.794 | [1.3, 3.9] |
| car `decel` | 4.003 | 2.540 | 3.303 | [2.25, 6.75] |
| car `minGap` | 2.321 | 3.744 | 1.312 | [1.25, 3.75] |
| car `sigma` | 0.500 | 0.542 | 0.506 | [0.25, 0.75] |
| car `startupDelay` | 2.106 | 2.426 | 2.734 | [0, 3] |
| car `jmStoplineGap` | 1.335 | 1.472 | 0.314 | [0, 2] |
| motorcycle `tau` | 0.515 | 0.578 | 0.501 | [0.5, 1.5] |
| motorcycle `accel` | 3.542 | 3.739 | 2.547 | [1.3, 3.9] |
| motorcycle `decel` | 3.864 | 2.368 | 2.918 | [2.25, 6.75] |
| motorcycle `minGap` | 1.610 | 1.902 | 1.762 | [1.25, 3.75] |
| motorcycle `sigma` | 0.262 | 0.383 | 0.494 | [0.25, 0.75] |
| motorcycle `startupDelay` | 2.804 | 2.613 | 2.638 | [0, 3] |
| motorcycle `jmStoplineGap` | 1.861 | 0.481 | 0.539 | [0, 2] |

**怎麼讀（只描述，判斷留給 T16）：**

- 三個重啟的目標值很接近（標準差 0.115，約最佳值的 1.4%），參數卻差很多（car `minGap` 1.3 到 3.7、`jmStoplineGap` 0.3 到 1.5、`decel` 2.5 到 4.0）：目標函數對這些參數很平，**多個參數沒有被辨識**，是 T16 可辨識性報告的預期結果；只有 `startupDelay`（兩個車種都在 2.1 到 2.8、貼近上界 3）、`tau`（車 0.58 到 0.72，機車貼近下界 0.5）、`accel`（車 1.5 到 1.8）三個跨重啟一致。
- 停在界限上（距界限 ≤ 1% 界寬，K-530）：重啟 2 的 car `minGap`（上界），重啟 3 的 motorcycle `tau`（下界）；六個 `startupDelay` 離上界 3 s 還有 0.2 到 0.9 s，沒到 1%，但多數落在上界附近，界可能偏窄（[0, 3] s 是 [assumption]）。
- 預算的搜尋力道很有限：D = 14 的族群是 140（10 × D），1500 次含初始族群只有約 10 個世代；最佳值在第 5 世代之後幾乎不動（重啟 1 在 840 次後沒改進）。這是登記的 K-503 取法（N ≥ 40 × D 通過，但離「收斂」很遠），**不是**「SUMO 校準到極限」的證據。
- 與 Junction 的比較要等 T15（用同一份 `objective.mjs` 與 `de-optimizer.mjs`）；兩邊評估次數相同（各 1500 × 3 重啟），維度 D 各報各的（SUMO 14）。

**重工作與溫度：** 三個重啟共 4500 次評估、18 個 chunk，`thermal-run` 牆鐘合計 8073 秒（**2.24 小時**，單核）；加上微型車隊、入場診斷、參考組、冒煙測試與最佳點重評約 3 分鐘，**共約 2.3 小時**，低於 T7 估的 T14 份額 8.13 小時（估計高估是因為那個估計假設安坑一天也要用 SUMO 跑，而控制者裁定 DE 只用 A03）。最高 Tctl 73 °C（重啟 1 的第 4 個 chunk）；每個 chunk 開跑前 Tctl < 70 °C，沒有一次到 82 °C 的終止線，沒有 chunk 被殺。


## 7. 限制與待決

- 安坑一側：DE 內沒有安坑（控制者的兩階段裁定）；SUMO 的安坑複驗**沒做**：沒有走台帳閘門的 SUMO 安坑載入器（`research/ankeng-sumo.py` 吃 JS 匯出的場景）。這要另開工作（把 `parity/ankeng-run-cpp.mjs` 的場景匯出給 SUMO），否則 T16 的兩邊安坑複驗不對稱。
- SUMO 的期望速度由套件固定（`speedFactor` 不可搜尋），Junction 的 T13／T15 有期望速度係數的自由度：兩邊的有效維度不對稱，已如實報告各自的 D。
- 機車橫向（子車道）參數：`sumoRun` 不接受 `sumo_args`，P3 的 `default` 組也不開子車道，所以標 `unavailable`。
- 組 B（`EIDM`）沒做：選用，且不計日數。
- `research/v09/objective.mjs` 與 `research/v09/de-optimizer.mjs` 是 T15 要共用的程式（同一個目標函數與同一個 DE）；T15 的 Junction 端若用不同的實作，會破壞「同一最佳化器、同一目標」的等預算條件。

## 8. 結果檔案與雜湊

| 檔案 | sha256 |
| --- | --- |
| `research/v09/results/sumo-calibration.json` | `c1230dfb28ade7e5599cbd66fb177e6fc853a3c958a59072b993510de26c9ad3` |
| `research/v09/results/sumo-calibration-evaluations.jsonl.gz` | `6e5f560d20bdb4d378c28a65f26b003ab2d98f916b3a7232d80f95b2b093f895` |
| `research/v09/results/sumo-reference.json` | `f150700b2b4e3f50a1f4b41f7a02b1619ba0225c8321ba12fa367f4b4492802e` |
| `research/v09/results/sumo-mapping-table.json` | `ac03349d7d25da6f7454c34f219ac1031f0deec5cb7582073a94149282415572` |
| `research/v09/results/sumo-platoon-half.json` | `d11e2ef989e6ec35e22816e78d4e2f337ebc96d0a0e463eb66780c5e6c1fe1ad` |
| `research/v09/results/sumo-platoon-complement.json` | `9ae182dd61e740afebaaa9d7b62d0fe41e96872e0c404ee80e7cc011655995a9` |
| `research/v09/results/junction-platoon-car.json` | `f603bdee34aa0034925bb4dd2a6e581c347a5231c07d6fe45c5e6e39366835aa` |
| `research/v09/results/junction-platoon-motorcycle.json` | `9680df7199376c7e222cf0ebfaa18fd6c29a2a74b6d204254d2747c1837a9c68` |
| `research/v09/results/sumo-attribute-check.json` | `b6847f8b9960a38fa4ee043d1fa9f6d230466bc04d486df2be0060ba08be4ac2` |
