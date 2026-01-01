# G12 F1 final gate（Task 18）

這份是 G12 第 1 期（F1，高速公路互通道範本）分支 `g12-f1` 的最後閘門紀錄：全套測試與 BASE 的比較、中立性檢查、十二型的 JS 與 native 比較，以及交接清單、待你簽核的項目與沒有做到的部分。數字取自本任務的執行結果、`provenance.md`、`equivalence-plan.md` 與各任務的報告；括號裡是裁決編號（F1-C）或計畫條目（F1-R）。

## 0. 先看這幾點

- **12 型全部建好**（含 Task 16 的 SPUI、DDI、雙 C），全套測試在 JS 與 native 都沒有 F1 造成的失敗；BASE 的每一行都在、順序不變（第 2 節）。JS 第 1 次有一個與 F1 無關的時間斷言失敗（`meso-data` 的 `archive pacing`），單獨重跑與第 2 次全套都通過。
- **11 型沒有通過排空硬門檻**（U8 (α)，第 6 節）；只有 basketweave 排空。這些是記錄，沒有因此改任何值。
- **JS 與 native 的結果逐位元相同**：十二型的 SUMO 一側 CLI 有 10 型相等，另 2 型（cloverleaf、cloverleaf_cd）兩個模式都在 `reset` 前被搜尋預算拒絕；`freeway-interchange-cli.mjs` 照計畫指令跑不起來（12 型都被拒），改用打開 U6 (a) 選項的診斷腳本，12 型 JS 與 native 相等（第 4 節）。**這兩個問題需要你或主控決定**。
- **P1 的原始結果是 exit 1**（Task 4b 依 U6 (a) 動了兩個引擎檔，已簽核的例外）；從 Task 4b 最後一個引擎 commit 起算是 exit 0（第 3 節）。
- **待你簽核的項目列在第 9 節**（C-181～C-188 與各 F1-C 裁定），合併前要簽（U1）。
- **G27 1b 還沒合併進 main**，所以沒有合併 main，閘門是 JS 與 native 兩種跑法（第 1 節）。

## 1. 本任務的 commit 與環境

| 項目 | 內容 |
| --- | --- |
| BASE（Task 1，`BASE.txt`） | `c95f3ce`（P1～P5 與計數都以它為基準） |
| 本任務的起點 | `177522e`（Task 17 fix round 1） |
| 本任務的 commit | `G12 F1: final gate`，只有這份文件；沒有改任何程式或測試 |
| Node | v24.22.3（`.junction-env/activate.sh`） |
| native 模組 | `.verification/g12-f1/nbuild/junction_core.node`，sha256 `73b6318d…7efc11`，與 `BASE.txt` 相同；本計畫沒有改 C++，所以沒有重建 |
| `origin/main` | 本任務開始時 `98d5901`，結束前再查是 `8ba9b59`；與本分支的共同祖先是 `039e812`，之後 main 有 90 個 commit |
| G27 1b | **沒有合併**：`git grep -l '"pre-g27"'` 與 `JUNCTION_BEHAVIOUR_LEGACY` 在 `origin/main` 的 `*.mjs`、`*.js`（排除 `research/fixtures`）都沒有結果。所以沒有合併 main，閘門是兩種跑法 |
| main 的變動範圍 | 比對 `039e812..origin/main`：28 個非 `docs/` 檔（`port/`、`research/exploration-*` 等，AV P2 與其他工作），沒有任何一個在 `research/corridor-lane-change.mjs`、`research/corridor-world.mjs`、`native/`、`physics/`。`git merge-tree` 試合併（不動工作樹）只有兩個衝突，都是文件：`docs/realism-goals.md`、盤點表 `2026-11-26-g27-rule-inventory.md`。這是交接用的資訊，**不是**已執行的合併 |
| 負載 | 每次全套與每批 CLI 執行前等 1 分鐘負載低於 4；各次的起訖負載在表中 |
| 資料與 SUMO 規則 | 沒有讀 `research/fixtures` 的資料、沒有讀任何保留資料、沒有讀 SUMO 原始碼；SUMO 只以黑箱執行（`netconvert`、`sumo`） |

本任務留下的檔案都在 `.verification/g12-f1/t18/` 與 `.superpowers/sdd/2026-11-28-g12-f1/t18/`（不進版本控制）。

## 2. 全套測試（Step 2）

- 指令：計畫 Global Constraints 的 SUITE，逐字照用，`shopt -s globstar`，加 `JUNCTION_PYTHON=~/miniconda3/bin/python3`、`--test-reporter=tap`。JS 用 `env -u JUNCTION_NATIVE_CORE`；native 用 `JUNCTION_NATIVE_CORE=$NB/junction_core.node`。
- 樹：`177522e`（本任務沒有改任何被追蹤的檔案；`git status --porcelain` 前後都只有 `?? .superpowers/`，那是本分支一直就有的未追蹤目錄）。
- 兩種模式先後執行（不平行），每次開始前負載都低於 4。
- 比較的 BASE：JS 用 `.verification/g12-f1/base-js.tap`（`BASE.txt`：2987 個測試；其中 `studio/site-import.test.mjs:34` 在原始執行逾時被取消，另以相同提交單獨重跑通過）。native 用 `BASE.txt` 記的分段結果（345 個檔的乾淨補集加五組長時間 director 測試），合計 2987 個、2985 通過、2 SKIP；原始的整套 native 執行被繼承的 Git 環境變數汙染（8 個失敗），不當作 BASE。

| 模式 | tests | suites | pass | fail | cancelled | skipped | todo | `not ok`（不含 todo） | 開始負載 | 結束負載 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| BASE JS（`BASE.txt`） | 2987 | 0 | 2949 | 0 | 1 | 37 | 0 | 1（取消的 site-import，單獨重跑通過） | | |
| BASE native（分段，`BASE.txt`） | 2987 | 0 | 2985 | 0 | 0 | 2 | 0 | 無 | | |
| **預期 JS** = BASE + 254 | 3241 | 0 | 3191 | 0 | 0 | 37 | 13 | 無 | | |
| **預期 native** = BASE + 254 | 3241 | 0 | 3226 | 0 | 0 | 2 | 13 | 無 | | |
| **JS，第 1 次**（13:38–13:56） | 3241 | 0 | 3190 | 1 | 0 | 37 | 13 | 1：`archive pacing: the default follows terms item 10 and every fetcher shares one clock`（`research/meso-data.test.mjs:198`） | 2.78 | 1.50 |
| **JS，第 2 次**（14:44–15:01，同一棵樹，為確認那個失敗而重跑） | 3241 | 0 | 3191 | 0 | 0 | 37 | 13 | 無 | 0.92 | 1.41 |
| **native**（13:56–14:13） | 3241 | 0 | 3226 | 0 | 0 | 2 | 13 | 無 | 1.50 | 1.56 |

預期通過數的算法：BASE 通過數加上新增測試的通過數（254 個裡 241 個通過、13 個 todo）；JS 另加 1，因為 BASE 取消的那個 site-import 測試在這次通過。結束負載是本身這次執行造成的（node 平行跑測試檔）；JS 第 1 次的負載在執行中曾高到 40 以上，期間還有別的工作在同一台機器上跑。

### 比較方法與結果

- 照 Global Constraints：以 `sed -E 's/^( *)(not )?ok [0-9]+ /\1\2ok /'` 去掉 TAP 編號，比 `not ok` 清單與 `# tests`、`# suites`、`# pass`、`# fail`、`# cancelled`、`# skipped`、`# todo`；再 `diff` 結果行，看有沒有 `<` 行。腳本：`.verification/g12-f1/t18/compare.sh`、`order-check.py`、`native-check.py`、`js-check.py`。
- **順序與內容。** 把 BASE 的每一行（去掉 `# SKIP`／`# TODO` 後綴的名稱）依序找進本次輸出：JS 與 native 都是 2987 行全部依原來順序找到，0 行遺失。
- **native：** 對 `BASE.txt` 的分段 BASE（2987 行），本次輸出的每一行都在，0 行遺失、多出 254 行；兩個 SKIP 與 BASE 相同（TraCI 兩個需要 `TRAFSIM_LIVE_SUMO=1` 的測試）。`not ok` 清單只有 13 條 `# TODO`。
- **JS：** 與 `base-js.tap` 相比，`diff` 的 `<` 行只有兩條，都有交代：
  - `not ok - one map import validates input and publishes a replay with its OSM source and driving side`：BASE 中被取消的 site-import 測試，這次通過（BASE 另有單獨重跑通過的紀錄）。
  - `ok - archive pacing: …`：這次第 1 次執行變成 `not ok`，原因見下。
- **37 個 JS SKIP 與 BASE 逐行相同。**
- **新增的 254 行**全是頂層：241 行 ok、13 行 `not ok … # TODO`；沒有新的 SKIP。逐檔清單見附錄 A。

### 那一個意外的失敗

`research/meso-data.test.mjs:198` 的 `archive pacing` 測試在 JS 第 1 次執行失敗：`gap 31.4218 ms`，斷言 `starts[k] - starts[k-1] >= 35`（兩個 fetcher 共用的 40 ms 節奏）。它用 `performance.now()` 量牆鐘間隔，是負載敏感的時間斷言。判斷它與 F1 無關的依據：

