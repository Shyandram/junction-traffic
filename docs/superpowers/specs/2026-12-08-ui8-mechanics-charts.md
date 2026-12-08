# UI-8 設計備忘：力學與感測專用圖

日期：2026-12-08。狀態：設計定稿，隨後實作。分支 `ui8`（從 `v08` b96a1e35 開）。

上位規格：`docs/superpowers/specs/2026-12-07-ui-track-design.md` 第 7.2 節 UI-8（約 462 行）與第 3.3 節（約 219 行）。該規格刻意把驗收留空，等物理與人體進 C++（v0.6、v0.7）之後再定。現在兩者都完成了，所以這份備忘逐張圖寫明：讀核心哪個輸出欄位、欄位今天有沒有、驗收怎麼測。

## 0. 規則（來自任務與使用者的既有決定）

- 只讀 C++ 核心已經寫進重播的欄位。**不改 `native/core/`，不用 JS 假造資料。** 核心沒有輸出的量，圖就標「目前沒有，需要核心新增輸出 X」，並在介面上變灰、寫出原因。
- 「推導」要誠實標出：只有一種推導被允許，就是用核心輸出的**相鄰兩格重播**做差分（例如速度對時間求減速度）。推導出的圖在圖下方寫明「由相鄰兩格的速度差算出，時間解析度 = 重播格距」。
- 介面語言繁體中文、白話、每條軸有單位；缺資料時顯示說明文字，不留空白框；不用 `alert` 與 `confirm`；不能用的項目變灰並寫原因（UI-9 慣例）。
- 圖表一律手寫 SVG，不引入圖表套件（沿用 `studio/js/ui/experiment-plot.js`、`experiment-timeseries.js` 的 `esc`、`niceTicks`、`formatNumber` 與調色盤）。

## 1. 資料從哪裡來

工作室開啟的重播（`studio/js/sources/replay.js` 的 `ReplaySource`）每一格是一行 `{"type":"frame","observation":{…},"events":[…]}`。下列欄位都已在我實際跑過的 C++ 重播裡看到（碰撞用 `research/v07/key-case-pedestrian.mjs`、`key-case-motorcycle.mjs` 的套件，雷雨用 `research/corridor-radar-rain-experiment.mjs`，局部霧用 `research/corridor-sensor-continuity.mjs`）。

### 1.1 碰撞事件（`contact`）

| 欄位 | 寫出處 | 說明 |
| --- | --- | --- |
| `agent_ids`、`kind`、`tick`、`position_m`、`normal_xy` | `native/core/world/stream.cpp:1681-1700`；事件由 `native/core/world/crash_physics.cpp:343-371` 產生 | 誰撞誰、型式（`rear_end` `head_on` `side` `pedestrian` `object`）、位置 |
| `contact_time_ns` | `stream.cpp:1700`；`crash_physics.cpp:358` | 格內的接觸時刻（模擬時間，ns） |
| `relative_speed_mps`、`closing_speed_mps` | `stream.cpp:1701-1704`；`crash_physics.cpp:359-360` | 相對速度、沿法線的接近速度 |
| `normal_impulse_ns`、`dissipated_energy_j` | `stream.cpp:1705-1713` | 衝量、吸收的能量 |
| `severity` | `stream.cpp:1714-1717` | `touch` `minor` `moderate` `severe` `critical` |
| `damage[0..1].{zone,crush_m,energy_j,delta_v_mps,disabled,newly_disabled}` | `stream.cpp:1720-1737` | 兩方各自的凹陷、能量、**速度變化 Δv（核心算的）** |

### 1.2 每格的車輛與人員狀態（`observation.agents[]`）

