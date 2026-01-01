# 中觀比較器結果（G17）

比較器把一個 `junction-meso-case-v1` 情境交給多個引擎，所有輸出都放在同一個 60 s 網格上，再以 300 s 為比較區間。每一次執行寫成 `junction-result-v1` 紀錄，`validity.level` 一律是 `unvalidated`（設計 §8.3）。V1、V2 是目標（設計 §8.4），只寫進結果，不在測試裡斷言。程式在 `research/meso-compare-cli.mjs`、`research/meso-metrics.mjs`，設計見 `docs/superpowers/specs/2026-11-24-meso-macro-design.md` §8。

## 參照程式與重跑

LIFT 與 SUMO_MESO_CASES 沒有 LICENSE 檔，只抓到 git 忽略的 `.junction-env/ext/`，不複製進 repo（設計 §3.5、§8.6）。

```bash
bash research/meso-fetch-references.sh   # LIFT da089ebebe77fe8f9e0988c90c59f2e0d280fc2c, SUMO_MESO_CASES 96a9a2a28ead848ac96955174a9cc80137aabff8
node research/meso-compare-cli.mjs run --experiment e-m1-case1 --engines fifo,lift-lwr,lift-default,sumo-meso,sumo-meso-ltm,sumo-micro --out .junction-env/results/meso-compare/m0-e-m1-case1
node research/meso-compare-cli.mjs run --experiment e-m1-case2 --engines fifo,lift-lwr,lift-default,sumo-meso,sumo-meso-ltm --out .junction-env/results/meso-compare/m0-e-m1-case2
node research/meso-compare-cli.mjs run --experiment e-m2 --engines fifo,lift-lwr,lift-default --seeds 0,1,2,3,4 --out .junction-env/results/meso-compare/m0-e-m2
node research/meso-compare-cli.mjs report .junction-env/results/meso-compare/m0-e-m1-case1
```

SUMO 是 1.28.0（`.junction-env/sumo`），種子取自各 cfg 的 `<seed>`（23423）。LIFT 用 miniconda Python 3.13 與 numpy 2.4.3，以 `python3 -I -B` 從空目錄執行。

**`JUNCTION_PYTHON`**：LIFT harness 需要 numpy。直譯器取自環境變數 `JUNCTION_PYTHON`，沒設時用 PATH 上的 `python3`；程式裡不寫任何路徑。第一次呼叫 harness 前，`locatePython`（`research/meso-references.mjs`）先跑 `<python> -I -B -c "import numpy"`：
- 失敗時，比較器只印一行並結束（狀態 1），那一行點名 `JUNCTION_PYTHON`，不印 Python traceback。
- LIFT 相關測試則略過，並附同一行訊息，和缺少 LIFT checkout 時的略過方式相同。

```bash
JUNCTION_PYTHON=/path/to/python-with-numpy node research/meso-compare-cli.mjs run --experiment e-m2 --engines ltm,lift-lwr --seeds 0,1,2,3,4 --out DIR
```
E-M2 跑 5 個種子，次數取自 LIFT `config.py:96` 的 `N_SEED = 5` 與 `main.py:12` 的 `for rs in range(N_SEED)`；`main.py` 沒有為 numpy 設定種子，所以種子值 0–4 是［假設］。

## 量測定義

- 路段密度：veh/km/車道。我們的引擎與 LIFT 是區間內平均車數除以 `storage_length_m · lanes`（同 LIFT `link.py:106` 的 `length_jam · lane_num`）；SUMO 是 `edgeData` 的 `density` 除以客車可用車道數，不用 `laneDensity`（案例 1 每條路段有一條不准客車的車道）。
- 最後一個不完整區間的平均以實際涵蓋的時間為分母，LIFT harness 與 `runMesoCase` 用同一約定。本頁的案例長度都是 60 s 的倍數，所以不會遇到。
- 回堵：300 s 區間平均密度高於 `k_c = C / v_f`（計畫 R8）。起始是第一個壅塞區間的開始，消散是最後一個壅塞區間的結束。「unmatched」是只有一方有回堵的路段數。
- 旅行時間：從請求出發起算，含進入前的等候（設計 §8.6）。
- 守恆：我們的引擎每一步檢查「請求＝待進入＋在途＋已離開」（設計 §6.4）；LIFT 與 SUMO 只能做旅次層級的檢查。SUMO 的旅次有 id，檢查每個完成旅次都是已請求的旅次、只完成一次、旅行時間 ≥ 0，且各路線完成數不超過給定數；LIFT 的 `trips` 沒有 id，只能檢查旅行時間 ≥ 0 與各路線完成數不超過給定數。
- SUMO 的出口路段把結束路線的車記為 `arrived` 而非 `left`；出口流出量取 `left + arrived`。
- 案例 1、2 的 LIFT 格由 harness 注入固定到達時刻，標為「未驗證（harness-injected demand）」（計畫裁定 F4）。

