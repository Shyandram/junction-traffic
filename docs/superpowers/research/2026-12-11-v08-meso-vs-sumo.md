# v0.8 T4：Junction 中觀對 SUMO 中觀（合成案例）

日期：2026-12-08。分支 `v08-t4`，計畫 `docs/superpowers/plans/2026-12-11-v08-scale-algorithms.md` 的 Task 4（G28 第 2 步）。規則與常數登記：`docs/superpowers/research/2026-12-11-v08-rules-register.md`（K-411、K-412、K-433、K-446 到 K-453）。數字原檔：`docs/superpowers/research/2026-12-11-v08-meso-vs-sumo.json`。

## 1. 結論

**S1 到 S5 在登記的判準下全部判「失敗」，沒有任何一案通過；沒有案例被判「無鑑別力」；兩個負對照都判「失敗」，所以 K-411 有鑑別力。S6 與其他臂只報告。**

這個結果符合計畫事先的預測（D4：S1 到 S5 多數失敗），失敗的意義是「在這組合成案例上，Junction 的 C++ 中觀與 SUMO 的 `--mesosim --meso-ltm` 不等效」，**不是**「Junction 模型有缺陷」，也不是「SUMO 有缺陷」。六項判準裡，三個案例（S2、S4、S5）只差一項：平均旅行時間相對差 7.3% 到 10.0%，登記的界是 5%；密度、起始、消散、未配對、完成數都在界內。S1 差兩項（未配對路段 1、旅行時間 11.4%）。S3 四項不過，原因是 SUMO 在匯流點讓一個進口完全優先。

**G28 中觀層標示：「部分」（合成對照：S1 到 S5 全部失敗；S6 只報告；未現地驗證）。** 不是「SUMO 等效：合成案例通過」。

失敗不是用任何設定換來的：沒有調任何 SUMO 設定或 Junction 常數，沒有因指標差異重跑。正式比較每案每臂只跑一次（唯一一次整批重跑是因為摘要檔解析器的水管錯誤，見 §6）。

## 2. 怎麼比

- **臂。** Junction：`cpp-ltm`（T2 的 C++ 逐車 LTM，dt 0.01 s）；`cpp-ltm-holes-off`（負對照，空位不回傳）；`js-fifo`（舊 JS FIFO，負對照；凡可表達的案例都跑）；S6 另有 `cpp-ltm-speeds-fifo` 與 `cpp-ltm-overtaking`（K-453）。SUMO（1.28.0，只當黑盒）：`sumo-meso-ltm`（主要，`--mesosim --meso-ltm`）、`sumo-meso`（同一組開關、關掉 `--meso-ltm`，只報告）、`sumo-micro`（S1 到 S5，只報告）、`sumo-meso-ltm-overtaking`（只有 S6，只報告）。
- **輸入。** 六個案例照 `research/v08/meso-scenario-catalog.json`（K-432）；寫出器 `research/v08/sumo-synthetic.mjs` 把案例寫成 `nodes`、`edges`、`connections`、`tlLogic`、`routes`、`edgeData` 檔，呼叫 `netconvert` 與 `sumo`。開關值全部取自 `tolerances.json` 的 `sumo_map` 與 K-446、K-447：步長 0.01 s、`--time-to-teleport -1`、`--seed 1`、`--meso-edgelength 2500`、tauff = taufj = taujf = 1.47 s、taujj = 1.0 s、`--meso-junction-control` 只在 S2、S3、S4 為真。
- **判定。** 只由 `research/v08/judge.mjs` 讀 `tolerances.json`（先驗 `tolerance-lock.json` 的雜湊）：密度 MAE/k_j ≤ 0.10、起始與消散時刻差 ≤ 300 s、未配對路段 0、完成車數差 ≤ 1% 請求數、平均旅行時間相對差 ≤ 5%（對 SUMO 的平均），外加非空過條件（兩臂都要有某段 60 s 格平均占用量超過 k_c·長度·車道數）。判定程式本身沒有任何數字容差字面值（測試掃過）。

