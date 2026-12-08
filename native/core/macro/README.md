# 巨觀（CTM）連結：v0.8 T5

這個目錄放 v0.8 的巨觀模型。「連結與邊界」部分（T5，G18 前半）：一條路段切成等長的胞，用 Lebacque 的需求（sending）與供給（receiving）算胞間流量。「節點模型」部分（T6，G18 後半）：把連結接成網路的合流、分流與一般節點。中觀交接（T7）之後加進來。

## 範圍（v1 的限制，照實寫）

- 基本圖（FD）只有**三角形或梯形頂**：自由枝 `v_f·k`、頂部平台 `capacity`、壅塞枝 `w·(k_j − k)`；`capacity` 不得高於三角形頂點 `v_f·w·k_j/(v_f+w)`，超過就載入失敗。
- **沒有容量驟降**（capacity drop）、**沒有多車種**（沒有 PCE 換算）、沒有隨時間變的 FD、沒有車道級動態。
- 步長規則：`dx ≥ max(v_f, w)·dt`（CFL，Courant 條件，K-418）。違反就在載入時拒絕，不會算出假震波。`dx = v_f·dt` 是 CFL 剛好等於 1 的格；`dt` 更小是合法但擴散較大的格。
- 和 JS 無關：標頭與實作只用標準函式庫；CLI 自己編 yyjson，不連結 `junction_core_lib`（計畫 D1、D20）。`world.cpp` 等既有檔一行都沒改。

## 程式介面（`ctm.h`）

- `LinkFd { v_f, w, k_j, capacity }`：每車道。`validate_fd` 拒絕非有限、非正值與超過頂點的容量。
- `CtmLink(fd, length_m, dx_m, dt_s, lanes = 1)`：`length_m` 必須是 `dx_m` 的整數倍；密度、流量都是整條連結的總量（車道數乘上去）。
- `step(inflow_limit, outflow_limit)`：兩個參數是邊界的**上限**（veh/s），實際通過量是 `min(上限, 首胞供給量)` 與 `min(上限, 末胞需求量)`；內部各界面是 `min(S_{i−1}, R_i)`；`k_i += dt/dx·(q_in − q_out)`。回傳實際的入流與出流。
- `boundary_sending()`、`boundary_receiving()`：末胞可送出、首胞可接收的流量，節點與交接用。
- `n_in()`、`n_out()`、`stored_veh()`：實數帳。**帳的恆等式** `Σ k_i·dx = 初始 + N_in − N_out` 在每一步成立（誤差只有浮點加總）。
- 迭代順序固定（胞 0 往上），沒有雜湊容器，同樣輸入得到同樣位元組。

## CLI

```
junction_macro_cli case <case.json | ->
```

案例（`schema: "junction-macro-case-v1"`，未知鍵一律拒絕）：

| 欄位 | 意義 |
| --- | --- |
| `fd` | `v_f_mps`、`w_mps`、`k_j_veh_per_m_lane`、`capacity_veh_per_s_lane`（每車道） |
| `link` | `length_m`、`dx_m`、`dt_s`、`lanes`（選用，預設 1） |
| `initial` | 由上游往下游的分段 `[{ "to_m": …, "density_veh_per_m": … }]`，`to_m` 是 `dx_m` 的倍數，最後一段等於 `length_m` |
| `inflow_veh_per_s`、`outflow_veh_per_s` | 邊界上限；省略表示不設上限（仍受端胞本身限制） |
| `steps`、`record_stride` | 步數與記錄間隔（第 0 步與最後一步一定記錄） |

輸出一份 JSON：`records[]`，每筆有 `step`、`t_s`、每胞 `density`、這一步的 `q_in`、`q_out`、累積 `n_in`、`n_out`。數字用最短可還原的十進位寫出。任何錯誤是 stderr 一行、結束碼 1、stdout 空白。

## 驗證

`research/v08/ctm-analytic.test.mjs`（需要 `JUNCTION_MACRO_CLI`）對**獨立於 C++ 的解析解**（`research/v08/ctm-analytic.mjs`）量震波速度、扇形波剖面、靜止震波、帳的守恆、密度界與 CFL 拒絕。容差與輸入都讀 `research/v08/tolerances.json`（K-415、K-414、K-418）。

梯形頂的 FD 沒有連續的扇形波：從壅塞往自由流的解是一串接觸間斷（速度 `−w`、`0`、`v_f`）加兩個平台，所以扇形波檢查實際上比對的是分段常數剖面，數值擴散集中在 `−w` 那一道波。結果與限度見 `docs/superpowers/research/` 的 v0.8 結果文件。

## 節點模型（T6）：「Tampère 類」，不是 Tampère 2011

標頭 `node_model.h`、實作 `node_model.cpp`，純函式 `solve_node(NodeInput) -> NodeOutput`，只用標準函式庫。

**來源狀態（照實寫）：** Tampère 等人 2011（Transportation Research Part B 45(1)）只讀到摘要，全文讀不到（付費牆）；Daganzo 1995 原文也讀不到。規則照 Corthout 2012 博士論文第 4 章（取自 KU Leuven 公開庫，全文讀過）：方程式 (4.7) 到 (4.9)、(4.14) 到 (4.17)、解法 4.3 節；該章 4.1.3 節說明兩進一出退化成 Daganzo 的合流模型、一進兩出退化成分流模型。所以這裡叫「**Tampère 類**」（供給限制的互動規則，優先權比例於容量，分流 FIFO），**不宣稱與 Tampère 2011 等價**。

規則：每個進口 `i` 有需求 `S_i`、優先權 `p_i`（CTM 網路預設用該連結的容量，即「定向容量比例」），每個出口 `j` 有供給 `R_j`，轉向比例 `f_ij`（每列和為 1，容差 1e-9，之後正規化）。

