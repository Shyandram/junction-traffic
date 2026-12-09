# 參數庫（library/）

車輛、人員與環境的參數，每個值都記錄出處與狀態。資料寫成 JS 模組，Node 和瀏覽器都能直接 `import`。載入時先檢查再編譯成數值陣列，資料有誤會在載入時就丟出錯誤，列出所有問題。

## 檔案配置

- `schema.js`：欄位表 `FIELDS`（單位、合理範圍、適用領域）、`BEHAVIOUR_FIELDS`、狀態與出處種類清單、`validateLibrary(data)`。
- `compile.js`：`compileLibrary(data)`，把資料編譯成以型號編號為索引的 `Float64Array`，並在編譯時完成補值。
- `index.js`：匯出 `LIBRARY`（編譯結果）與 `DATA`（原始資料）。
- `data/index.js`：組合各主題的資料檔，匯出 `DATA`。`data/legacy.js` 是引擎數值快照，`data/variants/<類別>.js` 是各類別的型號，`data/composition.js` 是車流組成表（`car`、`motorcycle`、`bicycle`、`bus`、`heavy_vehicle`、`articulated_vehicle`、`pedestrian`、`rider@motorcycle`、`rider@bicycle`；環境類別沒有出處支持的比例，沒有組成表），`data/legacy-entries.js` 是從快照產生數值紀錄的工具。
- `notes/`：研究筆記，`notes/legacy.md` 說明快照與預設型號的取值，`notes/cars.md` 是小客車與輕型商用車的研究（代表型號、仍缺的欄位、出處衝突），`notes/two-wheelers.md` 是二輪車、行人與騎士的研究（同樣格式），`notes/heavy.md` 是公車、大型車與聯結車的研究（同樣格式）。`notes/environment.md` 是路面、天氣與路側物的研究（同樣格式，另列各型號代表的試驗條件）。
- `*.test.mjs`：測試，與程式放在一起。`test-fixture.mjs` 是測試用的小型假資料，不是真實資料。

`DATA` 的形狀：

```js
{ sources: [], models: [], classes: [], variants: [], composition: {}, occupancy: {}, legacy: {} }
```

- `sources`：出處登錄。`{ id, kind, title, authors?, publisher, year?, url, retrieved, applies, supports, note? }`。
- `models`：建模定義。`{ id, role, label, summary, equations, references, assumptions, validity, requires, hardcoded?, implementations, fidelity, status }`。`requires` 列出此模型需要的欄位，也就是參數庫日後要成為來源的量。
  - `hardcoded`（選填）：`requires` 之中，目前實作仍取自程式內常數、而不是參數的欄位。必須是字串陣列，每一項都要在同一模型的 `requires` 內，否則報錯。`planned` 模型不可寫 `hardcoded`。判斷標準是執行時這個值從哪裡來：取自程式碼裡的常數表（即使依車種分項，例如走廊 `research/corridor-world.mjs` 的 `profiles`、路面摩擦的 `SURFACE_MU`）就列入。沙盒的 `VEHICLE`（`studio/sandbox/profiles.js`）已由 `legacy` 快照產生，變體模式（`vehicleDetail: "variant"`）的尺寸與質量直接讀參數庫，這兩者不再算程式內常數；但一個模型只要還有別的實作（例如走廊）取自常數表，該欄位仍列在 `hardcoded`；由呼叫端逐個實體傳入的引數（例如 `physics/world.js` 的 `add()` 覆寫的長、寬、高、質量）就不列。引擎改讀參數庫之後，再把該欄位從 `hardcoded` 移除。
- `classes`：類別。`{ id, domain, label, defaultVariant, models, behaviour? }`。`domain` 是 `vehicle`、`person` 或 `environment`。
- `variants`：型號。`{ id, class, label, physical, behaviour?, render?, note? }`。`render.template` 是 Studio 3D 畫面使用的造型名稱（`studio/js/render/vehicle-templates.js`），造型的比例取自該型號的軸距、前後懸與輪距；其中任一必要尺寸為 `unavailable` 時，整個造型改用類別的舊版車體，不混用。
- `composition`：車流組成表，見下。
- `occupancy`：車上乘客人數表，見下。
- `legacy`：各引擎現有數值的快照，供遷移比對。形狀 `{ <引擎>: { source, path, symbol, note, types: { <引擎的車種名>: { variant, values } } } }`：`variant` 是對應的型號代號（沒有對應時為 `null`），`values` 保留引擎自己的鍵名與單位；`source` 是該引擎的 `repo-document` 出處（`legacy-<引擎>`）。預設型號的 `legacy` 狀態數值由快照讀出，不重打。說明與引擎間不一致見 `notes/legacy.md`。