## M0 基準：舊中觀

舊中觀 `MesoNetwork`（FIFO）在 E-M1 兩案都能表達；E-M2 有分流，FIFO 每段只有一個下游，不能表達（計畫 R2）。我們的全微觀在 E-M1 延到 M2（裁定 F5），新中觀 LTM 見下方「M1 新中觀」。

SUMO meso-LTM 與 LIFT 的差距（設計 §8.5 E-M1 的問題，未驗證，不下結論）：對 `lift-lwr` 的 MAE/k_j，案例 1 是 0.0491（SUMO MESO 0.1189），案例 2 是 0.0895（SUMO MESO 0.1610）。

### e-m1-case1

案例 `e-m1-case1`，10800 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| fifo | — | done | 2314 | 839.97 | 0 |
| lift-default | 0 | done | 2314 | 1092.06 | 0 |
| lift-lwr | 0 | done | 2314 | 839.63 | 0 |
| sumo-meso | 23423 | done | 2316 | 689.03 | 0 |
| sumo-meso-ltm | 23423 | done | 2316 | 723.18 | 0 |
| sumo-micro | 23423 | done | 2313 | 846.41 | 0 |

Against `lift-lwr`（未驗證（harness-injected demand））:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 24.44 | 0.1833 | 1500 | 2700 | 1 |
| lift-default | 4.76 | 0.0357 | 900 | 900 | 0 |
| sumo-meso | 15.85 | 0.1189 | 1200 | 1500 | 2 |
| sumo-meso-ltm | 6.55 | 0.0491 | 900 | 300 | 1 |
| sumo-micro | 2.20 | 0.0165 | 600 | 300 | 0 |

Against `sumo-micro`:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 25.03 | 0.1877 | 1500 | 2700 | 1 |
| lift-default | 5.78 | 0.0434 | 900 | 1200 | 0 |
| lift-lwr | 2.20 | 0.0165 | 600 | 300 | 0 |
| sumo-meso | 15.50 | 0.1162 | 1200 | 1200 | 2 |
| sumo-meso-ltm | 7.75 | 0.0581 | 900 | 300 | 1 |

| absent engine | reason |
| --- | --- |
| full-micro | E-M1 full micro is deferred to M2: it needs a SUMO-net to Junction map generator (ruling F5) |

### e-m1-case2

案例 `e-m1-case2`，3600 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| fifo | — | done | 2498 | 253.79 | 0 |
| lift-default | 0 | done | 2498 | 280.10 | 0 |
| lift-lwr | 0 | done | 2498 | 280.09 | 0 |
| sumo-meso | 23423 | done | 2498 | 318.03 | 0 |
| sumo-meso-ltm | 23423 | done | 2498 | 318.03 | 0 |

Against `lift-lwr`（未驗證（harness-injected demand））:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 44.20 | 0.3315 | 0 | 300 | 1 |
| lift-default | 0.01 | 0.0001 | 0 | 0 | 0 |
| sumo-meso | 21.47 | 0.1610 | 0 | 0 | 1 |
| sumo-meso-ltm | 11.93 | 0.0895 | 0 | 0 | 1 |

| absent engine | reason |
| --- | --- |
| full-micro | E-M1 full micro is deferred to M2: it needs a SUMO-net to Junction map generator (ruling F5) |

### e-m2-lift-sample

案例 `e-m2-lift-sample`，10800 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| lift-default | 0 | done | 4349 | 769.88 | 0 |
| lift-default | 1 | done | 4348 | 764.92 | 0 |
| lift-default | 2 | done | 4348 | 790.24 | 0 |
| lift-default | 3 | done | 4345 | 777.15 | 0 |
| lift-default | 4 | done | 4346 | 776.94 | 0 |
| lift-lwr | 0 | done | 4349 | 556.35 | 0 |
| lift-lwr | 1 | done | 4348 | 549.49 | 0 |
| lift-lwr | 2 | done | 4348 | 568.70 | 0 |
| lift-lwr | 3 | done | 4345 | 561.03 | 0 |
| lift-lwr | 4 | done | 4347 | 556.17 | 0 |