- `git diff c95f3ce..HEAD -- research/meso-data.mjs research/meso-data.test.mjs` 為空，F1 沒有碰這個檔也沒有碰它的相依；
- native 全套同一測試通過；
- 負載 1.3 時單獨重跑這個檔，JS 與 native 都是 16/16 通過（`meso-js-sumo.tap`、`meso-native-sumo.tap`）；
- 同一棵樹的第 2 次完整 JS 全套（1 分鐘負載 0.92 開始）沒有這個失敗：3241 個測試、3191 通過、0 失敗、0 取消、37 SKIP、13 todo，正好等於預期，BASE 的 2987 行依序全部在（只有 BASE 取消的那一行變成通過）。

沒有改任何東西。

### 沒有 SUMO 時的預期

兩種模式的預期結果相對上面的 BASE 加上：F0 的 5 個依賴 SUMO 的測試 SKIP（BASE.txt：`P4 without SUMO: 313 passed, 5 skipped`），再加 F1 新增的 19 個 SKIP（附錄 A）。所以沒有 SUMO 時預期 JS 為 37 + 5 + 19 = 61 個 SKIP，native 為 2 + 5 + 19 = 26 個 SKIP，每個測試的結果其餘不變。**全套沒有在無 SUMO 環境跑**（BASE 也只對 F0 的 14 個檔做過無 SUMO 的檢查）；本任務實際跑過的是：

- F0 的 14 個檔（P4），有 SUMO：JS 與 native 都是 318/318 通過；無 SUMO（隔離工作目錄、`SUMO_HOME` 未設、PATH 不含 SUMO）：JS 與 native 都是 313 通過 + 5 SKIP，等於 `BASE.txt`；
- F1 新增的 9 個檔：有 SUMO 時各自 JS 與 native 相同（241 通過 + 13 todo）；無 SUMO 時 JS 與 native 相同（222 通過 + 19 SKIP + 13 todo）。

## 3. 中立性檢查（Step 3）

| 檢查 | 結果 |
| --- | --- |
| **P1** 引擎沒動 | `git diff --quiet c95f3ce..HEAD -- <引擎路徑>` **exit 1**（原始結果，如實報告）。差異只有 Task 4b（U6 (a)，C-188，已簽核的例外）的三個檔：`M research/corridor-lane-change.mjs`、`M research/corridor-world.mjs`、`A research/corridor-required-successors.test.mjs`。從 Task 4b 的最後一個引擎 commit（`3240dd0`）起算：`git diff --quiet 3240dd0..HEAD -- <引擎路徑>` **exit 0**；之後的 commit 沒有再碰引擎路徑。`native/`、`physics/`、`studio/`、`library/`、`parity/`、`cosim/`、`port/`、`scripts/` 對 BASE 的差異為空 |
| **P2** 名稱 | 47 行 `A`、10 行 `M`。`M` 行：計畫書、盤點表、五個 F0 模組（`freeway-template.mjs`、`freeway-elements.mjs`、`freeway-sumo-export.mjs`、`freeway-measures.mjs`、`freeway-equivalence.mjs`）、`freeway-checker.mjs`（F1-C9 追加的可改 F0 模組）、以及 Task 4b 的兩個引擎檔。`docs/realism-goals.md` 沒有改（進度由主控更新）。計畫書 P2 原文只列五個 F0 模組，所以 `freeway-checker.mjs` 與兩個引擎檔是已簽核或已裁定的追加，**不是**計畫原文的 |
| **P3** 沒有匯入 F1 模組 | 輸出兩行：`research/freeway-design-code.mjs` 與 `research/freeway-design-code.test.mjs`。已知的誤報：兩個檔只在註解與路徑字串裡寫了規格檔名 `2026-11-27-g12-freeway-interchange-design.md`，與 `freeway-interchange…` 的 regex 撞名；BASE `c95f3ce` 的同兩行相同，沒有 import。五個 F0 模組與 `freeway-checker.mjs` 沒有任何 import 或 from 提到 F1 模組 |
| **P4** F0 測試沒改且通過 | `git diff --quiet c95f3ce..HEAD -- <14 個檔>` exit 0。有 SUMO：JS 318/318、native 318/318；無 SUMO：JS 與 native 各 313 通過 + 5 SKIP。等於 `BASE.txt` |
| **P5** F0 冒煙雜湊 | `junction-seed.json` sha256 在 JS 與 native 都是 `522507f1d30601523ac1061f4e9ebb1acad8fa42acfd0b6b0f9e4c93c1bc02fc`，等於 `BASE.txt` |
| **P6** 自己的測試 | 新增 254 個測試在 JS 與 native 都通過（13 個 todo 是 U8 (α) 的失敗記錄） |

- **P1 的計畫原文要改一次：** 因為 Task 4b，P1 對 `$BASE` 恆為 exit 1，要改成「對 `3240dd0` 或各任務的差異為空」（ledger 已記為主控在最終審查改）。
- **P5 與 P4 的負載：** P5、P4、meso 重跑與各檔重跑都在 1 分鐘負載 1.0–1.7 時開始。

## 4. JS 與 native 的輸出比較（Step 4，F1-R20，review I-7）

使用 U6 (a)，所以每型用自己的夾具需求（`research/g12-equivalence/f1/<type>.demand.json`）。每種模式每型跑一次，腳本 `run-step4.sh`、`run-cli-optin.sh`；紀錄與輸出在 `.verification/g12-f1/t18/step4/`。每批開始前負載低於 4：CLI 兩批 1.22；SUMO 一側 JS 批 1.22 → 1.45、native 批 1.45 → 1.20；診斷腳本兩批 0.93 → 1.17。**記錄，不固定。**

### 4.1 `freeway-interchange-sumo.mjs --junction-only --seed 1`（SUMO 一側的 Junction 種子）

指令：`node research/freeway-interchange-sumo.mjs --type <t> --demand research/g12-equivalence/f1/<t>.demand.json --junction-only --seed 1 --out …`。

| 型 | JS：`junction-seed.json` sha256 | native：`junction-seed.json` sha256 | 結果 |
| --- | --- | --- | --- |
| diamond | `ca7061880a7cef4ceca6bec3451dba18c8df0f1df4ac0e0e858e030025b83ccb` | `ca7061880a7cef4ceca6bec3451dba18c8df0f1df4ac0e0e858e030025b83ccb` | 相等 |
| trumpet | `7ac1c673b8429d429044a20a0e5713a0bfa45a89bff4b68d00337b84a26f191b` | `7ac1c673b8429d429044a20a0e5713a0bfa45a89bff4b68d00337b84a26f191b` | 相等 |
| parclo_a2 | `9ab67e1bc578ac3da709464910f0e85f667491bf9438e58ef55d99397dadb5f2` | `9ab67e1bc578ac3da709464910f0e85f667491bf9438e58ef55d99397dadb5f2` | 相等 |
| cloverleaf | `無` | `無` | 兩個模式都被 `reset` 以 `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT` 拒絕（無輸出） |
| cloverleaf_cd | `無` | `無` | 兩個模式都被 `reset` 以 `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT` 拒絕（無輸出） |
| directional_y | `e6bac62c7b2d30ed5c1cde28567f3f499bb135756ebe2a499b5855b41c300d8f` | `e6bac62c7b2d30ed5c1cde28567f3f499bb135756ebe2a499b5855b41c300d8f` | 相等 |
| basketweave | `3c84507b2c061088763eb5c8c840fbe235fce07f281e0ebafef483dacff3c64c` | `3c84507b2c061088763eb5c8c840fbe235fce07f281e0ebafef483dacff3c64c` | 相等 |
| stack | `9eb1073a11192a03a96f1e586c51b0bea82f49f8dbb3e19f1b0038d6ecb7f2c7` | `9eb1073a11192a03a96f1e586c51b0bea82f49f8dbb3e19f1b0038d6ecb7f2c7` | 相等 |
| turbine | `63b09aef2988ca9db69c83200159cb8b245ab11305f61628074653386efd1abf` | `63b09aef2988ca9db69c83200159cb8b245ab11305f61628074653386efd1abf` | 相等 |
| spui | `26e2db288b5363487145380e5b73405174c51b175ed4ca2d2818cd0d90754216` | `26e2db288b5363487145380e5b73405174c51b175ed4ca2d2818cd0d90754216` | 相等 |
| ddi | `dce9f0675da253d20276bab850a792d12bac0f408fe89bb30885e31127718ebf` | `dce9f0675da253d20276bab850a792d12bac0f408fe89bb30885e31127718ebf` | 相等 |
| double_c | `e0dc6204ec3c36921a3fd371a68ac0416f57f14afbae9d07f975f4a92fc1bc5f` | `e0dc6204ec3c36921a3fd371a68ac0416f57f14afbae9d07f975f4a92fc1bc5f` | 相等 |

