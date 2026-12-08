# 用地圖座標生成 Junction 場景

Studio「核心 → 實地場景 → 從地圖匯入場景」可輸入座標或 Google Maps 連結，設定通行側與半寬後點「一鍵匯入場景」。Studio 取得 OSM 快照並用同一個離線生成器建立套件與重播。單獨下載快照、選擇本機快照與工程補錄也可使用。 [Studio 操作與 API](../studio/README.md) · [來源與授權](external-research-and-reuse.md#一鍵匯入地圖)

貼入 WGS84 緯度、經度，或帶座標的 Google Maps 搜尋連結，指定半寬後即可預覽本機 OpenStreetMap 快照內的道路。連結只在本機解析，生成器從另外提供的 OSM JSON 取路網。地點圖釘和檢視中心會用不同標記顯示。只有店名、Place ID、路線或短網址時，可回到地圖複製座標。 [Google Maps 座標連結格式](https://developers.google.com/maps/documentation/urls/get-started) · [OpenStreetMap 授權與署名](https://www.openstreetmap.org/copyright)

## 直接由 SUMO 執行的選址場景

`sumo-site.mjs` 接受同一種座標或圖釘，使用本機 OSM 快照交給 `netconvert`，再由 C++ `libsumo` 執行整個快照路網。中心與半寬定義需求必須經過的範圍。路網仍保留圈外的入口、出口與接線，以便讓車進出研究區。快照有宣告範圍時，選址必須完全落在範圍內。匯出保存快照 SHA-256、OSM 署名、編譯後路網、逐車需求和逐步事件。圖釘提供座標，路網來自先前保存的 OSM 檔。 [原生建置](sumo-cosim-and-native-core.md#c01-原生-libsumo-後端) · [SUMO OSM 匯入](https://eclipse.dev/sumo/docs/Networks/Import/OpenStreetMap.html)

```powershell
$env:SUMO_HOME = (Resolve-Path '.verification/sumo-1.28.0-native-sdk/sumo-win64-1.28.0').Path
$native = '.verification/c01-native-build/Release/junction-libsumo.exe'
node research/sumo-site.mjs '25.006206,121.312167' --osm research/fixtures/place-a05/osm.json --native $native --out .verification/a05-sumo-site
node research/sumo-site.mjs '24.2203678,121.689306' --osm research/fixtures/place-bridge-tunnel/osm.json --native $native --duration-seconds 1200 --out .verification/suhua-sumo-site
```

出場報告包括車道權限、逐行向號誌索引和圖資編譯警告。預設用種子 42，依每小時 300 輛與前 120 秒發車產生固定車種及路線，`--half-m`、`--per-hour`、`--demand-seconds`、`--motorcycle-share` 和 `--sample-stride` 可調。步進固定為 0.1 秒，預設每秒在 `replay.jsonl` 留一幀，逐車發車與抵達仍保留原步號。號誌狀態及可得的道路坡度直接取自 SUMO，車心由車頭與當地姿態推算。 [SUMO 車輛觀測欄位](https://eclipse.dev/sumo/docs/TraCI/Vehicle_Value_Retrieval.html)

| 場址 | 車道／連接線 | 號誌控制器／受控行向 | 旅次完成 | Studio 幀 |
| --- | ---: | ---: | ---: | ---: |
| 桃園 A05｜春日路 × 民光東路 | 257／285 | 60／204 | 15／15 | 601 |
| 蘇花｜仁水隧道、清水溪橋及明線 | 94／100 | 2／12 | 15／15 | 1,201 |

兩個場址各用座標與圖釘重跑，需求、原生逐步記錄、Studio 重播及報告逐位元組相同。用同一編譯路網、需求、步長和種子執行獨立 SUMO 1.28.0，逐車路線及統計的車輛、安全、傳送欄位均相同。兩組無 SUMO 碰撞或傳送紀錄。蘇花的 15 輛車都在重播中依實際路線經過隧道、橋面及橋南明線。 [對照與雜湊](../.verification/sumo-site-native-v2/comparison.json) · [桃園重播](../.verification/sumo-site-native-v2/a05/replay.jsonl) · [蘇花重播](../.verification/sumo-site-native-v2/suhua/replay.jsonl)

獨立 SUMO 的 FCD 以小數點後八位輸出。以決策步與程序步末的 0.1 秒差對時後，共核對 7,853 筆車道、車頭位置、車道里程、航向、速度及坡度。車道 ID 全數相同，各數值差距均低於各自單位的 0.000001。這項驗收量的是整合對 SUMO 行為的保真度，與現地準確度需另行比較。 [FCD 格式與精度](https://eclipse.dev/sumo/docs/Simulation/Output/FCDOutput.html#precision) · [逐場址誤差](../.verification/sumo-site-native-v2/comparison.json)

路權與號誌採編譯後的 SUMO 設定，號誌時相和需求未以實地資料校正。高程優先保留 OSM 可用的高程標籤，其餘由 SUMO 按道路層級及 6 公尺層間距推估。蘇花報告保留 netconvert 對局部坡度超過 20% 的警告，橋隧和洞口高程仍須用工程斷面或測量值校正。此入口目前驗證汽機車及離線觀測。 [SUMO 高程推估](https://eclipse.dev/sumo/docs/Networks/Import/OpenStreetMap.html#elevation-data) · [蘇花來源與現地限制](../research/fixtures/place-bridge-tunnel/README.md)

### 原生 SUMO 的天候與感測重播

`sumo-site.mjs` 可加入 `--weather WEATHER.json`、`--range-sensors SENSORS.json` 和 `--driver-visibility VISIBILITY.json`。雨霧、雷達、光達及駕駛視線使用與 Junction 走廊相同的設定格式。固定感測器使用選址的 ENU 座標，車載感測器使用 SUMO 代理 ID 及車身局部座標。每筆量測採對應步末的車頭位置、航向、坡度及速度。Junction 以同一場模擬的車身姿態與環境計算感測，SUMO 照原車流設定推進。 [SUMO 逐步車身欄位](https://sumo.dlr.de/docs/TraCI/Vehicle_Value_Retrieval.html) · [共用設定格式](scenario-step-v0.md#局部天候與感測器)

`--tunnel-clearance` 以指定公尺淨高，沿編譯後的隧道車道與兩端皆在隧道內的連接線生成局部遮蔽。蘇花案例用 5 公尺淨高，比較晴天、每小時 50 毫米降雨及 60 公尺能見度，再與同一場雨霧下的隧道遮蔽配對。道線、高程與洞口位置採編譯後的近似值。此處從隧道車道末端到橋面另有約 0.73 公尺的內部連接線，模型將該段視為洞外。氣象、感測器及淨高是合成試驗輸入。 [蘇花場址資料](../research/fixtures/place-bridge-tunnel/README.md)

| 時點與車輛位置 | 光達強度，晴天／雨霧／遮蔽 | 77 GHz 雷達雨衰（dB），晴天／雨霧／遮蔽 | 駕駛視線，晴天／雨霧／遮蔽 |
| --- | ---: | ---: | --- |
| 334 秒，載體及目標在仁水隧道 | 1／0.0380／1 | 0／1.31／0 | 可見／衰減／可見 |
| 344 秒，從隧道觀測清水溪橋 | 1／0.00109／0.01328 | 0／2.65／1.71 | 可見／衰減／衰減 |
| 347 秒，從清水溪橋觀測露天段 | 1／0.000365／0.000365 | 0／3.06／3.06 | 可見／衰減／衰減 |

342 秒的視線已有部分經過洞外。遮蔽使雷達雨衰由 2.38 降至 0.53 dB，該幀的駕駛視線從衰減恢復可見。晴天、雨霧及遮蔽三組皆完成 15 趟，原生逐步記錄及輸出的交通欄位雜湊一致。座標與 Google Maps 圖釘所生成的遮蔽報告及重播一致。Studio 的重播讀取器完整讀取 1,201 幀，逐幀可取出感測量測。 [逐幀驗證](../.verification/sumo-site-environment-v1/verification.json)

```powershell
$fixture = 'research/fixtures/place-bridge-tunnel'
node research/sumo-site.mjs '24.2203678,121.689306' --osm "$fixture/osm.json" --native $native --duration-seconds 1200 --sample-stride 10 --weather "$fixture/rain-fog.json" --tunnel-clearance 5 --range-sensors "$fixture/range-sensors.json" --driver-visibility "$fixture/driver-visibility.json" --out .verification/suhua-sensors
```

刪去 `--tunnel-clearance 5` 可得到不遮蔽雨霧組。再省略 `--weather` 可得到晴天組。未設定步距時，感測或視線模式會保留每 0.1 秒一幀。指定每十步一幀時，感測週期和相位須落在原生重播可用的取樣時點。此例的條件檔和設定雜湊保存在輸出目錄。每幀帶當步天候區域的完整定義，20 分鐘、每秒一幀的遮蔽 JSONL 約 208 MB。 [輸出與取樣實作](../research/sumo-native-replay.mjs)

## 預覽與離線重跑

下列指令使用已保存、可核對 SHA-256 的本機快照。

```powershell
$pin = 'https://www.google.com/maps/search/?api=1&query=25.006206%2C121.312167'
node research/site-scenario-cli.mjs $pin --half-size 150 --osm research/fixtures/place-a05/osm.json --source-record research/fixtures/place-a05/sources.json
node research/site-scenario-cli.mjs $pin --half-size 150 --osm research/fixtures/place-a05/osm.json --source-record research/fixtures/place-a05/sources.json --approximate --output .\taoyuan-a05
node research/site-scenario-cli.mjs '24.2203678,121.689306' --half-size 150 --osm research/fixtures/place-bridge-tunnel/osm.json --approximate --output .\suhua-south-portal

node research/corridor-cli.mjs .\taoyuan-a05\manifest.json | node research/view-scene.mjs --tick 1000 --view top
node research/corridor-cli.mjs .\suhua-south-portal\manifest.json | node research/view-scene.mjs --tick 600 --view oblique
```

預覽列出座標範圍、圖資雜湊、候選旅程與診斷，`--map` 另輸出完整地圖。匯出加 `--approximate` 明確選用模型假設。預設種子為 42、合成需求 12 筆，可用 `--seed` 及 `--trips` 指定。以 `--route-from` 與 `--route-to` 可使用預覽中已知的車道 ID 覆寫自動選擇。輸出按一般走廊套件格式寫入新目錄，並可用 `simulation-server.mjs --manifest` 開啟同一核心的本機觀察介面。

在同一份 OSM 快照上以 `--traffic-profile mixed|peak|closure` 產生可重跑的交通案例。匯入器優先選擇可通行且進、出口各異的路線，最多六條。一般流量與定時封道預設各 24 筆旅次。兩者使用同一種子時有相同的需求，定時封道組在首筆旅次入場前封閉其入口車道 30 秒，再開放通行。尖峰預設 48 筆旅次，抵達間隔更短。預覽列出候選路線，套件記錄種子、採用路線與封道時段。只有一條合格路線時會在預覽中標示。指定起訖車道時請使用 `single`。

`--vehicles-per-hour` 設定整個選區的合成抵達率，`--trips` 設定旅次總數，`--motorcycle-percent` 設定可通行路線上的目標機車比例。若路線禁止機車，該筆需求使用汽車。這些參數留空會使用案例預設。

機車比例留空時，依序採用：這次執行的設定、地點自己的設定、該國的預設、全球假設。每個地點可以沒有機車（設 0%）或很少。
- 英國：1%。來源是英國交通部 *Road traffic estimates in Great Britain: 2023* 的 Table 1，機車占全英國機動車行駛里程 2.9／330.8 ≈ 0.88%，取整數。
- 美國：1%。來源是聯邦公路總署 *Highway Statistics 2023* Table VM-1，機車占全美行駛里程 20,181／3,246,817 ≈ 0.62%，取整數。
- 台灣：沒有。找不到可引用的車流機車比例（交通部的運具調查是旅次占比，登記數是保有數，都不是路上車流），所以沿用全球假設：約每三輛有一輛機車（約 33%）。這是假設，不是量測。要精確請在這次執行直接設定。
- 其他國家，或無法判斷國家的地點：同樣沿用全球假設。國家由座標對照內建的粗略輪廓判斷（只含台灣、英國本島大部分、美國本土），靠近國界可能判成未知。

這些是全國的行駛里程占比，不代表某個路口，也只是旅次的車種抽樣比例，所以預覽與執行時畫面會寫出採用的比例與來源，隨時可改。套件的 `generation.motorcycle_mix` 記下採用的預設與來源；用這次執行的設定時只記 `motorcycle_percent`。地點與國家預設的資料在 `studio/js/vehicle-mix-data.js`，粗略輪廓在 `studio/js/country-coarse.js`。

`--traffic-profile crash` 加入一組雙車追撞，與同種子、同車流設定的一般流量案例共用背景需求。前後車在首筆背景旅次進場前就位。預覽的 `crash_lanes` 列出使用中路線上有至少 24 公尺近水平直線的車道。可用 `--crash-lane <lane_id>` 指定其中一條，或由程式選擇。`--crash-speed-kmh` 設定後車初速（10–36 km/h，預設 28.8 km/h）。物理核心求解接觸、損壞和事故車停穩。`--clearance-seconds` 設定碰撞後多久清場，預設 30 秒。沒有合適路段時，匯出會指出這項要求。套件附 `actions.jsonl`，以 `node research/corridor-cli.mjs <package>/manifest.json --actions <package>/actions.jsonl` 重跑。Studio 會自動載入動作記錄。

自備圖資可使用 OpenStreetMap API 0.6 或相容的本地 OSM JSON。保留所有要使用之道路的完整節點引用、控制節點和相關轉向限制。已聲明的來源範圍不足以覆蓋選址、快照缺節點或選址內有未解的轉向限制時，程式會要求先補正資料。預覽會列出可定位的限制。 `--source-record` 可提供下載時間、原始檔雜湊和網址，其子集雜湊須與讀入快照相符。 [OSM API 0.6](https://wiki.openstreetmap.org/wiki/OpenStreetMap_API) · [OSM JSON 格式](https://wiki.openstreetmap.org/wiki/OSM_JSON)

## 實地案例驗收

兩例均從中心向東、西、南、北各裁 150 公尺。相同座標與 Google Maps 座標圖釘產出逐位元組一致的套件。兩套件各送入標準 `CorridorWorld`，逐步狀態、動作及事件的雜湊也一致。

| 場景 | 匯入車道 | 試跑路線 | 旅次完成／需求 |
| --- | ---: | --- | ---: |
| 桃園春日路 × 民光東路 | 89 | 經民光東路穿過分隔道路的兩個交會節點，約 317 公尺 | 12／12 |
| 仁水隧道南口 → 清水溪橋 → 橋南露天路堤 | 17 | 保留同一條台 9 線由洞內經橋面再到露天段，約 324 公尺 | 12／12 |

Studio 的 `studio-run.json` 保存輸入解析、本機快照、來源與斷面檔的 SHA-256，以及套件重播雜湊。已用核心命令重新讀取四個 Studio 匯出的套件。A05 的 Google Maps 搜尋連結與直接座標各產生 18,444 幀，雜湊相同。蘇花未補斷面和已補斷面的套件分別產生 12,350 和 12,351 幀，已補斷面組重現四次洞口合流讓行。四組都完成 12 筆需求，並分別與原 Studio 重播的位元組相同。這項驗收的範圍是選址、來源、離線資料契約與重播。

桃園 A05 選址與 OSM 兩個交會節點的中點相距約 1.75 公尺。兩者可核對選址和路口所在位置。快照的四個主進場號誌有獨立來源節點，實際時相、標線和行向授權仍待核對。路線的合成車流最後一筆在 822.2 秒完成。 [桃園圖資、獨立位置參考與限制](../research/fixtures/place-a05/README.md)

仁水隧道和清水溪橋由快照中的同一洞口節點連接。官方工程資料確認這兩個結構相接，也提供設計長度供比對。例中保留的橋下服務路在平面投影可交疊，拓撲按來源節點建立。完整快照走線的橋長約 84 公尺，工程設計資料為 106 公尺，兩者的結構範圍須另外核對。路線的合成車流最後一筆在 169.8 秒完成。 [蘇花圖資與工程比對](../research/fixtures/place-bridge-tunnel/README.md) · [公路局蘇花改工程論壇論文集](https://ws.thb.gov.tw/001/Upload/OldFile_suhua/upload/file/20200304160636_8422.pdf)

## 現有模型假設

水平位置用 WGS84 轉本地 ENU。按 OSM 節點共用關係建立接線，未共用節點的投影交叉維持分離。裁切後出界又回到範圍的路段各自保留，各方向車道數優先採標籤。車道中心由 OSM 道路線和 3.25 公尺估計寬度生成，路口轉向連接用方向角及內外車道估計。符合條件的共用單線沿用核心的窄路占用。已解析的節點型轉向限制會套用在接線上，涵蓋多段道路的限制由路徑搜尋執行。 [兩端可停讓的共用單線](#兩端可停讓的共用單線)

橋面、洞底與路面的高度暫供幾何示意。局部模型把有連接的結構過渡接起來，以 6 公尺作為插值前的模型層間距。OSM 的 `layer` 只提供道路的相對層次，這裡的高度屬生成假設。橋隧剖面、坡度、淨空、車道寬度和路口號誌均需有量測或官方資料才能做場址研究。上述台 9 線案例使用 OSM 車道數作基準，補錄斷面的做法見下節。

### 選址套件的天候與洞口遮蔽

匯出可加 `--ambient-weather`，讀入背景天候 JSON 物件或按步變換的時段陣列。再加 `--tunnel-clearance`，用指定的公尺淨高沿已匯入的隧道生成遮蔽。遮蔽沿原始車道橫斷面與縱坡延伸到地圖的洞口，包含為交通接線裁短的部分。套件將天候寫到 `weather.json`，manifest 留下遮蔽來源道路、淨高及體積數。場址沒有可駛隧道時，指定淨高會得到明確錯誤。 [天候資料契約](scenario-step-v0.md#局部天候與感測器)

```powershell
'{"condition":"rain","rain_mm_h":45,"visibility_m":70,"grip_scale":0.65}' | Set-Content -Encoding utf8 .\site-rain.json
$pin = 'https://www.google.com/maps/search/?api=1&query=24.2203678%2C121.689306'
node research/site-scenario-cli.mjs $pin --osm research/fixtures/place-bridge-tunnel/osm.json --approximate --ambient-weather .\site-rain.json --tunnel-clearance 5 --output .\suhua-rain-sheltered
node research/corridor-cli.mjs .\suhua-rain-sheltered\manifest.json
node --test --test-name-pattern 'Suhua packages carry' research/site-scenario.test.mjs
```

蘇花南口用相同種子 42、相同 12 趟需求，對照晴天、全段有雨、以及洞內遮蔽三組。洞內取樣點在遮蔽組的背景雨量為 0、抓地力比例為 1。清水溪橋和露天段仍是每小時 45 毫米及 0.65。固定光達及 77 GHz 雷達對洞外同一個目標量測，感測器與目標中心之間相距 10.51 公尺。

| 模式 | 受雨路徑（公尺） | LiDAR 標準化強度 | 雷達雙程雨衰（dB） | 完成旅次 | 末車抵達（秒） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 晴天 | 0.00 | 1.000 | 0.000 | 12／12 | 169.8 |
| 全段有雨 | 10.51 | 0.445 | 0.365 | 12／12 | 172.4 |
| 有雨，洞內遮蔽 | 5.30 | 0.694 | 0.184 | 12／12 | 172.4 |

LiDAR 強度積分到回波表面，雷達及表列受雨路徑以目標中心計算。相同座標與 Google Maps 座標圖釘的遮蔽套件和 12,349 步重播一致。5 公尺淨高、路面以下 0.25 公尺的容差、洞口位置以及雨量與抓地力設定都是模型輸入。洞內滲水、噴濺、霧氣入洞與實際通風需要資料另設局部天候。 [蘇花場址及圖資限制](../research/fixtures/place-bridge-tunnel/README.md)

另用工程橫斷面與測試縱斷面跑同一流程，四條洞內車道的地表取樣皆受遮蔽，同一位置上方 5.01 公尺的取樣保留背景降雨。12 趟需求都完成。 [用工程斷面補錄仁水隧道車道](#用工程斷面補錄仁水隧道車道)

### 補錄道路縱斷面

`--vertical-profiles` 可用指定座標系的道路縱斷面覆寫高度估算。檔案需記錄 `site-vertical-profiles-v1`、OSM 快照 SHA-256、選址 `origin`、來源及每條道路的控制點。每一筆 `up_m` 都是相對這個 ENU 原點的垂直座標。若來源為水準高程、橢球高或工程樁號，須先定位控制點並轉換至檔案指定的座標系。 [OSM layer 定義](https://wiki.openstreetmap.org/wiki/Key%3Alayer) · [GeographicLib 局部直角座標](https://geographiclib.sourceforge.io/2009-03/classGeographicLib_1_1LocalCartesian.html)

以來源道路節點順序提供首末控制點，可在中間加點。核心按平面里程插值後再做場景裁切及車道偏移。若兩條補錄道路共用節點，其高度須一致。未補錄的相接道路會沿用共用點的高度，並在 `unprofiled_road_tied_to_vertical_profile` 記錄其餘剖面仍屬近似。來源可標為 `survey`、`design` 或 `synthetic`，前兩者需提供可追溯網址及參考位置。預覽與地圖記錄來源和套用的 OSM way，場景清單記錄輸入檔雜湊。

```powershell
node research/site-scenario-cli.mjs '24.2203678,121.689306' --osm research/fixtures/place-bridge-tunnel/osm.json --vertical-profiles research/fixtures/place-bridge-tunnel/vertical-profiles-synthetic.json --approximate --output .\suhua-profile-test
```

以仁水隧道南口、清水溪橋及橋南明線的真實路網進行離線對照。三段都使用合成控制點，另保留平面投影相交且拓撲分離的橋下服務路。選址座標和 Google Maps 座標連結產生逐位元相同的套件及步進重播。相同種子下，估算與補錄兩組都完成 12 筆旅次且最後一筆均於 169.8 秒完成。首車進入隧道段時的模型高度由 −6.00 公尺改為 +9.25 公尺，補錄後跨過下方服務路中心線時，兩條車道中心線的模型高度差介於 7 至 8 公尺。這組數值供回歸測試，橋底淨空、橫坡與人行道高程需另有資料。 [合成控制點](../research/fixtures/place-bridge-tunnel/vertical-profiles-synthetic.json)

不同節點的合成放行各自運作，每組 18 秒綠與 3 秒全紅，同節點的動線共用既有核心的衝突保護。兩個例子都只生成一條選定路線的合成旅次。完成率與旅行時間驗收的是裁切、拓撲、套件與閉環運作，現地流量、合法轉向、機車專用設施、現況相位與實測旅行時間仍需要場址資料。 [共用套件與視角](views-and-generation.md#從-google-地圖選址生成實地場景)

## 左側通行與倫敦驗收

`--driving-side left` 將雙向道路的車道放在各自行駛方向的左側。車道索引與 OSM 車道列表仍由行駛方向左到右排列，左右轉使用各自的邊緣車道。直行接線以靠近道路中央的車道為對齊起點。補錄的斷面仍從中央往路緣排列，由編譯器轉成同一個行向索引。省略選項時為右側，通行側寫入預覽和匯出套件。OSM 的數字限速按 km/h 處理，另支援明列的 `km/h` 和 `mph`。 [英國 Highway Code 第 160 條](https://www.gov.uk/guidance/the-highway-code/using-the-road-159-to-203#rule-160) · [OSM 限速標註](https://wiki.openstreetmap.org/wiki/Key:maxspeed)

倫敦 Bloomsbury 公開快照以 80 公尺半寬裁切，匯入 50 條車道及 52 個動線，選定 Gordon Square 到 Tavistock Square 約 203 公尺的路線。座標與 Google Maps 搜尋連結匯出逐位元相同的套件，離線步進雜湊也一致。12 輛合成旅次均完成，最後一輛於 130.1 秒離場。本例驗收通行側、車道接線及重播，實際標線、混合交通優先次序和號誌時序需另外核對。 [快照來源與場址限制](../research/fixtures/place-london-bloomsbury/README.md)

```powershell
$pin = 'https://www.google.com/maps/search/?api=1&query=51.5238%2C-0.1295'
node research/site-scenario-cli.mjs $pin --half-size 80 --driving-side left --osm research/fixtures/place-london-bloomsbury/osm.json --source-record research/fixtures/place-london-bloomsbury/sources.json --route-from 'osm:17513383:0:0:forward:0' --route-to 'osm:3241842:0:0:forward:0' --approximate --output .\london-bloomsbury
node research/corridor-cli.mjs .\london-bloomsbury\manifest.json
```

### 跨路段轉向限制

對可確認行向、路段順序及連接點的 OSM `from → via way → to`，匯出地圖保留 `route_restrictions`。每組代表同一路段同一行向的車道。路徑搜尋會記住已符合的車道序列，處理 `no_*` 禁止完整轉向及 `only_*` 沿指定道路續行。核心驗證同步邊界的明確路徑，也在封路改道時帶入本次行程已行駛的前綴。車輛從場景邊界入場時，場景外的行駛歷史不在這個模型內。 [OpenStreetMap 轉向限制資料格式](https://wiki.openstreetmap.org/wiki/Relation:restriction)

節點型及跨路段關係的已建模車種例外會保存在 `route_restrictions[].except_types`。路徑搜尋、明確路徑驗證與帶歷史的改道會按代理車種判定。例外仍須符合道路准行車種、轉向接線和號誌。支援 `motorcar`、`motorcycle`、`bus`、`bicycle`、`hgv` 和 `psv`。其中 `psv` 對應公車並記錄近似診斷，未細分計程車。選址匯入尚無獨立的 `moped` 車種。遇到 `except=moped` 時，保留已建模車種適用的轉向限制，並以 `turn_exception_moped_unmodeled` 記錄原關係 ID。 [OpenStreetMap 例外車種](https://wiki.openstreetmap.org/wiki/Key:except)

僅限特定車種的 OSM `restriction:<vehicle>` 存為 `applies_to_types`，舊式 `type=restriction:<vehicle>` 也支援。相同關係可對多種車套用同一限制。一般與車種專屬規則在同一關係內混用時仍保留阻擋診斷。 [OpenStreetMap 轉向限制資料格式](https://wiki.openstreetmap.org/wiki/Relation:restriction)

編製場景時，可在路徑限制加入 `active_ticks: [{ tick, until_tick }]`。以決策步（含起點、至終點前）判定車頭能否進入受限接線。作用中的規則可令綠燈前的車等待，過期後按原路線繼續。已進入接線的車照常清空。路徑可在時段開始前建好，等待幀的 `wait_reason` 是 `turn_restriction`。

OSM `restriction:conditional` 與 `restriction:<vehicle>:conditional` 可匯入星期、每日時段、多段時窗及跨午夜的限制。使用 `--start-time '2026-11-23T08:59:30+08:00' --time-zone Asia/Taipei` 指定模擬開始的絕對時刻與規則採用的當地時區。匯出會保留原標註及時鐘設定，共用核心按實際跑程轉成模擬步。缺少時鐘、國定假日、日期範圍及依車重等未支援條件仍回報阻擋診斷。 [OpenStreetMap 條件限制資料格式](https://wiki.openstreetmap.org/wiki/Conditional_restrictions)

接點不唯一、鏈路裁切不完整或無法對應例外車種時也有阻擋診斷。涉及受限路段的匯入換道區會省略並記錄原因。合成路口的工作日禁行於當地 09:00 解除，汽車先通過，受限機車等到解除後通過，兩車皆抵達。同一時刻改到週六，工作日管制不生效。

在同一倫敦快照改用 `51.5241,-0.1285`、半寬 90 公尺，路網納入 OSM 禁右轉關係 3958081。兩段相鄰接線各自可通行，但從 Woburn Place 指定來源經中間路段右轉 Tavistock Place 的完整三段會被拒絕。擴大場景有 67 條車道，合成路線約 218 公尺，12 輛旅次均完成。 [關係 3958081](https://www.openstreetmap.org/relation/3958081) · [快照與定位](../research/fixtures/place-london-bloomsbury/README.md)

```powershell
node research/site-scenario-cli.mjs '51.5241,-0.1285' --half-size 90 --driving-side left --osm research/fixtures/place-london-bloomsbury/osm.json --source-record research/fixtures/place-london-bloomsbury/sources.json --approximate --output .\london-via-way
node research/corridor-cli.mjs .\london-via-way\manifest.json
```

### 車道轉向箭頭

匯入器在 OSM 路段行向末端的交會處，按駕駛視角從左往右解析 `turn:lanes`。雙向道路需用 `turn:lanes:forward` 或 `turn:lanes:backward`。分號可在同車道加上多個方向，空項或 `none` 沿用原近似接線。已辨識的箭頭記在車道 `source_osm_turn`，包含來源路段、標註鍵與箭頭。 [OpenStreetMap 車道轉向標註](https://wiki.openstreetmap.org/wiki/Key:turn#Indicated_turns_by_direction_and_lane)

以道路中心線方位判別直行、左／右轉、微左／右轉、急左／右轉。相鄰車道若使用相同箭頭，按相對次序接入可用的出口車道。明確禁轉仍會移除該出口。欄位數不符、條件式或車種專用標註，以及幾何無法決定兩個相近出口時，預覽會給阻擋診斷。找不到對應方向時，該箭頭不會新增接線，預覽會提示。

倫敦 Hammersmith 的 80 公尺半寬裁切生成 93 條車道及 86 條動線。座標與 Google Maps 搜尋連結生成相同的套件，自動路線約 234 公尺，12 輛合成旅次全數完成。另沿 Queen Caroline Street 四條進路，各試跑 12 輛，四組均完成。 [圖資與適用範圍](../research/fixtures/place-london-hammersmith/README.md)

| 進路車道（由左至右） | OSM 箭頭 | 接到的出口 |
| ---: | --- | --- |
| 1 | 左轉 | King Street，第 1 道 |
| 2 | 左轉 | King Street，第 1 道 |
| 3 | 微右轉 | Hammersmith Broadway，第 1 道 |
| 4 | 微右轉 | Hammersmith Broadway，第 2 道 |

```powershell
$pin = 'https://www.google.com/maps/search/?api=1&query=51.4927889%2C-0.2248026'
$inputs = @('--half-size', '80', '--driving-side', 'left', '--osm', 'research/fixtures/place-london-hammersmith/osm.json', '--source-record', 'research/fixtures/place-london-hammersmith/sources.json')
node research/site-scenario-cli.mjs $pin @inputs --approximate --output .\london-hammersmith
node research/site-scenario-cli.mjs $pin @inputs --route-from 'osm:40286225:0:0:forward:2' --route-to 'osm:40286227:0:0:forward:0' --approximate --output .\london-hammersmith-right
node research/corridor-cli.mjs .\london-hammersmith-right\manifest.json
```

### 停車與讓行標誌

側路上的 `highway=stop` 和 `highway=give_way` 依 `direction` 或該標誌的行向欄位綁定。雙向道路需要明確方向。STOP 在標誌附近用核心的停車控制，模擬車頭約停在標註點前 0.5 公尺，完全停住後採 0.6 秒試跑設定。若出標誌後的接線無歧義，能在 30 公尺內找到下游的無號誌路口，該進路會讓其他未標停讓的進路先行。這些參數供重播使用，現地停止線、判斷距離與可接受間隙仍待量測。 [OSM 停車標註](https://wiki.openstreetmap.org/wiki/Tag:highway%3Dstop) · [OSM 讓行標註](https://wiki.openstreetmap.org/wiki/Tag:highway%3Dgive_way)

節點明確標為 `stop=all` 時，所有可駛進路會使用同一核心停車群組。已套用原生停讓控制的節點不再添加合成號誌。現地有號誌的下游路口保留原合成號誌模型，方向不明、附例外或下游路口不明的標誌會提示。這一版以單個交會節點的全向停車為範圍，多節點全向停車還需核對群組。

- **倫敦 Bloomsbury**。原路線上的讓行關係由 OSM 節點 185620618 提供，12 輛合成旅次均送出 `yield_pass` 並完成。沿用上節的明確路線即可重跑。 [倫敦快照](../research/fixtures/place-london-bloomsbury/README.md)
- **芝加哥 Pilsen**。65 公尺半寬裁切納入 OSM 節點 261148970 的四個停車進路。座標和 Google Maps 連結產出相同套件，12 輛合成旅次均記錄完整停車後完成。另以四個進路各一輛同時出發，四輛均完整停車並完成。 [芝加哥快照](../research/fixtures/place-chicago-pilsen/README.md)

```powershell
node research/site-scenario-cli.mjs '41.8560622,-87.6612638' --half-size 65 --osm research/fixtures/place-chicago-pilsen/osm.json --source-record research/fixtures/place-chicago-pilsen/sources.json --approximate --output .\chicago-stop
node research/corridor-cli.mjs .\chicago-stop\manifest.json
```

### 單車道圓環接點

匯入器沿 `junction=roundabout` 道路點序保留環行方向。在無號誌且接線明確的單車道接點，入口車讓接往同一環道的環內續行車先行。已有號誌、四向停車或環道上的明示讓行時，沿用來源控制。`junction=circular` 不會由標籤推定環內優先。多出口合流或接線不明時會產生 `osm_roundabout_entry_unresolved`，並保留近似場景原本的人工時相。 [OSM 圓環標註](https://wiki.openstreetmap.org/wiki/Tag:junction%3Droundabout) · [英國 Highway Code 第 185 條](https://www.gov.uk/guidance/the-highway-code/using-the-road-159-to-203#rule-185)

牛津 The Plain 的 100 公尺半寬裁切匯入 79 條車道及 94 條動線。在 5 個入口接點生成 6 條讓行規則，其中 1 條位於下節的雙車道收束。Cowley Road 到 Cowley Place 的 141 公尺路線有 12 筆合成汽機車旅次，每筆均記錄讓行通過，最後一筆在 120.7 秒離場。座標與 Google Maps 連結輸出的套件及逐步重播雜湊相同。 [牛津快照及限制](../research/fixtures/place-oxford-the-plain/README.md)

同一入口另比較兩輛車同時於距接點 2.5 公尺、速率 6 m/s 抵達的情境。開啟讓行規則時，環內車在第 10 步先進入動線，入環車在第 44 步進入，兩車均完成旅次。只移除該入口的讓行規則時，兩車均於第 9 步進入各自的動線。

若環內車尚在上一段，將 `priority_lookahead_mode` 設為 `roundabout` 可沿既定車道連接預估其到達時間。沿途須連續是單車道環道，下一段的進入與接收空間須可用。遇到有獨立路權控制或已被衝突車輛占用的前置動線時，停止向後續接點預估。預視門檻為 3 秒及沿路線最多 24 公尺。

另一組雙車輸入讓 Cowley Road 的入口車從距接點 1 公尺出發，環內車沿行駛路線距同一接點 16.6 公尺，中間有一段 7.3 公尺的環道。兩車初速都是 6 m/s。只預估下一個動線時，入口車、環內車分別於第 10、41 步進入接點。有跨路段預視時，環內車、入口車分別於第 33、67 步進入，兩組都完成兩趟旅次。下列測試包含兩組配對。距離、時間和車流均為合成驗證，現場可視距離及接受間隙尚待量測。

另將後一組雙車輸入每 350 步重複，共 30 組，跑滿 12,000 步（20 分鐘）。合成號誌以 64 筆預設旅次生成較長時序，再以 60 筆配對旅次取代原需求。兩種預視均完成 60 筆旅次。只估下一動線時有 0／30 組環內車先行，跨段預視為 30／30。同設定重跑，跨段預視的逐步狀態雜湊相同。

```powershell
$data = 'research/fixtures/place-oxford-the-plain'
node research/site-scenario-cli.mjs '51.7500,-1.2440' --half-size 100 --driving-side left --osm "$data/osm.json" --source-record "$data/sources.json" --route-from 'osm:2898389:0:0:forward:0' --route-to 'osm:89477744:0:0:forward:0' --approximate --output .\oxford-the-plain
node research/corridor-cli.mjs .\oxford-the-plain\manifest.json
node --test --test-name-pattern 'oxford' research/site-scenario.test.mjs
```

### 雙車道收束及單一進路分流

The Plain 的 St Clements Street 入口與同一來向的兩條環道在 OSM 節點 1049868519 共用單車道出口。入口車讓兩條環道的續行車，三條動線都需等前一輛車清空衝突區。兩條環道之間採核心的占用仲裁。環內車道優先次序、可接受間隙與單雙車道交界的標線仍待現地量測。該處讓行僅預估環內車的下一個動線。節點 213405 有一條環內進路選擇續行或離開，兩條分支沿用來源接線，各有一筆試跑旅次完成。

三輛合成汽車的車頭在同一步從距合流動線 2 公尺處出發，初速與期望車速皆為 5 m/s。對照組在合流點沿用原先的合成時相，外部進路先綠 18 秒，接 3 秒全紅，再輪到兩條環內進路。兩組使用相同的車輛、動線衝突和其餘接點控制。

| 控制方式 | 依進入動線的順序與時間 | 旅次完成 | 最後離場 |
| --- | --- | ---: | ---: |
| 合成號誌 | 入口 1.0 秒，環內 22.4、27.3 秒 | 3／3 | 83.2 秒 |
| 圓環讓行 | 環內 1.0、5.9 秒，入口 10.7 秒 | 3／3 | 51.4 秒 |

從 St Clements Street 到 Cowley Place 的 171 公尺路線亦跑完 12 筆合成汽機車旅次，最後一筆於 124.8 秒完成。可沿用上一節的匯出指令並把 `--route-from` 改為 `osm:30422541:0:0:forward:0`，三車放行順序可由同一支 `oxford` 測試重跑。以上為同地圖下的合成比較，旅行時間仍待實測校正。

持續試跑將三車輸入每 350 步重複，共 30 批，跑滿 12,000 步。以 `trips: 64` 生成較長的合成號誌時序，再替換為 90 筆測試需求。90 筆全數完成，30 批皆為兩輛環內車先行。合流的三條進路、共同出口與其連接動線在 12,000 個影格的不同車道或動線間車身框取樣均未檢出重疊。兩次重跑的逐步輸出 SHA-256 相同。

## 用工程斷面補錄仁水隧道車道

`--cross-sections` 可用有來源的雙向道路斷面補充 OSM。每方向從中央分隔向外列車道寬和車種。生成器以中央分隔的一半為起點計算車道中心及左右邊界。補錄檔綁定 OSM 快照 SHA-256，保留來源類型、網址及頁碼，並檢查補錄的車種通行權是否符合來源道路的方向及通行資訊。雙方旅次須有同一序列的來源路段，機車才會生成對應路線。 [斷面資料和來源](../research/fixtures/place-bridge-tunnel/cross-sections.json)

仁水隧道以公路局圖面及通車說明補上每方向內側 3.5 公尺汽車道、外側 2.0 公尺機慢車道，以及 1.6 公尺中央分隔。以 OSM 道路線近似設計中心後，各方向的兩條車道中心分別距道路線 2.55、5.30 公尺。核心按車種選擇兩條路線，視角可讀取同一份車道邊界。這組代理的機車代表普通機車。公路局通車時亦允許自行車通行機慢車道，本組需求以汽車和普通機車為範圍。 [公路局斷面圖第 11 頁](https://ws.thb.gov.tw/001/Upload/OldFile_suhua/upload/file/20200512113604_7611.pdf) · [公路局通車前說明](https://www.thb.gov.tw/News_Content_table.aspx?n=87&s=60481)

補錄只套用隧道。橋面與露天段的車道配置沿用 OSM 近似值。模型在南口由兩帶接到共用出口，以內側優先、2 秒間隙、20 公尺預視及車身清空保護安排合流。這些值和縮減接線是試跑假設，現場匯合點、標線及讓行順序仍待量測。工程縱斷圖顯示南口前由上坡轉為下坡，現有資料無法將豎曲線樁位和垂直基準精確套回 OSM，這次沿用原高程近似。 [場址細節](../research/fixtures/place-bridge-tunnel/README.md) · [運研所縱斷圖，第 5-3 頁](https://www.iot.gov.tw/uploads/archive_file_multiple/file/65d5af27367376e31ef3247e/%E8%98%87%E8%8A%B1%E6%94%B9%E5%B0%8D%E8%98%87%E8%8A%B1%E5%85%AC%E8%B7%AF%E5%BD%B1%E9%9F%BF%E8%88%87%E4%BA%A4%E9%80%9A%E6%94%B9%E5%96%84%E7%AD%96%E7%95%A5%E4%B9%8B%E7%A0%94%E7%A9%B6.pdf)

兩組固定同一快照、路段、8 輛汽車、4 輛普通機車、出發時間及期望速度。每步 0.1 秒，兩組各檢查 12,349 步。

| 指標 | OSM 基準 | 補錄隧道斷面 |
| --- | ---: | ---: |
| 隧道雙向車道數 | 2 | 4 |
| 隧道內同時有汽機車 | 611 幀 | 612 幀 |
| 隧道內同一車道同時有汽機車 | 611 幀 | 0 幀 |
| 車身水平投影重疊 | 0 幀 | 0 幀 |
| 完成旅次 | 12／12 | 12／12 |
| 平均請求至離場時間，汽車／機車 | 58.89／69.85 秒 | 58.89／69.85 秒 |

另外讓六組汽機車同時出發，每組間隔兩秒。五輛機車觸發模型的洞口讓行，12 筆旅次均完成，受檢快照中沒有車身投影重疊。這兩項試跑量測分流與合流保護，現地發生頻率及容量仍需同步逐車觀測。

```powershell
node research/suhua-lane-study.mjs
node research/site-scenario-cli.mjs '24.2203678,121.689306' --osm research/fixtures/place-bridge-tunnel/osm.json --cross-sections research/fixtures/place-bridge-tunnel/cross-sections.json --approximate --output .\suhua-lanes
node research/corridor-cli.mjs .\suhua-lanes\manifest.json | node research/view-scene.mjs --tick 240 --view top
```
## 以 OSM 標註生成換道區

選址匯入器會讀有明確許可的 `change`、`change:forward`、`change:backward` 及 `change:lanes` 車道列表。雙向道路的列表需明列 `change:lanes:forward` 或 `change:lanes:backward`。列表從行駛方向的左側車道開始，權限按來源車道和換道方向判定。未標註、列表長度不符、雙向道路未分方向及條件式標註都不會新增換道區。每個生成區保留來源 OSM way、欄位與原值。 [OSM change 標註](https://wiki.openstreetmap.org/wiki/Key:change)

現版只使用同路段的同向相鄰車道，且兩道均須允許汽車。直線窗口兩端各預留 5 公尺，並用共用幾何驗證器檢查車道寬度、鄰接、停止線與交叉動線。長度還須容納低速車的換道包絡，實際開始換道須通過核心的速度、可用距離與車間隙檢查。驗證失敗時，預覽提供 `osm_lane_change_window_unresolved`。查核可在原選址指令加 `--map`，讀取 `map.lane_change_zones` 與 `source_osm_change`。

兩條同向車道接一條出口的合成案例使用 `change:lanes=not_left|no`。相同起訖下，帶標註的車由原車道入場並完成一次向右換道，無標註組沿原車道直行。兩組均完成旅次。帶標註的閉環以及雙向標註、模糊權限和過短路段可用 `node --test research/site-osm.test.mjs` 重跑。

民光東路 A05 快照的 way 1275651455 有三條同向車道，`change:lanes` 與轉向箭頭均未記錄，因此維持原路線。選址預覽仍以車道前後繼選擇起訖，核心可以另接指定起訖並規劃入口平行車道群的必要換道。 [A05 資料來源](../research/fixtures/place-a05/sources.json) · [必要換道與同步邊界](synchronous-boundary.md#由實際入口車道開始的必要換道)

### A05 的雙向單車道

保存的 OSM 快照中，民光東路310巷與青溪三路的完整 way 中心線長約 316 和 232 公尺，各有三個與其他 way 共用的節點。兩條皆標示單車道，沒有寬度或避車點標籤。選址匯入仍回報 `shared_single_lane_omitted`。核心已有兩端能停讓的三維窄路模型，串接這兩條道路前須核對哪一段確實只能單車通行，以及各端可等候的位置、路側停車和有效寬度。 [A05 資料來源](../research/fixtures/place-a05/sources.json) · [窄路模型與重跑](incident-response-and-freeway.md#無指揮窄路會車)

### 兩端可停讓的共用單線

選址可從一段雙向或 `oneway=alternating` 的 `lanes=1` 道路產生共用單線。使用標註的 2.65 至 4.2 公尺寬度。全段須落在選址內、長 3 至 180 公尺，且兩端各能接到一進一出的同一路段。兩端進出路段須各有至少 38 公尺空間，相接方向需大致平行。匯入後以兩條反向動線指向同一實體路面，沿用既有的車身清空和雙向互斥保護。 [OSM 車道標註](https://wiki.openstreetmap.org/wiki/Key:lanes)

合成停讓參數為入口前 14 公尺的讓行位置、10 公尺收束、25 公尺到達預視、出口後 12 公尺清空，再等待 0.2 秒。這些是試跑參數。高程優先用補錄資料，無補錄時按兩端路面高度插值。具避車點、支路、隧道、明示控制或未解轉向限制的候選區段留在診斷，缺寬度時附 `unresolved_width`。已匯入的道路也標明停讓未經實測。這項門檻保留了 A05 兩條待現勘道路的診斷。 [OSM 避車點標註](https://wiki.openstreetmap.org/wiki/Tag:highway%3Dpassing_place)

以寬 3.2 公尺、長約 53.4 公尺的合成橋驗證，移除寬度標註後兩端無可用直通路徑。保留標註時，六波雙向汽機車在 20 分鐘內完成 48 趟，兩方向各 24 趟。42 輛曾在讓行位置等待，最長 28.1 秒。12,000 步中沒有觀測到對向同時占用或平面車身重疊。座標和 Google 地圖圖釘匯出檔案及步進雜湊一致。實地站位、視距、讓行順序和等待分布仍須量測。 [合成輸入](../research/fixtures/site-single-lane-synthetic.json) · [配對驗證](../.verification/site-shared-lane-v1/report.json)

```powershell
node .verification/site-shared-lane-v1/compare.mjs
node research/corridor-cli.mjs .verification/site-shared-lane-v1/bridge/manifest.json
```

驗證程式可重複執行。加上 `--output` 和新目錄可重建可供標準 CLI 重播的雙向套件。

### A05 人行道連網

開放步行的 `highway=footway`、`highway=pedestrian` 線段按共用 OSM 節點連接，再按選址範圍裁切。`oneway:foot` 會限制步行方向。無共同節點的投影交會不建立接線。標明交叉穿越的步道及與車道路網共用節點的步道會留診斷，須另接穿越路權。立體或時段條件未解析的路段同樣列入診斷。 [OSM 人行道標註](https://wiki.openstreetmap.org/wiki/Tag:highway%3Dfootway) · [步行方向標註](https://wiki.openstreetmap.org/wiki/Key:oneway:foot)

桃園春日路與民光東路的 150 公尺半寬裁切包含 151 個步行節點及 290 條有向連接。將 `barrier=kerb` 且標為 `kerb=flush` 或 `lowered` 的路緣保留通行後，同一對起訖的最短路徑從 375.4 公尺縮為 174.9 公尺，涵蓋 6 個路段。以設定的 1.4 m/s 行走，在第 125.0 秒抵達，同場 12 筆合成汽機車旅次均完成。座標和 Google Maps 圖釘輸出相同套件及逐步重播。此處的步速、路線選擇和流量尚無配對觀測。 [快照與授權](../research/fixtures/place-a05-walk/README.md) · [OSM 路緣標註](https://wiki.openstreetmap.org/wiki/Key:kerb)

原先 20 條穿越步道只有 2 條的一端接到步行圖。修正路緣後，15 條的兩端接到步行圖，另 5 條接到一端。號誌化與庇護島分段穿越仍須核對控制與車輛衝突動線。 [已可重跑的閉環穿越](traffic-controls-and-compliance.md#從人行道接入行穿線)

```powershell
$data = 'research/fixtures/place-a05-walk'
node research/site-scenario-cli.mjs '25.006206,121.312167' --half-size 150 --osm "$data/osm.json" --source-record "$data/sources.json" --walk-from 'osm-walk:1217041440:1:boundary:0' --walk-to 'osm-walk:9282349852' --approximate --output .\a05-walking
node research/corridor-cli.mjs .\a05-walking\manifest.json
node --test --test-name-pattern 'place-a05-walk' research/site-scenario.test.mjs
```

### 青溪三路無號誌斑馬線

`--walk-crossing` 可選定已標為無號誌的斑馬線 OSM way。選址須完整涵蓋步道，兩端皆需連至現有步行圖，並在中段與一條同層道路共用明列斑馬線的來源節點。匯入器在該節點切開車道，檢查所有相交的車流動線都接到同一條路，並以車道寬和行人半寬確認兩端留在車流範圍之外。此處沿用既有的整段行穿線占用規則。其餘未明確綁定的穿越仍列診斷。 [OSM 穿越步道標註](https://wiki.openstreetmap.org/wiki/Tag:footway%3Dcrossing)

A05 快照的 OSM way **953898188** 對應青溪三路的一處斑馬線。選用後可規劃 23.6 公尺的步行旅次，跨越一處與雙向車流衝突的行穿線。相同車流下，對照組首輛車在 8.8 秒進入動線。合成行人從 4.6 秒穿越至 12.7 秒時，首輛車於 14.1 秒才進入。行人於 17.2 秒抵達，12 筆車輛旅次皆完成。兩側起訖在未綁定時無法於步行圖連通。此處保留合成需求和步速，尚無同步現地行人及車流資料可核對延遲。

```powershell
$data = 'research/fixtures/place-a05-walk'
node research/site-scenario-cli.mjs '25.006206,121.312167' --osm "$data/osm.json" --source-record "$data/sources.json" --walk-crossing 953898188 --walk-from 'osm-walk:11449390620' --walk-to 'osm-walk:11436955277' --route-from 'osm:1292032199:0:0:forward:0' --route-to 'osm:1292032199:1:0:forward:0' --approximate --output .\a05-zebra
node research/corridor-cli.mjs .\a05-zebra\manifest.json
```

### 朝陽街號誌斑馬線

`--walk-signal OSM_WAY_ID:CONTROLLER_OSM_NODE_ID` 將行人號誌與直接相鄰的車輛號誌路口綁定。穿越步道須明列斑馬線與行人號誌，兩端可接步行圖，並通過既有路緣及動線檢查。匯入器查核指定路口與斑馬線是否共用直接相接的車道，再新增雙向車流的停止線及獨立行人號誌。來源節點有行人號誌標註時，實際控制器關聯及時制仍需對位。 [OSM 行人穿越號誌標註](https://wiki.openstreetmap.org/wiki/Key%3Acrossing%3Asignals)

合成時序先停止相鄰路口放行，保留出口車流的清空時間，再讓斑馬線車輛號誌轉紅。行人有 7 秒可開始穿越，之後以 1 m/s 的步速估算清空時間。即使清空時間已到，核心仍會保護正在穿越的行人。號誌資料保留 `synthetic-exclusive-pedestrian-phase-v1`，預覽列出 `osm_pedestrian_signal_timing_unverified`。

A05 快照以朝陽街穿越步道 **953095691** 及民光東路號誌路口 **6936369387** 驗證。固定匯入後的車道分段、起訖與種子 42 的需求，以原先 18 秒綠燈及 3 秒清空依序放行各車流方向，斑馬線的車燈固定綠燈，行人燈固定紅燈。這組最後一輛車於 127.9 秒抵達。改用專用行人時相後，無行人及加入一名行人的兩組均為 152.0 秒。三組皆完成 12 筆車輛旅次，首車均於 30.7 秒抵達。此設定下的末車延後反映合成時相調整。現地延遲與時相仍待配對觀測。

合成行人於 90.1 秒進入、98.1 秒清空。另讓測試車在行人放行期間抵達，該車於 108.2 秒才通過。

另將行人的出發步設為 960、步速設為 0.65 m/s。行人於 96.1 秒進入，車燈於 108.1 秒恢復綠燈。車輛等到行人於 113.2 秒清空，在 113.3 秒才通過。

同一快照的另一條三車道穿越 **1274892552** 可用接鄰號誌節點 **13084074739** 預覽，辨識三條衝突動線。其他候選中，**953095690** 的路緣與模型車道範圍重疊，**1274892545** 的穿越與動線幾何未通過檢查。這兩處需要補足道路斷面或控制線位置。

```powershell
$data = 'research/fixtures/place-a05-walk'
node research/site-scenario-cli.mjs '25.006206,121.312167' --osm "$data/osm.json" --source-record "$data/sources.json" --walk-signal '953095691:6936369387' --walk-from 'osm-walk:8821710982' --walk-to 'osm-walk:8821475526' --route-from 'osm:1296958153:1:0:forward:1' --route-to 'osm:1296958151:1:0:forward:0' --approximate --output .\a05-signalized-zebra
node research/corridor-cli.mjs .\a05-signalized-zebra\manifest.json
node --test --test-name-pattern 'signalized zebra' research/site-scenario.test.mjs
```

### 春日路雙幅車道的連續斑馬線

A05 春日路北側的 OSM 穿越步道 **953106036** 從一側路緣連到另一側，中間依序與北向及南向車道幅共用節點 **8821858719**、**12017295257**。核心按來源拓撲切開兩幅車道，檢查穿越幾何，並為兩幅各建立三條車流衝突動線。兩幅之間沿用來源的連續穿越路徑。若圖資另有可停等的島上步道，可使用既有分段匯入。 [OSM 號誌行穿線標註](https://wiki.openstreetmap.org/wiki/Tag%3Acrossing%3Dtraffic_signals)

`--walk-signal` 接受逗號分隔的多個控制接點。春日路案例使用北向相接的模型接點 **31365445** 及南向 OSM 號誌 **13084074740**。每個接點須有可匯入的車輛號誌群組及相接動線，每幅車道至少須有一個接點覆蓋。若缺一幅或指定不相接的接點，匯出會報錯。局部車輛相序分別保留，行人時相及清空時段統一。北向接點的原始 OSM 節點沒有獨立號誌標註，聯控關係與時相是合成設定。

預設合成車流下，行人穿越 **27.0 公尺**，於 **69.1 秒**進入、**88.5 秒**清空。12 輛車與行人都完成旅次。固定車輛到達時刻及信號時序，每幅車道各派一輛測試車。無行人時兩車均在 **104.5 秒**通過。以 0.65 m/s 的行人於第 756 步出發，行人於 **117.3 秒**清空，兩車於 **118.7 秒**通過，即使其車燈已經轉綠。

將同一組 12 筆需求複製到北向 `osm:27007266:7:0:forward:1` 至 `osm:1383215138:1:0:forward:1`，保留原有南向需求與行人。雙向均各通過 12 輛，25 筆旅次全數完成，最後一筆於 339.9 秒結束。

```powershell
$data = 'research/fixtures/place-a05-walk'
node research/site-scenario-cli.mjs '25.006206,121.312167' --osm "$data/osm.json" --source-record "$data/sources.json" --walk-signal '953106036:31365445,13084074740' --walk-from 'osm-walk:8821858009' --walk-to 'osm-walk:8821710996' --route-from 'osm:585342608:2:0:forward:1' --route-to 'osm:1383215139:0:0:forward:1' --approximate --output .\a05-divided-zebra
node research/corridor-cli.mjs .\a05-divided-zebra\manifest.json
node --test --test-name-pattern 'A05 divided zebra' research/site-scenario.test.mjs
```

### 庇護島分段穿越

獨立標為 `highway=footway`、`footway=traffic_island` 的島上步道可連接兩條分別匯入的行穿線。選址會檢查步道全段與同層車道及轉向動線的包絡。如果重疊，預覽會回報 `osm_pedestrian_refuge_in_motor_envelope` 並移除該島上步道，避免行人沿它進入車流。不同高度的橋面可在平面投影上交會。圖資只有 `crossing:island=yes` 時仍需補錄可等待位置及車流的分段幾何。 [OSM 庇護島步道](https://wiki.openstreetmap.org/wiki/Tag%3Afootway%3Dtraffic_island) · [OSM 庇護島標註](https://wiki.openstreetmap.org/wiki/Key%3Acrossing%3Aisland)

島上的步行連接和使用中的行人影格會帶 `refuge_id`。行人到達下一段路緣時保留同一個代理 ID，影格同時帶下一段的 `crosswalk_id` 和 `wait_reason: "crosswalk_entry"`。兩段可以各自使用號誌或讓行規則。

合成場景的行人於 1.4 秒進入第一段，6.6 秒清空，10.8 秒開始在島上等候。第一段的測試車於 14.1 秒通過。行人轉綠後於 27.1 秒進入第二段，33.5 秒完成旅次。固定車流與車輛時序、將第二段行人燈設為全程放行的對照中，行人於 17.3 秒完成，第一段的測試車通過時間相同。A05 現有快照的兩幅車道穿越有共用的穿越步道，日後要做分段停等須另有島上位置與幾何。 [合成 OSM fixture](../research/fixtures/site-refuge-synthetic.json)

```powershell
node research/site-scenario-cli.mjs '0,0' --half-size 100 --osm research/fixtures/site-refuge-synthetic.json --walk-crossing 91 --walk-signal '93:5' --walk-from 'osm-walk:11' --walk-to 'osm-walk:17' --route-from 'osm:81:0:0:forward:0' --route-to 'osm:81:2:0:forward:0' --approximate --output .\refuge-test
node research/corridor-cli.mjs .\refuge-test\manifest.json
node --test --test-name-pattern 'OSM refuge' research/site-scenario.test.mjs
```

#### 庇護島容量

在上方匯出指令加 `--refuge-capacity '92:2'`，可把合成 OSM way 92 設為兩人容量。場景以 `map.pedestrian_network.refuges[].capacity` 保存人數，並在場景識別及清單記錄這項設定。容量未填時沿用原有步行行為。容量應根據場址的有效等候區與預期使用者估計。 [FHWA 庇護島設計指引](https://highways.dot.gov/sites/fhwa.dot.gov/files/2022-06/fhwasa18018.pdf)

設有限額的島會在每個走廊觀測中回報 `refuge_occupancy`，包括 `refuge_id`、`capacity`、已預約數 `reserved`，以及預約、穿越中前往和已可見的等待者 ID。行人可帶 `reserved_refuge_id` 或 `waiting_refuge_id`；原本的 `refuge_id` 表示實體島面或由島出發的等候位置。穿越途中速度為零時名額繼續保留，物理接管時釋出。Studio 直接讀取這些觀測。 [匯入與重播的配對測試](../research/site-scenario.test.mjs)

行人進入通往島上的行穿線前先取得名額。名額持續保留到開始離島、完成島上的旅次，或由外部接管。島滿時，路緣等候顯示 `wait_reason: "refuge_full"`。島外隊首等候容量時，符合號誌和路權的島內行人仍可先離開。同一條行穿線的單段需求與有起訖的多段步行共用名額。現版以中心線及人數上限建模，尚未計算島內站位、有效面積或人流密度。若同一條行穿線直接連著兩個設定容量的島，會拒絕載入，因此實驗需有可獨立等候的步行連接。

下表固定相同路網、號誌、種子 42 的 12 筆車輛旅次，以及六筆 1.4 m/s 的步行。步行由第 1 步起每隔 15 步出發，第 3、6 筆從 `osm-walk:17` 走往 `osm-walk:11`，其餘走反向。各組均完成 6 名行人和 12 輛車。

| 島上容量 | 峰值在島人數 | 曾因容量等候 | 末位行人抵達 |
| --- | ---: | ---: | ---: |
| 未設上限 | 5 | 0 | 121.2 秒 |
| 2 人 | 2 | 4 | 125.4 秒 |
| 1 人 | 1 | 5 | 207.8 秒 |

雙向排隊、外部接管後釋放名額及 CLI 匯出可用 `node --test --test-name-pattern 'refuge' research/corridor-crossings.test.mjs research/site-scenario.test.mjs` 檢查。

## 跨法域程序變體

桃園 A05 靠右及倫敦 Bloomsbury 靠左，兩處各用一份 OSM 快照匯入。座標和 Google Maps 定位連結解析出的範圍一致。每處用種子 42、43 各生成三趟，四組在共用核心皆有三次進場與三次抵達，變體的重播雜湊不同。種子變動時，場景保留原快照雜湊、通行側和匯入診斷。倫敦的路權未解項，以及兩處缺實地時相的提示，均保留在重播開頭的場景描述中。 [桃園來源](../research/fixtures/place-a05/sources.json) · [倫敦來源](../research/fixtures/place-london-bloomsbury/sources.json)