SUMO 公開文件頁面（只讀公開文件，沒有讀或移植任何 SUMO 原始碼）：T1 已讀的八頁（見來源登錄 `2026-12-11-v08-sources.md` §4）；T4 另在 2026-12-08 重讀 `Simulation/Meso.html`（junction model、LTM 兩節），並讀 `Simulation/Output/Summary.html` 與 `Simulation/Output/Lane-_or_Edge-based_Traffic_Measures.html`（`ended`、`density`、`laneDensity`、`left`、`arrived` 的定義）。

## 3. 數字

### 主要判決（`cpp-ltm` 對 `sumo-meso-ltm`，K-411）

| 案例 | 判決 | 密度 MAE/k_j | 起始差 s | 消散差 s | 未配對 | 完成數差 | 旅行時間（Junction／SUMO s，相對差） | 沒過的項目 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | 失敗 | 0.0435 | 0 | 300 | 1 | 1077／1077（請求 1077） | 423.5／477.9，0.114 | matched、travel_time |
| S2 | 失敗 | 0.0193 | 0 | 0 | 0 | 538／538（請求 538） | 363.4／398.9，0.089 | travel_time |
| S3 | 失敗 | 0.1327 | 300 | 600 | 2 | 862／862（請求 862） | 204.5／566.0，0.639 | density、dissipation、matched、travel_time |
| S4 | 失敗 | 0.0294 | 300 | 0 | 0 | 862／862（請求 862） | 381.3／355.2，0.073 | travel_time |
| S5 | 失敗 | 0.0078 | 0 | 0 | 0 | 1347／1347（請求 1347） | 279.8／310.9，0.100 | travel_time |

### 非空過檢查（60 s 格最大平均占用量 ÷ k_c·長度·車道數，K-411）

| 案例 | 臂 | 最大比值 | 路段 | 超過 1.0 |
| --- | --- | --- | --- | --- |
| S1 | cpp-ltm-holes-off | 5.55 | A3 | 是 |
| S1 | cpp-ltm | 3.89 | A1 | 是 |
| S1 | js-fifo | 5.55 | A4 | 是 |
| S1 | sumo-meso-ltm | 4.81 | A2 | 是 |
| S1 | sumo-meso | 5.55 | A2 | 是 |
| S1 | sumo-micro | 1.29 | B | 是 |
| S2 | cpp-ltm | 4.08 | L1 | 是 |
| S2 | js-fifo | 5.51 | L2 | 是 |
| S2 | sumo-meso-ltm | 4.23 | L1 | 是 |
| S2 | sumo-meso | 5.51 | L2 | 是 |
| S2 | sumo-micro | 3.26 | L3 | 是 |
| S3 | cpp-ltm | 3.43 | P2 | 是 |
| S3 | js-fifo | 5.55 | Q | 是 |
| S3 | sumo-meso-ltm | 5.55 | P2 | 是 |
| S3 | sumo-meso | 5.55 | P2 | 是 |
| S3 | sumo-micro | 5.57 | P2 | 是 |
| S4 | cpp-ltm | 4.57 | E2 | 是 |
| S4 | sumo-meso-ltm | 4.67 | E2 | 是 |
| S4 | sumo-meso | 5.55 | E2 | 是 |
| S4 | sumo-micro | 4.02 | E2 | 是 |
| S5 | cpp-ltm | 3.12 | T1 | 是 |
| S5 | js-fifo | 5.55 | T2 | 是 |
| S5 | sumo-meso-ltm | 3.50 | T1 | 是 |
| S5 | sumo-meso | 3.54 | T1 | 是 |
| S5 | sumo-micro | 0.65 | T2 | 否 |
| S6 | cpp-ltm-overtaking | 0.91 | O1 | 否 |
| S6 | cpp-ltm-speeds-fifo | 1.33 | O2 | 是 |
| S6 | cpp-ltm | 0.80 | O2 | 否 |
| S6 | js-fifo | 0.80 | O2 | 否 |
| S6 | sumo-meso-ltm-overtaking | 1.33 | O1 | 是 |
| S6 | sumo-meso-ltm | 1.33 | O2 | 是 |
| S6 | sumo-meso | 1.04 | O1 | 是 |