Seed summary (mean [95% CI], t distribution):

| engine | n | completed | mean travel time (s) |
| --- | --- | --- | --- |
| lift-default | 5 | 4347.2 [4345.2, 4349.2] | 775.83 [763.97, 787.69] |
| lift-lwr | 5 | 4347.4 [4345.5, 4349.3] | 558.35 [549.54, 567.16] |

Against `lift-lwr`:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| lift-default-s0 | 4.68 | 0.0351 | 900 | 1200 | 0 |
| lift-default-s1 | 4.74 | 0.0355 | 300 | 1200 | 0 |
| lift-default-s2 | 4.35 | 0.0326 | 600 | 900 | 0 |
| lift-default-s3 | 5.02 | 0.0377 | 600 | 1200 | 0 |
| lift-default-s4 | 4.35 | 0.0327 | 300 | 1200 | 0 |

| absent engine | reason |
| --- | --- |
| fifo | MesoNetwork has one successor per section (research/meso-network.mjs:29-33); routes diverge at 10003 |

## M1 新中觀：E-M1、E-M2

新中觀是 `MesoLtmNetwork`，一個 LIFT 類的逐車 LTM，帶回傳空位（`research/meso-ltm-network.mjs`）。`runMesoCase(case, { model: "ltm" })` 把情境對應到它（`research/meso-case-run.mjs`）：

- 每段帶全部下游，每輛車照自己的路線走。
- 轉向下游的放行間隔是 `1/(轉向容量 · 車道數)`。
- 外部來源的儲存與空位都不設上限（`storage: null`、`hole_ticks: null`，同 LIFT `link.py:54-55`）。
- 號誌轉成 `held_exits`。
- 每段帶 `fd_sha256`。

全部結果都是 unvalidated（設計 §8.3）。V1、V2 是目標（設計 §8.4），本節照量到的值寫，不往門檻調。

```bash
node research/meso-compare-cli.mjs run --experiment e-m1-case1 --engines fifo,ltm,lift-lwr,lift-default,sumo-meso,sumo-meso-ltm,sumo-micro --out .junction-env/results/meso-compare/m1-e-m1-case1
node research/meso-compare-cli.mjs run --experiment e-m1-case2 --engines fifo,ltm,lift-lwr,lift-default,sumo-meso,sumo-meso-ltm --out .junction-env/results/meso-compare/m1-e-m1-case2
node research/meso-compare-cli.mjs run --experiment e-m2 --engines fifo,ltm,lift-lwr,lift-default --seeds 0,1,2,3,4 --out .junction-env/results/meso-compare/m1-e-m2
```

- 紀錄所在的 commit：案例 1 在 `f8ba5f5`，案例 2 與 E-M2 在 `dd5d026`。兩個 commit 的比較器程式相同，紀錄的 `git_dirty` 都是 false。
- 重現檢查（設計 §8.3）：案例 1 以同設定重跑一次（`m1-e-m1-case1-rerun`），7 個引擎的 `series.json` sha256 全部相同。
- 所有執行的守恆違反數都是 0。

| 目標 | 實驗 | 結果 | 量到的值 |
| --- | --- | --- | --- |
| V1 | E-M1 案例 1 | **通過** | MAE/k_j 1.3×10⁻⁸（密度 MAE 1.7×10⁻⁶ veh/km/lane），起始與消散差 0 s，unmatched 0；2,314 輛的離開時刻與 `lift-lwr` 逐車相同 |
| V1 | E-M1 案例 2 | **通過** | MAE/k_j 0.0023，起始與消散差 0 s，unmatched 0 |
| V1 | E-M2，5 個種子 | **通過**（每個種子都通過，計畫 R16） | MAE/k_j 平均 0.0035，95% CI [0.0021, 0.0050]（t 分布，n ＝ 5，寬 0.0029）；5 個種子的最大起始差或消散差都是 300 s，正好等於門檻 |
| V2 | E-M1 案例 1 | **通過** | 對 `sumo-micro` 的密度 MAE：ltm 2.20、fifo 25.03、sumo-meso 15.50 veh/km/lane |

