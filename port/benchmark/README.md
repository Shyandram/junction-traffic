# 評測基準凍結與比較（v0.5 Task 4a）

純 JS，不需要原生建置。

## 凍結

`buildManifest({ suites, split, planners, seeds_per_template, metric_version, protocol_version })` 列出一次基準涵蓋的模板、種子與版本軸，並給 `content_sha256`。版本軸是 `suite_version`、每個模板的 `template_provenance_sha256`（與 `port/bench-v1.mjs` 同一算式）、`splits_sha256`、指標版本與協定版本；程式碼沒有「套件雜湊」，這裡也不編造一個。`freezeManifest(manifest, { frozen_at, note })` 把 manifest 固定成 `junction-bench-freeze-v1` 記錄；`recordBaselineRun` 把 test 分割的基線執行計為一次，第二次拒絕並指名該凍結（規格 §6.2：test 種子不拿來調參，也不重複出基線）。

## 比較

```js
import { compareReports } from "./compare.mjs";
const out = compareReports({ report: reportA, records: recordsA }, { report: reportB, records: recordsB }, { baseline: "A" });
```

兩邊各是一個規劃器的一次執行：`records` 是每個（模板，種子）一份的 `junction-result-v1`（`port/bench-v1.mjs` 的輸出），`report` 是 `buildV1Report(records)`。比較讀記錄，因為報告沒有每個種子的值。

1. 先查版本軸：`suite_version`、每模板 `template_provenance_sha256`、每（模板，種子）`scenario_sha256`、`metric_version`、`splits_sha256`、`protocol_version`、`source_sha256`、`native_core_sha256`、`core_cli_sha256`。任何一軸不同，`refused = { axis, a, b }`，不輸出差異。
2. 否則每個模板按種子配對（`studio/lab/stats.mjs` 的 `pairedDifferences`），輸出每個指標的 `n`、`mean_diff`、`ci95`、雙尾 t 檢定 `p`，以及模板內 Holm 校正後的 `holm_p`（`pvalue.mjs`）。家族是一個模板內有 p 值的指標，這是 **[assumption]**（規格 §6.5 只說 Holm）；原始 p 與校正 p 都輸出，改家族不必重跑。
3. `structural_na`、沒有有限值的指標、`failed` 與逾時記錄不進配對；各邊的 `report.failures`、`report.timeouts` 原樣列在輸出。

規劃器的 `sha256` 不是檢查軸，它是比較的對象，放在 `axes.planner`。

## 接外部規劃器

外部規劃器走 `port/README.md` 的 stdio 協定，由 `port/bench-v1.mjs` 跑出記錄，再丟給這個工具。

## 為什麼沒有總分

輸出沒有排名、總分或總計欄位（規格 §6.3(c)）：指標是面板，把它們合成一個數字會藏掉取捨，也等於替使用者選了權重。測試會遞迴檢查輸出的鍵名。

## suite-v2：凍結、基線與報告（v0.5 Task 9）

- `suite-v2.mjs`：40 個模板的清單（v1 的 35、freeway 的 3、long-freeway 的 10 km 與 100 km）。`run.mjs` 跑 dev（任意規劃器）或 test（只對凍結記錄、只一次、`--planner all`）。
- `manifest.mjs` 的 `buildManifest` 可選 `seeds_by_suite`（某個套件自己的種子數）與 `dev_only: { ids, reason }`：被列入的模板留在清單，`seeds: []`，帶 `dev_only` 與 `dev_only_reason`，test 分割不跑它們（`run.mjs` 略過）。不用這兩個選項時，manifest 與原來逐位元相同。
- `freeze-v2.mjs`：test 分割的凍結。長程是否納入由 K-71 機械決定：基準需求 heavy 下 10 km 與 100 km 各種子 1 到 3（6 次）至少 5 次有效才納入（長程 5 個 test 種子）；否則兩個長程模板以 `dev_only` 留在清單（其餘模板各 20 個種子）。`node port/benchmark/freeze-v2.mjs --long-results <dir> --out <freeze.json>`，不覆蓋既有檔。
- `panels.mjs`：把 `run.mjs` 的輸出目錄印成基線文件的面板表（每規劃器、每模板；長程列有有效比例）。沒有總分。
- `compare-run.mjs`：從兩個規劃器的輸出目錄呼叫 `compareReports`；`--doctor-suite-version` 只在記憶體裡改 B 邊的 `suite_version`，用來示範跨軸拒絕。
- 報告：`buildV1Report(records, { perTemplateSuite: true })`（`bench-v1` 在自訂模板表時、`run.mjs` 在多組時傳入）把 `suite_version` 當作模板的屬性：跨套件的 span 不再警告，改寫在 `suite.multi_suite`；同一模板內出現兩個版本仍警告。預設呼叫（v1 的表）的輸出逐位元不變。