### 負對照（S1，K-451）

| 臂 | 判決 | 密度 MAE/k_j | 起始差 s | 消散差 s | 未配對 | 旅行時間相對差 | 沒過的項目 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| cpp-ltm（對照用，正常臂） | 失敗 | 0.0435 | 0 | 300 | 1 | 0.114 | matched、travel_time |
| cpp-ltm-holes-off | 失敗 | 0.0464 | 300 | 300 | 2 | 0.114 | matched、travel_time |
| js-fifo | 失敗 | 0.1688 | 600 | 300 | 3 | 0.114 | density、onset、matched、travel_time |

K-411 有鑑別力：**是**

### 全部配對（只報告；Junction 臂 × SUMO 臂）

| 案例 | Junction 臂 | SUMO 臂 | 密度 MAE/k_j | 起始差 s | 消散差 s | 未配對 | 完成數 | 旅行時間 s（J／S） | 相對差 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | cpp-ltm-holes-off | sumo-meso-ltm | 0.0464 | 300 | 300 | 2 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | cpp-ltm-holes-off | sumo-meso | 0.1333 | 300 | 300 | 2 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | cpp-ltm-holes-off | sumo-micro | 0.1437 | 300 | 300 | 3 | 1077／1077 | 423.5／224.6 | 0.886 |
| S1 | cpp-ltm | sumo-meso-ltm | 0.0435 | 0 | 300 | 1 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | cpp-ltm | sumo-meso | 0.0938 | 300 | 300 | 1 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | cpp-ltm | sumo-micro | 0.1383 | 300 | 300 | 4 | 1077／1077 | 423.5／224.6 | 0.886 |
| S1 | js-fifo | sumo-meso-ltm | 0.1688 | 600 | 300 | 3 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | js-fifo | sumo-meso | 0.1977 | 600 | 300 | 3 | 1077／1077 | 423.5／477.9 | 0.114 |
| S1 | js-fifo | sumo-micro | 0.1384 | 300 | 300 | 2 | 1077／1077 | 423.5／224.6 | 0.886 |
| S2 | cpp-ltm | sumo-meso-ltm | 0.0193 | 0 | 0 | 0 | 538／538 | 363.4／398.9 | 0.089 |
| S2 | cpp-ltm | sumo-meso | 0.0827 | 0 | 300 | 0 | 538／538 | 363.4／398.9 | 0.089 |
| S2 | cpp-ltm | sumo-micro | 0.1670 | 0 | 600 | 2 | 538／538 | 363.4／107.4 | 2.383 |
| S2 | js-fifo | sumo-meso-ltm | 0.0885 | 300 | 300 | 0 | 538／538 | 363.4／398.9 | 0.089 |
| S2 | js-fifo | sumo-meso | 0.1288 | 300 | 0 | 0 | 538／538 | 363.4／398.9 | 0.089 |
| S2 | js-fifo | sumo-micro | 0.1916 | 0 | 600 | 2 | 538／538 | 363.4／107.4 | 2.383 |
| S3 | cpp-ltm | sumo-meso-ltm | 0.1327 | 300 | 600 | 2 | 862／862 | 204.5／566.0 | 0.639 |
| S3 | cpp-ltm | sumo-meso | 0.1201 | 300 | 0 | 2 | 862／862 | 204.5／566.0 | 0.639 |
| S3 | cpp-ltm | sumo-micro | 0.1405 | 300 | 600 | 2 | 862／862 | 204.5／594.6 | 0.656 |
| S3 | js-fifo | sumo-meso-ltm | 0.2009 | 0 | 0 | 2 | 862／862 | 204.5／566.0 | 0.639 |
| S3 | js-fifo | sumo-meso | 0.1883 | 0 | 0 | 2 | 862／862 | 204.5／566.0 | 0.639 |
| S3 | js-fifo | sumo-micro | 0.2088 | 0 | 0 | 2 | 862／862 | 204.5／594.6 | 0.656 |
| S4 | cpp-ltm | sumo-meso-ltm | 0.0294 | 300 | 0 | 0 | 862／862 | 381.3／355.2 | 0.073 |
| S4 | cpp-ltm | sumo-meso | 0.0670 | 300 | 600 | 0 | 862／862 | 381.3／356.7 | 0.069 |
| S4 | cpp-ltm | sumo-micro | 0.0976 | 0 | 600 | 1 | 862／862 | 381.3／170.5 | 1.236 |
| S5 | cpp-ltm | sumo-meso-ltm | 0.0078 | 0 | 0 | 0 | 1347／1347 | 279.8／310.9 | 0.100 |
| S5 | cpp-ltm | sumo-meso | 0.0084 | 0 | 0 | 0 | 1347／1347 | 279.8／310.9 | 0.100 |
| S5 | cpp-ltm | sumo-micro | 0.0532 | 0 | 0 | 1 | 1347／1347 | 279.8／589.9 | 0.526 |
| S5 | js-fifo | sumo-meso-ltm | 0.0826 | 0 | 0 | 2 | 1347／1347 | 279.8／310.9 | 0.100 |
| S5 | js-fifo | sumo-meso | 0.0832 | 0 | 0 | 2 | 1347／1347 | 279.8／310.9 | 0.100 |
| S5 | js-fifo | sumo-micro | 0.0845 | 0 | 0 | 1 | 1347／1347 | 279.8／589.9 | 0.526 |
| S6 | cpp-ltm-overtaking | sumo-meso-ltm-overtaking | 0.0204 | 0 | 0 | 2 | 1149／1149 | 117.8／167.5 | 0.297 |
| S6 | cpp-ltm-overtaking | sumo-meso-ltm | 0.0252 | 0 | 0 | 2 | 1149／1149 | 117.8／173.0 | 0.319 |
| S6 | cpp-ltm-overtaking | sumo-meso | 0.0263 | 0 | 0 | 2 | 1149／1149 | 117.8／337.9 | 0.651 |
| S6 | cpp-ltm-speeds-fifo | sumo-meso-ltm-overtaking | 0.0050 | 300 | 0 | 0 | 1149／1149 | 170.0／167.5 | 0.015 |
| S6 | cpp-ltm-speeds-fifo | sumo-meso-ltm | 0.0005 | 300 | 0 | 0 | 1149／1149 | 170.0／173.0 | 0.017 |
| S6 | cpp-ltm-speeds-fifo | sumo-meso | 0.0315 | 300 | 300 | 0 | 1149／1149 | 170.0／337.9 | 0.497 |
| S6 | cpp-ltm | sumo-meso-ltm-overtaking | 0.0267 | 0 | 0 | 2 | 1149／1149 | 104.0／167.5 | 0.379 |
| S6 | cpp-ltm | sumo-meso-ltm | 0.0318 | 0 | 0 | 2 | 1149／1149 | 104.0／173.0 | 0.399 |
| S6 | cpp-ltm | sumo-meso | 0.0326 | 0 | 0 | 2 | 1149／1149 | 104.0／337.9 | 0.692 |
| S6 | js-fifo | sumo-meso-ltm-overtaking | 0.0267 | 0 | 0 | 2 | 1149／1149 | 104.0／167.5 | 0.379 |
| S6 | js-fifo | sumo-meso-ltm | 0.0318 | 0 | 0 | 2 | 1149／1149 | 104.0／173.0 | 0.399 |
| S6 | js-fifo | sumo-meso | 0.0326 | 0 | 0 | 2 | 1149／1149 | 104.0／337.9 | 0.692 |

