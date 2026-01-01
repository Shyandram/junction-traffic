# Junction 離線道路地圖匯入

將本地場景來源轉成 `connected-3d-v1` 地圖。每份輸出保留來源物件識別與原始檔 SHA-256。一般輸出是可放入 `manifest.map` 的 JSON，診斷走標準錯誤。`--report` 輸出 `{map, diagnostics}` 以供人工或批次檢查。

```powershell
node research/import-map-cli.mjs lanelet2 road.osm --origin 25,121,0 | Set-Content -Encoding utf8 map.json
node research/import-map-cli.mjs lanelet2 road.osm --origin 25,121,0 --derive-lane-changes --report
node research/import-map-cli.mjs opendrive road.xodr --sample-step 2 --report
node research/import-map-cli.mjs opendrive road.xodr --derive-lane-changes --report
```

| 格式 | 這版可讀取的語意 | 限制 |
| --- | --- | --- |
| **Lanelet2 OSM XML** | 以 WGS84 地理座標及橢球高轉為局部 ENU。保留左右邊界、標線來源、車道／節點原 ID、可驗證的中心線和車種權限。有向邊界兩個端點均共用來源節點才建立前後繼。可辨識橋、隧道與城鄉標記。`--derive-lane-changes` 可從共用邊界標註生成汽車換道區段 | 交通規則採通用子集。未解析法規元素、雙向機動車道、立體道路缺高程都標記阻擋。未指定原點時選最小來源節點 ID 的位置，含高程預設情況會有診斷 |
| **OpenDRIVE 1.4–1.8** | 直線、圓弧、三次高程、車道偏移及寬度、左右側通行、道路及車道的明確互相連結。保留橋隧、標線、號誌及其適用車道的來源資料。`--sample-step` 為 0.1 至 10 公尺，預設 2。`--derive-lane-changes` 可從支援的標線生成汽車換道區段 | 使用原始局部平面座標並套用受支援的 header offset。地理參考保留為來源資料，地理重投影、原生交叉口連接與橫坡需另行處理。道路速限仍由場景及需求設定 |

`map.import_metadata.controls_resolved` 表示匯入器是否發現阻擋問題。`false` 地圖可用於資料檢視或重播，走廊閉環會拒絕啟動。未解析的動態號誌或右轉權限需要已驗證的行向、停止線、時相與規則補錄。`true` 地圖仍需配置需求、觀測範圍和任何已知的時相，並核對來源速限及管制。道路空間相鄰或上下層投影相交時，拓撲只依其來源連接建立。

驗收包含兩種格式分別經 CLI 轉換，再由標準場景 manifest 重跑。Lanelet2 合成案例核對有向邊界與高程分離。OpenDRIVE 合成案例讓機車沿相接的丘陵匝道駛上橋面，並檢查下層獨立路段不可達。資料有未解號誌時另測閉環拒絕行為。 [場景與步進規格](scenario-step-v0.md)

## 由 OpenDRIVE 標線生成換道區段

