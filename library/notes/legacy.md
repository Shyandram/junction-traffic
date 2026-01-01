# 現有引擎數值的快照與預設型號

本文件說明 `library/data/legacy.js`（各引擎現有數值的逐字快照）與各類別預設型號的取值規則。預設型號起初全部是 `legacy` 或 `unavailable`，各研究批次（小客車、二輪車與人員、公車與大型車、環境四批都已完成，見 `notes/cars.md`、`notes/two-wheelers.md`、`notes/heavy.md`、`notes/environment.md`）用有出處的值取代，被取代的舊值留在該筆的 `note`（`legacy: <值>`）。

防止數值漂移的方式分兩種，都在 `library/legacy.test.mjs`：仍自己持有表的引擎（走廊、力學、壓潰、畫面、天氣）與快照逐項比對，引擎的數值若改動，測試會失敗，提醒同步更新參數庫；沙盒的 `VEHICLE` 已改由快照產生，與快照比對只是自己比自己，所以改用寫死成字面值的改動前 `VEHICLE`（commit 9cb7ee3 的 `studio/sandbox/profiles.js`）逐項比對，快照裡沙盒的值若被改動就會失敗；再由類別模式的摘要測試（`studio/sandbox/variants.test.mjs`）確認舊紀錄重現不變。

## 一、快照的資料表

| 快照鍵 | 檔案與符號 | 內容 | 對應型號 |
| --- | --- | --- | --- |
| `sandbox` | `studio/sandbox/profiles.js` `VEHICLE` | 尺寸、質量、IDM 行為參數（car、motorcycle、heavy_vehicle、articulated_vehicle、pedestrian、obstacle） | 同名預設型號；obstacle 為 `null`（質量無限大） |
| `corridor` | `research/corridor-world.mjs` `profiles` | 尺寸、加速度、煞車、最小淨距（六種車） | 同名預設型號 |
| `physics_vehicle` | `physics/vehicle.js` `VEHICLE_PRESETS` | 質量、尺寸、軸距、重心、輪胎、動力、煞車、懸吊（car、motorcycle、bus、truck、van、bicycle） | `bus` → `bus.city`，`truck` → `heavy_vehicle.rigid_truck`，`van` → `car.van` |
| `physics_damage` | `physics/damage.js` `STIFFNESS` | Campbell 壓潰係數（每區 A、B、最大壓潰量） | 同上 |
| `physics_traffic_mass` | `physics/traffic.js` `DEFAULT_MASS` | 交通代理轉成力學車體時的預設質量（七種：car、motorcycle、bus、truck、van、bicycle、pedestrian） | 同 `physics_vehicle`；pedestrian → `pedestrian.adult_male` |
| `render_height` | `studio/js/render/models.js` `DEFAULT_HEIGHT` | 畫面預設高度 | obstacle、wheel_object、debris 為 `null` |
| `weather_surface` | `physics/weather.js` `SURFACE_MU`、`ROAD_FACTOR`，以及 Horne 的預設引數 | 八種路面狀態的峰值與滑動摩擦、五種道路等級係數、預設胎壓 230 kPa 與排水係數 1 | 路面狀態對應 `surface.dense_asphalt`；道路等級與預設引數為 `null` |
| `weather_conditions` | `physics/weather.js` `CONDITIONS` | 七種天氣組合 | 七種天氣各對應同名的 `weather.<id>`（環境批次建立） |

每筆快照的形狀是 `types[引擎的車種名] = { variant, values }`，`values` 保留引擎自己的鍵名與單位，不換算。`render_height` 的數字包成 `{ height }`，`weather_surface` 的摩擦包成 `{ peak, slide }`，只為了符合列的形狀，測試會拆開再比對。

## 二、預設型號的取值規則

引擎之間對同一個量常有不同的值。預設型號依下列順序取第一個有值的引擎，其餘引擎的值寫進 `note`（「其他引擎不同：…」，相同時寫「相同」）。