1. 定向優先權 `P_ij = f_ij·p_i`。對每個還有「未固定進口」的出口，`alpha_j = R_j′ / Σ P_ij`（`R_j′` 是供給扣掉已固定進口送去的量）。
2. 取 `alpha` 最小的出口 `j*`。這個出口的進口若 `S_i ≤ alpha_j*·p_i`，需求受限，通過全部需求並先固定；沒有這種進口時，這些進口都供給受限，通過 `alpha_j*·p_i`。
3. 固定的進口從所有出口的名單移除，它的流量依轉向比例從每個出口的供給扣掉（**FIFO**：同一進口去各出口的流量永遠保持轉向比例），重複到沒有未固定進口。
4. 一進一出退化成 `min(S, R)`；合流在供給受限且每個進口需求都不低於其份額時，流量比等於優先權比；需求低於份額的進口通過全部需求，其餘按比例分給別人。

輸出 `in_flow`、`out_flow`、`alpha`（受限出口的縮減因子，沒有受限為 1）。沒有隨機、沒有雜湊容器，進口與出口的排列順序不影響結果（測試以逐一置換驗證，容差 1e-12）。

**限制：** 沒有容量驟降、沒有多車種、沒有隨時間變的優先權；優先權必須為正（零優先權的進口會餓死，載入就拒絕）；節點只有「供給限制」的互動，沒有紅綠燈相位（之後以外部限制接進來）。

### 網路（`CtmNetwork`）

連結以 `add_link` 加入、節點以 `add_node` 接上（一條連結最多一個下游節點、最多一個上游節點，否則拒絕）。每一步：**先讀所有連結的 `boundary_sending()` 與 `boundary_receiving()`，解完所有節點，再讓所有連結前進**，所以結果與節點的處理順序無關。沒接節點的上游端是「進口」（用 `origins` 的流量上限），沒接節點的下游端是「出口」（用 `destinations` 的流量上限）。每條連結的實數帳 `stored = initial + n_in − n_out` 逐步成立，節點兩側的累積流量相等（容差 1e-9 輛）。

### CLI 增加的兩個子命令

```
junction_macro_cli node <nodes.json | ->      一批單一節點
junction_macro_cli network <network.json | -> 連結加節點
```

`node`：`{"schema":"junction-macro-node-v1","nodes":[{"demand":[…],"supply":[…],"turning":[[…]],"priority":[…]}]}`，輸出 `results[]`（`in_flow`、`out_flow`、`alpha`）。`network`：`schema "junction-macro-network-v1"`，欄位 `dt_s`、`fd`（預設基本圖）、`links[{id,length_m,dx_m,lanes,fd?,initial_density_veh_per_m?}]`、`nodes[{id,incoming,outgoing,turning,priority?}]`、`origins[{link,veh_per_s}]`、`destinations[{link,veh_per_s}]`、`steps`、`record_stride`、`record_density`；輸出每筆記錄有每條連結的 `q_in`、`q_out`、`n_in`、`n_out`、`stored` 與每個節點的 `in_flow`、`out_flow`、`alpha`。未知鍵與非有限數一律拒絕（一行 stderr、結束碼 1、stdout 空白）。

### 驗證（T6）

`research/v08/node-model.test.mjs`（需要 `JUNCTION_MACRO_CLI`）：T1 寫的三個手算例與 Corthout 2012 表 4-1 到 4-4 的 4 進 4 出例（容差讀 `research/v08/tolerances.json` 的 `node`），兩個獨立參照實作（`node-model-oracle.mjs`：Corthout 4.3 節演算法的轉寫，與以每個出口一個縮減因子的不動點寫法），10,000 個隨機節點（種子 1）的不變量，與錯誤規則（無 FIFO、需求比例、略過需求檢查）的負對照。

## 交接：CTM｜中觀｜CTM（T7）

`handoff.h`、`handoff.cpp`：`HybridChain` 把 CTM 連結（實數密度）與逐車的中觀網路（整數車）串成一條鏈，段與段之間用 `TransmissionPort`。設計與五個要回答的點見 `docs/superpowers/research/2026-12-11-v08-handoff-design.md`，結果見 `…-v08-handoff.md`。

- 實數到整數埠（CTM 或來源接中觀入口）：入口接收量 `R = min(1/(h·dt), max(0, 空位 − 待進 − 殘量)/dt)` 當作上游 CTM 的出流上限；流量累積到殘量 r，`r ≥ 1 − ε` 才放一輛。
- 整數到實數埠（中觀出口接 CTM 首胞）：緩衝 m 小於 1 才允許中觀放行；m/dt 當作下游 CTM 的入流上限。
- 一個 tick 的順序沿鏈由上游到下游，各端讀 tick 開始的狀態；中觀內部仍是先出口後入口。
- 每個 tick 檢查實數帳、整數帳與兩帳對應；違反以結束碼 3 停止並指出 tick。補償加總只為記帳精度（K-474）。
- CLI：`junction_macro_cli hybrid <case.json | -> [--roundtrip-at <tick>] [--checkpoint-at <tick> --checkpoint-out <file>]`，案例 `schema: "junction-macro-hybrid-v1"`（欄位見 `handoff.cpp` 的 `parse_hybrid_spec`，未知鍵一律拒絕）。輸出每站占用量取樣、每個 CTM 段的最大胞密度與帳的摘要。
- 限制：單車道；相鄰兩段不能同種；沒有微觀窗口；CTM 的 FD 容量預設取中觀取整後的有效容量。
- `junction_macro_lib` 連結 `junction_meso_lib`，兩者共用 `junction_yyjson`（一份 yyjson 符號）。
