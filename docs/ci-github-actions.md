# GitHub Actions 溢出運算（全套測試）

本機負載高或輸出太大時，用 GitHub Actions 跑全套測試。工作流程在 [`.github/workflows/suite.yml`](../.github/workflows/suite.yml)，只做一件事：在 `ubuntu-24.04` 跑者上以 JS 與原生兩種模式各跑一次全套，上傳 TAP，由主控在本機逐條比對。背景見 `docs/realism-goals.md`〈運算資源（2026-12-01）〉。

## 觸發

- **推 `ci/<名稱>` 分支**（任何 commit 都能跑，不動 main）：`git push origin HEAD:refs/heads/ci/<名稱>`。兩種模式都跑。同一分支再推一次會取消上一次還在跑的同模式工作。
- **手動：** `gh workflow run suite.yml --ref <分支> -f modes=both`（`modes` 為 `js`、`native` 或 `both`，預設 `both`）。GitHub 只認得預設分支上已有的工作流程檔，所以 `suite.yml` 還沒進 main 之前，`gh workflow run` 會回「workflow not found」，改用推 `ci/<名稱>`。
- 看進度：`gh run list --workflow suite.yml --limit 5`，`gh run watch <run-id>`。

## 下載輸出

```
gh run download <run-id> -D <目錄>          # 兩個 artifact：suite-js、suite-native
gh run download <run-id> -n suite-js -D <目錄>
```

每個 artifact 保留 14 天，內容：

| 檔案 | 說明 |
| --- | --- |
| `suite-<mode>.tap` | `node --test --test-reporter=tap` 的標準輸出，逐字就是要比對的檔 |
| `suite-<mode>.stderr` | 同一指令的標準錯誤 |
| `suite-<mode>.exit` | 全套指令的結束碼 |
| `versions-<mode>.txt`、`node-version.txt`、`sumo-version.txt` | Node、SUMO、Python、runner 映像、commit、`JUNCTION_NATIVE_CORE` |
| `native-build.log`（只在 native） | CMake 設定與編譯輸出，含 `junction_core.node` 的 sha256 |

測試失敗不會讓工作中途停下：結束碼寫進 `.exit`、artifact 上傳之後，最後一步才讓工作失敗，所以 run 會顯示紅色但 TAP 一定在。建置或安裝步驟失敗時 artifact 可能只有部分檔案。

## 環境

- Node：`.node-version` 的主版本（24），由 `actions/setup-node` 取該主版本最新的修訂版。本機是 24.22.3；修訂版不同時，`versions-<mode>.txt` 會寫出來，釘住的雜湊若有差，先看這裡。
- SUMO：`pip install eclipse-sumo==1.28.0` 進 `$RUNNER_TEMP/sumo-venv`（Python 3.13，與本機相同）。`SUMO_HOME` 設為 `<venv>/lib/python3.13/site-packages/sumo`，`$SUMO_HOME/bin` 放上 `PATH`，與 `.junction-env/activate.sh` 一致。
- `JUNCTION_PYTHON`：指向同一個 venv 的直譯器，沒裝其他套件。全套裡用它的只有 meso 的 LIFT 測試（要 numpy），它們在 LIFT 檢出不存在時先跳過（見下），所以 numpy 沒裝。
- 原生核心：`cmake -S native/core -B $RUNNER_TEMP/native-core -DCMAKE_BUILD_TYPE=Release` 加 `cmake --build`，用 runner 的 g++（Ubuntu 24.04 為 13.3，與本機相同）。`node_binding.cpp` 在載入時用 `dlsym` 解析 `napi_*`，不需要 node 標頭或 node-addon-api。`JUNCTION_NATIVE_CORE` 指向建出的 `junction_core.node`；JS 工作在跑測試前 `unset`。建置只要幾秒到一分鐘，不做快取。
- 不需要 Chromium：全套沒有任何測試啟動瀏覽器（`studio/browser-smoke.mjs` 不在全套的檔案模式內，`research/simulation-server.test.mjs` 的 "headless" 是無介面核心，不是瀏覽器）。
- checkout 是完整的 git 工作樹（有 `.git`），`studio/lab/provenance.test.mjs`、`port/measure/record.test.mjs`、`library/behaviour/boundary.test.mjs` 會呼叫 `git`。輸出檔與建置產物放在 `$RUNNER_TEMP`，不在工作樹內，避免弄髒 `git status`。

## 本機資料不上傳

`.junction-env/`（含 `data` 約 1.6 GB 的授權與留出資料、`results`、`ext`）在 `.gitignore`，checkout 裡沒有，工作流程也沒有任何步驟、快取或 artifact 碰它。需要這些資料的測試在 Actions 上一律走「路徑不存在」的分支。以下由讀程式碼得出（沒有讀任何資料檔）；跳過數量另在 worktree（無 `.junction-env`）本機實測過：parity 與 amit 相關的 13 個檔案 167 項，跳過 21、失敗 0，與下表一致；meso 4 個檔案用 `JUNCTION_ENV_ROOT` 指向不存在的路徑模擬，跳過 15、失敗 0。

在 Actions 上會跳過（兩種模式相同，共 37 項）：

