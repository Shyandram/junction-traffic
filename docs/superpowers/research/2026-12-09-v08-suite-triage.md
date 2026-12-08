# v0.8 原生全套測試失敗分類（runner，執行 v08a）

2026-12-09，分類子代理。受測 commit：`b353ce7f`（v08 的 T4 合併點）。原生核心模式，Node v24.22.3，SUMO 1.28.0，runner 同時跑 8 個測試檔、40 顆核心，載入平均 20 到 30（`temps.log`），總時間 20,740 s，最高 47 °C。

| 項目 | 數量 |
|---|---|
| 全部測試 | 5298 |
| 通過 | 5148 |
| 失敗 | 17 |
| 略過 | 40 |
| 待辦（todo，標 `# TODO` 的 `not ok` 是預期失敗，不在範圍） | 93 |

## 結論

- **v0.8 沒有新增任何失敗。** 17 項裡 16 項的診斷內容與 v06a、v07b（v0.6、v0.7 的原生全套，已標「驗證不完整但通過」）**逐字相同**；唯一新的一項是 709（長程 10 km 測試），它在 v06a、v07b 是「略過」（runner 當時沒設 `JUNCTION_CORE_CLI`），這次 runner 設了才第一次跑到，失敗原因是牆鐘速度門檻，在乾淨的本機通過。
- **分類：** E（主機環境）4 項；P（M1 起就有、確定性重現、屬於模型或釘值層級的已知問題，v0.8 沒有改變）13 項；v0.8 造成的新演算法退步 **0 項**。
- **能不能標「驗證不完整但通過」：** 可以，但要說清楚。若照「只有 E 才能標」的最嚴格讀法，13 項 P 是真的演算法或釘值層級失敗（本機重現），不能算 E。我的建議是依既有先例標：v0.2、v0.3、v0.6、v0.7 都是帶著同一批 13 項 P 標「驗證不完整但通過」，且 v0.8 的原生核心原始碼與 `b353ce7f` 完全相同（`native/` 零差異），v0.8 之後只動了介面、文件、`port/long` 的選用規則（預設缺席）、`research/site-scenario*`（地點混合車種）。把這 13 項（加上 4 項 E）列為未驗證項目，是否沿用先例由控制者與使用者決定。
- 註：v07b 的 8 個「v0.3 沒有的失敗」（experiments、verify-experiment、merge oracle 兩項）和 site-import 這次都通過，因為 runner 現在設了 `JUNCTION_CORE_CLI`，且 merge oracle 的牆鐘預算這次夠用。

## 方法

1. 從 runner 的 `suite-native.tap` 取出 17 個失敗的 YAML 區塊（錯誤、期望、實際、耗時），與 v06a、v07b 的同名失敗逐字比對（去掉 `duration_ms`、`location`、`stack`）。
2. 在本機（Node 24，核心用 `v08-t13` 的建置，其 `native/` 與 `b353ce7f` 無差異）一次一個檔案重跑，受 `/tmp/junction-heavy.lock` 與散熱保護（最高 68 °C）。
3. 在 `b353ce7f` 與目前 `v08` 頭（`94bf593a`）各跑一次。`b353ce7f` 到 `94bf593a` 之間 `native/` 沒有改動；改動的 JS 只有 `port/long/ghost.mjs`、`port/long/long-episode.mjs`、`research/site-scenario.mjs`、`research/site-scenario-cli.mjs`、`research/freeway-template-registry.mjs`（前兩個是選用的 g3 規則，缺席時位元組相同）。所以只有 709 與 4222 的 import 圖會碰到改動，這兩項與其他檔案都在 v08 頭上重跑。`exploration-ego-compare`（本機 188 s）依 import 圖與核心都沒變，只在 `b353ce7f` 跑。
4. `studio/lab/result-coverage.test.mjs` 依規定不在本機跑，只用 runner 紀錄與先例判斷。
5. 不讀 `research/fixtures/` 內容，不碰保留資料。

## 逐項表

縮寫：E = 主機環境（runner 的條件造成，換環境就過）。P = M1 起就有的已知問題（本機確定性重現，v0.8 沒改變）。「v08 頭」欄是在 `94bf593a` 上重跑的結果。

