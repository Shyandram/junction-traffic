# Junction 同步車流邊界

外部時鐘可逐步向同一個 `CorridorWorld` 提交進場車輛、行人、可接收的出口名額、號誌及單步降速上限。研究用 CLI 和本機 HTTP 使用同一組輸入，可供 SUMO 等交通來源執行雙向交接。

## 啟用與逐步同步

場景 manifest 的 `closed_loop` 設 `external_flow: true`、`boundary_exchange: "synchronous-v1"`。可另以 `external_signal_group_ids` 指定外部控制的既有號誌群組。HTTP 的 `/api/session` 返回模擬步長，`state.settings.boundary_exchange` 標示同步模式。橋接器每次向 `/api/command` 送一筆 `step`，附最新的 `session_id`、`revision` 與等於目前步號加 1 的 `target_tick`。同步場景的時鐘由這些指令推進，自動播放會回應 `409`。

```json
{
  "action": "step",
  "session_id": "<from /api/session>",
  "revision": 0,
  "target_tick": 1,
  "receiving_slots": 1,
  "arrivals": [{
    "id": "external-42", "type": "motorcycle", "start_lane_id": "in", "end_lane_id": "out",
    "route_lane_ids": ["in", "out"], "entry_front_s_m": 7.0, "entry_speed_mps": 3.0,
    "desired_mps": 8.0, "length_m": 1.9, "width_m": 0.7, "height_m": 1.2
  }],
  "signals": { "main": "green" }
}
```