- **10 型 JS 與 native 逐位元相同**，沒有任何一型不同。
- **cloverleaf 與 cloverleaf_cd 沒有輸出（兩個模式一樣）。** 訊息：`REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT: EB-through-0 -> SB-through-0 exceeds the scenario budget (search 14 of 4096, scenario 32768 of 32768 state units)`（cloverleaf）與 `NB-through-0 -> WB-through-0 … (search 70 of 4096, scenario 32768 of 32768 state units)`（cloverleaf_cd）。夾具需求 1,200 s 的車次多，每個準備場景的搜尋預算 32,768（C-188，[選擇]，依 Codex 原型量測）用完，`reset` 在世界改變前拒絕，這是設計的行為（C-188）。180 s 的排空測試用較少車次，不會碰到。**我沒有改預算或需求**；結果是這兩型的 SUMO 一側 CLI 在 1,200 s 夾具需求下跑不起來。這影響 cloverleaf 與 cloverleaf_cd 之後的 E-G2（U3 目前只排 diamond），要由你決定是否調預算或縮短需求。

### 4.2 `freeway-interchange-cli.mjs --seed 1 --duration-s 180`（計畫指令）

**12 型在兩個模式都失敗：exit 1，沒有 `run.json`。** 例：diamond：`interchange flow 3 requires a lane change after successor lanes: EB-through-0 → WB-through-0`；其餘十一型同類（trumpet：`flow 12 … SP-in → EB-through-0`；cloverleaf：`flow 1 … EB-through-0 → SB-through-0`；spui：`flow 19 … CR-NB-in → EB-through-0`；等）。原因：Task 3 的記錄器 `research/freeway-interchange-cli.mjs` 的 `CLOSED_LOOP` 只有 `following` 與 `leader_headway_s`，沒有 `required_successor_transfer_routes`（U6 (a) 是預設關的選項，情境測試與等效對照 runner（`research/freeway-equivalence-f1.mjs:295`）都明示設定，只有這個 CLI 沒有）。這是程式缺口，不是 JS 與 native 的差異，所以**照規則沒有修改**，只報告。

**診斷（不是 CLI 本身）：** 用 `.verification/g12-f1/t18/cli-opt-in.mjs`，步驟與 CLI 的 `main()` 相同（同一個 `runInterchange`、同一組 `CLOSED_LOOP`），只在 `closed_loop` 多加 `required_successor_transfer_routes: true`。種子 1、180 s。`run.json` 的 sha256：

| 型 | `run.json` sha256（JS = native）| 相等 |
| --- | --- | --- |
| diamond | `b869cb40fd543c99fec1fc72dae39e65062d8877054f329b67279ba20aaab783` | 是 |
| trumpet | `2b7c4ae50fab7e04879dd9a8c19c7c6cf5df463c997a27f1d9aaa553de7e5640` | 是 |
| parclo_a2 | `d4bd4c0bfdbf2f263db90f594def0fe1696be9799831789f4b0ea8f7baee9a1a` | 是 |
| cloverleaf | `e37a85ad67fac21c439785795d8420ed05aa1c006984949ceb7301d55bde2270` | 是 |
| cloverleaf_cd | `dad84bb6a94a63db30c6946d57202dc0f3ee27cc4f78145bd5ccb4f1c11c55ed` | 是 |
| directional_y | `0184586f0b9778760679a0fbac2520af22e2a49b716b78cbfbcba036067120c8` | 是 |
| basketweave | `a6c5349f5b8f7f83281eb312b98050813e01c9a4ab86b3e8335233aab3c0db66` | 是 |
| stack | `aaa5701e557cee95b38f8a73fa37c5946c11d8557202fedaa49f99262efe0b45` | 是 |
| turbine | `0da27f4a45d88a1e79bf26994c55091b2bdecda2ae4bb066c96b4adf25fbd38f` | 是 |
| spui | `4f1ae9bca3eef8ffcd69c5a0681831bd411bd8ce86d2609046589e09d38e5683` | 是 |
| ddi | `539d2b125ff8d2338f0abc9eb3f74a2d745f593904aae27b9bd4b567d70bc6e7` | 是 |
| double_c | `306b72b0b94302f0e5add389793c3a8f50ebb2cac5217984693aded8b458393f` | 是 |

- 12 型 JS 與 native **全部相等**。這證明記錄器的輸出在兩個後端一致；若要用 CLI 本身重現這個表，要先讓 CLI 設定該選項（一行，屬於 Task 3 的檔案），那是一個程式修正，要你或主控決定（本任務不改）。

## 5. 已建範本，以及 Task 16 有沒有執行

`INTERCHANGE_TYPES` 的 12 型全部建好，每型都有 `research/g12-interchanges/<type>.json` 與 `research/g12-equivalence/f1/<type>.demand.json`。**Task 16 執行了**（使用者 U2：群組 8 現在建置，路口只用保護時相）。

| 型 | 任務 | 最後 commit | 備註 |
| --- | --- | --- | --- |
| diamond | 5、6 | `3799f07`、`a62e4e9` | U3 唯一做完整等效對照的型 |
| trumpet | 7 | `27e851a` | |
| parclo_a2 | 8 | `091b2f2` | e2 取 1930 m（F1-C8） |
| cloverleaf | 9、10 | `90ef78c` | 2Lr 兩列依計畫為不合格，`buildable` 仍為 true |
| cloverleaf_cd | 10 | `90ef78c` | 集散道出口流量只從車道 0（F1-C11） |
| directional_y | 11 | `e5cdd2b` | 三層結構（F1-C15） |
| basketweave | 12 | `0f48d53` | 唯一在 600 s 內排空的型 |
| stack | 15 | `21aaa4d` | 3,800 m 車行道 |
| turbine | 15 | `21aaa4d` | 3,800 m 車行道 |
| spui | 16 | `f9f018d` | 路口只用保護時相（C-186） |
| ddi | 16 | `f9f018d` | |
| double_c | 16 | `f9f018d` | 橫交道右轉上高速公路未服務（F1-C30） |

另有 Task 4b（U6 (a) 引擎選用，C-188）、Task 13（彎道換道區）、Task 14（雙車道匝道）與 Task 17（等效估算）。

## 6. 排空門檻（U8 (α)）：哪些型沒過

使用者 2026-11-30 答 U8a：H = 600 s；U8b (α)：門檻保留，失敗的型測試標 `todo`，在這裡報告為失敗。**沒有因結果改任何需求、號誌計畫、幾何或 H。** 數字取自本次全套測試的 `todo` 訊息，JS 與 native 完全相同（兩份 TAP 的 13 條 `not ok # TODO` 逐字相同）。

| 型 | 進場 | 完成 | 最後完成 | 600 s 時未完成 | 失敗機制（來源） |
| --- | ---: | ---: | ---: | ---: | --- |
| diamond | 457 | 176 | 599.5 s | 281 | 出口匝道連接道排隊（wb-off 43、eb-off 39）回堵主線（provenance Task 5） |
| trumpet | 225 | 205 | 594.2 s | 20 | M_out 約每 6.0 s 放行 1 輛，出口需求 1,800 veh/h（Task 7） |
| parclo_a2 | 457 | 236 | 599.5 s | 221 | 同診斷數字（Task 8），未另做機制分析 |
| cloverleaf | 572 | 318 | 599.6 s | 254 | 單一交織車道上進出車互等（Task 10） |
| cloverleaf_cd | 321 | 265 | 526.7 s | 56 | 526.7 s 起停住，機制同上（Task 10） |
| directional_y | 225 | 207 | 599.2 s | 18 | M_br 約每 6.0 s 放行 1 輛（Task 11） |
| stack | 554 | 516 | 599.7 s | 38 | x1 必要換道窗每 5.6 s 一次換道，排空需求出口 1,800 veh/h（Task 15） |
| turbine | 554 | 510 | 598.5 s | 44 | 同上 |
| spui | 361 | 185 | 581 s | 176 | 每條停止線每 5.1–5.8 s 放行 1 輛（Task 16） |
| ddi | 448 | 229 | 599.1 s | 219 | 同上 |
| double_c | 419 | 199 | 599.9 s | 220 | 同上 |
| **basketweave** | 120 | 120 | 587.1 s | 0 | **通過**（唯一） |

- 11 型未過硬門檻，1 型（basketweave）通過。
- 「600 s 時未完成」欄是進場減完成；provenance 對 diamond（281）、SPUI（176）、DDI（219）、雙 C（220）另有直接的在路上計數，與相減相同。
- 另有兩個 `todo`（不屬於「完成數」）：`a weave admits entering, exiting and ramp-to-ramp cars for 120 s and drains by 600 s`（Task 9：進場 56、完成 19、最後完成 242.2 s，37 輛未完成；單一交織車道上的對等等待）；`the two-lane drain run has no missed_exit`（Task 14：65 進場全部完成、最後完成 340.7 s，1 輛錯過出口 `out0-1`，`source_clearance` 間距 56.5 m、需要 77.5 m，約在鼻端前 285 m）。
- 所有型的**安全檢查都是一般測試，全過**：零足跡重疊、重播逐幀相同、全部進場、沒有其他消失（F1-C5）。
- 失敗的是「供需配對」，不是引擎安全問題。這些數字只是記錄，沒有用來挑選任何值（計畫 Global Constraints）。

## 7. 結構缺口與結構車道（每型）

