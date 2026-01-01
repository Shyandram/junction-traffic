# 自駕評測介面 `port/`（P1）

外部駕駛策略接上 Junction 的介面與基準。P1 提供 L0 介面（選速度上限、選換道時機）、v0 套件 10 個場景、L0 指標面板、三個基準策略、`junction-bench-report-v1` 報告和 E4 決定性稽核。

- 設計：`docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md`（下稱「規格」）。
- 計畫：`docs/superpowers/plans/2026-11-24-av-port-p1.md`。
- 目標：`docs/realism-goals.md` G14。

**L0 不能評安全。** L0 只交出速度上限與換道請求，跟車、讓行、避碰仍由核心規則層代做（規格 §5.4、§5.5）。所以 P1 的面板只量效率、互動與對他車的影響；碰撞、TTC、可行駛區域等安全指標在 P1 都是 `structural_na`，要等 P3 的 L1 才能量。

## 快速開始

以下指令都在 repo 根目錄執行。`node` 指 Node 24（本機是 `.junction-env/node/bin/node`）。加上 `JUNCTION_NATIVE_CORE=<addon 路徑>` 就改用 C++ 核心，結果雜湊與 JS 核心相同（見「決定性稽核」）。

### Node

```sh
# stdio 伺服器：每行一則 JSON 請求，回一則 JSON
node port/server.mjs

# 基準：dev 分割預設 5 個種子；test 分割要明講 --split test，報告會記下來
node port/bench.mjs --planner B-CAP --out runs/bench-cap
node port/bench.mjs --split test --planner B-RULE --out runs/bench-rule-test

# E4 稽核與足跡
JUNCTION_NATIVE_CORE=<addon> node port/audit.mjs --out runs/audit.json
```

程式內直接用 `Episode`：

```js
import { Episode } from "./port/episode.mjs";
const episode = new Episode({ scenarioId: "narrow-road/meeting", seed: 7 });
let result = episode.reset();
while (!episode.ended) result = episode.step({ max_speed_mps: 6 });
console.log(result.end_reason, episode.record().frames_sha256);
```

### C++ 核心後端（實驗）

`new Episode({ backend: "cpp" })`、`reset` 的 `options.backend: "cpp"`，或設定 `JUNCTION_PORT_BACKEND=cpp`，就改由 C++ 核心（`--stdin-actions` 子程序）跑回合；`backend: "js"` 強制用 JS。C++ 核心的執行檔路徑一律由 `JUNCTION_CORE_CLI=<junction_core_cli 路徑>` 指定，只設這個變數不會改變預設後端（工作室也用它）。API 不變，實作在 `port/native-backend.mjs`。