### SUMO 實際放行率對 Junction 的 C（K-450，只報告）

| 案例 | 路段 | 基準 veh/s | Junction `cpp-ltm` | SUMO `sumo-meso-ltm` | SUMO 對基準 | SUMO `sumo-meso` | SUMO `sumo-micro` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | A4 | 0.5988 | 0.5989（29 格） | 0.5650（30 格） | -5.6% | 0.5650 | —（0 格） |
| S2 | L3 | 0.2994 | 0.2948（29 格） | 0.2887（31 格） | -3.6% | 0.2887 | 0.4270（21 格） |
| S3 | P1＋P2 | 0.5988 | 0.5992（20 格） | 0.4396（16 格） | -26.6% | 0.1696 | 0.4131（16.5 格） |
| S4 | E2 | 0.1996 | 0.2000（33 格） | 0.1862（35 格） | -6.7% | 0.1862 | 0.2826（23 格） |
| S5 | T1 | 1.1976 | 1.1906（16 格） | 1.1304（17 格） | -5.6% | 1.1275 | —（0 格） |

### 網路回讀與守恆（SUMO 臂，每案）

| 案例 | `net.xml` 回讀 | 車輛帳（請求＝抵達＋執行中＋等待）：`sumo-meso-ltm` |
| --- | --- | --- |
| S1 | 通過 | 1077 = 1077 + 0 + 0 |
| S2 | 通過 | 538 = 538 + 0 + 0 |
| S3 | 通過 | 862 = 862 + 0 + 0 |
| S4 | 通過 | 862 = 862 + 0 + 0 |
| S5 | 通過 | 1347 = 1347 + 0 + 0 |
| S6 | 通過 | 1149 = 1149 + 0 + 0 |