匯入選項檢查同一車道段內，同向、直接相鄰且允許汽車通行的車道。使用靠道路參考線較近的車道 `roadMark`，它描述兩道之間的外側邊界。標線從 `sOffset` 延續到下一筆或車道段末端。`increase` 和 `decrease` 按車道編號遞增或遞減，左側通行及反向行駛的車道也使用這個編號規則。 [ASAM 標線規格](https://publications.pages.asam.net/standards/ASAM_OpenDRIVE/ASAM_OpenDRIVE_Specification/v1.8.1/specification/11_lanes/11_08_road_markings.html) · [ASAM 標線類型](https://publications.pages.asam.net/standards/ASAM_OpenDRIVE/ASAM_OpenDRIVE_Specification/v1.8.1/specification/16_annexes/enumerations/map_uml_enumerations.html)

Junction 將允許方向與車輛一側的虛實線一起檢查。支援白色和 `standard` 白色的虛線、雙虛線及虛實組合。實線、雙實線或 `laneChange="none"` 會封住對應方向。雙黃分隔及對向車道也不產生換道許可。標線顏色、施工標線或細部規則無法確認時會保留來源，並在適用的鄰接邊界回報診斷。連續且同方向可跨的區間會合併。

輸出的 `lane_change_zones` 保留 `source_road_marking`，其中 `road_s_m` 是 OpenDRIVE 道路參考線里程，`source_s_m` 和 `target_s_m` 則各自以車道行進方向的三維弧長計算。彎道會附 `station_pairs_m`，並經核心的車道間距、坡度、方向和路徑衝突檢查。中間車道可同時擁有兩側許可，規劃器會依可用目標判斷。

同一合成路段與兩筆需求分別測白虛線、白實線和單向虛實線。允許區為道路里程 30 至 110 公尺。各組均完成兩筆旅次，實際換道次數依序是 2、0、1。允許的換道均在約 33.15 公尺開始、61.95 公尺完成。測試亦涵蓋反向里程、彎道、同高交叉阻擋與高架分離。場景仍需核對現地標線、適用時段與法規。

```powershell
node research/corridor-marking-demo.mjs
node research/corridor-marking-demo.mjs --case one-way --source | Set-Content -Encoding utf8 .\marking.xodr
node research/import-map-cli.mjs opendrive .\marking.xodr --derive-lane-changes --report
node research/corridor-marking-demo.mjs --case one-way --export .\demo-marking
node research/corridor-cli.mjs .\demo-marking\manifest.json
```

## Lanelet2 自行車權限

可匯入 `subtype=bicycle_lane` 的有向專用道，以及 `participant:bicycle=yes` 的共用車道。`participant:bicycle=no` 和其他明列參與者的限制會保留。通用 `participant:vehicle` 不包含自行車。為保持無標註一般車道的既有授權範圍，普通車道需明列自行車權限。`one_way=no` 或 `one_way:bicycle=no` 的自行車路段會報告未解析雙向拓撲。匯入驗收涵蓋自行車從共用車道騎入專用道且汽車無法使用同一路徑。 [Lanelet2 參與者及行向](https://github.com/fzi-forschungszentrum-informatik/Lanelet2/blob/master/lanelet2_core/doc/LaneletAndAreaTagging.md)

## 由 Lanelet2 共用邊界生成換道區段

兩條可供汽車行駛的同向車道必須分別以左、右邊界引用同一個 OSM way。相同座標使用不同 way 時不建立換道關係。單一邊界被超過兩條車道引用時會產生診斷。`line_thin` 與 `line_thick` 的虛線和虛實組合支援自動推導。明確的 `lane_change=yes/no` 或成對的 `lane_change:left/right=yes/no` 可覆寫白色標線預設方向。單向規則沿 way 原始點序判定，匯入器對齊車道方向時會依需要反轉。未定時的施工標線、有條件標註、路緣與非白色邊界保留來源供辨識。 [Lanelet2 標線與覆寫規格](https://fzi-forschungszentrum-informatik.github.io/Lanelet2/lanelet2_core/LinestringTagging/) · [辨識車道相鄰與反向邊界的規則](https://github.com/fzi-forschungszentrum-informatik/Lanelet2/blob/master/lanelet2_traffic_rules/src/GenericTrafficRules.cpp)

匯入採累積三維弧長生成各車道的 `source_s_m`、`target_s_m`，必要時保存 `station_pairs_m`。兩道中心線按共用邊界的對應進度配對。原始檔若提供中心線，保留其形狀並核對沿行進方向可對應的里程。有前後繼相接的接縫會內縮至少 0.05 公尺，再用核心的車道間距、坡度、方向和其他路徑檢查。`source_road_marking` 記錄 `way_id`、`subtype` 及 `boundary_reversed`，可對回原檔。

三段連續道路的可重跑對照只改中間共用邊界。相同兩筆旅次在虛線、實線及單向虛實線的換道次數分別為 2、0、1。單向組從南側向北側換道，翻轉原始 way 點序後改成從北側向南側換道，兩組都完成全部旅次。彎道測試核對兩車道長度差，實地資料仍須核對標線時段和可用路寬。

施工期間的已確認換道限制可另填 `lane_change_restrictions`，引用已匯入的換道區。 [施工標線的時間與里程欄位](corridor-strategic-lane-change.md#臨時施工標線)

```powershell
node research/corridor-marking-demo.mjs --format lanelet2
node research/corridor-marking-demo.mjs --format lanelet2 --case one-way --reverse-boundary
node research/corridor-marking-demo.mjs --format lanelet2 --case one-way --source | Set-Content -Encoding utf8 .\marking.osm
node research/import-map-cli.mjs lanelet2 .\marking.osm --origin 25,121,12 --derive-lane-changes --report
node research/corridor-marking-demo.mjs --format lanelet2 --case one-way --export .\demo-lanelet-marking
node research/corridor-cli.mjs .\demo-lanelet-marking\manifest.json
```

規格依據。 [Lanelet2 OSM 欄位](https://github.com/fzi-forschungszentrum-informatik/Lanelet2/blob/master/lanelet2_maps/README.md) · [Lanelet2 道路使用權限](https://github.com/fzi-forschungszentrum-informatik/Lanelet2/blob/master/lanelet2_core/doc/LaneletAndAreaTagging.md) · [ASAM 車道連接](https://publications.pages.asam.net/standards/ASAM_OpenDRIVE/ASAM_OpenDRIVE_Specification/v1.8.1/specification/11_lanes/11_05_lane_link.html) · [ASAM 地理參考](https://publications.pages.asam.net/standards/ASAM_OpenDRIVE/ASAM_OpenDRIVE_Specification/v1.8.1/specification/08_coordinate_systems/08_05_geo_referencing.html)