| 編號 | 檔案:行 | 檢查什麼 | runner 錯誤 | 本機結果 | 判定 | v08 頭 |
|---|---|---|---|---|---|---|
| 582 | `port/benchmark/suite-v2.test.mjs:96` | `runBenchV1` 預設輸出（假資料、固定時鐘）的整體雜湊不受 templates 選項影響 | 雜湊 `e162cc36…` ≠ 釘值 `1e286f87…`；v05a、v06a、v07b、v08a 四次雜湊都相同 | 通過（11/11，1 秒）；再用 `JUNCTION_PIN_CPU=1`、`LC_ALL=C`、`TZ=Asia/Taipei`、`LANG=C` 與不設核心環境變數各試一次，都通過 | **E**（原因未確定）。只有 runner 失敗，結果穩定不是隨機；本機各種環境變數都不能重現；Node、V8、ICU、時區兩邊相同。runner 的來源樹是 `git worktree` 掛在 bare repo 上，檢查那份樹的位元組與 git 狀態得登入 runner 取樣，這次規定唯讀沒有做。不是演算法（輸入全是假資料） | 通過 |
| 709 | `port/long/long.test.mjs:510` | 10 km 長程高速公路跑完，檢查即時倍率 > 50 | `10002.78 m at 39.52x`（期望 > 50） | 通過（45/45）；該測試 1.54 s，runner 上 9.13 s（慢 5.9 倍） | **E**。斷言用牆鐘（`realtime_factor = 模擬秒 / 牆鐘秒`），runner 載入 20 到 30 時降到 39.5x；本機乾淨時通過。v06a、v07b 因 runner 沒設 CLI 而略過，這次是第一次跑到，不是新失敗 | 通過 |
| 1926 | `research/corridor-merge-envelopes.test.mjs:166` | MZ-2 K9：從實現狀態出發的一步 Gauss-Seidel 影子步，要與引擎的一步完全相等（語料各場景、兩種順序） | `r7-three/exclusive/H15/bf29.6@5/b214.6@8/cf14.9@10 free t=7 b2 position`：實際 17.90145328 ≠ 期望 17.90026810 | **失敗，數值逐位相同**（0.6 s） | **P**。確定性，與 M1 紀錄第 7 項（17.9003 對 17.9015）同一個對齊數字；v06a、v07b 診斷逐字相同；影子步與引擎步在 C-MZ1 仲裁器合併後差約 1.2 mm | 同樣失敗 |
| 2932 | `research/exploration-checkpoint.test.mjs:18` | 存檔可攜：經過封閉、交接、延後的窗口移動與延伸，存檔續跑的幀逐幀相同（`(g27-1b)` 預設行為版） | `3 !== undefined`（`requested_window_index` 期望 undefined，實際 3） | **失敗，相同**（9.2 s）；同檔 `pre-g27` 舊版孿生測試通過 | **P**。釘住的是 G27 1b「窗口移動不延後」的預設行為，M1 合併進仲裁器後預設路徑變成延後（索引 3）。舊行為版仍通過，所以是釘值與新行為不一致，不是損壞；v06a、v07b 逐字相同 | 同樣失敗 |
| 2934 | `research/exploration-checkpoint.test.mjs:96` | 延後的窗口移動存檔後，釋放後重試（跨身體再交接） | `deepStrictEqual`：`first: [1231, 1233]` 一側的 tick 與期望不同（本機版 2355 對不上） | **失敗，相同**（0.4 s） | **P**。同上，與 2932 同一原因（延後行為對上舊釘值）；v06a、v07b 逐字相同 | 同樣失敗 |
| 2946 | `research/exploration-ego-compare.test.mjs:135` | 比較器在種子 1 可重現，T2 欄位有限 | `The all-micro T2 ego did not finish its route`（自 `requireValid`） | **失敗，相同**（79.7 s；runner 上 393.6 s） | **P**。全微觀的 T2 自車沒跑完路線；確定性；M1 紀錄第 13 項；v06a、v07b 逐字相同。耗時差是載入造成，錯誤本身不是 | 未重跑（import 圖與核心都沒變）；以 `b353ce7f` 為準 |
| 2965 | `research/exploration-ego.test.mjs:475` | C-153 卸載：保留區段持有的遷移佇列在儲存量之上時要被還原 | `an unload step kept a section above its storage` | **失敗，相同**（4.7 s） | **P**。確定性；M1 紀錄第 14 項；v06a、v07b 逐字相同 | 同樣失敗 |
| 2968 | `research/exploration-ego.test.mjs:545` | C-154 關閉（`inletHold: false`）：10 km 在 tick 4920 以 `EgoWindowOverrun` 結束 | `4572 !== 4920` | **失敗，相同**（0.9 s） | **P**。釘值 4920 是仲裁器前的值，現在 4572；M1 紀錄第 15 項；v06a、v07b 逐字相同 | 同樣失敗 |
| 2976 | `research/exploration-ego.test.mjs:686` | 窗口到得了目標區塊，沒有 `selectWindow` 錯誤 | `assert.ok(shifts.every(shift => shift.deferred_ticks === 0))` 為 false | **失敗，相同**（0.3 s） | **P**。窗口移動現在有延後 tick，舊釘值要求 0；M1 紀錄第 16 項；v06a、v07b 逐字相同 | 同樣失敗 |
| 2997 | `research/exploration-extension.test.mjs:15` | 在封閉期間與出口之後延伸，保留接縫、剩餘行程與動畫修訂 | `deepStrictEqual`：第一列 `6002` ≠ 期望 `6001`（差 1 tick；其餘欄位相同） | **失敗，相同**（7.0 s） | **P**。窗口移動延後一 tick，釘值是延後之前的 6001；M1 紀錄第 12 項；v06a、v07b 逐字相同 | 同樣失敗 |
| 3009 | `research/exploration-ltm.test.mjs:38` | LTM 存檔經過封閉、交接、延後移動與延伸後續跑，幀相同 | `3 !== undefined`（與 2932 相同位置的斷言） | **失敗，相同**（8.8 s） | **P**。與 2932 同一原因；M1 紀錄第 10 項；v06a、v07b 逐字相同 | 同樣失敗 |
| 4057 | `research/meso-references.test.mjs:20` | 抓取腳本釘住兩個 commit，並寫進被忽略的目錄；檢查 `.junction-env/ext/LIFT` 被 git 忽略 | `128 !== 0`（`git check-ignore` 退出碼 128） | 通過（6/6，6 ms） | **E**。測試以 `git rev-parse --git-common-dir` 的上一層當「主檢出」去查忽略規則；runner 的來源樹是掛在 bare repo（`repo.git`）上的 worktree，上一層不是工作樹，git 回 128（不是網路問題）。本機是一般 clone 加 worktree，通過。v06a、v07b、v08a 在 runner 上逐字相同 | 通過 |
| 4085 | `research/pet-study.test.mjs:5` | 台中 PET 比較：保留已報告的彙總，且兩段一小時的合成模擬右轉車數等於參考值 | `9 !== 72`（模擬的 `leader_passages` 9，期望 72） | **失敗，相同**（3.0 s） | **P**。確定性；合成一小時右轉車通過數 72 變成 9，是模型行為改變，M1 紀錄第 3、4 項（在 mzi 線的 `f165777` 就失敗，不是合併造成）；v06a、v07b 逐字相同 | 同樣失敗 |
| 4086 | `research/pet-study.test.mjs:30` | 優先權實驗：需求固定，回報 PET 與行車時間取捨 | `72 !== 9`（與 4085 方向相反） | **失敗，相同**（3.7 s） | **P**。同 4085 | 同樣失敗 |
| 4168 | `research/scenario-generator.test.mjs:61` | 所有生成情境家族跑到收尾，沒有留下已知需求未完成 | parking-surge：完成的背景車集合大小 148，期望 225 | **失敗，相同**（17.1 s） | **P**。確定性；M1 紀錄第 5 項：一次接觸（background-59 與 venue-91，tick 14633）造成道路事故，把 34 輛車卡到結束，屬模型接觸；v06a、v07b 逐字相同。使用者 12-05 的「完成優先、容許接觸」規則下不是閘門，但測試仍釘零卡車 | 同樣失敗 |
| 4222 | `research/site-cross-sections.test.mjs:81` | 離線配對基準分得開混合車流，且在同步入口到達下主動讓行 | `assert(stress.unique_agents_waiting_at_yield > 0)` 為 false | **失敗，相同**（1.6 s） | **P**。確定性；M1 紀錄第 6 項（行為釘值：讓行等待的車數變成 0）；v06a、v07b 逐字相同。v0.8 動過 `research/site-scenario.mjs`（車種混合），所以特地在 v08 頭重跑：結果相同，不是 v0.8 造成 | 同樣失敗 |
| 4803 | `studio/lab/result-coverage.test.mjs:57` | 每個可執行核心項目與選項值都寫出合格結果檔，指標有單位 | 三個 `report-ankeng*` 項目 `exit null`（被每項 300 s 逾時殺掉）；以及 `research/ankeng-vd-cli.mjs: listed null units no longer null: …`；測試總時間 415 s | **依規定未在本機跑** | **E**（依 runner 紀錄與先例判斷）。「單位已不再是 null」那一行是上一行的後果：這個腳本的三個報告都被殺掉，沒有輸出，測試因此以為清單裡的鍵「不再出現」。先例：v0.2、v0.3、v06a、v07b 同一項都歸 E（負載下逾時）。限制：沒有本機計時可證明這三個報告在乾淨環境能在 300 s 內完成，runner 上四次都沒有通過 | 未跑（規定） |

