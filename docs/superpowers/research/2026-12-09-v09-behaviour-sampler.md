# v0.9 任務 10：C++ 抽樣器與參數集載入器

日期：2026-12-09。計畫：`docs/superpowers/plans/2026-12-09-v09-field-calibration.md` 任務 10、K-506、K-527。分支 `v09-t10`。本任務沒有讀 `research/fixtures/` 的內容，沒有讀留出資料，沒有擬合任何參數；所有測試輸入都是合成的。

## 1. 做了什麼

場景包可以在 `closed_loop.behaviour_set` 帶一個「已編譯參數集」。C++ 在每一筆到達建立時，依車號與車種從這個集合抽出該車的特性，換掉 `profile.h` 的車種基準列（N-001），也就是 V6-06 的逐車覆寫入口（N-020）。沒有這個欄位時，行為與輸出和以前逐位元相同。

| 檔案 | 內容 |
| --- | --- |
| `native/core/world/behaviour/normal.{h,cpp}` | `library/behaviour/normal.js` 的移植：AS241 PPND16 與 Cody 的 erfc、常態 CDF。係數照原樣，運算順序相同 |
| `native/core/world/behaviour/families.{h,cpp}` | 四個分布族（probit、lognormal、logitnormal、truncnormal）的連結函數與逆 CDF 截斷常態 |
| `native/core/world/behaviour/pooling.{h,cpp}` | 部分共用的查表：車種、群組、全體、先驗；潛在維度數 |
| `native/core/world/behaviour/sampler.{h,cpp}` | 潛在變數 z₁ 到 z₄ 的抽樣與合成式 η（`compose.js` 的 `realise`） |
| `native/core/world/behaviour/parameter_set.{h,cpp}` | 參數集 JSON 載入與驗證、量的登記表、`apply`（把抽樣結果寫進 `VehicleProfile`） |
| `native/core/world/engine_streams.{h,cpp}` | 新增 `keyed_stream_text`、`keyed_bits52`、`keyed_uniform`（鍵格式相同，版本字串可指定）；原有函式改為呼叫它們 |
| `native/core/world/profile.h` | `VehicleProfile` 新增 `comfort_decel_mps2`、`desired_speed_factor`（預設 −1，表示未設定；T12 才有人讀） |
| `native/core/world/scenario.{h,cpp}`、`world.cpp` | 載入 `closed_loop.behaviour_set`；到達建立處的守衛 hook（見第 6 節） |
| `native/core/world/smoke/behaviour_sampler_test.cpp` | 原生測試程式（CMake 目標 `junction_behaviour_sampler_test`） |
| `research/v09/behaviour-vectors.mjs`、`behaviour-vectors.json` | 黃金向量產生器與其輸出（JS 參考實作產生） |
| `research/v09/behaviour-quantities.mjs` | 兩個新增的量，以及把已編譯參數集輸出成 `behaviour_set` 的函式 |
| `research/v09/behaviour-sampler.test.mjs` | 計畫列的六個測試名，加上場景層級的缺席、中性、接線與載入拒絕測試 |
| `library/behaviour/parameter-set.js` | 接受 `fit:<程序編號>` 標記（見第 3 節） |

## 2. 參數集的格式

```
closed_loop.behaviour_set = {
  "seed": <安全整數>,
  "zero_variance": <布林，預設 false>,
  "parameter_set": { "modelVersion": "...", "entries": [ <已編譯項目> ... ], "existing": [ ...只收資料，忽略 ] }
}
```

`parameter_set` 就是 `compileParameterSet`（`library/behaviour/parameter-set.js`）的輸出，只留 `corridor` 引擎的項目；`exportBehaviourSet` 負責輸出（無限大的界限在 JSON 裡是 `null`）。每個項目帶：`engine`、`quantity`、`family`、`median`、`sigma`、`loadings`（z₁ 到 z₄）、`gamma`、`gammaSigma`、`delta`、`bounds`、`kind`、`unit`、`sourceLevel`（`class`／`group`／`all`／`prior`，也就是 D7 的來源層級）、`sourceKey`、`inventory`、`tag`、`provenance`，另有選用的 `note`、`codeRef`、`citation`。

