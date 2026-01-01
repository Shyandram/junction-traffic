# v0.6 規則與常數登記（2026-12-09）

對應計畫：`docs/superpowers/plans/2026-12-09-v06-sandbox-cpp.md` 的任務 1（規則、常數與 `unmapped` 登記）。這份只寫文件，沒有改程式、沒有建置、沒有跑任何模擬，也沒有讀任何資料集內容。

**計畫檔的位置：** 計畫檔還沒進 `v06` 分支（`v06` 在 c83ce4a，沒有這個檔案）。本登記讀的是分支 `claude-md` 上的版本（提交 eeca713，「Plan v0.6: no static page, lean cut」，2026-12-08 修訂版）。計畫若再改，以計畫的常數登記與本文件的差異為準回頭對一次（第 8 節列出已知差異）。

檔案行號都在本分支 `v06-t1`（從 `v06` 開，c83ce4a）上讀過。

依據：
- 計畫的 Global Constraints、「常數登記」、「規則登記預告」、任務 0 到 13、「給使用者的決定」U1 到 U10 與 C1 到 C4、「決定紀錄」；
- G26 設計 `docs/superpowers/specs/2026-11-26-g26-lateral-kinematics-design.md`（§5.3）；
- 格式沿用 `docs/superpowers/research/2026-12-09-v05-rules-register.md`。

## 0. 怎麼讀

**狀態欄用五個詞：**

| 狀態 | 意思 |
| --- | --- |
| 物理模型 | 不是駕駛行為：把已經在 C++ 的物理世界接進交通世界，沒有新常數；缺席時舊路徑逐位元不變 |
| 介面層 | 匯出器、工作階段、畫面的決定；不改車輛行為 |
| 未簽核，最簡形式 | 沒有已簽核的規則涵蓋。靠決定 C1（控制者 12-08，可否決）才能做：最簡單的一版，預設關，常數標 **[assumption]** 或取 repo 既有值，不擬合，日後歸 G27 的某個 D 項 |
| 已簽核 | G27 或 G26 的設計已簽核（G26-D1 到 D24，2026-11-26） |
| 已砍 | 精簡切法（U8）：v0.6 不做，編號保留 |

**常數規則（計畫 Global Constraints「G27 規則先於擬合」）：** 每個數字都有一格出處，出處類型只能是：規格、repo 既有值（`file:line`）、計畫／使用者的決定、推導，或 **[assumption]**。**[assumption]** 的意思是沒有出處，而且**在任何 v0.6 執行之前就固定**：寫進本登記、模板或測試，不是看了執行結果之後才選，之後不依結果調整。標 **[assumption]** 的列，「為何不是擬合」一欄說明它是資源上限、定義、測試容差、探測夾具或報告用的帶，不是模型值。後續任何新常數必須先加進這份文件，才能出現在程式裡。

**使用者 2026-12-08 的決定（本登記全部照辦，細節在第 6 節）：** 不開放靜態網頁；JS 沙盒凍結並從 UI 隱藏；核心沒回應只顯示錯誤，不退回 JS；精簡切法（U8：砍 T6、T9、T12 與 T7 的錄製側檔）；即時中觀移到 v0.8（U3）；旗手與警察灰掉（U5）；「載入的地圖」情境不涵蓋（U9）；T10 與 T11 只報告（U10）。

**列編號：** 本檔的 K 列自成編號（K-01 起），與 v0.5 登記的 K 列無關。

## 1. 規則列

| 列 | 規則（最簡形式） | 狀態 | 開關／位置 | 常數（見第 2 節） | 負責任務 | 日後歸屬 | 若使用者否決時的後果 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| V6-01 | 碰撞後交給 `PhysicsWorld`：輪胎滑移、損壞、行人人體、機車騎士分離。取代交通世界舊的「單次衝量加固定拖曳」碰撞後路徑。**物理模型，不是駕駛行為；沒有新常數** | 物理模型；未簽核；預設關（缺席時舊路徑，逐位元不變） | `closed_loop.crash_physics = { version: "world-v1" }`；解析在 `native/core/world/scenario.cpp`（至多約 30 行）；轉接器在新檔 `native/core/world/crash_physics.{h,cpp}`；`world.cpp` 只留守衛加呼叫（T5a 上限 60 到 80 行） | K-20 到 K-28、K-40、K-61、K-92 | T5a（車對車）、T5b（行人與騎士） | **物理**（v0.7 的 G16、G6、G8、G9 的基礎），不歸 G27 的 D 項 | 不接：沙盒碰撞只有簡化版，沒有行人人體與騎士分離，「沙盒只顯示 C++ 結果」在碰撞上退步；v0.7 的物理目標沒有基礎 |
| V6-02 | 鐵路號誌優先 `signal_preemption` | **已砍（U8）**：沒有沙盒情境使用；`signal_preemption`、`track_bands`、`obstruction_detectors` 維持載入時拒收（`native/core/world/scenario.cpp:1556-1572`，計畫引用，本登記未重驗） | — | — | — | — | 加回約 1 代理日；平交道套件可帶優先欄位 |
| V6-03 | 錄製重播的天氣與感測器側檔穿透 | **已砍（U8）**：沙盒不產生錄製，v0.7 不需要；`stream.cpp:1921-1923` 的拒收維持 | — | — | — | — | 加回約 1 代理日；錄製重播可帶天氣與感測器 |
| V6-04 | 精確存檔：存「套件雜湊＋種子＋動作紀錄」，還原用核心重跑到該 tick，以 `frames_sha256` 驗證。**介面層，不是行為** | 介面層 | 工作階段 API（`studio/core-session.mjs` 的 `save`、`open({ restore })`）；`SaveFile = { schema: "core-session-save-v1", package_sha256, tick, actions, frames_sha256 }` | K-01、K-70、K-71 | T7 | 介面層（不歸 G27） | 完整狀態序列化：規模 L，每加一個狀態欄位就要同步改存檔格式（U6） |
| V6-05 | G3 機車借道 | **已砍（U8）**：G3 延後；缺口在 T3 的能力矩陣標「核心沒有／已知缺口」 | — | — | — | — | 加回約 1 代理日；JS 沙盒機車停住 27.6% 的基準要在 C++ 重量 |
| V6-06 | G5 參數庫行為接線：每筆到達可帶選填 `profile`，覆寫 `{ acceleration_mps2, braking_mps2, gap_m, leader_headway_s }`；來源是參數庫的文獻值；**不擬合、不換算**；缺任何一個欄位就整組退回類別值。對照表在第 3 節 | 未簽核，最簡形式（C1）；預設關（缺席時類別舊表）；**對照表為 [assumption]，列入 G27，只做接線；校準整項封鎖，等使用者簽核 G27 規則** | `closed_loop.behaviour_source = "library-v1"`；到達列選填 `profile`；`native/core/world/scenario.cpp`（至多約 30 行）、`world.cpp`（取用處，至多約 30 行）；`studio/builder/sandbox-behaviour.mjs` | 第 3 節的 5 列對照；K-61 | T11（**只報告**，U10） | **G27 的行為參數分布**（D 項編號由 G27 設計文件的總表決定，本登記不指定） | 不建 V6-06：G5 只留探測與接線的文件，維持「待辦」（C1） |
| V6-07 | G26 沙盒側向：沙盒套件的側向機動走後軸運動學（`native/core/world/kinematics.cpp`），其餘不變 | **已簽核**（G26-D1 到 D24，2026-11-26）；核心端的開關已存在，預設關；T10 **只報告**（U10） | `closed_loop.interaction.lateral`（T10 先探測沙盒套件是否真需要）；hook 至多約 30 行，且須控制者同意 | K-41、K-42 | T10 | 已簽核的設計（G26-D1 到 D24）；殘留重量歸 G27 D70（大型車右轉不可行，G26-D2） | 不探測：沙盒側向蟹行與否沒有量測；不影響 T13 |
| V6-08 | 沙盒匯出器的對照：沙盒設定換成核心欄位（天氣、車種比例含 `heavyShare` 與車種組成、行人倍率）；**沒有對照的設定列為 `unmapped`，不默默忽略** | 介面層 | `studio/builder/sandbox-package.mjs`、`sandbox-open.mjs`；形式見第 4 節 | K-10 到 K-17、K-40 | T3（T8 擴充多車道） | 介面層（不歸 G27） | 不對照：設定默默失效，使用者不知道，違反 Review Focus 的「不默默忽略」 |
| V6-09 | 工作階段「套用設定」＝以同一種子重開；不做執行中修改；畫面說明 | 介面層決定（U4） | `studio/js/sources/core-sandbox.js`（`capabilities.settings` 只允許「套用並重新開始」） | K-03（批量） | T4 | 介面層（不歸 G27） | 要為每種交通工具加核心動作，規模 L 以上（U4） |

規則列數：9 列。其中 6 列在 v0.6 建（V6-01、V6-04、V6-06、V6-07、V6-08、V6-09；V6-07 只報告、V6-06 只接線），3 列已砍（V6-02、V6-03、V6-05）。

### 1.1 狀態分類

| 類別 | 列 |
| --- | --- |
| 已簽核 | V6-07 |
| 物理模型，預設關 | V6-01 |
| 未簽核，最簡形式，預設關（靠 C1） | V6-06 |
| 介面層 | V6-04、V6-08、V6-09 |
| 已砍（U8） | V6-02、V6-03、V6-05 |

**沒有任何行為規則是新增而預設開的。** V6-06 的對照表與其餘新常數都在第一次 v0.6 執行之前固定。

