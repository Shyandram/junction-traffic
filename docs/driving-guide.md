# 開車指南

兩種讀者：在 Studio 裡自己開車的人（第 1 節），和透過 `junction-av-v1` 開車的程式（第 2 節）。寫程式的人直接從第 2 節開始，前兩小節照做約十分鐘。

先講清楚沒有什麼：

- **沒有相機影像。** 程式拿到的是欄位（位置、車道、燈色等），不是畫面。
- **沒有感測器雜訊。** 位置、速度、燈色都是模擬裡的真值。只有雷達的定義可以另外要求量測誤差（假設規格，見 [車種與感測器設計](actors-and-sensors.md)）；Studio 掛的那支雷達沒有開，在真實地點上也沒有測過這個誤差。
- **沒有用實地資料驗證過。** 車流、號誌時制、路權判斷、車輛動力學都不能當成現場的樣子。畫面上的「未經獨立驗證」就是這個意思。

需要 C++ 核心和 Node 24。

## 1. 在 Studio 裡開車

### 開到可以按「開始」

1. 在起始頁或世界地圖點一個地點，按「開啟」。
2. 出現選址預覽後按「執行場景」，等重播開啟（小地點幾秒，大地點可能一兩分鐘）。
3. 按左下角「駕駛一輛車」。
4. 在清單或地圖上選入口（藍圈）和出口（橘圈），或用預設（預設穿過這個地點）。再選「其他車流」和「操控方式」。
5. 按「開始駕駛」。程式會先把其他車流跑到穩定，可能要幾十秒。
6. 按 ▶（或空白鍵），車才會動。

有分時段管制的地點（台北、新竹、St Albans）在「其他車流」選「示範（固定旅次）」時，管制按平日 11 時判定（假設值）。

**畫面。** 有顯示卡的瀏覽器開真實地點就是擬真畫面；只有軟體繪圖、顯示卡啟動擬真畫面失敗，或你之前選過「簡化」時才是簡化畫面。面板上寫著目前是哪一種（和原因），旁邊的按鈕可以換；換過一次就記住。「駕駛輔助」和「環景俯視」兩個視角不論哪一種都是示意畫面（扁平的道路和灰色方塊），要看實景用第一人稱（開始駕駛時的視角）或「跟隨」。

### 兩種操控方式（開始後不能換）

車速、速限、目標速度和前車速度照地點的國家顯示：英國、美國是 mph，其他地方是 km/h。右邊的分析圖表仍是 km/h。

**照路線開。** 一開始由模擬代開，會依號誌和前車停走。你按任何一個速度控制後就換你開：**紅燈、停車標誌、前車都不會替你煞車**。「交還給模擬」可以還回去。

| 鍵 | 作用 |
| --- | --- |
| ↑ ↓ | 按住加速、煞車 |
| + - | 調目標速度（一次 5；英國和美國的地點是 mph，其他地方是 km/h；途中碰到速限會先停在速限） |
| ← → | 換左、右車道（只有可以換的地方；不能換時面板寫原因） |
| [ ] | 在車道內往左、往右靠 |
| H | 交還給模擬 |

**方向盤與踏板。** 車一開始就是你的，沒有任何代駕。

| 鍵 | 作用 |
| --- | --- |
| ← → | 按住轉向 |
| ↑ | 油門（放開車會滑行） |
| ↓ | 煞車 |

手把的接法沿用瀏覽器的標準配置；沒有用實體手把測過。手機上用畫面下方的按鈕；沒有用實體手機測過。

### 換道

只有同方向有兩條以上車道、中間是虛線、路段夠長、而且換過去仍到得了出口的地方才能換。清單上的地點裡，新竹車站一帶有；很多地點整趟都換不了，這是正常的。想練換道：新竹車站一帶，入口選「東大路一段（東北側進來）第 1 車道」、出口選「西側無名道路，往西・第 1 車道」、車流「離峰夜間」，按開始後往前開一小段（途中可能先停紅燈；實測在出發約 70 公尺處）「換左」就能按，按下去回「開始換道」。面板寫「可以」是模擬核心當下的判斷（虛線快到盡頭或旁車太近時會寫出原因，按鈕按不下去）。出入口清單上，寫著「途中可換道」的組合才換得了。

### 結束、儲存、重播、換地點