- 尺寸（長、寬）：走廊（corridor）、沙盒（sandbox）、力學（physics_vehicle）。
- 高度：走廊、沙盒、力學、畫面（render_height）。走廊的 car 與 motorcycle 沒有 `height`，所以這兩種取沙盒的值。
- 質量（`curb_mass_kg`）：力學、沙盒。引擎只有一個 `mass`，沒有空車重與載重之分，也不分是否含騎士，所以當作空車重，`payload_kg` 起初一律 `unavailable`（公車與貨車批次之後，`bus.city` 與 `heavy_vehicle.rigid_truck` 填了總重扣自重的額定上限，不是代表載重，沙盒不加入，R28）；二輪車的 `mass` 依模型說明含騎士。
- 底盤、輪胎、懸吊與壓潰係數：只有力學引擎有，直接取用。
- `cg_from_front_axle_m`：引擎存的是前軸載荷比 `front`，欄位是重心距前軸，用 `wheelbase × (1 − front)`，與 `vehicleSpec` 的 `a` 相同。
- `inertia_yaw_kgm2`：不在任何表內，是 `vehicleSpec` 在呼叫端沒給時用均質長方體 `mass × (length² + width²) / 12` 算出。預設型號用力學預設表自己的質量與尺寸算，與預設型號的長寬可能不同（例如貨車：力學表 8.5 m，走廊 10 m）。
- 沙盒與走廊的行為參數放在類別的 `behaviour.sandbox` 與 `behaviour.corridor`，狀態 `legacy`。引擎沒有的鍵就不寫（motorcycle 沒有 `maxLaneOffset`；bus 與 bicycle 沒有沙盒區塊，因為沙盒對它們退回 car）。
- 沒有任何引擎有的欄位（前端幾何、鉸接、護欄與桿件的剛度等）是 `unavailable`，`note` 以「待出處調查」開頭。

### 引擎間數值不一致

預設型號各取一個值，下表列出其他引擎的值（單位同欄位）。

| 型號 | 欄位 | 預設取值 | 其他引擎 |
| --- | --- | --- | --- |
| `car.sedan` | `curb_mass_kg` | 1500（physics_vehicle） | sandbox 1400 |
| `motorcycle.scooter` | `length_m` | 1.9（corridor） | sandbox 1.95、physics_vehicle 2.1 |
| `motorcycle.scooter` | `width_m` | 0.7（corridor） | sandbox 0.75、physics_vehicle 0.8 |
| `motorcycle.scooter` | `height_m` | 1.6（sandbox） | physics_vehicle 1.4 |
| `motorcycle.scooter` | `curb_mass_kg` | 230（physics_vehicle） | sandbox 260 |
| `bicycle.standard` | `width_m` | 0.65（corridor） | physics_vehicle 0.6 |
| `bicycle.standard` | `height_m` | 1.7（corridor） | render_height 1.6 |
| `heavy_vehicle.rigid_truck` | `length_m` | 10（corridor） | sandbox 10.5、physics_vehicle（truck）8.5 |
| `heavy_vehicle.rigid_truck` | `width_m` | 2.5（corridor） | physics_vehicle 2.45 |
| `heavy_vehicle.rigid_truck` | `height_m` | 3.3（corridor） | physics_vehicle 3.4 |
| `heavy_vehicle.rigid_truck` | `curb_mass_kg` | 9000（physics_vehicle） | sandbox 12000 |
| `articulated_vehicle.semi_trailer` | `height_m` | 3.6（corridor） | sandbox 3.9、render_height 3.9 |

`bus.city`、`car.van`、行人的其餘欄位各引擎相同或只有一個引擎有值。

行人與騎士：沙盒的行人是 0.5 m 方形、1.7 m、75 kg；`physics/ragdoll.js` 在呼叫端沒給時預設 1.75 m、75 kg。行人預設型號起初取這組沙盒值，行人批次之後已換成有出處的值（`pedestrian.adult_male` 的身高體重取國民營養調查，步行速度取台灣路口實測的 1.23 m/s，見 `notes/two-wheelers.md`），沙盒與 ragdoll 的舊值留在 `note`；足跡沿用沙盒的 0.5 m 方形（`legacy`）。沙盒的步行速度仍是每位行人在 1.1 至 1.6 m/s 之間均勻抽一次的字面常數（期望值 1.35 m/s）。騎士分離後的人在沙盒是同一組 0.5 × 0.5 × 1.7 m、75 kg 的字面常數。