- 動作：`max_speed_mps` 對應 `speed_caps`、`lane_change_zone_id` 對應 `lane_change_requests`；另有僅 C++ 的 `target_speed_mps`（`target_speeds`）、`acceleration_mps2`（`accelerations`）與 `lateral_target_m`（`lateral_targets`：車身中心相對所在車道中心線的側向偏移，單位 m，向左為正，範圍 ±7 m；套件需開 `closed_loop.interaction.lateral`，否則核心忽略；每個要維持的 tick 都要送，省略則自動回正）。`reset` 回覆的 `action_space.fields` 在 C++ 後端多一個 `lateral_target_m`；JS 後端收到它回 `invalid_action`。自車觀測帶 `lateral_offset_m` 與 `heading_rad`（同 `yaw_rad`），`step_result.applied` 帶 `requested_lateral_offset_m`、`lateral_offset_m`、`lateral_rate_limited`。
- v0 的 10 個模板可用場景 ID 啟動。支援模板使用的車道內濾行、兩段式左轉等候區、台灣路口停電、STOP、單線路段、路側停車、道路事件與直線行人穿越道。空策略的 JS／C++ 比對見 [Phase B smoke](../docs/superpowers/research/2026-12-06-traffic-cpp-slice1-smoke.md#phase-b-v0-av-suite)。
- 已知缺口：C++ 由幀與地圖重建 `obs.route`（`remaining_route_m` 為 null，無下一動作／號誌）。含光學霧的範本可執行，測距感測器輸出仍缺。混合長走廊、`replay` 和 `runOut` 仍由 JS 提供。主體離開車道末端時核心只送 `despawn` 事件、`boundary.exited` 為空，後端以前者判定到達。
- 測試：`JUNCTION_CORE_CLI=<路徑> node --test port/native-backend.test.mjs`（未設定則略過）。

### Python（`junction_gym`）

需要 `gymnasium>=1.0` 與 `numpy`。環境會自己啟動 `node port/server.mjs`；Node 從 `JUNCTION_NODE` 或 `PATH` 找。

```sh
pip install -e port/python
```

```python
import junction_gym
env = junction_gym.make("narrow-road/meeting")         # 離散動作：FASTER、SLOWER、IDLE、LANE_LEFT、LANE_RIGHT
obs, info = env.reset(seed=7)                          # 不給種子時只從 dev 抽；給 test 種子會發出警告（規格 §6.2）
obs, reward, terminated, truncated, info = env.step(0)
env.close()
```

測試：裝了 pytest 就在 `port/python` 下跑 `pytest`；沒裝就直接跑 `python3 -I port/python/tests/test_env.py`（測試是 pytest 相容的函式，檔尾有 `__main__` 執行器）。

## 協定 `junction-av-v1` 摘要

完整契約見規格 §5.1–5.10；伺服器在 `port/server.mjs`，訊息處理在 `port/protocol.mjs`，協定版本 `1.0`。

- **傳輸**：stdio JSON lines，一則請求對一則回覆，依序處理。
- **訊息**：`hello` → `hello_ok`（版本、`engine.source_sha256`、能力）；`reset` → `observation`（`tick` 0、靜態 `map`、`obs`、`action_space`）；`step`（`tick` 必須是目前步號加 1）→ `step_result`；`close` → `close_ok`。
- **動作（L0）**：`{max_speed_mps?, lane_change_zone_id?}`。兩個欄位都省略（或送 `null`）就把自車交還規則層。`lane_change_zone_id` 必須是 `obs.route.lane_change_options[].zone_id` 之一。
- **回合結束**：`goal_reached`（terminated）、`time_limit`、`ego_blocked`（180 s 內前進不到 1 m）（兩者都是 truncated）、`engine_error`。結束的那一步帶 `episode_hashes`（scenario、actions、frames 三個 sha256）。
- **錯誤碼**：`protocol`、`version_mismatch` 會結束 session（結束碼 2）；`engine_error` 結束回合但不結束程序，可再 `reset`；`invalid_action`、`engine_rejected_step`、`tick_mismatch`、`invalid_request`、`episode_ended` 都不 fatal，步數不前進。
- **紀錄**：`reset` 的 `options.record` 給目錄時，回合結束寫 `actions.jsonl` 與 `episode.json`。`actions.jsonl` 是正規化 JSON（`canonicalJson`）逐行寫出，檔案的 sha256 就是 `episode_hashes.actions_sha256`；用 `Episode.replay(scenarioId, seed, actions, { scenarioSha256 })` 可逐位元重建 frames，重建的場景雜湊與紀錄的 `scenario_sha256` 不同時會丟出 `scenario_mismatch`。**混合後端（`long-corridor/*`）的紀錄格式不同：** `actions.jsonl` 每列是 `{tick, input: {target_tick, radius_m?}, proposals}`，`radius_m` 只在第一列出現，`proposals` 是 0 或 1 筆 `{agent_id, max_speed_mps}`。這種紀錄要用 `HybridEpisode.replay(scenarioId, seed, actions, { scenarioSha256 })` 重播，不能用 `Episode.replay`；`port/audit.mjs` 也只稽核 v0 套件的場景。

## v0 套件

場景定義在 `port/suite/`，種子分割在 `port/suite/splits.json`（dev 1–1000、test 1000001–1000020）。每個場景都由既有的 `research/` 程式轉成 `synchronous-v1` 形式，背景需求改由有種子的需求產生器（`port/demand.mjs`）生成。轉換方法、被剔除的來源與原因見 `port/suite/CONVERSION.md`；每個費率的出處記在模板的 `provenance`。所有需求都是示範幾何上的合成需求，不是實測費率（G4 之前）。

| 場景 id | 族群 | 內容 | 來源 |
| --- | --- | --- | --- |
| `arterial-filtering/mixed-queued` | F1 | 混合路口、下游車道排隊、機車鑽車 | `research/corridor-mixed-junction.mjs` |
| `arterial-filtering/straight-street` | F1 | 直路、慢速頭車、機車從自車旁鑽過 | `research/corridor-filtering-experiment.mjs` |
| `two-stage-left/cross-traffic` | F2 | 兩段式左轉待轉區，自車是橫向車流 | `research/corridor-waiting-area-demo.mjs` |
| `unsignalized/taiwan-outage` | F3 | 台灣路口號誌停電，自車在支道 | `research/corridor-taiwan-junction-demo.mjs`、`research/corridor-flashing-demo.mjs` |
| `unsignalized/all-way-stop` | F3 | 全向 STOP，錯開抵達 | `research/corridor-all-way-demo.mjs` |
| `narrow-road/meeting` | F4 | 窄路會車 | `research/corridor-narrow-road-demo.mjs`、`research/corridor-response-demo.mjs` |
| `pedestrian/early-red` | F5 | 行人號誌提早轉紅，有晚到的行人 | `research/corridor-red-pedestrian-demo.mjs` |
| `weather/crosswalk-fog` | F7 | 霧中的號誌化行人穿越道 | `research/corridor-weather-experiment.mjs` |
| `incident/bridge-staged` | F8 | 橋梁封閉後分階段重開 | `research/corridor-incident-recovery-demo.mjs` |
| `freeway/exit-queued` | F11 | 高速公路出口，外側車道有停止的車隊 | `research/corridor-freeway-exit-demo.mjs`、`research/fixtures/ankeng-vd/study.json` |

## L0 指標面板

定義在 `port/metrics/l0.mjs`（`l0-0.1.0`）。`under_validation` 表示指標可以算，但要等 G4 的現地驗證才算校準過；`structural_na` 表示 L0 結構上量不到，P1 一律回 `null`。報告是面板，不是排名（規格 §6.3(c)）。

| 指標 | 單位 | 校準狀態 | 阻擋目標 |
| --- | --- | --- | --- |
| `progress_m` | m | `under_validation` | G4 |
| `travel_time_s` | s | `under_validation`；以 `goal_reached` 為條件（沒到終點的回合是 `null`，有任何 `null` 就不給信賴區間，`ci_absent_reason: "timeouts"`） | G4 |
| `stop_count` | count | `under_validation` | G4 |
| `mean_speed_mps` | m/s | `under_validation` | G4 |
| `follower_delay_veh_s` | veh·s | `under_validation` | G4 |
| `min_lateral_clearance_two_wheeler_m` | m | `under_validation` | G4 |
| `lane_change_requested` | count | `under_validation` | G4 |
| `lane_change_started` | count | `under_validation` | G4 |
| `lane_change_deferred` | count | `under_validation` | G4 |
| `ttc_min_s` | s | `structural_na`（L0 只反映核心跟車，規格 §5.5） | — |
| `at_fault_collisions` | count | `structural_na` | — |
| `drivable_area` | — | `structural_na` | — |
| `driving_direction` | — | `structural_na` | — |
| `speed_limit` | — | `structural_na` | — |

基準策略在 `port/planners/`：B-RULE（空動作，自車全交規則層，也是後車延誤的參考）、B-CV（定速，下限檢查）、B-CAP（巡航速度 0.8 倍的上限，加簡單換道規則）。

## 決定性稽核（E4）與足跡

`node port/audit.mjs --out <file>` 寫出 `junction-audit-v1`。每個 v0 場景在第一個 test 種子（1000001）用 B-CAP 跑：JS 核心重跑 3 次、C++ 核心 1 次（沒設 `JUNCTION_NATIVE_CORE` 就記為 `skipped`）、再從第一次重跑寫出的 `actions.jsonl` 重播 1 次。每一段都在獨立的 Node 程序裡跑。`consistent` 要求三次重跑的 frames 與 actions 雜湊相同、重播的 frames 雜湊與檔案雜湊相同，有跑 C++ 時 C++ 也相同。測試會把 `actions.jsonl` 裡一個速度上限改 1e-9，確認稽核判為不一致。

**結果（2026-11-24T21:17Z，合併 main 並套用最終審查修正後的程式內容，`source_sha256` 42e22609…，native core 73b6318d…）：10/10 一致，10 個場景的 C++ 雜湊都等於 JS 雜湊。**

| 場景 | 回合步數（世界步數） | frames_sha256（JS ×3 = C++ = 重播） |
| --- | --- | --- |
| `arterial-filtering/mixed-queued` | 625（658） | `79605a75ba69d5e1…` |
| `arterial-filtering/straight-street` | 817（878） | `160adc646215e817…` |
| `two-stage-left/cross-traffic` | 193（250） | `55393516fd8f5ba8…` |
| `unsignalized/taiwan-outage` | 160（352） | `6066ade578db5579…` |
| `unsignalized/all-way-stop` | 127（131） | `ac1004fa5a090fd3…` |
| `narrow-road/meeting` | 186（193） | `520915173daea52f…` |
| `pedestrian/early-red` | 287（424） | `568de52484ab7818…` |
| `weather/crosswalk-fog` | 224（231） | `431e341903a38973…` |
| `incident/bridge-staged` | 685（695） | `979e5254c398cc28…` |
| `freeway/exit-queued` | 409（416） | `ff4933627954ddf2…` |

**足跡。** 這些是單一主機上的量測：AMD Ryzen 9 9950X（32 執行緒）、60 GiB、Linux 7.0.0-30、Node v24.22.3，2026-11-24T21:17Z。不與任何其他模擬器比較。每個場景、每種核心各跑 5 次，每次一個新的 Node 程序，不寫任何檔案；Episode 照常把 frames 留在記憶體。數字是 5 次的平均，括號是 `summarize()` 的 t 分布 95% 信賴區間。

- 每步毫秒：一次 `episode.step()`（一個 0.1 s 步，不含策略）的牆鐘時間；p50、p95 是單次回合內的分位數（p95 用最近秩）。
- 即時倍數：模擬秒數（含 reset 前置步）÷ 從建立 Episode 到回合結束的牆鐘秒數。
- 峰值 RSS：`process.resourceUsage().maxRSS`，含 Node 執行環境、模組與 JIT；回合開始前的基線約 91–92 MiB。
- v0 回合都很短（127–817 步，B-CAP 到達終點即結束），所以這些數字反映短回合，不代表長走廊。

| 場景 | 核心 | 每步 p50 ms | 每步 p95 ms | 即時倍數 | 峰值 RSS MiB |
| --- | --- | --- | --- | --- | --- |
| `arterial-filtering/mixed-queued` | JS | 0.142 [0.141, 0.144] | 0.304 [0.272, 0.336] | 570 [554, 586] | 152.1 [142.7, 161.4] |
| `arterial-filtering/straight-street` | JS | 0.169 [0.166, 0.171] | 0.296 [0.276, 0.316] | 558 [541, 574] | 137.5 [135.1, 139.8] |
| `two-stage-left/cross-traffic` | JS | 0.076 [0.075, 0.077] | 0.168 [0.160, 0.176] | 880 [868, 893] | 95.1 [94.8, 95.4] |
| `unsignalized/taiwan-outage` | JS | 0.053 [0.051, 0.056] | 0.156 [0.133, 0.179] | 1430 [1361, 1499] | 94.6 [94.3, 94.9] |
| `unsignalized/all-way-stop` | JS | 0.069 [0.067, 0.071] | 0.187 [0.171, 0.203] | 666 [650, 682] | 93.9 [93.5, 94.2] |
| `narrow-road/meeting` | JS | 0.069 [0.068, 0.071] | 0.149 [0.135, 0.163] | 790 [776, 804] | 94.3 [93.7, 94.9] |
| `pedestrian/early-red` | JS | 0.089 [0.087, 0.091] | 0.201 [0.182, 0.220] | 936 [911, 962] | 104.1 [102.3, 106.0] |
| `weather/crosswalk-fog` | JS | 0.137 [0.135, 0.138] | 0.328 [0.307, 0.349] | 499 [492, 506] | 99.5 [98.9, 100.1] |
| `incident/bridge-staged` | JS | 0.112 [0.107, 0.118] | 0.248 [0.212, 0.284] | 739 [711, 767] | 133.9 [128.3, 139.5] |
| `freeway/exit-queued` | JS | 0.262 [0.258, 0.266] | 0.524 [0.487, 0.561] | 327 [319, 334] | 138.6 [135.8, 141.3] |
| `arterial-filtering/mixed-queued` | C++ | 0.197 [0.194, 0.200] | 0.363 [0.318, 0.407] | 436 [421, 452] | 129.6 [126.4, 132.8] |
| `arterial-filtering/straight-street` | C++ | 0.215 [0.213, 0.217] | 0.364 [0.335, 0.393] | 431 [425, 437] | 139.9 [137.7, 142.1] |
| `two-stage-left/cross-traffic` | C++ | 0.100 [0.098, 0.102] | 0.203 [0.192, 0.214] | 744 [726, 762] | 95.2 [94.4, 96.1] |
| `unsignalized/taiwan-outage` | C++ | 0.072 [0.069, 0.075] | 0.203 [0.192, 0.213] | 1226 [1200, 1252] | 95.2 [94.8, 95.6] |
| `unsignalized/all-way-stop` | C++ | 0.094 [0.090, 0.097] | 0.281 [0.248, 0.315] | 541 [518, 564] | 94.7 [94.5, 94.9] |
| `narrow-road/meeting` | C++ | 0.099 [0.097, 0.101] | 0.193 [0.184, 0.201] | 631 [616, 646] | 95.0 [94.6, 95.3] |
| `pedestrian/early-red` | C++ | 0.114 [0.112, 0.117] | 0.223 [0.217, 0.230] | 794 [771, 817] | 102.5 [101.6, 103.4] |
| `weather/crosswalk-fog` | C++ | 0.171 [0.167, 0.176] | 0.399 [0.358, 0.440] | 427 [418, 436] | 102.4 [102.1, 102.7] |
| `incident/bridge-staged` | C++ | 0.126 [0.124, 0.128] | 0.234 [0.207, 0.262] | 663 [656, 671] | 136.6 [134.7, 138.5] |
| `freeway/exit-queued` | C++ | 0.342 [0.332, 0.351] | 0.587 [0.506, 0.669] | 275 [270, 280] | 139.5 [137.2, 141.8] |

在這些短回合上，C++ 核心每步比 JS 核心慢；原因尚未查（可能是 JS 與 addon 之間的呼叫成本），P2 的長走廊量測（規格 §7.4）再看。

## P2：混合微觀／中觀後端與長走廊

P2 把 L0 自車接到混合走廊（自車周圍是微觀窗口，其餘是中觀），讓回合可以開 10 km 與 100 km，時長不設上限。規則細節在 `docs/exploration-corridor.md` 的「自車模式（AV 埠 P2）」，結果在 `docs/superpowers/research/2026-11-27-av-port-p2-results/results.md`，最終閘門在同目錄的 `final-gate.md`。

- **後端。** `hello_ok` 的 `capabilities.backends` 是 `["corridor", "hybrid"]`。`hybrid` 由 `port/hybrid-episode.mjs` 的 `HybridEpisode` 提供，包住 `HybridCorridorWorld`：自車在迴圈內，窗口跟著它走，前方延伸，後方卸載。`reset` 會用規則層步進到自車生成。回合結束於 `goal_reached`（terminated）、`time_limit`（truncated）、`ego_blocked`（truncated）或 `engine_error`。`max_speed_mps` 轉成速度上限送進微觀世界。
- **F10 模板。** `long-corridor/10km`（25 塊、時限 1,800 s）與 `long-corridor/100km`（250 塊、時限 18,000 s）。`port/suite/long-corridor.mjs` 建構；協定可以 `reset` 它們，但 `listScenarios()` 不列出，所以 v0 套件的 `SUITE_VERSION`（`"0.1.0"`）與 P1 的雜湊、報告都不變。P3 才把 F10 併進套件。背景需求是合成的波次車流，約 576 veh/h，不是實測。**但 `long-corridor/100km` 實際遇到的車流很少：** 在 `long-corridor/100km` 的 B-RULE 執行中，1,336 趟 F10 背景請求有 1,289 趟（96.5%）在到達自車前被卸載（B-CAP：1,560 趟中 1,466 趟，94.0%），整段 100 km 曾在自車前方的趟次只有 15 趟。所以這組 100 km 的判定量到的是第一個車隊之後幾乎空的窗口，不是壅塞路況下的速度結果。下表 T1 與 T4 的 100 km 數字是這種窗口下的值，不要當成壅塞路況的結果。
- **只有 L0，只有單車道。** 走廊沒有換道區，`lane_change_options` 永遠是空的，換道請求一律回報 `deferred`／`unavailable_zone`。
- **量測與判定。** 單一主機（AMD Ryzen 9 9950X、Linux 7.0.0-30、Node v24.22.3），量測日期見 results.md 的來源表（M1 2026-11-27，M2、M3 長走廊、M4、T2 2026-11-30，B-CAP 2026-11-30 產生的紀錄、2026-12-01 判定）。不與其他模擬器比較。

| 判定 | 結果（B-RULE，種子 1，卸載開） |
| --- | --- |
| T1（JS 即時倍數 95% 信賴下限 ≥ 50） | 通過（依賴待簽核的 C-152、C-154）：10 km 1,336.5、100 km 2,677.3；B-CAP 也通過（981.2、1,428.4） |
| T2（自車誤差 ≤ 5%，偵測器 WAPE ≤ 10%） | 未通過：T2a 通過（最大 0.54%）；T2b 在 10 組都不成立，但比較器讓混合臂在自己的自車到達時結束，所以區間不完整、WAPE 為 null，只有兩臂都完整觀測的分箱可讀（最大 22.2%–100%）。T2 只就卸載關、預載配置判定 |
| T3（三次重跑逐位元一致） | 通過（依賴待簽核的 C-152、C-154）；B-CAP 也通過 |
| T4（100 km、模擬 ≥ 2 h、守恆零違反） | 通過（依賴待簽核的 C-152、C-154；見上面的 100 km 限制）：7 次執行都到達終點，8,333.1 s |
| T5（RSS 不隨里程成長） | 未判定：結構界限成立、堆積斜率 +0.0051 MiB/km，但卸載關的對照斜率 +0.0271 MiB/km 低於檢定力所需的 0.1 |
| T6（每核心 steps/s） | 提案 5,041，待使用者決定；M5 延到 P5 |

M4 的 JS 即時倍數平均：B-RULE 10 km 1,366.7、100 km 2,700.1；B-CAP 10 km 1,092.8、100 km 1,472.5（各 5 次重複）。

- **自車的物理驅動與有效性規則**見 `docs/exploration-corridor.md` 同一節（物理物件 id 不得是 `trip-*`、`ramp-*` 或自車 id）。
- **gym 環境不套用 `map_update`。** 混合後端的 `step_result` 在延伸與卸載的那一步帶 `map_update`（車道增減的差異），但 `junction_gym` 環境只在 `reset` 時讀地圖，只在挑換道區時用它，不套用後續的 `map_update`。目前沒有影響：混合走廊從不提供換道選項。多車道混合走廊要先讓環境套用 `map_update`。

## 長程與基準（v0.5）

長程自車在 C++ 核心裡開任意長度的高速公路：自車周圍是一個移動窗口（後 300 m、前 1,000 m、邊距 100 m），窗口外是幽靈車流，車進窗口才實體化，出窗口就用核心的 `retire` 動作移除（`closed_loop.long_run`，見 `native/core/world/README.md`）。窗口與幽靈車流是介面層，不是車輛行為；規則列在 `docs/superpowers/research/2026-12-09-v05-rules-register.md`（W-01 到 W-12），全部未簽核、預設關、常數標 [assumption]。結果與閘門在 `docs/superpowers/research/2026-12-09-v05-final-gate.md`。

- **`LongEpisode`**（`port/long/long-episode.mjs`）：包住 `NativeEpisode`，不留幀，用 `StreamMetrics` 串流計指標，記錄帶 `long` 區塊（六個有效性旗標加 `valid`、`forced_by_edge`、`VmHWM` 檢查點）。開環單向：窗口內的真車不影響幽靈。只有 C++。
- **`long-freeway` 套件 1.2.0**（`port/suite/long-freeway/index.mjs`）：三車道單向高速公路，`long-freeway/10km`、`/100km`、`/500km`（500 km 可執行但不在基準清單）。三條規則寫在 1.2.0 之內：W-10 大型車以 90 km/h（25 m/s）行駛、占比 12.2%；W-11 幽靈車的車頭時距用 Cowan M2，同車道用 Newell 合併，不穿越；W-12 前緣進場的車以幽靈當下速度為期望速度。`w10`、`w11`、`w12` 設 `false` 可還原前一版的車流。
- **suite-v2**（`port/benchmark/suite-v2.mjs`）：40 個模板（v1 的 35、freeway 的 3、long-freeway 的 10 km 與 100 km），各自保留所屬套件版本。`long-freeway/10km` 與 `/100km` 依 K-71（基準需求下 6 次有效至少 5 次；實際 2 次）在凍結的 test 分割標為 `dev_only`，只在 dev 分割執行。
- **`run.mjs`**（`port/benchmark/run.mjs`）：`--split dev` 跑任意規劃器；`--split test` 只對凍結記錄、`--planner all`、整份基線一次，次數寫在凍結檔，第二次會被拒絕。
- **凍結與比較**（`port/benchmark/freeze-v2.mjs`、`freeze.mjs`、`compare.mjs`、`compare-run.mjs`）：凍結記錄 `docs/superpowers/research/2026-12-09-v05-suite-v2-test-freeze.json`（`content_sha256` `899ba0ad...`）；比較先查版本軸，任何一軸不同就拒絕並指名，相同才按種子配對，輸出成對差異、95% 信賴區間、雙尾 t 檢定 p 值與每模板 Holm 校正，沒有總分也沒有排名。用法見 `port/benchmark/README.md`。
- **已知限制。** 長程記錄的 `valid` 是有效性標記，不是閘門：重需求下 10 km 與 100 km 合計 6 次只有 2 次有效（前緣進場被迫放入）。B-CAP 比幽靈車流慢，在長程模板上一律無效（後緣被迫進場）。f1 沒有目標，所有規劃器都逾時。細節見最終閘門文件。

## 已知限制

- **紀錄失敗會留下部分檔案。** 伺服器在回合結束時依序寫 `actions.jsonl`、`episode.json`；任一個寫失敗，`step_result` 帶 `record_error`，但已寫出的檔案（可能只寫一半）不會刪掉。bench 寫 `actions.jsonl`、`result.json` 失敗時同樣處理，記在 `benchmark.record_error` 與報告的 `record_errors`。看到 `record_error` 就不要用那個目錄的檔案。
- **被拒絕的 reset 會留下空目錄。** 協定先準備 `options.record`（`prepareRecord`：建立每一層不存在的目錄，寫入再刪除一個探測檔），再驗證場景、種子與選項；驗證失敗時，這些新建的空目錄不會清掉。
- **`ego_blocked` 之後的延長段低估延誤。** 後車延誤要把回合延長到車流清空（`Episode.runOut`）。延長段沒有策略動作，自車交還規則層；策略在回合內卡住的自車，可能在延長段由規則層開走，後車延誤因此偏低。
- **一次性號誌時制在延長段停在最後狀態。** `mixed-queued`、`taiwan-outage`、`early-red` 的號誌是一次性時間表，延長段不循環，每個號誌群組停在最後一個狀態（`extendSignalPlan`，假設）。最後狀態是紅燈時（`taiwan-outage`、`early-red`），停在線前的車會一直停到延長上限（2 倍回合長度），兩次執行都沒走完。這些車不算 censored，而是計入 `unfinished_both`，延誤未知；只要有任何種子的 `unfinished_both > 0`，報告就不給後車延誤的信賴區間（`ci_absent_reason: "truncated"`），並在 `unfinished_both_seeds` 列出種子。
- **B-CV 在 4 個場景上等於 B-RULE。** 自車以靜止進場時，B-CV 用路線巡航速度當上限（`cruise_at_rest`）。在 `mixed-queued`、`straight-street`、`cross-traffic`、`crosswalk-fog` 上每個種子都是這個模式，結果與 B-RULE 完全相同；報告的 `planner_modes` 記下每個種子用的模式。
- **B-CAP 的換道規則很少觸發。** 只在 `freeway/exit-queued` 上出現（dev 種子 1–40 中 8 個）。其他場景沒有同時符合「有換道選項」與「30 m 內有比上限慢的同車道頭車」的時刻。換道指標要等有任意換道機會的場景才量得到（P2 再看）。
- **L0 不能評安全**（見開頭）。