## 2. 常數登記

「來源類型」：規格、repo、計畫（控制者或使用者決定）、推導、**[assumption]**。**「新增」欄標「新增」的列**是計畫的常數登記表沒有、但任務文字用到數字的列（第 7 節彙整）。

### 2.1 工作階段與資源（T2、T4）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-01 | `maxSessions` 4 | 同時核心工作階段上限；第 5 次 `open` 被拒（`session_limit`）；還原的工作階段也計入 | **[assumption]** | 無出處 | 資源保護的上限，一個子程序一個工作階段；不影響任何結果，與模型無關 | 改預設值一處；只影響同時可開的分頁數，不影響結果 | T2、T7 | |
| K-02 | `idleMs` 300000（300 s） | 閒置逾時後關閉子程序（Review Focus 1） | **[assumption]** | 無出處 | 清理殭屍的計時，不影響結果 | 改預設值一處 | T2 | |
| K-03 | `maxBatchTicks` 10（1 s，步長 K-10） | 每次 `step` 請求的 tick 上限；畫面每個動畫格要求的批量也不超過它 | **[assumption]** | 無出處；畫面插值沿用 `studio/js/sources/sandbox.js` 的「最近兩個封包插值」 | 延遲與傳輸量的上限，不影響結果（結果只由步長與動作決定） | 改預設值一處；畫面流暢度與延遲變化 | T2、T4 | |
| K-04 | `killGraceMs` 2000（2 s） | 關 stdin 後 2 s 內沒退出就 SIGKILL；`dispose()` 也用 | **[assumption]** | 無出處 | 只影響清理時間，不影響結果 | 改預設值一處 | T2 | |
| K-05 | stderr 環形緩衝 8192 bytes | 核心非零退出時，錯誤訊息帶的 stderr 尾端（測試 `…the stderr tail in the error`） | **[assumption]** | 計畫寫「環形緩衝」與「stderr 尾端」但沒有給大小 | 診斷輸出的長度上限，不影響結果 | 改預設值一處 | T2 | 新增 |
| K-06 | 核心請求逾時 10 s（`open` 與每次 `step` 各自） | T4 Step 4 與 T13 Step 3「`/core-sandbox/open` 失敗或逾時」顯示錯誤、不退回 JS | **[assumption]** | 計畫寫「逾時」但沒有給數字 | 避免畫面無限等待的上限；逾時只顯示錯誤，不影響結果 | 改預設值一處；過短會把慢機器誤報成錯誤，過長畫面等得久 | T4、T13 | 新增 |

### 2.2 匯出、時長、種子、鎖死、設定值（T3、T8、T13）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-10 | 步長 100 ms（`step_ns` 100000000） | 沙盒匯出的套件 | repo | `studio/builder/compile.mjs:18`（`STEP_NS`）。JS 引擎 50 ms（`studio/sandbox/engine.js:28`，`DT = 0.05`），差異只報告（R2、決定 C2） | 不適用 | 改 50 ms：沙盒套件與目錄、框選、自駕套件的 pin 不同步，匯出器要分支（C2） | T3、全部 | |
| K-11 | 沙盒時長 10 到 3600 s | 匯出器與工作階段夾住 `durationS` | repo | `studio/lab/sandbox-run.mjs:16-17`（`MIN_DURATION_S`、`MAX_DURATION_S`；計畫寫 15-16，差 1 行，見第 8 節） | 不適用 | 改範圍：匯出器的夾住值同改 | T3 | |
| K-12 | 鎖死：連續 300 s 沒有任何車完成 | T3、T8、T13 的停滯偵測 | repo | `studio/README.md:289`（「括號是鎖死的起點（連續 300 s 沒有車完成）」，G20 段） | 不適用 | 改定義：T8 閘門與 T13 的鎖死檢查同改，三處都引用本列 | T3、T8、T13 | |
| K-13 | 種子 1、2、3 | T3 探測、T8 閘門、T13 的基準（Step 1）與鎖死重驗 | **[assumption]** | 無出處 | 先固定、不挑；不使用 G20 掃描的調整用／留出分組（那是 JS 規則的回歸設計，與 C++ 無關），也不是看過任何 v0.6 執行才選 | 改種子：基準檔 `research/v06/sandbox-goldens.json` 與 T8 閘門同改，在第一次執行前才能改 | T3、T8、T13 | |
| K-14 | 探測、基準、閘門的模擬時長 600 s | T3 Step 4 探測、T8 的 `heavyShare` 0.3 閘門、T13 Step 1 的基準與重跑；G29 的 `agree` 也用同一個時長（計畫 T13 Step 2 沒寫時長，本登記定為同值） | **[assumption]** | 計畫的登記表只把 600 s 寫在 `heavyShare` 那一列的括號裡，T3、T13 也用到，所以另立一列 | 在 K-11 的範圍內選的探測與報告時長：夠長才能出現連續 300 s 的鎖死窗（K-12），不是校準值 | 改時長：基準檔與 T8 閘門同改；600 s 是 K-12 的兩倍，更短則鎖死窗太少 | T3、T8、T13 | 新增 |
| K-15 | 車種比例的測試點：`heavyShare` 0、0.04、0.3；`motorcycleShare` 取預設 0.35；`vehicleDetail` 取 `"class"` 與 `"variant"` 各一例 | T3 的車種權重測試；T8 閘門用 `heavyShare` 0.3 | repo | `studio/sandbox/scenarios.js:10-11`：`heavyShare` 滑桿最小 0、最大 0.3（等於 G20 掃描的 heavy30）、預設 0.04；`motorcycleShare` 預設 0.35。`vehicleDetail` 兩個選項（`scenarios.js:12-13`，預設 `"variant"`） | 不適用（三個點是滑桿的最小、預設、最大） | 改測試點：只影響測試，不影響閘門以外的結果；T8 閘門固定為 0.3（G13 的原始事件） | T3、T8 | 新增 |
| K-16 | 天氣起轉與轉晴的時間線：`onset` 為 0 s 多雲、60 s 多雲、180 s 目標天氣；`clearing` 為 0 s 目標、120 s 目標、240 s 晴 | T3 測試「`weatherChange: "onset"` 產生 60 s 起轉的期間」 | repo | `studio/sandbox/scenarios.js:43,46`（`weatherOptions`，計畫寫 `scenarios.js:38`，是函式起點）；計畫明說「數值取 `weatherOptions`，不另訂」 | 不適用 | 改時間線：要改 JS 沙盒（凍結），不可能；匯出器照 `weatherOptions` 的值 | T3 | 新增 |
| K-17 | `lanesPerApproach` 2（T8 的閘門與測試）；匯出器在 ≥ 2 時產生換道區 | T8 | repo | `studio/sandbox/scenarios.js:166`（滑桿 1 到 3，預設 1）；閘門設定取自 G20 掃描與情境設定欄位（計畫 T8） | 不適用 | 改車道數：閘門與測試同改；G13 的原始事件是兩車道加重車 0.3 | T8 | 新增 |

### 2.3 碰撞後物理（T5a、T5b）

