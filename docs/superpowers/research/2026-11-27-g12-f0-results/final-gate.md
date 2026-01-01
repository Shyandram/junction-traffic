# G12 F0 final gate（Task 15）

這份是 G12 第 0 期（F0，高速公路基礎）分支 `g12-f0` 的最後閘門紀錄：全套測試與 BASE 的比較、不匯入檢查、JS 與 native 輸出比較，以及交接清單與發現。數字都取自本任務的執行結果、`progress.md` 的裁決行，或各任務的報告與審查；括號裡是裁決編號。

## 0. 本任務的 commit

| commit | 內容 |
| --- | --- |
| `d79f6f9` | Task 15 前置：視窗邊界規則收窄（Task 14 r-m1）、逐步帳的重算測試（r-m2）、CLI 修正（Task 11 carry-review M-2、M-3、M-5） |
| `ea9cf40` | 合併 `origin/main`（`c52f8e3`）。盤點表衝突：main 的 §2.22（AV P2）、§2.23（G26）不動，本分支的 §2.22 改為 §2.25（G27 1b 保留 §2.24）；§10 的 G12 F0 列改指 §2.25，C- 合計 132 條（main 的 121 條含 C-150，加 11 條） |
| `940b38d`、`50dbff9` | 這份文件；provenance.md 與 `freeway-measures.mjs` 註解的措辭修正（M-R2、r-m1）；F0 新增測試的逐項附錄 |
| `G12 F0: final-review fixes`（本文件的最後一版） | 最終審查（`.superpowers/sdd/2026-11-27-g12-f0/final-review.md`）的修正：I-1（F0-T11g′）、I-2（F0-T15b）的程式與測試；I-3～I-5 的文件段落；m-1、m-2、m-4、m-5 的程式或註解；I-4 的兩處程式註解。本文件 §1～§3 的數字是這一版的樹上重跑的結果 |

盤點表裡沒有 Appendix A。在 `docs/`、`research/*.mjs`、結果目錄與規格裡找 `§2.22`～`§2.25` 與 `C-170`～`C-180` 旁的節號，盤點表以外只找到計畫 R21 與 1b、AV P2 計畫各自描述「下一個空的 §2.x」的文字，那些是計畫原文，不改。

## 1. 全套測試（Step 1、Step 2）

- 指令：計畫 Global Constraints 的 SUITE，逐字照用，加 `JUNCTION_PYTHON=~/miniconda3/bin/python3`，`shopt -s globstar`。BASE 的腳本（`.verification/g12-f0/base-run.sh`）沒有開 globstar；兩種展開涵蓋同一組 8 個 `port/` 測試檔（node 會去掉重複的檔名），所以結果可比。
- 樹：合併後的 `ea9cf40`。node v24.22.3。native 模式用 `$NB/junction_core.node`，sha256 `73b6318d…7efc11`，與 `BASE.txt` 相同。`git diff --name-only 6f5bdd8 c52f8e3 -- native physics cosim` 為空，所以 `$NB` 不需要重建。
- 1b 沒有併入 main（派工說明如此；`git grep -l "pre-g27"` 與 `JUNCTION_BEHAVIOUR_LEGACY` 在 `c52f8e3` 的 `*.mjs`／`*.js` 中，排除 `research/fixtures`，都沒有結果），所以是兩種模式，不是四種。
- BASE 是在 `6f5bdd8` 記錄的，合併 `c52f8e3` 之後沒有重新記錄（計畫 Step 2 兩種做法都允許；最終審查 m-6）。所以中立性是拿較舊的 main 加上 main 自己對新檔的紀錄來比。BASE 的 2,596 行全部不變，這一點沒有影響結果。
- 最終審查修正之後，在最後的樹上重跑了兩種模式（下表「最終」兩列）；第一次閘門的結果（`ea9cf40`）保留在表裡。
- 負載：每次執行前等 1 分鐘負載低於 4，兩種模式先後執行，紀錄在 `.verification/g12-f0/t15-run.log`。TAP 在 `.verification/g12-f0/t15-js.tap`、`t15-native.tap`（不進版本控制）。

| 模式 | tests | suites | pass | fail | cancelled | skipped | todo | not ok | 開始負載 | 結束負載 | 起訖 `git status --porcelain` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BASE JS（`BASE.txt`） | 2596 | 0 | 2559 | 0 | 0 | 37 | 0 | 無 | | | |
| BASE native | 2596 | 0 | 2594 | 0 | 0 | 2 | 0 | 無 | | | |
| 第一次閘門預期 = BASE + 73 + 316 | 2985 | 0 | 2948／2983 | 0 | 0 | 37／2 | 0 | 無 | | | |
| 第一次閘門 JS（`ea9cf40`，17:33–17:59） | 2985 | 0 | 2948 | 0 | 0 | 37 | 0 | 無 | 3.94 | 6.03 | 0／0 |
| 第一次閘門 native（`ea9cf40`，18:01–18:27） | 2985 | 0 | 2983 | 0 | 0 | 2 | 0 | 無 | 3.81 | 5.32 | 0／0 |
| **最終預期 JS** = BASE + 73 + 318 | 2987 | 0 | 2950 | 0 | 0 | 37 | 0 | 無 | | | |
| **最終預期 native** = BASE + 73 + 318 | 2987 | 0 | 2985 | 0 | 0 | 2 | 0 | 無 | | | |
| **最終 JS**（最終審查修正後的樹，18:56–19:20） | 2987 | 0 | 2950 | 0 | 0 | 37 | 0 | 無 | 0.42 | 4.73 | 修正未提交前 9／10（只有本次修正的檔） |
| **最終 native**（同一棵樹，19:21–19:48） | 2987 | 0 | 2985 | 0 | 0 | 2 | 0 | 無 | 3.90 | 4.54 | 10／10 |

最終兩列是在 `G12 F0: final-review fixes` 提交之前、同一份工作樹上跑的；porcelain 的 9／10 行就是這個 commit 的檔案（程式與測試 9 個，第 10 個是執行中才改的本文件），執行期間程式與測試沒有改動。紀錄在 `.verification/g12-f0/fr-run.log`，TAP 在 `fr-js.tap`、`fr-native.tap`。

結束負載是本身這次執行造成的（node 平行跑測試檔）。

### 比較方法

- 照 Global Constraints：以 `sed -E 's/^( *)(not )?ok [0-9]+ /\1\2ok /'` 去掉 TAP 的編號，比 `not ok` 清單與 `# tests`、`# suites`、`# pass`、`# fail`、`# cancelled`、`# skipped`、`# todo`。
- 順序：把去掉編號的結果行（`^ *(not )?ok `）拿 BASE 與本次做 `diff`。兩種模式的刪除行（`<`）都是 0，所以 BASE 的 2,596 行依原來的順序全部留在本次的輸出裡，每一行的結果（ok／not ok、SKIP 標記）不變，也就是每個 BASE 測試在原檔中的順序與結果都相同。新增的行全是 `>`。
- 歸檔：通過的測試在 TAP 裡沒有檔名，所以另用多重集合比較（BASE 每一行在本次出現同樣次數，多出的就是新增），再用測試名稱在新增的測試檔裡搜尋，歸到檔案。

結果，兩種模式都一樣：
- BASE 的 2,596 行沒有一行改變或消失（JS 與 native 各 0 行）。BASE 在 JS 模式的 37 個 SKIP 仍是那 37 個；native 的 2 個也是。
- 第一次閘門多出 389 行，最終多出 391 行（多的 2 行是最終審查 m-4、m-5 的新測試；I-1 改了兩個既有 F0 測試的名稱），全部是頂層、全部 ok、沒有 SKIP；全部歸到下面兩張表的 19 個新檔（有兩個名稱含跳脫的單引號 `\'`，以人工搜尋歸到 `freeway-equivalence-stats.test.mjs:361` 與 `freeway-measures.test.mjs:231`）。
- 計數等於 BASE 加上列出的新增測試，`not ok` 清單兩邊都是空的。

### BASE 之後新增的測試

BASE 是 `6f5bdd8`（`BASE.txt`，`3912ae4` 記錄）。BASE 之後 main 的新增與 F0 Tasks 2–14 的新增分開列。main 與 F0 都沒有改任何既有的測試檔（兩邊對 `*.test.mjs` 的 diff 都只有 `A`）。

**main 的新增（`6f5bdd8..c52f8e3`，73 個）。** 預期數取自 main 自己的紀錄：G26 的 `docs/superpowers/research/2026-11-26-g26-results/after-off/newfiles-js.txt` 與 `newfiles-native.txt` 都是 66 個、66 個通過；AV P2 Task 0 的 `research/corridor-external-pass-through.test.mjs` 是 7 個。這些測試都不依賴 SUMO 或資料，兩種模式都預期通過。

| 檔案 | 加入的 commit | 測試數 | 預期（兩種模式） | JS | native |
| --- | --- | --- | --- | --- | --- |
| `research/corridor-external-pass-through.test.mjs`（AV P2 Task 0） | `1d9243c` | 7 | pass | 7 ok | 7 ok |
| `studio/sandbox/g26-tools.test.mjs`（G26） | `73b9653` | 5 | pass | 5 ok | 5 ok |
| `studio/sandbox/kinematics-pins.test.mjs`（G26） | `2eda5d7` | 3 | pass | 3 ok | 3 ok |
| `studio/sandbox/kinematics-world.test.mjs`（G26） | `c32a2f3` | 26 | pass | 26 ok | 26 ok |
| `studio/sandbox/kinematics.test.mjs`（G26） | `f058b1a` | 32 | pass | 32 ok | 32 ok |
| 合計 | | 73 | | 73 | 73 |