## 這次比先例多確認的事

- **16 項診斷逐字相同：** 對 v06a 與 v07b 逐一去掉 `duration_ms`、`location`、`stack` 後比較，16 項完全相同。這支持「v0.8 沒有改變這些行為」。
- **P 類不是 runner 造成：** 13 項 P 在本機乾淨環境以同一份原生核心重現，數值逐位相同，v08 頭也相同。
- **「P」的來源：** M1 整合紀錄（`2026-12-06-m1-integration-known-issues.md`）已逐項記下，其中 pet-study 與 scenario-generator 在 mzi 線的 `f165777` 就失敗。`exploration-checkpoint` 的 `pre-g27` 舊行為孿生測試通過、`(g27-1b)` 預設版失敗，指出是新預設行為與釘值不一致，不是存檔損壞。這是從現象推的，沒有逐一追到原始碼原因。
- **跟先例相同、沒有新增：** 已在 v0.2、v0.3、v0.6、v0.7 的分類文件列為未驗證項目。依 C++ 優先的方針，這些在凍結的 JS 引擎上不修，記為開放項目。

## 限制

- 582 的根因沒查到（只能排除環境變數、Node 版本與時區）。要查需要在 runner 上取樣來源樹與 git 狀態，這次依規定沒有做。
- 4803 沒有本機驗證。
- 沒有做原始碼層級的 P 類根因分析；分類依據是診斷逐字比對、本機重現、M1 紀錄與先例。