**T5a、T5b 不新增任何物理常數。** 下列全部是 repo 既有值，只引用，不改。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-20 | `PhysicsWorld` 的接觸求解常數：同時接觸窗 `simultaneous` 2e-4 s、靜止速度 `resting_speed` 0.25 m/s、`max_toi` 32、`group_iterations` 200、格子大小 `cell_size` 12 m；同檔其餘恢復係數與摩擦常數一併沿用 | T5a、T5b（轉接器不複製、不改） | repo | `native/core/world.cpp:15-19`；JS 對應 `physics/world.js:46-54`（`MAX_TOI`、`SIMULTANEOUS_S`、`RESTING_SPEED`、`GROUP_ITERATIONS`） | 不適用 | 改這些：是改頂層物理世界，不在 v0.6 範圍，而且會動物理驗證台的基準 | T5a、T5b | |
| K-21 | 騎士滑動摩擦 `rider_slide_mu` 0.65 | T5b | repo | `native/core/rider.h:23`（計畫寫 `:20`，見第 8 節） | 不適用 | 同 K-20 | T5b | |
| K-22 | 舊碰撞後迴圈的子步數 10 | `crash_physics` 缺席時 | repo | `native/core/world/world.cpp:1356`（`kPhysicsSubsteps`，不改） | 不適用 | 不改 | T5a | |
| K-23 | 舊碰撞後路徑：拖曳 5.0 m/s²、偏航阻尼 4.0 | `crash_physics` 缺席時 | repo | `native/core/world/world.cpp:1354-1355`（`kPostCrashDragMps2`、`kPostCrashYawDamp`，不改） | 不適用 | 不改 | T5a | |
| K-24 | 人體靜止判準：8 s 內靜止、躺平後包圍盒高度 ≤ 0.6 m | T5b 測試 | repo | `physics/ragdoll-check.mjs:62,64`（鎖定檔，只引用） | 不適用 | 不改 | T5b | |
| K-25 | 剛體列配置 `physics_body_stride` 19 | T5a 轉接器沿用 `PhysicsWorld` 的列配置與依車種的 `STIFFNESS` 表 | repo | `native/core/world.h:19`；`physics/native-world.js:30-45` | 不適用 | 不改 | T5a | 新增 |
| K-26 | `physics/ragdoll-check.mjs` 的 sha256 鎖：`270b44549cb819cabbfd7fee42498c99c1a704deaf818222d08acf4b850bbd4b` | T0、T5a、T5b 各驗一次 | repo | `physics/bench/locks.mjs:122` | 不適用 | 不改鎖定檔 | T0、T5a、T5b | |
| K-27 | `world-v1` 的車種輪胎規格（24 個欄位 × 6 個交通車種：`car`、`motorcycle`、`bicycle`、`bus`、`heavy_vehicle`、`articulated_vehicle`）與路面環境（`surface: "dry"`，附摩擦峰值 1、滑動 0.8）。**由套件攜帶**（`closed_loop.crash_physics.vehicle_specs`、`environment`），C++ 不內建任何一個值；缺車種或缺欄位時套件被拒絕，沒有靜默預設 | T5a 轉接器（`tyres = true`） | repo | 規格：`physics/vehicle.js:43-66` 的 `vehicleSpec(type, { length, width })`，值來自 `library/data/legacy.js` 的 `physics_vehicle` 加 `physics/library-presets.js:20-35`（`buildPhysicsPresets`）的函式庫覆寫；長寬取 `research/corridor-world.mjs:152` 的 `corridorVehicleFootprint`，質量取預設（不傳 `mass`，與 C++ `physics_mass_for` 一致：1275、230、95、12700、9580、9580）。環境：`physics/native-vehicle.js:13`（`DRY = { peak: 1, slide: 0.8 }`）。建構器：`research/crash-physics-specs.mjs` | 不適用：沒有新數字，值是既有的 JS 函式庫值，只是搬運成套件欄位 | 不用套件攜帶：C++ 要內建一份 24 × 6 的表（複製常數，兩份會分歧），或退回 K-22、K-23 的固定拖曳（失去輪胎滑移） | T5a | 新增 |
| K-28 | `world-v1` 沿用的既有值：材料恢復係數 0.2、摩擦 0.3；子步 0.01 s；撞毀車一律以 `disabled` 控制行駛（無駕駛輸入，以 0.35 g 煞車至停，`native/core/vehicle.cpp` 的既有規則）；靜止判定：速度 ≤ 0.05 m/s 且偏航率 ≤ 0.02 rad/s 時歸零（舊路徑的同一判準） | T5a 轉接器 | repo | 0.2、0.3：`native/core/world/world.cpp:1351-1352`（`kContactRestitution`、`kContactFriction`），等於 `physics/world.js:102` 的預設；0.01 s：`physics/world.js:102`（`substep`），等於 `dt / kPhysicsSubsteps`（`world.cpp:1356`）；`disabled` 一律開：`physics/traffic.js:110`（`slide` 建立時 `body.disabled = true`）；0.05 與 0.02：`native/core/world/world.cpp:7050` | 不適用：全部是既有值，沒有重新選 | 靜止判準若改：舊路徑與 `world-v1` 同改；`disabled` 不開則未被判為損壞的車以巡航速度永遠不停（`native/core/vehicle.cpp:86`） | T5a | 新增 |
| K-92 | `world-v1` 的 `effect_kinds`：PhysicsWorld 本體種類索引，每個交通車種與 `pedestrian` 各一個整數 0 到 7（0 到 4 是 `ragdoll_front` 的五個車頭輪廓，5 行人、6 機車、7 自行車）。**由套件攜帶**（`closed_loop.crash_physics.effect_kinds`），C++ 不內建；缺鍵或不是 0 到 7 的整數時套件被拒絕 | T5b 轉接器（人體與騎士的觸發） | repo | `physics/native-world.js:87-92`（`ragdollFrontKind`、`physicsType`，再被 5、6、7 覆寫）；PhysicsWorld 的常數 `native/core/world.cpp:20`（`pedestrian = 5, motorcycle = 6, bicycle = 7`）；索引順序 `native/core/ragdoll.cpp:101-111`。建構器 `research/crash-physics-specs.mjs`（`CRASH_EFFECT_KINDS`） | 不適用：沒有新數字，索引取自既有的 JS 函式，只是搬運成套件欄位 | 不用套件攜帶：C++ 要內建一份交通種類到索引的表（與 JS 兩份會分歧）；或不接人體與騎士（行人與機車維持普通剛體） | T5b | 新增 |

### 2.4 多車道與換道（T8）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-30 | 換道意圖 8 s、空隙 1.0 s、冷卻 3.0 s、路徑邊距 2.75 m | T8（不改成每車一值，G12-D16 = 否） | repo | `native/core/world/lane_change.cpp:23,25,26,34`（`kIntentSeconds`、`kGapSeconds`、`kCooldownSeconds`、`kPathMarginM`；計畫寫 21、23、24、32，差 2 行，見第 8 節） | 不適用 | 不改；G13 方案 C 的校準仍封鎖（G27 簽核前不擬合） | T8 | |

### 2.5 數值容差、G26、G5（T3、T5a、T10、T11）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-40 | 數值容差 1e-9：T5a「與獨立 `PhysicsWorld` 同初值同結果」的位置差 1e-9 m；能量帳相等的相對差 1e-9；「不超過碰撞前動能」的相對鬆弛 1e-9；**另 T3 的車種權重總和等於 1（計畫沒寫容差，本登記定為同一個 1e-9，新增用處）** | T5a 三項、T3 權重測試 | **[assumption]** | 無出處 | 數值容差，不是校準：兩邊是同一份 C++，預期逐位元相同，容差只吸收執行檔加總順序的差異；之後不因結果放寬 | 放寬：能量守恆等於承認有漏帳，不建議；收緊到 0 則可能被加總順序誤擋 | T3、T5a | 新增用處 |
| K-41 | 後軸無滑動檢查 1e-6 m | T10 報告（每步後軸垂直車頭的位移） | **[assumption]** | 規則來自 G26 設計 §5.3 項 1（每步後軸垂直車頭的位移為 0），容差沒有出處 | 數值容差，只報告，不當閘門（U10） | 改容差：只改報告的標記列 | T10 | |
| K-42 | 靜止車位置變化容差 0 m（逐位元相等） | T10 硬性測試「靜止時位置不變」（G26 §5.3） | **[assumption]** | 計畫寫「位置不變」沒有給容差 | 靜止就是零位移，容差 0 是這句話的字面意思，不是調出來的；硬性測試 | 放寬：靜止車慢慢漂移就測不出來 | T10 | 新增 |
| K-43 | V6-06 對照表（參數庫欄位對應到核心的 `acceleration_mps2`、`braking_mps2`、`gap_m`、`leader_headway_s`） | T11 | **[assumption]** | 第 3 節整表 | 接線不是等價，不換算、不擬合；在第一次執行前固定；列入 G27 | 否決：不建 V6-06（C1） | T11 | |

### 2.6 G29 報告的帶與種子（T13，**只報告，不當閘門**）

這幾列在 T13 之前固定，之後不因結果而改（C3）。落在帶外的列只報告，附一句可能原因，不調任何常數。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-50 | G29 的種子 1 到 6 | `agree({ scenarios, seeds, bands })` | **[assumption]** | 無出處 | 與 K-13 同理：先固定、不挑；不使用 G20 的調整用／留出分組 | 改種子：報告重跑 | T13 | |
| K-51 | 完成車數：C++ 與 JS 的差在 ±15% 內 | G29 的 `within` | **[assumption]** | 無出處 | 報告用的帶，不是模型值；步長不同（K-10）與跟車模型不同，兩邊本來就不會相等（R2） | 要當閘門：先由使用者簽核帶的數字（C3） | T13 | |
| K-52 | 平均旅行時間：±20% | 同上 | **[assumption]** | 無出處 | 同上 | 同上 | T13 | |
| K-53 | 車頭時距的第 5、50、95 百分位：各 ±0.5 s | 同上 | **[assumption]** | 無出處（百分位 5、50、95 與 ±0.5 s 都是選的） | 同上 | 同上 | T13 | |
| K-54 | 號誌起動延遲（只用路口情境）：±1.0 s | 同上 | **[assumption]** | 無出處 | 同上 | 同上 | T13 | |
| K-55 | 帶的分母與符號：K-51、K-52 以 JS 的值為分母（相對差 = (C++ − JS) / JS 的絕對值）；K-53、K-54 用絕對差（單位 s） | G29 的 `within` 計算 | **[assumption]** | 計畫寫「±15%」「±0.5 s」沒有說相對於誰 | 定義，不是模型值；在第一次執行前固定 | 改分母：只改報告的標記列 | T13 | 新增 |

### 2.7 閘門的計數與冒煙（T8、T13）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-60 | 瀏覽器冒煙：每情境 30 s，四個情境 | T13 Step 4 | **[assumption]** | 無出處 | 只用來確認畫面有車在動、騎士與人體列不丟錯、關分頁後子程序結束，不是效能或結果的門檻 | 改時間：只影響冒煙時間 | T13 | |
| K-61 | 閘門計數：鎖死 0（K-12 的定義）、模型碰撞 0（`tolerated_touch` 允許） | T13 Step 1(b) | 計畫 | 計畫 T13 Step 1(b)；完成度優先（2026-12-05）：零接觸不是閘門，容忍接觸允許 | 不適用 | 見第 8 節第 7 項：追撞情境設計上就有碰撞，「模型碰撞 0」要不要排除它，交給控制者 | T13 | 新增 |
| K-62 | 原生中立性 pin 的相同數：7（`research/g32/v1-neutrality-pin.mjs`）、14（`research/v04/neutrality-pin.mjs`，v0.4 合併後） | 每個 C++ 任務之後 | repo | 計畫 Global Constraints「中立性」；腳本在各自分支，本登記未重驗 | 不適用 | 重設基準線需列 pin、原因與差異並經控制者核准；計畫事先不核准任何重設 | T0、T5a、T5b、T10、T11 | |
| K-63 | 物理驗證台：125 項通過、4 項已知 | T0 Step 4 與 T5a、T5b 回歸 | repo | `physics/bench/README.md`（計畫盤點 A 引用）；與 `physics/bench/reference-2026-12-05.json` 的差異只能是 T0 記下的 | 不適用 | 同 K-62 | T0、T5a、T5b | |
| K-64 | 煙霧套件 `frames_sha256` 基準：碰撞、平交道、換道、號誌四組（T0 Step 6 記下，數值在 T0 的基準文件，不在這裡） | 「缺席時逐位元不變」的測試 | 計畫 | 計畫 T0 Step 6 | 不適用 | 同 K-62 | T0、T5a、T5b、T8、T11、T13 | |

