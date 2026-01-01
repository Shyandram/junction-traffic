# Junction 交通模擬器

[English README](README.en.md) · [Build instructions](BUILDING.en.md)

使用 Node.js 24 執行 `node studio/server.mjs`，即可從瀏覽器開啟 Junction Studio。 [網站、Git 交接與資料來源](docs/packaging.md)

## 研究定位

1. **台灣混流。** 用現地軌跡驗證汽機車、行人與自行車的互動，先從號誌路口的並排、鑽縫、放行與排隊做起。用相同需求、時制與量測範圍比較 Junction 和校正後的 SUMO。 [研究與驗收](docs/sumo-cosim-and-native-core.md#研究價值與驗收)
2. **環境與個體物理。** 用局部雨霧、路面摩擦、坡度、遮蔽及障礙物改變可見性與通行條件。以個別車輛、騎士、行人及物件為單位，驗證煞停、滑移、接觸與事故後占道如何影響周圍車流。 [局部路面與事故車回報](docs/disabled-vehicle-feed.md)

批次命令與連到本機服務的 Studio 共用研究核心，視覺端可讀取實驗的逐步紀錄。 [共用核心與客戶端契約](docs/shared-core.md)

研究版以台灣機車、汽車與行人混合車流為主，程式碼採 Apache License 2.0（見 `LICENSE`）；資料檔維持各自來源的授權（OpenStreetMap 為 ODbL 1.0，高公局資料為政府資料開放授權 1.0），見 `NOTICE`。預定在 v0.7 收尾後公開。研究設計見 [場景與步進介面草案](docs/scenario-step-v0.md)、[場景目錄與覆蓋計畫](docs/scenario-catalog.md)、[多視角與程序生成設計](docs/views-and-generation.md)、[車種與感測器設計](docs/actors-and-sensors.md) 和 [Phase 0 授權與驗收紀錄](docs/phase-0.md)。

## 研究核心與獨立視覺化

閉環代理、台灣實測校正、場景評估和感測器的文獻依據見 [交通文獻與研究設計](docs/traffic-literature.md)。

[外部研究、比較基準與授權紀錄](docs/external-research-and-reuse.md) 整理混流、物理、模擬介面、各國場景和圖資來源，並附 Rapier 剛體對照重跑方式。

[全專案實作目標](docs/implementation-roadmap.md) 列出各模組功能缺口、合成驗收及保留的現地校正工作。

[跨法域交通研究](docs/international-traffic-research.md) 比較十個法域的路權、道路設施與研究場景。[交通問題與實務驗證](docs/traffic-problem-validation.md) 定義如何用現地影像、流量和事故報告對照模擬頻率。

Junction 可獨立執行，也可與 SUMO 雙向交換車流。 [演算法比較、A05 負載及 C++ 遷移](docs/sumo-cosim-and-native-core.md)

Junction 的 C++ 模組已可執行走廊核心的縱向限速及煞停判斷。使用同一場景及重播介面。 [Junction 原生運算](docs/sumo-cosim-and-native-core.md#junction-原生交通與物理核心)

臺灣大道 × 英才路案例也可用 C++ `libsumo` 直接執行整個路網，產出 Studio 可讀的 JSONL。 [原生建置及驗證](docs/sumo-cosim-and-native-core.md#c01-原生-libsumo-後端)

以座標或帶座標的 Google 地圖圖釘選址，也可從本機 OSM 快照建立 SUMO 原生場景。 [桃園與蘇花驗收](docs/map-site-generation.md#直接由-sumo-執行的選址場景)

### 匯入三維道路

本機 Lanelet2 與 OpenDRIVE 來源可轉成共用場景地圖。已解析的案例可接需求並離線執行，原始號誌或路權有缺口的案例會回報診斷。 [支援範圍與指令](docs/map-import.md)

```powershell
node research/import-map-cli.mjs lanelet2 road.osm --origin 25,121,0 | Set-Content -Encoding utf8 map.json
node research/import-map-cli.mjs opendrive road.xodr --report
```

OpenDRIVE 和 Lanelet2 可加 `--derive-lane-changes`，從已辨識的同向車道標線產生換道規則。`node research/corridor-marking-demo.mjs` 可重跑虛線、實線和單向虛實線的同需求比較，使用 `--format lanelet2` 切換測試來源。 [OpenDRIVE 標線匯入](docs/map-import.md#由-opendrive-標線生成換道區段) · [Lanelet2 標線匯入](docs/map-import.md#由-lanelet2-共用邊界生成換道區段)

`node research/corridor-work-zone-demo.mjs` 比較原始標線、局部施工及換道途中生效的施工限制。 [臨時施工標線](docs/corridor-strategic-lane-change.md#臨時施工標線)

Studio「核心 → 實地場景 → 從地圖匯入場景」可用座標或 Google Maps 連結，一鍵下載 OpenStreetMap 快照並產生可離線重跑的近似場景。也可用本機快照。臺灣、英國和美國已有匯入樣本。 [指令、驗收及圖資限制](docs/map-site-generation.md)

蘇花套件可設定背景天候，並依匯入的隧道路形遮蔽雨霧。可用同一批需求對照洞內、橋面和露天段的抓地力，以及洞口光達和雷達量測。 [選址輸入與對照](docs/map-site-generation.md#選址套件的天候與洞口遮蔽)

倫敦樣本可用左側通行、英里限速及跨路段轉向限制生成離線路網。 [倫敦選址與受限路徑](docs/map-site-generation.md#跨路段轉向限制)

同步走廊可由外部交通來源逐步輸入車輛、號誌與出口接收名額，並按相同動作離線重跑。 [介面與桃園 A05 配對](docs/synchronous-boundary.md)

`node research/corridor-ego-braking-demo.mjs` 可固定需求，對照自車降速後同道後車及相鄰車道的反應。 [指令與量測](docs/synchronous-boundary.md#自車降速對照)

物理端可回報碰撞、事故車的移動或停穩姿態與清除。核心依三維占用處理等待與恢復。`node research/corridor-moving-crash-demo.mjs` 比較三車連環追撞對地面與高架車流的影響。 [共用欄位、對照及重跑](docs/disabled-vehicle-feed.md)

`node research/corridor-pileup-demo.mjs` 可重跑 2、5、7 車追撞，包含接觸、每車位移與壓潰。`node research/corridor-surface-patch-demo.mjs` 比較局部油污、清除及不同路層的反應。 [事故標準測試與路面輸入](docs/disabled-vehicle-feed.md#257-輛標準追撞) · [事故與臨時環境變化場景](docs/incident-scenario-coverage.md)

`node research/corridor-road-incident-demo.mjs` 可重跑山崩通報、限速、封閉改道與解除。斷橋可以同步關閉特定橋跨。 [即時通報欄位與交通對照](docs/road-incident-feed.md)

`node research/corridor-response-demo.mjs` 比較現場輪放、救援車進場及拖吊車二次事故。`node research/corridor-freeway-shoulder-demo.mjs` 比較主線、路肩、跨線停妥與緊急停車灣。 [重跑與首批法域配置](docs/incident-response-and-freeway.md)

`node research/corridor-shoulder-reentry.mjs` 比較主線有無來車時，同一輛車駛入路肩、停妥、加速和讓行匯入的時序。 [路肩復行與離線重跑](docs/incident-response-and-freeway.md#路肩停車加速與匯入)

加上 `--compare-repairs` 可重跑行駛故障、路肩停靠、原車修復，以及主線來車和出口封閉對復行的影響。 [修復與復行對照](docs/incident-response-and-freeway.md#修復後的路肩復行)

加上 `--compare-physics-returns` 可重跑原車由物理端停妥後交回核心，再依主線路權復行。 [物理交回與離線重跑](docs/incident-response-and-freeway.md#物理端交回交通核心)

`node research/corridor-pullover-demo.mjs` 注入行駛中的故障，比較可用路肩、避車灣及原地減速等待救援對後車的影響。 [故障輸入與停靠選擇](docs/incident-response-and-freeway.md#故障觸發的停靠選擇)

`node research/corridor-lateral-pullover-demo.mjs` 比較內線故障後逐次換道避車，以及車道封閉、標線和障礙造成的停等。 [跨車道避車與重跑](docs/incident-response-and-freeway.md#故障後跨車道避車)

同一實驗可匯出 `backup-before` 和 `backup-during`，比較避車帶在換道前或換道中封閉時的改選。 [備用停靠點與離線重跑](docs/incident-response-and-freeway.md#避車路線封閉後改選)

`debris` 和 `debris-transfer` 分別重播落物進入避車帶，以及跨線車輛遇到落物時停等、清除和繼續換道。 [移動障礙對照](docs/incident-response-and-freeway.md#移動落物與正在換道的車)

`node research/corridor-late-obstacle-impact.mjs` 可比較無重物、及早煞停和來不及煞停時的步內接觸、雙車道占用與清除。 [回放與通過時間](docs/incident-response-and-freeway.md#換道中來不及煞停的接觸)

`node research/corridor-obstacle-braking-demo.mjs` 比較障礙突然出現、車輛飛落和行人落地時，前車急煞及後車依序減速、無次生碰撞的情況。 [減速量測與重播](docs/incident-response-and-freeway.md#突發障礙後的急煞與後車反應)

`node research/corridor-freeway-exit-demo.mjs` 比較高速公路逐道換至外線下匝道、錯過出口後續行，以及匝道末端號誌回堵時外線與中線的通行差異。 [路徑與重跑方式](docs/incident-response-and-freeway.md#從內線切換至出口匝道)

`node research/ramp-queue-cli.mjs --lanes outer,deceleration,ramp` 從回放量測匝道回堵主線的深度、時段與缺測。 [回堵事件量測](docs/incident-response-and-freeway.md#主線回堵事件量測)

`node research/corridor-rail-crossing-demo.mjs` 比較平交道兩列車重疊告警、出口容量不足和車尾尚未清空的曝險。 [平交道欄位與可重跑場景](docs/rail-crossing.md)

`node research/corridor-rail-crossing-demo.mjs --compare-preemption` 比較下游號誌聯鎖對車尾離軌、列車抵達曝險及側路延誤的影響。 [清空相位與離線重播](docs/rail-crossing.md#下游道路號誌的清空聯鎖)

`node research/corridor-rail-crossing-demo.mjs --compare-notice` 在相同短告警時窗比較下游號誌的同時與提前通知。 [車尾離軌時間與重跑](docs/rail-crossing.md#短告警的提前通知對照)

`node research/corridor-rail-crossing-demo.mjs --compare-entry-hold` 比較提前清空時，有無平交道入口預號誌的曝險與旅次延誤。 [入口管制與重跑](docs/rail-crossing.md#清空綠燈期間的入口預號誌)

`node research/rail-pingshan-replay.mjs` 以運安會屏山巷報告的同步時序核對西正線曝險及東正線對照。 [觀測來源、場景限制與重跑](docs/rail-crossing.md#屏山巷分軌曝險重播)

`node research/rail-pingshan-replay.mjs --compare-detection` 固定屏山巷西線占用，比較障礙偵測及列車告警通路。 [樣本與通知時間](docs/rail-crossing.md#分軌障礙偵測與告警傳遞)

`node research/rail-pingshan-braking-audit.mjs` 比較屏山巷假設告警與報告所載影像初見位置的煞停門檻。加上 `--sweep` 可比較取樣週期、取樣相位與反應延遲，或用 `--confirmation` 比較等待連續占用確認的影響。 [延遲、減速度及可重跑結果](docs/rail-crossing.md#屏山巷告警與煞停條件)

`node research/corridor-bicycle-demo.mjs` 比較汽車與自行車共用車道或分道時的跟車與旅次時間。 [自行車路網與跟車](docs/actors-and-sensors.md#自行車的路網與跟車對照)

`node research/corridor-towing-demo.mjs` 比較固定占道及拖吊移車。`node research/impact-numerics.mjs` 比較撞擊的不同物理子步、車身位移、壓潰和接觸次數。 [拖吊資料與重跑](docs/incident-response-and-freeway.md#拖吊期間的占道和重開) · [車體變形、零件損壞和數值驗證](docs/vehicle-deformation-validation.md)

`node research/corridor-detached-wheel-demo.mjs` 重播車輪脫離、跨道移動、停穩、感測和清除。 [脫落物介面與對照](docs/physics-object-feed.md)

仁水隧道可另外匯入公路局工程斷面，讓普通機車和汽車走各自車道，並以相同需求比較補錄前後。 [分流、洞口合流及試跑結果](docs/map-site-generation.md#用工程斷面補錄仁水隧道車道)

### 橋隧與鄉間走廊

通用走廊可載入道路與需求套件，沿三維車道執行閉環。以下跑內建的 21 分鐘合成案例，並用共用 JSONL 觀測工具顯示第 75 秒。CLI 接受自訂 `manifest.json`，欄位見 [通用走廊閉環](docs/scenario-step-v0.md#通用走廊閉環)。

```powershell
node research/corridor-cli.mjs --example | node research/view-replay.mjs --tick 750
```

比較隧道封閉期間有無山路改道，或查看回堵到橋面的現況。

```powershell
node research/corridor-cli.mjs --compare-closure
node research/corridor-cli.mjs --closure | node research/view-replay.mjs --tick 6600
```

### 多車道幹道與公車停靠

`node research/corridor-transit-demo.mjs` 可重跑 20 分鐘的公車混行、專用道和月台位置對照。公車停站占用實際車道，離站同時受下游號誌和前車限制。 [公車站契約、選址匯入與結果](docs/arterial-transit.md)

`node research/taichung-route300.mjs` 以臺中市 300 路班表範例及官方站牌作雙向對照，使用 OSM 道路參考軸及交通部斷面資料。 [忠明國小至科博館](docs/arterial-transit.md#臺灣大道-300-路忠明國小至科博館)

`node research/yingcai-turn-demand.mjs` 用市府調查的 22 組快慢車道與路口轉向量，比較臺灣大道與英才路的三種號誌方案。 [轉向矩陣與實測差距](docs/arterial-transit.md#臺灣大道二段與英才路轉向車流)

`node research/yingcai-sumo.mjs --out .\yingcai-sumo` 可在本機用 SUMO 1.28.0 重跑同一場景與需求。 [SUMO 外部基準](docs/arterial-transit.md#sumo-外部基準)

### 停車場與集中進出

比較兩道／三道入口閘口，或從獨立觀測工具讀取同一場的路上車流與停車庫存。 [模型與結果](docs/access-and-surge-traffic.md#已可執行的停車場閉環)

`node research/corridor-roadside-demo.mjs` 比較路邊停車、併排違停和合法換道閃避。`node research/corridor-stop-demo.mjs` 比較支線 STOP 加讓行及單純讓行。 [停車對照](docs/access-and-surge-traffic.md#路邊停車違停與閃避) · [STOP 對照](docs/traffic-controls-and-compliance.md#stop-與讓行的閉環對照)

`node research/corridor-all-way-demo.mjs --stress` 可重跑 20 分鐘的四向 STOP 順序比較。`node research/corridor-flashing-demo.mjs` 可比較穩定運轉和閃光切換。 [四向及閃光試跑](docs/traffic-controls-and-compliance.md#四向-stop-與閃光運轉)

`node research/corridor-taiwan-junction-demo.mjs --stress` 固定需求比較台灣路口正常號誌與整組熄燈後恢復。 [無號誌路權及試跑結果](docs/traffic-controls-and-compliance.md#台灣無號誌與整組熄燈)

`node research/corridor-junction-congestion-demo.mjs` 比較壅塞 T 字路口的固定優先與交互放行，逐進口量通過數與等候。 [比較結果與重跑](docs/traffic-controls-and-compliance.md#壅塞時交互放行)

`node research/junction-alternation-cli.mjs --demo --summary` 用相同的軌跡觀測器判讀競爭通過、交替率與觀測覆蓋，也可讀取實地重播。 [定義與資料需求](docs/traffic-controls-and-compliance.md#從軌跡度量交互放行)

```powershell
node research/corridor-cli.mjs --compare-parking
node research/corridor-cli.mjs --parking | node research/view-replay.mjs --tick 6000
```

### 行人穿越、局部霧與路側感測

同一個城鎮穿越場景包含汽車、機車、行人，以及上方獨立橋面車流。晴霧比較固定需求、車道、行人號誌與取樣時刻。終端機可直接讀取 JSONL，顯示第 18 秒的行人、天候和回波摘要。 [模型與驗證結果](docs/weather-visibility-validation.md#已可執行的晴霧對照)

車載感測器隨車身通過坡道、橋面和隧道。晴霧比較可量光達衰減、雷達遮擋及垂直視野，並匯出同時可供離線模擬與視覺化的場景。 [車載試跑與比較](docs/weather-visibility-validation.md#車載晴霧對照)

背景天氣可按步切換，並以隧道遮蔽區控制光達射線的消光及交通代理可用的抓地力與視距。 [橋隧天氣對照與重跑](docs/weather-visibility-validation.md#背景天氣與隧道遮蔽)

毫米波雷達可按射線穿過的降雨計算雙程衰減。固定目標案例可重跑橋面全暴露、洞內全遮蔽和洞口部分暴露的晴雨對照。 [雷達雨衰對照與重跑](docs/weather-visibility-validation.md#毫米波雷達降雨衰減)

`node research/corridor-driver-visibility-demo.mjs` 可配對比較晴天、路側遮蔽與局部濃霧下，首次看見闖入行人、首次減速及行人進入衝突區的時間。 [眼位欄位與離線重播](docs/weather-visibility-validation.md#駕駛眼位遮蔽與閉環反應)

加上 `--compare-radar` 可在相同濃霧下比較前向回波、視野外的空掃描及未裝雷達。 [濃霧警示與閉環反應](docs/weather-visibility-validation.md#濃霧時的雷達警示)

`node research/corridor-median-intrusion.mjs --compare-visibility` 固定高速公路側翻軌跡，比較晴天、分隔帶遮蔽和濃霧下的駕駛視線、路側光達回波及後車減速。 [跨向事故的三組對照](docs/incident-response-and-freeway.md#側翻侵入時的視線與光達)

`node research/corridor-median-intrusion.mjs --compare-driver-response` 固定同一事故與可見性，量測不同注意時間與反應延遲對煞車起點的影響。 [駕駛注意力與反應對照](docs/incident-response-and-freeway.md#同一事故下的駕駛注意力與反應)

直線行穿線可啟用分帶行人模式。桃園 AMIT-SI 四段空拍提供單人序列與兩帶模式的配對實驗，支援離線重跑與場景封裝。 [SUMO 行人模型與桃園空拍對照](docs/amit-pedestrian-striping.md)

同一條行穿線也能按車輛動線設定不同保護區間。桃園案例量測行人與車輛的共用人數、近距離組數，並對照整條封鎖與分帶。 [發生率及離線試跑](docs/amit-crosswalk-encounters.md)

加上 `--compare-followers` 可比較原分帶與參考 SUMO 路口內跟車的可選模式，以及各自與實測的時序差異。 [模型與配對結果](docs/amit-crosswalk-encounters.md#從-sumo-路口內跟車改進放行)

加上 `--compare-turn-protection` 可測量右轉車身掃過直行進口的情況，以及幾何防護對重疊、車流時序與行人共用的影響。 [右轉保護與離線重跑](docs/amit-crosswalk-encounters.md#右轉車身掃掠保護)

加上 `--compare-sublanes` 可對照桃園同車道並排的實測車對、固定機車通道和進線延遲。 [機車通道與保留片段結果](docs/amit-crosswalk-encounters.md#西向內側機車並排通過)

```powershell
node research/corridor-cli.mjs --compare-weather
node research/corridor-cli.mjs --fog-weather | node research/view-replay.mjs --tick 180
```

### 場景生成與多視角

同一場景族、生成器版本、種子與變體號會產生相同套件。下列命令建立橋隧混合走廊，並用核心的 JSONL 生成第 75 秒的斜視 SVG。可改用 `top`、`profile`、`follow` 或 `ego`，跟隨及第一人稱需指定當步在場的 `--agent`。 [場景族與視角用法](docs/views-and-generation.md#可執行的場景生成與觀測)

```powershell
node research/generate-scenario-cli.mjs mixed-corridor .\valley-42 --seed 42 --variant 3
node research/corridor-cli.mjs .\valley-42\manifest.json | node research/view-scene.mjs --tick 750 --view oblique | Set-Content -Encoding utf8 valley.svg
```

程序走廊按區塊索引生成鄉間、橋梁、隧道和坡道。以下比較相同車流與封道條件下的全微觀和混合模式，也可直接讀取較遠的區塊。 [探索走廊與跨尺度驗證](docs/exploration-corridor.md)

```powershell
node research/exploration-cli.mjs
node research/exploration-cli.mjs --chunk=-100000
node research/exploration-cli.mjs --move 2750:-1 --move 4000:-3 --move 5200:-2
node research/simulation-server.mjs --exploration
```

加入匝道需求後，移動窗口可跨過匯流點再回訪，並比較兩個來源的旅行時間與通過量。 [匯流案例、實測欄位與限制](docs/exploration-corridor.md#匝道匯流與封道)

```powershell
node research/exploration-cli.mjs --merge 0 --move 2300:-4 --move 3250:1 --move 4550:-2
```

走廊也能在執行中向東生成新區塊。 [延伸排程、瀏覽器操作與地圖重播](docs/exploration-corridor.md#執行中向東延伸)

```powershell
node research/exploration-cli.mjs --merge 0 --extend 2800:2 --extend 6900:4 --move 6000:3 --move 6920:6
```

研究者可在任一步保存探索狀態，再從同一存檔續跑原方案或替代方案。 [存檔、續跑與分支](docs/exploration-corridor.md#存檔續跑與分支)

```powershell
node research/exploration-cli.mjs --allow-extension --checkpoint .\baseline.json --at 2800
node research/simulation-server.mjs --resume .\baseline.json
```

### 號誌與停止線觀測

已有相位與軌跡的場景可分別量接近區抵達、越過停止線和可觀測紅燈機會。模擬場景也能使用相同計數。 [接近區綁定與統計口徑](docs/traffic-controls-and-compliance.md#已可執行的停止線觀測)

```powershell
node research/signal-compliance-cli.mjs manifest.json approach-bindings.json
```

`node research/corridor-signal-fault-demo.mjs` 可比較正常、單組熄燈、卡紅、卡綠及全熄燈，也能匯出同一核心可離線重播的套件。 [故障欄位及通行對照](docs/traffic-controls-and-compliance.md#單組號誌故障與復歸)

加 `--compare-recovery` 可比較未啟用保護、獨立斷電與獨立閃燈，以及故障清除後的全紅復歸。 [保護輸出與復歸對照](docs/traffic-controls-and-compliance.md#獨立保護輸出與全紅復歸)

`node research/corridor-red-pedestrian-demo.mjs` 可比較同一批行人在紅燈初期等待或嘗試進入，以及地面車輛的停讓。 [紅燈進入與衝突區間](docs/traffic-controls-and-compliance.md#紅燈初期的行人進入)

`node research/corridor-red-vehicle-demo.mjs` 可比較機車守規或在紅燈初期嘗試越線，以及衝突方向汽車的等待。 [汽機車紅燈越線回放](docs/traffic-controls-and-compliance.md#紅燈初期的汽機車越線)

### 同車道機車側向通過

比較相同慢車及機車需求下的單列跟車與低速側向通過，也可把合成場景匯出給本機觀測台。 [模型、合成結果及實測範圍](docs/motorcycle-filtering.md)

```powershell
node research/corridor-cli.mjs --compare-filtering
node research/corridor-cli.mjs --export-filtering .\filtering-scene
node research/simulation-server.mjs --manifest .\filtering-scene\manifest.json
```

### 交通近衝突與實地報告

PET 觀測器對重播和閉環使用同一套計量。下列命令依台中文心向上路口的公開流量做兩次一小時的合成試跑，並列實地報告的原始彙總值與模擬差異。 [事件定義與比較結果](docs/traffic-problem-validation.md#已可執行的-pet-觀測與現地比較)

```powershell
node research/pet-cli.mjs --taichung-reference
node research/pet-cli.mjs --compare-yield
node research/pet-cli.mjs --closed-loop manifest.json pet-bindings.json
```

### 共用核心觀測台

啟動本機模擬服務後，在瀏覽器開啟 [Junction 路口觀測台](http://127.0.0.1:4318/)。

```powershell
node research/simulation-server.mjs
node research/simulation-server.mjs --manifest .\valley-42\manifest.json
```

第一行載入待轉區實驗，第二行可改用標準走廊場景。觀測台可控制播放、暫停、單步和重設，走廊有多種道路結構時可切換路層。兩個客戶端連到同一服務時共用世界狀態。批次報告和完整 JSONL 可直接用 CLI 執行。 [共用核心與客戶端契約](docs/shared-core.md)

`node research/corridor-load-benchmark.mjs --corridors 12 --mode closed --sensors` 可跑 20 分鐘多走廊閉環，量測封路後的車流恢復、核心步進延遲、記憶體與光達負載。 [配對結果與離線重跑](docs/shared-core.md#20-分鐘多走廊閉環壓力測試)

加上 `--connected` 可讓各區車流共用下游隧道和匯流路段，比較封閉後回堵如何從幹道傳回各區。 [相連地區的三組對照](docs/shared-core.md#相連地區與共用隧道瓶頸)

### 待轉區容量閉環實驗

固定路網、號誌與到達需求，比較開放一個與兩個待轉位置。兩組各執行 20 分鐘。以下命令可換種子或將單組狀態串流給獨立俯視工具。

```powershell
# 一次執行兩組並輸出 JSON 結果
node research/capacity-cli.mjs --seed 42

# 顯示雙位容量組在第 40 秒、兩台機車都在待轉區的狀態
node research/capacity-cli.mjs --stream 2 --seed 42 | node research/view-replay.mjs --tick 400
```

報告提供入場與離場、待轉區占用、等待和恢復時間，以及需求與軌跡的 SHA-256。更多定義見 [研究與實作計劃](docs/superpowers/plans/2026-11-21-junction-closed-loop.md) 和 [步進規格](docs/scenario-step-v0.md#待轉區容量閉環實驗)。

### 國道安坑實測偵測器

可離線讀取六個實測站的高公局 XML 節錄，核對車道流量、通過車速及壅塞時間窗。設定同場景的車道斷面後，也可接上核心的微觀重播比較。 [實測結果與執行方式](docs/freeway-vd-study.md)

安坑匯流段至隧道的實地模型可直接跑 3 月 17 日選參數、3 月 24 日保留驗證。 [安坑實地模型](docs/ankeng-field-validation.md)

```powershell
node research/ankeng-vd-cli.mjs
node research/ankeng-vd-cli.mjs --compare-merge
node research/ankeng-vd-cli.mjs --with-ramps
```

三入口模型從 31K+470 主線及 WS、ES 匝道的實測流量，預測匯流段與隧道測站。可離線重跑 4 月 7 日的保留驗證，或將同一場景匯出給獨立視覺化。 [三入口驗證](docs/ankeng-ramp-validation.md)

`node research/ankeng-vd-cli.mjs --compare-capacity` 可重跑 4 月 14 日的四組 Junction 對照。SUMO 1.28.0 的外部基準採相同需求與測站，使用獨立的 Krauss 跟車模型。 [比較結果與 SUMO 重跑方式](docs/ankeng-capacity-comparison.md)

`node research/ankeng-vd-cli.mjs --compare-following` 可在同一安坑場景比較原跟車及採用前車煞車距離的可選模式。 [Krauss 原始碼分析與配對結果](docs/ankeng-moving-leader.md)

`node research/ankeng-vd-cli.mjs --compare-protected-headway --recording-date 2025-04-21` 可在保留大型車及跨車道衝突保護時，比較原跟車和兩種跟車時距。 [兩日實測與 SUMO 對照](docs/ankeng-protected-headway.md)

`node research/ankeng-vd-cli.mjs --compare-admission` 可比較等候車輛以零速入場和依前方安全空間估算入場速度的結果。 [SUMO 入場算法與安坑對照](docs/ankeng-adaptive-entry.md)

`node research/corridor-lane-change-demo.mjs` 比較提早有空檔、稍晚有空檔及持續受阻時的策略換道和固定匯流。場景可匯出給同一核心的視覺化客戶端。 [換道格式、對照與離線重跑](docs/corridor-strategic-lane-change.md)

`node research/corridor-curved-lane-change-demo.mjs` 在不等弧長的彎道重跑同三種對照，並報告目標里程銜接與車身矩形檢查。 [曲線里程對應](docs/corridor-strategic-lane-change.md#曲線與不等弧長)

`node research/corridor-destination-group-demo.mjs` 比較車輛在出口開放及單道封閉時，能否經同一斷面的其他車道完成旅次。 [共用出口斷面](docs/corridor-strategic-lane-change.md#共用出口斷面)

`node research/ankeng-vd-cli.mjs --compare-hypothetical-lane-distribution` 比較安坑固定路徑和兩個假設可跨越的 2→1 區間，並以同一批測站分鐘評分。 [實地需求與分流敏感度](docs/ankeng-lane-distribution-results.md)

`node research/ankeng-vd-cli.mjs --compare-lane-change-commitment` 在同一上游區間比較預留雙道前要求續行空間的影響。 [換道時長、總量與分流對照](docs/ankeng-lane-distribution-results.md#上游換道的續行檢查)

`node research/ankeng-vd-cli.mjs --compare-queue-transfers --recording-date 2025-04-21` 比較小客車原換道、清空檢查與限速短距換道。 [小客車短距換道](docs/ankeng-lane-distribution-results.md#小客車短距換道)

`node research/ankeng-vd-cli.mjs --compare-warmup --recording-date 2025-04-21` 固定同一批評分分鐘，對照四分鐘與十五分鐘的實測入流暖機。 [配對方法與重跑](docs/ankeng-warmup-comparison.md)

`node research/ankeng-vd-cli.mjs --compare-detector-entry --recording-date 2025-04-21` 比較原入口與入口測線對齊後的實際入場、虛擬越線及下游流量。 [模型與結果](docs/ankeng-warmup-comparison.md#讓入場車頭經過原測線)

`node research/ankeng-vd-cli.mjs --compare-path-conflicts` 比較使用 SUMO 動線衝突概念的保護模式與同圖基準。 [來源、安坑對照與離線重跑](docs/ankeng-path-conflicts.md)

`node research/ankeng-vd-cli.mjs --compare-inward-transfer-chain` 在同一份衝突保護和需求下比較固定車道、收束後換道及收束前後接續向內換道。 [場景幾何、分流與通行量](docs/ankeng-inward-transfer-chain.md)

`node research/ankeng-vd-cli.mjs --compare-es-alignment` 在相同原生車種和需求下比較兩條 ES 匝道中心線，並保存各車道第一個重疊影格的車身姿態。 [ES 靜態掃掠與配對重跑](docs/ankeng-vehicle-classes.md#es-匝道中心線對照)

`node research/ankeng-vd-cli.mjs --compare-zipper` 可單獨比較安坑四變三車道處的預測式讓行。 [預測式匯流與配對結果](docs/ankeng-predictive-zipper.md)

`node research/ankeng-vd-cli.mjs --compare-drop-hold` 用車身幾何篩選保護線，再以 4 月 21 日資料配對兩次模擬。 [保護線檢查與 SUMO 對照](docs/ankeng-drop-hold.md)

`node research/ankeng-vd-cli.mjs --compare-class-holds --recording-date 2025-04-21` 比較固定保護線、末端按車種調整及三處皆按車種調整。 [匯流保護與兩日驗證](docs/ankeng-class-holds.md)

`node research/ankeng-vd-cli.mjs --compare-protected-release --recording-date 2025-04-21` 在同一批旅次及保護線下比較三種末端放行方式。`--compare-zipper-turns` 則比較兩種預測式拉鍊的進路優先順序。 [末端放行與兩日實測](docs/ankeng-protected-release.md)

`node research/ankeng-vd-cli.mjs --compare-capacity-transfer --recording-date 2025-04-21` 使用相同需求交叉比較末端清空距離和收束前短距換道，並量測各車道通過量。 [四組配對與重跑](docs/ankeng-protected-release.md#末端清空距離與主線換道的交叉試驗)

`node research/ankeng-vd-cli.mjs --compare-vehicle-classes` 比較以小客車代理或以原生大型車、聯結車執行同一批安坑需求。 [車種、幾何與離線重跑](docs/ankeng-vehicle-classes.md)

### AMIT-SI 台灣實測重播

從陽明交大 Dataverse 取得 AMIT-SI CSV 後，現有重播核心可離線對齊軌跡、停止線與號誌。A03-01 已完整讀取 450,972 筆觀測，亦可用原始車頭量測指定行向通過量。 [資料來源、使用條件與重跑](docs/amit-replay.md)

可用 A03-01 擬合分車種縱向速度模型，固定權重對照桃園及高雄留出片段。研究指令同時輸出短期預測誤差和同需求的純規則閉環基準。 [模型、結果與離線重跑](docs/amit-learned-speed.md)

```powershell
node research/amit-replay-cli.mjs .\A03\A03-01 --release 4.3 --approach A --exit CO --toward 1,0
```

也可使用同地點的三個片段做單一行向閉環對照，從實測上游線輸入需求，核對下游通過量與旅行時間。 [桃園 A03 對照結果與重跑](docs/amit-calibration.md)

跨場址及雙車道報告另含按車種、燈色與轉紅經過時間分組的越線統計。 [桃園與高雄的紅燈越線對照](docs/amit-cross-site.md#紅燈越線時序)

`node research/amit-cross-site-cli.mjs` 可將桃園 A03 選出的固定參數套用於高雄 A04，核對不同路口的出口量、分相位旅行時間與機車放行時距。 [跨路口實測與重跑](docs/amit-cross-site.md)

`node research/amit-parallel-cli.mjs` 用同一批高雄 A04 旅次、相位與量測線比較單通道和依標線建成的兩條直行通道，並可匯出共用核心場景。 [車道幾何、配對結果與重跑](docs/amit-parallel-through.md)

加上 `--shared-right-exit D` 可加入高雄 A 進口外側兼用道的原始右轉需求與 `AR` 相位。 [直行兼右轉的實測比較](docs/amit-parallel-through.md#外側直行兼右轉對照)

加入 `--divider-survey research/fixtures/amit-a04-dividers.json` 後，可用同一個車身觀測器量測 A04 空拍與閉環模擬的白實線跨越頻率。 [完整跨越、發生率及實地限制](docs/amit-lane-boundary.md)

加上 `--motorcycle-crossing-probability 1` 可在相同雙車道和需求上測試主動換道，報告各相位的實測跨線率、模擬跨線率及換道期間的車身重疊檢查。 [配對結果與離線重跑](docs/amit-lane-boundary.md#機車換道與實線跨越對照)

`--minimum-closing-speed-mps 1` 可進一步測試騎士與前車速度差的影響，報告包含跨線前的鄰車位置與投影間距。 [接近速度對照](docs/amit-lane-boundary.md#以接近速度檢查跨線)

`--crossing-commitment compact-keep-clear-v1` 可測試航向受限的短距換道及完整清空檢查。 [短距換道與跨線停留對照](docs/amit-lane-boundary.md#清空空間與短距換道)

同一命令加上 `--split-outer-motorcycle` 可比較雙通道與外側機車雙子路徑，量測短時距、並排證據及同時放行。 [機車放行與實測對照](docs/amit-motorcycle-discharge.md)

指定 `--queue-start-response research/fixtures/amit-a04-start-response.json` 可在相同三路徑上單獨比較首車起步反應。 [綠燈分窗、時距與離線重跑](docs/amit-green-start-response.md)

### 合成記錄重播

在專案目錄使用 Node.js 即可執行 20 分鐘合成重播。研究核心可單獨計算指標，也可將地圖與時間步透過 JSONL 傳給獨立視覺化。無需安裝套件或啟動瀏覽器。

```powershell
# 計算各車種的車速、加速度與車道縱向淨間距
node research/replay-cli.mjs

# 將串流交給終端機俯視工具，顯示模擬時間 16 秒的畫面
node research/replay-cli.mjs --stream | node research/view-replay.mjs --tick 160

# 另存合成場景，再從檔案重播
node research/replay-cli.mjs --generate synthetic-junction
node research/replay-cli.mjs synthetic-junction/manifest.json

node --test "research/*.test.mjs"
```

`--generate` 需指定尚未存在的目錄。`view-replay.mjs --follow` 可隨串流更新畫面，每個模擬秒取樣一次並輸出最後一幀。串流按運算和讀取速度送出。格式與載入介面見 [研究核心重播與串流](docs/scenario-step-v0.md#首版重播實作)。

## 舊版獨立瀏覽器展示

`index.html` 保留早期的離線 3D 與手動駕駛示範。那個展示有自己的簡化引擎。研究結果、多介面同步與精度驗收使用上方的共用核心觀測台。

- **時間**可以暫停、繼續、單步前進 1/60 秒、重設，以及切換 0.5～4 倍速。若系統設定偏好減少動態效果，模擬會從暫停開始。
- **視角**可切換斜視與俯視，也可旋轉或縮放。進入手動駕駛後可切換跟車視角。
- **手動駕駛**可用 W／S 前進或倒車、A／D 轉向、空白鍵煞車，也可用方向鍵或按住畫面按鈕。
- **車流**可設定目標車輛數與每個方向的綠燈時間。降低目標時，既有車輛會跑完路線，直到場上車輛低於目標才會補車。
- **重現場景**用相同的設定與種子重設，即可重現自動車流。按「套用」會使用輸入的種子並重設。

### 舊版展示實作

地圖包含一個右側通行的四向路口。背景車輛沿直行路線行駛，依前車與號誌調整速度。號誌依序顯示綠燈、黃燈和全紅，待原方向車流通過衝突區後才放行另一方向。自車可轉彎，撞到車輛或離開道路時會停止並記錄一次接觸。

- `simulation.js` 管理固定步長、種子、號誌、背景交通和自車。
- `renderer.js` 將程序生成的 3D 場景投影到 Canvas。
- `app.js` 處理瀏覽器輸入、時間控制與即時指標。

車輛採簡化的運動與碰撞模型，場景目前只含單一路口。這版適合觀察號誌與車流，尚無相機或光達感測資料輸出、可匯入的道路網或 Python API。