結構車道在執行前由範本決定（F1-R11），不進 Q1、Q2，另外報告。下表由本任務對十二型逐一執行 `exportInterchangeSumo` 取得（`.verification/g12-f1/t18/structure.json`，不進版本控制）。

| 型 | 結構車道數 | 說明 | F1 缺口 |
| --- | ---: | --- | --- |
| diamond | 12 | 兩個號誌路口的所有進出車道 | terminal-yellow-rules、terminal-internal-lanes、lane-limit-semantics |
| trumpet | 末端匯流 M_out 下游的車道 | end-merge-no-sumo-form、lane-limit-semantics |
| parclo_a2 | 12 | 兩個號誌路口的進出車道 | terminal-yellow-rules、terminal-internal-lanes、lane-limit-semantics |
| cloverleaf | 沒有號誌路口、沒有末端匯流（加速車道都是死路） | lane-limit-semantics |
| cloverleaf_cd | 同上 | lane-limit-semantics |
| directional_y | M_br 下游的車道 | end-merge-no-sumo-form、lane-limit-semantics |
| basketweave | M_F 下游的車道 | end-merge-no-sumo-form、lane-limit-semantics |
| stack | | lane-limit-semantics |
| turbine | | lane-limit-semantics |
| spui | 一個號誌路口的進出車道 | terminal-yellow-rules、terminal-internal-lanes、lane-limit-semantics |
| ddi | 12 | 兩個號誌路口的進出車道 | terminal-yellow-rules、terminal-internal-lanes、lane-limit-semantics |
| double_c | 10 | 兩個號誌路口的進出車道 | terminal-yellow-rules、terminal-internal-lanes、lane-limit-semantics |

- 每型另帶 F0 的缺口（每條車行道的 `F-14:end-merge-no-sumo-form`、`netconvert:dead-end-lc-prohibition`、`G12-D8:missed-exit-continuation` 等，見 F0 final-gate §5）。
- **等效對照在終端與匯流只部分成立：** 終端的進出車道與末端匯流下游的連接道不進 Q1、Q2（F1-R11），末端匯流沒有文件記載的 SUMO 形式（F0 R26）。
- **檢查器的已知不合格列**（`buildable` 全部為 true，依 F1-C12 記錄、不改版面）：

| 型 | 不合格列 | 內容 |
| --- | ---: | --- |
| trumpet | 連接道坡度，建議值 |
| cloverleaf | 2Lr 鼻端距離（最小與建議各 4 列；依計畫，交織 220 m 對 560／300） |
| cloverleaf_cd | 16 | 2Lr 建議鼻端距離 4 列；緩和曲線長度建議值 12 列（Ls 73.16 對 73.1616，F1-C12） |
| directional_y | 連接道坡度，建議值（F1-C16） |
| spui | 入口匝道坡度 5.75%，建議值（F1-C33） |
| 其餘七型 | 0 | |

  各型的檢查列都有 `not_tabulated` 列（垂直淨空沒有 規範 數值，F1-R15）。

## 8. 使用者決定 U1–U8

| 決定 | 使用者答覆（2026-11-30） | 解開的任務 |
| --- | --- | --- |
| U1 C-181～C-187 簽核 | 合併前核准；現在繼續執行 | 全部（沒有任何既有行為依賴它們） |
| U2 群組 8 | 現在建置，路口只用保護時相 | Task 16（已執行：SPUI、DDI、雙 C） |
| U3 E-G2 排程 | 只對 diamond 做完整對照；其他型只有匯出、結構檢查與 runner 冒煙 | Task 17（只寫先驗估算） |
| U4 兩個待裁定值 | 不變，維持待裁定 | 無（見第 10 節） |
| U5 等效範圍 | 整個互通道（簽核的預設） | Task 6、17 |
| U6 後繼車道之後的必要轉換 | (a) 預設關的引擎選用 `closed_loop.required_successor_transfer_routes`（C-188 待簽核；預算 4,096／32,768 是 [選擇]；在 G27 1b 合併後再落地，或 rebase） | Task 4b、Task 3 完整測試、Tasks 5–8、10–12、15、16 的情境，以及本任務 Step 4 的 SUMO 一側 |
| U7 雙車道出口的位移樁 | (c2) 反向圓弧 R 1,000 m、不用螺旋、樁長 120 m | Task 14、15（夾具不變） |
| U8a 排空範圍 | 全部型 H = 600 s（進場 180 s 或測試所述的進場窗） | 所有「進場後排空」測試 |
| U8b 無法排空時 | (α) 保留硬門檻、測試標 `todo`、本檔報告為失敗；不因結果改值 | 同上；第 6 節列出 |

**U8c（鑽石型新值）因 (α) 不需要。** U6 (a) 之下 OD 缺口項目不適用，但仍有下列覆蓋缺口（需求檔與測試已確認不可達或不涵蓋）：

- **雙 C（F1-C30）：** 橫交道右轉上高速公路（NB → EB through-0、SB → WB through-0）沒有服務。
- **集散道版苜蓿葉（F1-C11）：** 出口流量只從主線車道 0，不測內側車道出口（引擎每車最多 4 次必要轉換）。
- **左側入口（F1-C17）：** 需求終點在它併入的車道（EB-through-2）上，不跨車行道（directional_y 的 BR-in）。
- **堆疊式、渦輪式：** 從連接道來的流量終點在 `<C>-add-e1`（引擎無法規劃 add-e1 到 through-0 的轉換）。

## 9. 待簽核項目（合併前由你簽，U1）

狀態欄皆為「待簽核」。**不簽的後果**一欄說明改哪裡。盤點表 §2.26 有 C-181～C-188 八列；F1-C 裁定與各任務的待簽核細節記在 `provenance.md`。

| 編號 | 內容 | 不簽的後果 |
| --- | --- | --- |
| C-181 | 交織區降階：交織車道沿用 `ramp_acceleration` 角色；頭部減速段與尾部加速段只當版面車道與檢查器輸入（F1-C10）；整條交織車道用入口匝道速限；一入口只降一個交織（尾段再接下一出口時丟錯）；檢查器對 f1 交織用 `weave_anchor`（F1-C9，`freeway-checker.mjs` 列入可改的 F0 模組） | 交織版型（cloverleaf、cloverleaf_cd、basketweave）要改降階方式 |
| C-182 | 左側匝道：車道、連接與必要轉換區；左側入口遇末端匯流時丟錯；左側出口跨末端匯流接縫時，從入口匝道來的車在 `reset` 被拒；左側出口的 `lane0_lane_id` 是 through-(N−1) | 左側版型（directional_y）與左側測試 |
| C-183 | 彎道換道區用相配的車道站點；站點配對由 F1 呼叫端注入（F1-C21）；虛線區在曲線上也帶站點配對（F1-C22）；彎道出口測試的夾具（ARC 線形、出口 1100 m） | 目前沒有任何已出貨範本是彎的車行道（地圖雜湊不變） |
| C-184 | 分流與匯流用既有連接與衝突欄位：匯流 branch 0 由右側收斂、branch 1 在中心線；分流與匯流的支線可以是地面車道（Task 8、12 的延伸解讀）；`convergence_side`（F1-C19，basketweave 的 M_F 用 "left"）；收斂段為直線漸變；收斂距離 35 m（見第 10 節） | trumpet、directional_y、basketweave 與所有分流 |
| C-185 | 雙車道匝道的選擇車道、增加車道與切點；U7 (c2) 位移樁 R 1,000 m／120 m；選擇車道換道區縮短（F1-C23，按車型 F1-C27，衝突車型取聯集 F1-C28，虛線區 F1-C26，坡度弦長係數）；自家元件的換道不受切點阻擋（F1-C25）；切點車道字面 `through-0.xx1`；雙車道匝道需要 `ramp_shift.emax`、只做右側 | stack、turbine 與 Task 14 的雙車道測試 |
| C-186 | 號誌終端：固定時制、保護相位、`conflict_movement_ids`；F1-C29 連接道半徑（SPUI R 420、DDI R 150）；F1-C31 SPUI 出口匝道拆兩個 10/3/2 s 時相（週期仍 90 s）；F1-C32 DDI 匝道車流的時相；F1-C33 SPUI 入口匝道坡度 5.75%（2 列建議值不合格）與 z_control 分數 0.85、0.55；兩個 DDI 路口 offset 0、不協調 | diamond、parclo_a2、spui、ddi、double_c 的終端 |
| C-187 | 死路加速車道只保留小客車必要轉換；沒有轉換的直行路線可有其他車種（匝道流量只有小客車） | 見第 13 節 |
| C-188 | 引擎選用 `closed_loop.required_successor_transfer_routes`（預設關，關時輸出不變）；搜尋預算 4,096／32,768（依 Codex 原型量測的 [選擇]）；與 G27 1b 改同樣兩個引擎檔的合併順序；已知疑慮：選用加切點時，只有「錯過出口」的鏈進切點車道會不會被拒（reason `no_entry_window`，未測） | 所有 U6 (a) 的情境與測試；整個 F1 的 OD 覆蓋 |
| F1-C8 | 幾何配合值：e2 取 1930 m（parclo_a2）；`crossroad.diverge_y_m` 30；F1-C14 M_br 取 230 m 與支線順序 `[wb_to_br, eb_to_br]`；F1-C30 雙 C 取 e1 1490、x1 1070 | 這些型的版面（重新擬合） |
| F1-C11 | 集散道出口流量只從車道 0（24 組，不是 40 組） | 需要引擎放寬 4 次必要轉換上限 |
| F1-C12 | 檢查器不合格列（第 7 節）照原樣保留，Ls 73.16 | 要改版面 |
| F1-C13 | 系統交流道需求 12,000 veh/h（出口量等於相鄰車行道的入口量），不是尺寸表的 15,200 | 重算等效估算與需求檔 |
| F1-C15、C16 | directional_y 的三層結構（z_control 0、s、2s）與逐連接道的縱坡剖面；3 列建議坡度不合格 | 該型版面 |
| F1-C17 | 左側入口的等效需求終點在它併入的車道 | 需求檔 |
| Task 6 [選擇] | 每條車道用自身速限（F1-C6；Junction 側讀法請主控確認）；主線不寫 posted limit、較低車道為硬上限；車道速限不得高於需求速限的檢查；排空截止公式；4.25 m 站點容差；需求分配；只匯出 offset 0；受控連接用 Junction 路徑為 `shape` | 等效對照的兩端語意（`F1:lane-limit-semantics`） |
| Task 10 輔助改動 | 區段邊界與頂點相距 1e-6 m 內時對齊到頂點；主線車道末端可接連接道、netconvert `--aggregate-warnings -1`；需求速限可高於較慢集散道的速限 | 這三處輔助程式 |
| Task 7、8 | 匯流 branch 0 一律從右側收斂；Task 8 的分流支線可為地面車道（已併入 C-184） | 同 C-184 |
| Task 12 | 編織型沿用 F1-R12 原文（3,700 veh/h）；排空需求每組汽車起訖 300 veh/h、重車直行 100 veh/h | 該型需求檔 |
| Task 15 | 堆疊式高度層 {0, 7, 14, 21}、渦輪式 [0, 2·s]（只在兩個建構器放寬）；`freeway-equivalence.mjs` 的 `referenceFrame` 沿 `through-0.x<id>` 片段接續（F0 樣板沒有這種片段，輸出不變）；排空需求每條車行道出口 1,800 veh/h | 這兩型 |
| Task 14 | `freeway-interchange.mjs` 轉送車行道的 `path_conflicts`，連接埠可帶 `lane_index`；雙車道匝道的排空需求為週期式夾具 | 同 C-185 |
| F1-C2 | Codex 的私有鑽石型變體（接收分岔、匝道袋、號誌時制、提前截止）**沒有採用**。你若要其中任何一項，要另外簽核 | 無（現狀） |
| 兩個待裁定值 | `END_MERGE_CONVERGENCE_M` 35 m 與 `LANE_CHANGE_CROSSING_S` 1.5 s（U4，F0 final-gate §7），F1 照用 | 各改一行常數 |