### 2.8 介面常數（T4）

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-65 | 沙盒打包代理 13 欄（`FIELDS = 13`） | T4 轉接器「逐欄對照」的清單 | repo | `studio/js/sources/sandbox.js:7`；解包 `:195-232` | 不適用 | 不改 JS 沙盒 | T4 | 新增 |
| K-66 | 躺平騎士的包圍盒 `LYING_BOUNDS = { min: [-0.85, -0.25, 0], max: [0.85, 0.25, 0.35] }` | T4 轉接器 | repo | `studio/sandbox/rider.js:15`（與 `sandbox.js:223` 同值） | 不適用 | 不改 | T4 | 新增 |
| K-76 | 畫面預取量 2 s 模擬時間（播放點前先備好的 frame 長度；不足時再要一批，批量見 K-03） | `studio/js/sources/core-sandbox.js`（`LOOKAHEAD_S`） | **[assumption]** | 無出處 | 只決定畫面何時向伺服器多要一批，不影響結果（結果只由步長與動作決定） | 改預設值一處；過小在慢機器上會卡頓，過大增加延遲與記憶體 | T4 | 新增 |
| K-77 | 速率選「最大」時畫面以 8 倍播放（資料跟得上才有效） | `core-sandbox.js`（`MAX_RATE`） | **[assumption]** | 計畫沒有給「最大」在核心沙盒的意義；JS 沙盒的「最大」是全速背景運算，核心沙盒的上限由 K-03 批量與請求往返決定 | 播放速度上限，不影響結果 | 改預設值一處 | T4 | 新增 |
| K-78 | 錯誤面板每 250 ms 檢查一次來源狀態 | `studio/js/ui/core-notice.js`（`intervalMs`） | **[assumption]** | 無出處 | 只決定錯誤面板多快出現，不影響結果 | 改預設值一處 | T4 | 新增 |
| K-79 | 互動工作階段的時長用 K-11 的上限 3600 s（`durationS`） | `core-sandbox.js`（`SESSION_SECONDS`）；JS 沙盒沒有結束時間，核心套件必須有 | 計畫（K-11 的新用處） | K-11 | 不適用 | 改為 K-11 範圍內其他值：只改一處；超過時長的工作階段以 `done` 結束 | T4 | 新增 |

### 2.9 流程上限（不是模型值）

這些是計畫與使用者對執行方式的規定，不進任何模擬，列在這裡只是讓「計畫用到的每個數字都有一列」。

| 列 | 值 | 用在 | 來源類型 | 出處 | 若使用者否決時的後果 | 新增 |
| --- | --- | --- | --- | --- | --- | --- |
| K-67 | 既有檔的 hook 上限：每個任務約 30 行；**唯一例外 T5a 的 `world.cpp` 守衛加呼叫 60 到 80 行**；T5b 在 `world.cpp` 與 `stream.cpp` 各至多約 30 行；T3 以外的 `scenario.cpp` 至多約 30 行 | 全部 C++ 任務 | 計畫 | Global Constraints「Hook 紀律」；T5a、T5b 的 Files | 放寬：三個代理共用的大檔衝突變多（R3） | |
| K-68 | 同時最多 3 個 Claude Sonnet 子代理；原生建置一次一個（`-j1`）；重跑一律包在 `thermal-run 12 82 <tag> --` 之下（核心 12、kill 溫度 82 °C） | 全部任務 | 計畫、使用者 | Global Constraints「執行」；使用者的 CPU 規定（2026-12-01） | 不能放寬：CPU 散熱有故障 | |

### 2.10 測試夾具（[assumption]，不是模型值）

這些數字只出現在測試標題與步驟裡，是測試設計，不影響任何結果；一樣在第一次執行前固定。

| 列 | 值 | 用在 | 為何不是擬合 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- |
| K-70 | 20 tick（T2「open then step 20 ticks … equals the offline run」） | T2 | 比對長度，足以涵蓋 `scene` 與初始 frame；不是校準值 | T2 | 新增 |
| K-71 | 存檔測試：tick 300 存檔、還原後再跑 300，對照不中斷的 600 tick | T7 | 兩段等長的測試窗（30 s，步長 K-10）；中途動作的情形另有測試 | T7 | 新增 |
| K-72 | 第 5 次 `open`（= `maxSessions` + 1，K-01）；兩次重跑／兩個工作階段比對 `frames_sha256` | T2、T3、T13 | 次數由 K-01 與決定性測試的定義決定 | T2、T3、T13 | 新增 |
| K-73 | 路由測試用臨時埠 `listen(0)`；瀏覽器冒煙用自己的埠；**絕不碰 4400** | T2、T13 | 避免與使用者的 4400 衝突 | T2、T13 | 新增 |

### 2.11 T3 匯出器補列（2026-12-09，T3 寫程式前補上）

T3 的匯出器用到下列數字（原編為 K-70 到 K-75，和測試夾具列 K-70 到 K-73 撞號，T3b 改為 K-80 到 K-85）；計畫的常數登記沒有，所以先補列。全部是 repo 既有值（沙盒引擎或核心的預設），沒有 **[assumption]**，沒有擬合。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-80 | 到達的最小車頭時距 1.2 s（`min_headway_s` 缺席時） | 匯出器的 `arrivals.json` 抽樣：`1.2 s + 指數間隔（平均 1 / 到達率）` | repo | `studio/sandbox/engine.js:533`（`entry.min_headway_s ?? 1.2`） | 不適用 | 改值：到達過程與 JS 引擎分岔，G29 的差異變大 | T3 | 新增 |
| K-81 | 行人到達：間隔 `1 s + 指數間隔（平均 1 / 到達率）`；方向 `±1` 各 0.5；速度 `1.1 + 0.5 u` m/s（u 為 0 到 1 的抽樣） | 匯出器的 `pedestrians.json` | repo | `studio/sandbox/engine.js:1122-1126`（`spawnPedestriansOff`） | 不適用 | 同 K-80 | T3 | 新增 |
| K-82 | 時長缺席時用 600 s | `sandboxPackage` 的 `durationS` 缺席 | 登記（K-14 的新用處） | K-14 | 不適用 | 缺席時報錯而不是補預設 | T3 | 新增用處 |
| K-83 | 號誌取樣的相位容差 1e-9 s | `signals.json` 的區間邊界（避免浮點誤差把 22 s 切在 219 與 220 tick 之間） | 登記（K-40 的新用處） | K-40 | 數值容差，不是校準 | 同 K-40 | T3 | 新增用處 |
| K-84 | 單線橋：`control_source: "uncontrolled"`、`priority_rule: "uphill"`；讓行距離與接近距離用核心預設（0 m、25 m） | 窄路情境的橋面轉成 `single_lane_sections` | repo | 核心預設 `native/core/world/scenario.cpp:1670-1671`；規則 `priority_rule` 在 `:1697-1698`；沙盒的規則「下坡讓上坡」見 `scenarios.js:355` 的摘要 | 不適用（不設任何數字） | 改成別的優先規則：核心只接受 `uphill` | T3 | 新增 |
| K-85 | 天氣的附著係數 `grip_scale` = 該表面的輪胎峰值摩擦 ÷ 乾路峰值（速度 0、`water_film_mm` 取自天氣狀態） | `weather.json` 的 `ambient` | repo | 沙盒引擎同一換算：`studio/sandbox/engine.js:1698`（`limits.mu.peak / DRY_PEAK_MU`）；`physics/weather.js` 的 `tyreFriction` | 不適用 | 不換算：核心看不到路面差異（只有 `grip_scale` 與 `visibility_m` 影響車輛） | T3 | 新增 |

### 2.12 T3b 補列：窄路段與撞擊腳本（2026-12-08，T3b 寫程式前補上）