- 抵達出口、碰撞、停住太久（180 秒前進不到 1 公尺）或時間到，這趟就結束。畫面留在車子離開的地方，結果寫在右邊面板（手機在上方那一列）。
- 「結束並看重播」：存檔並立刻播放。「儲存重播」：只存檔。「不儲存離開」：丟掉。
- 再開一趟：看完自己的重播後按左下角「再開一趟」（從清單打開的舊手動駕駛重播沒有這個按鈕，請回到原地點的重播）。換地點：按左上角「首頁」。

## 2. 用程式開車（`junction-av-v1`）

協定、訊息格式和錯誤碼見 [port/README.md](../port/README.md)；真實地點的欄位和各項資訊怎麼算出來的見 [設計文件](superpowers/specs/2026-12-25-drive-real-places-design.md)。這裡只列開一趟車需要知道的。

### 十分鐘上手

需要：這個 repo 的 git 工作目錄、Node 24、CMake 與支援 C++20 的編譯器、Python 3（範例只用標準函式庫）。

```
cmake -S native/core -B build/native-core -DCMAKE_BUILD_TYPE=Release
cmake --build build/native-core -j 4
export JUNCTION_CORE_CLI=$PWD/build/native-core/junction_core_cli
export JUNCTION_NODE=$(which node)          # node --version 要是 24
python3 port/python/examples/drive_place.py place-chicago-pilsen
```

跑完會印出入口、出口、途中狀態和 `end: goal_reached`。要換成自己的程式，照抄這支範例，改掉送動作那一行。

協定：`node port/server.mjs` 從標準輸入讀一行 JSON，回一行 JSON。順序是 `hello`、（可選）`describe`、`reset`、重複 `step`、`close`。一步是模擬的 0.1 秒。

### 先問有什麼可以開

```json
{"type":"hello","id":1,"protocol_version":"1.0"}
{"type":"describe","id":2}
{"type":"describe","id":3,"place":{"id":"place-chicago-pilsen"}}
```

第一個 `describe` 回 `places`：每個地點的代號和 Studio 表單在那裡用的車流 `traffic`。第二個回那個地點的 `entries`、`exits`、`routes`（不用換道就走得到的入口和出口組合，含長度 `length_m`）和 `traffic`。比車身短的入口（號誌地點）和走不出去的車道不列。列出的入口只表示核心接受它：路上很塞時自車可能 300 秒都擠不進去（見「怎麼結束」的 `engine_error`；Hammersmith 在 `normal` 有三個入口會這樣），這時換 `describe` 回的 `traffic`、換入口或換 `seed`。

### 開一趟

```json
{"type":"reset","id":4,"place":{"id":"place-chicago-pilsen","seed":3,"traffic":"normal","visibility":true}}
```

`entry`、`exit` 不給就用穿過路口的最長路線。`traffic` 是 `none`（沒有別的車）、`trips`（固定幾台）、`quiet`、`normal`、`peak`；不給是 `normal`，要和 Studio 畫面一樣就用 `describe` 回的那個。要踏板操控就在 `reset` 最外層加 `"action_level":"pedals"`。`reset` 回覆時車已在路上。之後每步：

```json
{"type":"step","id":5,"tick":1,"action":{"max_speed_mps":13.9}}
```

`tick` 從 1 起每次加 1。非致命錯誤回 `{"type":"error",...}`，不前進。

### 每步拿到什麼（`obs`）

| 要知道的 | 欄位 |
| --- | --- |
| 位置、朝向、速度 | `ego.position_m`、`ego.yaw_rad`、`ego.speed_mps`、`ego.velocity_mps` |
| 車道與路線上的位置 | `ego.lane_id`、`ego.s_m`、`route.route_s_m`、`route.remaining_route_m`、`ego.lateral_offset_m` |
| 速限 | `route.speed_limit_mps`、`route.speed_limit_basis`（`map` 地圖標示，`assumed` 推定）、`route.speed_limits_ahead` |
| 停止線 | `route.stop_line.distance_m`（從車頭起算；`null` 是前面沒有） |
| 燈號 | `route.signal.state`、`.distance_m`。剩餘秒數只有 `signal_timing: true` 才有 |
| 路權 | `route.junction.priority`（`has` 不用讓、`yields` 要讓、`unknown` 沒排先後）、`.basis`、`.control`、`.turn`、`.traffic[]`。它只敘述規則，不會說「現在可以走」。燈號路口的值只講轉向讓行，不含燈色 |
| 前車、鄰車道 | `route.leader`、`route.lanes_beside[]` |
| 能不能換道 | `route.lane_change_options[]`（空陣列就是現在不能） |
| 行穿線與行人 | `route.crosswalks`（`reset` 沒開 `pedestrians` 時是 `null`：沒載入，不是沒有） |
| 周圍的車、看得到與否 | `objects[]`；開了 `visibility` 後有 `visible`、`hidden_by` |
| 雷達 | `range_measurements`（要在 `place.range_sensors` 掛上去；定義的例子見 `port/place.test.mjs`） |
| 偏離路面（踏板） | `ego.on_route`、`ego.off_road`、`ego.steer_rad`（實際轉角） |