**F0 的新增（Tasks 2–14、本任務前置與最終審查修正，318 個；第一次閘門時是 316 個；逐項名稱見文末附錄）。** 全部平放在 `research/*.test.mjs`，SUITE 直接收到。依賴 SUMO 的 5 個測試在 `.junction-env/sumo/bin` 缺少 sumo 或 netconvert 時 SKIP（與 `parity/amit-run.test.mjs` 相同的做法）；本閘門的環境有這兩個工具，所以預期通過。其他測試只用合成資料，兩種模式都預期通過。

| 檔案 | 任務 | 測試數 | 預期：有 SUMO（本閘門） | 預期：沒有 SUMO | JS | native |
| --- | --- | --- | --- | --- | --- | --- |
| `research/freeway-design-code.test.mjs` | 2 | 15 | 15 pass | 15 pass | 15 ok | 15 ok |
| `research/freeway-geometry.test.mjs` | 3 | 20 | 20 pass | 20 pass | 20 ok | 20 ok |
| `research/freeway-elements.test.mjs` | 4 | 30 | 30 pass | 30 pass | 30 ok | 30 ok |
| `research/freeway-permissions.test.mjs` | 5 | 15 | 15 pass | 15 pass | 15 ok | 15 ok |
| `research/freeway-checker.test.mjs` | 6、7 | 27 | 27 pass | 27 pass | 27 ok | 27 ok |
| `research/freeway-rules.test.mjs` | 7 | 4 | 4 pass | 4 pass | 4 ok | 4 ok |
| `research/freeway-template.test.mjs` | 7、最終審查 m-4 | 35 | 35 pass | 35 pass | 35 ok | 35 ok |
| `research/freeway-sumo-export.test.mjs` | 8、9 | 24 | 24 pass | 21 pass + 3 SKIP | 24 ok | 24 ok |
| `research/freeway-measures.test.mjs` | 9 | 24 | 24 pass | 23 pass + 1 SKIP | 24 ok | 24 ok |
| `research/freeway-equivalence-stats.test.mjs` | 10、11 | 34 | 34 pass | 34 pass | 34 ok | 34 ok |
| `research/freeway-equivalence.test.mjs` | 11、15 前置 | 35 | 35 pass | 34 pass + 1 SKIP | 35 ok | 35 ok |
| `research/tdcs-readers.test.mjs` | 12 | 6 | 6 pass | 6 pass | 6 ok | 6 ok |
| `research/freeway-validation-metrics.test.mjs` | 13 | 24 | 24 pass | 24 pass | 24 ok | 24 ok |
| `research/freeway-cosim-boundary.test.mjs` | 14、15 前置、最終審查 m-5 | 25 | 25 pass | 25 pass | 25 ok | 25 ok |
| 合計 | | 318 | 318 pass | 313 pass + 5 SKIP | 318 | 318 |

表中 JS／native 兩欄是最終那一次的結果。

測試數是各檔頂層 `test(` 的個數，與 TAP 對得上；逐個名稱與結果見文末附錄（本任務前置新增的 3 個：「a bound on an added lane that lies wholly outside the window is accepted (Task 14 r-m1)」、「the per-step ledger series recounts failing identities on hand-built rows (Task 14 r-m2)」、「--no-freed-pieces without --junction-only is a usage error (Task 11 carry-review M-2)」；以及既有測試「a Junction seed result is deterministic」加了 M-5 的斷言，「--junction-only needs netconvert …」改成新的函式簽名，兩個都不是新測試）。

依賴 SUMO 的 5 個測試：
- `freeway-sumo-export.test.mjs`：「netconvert accepts the export and the lane table covers every Junction lane interval」、「SUMO changes lane only inside zones for fleets of every departure-speed phase, and the required changes still happen」、「SUMO obeys the zones: exit and entrance trips use them, nothing else changes lane, and every trip loads」；
- `freeway-measures.test.mjs`：「real SUMO FCD: the same fleet gives crossings by the same rule, with lanes from the lane table」；
- `freeway-equivalence.test.mjs`：「a one-seed SUMO smoke run produces station counts and zero teleports」。

沒有 SUMO 的環境，預期數改為：F0 318 個裡 313 個通過、5 個 SKIP，兩種模式相同。

## 2. 不匯入檢查與檔案清單（Step 3）

- Global Constraints 的 grep 在合併後的樹上沒有輸出（grep 結束碼 1）：沒有任何既有模組匯入 F0 的新模組。這個 grep 以 `--include=*.mjs --include=*.js` 掃 `research`，所以會走進 `research/fixtures`（只印檔名，沒有檔案命中）；之後的計畫應加 `--exclude-dir=fixtures`（最終審查 m-7；資料規則禁止 grep 那個目錄）。最終審查以 `--exclude-dir=fixtures` 重跑，同樣沒有輸出。
- `git diff --name-status 6f5bdd8..d79f6f9`（合併前，本分支自己的全部 commit）：36 行 `A`、1 行 `M`（盤點表）。
- 合併之後，`6f5bdd8..HEAD` 會帶進 main 自己的 `M` 行（`research/corridor-world.mjs`、`research/corridor-boundary.mjs`、`studio/sandbox/engine.js` 等），那些不是 F0 的改動。所以合併後的中立性比對以合併進來的 main commit `c52f8e3`（合併 commit 的第二個親代）為準：`git diff --name-status c52f8e3..HEAD` 只有新檔的 `A` 行，加上盤點表的 `M`（§2.25 與 §10 一列，對 main 只有新增、沒有刪除行）與結果目錄的新檔。

`git diff --name-status c52f8e3..<本 commit>`：
- `A`：`docs/superpowers/research/2026-11-27-g12-f0-results/` 的 `BASE.txt`、`provenance.md`、`final-gate.md`；`research/freeway-*.mjs` 14 個模組（checker、cosim-boundary、cosim-cost-probe、design-code、elements、equivalence-stats、equivalence、geometry、measures、permissions、rules、sumo-export、template、validation-metrics，其中 cosim-cost-probe 是 CLI，沒有測試檔）與它們的 13 個測試檔；`research/tdcs-readers.mjs` 與測試；`research/g12-equivalence/` 的 `design-code-appendix-a.md`、`floorsim.py`、`kssim.py`、`smoke-demand.json`、`smoke-template.json`；
- `M`：只有 `docs/superpowers/research/2026-11-26-g27-rule-inventory.md`。

`940b38d` 對 `research/freeway-measures.mjs` 的改動只是一行註解（M-R2），改完後重跑了 `research/freeway-measures.test.mjs`（負載 3.59）：JS 與 native 都是 24/24 通過、0 SKIP。provenance.md 的兩處也只是文字（M-R2 與 r-m1 的說明）。

## 3. JS 與 native 的輸出比較（Step 4，R20）

- 指令（計畫 Step 4，含釋出段，不加 `--no-freed-pieces`）：`node research/freeway-equivalence.mjs --template research/g12-equivalence/smoke-template.json --demand research/g12-equivalence/smoke-demand.json --junction-only --seed 1 --out <dir>`，第一次在合併後的 `ea9cf40` 上執行，最終在最終審查修正後的樹上再執行一次（`fr-step4.sh`）。netconvert 取自啟用環境的 `SUMO_HOME`。腳本與紀錄：`.verification/g12-f0/t15-step4.sh`、`t15-step4.log`；輸出 `.verification/g12-f0/t15-step4-js/`、`t15-step4-native/`（不進版本控制）。
- 兩次都在 1 分鐘負載 3.64 時開始。

| 模式 | `junction-seed.json` 的 sha256 |
| --- | --- |
| 第一次閘門 JS（`ea9cf40`） | `310925810b07468e422ddac7c299d9535044385d50c9cc031e783bc0dcd060d8` |
| 第一次閘門 native（`$NB/junction_core.node`，sha256 `73b6318d…7efc11`） | `310925810b07468e422ddac7c299d9535044385d50c9cc031e783bc0dcd060d8` |
| **最終 JS**（最終審查修正後的樹，負載 3.89） | `522507f1d30601523ac1061f4e9ebb1acad8fa42acfd0b6b0f9e4c93c1bc02fc` |
| **最終 native**（同上，負載 3.90） | `522507f1d30601523ac1061f4e9ebb1acad8fa42acfd0b6b0f9e4c93c1bc02fc` |

- **兩次都是 JS 與 native 相等。** 依 R20 只記錄，不當作固定值提交。
- 第一次的值等於 Task 11 carry（`5a11e5f`）記下的 `310925810b07…`。合併進來的 main 改了 `research/corridor-world.mjs` 與 `research/corridor-boundary.mjs`，但這個冒煙 SeedResult 沒有變。
- 最終的值改變，原因只有一個：SeedResult 多了 `freed_merges` 欄位（F0-T15b）。比對兩份 JSON：除了這個新鍵（值 0；這個種子的 `freed_crossings` 也是 0）以外，每個鍵都相同，`merge_fractions` 仍是 2 筆。紀錄 `.verification/g12-f0/fr-step4.log`。

## 4. 交接清單（Step 5）

### 4.1 盤點表 C-175～C-180

六個開關列（`lane_permissions`、`lane_change_prohibitions`、`acceleration_lane`、`weave_connection`、`class_speed_limits`、`overtake_right`）在盤點表 §2.25，依主控裁定 G12F0-N4 視為已簽核（使用者的 G12-D13 (c) 同意，2026-11-27），預設都關。C-170～C-174 是使用者 2026-11-27 簽核的既有程式規則。

### 4.2 等待清單