另外 F0 的 C-175～C-180 已簽核，不在這張表。

## 10. 待裁定的 35 m 在 F1 的影響範圍（F1-R3）

`END_MERGE_CONVERGENCE_M` 是 `research/freeway-template.mjs` 的一行常數（值等於 `MERGE_HOLD_M` = 35 m，兩者各自獨立命名；`MERGE_HOLD_M` 那一行沒有動）。F1 裡它出現在：

- **F0 末端匯流入口**的路徑收斂：`freeway-template.mjs:544`。F1 範本的入口都是死路加速車道，不經過這裡。
- **每個 F1 匯流接縫**：`freeway-interchange.mjs:214`（收斂端點姿態）與 `:351`（`convergence.length_m`）。三型有匯流接縫：trumpet 的 M_out、directional_y 的 M_br、basketweave 的 M_F。其他九型沒有（加速車道都是死路）。
- **幾何擬合：** 收斂端點姿態在接縫前 35 m，連接道的「放得下」計算用這個姿態（F1-C14：directional_y 的 M_br 取 230 m 與此有關）。改成別的值，這三型的連接道擬合值要重算；其他九型不變。
- **匯流 hold：** `MERGE_HOLD_M` 的 35 m 用在每個型的 `merge_zones`（Ankeng `CONFLUENCE_HOLD_M`，已簽核），不在待裁定範圍。

`LANE_CHANGE_CROSSING_S` 1.5 s 只影響兩邊共用的換道歸區窗口，12 型的 Q3 計數都用它。

## 11. 等待清單新增

計畫「Wait list」的 F1 新增：

- 容許的轉彎、行人與混合交通（終端）（G13 C、G16、G20）；
- **無號誌平面終端**（規格 §5.2 輸入「號誌或無號誌」；F1 的無號誌連接只有 F1-R8 的匝道路口）；
- `CorridorWorld` 的車道縮減與爬坡車道（F0-T7b；F1 的範本不需要）；
- 兩個出口的必要窗口在同一車道對上重疊（F0 R30 限制；cloverleaf 夾具以間距避開）；
- 需要換道的路線上的非小客車（F1-R4；F-01、D42）；
- 末端匯流的文件化 SUMO 形式（F0 R26）；
- 垂直淨空的 規範 數值（目前 `not_tabulated`，F1-R15）；
- 近平行路徑（距離小於車道寬）的足跡檢查（F1-R15）。

本期實作中新增的限制（來源 provenance／ledger）：

- 引擎每車最多 4 次必要轉換（F1-C11）；
- 一個入口只降一個交織（C-181）；
- 左側入口接末端匯流、左側出口跨末端匯流接縫（Task 11）；
- 重車在雙車道出口附近的夾具只用小客車（F1-C27 的縮短量已含車型，測試通過，但需求不放重車）；
- **`research/freeway-interchange-cli.mjs` 沒有設定 U6 (a) 的選項**（第 4 節）：用夾具需求的 12 型全部在 `reset` 前被拒。

## 12. 交接

### E-G2（SUMO 等效對照）

- F1 提交每型的等效情境（匯出與 runner）、每型 60 s 的 SUMO 冒煙測試（沒有 SUMO 時 SKIP）與先驗估算（`equivalence-plan.md`）。**E-G2 沒有執行**（F1-R13）。
- U3：只有 **diamond** 做完整對照，到 K_max 約 18,630 次模擬、單核 13–85 小時（高端不是上限，用 26 µs 約 160 小時）；先跑 4 個 SUMO seed 的規劃（`--max-runs 4`，約 14–119 秒單核），第一次在這台機器量時間。
- 其他十一型（**未執行**）：basketweave、trumpet、directional_y、spui、ddi、double_c、parclo_a2、stack、turbine、cloverleaf、cloverleaf_cd。之後若要跑，先跑 4 個 seed 的規劃，用實測的 N_min 取代估算。
- **等 G27 1b 合併之後再跑**：1b 會改變走廊預設行為，合併前的結論在 1b 之後就過期。
- 判定時要記下的語意差異：`F1:lane-limit-semantics`、終端結構車道、末端匯流缺口、F1-C11（集散道版沒有內側車道出口）、F1-C13（需求 12,000 veh/h）。

### E-G3（交織掃描）

規格 §8.4：鼻端距離在 2Lr 附近、需求到 1.1 C，時程「同 E-G2」。**沒有執行。** 起點版面是 cloverleaf 與 cloverleaf_cd 的交織（cloverleaf 的 e1 → x2 為 220 m，對 2Lr 560／300，兩列不合格；cloverleaf_cd 為 300 m，最小 240 通過、建議 450 不通過）。Task 9 的測試已涵蓋「低於 2Lr 的交織會生成、2Lr 列不合格、合流區放不下時 `buildable: false`」。

### 與 G27 1b 重疊

- **1b 沒有合併進 main**（見第 1 節）；沒有合併 main。以下是 1b 合併時的待辦。
- 1b 改 `research/corridor-world.mjs`、`research/corridor-lane-change.mjs`、沙盒引擎、`library/`、`physics/`、`native/core`、`parity/`。**Task 4b（C-188）改了同樣兩個引擎檔**（`corridor-lane-change.mjs`、`corridor-world.mjs`），所以合併順序重要：後合併者要處理衝突。
- 合併時要做的三件事：把 main 合併進 `g12-f1`；重新記錄 `BASE.txt` 與 P5 雜湊（Task 1 Step 3–4）；閘門改四種跑法（JS 與 native，各自 `JUNCTION_BEHAVIOUR_LEGACY` 未設與 `pre-g27`）。
- 盤點表：1b 寫 §2.24、§8、§10；F1 寫 §2.26 並在 §10 加一條，合併是聯集。研究核心 C- 規則總數（目前 140）由後合併者重算。
- F0 的 `behaviour_legacy: null` 測試由後合併者更新（F0 已合併，所以是 1b 的工作）。
- F1 的情境測試明示設定 `following`，且不固定任何雜湊；但斷言「完成」「零重疊」的 F1 測試在 1b 合併後仍可能改變結果，要重跑。
- E-G2 的判定執行等 1b。

### 給 F11 的交接

