# CARLA 輕量橋接（單向、離線）

把 Junction 跑出來的路網與車輛軌跡，交給 [CARLA](https://carla.org/) 0.9.15 重播。**單向**：Junction 先跑完，CARLA 只負責顯示與錄影，CARLA 不會回頭影響交通結果。匯出這一側不需要 GPU，也不需要 CARLA；重播那一側要有一台跑著 CARLA 伺服器的機器。

> **已在 CARLA 0.9.15 實跑（2026-12-08）**：在一台裝有 CARLA 0.9.15 的機器上（無畫面模式 `-RenderOffScreen`），三個合成場景（彎路、四向號誌路口、匯流）的 `map.xodr` 都能載入；用 CARLA 自己的路網查詢，1618 個軌跡取樣全部落在行車道內，784 個非路口取樣的朝向都在 15° 內（最大 8.5°，匯流段）；`replay.py` 完整重播 901、601、901 步，代理 13／13、9／9、21／21 全數生成；錄影檔 901 幀、90 秒。結果見第 7 節。`pitch`／`roll` 的正負號與行人、機車、自行車藍圖的外觀已在 2026-12-09 實測（見第 7 節）；用重播錄成影片的工具也在第 7 節。仍未確認的項目列在第 7 節最後。

## 1. 流程

```
Junction 重播 (replay.jsonl) ──┐
Junction 套件 (map.json，選用) ─┴─> node port/carla/export.mjs ──> 匯出資料夾
                                                                    ├ map.xodr          路網（OpenDRIVE 1.4，xodr 是 OpenDRIVE 的副檔名）
                                                                    ├ trajectories.json 每一步每個代理的位置與朝向
                                                                    ├ map-index.json    Junction 車道代號 → xodr 道路與車道編號
                                                                    └ manifest.json     來源雜湊、座標系、時間步、數量、近似清單
匯出資料夾 ──(複製到 CARLA 機器)──> python3 replay.py --dir 匯出資料夾
```

## 2. 在 Junction 這一側匯出

在 repo 根目錄（Node 24）：

```sh
# 先用 C++ 核心跑出重播（或用 Studio 存下的重播）
junction_core_cli 套件資料夾 > replay.jsonl

node port/carla/export.mjs --replay replay.jsonl --out carla-out
# 路網改用套件裡的 map.json（沒給 --package 時，用重播第一行 scene 內嵌的地圖）
node port/carla/export.mjs --replay replay.jsonl --package 套件資料夾 --out carla-out --csv
```

- `--csv` 另外寫 `trajectories.csv`（欄位：tick, time_s, id, type, x_m, y_m, z_m, yaw_rad, speed_mps, pitch_rad, roll_rad）。
- 重播與套件來源：Studio 的 `/api/session` 與 `junction_core_cli` 的 JSONL 開頭是 `scene` 列，後面是 `frame` 列（協定 v1，見 `docs/shared-core.md`）。`scene.map` 的車道（`lanes[].centerline_m`）、動線（`movements[].path_m`）就是匯出的來源。
- 同樣的重播與套件會得到逐位元相同的輸出（有測試）。

## 3. 座標系（最容易出錯的地方）

| | Junction 重播與 `map.xodr` | CARLA |
|---|---|---|
| 座標軸 | ENU，右手系：x 東、y 北、z 上，單位公尺 | Unreal 左手系：x 前、y 右、z 上，單位公尺 |
| 朝向 | `yaw_rad`（等於 OpenDRIVE 的 `hdg`），從 +x 逆時針為正，弧度 | `Rotation.yaw`，從上往下看順時針為正，度 |
| 換算 | — | 位置 `(x, -y, z)`；`yaw_deg = -degrees(yaw_rad)`，折回 (-180, 180] |

`trajectories.json` 與 `map.xodr` **用同一個座標系（ENU）**，所以兩者互相對得上；換成 CARLA 座標的動作只在 `replay.py` 的 `to_carla_transform` 做一次（`port/carla/frame.mjs` 是同一公式的 JS 版，測試用它對照 Python 的結果）。

怎麼確認的：CARLA 讀 OpenDRIVE 時在 `Lane::ComputeTransform` 裡寫了「Unreal's Y axis hack」，`dp.location.y *= -1; dp.tangent *= -1`（[Lane.cpp，tag 0.9.15](https://github.com/carla-simulator/carla/blob/0.9.15/LibCarla/source/carla/road/Lane.cpp)）。所以 xodr 的 `(x, y, hdg)` 在 CARLA 裡是 `(x, -y, -hdg)`。車輛用同一套換算，才會停在 CARLA 依 xodr 建出來的車道上。官方說明文件（讀得到的頁面）**沒有**寫 y 要翻轉，這一點是從原始碼確認，不是從文件。

**俯仰與側傾（2026-12-09 實測）**：`pitch`（俯仰，車頭上仰為正）與 `roll`（側傾，右側向下為正）**原樣**傳給 CARLA，不需要換號。Junction 這一側的慣例見 `native/core/world/route.cpp`（`pitch = atan2(dz, 水平距離)`，上坡為正）與 `native/core/world/perception.cpp` 的 `optical_basis`（`roll` 為正時車身左軸向上，也就是右側向下）；CARLA 這一側用 0.9.15 實跑確認同樣是車頭上仰為正、右側向下為正。數字見第 7 節。這段只量車輛姿態；道路本身的橫坡（超高）不匯出。

## 4. 在 CARLA 機器上重播

1. 安裝與伺服器同版本（0.9.15）的 CARLA，啟動伺服器（有顯示或離屏皆可，啟動方式請看 CARLA 官方快速開始文件，這份文件沒有查證）。
2. 安裝 Python 套件 `carla`（版本要與伺服器一致）。`replay.py` 只用 `carla` 與 Python 標準函式庫。
3. 把匯出資料夾複製過去，執行：

```sh
python3 replay.py --dir carla-out                       # 載入地圖，同步模式重播，鏡頭跟著第一輛車
python3 replay.py --dir carla-out --record demo         # 同時用 client.start_recorder 錄成 demo（打包版 CARLA 存在伺服器使用者的 ~/.config/Epic/CarlaUE4/Saved/）
python3 replay.py --dir carla-out --follow none --realtime --max-ticks 600
python3 replay.py --dir carla-out --blueprint car=vehicle.audi.tt --blueprint bus=vehicle.volkswagen.t2
```

`replay.py` 的步驟：

1. `client.generate_opendrive_world(xodr文字, 參數)` 把 `map.xodr` 載成獨立地圖（standalone 模式，CARLA 即時產生路面網格；參數是 `carla.OpendriveGenerationParameters`，預設值照 0.9.15 文件，可用 `--vertex-distance`、`--max-road-length`、`--wall-height`、`--additional-width` 調整）。地圖大時產生網格要一段時間，所以預設逾時 60 秒（`--timeout`）。
2. 開同步模式，`fixed_delta_seconds` 設成匯出的 `dt_s`（Junction 預設 0.1 秒），之後每一步 `world.tick()` 一次。
3. 代理第一次出現時用 `world.try_spawn_actor` 生成在地圖下方 500 m 的專屬位置（排隊的車彼此比 CARLA 藍圖的外框還近，直接生成在原地會被重疊檢查擋下；實跑時匯流場景原本 9 輛只生成 5 輛），立刻 `set_simulate_physics(False)`，然後每一步 `set_transform` 到匯出的位置。生成失敗的代理下一步再試，不會整場消失。CARLA 不會模擬這些車，所以軌跡就是匯出的軌跡。代理消失就 `destroy`。
4. 鏡頭（spectator）依 `--follow` 跟隨：預設跟第一個出現的代理，也可給代理代號或 `none`。
5. 結束或出錯時停止錄影、銷毀代理、還原原本的世界設定。

### 代理類型 → 藍圖（blueprint）

| Junction 類型 | CARLA 藍圖 | 備註 |
|---|---|---|
| `car` | `vehicle.tesla.model3` | |
| `motorcycle` | `vehicle.kawasaki.ninja` | |
| `bicycle` | `vehicle.diamondback.century` | 騎士是否一起顯示取決於 CARLA 的藍圖 |
| `bus` | `vehicle.mitsubishi.fusorosa` | |
| `heavy_vehicle` | `vehicle.carlamotors.carlacola` | **車身有大幅可口可樂標誌**（2026-12-09 實測）。要放到公開影片或網頁時改用 `--blueprint heavy_vehicle=vehicle.carlamotors.european_hgv`（`render_clip.py` 的場景檔就是這樣設的） |
| `articulated_vehicle` | `vehicle.carlamotors.european_hgv` | 聯結車身用一輛牽引車表示 |
| `pedestrian` | `walker.pedestrian.0001` | 行人的原點在身體正中央，所以 `replay.py` 會依藍圖的外框把行人抬高半個身高（約 0.93 m），否則腳會陷進路面 |

藍圖名稱出自 [CARLA 車輛目錄](https://carla.readthedocs.io/en/0.9.15/catalogue_vehicles/)（行人 ID 出自 Python API 頁的範例）。車輛尺寸不會依 Junction 的 `length_m`/`width_m` 縮放，只是挑最接近的外型。藍圖找不到時 `replay.py` 會警告並略過該類型。每個代理生成後，`replay.py` 用 `ground_lift` 讀它的外框，把外框底面放在匯出的 z 上（車輛的原點本來就在底面，抬高 0 到 0.01 m；行人抬高約 0.93 m）。

## 5. 第一次在 CARLA 上跑的檢查表

沒有 CARLA 就無法替你確認的項目，請逐項看：

- [ ] `generate_opendrive_world` 沒有拋出 `opendrive could not be correctly parsed`。**實跑時遇過**：用別人安裝、自己沒有寫入權限的 CARLA 時，連 CARLA 內建的 Town01 地圖也會出這個錯，因為伺服器要把地圖檔寫進 `CarlaUE4/Content/Carla/Maps/OpenDrive/`。解法：自己建一個目錄，複製 `CarlaUE4.sh`、`Engine`、`CarlaUE4/{Binaries,Plugins,Config,CarlaUE4.uproject,AssetRegistry.bin}`（約 2.1 GB），`CarlaUE4/Content` 底下除了 `Carla/Maps/OpenDrive` 以外都用符號連結指回原安裝，`OpenDrive` 資料夾複製一份可寫的；從自己的目錄啟動 `CarlaUE4.sh`（執行檔不能是符號連結，否則引擎會以原安裝為專案目錄）。
- [ ] 路面形狀與 Junction Studio 中的路網一致（路口方向、車道數）。若左右顛倒，代表座標翻轉有誤。
- [ ] 車輛停在車道內、朝向行進方向（不是倒著開）。
- [ ] `--wall-height` 預設 1.0 m 會在路緣產生牆；只想看畫面時可設 `--wall-height 0`。
- [ ] `carla.OpendriveGenerationParameters` 的關鍵字引數 `enable_pedestrian_navigation` 在你的版本是否可用（文件列出 7 個欄位，但預設值元組只有 6 個，頁面沒有解釋差異）。若出錯，把 `replay.py` 裡這個引數拿掉。

## 6. OpenDRIVE 怎麼對應（以及近似了什麼）

OpenDRIVE 是描述道路的標準 XML 格式（ASAM 規格；本文沒有讀取規格原文，元素名稱依既有匯入器 `research/import-opendrive.mjs` 與 CARLA 剖析器原始碼對照），輸出版本 1.4（沒有查證 CARLA 官方地圖用的版本；0.9.15 的剖析器是否接受 1.4 也沒有在 CARLA 上試過）。

| Junction | OpenDRIVE |
|---|---|
| 同一條來源道路（`source_road_id`）、中心線互相平行（誤差 ≤ 0.05 m）的車道 | 合成一條 `road`：參考線取第一個行向最左的車道，同向車道編號 -1、-2…，反向車道編號 +1、+2…，用 `laneOffset` 讓參考線落在該車道中心 |
| 不能合併的車道 | 各自一條單車道 road（車道中心線不變） |
| `movements[]` 動線 | 路口 `<junction>` 內的連接道路（`junction` 屬性指向該路口），每條動線一條單車道道路，含 `<connection>` 與 `<laneLink>` |
| 沒有動線但有 `successors` 的車道 | 兩端一對一且對得上時，是道路前後連結（`predecessor`/`successor` 與車道連結）；岔路、匯流、對不上時，建立一個合成路口與短連接道路（接合處剛好重合時用 0.1 m 的短段） |
| 中心線的折線 | 直線段用 `line`；共圓的點列（≥ 4 點，離圓 ≤ 5 mm）用 `arc`；兩直線間的轉折用相切圓角弧補接（見下） |
| 高程 `z` | `elevationProfile`，頂點之間線性 |
| 車道寬 | `width_m`；沒有就用左右邊界的平均距離；再沒有用 3.25 m（Junction 編譯器的預設值，不是規範值） |
| 限速 `speed_limit_mps` | 道路 `<type>` 下的 `<speed>` |

`geometry-fit.mjs` 提供第二種模式 `mode: "smooth"`，用三次 Hermite 曲線（`paramPoly3`）通過每個頂點，曲線較平滑，但長弦上會鼓出弦長 × 偏轉角 / 4 左右，車輛沿直線弦行駛時會偏離它。預設「faithful」模式不用 `paramPoly3`，因為 Junction 的車輛是沿折線走的。

### 近似與沒有匯出的東西（誠實清單）

這份清單也寫在每次匯出的 `manifest.json`。

1. **圓角**：兩段直線的轉折用相切圓弧補接，半徑至少 5 m（`FILLET_MIN_RADIUS_M`，假設值，避免 3.25 m 的車道在彎內摺疊）。轉角小時圓角與頂點的距離 ≤ 0.05 m；轉角大（例如 90°）時圓弧會偏離頂點很多（90°、半徑 5 m 時 2.07 m）。每次匯出在 `manifest.json` 的 `map.max_fillet_deviation_m` 回報最大偏離量。核心自己產生的路口轉彎本來就是圓弧，不受此影響。
2. **圓角內的朝向**：Junction 的車道是折線，車輛的 `yaw` 是所在線段的方向，過頂點時一次跳整個轉角；匯出的路在圓角內是平滑轉彎。於是圓角內的車輛，重播的 yaw 與 CARLA 車道方向最多差到轉角的一半（OSM 的 92° 轉角差 46°），位置卻完全一樣。匯出時（`yaw-conform.mjs`）若代理在圓角內、位置在該車道上、而且 yaw 等於圓角連接的兩條線段方向之一（差 ≤ 0.02 rad），就把 yaw 換成匯出車道在最近點的方向；位置不動。yaw 不是線段方向的代理（換道、碰撞後打轉）不會被改。更動的樣本數與最大更動角度寫在 `manifest.json` 的 `yaw_conform`。
3. 車道寬在一條車道內固定（不匯出漸變寬）。
4. **不匯出**：停止線、號誌組、行人穿越道、人行道、衝突關係、標誌。CARLA 的紅綠燈不會被驅動。
5. `road` 的 `rule` 一律寫 `RHT`；每條路的車道編號讓負號車道沿參考線方向行駛，靠左或靠右行駛由幾何位置決定。
6. 車輛位置是 Junction 的代理中心；CARLA 把車的原點放在各藍圖自己的參考點，車身可能偏移最多半個車長。
7. 只匯出高程剖面；橫坡（超高）與路面起伏不匯出。
8. `pitch`／`roll` 的 CARLA 正負號已確認，原樣傳遞即可（見第 3 節與第 7 節）。道路本身的橫坡不匯出，所以側傾只出現在車輛姿態，路面仍是平的。

## 7. 驗證了什麼

指令（repo 根目錄，Node 24；軌跡測試需要 C++ 核心二進位檔，用環境變數 `JUNCTION_CORE_CLI` 指定，沒有就略過該幾項）：

```sh
node --test port/carla/*.test.mjs
```

測試都用現場產生的合成場景（直路、雙向雙車道、彎路、四向號誌路口、含匝道的匯流路口、手寫的弧線與岔路），不讀 `research/fixtures/`：

- **OpenDRIVE 結構**：XML 格式正確（用 `research/map-xml.mjs` 剖析）、header 版本、道路代號為整數且唯一、前後連結與路口連接指到存在的道路、路口連接道路的 `junction` 屬性一致、幾何站號涵蓋道路長度。
- **往返**：匯出的 `.xodr` 去掉路口（既有匯入器 `research/import-opendrive.mjs` 不支援路口與 `paramPoly3`）後，用該匯入器讀回，直路、雙向雙車道、彎路、路口外各條道路的車道中心線與原始折線距離在 0.05 m 以內（加上回報的圓角偏離量）。完整檔案（含路口）用另一套獨立的取樣器 `xodr-sample.mjs` 檢查：每條車道與每條動線的中心線與來源折線的偏差 ≤ 0.01 m + 圓角偏離量。
- **軌跡**：用 `junction_core_cli` 在合成場景上跑出重播，匯出後每一個車輛樣本（直路 2498、雙向雙車道 3164、路口 5202、匯流 8801、彎路 1819 個）到最近車道中心的距離都 ≤ 半個車道寬 + 0.25 m；負對照（整體平移 10 m）會被偵測到。
- **座標換算**：已知點與朝向（東、北、南、180°、左轉）、逆換算、前進向量；`replay.py` 的 Python 實作用假 `carla` 模組比對 JS 的結果。
- **`replay.py`**：`python3 -m py_compile`；import 僅有 `carla` 與標準函式庫；用假的 `carla`（`fake_carla.py`）檢查呼叫順序：載入地圖 → 同步模式與 dt → 錄影 → 每個代理只生成一次並關物理 → 每步 `set_transform` 與 `tick` → 離場銷毀 → 還原設定；也測藍圖覆寫、`--max-ticks`、藍圖缺失警告與格式錯誤。

### 在 CARLA 0.9.15 實跑（2026-12-08）

伺服器：CARLA 0.9.15，`-RenderOffScreen -nosound`，RTX 5060 Ti。客戶端：Python 3.10、`carla` 0.9.15 套件。場景：上面的合成彎路、四向號誌路口、匯流，由 `junction_core_cli` 跑出重播後匯出。

| 檢查 | 彎路 | 路口 | 匯流 |
|---|---|---|---|
| `generate_opendrive_world` 載入 | 成功（5.5 s） | 成功（1.6 s） | 成功（1.6 s） |
| 每 10 步取樣，CARLA 路網 `get_waypoint` 找得到行車道且距離 ≤ 半車道寬 + 0.25 m | 189／189 | 530／530 | 899／899 |
| 非路口、速度 > 1 m/s 的取樣，朝向與車道方向差 ≤ 15° | 180／180（最大 0.0°） | 240／240（最大 0.0°） | 364／364（最大 8.5°） |
| `replay.py` 完整重播：步數、生成數 | 601 步、9／9 | 901 步、13／13 | 901 步、21／21 |
| `--record` 錄影 | — | — | 901 幀、90 秒（`show_recorder_file_info`） |

俯視截圖確認路面形狀與 Junction 的路網一致、車輛在車道上。上表用 `port/carla/tools/check_in_carla.py 匯出資料夾 埠號 截圖.png` 產生，可在任何 CARLA 主機上對新的匯出重跑。

**仍未驗證**：（2026-12-09 前列在這裡的 `pitch`／`roll` 正負號、行人與機車藍圖外觀，已在下一節實測。）

### 俯仰與側傾的正負號、藍圖外觀（2026-12-09）

環境同上（CARLA 0.9.15，`-RenderOffScreen`，RTX 5060 Ti，Python 3.10）。這一節的工具與場景：`port/carla/tools/make-slope-scene.mjs`（造場景）、`probe_attitude.py`（量姿態）、`probe_blueprints.py`（量藍圖外框、截圖）、測試 `slope-scene.test.mjs`。

**場景**：四條 200 m 直線車道，每條往 +x 方向升高 6 %（`z = 0.06 x`，匯出成 `elevation b=0.06`，CARLA 的路面也是斜的）。四輛車用核心的物理端姿態輸入（`physics.moving`）餵姿態：`up` 朝東上坡，`down` 朝西下坡，`bank_right`、`bank_left` 朝東上坡且側傾 +8°、−8°。6 % 坡度對應 `atan(0.06) = 3.434°`。Junction 這一側的預期：上坡車頭上仰（`pitch > 0`），下坡車頭朝下（`pitch < 0`），`roll > 0` 為右側向下（見第 3 節的出處）。

重播步 2、20、45 三個取樣的數字**完全相同**，所以每輛車列一行：

| 車 | Junction `pitch`／`roll` | CARLA `get_transform()` 的 `pitch`／`roll` | 車頭高度 − 車尾高度（外框頂點，m） | 右側高度 − 左側高度（m） | CARLA 路網 waypoint 的 `pitch` |
|---|---|---|---|---|---|
| `up`（朝東上坡） | +3.434°／0° | +3.434°／0° | **+0.287**（車頭較高） | 0 | +3.438° |
| `down`（朝西下坡，yaw 180°） | −3.434°／0° | −3.434°／0° | **−0.287**（車頭較低） | 0 | −3.438° |
| `bank_right`（roll +8°） | +3.434°／+8° | +3.434°／+8° | +0.287 | **−0.301**（右側較低） | +3.438° |
| `bank_left`（roll −8°） | +3.434°／−8° | +3.434°／−8° | +0.287 | **+0.301**（右側較高） | +3.438° |

「外框頂點高度」是用 `actor.bounding_box.get_world_vertices(actor.get_transform())` 的八個頂點，沿車身前進軸分前後、沿右軸分左右各取平均，是 CARLA 自己對姿態的解讀，不是我們輸入的數字回讀。預期值：`4.792 m × sin 3.434° = 0.287`，`2.163 m × sin 8° = 0.301`，兩者吻合（車長、車寬是 Tesla Model 3 藍圖的外框）。上坡車的 `pitch` 與 CARLA 路網在同一點的 waypoint `pitch` 同號、差 0.004°（路網是 xodr 剖面的離散取樣）。車的 z 與路面 z 差 0.008 m（藍圖外框底面的 `ground_lift`）。

**結論：`pitch`、`roll` 的換算正確，不必改匯出或重播的程式。** 車頭上仰在兩邊都是正；右側向下在兩邊都是正。截圖 [`docs/attitude-side.png`](docs/attitude-side.png)（上坡的車，輪子貼著路面）、[`docs/attitude-roll.png`](docs/attitude-roll.png)（從後面看兩輛側傾的車）。限制：路面本身的橫坡（超高）不匯出，這個實測只涵蓋車輛姿態，路面沒有跟著傾斜；也只測汽車藍圖，行人、機車的 `pitch`／`roll` 走同一個換算，沒有另外量。

**行人原點（實測發現，已修）**：行人藍圖 `walker.pedestrian.0001` 的外框中心在原點（`bounding_box.location.z = 0`，外框高 1.86 m），也就是原點在身體正中央；車輛則是原點在底面（`location.z = extent.z`）。Junction 的 z 是代理腳下的地面，所以未修正前行人會陷到腰部（第一次算圖的畫面上看得到腳穿過路面）。`replay.py` 現在用 `ground_lift`（`extent.z − location.z`）把外框底面放在匯出的 z 上：行人抬高 0.93 m，Tesla 抬高 0.008 m，機車、自行車 0。有測試（`replay.test.mjs`，假 CARLA 的行人外框原點在中央）。

**藍圖外觀**（截圖 [`docs/appearance-row.png`](docs/appearance-row.png)、[`docs/appearance-riders.png`](docs/appearance-riders.png)；從左到右：行人、機車、自行車，後面是汽車）：

| Junction 類型 | 藍圖 | CARLA 外框（長×寬×高，m） | Junction 的尺寸 | 外觀 |
|---|---|---|---|---|
| `pedestrian` | `walker.pedestrian.0001` | 0.375×0.375×1.86 | 0.5×0.5×1.7（key case 的行人） | 成年女性（藍圖屬性 `gender=female`、`age=adult`），站姿，畫面上沒有走路動作（`replay.py` 只搬位置、沒有接 CARLA 的行人控制器；走路動畫是否要靠控制器驅動，這次沒有試），所以行人在重播裡是站著滑動 |
| `motorcycle` | `vehicle.kawasaki.ninja` | 2.044×0.797×1.523 | 依重播的 `length_m`、`width_m` | 綠色跑車型機車，**騎士已經畫在車上**（無安全帽的通用騎士模型），雙手握把，沒有後座乘客 |
| `bicycle` | `vehicle.diamondback.century` | 1.656×0.582×1.62 | 依重播的 `length_m`、`width_m` | 紅色公路車，**騎士已經畫在車上**，是靜態的騎乘姿勢；輪子、踏板有沒有轉沒有量（物理關閉，預期不轉） |
| `car` | `vehicle.tesla.model3` | 4.792×2.163×1.488 | 4.63×1.78×1.435（key case 的車） | 深藍色轎車，車牌寫 CARLA；顏色是藍圖的預設值，每次相同 |

CARLA 提供的兩輪車藍圖共 7 個（`yamaha.yzf`、`harley-davidson.low_rider`、`vespa.zx125`、`diamondback.century`、`gazelle.omafiets`、`bh.crossbike`、`kawasaki.ninja`），行人藍圖 51 個。機車與自行車的騎士都包在藍圖裡，不需要另外生成；Junction 的「騎士」（有人體與撞擊力學）和 CARLA 的騎士是兩回事，CARLA 這一側只是外觀。`heavy_vehicle` 的預設藍圖 `carlacola` 車身有大幅可口可樂標誌，公開影片請改用 `european_hgv`（見第 4 節）。另外，車撞行人的短片沒有放：重播只匯出行人的中心位置，核心的人體倒地姿態（`ragdolls` 的關節點）沒有匯出，CARLA 裡的行人會站著被「拋」過去，不像撞擊。

### 影片（2026-12-09）

`port/carla/tools/render_clip.py` 載入匯出的 `map.xodr`，沿用 `replay.py` 的 `Replayer`（生成、關物理、`set_transform`、銷毀，一份程式碼）重播，加一台 RGB 攝影機，同步模式、固定時間步（1/fps）、固定天氣與行人種子，畫面逐格送進 ffmpeg 存成近無損母檔，再編碼成 mp4、webm、jpg（各 ≤ 4 MB）。兩格軌跡（0.1 秒）之間線性內插位置與姿態（yaw 走短弧；一格內位移超過 5 m 視為跳躍，不內插），所以 25 fps 看起來是順的。攝影機路徑、窗口與天氣在 `port/carla/tools/clips/*.json`。成品與授權見 `studio/media/README.md`，首頁 CARLA 區在 `docs/open-source/site/index.html`。

兩支都是 24 秒、1280×720、25 fps：菱形交流道（0.28 MB webm／0.98 MB mp4）、號誌路口汽車加機車（0.53 MB／1.26 MB）。交流道片中主線上的暗色方塊是跨越道（7 m 高）的影子，不是路面的錯。

**CARLA 裡看得到的限制**：路面一律是單色，沒有標線、人行道、號誌；地面是 CARLA 空地圖的藍色底；`Replayer` 不會讓行人走路，車輪也不會依車速轉動（預期；未逐項量測）。其中沒有一項影響軌跡，只影響看起來像不像。

### 真實 OSM 場景的朝向偏差（2026-12-08）

一個真實 OSM 場景（6 個代理、12336 步、81 條路、43 個路口）載入後，7272 個取樣全部在行車道內，但非路口、速度 > 1 m/s 的 21 個取樣中有 5 個朝向差 > 15°（最大 25.1°）。原因：

| 取樣 | 原因 | 差（修正前 → 後） |
|---|---|---|
| 步 200（機車）、260（汽車）、350（機車），道路 41 | 車道折線在 (60.57, 50.06) 轉 92°，第一段只有 2.08 m，圓角半徑被限制在 1.04 m；代理 yaw 仍是線段方向，CARLA 車道已在圓角內轉彎 | 15.5° → 0.9°、25.1° → 0.6°、15.0° → 1.4° |
| 步 440，道路 6 | 代理正好在 38° 轉角的頂點 | 19.0° → 1.0° |
| 步 450，道路 6 | 代理在步 444 被撞（重播的 `damage`、`physics_state` 欄位），之後離車道中心 1.45 m、yaw 被剛體物理轉走 | 15.1°，不變 |

前四個是匯出端的近似（圓角），已用上面第 2 點的 yaw 對齊處理，不放寬 15° 的檢查；最後一個是 Junction 的碰撞行為，檢查器照實回報。複驗：同一份重播重新匯出（`yaw_conform` 改了 147 個樣本、最大 43.7°，位置與 72728／72728 的車道檢查不變），在 CARLA 0.9.15 重跑：21 個取樣中 1 個超過 15°（上表最後一列）。`check_in_carla.py` 現在會列出每個超過 15° 的取樣。

## 8. 查證的公開文件

| 事實 | 來源 | 讀到了嗎 |
|---|---|---|
| `generate_opendrive_world(opendrive, parameters, reset_settings=True)`，`opendrive` 是檔案內容字串；`OpendriveGenerationParameters` 欄位與預設值 | [Python API 0.9.15](https://carla.readthedocs.io/en/0.9.15/python_api/) | 讀到；欄位 7 個但預設元組 6 個，頁面未解釋 |
| `Rotation` 單位為度、順序 `(pitch, yaw, roll)`，採 Unreal 座標（Z 向上、左手系） | 同上 | 讀到；**yaw 正負號與 y 翻轉未寫** |
| `Actor.set_transform`、`set_simulate_physics`、`Client.start_recorder(filename, additional_data)`、`World.try_spawn_actor`、`tick`、`WorldSettings.synchronous_mode`／`fixed_delta_seconds` | 同上 | 讀到 |
| 同步模式設定方式；`fixed_delta_seconds` 超過 0.1 s 物理不能正常運作；有 Traffic Manager 時它也要設為同步 | [同步與時間步](https://carla.readthedocs.io/en/0.9.15/adv_synchrony_timestep/) | 讀到（本橋接不開 Traffic Manager） |
| standalone 模式、`generate_opendrive_world` 用法、`config.py -x` | [OpenDRIVE standalone](https://carla.readthedocs.io/en/0.9.15/adv_opendrive/) | 讀到；**未列出支援的幾何種類** |
| 支援 `line`、`arc`、`spiral`、`poly3`、`paramPoly3` 的求值（`pRange` 預設 arcLength，非 arcLength 視為正規化 0..1） | [Geometry.cpp](https://github.com/carla-simulator/carla/blob/0.9.15/LibCarla/source/carla/road/element/Geometry.cpp)、[GeometryParser.cpp](https://github.com/carla-simulator/carla/blob/0.9.15/LibCarla/source/carla/opendrive/parser/GeometryParser.cpp) | 讀到原始碼摘要 |
| 「Unreal's Y axis hack」：y 與切線方向取負 | [Lane.cpp](https://github.com/carla-simulator/carla/blob/0.9.15/LibCarla/source/carla/road/Lane.cpp) | 讀到 |
| 車輛藍圖名稱 | [車輛目錄](https://carla.readthedocs.io/en/0.9.15/catalogue_vehicles/) | 讀到 |
| `Rotation`、`WorldSettings` 以外 Python API 頁後半段（約 20 萬字元後）的 Actor／Client 細節 | 同 Python API 頁 | **該頁很長，只讀到前 20 萬字元；`Actor` 與 `Client` 方法是在前段摘要中確認的** |