計畫原有的四項（計畫「Wait list」）：
- 引擎內的分車種速限（R4；與 D32，第 2 期）；
- `overtake_right: "prohibited"`（R5；D75，第 4 期）；
- F-19 車道 0 優先權在 Junction 的對應（R6；D36，第 3 期）；
- 非小客車的死路加速車道（R7；F-01，第 4 期）。

本期新增：
- **W-cosim-shared-connection**：一個 TraCI 連線、多個邊界 session。`SumoBoundarySession` 自己推進 TraCI，兩個 session 會重複推進，所以 F0 只支援單一熱點（F0-T14a）。
- **W-cosim-deadend**：dead-end 入口當作邊界入口。`cosim/lane-map.mjs:25-28` 只把「沒有前導、有後繼」的車道算成來源（F0-T14f）。
- **W-engine-missed-exit**：G12-D8 的完整實作。錯過出口的續行只在後繼車道可達時能設定（F0-T7e）。
- **W-engine-shoulder-margin**：引擎的 `PATH_MARGIN_M = 2.75`（`research/corridor-lane-change-geometry.mjs:5`）使路肩車道無法建（F0-T7a）。
- **W-engine-insertion-admission**：Junction 入口准入可低於要求速度，延遲後甚至 0 m/s；SUMO 則延後插入（F0-T11h）。

主控項目（不是使用者決定）：W-1（兩天五股 VD 的帳目列隨 G15 protocol v2 重鎖時一起寫，在那之前算開發資料）；R5 等效對照中是否要設 `lcKeepRight="0"`，屬 E-G2；G12-D15 (a)：任何 VF 結果要成為 `out_of_sample` 之前，先登記新的保留資料池；`.junction-env/native-core` 本計畫不重建，沒有 ABI 變動。

### 4.3 成本探針（Task 14 Step 7）

**沒有執行。** Task 14 只跑了 plumbing 冒煙（3,000 步，SUMO→Junction 85 輛、Junction→SUMO 60 輛，帳目 0 違規，0 瞬移；fix round 1 後逐步帳重算 0 失敗）。計時掃描由主控排在空閒的機器上執行；執行後才會有 `cost-probe.md`。

### 4.4 Task 2 Step 0 的頁面影像核對

**式 1 已實作。** §3.5.5 式 1 `Le ≧ (B+W)△e/(2Gr)` 在公報 PDF（sha256 `9d819dd3…`）第 39–40 頁（印刷頁 3-12、3-13）的頁面影像上核對相符（裁定 G12F0-N5；provenance.md「規範 §3.5.5 式 1 的頁面影像核對」）。`superelevationRunoffLength` 兩式都算，取較大者。

### 4.5 解讀（主控裁定，不是使用者決定）與未證實的 SUMO 項目

- **R9**：「需求、種子、車種組成相同」讀作「分布相同、種子不重疊」。中觀 §8.3 則是同一需求、同一組種子配對。
- **R15**：N_min 依各量在判定統計量上計算，e = c_q（該量自己的容許值，修訂 2），K_max = max(K_start, ⌈2·N_min⌉)；計畫次數超過 `--max-runs` 時以 `undecidable_budget` 停止。這是解讀已簽核的 K_max = 2·N_min，不是改它。S 為零的 Q3 區不進 WAPE，另外報告。
- **R16**：壅塞區間只由 SUMO 端種子平均速度決定，在 bootstrap 之前固定。
- **R30**：出口前的必要區，每次換道跨一個判斷視距。
- **R31 未證實的 SUMO 項目**：
  - 錯過出口的 SUMO 車在車道末端等到能換道為止，是從 `Simulation/Why_Vehicles_are_teleporting.md`（v1_28_0）:26-27、:51、:57-58 推導的 [推導]，該頁沒有一句話直接說；
  - `--time-to-teleport.highways` 預設 `0`（`sumo --save-template`，1.28.0，黑箱），適用 69 km/h 以上的道路，0 的意義文件沒寫；記為結構缺口 `sumo:time-to-teleport.highways-unverified`。計畫不設這個選項；任何 SUMO 瞬移都使該次執行 `invalid_sumo_run`，所以瞬移不會無聲通過。
- **F0-T11g′（更正 F0-T11g）**：兩個 A/A 閘門不通過時都加 K（規格 §7.3、R2-M5）。到 K_max 仍不通過：SUMO 的 A/A 給 `undecidable`（reason `sumo_aa_gate`）；Junction 的 A/A 給 `stochastic_mismatch`（reason `junction_aa_gate`），即規格 §7.3 :931 的「隨機性不一致」、計畫 :799 列的判定。F0-T11g 當初說這個標籤「沒有規格依據」是錯的。
- 裁定 N1～N5 已定案，不是交接項目。

## 5. 發現與限制

1. **等效對照的成本**（Task 11 e2e：progress.md 的「Controller e2e check (load 0.2)」一行；Task 11 審查 item 10）。60 s 的冒煙情境計畫 K_start 301、K_max 602，到 K_max 累計 97,524 次模擬。原因是事件少：每個站格只有 6～26 輛車，cv_Q1 = 0.2725，N_min,Q1 = (3.182 · 0.2725 / 0.05)² ≈ 300.7（Q3 是 141，Q2 是 13）。審查者估計一次冒煙種子 SUMO 約 0.25 s、Junction 約 0.07 s，97,524 次約 4～5 小時單核模擬，未計 bootstrap。成本由事件數量主導，不是程式錯誤。`--max-runs 4` 的 CLI 在 4 個初始種子後得到 `undecidable_budget`。
2. **每份報告記錄的結構缺口：**
   - F-19 `F-19:lane1-exit-connection`（G12F0-N2，到 D36 第 3 期）；
   - **G12-D8 錯過出口只部分達成**（F0-T7e）：續行只能設在後繼車道可達的地方（end-merge 接縫切斷的車道 0 行程），其他地方錯過出口的車照現在的引擎行為。**使用者簽核的 D8 只部分達成，必須告知使用者。** 在等效對照裡，兩邊都不設續行（R31），報告記 `G12-D8:missed-exit-continuation`；
   - netconvert 丟掉 dead-end 加速車道最後幾段的換道禁止（「to avoid dead-end」，F0-T8f），結構缺口 `netconvert:dead-end-lc-prohibition`；這些釋出段內的穿越兩邊都標 `freed: true`，從 Q4 排除，Q3 保留（F0-T11e 修正版）；最後一次穿越落在釋出段的合流，兩邊都從 Q5 去掉，並在這個缺口下依兩邊計數（`freed_merges`；F0-T15b，與 Q4 一致，最終審查 I-2）；
   - F-05 靠右行駛未實作，包含沒有必要轉換的車在 Junction 不提供換道的區內做的任意換道（F0-T11f），只報告；
   - `engine:insertion-admission`（F0-T11h），每份報告有兩邊的 slowed／delayed 計數與警告，不判定、不調；它會影響上游 Q1/Q2。注意（carry-review M-6）：計數是所有快取執行的總和，包含 A/A 種子，兩邊種子數不同，SUMO 只算抵達的車（tripinfo），Junction 算每次准入，所以兩邊數字不能直接比；因為 Junction 總會有車被降速，這個警告在每份真實報告都會出現；
   - `not_inserted` 依兩邊分別報告並附警告，不判定（規格沒寫，F0-T11d）。插入積壓可能掩蓋需求差異。
3. **找到的引擎限制（F0 不改引擎）：**
   - `PATH_MARGIN_M = 2.75`（`research/corridor-lane-change-geometry.mjs:5`）拒絕任何離區車道 2.75 m 內的車道中心線；1.8 m 的規範預設路肩中心在 2.65 m，所以 F0 的地圖沒有路肩車道，路肩只當檢查器的元素紀錄（F0-T7a）；
   - 錯過出口續行需要後繼可達（F0-T7e）；
   - 入口准入可低於要求速度（F0-T11h）。
4. **啟發式與簡化：**
   - end-merge 的車輛路徑在最後 min(AT, 35 m) 收斂，35 m 是既有的 `CONFLUENCE_HOLD_M`，[選擇]，**啟發式**（F0-T7d）。這是與引擎既有保持距離一致的幾何，沒有掃描；**但這個值是看了一次執行結果之後才採用的**，見 §7；鋪面的 AT 不變；匝道車的橫向路徑比鋪面漸變段短；非小客車寬度在一個佈局上探測沒有重疊，其他佈局未驗；
   - F0-T7g 的簡化（全部 [選擇]）：匝道段與主線平行，長度取必要的 `ramp_length_m`（沒有來源給分歧角）；DS 平行、沒有橫向漸變（區必須直且平行）；2.75 m 邊距的裁切保留每一段（修正版）；dead-end 車道帶匝道速限；新參數 `emax`／`markings.no_change`／`class_speed_limits` 在用到的地方必填；多出的 lowering 鍵與車道鍵；等效對照之外的車種速度鉗制；
   - 25 m 的視窗出口段，取自 `MATCH.exit_window_m`，[選擇]（F0-T14b）；
   - `EPSILON 1e-12` 浮點保護，[選擇] 啟發式（F0-T13d）；
   - Task 11 的執行器選擇（F0-T11b，[選擇]，兩邊對稱，沒有擬合）：以期望速度進場、排空上限、出發 tick、跟車時距 = tau = 1 s 引擎預設、SUMO `departPos` 預設；
   - 換道的穿越時間 `LANE_CHANGE_CROSSING_S` = 1.5 s（`research/freeway-sumo-export.mjs`）取自一次黑箱觀察，不是文件；見 §7。
