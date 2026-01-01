# Junction 場景格式與步進介面 v0 草案

這份契約定義台灣混合車流研究核心的輸入、狀態更新與輸出。純重播用來核對資料匯入，閉環模擬用來測試代理互動。兩者共用地圖、代理狀態與評估輸出。瀏覽器展示版可以訂閱核心輸出的快照。

[場景目錄與覆蓋計畫](scenario-catalog.md) 列出這套介面需要能描述的道路、事件與評估案例。

## 場景套件

場景以一份 JSON manifest 描述。地圖和逐步資料採獨立檔案，以相對路徑引用，讓 20 分鐘重播可逐批讀取。下列為格式示例，檔名與識別碼均為示意。

```json
{
  "schema_version": "0.1",
  "scenario_id": "synthetic-junction-01",
  "site_id": "synthetic-site-01",
  "coordinate_frame": { "axes": "ENU", "origin": null },
  "step_ns": 100000000,
  "duration_ticks": 12000,
  "map": "map.json",
  "recording": { "states": "states.jsonl", "signals": "signals.jsonl" },
  "source": { "dataset": "synthetic", "release": "1", "recording_id": "01" }
}
```

- 地圖和代理的位置採公尺。座標為局部東、北、上（ENU），有地理參考時記錄 WGS84 原點與匯入轉換。偏航角以東為零、向北逆時針為正，以弧度表示。速度與加速度採 SI 單位。匯入器先完成座標、角度與速度轉換，渲染端依需要轉換為場景座標。
- 模擬時間以整數 `tick` 索引，`time_ns = tick × step_ns`。Phase 1 先用 10 Hz 輸出，20 分鐘共 12,000 次轉移與 12,001 個取樣時刻（含初始狀態）。原始資料的時間戳及有效性照實保留。重採樣插值只在有效觀測段內進行，保留插值旗標，跨缺測段輸出無效標記。
- 重播需要 `recording`，閉環需要 `closed_loop`。通用走廊第 0 步沒有道路上的車輛，接收 `demand` 及選填的 `signals`、`closures`、`parking`、`pedestrians`、`weather` 和 `range_sensors`。使用停車設施時可配置初始停放的車輛。規格保留 `initial_states` 供其他初始代理。需要相同起點的重播與閉環可以共用一份 manifest。
- 狀態流每筆包含 `tick` 與該時刻的代理狀態。每個代理以場景內唯一且不重用的 ID 識別，記錄來源 track ID、車種、長寬、位置、朝向、速度及有效性。車種包含汽車、機車、行人，另保留其他及未知類別。缺測是觀測狀態，進出模擬區則由獨立的生成和退出事件描述。
- 號誌流以 `tick`、`until_tick`、`signal_group_id` 和狀態描述半開區間。狀態至少支援紅、黃、綠、熄燈、未知，並記錄觀測來源與可用的可信度。區間之間的空隙標為未知。

## 地圖語意

| 實體 | 必要語意 |
| --- | --- |
| 車道 | 參考線、邊界、行駛方向、允許車種、有向前後繼、鄰接及可跨越路段 |
| 路口行向 | 進出車道與連接路徑、衝突關係、通行優先順序或控制方式 |
| 停止線 | 幾何、所控制的進口車道或行向，以及關聯的交通規則 |
| 號誌群組 | 對應的停止線及受控制行向。不同轉向可屬於不同群組 |
| 待轉區 | 等候範圍、適用車種、進入與離開行向，以及兩階段各自的放行條件 |
| 行人設施 | 可通行區、人行穿越道、衝突行向與可取得的號誌對應 |

Lanelet2 與 OpenDRIVE 的受支援子集可離線匯入，保留來源物件 ID 與原檔雜湊。匯入器回報缺失及歧義。影響路權判斷的未解析項目阻擋閉環，來源沒有待轉區或號誌對應時需補錄版本化的語意。 [已支援的格式與限制](map-import.md)

### 立體道路與混合路網擴充

