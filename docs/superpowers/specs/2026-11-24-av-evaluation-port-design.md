# 自駕演算法評測介面與基準設計（2026-11-24）

對應 `docs/realism-goals.md` 的 G14。這份文件涵蓋整條路線。**使用者已於 2026-11-24 核准**；P1 計畫見 `docs/superpowers/plans/2026-11-24-av-port-p1.md`。

依據：
- 2026-11-24 的調查報告，含 repo 盤點、三份競品調查，以及差異化主張與實驗。報告存於 `docs/superpowers/research/2026-11-24-av-evaluation-research.md`。本文不以該報告為唯一出處：每筆競品事實都在行內附原始網址。
- repo 內的 `docs/scenario-step-v0.md`、`docs/synchronous-boundary.md`、`docs/disabled-vehicle-feed.md`、`docs/exploration-corridor.md`、`docs/shared-core.md`、`cosim/README.md`、`research/corridor-world.mjs`、`research/exploration-corridor.mjs`，以及實驗地基設計 `2026-11-24-experiment-foundation-design.md`。

標記：
- **[repo]**：讀過檔案。
- **[cited]**：公開原始來源，附網址。
- **[derived]**：由 repo 數字推算，不是量測。
- **目標**：提案值。在本機量測後才定案，不是現況，也不是對外主張。

---

## 1. 目的

使用者的要求：
- 做一個評測自駕演算法的介面（port）與基準（benchmark），先用於測試，再用於訓練。
- 模擬環境可以是本模擬器、CARLA 或同類平台，可以無頭執行。
- 要極輕量、夠用，能跑超長距離的模擬測試，並納入先前討論過的微觀與巨觀設計。
- 產品上要和既有平台區隔，並**證明**我們較好；做不到全面較好時，至少要有足以服人的獨特功能。

Junction 現在沒有給外部駕駛策略用的標準介面，也沒有評分組。和 CARLA、nuPlan 等平台的差異，目前只有描述，沒有量化證據（G14 現況欄）。

## 2. 目標、非目標、反目標

**目標**
1. 一個有版本的步進協定 `junction-av-v1`。先用 stdio JSON lines，之後加 socket。訊息只有 reset、step、close 三種，另有握手與錯誤訊息。
2. 三個動作層級：
   - L0 戰術層：速度上限與換道區選擇。
   - L1 控制層：縱向加速度與轉向。
   - L2 軌跡層：一段時間序列姿態。
3. Python Gymnasium 介面 `junction_gym`。先提供單環境，再提供批次環境（VectorEnv）。
4. 基準組 `junction-bench`，包含：
   - 場景族群；
   - 測試、訓練、留出三種分割；
   - 一個沿用 nuPlan 公式的分數，加上本專案特有的指標；
   - 基準策略；
   - 統計規程；
   - 以 `junction-result-v1` 為底的報告格式。
5. 長距離：自車周圍是跟著移動的微觀窗口，其餘用中觀；之後依 G12 加巨觀 CTM。效能目標都要先量測再定案。
6. 橋接：SUMO 做為主要對照。CARLA 只在使用者需要感測器堆疊時才做。
7. 每一項產品主張都要寫明：證明實驗、通過條件、目前狀態。

**非目標（這條路線不做，或延後）**
- 相機渲染與感測器模擬。這是 CARLA 的領域，我們不和它在感測器上競爭（§9.4）。
- 以機車或行人當自車。L1 的自車限汽車類別；機車自車另寫設計。
- 觀測雜訊與感知誤差模型。L0 到 L2 都給真值物件清單；雜訊模型留待之後。
- 架設線上排行榜伺服器（是否要做，見 Q4）。
- 學習式背景車流（WOSAC 類）。背景車仍用規則模型；學習模型依 ML 後備原則，選用時另加標記。

**反目標（做了等於失敗）**
- 對外主張沒有對應實驗，或實驗尚未通過就宣傳。
- 把我們的「nuPlan 公式分數」和 nuPlan 公開成績並列，當成可以直接比較。兩者場景、參考軌跡與背景車流都不同。
- 只跑一次或結果不受種子影響時，仍顯示信賴區間（沿用實驗地基的規則）。
- 不同協定版本、套件版本或引擎原始碼雜湊的成績，混在同一張表，卻沒有警告。
- 尚未校準的碰撞嚴重度、騎士結果或現地真實性，被標成「已驗證」。
- 拿我們本機的步速，和競品自行公布的 steps/s 排名。速度比較一律在同一台機器上跑。
- 「微觀／巨觀」寫進產品文字，但 CTM 其實還沒做。CTM 完成前一律寫「微觀／中觀」。

## 3. 現況

### 3.1 外部策略今天能接的地方 [repo]

| 介面 | 位置 | 外部能控制什麼 | 狀態 |
| --- | --- | --- | --- |
| `reset/step` 與 `controlled_agent_ids`、各車種動作（加速度＋前輪轉角） | `docs/scenario-step-v0.md`「核心介面」 | 指定代理的原始控制 | **只有規格，沒有實作**。非同步模式下，`CorridorWorld.step()` 拒絕非空動作（`research/corridor-world.mjs`：「The rule-controlled corridor requires empty actions」） |
| `stepWithTrafficPolicy(actions, predict)` | `research/corridor-world.mjs:2212` | 同步回呼。每列回傳 `{agent_id, max_speed_mps}` 或 `{agent_id, lane_change_zone_id}`；無效列放進 `rejected` | 已實作。限 `synchronous-v1` 場景，限 JS 同程序。已用於 AMIT Ridge 速度模型 |
| `speed_caps` | `docs/synchronous-boundary.md`「自車降速對照」 | 當步縱向期望速度的**上限**，限上一幀已入場、仍由核心控制的車 | 已實作。20 分鐘雙車道對照的 12,000 步重播一致 |
| `lane_change_requests` | 同上「路徑條件式換道請求」 | 在地圖已定義的換道區提早請求；核心檢查間距、標線、目的地 | 已實作 |
| `physics.moving[]` 全姿態接管 | `docs/disabled-vehicle-feed.md` | 外部積分器每步提供姿態；核心改把掃掠範圍當成占用 | 已實作。三項限制：首次接管的車須已在上一幀；每步都要更新；回報姿態若與仍由核心控制的車或行人重疊，**整步拒絕** |
| `PhysicsWorld` / `VehicleBody` | `physics/world.js`、`physics/vehicle.js` | `{ax, steer}` 或 `{throttle, brake, steer}`；兩軸平面模型、摩擦橢圓、ABS、故障、壓潰、翻覆 | 已實作，是 L1 自車的自然載體 |
| 傳輸 | `research/corridor-cli.mjs --actions`（JSONL）、`research/simulation-server.mjs`（HTTP） | 同步步進 | 已實作。HTTP 一般命令上限 64 KiB，含 `physics` 的步進上限 256 KiB，並有 `revision` 握手 |
| Python、Gym/Gymnasium、gRPC、批次 API | — | — | **沒有** |

### 3.2 決定 L0 範圍的事實
- `speed_caps` 是**上限，不是目標速度**。核心仍執行跟車、號誌、路權、占用與速限，所以 L0 的自車**撞不到車**。
- 自車在 L0 是一輛普通的核心車，必須先以同步 `arrivals` 入場。
- `stepWithTrafficPolicy` 只在同步場景可用。內建規則需求的示範場景要先轉成同步形式，也就是由外部逐步送入到達車輛（`research/corridor-ego-braking-demo.mjs` 已經這樣做）。

### 3.3 長距離的現況 [repo]
- `HybridCorridorWorld`（`research/exploration-corridor.mjs`）：
  - 每個程序生成區塊 400 m，區塊索引範圍 ±1,000,000。
  - 同時最多載入 256 個區塊（`EXTENSION_CHUNK_LIMIT`），換算約 102.4 km [derived]，沒有卸載。
  - 只能向東延伸，每次 1 到 16 塊。
  - 初始 3 到 31 塊；執行時長在 reset 時就固定。
- `step()` 只接受 `window_index` 與 `extend_chunks`，**沒有自車直通**；窗口移動是排程或手動的，不會跟著自車走。
- 量到的最長混合模式執行：11 塊延伸到 17 塊（6.8 km），24 分鐘，132 筆旅次（`docs/exploration-corridor.md`）。
- 已知偏差：封道案例中，全微觀平均旅行時間 423.3 s，混合模式 395.4 s；混合模式快 27.9 s（−6.6%）。中觀參數是合成值。
- 巨觀模型（LWR / CTM）：**沒有**，只有研究簡報。

### 3.4 唯一的效能量測 [repo]
`docs/shared-core.md`：
- 條件：合成的互不相連走廊、10 Hz、12,000 步；Windows、Node.js v24.22.1、i7-12700K；單次量測；純 JS。
- 量測時沒有自車，也沒有剛體物理。
- 12 條走廊、峰值 912 輛：p50 / p95 / p99 為 0.60 / 1.18 / 1.54 ms，峰值 RSS 193.2 MiB，耗時 7.27 s，約 165 倍實時 [derived]。
- 原生核心的加速比、含自車與物理的每步成本：**查不到**。