**出處標記。** `tag` 是 `[選擇]`（沿用的程式碼數值，v0 集合用）、`[cited]`（只能放在先驗層，且要有 `citation`）、`[假設]`，或 `fit:<程序編號>`（擬合值）。每個非零的載荷在 `provenance["loadings.z1"]` 這類欄位寫 `[cited]`、`[假設]` 或 `fit:<編號>`，沒寫就拒絕載入。

**載入時拒絕的情形。** 未知的量或引擎（例如 `corridor.nope`、任何 `sandbox` 量）、未知的車種或群組、層級與鍵不符、分布族／單位／種類／界限與登記表不符、中位數出界（對數常態要大於 0）、負的 σ、未知欄位、重複的（量、層級、鍵）、載荷落在該車種沒有的維度上（公車的 z₃）、缺 `seed` 或 `modelVersion`、與 `live_controls` 並用。

**這一版不接的部分。** 情境修正（`gamma`）與狀態修正（`delta`）需要到達當下還沒有的輸入（下雨、夜間、等待時間），所以非零值一律拒絕；`gammaSigma` 的非零值本來就被 `compileParameterSet` 拒絕（D8c），`delta` 同理（D9b）。這些接進來是後面的任務。零值照 JS 的規則允許。

## 3. 抽樣規則與鍵格式

**鍵。** 一次抽樣的亂數是 `u = (SHA-256(JSON.stringify([modelVersion, seed, purpose, 車號, []])) 前 52 位元 + 0.5) / 2^52`，用途是 `trait.corridor.<量>`（每車一個特性，D10 a）或 `latent.z<k>`。這和 `library/behaviour/streams.js` 的 `createStream` 同一個文字格式，也和 T2 的 `g27-engine-streams-v1` 是同一份 SHA-256 與 JSON 程式（`engine_streams.cpp`）；差別只在第一個元素：行為集合的抽樣用參數集自己的 `modelVersion`，引擎自己的抽樣用 `g27-engine-streams-v1`。**這是我的判斷，請控制者確認**：如果要讓特性抽樣也用 `g27-engine-streams-v1` 與 `engine.corridor.*` 用途，改的是 `StreamKey` 的版本與用途字串，但那樣 `library/behaviour` 的 `drawValue` 就不再是參考實作，向量要另外產生。

**順序無關。** 一個抽樣只由五個欄位決定，與呼叫順序、其他抽樣、到達順序都無關；潛在變數只在某個載荷非零時才抽（結果與全抽相同）。

**零變異模式（D19）。** `zero_variance: true` 時所有均勻亂數都是 0.5：載荷為零或 σ 為零的對數常態特性等於該車種的中位數（逐位元，測試 600 個）。截斷常態的最大煞車在 σ 大於 0 時得到的是「截斷後的中位數」，不是 μ；這是 `compose.js` 已經註明的行為，向量裡有這一組。

**查表與缺項。** 對每個量依 車種、群組、全體、先驗 的順序找第一個項目。找不到時，C++ 讓該欄位保持車種表的值（JS 的 `lookup` 在這種情形丟例外）；中性集合就利用這一點不放跟車時距的項目。**接到 profile 的對應：** `acceleration` → `acceleration_mps2`；`max_decel_mps2` → `braking_mps2`（最大煞車能力，D14，值域夾在函式庫欄位範圍 0.5 到 15 m/s²，執行時另有 0.92 g 的物理上限，`world.cpp` 原有）；`gap` → `gap_m`；`headway_s` → `leader_headway_s`（不小於一個時間步 `dt`，因為 V6-06 也拒絕小於一步的值）；`comfort_decel_mps2` → `comfort_decel_mps2`；`desired_speed_factor` → `desired_speed_factor`。後兩者沒有任何程式讀，T12 才接。

**新增的兩個量。** 函式庫登記表只有四個走廊的量。`headway_s`（N-002、N-003，單位 s）與 `desired_speed_factor`（N-009，無單位）是這一版加的，分布族暫定對數常態（D16a 的 [選擇] 對映，T12 確認）。為了不動函式庫登記表（`library/behaviour/quantities.js`、`BEHAVIOUR_FIELDS` 與它們的測試），JS 一側的擴充放在 `research/v09/behaviour-quantities.mjs`，用 `compileParameterSet(set, { quantities })` 的既有選項編譯。