小客車研究批次（`notes/cars.md`）之後，`car.sedan` 與 `car.van` 的尺寸、質量、重心、偏航慣量與前側壓潰係數已換成有出處的值，下表與本節描述的是被取代的舊值：它們留在各筆的 `note`（`legacy: <值>`，並註明是哪個引擎），其餘沒有出處的欄位仍是 `legacy`。

公車與大型車批次（`notes/heavy.md`）之後，`bus.city`、`heavy_vehicle.rigid_truck`、`articulated_vehicle.semi_trailer` 的尺寸、質量與功率也換成有出處的值（聯結車只換軸距、輪距與功率），上表中被取代欄位的取值是舊值（仍留在各筆 `note`）。`bus.city` 的引擎預設與新值在 10% 內，底盤仍沿用 `legacy`；貨車的 `truck` 預設全長差 23%，改為質量縮放或 `unavailable`；聯結車的整車外框（走廊 16.5 × 2.55 × 3.6 m、沙盒 22,000 kg）沒有整車出處可取代，仍是 `legacy`；Hino 牽引車的尺寸與空車重只寫在 `note`，軸距、輪距與功率放進欄位。

## 三、測試沒有涵蓋的值（UNCOVERED）

下列值在快照內或被預設型號使用，但引擎沒有匯出可以讀回的介面，`legacy.test.mjs` 無法證明它們與引擎一致。測試執行時會把這份清單印出。

1. 走廊 `profiles` 的 `height`：表沒有匯出，沒有存取函式回傳高度（car 與 motorcycle 本來就沒有）。
2. 走廊 `profiles` 的 `longVehicle` 旗標：同上。
3. 走廊的車種集合：不支援的車種會丟錯，但無法列舉全部鍵，引擎新增車種不會被發現。
4. `SURFACE_MU` 的狀態集合：`tyreFriction` 對未知狀態退回 dry，缺一個狀態與打錯字無法區分。
5. `ROAD_FACTOR` 的道路等級集合與 `tunnel: 1`：沒有匯出，且係數 1 與退回值無法區分。
6. `tyreFriction` 的下限（峰值 ≥ 0.03、滑動 ≥ 0.02）會遮蔽低於下限的表值（目前沒有）。
7. 沙盒行人步速 `1.1 + 0.5U`：`studio/sandbox/engine.js` 的字面常數。
8. 沙盒分離後騎士的 0.5 × 0.5 m 足跡，以及類別模式的 1.7 m、75 kg：字面常數，目前只比對與 `VEHICLE.pedestrian` 相同（車種細分模式的身高與質量讀騎士型號）。
9. `physics/ragdoll.js` 預設身高 1.75 m、質量 75 kg，以及 `FRONT_PROFILES` 的保險桿、引擎蓋、擋風玻璃高度（車頭幾何欄位目前仍是 `unavailable`，日後車款研究要對照）。
10. `physics/world.js` 固定物預設高度 2 m：`add()` 內的字面常數。

另外，`legacy.js` 以 `weather_surface.defaults` 記錄 Horne 的預設胎壓與排水係數；測試用「預設引數等於此值」驗證，仍屬間接證明。

## 四、已知缺陷：力學引擎對 heavy_vehicle 與 articulated_vehicle 退回 car

`physics/vehicle.js` 的 `VEHICLE_PRESETS` 與 `physics/damage.js` 的 `STIFFNESS` 沒有 `heavy_vehicle` 與 `articulated_vehicle` 的項目，鍵是 `truck`、`bus`、`van` 等車種名。`vehicleSpec(type)` 與 `applyImpactDamage` 對不認得的車種一律退回 `car`。結果是：