預設只給駕駛可能知道的：沒有他車的意圖和等待原因，燈號只有前面那一個。`place.ground_truth: true` 全部照給。

### 車為什麼停著

`obs.route.wait_reason` 是核心現在不讓自車前進的原因（`null` 是沒有）。常見的值，和可以再看哪個欄位：

| 值 | 意思 | 看哪裡 |
| --- | --- | --- |
| `queue` | 跟著前車排隊 | `route.leader`（`gap_m`、`speed_mps`） |
| `signal` | 紅燈或黃燈 | `route.signal.state` |
| `stop_sign`、`all_way_stop`、`junction_stop` | 要先停妥，或還沒輪到 | `route.junction.control` |
| `yield` | 在讓別人 | `route.junction.traffic[]`（`give_way` 為 `true` 或 `null` 的那些）。停車再開的停止線和路口太近時，下一個路口的車也列在這裡。一段等待的最後一兩步可能一台都沒列：對方剛通過 |
| `conflict`、`path_conflict` | 路口內另一條路徑上有車 | `route.junction.traffic[]`、`objects[]` |
| `merge_queue` | 併入點被別台占著 | `objects[]` |
| `downstream_queue` | 出口那一側放不下整台車 | `route.leader`、`objects[]` |
| `pedestrian_crossing` | 行穿線上有人（`reset` 要開 `pedestrians`） | `route.crosswalks` |
| `disabled_vehicle` | 前面是故障或撞停的車 | `objects[]` |
| `queue_start_response` | 前車剛起步，還在反應時間內 | 自己會消失 |

`route.waiting_for`（沒在等是 `null`）說在等誰：`reason`（同上表）、`vehicle_id`（核心說得出是哪一台時）、`light`（紅燈時）、`movement_id`（在路口規則下等時）、`text`（和 Studio 「自車資訊」的「停等原因」同一句話）。看不到的車不給代號，改給 `unseen_vehicle: true`（`ground_truth: true` 一律給）。`movement_id` 是擋住車的那一條規則所在的動向，可能比 `junction.movement_id` 晚一個：車頭已過第一個路口的終點、停在下一個動向的停止線上，而車身還在第一個路口時，`junction` 仍是第一個（兩個路口的車都列在 `traffic`）。等的那台車不一定在 `junction.traffic` 裡：他可能已經開上出口車道、車尾還在路口裡，或是跟你從同一條車道進路口、往別處轉。路口讓行、衝突這類等待有時指不出單一一台車（沒有號誌也沒有路口規則的簡單路段上，核心走批次計算，讓行和衝突一律不指名），這時只有 `movement_id`，看 `junction.traffic`。

車還沒上路，沒有「看不看得到」可言：這個訊息裡的車號不論 `ground_truth` 一律寫出。300 秒內進不了場的 `engine_error` 訊息後面接著原因和次數，例如 `what kept it outside: entry_gap 2100 ticks, …`：`entry_queue`（同一入口前面還有車排隊；寫成 `entry_queue>entry_…` 時後半是排第一的那台進不去的原因）、`entry_occupied`（入口被占住）、`entry_no_room_to_stop`（入口前方太近）、`entry_speed_limit`、`entry_in_path`（有車的路徑正通過入口）、`entry_gap`（有車正要用這個空檔）、`entry_cuts_off`（上游來車煞不住）、`entry_merge_reserved`。

### 換道