T3 的決定（窄路用 `single_lane_sections`、撞擊用核心既有的動作通道）所需的數字（原編為 K-76 到 K-81，和 T4 的 K-76 到 K-79 撞號，改為 K-86 到 K-91）。全部是 repo 既有值，沒有 **[assumption]**，沒有擬合。決定文字說「登記裡已有的間隙」；登記裡原本沒有這個間隙，所以 K-86 是它的第一次登記。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-86 | 窄路段門檻 = 兩個大型車車寬 + 0.9 m 間隙 = 2 × 2.5 + 0.9 = 5.9 m。可用寬度 = 該段車道寬 + 對向車道寬（匯出的 `width_m`）；低於門檻的連續路段成為一個單線路段 | 窄路情境的 `single_lane_sections` | repo | 車寬 2.5 m：`studio/builder/vehicles.mjs:13`（等於 `native/core/world/profile.h:48`）；間隙 0.9 m：`studio/sandbox/engine.js:1003`（`CLASS_WIDTH[a] + CLASS_WIDTH[b] + 0.9`）。沙盒引擎自己的大型車寬是 2.6（`engine.js:42`），核心的是 2.5，用核心的 | 不適用 | 改門檻：窄路段的範圍變動，只影響窄路情境 | T3b | 新增 |
| K-87 | 單線路段兩端的接入車道：入口車道 = 在道路起點外側沿第一段折線方向多接一段 2 × 11.105 m 的直線（K-91 的讓行距離加一輛大型車長），等待的車在道路外；出口車道 = 最後一段折線（比 K-91 的讓行距離短） | 窄路段在道路兩端接入車道（單線路段必須接在車道之間） | repo | 11.105 m = 核心大型車長（`studio/builder/vehicles.mjs:13`、`profile.h:48`），沙盒車道允許的最長車種。為什麼在道路外：兩個 2.1 m 的車道並排放不下兩輛大型車，入口車道若切自道路本身，等待的車會和對向剛駛出的車並排，T3b 前兩次探測在 seed 2、3 都出現 head_on（探測文件）；沙盒引擎的作法是對向車占著入口時不放新車進來（`engine.js:948`），核心沒有這個規則 | 不適用（推導，沒有自由數字） | 改長度：入口太短大型車進不了車道；出口太長重現並排的 head_on | T3b | 新增 |
| K-88 | 急煞腳本的選車與等待：目標車需在腳本車道上、`s` > 30 m（`min_s`）、不是機車（優先）、側向偏移絕對值 < 0.6 m、速度 > 6 m/s；後車在同車道目標後方 90 m 內、側向偏差 < 1.2 m；找到一對後最多等 25 s、找不到一對最多等 40 s 就照現有的車執行；就緒條件 `間距 + 目標速度² / (2 × 減速度) < 後車速度 × 分心秒數 + 後車速度² / (2 × 後車最大煞車) − 1` | 窄路以外的撞擊腳本（`studio/builder/sandbox-script.mjs`） | repo | `studio/sandbox/engine.js:832-880`（`runScripts`） | 不適用（沙盒引擎自己的腳本規則，逐項照搬） | 不照搬：選到的一對可能根本撞不到 | T3b | 新增 |
| K-89 | 後車最大煞車、前車實際減速度上限：car 4.0、motorcycle 3.5、heavy_vehicle 4.0 m/s²（核心把腳本減速度夾到這個能力） | K-88 的就緒條件 | repo | `native/core/world/profile.h:44-48`（`braking_mps2`）；核心夾減速度見 `world.cpp:2968-2971`（`scenario.phase_1b` 時 `max(accel_cmd, -braking)`） | 不適用 | 腳本的 7.5 m/s² 煞不到：核心的煞車能力是上限（列為 `approximated`） | T3b | 新增 |
| K-90 | 腳本動作：前車 `accelerations` = −`decel`（腳本 7.5，核心夾到 K-89）直到速度 ≤ 0.1 m/s，之後 `accelerations` = 0 持續 `hold` 秒（腳本 5 s）再放手；後車 `accelerations` = max(0, 起點的加速度) 持續 `distractFollower` 秒（腳本 2.2 s），然後放手 | 撞擊腳本 | repo | `studio/sandbox/engine.js:834-883,1730-1750`（`sudden_brake`、`frozenAcc`、`distractedUntil`）；核心動作通道 `native/core/world/stream.cpp:290-300`、`world.cpp:2942-2983`（`advance_controlled_agent`） | 不適用 | 同 K-88 | T3b | 新增 |
| K-91 | 單線路段的讓行距離 `yield_setback_m` = 11.105 m（一輛大型車長） | 窄路段的 `single_lane_sections` | repo | 值 = 核心大型車長（K-87）；欄位與預設（0）見 `native/core/world/scenario.cpp:1670`；原因：預設 0 時等待的車停在入口線前、正好和對向剛駛出的車並排（兩個 2.1 m 的車道，大型車寬 2.5 m）；T3b 第一次探測在 seed 2、3 的出口並排處出現 head_on（見探測文件） | 不適用（推導，沒有自由數字） | 改距離：等待的車與駛出的車並排，重現 head_on | T3b | 新增 |

### 2.13 T8 補列：沙盒多車道與換道（2026-12-08，T8 寫程式前補上）

T8 的匯出器輸出換道區與目的地群組，用到下列決定（編號從 K-100 起，避開 T5b、T7 可能補的 K-92 以後）。只有 K-101 是 **[assumption]**。沒有擬合，沒有動 C++。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-100 | 換道區的形式：每個同向相鄰通行車道對（左轉專用道不算）、每個方向、每個核心允許換道的車種（car、motorcycle）、每段標線一個區；`trigger: "slower-leader"`；區間 = 該段標線在進口車道上的里程（`source_s_m` 等於 `target_s_m`，平行車道同里程）；`id` = `lc-<來源>><目標>-<車種>-<第幾段>` | 沙盒路口 `lanesPerApproach` ≥ 2 的 `map.json` | repo | 核心只接受 car，或 slower-leader 的 motorcycle（`native/core/world/lane_change.cpp:1016-1024`）；觸發值 `lane_change.cpp:999-1001`；地圖標線（`left_marking`）由 `studio/sandbox/scenarios.js:264-285` 畫出，匯出器讀地圖而不重述設定；`README.md`「Lane changes」 | 不適用（沒有自由數字；間隔、冷卻等仍是核心既有值 K-30） | 改形式：換道區的數量與 `lane_change_zones` 的內容變動；T3 的一車道套件不受影響 | T8 | 新增 |
| K-101 | 實線段（`lane_double_solid`，或 `solidBeforeStop` 的停止線前一段）的 `prohibited_crossing`：`willingness_probability` 0，`seed` = 設定的 `seed`；不寫 `marking_fraction`（核心用兩車道寬比例） | 實線標線段的換道區 | **[assumption]** | 無出處：標線規則見 `scenarios.js:155-159`（§167 禁止變換車道線），沒有違規比例的資料 | 完全守法是規則的最簡形式，不是調出來的值；0 讓 SHA-256 抽樣不起作用，「沒有車越線」是定義，不是量測。有資料的違規率屬於 G13 方案 C（G27 簽核前封鎖） | 改成大於 0：實線段會有 `lane_marking_crossed`；數值要等 G27 簽核 | T8 | 新增 |
| K-102 | 目的地群組：每個有 2 條以上出口車道的出口臂一個群組（`id` = `<臂>-out`）；直行到達的 `destination_group_id` = 它直行到的那一臂；轉彎到達不帶群組 | `destination_groups`、`arrivals.json` | repo | 欄位與驗證：`native/core/world/scenario.cpp:2011-2065`、`:2537-2545`；用途：換道後的路線找群組內任一車道（`lane_change.cpp:1297-1304`）。沒有群組時目的地是單一出口車道，旁邊的車道到不了，核心找不到換道後的路線，換道不會發生（本任務先用有無群組比對過一次） | 不適用 | 不輸出群組：直行車沒有換道；轉彎車的終點車道只有自己的車道到得了，所以只有直行車受影響 | T8 | 新增 |
| K-103 | 左轉專用道不加換道區；左轉車和沙盒一樣在出生時就選左轉專用道（`scenarios.js:251`、`:329`），所以匯出器不輸出 `required_entry` 要用的必經區 | 左轉專用道 | repo | `scenarios.js:251`（左轉只從最左車道出）；核心 `required_entry` 只在起點車道到不了終點時啟動（`scenario.cpp:2679-2712`），這裡每個到達都有直達路線，所以不會啟動 | 不適用 | **和計畫文字不同**：計畫寫「左轉專用道對照成 `required_entry`」。要讓左轉車從通行道換進左轉專用道，要改出生車道的抽樣（沙盒沒有的行為）；報告給控制者決定 | T8 | 新增 |
| K-104 | 大型車（heavy_vehicle）不換道，留在出生車道；匯出時寫一行說明 | 沙盒路口 | repo | 核心拒絕 car、motorcycle 以外的換道區車種，除非開 v0.4 的 `closed_loop.freeway.class_lane_changes`（`lane_change.cpp:1021`；`README.md` Freeway 表）；該開關是高速公路規則，本任務不開 | 不適用 | 開開關：大型車也換道，但會改變所有 `class_lane_changes` 的規則面；要先經控制者決定 | T8 | 新增 |

### 2.14 T11 補列：G5 接線（2026-12-08，T11 寫程式前補上）