5. **dead-end + 虛線 + 禁止關閉的發現**（progress.md 的「Finding for Task 15 doc」一行，Task 7）：這個組合下，R30 會產生一個由 through-0 到 dead-end 車道的任意性換道區；實際執行用不到；開靜態禁止（F-09）就會移除它。
6. **co-sim：**
   - 不支援多熱點（F0-T14a）；要求不支援的熱點數時，探針寫完報告後以非零（2）結束（F0-T14c）；
   - 不支援碰到 dead-end 入口的視窗（F0-T14f）；
   - 探針道路是最小的：沒有虛線標線所以沒有換道成本、單一 SUMO edge、重新進入只靠 `returningLane` 略過來防（F0-T14d）；
   - Task 14 Step 7 的計時掃描**沒有執行**（主控排在空閒機器）；
   - 邊界站點規則（F0-T14b、Task 14 r-m1，本任務前置收窄）：視窗邊界不能落在附加車道內，也不能落在「至少部分在視窗內」的附加車道的起點或終點；整條在視窗外的附加車道，邊界落在它的起點或終點無妨（`{1500, 1600}`、`{515, 1000}` 現在接受）。**`{600, 1330}` 仍被拒絕**，但原因不同：站點規則不再拒絕它，可是 25 m 的出口段 [1305, 1330] 切開了必要區 req-x1-1 [1015, 1330]（R30 的必要區止於減速漸變起點），所以必要區規則報「window cuts required zone req-x1-1」。這不是過度保守：任何 `to_m` 落在減速漸變起點的視窗都會切到該區，除非改出口段的設計，而那超出 r-m1 的範圍；
   - `boundaryTransfer` 的 Lebacque 最小值沒有接進即時交換，超過 Junction 供給的需求在 Junction 准入佇列等（provenance.md「Task 14 的 F0 限制」m4）。所以規格 §3.4 的「交接」有規定、沒有實際執行，成本探針量的是既有的監管設計（最終審查 m-9）；
   - `cutFreewayWindow` 現在只切 `check.buildable === true` 的範本，`false` 與 `"unknown"` 都拒絕，與執行器一致（最終審查 m-5）。
7. **CLI 說明：**
   - `--junction-only` 需要 netconvert 來取釋出段，除非給 `--no-freed-pieces`；兩者是不同的 SeedResult，JS 與 native 必須在同一模式下比。本任務前置起，`--no-freed-pieces` 沒有 `--junction-only` 時是用法錯誤（M-2），而且在建立輸出目錄之前報錯；`junctionOnlyFreedPieces` 不再收沒用到的範本參數（M-3），所以沒有匝道的範本也需要 netconvert 或該旗標；
   - `--junction-only --seed 1` 的 sha 在 Task 11 各輪改變：`9c58a534…` → `c5cc3626…`（SeedResult 多了欄位；Junction 端的速度係數也四捨五入到 1e-6；釋出段加標記）→ `310925810b07…`（多了 `insertion.zero_speed`、`insertion.max_delay_s`，Junction 行程帶 `keep_right_end_lane_ids`）。`--no-freed-pieces` 給 `f172186d…`（carry-review）。合併 main 之後，本任務 Step 4 的值仍是 `310925810b07…`；最終審查修正加了 `freed_merges` 欄位，值變成 `522507f1…`（§3）。
   - 計畫 `docs/superpowers/plans/2026-11-27-g12-f0.md` :812-814 與 :981 的 `--junction-only` 說明已過時（:814 寫「no SUMO」，:812 沒列 `--no-freed-pieces`；M-1）。依指示不改計畫，在此註記；:981 的指令在啟用的環境下仍可用，因為 netconvert 在 `SUMO_HOME` 上；
   - Junction 的 `max_delay_s` 四捨五入到 1e-6 s，本任務前置以測試固定（M-5：冒煙種子 5 的最長延遲 12 tick，未四捨五入時是 1.2000000000000002）；
   - carry-review M-4（`runJunctionSeed` 呼叫 `junctionMeasureTrips` 的地方沒有測試固定）只記錄，不改。
8. **TDCS 手冊核對**（F0-T12a、F0-T12b）：公開的 TDCS 手冊 v4.1b 讀過一次；M06A 的 TripInformation 格式確認；時間戳記是否補零手冊沒規定（表格不補零、內文補零），所以兩種都接受，正規化為 `YYYY-MM-DD HH:mm`；M05A 的 Speed 描述為「計算單位為秒」，所以 R18 的 `unit: "unverified"` 保留。
9. **VF6 與 `incomplete`**：VF6 照 `ankeng-lane-distribution-design.md:56` 的定義，模擬為零而觀測總量為正、車道都可用的分鐘計 1 分；觀測非正或缺車道的分鐘排除並計數（F0-T13e）。一個指標只有在 §8.3 準則的每一部分都判定了才回 pass，否則狀態為 `incomplete` 並列出 `missing[]`（F0-T13f）。
10. **behaviour_legacy**：F0 的 SeedResult 把 `behaviour_legacy` 固定為 `null`（測試「a Junction seed result is deterministic」）。F0 與 G27 1b 誰第二個合併，誰就要改成讀引擎解出的值並更新那個測試。
11. **Task 0 延後的小項**（Task 0 審查 Minor 1、2、4）：
    - C-175～C-180 的「條件變數」欄是實作者推論的，計畫 R2 沒給；§2.25 開頭說未提供的欄寫「未另列」。這些列依 N4 視為已簽核，所以本任務不改格子內容，只在此註記；
    - C-178 的 SUMO 欄寫「兩條最外側車道」，Motorways.md:38-55 是「two rightmost lanes of the preceding edge」（計畫 R2 也寫 outermost）。措辭差異，語意相同，同樣不改；
    - C-175～C-180 SUMO 欄的引文（Motorways.md、PlainXML.md）是從計畫 R2 抄來，實作者沒有重讀；Task 0 審查者重新核對過三處；
    - 盤點表的節號：已在合併 commit `ea9cf40` 由 §2.22 改為 §2.25。
12. **M-R2 合併範圍措辭**（Task 9）：`mergeFractions` 的加速車道範圍（鼻端到車道末端，含漸變段）已由 F0-T9d 裁定。provenance.md 的 Task 9 fix round 1 那一行與 `research/freeway-measures.mjs` 的模組註解原本寫「待控制者裁決」／「The controller rules on this span」，`940b38d` 改為引用 F0-T9d（只改文字與註解）。
13. **F0 的範圍限制**（最終審查 I-3；每項照帳目或任務審查抄）：
    - **F0-T7b**：範本只降階單車道、右側的 `entrance_parallel`、`exit_parallel` 與 `exit_direct`。`lane_drop`、`climbing_lane`、併成一條的交織（joined weave）、雙車道匝道、雙車道 `exit_direct` 與左側元素都丟出「does not lower <kind> yet」（F0 限制，有測試）。所以交織與車道縮減在 F0 不能在 CorridorWorld 裡跑；佈局與檢查器仍涵蓋它們。這是 F0 最大的範圍裁減（規格 §3.2 F0 第 (1) 項、§5.1、§5.2 左側入口）；
    - **F0-T2f**：「得增加 1%」的放寬沒有建模，檢查器用嚴格值並說明；所以有些合法設計的縱坡會報 **fail**；
    - **F0-T2e**：表 3.4 的 Vd 25／20 兩列沒收；F0 範本拒絕不在規格列中的 Vd（檢查器本身不因 Vd 丟錯，未列的 Vd 給 `not_tabulated`，F0-T6e）；
    - **Task 3 交給 G26 的近似**：偏移車道的 z、縱坡與超高是從參考線直接複製的，沒有重新縮放（Task 3 M2 婉拒），到 G26 前都是近似；
    - **`exit_direct` 沒有雙車道形式**（Task 4 carry，F0 限制）；
    - **F0-T4h**：雙車道入口遇到未列表的 Sd 時保留 null 並給警告，不丟錯；不經檢查器的呼叫者會拿到少了 Sd 段的佈局。**F0-T6b**：`buildable` 只看 R30 的窗口衝突；單一出口的 Sd 未列表時仍是 `buildable: true`，缺口只出現在 `not_tabulated` 列與摘要；
    - **R30 的限制**：換道區只做直線（碰到圓弧或緩和曲線的必要區丟錯，曲線區要等 `station_pairs_m` 產生器）；一個準備窗口只容一個出口（兩出口的必要窗口重疊時範本丟錯、檢查器 `buildable: false`）；必要轉換最多 4 次（`MAX_REQUIRED_TRANSFERS`）；
    - **F0-T11g′ 的判定改變**：見 §4.5；Junction A/A 到 K_max 仍失敗現在記為 `stochastic_mismatch`，不再是 `undecidable`；
    - **Task 10 R-M5**：Q2 的重抽在缺值格用所有種子的平均補值，會稍微低估重抽的分散，使通過稍微容易一點（F0-T10c 下的註記）。
14. **holdout 與證據等級**（最終審查 m-2）：`evidenceClass` 現在對任何非 null 的 holdout 登記都丟錯（包含主控確認的），因為還沒有登記並雜湊的保留資料池（G12-D15 (a)）。F0 的結果一律是 `in_sample_diagnostic`。
15. **資料日期**（最終審查 m-10）：`research/tdcs-readers.test.mjs` 用 TDCS 手冊的範例列，日期 2024/4/1。主控查過 G15 資料帳目（`research/fixtures/g15/data-ledger.json`），2024-04-01 沒有任何資料角色。

## 7. 需使用者決定：兩個由執行結果選出的值

使用者已暫停一切擬合。下面兩個值都沒有掃描，也都不是對著目標調的；但它們都是看了執行輸出才定下來的，所以照字面規則，要由使用者決定是否接受，或要求別的依據（最終審查 I-4）。