**`fit:` 標記。** `library/behaviour/parameter-set.js` 現在接受 `fit:<程序編號>` 作為項目標記與係數出處（正規式 `^fit:\S+$`），好讓 JS 編譯器與 C++ 載入器接受同一組標記。目前沒有任何集合用到；現有的錯誤訊息只多了「or fit:<procedure id>」。

**到達的範圍。** 套用在需求檔的到達（`parse_arrivals`）與外部到達（`prepare_external_arrival`）。**不套用**：`initial_parked` 的停放車與停車場的出場車（初始狀態，不是到達）、`live_controls` 的即時串流（並用時載入拒絕，因為即時串流從模板複製、沒有逐車抽樣的位置）。**優先順序：** 同一筆到達若自己帶了 `profile` 覆寫（`behaviour_source: "library-v1"`），覆寫勝過集合（測試涵蓋）。

## 4. 黃金向量：哪些逐位元、哪些 1e-12

向量由 JS 參考實作產生（`research/v09/behaviour-vectors.mjs`），原生測試程式逐筆比對。結果（`junction_behaviour_sampler_test`，同一份在 `research/v09/behaviour-sampler.test.mjs` 斷言）：

| 類別 | 筆數 | 逐位元相同 | 其餘（1e-12 內） | 最大相對差 |
| --- | --- | --- | --- | --- |
| SHA-256 導出的 52 位元整數 | 968 | 968 | 0 | 0 |
| SHA-256 導出的均勻亂數 u | 968 | 968 | 0 | 0 |
| `ppnd16`（函式庫黃金向量，267 點） | 267 | 266 | 1 | 2.5e-16 |
| `normalCdf`（401 點，含各 Cody 分支） | 401 | 372 | 29 | 2.9e-16 |
| probit 夾具 | 267 | 267 | 0 | 0 |
| lognormal 夾具 | 267 | 232 | 35 | 2.2e-16 |
| logitnormal 夾具 | 267 | 248 | 19 | 7.8e-16 |
| 截斷常態（8 個區間 × 267 點） | 2,136 | 2,073 | 63 | 5.6e-16 |
| 潛在變數 z（4 組集合） | 1,664 | 1,659 | 5 | 4.0e-16 |
| 特性值（4 組集合，6 個量） | 3,432 | 3,165 | 267 | 4.9e-15 |
| 套到 profile 的欄位 | 3,744 | 3,477 | 267 | 4.9e-15 |

**讀法：** 所有 SHA-256 導出的值（整數與均勻亂數）逐位元相同，容差 0。經 `log`、`exp`、分位數轉換的值**不保證**逐位元：`ppnd16` 中央分支只用四則運算，逐位元相同；尾部與 `erfc`、`exp(-s·s)` 用到 C 函式庫的 `log`／`exp`（V8 用自己的實作，可差一個 ulp），所以大多數相同、少數差 1 到 3 個 ulp，相對差都小於 5e-15，遠低於 K-527 的 1e-12。**一致性較弱的是：** 經過 `exp(log(中位數) + σε)` 的特性值（最大 4.9e-15，出現在 2^53−1 的種子那一組）。零變異組與中性組因為不經 `ppnd16` 的尾部，全部逐位元相同。

## 5. 缺席與中性的證明

**缺席（`behaviour_set` 欄位不存在，或為 JSON `null`）。** 在 5 個基準套件（collision、signal、rail、xwalk-signalised、lanechange）上，缺席時 `stream_sha256`、`raw_sha256`、逐格雜湊與行數都等於 T2 的基準表（`research/v09/baseline-hashes-t2.json`）；`null` 時（原樣回聲的 manifest 多一個 `behaviour_set: null`）去掉該鍵後的雜湊也相同。完整 18 列的基準檢查見第 7 節。