| 欄位 | 寫出處 | 說明 |
| --- | --- | --- |
| `position_m`、`velocity_mps`、`yaw_rate_rad_s`、`physics_state` | `stream.cpp:1280-1286`（有物理的主體）；行人與騎士另在 `stream.cpp:1312-1314` | 每格位置與速度；**沒有加速度欄位**（`applied_actions[].acceleration_mps2`，`stream.cpp:1770` 起（`build_applied_actions`），是交通層的指令，不是物理結果） |
| `damage.{front,rear,left,right,crush_m,disabled,severity,max_delta_v_mps}` | `stream.cpp:1287-1301` | 累積損壞 |
| `observation.ragdolls[]`：`peak_speed_mps`、`contact_time_s`、`miss`、`points_m`（5 個關節點，腳到頭） | `native/core/world/crash_physics.cpp:76-100`（`write_crash_rows`）；呼叫於 `stream.cpp:1379` | 被撞行人的人體模型 |
| `observation.riders[]`：`outcome`、`phase`（`attached` `airborne` `sliding` `rest`）、`position_m`、`velocity_mps`、`airtime_s` | `crash_physics.cpp:102-124` | 離車騎士 |
| 事件 `rider_outcome`（只有 `agent_id`、`outcome`、`position_m`） | `crash_physics.cpp:519-527` | 騎士結果：`stayed` `fell_with_bike` `thrown_over` `thrown_aside` |
| 事件 `pedestrian_physics_settled` | `crash_physics.cpp:498` | 行人停穩 |

### 1.3 感測與天氣

| 欄位 | 寫出處 | 說明 |
| --- | --- | --- |
| `observation.range_measurements[]`：`sensor_id`、`type`（`radar`／`lidar`）、`tick`、`status`、`pose.position_m`、`detections[]`（雷達）或 `points[]`（光達） | `native/core/world/stream.cpp:995-1038`（`add_perception`，呼叫於 `stream.cpp:1189`） | 每次掃描一列 |
| 每個回波：`range_m`、`return_kind`（`hard_target` `rain_clutter` `fog_backscatter`）、雷達另有 `rain_attenuation_db`、`detection_margin_db` | `stream.cpp:1022-1036` | `return_kind` 缺席視為真實目標；雨雜波與霧後向散射**不是目標** |
| `observation.weather.volumes[]`：`min_m`、`max_m`、`tick`、`until_tick`、`optical_extinction_per_m`、`rain_mm_h`、`shelter_from_ambient`；`weather.ambient.{condition,rain_mm_h}` | `stream.cpp:1125-1157` | 局部氣象區與全域天氣 |
| 場景訊息 `range_sensors.sensors[]`：`id`、`type`、`range_m`（額定偵測距離）、`position_m`（固定式） | `stream.cpp:1854-1856`；核心讀取 `native/core/world/scenario.cpp:582` | 感測器設定 |
| 感測器所在處的雨量規則：局部氣象區內取最大雨量，被「遮蔽」的地點不吃全域雨量 | `native/core/world/perception.cpp:90-98`（`rain_at`） | 前端只照這條規則對「感測器位置」判斷，不自創 |

## 2. 四張圖

### 圖 1　單次碰撞的減速度與位移曲線　**可做**

- **讀取**：1.1 的 `contact`（挑哪一次、兩方是誰、接觸時刻、核心算的 Δv 與凹陷）＋ 1.2 的 `agents[].velocity_mps`、`position_m`（接觸前 1 s 到後 3 s，每格一點）。
- **欄位今天有嗎**：有。但**核心沒有直接輸出加速度**，所以減速度是用相鄰兩格的 `|velocity_mps|` 差分算出（減速為正，畫在兩格中點）。圖下方標明「時間解析度 = 重播格距」（此專案常見 0.1 s，單一次撞擊的尖峰會被攤平在一格內，所以圖上同時列出核心自己記的 Δv 與接觸時刻，不拿差分值當峰值衝擊）。位移 = 與接觸那一格位置的直線距離（接觸前不畫）。
- **介面**：下拉選「第幾次碰撞（型式、雙方、時間）」；三個小圖：速度（km/h）、減速度（m/s²）、位移（m），兩個參與者兩條線；右側一張表「核心記錄的撞擊量」：接近速度、相對速度、雙方 Δv、凹陷、吸收能量、嚴重度。
- **驗收**（`studio/js/ui/mechanics-data.test.mjs`、`mechanics-charts.test.mjs`）：
  1. 手算的合成重播（兩車、速度 10 → 4 m/s、格距 0.1 s）：減速度恰為 60 m/s²，位移恰為手算值，窗口邊界與缺格（某格沒有該車）不補零、斷線。
  2. `contact` 清單：同一格兩次接觸分別列出；沒有 `contact` 的重播回傳空清單，介面顯示「這份重播沒有碰撞」。
  3. 圖 SVG：軸標題含單位；空資料時是說明文字，不是空圖。
  4. 有 C++ 核心時（`JUNCTION_CORE_CLI`）的真核心測試：行人 40 km/h 的 key case，抽出的接觸時速度落差為正、核心 Δv 被讀到；沒有核心時略過。
  5. 瀏覽器：`studio/browser-smoke.mjs --case mechanics` 開碰撞場景，減速度圖出現並截圖。

