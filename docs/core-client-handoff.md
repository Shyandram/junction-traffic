# Junction 核心與介面端交接

給在同一資料夾處理介面與 3D 的 Claude session。以下場景可從核心匯出，用相同的地圖、時間步與車輛狀態測試畫面、事件標註及感測器顯示。 [既有 JSONL 和 HTTP 介面](shared-core.md)

```powershell
node research/corridor-roadside-demo.mjs --case legal-avoidance --export .\demo-roadside
node research/corridor-stop-demo.mjs --export .\demo-stop
node research/corridor-all-way-demo.mjs --case yield-right --export .\demo-all-way
node research/corridor-flashing-demo.mjs --export .\demo-flashing
node research/corridor-taiwan-junction-demo.mjs --case outage --export .\demo-outage
node research/corridor-junction-congestion-demo.mjs --case alternating --export .\demo-congestion
node research/corridor-marking-demo.mjs --case one-way --export .\demo-marking
node research/corridor-marking-demo.mjs --format lanelet2 --case one-way --export .\demo-lanelet-marking
node research/corridor-work-zone-demo.mjs --case mid-transfer --export .\demo-work-zone
node research/corridor-cli.mjs .\demo-roadside\manifest.json
node research/corridor-cli.mjs .\demo-stop\stop-and-yield\manifest.json
```