| 檔案 | 項數 | 跳過原因 |
| --- | --- | --- |
| `parity/amit-run.test.mjs` | 5 | `.junction-env/data/amit-si-4.3` 不存在（4 項），G15 field 結果不存在（1 項）；其中 "Junction and SUMO runs share the field request clock" 要 AMIT 與 SUMO 兩者 |
| `parity/ankeng-fetch.test.mjs` | 1 | `.junction-env/data/ankeng-20250428` 參照不存在 |
| `parity/experiment.test.mjs` | 4 | AMIT 資料不存在（3 項），另有 "parity CLI compares JS and native frame digests per clip"（要 AMIT 與原生核心，兩者缺一就跳過） |
| `parity/protocol.test.mjs` | 1 | 無 `.junction-env`（G15 field 結果與 Ankeng 2025-04-28） |
| `parity/setback-fit.test.mjs` | 1 | 無 `.junction-env`（G15 field 結果） |
| `research/amit-calibration.test.mjs` | 8 | AMIT 資料不存在 |
| `research/meso-case-run.test.mjs`、`meso-compare-cli.test.mjs`、`meso-references.test.mjs`、`meso-sumo-cases.test.mjs` | 15 | `.junction-env/ext/LIFT`、`SUMO_MESO_CASES` 檢出不存在；SUMO 的 meso 測試另外找 `.junction-env/sumo/bin/sumo` |
| `studio/sandbox/node-version.test.mjs` | 1 | 無 `.junction-env/node`（第一項照常檢查 Node 主版本） |
| `cosim/boundary-transport.test.mjs` | 1 | 沒設 `TRAFSIM_LIVE_SUMO=1` 時跳過，本機一樣 |

這些檔案在無 `.junction-env` 時照規則改為「記診斷、不失敗」，不會變成紅燈：`parity/ledger.test.mjs`（允許案例不核對）、`parity/experiment.test.mjs` 的報告釘住檢查、`port/measure/results-records.test.mjs`（`.verification/` 不在 repo，不做 deep-equal）。

原生專屬測試（`research/corridor-native-core.test.mjs`、`corridor-single-lane`、`corridor-taiwan-junction`、`corridor-admission-hook`、`corridor-g15-admission`、`corridor-g15-start-response`、`corridor-lane-change-target-brake`、`corridor-stop-setback`、`amit-corridor-geometry`、`port/episode.test.mjs` 的雜湊對照、`port/audit.test.mjs` 的原生列）在 JS 模式沒有 `JUNCTION_NATIVE_CORE` 時跳過，與本機 JS 模式相同；在 native 模式執行。

預期會失敗的檔案：沒有已知的。全套在 Actions 的首次結果會是第一份實證。

## 與本機的差異（會讓逐條比對出現差異的地方）

1. 上表的跳過：本機 `.junction-env` 在時這些會真的執行，TAP 對應行會從 `ok … # SKIP` 變成 `ok`。比對時以這份清單為準。
2. 本機從 worktree 跑時，meso 測試會透過 git common dir 找到主 checkout 的 `.junction-env/ext`，所以在本機會執行；Actions 上不會。
3. Node 修訂版可能不同（見上）。釘住的雜湊或接觸數若不同，先核對 `node-version.txt`。
4. CPU：跑者 2 vCPU，`node --test` 的並行數比本機（32 執行緒）低很多，測試順序與完成順序不同。檔案間的完成順序與測試編號可能不同於本機，逐條比對時以測試名稱為鍵，不要依行號。
5. 部分測試把暫存檔寫進 `.verification/`，在 runner 上由測試自己建立（該目錄在 `.gitignore`），不影響結果。

## 分鐘數（第一次實跑，2026-12-01，run 46592481763）

- 跑者：ubuntu24，2 CPU。suite-js 06:42→08:25（約 103 分鐘），suite-native 06:42→08:04（約 82 分鐘），plan 不到 1 分鐘；一次 `both` 約 186 分鐘。
- 私有 repo 免費額度每月 2,000 分鐘（Pro 3,000），一次 `both` 約占 9%（Pro 約 6%），每月約 10 次（Pro 約 16 次）。
- 結果：兩種模式各 3,117 條，5 條失敗，原因相同：`port/measure` 的重複量測固定在 CPU 2（`taskset -c 2`、讀 `/proc/stat` 的 `cpu2` 列），跑者只有 CPU 0–1。修正：`PIN_CPU` 改讀 `JUNCTION_PIN_CPU`（預設 2），工作流程設為 1。跳過數 JS 72、原生 38，比本機多約 35 條，都是讀 `.junction-env` 本機資料的測試（見上節）。

- 第二次實跑（run 46607138646，commit 39fac1b，加上 `JUNCTION_PIN_CPU=1` 後）：兩種模式都 0 失敗。JS：3118 項，3046 通過，72 跳過；native：3118 項，3080 通過，38 跳過。native 約 77 分鐘，JS 約 100 分鐘。

## 舊版規則模式（js-legacy）

- `js-legacy` 是 JS 模式加 `JUNCTION_BEHAVIOUR_LEGACY=pre-g27`，用於 G27 各期的 R17 閘門。
- 觸發：推 `ci/<名稱>+legacy` 分支，會跑 js、native、js-legacy 三種；手動觸發時 `modes` 選 `all` 或 `js-legacy`。
- 2026-12-01 起本機 CPU 散熱故障（4 核負載 30 秒內到 95–97°C），散熱修好前全套測試一律在 Actions 跑。

## 指定測試檔（targeted run）

- 手動觸發時填 `files`（空白分隔的 `*.test.mjs` 路徑），只跑那幾個檔，不跑全套。用途：本機散熱故障期間，實作者的紅／綠測試改在 Actions 跑。
- 例：`gh workflow run suite.yml --ref <分支> -f modes=all -f files="research/corridor-yellow-commitment.test.mjs research/corridor-g27-streams.test.mjs"`。
