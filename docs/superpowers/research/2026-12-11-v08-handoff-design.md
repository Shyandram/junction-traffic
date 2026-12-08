# v0.8 T7：CTM｜中觀｜CTM 交接設計

日期：2026-12-08（計畫日期 2026-12-11）。分支 `v08-t7`。計畫：`docs/superpowers/plans/2026-12-11-v08-scale-algorithms.md` 任務 7。登記：`docs/superpowers/research/2026-12-11-v08-rules-register.md`（K-400 起）。

**這份文件是本任務的第一個提交，實作在它之後。** 文件裡出現的新常數與量測定義，在跑任何交接測試之前，另以新的 K 列登記（K-470 起，第二個提交）；容差只讀 `research/v08/tolerances.json`，不新增、不改。

名詞：CTM 是巨觀的胞傳輸模型（cell transmission model，一條路切成等長的胞，記每胞的車密度）；LTM 是中觀的逐車連結傳輸模型（link transmission model，每輛車是整數，路段有放行間隔與回傳的空位）；FD 是基本圖（流量對密度的關係）；C 是每車道容量；k_c 是臨界密度（容量除以自由流速度）；RH 是 Rankine–Hugoniot，兩個密度狀態之間的震波（隊尾）速度，等於流量差除以密度差。

## 1. 範圍

三段同質路段串接：**CTM（上游）｜中觀（中段）｜CTM（下游）**，另跑交換順序 **中觀｜CTM｜中觀**。兩端各有一個來源（需求流率）與一個終點（供給）。**不含微觀窗口**：CTM 到微觀的直接交接沒有做；微觀側的一致性之後只以 T11 的靈敏度報告呈現（K-426，無選擇）。

三段共用 K-400 的 FD（v_f 25 m/s、w 7.5 m/s、k_j 1/7.5 veh/m/車道），單車道，長度各 1000 m。時間步一律是中觀的 dt = 0.1 s（K-418），CTM 的胞長 `dx = v_f·dt = 2.5 m`（CFL 剛好等於 1）。

## 2. 結構

一個「鏈」由若干段（segment）與段之間的埠（port）組成：

- CTM 段：一條 `CtmLink`。
- 中觀段：一個 `MesoLtmNetwork`，內含一串直線連接的路段（每個 250 m），路徑是這串路段。
- 鏈頭是來源（實數流率），鏈尾是終點（實數的供給上限，或不設限）。

段與段之間只有兩種埠，各自有一個狀態量：

| 埠 | 方向 | 狀態量 | 它做的事 |
| --- | --- | --- | --- |
| `TransmissionPort` 實數到整數 | CTM（或來源）→ 中觀入口 | 殘量 r（veh，小數） | 流量的實數累積過整數才放一輛車進中觀 |
| `TransmissionPort` 整數到實數 | 中觀出口 → CTM 首胞（或終點） | 緩衝 m（veh，小數） | 中觀放出一輛整數車，當作一份質量慢慢流進 CTM 首胞 |

交界規則（設計 §6.2）是 `流量 = min(上游送出, 下游接收)`，**兩側都用「每 tick 的質量」表示**，下面三節分別寫出送出與接收。

## 3. 設計必須回答的五點

### (1) 中觀端口的需求與供給公式（核心）

JS 與 C++ 的 `canReceive` 是布林：路段有空位（`queue + holes < storage`）且距上次進入已過放行間隔。它不是連續量，所以交界要把它換成流率。

**中觀入口的接收量 R_meso（veh/s）**，在每個 tick 開始時由入口路段 e 的狀態算出：

```
c_e   = 1 / (h_e · dt)                       入口放行間隔 h_e（tick）對應的流率
room  = storage_e − (queue_e + holes_e) − pending_e − r      還能收的車量（r 是埠的殘量，已經收下但還沒滿一輛）
R_meso = min( c_e , max(0, room) / dt )
```

意義：空位用完（`room ≤ 0`）接收量為 0，CTM 的末胞被擋住，隊列留在 CTM 那一層（設計 §6.2「隊列留在上游那一層」）；有空位時接收量不超過入口放行間隔允許的流率 c_e，所以埠不會把中觀入口的放行間隔當成不存在。空位在回傳途中（`holes`）時算已占用，上游看不到它（設計 §6.5）。