`INTERCHANGE_TYPES`、`buildInterchangeSpec`、`interchangeScenario`（Tasks 3、5）：一個型一次呼叫得到一個 `CorridorWorld` 情境，匝道只有小客車、直行路線可有重車（F1-R4），沒有 SUMO 係數（F1-R21）。U6 (a) 之下，經連接道進入高速公路的小客車路線可規劃，但情境必須設定選項（第 4 節的 CLI 問題與此相關）；上面第 8 節的覆蓋缺口也適用。

## 13. 未達成的已簽核項目

下面是使用者簽核的範圍中，F1 沒有完整做到的。主控會自己向使用者報告；這裡只記錄。

- **匝道交通只有小客車**（F1-R4；F0 R7）。規格 F1 列的「AV F11 的合成族群擴充」只部分達成：重車只出現在直行路線上。
- **沒有路肩車道**（F0-T7a；引擎 `PATH_MARGIN_M = 2.75`）。照 F0 final-gate §8 重述。
- **G12-D8 錯過出口的續行只部分達成**（F0-T7e）。Task 14 有 1 輛錯過出口（`out0-1`，記為 `todo`）。
- **等效對照在終端與匯流只部分成立**：終端進出車道與匯流後的連接道不進 Q1、Q2（F1-R11），末端匯流沒有文件記載的 SUMO 形式。
- **U5 切片沒有採用**（使用者答整個互通道），所以沒有替換。
- **U2 群組 8 已建置**，所以 SPUI、DDI、雙 C 的「未建置」項不適用。
- **無號誌平面終端沒有建置**（規格 §5.2 輸入「號誌或無號誌」）。
- **垂直淨空是 `not_tabulated`**（F1-R15）。
- **E-G2 與 E-G3 沒有執行**（F1-R13；U3 只排 diamond 的完整對照）。
- **U8 (α)：11 型過不了排空硬門檻**（第 6 節）。
- **雙 C 的橫交道右轉上高速公路沒有服務**（F1-C30；第 8 節）。
- **F1 CLI**：`freeway-interchange-cli.mjs` 照計畫指令跑不起來（第 4 節）。

## 14. 延後的小項與疑慮

- **延後的小項：** 各任務審查的 Minor 留在 `.superpowers/sdd/2026-11-28-g12-f1/progress.md`（未提交）：Task 2 的 minors、Task 4b 的 M-a～M-c、Task 5 與 Task 8 的 todo 原因寫死計數、Task 8 的右轉測試斷言偏弱、Task 9 兩條、Task 10 的需求檔註解（「200 by e1 / 200 by e2」實為 400）、Task 11 的過期標頭註解與第五份排空迴圈複本、Task 13 兩條、Task 14 的 engineCuts 只看區段、Task 15 的測試性質、Task 16 的 `reaches` 輔助函式吞掉所有例外、Task 17 的 `RUNS_PER_K = 81` 與 `planned_runs` 的偏移測試未寫（需要 SUMO flow）。計畫文字 P1 的敘述要改一次（見第 3 節）。
- **本任務的疑慮：** 見第 2 節的 `archive pacing` 時間測試（一次單檔重跑）、第 4 節的 CLI、第 3 節的 P1 原始結果。
- 本任務沒有改任何程式或測試；只新增這份文件。

## 附錄 A：F1 新增測試的逐項清單（Step 2）

共 254 個，分在 9 個新檔（全部平放在 `research/*.test.mjs`，SUITE 直接收到；這 9 個檔都是 `A`，BASE 之後沒有改任何既有測試檔，P2、P4）。每個檔單獨在 JS 與 native 模式跑過（有 SUMO），再在沒有 SUMO 的隔離工作目錄跑一次（JS 與 native）。「無 SUMO」欄是那次的結果。JS、native 兩欄在所有 254 項都相同，所以只列一欄；若不同會另行標示（沒有不同的）。

| 檔案 | 測試數 | 有 SUMO（JS = native） | 沒有 SUMO（JS = native） |
| --- | ---: | --- | --- |
| `research/corridor-required-successors.test.mjs` | 13 | 13 pass | 13 pass |
| `research/freeway-equivalence-f1.test.mjs` | 25 | 25 pass | 21 pass + 4 SKIP |
| `research/freeway-interchange-checker.test.mjs` | 5 | 5 pass | 5 pass |
| `research/freeway-interchange-sumo.test.mjs` | 43 | 43 pass | 28 pass + 15 SKIP |
| `research/freeway-interchange-templates.test.mjs` | 80 | 69 pass + 11 todo | 69 pass + 11 todo |
| `research/freeway-interchange.test.mjs` | 27 | 27 pass | 27 pass |
| `research/freeway-template-f1.test.mjs` | 42 | 40 pass + 2 todo | 40 pass + 2 todo |
| `research/freeway-terminal.test.mjs` | 15 | 15 pass | 15 pass |
| `research/freeway-zone-pairs.test.mjs` | 4 | 4 pass | 4 pass |
| 合計 | 254 | 241 pass + 13 todo | 222 pass + 19 SKIP + 13 todo |

`todo` 是 `not ok … # TODO` 行（U8 (α) 的失敗記錄，13 條：11 型各 1 條排空測試、Task 9 的交織排空 1 條、Task 14 的 `no missed_exit` 1 條）；TAP 摘要的 `# fail` 不計 todo。沒有 SUMO 的 SKIP 共 19 個：`freeway-equivalence-f1` 4 個、`freeway-interchange-sumo` 15 個（netconvert 或 sumo 找不到）。

依賴 SUMO 的 19 個測試與它們的 SKIP 原因，在逐檔清單裡標 SKIP。

### `research/corridor-required-successors.test.mjs`（13）

- the minimal repro is rejected with the option off and completes A→B→C→D with it on（ok）
- the option value is validated（ok）
- successors and a movement between two transfers are planned and driven in order（ok）
- a lane the class may not use blocks the chain（ok）
- cooldown carries across a short lane instead of restarting at its seam（ok）
- the branch choice follows the successor order and is stable（ok）
- a chain may not cross a cut before its last transfer; the last ordinary segment may（ok）
- cuts bind the existing start-lane planner and the successor planner alike（ok）
- fewer transfers win over the successor and zone order（ok）
- a closure on the planned successor lanes does not reroute a car whose hold is a station of that route（ok）
- branches that cannot reach the destination are pruned before they count against the budget（ok）
- one search beyond its budget rejects reset with the planning-limit error and its counts（ok）
- the scenario budget counts distinct requests once and a failed reset leaves the world unchanged（ok）

### `research/freeway-equivalence-f1.test.mjs`（25）

- the diamond demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s（ok）
- q4_position_basis defaults to lane_s and the F0 SeedResult is unchanged（ok）
- the manifest hash changes with the demand, sumo_overtake_right, the Q4 basis or the commit（ok）
- an f1 report names one template and carries the F1 gaps（ok）
- the diamond smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- a diamond Junction seed result is deterministic（ok）
- equivalence speeds follow each lane's own fixture limit (F1-C6): Junction map, arrivals and SUMO depart speeds（ok）
- q4PositionView("reference_station") moves reference_s_m into s_m and throws without it（ok）
- the f1 run judges Q4 on reference_s_m: equal reference stations pass Q4 although the lane stations differ（ok）
- the weave export writes the auxiliary lane as an ordinary lane whose edge connects to the exit ramp edge（ok）
- the weave export connects the auxiliary lane to the exit ramp, and netconvert accepts it（ok；無 SUMO：SKIP）
- the left export puts the added lane at the highest SUMO index (PlainXML.md:560), on every edge it appears in（ok）
- the left export is accepted by netconvert, and the deceleration lane keeps its highest index in the built net（ok；無 SUMO：SKIP）
- the two-lane export writes lane 0 to the downstream edge and the inner ramp edge, and a lane add as a new index（ok）
- the freed pieces of a two-lane-exit template map every lane to the reference, including the pieces after the nose cut（ok）
- the two-lane export is accepted by netconvert and lane 0 has two connections（ok；無 SUMO：SKIP）
- a single cell of n = 100 gives cv 0.1 and N_min,Q1 (3.182·0.1/0.05)²（ok）
- N_min is the max of Q1, Q2 and Q3（ok）
- the F0 smoke estimate lies within a factor of 2 of the recorded N_min 300.7 (final-gate.md §5 item 1)（ok）
- K_start, K_max and the runs at K_max are max(4, ceil N), max(K_start, ceil 2N) and 2 × 81 × K_max（ok）
- merges per seed count the entrance-lane zone transfers; vehicle-steps follow the route length at the lane limit（ok）
- every one of the twelve templates has one estimate row from its own demand file（ok）
- single-core hours are pairs at K_max × vehicle-steps × µs per vehicle-step, both bounds cited（ok）
- a U5 slice counts only its own carriageway: fewer cells, steps and zones than the whole interchange, and never an unknown carriageway（ok）
- aprioriRows reproduces the diamond row and the twelve-template sums of equivalence-plan.md（ok）

### `research/freeway-interchange-checker.test.mjs`（5）

- reports connector design limits and marks a below-minimum radius as a failed row（ok）
- reports computed crossing gap while leaving structural vertical clearance not tabulated（ok）
- the shift stub carries table 3.4 and table 3.6.2 rows; revision 2 cubic would fail them（ok）
- checkShiftStubs reports nothing for a template without a two-lane exit, and checkInterchange adds the rows of each carriageway（ok）
- a clothoid shift stub reports the spiral length rows of section 3.6.1（ok）