### 偏離的方向與原因

V1 雖然通過，殘差仍記在這裡。

**案例 2**：ltm 的平均旅行時間比 `lift-lwr` 長 2.87 s（282.96 對 280.09 s）。原因已經測過，是時間取整的方向不同：

- 我們的 `toTicks` 把行駛時間 L/v_f 與空位回傳時間 L/w 向上取整到 0.01 s（「轉換後的路段不比 FD 快」，`research/section-fd.mjs`）。
- LIFT 把事件時刻四捨五入到 0.01 s（`model.py` 的 `round(…, 2)`）。

在 scratchpad 把兩者都改成四捨五入後重跑，密度 MAE 變成 0.000，平均旅行時間 280.09 s，與 LIFT 相同。只改其中一項時，MAE 各剩約一半：只改空位是 0.178，只改行駛時間是 0.140。`toTicks` 不改，因為向上取整是 §6.1 的保守約定，而這裡的差只有 V1 門檻的 2.3%。

**E-M2**：ltm 每個種子都比 `lift-lwr` 慢 0.18–0.73 s，原因還沒分離出來。

- 取整已經排除：同樣的四捨五入版本在種子 0 的結果一字不差（MAE 0.569）。
- 可能的來源是同一時刻的匯流，尚未驗證。LIFT 在一個事件步內先算好供給，再處理所有同時刻的事件，所以兩條上游可以在同一個 0.01 s 都進入同一段。我們每段每步只收一輛，並依拓撲順序與輪替決定（設計 §6.7）。

**E-M2 的時刻差**：5 個種子全部的最大起始差或消散差都等於 300 s 門檻。這是一個聚合區間的跳動；門檻是包含的，所以算通過，但每個種子的 V1 時刻餘裕都是零。

### 檢定力（設計 §7.4）

E-M2 只有 n ＝ 5 個種子，t 分布的自由度是 4，CI 寬 0.0029，約為平均值的 82%。MAE/k_j 離 0.10 的門檻很遠，所以結論不受區間寬度影響。但這 5 個種子不足以說 LTM 與 LIFT「顯著」相同或不同。

### 沿用的計畫裁定

- **R4**：V1 的 LIFT 臂是「純 LWR」：`SECOND_HEADWAY = THIRD_HEADWAY = MIN_HEADWAY_STRAIGHT`，關掉起步延遲。`lift-default` 照跑並列出。
- **R5**：比較器的步長是 0.01 s，同 LIFT 的 `round(…, 2)`。混合世界仍用 0.1 s。
- **R16**：E-M2 的 V1 要 5 個種子全部通過（`judgeV1Seeds`，`research/meso-metrics.mjs`）。

LIFT 只是對照組，不是真值（設計 §2 反目標）。V1 通過只說明我們的實作與 LIFT 一致，不說明它接近現地。案例 1、2 的 LIFT 格是「未驗證（harness-injected demand）」。

### e-m1-case1（M1）

案例 `e-m1-case1`，10800 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| fifo | — | done | 2314 | 839.97 | 0 |
| lift-default | 0 | done | 2314 | 1092.06 | 0 |
| lift-lwr | 0 | done | 2314 | 839.63 | 0 |
| ltm | — | done | 2314 | 839.63 | 0 |
| sumo-meso | 23423 | done | 2316 | 689.03 | 0 |
| sumo-meso-ltm | 23423 | done | 2316 | 723.18 | 0 |
| sumo-micro | 23423 | done | 2313 | 846.41 | 0 |

Against `lift-lwr`（未驗證（harness-injected demand））:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 24.44 | 0.1833 | 1500 | 2700 | 1 |
| lift-default | 4.76 | 0.0357 | 900 | 900 | 0 |
| ltm | 0.00 | 0.0000 | 0 | 0 | 0 |
| sumo-meso | 15.85 | 0.1189 | 1200 | 1500 | 2 |
| sumo-meso-ltm | 6.55 | 0.0491 | 900 | 300 | 1 |
| sumo-micro | 2.20 | 0.0165 | 600 | 300 | 0 |