| 值 | 用在哪裡 | 取自哪個輸出 | 為什麼不是掃描 | 狀態 |
| --- | --- | --- | --- | --- |
| end-merge 收斂長度 min(AT, **35 m**)（F0-T7d，`research/freeway-template.mjs` 檔頭） | end-merge 入口的車輛橫向路徑；鋪面的 AT 不變；等效對照不用 end-merge 路徑（R26） | 一次 CorridorWorld 執行：用完整 AT = 85 m（Vd 100）收斂時有 222 個足跡重疊的幀，車身約在接縫前 43 m 相碰。之後改為重用既有的 `CONFLUENCE_HOLD_M`（`research/ankeng-ramp-model.mjs:17`） | 程式註解記載「not swept」（F0-T7d 裁定：沒有現地資料、沒有掃描）；35 m 是 repo 裡已有的值，不是新數字；目的是消除車身重疊，不是對齊任何觀測 | 待使用者決定 |
| 換道穿越時間 `LANE_CHANGE_CROSSING_S` = **1.5 s**（R-2，`research/freeway-sumo-export.mjs`） | 兩邊共用的換道歸區窗口（`laneChangeWindowEndM`），會影響區尾附近的 Q3 計數 | 審查者的一次 SUMO 1.28.0 黑箱 FCD 觀察：`--lanechange.duration 3` 下，橫向移動在 168.6 s 開始，FCD 的車道標籤在 170.1 s 改變（provenance.md「Task 9 fix round 1」）。SUMO 文件沒說「一半」 | 取文件化的設定 3 s 的中點，沒有掃描；兩邊對稱 | 待使用者決定 |

兩處程式註解已改成同樣的說法（「observed (black-box), not documented」與「chosen in response to a run output」）。

## 8. 未達成的已簽核項目

下面四項是使用者簽核的範圍中，F0 沒有做到的（最終審查 I-5）。主控會自己向使用者報告；這裡只記錄。

- **G12-D8 錯過出口的續行，只部分達成**（F0-T7e）：只在後繼車道可達的地方能設定；其他地方照現在的引擎行為。等待清單 W-engine-missed-exit。
- **沒有路肩車道**，與規格 §5.1 的 `road_class: "shoulder"` 車道元素不符（F0-T7a）：引擎的 `PATH_MARGIN_M = 2.75` 擋掉 1.8 m 的路肩。等待清單 W-engine-shoulder-margin。
- **F0-T7b 的範圍裁減**：交織、車道縮減、爬坡車道、雙車道匝道與左側元素不能降階到 CorridorWorld（§5 第 13 點）。
- **F0 第 7 項的每步成本量測還沒做**（Task 14 Step 7）：規格 §3.4 的「每步成本的 p50/p95/p99」還不存在，它所支撐的 §10 規模上限也還沒有。介面已完成，量測待主控排程。

## 9. 延後的小項（最終審查 Minor）

已修：m-1（`freeway-equivalence.mjs` 的註解改為 Q3 保留釋出段穿越）、m-2（§5 第 14 點）、m-4（新測試讀引擎原始碼核對範本的四個鏡像常數；同時修正 `freeway-template.mjs` 裡錯的行號引用 `corridor-lane-change-geometry.mjs:89` → `:96`）、m-5（§5 第 6 點）、m-6（§1）、m-7（§2）、m-8（合併前查過 `origin/main` 仍是 `c52f8e3`，G27 1b 沒有併入）、m-9（§5 第 6 點）、m-10（§5 第 15 點）。

延後：
- **m-3**：Q4 把不同車道的車道座標 `s_m` 合在一起，匝道與主線的幀會重疊。兩邊對稱，不造成偏差，但一條車道上的位移可能被另一條車道的量蓋掉。F1 考慮改用參考站號（`referenceOf`）。
- **m-8 的其餘部分**：本機 `main`（`1c775b8`）落後於 `origin/main`（`c52f8e3`）。合併到 main 時要再查一次 `origin/main` 的頂端；若 G27 1b 已經併入，要跑四種模式的閘門、更新 `behaviour_legacy: null` 的測試（§5 第 10 點），並重查 §2.24／§2.25 的編號。這是主控合併時的步驟。
- carry-review M-4、M-6（§5 第 2、7 點），Task 5 M4/M7、Task 8 M-7/M-8、Task 9 M-8/M-9、Task 10 M-1/M-11：照各自的帳目，維持記錄、不改。

## 10. 本任務的疑慮

- r-m1 的 `{600, 1330}`：carry 要求接受，但它被必要區規則拒絕（見 §5 第 6 點）。前置 commit 的測試寫的是它丟出 req-x1-1 的錯誤，而不是站點錯誤。
- r-m2 與 M-5 的測試在現有程式上一寫就通過（它們補的是測試缺口，不是行為錯誤）；以突變驗證：拿掉 `held = active + pending` 的檢查（N10）或拿掉 `max_delay_s` 的四捨五入，新測試都失敗。
- 合併 main 後 BASE 的結果全部不變；main 改了引擎檔（`research/corridor-world.mjs`、`research/corridor-boundary.mjs`、`studio/sandbox/engine.js`），那是 main 自己的工作，不屬 F0 的中立性檢查，所以中立性的名稱比對以 `c52f8e3` 為基準（§2）。
- 本任務有兩次搜尋的範圍不小心涵蓋了 `research/fixtures`：沒有限定路徑的 `git grep -n "2\.22"`，以及限定在 `docs research cosim` 的 `git grep -nE "§ ?2\.(22|23|24|25)"`。第一次印出 `research/fixtures/g15/start-response-fit.json` 的一行（一個數值欄位，與節號無關）。那一行沒有被使用，也沒有進任何文件或判斷。

## 附錄：F0 新增測試的逐項清單（Step 2）

名稱取自最終那一次 JS TAP（`fr-js.tap`）中多出的行（native 相同），依檔案歸類，檔內依原始碼位置排列。「本閘門」欄是有 SUMO 的本環境兩種模式的結果；「沒有 SUMO」欄是缺少 `.junction-env/sumo/bin` 的 sumo 或 netconvert 時的預期。main 的 73 個新增只按檔案列（§1）。

### `research/freeway-design-code.test.mjs`（15）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | DESIGN_CODE is a frozen object keyed by the nineteen table ids, each with title, source, reading, rows | ok／ok | pass |
| 2 | every cell of every source table matches DESIGN_CODE | ok／ok | pass |
| 3 | every cell of every source table is reachable through its lookup function | ok／ok | pass |
| 4 | a table id the parser cannot find fails with that id | ok／ok | pass |
| 5 | literal-only tables: 2.2.1, 3.5.1, the superelevation of 4.3.2.2, and section 3.11.2 | ok／ok | pass |
| 6 | spot checks with literals | ok／ok | pass |
| 7 | a dash cell is not_tabulated, never pass or fail | ok／ok | pass |
| 8 | untabulated Vd, radius and grade never pass and name the table | ok／ok | pass |
| 9 | grade factor envelope | ok／ok | pass |
| 10 | grade factor envelope equals the largest bracketing cell of the signed table (oracle on a grid) | ok／ok | pass |
| 11 | spiral length and jerk | ok／ok | pass |
| 12 | superelevation runoff takes the larger formula | ok／ok | pass |
| 13 | ramp design-speed band, the 不宜 floor and floor_exceeds_band | ok／ok | pass |
| 14 | runoff rejects s below the section 3.5.5 minimum of 2 s | ok／ok | pass |
| 15 | hand-typed literals, one or more per table (independent of any parser) | ok／ok | pass |

### `research/freeway-geometry.test.mjs`（20）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | CHORD_TOLERANCE_M is the repo seam tolerance (R12) | ok／ok | pass |
| 2 | a line is two points with zero curvature | ok／ok | pass |
| 3 | an arc stays within the chord tolerance | ok／ok | pass |
| 4 | a clothoid's end heading and curvature are exact | ok／ok | pass |
| 5 | a multi-element alignment is continuous and keeps s strictly increasing | ok／ok | pass |
| 6 | an offset lane's curvature is κ/(1 − κ·d) | ok／ok | pass |
| 7 | an offset of a straight line only shifts it sideways | ok／ok | pass |
| 8 | an offset that crosses the centre of curvature is rejected | ok／ok | pass |
| 9 | a profile array of the wrong length is rejected | ok／ok | pass |
| 10 | superelevation and grade arrays are per point and may be null | ok／ok | pass |
| 11 | grade integrates into z | ok／ok | pass |
| 12 | bad element input is rejected | ok／ok | pass |
| 13 | boundary points carry the outgoing element and the incoming curvature (M1) | ok／ok | pass |
| 14 | engineStations equals the engine route stations | ok／ok | pass |
| 15 | stations from engineStations align a zone downstream of a curve; s_m does not | ok／ok | pass |
| 16 | R12 binds offset lanes: every lane offset within max_outward_offset_m stays within the chord tolerance | ok／ok | pass |
| 17 | an outward offset beyond max_outward_offset_m is rejected; inward and straight offsets are not | ok／ok | pass |
| 18 | an offset past the centre of curvature at a clothoid end is rejected (I2) | ok／ok | pass |
| 19 | a clothoid offset has s = L - d*L*(k0+k1)/2 and the offset position is exact | ok／ok | pass |
| 20 | two successive outward offsets spend the densification budget (M7) | ok／ok | pass |