### `research/freeway-interchange-sumo.test.mjs`（43）

- the diamond export has two traffic_light nodes with static tlLogic phases matching the plan（ok）
- every terminal connection carries tl and its linkIndex, and linkIndex order matches the state string（ok）
- connector edges carry shapes with z, and netconvert accepts the export（ok；無 SUMO：SKIP）
- structural_lanes are the terminal leg lanes, fixed from the template（ok）
- measureInterchange gives the same carriageway counts as the F0 measures on the unplaced template（ok）
- a sample on the crossroad above a carriageway is not assigned to it（ok）
- every exported lane writes its own fixture speed limit (F1-C6): connectors at 16.67 m/s, the mainline at 27.78 m/s（ok）
- the trumpet export writes the merge node with no type and lists its downstream lane as structural（ok）
- the trumpet demand is the F1-R12 demand: 6,800 veh/h of cars over 1,200 s（ok）
- the trumpet smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- structural lanes reach past the merged lane to a downstream connector, and leave a downstream surface lane out (F1-C7)（ok）
- the parclo A2 export writes each loop gore as a priority node with two outgoing edges, and its structural lanes are the terminal legs（ok）
- the parclo A2 demand is the F1-R12 demand: 8,200 veh/h of cars over 1,200 s（ok）
- the parclo A2 smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the cloverleaf export has no terminal, no merge and no structural lane, and each lane writes its own limit（ok）
- the cloverleaf CD export joins each CD road to its mainline through the reverse curves, with the CD limit of 80 km/h（ok）
- the cloverleaf demands are the F1-R12 demands: 12,000 veh/h of cars over 1,200 s, every exit flow the neighbour's entrance flow（ok）
- the cloverleaf smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the cloverleaf_cd smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the directional Y export writes the merge node with no type, the diverge as a priority node, and the left added lane at the highest index of EB（ok）
- the directional Y demand is the F1-R12 demand: 6,800 veh/h of cars over 1,200 s, the left entrance ending on EB-through-2 (F1-C17)（ok）
- the directional Y smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the basketweave export writes the diverge D_F as a priority node, the merge M_F with no type, and the frontage road at its own limit（ok）
- the basketweave demand is the F1-R12 demand: 3,700 veh/h of cars over 1,200 s, 1,000 veh/h on every through lane, 400 out, 400 in and 300 along FR（ok）
- the basketweave smoke: one SUMO seed of 60 s gives station counts on EB and zero teleports（ok；無 SUMO：SKIP）
- the stack export joins each ramp lane to its own connector, writes the connectors at 16.67 m/s, and netconvert accepts it（ok）
- the stack demand is the F1-R12 demand: 12,000 veh/h of cars over 1,200 s, every exit flow the neighbour's entrance flow, ending on add-e1（ok）
- the stack smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the turbine export joins each ramp lane to its own connector, writes the connectors at 16.67 m/s, and netconvert accepts it（ok）
- the turbine demand is the F1-R12 demand: 12,000 veh/h of cars over 1,200 s, every exit flow the neighbour's entrance flow, ending on add-e1（ok）
- the turbine smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the spui export has one static traffic_light node per terminal with the plan's tlLogic, and every movement carries its linkIndex（ok）
- the spui export is accepted by netconvert and keeps the plan's signal program and its linkIndex values（ok；無 SUMO：SKIP）
- the spui demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s, validated against its own template（ok）
- the spui smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the ddi export has one static traffic_light node per terminal with the plan's tlLogic, and every movement carries its linkIndex（ok）
- the ddi export is accepted by netconvert and keeps the plan's signal program and its linkIndex values（ok；無 SUMO：SKIP）
- the ddi demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s, validated against its own template（ok）
- the ddi smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）
- the double_c export has one static traffic_light node per terminal with the plan's tlLogic, and every movement carries its linkIndex（ok）
- the double_c export is accepted by netconvert and keeps the plan's signal program and its linkIndex values（ok；無 SUMO：SKIP）
- the double_c demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s, validated against its own template（ok）
- the double_c smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports（ok；無 SUMO：SKIP）

### `research/freeway-interchange-templates.test.mjs`（80）

- INTERCHANGE_TYPES is the D11 order（ok）
- the diamond has two carriageways, four connectors and two terminals, and validates（ok）
- the diamond crossings are the crossroad over both carriageways, with gaps of 7 m（ok）
- the diamond check gives the table values（ok）
- every diamond OD is reachable and the heavy-vehicle flows are through-only（ok）
- with the option off, the ten downstream-transfer diamond ODs keep their explicit diagnostics（ok）
- with the option off, the other diamond ODs admit all arrivals, replay exactly and avoid footprint overlap for 600 seconds（ok）
- the diamond drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the diamond scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the trumpet validates, its loop closes, its crossings are found with gaps above 4.25 m, and its check gives the loop rows above（ok）
- a trumpet z_control level other than 0 or level_separation_m is refused（ok）
- every trumpet OD plans with the option and the heavy-vehicle flows are through-only（ok）
- the trumpet drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the trumpet scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- parclo A2 places e1 490 m after x1 and e2 440 m after e1, and reports the 4.3.9 rows above（ok）
- two consecutive dead-end acceleration lanes each have one required zone and no overlap（ok）
- every crossroad-to-freeway movement is a right turn (a diverge or a terminal right)（ok）
- every parclo A2 OD plans with the option and the heavy-vehicle flows are through-only（ok）
- the parclo A2 drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the parclo A2 scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the cloverleaf has four carriageways, four loops, four outer connectors and four weaves（ok）
- the cloverleaf spacing rows are the values above, with both 2Lr rows failing and buildable still true（ok）
- the cloverleaf's required windows do not overlap on any lane pair（ok）
- both cloverleaf layouts fit all horizontal joins and keep the outer connector separated from the loop in every quadrant（ok）
- the CD road reports the §4.3.7 band row, carries the weave, and its mainline exit and entrance use V′ 80 and V′ 70（ok）
- every cloverleaf OD plans with the option and the heavy-vehicle flows are through-only（ok）
- the cloverleaf drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the cloverleaf scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the cloverleaf_cd drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the cloverleaf_cd scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the directional Y has EB and WB with their left and right ramps, a branch with a diverge and a merge, and four connectors, and validates（ok）
- the directional Y rows: EB.xL has DT 70, DP 100, DL 120, EB.eL has AL 250 and BL 70, and the spacing is 560 against Lr/2（ok）
- the directional Y crossings are found, all with computed gaps above 4.25 m, and the two left connectors cross at levels 14 and 7（ok）
- the directional Y heights: three levels, with the climb of eb_to_br (14 over the crossing) the smaller max grade of the two F1-C15 choices（ok）
- the directional Y merge seam: 230 m fits, the plan's 200 m does not (F1-C14), and the first merge branch is wb_to_br（ok）
- every directional Y OD plans with the option and the heavy-vehicle flows are through-only（ok）
- the directional Y drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the directional Y scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the braided connectors cross once, with a computed gap above 4.25 m, and the mainline sees exit then entrance（ok）
- the basketweave reverse curves match a numeric integration: 56.5 m of lateral offset in two fillets, above the ≈ 49 m minimum at R 140（ok）
- the exit-then-entrance spacing is reported against Lr/2（ok）
- the frontage-road junctions: D_F and M_F take FR-mid as their surface branch, and the surface merge branch must continue into the merged lane（ok）
- the M_F merge lays the converging taper on the left of FR-mid, and the default stays on the right（ok）
- every basketweave OD plans with the option and the heavy-vehicle flow is through-only（ok）
- the basketweave drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted（ok）
- the basketweave scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（ok）
- the stack has four levels and every computed crossing gap is above 4.25 m（ok）
- stack and turbine carriageways are 3,800 m, x1's taper start is at least (N-1)·Sd, and every stub end keeps its global coordinate（ok）
- the stack and turbine fits are the committed primitives' values (T and the straights), and an unfitting radius throws the does-not-fit message（ok）
- the turbine's left-turn connectors close, and pass the table 3.4 radius 140 rows at Vd 60（ok）
- the turbine heights follow the station tables of the brief and every computed crossing gap is above 4.25 m（ok）
- the stack and turbine assembled crossings and grades: counts, minimum gaps, maximum grades, and no failing checker row（ok）
- every stack and turbine OD plans with the option, the demand is cars only (F1-R12), and a heavy-allowed map resets (F1-C27)（ok）
- the stack drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn（ok）
- the stack scenario keeps the 180 s arrival schedule and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the stack drain run has no missed exit（ok）
- the turbine drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn（ok）
- the turbine scenario keeps the 180 s arrival schedule and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the turbine drain run has no missed exit（ok）
- the stack and turbine drain mechanism numbers: lane changes at the x1 windows pass one per 5.6 s, behind a creeping through-1 queue（ok）
- the SPUI's single terminal is protected-only with its phases（ok）
- the SPUI connector fits are the reverse-curve primitive's: R 417 is the smallest radius of the window and 420 is the fixture value (F1-C8)（ok）
- the SPUI crossings are found automatically, with every connector over or under the freeway lanes by more than 4.25 m（ok）
- the DDI's crossover paths cross only between phases（ok）
- the DDI connector fits are the reverse-curve primitive's: R 144 is the smallest radius of the window and 150 the fixture value (F1-C8)（ok）
- the double-C has two loops in opposite quadrants serving both left turns onto the freeway, and one terminal per side（ok）
- each template has its own equivalence demand and its own manifest hash（ok）
- every spui OD plans with the option and the demand is cars only (F1-R12)（ok）
- every ddi OD plans with the option and the demand is cars only (F1-R12)（ok）
- every double_c OD plans with the option and the demand is cars only (F1-R12)（ok）
- the spui drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn（ok）
- the spui scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the spui drain run has no missed exit（ok）
- the ddi drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn（ok）
- the ddi scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the ddi drain run has no missed exit（ok）
- the double_c drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn（ok）
- the double_c scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual（todo）
- the double_c drain run has no missed exit（ok）
- the group 8 drain mechanism numbers: one car per 5.1 to 5.8 s leaves each stop line, and the arrivals queue on the approaches（ok）