`route.lane_change_options[]` 每一列有 `zone_id`、`accepted` 和（不接受時）`refusal`。只在 `accepted` 為 `true` 時送 `lane_change_zone_id`；回覆的 `applied.lane_change_request.status` 是 `started` 或 `deferred`（附 `reason`），開始和完成另外寫在 `events`（`lane_change_start`、`lane_change_end`）。`deferred` 的要求不會排隊：等清單上 `accepted` 變 `true` 再送一次。清單的 `refusal` 和回覆的 `reason` 是同一套詞：`unavailable_zone` 是這個換道區現在不歸這台車（不在它的起點車道、換過了、或正在換），`outside_maneuver_window` 是還沒到虛線。2026-12-26 起進場那一步清單也寫 `outside_maneuver_window`（以前寫 `unavailable_zone`）；兩個詞都沒有改名。狀態在兩步之間改變時，清單和下一步的回覆仍可能不同。

### 可以下什麼指令

**照路線（預設，`L0`）。** `action` 是 `null` 就由核心代開。

| 欄位 | 意思 | 紅燈與前車 |
| --- | --- | --- |
| `max_speed_mps` | 速度上限 | 核心照樣替你停、跟車 |
| `target_speed_mps` | 目標速度 | **不替你停** |
| `acceleration_mps2` | 直接給加減速（不能和上面兩個一起送） | **不替你停** |
| `lateral_target_m` | 車道內偏移，左正 | 無關；要維持就每步都送 |
| `lane_change_zone_id` | 換道，值取自 `route.lane_change_options[].zone_id` | 無關 |