**中性（K-506）。** 中性集合是 v0 參數集的走廊項目（每個 σ 為 0、載荷為 0、中位數就是 `profile.h` 的車種表，沒有跟車時距項目）。在同樣 5 個套件上，帶中性集合的輸出去掉回聲的 `behaviour_set` 之後，`stream_sha256` 等於缺席時的值。

**接線（不是空轉）。** 用 8 輛車（小客車與機車）排在紅燈前的合成套件：(a) σ 為 0 的集合，中位數刻意不等於車種表；(b) 同樣四個值寫成每筆到達的 `profile` 覆寫（V6-06）。兩者除了回聲的第一行，逐行相同；集合與缺席的輸出不同；兩者並用時覆寫勝出；換種子輸出也不同；到達列表反序（同一批車、同一批 tick）輸出相同。

## 6. hook 行數

`node research/v09/hook-count.mjs`：`world.cpp` +2 −0（淨增 2：一個 `#include`，加 `prepare_external_arrival` 裡的一行守衛呼叫）；`scenario.cpp` +7 −0（淨增 7：`#include`、允許的鍵、載入四行含 `live_controls` 並用的拒絕、`parse_arrivals` 裡一行守衛呼叫）。

## 7. 測試與結果

在本任務的建置（`.verification/v09/nbuild`，`-j1`，`thermal-run 12 82`）上：

| 檢查 | 結果 |
| --- | --- |
| `node research/v09/baseline-hashes.mjs --check research/v09/baseline-hashes-t2.json` | 18／18 相同（15 個套件、3 個長程） |
| `node research/v09/baseline-hashes.mjs --legacy-keys --check research/v09/baseline-hashes.json` | 18／18 相同 |
| `node research/g32/v1-neutrality-pin.mjs --check` | 7 個相同 |
| `node research/v04/neutrality-pin.mjs --check` | 14 個相同 |
| `node --test --test-name-pattern="v05 NativeEpisode default options" port/native-backend.test.mjs` | 通過（6 個雜湊） |
| `sha256sum physics/ragdoll-check.mjs` | `270b4454…bbd4b`，未變 |
| `node --test research/v09/*.test.mjs`（含 `c106-port.test.mjs`、本任務的 13 個測試） | 41／41 通過 |
| `node --test library/behaviour/*.test.mjs library/*.test.mjs` | 272／272 通過 |

**邊界測試的改動。** `library/behaviour/boundary.test.mjs`「engines import library/behaviour only through index.js」在 v09 分支上本來就失敗（T2 的 `node_binding.cpp`、`engine_streams.h`、`research/v09/engine-stream-vectors.mjs`、`engine-streams-cpp.test.mjs` 在註解或 import 裡寫了資料夾名，T2 沒跑函式庫測試）。這個測試的目的是「引擎只能經 `index.js` 取用抽樣庫」；C++ 核心的移植註解與 `research/v09` 的向量工具不是引擎。我在該測試加了一行，略過 `native/core/` 與 `research/v09/` 兩個前綴（原有的 11 個引擎允許名單與其他路徑的規則不變）。這是測試檔的改動，請控制者確認。

## 8. 交給 T11 與 T12 的事

- **T11（停車位置與起動反應）：** 不依賴本任務的欄位；可以直接用 `engine_streams.h` 的 `keyed_uniform`（若要指定版本）或 `engine_uniform`。
- **T12（個性接線）：** 欄位 `profile.comfort_decel_mps2`、`profile.desired_speed_factor` 已存在、已由集合填入、沒有任何程式讀。z₁、z₂ 載荷已經能用（載荷非零時抽 z，載入時驗出處）。**要決定的事（建議在 T12 前由控制者回覆）：**
  1. `headway_s`、`desired_speed_factor` 的分布族是否維持對數常態（目前是 [選擇]）。
  2. 舒適減速度不得超過能力（T12 測試名已寫）：在抽樣時夾，還是在讀取時夾。這一版兩者都不夾（舒適減速度的先驗是 `library/v2.js` 以外的項目，沒有上限欄位）。
  3. `live_controls` 的即時串流是否需要逐車抽樣（目前並用就拒絕）。
- **T13 以後：** `fit:<程序編號>` 標記已可用；集合 JSON 由 `exportBehaviourSet` 寫出，或由擬合程式直接寫同一格式。