`entry_front_s_m` 是**車頭**沿進場車道三維中心線的里程，前後保留完整車身。`observation.agents[].s_m` 依共用協定仍描述車心。SUMO 的 `getLanePosition` 使用車頭里程，轉接前仍須校正兩邊的車道 ID、幾何與弧長。`desired_mps` 使用正值，`entry_speed_mps` 可省略或提供不高於期望速度的數值。進場會依前方車距、路權與出口空間調整該速度。尺寸省略時使用核心車種配置。`route_lane_ids` 可省略以使用起訖路由，也可提供模型地圖上的連續、無重複車道。正向 `entry_lateral_offset_m` 向左，負向向右。非零值目前適用於有明確寬度、方向與可通行里程的機車側向區。 [SUMO 車頭座標規格](https://sumo.dlr.de/docs/TraCI/Vehicle_Value_Retrieval.html)

`receiving_slots` 控制該步在全走廊可移出的車輛總數。`0` 使車頭留在出口內等待，省略表示接受當步所有到達出口的車。每筆車輛 ID 在同一輪只可提交一次，重新進入同區的橋接行程可帶獨立旅段識別碼。若空間不足，核心保留請求並按同一入口的到達順序繼續嘗試。

外部接收端若有多個獨立出口，每步可在 `receiving_slots` 與 `receiving_groups` 中擇一。分組格式為 `[{ "id": "outbound-lane-a", "agent_ids": ["external-42"], "slots": 1 }]`。同一組共享當步整數名額，各組各自扣除。組名與車輛 ID 必須唯一，且每車須已登記或在該步提交進場。使用分組時，未列入任何組的外部車在出口內等待。空陣列可讓所有外部車等候。接收端每步重新提供分組，並可將 Junction 不同出口的車依同一條外部接收車道組在一起。

車輛可選填 `red_entry`，內容為指定的 `movement_id`、`tick`、`until_tick`。這是預先指定的實驗條件，僅在該動線、半開決策時窗和實際紅燈同時成立時生效。車頭成功越線才記 `vehicle_signal_violation`。 [紅燈越線區間與保護](traffic-controls-and-compliance.md#紅燈初期的汽機車越線)

每步對 `external_signal_group_ids` 列出的群組完整提供 `red`、`yellow`、`green`、`permissive_green` 或 `unknown`，沒有外控群組時可省略 `signals`。新值在 `target_tick` 生效，該步的觀測與進場使用新值，從該步起的車輛運動使用新值。第零步及其他群組採場景的號誌計畫，缺值視為 `unknown`。已對位的 SUMO link 可將 `G` 映射為 `green`，並在群組內所有行向均有條件讓行規則時將 `g` 映射為 `permissive_green`。無法確認的號誌可送 `unknown`。過渡、閃燈、熄燈等語意需專用映射。 [SUMO 號誌 link index 與優先權](https://eclipse.dev/sumo/docs/Simulation/Traffic_Lights.html#signal_state_definitions) · [需讓行綠燈的驗收](traffic-controls-and-compliance.md#需讓行綠燈與-sumo-交換)

場景同時設定 `closed_loop.signal_faults` 時，外控 `signals` 為指令。故障時窗內，`observation.signals` 反映實際顯示，`observation.signal_faults` 可核對指令與顯示。故障清除後使用該步外控指令。 [可重跑的故障場景](traffic-controls-and-compliance.md#單組號誌故障與復歸)

## 回覆、錯誤與離線重跑

外部場景也可透過 `physics.road_incidents` 及 `physics.cleared_road_incidents` 在目標步通報道路異常、限速、封路或復原。這些事件可與代理物理更新在同一步送入。 [斷橋與山崩通報格式](road-incident-feed.md)

每個同步步的 `frame.boundary` 包含三組資料。

| 欄位 | 意義 |
| --- | --- |
| `requested` | 當步收到的 `{ id, status }`，狀態為 `entered` 或 `queued` |
| `entered` | 該步實際入場的外部車輛 ID，含先前排隊的車 |
| `exited` | 該步移出的 `{ id, tick, lane_id, s_m, speed_mps, position_m }`。位置及里程指向車道出口的車頭交接點 |
| `removed` | 選填，該步因失能車清除而移出的外部車輛，提供 `{ id, tick, reason }` |
| `pedestrians` | 選填，分開回報外部行人的 `requested`、`entered`、`exited` |

`pedestrian_arrivals` 接受 `{ id, crosswalk_id, direction, speed_mps }`，`direction` 為 `1` 或 `-1`，依行穿線路徑正向或反向進場。車輛與行人使用同一 ID 名冊。行人可先在路緣等待，`frame.boundary.pedestrians.exited` 提供 `{ id, tick, crosswalk_id, direction, position_m }`，對應另一端路緣。同一行人完成一次穿越後，可用原 ID 送出下一次進場。後續請求須填遞增的 `crossing_visit`，第一趟預設為 1。 [實際 SUMO 行人交接](../cosim/README.md#sumo-行人雙向交接)

穿越中的外部行人可由 `physics.pedestrians` 以原 ID 接管，`frame.boundary.pedestrians.taken_over` 回報 `{ id, tick, crosswalk_id, position_m }`。物理姿態保留 `boundary_external` 及原行穿線，並透過掃掠影響道路占用。場外處置完成時可用 `physics.cleared_pedestrians` 清除，`frame.boundary.pedestrians.removed` 回報 `{ id, tick, crosswalk_id, reason }`。一般穿越抵達對側路緣才會走 `exited` 與原路線的交回程序。 [行人物理接管](../cosim/README.md#行人事故接管與清除)

復行請求使用 `physics.returned_pedestrians: [{ agent_id }]`。原行人須已停穩、直立，並在原穿越列 0.15 公尺內且朝向一致。若有已進入衝突區的車、穿越列占用、障礙或庇護島滿載，核心保留物理占用並回報 `pedestrian_physics_return_deferred`，後續步可重送。成功後，`frame.boundary.pedestrians.resumed` 回報原 ID、清楚定位的復行點、步數及行穿線。行人依原方向與步速繼續，抵達對側才回報 `exited`。

SUMO 步行路段的事故交接由橋接透過 `pedestrian_incident_arrivals` 送入 `{ id, source_edge_id, position_m, yaw_rad }`。SUMO 端須確認該人正在指定路段步行，並讀取當步位置及朝向。核心以原 ID 建立物理占用，`frame.boundary.pedestrians.captured` 回報 `{ id, tick, source_edge_id, position_m }`。橋接在確認接收後移除 SUMO 端的同一個人。清場仍使用 `physics.cleared_pedestrians`，後續的 `removed` 保留 `source_edge_id`。此欄位用於共模擬傳輸及重播。 [SUMO 步行路段的事故接管](../cosim/README.md#sumo-步行路段的事故接管)

已保存原路線的行人可用 `physics.returned_pedestrians` 交回 SUMO。核心要求站穩、原地 0.15 公尺內、朝向相符且復行點無占用。交接步保留原物理占用，`resumed` 回報 `source_edge_id` 及原位置。橋接以原 ID、SUMO 當時的路段里程與剩餘行程寫回，在下步確認原生步行階段。 [步行路段事故後復行](../cosim/README.md#步行路段事故後復行)

已進出場的外部車也有帶 `boundary_external: true` 的 `spawn` 或 `despawn` 事件，供事件補讀。檢查格式、路徑、ID、尺寸或號誌時，任何一筆無效都會回 `400`，整批維持原步數和版本。一般同步命令上限為 64 KiB，含 `physics` 物件的同步步進可在同一命令內送最多 256 KiB。過時的 `revision` 回 `409` 與最新狀態，重試前可用步號、狀態及事件歷史核對是否已執行。直接呼叫 `CorridorWorld.step()` 的輸入和 JSONL 動作記錄使用 `target_tick`、`arrivals`、`receiving_slots` 或 `receiving_groups`、`signals`，可選填 `physics` 回報碰撞、事故車的移動或停穩姿態、清除與局部路面污染。已接管的移動車每步都需要姿態、停穩或清除更新，接觸時間可選擇前一步或目標步。保存每步的輸入即可從第零步重建實驗，同步走廊的狀態續跑以這份記錄為準。 [HTTP 控制與補讀協定](shared-core.md#http-協定-v1) · [物理輸入格式](disabled-vehicle-feed.md)

```powershell
node research/corridor-boundary-demo.mjs
node research/corridor-boundary-demo.mjs --export .\a05-boundary
node research/corridor-cli.mjs .\a05-boundary\manifest.json --actions .\a05-boundary\actions.jsonl
node research/simulation-server.mjs --manifest .\a05-boundary\manifest.json
```

桃園 A05 的離線驗收使用同一份 OSM 快照，將原先場景的 12 筆合成需求和 40 個號誌群組改由同步輸入提供。89 車道路網跑完 18,443 步，每步都核對請求、等候、在途和出場車數。12 筆全數進出，84 筆號誌通過事件的車輛、行向及步號與原場景一致。兩種輸出的離場觸發點分別在車頭和車心抵達出口時，最大時間差為 0.3 秒。這組驗收使用 A05 路網及合成時相，TraCI 實時輸入、雙向姿態寫回與現地號誌校正另行驗證。 [A05 地圖來源與場址限制](map-site-generation.md#實地案例驗收)
## 緊急任務與避讓

選用 `emergency_response` 場景側檔時，`emergency_signals` 可在同步動作中為現有、待入場或同一步送入的救援車更新完整狀態，例如 `[{"agent_id":"medic","active":true,"siren":true,"lights":true}]`。結束任務時三個旗標均為 `false`。狀態保留至下次更新或車輛退出；已交由非交通物理接管的車輛從活躍勤務移除。重複、未知、車種角色錯誤以及活動狀態不一致的命令在步進前拒絕。

場景可定義 `auditory_range_m`、`visual_range_m`、`default_reaction_ticks` 和每車的 `driver_profiles`。各駕駛可設定 `reaction_ticks`、`complies`、`hearing`、`vision`。視覺沿用明列的駕駛視線觀測，其他駕駛使用距離、朝向與環境光學近似。警鳴近似考慮三維距離和路層高差。`signal_preemption` 啟用衝突入口保留，並保留原有號誌時相。救援車通過紅燈、入口讓行與車身／行人清空分別記錄。 [合成對照與範圍](incident-response-and-freeway.md#一般道路的緊急車輛合成驗收)

`emergency_response.signal_priority[]` 可讓指定控制器切換實際燈色。每筆含 `id`、`signal_group_ids`、`yellow_ticks`、`all_red_ticks`、`recovery_all_red_ticks`。活動任務須同時開啟警鳴和警示燈。控制器必須涵蓋整組衝突的車輛與獨立行人燈，且群組不可同時交由外部同步指令、軌道聯鎖或故障控制。切換與恢復均檢查車尾及行人清空，暫停受控紅燈的合成違規入場。`observation.emergency_signal_priority` 提供當前控制階段，`emergency_signal_priority_phase` 事件記錄階段轉換，實際燈色和通過來源使用 `emergency_signal_preemption`。 [回放對照](incident-response-and-freeway.md#號誌優先與全紅清空)

`emergency_response.unsignalized_all_way_stop_priority: true` 在 `map.all_way_stops` 群組啟用全向 STOP 的救援排序。警鳴及警示燈均開啟的執勤車先完成原停等要求，並通過路口占用、行人與下游空間的判斷，才列為優先候選。實際通過的 `stop_sign_pass` 可帶 `entry_source: "emergency_priority"`，此路口仍由 STOP 控制。其他無號誌讓行規則及現地行為仍待另驗。 [全向 STOP 對照](incident-response-and-freeway.md#全向-stop-路口的救援優先)

觀測輸出 `emergency_signals`、`emergency_junction_requests`，事件記錄警示、察覺、反應到達及路口解除。路段讓道使用地圖 `emergency_passages` 定義的直線或合規彎道，同一影格的 `applied_actions[車輛ID].emergency_passage` 提供動作和實際側偏。既有占用、接收空間、封閉、軌道和行人保護仍參與通過判斷。場景包將緊急設定和動作一起保存，可用標準 CLI 離線重播。

## 突發闖入與駕駛注意力

一般場景和同步場景都可選配 `closed_loop.driver_response`，指向含 `profiles` 的情境檔。每筆 `agent_id` 對應自己的 `observer_id`，`target_ids` 須在該觀察者的目標清單內。同時設定 `reaction_ticks`、`max_speed_mps`、`hold_ticks`，可加互不重疊的 `attention_gaps`，其區間為 `[tick, until_tick)`。這些參數代表合成對照的條件。駕駛群體的參數分布標為 **[現地保留]**。

核心使用上一個已完成影格的視線取樣。注意中斷會取消尚未開始的反應，恢復注意時須等下一次有效取樣。若確實取樣到目標失去可見性，會取消未達反應時間的發現。沒有排到取樣的影格保留現有的反應倒數。速度上限開始後維持指定步數，並與外部速度上限、故障、跟車、行人與運動限制一起生效。`observation.driver_responses` 回報待反應或正在反應的目標，`applied_actions[].driver_response_speed_cap_mps` 回報該步使用的上限。`driver_hazard_*` 事件分開記錄發現、開始及結束。`decision_tick` 是使用既有取樣的決策時刻，`tick` 是動作完成後的影格。用情境套件完整重播可重建反應狀態。

```powershell
node research/corridor-driver-response-demo.mjs
node research/corridor-driver-response-demo.mjs --condition distracted --export driver-response-case
node research/corridor-cli.mjs driver-response-case/manifest.json
```

下表時間以 0.1 秒為一步，五組使用相同的車輛與行人需求。沒有注意力反應時，既有的行穿線保護仍會煞停。所有組別各有三輛車完成，逐影格車身審計未見重疊。 [合成對照與重播測試](../research/corridor-driver-response.test.mjs)

| 條件 | 首次可見 | 首次注意 | 反應生效 | 前車開始減速 | 後車開始減速 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 基準 | 201 | — | — | 209 | 210 |
| 持續注意 | 201 | 201 | 206 | 206 | 207 |
| 注意中斷 | 201 | 210 | 215 | 209 | 210 |
| 路側遮蔽 | 210 | 210 | 215 | 209 | 210 |
| 延遲反應 | 201 | 201 | 213 | 209 | 210 |

## 自車降速對照

`manifest.closed_loop.driver_profiles` 可按車種設定 `standstill_gap_m`、`following_headway_s`、`comfortable_braking_mps2` 的 `[最小值, 最大值]`，並指定 `seed`。每位駕駛的參數由種子、代理 ID 和參數名稱決定，取樣和入場、路線規劃順序無關。同車觀測的 `driver_profile` 回報已取樣的參數。舒適煞車用於提早規劃跟車及停等，急需減速時仍可使用該車與路面允許的較大制動。沒有配置的車種沿用原本車距及制動。**[現地保留]** 車種分布、參數相關性及駕駛狀態的實測校正。 [合成回歸](../research/corridor-driver-profiles-integration.test.mjs)

同步步進可選送 `speed_caps: [{ "agent_id": "ego", "max_speed_mps": 7 }]`，對上一幀已入場、仍由交通核心控制的車輛設定當步縱向期望速度的上限。核心按可用煞車力逐步接近上限，繼續執行跟車、號誌、占用與限速約束。上限為 0 時仍依煞車能力減速。下一步省略該車即恢復原本的巡航設定。尚未入場、已由物理端接管或同一步正要交給物理端的車輛會拒絕此指令。每車每步只能有一筆。回覆的 `applied_actions[車輛ID].requested_speed_cap_mps` 記下請求，並另報實際速度和加速度。

### 路徑條件式速度策略

本機 JavaScript 控制器可在 `synchronous-v1` 場景使用 `world.stepWithSpeedPolicy(actions, predict)`。同步的 `predict` 每步收到 `{ target_tick, step_ns, observation, vehicles }`。這些資料取自上一個已提交的步。觀測含全場代理、號誌以及場景已設定的感測資料。視線或感測受限的實驗應由策略依車輛的感測輸出篩選可用資訊。`vehicles` 每列包含代理 ID、車種、原定終點、目前路徑的車道序列、車心路程、剩餘路程及原定巡航速度。有已命名的下一條動線時會附動線 ID、車頭到動線入口的剩餘距離與已知的號誌群組。目前正在換道的車也會帶目標路徑車道序列。

```js
const { frame, actions: recorded, rejected } = world.stepWithSpeedPolicy(
  { target_tick: 2 },
  ({ observation, vehicles }) => vehicles
    .filter(row => observation.signals[row.next_signal_group_id]?.state === "red")
    .map(row => ({
      agent_id: row.agent_id,
      max_speed_mps: Math.max(2, Math.sqrt(2 * 1.2 * row.distance_to_movement_m)),
    })),
);
```

例子假設第 1 步已提交，且場景無須外部提供號誌。策略回傳當步 `speed_caps` 建議。省略代理時，該車沿用規則層。負數、非有限數字或缺少數值的建議也由規則層接手，並在 `rejected` 標為 `invalid_speed_cap`。重複或不具控制資格的 ID 會拒絕整步，避免無法判定由誰控制。來自原同步輸入的既有上限、故障／修復與物理接管優先。核心按既有煞車能力、跟車、號誌、路權與占用檢查套用建議。將 `recorded` 寫入原有 `actions.jsonl` 即可用 `step()` 重播，重播時無需重新推論。AMIT-SI 縱向模型使用此介面。 [基準與重播測試](../research/corridor-boundary.test.mjs) · [AMIT 模型與結果](amit-learned-speed.md)

使用雙車道合成場景每 55 秒送入一組四車，共執行 20 分鐘。策略僅對主線自車提出 7 m/s 上限，每組持續 2.5 秒。策略組與純規則組皆有 88 輛出場。策略組的後車比基準最多慢 5.00 m/s，無緊急煞車事件。將策略解析後的同步輸入重播，12,000 步的完整回覆一致。此對照檢查閉環反應、長時重播與車流計數，速度反應仍需實測校正。 [雙車道場景](../research/corridor-ego-braking-demo.mjs)

### 路徑條件式換道請求

`world.stepWithTrafficPolicy(actions, predict)` 使用同一個策略回呼。在有換道區的場景，`vehicles[].lane_change_options` 列出該車目前車道的候選區 ID、目的車道和來源里程範圍。清單供選擇，實際可用性依當步標線、車速和車流決定。策略可回傳 `{ agent_id, lane_change_zone_id }`，同一列可一併附 `max_speed_mps`。解析後的同步輸入為 `lane_change_requests: [{ agent_id, zone_id }]`，可直接透過 `step()`、同步服務或原有動作重播使用。一輛車每步最多有一筆換道請求。已送出的顯式動作、故障命令與物理接管保留控制權。

目前策略可提早請求地圖已定義的一般汽車換道區。核心檢查兩側車道、原定目的地可達性、車身能否在標線範圍內完成轉移、臨時標線、前後車煞停間距、兩道通行空間與下游控制。遇到受阻的候選，當步仍由規則層規劃。跨線開始後，既有掃掠和兩道占用計算持續到完成。策略觸發的 `lane_change_start` 和 `lane_change_end` 帶 `decision_source: "external_policy"`。每步的 `applied_actions[車輛ID].lane_change_request` 記錄 `started` 或 `deferred`，延後時會附原因。需要前車、路邊障礙或其他特殊觸發條件的換道，仍由相應規則處理。

| 合成條件 | 純規則開始換道 | 策略請求開始換道 |
| --- | ---: | ---: |
| 施工標線於 7.5 秒解除 | 12.3 秒 | 7.5 秒 |
| 前車移開後才有間距 | 18.5 秒 | 18.5 秒 |
| 鄰道間距持續不足 | 未開始 | 未開始 |

間距較晚打開時，策略請求仍因前方空間不足而延後，最後由規則層在 18.5 秒開始換道。三組中的汽車皆完成旅程。兩個有換道的策略組共檢查 63 個步間掃掠區間，未檢出重疊。三組各重播兩次，每組 701 幀均逐位元組一致。此為固定策略與規則基準的合成比較，換道時機仍需要從軌跡訓練及校核。

```powershell
node research/corridor-lane-change-demo.mjs --policy
node research/corridor-lane-change-demo.mjs --policy --case early --export .\.verification\policy-early-replay
node research/corridor-cli.mjs .\.verification\policy-early-replay\manifest.json --actions .\.verification\policy-early-replay\actions.jsonl
```

### 行人步速策略

`world.stepWithTrafficPolicy(actions, predict)` 的回呼另收到 `pedestrians`。每筆包含代理 ID、原定步速、階段里程及剩餘距離。`stage` 為 `sidewalk`、`curb`、`crossing` 或 `refuge_wait`。適用時也提供目前或下一個行穿線 ID 與號誌群組。可對這些代理回傳 `{ agent_id, max_speed_mps }`。解析後的同步輸入為 `pedestrian_speed_caps: [{ agent_id, max_speed_mps }]`，適用於上一幀已出現且仍由步行模型控制的行人。一人每步最多一筆，與同一步物理接管互斥。

步速上限只對當步生效，最快維持原定步速。速度上限為零時，可在路緣延後入場，也可讓已開始穿越的人停下。已占用或掃過的衝突帶仍會保護，已保留的庇護島名額也會繼續保留。號誌、車輛已占用的動線、前方行人與路邊障礙照原規則檢查。每步回傳 `applied_actions[行人ID]` 中的請求上限、實際沿線位移與實際平均速度。解析後的請求可寫入 `actions.jsonl`，由一般走廊入口離線重播。

相同需求與時相下，只把穿越步速從 1.5 m/s 降到 0.75 m/s。兩組都在 24.1 秒進入行穿線，行人離開的時間由 28.8 秒延到 33.5 秒。下表量測地面首車通過停止線的時間。

| 行穿線保護方式 | 原步速 | 放慢步速 | 差距 |
| --- | ---: | ---: | ---: |
| 只保護已占用的衝突帶 | 28.1 秒 | 31.2 秒 | 3.1 秒 |
| 保護整條行穿線 | 28.9 秒 | 33.6 秒 | 4.7 秒 |

各組的橋面車均於 32.3 秒離場，四個旅次全數完成。兩個放慢組各檢查 113 個含行人掃掠的步間區間，均未檢出重疊。兩組各離線重播兩次，每組 601 幀逐位元組一致。步速與號誌都是合成輸入。何時放慢、停等或接受間距仍需實測行人軌跡校核。

```powershell
node research/corridor-red-pedestrian-demo.mjs --pace-policy
node research/corridor-red-pedestrian-demo.mjs --pace-policy --case band --export .\.verification\pedestrian-band-replay
node research/corridor-cli.mjs .\.verification\pedestrian-band-replay\manifest.json --actions .\.verification\pedestrian-band-replay\actions.jsonl
```

`vehicle_failures: [{ "agent_id": "ego", "max_speed_mps": 8 }]` 通知核心上一幀已入場、仍由交通核心控制的車輛發生持續性故障。`max_speed_mps` 是故障後可維持的速度上限，0 代表立即依可用煞車力減速至停妥。核心從 `map.emergency_pullovers` 選擇可用的避車動線，或沿現有路徑減速。觀測中的 `vehicle_failure.state` 可為 `seeking_refuge`、`braking_in_lane` 或 `awaiting_recovery`。有選到停靠點時會附 `pullover_id`、`refuge_lane_id`。`vehicle_failure` 和 `vehicle_failure_stop` 事件記錄決策與實際停妥位置。每次故障只需送一次輸入，同一步不能對同一車送物理接管。停妥後可沿用 `physics.disabled` 接管，再沿用既有的清障流程移除。 [停靠設定及離線樣本](incident-response-and-freeway.md#故障觸發的停靠選擇)

跨車道的避車計畫附 `lane_change_zone_ids`，依序列出計畫轉移，實際完成的換道以 `lane_change_end` 為準。途中停妥且等待逾時時保留已占用位置，以 `unreached_refuge_lane_id` 及 `stop_reason: "refuge_wait_timeout"` 回報未抵達的避車帶。 [跨車道對照](incident-response-and-freeway.md#故障後跨車道避車)

避車計畫改選時，`vehicle_failure_replanned` 回報 `previous_pullover_id`、新 `pullover_id`、`refuge_lane_id` 和剩餘的 `lane_change_zone_ids`。`reason` 為 `route_closed` 或 `berth_occupied`，物理物件占用停靠空間時附 `blocker_id`。已開始的換道持續提交兩道車身占用，完成後才重新搜尋。改選由核心逐步處理，沿用原故障輸入。 [改選時序](incident-response-and-freeway.md#避車路線封閉後改選) · [移動障礙對照](incident-response-and-freeway.md#移動落物與正在換道的車)

同步控制器也可在送出動作前執行 `predictObstacleTakeovers`。候選包含原車、靜止或可連續追蹤的平面等速物件，以及距步起點的預估接觸秒數。正式同步紀錄寫入物理解算後的 `physics.moving`、`physics.objects` 和 `physics.contacts`。 [逐步預檢與重播對照](incident-response-and-freeway.md#逐步預檢與物理接管)

`vehicle_repairs: [{ "agent_id": "ego" }]` 可對 `awaiting_recovery` 的交通車輛通報修復。每次故障可通報一次，與同一步的物理接管互斥。`vehicle_repair` 記錄通報。車輛在找不到可用續行路徑時維持靜止及占用，狀態為 `awaiting_route`，無須重送。路線可用時，`vehicle_reentry` 記錄原停靠位置和續行終點。同一輛車解除故障速度上限，再由核心執行停車、讓行和匯入。實際進入合流動線的時刻請讀 `movement_enter`。 [故障修復與復行對照](incident-response-and-freeway.md#修復後的路肩復行)

物理端確認車輛可正常行駛、已解除拖吊且上一幀為 `settled` 後，可送 `physics.returned: [{ "agent_id": "ego", "lane_id": "shoulder", "s_m": 37.75 }]`。`s_m` 指車心里程。核心要求完整車身位於一條有寬度、開放且可合法續行的車道，檢查其他車身、物理掃掠、道路障礙及受保護的交通區間。靜止物理姿態須在中心線姿態的 0.05 公尺和 0.02 弧度內，交接時對齊該中心線。交接當步保留靜止姿態與占用，回報 `vehicle_physics_return`。原代理 ID、需求時刻與行程終點延續，下一步由交通核心起步。交回同一步與該車的物理姿態更新、清除、接觸或故障紀錄互斥。輸入遭拒時保留上一幀的物理接管狀態。 [交回試驗與重播](incident-response-and-freeway.md#物理端交回交通核心)

合成對照固定雙車道地圖、四筆需求、入場位置與跟車模型。降速組從第 31 步起，連續 25 步只對自車送出 7 m/s 上限，基準組維持原設定。第一、第二輛同道後車在自車開始減速後 0.6、1.3 秒出現比基準低的速度，最大降幅分別為 5.00、2.84 m/s。最小淨間距分別為 15.22、16.65 公尺。相鄰道對照車的車速與離場時間一致。兩組均完成四筆旅次，降速組未觸發緊急位移限制。這些數字描述跟車模型的反應，仍需實地軌跡校正。

```powershell
node research/corridor-ego-braking-demo.mjs
node research/corridor-ego-braking-demo.mjs --condition brake --export .\ego-braking
node research/corridor-cli.mjs .\ego-braking\manifest.json --actions .\ego-braking\actions.jsonl
```

## 由實際入口車道開始的必要換道

指定 `start_lane_id`、`end_lane_id` 與入場車頭里程。未提供 `route_lane_ids` 時，核心先沿現有前後繼車道找路。如果找不到，會檢查原入口車道上的合法汽車換道區，再查目標車道到指定出口的前向路線。來不及換道、兩道寬度不足或找不到後續路線時，輸入會被拒絕。明列 `route_lane_ids` 仍使用既有的連通性驗證。

共模擬端可在已 reset 的同步世界呼叫 `world.planBoundaryArrival(row)`，使用與步進相同的車輛幾何、入口位置和路線驗證。一般路線回報 `initial_lane_ids`。必要換道另回報第一個 `required_lane_change_zone_id` 與換道後當前行駛路線 `after_lane_change_lane_ids`。多次換道另列出依序執行的 `required_lane_change_zone_ids`。預查不占用 ID 或進場空間，實際提交仍依當步交通狀態排隊或進場。

必要換道的車保留原車道及 ID，再以既有橫移模型接上後續路線。從入口平行車道群最多規劃四次相鄰換道。沒有續行出口設定時，車可在窗口內保留重新開始的距離，停妥時回報 `wait_reason: "required_lane_change"`。高速公路場景可在需求或同步入場加入 `missed_exit_end_lane_id`。各待換車道須能向前到達此續行出口。沒能按時換道時，車輛沿當前車道繼續，並發出 `missed_exit`。如果入場時已無可用窗口，預查會回報 `missed_exit_end_lane_id`，入場後以 `missed_exit` 的 `reason: "no_entry_window"` 標記。實際到達指定或續行出口時，才會出現 `boundary.exited`。 [高速公路配對場景](incident-response-and-freeway.md#從內線切換至出口匝道)

```powershell
node --test --test-name-pattern 'boundary vehicle reaches|required transfer holds' research/corridor-lane-change.test.mjs
```

另以同一輛合成邊界車比較有無 38 秒臨時跨線限制。無限制組在 11.3 秒完成必要換道、35.7 秒移交出口。有限制組在 42.9 秒完成換道、59.0 秒移交。兩組的入口、出口及需求相同，每組離線重播 751 幀，重跑逐位元相同。

