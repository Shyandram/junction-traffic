# Junction 外部研究、比較基準與授權紀錄

盤點日期為 2026-11-22。以混合車流的行為與實務對照，以及環境和個別車輛、行人、物件的物理為選題。模擬介面、跨國場景和地圖匯入支援兩項研究。表中的「採用」描述 Junction 的具體用途，包含獨立對照、方法參考及新增整合。

## 混流、行為與實務資料

| 來源 | 授權與取得方式 | Junction 採用 |
| --- | --- | --- |
| **Eclipse SUMO 1.28.0** | 程式以 EPL-2.0 提供，符合條件時可用 GPL-2.0-or-later 次要授權。發行包所含組件及範例需依各自聲明。 | 既有獨立基準及原生 `libsumo` 整合。用 SL2015 子車道測側向淨距、錯列隊列和機車穿行，對齊路網、需求、號誌與測點後，分開比較 Junction 的同道並排和待轉。 [版本聲明](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/NOTICE.md) · [子車道模型](https://eclipse.dev/sumo/docs/Simulation/SublaneModel.html) · [本專案比較](sumo-cosim-and-native-core.md) |
| **ezTraffic simTrafficFlow、PTV Vissim 2026、運研所 HTSS** | ezTraffic 專案標示 AGPL-3.0，隨附場景資產逐件查權利。Vissim 按安裝版 EULA；HTSS 可下載單獨執行，未查得程式再利用授權。 | 作外部對照。重建同樣的機車穿行、停等區、兩段式左轉、錯列等待與行人讓行案例，保留個別車身寬度及接近速度。 [ezTraffic](https://github.com/eztraffic/simTrafficFlow) · [Vissim 側向行為](https://cgi.ptvgroup.com/vision-help/VISSIM_2026_EN-DE/en-us/Content/4_BasisdatenSim/FahrverhaltensparameterQuerverhalten.htm) · [HTSS](https://thcs.iot.gov.tw/DownloadCenter.aspx) |
| **Tsioutis 等人（2026）與 Athens pNEUMA** | 逐週期放行校正的程式 MIT，論文 CC BY 4.0，pNEUMA 資料另採 CC BY-NC 4.0 並有引註要求。 | 值得優先補的實測比較是每段綠燈的累計越線曲線。固定共有觀測窗，按週期積分汽車、機車的累計車數偏差。保留零越線週期、未知綠燈起點與同時越線。沿用現有 AMIT 停止線觀測器，候選指標為本地延伸。 [論文](https://eclipse.dev/sumo/documents/2026/preprints/pre-print-3289.pdf) · [MIT 授權](https://github.com/TsioutisCh/phase-relative-sumo-calibration/blob/main/LICENSE) · [pNEUMA 資料條款](https://open-traffic.epfl.ch/index.php/downloads/) · [Junction 觀測器](../research/amit-discharge-observer.mjs) |
| **Lee 與 Wong（臺灣）、Promraksa 等人（泰國）** | 可引用論文方法與觀察。臺灣研究未確認程式或資料的轉用條款；泰國軌跡由作者視請求提供。 | 依車種、相對速度、鄰車是否移動及穿行側分層量側距。用離散選擇模型表示機車低速選位，再用未參與校正的路口比較並排、鑽縫和放行。 [臺灣機車排隊模型](https://ir.lib.nycu.edu.tw/items/53d7de73-76c9-46d8-bf67-56a0133a9a07) · [泰國穿行研究](https://onlinelibrary.wiley.com/doi/10.1155/2022/5662117) |
| **AMIT-SI 4.3、HetroD 1.0** | AMIT-SI CC BY-NC 4.0，依資料紀錄引用兩項出版物並致謝運研所。HetroD 轉換工具 Apache-2.0，作者將資料列為 CC BY-NC-SA 4.0，發行者申請樣本另有限定用途和禁止轉交條件。 | 既有 AMIT 實測流程沿用原發行檔。HetroD 採公開論文參數及案例參考，受申請條件限制的檔案、重播與權重保持原有分發邊界。 [AMIT-SI](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi:10.57770/2SFJ2G) · [HetroD 工具](https://github.com/HCIS-Lab/DroneTrafficTools#license) · [樣本條款](https://levelxdata.com/hetrod-dataset/) · [本專案資料紀錄](phase-0.md) |
| **Waymax、WOMD 與 WOSAC** | Waymax 有專用非商業程式授權。WOMD 需依資料授權取得，資料及衍生模型有各自的署名和分發條件。競賽依各屆規則。 | 參考以相同起始狀態做開環／閉環、反事實代理反應及分布評估。臺灣混流和長時間穩定性仍以本地觀測、持續生成旅次和獨立地點測試。 [Waymax 程式及授權](https://github.com/waymo-research/waymax) · [Waymo 資料及競賽條款](https://waymo.com/open/terms/) |

## 環境、感測器與個體物理

| 來源 | 授權與取得方式 | Junction 採用 |
| --- | --- | --- |
| **Rapier 2D deterministic compat 0.19.3** | Apache-2.0。從官方套件登錄取得，發行時保留適用的授權、著作權及 NOTICE；修改的上游檔案須依條款標明。 | **已接入獨立對照 CLI**，以指定的本地套件執行。無情境資產或模型權重，套件由使用者另外取得。測兩車中心線碰撞與平行無接觸。 [官方授權](https://github.com/dimforge/rapier.js/blob/v0.19.3/LICENSE) · [套件版本與完整性](https://registry.npmjs.org/@dimforge%2frapier2d-deterministic-compat/0.19.3) · [重跑方式](#重跑-rapier-物理比較) |
| **Box2D 3.1.1、Jolt 5.3.0、Chrono 9.0.1、MuJoCo 3.3.7** | Box2D 與 Jolt MIT，Chrono BSD-3-Clause，MuJoCo 程式 Apache-2.0。測試資料、模型、媒體和選用模組逐件查權利。 | Box2D 可對照平面接觸，Jolt 可對照輪胎縱向滑移與側偏，Chrono 有定半徑量測對照，MuJoCo 可參考切向、扭轉和滾動摩擦。各自代表不同物理驗收，列為獨立測試候選。須支援現有 VS2017 時，可評估用 C++11 的 Box2D 2.4.1。 [Box2D 3.1.1](https://github.com/erincatto/box2d/tree/v3.1.1) · [Box2D 2.4.1](https://github.com/erincatto/box2d/tree/v2.4.1) · [Jolt 車輛實作](https://github.com/jrouwe/JoltPhysics/blob/v5.3.0/Jolt/Physics/Vehicle/WheeledVehicleController.h) · [Jolt 授權](https://github.com/jrouwe/JoltPhysics/blob/v5.3.0/LICENSE) · [Chrono 輪胎比較](https://api.projectchrono.org/9.0.0/wheeled_tire.html) · [Chrono 授權](https://github.com/projectchrono/chrono/blob/9.0.1/LICENSE) · [MuJoCo 接觸](https://mujoco.readthedocs.io/en/3.3.7/computation/index.html#contact) · [MuJoCo 授權](https://github.com/google-deepmind/mujoco/blob/3.3.7/LICENSE) |
| **BeamNG、NHTSA 撞擊及 ABS 試驗** | BeamNG 依適用的研究／商業許可或遊戲 EULA，BeamNGpy 的 MIT 涵蓋用戶端程式。NHTSA 試驗報告以原始測試與欄位識別引用。 | 參考節點連桿的永久變形與失效定義。潰縮、車身脈衝及不同路面抓地造成的煞停和偏擺，優先比對獨立實車撞擊、分側摩擦試驗。ABS 結果依車輛、載重及實測速度範圍分組。 [BeamNG 連桿](https://documentation.beamng.com/modding/vehicle/sections/beams/) · [BeamNG.tech 授權入口](https://support.beamng.tech/tech/) · [BeamNGpy 授權](https://github.com/BeamNG/BeamNGpy/blob/master/LICENSE.txt) · [撞擊資料](https://www.nhtsa.gov/research-data/research-testing-databases/) · [ABS 試驗表 4.21、4.22](https://www.nhtsa.gov/sites/nhtsa.gov/files/absperformancefinalreport.pdf) |
| **CARLA 0.9.16、SUMO friction device、實測水膜** | CARLA 專屬程式 MIT、專屬資產 CC BY，該標籤未指定資產的 CC BY 版本，外部組件條款獨立。SUMO 依上表條件。 | CARLA 的 RGB 天候、LiDAR 參數與摩擦觸發分開。SUMO 裝置可做「感知低抓地而降速」對照。用 Junction 既有背景天候與低抓地區輸入做乾路下雨、雨停仍濕、洞口遮蔽的分組試驗，再以水膜深度、速度、胎紋與材質的實測選擇參數。 [CARLA 天候 API](https://carla.readthedocs.io/en/0.9.16/python_api/#carlaweatherparameters) · [CARLA 授權](https://github.com/carla-simulator/carla/tree/0.9.16#licenses) · [SUMO 摩擦](https://eclipse.dev/sumo/docs/Simulation/Friction.html) · [FHWA 濕路時間](https://rosap.ntl.bts.gov/view/dot/897) · [受控水膜試驗](https://doi.org/10.1177/1350650114544533) |
| **Hahner 霧回波、LISA、Montalban 霧室** | Hahner 程式 CC BY-NC 4.0；LISA GPL-3.0；Montalban 論文 CC BY 4.0。 | 可根據論文獨立建模，先比較固體回波、霧散射、無回波及首／強回波。以霧室的反射率和不同波長分組設計測試，檢查遮擋、量距縮短和回波缺失。 [霧回波論文](https://arxiv.org/html/2108.05249#S3.SS2.SSS2) · [Hahner 程式](https://github.com/MartinHahner/LiDAR_fog_sim#license) · [LISA 授權](https://github.com/velatkilic/LISA/blob/main/LICENSE.md) · [霧室試驗](https://www.mdpi.com/2073-4433/12/6/738) |
| **ACDC、DENSE、RADIATE、中央氣象署** | ACDC 與 DENSE 資料的非商用條款限制資料轉發。Seeing Through Fog 的 MIT 涵蓋程式。RADIATE CC BY-NC-SA 4.0；中央氣象署所列自動站資料採政府資料開放授權條款第 1 版。 | 分別對照影像、距離-方位雷達掃描、降水與能見度。RADIATE 雷達資料未提供 Doppler，徑向速度需要其他來源。氣象站的取樣位置、時間和可用能見度欄位隨試驗記錄。 [ACDC](https://acdc.vision.ee.ethz.ch/license) · [DENSE](https://github.com/princeton-computational-imaging/SeeingThroughFog/blob/master/terms_of_use.txt) · [RADIATE](https://pro.hw.ac.uk/radiate/doc/dataset/) · [RADIATE 授權](https://pro.hw.ac.uk/radiate/downloads/) · [中央氣象署資料](https://data.gov.tw/dataset/9178?page=1) |

## 模擬介面與場景格式

| 來源 | 適合沿用的設計 | 授權與現況 |
| --- | --- | --- |
| **CARLA 1.0** | 可定位的 spectator、錄影區間選擇、跟隨指定車輛以及固定時間軸。以同一段重播比較俯視、車身跟隨、駕駛視角和感測畫面。 | CARLA 專屬程式 MIT，專屬資產 CC BY；Unreal、其他資產和外掛查各自條款。Studio 已有對應視角與事件跳轉。 [1.0 發行](https://carla.org/2026/11/17/release-1.0/) · [Recorder](https://carla-ue5.readthedocs.io/en/latest/core_recorder/) · [授權](https://github.com/carla-simulator/carla#licenses) |
| **SUMO GUI / Netedit** | 檢查車輛路徑、內部接線、路口衝突與擋路對象。可延伸現有 Studio 事件、路權疊圖，以相同欄位比較 Junction／SUMO 的停止線、相位、讓行對象、下游空間及缺測原因。 | 與上述 SUMO 對應版本一致。這是介面研究提案。 [SUMO GUI](https://eclipse.dev/sumo/docs/sumo-gui.html#investigation-stopping-at-intersections) · [Netedit](https://eclipse.dev/sumo/docs/Netedit/index.html) |
| **esmini 3.11.0、Scenic、ASAM OpenDRIVE 1.9.0／OpenSCENARIO XML 1.4.0／OSI 3.8.0** | 用 esmini 的道路檢視及逐幀重播構思交換驗收。參考 Scenic 的參數抽樣與約束，保存種子、選值和拒絕原因。用 OpenDRIVE 交換道路，OpenSCENARIO 交換觸發、動作及基本天候，OSI 對照感測器位置、時間與來源。 | esmini MPL-2.0、Scenic BSD-3-Clause、OSI protobuf MPL-2.0，規範文檔依各自授權。需要跨格式對照時自行做小型場景；原始地圖資料、重疊霧區、擋風遮蔽、局部抓地與感測器細節保留在 Junction 套件。 [esmini 工具](https://esmini.github.io/tools-overview.html) · [esmini 授權](https://github.com/esmini/esmini/blob/v3.11.0/LICENSE) · [Scenic](https://docs.scenic-lang.org/en/latest/) · [Scenic 授權](https://github.com/Scenic-Foundation/Scenic/blob/main/LICENSE) · [OpenDRIVE](https://www.asam.net/standards/detail/opendrive/) · [OpenSCENARIO XML](https://publications.pages.asam.net/standards/ASAM_OpenSCENARIO/ASAM_OpenSCENARIO_XML/v1.4.0/index.html) · [OSI](https://www.asam.net/standards/detail/osi/) |
| **MetaDrive、SMARTS、Lanelet2** | MetaDrive 可組合道路元件、隨機需求與真實軌跡；SMARTS 以同一場景介面選擇 SUMO 與軌跡重播；Lanelet2 依地區與參與者解釋可用車道、換道、速限和路權。 | MetaDrive 程式 Apache-2.0，SMARTS MIT，Lanelet2 BSD-3-Clause。資料、模型和隨附檔案依各自聲明。Junction 以同一套件管理種子、需求和位置驗收，已能匯入 Lanelet2。 [MetaDrive](https://github.com/metadriverse/metadrive) · [MetaDrive 授權](https://github.com/metadriverse/metadrive/blob/main/LICENSE.txt) · [SMARTS 執行介面](https://github.com/huawei-noah/SMARTS/blob/master/docs/sim/env.rst) · [SMARTS 授權](https://github.com/huawei-noah/SMARTS/blob/master/LICENSE) · [Lanelet2](https://kit-mrt.github.io/lanelet2-website/official/) · [匯入支援](map-import.md) |
| **Three.js、Godot** | `OrbitControls` 搭配場景定位與 `InstancedMesh` 的重複物件處理，供瀏覽器視覺最佳化比較。Godot 可作桌面客戶端的參考。 | 兩者 MIT 涵蓋程式，匯入模型另有各自授權。既有 Studio 基於 WebGL2，瀏覽器、桌面程式和批次端都可讀共用 JSONL。 [Three.js 授權](https://github.com/mrdoob/three.js/blob/dev/LICENSE) · [實例渲染](https://threejs.org/docs/pages/InstancedMesh.html) · [Godot 授權](https://docs.godotengine.org/en/stable/about/complying_with_licenses.html) · [共用介面](shared-core.md) |

### 各國可重跑場景與下一批對照

| 地區／形式 | 已有可重跑項目或有據可查的候選 | 量測重點 |
| --- | --- | --- |
| **臺灣都市、橋隧及匝道** | 桃園 A05 號誌、行人穿越和汽機車；蘇花橋隧；五股及安坑匝道樣本。 | 用已知斷面、需求與觀測核對停等及匯流；另外比較同一旅次跨橋、洞口、鄉間與都會、事故復原。 [選址場景](map-site-generation.md) · [五股](wugu-vd-study.md) · [安坑](ankeng-field-validation.md) |
| **英國靠左及圓環、美國靠右及全向 STOP** | 倫敦 Bloomsbury 的跨路段禁轉與 mph、Hammersmith 的四組車道轉向箭頭、Oxford The Plain 的環道讓行與雙車道縮入、Chicago Pilsen 的四向 STOP，均有 OSM 場景及合成需求。 | 匯入後檢查通行側、標線、進出口和同時到達次序。車流行為的實地驗證需另外取得現地時制、需求與觀測資料。 [各地選址實例](map-site-generation.md) |
| **日本、新加坡與泰國** | 建議由澀谷全向行人、兩段式原付右轉、新加坡裁量／保護右轉、泰國混流側向間距做獨立合成案例。 | 先確認法域規則、設施和現地控制，再比較穿越、機車分類、號誌占用和間距。 [澀谷交通設施](https://www.mlit.go.jp/kankocho/cruise/detail/018/) · [新加坡 LTA](https://www.lta.gov.sg/content/ltagov/en/newsroom/2024/11/media-replies/red-amber-green-arrows-enhance-road-safety.html) · [泰國觀測](https://onlinelibrary.wiley.com/doi/10.1155/2022/5662117) |
| **荷蘭、德國、澳洲與北美地方例外** | 建議加入阿姆斯特丹分隔自行車道、德國有／無優先標誌的路口、墨爾本有標誌的 hook turn 及有軌電車、加州紅燈與紅箭頭。 | 測自行車和轉向汽車衝突、等候空間、占軌與例外。市府報告當比較依據，原圖、資料及逐時號誌逐件另查授權和可用性。 [阿姆斯特丹市府量測](https://bikecity.amsterdam.nl/wp-content/uploads/2024/04/20240315-Rapport-Effectmeting-pilot-voorrang-fietsers-Amsterdam-DTV.pdf) · [維州交通單位](https://transport.vic.gov.au/road-and-active-transport/road-rules-and-safety/hook-turns) · [法域對照](international-traffic-research.md) |
| **鄉間、山區、混合走廊及特殊事件** | 單線橋／會車灣、坡路和隧道、臨時封路、平交道、停車場與散場車潮、路肩和救援。逐一驗收，再以種子混搭道路、需求、天候、車種及事件。 | 對照回堵、讓行、進出收支、重開後恢復。事故回應含現場標示、救援車、拖吊與次生干擾。發生頻率應按有效暴露量比照實地觀測。 [場景族](scenario-catalog.md) · [事故場景](incident-scenario-coverage.md) · [實務驗證](traffic-problem-validation.md) |

## 一鍵匯入地圖

Studio「核心 → 實地場景 → 從地圖匯入場景」可接受座標、帶座標的 Google Maps 連結或可展開的 Google 短連結。選擇通行側與 50–1000 m 的半寬後，一次按鈕會下載 OpenStreetMap 快照、用共用核心產出近似場景並生成重播。公開 Overpass 供互動選址，批次研究使用先保存的快照。場景資料與圖層保留 OSM 署名，套件與本機執行紀錄帶來源、範圍和雜湊。分享 OSM 資料或衍生資料庫時按 ODbL 提供署名、授權及適用的同授權義務。 [Studio 操作與 API](../studio/README.md) · [OSM 署名與授權](https://www.openstreetmap.org/copyright) · [Overpass 公共服務](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html) · [Google Maps 連結](https://developers.google.com/maps/documentation/urls/get-started)

在同一介面可改選本機 OSM 快照，用座標一鍵生成而無須連線。驗收使用倫敦實際 OSM 快照，分別重跑「模擬 Overpass 回應加短連結」及「直接選本機快照」，核對靠左通行、署名、原始回應雜湊與可讀的 JSONL，並用合成南半球座標核對引數解析。此環境對公開 Overpass 的實際請求回應錯誤，線上下載仍需在可連線環境複驗。 [重跑測試](../studio/site-import.test.mjs)

Google 長連結在本機讀取座標，短連結展開需連線 Google。路網、建物和地物來自 OSM。Google 的道路資料、影像、街景、地形及交通資料仍依 Google 條款。匯入的車道寬、標線、時相、高程與需求可能是估計或合成，研究用場景需再確認工程斷面、實際控制和資料年份。匯入地點不會自動套用該國法律，靠左／靠右由使用者指定。 [Google Maps 條款](https://maps.google.com/help/terms_maps/) · [圖資來源與模型假設](map-site-generation.md)

## 重跑 Rapier 物理比較

使用 Node.js 24。以下把固定版本套件安裝在本機忽略目錄，並顯式指定依賴。也可從登錄頁的 `dist.tarball` 下載後核對 `dist.integrity`（SHA-512），解開套件再將 `--rapier-module` 指向同一資料夾下的 `rapier.mjs`，其旁須有原始 `package.json`。 [精確版本資料](https://registry.npmjs.org/@dimforge%2frapier2d-deterministic-compat/0.19.3) · [CLI](../physics/rapier-comparison.mjs)

```powershell
New-Item -ItemType Directory -Force .verification/external-research/rapier-2d
npm install --prefix .verification/external-research/rapier-2d --no-save --ignore-scripts @dimforge/rapier2d-deterministic-compat@0.19.3
node physics/rapier-comparison.mjs --rapier-module .verification/external-research/rapier-2d/node_modules/@dimforge/rapier2d-deterministic-compat/rapier.mjs
```

實測 240 Hz 合成案例的兩個求解器皆在第 81 步報告接觸，前／後車是以車序定義的 750／1,500 kg 剛體。前／後車碰撞後速度分別約 5.4／3.3 m/s，衝量約 4,050 N·s，總線動量 9,000 kg·m/s，能量損失約 7,897.5 J。平行分離案例皆無接觸。本機同參數執行兩次，JSON 輸出逐位元組相同。此驗收限無摩擦、無重力的平面中心撞擊與預設恢復係數，含輪胎、偏心撞擊、車體形變、零件損傷和真車事故的準確度須以各自的測項及觀測驗證。 [車體形變驗收](vehicle-deformation-validation.md)

新增第三方資源時，在對應文件留下名稱、版本與出處、取得日期、作用範圍、原檔雜湊、各類資源的授權及分發義務。公開文獻可以引用方法；加入程式、圖資、媒體、軌跡、模型及權重之前各查其許可。Junction 的正式程式碼授權仍待定。 [專案資料分發](phase-0.md)