以下欄位和驗收屬支援橋梁、隧道及混合走廊的擴充設計。平面場景可沿用已有 ENU 座標與車道連接；有上下層重疊的場景則需要已知的垂直幾何以及明確連接。 [代表性驗收案例](scenario-catalog.md#混合路網與立體道路)

| 項目 | 契約要求 |
| --- | --- |
| 道路幾何 | 以共用 ENU 座標描述 3D 中心線與邊界，保留路面識別、沿路高程、坡度及可用的橫坡。匯入器須宣告沿線里程的定義及轉換，保留原始里程供比對 |
| 結構與限制 | 橋面、洞身、洞口等各有 ID、影響車道及沿線範圍。淨空、車體與車種限制以及時相車道管制各有生效範圍；封閉或解除由核心事件驅動 |
| 跨層連接 | 明確定義匝道、上下坡與分合流的有向前後繼。驗證相接處的 3D 位置、行向、車道數及通行條件。幾何投影相交的兩條道路各自保留路徑 |
| 定位與碰撞 | 代理在重疊路段以車道 ID 和沿線位置定位；匯入軌跡時使用高度、行向及先前車道判斷候選，高度缺測且仍有多解時保留歧義。先用空間鄰近篩選候選，再判定實際垂直間隔與車身占用；路面或區塊 ID 可供加速篩選 |
| 執行與觀測 | 道路連接處延續代理 ID、動態狀態、旅次及事件順序。支援能力依場景宣告。若閉環缺少判定上下層所需的資訊，載入時回報錯誤；重播可標註無法定位或評估的片段 |

同一橋面可同時有交通語意、可見的渲染資產及供遮擋與碰撞查詢的幾何，採共用識別碼連到同一世界座標。地形、牆面及光源等資料依研究所需加入。現有固定步進、JSONL 串流及客戶端時鐘可沿用。

#### 已實作的拓撲驗證

地圖可選填 `topology_version: "connected-3d-v1"`。啟用時，每條車道須有從入口到出口的 `centerline_m`、`allowed_types` 和有向 `successors`。中心線及路口行向的 `path_m` 使用有限、相鄰點不重疊的 ENU 三元座標。直接接合的三維端點距離上限為 0.05 公尺。若用行向路徑接合，路徑起點和終點各自須符合端點容許差，且該行向須對應已宣告的有向接合。舊版未標記地圖仍可重播。

車道選填 `speed_limit_mps` 作為整段標示速限，須為正且有限的公尺每秒。代理沿目前路線依可用制動預判限速起點，重疊的臨時限速採較低值。需要在某一里程改變速限時，可在該點切分車道。 [出口減速對照](incident-response-and-freeway.md#從內線切換至出口匝道)

`movements[]` 也可用 `speed_limit_mps` 限制具長度的連接動線。核心按車頭位置預判煞車，車尾清空後釋放限速。車輛只受其當前路線及換道目標路線會經過的動線限制，因此共用進口可有不同的直行及轉彎速度。 [高雄局部彎速對照](amit-parallel-through.md#用實測估計右轉彎速)

`research/road-map.mjs` 的 `createLaneNetwork(map).findRoute(startId, endId, agentType)` 回傳符合車種限制、接續數最少的有向車道 ID 序列，同數量以輸入順序選擇。無可達路線回傳 `null`，不存在的端點回報錯誤。通用走廊用相同查詢展開行駛路徑，封道時可排除封閉車道。

### 通用走廊閉環

`research/corridor-cli.mjs` 可執行外部場景套件。場景使用 ENU 與 `schema_version: "0.1"`，`map` 載入 `connected-3d-v1` JSON，`closed_loop` 指定這兩個欄位。

```json
{
  "model": "lane-following-v1",
  "demand": "arrivals.json"
}
```

`arrivals.json` 是需求陣列。每筆包含唯一的 `id`、`type`、`tick`（含首尾的 `1 .. duration_ticks`）、`start_lane_id`、`end_lane_id` 和正數 `desired_mps`。走廊車種為 `car`、`motorcycle`、`heavy_vehicle` 和 `articulated_vehicle`，沿路車道須在 `allowed_types` 允許對應車種。需求按到達步及檔案順序加入入口隊列，有足夠空間時放車。一般旅次在到達最後一段端點時離場。停車旅次在離開設施並完成出場路線後離場。

邊界需求可加 `entry_front_s_m` 指定車頭沿第一車道的初始里程，需容得下整輛車且不得超出該車道。`entry_speed_mps` 可設在零至 `desired_mps`。按時入場會以輸入速度為上限，依入場當步的號誌、道口及衝突條件、前方空間和當地抓地力計算可煞停速度。預設等候後從靜止進場。選用 `closed_loop.admission: "adaptive-queued-v1"` 時，若原請求速度大於零，等候後按當前條件估算可行的入場速度。兩欄用於對齊實測邊界與抵達需求。 [同一量測線的實驗](amit-calibration.md) · [自適應入場公式](ankeng-adaptive-entry.md)

固定車道的場景可選用 `closed_loop.admission_occupancy: "end-of-step"`。新車在當步移動完成後，以其他車輛的步末車身判定可用空間。既有車輛移動仍使用整步掃掠，候入仍受煞停距離、障礙物與衝突區約束。預設候入沿用整步掃掠占用。啟用換道、機車側向穿行、待轉區、緊急通道或停車設施時，核心會拒絕此選項。

- 路徑長度按三維線段計算。步進保留跨接續的剩餘行程，輸出 `position_m`、`yaw_rad`、三維 `velocity_mps` 和目前的車道或行向。 `s_m` 為該段起點至代理中心的三維里程。
- 汽車及機車使用各自的尺寸和加減速參數。共享路段以車身覆蓋範圍與本步掃過的範圍限制跟車及匯入。合流的分配次序按代理入場順序，緊急占用限制觸發 `safety_brake`。此為合成縱向模型，適用於共用路段的排隊、流量守恆及跨層連續性。
- `safety_brake` 記錄決策時的車道或動線及代理中心里程 `s_m`、限制原因 `reason`、裁切前計畫位移 `planned_travel_m`、可用位移 `allowed_travel_m`、當步原速度 `speed_before_mps` 與模型採用的制動上限 `braking_limit_mps2`。實際套用的車速與加速度見同一步的 `applied_actions`。
- JSONL 保留 `arrival_requested`、`spawn`、`lane_enter`、`movement_enter`、`despawn` 和待入場數。相同套件重跑產生相同的逐步序列。走廊另支援 STOP、車道變換與編號待轉區。

`merge_zones` 的 `hold_distance_m` 定義匯流點前的保護距離。可用 `outlet_clearance_m` 指定車尾通過匯流點後需要清空的出口距離，預設 4 公尺。大型車和聯結車的路徑需要足夠的下游長度，讓車尾清空保護區後才能離場。聯結車以剛性外框表示。 [大型車幾何與重播](ankeng-vehicle-classes.md)

進路可用 `approach_hold_by_type_m` 設定個別車種的保護距離，例如 `{"ramp": {"car": 11}}`。鍵須是該匯流的進路車道，以及該道允許的車種。距離須大於零且不超過 `hold_distance_m`，未填項目採用 `hold_distance_m`。個別保護線仍使用相同的匯流區占用及出口清空規則。 [車種保護線與掃掠驗證](ankeng-class-holds.md)

`mode: "predictive_zipper"` 可設定 `zipper_turn_policy: "prefer_ready_rival"`。保護區清空且出口仍可辨識上一個放行進路時，先考慮來自其他進路、能在當步安全越過保護線的車。其他進路尚未就緒時，沿用最早抵達排序。此設定不延長候選範圍，也不提前釋放保護區。 [配對驗證](ankeng-protected-release.md#就緒進路的優先順序)

預測式匯流可另設 `zipper_pacing: "steady_approach"`。有可用的車尾清空預估時，保護線前的車輛依剩餘距離與預估剩餘時間調節速度。預估時間加一個模擬步，調速減速度限於目前路面可用的制動能力。實際步進同時受車距和匯流保護區約束。未指定時使用既有的定加速度調速。

`zipper_approach_policy: "stop_safe"` 可與預測式匯流搭配。當步尚未核定放行車時，候車沿用保護線前的煞停空間。核定後只有該車可通過，其他進路繼續維持煞停速度。選擇依當步位置、速度和出口通行狀態重新計算，存檔沿用既有車身與路徑狀態。 [安坑短清空比較](ankeng-protected-release.md#保留煞停距離的預測式匯流)

`zipper_approach_policy: "receiving_space"` 沿用 `stop_safe` 的接近煞停限制。行駛中的候選車穿越保護線前，另檢查當步路徑是否有空間讓整個車身通過接縫及出口保護距離。已進入保護區的車輛仍按原規則前行。可與 `zipper_pacing: "steady_approach"` 搭配，讓接近速度隨前車預估清空和實際可用空間逐步調整。此設定可對由保護線上游正常進場的固定車道路段進行配對試驗。 [合成試驗結果](engine-field-validation-results.md#匯流帶速接近與下游接收試驗)

內建範例 `node research/corridor-cli.mjs --example` 使用合成城鎮、匝道、橋面、鄉間、隧道及山路。橋下道路同時有獨立車流。首批測試執行 21 分鐘，共 224 次汽機車需求，逐步核對待入場、在場及離場，並比較兩次的完整序列。

#### 車道封閉與保護號誌

在 `closed_loop` 加入相對路徑 `signals` 或 `closures` 可載入下列 JSON 陣列。區間採 `[tick, until_tick)`。同一群組或車道的區間不能重疊。

| 檔案 | 每筆欄位 | 決策及可觀測事件 |
| --- | --- | --- |
| `signals` | `signal_group_id`、`tick`、`until_tick`、`state` 與 `source` | 車頭跨停止線使用前一幀所見號誌。綠燈及閃光號誌依各自條件檢查衝突與接收空間後核發 `signal_pass`，已跨線車輛繼續清空。穩定黃燈、紅燈和未知時等待。完整熄燈時可啟用場景明列的無號誌路權 |
| `closures` | `lane_id`、`tick`、`until_tick` | `lane_closed`、`lane_reopened` 在生效的觀察步輸出，後續決策使用該狀態。已跨入連接段者可清空，待進入的車在連接前等候。有可達替代路且尚未跨入下一連接段時，保持里程及目的地並記錄 `route_changed` |

有號誌的行向須綁定唯一群組及該進口車道的停止線。停止線需設定 `lane_id`，`line_m` 須通過車道末端中心線，容許誤差 0.05 公尺。地圖可宣告兩個受號誌控制行向的衝突，核心以車頭越線至車尾離開連接路徑為占用區間。入口車道需容納整輛入場車。現階段模型採保守的連接段及下游空間保留，真實飽和流率、黃燈決策與無保護行向尚待校正或實作。JSONL 包含 `closed_lane_ids`、等待原因與事件的 `decision_tick`。

`node research/corridor-cli.mjs --compare-closure` 固定地圖、號誌、需求和 360 秒封道窗口，切換同期有無山路可繞。尖峰回堵按窗口內停在上游且因封道或跟車而等待的車輛計數。恢復時間從重開起算，直到重開當步仍在排隊的車全數進入隧道口連接段。有替代路時，窗口內另計改道路線與橋面停車。 [實驗及驗收結果](superpowers/plans/2026-11-21-junction-corridor-controls.md)

後續擴充的燈面、標線、適用規則和行為校正見 [交通號誌、標線與遵守程度](traffic-controls-and-compliance.md)。

行向可選填 `allow_concurrent_followers`，讓同向後車在有足夠間距及下游接收空間時進入同一連接段。 [桃園 A03 的成對比較](amit-calibration.md) · [桃園 A05 的成對比較](amit-crosswalk-encounters.md#從-sumo-路口內跟車改進放行)

- 無行穿線衝突的行向須有號誌、無其他車行衝突，且出口僅由該進口接入。
- 有車行衝突的行向可在一般保護號誌下啟用。入口最後一段、連接線及出口第一段須與連接線起終點的三維方向相差最多 15°。共用出口的每個其他進口須有明確的行向衝突。核准後車前，立即下游車道必須容納後車車身、前面尚未清空連接線的各車車身及間距，並檢查出口現有車身或障礙物。衝突行向會等最後一輛已越線的車尾離開。閃光、無保護讓行、鐵路控制及共用單線使用各自的放行機制。 [臺灣大道與英才路的成對比較](arterial-transit.md#保留出口空間的車隊放行)
- 上述保護行向可另選 `credit_committed_exit_occupancy: true`。同一動線已保留完整車身與間距的前車，若車尾仍跨在連接線出口，出口起點的同一占用只計一次。規則仍計入其他車輛和障礙物、立即下游車道的實際長度，以及所有尚未清空的車身和間距。車尾清空後，該車的車身按一般出口占用處理。 [短出口與臨停測試](../research/corridor-queue-discharge.test.mjs)
- `map.geometric_movement_clearance: true` 可為符合條件的號誌動線提早解除已宣告的衝突占用。核心對每個方向分別比較前車的剩餘連接線及終端出口，與對側的全部進口、連接線及出口。兩側以各自允許的最大車身外接圓保守包絡。編譯器取最後可能相交的位置，向外留不超過 0.05 公尺的二分區間餘裕。執行時須能確認每輛占用車的步初中心位置均已離開該範圍。共用出口、下游再交會、換道、側移、行穿線與特殊路權沿用整段保護。外部物理車身投影占用連接線時，包括交回當步的掃掠占用，也採整段保護。 [英才路口驗證](arterial-transit.md#依路徑幾何判定路口清空)
- 與行穿線衝突的優先行向須在每條相關行穿線定義 `conflict_bands`。入口、連接線和出口須為方向一致的水平直線，各由兩點定義。共用出口的其他進口須有明確的行向衝突約束。行人準備跨入已占用的帶時，暫停核准同一行向新車進入。等已進場車輛清空後，行人可跨越該帶。車輛進場仍受適用的號誌、行向衝突和封路約束。
- 每個 `crosswalks[].conflict_bands[]` 可選填非負有限的 `yield_approach_m`，表示行人沿自身步行方向接近該帶時，提早禁止對應動線的新車承諾進入。省略時距離為零。既有車身承諾可清空，行人的實體停等、帶內曝險事件及帶後釋放仍使用原來的帶邊界。

#### 同車道機車側向通過

`map.lanes[].filtering` 選填啟用。需有明確 `width_m`、指定側 `side`，以及車道局部里程區段 `start_s_m`、`end_s_m`。適用的車道為水平直線。`agents` 的 `lateral_offset_m`（正值偏左）及 `position_m` 反映實際偏移，`velocity_mps` 含側移速度。只有同車道的車身和區段通過檢查後才允許側移。 [參數、限制及重跑](motorcycle-filtering.md)

`arrivals.json` 可用 `entry_lateral_offset_m` 初始化機車的側向位置。非零值須對應到已設定的側移區、指定側及 `entry_front_s_m`。入場檢查和入場速度會使用橫向車身空間，偏移進場速度受側移上限約束。 [入場欄位與空拍對照](motorcycle-filtering.md#側移區內的進場車身檢查)

#### 行向優先與間隙接受

選填的 `map.yield_rules` 由 `id`、低優先的 `movement_id`、`priority_movement_ids`、正數 `min_gap_s` 與 `priority_lookahead_m` 組成。每個行向最多一條讓行規則，優先關係不得成環。可用於無號誌的指定行向，也能附在共用綠燈的非保護轉向。管制行向可加 `when_signal: "permissive_green"`，只在該時相啟用讓行判斷。指定兩側本身就建立雙向的占用衝突，任何一側已跨線時，另一側需等對方車尾清空。

圓環入口可加 `priority_lookahead_mode: "roundabout"`。優先動線兩端須為帶 `source_junction: "roundabout"`、`source_lane_count: 1` 的車道。核心沿已在環道上的車輛路線，在 `priority_lookahead_m` 內跨過符合條件的環道接線，並檢查可行駛空間與前置動線的控制、衝突占用。未指定模式時，預估限於臨近車輛的下一個動線。 [牛津配對與重跑](map-site-generation.md#單車道圓環接點)

核心以決策步的前方淨距、速率、車種加速度及期望速率估計優先車抵達行向入口的時間。來車須在預視範圍並具有通行號誌及可用空間。被同車道前車擋住、下游接收不足或因封道／行人穿越而等待的來車不納入，避免共用進口道相互鎖住。預估到達時間低於門檻時，低優先車在入口前減速或等待。`yield_wait` 記錄開始停等及阻擋車，`yield_pass` 記錄跨線。既有號誌、行人與占用條件持續生效。這個固定門檻需按車種、車速及現地案例校正。 [配對實驗](traffic-problem-validation.md#非保護右轉的成對試跑)

`map.path_conflicts` 以兩側里程區間定義共同占用。每段指定 `lane_id` 或 `movement_id`，以及該車道或連接段本地的 `start_s_m` 和 `end_s_m`。車輛中心進入區間即取得占用，連續同側區間沿旅次路徑合併。設計右轉和直行共用的保護區時，須以車身掃掠推導涵蓋範圍，並讓兩側都在車頭取得各自行向占用之前進入保護區。被對側占用擋在行向門檻外的優先來車暫時排除於讓行預測。 [右轉掃掠範圍與驗證](amit-crosswalk-encounters.md#右轉車身掃掠保護) · [安坑的車道區間案例](ankeng-path-conflicts.md)

#### STOP 與讓行

`map.stop_controls` 每筆以 `id`、`movement_id`、`stop_line_id` 綁定停車再開控制，選填 `min_stop_s`。行向的進口末端須對應停止線。停車時間只累計車頭在界限前 0.05 公尺內且完全靜止的完整步，未指定額外時間時至少一個步。車輛停穩後仍須通過讓行、交叉行向、行人和下游空間檢查。`stop_sign_full_stop` 附 `stopped_ticks`，`stop_sign_pass` 表示車頭承諾通過。兩種事件均附 `stop_control_id`、`stop_line_id` 和 `movement_id`。固定 STOP 與號誌不能綁定同一行向。單純讓行由 `yield_rules` 表示。 [實作對照](traffic-controls-and-compliance.md#stop-與讓行的閉環對照)

`map.all_way_stops` 以 `id`、`movement_ids` 指定共用路口的受 STOP 控制行向，至少有兩個進口。每步在已滿足停車條件且有下游空間的車輛中，優先放行最早完全停穩者。同時停穩時用進口末端方向判斷讓右，無法分出順序時以車輛 ID 決定。每次放行一輛，待車尾清空再放行下一輛。`stop_sign_pass` 帶 `all_way_stop_id`，等待時可觀察 `all_way_stop`。這是場景明確選擇的通行策略，可用於加州等適用地點的對照。 [四向示例](traffic-controls-and-compliance.md#四向-stop-與閃光運轉)

號誌時段可指定 `flashing_red` 或 `flashing_yellow`。閃紅先完成一個全停步，依明確場景路權和衝突檢查放行。明列衝突且同時閃黃的行向若無另行指定路權，由閃紅車預估抵達間隙並讓行。預設推估窗為 14 公尺和 1.5 秒，可用 `yield_rules` 綁定實際地點的路權和門檻。閃黃以 `flashing_yellow_speed_mps` 設定接近及通過時的警示速度，預設 5 m/s。狀態突然切換時依目前抓地力和可用距離減速。`signal_pass` 在閃光時附 `signal_state`。閃紅的兩個停車事件也帶 `signal_group_id`。時序檔應填入切換及恢復所需的黃燈與全紅區間。 [閃光示例](traffic-controls-and-compliance.md#四向-stop-與閃光運轉)

`map.unsignalized_junctions` 可選 `rule: "tw_article_102"`。每筆指定 `id`、`approaches` 和 `movements`。每個進口的 `lane_ids` 完整列出實際進口車道，其中納入轉向與車種專用車道。若路口設有幹支道管制，所有進口均需填 `road_priority`，值為 `major` 或 `minor`。每個通過行向填 `movement_id` 和 `turn`，其值為 `through`、`left` 或 `right`。使用 `conflict_movement_ids` 明列有衝突的行向，同出口也會納入優先判定。`priority_lookahead_m` 和 `min_gap_s` 預設 35 公尺及 3 秒，可隨實地資料校正。

所有行向均無號誌的群組會一直套用無號誌路權。有號誌的群組在所有車用號誌均為明確 `off` 時啟用。可用 `junction_stop`、`junction_pass` 及帶 `junction_id` 的 `yield_wait` 觀測事件。後兩者識別放行與優先來車，`yield_wait` 亦附 `priority_reason`。`junction_pass` 在整組熄燈時帶 `signal_state: "off"` 及 `signal_group_id`。未畫停止線的進口使用車道末端作停止界限，事件可略去 `stop_line_id`。同時停住且彼此互讓成環的首個放行會帶 `cycle_break`。 [路權與實驗](traffic-controls-and-compliance.md#台灣無號誌與整組熄燈)

選填的 `unsignalized_junctions[].congestion_alternation` 可用 `{}` 採預設值。`queue_distance_m` 預設為 18 公尺與優先來車搜尋距離的較小值，`max_queue_speed_mps` 預設 1，`min_queued_vehicles_per_approach` 預設 2。啟動後每一步從仍可抵達停止線且有下游空間的車輛選擇下一輛，等其停妥且路口車尾清空才放行。選擇依各進口上次實際通過時間，未通過者優先。等待順序會以 `wait_reason: "junction_alternation"` 表示，通過事件帶 `control_mode: "congestion_alternation"`。號誌回到正常模式時清除交互放行的順序紀錄。 [T 字路口對照](traffic-controls-and-compliance.md#壅塞時交互放行)

#### 路邊停車與占道

`map.roadside_stops` 宣告初始場景中停住的用路人。每筆指定 `id`、`lane_id`、`type`、車身中心里程 `s_m`、相對車道中心的 `lateral_offset_m`（正值偏左）與 `kind`（`curb-parking`、`illegal-stop` 或 `obstruction`），選填 `clear_tick`。基準車道提供 `width_m`。路邊車位案例放在行車範圍外，其他類型按車身投影占用車道或連接段。停止的車從第零步出現在 `observation.agents`，以 `roadside_stop_kind` 識別，與感測器共用同一位置與外框。若設定清除步，該步釋出空間並發出 `roadside_stop_cleared`。`lane_change_zones` 可選 `trigger: "roadside-stop"`，在已知可換道區前方有障礙時嘗試閃避。換道及拒絕事件加上 `obstruction_id`。 [可重跑案例](access-and-surge-traffic.md#路邊停車違停與閃避)

`lane_change_zones` 可用 `allowed_types: ["motorcycle"]` 及 `trigger: "slower-leader"` 描述機車主動換道。此模式可選 `prohibited_crossing`，內含 0 到 1 的 `willingness_probability` 和安全整數 `seed`。另可選非負的 `minimum_closing_speed_mps`，指定開始換道前騎士與同道前車的最小實際速度差。啟用時，`lane_change_start` 帶 `source_closing_speed_mps`。換道相關事件記錄觸發意圖的 `lead_vehicle_id`，禁止跨越區另記 `marking_crossing: "prohibited"`。換道中的代理仍在 `observation.agents[].lane_change` 回傳進度。 [機車換道規則](corridor-strategic-lane-change.md#機車主動換道)

機車換道區可選 `commitment_policy: "keep-clear-v1"` 或 `"compact-keep-clear-v1"`，開始前要求兩道的完整清空空間。後者使用航向受限的短距轉移。拒絕原因含 `source_clearance` 和 `target_clearance`，開始事件附 `commitment_policy` 和 `transfer_distance_m`。 [清空空間判定](corridor-strategic-lane-change.md#開始換道前檢查清空空間)

短距轉移可選正值 `maximum_lateral_speed_mps`，依路徑側向斜率調節速度。開始事件會附這項設定。受抓地力與煞停距離限制而無法以當前速度開始時，拒絕事件的原因為 `lateral_speed_entry`，並附 `speed_mps` 和 `max_entry_speed_mps`。 [側向速度與抓地力](corridor-strategic-lane-change.md#開始換道前檢查清空空間)

設定側向速度上限後可選 `pace_lateral_entry: true`。只有速度是唯一拒絕原因時，該步才在原車道減速，拒絕事件會附 `pacing: true`。下一步重新判定是否換道。

#### 停車設施套件

選填的 `closed_loop.parking` 引用 JSON 物件。 `facilities` 中每個設施有唯一的 `id`、終止於閘口的 `entry_lane_id`、從閘口開始且無前繼的 `exit_lane_id`、`capacity`、`entry_gates`、`entry_service_ticks`、`exit_gates` 及 `exit_service_ticks`。車位數、閘口數與服務步數均為正整數。多個設施可匯入同一條公共道路，出入口車道的識別各自獨立。

入場旅次的 `end_lane_id` 指向設施入口，另包含 `parking` 物件，內有 `facility_id`、`dwell_ticks`、`exit_end_lane_id` 及選填的 `release_tick`。出場服務不得早於入場完成加上停留步數，亦不得早於指定的放行時刻。 `initial_parked` 可預先放置場內車輛，每筆包括 `id`、`type`、`facility_id`、`desired_mps`、`release_tick`（至少 1）與 `exit_end_lane_id`。初始車輛 ID 不可與一般到達需求重複。

車頭停在閘口前，等待時在道路上占用空間。開始入場服務時先保留車位，開始出場服務時釋放車位。完成出場服務後，需等出口車道有容車空間且未封閉才回到道路。如果入口前有受保護行向，最末連接段到閘口的空間須足夠讓停等車車尾離開該連接段。

第一筆 JSONL 的 `parking_facilities` 提供靜態設施。每步的 `observation.parking` 列可用車位、入閘中、停放、出閘中和出閘後仍在等道路的車數。 `parking_entry_start`、`parking_parked`、`parking_exit_start`、`parking_exit_service_end` 和 `parking_exit` 共用原旅次 ID。 `parking_exit` 代表已駛入出口車道，抵達下游幹道另由 `lane_enter` 標記。 [集中車潮的可跑案例](access-and-surge-traffic.md#已可執行的停車場閉環)

#### 行人穿越

`map.crosswalks` 每列包含唯一 `id`、三維 `path_m`、`conflict_movement_ids`，並可加上 `signal_group_id` 與俯視用 `polygon_m`。路徑端點須設在行人身體已離開衝突區的位置。地圖明確列出車輛衝突行向。高架重疊的車道可保持獨立。只控制行人的號誌群組可使用空的 `movement_ids` 與 `stop_line_ids`。未指定號誌的行穿線採等待中的行人優先。

選填的 `closed_loop.pedestrians` 是相對路徑，指向需求陣列。每列包含全場唯一的 `id`、`crosswalk_id`、`tick`（`1 .. duration_ticks`）、正數 `speed_mps`，以及 `direction`（預設 `1`，反向為 `-1`）。同一處依請求順序一次放行一人。每步使用前幀行人號誌判斷能否進入。允許進入時，先等已進入的車尾離開，禁止新的車輛進入。已放行的行人持續走到端點，車輛最早在行人清空後一個時間步進入。各行穿線的行人目前沿各自的路徑行進。

`pedestrian_requested`、`spawn`、`despawn` 記錄請求、開始穿越與完成。觀測中的行人列在 `agents`，未開始者計入 `pending.pedestrian`。遇到穿越而等候的車可回報 `wait_reason: "pedestrian_crossing"`。

有行人號誌的需求可選填整數 `red_entry_until_tick`，須大於請求步且至多為 `duration_ticks + 1`。在請求步至該值之前，場景可讓這一位行人在前幀實際顯示紅燈時嘗試進入。時窗過後留在原佇列等綠燈。紅燈期間先在符合時窗的行人之間依請求順序選擇，原佇列在綠燈時仍保留先後順序。這個設定沿用車身占用、行人分帶及路障檢查。`pedestrian_signal_violation` 記紅燈下開始穿越；有明確衝突區間時，`pedestrian_conflict_entry` 另外記車身首次進入該區間及當時燈色。 [早紅行人與車流配對](traffic-controls-and-compliance.md#紅燈初期的行人進入)

#### 人行道旅次

`map.pedestrian_network.nodes` 定義 `id` 和三維 `position_m`，`links` 定義 `id`、`from_node_id`、`to_node_id`。連接有行向，可加 `path_m` 指定起訖吻合的三維折線。省略折線時以兩端節點連成直線。`closed_loop.pedestrians` 的步行旅次可用 `origin_node_id` 與 `destination_node_id` 指定起訖，另帶全場唯一 `id`、`tick` 與 `speed_mps`。核心按路徑長度找路，旅次時鐘和行車共用。觀測可用 `walk_link_id` 定位，完成事件為 `despawn`、原因 `route_completed`。路側障礙可沿路徑限制行走。現階段人行道上的代理依各自需求行走，多人避讓尚待建模。 [桃園選址重跑](map-site-generation.md#a05-人行道連網)

步行連接可用 `crosswalk_id` 引用地圖既有行穿線，兩端要與該行穿線的中心線端點吻合，行向由連接的起訖決定。有這個欄位的連接使用行穿線幾何和既有號誌及衝突控制。現行綁定支援單一中心線通道。旅次可經過多處行穿線。路緣排隊的行人仍在 `agents` 中，`wait_reason` 為 `crosswalk_entry`。`pedestrian_crosswalk_enter` 與 `pedestrian_crosswalk_exit` 標記各次通過。旅次只在起點 `spawn`、目的地 `despawn`，全程保留同一 ID。原有直接指定 `crosswalk_id` 的穿越需求仍可用。 [行穿線旅次重跑](traffic-controls-and-compliance.md#從人行道接入行穿線)

#### 局部天候與感測器

`closed_loop.weather` 引用 `{ "volumes": [...] }`。每列含 `id`、`min_m`、`max_m`、`tick`、`until_tick`。空間和時間區間皆含下界且排除上界。可選 `optical_extinction_per_m`、`grip_scale`、`rain_mm_h`，預設依序為 `0`、`1`、`0`。`grip_scale` 的範圍為 `(0, 1]`。每幀的 `observation.weather.volumes` 保存當步生效的配置。

同一份檔案也可設定 `ambient`。一個物件適用於整段模擬。一組帶 `tick`、`until_tick` 的物件可表示不重疊的有序時段，同樣含下界、排除上界。每個時段獨立指定欄位，時段間隔可留空。每幀從 `observation.weather.ambient` 讀取當步的背景狀態，沒有適用時段時省略該欄位。

`visibility_m` 是有效氣象光學距離，`grip_scale` 是交通核心的可用加減速度比例，兩者都可省略。其餘選填欄位為 `condition`、`surface`、`rain_mm_h`、`snow_mm_h`、`wind_mps`、`wind_from_rad`、`temperature_c`、`cloud_cover`、`water_film_mm`、`snow_mm`、`time_of_day_h`。`wind_from_rad` 是風的來向，東為零且逆時針為正，`cloud_cover` 介於 0 與 1，`time_of_day_h` 是 0 至未滿 24 的場景當地小時。交通核心直接使用輸入的能見度與抓地力，不再從雨量和路表重新換算。

局部區可帶 `shelter_from_ambient: true`。車身或光束進入遮蔽區後排除背景消光、抓地力折減與背景雨量，區內的局部值仍適用。射線跨入口時按實際穿過的長度積分，重疊遮蔽按聯集計算。`ambient` 保留整場背景，顯示端可同時用當步的 `volumes` 定位局部區域。 [背景天氣與隧道對照](weather-visibility-validation.md#背景天氣與隧道遮蔽)

局部區可用三個 ENU 點 `floor_triangle_m` 與正值 `height_m` 定義沿斜面延伸的三角柱。三點的水平投影須能形成三角形。底面高程由三點線性內插，頂面沿 ENU 上軸平移 `height_m`。此形狀的觀測也提供 `min_m` 與 `max_m` 作為包圍盒，判斷遮蔽須使用三角柱。原有以 `min_m` 與 `max_m` 定義的方盒仍可使用。 [蘇花選址與天候對照](map-site-generation.md#選址套件的天候與洞口遮蔽)

`closed_loop.range_sensors` 引用 `{ "sensors": [...], "obstacles": [...] }`，原始設定也在 JSONL 的 `scene.range_sensors`。每顆感測器設定 `id`、`type`（`lidar` 或 `radar`）、正數 `range_m`、取樣週期 `period_ticks` 和預設為零的 `phase_tick`。固定感測器提供 ENU `position_m` 及 `yaw_rad`，可另給 `pitch_rad` 與 `roll_rad`。車載感測器在 `mount` 內提供 `agent_id`、以載體前左上表示的 `position_m`，以及選填的相對 `yaw_rad`、`pitch_rad`、`roll_rad`。靜態障礙以 `id`、`min_m` 和 `max_m` 定義長方體範圍。

光達列水平角 `azimuths_rad` 與選填的垂直角 `elevations_rad`，依垂直角外層、水平角內層的順序產生 `beam_index`。預設垂直角為 `[0]`。可選 `min_return_intensity`。雷達可設定水平半視角 `half_fov_rad` 與垂直半視角 `half_vertical_fov_rad`，後者預設 π/2。雷達回傳距離、方位角、仰角及徑向相對速度，遠離為正，計入目標與載體的平移速度。

雷達可選 `rain_attenuation`，提供 `frequency_ghz`（1 至 1000）及 `polarization_tilt_rad`（相對水平，預設 0，圓極化可用 π/4）。此模式以 `range_m` 為固定參考目標的晴天偵測極限。保留的每筆回波提供非負的雙程降雨損失 `rain_attenuation_db` 及扣除損失後的 `detection_margin_db`，單位皆為 dB。省略此設定時沿用幾何偵測。 [毫米波雨衰模型及橋隧對照](weather-visibility-validation.md#毫米波雷達降雨衰減)

取樣讀取提交後的世界真值與當步天候。量測保留 `tick`、`time_ns`、`sensor_id`，車載量測另帶 `mount_agent_id`。車載及含俯仰或側傾的固定量測附上當幀的 `pose.position_m` 與 `pose.basis_enu`，三條向量依序為感測器的前、左、上在世界座標的方向。用位置加上三條軸乘局部分量即可還原回波落點。俯仰為正時感測器前軸抬升，側傾為正時左軸抬升。閉環以當幀路徑切線求車輛俯仰，所以停在斜坡上的車仍有一致姿態。投射時排除自己的載體車身。

`observation.range_measurements` 是量測陣列。未到取樣時刻的感測器會省略。已取樣且無回波時提供空的 `points` 或 `detections`。到達取樣時刻而載體未入場、已離場或該幀無有效姿態時，提供 `status: "mount_unavailable"` 和空陣列。重播 manifest 可在 `recording.range_sensors` 和 `recording.weather` 載入相同檔案格式，用已保存的姿態重算。同一車身姿態、時鐘與設定產生相同量測。重播列可提供 `pitch_rad` 與 `roll_rad`，未提供時以零值取樣。 [車載晴霧對照](weather-visibility-validation.md#車載晴霧對照)

## 核心介面

```text
reset(scenario, config) -> Observation
step(actions = {}) -> StepResult

config  = { mode, seed, controlled_agent_ids, policy_versions }
actions = { controlled_agent_id: ClassAction, ... }

Observation = { tick, time_ns, agents, signals }
StepResult  = { observation, applied_actions, events, done, end_reason }
```

一次呼叫前進一個固定步長。回傳的觀測對應步進後時刻，`applied_actions` 和事件對應剛完成的轉移。動作以車種定義，汽車與機車接收縱向加速度（m/s²）及目標前輪轉角（rad，左轉為正），行人接收 ENU 平面目標速度（m/s）。模型分別套用各車種的約束。外部呼叫端只能控制設定中指定且當前有效的代理，省略個別動作時交回指定規則代理。格式錯誤或未知代理的動作須在世界更新前拒絕。

- **重播**使用記錄中的代理與號誌狀態，輸出原有缺測資訊。重播模式只接受空動作。記錄較短時按有效時長結束並回報原因。
- **閉環**在 `tick = k` 取得號誌與代理快照，以同一份觀測並行計算外部、規則或學習式動作。護盾檢查可行性並記錄接管原因。各車種模型整合後一起提交 `k + 1` 狀態，再套用該時刻的生命週期與號誌事件。
- **順序與重現**由設定固定種子、來源時相、路徑需求及策略版本。相同執行環境下，同一份輸入與動作序列應重現相同事件順序及狀態。渲染幀率不參與步進。結束後回報 `end_reason`，再次步進須先重設。

## Phase 1 驗收

核心驗收採用 20 分鐘合成記錄，核對時間對齊、號誌與停止線綁定、缺測、代理進出，以及重播與閉環的差異。以已知的合成輸入核對車速、加速度和間距分布。已有符合條款的 HetroD 片段時，沿用這套流程做實測重播並報告各車種有效樣本數與號誌缺測比例，保存資料版本、地點、參數及指標摘要供後續留一地點驗證。

20 分鐘閉環穩定性屬 Phase 3 驗收。比較時各模型使用相同保留地點、需求、初始狀態、號誌和種子，分別記錄軌跡與 TTC 分布、護盾接管、流量及停滯。WOSAC 對齊項目依官方設定另跑短時評估，台灣長時閉環結果按本專案的流程報告。 [Waymo Open Sim Agents Challenge](https://waymo.com/research/the-waymo-open-sim-agents-challenge/)

## 首版重播實作

`research/replay.mjs` 提供 Node.js 的 `loadReplayScenario(manifestPath)` 和 `ReplayWorld`。先載入地圖與號誌，再用 `await world.reset(scenario)` 取得第 0 幀，用 `await world.step()` 讀取下一步。狀態記錄按行讀取。結束原因為 `duration_reached` 或 `recording_ended`，只有初始觀測的記錄無法執行步進。提前離開時可呼叫 `await world.close()`。

每筆狀態包含 `tick`、`agents` 及可選的 `events`。每個有效代理須有 `id`、`source_track_id`、`type`、`length_m`、`width_m`、`valid: true`、`position_m`、`yaw_rad` 和 `velocity_mps`。位置與速度為 ENU 三元向量。可額外提供 `height_m` 作為感測器的車身高度。需要計算同車道縱向淨間距時，可另外提供 `lane_id` 和沿車道前進的 `s_m`。缺測代理維持 ID 與尺寸，標示 `valid: false`。代理進出用 `{type, agent_id}` 記錄，其中 `type` 為 `spawn` 或 `despawn`。第 0 幀可直接列出已在場的代理。

### 視覺化串流

`node research/replay-cli.mjs --stream [manifest.json]` 輸出 UTF-8 JSONL。每列是一則獨立訊息。

| 訊息 | 內容 |
| --- | --- |
| `scene` | 第一列包含 `protocol_version: 1`、`manifest` 和 `map`。地圖的車道中心線、停止線、行向路徑與區域可供視覺化使用 |
| `frame` | 一列對應一個觀測時刻，含 `observation`、`events`、`applied_actions`、`done` 及 `end_reason`。第 0 幀包含起始代理狀態，最後一幀的 `done` 為 `true` |

終端機與 SVG 觀測工具只讀取上述訊息，可獨立替換。研究版瀏覽器觀測台透過本機服務讀取待轉區或指定走廊案例。研究核心支援場景輸入、重播、串流、微觀指標、待轉區容量閉環，以及 [通用走廊閉環](#通用走廊閉環)。

微觀報告會按車種列出分布。加速度取相鄰有效觀測的速率差除以時間步，跨缺測段略過。車道淨間距以同車道相鄰代理的 `s_m` 差扣除半車長總和，表示縱向投影。機車的側向淨距和衝突需另外量測。

## 待轉區容量閉環實驗

### 共用走廊的編號待轉區

`connected-3d-v1` 的 `waiting_areas` 可指定同一輛車的兩段路線。`entry_movement_id`、`exit_movement_id` 接在獨立的平直單列車道兩端，分別綁定不同號誌群組。`slot_centers_m` 從前往後配置且車身須能容納在 `polygon_m` 內。`capacity` 啟用前 N 格，`allowed_types` 限定可使用的車種。合成案例中的車種由場景指定，可鏡映為左側通行。

第一段車頭過線時保留位置（`box_reserved`），到達車位並停妥後記 `box_enter`。第二段須等實際綠燈、讓行條件、衝突與下游空間可用才能越線（`box_release`）。車尾清空後才釋出位置（`box_clear`）。`observation.waiting_areas` 提供車位及占用者。若物理核心接管，`box_interrupted` 記錄原車位的中斷，實際事故車身仍占用待轉道。連續待轉區之間至少須有一個完整車身的清空距離。

待轉區可設定 `require_new_exit_green: true`。車輛停妥後必須觀察到目的方向的非綠狀態，再等到綠燈。若已停妥且綠燈仍延續，觀測輸出 `waiting_area_next_green`。這項設定套用於區內各列，之後仍須核對行穿線、衝突及下游空間。預設設定使用當下的實際綠燈。

固定 4 輛機車及 1 輛交叉汽車的四組合成對照，步長 0.1 秒，每組執行 90 秒。

| 案例 | 第一週期停妥機車 | 容量等待車秒 | 全部離場時刻 |
| --- | ---: | ---: | ---: |
| 一格 | 1 | 15.3 | 80.9 秒 |
| 兩格 | 2 | 0 | 60.9 秒 |
| 兩格、第二段出口暫時封閉 | 2 | 8.0 | 67.2 秒 |
| 兩格、左側鏡映 | 2 | 0 | 60.9 秒 |

各組逐影格和有參與者的步間審計均無重疊。這四組使用專用單列待轉道及個別控制的進出動線。 [合成回歸](../research/corridor-waiting-area.test.mjs)

```powershell
node research/corridor-waiting-area-demo.mjs
node research/corridor-waiting-area-demo.mjs --case blocked-exit --export .\waiting-area-blocked
node research/corridor-cli.mjs .\waiting-area-blocked\manifest.json
```

### 並排待轉列及各自出口

同一 `waiting_areas` 項目可用 `channels` 放置多列。各列填 `id`、`entry_movement_id`、`exit_movement_id`、`slot_centers_m` 及選填 `capacity`。外層仍提供共用的區域多邊形、兩個號誌群組及車種權限。車位依列順序全區編號，關閉某列末端的車位時保留其他列的原編號。封閉或事故車占用依車道實際位置處理。號誌門檻相同時，幾何有充分淨空的動線可同一步使用，可能交疊的受控接線依序放行。不同列的進出口道路須有足夠的平面或垂直淨空。核心會拒絕受控接線外仍可能交疊的配置，並核對旅次終點前是否能清空車尾。

預排需求可用 `route_lane_ids` 在共同起訖間指定所走的一列。省略時使用路網路線；原路線有車身尺寸、車種或停等間距不相容的車位時，避開該類待轉道另查路線。

`observation.waiting_areas` 的車位和 `box_*` 事件附 `channel_id`。有待轉位置的車輛附 `waiting_area_channel_id`。以下四組使用相同的四輛機車及一輛交叉汽車，行人組另有一位行人穿越東側出區動線。

| 案例 | 容量／同時停妥峰值 | 容量等待車秒 | 西側／東側首車越線 | 最後一輛車離場 |
| --- | ---: | ---: | ---: | ---: |
| 每列一格 | 2／2 | 4.5 | 12.3／12.3 秒 | 42.4 秒 |
| 每列兩格 | 4／3 | 0 | 12.3／12.3 秒 | 42.2 秒 |
| 每列兩格，西側出口封閉 | 4／3 | 0 | 16.0／12.3 秒 | 42.2 秒 |
| 每列兩格，東側行人穿越 | 4／3 | 0 | 12.3／15.3 秒 | 42.2 秒 |

行人於 14.5 秒清空穿越。每列兩格的四個位置曾同時保留，最多三輛在同一幀停妥。四組的逐步需求守恆、逐影格車身和步間掃掠均通過。另驗收窄間距、立體淨空、局部事故占用及標準 CLI 重播。 [並排待轉測試](../research/corridor-waiting-area.test.mjs)

```powershell
node research/corridor-waiting-area-demo.mjs --case parallel-walk --export .\waiting-area-parallel
node research/corridor-cli.mjs .\waiting-area-parallel\manifest.json
```

### 分岔前依隊列選擇待轉列

可於並排待轉區指定 `queue_choice_lane_id`。該道須直接分岔至至少兩列的獨立進路，並為分岔各支線定義有長度的連接動線。共用的分岔區保留互斥占用，前車車尾清空後才放行其他支線。未指定完整路線的車輛在分岔前 12 公尺內選列，若一步可前進超過 12 公尺則相應提早判斷。候選路線須能通往同一目的地、適用該車及保留既有通行限制。

核心先比較封路和實體阻礙，再比較各列已選定或已進入的車輛數除以容量。同分時沿用原路線。同一步有多輛待決定時，先處理較接近分岔的車，並把其選擇計入後車所見的隊列。`waiting_area_channel_choice` 保存原列、選定列及候選列的車輛數、容量和受阻情況。車頭越過分岔前只進行一次隊列選擇。已選定的進路臨時封閉時，車輛仍可依既有改道規則在分岔前選用開放進路，並記錄 `route_changed`。兩段號誌、衝突及出口占用依原有規則。

四輛機車使用相同需求、路線起訖、兩列各一格和相同號誌。固定路線組首個週期停妥 1 輛，容量等待 11 車秒，末車於 82.4 秒離場。依隊列組首個週期停妥 2 輛，容量等待為零，末車於 44.4 秒離場。兩組逐影格與步間均無車身重疊。另驗收原路線鎖定、待轉位置已被不動車體占用，以及分岔後維持所選動線。 [選列回歸](../research/corridor-waiting-area.test.mjs)

```powershell
node research/corridor-waiting-area-demo.mjs --case queue-adaptive --export .\queue-adaptive
node research/corridor-cli.mjs .\queue-adaptive\manifest.json
```

### 區內橫移與錯位車位

`slot_centers_m` 可在同一待轉道內指定偏置位置，仍須依沿道里程由前往後排列。車身完全進入待轉道後才開始轉向對位，車位處速度為零並與車道平行。第二段開放後，沿自己的待轉道回正，車頭越過第二段線位前即回到中心線。核心依車身掃掠的保守外框驗證車道及多邊形淨空，過窄、過短或太靠邊的配置會在載入時拒絕。觀測提供偏置位置、沿路徑的朝向及速度向量。此處使用依沿道里程計算的低速運動學對位，車位預約採同列先進先出。兩條單車位的置中列另可指定受阻時跨列。 [區內跨列](waiting-area-in-box-transfer.md)

同需求比較中心車位與左右偏 0.25、0.30 公尺的兩個車位。四組均完成四輛機車和一輛交叉汽車，無逐幀或步間車身重疊。無封閉時首車於 12.3 秒越過第二段線位，末車於 60.9 秒離場；同一出口封閉下，兩種車位配置均延至 16.0 和 67.2 秒。物理接管另外核對車體保留原偏置位置，即使車位取消預約，清除前仍阻止新車預約。 [偏置車位及物理接管測試](../research/corridor-waiting-area.test.mjs)

```powershell
node research/corridor-waiting-area-demo.mjs --case staggered-blocked --export .\waiting-area-staggered
node research/corridor-cli.mjs .\waiting-area-staggered\manifest.json
```

### 獨立容量基準

內建場景以 `research/closed-loop.mjs` 中的 `createCapacityScenario({ capacity, seed })` 產生地圖、需求和設定，再以 `ClosedLoopWorld.reset(scenario)` 和 `step()` 推進。容量為 1 或 2，種子為無號 32 位整數。兩組共用地圖幾何及同一份已產生的需求清單。場景只載入北向汽車及兩段式轉向的北向機車，控制動作由規則產生。JSONL 第一列在 `manifest.closed_loop` 揭露實驗、容量與種子。這段資料是內建場景的串流識別，供比對重跑條件。

每列 `frame` 維持協定版本 1，另可見下列閉環資訊。

| 欄位 | 定義 |
| --- | --- |
| `observation.pending` | 分車種尚未入場的請求數。已在場者列於 `agents` |
| `behavior`、`wait_reason` | 代理的接近、入區、區內停等或離區狀態，以及隊列、時相、容量或通道占用造成的等待。綠燈末段保留清空時間，用 `entry_clearance` 標記 |
| `arrival_requested`、`spawn`、`despawn` | 需求抵達、實際入場、路線完成後離場。每個請求的識別碼在一次試驗內唯一 |
| `box_reserved`、`box_enter` | 第一時相允許時先保留實體位置，車抵達停等位置後記入區 |
| `box_release`、`box_clear` | 第二時相允許時開始離區。車通過離區曲線後釋出位置 |
| `decision_tick` 與 `tick` | 事件所用的是前一時刻的號誌和鄰車狀態。 `tick` 為更新後的觀測時刻 |
| `applied_actions` | 既有代理在這次轉移的速度及其變化率，可供診斷 |

容量阻塞以被標記為容量等待的代理時間加總。入區時間從需求抵達到抵達待轉位置，包含入場、接近與等待。容量占用峰值由已抵達停等位置且尚未釋出的位置計算。各車種另有場內等待代理秒和等待數峰值；機車區內停等也列入。每個低需求窗的恢復時間從該窗開始量到機車全部離場且入口無待入場機車；若未恢復，結果為 `null`。報告的 `unfinished` 列出期末仍在場或待入場的代理與終止原因。 [研究與實作計劃](superpowers/plans/2026-11-21-junction-closed-loop.md)