**踏板（`action_level: "pedals"`）。** `{"steer_rad":0,"throttle":0.3,"brake":0}`。`steer_rad` 是輪胎轉角（左正），超過最大轉角會截掉，轉動速度有上限；`throttle`、`brake` 0–1。省略的欄位沿用上一次，所以放開要明講 0。沒有任何代駕。違規寫在回覆的 `events`：`vehicle_signal_violation`、`stop_sign_violation`、`right_of_way_violation`。細節見 [port/README.md](../port/README.md#方向盤與踏板介面端要做什麼含-studio-即時駕駛)。

### 一趟怎麼結束

回覆的 `terminated` 或 `truncated` 為真時結束，原因在 `end_reason`：

| `end_reason` | 意思 | 旗標 |
| --- | --- | --- |
| `goal_reached` | 走完路線到出口 | `terminated` |
| `ego_collision` | 自車有接觸 | `terminated` |
| `ego_blocked` | 180 秒內前進不到 1 公尺 | `truncated` |
| `time_limit` | 場景時間到 | `truncated` |
| `scenario_ended` | 核心把車移出場景 | `truncated` |

`engine_error` 是錯誤回覆（不是 `end_reason`），例如自車 300 秒內進不了場；可以重新 `reset`。Python 的 `Client` 遇到 `engine_error` 是丟例外 `JunctionPortError`（連線仍在），不是回傳 `{"type":"error"}`，兩種都要接。

碰撞時 `end_detail` 給類型、對方代號、相對速度和嚴重度；`events` 裡有 `contact`。**介面不判定責任**：要自己存下碰撞前幾秒的 `ego` 和 `objects` 來判斷。

### 用 Python 的 gymnasium 介面（`junction_gym`）

需要 `gymnasium>=1.0`、`numpy`、Node 24 和 C++ 核心。地點用 `place=`（欄位同 `reset`），`reset(seed=k)` 換種子。

```python
import junction_gym
env = junction_gym.make(action_mode="target_speed", place={"id": "place-chicago-pilsen", "traffic": "quiet", "visibility": True})
obs, info = env.reset(seed=3)
obs, reward, terminated, truncated, info = env.step(env.action_space.sample())
env.close()
```

#### 怎麼開（`action_mode`），以及核心還替你做什麼

| `action_mode` | 動作空間 | 送出的欄位 | 核心仍然做的事 |
| --- | --- | --- | --- |
| `discrete`（預設）、`continuous` | `Discrete(5)`／速度上限 0–40 | `max_speed_mps`、換道 | **跟車、停紅燈、停車再開、讓行都是核心做的**，程式只壓低速度上限 |
| `target_speed` | `Box` 0–40 m/s | `target_speed_mps` | 不跟車、不停燈號和停車標誌。核心仍沿路線轉向、把加減速限在車子做得到的範圍，匯流仲裁和無號誌無標線路口的速度上限仍會套在車上 |
| `acceleration` | `Box` −8–2.4 m/s² | `acceleration_mps2` | 同上；煞車限在車子做得到的範圍。核心本身**不限**正的加速度，2.4 是這個空間設的上界（核心轎車的加速度） |
| `acceleration_lateral` | `Dict{acceleration, lateral ±2 m, lane_change 0 不換／1 左／2 右}` | `acceleration_mps2`、`lateral_target_m` 或 `lane_change_zone_id` | 同上；橫移限在車道內（路口裡回到中心），換道只在核心判定可以時送出，由核心完成。送換道的那一步不送橫移。要求換道（`lane_change` 非 0）時不送橫移，車回到車道中心，核心可以換就換；沒要求而橫移非 0 時，觀測的 `lane_change` 是 0 |
| `pedals` | `Box` [轉角 rad, 油門, 煞車] | `steer_rad`、`throttle`、`brake` | 什麼都不替你做；車由它自己的車輛模型推動 |

只有 `pedals` 是整台車交給程式。`target_speed`、`acceleration`、`acceleration_lateral`、`pedals` 限真實地點。每一步都要給值：省略縱向欄位，速度就回到核心手上。

#### 陣列觀測（真實地點；合成場景不變）

原有的 `ego`、`objects`、`objects_mask` 之外：

| 鍵 | 內容（依序） |
| --- | --- |
| `route`、`route_mask` | 路線前方的點，車身座標（x 前、y 左），從車身中心旁起每 5 公尺一點到 100 公尺，共 21 點；路線快到盡頭時後面的點 mask 為 0 |
| `stop_line` | present, distance_m |
| `light` | present, distance_m, red, yellow, green, flashing_red, flashing_yellow（燈號熄滅時五個都是 0） |
| `speed_limit` | present, limit_mps, from_map（0 是推定值）, next_present, next_distance_m, next_limit_mps |
| `leader` | present, gap_m, speed_mps |
| `junction` | present, distance_m, inside, 管制 6 格（signal, stop, all_way_stop, yield, unsignalized, none）, 轉向 4 格（straight, left, right, u_turn）, gives_way, has_priority, must_stop（要先停妥：停車再開，或路權法規要支道停車、現場沒有標誌的路口） |
| `lane_change` | left, right：核心現在肯換過去是 1 |
| `own` | speed_mps, steer_rad（踏板以外是 0）, lateral_offset_m, on_route, beyond_road_m |
| `objects_visible` | 每個物件看不看得到 |

**沒有的值怎麼表示：** 該陣列全部是 0，第一格 `present` 為 0。行人沒有尺寸，長寬填 0。

**看不到的車。** `place.visibility: true` 時，預設 `unseen="omit"`：看不到的物件不在 `objects` 裡。`unseen="mark"` 則留著，`objects_visible` 為 0。兩種設定下，看不到的前車都不出現在 `leader`。沒開 `visibility` 時什麼都看得到。仍會漏出兩處：`lane_change` 是核心用全部車輛判斷的；`info["obs"]`（原始觀測，`raw_obs=False` 可關掉）裡看不到的車只有標記，`route.leader` 等欄位也沒有遮。

#### 出了什麼事（`info`）

每一步都有這幾個布林值，事發那一步為 `True`：

| 鍵 | 意思 |
| --- | --- |
| `collision` | 自車開始和別的車、人或物接觸（只在開始那一步；輕微容許碰觸 `tolerated_touch` 不算，仍在 `events`） |
| `red_light` | 紅燈時越過停止處（紅燈可右轉的地方，停妥後右轉不算） |
| `stop_sign` | 停車再開、閃紅燈，或臺灣／依路權等級要求支道停車的無號誌路口，沒有停妥就通過（停妥：車頭在路口起點前 3 公尺內、速度 ≤ 0.1 m/s，沿用核心的假設值） |
| `right_of_way` | 該讓而沒讓（**只有 `pedals` 會判**） |
| `off_road` | 車身中心開始超出道路（只有 `pedals` 出得去） |

`info["incidents"]` 是同樣內容的明細，`info["judged"]` 是這一步**有在判**的種類。沒列在 `judged` 的種類，`False` 不代表沒有違規：非踏板模式不判讓行（核心沒有把它的讓行判斷交出來）；踏板模式離開路線超過 5 公尺（`on_route` 為 `False`）時不判燈號、停車和讓行。不讓行穿線上的行人，任何模式都不判。非踏板模式的紅燈和停車是介面判的（紅燈用核心的通過事件和自車看到的燈色，停車用車頭在那一步的前後位置），踏板模式用核心自己的事件。協定上是 `step_result.incidents`、`judged`（只有真實地點）。

#### 碰撞要不要結束

預設 `end_on_collision=True`（協定 `options.end_on_collision`）：第一次接觸就 `terminated`，`end_reason` 是 `ego_collision`，和之前相同。設 `False` 時回合繼續，碰撞仍照樣回報。注意：撞車後核心的碰撞物理可能接手這台車（`obs.ego.physics_state`，例如停定的 `settled`），之後送的動作沒有作用，回合要到受阻或時間到才結束。預設結束就是因為這樣。

#### 平行跑

用 gymnasium 自己的向量環境，不需要別的東西。每個環境各有一個 Node 程序和一個核心程序。

```python
import functools
from gymnasium.vector import AsyncVectorEnv
venv = AsyncVectorEnv([functools.partial(junction_gym.make, place=PLACE, action_mode="pedals", raw_obs=False) for _ in range(4)])
venv.reset(seed=11)   # 各環境依序用 11、12、13、14
```

`reset(seed=k)` 之後，或 `place` 沒寫 `seed` 時，不給種子的重開（包括向量環境的自動重開）從 dev 種子裡抽新的；`place` 寫了 `seed` 而從沒給過 `reset` 種子時固定用它。`info["obs"]`、`info["applied"]` 是 `UserDict`（照樣用 `[...]` 取值；一般的 dict 會讓向量環境在某些步出錯）。同一地點、種子和動作，單獨跑和平行跑的結果雜湊相同。

#### 參考駕駛

[port/python/examples/drive_observed.py](../port/python/examples/drive_observed.py) 只用陣列觀測，走踏板：循路線、守速限、跟前車、紅燈和停車標誌停。**它不讓任何人、不換道、不看行穿線上的行人。** 裡面的數值都是這支駕駛自己的選擇，不是標準。

```
JUNCTION_CORE_CLI=<junction_core_cli> python3 port/python/examples/drive_observed.py place-chicago-pilsen --traffic quiet --seed 3
```

### 完整範例

[port/python/examples/drive_place.py](../port/python/examples/drive_place.py)（只用 Python 標準函式庫）。它每步送 `max_speed_mps` = 速限，停走和讓行交給核心：

```
JUNCTION_CORE_CLI=<junction_core_cli> JUNCTION_NODE=<node 24> \
  python3 port/python/examples/drive_place.py place-chicago-pilsen
```

2026-12-25 的實際輸出（公開版沒有其中一部分車流量資料，車流和數字會不一樣；公開版要在 git 工作目錄裡跑，伺服器啟動時會用 `git ls-files` 算程式指紋）：

```
entry osm:232062756:0:0:backward:0 exit osm:218369207:0:0:forward:0
t=  5.0 s  v= 8.0 m/s  left= 206.0 m  stop line=73.9  next=('unsignalized', 'right', 29.0)  light=None  seen=0/0
t= 10.0 s  v= 3.5 m/s  left= 171.8 m  stop line=39.7  next=('unsignalized', 'right', 0)  light=None  seen=0/0
t= 15.0 s  v= 8.5 m/s  left= 149.0 m  stop line=16.9  next=('all_way_stop', 'straight', 16.9)  light=None  seen=0/1
t= 20.0 s  v= 3.4 m/s  left= 129.6 m  stop line=None  next=('all_way_stop', 'straight', 0)  light=None  seen=1/1
t= 25.0 s  v=11.1 m/s  left=  86.2 m  stop line=None  next=('unsignalized', 'straight', 4.7)  light=None  seen=1/1
t= 30.0 s  v= 5.3 m/s  left=  53.1 m  stop line=None  next=('unsignalized', 'left', 0)  light=None  seen=0/1
t= 35.0 s  v= 7.3 m/s  left=  15.1 m  stop line=None  next=('unsignalized', 'right', 0)  light=None  seen=0/0
end: goal_reached after 370 steps
```

這個範例不能拿來評安全：跟車和讓行是核心做的。