V6-06 的接線所需的數字與選擇。**接線不是等價；不換算、不擬合；校準封鎖：等 G27 簽核。** 列 K-110 到 K-112 與 K-114 是 **[assumption]**（K-43 的延伸，列入 G27）；K-113 是 repo 既有規則的延伸。

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-110 | 第 3 節對照表的角色換成參數庫實際欄位名：`acceleration_mps2` = `behaviour.sandbox.a`；`braking_mps2` = `behaviour.corridor.max_decel_mps2`（**最大**煞車；沙盒區塊只有 `comfort_decel_mps2`，永不讀）；`gap_m` = `behaviour.sandbox.s0`；`leader_headway_s` = `behaviour.sandbox.T`；IDM `v0` 不對應（`unmapped` 的 `behaviourSource.v0`） | `libraryProfile`（`studio/builder/sandbox-behaviour.mjs`） | **[assumption]** | `library/schema.js:12-17`（欄位表與 D14 註解：沙盒 `b` 是 `comfort_decel_mps2`、走廊的煞車是 `max_decel_mps2`）；`library/compile.js`（行為層的型號再類別繼承）。物理層 `max_decel_mps2` 欄位目前沒有任何型號有值，不用 | 只填角色的欄位名，不改表、不改庫；沒有換算 | 改欄位（例如加速度取 `corridor.acceleration`）：只改 `ROLE_FIELDS` 一處 | T11 | 新增 |
| K-111 | 可用值 = 有限、大於 0、狀態為 `measured`、`derived`、`calibrated` 或 `legacy`（有出處的狀態）；`assumed`、`unavailable` 算缺。**目前庫內全部行為值都是類別層、狀態 `legacy`（來源 `legacy-sandbox`、`legacy-corridor`，引擎舊表的快照，不是文獻值）** | `libraryProfile` 的整組退回判斷 | **[assumption]** | `library/README.md`「狀態」與「數值格式」：只有 `assumed`／`unavailable` 可以沒有 `source` | 只是「有沒有出處」的判斷，沒有數字；若要求只收文獻值（排除 `legacy`），今天所有型號整組退回，接線等於沒有作用 | 排除 `legacy`：只改 `ACCEPTED_STATUSES` 一處；A/B 會與關閉時逐位元相同 | T11 | 新增 |
| K-112 | 匯出器不抽型號：每筆到達用該類別的預設型號（`LIBRARY.resolve(類別)`）的行為值；目前行為值只在類別層，所以結果與型號無關 | `applyBehaviourSource` | repo | `studio/builder/vehicles.mjs`（每個車種一組車體）；`studio/builder/sandbox-package.mjs` 的 `vehicleDetail` 列（`lossy`） | 不適用 | 以後庫裡有型號層行為值，要另加型號抽樣（不在 v0.6） | T11 | 新增 |
| K-113 | 核心載入時的覆寫檢查：四個欄位都要有、有限數字；`acceleration_mps2` > 0、`braking_mps2` > 0、`gap_m` ≥ 0、`leader_headway_s` ≥ 一個步長（`scenario.dt`）；沒有 `closed_loop.behaviour_source` 就帶 `profile` 或值不是 `"library-v1"` 都拒收，錯誤訊息帶到達 id 與欄位名 | `native/core/world/scenario.cpp` 的 `apply_profile_override` | repo | 步長下限同全域值的既有規則（`scenario.cpp` 的 `leader_headway_s` 解析：至少一個步長）；`braking_mps2` > 0 因為煞停距離除以它（`scenario.cpp` 的到達檢查）；`acceleration_mps2` > 0 與 `gap_m` ≥ 0 是定義域（正的加速度、非負間距） | 不適用（載入檢查，不是模型值）。`gap_m` 允許 0 是沒有出處的選擇 | 收緊 `gap_m` > 0：只改一個比較 | T11 | 新增 |
| K-114 | 每車 `leader_headway_s` 取代全域 `leader_headway_s`（滿速端）；低速端 `low_speed_headway_s` 夾到不超過每車值。沙盒套件沒有 `leader_low_speed_headway`（低速端 0），所以夾制在沙盒套件不會啟動；沒有覆寫時算式與今天逐位元相同 | `world.cpp` 的 `leader_headway` | **[assumption]** | `native/core/world/world.cpp` `leader_headway` 的既有混合式（`smoothstep`）；夾制只是避免每車值小於低速端時混合式不單調 | 沒有新數字；夾制是防呆，在沙盒套件不啟動 | 不夾：每車值小於低速端時混合式倒退（只在有 `leader_low_speed_headway` 的套件） | T11 | 新增 |

### 2.15 T13 補列：G29 指標定義、Studio 預設與最終閘門（2026-12-08，T13 在任何 G29 執行前補上）

K-50 到 K-55 只給了種子與帶，沒有給「車頭時距」「號誌起動延遲」「完成」怎麼從兩邊的 frame 算出來。下列定義在第一次 G29 執行前固定，兩邊用同一支函式（`research/v06/g29-agreement.mjs` 的量測器），不依結果改。**全部 [assumption] 或 repo 既有值；只報告，不當閘門（C3）。**

| 列 | 值 | 用在 | 來源類型 | 出處 | 為何不是擬合（只有 [assumption]） | 若使用者否決時的後果 | 負責任務 | 新增 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K-130 | 完成車數 = 非行人且曾出現在 `agents` 的 id 所對應的 `despawn` 事件數；旅行時間 = 該 `despawn` 的時刻減去它第一次出現在被取樣 frame 的時刻。兩邊的取樣間隔都是 0.1 s（JS 每 2 步取樣一次） | G29 的完成車數、平均旅行時間 | **[assumption]** | JS 的 `despawn` 事件沒有 `reason` 與 `agent_type`（`studio/lab/sandbox-run.mjs` 的事件），所以不能用 `route_completed`（`studio/lab/traffic-measures.mjs` 的定義）；改用兩邊都有的欄位 | 定義，不是模型值 | 改定義：報告重跑 | T13 | 新增 |
| K-131 | 車頭時距 = 同一車道內、依 `s_m` 排序的相鄰兩車，後車 `s_m` 與前車 `s_m` 之差（車心對車心，不減車長）除以後車速度；後車速度須 >= 1.0 m/s；只取整數秒的 frame；每個種子把全部樣本併在一起，取第 5、50、95 百分位（最近秩：排序後第 ceil(p x n) 個） | G29 的車頭時距三個百分位 | **[assumption]** | 1.0 m/s 與整數秒取樣沒有出處（用來排除停止車的無限時距，並讓 0.05 s 與 0.1 s 兩邊取樣一致）；車心對車心是兩邊 frame 都有的欄位（`lane_id`、`s_m`、`speed_mps`） | 定義，不是模型值 | 改定義：報告重跑 | T13 | 新增 |
| K-132 | 號誌起動延遲（只用路口）= 每個非行人訊號群（`signal_groups` 中有 `stop_line_ids` 的）每次變綠的時刻，到該群各停止線所在車道上「綠燈那一格已停住（速度 < 0.5 m/s，repo 值 `ASSUMED.queueSpeedMps`）且車頭距停止線（車道末端）<= 5 m（repo 值 `ASSUMED.queueGapM`）的最前一輛車」速度回到 >= 1.0 m/s 的時間；平均所有（變綠、車道）對。該車在起動前離開或沒有起動的對不算 | G29 的號誌起動延遲 | 0.5 與 5 是 repo 值：`studio/lab/traffic-measures.mjs:56-60`；1.0 m/s 是 **[assumption]** | 見左 | 定義，不是模型值 | 改定義：報告重跑 | T13 | 新增 |
| K-133 | G29 兩邊的設定：JS 用 `settingsFor(情境, { seed })`（Studio 預設，`vehicleDetail` 為 `"variant"`、`physics` 為 `"full"`，`useEnvLegacy` 關）；C++ 用 Studio 工作階段預設（K-134，出貨的只有 D-A）加同一個種子；600 s（K-14）、種子 1 到 6（K-50）。另外跑兩組 C++ 當比較：D-A 加 D-B（不出貨），和兩者都關 | `agree` | 計畫（控制者決定 D-B） | 控制者 2026-12-08 | 不適用 | 否決 D-B：以關掉的那組為準 | T13 | 新增 |
| K-134 | **Studio 預設（控制者決定 D-A、D-B，可否決；2026-12-08 採 R1）：** (D-A) Studio 沙盒預設開 world-v1 碰撞物理（`closed_loop.crash_physics`，包內規格，只在 `physics: "full"`）；(D-B) `behaviour_source: "library-v1"` 保留為匯出器的參數，**在 Studio 預設關，等 G27 簽核**：D-A 加 D-B 一起開時，T8 的 `heavyShare` 0.3、兩車道路口種子 2 鎖死（345.7 s，路口內的殘骸不會被清除；核心沒有事故清除，延到 v0.8 / G17）。放在黏合層（`studio/builder/sandbox-open.mjs` 的 `STUDIO_DEFAULTS` = `{ crashPhysics: true }`），`sandboxPackage` 的裸預設不變（兩者缺席，T3 的逐位元測試不動）。G5 校準仍封鎖：等 G27 簽核 | Studio 沙盒工作階段、基準檔 | 計畫（控制者決定） | JS 沙盒預設 `physics: "full"`（`studio/sandbox/scenarios.js:26`） | 不適用 | 重開 D-B：`STUDIO_DEFAULTS` 加回 `behaviourSource`，基準檔重寫，鎖死檢查會再失敗 | T13 | 新增 |
| K-135 | 基準檔 `research/v06/sandbox-goldens.json`：四情境 x 預設設定 x 種子 1 到 3 x 600 s，用 Studio 預設（K-134）經工作階段跑，`frames_sha256` 取工作階段 `save()` 的值（每個 frame 列的 canonical JSON 加換行的 SHA-256）。寫入一次，之後各重跑一次比對 | T13 Step 1 | 計畫 | 計畫 T13 Step 1、K-13、K-14 | 不適用 | 同 K-62 | T13 | 新增 |

## 3. V6-06 對照表（**[assumption]**；只做接線）

整表原樣複製自計畫「規則登記預告」，在 T11 第一次執行前固定，T11 不改表。**接線不是等價：** IDM 的 `T`、`s0` 與核心的 `leader_headway_s`、`gap_m` 意義不同（見 `docs/superpowers/specs/2026-11-24-vehicle-catalog-design.md:31`）。**校準（用 G4 的校準值）整項封鎖，等使用者簽核 G27 規則。** 不換算、不擬合。

