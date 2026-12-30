# 物理端回報的事故車與道路恢復

物理端決定碰撞、車體損傷和碰撞後何時停穩。交通核心接收仍在運動或已停穩的事故車姿態，計算三維道路占用，並用同一份代理狀態提供跟車、閃避、行穿線和感測器。清除時從占用與觀測同步移除。 [同步車流邊界](synchronous-boundary.md)

## 步進與資料

在設定 `closed_loop.boundary_exchange: "synchronous-v1"` 的場景，`step` 或其 JSONL 記錄可選填 `physics`。各陣列分別回報 `contacts`、`sustained_contacts`、`moving`、`disabled` 和 `cleared`。首次接管的車輛必須已存在於上一步的觀測。停穩車以同一 ID 保留在 `observation.agents`，提供 `physics_state: "settled"`、`damage.disabled`、零速度及 `blocked_lane_ids`。相鄰車道只在與同高度車身相交時受阻。行人沿各自的穿越路徑檢查實際占用。

```json
{
  "target_tick": 2,
  "physics": {
    "contacts": [{
      "agent_ids": ["wreck", "barrier"], "kind": "object", "contact_time_ns": 100000000,
      "position_m": [48, 0.75, 0], "relative_speed_mps": 8, "normal_xy": [1, 0]
    }],
    "disabled": [{
      "agent_id": "wreck", "position_m": [48, 1.75, 0], "yaw_rad": 1.5707963267948966,
      "damage": { "disabled": true, "front": 0.7, "severity": "severe", "max_delta_v_mps": 8 }
    }]
  }
}
```

兩種姿態的 `position_m` 都用共用 ENU 的車身底面中心，`yaw_rad`、選填的 `pitch_rad` 和 `roll_rad` 沿用車載感測器的姿態慣例。車身尺寸來自該 ID 入場時使用的配置。核心依姿態建立保守外框，並按每個投影里程的道路高度檢查交集。若回報的車身終點已與另一個仍由核心控制的車輛或行人重疊，該步整批拒絕。可在同一批交接多輛事故車，交接中的車可共同占用同一處路面。首次省略 `damage` 會輸出 `{ "disabled": true }`，之後省略則沿用上一筆。同一車的 `moving` 與 `disabled` 更新互斥。 姿態與共用觀測（公開版未附）

`contacts` 至少一個參與者是核心已知 ID，另一個可為外部靜態物件。事件使用共用的三維 `position_m`、`kind`、相對速率和物理事件時間，選填衝量、耗散能量及車體損傷。`tick` 指核心發布的幀。令 `t(k)` 為步號 `k` 的模擬時間。省略 `contact_time_basis` 或指定 `"prior-step"` 時，第 `k` 步可接收 `t(k−2)` 到 `t(k−1)` 的事件，起點最低為零。若物理端已先推進到第 `k` 步，選 `"target-step"` 可回報 `t(k−1)` 到 `t(k)` 的事件。兩端點均包含，生產端每個事件只提交一次。上例在第 2 步發布原始時間為 0.1 秒的接觸。

`sustained_contacts` 在相同的時間基準下，每步每車對可回報一筆持續接觸的合計，欄位為 `agent_ids`、`position_m`、`dissipated_energy_j` 與 `impulse_magnitude_ns`（牛頓秒）。至少一個參與者須為核心已知 ID。核心以 `contact_sustained` 發布，附 `start_time_ns` 和 `end_time_ns` 表示耗能累積區間。事故次數與首撞時間仍從 `contact` 取得。占道與壓潰以物理端送入的姿態及損傷狀態更新。追撞匯出器會把物理端目前名為 `normal_impulse_ns` 的合計值映射成 `impulse_magnitude_ns`，該值實際累加每次法向與切向合成衝量的大小。

### 車輛故障與遙測缺失

`physics.vehicle_faults[]` 可回報既有車輛的 `agent_id`、`fault_id`、`component_id`、`kind`、`source`、`fault_time_ns` 及 `onset_ns`。故障類型為 `tyre_deflation`、`brake_limited`、`steer_limited` 或 `telemetry_loss`。來源為 `scenario`、`collision` 或 `observation`。選填 `sources` 可記錄同一故障在回報時的所有已知來源，須包含本筆的 `source`。原始時間以核心時鐘的整數奈秒表示，按 `contact_time_basis` 判斷區間。選填 `detected_time_ns` 是物理端偵測並回報的時間，須介於故障開始與該區間結束之間。`onset_ns` 是從故障開始到完全生效的過渡時間，可為零。