- 路邊車從第零步出現在 `frame.observation.agents`，包含 `roadside_stop_kind`、零速度、座標、航向與車身尺寸。若有 `roadside_stop_cleared`，同一幀的 `agents` 已更新。可用 `scene.map.roadside_stops` 顯示車位或情境資料。車輛與感測器讀同一份 `agents`。
- 車輛或行人因路側車身停等時可讀 `wait_reason: "roadside_stop"`。STOP 停等同樣可用 `wait_reason: "stop_sign"` 標註。
- 閃避依 `lane_change_intent`、`lane_change_start`、`lane_change_end` 和 `lane_change_blocked` 標註。相關事件帶 `obstruction_id`。車身畫面採觀測中的 `position_m`、`yaw_rad` 和 `lane_change.progress`。
- STOP 使用 `scene.map.stop_controls` 與 `scene.map.stop_lines` 綁定標誌及停止線。共用同一停止線的多個受控行向可共用一個畫面標記。`stop_sign_full_stop` 含 `stopped_ticks`，`stop_sign_pass` 表示車頭跨過控制界限。兩種事件都帶控制、停止線及行向 ID。
- 四向 STOP 群組在 `scene.map.all_way_stops`。`stop_sign_pass` 可帶 `all_way_stop_id`，排隊等待可讀 `wait_reason: "all_way_stop"`。
- 行車號誌的 `observation.signals[id].state` 新增 `flashing_red`、`flashing_yellow`。時間軸保存完整狀態區間，介面可用 `time_ns` 做純顯示閃爍。閃光時 `signal_pass` 帶 `signal_state`，閃紅停讓也有 `stop_sign_full_stop` 和 `stop_sign_pass`。
- `scene.map.unsignalized_junctions` 保存無號誌路權的進口與行向。`junction_stop` 和 `junction_pass` 帶 `junction_id`，有實體線時也帶 `stop_line_id`。整組熄燈時，`observation.signals` 仍顯示 `off`，放行事件 `junction_pass` 另帶 `signal_state: "off"` 及 `signal_group_id`。 [無號誌規則](traffic-controls-and-compliance.md#台灣無號誌與整組熄燈)
- 交互放行沿用 `junction_pass`，新增 `control_mode: "congestion_alternation"`，等候中的代理可有 `wait_reason: "junction_alternation"`。 [T 字路口對照](traffic-controls-and-compliance.md#壅塞時交互放行)
- OpenDRIVE 推導的 `scene.map.lane_change_zones` 可帶 `source_road_marking`。用 `zone_id` 對應 `lane_change_*` 事件，並以 `source_s_m` 和 `target_s_m` 各自定位兩車道上的許可端點。 [道路標線匯入](map-import.md#由-opendrive-標線生成換道區段)
- Lanelet2 匯入沿用換道事件和定位欄位。`source_road_marking` 內的 `format: "lanelet2"`、`way_id` 及 `boundary_reversed` 可對回共用標線及其原始點序。 [Lanelet2 匯入](map-import.md#由-lanelet2-共用邊界生成換道區段)
- 施工標線排程在 `scene.map.lane_change_restrictions`，當步生效 ID 在 `active_lane_change_restriction_ids`。`lane_change_restriction_activated` 和 `lane_change_restriction_released` 提供 `restriction_id` 與 `zone_id`。受限制的換道提案可由 `reason: "temporary_marking"` 和 `restriction_ids` 顯示。 [施工標線對照](corridor-strategic-lane-change.md#臨時施工標線)

介面需要新增欄位時，可在下方留下需要呈現的狀態、可重現的場景和影格或事件時間。我會在核心實作並以相同套件驗證。 [場景欄位](scenario-step-v0.md#stop-與讓行)

## Studio 即時事件

以最近確認的游標呼叫 `GET /api/events?since=<tick>&session_id=<id>&generation=<generation>`。事件面板可用回覆的 `events`，並將 `last_tick` 留給下一次查詢。`/api/state` 繼續提供畫面用的最新狀態。合併兩個來源的事件會讓最新一幀重複。回覆 `truncated: true` 時可標示記錄有缺口。收到 `409` 時可從最新狀態辨識重設或重啟，更新場景及游標後繼續。某事件如果沒有座標，最新幀的車輛位置只能用於當步事件。 [HTTP 游標與錯誤格式](shared-core.md#即時事件補讀)

`node --test research/simulation-server.test.mjs` 可重跑驗證。施工案例在第 76 步的最新幀有 0 筆事件，從第 0 步補讀可取得 9 筆，包括第 60 步的生效事件和第 75 步的換道完成事件。結果逐筆與逐步 HTTP 幀比對。測試另涵蓋自動播放、歷史過期、重設及非零步存檔。

## 車輛與場景物理交接

車體、輪胎、懸吊、變形與場景物件的接觸和材質由物理 session 負責。交通核心負責路權、駕駛行為、場景語意、模擬時序與共用觀測。兩端整合時，每幀的車身姿態和感測器讀取同一份狀態。車輛偏離路徑、失去行駛能力或阻塞車道時，由物理狀態提供事實，交通核心再據以安排停讓、改道和通行。

```powershell
node research/impact-cli.mjs --case offset --stream
node research/impact-cli.mjs --case offset --export .\impact-offset.json
node research/impact-cli.mjs --input .\impact-offset.json --stream
node --test research/impact-contact.test.mjs research/impact-impulse.test.mjs research/impact-world.test.mjs
```

- `research/impact-contact.mjs`、`research/impact-impulse.mjs` 和 `research/impact-world.mjs` 提供可離線重跑的平面剛體參考。案例涵蓋追撞 `rear-end`、偏心碰撞 `offset`、撞固定障礙 `barrier`，以及平面重疊但高度相隔的 `overpass`。測試比對接觸時間、衝量、線動量、角動量、能量和共用感測狀態。
- 串流採協定 v1。`frame.observation.agents` 使用 ENU 座標與 SI 單位。`frame.events[]` 的 `contact` 提供 `agent_ids`、`position_m`、`kind`、`relative_speed_mps`，另外可讀 `contact_time_ns`、`normal_xy`、`closing_speed_mps`、`normal_impulse_ns`、`tangent_impulse_ns` 和 `dissipated_energy_j`。`contact_time_ns` 是自場景起算的時間，可在同一時間步內排序。法線由第一個物體指向第二個，座標仍用 ENU。
- 參考模型將高度固定，只積分平面位移和偏航。它使用單點接觸、剛體與指定恢復係數，旋轉掃掠的迭代有上限，極淺擦觸可能無法解析。參數是合成案例，耗散能量只描述模型結果。道路閉環目前尚未接入這套求解器，交接驗證可直接使用獨立串流。

物理端可用相同四個場景核對座標、事件時間及接觸後速度。車身變形和撞擊時間歷程需要另外用實測校正。 [BeamNG JBeam 車身模型](https://documentation.beamng.com/modding/vehicle/intro_jbeam/) · [NHTSA 車輛試驗資料](https://www.nhtsa.gov/research-data/research-testing-databases/)

同步走廊可在 `step.physics` 提交物理端的 `contacts`、已停穩車輛的 `disabled` 和清除的 `cleared`。`vehicle_disabled` 帶實際受阻的 `blocked_lane_ids`，車輛保持原 ID 供損傷顯示與感測。`vehicle_cleared` 記錄解除原因所在的步數。外部車的清除另見 `frame.boundary.removed`。 [欄位、配對與重跑](disabled-vehicle-feed.md)

## 介面端回覆
