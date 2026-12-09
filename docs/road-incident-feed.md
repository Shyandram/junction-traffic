# 突發道路中斷、山崩與地滑

共用交通核心可在執行途中接受斷橋、路面錯位、土石坍方或障礙物造成的分車道管制。物理端、事件腳本或實地紀錄提供事件發生時間、受影響的道路和可通行程度。核心依通報更新通行權、速度與路徑，保留原始事件供重播。斷橋可參考南方澳調查的事件時序。山區案例可參考蘇花公路的落石、土石流、雙向封閉及疏運。 [運安會南方澳調查](https://www.ttsb.gov.tw/1243/22385/23235/post) · [交通部蘇花路廊應變](https://www.motc.gov.tw/ch/app/data/view?id=14&module=news&serno=b774c2e8-54e6-443a-bdc0-426851e603d0)

## 程度和通行狀態

| 通報狀態 | 可用情境 | 核心行為 |
| --- | --- | --- |
| `reported` | 落石仍在路肩、緩慢地滑已觀測到，原通行空間仍可使用 | 記錄該步通報與量測。車輛沿原策略行駛。 |
| `restricted` | 清除部分土石後限速，或局部路面變形但依場景設定仍可通過 | 用 `speed_limit_mps` 對相關車道減速，提早從上游開始，直到車尾離開。限速區出現時已在區內的車依可用減速度降速。重疊限速取最低值。 |
| `closed` | 一條車道被阻擋、同向所有車道受影響、兩向中斷或橋面失去通行條件 | 在目標步關閉列出的車道。在分岔前可合法改道，無替代路則停等。仍在受影響車道的車保留原位並發布曝險。 |

強度依量測資料與影響範圍保存。可填路面上堆積深度 `debris_depth_m`、土石體積 `debris_volume_m3`、剩餘淨寬 `remaining_width_m`、邊坡位移 `slope_displacement_m` 或路面高程錯位 `surface_offset_m`。各值為大於等於零的有限公制數值，未知欄位省略。資料可按車道與時間分開提交。淨寬、深度和位移保留原值，通行分類由資料生產端或研究場景指定。地滑可從長時間位移突然轉為快速失穩，落石、土石流和緩慢滑動分別記錄。 [USGS 山崩機制](https://www.usgs.gov/programs/landslide-hazards/what-are-landslides-how-can-they-affect-me)

## 同步輸入

在 `synchronous-v1` 中，`physics.road_incidents` 新增或以相同 `id` 完整替換一筆事件。每筆至少包含 `id`、`kind` 和不重複的 `lane_ids`。類型可為 `bridge_failure`、`surface_failure`、`obstruction`、`landslide`、`slope_movement`、`rockfall` 或 `debris_flow`。省略 `effect` 時視為 `closed`。只有 `restricted` 可帶限速，且限速須大於零。

可選填 `lane_ranges`，例如 `[{ "lane_id": "span", "from_s_m": 18, "to_s_m": 27 }]`。里程從該車道行駛方向的三維中心線起點計算，起訖必須在車道長度內且起點小於終點。單一事件的每條車道至多設定一個範圍，`lane_ids` 中省略範圍者沿用整條車道。套用、觀測和清除事件都保留原範圍，可用兩筆事件表達同道兩處落石。

局部封閉在指定里程上占用整個車道寬度。車身已和封閉範圍重疊時保留原位，上游車在限制邊界前停等，已全數離開該範圍的車可繼續走。兩筆封閉重疊時，各自保留直至清除。整段封閉會更新 `closed_lane_ids` 並參與全車道路徑選擇，局部占道則用個別事件和里程範圍呈現。若要讓路由在上游分岔改道，可依路網語意把受影響的區間建成獨立車道段。

局部限速按到達前方起點的可煞停距離預先減速，車尾離開區間後才解除該筆限速。多筆限制與原有標示速限一起評估，從較嚴格的速度上限。

```json
{
  "target_tick": 20,
  "physics": {
    "road_incidents": [{
      "id": "slope-event",
      "kind": "landslide",
      "lane_ids": ["span"],
      "effect": "restricted",
      "speed_limit_mps": 3,
      "measurements": { "debris_depth_m": 0.15, "remaining_width_m": 3.1 }
    }]
  }
}
```

用 `physics.cleared_road_incidents: ["slope-event"]` 清除目前存在的事件。路況、表面抓地力、碰撞及物理接管可在同一步送入，任一筆無效都會拒絕整步。關閉以既有車道 ID 為單位。要只影響一小段，場景地圖可預先拆出橋跨、洞口或邊坡路段。同一地點的高架和橋下道路分別指定。多筆事故與原有定時封閉取聯集，最後一個封閉原因解除才重開。另有通行限制時，同車道可在重開後繼續限速。

有生效項目時，`observation.road_incidents` 提供事件列表，`closed_lane_ids` 提供當步實際封閉。變更事件為 `road_incident_applied` 和 `road_incident_cleared`。車身已進入事故車道時，`road_incident_exposure` 保留代理與事件 ID。核心把尚未交接的曝險車暫留原位置，`wait_reason` 為 `road_failure`，施加的狀態帶 `reason: "road_failure_hold"`。這是交通隔離狀態。研究車身、路面或滑移受力時，應用 `physics.moving` 接管該車並回報位移。模型目前以車道通阻為單位，土石運動、橋面結構及可見的災害幾何由物理端提供。部分復原可用共享單線做雙向輪放。 [事故車接管](disabled-vehicle-feed.md) · [事故處置及輪放](incident-response-and-freeway.md)

## 混合車流對照

合成場景有同平面投影、相差 8 公尺的上下層道路，上下各有六輛汽機車。上層從第 1.0 秒收到地滑通報，第 2.0 秒設 3 m/s 限速。封閉組於第 3.6 秒封閉全部受影響車道，第 14.0 秒降回限速，第 18.5 秒清除。各組使用相同需求、地圖及 0.1 秒步長。

| 對照組 | 上層平均延誤 | 上層最大延誤 | 上層尖峰停等 | 改道車 |
| --- | ---: | ---: | ---: | ---: |
| 開放基準 | 0 | 0 | 0 | 0 |
| 限速 | 8.68 秒 | 9.4 秒 | 0 | 0 |
| 橋跨封閉、替代道路可用 | 2.5 秒 | 2.5 秒 | 0 | 6 |
| 橋跨及替代道路封閉 | 12.55 秒 | 13.2 秒 | 6 | 0 |

四組各完成 12 筆旅次，橋下六輛的出場時間逐車相同。匯出後各重跑兩次，每組 451 幀逐位元相同。數值驗證交通行為與重播。實地對照需明確標定災害範圍、車道解封時間、可用替代路、到達需求及恢復期間的速度。

```powershell
node research/corridor-road-incident-demo.mjs
node research/corridor-road-incident-demo.mjs --variant held --export .\landslide-held
node research/corridor-cli.mjs .\landslide-held\manifest.json --actions .\landslide-held\actions.jsonl
node --test research/corridor-road-incidents.test.mjs
```

### 橋上已有車時封閉

`occupied` 使用同一張地圖與相同的 12 筆需求。第 6.6 秒通報橋跨封閉時，`upper-0` 已在橋上，回放同時記錄 `road_incident_exposure`、`wait_reason: "road_failure"` 及 `applied_actions` 中的 `road_failure_hold`。第 14.0 秒解除後，同一輛車恢復行駛。後續五輛上層車走替代道路，下層六輛的出場時間與開放基準一致。這個案例測的是封閉、隔離和恢復時序。

## 局部落石與整段封閉對照

當局部封閉落在單線輪放的入口漸變段，對向救援車也會在停讓線外等候。清除後，管制仍等待該通道設定的清空時間，再放行。若同一段另有平交道，入口落石造成的管制占用不會列入列車與車輛衝突，即使通報 ID 和車輛 ID 相同。已越過單線停讓線、車身仍在軌道路段之外的車，也不列入衝突。可執行 `node --test research/corridor-single-lane.test.mjs research/corridor-rail-crossing.test.mjs` 核對兩類事件。

同一座橋在第 0.4 秒封閉，第 10.4 秒清除。比較橋面里程 18–27 公尺的 9 公尺局部封閉，以及長 40 公尺的整段封閉。兩組與無事故組均使用相同到達需求、橋面與下層道路。

| 車輛離場時刻 | 無事故 | 局部封閉 | 整段封閉 |
| --- | ---: | ---: | ---: |
| 同一車道上已在下游的車 | 8.1 秒 | 8.1 秒 | 19.8 秒 |
| 車身已與落石範圍重疊的車 | 10.0 秒 | 21.6 秒 | 21.6 秒 |
| 尚在上游的車 | 12.1 秒 | 23.5 秒 | 23.7 秒 |

三組均完成 6 筆旅次，兩輛下層道路車的離場時刻一致。案例隔離通報里程對停等範圍與延誤的影響，實地阻塞長度、剩餘通行寬度與清除時間另依現地資料設定。

```powershell
node research/corridor-road-incident-demo.mjs --compare-local
node research/corridor-road-incident-demo.mjs --variant local --export .\local-rockfall
node research/corridor-cli.mjs .\local-rockfall\manifest.json --actions .\local-rockfall\actions.jsonl
```

## 清障後的車流恢復

另用相同路網、車種與到達時刻比較無事故基準、立即重開、限速重開和二次封閉。上層有 36 筆旅次，下層有 9 筆，兩層的占用分開。橋面於 12 秒封閉，46 秒開始重開。限速組以 3 m/s 開放至 62 秒。二次封閉組於 52 至 60 秒再封閉，並保持原定的 62 秒解除限速。

報告分記解除封閉、首個車心進入橋面、解除限速、上游隊列回到基準，以及累計離場量追平的時間。隊列從橋面入口向上游追蹤，計入速度不高於 2 m/s、相鄰車身淨距不高於 6 公尺的連續車列，另計待入場的上層車。排隊長度只使用有位置的車，量測尾端碰到上游邊界的步數另列。恢復的判定需要橋面全面開放，隊列車數與長度均不高於同一步的無事故基準，且累計離場量已追平。這些條件須連續滿足 20 個 0.1 秒樣點，報告保存開始與確認時刻。

| 同批車流 | 首車進橋（秒） | 全部解除限制（秒） | 確認後可追溯的恢復時刻（秒） | 最高隊列車數 | 上層車平均額外延誤（秒） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 立即重開 | 46.9 | 46.0 | 118.1 | 13 | 14.7 |
| 限速重開 | 46.9 | 62.0 | 125.7 | 13 | 23.1 |
| 限速重開後二次封閉 | 61.9（第二次放行） | 62.0 | 130.1 | 17 | 27.2 |

立即重開組在 47.0 秒已觀測到入口前的連續低速隊列回到基準，但累計離場量仍落後。二次封閉組首次重開後也曾看到車輛通過，因恢復前再次封閉，報告把該段標為 `reclosed`。只限制部分通行的事件也會從首次限制開始計時。仍在限制期間的通過列入交通量，待解除限制後才開始判定恢復。部分限制若升為全閉，起點沿用原限制時間；若全閉後已部分放行又再封閉，另開一段。資料開頭已封閉或受限、末尾尚無法確認恢復，以及缺少隊列取樣時，各自保留截尾或缺測欄位。所有試驗各完成 45 筆旅次，9 輛下層車逐車離場時刻一致。

延誤是與無事故基準逐車比較。這是數值場景的政策對照。現地選擇重開與限速方式仍取決於結構檢查、車道容量、需求及測站範圍。

```powershell
node research/corridor-incident-recovery-demo.mjs
node research/corridor-incident-recovery-demo.mjs --variant reclosure --export .\bridge-reclosure
node research/corridor-cli.mjs .\bridge-reclosure\manifest.json --actions .\bridge-reclosure\actions.jsonl
```

```powershell
node research/corridor-road-incident-demo.mjs --variant occupied --export .\bridge-occupied
node research/corridor-cli.mjs .\bridge-occupied\manifest.json --actions .\bridge-occupied\actions.jsonl
```