核心按開始時間發布同一步的 `vehicle_fault`。同一車及故障 ID 可有多筆不同來源或不同開始時間的事件，例如原有洩氣再被側撞加劇。區間不符或同一步重複提交車輛、故障 ID、來源及開始時間均相同的事件會拒絕整步。跨步由物理端確保每筆事件只發布一次。

故障發生後可在姿態的 `damage.components[]` 提供影響中的零件。`fault_ids` 保存所屬故障，`sources` 可同時記錄既有問題與碰撞加劇。遙測缺失使用 `state: "unknown"` 及 `observed: false`，省略 `remaining_function`。車體狀態與實際動力仍以物理端提供的姿態、速度及機械失能旗標為準。 [煞車故障配對實驗](vehicle-deformation-validation.md#前軸煞車受限對照)

`physics.returned` 將光達、雷達等元件的最後狀態一併交回交通控制。再度接管或更新姿態省略 `damage.components` 時沿用該狀態，可在元件修復後提供 `state: "intact"` 更新。結束物理接管即恢復交通控制用的車身尺寸與行駛參數。感測器仍按取樣時刻使用各自的元件狀態，已取樣的量測保留原本的可用時間。 [原 ID、修復與延遲回歸](../research/corridor-physics-return.test.mjs)

### 滑移、旋轉與次撞

`moving[]` 使用同一姿態欄位，須提供 ENU 三軸 `velocity_mps`，可加 `yaw_rate_rad_s`。首次出現時交通核心停止控制該 ID，機械上仍可行駛時可回報 `damage.disabled: false`。物理端每步要提供新姿態，或用 `disabled` 提交停穩姿態，也可用 `cleared` 直接移除。漏掉更新整步拒絕，保留原步號、原位置及入場佇列，可在同一步補交。移動期間可用同一 ID 回報次撞。停穩待清除的姿態使用 `damage.disabled: true` 表示已退出交通控制，接觸事件的逐車損傷仍保存物理端的機械失能判定。

### 物理接管的逐輪遙測

`moving[]` 和 `disabled[]` 的姿態可附 `wheels[]`。每列用唯一車輪 `id`，選填 `load_n`、`force_body_n: [前向, 左向]`、`pressure_ratio`、`brake_capacity`、`saturation`、`locked` 或 `toe_rad`。若 `observed: false` 或 `detached: true`，只保存車輪 ID 和狀態。若只有制動迴路遙測缺失，則 `brake_observed: false` 且省略 `brake_capacity`，仍可提交接地力。

觀測平行提供 `wheels` 及 `wheel_telemetry_tick`。新的姿態省略 `wheels` 時沒有該步的輪胎樣本。未再更新的停穩車可保留最後一次樣本及原步號。核心用同一姿態和車體外框判定占道，接地力可供診斷和離線重播。 [同步回歸](../research/corridor-wheel-telemetry.test.mjs)

觀測及感測器使用本步終點的姿態和速度，提供 `physics_state: "moving"` 與終點的 `blocked_lane_ids`。`vehicle_physics_motion` 另提供 `swept_blocked_lane_ids` 及首次接管旗標 `takeover`。交通核心在接管、更新或停穩這一步，對前後姿態的線性位移和最短角度插值建立保守占用，供後車與行人決策。這個近似使用每步端點，可能高估道路占用，且無法重建步內彎折或整圈翻滾。重疊檢查用姿態終點，次撞動力學及步內接觸時間由物理端提供。物理與交通目前透過逐步回報耦合。

清除以 `physics.cleared: ["wreck"]` 輸入。在相同步釋放占用並產生 `vehicle_cleared` 及 `despawn`。外部入場的車在 `frame.boundary.removed` 取得清除記錄，旅次完成統計仍從 `exited` 取得。後續車流可繼續等待既有號誌、車距和其他障礙。實地研究需分別量測首次通報、車道可通行、應勤人員離開，以及流量恢復的時間。 [FHWA 事故管理績效定義](https://ops.fhwa.dot.gov/tim/preparedness/tim/performance_measures.htm)

## 配對與重播

兩組都用 0.1 秒步長和同樣五輛車。事故組的第一輛車從第 2 步起橫停於地面兩道中間，第 240 步清除。坡道同一平面投影位置比失能車高約 8.4 公尺，高架在地面上 8 公尺。失能車出現在路側光達回波，清除後從該位置移除。另一個行穿線案例驗證行人會在車身前等待，遠處同一動線上的失能車則不妨礙已在行穿線的行人完成穿越。

| 後方車輛 | 基準出場時間（秒） | 事故組出場時間（秒） | 延後（秒） |
| --- | ---: | ---: | ---: |
| 地面原車道 | 21.3 | 39.9 | 18.6 |
| 地面鄰道 | 19.6 | 39.9 | 20.3 |
| 高架 | 19.6 | 19.6 | 0 |
| 坡道 | 19.6 | 19.6 | 0 |

每步核對請求車數等於待入場、在場、已出場及已清除車數。這是一次指定清除時間的合成對照。實地傷害、事故恢復及二次事故率仍需各自用觀測資料驗證。

```powershell
node research/corridor-disabled-vehicle-demo.mjs
node research/corridor-disabled-vehicle-demo.mjs --export .\disabled-demo
node research/corridor-cli.mjs .\disabled-demo\manifest.json --actions .\disabled-demo\actions.jsonl
node --test research/corridor-disabled-vehicles.test.mjs
```

### 三車連環追撞對照

兩組使用相同的入場需求與 0.1 秒步長。事故組在 0.3 秒的交通快照後，把三車交給平面剛體模型。模型從該快照接續計算兩次追撞，分別發生於 1.947 秒與 2.428 秒。三車於 6.1 秒停穩，於指定的 24.0 秒清除。基準組以核心的一般跟車控制通過。

| 車輛 | 基準出場（秒） | 事故組出場（秒） | 延後（秒） |
| --- | ---: | ---: | ---: |
| 地面事故車後方來車 | 19.9 | 40.7 | 20.8 |
| 地面鄰道 | 19.6 | 19.6 | 0 |
| 高架 | 19.6 | 19.6 | 0 |

核心在 178 步標記後方來車受事故車阻擋，合計 17.8 秒。每步維持車數守恆。這組對照驗證事故事件、移動占用、停穩與清除可用同一份輸入記錄重現。碰撞參數和清除時間為合成案例設定。

```powershell
node research/corridor-moving-crash-demo.mjs
node research/corridor-moving-crash-demo.mjs --export .\moving-crash
node research/corridor-cli.mjs .\moving-crash\manifest.json --actions .\moving-crash\actions.jsonl
node --test research/corridor-moving-crash-demo.test.mjs
```

### 2、5、7 輛標準追撞

標準組從同一核心的入場快照交接至車輛物理端，前車制動停下，後續車輛依算出的碰撞時序接觸。物理端用固定 0.01 秒子步計算輪胎、接觸衝量和分區壓潰。車輛首次接觸後施以固定煞車指令。交通核心用 0.1 秒的姿態與原始接觸時間接收輸出，全部停穩後以合成設定於 24.0 秒清除。基準組按同一交通需求由核心跟車。地面鄰道與高架在三組皆於 19.6 秒通過，與各自基準相同。

| 事故車數 | 撞擊次數（含同車對再接觸） | 持續接觸紀錄 | 全數停穩（秒） | 車輛單區最大壓潰（公尺） | 事故車後方來車延遲（秒） |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 1 | 0 | 2.5 | 0.151 | 9.3 |
| 5 | 24 | 10 | 7.1 | 0.198 | 10.5 |
| 7 | 42 | 44 | 10.3 | 0.214 | 11.3 |

三組各有 1、4、6 個首次加入碰撞序列的接觸，並保存每車原位置、首次接觸所在幀的位置、停穩位置、兩種起點的淨位移及累計損傷。兩次重播的輸出在每組各 501 幀完全一致。車重、接觸材料和煞車時機為合成配置。壓潰量與位移可作介面、守恆和重播驗收，實車變形、人體傷害與實務事故發生率另需外部驗證。 [其他事故情境族群](incident-scenario-coverage.md)

表列接觸次數使用 10 毫秒物理子步。不同子步可能產生不同數量的反覆接觸。可從相同案例對照每個車對的首次接觸和停穩位置。 [潰縮、零件狀態與數值對照](vehicle-deformation-validation.md)

```powershell
node research/corridor-pileup-demo.mjs
node research/corridor-pileup-demo.mjs --vehicles 7 --export .\pileup-7
node research/corridor-cli.mjs .\pileup-7\manifest.json --actions .\pileup-7\actions.jsonl
```

## 輕碰撞車輛移離車道（`closed_loop.minor_contact_clearance`）

交通核心自己算出的碰撞（不是物理端送入的車輛）原本會永遠留在路上。場景可加 `closed_loop.minor_contact_clearance: { "after_ticks": N }`，省略時行為不變。條件是整起事故（以接觸連在一起的所有車輛與行人）同時滿足： 不能和 `contact_consequences: "record_only"`（車流驗證用，碰撞不留殘骸）同時使用。

- 沒有行人。沒有紀錄可以證明他沒受傷，整起事故留在原地。
- 機車騎士有核心算出的 `rider_outcome: "stayed"`（`crash_physics.bodies: "articulated-v1"`），之後也沒有離車。摔車、拋出、仍在倒下，整起事故留在原地，先前的 `stayed` 不算。沒有紀錄也留在原地：接觸速度低於 0.25 m/s（核心不視為撞擊）、沒開 `bodies`（`world-v1` 的騎士結果是抽樣，不算證據）、自行車（核心沒有算它的騎士）。紀錄不因機車被物理端移走而消失。符合時，機車連同騎士移除。
- 每個參與者的最大 delta-v 屬於既有的 `minor` 等級（小於 2.8 m/s）。

騎士沒離車的機車不會自己開走：它和其他事故車一樣停下，等到移除。「留在鞍上」來自假設值（單手握力 450 N、1.4 m/s、0.1 s 衝擊、騎士 70 kg），也不等於沒受傷。

符合時，仍可行駛的車（未超過既有的失能門檻：前部 0.15、後部 0.45、側面 0.4、delta-v 8.5 m/s，且沒有脫落車輪；失效零件只由物理端送入，那種事故本來就整起留下）在停住 N 步後移除，不能行駛的車留著。移除前又被撞，時間重新起算，同一事故的車一起走。事故的紀錄（能不能移、最後停住的時間）不因參與者離開而消失：物理端清除或交還其中一輛後，其餘仍照整起事故判定。由物理端接手的車，核心不知道其傷情，整起事故留在原地。核心移除之後，物理端對同一車再送一次 `physics.cleared` 會被接受而不做任何事（僅一次）；同一步由物理端清除時以物理端為準。對已離開的車送姿態或交還仍是錯誤，和任何清除之後一樣。移除時發出 `vehicle_cleared` 與 `despawn`，兩者的 `reason` 都是 `minor_contact_cleared`，不算完成旅次。車不會被移到車道或人行道上。只有 C++ 核心讀這個設定；JavaScript 引擎忽略它。

法源是道路交通事故處理辦法第 3 條第 1 項第 4 款與第 2 項（無人受傷且車輛尚能行駛者，定位拍照後移置不妨害交通處所），以及道路交通管理處罰條例第 62 條第 2 項。法條沒有給時間。實地匯入（`research/site-scenario.mjs`）預設 300 秒，是假設值：查到的唯一實測數字是加州高速公路故障車平均約 5 分鐘，情境不同。

實地匯入預設也開 `closed_loop.crash_physics`（`bodies: "articulated-v1"`），碰撞後的車、行人和騎士由核心計算；`--no-crash-physics`（或 `crashPhysics: false`）回到簡化路徑。限制：`crash_physics` 的路面只有乾燥一種，雨天和油污不影響碰撞後的滑行。

## 局部漏水、油污與清除

同步指令的 `physics.surface_patches[]` 可在目標步新增或以同一 ID 完整更新一塊局部路面，`physics.cleared_surface_patches[]` 可移除已存在的 ID。場景可同時更新事故車和路面，任一筆無效會拒絕同一步。同一 ID 在一步內只能出現一次。輸入的值由場景作者、量測資料或物理端提供。

```json
{
  "target_tick": 15,
  "physics": {
    "surface_patches": [{
      "id": "spill", "kind": "oil", "min_m": [10, -1.25, -0.25],
      "max_m": [85, 1.25, 0.25], "grip_scale": 0.25
    }]
  }
}
```

`kind` 接受 `oil`、`water`、`other`。另可填 `source_agent_id` 連至漏液來源。範圍為 ENU 公尺的三維長方體，含各軸下界且排除上界。`grip_scale` 為大於 0、最大為 1 的交通能力比例。在重疊區與背景天候取適用比例的最小值，按車身基準點及該步預估行程線段檢查，避免單步跨過狹窄污染帶時漏算。這是全步套用最低比例的近似，彎道內實際路徑、車輪各別接地、擦滑與漏液擴散由物理端評估。油污和漏水本身維持同一套感測器天候參數。

`observation.surface_patches` 在有有效區塊的幀輸出，附變更事件 `surface_patch_applied`／`surface_patch_cleared`。以下對照於 1.5 秒放入區塊，第 2.6 秒地面車的加速度由基準 2.4 降至 0.6 m/s²。9.0 秒清除後重新達到 2.4 m/s²，地面車比乾地晚 2.2 秒出場。地面鄰道與上方 8 公尺的高架均維持 14.1 秒出場。數值是合成路段的介面對照。實務驗證應按路面、速度、胎況及污染範圍量測。 [FHWA 路面摩擦量測](https://highways.fhwa.dot.gov/safety/proven-safety-countermeasures/pavement-friction-management)

```powershell
node research/corridor-surface-patch-demo.mjs
node research/corridor-surface-patch-demo.mjs --export .\spill-demo
node research/corridor-cli.mjs .\spill-demo\manifest.json --actions .\spill-demo\actions.jsonl
```