## 4. 失敗的機制（只從輸出與 `net.xml` 看，沒有為此重跑）

**4.1 旅行時間：SUMO 的實際放行間隔是 1.77 s，不是登記假設的 1.67 s（S1、S2、S4、S5 的共同原因）。** 壅塞段的離開量，SUMO 比 Junction 少 3.6% 到 6.7%（K-450 表）。S1 的 `sumo-meso-ltm` 放行率 0.5650 veh/s，倒數 1.770 s；S5 兩車道 1.1304 veh/s，每車道的間隔 1.769 s。Junction 與登記的 C 是 1/1.67 = 0.5988 veh/s。1.770 = 1.47 + 7.5/25（tauff 加車長 5 m 與最小間距 2.5 m 共 7.5 m 除以 25 m/s），而 K-433 的 [assumption] 只減了車長 5 m（1.47 = 1.67 − 5/25）。也就是說，在這個版本，總間距看起來是「淨間距加（車長加最小間距）除以速度」；K-433 登記時文件沒寫這個細節，論文表 2 只近似符合。這是**對映假設與 SUMO 實際行為的差**，不是 Junction 模型的差；由此造成的排隊較長（S1 的末車旅行時間 831 s 對 723 s）。按規則沒有改 tauff 重跑；若要改，是 v0.9 的新 K 列與新一輪對照，不是這一輪的修正。

**4.2 S1 的「未配對路段」是門檻上的取整。** 路段 B（1 車道、1000 m）被 Junction 以剛好 C 放行，所以它的平均密度停在 k_c = C/v_f = 23.952 veh/km 上（抽查壅塞期的 5 個 60 s 格，`cpp-ltm` 的 B 每格都是 23.952），是否超過嚴格大於的壅塞門檻只差浮點與取整；SUMO 的 B 因為放行較慢只有 22.8 到 23.2 veh/km，沒有超過。所以 B 只在一個臂被判「壅塞」。上游四段的起始差是 0，消散差最多 300 s（A4）。

**4.3 S3：SUMO 在「同優先權」匯流點讓一個進口完全優先，另一個被餓死。** 這就是 K-433 標 `unavailable` 的那一格，現在看到實際行為：`net.xml` 裡 P1→Q 的連接狀態是 `M`（主路），P2→Q 是 `m`（讓行）；`sumo-meso-ltm` 下 r1（經 P1）的平均旅行時間 84.8 s（自由流，從不排隊），r2（經 P2）1047.1 s；Junction 輪替授權，兩條都約 204 到 205 s。總完成數相同（862 對 862），所以只比總量時「完成數」這項是過的。**我沒有驗證哪個幾何或優先權規則決定了誰是主路**（我的節點座標讓 P1 直通 Q、P2 斜接，netconvert 另有規則），也沒有試鏡像幾何，因為那是看過結果之後的輸入變更；它是另一個可以做的靈敏度實驗，不在這一輪。