- 沙盒與走廊用 `heavy_vehicle`、`articulated_vehicle` 作車種名，進到力學層（`physics/traffic.js`、`physics/world.js`）時查不到表，輪胎、功率、懸吊與壓潰係數都是小客車的值；只有呼叫端覆寫的尺寸與質量不同。
- `physics/traffic.js` 的 `DEFAULT_MASS` 同樣以 `truck` 為鍵，呼叫端沒給質量的 `heavy_vehicle` 會是 1500 kg。
- `physics/world.js` 的 `STRUCTURAL_TYPES` 也沒有 `heavy_vehicle`，這兩類不建立結構。

參數庫的處理：

- 快照逐字保留力學表的 `truck`、`bus`、`van` 鍵，並依任務規格對應 `truck` → `heavy_vehicle.rigid_truck`、`bus` → `bus.city`、`van` → `car.van`。力學引擎的快照 `note` 記錄了上述退回行為，測試檢查它仍成立（表內確實沒有這兩個鍵）。
- `heavy_vehicle.rigid_truck` 的底盤與壓潰係數是 `truck` 的值，但引擎執行時並沒有套用到 heavy_vehicle；`note` 註明這點。
- `articulated_vehicle.semi_trailer` 的底盤、慣量與壓潰係數一律 `unavailable`，不複製引擎退回的 car 值，以免把這個缺陷寫進參數庫。只有外框尺寸（走廊）與質量（沙盒）有值。

這個缺陷屬於力學引擎（`physics/**`），本任務不修改。引擎改讀參數庫時要一併處理。

**子專案 2 已修正（R7）**：`physics/vehicle.js` 新增 `physicsType(type)`，把 `heavy_vehicle` 與 `articulated_vehicle` 對應到 `truck`。底盤預設、壓潰係數、結構建立（`STRUCTURAL_TYPES`）與 `DEFAULT_MASS` 都經過它查表，車體保留呼叫端的車種名。聯結車沒有自己的預設，所以用單體貨車的輪胎、功率與壓潰係數，大小由呼叫端的質量與尺寸表示（側偏剛度依質量比例縮放）；鉸接模型屬子專案 3。沒帶質量的 `heavy_vehicle` 現在是 9000 kg，不再是 1500 kg。

## 五、其他事項

- 新增的欄位：`steer_rate_radps`、`brake_front_share`、`rolling_resistance`、`pitch_stiffness_nmprad`、`pitch_damping_nmsprad`、`roll_stiffness_nmprad`、`roll_damping_nmsprad`、`tyre_pressure_kpa`（車體模型）；`drainage_factor`（Horne 水漂，路面）；`length_m` 加上環境領域（剛性固定物）。這些量原本只在模型假設文字裡，現在列入 `requires` 與（取自常數表的）`hardcoded`。
- 驅動軸旗標 `driveFront`、`lean` 是布林旗標，不是欄位；空氣密度、前軸側向載荷轉移分擔 55%、側偏鬆弛長度 0.45 m 是方程式內的固定常數，不是車型參數。
- 胎壓是車輛的性質，只在車輛領域，由 planar-two-axle 與 single-track-lean 要求（值 230 kPa 是 `tyreFriction` 與 `hydroplaningSpeed` 的預設引數，所有車種共用，`hardcoded`）；排水係數是路面的性質，由 horne-hydroplaning 要求，路面預設型號提供。Horne 模型只掛在 `surface` 類別，天氣型號不帶這兩個欄位，水膜深度執行時由天氣的 `rain_mm_h` 算出。
- 環境固定物（護欄、桿件、樹、路緣石、車阻、牆）沒有引擎的逐物件表，所以不是 `legacy`；環境批次之後，護欄、路緣石與車阻的預設型號有出處或 `assumed` 的值，桿件、樹與牆仍是 `unavailable`（見 `notes/environment.md`）。
- 路面預設型號 `surface.dense_asphalt` 取整張 `SURFACE_MU`，引擎的表不分路面材質。道路等級係數尚無欄位，只在快照內。
- 七個天氣型號的雨強、雪強、能見度、雲量取自快照；`temperature_c` 與 `ice` 旗標尚無欄位，所以 `weather.ice` 與其他型號在欄位值上看不出冰（見 `notes/environment.md`）。
- `car.van` 不是類別預設，是力學引擎的 `van` 預設與壓潰係數所對應的型號；小客車批次之後，它的尺寸、質量、重心、慣量與前側壓潰係數已換成有出處的值（見 `notes/cars.md`），其餘欄位仍留 `legacy` 或 `unavailable`。
- 預設型號的 `inertia_yaw_kgm2`、`cg_from_front_axle_m` 是引擎公式的結果，狀態仍標 `legacy`，`note` 寫公式。