### `research/freeway-elements.test.mjs`（30）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | a parallel entrance takes table lengths times the grade factor | ok／ok | pass |
| 2 | a parallel exit uses DT and DP, and DL scaled by the decel factor | ok／ok | pass |
| 3 | a direct exit takes DS from its taper start to the nose | ok／ok | pass |
| 4 | a weave between an entrance and an exit records the nose distance | ok／ok | pass |
| 5 | a weave naming an unknown element, or an exit upstream of the entrance, is rejected | ok／ok | pass |
| 6 | lane drop taper is Vd/2 : 1 times the lane width | ok／ok | pass |
| 7 | climbing lane tapers are Vd/5 and Vd/2 | ok／ok | pass |
| 8 | a two-lane entrance's parallel lane uses the decision sight distance | ok／ok | pass |
| 9 | an untabulated V′ leaves the length absent and warns | ok／ok | pass |
| 10 | an untabulated grade factor leaves the scaled lengths absent and warns with 4.3.8.5 | ok／ok | pass |
| 11 | an override is tagged user and replaces the table value without the grade factor | ok／ok | pass |
| 12 | the nose setback defaults to the shoulder width, and Vr stays null until given | ok／ok | pass |
| 13 | sections list lanes by station with index 0 outermost on the right | ok／ok | pass |
| 14 | an element that reaches outside the mainline is rejected | ok／ok | pass |
| 15 | two exits 200 m apart (taper start to taper start) at 100 km/h rural on three lanes conflict on 1→0 and 2→1 | ok／ok | pass |
| 16 | exits at least Sd apart, or on opposite sides, do not conflict; direct exits count | ok／ok | pass |
| 17 | a decision sight distance that is not tabulated makes the conflict check throw, not pass | ok／ok | pass |
| 18 | two exits whose taper start is unknown throw, never return an empty list | ok／ok | pass |
| 19 | two left exits conflict on the lane pairs their chain uses, in through-lane indices | ok／ok | pass |
| 20 | overrides may be flat, except at_m (the station), and unknown keys are rejected | ok／ok | pass |
| 21 | an entrance whose acceleration lane touches the next exit gives one auxiliary lane (F0-T4b) | ok／ok | pass |
| 22 | a 100 m weave (exit nose 1100, entrance nose 1000) never stacks lanes (F0-T4e) | ok／ok | pass |
| 23 | every candidate exit is tried, and a leftover acceleration lane joins the next exit (F0-T4e) | ok／ok | pass |
| 24 | a left-side weave puts the auxiliary lane at the highest index | ok／ok | pass |
| 25 | a two-lane exit adds a parallel lane of Sd, ordered DT -> Sd -> DP -> nose (F0-T4f, F0-T4i) | ok／ok | pass |
| 26 | conflict pairs follow the through lanes live at each exit (I3) | ok／ok | pass |
| 27 | required windows are clipped to the mainline | ok／ok | pass |
| 28 | bad grade_pct and misspelled keys on any element are rejected | ok／ok | pass |
| 29 | the head and tail pieces of a joined lane carry tapers clipped to the piece (N2) | ok／ok | pass |
| 30 | a zero-length taper is null on an unsplit lane, and the override is still accepted (N4) | ok／ok | pass |

### `research/freeway-permissions.test.mjs`（15）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | the class list is the R23 list | ok／ok | pass |
| 2 | legal defaults on a three-lane freeway | ok／ok | pass |
| 3 | on an expressway a heavy motorcycle is allowed like a car | ok／ok | pass |
| 4 | shoulders are prohibited for every class, and ramp-type lanes follow through lane 0 | ok／ok | pass |
| 5 | legal default input is validated | ok／ok | pass |
| 6 | posted overrides legal default, temporary overrides posted | ok／ok | pass |
| 7 | conflicting entries at the same priority are rejected | ok／ok | pass |
| 8 | a time window is not static here but is valid data | ok／ok | pass |
| 9 | validatePermissionLayer rejects malformed entries | ok／ok | pass |
| 10 | overlapping windows with different values conflict, and so does a window against an unwindowed entry (F0-T5c) | ok／ok | pass |
| 11 | large-vehicle permissions rank through lanes by through_index on a real layout (review I1) | ok／ok | pass |
| 12 | a posted entry opens a heavy motorcycle on an announced freeway section (§2-1 item 1) | ok／ok | pass |
| 13 | lowering keeps run-class order and drops prohibited classes | ok／ok | pass |
| 14 | lowering returns an empty array when every run class is prohibited | ok／ok | pass |
| 15 | heavy_motorcycle is skipped when the run has no such class | ok／ok | pass |

### `research/freeway-checker.test.mjs`（27）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | a compliant 100 km/h entrance passes every row | ok／ok | pass |
| 2 | a weave below 2Lr is generated and reported as fail | ok／ok | pass |
| 3 | two exits closer than Sd are buildable false with the R30 reason | ok／ok | pass |
| 4 | buildable is "unknown" when the windows cannot be computed, never true | ok／ok | pass |
| 5 | lane balance at a two-lane exit | ok／ok | pass |
| 6 | lane balance at a merge, and one lane dropped at a time | ok／ok | pass |
| 7 | spiral length gives a recommended row and a minimum row | ok／ok | pass |
| 8 | a spiral is also checked against the §3.5.5 runoff, minimum with s = 2 and recommended with s = 3 | ok／ok | pass |
| 9 | an arc without a spiral needs a radius above table 3.6.2 | ok／ok | pass |
| 10 | merge and diverge areas use the strict 4.3.2.1 grade and say the +1% relaxation is not modelled | ok／ok | pass |
| 11 | AL and BL limits are the table value times the grade factor, and a user length below it fails | ok／ok | pass |
| 12 | the AL, BL and DL grade factor takes the most adverse profile grade over the span (F0-T6c) | ok／ok | pass |
| 13 | Lr/2 applies to an exit followed by an entrance, and per-side pairs are rows even across a left exit | ok／ok | pass |
| 14 | the diverge N_C <= row fails when a through lane is dropped at the nose, and a weave inside a tunnel fails (宜) | ok／ok | pass |
| 15 | mainline lane width and shoulder rows pin their limits and fail cases | ok／ok | pass |
| 16 | a ramp linked to an element must carry the same design speed, and a broken element record is named | ok／ok | pass |
| 17 | merge and diverge areas check the mainline radius and superelevation (4.3.2.2) | ok／ok | pass |
| 18 | an untabulated cell is reported not_tabulated and counted separately | ok／ok | pass |
| 19 | every row names its table and cell | ok／ok | pass |
| 20 | ramp design speed: the 50-80% band is a normal row and the type floor is an advisory (不宜) row (F0-T2c) | ok／ok | pass |
| 21 | the collector-distributor road band 60-80 is 宜, reported as rows ending (宜) | ok／ok | pass |
| 22 | ramp grade, width and shoulders follow tables 4.3.6.1 and 4.3.6.2 | ok／ok | pass |
| 23 | merges, diverges and weaves inside a tunnel, and an exit nose within 300 m of a tunnel exit, are (宜) fails | ok／ok | pass |
| 24 | malformed input throws; non-compliance never does | ok／ok | pass |
| 25 | a design speed with no table row never throws and never passes a table item (F0-T6e) | ok／ok | pass |
| 26 | every arc compares its superelevation with mainline.emax (spec §5.1, F0-T6f) | ok／ok | pass |
| 27 | a required window clipped below its R30 length makes the layout unbuildable (F0-T7f) | ok／ok | pass |

### `research/freeway-rules.test.mjs`（4）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | defaults are the R2 table | ok／ok | pass |
| 2 | a partial input keeps the other defaults, and every R2 value is accepted | ok／ok | pass |
| 3 | unknown rule keys and values are rejected naming the valid values | ok／ok | pass |
| 4 | overtake_right prohibited is rejected with the D75 message | ok／ok | pass |

### `research/freeway-template.test.mjs`（35）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | a two-lane mainline with one entrance and one exit validates as a road map | ok／ok | pass |
| 2 | an innermost-lane car bound for the exit is accepted | ok／ok | pass |
| 3 | a lane-0 arrival upstream of an end-merge seam bound for a downstream exit is rejected with the seam message | ok／ok | pass |
| 4 | a dashed span covering an exit window compiles | ok／ok | pass |
| 5 | an end-merge with dashed lane 0 compiles | ok／ok | pass |
| 6 | a required window on an arc throws the straight-only message; a dashed span on an arc is clipped | ok／ok | pass |
| 7 | a zone on a straight downstream of an arc passes reset | ok／ok | pass |
| 8 | two exits with overlapping required windows throw the one-exit-per-window message | ok／ok | pass |
| 9 | under dead-end, a ramp arrival reaches the mainline with no route error | ok／ok | pass |
| 10 | five through lanes before an exit are rejected with the transfer-limit message | ok／ok | pass |
| 11 | a ramp without a speed limit is rejected | ok／ok | pass |
| 12 | equivalence arrivals never carry missed_exit_end_lane_id; default arrivals do where a continuation exists | ok／ok | pass |
| 13 | defaults name their source | ok／ok | pass |
| 14 | switches off lower nothing new | ok／ok | pass |
| 15 | with every switch off the map has no shoulder lane and the shoulder still reaches the checker (F0-T7a) | ok／ok | pass |
| 16 | lane_permissions static drops heavy vehicles from lane 2 | ok／ok | pass |
| 17 | dead-end acceleration lane has no successor and one required zone | ok／ok | pass |
| 18 | dead-end with heavy_vehicle is rejected with the F-01 message | ok／ok | pass |
| 19 | a heavy_vehicle arrival routed to an exit is rejected with the F-01 message; one on the through lanes is accepted | ok／ok | pass |
| 20 | no discretionary zone on an acceleration lane under lane_change_prohibitions static | ok／ok | pass |
| 21 | class_speed_limits map fills the layer and caps desired speed; lanes keep their posted limits | ok／ok | pass |
| 22 | freewayScenario sets the corridor model and passes closed_loop through | ok／ok | pass |
| 23 | an untabulated design speed is rejected (F0-T2e) | ok／ok | pass |
| 24 | the template runs in CorridorWorld to completion without collision | ok／ok | pass |
| 25 | a required window that straddles the end-merge seam is clipped to seam plus the outlet clearance | ok／ok | pass |
| 26 | four through lanes before an exit are accepted: the innermost car makes four transfers | ok／ok | pass |
| 27 | the kinds F0 defers throw their messages (F0-T7b) | ok／ok | pass |
| 28 | equivalence passes desired_mps through; the class cap applies only outside it (R10) | ok／ok | pass |
| 29 | a required window clipped by a seam is recorded and makes the template unbuildable (F0-T7f) | ok／ok | pass |
| 30 | clipped_by names only the guards whose span meets the window (N-2) | ok／ok | pass |
| 31 | a path-margin clip keeps every remaining piece of a required window | ok／ok | pass |
| 32 | a direct exit is built and a lane-1 car takes it | ok／ok | pass |
| 33 | exits and dead-end entrances need car; arrivals cannot start on an added lane | ok／ok | pass |
| 34 | an end-merge with articulated vehicles on both approaches runs without footprint overlap (F0-T7d) | ok／ok | pass |
| 35 | the template mirrors of unexported engine constants match the engine source (final-review m-4) | ok／ok | pass |