### 圖 2　輪胎滑移　**目前沒有；需要核心新增輸出**

- **核心有算、沒寫出**：每輛車每個輪子的側偏角 `slip_angle_rad`、飽和度 `saturation`、是否打滑 `sliding`／鎖死 `locked`，由 `native/core/wheel.cpp:11-24` 計算，`native/core/world/crash_physics.cpp:408-409` 把前後軸的 9 個動態量複製進 `CrashState::dynamics`（`crash_physics.h:82`，註解寫著「tyre slip, steer, pitch and roll state」），但 `write_crash_rows` 與 `agents[]` 都沒有把它寫進重播（對重播檔實測：agent 列只有 `pitch_rad`、`roll_rad`、`yaw_rate_rad_s`，沒有任何滑移欄位）。JS 這邊的 `physics/native-vehicle.js:54-60` 讀得到同一批量，但那是舊的 JS 物理路徑，不是重播。
- **需要的核心輸出**：`agents[].wheels[]`（或至少前後軸各一個）的 `slip_angle_rad`、`saturation`、`sliding`、`locked`。
- **不做的替代品**：用速度向量與車頭方向算「車身側滑角」是另一個量，不是輪胎滑移，不拿來冒充。
- **介面**：圖 2 的卡片變灰，寫「核心還沒有輸出輪胎滑移（需要核心新增每個輪子的側偏角與滑移狀態）」，不畫圖。
- **驗收**：`mechanics-data.test.mjs` 的「不可用清單」測試：圖 2 的狀態是 `unavailable`，原因文字含「核心」；`mechanics-panel` 把它渲染成 `aria-disabled="true"` 加原因（瀏覽器案例同時檢查）。

### 圖 3　行人與騎士受撞量測　**部分可做**（核心沒有傷害指標）

- **核心有輸出的量（可做）**：
  - 撞擊時的接近速度：`contact.closing_speed_mps`（1.1），換成 km/h。
  - 人體峰值速度：`ragdolls[].peak_speed_mps`（1.2，整個過程的最大值，核心的累積值）。
  - 被撞後的速度曲線：`agents[].velocity_mps`（行人）或 `riders[].velocity_mps`（騎士），畫成速度（km/h）對撞擊後時間（s）。
  - 拋出距離、停穩時間：行人用接觸那一格與停穩那一格（`physics_state` 變 `settled`）的 `position_m`；騎士用 `rider_outcome.position_m` 到 `riders[].phase == "rest"` 的 `position_m`。這是用核心輸出的位置做差，不是核心直接報的拋出距離。
  - 騎士結果與滯空時間：`rider_outcome.outcome`、`riders[].airtime_s` 的最大值。
  - 車輛一方：`contact.damage[].delta_v_mps`、`severity`（此處的 `severity` 是**車輛損壞**嚴重度，不是人員傷害等級，介面分開寫）。
- **核心沒有的量（列為「目前沒有」）**：頭部傷害指標（HIC）、人員傷害等級（AIS）、各身體部位的撞擊速度與接觸點。人體模型內部有逐部位的接觸紀錄（`native/core/ragdoll.cpp:360`，每筆有 `part`、`closing`、`wrap`），但 `append_state(..., contacts = false)` 的列只含 37 個狀態值（`native/core/ragdoll.h:29` 的 `state_size = 37`；`crash_physics.cpp:444` 的 `kRagdollRow = 5 + 37`），逐部位接觸沒有進重播。需要的核心輸出：`ragdolls[].contacts[]`（部位、接近速度、時間），以及（若要傷害指標）頭部與胸部的加速度時間序列。**介面不出現任何「傷害等級」「死亡機率」字樣**，只寫「核心目前沒有輸出傷害指標」。
- **驗收**：
  1. 合成重播（手算）：接近速度 10 m/s → 36 km/h；拋出距離、停穩時間、滯空時間逐項吻合；沒有被撞者的重播回傳空清單。
  2. 騎士：`rider_outcome` 與 `riders[]` 配對（用 `source_vehicle_id`），`stayed`（沒有 `riders[]` 列）時顯示「留在車上，沒有離車」。
  3. 真核心測試（有 `JUNCTION_CORE_CLI` 時）：機車 ISO 組態 2 的 key case 讀到 `thrown_over` 與正的滯空時間。
  4. 不可用清單測試：HIC、AIS、逐部位撞擊速度各自為 `unavailable` 加原因。