**CTM 到中觀的流量**：`q = min(S_CTM, R_meso)`，實作上把 R_meso 當成 CTM 上游段的 `outflow_limit` 傳進 `CtmLink::step`，它內部取 `min(限制, 末胞送出量)`。

**累積過整數才放車**：`r ← r + q·dt`；當 `r ≥ 1 − ε`（ε 是浮點容差，K-471）就產生一個到達（車輛 id 依序編號），`r ← r − 1`。到達進入中觀入口路段的 `pending`，該 tick 的中觀步驟照原本規則收下。因為 `q·dt ≤ c_e·dt = 1/h_e`，兩次到達至少隔 `h_e` 個 tick，不會在入口排出假的待進隊列。

**中觀出口的送出量**：中觀出口每 tick 最多放行一輛（放行間隔與車已到達 `ready_tick` 由中觀自己判斷，不改）。埠只決定「這個 tick 允許不允許放行」：

```
outlet_capacity = 1   若緩衝 m < 1 − ε
outlet_capacity = 0   否則
```

放出一輛後 `m ← m + 1`。**CTM 首胞的接收**：CTM 下游段的 `inflow_limit = max(0, m)/dt`，`CtmLink::step` 內部取 `min(限制, 首胞接收量 R_CTM)`，實際流入量 q 使 `m ← m − q·dt`。所以一輛整數車以不超過首胞供給的流率流進 CTM，**不會在一個胞裡堆出超過 k_j 的密度**。這個規則的取捨：緩衝可以同時有最多不到 2 輛車的質量（放行條件是 m < 1），所以埠多出至多約 15 m 的儲存（K-471 把這點列入報告）；換來的是供給不被取整浪費（m 在「剛好排空」的那個 tick 不會閒置），在供給低於中觀容量時流量等於供給。

終點在中觀之後（交換順序的案例）：中觀出口直接放行（`outlet_capacity = 1`，不設緩衝），終點供給不設限。來源在中觀之前：來源流率 λ 當作 S，接收量 R_meso 照上面算。

測試：`v08 handoff: no vehicle is lost or duplicated when a fractional CTM flow crosses into the meso section over 3600 s`；`v08 handoff negative control meso-capacity-0.8C`（負對照，見 (5)）。

### (2) 時間對齊

同一個 dt。一個 tick 的順序（沿著鏈由上游往下游，每一段用「下游端的 tick 開始狀態、上游端的本 tick 新流量」）：

1. 由各端在 tick 開始時的狀態算出所有界限：R_meso（中觀入口的 `room`）、`outlet_capacity`（緩衝 m）、CTM 的 `boundary_receiving()`；
2. 依鏈的順序處理每一段：
   - CTM 段：`step(inflow_limit, outflow_limit)`，`inflow_limit` 取自上游（來源流率，或緩衝 m/dt），`outflow_limit` 取自下游（終點供給，或 R_meso）；
   - 埠更新：實數到整數埠 `r += q·dt` 並可能產生到達；
   - 中觀段：`step({arrivals, outlet_capacity})`，**內部的順序不動：先出口、再入口**（T2 的實作，Ni 等 2026 Algorithm 1），空位先還給上游；
   - 整數到實數埠：`m += 本 tick 的離開數`。
3. 帳檢查（第 (4) 點）。

所以「先出口後入口」在交界也成立：中觀入口看到的 R_meso 是上一個 tick 結束後的空位（這一 tick 才離開的車騰出的空位要 `hole_ticks` 後才回來，不會讓上游在同一 tick 看到）。CTM 的 `step` 內部各界面流量同樣只讀 tick 開始的密度（既有行為）。

測試：`v08 handoff: two runs give the same bytes; checkpoint at tick N and continue gives the same bytes as the uninterrupted run`。

### (3) 取整偏差

中觀把放行間隔以 `ceil` 取整到整數 tick：K-400 的 C = 1/1.67 veh/s/車道，dt = 0.1 s 時 `h = ceil(16.7) = 17`，**有效容量 1/(17·0.1) = 0.5882 veh/s/車道，是名目 0.5988 的 98.2%**（登記表 §5）。登記並**報告**，不調 dt、不調 FD。