### 3.5 所有權
`COORDINATION.md` 寫明，`research/**`、`native/**`、`physics/**`、`cosim/**` 原本歸 Codex。2026-11-24 15:30 起，Claude 為子專案 2（G1，參數庫接線）**暫時**全權負責這些目錄。G14 的核心改動（混合世界自車直通、L1 接觸仲裁、OpenDRIVE 幾何）是否也在暫管範圍內，**沒有定論**（Q1）。在定案前，本設計把核心改動列成獨立工作項，以便走 Requests 交接。

## 4. 做法比較

| 做法 | 內容 | 優點 | 缺點 |
| --- | --- | --- | --- |
| **1. Junction 原生介面，之後依需要加橋（建議）** | 自訂協定 `junction-av-v1`，直接跑在 `CorridorWorld` 與混合世界上；先 L0，再 L1、L2；SUMO、CARLA、nuPlan 以橋接或匯入加入 | 保留 Junction 的獨特點：機車、碰撞後果、長距離、逐位元重現。不需要 GPU。每一階段都能單獨交付 | 社群沒看過這個分數，可信度要靠實驗與 nuPlan 相容格式補足（L2、B3） |
| 2. 掛進既有平台 | 把 Junction 做成 nuPlan devkit 或 MetaDrive/ScenarioNet 的背景車流提供者 | 直接沿用現有規劃器與分數 | 這些平台的迴圈設計與我們的強項衝突：nuPlan 每段 15 s、10 Hz（[competition.md](https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md)）；物件類別沒有機車（[tracked_objects_types.py](https://github.com/motional/nuplan-devkit/blob/master/nuplan/common/actor_state/tracked_objects_types.py)）；碰撞是二元判定（[nuPlan metrics](https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)）。長距離與碰撞後果都會被截掉。真實資料是非商業授權（[nuPlan LICENSE](https://motional-nuplan.s3-ap-northeast-1.amazonaws.com/LICENSE)） |
| 3. 以 CARLA 為主體 | CARLA 跑自車與感測器，Junction 只提供背景車流 | 可以測感測器端到端堆疊 | 不輕量：建議 NVIDIA 2070 以上、8 GB VRAM（[quickstart](https://carla.readthedocs.io/en/latest/start_quickstart/)）。0.10.0 移除了 SUMO 共模擬與 OpenDRIVE 匯入（[release](https://carla.org/2024/12/19/release-0.10.0)）。Leaderboard 已永久關閉（[leaderboard](https://leaderboard.carla.org/)）。我們的 OpenDRIVE 匯入器還不支援 `spiral` 與 `paramPoly3` |

**建議做法 1。** 從做法 2 借兩件事：分數沿用 nuPlan 公式，L2 軌跡沿用 nuPlan 格式，讓 nuPlan 類規劃器不用改就能接上（P6）。做法 3 降為選用的後期階段（P7），只在 Q5 的答案是「需要」時才做。

## 5. 介面契約 `junction-av-v1`

### 5.1 傳輸
- **第一版：stdio JSON lines。** 用戶端啟動 `node port/server.mjs`，每行一則 UTF-8 JSON。一則請求對應一則回覆，依序處理，沒有並行請求。stdio 不受 HTTP 的 64 / 256 KiB 上限限制，也不需要 `revision` 握手。
- **之後：TCP 或 Unix socket。** 訊息和分行規則完全相同，一條連線對應一個 session。用於跨機器，或讓 CARLA、SUMO 程序連進來。
- **批次模式**（P5）：控制訊息仍走 JSON；每步的觀測與動作改用共享記憶體裡的固定形狀陣列（§5.10）。
- Studio 的 HTTP 服務保持原樣，不承擔評測流量。

### 5.2 訊息

```jsonc
// → 握手
{"type":"hello","protocol_version":"1.0","client":"junction_gym/0.1.0"}
// ← 伺服器回報版本與能力
{"type":"hello_ok","protocol_version":"1.0","suite_version":"0.1.0",
 "engine":{"source_sha256":"…","native_core_sha256":null,"node":"v24.x"},
 "capabilities":{"action_levels":["L0"],"backends":["corridor"],
   "observations":["objects","route","map","signals","weather","range_sensors"]}}

// → 重設
{"type":"reset","id":1,"scenario_id":"arterial-filtering/a05-peak","seed":7,
 "action_level":"L0","options":{"radius_m":100,"max_objects":64,"record":"runs/x"}}
// ← 第一個觀測
{"type":"observation","id":1,"episode_id":"…","tick":0,"time_ns":0,
 "scenario_sha256":"…","map":{…靜態地圖…},"obs":{…},"action_space":{…}}

// → 步進（tick 必須等於目前步號加 1）
{"type":"step","id":2,"tick":1,"action":{"max_speed_mps":8.3}}
// ← 步進結果
{"type":"step_result","id":2,"tick":1,"obs":{…},"applied":{…},"rejected":[],
 "shield":null,"events":[…],"reward_terms":{…},
 "terminated":false,"truncated":false,"end_reason":null,"map_update":null}

{"type":"close","id":3}
// ← 錯誤（tick 不前進）
{"type":"error","id":2,"code":"invalid_action","message":"…","fatal":false,"tick":0}
```

- `tick` 沿用核心 `target_tick` 的語意，可以偵測遺失或重送的訊息。
- 錯誤碼：
  - `protocol`、`version_mismatch`：fatal。
  - `invalid_action`、`engine_rejected_step`：不 fatal。世界停在原步，可以修正後重送；這是核心本來的語意，拒絕時整批維持原步數。
  - `engine_error`：fatal，回合結束原因為 `engine_error`。
- `map_update`：混合世界延伸區塊時，地圖版本會改變，這時回傳新增的幾何。

### 5.3 觀測

全部是真值。座標同時給兩種：
- 世界 ENU；
- 自車座標，前、左、上，與車載感測器 `mount` 的慣例一致（`docs/scenario-step-v0.md`）。

| 區塊 | 內容 | 來源 [repo] |
| --- | --- | --- |
| `ego` | id、類別與型號（G1 後）、尺寸、姿態、速度、加速度、橫擺角速度；車道 id、`s_m`；路線進度與剩餘路程；L1 另給轉向角、`physics_state`、`damage` | `observation.agents[]`，以及 `stepWithTrafficPolicy` 的 `vehicles[]` 列 |
| `objects[]` | 半徑 `radius_m` 內、依距離排序、最多 `max_objects` 個。欄位：穩定 id、`type`（`car`、`motorcycle`、`bicycle`、`heavy_vehicle`、`articulated_vehicle`、`pedestrian`、`rider`、`object`）、尺寸、相對姿態與速度、車道或動線 id、換道進度、等候原因、`physics_state`、`damage` | `observation.agents[]` |
| `route` | 路線車道序列、下一動線 id 與距離、下一號誌群組、`lane_change_options`、速限 | `stepWithTrafficPolicy` 的 `vehicles[]` 列 |
| `signals` | 相關群組的燈態，含閃光、故障與 `unknown` | `observation.signals` |
| `weather` | `visibility_m`、`grip_scale`，以及有提供的其他欄位 | `observation.weather.ambient` |
| `map`（只在 reset 與 `map_update` 送出） | 車道中心線取樣、邊界、停止線、行穿線、待轉區、換道區、速限 | 場景地圖 |
| 選用 `range_measurements` | 掛在自車上的光達、雷達（`mount.agent_id`） | `closed_loop.range_sensors` |
| 選用 `visibility` | 駕駛視線遮蔽 | `research/driver-visibility.mjs` |

- `radius_m` 的預設值提案為 100 m，對齊 nuPlan IDM 代理的模擬半徑 100 m（[idm_agents_observation.yaml](https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/script/config/simulation/observation/idm_agents_observation.yaml)），方便對照。
- 固定形狀的張量（V×F 物件表、BEV 占用柵格）在 Python 端由物件表產生，核心不做光柵化。
- **L1 以上的 `route` 與 `ego` 進度要由介面自己算。** 自車一旦以 `physics.moving` 接管，`stepWithTrafficPolicy` 會把它列為 busy 並跳過，`vehicles[]` 就不再有自車那一列（`research/corridor-world.mjs:2219-2226`）。所以 L1、L2 的介面要自行把自車姿態投影到路線車道上，追蹤路線進度、目前車道與下一動線。NFS 的進度、可行駛區域與行駛方向三項都依賴這一步。這項工作列入 P3。
- 為了 L2 與 B3 輸出 nuPlan 格式，需要一張類別對照表。nuPlan 沒有機車類別；「機車歸 bicycle」只有第三方說法（[tactics2d](https://tactics2d.readthedocs.io/en/latest/dataset_support/nuplan/)，非原始來源）。對照時保留原類別欄位，不讓資訊消失。

### 5.4 動作層級

| 層級 | 動作 | 對應的核心路徑 | 可比較的競品 |
| --- | --- | --- | --- |
| **L0 戰術** | `{max_speed_mps?, lane_change_zone_id?}`。Python 端另包一層離散版：FASTER、SLOWER、IDLE、LANE_LEFT、LANE_RIGHT | `stepWithTrafficPolicy` → `speed_caps`、`lane_change_requests`。核心仍負責跟車與安全 | highway-env 的 DiscreteMetaAction（[actions](https://highway-env.farama.org/actions/)） |
| **L1 控制** | `{ax_mps2, steer_rad}`，或正規化的 `{throttle, brake, steer}` | 自車是 `VehicleBody`，每步以 `physics.moving` 送進核心；接觸仲裁見 §5.6 | CARLA `VehicleControl`（[python_api](https://carla.readthedocs.io/en/latest/python_api/)）；Waymax 的加速度＋曲率（[arXiv 2310.08710](https://arxiv.org/html/2310.08710)） |
| **L2 軌跡** | 一段帶時間戳的姿態序列（x、y、heading、t），長度不短於場景設定的時域 | 以 LQR 或 pure pursuit 追蹤，轉成 L1 | nuPlan：至少 8 s、後軸座標（[competition.md](https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md)）；NAVSIM：4 s、10 Hz（[agents.md](https://github.com/autonomousvision/navsim/blob/main/docs/agents.md)） |

- 每步的 `applied` 回傳核心實際套用的值：
  - L0：`requested_speed_cap_mps`、`lane_change_request` 的 `started` 或 `deferred` 與原因；
  - L1：實際的加速度與轉角，以及速率限制造成的裁切。
- 省略動作時：L0 交回規則層；L1 和 L2 沿用上一步的動作，並記一筆 `action_missing` 事件。
- 多代理外部控制（實作 `controlled_agent_ids`）不在這條路線內。L1 只處理單一自車。

### 5.5 各層級有意義的指標

L0 的自車由核心保證安全，所以安全類指標在 L0 結構上恆為通過。**L0 不能拿來評安全。**

| 指標 | L0 | L1 / L2 |
| --- | --- | --- |
| 有責碰撞、碰撞嚴重度、碰撞後果 | 結構上恆為 0，標 `structural_na`，不計分 | 計分 |
| 可行駛區域、行駛方向、速限遵守 | 由核心保證，標 `structural_na` | 計分 |
| TTC | 只供參考（反映核心的跟車） | 計分 |
| 進度、旅行時間、停等次數 | 報告 | 計分 |
| 舒適度（加速度、急動度） | 只供參考（主要是核心的加減速） | 計分 |
| 對他車的影響：施加給後車的延誤、阻擋機車鑽車的時間 | 報告 | 計分 |
| 與兩輪車的最小側向淨距、PET | 報告（量的是互動結果） | 計分 |
| 換道請求的成功率與延後原因 | 報告 | 不適用 |
| 決定性雜湊 | 報告 | 報告 |

因此 P1 只能證明 C5（決定性）與 C7 的記憶體足跡。安全相關的主張要等 P3 才能量。

### 5.6 L1 的自車物理與接觸仲裁
1. **入場：** 自車先以普通的同步 `arrivals` 入場，由核心開一步，下一步再以 `physics.moving` 接管。這樣可以滿足「首次接管須已在上一幀」，不用為此改核心。代價是自車的第 0 步由規則控制，這一步會寫進紀錄。入口沒有空間時，伺服器在 reset 內部繼續步進（有上限），等自車入場；這些步也記錄。
2. **每一步：** 自車的 `VehicleBody` 以 `PhysicsWorld` 子步積分。
3. **仲裁（提案，P3 先做一次技術驗證再定案）。** 自車撞上仍由核心控制的車，需要在同一步把被撞的車接管進 `PhysicsWorld`。現有程式碼不能直接做到這件事：
   - `predictObstacleTakeovers`（`research/corridor-obstacle-handoff.mjs`）預查的方向相反：它找的是「核心控制的車」會不會撞上「物理物件」。物理物件限靜止，或可連續追蹤的等速物件。它不處理「由物理驅動的自車」撞上核心車。
   - `research/corridor-pileup-demo.mjs` 的做法是：所有參與者都先入場，再在碰撞前**一次全部接管**。這是預先接管，不是「拒絕後重送」。
   - 核心拒絕重疊姿態時，丟出的錯誤訊息會點名對方（`Physics pose for ${id} overlaps active actor ${overlap?.id}`，`research/corridor-physics-feed.mjs:328`）。但這只是訊息字串，不是結構化欄位。
   - 重疊檢查只看姿態終點（`docs/disabled-vehicle-feed.md`）。步內才發生的擦撞，核心看不到。

   提案流程：
   - (a) 每步先用自車的掃掠範圍，和核心車在上一幀的姿態與速度做保守預測，自己實作一個「自車對核心車」的預查器。預測會接觸的車，在同一步接管。接管後由物理端的煞停控制驅動，比照 pileup 示範的 `braking`。
   - (b) 預查漏掉、被核心以重疊拒絕時，接管被點名的車，再用同一個 tick 重送。為此要請核心把拒絕原因改成結構化的錯誤碼與 agent id（小幅的核心改動），不要靠解析訊息字串。
   - (c) 只有最後被接受的輸入寫進 `actions.jsonl`，重播因此仍然逐位元一致。重送次數設上限，超過就以 `engine_error` 結束回合。

   待驗證的未知：
   - 步內擦撞怎麼偵測：物理端要不要對核心車的預測軌跡做掃掠檢查。
   - 預先接管的半徑該多大：太大會改變沒有被撞的車的行為，太小會漏判。
   - 被接管但沒有真的撞上的車，要怎麼交回核心（`physics.returned` 的條件）。
4. **驗證門檻：** P3 的完成條件包含一組刻意設計的擦撞、追撞、側撞場景。在這些場景裡，自車都不能穿過他車，也不能出現無法恢復的整步拒絕。
5. **碰撞之後：** 由場景設定 `on_collision` 決定：
   - `end`：回合在碰撞步結束。
   - `aftermath`（基準預設）：策略的控制結束（`terminated`，原因 `ego_collision`），世界再跑 `aftermath_s` 秒；這段不送給策略，用來量碰撞後果，例如上游延誤和次撞。

**護盾**（`shield`）：
- `off`：計分用的預設。
- `log`：記錄護盾會怎麼做，但不套用。
- `enforce`：套用，並計入接管次數，用於「每次介入行駛里程」。
- 只有 `off` 的成績進排名。

### 5.7 回合結束

| 類型 | `end_reason` | 預設值（提案） |
| --- | --- | --- |
| terminated | `goal_reached`、`ego_collision`（L1+）、`ego_disabled`、`off_road`（L1+） | 偏離可行駛區 0.3 m 起算，對齊 nuPlan（[metrics](https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)） |
| truncated | `time_limit`、`route_deviation`、`ego_blocked`、`scenario_ended` | 偏離路線 30 m、180 s 沒有進度，對齊 CARLA Leaderboard（[evaluation v2.0](https://leaderboard.carla.org/evaluation_v2_0/)） |
| 錯誤 | `engine_error` | — |

門檻屬於場景設定，寫進套件版本。上表只是預設值。

### 5.8 決定性與種子
- **重現契約：** 以下各項都相同時，輸出的 frame 序列逐位元組相同：
  - 協定版本、套件版本；
  - 引擎原始碼雜湊、原生核心雜湊（或 JS 後端）；
  - 場景、種子；
  - 自車動作序列。

  限制：只保證同一台主機、同一份建置。跨機器、跨編譯不保證逐位元一致，這沿用實驗地基的非目標。跨平台比較改用有版本的數值容差。
- **種子從哪裡進入：** 同步模式下，到達車輛由伺服器每步送入，所以隨機性在伺服器端。主種子用固定的雜湊衍生出各個子種子：
  - 需求（Poisson 到達、車種組成取自 `library/data/composition.js`）；
  - `driver_profiles.seed`；
  - 號誌時相偏移；
  - 自車入場時刻。

  衍生出的到達車輛全部寫進 `actions.jsonl`，重播時不需要亂數產生器。只有 4 個既有核心案例原本有種子（實驗地基 §3），所以 v0 場景都要經過這個需求產生器，信賴區間才有意義。
- **策略本身不必是決定性的。** 伺服器記錄 Node 解析後再序列化的動作，重播只讀這份紀錄。
- 每個回合輸出：`scenario_sha256`、`actions_sha256`、`frames_sha256`。稽核方式見 E4。

### 5.9 版本
版本有三個軸，任何一個不同，成績就分開列：
1. `protocol_version`：主版號變動表示不相容，次版號只加入選填欄位。握手時主版號不同就拒絕。
2. `suite_version`：場景、分割、門檻、指標定義。每個場景帶 `scenario_sha256`，指標帶 `metric_version`。
3. 引擎 `source_sha256` 與 `native_core_sha256`：G1 接線與 G4 校準都會改變分數。

### 5.10 Python 介面與批次形狀

單一環境：

```python
import junction_gym
env = junction_gym.make("arterial-filtering/a05-peak", action_level="L0",
                        obs_preset="kinematics", radius_m=100, max_objects=64)
obs, info = env.reset(seed=7)
obs, reward, terminated, truncated, info = env.step(action)
# info["reward_terms"]、info["events"]、info["applied"]、info["episode_hashes"]
```

批次環境（P5）：

```python
venv = junction_gym.make_vec(scenarios="train/*", num_envs=32, action_level="L1",
                             backend="shm", workers=8, base_seed=1000)
obs, info = venv.reset()
# obs["ego"]：(N, F_e)；obs["objects"]：(N, K, F_o)；obs["objects_mask"]：(N, K)
# obs["route"]：(N, P, 3)；選用 obs["bev"]：(N, C, H, W)
obs, rew, term, trunc, info = venv.step(actions)   # actions：(N, 2)
```

- 每個 worker 是一個 Node 程序，負責 N/workers 個世界。觀測與動作走共享記憶體裡的 SoA `Float32Array`，只有 reset 和 close 走 JSON。
- 第 i 個環境的種子是 `base_seed + i`，並寫進 `info`，所以每個環境都能重現。
- 自動重設的模式要明確設定並寫進 `info`。實作時依所用 Gymnasium 版本的 VectorEnv 規範查證。
- `reward` 只是訓練預設：Python 端依可調權重組合 `reward_terms`。基準成績**不使用 reward**，只用 §6.3 的指標。
- 訓練設定檔：
  - 關閉 JSONL 與逐步雜湊；
  - 物理子步只在接觸窗口內開啟；
  - 可以在參數庫的型號、駕駛設定、天候上做領域隨機化。

  訓練設定檔的成績不能直接當基準成績，評測要回到完整設定。

### 5.11 程式位置
- 新的頂層 `port/`：
  - `port/server.mjs`；
  - 後端介面：`corridor`、`hybrid`；之後加 `sumo`、`carla`；
  - 需求產生器；
  - 場景套件 `port/suite/`；
  - 指標 `port/metrics/`；
  - Python 套件 `port/python/junction_gym/`。
- `port/` 只匯入 `research/`、`physics/`，不修改它們。
- 需要改核心的工作項在路線圖上另外標出（§10）。
- 報告與統計重用 `studio/lab/`（`result.mjs`、`stats.mjs`、`provenance.mjs`）。
- `port/` 的所有權要在核准後寫進 `COORDINATION.md`。本文不修改該檔。

## 6. 基準 `junction-bench`

### 6.1 場景族群
來源欄都是既有的 `research/` 示範或實驗程式 [repo]。

「首次提供 P1」的意思是「預定在 P1 提供，待確認可以轉成同步形式」。用 grep 檢查下表列出的檔案，只有 `corridor-red-pedestrian-demo`、`corridor-emergency-demo`、`corridor-driver-visibility-demo`、`corridor-freeway-shoulder-demo`、`corridor-ego-braking-demo` 直接寫到 `synchronous-v1` 或 `external_flow`。這個 grep 會漏掉經由匯入的 fixture 建立同步場景的程式（例如 `corridor-moving-crash-demo` 沒有命中，卻送了只有同步場景才接受的 `physics` 輸入），所以其餘場景的形式**尚未確認**。P1 的第一步是做這個轉換的技術驗證：哪些選項（例如停車、路邊臨停、待轉區）在外部需求下會被核心拒絕。轉不成功的場景，就移出 v0，或列成核心改動。

| 族群 | 來源 | L0 有意義？ | 首次提供 |
| --- | --- | --- | --- |
| F1 混合車流幹道（機車鑽車、側向偏移），A05／A04 幾何 | `corridor-mixed-junction.mjs`、`corridor-filtering-experiment.mjs`、`fixtures/place-a05` | 是 | P1 |
| F2 兩段式左轉待轉區 | `corridor-waiting-area-demo.mjs`、`-contention-`、`-transfer-` | 是 | P1 |
| F3 台灣無號誌路口、號誌故障、閃光、全向 STOP | `corridor-taiwan-junction-demo.mjs`、`corridor-signal-fault-demo.mjs`、`corridor-flashing-demo.mjs`、`corridor-all-way-demo.mjs` | 是 | P1 |
| F4 窄路、路邊臨停、會車灣 | `corridor-narrow-road-demo.mjs`、`corridor-roadside-demo.mjs`、`corridor-passing-bay-demo.mjs` | 是 | P1 |
| F5 行人、需讓行綠燈、紅燈右轉、平交道 | `corridor-red-pedestrian-demo.mjs`、`corridor-permissive-green-demo.mjs`、`corridor-right-turn-on-red-demo.mjs`、`corridor-rail-crossing-demo.mjs` | 是 | P1 |
| F6 緊急車輛 | `corridor-emergency-demo.mjs`、`corridor-emergency-junction.mjs` | 有限（避讓由核心代做） | P1 選入一個 |
| F7 天候與抓地力 | `corridor-weather-experiment.mjs`、`corridor-driver-visibility-demo.mjs` | 是（選速度） | P1 |
| F8 碰撞與事故後：自車當後車，遇事故、清障、拖吊 | `corridor-pileup-response.mjs`、`corridor-incident-recovery-demo.mjs`、`corridor-towing-demo.mjs` | 是（量排隊與延誤） | P1 |
| F9 自車參與碰撞：追撞、側撞、汽機車、落物、突發闖入 | `corridor-moving-crash-demo.mjs`、`corridor-motorcycle-impact.mjs`、`corridor-late-obstacle-impact.mjs`、`corridor-falling-object-demo.mjs`、`corridor-driver-response-demo.mjs` | 否 | P3 |
| F10 長走廊 10 km、100 km | `exploration-cli.mjs`（混合世界） | 是 | P2 |
| F11 高速公路：匝道匯流、路肩、出口 | `corridor-freeway-exit-demo.mjs`、`corridor-freeway-shoulder-demo.mjs`、安坑匯流 | 是 | 合成版在 P1；完整族群等 G12（P8） |

- v0 套件約 10 個場景：F1 兩個，F2、F4、F5、F7、F8、F11 各一個，F3 兩個。
- P3 擴充到約 30 個，加入 F9 與 F10。
- 場景 id 格式：`族群/變體`，例如 `arterial-filtering/a05-peak`。

### 6.2 分割

| 分割 | 內容 | 規則 |
| --- | --- | --- |
| `dev` | 所有場景模板，公開種子 | 自由調參 |
| `test` | 相同模板，種子與 `dev` 不相交 | 不得用來調參。分割檔有雜湊，寫進報告 |
| `test-unseen` | 訓練從未出現的模板（P5 起） | 用來量泛化 |
| `train`（P5） | 程序生成區塊與場景生成；種子區間、區塊索引區間都和測試不相交 | 只供訓練 |
| `holdout-site` | 由未參與任何校準的現地資料建立：AMIT 場址依「A03 校準、A04／A05 測試」切分；安坑留出日期 `ankeng-vd-holdout-2025*` | G4 通過前一律標「合成需求於實地幾何」，不做真實性主張 |

測試種子要不要保密，取決於是否做排行榜（Q4）。

### 6.3 指標

**(a) nuPlan 公式分數（NFS）**。只在 L1 與 L2 計分。
- 沿用 nuPlan 的彙總公式與門檻（[aggregation](https://nuplan-devkit.readthedocs.io/en/latest/nuplan_metrics_aggeregation.html)、[metrics](https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)）：

  每場分數 = ∏(no_at_fault_collisions, drivable_area, making_progress) × (5·TTC + 5·progress + 5·driving_direction + 4·speed_limit + 2·comfort) / 21

  門檻：
  - TTC：0.95 s，時域 3 s；
  - 舒適度：縱向加速度 −4.05 至 2.40 m/s²，以及 nuPlan 的其餘六項門檻；
  - 超速：2.23 m/s 起算；
  - 進度：比值 0.2 起算。
- 我們必須自行定義、並寫進 `metric_version` 的部分：
  - **進度參考：** nuPlan 以專家日誌為參考，我們沒有日誌。改用同場景、同種子下、自車交給核心規則駕駛的那次執行（參考回合）。
  - **有責判定：** 沿用 nuPlan 的碰撞分類（STOPPED_EGO、STOPPED_TRACK、ACTIVE_FRONT、ACTIVE_REAR、ACTIVE_LATERAL，見 metrics 頁）。分類規則寫成可測試的函式。
- 兩個來源不一致處，需要記錄並標旗：
  1. 行駛方向遵守：nuPlan 彙總頁的敘述把它當乘數，表格卻把它當權重 5。我們採表格。
  2. 有責碰撞乘數的 0.5 級：見於論文 Table II（[arXiv 2403.04133](https://arxiv.org/pdf/2403.04133)），但讀 devkit 文件時沒有重現。我們採 {0, 0.5, 1}。
- 名稱刻意用「nuPlan 公式」而不是「與 nuPlan 可比」，並列入反目標。

**(b) Junction 特有指標**。各自列在獨立的面板，不併進 NFS。

| 指標 | 單位 | 校準狀態 |
| --- | --- | --- |
| 與兩輪車的最小側向淨距、PET 分布（`research/pet-observer.mjs`、`filtering-observer.mjs`） | m、s | 量測值；行為真實性等 G4 |
| 對他車造成的延誤、阻擋鑽車的時間 | veh·s | 量測值 |
| 碰撞 Δv、壓潰、耗散能量（`physics/impact-ledger.js`） | m/s、m、J | `uncalibrated`，直到 G9（汽機車另需 G6） |
| 碰撞後果：次撞數、上游延誤、恢復通行時間 | 次、veh·h、s | 機制已有；恢復時間的真實性等 G10 |
| 台灣管制遵守：待轉區、STOP、無號誌讓行、行人優先（`signal-compliance.mjs`） | 次 | L0 標 `structural_na` |
| 每次介入行駛里程（`shield: enforce`） | km | 量測值 |
| 決定性：三次重跑與 JS/C++ 雜湊是否一致 | 布林值 | — |

**(c) 單一總分。**
- v0 不設 Junction 總分。等 E1、E2 證明某些指標能改變排名後，再以事先登錄的權重另立版本。
- **L0 沒有排名用的單一分數。** L0 的報告只是指標面板，不做策略排名。
- E1、E5 這類「排名會不會改變」的實驗，都在 L1 以 NFS 排名，搭配 (b) 的面板。所以這些實驗依賴 P3。

### 6.4 基準策略

| 代號 | 策略 | 層級 | 階段 |
| --- | --- | --- | --- |
| B-RULE | 核心規則駕駛（L0 的空動作）。也是進度參考 | L0 | P1 |
| B-CV | 定速（下限檢查） | L0、L1 | P1 / P3 |
| B-CAP | 固定比例速度上限，加上簡單換道規則 | L0 | P1 |
| B-IDM | IDM 跟車，有積極與保守兩組參數 | L1 | P3 |
| B-MOBIL | IDM 加 MOBIL 換道 | L1 | P3 |
| B-PDM | PDM-Closed 重新實作：15 個 IDM 候選（5 個速度 × 3 個側偏），以類 nuPlan 分數挑選（[arXiv 2306.07962](https://arxiv.org/html/2306.07962v2)）；另一組只用 1 個側偏。策略內含自己的追蹤器，以 L1 接入；L2 介面完成後改走 L2 | L1（P6 起 L2） | P4 / P6 |
| B-RL-ext | 在 highway-env 以 ContinuousAction 訓練的 RL 策略，經觀測與動作轉接接入 | L1 | P4 |
| B-RL-jct | 在 Junction 訓練的 RL 策略 | L0、L1 | P5 |
| B-SUMO | 同一場景在 SUMO 後端執行，自車用 SUMO 預設模型（B1） | 對照組 | P4 |

E1 需要 6 到 8 個可重現的規劃器，而且要在同一層級。只有 4 個時，Kendall τ 每次只能跳 1/3，太粗。

到 P4 時，L1 有 7 個可用：B-CV、兩組 B-IDM、B-MOBIL、兩組 B-PDM、B-RL-ext。B-RULE 不是 L1 策略，只當進度參考，不參加排名。

### 6.5 統計規程
- 每個 test 模板至少 20 個種子（目標值，對應 E1 的提案）。dev 不限。
- 每個模板算平均與 t 分布 95% 信賴區間，沿用 `studio/lab/stats.mjs`。套件層級與排名用分層 bootstrap，以種子為抽樣單位。
- 不同規劃器跑同一組種子，以成對差異的信賴區間判斷優劣。
- 同時主張多對差異時，用 Holm 校正。
- 只跑一次或結果不受種子影響時，不顯示信賴區間（實驗地基規則）。
- 失敗與逾時計入樣本，並分開列出，不默默略過。
- **事先登錄：** 每個對外主張的實驗，在執行前把門檻、場景、種子數、指標寫進一份 `preregistration` 紀錄並取雜湊。結果報告引用這個雜湊。
- 速度量測都在同一台主機上執行，條件相同：模擬時長、0.1 s 步長、車流密度相同，輸出全關。
  - 報告 p50 / p95 每步毫秒、實時倍率、RSS。
  - 重複 5 次，附信賴區間。
  - 記錄硬體。

### 6.6 報告格式
- **每回合紀錄：** 沿用 `junction-result-v1`，加一個 `benchmark` 區塊，內容如下：
  - `suite_version`、`split`、`scenario_id`、`seed`、`action_level`、`protocol_version`；
  - `planner`：名稱、版本、程式雜湊；
  - `metrics[]`：每項帶 `name`、`value`、`unit` 與 `calibration`（`calibrated`、`uncalibrated`、`structural_na`、`under_validation`）；
  - `hashes`：場景、動作、frame 序列。
- **套件報告 `junction-bench-report-v1`：**
  - 每個模板、每個指標的平均與信賴區間；
  - NFS；
  - 決定性稽核結果；
  - 三個版本軸；
  - 校準狀態總表：哪些指標尚未校準，以及卡在哪個 G 目標。
- **呈現：** 在 Studio 的「實驗」分頁顯示，也可以匯出靜態 HTML。排行榜先做成本機版（Q4）。

## 7. 輕量與長距離

### 7.1 架構
- 自車所在的區段永遠是微觀：窗口涵蓋自車後方 k 塊、前方 m 塊。
- 窗口外用中觀 FIFO 區段（`MesoNetwork`）。
- G12 之後，遠端路網改用巨觀 CTM，與中觀交接。
- 窗口隨自車跨塊移動，沿用既有的 `window_shift` 重建規則：跨接縫或交接中的車，會讓窗口保留原位並在之後重試。
- **觀測完整性規則：** `radius_m` 必須落在微觀窗口邊界之內，否則 reset 時拒絕。中觀區段沒有個別車輛，自車在那裡看不到東西，所以不能讓觀測半徑伸進中觀區。
- **自車永不降到中觀。** 窗口移動若會讓自車落到窗口外，就延後移動，並記錄事件。

### 7.2 要建的東西（都要改 `research/exploration-corridor.mjs`，屬核心改動）
1. 自車直通：把 `speed_caps`、`lane_change_requests`、`physics` 轉給內層微觀世界。
2. 跟著自車移動的窗口。
3. 在自車前方自動延伸。
4. 執行時長不再於 reset 時固定，改由路線長度或 `time_limit` 結束。
5. 卸載自車後方的區塊。超過 256 塊（約 102.4 km [derived]）就需要這一步（Q3）。
6. 校準中觀參數，降低 −6.6% 的偏差。
7. 之後接 CTM（G12）。

### 7.3 目標（提案，量測後定案）
| # | 目標 | 依據 |
| --- | --- | --- |
| T1 | 單一 CPU 核心、自車在迴圈內時，混合模式的實時倍率 ≥ 50 倍 | 調查報告 E3 的提案 |
| T2 | 對照全微觀：自車旅行時間誤差 ≤ 5%，偵測器流量誤差 ≤ 10% | 同上。現有 −6.6% 的偏差已不符 T2 前半 |
| T3 | 同主機、同建置下，三次重跑逐位元一致 | C5 |
| T4 | 100 km 連續自車行駛，模擬時長 ≥ 2 h，守恆檢查零違反 | E3 情境 |
| T5 | 卸載上線後，峰值 RSS 不隨里程成長 | 長距離可行性 |
| T6 | 批次訓練的每核心 steps/s | **不先設值**，等 M1 與 M5 量完再定 |

**量測狀態（P2，2026-11-27 至 12-01，單一主機：AMD Ryzen 9 9950X、Linux 7.0.0-30、Node v24.22.3；目標本身不改，結果見 `docs/superpowers/research/2026-11-27-av-port-p2-results/results.md`）：**

| # | 狀態 |
| --- | --- |
| T1 | 通過（依賴待簽核的 C-152、C-154；B-RULE：JS 即時倍數 95% 信賴下限 10 km 1,336.5、100 km 2,677.3；B-CAP：981.2、1,428.4） |
| T2 | 未通過。T2a（自車誤差）在 10 組都成立，最大 0.54%；T2b（偵測器 WAPE）在 10 組都不成立，但比較器讓混合臂在自己的自車到達時結束，R15 區間不完整，WAPE 為 null；只看兩臂都完整觀測的分箱，每組最大 22.2%–100%。只就卸載關、預載配置判定。比較器要修，還是修改 R15，待使用者決定 |
| T3 | 通過（依賴待簽核的 C-152、C-154；B-RULE 與 B-CAP；10 km 與 100 km；JS 與原生各三次新程序執行加一次重播） |
| T4 | 通過（依賴待簽核的 C-152、C-154；B-RULE，100 km 的 7 次執行，模擬 8,333.1 s，守恆違反 0）；B-CAP 未重判 |
| T5 | 未判定：結構界限成立、堆積斜率 +0.0051 MiB/km，但卸載關的對照斜率 +0.0271 MiB/km 低於檢定力所需的 0.1 |
| T6 | 提案每核心單一環境 L0 ≥ 5,041 steps/s，待使用者決定；M5 延到 P5 |

**100 km 判定的限制：** 在 `long-corridor/100km` 的 B-RULE 執行中，1,336 趟 F10 背景請求有 1,289 趟（96.5%）在到達自車前被卸載（B-CAP：1,560 趟中 1,466 趟，94.0%），整段 100 km 曾在自車前方的趟次只有 15 趟。所以這組 100 km 的判定量到的是第一個車隊之後幾乎空的窗口，不是壅塞路況下的速度結果。不改變任何判定。

### 7.4 量測計畫（P2 執行，結果用 `junction-result-v1` 保存）
- **M1：** 單一環境每步成本：L0 與 L1，JS 與原生核心，1 / 4 / 12 條走廊的負載，在本機 Linux 上重量。既有數字來自 Windows 的 i7。
- **M2：** 碰撞窗口內物理子步（10 / 5 / 2.5 ms，見 `docs/vehicle-deformation-validation.md`）的額外成本。
- **M3：** 介面本身的成本：stdio JSON 往返、觀測大小（bytes），對照同程序呼叫。
- **M4：** 混合模式長跑 10 km 與 100 km，自車在迴圈內，量：
  - 實時倍率、p95；
  - RSS 隨時間的變化；
  - 守恆；
  - 雜湊。
- **M5：** 批次吞吐：worker 數從 1 到 32（本機 32 核），畫擴展曲線。

## 8. 橋接

### 8.1 B1：SUMO 自車橋（主要對照）
- 用 SUMO 後端提供同一套 `junction-av-v1` 訊息，經 Node 寫的 TraCI 用戶端 `cosim/traci.mjs`，SUMO 1.28.0，不需要 Python。
- 自車：
  - L0 對應 `setSpeed` 與 `changeLane`；
  - L1 對應 `setAcceleration`，加上 `changeSublane` 或 `moveToXY`（[Change Vehicle State](https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html)）。
- 觀測用 context subscription（[TraCI](https://sumo.dlr.de/docs/TraCI/index.html)）。
- 需要的設定：
  - 同一份 netconvert 路網：A05 已有，平均車道偏移 0.13 m（`cosim/README.md`）。
  - 車型尺寸取核心的 footprint：汽車 4.5 × 1.85 m、機車 1.9 × 0.7 m。
  - 開 `--lateral-resolution`，讓機車用 sublane（[SublaneModel](https://sumo.dlr.de/docs/Simulation/SublaneModel.html)）。
  - 評測時 `--collision.action` 改 `warn` 或 `none`，不用預設的 teleport（[Safety](https://sumo.dlr.de/docs/Simulation/Safety.html)）。
- 已知差異，要在每份對照報告裡註明：
  - 區內時間核心約為 SUMO 的 4 倍，主因是合成號誌。
  - 約 14% 的交接被略過，多半因核心的選址路網沒有換道區（`cosim/README.md`）。
  - SUMO MESO 不支援 sublane（[Meso](https://sumo.dlr.de/docs/Simulation/Meso.html)）。
  - SUMO 的 Safety 文件只描述碰撞判定（淨距低於 minGap）與處置選項，沒有描述碰撞物理（[Safety](https://sumo.dlr.de/docs/Simulation/Safety.html)）。所以嚴重度指標在 SUMO 端標 `structural_na`。
- 批次模式：libsumo 不能接多個用戶端（[Libsumo](https://sumo.dlr.de/docs/Libsumo.html)），所以每個 worker 各開一個 SUMO 程序。

### 8.2 B2：CARLA 橋（條件式，Q5）
兩種模式：
- (i) Junction 當 CARLA 的背景車流來源。做法比照 `run_synchronization.py` 的 SUMO 模式（[adv_sumo](https://carla.readthedocs.io/en/latest/adv_sumo/)）：Junction 代理每步以姿態寫入 CARLA，CARLA 的自車以 `physics.moving` 回送 Junction。
- (ii) Leaderboard 代理轉接器：把既有的 `setup / sensors / run_step` 代理包成 `junction-av-v1` 用戶端（[get started](https://leaderboard.carla.org/get_started_v2_0/)）。

前置條件：
- OpenDRIVE 匯入器要支援 `spiral`、`paramPoly3`，以及原生 junction 連接與橫坡。這些目前都沒有（`docs/map-import.md`；在 `research/import-opendrive.mjs` 搜尋這兩種幾何沒有結果）。屬核心改動。
- 目標版本 CARLA 0.9.15（UE4）。0.10.0 停用了 SUMO 共模擬與 OpenDRIVE 匯入（[release](https://carla.org/2024/12/19/release-0.10.0)）；之後的 UE5 版本沒有查。
- 一台 GPU 主機。
- 機車藍圖：0.9.x 目錄有 4 種（[catalogue](https://carla.readthedocs.io/en/latest/catalogue_vehicles/)）；Traffic Manager 是否驅動機車，查不到。

未決的設計點：自車在 CARLA 碰撞時，撞擊物理該由哪一邊負責。動工前另寫設計。

### 8.3 B3：日誌場景匯入（P6）
- 把 nuPlan DB 與 WOMD 場景轉成 Junction manifest：初始狀態用 `ReplayWorld` 載入，之後交給 Junction 的反應式代理。
- 目的：同一個規劃器在相同場景上比較兩邊的排名。
- 授權：兩份資料都是非商業授權（[nuPlan LICENSE](https://motional-nuplan.s3-ap-northeast-1.amazonaws.com/LICENSE)、[WOD](https://github.com/waymo-research/waymo-open-dataset)），所以 B3 只能用於研究。
- WOMD 沒有機車類別（[scenario.proto](https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/protos/scenario.proto)），匯入後機車無法還原。

## 9. 差異化主張

### 9.1 定位
**純 CPU、可無頭、逐位元可重現、物件層級的閉環基準**，以台灣式混合車流為主，特色有三：
- 碰撞有嚴重度，也有事故後果；
- 機車是有反應的一等代理；
- 以微觀加中觀支援長走廊。

同類比較對象是 nuPlan、NAVSIM、Waymax、highway-env、MetaDrive 這類物件層級的規劃基準，**不是** CARLA 那種感測器端到端模擬。

### 9.2 主張、證明實驗與狀態
狀態分三種：**現在可證**、**需建置 Pn**（要等路線圖某階段）、**卡在 Gx**（要等某個真實性目標）。

| # | 主張 | 競品的不足（附來源） | 證明實驗與通過條件 | 狀態 |
| --- | --- | --- | --- | --- |
| C1 | 機車是有反應的一等代理：同車道鑽車、側向偏移、待轉區、並排起步 | nuPlan 沒有機車類別（[types](https://github.com/motional/nuplan-devkit/blob/master/nuplan/common/actor_state/tracked_objects_types.py)），反應式模式下的 VRU 是重播的（[IDM cfg](https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/script/config/simulation/observation/idm_agents_observation.yaml)）。WOMD 沒有機車類別（[proto](https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/protos/scenario.proto)）；Waymo 標註規範把機車歸為 vehicle（[spec](https://github.com/waymo-research/waymo-open-dataset/blob/master/docs/labeling_specifications.md)），套用到 WOMD 是推論。SMARTS 預設關掉 sublane（[source](https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/sumo_traffic_simulation.py)）。SUMO 有 sublane（[doc](https://sumo.dlr.de/docs/Simulation/SublaneModel.html)），但沒有文件化的鑽車模型；約四次搜尋未找到，不代表沒有 | **E1**。三組：Junction 完整版；「nuPlan 式」（機車換成車，或改為不反應的重播）；SUMO SL2015。用 6 到 8 個規劃器、每組 ≥ 20 個種子。通過條件（事先登錄）：至少一對規劃器的分數差在兩組間變號，且兩邊的 95% CI 都不含 0；**或**兩組間 Kendall τ < 0.6，且 bootstrap CI 不含 1。真實性一半：在留出的 AMIT 片段上，Junction 的側向位置分布距離比 SUMO 小，CI 不重疊 | 排名一半：**需建置 P3 與 P4**（在 L1 以 NFS 排名；要 B1 與 7 個 L1 規劃器）。真實性一半：**卡在 G4** |
| C2 | 碰撞有嚴重度（Δv、壓潰、能量、故障、騎士結果），不只是一個旗標 | 調查過的系統都只判斷幾何重疊：nuPlan（[metrics](https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)）、Waymax（[arXiv](https://arxiv.org/html/2310.08710)）、GPUDrive（[config](https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/config.py)）、highway-env（[objects.py](https://github.com/Farama-Foundation/HighwayEnv/blob/main/highway_env/vehicle/objects.py)）。開放工作中，只有一篇用閉式 Δv（e = 0.1；[arXiv 2606.19370](https://arxiv.org/pdf/2606.19370)，內文未再查核）。Waymo 的 p(MAIS3+) 用在專有模擬（[arXiv 2212.08148](https://arxiv.org/pdf/2212.08148)） | **E2 驗證一半**：事先定好 Δv 與殘餘壓潰的容差，跑 ≥ 10 個公開撞擊試驗（含質量不等）。通過條件：誤差在容差內，且小於閉式 Δv 基準 | 量測管線現在已有（impact ledger）；做為自車指標需建置 P3。數值要驗證，**卡在 G8、G9**（汽機車另需 G6） |
| C3 | 碰撞會改變之後的交通：事故車占道、排隊、次撞、清障拖吊 | GPUDrive 預設移除碰撞的代理（[config](https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/config.py)）；SUMO 預設 teleport（[Safety](https://sumo.dlr.de/docs/Simulation/Safety.html)）；調查過的基準都沒有模擬事故對其餘車流的影響 | **E2 基準一半**：取 NFS 碰撞率統計上相同的策略對。通過條件：至少一對在嚴重度或事故後延誤上有顯著差異 | 機制現在已有（2 / 5 / 7 車連環撞）；自車版需建置 P3；恢復時間的真實性**卡在 G10** |
| C4 | 無頭長走廊、高實時倍率：自車周圍微觀，其餘中觀 | 已知最長的評測路線是 Leaderboard 2.0，平均 8.67 / 12.39 km（[arXiv 2412.09602](https://arxiv.org/html/2412.09602v2)，論文數字，非官方）。nuPlan 15 s（[competition](https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md)）；NAVSIM 4 s（[agents](https://github.com/autonomousvision/navsim/blob/main/docs/agents.md)）；GPUDrive 91 步（[consts](https://github.com/Emerge-Lab/gpudrive/blob/main/src/consts.hpp)）；highway-env 預設 40 s（[highway](https://highway-env.farama.org/environments/highway/)）；Bench2Drive 每條約 150 m（[arXiv](https://arxiv.org/html/2406.03877)）。**例外：** PufferDrive 宣稱能在大型 CARLA 地圖上無限期地抵達目標（[post](https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html)） | **E3**：100 km 程序走廊加 10 km 都市走廊，自車全程。對照組：全微觀；SUMO micro 與 MESO；MetaDrive / highway-env 的長路段；CARLA 0.9.15 no-render。通過條件：T1 到 T3；實時倍率高於 CARLA no-render 與 MetaDrive。SUMO MESO 很可能更快（「up to 100 times faster」，[Meso](https://sumo.dlr.de/docs/Simulation/Meso.html)），對 SUMO 的主張只限「在自車、機車與碰撞物理都在迴圈內的條件下，成本相當」 | 內部量測需建置 P2（超過 102.4 km 還要卸載，見 Q3）；對照組需建置 P4 |
| C5 | 逐位元可重現：任何一次執行都能由 `actions.jsonl` 重建，JS 與 C++ 雜湊相同 | CARLA 的 Traffic Manager 只有在同步模式並設定種子時才是決定性的（[TM](https://carla.readthedocs.io/en/latest/adv_traffic_manager/)）。nuPlan、Waymax 的決定性，在讀過的來源中沒有提到；這不代表它們不是決定性的 | **E4**：套件每個場景跑 3 次，再跑 JS/C++ 兩種後端，比對完整 JSONL 雜湊。對 CARLA（同步、固定種子）與 SUMO 的對應場景做同樣稽核。通過條件：同主機、同建置下全部一致 | **E4 在 v0 套件上通過**（P1，2026-11-24，同一主機、同一建置）：10 個場景在第一個 test 種子用 B-CAP，JS 重跑 3 次、C++ 1 次、由 `actions.jsonl` 重播 1 次，10/10 雜湊一致，C++ 等於 JS（`source_sha256` 42e22609…、native core 73b6318d…；`port/audit.mjs`、`port/README.md`）。CARLA、SUMO 對應場景的稽核尚未做 |
| C6 | 以台灣無人機與 VD 資料校準，並在留出日期驗證 | nuPlan 是真實日誌，但反應式模式下只有車輛改用 IDM（[IDM cfg](https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/script/config/simulation/observation/idm_agents_observation.yaml)）。Waymax 的反應式代理是沿日誌路徑的 IDM（[arXiv 2310.08710](https://arxiv.org/html/2310.08710)；這是調查轉述，不是原文引用）。沒有找到用在地混合車流校準代理的平台；沒找到不代表沒有 | **E6**：用安坑校準日與留出日、AMIT 依場址切分。Junction 與 SUMO（Krauss + SL2015）用相同的最佳化預算校準。通過條件：留出資料達 G4 門檻（車速 MAE ≤ 5 km/h、場址 15%），且勝過校準後的 SUMO | **卡在 G4**。今天沒有通過（安坑 45–46 對 75–77 veh/min；MAE 12.14 km/h），通過前**不得宣傳** |
| C7 | 極輕量：純 CPU，不需 GPU 或遊戲引擎 | CARLA 建議 2070、8 GB VRAM（[quickstart](https://carla.readthedocs.io/en/latest/start_quickstart/)），UE5 版建議 16 GB 以上（[GitHub](https://github.com/carla-simulator/carla)）。GPUDrive 需要 CUDA 12.2–12.4（[GitHub](https://github.com/Emerge-Lab/gpudrive)）。**但** TerraZero 也在 CPU 上跑模擬，宣稱 1.3M agent-steps/s（[arXiv 2607.13028](https://arxiv.org/abs/2607.13028)，只讀了摘要）。所以光是「純 CPU」並不獨特，獨特的是「純 CPU，同時有物理與機車」 | 足跡：已量到 RSS 75–195 MiB（沒有自車，Windows）。速度需要 M1、M4、E3 | 足跡**已在 P1 用自車情境重量**（2026-11-24，單一主機 AMD Ryzen 9 9950X、Linux、Node v24.22.3，`port/audit.mjs`）：v0 十個場景、B-CAP、每場景 5 次，峰值 RSS 93.9–152.1 MiB（含 Node 執行環境，回合前基線約 91–92 MiB），JS 核心每步 p50 0.05–0.26 ms、即時倍數 327–1430（C++ 核心 p50 0.07–0.34 ms、275–1226）；v0 回合只有 127–817 步。速度需建置 P2、P4 |
| C8 | 車輛參數來自有出處的參數庫，依在地車隊設定 | highway-env 固定 5.0 × 2.0 m（[kinematics.py](https://github.com/Farama-Foundation/HighwayEnv/blob/main/highway_env/vehicle/kinematics.py)）；GPUDrive 把車身縮成 0.7 倍（[consts](https://github.com/Emerge-Lab/gpudrive/blob/main/src/consts.hpp)）；SUMO 預設汽車 5.0 × 1.8 m、機車 2.2 × 0.9 m（[defaults](https://sumo.dlr.de/docs/Vehicle_Type_Parameter_Defaults.html)） | **E5**：三組：參數庫加台灣車種組成；SUMO 預設尺寸；單一通用轎車。通過條件：第一組最接近留出的現地資料，CI 不重疊；且至少一個規劃器的分數變化超出 CI。否則只算出處功能，不算真實性主張。G7 仍 `unavailable` 的欄位要列在結果裡 | 出處**現在可證**；效果需建置 P3、P4，並等 G1 完成；現地比較**卡在 G4** |

「同一個介面支援戰術層與控制層，並記錄護盾接管」是建置項目，不是競品主張。

### 9.3 競品較強之處（產品文件要照實寫）
- **感測器與感知。** CARLA 可渲染相機、光達、雷達（[sensors](https://carla.readthedocs.io/en/latest/ref_sensors/)）。Bench2Drive 評的是感測器到控制的整條堆疊（[arXiv](https://arxiv.org/abs/2406.03877)）。NAVSIM v2 用 3D Gaussian Splatting 合成視角（[arXiv 2506.04218](https://arxiv.org/abs/2506.04218)）。Junction 只有射線光達與雷達，沒有相機。
- **真實日誌的廣度。** nuPlan 有 4 座城市 1282 h（[arXiv 2403.04133](https://arxiv.org/html/2403.04133v1)；原始論文寫 1500 h，devkit 寫 1,300 h 以上，三個數字不一致）；WOMD 超過 100k 個片段（[arXiv 2310.08710](https://arxiv.org/html/2310.08710)）。Junction 的實測只有少數台灣場址，而且 G4 未過。
- **社群與可比性。** nuPlan、NAVSIM、WOSAC 是規劃論文的參考指標。NAVSIM 2024 挑戰賽有 143 隊、463 次提交（[arXiv 2406.15349](https://arxiv.org/html/2406.15349)）。我們的分數是新的，還沒有人驗證過。
- **GPU 批次的訓練吞吐。**
  - GPUDrive：「over a million simulation steps per second」，指模擬器本身（[arXiv 2408.01584](https://arxiv.org/html/2408.01584)）。
  - PufferDrive：RTX 4080 上「train agents at 300,000 steps per second」，指訓練吞吐（[post](https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html)）。
  - Waymax：V100、batch 1 時，Step 0.75 ms（[arXiv 2310.08710](https://arxiv.org/html/2310.08710)，論文 Table 2；調查標記「引用前要對照 PDF 再查一次」）。
  - 這些數字計的東西各不相同，彼此不能直接比。Junction 沒有批次模式，也沒有原生核心的量測。
- **學習式反應代理。** WOSAC（[arXiv 2305.12032](https://arxiv.org/html/2305.12032)）、InterSim（[arXiv 2210.14413](https://arxiv.org/abs/2210.14413)）。Junction 的背景車是規則式。
- **大型路網與中觀、巨觀的成熟度。** SUMO 在單車道約 700k 車次更新/s、複雜格網約 80k（[FAQ](https://sumo.dlr.de/docs/FAQ.html)），也有 MESO。Junction 的中觀是合成參數的 FIFO，沒有 CTM。
- **場景標準。** ScenarioRunner 支援部分 OpenSCENARIO 1.0（[support](https://scenario-runner.readthedocs.io/en/latest/openscenario_support/)）。Junction 用自己的 manifest。
- **Python 生態。** highway-env（[GitHub](https://github.com/Farama-Foundation/HighwayEnv)）、MetaDrive（[GitHub](https://github.com/metadriverse/metadrive)）、GPUDrive（[env README](https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/README.md)）都有 Gymnasium 或 Gymnasium 風格的環境。Junction 目前只有 Node。

## 10. 分階段路線圖

大小是粗估：XS 幾天內，S 約 1–2 週，M 約 2–4 週，L 約 1–2 個月，XL 超過 2 個月。只有 S 的估計來自調查報告（P1 的 L0 切片）；M、L、XL 的時間換算是 Claude 自己的粗估，沒有量測依據。每個階段都能單獨交付。

| 階段 | 內容 | 大小 | 依賴 | 交付後可以測／訓練什麼 | 推進的主張 | 完成條件 |
| --- | --- | --- | --- | --- | --- | --- |
| **P0 核准與前置** | 核准本文；回答 Q1–Q7；調查報告存入 repo；更新 G14 狀態與 `COORDINATION.md` 的所有權 | XS | 使用者 | — | — | 問題都有答案 |
| **P1 L0 介面＋v0 套件＋決定性稽核** | 先做場景轉同步的技術驗證（§6.1）；`port/server.mjs`、協定 1.0（stdio）、`junction_gym` 單一環境、L0 動作、有種子的需求產生器、約 10 個場景轉成同步形式、L0 指標面板、`junction-bench-report-v1`、E4 稽核、在自車情境重量足跡 | S | 不改核心（若場景轉換需要改 `research/`，走 Q1 決定的流程） | 戰術層策略：選速度、選換道時機；量效率、互動、對他車的影響。**不測安全** | C5（E4）、C7 足跡 | 10 個場景 × 3 次重跑雜湊一致；B-RULE、B-CV、B-CAP 都產出含 CI 的報告 |
| **P2 量測＋混合世界自車直通** | M1–M4；§7.2 的 1–4 項（直通、跟車窗口、自動延伸、開放時長）；第 5 項卸載依 Q3 決定 | S + M（卸載另加 M） | 改核心（`research/exploration-corridor.mjs`），Q1 | L0 長距離 10 / 100 km；含自車的實時倍率 | C4 內部量測（T1–T5）；據此訂 T6 | M4 的結果寫入；T1–T3 判定通過或未通過，並記錄 |
| **P3 L1 自車物理＋接觸仲裁** | 先做仲裁的技術驗證（§5.6 的未知）；自車 `VehicleBody`（參數庫的轎車型號）；第 0 步由規則入場；自車對核心車的預查器，加上拒絕後重送（核心要提供結構化的拒絕原因）；介面自行做路線投影與進度追蹤（§5.3）；B-CV、B-IDM、B-MOBIL；護盾 off/log/enforce；`aftermath`；套件擴到約 30 個（含 F9、F10）；NFS；Junction 指標（Δv 標 `uncalibrated`） | L | 改核心（`physics/`、`research/`），Q1；G1 完成（自車參數有出處） | 控制層策略，含會撞車的情境；量安全、嚴重度、事故後果 | C2 管線、C3（E2 基準一半）、C8 前置 | 自車碰撞時沒有整步拒絕的漏網情況；所有 F9 場景重跑一致 |
| **P4 SUMO 橋＋第一批對照實驗** | B1；補齊 B-PDM 與 B-RL-ext，湊成 7 個 L1 規劃器；事先登錄後跑 E1（排名一半）、E2（基準一半）、E3（SUMO 組，可加 CARLA no-render 組）、E5 | M | P3（E1、E5 在 L1 以 NFS 排名）；E3 的 L0 長距離組只需要 P2 | 同一策略在 Junction 與 SUMO 上跑 | C1 排名、C4 對照、C8 效果 | 結果報告附事先登錄的雜湊；不論通過與否都發布 |
| **P5 CPU 批次訓練模式** | VectorEnv、共享記憶體、訓練設定檔、自動重設、課程與領域隨機化；`train` 與 `test-unseen` 分割；在 Junction 訓練 B-RL-jct；遷移測試（highway-env → Junction，以及反向） | L | M1 / M5 的數字（P2）；L1 訓練需要 P3 | **訓練**：在台灣混合車流與長走廊上做 RL 與模仿學習 | C7 在訓練規模下的表現 | 吞吐曲線寫入；B-RL-jct 在 `test-unseen` 上有含 CI 的成績 |
| **P6 L2 軌跡＋日誌匯入** | L2 介面、LQR / pure pursuit 追蹤器、nuPlan 格式輸出與類別對照；B3 轉換器（只供研究） | M + L | P3；授權（Q2） | nuPlan / NAVSIM 類規劃器不用改就能接上；同場景比較兩邊排名 | 分數的外部可信度 | PDM-Closed 重新實作在 L2 跑完套件 |
| **P7 CARLA 橋（條件式）** | B2 兩種模式 | L–XL | Q5 的答案為「需要」；OpenDRIVE `spiral` / `paramPoly3`（改核心）；CARLA 0.9.15；GPU 主機 | 感測器堆疊面對 Junction 的機車與事故 | C1 延伸到感測器代理 | 一條 Town 路線雙向同步跑完，守恆檢查零違反 |
| **P8 高速公路族群＋巨觀 CTM** | 完整的 F11；CTM 與中觀交接，加入 E3 | L | G12；G4（高速公路的流量校準） | 高速公路長距離評測；可以寫「微觀／中觀／巨觀」 | C4 延伸 | CTM 與微觀交接處的守恆零違反；G12 的驗收 |

**平行的真實性關卡**（決定哪些主張何時能宣傳）：
- G4：C1 真實性一半、C6、C8 現地比較、`holdout-site` 分割。
- G6、G8、G9：C2 的數值。
- G10：C3 的恢復時間。
- G7：C8 要列出的 `unavailable` 欄位。
- G12：P8。
- E6 在 G4 通過後執行；E2 的驗證一半在 G9 完成後執行。

在這些關卡通過前，基準輸出一律帶 `uncalibrated` 或 `under_validation` 標記。

**順序理由：**
- P1 最便宜，而且立刻能證明最有把握的 C5。
- P2 先量測，才知道 T1 與 T6 實際可達到哪裡，避免 P5 憑空設目標。
- P3 是第一個自車真的會撞車的階段。C2、C3 的自車版都靠它。
- P4 的 SUMO 對照最便宜，因為共模擬已經存在；也是 E1、E3 的主要對照組。
- P6 和 P7 讓外界可以比較，但不是證明我們獨特之處所必需。
- 與調查報告的建議順序不同：報告把 nuPlan 相容分數放在第一階段。本文把 NFS 延到 P3，因為 L0 的自車由核心保證安全，NFS 的安全項在 L0 恆為通過，算出來沒有意義（§5.5）。

## 11. 風險
- **接觸仲裁漏判：** 自車可能穿過車流，或整步一再被拒絕。在 P3 的完成條件通過前，所有碰撞指標都不可信。
- **瞬時衝量的限制：** 它重現不了 93–116 ms 的碰撞脈衝（G8）。G8、G9 完成前，嚴重度只能當排名訊號，不能當絕對值。
- **中觀偏差 −6.6%，中觀參數是合成值。** 可能讓 T2 無法通過。若通過不了，長距離的成績只能報告為「混合模式，偏差如 M4 所列」。
- **L0 範圍窄：** 外界可能誤以為 L0 能評安全。報告要把 `structural_na` 標清楚。
- **分數會隨 G1、G4 改變：** 靠三個版本軸隔開，不同軸的成績不混用。
- **授權未定**（`README.md` 只寫「規劃公開原始碼供非商業學術研究」）：會影響外部使用與 B3。
- **CARLA 版本變動頻繁：** UE5 版移除了不少功能；P7 鎖定 0.9.15。

## 12. 使用者的決定（2026-11-24）

- **Q1 核心改動：** Claude 延續子專案 2 的暫管，自行修改 `research/`、`physics/`，並記在 `COORDINATION.md`。
- **Q3 距離：** 不設上限。P2 要加區塊卸載與開放時長，大小加一個 M。
- **Q5 感測器堆疊：** 需要，但放在最後。保留 P7（CARLA 0.9.15 橋接）與它需要的 OpenDRIVE 幾何工作。
- **Q7 第一批策略層級：** 控制層（加速度＋轉向）。順序維持 P1 → P2 → P3，P3 緊接在 P2 之後。

暫緩、先採預設（使用者可推翻）：
- **Q2 授權：** 接近對外釋出時再定。
- **Q4 排行榜：** 先做本機基準與公開種子，不做託管排行榜。
- **Q6 訓練規模：** P2 量測速度之後再定 P5 是否需要 GPU 交通核心。