### `research/freeway-interchange.test.mjs`（27）

- a 90° fillet at R = 50 has T = 50 and the expected line-arc-line length（ok）
- recommended spiral defaults use jerk at R=140 and runoff at R=400（ok）
- the fillet rejects tangents that do not fit（ok）
- the 270° loop has a negative tangent and two halves that retain curvature at their join（ok）
- a reverse connector between parallel poses offset by 40 m over 400 m closes（ok）
- crossing rows retain height and do not duplicate a shared vertex（ok）
- a proper crossing on a nonadjacent segment of a connector is reported（ok）
- a collinear overlap reports a single midpoint and the minimum gap across both profiles（ok）
- a connected seam is excluded, while an earlier crossing of the same predecessor is retained（ok）
- the assembled map validates, prefixes carriageway ids, and keeps rigidly transformed stations（ok）
- assembly rejects the actual crossing height and permits the same alignment with a separated z profile（ok）
- arrivals validate transfers and use the largest route speed and entry-lane speed without a speed factor（ok）
- the synthetic scenario requires callers to choose following and headway（ok）
- two runs through the connector to the approach of the entrance both complete deterministically（ok）
- with the option off, the exit-to-entrance trip to WB's end is rejected before reset exactly as before（ok）
- an exit-to-entrance trip across the connector completes（ok）
- interchangeArrivals checks a successor transfer with the engine planner when the option is passed（ok）
- the cut rule holds with the option for a transfer the start-lane planner finds（ok）
- a 7 m separated crossing stays clear of simulated vehicles in both directions（ok）
- the interchange recorder produces deterministic finite rounded positions and a digest（ok）
- a ramp diverge gives two successors and path_conflicts up to one lane width of separation（ok）
- a ramp diverge may name a surface lane as its second branch, and covers both branches up to one lane width of separation（ok）
- a ramp merge gives a seam, a merge zone with MERGE_HOLD_M, and converges over END_MERGE_CONVERGENCE_M（ok）
- an arrival needing a required chain across a ramp merge is rejected naming the end-merge cut（ok）
- ramp junction specs and ports are validated with their own messages（ok）
- a placed carriageway keeps its zone boundaries on the vertices of the moved lanes (x = -3000 with a V′ 80 exit)（ok）
- a placed carriageway with curved required zones keeps each zone's endpoints on its first and last station pair（ok）

### `research/freeway-template-f1.test.mjs`（42）

- pending constants are defined only in their owning modules（ok）
- the existing hold and convergence values remain 35 m and the crossing time remains 1.5 s（ok）
- explicit F1 exposes the two far ramp ends and the end-merge cuts（ok）
- default and explicit F0 stay identical, and F1 leaves the car-only F0 map identical（ok）
- an unknown lowering is rejected（ok）
- the F1 dead-end option allows heavy through arrivals and rejects heavy ramp arrivals（ok）
- f0 still throws for a joined auxiliary lane; f1 lowers a weave as one ramp lane id from the entrance ramp to the exit nose with the exit ramp as successor（ok）
- a weave has two opposite required zones on the same lane pair and reset accepts them（ok）
- exit windows of a weave anchor at the entrance nose, and requiredWindowConflicts with weave_anchor uses the same anchor（ok）
- a weave below 2Lr is generated, fails the 2Lr row, and is unbuildable when the merge zone cannot fit（ok）
- an entering car that cannot merge waits at its hold with no missed_exit event（ok）
- merge fractions on a weave are 0 at the entrance nose and 1 at the exit nose（ok）
- the weave drain run (H = 600 s): every arrival admitted, zero footprint overlaps, replays deepEqual, no missed_exit（ok）
- a weave admits entering, exiting and ramp-to-ramp cars for 120 s and drains by 600 s (U8a): every car completes, zero overlaps（todo）
- a left exit's chain runs from lane 0 to the innermost lane and then to the left deceleration lane: three transfers on three lanes（ok）
- a left exit on a four-lane mainline needs four transfers, is accepted, and a lane-0 car exits（ok）
- a left exit on a five-lane mainline needs five transfers and throws the transfer-limit message（ok）
- a left dead-end entrance has one required zone into the innermost lane（ok）
- f1 accepts a required window on an arc and reset compiles it（ok）
- f1 without an injected zoneStationPairs throws naming the zone and the missing option; a straight carriageway needs none (F1-C21)（ok）
- f0 still throws the straight-only message, by default and explicitly（ok）
- a three-lane exit after a 300 m arc of radius 400 m runs with every chain car exiting and no missed_exit（ok）
- f1 emits dashed pieces that touch the R 400 m arc with station pairs and reset compiles them; f0 still clips them (F1-C22)（ok）
- a throwing pairs function is forwarded naming the zone, before reset (F1-C22 review minor)（ok）
- a two-lane exit cuts lane 0 at the nose with two successors and checks N_C = N_E + N_F - 1 as pass（ok）
- a two-lane exit whose taper start is less than (N-1)*Sd throws the F0 upstream-length message（ok）
- a two-lane exit needs ramp_shift with no default, an emax, and the injected reverse connector（ok）
- a lane-0 car upstream of the option lane reaches either branch by successors with no zone（ok）
- the two-lane exit has continuous seams, parallel far-port headings and one lane width of branch separation（ok）
- the option-lane zone clip is one car diagonal plus a snap, and the conflict clears the zone envelopes (F1-C23)（ok）
- an unfittable shift throws the shift does-not-fit message（ok）
- a two-lane entrance adds a through lane and its outer ramp lane is a dead end with one required zone（ok）
- an arrival whose required chain crosses an option-lane cut is rejected naming the cut station（ok）
- a connector attaches lane by lane to a two-lane exit and the assembled map has no unguarded crossing（ok）
- the two-lane drain run (H = 600 s): every arrival admitted, zero footprint overlaps, replays deepEqual, no other despawn（ok）
- the two-lane drain run has no missed_exit（todo）
- a two-lane exit and entrance admit for 120 s and drain by 600 s (U8a): every car completes, zero overlaps（ok）
- a two-lane entrance accepts its own outer-lane zone through interchangeArrivals, with and without the opt-in (F1-C25)（ok）
- a dashed span that reaches the option conflict is clipped like the required zone, builds and resets (F1-C26)（ok）
- a two-lane exit on a graded mainline builds and resets with the clip scaled by the grade chord factor（ok）
- a two-lane exit with heavy_vehicle allowed resets, with the clip taken from the engine's per-type padding (F1-C27)（ok）
- dashed car zones reaching the option conflict are clipped by the conflict's heavy padding when heavy_vehicle is allowed, and reset (F1-C27)（ok）

### `research/freeway-terminal.test.mjs`（15）

- one group per movement and alternating green, yellow and red intervals（ok）
- a fractional offset rounds and clips a complete initial indication（ok）
- two movements from one incoming lane do not conflict and share its stop line（ok）
- two movements into one outgoing lane conflict（ok）
- crossing paths at one level conflict; a path passing over at 7 m does not（ok）
- parallel through movements and a shared through-and-right lane fit one phase（ok）
- left sharing a phase with opposing through throws the protected-only message（ok）
- a movement absent from every phase throws（ok）
- a shifted or nonintegral cycle throws the required timing error（ok）
- a terminal without a plan throws（ok）
- a car stops before the red stop line and enters only on green（ok）
- a two-cycle, multi-approach terminal run is deterministic and overlap-free（ok）
- terminal ports connect to the downstream leg entry and upstream leg departure（ok）
- two terminals can reuse local movement labels with isolated signal programs（ok）
- a terminal rejects nonzero red-entry behavior（ok）

### `research/freeway-zone-pairs.test.mjs`（4）

- pairs on a straight are equal shifts（ok）
- pairs on an arc of radius 400 m scale by (R ± w)/R（ok）
- a scale outside 0.85-1.15 throws before reset（ok）
- inputs that cannot form engine pairs throw（ok）