**4.4 S4：SUMO 沒有 Junction 的線頭阻擋。** 這一案 Junction 的 D 是單一 FIFO，E2 的紅燈讓往 E1 的車也排隊（E1 行程平均 197.2 s，E2 565.3 s）；SUMO 的 E1 行程平均 84.8 s（自由流），E2 625.6 s。也就是 SUMO 的往 E1 的車沒有被往 E2 的車擋住。連接是全對全（K-448），所以不是車道分流造成的；我沒有拆解 SUMO 內部原因（`--meso-multi-queue` 預設為真，文件寫「在邊的末端用多個佇列」，與觀察一致，但這只是一致，不是證明）。E2 的 625.6 對 565.3 s 另有 4.1 的放行間隔差。

**4.5 S2、S5：只有旅行時間不過。** 兩案的密度 MAE/k_j 是 0.0193 與 0.0078，起始、消散、未配對都是 0。第一輛車的自由流旅行時間 SUMO 比 Junction 多 0.25 到 0.83 s（插入位置與取整，沒有分析），之後差距隨排隊增長，原因是 4.1。

**4.6 負對照。** `cpp-ltm-holes-off` 與 `js-fifo` 對 `sumo-meso-ltm` 的 S1 都判「失敗」，所以 K-411 依登記規則判有鑑別力。但要如實說明鑑別的方式：`cpp-ltm-holes-off` 沒過的兩項（未配對、旅行時間）與 `cpp-ltm` 沒過的一樣，它的密度 MAE/k_j 是 0.0464 對 0.0435，起始差 300 對 0 s，也就是**這一組判準與 SUMO 的資料沒有把「空位回傳」與「不回傳」分開**；`js-fifo` 的密度 MAE/k_j 0.1688、起始差 600 s 才明確分開。空位回傳是否正確，由 T2 的解析測試（K-413a、K-413b）負責，不由這個對照。

## 5. S6 與其他報告臂（不判）

- S6 的 `cpp-ltm`（全部 25 m/s，T2 基線）沒有壅塞（最大占用量比 0.80，若要判會是「無鑑別力」）；`cpp-ltm-speeds-fifo`、`sumo-meso-ltm`、`sumo-meso-ltm-overtaking` 的比值 1.33，有壅塞。
- `cpp-ltm-speeds-fifo` 對 `sumo-meso-ltm`：密度 MAE/k_j 0.0005、起始差 300 s、消散差 0、未配對 0、旅行時間 170.0 對 173.0 s（1.7%）。慢車（15 m/s）的總間距在 SUMO 是 1.80 s 而 Junction 是固定 1.67 s（K-433 預先註明），這一案兩者仍很接近，我沒有分析原因。
- 超車：`cpp-ltm-overtaking` 的旅行時間 117.8 s，`sumo-meso-ltm-overtaking`（SUMO 的隨機超車）167.5 s，不超車時 SUMO 173.0 s。Junction 的確定性超車使旅行時間降 31%，SUMO 的降 3%：兩者的超車機制不同（K-433 預先註明），沒有等效可言。
- `sumo-meso`（Eissfeldt 佇列）與 `sumo-micro` 的數字見 §3 的「全部配對」表，只是報告，沒有判決，也沒有分析原因。

## 6. 輸入回讀、守恆與水管修正