Against `sumo-micro`:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 25.03 | 0.1877 | 1500 | 2700 | 1 |
| lift-default | 5.78 | 0.0434 | 900 | 1200 | 0 |
| lift-lwr | 2.20 | 0.0165 | 600 | 300 | 0 |
| ltm | 2.20 | 0.0165 | 600 | 300 | 0 |
| sumo-meso | 15.50 | 0.1162 | 1200 | 1200 | 2 |
| sumo-meso-ltm | 7.75 | 0.0581 | 900 | 300 | 1 |

V1（ltm 對 lift-lwr）：**pass**；MAE/k_j 0.0000（門檻 0.1），起始差 0 s、消散差 0 s（門檻 300 s），unmatched 0。

V2（對 sumo-micro 的密度 MAE，veh/km/lane）：**pass**；ltm 2.20、fifo 25.03、sumo-meso 15.50。

| absent engine | reason |
| --- | --- |
| full-micro | E-M1 full micro is deferred to M2: it needs a SUMO-net to Junction map generator (ruling F5) |

### e-m1-case2（M1）

案例 `e-m1-case2`，3600 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| fifo | — | done | 2498 | 253.79 | 0 |
| lift-default | 0 | done | 2498 | 280.10 | 0 |
| lift-lwr | 0 | done | 2498 | 280.09 | 0 |
| ltm | — | done | 2498 | 282.96 | 0 |
| sumo-meso | 23423 | done | 2498 | 318.03 | 0 |
| sumo-meso-ltm | 23423 | done | 2498 | 318.03 | 0 |

Against `lift-lwr`（未驗證（harness-injected demand））:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| fifo | 44.20 | 0.3315 | 0 | 300 | 1 |
| lift-default | 0.01 | 0.0001 | 0 | 0 | 0 |
| ltm | 0.31 | 0.0023 | 0 | 0 | 0 |
| sumo-meso | 21.47 | 0.1610 | 0 | 0 | 1 |
| sumo-meso-ltm | 11.93 | 0.0895 | 0 | 0 | 1 |

V1（ltm 對 lift-lwr）：**pass**；MAE/k_j 0.0023（門檻 0.1），起始差 0 s、消散差 0 s（門檻 300 s），unmatched 0。

| absent engine | reason |
| --- | --- |
| full-micro | E-M1 full micro is deferred to M2: it needs a SUMO-net to Junction map generator (ruling F5) |

### e-m2-lift-sample（M1）

案例 `e-m2-lift-sample`，10800 s，比較區間 300 s；全部 unvalidated（spec §8.3）。

| engine | seed | status | completed | mean travel time (s) | conservation violations |
| --- | --- | --- | --- | --- | --- |
| lift-default | 0 | done | 4349 | 769.88 | 0 |
| lift-default | 1 | done | 4348 | 764.92 | 0 |
| lift-default | 2 | done | 4348 | 790.24 | 0 |
| lift-default | 3 | done | 4345 | 777.15 | 0 |
| lift-default | 4 | done | 4346 | 776.94 | 0 |
| lift-lwr | 0 | done | 4349 | 556.35 | 0 |
| lift-lwr | 1 | done | 4348 | 549.49 | 0 |
| lift-lwr | 2 | done | 4348 | 568.70 | 0 |
| lift-lwr | 3 | done | 4345 | 561.03 | 0 |
| lift-lwr | 4 | done | 4347 | 556.17 | 0 |
| ltm | 0 | done | 4349 | 556.82 | 0 |
| ltm | 1 | done | 4348 | 550.22 | 0 |
| ltm | 2 | done | 4348 | 569.03 | 0 |
| ltm | 3 | done | 4345 | 561.42 | 0 |
| ltm | 4 | done | 4347 | 556.35 | 0 |

Seed summary (mean [95% CI], t distribution):

| engine | n | completed | mean travel time (s) |
| --- | --- | --- | --- |
| lift-default | 5 | 4347.2 [4345.2, 4349.2] | 775.83 [763.97, 787.69] |
| lift-lwr | 5 | 4347.4 [4345.5, 4349.3] | 558.35 [549.54, 567.16] |
| ltm | 5 | 4347.4 [4345.5, 4349.3] | 558.77 [550.10, 567.44] |

Against `lift-lwr`:

| run | density MAE (veh/km/lane) | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| lift-default-s0 | 4.68 | 0.0351 | 900 | 1200 | 0 |
| lift-default-s1 | 4.74 | 0.0355 | 300 | 1200 | 0 |
| lift-default-s2 | 4.35 | 0.0326 | 600 | 900 | 0 |
| lift-default-s3 | 5.02 | 0.0377 | 600 | 1200 | 0 |
| lift-default-s4 | 4.35 | 0.0327 | 300 | 1200 | 0 |
| ltm-s0 | 0.57 | 0.0043 | 0 | 300 | 0 |
| ltm-s1 | 0.69 | 0.0052 | 300 | 300 | 0 |
| ltm-s2 | 0.35 | 0.0027 | 0 | 300 | 0 |
| ltm-s3 | 0.36 | 0.0027 | 300 | 0 | 0 |
| ltm-s4 | 0.37 | 0.0028 | 0 | 300 | 0 |

V1（ltm 對 lift-lwr，5 個種子，全部通過才算通過）：**pass**；MAE/k_j 平均 0.0035，95% CI [0.0021, 0.0050]。

| seed run | pass | MAE/k_j | max onset diff (s) | max dissipation diff (s) | unmatched |
| --- | --- | --- | --- | --- | --- |
| ltm-s0 | pass | 0.0043 | 0 | 300 | 0 |
| ltm-s1 | pass | 0.0052 | 300 | 300 | 0 |
| ltm-s2 | pass | 0.0027 | 0 | 300 | 0 |
| ltm-s3 | pass | 0.0027 | 300 | 0 | 0 |
| ltm-s4 | pass | 0.0028 | 0 | 300 | 0 |

| absent engine | reason |
| --- | --- |
| fifo | MesoNetwork has one successor per section (research/meso-network.mjs:29-33); routes diverge at 10003 |

## M1 E-M3：−6.6% 消融

E-M3 是設計 §8.5 的 2×2×2 因子實驗，全部用新中觀 LTM。三個因子如下：

- 空位回傳：開或關。關的時候 `hole_ticks: null`，下游放行的空間同一步就回到上游。
- 封道：有或無。
- 中觀速度 v_f：名義 13 m/s，或開放微觀執行的空間平均速度（見下）。

需求固定，種子 47，8 臂的 `demand_sha256` 相同（`b9a28cde…`）。程式在 `research/meso-ablation.mjs`。紀錄在 commit `4bff605`，`git_dirty` false，JavaScript 核心，`summary.json` 是 `junction-result-v1`。全部結果都是 unvalidated（設計 §8.3）。

```bash
node research/meso-ablation.mjs --out .junction-env/results/meso-compare/m1-e-m3
```

**開放微觀執行的空間平均速度**：12.236 m/s。

- 算法：全微觀不封道執行中，960 次完整車道通過的 Σ 長度 ／ Σ 時間。一次完整通過是同一輛車從 `lane_enter` 到下一個 `lane_enter` 或 `despawn`。每趟的第一條車道從生成點起算，不算完整通過。
- 它不是自由流速度：它包含車輛之間的互動（跟車、合流），是所有通過的平均。
- 它是在參考值上、樣本內校準 v_f：取自 V3 評分所用的同一份種子 47 需求的全微觀執行。因此不封道臂與全微觀相符是構造上的結果。
- 這樣的校準是否允許，要等使用者 2026-11-26 決定的明確規則（見下方 V3）。

R13 的回堵波速 w ＝ C/(k_j − C/v_f) 要求 v_f > C/k_j，否則 `createExplorationTrial` 丟出 `InvalidMesoSpeed`。各放行間隔下的值如下：

| 放行間隔 | C/k_j (m/s) | 13 m/s 時的 w (m/s) | 12.236 m/s 時的 w (m/s) | 400 m 段的空位步數（13／12.236） |
| --- | ---: | ---: | ---: | ---: |
| 15 步（一般路段） | 5.333 | 9.043 | 9.454 | 443／424 |
| 19 步（隧道） | 4.211 | 6.228 | 6.419 | 643／624 |

**對照基準**：HEAD 上的全微觀與 FIFO 混合。FIFO 混合等於 `runExplorationComparison(createExplorationTrial())`。

| 20 分鐘合成案例 | 全微觀 | FIFO 混合 | 差 |
| --- | ---: | ---: | ---: |
| 封道，平均旅行時間（s） | 423.403 | 395.449 | −27.954 s（−6.60%） |
| 不封道，平均旅行時間（s） | 363.268 | 349.746 | −13.522 s（−3.72%） |