交界案例怎麼處理：CTM 的 FD 容量取**中觀取整後的有效容量**（其餘 v_f、w、k_j 仍是 K-400），讓三段的容量一致；這是 K-417 的「容量一致」條件，不是調整，**取整本身不改**。另外有一個**只報告、不判通過**的案例 `rounding-mismatch`：CTM 取名目容量 0.5988，需求 0.99 倍名目（高於有效容量 0.5882、低於名目），預期中觀入口出現慢速的假隊列，量到的偏差如實寫入結果文件，作為「取整偏差造成假隊列」的證據。

測試：`v08 handoff: the effective capacity of the meso section after rounding is reported together with the nominal one, and the report states the ratio`。

### (4) 兩本帳與對應

**實數帳**（設計 §6.4 第 2 條）：來源累積流入 N_src、終點累積流出 N_snk，每個 tick 檢查

```
N_src − N_snk = Σ CTM 的胞內車量 + Σ 埠的 (r 與 m) + Σ 中觀的 (pending + 在段內的車數)
```

誤差 ≤ `conservation.real_abs_veh`（1e-9 輛）。

**整數帳**（第 1 條）：每個中觀段，`到達數 A = 中觀內車數（pending + 在段內）+ 離開數 X`，**必須逐 tick 完全相等**（違反數 0）；整數車不憑空消失、不重複（車輛 id 依序、每個 id 恰好離開一次）。

**兩帳對應**（第 3 條）：

- 實數到整數埠：`A = floor(N_out_上游 + ε)`，且殘量 `r = N_out_上游 − A ∈ [−ε, 1)`；
- 整數到實數埠：`m = X − N_in_下游 ∈ [−ε, 2)`，其中 N_in_下游 是下游 CTM 首胞（或終點）已吸收的實數累積。

任何一條違反就以結束碼 3 停止並指出 tick（只報告，不修補，沿用 T2）。

測試：`v08 handoff: the integer ledger (requested = in CTM + in meso + completed) and the real ledger hold at every step, and the two agree`。

### (5) 0.9／1.1 C 的 C，與兩個 0.8 C 案例

- **C 一律是有效容量 C_eff = 1/(17·0.1) = 0.5882 veh/s**（單車道；取整後的容量，(3) 的有效容量），三段共用。需求 0.9 C、1.1 C 都以它為準，CTM 的 FD 容量也是它。
- **正對照 `no-queue-0.9C`**：三段、需求 0.9 C_eff、3600 s。通過條件：任何 CTM 胞的密度在任何 tick 都不超過 k_c（容差 `handoff.no_queue_density`，k_c = C_eff/v_f）；任何中觀路段的 60 s 格平均占用量除以路段長不超過 k_c。
- **瓶頸案例 `bottleneck-0.8C`**（與負對照分開命名）：下游 CTM 末端的出流上限（末胞供給）是 0.8 C_eff，需求 1.1 C_eff。需求高於容量，上游 CTM 首胞只收得下 C_eff，所以隊尾上游的自由流狀態是 `q_in = C_eff`（k = k_c），壅塞狀態是 `q_b = 0.8 C_eff`、`k_b = k_j − q_b/w`；**預測的隊尾速度** `(q_b − q_in)/(k_b − k_in) = −2.5 m/s`（由 `research/v08/ctm-analytic.mjs` 的 `rankineHugoniot` 算出，不取自 C++ 輸出）。量法同 K-413b（占用量首次越過 (空流 + 壅塞)/2 的時刻，對站中心位置做最小平方斜率），站長 250 m，三段共 12 站，每連續 3 站一個窗口。通過條件：每個窗口的斜率相對預測值的誤差 ≤ `handoff.wave_rel_tol`，且 12 站都有越過時刻、時刻隨上游方向遞增（隊尾真的穿過兩個 CTM 與中觀的邊界）。
- **負對照 `meso-capacity-0.8C`**：中觀段的 FD 容量降為名目的 0.8 倍（放行間隔 `ceil(1/(0.8·C_nom·dt)) = 21` tick），CTM 仍是 C_eff，需求 0.9 C_eff。**必須使正對照的判定程式判為失敗**（中觀入口出現隊列：上游 CTM 末胞密度超過 k_c）。判定程式用同一份函式，所以負對照失敗是在證明這個檢查有鑑別力。