## 哪些引擎讀參數庫（子專案 2，2026-11-24）

| 引擎 | 檔案 | 讀什麼 |
|---|---|---|
| 力學 | `physics/library-presets.js` | `VEHICLE_PRESETS`：legacy 快照（`physics_vehicle`）加上對應型號的每個有限值；缺值沿用引擎自己的舊值（R13）。car、van、bus、truck 是有出處的值（第一批）；小客車車頭壓潰剛度依 11 筆 NCAP 試驗擬合（第二批）。 |
| 力學 | `physics/traffic.js` | 沒有自帶質量的代理人的預設質量（`physics_traffic_mass`）。 |
| 力學 | `physics/weather.js` | 路面摩擦、道路等級係數、Horne 預設與天氣預設（`weather_surface`、`weather_conditions`）。 |
| 走廊 | `research/corridor-world.mjs` | `profiles`：legacy 快照（`corridor`）；外框長、寬、高改讀 car、motorcycle、bus、heavy_vehicle 的預設型號（第三批）。加速度、煞車、間距與 `longVehicle` 仍是快照值。 |
| 沙盒 | `studio/sandbox/profiles.js` | `VEHICLE`：legacy 快照；變體模式直接讀型號的尺寸與質量。 |
| 畫面 | `studio/js/render/vehicle-templates.js` | 車輛外型與高度。 |

原生核心（`native/core/`）不直接讀參數庫，由 JS 端傳入數值。COSIM 的 SUMO 腳本（`research/ankeng-sumo.py`）以註解標明對應型號，數值手動同步。西雅圖封道對照的 SUMO 腳本（`research/engine-field-seattle-sumo.py`）不另存數值，從需求檔讀小客車尺寸；需求檔由 `research/engine-field-seattle-trial.mjs` 依交通端的小客車寫入。每批的前後對照見 `docs/vehicle-deformation-validation.md` 的「參數庫數值（子專案 2）」與 `notes/legacy.md`。

## 參數集 library-v2（v0.9 T8，預設關）

`library/v2.js` 與 `library/data/v2/` 放 G7 的有出處先驗：N-001 車種基準表（最大加速度 a、最大煞車 b、靜止間距 s0）十八格的先驗中心與範圍、摩擦利用係數、轉彎半徑與前後懸。**預設關**：`library/index.js`、`library/data/index.js` 與編譯結果都不匯入它，引擎讀的值不變（缺席 = 不變）；要用先驗的程式自己匯入 `library/v2.js`（`PARAMETER_SET_V2`、`priorFor(類別, "a"|"b"|"s0")`、`withV2(DATA)`、`coverageV2(DATA)`、`validateV2()`）。每一列有出處、頁或表、閱讀等級（全文原文、全文摘要器、頁面圖片、第二手；搜尋摘錄不算）、讀取日期、量的定義（`basis`）。只有多車觀測的分布才能當車隊寬度；同一輛車的重複、同一車型的騎士之間、少數型號的範圍都不是。找不到的寫 `unavailable`（值為空，列出搜尋過的路徑）。總覽見 `docs/superpowers/research/2026-12-09-v09-g7-sources.md`，衝突見 `notes/g7-braking-friction-turning.md` 第九節。測試：`library/v2.test.mjs`。

## 數值格式

每個數值是一筆紀錄：

```js
{ value: 1.85, unit: "m", source: "toyota-altis-2023-spec", status: "measured", note: "車寬，不含後視鏡" }
```

- `unit` 必須等於欄位表規定的單位。
- `value` 必須是有限數字，並落在欄位的合理範圍內；`unavailable` 時 `value` 必須是 `null`，反之亦然。
- `source` 必須是 `sources` 內存在的代號。狀態為 `assumed` 或 `unavailable` 時可省略，但這兩種都要寫 `note` 說明理由。

## 狀態

- `measured`：出處直接給出這個值。
- `derived`：由有出處的值算出，`note` 寫算法。
- `calibrated`：用實測資料校正得來，出處是校正文件。
- `assumed`：沒有出處的假設值，`note` 寫理由。
- `legacy`：沿用現有引擎的值，暫時保留，待換成有出處的值。
- `unavailable`：查過但找不到。`value` 為 `null`。

## 補值