### 圖 4　感測器偵測距離對天氣　**可做（推導限於格內挑最遠真實目標）**

- **讀取**：1.3 的 `range_measurements[]`（每次掃描最遠的真實目標回波距離 `range_m`；`return_kind` 為 `rain_clutter`、`fog_backscatter` 的不算目標）、`detection_margin_db`、`rain_attenuation_db`；天氣用 `weather.volumes[]` 與 `weather.ambient`，對**感測器位置**（`pose.position_m` 或場景裡固定式的 `position_m`）照 `perception.cpp:90-98` 的規則算雨量；局部霧用 `optical_extinction_per_m`（只算罩住感測器的氣象區，核心不輸出全域消光，所以介面寫「只含局部霧區」）。
- **欄位今天有嗎**：有，但核心**沒有直接輸出「偵測距離」**這個量：它只輸出每次掃描收到哪些回波。所以圖上叫「每次掃描看到的最遠真實目標距離」，沒看到目標的掃描畫在「沒看到目標」那一列（也可能只是目標不在視野，圖下方說明）。額定距離 `range_m` 畫成虛線。
- **介面**：兩張圖。(a) 對時間：每個感測器一條線，下方帶一條天氣帶（雨量 mm/h、局部霧 1/m）。(b) 對天氣：X 軸選「雨量（mm/h）」或「局部霧的光學衰減（1/m）」，Y 軸最遠真實目標距離（m），每次掃描一個點，每個感測器一色；再加一個切換「改看偵測餘裕（dB）」（雷達有 `detection_margin_db` 時才可選，否則該選項變灰並寫原因）。
- **驗收**：
  1. 合成重播（手算）：兩個感測器、三種回波（目標、雨雜波、霧散射），只有目標被算進最遠距離；雨量依「局部區取最大、遮蔽區不吃全域」手算吻合（含：感測器在遮蔽區內時為 0、區外時取全域值、區的 `tick` 到 `until_tick` 之外不算）。
  2. `status` 為 `mount_damaged`／`mount_unavailable` 的掃描不畫點，另列次數。
  3. 沒有感測器的重播：顯示「這份重播沒有感測器資料」。
  4. 真核心測試（有 `JUNCTION_CORE_CLI` 時）：雷達雨實驗（`research/corridor-radar-rain-experiment.mjs`）的 `bridge` 雷達在雨 100 mm/h 時看不到 97 m 的目標、`portal` 雷達的 `rain_attenuation_db` 大於 0 且偵測餘裕變小、隧道內的雷達雨量為 0。
  5. 瀏覽器案例只驗圖 1（任務要求）；圖 4 的 SVG 由單元測試驗座標。

## 3. 怎麼打開

「實驗」分頁最上方（只有伺服器連線時才有這個分頁）新增一個區塊「力學與感測圖」，一顆按鈕「看目前重播的力學與感測圖」。按下去開一個和「實驗結果」同樣的全頁面板（`#mechanicsCharts`）。目前開啟的不是重播檔（例如即時沙盒）時，按鈕仍可按，面板顯示「這些圖要讀整份重播，請先開啟一份重播檔（例如實驗結果裡的「開啟重播」）」。

## 4. 檔案

- `studio/js/ui/mechanics-data.js`：從重播取出資料（純函式，Node 與瀏覽器都能跑）。
- `studio/js/ui/mechanics-charts.js`：SVG 與不可用清單。
- `studio/js/ui/mechanics-panel.js`：面板。
- 小改：`studio/index.html`（面板容器）、`studio/js/main.js`（掛載）、`studio/js/ui/experiment-panel.js`（入口按鈕）、`studio/studio.css`、`studio/README.md`、`studio/browser-smoke.mjs`（新案例 `mechanics`）。
- 不碰：`native/core/`、`studio/lab/provenance.mjs`、`physics/ragdoll-check.mjs`、`studio/builder/`、4400 服務。