測試：`v08 handoff: at 0.9 times the effective capacity no cell and no meso section exceeds the critical density anywhere on CTM|meso|CTM`；`v08 handoff bottleneck-0.8C: …`；`v08 handoff negative control meso-capacity-0.8C: …`；`v08 handoff: swapping the order CTM|meso|CTM for meso|CTM|meso keeps the same ledger and the same no-false-queue result at 0.9 C`。

## 4. 量測定義與預測（跑之前寫下）

- 取樣：每 10 tick（1 s）記一次每站的占用量（車數）；CTM 站占用量 = 站內各胞密度乘 dx 的總和；中觀站占用量 = 該路段 `queue` 內的車數（不含 holes，同 K-441）。CTM 的「任何胞任何 tick 的最大密度」另在 C++ 內逐 tick 累積，輸出為整段的最大值，不靠取樣。
- 預測（解析，與 C++ 輸出無關）：C_eff = 0.5882 veh/s；k_c = 0.02353 veh/m；RH 隊尾速度 −2.5 m/s；需求 0.9 C_eff 時中觀站的平均占用量約 λ·(250/25) = 5.29 輛，低於 k_c·250 = 5.88；瓶頸案例的前緣在約 120 s 到達終點，隊尾通過各站中心的預期時刻約 170 s（D4）起每站加 100 s；中觀名目對有效容量比 98.2%。
- 我預期可能出問題的地方（寫在跑之前，任何一項都不會用來調常數）：(a) 緩衝規則讓 CTM 首胞的流入呈脈衝（流率 C_eff 持續約 17 tick 後空 1 到 2 tick），密度會剛好到 k_c，正對照的容差 1e-9 是為此而留；(b) 中觀站的占用量是整數，取樣值在 5 與 6 之間跳動，所以正對照用 60 s 格平均而不用單點；(c) 隊尾通過中觀與 CTM 的邊界時，斜率窗口可能因埠的最多約 15 m 儲存而略偏，偏多少如實報告。

## 5. 檢查點與決定性

混合鏈提供 `checkpoint()` 與 `from_checkpoint()`：每個 CTM 段的密度、累積 n_in、n_out、步數；每個埠的 r、m 與累積計數；每個中觀段用 `MesoLtmNetwork::checkpoint()`（版本 2）。數字以最短可還原的十進位寫出。CLI 旗標 `--roundtrip-at <tick>`：在該 tick 存檔、讀回、繼續，輸出必須與不中斷的執行逐位元相同。沒有雜湊容器參與迭代順序（中觀沿用 T2 的順序，CTM 由胞 0 往上，埠依鏈的順序）。

## 6. 程式與檔案

- 新增 `native/core/macro/handoff.h`、`handoff.cpp`：`TransmissionPort`、`HybridChain`（段、埠、帳、檢查點）。只依賴標準函式庫、`macro/ctm.h` 與 `meso/meso_ltm.h`、`meso/meso_case.h`。
- `native/core/macro/ctm.{h,cpp}` 加一個還原狀態的函式（`restore_state`），給檢查點用；既有函式的行為不變。
- `native/core/cli/macro_cli.cpp` 加 `hybrid <case.json | ->` 子命令（案例結構 `junction-macro-hybrid-v1`）。
- `native/core/CMakeLists.txt`：新增小型靜態庫 `junction_yyjson`（同樣的編譯選項），`junction_meso_lib` 與 `junction_macro_lib` 改為連結它，不再各自編一份 yyjson；`junction_macro_lib` 連結 `junction_meso_lib`，所以 `junction_macro_cli` 同時有兩個庫而沒有重複的 yyjson 符號。這只改建置結構，T2、T5 的行為不變（要重跑它們的測試證明）。
- 測試：`research/v08/handoff.test.mjs`（需要 `JUNCTION_MACRO_CLI`），判定與量測的 JS 函式放在 `research/v08/handoff-measure.mjs`。
- 不碰：`native/core/world/world.cpp`、`scenario.cpp`、`stream.cpp`、`node_binding.cpp`、`cli/main.cpp`（D1）。

## 7. 沒做的事

- 沒有 CTM 與微觀窗口的直接交接。
- 沒有多車道的埠（車道數為 1；車道縮放在中觀與 CTM 各自已有，埠的公式把 c_e 與 storage 以車道數縮放後即可用，但本任務不測）。
- 沒有掃描或擇優：所有案例的輸入在第二個提交登記，之後不因結果而改；失敗的檢查如實報告。
