# 脫落零件與外來障礙物

外部物理端可用同步步進回報脫落車輪、散落貨物或突然進入道路的障礙物。核心保存與原車分開的物體 ID、三維位置和姿態，將移動物體掃過的空間納入當步占用。是否脫落、滾行、再撞或停穩由物理端判定。道路救援資料可另記封閉、移除和流量恢復的時間。 [FHWA 路面散落物與事故處置](https://ops.fhwa.dot.gov/publications/fhwahop10014/s4.htm)

## 同步回報

`physics.objects` 可在任意目標步新增或更新障礙。每筆有 `id`、`kind`、`physics_state`、ENU 底面參考點 `position_m`、`yaw_rad` 及三個公尺尺寸。可選填 `pitch_rad`、`roll_rad` 及 `mass_kg`。移動中必須送三軸 `velocity_mps`，停穩時速度為零。以 `physics.cleared_objects` 清除物體 ID。

```json
{
  "target_tick": 2,
  "physics": {
    "disabled": [{
      "agent_id": "damaged", "position_m": [48, 3.5, 0], "yaw_rad": 0,
      "damage": { "disabled": true, "components": [{ "id": "wheel-right", "kind": "wheel", "state": "detached" }] }
    }],
    "objects": [{
      "id": "loose-wheel", "kind": "detached_component", "physics_state": "moving",
      "position_m": [51, 3.5, 0], "yaw_rad": 0, "velocity_mps": [3.8, -2.4, 0],
      "length_m": 0.7, "width_m": 0.25, "height_m": 0.7, "mass_kg": 18,
      "source_agent_id": "damaged", "source_component_id": "wheel-right"
    }]
  }
}
```

- `detached_component` 須指向同一步或先前物理觀測中標成 `detached` 的車輛零件。一個來源零件只建立一個物體。一般散落物使用 `debris`，突入障礙使用 `obstruction`。物體 ID 和已登錄的車輛、行人及其他物體共用識別空間，清除後也不在同一趟模擬重用。
- `moving` 每步須回報，或改為 `settled`、明確清除。停穩後會保留最後一幀姿態，後續若再次撞動也能改回 `moving`。尺寸和姿態可更新。資料驗證、占用與分離關係一併提交。若新姿態和仍由交通核心控制的車輛重疊，該步會拒絕，可在同一步把碰撞車交由物理端接管並回報接觸。
- 用 `physics.contacts` 的 `kind: "object"` 連接物體 ID 和參與者。在首次回報物體的同一步記錄接觸時，用 `contact_time_basis: "target-step"` 表示時間在該物理步內。子步撞擊與質量帳由外部物理端提供。首次回報包含當步終點，之後已知相鄰兩個姿態才計算掃掠。
- `observation.physics_objects` 與 `observation.agents` 分開，避免把物體算作旅次。回報 `physics_object_spawned`、`physics_object_motion`、`physics_object_cleared`。終點有 `blocked_lane_ids`，步進更新另有 `swept_blocked_lane_ids`。光達與雷達以終點三維外框為實體，可遮擋後方目標。走廊觀測台和 SVG 重播可顯示物體。受擋的車等候原因為 `road_object`。

## 坡面落物與分層占用

合成模型以重力求出飛行軌跡和撞擊時間。碰到單一坡面時移除法向速度，保留切向分量，之後按坡度及庫侖摩擦求出滑行與停止。物體保持朝向，模型可輸出近地法向速度、衝量、耗散能量及三維姿態。彈跳、旋轉、破碎及落物與移動車輛的碰撞求解留待後續。

在 700 公斤的合成落物案例中，釋放後 0.874 秒撞到坡面，法向衝量約 5,667 N·s，耗散 22.94 kJ。水平投影已到行車範圍時，有兩個影格仍因高度保有道路淨空。接下來只阻擋地面道路。移除後兩趟地面車分別比基準晚 8.9、6.4 秒離場，兩趟高架車的離場時刻相同。標準 CLI 的兩次離線輸出共 401 幀，逐位元組一致。 [物理解析測試](../physics/falling-object.test.mjs) · [分層占用測試](../research/corridor-falling-object.test.mjs)

```powershell
node research/corridor-falling-object-demo.mjs
node research/corridor-falling-object-demo.mjs --variant fall --export .\falling-object
node research/corridor-cli.mjs .\falling-object\manifest.json --actions .\falling-object\actions.jsonl
```

## 可重跑的脫落車輪案例

兩組都有同樣的三筆車輛需求與事故車失能回報。脫落物組從物理回報加入一顆 18 公斤車輪，以現有平面剛體模型的固定地面阻力產生位移。物體從鄰道掃入地面主線，第 2.4 秒出現首筆相符的路側光達回波，第 3.2 秒停穩，第 18.0 秒清除。輪胎橡膠、實際滾動姿態及從原車脫落時的受力仍需外部解算。

| 觀測 | 基準 | 脫落物組 |
| --- | ---: | ---: |
| 地面後車出場時間 | 19.6 秒 | 32.7 秒 |
| 高架車出場時間 | 19.6 秒 | 19.6 秒 |
| 地面後車因物體停等 | 0 | 10.1 秒 |
| 車輛清除數 | 1 | 1 |

一個獨立測試回報車輪與後車的二次碰撞，核對物體與失能車保留各自 ID 並共同占道。匯出再跑兩次，501 幀和事件逐位元相同。案例中的尺寸、阻力與外部清除時間為合成設定，實地對照需要量測脫落點、車輪移動與停止位置、後車反應及清除時間。

```powershell
node research/corridor-detached-wheel-demo.mjs
node research/corridor-detached-wheel-demo.mjs --export .\detached-wheel
node research/corridor-cli.mjs .\detached-wheel\manifest.json --actions .\detached-wheel\actions.jsonl
node --test research/corridor-physics-objects.test.mjs
```