## 子專案 2：引擎改讀參數庫

- 走廊（`corridor`）、力學（`physics_vehicle`、`physics_damage`、`physics_traffic_mass`）、天氣（`weather_surface`、`weather_conditions`）與畫面（`render_height`）的表，改由 `library/engine-tables.js` 的 `legacyTable()` 從快照產生。各表換值前的內容，以字面常數固定在 `library/legacy.test.mjs`、`physics/library-tables.test.mjs` 與 `research/corridor-library.test.mjs`。
- 第一批有出處的數值：力學預設表改由 `physics/library-presets.js` 產生。作法是以快照列為底，換上對應型號（car.sedan、car.van、bus.city、heavy_vehicle.rigid_truck）在參數庫中有值的欄位。機車與自行車只換長、寬、軸距。換值前後的檢查結果見 `docs/vehicle-deformation-validation.md` 的「參數庫數值（子專案 2）」一節。
- 第二批有出處的數值：壓潰係數表 `STIFFNESS` 改由 `physics/library-presets.js` 的 `buildStiffness()` 產生。每區以快照的 [A, B, 最大壓潰量] 為底，換上對應型號有值的 `crush_<區>_{a_npm,b_npm2,max_m}`。目前只有 car 正面的 A、B 改變（`car.sedan`：77139、1084956，原為 42000、950000；對本庫 11 筆 NHTSA NCAP 小客車試驗擬合，見 `physics/crush-fit.mjs`），最大壓潰量 0.9 m 仍是快照值。bicycle 與 motorcycle 仍共用同一份係數；`bicycle.standard` 若有自己的壓潰值，`physics/library-presets.test.mjs` 會失敗。NHTSA NCAP 對照的模型／實測平均壓潰由 1.16 變為 1.01（對數均方根 0.192 → 0.135，留一 0.148），見 `docs/vehicle-deformation-validation.md` 的同一節。
- 第三批有出處的數值：走廊車種表改以快照列為底，換上對應型號有值的 `length_m`、`width_m`、`height_m`（`research/corridor-world.mjs`）。機車與自行車只換長、寬：`motorcycle.scooter` 的 1.09 m 車高不含騎士。加速、煞車、最小淨距與 `longVehicle` 是校準過的模型參數，留快照值。換值後：小客車 4.5 × 1.85 m → 4.63 × 1.78 × 1.435 m（原本沒有車高，感測器以 1.5 m 計），機車長 1.9 → 1.8 m，大型車 10 × 2.5 × 3.3 → 11.105 × 2.5 × 3.75 m，公車 12 × 2.5 × 3.2 → 11.98 × 2.49 × 3.28 m；自行車與聯結車的參數庫值就是快照值，不變。校準規則：安坑與 AMIT 套件（`research/ankeng-*.test.mjs`、`research/amit-*.test.mjs`）在 JS 與原生核心都通過，沒有對實測的容差斷言失敗，所以沒有車種退回快照尺寸。`ankeng-sumo.py` 的 SUMO 車型尺寸是同一組數字的副本（Python 不能匯入參數庫），註解指向對應型號。研究測試的改動與仍失敗的一項見 `docs/vehicle-deformation-validation.md` 的「第三批：走廊車身尺寸」。
- 快照本身不改：它仍是遷移的基準。