### `research/freeway-sumo-export.test.mjs`（24）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | lanes outside every zone write changeLeft and changeRight as emergency only (F0-T8d) | ok／ok | pass |
| 2 | a zone interval lists passenger only | ok／ok | pass |
| 3 | every connection carries changeLeft and changeRight, the intersection of its from-lane and to-lane lists (F0-T8d amended, PlainXML.md:923-924) | ok／ok | pass |
| 4 | allow comes from allowed_types through the class map | ok／ok | pass |
| 5 | dead-end acceleration lane has no outgoing connection | ok／ok | pass |
| 6 | an end-merge entrance throws the no-SUMO-form message; a template without entrances exports | ok／ok | pass |
| 7 | sumo-two-lane adds the lane-1 exit connection; single does not | ok／ok | pass |
| 8 | class restriction appears only under class_speed_limits map | ok／ok | pass |
| 9 | vTypes carry Krauss sigma 0, the given tau, LC2013 and no SL2015-only attribute | ok／ok | pass |
| 10 | vTypes carry the Junction car-following values and maxSpeed twice the limit | ok／ok | pass |
| 11 | vTypes write no lcKeepRight or lcSpeedGainRight | ok／ok | pass |
| 12 | trips carry the per-trip speedFactor and need it | ok／ok | pass |
| 13 | trips are written sorted by departure, ties by id (route files must be sorted by departure) | ok／ok | pass |
| 14 | trip ties break by code point, not by locale (R-3) | ok／ok | pass |
| 15 | the lane-change window is 1.5 s of travel plus the vehicle length past the zone end (R-2) | ok／ok | pass |
| 16 | no exported vType uses the emergency class, which the export reserves for lane-change blocks (F0-T8d) | ok／ok | pass |
| 17 | every written attribute is on the quoted list, lane width is the Junction width, nodes are priority | ok／ok | pass |
| 18 | sumo args never contain ramps.guess and always set step 0.1, duration 3, teleport -1 | ok／ok | pass |
| 19 | sumo args require sumo_overtake_right | ok／ok | pass |
| 20 | every edge writes the uniform speed in equivalence, ramps included | ok／ok | pass |
| 21 | netconvert accepts the export and the lane table covers every Junction lane interval | ok／ok | SKIP |
| 22 | netconvert settings beyond the file flags are the three named non-defaults | ok／ok | pass |
| 23 | SUMO changes lane only inside zones for fleets of every departure-speed phase, and the required changes still happen | ok／ok | SKIP |
| 24 | SUMO obeys the zones: exit and entrance trips use them, nothing else changes lane, and every trip loads | ok／ok | SKIP |

### `research/freeway-measures.test.mjs`（24）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | a straight lateral move crossing the lane line yields one crossing at the interpolated time | ok／ok | pass |
| 2 | a sign change far from the lane line is not a crossing | ok／ok | pass |
| 3 | a vehicle that wobbles across and back yields two crossings | ok／ok | pass |
| 4 | a sample exactly on the line is one crossing, not two | ok／ok | pass |
| 5 | the same trajectory as Junction samples and as synthetic FCD gives identical crossings | ok／ok | pass |
| 6 | sumoSamples converts the front bumper to the centre along the angle, maps lanes, and carries a lane through a junction | ok／ok | pass |
| 7 | junctionSamples reads centre and speed from a real CorridorWorld frame of the Task 7 template | ok／ok | pass |
| 8 | merge fraction is 0 at the AL start and 1 at the end | ok／ok | pass |
| 9 | merge fraction on an end-merge acceleration lane runs over the whole lane | ok／ok | pass |
| 10 | station counts per lane per 300 s | ok／ok | pass |
| 11 | a vehicle passing its exit on the through lane is one missed exit | ok／ok | pass |
| 12 | a vehicle stopped at a dead-end acceleration lane's end is one stalled_at_lane_end | ok／ok | pass |
| 13 | an exit-bound vehicle stopped at the diverge on a through lane is one stalled_at_lane_end | ok／ok | pass |
| 14 | a vehicle that completed its route is not an unfinished transfer | ok／ok | pass |
| 15 | one mid-change trajectory as Junction frames and as FCD gives identical forcedChangeFailures (F0-T9b) | ok／ok | pass |
| 16 | sumoSamples without a lane table claims no lane, and no measure reads the label | ok／ok | pass |
| 17 | a through vehicle that arrives on a sibling lane of its destination edge is not a failure (I-3) | ok／ok | pass |
| 18 | a vehicle that cannot reach its end lane even with transfers is not an unfinished transfer | ok／ok | pass |
| 19 | junctionSamples takes the speed norm from a yawed velocity and ignores invalid agents | ok／ok | pass |
| 20 | station speed is interpolated at the crossing | ok／ok | pass |
| 21 | a crossing at exactly t = 300 lands in interval 1 and the last interval is kept | ok／ok | pass |
| 22 | failures: Junction from the footprint audit, SUMO from the collision XML and the teleport count | ok／ok | pass |
| 23 | real Junction frames: the exit vehicle changes through-1 > through-0 > decel-x1 inside required zones, and nothing is missed | ok／ok | pass |
| 24 | real SUMO FCD: the same fleet gives crossings by the same rule, with lanes from the lane table | ok／ok | SKIP |

### `research/freeway-equivalence-stats.test.mjs`（34）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | the constants are the spec §7.3 table values | ok／ok | pass |
| 2 | tQuantile975 is the two-sided 95% Student-t quantile the schedule needs (df 3 = 3.182) | ok／ok | pass |
| 3 | WAPE, weighted MAE and KS match hand computations | ok／ok | pass |
| 4 | Q2 is in km/h | ok／ok | pass |
| 5 | empty or under-minimum quantities are not_judged and the scenario cannot pass | ok／ok | pass |
| 6 | Q6 with m_S = 0 is judged | ok／ok | pass |
| 7 | Q3 leaves out zero-S zones and lists them | ok／ok | pass |
| 8 | congested intervals come from SUMO alone and stay fixed across replicates | ok／ok | pass |
| 9 | congested intervals make Q3-Q5 report_only | ok／ok | pass |
| 10 | one Junction collision in one seed fails the scenario | ok／ok | pass |
| 11 | the A/A gate counts pairs deterministically | ok／ok | pass |
| 12 | a 10% Q1 bias fails at K = 20 | ok／ok | pass |
| 13 | the bootstrap is deterministic for a seed and its seed does not leak into results | ok／ok | pass |
| 14 | seed blocks never overlap | ok／ok | pass |
| 15 | seed schedule from 4 seeds | ok／ok | pass |
| 16 | the bootstrap draws seeds on both sides and returns the nearest-rank p95 (scripted rng) | ok／ok | pass |
| 17 | Q4 pools the events of the resampled seeds: no event-level resampling (R2-M1) | ok／ok | pass |
| 18 | ksDistance uses each sample's own size and the Q4 minimum judges unequal sides | ok／ok | pass |
| 19 | non-finite events throw instead of hanging, naming the quantity | ok／ok | pass |
| 20 | Q3 and Q2 leave out zones and cells fixed on the data, inside every replicate (F0-T10c) | ok／ok | pass |
| 21 | Q7 in the A/A gate counts collisions and teleports on both arms (F0-T10d) | ok／ok | pass |
| 22 | R16 congestion is flow-weighted and strictly below 40 km/h | ok／ok | pass |
| 23 | R15 schedule: multi-cell weighted s_bar and sum(s) / sum(mean) match hand values | ok／ok | pass |
| 24 | seed schedule rounding: ceil for K_start and K_max, ceil for 1.5 K | ok／ok | pass |
| 25 | seed schedule: zone_ids lists an event-free zone, and congested intervals are removed from Q3 | ok／ok | pass |
| 26 | congested is required and the interval comes from period_s | ok／ok | pass |
| 27 | createRng pins its stream and rejects seeds it would alias | ok／ok | pass |
| 28 | not_applicable quantities are declared by the runner, do not block pass and are listed (F0-T10f) | ok／ok | pass |
| 29 | Q3 minimum needs 100 events on each side; the A/A gate separates not_judged from pass; N_q is the p95 of U | ok／ok | pass |
| 30 | only Q3-Q5 may be declared not applicable, and only when neither side has events for them (F0-T10g) | ok／ok | pass |
| 31 | a replicate whose S denominator is zero is Infinity, not skipped (Q1, Q3) | ok／ok | pass |
| 32 | a Q2 cell with no speed among the drawn Junction seeds takes its all-seed mean (the fill decides the p95) | ok／ok | pass |
| 33 | an empty Q4/Q5 replicate pool is Infinity against a non-empty pool, not skipped | ok／ok | pass |
| 34 | a crossing flagged freed counts for Q3 but not for Q4 (F0-T11e amended) | ok／ok | pass |