HEAD 的全微觀與 `docs/exploration-corridor.md` 表中的值差 +0.1 s：封道平均 423.4 對 423.3，第 90 百分位 536.2 對 536.1，不封道 363.3 對 363.2。JavaScript 與 C++ 核心在 HEAD 給出相同的 423.403 s。FIFO 混合與文件一致（395.4、349.7）。封道增量在 HEAD 是 −14.43 s（文件推導為 −14.4 s，設計 §3.3）。

| arm | 空位回傳 | 封道 | 中觀速度 (m/s) | 平均旅行時間 (s) | 第 90 百分位 (s) | 對全微觀誤差 | 段內最高占用 (車＋空位)/儲存 | 滿載的步數 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| holes-on/closure/nominal | 開 | 有 | 13.000 | 395.45 | 514.9 | -6.60% | 0.98 | 0 |
| holes-on/closure/measured | 開 | 有 | 12.236 | 415.53 | 528.3 | -1.86% | 1.00 | 106 |
| holes-on/open/nominal | 開 | 無 | 13.000 | 349.75 | 353.4 | -3.72% | 0.42 | 0 |
| holes-on/open/measured | 開 | 無 | 12.236 | 363.45 | 367.1 | +0.05% | 0.42 | 0 |
| holes-off/closure/nominal | 關 | 有 | 13.000 | 395.45 | 514.9 | -6.60% | 0.34 | 0 |
| holes-off/closure/measured | 關 | 有 | 12.236 | 415.52 | 528.3 | -1.86% | 0.36 | 0 |
| holes-off/open/nominal | 關 | 無 | 13.000 | 349.75 | 353.4 | -3.72% | 0.24 | 0 |
| holes-off/open/measured | 關 | 無 | 12.236 | 363.45 | 367.1 | +0.05% | 0.24 | 0 |

8 臂都完成 96 趟，守恆斷言每步通過。「滿載的步數」是任一中觀段「車＋空位 ≥ 儲存」的步數。只有在這個狀態下，空位才會改變收車（`canReceive`）。

### 空位回傳幾乎解釋不了封道增量（負面結果）

封道增量的算法是「封道時（混合 − 全微觀）」減去「不封道時（混合 − 全微觀）」：

| 速度 | 空位開 | 空位關 | 空位找回的量 |
| --- | ---: | ---: | ---: |
| 名義 13 m/s | −14.43 s | −14.43 s | 0.00 s |
| 開放微觀空間平均 12.236 m/s | −8.05 s | −8.06 s | 0.007 s（96 趟中只有 2 趟的離開時刻不同） |

名義速度下，空位開的 LTM、空位關的 LTM 和 FIFO 中觀的 96 趟離開時刻完全相同。

**中觀裡的瓶頸**：解封的 `chunk:47:2:main` 與下一段 `chunk:47:3:main` 都是隧道段，放行間隔 19 步，即 1.9 s 的瓶頸；其餘段是 15 步。兩種中觀處理這個瓶頸的方式不同：

- FIFO：隊列排進 chunk 2 段內。chunk 2 的最高在段車數是 24，其他下游段是 17。
- LTM：同樣的流量在入口就被入口放行間隔節流。chunk 2 的最高在段車數是 17，下游中觀最多有 8 趟在 `pending` 等進入。
- 空位只在段內有隊列、「車＋空位」到達儲存時才會延後收車（`canReceive`）。這裡的 LTM 在入口節流，段內沒有隊列；空位開時最高占用 0.98（名義）與 1.00（12.236 m/s），12.236 m/s 時有 106 步滿載，也只改變了 2 趟。

**這個案例沒有偵測空位效果的檢定力**：封道隊列排在微觀窗口裡（全微觀與混合的停等峰值都是 37，`docs/exploration-corridor.md` 表），中觀的瓶頸又在入口被節流。所以這裡的零結果，對「中觀段內形成隊列時空位有沒有作用」沒有任何含意。設計 §3.3 的假設（「沒有回傳空位」是封道增量的來源）在這個案例上不成立，但這個案例也測不到空位。

E-M1 的 LTM 與 FIFO 差距也不能當成純粹的空位效果：E-M1 沒有空位關的臂，兩者除了空位，還差在 LTM 的入口放行間隔等規則（`research/meso-ltm-network.mjs` 與 `research/meso-network.mjs`）。

