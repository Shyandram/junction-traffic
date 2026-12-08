# 逐車 LTM 中觀（C++）

這個目錄是 `research/meso-ltm-network.mjs`（JS 的逐車連結傳輸模型，簡稱 LTM）的 C++ 移植，外加讀情境檔的執行器與命令列工具 `junction_meso_cli`。它是獨立的小型靜態庫 `junction_meso_lib`（自己編譯 yyjson，不連結 `junction_core_lib`），**不進世界、不改任何既有核心檔**（v0.8 計畫 D1、D20）。

## 做什麼

每輛車在每個路段用整數 tick 計時，三條規則和 JS 版逐字對應：

1. 送出（Corthout 2012 式 A.1、A.3）：車進路段後經過 `travel_ticks`（長度除以自由流速度）才能離開，每個路段每 `headway_ticks`（容量的倒數）最多放行一輛。
2. 接收（式 A.2、A.4）：一輛車離開，騰出的空位以「移動空位」（holes）形式在 `hole_ticks`（長度除以回堵波速）之後才回到上游端。這就是回堵波。
3. 同一 tick 先處理出口、再處理入口；同時競爭時依路段清單順序（拓樸序），合流輪替授權。

多下游（分流）、轉向放行間隔、號誌保持（`held_exits`）、封閉段、容量驟降掛點（`blocked_headway_ticks`，預設關）都和 JS 相同。

**「多車道」只是容量與儲存量乘以車道數**（`headway_ticks` 用 1/(C·車道數)、儲存量用 k_j·長度·車道數），沒有車道級的側向動態（計畫 D5）。超車與車種速度是 T3 的選用延伸（見下一節），預設關。

## 選用延伸：超車與車種速度（T3，未簽核的最簡形式）

兩個延伸都只靠新欄位開啟；欄位缺席時輸出位元組與 T2 完全相同（`research/v08/meso-overtaking-baseline.json` 釘住 S1 到 S6 的輸出雜湊，測試比對）。規則定義在登記列 K-430、K-431、K-443，**尚未經 G27 簽核**，日後歸換道分布那一項。

- **超車 `overtaking`**（段的布林欄位，只在車道數至少 2 時可設為真，否則載入就拒絕）：該段佇列在車輛進入時依 (ready_tick, 行程 id) 排序，所以快車可以先離開前面的慢車。放行間隔、空位回傳、容量與儲存的程式碼一行沒改，所以容量照舊。段內領頭車被下游擋住時整段等，不會跳過它。沒有車道級側向動態（計畫 D5）。
- **車種速度 `desired_mps`**（行程的欄位，正數）：該車在每個內部段的行駛 tick 數是 `ceil(L / min(v_f, desired_mps) / dt)`（取整同 `toTicks`）；期望速度高於 v_f 等於 v_f。外部來源段不套用（K-443c）。情境執行器只在情境有任何 `desired_mps` 時才把 `length_m`、`v_f_mps`、`dt_s` 寫進段描述。
- 檢查點只在有值時多寫 `overtaking`、上述三欄與行程的 `desired_mps`；JS 版沒有這些欄位，所以含延伸的檢查點與 JS 不比對。
- 測試：`research/v08/meso-overtaking.test.mjs`。

## 命令列

```
junction_meso_cli case <case.json> [--out <file>] [--occupancy-trace <file>] [--holes off]
                       [--checkpoint-at <tick> --checkpoint-out <file>] [--roundtrip-at <tick>]
                       [--close <路段>@<起>-<迄>]
junction_meso_cli serve <network.json>      # 逐行步進，T9 才做，這裡只是骨架
junction_meso_cli --help
```

- `case`：讀 `junction-meso-case-v1`，輸出 `junction-meso-run-v1`：`{ schema, series, trips, ticks, conservation_violations, sha256 }`。`series` 與 `trips` 的形狀和數值規則同 JS 的 `runMesoCase(case, { model: "ltm" })`（60 s 格的 `mean_vehicles` 與 `exits`、逐車離開時刻）。`sha256` 是其餘內容的摘要，同一輸入兩次執行完全相同。
- 守恆帳：每個 tick 檢查「請求數 = 等待中 + 路網內 + 已離開」，不成立就以結束碼 3 停止並指名 tick（只報告，不修補）。輸入不合法（未知鍵、順序不是拓樸序、行程編號重複等）以結束碼 1 停止，訊息文字與 JS 的 `validateMesoCase` 相同。
- `--holes off`：負對照臂，空位不回傳（空間在同一 tick 還給上游，對應 JS 的 E-M3 臂）。預設是開。
- `--occupancy-trace`：每 tick、每路段的占用量、空位數、放行數與進入數（欄式 JSON，`[tick-1][路段]`），給 K-413 的量測用，不進 parity 比較。
- `--checkpoint-at`：在該 tick 之後寫出檢查點（版本 2，欄位與順序同 JS 的 `checkpoint()`）；`--roundtrip-at`：在該 tick 把網路存成檢查點、讀回、再繼續，輸出必須與不中斷的執行完全相同。
- `--close`：研究用輸入，路段在 tick 區間內不收車（`closed_sections`）；情境檔本身沒有這個欄位。

## 與 JS 版的差別

- 不含 `appendPath`（路網延伸，路段場任務才需要）與舊 FIFO 的 `MesoNetwork`。
- 檢查點裡的行程只帶 `id`、`type`、`request_tick`、`route` 四個欄位；JS 版會原樣帶其他欄位，情境執行器從不產生。
- 數字格式照 ECMAScript 的規則輸出，所以位元組可以和 `JSON.stringify` 的結果逐位元比對。

## 驗證

`research/v08/meso-cpp-parity.test.mjs`（和 JS 逐車、逐格、檢查點相同）與 `research/v08/meso-cpp-analytic.test.mjs`（對閉式解的空位回傳延遲、隊尾速度、放行率、車道縮放、守恆帳；含關掉空位的負對照）。容差只從 `research/v08/tolerances.json` 讀。建置與測試要用 `JUNCTION_MESO_CLI` 指向自己 worktree 的建置。