編譯時完成。物理層只取型號自己的值，沒有就是 `NaN`，不從類別預設型號借：一個型號是一台一致的車，借值會把兩台不同的車混在一起。行為層是型號的值，再來是類別的值，最後是 `NaN`。`LIBRARY.fallbacks` 因此一直是空陣列：物理值從不補值（R13），行為層的類別繼承在編譯時直接套用，不記在這裡，參數庫面板為了標示來源（型號自己的或繼承自類別）在顯示時自己判斷。

沙盒目前還沒有接上行為層：駕駛常數（v0、a、comfort_decel_mps2、T、s0 等）仍取自類別的舊表，型號寫 `behaviour.sandbox` 不會生效，所以測試要求沒有任何型號定義它（面板也會註明這點）。

型號代號解析：`LIBRARY.resolve(id)`。完整型號代號回傳該型號；類別代號回傳預設型號；不存在的 `<類別>.<x>` 回傳類別預設型號並在 `LIBRARY.warnings` 記錄一次；類別也不存在則回傳 `-1`。

## 車流組成

`composition` 的鍵是類別代號，值是「型號代號 → 比例」，比例的單位是 `"1"`，總和須為 1 ± 0.01，型號必須屬於該類別。

騎士依所騎的車不同，組成也不同，所以鍵可以寫成 `<類別>@<主車類別>`，例如 `"rider@motorcycle"`、`"rider@bicycle"`：

- `@` 前面必須是存在的類別，成員是該類別的型號。
- `@` 後面必須是存在的、領域為 `vehicle` 的類別，否則報錯。
- 查詢用 `LIBRARY.composition("rider", "bicycle")`：有 `rider@bicycle` 就用它，沒有就用 `rider`，再沒有就回傳空陣列。

## 如何新增一個值

1. 在 `data/` 對應的型號檔找到該型號，於 `physical`（或 `behaviour`）加上欄位，格式如上。欄位名稱必須在 `schema.js` 的 `FIELDS` 內；沒有就先到 `FIELDS` 新增，寫明單位、範圍與適用領域。
2. 該型號所屬類別的模型若在 `requires` 列出此欄位，每個型號都必須有一筆（查不到就寫 `unavailable`）。
3. 執行 `node --test library/*.test.mjs`。

## 如何新增一筆出處

在 `data/` 的出處檔加一筆 `sources`：

- 必須實際取得原文或資料頁，不可憑記憶。`url` 與 `retrieved`（查閱日期）都要填。
- `kind` 是 `standard`、`paper`、`dataset`、`manufacturer`、`regulation`、`report`、`abstract-only`、`repo-document` 之一；只讀到摘要的標為 `abstract-only`；本專案內的文件標為 `repo-document`。
- `applies` 寫適用的車型或試驗，`supports` 寫能支持哪些參數。
- 之後在數值紀錄的 `source` 填這個 `id`。

## 乘客人數

`occupancy` 的鍵是主車類別（領域須為 `vehicle`），值是「乘客人數 → 比例」：乘客人數是除了駕駛以外車上的人數，鍵為整數，比例的單位是 `"1"`，總和須為 1 ± 0.01，每筆有出處與狀態。查詢用 `LIBRARY.occupancy("motorcycle")`，回傳 `[{ passengers, share }]`，沒有此類別的表就回傳空陣列。目前只有機車（交通部 113 年調查：1 人 74.0%、2 人 25.4%、3 人以上 0.6%，後者當作剛好 3 人）；自行車沒有乘客表，騎士單獨騎乘。

`rider@motorcycle` 的組成表同時包含駕駛與乘客（`rider.passenger_*`），所以使用端要用 `occupancy` 決定乘客人數，駕駛從非乘客的列抽，乘客從乘客的列抽。

## 其他

`library/` 在實驗來源雜湊的範圍內（`studio/lab/provenance.mjs` 的 `SOURCE_SCOPE`）。雜湊只計副檔名為 `.mjs`、`.js`、`.cpp`、`.h`、`.json`、`.py` 的檔案（含 `*.test.mjs`），所以改動這些檔案會改變來源雜湊；`.md` 筆記與本說明不在內，改了不影響。伺服器以 `/library/` 提供檔案給瀏覽器，靜態匯出也會帶上 `library/` 的 `.js` 檔。

## 沙盒的車身質量慣例（R28）

沙盒在車種細分模式下，車身質量 = `curb_mass_kg` + 模型內的乘員（二輪車的騎乘者與乘客，見上節乘客人數）；`payload_kg` 不加進去，任何類別都一樣。已填的 `payload_kg`（`bus.city` 3,600 kg、`heavy_vehicle.rigid_truck` 7,420 kg）是總重扣自重，是法定的上限，不是代表載重，目前沒有有出處的代表載重。所以貨車以空車重 9,580 kg 執行（舊類別值 12,000 kg），載重情況下的碰撞質量偏低。要有出處的代表載重之後再加進來。類別模式（`vehicleDetail: "class"`）不受影響，仍是 `VEHICLE` 表的質量。