| 核心欄位 | 參數庫來源（以角色定義，T11 Step 1 只補上庫裡實際欄位名） | 為何不等價 |
| --- | --- | --- |
| `acceleration_mps2`（`native/core/world/profile.h:25-48`） | 最大加速度 | 同名同義，最接近等價 |
| `braking_mps2` | **最大**煞車減速度（有出處才用）。**不是** IDM 的 `b`（舒適減速度） | 沙盒 `b` 是舒適值、核心是最大煞車（`vehicle-catalog-design.md:31`）；庫沒有最大煞車欄位時，整組退回類別值 |
| `gap_m` | 靜止間距（對應 IDM 的 `s0`） | 核心的 `gap_m` 用在領車煞停模型，不是 IDM 的最小間距項 |
| `leader_headway_s` | 期望車頭時距（對應 IDM 的 `T`） | 核心的是全域一個值（`native/core/world/scenario.cpp:367-377`），這裡改成每車覆寫；語意是領車煞停的反應時距，不是 IDM 的 `T` |
| （不對應）IDM 的 `v0` | — | 核心的速限來自地圖，沒有每車期望速度欄位，放進 `unmapped` |

**接線範圍：** 只接這四個欄位；缺任何一個就整組退回類別值（沿用 `studio/sandbox/profiles.js` `bodiesOf` 的整組退回原則）。不換算、不擬合。T11 的第一個測試要求「從舒適減速度欄位取 `braking_mps2`」永遠不發生。

**這張表在 G27 的歸屬：** 行為參數分布。日後 G27 簽核時，每一列要回到該設計的 D 項，由使用者簽核對照與分布；在那之前標 **[assumption]**，預設關。

### 3.1 T11 Step 1 探測：角色對應到庫裡的實際欄位（2026-12-08；**上表不改**）

狀態：**接線完成，校準封鎖：等 G27 簽核。** `progress` 上 G5 不得標完成。

| 核心欄位 | 角色（上表） | 庫欄位（K-110） | 庫裡的狀況 |
| --- | --- | --- | --- |
| `acceleration_mps2` | 最大加速度 | `behaviour.sandbox.a`（m/s²） | car 1.8、motorcycle 2.6、heavy_vehicle 0.9、articulated_vehicle 0.7；bicycle、bus 沒有沙盒區塊 |
| `braking_mps2` | **最大**煞車 | `behaviour.corridor.max_decel_mps2`（m/s²） | 全部六個車輛類別都有（car 4、motorcycle 3.5、bicycle 3.1、bus 3.5、heavy_vehicle 4、articulated_vehicle 4）；`comfort_decel_mps2` 不讀 |
| `gap_m` | 靜止間距（IDM `s0`） | `behaviour.sandbox.s0`（m） | car 2.2、motorcycle 1.2、heavy_vehicle 3、articulated_vehicle 3.5；bicycle、bus 沒有 |
| `leader_headway_s` | 期望車頭時距（IDM `T`） | `behaviour.sandbox.T`（s） | car 1.3、motorcycle 0.9、heavy_vehicle 1.8、articulated_vehicle 2；bicycle、bus 沒有 |
| （不對應）IDM `v0` | — | `behaviour.sandbox.v0` | 不接，`unmapped` 的 `behaviourSource.v0` |

所有值都在類別層、狀態 `legacy`（引擎舊表的快照，不是文獻值）；沒有任何型號層行為值，物理層 `max_decel_mps2` 也沒有任何型號有值。bicycle 與 bus 缺三個欄位，整組退回核心的類別值（沙盒匯出器只產生 car、motorcycle、heavy_vehicle，所以匯出的到達全部接上）。

## 4. `unmapped` 的資料形式（定稿，T2、T3、T4 共用）

與計畫 T1 逐字相同。**形式在 T1 之後不改，要改先改這份登記。**

```
unmapped: { key: string,              // 沙盒設定或工具的鍵，例如 "trafficControl"、"redRunner"
            value: unknown,           // 使用者選的值
            level: "ignored" | "approximated" | "blocked",   // 沒作用 / 對照有損失 / 選了也不能用
            reason: string }[]        // 一句人話，直接顯示在畫面
```

使用方式（計畫 T2、T3、T4）：
- `sandboxPackage()`（T3）回傳這個陣列；
- 核心工作階段的 `open` 回應原樣帶回（T2）；
- T4 的設定面板逐列顯示。

`level` 的用法：`ignored` = 選了沒作用；`approximated` = 對照有損失；`blocked` = 選了也不能用（例如 `trafficControl: "flagger"` 與導演者工具，U5：旗手與警察灰掉並標「延後」）。沒有對照的設定放進這個陣列，**不默默忽略**。

## 5. G29 報告的帶（**只報告，不當閘門**）

固定在任何 C++ 沙盒執行之前（C3）。常數與出處見 K-50 到 K-55。

| 指標 | 帶 | 適用 | 差的算法 |
| --- | --- | --- | --- |
| 完成車數 | ±15% | 四個情境 | 相對差，分母為 JS（K-55） |
| 平均旅行時間 | ±20% | 四個情境 | 相對差，分母為 JS（K-55） |
| 車頭時距第 5、50、95 百分位 | 各 ±0.5 s | 四個情境 | 絕對差（s） |
| 號誌起動延遲 | ±1.0 s | 路口 | 絕對差（s） |

比較對象：凍結的 JS 引擎（Node 端，`studio/lab/sandbox-run.mjs`）對 C++；同情境、同設定、同種子（1 到 6，K-50）；時長 600 s（K-14）。**落在帶外的列只報告，附一句可能原因（步長 0.1 對 0.05、跟車模型不同、沙盒設定對照的 `unmapped` 項）；不改任何常數使它進帶；報告如實，不論帶內帶外。** 要當閘門必須先由使用者簽核帶的數字。

## 6. 使用者 2026-12-08 的決定與控制者決定，對本登記的影響

| 決定 | 來源 | 對登記的影響 |
| --- | --- | --- |
| 不開放靜態網頁（U2） | 使用者 2026-12-08 | 不提供、不發布靜態或離線版；靜態匯出程式留著停用。沒有「離線舊版」的常數或標籤。K-06 的逾時只顯示錯誤 |
| JS 沙盒凍結並從 UI 隱藏（U2） | 使用者 2026-12-08 | JS 引擎只在 Node 端當 G29 對照（K-50 到 K-55）。`engine.js` 與其測試零變更；G26 的 JS 旗標不翻，所以 JS golden 重設基準不發生，K-41、K-42 只在 C++ 側 |
| 核心不可用時不退回 JS（U2） | 使用者 2026-12-08 | UI 顯示錯誤；T4、T13 有測試保證。K-06 是「顯示錯誤」的時間點，不是退回 JS 的門檻 |
| 精簡切法（U8） | 控制者，可否決 | V6-02、V6-03、V6-05 已砍；T6、T9、T12 保留空位。**移除的常數：** 鐵路優先的時間欄位、G3 借道的對向淨空與 JS 基準值、T7 的「0.005 s 每模擬秒」（引用的 `research/v04/region-cost.json` 不在 main） |
| 即時中觀移到 v0.8（U3） | 控制者，可否決 | 沒有中觀常數；`live-exploration` 留在 JS |
| 旗手與警察灰掉（U5） | 使用者 2026-12-01 延後 G22 到 G25；控制者建議 | `trafficControl: "flagger"` 與導演者工具進 `unmapped`（`blocked`） |
| 「載入的地圖」情境不涵蓋（U9） | 計畫作者，可否決 | 匯出器只涵蓋 `SCENARIOS` 四個 id（`junction`、`narrow`、`obstacle`、`crash`）；`scenarioId` 在集合外被拒。K-13、K-14 只對這四個情境 |
| T10、T11 只報告（U10） | 計畫作者，可否決 | K-41、K-42（只有 K-42 是硬性）、V6-06 的結果不當 T13 閘門；仍硬性的只有「開關缺席時逐位元不變」與靜止車位置不變。**T8 的 `heavyShare` 0.3 鎖死檢查是閘門**（K-12、K-13、K-14、K-15、K-17） |
| C1 擴大 G12-D13 (c) 到 v0.6 | 控制者，provisional | V6-01、V6-06 用最簡形式、預設關、不擬合、日後歸 G27 的 D 項 |
| C2 步長 100 ms | 控制者，provisional | K-10 |
| C3 G29 只報告 | 控制者，provisional | 第 5 節 |
| C4 不使用任何資料集 | 控制者，provisional | 本登記沒有任何資料集來源；沒有讀 `research/fixtures/` 的內容，沒有碰留出資料 |

## 7. 所有 [assumption] 一覽

沒有出處的數字都在這裡（先固定、不依結果調整）。