### `research/freeway-equivalence.test.mjs`（35）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | the smoke inputs are labelled test fixtures and the smoke template is buildable (A-1) | ok／ok | pass |
| 2 | the demand realisation is deterministic per (side, seed) and disjoint across sides | ok／ok | pass |
| 3 | speed factors follow the per-class normc(1, dev_class, 0.2, 2) and its bounds, and are labelled | ok／ok | pass |
| 4 | a Junction seed result is deterministic | ok／ok | pass |
| 5 | a one-seed SUMO smoke run produces station counts and zero teleports | ok／ok | SKIP |
| 6 | lane-varying class limits are rejected with the R4 message | ok／ok | pass |
| 7 | a non-car flow to an exit is rejected with the F-01 message | ok／ok | pass |
| 8 | an end-merge entrance is rejected for equivalence with the gap message | ok／ok | pass |
| 9 | runEquivalence without sumo_overtake_right throws | ok／ok | pass |
| 10 | runEquivalence without max_runs throws | ok／ok | pass |
| 11 | planned run counts are written before any A/A run | ok／ok | pass |
| 12 | the gates run in order and give pass, fail or stochastic_mismatch on the Junction A/A gate | ok／ok | pass |
| 13 | a plan above max_runs stops with undecidable_budget and runs nothing more | ok／ok | pass |
| 14 | a SUMO teleport or collision gives invalid_sumo_run | ok／ok | pass |
| 15 | the report records the SUMO overtake-right setting, the keep-right defaults and the gaps | ok／ok | pass |
| 16 | deadEndLcPairs lists the freed (lane, attribute) pairs from netconvert.log | ok／ok | pass |
| 17 | non-finite bounds are written as strings with a note, never as null (R-M1) | ok／ok | pass |
| 18 | a class limit above the uniform limit is rejected in equivalence (F0-T11c) | ok／ok | pass |
| 19 | not_inserted is reported per side with a warning when nonzero (F0-T11d) | ok／ok | pass |
| 20 | the Junction collision audit catches a same-lane overlap (I-3) | ok／ok | pass |
| 21 | one merge per vehicle and freed-piece crossings flagged on both sides: the seed-487 pattern (F0-T11e) | ok／ok | pass |
| 22 | keep-right: changes inside a zone by vehicles with no required transfer are counted where Junction offers none (F0-T11f) | ok／ok | pass |
| 23 | the two sides get the same start lane, depart time, entry speed and factor from one realisation (I-7) | ok／ok | pass |
| 24 | SUMO in-flight vehicles are running plus waiting (M23) | ok／ok | pass |
| 25 | R-M4 voids a block-0 extension seed and an arm-0 seed before any gate, and R16 recomputes congestion per K (I-6) | ok／ok | pass |
| 26 | the spec limit must equal the template mainline limit (R10) | ok／ok | pass |
| 27 | the default seed runners give both sides the same freed pieces (F0-T11e) | ok／ok | pass |
| 28 | a failed Junction A/A grows K like the SUMO gate, and fails through to K_max as stochastic_mismatch (F0-T11g′) | ok／ok | pass |
| 29 | the report records the insertion-admission gap per side, with a warning when either side is nonzero (F0-T11h) | ok／ok | pass |
| 30 | sumoInsertion counts delayed, slowed and 0 m/s insertions and the maximum delay (F0-T11h) | ok／ok | pass |
| 31 | isFreed needs the crossing on the piece lane: a through-0 > through-1 crossing inside the piece is not flagged (N17) | ok／ok | pass |
| 32 | the default SUMO runner gets the freed pieces in its net (N6, F0-T11e) | ok／ok | pass |
| 33 | keep-right classifies a Junction trip by its SUMO end edge, the same set as SUMO (r-m5) | ok／ok | pass |
| 34 | --no-freed-pieces without --junction-only is a usage error (Task 11 carry-review M-2) | ok／ok | pass |
| 35 | --junction-only needs netconvert for the freed pieces, unless --no-freed-pieces (r-m4) | ok／ok | pass |

### `research/tdcs-readers.test.mjs`（6）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | a TDCS read without timestamp_kind is rejected, and live and revised map 10:00 to different intervals | ok／ok | pass |
| 2 | M08A takes 10:00 as 10:00-10:05 and rejects a timestamp_kind | ok／ok | pass |
| 3 | each kind parses its documented columns | ok／ok | pass |
| 4 | M06A trip information parses gantry passages in order | ok／ok | pass |
| 5 | M05A speed is unverified and the unit check reports ratios only | ok／ok | pass |
| 6 | the manual's example rows parse, and every stamp is normalised to zero-padded YYYY-MM-DD HH:mm | ok／ok | pass |

### `research/freeway-validation-metrics.test.mjs`（24）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | THRESHOLDS are the spec's fixed constants, deeply frozen, with no extra keys | ok／ok | pass |
| 2 | VF1 WAPE | ok／ok | pass |
| 3 | VF2 flow-weighted MAE | ok／ok | pass |
| 4 | VF3 GEH share | ok／ok | pass |
| 5 | VF4 on a four-interval cluster | ok／ok | pass |
| 6 | VF4 representative day by Eqs. 5-7 | ok／ok | pass |
| 7 | VF4 with one day is not_judged for III and IV | ok／ok | pass |
| 8 | VF4 criterion I allows one point outside when N_T < 20, and needs 95% from N_T = 20 | ok／ok | pass |
| 9 | VF4 rejects ragged, missing or non-finite series, and real multi-day input needs a role confirmation for every day | ok／ok | pass |
| 10 | VF5 bottleneck times | ok／ok | pass |
| 11 | VF5 runs: a single low minute is not a run, 40 km/h is not below 40, and a missing minute cuts a run | ok／ok | pass |
| 12 | VF6 total variation weighted by observed totals | ok／ok | pass |
| 13 | VF6 weights each minute by its observed total, not the simulated total | ok／ok | pass |
| 14 | VF6 skips a station with no recorded lane rules | ok／ok | pass |
| 15 | VF7 per-class WAPE | ok／ok | pass |
| 16 | VF8 KS against SUMO's | ok／ok | pass |
| 17 | VF9 any collision, teleport or vanished vehicle fails | ok／ok | pass |
| 18 | VF10 needs Junction no worse than SUMO on each metric | ok／ok | pass |
| 19 | VF10 reports incomplete when only some of VF1-VF5 and VF8 are supplied | ok／ok | pass |
| 20 | VF10 carries an incomplete input through to its own status | ok／ok | pass |
| 21 | VF10 compares VF4 by every criterion SUMO passes and by MAE | ok／ok | pass |
| 22 | every result is in_sample_diagnostic without a registration | ok／ok | pass |
| 23 | bindStations validates an explicit table and never pairs by distance (R19) | ok／ok | pass |
| 24 | simStationSeries reads the simulated VD side from createSimVdObserver output | ok／ok | pass |

### `research/freeway-cosim-boundary.test.mjs`（25）

| # | 測試 | 本閘門 JS／native | 沒有 SUMO |
| --- | --- | --- | --- |
| 1 | transfer is the minimum of demand and supply and the rest stays upstream | ok／ok | pass |
| 2 | the ledger throws on a one-vehicle loss naming the step | ok／ok | pass |
| 3 | a vehicle in custody counts once in the two-way identity | ok／ok | pass |
| 4 | a non-empty session problem list throws | ok／ok | pass |
| 5 | the per-step ledger series keeps every row and the min_expected residual | ok／ok | pass |
| 6 | the per-step ledger series recounts failing identities on hand-built rows (Task 14 r-m2) | ok／ok | pass |
| 7 | min_expected is recorded but never checked | ok／ok | pass |
| 8 | a teleport throws | ok／ok | pass |
| 9 | step alignment rejects a 1 s SUMO step | ok／ok | pass |
| 10 | percentiles of a known sample | ok／ok | pass |
| 11 | the timing block reports each part and bins steps by the SUMO vehicle count | ok／ok | pass |
| 12 | a window cut clips lanes and marks entry and exit lanes | ok／ok | pass |
| 13 | a window that splits a required zone throws | ok／ok | pass |
| 14 | a window bound inside an acceleration or deceleration lane throws (carry A-2) | ok／ok | pass |
| 15 | a window bound on an element station or seam throws | ok／ok | pass |
| 16 | a bound on an added lane that lies wholly outside the window is accepted (Task 14 r-m1) | ok／ok | pass |
| 17 | a window cannot contain or touch a dead-end entrance (F0-T14f) | ok／ok | pass |
| 18 | a merge seam whose hold the upstream bound cuts throws | ok／ok | pass |
| 19 | the probe hands in only on the entry lanes at the upstream bound | ok／ok | pass |
| 20 | a window lane that starts or ends inside the window throws | ok／ok | pass |
| 21 | a window hotspot resets in CorridorWorld and carries a car from its entry lane to the exit ramp | ok／ok | pass |
| 22 | more than one hotspot is reported unsupported | ok／ok | pass |
| 23 | a collision, or a missing or unparsable collision file, fails the run (F0-T14e) | ok／ok | pass |
| 24 | a second hand-in of the same SUMO vehicle throws | ok／ok | pass |
| 25 | a window is cut only from a buildable template (final-review m-5) | ok／ok | pass |