## 造型比例的啟發式（R27）

`render.template` 的造型比例由軸距、前後懸與輪距決定。兩個懸伸都沒有出處時，造型把軸距置中於車身，這是只用於畫面的視覺啟發式：不借用別處的數值，與缺尺寸時退回舊車體的擺法一致，但不代表真實軸位。只有一個懸伸有出處時，軸位由該懸伸精確決定。細節見 `studio/js/render/vehicle-templates.js` 檔頭。

## 行為函式庫（library/behaviour/，G27 第 1a 期）

純函式、不碰引擎的取樣與決策函式庫。目前沒有任何引擎讀它：要到第 1b 期才接上，所以現有的 pin、golden 與測試結果不變。設計見 `docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md`。

- 檔案：`sha256.js`（純同步 SHA-256）、`purposes.js`（用途登錄）、`streams.js`（雜湊流）、`normal.js`（AS241 反常態 CDF 與 Cody erfc）、`families.js`（四個分布族與截尾常態）、`quantities.js`（量的登錄與潛在維度）、`compose.js`（§3.2 的層合成）、`pooling.js` 與 `parameter-set.js`（部分合併查詢與參數集編譯）、`v0.js`（現有程式數值的點質量）、`constants.js`（附錄 B 具名常數，只有資料）、`sampler.js`、`index.js`（公開出口）。
- 亂數：`u = H(modelVersion, seed, purpose, vehicleId, eventKey)`。`H` 是 SHA-256，輸入是這五個欄位的標準 JSON（`JSON.stringify([...])`）；取摘要前 52 位元 n，`u = (n + 0.5) / 2^52`，嚴格落在 (0, 1) 內。用途必須先登錄，每車的抽樣事件鍵為 `[]`，每事件的抽樣事件鍵以 `yellow_onset`、`red_wait`、`gap_evaluated` 之一開頭。公開出口不含原始均勻亂數與 Bernoulli。
- 分布族：probit、lognormal、logitnormal 與截尾常態，分別用於門檻、正的時間與特性、比例、物理參數。反常態 CDF 是 AS241 PPND16（Wichura 1988），常態 CDF 是 Cody 1969 的 erfc。程式只用 `+ − × ÷`、`Math.sqrt/log/exp/abs/floor`，所以輸出可以釘成精確的十六進位雙精度數。
- 查詢：`lookup(engine, quantity, classId)` 依序找類別、群組、`all`、`prior`，回傳的參數帶 `sourceLevel`；四層都沒有時報錯並寫出引擎、量與車種。v0 只有類別層的點質量（σ = 0），數值都是引擎現在用的值。
- 沒有任何引擎讀這個函式庫，直到第 1b 期。`boundary.test.mjs` 檢查這一點，也檢查程式不用 `node:`、`async`、`**` 與不在許可清單內的 `Math` 函式。
- 測試只在 Node 24 下跑（`.node-version`）：golden 向量是在 Node 24 釘定的。執行 `node --test library/behaviour/*.test.mjs`。重新產生 golden：`node library/behaviour/golden-generate.mjs`（只有在 Node 24 下、且有意改變時才做）。

### 減速度的名稱（G27 第 1b 期，D14、D15）

兩個引擎各有兩種減速度，現在名稱固定：

- `max_decel_mps2`：煞車能力（物理量，上限）。走廊的舊名 `braking`，沙盒的 `bMax`。
- `comfort_decel_mps2`：偏好的舒適減速度（駕駛特質）。沙盒的舊名 `b`。走廊原本沒有這個量：主規劃用的是能力值，少數地方用 `min(2, braking)`（隱含第 14 條，已移除）。

資料邊界（`legacy.js` 的鍵、`BEHAVIOUR_FIELDS`、v0 量與 `existing.*` 紀錄）一律用新名稱。引擎內部的識別字（`p.b`、`p.bMax`、`profile.braking`）不改名，每處都有 `D14` 對照註解，以免動到 G26 也會改的檔案。v0 的走廊 `comfort_decel_mps2` 是點質量，等於該車種的 `max_decel_mps2`，所以主規劃的 `preferredBraking` 與舊式逐位元相同。`"pre-g27"` 之下引擎完全不讀特質。