### 其餘偏差

- **速度 v_f**：換成開放微觀執行的空間平均速度後，不封道的誤差從 −3.72% 變成 +0.05%（構造上相符），封道從 −6.60% 變成 −1.86%。封道增量也從 −14.43 s 縮到 −8.05 s：中觀變慢後，解封後的車隊在下游中觀走得較慢。
- **解封後的放行**：剩下約 −8 s，有一個量到但沒分離的因素，是解封後的交接時刻與間隔。
  - 全微觀：解封（第 4650 步）後第一輛車在第 4664 步進入封閉車道，前 25 輛平均間隔 1.66 s。
  - 混合：第 4651 步就開始交接出微觀窗口，前 25 次平均間隔 1.50 s（各間隔 11–23 步不等）。這個間隔不是某個固定的中觀放行間隔：FIFO 臂把車收進段內，LTM 臂則讓車在入口 `pending` 等 19 步的入口間隔。

### V3、P-5 與沿用的裁定

**V3**（設計 §8.4，取自 AV 設計 T2；目標）在名義臂 `holes-on/closure/nominal` 上評分；`holes-on/closure/measured` 是樣本內校準，另列。依序是：

1. 名義、未校準的速度 13 m/s：誤差 −6.60%，**不通過**。
2. 用在參考值上樣本內校準的 v_f：誤差 −1.86%，在 5% 以內。這個速度是同一份需求、種子 47 全微觀不封道執行的空間平均速度，所以不封道臂相符是構造上的結果。
3. 改善來自速度：空位關的臂也是 −1.86%，所以這不是支持 LTM 或空位的證據。
4. 這樣的校準是否允許，要等使用者 2026-11-26 決定的明確規則。

只有一個種子、一個決定性情境（n ＝ 1，不顯示 CI，設計 §8.3）。全部 unvalidated。

**機器可讀的格式（最終複審 I1，本次未重跑）**：`scoreAblation` 現在輸出
- `v3: { arm: "holes-on/closure/nominal", error, threshold, pass, basis }`：這次的值是 error −0.0660、pass false；
- `v3_calibrated_in_sample: { arm: "holes-on/closure/measured", error, within_5pct, admissible: null, basis }`：error −0.0186，within_5pct true，admissible 為 null，等使用者的規則。

`summary.json` 的指標改名：`v3_pass` → `v3_nominal_pass`、`v3_error` → `v3_nominal_error`、`headline_mean_travel_s` → `v3_nominal_mean_travel_s`（名義臂），另加 `in_sample_calibrated_error` 與 `in_sample_mean_travel_s`；沒有任何欄位會因樣本內校準而讀成 1。CLI 印出「V3 fail (nominal −6.60%); −1.86% only with in-sample v_f, admissibility pending」。

磁碟上的 `ablation.json` 與 `summary.json`（`.junction-env/results/meso-compare/m1-e-m3`）是 commit `4bff605` 的紀錄，沒有重跑，仍是舊格式：`v3` 指向 measured 臂，`v3_pass` 為 1。以本節與上面四點為準；兩個臂的 `error_vs_micro` 在舊紀錄裡都有，數值相同。

**P-5**（設計 §9，量測後定，不是主張）：在 E-M1 案例 1（9 段，1,080,000 步，0.01 s）上，`runMesoCase` 取 3 次的中位數。

- FIFO：2,693 ms，2.49 µs／步。
- LTM：3,049 ms，2.82 µs／步。
- LTM／FIFO 比值 1.13。

單執行緒 JavaScript，本機 32 核，量測時 load average 約 1.7–2.1，只在 CLI 量牆鐘時間（`stepCost`）。

**沿用的計畫裁定**：
- R13：走廊 LTM 的 w 由合成 FD 推得（k_j ＝ 1/8 veh/m，C ＝ 1/放行間隔，v_f ＝ 名義速度或開放微觀執行的空間平均速度）。這個 FD 是合成實驗的設定，不是擬合值。
- R16：原本 V3 的 headline 臂是空位開、開放微觀空間平均速度。最終複審 I1 改為：V3 在名義速度臂上評分，量測速度臂另列為樣本內校準。8 臂全部列出。
- 決定紀錄 Q7：新中觀通過 M2 的現地門檻前，FIFO 仍是混合世界的預設。