- **`net.xml` 回讀（I12）：** S1 到 S6 全部通過（測試 `v08 sumo-synthetic input readback`）：車道數、邊長、連接（每個後繼對全對全；出口邊逐車道）、沒有路段對以外的連接；S2 與 S4 的 `tlLogic` 相位逐 tick（0.01 s，兩個週期）與案例的 `signalHeld` 相同，連結索引在狀態字串內；負對照（綠燈短 10 s）被報告為不同。
- **守恆：** 每個 SUMO 臂 `ended` 等於 `tripinfo` 筆數，請求數 = 抵達 + 執行中 + 等待 + 尚未載入（正式跑的 `sumo-meso-ltm` 全部 0 執行中、0 等待）；Junction 臂的 CLI 帳本違反 0。
- **水管修正（唯一一次）：** 第一次正式批次的 SUMO 臂都在讀 `--summary-output` 時當掉（0.01 s 步長、3600 s 的摘要檔有 36 萬列，超過 `parseMapXml` 的 32 Mi 字元上限）。這是解析器的水管錯誤，在存下任何 SUMO 結果之前發生，修正是只解析最後一列（commit 見下）。前後差異：前，SUMO 臂全部無結果；後，全部有。沒有任何指標因此改變。整批重跑一次。
- **tolerances 與判定：** `tolerances.json` 的雜湊 `c3d7ea79…` 與鎖相符；判決全部由 `judge.mjs` 產生。

## 7. 與登記的差異與已知差異

1. **K-448 取代 K-433 的「車道連接：netconvert 自動」一格**（寫在跑任何模擬之前，原因與依據在 K-448）：自動連接會讓 S1 的 A4 車道 0、S5 的 T1 車道 0 沒有任何連接，並把 S4 的 D 按車道分成只通 E1 與只通 E2，SUMO 輸入就不是案例。改為全對全連接。**這是一個輸入選擇，兩種連接我只跑了全對全一種**；自動連接下的 SUMO 結果沒有量。
2. **`unavailable` 格（K-433）的處置：** S3 匯流優先權：見 4.3，行為已觀察到，原因未驗證；`departLane`／`departPos` 在中觀的作用：不設，未測；靜態號誌 offset 方向：S2、S4 的 offset 為 0，沒有用到；中觀 `density` 取樣方式：未知，但 `density` 除以車道數與 `laneDensity` 在全部 SUMO 輸出上相差最多 0.005 veh/km（輸出四捨五入到小數兩位），所以兩種讀法沒有差別；自由流空位回傳（tauff 當空位走 7.5 m 的時間）：已知結構差異，沒有修正。
3. **S2、S4 的出口邊：** 出口時刻扣掉 4 s 的出口邊自由行駛（K-433 的 [assumption]）；這是否剛好對，沒有獨立驗證。
4. **SUMO 的出發延遲：** 當 100 m 的來源邊 `src` 塞滿，SUMO 把車留在插入等待，`departDelay` 大於 0（`sumo-meso-ltm`：S2 有 159 輛、最大 201 s；S3 有 282 輛、最大 957 s；S1、S4、S5、S6 為 0）。請求時刻一律取 `depart − departDelay`（K-433），所以等待算進旅行時間，與案例的請求時刻逐車相同（最大差 0.000 s）；Junction 的外部來源段沒有儲存上限，車一進來就開始算走時。這個結構差異對 S2 與 S3 的旅行時間有影響，沒有分離出大小。
5. **測量的地方：** 比較的 Junction 離開時刻是最後一段的 ready tick，SUMO 的是 `arrival`；兩者的定義不會完全相同，造成 0.25 到 0.83 s 的自由流差（4.5）。
6. 微觀臂以 0.01 s 步長都在 40 s 牆鐘內跑完，沒有啟用 K-447 的 0.1 s 後備。

## 8. 複現

建 `junction_meso_cli`（`cmake --build … --target junction_meso_cli`），設 `JUNCTION_MESO_CLI`，先 `source .junction-env/activate.sh`（Node 24，SUMO 在 PATH），然後每案一次：`node research/v08/meso-vs-sumo.mjs --mode formal --case S1 --out <dir>`（S1 到 S6），最後 `--aggregate --out <dir> --report <json>` 產生數字原檔。水管模式：`--mode plumbing`（600 s，不印指標）。測試：`node --test research/v08/meso-vs-sumo.test.mjs`（9 個測試；需要 SUMO 與 `JUNCTION_MESO_CLI`，沒有就略過相應的 2 個）。每次重工作都在 `/tmp/junction-heavy.lock` 與散熱守衛下執行。