| 列 | 值 | 類別 |
| --- | --- | --- |
| K-01 | `maxSessions` 4 | 資源上限 |
| K-02 | `idleMs` 300000 | 資源上限 |
| K-03 | `maxBatchTicks` 10 | 資源上限 |
| K-04 | `killGraceMs` 2000 | 資源上限 |
| K-05 | stderr 緩衝 8192 bytes（**新增**） | 資源上限 |
| K-06 | 核心請求逾時 10 s（**新增**） | 資源上限 |
| K-76 | 畫面預取量 2 s（**新增**） | 介面上限 |
| K-77 | 速率「最大」= 8 倍（**新增**） | 介面上限 |
| K-78 | 錯誤面板檢查間隔 250 ms（**新增**） | 介面上限 |
| K-101 | 實線段 `prohibited_crossing` 意願 0（**新增**） | 規則最簡形式（完全守法） |
| K-13 | 種子 1、2、3 | 探測、基準 |
| K-14 | 模擬時長 600 s（**新增獨立列**） | 探測、基準 |
| K-40 | 數值容差 1e-9（含 T3 權重總和的**新增用處**） | 數值容差 |
| K-41 | 後軸無滑動 1e-6 m | 報告用容差 |
| K-42 | 靜止位置容差 0 m（**新增**） | 硬性測試定義 |
| K-43 | V6-06 對照表（5 列，第 3 節） | 接線（列入 G27） |
| K-110 | 對照表角色的庫欄位名（T11 Step 1 探測；2.14） | 接線（列入 G27） |
| K-111 | 可用值的狀態集合（含 `legacy`；2.14） | 接線（列入 G27） |
| K-112 | 匯出器用類別預設型號（2.14） | 接線（列入 G27） |
| K-114 | 每車車頭時距取代全域值、低速端夾制（2.14） | 接線（列入 G27） |
| K-50 | 種子 1 到 6 | 報告 |
| K-51 | 完成車數 ±15% | 報告用的帶 |
| K-52 | 平均旅行時間 ±20% | 報告用的帶 |
| K-53 | 車頭時距百分位 5、50、95，各 ±0.5 s | 報告用的帶 |
| K-54 | 號誌起動延遲 ±1.0 s | 報告用的帶 |
| K-55 | 帶的分母（JS）與絕對／相對（**新增**） | 報告用的定義 |
| K-60 | 冒煙 30 s | 冒煙 |
| K-70 | 20 tick | 測試夾具（**新增**） |
| K-71 | 300 + 300 tick 存檔測試 | 測試夾具（**新增**） |
| K-72 | 第 5 次 open；重跑次數 | 測試夾具（**新增**） |
| K-73 | 臨時埠 `listen(0)`；不碰 4400 | 測試夾具（**新增**） |

### 7.1 計畫的任務文字用到、但原來的常數登記表沒有一列的數字（本登記新增）

| 新增列 | 數字 | 出現在計畫哪裡 |
| --- | --- | --- |
| K-05 | stderr 環形緩衝大小（8192 bytes） | T2 子程序規則與測試「stderr tail」，沒有給大小 |
| K-06 | 核心請求逾時（10 s） | T4 Step 4、T13 Step 3「失敗或逾時」，沒有給數字 |
| K-14 | 600 s 探測、基準、閘門時長（獨立一列） | T3 Step 4、T8 閘門、T13 Step 1、Step 2；原表只在 `heavyShare` 列的括號裡 |
| K-15 | `heavyShare` 0、0.04、0.3；`motorcycleShare` 0.35；`vehicleDetail` 兩值 | T3 測試與 T8 閘門；原表只有 0.3 |
| K-16 | 天氣時間線 60／180 s 與 120／240 s | T3 測試「60 s 起轉」 |
| K-17 | `lanesPerApproach` 2 | T8 閘門；原表只在 `heavyShare` 列的括號裡 |
| K-25 | `physics_body_stride` 19 | T5a 介面 |
| K-26 | ragdoll-check 的 sha256 鎖 | T0、T5a、T5b |
| K-27 | `world-v1` 車種輪胎規格與乾燥路面，由套件攜帶 | T5a（控制者決定 2026-12-09：選項 A，不複製 C++ 表） |
| K-28 | `world-v1` 沿用的既有值（材料、子步、`disabled`、靜止判準） | T5a |
| K-92 | `world-v1` 的 `effect_kinds`（人體與騎士的本體種類索引，由套件攜帶） | T5b |
| K-40 的新增用處 | 1e-9 也用在 T3 車種權重總和 | T3 測試「weights sum to 1」，沒寫容差 |
| K-42 | 靜止位置容差 0 m | T10 硬性測試，沒寫容差 |
| K-55 | G29 帶的分母與相對／絕對 | T13 Step 2、原表「±15%」沒有說相對於誰 |
| K-61 | 閘門計數：鎖死 0、模型碰撞 0 | T13 Step 1(b) |
| K-62 到 K-64 | pin 相同數 7、14；驗證台 125／4；四組煙霧套件基準 | Global Constraints、T0 |
| K-65、K-66 | `FIELDS = 13`；`LYING_BOUNDS` | T4 轉接器 |
| K-67、K-68 | hook 行數上限；3 個代理、`thermal-run 12 82` | Global Constraints、T5a、T5b |
| K-70 到 K-73 | 20 tick；300 + 300 tick；第 5 次 `open`；臨時埠 | T2、T7、T13 的測試 |

另外，原表有、本登記併入既有列的：K-10 到 K-12、K-20 到 K-24、K-30、K-41、K-43、K-50 到 K-54、K-60。**原表的每一個數字都有對應列，沒有遺漏。** 逐項核對：maxSessions 4（K-01）、idleMs 300000（K-02）、maxBatchTicks 10（K-03）、killGraceMs 2000（K-04）、容差 1e-9（K-40）、30 s 冒煙（K-60）、`heavyShare` 測試點（K-15）、種子 1 到 3（K-13）、種子 1 到 6（K-50）、步長 100 ms（K-10）、10 到 3600 s（K-11）、300 s 鎖死（K-12）、物理常數（K-20、K-21）、子步數 10（K-22）、拖曳與阻尼（K-23）、人體判準（K-24）、換道 8／1.0／3.0／2.75（K-30）、1e-6 m（K-41）、600 s（K-14）、G29 帶（K-51 到 K-54）、G5 對照表（K-43）。

## 8. 計畫與程式的不一致（供控制者決定要不要改計畫）

1. **計畫檔不在 `v06` 分支。** 只在 `claude-md`（eeca713）與 `ui-map-m1b`。T1 之後的任務要讀計畫，得先把它放進 `v06`。
2. **`studio/lab/sandbox-run.mjs`：** 計畫寫 `:15-16`，實際 `MIN_DURATION_S` 在 `:16`、`MAX_DURATION_S` 在 `:17`（`STEP_NS` 在 `studio/builder/compile.mjs:18`，一致）。
3. **`native/core/world/lane_change.cpp`：** 計畫寫 `:21,23,24,32`，實際 `kIntentSeconds` 在 `:23`、`kGapSeconds` 在 `:25`、`kCooldownSeconds` 在 `:26`、`kPathMarginM` 在 `:34`（整體多 2 行）。值相同（8.0、1.0、3.0、2.75）。
4. **`native/core/rider.h`：** 計畫寫 `rider_slide_mu` 在 `:20`，實際在 `:23`。值相同（0.65）。
5. **`studio/sandbox/scenarios.js:38`：** 計畫寫為 `weatherOptions` 的行；實際 `:38` 是函式起點，時間線在 `:43`（onset）、`:46`（clearing）。計畫說「onset 產生 60 s 起轉的期間」，嚴格說：0 s 與 60 s 是多雲，180 s 才是目標天氣；「60 s 起轉」是多雲維持到 60 s。
6. **鎖死定義的出處：** 計畫寫「`studio/README.md` G20 段」，實際文字在 `studio/README.md:289`。
7. **T13 Step 1(b)「模型碰撞 0」與追撞情境。** 四個情境裡有「追撞」（`crash`），設計上就有碰撞；「臨停閃車」（`obstacle`）與「追撞」也可能讓後方連續 300 s 沒有車完成（K-12）。K-61 照計畫字面登記為「鎖死 0、模型碰撞 0（`tolerated_touch` 允許）」，但沒有說這兩項是否排除追撞與臨停情境。這是計畫的缺口，不是本登記能決定的；建議控制者在 T13 之前明寫（例如只對 `junction`、`narrow` 兩個非事故情境要求鎖死 0 與模型碰撞 0，或把事故情境的下限改成「事件有發生且之後有車完成」）。本登記照字面，不自行改。
8. **G29 的 `agree` 時長：** 計畫 T13 Step 2 沒寫時長；K-14 定為 600 s，與 Step 1 相同。
9. **計畫引用的檔案有些不在 `v06`：** `research/v04/neutrality-pin.mjs`、`research/v04/region-cost.json` 與 v0.4、v0.5 的 `port/long/*` 在 `v04`、`v05` 分支或之後才進 main；計畫已寫明（「基底」一段）。本登記對這些只引用計畫所述，沒有重驗。

## 9. 沒有做的事

- 沒有改任何程式、沒有建置、沒有跑任何模擬或測試。
- 沒有讀 `research/fixtures/` 的任何內容；沒有碰留出資料；沒有碰 4400。
- 沒有改 `docs/status/*`、`docs/realism-goals.md`、`CLAUDE.md`、`AGENTS.md`、計畫檔。
- 沒有指定 G27 的 D 項編號：V6-06 歸「行為參數分布」，確切 D 項由 G27 設計文件的總表決定；V6-07 的 G26-D1 到 D24 與 D70 來自計畫，沒有重驗。
- 沒有重驗計畫引用的 `scenario.cpp:1556-1572`、`stream.cpp:1921-1923`、`scenario.cpp:367-377`、`world.cpp:6640-7200` 等行號（在 `v06` 之前的 main 讀的）；只重驗了常數的行號（第 2 節標 repo 的列）。
